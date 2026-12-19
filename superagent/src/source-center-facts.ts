import { createHash } from 'node:crypto'
import { redactObservationText } from './context-observations.js'
import { activeConversations } from './conversation-organization.js'
import type { Assignment } from './execution.js'
import { navigationScope, type MainConversationIndex } from './main-navigation.js'
import { ticketReceivesSource } from './source-ownership.js'
import type { DeliveryView } from './deliveries.js'
import type { MainBinding, MainSessionLink } from './main-conversation.js'
import { CoreError, triggerDeliveryTarget, type RecordKind, type Work } from './model.js'
import type { SourceEvent } from './source-events.js'
import type { AsyncTx } from './storage.js'
import { boardTicket } from './work-board-facts.js'
import type { MainWorkBrief, MainWorkItem, MainWorkSplit } from './work-delegation.js'
import type { InputDelivery, ThreadSubscription, WorkInput, WorkOwnership } from './work-inputs.js'

export interface SourceCenterSource { id: string; kind: SourceEvent['source']['kind']; name: string }
export interface SourceCenterAccess {
  actorId: string
  sourceInstanceId: string
  clientId?: string | undefined
  sources(tx: AsyncTx): Promise<SourceCenterSource[]>
  canReadEvent(tx: AsyncTx, event: SourceEvent): Promise<boolean>
  canReadTicket(trigger: Work['trigger']): boolean
  conversationIn(tx: AsyncTx, conversationId: string): Promise<{ binding: MainBinding; index?: MainConversationIndex }>
  deliveries: { list(tx: AsyncTx, ticketId: string): Promise<DeliveryView[]> }
}

export const sourceCenterHash = (value: string) => createHash('sha256').update(value).digest('hex')
export const sourceCenterText = (value: string | undefined, limit = 4096) => redactObservationText(value ?? '').slice(0, limit)
export const sourceCenterReason = (value: string | undefined) => value && /^[A-Z][A-Z0-9_]{0,95}$/u.test(value) ? value : undefined
export const sourceObjectKey = (event: SourceEvent) => JSON.stringify([event.instanceId, event.source.kind,
  event.source.sourceInstanceId, event.threadId, event.objectId])
export const sameSourceObject = (left: SourceEvent, right: SourceEvent) => sourceObjectKey(left) === sourceObjectKey(right)

export async function sourceCenterRows<T>(tx: AsyncTx, kind: RecordKind, prefix = '', budget = 2000) {
  const rows: { id: string; value: T }[] = []
  let after = prefix
  while (rows.length < budget) {
    const page = await tx.scan<T>(kind, { limit: Math.min(100, budget - rows.length), ...(after ? { after } : {}) })
    for (const row of page.items) {
      if (!row.id.startsWith(prefix)) return { rows, incomplete: false }
      rows.push(row)
    }
    if (!page.cursor?.startsWith(prefix)) return { rows, incomplete: false }
    if (page.cursor <= after) throw new CoreError('INCOMPLETE_STATE', 'The source history cursor did not advance.')
    after = page.cursor
  }
  const next = await tx.scan<T>(kind, { limit: 1, after })
  return { rows, incomplete: next.items.some(row => row.id.startsWith(prefix)) }
}

