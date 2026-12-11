import type { Context } from '@deepseek-ai/cordis'
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller'
import type { SessionAddress, SessionCancelRequest, SessionControlFrame, SessionFollowFrame, SessionFollowRequest, SessionHistoryRecord, SessionListRequest,
  SessionPageRequest, SessionPromptRequest, SessionProjectionsRequest, SessionRenameRequest, SessionSelectModelRequest,
  SessionCreateRequest, SessionCreateValue, SessionUpdateQueueRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ClassicSessionAccess, type ClassicWorkspaces } from './classic-session.js'
import type { MainBinding } from './main-conversation.js'
import { mainSourceText } from './main-source-text.js'
import { CoreError } from './model.js'
import type { ProductHost } from './product-host.js'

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

export function exposeMainSession(context: Context, host: ProductHost, desktop = false) {
  return context.inject(desktop ? ['superagentSessionReader', 'connection', 'workspaceRegistry'] : ['superagentSessionReader'], scope => {
    const controller = scope.get('superagentSessionReader') as SessionController
    const connection = scope.get('connection') as { browserPeer?: object; allowsRemoteAuthorities?: boolean } | undefined
    const workspaces = scope.get('workspaceRegistry') as ClassicWorkspaces | undefined
    const classic = desktop && connection?.browserPeer && connection.allowsRemoteAuthorities === false && workspaces
      ? new ClassicSessionAccess(host, controller, workspaces, sessionId => {
        const agent = scope.get('agents')?.get(sessionId)
        const selection = agent?.model.current()
        if (selection) agent?.model.select(selection)
      }) : undefined
    if (classic) {
      scope.provide('superagentClassicSession', classic)
      scope.effect(() => () => classic.revoke())
    }
    const current = async () => await host.dispatch('open') as MainBinding & { mainSessionMode: 'native' | 'product-history' }
    const classicFor = (context: Context) => classic?.forPeer(context.invocation?.peer)
    const requireClassic = (context: Context, sessionId: SessionId) => {
      const active = classicFor(context)
      if (!active?.sessions.has(sessionId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Native commands require an active Classic Agent session.')
      return active
    }
    const check = async (address: SessionAddress) => {
      if (address.kind !== 'session') throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
      const binding = await host.dispatch('main-session-read', { instanceId: (await current()).instanceId,
        sessionId: address.sessionId }).catch(error => {
        if (error instanceof CoreError) throw error
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
      }) as MainBinding & { mainSessionMode: 'native' | 'product-history' } | undefined
      if (!binding) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions are available.')
      if (binding.mainSessionMode !== 'native') {
        throw new CoreError('MAIN_SESSION_REQUIRES_PRODUCT_HISTORY', 'Read this Main conversation through product history.')
      }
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
        if (active) {
          if (request.address.kind !== 'session' || !active.sessions.has(request.address.sessionId)) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the active Classic Agent session is available.')
          }
          return controller.events(request, AbortSignal.any([signal, active.signal]))
        }
        const sessionId = await check(request.address)
        const page = await controller.events({ ...request, address: { kind: 'session', sessionId } }, signal)
        return { ...page, records: page.records.map(mainHistoryRecord) }
      }

      async *follow({ activate, ...request }: SessionFollowRequest, signal: AbortSignal) {
        requireOwner(this.ctx)
        const active = classicFor(this.ctx)
        if (active) {
          if (request.address.kind !== 'session' || !active.sessions.has(request.address.sessionId)) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the active Classic Agent session is available.')
          }
          yield* controller.follow({ ...request, ...(activate === undefined ? {} : { activate }) }, AbortSignal.any([signal, active.signal]))
          return
        }
        const sessionId = await check(request.address)
        for await (const frame of receiveMainFrames(controller, { ...request, address: { kind: 'session', sessionId } }, signal)) {
          const binding = await current()
          if (classicFor(this.ctx)) return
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
        const access = classic
        if (access && classicFor(this.ctx)) return access.create(this.ctx.invocation?.peer, request)
        const peer = this.ctx.invocation?.peer
        if (peer && peer.principal.kind !== 'owner') {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the Host owner can create a Main conversation.')
        }
        if (request.sessionId !== undefined) {
          const binding = await host.dispatch('main-session-adopt', { instanceId: (await current()).instanceId, sessionId: request.sessionId }) as MainBinding
          return { sessionId: SessionId(binding.mainSessionId) }
        }
        const created = await host.dispatch('main-conversation-create', { instanceId: (await current()).instanceId }) as {
          binding: MainBinding & { mainSessionMode: 'native' | 'product-history' } }
        return { sessionId: SessionId(created.binding.mainSessionId) }
      }

      async prompt(request: SessionPromptRequest, signal: AbortSignal) {
        const { signal: lifetime } = requireClassic(this.ctx, request.sessionId)
        return controller.prompt(request, AbortSignal.any([signal, lifetime]))
      }

      cancel(request: SessionCancelRequest) {
        requireClassic(this.ctx, request.sessionId)
        return controller.cancel(request)
      }

      updateQueue(request: SessionUpdateQueueRequest) {
        requireClassic(this.ctx, request.sessionId)
        return controller.updateQueue(request)
      }

      rename(request: SessionRenameRequest) {
        requireClassic(this.ctx, request.sessionId)
        return controller.rename(request)
      }

      async selectModel(request: SessionSelectModelRequest) {
        const { signal } = requireClassic(this.ctx, request.sessionId)
        const selection = { provider: request.provider, model: request.model,
          ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(request.reasoningEffort) }) }
        const llm = scope.get('llm')
        const catalog = await controller.modelCatalog()
        const model = catalog.groups.find(group => group.id === selection.provider)?.models.find(entry => entry.id === selection.model)
        if (!llm || !model || (selection.reasoningEffort && !model.reasoning?.efforts.some(effort => effort.id === selection.reasoningEffort))) {
          throw new CoreError('CLASSIC_UNAVAILABLE', 'Choose a model and reasoning effort that are available to Classic Agent.')
        }
        await llm.resolveCallConfig(selection)
        signal.throwIfAborted()
        const agent = scope.get('agents')?.get(request.sessionId)
        if (!agent) throw new CoreError('CLASSIC_UNAVAILABLE', 'Continue this Classic Agent session before changing its model.')
        agent.model.select(selection)
        return { selected: selection }
      }

      modelCatalog() {
        if (!classicFor(this.ctx)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The native model catalog requires Classic Agent mode.')
        return controller.modelCatalog()
      }

      projections(request: SessionProjectionsRequest, signal: AbortSignal) {
        const { signal: lifetime } = requireClassic(this.ctx, request.sessionId)
        return controller.projections(request, AbortSignal.any([signal, lifetime]))
      }
    }
    new MainSessionReader()
  })
}
