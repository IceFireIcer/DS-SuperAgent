import { createHash, randomUUID } from 'node:crypto'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import type { BrowserWork } from '../browser-resources.js'
import { canonicalJson, commandTransaction } from '../commands.js'
import type { Assignment } from '../execution.js'
import { CoreError, identifier, triggerDeliveryTarget, type Work } from '../model.js'
import type { NativeTool } from '../native-sessions.js'
import { assertCredentialValue, type ProductCredentialVault } from '../product-credential-vault.js'
import { credentialLike } from '../product-memory-import.js'
import type { ProductWorkspaces } from '../product-workspaces.js'
import type { AsyncTx } from '../storage.js'
import { readWorkerMcpCatalog, type WorkerMcpBinding } from '../worker-mcp-tool.js'
import { CATALOG, customId, type ServiceEntry } from './catalog.js'
import type { ProductConnectorHostOptions } from './index.js'
import { importScan } from './mcp-import.js'
import { connectorLogins, refreshGrant, signIn, type GrantData, type GrantTokens } from './mcp-login.js'
import { inputId, revision, strictFields, textValue } from './protocol.js'

type Access = 'read' | 'write'
interface Scope { workspaceId: string; sourceId?: string; environmentId: string }
export interface Grant { workspaceId: string; sourceId?: string; environmentId?: string; workItemId?: string; access: Access; ask?: boolean }
interface Service {
  id: string
  revision: number
  grants: Grant[]
  state?: 'ready' | 'needs-sign-in' | 'error'
  custom?: { name: string; url?: string; oauth?: boolean; environmentId?: string }
  reference?: string
  account?: string
  readOnly?: boolean
  tools?: number
}
interface Secrets extends GrantData {
  token?: string
  refreshToken?: string
  expiresAt?: number
  key?: string
  headers?: Record<string, string>
  env?: Record<string, string>
  command?: string
  args?: string[]
}
interface NativeService {
  connected(tx: AsyncTx): Promise<boolean>
  tools(scope: () => Promise<BrowserWork>): Promise<NativeTool[]>
}
interface Receipt { fingerprint: string; cleanup?: string }
const denied = () => new CoreError('GRANT_DENIED', 'This service is outside the current workspace, source or work grant.')
const changed = () => new CoreError('CONFIG_REVISION_CONFLICT', 'The settings changed. Reload them before saving again.')
const invalid = () => new CoreError('INVALID_INPUT', 'Check the MCP name, server address, arguments and authentication settings.')
const unavailable = () => new CoreError('RESOURCE_UNAVAILABLE', 'Connect this service again on the Host.')
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const empty = (id: string): Service => ({ id, revision: 0, grants: [] })
const allIn = async (tx: AsyncTx) => await tx.get<Service[]>('connector-services', 'main') ?? []
const find = (rows: Service[], id: string) => rows.find(row => row.id === id) ?? empty(id)
async function put(tx: AsyncTx, next: Service) {
  const rows = await allIn(tx)
  const values = [...rows.filter(row => row.id !== next.id), next]
  if (!await tx.replace('connector-services', 'main', values)) await tx.insert('connector-services', 'main', values)
}
function entries(rows: Service[]): ServiceEntry[] {
  return [...CATALOG, ...rows.flatMap(({ id, custom }) => !custom ? [] : [{ id, name: custom.name, category: 'custom',
    about: custom.url ? 'Remote MCP server' : 'Local MCP server', auth: { kind: custom.oauth ? 'oauth' as const : 'none' as const },
    ...(custom.url ? { remote: { url: custom.url } } : {}) }])]
}

