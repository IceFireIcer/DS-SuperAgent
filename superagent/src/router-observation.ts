import { redactObservationText } from './context-observations.js'
import type { Assignment, ReadyReport, StopState } from './execution.js'
import type { MainBinding } from './main-conversation.js'
import { CoreError, identifier, type Work } from './model.js'
import { routerHandoffHistory } from './router-handoff-history.js'
import { readSourceWorkIndex, type SourceCenterAccess } from './source-center.js'
import type { AsyncTx } from './storage.js'
import { changedTarget, checkpointBasis, latestWorkCheckpoint, type WorkCheckpoint } from './work-checkpoints.js'
import type { MainWorkBrief, MainWorkIntent, MainWorkItem, MainWorkOutcome, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'
import type { ThreadSubscription } from './work-inputs.js'
import { observationId } from './work-observations.js'

type CanRead = (trigger: Work['trigger']) => boolean
type RouterSource = Pick<Work['trigger']['source'], 'actorId' | 'sourceInstanceId'>
type TicketLink = { workBriefId: string; workItemId?: string; ticketId?: string }

const unavailable = () => new CoreError('NOT_FOUND', 'This delegation is unavailable in the selected conversation.')
const text = (value?: string) => redactObservationText(value ?? '').trim()
const requirements = ({ goal, constraints, acceptanceCriteria }: MainWorkIntent) => ({
  goal: text(goal), constraints: text(constraints), acceptanceCriteria: text(acceptanceCriteria),
})

function belongs(brief: MainWorkBrief | undefined, id: string, binding: MainBinding, source?: RouterSource): brief is MainWorkBrief {
  return !!brief && brief.id === id && brief.instanceId === binding.instanceId && brief.mainId === binding.mainId
    && brief.routerSessionId === binding.routerSessionId && (!brief.workspace || brief.workspace.instanceId === binding.instanceId)
    && (!brief.authorization || brief.authorization.kind === 'authorized-main-actor'
      && brief.authorization.actorId === source?.actorId && brief.authorization.sourceInstanceId === source?.sourceInstanceId)
}

async function subscriptions(tx: AsyncTx, ticketId: string) {
  const kind = 'ticket-thread-subscription'
  const prefix = `${JSON.stringify([kind, ticketId])}:`
  const rows: ThreadSubscription[] = []
  let after = prefix
  do {
    const page = await tx.scan<ThreadSubscription>(kind, { after, limit: 100 })
    for (const entry of page.items) {
      if (!entry.id.startsWith(prefix)) break
      rows.push(entry.value)
    }
    if (!page.cursor?.startsWith(prefix)) break
    after = page.cursor
  } while (after)
  const result = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (row.instanceId !== tx.instanceId || row.ticketId !== ticketId || !row.id || seen.has(row.id)) continue
    const live = await tx.get<ThreadSubscription>('thread-subscription', row.id)
    if (!live || live.id !== row.id || live.instanceId !== tx.instanceId || live.ticketId !== ticketId
      || live.threadId !== row.threadId || live.mode !== row.mode || live.sourceInstanceId !== row.sourceInstanceId) continue
    seen.add(row.id)
    result.push({ threadId: text(live.threadId), mode: live.mode, required: live.required })
  }
  return result
}

