import { createHash } from 'node:crypto'
import type { ClientIdentity } from './client-access.js'
import { commandTransaction } from './commands.js'
import { activeConversations } from './conversation-organization.js'
import { Deliveries, type Delivery, type DeliveryView } from './deliveries.js'
import { DeliveryState } from './delivery-state.js'
import type { EffectReceipt } from './effects.js'
import type { Engine } from './engine.js'
import type { Assignment, ReadyReport } from './execution.js'
import { feishuQuestionCode } from './feishu-delivery.js'
import { readGitHubDeliveryReceipt } from './github-delivery.js'
import { imSource } from './im-main-relay.js'
import { mainPrefix, type MainBinding } from './main-conversation.js'
import { navigationScope, type MainConversationIndex } from './main-navigation.js'
import type { MainWorkDetailRequest } from './main-work-detail.js'
import { CoreError, identifier, type DesktopSource, type Work } from './model.js'
import { digest } from './operation-approval.js'
import { readOperationIn } from './operation-receipts.js'
import type { ConnectorAuthorizationRequest, ProductConnectors } from './product-connectors/index.js'
import type { CredentialResourceView, CredentialVault } from './resource-credentials.js'
import { SourceEvents } from './source-events.js'
import type { AsyncTx, Storage } from './storage.js'
import { boardTicket } from './work-board-facts.js'
import { mainResultReply, type MainWorkBrief, type MainWorkItem, type MainWorkSplit } from './work-delegation.js'

type Target = Required<MainWorkDetailRequest>
type Provider = 'github' | 'feishu'
export interface DeliveryReviewRequest extends Target { after?: string; limit?: number }
export interface DeliveryReviewCommand extends Target {
  commandId: string
  deliveryId: string
  sequence: number
  attemptKey: string
  expectedDirectionVersion: number
}
export interface DeliveryReviewOptions {
  engine: Pick<Engine, 'effects' | 'runtimeHealthTarget'>
  storage: Storage
  actorId: string
  client?: ClientIdentity | undefined
  sources: readonly (DesktopSource | undefined)[]
  authorizeSource?: (tx: AsyncTx, provider: Provider, sourceInstanceId: string) => Promise<{ authorizedAt: number } | undefined>
  feishuMaxTextChars?: number | undefined
  authorizeIm?: (tx: AsyncTx, threadId: string, eventId: string) => Promise<boolean>
}

const unavailable = () => new CoreError('NOT_FOUND', 'This delivery is unavailable for the selected work item.')
const changed = () => new CoreError('WORK_VERSION_CHANGED', 'Refresh the work item and check the current delivery attempt.')
const positive = (value: number) => Number.isSafeInteger(value) && value > 0
const validTime = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000
const checkedKey = (attemptKey: string) => `delivery-review-checked:${attemptKey}`

// Follow the Host's outbound credential selection in the receipt transaction. A selected
// resource owns the source even when its grant or vault record has since been withdrawn.
export async function deliverySourceGrant(tx: AsyncTx, sourceInstanceId: string,
  binding: ConnectorAuthorizationRequest | 'legacy-feishu', connectors: Pick<ProductConnectors, 'assertAuthorizationIn'> | undefined,
  vault: Pick<CredentialVault, 'assertReference'> | undefined) {
  const provider = binding === 'legacy-feishu' ? 'feishu' : binding.provider
  const selected = await tx.get<{ resourceId: string | null; updatedAt: number }>(`product-${provider}-credential`, sourceInstanceId)
  if (selected && !validTime(selected.updatedAt)) return
  const selectedAt = selected?.updatedAt ?? 0
  if (binding === 'legacy-feishu') return selected?.resourceId ? undefined : { authorizedAt: selectedAt }
  if (binding.purpose !== 'outbound') return
  if (selected && selected.resourceId !== null) {
    if (!vault || !selected.resourceId) return
    const resource = await tx.get<CredentialResourceView & { vaultReference?: string }>('resource-credential', selected.resourceId)
    if (resource?.id !== selected.resourceId || resource.instanceId !== tx.instanceId || resource.status !== 'active' || !resource.vaultReference) return
    const grant = resource.grants.find(({ scope, purposes }) => scope.role === 'router' && purposes.includes('outbound')
      && scope.sourceInstanceId === sourceInstanceId && scope.workItemId === undefined && scope.environmentId === undefined)
    if (!grant || !validTime(grant.grantedAt)) return
    await vault.assertReference(tx.instanceId, resource.vaultReference)
    return { authorizedAt: Math.max(selectedAt, grant.grantedAt) }
  }
  if (!connectors) return
  await connectors.assertAuthorizationIn(tx, binding)
  const state = await tx.get<{ connectors: Record<Provider, { grant: { authorizedAt: number } | null }> }>('product-connectors-state', 'main')
  const grant = state?.connectors[provider]?.grant
  if (grant && validTime(grant.authorizedAt)) return { authorizedAt: Math.max(selectedAt, grant.authorizedAt) }
}

