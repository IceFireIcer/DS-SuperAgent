import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { FileUploads } from '@deepseek-ai/dsh-client-file-upload'
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller'
import type { TerminalController } from '@deepseek-ai/dsh-api-terminal-controller'
import type { SessionAddress, SessionAssistantStreamAttempt, SessionAssistantStreamFrame, SessionCancelRequest, SessionControlFrame,
  SessionFollowFrame, SessionFollowRequest, SessionHistoryRecord, SessionListRequest,
  SessionPageRequest, SessionPromptRequest, SessionProjectionsRequest,
  SessionCreateRequest, SessionCreateValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ClassicSessionAccess, type ClassicWorkspaces } from './classic-session.js'
import type { MainBinding } from './main-conversation.js'
import { mainSourceText } from './main-source-text.js'
import { CoreError } from './model.js'
import type { ProductHost } from './product-host.js'
import type { MainTerminals } from './main-terminal.js'
import { maxProductAttachmentBytes } from './environment-assets.js'

type SessionReads = Pick<SessionController, 'list' | 'events' | 'follow' | 'control' | 'projections'>

export const name = 'superagent-session-reader'
export const inject = ['sessionController']

export function apply(context: Context) {
  context.provide('superagentSessionReader', context.get('sessionController'))
  context.inject(['terminalController'], scope => {
    scope.provide('superagentNativeTerminals', scope.get('terminalController'))
  })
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
  const source = event.data.source
  const relay = source && typeof source === 'object' && !Array.isArray(source) && source.kind === 'superagent-relay'
    && source.form === 'relay' && source.sender === 'router' && /^main-update:[a-f0-9]{64}:\d+$/u.test(id)
  return { type: 'event', event: { type: 'superagent/internal-input', seq: event.seq, time: event.time, ignorable: true,
    data: relay ? { workReplyId: `reply:${id}` } : {} } }
}

function receiveMainFrames(controller: SessionReads, request: SessionFollowRequest, signal: AbortSignal) {
  const lifetime = new AbortController()
  const combined = AbortSignal.any([signal, lifetime.signal])
  let receiving: Promise<void>
  return new ReadableStream<SessionFollowFrame | null>({
    start(output) {
      // Drain DSH before authorization or transport backpressure lets a resumed Session's
      // history catch-up overtake its queued assistant frames.
      receiving = (async () => {
        const poll = setInterval(() => {
          if (!combined.aborted && (output.desiredSize ?? 0) > 0) output.enqueue(null)
        }, 500)
        try {
          for await (const frame of controller.follow(request, combined)) output.enqueue(frame)
          output.close()
        } catch (error) { output.error(error) }
        finally { clearInterval(poll) }
      })()
    },
    async cancel() {
      lifetime.abort()
      await receiving
    },
  })
}

// Overlay the logical name on public DSH projections without appending events to a shared Session.
function withMainTitle<T extends { values: object }>(projection: T, title: string | null | undefined) {
  return title === undefined ? projection : { ...projection, values: { ...projection.values, title } }
}

type MainSessionReadBinding = MainBinding & {
  title?: string | null
  mainSessionMode: 'native' | 'product-history'; readableSessionId?: string; readableThroughSeq?: number
}
interface MainReadTarget { sessionId: SessionId; throughSeq?: number; title?: string | null }

function readableMainSession(binding: MainSessionReadBinding): MainReadTarget | undefined {
  if (binding.mainSessionMode === 'native') return { sessionId: SessionId(binding.mainSessionId),
    ...(binding.title === undefined ? {} : { title: binding.title }),
    ...(binding.readableThroughSeq === undefined ? {} : { throughSeq: binding.readableThroughSeq }) }
  if (binding.readableSessionId && binding.readableThroughSeq !== undefined) {
    return { sessionId: SessionId(binding.readableSessionId), throughSeq: binding.readableThroughSeq }
  }
}

function sameTarget(left: MainReadTarget, right: MainReadTarget | undefined) {
  return left.sessionId === right?.sessionId && left.throughSeq === right.throughSeq
}

