import { recordWorkCheckpoint } from './work-checkpoints.js'
import { createHash, randomUUID } from 'node:crypto'
import { CoreError, identifier, triggerDeliveryTarget, type DesktopSource, type PathGrant, type Source, type Work } from './model.js'
import type { AsyncTx, Storage } from './storage.js'
import { isCurrentSourceEvent, type SourceEvent, type SourceEvents } from './source-events.js'
import { answerSourceQuestion, humanInputDenial, sameImRequester, sourceControl, sourceHumanGrant, ticketReceivesSource,
  type HumanGrant, type ImSourceAuthority, type SourceAttentions, type SourceControl } from './source-ownership.js'
import type { Effect, EffectHandler, EffectRequest, EffectResult } from './effects.js'
import type { Assignment, ReadyReport } from './execution.js'
import { resultReviewVersion } from './result-review.js'
import { digest } from './operation-approval.js'
import type { StepReceipt } from './native-sessions.js'
import { navigationScope } from './main-navigation.js'
import { mergePathGrants, retainedPathGrants, saveTaskPathGrantsIn, type GrantTrigger } from './path-grants.js'

export interface ThreadSubscription {
  id: string
  instanceId: string
  ticketId: string
  threadId: string
  sourceInstanceId: string
  required: boolean
  basis: 'trigger' | 'manual' | 'worker'
  mode: 'worker' | 'context'
  reason: string
  addedBy: string
}

export interface ProfileResume {
  cause: 'launch' | 'environment-handoff'
  environment: string
  decisions: { key: string; answer: string }[]
}

export interface WorkInput {
  id: string
  instanceId: string
  ticketId: string
  sourceEventId: string
  threadId: string
  objectId: string
  text: string
  authorId: string
  ownership: 'worker'
  directionVersion: number
  state: 'pending' | 'delivered'
  recoveryDecisionId?: string
  receivedAt: number
  delivery?: InputDelivery
  stepEligible?: boolean
  clientId?: string
  profileResume?: ProfileResume
  association?: CrossSourceAssociation
}

export interface CrossSourceAssociation {
  reference: string
  source: Source
  sourceActorId: string
  authorizedBy: string
  ownerSourceInstanceId: string
  reason: string
  checkedAt: number
}

/**
 * Durable delivery facts for one Input. `claimedAt` is the pre-send claim, `sentAt` the handoff to the
 * native adapter, `persistedAt` only exists after the Session flush confirmed the message in history, and
 * `completedAt` only exists when the Worker actually owned the work (ready, attention or handback).
 */
export interface InputDelivery {
  messageId: string
  assignmentId: string
  sessionId: string
  claimedAt: number
  attempts: number
  recoveryAttempts: number
  sentAt?: number
  persistedAt?: number
  persistedMessageId?: string
  persistedSeq?: number
  completedAt?: number
  outcome?: 'ready' | 'attention' | 'handback'
  recoveryMessageId?: string
  exhaustedAt?: number
  firstRequest?: StepReceipt & { mode: 'same-turn' | 'followup'; assignmentId: string; generation: string; toolOffset?: number }
  reportId?: string
  response?: {
    resultVersion: string
    directionVersion: number
    audience: string
    actions: { tool: string; at: number; parameterDigest: string }[]
  }
}

export interface RecoveryDecision {
  id: string
  instanceId: string
  ticketId: string
  inputId: string
  sourceEventId: string
  mandateId: string
  mandateDecisionId: string
  policyVersion: string
  currentPolicyVersion: string
  reason: 'AUTHORIZED_HUMAN_FOLLOWUP' | 'AUTHORIZED_SCHEDULE_RULE'
  checkedAt: number
}

export interface WorkOwnership {
  id: string
  instanceId: string
  ticketId: string
  sourceEventId: string
  inputId: string
  subscriptionId: string
  state: 'owned' | 'handed-back' | 'requeued'
  basis: 'fanout' | 'explicit-attach' | 'attention-answer' | 'supervisor-correction' | 'main-follow-up' | 'schedule'
  reason?: string
  requeueCommandId?: string
  assignedAt: number
  endedAt?: number
}

export interface RequeueDecision {
  id: string
  instanceId: string
  eventId: string
  commandId: string
  commandKey: string
  requesterId: string
  state: 'pending' | 'claimed' | 'consumed'
  evaluationId?: string
  createdAt: number
  claimedAt?: number
  consumedAt?: number
}

export interface MainFollowUpAttachment {
  status: 'attached' | 'waiting' | 'stopped'
  directionVersion: number
  inputId?: string
  ownershipId?: string
  reason?: string
}

export interface MainFollowUpAttachmentRequest {
  ticketId: string
  followUpId: string
  text: string
  authorId: string
  reason: string
  pathGrants?: PathGrant[]
}

export interface WorkNote {
  id: string
  instanceId: string
  ticketId: string
  text: string
  createdBy: string
  sourceTicketId?: string
  sequence: number
  createdAt: number
}

export interface SubscriptionDecision {
  id: string
  commandId: string
  instanceId: string
  ticketId: string
  threadId: string
  sourceInstanceId: string
  basis: ThreadSubscription['basis']
  removedBy: string
  reason: string
  removedAt: number
}

export interface WorkFanoutTarget {
  id: string
  instanceId: string
  eventId: string
  ticketId: string
  subscriptionId: string
  threadId: string
  authorId: string
  authorKind: string
  addressing: string
  eventType: SourceEvent['type']
  ownership: 'worker' | 'context'
  inputId?: string
  ownershipId?: string
  reason?: string
  receivedAt: number
}

export interface WorkFanout {
  eventId: string
  targetCount: number
  owned: boolean
}

interface SourceStopCommand {
  commandId: string
  ticketId: string
  expectedTicketVersion: number
  expectedGeneration?: string
  reason: string
}

export interface TicketDirection {
  ticketId: string
  state: Work['ticket']['state']
  directionVersion: number
  constraint?: Work['ticket']['constraint']
  inputs: WorkInput[]
  subscriptions: ThreadSubscription[]
  fanouts: WorkFanoutTarget[]
  ownerships: WorkOwnership[]
  notes: WorkNote[]
  subscriptionDecisions: SubscriptionDecision[]
  requeues: RequeueDecision[]
  recoveries: RecoveryDecision[]
}

const stableKey = (prefix: string, values: string[]) => `${prefix}${createHash('sha256').update(JSON.stringify(values)).digest('hex')}`
const subscriptionPrefix = (sourceInstanceId: string, threadId: string) => JSON.stringify(['thread-subscription', sourceInstanceId, threadId])
const subscriptionKey = (sourceInstanceId: string, threadId: string, ticketId: string) => `${subscriptionPrefix(sourceInstanceId, threadId)}:${createHash('sha256').update(ticketId).digest('hex')}`
const ticketSubscriptionPrefix = (ticketId: string) => JSON.stringify(['ticket-thread-subscription', ticketId])
const ticketSubscriptionKey = (ticketId: string, subscriptionId: string) => `${ticketSubscriptionPrefix(ticketId)}:${createHash('sha256').update(subscriptionId).digest('hex')}`
const inputPrefix = (ticketId: string) => JSON.stringify(['work-input', ticketId])
const inputKey = (ticketId: string, eventId: string) => `${inputPrefix(ticketId)}:${createHash('sha256').update(eventId).digest('hex')}`
const fanoutKey = (eventId: string) => stableKey('work-fanout:', [eventId])
const fanoutTargetPrefix = (ticketId: string) => JSON.stringify(['work-fanout-target', ticketId])
const fanoutTargetKey = (ticketId: string, eventId: string) => `${fanoutTargetPrefix(ticketId)}:${createHash('sha256').update(eventId).digest('hex')}`
const recoveryPrefix = (ticketId: string) => JSON.stringify(['recovery-decision', ticketId])
const recoveryKey = (ticketId: string, inputId: string) => `${recoveryPrefix(ticketId)}:${createHash('sha256').update(inputId).digest('hex')}`
const ownershipPrefix = (ticketId: string) => JSON.stringify(['work-ownership', ticketId])
const ownershipKey = (ticketId: string, eventId: string) => `${ownershipPrefix(ticketId)}:${createHash('sha256').update(eventId).digest('hex')}`
const eventOwnershipPrefix = (eventId: string) => JSON.stringify(['event-work-ownership', eventId])
const eventOwnershipKey = (eventId: string, ownershipId: string) => `${eventOwnershipPrefix(eventId)}:${createHash('sha256').update(ownershipId).digest('hex')}`
const pendingInputPrefix = (ticketId: string) => JSON.stringify(['pending-input', ticketId])
const pendingInputKey = (ticketId: string, inputId: string) => `${pendingInputPrefix(ticketId)}:${createHash('sha256').update(inputId).digest('hex')}`
const notePrefix = (ticketId: string) => JSON.stringify(['work-note', ticketId])
const noteKey = (ticketId: string, id: string) => `${notePrefix(ticketId)}:${createHash('sha256').update(id).digest('hex')}`
const subscriptionDecisionPrefix = (ticketId: string) => JSON.stringify(['subscription-decision', ticketId])
const requeueKey = (eventId: string) => JSON.stringify(['work-requeue', eventId])

