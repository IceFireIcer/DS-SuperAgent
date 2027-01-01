import { requiresLocalReview, type Attention } from './attention.js'
import { redactObservationText } from './context-observations.js'
import type { Deliveries } from './deliveries.js'
import type { Assignment, ReadyReport, SetupState, StatusReport, StopState } from './execution.js'
import { isExecutionPaused } from './execution-pauses.js'
import { loadExecutionSelection } from './execution-target.js'
import { CoreError, type Work } from './model.js'
import { operationBlockedIn } from './operation-receipts.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief, MainWorkControl, MainWorkFollowUp, MainWorkReceipt, MainWorkUpdate } from './work-delegation.js'
import { mcpBlockIn } from './worker-mcp-calls.js'

export const boardStates = {
  routing: 'unassigned', accepted: 'unassigned', pending: 'unassigned',
  assigned: 'running', running: 'running', stopping: 'waiting', waiting: 'waiting',
  paused: 'waiting', blocked: 'waiting', unknown: 'waiting', unconfirmed: 'waiting',
  reported: 'review', ended: 'ended', failed: 'ended', rejected: 'ended', stopped: 'ended',
} as const

type BoardStatus = keyof typeof boardStates
type Link = { workBriefId: string; workItemId?: string; ticketId?: string }
type Decision = { status: BoardStatus; reason?: string; evidence?: string; at?: number; attention?: Attention; report?: ReadyReport }

// A split item can already have a Ticket while its Router receipt still says routing.
export async function boardTicket(tx: AsyncTx, briefId: string, itemId: string, canRead: (trigger: Work['trigger']) => boolean) {
  const belongs = (link: Link) => link.workBriefId === briefId && (link.workItemId ?? briefId) === itemId
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', itemId)
  if (receipt && !belongs(receipt)) return
  const split = briefId !== itemId
  const forward = split ? await tx.get<Link>('work-item-ticket', itemId) : undefined
  const ticketId = receipt?.ticketId ?? forward?.ticketId
  if (!ticketId) return { receipt, ticket: undefined, trigger: undefined }
  const back = await tx.get<Link>('work-ticket', ticketId)
  if (!back || !belongs(back) || (split || back.ticketId !== undefined) && back.ticketId !== ticketId
    || split && (!forward || !belongs(forward) || forward.ticketId !== ticketId)) return
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId) return
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!trigger?.source || trigger.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId || !canRead(trigger)) return
  return { receipt, ticket: receipt ? ticket : undefined, trigger }
}

type TicketFacts = NonNullable<Awaited<ReturnType<typeof boardTicket>>>

