import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { commandTransaction } from './commands.js'
import { estimateContextTokens } from './context-window.js'
import { CoreError, identifier } from './model.js'
import { digest } from './operation-approval.js'
import type { NativeSessionRequest } from './native-sessions.js'
import { createProductProviders } from './product-providers.js'
import { contextEndpoint, type RoleContextAccess } from './role-context.js'
import type { AsyncTx, Storage } from './storage.js'
import type { UsageBudgets } from './usage-budgets.js'

const purposes = ['fast', 'general', 'coding', 'reasoning', 'vision', 'long-context'] as const
const switchable = ['rate-limit', 'unavailable', 'interrupted'] as const
type Purpose = typeof purposes[number]
type Failure = typeof switchable[number] | 'configuration' | 'capability' | 'other'
interface Target {
  id: string
  provider: string
  model: string
  billingChannel: string
  destination: string
  protocol: string
  purposes: Purpose[]
  priority: number
  tools: boolean
  standby?: boolean
}
export interface WorkerModelPool {
  mode: 'pool'
  purpose: Purpose
  currency?: string
  maxCost?: number
  minWindow?: number
  locked?: string
  candidates: Target[]
  fallback?: { order: string[]; on: typeof switchable[number][]; maxAttempts: number }
}

function invalid(): never {
  throw new CoreError('INVALID_INPUT', 'Choose distinct Worker model destinations and valid selection limits.')
}
function fields(value: unknown, allowed: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) invalid()
}
function subset<T>(values: T[], allowed: readonly T[]) {
  return Array.isArray(values) && values.length > 0 && values.length <= allowed.length && new Set(values).size === values.length
    && values.every(item => allowed.includes(item))
}

function channel(provider: string) {
  if (provider === 'deepseek-account') return 'deepseek-account'
  if (provider === 'deepseek-official') return 'deepseek-official-api'
  return 'provider:' + provider
}

export function validateWorkerModelPool(value: WorkerModelPool): WorkerModelPool {
  fields(value, ['mode', 'purpose', 'currency', 'maxCost', 'minWindow', 'locked', 'candidates', 'fallback'])
  const { candidates, purpose, currency, minWindow, maxCost, locked, fallback } = value
  if (!purposes.includes(purpose) || !Array.isArray(candidates) || !candidates.length || candidates.length > 12
    || currency !== undefined && (typeof currency !== 'string' || !/^[A-Z]{3}$/u.test(currency))
    || maxCost !== undefined && (!currency || !Number.isFinite(maxCost) || maxCost < 0)
    || minWindow !== undefined && (!Number.isSafeInteger(minWindow) || minWindow < 1)
    || purpose === 'long-context' && !minWindow) invalid()
  for (const candidate of candidates) {
    fields(candidate, ['id', 'provider', 'model', 'billingChannel', 'destination', 'protocol', 'purposes', 'priority', 'tools', 'standby'])
    for (const key of ['id', 'provider', 'model', 'protocol'] as const) identifier(candidate[key], key)
    if (candidate.billingChannel !== channel(candidate.provider) || typeof candidate.destination !== 'string'
      || !/^[a-f0-9]{64}$/u.test(candidate.destination) || !subset(candidate.purposes, purposes)
      || !Number.isSafeInteger(candidate.priority) || candidate.priority < 0 || typeof candidate.tools !== 'boolean'
      || candidate.standby !== undefined && typeof candidate.standby !== 'boolean') invalid()
  }
  const ids = candidates.map(item => item.id)
  const routes = candidates.map(item => JSON.stringify([item.provider, item.model]))
  if (new Set(ids).size !== ids.length || new Set(routes).size !== routes.length || locked !== undefined && !ids.includes(locked)) invalid()
  if (fallback !== undefined) {
    fields(fallback, ['order', 'on', 'maxAttempts'])
    if (!subset(fallback.order, ids) || !subset(fallback.on, switchable) || !Number.isSafeInteger(fallback.maxAttempts)
      || fallback.maxAttempts < 1 || fallback.maxAttempts > 20) invalid()
  }
  return structuredClone(value)
}

export async function workerModelCatalog(context: Context, providers?: ReadonlySet<string>) {
  const llm = context.get('llm')
  if (!llm) throw new CoreError('UNAVAILABLE', 'The public model service is unavailable on this Host.')
  const ids = providers ?? new Set(llm.listProviders().map(row => row.id))
  const before = new Map([...ids].map(id => [id, contextEndpoint(context, id)]))
  const catalog = await createProductProviders(context).providerCatalog(ids)
  return catalog.flatMap(row => {
    const destination = before.get(row.id)
    if (!destination || destination !== contextEndpoint(context, row.id) || row.errorCode
      || 'key' in row && row.key?.configured === false && !row.key.optional) return []
    return row.models.map(({ model }) => ({ provider: row.id, model, destination,
      protocol: 'api' in row && row.api || 'native', billingChannel: channel(row.id) }))
  })
}

