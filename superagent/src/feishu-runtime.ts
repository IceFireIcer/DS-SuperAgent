import { createHash, randomUUID } from 'node:crypto'
import { CoreError, identifier } from './model.js'
import type { DesktopSource, IntakePolicy } from './model.js'
import type { Storage } from './storage.js'
import type { Engine } from './engine.js'
import { FeishuSource } from './channels.js'
import type { FeishuSourceConfig } from './channels.js'
import { FeishuPoller } from './pollers.js'
import type { ChannelHealth } from './pollers.js'
import { FeishuOpenApi } from './feishu-api.js'
import type { FeishuApiOptions, FeishuNativeEvent } from './feishu-api.js'
import type { ProductAttachments } from './product-attachments.js'
import { FeishuDeliveryChannel } from './feishu-delivery.js'
import type { FeishuSourceReply } from './feishu-delivery.js'
import type { DeliveryResult, DeliveryView } from './deliveries.js'
import { FeishuMemberSync } from './feishu-sync.js'
import type { MembershipSnapshot } from './membership.js'
import { recordSourceEcho, type ProactiveIncident, type SourceReceipt } from './source-events.js'

export interface FeishuRuntimeOptions {
  pairedChat?: (event: FeishuNativeEvent) => boolean
  storage: Storage
  instanceId: string
  tenantKey: string
  chatIds: string[]
  actorId: string
  selfActorIds: string[]
  allowedActorIds: string[]
  intake?: IntakePolicy
  mainIntake?: boolean
  api: FeishuApiOptions
  /** Supplied by the trusted product Host; never selected by a native message or model. */
  attachmentIntake?: { upload: ProductAttachments['upload']; environmentId: () => Promise<string> }
  /** The Host must verify the exact bot message revision and its audience against independent check evidence. */
  resolveIncident?: (origin: Readonly<{ sourceInstanceId: string; tenantKey: string; chatId: string; threadId: string;
    senderId: string; messageId: string; updateTime: string }>, signal: AbortSignal) =>
    ProactiveIncident | undefined | Promise<ProactiveIncident | undefined>
  intervalMs?: number
  pollTimeoutMs?: number
  maxBackoffMs?: number
  setupTimeoutMs?: number
  maxTextChars?: number
}

/** Source-scoped composition; the Host retains ownership of Engine and Storage. */
export class FeishuRuntime {
  readonly sourceBinding: DesktopSource
  readonly channel: FeishuDeliveryChannel
  private readonly binding: DesktopSource
  private readonly api: FeishuOpenApi
  private readonly options: FeishuRuntimeOptions
  private readonly config: FeishuSourceConfig
  private readonly setupTimeoutMs: number
  private engine: Engine | undefined
  private poller: FeishuPoller | undefined
  private members: FeishuMemberSync | undefined
  private controller: AbortController | undefined
  private starting: Promise<void> | undefined
  private stopping: Promise<void> | undefined
  private readonly operations = new Set<Promise<unknown>>()
  private readonly deliveries = new Set<Promise<unknown>>()
  private state: 'idle' | 'setup' | 'running' | 'failed' | 'stopped' = 'idle'
  private lastError: string | undefined

