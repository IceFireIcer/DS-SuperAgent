import { AsyncLocalStorage } from 'node:async_hooks'
import { maxProductAttachmentBytes } from '../environment-assets.js'
import { adapters, type PlatformConnection, type PlatformMessage, type PlatformState } from '../im/platforms/index.js'
import { digest, hasControls, id, ImFailure, message, object, required } from './transport.js'
import type { ImAttachment, ImConnection, ImPlatform, ImTransport, NativeImMessage } from './types.js'

const routes: Record<ImPlatform, readonly string[]> = {
  telegram: ['api.telegram.org'], discord: ['discord.com', 'discordapp.com', 'discordapp.net'],
  slack: ['slack.com', 'slack-edge.com', 'slack-files.com'], feishu: ['feishu.cn', 'larksuite.com'],
  dingtalk: ['dingtalk.com', 'aliyuncs.com'], wecom: ['weixin.qq.com', 'wecom.work', 'wecom.qq.com', 'qpic.cn'],
  qq: ['qq.com', 'qpic.cn', 'qqbot.cn', 'qlogo.cn', 'qqbot.com'],
  wechat: ['weixin.qq.com', 'wechat.qq.com', 'wechat.com', 'qpic.cn', 'qlogo.cn'],
}

function validateTarget(platform: ImPlatform, target: URL, protocol: 'https:' | 'wss:') {
  const allowed = platform === 'discord' && protocol === 'wss:' ? ['discord.gg'] : routes[platform]
  if (target.protocol !== protocol || target.username || target.password || target.port
    || !allowed.some(domain => target.hostname === domain || target.hostname.endsWith('.' + domain))) {
    throw new ImFailure('IM_UNAVAILABLE')
  }
}

function platformSocket(platform: ImPlatform, transport: ImTransport) {
  if (!transport.socket) return undefined
  const socket = transport.socket
  return function (url: string) {
    const connection = socket(url)
    if (platform === 'wecom' && !('on' in connection)) {
      Object.assign(connection, { on: (name: string, callback: (value: unknown) => void) => {
        connection.addEventListener(name, event => callback(name === 'message' ? (event as MessageEvent).data : event))
      } })
    }
    return connection
  } as unknown as new (url: string) => WebSocket
}

function attachments(incoming: PlatformMessage) {
  const result: ImAttachment[] = []
  for (const image of incoming.images ?? []) {
    const type = image.mediaType
    const extension = /^image\/(png|gif|jpeg|webp)$/u.exec(type)?.[1] ?? 'bin'
    result.push({ name: `image-${result.length + 1}.${extension}`, contentType: type, bytes: Buffer.from(image.data, 'base64') })
  }
  for (const file of incoming.files ?? []) {
    const name = file.name.split(/[\\/]/u).at(-1)
    result.push({ name: name && Buffer.byteLength(name) <= 256 && !hasControls(name) && name !== '.' && name !== '..' ? name : 'file',
      contentType: 'application/octet-stream', bytes: file.data })
  }
  return result
}

function normalize(platform: ImPlatform, fields: Record<string, string>, incoming: PlatformMessage, action: boolean, now: number) {
  const { chat, sender } = incoming
  if (!chat?.key || !sender?.id || !incoming.messageId) return
  if ((platform === 'qq' || platform === 'discord') && (!/^[\w.-]+$/u.test(chat.key) || chat.key === '.' || chat.key === '..')) return
  if (chat.kind === 'group' && !incoming.mentioned && !action || platform === 'wechat' && chat.kind !== 'direct') return
  if (platform === 'wechat' && fields.owner && fields.owner !== sender.id) return
  if (platform === 'feishu' && !incoming.tenantKey) return
  const files = action ? [] : attachments(incoming)
  const content = action ? incoming.data : incoming.text?.trim() || (files.length ? '[Attachment]' : '')
  const ready = files.filter(file => file.bytes.length && file.bytes.length <= maxProductAttachmentBytes).slice(0, 10)
  const text = ready.length === files.length ? content : `${content}\n[Some attachments exceeded the product limits and were omitted.]`
  const result: NativeImMessage | undefined = message(sender.id, chat.key, incoming.messageId, text)
  if (!result) return
  result.chatType = chat.kind
  if (incoming.ambient) result.addressing = 'ambient'
  if (chat.threadId) result.threadId = required(chat.threadId)
  if (incoming.tenantKey) result.tenantKey = required(incoming.tenantKey)
  if (platform === 'feishu') result.appId = required(fields.appId)
  if (action) result.actionId = incoming.id ? required(incoming.id) : digest(JSON.stringify([chat.key, incoming.messageId, sender.id, content]))
  const reply = incoming.replyTo ?? incoming.quote?.ids[0]
  if (reply) result.replyTo = required(reply)
  if (ready.length) result.attachments = ready
  if (platform === 'wechat' && incoming.contextToken) {
    result.contextToken = incoming.contextToken
    if (incoming.contextTime && Number.isFinite(incoming.contextTime)) result.contextTime = incoming.contextTime
  }
  if (platform === 'qq') result.replyUntil = now + 5 * 60_000
  return result
}

function failure(error: unknown) {
  const rejected = object(error)
  if (rejected.unknown || rejected.stopped) return new ImFailure('IM_SEND_UNKNOWN')
  if (rejected.permanent) return new ImFailure('IM_SEND_REJECTED')
  if (rejected.status === 429 || rejected.retryAfter) {
    return new ImFailure('IM_UNAVAILABLE', Math.max(1000, Math.min(300_000, Number(rejected.retryAfter) * 1000 || 5000)))
  }
  return new ImFailure('IM_SEND_UNKNOWN')
}

