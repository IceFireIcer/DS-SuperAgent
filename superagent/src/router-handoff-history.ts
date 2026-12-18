import type { RouterCoordination } from './router-handoff.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief, WorkRouterHandoff, WorkRouterSessionState } from './work-delegation.js'

type Handoff = WorkRouterHandoff
type Item = { workItemId: string; ticketId?: string; intake?: string }
type VisibleTickets = ReadonlyMap<string, { goal: string }>
type Turn = {
  id: string; workBriefId: string; routerSessionId?: string; sessionId: string; generation?: number
  phase: 'route' | 'update'; status: 'pending' | 'completed' | 'failed'; createdAt: number; updatedAt?: number
  startSeq?: number; endSeq?: number; acknowledgedAt?: number; errorCode?: string; handoffReason?: Handoff['reason']
}

const validNumber = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const validTime = (value: unknown): value is number => validNumber(value) && value <= 8.64e15
const reasonKnown = (value: unknown) => value === 'CONTEXT_WINDOW' || value === 'MAX_TOKENS'
const handoffId = (router: string, generation: number) => `${JSON.stringify(['work-router-handoff', router])}:${String(generation).padStart(10, '0')}`

function linked(record: Handoff | undefined, router: string, generation: number): record is Handoff {
  return record?.version === 1 && record.id === handoffId(router, generation) && record.routerSessionId === router
    && record.generation === generation && record.fromGeneration === generation - 1 && reasonKnown(record.reason)
    && !!record.fromSessionId && !!record.sessionId && record.fromSessionId !== record.sessionId
    && (generation !== 1 || record.fromSessionId === router) && validTime(record.createdAt)
}

// Follow physical ownership backwards. An orphaned record with the right generation number cannot prove a switch.
async function lineage(tx: AsyncTx, router: string) {
  const state = await tx.get<WorkRouterSessionState>('work-router-state', router)
  const sessions = new Map<number, string>([[0, router]])
  const records = new Map<number, Handoff>()
  if (!state || state.routerSessionId !== router || !state.sessionId || !validNumber(state.generation)
    || (state.generation === 0) !== (state.sessionId === router)) {
    return { sessions, records, head: undefined, incomplete: !!state }
  }
  sessions.set(state.generation, state.sessionId)
  const used = new Set([state.sessionId])
  let incomplete = false
  if (state.pendingHandoffId) {
    const id = handoffId(router, state.generation + 1)
    const pending = state.pendingHandoffId === id ? await tx.get<Handoff>('work-router-handoff', id) : undefined
    if (linked(pending, router, state.generation + 1) && pending.phase === 'prepared'
      && pending.fromSessionId === state.sessionId && pending.sessionId !== router) {
      records.set(pending.generation, pending)
      used.add(pending.sessionId)
    } else incomplete = true
  }
  let session = state.sessionId
  for (let generation = state.generation; generation > 0; generation--) {
    if (state.generation - generation >= 1000) { incomplete = true; break }
    const record = await tx.get<Handoff>('work-router-handoff', handoffId(router, generation))
    if (!linked(record, router, generation) || record.phase !== 'active' || record.sessionId !== session
      || used.has(record.fromSessionId) || generation > 1 && record.fromSessionId === router) {
      incomplete = true
      break
    }
    records.set(generation, record)
    session = record.fromSessionId
    sessions.set(generation - 1, session)
    used.add(session)
  }
  return { sessions, records, head: state, incomplete }
}

async function readTurns(tx: AsyncTx, brief: MainWorkBrief, sessions: Map<number, string>) {
  const prefix = `${JSON.stringify(['work-router-turn', brief.id])}:`
  const turns: Turn[] = []
  let after = prefix
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const page = await tx.scan<Turn>('work-router-turn', { after, limit: 100 })
    for (const { id, value } of page.items) {
      if (!id.startsWith(prefix)) return { turns, incomplete: false }
      if (value.id !== undefined && value.id !== id || value.workBriefId !== brief.id || !validTime(value.createdAt)
        || value.routerSessionId && value.routerSessionId !== brief.routerSessionId
        || !value.routerSessionId && value.sessionId !== brief.routerSessionId
        || !value.sessionId || sessions.get(value.generation ?? 0) !== value.sessionId
        || !['route', 'update'].includes(value.phase) || !['pending', 'completed', 'failed'].includes(value.status)) continue
      turns.push({ ...value, id })
    }
    if (!page.cursor?.startsWith(prefix)) return { turns, incomplete: false }
    if (page.cursor <= after) break
    after = page.cursor
  }
  return { turns, incomplete: true }
}

