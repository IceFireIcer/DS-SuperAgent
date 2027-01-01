import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import type { BrowserWork } from '../browser-resources.js'
import type { ClientIdentity } from '../client-access.js'
import { canonicalJson, commandTransaction } from '../commands.js'
import { CoreError } from '../model.js'
import type { NativeTool } from '../native-sessions.js'
import { digest } from '../operation-approval.js'
import type { OperationPolicy } from '../operation-policy.js'
import { ProductCredentialVault, type ProductCredentialRecords } from '../product-credential-vault.js'
import { sanitizeSecrets } from '../sanitize.js'
import type { AsyncTx, Storage } from '../storage.js'
import { mainScope, revision, strictFields, textValue } from './protocol.js'
import type { ConnectorServices } from './services.js'
import { install, type XConnectorOptions, type XSettings, type XTool } from './x-runtime.js'

export type { XConnectorOptions }
export const xFields = ['instanceId', 'scope', 'action', 'expectedRevision', 'loginId', 'body']

interface XHost extends XConnectorOptions {
  instanceId: string
  storage: Storage
  profileDir: string | undefined
  records?: ProductCredentialRecords
  services: ConnectorServices
  operations: OperationPolicy
}

interface StoredX {
  revision: number
  generation: string
  settings: XSettings
  reference?: string
}

type Secrets = Record<string, string | undefined>
type WorkScope = () => Promise<BrowserWork>
const kind = 'product-connectors-state'
const id = 'x'
const conflict = () => new CoreError('CONFIG_REVISION_CONFLICT', 'Reload X settings before trying again.')
const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'This X action is outside the current grant.')
const closed = () => new CoreError('RUNTIME_CLOSED', 'The X connector is closed.')

function publicError(error: unknown) {
  if (error instanceof CoreError) return error
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  switch (code) {
    case 'x/needs-sign-in': return new CoreError('X_SIGN_IN', 'Sign in to X again.')
    case 'x/old-cli': return new CoreError('X_OLD_CLI', 'Update Grok CLI to isolate this sign-in.')
    case 'x/forbidden': return new CoreError('X_SCOPE', 'Check the permissions for this X account.')
    case 'x/quota': return new CoreError('X_LIMIT', 'Check the X rate limit and account credits.')
    case 'x/timeout': return new CoreError('X_TIMEOUT', 'The X request timed out.')
    case 'x/aborted': return new CoreError('X_CANCELLED', 'The X request was cancelled.')
    default: return new CoreError('X_CONNECTION_FAILED', 'Check the X connection and try again.')
  }
}

async function stored(tx: AsyncTx): Promise<StoredX> {
  return await tx.get<StoredX>(kind, id) ?? { revision: 0, generation: '', settings: {} }
}

function connectionBody(value: unknown) {
  const body = strictFields(value, ['mode', 'clientId', 'clientSecret', 'includeDms', 'bearerToken', 'install', 'command', 'model'])
  if (body.mode === 'api') return strictFields(body, ['mode', 'bearerToken'])
  if (body.mode === 'oauth') return strictFields(body, ['mode', 'clientId', 'clientSecret', 'includeDms'])
  if (body.mode === 'cli') return strictFields(body, ['mode', 'install', 'command', 'model'])
  throw new CoreError('INVALID_INPUT', 'Choose a connection method for X.')
}

export class XConnector {
  private readonly vault: ProductCredentialVault | undefined
  private readonly runtime: ReturnType<typeof install>
  private state: StoredX | undefined
  private values: Secrets = {}
  private loading: Promise<void> | undefined
  private changing = false
  private stopped = false

  constructor(private readonly host: XHost) {
    const { records, profileDir, instanceId, services } = host
    if (records) this.vault = new ProductCredentialVault(records)
    this.runtime = install({ config: host,
      home: profileDir && isAbsolute(profileDir) ? join(profileDir, 'connectors', digest(instanceId), id) : undefined,
      settings: () => this.state?.settings ?? {}, secret: name => this.values[name],
      save: (settings, credentials, current) => this.save(settings, credentials, current),
    })
    services.registerTools(id, async tx => {
      if (this.stopped) return false
      const current = await stored(tx)
      if (!current.settings.enabled) return false
      if (current.reference) {
        if (!this.vault) return false
        try { await this.vault.assertReference(instanceId, current.reference) } catch { return false }
      }
      return this.state ? this.state.revision === current.revision && this.runtime.isReady() : true
    }, scope => this.workerTools(scope))
  }

