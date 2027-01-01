import { createHash, randomUUID } from 'node:crypto'
import type { ClientIdentity } from './client-access.js'
import type { Delivery, DeliveryDestination, DeliveryPurpose, DeliveryState } from './deliveries.js'
import type { DeliveryTarget } from './delivery-state.js'
import type { EffectReceipt } from './effects.js'
import { readGitHubDeliveryReceipt } from './github-delivery.js'
import { imPlatforms, type ImAddress, type ImPair, type ImPlatform } from './im-accounts/types.js'
import { imSource } from './im-main-relay.js'
import { mainPrefix, messageKey, type MainMessage } from './main-conversation.js'
import { navigationScope } from './main-navigation.js'
import type { MainSourceHandoff } from './main-source.js'
import { CoreError, identifier, triggerDeliveryTarget, type DesktopSource, type RecordKind, type Work } from './model.js'
import { SourceEvents, type SourceEvent } from './source-events.js'
import type { AsyncTx, Storage } from './storage.js'

export interface ChannelReceiptAccess {
  actorId: string
  sources: readonly (DesktopSource | undefined)[]
  authorizeIm: (tx: AsyncTx, threadId: string, eventId: string) => Promise<boolean>
}

interface Authorization extends ChannelReceiptAccess {
  connector: (tx: AsyncTx, provider: 'github' | 'feishu', sourceId: string) => Promise<{ revision: number; authorizedAt: number }>
  mailbox: (tx: AsyncTx, accountId: string) => Promise<number>
}

export interface MailboxReplyReceipt {
  fingerprint: string
  status: 'unknown' | 'sent'
  // Older idempotency records have no provable mailbox owner.
  accountId?: string
  revision?: number
  createdAt?: number
  settledAt?: number
}

type Target = { channel: 'github' | 'feishu' | 'phone' } | { channel: 'im'; platform: ImPlatform; accountId?: string }
  | { channel: 'mailbox'; accountId: string }
type MainReply = Pick<Delivery, 'id' | 'destination' | 'effectId' | 'effectGeneration' | 'createdAt'> & {
  handoffId: string; sourceEventId: string; mainId: string; nativeVersion: SourceEvent['version']
}
export interface Receipt {
  id: string
  kind: DeliveryPurpose | 'main-reply' | 'mailbox-reply' | 'phone-input'
  state: DeliveryState | 'received'
  createdAt: number
  confirmedAt?: number
}
interface Stream {
  kind: RecordKind
  project: (key: string, value: unknown) => Promise<Receipt | undefined>
}
interface AuthorizedStreams {
  binding: string
  streams: Stream[]
  recheckPair?: () => Promise<void>
}
interface Position { stream: number; after?: string }
interface Cursor extends Position { owner: string; expiresAt: number }

const digest = (...fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const validTime = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
  && value >= 0 && value <= 8_640_000_000_000_000
const unavailable = () => new CoreError('RESOURCE_UNAVAILABLE', 'Reconnect this channel to view its receipts.')
const invalid = () => new CoreError('INVALID_INPUT', 'Choose a channel and a current receipt page.')

function targetOf({ channel, platform, accountId }: Record<string, unknown>): Target {
  if (channel === 'im') {
    const supported = imPlatforms.find(item => item === platform)
    if (accountId !== undefined) identifier(accountId, 'accountId')
    if (supported) return { channel, platform: supported, ...(accountId ? { accountId } : {}) }
  }
  if (channel === 'mailbox' && platform === undefined) {
    identifier(accountId, 'accountId')
    return { channel, accountId }
  }
  if (accountId === undefined && platform === undefined && (channel === 'github' || channel === 'feishu' || channel === 'phone')) {
    return { channel }
  }
  throw invalid()
}

function matches(destination: DeliveryDestination, sourceInstanceId: string, actorId: string, threadId: string | undefined, eventId: string) {
  return destination.sourceInstanceId === sourceInstanceId && destination.actorId === actorId
    && destination.threadId === threadId && destination.eventId === eventId
}

async function ticketAudience(tx: AsyncTx, row: Delivery) {
  if (row.instanceId !== tx.instanceId || !['acknowledgement', 'result', 'answer', 'attention', 'policy'].includes(row.purpose)) return false
  const ticket = await tx.get<Work['ticket']>('ticket', row.ticketId)
  if (!ticket || ticket.id !== row.ticketId || ticket.instanceId !== tx.instanceId) return false
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!trigger || trigger.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId) return false
  const dest = row.destination
  if (row.purpose === 'answer' && row.basis.kind === 'human-question') {
    const event = await tx.get<SourceEvent>('source-event', row.basis.questionEventId)
    return event?.instanceId === tx.instanceId && event.id === row.basis.questionEventId && event.authorKind === 'human'
      && matches(dest, event.source.sourceInstanceId, event.authorId, event.threadId, event.objectId)
  }
  if (row.purpose === 'attention' && row.basis.kind === 'waiting-attention') {
    const question = await tx.get<{ ticketId: string; destination: DeliveryDestination }>('attention', row.basis.attentionId)
    const route = question?.destination
    return question?.ticketId === row.ticketId && !!route && matches(dest, route.sourceInstanceId, route.actorId, route.threadId, route.eventId)
  }
  if (row.purpose === 'result') {
    // DeliveryState.target can migrate old records. A receipt read must never perform that migration.
    const key = `${JSON.stringify(['delivery-target', ticket.id])}:result`
    const target = await tx.get<DeliveryTarget>('delivery-target', key)
    if (target) {
      const route = target.destination
      return target.instanceId === tx.instanceId && target.ticketId === ticket.id && target.purpose === 'result'
        && matches(dest, route.sourceInstanceId, route.actorId, route.threadId, route.objectId)
    }
  }
  const original = triggerDeliveryTarget(trigger)
  return matches(dest, original.source.sourceInstanceId, original.source.actorId, original.threadId, original.eventId)
}