const accessErrors = new Set(['NOT_FOUND', 'MEMORY_DENIED', 'SOURCE_NOT_AUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'CONVERSATION_NOT_FOUND'])
export async function sourceCenterConversation(tx: AsyncTx, conversationId: string, mainId: string, access: SourceCenterAccess) {
  try {
    const { binding, index } = await access.conversationIn(tx, conversationId)
    if (index) {
      const scope = await navigationScope(tx, access.actorId, access.clientId)
      if (index.mainId !== mainId || index.conversationId !== conversationId || !(await activeConversations(tx, scope, [index])).length) return
    }
    return binding.instanceId === tx.instanceId && binding.mainId === mainId
      && (binding.conversationId ?? 'main') === conversationId ? binding : undefined
  } catch (error) {
    if (error instanceof CoreError && accessErrors.has(error.code)) return undefined
    throw error
  }
}

export async function sourceCenterWork(tx: AsyncTx, ticketId: string, access: SourceCenterAccess) {
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId) return
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!trigger?.source || trigger.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId || !access.canReadTicket(trigger)) return
  const audience = trigger.deliveryOrigin
  if (audience || trigger.nativeVersion) {
    const eventId = audience?.sourceEventId ?? trigger.id
    const event = await tx.get<SourceEvent>('source-event', eventId)
    const version = audience?.nativeVersion ?? trigger.nativeVersion
    if (event?.id !== eventId || event.instanceId !== tx.instanceId || !ticketReceivesSource(trigger, event.source)
      || event.objectId !== (audience?.eventId ?? trigger.eventId) || event.threadId !== (audience?.threadId ?? trigger.threadId)
      || event.version.order !== version?.order || event.version.value !== version.value
      || audience && event.authorId !== audience.authorId || !await access.canReadEvent(tx, event)) return
  }
  const link = await tx.get<{ workBriefId: string; workItemId?: string; ticketId?: string }>('work-ticket', ticketId)
  if (!link) return { ticket, trigger, goal: sourceCenterText(trigger.text, 256) }
  const brief = await tx.get<MainWorkBrief>('work-brief', link.workBriefId)
  if (!brief || brief.id !== link.workBriefId || brief.instanceId !== tx.instanceId
    || brief.workspace && brief.workspace.instanceId !== tx.instanceId
    || brief.authorization && (brief.authorization.kind !== 'authorized-main-actor'
      || brief.authorization.actorId !== access.actorId || brief.authorization.sourceInstanceId !== access.sourceInstanceId)) return
  const workItemId = link.workItemId ?? brief.id
  const split = await tx.get<MainWorkSplit>('work-split', brief.id)
  const item = split && await tx.get<MainWorkItem>('work-item', workItemId)
  if (split ? split.workBriefId !== brief.id || split.sourceEventId !== brief.sourceEventId || !split.itemIds.includes(workItemId)
    || !item || item.id !== workItemId || item.workBriefId !== brief.id || item.sourceEventId !== split.sourceEventId
    : workItemId !== brief.id) return
  const facts = await boardTicket(tx, brief.id, workItemId, access.canReadTicket)
  if (facts?.ticket?.id !== ticketId || trigger.eventId !== brief.sourceEventId) return
  const origin = brief.mainSessionId && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  if (origin && (origin.mainId !== brief.mainId || origin.sessionId !== brief.mainSessionId)) return
  const conversationId = origin ? origin.conversationId : 'main'
  if (!await sourceCenterConversation(tx, conversationId, brief.mainId, access)) return
  return { ticket, trigger, brief, workItemId, conversationId, goal: sourceCenterText(item ? item.goal : brief.goal, 256) }
}

export type SourceCenterWork = NonNullable<Awaited<ReturnType<typeof sourceCenterWork>>>
export function sourceCenterWorkIdentity(work: SourceCenterWork) {
  return { ticketId: work.ticket.id, directionVersion: work.ticket.directionVersion ?? 1, goal: work.goal,
    ...(work.brief ? { workBriefId: work.brief.id, workItemId: work.workItemId, mainId: work.brief.mainId,
      conversationId: work.conversationId } : {}) }
}

export async function sourceCenterSubscription(tx: AsyncTx, event: SourceEvent, ticketId: string, subscriptionId?: string) {
  const id = `${JSON.stringify(['thread-subscription', event.source.sourceInstanceId, event.threadId])}:${sourceCenterHash(ticketId)}`
  if (subscriptionId !== undefined && subscriptionId !== id) return
  const key = `${JSON.stringify(['ticket-thread-subscription', ticketId])}:${sourceCenterHash(id)}`
  const forward = await tx.get<ThreadSubscription>('thread-subscription', id)
  const reverse = await tx.get<ThreadSubscription>('ticket-thread-subscription', key)
  const belongs = (row: ThreadSubscription | undefined) => row?.id === id && row.instanceId === tx.instanceId && row.ticketId === ticketId
    && row.sourceInstanceId === event.source.sourceInstanceId && row.threadId === event.threadId
  return belongs(forward) && belongs(reverse) && forward!.mode === reverse!.mode
    && forward!.required === reverse!.required && forward!.basis === reverse!.basis ? forward : undefined
}

export async function sourceCenterOwnership(tx: AsyncTx, event: SourceEvent, ticketId: string) {
  const key = `${JSON.stringify(['work-ownership', ticketId])}:${sourceCenterHash(event.id)}`
  const value = await tx.get<WorkOwnership>('work-ownership', key)
  if (!value || value.id !== key || value.instanceId !== tx.instanceId || value.ticketId !== ticketId || value.sourceEventId !== event.id) return
  const reverseKey = `${JSON.stringify(['event-work-ownership', event.id])}:${sourceCenterHash(value.id)}`
  const reverse = await tx.get<WorkOwnership>('event-work-ownership', reverseKey)
  if (reverse?.id !== value.id || reverse.ticketId !== ticketId || reverse.sourceEventId !== event.id || reverse.instanceId !== tx.instanceId
    || reverse.inputId !== value.inputId || reverse.state !== value.state || reverse.basis !== value.basis || reverse.subscriptionId !== value.subscriptionId) return
  return value
}

