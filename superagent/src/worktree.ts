import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import type { CreatedWorktree } from '@deepseek-ai/dsh-experimental-worktree'
import { canonicalJson, commandTransaction } from './commands.js'
import type { ExecutionEnvironment } from './environment.js'
import { LocalEnvironment } from './local-environment.js'
import { CoreError, identifier, type DesktopSource, type Work } from './model.js'
import type { NativeSessions } from './native-sessions.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief, MainWorkItem } from './work-delegation.js'
import { applySnapshot, capture, changed, digest, inherited, repository, selection, version,
  type SelectedFile, type Selection } from './worktree-files.js'
import { loadContent, storeContent } from './worktree-storage.js'

export const worktreeFields = {
  'worktree-preview': ['instanceId', 'commandId', 'environmentId', 'selected'],
  'worktree-baseline': ['instanceId', 'commandId', 'environmentId', 'selected', 'previewId', 'expectedVersion'],
  'worktree-read': ['instanceId', 'baselineId'],
  'worktree-revoke': ['instanceId', 'baselineId', 'commandId'],
  'worktree-restore': ['instanceId', 'baselineId', 'itemId', 'commandId', 'acknowledgeLoss'],
} as const
export type WorktreeEndpoint = keyof typeof worktreeFields

export interface WorktreeBaseline {
  id: string
  actorId: string
  sourceInstanceId: string
  environmentId: string
  source: Awaited<ReturnType<typeof repository>>
  selected: Selection[]
  files: SelectedFile[]
  version: string
  state: 'preview' | 'active' | 'revoked'
  createdAt: number
}
export interface WorktreeCheckout {
  id: string
  baselineId: string
  itemId: string
  sessionId: string
  name: string
  environmentId: string
  creation?: CreatedWorktree
  identity?: Awaited<ReturnType<typeof repository>>
  state: 'creating' | 'ready' | 'waiting'
  reason?: string
  createdAt: number
}