  constructor(options: FeishuRuntimeOptions) {
    identifier(options.instanceId, 'instanceId'); identifier(options.actorId, 'actorId')
    if (!/^[\w-]{1,256}$/u.test(options.tenantKey) || !Array.isArray(options.chatIds) || options.chatIds.length < 1 || options.chatIds.length > 20
      || options.chatIds.some(id => !/^[\w-]{1,256}$/u.test(id)) || new Set(options.chatIds).size !== options.chatIds.length) {
      throw new CoreError('INVALID_CONFIG', 'A Feishu runtime needs a tenant and 1–20 distinct native chat IDs.')
    }
    if (!/^[\w-]{1,256}$/u.test(options.api.appId)) throw new CoreError('INVALID_CONFIG', 'A Feishu app needs a native app ID.')
    if (!Array.isArray(options.allowedActorIds) || !options.allowedActorIds.includes(options.actorId)
      || !Array.isArray(options.selfActorIds) || !options.selfActorIds.length) throw new CoreError('INVALID_CONFIG', 'Configure the Feishu receiving actor and native bot identities explicitly.')
    for (const id of [...options.allowedActorIds, ...options.selfActorIds]) identifier(id, 'nativeActorId')
    const { api, intake, storage, attachmentIntake, pairedChat, resolveIncident, ...configuration } = options
    if (resolveIncident !== undefined && typeof resolveIncident !== 'function') throw new CoreError('INVALID_CONFIG', 'Use a trusted Feishu incident resolver.')
    this.options = { ...structuredClone(configuration), storage, api: { ...api }, ...(intake ? { intake: { ...intake } } : {}),
      ...(attachmentIntake ? { attachmentIntake } : {}), ...(resolveIncident ? { resolveIncident } : {}),
      ...(pairedChat ? { pairedChat } : {}) }
    this.setupTimeoutMs = options.setupTimeoutMs ?? 60000
    if (!Number.isInteger(this.setupTimeoutMs) || this.setupTimeoutMs < 1000 || this.setupTimeoutMs > 300000) throw new CoreError('INVALID_CONFIG', 'Feishu setup is bounded at 1–300 seconds.')
    this.config = { tenantKey: options.tenantKey, chatIds: [...options.chatIds], selfActorIds: [...new Set([...options.selfActorIds, api.appId])],
      mainIntake: options.mainIntake === true }
    const threads = options.chatIds.map(id => `feishu:${options.tenantKey}:${id}`)
    const clonedIntake = cloneIntake(intake)
    this.sourceBinding = { kind: 'feishu', sourceInstanceId: `feishu:${options.tenantKey}:${[...options.chatIds].sort().join(',')}:app:${api.appId}`,
      actorId: options.actorId, allowedActorIds: [...options.allowedActorIds], versionOrder: 'sequence',
      allowedThreadIds: threads, allowedThreadPrefixes: threads.map(id => `${id}:message:`),
      ...(clonedIntake ? { intake: clonedIntake } : {}) }
    const { intake: _intake, ...sourceConfiguration } = this.sourceBinding
    this.binding = { ...structuredClone(sourceConfiguration), ...(clonedIntake ? { intake: cloneIntake(clonedIntake)! } : {}) }
    this.api = new FeishuOpenApi({ ...api, acknowledgePages: true })
    this.channel = new FeishuDeliveryChannel({ replyMessage: request => {
      if (this.state !== 'running' || !this.controller) throw new CoreError('SOURCE_STOPPED', 'The Feishu source is stopped.')
      return this.trackDelivery(this.api.replyMessage({ ...request, signal: AbortSignal.any([request.signal, this.controller.signal]) }))
    } }, {
      sourceInstanceId: this.sourceBinding.sourceInstanceId, ...(options.maxTextChars === undefined ? {} : { maxTextChars: options.maxTextChars }),
      authorize: (delivery, signal) => this.authorizeDelivery(delivery, signal),
      authorizeSourceReply: (reply, signal) => this.authorizeSourceReply(reply, signal),
      findReceipt: (deliveryId, idempotencyKey) => this.trackDelivery(this.options.storage.transaction(this.options.instanceId,
        tx => tx.get<{ messageId: string; fingerprint: string }>('channel-cursor', this.receiptKey(deliveryId, idempotencyKey)))),
      recordReceipt: receipt => this.trackDelivery(this.options.storage.transaction(this.options.instanceId, async tx => {
        const key = this.receiptKey(receipt.deliveryId, receipt.idempotencyKey)
        const prior = await tx.get<{ messageId: string; fingerprint: string }>('channel-cursor', key)
        if (prior && (prior.messageId !== receipt.messageId || prior.fingerprint !== receipt.fingerprint)) throw new CoreError('IDENTITY_CONFLICT', 'The Feishu platform receipt changed for the same delivery attempt.')
        // A separate native delivery checkpoint never replaces the inbound source cursor.
        if (!prior) await tx.insert('channel-cursor', key, { ...receipt, cursor: receipt.messageId, updatedAt: receipt.recordedAt })
      })),
    })
  }

