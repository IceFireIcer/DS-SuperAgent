import { currentAssignment, workPhase } from './delegation-state.js'
import { resolveRoleModels } from '../../../src/role-models.ts'

export function mainMarkState({ activeTurn, health, mainInput, messages = [] }) {
  const input = mainInput?.getSnapshot()
  if (activeTurn?.status === 'stopping') return 'stopping'
  if (activeTurn?.status === 'running') {
    return input?.stopping && input.stopping === activeTurn.messageId ? 'stopping' : 'run'
  }

  // An accepted input can reach the composer before history. Once a message
  // appears in history, its original receipt can no longer describe the turn.
  let rows = messages
  if (input?.receipts?.length) {
    const seen = new Set(messages.map(message => message.id))
    rows = messages.concat(input.receipts.filter(receipt => !seen.has(receipt.id)))
  }
  let queued = health?.queuedInputs > 0
  for (const row of rows) {
    if (row.role && row.role !== 'user' || row.id === activeTurn?.messageId) continue
    if (row.status === 'stopping') return 'stopping'
    if (row.status === 'running') return input?.stopping === row.id ? 'stopping' : 'run'
    if (row.status === 'queued') queued = true
  }
  return queued ? 'queued' : 'idle'
}

export function mergeObservationItems(existing, incoming) {
  const byId = new Map(existing.map(item => [item.id, item]))
  for (const item of incoming) byId.set(item.id, item)
  return [...byId.values()].sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id))
}

const activeWorkerStatuses = new Set(['pending', 'running', 'waiting', 'blocked', 'stopping', 'unknown'])
const observationTime = item => item.updatedAt ?? item.createdAt ?? 0

export const ROLE_CARD_HISTORY_LIMIT = 20

export function roleCardIdForObservation(observation) {
  if (observation?.role === 'router') return 'router'
  if (observation?.role === 'worker' && observation.ticketId) return `worker:${observation.ticketId}`
  return null
}

const routerActiveStatuses = new Set(['routing', 'pending', 'running', 'waiting', 'blocked'])
const workTimestamp = work => Math.max(work?.outcome?.updatedAt ?? 0, work?.update?.createdAt ?? 0,
  work?.receipt?.createdAt ?? 0, work?.brief?.createdAt ?? 0)
const newestWork = works => works.reduce((latest, work) =>
  !latest || workTimestamp(work) >= workTimestamp(latest) ? work : latest, null)
const routerStatusForWorks = works => {
  const receipts = works.map(work => work.receipt?.status).filter(Boolean)
  if (receipts.includes('rejected')) return 'rejected'
  if (receipts.includes('routing')
    || works.some(work => ['pending', 'running', 'waiting', 'blocked'].includes(work.status))) return 'routing'
  return receipts.length ? 'accepted' : 'routing'
}

export function projectRouterOverview({ observations = [], works = [] } = {}) {
  const byBrief = new Map()
  for (const item of observations) {
    if (item?.role !== 'router' || !item.workBriefId) continue
    const previous = byBrief.get(item.workBriefId)
    byBrief.set(item.workBriefId, {
      observation: !previous || observationTime(item) >= observationTime(previous.observation) ? item : previous.observation,
      createdAt: Math.min(previous?.createdAt ?? Number.POSITIVE_INFINITY, item.createdAt ?? Number.POSITIVE_INFINITY),
    })
  }
  for (const work of works) {
    const workBriefId = work?.brief?.id
    if (!workBriefId) continue
    const previous = byBrief.get(workBriefId)
    byBrief.set(workBriefId, {
      observation: previous?.observation ?? null,
      works: [...(previous?.works ?? []), work],
      createdAt: Math.min(previous?.createdAt ?? Number.POSITIVE_INFINITY,
        work.brief?.createdAt ?? Number.POSITIVE_INFINITY),
      updatedAt: Math.max(previous?.updatedAt ?? 0, workTimestamp(work)),
    })
  }
  const items = [...byBrief].map(([workBriefId, entry]) => {
    const { observation } = entry
    const works = entry.works ?? []
    const latestWork = newestWork(works)
    const status = observation?.status ?? routerStatusForWorks(works)
    return {
      id: workBriefId,
      workBriefId,
      title: observation?.title || latestWork?.brief?.goal || workBriefId,
      status,
      summary: observation?.summary || latestWork?.update?.summary || latestWork?.outcome?.summary || '',
      nextStep: observation?.nextStep || latestWork?.receipt?.nextStep || latestWork?.outcome?.nextStep || '',
      observation,
      createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : 0,
      updatedAt: Math.max(entry.updatedAt ?? 0, observation ? observationTime(observation) : 0),
      current: routerActiveStatuses.has(status),
    }
  })
  items.sort((left, right) => Number(right.current) - Number(left.current)
    || right.updatedAt - left.updatedAt || right.createdAt - left.createdAt || left.id.localeCompare(right.id))
  const routingCount = items.filter(item => item.status === 'routing').length
  const acceptedCount = items.filter(item => item.status === 'accepted').length
  return {
    status: routingCount ? 'routing' : items[0]?.status ?? 'accepted',
    routingCount,
    acceptedCount,
    total: items.length,
    items,
  }
}