function errorCode(error: string | undefined) {
  if (/webhook or another program/iu.test(error ?? '')) return 'IM_WEBHOOK_CONFLICT'
  if (/missing_scope|permission|scope|intents|4014/iu.test(error ?? '')) return 'IM_SCOPE_DENIED'
  return 'IM_AUTH_FAILED'
}

export function platformConnection(platform: ImPlatform, credentials: Record<string, string>, transport: ImTransport): ImConnection {
  const adapter = adapters[platform === 'wechat' ? 'weixin' : platform]
  const fields = { ...credentials }
  if (platform === 'qq') fields.appSecret = required(credentials.clientSecret)
  if (platform === 'feishu') fields.domain = credentials.region ?? 'feishu'
  if (platform === 'wechat') fields.ilinkBotId = required(credentials.botId)
  if (platform === 'discord' || platform === 'telegram') fields.token = required(credentials.botToken)
  if (platform === 'telegram' && !/^\d{4,20}:[A-Za-z0-9_-]{20,128}$/u.test(fields.token ?? '')) throw new ImFailure('IM_AUTH_FAILED')
  const identity = fields.botId ?? fields.appId ?? fields.clientId
  const now = transport.now ?? Date.now
  const operation = new AsyncLocalStorage<AbortSignal>()
  let current: PlatformConnection | undefined
  return {
    account: identity ?? '',
    async receive(hooks, active) {
      const cursor = await hooks.cursor()
      active.throwIfAborted()
      const state: PlatformState = {}
      if (platform === 'telegram') state.offset = Number(cursor) || 0
      if (platform === 'wechat' && cursor) state.cursor = cursor
      let ready = Promise.resolve()
      const accept = async (event: PlatformMessage, action: boolean) => {
        await ready
        active.throwIfAborted()
        const normalized = normalize(platform, fields, event, action, now())
        if (normalized) await hooks.message(normalized)
      }
      const runtime = { get: () => state, set: async (patch: PlatformState) => {
        if (active.aborted) return
        const cursor = patch.offset ?? patch.cursor
        if (cursor !== undefined) await hooks.checkpoint(String(cursor))
        Object.assign(state, patch)
      } }
      const request: typeof fetch = async (target, options) => {
        const url = new URL(target instanceof Request ? target.url : target)
        validateTarget(platform, url, 'https:')
        const signals = [active, operation.getStore(), options?.signal].filter((signal): signal is AbortSignal => !!signal)
        const signal = AbortSignal.any(signals)
        signal.throwIfAborted()
        return (transport.fetch ?? fetch)(target, { ...options, signal, redirect: 'error' })
      }
      await new Promise<void>((resolve, reject) => {
        const stop = () => { current?.stop(); current = undefined; resolve() }
        active.addEventListener('abort', stop, { once: true })
        current = adapter.connect(fields, { fetch: request, runtime, WebSocket: platformSocket(platform, transport),
          checkSocket: url => validateTarget(platform, new URL(url), 'wss:') }, {
          onMessage: event => accept(event, false),
          onAction: event => accept(event, true),
          async onStatus(status) {
            if (active.aborted) return
            if (status.state === 'ready') {
              ready = ready.then(() => hooks.ready(status.account?.id ?? identity))
              await ready.catch(reject)
              return
            }
            await ready.catch(reject)
            if (active.aborted) return
            if (status.state === 'error') hooks.status?.('attention', errorCode(status.error))
            else hooks.status?.(status.state)
          },
        })
      })
    },
    async send(address, text, key, signal, options) {
      const channel = current
      if (!channel || signal.aborted) throw new ImFailure('IM_UNAVAILABLE')
      const chat = { key: platform === 'dingtalk' && address.chatType !== 'group' ? address.senderId : address.conversationId,
        kind: address.chatType ?? 'direct', messageId: address.messageId, deliveryKey: digest(key),
        ...(address.threadId ? { threadId: address.threadId } : {}), ...(address.contextToken ? { contextToken: address.contextToken } : {}),
        ...(options ? { offset: options.offset, confirmed: options.confirmed } : {}) }
      const media = options?.attachments ?? []
      const senders = media.map(file => {
        const image = file.contentType.startsWith('image/')
        const send = image ? channel.sendImage : channel.sendFile ?? (['slack', 'discord', 'feishu'].includes(platform) ? channel.sendImage : undefined)
        const limit = image ? adapter.imageMaxBytes ?? 20 * 1024 * 1024 : adapter.fileMaxBytes ?? 50 * 1024 * 1024
        if (!send || !file.bytes.length || file.bytes.length > limit) throw new ImFailure('IM_SEND_REJECTED')
        return () => send(chat, { name: file.name, data: file.bytes, mediaType: file.contentType, document: !image })
      })
      return operation.run(signal, async () => {
        try {
          const reply = text.trim() ? await channel.send(chat, { text, ...(options?.buttons?.length ? { buttons: options.buttons } : {}) }) : {}
          let receipt = id(reply.messageId)
          for (const [index, send] of senders.entries()) {
            if (index < (options?.attachmentsSent ?? 0)) continue
            signal.throwIfAborted()
            receipt = id((await send()).messageId)
            if (!receipt) throw new ImFailure('IM_SEND_UNKNOWN')
            await options?.mediaConfirmed(index, receipt)
          }
          if (!receipt && !options?.offset && platform !== 'dingtalk' && platform !== 'wecom') throw new ImFailure('IM_SEND_UNKNOWN')
          return receipt || chat.deliveryKey
        } catch (error) { throw error instanceof ImFailure ? error : failure(error) }
      })
    },
    stop() { current?.stop(); current = undefined },
  }
}