export class ProductWorktrees {
  private readonly pending = new Map<string, Promise<ExecutionEnvironment>>()
  private readonly active = new Map<string, ExecutionEnvironment>()
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly actor: DesktopSource,
    private readonly sessions: NativeSessions | undefined, private readonly environments: ExecutionEnvironment[],
    private readonly register: (environment: ExecutionEnvironment) => void,
    private readonly admission: (tx: AsyncTx) => Promise<void>) {}

  private environment(id: string) {
    const environment = this.environments.find(row => row.config.id === id)
    if (!environment || environment.kind !== 'local' || !['read', 'write', 'command'].every(permission =>
      environment.config.permissions.includes(permission as 'read' | 'write' | 'command'))) {
      throw new CoreError('ENVIRONMENT_DENIED', 'Isolation requires an authorized local directory with read, write and command permission.')
    }
    environment.authorize({ instanceId: this.instanceId, actorId: this.actor.actorId })
    return environment
  }

  private service() {
    if (!this.sessions?.worktreeAvailable?.()) throw new CoreError('WORKTREE_UNAVAILABLE', 'Enable the DSH worktree service or queue writes in the original directory.')
    return this.sessions
  }

  async close() {
    await Promise.allSettled(this.pending.values())
    await Promise.allSettled([...this.active.values()].map(row => row.close()))
    this.active.clear()
  }

  registered(id: string) { return this.active.get(id) }

  async validateIn(tx: AsyncTx, baselineId: string, environmentId?: string) {
    await this.admission(tx)
    const baseline = await tx.get<WorktreeBaseline>('worktree-baseline', baselineId)
    if (!baseline || baseline.id !== baselineId || baseline.state !== 'active' || baseline.actorId !== this.actor.actorId
      || baseline.sourceInstanceId !== this.actor.sourceInstanceId || environmentId && baseline.environmentId !== environmentId) {
      throw new CoreError('WORKTREE_DENIED', 'Review the current baseline and its directory authorization.')
    }
    const environment = this.environment(baseline.environmentId)
    if (environment.config.root !== baseline.source.root) throw changed()
    return { ...baseline, files: await loadContent<SelectedFile[]>(tx, baseline.id) }
  }

  private view(baseline: WorktreeBaseline) {
    return { ...baseline, files: baseline.files.map(file => ({ path: file.path, commit: version(file.commit),
      ...(file.index === undefined ? {} : { index: version(file.index) }),
      ...(file.working === undefined ? {} : { working: version(file.working) }), inherited: version(inherited(file)) })) }
  }

  async dispatch(endpoint: WorktreeEndpoint, payload: Record<string, unknown>) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('INSTANCE_MISMATCH', 'This worktree request belongs to another Instance.')
    if (!this.actor.allowedActorIds.includes(this.actor.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot manage worktrees.')
    if (endpoint === 'worktree-read') {
      identifier(payload.baselineId, 'baselineId')
      return this.storage.transaction(this.instanceId, async tx => {
        const baseline = await this.validateIn(tx, payload.baselineId as string)
        const checkouts = (await checkoutRecords(tx)).filter(row => row.baselineId === baseline.id)
        return { baseline: this.view(baseline), checkouts }
      })
    }
    identifier(payload.commandId, 'commandId')
    if (endpoint === 'worktree-revoke') {
      identifier(payload.baselineId, 'baselineId')
      return commandTransaction(this.storage, this.instanceId, async tx => {
        const row = await tx.get<WorktreeBaseline>('worktree-baseline', payload.baselineId as string)
        if (!row || row.actorId !== this.actor.actorId || row.sourceInstanceId !== this.actor.sourceInstanceId) throw new CoreError('NOT_FOUND', 'This baseline is unavailable.')
        await this.admission(tx)
        await tx.replace('worktree-baseline', row.id, { ...row, state: 'revoked' })
        return { baselineId: row.id, state: 'revoked' }
      })
    }
    if (endpoint === 'worktree-restore') {
      identifier(payload.baselineId, 'baselineId'); identifier(payload.itemId, 'itemId')
      if (payload.acknowledgeLoss !== true) throw new CoreError('WORKTREE_RESTORE_REVIEW', 'Confirm that a removed checkout cannot recover uncommitted user changes or pending results.')
      const baselineId = payload.baselineId as string, itemId = payload.itemId as string
      const { row, baseline, creation } = await this.storage.transaction(this.instanceId, async tx => {
        const baseline = await this.validateIn(tx, baselineId)
        const checkout = await tx.get<WorktreeCheckout>('worktree-checkout', digest([baselineId, itemId]))
        if (!checkout?.creation || checkout.baselineId !== baselineId || checkout.itemId !== itemId
          || checkout.creation.repositoryRoot !== baseline.source.root || checkout.creation.baseCommit !== baseline.source.commit
          || checkout.creation.branch !== checkout.name) throw new CoreError('WORKTREE_CHANGED', 'Restore requires the persisted original creation identity.')
        return { row: checkout, baseline, creation: checkout.creation }
      })
      const fingerprint = digest([baselineId, itemId, payload.acknowledgeLoss])
      const key = 'restore:' + digest([this.actor.sourceInstanceId, this.actor.actorId, payload.commandId])
      const prior = await this.storage.transaction(this.instanceId, tx => tx.get<{ fingerprint: string; directory: string }>('worktree-baseline', key))
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'Restore each worktree with its original command identity.')
        if (prior.directory !== creation.path) throw changed()
        await this.ensureForItem(baselineId, itemId)
        return { baselineId, itemId, directory: prior.directory, environmentId: row.environmentId }
      }
      const source = await repository(baseline.source.root)
      if (source.identity !== baseline.source.identity || source.adminId !== baseline.source.adminId
        || source.repositoryId !== baseline.source.repositoryId || this.pending.has(row.id)) throw changed()
      const occupied = await lstat(creation.path).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      if (occupied) throw new CoreError('WORKTREE_CHANGED', 'The original path is occupied. Retain the directory and review it with Main.')
      await this.service().createWorktree(row.sessionId, baseline.source.root, row.name, baseline.source.commit, creation)
      const identity = await repository(creation.path)
      if (identity.repositoryId !== source.repositoryId || identity.branch !== row.name || identity.commit !== baseline.source.commit) throw changed()
      const priorEnvironment = this.active.get(row.environmentId)
      if (priorEnvironment) {
        this.active.delete(row.environmentId)
        const position = this.environments.indexOf(priorEnvironment)
        if (position >= 0) this.environments.splice(position, 1)
        await priorEnvironment.close()
      }
      await commandTransaction(this.storage, this.instanceId, async tx => {
        await this.validateIn(tx, baselineId)
        await tx.replace('worktree-checkout', row.id, { ...row, identity, state: 'creating' })
        await tx.insert('worktree-baseline', key, { fingerprint, directory: creation.path })
      })
      const environment = await this.ensureForItem(baselineId, itemId)
      return { baselineId, itemId, directory: environment.config.root, environmentId: environment.config.id }
    }
    const selected = selection(payload.selected ?? [])
    identifier(payload.environmentId, 'environmentId')
    const environmentId = payload.environmentId as string
    this.environment(environmentId)
    if (endpoint === 'worktree-baseline' && selected.length && (!payload.previewId || !payload.expectedVersion)) {
      throw new CoreError('WORKTREE_PREVIEW_REQUIRED', 'Review and confirm one consistent selected-file snapshot before pinning it.')
    }
    this.service()
    const id = digest([endpoint, this.actor.sourceInstanceId, this.actor.actorId, payload.commandId])
    const input = digest([environmentId, selected, payload.previewId ?? null, payload.expectedVersion ?? null])
    const existing = await this.storage.transaction(this.instanceId, async tx => {
      await this.admission(tx)
      return tx.get<{ fingerprint: string }>('worktree-baseline', 'command:' + id)
    })
    if (existing) {
      if (existing.fingerprint !== input) throw new CoreError('IDENTITY_CONFLICT', 'This baseline command was used for another selection.')
      return this.storage.transaction(this.instanceId, async tx => {
        const baseline = await tx.get<WorktreeBaseline>('worktree-baseline', id)
        if (!baseline) throw changed()
        return this.view({ ...baseline, files: await loadContent<SelectedFile[]>(tx, id) })
      })
    }
    let baseline: WorktreeBaseline
    if (endpoint === 'worktree-baseline' && payload.previewId) {
      identifier(payload.previewId, 'previewId')
      const preview = await this.storage.transaction(this.instanceId, tx => tx.get<WorktreeBaseline>('worktree-baseline', payload.previewId as string))
      if (!preview || preview.state !== 'preview' || preview.actorId !== this.actor.actorId || preview.sourceInstanceId !== this.actor.sourceInstanceId
        || preview.environmentId !== environmentId || preview.version !== payload.expectedVersion || canonicalJson(selected) !== canonicalJson(preview.selected)) throw changed()
      const files = await this.storage.transaction(this.instanceId, tx => loadContent<SelectedFile[]>(tx, preview.id))
      baseline = { ...preview, files, id, state: 'active' }
    } else {
      const source = await repository(this.environment(environmentId).config.root)
      const files = await capture(source.root, source.commit, selected)
      baseline = { id, environmentId, source, selected, files, version: digest([source, files]),
        actorId: this.actor.actorId, sourceInstanceId: this.actor.sourceInstanceId,
        state: endpoint === 'worktree-preview' ? 'preview' : 'active', createdAt: Date.now() }
    }
    const currentSource = await repository(this.environment(environmentId).config.root)
    const currentFiles = await capture(currentSource.root, currentSource.commit, selected)
    if (digest([currentSource, currentFiles]) !== baseline.version) throw changed()
    return commandTransaction(this.storage, this.instanceId, async tx => {
      await this.admission(tx)
      this.environment(environmentId)
      const prior = await tx.get<{ fingerprint: string }>('worktree-baseline', 'command:' + id)
      if (prior) {
        if (prior.fingerprint !== input) throw new CoreError('IDENTITY_CONFLICT', 'This baseline command was used for another selection.')
        const stored = await tx.get<WorktreeBaseline>('worktree-baseline', id)
        if (!stored) throw changed()
        return this.view({ ...stored, files: await loadContent<SelectedFile[]>(tx, id) })
      }
      await storeContent(tx, id, baseline.files)
      await tx.insert('worktree-baseline', id, { ...baseline, files: [] })
      await tx.insert('worktree-baseline', 'command:' + id, { fingerprint: input })
      return this.view(baseline)
    })
  }

  ensureForItem(baselineId: string, itemId: string, environmentId?: string) {
    identifier(baselineId, 'baselineId'); identifier(itemId, 'itemId')
    const key = digest([baselineId, itemId])
    const pending = this.pending.get(key)
    if (pending) return pending
    const operation = this.create(baselineId, itemId, environmentId).finally(() => this.pending.delete(key))
    this.pending.set(key, operation)
    return operation
  }

  private async create(baselineId: string, itemId: string, environmentId?: string) {
    const { baseline, checkout } = await commandTransaction(this.storage, this.instanceId, async tx => {
      const baseline = await this.validateIn(tx, baselineId, environmentId)
      const id = digest([baselineId, itemId])
      let checkout = await tx.get<WorktreeCheckout>('worktree-checkout', id)
      if (!checkout) {
        const owner = randomUUID()
        checkout = { id, baselineId, itemId, sessionId: owner, name: 'superagent-' + owner,
          environmentId: 'worktree-' + id.slice(0, 32), state: 'creating', createdAt: Date.now() }
        await tx.insert('worktree-checkout', id, checkout)
      }
      return { baseline, checkout }
    })
    try {
      const sessions = this.service()
      const source = await repository(baseline.source.root)
      if (source.identity !== baseline.source.identity || source.repositoryId !== baseline.source.repositoryId || source.adminId !== baseline.source.adminId) throw changed()
      const creation = checkout.creation ?? await sessions.createWorktree(checkout.sessionId, baseline.source.root, checkout.name, baseline.source.commit)
      if (creation.baseCommit !== baseline.source.commit || creation.repositoryRoot !== baseline.source.root || creation.branch !== checkout.name) throw changed()
      const actual = await repository(creation.path)
      if (actual.repositoryId !== baseline.source.repositoryId || actual.branch !== checkout.name) throw changed()
      if (checkout.identity && (actual.identity !== checkout.identity.identity || actual.adminId !== checkout.identity.adminId)) throw changed()
      if (!checkout.identity || checkout.state === 'creating') {
        if (actual.commit !== baseline.source.commit) throw changed()
        await commandTransaction(this.storage, this.instanceId, async tx => {
          await this.validateIn(tx, baselineId, environmentId)
          await tx.replace('worktree-checkout', checkout.id, { ...checkout, creation, identity: actual })
        })
        await applySnapshot(creation.path, baseline.files)
      }
      const config = this.environment(baseline.environmentId).config
      const existing = this.environments.find(row => row.config.id === checkout.environmentId)
      const environment = existing ?? await LocalEnvironment.open({ ...config, id: checkout.environmentId, root: creation.path },
        (argv, signal) => sessions.confineWorktree(creation.path, argv, signal))
      await commandTransaction(this.storage, this.instanceId, async tx => {
        await this.validateIn(tx, baselineId, environmentId)
        const { reason: _reason, ...current } = checkout
        await tx.replace('worktree-checkout', checkout.id, { ...current, creation, identity: actual, state: 'ready' })
      })
      this.register(environment)
      this.active.set(environment.config.id, environment)
      return environment
    } catch (error) {
      await commandTransaction(this.storage, this.instanceId, async tx => {
        const current = await tx.get<WorktreeCheckout>('worktree-checkout', checkout.id)
        if (current) await tx.replace('worktree-checkout', checkout.id, { ...current, state: current.state === 'creating' ? 'creating' : 'waiting',
          reason: error instanceof CoreError ? error.code : 'WORKTREE_UNAVAILABLE' })
      })
      throw error
    }
  }

  async recover() {
    const rows = await this.storage.transaction(this.instanceId, checkoutRecords)
    for (const row of rows) {
      const baseline = await this.storage.transaction(this.instanceId, tx => this.validateIn(tx, row.baselineId)).catch(() => undefined)
      if (!baseline) continue
      if (row.creation && !await lstat(row.creation.path).catch(() => undefined)) {
        await commandTransaction(this.storage, this.instanceId, async tx => {
          await tx.replace('worktree-checkout', row.id, { ...row, state: 'waiting', reason: 'WORKTREE_RESTORE_REVIEW' })
        })
        continue
      }
      await this.ensureForItem(row.baselineId, row.itemId).catch(() => undefined)
    }
  }
}

