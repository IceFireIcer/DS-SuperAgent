import { createHash } from 'node:crypto'
import type { ClientIdentity } from './client-access.js'
import { canonicalJson } from './commands.js'
import { redactObservationText } from './context-observations.js'
import type { Assignment, StopState } from './execution.js'
import { isExecutionPaused } from './execution-pauses.js'
import { mainPrefix, type MainWorkDirection } from './main-conversation.js'
import { navigationScope } from './main-navigation.js'
import type { mainWorkDetail, MainWorkDetailRequest } from './main-work-detail.js'
import { CoreError, identifier, type DesktopSource, type Work } from './model.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief, MainWorkFollowUp, MainWorkFollowUpStatus, MainWorkItem, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'
import { directionEvidence, directionPage, directionPeers, recordedRun } from './work-direction-evidence.js'
import type { WorkInput, WorkOwnership } from './work-inputs.js'

export interface WorkDirectionCommand extends MainWorkDirection {
  expectedTicketVersion?: number
  expectedGeneration?: string
}
export interface WorkDirectionRequest extends MainWorkDetailRequest {
  directionHistory?: boolean
  directionCursor?: string
  directionCommandId?: string
}
type Link = { workBriefId: string; workItemId: string; ticketId: string }

const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const changed = () => new CoreError('TICKET_VERSION_CONFLICT', 'Refresh the selected work item before adding a requirement.')
const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'This direction belongs to a different source.')

function checkExpectation({ expectedTicketVersion, expectedGeneration }: WorkDirectionCommand) {
  if (expectedGeneration !== undefined) identifier(expectedGeneration, 'expectedGeneration')
  if (expectedTicketVersion !== undefined && (!Number.isSafeInteger(expectedTicketVersion) || expectedTicketVersion < 1)) {
    throw new CoreError('INVALID_INPUT', 'A direction needs a positive Ticket version.')
  }
  if (expectedGeneration !== undefined && expectedTicketVersion === undefined) {
    throw new CoreError('INVALID_INPUT', 'A Worker generation needs its Ticket version.')
  }
}

export function workDirectionFingerprint(request: WorkDirectionCommand) {
  checkExpectation(request)
  const fields = [request.workItemId, request.ticketId, request.text.trim()]
  // Keep the command identity compatible with records created before snapshot checks existed.
  return digest(request.expectedTicketVersion === undefined ? fields
    : [...fields, request.expectedTicketVersion, request.expectedGeneration ?? null])
}

async function targetIn(tx: AsyncTx, mainId: string, workItemId: string, ticketId: string) {
  const item = await tx.get<MainWorkItem>('work-item', workItemId)
  if (item?.id !== workItemId) throw changed()
  const { workBriefId } = item
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', workItemId)
  const linked = (row?: Link) => row?.workItemId === workItemId && row.ticketId === ticketId && row.workBriefId === workBriefId
  if (!brief || brief.id !== workBriefId || brief.mainId !== mainId || brief.instanceId !== tx.instanceId
    || brief.workspace && brief.workspace.instanceId !== tx.instanceId
    || split?.workBriefId !== workBriefId || !split.itemIds.includes(workItemId) || split.sourceEventId !== item.sourceEventId
    || brief.sourceEventId && brief.sourceEventId !== item.sourceEventId
    || receipt?.status !== 'accepted' || receipt.workBriefId !== workBriefId || receipt.workItemId !== workItemId
    || receipt.ticketId && receipt.ticketId !== ticketId || !linked(await tx.get<Link>('work-item-ticket', workItemId))
    || !linked(await tx.get<Link>('work-ticket', ticketId))) throw changed()
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  if (!ticket || ticket.id !== ticketId || ticket.instanceId !== tx.instanceId
    || assignment && (assignment.ticketId !== ticketId || !assignment.generation || !assignment.sessionId)) throw changed()
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!trigger || trigger.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId
    || trigger.eventId !== item.sourceEventId || brief.authorization
    && (brief.authorization.sourceInstanceId !== trigger.source.sourceInstanceId || brief.authorization.actorId !== trigger.source.actorId)) throw denied()
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
  const stop = head && await tx.get<StopState>('stop-state', head.stopId)
  if (head && (!stop || stop.instanceId !== tx.instanceId || stop.ticketId !== ticketId || stop.id !== head.stopId)) throw changed()
  const stopped = stop && stop.resumedAt === undefined || assignment?.state === 'stopping' || ticket.constraint?.kind === 'stopped'
  const paused = !stopped && await isExecutionPaused(tx, { ticketId, workItemId, workBriefId })
  const blocked = stopped ? 'stopped' : paused ? 'paused' : ticket.constraint ? 'waiting' : undefined
  return { brief, item, split, ticket, trigger, assignment, blocked, version: ticket.directionVersion ?? 1 }
}

