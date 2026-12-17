import type { Attention } from './attention.js'
import type { BrowserOperation } from './browser-resources.js'
import { redactObservationText } from './context-observations.js'
import type { Effect } from './effects.js'
import type { Assignment, ReadyReport } from './execution.js'
import { navigationScope } from './main-navigation.js'
import type { Work } from './model.js'
import { memoryMainIn } from './project-index.js'
import type { SourceProjection } from './source-events.js'
import type { AsyncTx } from './storage.js'
import { boardTicket } from './work-board-facts.js'
import { changedTarget, checkpointBasis, latestWorkCheckpoint, type WorkCheckpoint } from './work-checkpoints.js'
import type { MainWorkBrief, MainWorkNotification, MainWorkSplit, MainWorkUpdate } from './work-delegation.js'
import type { ThreadSubscription } from './work-inputs.js'
import { observationId } from './work-observations.js'

interface BoardRow {
  id: string
  workBriefId: string
  conversationId: string
  mainId: string
  ticketId: string | undefined
  directionVersion: number | undefined
  generation: string | undefined
  status: string
  reportId: string | undefined
  resultReview?: { reportId: string | undefined; generation: string | undefined; directionVersion: number; verification: string }
}

interface GraphAccess {
  actorId: string
  sourceInstanceId: string
  clientId?: string | undefined
  canReadTicket(trigger: Work['trigger']): boolean
}

async function directThreads(tx: AsyncTx, ticketId: string, trigger: Work['trigger']) {
  const prefix = `${JSON.stringify(['ticket-thread-subscription', ticketId])}:`
  const threads = new Set<string>()
  let after = prefix
  do {
    const page = await tx.scan<ThreadSubscription>('ticket-thread-subscription', { after, limit: 100 })
    for (const { id, value } of page.items) {
      if (!id.startsWith(prefix)) return [...threads]
      if (!value.id || value.ticketId !== ticketId || value.instanceId !== tx.instanceId || value.mode !== 'worker') continue
      if (value.sourceInstanceId !== trigger.source.sourceInstanceId && (value.sourceInstanceId !== trigger.deliveryOrigin?.source.sourceInstanceId
        || value.threadId !== trigger.deliveryOrigin?.threadId)) continue
      const live = await tx.get<ThreadSubscription>('thread-subscription', value.id)
      if (live?.id === value.id && live.ticketId === ticketId && live.instanceId === tx.instanceId && live.mode === 'worker'
        && live.sourceInstanceId === value.sourceInstanceId && live.threadId && live.threadId === value.threadId) {
        threads.add(redactObservationText(live.threadId))
      }
    }
    after = page.cursor ?? ''
  } while (after.startsWith(prefix))
  return [...threads]
}

async function currentResult(tx: AsyncTx, row: BoardRow, ticket: Work['ticket'], assignment: Assignment) {
  if (!row.reportId || ticket.constraint || assignment.state === 'stopping') return
  // The board's review summary also checks stop records, external operations and assignment ownership.
  const review = row.resultReview
  if (review?.reportId !== row.reportId || review.directionVersion !== row.directionVersion || review.generation !== row.generation) return
  const intent = await tx.get<Work['intent']>('intent', ticket.id)
  if (intent?.ticketId !== ticket.id || intent.instanceId !== tx.instanceId || intent.state !== 'ready' || intent.reason !== 'ready-report') return
  const report = await tx.get<ReadyReport>('report', ticket.id)
  if (!report || report.kind !== 'ready' || report.ticketId !== ticket.id || report.id !== row.reportId
    || report.assignmentId !== assignment.id || report.sessionId !== assignment.sessionId || report.directionVersion !== row.directionVersion) return
  const update = await tx.get<MainWorkUpdate>('work-update-head', row.id)
  const notice = update && await tx.get<MainWorkNotification>('work-update', update.id)
  const notified = update && notice?.mainId === row.mainId && notice.update?.id === update.id && update.status === 'success'
    && notice.update.status === 'success' && notice.receipt?.status === 'accepted' && notice.outcome?.status === 'success'
    && notice.outcome.reportId === report.id && [update, notice.update, notice.receipt, notice.outcome].every(fact =>
      fact.workBriefId === row.workBriefId && (fact.workItemId ?? fact.workBriefId) === row.id && fact.ticketId === ticket.id)
  return { reportId: report.id, ...(notified ? { updateId: update.id } : {}) }
}

