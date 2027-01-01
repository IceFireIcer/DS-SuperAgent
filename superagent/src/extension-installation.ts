import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier } from './model.js'
import type { ExtensionRequest } from './capability-library.js'
import type { AsyncTx, Storage } from './storage.js'

interface Bundle {
  name: string
  version?: string
  installed: boolean
  availability: 'installation' | 'profile' | 'missing'
  enabled: boolean
  error?: unknown
  rows: { entryId?: string }[]
}
interface Change {
  application: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled'
  error?: { code: string }
}
/** The documented plugin-manager service, independent of its implementation files. */
export interface ExtensionInstaller {
  registries(): Promise<{ registry: string | null; resolved: string | null; fallbackRegistries: readonly string[] }>
  inspect(spec: string, options: { registry: string }): Promise<{ status: string; kind?: string; name?: string; version?: string; bundle?: boolean | null; registry?: string | null }>
  listBundles(options: { names: string[] }): Promise<Bundle[]>
  listPlugins(): Promise<{ entryId: string | null; enabled: boolean | 'conditional'; fiberPhase: string | null; approved?: unknown }[]>
  installBundle(spec: string, options: { enabled: false; saveExact: true; requestId: string; registry: string; expected: { name: string; version: string } }): Promise<Change>
  waitForInstall(requestId: string): Promise<Change | null>
  setBundleEnabled(name: string, enabled: true): Promise<Change>
}
export interface Installation {
  id: string
  requestId: string
  fingerprint: string
  phase: 'preparing' | 'installing' | 'installed' | 'enabling' | 'enabled' | 'blocked' | 'unknown'
  application?: Change['application']
  errorCode?: string
  blockedOperation?: 'install' | 'verify' | 'enable'
  missingMethods?: (keyof ExtensionInstaller)[]
  updatedAt: number
}
interface Command { fingerprint: string; requestId: string }
interface RequestReceipt { fingerprint: string; result: ExtensionRequest }
const requestKey = (id: string) => 'extension-request:' + id
const stateKey = (id: string) => 'extension-installation:' + id
const snapshot = (request: ExtensionRequest) => createHash('sha256').update(canonicalJson([
  request.candidate, request.environment, request.permissions, request.requiresRestart, request.work ?? null,
])).digest('hex')
const unavailable = (message: string) => new CoreError('UNAVAILABLE', message)

function matchesCandidate(bundle: Bundle | undefined, candidate: ExtensionRequest['candidate']): bundle is Bundle {
  return bundle?.name === candidate.name && bundle.version === candidate.version
    && (bundle.availability === 'installation' || bundle.availability === 'profile' && bundle.installed === true)
}

function targetOf(request: ExtensionRequest) {
  const { kind, source, name, version } = request.candidate
  if (kind !== 'agent-plugin') throw unavailable('This public provider install path accepts DSH Profile bundles. Skill and MCP installation require their own verified providers.')
  if (!/^(?:@[a-z0-9][a-z0-9._-]*[/])?[a-z0-9][a-z0-9._-]*$/u.test(name)
    || !/^(?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:[+][0-9A-Za-z.-]+)?$/u.test(version)) {
    throw new CoreError('INVALID_INPUT', 'Review an exact registry package name and released version before installation.')
  }
  let registry: URL
  try { registry = new URL(source === 'npm' ? 'https://registry.npmjs.org/' : source) }
  catch { throw new CoreError('INVALID_INPUT', 'Review the HTTPS package registry that supplies this candidate.') }
  if (registry.protocol !== 'https:' || registry.username || registry.password || registry.search || registry.hash) {
    throw new CoreError('INVALID_INPUT', 'Use a credential-free HTTPS package registry.')
  }
  return { spec: name + '@' + version, registry: registry.href, expected: { name, version } }
}

async function checkRegistry(manager: ExtensionInstaller, target: ReturnType<typeof targetOf>) {
  const plan = await manager.registries()
  const configured = [plan.registry ?? plan.resolved, ...plan.fallbackRegistries].filter((value): value is string => !!value)
    .map(value => new URL(value).href)
  if (configured.includes(target.registry) && configured.some(value => value !== target.registry)) {
    throw unavailable('The public manager may use an unreviewed fallback registry. Select a registry with a single verified source before installation.')
  }
}

/** Installation facts survive a lost reply. An unknown provider request is only reconciled. */
export class ExtensionInstallations {
  private readonly active = new Map<string, Promise<unknown>>()

  constructor(private readonly storage: Storage, private readonly instanceId: string,
    private readonly assertHost: (tx: AsyncTx) => Promise<void>, private readonly manager: () => ExtensionInstaller | undefined) {}

  private async requestIn(tx: AsyncTx, id: string) {
    const receipt = await tx.get<RequestReceipt>('capability-command', requestKey(id))
    if (receipt?.fingerprint !== 'extension-request-record') throw new CoreError('NOT_FOUND', 'The extension request is unavailable.')
    return receipt.result
  }