function grantsOf(value: unknown): Grant[] {
  if (!Array.isArray(value) || value.length > 512) throw invalid()
  const seen = new Set<string>()
  return value.map(item => {
    const grant = strictFields(item, ['workspaceId', 'sourceId', 'environmentId', 'workItemId', 'access', 'ask'])
    const { workspaceId, sourceId, environmentId, workItemId, access, ask } = grant
    identifier(workspaceId, 'workspaceId')
    if (sourceId !== undefined) identifier(sourceId, 'sourceId')
    if (environmentId !== undefined) identifier(environmentId, 'environmentId')
    if (workItemId !== undefined) identifier(workItemId, 'workItemId')
    if (access !== 'read' && access !== 'write' || ask !== undefined && typeof ask !== 'boolean') throw invalid()
    const key = JSON.stringify([workspaceId, sourceId, environmentId, workItemId])
    if (seen.has(key)) throw invalid()
    seen.add(key)
    return { workspaceId, access, ...(sourceId && { sourceId }), ...(workItemId && { workItemId }),
      ...(environmentId && { environmentId }), ...(ask && { ask }) }
  })
}

// The workspace is the ceiling. External conversations need their own, narrower grant.
function accessFor(row: Service, scope: Scope, workItemId: string, approving = false): Access | null {
  const { workspaceId, environmentId, sourceId } = scope
  if (row.custom?.environmentId && row.custom.environmentId !== environmentId) return null
  const grants = row.grants.filter(grant => grant.workspaceId === workspaceId && (!grant.environmentId || grant.environmentId === environmentId))
  const workspace = grants.filter(grant => !grant.sourceId && !grant.workItemId)
  const source = grants.filter(grant => grant.sourceId === sourceId && !grant.workItemId)
  const task = grants.filter(grant => grant.workItemId === workItemId && grant.sourceId === sourceId)
  if (!workspace.length || !source.length) return null
  const ceiling = [...workspace, ...source]
  if (!approving && ceiling.some(grant => grant.ask) && !task.length) return null
  return row.readOnly || [...ceiling, ...task].some(grant => grant.access === 'read') ? 'read' : 'write'
}

function keyValues(value: unknown, headers: boolean) {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 32) throw invalid()
  const result: Record<string, string> = Object.create(null)
  for (const [name, entry] of Object.entries(value)) {
    if (headers ? !/^[a-z0-9_-]{1,80}$/iu.test(name) || /^(host|cookie|connection|content-length|transfer-encoding|proxy-.*|mcp-.*|origin|referer)$/iu.test(name)
      : !/^[a-z_][a-z0-9_]{0,79}$/iu.test(name)) throw invalid()
    assertCredentialValue(entry)
    if (Object.keys(result).some(key => key.toLowerCase() === name.toLowerCase())) throw invalid()
    result[name] = entry
  }
  return result
}

function appendToken(secrets: Secrets, tokens: GrantTokens) {
  assertCredentialValue(tokens.access_token)
  if (tokens.refresh_token) assertCredentialValue(tokens.refresh_token)
  const { expiresAt: _prior, ...kept } = secrets
  return { ...kept, token: tokens.access_token, ...(tokens.refresh_token && { refreshToken: tokens.refresh_token }),
    ...(tokens.expires_in && { expiresAt: Date.now() + tokens.expires_in * 1000 }) }
}

// Header names are case-insensitive (RFC 9110 §5.1), but object keys are not:
// a typed `authorization` must be replaced by the sign-in token, not kept next
// to it. Replace by name ignoring case so exactly one auth header goes out.
const setHeader = (headers: Record<string, string>, name: string, value: string) => {
  const lower = name.toLowerCase()
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === lower) delete headers[existing]
  }
  headers[name] = value
}