async function targetCurrent(tx: AsyncTx, ticketId: string, trigger: Work['trigger'], checkpoint?: WorkCheckpoint) {
  const processing = await tx.get<{ paused: boolean }>('processing-state', JSON.stringify(['processing-state', trigger.source.sourceInstanceId]))
  if (processing?.paused) return false
  const head = await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticketId]))
  if (head) {
    const attention = await tx.get<Attention>('attention', head.attentionId)
    if (attention?.ticketId !== ticketId || attention.id !== head.attentionId || attention.status === 'waiting') return false
  }
  const source = trigger.deliveryOrigin ?? trigger
  if (source.threadId && source.nativeVersion) {
    const key = JSON.stringify([tx.instanceId, source.source.kind, source.source.sourceInstanceId, source.threadId, source.eventId])
    const projection = await tx.get<SourceProjection>('source-object', key)
    if (projection?.state !== 'current' || projection.version.order !== source.nativeVersion.order
      || projection.version.value !== source.nativeVersion.value) return false
  }
  const scope = trigger.workspace
  if (scope) {
    const workspace = await tx.get<{ revision: number; projectIds: string[] }>('workspace-registry', scope.workspaceId)
    const project = await tx.get<{ revision: number; environmentIds: string[] }>('workspace-registry', scope.projectId)
    if (!workspace?.projectIds?.includes(scope.projectId) || !project?.environmentIds?.includes(scope.environmentId)
      || workspace.revision !== scope.workspaceRevision || project.revision !== scope.projectRevision) return false
  }
  for (const id of checkpoint?.externalOperationIds ?? []) {
    if ((await tx.get<{ state: string }>('operation-policy', `execution:${id}`))?.state !== 'succeeded') return false
  }
  return true
}

async function ticketFacts(tx: AsyncTx, row: BoardRow, access: GraphAccess) {
  const { id, workBriefId, ticketId, directionVersion, generation } = row
  if (!ticketId) return
  const work = await boardTicket(tx, workBriefId, id, access.canReadTicket)
  if (work?.ticket?.id !== ticketId || !work.trigger || (work.ticket.directionVersion ?? 1) !== directionVersion) return
  if (work.receipt?.status !== 'accepted') return { row, facts: { result: undefined } }
  const current = await tx.get<Assignment>('assignment', ticketId)
  const assignment = current?.ticketId === ticketId && current.id && current.sessionId && current.generation
    && current.generation === generation ? current : undefined
  const result = assignment && await currentResult(tx, row, work.ticket, assignment)
  const worker = assignment && { id: assignment.id, generation, state: assignment.state,
    observationId: observationId({ version: 1, role: 'worker', workBriefId, workItemId: id, ticketId }) }
  const subscriptions = await directThreads(tx, ticketId, work.trigger)
  const facts = { worker, subscriptions, result }
  if (access.clientId !== undefined || !work.ticket.mandateId) return { row, facts }
  const saved = await latestWorkCheckpoint(tx, ticketId)
  const basis = await checkpointBasis(tx, ticketId)
  const checkpoint = basis && saved && !saved.invalidatedBy && !saved.requiresReplan && !changedTarget(saved, basis)
    && (!saved.workBriefId || saved.workBriefId === workBriefId) && (!saved.workItemId || saved.workItemId === id)
    && (!saved.assignmentId || saved.assignmentId === assignment?.id && saved.generation === generation) ? saved : undefined
  const available = !!result && row.status === 'reported' && (!saved || !!checkpoint)
    && await targetCurrent(tx, ticketId, work.trigger, checkpoint)
  return { row, facts, checkpoint, targetVersion: basis?.targetVersion, available }
}

type TicketFacts = NonNullable<Awaited<ReturnType<typeof ticketFacts>>>

// Apply the checkpoint recovery read limits once for the page. A partial scan cannot certify a result.
async function unresolvedOperations(tx: AsyncTx, visible: Map<string, TicketFacts>) {
  const required = new Set<string>()
  for (const ticket of visible.values()) {
    for (const entry of ticket.checkpoint?.dependencies ?? []) {
      if (visible.get(entry.ticketId)?.available) required.add(entry.ticketId)
    }
  }
  const unknown = new Set<string>()
  if (!required.size) return unknown
  let after: string | undefined
  for (let count = 0; count < 10; count++) {
    const page = await tx.scan<Effect>('effect', { limit: 100, ...(after ? { after } : {}) })
    for (const { value } of page.items) {
      if (value.state !== 'unknown') continue
      if (required.has(value.scope)) unknown.add(value.scope)
      const id = value.payload?.ticketId
      if (typeof id === 'string' && required.has(id)) unknown.add(id)
    }
    after = page.cursor
    if (!after) break
  }
  if (after) return required
  const resources = await tx.scan<{ id: string }>('browser-resource', { limit: 100 })
  if (resources.cursor) return required
  for (const { value } of resources.items) {
    const lease = await tx.get<{ ticketId: string; operationId?: string }>('browser-lease', value.id)
    if (!lease?.operationId || !required.has(lease.ticketId)) continue
    const operation = await tx.get<BrowserOperation>('browser-operation', lease.operationId)
    if (operation?.ticketId !== lease.ticketId || operation.state === 'pending' || operation.state === 'unknown') unknown.add(lease.ticketId)
  }
  return unknown
}

