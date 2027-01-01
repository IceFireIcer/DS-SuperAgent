import type { MainSourceHandoff } from './main-source.js'
import type { DesktopSource, IntakePolicy, Source } from './model.js'
import type { Proactive } from './proactive.js'
import type { SourceEvaluations } from './source-evaluations.js'
import type { SourceEvent, SourceProjection } from './source-events.js'
import { requesterForPolicy, sourceControl, type SourceAttentions } from './source-ownership.js'
import type { ImAddress } from './im-accounts/types.js'
import type { AsyncTx } from './storage.js'
import type { WorkInputs } from './work-inputs.js'

export interface SourceIntake {
  decision: 'ignore' | 'background' | 'explicit' | 'candidate'
  reason: string
  route: 'none' | 'background' | 'main' | 'existing-work' | 'candidate'
  routeReason: string
  classificationCalls: number
  evidence: {
    instanceId: string
    eventId?: string
    source: Source
    threadId: string
    objectId: string
    version: SourceEvent['version']
    authorId: string
    authorKind: SourceEvent['authorKind']
    addressing: SourceEvent['addressing']
    type: SourceEvent['type']
    mode?: IntakePolicy['mode']
    policyRevision?: number
    matchedRules: string[]
    evaluationId?: string
    batchId?: string
    evaluationOutcome?: 'pending' | 'accepted' | 'rejected' | 'unavailable'
    evaluationReason?: string
    currentEventId?: string
    projectionState?: SourceProjection['state']
    workerSubscription?: boolean
    waitingAttention?: boolean
    mainId?: string
    handoffId?: string
    ticketIds?: string[]
  }
}

export interface SourceIntakeOptions {
  source: DesktopSource
  policy?: Omit<IntakePolicy, 'assess'> | undefined
  policyRevision?: number | undefined
  inputs: Pick<WorkInputs, 'recordFanout' | 'threadHasWorkerSubscriptions' | 'ownershipsForEventInTransaction' | 'controlFromSource'>
  hasWaitingSourceAttention: (tx: AsyncTx, event: SourceEvent) => Promise<boolean>
  attentions: SourceAttentions
  authorizeImSource?: ((tx: AsyncTx, event: SourceEvent) => Promise<boolean>) | undefined
  proactive?: Pick<Proactive, 'enqueue'> | undefined
  evaluations?: Pick<SourceEvaluations, 'enqueueClassification'> | undefined
  mainId?: string | undefined
  handoff?: (tx: AsyncTx, event: SourceEvent) => Promise<MainSourceHandoff>
}

export type IntakeFact = Pick<SourceEvent, 'instanceId' | 'source' | 'threadId' | 'objectId' | 'version' | 'authorId' | 'authorKind' | 'addressing' | 'type'> & { id?: string }

function evidenceFor(event: IntakeFact): SourceIntake['evidence'] {
  const { instanceId, source, threadId, objectId, version, authorId, authorKind, addressing, type } = event
  return { instanceId, ...(event.id ? { eventId: event.id } : {}), source, threadId, objectId, version, authorId, authorKind, addressing, type, matchedRules: [] }
}

export function ignoredSourceIntake(event: IntakeFact, reason: string, evidence = evidenceFor(event)): SourceIntake {
  return { decision: 'ignore', reason, route: 'none', routeReason: 'NOT_ADMITTED', classificationCalls: 0, evidence }
}

function classify(event: SourceEvent, policy: SourceIntakeOptions['policy'], evidence: SourceIntake['evidence']): Pick<SourceIntake, 'decision' | 'reason'> {
  const matches = policy?.rules.filter(rule => rule.actorKinds.includes(event.authorKind) && rule.addressing.includes(event.addressing)) ?? []
  evidence.matchedRules = matches.map(rule => rule.id)
  if (event.authorKind === 'human' && event.addressing !== 'ambient') {
    return { decision: 'explicit', reason: 'ADDRESSED_HUMAN' }
  }
  if (event.authorKind === 'system') return { decision: 'background', reason: 'SYSTEM_EVENT' }
  if (!matches.some(rule => rule.mode === 'inferred')) {
    return { decision: 'background', reason: event.authorKind === 'human' ? 'AMBIENT' : 'NO_MATCHED_RULE' }
  }
  if (event.authorKind !== 'human' && !policy?.allowedBotActorIds.includes(event.authorId)) {
    return { decision: 'background', reason: 'ACTOR_NOT_ALLOWED' }
  }
  if (evidence.mode === 'off') return { decision: 'background', reason: 'INFERENCE_OFF' }
  return { decision: 'candidate', reason: 'INFERRED_RULE' }
}