function transportFor(entry: ServiceEntry, secrets: Secrets, request: typeof fetch, cwd?: string) {
  const { token, key, command, args, env } = secrets
  const headersToProtect = Object.values(secrets.headers ?? {}).flatMap(value => [value, value.replace(/^\S+\s+/u, '')])
  const sensitive = [token, secrets.refreshToken, key, ...headersToProtect, ...Object.values(env ?? {})]
    .filter((value): value is string => !!value)
  if (command && cwd) {
    const transport = new StdioClientTransport({ command, cwd, args: args ?? [], env: env ?? {}, stderr: 'ignore' })
    for (const arg of args ?? []) {
      if (!arg || /^--?[a-z][\w-]*$/iu.test(arg)) continue
      sensitive.push(arg)
      const value = /^--?[\w-]+=(.+)$/u.exec(arg)?.[1]
      if (value) sensitive.push(value)
    }
    return { transport, sensitive }
  }
  if (!entry.remote) throw unavailable()
  const url = new URL(entry.remote.url)
  const headers = { ...entry.headers, ...secrets.headers }
  if (entry.auth.kind === 'oauth') {
    if (!token) throw unavailable()
    setHeader(headers, 'Authorization', 'Bearer ' + token)
  }
  if (entry.auth.kind === 'key') {
    if (!key) throw unavailable()
    if (entry.auth.header) setHeader(headers, entry.auth.header, (entry.auth.prefix ?? '') + key)
    else if (entry.auth.query) url.searchParams.set(entry.auth.query, key)
  }
  return { sensitive, transport: new StreamableHTTPClientTransport(url, { requestInit: { headers }, fetch: request }) }
}

export class ConnectorServices {
  private readonly native = new Map<string, NativeService>()
  private readonly shutdown = new AbortController()
  private readonly logins = connectorLogins((input, init) => this.request(input, init))
  private readonly refreshed = new Map<string, Promise<Secrets>>()
  private readonly preview = new Map<string, string>()
  private workspaces?: ProductWorkspaces

  constructor(private readonly options: ProductConnectorHostOptions, private readonly vault?: ProductCredentialVault) {}

  configureWorkspaces(workspaces: ProductWorkspaces) { this.workspaces = workspaces }
  registerTools(id: string, connected: NativeService['connected'], tools: NativeService['tools']) {
    this.native.set(id, { connected, tools })
  }
  close() {
    this.shutdown.abort()
    this.logins.close()
    this.preview.clear()
  }

  private read<T>(reader: (tx: AsyncTx) => Promise<T>) {
    return this.options.storage.transaction(this.options.instanceId, reader)
  }

  private request(input: Parameters<typeof fetch>[0], init?: RequestInit) {
    const url = new URL(input instanceof Request ? input.url : input)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.username || url.password || url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw invalid()
    const signals = [this.shutdown.signal, AbortSignal.timeout(20000)]
    if (init?.signal) signals.push(init.signal)
    return (this.options.oauth?.fetch ?? fetch)(input, { ...init, redirect: 'error', signal: AbortSignal.any(signals) })
  }

  private async connected(tx: AsyncTx, row: Service) {
    const native = this.native.get(row.id)
    if (native) return native.connected(tx)
    if (row.state !== 'ready') return false
    if (row.reference) {
      if (!this.vault) return false
      try { await this.vault.assertReference(this.options.instanceId, row.reference) }
      catch { return false }
    }
    return true
  }

  async catalog(remote: boolean) {
    return this.read(async tx => {
      const rows = await allIn(tx)
      const source = !remote && await tx.get<{ connectors: { github: { clientId?: string } } }>('product-connectors-state', 'main')
      return Promise.all(entries(rows).map(async entry => {
        const { id, name, category, about } = entry
        const row = find(rows, id)
        const connected = await this.connected(tx, row)
        const auth = remote ? { kind: entry.auth.kind } : id === 'github'
          ? { ...entry.auth, client: { deviceFlow: true, id: Boolean(source && source.connectors.github.clientId || entry.auth.client?.id) } }
          : entry.auth
        const state = connected ? 'ready' : row.state === 'ready' ? 'needs-sign-in' : row.state ?? 'off'
        return { id, name, category, about, auth, state, revision: row.revision, tools: row.tools ?? 0,
          ...(state === 'error' && { error: 'Check the server address and credentials.' }),
          ...(row.custom && { custom: true }), ...this.logins.view(id, remote),
          ...(remote ? {} : { account: row.account, grants: row.grants, readOnly: row.readOnly ?? false,
            ...(row.custom?.url && { url: row.custom.url }),
            ...(row.custom?.environmentId && { environmentId: row.custom.environmentId }) }) }
      }))
    })
  }

