import { createHash } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError } from './model.js'
import { triggerDeliveryTarget, type Work } from './model.js'
import type { AsyncTx, Storage } from './storage.js'
import type { Effect, EffectContext, EffectHandler, EffectResult } from './effects.js'
import type { SourceEvent, SourceEvents } from './source-events.js'
import { isCurrentSourceEvent } from './source-events.js'
import { requesterForPolicy } from './source-ownership.js'
import { mainPrefix } from './main-conversation.js'
import { localDeliveryChannel, type Deliveries, type Delivery, type DeliveryChannel } from './deliveries.js'
import type { Attention } from './attention.js'
import type { Assignment, ReadyReport } from './execution.js'
import type { DeliveryState } from './delivery-state.js'
import { associatedInput, type WorkInputs } from './work-inputs.js'
import type { MainSourceHandoff } from './main-source.js'
import type { FeishuSourceReply } from './feishu-delivery.js'
import { deliverPeriodicReport } from './periodic-reports.js'
import { mainResultReply, type MainWorkBrief } from './work-delegation.js'
import { operationBlockedIn } from './operation-receipts.js'
import { isExecutionPaused } from './execution-pauses.js'
import { dependencyState } from './work-dependencies.js'
import { jointDeliveryBlockedIn, type JointAccess } from './work-integration.js'

interface MainReplyRecord extends FeishuSourceReply {
  handoffId: string
  mainId: string
  sourceEventId: string
  nativeVersion: SourceEvent['version']
  effectId: string
  effectGeneration: string
}

interface SourceReplyChannel extends DeliveryChannel {
  deliverSourceReply?(reply: FeishuSourceReply, context: { idempotencyKey: string; signal: AbortSignal }): Promise<EffectResult>
  reconcileSourceReply?(reply: FeishuSourceReply, context: { idempotencyKey: string; signal: AbortSignal }): Promise<EffectResult>
}

function matchesOrigin(origin: NonNullable<Work['trigger']['deliveryOrigin']>, record: MainSourceHandoff | SourceEvent) {
  const handoff = 'sourceEventId' in record
  const version = handoff ? record.nativeVersion : record.version
  return origin.sourceEventId === (handoff ? record.sourceEventId : record.id)
    && origin.source.sourceInstanceId === (handoff ? record.sourceInstanceId : record.source.sourceInstanceId)
    && origin.authorId === record.authorId && origin.threadId === record.threadId && origin.eventId === record.objectId
    && origin.nativeVersion.order === version.order && origin.nativeVersion.value === version.value
}

async function reconciliationBlock(tx: AsyncTx, sourceInstanceId: string, requesterId: string) {
  const policy = await tx.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state',
    JSON.stringify(['policy-state', sourceInstanceId]))
  if (!policy?.configuration.allowedRequesterIds.includes(requesterId)) {
    return 'SOURCE_POLICY_REVOKED: the original requester is no longer authorized for reconciliation.'
  }
}

export class Outbox {
  private readonly channel: SourceReplyChannel
  constructor(
    private readonly storage: Storage,
    private readonly instanceId: string,
    private readonly deliveries: Deliveries,
    private readonly sourceEvents: SourceEvents,
    private readonly deliveryState: DeliveryState,
    private readonly inputs: WorkInputs,
    channel?: DeliveryChannel,
    private readonly jointAccess?: JointAccess,
  ) {
    this.channel = channel ?? localDeliveryChannel
  }

  handler(): EffectHandler {
    return {
      execute: (effect, context) => this.deliver(effect, context, false),
      reconcile: (effect, context) => this.deliver(effect, context, true),
    }
  }