/** Stable DSH message identity for an Input; generation 0 is the original user message. */
export function deliveryMessageId(inputId: string, generation = 0) {
  return createHash('sha256').update(JSON.stringify(['input-message', inputId, generation])).digest('hex')
}

/** A bounded provenance lookup; it grants only the event previously approved for this Ticket. */
export async function associatedInput(tx: AsyncTx, ticketId: string, event: SourceEvent): Promise<WorkInput | undefined> {
  const input = await tx.get<WorkInput>('work-input', inputKey(ticketId, event.id))
  if (event.instanceId !== tx.instanceId || input?.ticketId !== ticketId || input.sourceEventId !== event.id || input.association?.source.sourceInstanceId !== event.source.sourceInstanceId
    || input.association.source.kind !== event.source.kind || input.association.source.actorId !== event.source.actorId || input.association.sourceActorId !== event.authorId) return undefined
  const ownership = await tx.get<WorkOwnership>('work-ownership', ownershipKey(ticketId, event.id))
  if (ownership?.state !== 'owned') return undefined
  return input
}

export class WorkInputs {
  private allowedRequesterIds: string[]
  constructor(
    private readonly storage: Storage,
    private readonly instanceId: string,
    private readonly source: DesktopSource,
    private readonly sources: SourceEvents,
    private readonly enqueue: (tx: AsyncTx, request: EffectRequest) => Promise<unknown>,
    private readonly now: () => number = Date.now,
    private readonly authorizeImSource?: ImSourceAuthority,
  ) {
    this.allowedRequesterIds = [...(source.intake?.allowedRequesterIds ?? source.allowedActorIds)]
  }

  setPolicy(policy: DesktopSource['intake']) {
    this.allowedRequesterIds = [...(policy?.allowedRequesterIds ?? this.source.allowedActorIds)]
  }

  async subscribe(tx: AsyncTx, ticketId: string, trigger: Work['trigger']) {
    const target = triggerDeliveryTarget(trigger)
    if (!target.threadId) return
    await this.addSubscription(tx, ticketId, target.threadId, 'trigger', true, 'worker', 'Original source Thread', this.source.actorId,
      target.source.sourceInstanceId)
  }

  async addSubscription(tx: AsyncTx, ticketId: string, threadId: string, basis: ThreadSubscription['basis'], required: boolean, mode: ThreadSubscription['mode'], reason: string, addedBy: string,
    sourceInstanceId = this.source.sourceInstanceId) {
    identifier(ticketId, 'ticketId'); identifier(threadId, 'threadId'); identifier(addedBy, 'addedBy'); identifier(sourceInstanceId, 'sourceInstanceId')
    const inThreads = this.source.allowedThreadIds?.includes(threadId) ?? false
    const inPrefixes = this.source.allowedThreadPrefixes?.some(prefix => threadId.startsWith(prefix)) ?? false
    if (sourceInstanceId === this.source.sourceInstanceId && !inThreads && !inPrefixes) {
      throw new CoreError('SOURCE_SCOPE_DENIED', 'The additional Thread is outside the configured reception scope.')
    }
    if (!reason.trim() || Buffer.byteLength(reason) > 2048) throw new CoreError('INVALID_INPUT', 'A Thread subscription needs a bounded reason.')
    await this.authorizedTicket(tx, ticketId)
    const id = subscriptionKey(sourceInstanceId, threadId, ticketId)
    const existing = await tx.get<ThreadSubscription>('thread-subscription', id)
    if (existing?.required) return existing
    if (basis === 'worker') {
      if (existing) {
        if (existing.mode !== mode) throw new CoreError('SUBSCRIPTION_DENIED', 'A Worker cannot change the authority of an existing Thread subscription.')
        return existing
      }
      const decisions = await this.scanAll<SubscriptionDecision>(tx, 'subscription-decision', subscriptionDecisionPrefix(ticketId),
        decision => decision.ticketId === ticketId, 'WORK_SUBSCRIPTION_BUDGET')
      if (decisions.some(decision => decision.threadId === threadId && decision.removedBy === addedBy && decision.basis === 'worker')) throw new CoreError('SUBSCRIPTION_CYCLE_LIMIT', 'This Assignment cannot re-add a Thread subscription it already removed.')
    }
    if (!existing && ((await this.subscriptionsForTicket(tx, ticketId)).length >= 1000
      || (await this.subscriptionsForThread(tx, threadId, sourceInstanceId)).length >= 1000)) throw new CoreError('WORK_OWNERSHIP_BUDGET', 'A Ticket or Thread already has its declared 1000 subscriptions.')
    const subscription: ThreadSubscription = { id, instanceId: this.instanceId, ticketId, threadId,
      sourceInstanceId, required: existing?.required ?? required, basis: existing?.basis ?? basis,
      mode: existing?.mode ?? mode, reason, addedBy }
    if (!await tx.replace('thread-subscription', id, subscription)) await tx.insert('thread-subscription', id, subscription)
    const ticketKey = ticketSubscriptionKey(ticketId, id)
    if (!await tx.replace('ticket-thread-subscription', ticketKey, subscription)) await tx.insert('ticket-thread-subscription', ticketKey, subscription)
    return subscription
  }