  private async authorizedIn(tx: AsyncTx, installation: Installation) {
    await this.assertHost(tx)
    const request = await this.requestIn(tx, installation.requestId)
    if (request.decision !== 'approved') throw new CoreError('GRANT_DENIED', 'Approve the current source, version, environment and requested permissions before installation or enablement.')
    if (snapshot(request) !== installation.fingerprint) throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The reviewed extension candidate or permission scope changed.')
    return request
  }

  async dispatch(action: 'install' | 'verify' | 'enable', payload: Record<string, unknown>) {
    const { id, commandId, expectedRevision } = payload
    identifier(id, 'extension request')
    identifier(commandId, 'commandId')
    if (!Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 1) throw new CoreError('INVALID_INPUT', 'Use the current extension request revision.')
    const commandKey = 'extension-operation:' + commandId
    const fingerprint = createHash('sha256').update(canonicalJson([action, payload])).digest('hex')
    const reservation = await commandTransaction(this.storage, this.instanceId, async tx => {
      await this.assertHost(tx)
      const previous = await tx.get<Command>('capability-command', commandKey)
      if (previous && (previous.fingerprint !== fingerprint || previous.requestId !== id)) throw new CoreError('IDENTITY_CONFLICT', 'The extension command ID was reused with different input.')
      const request = await this.requestIn(tx, id)
      let state = await tx.get<Installation>('capability-command', stateKey(id))
      if (previous) return { request, state: state!, fresh: false, action: 'verify' as const }
      if (request.revision !== expectedRevision) throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The extension review changed. Reload it before continuing.')
      if (action !== 'verify' && request.decision !== 'approved') throw new CoreError('GRANT_DENIED', 'Review the extension request before installation or enablement.')
      targetOf(request)
      const fresh = action === 'install' && (!state || state.phase === 'blocked')
      if (fresh) {
        state = { id: randomUUID(), requestId: id, fingerprint: snapshot(request), phase: 'preparing', updatedAt: Date.now() }
        if (!await tx.replace('capability-command', stateKey(id), state)) await tx.insert('capability-command', stateKey(id), state)
      }
      if (!state) throw unavailable('Install the approved extension before verifying or enabling it.')
      if (state.fingerprint !== snapshot(request)) throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The installed request belongs to a different reviewed candidate or permission scope.')
      await tx.insert('capability-command', commandKey, { fingerprint, requestId: id } satisfies Command)
      return { request, state, fresh, action }
    })
    const pending = this.active.get(id)
    if (pending) { await pending; return this.read(id) }
    const operation = this.perform(reservation.action, reservation.state, reservation.request, reservation.fresh)
    this.active.set(id, operation)
    try { await operation; return this.read(id) }
    finally { if (this.active.get(id) === operation) this.active.delete(id) }
  }

  private read(id: string) {
    return this.storage.transaction(this.instanceId, async tx => ({ request: await this.requestIn(tx, id),
      installation: await tx.get<Installation>('capability-command', stateKey(id)) }))
  }

  private async save(state: Installation, patch: Partial<Installation>, bundle?: Bundle, active = false, reviewRevision?: number) {
    return this.storage.transaction(this.instanceId, async tx => {
      await this.assertHost(tx)
      const current = await tx.get<Installation>('capability-command', stateKey(state.requestId))
      if (current?.id !== state.id) throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The extension installation has another owner.')
      const request = reviewRevision === undefined ? await this.requestIn(tx, state.requestId) : await this.authorizedIn(tx, state)
      if (reviewRevision !== undefined && (request.revision !== reviewRevision || current.phase !== state.phase)) {
        throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The extension review changed before enablement.')
      }
      const next = { ...current, ...patch, updatedAt: Date.now() }
      if (!patch.missingMethods) {
        delete next.blockedOperation
        delete next.missingMethods
      }
      if (!patch.errorCode) delete next.errorCode
      await tx.replace('capability-command', stateKey(state.requestId), next)
      if (snapshot(request) !== state.fingerprint) return next
      const installed = matchesCandidate(bundle, request.candidate)
      if (bundle || next.phase !== 'unknown') request.stages.installation = installed ? 'complete' : 'blocked'
      request.stages.enablement = active ? 'complete' : 'pending'
      request.blocker = next.missingMethods ? 'Cannot ' + next.blockedOperation + '. Missing plugin-manager methods: ' + next.missingMethods.join(', ') + '.'
        : active ? '' : next.phase === 'installed' ? 'Installation verified. Enable the reviewed bundle, then verify its live tools after any required restart.'
        : next.application === 'restart-required' ? 'Restart the isolated product Profile, then verify this original installation request.'
        : next.phase === 'unknown' ? 'The original provider operation has an unknown outcome. Query this request before any further installation.'
        : next.errorCode ? 'The public plugin-manager refused this operation. Review its safe error code and the original candidate.'
        : 'The reviewed bundle has not been verified as active.'
      request.revision++
      request.updatedAt = Date.now()
      await tx.replace('capability-command', requestKey(request.id), { fingerprint: 'extension-request-record', result: request })
      return next
    })
  }

