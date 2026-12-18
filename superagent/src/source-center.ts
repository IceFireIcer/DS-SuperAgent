import { canonicalJson } from './commands.js'
import type { MainBinding } from './main-conversation.js'
import { navigationScope } from './main-navigation.js'
import { mainSourceHandoffID, type MainSourceHandoff } from './main-source.js'
import { CoreError, identifier, type Work } from './model.js'
import type { SourceEvaluation } from './source-evaluations.js'
import { sourceIntakeForEvent, type SourceEvent, type SourceProjection, type SourceReceipt } from './source-events.js'
import type { SourceIntake } from './source-intake.js'
import { sourceCenterConversation, sourceCenterHash, sourceCenterInput, sourceCenterOwnership, sourceCenterReason,
  sourceCenterReceipt, sourceCenterRows, sourceCenterSubscription, sourceCenterText, sourceCenterWork, sourceCenterWorkIdentity,
  sourceObjectKey, sameSourceObject, type SourceCenterAccess, type SourceCenterWork } from './source-center-facts.js'
import { ticketReceivesSource } from './source-ownership.js'
import { firstSourceReception, sourceCommandMatches } from './source-center-reception.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'
import type { RequeueDecision, WorkFanoutTarget, WorkOwnership } from './work-inputs.js'

export type { SourceCenterAccess, SourceCenterSource } from './source-center-facts.js'
export interface SourceCenterOptions extends SourceCenterAccess { storage: Storage }
export interface SourceCenterRequest {
  instanceId: string
  sourceInstanceId?: string
  ticketId?: string
  eventId?: string
  after?: string
  limit?: number
}

const unavailable = () => new CoreError('NOT_FOUND', 'This source event is unavailable in the current scope.')
const expired = () => new CoreError('INVALID_INPUT', 'Refresh the source event list and try again.')
const revoked = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'Source access changed. Refresh the source event list.')
const digest = (value: unknown) => sourceCenterHash(canonicalJson(value))

function validate(request: SourceCenterRequest) {
  identifier(request.instanceId, 'instanceId')
  for (const name of ['sourceInstanceId', 'ticketId'] as const) if (request[name] !== undefined) identifier(request[name], name)
  // A native event key embeds four validated identifiers and a content digest.
  if (request.eventId !== undefined && (typeof request.eventId !== 'string' || !request.eventId.trim()
    || Buffer.byteLength(request.eventId) > 8192 || /[\u0000-\u001f\u007f]/u.test(request.eventId))) throw expired()
  if (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 50)
    || request.after !== undefined && (typeof request.after !== 'string' || !request.after || request.after.length > 16384)) throw expired()
}

function matchesIntake(event: SourceEvent, intake: SourceIntake | undefined): intake is SourceIntake {
  const evidence = intake?.evidence
  return !!evidence && evidence.instanceId === event.instanceId && (!evidence.eventId || evidence.eventId === event.id)
    && evidence.source.kind === event.source.kind && evidence.source.sourceInstanceId === event.source.sourceInstanceId
    && evidence.source.actorId === event.source.actorId && evidence.threadId === event.threadId && evidence.objectId === event.objectId
    && evidence.authorId === event.authorId && evidence.authorKind === event.authorKind && evidence.addressing === event.addressing
    && evidence.version.order === event.version.order && evidence.version.value === event.version.value && evidence.type === event.type
}

function processing(intake: SourceIntake | undefined) {
  if (!intake) return undefined
  return { decision: intake.decision, route: intake.route, classificationCalls: intake.classificationCalls,
    reason: sourceCenterReason(intake.reason), routeReason: sourceCenterReason(intake.routeReason),
    matchedRules: intake.evidence.matchedRules.map(rule => sourceCenterText(rule, 128)),
    ...(intake.evidence.policyRevision !== undefined ? { policyRevision: intake.evidence.policyRevision } : {}) }
}