  async scopeIn(tx: AsyncTx, work: BrowserWork): Promise<Scope> {
    if (!this.workspaces || tx.instanceId !== this.options.instanceId || work.instanceId !== tx.instanceId) throw denied()
    const ticket = await tx.get<Work['ticket']>('ticket', work.ticketId)
    const assignment = await tx.get<Assignment>('assignment', work.ticketId)
    const link = await tx.get<{ workItemId: string }>('work-ticket', work.ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    const workspace = trigger?.workspace
    if (!trigger || !workspace || !ticket || ticket.state !== 'open' || ticket.constraint?.kind === 'stopped'
      || link?.workItemId !== work.workItemId || assignment?.id !== work.assignmentId || assignment.generation !== work.generation
      || assignment.state !== 'running' && !(assignment.state === 'ended' && ticket.constraint?.kind === 'waiting-human')
      || assignment.environment?.kind !== 'local' || assignment.environment.id !== work.environmentId
      || workspace.instanceId !== tx.instanceId || workspace.environmentId !== work.environmentId
      || assignment.environment.root !== workspace.directory) throw denied()
    const current = await this.workspaces.resolveIn(tx, workspace)
    if (current.directory !== workspace.directory || current.environment.kind !== 'local') throw denied()
    const { source, threadId, eventId } = triggerDeliveryTarget(trigger)
    if (source.kind === 'im' && (!threadId || !await this.options.receiptAccess?.authorizeIm?.(tx, threadId, eventId))) throw denied()
    const scope = { workspaceId: workspace.workspaceId, environmentId: work.environmentId }
    if (source.kind === 'desktop' && !trigger.proactive) return scope
    const linked = current.sources.find(item => item.kind !== 'knowledge' && item.kind === source.kind && !item.unavailable
      && item.sourceInstanceId === source.sourceInstanceId && (item.kind === 'github' || item.threadId === threadId
        || item.kind === 'feishu' && item.threadId && threadId?.startsWith(item.threadId + ':message:')))
    if (!linked || !workspace.sources.some(item => item.id === linked.id)) throw denied()
    return { ...scope, sourceId: linked.id }
  }

  async statusIn(tx: AsyncTx, work: BrowserWork) {
    const scope = await this.scopeIn(tx, work)
    const rows = await allIn(tx)
    const visible = entries(rows).filter(entry => {
      const row = find(rows, entry.id)
      if (!row.custom && !scope.sourceId) return true
      return accessFor(row, scope, work.workItemId, true) !== null
    })
    return Promise.all(visible.map(async ({ id, name, about }) => {
      const row = find(rows, id)
      const connected = await this.connected(tx, row)
      return { id, name, about, revision: row.revision, connected, access: connected ? accessFor(row, scope, work.workItemId) : null }
    }))
  }

  async authorizeIn(tx: AsyncTx, work: BrowserWork, id: string, access: Access) {
    const scope = await this.scopeIn(tx, work)
    const row = find(await allIn(tx), id)
    const granted = accessFor(row, scope, work.workItemId)
    if (!granted || access === 'write' && granted !== 'write' || !await this.connected(tx, row)) throw denied()
  }

  authorize(work: BrowserWork, id: string, access: Access) {
    return this.read(tx => this.authorizeIn(tx, work, id, access))
  }

  async grantWorkIn(tx: AsyncTx, work: BrowserWork, id: string, access: Access) {
    const scope = await this.scopeIn(tx, work)
    const row = find(await allIn(tx), id)
    const allowed = accessFor(row, scope, work.workItemId, true)
    if (!allowed || access === 'write' && allowed !== 'write' || !await this.connected(tx, row)) throw denied()
    const grants = row.grants.filter(grant => grant.workItemId !== work.workItemId)
    grants.push({ ...scope, workItemId: work.workItemId, access })
    await put(tx, { ...row, revision: row.revision + 1, grants })
  }

  async invalidateIn(tx: AsyncTx, id: string, readOnly?: boolean) {
    if (tx.instanceId !== this.options.instanceId) throw denied()
    const row = find(await allIn(tx), id)
    await put(tx, { ...row, revision: row.revision + 1, grants: [], ...(typeof readOnly === 'boolean' && { readOnly }) })
  }

  private async secrets(row: Service): Promise<Secrets> {
    if (!row.reference) return {}
    if (!this.vault) throw unavailable()
    return this.vault.withSecret(this.options.instanceId, row.reference, async value => JSON.parse(value) as Secrets)
  }

  private async save(row: Service, commandId: string, fingerprint: string, secrets?: Secrets,
    current: () => boolean = () => true) {
    const instance = this.options.instanceId
    const receipt = await commandTransaction(this.options.storage, instance, async tx => {
      const prior = await tx.get<Receipt>('connector-service-command', commandId)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'Choose a new command ID.')
        return prior
      }
      const rows = await allIn(tx)
      const old = find(rows, row.id)
      if (old.revision !== row.revision || !current()) throw changed()
      if (row.custom && entries(rows).some(item => item.id !== row.id && item.name.toLowerCase() === row.custom!.name.toLowerCase())) {
        throw new CoreError('INVALID_INPUT', 'Choose a different connector name.')
      }
      const next = { ...row, revision: old.revision + 1 }
      if (secrets && Object.keys(secrets).length) {
        if (!this.vault) throw unavailable()
        next.reference = await this.vault.create(instance, JSON.stringify(secrets), 'mcp:' + digest([commandId, row.id]))
      } else if (secrets) delete next.reference
      if (this.shutdown.signal.aborted || !current()) {
        if (next.reference && next.reference !== old.reference) await this.vault?.ensureRevoked(instance, next.reference)
        throw changed()
      }
      const receipt: Receipt = { fingerprint, ...(old.reference && old.reference !== next.reference ? { cleanup: old.reference } : {}) }
      await put(tx, next)
      await tx.insert('connector-service-command', commandId, receipt)
      return receipt
    })
    if (receipt.cleanup) await this.vault?.ensureRevoked(instance, receipt.cleanup).catch(() => {})
  }

  private refresh(row: Service, secrets: Secrets): Promise<Secrets> {
    const key = row.id + ':' + row.revision
    const active = this.refreshed.get(key)
    if (active) return active
    const rotate = async () => {
      if (!secrets.refreshToken || !secrets.oauth || !secrets.client) throw unavailable()
      const tokens = await refreshGrant({ ...secrets, refreshToken: secrets.refreshToken }, (url, init) => this.request(url, init))
      const next = appendToken(secrets, tokens)
      await this.save(row, randomUUID(), digest(['rotate', key]), next)
      return next
    }
    const job = rotate().catch(async () => {
      await this.save({ ...row, state: 'needs-sign-in' }, randomUUID(), digest(['repair', key])).catch(() => {})
      throw unavailable()
    }).finally(() => this.refreshed.delete(key))
    this.refreshed.set(key, job)
    return job
  }

  private async directory(environmentId: string) {
    if (!this.workspaces) throw denied()
    return this.read(tx => this.workspaces!.connectorDirectoryIn(tx, environmentId))
  }

  private binding(entry: ServiceEntry, row: Service, secrets: Secrets, cwd: string | undefined, work?: BrowserWork, access?: Access): WorkerMcpBinding {
    const config = { resourceId: 'connector:' + entry.id, serverName: entry.id, toolName: '*', url: entry.remote?.url ?? 'http://127.0.0.1/' }
    const revalidate = async (tx: AsyncTx) => {
      if (!work) return
      if (find(await allIn(tx), entry.id).revision !== row.revision) throw denied()
      await this.authorizeIn(tx, work, entry.id, access ?? 'read')
      if (row.custom?.environmentId && await this.workspaces?.connectorDirectoryIn(tx, work.environmentId) !== cwd) throw denied()
    }
    return { config, revalidate, readOnly: row.readOnly || access === 'read',
      credentials: { use: async (use, consume) => {
        if (work && (use.instanceId !== work.instanceId || use.workItemId !== work.workItemId || use.environmentId !== work.environmentId
          || use.role !== 'worker' || use.purpose !== 'tool' || use.resourceId !== config.resourceId)) throw denied()
        if (work) await this.read(revalidate)
        this.shutdown.signal.throwIfAborted()
        return consume('')
      } },
      transport: (_value, signal) => transportFor(entry, secrets, async (url, init) => {
        const actual = new URL(url instanceof Request ? url.url : url)
        if (!entry.remote || actual.origin !== new URL(entry.remote.url).origin) throw denied()
        const response = await this.request(url, { ...init, signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]) })
        if (response.status === 401 && work && secrets.refreshToken) {
          await this.refresh(row, secrets)
          // The next discovery will use the new revision. Never replay a tools/call.
          throw unavailable()
        }
        return response
      }, cwd),
    }
  }

  async workerTools(workScope: () => Promise<BrowserWork>) {
    const result: { bindings: WorkerMcpBinding[]; tools: NativeTool[] } = { bindings: [], tools: [] }
    let work: BrowserWork
    let visible: { row: Service; access: Access }[]
    try {
      work = await workScope()
      visible = await this.read(async tx => {
        const rows = await allIn(tx)
        if (!rows.some(row => row.grants.length)) return []
        const scope = await this.scopeIn(tx, work)
        return rows.flatMap(row => {
          const access = accessFor(row, scope, work.workItemId)
          return access ? [{ row, access }] : []
        })
      })
    } catch (error) {
      if (error instanceof CoreError) return result
      throw error
    }
    for (const { row, access } of visible) {
      const native = this.native.get(row.id)
      if (native) {
        const tools = await native.tools(workScope).catch(() => [])
        result.tools.push(...tools)
        continue
      }
      if (row.state !== 'ready') continue
      const entry = entries([row]).find(candidate => candidate.id === row.id)
      if (!entry) continue
      try {
        let secrets = await this.secrets(row)
        if (secrets.expiresAt && secrets.expiresAt <= Date.now() + 10000) {
          secrets = await this.refresh(row, secrets)
          row.revision++
        }
        const cwd = row.custom?.environmentId ? await this.directory(work.environmentId) : undefined
        result.bindings.push(this.binding(entry, row, secrets, cwd, work, access))
      } catch { /* An unavailable service cannot disable the others. */ }
    }
    return result
  }

  private async probe(entry: ServiceEntry, row: Service, secrets: Secrets): Promise<Service> {
    const cwd = row.custom?.environmentId ? await this.directory(row.custom.environmentId) : undefined
    const binding = this.binding(entry, row, secrets, cwd)
    try {
      const tools = await readWorkerMcpCatalog(binding, async () => ({ instanceId: this.options.instanceId,
        resourceId: binding.config.resourceId, role: 'main' as const, purpose: 'tool' as const }),
      AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(15000)]))
      return { ...row, state: 'ready', tools: tools.length }
    } catch {
      this.shutdown.signal.throwIfAborted()
      return { ...row, state: 'error', tools: 0 }
    }
  }

  private async saveCustom(settings: Record<string, unknown>, commandId: string, fingerprint: string, previous?: Service) {
    const name = textValue(settings.name, 'the connector name', 96)
    if (credentialLike(name)) throw invalid()
    const rows = await this.read(allIn)
    if (entries(rows).some(entry => entry.id !== previous?.id && entry.name.toLowerCase() === name.toLowerCase())) {
      throw new CoreError('INVALID_INPUT', 'Choose a different connector name.')
    }
    const id = previous?.id ?? customId(name, new Set(rows.map(row => row.id)))
    let custom: NonNullable<Service['custom']>
    let secrets: Secrets
    if (typeof settings.url === 'string') {
      strictFields(settings, ['name', 'url', 'headers', 'oauth'])
      let url: URL
      try { url = new URL(settings.url) } catch { throw invalid() }
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
        || url.username || url.password || url.hash || url.search || credentialLike(url.href) || url.href.length > 2048
        || settings.oauth !== undefined && typeof settings.oauth !== 'boolean' || settings.oauth && url.protocol !== 'https:') throw invalid()
      custom = { name, url: url.href, oauth: settings.oauth === true }
      const headers = keyValues(settings.headers, true)
      secrets = Object.keys(headers).length ? { headers } : {}
    } else {
      strictFields(settings, ['name', 'command', 'args', 'env', 'environmentId'])
      const environmentId = inputId(settings.environmentId, 'environmentId')
      await this.directory(environmentId)
      const command = textValue(settings.command, 'the MCP executable', 1024)
      const args = settings.args ?? []
      if (!Array.isArray(args) || args.length > 100 || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) throw invalid()
      custom = { name, environmentId }
      secrets = { command, args, env: keyValues(settings.env, false) }
    }
    // Edits never carry credentials or grants from the old endpoint to a new target.
    const row: Service = { ...empty(id), revision: previous?.revision ?? 0, custom, readOnly: previous?.readOnly ?? false }
    const entry = entries([row]).find(candidate => candidate.id === id)!
    if (!this.vault && (Object.keys(secrets).length || custom.oauth)) throw unavailable()
    if (previous) await this.logins.forget(id)
    const next = custom.oauth ? row : await this.probe(entry, row, secrets)
    await this.save(next, commandId, fingerprint, secrets)
  }

  private async previews() {
    const sources = await importScan()
    const rows = entries(await this.read(allIn))
    this.preview.clear()
    return sources.slice(0, 200).flatMap(({ name, source, kind, settings }) => {
      if (!name.trim() || credentialLike(name) || name.length > 96) return []
      const previewId = randomUUID()
      this.preview.set(previewId, digest([source, settings]))
      const conflict = rows.some(item => item.name.toLowerCase() === name.toLowerCase()) || sources.some(item => item.source !== source && item.name.toLowerCase() === name.toLowerCase())
      return [{ name, source, kind, previewId, conflict }]
    })
  }

  private async importSelected(items: unknown, commandId: string) {
    if (!Array.isArray(items) || items.length > 100 || !items.length) throw invalid()
    const sources = await importScan()
    const skipped: string[] = []
    for (const item of items) {
      const { source, name, previewId, environmentId } = strictFields(item, ['source', 'name', 'previewId', 'environmentId'])
      identifier(name, 'name')
      identifier(previewId, 'previewId')
      const match = sources.find(row => row.source === source && row.name === name)
      const key = 'import:' + digest([commandId, previewId])
      if (await this.read(tx => tx.get('connector-service-command', key))) continue
      if (!match || this.preview.get(previewId) !== digest([source, match.settings])) { skipped.push(name); continue }
      try {
        await this.saveCustom({ ...match.settings, ...(match.kind === 'Command' && { environmentId }) }, key, digest(item))
        this.preview.delete(previewId)
      } catch { skipped.push(name) }
    }
    return { skipped }
  }

  async dispatch(payload: Record<string, unknown>) {
    const action = inputId(payload.action, 'action')
    if (action === 'scan') return { items: await this.previews() }
    const commandId = inputId(payload.commandId, 'commandId')
    const fingerprint = digest(payload)
    const receipt = await this.read(tx => tx.get<Receipt>('connector-service-command', commandId))
    if (receipt) {
      if (receipt.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'Choose a new command ID.')
      return { saved: true }
    }
    const settings = strictFields(payload.settings ?? {}, ['key', 'token', 'name', 'url', 'oauth', 'command', 'args', 'headers', 'env',
      'environmentId', 'clientId', 'clientSecret', 'input', 'readOnly', 'repositoryAccess'])
    if (action === 'import') return this.importSelected(payload.items, commandId)
    if (action === 'add') {
      await this.saveCustom(settings, commandId, fingerprint)
      return { saved: true }
    }
    const id = inputId(payload.id, 'id')
    const rows = await this.read(allIn)
    const row = find(rows, id)
    const entry = entries(rows).find(item => item.id === id)
    if (!entry) throw invalid()
    if (revision(payload.expectedRevision) !== row.revision) throw changed()
    if (action === 'grant') {
      const grants = grantsOf(payload.grants)
      if (grants.some(grant => grant.workItemId && !row.grants.some(existing => digest(existing) === digest(grant)))) throw denied()
      await this.save({ ...row, grants }, commandId, fingerprint)
    } else if (this.native.has(id) || id === 'mail' || id === 'x') throw invalid()
    else if (action === 'edit' && row.custom) {
      await this.saveCustom(settings, commandId, fingerprint, row)
    } else if (action === 'set') {
      if (typeof settings.readOnly !== 'boolean') throw invalid()
      await this.save({ ...row, readOnly: settings.readOnly }, commandId, fingerprint)
    } else if (action === 'disconnect') {
      await this.logins.forget(id)
      await this.save({ ...empty(id), revision: row.revision }, commandId, fingerprint, {})
    } else if (['cancel', 'client', 'code'].includes(action)) {
      try { await this.logins.answer(id, inputId(payload.loginId, 'loginId'), action, settings) }
      catch { throw invalid() }
    } else if (action === 'retry' || action === 'connect') {
      if (action === 'retry' && row.state && row.state !== 'needs-sign-in') {
        await this.logins.forget(id)
        const secrets = await this.secrets(row)
        await this.save(await this.probe(entry, row, secrets), commandId, fingerprint)
      } else await this.connect(entry, row, settings, commandId, fingerprint)
    } else throw invalid()
    return { saved: true }
  }

  private async connect(entry: ServiceEntry, row: Service, settings: Record<string, unknown>, commandId: string, fingerprint: string) {
    const secrets = await this.secrets(row)
    const next: Service = { ...row, grants: [] }
    if (entry.auth.kind === 'key') {
      assertCredentialValue(settings.key)
      secrets.key = settings.key
    } else if (entry.auth.kind === 'oauth') {
      if (!this.vault) throw unavailable()
      if (entry.id === 'github') {
        const source = await this.read(tx => tx.get<{ connectors: { github: { clientId?: string; repositoryAccess?: string } } }>('product-connectors-state', 'main'))
        const github = source?.connectors.github
        entry = { ...entry, auth: { ...entry.auth, client: { id: github?.clientId || entry.auth.client?.id || '', deviceFlow: true },
          scopes: [github?.repositoryAccess === 'private' ? 'repo' : 'public_repo', 'read:org'] } }
      }
      const finish = async (saved: Secrets, current: () => boolean) => {
        if (entry.id === 'github' && saved.token) {
          try { next.account = (await signIn(saved.token, { fetch: (input, init) => this.request(input, init) })).login }
          catch { throw new CoreError('INVALID_INPUT', 'GitHub did not accept this token.') }
        }
        if (!current()) throw changed()
        const connected = await this.probe(entry, next, saved)
        await this.save(connected, commandId, fingerprint, saved, current)
      }
      if (settings.token !== undefined) {
        if (!entry.auth.token) throw invalid()
        assertCredentialValue(settings.token)
        await this.logins.forget(entry.id)
        await finish({ token: settings.token }, () => true)
      } else {
        await this.logins.start(entry, secrets.client, async ({ client, oauth, tokens }, current) => {
          const saved = appendToken({ ...(secrets.headers && { headers: secrets.headers }), ...(client && { client }), ...(oauth && { oauth }) }, tokens)
          await finish(saved, current)
        })
      }
      return
    }
    await this.save(await this.probe(entry, next, secrets), commandId, fingerprint, secrets)
  }
}
