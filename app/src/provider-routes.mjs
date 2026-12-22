import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { PUBLIC_BASE_URL } from '@deepseek-ai/dsh-llm-deepseek'

const officialOrigin = new URL(PUBLIC_BASE_URL).origin
const defaultKey = 'DEEPSEEK_API_KEY'
const officialKey = 'DS_SUPERAGENT_OFFICIAL_API_KEY'
const baseName = 'DEEPSEEK_BASE_URL'
const providerRow = '@deepseek-ai/dsh-llm-pi-ai/provider'

function endpoint(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#]/u.test(value)) return undefined
  return url
}

function official(url) {
  return url?.origin === officialOrigin && ['', '/anthropic', '/v1'].includes(url.pathname.replace(/\/+$/u, ''))
}

// Keep migration evidence in the original layers. Never return these settings to the browser.
export function desktopProviderSources(profile, homeLayer = []) {
  const entries = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches, homeLayer])
  const config = id => entries.find(entry => entry.id === id)?.config ?? {}
  const deepseek = config('llm-deepseek')
  const legacy = Boolean(deepseek.__jsExpr || deepseek.baseURL && !official(endpoint(deepseek.baseURL)))
  const providers = { ...config('llm-pi-ai').providers }
  for (const entry of entries) {
    if (entry.name === providerRow && entry.config?.provider) providers[entry.config.provider] = entry.config
  }
  return { deepseek, legacy, providers, roles: config('superagent') }
}

function routeKey(provider, target) {
  const digest = createHash('sha256').update(JSON.stringify([provider, target])).digest('hex').slice(0, 24).toUpperCase()
  return 'DS_SUPERAGENT_ROUTE_' + digest
}

const recoveryName = 'DS_SUPERAGENT_GATEWAY_RECOVERY'
const gatewayBase = url => url.href.replace(/\/+$/u, '').replace(/\/v1$/u, '')
const digestOf = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function availableId(providers, name) {
  let id = name
  for (let suffix = 2; Object.hasOwn(providers, id); suffix++) id = name + '-' + suffix
  return id
}

// Write the source identity before DSH starts. Only a committed product transaction can
// release the official route on a later launch. The journal never stores credential values.
export function desktopGatewayJournal(profile) {
  const file = join(profile.dir, 'gateway-recovery.json')
  const prior = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  const installed = existsSync(join(dirname(dirname(profile.dir)), 'core', 'state.sqlite'))
  const save = value => {
    const pending = file + '.tmp'
    try {
      writeFileSync(pending, JSON.stringify(value), { mode: 0o600, flush: true })
      renameSync(pending, file)
    } finally { rmSync(pending, { force: true }) }
  }
  return { prior, installed, save }
}