async function resolveTarget(options: DeliveryReviewOptions, request: Target, write = false) {
  const { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId } = request
  const target = { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId }
  for (const [name, value] of Object.entries(target)) identifier(value, name)
  const { client } = options
  if (client) {
    const grant = client.grants.find(item => item.instanceId === instanceId)
    if (client.revokedAt !== undefined) throw new CoreError('CLIENT_REVOKED', 'This client credential was revoked.')
    if (!grant?.capabilities.includes('read') || write && !grant.capabilities.includes('command')) {
      throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'This client cannot review this delivery.')
    }
  }
  // The normal work detail initializes policy and can wake the outbox. Use the read-only binding check,
  // including the authorized directory for an adopted Session, then resolve the work in the receipt transaction.
  const binding = await options.engine.runtimeHealthTarget({ instanceId, conversationId }, client?.id)
  if (binding.mainId !== mainId || binding.conversationId !== conversationId) throw unavailable()
  return target
}

async function workIn(tx: AsyncTx, options: DeliveryReviewOptions, target: Target, version?: number, write = false) {
  const { actorId, client } = options
  const scope = await navigationScope(tx, actorId, client?.id, write)
  const { conversationId, mainId, workBriefId, workItemId, ticketId } = target
  const binding = await tx.get<MainBinding>('main-state', `${mainPrefix(conversationId)}main`)
  const index = await tx.get<MainConversationIndex>('main-conversation', conversationId)
  if (index?.conversationId !== conversationId || index.mainId !== mainId || !(await activeConversations(tx, scope, [index])).length) throw unavailable()
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (tx.instanceId !== target.instanceId || binding?.instanceId !== tx.instanceId || binding.mainId !== mainId
    || (binding.conversationId ?? 'main') !== conversationId || brief?.instanceId !== tx.instanceId
    || brief.id !== workBriefId || brief.mainId !== mainId || brief.workspace && brief.workspace.instanceId !== tx.instanceId
    || brief.authorization && (brief.authorization.actorId !== actorId
      || brief.authorization.sourceInstanceId !== 'product-desktop' || brief.authorization.kind !== 'authorized-main-actor')) throw unavailable()
  const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
  if (split) {
    const item = await tx.get<MainWorkItem>('work-item', workItemId)
    if (split.workBriefId !== workBriefId || !split.itemIds.includes(workItemId) || item?.id !== workItemId
      || item.workBriefId !== workBriefId || item.sourceEventId !== split.sourceEventId
      || brief.sourceEventId && brief.sourceEventId !== split.sourceEventId) throw unavailable()
  } else if (workItemId !== workBriefId) throw unavailable()
  const work = await boardTicket(tx, workBriefId, workItemId, ({ source }) => source.kind === 'desktop'
    && source.sourceInstanceId === 'product-desktop' && source.actorId === actorId)
  if (!work?.ticket || work.ticket.id !== ticketId || work.receipt?.status !== 'accepted'
    || work.trigger?.workspace && work.trigger.workspace.instanceId !== tx.instanceId) throw unavailable()
  const directionVersion = work.ticket.directionVersion ?? 1
  if (version !== undefined && version !== directionVersion) throw changed()
  const commands = (identity?: ClientIdentity) => identity?.grants.some(grant => grant.instanceId === tx.instanceId
    && grant.capabilities.includes('command')) === true
  const canCommand = !client || commands(client) && commands(await tx.get<ClientIdentity>('client', client.id))
  return { scope, ticket: work.ticket, directionVersion, canCommand }
}