  private async deliver(effect: Effect, context: EffectContext, reconciling: boolean): Promise<EffectResult> {
    if (context.inspectOnly && (!reconciling || effect.state !== 'unknown' || effect.payload.type === 'main-source-reply')) {
      return { type: 'unknown', reason: 'READ_ONLY_INSPECTION_UNAVAILABLE' }
    }
    if (effect.payload.type === 'main-source-reply') return this.deliverMainReply(effect, context, reconciling)
    if (effect.payload.type === 'periodic-report') return deliverPeriodicReport(this.storage, this.instanceId, effect, context, reconciling, this.channel)
    const ticketId = String(effect.payload.ticketId)
    const deliveryId = typeof effect.payload.deliveryId === 'string' ? effect.payload.deliveryId : undefined
    const prepared = await this.storage.transaction(this.instanceId, async transaction => {
      const trigger = await this.trigger(transaction, ticketId)
      let delivery = deliveryId ? await this.deliveries.get(transaction, deliveryId) : undefined
      if (!delivery) {
        return { invalid: reconciling
          ? 'INVALID_DELIVERY: reconciliation requires the immutable delivery record.'
          : 'INVALID_DELIVERY: the outbox effect has no immutable delivery record.' }
      }
      const mismatch = await this.validateImmutableDelivery(transaction, delivery, effect)
      if (mismatch) return { invalid: mismatch }
      if (reconciling) {
        const github = delivery.destination.sourceInstanceId.startsWith('github:')
        // Other channels can implement reconciliation by sending again with the same UUID.
        if (context.inspectOnly && !github) {
          return { blocked: 'READ_ONLY_INSPECTION_UNAVAILABLE' }
        }
        // GitHub can read the original marker after a direction change, while the requester remains authorized.
        const origin = trigger.deliveryOrigin
        if (github && delivery.purpose === 'result' && origin) {
          const blocked = await reconciliationBlock(transaction, origin.source.sourceInstanceId, requesterForPolicy(origin))
          if (blocked) return { blocked }
        } else if (!github && delivery.purpose === 'result' && (origin || trigger.source.sourceInstanceId === 'product-desktop'
          || await transaction.get('work-ticket', ticketId))) {
          const blocked = await this.validateDelivery(transaction, delivery, trigger, effect)
          if (blocked) return { blocked }
        }
        return { delivery, view: await this.deliveries.view(transaction, delivery) }
      }
      if (await this.dispatchBlocked(transaction, delivery, trigger)) {
        return { blocked: 'OPERATION_BLOCKED' }
      }
      if (delivery.purpose === 'result') {
        const target = await this.deliveryState.target(transaction, ticketId, 'result')
        if (target) {
          const redirected: Delivery = { ...delivery, destination: { actorId: target.destination.actorId,
            sourceInstanceId: target.destination.sourceInstanceId, eventId: target.destination.objectId,
            ...(target.destination.threadId ? { threadId: target.destination.threadId } : {}) } }
          delivery = await this.deliveries.record(transaction, redirected, effect)
        }
      }
      const invalid = await this.validateDelivery(transaction, delivery, trigger, effect)
      if (invalid) return { invalid }
      return { delivery, view: await this.deliveries.view(transaction, delivery) }
    })
    if ('invalid' in prepared) return { type: 'permanent', reason: prepared.invalid }
    if ('blocked' in prepared) return { type: 'defer', reason: prepared.blocked }
    const action = reconciling ? this.channel.reconcile?.bind(this.channel) : this.channel.deliver.bind(this.channel)
    if (!action) return { type: 'unknown', reason: 'The delivery channel cannot reconcile an unknown outcome.' }
    const snapshot = canonicalJson(prepared.delivery)
    const currentDelivery = async (tx: AsyncTx) => {
      const active = await tx.get<Effect>('effect', effect.queueKey)
      if (tx.instanceId !== this.instanceId || !active?.token || active.token !== effect.token || active.id !== effect.id
        || active.scope !== effect.scope || active.owner !== effect.owner || active.stream !== effect.stream || active.key !== effect.key
        || active.generation !== effect.generation || active.state !== effect.state || active.leaseUntil !== effect.leaseUntil
        || canonicalJson(active.payload) !== canonicalJson(effect.payload)) return
      const current = await this.deliveries.get(tx, prepared.delivery.id)
      if (current && canonicalJson(current) === snapshot) return current
    }
    const revalidate = async (tx: AsyncTx) => {
      context.signal.throwIfAborted()
      const current = await currentDelivery(tx)
      if (reconciling || !current) throw new CoreError('DELIVERY_STALE', 'The original delivery or dispatch lease changed.')
      const trigger = await this.trigger(tx, ticketId)
      if (await this.dispatchBlocked(tx, current, trigger)) {
        throw new CoreError('OPERATION_BLOCKED', 'The work is paused or waiting for an external receipt.')
      }
      const invalid = await this.validateDelivery(tx, current, trigger, effect)
      if (invalid) throw new CoreError(invalid.startsWith('TICKET_STOPPED') ? 'TICKET_STOPPED' : 'DELIVERY_STALE', invalid)
      context.signal.throwIfAborted()
    }
    const result = await action(prepared.view, { ...context, revalidate })
    if (result.type === 'success' && prepared.delivery.purpose === 'result' && !context.signal.aborted) {
      await commandTransaction(this.storage, this.instanceId, async tx => {
        const current = await currentDelivery(tx)
        if (!current || await this.validateDelivery(tx, current, await this.trigger(tx, ticketId), effect)) return
        const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
        // An accepted result cannot end a newer direction or undo a stop while the platform was responding.
        if (!ticket || ticket.constraint || ticket.state !== 'open' || await operationBlockedIn(tx, ticketId)
          || (await this.deliveryState.outstanding(tx, ticketId)).length || (await this.inputs.pendingInputsForTicket(tx, ticketId)).length) return
        await tx.replace('ticket', ticketId, { ...ticket, state: 'ended' })
      })
    }
    return result
  }