async function ticketFacts(tx: AsyncTx, brief: MainWorkBrief, item: MainWorkItem | undefined, ticketId: string, canRead: CanRead) {
  const workItemId = item?.id ?? brief.id
  const matches = (link: TicketLink) => link.workBriefId === brief.id && (link.workItemId ?? brief.id) === workItemId
  const reverse = await tx.get<TicketLink>('work-ticket', ticketId)
  if (!reverse || !matches(reverse) || (item || reverse.ticketId !== undefined) && reverse.ticketId !== ticketId) return
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId) return
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!trigger || trigger.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId || !canRead(trigger)
    || brief.authorization && (trigger.source.actorId !== brief.authorization.actorId
      || trigger.source.sourceInstanceId !== brief.authorization.sourceInstanceId)
    || brief.sourceEventId && trigger.eventId && brief.sourceEventId !== trigger.eventId) return

  const head = await tx.get<Assignment>('assignment', ticketId)
  const assignment = head?.ticketId === ticketId && head.id && head.generation && head.sessionId ? head : undefined
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  const current = intent?.instanceId === tx.instanceId && intent.ticketId === ticketId ? intent : undefined
  const directionVersion = ticket.directionVersion ?? 1
  const report = current?.state === 'ready' && current.reason === 'ready-report' && assignment && !ticket.constraint
    ? await tx.get<ReadyReport>('report', ticketId) : undefined
  const ready = assignment && assignment.state !== 'stopping' && report?.kind === 'ready' && report.ticketId === ticketId
    && report.directionVersion === directionVersion && report.assignmentId === assignment.id && report.sessionId === assignment.sessionId
    ? report : undefined
  const outcome = await tx.get<MainWorkOutcome>('work-outcome', workItemId)
  const result = outcome && matches(outcome) && outcome.ticketId === ticketId && assignment && outcome.updatedAt >= assignment.createdAt
    && (outcome.reportId ? outcome.reportId === ready?.id : outcome.status !== 'success') ? outcome : undefined
  const saved = await latestWorkCheckpoint(tx, ticketId)
  const checkpoint = saved && !saved.invalidatedBy && saved.directionVersion === directionVersion
    && (!saved.workBriefId || saved.workBriefId === brief.id) && (!saved.workItemId || saved.workItemId === workItemId)
    && (!saved.assignmentId || assignment && saved.assignmentId === assignment.id && saved.generation === assignment.generation) ? saved : undefined
  const stopId = ticket.constraint?.kind === 'stopped' && ticket.constraint.stopId
  const stop = stopId && await tx.get<StopState>('stop-state', stopId)
  const stopped = stop && stop.instanceId === tx.instanceId && stop.ticketId === ticketId && stop.assignmentId === assignment?.id
    && stop.resumedAt === undefined && stop.state === 'stopped' && !stop.pendingDeviceConfirmation && stop.cancellationConfirmedAt !== undefined
  return { ticket, assignment, intent: current, ready, result, checkpoint, stopped, goal: text(item?.goal ?? brief.goal) }
}

type TicketFacts = NonNullable<Awaited<ReturnType<typeof ticketFacts>>>

function executionStatus({ ticket, assignment, intent, ready, result, stopped }: TicketFacts) {
  if (ticket.constraint?.kind === 'stopped') return stopped ? 'stopped' : 'stopping'
  if (assignment?.state === 'stopping') return 'stopping'
  if (ticket.constraint?.kind === 'waiting-human') return 'waiting'
  if (ready) return 'reported'
  if (assignment && intent?.reason === 'worker-failed' && intent.failure?.assignmentId === assignment.id) return 'failed'
  if (ticket.state === 'ended' || assignment?.state === 'ended') return 'ended'
  if (!assignment) return 'accepted'
  if (intent?.reason === 'worker-idle') return 'failed'
  if (intent?.reason === 'environment-waiting' || intent?.reason === 'setup-failed') return 'blocked'
  if (assignment.state === 'running' && intent?.state === 'running'
    && (intent.reason === 'worker-running' || intent.reason === 'worker-background')) return 'running'
  return assignment.state === 'pending' ? 'assigned' : result?.status === 'blocked' ? 'blocked' : 'unconfirmed'
}

async function prerequisite(tx: AsyncTx, dependency: WorkCheckpoint['dependencies'][number], tickets: Map<string, TicketFacts>) {
  // A reference to another conversation is not a grant to read its Ticket or report.
  const facts = tickets.get(dependency.ticketId)
  if (!facts) return { status: 'unverified' } as const
  const { ticket, goal, ready } = facts
  const target = { ticketId: ticket.id, goal, requiredVersion: dependency.directionVersion, currentVersion: ticket.directionVersion ?? 1 }
  const basis = await checkpointBasis(tx, ticket.id)
  if (!basis || dependency.directionVersion === undefined || !dependency.targetVersion) return { ...target, status: 'unverified' }
  if (basis.directionVersion !== dependency.directionVersion || basis.targetVersion !== dependency.targetVersion
    || dependency.reportId && ready && dependency.reportId !== ready.id) return { ...target, status: 'changed' }
  return { ...target, status: ready ? 'satisfied' : 'pending' }
}