async function reportFacts(tx: AsyncTx, ticket: Work['ticket']) {
  const report = await tx.get<ReadyReport>('report', ticket.id)
  const assignment = await tx.get<Assignment>('assignment', ticket.id)
  const intent = await tx.get<Work['intent']>('intent', ticket.id)
  const current = !ticket.constraint && report?.kind === 'ready' && report.ticketId === ticket.id
    && report.directionVersion === (ticket.directionVersion ?? 1) && assignment?.ticketId === ticket.id
    && report.assignmentId === assignment.id && !!assignment.sessionId && report.sessionId === assignment.sessionId
    && intent?.ticketId === ticket.id && intent.state === 'ready' && intent.reason === 'ready-report'
  if (!current || !report) return { workerReport: null, mainSummary: false }
  return { workerReport: { createdAt: report.createdAt }, mainSummary: !!await mainResultReply(tx, ticket.id, report.id, true) }
}

function threadSource(options: DeliveryReviewOptions, instanceId: string, sourceId: string, threadId: string) {
  const source = options.sources.find(item => item?.sourceInstanceId === sourceId)
  if (!source) return
  try {
    new SourceEvents(options.storage, instanceId, source).authorizeThread(threadId)
    return source
  } catch (error) {
    if (!(error instanceof CoreError && ['SOURCE_NOT_AUTHORIZED', 'SOURCE_SCOPE_DENIED'].includes(error.code))) throw error
  }
}

// Connector credentials and live chat pairings can be withdrawn independently of the read transaction.
function receiptAccess(tx: AsyncTx, options: DeliveryReviewOptions) {
  const grants = new Map<string, { provider: Provider; since: number | undefined }>()
  const chats = new Map<string, string>()
  async function authorizedSince(provider: Provider, id: string) {
    try {
      const grant = await options.authorizeSource?.(tx, provider, id)
      if (grant && validTime(grant.authorizedAt)) return grant.authorizedAt
    } catch (error) {
      if (!(error instanceof CoreError && ['GRANT_DENIED', 'RESOURCE_UNAVAILABLE', 'RESOURCE_STALE', 'CONNECTOR_VAULT_UNAVAILABLE',
        'SOURCE_NOT_AUTHORIZED', 'SOURCE_SCOPE_DENIED'].includes(error.code))) throw error
    }
  }
  return {
    async source(provider: Provider, id: string, createdAt: number) {
      if (!grants.has(id)) grants.set(id, { provider, since: await authorizedSince(provider, id) })
      const grant = grants.get(id)
      return grant?.provider === provider && grant.since !== undefined && validTime(createdAt) && createdAt >= grant.since
    },
    async chat(thread: string, event: string) {
      if (!await options.authorizeIm?.(tx, thread, event)) return false
      chats.set(event, thread)
      return true
    },
    async recheck() {
      for (const [id, { provider, since }] of grants) {
        if (since !== undefined && await authorizedSince(provider, id) !== since) throw changed()
      }
      for (const [event, thread] of chats) {
        if (!await options.authorizeIm?.(tx, thread, event)) throw changed()
      }
    },
  }
}

type Access = ReturnType<typeof receiptAccess>
async function platformIn(tx: AsyncTx, options: DeliveryReviewOptions, access: Access, delivery: Delivery) {
  const { sourceInstanceId, actorId, threadId, eventId } = delivery.destination
  if (delivery.instanceId !== tx.instanceId) return
  if (sourceInstanceId === 'product-desktop') return actorId === options.actorId ? 'local' : undefined
  if (!threadId) return
  if (sourceInstanceId === imSource) {
    const route = await tx.get<{ address: { chatType?: string; senderId: string } }>('im-main-address', eventId)
    const recipient = route?.address?.chatType === 'group' ? route.address.senderId : options.actorId
    if (actorId === recipient && await access.chat(threadId, eventId)) return 'im'
    return
  }
  const source = threadSource(options, tx.instanceId, sourceInstanceId, threadId)
  if (!source || source.kind !== 'github' && source.kind !== 'feishu') return
  // The receiving account and the person who requested the work have independent grants.
  const policy = await tx.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state', JSON.stringify(['policy-state', sourceInstanceId]))
  const allowed = policy?.configuration.allowedRequesterIds ?? source.intake?.allowedRequesterIds ?? source.allowedActorIds
  if (!allowed.includes(actorId) || !await access.source(source.kind, sourceInstanceId, delivery.createdAt)) return
  if (source.kind === 'github' && sourceInstanceId.startsWith('github:')) {
    const match = /^(?:issue|pr):([1-9]\d*)(?::(?:comment|review):[1-9]\d*)?$/u.exec(eventId)
    if (match && positive(Number(match[1])) && threadId === `${sourceInstanceId}#${match[1]}`) return 'github'
  }
  if (source.kind === 'feishu' && sourceInstanceId.startsWith('feishu:') && /^message:.+/u.test(eventId)) return 'feishu'
}