async function currentDecision(tx: AsyncTx, work: TicketFacts, assignment: Assignment | undefined): Promise<Decision> {
  const { receipt, ticket } = work
  if (!ticket) {
    if (receipt?.status === 'rejected') return { status: 'rejected', evidence: receipt.reason ?? '', at: receipt.createdAt }
    return { status: receipt?.status === 'routing' ? 'routing' : 'unconfirmed' }
  }
  const { id, constraint, directionVersion = 1 } = ticket
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', id]))
  const stopId = head?.stopId ?? constraint?.stopId
  const stop = stopId && await tx.get<StopState>('stop-state', stopId)
  if (stop && stop.id === stopId && stop.instanceId === tx.instanceId && stop.ticketId === id && stop.resumedAt === undefined) {
    const confirmed = stop.state === 'stopped' && !stop.pendingDeviceConfirmation && stop.cancellationConfirmedAt !== undefined
    return { status: confirmed ? 'stopped' : 'stopping', evidence: stop.reason, at: stop.cancellationConfirmedAt ?? stop.requestedAt }
  }
  if (constraint?.kind === 'stopped' || assignment?.state === 'stopping') return { status: 'stopping' }
  if (constraint?.kind === 'waiting-human') {
    const question = constraint.attentionId && await tx.get<Attention>('attention', constraint.attentionId)
    const latest = await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', id]))
    if (ticket.state !== 'open' || !assignment || !question || !question.destination || question.status !== 'waiting'
      || latest && latest.attentionId !== question.id || question.id !== constraint.attentionId
      || question.instanceId !== tx.instanceId || question.ticketId !== id || question.assignmentId !== assignment.id
      || question.sessionId !== assignment.sessionId || (question.directionVersion ?? 1) !== directionVersion) {
      return { status: 'unconfirmed' }
    }
    return { status: 'waiting', attention: question, evidence: question.evidence ?? question.reason ?? '', at: question.createdAt }
  }
  const intent = await tx.get<Work['intent']>('intent', id)
  if (!intent || intent.ticketId !== id || intent.instanceId !== tx.instanceId) return { status: 'unconfirmed' }
  const { reason } = intent
  if (reason === 'stopping') return { status: 'stopping' }
  if (reason === 'stopped' || reason === 'waiting-human') return { status: 'unconfirmed' }
  if (reason === 'recovery-blocked' || reason === 'recovery-exhausted') return { status: 'unknown', reason }
  try {
    if (await operationBlockedIn(tx, id) || await mcpBlockIn(tx, id)) return { status: 'unknown', reason: 'external-operation' }
  } catch (error) {
    if (!(error instanceof CoreError) || error.code !== 'MCP_OUTCOME_UNKNOWN') throw error
    return { status: 'unknown', reason: 'external-operation' }
  }
  if (reason === 'worker-failed') {
    if (!assignment || intent.failure?.assignmentId !== assignment.id) return { status: 'unconfirmed' }
    return { status: 'failed', at: intent.failure.failedAt, evidence: intent.failure.message }
  }
  const setup = await tx.get<SetupState>('setup', id)
  if (reason === 'setup-failed' || setup?.state === 'failed' && setup.assignmentId === assignment?.id) {
    return { status: 'blocked', reason: 'setup-failed' }
  }
  if (reason === 'ready-report' || intent.state === 'ready') {
    const report = await tx.get<ReadyReport>('report', id)
    if (reason !== 'ready-report' || intent.state !== 'ready' || !assignment || report?.kind !== 'ready' || report.ticketId !== id
      || report.assignmentId !== assignment.id || report.sessionId !== assignment.sessionId || report.directionVersion !== directionVersion) {
      return { status: 'unconfirmed' }
    }
    return { status: 'reported', report, evidence: report.evidence || report.result, at: report.createdAt }
  }
  if (reason === 'worker-idle') return { status: assignment ? 'failed' : 'unconfirmed' }
  if (ticket.state === 'ended') return { status: 'ended' }
  if (await isExecutionPaused(tx, { ticketId: id })) return { status: 'paused' }
  if (['environment-waiting', 'worker-handback', 'handoff-pending', 'slot-queued', 'slot-priority-waiting',
    'recovery-pending', 'worker-not-enabled'].includes(reason)) return { status: 'blocked', reason }
  if (intent.state === 'running') {
    if (assignment?.state !== 'running' || !['worker-running', 'worker-background'].includes(reason)) return { status: 'unconfirmed' }
    return { status: 'running', reason }
  }
  if (reason === 'worker-running') return { status: 'unconfirmed' }
  if (reason === 'worker-background' || reason === 'setup-pending' || reason === 'context-rollover' || reason === 'followup-pending') {
    return { status: assignment ? 'blocked' : 'unconfirmed', reason }
  }
  if (assignment?.state === 'pending') return { status: 'assigned' }
  if (assignment?.state === 'ended') return { status: 'ended' }
  if (assignment) return { status: 'unconfirmed' }
  if (receipt?.status === 'routing') return { status: 'routing' }
  return { status: receipt?.status === 'accepted' ? 'accepted' : 'unconfirmed' }
}

function currentQuestion(itemId: string, ticket: Work['ticket'], assignment: Assignment, attention: Attention,
  actorId: string, sourceInstanceId: string, writable: boolean) {
  const { id, sequence, status, assignmentId, sessionId, directionVersion, question, options, freeText, reason, evidence, impact, view } = attention
  const projected: MainWorkControl['attention'] = { id, version: sequence, status, assignmentId, sessionId, question, options,
    ...(requiresLocalReview(attention) ? { localOnly: true } : {}),
    ...(attention.connectorRequest ? { connectorRequest: structuredClone(attention.connectorRequest) } : {}),
    freeText: freeText ?? true, ...(directionVersion !== undefined ? { directionVersion } : {}), ...(reason ? { reason } : {}),
    ...(evidence ? { evidence } : {}), ...(impact ? { impact } : {}), ...(view ? { view } : {}) }
  const canAnswer = writable && (attention.destination.sourceInstanceId !== sourceInstanceId || attention.destination.actorId === actorId)
  if (!canAnswer) projected.unavailable = 'permission'
  return { workItemId: itemId, ticketId: ticket.id, ticketVersion: ticket.directionVersion ?? 1,
    assignment: { id: assignment.id, generation: assignment.generation, sessionId: assignment.sessionId, state: assignment.state },
    attention: projected, permissions: { actorId, canAnswer } }
}

export interface BoardAccess {
  actorId: string
  sourceInstanceId: string
  writable: boolean
  canAnswer: boolean
  deliveries: Pick<Deliveries, 'list'>
}