function addToIndex<T>(index: Map<string, T[]>, key: string, value: T) {
  const entries = index.get(key) ?? []
  entries.push(value)
  index.set(key, entries)
}

async function dataset(tx: AsyncTx, visible: Map<string, SourceEvent>, details: boolean) {
  const fanouts = await sourceCenterRows<WorkFanoutTarget>(tx, 'work-fanout-target')
  const tickets = await sourceCenterRows<Work['ticket']>(tx, 'ticket')
  const mains = await sourceCenterRows<MainBinding>(tx, 'main-state')
  const targets = new Map<string, Map<string, WorkFanoutTarget>>()
  for (const { id, value } of fanouts.rows) {
    const event = visible.get(value.eventId)
    if (!event || value.id !== id || value.instanceId !== tx.instanceId || value.threadId !== event.threadId
      || value.authorId !== event.authorId || value.authorKind !== event.authorKind || value.addressing !== event.addressing
      || value.eventType !== event.type || id !== `${JSON.stringify(['work-fanout-target', value.ticketId])}:${sourceCenterHash(event.id)}`) continue
    const group = targets.get(event.id) ?? new Map<string, WorkFanoutTarget>()
    group.set(value.ticketId, value)
    targets.set(event.id, group)
  }
  const originals = new Map<string, string[]>()
  for (const { id, value } of tickets.rows) {
    if (id === value.id && value.instanceId === tx.instanceId && visible.has(value.triggerId)) addToIndex(originals, value.triggerId, id)
  }
  const commands = new Map<string, number>()
  const assessments = new Map<string, SourceEvaluation[]>()
  let incomplete = fanouts.incomplete || tickets.incomplete || mains.incomplete
  if (details) {
    const receipts = await sourceCenterRows<{ receipt?: SourceReceipt }>(tx, 'source-command')
    const evaluations = await sourceCenterRows<SourceEvaluation>(tx, 'eval')
    incomplete ||= receipts.incomplete || evaluations.incomplete
    for (const { id, value } of receipts.rows) {
      const receipt = value.receipt
      if (receipt?.status !== 'recorded' || !receipt.eventId) continue
      const event = visible.get(receipt.eventId)
      if (event && sourceCommandMatches(event, id)) commands.set(event.id, (commands.get(event.id) ?? 0) + 1)
    }
    for (const { id, value } of evaluations.rows) {
      if (value.id !== id || !Array.isArray(value.items)) continue
      for (const item of value.items) {
        const event = visible.get(item.eventId)
        if (event && value.sourceInstanceId === event.source.sourceInstanceId && value.threadId === event.threadId) {
          addToIndex(assessments, event.id, value)
        }
      }
    }
  }
  return { visible, targets, originals, commands, assessments, mains, incomplete }
}
type Dataset = Awaited<ReturnType<typeof dataset>>

function originalRequest(trigger: Work['trigger'], event: SourceEvent) {
  return trigger.id === event.id && trigger.instanceId === event.instanceId && trigger.eventId === event.objectId
    && trigger.threadId === event.threadId && trigger.source.kind === event.source.kind
    && trigger.source.sourceInstanceId === event.source.sourceInstanceId && trigger.source.actorId === event.source.actorId
    && trigger.nativeVersion?.order === event.version.order && trigger.nativeVersion.value === event.version.value
}

function evaluations(event: SourceEvent, data: Dataset) {
  return (data.assessments.get(event.id) ?? []).flatMap(value => {
    const item = value.items.find(item => item.eventId === event.id)
    if (!item) return []
    const merged = value.items.some(other => other.eventId !== event.id && data.visible.has(other.eventId))
    return [{ id: value.id, state: value.state, outcome: item.outcome, semanticCalled: item.semanticCalled, merged,
      reason: sourceCenterReason(item.reason), ...(item.strength ? { strength: item.strength } : {}),
      ruleResults: item.ruleResults.map(rule => ({ ruleId: sourceCenterText(rule.ruleId, 128), matched: rule.matched })),
      classifier: item.classifier?.outcome, routerReviewed: !!item.routerReview, createdAt: value.createdAt,
      ...(value.completedAt !== undefined ? { completedAt: value.completedAt } : {}) }]
  }).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
}

