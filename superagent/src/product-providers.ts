import type { Context } from '@deepseek-ai/cordis'
import type { LlmConfigurableProvider as ProviderEntry, LlmDiscoveredModel, LlmModelDiscoveryRequest } from '@deepseek-ai/dsh-llm'
import { supportedProtocols } from '@deepseek-ai/dsh-llm-pi-ai'
import { contextEndpoint } from './role-context.js'
import { CoreError, identifier } from './model.js'

const PI_AI = 'llm-pi-ai'
const OFFICIAL = 'deepseek-official'
const ACCOUNT = 'deepseek-account'
const OFFICIAL_ORIGIN = 'https://api.deepseek.com'
const ROUTE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const MAX_MODELS = 500
const PROTOCOLS = supportedProtocols()
const CUSTOM_COMPAT: Record<string, Record<string, unknown>> = {
  'openai-completions': {
    supportsDeveloperRole: false,
    supportsStore: false,
    maxTokensField: 'max_tokens',
    requiresReasoningContentOnAssistantMessages: true,
  },
  'openai-responses': { supportsDeveloperRole: false },
}

type JsonRecord = Record<string, unknown>

interface ProviderSettings {
  describe(options: { redactSecrets: boolean }): Array<{
    ns: string
    value?: JsonRecord
    user?: JsonRecord
    base?: JsonRecord
    revision?: number
  }>
  mutate(namespace: string, operations: Array<{ op: 'set'; path: readonly string[]; value: unknown }
    | { op: 'unset'; path: readonly string[] }>, revision?: number): Promise<unknown>
}

interface ProviderCredentials {
  describe(reference: string): Promise<{ configured?: boolean; writable?: boolean }>
  set(reference: string, value: string): Promise<unknown>
  unset(reference: string): Promise<unknown>
}

const recordOf = (value: unknown): JsonRecord | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined

const profileAt = (value: unknown, path: readonly string[]) => path.reduce<unknown>((current, key) => {
  const record = recordOf(current)
  return record ? record[key] : undefined
}, value)

const displayNameOf = (name: unknown, id: string) => typeof name === 'string' && name.trim() ? name.trim() : id
export const keyRefFor = (provider: string) => provider === OFFICIAL ? 'DEEPSEEK_API_KEY' : `${provider.toUpperCase().replace(/[^A-Z0-9]+/gu, '_')}_API_KEY`

function invalid(message: string) {
  return new CoreError('INVALID_INPUT', message)
}

const refOf = (profile: unknown) => {
  const ref = recordOf(profile)?.apiKeyEnv
  return typeof ref === 'string' && ref.trim() ? ref : undefined
}

const pendingMigration = (profile: unknown) => refOf(profile)?.startsWith('DS_SUPERAGENT_PENDING_') === true

function routeInfo(entry: ProviderEntry, profile: unknown) {
  const route = providerRouteInfo(profile, entry.defaultBaseURL)
  if (entry.provider === OFFICIAL && route.endpoint === OFFICIAL_ORIGIN + '/anthropic') {
    return { api: 'anthropic-messages', endpoint: OFFICIAL_ORIGIN }
  }
  return route
}

const checkable = (entry: ProviderEntry) => entry.settingsNs === PI_AI || entry.provider === OFFICIAL
  || entry.settingsNs.startsWith('desktop-gateway-')

const acceptsKey = (entry: ProviderEntry) => !entry.nativeAuth || entry.nativeAuth.env.some(name =>
  !entry.baseURLEnv?.includes(name) && !/oauth/iu.test(name))

function keyTarget(entry: ProviderEntry, profile: unknown) {
  if (entry.provider === ACCOUNT) return undefined
  const explicit = refOf(profile)
  if (explicit) return { reference: explicit, bind: false }
  if (entry.provider === OFFICIAL) return { reference: keyRefFor(OFFICIAL), bind: false }
  // Provider rows supplied by another layer can use their named key, but the dictionary cannot edit their settings.
  if (entry.settingsNs !== PI_AI || !profile || !acceptsKey(entry)) return undefined
  return { reference: keyRefFor(entry.provider), bind: true }
}