function gatewayRecovery(sources, environmentRoute, journal, rows, overrides) {
  const { deepseek, legacy, roles, providers } = sources
  const prior = journal?.prior
  const fromEnvironment = !legacy && !deepseek.baseURL && (prior?.source === 'environment'
    || !prior && environmentRoute && (journal?.installed || Object.values(roles).some(role => role?.provider === 'deepseek-official')))
  if (!legacy && !fromEnvironment && !prior?.source) {
    if (journal && !prior) journal.save({ version: 1 })
    return
  }
  const source = legacy ? 'profile' : 'environment'
  const url = endpoint(legacy ? deepseek.baseURL : environmentRoute?.baseURL)
  const target = url && (legacy ? gatewayBase(url) : environmentRoute.baseURL)
  const declared = Array.isArray(deepseek.models) ? deepseek.models : []
  const ids = new Set(declared.map(model => typeof model === 'string' ? model : model?.id).filter(id => typeof id === 'string' && id))
  for (const id of prior?.required ?? []) ids.add(id)
  for (const role of [roles.main, roles.router, roles.worker]) {
    if (role?.provider === 'deepseek-official' && typeof role.model === 'string' && role.model !== 'unconfigured') ids.add(role.model)
  }
  if (!ids.size) for (const id of ['deepseek-flash', 'deepseek-v4-pro']) ids.add(id)
  const models = [...ids].map(id => ({ id }))
  const api = 'anthropic-messages'
  const original = deepseek.apiKeyEnv || defaultKey
  const identity = digestOf([source, target, api, original, declared])
  if (!target || prior?.source && prior.identity !== identity) {
    if (prior?.source === 'environment' && environmentRoute?.provider === prior.provider) {
      // A saved role can already point at this ID after a committed upgrade.
      rows.splice(rows.findIndex(row => row.config === environmentRoute), 1)
    }
    return { pending: true, reason: 'The original gateway configuration changed. Restore the original endpoint and restart.' }
  }
  if (fromEnvironment && environmentRoute) {
    for (const model of models) if (!environmentRoute.models.some(item => item.id === model.id)) environmentRoute.models.push(model)
  }
  const candidates = { ...providers }
  if (environmentRoute) candidates[environmentRoute.provider] = environmentRoute
  const equivalent = Object.entries(candidates).filter(([id, profile]) => {
    const address = endpoint(profile?.baseURL)
    if (id === 'deepseek-official' || profile?.api !== api || address?.href.replace(/\/+$/u, '') !== target || !profile.apiKeyEnv) return false
    return Array.isArray(profile.models) && models.every(({ id }) => profile.models.some(model => (model?.id ?? model) === id))
  })
  const matching = equivalent.length === 1 ? equivalent[0][0] : undefined
  const provider = prior?.provider ?? matching ?? availableId(candidates, 'deepseek-recovered-' + identity.slice(0, 10))
  const existing = candidates[provider]
  if ((existing && !equivalent.some(([id]) => id === provider)) || (!existing && prior?.reuse)
    || (prior?.provider && prior.reuse !== !!existing)) {
    return { pending: true, reason: 'The previous provider changed. Restore its endpoint, protocol and models, then restart.' }
  }
  let referenceName = existing?.apiKeyEnv
  if (!existing) {
    const dedicated = typeof original === 'string' && original !== defaultKey && original !== officialKey
      && !Object.values(candidates).some(profile => profile?.apiKeyEnv === original)
    const apiKeyEnv = dedicated ? original : routeKey(provider, target)
    referenceName = apiKeyEnv
    if (!dedicated) overrides.set(apiKeyEnv, undefined)
    rows.push({ id: 'desktop-gateway-' + provider, name: providerRow, config: {
      provider, displayName: 'Recovered DeepSeek gateway', api, baseURL: target, apiKeyEnv, models,
    } })
  }
  const reference = digestOf(referenceName)
  if (prior?.reference && prior.reference !== reference) {
    return { pending: true, reason: 'Check the original gateway settings and retry.' }
  }
  const record = { version: 1, source, identity, provider, reuse: !!existing, reference, required: prior?.required ?? [] }
  if (journal && !prior?.provider) journal.save(record)
  if (prior?.verified) return { pending: false }
  const supported = existing?.models?.map(model => model.id ?? model) ?? [...ids]
  overrides.set(recoveryName, { source: 'process', value: JSON.stringify({ identity, provider, target, api, models, supported }) })
  return { pending: true, complete(required) {
    if (!required) return journal?.save({ ...record, verified: true })
    // The product database opens after the profile. Re-evaluate equivalence on the
    // next boot if persisted roles require a model absent from the source profile.
    journal?.save({ version: 1, source, identity, required: [...new Set([...record.required, ...required])] })
  } }
}

// Credentials consult getFrom separately for inherited and dotenv values. Never pair
// one layer's gateway with another layer's key, including a later fallback lookup.
function routeEnvironment(environment, overrides) {
  return {
    get(name) {
      return overrides.has(name) ? overrides.get(name) : environment.get(name)
    },
    getFrom(name, sources) {
      if (!overrides.has(name)) return environment.getFrom(name, sources)
      const entry = overrides.get(name)
      return entry && sources.includes(entry.source) ? entry : undefined
    },
  }
}

