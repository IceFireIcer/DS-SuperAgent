import { createHash } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import type { RoleModel, RoleProfile } from './config.js'
import { CoreError, identifier } from './model.js'
import { createRolePreset } from './role-presets.js'
import { validateWorkerModelPool, type WorkerModelPool } from './worker-model-pool.js'
import type { AsyncTx, Storage } from './storage.js'

export interface WorkerProfile {
  id: string
  name: string
  engine: 'dsh'
  model: { mode: 'follow-worker' } | { mode: 'fixed'; route: RoleModel } | WorkerModelPool
  instructions: string
  skills: string[]
  mcp: string[]
  agentPlugins?: string[]
  requiredActions?: ('read' | 'write' | 'command')[]
}
export interface WorkerProfileEntry {
  id: string
  instanceId: string
  profile: WorkerProfile
  revision: number
  status: 'active' | 'deleted'
  createdAt: number
  updatedAt: number
}
export interface WorkerProfileRef { profileId: string; revision: number }
export type WorkerSelections = (WorkerProfileRef | null)[]
interface Receipt { digest: string; ref: WorkerProfileRef }

const versionKey = (ref: WorkerProfileRef) => JSON.stringify([ref.profileId, ref.revision])
const unavailable = () => new CoreError('PRESET_REVISION_CONFLICT', 'The selected Worker Profile revision is unavailable.')

function requireWorkerEngine(engine: unknown) {
  // Stored profiles from before engine selection use the native Worker.
  if (engine !== undefined && engine !== 'dsh') {
    throw new CoreError('UNAVAILABLE', 'This engine has no verified independent Worker admission. Inspect worker-engine-status for its public API blockers.')
  }
}

function references(value: unknown) {
  if (!Array.isArray(value) || value.length > 20 || new Set(value).size !== value.length) {
    throw new CoreError('INVALID_INPUT', 'Choose up to 20 distinct capability references of each kind.')
  }
  for (const id of value) identifier(id, 'capabilityId')
  return [...value] as string[]
}

function validateProfile(value: unknown): WorkerProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['id', 'name', 'model', 'instructions', 'skills', 'mcp', 'agentPlugins', 'engine', 'requiredActions'].includes(key))) {
    throw new CoreError('INVALID_INPUT', 'Only reusable Worker configuration fields are accepted.')
  }
  const { id, name, model, instructions, skills, mcp, agentPlugins = [], engine, requiredActions } = value as WorkerProfile
  if (requiredActions !== undefined && (!Array.isArray(requiredActions) || new Set(requiredActions).size !== requiredActions.length
    || requiredActions.some(action => !['read', 'write', 'command'].includes(action)))) {
    throw new CoreError('INVALID_INPUT', 'Select required Worker actions without granting them.')
  }
  requireWorkerEngine(engine)
  if (!model || typeof model !== 'object' || Array.isArray(model)
    || !(model.mode === 'follow-worker' && Object.keys(model).length === 1
      || model.mode === 'fixed' && Object.keys(model).every(key => key === 'mode' || key === 'route')
      || model.mode === 'pool')) {
    throw new CoreError('INVALID_INPUT', 'Choose a fixed model, a model pool or the current Worker role.')
  }
  // Presets validate instructions and model fields. Capability IDs are resolved at execution time.
  const preset = createRolePreset({ id, name, instructions, skills: [],
    model: model.mode === 'fixed' ? model.route : { provider: 'worker', model: 'inherited' } })
  const skillIds = references(skills)
  const mcpIds = references(mcp)
  const pluginIds = references(agentPlugins)
  const ids = [...skillIds, ...mcpIds, ...pluginIds]
  if (new Set(ids).size !== ids.length) throw new CoreError('INVALID_INPUT', 'A capability has one kind.')
  return { id, name, engine: 'dsh', instructions, skills: skillIds, mcp: mcpIds,
    ...(pluginIds.length ? { agentPlugins: pluginIds } : {}),
    ...(requiredActions?.length ? { requiredActions: [...requiredActions] } : {}),
    model: model.mode === 'pool' ? validateWorkerModelPool(model)
      : model.mode === 'fixed' ? { mode: 'fixed', route: preset.model } : { mode: 'follow-worker' } }
}