  private async perform(action: 'install' | 'verify' | 'enable', state: Installation, request: ExtensionRequest, fresh: boolean) {
    const manager = this.manager()
    const required: (keyof ExtensionInstaller)[] = ['listBundles', 'listPlugins']
    if (fresh) required.push('registries', 'inspect', 'installBundle', 'waitForInstall')
    else if (['preparing', 'installing', 'unknown'].includes(state.phase)) required.push('waitForInstall')
    if (action === 'enable') required.push('setBundleEnabled')
    const missingMethods = required.filter(name => typeof manager?.[name] !== 'function')
    if (!manager || missingMethods.length) {
      await this.save(state, { phase: fresh ? 'blocked' : 'unknown', errorCode: 'INSTALL_API_UNAVAILABLE', blockedOperation: action, missingMethods })
      return
    }
    const target = targetOf(request)
    let change: Change | null = null
    try {
      const existing = (await manager.listBundles({ names: [target.expected.name] }))[0]
      if (existing && (existing.name !== target.expected.name || existing.availability !== 'missing' && !matchesCandidate(existing, request.candidate))) {
        const code = existing.version !== target.expected.version ? 'CANDIDATE_VERSION_CHANGED' : 'CANDIDATE_NOT_VERIFIED'
        await this.save(state, { phase: 'blocked', errorCode: code }, existing)
        return
      }
      if (fresh && (!existing || existing.availability === 'missing')) {
        try { await checkRegistry(manager, target) }
        catch {
          await this.save(state, { phase: 'blocked', errorCode: 'REGISTRY_SCOPE_UNAVAILABLE' })
          return
        }
        const inspection = await manager.inspect(target.spec, { registry: target.registry })
        if (inspection.status !== 'accepted' || inspection.kind !== 'registry' || inspection.name !== target.expected.name || inspection.version !== target.expected.version
          || inspection.bundle !== true || inspection.registry !== target.registry) {
          await this.save(state, { phase: 'blocked', errorCode: 'CANDIDATE_NOT_VERIFIED' })
          return
        }
        await this.storage.transaction(this.instanceId, async tx => {
          const approved = await this.authorizedIn(tx, state)
          if (approved.revision !== request.revision) throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The extension review changed before installation.')
          const current = await tx.get<Installation>('capability-command', stateKey(state.requestId))
          if (current?.id !== state.id || current.phase !== 'preparing') throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'Another operation owns this extension installation.')
          await tx.replace('capability-command', stateKey(state.requestId), { ...current, phase: 'installing', updatedAt: Date.now() })
        })
        state = { ...state, phase: 'installing' }
        change = await manager.installBundle(target.spec, { enabled: false, saveExact: true, requestId: state.id,
          registry: target.registry, expected: target.expected })
      } else if (!fresh && ['preparing', 'installing', 'unknown'].includes(state.phase)) {
        change = await manager.waitForInstall(state.id)
      }
      let bundle = (await manager.listBundles({ names: [target.expected.name] }))[0]
      if (!matchesCandidate(bundle, request.candidate)) {
        const failed = change?.application === 'failed' || change?.application === 'cancelled'
        await this.save(state, { phase: failed ? 'blocked' : 'unknown', ...(change ? { application: change.application } : {}),
          ...(change?.error ? { errorCode: change.error.code } : {}) }, bundle)
        return
      }
      if (action === 'enable' && !bundle.enabled) {
        state = await this.save(state, { phase: 'enabling' }, bundle, false, request.revision)
        change = await manager.setBundleEnabled(target.expected.name, true)
        bundle = (await manager.listBundles({ names: [target.expected.name] }))[0]
        if (!matchesCandidate(bundle, request.candidate)) {
          await this.save(state, { phase: 'blocked', errorCode: 'CANDIDATE_NOT_VERIFIED' }, bundle)
          return
        }
      }
      const plugins = await manager.listPlugins()
      const active = bundle.enabled === true
        && !bundle.error && bundle.rows.length > 0 && bundle.rows.every(row => row.entryId && plugins.some(plugin =>
          plugin.entryId === row.entryId && plugin.enabled === true && plugin.fiberPhase === 'active' && plugin.approved !== false))
      await this.save(state, { phase: active ? 'enabled' : 'installed', ...(change ? { application: change.application } : {}),
        ...(change?.error ? { errorCode: change.error.code } : {}) }, bundle, active)
    } catch (error) {
      if (error instanceof CoreError && (error.code === 'CAPABILITY_REVISION_CONFLICT' || error.code === 'GRANT_DENIED')) throw error
      await this.save(state, { phase: state.phase === 'preparing' ? 'blocked' : 'unknown',
        errorCode: error instanceof CoreError ? error.code : 'PROVIDER_UNAVAILABLE' })
      if (error instanceof CoreError) throw error
    }
  }
}
