import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { localReviewNotice, requiresLocalReview, type Attention } from './attention.js'
import type { DeliveryContext, DeliveryDestination, DeliveryResult, DeliveryView } from './deliveries.js'
import type { EnvironmentAssetPage, EnvironmentAssetReference } from './environment-assets.js'
import type { ReadyReport } from './execution.js'
import { imageType } from './feishu-runtime.js'
import { prepareOutboundReply } from './im/outbound-images.js'
import { imViewChoices } from './im/view-choices.js'
import { imViewFormText } from './im/view-form.js'
import type { ImSendOptions } from './im-accounts/types.js'
import type { ImOperations } from './im-operations.js'
import type { ImDestination } from './main-source.js'
import type { ProductAttachmentUpload } from './product-attachments.js'
import { feishuQuestionCode } from './feishu-delivery.js'
import type { ImAccounts, ImAddress, ImInbound } from './im-accounts/index.js'
import { CoreError, type DesktopSource } from './model.js'
import type { ReceiveSourceEvent } from './source-events.js'
import type { AsyncTx, Storage } from './storage.js'

export const imSource = 'im:paired'
const threadPrefix = 'im-thread:'

function digest(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function imMessageIdentity(address: ImAddress) {
  const chat = [address.platform, address.accountId, address.pairId, address.conversationId]
  const threadId = threadPrefix + digest(address.chatType === 'group' ? [...chat, 'group', address.tenantKey ?? ''] : [...chat, address.senderId])
  return { threadId, objectId: digest([threadId, address.senderId, address.messageId, ...(address.actionId ? [address.actionId] : [])]) }
}

interface ImHost {
  feishu?: { appId: string; tenantKey: string; chatIds: string[] }
  destination(address: ImAddress, threadId: string): Promise<ImDestination>
  operations: Pick<ImOperations, 'receive'>
  environmentId(): Promise<string>
  upload?(request: ProductAttachmentUpload): Promise<{ id: string }>
  readArtifact(reference: EnvironmentAssetReference, offset: number, signal: AbortSignal): Promise<EnvironmentAssetPage>
}

function requester(address: ImAddress, actorId: string) {
  return address.chatType === 'group' ? address.senderId : actorId
}

function questionCard(attention: Attention) {
  if (requiresLocalReview(attention)) return { text: localReviewNotice }
  const code = feishuQuestionCode(attention.id)
  const labels = attention.view ? imViewChoices(attention.view.view).map(choice => choice.label) : attention.options
  if (attention.view && !labels.length) return { text: imViewFormText(attention.view.view, code) }
  const buttons = labels.map((label, index) => ({ label, data: `Q-${code}: ${index + 1}` }))
  const options = labels.map((label, index) => `${index + 1}. ${label}`)
  return { text: [`Reply with Q-${code}: followed by your answer.`, '', attention.question, ...options].join('\n'), buttons }
}

export function imMainBinding(actorId: string): DesktopSource {
  return { kind: 'im', sourceInstanceId: imSource, actorId, allowedActorIds: [actorId],
    allowedThreadPrefixes: [threadPrefix], versionOrder: 'opaque',
    intake: { mode: 'off', rules: [], allowedRequesterIds: [actorId], allowedBotActorIds: [],
      maxBatchSize: 1, maxAttempts: 1, timeoutMs: 1000 } }
}

export class ImMainRelay {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly actorId: string,
    private readonly accept: (event: ReceiveSourceEvent, destination?: ImDestination) => Promise<unknown>,
    private readonly accounts: Pick<ImAccounts, 'send' | 'isPaired'>, private readonly host?: ImHost) {}

  async receive(message: ImInbound) {
    const { text, addressing = 'direct', attachments, ...address } = message
    if (!this.accounts.isPaired(address)) return
    if (addressing === 'direct' && await this.host?.operations.receive(message)) return
    const { threadId, objectId } = imMessageIdentity(address)
    const destination = await this.host?.destination(address, threadId)
    const resources: Pick<ReceiveSourceEvent, 'attachmentIds' | 'environmentId'> = {}
    if (attachments?.length) {
      if (addressing !== 'direct' || !this.host?.upload || attachments.length > 10) {
        throw new CoreError('ATTACHMENT_UNAVAILABLE', 'This chat attachment cannot be admitted.')
      }
      const environmentId = destination?.workspace?.environmentId ?? await this.host.environmentId()
      resources.environmentId = environmentId
      resources.attachmentIds = []
      for (const [index, file] of attachments.entries()) {
        if (!this.accounts.isPaired(address)) return
        const bytes = Buffer.from(file.bytes)
        const image = imageType(bytes)
        const saved = await this.host.upload({ instanceId: this.instanceId, actorId: this.actorId, environmentId,
          commandId: `im-resource:${objectId}:${index}`, data: bytes.toString('base64'), name: file.name,
          ...(image ? { kind: 'image', mediaType: image.mediaType } : { kind: 'file', mediaType: file.contentType }) })
        resources.attachmentIds.push(saved.id)
      }
    }
    await this.storage.transaction(this.instanceId, async tx => {
      if (await tx.get('im-main-address', objectId)) return
      const source = this.host?.feishu
      const tenant = address.platform === 'feishu' && source && source.appId === address.appId
        && !address.tenantKey && source.chatIds.includes(address.conversationId) ? source.tenantKey : undefined
      await tx.insert('im-main-address', objectId, { threadId, address, ...(tenant && { sourceTenant: tenant }) })
    })
    if (!this.accounts.isPaired(address)) return
    await this.accept({ type: 'created', commandId: objectId, threadId, objectId, text,
      version: '1', authorId: requester(address, this.actorId), authorKind: 'human', addressing, ...resources }, destination)
  }

  private async pairedAddress(tx: AsyncTx, threadId: string, objectId: string) {
    if (tx.instanceId !== this.instanceId) return undefined
    const route = await tx.get<{ threadId: string; address: ImAddress }>('im-main-address', objectId)
    if (!route?.address || route.threadId !== threadId || !this.accounts.isPaired(route.address)) return undefined
    const expected = imMessageIdentity(route.address)
    if (expected.threadId === threadId && expected.objectId === objectId) return route.address
    return undefined
  }

  async authorizedIn(tx: AsyncTx, threadId: string, objectId: string, authorId?: string): Promise<boolean> {
    const address = await this.pairedAddress(tx, threadId, objectId)
    return !!address && (authorId === undefined || requester(address, this.actorId) === authorId)
  }

  private async resultMedia(text: string, delivery: DeliveryView, signal: AbortSignal) {
    const report = await this.storage.transaction(this.instanceId, tx => tx.get<ReadyReport>('report', delivery.ticketId))
    if (!report || delivery.basis.kind !== 'ready-report' || delivery.basis.reportId !== report.id) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The chat result has changed.')
    }
    // Only resolve links to immutable artifacts from this exact work report. Never read paths supplied by a model.
    let remaining = 20 * 1024 * 1024
    const resolve = async (path: string) => {
      const normalized = decodeURIComponent(path.split(/[?#]/u)[0]!).replaceAll('\\', '/').replace(/^\.\//u, '')
      const file = report.artifacts.find(item => item.path.replaceAll('\\', '/') === normalized)
      const ref = file?.reference
      if (!file || !ref || ref.kind !== 'artifact' || ref.sha256 !== file.sha256 || ref.path !== file.path || ref.bytes !== file.bytes
        || ref.bytes <= 0 || ref.bytes > remaining || !this.host) return
      remaining -= ref.bytes
      const chunks = []
      for (let offset = 0; offset < ref.bytes;) {
        signal.throwIfAborted()
        const page = await this.host.readArtifact(ref, offset, signal)
        if (page.offset !== offset || page.nextOffset <= offset || page.nextOffset > ref.bytes || page.sha256 !== ref.sha256) return
        chunks.push(Buffer.from(page.text, page.encoding))
        offset = page.nextOffset
      }
      const bytes = Buffer.concat(chunks)
      if (bytes.length !== ref.bytes || createHash('sha256').update(bytes).digest('hex') !== ref.sha256) return
      const mime = imageType(bytes)?.mediaType ?? ref.mediaType
      return { bytes: bytes.toString('base64'), name: basename(normalized), ...(mime && { mime }) }
    }
    return prepareOutboundReply(text, { resolveImage: resolve, resolveFile: resolve, maxBytes: remaining, maxFileBytes: remaining })
  }

  async deliver(destination: DeliveryDestination, text: string, context: Pick<DeliveryContext, 'idempotencyKey' | 'signal' | 'revalidate'>,
    delivery?: DeliveryView): Promise<DeliveryResult> {
    if (destination.sourceInstanceId !== imSource || !destination.threadId) {
      return { type: 'permanent', reason: 'IM_AUDIENCE_CHANGED' }
    }
    const address = await this.storage.transaction(this.instanceId, tx => this.pairedAddress(tx, destination.threadId!, destination.eventId))
    if (!address || requester(address, this.actorId) !== destination.actorId) {
      return { type: 'permanent', reason: 'IM_AUDIENCE_CHANGED' }
    }
    try {
      const options: ImSendOptions = {}
      if (delivery?.purpose === 'attention' && delivery.basis.kind === 'waiting-attention') {
        const { attentionId } = delivery.basis
        const attention = await this.storage.transaction(this.instanceId, tx => tx.get<Attention>('attention', attentionId))
        if (!attention || attention.status !== 'waiting') return { type: 'permanent', reason: 'ATTENTION_STALE' }
        const card = questionCard(attention)
        text = card.text
        if (card.buttons?.length) options.buttons = card.buttons
      } else if (delivery?.purpose === 'acknowledgement') {
        text = `To stop this work, send /stop ${delivery.ticketId}\n\n${text}`
      } else if (delivery?.purpose === 'result' && this.host) {
        const media = await this.resultMedia(text, delivery, context.signal)
        text = media.text
        options.attachments = [...media.images, ...media.files].map(file => ({ name: file.name,
          contentType: file.mediaType ?? 'application/octet-stream', bytes: file.data }))
      }
      if (context.revalidate) await this.storage.transaction(this.instanceId, context.revalidate)
      await this.accounts.send(address, text, context.idempotencyKey, context.signal, options)
      return { type: 'success' }
    } catch (error) {
      const code = error instanceof CoreError ? error.code : 'IM_SEND_UNKNOWN'
      if (code === 'SOURCE_NOT_AUTHORIZED' || code === 'IM_SEND_REJECTED' || code === 'INVALID_INPUT') {
        return { type: 'permanent', reason: code }
      }
      if (code === 'IM_UNAVAILABLE' && !context.signal.aborted) return { type: 'transient', reason: code }
      return { type: 'unknown', reason: 'IM_SEND_UNKNOWN' }
    }
  }
}
