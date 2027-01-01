import { createHash, randomUUID } from 'node:crypto'
import { BackgroundBudget, type BackgroundPressure, type BackgroundTask } from './background-budget.js'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier, type Work } from './model.js'
import type { NativeSessions, SessionTokenUsage } from './native-sessions.js'
import { priceCall, productUsagePurposes, productUsageRate, type ProductAuxiliaryUsage, type ProductUsageCall,
  type ProductUsageLane, type ProductUsagePrice, type ProductUsagePurpose, type ProductUsageRole } from './product-usage.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief, MainWorkItem } from './work-delegation.js'
import type { Assignment } from './execution.js'
import type { SubagentRecord } from './subagents.js'

export const usageBudgetFields = {
  'usage-budget-list': ['instanceId'],
  'usage-budget-save': ['instanceId', 'commandId', 'id', 'expectedRevision', 'level', 'targetId', 'period', 'currency', 'limits', 'foregroundReserve'],
  'usage-budget-delete': ['instanceId', 'commandId', 'id', 'expectedRevision'],
} as const

export const usageBudgetRecordKind = 'usage-budget'
const kind = usageBudgetRecordKind
const levels = ['global', 'workspace', 'project', 'work', 'goal', 'foreground', 'background', 'purpose'] as const
const periods = ['day', 'month', 'lifetime'] as const
const metrics = ['amount', 'tokens', 'durationMs', 'calls', 'concurrency'] as const
const backgroundLowWatermark = 0.2
type Metric = typeof metrics[number]
type Counts = Record<Metric, number>
export type UsageBudgetLimits = Partial<Counts>

export interface UsageBudgetScope {
  lane: ProductUsageLane
  purpose: ProductUsagePurpose
  role?: ProductUsageRole
  workspaceId?: string
  projectId?: string
  workBriefId?: string
  workItemId?: string
  ticketId?: string
  goalId?: string
  sessionId?: string
  messageId?: string
}

export interface UsageBudgetRequest extends UsageBudgetScope {
  requestId: string
  /** The original limited Pi child owns this request and its durable per-call receipt. */
  piChildId?: string
  provider: string
  model: string
  /** Last Session event before this attempt, for adapters that do not persist the local request ID. */
  afterSeq?: number
  inputTokens: number
  outputTokens: number
  durationMs: number
}

export interface UsageBudgetRule {
  id: string
  revision: number
  level: typeof levels[number]
  targetId?: string
  period: typeof periods[number]
  currency?: string
  limits: UsageBudgetLimits
  foregroundReserve: UsageBudgetLimits
}

interface Reservation {
  request: UsageBudgetRequest
  fingerprint: string
  at: number
  rate?: ProductUsagePrice
  accounts: string[]
  interrupted?: boolean
  downshift?: { id: string; stage: BackgroundTask['stage']; revision: number }
}

interface Consumption {
  calls: number
  tokens: number
  durationMs: number
  concurrency: number
  amounts: Record<string, number>
  missingPriceCalls: number
  missingUsageCalls: number
}
type Balance = Record<ProductUsageLane, Consumption>
interface Receipt {
  fingerprint: string
  state: 'settled' | 'cancelled'
  at: number
  charge?: Consumption
}
interface CommandReceipt { fingerprint: string; result: UsageBudgetRule | { id: string; deleted: true } }

const invalid = (message: string) => new CoreError('INVALID_INPUT', message)
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const empty = (): Consumption => ({ calls: 0, tokens: 0, durationMs: 0, concurrency: 0, amounts: {}, missingPriceCalls: 0, missingUsageCalls: 0 })
const balance = (): Balance => ({ foreground: empty(), background: empty() })
const natural = (value: number) => Number.isSafeInteger(value) && value >= 0

function validateBudgetPurpose(value: unknown) {
  // Reports still recognize embedding in historical usage and receipts.
  if (value === 'embedding' || !productUsagePurposes.some(purpose => purpose === value)) {
    throw invalid('Select a model usage purpose.')
  }
}

function limitsOf(value: unknown): UsageBudgetLimits {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('Provide budget limits by metric.')
  const result: UsageBudgetLimits = {}
  for (const [key, amount] of Object.entries(value)) {
    const metric = key as Metric
    if (!metrics.includes(metric) || typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0
      || (metric !== 'amount' && !natural(amount))) throw invalid('Use non-negative amounts and whole counts for budget limits.')
    result[metric] = amount
  }
  return result
}

