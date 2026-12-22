import type { RoleConfig } from './config.js'

// An old saved route can be an intentional selection, even if it equals Main.
export function resolveRoleModels(roles: RoleConfig): RoleConfig {
  const main = roles?.main?.model
  if (!main) return roles
  const resolved = { ...roles }
  for (const role of ['router', 'worker'] as const) {
    const profile = roles[role]
    if (!profile?.model || typeof profile.model !== 'object' || Array.isArray(profile.model)) continue
    const unset = profile.model.provider === 'unconfigured' || profile.model.model === 'unconfigured'
    const { modelSource = unset ? 'main' : 'custom' } = profile
    resolved[role] = modelSource === 'main'
      ? { ...profile, modelSource, model: { ...profile.model, provider: main.provider, model: main.model } }
      : { ...profile, modelSource }
  }
  return resolved
}