export interface PoolRequest {
  pool: WorkerModelPool
  profileId: string
  profileRevision: number
  storage: Storage
  instanceId: string
  assignmentId: string
  recoveryFromAssignmentId?: string
  operation: string
  current(tx: AsyncTx): Promise<void>
}
interface Choice {
  id: string
  estimate?: number
  excluded?: string
}
interface Attempt {
  id: string
  target: string
  provider: string
  model: string
  billingChannel: string
  protocol: string
  at: number
  result: 'pending' | 'completed' | Failure
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number }
  expectedCost?: number
  selection?: 'locked' | 'ranked' | 'standby'
}
export interface RoutingRecord {
  profileId: string
  profileRevision: number
  poolRevision?: string
  purpose: Purpose
  locked?: string
  currency?: string
  choices: Choice[]
  attempts: Attempt[]
  remaining: number
}
const kind = 'worker-model-routing'
const latest = (id: string) => 'latest:' + id
export async function workerModelRoutingIn(tx: AsyncTx, assignmentId: string) {
  const key = await tx.get<string>(kind, latest(assignmentId))
  return key ? tx.get<RoutingRecord>(kind, key) : undefined
}

function failureOf(error: unknown, partial: boolean): Failure {
  const reason = error as { code?: string; status?: number; failure?: { code?: string; status?: number } } | undefined
  const { code, status } = reason?.failure ?? reason ?? {}
  if (code === 'AUTH' || code === 'MISSING_CREDENTIAL' || code === 'INVALID_CREDENTIAL' || status === 401 || status === 403) return 'configuration'
  if (code === 'MODEL_UNSUPPORTED' || code === 'UNKNOWN_MODEL' || status === 400) return 'capability'
  if (partial || code === 'STREAM_CLOSED') return 'interrupted'
  if (code === 'RATE_LIMIT' || code === 'HTTP_429' || status === 429) return 'rate-limit'
  if (code === 'SERVER' || code === 'TRANSPORT' || /^HTTP_5[0-9]{2}$/u.test(code ?? '') || status && status >= 500 && status < 600) return 'unavailable'
  return 'other'
}

function unavailable(message: string) {
  return new CoreError('WORKER_MODEL_UNAVAILABLE', message + ' Review the Worker model pool and its permissions.')
}

// Bind each retry budget to the original delivery, including after a Host restart.
export class WorkerModelRouting {
  private key: string
  private readonly state: RoutingRecord
  private target?: Target
  private selection: NonNullable<Attempt['selection']> = 'ranked'
  private readonly inputTokens: number
  private readonly images: boolean

  constructor(private readonly context: Context, private readonly request: NativeSessionRequest, private readonly settings: PoolRequest,
    private readonly access: RoleContextAccess, private readonly budgets: UsageBudgets | undefined,
    private readonly queuedEndpoint: string, private readonly history: Parameters<RoleContextAccess['bind']>[1]) {
    const { assignmentId, operation, pool, profileId, profileRevision } = settings
    this.key = createHash('sha256').update(JSON.stringify([assignmentId, operation])).digest('hex')
    this.state = { profileId, profileRevision, poolRevision: digest(pool), purpose: pool.purpose, choices: [], attempts: [], remaining: pool.fallback?.maxAttempts ?? 20,
      ...(pool.locked ? { locked: pool.locked } : {}), ...(pool.currency ? { currency: pool.currency } : {}) }
    this.images = pool.purpose === 'vision' || !!request.content?.some(item => item.type === 'image')
      || history.some(event => event.type === 'user/message' && event.data.content.some(item => item.type === 'image')
        || event.type === 'tool/result' && event.data.message.content.some(item => item.type === 'image'))
    this.inputTokens = estimateContextTokens(JSON.stringify([request.text, request.content, request.tools, request.profile?.instructions]))
  }

  private async save(beforeDispatch = false) {
    const { storage, instanceId, assignmentId } = this.settings
    await storage.transaction(instanceId, async tx => {
      if (beforeDispatch) await this.settings.current(tx)
      const previous = await tx.get<RoutingRecord>(kind, this.key)
      if (previous && previous.attempts.some((item, index) => item.id !== this.state.attempts[index]?.id
        || item.result !== 'pending' && item.result !== this.state.attempts[index]?.result)) {
        throw unavailable('The Worker model attempt changed in another process.')
      }
      if (previous) await tx.replace(kind, this.key, this.state)
      else await tx.insert(kind, this.key, this.state)
      if (!await tx.replace(kind, latest(assignmentId), this.key)) await tx.insert(kind, latest(assignmentId), this.key)
    })
  }