async function planFor(tx: AsyncTx, brief: MainWorkBrief, canRead: CanRead, tickets: Map<string, TicketFacts>) {
  const split = await tx.get<MainWorkSplit>('work-split', brief.id)
  if (split && (split.workBriefId !== brief.id || brief.sourceEventId && split.sourceEventId !== brief.sourceEventId)) return
  const parent = await tx.get<MainWorkReceipt>('work-receipt', brief.id)
  if (parent && parent.workBriefId !== brief.id) return
  const rows = []
  // Before split plans, a single work item used the brief itself as its identity.
  const ids = split?.itemIds ?? (parent?.ticketId || parent?.status === 'rejected' ? [brief.id] : [])
  for (const id of new Set(ids)) {
    const item = split && await tx.get<MainWorkItem>('work-item', id)
    if (split && (!item || item.id !== id || item.workBriefId !== brief.id || item.sourceEventId !== split.sourceEventId)) return
    const receipt = split ? await tx.get<MainWorkReceipt>('work-receipt', id) : parent
    if (receipt && (receipt.workBriefId !== brief.id || (receipt.workItemId ?? brief.id) !== id)) return
    // The two ticket indexes can commit before the routing receipt is updated.
    const forward = item && await tx.get<TicketLink>('work-item-ticket', id)
    const ticketId = receipt?.ticketId ?? forward?.ticketId
    if (ticketId && (receipt?.status === 'rejected' || item && (forward?.workBriefId !== brief.id
      || forward.workItemId !== id || forward.ticketId !== ticketId))) return
    const facts = ticketId ? await ticketFacts(tx, brief, item, ticketId, canRead) : undefined
    if (ticketId && !facts) return
    rows.push({ id, item, receipt, facts })
  }
  for (const { facts } of rows) if (facts) tickets.set(facts.ticket.id, facts)
  return { brief, parent, rows }
}

type Plan = NonNullable<Awaited<ReturnType<typeof planFor>>>

export async function projectRouterItem(tx: AsyncTx, brief: MainWorkBrief, row: Plan['rows'][number], tickets: Map<string, TicketFacts>, selected: boolean) {
  const { id, item, receipt, facts } = row
  const intake = receipt?.status ?? 'routing'
  const status = facts && (facts.assignment || intake === 'accepted') ? executionStatus(facts) : intake === 'accepted' ? 'unlinked' : intake
  const dependencies = []
  let checkpoint = facts?.checkpoint
  if (checkpoint) {
    const basis = await checkpointBasis(tx, checkpoint.ticketId)
    if (!basis || changedTarget(checkpoint, basis)) checkpoint = undefined
  }
  if (checkpoint) {
    for (const dependency of checkpoint.dependencies) dependencies.push(await prerequisite(tx, dependency, tickets))
  }
  const assignment = facts?.assignment
  const ticketId = facts?.ticket.id
  const nextStep = text(facts?.result?.nextStep ?? checkpoint?.nextStep ?? receipt?.nextStep)
  return { workItemId: id, ...requirements(item ?? brief), intake, status, nextStep, dependencies,
    ...(facts?.ready && facts.result?.reportId !== facts.ready.id ? { awaitingUpdate: true } : {}),
    ...(receipt?.reason ? { reason: text(receipt.reason) } : {}),
    ...(checkpoint ? { plan: text(checkpoint.plan), requiresReplan: checkpoint.requiresReplan } : {}),
    ...(facts ? { ticketId: facts.ticket.id, directionVersion: facts.ticket.directionVersion ?? 1 } : {}),
    ...(assignment ? { assignment: { id: assignment.id, generation: assignment.generation, sessionId: assignment.sessionId,
      state: assignment.state, environmentId: assignment.environment?.id } } : {}),
    subscriptions: selected && ticketId ? await subscriptions(tx, ticketId) : [] }
}