export function desktopProviderRoutes(profile, homeLayer, environment, journal) {
  const sources = desktopProviderSources(profile, homeLayer)
  const { deepseek, legacy, providers } = sources
  const base = environment.get(baseName)
  const address = base?.value.trim()
  const url = endpoint(address)
  const mock = process.env.DS_SUPERAGENT_MOCK_MODEL === '1'
  const gateway = address && !official(url)
  const key = environment.get(defaultKey)
  const paired = base && key && base.source === key.source && base.path === key.path
  const overrides = new Map([[baseName, undefined], [recoveryName, undefined]])
  const declared = Object.values(providers).map(provider => provider?.apiKeyEnv).filter(Boolean)
  const rows = []
  let apiKeyEnv = deepseek.apiKeyEnv || defaultKey
  let baseURL = PUBLIC_BASE_URL
  if (mock) {
    if (!url || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || !paired || !key.value.trim()) {
      throw new Error('Desktop mock mode requires a loopback model URL and a matching mock credential.')
    }
    baseURL = address
    apiKeyEnv = 'DS_SUPERAGENT_MOCK_' + randomUUID().replaceAll('-', '')
    overrides.set(apiKeyEnv, key)
  } else if (legacy) {
    // Existing role bindings must stay inert even when a new official key already exists.
    apiKeyEnv = 'DS_SUPERAGENT_PENDING_' + randomUUID().replaceAll('-', '')
    overrides.set(apiKeyEnv, undefined)
  } else if (declared.includes(apiKeyEnv) || gateway && apiKeyEnv === defaultKey) {
    apiKeyEnv = officialKey
  }
  if (declared.includes(apiKeyEnv)) throw new Error('The official API needs a separate credential reference.')
  if (gateway || mock || legacy) overrides.set(defaultKey, undefined)
  let environmentRoute
  if (gateway && url && !mock) {
    const provider = availableId(providers, 'deepseek-environment')
    // The Pi adapter appends /v1/messages, whereas the DeepSeek adapter accepts a trailing /v1.
    const target = gatewayBase(url)
    const reference = routeKey(provider, target)
    overrides.set(reference, paired && !legacy && !declared.includes(defaultKey) ? key : undefined)
    environmentRoute = {
      provider, displayName: 'DeepSeek gateway (environment)', api: 'anthropic-messages',
      baseURL: target, apiKeyEnv: reference, models: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }],
    }
    rows.push({ id: 'desktop-gateway-' + provider, name: providerRow, config: environmentRoute })
  }
  const recovery = mock ? undefined : gatewayRecovery(sources, environmentRoute, journal, rows, overrides)
  if (recovery?.pending) {
    if (!legacy) apiKeyEnv = 'DS_SUPERAGENT_PENDING_' + randomUUID().replaceAll('-', '')
    overrides.set(apiKeyEnv, undefined)
    overrides.set(defaultKey, undefined)
    if (recovery.reason) overrides.set(recoveryName, { source: 'process', value: JSON.stringify({ reason: recovery.reason }) })
  } else if (recovery) {
    apiKeyEnv = officialKey
    if (deepseek.apiKeyEnv === officialKey || declared.includes(officialKey)) {
      apiKeyEnv = routeKey('deepseek-official', PUBLIC_BASE_URL)
      overrides.set(apiKeyEnv, undefined)
    }
  }
  // Individual rows survive dictionary edits and keep the original settings available for recovery.
  // Give every ambiguous destination an empty, destination-specific credential slot before any request.
  for (const [provider, profile] of Object.entries(providers)) {
    const reference = profile?.apiKeyEnv
    const shared = reference && (reference === defaultKey || reference === (deepseek.apiKeyEnv || defaultKey)
      || declared.indexOf(reference) !== declared.lastIndexOf(reference))
    if (!shared && !(provider === 'deepseek' && !reference && profile?.baseURL && !official(endpoint(profile.baseURL)))) continue
    const isolated = routeKey(provider, profile.baseURL)
    overrides.set(isolated, undefined)
    rows.push({ id: 'desktop-gateway-' + provider, name: providerRow, config: { ...profile, provider, apiKeyEnv: isolated } })
  }
  const config = deepseek.__jsExpr ? {} : { ...deepseek }
  if (legacy) delete config.models
  return {
    completeGatewayRecovery: recovery?.complete,
    environment: routeEnvironment(environment, overrides),
    patches: [{ id: 'llm-deepseek', config: { ...config, baseURL, apiKeyEnv } }, ...(rows.length ? [{ insert: rows }] : [])],
  }
}