  private async inspect(candidate: Target, catalog: Awaited<ReturnType<typeof workerModelCatalog>>,
    request?: { inputTokens: number; outputTokens: number; durationMs: number }): Promise<Choice> {
    const { id, model, provider, protocol, destination } = candidate
    const { pool } = this.settings
    const decline = (excluded: string) => ({ id, excluded })
    if (!candidate.purposes.includes(pool.purpose)) return decline('purpose')
    if (!candidate.tools && this.request.tools.length) return decline('tools')
    const live = catalog.find(item => item.provider === provider && item.model === model)
    if (!live || live.billingChannel !== candidate.billingChannel) return decline('unavailable')
    if (live.destination !== destination || live.protocol !== protocol) return decline('destination-changed')
    const info = await this.context.get('llm')?.resolveModelInfo(provider, model, this.request.signal).catch(() => undefined)
    if (!info || info.provider !== provider || info.id !== model) return decline('catalog')
    if (info.inputModalities && !info.inputModalities.includes('text') || this.images && !info.inputModalities?.includes('image')) return decline('modality')
    const outputTokens = request?.outputTokens ?? (info.defaultMaxTokens || 4096)
    const inputTokens = request?.inputTokens ?? this.inputTokens
    if ((info.context?.contextWindow ?? 0) < Math.max(pool.minWindow ?? 0, inputTokens + outputTokens)) return decline('window')
    try {
      await this.access.bind(this.request, this.history, provider, destination, this.queuedEndpoint).verify()
    } catch (error) {
      if (error instanceof CoreError && error.code === 'CONTEXT_TRANSFER_DENIED') return decline('transfer-denied')
      throw error
    }
    const quote = await this.budgets?.preview({ lane: 'foreground', purpose: 'execution', ...this.request.usageScope,
      requestId: this.key, role: 'worker', provider, model, inputTokens, outputTokens,
      durationMs: request?.durationMs ?? this.request.timeoutMs ?? 60_000 })
    if (quote?.pressure?.state === 'waiting') return decline(quote.pressure.reason)
    const estimate = quote?.cost && quote.cost.currency === pool.currency ? quote.cost.amount : undefined
    if (pool.maxCost !== undefined && (estimate === undefined || estimate > pool.maxCost)) return decline('cost')
    return { id, ...(estimate !== undefined ? { estimate } : {}) }
  }

  async select() {
    const { pool, storage, instanceId } = this.settings
    const saved = await storage.transaction(instanceId, async tx => {
      await this.settings.current(tx)
      const current = await tx.get<RoutingRecord>(kind, this.key)
      if (current) return { key: this.key, record: current }
      const previous = this.settings.recoveryFromAssignmentId
      if (!previous) return
      // A Host takeover continues the interrupted request with the same attempt ledger.
      const key = await tx.get<string>(kind, latest(previous))
      if (!key) return
      const record = await tx.get<RoutingRecord>(kind, key)
      if (!record || record.profileId !== this.settings.profileId || record.profileRevision !== this.settings.profileRevision
        || record.purpose !== pool.purpose || record.locked !== pool.locked) {
        throw unavailable('The previous Host used a different or unavailable Worker model pool.')
      }
      if (record.attempts.at(-1)?.result === 'completed') return
      if (!await tx.replace(kind, latest(this.settings.assignmentId), key)) await tx.insert(kind, latest(this.settings.assignmentId), key)
      return { key, record }
    })
    if (saved) {
      if (saved.record.profileId !== this.settings.profileId || saved.record.profileRevision !== this.settings.profileRevision
        || saved.record.poolRevision && saved.record.poolRevision !== this.state.poolRevision) {
        throw unavailable('The approved model pool changed before a retry.')
      }
      this.key = saved.key
      Object.assign(this.state, saved.record)
    }
    const last = this.state.attempts.at(-1)
    if (last?.result === 'pending') throw unavailable('Reconcile the previous model attempt before continuing.')
    if (!this.state.remaining) throw unavailable('The attempt limit was reached.')
    const fallback = last && last.result !== 'completed' ? pool.fallback : undefined
    if (last && last.result !== 'completed' && (pool.locked || !fallback?.on.some(item => item === last.result))) {
      throw unavailable('The last failure does not permit switching models.')
    }
    const tried = new Set(this.state.attempts.map(item => item.target))
    const eligible = pool.candidates.filter(item => {
      if (pool.locked) return item.id === pool.locked
      if (fallback) return fallback.order.includes(item.id) && !tried.has(item.id)
      return !item.standby
    })
    const catalog = await workerModelCatalog(this.context, new Set(eligible.map(item => item.provider)))
    const ranked = []
    const choices: Choice[] = []
    for (const target of eligible) {
      const choice = await this.inspect(target, catalog)
      choices.push(choice)
      if (!choice.excluded) ranked.push({ target, cost: choice.estimate ?? Infinity })
    }
    ranked.sort((a, b) => fallback ? fallback.order.indexOf(a.target.id) - fallback.order.indexOf(b.target.id)
      : a.target.priority - b.target.priority || a.cost - b.cost)
    this.state.choices = choices
    await this.save()
    const selected = ranked[0]?.target
    if (!selected) throw unavailable((pool.locked ? 'Locked target unavailable. ' : 'No eligible target. ')
      + choices.map(item => item.id + ' (' + item.excluded + ')').join(', '))
    this.target = selected
    this.selection = pool.locked ? 'locked' : fallback ? 'standby' : 'ranked'
    return { provider: selected.provider, model: selected.model }
  }