function summarize(plan: Plan, items: Awaited<ReturnType<typeof projectRouterItem>>[]) {
  const { brief, parent } = plan
  const active = items.filter(item => item.awaitingUpdate
    || !['rejected', 'ended', 'reported', 'success', 'stopped', 'failed'].includes(item.status))
  const blocked = active.find(item => item.dependencies.some(dependency => dependency.status !== 'satisfied'))
  const pending = active.find(item => !item.assignment)
  const focus = blocked ?? pending ?? active[0] ?? items.find(item => item.status === 'rejected') ?? items[0]
  const status = blocked ? 'waiting' : pending ? 'pending' : active.length ? 'coordinating'
    : focus?.status ?? (parent?.status === 'rejected' ? 'rejected' : parent?.status === 'accepted' ? 'unlinked' : 'pending')
  return { workBriefId: brief.id, observationId: observationId({ version: 1, role: 'router', workBriefId: brief.id }),
    title: text(brief.originalUserText || brief.goal).slice(0, 160), createdAt: brief.createdAt, status,
    total: items.length, assigned: items.filter(item => item.assignment).length,
    accepted: items.filter(item => item.intake === 'accepted').length, rejected: items.filter(item => item.intake === 'rejected').length,
    nextStep: (focus?.nextStep || text(parent?.nextStep)).slice(0, 256) }
}

export async function readRouterPlans(tx: AsyncTx, include: (brief: MainWorkBrief, id: string) => boolean, canRead: CanRead, workBriefId?: string) {
  const tickets = new Map<string, TicketFacts>()
  const plans: Plan[] = []
  let after: string | undefined
  do {
    const page = await tx.scan<MainWorkBrief>('work-brief', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value } of page.items) {
      if (!include(value, id)) continue
      const plan = await planFor(tx, value, canRead, tickets)
      if (plan) plans.push(plan)
      else if (id === workBriefId) throw unavailable()
    }
    after = page.cursor
  } while (after)
  return { plans, tickets }
}

export async function routerObservation(tx: AsyncTx, binding: MainBinding, canRead: CanRead, workBriefId?: string,
  source?: RouterSource, access?: SourceCenterAccess) {
  if (binding.instanceId !== tx.instanceId) throw unavailable()
  if (workBriefId !== undefined) {
    identifier(workBriefId, 'workBriefId')
    if (!belongs(await tx.get<MainWorkBrief>('work-brief', workBriefId), workBriefId, binding, source)) throw unavailable()
  }
  const { plans, tickets } = await readRouterPlans(tx, (brief, id) => belongs(brief, id, binding, source), canRead, workBriefId)
  const items = []
  const counts = { pending: 0, coordinating: 0, waiting: 0 }
  let selected
  for (const plan of plans) {
    const { brief, rows } = plan
    const chosen = brief.id === workBriefId
    const details = await Promise.all(rows.map(row => projectRouterItem(tx, brief, row, tickets, chosen && !access)))
    const summary = summarize(plan, details)
    items.push(summary)
    const { status } = summary
    if (status === 'pending' || status === 'coordinating' || status === 'waiting') counts[status]++
    if (chosen) {
      const history = await routerHandoffHistory(tx, brief, details, tickets)
      const index = access && await readSourceWorkIndex(tx, details.flatMap(item => item.ticketId ? [item.ticketId] : []), access)
      const workItems = details.map(item => {
        const sources = item.ticketId && index?.get(item.ticketId)
        return sources ? { ...item, ...sources } : item
      })
      selected = { ...summary, ...requirements(brief), items: workItems, ...history,
        requestedItems: details.length ? [] : (brief.requestedItems ?? []).map(requirements) }
    }
  }
  if (workBriefId && !selected) throw unavailable()
  items.sort((left, right) => right.createdAt - left.createdAt || left.workBriefId.localeCompare(right.workBriefId))
  return { instanceId: tx.instanceId, mainId: binding.mainId, conversationId: binding.conversationId, counts, items,
    ...(selected ? { selected } : {}) }
}