  /** Pass sourceBinding and channel to this Engine's constructor before binding it here. */
  bind(engine: Engine): void {
    if (this.engine || this.state !== 'idle') throw new CoreError('RUNTIME_ACTIVE', 'The Feishu runtime has already been bound.')
    this.engine = engine
    const source = new FeishuRuntimeSource(this.options.storage, this.options.instanceId, engine, this.config,
      this.binding.sourceInstanceId, this.binding.actorId, !!this.binding.intake,
      this.api, () => this.controller?.signal ?? AbortSignal.abort(), this.options.attachmentIntake, this.options.resolveIncident, this.options.pairedChat)
    this.members = new FeishuMemberSync(this.api, engine, this.config.chatIds)
    this.poller = new FeishuPoller(source, {
      setup: async () => {},
      // A shared high-water mark cannot safely skip a slower chat or newly discovered thread.
      // Bounded pages cycle through native history; durable event receipts deduplicate each cycle.
      listEvents: request => this.api.listEvents({ tenantKey: request.tenantKey, chatIds: request.chatIds, signal: request.signal }),
    }, this.config.tenantKey, this.config.chatIds, {
      ...(this.options.intervalMs === undefined ? {} : { intervalMs: this.options.intervalMs }),
      ...(this.options.pollTimeoutMs === undefined ? {} : { pollTimeoutMs: this.options.pollTimeoutMs }),
      ...(this.options.maxBackoffMs === undefined ? {} : { maxBackoffMs: this.options.maxBackoffMs }),
    })
    source.afterPage = failed => {
      if (failed) throw new CoreError('SOURCE_FAILED', 'A Feishu page has an uncommitted item; retry the same page.')
      this.api.acknowledgePage()
    }
  }

  start(): Promise<void> {
    if (!this.poller || !this.members) throw new CoreError('INVALID_CONFIG', 'Bind the Feishu runtime to its configured Engine before starting.')
    if (this.starting || this.stopping || this.controller) throw new CoreError('RUNTIME_ACTIVE', 'The Feishu runtime is already active.')
    const controller = new AbortController()
    this.controller = controller
    this.state = 'setup'; this.lastError = undefined
    const operation = this.setup(controller)
    this.starting = operation
    return operation.finally(() => { this.starting = undefined })
  }