const itemStatuses = new Set(['routing', 'accepted', 'assigned', 'running', 'waiting', 'blocked', 'stopping', 'stopped',
  'reported', 'failed', 'unconfirmed', 'ended', 'unlinked', 'rejected'])

function savedCoordination(record: Handoff, brief: MainWorkBrief, items: Item[], visible: VisibleTickets) {
  if (!Array.isArray(record.coordination)) return
  const matches: RouterCoordination[] = record.coordination.filter(entry => entry?.workBriefId === brief.id)
  const saved = matches[0]
  if (matches.length !== 1 || !saved || saved.mainId !== brief.mainId || saved.sourceEventId !== brief.sourceEventId
    || typeof saved.planning !== 'boolean' || !Array.isArray(saved.items) || saved.planning && saved.items.length) return
  const rows = []
  const seen = new Set<string>()
  for (const row of saved.items) {
    const item = items.find(candidate => candidate.workItemId === row?.workItemId)
    if (!item || seen.has(item.workItemId) || !itemStatuses.has(row.status) || !Array.isArray(row.dependencies)
      || row.ticketId && row.ticketId !== item.ticketId || row.assignmentId && !row.ticketId) return
    seen.add(item.workItemId)
    const dependencies = row.dependencies.map(dependency => {
      const target = dependency?.ticketId && visible.get(dependency.ticketId)
      if (!target
        || !['pending', 'satisfied', 'changed', 'unverified'].includes(dependency.status)) return { status: 'unverified' }
      return { ticketId: dependency.ticketId, goal: target.goal, status: dependency.status,
        ...(validNumber(dependency.requiredVersion) ? { requiredVersion: dependency.requiredVersion } : {}),
        ...(validNumber(dependency.currentVersion) ? { currentVersion: dependency.currentVersion } : {}) }
    })
    rows.push({ workItemId: item.workItemId, status: row.status, dependencies, assigned: Boolean(row.assignmentId),
      ...(row.awaitingUpdate === true ? { awaitingUpdate: true } : {}),
      requiresReplan: row.requiresReplan === true, ...(row.ticketId ? { ticketId: row.ticketId } : {}),
      ...(validNumber(row.directionVersion) ? { directionVersion: row.directionVersion } : {}) })
  }
  return { planning: saved.planning === true, items: rows }
}

function hasRange(turn: Turn) {
  return validNumber(turn.startSeq) && validNumber(turn.endSeq) && turn.endSeq >= turn.startSeq
}

function late(turn: Turn, outgoing?: Handoff) {
  return turn.errorCode === 'STALE_ROUTER' || Boolean(outgoing && turn.id !== outgoing.sourceTurnId
    && (turn.createdAt > outgoing.createdAt || turn.acknowledgedAt === undefined && validTime(turn.updatedAt)
      && turn.updatedAt > outgoing.createdAt))
}