async function eventProjection(tx: AsyncTx, event: SourceEvent, data: Dataset, access: SourceCenterAccess,
  workFor: (ticketId: string) => Promise<SourceCenterWork | undefined>, selectedEventId?: string) {
  const rawIntake = await sourceIntakeForEvent(tx, event.id)
  const intake = matchesIntake(event, rawIntake) ? rawIntake : undefined
  const projection = await tx.get<SourceProjection>('source-object', sourceObjectKey(event))
  const state = projection?.id === sourceObjectKey(event) && projection.instanceId === tx.instanceId
    && projection.source.kind === event.source.kind && projection.source.actorId === event.source.actorId
    && projection.source.sourceInstanceId === event.source.sourceInstanceId && projection.threadId === event.threadId
    && projection.objectId === event.objectId ? projection.state : 'unknown'
  const current = state === 'current' && projection?.eventId === event.id && projection.version.order === event.version.order
    && projection.version.value === event.version.value && event.versionVerified !== false && event.type !== 'deleted'
  const fanout = data.targets.get(event.id)
  const candidates = new Set<string>([...fanout?.keys() ?? [], ...data.originals.get(event.id) ?? []])
  const owners = await sourceCenterRows<WorkOwnership>(tx, 'event-work-ownership', `${JSON.stringify(['event-work-ownership', event.id])}:`)
  for (const row of owners.rows) if (row.value.sourceEventId === event.id) candidates.add(row.value.ticketId)
  for (const id of intake?.evidence.ticketIds ?? []) candidates.add(id)
  const savedMain = await tx.get<MainSourceHandoff>('main-source-handoff', mainSourceHandoffID(event.id))
  let main: { kind: 'main'; id: string; mainId: string; conversationId: string; state: MainSourceHandoff['state']; createdAt: number; updatedAt: number } | undefined
  if (savedMain?.version === 1 && savedMain.id === mainSourceHandoffID(event.id) && savedMain.instanceId === tx.instanceId && savedMain.sourceEventId === event.id
    && savedMain.sourceInstanceId === event.source.sourceInstanceId && savedMain.threadId === event.threadId && savedMain.objectId === event.objectId
    && savedMain.authorId === event.authorId && savedMain.authorKind === event.authorKind && savedMain.addressing === event.addressing
    && (!savedMain.sourceActorId || savedMain.sourceActorId === event.source.actorId)
    && savedMain.nativeVersion.order === event.version.order && savedMain.nativeVersion.value === event.version.value) {
    for (const { value: binding } of data.mains.rows) {
      const conversationId = binding.conversationId ?? 'main'
      if (binding.mainId !== savedMain.mainId || !await sourceCenterConversation(tx, conversationId, savedMain.mainId, access)) continue
      main = { kind: 'main', id: savedMain.id, mainId: savedMain.mainId, conversationId, state: savedMain.state,
        createdAt: savedMain.createdAt, updatedAt: savedMain.updatedAt }
      break
    }
    if (main && savedMain.workBriefId) {
      const brief = await tx.get<MainWorkBrief>('work-brief', savedMain.workBriefId)
      if (brief?.id === savedMain.workBriefId && brief.mainId === main.mainId && brief.instanceId === tx.instanceId
        && brief.sourceHandoffId === savedMain.id) {
        const split = await tx.get<MainWorkSplit>('work-split', brief.id)
        if (!split || split.workBriefId === brief.id && split.sourceEventId === brief.sourceEventId) {
          for (const itemId of split?.itemIds ?? [brief.id]) {
            const receipt = await tx.get<MainWorkReceipt>('work-receipt', itemId)
            if (receipt?.workBriefId === brief.id && (receipt.workItemId ?? brief.id) === itemId && receipt.ticketId) candidates.add(receipt.ticketId)
          }
        }
      }
    }
  }
  const targets = []
  for (const ticketId of candidates) {
    const work = await workFor(ticketId)
    if (!work) continue
    const target = fanout?.get(ticketId)
    const ownership = await sourceCenterOwnership(tx, event, ticketId)
    const input = await sourceCenterInput(tx, event, work, ownership)
    const receives = ticketReceivesSource(work.trigger, event.source)
    const subscription = receives ? await sourceCenterSubscription(tx, event, ticketId, target?.subscriptionId ?? ownership?.subscriptionId) : undefined
    const direct = originalRequest(work.trigger, event)
    const delegated = main && work.brief?.sourceHandoffId === main.id && savedMain?.workBriefId === work.brief.id
      && (work.trigger.deliveryOrigin?.sourceEventId === event.id || event.source.kind === 'schedule')
    if (!receives && !input?.associated && !delegated) continue
    if (!target && !input && !direct && !delegated) continue
    const workerOwned = !!input && ownership?.state === 'owned' && (!target || target.ownership === 'worker'
      && target.inputId === input.inputId && target.ownershipId === ownership.id)
    const receipts = []
    if (event.id === selectedEventId) {
      for (const delivery of await access.deliveries.list(tx, ticketId)) {
        const view = sourceCenterReceipt(delivery, event, work)
        if (view) receipts.push(view)
      }
    }
    targets.push({ kind: 'work' as const, ...sourceCenterWorkIdentity(work),
      route: delegated ? 'main-delegation' : direct ? 'accepted-request' : workerOwned ? 'worker' : 'context',
      state: ownership?.state === 'handed-back' ? 'handed-back' : ownership?.state === 'requeued' ? 'requeued'
        : workerOwned ? 'owned' : direct || delegated ? 'accepted' : target?.ownership === 'worker' ? 'unconfirmed' : 'context',
      subscription: subscription ? subscription.mode : 'inactive',
      reason: sourceCenterReason(ownership?.reason ?? target?.reason),
      ...(target ? { assignedAt: target.receivedAt } : {}),
      ...(ownership ? { ownershipId: ownership.id, basis: ownership.basis, assignedAt: ownership.assignedAt, endedAt: ownership.endedAt } : {}),
      ...(input ? { input } : {}), receipts })
  }
  const requeue = await tx.get<RequeueDecision>('work-requeue', JSON.stringify(['work-requeue', event.id]))
  const recordedCommands = data.commands.get(event.id) ?? 0
  const reception = { receivedAt: await firstSourceReception(tx, event), recordedCommands,
    duplicateCommands: Math.max(0, recordedCommands - 1), incomplete: data.incomplete }
  return { eventId: event.id, sourceInstanceId: event.source.sourceInstanceId, kind: event.source.kind,
    threadId: event.threadId, objectId: event.objectId, type: event.type, version: event.version, current, projection: state,
    verified: event.versionVerified !== false, text: event.type === 'deleted' ? undefined : sourceCenterText(event.text),
    authorKind: event.authorKind, addressing: event.addressing, attachmentCount: event.attachments?.length ?? 0,
    reception, processing: processing(intake), evaluations: evaluations(event, data),
    targets, ...(main ? { main } : {}),
    ...(requeue?.eventId === event.id && requeue.instanceId === tx.instanceId
      ? { requeue: { state: requeue.state, createdAt: requeue.createdAt, consumedAt: requeue.consumedAt } } : {}),
    incomplete: owners.incomplete || data.incomplete }
}

