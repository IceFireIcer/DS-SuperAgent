import { createHash } from 'node:crypto'
import { canonicalJson } from './commands.js'
import { redactObservationText } from './context-observations.js'
import type { Assignment, ReadyReport } from './execution.js'
import { CoreError, type Work } from './model.js'
import type { AsyncTx } from './storage.js'
import { changedTarget, checkpointBasis, latestWorkCheckpoint, readWorkCheckpoints, type WorkCheckpoint } from './work-checkpoints.js'
import type { MainWorkFollowUp, MainWorkItem, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'

const pageSize = 16
const clean = (text: string) => redactObservationText(text).slice(0, 4096)
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const changed = () => new CoreError('WORK_VERSION_CHANGED', 'Refresh the direction history for this work item.')

async function effectiveReport(tx: AsyncTx, ticket: Work['ticket'], assignment?: Assignment) {
  if (!assignment || assignment.ticketId !== ticket.id || assignment.state === 'stopping' || ticket.constraint) return
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticket.id]))
  if (head && (await tx.get<{ resumedAt?: number }>('stop-state', head.stopId))?.resumedAt === undefined) return
  const intent = await tx.get<Work['intent']>('intent', ticket.id)
  if (intent?.instanceId !== tx.instanceId || intent.ticketId !== ticket.id || intent.state !== 'ready' || intent.reason !== 'ready-report') return
  const report = await tx.get<ReadyReport>('report', ticket.id)
  if (report?.kind === 'ready' && report.ticketId === ticket.id && report.directionVersion === (ticket.directionVersion ?? 1)
    && report.assignmentId === assignment.id && report.sessionId === assignment.sessionId) return report
}

export async function recordedRun(tx: AsyncTx, ticketId: string, id: string, current?: Assignment) {
  if (current?.id === id && current.ticketId === ticketId) return current
  const run = await tx.get<Assignment>('assignment-history', `${JSON.stringify(['assignment-history', ticketId])}:${id}`)
  if (run?.ticketId === ticketId && run.id === id) return run
}

export async function directionEvidence(tx: AsyncTx, ticket: Work['ticket'], assignment?: Assignment) {
  const prefix = `${JSON.stringify(['report-history', ticket.id])}:`
  const reports = new Map<string, ReadyReport>()
  let after = prefix
  for (let page = 0; page < 10; page++) {
    const rows = await tx.scan<ReadyReport>('report-history', { after, limit: 100 })
    for (const { id, value } of rows.items) {
      if (id === prefix + value.id && value.ticketId === ticket.id && value.kind === 'ready') reports.set(value.id, value)
    }
    if (!rows.cursor?.startsWith(prefix)) break
    if (page === 9) throw new CoreError('REPORT_BUDGET', 'The report history exceeds its 1000-record budget.')
    after = rows.cursor
  }
  const head = await tx.get<ReadyReport>('report', ticket.id)
  if (head?.kind === 'ready' && head.ticketId === ticket.id) reports.set(head.id, head)
  const current = await effectiveReport(tx, ticket, assignment)
  return [...reports.values()].filter(row => Number.isSafeInteger(row.directionVersion) && row.directionVersion > 0
    && row.directionVersion <= (ticket.directionVersion ?? 1)).map(report => ({
    kind: 'report' as const, id: report.id, version: report.directionVersion, createdAt: report.createdAt,
    current: current?.id === report.id, report,
  }))
}

type ReportEntry = Awaited<ReturnType<typeof directionEvidence>>[number]
type CheckpointEntry = Awaited<ReturnType<typeof readWorkCheckpoints>>['items'][number]
type PageSource = {
  ticket: Work['ticket']; assignment: Assignment | undefined; item: MainWorkItem; scope: string; remote: boolean
  notes: MainWorkFollowUp[]; evidence: ReportEntry[]
}

async function reportView(tx: AsyncTx, row: ReportEntry, assignment?: Assignment) {
  const { report, ...entry } = row
  const run = await recordedRun(tx, report.ticketId, report.assignmentId, assignment)
  if (!run || run.sessionId !== report.sessionId) return
  return { ...entry, result: clean(report.result), evidence: clean(report.evidence) }
}

async function checkpointView(tx: AsyncTx, row: CheckpointEntry, page: PageSource) {
  const { item, assignment, ticket, evidence } = page
  if (row.workBriefId && row.workBriefId !== item.workBriefId || row.workItemId && row.workItemId !== item.id
    || row.directionVersion > (ticket.directionVersion ?? 1)) return
  let oldRun = false
  if (row.assignmentId) {
    const run = await recordedRun(tx, ticket.id, row.assignmentId, assignment)
    if (!run) return
    oldRun = row.assignmentId !== assignment?.id || !!row.generation && row.generation !== run.generation
  }
  // A late ready callback can leave a completed checkpoint stamped with a newer Ticket version.
  const unconfirmed = row.stage === 'completed' && !evidence.some(entry => entry.current && row.evidence.includes(entry.id))
  const state = row.invalidated || oldRun ? 'superseded' : unconfirmed || row.requiresReplan || row.stage === 'failure' ? 'review' : 'current'
  const references = new Set([ticket.triggerId, ticket.mandateId, item.id])
  return { kind: 'checkpoint' as const, id: row.id, version: row.directionVersion, createdAt: row.createdAt,
    revision: row.revision, state, stage: row.stage, reason: clean(row.reason), decision: clean(row.decision),
    ...(row.stage === 'direction' || row.stage === 'plan' ? { plan: clean(row.plan) } : {}),
    excluded: row.excluded.map(clean), evidence: row.evidence.filter(value => !references.has(value)).map(clean),
    pending: row.pending.map(clean), nextStep: clean(row.nextStep) }
}