  async recordFanout(tx: AsyncTx, event: SourceEvent): Promise<WorkFanout> {
    if (event.attachments?.length) throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'Attached source follow-ups need a separately authorized work-item grant.')
    const key = fanoutKey(event.id)
    const prior = await tx.get<WorkFanout>('work-fanout', key)
    if (prior) return prior
    const subscriptions = await this.subscriptionsForThread(tx, event.threadId, event.source.sourceInstanceId)
    const grant = await sourceHumanGrant(tx, this.source, event.source.sourceInstanceId)
    const denial = subscriptions.length ? await this.fanoutDenial(tx, event, grant) : undefined
    let owned = false
    for (const subscription of subscriptions) {
      const ticket = await tx.get<Work['ticket']>('ticket', subscription.ticketId)
      if (!ticket) {
        const target = { ticketId: subscription.ticketId, subscriptionId: subscription.id, ownership: 'context' as const, reason: 'TICKET_NOT_FOUND' }
        await this.recordTarget(tx, event, target)
        continue
      }
      const reason = subscription.mode === 'context' ? 'CONTEXT_ONLY' : denial ?? await this.ineligibleReason(tx, event, ticket)
      if (reason) {
        const target = { ticketId: ticket.id, subscriptionId: subscription.id, ownership: 'context' as const, reason }
        await this.recordTarget(tx, event, target)
        continue
      }
      const id = inputKey(ticket.id, event.id)
      const existing = await tx.get<WorkInput>('work-input', id)
      if (existing) {
        const ownership = await this.addOwnership(tx, ticket.id, event.id, id, subscription.id, 'fanout')
        const target = { ticketId: ticket.id, subscriptionId: subscription.id, ownership: 'worker' as const, inputId: id, ownershipId: ownership.id }
        owned = true
        await this.recordTarget(tx, event, target)
        continue
      }
      const directionVersion = (ticket.directionVersion ?? 1) + 1
      const previousState = ticket.state
      const recoveryDecisionId = previousState === 'ended'
        ? await this.recordRecovery(tx, ticket, event.id, id, 'AUTHORIZED_HUMAN_FOLLOWUP', grant.allowedRequesterIds) : undefined
      const input: WorkInput = { id, instanceId: this.instanceId, ticketId: ticket.id, sourceEventId: event.id, threadId: event.threadId, objectId: event.objectId,
        text: event.text!, authorId: event.authorId, ownership: 'worker', directionVersion, state: 'pending', ...(recoveryDecisionId ? { recoveryDecisionId } : {}), receivedAt: this.now() }
      await this.insertInput(tx, input)
      const ownership = await this.addOwnership(tx, ticket.id, event.id, id, subscription.id, 'fanout')
      ticket.state = 'open'
      ticket.directionVersion = directionVersion
      await tx.replace('ticket', ticket.id, ticket)
      const intent = await tx.get<Work['intent']>('intent', ticket.id)
      if (!intent) throw new CoreError('INCOMPLETE_STATE', 'Follow-up ownership is missing the Ticket intent.')
      await tx.replace('intent', ticket.id, { ...intent, state: 'pending', reason: 'followup-pending' })
      await recordWorkCheckpoint(tx, { ticketId: ticket.id, stage: 'direction', eventId: input.id, plan: input.text })
      await this.enqueue(tx, { key: `followup:${id}`, stream: 'relay', scope: ticket.id, payload: { ticketId: ticket.id, inputId: id } })
      const target = { ticketId: ticket.id, subscriptionId: subscription.id, ownership: 'worker' as const, inputId: id, ownershipId: ownership.id }
      owned = true
      await this.recordTarget(tx, event, target)
    }
    const fanout: WorkFanout = { eventId: event.id, targetCount: subscriptions.length, owned }
    await tx.insert('work-fanout', key, fanout)
    return fanout
  }

  async owns(tx: AsyncTx, event: SourceEvent) {
    if (sourceControl(event)) return true
    const owners = await this.ownershipsForEvent(tx, event.id)
    if (!owners.length) return false
    // Handback releases a Worker, but only an explicit requeue releases the event for one new assessment.
    return owners.some(owner => owner.state !== 'requeued') || !await this.hasPendingRequeue(tx, event.id)
  }

  async threadHasWorkerSubscriptions(tx: AsyncTx, threadId: string, sourceInstanceId = this.source.sourceInstanceId) {
    return (await this.subscriptionsForThread(tx, threadId, sourceInstanceId)).some(subscription => subscription.mode === 'worker')
  }

  async ownershipsForEventInTransaction(tx: AsyncTx, eventId: string) {
    return this.ownershipsForEvent(tx, eventId)
  }

  async controlFromSource(tx: AsyncTx, event: SourceEvent, control: SourceControl, attentions: SourceAttentions) {
    const subscriptions = await this.subscriptionsForThread(tx, event.threadId, event.source.sourceInstanceId)
    const workers = subscriptions.filter(subscription => subscription.mode === 'worker')
    if (control.kind === 'answer') {
      const ticketId = await answerSourceQuestion(tx, event, control, workers, attentions, this)
      return { ticketId, reason: ticketId ? 'WAITING_ATTENTION' : 'ATTENTION_NOT_CURRENT' }
    }
    const targets = workers.filter(worker => !control.ticketId || worker.ticketId === control.ticketId)
    if (targets.length !== 1) return { reason: targets.length ? 'STOP_TARGET_AMBIGUOUS' : 'NO_ELIGIBLE_OWNER' }
    const ticketId = targets[0]!.ticketId
    const command = await this.sourceStopCommand(tx, event, ticketId)
    if (!command) return { reason: 'NO_ELIGIBLE_OWNER' }
    // The executing Engine owns the Worker. A separate notice scope keeps a busy Main out of the stop path.
    await this.enqueue(tx, { key: command.commandId, stream: 'notice', scope: `source-stop:${ticketId}`,
      payload: { type: 'source-stop', sourceEventId: event.id, ...command } })
    return { ticketId, reason: 'STOP_QUEUED' }
  }

  private async sourceStopCommand(tx: AsyncTx, event: SourceEvent, ticketId: string): Promise<SourceStopCommand | undefined> {
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!ticket || !trigger || ticket.instanceId !== tx.instanceId || trigger.instanceId !== tx.instanceId
      || !ticketReceivesSource(trigger, event.source)) return undefined
    const requester = trigger.deliveryOrigin?.authorId ?? (await tx.get<SourceEvent>('source-event', trigger.id))?.authorId
    if (requester !== event.authorId || !await sameImRequester(tx, event, trigger.deliveryOrigin?.eventId ?? trigger.eventId)) return undefined
    const assignment = await tx.get<{ generation: string }>('assignment', ticketId)
    return { commandId: stableKey('source-stop:', [event.id]), ticketId, expectedTicketVersion: ticket.directionVersion ?? 1,
      ...(assignment ? { expectedGeneration: assignment.generation } : {}), reason: 'Stopped by the original requester in the source discussion.' }
  }

  private async applySourceStop(effect: Effect, signal: AbortSignal, stopTicket: (command: SourceStopCommand) => Promise<unknown>): Promise<EffectResult> {
    const { payload } = effect
    const command = await this.storage.transaction(this.instanceId, async tx => {
      if (typeof payload.sourceEventId !== 'string' || typeof payload.ticketId !== 'string') return undefined
      const event = await tx.get<SourceEvent>('source-event', payload.sourceEventId)
      if (!event || !await isCurrentSourceEvent(tx, event)) return undefined
      const control = sourceControl(event)
      if (control?.kind !== 'stop' || control.ticketId && control.ticketId !== payload.ticketId) return undefined
      const grant = await sourceHumanGrant(tx, this.source, event.source.sourceInstanceId)
      if (await humanInputDenial(tx, event, grant, this.authorizeImSource)) return undefined
      const id = subscriptionKey(event.source.sourceInstanceId, event.threadId, payload.ticketId)
      if ((await tx.get<ThreadSubscription>('thread-subscription', id))?.mode !== 'worker') return undefined
      return this.sourceStopCommand(tx, event, payload.ticketId)
    })
    if (!command || command.commandId !== effect.key || command.expectedGeneration !== payload.expectedGeneration
      || command.expectedTicketVersion !== payload.expectedTicketVersion) {
      return { type: 'permanent', reason: 'SOURCE_STOP_STALE' }
    }
    signal.throwIfAborted()
    try {
      await stopTicket(command)
      return { type: 'success' }
    } catch (error) {
      if (error instanceof CoreError && ['WORK_VERSION_STALE', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) {
        return { type: 'permanent', reason: error.code }
      }
      throw error
    }
  }

  withSourceControls(notice: EffectHandler, stopTicket: (command: SourceStopCommand) => Promise<unknown>, mainAvailable = true): EffectHandler {
    const wrap = (next: EffectHandler['execute'] | undefined): EffectHandler['execute'] => async (effect, context) => {
      if (effect.payload.type === 'source-stop') return this.applySourceStop(effect, context.signal, stopTicket)
      if (!next) return { type: 'unknown', reason: 'No notice reconciliation handler is available.' }
      if (effect.payload.type !== 'main-source-handoff') return next(effect, context)
      if (!mainAvailable) return { type: 'defer', reason: 'MAIN_SESSION_UNAVAILABLE' }
      try {
        return await next(effect, context)
      } catch (error) {
        if (error instanceof CoreError && ['MAIN_SESSION_UNAVAILABLE', 'ROLE_NOT_CONFIGURED', 'MAIN_BUSY'].includes(error.code)) {
          return { type: 'defer', reason: error.code }
        }
        throw error
      }
    }
    return { ...notice, execute: wrap(notice.execute), reconcile: wrap(notice.reconcile) }
  }

  async attach(tx: AsyncTx, event: SourceEvent, ticketId: string, reason: string, actorId: string) {
    identifier(ticketId, 'ticketId'); identifier(actorId, 'actorId')
    if (!reason.trim() || Buffer.byteLength(reason) > 2048) throw new CoreError('INVALID_INPUT', 'Explicit attach needs a bounded reason.')
    const ticket = await this.authorizedTicket(tx, ticketId)
    if (ticket.constraint) throw new CoreError('TICKET_BLOCKED', 'The Ticket constraint must be resolved before explicit attach.')
    await this.assertHumanSource(tx, event)
    const id = inputKey(ticket.id, event.id)
    const existing = await tx.get<WorkInput>('work-input', id)
    if (existing) {
      const ownership = await this.inputOwnership(tx, existing)
      if (ownership?.state !== 'owned') throw new CoreError('OWNERSHIP_INACTIVE', 'A returned Input cannot be reattached to the same Ticket.')
      return existing
    }
    const directionVersion = (ticket.directionVersion ?? 1) + 1
    const input: WorkInput = { id, instanceId: this.instanceId, ticketId: ticket.id, sourceEventId: event.id, threadId: event.threadId, objectId: event.objectId,
      text: event.text!, authorId: event.authorId, ownership: 'worker', directionVersion, state: 'pending', receivedAt: this.now() }
    await this.insertInput(tx, input)
    await this.addOwnership(tx, ticket.id, event.id, id, subscriptionKey(this.source.sourceInstanceId, event.threadId, ticket.id), 'explicit-attach', reason)
    ticket.state = 'open'
    ticket.directionVersion = directionVersion
    await tx.replace('ticket', ticket.id, ticket)
    const intent = await tx.get<Work['intent']>('intent', ticket.id)
    if (!intent) throw new CoreError('INCOMPLETE_STATE', 'Explicit attach is missing the Ticket intent.')
    await tx.replace('intent', ticket.id, { ...intent, state: 'pending', reason: 'followup-pending' })
    await recordWorkCheckpoint(tx, { ticketId: ticket.id, stage: 'direction', eventId: input.id, plan: input.text })
    await this.enqueue(tx, { key: `followup:${id}`, stream: 'relay', scope: ticket.id, payload: { ticketId: ticket.id, inputId: id } })
    return input
  }

  async attachSyntheticInput(tx: AsyncTx, request: { ticketId: string; sourceEventId: string; threadId: string; text: string; authorId: string;
    reason: string; dispatch?: boolean; basis?: WorkOwnership['basis']; profileResume?: ProfileResume }) {
    const ticket = await this.authorizedTicket(tx, request.ticketId)
    const id = inputKey(ticket.id, request.sourceEventId)
    const existing = await tx.get<WorkInput>('work-input', id)
    if (existing) return existing
    const directionVersion = (ticket.directionVersion ?? 1) + 1
    const input: WorkInput = { id, instanceId: this.instanceId, ticketId: ticket.id, sourceEventId: request.sourceEventId, threadId: request.threadId,
      objectId: request.sourceEventId, text: request.text, authorId: request.authorId, ownership: 'worker', directionVersion, state: 'pending', receivedAt: this.now(),
      ...(request.profileResume ? { profileResume: request.profileResume } : {}),
      ...(request.basis === 'supervisor-correction' ? { stepEligible: true } : {}) }
    await this.insertInput(tx, input)
    await this.addOwnership(tx, ticket.id, request.sourceEventId, id, '__attention__', request.basis ?? 'attention-answer', request.reason)
    ticket.state = 'open'
    ticket.directionVersion = directionVersion
    await tx.replace('ticket', ticket.id, ticket)
    const intent = await tx.get<Work['intent']>('intent', ticket.id)
    if (!intent) throw new CoreError('INCOMPLETE_STATE', 'Attention answer is missing the Ticket intent.')
    await tx.replace('intent', ticket.id, { ...intent, state: 'pending', reason: 'followup-pending' })
    await recordWorkCheckpoint(tx, { ticketId: ticket.id, stage: 'direction', eventId: input.id, plan: input.text })
    if (request.dispatch !== false) await this.enqueue(tx, { key: `followup:${id}`, stream: 'relay', scope: ticket.id, payload: { ticketId: ticket.id, inputId: id } })
    return input
  }

  async applyAttentionPathGrants(tx: AsyncTx, request: { ticketId: string; directionVersion: number;
    previousDirectionVersion: number; grants?: PathGrant[] }) {
    identifier(request.ticketId, 'ticketId')
    if (!Number.isSafeInteger(request.directionVersion) || request.directionVersion < 1
      || !Number.isSafeInteger(request.previousDirectionVersion) || request.previousDirectionVersion < 1
      || request.directionVersion !== request.previousDirectionVersion + 1) {
      throw new CoreError('INVALID_INPUT', 'An Attention path grant needs valid Ticket direction versions.')
    }
    const ticket = await tx.get<Work['ticket']>('ticket', request.ticketId)
    const trigger = ticket && await tx.get<GrantTrigger>('trigger', ticket.triggerId)
    if (!ticket || !trigger) throw new CoreError('NOT_FOUND', 'The Attention Ticket trigger is missing.')
    if (!trigger.pathGrants?.length && !request.grants?.length) return []
    if (ticket.directionVersion !== request.directionVersion) throw new CoreError('STALE_INPUT', 'The answer no longer matches the Ticket direction.')
    const assignment = await tx.get<Assignment>('assignment', request.ticketId)
    const current = retainedPathGrants(trigger, request.previousDirectionVersion, assignment)
    const approved = request.grants ?? []
    const grants = mergePathGrants(current, approved)
    if (!grants.length) return []
    // The relay may replace the waiting Assignment after this transaction has committed.
    const binding = current && trigger.pathGrantBinding ? { ...trigger.pathGrantBinding,
      directionVersion: request.directionVersion, pendingApproval: structuredClone(approved) } : undefined
    await saveTaskPathGrantsIn(tx, ticket.id, trigger, grants, request.directionVersion, binding)
    return grants
  }

  /**
   * A Main-owned follow-up may continue only the exact original Ticket and Session.
   * Waiting and stop remain constraints; a naturally ended Ticket requires a new recovery decision.
   */
  async attachMainFollowUp(tx: AsyncTx, request: MainFollowUpAttachmentRequest): Promise<MainFollowUpAttachment> {
    identifier(request.ticketId, 'ticketId')
    identifier(request.followUpId, 'followUpId')
    identifier(request.authorId, 'authorId')
    if (!request.text.trim() || Buffer.byteLength(request.text) > 32768) {
      throw new CoreError('INVALID_INPUT', 'A Main follow-up needs nonempty text of at most 32768 bytes.')
    }
    if (!request.reason.trim() || Buffer.byteLength(request.reason) > 2048) {
      throw new CoreError('INVALID_INPUT', 'A Main follow-up needs a bounded reason.')
    }
    const ticket = await this.authorizedTicket(tx, request.ticketId)
    const previousState = ticket.state
    const directionVersion = ticket.directionVersion ?? 1
    if (!this.allowedRequesterIds.includes(request.authorId)) {
      throw new CoreError('ACTOR_NOT_ALLOWED', 'The Main actor is not currently authorized for this work.')
    }
    if (ticket.constraint) {
      return {
        status: ticket.constraint.kind === 'stopped' ? 'stopped' : 'waiting',
        directionVersion,
        reason: ticket.constraint.reason ?? ticket.constraint.kind,
      }
    }
    const sourceEventId = `main-follow-up:${request.followUpId}`
    const id = inputKey(ticket.id, sourceEventId)
    const existing = await tx.get<WorkInput>('work-input', id)
    if (existing) {
      const ownership = (await this.ownershipsForEvent(tx, sourceEventId))[0]
      return { status: 'attached', directionVersion: existing.directionVersion, inputId: existing.id,
        ...(ownership ? { ownershipId: ownership.id } : {}) }
    }
    const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!trigger) throw new CoreError('INCOMPLETE_STATE', 'The Main follow-up Ticket trigger is missing.')
    const nextDirectionVersion = directionVersion + 1
    if (request.pathGrants?.length) {
      await saveTaskPathGrantsIn(tx, ticket.id, trigger, mergePathGrants(undefined, request.pathGrants), nextDirectionVersion)
    }
    const recoveryDecisionId = previousState === 'ended'
      ? await this.recordRecovery(tx, ticket, sourceEventId, id)
      : undefined
    const input: WorkInput = {
      id,
      instanceId: this.instanceId,
      ticketId: ticket.id,
      sourceEventId,
      threadId: trigger.threadId ?? `main-follow-up:${ticket.id}`,
      objectId: sourceEventId,
      text: request.text.trim(),
      authorId: request.authorId,
      ownership: 'worker',
      directionVersion: nextDirectionVersion,
      state: 'pending',
      ...(!request.pathGrants?.length ? { stepEligible: true } : {}),
      ...(recoveryDecisionId ? { recoveryDecisionId } : {}),
      receivedAt: this.now(),
    }
    await this.insertInput(tx, input)
    const ownership = await this.addOwnership(tx, ticket.id, sourceEventId, id, `main-follow-up:${request.followUpId}`, 'main-follow-up', request.reason)
    ticket.state = 'open'
    ticket.directionVersion = nextDirectionVersion
    await tx.replace('ticket', ticket.id, ticket)
    const intent = await tx.get<Work['intent']>('intent', ticket.id)
    if (!intent) throw new CoreError('INCOMPLETE_STATE', 'The Main follow-up is missing the Ticket intent.')
    await tx.replace('intent', ticket.id, { ...intent, state: 'pending', reason: 'followup-pending' })
    await recordWorkCheckpoint(tx, { ticketId: ticket.id, stage: 'direction', eventId: input.id, plan: input.text })
    await this.enqueue(tx, { key: `followup:${id}`, stream: 'relay', scope: ticket.id, payload: { ticketId: ticket.id, inputId: id } })
    return { status: 'attached', directionVersion: nextDirectionVersion, inputId: input.id, ownershipId: ownership.id }
  }

  /** The owning Engine has verified both grants and the native event; this grants ownership of only that event. */
  async attachAssociated(tx: AsyncTx, ticketId: string, event: SourceEvent, association: CrossSourceAssociation,
    options: { schedule?: boolean } = {}) {
    if (event.attachments?.length) throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'An attached source event cannot become a text-only Worker input.')
    const ticket = options.schedule ? await tx.get<Work['ticket']>('ticket', ticketId) : await this.authorizedTicket(tx, ticketId)
    if (!ticket) throw new CoreError('NOT_FOUND', 'The Ticket does not exist.')
    if (ticket.constraint) throw new CoreError('TICKET_BLOCKED', 'Resolve the Ticket constraint before associating cross-source input.')
    const id = inputKey(ticket.id, event.id)
    const existing = await tx.get<WorkInput>('work-input', id)
    if (existing) {
      const ownership = await tx.get<WorkOwnership>('work-ownership', ownershipKey(ticketId, event.id))
      if (!ownership || ownership.state !== 'owned') throw new CoreError('OWNERSHIP_INACTIVE', 'A new association cannot reuse an input whose ownership was handed back or requeued.')
      return existing
    }
    const directionVersion = (ticket.directionVersion ?? 1) + 1
    const recoveryDecisionId = options.schedule && ticket.state === 'ended'
      ? await this.recordRecovery(tx, ticket, event.id, id, 'AUTHORIZED_SCHEDULE_RULE') : undefined
    const input: WorkInput = { id, instanceId: this.instanceId, ticketId, sourceEventId: event.id, threadId: event.threadId,
      objectId: event.objectId, text: event.text!, authorId: event.authorId, ownership: 'worker', directionVersion,
      state: 'pending', ...(recoveryDecisionId ? { recoveryDecisionId } : {}), receivedAt: this.now(), association }
    await this.insertInput(tx, input)
    await this.addOwnership(tx, ticket.id, event.id, id, `association:${id}`, options.schedule ? 'schedule' : 'explicit-attach', association.reason)
    await tx.replace('ticket', ticket.id, { ...ticket, state: 'open', directionVersion })
    const intent = await tx.get<Work['intent']>('intent', ticket.id)
    if (!intent) throw new CoreError('INCOMPLETE_STATE', 'Associated work is missing its original intent.')
    await tx.replace('intent', ticket.id, { ...intent, state: 'pending', reason: 'followup-pending' })
    await recordWorkCheckpoint(tx, { ticketId: ticket.id, stage: 'direction', eventId: input.id, plan: input.text })
    await this.enqueue(tx, { key: `followup:${id}`, stream: 'relay', scope: ticket.id, payload: { ticketId: ticket.id, inputId: id } })
    return input
  }

  async latestPendingInput(tx: AsyncTx, ticketId: string) {
    return (await this.pendingInputsForTicket(tx, ticketId)).at(-1)
  }

  async getInput(tx: AsyncTx, inputId: string) {
    return tx.get<WorkInput>('work-input', inputId)
  }

  async handback(tx: AsyncTx, ticketId: string, inputId: string, reason: string) {
    identifier(ticketId, 'ticketId'); identifier(inputId, 'inputId')
    if (!reason.trim() || Buffer.byteLength(reason) > 2048) throw new CoreError('INVALID_INPUT', 'Handback needs a bounded reason.')
    const input = await tx.get<WorkInput>('work-input', inputId)
    if (!input || input.ticketId !== ticketId) throw new CoreError('STALE_INPUT', 'The handed-back Input does not belong to this Ticket.')
    const id = ownershipKey(ticketId, input.sourceEventId)
    const ownership = await tx.get<WorkOwnership>('work-ownership', id)
    if (!ownership || ownership.inputId !== input.id) throw new CoreError('OWNERSHIP_NOT_FOUND', 'The Input has no matching ownership record.')
    if (ownership.state !== 'owned') return ownership
    const ended: WorkOwnership = { ...ownership, state: 'handed-back', reason, endedAt: this.now() }
    await this.updateOwnership(tx, ended)
    return ended
  }

  private async assertHumanSource(tx: AsyncTx, event: SourceEvent) {
    if (!this.sources.belongsToSource(event)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The event belongs to another receiving account.')
    const current = await this.sources.candidate(tx, event)
    if (current?.id !== event.id || event.versionVerified === false) throw new CoreError('SOURCE_NOT_CURRENT', 'Only a current verified event can direct work.')
    const grant = await sourceHumanGrant(tx, this.source, event.source.sourceInstanceId)
    const denial = await humanInputDenial(tx, event, grant, this.authorizeImSource)
    if (denial) throw new CoreError(denial, 'The sender can no longer direct work from this source.')
    if (sourceControl(event)) throw new CoreError('ALREADY_OWNED', 'The source command belongs to the work control handler.')
  }

  /** An assessment may have waited in the queue while a Worker acquired this event or its sender lost access. */
  async assertSourceAcceptance(tx: AsyncTx, event: SourceEvent, newDecision: boolean, strength?: 'explicit' | 'inferred') {
    const owners = await this.ownershipsForEvent(tx, event.id)
    if (newDecision) {
      const claim = await tx.get<RequeueDecision>('work-requeue', requeueKey(event.id))
      if (!owners.length || owners.some(owner => owner.state !== 'requeued') || claim?.state !== 'claimed'
        || claim.requesterId !== this.source.actorId) {
        throw new CoreError('WORK_REQUEUE_REQUIRED', 'A new decision requires the claimed requeue of a fully returned event.')
      }
    } else if (owners.length) {
      throw new CoreError('ALREADY_OWNED', 'This source event was already assigned to existing work.')
    }
    if (!newDecision && strength === 'inferred' && event.source.kind === 'im' && event.addressing === 'ambient') {
      const grant = await sourceHumanGrant(tx, this.source, event.source.sourceInstanceId)
      if (event.authorKind !== 'human' || event.authorId !== event.source.actorId || !grant.allowedRequesterIds.includes(event.authorId)
        || grant.selfActorIds?.includes(event.authorId) || (await this.sources.candidate(tx, event))?.id !== event.id
        || event.versionVerified === false || !await this.authorizeImSource?.(tx, event)) {
        throw new CoreError('IM_AUDIENCE_CHANGED', 'The forwarded message is no longer authorized.')
      }
      return
    }
    if (newDecision || event.authorKind === 'human') await this.assertHumanSource(tx, event)
  }

  async prepareRequeue(tx: AsyncTx, event: SourceEvent, commandId: string, commandKey: string, requesterId: string) {
    identifier(commandId, 'commandId')
    await this.assertHumanSource(tx, event)
    const prior = await tx.get<RequeueDecision>('work-requeue', requeueKey(event.id))
    if (prior) {
      if (prior.commandKey === commandKey) return prior
      if (prior.state !== 'pending') throw new CoreError('WORK_REQUEUE_CONSUMED', 'The event already has a completed manual requeue decision.')
    }
    const ownerships = await this.ownershipsForEvent(tx, event.id)
    if (!ownerships.length) throw new CoreError('OWNERSHIP_NOT_FOUND', 'The event has no ownership decision to requeue.')
    if (ownerships.some(owner => owner.state === 'owned')) throw new CoreError('OWNERSHIP_ACTIVE', 'Every owner must hand back the event before it can be requeued.')
    const createdAt = this.now()
    for (const ownership of ownerships) {
      await this.updateOwnership(tx, { ...ownership, state: 'requeued', requeueCommandId: commandId, endedAt: createdAt })
    }
    const decision: RequeueDecision = { id: requeueKey(event.id), instanceId: this.instanceId, eventId: event.id, commandId, commandKey, requesterId, state: 'pending', createdAt }
    if (prior) await tx.replace('work-requeue', decision.id, decision)
    else await tx.insert('work-requeue', decision.id, decision)
    return decision
  }

  async hasPendingRequeue(tx: AsyncTx, eventId: string) {
    return (await tx.get<RequeueDecision>('work-requeue', requeueKey(eventId)))?.state === 'pending'
  }

  async claimRequeue(tx: AsyncTx, eventId: string, evaluationId: string) {
    const key = requeueKey(eventId)
    const decision = await tx.get<RequeueDecision>('work-requeue', key)
    const evaluation = await tx.get<{ commandId: string; state: string }>('eval', evaluationId)
    if (decision?.state !== 'pending' || evaluation?.commandId !== `requeue:${decision.commandKey}`) {
      throw new CoreError('WORK_REQUEUE_REQUIRED', 'Only the explicit requeue command can claim this event.')
    }
    const event = await tx.get<SourceEvent>('source-event', eventId)
    if (!event) throw new CoreError('SOURCE_NOT_CURRENT', 'The event being requeued is missing.')
    await this.assertHumanSource(tx, event)
    await tx.replace('work-requeue', key, { ...decision, state: 'claimed', evaluationId, claimedAt: this.now() })
    if (evaluation.state === 'completed') await this.consumeRequeue(tx, eventId, evaluationId)
  }

  async consumeRequeue(tx: AsyncTx, eventId: string, evaluationId: string) {
    const key = requeueKey(eventId)
    const decision = await tx.get<RequeueDecision>('work-requeue', key)
    if (!decision || decision.state !== 'claimed' || decision.evaluationId !== evaluationId) return
    await tx.replace('work-requeue', key, { ...decision, state: 'consumed', evaluationId, consumedAt: this.now() })
  }

  async releaseRequeue(tx: AsyncTx, eventId: string, evaluationId: string) {
    const key = requeueKey(eventId)
    const decision = await tx.get<RequeueDecision>('work-requeue', key)
    if (!decision || decision.state !== 'claimed' || decision.evaluationId !== evaluationId) return
    const { evaluationId: _evaluationId, claimedAt: _claimedAt, ...pending } = decision
    await tx.replace('work-requeue', key, { ...pending, state: 'pending' })
  }

  async removeSubscription(tx: AsyncTx, ticketId: string, threadId: string, reason: string, removedBy: string, commandId: string) {
    identifier(ticketId, 'ticketId'); identifier(threadId, 'threadId'); identifier(removedBy, 'removedBy')
    identifier(commandId, 'commandId')
    if (!reason.trim() || Buffer.byteLength(reason) > 2048) throw new CoreError('INVALID_INPUT', 'Removing a Thread subscription needs a bounded reason.')
    await this.authorizedTicket(tx, ticketId)
    const decisionKey = `${subscriptionDecisionPrefix(ticketId)}:${commandId}`
    const prior = await tx.get<SubscriptionDecision>('subscription-decision', decisionKey)
    if (prior) return prior
    const id = subscriptionKey(this.source.sourceInstanceId, threadId, ticketId)
    const subscription = await tx.get<ThreadSubscription>('thread-subscription', id)
    if (!subscription) throw new CoreError('NOT_FOUND', 'The Thread subscription does not exist.')
    if (subscription.required) throw new CoreError('REQUIRED_THREAD', 'The original or source-bound Thread subscription cannot be removed.')
    await tx.remove('thread-subscription', id)
    await tx.remove('ticket-thread-subscription', ticketSubscriptionKey(ticketId, id))
    const decisionId = decisionKey
    const decision: SubscriptionDecision = { id: decisionId, commandId, instanceId: this.instanceId, ticketId, threadId,
      sourceInstanceId: subscription.sourceInstanceId, basis: subscription.basis, removedBy, reason, removedAt: this.now() }
    await tx.insert('subscription-decision', decisionId, decision)
    return decision
  }

  async removeWorkerSubscription(tx: AsyncTx, ticketId: string, threadId: string, reason: string, assignmentId: string) {
    const commandId = `worker:${createHash('sha256').update(JSON.stringify([assignmentId, threadId])).digest('hex')}`
    const prior = await tx.get<SubscriptionDecision>('subscription-decision', `${subscriptionDecisionPrefix(ticketId)}:${commandId}`)
    if (prior) return prior
    const id = subscriptionKey(this.source.sourceInstanceId, threadId, ticketId)
    const subscription = await tx.get<ThreadSubscription>('thread-subscription', id)
    if (!subscription) throw new CoreError('NOT_FOUND', 'The Thread subscription does not exist.')
    if (subscription.basis !== 'worker' || subscription.addedBy !== assignmentId) throw new CoreError('SUBSCRIPTION_DENIED', 'A Worker may remove only subscriptions it added.')
    return this.removeSubscription(tx, ticketId, threadId, reason, assignmentId, commandId)
  }

  async addNote(tx: AsyncTx, ticketId: string, text: string, createdBy: string, sourceTicketId?: string) {
    identifier(ticketId, 'ticketId'); identifier(createdBy, 'createdBy')
    if (sourceTicketId !== undefined) identifier(sourceTicketId, 'sourceTicketId')
    if (!text.trim() || Buffer.byteLength(text) > 4096) throw new CoreError('INVALID_INPUT', 'A Ticket note needs bounded nonempty text.')
    await this.authorizedTicket(tx, ticketId)
    if (sourceTicketId) await this.authorizedTicket(tx, sourceTicketId)
    const id = `${ticketId}:${randomUUID()}`
    const sequenceKey = JSON.stringify(['work-note-meta', ticketId])
    const sequence = (await tx.get<number>('work-note-meta', sequenceKey) ?? 0) + 1
    if (!Number.isSafeInteger(sequence)) throw new CoreError('WORK_NOTE_BUDGET', 'The Ticket note sequence is exhausted.')
    if (!await tx.replace('work-note-meta', sequenceKey, sequence)) await tx.insert('work-note-meta', sequenceKey, sequence)
    const note: WorkNote = { id, instanceId: this.instanceId, ticketId, text, createdBy, ...(sourceTicketId ? { sourceTicketId } : {}), sequence, createdAt: this.now() }
    await tx.insert('work-note', noteKey(ticketId, id), note)
    return note
  }

  async claimDelivery(tx: AsyncTx, input: WorkInput, target: { assignmentId: string; sessionId: string }) {
    const current = await tx.get<WorkInput>('work-input', input.id)
    if (!current || current.ticketId !== input.ticketId || current.sourceEventId !== input.sourceEventId) throw new CoreError('STALE_INPUT', 'The follow-up Input is no longer current.')
    if (current.delivery?.completedAt !== undefined) return current
    const prior = current.delivery
    const delivery: InputDelivery = {
      ...(prior ?? { messageId: deliveryMessageId(current.id), claimedAt: this.now(), recoveryAttempts: 0 }),
      attempts: (prior?.attempts ?? 0) + 1,
      assignmentId: target.assignmentId,
      sessionId: target.sessionId,
    }
    const updated: WorkInput = { ...current, delivery }
    await tx.replace('work-input', current.id, updated)
    return updated
  }

  async claimStepInputs(tx: AsyncTx, assignment: Assignment, after: number) {
    const { ticketId, sessionId, id: assignmentId } = assignment
    const eligible: WorkInput[] = []
    for (const input of await this.pendingInputsForTicket(tx, ticketId)) {
      if (input.directionVersion <= after) continue
      // Never cross an unanswered decision, grant change or previously attempted delivery.
      if (input.directionVersion !== after + eligible.length + 1 || !input.stepEligible || input.delivery) break
      await this.checkStepInput(tx, input)
      const claimed = await this.claimDelivery(tx, input, { sessionId, assignmentId })
      await this.recordSent(tx, input.id)
      eligible.push(claimed)
    }
    return eligible
  }

  async checkStepInput(tx: AsyncTx, input: WorkInput) {
    if (input.clientId) await navigationScope(tx, input.authorId, input.clientId, true)
    const owner = await this.inputOwnership(tx, input)
    if (input.instanceId !== this.instanceId || !this.allowedRequesterIds.includes(input.authorId)
      || owner?.state !== 'owned' || owner.inputId !== input.id || owner.ticketId !== input.ticketId
      || !['main-follow-up', 'supervisor-correction'].includes(owner.basis)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The direction no longer belongs to this work.')
    }
  }

  async recordFirstRequest(tx: AsyncTx, input: WorkInput, assignment: Assignment, receipt: StepReceipt,
    mode: 'same-turn' | 'followup', toolOffset: number) {
    const current = await this.getInput(tx, input.id)
    const delivery = current?.delivery
    if (!current || !delivery || delivery.assignmentId !== assignment.id || delivery.sessionId !== receipt.sessionId
      || current.ticketId !== assignment.ticketId || current.state !== 'pending') {
      throw new CoreError('STALE_INPUT', 'The model request belongs to another delivery.')
    }
    if (delivery.firstRequest) return
    const firstRequest = { ...receipt, mode, assignmentId: assignment.id, generation: assignment.generation, toolOffset }
    await tx.replace('work-input', input.id, { ...current, delivery: { ...delivery, firstRequest } })
  }

  async recordSent(tx: AsyncTx, inputId: string) {
    const current = await tx.get<WorkInput>('work-input', inputId)
    if (!current?.delivery) throw new CoreError('STALE_INPUT', 'The Input has no delivery claim.')
    await tx.replace('work-input', inputId, { ...current, delivery: { ...current.delivery, sentAt: this.now() } })
  }

  async recordPersisted(tx: AsyncTx, inputId: string, assignmentId: string, messageId: string, seq: number) {
    const current = await tx.get<WorkInput>('work-input', inputId)
    if (!current?.delivery) throw new CoreError('STALE_INPUT', 'The Input has no delivery claim.')
    const { delivery } = current
    if (delivery.assignmentId !== assignmentId || (delivery.recoveryMessageId ?? delivery.messageId) !== messageId) return
    if (delivery.persistedMessageId === messageId && delivery.persistedSeq === seq && delivery.persistedAt !== undefined) return
    await tx.replace('work-input', inputId, { ...current, delivery: { ...current.delivery, persistedAt: this.now(), persistedMessageId: messageId, persistedSeq: seq } })
  }

  async completeDelivery(tx: AsyncTx, inputId: string, outcome: NonNullable<InputDelivery['outcome']>, reportId?: string) {
    const current = await tx.get<WorkInput>('work-input', inputId)
    if (!current?.delivery) throw new CoreError('STALE_INPUT', 'The Input has no delivery claim.')
    if (current.delivery.completedAt !== undefined) return current
    const response = outcome === 'ready' && reportId && current.delivery.firstRequest
      ? await this.confirmResponse(tx, current, current.delivery.firstRequest, reportId) : undefined
    const updated: WorkInput = { ...current, state: 'delivered', delivery: { ...current.delivery,
      completedAt: this.now(), outcome, ...(reportId ? { reportId } : {}), ...(response ? { response } : {}) } }
    await tx.replace('work-input', inputId, updated)
    await tx.remove('pending-input', pendingInputKey(current.ticketId, inputId))
    return updated
  }

  private async confirmResponse(tx: AsyncTx, input: WorkInput, request: NonNullable<InputDelivery['firstRequest']>, reportId: string) {
    const report = await tx.get<ReadyReport>('report', input.ticketId)
    const assignment = await tx.get<Assignment>('assignment', input.ticketId)
    const ticket = await tx.get<Work['ticket']>('ticket', input.ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!trigger || trigger.instanceId !== this.instanceId || trigger.id !== ticket?.triggerId
      || request.toolOffset === undefined || request.at < input.receivedAt || request.generation !== assignment?.generation
      || assignment.id !== request.assignmentId || assignment.sessionId !== request.sessionId || assignment.ticketId !== input.ticketId
      || report?.id !== reportId || report.ticketId !== input.ticketId || report.assignmentId !== assignment.id
      || report.sessionId !== assignment.sessionId || report.directionVersion < input.directionVersion || report.createdAt < request.at) return
    const actions = report.toolFacts.slice(request.toolOffset).flatMap(({ direction, outcome, tool }) => {
      if (outcome !== 'success' || direction?.version !== input.directionVersion || direction.at < request.at
        || direction.at > report.createdAt) return []
      return [{ tool, at: direction.at, parameterDigest: direction.parameterDigest }]
    })
    return { resultVersion: resultReviewVersion(report), directionVersion: report.directionVersion,
      audience: digest(triggerDeliveryTarget(trigger)), actions }
  }

  async beginRecovery(tx: AsyncTx, inputId: string) {
    const current = await tx.get<WorkInput>('work-input', inputId)
    if (!current?.delivery) throw new CoreError('STALE_INPUT', 'The Input has no delivery claim.')
    const attempts = current.delivery.recoveryAttempts + 1
    const recoveryMessageId = deliveryMessageId(current.id, attempts)
    const delivery: InputDelivery = { ...current.delivery, recoveryAttempts: attempts, recoveryMessageId }
    const updated: WorkInput = { ...current, delivery }
    await tx.replace('work-input', inputId, updated)
    return updated
  }

  async exhaustDelivery(tx: AsyncTx, inputId: string) {
    const current = await tx.get<WorkInput>('work-input', inputId)
    if (!current?.delivery) return
    await tx.replace('work-input', inputId, { ...current, delivery: { ...current.delivery, exhaustedAt: this.now() } })
    await tx.remove('pending-input', pendingInputKey(current.ticketId, inputId))
  }

  async pendingInputTickets(tx: AsyncTx, after?: string) {
    const page = await tx.scan<{ ticketId: string; inputId: string }>('pending-input', { limit: 100, ...(after === undefined ? {} : { after }) })
    return { ticketIds: new Set(page.items.map(item => item.value.ticketId)), cursor: page.cursor }
  }

  /** Pending Inputs of exactly one Ticket, without treating the Ticket ID as a scan cursor. */
  async pendingInputsForTicket(tx: AsyncTx, ticketId: string): Promise<WorkInput[]> {
    identifier(ticketId, 'ticketId')
    const pending = await this.scanAll<{ ticketId: string; inputId: string }>(tx, 'pending-input', pendingInputPrefix(ticketId),
      entry => entry.ticketId === ticketId, 'WORK_INPUT_BUDGET')
    const inputs = await Promise.all(pending.map(entry => this.getInput(tx, entry.inputId)))
    return inputs.filter((input): input is WorkInput => input?.ticketId === ticketId && input.state === 'pending'
      && input.delivery?.completedAt === undefined && input.delivery?.exhaustedAt === undefined)
      .sort((left, right) => left.directionVersion - right.directionVersion)
  }

  /** The current ownership fact for one Input, if it still exists. */
  async inputOwnership(tx: AsyncTx, input: WorkInput) {
    return tx.get<WorkOwnership>('work-ownership', ownershipKey(input.ticketId, input.sourceEventId))
  }

  async direction(ticketId: string): Promise<TicketDirection | undefined> {
    identifier(ticketId, 'ticketId')
    return this.storage.transaction(this.instanceId, async tx => {
      const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
      if (!ticket) return undefined
      const inputs = (await this.scanAll<WorkInput>(tx, 'work-input', inputPrefix(ticketId), input => input.ticketId === ticketId, 'WORK_INPUT_BUDGET'))
        .sort((left, right) => left.directionVersion - right.directionVersion)
      const subscriptions = await this.subscriptionsForTicket(tx, ticketId)
      const fanouts = (await this.scanAll<WorkFanoutTarget>(tx, 'work-fanout-target', fanoutTargetPrefix(ticketId), target => target.ticketId === ticketId, 'WORK_FANOUT_BUDGET'))
        .sort((left, right) => left.receivedAt - right.receivedAt)
      const recoveries = (await this.scanAll<RecoveryDecision>(tx, 'recovery-decision', recoveryPrefix(ticketId), decision => decision.ticketId === ticketId, 'WORK_RECOVERY_BUDGET'))
        .sort((left, right) => left.checkedAt - right.checkedAt)
      const ownerships = (await this.scanAll<WorkOwnership>(tx, 'work-ownership', ownershipPrefix(ticketId), ownership => ownership.ticketId === ticketId, 'WORK_OWNERSHIP_BUDGET'))
        .sort((left, right) => left.assignedAt - right.assignedAt)
      const notes = (await this.scanAll<WorkNote>(tx, 'work-note', notePrefix(ticketId), note => note.ticketId === ticketId, 'WORK_NOTE_BUDGET'))
        .sort((left, right) => left.sequence - right.sequence)
      const subscriptionDecisions = (await this.scanAll<SubscriptionDecision>(tx, 'subscription-decision', subscriptionDecisionPrefix(ticketId),
        decision => decision.ticketId === ticketId, 'WORK_SUBSCRIPTION_BUDGET')).sort((left, right) => left.removedAt - right.removedAt)
      const requeues = (await Promise.all([...new Set(ownerships.map(ownership => ownership.sourceEventId))]
        .map(async eventId => tx.get<RequeueDecision>('work-requeue', requeueKey(eventId))))).filter((decision): decision is RequeueDecision => decision !== undefined)
        .sort((left, right) => left.createdAt - right.createdAt)
      return { ticketId, state: ticket.state, directionVersion: ticket.directionVersion ?? 1, ...(ticket.constraint ? { constraint: ticket.constraint } : {}),
        inputs, subscriptions, fanouts, ownerships, notes, subscriptionDecisions, requeues, recoveries }
    })
  }

  private async fanoutDenial(tx: AsyncTx, event: SourceEvent, grant: HumanGrant) {
    if (!this.sources.belongsToSource(event)) return 'SOURCE_NOT_AUTHORIZED'
    if (event.type === 'deleted') return 'DELETED'
    if (!await isCurrentSourceEvent(tx, event)) return 'SOURCE_NOT_CURRENT'
    if (event.authorKind !== 'human') return 'CONTEXT_ONLY'
    const denial = await humanInputDenial(tx, event, grant, this.authorizeImSource)
    if (denial) return denial
    const control = sourceControl(event)
    if (control) return control.kind === 'answer' ? 'ATTENTION_ANSWER' : 'STOP_REQUEST'
    if (event.addressing === 'ambient') return 'CONTEXT_ONLY'
    return undefined
  }

  private async ineligibleReason(tx: AsyncTx, event: SourceEvent, ticket: Work['ticket']) {
    if (ticket.constraint) return `BLOCKED_${ticket.constraint.kind.toUpperCase().replace('-', '_')}`
    const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!trigger || trigger.instanceId !== this.instanceId || !ticketReceivesSource(trigger, event.source)) return 'SOURCE_NOT_AUTHORIZED'
    if (ticket.state === 'ended' && !await this.revalidateMandate(tx, ticket, trigger)) return 'MANDATE_NOT_CURRENT'
    return undefined
  }

  private async recordTarget(tx: AsyncTx, event: SourceEvent, target: Omit<WorkFanoutTarget, 'id' | 'instanceId' | 'eventId' | 'threadId' | 'authorId' | 'authorKind' | 'addressing' | 'eventType' | 'receivedAt'>) {
    const id = fanoutTargetKey(target.ticketId, event.id)
    const record: WorkFanoutTarget = { id, instanceId: this.instanceId, eventId: event.id, threadId: event.threadId, authorId: event.authorId,
      authorKind: event.authorKind, addressing: event.addressing, eventType: event.type, receivedAt: this.now(), ...target }
    if (!await tx.replace('work-fanout-target', id, record)) await tx.insert('work-fanout-target', id, record)
  }

  private async addOwnership(tx: AsyncTx, ticketId: string, eventId: string, inputId: string, subscriptionId: string, basis: WorkOwnership['basis'], reason?: string) {
    const id = ownershipKey(ticketId, eventId)
    const existing = await tx.get<WorkOwnership>('work-ownership', id)
    if (existing) return existing
    const ownership: WorkOwnership = { id, instanceId: this.instanceId, ticketId, sourceEventId: eventId, inputId, subscriptionId, state: 'owned', basis,
      ...(reason ? { reason } : {}), assignedAt: this.now() }
    await tx.insert('work-ownership', id, ownership)
    const eventKey = eventOwnershipKey(eventId, id)
    if (!await tx.replace('event-work-ownership', eventKey, ownership)) await tx.insert('event-work-ownership', eventKey, ownership)
    return ownership
  }

  private async updateOwnership(tx: AsyncTx, ownership: WorkOwnership) {
    if (!await tx.replace('work-ownership', ownership.id, ownership)
      || !await tx.replace('event-work-ownership', eventOwnershipKey(ownership.sourceEventId, ownership.id), ownership)) {
      throw new CoreError('INCOMPLETE_STATE', 'The Ticket and event ownership records must both exist.')
    }
  }

  private async insertInput(tx: AsyncTx, input: WorkInput) {
    await tx.insert('work-input', input.id, input)
    await tx.insert('pending-input', pendingInputKey(input.ticketId, input.id), { ticketId: input.ticketId, inputId: input.id })
  }

  private async ownershipsForEvent(tx: AsyncTx, eventId: string) {
    return this.scanAll<WorkOwnership>(tx, 'event-work-ownership', eventOwnershipPrefix(eventId), ownership => ownership.sourceEventId === eventId, 'WORK_OWNERSHIP_BUDGET')
  }

  private async recordRecovery(tx: AsyncTx, ticket: Work['ticket'], sourceEventId: string, inputId: string,
    reason: RecoveryDecision['reason'] = 'AUTHORIZED_HUMAN_FOLLOWUP', allowedRequesterIds = this.allowedRequesterIds) {
    const mandate = await tx.get<Work['mandate']>('mandate', ticket.mandateId)
    const decision = mandate && await tx.get<Work['decision']>('decision', mandate.decisionId)
    if (!mandate || !decision) throw new CoreError('INCOMPLETE_STATE', 'Recovering a Ticket requires its original Mandate and Decision.')
    const id = recoveryKey(ticket.id, inputId)
    const recovery: RecoveryDecision = { id, instanceId: this.instanceId, ticketId: ticket.id, inputId, sourceEventId,
      mandateId: mandate.id, mandateDecisionId: decision.id, policyVersion: decision.policyVersion,
      currentPolicyVersion: JSON.stringify(['intake-recovery', this.source.sourceInstanceId, [...allowedRequesterIds].sort()]),
      reason, checkedAt: this.now() }
    if (!await tx.replace('recovery-decision', id, recovery)) await tx.insert('recovery-decision', id, recovery)
    return id
  }

  private async revalidateMandate(tx: AsyncTx, ticket: Work['ticket'], trigger: Work['trigger']) {
    const mandate = await tx.get<Work['mandate']>('mandate', ticket.mandateId)
    const decision = mandate && await tx.get<Work['decision']>('decision', mandate.decisionId)
    if (!mandate || !decision) throw new CoreError('INCOMPLETE_STATE', 'Recovering a Ticket requires its Mandate and Decision.')
    let scopeMatchesSource = mandate.scope === trigger.text
    if (!scopeMatchesSource) {
      const link = await tx.get<{ workBriefId: string; workItemId: string }>('work-ticket', ticket.id)
      const item = link ? await tx.get<{ workBriefId: string; goal: string }>('work-item', link.workItemId) : undefined
      scopeMatchesSource = !!link && !!item && item.workBriefId === link.workBriefId && mandate.scope === item.goal
    }
    return scopeMatchesSource && ['local', 'remote', 'auto'].includes(mandate.environment)
      && ['explicit', 'inferred'].includes(mandate.strength) && decision.outcome === 'accept' && decision.triggerId === trigger.id
  }

  private async authorizedTicket(tx: AsyncTx, ticketId: string) {
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!ticket || !trigger) throw new CoreError('NOT_FOUND', 'The Ticket does not exist.')
    if (trigger.source.sourceInstanceId !== this.source.sourceInstanceId
      && trigger.deliveryOrigin?.source.sourceInstanceId !== this.source.sourceInstanceId) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Ticket belongs to a different source instance.')
    }
    return ticket
  }

  private async subscriptionsForThread(tx: AsyncTx, threadId: string, sourceInstanceId: string) {
    return this.scanAll<ThreadSubscription>(tx, 'thread-subscription', subscriptionPrefix(sourceInstanceId, threadId),
      subscription => subscription.threadId === threadId && subscription.sourceInstanceId === sourceInstanceId, 'WORK_OWNERSHIP_BUDGET')
  }

  private async subscriptionsForTicket(tx: AsyncTx, ticketId: string) {
    return this.scanAll<ThreadSubscription>(tx, 'ticket-thread-subscription', ticketSubscriptionPrefix(ticketId),
      subscription => subscription.ticketId === ticketId, 'WORK_OWNERSHIP_BUDGET')
  }

  private async scanAll<T>(tx: AsyncTx, kind: 'thread-subscription' | 'ticket-thread-subscription' | 'work-input' | 'pending-input' | 'work-fanout-target' | 'work-ownership' | 'event-work-ownership' | 'work-note' | 'subscription-decision' | 'recovery-decision', prefix: string,
    predicate: (value: T) => boolean, budget: string) {
    const items: T[] = []
    let cursor = prefix
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await tx.scan<T>(kind, { limit: 100, after: cursor })
      items.push(...page.items.map(item => item.value).filter(predicate))
      if (!page.cursor || !page.cursor.startsWith(prefix)) return items
      cursor = page.cursor
      if (pageCount === 9) {
        const confirmation = await tx.scan<T>(kind, { limit: 1, after: cursor })
        if (!confirmation.items.some(item => item.value !== undefined && predicate(item.value))) return items
      }
    }
    throw new CoreError(budget, 'The Ticket ownership query exceeds its declared 1000-record audit budget.')
  }
}
