import { appearanceConflict, appearancePrompt, readAppearanceSuggestions } from './appearance-proposal.js'
import { estimateContextTokens } from './context-window.js'
import type { UsageBudgets } from './usage-budgets.js'
import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { PreparedLlmCall, TokenUsage } from '@deepseek-ai/dsh-llm'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier, type RecordKind } from './model.js'
import type { SessionTokenUsage } from './native-sessions.js'
import { classifyProviderError } from './product-providers.js'
import { providerGate } from './provider-gate.js'
import type { ProductAuxiliaryUsage } from './product-usage.js'
import type { AsyncTx, Storage } from './storage.js'

export const auxiliaryFields = {
  'auxiliary-models': ['instanceId'],
  'auxiliary-model-save': ['instanceId', 'commandId', 'purpose', 'expectedRevision', 'enabled', 'source', 'provider', 'model', 'scopes'],
  'auxiliary-model-check': ['instanceId', 'purpose', 'expectedRevision'],
  'appearance-propose': ['instanceId', 'requestId', 'provider', 'model', 'instruction', 'current'],
  'appearance-proposal-cancel': ['instanceId', 'requestId'],
} as const

export const auxiliaryRecordKind = 'auxiliary-model' satisfies RecordKind

const scopes = {
  classification: ['desktop', 'feishu', 'github', 'schedule', 'im'],
  summary: ['main', 'router', 'worker'],
  embedding: ['memory', 'project'],
} as const

export type AuxiliaryPurpose = keyof typeof scopes
export type AuxiliaryScope = typeof scopes[AuxiliaryPurpose][number]

interface Destination { provider: string; model: string }

type Configuration = {
  purpose: AuxiliaryPurpose
  revision: number
  enabled: boolean
  scopes: AuxiliaryScope[]
  checkedRoute?: string
  checkId?: string
  routeNonce?: string
} & ({ source: 'main' } | ({ source?: 'custom' } & Destination))

type Route = Readonly<Destination & { purpose: AuxiliaryPurpose; revision: number; route: string }>
type CallTarget = Route | (Destination & { purpose: 'other'; route: string })
type CallBinding = { target: CallTarget; nonce: string | undefined }
export type AuxiliaryTarget = Route & { readonly scope: AuxiliaryScope }

export interface AuxiliaryAccess {
  purpose: AuxiliaryPurpose
  scope: AuxiliaryScope
  expectedRevision?: number
  /** Carry the checked destination across queues and retries, even when the settings revision stays the same. */
  expectedRoute?: string
  allowForward: boolean
  /** Recheck the source or Session grant using this transaction, including the exact destination. */
  canForward: (tx: AsyncTx, target: AuxiliaryTarget, phase?: 'response') => boolean | Promise<boolean>
}

export type PinnedAuxiliaryAccess = AuxiliaryAccess & { expectedRevision: number; expectedRoute: string }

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

function missingMain() {
  return new CoreError('AUXILIARY_MAIN_MISSING', 'Choose a Main model or select a custom auxiliary model.')
}

function unchecked() {
  return new CoreError('AUXILIARY_UNCHECKED', 'Check this model with a sample before sending data.')
}

function purposeOf(value: unknown): AuxiliaryPurpose {
  if (value === 'classification' || value === 'summary') return value
  if (value === 'embedding') throw new CoreError('AUXILIARY_UNSUPPORTED', 'This DSH has no embedding API. Basic search remains available.')
  throw invalid('Choose an auxiliary model purpose.')
}