async function collect(tx: AsyncTx, access: SourceCenterAccess, request?: SourceCenterRequest) {
  const scope = await navigationScope(tx, access.actorId, access.clientId)
  const sources = await access.sources(tx)
  const kinds = new Map(sources.map(source => [source.id, source.kind]))
  if (kinds.size !== sources.length) throw new CoreError('INCOMPLETE_STATE', 'Source identities must be unique.')
  if (request?.sourceInstanceId && !kinds.has(request.sourceInstanceId)) throw revoked()
  const works = new Map<string, SourceCenterWork | undefined>()
  async function workFor(ticketId: string) {
    if (!works.has(ticketId)) works.set(ticketId, await sourceCenterWork(tx, ticketId, access))
    return works.get(ticketId)
  }
  if (request?.ticketId && !await workFor(request.ticketId)) throw unavailable()
  const events = await sourceCenterRows<SourceEvent>(tx, 'source-event')
  const visible = new Map<string, SourceEvent>()
  for (const { id, value } of events.rows) {
    if (value.id !== id || value.instanceId !== tx.instanceId || kinds.get(value.source.sourceInstanceId) !== value.source.kind
      || request?.sourceInstanceId && value.source.sourceInstanceId !== request.sourceInstanceId) continue
    if (await access.canReadEvent(tx, value)) visible.set(id, value)
  }
  const data = await dataset(tx, visible, !!request)
  const views: Awaited<ReturnType<typeof eventProjection>>[] = []
  for (const event of visible.values()) views.push(await eventProjection(tx, event, data, access, workFor, request?.eventId))
  views.sort((a, b) => (b.reception.receivedAt ?? -1) - (a.reception.receivedAt ?? -1) || a.eventId.localeCompare(b.eventId))
  const byObject = new Map<string, Set<string>>()
  for (const view of views) {
    const key = sourceObjectKey(visible.get(view.eventId)!)
    const tickets = byObject.get(key) ?? new Set<string>()
    for (const target of view.targets) tickets.add(target.ticketId)
    byObject.set(key, tickets)
  }
  const related = (eventId: string, ticketId: string) => byObject.get(sourceObjectKey(visible.get(eventId)!))?.has(ticketId)
  const incomplete = events.incomplete || data.incomplete || views.some(view => view.incomplete)
  async function recheck() {
    if (scope !== await navigationScope(tx, access.actorId, access.clientId) || digest(sources) !== digest(await access.sources(tx))) throw revoked()
    for (const event of visible.values()) if (!await access.canReadEvent(tx, event)) throw revoked()
    for (const [id, work] of works) if (work && !await sourceCenterWork(tx, id, access)) throw revoked()
    for (const view of views) if (view.main && !await sourceCenterConversation(tx, view.main.conversationId, view.main.mainId, access)) throw revoked()
  }
  return { scope, sources, visible, views, related, workFor, incomplete, recheck }
}