function parseRule(payload: Record<string, unknown>, id: string, revision: number): UsageBudgetRule {
  const level = payload.level as UsageBudgetRule['level']
  const period = payload.period as UsageBudgetRule['period']
  if (!levels.includes(level) || !periods.includes(period)) throw invalid('Select a budget scope and period.')
  const { targetId, currency } = payload
  if (targetId !== undefined) identifier(targetId, 'targetId')
  const lane = level === 'foreground' || level === 'background'
  if ((level === 'global' || lane) !== (targetId === undefined)) throw invalid('Provide a target only for a scoped budget.')
  if (level === 'purpose') validateBudgetPurpose(targetId)
  const limits = limitsOf(payload.limits)
  if (!Object.keys(limits).length) throw invalid('Set at least one budget limit.')
  if (limits.amount !== undefined ? typeof currency !== 'string' || !/^[A-Z]{3}$/u.test(currency) : currency !== undefined) {
    throw invalid('Set a three-letter currency only for a spending limit.')
  }
  const foregroundReserve: UsageBudgetLimits = payload.foregroundReserve === undefined ? {} : limitsOf(payload.foregroundReserve)
  for (const metric of metrics) {
    const hold = foregroundReserve[metric]
    const limit = limits[metric]
    if (hold !== undefined && (lane || limit === undefined || hold > limit)) {
      throw invalid('A foreground reserve must fit within its shared limit.')
    }
  }
  return { id, revision, level, period, limits, foregroundReserve, ...(targetId ? { targetId } : {}),
    ...(typeof currency === 'string' ? { currency } : {}) }
}

async function records<T>(tx: AsyncTx, prefix: string) {
  const result: T[] = []
  let after: string | undefined = prefix
  while (after) {
    const page: { items: { id: string; value: T }[]; cursor?: string } = await tx.scan<T>(kind, { after, limit: 100 })
    for (const row of page.items) {
      if (!row.id.startsWith(prefix)) return result
      result.push(row.value)
    }
    after = page.cursor
  }
  return result
}

function validateRequest(request: UsageBudgetRequest) {
  for (const key of ['requestId', 'provider', 'model'] as const) identifier(request[key], key)
  if (request.piChildId !== undefined) {
    identifier(request.piChildId, 'Pi child')
    if (request.role !== 'subagent' || request.purpose !== 'delegation' || !request.sessionId || !request.ticketId || !request.messageId) {
      throw invalid('A Pi budget attempt must name its original delegated work.')
    }
  }
  for (const key of ['workspaceId', 'projectId', 'workBriefId', 'workItemId', 'ticketId', 'goalId', 'sessionId', 'messageId'] as const) {
    if (request[key] !== undefined) identifier(request[key], key)
  }
  if (request.afterSeq !== undefined && (!Number.isSafeInteger(request.afterSeq) || request.afterSeq < -1)) {
    throw invalid('Provide the last Session event sequence before the model request.')
  }
  validateBudgetPurpose(request.purpose)
  if (!['foreground', 'background'].includes(request.lane)
    || !natural(request.inputTokens) || !natural(request.outputTokens) || !natural(request.inputTokens + request.outputTokens)
    || !request.inputTokens && !request.outputTokens || !natural(request.durationMs) || !request.durationMs) {
    throw invalid('Provide a usage lane, purpose, token estimate and run time limit.')
  }
}