function prerequisites(current: TicketFacts, visible: Map<string, TicketFacts>, unresolved: Set<string>) {
  const links = []
  const seen = new Set<string>()
  for (const requirement of current.checkpoint?.dependencies ?? []) {
    const { ticketId, directionVersion: requiredVersion, targetVersion, reportId } = requirement
    const upstream = visible.get(ticketId)
    // A checkpoint reference does not authorize reading a different Ticket or reveal a filtered-out branch.
    if (!upstream || upstream === current || seen.has(ticketId)) continue
    seen.add(ticketId)
    const { row, facts } = upstream
    let status = 'pending'
    if (!requiredVersion || !targetVersion || !upstream.targetVersion) status = 'unverified'
    else if (requiredVersion !== row.directionVersion || targetVersion !== upstream.targetVersion
      || reportId && facts.result && facts.result.reportId !== reportId) status = 'changed'
    else if (['failed', 'stopped', 'rejected'].includes(row.status) || row.resultReview?.verification === 'failed') status = 'failed'
    else if (unresolved.has(ticketId) || row.resultReview?.verification === 'expired') status = 'unverified'
    else if (upstream.available) status = 'satisfied'
    links.push({ workItemId: row.id, ticketId, requiredVersion, currentVersion: row.directionVersion, status,
      ...(reportId ? { requiredReportId: reportId } : {}) })
  }
  return links
}

/** Extend a filtered, authorized work-board page inside its read transaction. Never accept rows from the client. */
export async function readWorkGraph(tx: AsyncTx, items: readonly BoardRow[], access: GraphAccess) {
  if (access.clientId !== undefined) await navigationScope(tx, access.actorId, access.clientId)
  const visible = new Map<string, TicketFacts>()
  const rows = []
  for (const row of items) {
    const { workBriefId, mainId, conversationId, id, ticketId, directionVersion, generation, status, reportId } = row
    const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
    if (brief?.id !== workBriefId || brief.mainId !== mainId || brief.instanceId !== tx.instanceId
      || brief.authorization && (brief.authorization.kind !== 'authorized-main-actor' || brief.authorization.actorId !== access.actorId
        || brief.authorization.sourceInstanceId !== access.sourceInstanceId)) continue
    const main = await memoryMainIn(tx, conversationId)
    if (main.mainId !== mainId) continue
    const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
    if (split ? split.workBriefId !== workBriefId || !split.itemIds.includes(id)
      || brief.sourceEventId && brief.sourceEventId !== split.sourceEventId : id !== workBriefId) continue
    const ticket = await ticketFacts(tx, row, access)
    if (!ticket && (ticketId || !brief.authorization)) continue
    if (ticketId && ticket) visible.set(ticketId, ticket)
    const router = brief.routerSessionId && brief.routerSessionId === main.routerSessionId
    const branch = { workItemId: id, workBriefId, mainId, conversationId, ticketId, directionVersion, generation, status, reportId,
      ...(router ? { routerObservationId: observationId({ version: 1, role: 'router', workBriefId }) } : {}) }
    rows.push({ branch, ticket, split, brief })
  }
  const ids = new Map(rows.map(({ branch }) => [branch.workItemId, branch.workBriefId]))
  const unresolved = await unresolvedOperations(tx, visible)
  const branches = rows.map(({ branch, ticket, split, brief }) => ({ ...branch,
    ...(!split || split.itemIds.every(id => ids.get(id) === brief.id) ? { briefTitle: redactObservationText(brief.goal ?? '').slice(0, 160) } : {}),
    ...ticket?.facts, dependencies: ticket ? prerequisites(ticket, visible, unresolved) : [] }))
  if (access.clientId !== undefined) await navigationScope(tx, access.actorId, access.clientId)
  return { instanceId: tx.instanceId, dependenciesAvailable: access.clientId === undefined, branches }
}
