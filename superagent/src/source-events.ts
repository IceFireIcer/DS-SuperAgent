import { createHash } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { resolveProductAttachments, sourceAttachmentView, type SourceAttachment, type ProductAttachmentView } from './product-attachments.js'
import { CoreError, identifier, type DesktopSource, type IntakeAddressing, type IntakeActorKind, type Source } from './model.js'
import { ignoredSourceIntake, type IntakeFact, type SourceIntake } from './source-intake.js'
import { recordSourceCenterReception } from './source-center-reception.js'
import type { AsyncTx, Storage } from './storage.js'

export interface SourceObjectRef { threadId: string; objectId: string }
/** The adapter supplies a stable failure signature and the exact audience allowed to share it. */
export interface ProactiveIncident {
  repository: string
  commit: string
  check: string
  failure: string
  visibility: string
  target?: string
  authority?: string
  executionScope?: string
}

export function normalizeProactiveIncident(value: unknown): ProactiveIncident {
  const fields = ['repository', 'commit', 'check', 'failure', 'visibility', 'target', 'authority', 'executionScope']
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
    throw new CoreError('INVALID_INPUT', 'Provide a bounded, structured check failure.')
  }
  const input = value as ProactiveIncident
  for (const field of ['repository', 'commit', 'check', 'failure', 'visibility'] as const) identifier(input[field], field)
  for (const field of ['target', 'authority', 'executionScope'] as const) {
    if (input[field] !== undefined) identifier(input[field], field)
  }
  if (!/^[a-z0-9-]{1,100}\/[a-z0-9_.-]{1,100}$/iu.test(input.repository) || /\/\.{1,2}$/u.test(input.repository)
    || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(input.commit)) {
    throw new CoreError('INVALID_INPUT', 'A check failure needs an owner/repository and a full commit hash.')
  }
  return { repository: input.repository.toLowerCase(), commit: input.commit.toLowerCase(), check: input.check.trim(),
    failure: input.failure.trim(), visibility: input.visibility,
    ...(input.target ? { target: input.target } : {}), ...(input.authority ? { authority: input.authority } : {}),
    ...(input.executionScope ? { executionScope: input.executionScope } : {}) }
}

export interface AcceptSourceRequest extends SourceObjectRef {
  commandId: string
  expectedEventId: string
  environmentId?: string
  target?: 'local-only' | 'remote-only' | 'auto'
  capabilities?: import('./capability-locations.js').CapabilityId[]
}
export interface ReceiveSourceEvent extends SourceObjectRef {
  commandId: string
  type: 'created' | 'edited' | 'deleted'
  version: string
  text?: string
  attachmentIds?: string[]
  environmentId?: string
  deletionEvidence?: string
  authorId?: string
  authorKind?: IntakeActorKind
  addressing?: IntakeAddressing
  incident?: ProactiveIncident
}
export interface SourceEvent extends SourceObjectRef {
  id: string
  instanceId: string
  source: Source
  type: ReceiveSourceEvent['type']
  version: { order: 'sequence' | 'opaque'; value: string }
  text?: string
  attachments?: SourceAttachment[]
  environmentId?: string
  deletionEvidence?: string
  authorId: string
  authorKind: IntakeActorKind
  addressing: IntakeAddressing
  versionVerified?: false
  incident?: ProactiveIncident
}
export interface SourceProjection extends SourceObjectRef {
  id: string
  instanceId: string
  source: Source
  state: 'current' | 'conflict' | 'unknown' | 'deleted'
  eventId: string
  version: SourceEvent['version']
  text?: string
  attachments?: ProductAttachmentView[]
}
export type SourceEventView = Omit<SourceEvent, 'attachments'> & { attachments?: ProductAttachmentView[]; intake?: SourceIntake }
export interface SourceReceipt { status: 'recorded' | 'filtered'; eventId?: string; reason?: string; intake?: SourceIntake }
interface Reception { fingerprint: string; receipt: SourceReceipt }
type OnRecorded = (tx: AsyncTx, event: SourceEvent) => Promise<SourceIntake | void>

