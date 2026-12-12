import { timingSafeEqual } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import type { SessionCreateRequest, SessionCreateValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import { CoreError } from './model.js'
import type { ProductHost } from './product-host.js'

type WorkspaceId = NonNullable<SessionCreateRequest['workspaceId']>
type ClassicWorkspace = { id: WorkspaceId; sessionIds: readonly SessionId[]; attachSession(id: SessionId): Promise<void> }
type ClassicLanding = { sessionId: SessionId; workspaceId: WorkspaceId }
type ActiveMain = ClassicLanding & { cwd: string; conversationId: string; sessions: Set<string>; workspace: ClassicWorkspace;
  lifetime: AbortController; expires?: NodeJS.Timeout }
export interface ClassicWorkspaces {
  create(path: string): Promise<ClassicWorkspace>
}
type DesktopPeer = object & { signal: AbortSignal }
type MainSessionList = { items: { sessionId: string; conversationId: string; errorCode?: string }[] }
type MainSessionBinding = { mainSessionId: string; mainSessionMode: 'native' | 'product-history' }

export const classicProofHeader = 'x-ds-superagent-desktop-proof'
export const classicEndpoints = new Set(['classic-open', 'classic-renew', 'classic-close'])
const leaseMs = 90_000

function requireNativeSession(binding: MainSessionBinding) {
  if (binding.mainSessionMode !== 'native') {
    throw new CoreError('CLASSIC_UNAVAILABLE', 'Select an available Main conversation and reopen Classic Agent mode.')
  }
}

export class ClassicSessionAccess {
  #peer: DesktopPeer | undefined
  #proof: Buffer | undefined
  #active: ActiveMain | undefined
  #request = 0
  #opening: Promise<ActiveMain> | undefined

  constructor(private readonly host: Pick<ProductHost, 'dispatch'>,
    private readonly workspaces: ClassicWorkspaces) {}

  bindDesktop(peer: DesktopPeer, proof: string) {
    this.revoke()
    this.#peer = peer
    this.#proof = Buffer.from(proof)
    peer.signal.addEventListener('abort', () => { if (this.#peer === peer) this.revoke() }, { once: true })
  }

  isDesktopPeer(peer: object | undefined) {
    const desktop = this.#peer
    return desktop !== undefined && peer === desktop && !desktop.signal.aborted
  }

  forPeer(peer: object | undefined): { sessionId: string; sessions: Set<string>; signal: AbortSignal } | undefined {
    if (!this.#active || !this.isDesktopPeer(peer)) return undefined
    return { sessionId: this.#active.sessionId, sessions: this.#active.sessions,
      signal: this.#active.lifetime.signal }
  }

  async assertActiveWorkspace(peer: object | undefined) {
    const active = this.#active
    if (!active || !this.isDesktopPeer(peer) || active.lifetime.signal.aborted) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Classic surface requires the active local desktop window.')
    }
    const binding = await this.host.dispatch('open') as MainSessionBinding & { instanceId: string }
    await this.assertAuthorizedWorkspace(binding.instanceId, active.cwd)
    active.lifetime.signal.throwIfAborted()
    return binding.instanceId
  }

  revoke() {
    this.#request += 1
    if (!this.#active) return
    this.#active.lifetime.abort()
    if (this.#active.expires) clearTimeout(this.#active.expires)
    this.#active = undefined
  }

  async dispatch(endpoint: string, payload: Record<string, unknown>, proof: string | null, peer: object | undefined):
    Promise<{ sessionId: string; workspaceId: string } | { closed: true }> {
    const candidate = Buffer.from(proof ?? '')
    if (!this.isDesktopPeer(peer) || !this.#proof
      || candidate.length !== this.#proof.length || !timingSafeEqual(candidate, this.#proof)) {
      throw new CoreError('CLASSIC_DENIED', 'Classic Agent mode is available from the local desktop window only.')
    }
    if (!classicEndpoints.has(endpoint) || typeof payload?.instanceId !== 'string' || Object.keys(payload).some(key =>
      key !== 'instanceId' && !(endpoint === 'classic-open' && key === 'conversationId' && typeof payload.conversationId === 'string'))) {
      throw new CoreError('INVALID_INPUT', 'Classic Agent mode requires the current Instance.')
    }
    const request = this.#request
    const binding = await this.host.dispatch('open') as MainSessionBinding & { instanceId: string }
    if (payload.instanceId !== binding.instanceId) throw new CoreError('CLASSIC_DENIED', 'This Instance is outside the desktop window.')
    if (request !== this.#request) throw new CoreError('CLASSIC_UNAVAILABLE', 'The Classic Agent request ended. Open it again from Main.')
    if (endpoint === 'classic-close') {
      this.revoke()
      return { closed: true }
    }
    if (endpoint === 'classic-renew' && !this.#active) {
      throw new CoreError('CLASSIC_UNAVAILABLE', 'Main Session access has expired. Reopen Classic Agent mode from Main.')
    }
    const existing = this.#active
    const active = existing ?? await this.open(binding)
    if (request !== this.#request) throw new CoreError('CLASSIC_UNAVAILABLE', 'The Classic Agent request ended. Open it again from Main.')
    await this.assertAuthorizedWorkspace(binding.instanceId, active.cwd)
    const conversationId = endpoint === 'classic-renew' ? active.conversationId
      : typeof payload.conversationId === 'string' ? payload.conversationId : 'main'
    await this.attachMainSessions(active, binding.instanceId, conversationId)
    if (request !== this.#request) throw new CoreError('CLASSIC_UNAVAILABLE', 'The Classic Agent request ended. Open it again from Main.')
    if (active.expires) clearTimeout(active.expires)
    active.expires = setTimeout(() => this.revoke(), leaseMs)
    active.expires.unref()
    this.#active = active
    return { sessionId: active.sessionId, workspaceId: active.workspaceId }
  }

  async create(peer: object | undefined, request: SessionCreateRequest): Promise<SessionCreateValue> {
    const active = this.#active
    if (!active || !this.isDesktopPeer(peer) || active.lifetime.signal.aborted) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Main Session creation requires the active local desktop window.')
    }
    if (request.workspaceId !== undefined && request.workspaceId !== active.workspaceId) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the authorized Main workspace is available.')
    }
    if (request.cwd !== undefined && await realpath(request.cwd).catch(() => undefined) !== active.cwd) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the authorized Main workspace is available.')
    }
    active.lifetime.signal.throwIfAborted()
    const instanceId = await this.assertActiveWorkspace(peer)
    let binding: MainSessionBinding
    if (request.sessionId !== undefined) {
      if (!active.sessions.has(request.sessionId)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions in the authorized workspace are available.')
      }
      const selected = await this.host.dispatch('main-session-read', { instanceId,
        sessionId: request.sessionId }) as MainSessionBinding | undefined
      if (!selected) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions in the authorized workspace are available.')
      binding = selected
    } else {
      const created = await this.host.dispatch('main-conversation-create', { instanceId }) as {
        binding: MainSessionBinding
      }
      binding = created.binding
    }
    active.lifetime.signal.throwIfAborted()
    requireNativeSession(binding)
    const sessionId = SessionId(binding.mainSessionId)
    if (!active.workspace.sessionIds.includes(sessionId)) await active.workspace.attachSession(sessionId)
    active.lifetime.signal.throwIfAborted()
    active.sessions.add(binding.mainSessionId)
    return { sessionId }
  }

  private async open(binding: MainSessionBinding & { instanceId: string }) {
    this.#opening ??= this.locate(binding).finally(() => { this.#opening = undefined })
    return this.#opening
  }

  private async attachMainSessions(active: ActiveMain, instanceId: string, conversationId: string) {
    const { items } = await this.host.dispatch('main-sessions', { instanceId }) as MainSessionList
    const available = items.filter(item => !item.errorCode)
    const selected = available.find(item => item.conversationId === conversationId)
    if (!selected) throw new CoreError('CLASSIC_UNAVAILABLE', 'Select an available Main conversation and reopen Classic Agent mode.')
    const binding = await this.host.dispatch('main-session-read', { instanceId, sessionId: selected.sessionId }) as MainSessionBinding | undefined
    if (!binding || binding.mainSessionId !== selected.sessionId) throw new CoreError('CLASSIC_UNAVAILABLE', 'The Main Session changed. Reopen Classic Agent mode.')
    requireNativeSession(binding)
    const sessions = new Set(available.map(item => item.sessionId))
    active.lifetime.signal.throwIfAborted()
    for (const sessionId of sessions) {
      if (!active.workspace.sessionIds.includes(SessionId(sessionId))) await active.workspace.attachSession(SessionId(sessionId))
    }
    active.sessionId = SessionId(selected.sessionId)
    active.conversationId = conversationId
    active.sessions.clear()
    for (const sessionId of sessions) active.sessions.add(sessionId)
  }

  private async assertAuthorizedWorkspace(instanceId: string, authorizedPath: string) {
    const directory = await this.host.dispatch('directory-options', { instanceId }) as {
      default?: { root?: string | null }
    }
    const root = directory.default?.root
    if (!root || await realpath(root).catch(() => undefined) !== authorizedPath) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The authorized Main workspace changed. Return to Main and reopen Classic Agent mode.')
    }
  }

  private async locate(binding: MainSessionBinding & { instanceId: string }): Promise<ActiveMain> {
    const options = await this.host.dispatch('directory-options', { instanceId: binding.instanceId }) as {
      default?: { root: string | null }
    }
    const root = options.default?.root
    const cwd = root ? await realpath(root).catch(() => undefined) : undefined
    if (!cwd || !await stat(cwd).then(entry => entry.isDirectory(), () => false)) {
      throw new CoreError('CLASSIC_UNAVAILABLE', 'Set an available default work directory before opening Classic Agent mode.')
    }
    try {
      const workspace = await this.workspaces.create(cwd)
      const active: ActiveMain = { sessionId: SessionId(binding.mainSessionId), conversationId: 'main', workspaceId: workspace.id, cwd,
        workspace, sessions: new Set(), lifetime: new AbortController() }
      return active
    } catch (error) {
      if (error instanceof CoreError && error.code === 'CLASSIC_UNAVAILABLE') throw error
      throw new CoreError('CLASSIC_UNAVAILABLE', 'The Host could not open the Main Session in the authorized work directory.')
    }
  }
}