async function checkoutRecords(tx: AsyncTx) {
  const rows: WorktreeCheckout[] = []
  let after: string | undefined
  do {
    const page = await tx.scan<WorktreeCheckout>('worktree-checkout', { limit: 100, ...(after ? { after } : {}) })
    rows.push(...page.items.map(item => item.value))
    after = page.cursor
  } while (after)
  return rows
}

export async function worktreeScopeIn(tx: AsyncTx, brief: MainWorkBrief, itemId: string, trigger: Work['trigger']) {
  const item = await tx.get<MainWorkItem>('work-item', itemId)
  const isolation = brief?.isolation
  if (!isolation || !item || item.workBriefId !== brief.id) throw changed()
  const baselineId = item.ref && isolation.byRef && Object.hasOwn(isolation.byRef, item.ref) ? isolation.byRef[item.ref]! : isolation.baselineId
  const baseline = await tx.get<WorktreeBaseline>('worktree-baseline', baselineId)
  const checkout = await tx.get<WorktreeCheckout>('worktree-checkout', digest([baselineId, item.id]))
  if (!baseline || baseline.state !== 'active' || baseline.actorId !== trigger.source.actorId
    || baseline.sourceInstanceId !== trigger.source.sourceInstanceId || checkout?.state !== 'ready'
    || checkout.itemId !== itemId || checkout.baselineId !== baseline.id || checkout.environmentId !== trigger.environmentId
    || !checkout.creation || checkout.creation.baseCommit !== baseline.source.commit || !checkout.identity) {
    throw new CoreError('WORKTREE_DENIED', 'Restore the original authorized worktree identity before continuing.')
  }
  return { baseline, checkout, creation: checkout.creation, identity: checkout.identity }
}

export async function assertWorktreeAssignmentIn(tx: AsyncTx, ticketId: string, trigger: Work['trigger'], environment: ExecutionEnvironment,
  environments: readonly ExecutionEnvironment[]) {
  const link = await tx.get<{ workItemId: string; workBriefId: string }>('work-ticket', ticketId)
  const brief = link && await tx.get<MainWorkBrief>('work-brief', link.workBriefId)
  if (!brief?.isolation || !link) return false
  const { baseline, checkout, creation, identity } = await worktreeScopeIn(tx, brief, link.workItemId, trigger)
  const original = environments.find(row => row.config.id === baseline.environmentId)
  if (!original || baseline.source.root !== original.config.root || checkout.environmentId !== environment.config.id
    || creation.path !== environment.config.root) throw changed()
  original.authorize({ instanceId: tx.instanceId, actorId: trigger.source.actorId })
  environment.authorize({ instanceId: tx.instanceId, actorId: trigger.source.actorId })
  const actual = await repository(environment.config.root)
  if (actual.identity !== identity.identity || actual.adminId !== identity.adminId
    || actual.repositoryId !== baseline.source.repositoryId || actual.branch !== checkout.name) throw changed()
  return true
}