// A child may have only its parent ticket. Use the accepted work snapshot, even if the workspace has since changed.
async function inheritWork(tx: AsyncTx, request: UsageBudgetScope) {
  const inherit = (key: 'workspaceId' | 'projectId' | 'workBriefId' | 'workItemId' | 'goalId', value?: string) => {
    if (!value) return
    if (request[key] && request[key] !== value) throw new CoreError('IDENTITY_CONFLICT', 'The budget scope conflicts with the accepted work.')
    request[key] = value
  }
  if (request.ticketId) {
    const link = await tx.get<{ workBriefId: string; workItemId?: string }>('work-ticket', request.ticketId)
    inherit('workItemId', link?.workItemId)
    inherit('workBriefId', link?.workBriefId)
    const ticket = await tx.get<Work['ticket']>('ticket', request.ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    inherit('workspaceId', trigger?.workspace?.workspaceId)
    inherit('projectId', trigger?.workspace?.projectId)
    if (trigger?.proactive || trigger?.source?.kind === 'schedule' || trigger?.deliveryOrigin?.source.kind === 'schedule') request.lane = 'background'
  }
  if (request.workItemId) inherit('workBriefId', (await tx.get<MainWorkItem>('work-item', request.workItemId))?.workBriefId)
  if (request.workBriefId) {
    const brief = await tx.get<MainWorkBrief>('work-brief', request.workBriefId)
    inherit('workspaceId', brief?.workspace?.workspaceId)
    inherit('projectId', brief?.workspace?.projectId)
    if (brief?.sourceHandoffId) {
      request.lane = 'background'
      const source = await tx.get<{ goal?: { goalId: string } }>('main-source-handoff', brief.sourceHandoffId)
      inherit('goalId', source?.goal?.goalId)
    }
  }
}

function matches(rule: UsageBudgetRule, scope: UsageBudgetScope) {
  switch (rule.level) {
    case 'global': return true
    case 'workspace': return rule.targetId === scope.workspaceId
    case 'project': return rule.targetId === scope.projectId
    case 'work': return [scope.workBriefId, scope.workItemId, scope.ticketId].includes(rule.targetId)
    case 'goal': return rule.targetId === scope.goalId
    case 'purpose': return rule.targetId === scope.purpose
    case 'foreground': case 'background': return rule.level === scope.lane
  }
}

// A revision or a remove/recreate must not reset spending in the same calendar window.
function account(rule: UsageBudgetRule, at: number) {
  const window = rule.period === 'lifetime' ? 'lifetime' : new Date(at).toISOString().slice(0, rule.period === 'day' ? 10 : 7)
  return `balance:${JSON.stringify([rule.level, rule.targetId ?? '', window])}`
}

function resetAt(rule: UsageBudgetRule, at: number) {
  const date = new Date(at)
  if (rule.period === 'day') return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)
  if (rule.period === 'month') return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

function add(target: Consumption, source: Consumption) {
  target.calls += source.calls
  target.tokens += source.tokens
  target.durationMs += source.durationMs
  target.concurrency += source.concurrency
  target.missingPriceCalls += source.missingPriceCalls
  target.missingUsageCalls += source.missingUsageCalls
  for (const [currency, amount] of Object.entries(source.amounts)) {
    target.amounts[currency] = (target.amounts[currency] ?? 0) + amount
  }
  return target
}

function estimate(request: UsageBudgetRequest): SessionTokenUsage {
  const { inputTokens, outputTokens } = request
  return { calls: 1, reportedCalls: 0, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0,
    reasoningTokens: 0, totalTokens: inputTokens + outputTokens }
}

function consumption(entry: Reservation, elapsedMs: number, usage?: SessionTokenUsage, cost?: ProductUsageCall['cost']): Consumption {
  const { request, at, rate } = entry
  const reported = usage?.calls === 1 && usage.reportedCalls === 1 && natural(usage.totalTokens)
    && [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens].every(natural)
  const tokens = reported ? usage : estimate(request)
  const charge = priceCall({ seq: 0, at, provider: request.provider, model: request.model, usage: tokens,
    estimated: !reported, ...(cost ? { cost } : {}) }, rate ? [rate] : [])
  const total = Math.max(tokens.totalTokens, tokens.inputTokens + tokens.outputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens)
  return { tokens: total, calls: 1, concurrency: 0, durationMs: elapsedMs,
    amounts: charge ? { [charge.currency]: charge.amount } : {}, missingPriceCalls: charge ? 0 : 1, missingUsageCalls: reported ? 0 : 1 }
}

function hold(entry: Reservation) {
  const result = consumption(entry, entry.request.durationMs)
  result.missingUsageCalls = 0
  result.concurrency = 1
  return result
}

function counts(value: Consumption, currency?: string): Counts {
  return { calls: value.calls, tokens: value.tokens, concurrency: value.concurrency, durationMs: value.durationMs,
    amount: currency ? value.amounts[currency] ?? 0 : 0 }
}

function unknownPrice(value: Consumption, currency?: string) {
  return value.missingPriceCalls > 0 || !!currency && Object.keys(value.amounts).some(unit => unit !== currency)
}

function difference(limit: number, ...values: number[]) {
  const spent = values.reduce((sum, value) => sum + value, 0)
  const remaining = limit - spent
  if (Number.isSafeInteger(limit) && Number.isSafeInteger(spent)) return Math.max(0, remaining)
  return Math.abs(remaining) <= Number.EPSILON * Math.max(limit, spent) * 4 ? 0 : Math.max(0, remaining)
}

async function view(tx: AsyncTx, rule: UsageBudgetRule, pending: Reservation[], at: number) {
  const key = account(rule, at)
  const settled = await tx.get<Balance>(kind, key) ?? balance()
  const reserved = balance()
  let unreconciledCalls = 0
  for (const entry of pending) {
    if (!matches(rule, entry.request)) continue
    const target = reserved[entry.request.lane]
    const active = !entry.interrupted || at < entry.at + entry.request.durationMs
    if (entry.interrupted && (active || key === account(rule, entry.at))) unreconciledCalls++
    // Concurrency spans the reset. Calls, time, tokens and money belong to the start window.
    if (key === account(rule, entry.at)) {
      const current = hold(entry)
      current.concurrency = Number(active)
      add(target, current)
    } else if (active) target.concurrency++
  }
  const spent = add(add(empty(), settled.foreground), settled.background)
  const held = add(add(empty(), reserved.foreground), reserved.background)
  const used = counts(spent, rule.currency)
  const inFlight = counts(held, rule.currency)
  const backgroundUsed = counts(settled.background, rule.currency)
  const backgroundReserved = counts(reserved.background, rule.currency)
  const remaining: UsageBudgetLimits = {}
  const backgroundRemaining: UsageBudgetLimits = {}
  const priceUnknown = unknownPrice(spent, rule.currency) || unknownPrice(held, rule.currency)
  for (const metric of metrics) {
    const limit = rule.limits[metric]
    if (limit === undefined) continue
    const available = metric === 'amount' && priceUnknown ? 0 : difference(limit, used[metric], inFlight[metric])
    remaining[metric] = available
    // Foreground spending can consume its own protected share. Only background spending counts against the smaller cap.
    backgroundRemaining[metric] = Math.min(available, difference(limit, rule.foregroundReserve[metric] ?? 0,
      backgroundUsed[metric], backgroundReserved[metric]))
  }
  const lastPriceFailureAt = await tx.get<number>(kind, `price:${key}`)
  return { ...rule, used, reserved: inFlight, backgroundUsed, backgroundReserved, remaining, backgroundRemaining,
    priceUnknown, missingUsageCalls: spent.missingUsageCalls, unreconciledCalls, ...(lastPriceFailureAt === undefined ? {} : { lastPriceFailureAt }) }
}

export async function goalBudgetIn(tx: AsyncTx, id: string, goalId: string, at: number) {
  const rule = await tx.get<UsageBudgetRule>(kind, 'rule:' + id)
  if (rule?.level !== 'goal' || rule.id !== id || rule.targetId !== goalId || rule.limits.calls === undefined) return
  return view(tx, rule, await records<Reservation>(tx, 'reservation:'), at)
}

export async function templateBudgetIn(tx: AsyncTx, budget: { id: string; revision: number },
  workspace: { projectId: string; workspaceId: string }) {
  identifier(budget.id, 'budget id')
  const rule = await tx.get<UsageBudgetRule>(kind, 'rule:' + budget.id)
  if (!rule || rule.id !== budget.id || rule.revision !== budget.revision || !['global', 'workspace', 'project'].includes(rule.level)
    || !matches(rule, { lane: 'foreground', purpose: 'execution', projectId: workspace.projectId, workspaceId: workspace.workspaceId })) return
  return view(tx, rule, await records<Reservation>(tx, 'reservation:'), Date.now())
}

export async function executionBudgetIn(tx: AsyncTx, id: string, expectedRevision: number, limits: { calls: number; concurrency: number }) {
  const previous = await tx.get<UsageBudgetRule>(kind, 'rule:' + id)
  const rules = await records<UsageBudgetRule>(tx, 'rule:')
  if ((previous?.revision ?? 0) !== expectedRevision || previous && (previous.level !== 'purpose' || previous.targetId !== 'execution' || previous.period !== 'day')
    || rules.some(rule => rule.id !== id && rule.level === 'purpose' && rule.targetId === 'execution' && rule.period === 'day')) {
    throw new CoreError('CONFIG_REVISION_CONFLICT', 'The execution budget changed. Refresh the preset preview before saving.')
  }
  const rule = parseRule({ ...previous, level: 'purpose', targetId: 'execution', period: 'day',
    limits: { ...previous?.limits, ...limits } }, id, expectedRevision + 1)
  await put(tx, 'rule:' + id, rule)
  return rule
}

function backgroundScope(task: BackgroundTask, request?: UsageBudgetRequest): UsageBudgetScope {
  const purpose = task.purpose ?? (task.stage === 'execution' ? request?.purpose : undefined) ?? task.stage
  validateBudgetPurpose(purpose)
  const scope: UsageBudgetScope = { lane: 'background', purpose }
  for (const key of ['workspaceId', 'projectId', 'workBriefId', 'workItemId', 'ticketId', 'goalId'] as const) {
    const value = task[key] ?? request?.[key]
    if (value === undefined) continue
    if (request?.[key] && request[key] !== value) throw new CoreError('IDENTITY_CONFLICT', 'The call changed its background scope.')
    scope[key] = value
  }
  return scope
}

// The advisory check and the final reservation share the same effective balances and price calculation.
async function pressureIn(tx: AsyncTx, rules: UsageBudgetRule[], scope: UsageBudgetScope, at: number,
  expected?: Consumption): Promise<BackgroundPressure | undefined> {
  if (!rules.length) return
  const pending = await records<Reservation>(tx, 'reservation:')
  let near: BackgroundPressure | undefined
  for (const rule of rules) {
    const current = await view(tx, rule, pending, at)
    if (rule.limits.amount !== undefined && (current.priceUnknown || expected && unknownPrice(expected, rule.currency))) {
      return { state: 'waiting', reason: 'price', metric: 'amount', budgetId: rule.id }
    }
    const remaining = scope.lane === 'background' ? current.backgroundRemaining : current.remaining
    const required = expected && counts(expected, rule.currency)
    for (const metric of metrics) {
      const available = remaining[metric]
      if (available === undefined) continue
      const reset = metric === 'concurrency' ? undefined : resetAt(rule, at)
      const detail = { metric, budgetId: rule.id, ...(reset !== undefined ? { resetAt: reset } : {}) }
      if (required ? difference(required[metric], available) > 0 : available === 0) {
        return { ...detail, state: 'waiting', reason: metric === 'concurrency' ? 'capacity' : 'limit' }
      }
      if (scope.lane !== 'background') continue
      const ceiling = difference(rule.limits[metric]!, rule.foregroundReserve[metric] ?? 0)
      const threshold = ceiling * backgroundLowWatermark
      if (!ceiling || difference(available, required?.[metric] ?? 0) > threshold) continue
      // Save progress before a single large request crosses the threshold. Serialize once the hold is in effect.
      if (available <= threshold && current.backgroundReserved.concurrency > 0) {
        near = { state: 'waiting', reason: 'capacity', budgetId: rule.id, metric }
      } else near ??= { ...detail, state: 'downshift', reason: 'near' }
    }
  }
  return near
}

async function put<T>(tx: AsyncTx, key: string, value: T) {
  if (!await tx.replace(kind, key, value)) await tx.insert(kind, key, value)
}

function requestOf(input: UsageBudgetRequest): UsageBudgetRequest {
  const { requestId, provider, model, inputTokens, outputTokens, durationMs, lane, purpose } = input
  const request: UsageBudgetRequest = { requestId, provider, model, inputTokens, outputTokens, durationMs, lane, purpose }
  if (input.role !== undefined) request.role = input.role
  if (input.piChildId !== undefined) request.piChildId = input.piChildId
  if (input.afterSeq !== undefined) request.afterSeq = input.afterSeq
  for (const key of ['workspaceId', 'projectId', 'workBriefId', 'workItemId', 'ticketId', 'goalId', 'sessionId', 'messageId'] as const) {
    const value = input[key]
    if (value !== undefined) request[key] = value
  }
  validateRequest(request)
  return request
}

function sessionReceipt(entry: Reservation, calls: ProductUsageCall[], pending: Reservation[]) {
  const { requestId, sessionId, messageId, afterSeq } = entry.request
  const exact = calls.filter(call => call.callId === requestId)
  if (exact.length) {
    const call = exact[0]!
    if (exact.length === 1 && (afterSeq === undefined || call.seq > afterSeq)
      && (!messageId || !call.messageId || call.messageId === messageId)) return call
    return
  }
  if (afterSeq === undefined || !messageId) return
  const candidates = calls.filter(call => call.messageId === messageId && call.seq > afterSeq)
  const call = candidates[0]
  if (candidates.length !== 1 || !call || call.at === undefined || call.at < entry.at || call.at > entry.at + entry.request.durationMs) return
  // Never use a response that could belong to a second outstanding attempt on the same input.
  if (pending.some(other => other !== entry && other.request.sessionId === sessionId && (other.request.requestId === call.callId
    || other.request.messageId === messageId && (other.request.afterSeq ?? -1) < call.seq))) return
  return call
}

async function piReceipt(tx: AsyncTx, entry: Reservation) {
  const { requestId, piChildId, ticketId, sessionId, messageId, provider, model } = entry.request
  if (!piChildId || !ticketId || !sessionId || !messageId) return
  const child = await tx.get<SubagentRecord>('subagent', JSON.stringify(['subagent', ticketId]) + ':' + piChildId)
  if (child?.engine !== 'pi' || child.id !== piChildId || child.sessionId !== sessionId || child.ticketId !== ticketId
    || child.messageId !== messageId || child.provider !== provider || child.model !== model || !child.parentSessionId
    || !child.usageCalls || child.usageCalls.length > 24) return
  let parent = await tx.get<Assignment>('assignment', ticketId)
  if (parent?.id !== child.assignmentId) parent = await tx.get<Assignment>('assignment-history',
    JSON.stringify(['assignment-history', ticketId]) + ':' + child.assignmentId)
  if (parent?.id !== child.assignmentId || parent.generation !== child.generation || parent.sessionId !== child.parentSessionId) return
  const matches = child.usageCalls.filter(call => call.callId === requestId)
  const call = matches[0]
  if (matches.length !== 1 || !call || !natural(call.seq) || call.seq < 1 || call.messageId !== messageId
    || call.provider !== provider || call.model !== model || call.at === undefined || call.at < entry.at
    || call.at > entry.at + entry.request.durationMs || !natural(call.elapsedMs ?? -1)) return
  return call
}

export class UsageBudgets {
  readonly background: BackgroundBudget

  constructor(private readonly storage: Storage, private readonly instanceId: string,
    private readonly prices: readonly ProductUsagePrice[] = [], private readonly now: () => number = Date.now) {
    this.background = new BackgroundBudget(storage, instanceId, async (tx, task, estimate) => {
      const scope = backgroundScope(task)
      await inheritWork(tx, scope)
      const rules = (await records<UsageBudgetRule>(tx, 'rule:')).filter(rule => matches(rule, scope))
      const at = this.now()
      const entry = estimate && this.reservation({ ...scope, ...estimate, requestId: task.id }, rules, at, '')
      const pressure = await pressureIn(tx, rules, scope, at, entry && hold(entry))
      return { scope, pressure }
    }, now)
  }

  private reservation(request: UsageBudgetRequest, rules: UsageBudgetRule[], at: number, fingerprint: string): Reservation {
    const rate = productUsageRate({ provider: request.provider, model: request.model, at }, this.prices)
    return { request, fingerprint, at, accounts: rules.map(rule => account(rule, at)), ...(rate ? { rate } : {}) }
  }

  async dispatch(endpoint: string, payload: Record<string, unknown> = {}) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This budget belongs to another Instance.')
    if (endpoint === 'usage-budget-list') return this.list()
    if (endpoint !== 'usage-budget-save' && endpoint !== 'usage-budget-delete') throw invalid('Unknown usage budget endpoint.')
    identifier(payload.commandId, 'commandId')
    const command = structuredClone(payload)
    const fingerprint = digest([endpoint, command])
    const key = `command:${payload.commandId}`
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const previous = await tx.get<CommandReceipt>(kind, key)
      if (previous) {
        if (fingerprint !== previous.fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This budget command has different input.')
        return previous.result
      }
      const remove = endpoint === 'usage-budget-delete'
      const id = command.id === undefined && !remove ? randomUUID() : command.id
      identifier(id, 'id')
      const ruleKey = `rule:${id}`
      const current = await tx.get<UsageBudgetRule>(kind, ruleKey)
      const revision = current?.revision ?? 0
      if (revision !== command.expectedRevision || (remove && !current)) {
        throw new CoreError('CONFIG_REVISION_CONFLICT', 'This budget changed. Reload before saving.')
      }
      let result: CommandReceipt['result']
      if (remove) {
        await tx.remove(kind, ruleKey)
        result = { id, deleted: true }
      } else {
        const rule = parseRule(command, id, revision + 1)
        const rules = await records<UsageBudgetRule>(tx, 'rule:')
        if (rules.some(item => item.id !== id && item.level === rule.level && item.targetId === rule.targetId && item.period === rule.period)) {
          throw new CoreError('CONFIG_REVISION_CONFLICT', 'Edit the existing budget for this scope and period.')
        }
        await put(tx, ruleKey, rule)
        result = rule
      }
      await tx.insert(kind, key, { fingerprint, result } satisfies CommandReceipt)
      return result
    })
  }

  list() {
    return this.storage.transaction(this.instanceId, async tx => {
      const at = this.now()
      const rules = await records<UsageBudgetRule>(tx, 'rule:')
      const pending = await records<Reservation>(tx, 'reservation:')
      const budgets = []
      for (const rule of rules) budgets.push(await view(tx, rule, pending, at))
      return { at, budgets, pending: pending.length, background: await this.background.listIn(tx) }
    })
  }

  async preview(input: UsageBudgetRequest) {
    const task = this.background.current
    const request = requestOf(task ? { ...input, ...backgroundScope(task, input) } : input)
    return this.storage.transaction(this.instanceId, async tx => {
      await inheritWork(tx, request)
      const rules = (await records<UsageBudgetRule>(tx, 'rule:')).filter(rule => matches(rule, request))
      const at = this.now()
      const entry = this.reservation(request, rules, at, '')
      const pressure = await pressureIn(tx, rules, request, at, hold(entry))
      const cost = priceCall({ seq: 0, at, provider: request.provider, model: request.model,
        usage: estimate(request), estimated: true }, this.prices)
      return { cost, pressure }
    })
  }

  async reserve(input: UsageBudgetRequest, additionalScopes: Partial<UsageBudgetScope>[] = []): Promise<string | undefined> {
    const task = this.background.current
    const original = requestOf(task ? { ...input, ...backgroundScope(task, input) } : input)
    const { requestId } = original
    const fingerprint = digest(task ? [task.stage, task.id, original] : additionalScopes.length ? [original, additionalScopes] : original)
    const result = await commandTransaction(this.storage, this.instanceId, async tx => {
      const rules = await records<UsageBudgetRule>(tx, 'rule:')
      const key = `reservation:${requestId}`
      const previous = await tx.get<Reservation>(kind, key) ?? await tx.get<Receipt>(kind, `receipt:${requestId}`)
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This model attempt has different input.')
        if ('state' in previous) throw new CoreError('USAGE_BUDGET_CLOSED', 'This model attempt already ended.')
        return requestId
      }
      if (!rules.length && !task) return
      const request = { ...original }
      await inheritWork(tx, request)
      // One model call counts once for every affected budget, including the other queued Router notices.
      const scopes: UsageBudgetScope[] = [request]
      for (const extra of additionalScopes) {
        const scope = { lane: request.lane, purpose: request.purpose, ...extra }
        await inheritWork(tx, scope)
        scopes.push(scope)
      }
      const applicable = rules.filter(rule => scopes.some(scope => matches(rule, scope)))
      if (!applicable.length && !task) return
      const at = this.now()
      const entry = this.reservation(request, applicable, at, fingerprint)
      let condition = await pressureIn(tx, applicable, request, at, hold(entry))
      if (task) {
        const { checkpoint } = await this.background.recordIn(tx, task, request, condition)
        condition = checkpoint
        if (checkpoint?.state === 'downshift') {
          entry.downshift = { id: task.id, stage: task.stage, revision: checkpoint.revision }
        }
      }
      // Return the error after committing diagnostics and progress, without charging a denied attempt.
      if (condition?.state === 'waiting') {
        const rule = applicable.find(item => item.id === condition?.budgetId)
        if (condition.reason === 'price') {
          if (rule) await put(tx, `price:${account(rule, at)}`, at)
          return new CoreError('USAGE_PRICE_UNKNOWN', 'The selected model has no unambiguous price in the budget currency.')
        }
        return new CoreError('USAGE_BUDGET_EXCEEDED', rule && condition.metric
          ? `The ${rule.level} ${rule.period} budget has insufficient ${condition.metric} for this request.`
          : 'This background task is waiting for its checkpoint to be revalidated.')
      }
      if (!applicable.length) return
      await tx.insert(kind, key, entry)
      return requestId
    })
    if (result instanceof CoreError) throw result
    return result
  }

  async settle(id: string | undefined, usage: SessionTokenUsage | undefined, elapsedMs: number, cost?: ProductUsageCall['cost']) {
    if (id === undefined) return
    if (!natural(elapsedMs)) throw invalid('Provide elapsed time in whole milliseconds.')
    await this.finish(id, { usage, elapsedMs, cost })
  }

  /** Only for a confirmed unsent attempt. An interrupted stream still costs one call. */
  async cancel(id: string | undefined, release?: (tx: AsyncTx) => Promise<void>) {
    if (id !== undefined) await this.finish(id, undefined, release)
  }

  private async finish(id: string, actual?: { usage: SessionTokenUsage | undefined; elapsedMs: number; cost: ProductUsageCall['cost']; sessionSeq?: number },
    release?: (tx: AsyncTx) => Promise<void>) {
    identifier(id, 'requestId')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const key = `reservation:${id}`
      const entry = await tx.get<Reservation>(kind, key)
      if (!entry) {
        if (await tx.get<Receipt>(kind, `receipt:${id}`)) return true
        throw new CoreError('NOT_FOUND', 'The model reservation does not exist.')
      }
      const receipt: Receipt = { fingerprint: entry.fingerprint, state: actual ? 'settled' : 'cancelled', at: this.now() }
      if (release) await release(tx)
      if (actual) {
        if (actual.sessionSeq !== undefined) {
          const source = `session:${JSON.stringify([entry.request.sessionId, actual.sessionSeq])}`
          if (await tx.get(kind, source)) return false
          await tx.insert(kind, source, id)
        }
        const charge = consumption(entry, actual.elapsedMs, actual.usage, actual.cost)
        receipt.charge = charge
        const accounts = new Set(entry.accounts)
        // Include limits added while the call was running. Their pending usage was already visible.
        for (const rule of await records<UsageBudgetRule>(tx, 'rule:')) {
          if (matches(rule, entry.request)) accounts.add(account(rule, entry.at))
        }
        for (const accountKey of accounts) {
          const spent = await tx.get<Balance>(kind, accountKey) ?? balance()
          add(spent[entry.request.lane], charge)
          await put(tx, accountKey, spent)
        }
      }
      await tx.insert(kind, `receipt:${id}`, receipt)
      if (entry.downshift) await this.background.completeIn(tx, entry.downshift, id)
      await tx.remove(kind, key)
      return true
    })
  }

  /** Run before accepting model traffic. Only exact durable receipts may release the estimated spend. */
  async reconcile(sessions?: Pick<NativeSessions, 'readUsageSnapshot'>) {
    const pending = await this.storage.transaction(this.instanceId, tx => records<Reservation>(tx, 'reservation:'))
    const snapshots = new Map<string, ProductUsageCall[]>()
    let settled = 0
    for (const entry of pending) {
      const { requestId, sessionId, provider, model } = entry.request
      let call: ProductUsageCall | undefined
      if (entry.request.piChildId) {
        call = await this.storage.transaction(this.instanceId, tx => piReceipt(tx, entry))
      } else if (sessionId && sessions) {
        if (!snapshots.has(sessionId)) {
          const snapshot = await sessions.readUsageSnapshot(sessionId, { calls: true }).catch(() => undefined)
          snapshots.set(sessionId, snapshot?.status === 'available' ? snapshot.calls ?? [] : [])
        }
        call = sessionReceipt(entry, snapshots.get(sessionId)!, pending)
      } else if (!sessionId) {
        const receipt = await this.storage.transaction(this.instanceId, tx => tx.get<ProductAuxiliaryUsage>('auxiliary-usage', requestId))
        if (receipt?.instanceId === this.instanceId && receipt.id === requestId && receipt.sessionId === undefined
          && (!receipt.callId || receipt.callId === requestId)) call = { ...receipt, seq: 0 }
      }
      if (call && !call.estimated && call.provider === provider && call.model === model) {
        const elapsed = call.elapsedMs ?? (sessionId && call.at !== undefined && call.at >= entry.at ? call.at - entry.at : entry.request.durationMs)
        const closed = await this.finish(requestId, { usage: call.usage, elapsedMs: natural(elapsed) ? elapsed : entry.request.durationMs,
          cost: call.cost, ...(sessionId ? { sessionSeq: call.seq } : {}) })
        if (closed) { settled++; continue }
      }
      if (!entry.interrupted) {
        // Keep the original hold for a late receipt. Its concurrency slot expires at the original hard deadline.
        await commandTransaction(this.storage, this.instanceId, tx => tx.replace(kind, `reservation:${requestId}`, { ...entry, interrupted: true }))
      }
    }
    return { settled, unresolved: pending.length - settled }
  }
}