  private async dispatchBlocked(tx: AsyncTx, delivery: Delivery, trigger: Work['trigger']) {
    const { ticketId } = delivery
    if (delivery.purpose === 'result' && (await dependencyState(tx, ticketId)).blocked) return true
    if (delivery.purpose === 'result' && await jointDeliveryBlockedIn(tx, ticketId, true, this.jointAccess)) return true
    if (await isExecutionPaused(tx, { ticketId }) || await operationBlockedIn(tx, ticketId)) return true
    const sources = new Set([trigger.source.sourceInstanceId, delivery.destination.sourceInstanceId])
    for (const id of sources) {
      if ((await tx.get<{ paused: boolean }>('processing-state', JSON.stringify(['processing-state', id])))?.paused) return true
    }
    return false
  }

  private async deliverMainReply(effect: Effect, context: { idempotencyKey: string; signal: AbortSignal }, reconciling: boolean): Promise<EffectResult> {
    const replyId = effect.payload.replyId
    if (typeof replyId !== 'string' || replyId !== effect.key) return { type: 'permanent', reason: 'INVALID_DELIVERY: invalid Main reply identity.' }
    const checked = await this.storage.transaction(this.instanceId, async tx => {
      const reply = await tx.get<MainReplyRecord>('main-source-reply', replyId)
      if (!reply || reply.id !== replyId || reply.effectId !== effect.id || reply.effectGeneration !== effect.generation) {
        return { invalid: 'INVALID_DELIVERY: the Main reply does not match its durable Effect.' }
      }
      const receipt = await tx.get<{ attempts?: number }>('effect-receipt', JSON.stringify([effect.id, effect.generation]))
      if (reconciling) {
        // An unknown external outcome keeps the original reply identity. A later edit,
        // recall or handoff transition must not turn an already accepted send into a
        // permanent failure; the Feishu channel owns the stable UUID reconciliation.
        const blocked = await reconciliationBlock(tx, reply.destination.sourceInstanceId, reply.destination.actorId)
        if (blocked) return { blocked }
        return { reply: { ...reply, attempts: receipt?.attempts ?? effect.attempts } }
      }
      const handoff = await tx.get<MainSourceHandoff>('main-source-handoff', reply.handoffId)
      const event = await tx.get<SourceEvent>('source-event', reply.sourceEventId)
      const policy = await tx.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state',
        JSON.stringify(['policy-state', reply.destination.sourceInstanceId]))
      const state = await tx.get<{ mainId: string }>('main-state', mainPrefix(handoff?.imDestination?.conversationId ?? 'main') + 'main')
      if (!handoff || handoff.state !== 'presented' || handoff.workBriefId || handoff.mainId !== reply.mainId
        || state?.mainId !== reply.mainId || handoff.sourceEventId !== reply.sourceEventId
        || handoff.sourceInstanceId !== reply.destination.sourceInstanceId || handoff.authorId !== reply.destination.actorId
        || handoff.objectId !== reply.destination.eventId || handoff.threadId !== reply.destination.threadId
        || JSON.stringify(handoff.nativeVersion) !== JSON.stringify(reply.nativeVersion)
        || !event || !['feishu', 'im'].includes(event.source.kind) || event.source.sourceInstanceId !== reply.destination.sourceInstanceId
        || event.authorId !== reply.destination.actorId || event.authorKind !== 'human' || event.addressing === 'ambient'
        || event.objectId !== reply.destination.eventId || event.threadId !== reply.destination.threadId
        || JSON.stringify(event.version) !== JSON.stringify(reply.nativeVersion) || !await isCurrentSourceEvent(tx, event)
        || !policy?.configuration.allowedRequesterIds.includes(requesterForPolicy(event))) {
        return { invalid: 'SOURCE_NOT_CURRENT: the Main reply source, audience or authorization changed.' }
      }
      return { reply: { ...reply, attempts: receipt?.attempts ?? effect.attempts } }
    })
    if ('invalid' in checked) return { type: 'permanent', reason: checked.invalid }
    if ('blocked' in checked) return { type: 'unknown', reason: checked.blocked }
    const action = reconciling ? this.channel.reconcileSourceReply?.bind(this.channel) : this.channel.deliverSourceReply?.bind(this.channel)
    if (!action) return { type: 'unknown', reason: 'The delivery channel cannot send a ticketless Main reply.' }
    return action(checked.reply, context)
  }

  private async validateImmutableDelivery(transaction: AsyncTx, delivery: Delivery, effect: Effect): Promise<string | undefined> {
    if (delivery.instanceId !== this.instanceId || delivery.ticketId !== effect.payload.ticketId || delivery.id !== effect.payload.deliveryId
      || delivery.purpose !== effect.payload.purpose || delivery.effectId !== effect.id || delivery.effectGeneration !== effect.generation) {
      return 'INVALID_DELIVERY: the delivery does not match its original Effect generation.'
    }
    if (!await transaction.get<Work['ticket']>('ticket', delivery.ticketId)) return 'NOT_FOUND: the delivery Ticket does not exist.'
    return undefined
  }

  private async trigger(transaction: AsyncTx, ticketId: string) {
    const ticket = await transaction.get<Work['ticket']>('ticket', ticketId)
    const trigger = ticket && await transaction.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!ticket || !trigger) throw new CoreError('NOT_FOUND', 'The work does not exist in this instance.')
    return trigger
  }

  private async matchesMainRequest(tx: AsyncTx, workBriefId: string, trigger: Work['trigger']) {
    const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
    if (brief?.authorization?.kind !== 'authorized-main-actor' || brief.sourceEventId && trigger.eventId !== brief.sourceEventId
      || trigger.source.sourceInstanceId !== brief.authorization.sourceInstanceId || trigger.source.actorId !== brief.authorization.actorId) return false
    if (!brief.sourceHandoffId) return !trigger.deliveryOrigin
    const handoff = await tx.get<MainSourceHandoff>('main-source-handoff', brief.sourceHandoffId)
    if (!handoff || handoff.state !== 'delegated' || handoff.workBriefId !== brief.id || handoff.mainId !== brief.mainId) return false
    const origin = trigger.deliveryOrigin
    if (!origin) return (await tx.get<SourceEvent>('source-event', handoff.sourceEventId))?.source.kind === 'schedule'
    return matchesOrigin(origin, handoff)
  }

  private async validateDelivery(transaction: AsyncTx, delivery: Delivery, trigger: Work['trigger'], effect: Effect): Promise<string | undefined> {
    const ticket = await transaction.get<Work['ticket']>('ticket', delivery.ticketId)
    if (!ticket) return 'NOT_FOUND: the delivery Ticket does not exist.'
    if (ticket.constraint?.kind === 'stopped') return 'TICKET_STOPPED: the Ticket was stopped before dispatch.'
    const authorizedTarget = delivery.purpose === 'result' ? await this.deliveryState.target(transaction, delivery.ticketId, 'result') : undefined
    const defaultTarget = triggerDeliveryTarget(trigger)
    const foreign = delivery.destination.sourceInstanceId !== defaultTarget.source.sourceInstanceId
    const originEvent = trigger.deliveryOrigin
      ? await transaction.get<SourceEvent>('source-event', trigger.deliveryOrigin.sourceEventId) : undefined
    const originPolicy = trigger.deliveryOrigin
      ? await transaction.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state',
        JSON.stringify(['policy-state', trigger.deliveryOrigin.source.sourceInstanceId])) : undefined
    const requireOriginPolicy = delivery.purpose === 'result' || trigger.deliveryOrigin?.source.kind === 'github'
    if (trigger.deliveryOrigin && (!originEvent || !await isCurrentSourceEvent(transaction, originEvent)
      || originEvent.authorId !== trigger.deliveryOrigin.authorId
      || originPolicy && !originPolicy.configuration.allowedRequesterIds.includes(requesterForPolicy(originEvent))
      || requireOriginPolicy && (!originPolicy || !matchesOrigin(trigger.deliveryOrigin, originEvent)))) {
      return 'SOURCE_NOT_CURRENT: the original Main source is no longer current and authorized.'
    }
    if (!trigger.deliveryOrigin && trigger.source.kind === 'github' && trigger.nativeVersion && trigger.threadId) {
      const event = await this.sourceEvents.candidate(transaction, { threadId: trigger.threadId, objectId: trigger.eventId })
      const policy = await transaction.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state',
        JSON.stringify(['policy-state', trigger.source.sourceInstanceId]))
      if (!event || !this.sourceEvents.belongsToSource(event) || event.version.order !== trigger.nativeVersion.order
        || event.version.value !== trigger.nativeVersion.value || policy && !policy.configuration.allowedRequesterIds.includes(event.authorId)) {
        return 'SOURCE_NOT_CURRENT: the GitHub request changed before dispatch.'
      }
    }
    if (foreign && !authorizedTarget && delivery.purpose !== 'attention' && delivery.purpose !== 'answer') return 'SOURCE_MISMATCH: the delivery destination belongs to another source instance.'
    if (delivery.purpose === 'acknowledgement') {
      if (delivery.basis.kind !== 'accepted-request' || delivery.basis.triggerId !== trigger.id) return 'INVALID_DELIVERY: an acknowledgement needs the accepted request.'
      if (delivery.destination.eventId !== defaultTarget.eventId || delivery.destination.threadId !== defaultTarget.threadId
        || delivery.destination.actorId !== defaultTarget.source.actorId) {
        return 'DESTINATION_MISMATCH: an acknowledgement returns to the original request.'
      }
      return undefined
    }
    if (delivery.purpose === 'result') {
      const mainWork = await transaction.get<{ workBriefId: string }>('work-ticket', delivery.ticketId)
      if (trigger.source.sourceInstanceId === 'product-desktop' && !mainWork) {
        return 'MAIN_RESULT_REQUIRED: a product result needs its Main work ownership.'
      }
      const evidence = authorizedTarget?.evidenceEventId ? await transaction.get<SourceEvent>('source-event', authorizedTarget.evidenceEventId) : undefined
      if (foreign) {
        const input = evidence ? await associatedInput(transaction, delivery.ticketId, evidence) : undefined
        if (!input || !evidence || input.association?.ownerSourceInstanceId !== trigger.source.sourceInstanceId
          || evidence.source.sourceInstanceId !== delivery.destination.sourceInstanceId || evidence.threadId !== delivery.destination.threadId
          || evidence.objectId !== delivery.destination.eventId || evidence.authorId !== delivery.destination.actorId) {
          return 'ASSOCIATION_REQUIRED: a cross-source result requires its exact authorized native follow-up.'
        }
      }
      if (evidence) {
        if (!await isCurrentSourceEvent(transaction, evidence)) return 'SOURCE_NOT_CURRENT: the destination evidence is no longer current.'
        const policy = await transaction.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state', JSON.stringify(['policy-state', evidence.source.sourceInstanceId]))
        if (policy && !policy.configuration.allowedRequesterIds.includes(requesterForPolicy(evidence))) return 'ACTOR_NOT_ALLOWED: the destination follow-up actor is no longer authorized.'
      }
      if (delivery.basis.kind !== 'ready-report') return 'INVALID_DELIVERY: a result needs a ready-report basis.'
      const report = await transaction.get<ReadyReport>('report', delivery.ticketId)
      if (!report || report.id !== delivery.basis.reportId || report.ticketId !== delivery.ticketId
        || report.directionVersion !== delivery.basis.directionVersion || report.directionVersion !== ticket.directionVersion
        || effect.payload.reportId !== undefined && effect.payload.reportId !== report.id) return 'NOT_READY: result delivery requires the current ready report.'
      const assignment = await transaction.get<Assignment>('assignment', delivery.ticketId)
      if (!assignment || assignment.ticketId !== ticket.id || report.assignmentId !== assignment.id) return 'NOT_READY: the ready report belongs to an older Assignment generation.'
      if (ticket.constraint) return 'TICKET_CONSTRAINED: the Ticket is waiting for a person before delivery.'
      if (mainWork) {
        if (!await this.matchesMainRequest(transaction, mainWork.workBriefId, trigger)) {
          return 'MAIN_RESULT_REQUIRED: the result no longer belongs to the original Main request.'
        }
        const allowEnded = ticket.state === 'ended' && effect.attempts > 1
          && delivery.effectId === effect.id && delivery.effectGeneration === effect.generation
        const reply = await mainResultReply(transaction, delivery.ticketId, report.id, allowEnded, this.jointAccess)
        if (!reply || ('text' in reply ? delivery.text !== reply.text
          : createHash('sha256').update(delivery.text).digest('hex') !== reply.digest)
          || delivery.basis.directionVersion !== report.directionVersion) {
          return 'MAIN_RESULT_REQUIRED: the result Delivery needs the current durable Main reply.'
        }
      }
      const authorizedEventId = authorizedTarget?.destination.objectId ?? defaultTarget.eventId
      const authorizedThreadId = authorizedTarget ? authorizedTarget.destination.threadId : defaultTarget.threadId
      const authorizedActorId = authorizedTarget?.destination.actorId ?? defaultTarget.source.actorId
      const authorizedSource = authorizedTarget?.destination.sourceInstanceId ?? defaultTarget.source.sourceInstanceId
      if (delivery.destination.sourceInstanceId !== authorizedSource || delivery.destination.eventId !== authorizedEventId || delivery.destination.threadId !== authorizedThreadId
        || delivery.destination.actorId !== authorizedActorId) {
        return 'DESTINATION_MISMATCH: the result destination has not been authorized to change.'
      }
      return undefined
    }
    if (delivery.purpose === 'attention') {
      if (delivery.basis.kind !== 'waiting-attention') return 'INVALID_DELIVERY: an attention delivery needs its question.'
      const attention = await transaction.get<Attention>('attention', delivery.basis.attentionId)
      if (!attention || attention.ticketId !== delivery.ticketId || attention.status !== 'waiting') return 'ATTENTION_STALE: the question was answered or superseded before delivery.'
      const event = attention.questionSourceEventId ? await transaction.get<SourceEvent>('source-event', attention.questionSourceEventId) : undefined
      if (foreign) {
        const input = event ? await associatedInput(transaction, delivery.ticketId, event) : undefined
        if (!event || !input || input.association?.ownerSourceInstanceId !== trigger.source.sourceInstanceId
          || attention.destination.sourceInstanceId !== event.source.sourceInstanceId || attention.destination.threadId !== event.threadId
          || attention.destination.eventId !== event.objectId || attention.destination.actorId !== event.authorId) {
          return 'SOURCE_MISMATCH: a cross-source question needs the exact owner-authorized input and native recipient.'
        }
      }
      if (event) {
        if (!await isCurrentSourceEvent(transaction, event)) return 'SOURCE_NOT_CURRENT: the question event is no longer current.'
        const policy = await transaction.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state', JSON.stringify(['policy-state', event.source.sourceInstanceId]))
        if (policy && !policy.configuration.allowedRequesterIds.includes(requesterForPolicy(event))) return 'ACTOR_NOT_ALLOWED: the question author is no longer authorized.'
      }
      if (ticket.constraint?.kind !== 'waiting-human' || ticket.constraint.attentionId !== attention.id
        || attention.directionVersion !== undefined && attention.directionVersion !== (ticket.directionVersion ?? 1)) {
        return 'ATTENTION_STALE: the question is no longer the current constraint.'
      }
      if (canonicalJson(delivery.destination) !== canonicalJson(attention.destination)) return 'DESTINATION_MISMATCH: a question returns to the message that caused it.'
      return undefined
    }
    if (delivery.purpose === 'answer') {
      if (delivery.basis.kind !== 'human-question' || !delivery.basis.fact.trim() || !delivery.basis.questionText.trim()) {
        return 'INVALID_DELIVERY: an answer needs a human question and an explicit Worker fact.'
      }
      const question = await transaction.get<SourceEvent>('source-event', delivery.basis.questionEventId)
      const associated = foreign && question ? await associatedInput(transaction, delivery.ticketId, question) : undefined
      if (!question || (!this.sourceEvents.belongsToSource(question) && associated?.association?.ownerSourceInstanceId !== trigger.source.sourceInstanceId) || question.authorKind !== 'human') {
        return 'ANSWER_WITHOUT_QUESTION: an answer must name a trusted human question from this source.'
      }
      if (!await isCurrentSourceEvent(transaction, question)) return 'SOURCE_NOT_CURRENT: the answered question is no longer current.'
      const policy = await transaction.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state', JSON.stringify(['policy-state', question.source.sourceInstanceId]))
      if (policy && !policy.configuration.allowedRequesterIds.includes(requesterForPolicy(question))) return 'ACTOR_NOT_ALLOWED: the question author is no longer authorized.'
      if (delivery.destination.sourceInstanceId !== question.source.sourceInstanceId || delivery.destination.actorId !== question.authorId
        || delivery.destination.eventId !== question.objectId || delivery.destination.threadId !== question.threadId) {
        return 'DESTINATION_MISMATCH: an answer returns to the human question it names.'
      }
      return undefined
    }
    if (delivery.purpose === 'policy') {
      if (delivery.basis.kind !== 'policy-update' || !Number.isInteger(delivery.basis.revision) || delivery.basis.revision < 1) return 'INVALID_DELIVERY: a policy notice needs its revision.'
      return undefined
    }
    return 'INVALID_DELIVERY: unsupported delivery purpose.'
  }
}