/** The caller commits this result with the source projection, fan-out and any Main effect. */
export async function routeSourceIntake(tx: AsyncTx, event: SourceEvent, options: SourceIntakeOptions): Promise<SourceIntake> {
  const { source, inputs, policy = source.intake } = options
  const evidence = evidenceFor(event)
  evidence.mode = policy?.mode ?? 'off'
  if (options.policyRevision !== undefined) evidence.policyRevision = options.policyRevision
  const ignore = (reason: string) => ignoredSourceIntake(event, reason, evidence)
  if (event.instanceId !== tx.instanceId || event.source.kind !== (source.kind ?? 'desktop')
    || event.source.sourceInstanceId !== source.sourceInstanceId || event.source.actorId !== source.actorId
    || !source.allowedActorIds.includes(source.actorId)) return ignore('SOURCE_NOT_AUTHORIZED')
  if (!source.allowedThreadIds?.includes(event.threadId) && !source.allowedThreadPrefixes?.some(prefix => event.threadId.startsWith(prefix))) {
    return ignore('SOURCE_SCOPE_DENIED')
  }
  const key = JSON.stringify([tx.instanceId, event.source.kind, event.source.sourceInstanceId, event.threadId, event.objectId])
  const projection = await tx.get<SourceProjection>('source-object', key)
  if (projection) {
    evidence.projectionState = projection.state
    evidence.currentEventId = projection.eventId
  }
  if (event.versionVerified === false || projection?.eventId !== event.id) return ignore('SOURCE_NOT_CURRENT')
  if (event.type === 'deleted') {
    await inputs.recordFanout(tx, event)
    return ignore('DELETED')
  }
  if (projection.state !== 'current') return ignore('SOURCE_NOT_CURRENT')
  if (policy?.selfActorIds?.includes(event.authorId) || event.authorKind !== 'human' && event.authorId === source.actorId) {
    return ignore('SOURCE_SELF_MESSAGE')
  }
  if (source.kind === 'im' && (event.authorKind !== 'human' || event.addressing === 'mention'
    || !await options.authorizeImSource?.(tx, event))) return ignore('IM_AUDIENCE_CHANGED')
  if (event.authorKind === 'human' && !(policy?.allowedRequesterIds ?? source.allowedActorIds).includes(requesterForPolicy(event))) {
    return ignore('ACTOR_NOT_ALLOWED')
  }
  const intake = { ...classify(event, policy, evidence), classificationCalls: 0 as const, evidence }
  const addressed = intake.decision === 'explicit'
  const route = source.kind === 'im' ? await tx.get<{ address: ImAddress; sourceTenant?: string }>('im-main-address', event.objectId) : undefined
  const group = route?.address?.chatType === 'group'
  if (addressed && await duplicateFeishuEntry(tx, event, route?.address, route?.sourceTenant)) return ignore('SOURCE_REPLAY')
  // A forwarded message can quote a question code or command. Only the paired sender's direct reply can answer it.
  const forwarded = source.kind === 'im' && event.addressing === 'ambient'
  const control = forwarded ? undefined : sourceControl(event)
  const waiting = !group && (source.kind === 'feishu' || source.kind === 'im') && event.authorKind === 'human'
    && control?.kind !== 'stop' && await options.hasWaitingSourceAttention(tx, event)
  const subscribed = await inputs.threadHasWorkerSubscriptions(tx, event.threadId, event.source.sourceInstanceId)
  evidence.workerSubscription = subscribed
  evidence.waitingAttention = waiting
  // A fresh group mention starts its own request, even when another member has a pending Worker.
  if (!event.attachments?.length && !forwarded && !group) await inputs.recordFanout(tx, event)
  if (control) {
    if (event.attachments?.length) return ignore('ATTACHMENT_SCOPE_AMBIGUOUS')
    const result = await inputs.controlFromSource(tx, event, control, options.attentions)
    if (!result.ticketId) return { ...intake, decision: 'background', reason: result.reason, route: 'background', routeReason: result.reason }
    evidence.ticketIds = [result.ticketId]
    return { ...intake, decision: 'explicit', reason: control.kind === 'answer' ? 'ATTENTION_ANSWER' : 'STOP_REQUEST',
      route: 'existing-work', routeReason: result.reason }
  }
  const owners = (await inputs.ownershipsForEventInTransaction(tx, event.id)).filter(owner => owner.state !== 'requeued')
  if (owners.length) {
    const answer = owners.some(owner => owner.basis === 'attention-answer')
    evidence.ticketIds = owners.map(owner => owner.ticketId)
    return { ...intake, decision: 'explicit', reason: answer ? 'ATTENTION_ANSWER' : intake.reason,
      route: 'existing-work', routeReason: answer ? 'WAITING_ATTENTION' : 'WORKER_SUBSCRIPTION' }
  }
  if (waiting || addressed && subscribed && !group) {
    return { ...intake, route: 'background', routeReason: waiting ? 'WAITING_ATTENTION' : 'NO_ELIGIBLE_OWNER' }
  }
  if (addressed && options.mainId && options.handoff) {
    const handoff = await options.handoff(tx, event)
    evidence.mainId = handoff.mainId
    evidence.handoffId = handoff.id
    return { ...intake, route: 'main', routeReason: 'NEW_REQUEST' }
  }
  // Independently authorized proactive rules may observe a CI or bot fact even with generic inference off.
  if (options.proactive && !event.attachments?.length && event.authorKind !== 'system') {
    await options.proactive.enqueue(tx, { sourceInstanceId: source.sourceInstanceId, eventId: event.id,
      threadId: event.threadId, objectId: event.objectId, text: event.text!, authorId: event.authorId,
      authorKind: event.authorKind, addressing: event.addressing })
  }
  if (addressed) return { ...intake, route: 'none', routeReason: 'MAIN_INTAKE_DISABLED' }
  if (intake.decision === 'candidate') {
    if (event.attachments?.length) return ignore('ATTACHMENT_SCOPE_AMBIGUOUS')
    if (policy && options.evaluations) {
      const evaluation = await options.evaluations.enqueueClassification(tx, event, policy, options.policyRevision)
      if (evaluation) {
        evidence.evaluationId = evaluation.id
        evidence.batchId = evaluation.batchId
        const item = evaluation.items.find(candidate => candidate.eventId === event.id)!
        evidence.evaluationOutcome = item.outcome
        evidence.evaluationReason = item.reason
      }
    }
    return evidence.mode === 'observe' ? { ...intake, route: 'background', routeReason: 'OBSERVE_ONLY' }
      : { ...intake, route: 'candidate', routeReason: 'AWAITING_ASSESSMENT' }
  }
  return { ...intake, route: 'background', routeReason: 'CONTEXT_ONLY' }
}

async function duplicateFeishuEntry(tx: AsyncTx, event: SourceEvent, im?: ImAddress, sourceTenant?: string) {
  if (event.authorKind !== 'human' || event.type === 'deleted' || im?.actionId) return false
  let tenant = im?.tenantKey ?? sourceTenant, app = im?.appId, message = im?.messageId
  if (event.source.kind === 'feishu') {
    const scope = /^feishu:([^:]+):[^:]+:app:(.+)$/u.exec(event.source.sourceInstanceId)
    if (!scope || !event.objectId.startsWith('message:')) return false
    tenant = scope[1]
    app = scope[2]
    message = event.objectId.slice('message:'.length)
  } else if (im?.platform !== 'feishu') return false
  if (!tenant || !app || !message) return false
  const key = JSON.stringify(['feishu-entry', tenant, app, message])
  const owner = await tx.get<{ kind: string; eventId: string }>('channel-cursor', key)
  if (owner) return owner.kind !== event.source.kind || owner.kind === 'im' && owner.eventId !== event.id
  await tx.insert('channel-cursor', key, { kind: event.source.kind, eventId: event.id })
  return false
}