function recovery(record: Handoff, head: WorkRouterSessionState, attempts: Turn[], items: Item[]) {
  if (record.phase === 'prepared') return { status: 'prepared' }
  const switchedAt = validTime(record.updatedAt) && record.updatedAt >= record.createdAt ? record.updatedAt : undefined
  const turns = attempts.filter(turn => turn.createdAt >= (switchedAt ?? record.createdAt))
  const successorSeen = turns.some(turn => hasRange(turn) || validNumber(turn.acknowledgedAt))
  const base = { switchedAt, successorSeen }
  // Clearing the shared context can be caused by a different delegation. Require this brief's own durable receipt.
  const completed = turns.filter(turn => turn.status === 'completed' && (validTime(turn.acknowledgedAt)
    || hasRange(turn) && turn.handoffReason !== 'MAX_TOKENS')
    && (turn.phase !== 'route' || items.length > 0 && items.every(item => item.intake === 'accepted' || item.intake === 'rejected')))
    .sort((a, b) => (a.endSeq ?? Infinity) - (b.endSeq ?? Infinity) || a.createdAt - b.createdAt)[0]
  if (completed && head.handoffContextId !== record.id) {
    const at = completed.acknowledgedAt ?? completed.updatedAt
    return { ...base, status: 'resumed', progress: { phase: completed.phase,
      ...(validTime(at) && at >= completed.createdAt ? { at } : {}),
      ...(hasRange(completed) ? { throughSeq: completed.endSeq } : {}) } }
  }
  const last = turns[0]
  if (last?.status === 'failed') {
    const code = last.errorCode
    return { ...base, status: 'failed', ...(code && ['ROUTER_NOTICE_UNHANDLED', 'ROUTER_CONTEXT_EXHAUSTED',
      'EXECUTION_PAUSED', 'SOURCE_NOT_AUTHORIZED', 'INCOMPLETE_STATE'].includes(code) ? { code } : {}) }
  }
  if (head.generation > record.generation) return { ...base, status: 'superseded' }
  if (last?.status === 'pending') return { ...base, status: 'pending' }
  if (last?.status === 'completed') return { ...base, status: 'unconfirmed' }
  return { ...base, status: head.handoffContextId === record.id ? 'confirming' : 'waiting' }
}

export async function routerHandoffHistory(tx: AsyncTx, brief: MainWorkBrief, items: Item[], visible: VisibleTickets) {
  const router = brief.routerSessionId
  const { head, records, sessions, incomplete } = await lineage(tx, router)
  const attempts = await readTurns(tx, brief, sessions)
  const history = attempts.turns.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
  const byGeneration = new Map<number, Turn[]>()
  const turns = history.map(turn => {
    const generation = turn.generation ?? 0
    const stale = late(turn, records.get(generation + 1))
    if (!stale) {
      const group = byGeneration.get(generation) ?? []
      group.push(turn)
      byGeneration.set(generation, group)
    }
    return { phase: turn.phase, status: turn.status, createdAt: turn.createdAt, generation: turn.generation,
      current: !stale && (head ? !head.pendingHandoffId && head.generation === generation : !incomplete && generation === 0),
      hasContext: turn.status !== 'pending' && hasRange(turn), ...(stale ? { late: true } : {}) }
  })
  const entries = []
  if (head) {
    const trigger = byGeneration.get(head.generation)?.find(turn => reasonKnown(turn.handoffReason))
    if (trigger && !head.pendingHandoffId) {
      entries.push({ status: 'preparing', fromGeneration: head.generation, generation: head.generation + 1,
        reason: trigger.handoffReason, fromSessionId: head.sessionId })
    }
    for (const record of records.values()) {
      if (record.createdAt < brief.createdAt) continue
      const saved = savedCoordination(record, brief, items, visible)
      const predecessor = byGeneration.get(record.fromGeneration) ?? []
      const source = predecessor.find(turn => turn.id === record.sourceTurnId)
      if (!saved && !source && !(record.coordination === undefined && predecessor.length)) continue
      const throughSeq = source ? record.consumedThroughSeq ?? source.endSeq : undefined
      entries.push({ fromGeneration: record.fromGeneration, generation: record.generation,
        fromSessionId: record.fromSessionId, sessionId: record.sessionId, reason: record.reason,
        checkpointAt: record.createdAt, ...(validNumber(throughSeq) ? { throughSeq } : {}), ...(saved ? { saved } : {}),
        ...recovery(record, head, byGeneration.get(record.generation) ?? [], items) })
    }
  }
  return { turns, handoff: { workBriefId: brief.id, routerSessionId: router, currentGeneration: head?.generation,
    switching: Boolean(head?.pendingHandoffId), incomplete: incomplete || attempts.incomplete, entries } }
}