async function* inheritedMainFrames(controller: SessionReads, request: SessionFollowRequest, signal: AbortSignal,
  throughSeq: number): AsyncGenerator<SessionFollowFrame | null> {
  const { address, assistantStream, ...window } = request
  let header
  for await (const frame of controller.follow({ address }, signal)) {
    if (frame.type === 'snapshot') header = frame.header
    break
  }
  if (!header) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'The prior Main Session is unavailable.')
  const page = await controller.events({ address, ...window, throughSeq }, signal)
  yield { type: 'snapshot', header, ...page, projections: { asOfSeq: page.cursor, values: {} },
    ...(assistantStream ? { assistantStream: { revision: 0 } } : {}) }
  while (!signal.aborted) {
    await delay(500, undefined, { signal })
    yield null
  }
}

interface MainFollowState {
  cursor: number | undefined
  revision: number
  attempt: Pick<SessionAssistantStreamAttempt, 'attemptId' | 'nextIndex'> | undefined
}

function mainAssistantFrame(state: MainFollowState, frame: SessionAssistantStreamFrame): SessionFollowFrame | undefined {
  if (frame.type !== 'start' && frame.attemptId !== state.attempt?.attemptId) return undefined
  state.attempt = frame.type === 'end' ? undefined : {
    attemptId: frame.attemptId, nextIndex: frame.type === 'start' ? 0 : frame.index + 1,
  }
  return { type: 'assistant-stream', frame: { ...frame, revision: ++state.revision } }
}

async function* rolloverRecords(controller: SessionReads, address: SessionAddress, signal: AbortSignal,
  snapshot: Extract<SessionFollowFrame, { type: 'snapshot' }>, cursor: number) {
  const pages = [snapshot.records]
  let beforeSeq = snapshot.records[0]?.event.seq ?? snapshot.cursor + 1
  let more = snapshot.hasMore
  while (more && beforeSeq > cursor + 1) {
    const page = await controller.events({ address, throughSeq: snapshot.cursor, beforeSeq }, signal)
    const first = page.records[0]?.event.seq
    if (first === undefined || first >= beforeSeq) {
      throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'Reopen this conversation to restore its Main Session history.')
    }
    pages.push(page.records)
    beforeSeq = first
    more = page.hasMore
  }
  for (const page of pages.reverse()) {
    for (const record of page) if (record.event.seq > cursor) yield record
  }
}