type Platform = NonNullable<Awaited<ReturnType<typeof platformIn>>>
type Receipt = { messageId: string; recordedAt: number }

// Match FeishuDeliveryChannel's wire text, including truncated replies and the answer code.
function feishuFingerprint(delivery: Delivery, maxTextChars = 4000) {
  const hint = delivery.purpose === 'attention' && delivery.basis.kind === 'waiting-attention'
    ? `\n\nReply with Q-${feishuQuestionCode(delivery.basis.attentionId)}: followed by your answer.` : ''
  const budget = maxTextChars - hint.length
  const suffix = '\n\n[Truncated for Feishu. The full text is in the Ticket.]'
  const text = delivery.text.length <= budget ? delivery.text : delivery.text.slice(0, Math.max(0, budget - suffix.length)) + suffix
  return createHash('sha256').update(JSON.stringify([delivery.destination, text + hint])).digest('hex')
}

async function platformReceipt(tx: AsyncTx, delivery: Delivery, platform: Platform, maxTextChars?: number): Promise<Receipt | undefined> {
  const key = JSON.stringify([delivery.effectId, delivery.effectGeneration])
  const { sourceInstanceId, threadId } = delivery.destination
  if (platform === 'github') {
    const receipt = await readGitHubDeliveryReceipt(tx, key, delivery)
    if (receipt?.sourceInstanceId === sourceInstanceId && receipt.threadId === threadId && typeof receipt.messageId === 'string'
      && /^[1-9]\d*$/u.test(receipt.messageId) && validTime(receipt.recordedAt) && receipt.recordedAt >= delivery.createdAt) {
      return { messageId: receipt.messageId, recordedAt: receipt.recordedAt }
    }
  }
  if (platform === 'feishu') {
    const receipt = await tx.get<Receipt & { sourceInstanceId: string; deliveryId: string; idempotencyKey: string; fingerprint: string }>('channel-cursor',
      JSON.stringify(['feishu-delivery-receipt', sourceInstanceId, delivery.id, key]))
    if (receipt?.sourceInstanceId === sourceInstanceId && receipt.deliveryId === delivery.id && receipt.idempotencyKey === key
      && typeof receipt.messageId === 'string' && receipt.messageId.trim() && validTime(receipt.recordedAt)
      && receipt.recordedAt >= delivery.createdAt && receipt.fingerprint === feishuFingerprint(delivery, maxTextChars)) {
      return { messageId: receipt.messageId, recordedAt: receipt.recordedAt }
    }
  }
}

async function originalOperation(tx: AsyncTx, delivery: Delivery) {
  const first = await readOperationIn(tx, delivery.id)
  if (first?.source !== 'github' || first.ticketId !== delivery.ticketId) return
  const operation = first.generation === delivery.effectGeneration ? first
    : await readOperationIn(tx, `github:${digest([delivery.id, delivery.effectId, delivery.effectGeneration])}`)
  if (operation?.source === 'github' && operation.ticketId === delivery.ticketId && operation.deliveryId === delivery.id
    && operation.effectId === delivery.effectId && operation.generation === delivery.effectGeneration
    && operation.targetId === delivery.destination.threadId) return operation
}

function attemptId(target: Target, delivery: Delivery) {
  const { id, sequence, purpose, destination, effectId, effectGeneration } = delivery
  return digest([target, id, sequence, purpose, destination, effectId, effectGeneration])
}

async function outcomeIn(tx: AsyncTx, options: DeliveryReviewOptions, delivery: Delivery, platform: Platform) {
  const receipt = await platformReceipt(tx, delivery, platform, options.feishuMaxTextChars)
  const operation = platform === 'github' ? await originalOperation(tx, delivery) : undefined
  const effect = await tx.get<EffectReceipt>('effect-receipt', JSON.stringify([delivery.effectId, delivery.effectGeneration]))
  const matches = effect?.id === delivery.effectId && effect.generation === delivery.effectGeneration
  // A durable platform acknowledgement may arrive after the outbox lease timed out.
  // Missing or mismatched queue evidence must never imply a fresh pending send.
  let state: DeliveryView['state'] = 'unknown'
  if (receipt) state = 'sent'
  else if (matches) {
    if (effect.state === 'done') state = 'sent'
    else if (effect.state === 'superseded' || effect.state === 'failed' && !effect.transient) state = 'dropped'
    else if (effect.delivery === 'pending' && effect.state !== 'unknown' && (!operation || operation.state === 'not-applied')) state = 'pending'
  }
  const inspectable = state === 'unknown' && platform === 'github' && (matches ? effect.state === 'unknown' : !effect && operation?.state === 'unknown')
  return { state, receipt, inspectable, attempts: operation?.attempts ?? (matches ? effect.attempts : undefined) ?? 0,
    lastVerifiedAt: operation?.lastVerifiedAt }
}