// Checkpoints have descending sequence keys. Notes and reports have hashed keys, so carry their
// sorted offset separately and bind it to this exact set of identities and the current run.
export async function directionPage(tx: AsyncTx, source: PageSource, cursor?: string) {
  const { ticket, item, assignment, scope, remote, notes, evidence } = source
  const facts = [...notes.map(note => ({ kind: 'follow-up' as const, version: note.directionVersion,
    createdAt: note.createdAt, id: note.id, note })), ...evidence]
    .sort((a, b) => b.version - a.version || b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  const stamp = digest([scope, item.workBriefId, item.id, ticket.id, ticket.directionVersion ?? 1,
    assignment?.id ?? null, assignment?.generation ?? null, facts.map(row => [row.kind, row.id])])
  let offset = 0
  let after: string | undefined
  if (cursor !== undefined) {
    if (typeof cursor !== 'string' || cursor.length > 256) throw changed()
    const [signature, index, checkpoint, extra] = cursor.split('.')
    offset = Number(index)
    if (extra !== undefined || checkpoint === undefined || !Number.isSafeInteger(offset) || offset < 0 || offset > facts.length
      || signature !== digest([stamp, offset, checkpoint])) throw changed()
    after = checkpoint || undefined
  }
  const checkpoints = remote ? { items: [], cursor: undefined }
    : await readWorkCheckpoints(tx, ticket.id, { limit: pageSize, ...(after ? { cursor: after } : {}) })
  const currentPlan = checkpoints.items.find(row => !row.invalidated && row.stage === 'direction'
    && row.directionVersion === ticket.directionVersion && row.workItemId === item.id && row.workBriefId === item.workBriefId)?.plan
  const items = []
  let index = 0
  for (let count = 0; count < pageSize; count++) {
    const fact = facts[offset]
    const checkpoint = checkpoints.items[index]
    if (!fact && !checkpoint) break
    if (fact && (!checkpoint || fact.version >= checkpoint.directionVersion)) {
      offset++
      const entry = fact.kind === 'report' ? await reportView(tx, fact, assignment) : fact
      if (entry) items.push(entry)
    } else if (checkpoint) {
      index++
      after = checkpoint.id
      const entry = await checkpointView(tx, checkpoint, source)
      if (entry) items.push(entry)
    }
  }
  const more = offset < facts.length || index < checkpoints.items.length || checkpoints.cursor
  const next = more ? `${digest([stamp, offset, after ?? ''])}.${offset}.${after ?? ''}` : undefined
  return { items, currentPlan, cursor: next }
}

type Dependency = WorkCheckpoint['dependencies'][number]
function satisfied(link: Dependency, version: number, target: string | undefined, report?: ReadyReport) {
  return !!report && link.directionVersion === version && link.targetVersion === target && (!link.reportId || link.reportId === report.id)
}

export async function directionPeers(tx: AsyncTx, split: MainWorkSplit, selected: MainWorkItem, ticket: Work['ticket'],
  readable: (trigger: Work['trigger']) => boolean) {
  const peers = []
  const current = await checkpointBasis(tx, ticket.id)
  if (!current || split.itemIds.length > 4) return []
  const latest = await latestWorkCheckpoint(tx, ticket.id)
  const head = await effectiveReport(tx, ticket, current.assignment)
  for (const id of split.itemIds) {
    if (id === selected.id) continue
    const receipt = await tx.get<MainWorkReceipt>('work-receipt', id)
    const forward = await tx.get<{ workBriefId: string; workItemId: string; ticketId: string }>('work-item-ticket', id)
    if (receipt?.status !== 'accepted' || receipt.workBriefId !== selected.workBriefId || receipt.workItemId !== id
      || !forward?.ticketId || forward.workItemId !== id || forward.workBriefId !== selected.workBriefId
      || receipt.ticketId && receipt.ticketId !== forward.ticketId) continue
    const peer = await checkpointBasis(tx, forward.ticketId)
    if (!peer || peer.link?.ticketId !== forward.ticketId || peer.item?.id !== id || peer.item.workBriefId !== selected.workBriefId || peer.item.sourceEventId !== selected.sourceEventId
      || !readable(peer.trigger)) continue
    const checkpoint = await latestWorkCheckpoint(tx, peer.ticket.id)
    const report = await effectiveReport(tx, peer.ticket, peer.assignment)
    const upstream = latest?.dependencies.find(row => row.ticketId === peer.ticket.id)
    const downstream = checkpoint?.dependencies.find(row => row.ticketId === ticket.id)
    const stale = checkpoint && (checkpoint.invalidatedBy || changedTarget(checkpoint, peer))
    const review = !!stale || !!downstream && !satisfied(downstream, current.directionVersion, current.targetVersion, head)
      || !!upstream && !satisfied(upstream, peer.directionVersion, peer.targetVersion, report)
    peers.push({ workItemId: id, goal: clean(peer.item.goal), version: peer.directionVersion,
      upstream: !!upstream, downstream: !!downstream, review,
      ...(report && !review ? { result: clean(report.result), reportId: report.id } : {}) })
  }
  return peers
}