// Call inside directWork's command transaction after replay and before adding the Main message.
export async function assertWorkDirectionIn(tx: AsyncTx, request: WorkDirectionCommand, mainId: string) {
  checkExpectation(request)
  if (request.instanceId !== tx.instanceId) throw denied()
  if (request.clientId !== undefined) await navigationScope(tx, mainId, request.clientId, true)
  if (request.expectedTicketVersion === undefined) return
  const target = await targetIn(tx, mainId, request.workItemId, request.ticketId)
  if (target.version !== request.expectedTicketVersion || target.blocked) throw changed()
  if (target.assignment?.generation !== request.expectedGeneration) {
    throw new CoreError('STALE_ASSIGNMENT', 'The Worker generation changed. Refresh this work item.')
  }
}

type Target = Awaited<ReturnType<typeof targetIn>>

function belongs(note: MainWorkFollowUp, target: Target, source: DesktopSource) {
  const { item, brief, ticket, version } = target
  return note.instanceId === brief.instanceId && note.mainId === brief.mainId && note.workBriefId === brief.id
    && note.workItemId === item.id && note.originalSourceEventId === item.sourceEventId && note.ticketId === ticket.id
    && Number.isSafeInteger(note.directionVersion) && note.directionVersion > 0 && note.directionVersion <= version
    && (!note.authorization || note.authorization.sourceInstanceId === source.sourceInstanceId && note.authorization.actorId === source.actorId)
}

async function followUps(tx: AsyncTx, target: Target, source: DesktopSource) {
  const prefix = `${JSON.stringify(['work-follow-up', target.item.id])}:`
  const notes: MainWorkFollowUp[] = []
  let after = prefix
  for (let page = 0; page < 10; page++) {
    const rows = await tx.scan<MainWorkFollowUp>('work-follow-up', { after, limit: 100 })
    for (const { id, value } of rows.items) {
      if (!id.startsWith(prefix)) return notes
      if (belongs(value, target, source)) notes.push(value)
    }
    if (!rows.cursor?.startsWith(prefix)) return notes
    after = rows.cursor
  }
  throw new CoreError('WORK_FOLLOW_UP_BUDGET', 'The Main follow-up list exceeds its 1000-record budget.')
}