async function projectAttempt(tx: AsyncTx, options: DeliveryReviewOptions, access: Access, target: Target, delivery: DeliveryView, canCommand: boolean) {
  const platform = await platformIn(tx, options, access, delivery)
  if (!platform) return
  const attemptKey = attemptId(target, delivery)
  const outcome = await outcomeIn(tx, options, delivery, platform)
  const checkedAt = await tx.get<number>('work-command', checkedKey(attemptKey))
  const current = outcome.inspectable && await tx.get<Delivery>('delivery', delivery.id)
  const inspectable = !!current && current.ticketId === target.ticketId && current.instanceId === tx.instanceId
    && attemptId(target, current) === attemptKey
  const { actorId, threadId, eventId } = delivery.destination
  return { attemptKey, deliveryId: delivery.id, sequence: delivery.sequence, platform, actorId, eventId,
    ...(threadId ? { threadId } : {}), purpose: delivery.purpose, state: outcome.state, createdAt: delivery.createdAt,
    attempts: outcome.attempts, inspectable, canCheck: canCommand && inspectable,
    ...(delivery.directionVersion ? { directionVersion: delivery.directionVersion } : {}),
    ...(outcome.receipt ? { receipt: outcome.receipt } : {}), checkedAt: checkedAt ?? outcome.lastVerifiedAt ?? null }
}

async function conditionsIn(tx: AsyncTx, options: DeliveryReviewOptions, access: Access, ticketId: string) {
  const local = new SourceEvents(options.storage, tx.instanceId, { sourceInstanceId: 'product-desktop',
    actorId: options.actorId, allowedActorIds: [options.actorId] })
  const state = new DeliveryState(options.storage, tx.instanceId, local)
  const conditions = []
  for (const condition of await state.list(tx, ticketId)) {
    const { id, sourceInstanceId, repo, number, updatedAt } = condition
    if (condition.kind !== 'pr' || condition.instanceId !== tx.instanceId || condition.ticketId !== ticketId
      || sourceInstanceId !== `github:${repo}` || !positive(number)
      || threadSource(options, tx.instanceId, sourceInstanceId, `${sourceInstanceId}#${number}`)?.kind !== 'github'
      || !await access.source('github', sourceInstanceId, condition.createdAt)) continue
    conditions.push({ conditionKey: digest(id), repo, number, state: condition.state, updatedAt })
  }
  return conditions
}

export async function readDeliveryReview(options: DeliveryReviewOptions, request: DeliveryReviewRequest) {
  const { limit = 20, after } = request
  if (!positive(limit) || limit > 100) throw new CoreError('INVALID_INPUT', 'Read 1 to 100 delivery records at a time.')
  if (after !== undefined) identifier(after, 'after')
  const target = await resolveTarget(options, request)
  return options.storage.transaction(target.instanceId, async tx => {
    const { scope, ticket, directionVersion, canCommand } = await workIn(tx, options, target)
    const access = receiptAccess(tx, options)
    const facts = await reportFacts(tx, ticket)
    const history = await new Deliveries(options.storage, tx.instanceId, options.engine.effects).list(tx, ticket.id)
    // A redirect before dispatch supersedes the old audience under the very same effect receipt.
    const latest = new Map(history.map(item => [JSON.stringify([item.effectId, item.effectGeneration]), item]))
    const items = []
    for (const delivery of [...latest.values()].sort((a, b) => b.sequence - a.sequence)) {
      const item = await projectAttempt(tx, options, access, target, delivery, canCommand)
      if (item) items.push(item)
    }
    const conditions = await conditionsIn(tx, options, access, ticket.id)
    await access.recheck()
    if (await navigationScope(tx, options.actorId, options.client?.id) !== scope) throw changed()
    const revision = digest([target, scope, directionVersion, facts, items, conditions])
    const offset = after === undefined ? 0 : Number(after.split('.')[1])
    const size = items.length + conditions.length
    if (after !== undefined && (!positive(offset) || offset >= size || after !== `${revision}.${offset}`)) throw changed()
    const end = offset + limit
    return { ...target, directionVersion, ...facts, revision, items: items.slice(offset, end),
      conditions: conditions.slice(Math.max(0, offset - items.length), Math.max(0, end - items.length)),
      ...(end < size ? { cursor: `${revision}.${end}` } : {}) }
  })
}