async function* followMainGeneration(controller: SessionReads, request: SessionFollowRequest, signal: AbortSignal,
  state: MainFollowState, target: MainReadTarget, currentSession: () => Promise<MainReadTarget | undefined>):
  AsyncGenerator<SessionFollowFrame, MainReadTarget | undefined> {
  const { address } = request
  const frames = target.throughSeq === undefined ? receiveMainFrames(controller, request, signal)
    : inheritedMainFrames(controller, request, signal, target.throughSeq)
  for await (const frame of frames) {
    const live = await currentSession()
    if (signal.aborted || !live) return undefined
    if (!sameTarget(target, live)) return live
    if (!frame) continue
    if (frame.type === 'snapshot') {
      if (state.cursor === undefined) {
        state.cursor = Number.isSafeInteger(frame.cursor) ? frame.cursor : -1
        state.revision = frame.assistantStream?.revision ?? 0
        state.attempt = frame.assistantStream?.activeAttempt
        yield { ...frame, records: frame.records.map(mainHistoryRecord),
          ...(target.title !== undefined && frame.projections ? { projections: withMainTitle(frame.projections, target.title) } : {}) }
        continue
      }
      if (state.attempt) {
        yield { type: 'assistant-stream', frame: { type: 'end', revision: ++state.revision, attemptId: state.attempt.attemptId,
          index: state.attempt.nextIndex, outcome: { kind: 'abandoned' } } }
        state.attempt = undefined
      }
      for await (const record of rolloverRecords(controller, address, signal, frame, state.cursor)) {
        const current = await currentSession()
        if (signal.aborted || !sameTarget(target, current)) return current
        state.cursor = record.event.seq
        yield mainHistoryRecord(record)
      }
    } else if (frame.type === 'event') {
      if (state.cursor !== undefined && frame.event.seq <= state.cursor) continue
      state.cursor = frame.event.seq
      yield mainHistoryRecord(frame)
    } else {
      const streamed = mainAssistantFrame(state, frame.frame)
      if (streamed) yield streamed
    }
  }
  const live = await currentSession()
  return sameTarget(target, live) ? undefined : live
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
  context.inject(['superagentNativeTerminals', 'superagentMainTerminals'], scope => {
    const manager = scope.get('superagentMainTerminals') as MainTerminals
    manager.createController(scope, scope.get('superagentNativeTerminals') as TerminalController)
  })
  return context.inject(desktop ? ['superagentSessionReader', 'connection', 'workspaceRegistry'] : ['superagentSessionReader'], scope => {
    const controller = scope.get('superagentSessionReader') as SessionReads
    const connection = scope.get('connection') as { browserPeer?: object; allowsRemoteAuthorities?: boolean } | undefined
    const workspaces = scope.get('workspaceRegistry') as ClassicWorkspaces | undefined
    const classic = desktop && connection?.browserPeer && connection.allowsRemoteAuthorities === false && workspaces
      ? new ClassicSessionAccess(host, workspaces) : undefined
    if (classic) {
      scope.provide('superagentClassicSession', classic)
      scope.effect(() => () => classic.revoke())
    }
    const current = async () => await host.dispatch('open') as MainBinding & { mainSessionMode: 'native' | 'product-history' }
    const mainBindingFor = async (sessionId: string, instanceId?: string, withTitle = false) => await host.dispatch('main-session-read', {
      instanceId: instanceId ?? (await current()).instanceId, sessionId, ...(withTitle ? { withTitle: true } : {}),
    }) as MainSessionReadBinding | undefined
    const classicFor = (context: Context) => classic?.forPeer(context.invocation?.peer)
    const checkMain = async (context: Context, sessionId: SessionId, action: 'Read' | 'Send' | 'Stop', withTitle = false) => {
      requireOwner(context)
      const active = classicFor(context)
      const instanceId = active ? await classic!.assertActiveWorkspace(context.invocation?.peer) : undefined
      const binding = await mainBindingFor(sessionId, instanceId, withTitle).catch(error => {
        if (error instanceof CoreError) throw error
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
      })
      active?.signal.throwIfAborted()
      if (!binding || active && !active.mainIds.has(binding.mainId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
      const readable = readableMainSession(binding)
      if (!readable || action !== 'Read' && binding.mainSessionMode !== 'native') {
        throw new CoreError('MAIN_SESSION_REQUIRES_PRODUCT_HISTORY', `${action} this Main conversation through product history.`)
      }
      return { binding, active, target: readable }
    }
    const visibleSessions = async (instanceId: string, allowed?: ReadonlySet<string>) => {
      const { items } = await host.dispatch('main-sessions', { instanceId }) as { items: { sessionId: string; mainId: string; title?: string; titleSource?: string; errorCode?: string }[] }
      return new Map(items.filter(item => !item.errorCode && (!allowed || allowed.has(item.mainId)))
        .map(item => [item.sessionId, item.titleSource === 'placeholder' ? null : item.title]))
    }
    class MainSessionReader extends TypertRemoteService implements SessionReads, Pick<SessionController, 'create' | 'prompt'> {
      constructor() {
        super(scope, 'sessionController', { namespace: 'session' })
      }

      async list(request: SessionListRequest, signal: AbortSignal) {
        requireOwner(this.ctx)
        const active = classicFor(this.ctx)
        const instanceId = active ? await classic!.assertActiveWorkspace(this.ctx.invocation?.peer) : (await current()).instanceId
        const visible = await visibleSessions(instanceId, active?.mainIds)
        if (!visible.size) return { items: [] }
        const { items } = await controller.list(request, active ? AbortSignal.any([signal, active.signal]) : signal)
        return { items: items.filter(item => visible.has(item.sessionId)).map(item => {
          const title = visible.get(item.sessionId)
          if (title === undefined) return item
          const hints = item.projections ?? { kind: 'cached' as const, asOfSeq: -1, values: {} }
          return { ...item, projections: withMainTitle(hints, title) }
        }) }
      }

      async events(request: SessionPageRequest, signal: AbortSignal) {
        if (request.address.kind !== 'session') throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
        const { active, target: { sessionId, throughSeq } } = await checkMain(this.ctx, request.address.sessionId, 'Read')
        const page = await controller.events({ ...request, address: { kind: 'session', sessionId },
          ...(throughSeq === undefined ? {} : { throughSeq: Math.min(throughSeq, request.throughSeq ?? throughSeq) }) },
        active ? AbortSignal.any([signal, active.signal]) : signal)
        return { ...page, records: page.records.map(mainHistoryRecord) }
      }

      async *follow({ activate, ...request }: SessionFollowRequest, signal: AbortSignal): AsyncGenerator<SessionFollowFrame> {
        void activate
        if (request.address.kind !== 'session') throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
        const original = request.address.sessionId
        const { binding, active, target } = await checkMain(this.ctx, original, 'Read', true)
        const { instanceId, mainId, conversationId, routerSessionId } = binding
        const lifetime = active ? AbortSignal.any([signal, active.signal]) : signal
        const currentSession = async () => {
          const live = await mainBindingFor(original, instanceId).catch(() => undefined)
          if (!live || active && !active.mainIds.has(mainId) || live.instanceId !== instanceId || live.mainId !== mainId || live.conversationId !== conversationId
            || live.routerSessionId !== routerSessionId) return undefined
          return readableMainSession(live)
        }
        const state: MainFollowState = { cursor: undefined, revision: 0, attempt: undefined }
        let next: MainReadTarget | undefined = target
        while (next && !lifetime.aborted) {
          const reading: MainReadTarget = next
          const address: SessionAddress = { kind: 'session', sessionId: reading.sessionId }
          try {
            next = yield* followMainGeneration(controller, { ...request, address }, lifetime, state, reading, currentSession)
          } catch (error) {
            if (lifetime.aborted) return
            const live = await currentSession()
            if (!live || sameTarget(reading, live)) throw error
            next = live
          }
        }
      }

      async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
        requireOwner(this.ctx)
        for await (const frame of controller.control(signal)) {
          const active = classicFor(this.ctx)
          if (frame.type === 'baseline') {
            const visible = await visibleSessions((await current()).instanceId, active?.mainIds)
            const projections = Object.fromEntries(Object.entries(frame.value.projections)
              .filter(([sessionId]) => visible.has(sessionId))
              .map(([sessionId, projection]) => [sessionId, withMainTitle(projection, visible.get(sessionId))]))
            yield { type: 'baseline', value: { projections } }
          } else {
            const containsTitle = frame.changes?.some(change => change.key === 'title')
            const main = await mainBindingFor(frame.sessionId, undefined, containsTitle)
            if (main?.mainSessionMode === 'native' && main.mainSessionId === frame.sessionId && main.readableThroughSeq === undefined
              && (!active || active.mainIds.has(main.mainId))) {
              const title = main.title
              yield title === undefined ? frame : { ...frame,
                changes: frame.changes.map(change => change.key === 'title' ? { ...change, val: title } : change) }
            }
          }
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

      async projections(request: SessionProjectionsRequest, signal: AbortSignal) {
        const { active, target } = await checkMain(this.ctx, request.sessionId, 'Read', true)
        if (!active) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Native projections require Classic Agent mode.')
        if (target.throughSeq !== undefined) return null
        const projection = await controller.projections({ ...request, sessionId: target.sessionId }, AbortSignal.any([signal, active.signal]))
        return projection && withMainTitle(projection, target.title)
      }
    }
    new MainSessionReader()
  })
}