const endedWorkerStatuses = new Set(['reported', 'ended', 'failed', 'stopped'])

// The Host checks ownership and supplies the observation address even when the
// Ticket is outside the loaded Activity pages. A retry can reuse its Session.
export function navigationAssignments(rows = []) {
  const byTicket = new Map()
  for (const row of rows) {
    if (!row?.ticketId || byTicket.has(row.ticketId) || !row.workBriefId || !row.workItemId
      || !row.assignmentId || !row.generation || !row.sessionId || !row.observationId) continue
    byTicket.set(row.ticketId, row)
  }
  return [...byTicket.values()]
}

function navigationWorkers({ active: current = [], history: ended = [] }) {
  const active = []
  const history = []
  for (const row of navigationAssignments([...current, ...ended])) {
    const { ticketId, workBriefId, workItemId, sessionId, generation, title, status, createdAt, endedAt } = row
    const observation = { id: row.observationId, role: 'worker', ticketId, workBriefId, workItemId,
      sessionId, generation, assignmentId: row.assignmentId, title, status, createdAt, current: true }
    const card = { id: `worker:${ticketId}`, role: 'worker', ticketId, workBriefId, workItemId,
      briefTitle: row.briefTitle, position: row.position, title, status, reason: row.reason, attentionId: row.attentionId,
      createdAt, endedAt, remaining: row.remaining, observation }
    if (endedWorkerStatuses.has(status)) history.push(card)
    else active.push(card)
  }
  active.sort((a, b) => a.createdAt - b.createdAt || a.workBriefId.localeCompare(b.workBriefId)
    || a.position - b.position || a.ticketId.localeCompare(b.ticketId))
  history.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || a.ticketId.localeCompare(b.ticketId))
  return { active, history: history.slice(0, ROLE_CARD_HISTORY_LIMIT) }
}