type Check = { fingerprint: string; checkedAt?: number }
const inspections = new WeakMap<Engine['effects'], Map<string, Promise<number>>>()

// Share only the marker lookup. Each caller still verifies its own grants, command and attempt on both sides.
function inspectOnce(effects: Engine['effects'], attemptKey: string, delivery: Delivery) {
  const active = inspections.get(effects) ?? new Map<string, Promise<number>>()
  const pending = active.get(attemptKey)
  if (pending) return pending
  const requestedAt = Date.now()
  const inspection = effects.reconcile(delivery.effectId, delivery.effectGeneration, { inspectOnly: true })
    .then(() => requestedAt).finally(() => active.delete(attemptKey))
  active.set(attemptKey, inspection)
  inspections.set(effects, active)
  return inspection
}

export async function checkDeliveryReceipt(options: DeliveryReviewOptions, command: DeliveryReviewCommand) {
  const { deliveryId, sequence, attemptKey, commandId, expectedDirectionVersion } = command
  identifier(commandId, 'commandId'); identifier(deliveryId, 'deliveryId'); identifier(attemptKey, 'attemptKey')
  if (!positive(sequence) || !positive(expectedDirectionVersion)) throw new CoreError('INVALID_INPUT', 'Identify the delivery attempt and direction.')
  const target = await resolveTarget(options, command, true)
  const key = `delivery-review:${digest([options.actorId, options.client?.id ?? null, commandId])}`
  const fingerprint = digest([target, deliveryId, sequence, attemptKey, expectedDirectionVersion])
  const original = async (tx: AsyncTx) => {
    const { scope } = await workIn(tx, options, target, expectedDirectionVersion, true)
    const access = receiptAccess(tx, options)
    const delivery = await tx.get<Delivery>('delivery', deliveryId)
    if (!delivery || delivery.id !== deliveryId || delivery.ticketId !== target.ticketId || delivery.sequence !== sequence
      || attemptId(target, delivery) !== attemptKey || await platformIn(tx, options, access, delivery) !== 'github') throw unavailable()
    const outcome = await outcomeIn(tx, options, delivery, 'github')
    await access.recheck()
    if (await navigationScope(tx, options.actorId, options.client?.id, true) !== scope) throw changed()
    const prior = await tx.get<Check>('work-command', key)
    if (prior && prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This check belongs to another delivery attempt.')
    return { prior, delivery, outcome }
  }
  const prepared = await commandTransaction(options.storage, target.instanceId, async tx => {
    const { prior, delivery, outcome } = await original(tx)
    if (prior?.checkedAt || outcome.state === 'sent') return { state: outcome.state, attemptKey, checkedAt: prior?.checkedAt ?? null }
    if (!outcome.inspectable) throw changed()
    if (!prior) await tx.insert('work-command', key, { fingerprint })
    return { delivery }
  })
  if (!prepared.delivery) return prepared
  const requestedAt = await inspectOnce(options.engine.effects, attemptKey, prepared.delivery)
  await resolveTarget(options, target, true)
  return commandTransaction(options.storage, target.instanceId, async tx => {
    const { prior, outcome } = await original(tx)
    if (!prior || outcome.state !== 'sent' && outcome.state !== 'unknown') throw changed()
    const checkedAt = prior.checkedAt ?? requestedAt
    if (!prior.checkedAt) {
      await tx.replace('work-command', key, { fingerprint, checkedAt })
      const last = await tx.get<number>('work-command', checkedKey(attemptKey))
      if (last === undefined) await tx.insert('work-command', checkedKey(attemptKey), checkedAt)
      else if (checkedAt > last) await tx.replace('work-command', checkedKey(attemptKey), checkedAt)
    }
    return { state: outcome.state, attemptKey, checkedAt }
  })
}
