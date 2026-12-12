import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { FileUploads } from '@deepseek-ai/dsh-client-file-upload'
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller'
import type { SessionAddress, SessionCancelRequest, SessionControlFrame, SessionFollowFrame, SessionFollowRequest, SessionHistoryRecord, SessionListRequest,
  SessionPageRequest, SessionPromptRequest, SessionProjectionsRequest,
  SessionCreateRequest, SessionCreateValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ClassicSessionAccess, type ClassicWorkspaces } from './classic-session.js'
import type { MainBinding } from './main-conversation.js'
import { mainSourceText } from './main-source-text.js'
import { CoreError } from './model.js'
import type { ProductHost } from './product-host.js'
import { maxProductAttachmentBytes } from './environment-assets.js'

type SessionReads = Pick<SessionController, 'list' | 'events' | 'follow' | 'control' | 'create'>

export const name = 'superagent-session-reader'
export const inject = ['sessionController']

export function apply(context: Context) {
  context.provide('superagentSessionReader', context.get('sessionController'))
}

function requireOwner(context: Context) {
  const invocation = context.invocation
  if (invocation && invocation.peer.principal.kind !== 'owner') {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the Host owner can read the native Main Session.')
  }
}

function mainHistoryRecord(record: SessionHistoryRecord): SessionHistoryRecord {
  const { event } = record
  if (event.type !== 'user/message' || !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) return record
  const id = event.data.id
  if (typeof id !== 'string') return record
  if (id.startsWith('main-source-message:')) {
    // The persisted handoff includes routing instructions followed by the source envelope. Present the original message and attachments.
    const content = event.data.content
    if (Array.isArray(content)) {
      const first = content[0]
      if (first && typeof first === 'object' && !Array.isArray(first) && typeof first.text === 'string') {
        const text = mainSourceText(first.text)
        if (text !== undefined) {
          return { ...record, event: { ...event, data: { ...event.data, content: [{ type: 'text', text }, ...content.slice(1)] } } }
        }
      }
    }
  } else if (!/^(?:main-update|main-continue|main-source-recovery):/u.test(id)) return record
  // Native clients resume by sequence. An ignorable event keeps that position without presenting the model's private input.
  return { type: 'event', event: { type: 'superagent/internal-input', seq: event.seq, time: event.time, ignorable: true, data: {} } }
}

function receiveMainFrames(controller: SessionReads, request: SessionFollowRequest, signal: AbortSignal) {
  const lifetime = new AbortController()
  const combined = AbortSignal.any([signal, lifetime.signal])
  let receiving: Promise<void>
  return new ReadableStream<SessionFollowFrame>({
    start(output) {
      // Drain DSH before authorization or transport backpressure lets a resumed Session's
      // history catch-up overtake its queued assistant frames.
      receiving = (async () => {
        try {
          for await (const frame of controller.follow(request, combined)) output.enqueue(frame)
          output.close()
        } catch (error) { output.error(error) }
      })()
    },
    async cancel() {
      lifetime.abort()
      await receiving
    },
  })
}

async function readMainAttachment(data: AsyncIterable<Uint8Array>, signal: AbortSignal) {
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of data) {
    signal.throwIfAborted()
    bytes += chunk.byteLength
    if (bytes > maxProductAttachmentBytes) {
      throw new CoreError('INVALID_INPUT', 'A Main attachment exceeds the product file limit.')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes)
}

interface MainPromptAttachment {
  kind: 'file' | 'image'
  name: string
  data: string
  mediaType?: string
}

async function resolveMainPromptAttachment(scope: Context, sessionId: SessionId,
  part: Exclude<SessionPromptRequest['content'][number], { type: 'text' }>, signal: AbortSignal): Promise<MainPromptAttachment> {
  if (part.type === 'image') return { kind: 'image', name: part.name ?? 'image', data: part.data, mediaType: part.mediaType }
  const agents = scope.get('agents') as { get(sessionId: SessionId): Agent | undefined } | undefined
  const uploads = scope.get('fileUploads') as FileUploads | undefined
  const attachmentStore = scope.get('attachments') as AttachmentStore | undefined
  const agent = agents?.get(sessionId)
  const staged = agent && uploads?.resolve(agent, part.receiptId)
  if (!staged || !attachmentStore) {
    throw new CoreError('ATTACHMENT_UNAVAILABLE', 'The native Main attachment is no longer available.')
  }
  if (staged.type === 'image') {
    const image = await attachmentStore.readImage(staged.attachment, signal)
    return { kind: 'image', name: image.ref.name ?? 'image', data: Buffer.from(image.data).toString('base64'),
      mediaType: image.ref.mediaType }
  }
  if (staged.attachment.bytes > maxProductAttachmentBytes) {
    throw new CoreError('INVALID_INPUT', 'A Main attachment exceeds the product file limit.')
  }
  const file = await readMainAttachment(attachmentStore.readFileStream(staged.attachment, signal), signal)
  if (file.byteLength !== staged.attachment.bytes) {
    throw new CoreError('ATTACHMENT_CORRUPT', 'The native Main attachment changed while it was being read.')
  }
  return { kind: 'file', name: staged.attachment.name, data: file.toString('base64') }
}