  async close() {
    this.stopped = true
    await this.runtime.dispose()
    await this.loading?.catch(() => {})
    this.values = {}
  }

  private async load() {
    if (this.stopped) throw closed()
    if (!this.state) {
      this.loading ??= this.restore().finally(() => { this.loading = undefined })
      await this.loading
    }
    await this.runtime.sync()
    if (this.stopped) throw closed()
    return this.state!
  }

  private async restore() {
    const { instanceId, storage } = this.host
    const current = await storage.transaction(instanceId, stored)
    const values = current.reference && this.vault
      ? await this.vault.withSecret(instanceId, current.reference, async raw => JSON.parse(raw) as Secrets).catch(() => ({}))
      : {}
    if (this.stopped) throw closed()
    this.state = current
    this.values = values
  }

  private async save(settings: XSettings, credentials?: Secrets, currentLogin?: () => boolean) {
    if (this.stopped || !this.state) throw closed()
    const { instanceId, storage, services } = this.host
    const old = this.state
    let reference = old.reference
    if (credentials) {
      if (Object.keys(credentials).length && !this.vault) throw new CoreError('CONNECTOR_VAULT_UNAVAILABLE', 'X requires Host credential storage.')
      reference = Object.keys(credentials).length ? await this.vault!.create(instanceId, JSON.stringify(credentials)) : undefined
    }
    // Rotating tokens for the same account preserves outstanding work. A new connection always needs a new grant.
    const reset = settings.enabled !== old.settings.enabled || settings.mode !== old.settings.mode
      || settings.userId !== old.settings.userId || settings.command !== old.settings.command
      || settings.connectedAt !== old.settings.connectedAt || settings.readOnly !== old.settings.readOnly
      || !!credentials && settings.mode === 'api'
    const next: StoredX = { revision: old.revision + 1, settings, generation: reset ? randomUUID() : old.generation,
      ...(reference ? { reference } : {}) }
    try {
      await commandTransaction(storage, instanceId, async tx => {
        if (this.stopped) throw closed()
        const current = await stored(tx)
        if (current.revision === next.revision && canonicalJson(current) === canonicalJson(next)) return
        if (current.revision !== old.revision || currentLogin && !currentLogin()) throw conflict()
        if (reset) await services.invalidateIn(tx, id, settings.mode !== 'oauth' || settings.readOnly === true
          || !settings.scopes?.some(scope => scope.endsWith('.write')))
        if (!await tx.replace(kind, id, next)) await tx.insert(kind, id, next)
      })
    } catch (error) {
      if (reference && reference !== old.reference && !(error instanceof CoreError && error.code === 'COMMIT_UNKNOWN')) {
        await this.vault?.ensureRevoked(instanceId, reference).catch(() => {})
      }
      throw error
    }
    this.state = next
    if (credentials && !this.stopped) this.values = credentials
    if (old.reference && reference !== old.reference) await this.vault?.ensureRevoked(instanceId, old.reference)
  }

  private view(remote: boolean) {
    const { id, name, category, auth, about, state, tools, mode, error, ...local } = this.runtime.rowFor()
    const connector = { id, name, category, auth, about, state, tools, mode }
    return { instanceId: this.host.instanceId, revision: this.state!.revision, readOnly: remote,
      connector: remote ? connector : { ...connector, ...local, toolNames: this.runtime.activeToolNames(),
        ...(error ? { error: 'Check the X connection and try again.' } : {}) } }
  }