async function discussionsFor(tx: AsyncTx, ticketId: string, data: Awaited<ReturnType<typeof collect>>) {
  const work = await data.workFor(ticketId)
  const discussions = new Map<string, { sourceInstanceId: string; threadId: string; mode?: 'worker' | 'context'; required?: boolean }>()
  if (work) for (const event of data.visible.values()) {
    const { sourceInstanceId } = event.source
    const { threadId } = event
    const key = JSON.stringify([sourceInstanceId, threadId])
    if (discussions.has(key)) continue
    const subscription = ticketReceivesSource(work.trigger, event.source) && await sourceCenterSubscription(tx, event, ticketId)
    if (subscription) discussions.set(key, { sourceInstanceId, threadId, mode: subscription.mode, required: subscription.required })
    else if (data.related(event.id, ticketId)) discussions.set(key, { sourceInstanceId, threadId })
  }
  return [...discussions.values()]
}

function summary(view: Awaited<ReturnType<typeof eventProjection>>) {
  return { eventId: view.eventId, sourceInstanceId: view.sourceInstanceId, kind: view.kind, threadId: view.threadId,
    objectId: view.objectId, type: view.type, version: view.version, current: view.current, projection: view.projection,
    verified: view.verified, text: sourceCenterText(view.text, 160), reception: view.reception, processing: view.processing,
    targetCount: view.targets.length + (view.main ? 1 : 0), targetStates: view.targets.map(target => target.state),
    ...(view.main ? { mainState: view.main.state } : {}) }
}