async function uploadMainPromptAttachments(scope: Context, host: ProductHost, binding: MainBinding,
  sessionId: SessionId, commandId: string, content: SessionPromptRequest['content'], signal: AbortSignal) {
  const parts = content.filter(part => part.type !== 'text')
  if (!parts.length) return undefined
  const directory = await host.dispatch('directory-options', { instanceId: binding.instanceId }) as {
    default?: { environmentId?: string | null }
  }
  const environmentId = directory.default?.environmentId
  if (!environmentId) throw new CoreError('UNAVAILABLE', 'Choose a Main work directory before sending attachments.')
  const attachments: string[] = []
  for (const [index, part] of parts.entries()) {
    signal.throwIfAborted()
    const attachment = await resolveMainPromptAttachment(scope, sessionId, part, signal)
    const uploaded = await host.dispatch('attachment-upload', { instanceId: binding.instanceId,
      commandId: `${commandId}-attachment-${index}`, environmentId, ...attachment }) as { id: string }
    attachments.push(uploaded.id)
  }
  return { environmentId, attachments }
}

export function exposeMainSession(context: Context, host: ProductHost, desktop = false) {
  return context.inject(desktop ? ['superagentSessionReader', 'connection', 'workspaceRegistry'] : ['superagentSessionReader'], scope => {
    const controller = scope.get('superagentSessionReader') as SessionController
    const connection = scope.get('connection') as { browserPeer?: object; allowsRemoteAuthorities?: boolean } | undefined
    const workspaces = scope.get('workspaceRegistry') as ClassicWorkspaces | undefined
    const classic = desktop && connection?.browserPeer && connection.allowsRemoteAuthorities === false && workspaces
      ? new ClassicSessionAccess(host, workspaces) : undefined
    if (classic) {
      scope.provide('superagentClassicSession', classic)
      scope.effect(() => () => classic.revoke())
    }
    const current = async () => await host.dispatch('open') as MainBinding & { mainSessionMode: 'native' | 'product-history' }
    const mainBindingFor = async (sessionId: string) => await host.dispatch('main-session-read', {
      instanceId: (await current()).instanceId, sessionId,
    }) as MainBinding & { mainSessionMode: 'native' | 'product-history' } | undefined
    const classicFor = (context: Context) => classic?.forPeer(context.invocation?.peer)
    const checkMain = async (context: Context, sessionId: SessionId, action: 'Read' | 'Send' | 'Stop') => {
      requireOwner(context)
      const active = classicFor(context)
      if (active) {
        await classic!.assertActiveWorkspace(context.invocation?.peer)
        if (!active.sessions.has(sessionId)) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions in the authorized workspace are available.')
        }
      }
      const binding = await mainBindingFor(sessionId).catch(error => {
        if (error instanceof CoreError) throw error
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
      })
      active?.signal.throwIfAborted()
      if (!binding) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
      if (binding.mainSessionMode !== 'native') {
        throw new CoreError('MAIN_SESSION_REQUIRES_PRODUCT_HISTORY', `${action} this Main conversation through product history.`)
      }
      return { binding, active }
    }
    const check = async (context: Context, address: SessionAddress) => {
      if (address.kind !== 'session') throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
      const { binding } = await checkMain(context, address.sessionId, 'Read')
      return SessionId(binding.mainSessionId)
    }
    class MainSessionReader extends TypertRemoteService implements SessionReads {
      constructor() {
        super(scope, 'sessionController', { namespace: 'session' })
      }

      async list(request: SessionListRequest, signal: AbortSignal) {
        requireOwner(this.ctx)
        const active = classicFor(this.ctx)
        if (active) {
          await classic!.assertActiveWorkspace(this.ctx.invocation?.peer)
          const { items } = await controller.list(request, AbortSignal.any([signal, active.signal]))
          return { items: items.filter(item => active.sessions.has(item.sessionId)) }
        }
        const { instanceId } = await current()
        const product = await host.dispatch('main-sessions', { instanceId }) as {
          items: { sessionId: string }[] }
        const visible = new Set(product.items.map(item => item.sessionId))
        if (!visible.size) return { items: [] }
        const { items } = await controller.list(request, signal)
        return { items: items.filter(item => visible.has(item.sessionId)) }
      }

      async events(request: SessionPageRequest, signal: AbortSignal) {
        requireOwner(this.ctx)
        const active = classicFor(this.ctx)
        const sessionId = await check(this.ctx, request.address)
        const page = await controller.events({ ...request, address: { kind: 'session', sessionId } },
          active ? AbortSignal.any([signal, active.signal]) : signal)
        return { ...page, records: page.records.map(mainHistoryRecord) }
      }

      async *follow({ activate, ...request }: SessionFollowRequest, signal: AbortSignal) {
        requireOwner(this.ctx)
        void activate
        const active = classicFor(this.ctx)
        const sessionId = await check(this.ctx, request.address)
        const lifetime = active ? AbortSignal.any([signal, active.signal]) : signal
        for await (const frame of receiveMainFrames(controller, { ...request, address: { kind: 'session', sessionId } }, lifetime)) {
          const binding = await current()
          const live = sessionId === binding.mainSessionId ? binding
            : await host.dispatch('main-session-read', { instanceId: binding.instanceId, sessionId })
              .catch(() => undefined) as MainBinding & { mainSessionMode: 'native' | 'product-history' } | undefined
          if (!live || live.mainSessionMode !== 'native' || live.mainSessionId !== sessionId) return
          if (frame.type === 'snapshot') yield { ...frame, records: frame.records.map(mainHistoryRecord) }
          else yield frame.type === 'event' ? mainHistoryRecord(frame) : frame
        }
      }

      async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
        requireOwner(this.ctx)
        for await (const frame of controller.control(signal)) {
          const active = classicFor(this.ctx)
          let visible: Set<string>
          if (active) visible = active.sessions
          else {
            const { instanceId } = await current()
            if (frame.type !== 'baseline') {
              const main = await host.dispatch('main-session-read', { instanceId, sessionId: frame.sessionId }) as
                MainBinding & { mainSessionMode: string } | undefined
              if (main?.mainSessionMode === 'native' && main.mainSessionId === frame.sessionId) yield frame
              continue
            }
            const product = await host.dispatch('main-sessions', { instanceId }) as { items: { sessionId: string }[] }
            visible = new Set(product.items.map(item => item.sessionId))
          }
          if (frame.type === 'baseline') {
            const projections = Object.fromEntries(Object.entries(frame.value.projections)
              .filter(([sessionId]) => visible.has(sessionId)))
            yield { type: 'baseline', value: { projections } }
          } else if (visible.has(frame.sessionId)) yield frame
        }
      }

      async create(request: SessionCreateRequest): Promise<SessionCreateValue> {
        requireOwner(this.ctx)
        const access = classic
        if (access && classicFor(this.ctx)) return access.create(this.ctx.invocation?.peer, request)
        if (request.sessionId !== undefined) {
          const binding = await host.dispatch('main-session-adopt', { instanceId: (await current()).instanceId, sessionId: request.sessionId }) as MainBinding
          return { sessionId: SessionId(binding.mainSessionId) }
        }
        const created = await host.dispatch('main-conversation-create', { instanceId: (await current()).instanceId }) as {
          binding: MainBinding & { mainSessionMode: 'native' | 'product-history' } }
        return { sessionId: SessionId(created.binding.mainSessionId) }
      }

      async prompt(request: SessionPromptRequest, signal: AbortSignal) {
        const { binding, active } = await checkMain(this.ctx, request.sessionId, 'Send')
        const lifetime = active ? AbortSignal.any([signal, active.signal]) : signal
        lifetime.throwIfAborted()
        const text = request.content.map(part => part.type === 'text' ? part.text : '').join('\n')
        const commandId = `native-main-${createHash('sha256').update(JSON.stringify([
          request.sessionId, request.requestId,
        ])).digest('hex')}`
        const uploads = await uploadMainPromptAttachments(scope, host, binding, request.sessionId, commandId,
          request.content, lifetime)
        lifetime.throwIfAborted()
        return host.dispatch('session-main-send', { instanceId: binding.instanceId, sessionId: request.sessionId,
          commandId, nativeRequestId: request.requestId, text,
          mode: request.mode,
          ...(uploads?.environmentId ? { environmentId: uploads.environmentId } : {}),
          ...(uploads?.attachments ? { attachments: uploads.attachments } : {}) }) as Promise<{ accepted: true }>
      }

      async cancel(request: SessionCancelRequest) {
        const { binding } = await checkMain(this.ctx, request.sessionId, 'Stop')
        await host.dispatch('session-main-stop', { instanceId: binding.instanceId, sessionId: request.sessionId })
        return { accepted: true as const }
      }

      async updateQueue() {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Main inputs must use the product command queue.')
      }

      async rename() {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Classic Agent mode cannot rename Main conversations.')
      }

      async selectModel() {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Main model selection is managed by the product settings.')
      }

      modelCatalog() {
        if (!classicFor(this.ctx)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The native model catalog requires Classic Agent mode.')
        return controller.modelCatalog()
      }

      async projections(request: SessionProjectionsRequest, signal: AbortSignal) {
        const { active, binding } = await checkMain(this.ctx, request.sessionId, 'Read')
        if (!active) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Native projections require Classic Agent mode.')
        return controller.projections({ ...request, sessionId: SessionId(binding.mainSessionId) }, AbortSignal.any([signal, active.signal]))
      }
    }
    new MainSessionReader()
  })
}