  private async setup(controller: AbortController): Promise<void> {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.setupTimeoutMs)])
    try {
      await this.api.setup({ tenantKey: this.config.tenantKey, chatIds: this.config.chatIds, signal })
      await this.members!.sync({ commandId: `feishu-members:${randomUUID()}`, origin: 'startup', signal })
      signal.throwIfAborted()
      this.state = 'running'
      await this.poller!.start()
      signal.throwIfAborted()
    } catch (error) {
      controller.abort()
      await this.poller!.stop()
      this.api.clear()
      this.controller = undefined
      this.state = this.stopping ? 'stopped' : 'failed'
      this.lastError = error instanceof CoreError ? error.code : 'FEISHU_SETUP_FAILED'
      throw new CoreError(this.lastError, 'Feishu setup did not complete; reception remains disabled.')
    }
  }

  /** Trusted Host/admin entry; source text and membership data cannot invoke it. */
  syncMembers(commandId: string): Promise<MembershipSnapshot> {
    identifier(commandId, 'commandId')
    if (this.state !== 'running' || !this.controller || !this.members) throw new CoreError('SOURCE_STOPPED', 'Start the Feishu runtime before syncing members.')
    return this.track(this.members.sync({ commandId, origin: 'manual', signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(this.setupTimeoutMs)]) }))
  }

  /** Explicit answer path for ambiguous conversations; Engine checks current event, actor and Thread. */
  answerAttention(command: { commandId: string; attentionId: string; sourceEventId: string; text: string }) {
    if (this.state !== 'running' || !this.engine) throw new CoreError('SOURCE_STOPPED', 'The Feishu runtime is not accepting answers.')
    return this.track(this.engine.answerAttention(command))
  }

  health(): ChannelHealth {
    const health = this.poller?.health() ?? { state: 'idle' as const, passes: 0 }
    return { ...health, ...(this.state === 'running' ? {} : { state: this.state === 'setup' ? 'setup' : this.state }),
      ...(this.lastError ? { lastError: this.lastError } : {}) }
  }

  getDeliveryReceipt(deliveryId: string, idempotencyKey: string) {
    identifier(deliveryId, 'deliveryId'); identifier(idempotencyKey, 'idempotencyKey')
    return this.options.storage.transaction(this.options.instanceId, tx => tx.get<{ deliveryId: string; idempotencyKey: string; messageId: string; sourceInstanceId: string; recordedAt: number }>(
      'channel-cursor', this.receiptKey(deliveryId, idempotencyKey)))
  }

  getUnverifiedMessage(chatId: string, messageId: string) {
    if (!this.config.chatIds.includes(chatId)) throw new CoreError('SOURCE_SCOPE_DENIED', 'This chat is outside the Feishu runtime scope.')
    identifier(messageId, 'messageId')
    return this.options.storage.transaction(this.options.instanceId, tx => tx.get<{ state: 'unknown'; event: FeishuNativeEvent; sourceReceipt?: SourceReceipt; cursor: string; updatedAt: number }>(
      'channel-cursor', JSON.stringify(['feishu-unverified-version', this.binding.sourceInstanceId, chatId, messageId])))
  }

  private receiptKey(deliveryId: string, idempotencyKey: string) {
    return JSON.stringify(['feishu-delivery-receipt', this.binding.sourceInstanceId, deliveryId, idempotencyKey])
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.state = 'stopped'
    this.controller?.abort()
    const operation = (async () => {
      await this.starting?.catch(() => {})
      await this.poller?.stop()
      while (this.operations.size || this.deliveries.size) await Promise.allSettled([...this.operations, ...this.deliveries])
      this.api.clear()
      this.controller = undefined
      this.state = 'stopped'
    })()
    this.stopping = operation
    return operation.finally(() => { this.stopping = undefined })
  }

  private async authorizeDelivery(delivery: DeliveryView, signal: AbortSignal): Promise<DeliveryResult | undefined> {
    return this.authorizeFeishuRecipient(delivery.destination, signal)
  }

  private async authorizeSourceReply(reply: FeishuSourceReply, signal: AbortSignal): Promise<DeliveryResult | undefined> {
    return this.authorizeFeishuRecipient(reply.destination, signal)
  }

  private async authorizeFeishuRecipient(destination: { sourceInstanceId: string; actorId: string; eventId: string; threadId?: string },
    signal: AbortSignal): Promise<DeliveryResult | undefined> {
    if (this.state !== 'running' || !this.controller) return { type: 'transient', reason: 'FEISHU_SOURCE_DISABLED' }
    if (destination.sourceInstanceId !== this.sourceBinding.sourceInstanceId) return { type: 'permanent', reason: 'DESTINATION_MISMATCH' }
    if (!this.options.allowedActorIds.includes(destination.actorId)
      && !this.binding.intake?.allowedRequesterIds.includes(destination.actorId)) return { type: 'permanent', reason: 'DESTINATION_ACTOR_DENIED' }
    const threadId = destination.threadId
    const prefix = this.config.chatIds.find(id => threadId === `feishu:${this.config.tenantKey}:${id}` || threadId?.startsWith(`feishu:${this.config.tenantKey}:${id}:message:`))
    if (!prefix) return { type: 'permanent', reason: 'DESTINATION_THREAD_DENIED' }
    if (!destination.eventId.startsWith('message:')) return { type: 'permanent', reason: 'DESTINATION_UNSUPPORTED' }
    const scope = await this.trackDelivery(this.api.messageChat(destination.eventId.slice('message:'.length), AbortSignal.any([signal, this.controller.signal]), 'outbound'))
    if (scope !== prefix) return { type: 'permanent', reason: 'DESTINATION_CHAT_DENIED' }
    if (this.state !== 'running') return { type: 'transient', reason: 'FEISHU_SOURCE_DISABLED' }
    return undefined
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    this.operations.add(operation)
    return operation.finally(() => { this.operations.delete(operation) })
  }

  private trackDelivery<T>(operation: Promise<T>): Promise<T> {
    this.deliveries.add(operation)
    return operation.finally(() => { this.deliveries.delete(operation) })
  }
}

function cloneIntake(intake: IntakePolicy | undefined): IntakePolicy | undefined {
  if (!intake) return undefined
  const { assess, ...configuration } = intake
  return { ...structuredClone(configuration), ...(assess ? { assess } : {}) }
}

class FeishuRuntimeSource extends FeishuSource {
  override readonly sourceInstanceId: string
  afterPage: (failed: number) => void = () => {}
  constructor(private readonly runtimeStorage: Storage, private readonly runtimeInstanceId: string, private readonly runtimeEngine: Engine,
    private readonly scope: FeishuSourceConfig, sourceInstanceId: string, private readonly receiverActorId: string,
    private readonly intakeConfigured: boolean, private readonly api: FeishuOpenApi,
    private readonly runtimeSignal: () => AbortSignal, private readonly attachmentIntake?: FeishuRuntimeOptions['attachmentIntake'],
    private readonly resolveIncident?: FeishuRuntimeOptions['resolveIncident'],
    private readonly pairedChat?: FeishuRuntimeOptions['pairedChat']) {
    super(runtimeStorage, runtimeInstanceId, runtimeEngine, scope)
    this.sourceInstanceId = sourceInstanceId
  }

