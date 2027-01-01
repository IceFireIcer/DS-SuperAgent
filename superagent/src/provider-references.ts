import { createHash } from 'node:crypto'
import type { Engine } from './engine.js'
import type { RoleModel, StoredRoleConfig } from './config.js'
import type { RolePresetEntry } from './role-preset-store.js'
import type { WorkerProfileEntry } from './worker-profiles.js'
import { resolveRoleModels } from './role-models.js'
import { CoreError } from './model.js'

export interface ProviderReference {
  kind: 'role' | 'preset' | 'auxiliary' | 'profile' | 'pool'
  id: string
  name: string
  revision: number
  provider: string
  model: string
  follows?: 'main' | 'worker'
}

type Auxiliary = { purpose: string; revision: number; source?: 'main' | 'custom'; provider?: string; model?: string }

export async function providerReferences(engine: Engine, instanceId: string) {
  // Before the first explicit save, the active profile supplies virtual defaults.
  const defaults = await engine.getRoleConfig()
  return engine.productExtensionStorage().transaction(instanceId, async tx => {
    const stored = await tx.get<StoredRoleConfig>('role-config', 'role-config') ?? defaults
    const roles = resolveRoleModels(stored.roles)
    const refs: ProviderReference[] = []
    function add(kind: ProviderReference['kind'], id: string, name: string, revision: number,
      route: Partial<RoleModel> | undefined, follows?: ProviderReference['follows']) {
      if (!route?.provider || !route.model || route.provider === 'unconfigured' || route.model === 'unconfigured') return
      refs.push({ kind, id, name, revision, provider: route.provider, model: route.model, ...(follows ? { follows } : {}) })
    }
    for (const id of ['main', 'router', 'worker'] as const) {
      const role = roles[id]
      if (role) add('role', id, role.name, stored.revision, role.model, role.modelSource === 'main' ? 'main' : undefined)
    }
    for (const purpose of ['classification', 'summary', 'embedding']) {
      const model = await tx.get<Auxiliary>('auxiliary-model', purpose)
      if (!model) continue
      const follows = model.source === 'main'
      add('auxiliary', purpose, purpose, model.revision, follows ? roles.main?.model : model, follows ? 'main' : undefined)
    }
    for (const kind of ['role-preset', 'worker-profile'] as const) {
      let after: string | undefined
      do {
        const page = await tx.scan<RolePresetEntry | WorkerProfileEntry>(kind, { limit: 100, ...(after ? { after } : {}) })
        for (const { value } of page.items) {
          if (value.status !== 'active') continue
          const { id, revision } = value
          if ('preset' in value) {
            add('preset', id, value.preset.name, revision, value.preset.model)
            continue
          }
          const { name, model } = value.profile
          if (model.mode === 'fixed') add('profile', id, name, revision, model.route)
          else if (model.mode === 'follow-worker') add('profile', id, name, revision, roles.worker.model, 'worker')
          else for (const candidate of model.candidates) add('pool', id + '/' + candidate.id, name, revision, candidate)
        }
        after = page.cursor
      } while (after)
    }
    return refs
  })
}

export function providerImpact(references: ProviderReference[], provider: string) {
  const uses = references.filter(item => item.provider === provider)
  const impact = createHash('sha256').update(JSON.stringify([provider, uses])).digest('hex')
  return { references: uses, impact }
}

export function verifyProviderImpact(references: ProviderReference[], provider: string, expected: unknown,
  models: unknown, all: boolean) {
  const current = providerImpact(references, provider)
  const retained = new Set(Array.isArray(models) ? models.map(item => typeof item === 'string' ? item : item?.id) : [])
  const affected = current.references.some(use => all || use.kind === 'pool' || !retained.has(use.model))
  if ((affected || expected !== undefined) && expected !== current.impact) {
    throw new CoreError('CONFIG_REVISION_CONFLICT', 'The affected model references changed. Review them and try again.')
  }
}