  async start(request: { inputTokens: number; outputTokens: number; durationMs: number; messageId: string; afterSeq: number }) {
    const target = this.target!
    if (!this.state.remaining) throw unavailable('The attempt limit was reached.')
    const previous = this.state.attempts.at(-1)
    if (previous && previous.result !== 'completed' && !this.settings.pool.fallback?.on.some(failure => failure === previous.result)) {
      throw unavailable('The last failure does not permit another provider request.')
    }
    const check = await this.inspect(target, await workerModelCatalog(this.context, new Set([target.provider])), request)
    if (check.excluded) throw unavailable('Target refused: ' + check.excluded + '.')
    const requestId = randomUUID()
    const reservation = await this.budgets?.reserve({ lane: 'foreground', purpose: 'execution', ...this.request.usageScope,
      role: 'worker', sessionId: this.request.sessionId, ...request, requestId, provider: target.provider, model: target.model })
    try {
      this.request.signal?.throwIfAborted()
      if (contextEndpoint(this.context, target.provider) !== target.destination) throw unavailable('The destination changed.')
      this.state.attempts.push({ id: requestId, target: target.id, model: target.model, provider: target.provider,
        billingChannel: target.billingChannel, protocol: target.protocol, at: Date.now(), result: 'pending',
        selection: this.selection,
        ...(check.estimate !== undefined ? { expectedCost: check.estimate } : {}) })
      this.state.remaining--
      await this.save(true)
      return reservation
    } catch (error) {
      await this.budgets?.cancel(reservation)
      throw error
    }
  }

  async cancelBeforeDispatch(reservation: string | undefined) {
    const attempt = this.state.attempts.at(-1)
    if (attempt?.result !== 'pending' || reservation !== undefined && reservation !== attempt.id) {
      throw unavailable('The reserved model attempt changed before cancellation.')
    }
    const release = async (tx: AsyncTx) => {
      const record = await tx.get<RoutingRecord>(kind, this.key)
      const last = record?.attempts.at(-1)
      if (!record || last?.id !== attempt.id || last.result !== 'pending') return
      record.attempts.pop()
      record.remaining++
      await tx.replace(kind, this.key, record)
    }
    // Only a confirmed unsent request may restore both the retry slot and its budget.
    if (reservation !== undefined && this.budgets) await this.budgets.cancel(reservation, release)
    else await commandTransaction(this.settings.storage, this.settings.instanceId, release)
    this.state.attempts.pop()
    this.state.remaining++
  }

  async *observe(stream: AsyncIterable<StreamChunk>) {
    const attempt = this.state.attempts.at(-1)!
    let partial = false
    try {
      for await (const chunk of stream) {
        if (chunk.type === 'finish') {
          attempt.result = chunk.reason.kind === 'error' ? failureOf(chunk.reason.failure, partial)
            : chunk.reason.kind === 'aborted' ? 'other' : 'completed'
          await this.save()
        } else if (chunk.type === 'usage') {
          const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = chunk.usage
          const totalTokens = chunk.usage.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
          if ([inputTokens, outputTokens, totalTokens].every(count => Number.isSafeInteger(count) && count >= 0)) {
            attempt.usage = { inputTokens, outputTokens, totalTokens }
          }
        } else partial = true
        yield chunk
      }
      if (attempt.result === 'pending') {
        attempt.result = 'interrupted'
        await this.save()
      }
    } catch (error) {
      if (attempt.result === 'pending') {
        attempt.result = failureOf(error, partial)
        await this.save()
      }
      throw error
    }
  }

  get failed() {
    return this.state.attempts.at(-1)?.result !== 'completed' && this.state.attempts.length > 0
  }
}