  override async receive(event: FeishuNativeEvent): Promise<SourceReceipt> {
    if (event.tenantKey !== this.scope.tenantKey || !this.scope.chatIds.includes(event.chatId)) throw new CoreError('SOURCE_SCOPE_DENIED', 'The Feishu event is outside the runtime scope.')
    if (event.attachmentIds !== undefined || event.environmentId !== undefined) {
      throw new CoreError('SOURCE_SCOPE_DENIED', 'Native events cannot supply admitted attachment IDs or an Environment.')
    }
    const root = event.rootId ?? event.messageId
    const threadId = `feishu:${event.tenantKey}:${event.chatId}${event.chatType === 'p2p' ? '' : `:message:${root}`}`
    const addressing = event.chatType === 'p2p' ? 'direct' : event.mentionIds?.some(id => this.scope.selfActorIds?.includes(id)) ? 'mention' : 'ambient'
    const commandId = `feishu:${event.eventId}`
    const objectId = `message:${event.messageId}`
    const type = event.deleted ? 'deleted' : event.edited ? 'edited' : 'created'
    let receipt: SourceReceipt
    if (this.scope.selfActorIds?.includes(event.senderId)) {
      receipt = await recordSourceEcho(this.runtimeStorage, this.runtimeInstanceId, commandId, {
        source: { kind: 'feishu', sourceInstanceId: this.sourceInstanceId, actorId: this.receiverActorId }, threadId, objectId, type,
        version: event.updateTime ? { order: 'sequence', value: event.updateTime } : { order: 'opaque', value: event.eventId },
        authorId: event.senderId, authorKind: event.senderKind ?? 'bot', addressing,
      })
    } else if (type === 'created' && addressing !== 'ambient' && (event.senderKind ?? 'human') === 'human' && this.pairedChat?.(event)) {
      // The chat binding owns its Main and workspace even if source polling wins the race.
      receipt = { status: 'filtered', reason: 'PAIRED_CHAT' }
    } else if (event.updateTime === undefined && !event.deleted) {
      // The guarded source transaction must revoke the old projection before any cursor advances.
      // Recording only a quarantine checkpoint would leave its old text usable as authorization.
      const recorded = await this.runtimeEngine.receiveUnverifiedSource({ commandId: `feishu:unverified:${event.eventId}`,
        threadId, objectId, type,
        version: `unverified:${event.eventId}`, text: event.text ?? '', authorId: event.senderId,
        authorKind: event.senderKind ?? 'human', addressing })
      const projection = await this.runtimeEngine.getSourceObject({ threadId, objectId })
      if (projection?.state !== 'unknown' && projection?.state !== 'deleted') {
        throw new CoreError('SOURCE_UNVERIFIED_NOT_APPLIED', 'The unverified Feishu observation did not invalidate its source projection.')
      }
      const key = JSON.stringify(['feishu-unverified-version', this.sourceInstanceId, event.chatId, event.messageId])
      await this.runtimeStorage.transaction(this.runtimeInstanceId, async tx => {
        const { resource: _resource, resourceMissing: _missing, incident: _incident, ...boundedEvent } = event
        const record = { state: 'unknown', event: boundedEvent, sourceReceipt: recorded, cursor: event.cursor, updatedAt: Date.now() }
        if (!await tx.replace('channel-cursor', key, record)) await tx.insert('channel-cursor', key, record)
      })
      receipt = { ...recorded, status: 'filtered', reason: 'SOURCE_VERSION_UNVERIFIED' }
    } else {
      const prior = await this.runtimeEngine.getSourceReceipt(commandId)
      if (prior) receipt = { status: 'filtered', reason: 'SOURCE_REPLAY' }
      else {
        let attachmentIds: string[] | undefined
        let environmentId: string | undefined
        if (event.resourceMissing || event.resource) {
          if (!event.resource || !this.attachmentIntake) throw new CoreError('ATTACHMENT_UNAVAILABLE', 'This native resource cannot be admitted.')
          const policy = this.intakeConfigured ? (await this.runtimeEngine.getIntakePolicy()).policy : undefined
          if (event.senderKind !== 'human' || !this.scope.mainIntake || !policy?.allowedRequesterIds.includes(event.senderId)
            || policy.selfActorIds?.includes(event.senderId) || addressing === 'ambient') {
            throw new CoreError('ACTOR_NOT_ALLOWED', 'This native resource is not an addressed human request.')
          }
          if (!event.updateTime) throw new CoreError('SOURCE_VERSION_UNVERIFIED', 'The native resource has no verified message version.')
          const signal = AbortSignal.any([this.runtimeSignal(), AbortSignal.timeout(30_000)])
          const bytes = await this.api.downloadResource({ messageId: event.messageId, chatId: event.chatId,
            senderId: event.senderId, updateTime: event.updateTime, resource: event.resource, signal })
          signal.throwIfAborted()
          environmentId = await this.attachmentIntake.environmentId()
          signal.throwIfAborted()
          const image = event.resource.kind === 'image' ? imageType(bytes) : undefined
          if (event.resource.kind === 'image' && !image) throw new CoreError('ATTACHMENT_UNAVAILABLE', 'The native image format is unavailable.')
          const identity = createHash('sha256').update(JSON.stringify([this.sourceInstanceId, event.messageId, event.updateTime,
            event.resource.kind, event.resource.key])).digest('hex')
          const uploaded = await this.attachmentIntake.upload({ instanceId: this.runtimeInstanceId, actorId: this.receiverActorId,
            commandId: `feishu-resource:${identity}`, environmentId, kind: event.resource.kind,
            name: event.resource.kind === 'image' ? `native-${identity.slice(0, 16)}.${image!.extension}` : event.resource.name!,
            ...(image ? { mediaType: image.mediaType } : {}), data: bytes.toString('base64') })
          signal.throwIfAborted()
          attachmentIds = [uploaded.id]
        }
        let incident: ProactiveIncident | undefined
        if (this.resolveIncident && event.senderKind === 'bot' && !event.deleted && event.updateTime) {
          const signal = AbortSignal.any([this.runtimeSignal(), AbortSignal.timeout(30_000)])
          signal.throwIfAborted()
          incident = await this.resolveIncident({ sourceInstanceId: this.sourceInstanceId, tenantKey: event.tenantKey,
            chatId: event.chatId, threadId, senderId: event.senderId, messageId: event.messageId, updateTime: event.updateTime }, signal)
          signal.throwIfAborted()
        }
        const input = { commandId, threadId, objectId, type, version: event.updateTime ?? '0',
          ...(incident ? { incident } : {}),
          ...(event.deleted ? { deletionEvidence: event.deletionEvidence ?? `Feishu recalled message ${event.messageId}.` } : { text: event.text ?? '' }),
          ...(attachmentIds && environmentId ? { attachmentIds, environmentId } : {}),
          authorId: event.senderId, authorKind: event.senderKind ?? 'human',
          addressing } as const
        receipt = this.scope.mainIntake && input.authorKind === 'human' && !event.deleted
          ? await this.runtimeEngine.receiveSourceForMain(input) : await this.runtimeEngine.receiveSource(input)
      }
    }
    const key = JSON.stringify(['channel-cursor', this.sourceInstanceId])
    await this.runtimeStorage.transaction(this.runtimeInstanceId, async tx => {
      const current = await tx.get<{ cursor: string }>('channel-cursor', key)
      if (current && current.cursor.localeCompare(event.cursor) >= 0) return
      const next = { cursor: event.cursor, updatedAt: Date.now() }
      if (!await tx.replace('channel-cursor', key, next)) await tx.insert('channel-cursor', key, next)
    })
    return receipt
  }

  override async poll(events: FeishuNativeEvent[]) {
    const result = await super.poll(events)
    this.afterPage(result.failed)
    return result
  }
}

export function imageType(bytes: Buffer): { mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; extension: string } | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mediaType: 'image/png', extension: 'png' }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mediaType: 'image/jpeg', extension: 'jpg' }
  if (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a') return { mediaType: 'image/gif', extension: 'gif' }
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return { mediaType: 'image/webp', extension: 'webp' }
  return undefined
}
