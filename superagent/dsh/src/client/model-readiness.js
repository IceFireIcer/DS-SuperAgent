import { ROLE_IDS } from './roles.js'

// Native providers can use their own authentication. Only an explicitly required key blocks selection.
function hasModelCredential(provider) {
  return provider.id === 'deepseek-account' || provider.key?.configured !== false
    || (provider.key.optional ?? provider.id !== 'deepseek-official')
}

export function selectableModels(provider) {
  if (!provider || provider.errorCode || provider.signedIn === false || !hasModelCredential(provider)) return []
  // The providers editor also shows declared routes which the live catalog can withhold.
  return provider.checkableModels ?? provider.models ?? []
}

export function modelChoices(providers, emptyLabel) {
  return providers.flatMap(provider => {
    const group = provider.name || provider.id
    const available = selectableModels(provider)
    if (!available.length && emptyLabel) return [{ group, label: emptyLabel, value: provider.id + '/', disabled: true }]
    return available.map(model => {
      const label = model.name || model.model || model.id
      const value = provider.id + '/' + (model.model ?? model.id)
      return { group, value, label, detail: value, title: label + ' · ' + value }
    })
  })
}

export function roleModelReady(model, providers) {
  if (!model || model.provider === 'unconfigured' || model.model === 'unconfigured') return false
  return selectableModels(providers.find(provider => provider.id === model.provider))
    .some(item => (item.model ?? item.id) === model.model)
}

export function modelReadiness(snapshot, { loading = false, failed = false } = {}) {
  const providers = snapshot?.providers ?? []
  const account = providers.find(provider => provider.id === 'deepseek-account')
  const official = providers.find(provider => provider.id === 'deepseek-official')
  const eligible = providers.filter(provider => !provider.errorCode && hasModelCredential(provider))
  const modelCount = eligible.reduce((count, provider) => count + selectableModels(provider).length, 0)
  const incomplete = providers.some(provider => provider.errorCode)
  const catalog = loading ? 'loading' : failed || !snapshot ? 'failed'
    : modelCount ? 'available' : incomplete ? 'failed' : 'empty'
  const roles = ROLE_IDS.map(role => {
    const model = snapshot?.roles?.[role]?.model
    const selected = model?.provider && model.provider !== 'unconfigured' && model.model && model.model !== 'unconfigured'
    return { role, ref: selected ? `${model.provider}/${model.model}` : '',
      ready: catalog === 'available' && roleModelReady(model, providers) }
  })
  return { catalog, roles, modelCount, providerCount: eligible.length, incomplete,
    signedIn: account?.signedIn ?? selectableModels(account).length > 0,
    ...(account?.errorCode === 'PROVIDER_AUTH_FAILED' ? { expired: true } : {}),
    ...(account?.signedIn && !account.errorCode && !account.models.length ? { emptyAccount: true } : {}),
    keyProvider: official?.key?.writable && !official.key.configured ? official.id : null }
}
