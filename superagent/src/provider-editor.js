// Adapted from DS Bot v0.4.14 (Apache-2.0), see NOTICE.
import { isIP } from 'node:net'
import { CoreError, identifier } from './model.js'
import { parseRetryPolicy, retryDefaults } from './provider-retry.js'
import { fallbackXaiReasoningEfforts } from './xai-plan.js'
import {
  builtinPresets,
  displayNameOf,
  isOfficialPresetEndpoint,
  isOfficialPresetRoute,
  presetBaseURL,
  presetCompat,
  presetModelCompat,
  presetOf,
  providerMeta,
  reconcileStarterCompat,
} from './provider-presets.js'
import {
  DSH_PI_AI_DEFAULT_CONTEXT_WINDOW,
  PROTOCOLS,
  geminiLevelsOf,
  maxTokensFitsWindow,
  protocolsOf,
  reasoningLevelsOf,
  sanitizeMaxTokens,
  schemaDefault,
  schemaOf,
} from './provider-schema.js'
import {
  PROBE_TIMEOUT_MS,
  fetchDeepSeekListing,
  isAuthStatus,
  probeHttpModel,
  sanitizeProbeError,
  statusFromError,
} from './provider-probe.js'
export { builtinPresets, displayNameOf, providerMeta, presetOf }
const CHATGPT_PROVIDER = 'openai-chatgpt'
const XAI_PLAN_PROVIDER = 'xai-plan'
const invalid = message => new CoreError('INVALID_INPUT', message)
const stale = () => new CoreError('CONFIG_REVISION_CONFLICT', 'The provider settings changed. Refresh and try again.')
const PI_AI = 'llm-pi-ai'
const DEEPSEEK = 'llm-deepseek'
const ROUTE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
// The protocols whose model-listing the pi-ai adapter can read. A route on any other
// protocol has no refresh entry: the adapter would answer DISCOVERY_UNSUPPORTED.
const LISTABLE_PROTOCOLS = new Set([...PROTOCOLS, 'google-generative-ai'])
// DeepSeek's Messages endpoint when neither the profile nor $DEEPSEEK_BASE_URL names one.
const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/anthropic'
// What an empty capacity field is worth on each adapter family, shown beside the field.
export const PI_AI_DEFAULTS = { contextWindow: 128000, maxTokens: 16384, input: ['text'] }
export const DEEPSEEK_DEFAULTS = { contextWindow: 128000, maxTokens: 16384, input: ['text'] }
const MAX_MODELS = 500

// Local OpenAI-compatible image servers need the normalized PNG/JPEG budget.
const LOCAL_IMAGE_REQUEST_BUDGET = {
  requestImageMaxBytes: 4 * 1024 * 1024,
}