async function inputDelivery(tx: AsyncTx, ticketId: string, delivery: InputDelivery | undefined) {
  if (!delivery?.messageId || !delivery.assignmentId || !delivery.sessionId) return undefined
  const head = await tx.get<Assignment>('assignment', ticketId)
  const run = head?.id === delivery.assignmentId ? head : await tx.get<Assignment>('assignment-history',
    JSON.stringify(['assignment-history', ticketId]) + ':' + delivery.assignmentId)
  if (run?.id !== delivery.assignmentId || run.ticketId !== ticketId || run.sessionId !== delivery.sessionId) return
  const messageId = delivery.recoveryMessageId ?? delivery.messageId
  const persisted = delivery.persistedAt !== undefined && delivery.persistedMessageId === messageId
    && Number.isSafeInteger(delivery.persistedSeq)
  const completed = persisted && delivery.completedAt !== undefined && ['ready', 'attention', 'handback'].includes(delivery.outcome ?? '')
  return { state: completed ? 'processed' : persisted ? 'persisted' : delivery.sentAt !== undefined ? 'sent'
    : delivery.exhaustedAt !== undefined ? 'unconfirmed' : 'claimed',
  messageId, assignmentId: delivery.assignmentId, sessionId: delivery.sessionId,
  claimedAt: delivery.claimedAt, attempts: delivery.attempts,
  ...(delivery.sentAt !== undefined ? { sentAt: delivery.sentAt } : {}),
  ...(persisted ? { persistedAt: delivery.persistedAt, persistedSeq: delivery.persistedSeq } : {}),
  ...(completed ? { completedAt: delivery.completedAt, outcome: delivery.outcome } : {}),
  ...(delivery.exhaustedAt !== undefined ? { exhaustedAt: delivery.exhaustedAt } : {}) }
}

export async function sourceCenterInput(tx: AsyncTx, event: SourceEvent, work: SourceCenterWork, ownership: WorkOwnership | undefined) {
  const ticketId = work.ticket.id
  const id = `${JSON.stringify(['work-input', ticketId])}:${sourceCenterHash(event.id)}`
  const input = await tx.get<WorkInput>('work-input', id)
  if (!input || input.id !== id || input.instanceId !== tx.instanceId || input.ticketId !== ticketId || input.sourceEventId !== event.id
    || input.threadId !== event.threadId || input.objectId !== event.objectId || input.authorId !== event.authorId
    || input.ownership !== 'worker' || !ownership || ownership.inputId !== input.id) return
  const association = input.association
  if (association) {
    if (ownership.subscriptionId !== 'association:' + input.id || !['explicit-attach', 'schedule'].includes(ownership.basis)
      || association.authorizedBy !== work.trigger.source.actorId || association.ownerSourceInstanceId !== work.trigger.source.sourceInstanceId
      || association.sourceActorId !== event.authorId || association.source.actorId !== event.source.actorId
      || association.source.sourceInstanceId !== event.source.sourceInstanceId || association.source.kind !== event.source.kind) return
  } else if (!ticketReceivesSource(work.trigger, event.source)) return
  return { inputId: input.id, directionVersion: input.directionVersion, receivedAt: input.receivedAt,
    associated: !!association, delivery: await inputDelivery(tx, ticketId, input.delivery) }
}

export function sourceCenterReceipt(delivery: DeliveryView, event: SourceEvent, work: SourceCenterWork) {
  const destination = delivery.destination
  if (delivery.instanceId !== event.instanceId || delivery.ticketId !== work.ticket.id || destination.sourceInstanceId !== event.source.sourceInstanceId
    || destination.eventId !== event.objectId || destination.threadId !== event.threadId) return
  if (delivery.basis.kind === 'human-question') {
    if (delivery.purpose !== 'answer' || delivery.basis.questionEventId !== event.id || event.authorKind !== 'human'
      || destination.actorId !== event.authorId) return
  } else {
    const expected = triggerDeliveryTarget(work.trigger)
    if ((work.trigger.deliveryOrigin?.sourceEventId ?? work.trigger.id) !== event.id
      || destination.sourceInstanceId !== expected.source.sourceInstanceId || destination.actorId !== expected.source.actorId
      || destination.eventId !== expected.eventId || destination.threadId !== expected.threadId) return
    if (delivery.basis.kind === 'accepted-request' && delivery.basis.triggerId !== work.trigger.id) return
  }
  return { id: delivery.id, purpose: delivery.purpose, state: delivery.state, createdAt: delivery.createdAt,
    sequence: delivery.sequence, reconcileRequired: delivery.reconcileRequired,
    ...(delivery.directionVersion !== undefined ? { directionVersion: delivery.directionVersion } : {}),
    ...(delivery.platformReceipt ? { platformReceipt: { messageId: delivery.platformReceipt.messageId } } : {}) }
}