const receptionKey = (source: Source, commandId: string) => JSON.stringify([source.sourceInstanceId, source.actorId, commandId])

/** Native self messages are filtered before downloading resources or storing message content. */
export async function recordSourceEcho(storage: Storage, instanceId: string, commandId: string,
  fact: Omit<IntakeFact, 'instanceId'>): Promise<SourceReceipt> {
  identifier(commandId, 'commandId')
  identifier(fact.authorId, 'authorId')
  identifier(fact.threadId, 'threadId'); identifier(fact.objectId, 'objectId'); identifier(fact.version.value, 'nativeVersion')
  const key = receptionKey(fact.source, commandId)
  const fingerprint = createHash('sha256').update(canonicalJson(['source-echo', fact])).digest('hex')
  return commandTransaction(storage, instanceId, async tx => {
    const prior = await tx.get<Reception>('source-command', key)
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'A filtered delivery changed its source identity.')
      return prior.receipt
    }
    const receipt: SourceReceipt = { status: 'filtered', reason: 'SOURCE_SELF', intake: ignoredSourceIntake({ ...fact, instanceId }, 'SOURCE_SELF_MESSAGE') }
    await tx.insert('source-command', key, { fingerprint, receipt })
    return receipt
  })
}

// A native event can arrive under multiple transport commands. History points to the original decision.
const intakeKey = (eventId: string) => JSON.stringify(['source-intake', createHash('sha256').update(eventId).digest('hex')])

export async function sourceIntakeForEvent(tx: AsyncTx, eventId: string): Promise<SourceIntake | undefined> {
  const first = await tx.get<{ commandKey: string }>('source-command', intakeKey(eventId))
  if (!first) return undefined
  const reception = await tx.get<Reception>('source-command', first.commandKey)
  if (reception?.receipt.eventId === eventId) return reception.receipt.intake
  return undefined
}

export async function isCurrentSourceEvent(tx: AsyncTx, event: SourceEvent): Promise<boolean> {
  const key = JSON.stringify([tx.instanceId, event.source.kind, event.source.sourceInstanceId, event.threadId, event.objectId])
  const projection = await tx.get<SourceProjection>('source-object', key)
  return event.instanceId === tx.instanceId && event.versionVerified !== false && event.type !== 'deleted'
    && projection?.state === 'current' && projection.eventId === event.id
}

