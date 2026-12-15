import { estimateContextTokens } from './context-window.js'
import type { UsageBudgets } from './usage-budgets.js'
import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { PreparedLlmCall, TokenUsage } from '@deepseek-ai/dsh-llm'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier, type RecordKind } from './model.js'
import type { SessionTokenUsage } from './native-sessions.js'
import { classifyProviderError } from './product-providers.js'
import type { ProductAuxiliaryUsage } from './product-usage.js'
import type { AsyncTx, Storage } from './storage.js'

export const auxiliaryFields = {
  'auxiliary-models': ['instanceId'],
  'auxiliary-model-save': ['instanceId', 'commandId', 'purpose', 'expectedRevision', 'enabled', 'provider', 'model', 'scopes'],
  'auxiliary-model-check': ['instanceId', 'purpose', 'expectedRevision'],
} as const

export const auxiliaryRecordKind = 'auxiliary-model' satisfies RecordKind

const scopes = {
  classification: ['desktop', 'feishu', 'github', 'schedule', 'im'],
  summary: ['main', 'router', 'worker'],
  embedding: ['memory', 'project'],
} as const

export type AuxiliaryPurpose = keyof typeof scopes
export type AuxiliaryScope = typeof scopes[AuxiliaryPurpose][number]

interface Configuration {
  purpose: AuxiliaryPurpose
  revision: number
  enabled: boolean
  provider: string
  model: string
  scopes: AuxiliaryScope[]
  checkedRoute?: string
  checkId?: string
}

export type AuxiliaryTarget = Readonly<Pick<Configuration, 'purpose' | 'revision' | 'provider' | 'model'> & { scope: AuxiliaryScope }>

export interface AuxiliaryAccess {
  purpose: AuxiliaryPurpose
  scope: AuxiliaryScope
  expectedRevision?: number
  allowForward: boolean
  /** Recheck the source or Session grant using this transaction, including the exact destination. */
  canForward: (tx: AsyncTx, target: AuxiliaryTarget) => boolean | Promise<boolean>
}

type Attribution = Pick<ProductAuxiliaryUsage, 'lane' | 'workBriefId' | 'workItemId' | 'ticketId'>

export interface AuxiliaryRequest extends AuxiliaryAccess, Attribution {
  text: string
  maxTokens: number
  timeoutMs?: number
  signal?: AbortSignal
  onDelivered?: () => Promise<void>
}

const samples = {
  classification: 'Classify "Please close the window" as request or update. Return only a JSON object with the key "kind".',
  summary: 'Summarize in one short English sentence. Keep the color and weekday. The team chose a violet banner. They will hang it on Tuesday.',
}

function matchesSample(purpose: AuxiliaryPurpose, text: string) {
  if (purpose === 'summary') return text.length < 90 && /\bviolet\b/iu.test(text) && /\bTuesday\b/iu.test(text)
  try { return JSON.parse(text)?.kind === 'request' } catch { return false }
}

function invalid(message: string) { return new CoreError('INVALID_INPUT', message) }

function conflict() {
  return new CoreError('CONFIG_REVISION_CONFLICT', 'Auxiliary model settings changed. Reload before trying again.')
}

function incompatible() {
  return new CoreError('AUXILIARY_INCOMPATIBLE', 'This model could not complete the selected task. Choose a compatible model.')
}

function purposeOf(value: unknown): AuxiliaryPurpose {
  if (value === 'classification' || value === 'summary' || value === 'embedding') return value
  throw invalid('Choose an auxiliary model purpose.')
}

function savedConfig(purpose: AuxiliaryPurpose, revision: number, payload: Record<string, unknown>): Configuration {
  const { provider, model, enabled, scopes: selected } = payload
  identifier(provider, 'Provider ID')
  identifier(model, 'Model ID')
  const allowed: readonly string[] = scopes[purpose]
  if (typeof enabled !== 'boolean' || !Array.isArray(selected) || selected.length > allowed.length
    || new Set(selected).size !== selected.length || selected.some(scope => !allowed.includes(scope)) || enabled && !selected.length) {
    throw invalid('Choose the data this model may receive.')
  }
  return { purpose, revision, enabled: purpose !== 'embedding' && enabled, provider, model, scopes: [...selected] }
}