export async function boardFacts(tx: AsyncTx, brief: MainWorkBrief, id: string, work: TicketFacts, access: BoardAccess) {
  const { ticket, receipt, trigger } = work
  const current = ticket && await tx.get<Assignment>('assignment', ticket.id)
  const assignment = current && current.ticketId === ticket?.id && current.id && current.sessionId && current.generation ? current : undefined
  const decision = await currentDecision(tx, work, assignment)
  const { status, reason, attention, report } = decision
  const directionVersion = ticket ? ticket.directionVersion ?? 1 : undefined
  const selected = ticket && !assignment?.environment ? await loadExecutionSelection(tx, ticket.id) : undefined
  const environment = assignment?.environment ?? (selected?.ticketId === ticket?.id ? selected?.selected : undefined)
    ?? brief.workspace?.environment ?? trigger?.workspace?.environment
  const deviceId = environment?.id ?? brief.environmentId ?? trigger?.environmentId
  const question = attention && assignment && ticket ? currentQuestion(id, ticket, assignment, attention,
    access.actorId, access.sourceInstanceId, access.writable && access.canAnswer) : undefined
  const delivery = report && ticket && (await access.deliveries.list(tx, ticket.id)).findLast(row => row.instanceId === tx.instanceId
    && row.ticketId === ticket.id && row.reportId === report.id && row.directionVersion === directionVersion
    && ['result', 'answer'].includes(row.purpose))
  const failure = delivery?.state === 'unknown' || delivery?.state === 'dropped'
  const effective = failure ? 'unknown' : status
  const canChange = Boolean(access.writable && ticket?.state === 'open' && receipt?.status === 'accepted'
    && !['unconfirmed', 'stopped', 'stopping', 'ended'].includes(effective))
  const canStop = canChange && !report && (!current || assignment)
  // Neither older status reports nor Router updates carry a direction version.
  let evidence = decision.evidence
  let observedAt = decision.at
  if (!evidence && (!directionVersion || directionVersion === 1)) {
    const latest = ticket && assignment && await tx.get<StatusReport>('status-report', `${JSON.stringify(['status-report', ticket.id])}:current`)
    const update = await tx.get<MainWorkUpdate>('work-update-head', id)
    if (latest && latest.ticketId === ticket?.id && latest.assignmentId === assignment?.id && latest.createdAt >= (observedAt ?? 0)) {
      evidence = latest.text
      observedAt = latest.createdAt
    }
    if (update && update.workBriefId === brief.id && (update.workItemId ?? brief.id) === id && update.ticketId === ticket?.id
      && update.status === status && update.createdAt >= (observedAt ?? assignment?.createdAt ?? 0)) {
      evidence = update.summary
      observedAt = update.createdAt
    }
  }
  return { id, state: boardStates[effective], status: effective, reason, directionVersion, ticketId: ticket?.id,
    deviceId, deviceKind: environment?.kind, generation: assignment?.generation, observedAt,
    evidence: evidence && redactObservationText(evidence).slice(0, 512),
    nextStep: status === 'routing' || status === 'accepted' || status === 'rejected' ? receipt?.nextStep : undefined,
    reportId: report?.id, delivery: delivery?.state, question, canChange,
    ...(canStop ? { stop: { expectedTicketVersion: directionVersion, ...(assignment ? { expectedGeneration: assignment.generation } : {}) } } : {}) }
}

export async function boardNotes(tx: AsyncTx, row: { id: string; ticketId: string | undefined; workBriefId: string; mainId: string;
  directionVersion: number | undefined }, access: BoardAccess) {
  if (!row.ticketId) return []
  const prefix = `${JSON.stringify(['work-follow-up', row.id])}:`
  const notes = []
  let after = prefix
  do {
    const page = await tx.scan<MainWorkFollowUp>('work-follow-up', { limit: 100, after })
    for (const { id, value } of page.items) {
      if (!id.startsWith(prefix)) break
      if (value.authorization && (value.authorization.actorId !== access.actorId || value.authorization.sourceInstanceId !== access.sourceInstanceId)) continue
      if (value.directionVersion === row.directionVersion && value.instanceId === tx.instanceId && value.workItemId === row.id && value.workBriefId === row.workBriefId
        && value.mainId === row.mainId && value.ticketId === row.ticketId) notes.push(value)
    }
    after = page.cursor ?? ''
  } while (after.startsWith(prefix))
  return notes.sort((a, b) => a.createdAt - b.createdAt).map(({ id, text }) => ({ id, text: redactObservationText(text) }))
}