async function mainAudience(tx: AsyncTx, row: MainReply) {
  if (row.id !== `main-source-reply:${row.handoffId}`) return false
  const handoff = await tx.get<MainSourceHandoff>('main-source-handoff', row.handoffId)
  if (!handoff || handoff.id !== row.handoffId || handoff.instanceId !== tx.instanceId || handoff.mainId !== row.mainId
    || handoff.sourceEventId !== row.sourceEventId || handoff.state !== 'presented' || handoff.workBriefId
    || !handoff.nativeVersion || !row.nativeVersion || handoff.nativeVersion.order !== row.nativeVersion.order
    || handoff.nativeVersion.value !== row.nativeVersion.value
    || !matches(row.destination, handoff.sourceInstanceId, handoff.authorId, handoff.threadId, handoff.objectId)) return false
  const selected = handoff.sourceInstanceId === imSource ? handoff.imDestination : undefined
  if (selected && selected.mainId !== row.mainId) return false
  const main = await tx.get<{ mainId: string; instanceId: string }>('main-state', mainPrefix(selected?.conversationId ?? 'main') + 'main')
  return main?.instanceId === tx.instanceId && main.mainId === row.mainId
}

async function confirmedTime(tx: AsyncTx, row: Delivery | MainReply, key: string) {
  const { sourceInstanceId, threadId } = row.destination
  if (sourceInstanceId.startsWith('github:') && 'ticketId' in row) {
    const receipt = await readGitHubDeliveryReceipt(tx, key, row)
    if (receipt?.sourceInstanceId === sourceInstanceId && receipt.threadId === threadId && /^[1-9]\d*$/u.test(receipt.messageId)) {
      return receipt.recordedAt
    }
  } else if (sourceInstanceId.startsWith('feishu:')) {
    const receipt = await tx.get<{ sourceInstanceId: string; deliveryId: string; idempotencyKey: string; messageId: string; recordedAt: number }>(
      'channel-cursor', JSON.stringify(['feishu-delivery-receipt', sourceInstanceId, row.id, key]))
    if (receipt?.sourceInstanceId === sourceInstanceId && receipt.deliveryId === row.id && receipt.idempotencyKey === key && receipt.messageId) {
      return receipt.recordedAt
    }
  }
}

function outbound(tx: AsyncTx, kind: 'delivery' | 'main-source-reply', visible: (row: Delivery | MainReply) => Promise<boolean>): Stream {
  return { kind, async project(id, value) {
    const row = value as Delivery | MainReply
    if (id !== row.id || !row.destination?.threadId || !row.effectId || !row.effectGeneration || !validTime(row.createdAt)
      || ('ticketId' in row) !== (kind === 'delivery') || !await visible(row)) return
    if (!await ('ticketId' in row ? ticketAudience(tx, row) : mainAudience(tx, row))) return
    const key = JSON.stringify([row.effectId, row.effectGeneration])
    const receipt = await tx.get<EffectReceipt>('effect-receipt', key)
    if (!receipt || receipt.id !== row.effectId || receipt.generation !== row.effectGeneration || receipt.state === 'superseded') return
    const state = receipt.delivery ?? (receipt.state === 'done' ? 'sent' : receipt.state === 'failed' ? 'dropped' : receipt.state)
    if (!['sent', 'pending', 'unknown', 'dropped'].includes(state)) return
    const confirmed = state === 'sent' ? await confirmedTime(tx, row, key) : undefined
    return { id: digest(tx.instanceId, kind, id, key), kind: 'ticketId' in row ? row.purpose : 'main-reply', state,
      createdAt: row.createdAt, ...(validTime(confirmed) && confirmed >= row.createdAt ? { confirmedAt: confirmed } : {}) }
  } }
}