function eventLink(view: Awaited<ReturnType<typeof eventProjection>>) {
  return { eventId: view.eventId, sourceInstanceId: view.sourceInstanceId, threadId: view.threadId, type: view.type,
    version: view.version, verified: view.verified, current: view.current, receivedAt: view.reception.receivedAt }
}

/** The Router and graph use this projection in their existing read transaction. */
export async function readSourceWorkIndex(tx: AsyncTx, ticketIds: string[], access: SourceCenterAccess) {
  type Discussion = Awaited<ReturnType<typeof discussionsFor>>[number]
  type Entry = { subscriptions: Discussion[]; sourceEvents: ReturnType<typeof eventLink>[]; sourceEventCount: number; sourceIncomplete: boolean }
  const index = new Map<string, Entry>()
  if (!ticketIds.length) return index
  const data = await collect(tx, access)
  for (const ticketId of new Set(ticketIds)) {
    if (!await data.workFor(ticketId)) continue
    const discussions = await discussionsFor(tx, ticketId, data)
    const views = data.views.filter(view => data.related(view.eventId, ticketId))
    index.set(ticketId, { subscriptions: discussions.filter(stream => stream.mode), sourceEvents: views.slice(0, 25).map(eventLink),
      sourceEventCount: views.length, sourceIncomplete: data.incomplete })
  }
  await data.recheck()
  return index
}

export async function readSourceCenter(request: SourceCenterRequest, options: SourceCenterOptions) {
  validate(request)
  return options.storage.transaction(request.instanceId, async tx => {
    const data = await collect(tx, options, request)
    const { sources, scope, visible, incomplete } = data
    const { ticketId } = request
    const views = ticketId ? data.views.filter(view => data.related(view.eventId, ticketId)) : data.views
    const discussions = ticketId ? await discussionsFor(tx, ticketId, data) : []
    const key = digest([scope, sources, request.sourceInstanceId ?? null, ticketId ?? null,
      views.map(view => [view.eventId, view.main?.mainId ?? null, view.targets.map(target => target.ticketId)])])
    let offset = 0
    if (request.after) {
      try {
        const cursor = JSON.parse(Buffer.from(request.after, 'base64url').toString())
        if (cursor.scope !== key || typeof cursor.eventId !== 'string') throw expired()
        offset = views.findIndex(view => view.eventId === cursor.eventId) + 1
        if (!offset) throw expired()
      } catch { throw expired() }
    }
    let selected
    if (request.eventId) {
      const view = views.find(view => view.eventId === request.eventId)
      const event = visible.get(request.eventId)
      if (!view || !event) throw unavailable()
      const versions = views.filter(other => sameSourceObject(event, visible.get(other.eventId)!)).map(other => ({
        eventId: other.eventId, type: other.type, version: other.version, current: other.current,
        verified: other.verified, receivedAt: other.reception.receivedAt }))
      selected = { ...view, versions, relatedVersion: !!ticketId && !view.targets.some(target => target.ticketId === ticketId) }
    }
    const page = views.slice(offset, offset + (request.limit ?? 25))
    const cursor = offset + page.length < views.length && page.length
      ? Buffer.from(JSON.stringify({ scope: key, eventId: page.at(-1)!.eventId })).toString('base64url') : undefined
    await data.recheck()
    return { instanceId: tx.instanceId, sourceInstanceId: request.sourceInstanceId ?? null, ticketId: ticketId ?? null,
      sources: sources.map(({ id, kind, name }) => ({ id, kind, name: sourceCenterText(name, 128) })),
      items: page.map(summary), total: views.length, incomplete, ...(cursor ? { cursor } : {}), discussions, ...(selected ? { selected } : {}) }
  })
}