export async function validateWorkerSelections(tx: AsyncTx, refs: WorkerSelections) {
  if (!Array.isArray(refs) || !refs.length || refs.length > 4 || !refs.some(Boolean)) {
    throw new CoreError('INVALID_INPUT', 'Select a Worker Profile for at least one of up to four items.')
  }
  for (const ref of refs) {
    if (ref === null) continue
    if (!ref || typeof ref !== 'object' || Object.keys(ref).some(key => key !== 'profileId' && key !== 'revision')) {
      throw new CoreError('INVALID_INPUT', 'Choose a saved Worker Profile and revision.')
    }
    identifier(ref.profileId, 'profileId')
    const entry = await tx.get<WorkerProfileEntry>('worker-profile', ref.profileId)
    if (!entry || entry.status !== 'active' || entry.revision !== ref.revision) throw unavailable()
    requireWorkerEngine(entry.profile.engine)
  }
}

async function versionIn(tx: AsyncTx, ref: WorkerProfileRef) {
  const entry = await tx.get<WorkerProfileEntry>('worker-profile-version', versionKey(ref))
  if (!entry || entry.instanceId !== tx.instanceId || entry.id !== ref.profileId || entry.revision !== ref.revision) throw unavailable()
  return entry
}

export async function selectedWorkerIn(tx: AsyncTx, workItemId: string) {
  const ref = await tx.get<WorkerProfileRef>('worker-profile-selection', workItemId)
  if (!ref) return
  const entry = await versionIn(tx, ref)
  requireWorkerEngine(entry.profile.engine)
  return entry
}

export function applyWorkerProfile(worker: RoleProfile, profile: WorkerProfile): RoleProfile {
  requireWorkerEngine(profile.engine)
  return { ...worker, name: profile.name,
    ...(profile.model.mode === 'fixed' ? { model: profile.model.route, modelSource: 'custom' as const } : {}),
    instructions: [worker.instructions, profile.instructions].filter(Boolean).join('\n\n') }
}

export class WorkerProfileStore {
  constructor(private readonly storage: Storage, private readonly instanceId: string,
    private readonly assertHost: (tx: AsyncTx) => Promise<void>) {}

  async save(commandId: string, raw: unknown, expectedRevision: number) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw unavailable()
    const profile = validateProfile(raw)
    return this.write(commandId, profile.id, expectedRevision, profile)
  }

  async delete(commandId: string, profileId: string, expectedRevision: number) {
    identifier(profileId, 'profileId')
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw unavailable()
    return this.write(commandId, profileId, expectedRevision)
  }

  private async write(commandId: string, profileId: string, expectedRevision: number, profile?: WorkerProfile) {
    const input = profile ? [expectedRevision, profile] : ['delete', profileId, expectedRevision]
    const digest = createHash('sha256').update(canonicalJson(input)).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      await this.assertHost(tx)
      const prior = await tx.get<Receipt>('worker-profile-command', commandId)
      if (prior) {
        if (prior.digest !== digest) throw new CoreError('IDENTITY_CONFLICT', 'The profile command ID was reused.')
        return versionIn(tx, prior.ref)
      }
      const current = await tx.get<WorkerProfileEntry>('worker-profile', profileId)
      if ((current?.revision ?? 0) !== expectedRevision || current?.status === 'deleted') throw unavailable()
      const now = Date.now()
      // Existing work keeps its immutable selection even after a profile is retired.
      const entry: WorkerProfileEntry = { id: profileId, instanceId: this.instanceId, profile: profile ?? current!.profile,
        revision: expectedRevision + 1, status: profile ? 'active' : 'deleted', createdAt: current?.createdAt ?? now, updatedAt: now }
      const ref = { profileId, revision: entry.revision }
      if (current) await tx.replace('worker-profile', profileId, entry)
      else await tx.insert('worker-profile', profileId, entry)
      await tx.insert('worker-profile-version', versionKey(ref), entry)
      await tx.insert('worker-profile-command', commandId, { digest, ref })
      return entry
    })
  }

  list() {
    return this.storage.transaction(this.instanceId, async tx => {
      const entries: WorkerProfileEntry[] = []
      let after: string | undefined
      do {
        const page = await tx.scan<WorkerProfileEntry>('worker-profile', { limit: 100, ...(after ? { after } : {}) })
        entries.push(...page.items.map(item => item.value))
        after = page.cursor
      } while (after)
      return entries
    })
  }
}