async function followUpEntry(tx: AsyncTx, note: MainWorkFollowUp, assignment?: Assignment, remote = false) {
  const input = note.inputId ? await tx.get<WorkInput>('work-input', note.inputId) : undefined
  const owner = note.ownershipId ? await tx.get<WorkOwnership>('work-ownership', note.ownershipId) : undefined
  const linked = (row: WorkInput | WorkOwnership) => row.ticketId === note.ticketId && row.instanceId === tx.instanceId
    && row.sourceEventId === `main-follow-up:${note.id}`
  const matches = input && input.id === note.inputId && linked(input) && input.directionVersion === note.directionVersion
  const claim = matches ? input?.delivery : undefined
  const run = claim && await recordedRun(tx, note.ticketId, claim.assignmentId, assignment)
  const delivery = claim && run && run.sessionId === claim.sessionId ? claim : undefined
  const first = delivery?.firstRequest
  const observed = first && first.assignmentId === run?.id && first.sessionId === run.sessionId && first.generation === run.generation
    && matches && first.at >= input.receivedAt ? first : undefined
  const handback = owner && owner.id === note.ownershipId && linked(owner) && owner.basis === 'main-follow-up'
    && owner.inputId === note.inputId && owner.state === 'handed-back' ? owner : undefined
  const completed = delivery?.completedAt !== undefined
  let status: MainWorkFollowUpStatus | 'unconfirmed' | 'processing' = 'queued'
  if (note.attachment !== 'attached') status = note.attachment
  else if (delivery?.exhaustedAt !== undefined) status = 'expired'
  else if (handback || completed && delivery.outcome === 'handback') status = 'handed-back'
  else if (!matches || claim && !delivery || first && !observed) status = 'unconfirmed'
  else if (completed && delivery.outcome === 'ready') status = 'ready'
  else if (completed && delivery.outcome === 'attention') status = 'waiting'
  else if (delivery?.persistedAt !== undefined) status = 'persisted'
  else if (delivery?.claimedAt !== undefined) status = 'delivering'
  if (status === 'persisted' && run === assignment && assignment?.state === 'running') {
    const intent = await tx.get<Work['intent']>('intent', note.ticketId)
    const ticket = await tx.get<Work['ticket']>('ticket', note.ticketId)
    if (ticket?.directionVersion === note.directionVersion && !ticket.constraint && intent?.ticketId === note.ticketId
      && intent.instanceId === tx.instanceId && intent.state === 'running' && intent.reason === 'worker-running') status = 'processing'
  }
  const reason = handback?.reason ?? note.blockedReason ?? note.reason
  const disposition = status === 'stopped' ? 'cancelled' : status === 'unconfirmed' || status === 'expired' ? 'unconfirmed'
    : run && assignment && (run.id !== assignment.id || run.generation !== assignment.generation) ? 'superseded'
      : observed?.mode ?? 'pending'
  return { kind: 'follow-up' as const, id: note.id, version: note.directionVersion, createdAt: note.createdAt,
    text: redactObservationText(note.text), status, disposition, attached: note.attachment === 'attached',
    ...(note.source?.kind === 'main-message' ? { messageId: note.source.id } : {}),
    ...(reason ? { reason: redactObservationText(reason) } : {}),
    receivedAt: matches ? input.receivedAt : undefined,
    ...(observed ? { firstRequest: observed } : {}), ...(delivery?.reportId ? { reportId: delivery.reportId } : {}),
    ...(!remote && observed && delivery?.response && status === 'ready' ? { response: delivery.response } : {}),
    claimedAt: delivery?.claimedAt, sentAt: delivery?.sentAt, persistedAt: delivery?.persistedAt,
    completedAt: delivery?.completedAt, exhaustedAt: delivery?.exhaustedAt } as const
}

async function commandReceipt(tx: AsyncTx, conversationId: string, commandId: string, source: DesktopSource,
  clientId: string | undefined, notes: MainWorkFollowUp[], assignment?: Assignment) {
  identifier(commandId, 'directionCommandId')
  const scopedId = clientId === undefined ? commandId : `client:${clientId}:${createHash('sha256').update(commandId).digest('hex')}`
  const key = digest([source.actorId, clientId ?? null, scopedId])
  const prior = await tx.get<{ receipt: MainWorkFollowUp }>('main-work-direction', mainPrefix(conversationId) + key)
  if (!prior) return
  const note = notes.find(row => row.id === prior.receipt.id && row.commandId === `work-direction:${key}`)
  if (!note || prior.receipt.ticketId !== note.ticketId || prior.receipt.workItemId !== note.workItemId
    || prior.receipt.mainId !== note.mainId || prior.receipt.workBriefId !== note.workBriefId) {
    throw new CoreError('IDENTITY_CONFLICT', 'This follow-up command belongs to another work item.')
  }
  return followUpEntry(tx, note, assignment, clientId !== undefined)
}