async function imReceipts(tx: AsyncTx, platform: ImPlatform, access: Authorization, accountId?: string) {
  type Account = { accountId: string; pairs?: ImPair[]; pair?: ImPair; removing?: boolean; paused?: boolean }
  const candidates: Account[] = []
  let after: string | undefined
  do {
    const page = await tx.scan<Account>('product-im-account', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value } of page.items) {
      const key = id.split(':')[0]
      if (key !== platform && !(key === 'weixin' && platform === 'wechat')) continue
      if (!accountId || accountId === value.accountId) candidates.push(value)
    }
    after = page.cursor
  } while (after)
  const account = candidates[0]
  const pairs = account?.pairs ?? (account?.pair ? [account.pair] : [])
  if (!account?.accountId || candidates.length !== 1 || account.removing || account.paused || !pairs.length) throw unavailable()
  const checked = new Map<string, string>()
  const visible = async ({ destination }: Delivery | MainReply) => {
    const { sourceInstanceId, threadId, actorId, eventId } = destination
    if (sourceInstanceId !== imSource || !threadId) return false
    const route = await tx.get<{ threadId: string; address: ImAddress }>('im-main-address', eventId)
    const address = route?.address
    const pair = pairs.find(item => item.pairId === address?.pairId)
    if (route?.threadId !== threadId || address?.platform !== platform || address.accountId !== account.accountId
      || !pair?.pairId || address.conversationId !== pair.conversationId || pair.tenantKey !== address.tenantKey
      || (address.chatType ?? 'direct') !== (pair.chatType ?? 'direct')
      || (pair.chatType === 'group' ? actorId !== address.senderId : actorId !== access.actorId || address.senderId !== pair.senderId)
      || !await access.authorizeIm(tx, threadId, eventId)) return false
    checked.set(eventId, threadId)
    return true
  }
  // The live grants can be withdrawn independently of this read transaction.
  const recheckPair = async () => {
    for (const [eventId, threadId] of checked) if (!await access.authorizeIm(tx, threadId, eventId)) throw unavailable()
  }
  return { binding: digest(platform, account.accountId, pairs.map(pair => pair.pairId)), recheckPair,
    streams: [outbound(tx, 'main-source-reply', visible), outbound(tx, 'delivery', visible)] }
}

