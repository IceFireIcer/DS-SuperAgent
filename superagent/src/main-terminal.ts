import { realpath, stat } from 'node:fs/promises'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { TerminalController, TerminalCreateRequest, TerminalShell, WebTerminalId, WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type { TypertGateway } from '@deepseek-ai/dsh-api-gateway'
import { SessionId } from '@deepseek-ai/dsh-session'
import { TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { ClassicSessionAccess } from './classic-session.js'
import type { NativeSessions } from './native-sessions.js'
import { CoreError } from './model.js'

type Access = (id: SessionId) => Promise<{ mainId: string; root: string }>
type Session = { handle: AgentHandle; peer: PeerScope; detach: () => void; terminals: TerminalController;
  holds: Map<WebTerminalId, AbortController>; root: string }
const methods = ['environment', 'shells', 'create', 'rename', 'handBack', 'list', 'close']
const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'Open a current Main conversation as the local owner with command access.')
const directoryError = () => new CoreError('PATH_DENIED', 'Select an available local work directory and retry the terminal.')
const shellError = () => new CoreError('UNAVAILABLE', 'No usable shell was found. Install or select an available shell and retry.')

/** Only the sidebar's terminal calls may resume an idle Main. Other Agent lookups remain passive. */
export class MainTerminals {
  private readonly sessions = new Map<SessionId, Session>()
  private readonly pending = new Map<SessionId, Promise<void>>()
  private routes?: Fiber
  private refresh: NodeJS.Timeout | undefined
  private closed = false

  constructor(private readonly context: Context, private readonly native: NativeSessions, private readonly authorize: Access,
    private readonly desktop: boolean) {}

  private async serial<T>(id: SessionId, run: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(id)
    let resolve!: () => void
    const promise = new Promise<void>(done => { resolve = done })
    this.pending.set(id, promise)
    try {
      await previous
      return await run()
    } finally {
      resolve()
      if (this.pending.get(id) === promise) this.pending.delete(id)
    }
  }

  private async release(id: SessionId) {
    const session = this.sessions.get(id)
    if (!session) return
    this.sessions.delete(id)
    session.detach()
    const ids = [...session.holds.keys()]
    for (const lifetime of session.holds.values()) lifetime.abort()
    session.holds.clear()
    // The model can still own the writer. Revoke the PTYs independently of that reference.
    try {
      await Promise.allSettled(ids.map(terminal => session.terminals.close(session.handle.agent, terminal)))
    } finally { await session.handle.dispose() }
  }

  private async acquire(id: SessionId, peer: PeerScope, signal: AbortSignal, root: string, terminals: TerminalController) {
    const current = this.sessions.get(id)
    if (current) return current
    const handle = await this.native.acquireMain(id, signal)
    const revoke = () => void this.serial(id, async () => {
      if (this.sessions.get(id)?.handle === handle) await this.release(id)
    }).catch(() => {})
    const session: Session = { handle, peer, root, terminals, holds: new Map(),
      detach: () => peer.signal.removeEventListener('abort', revoke) }
    this.sessions.set(id, session)
    peer.signal.addEventListener('abort', revoke, { once: true })
    return session
  }

  private retain(id: SessionId, session: Session, terminal: WebTerminalId) {
    if (session.holds.has(terminal)) return
    const lifetime = new AbortController()
    session.holds.set(terminal, lifetime)
    // The sidebar unmounts its physical streams on navigation. Keep one Host hold per live tab.
    const watch = async () => {
      for await (const frame of session.terminals.retain(id, terminal, lifetime.signal)) {
        if (frame.type === 'retained' && lifetime.signal.aborted) return
      }
    }
    void watch().catch(() => {}).then(() => {
      if (lifetime.signal.aborted) return
      return this.serial(id, async () => {
        if (session.holds.get(terminal) !== lifetime) return
        lifetime.abort()
        session.holds.delete(terminal)
        if (!session.holds.size) await this.release(id)
      })
    }).catch(() => {})
    this.scheduleRefresh()
  }

  private scheduleRefresh() {
    if (this.refresh || this.closed || !this.sessions.size) return
    this.refresh = setTimeout(() => {
      this.refresh = undefined
      void this.revalidate().finally(() => this.scheduleRefresh())
    }, 2000)
    this.refresh.unref()
  }

  async revalidate() {
    const connection = this.context.get('connection')
    await Promise.allSettled([...this.sessions].map(([id, session]) => this.serial(id, async () => {
      if (session !== this.sessions.get(id)) return
      const root = connection && await this.check(id, session.peer, connection).catch(() => undefined)
      if (root !== session.root) await this.release(id)
    })))
  }

  async revoke(id: SessionId) {
    await this.serial(id, () => this.release(id))
  }

  async authorizeStream(peer: PeerScope, id: SessionId, terminal?: WebTerminalId) {
    const connection = this.context.get('connection') as HostConnectionHandle | undefined
    if (!connection) throw denied()
    const session = this.sessions.get(id)
    if (session && session.peer !== peer) throw denied()
    const root = await this.check(id, peer, connection).catch(error => {
      // An HTTP call may already hold this Session's queue while the Gateway rechecks its peer.
      if (session) void this.serial(id, async () => {
        if (this.sessions.get(id) === session) await this.release(id)
      }).catch(() => {})
      throw error
    })
    if (terminal === undefined) return peer.signal
    const hold = session?.holds.get(terminal)
    if (!session || session.root !== root || !hold || hold.signal.aborted || session !== this.sessions.get(id)) throw denied()
    return hold.signal
  }

  createController(context: Context, native: TerminalController) {
    return new MainTerminalController(context, native, (peer, id, terminal) => this.authorizeStream(peer, id, terminal))
  }

  private async check(id: SessionId, peer: PeerScope, connection: HostConnectionHandle) {
    const classic = this.context.get('superagentClassicSession') as ClassicSessionAccess | undefined
    if (this.closed || peer.signal.aborted || peer.principal.kind !== 'owner' || peer.interactions !== 'answer'
      || connection.allowsRemoteAuthorities !== false || this.desktop && !classic?.isDesktopPeer(peer)) throw denied()
    const { mainId, root } = await this.authorize(id)
    const grant = classic?.forPeer(peer)
    if (grant && !grant.mainIds.has(mainId)) throw denied()
    if (await realpath(root).catch(() => undefined) !== root || !(await stat(root).catch(() => undefined))?.isDirectory()) {
      throw directoryError()
    }
    return root
  }

  async invoke(method: string, args: Record<string, unknown>, peer: PeerScope, signal: AbortSignal,
    connection: HostConnectionHandle, gateway: TypertGateway, terminals: TerminalController) {
    const target = method === 'list' ? args.sessionId : args.agentId
    if (typeof target !== 'string' || !target || !methods.includes(method)) throw denied()
    const id = SessionId(target)
    return this.serial(id, async () => {
      const current = this.sessions.get(id)
      if (current && current.peer !== peer) throw denied()
      const root = await this.check(id, peer, connection).catch(async error => {
        if (current) await this.release(id)
        throw error
      })
      const lifetime = AbortSignal.any([peer.signal, signal])
      lifetime.throwIfAborted()
      const call = (name: string, input = args) => gateway.invoke({ namespace: 'terminal', method: name, args: input, peer, signal: lifetime })
      if (method === 'list') return call(method)
      if (method === 'close' && !current && !terminals.list(id).length) return
      try {
        const session = await this.acquire(id, peer, lifetime, root, terminals)
        const { agent } = session.handle
        lifetime.throwIfAborted()
        if (agent.id !== id || agent.session.header.cwd !== root) throw directoryError()
        if (method === 'environment') {
          const environment = await call(method) as { cwd: string }
          if (environment.cwd !== root) throw directoryError()
          return environment
        }
        if (method === 'shells' || method === 'create') {
          const shells = await call('shells', { agentId: id }) as TerminalShell[]
          if (!shells.length) throw shellError()
          if (method === 'shells') return shells
          const request = args.request as { shellPath?: string }
          // The native picker remembers the last shell. It may disappear between enumeration and creation.
          if (request?.shellPath && !shells.some(shell => shell.path === request.shellPath)) {
            const { shellPath: _missing, ...fallback } = request
            args = { ...args, request: fallback }
          }
          if (await this.check(id, peer, connection) !== root || terminals.environment(agent, lifetime).cwd !== root) throw directoryError()
          const created = await call(method, args) as WebTerminalInfo
          if (created.state === 'failed' || created.cwd !== root || lifetime.aborted) {
            await terminals.close(agent, created.id)
            if (created.cwd !== root) throw directoryError()
            throw shellError()
          }
          this.retain(id, session, created.id)
          return created
        }
        const terminal = args.id as WebTerminalId
        if (!session.holds.has(terminal)) {
          if (method === 'close') return
          throw denied()
        }
        if (method === 'close') {
          try { await call(method) }
          catch (error) {
            // ConPTY can report a cleanup failure after the shell has already exited. Close is idempotent.
            if (terminals.list(id).some(item => item.id === args.id && item.state === 'running')) throw error
            await call(method)
          }
          session.holds.get(terminal)?.abort()
          session.holds.delete(terminal)
          return
        }
        return await call(method)
      } finally {
        if (!this.sessions.get(id)?.holds.size || peer.signal.aborted) await this.release(id)
      }
    })
  }

  register() {
    this.routes = this.context.inject(['connection', 'connection.authentication', 'typertGateway', 'superagentNativeTerminals'], scope => {
      const connection = scope.get('connection')!
      const gateway = scope.get('typertGateway')!
      const terminals = scope.get('superagentNativeTerminals') as TerminalController
      for (const method of methods) {
        const endpoint = 'terminal/' + method
        scope.effect(() => connection.fetch.register({ path: '/api/' + endpoint, methods: ['POST'], requestBody: 'buffered',
          fetch: async request => {
            const body = await request.json().catch(() => undefined) as { type?: string; method?: string; rpcId?: string;
              payload?: { args?: Record<string, unknown> } } | undefined
            const reply = (result: unknown) => Response.json({ type: 'server-response', rpcId: body?.rpcId, result })
            try {
              const admission = connection.admit({ headers: request.headers, method: request.method, url: request.url, signal: request.signal })
              if (!('peer' in admission) || body?.type !== 'client-request' || body.method !== endpoint
                || typeof body.rpcId !== 'string' || !body.payload?.args) throw denied()
              const value = await this.invoke(method, body.payload.args, admission.peer, request.signal, connection, gateway, terminals)
              return reply({ ok: true, value })
            } catch (error) {
              const message = error instanceof CoreError ? error.message : method === 'close'
                ? 'Could not close the terminal. Retry closing it.' : 'Check the Main session, work directory and shell, then retry.'
              return reply({ ok: false, error: { code: 'product/terminal-unavailable', message, details: {} } })
            }
          },
        }))
      }
    })
  }

  async close() {
    this.closed = true
    if (this.refresh) clearTimeout(this.refresh)
    await this.routes?.dispose()
    await Promise.all(this.pending.values())
    await Promise.all([...this.sessions.keys()].map(id => this.release(id)))
  }
}

// The DSH Gateway opens WebSocket streams independently of the sidebar's HTTP requests.
// Resolve the isolated controller in the caller's Context so its original uplink stays connected.
export class MainTerminalController extends TypertRemoteService {
  constructor(context: Context, private readonly native: TerminalController,
    private readonly access: (peer: PeerScope, id: SessionId, terminal?: WebTerminalId) => Promise<AbortSignal>) {
    super(context, 'terminalController', { namespace: 'terminal' })
  }

  private async check(session: SessionId, terminal?: WebTerminalId) {
    const call = this.ctx.invocation
    if (!call) throw denied()
    const lifetime = await this.access(call.peer, session, terminal)
    return AbortSignal.any([lifetime, call.peer.signal, call.signal])
  }

  async *attach(agent: Agent, id: WebTerminalId, signal: AbortSignal) {
    const lifetime = await this.check(agent.id, id)
    yield* this.native.attach(agent, id, AbortSignal.any([signal, lifetime]))
  }

  async *retain(sessionId: SessionId, id: WebTerminalId, signal: AbortSignal) {
    const lifetime = await this.check(sessionId, id)
    yield* this.native.retain(sessionId, id, AbortSignal.any([signal, lifetime]))
  }

  async *watch(sessionId: SessionId, signal: AbortSignal) {
    const lifetime = await this.check(sessionId)
    for await (const items of this.native.watch(sessionId, AbortSignal.any([signal, lifetime]))) {
      await this.check(sessionId)
      yield items
    }
  }

  async environment(agent: Agent, signal: AbortSignal) {
    await this.check(agent.id)
    return this.native.environment(agent, signal)
  }

  async shells(agent: Agent, signal: AbortSignal) {
    await this.check(agent.id)
    return this.native.shells(agent, signal)
  }

  async create(agent: Agent, request: TerminalCreateRequest, signal: AbortSignal) {
    await this.check(agent.id)
    return this.native.create(agent, request, signal)
  }

  async list(sessionId: SessionId) {
    if (this.ctx.invocation) await this.check(sessionId)
    return this.native.list(sessionId)
  }

  async close(agent: Agent, id: WebTerminalId) {
    await this.check(agent.id, id)
    return this.native.close(agent, id)
  }

  async rename(agent: Agent, id: WebTerminalId, title: string) {
    await this.check(agent.id, id)
    return this.native.rename(agent, id, title)
  }

  async handBack(agent: Agent, id: WebTerminalId, confirmed: boolean) {
    await this.check(agent.id, id)
    return this.native.handBack(agent, id, confirmed)
  }
}