const PRIVATE_IPV4 = /^(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/
const LOOPBACK_HOSTS = new Set(['localhost', '::1', '0.0.0.0'])

// A host is "local" only when it is a real IP literal in a private/loopback
// range, or a loopback hostname. Domain names that merely start like a
// private address (10.gateway.example, 192.168.corp.example, fc00.example)
// are public DNS names and must not match: gate on `node:net`'s
// `isIP` first, then check the range. `*.localhost` is loopback by
// definition (RFC 6761) and always resolves to 127.0.0.0/8.

// IPv6 loopback-adjacent locals: ULA fc00::/7, link-local fe80::/10, and
// IPv4-mapped ::ffff:a.b.c.d (WHATWG URL normalizes the dotted form to hex
// groups, e.g. [::ffff:127.0.0.1] -> ::ffff:7f00:1). Callers must already
// have verified the host is an IPv6 literal via `isIP`.
function isLocalIpv6(host) {
  const mapped = host.match(/^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/)
  if (mapped !== null) {
    const ipv4 = mapped[1] ?? `${parseInt(mapped[2], 16) >> 8}.${parseInt(mapped[2], 16) & 0xff}.${parseInt(mapped[3], 16) >> 8}.${parseInt(mapped[3], 16) & 0xff}`
    return isIP(ipv4) === 4 && PRIVATE_IPV4.test(ipv4)
  }
  const first = parseInt(host.split(':')[0] || '0', 16)
  if (Number.isNaN(first)) return false
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
}

const isLocalEndpoint = (baseURL) => {
  if (typeof baseURL !== 'string') return false
  let url
  try { url = new URL(baseURL) } catch { return false }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const kind = isIP(host)
  if (kind === 4) return LOOPBACK_HOSTS.has(host) || PRIVATE_IPV4.test(host)
  if (kind === 6) return host === '::1' || isLocalIpv6(host)
  return false
}
const CUSTOM_COMPAT = {
  'openai-completions': {
    supportsDeveloperRole: false,
    supportsStore: false,
    maxTokensField: 'max_tokens',
    requiresReasoningContentOnAssistantMessages: true,
  },
  'openai-responses': {
    supportsDeveloperRole: false,
  },
}
const RESPONSES_PROVIDERS = new Set(['openai', 'xai', 'meta'])
const ANTHROPIC_PROVIDERS = new Set(['anthropic', 'minimax', 'minimax-cn'])
const GEMINI_PROVIDERS = new Set(['google'])
const COMPLETIONS_PROVIDERS = new Set([
  'ant-ling', 'baseten', 'cerebras', 'cloudflare-ai-gateway', 'cloudflare-workers-ai',
  'deepseek', 'fireworks', 'github-copilot', 'groq', 'huggingface', 'kimi-coding',
  'moonshotai', 'moonshotai-cn', 'nvidia', 'opencode', 'opencode-go', 'openrouter',
  'qwen-token-plan', 'qwen-token-plan-cn', 'qwen-token-plan-individual', 'qwen-token-plan-individual-cn', 'together',
  'xiaomi', 'xiaomi-token-plan-ams', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp',
  'zai', 'zai-coding-cn',
])
const catalogProtocol = id => (
  RESPONSES_PROVIDERS.has(id) ? 'openai-responses'
    : ANTHROPIC_PROVIDERS.has(id) ? 'anthropic-messages'
      : GEMINI_PROVIDERS.has(id) ? 'google-generative-ai'
        : COMPLETIONS_PROVIDERS.has(id) ? 'openai-completions'
          : undefined
)

function lookupKnownModel(known, rawId) {
  if (!known || known.size === 0 || typeof rawId !== 'string') return undefined
  const id = rawId.trim().toLowerCase()
  if (id === '') return undefined
  const bare = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id
  return known.get(id) ?? known.get(bare) ?? (bare.startsWith('kimi-') ? known.get(bare.slice(5)) : known.get(`kimi-${bare}`))
}

const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

// DSH's llm-pi-ai schema accepts `false` (explicit non-reasoning) or a dict of
// pi-ai thinking levels with at least one level beyond `off`.
function normalizeReasoningEfforts(raw) {
  if (raw === false) return false
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const mapped = {}
  for (const [level, wire] of Object.entries(raw)) {
    if (!THINKING_LEVELS.has(level)) continue
    if (wire === null && level === 'off') mapped.off = null
    else if (typeof wire === 'string' && wire.trim() !== '') mapped[level] = wire.trim()
  }
  return Object.keys(mapped).some(level => level !== 'off') ? mapped : undefined
}

function reasoningLevelsFromModelInfo(info) {
  const efforts = info?.reasoning?.efforts
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined
  const levels = []
  for (const effort of efforts) {
    const id = typeof effort?.id === 'string' ? effort.id : ''
    if (!THINKING_LEVELS.has(id) || levels.includes(id)) continue
    levels.push(id)
  }
  return levels.some(level => level !== 'off') ? levels : undefined
}

function openaiReasoningEfforts(info) {
  const efforts = info?.reasoning?.efforts
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined
  const mapped = {}
  for (const effort of efforts) {
    const id = typeof effort?.id === 'string' ? effort.id : ''
    // Omit 'off' unless the server explicitly confirmed default_reasoning_level === 'none',
    // so Default (unset effort) keeps omitting `reasoning` instead of sending effort='none'.
    if (id === 'off' || !THINKING_LEVELS.has(id)) continue
    mapped[id] = id
  }
  return normalizeReasoningEfforts(mapped)
}

// Conservative fallback for OpenAI Responses reasoning families when /v1/models omits
// supported_reasoning_levels and no official `openai` route is configured. Never guesses
// 'off' so Default preserves upstream server defaults, and never matches chat-only models.
function fallbackChatGPTReasoningEfforts(rawId) {
  const id = typeof rawId === 'string' ? rawId.trim().toLowerCase() : ''
  if (id === '' || id.includes('chat-latest') || /^gpt-4\b|^gpt-4[.-]|^gpt-3\b|^gpt-3[.-]/.test(id)) return undefined
  if (/^gpt-5-pro(?:$|-)/.test(id)) return { high: 'high' }
  if (/^gpt-5\.[245]-pro(?:$|-)/.test(id)) return { medium: 'medium', high: 'high', xhigh: 'xhigh' }
  if (/^gpt-5(?:-mini|-nano)?(?:$|-\d)/.test(id)) return { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' }
  if (/^gpt-5\.1(?:$|-)/.test(id)) return { low: 'low', medium: 'medium', high: 'high' }
  if (/^gpt-5\.[2345](?:$|-)/.test(id)) return { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }
  if (/^gpt-(?:5\.[6-9]|[6-9](?:\.\d+)?)(?:$|-)/.test(id)) return { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
  if (/^(?:o1|o3|o4-mini)(?:$|-)/.test(id)) return { low: 'low', medium: 'medium', high: 'high' }
  return undefined
}

const whole = value => (Number.isInteger(value) && value > 0 ? value : undefined)
const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)

// A model as the route stores it: what discovery told about it, under pi-ai's names,
// with any missing capacity or modalities filled from a known catalog model of the same id.
function modelEntry(model, known, defaultContextWindow) {
  const id = typeof model === 'string' ? model.trim() : typeof model?.id === 'string' ? model.id.trim() : ''
  if (id === '') throw invalid('Every model needs an id')
  const match = lookupKnownModel(known, id)
  const contextWindow = whole(model?.contextWindow) ?? whole(match?.contextWindow)
  const maxTokens = sanitizeMaxTokens(contextWindow ?? whole(defaultContextWindow), whole(model?.maxTokens))
  const rawInput = Array.isArray(model?.inputModalities) && model.inputModalities.length > 0
    ? model.inputModalities
    : Array.isArray(model?.input) && model.input.length > 0
      ? model.input
      : match?.inputModalities
  const input = Array.isArray(rawInput) ? rawInput.filter(kind => typeof kind === 'string') : []
  const reasoningEfforts = normalizeReasoningEfforts(model?.reasoningEfforts)
  const compat = isRecord(model?.compat) && Object.keys(model.compat).length > 0 ? { ...model.compat } : undefined
  return {
    id,
    ...(typeof model?.name === 'string' && model.name.trim() !== '' ? { name: model.name.trim() } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    ...(input.length > 0 ? { input } : {}),
    ...(reasoningEfforts !== undefined ? { reasoningEfforts } : {}),
    ...(compat !== undefined ? { compat } : {}),
  }
}

function imageApiForRoute(id, profile) {
  const api = typeof profile?.api === 'string'
    ? profile.api
    : (typeof profile?.baseURL === 'string' || Array.isArray(profile?.models)) ? catalogProtocol(id) : undefined
  if (api !== undefined && api !== 'openai-completions') return false
  if (!isLocalEndpoint(profile?.baseURL)) return false
  return true
}

function imageBudgetForRoute(id, profile, explicit) {
  if (!imageApiForRoute(id, profile)) return undefined
  const budget = {}
  for (const field of Object.keys(LOCAL_IMAGE_REQUEST_BUDGET)) {
    if (explicit?.some(layer => layer[field] !== undefined)) continue
    const value = LOCAL_IMAGE_REQUEST_BUDGET[field]
    if (!sameValue(profile[field], value)) budget[field] = value
  }
  return Object.keys(budget).length > 0 ? budget : undefined
}

// Ops writing a machine-filled budget into the user layer at `path` (the
// provider's settings path). Machine-filled values are write-only by design:
// once persisted, a value's provenance can never be verified again — writes
// through DSH's own Models page cannot be intercepted, and even a provenance
// stamp cannot survive a user editing away and back between observations.
// So no path in this file ever deletes a budget value: a leftover 4 MiB on a
// route that moved to a remote endpoint merely keeps larger images inline
// (a cost the user can see and override), while deleting a value the user
// actually set is unrecoverable. See #3964 review history.
function imageBudgetWriteOps(path, budget) {
  const ops = []
  for (const [field, value] of Object.entries(budget)) {
    ops.push({ op: 'set', path: [...path, field], value })
  }
  return ops
}

const MODALITIES = ['text', 'image']
const modelWindowMap = (models) => {
  const map = new Map()
  if (!Array.isArray(models)) return map
  for (const model of models) {
    if (isRecord(model) && typeof model.id === 'string' && whole(model.contextWindow) !== undefined) {
      map.set(model.id, model.contextWindow)
    }
  }
  return map
}
const needsCatalogWindowLookup = (raw) => {
  if (Array.isArray(raw)) {
    return raw.some(item => isRecord(item) && item.maxTokens !== undefined && whole(item.contextWindow) === undefined)
  }
  if (isRecord(raw)) {
    return Object.values(raw).some(item => isRecord(item) && item.maxTokens !== undefined && whole(item.contextWindow) === undefined)
  }
  return false
}
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// Path writes that turn `before` into `after` leaf by leaf, as DSH's own Models page
// writes them: an object field the page did not restate keeps what it holds. Arrays
// and other values are written whole.
function leafOps(path, before, after) {
  if (!isRecord(before) || !isRecord(after)) return sameValue(before, after) ? [] : [{ op: 'set', path, value: after }]
  const ops = []
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) ops.push({ op: 'unset', path: [...path, key] })
  }
  for (const [key, value] of Object.entries(after)) {
    if (!Object.hasOwn(before, key)) ops.push({ op: 'set', path: [...path, key], value })
    else ops.push(...leafOps([...path, key], before[key], value))
  }
  return ops
}
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

// One model as the page sent it, with the fields this page edits checked and every other
// field (compatibility switches, descriptions, image limits) kept as stored.
function cleanModel(raw, family, { withId = true, contextWindow, preferImageTargetBytes = false } = {}) {
  if (withId && typeof raw === 'string') raw = { id: raw }
  if (!isRecord(raw)) throw invalid('Every model needs an id')
  const out = {}
  for (const [field, value] of Object.entries(raw)) {
    if (value === undefined || value === null || UNSAFE_KEYS.has(field)) continue
    if (!['id', 'name', 'contextWindow', 'maxTokens', 'input', 'inputModalities', 'reasoningEfforts', 'compat', 'imagePixelBudget', 'imageTargetBytes', 'imageMaxBytes'].includes(field)) continue
    out[field] = value
  }
  if (withId) {
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (id === '') throw invalid('Every model needs an id')
    identifier(id, 'Model ID')
    out.id = id
  } else {
    delete out.id
  }
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : ''
  if (name === '' || name === out.id) delete out.name
  else out.name = name
  for (const field of ['contextWindow', 'maxTokens']) {
    if (out[field] === undefined) continue
    if (whole(out[field]) === undefined) throw invalid(`${field === 'contextWindow' ? 'Context window' : 'Max output'} must be a whole number above zero`)
  }
  if (out.maxTokens !== undefined) {
    const effectiveWindow = out.contextWindow ?? whole(contextWindow)
    if (!maxTokensFitsWindow(effectiveWindow, out.maxTokens)) {
      const limitWindow = effectiveWindow ?? DSH_PI_AI_DEFAULT_CONTEXT_WINDOW
      throw invalid(`Max output (${out.maxTokens}) leaves no compaction budget below the context window (${limitWindow}); lower max output or raise context window`)
    }
  }
  // pi-ai names its input types `input`, DeepSeek `inputModalities`.
  const inputField = family === 'deepseek' ? 'inputModalities' : 'input'
  const otherField = family === 'deepseek' ? 'input' : 'inputModalities'
  if (out[otherField] !== undefined && out[inputField] === undefined) out[inputField] = out[otherField]
  delete out[otherField]
  if (out[inputField] !== undefined) {
    const kinds = Array.isArray(out[inputField]) ? MODALITIES.filter(kind => out[inputField].includes(kind)) : []
    if (kinds.length === 0 || kinds.length !== out[inputField].length) throw invalid('Choose text or image input.')
    out[inputField] = kinds
  }
  // DeepSeek refuses image limits on a model that takes no images, text-only by default.
  // DSH 0.3.0 renamed `imageMaxBytes` to `imageTargetBytes`; drop both when images are off,
  // and migrate legacy `imageMaxBytes` -> `imageTargetBytes` when the active schema uses the new name.
  if (family === 'deepseek') {
    if (!(out.inputModalities ?? []).includes('image')) {
      delete out.imagePixelBudget
      delete out.imageMaxBytes
      delete out.imageTargetBytes
    } else if (preferImageTargetBytes && Object.hasOwn(out, 'imageMaxBytes')) {
      if (out.imageTargetBytes === undefined) out.imageTargetBytes = out.imageMaxBytes
      delete out.imageMaxBytes
    }
  }
  if (family === 'pi-ai' && out.reasoningEfforts !== undefined) {
    const efforts = normalizeReasoningEfforts(out.reasoningEfforts)
    if (efforts === undefined || efforts && Object.keys(efforts).length !== Object.keys(out.reasoningEfforts).length) {
      throw invalid('Choose valid reasoning levels and API values.')
    }
    out.reasoningEfforts = efforts
  }
  return out
}

function cleanModels(raw, family, declared, { contextWindowFor, preferImageTargetBytes = false } = {}) {
  if (!Array.isArray(raw)) throw invalid('The model list must be a list')
  if (raw.length > MAX_MODELS) throw invalid(`At most ${MAX_MODELS} models can be kept`)
  const models = raw.map(model => cleanModel(model, family, {
    contextWindow: typeof model?.id === 'string' ? contextWindowFor?.(model.id.trim()) : undefined,
    preferImageTargetBytes,
  }))
  if (new Set(models.map(model => model.id)).size !== models.length) throw invalid('Two models have the same id')
  // An empty list on a catalog route serves the whole catalog again.
  if (models.length === 0) {
    if (family === 'pi-ai' && !declared) return undefined
    throw invalid('Add at least one model')
  }
  return models
}

// A field from the provider page, checked; undefined means put it back to what it inherits.
export function createProviderEditor(context, { usable, sections, profileOf, entryOf, refOf, keyRefFor, checkEndpoint,
  checkKey, checkProviderModel, checkMutation, updateSettings, keyState, saveKey, classifyProviderError, routeProblem,
  viewAfterSave, publicEndpoint }) {
  const ctx = { get llm() { return context.get('llm') }, get: name => context.get(name) }
  const fetchImpl = globalThis.fetch
  function cleanField(field, value, { family, declared, protocols, contextWindowFor, preferImageTargetBytes = false }) {
    switch (field) {
      case 'displayName': {
        const name = typeof value === 'string' ? value.trim().slice(0, 80) : ''
        return name === '' ? undefined : name
      }
      case 'baseURL':
        return typeof value === 'string' && value.trim() === '' ? undefined : checkEndpoint(value)
      case 'api':
        if (!protocols.includes(value)) throw invalid(`The protocol must be one of ${protocols.join(', ')}`)
        return value
      case 'models':
        return cleanModels(value, family, declared, { contextWindowFor, preferImageTargetBytes })
      case 'modelOverrides': {
        if (!isRecord(value)) throw invalid('Model customizations must be an object')
        const out = {}
        for (const [id, override] of Object.entries(value)) {
          if (UNSAFE_KEYS.has(id)) throw invalid('Choose a valid model ID.')
          identifier(id, 'Model ID')
          const cleaned = cleanModel(override, family, { withId: false, contextWindow: contextWindowFor?.(id), preferImageTargetBytes })
          if (Object.keys(cleaned).length > 0) out[id] = cleaned
        }
        return Object.keys(out).length === 0 ? undefined : out
      }
      case 'retryPolicy':
        return parseRetryPolicy(value)
      default:
        throw invalid(`Unknown field ${field}`)
    }
  }

  let knownCache
  async function knownCatalogModels() {
    if (knownCache !== undefined) return knownCache
    const entries = (ctx.llm.listConfigurableProviders?.() ?? [])
      .filter(entry => entry.settingsNs === PI_AI && entry.declared === false && (entry.nativeAuth !== undefined || entry.defaultBaseURL !== undefined))
    if (entries.length === 0) return new Map()
    const map = new Map()
    const remember = (key, model) => {
      if (key && !map.has(key)) map.set(key, model)
    }
    for (const entry of entries) {
      let list = []
      try { list = await ctx.llm.discoverModels(PI_AI, { provider: entry.provider }) } catch { continue }
      for (const model of list) {
        const id = typeof model?.id === 'string' ? model.id.trim().toLowerCase() : ''
        if (!id) continue
        remember(id, model)
        const bare = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id
        remember(bare, model)
        if (bare.startsWith('kimi-')) remember(bare.slice(5), model)
      }
    }
    knownCache = map
    return map
  }

  async function installedContextWindows(provider) {
    const windows = new Map()
    let installed = []
    try { installed = await ctx.llm.discoverModels(PI_AI, { provider }) } catch { installed = [] }
    for (const model of installed) {
      if (typeof model?.id === 'string' && whole(model.contextWindow) !== undefined) {
        windows.set(model.id, model.contextWindow)
      }
    }
    return windows
  }

  // `provider` from DSH's directory, a built-in preset, or a route the user declares
  // (`custom`) for an endpoint DSH ships nothing about. The route goes in first, then its
  // key, as DSH's own Models page does it: a failed key write leaves a provider that asks
  // for one.
  async function addProvider(body) {
    const { settings, credentials } = usable()
    const provider = String(body.provider ?? '').trim()
    if (provider === CHATGPT_PROVIDER) throw invalid('Use ChatGPT sign-in to add this connection.')
    if (provider === XAI_PLAN_PROVIDER) throw invalid('Use SpaceXSI plan sign-in to add this connection.')
    const custom = body.custom === true
    const map = sections(settings)
    if (body.revision !== undefined && body.revision !== map.get(PI_AI)?.revision) throw stale()
    const entry = entryOf(provider)
    const preset = entry === undefined ? presetOf(provider) : undefined
    if (entry !== undefined && (entry.settingsNs !== PI_AI || profileOf(entry, map) !== undefined)) throw invalid(`${provider} is already set up`)
    if (!custom && preset === undefined && (entry === undefined || entry.declared === true)) throw invalid(`DSH offers no provider ${provider}`)
    if (custom && !ROUTE_ID.test(provider)) throw invalid('A provider id is lowercase letters, digits and dashes, starting with a letter')
    if (custom && (entry !== undefined || preset !== undefined)) throw invalid(`DSH already offers ${provider}; add it from its list`)
    const key = typeof body.key === 'string' && body.key.trim() !== '' ? checkKey(body.key) : undefined
    const { reference: ref, writable } = await keyState(provider, entry, map)
    if (key !== undefined && !writable) throw invalid('The API key cannot be changed here.')
    const keyed = key !== undefined
    const protocols = protocolsOf(map.get(PI_AI))
    const extra = {}
    if (body.retryPolicy !== undefined) extra.retryPolicy = body.retryPolicy
    if (!custom && !preset) {
      for (const field of ['baseURL', 'models', 'modelOverrides']) {
        if (body[field] !== undefined) extra[field] = body[field]
      }
    }
    let profile
    if (custom) {
      const known = await knownCatalogModels()
      profile = customProfile(body, known, protocols)
      for (const [field, raw] of Object.entries(extra)) {
        if (field !== 'retryPolicy') throw invalid(`${provider} cannot set ${field} here`)
        const value = raw === null ? undefined : cleanField(field, raw, { family: 'pi-ai', declared: true, protocols })
        if (value !== undefined) profile[field] = value
      }
    } else if (preset !== undefined) {
      profile = await presetProfile(preset, body, extra, { key, protocols })
    } else {
      profile = {}
      // What the page set before adding: an endpoint, a model list, a retry policy.
      const allowed = ['baseURL', 'models', 'modelOverrides', 'retryPolicy']
      const baseProfile = profileOf(entry, map, 'base')
      const needsLookup = needsCatalogWindowLookup(extra.models) || needsCatalogWindowLookup(extra.modelOverrides)
      const installedWindows = needsLookup ? await installedContextWindows(provider) : undefined
      const baseWindows = modelWindowMap(baseProfile?.models)
      const defaultWindow = whole(baseProfile?.defaultContextWindow)
      const contextWindowFor = id => installedWindows?.get(id) ?? baseWindows.get(id) ?? defaultWindow
      for (const [field, raw] of Object.entries(extra)) {
        if (!allowed.includes(field)) throw invalid(`${provider} cannot set ${field} here`)
        const value = raw === null ? undefined : cleanField(field, raw, { family: 'pi-ai', declared: false, protocols, contextWindowFor })
        if (value !== undefined) profile[field] = value
      }
    }
    if (keyed) profile.apiKeyEnv = ref
    if (profile.api === 'google-generative-ai' && !keyed) throw invalid('Enter the API key.')
    await updateSettings(settings, [{ op: 'set', path: entry?.settingsPath ?? ['providers', provider], value: profile }], map.get(PI_AI)?.revision)
    if (key !== undefined) await credentials.set(ref, key).catch(() => {
      throw new CoreError('INVALID_CONFIG', 'The provider was added. Save its API key in Models.')
    })
    return viewAfterSave()
  }

  async function presetProfile(preset, body, extra, { key, protocols }) {
    const allowed = ['displayName', 'baseURL', 'api', 'models', 'retryPolicy']
    for (const field of Object.keys(extra)) {
      if (!allowed.includes(field)) throw invalid(`${preset.id} cannot set ${field} here`)
    }
    if (key === undefined) {
      throw invalid('Enter the API key')
    }
    const rawName = body.name
    const displayName = rawName === undefined || rawName === null
      ? preset.name
      : (cleanField('displayName', rawName, { family: 'pi-ai', declared: true, protocols }) ?? preset.name)
    const rawApi = body.api
    const api = rawApi === undefined || rawApi === null || rawApi === ''
      ? preset.api
      : cleanField('api', rawApi, { family: 'pi-ai', declared: true, protocols })
    const rawURL = body.baseURL
    const baseURL = rawURL === undefined || rawURL === null || (typeof rawURL === 'string' && rawURL.trim() === '')
      ? presetBaseURL(preset, api)
      : checkEndpoint(rawURL)
    const rawModels = body.models
    if (rawModels !== undefined && rawModels !== null && !Array.isArray(rawModels)) {
      throw invalid('The model list must be a list')
    }
    const official = isOfficialPresetEndpoint(preset, baseURL)
    const starterModels = Array.isArray(preset.models) && preset.models.length > 0 ? preset.models : undefined
    const starterById = starterModels ? new Map(starterModels.map(model => [model.id.toLowerCase(), model])) : undefined
    let models
    if (Array.isArray(rawModels) && rawModels.length > 0) {
      const known = await knownCatalogModels()
      const cleaned = cleanModels(rawModels, 'pi-ai', true, {
        contextWindowFor: (id) => {
          const starter = starterById?.get(id.toLowerCase())
          return whole(starter?.contextWindow) ?? whole(lookupKnownModel(known, id)?.contextWindow)
        },
      })
      models = cleaned.map((model) => {
        const starter = starterById?.get(model.id.toLowerCase())
        const match = lookupKnownModel(known, model.id)
        const refInput = starter?.input ?? match?.inputModalities
        const input = model.input ?? (Array.isArray(refInput) ? MODALITIES.filter(kind => refInput.includes(kind)) : [])
        const refContext = whole(starter?.contextWindow) ?? whole(match?.contextWindow)
        const effectiveContext = model.contextWindow ?? refContext
        const refMaxTokens = sanitizeMaxTokens(effectiveContext, whole(starter?.maxTokens))
        const refEfforts = starter?.reasoningEfforts
        const { compatByApi: _internalCompat, compat: rawCompat, maxTokens: rawMaxTokens, ...rest } = model
        const modelCompat = reconcileStarterCompat(rawCompat, starter, api, { official })
        const maxTokens = sanitizeMaxTokens(effectiveContext, rawMaxTokens ?? refMaxTokens)
        return {
          ...rest,
          ...(rest.contextWindow === undefined && refContext ? { contextWindow: refContext } : {}),
          ...(maxTokens !== undefined ? { maxTokens } : {}),
          ...(rest.input === undefined && input.length > 0 ? { input } : {}),
          ...(rest.reasoningEfforts === undefined && refEfforts !== undefined
            ? { reasoningEfforts: refEfforts === false ? false : { ...refEfforts } }
            : {}),
          ...(modelCompat !== undefined ? { compat: modelCompat } : {}),
        }
      })
    } else {
      let discovered
      let discoverError
      try {
        discovered = await ctx.llm.discoverModels(PI_AI, {
          baseURL,
          api,
          ...(key !== undefined ? { apiKey: key } : {}),
        }, AbortSignal.timeout(PROBE_TIMEOUT_MS))
      } catch (error) {
        discoverError = error
      }
      const seen = new Set()
      const unique = (Array.isArray(discovered) ? discovered : []).filter((model) => {
        const id = typeof model?.id === 'string' ? model.id.trim() : ''
        if (id === '' || seen.has(id)) return false
        seen.add(id)
        return true
      }).slice(0, MAX_MODELS)
      if (unique.length > 0) {
        const known = await knownCatalogModels()
        models = unique.map((model) => {
          const starter = starterById?.get(String(model.id ?? '').trim().toLowerCase())
          const modelCompat = reconcileStarterCompat(model.compat, starter, api, { official })
          const enriched = starter
            ? {
                ...starter,
                ...model,
                name: typeof model.name === 'string' && model.name.trim() !== '' ? model.name : starter.name,
                contextWindow: model.contextWindow ?? starter.contextWindow,
                maxTokens: model.maxTokens ?? starter.maxTokens,
                inputModalities: model.inputModalities ?? starter.input,
                reasoningEfforts: model.reasoningEfforts !== undefined ? model.reasoningEfforts : starter.reasoningEfforts,
                compat: modelCompat,
              }
            : model
          return modelEntry(enriched, known)
        })
      } else if (starterModels !== undefined) {
        models = starterModels.map((model) => {
          const modelCompat = reconcileStarterCompat(undefined, model, api, { official })
          return modelEntry({ ...model, compat: modelCompat }, undefined)
        })
      } else if (discoverError !== undefined) {
        throw classifyProviderError(discoverError)
      } else {
        throw invalid('The endpoint lists no models. Add them by id.')
      }
    }
    const retryPolicy = extra.retryPolicy === undefined || extra.retryPolicy === null
      ? undefined
      : cleanField('retryPolicy', extra.retryPolicy, { family: 'pi-ai', declared: true, protocols })
    const baseCompat = CUSTOM_COMPAT[api]
    const extraCompat = official ? presetCompat(preset, api) : undefined
    const compat = baseCompat || extraCompat ? { ...baseCompat, ...extraCompat } : undefined
    const imageBudget = imageBudgetForRoute(preset.id, { api, baseURL })
    return {
      displayName,
      api,
      baseURL,
      ...(compat ? { compat } : {}),
      ...imageBudget,
      models,
      ...(retryPolicy !== undefined ? { retryPolicy } : {}),
    }
  }

  function customProfile(body, known, protocols = PROTOCOLS) {
    if (!protocols.includes(body.api)) throw invalid(`The protocol must be one of ${protocols.join(', ')}`)
    const rawModels = Array.isArray(body.models) ? body.models : []
    if (rawModels.length > MAX_MODELS) throw invalid(`At most ${MAX_MODELS} models can be kept`)
    const models = cleanModels(rawModels, 'pi-ai', true, { contextWindowFor: id => lookupKnownModel(known, id)?.contextWindow })
      .map(model => modelEntry(model, known))
    if (models.length === 0) throw invalid('Add at least one model')
    if (new Set(models.map(model => model.id)).size !== models.length) throw invalid('Two models have the same id')
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : ''
    const compat = CUSTOM_COMPAT[body.api]
    const baseURL = checkEndpoint(body.baseURL)
    const imageBudget = imageBudgetForRoute(body.provider, { api: body.api, baseURL })
    return {
      ...(name ? { displayName: name } : {}),
      api: body.api,
      baseURL,
      ...(compat ? { compat: { ...compat } } : {}),
      ...imageBudget,
      models,
    }
  }

  // Cached unmodified catalog reasoning level ids per `provider\0modelId`, observed only
  // when the user layer has no explicit reasoningEfforts override on that model. Stores
  // supported level ids (never fabricated wire spellings) or `false` for non-reasoning.
  const nativeCatalogLevels = new Map()

  const deepSeekBaseURL = (entry, profile) => {
    if (typeof profile?.baseURL === 'string' && profile.baseURL.trim() !== '') return profile.baseURL.trim()
    const env = ctx.get?.('launchEnvironment')
    const envURL = [...(entry?.baseURLEnv ?? []), 'DEEPSEEK_BASE_URL']
      .map(name => env?.get?.(name)?.value)
      .find(value => typeof value === 'string' && value.trim() !== '')
    return envURL?.trim() || entry?.defaultBaseURL || DEEPSEEK_ENDPOINT
  }

  const credentialRefsFor = (entry, profile) => {
    if (entry === undefined) return []
    const named = refOf(profile) ?? (entry.provider === 'deepseek-official' ? keyRefFor(entry.provider) : undefined)
    if (named !== undefined) return [named]
    const out = []
    if (profile === undefined && familyOf(entry) === 'pi-ai') out.push(keyRefFor(entry.provider))
    if (entry.declared === false) {
      for (const name of credentialHints(entry)) {
        if (!name.toLowerCase().includes('oauth') && !out.includes(name)) out.push(name)
      }
    }
    return out
  }

  async function resolveStoredKey(entry, profile, credentials) {
    if (typeof credentials?.resolve !== 'function') return undefined
    for (const ref of credentialRefsFor(entry, profile)) {
      const resolved = await credentials.resolve(ref).catch(() => undefined)
      if (typeof resolved?.value === 'string' && resolved.value.trim() !== '') {
        try { return checkKey(resolved.value) } catch { return undefined }
      }
    }
    return undefined
  }

  async function hasStoredKey(entry, profile, credentials) {
    for (const ref of credentialRefsFor(entry, profile)) {
      const info = await credentials.describe(ref).catch(() => undefined)
      if (info?.configured === true) return true
    }
    return false
  }

  // A preset's curated starter rows fill in what a bare listing omits (display name,
  // capacities, modalities, reasoning levels); the endpoint's own values win.
  const starterMapFor = (starterPreset) => (
    Array.isArray(starterPreset?.models) && starterPreset.models.length > 0
      ? new Map(starterPreset.models.map(model => [model.id.toLowerCase(), model]))
      : undefined
  )
  const mapDiscovered = (models, known, starterById, defaultContextWindow) => models.slice(0, MAX_MODELS).map((model) => {
    const starter = starterById?.get(String(model.id ?? '').trim().toLowerCase())
    const match = lookupKnownModel(known, model.id)
    const name = typeof model.name === 'string' && model.name.trim() !== '' ? model.name : starter?.name
    const contextWindow = model.contextWindow ?? starter?.contextWindow ?? match?.contextWindow
    const maxTokens = sanitizeMaxTokens(contextWindow ?? whole(defaultContextWindow), model.maxTokens ?? starter?.maxTokens)
    const inputModalities = model.inputModalities ?? starter?.input ?? match?.inputModalities
    const reasoningEfforts = model.reasoningEfforts !== undefined ? model.reasoningEfforts : starter?.reasoningEfforts
    return {
      id: model.id,
      ...(name ? { name } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxTokens ? { maxTokens } : {}),
      ...(inputModalities ? { inputModalities: [...inputModalities] } : {}),
      ...(reasoningEfforts !== undefined
        ? { reasoningEfforts: reasoningEfforts === false ? false : { ...reasoningEfforts } }
        : {}),
    }
  })

  const SKIPPED_KEY_FETCH_HINT = 'Save the endpoint changes first, or paste the API key to fetch models from this endpoint'
  const SKIPPED_KEY_TEST_HINT = 'Save the endpoint changes first, or paste the API key to test this endpoint'

  // The models an endpoint (or a provider DSH ships) says it serves. The key typed for
  // the question goes with it and is not stored.
  async function discoverModels(rawBody, { fetchImpl: overrideFetch, signal: outerSignal } = {}) {
    const body = rawBody && typeof rawBody === 'object' ? rawBody : {}
    const { settings, credentials } = usable()
    const map = sections(settings)
    const protocols = protocolsOf(map.get(PI_AI))
    const source = body.source === 'catalog' || body.source === 'remote' ? body.source : undefined
    const provider = typeof body.provider === 'string' && body.provider !== '' ? body.provider : undefined
    const entry = provider === undefined ? undefined : entryOf(provider)
    const family = familyOf(entry)
    // A preset not added yet has no route of its own; the preset supplies the endpoint.
    const preset = entry === undefined && provider !== undefined ? presetOf(provider) : undefined
    const keyRemoved = body.key === null
    const typedKey = !keyRemoved && typeof body.key === 'string' && body.key.trim() !== '' ? checkKey(body.key) : undefined
    const timeoutSignal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
    const signal = outerSignal ? AbortSignal.any([outerSignal, timeoutSignal]) : timeoutSignal
    const blocked = entry && routeProblem(entry, map)
    if (blocked) throw blocked
    if (provider && !entry && !preset) throw invalid('The provider is no longer available.')
    if (body.api !== undefined && !protocols.includes(body.api)) throw invalid('Choose a supported protocol.')

    if (family === 'deepseek') {
      const profile = profileOf(entry, map)
      const savedBaseURL = deepSeekBaseURL(entry, profile)
      const draftURL = typeof body.baseURL === 'string' && body.baseURL.trim() !== '' ? checkEndpoint(body.baseURL) : undefined
      const drafted = draftURL !== undefined && draftURL !== savedBaseURL
      const targetURL = draftURL ?? savedBaseURL
      if (drafted) throw invalid('Use a custom gateway for a different DeepSeek endpoint.')
      const apiKey = typedKey ?? (!drafted && !keyRemoved ? await resolveStoredKey(entry, profile, credentials) : undefined)
      const storedKeySkipped = drafted && typedKey === undefined && !keyRemoved && await hasStoredKey(entry, profile, credentials)
      try {
        const models = await fetchDeepSeekListing({ baseURL: targetURL, apiKey, signal, fetchImpl: overrideFetch ?? fetchImpl })
        return mapDiscovered(models, undefined, undefined, profile?.defaultContextWindow)
      } catch (error) {
        const status = statusFromError(error)
        if (storedKeySkipped && isAuthStatus(status)) {
          throw Object.assign(new Error(SKIPPED_KEY_FETCH_HINT), { code: 'AUTH', status })
        }
        throw Object.assign(new Error(sanitizeProbeError(error?.message ?? String(error), apiKey)), {
          ...(error?.code ? { code: error.code } : {}),
          ...(status !== undefined ? { status } : {}),
        })
      }
    }

    if (provider === CHATGPT_PROVIDER) {
      throw invalid('Use ChatGPT sign-in to refresh its models')
    }

    const profile = entry !== undefined && entry.settingsNs === PI_AI ? profileOf(entry, map) : undefined
    const stored = entry !== undefined && entry.settingsNs === PI_AI
      && (profile !== undefined || entry.declared === false)
    // An existing route is discovered through the profile DSH already has: the endpoint,
    // protocol, headers and the credential reference it names. The stored key never comes
    // back to the client; DSH's stored profile resolves it for the named provider.
    // An endpoint or protocol edited on the page but not saved yet is asked as a draft,
    // with only the key typed for it: a stored key never goes to an unsaved endpoint.
    const savedBaseURL = (typeof profile?.baseURL === 'string' && profile.baseURL !== '' ? profile.baseURL : undefined) ?? entry?.defaultBaseURL
    const draftURL = typeof body.baseURL === 'string' && body.baseURL.trim() !== '' ? checkEndpoint(body.baseURL) : undefined
    const draftApi = protocols.includes(body.api) ? body.api : undefined
    const savedApi = (typeof profile?.api === 'string' ? profile.api : undefined) ?? (entry?.declared === false ? catalogProtocol(provider) : 'openai-completions')
    const drafted = stored && ((draftURL !== undefined && draftURL !== savedBaseURL) || (draftApi !== undefined && savedApi !== undefined && draftApi !== savedApi))

    if (source === 'catalog' && entry?.settingsNs === PI_AI && entry.declared === false) {
      const models = await ctx.llm.discoverModels(PI_AI, { provider }, signal)
      return mapDiscovered(models, undefined, undefined, profile?.defaultContextWindow)
    }

    let request
    let usedKey = typedKey
    if (source === 'remote' && entry?.settingsNs === PI_AI && entry.declared === false) {
      const targetURL = draftURL ?? savedBaseURL
      if (!targetURL) throw invalid('Enter the endpoint first')
      const targetApi = draftApi ?? savedApi
      if (!targetApi || !LISTABLE_PROTOCOLS.has(targetApi)) {
        throw invalid(`${provider} does not support live model fetching`)
      }
      if (usedKey === undefined && !drafted && !keyRemoved) {
        usedKey = await resolveStoredKey(entry, profile, credentials)
      }
      // Omit `provider` so `dsh-llm-pi-ai` queries the live endpoint instead of returning its bundled catalog.
      request = {
        baseURL: targetURL,
        api: targetApi,
        ...(usedKey !== undefined ? { apiKey: usedKey } : {}),
      }
    } else if (stored && !drafted && !keyRemoved) {
      request = {
        provider,
        ...(typeof profile?.baseURL === 'string' && profile.baseURL !== '' ? { baseURL: profile.baseURL } : {}),
        ...(typeof profile?.api === 'string' ? { api: profile.api } : {}),
        ...(typedKey !== undefined ? { apiKey: typedKey } : {}),
      }
    } else if (stored && (drafted || keyRemoved)) {
      const targetURL = draftURL ?? savedBaseURL
      if (!targetURL) throw invalid('Enter the endpoint first')
      const targetApi = draftApi ?? (typeof profile?.api === 'string' ? profile.api : (entry?.declared === false ? savedApi : undefined))
      request = {
        baseURL: targetURL,
        ...(targetApi ? { api: targetApi } : {}),
        ...(typedKey !== undefined ? { apiKey: typedKey } : {}),
      }
    } else if (preset !== undefined) {
      // A preset before it is added: its curated endpoint, asked live with the typed key.
      request = {
        baseURL: draftURL ?? presetBaseURL(preset, draftApi ?? preset.api),
        ...(protocols.includes(draftApi ?? preset.api) ? { api: draftApi ?? preset.api } : {}),
        ...(typedKey !== undefined ? { apiKey: typedKey } : {}),
      }
    } else {
      request = {
        baseURL: checkEndpoint(body.baseURL),
        ...(protocols.includes(body.api) ? { api: body.api } : {}),
        ...(typedKey !== undefined ? { apiKey: typedKey } : {}),
      }
    }
    if (request.api === 'google-generative-ai' && !request.provider && !request.apiKey) throw invalid('Enter the API key.')

    const storedKeySkipped = drafted && typedKey === undefined && !keyRemoved && entry !== undefined && await hasStoredKey(entry, profile, credentials)
    let models
    try {
      models = await ctx.llm.discoverModels(PI_AI, request, signal)
    } catch (error) {
      const status = statusFromError(error)
      if (storedKeySkipped && isAuthStatus(status)) {
        throw Object.assign(new Error(SKIPPED_KEY_FETCH_HINT), { code: 'AUTH', status })
      }
      if (signal.aborted && error?.code === 'ABORTED') {
        throw Object.assign(new Error('Connection timed out'), { code: 'TIMEOUT' })
      }
      throw classifyProviderError(error)
    }
    const known = request.provider === undefined ? await knownCatalogModels() : undefined
    // Discovered rows on a preset's official endpoint pick up the preset's curated
    // starter metadata for whatever the listing leaves out.
    const starterPreset = preset
      ?? (entry !== undefined && isOfficialPresetRoute(provider, { declared: entry.declared === true, baseURL: request.baseURL ?? (typeof profile?.baseURL === 'string' && profile.baseURL !== '' ? profile.baseURL : undefined) })
        ? presetOf(provider)
        : undefined)
    return mapDiscovered(models, known, starterMapFor(starterPreset), profile?.defaultContextWindow)
  }

  // Probe one provider connection or model without persisting changes or retrying.
  // Saved, unmodified routes serving the named model run through `ctx.llm.stream` so
  // native auth, OAuth and adapter compatibility match real turns; drafts, typed keys,
  // custom providers and unsaved models run a bounded, no-redirect HTTP probe.
  async function testProvider(rawBody, { signal, fetchImpl: overrideFetch } = {}) {
    const body = rawBody && typeof rawBody === 'object' ? rawBody : {}
    const { settings, credentials } = usable()
    const map = sections(settings)
    const protocols = protocolsOf(map.get(PI_AI))
    const provider = typeof body.provider === 'string' && body.provider.trim() !== '' ? body.provider.trim() : undefined
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    const entry = provider === undefined ? undefined : entryOf(provider)
    if (provider !== undefined && entry === undefined && !presetOf(provider)) throw invalid(`${provider} is not set up`)
    const family = familyOf(entry)
    const profile = entry === undefined ? undefined : profileOf(entry, map)
    const keyRemoved = body.key === null
    const typedKey = !keyRemoved && typeof body.key === 'string' && body.key.trim() !== '' ? checkKey(body.key) : undefined
    const draftURL = typeof body.baseURL === 'string' && body.baseURL.trim() !== '' ? checkEndpoint(body.baseURL) : undefined
    if (typeof body.api === 'string' && body.api !== '' && !protocols.includes(body.api)) {
      throw invalid(`The protocol must be one of ${protocols.join(', ')}`)
    }
    const draftApi = typeof body.api === 'string' && body.api !== '' ? body.api : undefined
    const started = Date.now()
    const elapsed = () => Math.max(1, Date.now() - started)
    const blocked = entry && routeProblem(entry, map)
    if (blocked) throw blocked
    if (!model) {
      const found = await discoverModels({ ...body, source: 'remote' }, { signal })
      return { ok: true, mode: 'models', count: found.length, latencyMs: elapsed() }
    }
    identifier(model, 'Model ID')

    const savedBaseURL = family === 'deepseek'
      ? deepSeekBaseURL(entry, profile)
      : ((typeof profile?.baseURL === 'string' && profile.baseURL !== '' ? profile.baseURL : undefined) ?? entry?.defaultBaseURL)
    const savedApi = family === 'deepseek'
      ? 'anthropic-messages'
      : ((typeof profile?.api === 'string' ? profile.api : undefined) ?? (entry?.declared === false ? catalogProtocol(provider) : 'openai-completions'))
    const drafted = entry !== undefined && (
      (draftURL !== undefined && draftURL !== savedBaseURL)
      || (draftApi !== undefined && savedApi !== undefined && draftApi !== savedApi)
    )

    const canUseStream = entry !== undefined
      && profile !== undefined
      && !drafted
      && typedKey === undefined
      && !keyRemoved
      && typeof ctx.llm.stream === 'function'
      && (ctx.llm.listProviders?.() ?? []).some(item => item.id === provider)
    if (canUseStream) {
      const models = await ctx.llm.listModels(provider).catch(error => { throw classifyProviderError(error) })
      if (models.some(item => item.id === model)) {
        const result = await checkProviderModel({ provider, model, revision: map.get(PI_AI)?.revision }, signal)
        return { ok: true, mode: 'model', model, latencyMs: result.latencyMs ?? elapsed() }
      }
    }
    if (provider === CHATGPT_PROVIDER || (entry !== undefined && family !== 'pi-ai' && family !== 'deepseek')) {
      return { ok: false, mode: 'model', model, latencyMs: elapsed(), code: 'UNSUPPORTED', error: 'Save changes first to test this model' }
    }
    const targetURL = draftURL ?? savedBaseURL
    if (!targetURL) throw invalid('Enter the endpoint first')
    const targetApi = family === 'deepseek' ? 'anthropic-messages' : (draftApi ?? savedApi)
    if (!targetApi || !LISTABLE_PROTOCOLS.has(targetApi)) {
      return { ok: false, mode: 'model', model, latencyMs: elapsed(), code: 'UNSUPPORTED', error: 'Save changes first to test this model' }
    }
    const apiKey = typedKey ?? (!drafted && !keyRemoved && entry !== undefined ? await resolveStoredKey(entry, profile, credentials) : undefined)
    const storedKeySkipped = drafted && typedKey === undefined && !keyRemoved && entry !== undefined && await hasStoredKey(entry, profile, credentials)
    if (family === 'deepseek' && drafted) throw invalid('Use a custom gateway for a different DeepSeek endpoint.')
    if (targetApi === 'google-generative-ai' && !apiKey) throw invalid('Enter the API key.')
    const result = await probeHttpModel({
      baseURL: targetURL,
      api: targetApi,
      apiKey,
      model,
      signal,
      fetchImpl: overrideFetch ?? fetchImpl,
    })
    if (!result.ok && storedKeySkipped && isAuthStatus(result.status)) {
      return { ...result, mode: 'model', model, latencyMs: elapsed(), error: SKIPPED_KEY_TEST_HINT }
    }
    return { ...result, mode: 'model', model, latencyMs: elapsed() }
  }

  // Which editor a provider's settings take: a pi-ai route, the DeepSeek section, or none.
  const familyOf = entry => (entry?.settingsNs === PI_AI ? 'pi-ai' : entry?.settingsNs === DEEPSEEK ? 'deepseek' : undefined)
  // The profile fields this page edits. A route the adapter ships keeps its own name and
  // protocol; only a hand-declared route names them.
  const fieldsOf = (entry) => {
    const family = familyOf(entry)
    if (family === 'deepseek') return ['models', 'retryPolicy']
    if (family !== 'pi-ai') return []
    // Subscription plan routes own their endpoint and relay; only their models and retries are the user's.
    if (entry.provider === CHATGPT_PROVIDER || entry.provider === XAI_PLAN_PROVIDER) return ['models', 'retryPolicy']
    return entry.declared === true
      ? ['displayName', 'baseURL', 'api', 'models', 'retryPolicy']
      : ['baseURL', 'models', 'modelOverrides', 'retryPolicy']
  }
  const sectionPath = (entry, field) => [...entry.settingsPath, field]
  const credentialHints = (entry) => {
    const endpointEnv = new Set(entry.baseURLEnv ?? [])
    return (entry.nativeAuth?.env ?? []).filter(name => !endpointEnv.has(name))
  }

  // Everything one provider's page shows: its key, endpoint and protocol, its model list
  // as the user layer holds it beside what it inherits, and its retry policy. Secrets
  // never ride: a stored key shows only the store's masked preview.
  // A blank route for an endpoint DSH ships nothing about: what the add page offers.
  function customTemplate(map, settings) {
    const section = map.get(PI_AI)
    const geminiLevels = geminiLevelsOf(section)
    return {
      id: '', name: '', family: 'pi-ai', declared: true, isNew: true,
      revision: section?.revision,
      writable: settings.writable !== false,
      removable: false,
      key: { configured: false, writable: true },
      env: [],
      fields: ['displayName', 'baseURL', 'api', 'models', 'retryPolicy'],
      displayName: { value: '', placeholder: '' },
      baseURL: { value: '', placeholder: '', env: [] },
      api: { value: '', choices: protocolsOf(section) },
      models: {
        user: null, overrides: null, inherited: [], installed: [], served: [],
        defaults: PI_AI_DEFAULTS,
        reasoningLevels: reasoningLevelsOf(section),
        ...(geminiLevels.includes('xhigh') ? { geminiLevels } : {}),
        levelsOnly: false, listable: true, hasCatalog: false, maxModels: MAX_MODELS,
      },
      retry: { ...retryDefaults(), value: null, inherited: null },
    }
  }
  async function presetTemplate(preset, map, settings) {
    const section = map.get(PI_AI)
    const { writable } = await keyState(preset.id, undefined, map)
    const key = { configured: false, writable }
    const starterModels = Array.isArray(preset.models) && preset.models.length > 0
      ? preset.models.map((model) => {
          const { compatByApi: _internalCompat, ...rest } = model
          const modelCompat = presetModelCompat(model, preset.api)
          return {
            ...rest,
            ...(Array.isArray(rest.input) ? { input: [...rest.input] } : {}),
            ...(rest.reasoningEfforts !== undefined
              ? { reasoningEfforts: rest.reasoningEfforts === false ? false : { ...rest.reasoningEfforts } }
              : {}),
            ...(modelCompat !== undefined ? { compat: { ...modelCompat } } : {}),
          }
        })
      : null
    const geminiLevels = geminiLevelsOf(section)
    return {
      id: preset.id,
      name: preset.name,
      family: 'pi-ai',
      declared: true,
      isNew: true,
      preset: true,
      ...(preset.sponsored ? { sponsored: true } : {}),
      ...(preset.keyUrl ? { keyUrl: preset.keyUrl } : {}),
      revision: section?.revision,
      writable: settings.writable !== false,
      removable: false,
      key,

      fields: ['displayName', 'baseURL', 'api', 'models', 'retryPolicy'],
      displayName: { value: preset.name, placeholder: preset.name },
      baseURL: { value: preset.baseURL, placeholder: preset.baseURL, env: [], ...(preset.baseURLs ? { byApi: preset.baseURLs } : {}) },
      api: { value: preset.api, choices: preset.baseURLs ? protocolsOf(section).filter(item => Object.hasOwn(preset.baseURLs, item)) : protocolsOf(section) },
      models: {
        user: starterModels, overrides: null, inherited: [], installed: [], served: [],
        defaults: PI_AI_DEFAULTS,
        reasoningLevels: reasoningLevelsOf(section),
        ...(geminiLevels.includes('xhigh') ? { geminiLevels } : {}),
        levelsOnly: false, listable: true, maxModels: MAX_MODELS,
      },
      retry: { ...retryDefaults(), value: null, inherited: null },
    }
  }
  async function providerDetail(provider, { custom = false } = {}) {
    const { settings } = usable()
    const map = sections(settings)
    if (custom) return customTemplate(map, settings)
    const providerId = String(provider ?? '')
    const entry = entryOf(providerId)
    if (entry === undefined) {
      const preset = presetOf(providerId)
      if (preset !== undefined) return presetTemplate(preset, map, settings)
      throw invalid(`${provider} is not set up`)
    }
    const section = map.get(entry.settingsNs)
    const profile = profileOf(entry, map)
    const user = profileOf(entry, map, 'user') ?? {}
    const base = profileOf(entry, map, 'base') ?? {}
    // A route DSH ships but nobody added yet opens as the page that adds it.
    const isNew = familyOf(entry) === 'pi-ai' && profile === undefined
    if (isNew && entry.declared === true) throw invalid(`${provider} is not set up`)
    const family = familyOf(entry)
    const fields = fieldsOf(entry)
    const problem = routeProblem(entry, map)
    const catalog = problem || isNew ? [] : await ctx.llm.listModels(entry.provider).catch(() => [])
    const key = await keyState(providerId, entry, map, true)
    const declared = entry.declared === true
    const api = typeof profile?.api === 'string' ? profile.api : undefined
    // Subscription plan routes list their models through their own sign-in, not an endpoint.
    const effectiveBaseURL = (typeof profile?.baseURL === 'string' && profile.baseURL !== '' ? profile.baseURL : undefined) ?? entry.defaultBaseURL
    const effectiveApi = api ?? (declared ? 'openai-completions' : catalogProtocol(entry.provider))
    const listable = family === 'deepseek'
      ? true
      : family === 'pi-ai' && (declared || effectiveBaseURL !== undefined)
        ? effectiveApi !== undefined && LISTABLE_PROTOCOLS.has(effectiveApi)
        : false
    // A catalog route's installed models, read from the adapter's own registry without
    // asking the endpoint; a hand-declared route has none behind its list.
    let installed = []
    if (family === 'pi-ai' && !declared) {
      try { installed = await ctx.llm.discoverModels(PI_AI, { provider: entry.provider }) } catch { installed = [] }
    }
    const inheritedModels = family === 'deepseek'
      ? (Array.isArray(base.models) ? base.models : schemaDefault(section, ['models']) ?? [])
      : (Array.isArray(base.models) ? base.models : [])
    const number = (value, fallback) => (typeof value === 'number' && value > 0 ? value : fallback)
    const explicitDefaultWindow = number(user.defaultContextWindow, number(base.defaultContextWindow, undefined))
    const explicitDefaultMaxTokens = number(user.defaultMaxTokens, number(base.defaultMaxTokens, undefined))
    const defaults = family === 'deepseek'
      ? {
          contextWindow: explicitDefaultWindow ?? number(profile?.defaultContextWindow, DEEPSEEK_DEFAULTS.contextWindow),
          maxTokens: number(user.maxTokens, number(base.maxTokens, number(profile?.maxTokens, DEEPSEEK_DEFAULTS.maxTokens))),
          input: DEEPSEEK_DEFAULTS.input,
        }
      : {
          contextWindow: explicitDefaultWindow ?? (profile?.defaultContextWindow !== 1_000_000 ? number(profile?.defaultContextWindow, PI_AI_DEFAULTS.contextWindow) : PI_AI_DEFAULTS.contextWindow),
          maxTokens: explicitDefaultMaxTokens ?? (profile?.defaultMaxTokens !== 128_000 ? number(profile?.defaultMaxTokens, PI_AI_DEFAULTS.maxTokens) : PI_AI_DEFAULTS.maxTokens),
          input: Array.isArray(profile?.defaultInput) && profile.defaultInput.length > 0 ? profile.defaultInput : PI_AI_DEFAULTS.input,
        }
    const retry = fields.includes('retryPolicy') ? retryDefaults(base.retryPolicy) : undefined
    const isBuiltInGemini = !declared && entry.provider === 'google'
    const isGemini = api === 'google-generative-ai' || isBuiltInGemini
    const rawLevels = family === 'pi-ai' ? reasoningLevelsOf(section) : []
    const geminiLevels = family === 'pi-ai' ? geminiLevelsOf(section) : []
    const reasoningLevels = isBuiltInGemini
      ? rawLevels.filter(level => geminiLevels.includes(level))
      : rawLevels
    // Surface each built-in pi-ai model's native supported reasoning level ids (without
    // guessing wire spellings) so the editor can show inherited reasoning state and write
    // `false` when disabled. Verified non-reasoning models carry `reasoningLevels: false`
    // to distinguish them from unknown cold-start state over an existing override.
    const nativeReasoning = new Map()
    if (family === 'pi-ai' && !declared && !isNew) {
      const explicitIds = new Set()
      if (user.modelOverrides && typeof user.modelOverrides === 'object') {
        for (const [id, override] of Object.entries(user.modelOverrides)) {
          if (override && typeof override === 'object' && Object.hasOwn(override, 'reasoningEfforts') && override.reasoningEfforts !== undefined) {
            explicitIds.add(id)
          }
        }
      }
      if (Array.isArray(user.models)) {
        for (const item of user.models) {
          if (item && typeof item === 'object' && typeof item.id === 'string' && Object.hasOwn(item, 'reasoningEfforts') && item.reasoningEfforts !== undefined) {
            explicitIds.add(item.id)
          }
        }
      }
      const ids = [...new Set([...installed.slice(0, MAX_MODELS).map(model => model.id), ...catalog.map(model => model.id)])]
      const toQuery = []
      for (const id of ids) {
        const cacheKey = `${entry.provider}\u0000${id}`
        if (nativeCatalogLevels.has(cacheKey)) {
          nativeReasoning.set(id, nativeCatalogLevels.get(cacheKey))
        } else if (!explicitIds.has(id) && typeof ctx.llm.resolveModelInfo === 'function') {
          toQuery.push([id, cacheKey])
        }
      }
      if (toQuery.length > 0) {
        await Promise.all(toQuery.map(async ([id, cacheKey]) => {
          const info = await ctx.llm.resolveModelInfo(entry.provider, id).catch(() => undefined)
          if (info === undefined) return
          const levels = reasoningLevelsFromModelInfo(info) ?? false
          nativeCatalogLevels.set(cacheKey, levels)
          nativeReasoning.set(id, levels)
        }))
      }
    }
    const officialPreset = isOfficialPresetRoute(entry.provider, { declared, baseURL: profile?.baseURL })
    const configuredPreset = officialPreset ? presetOf(entry.provider) : undefined
    const meta = providerMeta(entry.provider, { declared, baseURL: profile?.baseURL })
    return {
      id: entry.provider,
      name: declared && !officialPreset
        ? entry.displayName
        : displayNameOf(entry.provider, entry.displayName),
      family: family ?? null,
      declared,
      ...(isNew ? { isNew: true } : {}),
      ...(officialPreset ? { preset: true } : {}),
      ...(meta.sponsored ? { sponsored: true } : {}),
      ...(meta.keyUrl ? { keyUrl: meta.keyUrl } : {}),
      revision: section?.revision,
      writable: settings.writable !== false && fields.length > 0,
      removable: !isNew && family === 'pi-ai' && profileOf(entry, map, 'user') !== undefined && profileOf(entry, map, 'base') === undefined,
      key: key && { configured: key.configured, writable: key.writable },
      fields,
      displayName: { value: typeof user.displayName === 'string' ? user.displayName : '', placeholder: typeof base.displayName === 'string' && base.displayName !== '' ? base.displayName : (declared && !officialPreset ? entry.provider : displayNameOf(entry.provider, entry.provider)) },
      baseURL: {
        value: publicEndpoint(user.baseURL, configuredPreset),
        placeholder: publicEndpoint(base.baseURL || entry.defaultBaseURL, configuredPreset) || (family === 'deepseek' ? DEEPSEEK_ENDPOINT : ''),

        ...(configuredPreset?.baseURLs ? { byApi: configuredPreset.baseURLs } : {}),
      },
      api: {
        value: api ?? '',
        choices: family === 'pi-ai'
          ? (configuredPreset?.baseURLs
              ? protocolsOf(map.get(PI_AI)).filter(item => Object.hasOwn(configuredPreset.baseURLs, item) || item === api)
              : protocolsOf(map.get(PI_AI)))
          : [],
      },
      models: {
        user: Array.isArray(user.models) ? user.models.map(model => typeof model === 'string' ? { id: model } : model) : null,
        overrides: user.modelOverrides && typeof user.modelOverrides === 'object' ? user.modelOverrides : null,
        inherited: inheritedModels,
        installed: installed.slice(0, MAX_MODELS).map(model => ({
          id: model.id,
          ...(model.name ? { name: model.name } : {}),
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
          ...(model.inputModalities ? { input: [...model.inputModalities] } : {}),
          ...(nativeReasoning.has(model.id) ? { reasoningLevels: nativeReasoning.get(model.id) } : {}),
        })),
        served: catalog.map(model => ({
          id: model.id,
          ref: entry.provider + '/' + model.id,
          name: model.name,
          ...(model.input ? { input: model.input } : {}),
          ...(nativeReasoning.has(model.id) ? { reasoningLevels: nativeReasoning.get(model.id) } : {}),
        })),
        defaults,
        reasoningLevels,
        ...(family === 'pi-ai' && geminiLevels.includes('xhigh') ? { geminiLevels } : {}),
        levelsOnly: isGemini,
        listable,
        hasCatalog: family === 'pi-ai' && !declared && installed.length > 0,
        maxModels: MAX_MODELS,
      },
      retry: retry === undefined ? null : {
        ...retry,
        value: user.retryPolicy && typeof user.retryPolicy === 'object' ? user.retryPolicy : null,
        inherited: base.retryPolicy && typeof base.retryPolicy === 'object' ? base.retryPolicy : null,
      },
    }
  }

  // One provider's edits as path writes against its stored section, then its key. `patch`
  // names fields the page edits; null puts a field back to what it inherits. `key` is a
  // new key, or null to remove the stored one. Nothing outside the named fields changes.
  async function saveProvider(body) {
    const { settings } = usable()
    const provider = String(body?.provider ?? '').trim()
    const entry = entryOf(provider)
    if (entry === undefined) throw invalid(`${provider} is not set up`)
    const family = familyOf(entry)
    const fields = fieldsOf(entry)
    const map = sections(settings)
    const section = map.get(entry.settingsNs)
    const profile = profileOf(entry, map)
    if (family === 'pi-ai' && profile === undefined) throw invalid(`${provider} is not set up`)
    if (body.revision !== section?.revision) throw stale()
    const blocked = routeProblem(entry, map)
    if (blocked) throw blocked
    if (!fields.length) throw invalid('This provider cannot be changed here.')
    const user = profileOf(entry, map, 'user') ?? {}
    const baseProfile = profileOf(entry, map, 'base')
    const patch = body?.patch && typeof body.patch === 'object' ? body.patch : {}
    const protocols = protocolsOf(map.get(PI_AI))
    const needsLookup = family === 'pi-ai' && entry.declared !== true
      && (needsCatalogWindowLookup(patch.models) || needsCatalogWindowLookup(patch.modelOverrides))
    const installedWindows = needsLookup ? await installedContextWindows(provider) : undefined
    const baseWindows = modelWindowMap(Array.isArray(baseProfile?.models) ? baseProfile.models : (family === 'deepseek' ? schemaDefault(section, ['models']) : undefined))
    const defaultWindow = whole(profile?.defaultContextWindow)
    const contextWindowFor = id => installedWindows?.get(id) ?? baseWindows.get(id) ?? defaultWindow
    const sectionWalk = family === 'deepseek' ? schemaOf(section) : undefined
    const modelItemNode = sectionWalk ? sectionWalk.at(sectionWalk.at(sectionWalk.nodeAt(sectionPath(entry, 'models')))?.inner) : undefined
    const preferImageTargetBytes = family === 'deepseek'
      && modelItemNode?.dict?.imageTargetBytes !== undefined
      && modelItemNode?.dict?.imageMaxBytes === undefined
    const cleaned = {}
    for (const [field, raw] of Object.entries(patch)) {
      if (!fields.includes(field)) throw invalid(`${provider} cannot change ${field} here`)
      cleaned[field] = raw === null ? undefined : cleanField(field, raw, { family, declared: entry.declared === true, protocols, contextWindowFor, preferImageTargetBytes })
    }
    const oldApi = profile?.api ?? 'openai-completions'
    const nextApi = Object.hasOwn(cleaned, 'api') ? (cleaned.api ?? baseProfile?.api ?? 'openai-completions') : oldApi
    const nextBaseURL = Object.hasOwn(cleaned, 'baseURL') ? (cleaned.baseURL ?? baseProfile?.baseURL) : profile?.baseURL
    const knownPreset = presetOf(provider)
    const wasOfficialPreset = isOfficialPresetRoute(provider, { declared: entry.declared === true, baseURL: profile?.baseURL })
      ? knownPreset
      : undefined
    const officialPreset = isOfficialPresetRoute(provider, { declared: entry.declared === true, baseURL: nextBaseURL })
      ? knownPreset
      : undefined
    const starterById = Array.isArray(knownPreset?.models) && knownPreset.models.length > 0
      ? new Map(knownPreset.models.map(model => [model.id.toLowerCase(), model]))
      : undefined
    const reconcileModelList = (list) => list.map((model) => {
      if (!isRecord(model) || typeof model.id !== 'string') return model
      const starter = starterById?.get(model.id.toLowerCase())
      if (!starter) return model
      const { compatByApi: _internalCompat, compat: rawCompat, ...rest } = model
      const modelCompat = reconcileStarterCompat(rawCompat, starter, nextApi, { official: officialPreset !== undefined })
      return modelCompat !== undefined ? { ...rest, compat: modelCompat } : rest
    })
    const ops = []
    for (const [field, rawValue] of Object.entries(cleaned)) {
      let value = rawValue
      if (field === 'models' && value !== undefined && starterById !== undefined) {
        value = reconcileModelList(value)
      }
      if (value === undefined) {
        if (user[field] !== undefined) ops.push({ op: 'unset', path: sectionPath(entry, field) })
      } else if ((field === 'retryPolicy' || field === 'modelOverrides') && isRecord(user[field])) {
        ops.push(...leafOps(sectionPath(entry, field), user[field], value))
      } else {
        ops.push({ op: 'set', path: sectionPath(entry, field), value })
      }
    }
    // A catalog route's model list replaces the catalog, so per-model customizations
    // beside it would be refused; the list carries them instead.
    if (patch.models !== undefined && patch.models !== null && user.modelOverrides !== undefined && patch.modelOverrides === undefined) {
      ops.push({ op: 'unset', path: sectionPath(entry, 'modelOverrides') })
    }
    // A remote→local move through this save fills the budget the same way
    // the startup scan does, unless either layer already set it explicitly.
    // Only pi-ai routes know `requestImageMaxBytes`: writing it onto a non-pi-ai
    // namespace (for example `llm-deepseek`) violates that adapter's schema, so
    // the backfill is namespaced as strictly as the schema itself.
    const movedToLocal = entry.settingsNs === PI_AI
      && Object.hasOwn(cleaned, 'baseURL')
      && !isLocalEndpoint(profile?.baseURL) && isLocalEndpoint(nextBaseURL)
    if (movedToLocal) {
      const moveBudget = imageBudgetForRoute(provider, { ...profile, baseURL: nextBaseURL, api: nextApi }, [baseProfile ?? {}, user])
      if (moveBudget) ops.push(...imageBudgetWriteOps(entry.settingsPath, moveBudget))
    }
    // A protocol change or official↔unofficial endpoint transition reconciles route and
    // starter model compatibility switches so vendor-only switches neither stick to a proxy
    // nor vanish when returning to an official endpoint (including null/empty reset to base).
    const apiChanged = Object.hasOwn(cleaned, 'api') && nextApi !== profile?.api
    const officialChanged = knownPreset !== undefined && (wasOfficialPreset !== undefined) !== (officialPreset !== undefined)
    if (apiChanged || officialChanged) {
      const baseCompat = CUSTOM_COMPAT[nextApi]
      const extraCompat = presetCompat(officialPreset, nextApi)
      const compat = baseCompat || extraCompat ? { ...baseCompat, ...extraCompat } : undefined
      const oldDefaults = { ...CUSTOM_COMPAT[oldApi], ...presetCompat(wasOfficialPreset, oldApi) }
      const presetManagedKeys = new Set(Object.keys(presetCompat(knownPreset, nextApi) ?? {}))
      const tuned = isRecord(user.compat)
        ? Object.fromEntries(Object.entries(user.compat).filter(([key, value]) => {
            if (sameValue(value, oldDefaults[key])) return false
            if (apiChanged) return compat !== undefined && Object.hasOwn(compat, key)
            return !presetManagedKeys.has(key) || (extraCompat !== undefined && Object.hasOwn(extraCompat, key))
          }))
        : {}
      const nextCompat = compat !== undefined || Object.keys(tuned).length > 0 ? { ...compat, ...tuned } : undefined
      if (nextCompat !== undefined) {
        if (!sameValue(user.compat, nextCompat)) ops.push({ op: 'set', path: sectionPath(entry, 'compat'), value: nextCompat })
      } else if (user.compat !== undefined) {
        ops.push({ op: 'unset', path: sectionPath(entry, 'compat') })
      }
      if (patch.models === undefined && starterById !== undefined && Array.isArray(user.models)) {
        const reconciled = reconcileModelList(user.models)
        if (!sameValue(user.models, reconciled)) {
          ops.push({ op: 'set', path: sectionPath(entry, 'models'), value: reconciled })
        }
      }
    }
    const changedTarget = apiChanged || Object.hasOwn(cleaned, 'baseURL') && nextBaseURL !== profile?.baseURL
    if (changedTarget && profile?.headers && Object.keys(profile.headers).length) {
      throw invalid('Add a separate gateway for this endpoint. Existing headers are bound to their original route.')
    }
    const changingKey = body.key !== undefined
    if (changedTarget && !changingKey && (refOf(profile) || entry.nativeAuth)) {
      throw invalid('Enter a new API key for this endpoint or remove the current key.')
    }
    if (nextApi === 'google-generative-ai' && changingKey && body.key === null && changedTarget) throw invalid('Enter the API key.')
    if (changedTarget && entry.nativeAuth && body.key === null) throw invalid('Enter a new API key for this endpoint.')
    const key = changingKey ? await saveKey(provider, entry, map, body.key, changedTarget, ops) : undefined
    const all = changedTarget || body.key === null || 'retryPolicy' in patch || 'modelOverrides' in patch
    if (all || 'models' in patch) await checkMutation(provider, body, cleaned.models, all)
    if (ops.length) await updateSettings(settings, ops, section?.revision, entry.settingsNs)
    else if (sections(settings).get(entry.settingsNs)?.revision !== body.revision) throw stale()
    if (key) await key()
    return viewAfterSave()
  }

  async function saveProviderModels(body) {
    const { settings } = usable()
    const provider = String(body.provider ?? '').trim()
    if (provider === '') throw invalid('Choose a provider')
    const map = sections(settings)
    const entry = entryOf(provider)
    if (entry === undefined || entry.settingsNs !== PI_AI) throw invalid(`No editable provider ${provider}`)
    if (profileOf(entry, map, 'user') === undefined) throw invalid(`${provider} cannot be changed here`)
    const profile = profileOf(entry, map)
    const listable = typeof profile?.baseURL === 'string' && profile.baseURL !== ''
      && LISTABLE_PROTOCOLS.has(typeof profile.api === 'string' ? profile.api : 'openai-completions')
    if (!listable) throw invalid(`${provider} has no model list to refresh here`)
    const section = map.get(PI_AI)
    if (body.revision !== undefined && section !== undefined && body.revision !== section.revision) {
      throw stale()
    }
    const list = Array.isArray(body.models) ? body.models : []
    if (list.length === 0) throw invalid('Select at least one model')
    if (list.length > MAX_MODELS) throw invalid(`At most ${MAX_MODELS} models can be kept`)
    const known = await knownCatalogModels()
    const current = new Map((Array.isArray(profile?.models) ? profile.models : [])
      .map(model => [typeof model === 'string' ? model : model?.id, model])
      .filter(([id]) => typeof id === 'string' && id !== ''))
    const openaiEntry = provider === CHATGPT_PROVIDER ? entryOf('openai') : undefined
    const openaiProfile = openaiEntry ? profileOf(openaiEntry, map) : undefined
    const hasOfficialOpenAI = provider === CHATGPT_PROVIDER
      && typeof ctx.llm.resolveModelInfo === 'function'
      && (ctx.llm.listProviders?.() ?? []).some(item => item.id === 'openai')
      && (typeof openaiProfile?.baseURL !== 'string' || openaiProfile.baseURL === '')
    const models = await Promise.all(list.map(async (model) => {
      const id = typeof model === 'string' ? model.trim() : model?.id?.trim()
      const old = current.get(id)
      const saved = typeof old === 'string' ? { id: old } : old
      const incoming = typeof model === 'string' ? { id: model } : model
      const incomingHasEfforts = Object.prototype.hasOwnProperty.call(incoming, 'reasoningEfforts') && incoming.reasoningEfforts !== undefined
      let fallbackEfforts
      if (provider === CHATGPT_PROVIDER && !incomingHasEfforts && saved?.reasoningEfforts === undefined && id) {
        if (hasOfficialOpenAI) {
          const info = await ctx.llm.resolveModelInfo('openai', id).catch(() => undefined)
          fallbackEfforts = openaiReasoningEfforts(info)
        }
        fallbackEfforts ??= fallbackChatGPTReasoningEfforts(id)
      } else if (provider === XAI_PLAN_PROVIDER && !incomingHasEfforts && saved?.reasoningEfforts === undefined && id) {
        fallbackEfforts = fallbackXaiReasoningEfforts(id)
      }
      const mergedInput = { ...saved, ...incoming, ...(fallbackEfforts !== undefined ? { reasoningEfforts: fallbackEfforts } : {}) }
      const next = modelEntry(mergedInput, known, profile?.defaultContextWindow)
      const combined = { ...saved, ...next }
      // If the caller explicitly supplied reasoningEfforts that normalized to nothing
      // (e.g. invalid keys or off-only), do not resurrect a stale saved.reasoningEfforts.
      if (incomingHasEfforts && next.reasoningEfforts === undefined) delete combined.reasoningEfforts
      if (next.maxTokens === undefined) delete combined.maxTokens
      return combined
    }))
    if (new Set(models.map(model => model.id)).size !== models.length) throw invalid('Two models have the same id')
    if (provider !== CHATGPT_PROVIDER && provider !== XAI_PLAN_PROVIDER) await checkMutation(provider, body, models, false)
    await updateSettings(settings, [{ op: 'set', path: [...entry.settingsPath, 'models'], value: models }], section?.revision)
    return viewAfterSave()
  }

  return { addProvider, providerDetail, discoverModels, testProvider, saveProvider, saveProviderModels }
}