async function keyView(entry: ProviderEntry, profile: unknown, credentials?: ProviderCredentials) {
  const target = keyTarget(entry, profile)
  if (!target || !credentials) return undefined
  const info = await credentials.describe(target.reference).catch(() => undefined)
  if (!info) return undefined
  // A reference-free profile uses adapter-native authentication until the user explicitly saves a key.
  if (target.bind) return info.writable === false ? undefined : { configured: false, writable: true, optional: true }
  return { configured: info.configured === true, writable: info.writable !== false,
    ...(entry.settingsNs === PI_AI ? { optional: false } : {}) }
}

function checkKey(value: unknown) {
  const key = typeof value === 'string' ? value.trim() : ''
  if (key === '') throw invalid('Enter the API key.')
  if (Buffer.byteLength(key) > 16384 || /[\r\n]/u.test(String(value))) throw invalid('Enter one nonempty API key without line breaks.')
  if (/^[A-Za-z_][A-Za-z0-9_]*=[^=]/u.test(key)) throw invalid('Paste only the key, not a NAME=value line.')
  if (/^(["']).*\1$/u.test(key)) throw invalid('Paste the key without quotes.')
  if (!/^[\x21-\x7E]+$/u.test(key)) throw invalid('An API key has no spaces or special characters.')
  return key
}

function checkEndpoint(value: unknown) {
  const text = typeof value === 'string' ? value.trim() : ''
  let url: URL
  try { url = new URL(text) } catch { throw invalid('Enter the endpoint as an http or https address.') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid('Enter the endpoint as an http or https address.')
  if (url.username || url.password || text.includes('?') || text.includes('#')) {
    throw invalid('Enter a base URL without credentials, a query or a fragment.')
  }
  return text
}

// Gateway paths can contain credentials. Only expose the origin and standard API suffixes.
export function providerRouteInfo(profile: unknown, defaultBaseURL?: string) {
  const value = recordOf(profile)
  const api = typeof value?.api === 'string' && ROUTE_ID.test(value.api) ? value.api : undefined
  const base = typeof value?.baseURL === 'string' ? value.baseURL : defaultBaseURL
  const url = base && URL.canParse(base) ? new URL(base) : undefined
  if (!url || !['http:', 'https:'].includes(url.protocol)) return { api }
  const path = url.pathname.replace(/\/+$/u, '')
  const suffix = path.match(/\/(?:v1|v1beta|anthropic)$/u)?.[0] ?? ''
  return { api, endpoint: `${url.origin}${path === suffix ? '' : '/…'}${suffix}` }
}

function protocolMismatch() {
  return new CoreError('PROVIDER_PROTOCOL_MISMATCH', 'The endpoint did not accept this protocol. Check the base URL and protocol.')
}

function missingModel() {
  return new CoreError('MODEL_NOT_FOUND', 'The provider could not find this model. Check the model ID or refresh the model list.')
}

function authFailed() {
  return new CoreError('PROVIDER_AUTH_FAILED', 'Check the provider API key and model access.')
}

// Both thrown LlmErrors and terminal stream failures can include provider-controlled diagnostics.
export function classifyProviderError(error: unknown) {
  const outer = recordOf(error)
  const failure = recordOf(outer?.failure) ?? outer
  const code = typeof failure?.code === 'string' ? failure.code : ''
  const message = typeof failure?.message === 'string' ? failure.message.slice(0, 2048) : ''
  const detail = `${code} ${message}`
  const httpCode = /^HTTP_(\d{3})$/u.exec(code)?.[1]
  const status = Number(failure?.status ?? failure?.statusCode ?? httpCode ?? message.match(/(?:^|\b(?:http|status)[: ]+)([45]\d\d)\b/iu)?.[1])
  if (code === 'ACCOUNT_SIGN_IN_REQUIRED' || code === 'ACCOUNT_TOKEN_INVALID') {
    return new CoreError('PROVIDER_AUTH_FAILED', 'Sign in to DeepSeek')
  }
  if (status === 401 || status === 403 || ['AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL'].includes(code)) return authFailed()
  if (['UNKNOWN_MODEL', 'MODEL_UNSUPPORTED', 'CLIENT_UPGRADE_REQUIRED'].includes(code)) return missingModel()
  if (['DISCOVERY_UNSUPPORTED', 'MALFORMED_RESPONSE', 'INVALID_RESPONSE'].includes(code)) return protocolMismatch()
  if (status >= 500 || status === 408 || status === 429 || ['SERVER', 'RATE_LIMIT', 'QUOTA', 'ACCOUNT_QUOTA', 'TRANSPORT', 'STREAM_CLOSED'].includes(code)
    || /timeout|timed out|unavailable|connection|network|fetch failed|ECONNREFUSED|ENOTFOUND/iu.test(detail)) {
    return new CoreError('PROVIDER_UNAVAILABLE', 'The model service is unavailable. Check the endpoint or try again later.')
  }
  if (/model[ _-](?:not[ _-]found|unknown)|(?:unknown|invalid|unsupported)[ _-]model|\bmodel\b.{0,120}\b(?:not found|does not exist)\b/iu.test(detail)) {
    return missingModel()
  }
  if ([400, 404, 405, 415, 422].includes(status) || /protocol|unsupported api|empty_response|invalid response|unexpected token/iu.test(detail)) {
    return protocolMismatch()
  }
  return new CoreError('PROVIDER_REQUEST_FAILED', 'The model request failed. Check the provider settings.')
}

function revisionConflict() {
  return new CoreError('CONFIG_REVISION_CONFLICT', 'The provider settings changed in another window; refresh the models and try again.')
}

export function createProductProviders(context: Context) {
  // An explicit sample establishes only that this particular adapter answered for the selected model.
  const samples = new Map<string, { revision: number | undefined; destination: string; checkedAt: number;
    api?: string; endpoint?: string; nonemptyText: true; usageReported: boolean }>()
  const llm = () => context.get('llm')!
  const seams = () => {
    const settings = context.get('settings') as unknown as ProviderSettings | undefined
    const credentials = context.get('credentials') as unknown as ProviderCredentials | undefined
    const service = llm()
    return settings && credentials && service
      ? { settings, credentials, llm: service } : undefined
  }
  const usable = () => {
    const found = seams()
    if (!found) throw new CoreError('INVALID_CONFIG', 'This DSH cannot set up model providers.')
    return found
  }
  const sections = (settings: ProviderSettings) => new Map(settings.describe({ redactSecrets: true }).map(section => [section.ns, section]))
  const profileOf = (entry: ProviderEntry, map: Map<string, ReturnType<ProviderSettings['describe']>[number]>,
    layer: 'value' | 'user' | 'base' = 'value') => profileAt(map.get(entry.settingsNs)?.[layer], entry.settingsPath)
  const entryOf = (provider: string) => llm().listConfigurableProviders().find(entry => entry.provider === provider)

  function sharedReference(provider: string, reference: string, map: ReturnType<typeof sections>) {
    return llm().listConfigurableProviders().some(other => {
      if (other.provider === provider || other.provider === ACCOUNT) return false
      const profile = profileOf(other, map)
      if (other.provider === OFFICIAL) return (refOf(profile) ?? keyRefFor(OFFICIAL)) === reference
      if (!profile) return false
      return refOf(profile) === reference || (!refOf(profile) && other.nativeAuth?.env.includes(reference))
    })
  }

  function routeProblem(entry: ProviderEntry, map: ReturnType<typeof sections>) {
    const profile = profileOf(entry, map)
    if (pendingMigration(profile)) return new CoreError('INVALID_CONFIG', 'The previous gateway needs verification before this route can be used.')
    const target = keyTarget(entry, profile)
    if (target && !target.bind && sharedReference(entry.provider, target.reference, map)) {
      return new CoreError('PROVIDER_AUTH_FAILED', 'This credential is shared. Enter a separate API key for this provider.')
    }
  }

  // An authenticated account can have zero compatible models. A profile without
  // the account service can still advertise a live list through its adapter.
  async function accountCatalog(name?: string) {
    const account = context.get('deepseekAccount') as { getState(): Promise<{ status: string }> } | undefined
    let signedIn = false
    try {
      if (account) {
        signedIn = (await account.getState()).status === 'credential-stored'
        if (!signedIn) return
      }
      const listed = await llm().listModels(ACCOUNT)
      if (!signedIn && !listed.length) return
      const models = listed.map(({ id, name }) => ({ provider: ACCOUNT, model: id, ref: ACCOUNT + '/' + id, name: name ?? id }))
      return { id: ACCOUNT, name: name || 'DeepSeek Account', signedIn: true, models }
    } catch (error) {
      const { code: errorCode } = classifyProviderError(error)
      return { id: ACCOUNT, name: name || 'DeepSeek Account', models: [], errorCode,
        signedIn: signedIn && errorCode !== 'PROVIDER_AUTH_FAILED' }
    }
  }

  async function providerCatalog(only?: ReadonlySet<string>) {
    const service = llm()
    const settings = context.get('settings') as unknown as ProviderSettings | undefined
    const credentials = context.get('credentials') as unknown as ProviderCredentials | undefined
    const map = settings ? sections(settings) : undefined
    const directory = new Map(service.listConfigurableProviders().map(entry => [entry.provider, entry] as const))
    const providers = []
    for (const { id, name } of service.listProviders()) {
      if (only && !only.has(id)) continue
      if (id === ACCOUNT) {
        const account = await accountCatalog(name)
        if (account) providers.unshift(account)
        continue
      }
      const entry = directory.get(id)
      const problem = entry && map && routeProblem(entry, map)
      const key = entry && map && !problem && await keyView(entry, profileOf(entry, map), credentials)
      let errorCode = problem?.code
      const models = problem ? [] : await service.listModels(id).catch(error => {
        errorCode = classifyProviderError(error).code
        return []
      })
      providers.push({ id, name: name ?? id,
        ...(entry && map && (id === OFFICIAL || only) ? routeInfo(entry, profileOf(entry, map)) : {}),
        models: models.map(model => ({ provider: id, model: model.id, ref: `${id}/${model.id}`, name: model.name ?? model.id })),
        ...(errorCode ? { errorCode } : {}),
        ...(key ? { key } : {}) })
    }
    return providers
  }

  async function setProviderKey(provider: string, value: unknown) {
    const { settings, credentials } = usable()
    const map = sections(settings)
    const entry = entryOf(provider)
    const target = entry && keyTarget(entry, profileOf(entry, map))
    if (!entry || !target || (target.bind && value === null)) throw invalid(`${provider} takes no API key here.`)
    const key = value === null ? null : checkKey(value)
    const problem = routeProblem(entry, map)
    if (problem && (key === null || entry.settingsNs !== PI_AI)) throw problem
    const bind = target.bind || !!problem
    let reference = target.reference
    if (bind && sharedReference(provider, reference, map)) reference = 'DS_SUPERAGENT_' + keyRefFor(provider)
    if (sharedReference(provider, reference, map)) throw authFailed()
    try {
      const info = await credentials.describe(reference)
      if (info.writable === false) throw invalid(`The API key for ${provider} is set outside this product.`)
      const section = map.get(entry.settingsNs)
      const path = [...entry.settingsPath, 'apiKeyEnv']
      if (key === null) {
        await credentials.unset(reference)
        if (entry.settingsNs === PI_AI && entry.declared === false && !recordOf(profileOf(entry, map))?.baseURL && reference === keyRefFor(provider)
          && refOf(profileOf(entry, map, 'user')) === reference && !refOf(profileOf(entry, map, 'base'))) {
          await updateProviders(settings, [{ op: 'unset', path }], section?.revision)
        }
      } else {
        if (bind) await updateProviders(settings, [{ op: 'set', path, value: reference }], section?.revision)
        await credentials.set(reference, key)
      }
    } catch (error) {
      if (error instanceof CoreError) throw error
      throw new CoreError('INVALID_CONFIG', 'The provider key could not be changed.')
    }
    return { provider, configured: key !== null }
  }

  const modelEntry = (model: unknown) => {
    const value = typeof model === 'string' ? { id: model } : recordOf(model)
    const id = typeof value?.id === 'string' ? value.id.trim() : ''
    if (id === '') throw invalid('Every model needs an id.')
    identifier(id, 'Model ID')
    const name = typeof value?.name === 'string' && value.name.trim() ? value.name.trim() : undefined
    const contextWindow = Number.isInteger(value?.contextWindow) && Number(value?.contextWindow) > 0 ? Number(value?.contextWindow) : undefined
    const maxTokens = Number.isInteger(value?.maxTokens) && Number(value?.maxTokens) > 0 ? Number(value?.maxTokens) : undefined
    const rawInput = Array.isArray(value?.inputModalities) ? value.inputModalities
      : Array.isArray(value?.input) ? value.input : []
    const input = rawInput.filter((kind): kind is string => typeof kind === 'string')
    return { id, ...(name ? { name } : {}), ...(contextWindow ? { contextWindow } : {}),
      ...(maxTokens ? { maxTokens } : {}), ...(input.length ? { input } : {}) }
  }

  const checkedProtocol = (value: unknown) => {
    const api = value === undefined ? PROTOCOLS[0] : value
    if (typeof api !== 'string' || !PROTOCOLS.includes(api)) throw protocolMismatch()
    return api
  }

  const modelFacts = (model: unknown) => {
    const value = recordOf(model)
    const contextWindow = value?.contextWindow
    const maxTokens = value?.maxTokens
    const input = Array.isArray(value?.inputModalities) ? value.inputModalities
      : Array.isArray(value?.input) ? value.input : undefined
    return {
      ...(Number.isSafeInteger(contextWindow) && Number(contextWindow) > 0 ? { contextWindow: Number(contextWindow) } : {}),
      ...(Number.isSafeInteger(maxTokens) && Number(maxTokens) > 0 ? { maxTokens: Number(maxTokens) } : {}),
      ...(input?.every(kind => typeof kind === 'string') && input.length ? { inputModalities: input } : {}),
    }
  }

  const customProfile = (body: JsonRecord) => {
    const api = checkedProtocol(body.api)
    if (Array.isArray(body.models) && body.models.length > MAX_MODELS) throw invalid(`At most ${MAX_MODELS} models can be kept.`)
    const models = Array.isArray(body.models) ? body.models.map(modelEntry) : []
    if (models.length === 0) throw invalid('Add at least one model.')
    if (new Set(models.map(model => model.id)).size !== models.length) throw invalid('Two models have the same id.')
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : ''
    return {
      ...(name ? { displayName: name } : {}),
      api,
      baseURL: checkEndpoint(body.baseURL),
      ...(CUSTOM_COMPAT[api] ? { compat: { ...CUSTOM_COMPAT[api] } } : {}),
      models,
    }
  }

  const listableProfile = (profile: unknown) => {
    const value = recordOf(profile)
    return typeof value?.baseURL === 'string' && !!value.baseURL && (value.api === undefined || PROTOCOLS.includes(String(value.api)))
  }

  async function providersView() {
    const found = seams()
    if (!found) return { available: false, providers: [], addable: [], protocols: PROTOCOLS }
    const map = sections(found.settings)
    const providers: JsonRecord[] = []
    const addable: Array<{ id: string; name: string; acceptsKey: boolean } & ReturnType<typeof routeInfo>> = []
    const directory = found.llm.listConfigurableProviders()
    const live = found.llm.listProviders?.() ?? []
    const active = new Set(live.map(entry => entry.id))
    for (const entry of directory) {
      if (entry.provider === ACCOUNT) continue
      const profile = profileOf(entry, map)
      const name = displayNameOf(entry.displayName, entry.provider)
      if (entry.settingsNs === PI_AI && profile === undefined && !active.has(entry.provider)) {
        if (entry.declared !== true) addable.push({ id: entry.provider, name, acceptsKey: acceptsKey(entry), ...routeInfo(entry, profile) })
        continue
      }
      const blocked = routeProblem(entry, map)
      const key = blocked ? entry.settingsNs === PI_AI ? { configured: false, writable: true, optional: false } : null
        : await keyView(entry, profile, found.credentials)
      let models: Array<{ id: string; ref: string; name: string; contextWindow?: number; maxTokens?: number;
        inputModalities?: unknown[] }> = []
      let problem = blocked ?? (entry.error ? classifyProviderError({ message: entry.error }) : undefined)
      try {
        if (!blocked) models = (await found.llm.listModels(entry.provider)).map(model => ({
          id: model.id, ref: `${entry.provider}/${model.id}`, name: model.name ?? model.id, ...modelFacts(model),
        }))
      } catch (error) { problem = classifyProviderError(error) }
      // Configuration is editable even when DSH withholds a model from the live catalog.
      const profileModels = entry.settingsNs === PI_AI ? recordOf(profile)?.models : undefined
      const declared = (Array.isArray(profileModels) ? profileModels as unknown[] : []).map(model => {
        const id = typeof model === 'string' ? model : recordOf(model)?.id
        if (typeof id !== 'string' || id.trim() === '') return undefined
        const name = typeof recordOf(model)?.name === 'string' && String(recordOf(model)?.name).trim()
          ? String(recordOf(model)?.name).trim() : id
        return { id, ref: `${entry.provider}/${id}`, name, ...modelFacts(model) }
      }).filter(model => model !== undefined)
      const byRef = new Map(models.map(model => [model.ref, model]))
      for (const model of declared) if (!byRef.has(model.ref)) byRef.set(model.ref, model)
      const route = routeInfo(entry, profile)
      const editable = entry.settingsNs === PI_AI && profileOf(entry, map, 'user') !== undefined
      const destination = contextEndpoint(context, entry.provider)
      const checkedSamples = models.map(model => {
        const sample = samples.get(JSON.stringify([entry.provider, model.id]))
        return sample && sample.revision === map.get(PI_AI)?.revision && !routeProblem(entry, map)
          && sample.destination === destination
          ? { model: model.id, checkedAt: sample.checkedAt, protocol: sample.api, endpoint: sample.endpoint,
            nonemptyText: sample.nonemptyText, usageReported: sample.usageReported }
          : undefined
      }).filter(sample => sample !== undefined)
      providers.push({
        id: entry.provider, name, ...route, destination, models: [...byRef.values()],
        declaredModels: declared,
        ...(checkedSamples.length ? { checkedSamples } : {}),
        checkable: checkable(entry) && models.length > 0,
        ...(byRef.size > models.length ? { checkableModels: models } : {}),
        refreshable: !blocked && editable && listableProfile(profile),
        key: key ?? null,
        removable: editable && profileOf(entry, map, 'base') === undefined,
        custom: entry.declared === true,
        ...(problem ? { error: problem.message, errorCode: problem.code } : {}),
      })
    }
    const account = live.find(route => route.id === ACCOUNT)
    if (account) {
      const row = await accountCatalog(account.name)
      if (row) providers.unshift({ ...row, key: null,
        models: row.models.map(({ model, ref, name }) => ({ id: model, ref, name })) })
    }
    providers.sort((a, b) => Number(!!a.removable) - Number(!!b.removable))
    return { available: true, providers, addable, protocols: PROTOCOLS, revision: map.get(PI_AI)?.revision }
  }

  // These commands have already committed. A failed read must not prompt the client to repeat the mutation.
  async function viewAfterSave() {
    try { return await providersView() }
    catch { return { saved: true, refreshRequired: true } }
  }

  async function addProvider(body: JsonRecord) {
    const { settings, credentials } = usable()
    const provider = String(body.provider ?? '').trim()
    if (provider === ACCOUNT || provider === OFFICIAL) throw invalid(`${provider} is already set up.`)
    const custom = body.custom === true
    const map = sections(settings)
    const entry = entryOf(provider)
    if (entry !== undefined && (entry.settingsNs !== PI_AI || profileOf(entry, map) !== undefined)) throw invalid(`${provider} is already set up.`)
    if (!custom && (entry === undefined || entry.declared === true)) throw invalid(`DSH offers no provider ${provider}.`)
    if (custom && !ROUTE_ID.test(provider)) throw invalid('A provider id is lowercase letters, digits and dashes, starting with a letter.')
    if (custom && entry !== undefined) throw invalid(`DSH already offers ${provider}; add it from its list.`)
    const key = typeof body.key === 'string' && body.key.trim() !== '' ? checkKey(body.key) : undefined
    const profile: JsonRecord = custom ? customProfile(body) : {}
    if (profile.api === 'google-generative-ai' && !key) throw invalid('Enter the API key.')
    const ref = sharedReference(provider, keyRefFor(provider), map) ? 'DS_SUPERAGENT_' + keyRefFor(provider) : keyRefFor(provider)
    if (key !== undefined) {
      if (entry && !acceptsKey(entry)) throw invalid(`${provider} takes no API key here.`)
      if (sharedReference(provider, ref, map)) throw authFailed()
      const info = await credentials.describe(ref).catch(() => { throw new CoreError('INVALID_CONFIG', 'Could not check the provider API key.') })
      if (info.writable === false) throw invalid(`The API key for ${provider} is set outside this product and cannot be changed here.`)
      profile.apiKeyEnv = ref
    }
    await updateProviders(settings, [{ op: 'set', path: entry?.settingsPath ?? ['providers', provider], value: profile }], map.get(PI_AI)?.revision)
    if (key !== undefined) await credentials.set(ref, key).catch(() => {
      throw new CoreError('INVALID_CONFIG', 'The provider was added. Save its API key in Models.')
    })
    return viewAfterSave()
  }

  async function updateProviders(settings: ProviderSettings, operations: Parameters<ProviderSettings['mutate']>[1], revision?: number) {
    try { await settings.mutate(PI_AI, operations, revision) }
    catch (error) {
      if (recordOf(error)?.code === 'CONFIG_REVISION_CONFLICT' || sections(settings).get(PI_AI)?.revision !== revision) throw revisionConflict()
      throw new CoreError('INVALID_CONFIG', 'Could not save provider settings. Check the protocol, endpoint and model IDs.')
    }
  }

  async function discoverModels(body: JsonRecord) {
    const { settings, llm: service } = usable()
    const map = sections(settings)
    let request: LlmModelDiscoveryRequest
    if (body.provider !== undefined) {
      const entry = typeof body.provider === 'string' ? entryOf(body.provider) : undefined
      if (!entry || entry.settingsNs !== PI_AI) throw invalid('The provider is no longer available.')
      const problem = routeProblem(entry, map)
      if (problem) throw problem
      const profile = recordOf(profileOf(entry, map))
      if (!profile && entry.declared !== false) throw invalid('The provider is no longer available.')
      request = { provider: entry.provider }
      if (profile?.baseURL !== undefined) request.baseURL = checkEndpoint(profile.baseURL)
      if (profile?.api !== undefined) request.api = checkedProtocol(profile.api)
    } else {
      request = { baseURL: checkEndpoint(body.baseURL), api: checkedProtocol(body.api) }
      if (typeof body.key === 'string' && body.key.trim()) request.apiKey = checkKey(body.key)
      if (request.api === 'google-generative-ai' && !request.apiKey) throw invalid('Enter the API key.')
    }
    let models: LlmDiscoveredModel[]
    try { models = await service.discoverModels(PI_AI, request) }
    catch (error) { throw classifyProviderError(error) }
    return models.slice(0, MAX_MODELS).map(model => ({ id: model.id, ...(model.name ? { name: model.name } : {}),
      ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}), ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
      ...(model.inputModalities ? { inputModalities: [...model.inputModalities] } : {}) }))
  }

  async function checkProviderModel(body: JsonRecord) {
    const { settings, credentials, llm: service } = usable()
    const { provider, model } = body
    identifier(provider, 'Provider ID')
    identifier(model, 'Model ID')
    const map = sections(settings)
    const entry = entryOf(provider)
    if (!entry || !checkable(entry)) throw invalid('The provider is no longer available.')
    const blocked = routeProblem(entry, map)
    if (blocked) throw blocked
    const profile = recordOf(profileOf(entry, map))
    if (!profile) throw invalid('The provider is no longer available.')
    const revision = map.get(PI_AI)?.revision
    if (body.revision !== revision) throw revisionConflict()
    const destination = contextEndpoint(context, provider)
    const sampleKey = JSON.stringify([provider, model])
    samples.delete(sampleKey)
    if (profile.api !== undefined) checkedProtocol(profile.api)
    if (profile.baseURL !== undefined) checkEndpoint(profile.baseURL)
    const ref = refOf(profile) ?? (provider === OFFICIAL ? keyRefFor(OFFICIAL) : undefined)
    if (ref && !(await credentials.describe(ref).catch(() => undefined))?.configured) throw authFailed()
    const models = await service.listModels(provider).catch(error => { throw classifyProviderError(error) })
    if (sections(settings).get(PI_AI)?.revision !== revision) throw revisionConflict()
    if (!models.some(candidate => candidate.id === model)) throw missingModel()
    if (contextEndpoint(context, provider) !== destination) throw revisionConflict()

    // Only an explicit check sends this fixed input. Never replay conversation history or try another route.
    let answered = false
    let finished = false
    let usageReported = false
    let problem: unknown
    try {
      const response = service.stream({ provider, model, signal: AbortSignal.timeout(15_000), maxTokens: 32,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with OK.' }] }] })
      for await (const chunk of response) {
        if (chunk.type === 'block-end' && chunk.block.type === 'text' && chunk.block.text.trim()) answered = true
        if (chunk.type === 'usage') usageReported = true
        if (chunk.type !== 'finish') continue
        finished = chunk.reason.kind === 'stop' || chunk.reason.kind === 'max-tokens'
        if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') problem = chunk.reason.failure
        break
      }
    } catch (error) { problem = error }
    if (sections(settings).get(PI_AI)?.revision !== revision) throw revisionConflict()
    if (problem) throw classifyProviderError(problem)
    if (!answered || !finished) throw protocolMismatch()
    if (contextEndpoint(context, provider) !== destination) throw revisionConflict()
    const route = routeInfo(entry, profile)
    samples.set(sampleKey, { revision, destination, checkedAt: Date.now(), ...(route.api ? { api: route.api } : {}),
      ...(route.endpoint ? { endpoint: route.endpoint } : {}), nonemptyText: true, usageReported })
    return { provider, model, revision, ...route }
  }

  async function saveProviderModels(body: JsonRecord) {
    const { settings } = usable()
    const provider = String(body.provider ?? '').trim()
    if (provider === '') throw invalid('Choose a provider.')
    const map = sections(settings)
    const entry = entryOf(provider)
    if (!entry || entry.settingsNs !== PI_AI) throw invalid(`No editable provider ${provider}.`)
    if (profileOf(entry, map, 'user') === undefined) throw invalid(`${provider} cannot be changed here.`)
    const profile = profileOf(entry, map)
    if (!listableProfile(profile)) throw invalid(`${provider} has no model list to refresh here.`)
    const section = map.get(PI_AI)
    if (body.revision !== undefined && section?.revision !== undefined && body.revision !== section.revision) {
      throw revisionConflict()
    }
    const list = Array.isArray(body.models) ? body.models : []
    if (list.length === 0) throw invalid('Select at least one model.')
    if (list.length > MAX_MODELS) throw invalid(`At most ${MAX_MODELS} models can be kept.`)
    const current = new Map<string, unknown>()
    const profileModels = recordOf(profile)?.models
    for (const model of Array.isArray(profileModels) ? profileModels as unknown[] : []) {
      const id = typeof model === 'string' ? model : recordOf(model)?.id
      if (typeof id === 'string' && id !== '') current.set(id, model)
    }
    const models = list.map(model => {
      const id = typeof model === 'string' ? model.trim() : String(recordOf(model)?.id ?? '').trim()
      const old = current.get(id)
      const saved = typeof old === 'string' ? { id: old } : recordOf(old) ?? {}
      const incoming = modelEntry(model)
      return { ...incoming, ...saved, id: incoming.id }
    })
    if (new Set(models.map(model => model.id)).size !== models.length) throw invalid('Two models have the same id.')
    await updateProviders(settings, [{ op: 'set', path: [...entry.settingsPath, 'models'], value: models }], section?.revision)
    return viewAfterSave()
  }

  async function removeProvider(provider: string) {
    const { settings, credentials } = usable()
    const map = sections(settings)
    const entry = entryOf(provider)
    if (!entry || entry.settingsNs !== PI_AI || profileOf(entry, map) === undefined) throw invalid(`${provider} is not set up.`)
    if (profileOf(entry, map, 'user') === undefined || profileOf(entry, map, 'base') !== undefined) {
      throw invalid(`${provider} comes with this setup and cannot be removed.`)
    }
    const ref = refOf(profileOf(entry, map))
    const shared = ref && sharedReference(provider, ref, map)
    await updateProviders(settings, [{ op: 'unset', path: entry.settingsPath }], map.get(PI_AI)?.revision)
    if (ref === keyRefFor(provider) && !shared) {
      const info = await credentials.describe(ref)
      if (info.configured && info.writable !== false) await credentials.unset(ref)
    }
    return viewAfterSave()
  }

  function gatewayRevision(plan: { provider: string; target: string; api: string }) {
    const { settings } = usable()
    const map = sections(settings)
    const entry = entryOf(plan.provider)
    if (!entry || !checkable(entry) || entry.provider === OFFICIAL) throw revisionConflict()
    const profile = recordOf(profileOf(entry, map))
    const address = new URL(checkEndpoint(profile?.baseURL)).href.replace(/\/+$/u, '')
    if (address !== plan.target || profile?.api !== plan.api || !refOf(profile) || routeProblem(entry, map)) throw revisionConflict()
    return map.get(PI_AI)?.revision ?? 0
  }

  return { providerCatalog, setProviderKey, providersView, addProvider, discoverModels, checkProviderModel,
    saveProviderModels, removeProvider, gatewayRevision }
}