export class SourceEvents {
  readonly sourceInstanceId: string
  readonly actorId: string
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly binding: DesktopSource) {
    this.sourceInstanceId = binding.sourceInstanceId
    this.actorId = binding.actorId
    if (binding.allowedThreadIds !== undefined) {
      if (!Array.isArray(binding.allowedThreadIds) || binding.allowedThreadIds.length > 100) throw new CoreError('INVALID_CONFIG', 'Configure at most 100 native thread scopes.')
      for (const thread of binding.allowedThreadIds) identifier(thread, 'allowedThreadId')
    }
    if (binding.allowedThreadPrefixes !== undefined) {
      if (!Array.isArray(binding.allowedThreadPrefixes) || binding.allowedThreadPrefixes.length > 100) throw new CoreError('INVALID_CONFIG', 'Configure at most 100 native thread prefixes.')
      for (const prefix of binding.allowedThreadPrefixes) identifier(prefix, 'allowedThreadPrefix')
    }
    if (binding.versionOrder !== undefined && !['sequence', 'opaque'].includes(binding.versionOrder)) throw new CoreError('INVALID_CONFIG', 'Unsupported native version ordering.')
  }

  get kind() { return this.binding.kind ?? 'desktop' }
  private get productIntake() { return this.kind === 'feishu' || this.kind === 'github' || this.kind === 'im' }
  private source(): Source { return { kind: this.kind, sourceInstanceId: this.binding.sourceInstanceId, actorId: this.binding.actorId } }
  private modeKey() { return JSON.stringify([this.kind, this.binding.sourceInstanceId]) }

  async requireDirectMode(tx: AsyncTx) {
    const mode = await tx.get<{ mode: string }>('source-mode', this.modeKey())
    if (mode?.mode === 'versioned') throw new CoreError('UNSUPPORTED_CAPABILITY', 'This source identity uses versioned intake; legacy submit cannot bypass its native facts.')
    if (!mode) await tx.insert('source-mode', this.modeKey(), { mode: 'direct' })
  }

  private key(ref: SourceObjectRef) {
    identifier(ref?.threadId, 'threadId'); identifier(ref?.objectId, 'objectId')
    return JSON.stringify([this.instanceId, this.kind, this.binding.sourceInstanceId, ref.threadId, ref.objectId])
  }

  private authorize(ref: SourceObjectRef) {
    if (!this.binding.allowedActorIds.includes(this.binding.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The receiving actor is not authorized by this source instance.')
    const inThreads = this.binding.allowedThreadIds?.includes(ref.threadId) ?? false
    const inPrefixes = this.binding.allowedThreadPrefixes?.some(prefix => ref.threadId.startsWith(prefix)) ?? false
    if (!inThreads && !inPrefixes) throw new CoreError('SOURCE_SCOPE_DENIED', 'This native thread is outside the configured reception scope.')
  }

  authorizeThread(threadId: string) { this.authorize({ threadId, objectId: '__thread-scope-query__' }) }

  belongsToSource(event: SourceEvent) {
    return event.instanceId === this.instanceId && event.source.kind === this.kind
      && event.source.sourceInstanceId === this.binding.sourceInstanceId && event.source.actorId === this.binding.actorId
  }

  /** Recheck native identity, current content and the receiving source's human grant at association time. */
  async associationCandidate(tx: AsyncTx, eventId: string, allowedRequesterIds: readonly string[]) {
    const event = await tx.get<SourceEvent>('source-event', eventId)
    if (!event || event.instanceId !== this.instanceId || event.source.kind !== this.kind || !this.belongsToSource(event)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The association event does not belong to this receiving source.')
    }
    const current = await this.candidate(tx, event)
    if (current?.id !== event.id) throw new CoreError('SOURCE_NOT_CURRENT', 'Association requires the current native event, not deleted, conflicted or superseded content.')
    if (event.authorKind !== 'human' || event.addressing === 'ambient' || !allowedRequesterIds.includes(event.authorId)) {
      throw new CoreError('ACTOR_NOT_ALLOWED', 'Only a currently authorized addressed human can direct cross-source work.')
    }
    return event
  }

  receive(input: ReceiveSourceEvent, onRecorded?: OnRecorded): Promise<SourceReceipt> {
    return this.receiveObservation(input, false, onRecorded)
  }

  receiveUnverified(input: ReceiveSourceEvent): Promise<SourceReceipt> {
    return this.receiveObservation(input, true)
  }

  private async receiveObservation(input: ReceiveSourceEvent, unverified: boolean, onRecorded?: OnRecorded): Promise<SourceReceipt> {
    identifier(input?.commandId, 'commandId')
    input = structuredClone({ ...input, authorId: input.authorId ?? this.binding.actorId, authorKind: input.authorKind ?? 'human', addressing: input.addressing ?? 'direct' })
    const authorId = input.authorId!
    const authorKind = input.authorKind!
    const addressing = input.addressing!
    const fingerprint = createHash('sha256').update(canonicalJson([this.source(), input, this.binding.versionOrder ?? 'opaque', ...(unverified ? ['unverified-observation-v1'] : [])])).digest('hex')
    const commandKey = receptionKey(this.source(), input.commandId)
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<Reception>('source-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This receiving command was already used with different input.')
        return existing.receipt
      }
      let reason: string | undefined
      let attachments: SourceAttachment[] | undefined
      let incident: ProactiveIncident | undefined
      try {
        if (Object.keys(input).some(key => !['commandId', 'threadId', 'objectId', 'type', 'version', 'text', 'attachmentIds', 'environmentId', 'deletionEvidence', 'authorId', 'authorKind', 'addressing', 'incident'].includes(key))) throw new CoreError('INVALID_INPUT', 'Source identity comes from the receiving adapter.')
        this.key(input)
        this.authorize(input)
        identifier(input.version, 'nativeVersion')
        identifier(authorId, 'authorId')
        if (!['human', 'bot', 'ci', 'system'].includes(authorKind) || !['direct', 'mention', 'ambient'].includes(addressing)) throw new CoreError('INVALID_INPUT', 'Unsupported source actor or addressing kind.')
        if (!['created', 'edited', 'deleted'].includes(input.type)) throw new CoreError('INVALID_INPUT', 'Unsupported native event type.')
        if (input.incident !== undefined) {
          incident = normalizeProactiveIncident(input.incident)
          const trusted = this.kind === 'github' && (authorKind === 'ci' || authorKind === 'bot')
              && this.sourceInstanceId.toLowerCase() === `github:${incident.repository}`
            || this.kind === 'feishu' && authorKind === 'bot' && this.sourceInstanceId.startsWith('feishu:')
            || this.kind === 'schedule' && this.sourceInstanceId.startsWith('schedule:') && this.actorId === 'schedule'
              && authorKind === 'system' && authorId === 'schedule' && input.type === 'created' && addressing === 'direct'
          if (!trusted || unverified || input.type === 'deleted' || input.attachmentIds !== undefined) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only a verified source adapter can identify a check failure.')
          }
        }
        if (!unverified && this.binding.versionOrder === 'sequence' && !/^(?:0|[1-9][0-9]{0,39})$/u.test(input.version)) throw new CoreError('INVALID_INPUT', 'A native sequence must be a canonical unsigned integer of at most 40 digits.')
        if (input.type === 'deleted') {
          if (input.text !== undefined || input.attachmentIds !== undefined || input.environmentId !== undefined
            || typeof input.deletionEvidence !== 'string' || !input.deletionEvidence.trim() || Buffer.byteLength(input.deletionEvidence) > 2048) {
            throw new CoreError('DELETE_UNVERIFIED', 'A delete requires bounded native deletion evidence and no message body.')
          }
        } else {
          if (typeof input.text !== 'string' || Buffer.byteLength(input.text) > 65536 || input.deletionEvidence !== undefined
            || !unverified && !input.text.trim() && !input.attachmentIds?.length) {
            throw new CoreError('INVALID_INPUT', 'A create or edit needs bounded text or admitted attachments and no deletion evidence.')
          }
          if (input.attachmentIds !== undefined || input.environmentId !== undefined) {
            if (unverified || !input.attachmentIds?.length || !input.environmentId) {
              throw new CoreError('INVALID_INPUT', 'Verified source attachments need an explicit Environment and admitted IDs.')
            }
            attachments = (await resolveProductAttachments(tx, { instanceId: this.instanceId, actorId: this.binding.actorId,
              environmentId: input.environmentId, ids: input.attachmentIds })).attachments
          }
        }
      } catch (error) {
        if (!(error instanceof CoreError)) throw error
        reason = error.code
      }
      let receipt: SourceReceipt
      let firstReception = false
      if (!reason) {
        const mode = await tx.get<{ mode: string }>('source-mode', this.modeKey())
        const prefix = `${JSON.stringify([this.instanceId, this.kind, this.binding.sourceInstanceId]).slice(0, -1)},`
        const prior = mode ? undefined : await tx.scan('trigger', { limit: 1, after: prefix })
        const legacy = prior?.items[0]?.id.startsWith(prefix) ?? false
        if (mode?.mode === 'direct' || legacy) {
          if (!mode) await tx.insert('source-mode', this.modeKey(), { mode: 'direct' })
          reason = 'SOURCE_MODE_CONFLICT'
        } else if (!mode) await tx.insert('source-mode', this.modeKey(), { mode: 'versioned' })
      }
      if (reason) receipt = { status: 'filtered', reason }
      else {
        const objectKey = this.key(input)
        const fact = { instanceId: this.instanceId, source: this.source(), threadId: input.threadId, objectId: input.objectId, type: input.type, authorId, authorKind, addressing,
          version: { order: unverified ? 'opaque' : this.binding.versionOrder ?? 'opaque', value: input.version },
          ...(unverified ? { versionVerified: false as const } : {}),
          ...(incident ? { incident } : {}),
          ...(input.text !== undefined ? { text: input.text } : {}), ...(attachments ? { attachments, environmentId: input.environmentId } : {}),
          ...(input.deletionEvidence !== undefined ? { deletionEvidence: input.deletionEvidence } : {}) }
        const eventId = `${objectKey}:${createHash('sha256').update(canonicalJson(fact)).digest('hex')}`
        const event: SourceEvent = { id: eventId, ...fact }
        const duplicate = !!await tx.get('source-event', eventId)
        firstReception = !duplicate
        if (!duplicate) {
          await tx.insert('source-event', eventId, event)
          const current = await tx.get<SourceProjection>('source-object', objectKey)
          const projection = await this.project(tx, objectKey, current, event)
          if (current) await tx.replace('source-object', objectKey, projection)
          else await tx.insert('source-object', objectKey, projection)
        }
        let intake: SourceIntake | void
        if (duplicate && this.productIntake) intake = ignoredSourceIntake(event, 'SOURCE_REPLAY')
        else if (unverified) intake = ignoredSourceIntake(event, 'SOURCE_VERSION_UNVERIFIED')
        else intake = await onRecorded?.(tx, event)
        if (intake && !duplicate) await tx.insert('source-command', intakeKey(eventId), { commandKey })
        receipt = { status: 'recorded', eventId, ...(intake ? { intake } : {}) }
      }
      await tx.insert('source-command', commandKey, { fingerprint, receipt })
      if (receipt.status === 'recorded' && receipt.eventId) {
        await recordSourceCenterReception(tx, receipt.eventId, commandKey, Date.now(), firstReception)
      }
      return receipt
    })
  }

  private async project(tx: AsyncTx, objectKey: string, current: SourceProjection | undefined, event: SourceEvent): Promise<SourceProjection> {
    if (current?.state === 'deleted') return current
    if (event.versionVerified === false) return { id: objectKey, instanceId: this.instanceId, source: event.source, threadId: event.threadId, objectId: event.objectId,
      state: 'unknown', eventId: event.id, version: event.version }
    if (current?.state === 'unknown') {
      const prior = await tx.get<SourceEvent>('source-event', current.eventId)
      if (prior?.versionVerified !== false) {
        const { text: _text, attachments: _attachments, ...withoutContent } = current
        return { ...withoutContent, state: 'unknown' }
      }
      // A later verified native observation is the resolution for an unversioned quarantine.
      current = undefined
    }
    // Feishu can attest a recall without an update timestamp. Its adapter uses zero for that case.
    const undatedRecall = event.source.kind === 'feishu' && event.type === 'deleted' && event.version.value === '0'
    if (!undatedRecall && current?.version.order === 'sequence' && event.version.order === 'sequence'
      && BigInt(current.version.value) > BigInt(event.version.value)) return current
    if (event.type === 'deleted') return { id: objectKey, instanceId: this.instanceId, source: event.source, threadId: event.threadId, objectId: event.objectId,
      state: 'deleted', eventId: event.id, version: event.version }
    if (current) {
      if (current.state === 'unknown' || current.version.order !== event.version.order || current.version.order === 'opaque' && current.version.value !== event.version.value) {
        const { text: _text, attachments: _attachments, ...withoutContent } = current
        return { ...withoutContent, state: 'unknown' }
      }
      if (current.version.value === event.version.value) {
        const original = await tx.get<SourceEvent>('source-event', current.eventId)
        if (!original) throw new CoreError('INCOMPLETE_STATE', 'The current projection is missing its immutable event.')
        if (current.state === 'conflict' || original.text !== event.text || original.type !== event.type
          || canonicalJson(original.incident ?? null) !== canonicalJson(event.incident ?? null)
          || canonicalJson(original.attachments ?? []) !== canonicalJson(event.attachments ?? [])
          || original.source.actorId !== event.source.actorId || original.authorId !== event.authorId
          || original.authorKind !== event.authorKind || original.addressing !== event.addressing) {
          const { text: _text, attachments: _attachments, ...withoutContent } = current
          return { ...withoutContent, state: 'conflict' }
        }
        return current
      }
    }
    return { id: objectKey, instanceId: this.instanceId, source: event.source, threadId: event.threadId, objectId: event.objectId,
      state: 'current', eventId: event.id, version: event.version, ...(event.text === undefined ? {} : { text: event.text }),
      ...(event.attachments ? { attachments: event.attachments.map(attachment => sourceAttachmentView(attachment)) } : {}) }
  }

  private async attachmentState(tx: AsyncTx, id: string): Promise<ProductAttachmentView['state']> {
    return (await tx.get<{ state: ProductAttachmentView['state'] }>('product-attachment', `ref:${id}`))?.state ?? 'revoked'
  }

  get(ref: SourceObjectRef): Promise<SourceProjection | undefined> {
    const key = this.key(ref)
    this.authorize(ref)
    return this.storage.transaction(this.instanceId, async tx => {
      const projection = await tx.get<SourceProjection>('source-object', key)
      if (!projection?.attachments) return projection
      return { ...projection, attachments: await Promise.all(projection.attachments.map(async attachment => ({
        ...attachment, state: await this.attachmentState(tx, attachment.id),
      }))) }
    })
  }


  async candidate(tx: AsyncTx, ref: SourceObjectRef): Promise<SourceEvent | undefined> {
    const key = this.key(ref)
    this.authorize(ref)
    const projection = await tx.get<SourceProjection>('source-object', key)
    if (!projection || projection.state !== 'current') return undefined
    const event = await tx.get<SourceEvent>('source-event', projection.eventId)
    if (!event || event.type === 'deleted' || event.text === undefined) throw new CoreError('INCOMPLETE_STATE', 'The current source candidate is missing its immutable content.')
    if (event.attachments?.length) throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'Attached source work must enter Main for explicit per-item authorization.')
    return event
  }

  getCandidate(ref: SourceObjectRef) {
    ref = { ...ref }
    return this.storage.transaction(this.instanceId, tx => this.candidate(tx, ref))
  }

  history(ref: SourceObjectRef, options: { limit?: number; after?: string } = {}) {
    options = { ...options }
    const prefix = `${this.key(ref)}:`
    this.authorize(ref)
    const limit = options.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || options.after !== undefined && (!options.after.startsWith(prefix) || !/^[a-f0-9]{64}$/u.test(options.after.slice(prefix.length)))) throw new CoreError('INVALID_INPUT', 'Use a bounded history page and a cursor from this source object.')
    return this.storage.transaction(this.instanceId, async tx => {
      const page = await tx.scan<SourceEvent>('source-event', { limit: limit + 1, after: options.after ?? prefix })
      const matching = page.items.filter(item => item.id.startsWith(prefix))
      const items: SourceEventView[] = await Promise.all(matching.slice(0, limit).map(async item => {
        const { attachments, ...event } = item.value
        const intake = this.productIntake ? await sourceIntakeForEvent(tx, event.id) : undefined
        return { ...event, ...(intake ? { intake } : {}), ...(attachments ? { attachments: await Promise.all(attachments.map(async attachment =>
          sourceAttachmentView(attachment, await this.attachmentState(tx, attachment.id)))) } : {}) }
      }))
      return { items, ...(matching.length > limit ? { cursor: matching[limit - 1]!.id } : {}) }
    })
  }

  receipt(commandId: string) {
    identifier(commandId, 'commandId')
    return this.storage.transaction(this.instanceId, async tx => (await tx.get<Reception>('source-command', receptionKey(this.source(), commandId)))?.receipt)
  }
}