function usageOf(usage?: TokenUsage): SessionTokenUsage {
  const valid = (count: number) => Number.isSafeInteger(count) && count >= 0
  if (!usage || ![usage.inputTokens, usage.outputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0,
    usage.reasoningTokens ?? 0, usage.totalTokens ?? 0].every(valid)) {
    return { calls: 1, reportedCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      reasoningTokens: 0, totalTokens: 0 }
  }
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens = 0 } = usage
  return { calls: 1, reportedCalls: 1, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens,
    totalTokens: usage.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens }
}

function checkSignal(signal: AbortSignal) {
  if (signal.aborted) throw new CoreError('AUXILIARY_ABORTED', 'The auxiliary model request timed out or was cancelled.')
}

export class AuxiliaryModels {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly context: Context,
    private readonly budgets?: UsageBudgets) {}

  private get llm(): Context['llm'] | undefined { return this.context.get('llm') }

  // A provider ID can be reused for another gateway. Retain only a digest of its public, redacted configuration.
  private route(config: Configuration) {
    const entry = this.llm?.listConfigurableProviders?.().find(item => item.provider === config.provider)
    const settings = this.context.get('settings') as { describe(options: { redactSecrets: true }): { ns: string; value?: unknown }[] } | undefined
    let profile: unknown = entry && settings?.describe({ redactSecrets: true }).find(section => section.ns === entry.settingsNs)?.value
    for (const key of entry?.settingsPath ?? []) {
      profile = profile && typeof profile === 'object' ? (profile as Record<string, unknown>)[key] : undefined
    }
    return createHash('sha256').update(JSON.stringify([config.provider, config.model, entry?.defaultBaseURL, profile])).digest('hex')
  }

  private view(config: Configuration) {
    const { purpose, revision, provider, model, checkedRoute } = config
    const supported = purpose !== 'embedding' && typeof this.llm?.prepareCall === 'function'
    const enabled = purpose !== 'embedding' && config.enabled
    const checked = enabled && supported && !!checkedRoute && checkedRoute === this.route(config)
    const status = !supported ? 'unavailable' : !enabled ? 'off' : checked ? 'ready' : 'unchecked'
    return { purpose, revision, provider, model, enabled, supported, checked, status,
      scopes: [...config.scopes], availableScopes: [...scopes[purpose]] }
  }

  private async list() {
    const llm = this.llm
    const providers = llm ? await Promise.all(llm.listProviders().map(async ({ id, name }) => {
      const models = await llm.listModels(id).catch(() => [])
      return { id, name, models: models.map(model => ({ id: model.id, name: model.name })) }
    })) : []
    const items = await this.storage.transaction(this.instanceId, async tx => {
      const result = []
      for (const purpose of Object.keys(scopes).map(purposeOf)) {
        const config = await tx.get<Configuration>(auxiliaryRecordKind, purpose)
        result.push(this.view(config ?? { purpose, revision: 0, enabled: false, provider: '', model: '', scopes: [] }))
      }
      return result
    })
    return { items, providers }
  }

  private validate(endpoint: keyof typeof auxiliaryFields, payload: Record<string, unknown>) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This model belongs to another Instance.')
    const fields: readonly string[] = auxiliaryFields[endpoint]
    if (Object.keys(payload).some(field => !fields.includes(field))) throw invalid('Unexpected auxiliary model field.')
    if (endpoint === 'auxiliary-models') return
    const { expectedRevision } = payload
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw invalid('Provide the current revision.')
    }
    return { purpose: purposeOf(payload.purpose), expectedRevision }
  }

  async dispatch(endpoint: string, payload: Record<string, unknown>) {
    if (endpoint === 'auxiliary-model-save') return this.configure(payload)
    if (endpoint !== 'auxiliary-model-check' && endpoint !== 'auxiliary-models') throw invalid('Unknown auxiliary model operation.')
    const check = this.validate(endpoint, payload)
    return check ? this.check(check.purpose, check.expectedRevision) : this.list()
  }

  async configure(payload: Record<string, unknown>) {
    const { purpose, expectedRevision } = this.validate('auxiliary-model-save', payload)!
    const { commandId } = payload
    identifier(commandId, 'commandId')
    const next = savedConfig(purpose, expectedRevision + 1, payload)
    const key = `command:${commandId}`
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<Configuration>(auxiliaryRecordKind, key)
      if (prior && canonicalJson(prior) !== canonicalJson(next)) {
        throw new CoreError('IDENTITY_CONFLICT', 'This command already saved different auxiliary model settings.')
      }
      const current = await tx.get<Configuration>(auxiliaryRecordKind, purpose)
      if (prior && current) return this.view(current)
      if ((current?.revision ?? 0) !== expectedRevision) throw conflict()
      if (current) await tx.replace(auxiliaryRecordKind, purpose, next)
      else await tx.insert(auxiliaryRecordKind, purpose, next)
      await tx.insert(auxiliaryRecordKind, key, next)
      return this.view(next)
    })
  }

  private async active(tx: AsyncTx, purpose: AuxiliaryPurpose, expectedRevision?: number) {
    const config = await tx.get<Configuration>(auxiliaryRecordKind, purpose)
    if (expectedRevision !== undefined && expectedRevision !== (config?.revision ?? 0)) throw conflict()
    if (purpose === 'embedding') throw new CoreError('AUXILIARY_UNSUPPORTED', 'This DSH has no embedding API. Basic search remains available.')
    if (!config?.enabled) throw new CoreError('AUXILIARY_DISABLED', 'This auxiliary model is off. Enable it in settings first.')
    if (!this.llm?.prepareCall) throw new CoreError('AUXILIARY_UNSUPPORTED', 'This DSH cannot prepare auxiliary model calls.')
    return config
  }

  async authorize(access: AuxiliaryAccess): Promise<AuxiliaryTarget> {
    return this.storage.transaction(this.instanceId, tx => this.authorizeIn(tx, access))
  }

  async authorizeIn(tx: AsyncTx, access: AuxiliaryAccess): Promise<AuxiliaryTarget> {
    if (tx.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This model belongs to another Instance.')
    const { scope, expectedRevision, canForward } = access
    const purpose = purposeOf(access.purpose)
    if (access.allowForward !== true) throw new CoreError('AUXILIARY_FORWARDING_DENIED', 'This data may not be forwarded to an auxiliary model.')
    const config = await this.active(tx, purpose, expectedRevision)
    if (!config.scopes.includes(scope)) throw new CoreError('AUXILIARY_SCOPE_DENIED', 'This data is outside the allowed model scope.')
    const { provider, model, revision } = config
    const target = Object.freeze({ purpose, provider, model, revision, scope })
    if (typeof canForward !== 'function' || await canForward(tx, target) !== true) {
      throw new CoreError('AUXILIARY_REVOKED', 'Permission to send this data has expired or been revoked.')
    }
    if (config.checkedRoute !== this.route(config)) {
      throw new CoreError('AUXILIARY_UNCHECKED', 'Check this model with a sample before sending data.')
    }
    return target
  }

  private async prepare(target: Pick<Configuration, 'provider' | 'model'>, maxTokens: number, signal: AbortSignal) {
    const { provider, model } = target
    checkSignal(signal)
    const llm = this.llm
    if (!llm?.prepareCall) throw new CoreError('AUXILIARY_UNSUPPORTED', 'This DSH cannot prepare auxiliary model calls.')
    const prepared = await llm.prepareCall({ provider, model, maxTokens }, signal).catch(error => {
      checkSignal(signal)
      throw classifyProviderError(error)
    })
    if (prepared.config.provider !== provider || prepared.config.model !== model
      || prepared.inputModalities && !prepared.inputModalities.includes('text')) throw incompatible()
    return prepared
  }

  private async check(purpose: AuxiliaryPurpose, revision: number) {
    const checkId = randomUUID()
    // Revoke a previous success before any fallible preparation. Only the latest check can restore it.
    const config = await this.storage.transaction(this.instanceId, async tx => {
      const current = await this.active(tx, purpose, revision)
      delete current.checkedRoute
      current.checkId = checkId
      await tx.replace(auxiliaryRecordKind, purpose, current)
      return current
    })
    const route = this.route(config)
    const pending = async (tx: AsyncTx) => {
      const current = await this.active(tx, purpose, revision)
      if (current.checkId !== checkId || route !== this.route(current)) throw conflict()
      return current
    }
    const signal = AbortSignal.timeout(15_000)
    const prepared = await this.prepare(config, 128, signal)
    await this.storage.transaction(this.instanceId, pending)
    const sample = purpose === 'classification' ? samples.classification : samples.summary
    const { text } = await this.generate(purpose, prepared, sample, signal, { lane: 'foreground' })
    if (!matchesSample(purpose, text)) throw incompatible()
    return this.storage.transaction(this.instanceId, async tx => {
      const current = await pending(tx)
      current.checkedRoute = route
      delete current.checkId
      await tx.replace(auxiliaryRecordKind, purpose, current)
      return this.view(current)
    })
  }

  async send(request: AuxiliaryRequest) {
    const input = { ...request }
    if (typeof input.text !== 'string' || !input.text.trim() || !Number.isSafeInteger(input.maxTokens) || input.maxTokens < 1
      || !['foreground', 'background'].includes(input.lane)) throw invalid('Provide text, an output limit and a usage lane.')
    if (Buffer.byteLength(input.text, 'utf8') > 131_072) throw invalid('Auxiliary model input exceeds the 128 KiB limit.')
    for (const field of ['workBriefId', 'workItemId', 'ticketId'] as const) {
      if (input[field] !== undefined) identifier(input[field], field)
    }
    const durationMs = input.timeoutMs ?? 60_000
    if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 60_000) throw invalid('Provide a bounded model deadline.')
    const signal = AbortSignal.timeout(durationMs)
    const deadline = input.signal ? AbortSignal.any([input.signal, signal]) : signal
    const target = await this.authorize(input)
    const pinned = { ...input, expectedRevision: target.revision }
    const prepared = await this.prepare(target, input.maxTokens, deadline)
    const result = await this.generate(target.purpose, prepared, input.text, deadline, input, durationMs, async () => {
      // A route change during preparation or reservation must not be recorded as a delivery.
      await this.authorize(pinned)
      if (input.onDelivered) {
        await input.onDelivered()
        await this.authorize(pinned)
      }
    })
    checkSignal(deadline)
    return { ...target, ...result }
  }

  private async generate(purpose: AuxiliaryPurpose, prepared: PreparedLlmCall, text: string, signal: AbortSignal, work: Attribution,
    durationMs = 60_000, beforeDispatch?: () => Promise<void>) {
    checkSignal(signal)
    const callId = randomUUID()
    const at = Date.now()
    const { provider, model } = prepared.config
    const reservation = await this.budgets?.reserve({ ...work, requestId: callId, role: 'auxiliary', purpose, provider, model,
      inputTokens: estimateContextTokens(text), outputTokens: prepared.config.maxTokens ?? 4096, durationMs })
    try {
      checkSignal(signal)
      await beforeDispatch?.()
      checkSignal(signal)
    } catch (error) {
      await this.budgets?.cancel(reservation)
      throw error
    }
    let output = ''
    let usage = usageOf()
    let complete = false
    let failure: unknown
    try {
      const response = prepared.stream({ ...prepared.config, signal, messages: [{ role: 'user', content: [{ type: 'text', text }] }] })
      for await (const chunk of response) {
        if (chunk.type === 'usage') usage = usageOf(chunk.usage)
        if (chunk.type === 'block-end' && chunk.block.type === 'text') output += chunk.block.text
        if (chunk.type !== 'finish') continue
        complete = chunk.reason.kind === 'stop'
        if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') failure = chunk.reason.failure
        break
      }
    } catch (error) { failure = error }
    const receipt: ProductAuxiliaryUsage = { id: callId, callId, instanceId: this.instanceId, purpose, provider, model, at, usage,
      elapsedMs: Math.max(0, Date.now() - at), lane: work.lane, ...(work.workBriefId ? { workBriefId: work.workBriefId } : {}),
      ...(work.workItemId ? { workItemId: work.workItemId } : {}), ...(work.ticketId ? { ticketId: work.ticketId } : {}) }
    // Retry only the receipt. Even a rejected result or a missing usage frame represents one attempted call.
    await commandTransaction(this.storage, this.instanceId, async tx => {
      if (!await tx.get('auxiliary-usage', callId)) await tx.insert('auxiliary-usage', callId, receipt)
    })
    await this.budgets?.settle(reservation, usage, Math.max(0, Date.now() - at))
    checkSignal(signal)
    if (failure) throw classifyProviderError(failure)
    if (!complete || !output.trim()) throw incompatible()
    return { text: output.trim(), usage, callId }
  }
}