async function sourceReceipts(tx: AsyncTx, storage: Storage, provider: 'github' | 'feishu', access: Authorization) {
  const source = access.sources.find(item => item?.kind === provider)
  if (!source) throw unavailable()
  const { sourceInstanceId } = source
  const grant = await access.connector(tx, provider, sourceInstanceId)
  const events = new SourceEvents(storage, tx.instanceId, source)
  const policy = await tx.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state', JSON.stringify(['policy-state', sourceInstanceId]))
  const allowed = policy?.configuration.allowedRequesterIds ?? source.intake?.allowedRequesterIds ?? source.allowedActorIds
  const visible = async ({ destination, createdAt }: Delivery | MainReply) => {
    const { threadId, eventId, actorId } = destination
    if (destination.sourceInstanceId !== sourceInstanceId || !threadId || !allowed.includes(actorId) || createdAt < grant.authorizedAt) return false
    try { events.authorizeThread(threadId) } catch (error) {
      if (error instanceof CoreError && ['SOURCE_SCOPE_DENIED', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) return false
      throw error
    }
    if (provider === 'feishu') return /^message:.+/u.test(eventId)
    const match = /^(?:issue|pr):([1-9]\d*)(?::(?:comment|review):[1-9]\d*)?$/u.exec(eventId)
    return !!match && threadId === `${sourceInstanceId}#${match[1]}`
  }
  const streams = [outbound(tx, 'delivery', visible)]
  if (provider === 'feishu') streams.unshift(outbound(tx, 'main-source-reply', visible))
  return { binding: digest(sourceInstanceId, grant, allowed), streams }
}

async function phoneReceipts(tx: AsyncTx) {
  type Phone = { deviceId: string; pairedAt: number; command: boolean }
  const link = await tx.get<{ on: boolean; phones: Phone[] }>('phone-link-settings', 'link')
  if (!link?.on) throw unavailable()
  const phones = new Map(link.phones.filter(phone => phone.command && validTime(phone.pairedAt))
    .map(phone => [`phone:${phone.deviceId}`, phone.pairedAt]))
  const stream: Stream = { kind: 'main-message', async project(id, value) {
    const message = value as MainMessage
    if (message.role !== 'user' || message.source?.kind !== 'client' || id !== messageKey(message.sequence)) return
    const pairedAt = phones.get(message.source.clientId)
    if (pairedAt === undefined || !validTime(message.createdAt) || message.createdAt < pairedAt) return
    const link = await tx.get<{ commandKey: string }>('main-message-command', message.id)
    const command = link && await tx.get<{ clientId?: string; userSequence: number; messageId: string }>('main-command', link.commandKey)
    if (command?.messageId !== message.id || command.userSequence !== message.sequence || command.clientId !== message.source.clientId) return
    return { id: digest(tx.instanceId, 'phone', message.id, pairedAt), kind: 'phone-input', state: 'received', createdAt: message.createdAt }
  } }
  return { binding: digest([...phones]), streams: phones.size ? [stream] : [] }
}

async function authorize(tx: AsyncTx, storage: Storage, target: Target, access: Authorization): Promise<AuthorizedStreams> {
  if (target.channel === 'phone') return phoneReceipts(tx)
  if (target.channel === 'im') return imReceipts(tx, target.platform, access, target.accountId)
  if (target.channel !== 'mailbox') return sourceReceipts(tx, storage, target.channel, access)
  const revision = await access.mailbox(tx, target.accountId)
  const stream: Stream = { kind: 'product-mailbox-reply', async project(id, value) {
    const reply = value as MailboxReplyReceipt
    if (reply.accountId !== target.accountId || reply.revision !== revision || !validTime(reply.createdAt)
      || reply.status !== 'unknown' && reply.status !== 'sent') return
    const confirmed = reply.status === 'sent' ? reply.settledAt : undefined
    return { id: digest(tx.instanceId, 'mailbox', target.accountId, revision, id), kind: 'mailbox-reply', state: reply.status,
      createdAt: reply.createdAt, ...(validTime(confirmed) && confirmed >= reply.createdAt ? { confirmedAt: confirmed } : {}) }
  } }
  return { binding: digest(target.accountId, revision), streams: [stream] }
}

async function scanPage(tx: AsyncTx, streams: Stream[], start: Position, limit: number) {
  const items: Receipt[] = []
  let position: Position = start
  // Sparse channels can span many unrelated messages. Bound each read and continue from the last examined key.
  for (let batch = 0; batch < 4; batch++) {
    const stream = streams[position.stream]
    if (!stream) break
    const page = await tx.scan<unknown>(stream.kind, { limit: 64, ...(position.after ? { after: position.after } : {}) })
    for (const { id, value } of page.items) {
      const receipt = await stream.project(id, value)
      if (receipt) {
        if (items.length === limit) return { items, next: position }
        items.push(receipt)
      }
      position = { stream: position.stream, after: id }
    }
    position = page.cursor ? { stream: position.stream, after: page.cursor } : { stream: position.stream + 1 }
  }
  return { items, next: streams[position.stream] ? position : undefined }
}

export class ChannelReceipts {
  // A storage cursor can contain a command ID or a private message address. Only a short-lived handle leaves the Host.
  private readonly cursors = new Map<string, Cursor>()

  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly access: Authorization) {}

  async read(input: Record<string, unknown>, client?: ClientIdentity) {
    const target = targetOf(input)
    const { after, limit = 10 } = input
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 25
      || after !== undefined && (typeof after !== 'string' || after.length !== 36)) throw invalid()
    if (client && target.channel === 'phone') throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Phone settings require the local Host.')
    return this.storage.transaction(this.instanceId, async tx => {
      const scope = await navigationScope(tx, this.access.actorId, client?.id)
      const { binding, streams, recheckPair } = await authorize(tx, this.storage, target, this.access)
      const owner = digest(scope, target, binding, client?.createdAt)
      const previous = after === undefined ? undefined : this.cursors.get(after)
      if (after !== undefined && (!previous || previous.owner !== owner || previous.expiresAt <= Date.now())) throw invalid()
      const { items, next } = await scanPage(tx, streams, previous ?? { stream: 0 }, limit)
      if ((await authorize(tx, this.storage, target, this.access)).binding !== binding
        || await navigationScope(tx, this.access.actorId, client?.id) !== scope) throw unavailable()
      await recheckPair?.()
      const cursor = next && randomUUID()
      if (cursor && next) {
        this.cursors.set(cursor, { ...next, owner, expiresAt: Date.now() + 10 * 60_000 })
        if (this.cursors.size > 512) this.cursors.delete(this.cursors.keys().next().value!)
      }
      return { instanceId: tx.instanceId, ...target, items, ...(cursor ? { cursor } : {}) }
    })
  }
}