export function projectRoleCards({ observations = [], workerMembers = [], works = [], navigation } = {}) {
  const routerItems = observations.filter(item => item?.role === 'router')
  const workTicketId = work => work?.control?.ticketId ?? work?.receipt?.ticketId
  const routerOverview = projectRouterOverview({ observations: routerItems, works })
  const currentRouter = routerOverview.items.find(item => item.current) ?? routerOverview.items[0]
  const router = currentRouter ? {
    id: 'router',
    role: 'router',
    workBriefId: currentRouter.workBriefId,
    title: currentRouter.title,
    status: routerOverview.status,
    observation: currentRouter.observation,
    createdAt: Math.min(...routerOverview.items.map(item => item.createdAt)),
  } : null

  if (navigation) {
    const { active, history } = navigationWorkers(navigation)
    const first = active[0] ?? history[0]
    const entry = router ?? { id: 'router', role: 'router', workBriefId: first?.workBriefId,
      title: first?.briefTitle, status: first ? 'accepted' : 'idle', observation: null }
    return { active: [entry, ...active], history }
  }

  // Older Hosts return only running members. Keep their existing observation
  // links, but a receipt or a planned item alone cannot start a Worker.
  const activeTickets = new Set()
  for (const item of observations) {
    if (item?.role === 'worker' && item.ticketId && activeWorkerStatuses.has(item.status)) activeTickets.add(item.ticketId)
  }
  for (const member of workerMembers) {
    if (member?.item?.ticketId) activeTickets.add(member.item.ticketId)
  }
  for (const work of works) {
    const ticketId = workTicketId(work)
    if (!ticketId) continue
    if (work.progress) {
      const assignment = currentAssignment(work)
      if (assignment && (assignment.state !== 'ended' || work.control.attention?.status === 'waiting')) activeTickets.add(ticketId)
      else activeTickets.delete(ticketId)
      continue
    }
    const assignmentState = work?.control?.assignment?.state
    if (work?.control?.stage === 'ended' && assignmentState === 'ended'
      && work?.control?.attention?.status !== 'waiting') continue
    if (assignmentState && (work?.control?.attention?.status === 'waiting'
      || ['pending', 'running', 'stopping'].includes(assignmentState))) {
      activeTickets.add(ticketId)
    }
  }

  const membersByTicket = new Map(workerMembers
    .filter(member => member?.item?.ticketId)
    .map(member => [member.item.ticketId, member]))
  const worksByTicket = new Map(works
    .map(work => [workTicketId(work), work])
    .filter(([ticketId]) => Boolean(ticketId)))
  const workerByTicket = new Map()
  for (const item of observations) {
    if (item?.role !== 'worker' || !item.ticketId) continue
    const previous = workerByTicket.get(item.ticketId)
    if (!previous) {
      workerByTicket.set(item.ticketId, { item, createdAt: item.createdAt, updatedAt: observationTime(item) })
      continue
    }
    workerByTicket.set(item.ticketId, {
      item: observationTime(item) >= observationTime(previous.item) ? item : previous.item,
      createdAt: Math.min(previous.createdAt, item.createdAt),
      updatedAt: Math.max(previous.updatedAt, observationTime(item)),
    })
  }
  for (const ticketId of activeTickets) {
    if (workerByTicket.has(ticketId)) continue
    workerByTicket.set(ticketId, { item: null, createdAt: worksByTicket.get(ticketId)?.brief?.createdAt ?? Number.MAX_SAFE_INTEGER,
      updatedAt: 0 })
  }
  for (const work of works) {
    const ticketId = workTicketId(work)
    if (!ticketId || workerByTicket.has(ticketId) || activeTickets.has(ticketId)
      || !work.control?.assignment && !work.outcome && !work.update
      || !['success', 'failed', 'stopped'].includes(work?.status)) continue
    workerByTicket.set(ticketId, { item: null, createdAt: work?.brief?.createdAt ?? 0,
      updatedAt: work?.outcome?.updatedAt ?? work?.update?.updatedAt ?? work?.brief?.createdAt ?? 0 })
  }
  const activeWorkers = []
  const historyWorkers = []
  for (const [ticketId, { item, createdAt, updatedAt }] of workerByTicket) {
    const member = membersByTicket.get(ticketId)
    const work = worksByTicket.get(ticketId)
    if (work?.progress && !currentAssignment(work)) continue
    const fallbackStatus = work?.control?.attention?.status === 'waiting' ? 'waiting'
      : member?.state ?? work?.status ?? work?.control?.assignment?.state ?? 'pending'
    const endedAt = work?.outcome?.updatedAt ?? work?.update?.updatedAt ?? updatedAt
    const card = {
      id: `worker:${ticketId}`,
      role: 'worker',
      ticketId,
      title: item?.title || member?.item?.goal || work?.brief?.goal || ticketId,
      status: work?.progress ? workPhase(work) : member?.state === 'stopping' ? 'stopping' : item?.status ?? fallbackStatus,
      observation: work?.progress && item?.generation !== work.control.assignment.generation ? null : item ?? null,
      createdAt,
      updatedAt: endedAt,
    }
    if (activeTickets.has(ticketId)) activeWorkers.push(card)
    else if (item || work) historyWorkers.push(card)
  }
  activeWorkers.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  historyWorkers.sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))

  return {
    active: [router, ...activeWorkers].filter(Boolean),
    history: historyWorkers.slice(0, ROLE_CARD_HISTORY_LIMIT),
  }
}