// mainWorkDetail has already checked the conversation and the card in this same transaction.
export async function workDirectionIn(tx: AsyncTx, detail: Awaited<ReturnType<typeof mainWorkDetail>>,
  request: WorkDirectionRequest, source: DesktopSource, clientId?: string) {
  const { instanceId, mainId, conversationId, workBriefId, workItemId, ticketId } = detail
  if (request.directionHistory !== true) throw new CoreError('INVALID_INPUT', 'Request direction history explicitly.')
  if (instanceId !== tx.instanceId || request.instanceId !== instanceId || request.conversationId !== conversationId
    || request.workItemId !== workItemId || request.mainId !== undefined && request.mainId !== mainId
    || request.workBriefId !== undefined && request.workBriefId !== workBriefId
    || request.ticketId !== undefined && request.ticketId !== ticketId) throw changed()
  if (!source.allowedActorIds.includes(source.actorId)) throw denied()
  const scope = await navigationScope(tx, source.actorId, clientId)
  if (!ticketId || detail.intake !== 'accepted' || !detail.directionVersion || !await tx.get('work-split', workBriefId)) {
    return { scope, canFollowUp: false, blocked: 'unavailable', entries: [] }
  }
  const target = await targetIn(tx, mainId, workItemId, ticketId)
  const { brief, item, split, ticket, version, assignment } = target
  if (brief.id !== workBriefId || detail.directionVersion !== version || detail.assignment?.id !== assignment?.id
    || detail.assignment?.generation !== assignment?.generation || detail.assignment?.sessionId !== assignment?.sessionId) throw changed()
  const readable = (row: Work['trigger']) => row.instanceId === instanceId && row.source.kind === (source.kind ?? 'desktop')
    && row.source.sourceInstanceId === source.sourceInstanceId && row.source.actorId === source.actorId
  if (!readable(target.trigger)) throw denied()
  const client = clientId !== undefined ? await tx.get<ClientIdentity>('client', clientId) : undefined
  const writable = (source.intake?.allowedRequesterIds ?? source.allowedActorIds).includes(source.actorId)
    && (clientId === undefined || client?.grants.find(grant => grant.instanceId === instanceId)?.capabilities.includes('command'))
  const notes = await followUps(tx, target, source)
  const current = notes.find(note => note.directionVersion === version && note.attachment === 'attached')
  const receipt = request.directionCommandId === undefined ? undefined
    : await commandReceipt(tx, conversationId, request.directionCommandId, source, clientId, notes, assignment)
  const remote = clientId !== undefined
  const evidence = remote ? [] : await directionEvidence(tx, ticket, assignment)
  const page = await directionPage(tx, { ticket, item, assignment, scope, remote, notes, evidence }, request.directionCursor)
  const entries = await Promise.all(page.items.map(row => row.kind === 'follow-up' ? followUpEntry(tx, row.note, assignment, remote) : row))
  const counts = { 'same-turn': 0, followup: 0, cancelled: 0, superseded: 0, unconfirmed: 0, pending: 0 }
  for (const entry of entries) if (entry.kind === 'follow-up') counts[entry.disposition]++
  const peers = remote ? [] : await directionPeers(tx, split, item, ticket, readable)
  const text = version === 1 ? item.goal : current?.text ?? page.currentPlan
  const blocked = !writable ? 'read-only' : target.blocked ?? (text ? undefined : 'unavailable')
  return { scope, canFollowUp: !blocked, blocked, restricted: remote, entries, peers, cursor: page.cursor, pageCounts: counts,
    ...(text ? { current: redactObservationText(text) } : {}), ...(receipt ? { receipt } : {}),
    ...(request.directionCommandId ? { checkedCommandId: request.directionCommandId } : {}) }
}