function savedConfig(purpose: AuxiliaryPurpose, revision: number, payload: Record<string, unknown>): Configuration {
  const { source = 'custom', provider, model, enabled, scopes: selected } = payload
  const allowed: readonly string[] = scopes[purpose]
  if (typeof enabled !== 'boolean' || !Array.isArray(selected) || selected.length > allowed.length
    || new Set(selected).size !== selected.length || selected.some(scope => !allowed.includes(scope)) || enabled && !selected.length) {
    throw invalid('Choose the data this model may receive.')
  }
  const config = { purpose, revision, enabled, scopes: [...selected] }
  if (source === 'main') {
    if ('provider' in payload || 'model' in payload) throw invalid('Main supplies its own provider and model.')
    return { ...config, source }
  }
  if (source !== 'custom') throw invalid('Choose Main or a custom auxiliary model.')
  identifier(provider, 'Provider ID')
  identifier(model, 'Model ID')
  return { ...config, source, provider, model }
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
  // An enclosing caller of authorizeIn may roll back its transaction after a denial.
  private readonly invalidated = new Map<AuxiliaryPurpose, string>()
  private readonly appearanceRequests = new Map<string, AbortController>()

  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly context: Context,
    private readonly budgets?: UsageBudgets,
    private readonly resolveMain?: (tx: AsyncTx) => Promise<Destination | undefined>) {}

  private get llm(): Context['llm'] | undefined { return this.context.get('llm') }

  private async main(tx: AsyncTx): Promise<Destination | null> {
    const main = await this.resolveMain?.(tx)
    if (!main || typeof main.provider !== 'string' || typeof main.model !== 'string'
      || !main.provider.trim() || !main.model.trim() || main.provider === 'unconfigured') return null
    identifier(main.provider, 'Main provider ID')
    identifier(main.model, 'Main model ID')
    return { provider: main.provider, model: main.model }
  }

  // Keep the legacy digest for existing approvals. A fresh nonce distinguishes every subsequent check, even on the same gateway.
  private route({ provider, model }: Destination, nonce?: string) {
    const entry = this.llm?.listConfigurableProviders?.().find(item => item.provider === provider)
    const settings = this.context.get('settings') as { describe(options: { redactSecrets: true }): { ns: string; value?: unknown }[] } | undefined
    let profile: unknown = entry && settings?.describe({ redactSecrets: true }).find(section => section.ns === entry.settingsNs)?.value
    for (const key of entry?.settingsPath ?? []) {
      profile = profile && typeof profile === 'object' ? (profile as Record<string, unknown>)[key] : undefined
    }
    const parts: unknown[] = [provider, model, entry?.defaultBaseURL, profile]
    if (nonce) parts.push(entry?.settingsNs, entry?.settingsPath, nonce)
    if (entry?.baseURLEnv?.length) parts.push(entry.baseURLEnv.map(name => [name, process.env[name] ?? null]))
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  }

  private async destination(tx: AsyncTx, config: Configuration, main?: Destination | null) {
    const target = config.source === 'main' ? (main === undefined ? await this.main(tx) : main)
      : { provider: config.provider, model: config.model }
    const approval = config.checkedRoute ?? config.checkId
    if (config.purpose !== 'embedding' && approval && (this.invalidated.get(config.purpose) === approval
      || !target || approval !== this.route(target, config.routeNonce))) {
      await this.invalidate(tx, config, approval)
    }
    return target
  }

  private async invalidate(tx: AsyncTx, config: Configuration, approval: string) {
    this.invalidated.set(config.purpose, approval)
    delete config.checkedRoute
    delete config.checkId
    delete config.routeNonce
    await tx.replace(auxiliaryRecordKind, config.purpose, config)
  }

  private async view(tx: AsyncTx, config: Configuration, main?: Destination | null) {
    const target = await this.destination(tx, config, main)
    const { purpose, revision, source = 'custom' } = config
    const enabled = purpose !== 'embedding' && config.enabled
    const missing = enabled && !target
    const supported = missing || purpose !== 'embedding' && typeof this.llm?.prepareCall === 'function'
    const checked = enabled && supported && !!config.checkedRoute
    const status = !supported ? 'unavailable' : !enabled ? 'off' : missing ? 'missing-main' : checked ? 'ready' : 'unchecked'
    return { purpose, revision, source, provider: target?.provider ?? '', model: target?.model ?? '', enabled, supported, checked, status,
      scopes: [...config.scopes], availableScopes: [...scopes[purpose]] }
  }

  private async list() {
    const llm = this.llm
    const providers = llm ? await Promise.all(llm.listProviders().map(async ({ id, name }) => {
      const models = await llm.listModels(id).catch(() => [])
      return { id, name, models: models.map(model => ({ id: model.id, name: model.name })) }
    })) : []
    return this.storage.transaction(this.instanceId, async tx => {
      const main = await this.main(tx)
      const items = []
      for (const purpose of ['classification', 'summary', 'embedding'] as const) {
        const config = await tx.get<Configuration>(auxiliaryRecordKind, purpose)
        if (!config && purpose === 'embedding') continue
        items.push(await this.view(tx, config ?? { purpose, revision: 0, enabled: false, source: 'main', scopes: [] }, main))
      }
      return { items, providers, main }
    })
  }

  private validateFields(endpoint: keyof typeof auxiliaryFields, payload: Record<string, unknown>) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This model belongs to another Instance.')
    const fields: readonly string[] = auxiliaryFields[endpoint]
    if (Object.keys(payload).some(field => !fields.includes(field))) throw invalid('Unexpected auxiliary model field.')
  }

  private validate(endpoint: keyof typeof auxiliaryFields, payload: Record<string, unknown>) {
    this.validateFields(endpoint, payload)
    if (endpoint === 'auxiliary-models') return
    const { expectedRevision } = payload
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw invalid('Provide the current revision.')
    }
    return { purpose: purposeOf(payload.purpose), expectedRevision }
  }

  async dispatch(endpoint: string, payload: Record<string, unknown>) {
    if (endpoint === 'auxiliary-model-save') return this.configure(payload)
    if (endpoint === 'appearance-propose') return this.proposeAppearance(payload)
    if (endpoint === 'appearance-proposal-cancel') return this.cancelAppearance(payload)
    if (endpoint !== 'auxiliary-model-check' && endpoint !== 'auxiliary-models') throw invalid('Unknown auxiliary model operation.')
    const check = this.validate(endpoint, payload)
    return check ? this.check(check.purpose, check.expectedRevision) : this.list()
  }

  private cancelAppearance(payload: Record<string, unknown>) {
    this.validateFields('appearance-proposal-cancel', payload)
    identifier(payload.requestId, 'requestId')
    const controller = this.appearanceRequests.get(payload.requestId)
    controller?.abort()
    return { cancelled: Boolean(controller) }
  }

  private async proposeAppearance(payload: Record<string, unknown>) {
    this.validateFields('appearance-propose', payload)
    const { requestId, provider, model, instruction, current } = payload
    identifier(requestId, 'requestId')
    identifier(provider, 'Main provider')
    identifier(model, 'Main model')
    const prompt = appearancePrompt(instruction, current)
    if (!prompt) return { suggestions: [], issues: ['sensitive'] }
    if (this.appearanceRequests.has(requestId)) throw new CoreError('REQUEST_IN_PROGRESS', 'This proposal is already running.')
    const controller = new AbortController()
    this.appearanceRequests.set(requestId, controller)
    const duration = 30_000
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(duration)])
    try {
      const target = { provider, model, purpose: 'other' as const, route: this.route({ provider, model }) }
      const binding = { target, nonce: undefined }
      const verifySelected = async () => {
        const latest = await this.storage.transaction(this.instanceId, tx => this.main(tx))
        checkSignal(signal)
        if (!latest || latest.provider !== provider || latest.model !== model || this.route(latest) !== target.route) {
          throw appearanceConflict()
        }
      }
      await verifySelected()
      const prepared = await this.prepare(binding, 256, signal)
      checkSignal(signal)
      const answer = await this.generate(binding, prepared, prompt.text, signal, { lane: 'foreground' }, duration, verifySelected)
      await verifySelected()
      return readAppearanceSuggestions(answer.text, prompt.available)
    } finally {
      this.appearanceRequests.delete(requestId)
    }
  }

  async configure(payload: Record<string, unknown>) {
    const { purpose, expectedRevision } = this.validate('auxiliary-model-save', payload)!
    const { commandId } = payload
    identifier(commandId, 'commandId')
    const next = savedConfig(purpose, expectedRevision + 1, payload)
    const key = `command:${commandId}`
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<Configuration>(auxiliaryRecordKind, key)
      if (prior && canonicalJson({ ...prior, source: prior.source ?? 'custom' }) !== canonicalJson(next)) {
        throw new CoreError('IDENTITY_CONFLICT', 'This command already saved different auxiliary model settings.')
      }
      const current = await tx.get<Configuration>(auxiliaryRecordKind, purpose)
      if (prior && current) return this.view(tx, current)
      if ((current?.revision ?? 0) !== expectedRevision) throw conflict()
      if (current) await tx.replace(auxiliaryRecordKind, purpose, next)
      else await tx.insert(auxiliaryRecordKind, purpose, next)
      await tx.insert(auxiliaryRecordKind, key, next)
      return this.view(tx, next)
    })
  }

  // Return route denials from the transaction so an observed change stays revoked after the caller sees the error.
  private async transaction<T>(operation: (tx: AsyncTx) => Promise<T | CoreError>): Promise<T> {
    const result = await this.storage.transaction(this.instanceId, operation)
    if (result instanceof CoreError) throw result
    return result
  }

  private async active(tx: AsyncTx, purpose: AuxiliaryPurpose, expectedRevision?: number) {
    const config = await tx.get<Configuration>(auxiliaryRecordKind, purpose)
    if (expectedRevision !== undefined && expectedRevision !== (config?.revision ?? 0)) throw conflict()
    if (!config?.enabled) throw new CoreError('AUXILIARY_DISABLED', 'This auxiliary model is off. Enable it in settings first.')
    const destination = await this.destination(tx, config)
    if (!destination) return missingMain()
    if (!this.llm?.prepareCall) throw new CoreError('AUXILIARY_UNSUPPORTED', 'This DSH cannot prepare auxiliary model calls.')
    return { config, destination }
  }

  private async verify(tx: AsyncTx, target: Route, field: 'checkId' | 'checkedRoute') {
    const active = await this.active(tx, target.purpose, target.revision)
    if (active instanceof CoreError) return active
    const { config, destination } = active
    if (!config[field]) return unchecked()
    if (config[field] !== target.route || destination.provider !== target.provider || destination.model !== target.model) return conflict()
    return config
  }

  async authorize(access: AuxiliaryAccess): Promise<AuxiliaryTarget> {
    const binding = await this.transaction(tx => this.authorized(tx, access))
    return binding.target
  }

  async authorizeIn(tx: AsyncTx, access: AuxiliaryAccess): Promise<AuxiliaryTarget> {
    const binding = await this.authorized(tx, access)
    if (binding instanceof CoreError) {
      if (binding.code === 'AUXILIARY_UNCHECKED' || binding.code === 'AUXILIARY_MAIN_MISSING') this.persistInvalidation(access.purpose)
      throw binding
    }
    return binding.target
  }

  private persistInvalidation(purpose: AuxiliaryPurpose) {
    const approval = this.invalidated.get(purpose)
    if (!approval) return
    void this.storage.transaction(this.instanceId, async tx => {
      const current = await tx.get<Configuration>(auxiliaryRecordKind, purpose)
      if (current?.checkedRoute !== approval && current?.checkId !== approval) return
      await this.invalidate(tx, current, approval)
    }).catch(() => {})
  }

  private async authorized(tx: AsyncTx, access: AuxiliaryAccess) {
    if (tx.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This model belongs to another Instance.')
    const { scope, expectedRevision, expectedRoute, canForward } = access
    const purpose = purposeOf(access.purpose)
    if (access.allowForward !== true) throw new CoreError('AUXILIARY_FORWARDING_DENIED', 'This data may not be forwarded to an auxiliary model.')
    const active = await this.active(tx, purpose, expectedRevision)
    if (active instanceof CoreError) return active
    const { config, destination } = active
    if (!config.scopes.includes(scope)) return new CoreError('AUXILIARY_SCOPE_DENIED', 'This data is outside the allowed model scope.')
    if (!config.checkedRoute) return unchecked()
    if (expectedRoute !== undefined && expectedRoute !== config.checkedRoute) return unchecked()
    const target = Object.freeze({ purpose, ...destination, revision: config.revision, route: config.checkedRoute, scope })
    if (typeof canForward !== 'function' || await canForward(tx, target) !== true) {
      throw new CoreError('AUXILIARY_REVOKED', 'Permission to send this data has expired or been revoked.')
    }
    const current = await this.verify(tx, target, 'checkedRoute')
    if (current instanceof CoreError) return current
    return { target, nonce: current.routeNonce }
  }

  private async rejectChangedRoute(target: CallTarget): Promise<never> {
    if (target.purpose === 'other') throw appearanceConflict()
    await this.storage.transaction(this.instanceId, async tx => {
      const current = await tx.get<Configuration>(auxiliaryRecordKind, target.purpose)
      if (current && (current.checkedRoute ?? current.checkId) === target.route) await this.invalidate(tx, current, target.route)
    })
    throw unchecked()
  }

  private async prepare({ target, nonce }: CallBinding, maxTokens: number, signal: AbortSignal) {
    const { provider, model } = target
    checkSignal(signal)
    if (this.route(target, nonce) !== target.route) return this.rejectChangedRoute(target)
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
    // Revoke a previous success before any fallible preparation. Only the latest check can restore it.
    const binding = await this.transaction(async tx => {
      const active = await this.active(tx, purpose, revision)
      if (active instanceof CoreError) return active
      const { config, destination } = active
      const nonce = randomUUID()
      const route = this.route(destination, nonce)
      delete config.checkedRoute
      config.routeNonce = nonce
      config.checkId = route
      await tx.replace(auxiliaryRecordKind, purpose, config)
      return { target: { purpose, revision, ...destination, route }, nonce }
    })
    const pending = (tx: AsyncTx) => this.verify(tx, binding.target, 'checkId')
    const signal = AbortSignal.timeout(15_000)
    const prepared = await this.prepare(binding, 128, signal)
    await this.transaction(pending)
    const sample = purpose === 'classification' ? samples.classification : samples.summary
    const { text } = await this.generate(binding, prepared, sample, signal, { lane: 'foreground' }, 15_000,
      () => this.transaction(pending))
    return this.transaction(async tx => {
      const config = await pending(tx)
      if (config instanceof CoreError) return config
      checkSignal(signal)
      if (!matchesSample(purpose, text)) throw incompatible()
      config.checkedRoute = binding.target.route
      delete config.checkId
      await tx.replace(auxiliaryRecordKind, purpose, config)
      const view = await this.view(tx, config)
      return view.checked ? view : unchecked()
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
    const binding = await this.transaction(tx => this.authorized(tx, input))
    const { target } = binding
    const pinned: PinnedAuxiliaryAccess = { ...input, expectedRevision: target.revision, expectedRoute: target.route }
    const prepared = await this.prepare(binding, input.maxTokens, deadline)
    await this.transaction(tx => this.verify(tx, target, 'checkedRoute'))
    const result = await this.generate(binding, prepared, input.text, deadline, input, durationMs, async () => {
      // A route change during preparation or reservation must not be recorded as a delivery.
      await this.authorize(pinned)
      if (input.onDelivered) {
        await input.onDelivered()
        await this.authorize(pinned)
      }
    })
    await this.authorize({ ...pinned, canForward: (tx, destination) => pinned.canForward(tx, destination, 'response') })
    checkSignal(deadline)
    return { ...target, ...result }
  }

  private async generate({ target, nonce }: CallBinding, prepared: PreparedLlmCall, text: string, signal: AbortSignal, work: Attribution,
    durationMs: number, beforeDispatch: () => Promise<unknown>) {
    using slot = await providerGate(this.context).admit({ provider: target.provider, signal })
    checkSignal(signal)
    const callId = randomUUID()
    const at = Date.now()
    const { purpose, provider, model } = target
    const reservation = await this.budgets?.reserve({ ...work, requestId: callId, role: 'auxiliary', purpose, provider, model,
      inputTokens: estimateContextTokens(text), outputTokens: prepared.config.maxTokens ?? 4096, durationMs })
    try {
      checkSignal(signal)
      await beforeDispatch()
      checkSignal(signal)
      if (prepared.config.provider !== provider || prepared.config.model !== model) throw incompatible()
      // The settings service can change independently while the last authorization transaction commits.
      if (this.route(target, nonce) !== target.route) await this.rejectChangedRoute(target)
    } catch (error) {
      await this.budgets?.cancel(reservation)
      throw error
    }
    let output = ''
    let usage = usageOf()
    let complete = false
    let failure: unknown
    try {
      const response = slot!.stream(() => prepared.stream({ ...prepared.config, provider, model, signal,
        messages: [{ role: 'user', content: [{ type: 'text', text }] }] }))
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