export function mergeMessages(existing, incoming) {
  const byId = new Map(existing.map(message => [message.id, message]))
  for (const message of incoming) byId.set(message.id, message)
  return [...byId.values()].sort((left, right) => left.sequence - right.sequence)
}

export function projectTurnCards({ messages, works, sources, preparations }) {
  const visible = new Set(messages.map(message => message.id))
  const sourceMessages = new Map()
  const sourcesByMessage = new Map()
  const byMessage = new Map()
  const empty = () => ({ works: [], sources: [], preparations: [] })
  const unplaced = empty()
  const place = (kind, card, messageId) => {
    if (!visible.has(messageId)) { unplaced[kind].push(card); return }
    if (!byMessage.has(messageId)) byMessage.set(messageId, empty())
    byMessage.get(messageId)[kind].push(card)
  }
  for (const source of sources) {
    const reply = `source-reply:${source.id}`
    const target = visible.has(reply) ? reply : source.mainMessageId
    sourceMessages.set(JSON.stringify([source.sourceInstanceId, source.sourceEventId]), target)
    if (source.mainMessageId) sourcesByMessage.set(source.mainMessageId, target)
    place('sources', source, target)
  }
  for (const work of works) {
    const original = work.brief.mainMessageId
    const reply = work.brief.sourceHandoffId ? `source-reply:${work.brief.sourceHandoffId}` : `reply:${original}`
    place('works', work, visible.has(original) ? original : sourcesByMessage.get(original) ?? reply)
  }
  for (const preparation of preparations) {
    const target = sourceMessages.get(JSON.stringify([preparation.sourceInstanceId, preparation.eventId]))
    place('preparations', preparation, target)
  }
  return { byMessage, unplaced }
}

export function projectNativeTurnCards({ works, sources, preparations }, messageIds, unmatched = false) {
  const includes = id => unmatched ? !messageIds.has(id) : messageIds.has(id)
  const matchedSources = sources.filter(source => includes(source.mainMessageId))
  const matched = new Set(matchedSources.map(source => JSON.stringify([source.sourceInstanceId, source.sourceEventId])))
  const sourceKeys = new Set(sources.map(source => JSON.stringify([source.sourceInstanceId, source.sourceEventId])))
  return {
    works: works.filter(work => includes(work.brief.mainMessageId)),
    sources: matchedSources,
    preparations: preparations.filter(preparation => {
      const key = JSON.stringify([preparation.sourceInstanceId, preparation.eventId])
      return matched.has(key) || unmatched && !sourceKeys.has(key)
    }),
  }
}

export function rebaseRoleDraft(base, draft, latest) {
  const merged = JSON.parse(JSON.stringify(latest))
  for (const role of ['main', 'router', 'worker']) {
    if (!draft[role]) continue
    const edited = draft[role].model
    const original = base[role].model
    // The route of a follower can change as a consequence of editing Main alone.
    const followsMain = draft[role].modelSource === 'main'
    const sourceChanged = followsMain !== (base[role].modelSource === 'main')
    const routeChanged = edited.provider !== original.provider || edited.model !== original.model
    if (sourceChanged) merged[role].modelSource = draft[role].modelSource
    if (!followsMain && (routeChanged || sourceChanged)) {
      const current = latest[role].model
      if (current.provider !== edited.provider || current.model !== edited.model) merged[role].model = { ...edited }
      if (role !== 'main') merged[role].modelSource = 'custom'
    }
    if (edited.effort !== original.effort) {
      if (edited.effort === undefined) delete merged[role].model.effort
      else merged[role].model.effort = edited.effort
    }
    if (draft[role].instructions !== base[role].instructions) merged[role].instructions = draft[role].instructions
  }
  return resolveRoleModels(merged)
}