  async dispatch(payload: Record<string, unknown>, client?: ClientIdentity) {
    strictFields(payload, xFields)
    mainScope(payload.scope)
    const { instanceId, action, body } = payload
    if (instanceId !== this.host.instanceId || client && (client.revokedAt !== undefined || action !== 'status'
      || !client.grants.some(grant => grant.instanceId === instanceId && grant.capabilities.includes('read')))) throw denied()
    const current = await this.load()
    if (action === 'status') return this.view(!!client)
    if (this.changing || revision(payload.expectedRevision) !== current.revision) throw conflict()
    const loginId = this.runtime.rowFor().loginId
    if (payload.loginId !== loginId || loginId && !['complete', 'cancel', 'disconnect'].includes(String(action))) throw conflict()
    this.changing = true
    try {
      switch (action) {
        case 'connect': {
          const fields = connectionBody(body)
          if (fields.mode !== 'cli' && !this.vault) throw new CoreError('CONNECTOR_VAULT_UNAVAILABLE', 'X requires Host credential storage.')
          await this.runtime.connect(fields)
          break
        }
        case 'set': {
          const fields = strictFields(body, ['command', 'readOnly', 'model'])
          if (fields.readOnly !== undefined && typeof fields.readOnly !== 'boolean') throw new CoreError('INVALID_INPUT', 'Choose an X access level.')
          await this.runtime.set(fields)
          break
        }
        case 'complete': await this.runtime.completeOAuthCode(textValue(body, 'the X callback address', 8192)); break
        case 'cancel': await this.runtime.cancel(); break
        case 'retry': await this.runtime.retry(); break
        case 'disconnect': await this.runtime.disconnect(); break
        default: throw new CoreError('INVALID_INPUT', 'Choose an X connector action.')
      }
      return this.view(false)
    } catch (error) { throw publicError(error) }
    finally { this.changing = false }
  }

  private async workerTools(scope: WorkScope): Promise<NativeTool[]> {
    const current = await this.load()
    if (!this.runtime.isReady()) return []
    const work = await scope()
    const { services } = this.host
    const allowed = (access: 'read' | 'write') => services.authorize(work, id, access).then(() => true, () => false)
    const [read, write] = await Promise.all([allowed('read'), allowed('write')])
    return this.runtime.tools().filter(item => item.write ? write : read).map(item => ({
      ...item.tool,
      execute: async (args, signal) => {
        signal.throwIfAborted()
        if (canonicalJson(work) !== canonicalJson(await scope())) throw denied()
        const input = structuredClone(args)
        try {
          if (this.state?.generation !== current.generation || !this.runtime.activeToolNames().includes(item.name)) throw denied()
          await services.authorize(work, id, item.write ? 'write' : 'read')
          const output = await item.tool.execute(input, { signal,
            perform: run => this.perform(work, current.generation, item, input, signal, run) })
          if (!item.write) {
            if (this.state?.generation !== current.generation) throw denied()
            await services.authorize(work, id, 'read')
          }
          const source = current.settings.mode === 'cli' ? 'Grok CLI summary' : 'X Platform API'
          let clean = sanitizeSecrets(output)
          for (const secret of Object.values(this.values)) if (secret) clean = clean.replaceAll(secret, '[redacted]')
          return source + '\n' + clean
        } catch (error) { throw publicError(error) }
      },
    }))
  }

  private async perform(work: BrowserWork, generation: string, item: XTool, args: Record<string, unknown>,
    signal: AbortSignal, run: () => Promise<unknown>) {
    const { services, instanceId, storage, operations } = this.host
    const validate = async (tx: AsyncTx) => {
      signal.throwIfAborted()
      if (this.stopped || this.changing || this.state?.generation !== generation || !this.runtime.activeToolNames().includes(item.name)) throw denied()
      const current = await stored(tx)
      if (current.revision !== this.state.revision || current.generation !== generation) throw denied()
      await services.authorizeIn(tx, work, id, item.write ? 'write' : 'read')
      signal.throwIfAborted()
    }
    const scope = await storage.transaction(instanceId, async tx => {
      await validate(tx)
      return services.scopeIn(tx, work)
    })
    if (!item.write) return run()
    const params = { args, generation, sourceId: scope.sourceId ?? null, environmentId: scope.environmentId }
    const { ticketId, workItemId, assignmentId } = work
    return operations.execute({ capability: 'connector', action: item.name, resource: id, risk: 'high', params,
      operationId: 'x:' + digest([workItemId, ticketId, item.name, params]), ticketId, workItemId,
      workspaceId: scope.workspaceId, assignmentId, generation: work.generation }, run, validate)
  }
}
