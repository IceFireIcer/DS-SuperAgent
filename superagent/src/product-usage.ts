import { createHash } from 'node:crypto'
import { readRecentRoleUses, type RoleConfigUse } from './config.js'
import type { Assignment } from './execution.js'
import { CoreError, type RecordKind, type Work } from './model.js'
import type { NativeSessions, SessionTokenUsage, SessionUsageSnapshot } from './native-sessions.js'
import type { ProactiveRun } from './proactive.js'
import type { ProactiveWorkRecord } from './proactive-work.js'
import { sanitizeSecrets } from './sanitize.js'
import type { AsyncTx, Storage } from './storage.js'
import type { SubagentRecord } from './subagents.js'
import type { MainWorkBrief, MainWorkItem, MainWorkNotification, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'

const pageSize = 100
const maxWorkPages = 10
const maxAssignmentPages = 100
const hour = 3_600_000

type Role = RoleConfigUse['role'] | 'subagent' | 'auxiliary'
type Lane = 'foreground' | 'background'
const auxiliaryPurposes = ['preparation', 'supervision', 'classification', 'summary', 'embedding', 'other'] as const
export const productUsagePurposes = [...auxiliaryPurposes, 'conversation', 'planning', 'execution', 'delegation'] as const
type AuxiliaryPurpose = typeof auxiliaryPurposes[number]
type Purpose = typeof productUsagePurposes[number]
export type { Role as ProductUsageRole, Lane as ProductUsageLane, Purpose as ProductUsagePurpose }
type Charge = { kind: 'actual' | 'estimated'; currency: string; amount: number; basis: string }

/** One physical assistant response, including responses without provider usage. IDs stay server-side. */
export interface ProductUsageCall {
  seq: number
  at?: number
  elapsedMs?: number
  callId?: string
  messageId?: string
  rangeId?: string
  provider: string
  model: string
  usage: SessionTokenUsage
  estimated?: boolean
  cost?: Charge
}

interface WorkerRunIdentity {
  runId: string
  ticketId: string
  assignmentId: string
  generation: string
  nodeId: string
  sessionId: string
}

export interface WorkerNodeUsage extends WorkerRunIdentity {
  requestId: string
  at: number
  durationMs: number
  provider: string
  model: string
  role: 'worker'
  lane: Lane
  purpose: 'execution'
  usage?: SessionTokenUsage
}

/** Session-backed helpers register the Session only. Other helpers persist one stable id per attempt. */
export type ProductAuxiliaryUsage = {
  id: string
  instanceId: string
  at: number
  purpose: AuxiliaryPurpose
  lane: Lane
  workBriefId?: string
  workItemId?: string
  ticketId?: string
} & ({ sessionId: string } | (Omit<ProductUsageCall, 'seq'> & { sessionId?: never }))

export interface ProductUsagePrice {
  provider: string
  model: string
  basis: string
  currency: string
  from?: number
  to?: number
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion?: number
  cacheWritePerMillion?: number
}

export interface ProductUsageOptions {
  maxRoleUses?: number
  maxSessions?: number
  maxSessionEvents?: number
  prices?: readonly ProductUsagePrice[]
  canObserve?: (brief: MainWorkBrief) => boolean
  canObserveProactive?: (run: ProactiveRun) => boolean
  canReadTicket?: (trigger: Work['trigger']) => boolean
}

interface UsageCost {
  status: 'available' | 'partial' | 'unavailable'
  actualCalls: number
  estimatedCalls: number
  unknownCalls: number
  missingUsageCalls: number
  missingPriceCalls: number
  amounts: (Charge & { calls: number })[]
}

interface UsageTotal extends SessionTokenUsage {
  estimatedCalls: number
  cost: UsageCost
}

export interface ProductUsageSummary extends UsageTotal {
  status: 'none' | 'available' | 'partial' | 'unavailable'
  sessions: number
  unavailableSessions: number
}

interface WorkTotal {
  id: string
  title: string
  workId?: string
  ticketId?: string
  unavailableSessions: number
  total: UsageTotal
  roles: Partial<Record<Role, UsageTotal>>
  purposes: Partial<Record<Purpose, UsageTotal>>
}

export interface ProductUsageReport {
  createdAt: number
  total: UsageTotal
  roles: Record<RoleConfigUse['role'], ProductUsageSummary> & Partial<Record<'subagent' | 'auxiliary', ProductUsageSummary>>
  purposes: Partial<Record<Purpose, UsageTotal>>
  lanes: Partial<Record<Lane, UsageTotal>>
  byWork: WorkTotal[]
  planning: WorkTotal[]
  works: WorkTotal[]
  unattributed: UsageTotal
  hourly?: ProductUsageBucket[]
  cost: UsageCost
  coverage: {
    status: 'available' | 'partial' | 'unavailable' | 'none'
    scope: 'recent-role-sessions'
    totalRoleUses: number
    includedRoleUses: number
    omittedRoleUses: number
    knownSessions: number
    includedSessions: number
    omittedSessions: number
    omittedEvents: number
    missingSessions: number
    overBudgetSessions: number
    conflictingSessions: number
    unattributedCalls: number
    missingTimeCalls: number
    missingUsageCalls: number
    missingPriceCalls: number
    pricedCalls: number
    duplicateReports: number
    hourlyTruncated: boolean
    workRecordsTruncated: boolean
    limits: { roleUses: number; sessions: number; eventsPerSession: number }
  }
}

export interface ProductUsageBucket {
  at: number
  owner: Role
  provider: string
  model: string
  kind: Purpose
  lane: Lane
  workId?: string
  itemId?: string
  usage: UsageTotal
}

interface WorkLabel { id: string; title: string; workId?: string }
interface WorkRef extends WorkLabel { item?: WorkLabel; lane: Lane }
// A withheld reference must never become an unattributed model/time breakdown.
type Reference = WorkRef | null | undefined
type UsageRange = { id: string; startSeq: number; endSeq: number; role: 'router' | 'worker'; work: Reference }
type SessionSource = { role: Role; purpose: Purpose; createdAt: number; conflict: boolean; work?: Reference; lane?: Lane }
export type ProductUsageTimeRange = { from?: number; to?: number }

const emptyUsage = (): UsageTotal => ({ calls: 0, reportedCalls: 0, estimatedCalls: 0, inputTokens: 0, outputTokens: 0,
  cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 0,
  cost: { status: 'unavailable', actualCalls: 0, estimatedCalls: 0, unknownCalls: 0, missingUsageCalls: 0,
    missingPriceCalls: 0, amounts: [] } })
const emptyRole = (): ProductUsageSummary => ({ ...emptyUsage(), sessions: 0, unavailableSessions: 0, status: 'none' })
const tokenKeys = ['calls', 'reportedCalls', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens'] as const

function add(target: UsageTotal, usage: SessionTokenUsage, charge?: Charge, estimated = false) {
  for (const key of tokenKeys) target[key] += usage[key]
  if (estimated) {
    target.reportedCalls -= usage.reportedCalls
    target.estimatedCalls += usage.calls
  }
  const cost = target.cost
  const missing = estimated ? 0 : usage.calls - usage.reportedCalls
  cost.missingUsageCalls += missing
  if (charge) {
    if (charge.kind === 'actual') cost.actualCalls += usage.calls
    else cost.estimatedCalls += usage.calls
    const amount = cost.amounts.find(value => value.currency === charge.currency && value.kind === charge.kind && value.basis === charge.basis)
    if (amount) {
      amount.amount += charge.amount
      amount.calls += usage.calls
    } else cost.amounts.push({ ...charge, calls: usage.calls })
  } else {
    cost.unknownCalls += usage.calls
    cost.missingPriceCalls += usage.calls - missing
  }
  cost.status = !cost.amounts.length ? 'unavailable' : cost.unknownCalls ? 'partial' : 'available'
}

function validSource(value: { currency: string; basis: string }) {
  return /^[A-Z]{3}$/u.test(value.currency) && typeof value.basis === 'string' && value.basis.trim()
}

export function productUsageRate(call: Pick<ProductUsageCall, 'provider' | 'model' | 'at'>, prices: readonly ProductUsagePrice[]) {
  const matching = prices.filter(rate => rate.provider === call.provider && rate.model === call.model
    && (rate.from === undefined || call.at !== undefined && call.at >= rate.from)
    && (rate.to === undefined || call.at !== undefined && call.at < rate.to))
  const price = matching[0]
  if (matching.length === 1 && price && validSource(price)) return price
}

export function priceCall(call: ProductUsageCall, prices: readonly ProductUsagePrice[]): Charge | undefined {
  if (call.cost && validSource(call.cost) && Number.isFinite(call.cost.amount) && call.cost.amount >= 0
    && (call.cost.kind === 'actual' || call.cost.kind === 'estimated')) {
    const { kind, currency, amount, basis } = call.cost
    return { kind, currency, amount, basis: sanitizeSecrets(basis).slice(0, 256) }
  }
  const usage = call.usage
  if ((!usage.reportedCalls && !call.estimated) || !call.model || !call.provider) return
  const price = productUsageRate(call, prices)
  if (!price) return
  // Reasoning tokens are part of output. A total without an input/output split is insufficient for pricing.
  if (!usage.totalTokens || usage.totalTokens !== usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens) return
  let amount = 0
  for (const [count, rate] of [[usage.inputTokens, price.inputPerMillion], [usage.outputTokens, price.outputPerMillion],
    [usage.cacheReadTokens, price.cacheReadPerMillion], [usage.cacheWriteTokens, price.cacheWritePerMillion]] as const) {
    if (!count) continue
    if (rate === undefined || !Number.isFinite(rate) || rate < 0) return
    amount += count * rate
  }
  if (!Number.isFinite(amount)) return
  return { kind: 'estimated', currency: price.currency, amount: amount / 1_000_000, basis: sanitizeSecrets(price.basis).slice(0, 256) }
}

async function scanRows<T>(storage: Storage, instanceId: string, kind: RecordKind, maxPages = maxWorkPages,
  keys?: { prefix?: string; id: (value: T) => string }) {
  const items: T[] = []
  const prefix = keys?.prefix
  let after = prefix
  for (let page = 0; page < maxPages; page++) {
    const batch = await storage.transaction(instanceId, tx => tx.scan<T>(kind, { limit: pageSize,
      ...(after === undefined ? {} : { after }) }))
    for (const item of batch.items) {
      if (prefix && !item.id.startsWith(prefix)) return { items, truncated: false }
      if (keys && item.id !== (prefix ?? '') + keys.id(item.value)) continue
      items.push(item.value)
    }
    if (!batch.cursor) return { items, truncated: false }
    after = batch.cursor
  }
  return { items, truncated: true }
}

function measuredUsage(value?: SessionTokenUsage): SessionTokenUsage {
  if (value?.calls === 1 && value.reportedCalls === 1 && tokenKeys.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0)) return value
  return { calls: 1, reportedCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    reasoningTokens: 0, totalTokens: 0 }
}

function ensureWork(totals: Map<string, WorkTotal>, work: WorkLabel) {
  let row = totals.get(work.id)
  if (!row) {
    row = { id: work.id, title: sanitizeSecrets(work.title).slice(0, 256), ...(work.workId ? { workId: work.workId } : {}),
      unavailableSessions: 0, total: emptyUsage(), roles: {}, purposes: {} }
    totals.set(work.id, row)
  }
  return row
}

function recordWork(totals: Map<string, WorkTotal>, work: WorkLabel, source: SessionSource,
  call: ProductUsageCall, charge: Charge | undefined) {
  const row = ensureWork(totals, work)
  add(row.total, call.usage, charge, call.estimated)
  add(row.roles[source.role] ??= emptyUsage(), call.usage, charge, call.estimated)
  add(row.purposes[source.purpose] ??= emptyUsage(), call.usage, charge, call.estimated)
}

const rank = (values: Map<string, WorkTotal>) => [...values.values()]
  .sort((left, right) => right.total.totalTokens - left.total.totalTokens || left.title.localeCompare(right.title))
  .slice(0, 100)

function roleStatus(role: ProductUsageSummary): ProductUsageSummary['status'] {
  if (!role.calls && !role.unavailableSessions) return 'none'
  if (!role.reportedCalls && !role.estimatedCalls) return 'unavailable'
  return role.unavailableSessions || role.reportedCalls < role.calls ? 'partial' : 'available'
}

// Older snapshot providers only have non-overlapping range totals. Preserve their token counts without inventing times or prices.
function aggregateCalls(snapshot: SessionUsageSnapshot, ranges: Map<string, UsageRange>) {
  const remaining = { ...snapshot.usage }
  const calls: ProductUsageCall[] = []
  const seen = new Set<string>()
  for (const { id, usage } of snapshot.ranges) {
    if (!ranges.has(id) || !usage.calls || seen.has(id) || tokenKeys.some(key => usage[key] > remaining[key])) continue
    seen.add(id)
    for (const key of tokenKeys) remaining[key] -= usage[key]
    calls.push({ seq: calls.length, rangeId: id, provider: '', model: '', usage })
  }
  if (remaining.calls) calls.push({ seq: calls.length, provider: '', model: '', usage: remaining })
  return calls
}

export class ProductUsage {
  private readonly maxRoleUses: number
  private readonly maxSessions: number
  private readonly maxSessionEvents: number

  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly sessions: NativeSessions | undefined,
    private readonly options: ProductUsageOptions = {}, private readonly now: () => number = Date.now) {
    this.maxRoleUses = options.maxRoleUses ?? 100
    this.maxSessions = options.maxSessions ?? 100
    this.maxSessionEvents = options.maxSessionEvents ?? 20_000
    for (const budget of [this.maxRoleUses, this.maxSessions, this.maxSessionEvents]) {
      if (!Number.isSafeInteger(budget) || budget < 1) throw new TypeError('Product usage budgets must be positive safe integers.')
    }
  }

  private async sources() {
    const scan = <T>(kind: RecordKind, pages = maxWorkPages) => scanRows<T>(this.storage, this.instanceId, kind, pages)
    const rows = await Promise.all([
      scan<MainWorkBrief>('work-brief'), scan<MainWorkItem>('work-item'),
      scan<{ ticketId: string; workBriefId: string; workItemId?: string }>('work-ticket'),
      scan<{ id: string; workBriefId: string; sessionId: string; startSeq?: number; endSeq?: number }>('work-router-turn'),
      scan<Assignment>('assignment-history', maxAssignmentPages), scan<Assignment>('assignment'),
      scan<SubagentRecord>('subagent', maxAssignmentPages), scan<MainWorkNotification>('work-update'),
      scan<{ mainId: string; sessionId: string }>('main-session-link'),
      scan<ProactiveRun>('proactive-run'), scan<ProactiveWorkRecord>('proactive-work'),
      scan<ProductAuxiliaryUsage>('auxiliary-usage', maxAssignmentPages),
      scanRows<WorkerRunIdentity>(this.storage, this.instanceId, 'worker-node-run', maxAssignmentPages, { id: run => run.runId }),
      scanRows<WorkerNodeUsage>(this.storage, this.instanceId, 'worker-node-event', maxAssignmentPages,
        { prefix: 'usage:', id: receipt => receipt.requestId }),
    ])
    const [briefRows, itemRows, ticketRows, turns, history, current, children, updates, links, runs, proactive, auxiliary,
      nodeRuns, nodeUsage] = rows
    const truncated = rows.some(row => row.truncated)
    const useIndex = await readRecentRoleUses(this.storage, this.instanceId, this.maxRoleUses)
    const sessions = new Map<string, SessionSource>()
    const purposes = { main: 'conversation', router: 'planning', worker: 'execution' } as const
    for (const use of useIndex.items) {
      if (use.instanceId !== this.instanceId) continue
      const previous = sessions.get(use.sessionId)
      if (!previous) sessions.set(use.sessionId, { role: use.role, purpose: purposes[use.role], createdAt: use.createdAt, conflict: false })
      else {
        previous.createdAt = Math.max(previous.createdAt, use.createdAt)
        if (previous.role !== use.role) previous.conflict = true
      }
    }
    const register = (sessionId: string, source: Omit<SessionSource, 'conflict'>, expectedRole?: Role) => {
      const prior = sessions.get(sessionId)
      const conflict = prior !== undefined && (prior.conflict || prior.role !== expectedRole && prior.role !== source.role
        || prior.work !== undefined && (prior.work?.id !== source.work?.id || prior.work?.item?.id !== source.work?.item?.id)
        || prior.role === 'auxiliary' && prior.purpose !== source.purpose)
      sessions.set(sessionId, { ...source, ...(prior?.work === null ? { work: null } : {}),
        createdAt: Math.max(prior?.createdAt ?? 0, source.createdAt), conflict })
    }
    const briefs = new Map(briefRows.items.map(brief => [brief.id, brief]))
    const items = new Map(itemRows.items.map(item => [item.id, item]))
    const byBrief = new Map<string, Reference>()
    const byTicket = new Map<string, Reference>()
    const mainIds = new Map(links.items.map(link => [link.sessionId, link.mainId]))
    const mainBriefs = new Map<string, WorkRef[]>()
    const restrictedMains = new Set<string>()
    const inputs = new Map<string, Reference>()
    const inputKey = (mainId: string, messageId: string) => JSON.stringify([mainId, messageId])
    for (const brief of briefs.values()) {
      const visible = brief.instanceId === this.instanceId && (this.options.canObserve?.(brief) ?? true)
      const work: Reference = visible ? { id: `brief:${brief.id}`, title: brief.goal, lane: brief.sourceHandoffId ? 'background' : 'foreground' } : null
      byBrief.set(brief.id, work)
      if (!work) restrictedMains.add(brief.mainId)
      else if (brief.mainSessionId) {
        const linked = mainBriefs.get(brief.mainSessionId) ?? []
        linked.push(work)
        mainBriefs.set(brief.mainSessionId, linked)
      }
      if (!mainIds.has(brief.mainSessionId)) mainIds.set(brief.mainSessionId, brief.mainId)
      if (!brief.mainMessageId) continue
      const key = inputKey(brief.mainId, brief.mainMessageId)
      // One Main turn may delegate multiple briefs. Never charge that turn in full to each of them.
      if (!inputs.has(key)) inputs.set(key, work)
      else inputs.set(key, work === null || inputs.get(key) === null ? null : undefined)
    }
    const withItem = (briefId: string, itemId?: string): Reference => {
      const work = byBrief.get(briefId)
      if (!work || !itemId) return work
      const item = items.get(itemId)
      if (!item || item.workBriefId !== briefId) return null
      return { ...work, item: { id: `item:${item.id}`, title: item.goal, workId: work.id } }
    }
    for (const link of ticketRows.items) byTicket.set(link.ticketId, withItem(link.workBriefId, link.workItemId))
    const updateRefs = new Map<string, Reference>()
    for (const { mainId, update } of updates.items) {
      if (briefs.get(update.workBriefId)?.mainId !== mainId) continue
      updateRefs.set(inputKey(mainId, update.id), withItem(update.workBriefId, update.workItemId))
    }
    const mainWork = (sessionId: string, messageId?: string): Reference => {
      const mainId = mainIds.get(sessionId)
      if (!mainId) return
      if (!messageId) return restrictedMains.has(mainId) ? null : undefined
      const update = /^main-update:(.+):\d+$/u.exec(messageId)
      if (update) return updateRefs.get(inputKey(mainId, update[1]!))
      const original = (/^main-continue:(.+):\d+$/u.exec(messageId)?.[1] ?? messageId)
        .replace(/^main-source-recovery:(.+):g\d+:\d+$/u, 'main-source-message:$1')
      return inputs.get(inputKey(mainId, original))
    }

    const activeWork = new Map(proactive.items.map(record => [record.runId, record]))
    const runIds = new Map<string, string>()
    for (const run of runs.items) {
      if (run.instanceId !== this.instanceId || run.mode !== 'auto' || !run.isolatedDirectory || run.reason === 'NO_PREPARATION_ADAPTER') continue
      const record = activeWork.get(run.id)
      const digest = createHash('sha256').update(run.id).digest('hex')
      const visible = this.options.canObserveProactive?.(run) ?? true
      const work: Reference = visible ? { id: `proactive:${digest}`, title: run.ruleId, lane: 'background' } : null
      if (work && record?.status === 'accepted' && record.ticketId) runIds.set(work.id, run.id)
      if (record?.ticketId) byTicket.set(record.ticketId, byTicket.has(record.ticketId) ? null : work)
      register(`proactive-${digest}`, { role: 'auxiliary', purpose: 'preparation', createdAt: run.createdAt, work, lane: 'background' }, 'worker')
      if (record) register(record.routerSessionId, { role: 'router', purpose: 'planning', createdAt: record.updatedAt, work, lane: 'background' })
    }
    const supervision = await this.storage.transaction(this.instanceId, tx => tx.get<{ history: { at: number }[] }>(
      'supervisor-run', 'product-supervisor'))
    const inspection = supervision?.history[0]
    const supervisorId = `supervisor:${this.instanceId}`
    // A rule-only inspection can finish without ever starting a model Session.
    if (inspection && await this.sessions?.persistedSession?.(supervisorId).catch(() => undefined)) {
      register(supervisorId, { role: 'auxiliary', purpose: 'supervision', createdAt: inspection.at, lane: 'background' }, 'router')
    }

    const rangesBySession = new Map<string, UsageRange[]>()
    const addRange = (sessionId: string, range: UsageRange) => {
      const list = rangesBySession.get(sessionId) ?? []
      list.push(range)
      rangesBySession.set(sessionId, list)
    }
    for (const turn of turns.items) {
      if (turn.startSeq === undefined || turn.endSeq === undefined || turn.endSeq < turn.startSeq) continue
      addRange(turn.sessionId, { id: `router:${turn.id}`, role: 'router', work: byBrief.get(turn.workBriefId),
        startSeq: turn.startSeq, endSeq: turn.endSeq })
    }
    const assignments = new Map([...history.items, ...current.items].map(assignment => [assignment.id, assignment]))
    // These Sessions live outside the Host's DSH log. Only the original owner's per-call evidence is authoritative.
    const externalCalls = new Map<string, (ProductUsageCall & { lane?: Lane })[]>()
    const workerRuns = new Map(nodeRuns.items.map(run => [run.runId, run]))
    for (const entry of nodeUsage.items) {
      const run = workerRuns.get(entry.runId)
      const owner = assignments.get(entry.assignmentId)
      if (!run || !owner?.nodeId || !entry.requestId || entry.role !== 'worker' || entry.purpose !== 'execution'
        || !['foreground', 'background'].includes(entry.lane) || !entry.provider || !entry.model
        || run.ticketId !== entry.ticketId || run.assignmentId !== entry.assignmentId || run.generation !== entry.generation
        || run.nodeId !== entry.nodeId || run.sessionId !== entry.sessionId || owner.ticketId !== entry.ticketId
        || owner.generation !== entry.generation || owner.nodeId !== entry.nodeId || owner.sessionId !== entry.sessionId) continue
      const calls = externalCalls.get(entry.sessionId) ?? []
      register(entry.sessionId, { role: 'worker', purpose: 'execution', createdAt: owner.createdAt,
        work: byTicket.get(entry.ticketId) }, 'worker')
      calls.push({ seq: calls.length, callId: entry.requestId, provider: entry.provider, model: entry.model, at: entry.at,
        elapsedMs: entry.durationMs, lane: entry.lane, usage: measuredUsage(entry.usage) })
      externalCalls.set(entry.sessionId, calls)
    }
    for (const assignment of assignments.values()) {
      const { ticketId, sessionStartSeq, sessionEndSeq } = assignment
      if (sessionStartSeq === undefined || sessionEndSeq === undefined || sessionEndSeq < sessionStartSeq) continue
      addRange(assignment.sessionId, { id: `worker:${assignment.id}`, role: 'worker', work: byTicket.get(ticketId),
        startSeq: sessionStartSeq, endSeq: sessionEndSeq })
    }
    for (const child of children.items) {
      const parent = assignments.get(child.assignmentId)
      if (!child.sessionId || !parent || parent.generation !== child.generation || parent.ticketId !== child.ticketId
        || child.sessionId === parent.sessionId) continue
      register(child.sessionId, { role: 'subagent', purpose: 'delegation', createdAt: child.startedAt, work: byTicket.get(child.ticketId) }, 'worker')
      if (child.engine === 'pi' && child.parentSessionId === parent.sessionId && child.usageCalls && child.usageCalls.length <= 24) {
        externalCalls.set(child.sessionId, child.usageCalls.filter(call => call.callId && call.provider === child.provider && call.model === child.model)
          .map(call => ({ seq: call.seq, callId: call.callId!, provider: call.provider, model: call.model,
            ...(call.at !== undefined ? { at: call.at } : {}), usage: measuredUsage(call.usage) })))
      }
    }
    const direct = []
    for (const entry of auxiliary.items) {
      if (entry.instanceId !== this.instanceId || !entry.id || !['foreground', 'background'].includes(entry.lane)
        || !auxiliaryPurposes.includes(entry.purpose)) continue
      const work = entry.workBriefId ? withItem(entry.workBriefId, entry.workItemId) : entry.ticketId ? byTicket.get(entry.ticketId) : undefined
      if (entry.ticketId && entry.workBriefId && byTicket.get(entry.ticketId)?.id !== work?.id
        || entry.workItemId && work?.item?.id !== `item:${entry.workItemId}`) continue
      const source = { role: 'auxiliary' as const, purpose: entry.purpose, lane: entry.lane, createdAt: entry.at, work }
      if (entry.sessionId !== undefined) register(entry.sessionId, source, entry.purpose === 'preparation' ? 'worker' : 'router')
      else if (work !== null && entry.usage) direct.push({ entry, source: { ...source, conflict: false } })
    }
    return { useIndex, sessions, externalCalls, rangesBySession, mainWork, mainBriefs, direct, truncated, runIds }
  }

  private async readableTrigger(tx: AsyncTx, ticketId: string) {
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    if (ticket?.id !== ticketId || ticket.instanceId !== this.instanceId || !ticket.triggerId) return
    const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (trigger?.id === ticket.triggerId && trigger.instanceId === this.instanceId && trigger.source
      && this.options.canReadTicket?.(trigger) === true) return trigger
  }

  private async proactiveTicket(tx: AsyncTx, runId: string) {
    const run = await tx.get<ProactiveRun>('proactive-run', runId)
    if (run?.id !== runId || run.instanceId !== this.instanceId || run.mode !== 'auto'
      || this.options.canObserveProactive?.(run) !== true) return
    const link = await tx.get<ProactiveWorkRecord>('proactive-work', runId)
    if (link?.runId !== runId || !link.ticketId || link.status !== 'accepted' || link.ruleId !== run.ruleId
      || link.ruleRevision !== run.ruleRevision || link.sourceInstanceId !== run.sourceInstanceId || link.eventId !== run.eventId) return
    const origin = await tx.get<{ runId: string; ticketId: string }>('proactive-work-source', run.eventId)
    if (origin?.runId !== runId || origin.ticketId !== link.ticketId) return
    const trigger = await this.readableTrigger(tx, link.ticketId)
    if (trigger?.proactive?.runId === runId && trigger.proactive.ruleRevision === run.ruleRevision
      && trigger.eventId === run.eventId && trigger.proactive.sourceEventId === run.eventId
      && trigger.proactive.sourceInstanceId === run.sourceInstanceId) return link.ticketId
  }

  private async briefTicket(tx: AsyncTx, briefId: string, selectedItem?: string) {
    const brief = await tx.get<MainWorkBrief>('work-brief', briefId)
    if (brief?.id !== briefId || brief.instanceId !== this.instanceId || this.options.canObserve?.(brief) !== true) return
    const split = await tx.get<MainWorkSplit>('work-split', briefId)
    // A multi-item total has no single destination, even if the current time filter includes just one item.
    if (split && (split.workBriefId !== briefId || split.sourceEventId !== brief.sourceEventId || !Array.isArray(split.itemIds)
      || (selectedItem ? !split.itemIds.includes(selectedItem) : split.itemIds.length !== 1))) return
    const itemId = selectedItem ?? split?.itemIds[0] ?? briefId
    const receipt = await tx.get<MainWorkReceipt>('work-receipt', itemId)
    if (receipt?.status !== 'accepted' || !receipt.ticketId || receipt.workBriefId !== briefId
      || (receipt.workItemId ?? briefId) !== itemId) return
    type Link = { workBriefId: string; workItemId?: string; ticketId?: string }
    const back = await tx.get<Link>('work-ticket', receipt.ticketId)
    if (back?.workBriefId !== briefId || (back.workItemId ?? briefId) !== itemId
      || (split || back.ticketId !== undefined) && back.ticketId !== receipt.ticketId) return
    if (split || selectedItem) {
      const item = await tx.get<MainWorkItem>('work-item', itemId)
      const forward = await tx.get<Link>('work-item-ticket', itemId)
      if (item?.id !== itemId || item.workBriefId !== briefId || item.sourceEventId !== brief.sourceEventId || forward?.workBriefId !== briefId
        || forward.workItemId !== itemId || forward.ticketId !== receipt.ticketId) return
    }
    const trigger = await this.readableTrigger(tx, receipt.ticketId)
    if (trigger && !trigger.proactive && brief.sourceEventId && trigger.eventId === brief.sourceEventId) return receipt.ticketId
  }

  private async linkTickets(rows: WorkTotal[], runIds: Map<string, string>) {
    if (!this.options.canReadTicket || !rows.length) return
    // Recheck the bounded output after the potentially slow native usage reads.
    await this.storage.transaction(this.instanceId, async tx => {
      const checked = new Map<string, string | undefined>()
      for (const row of rows) {
        if (!checked.has(row.id)) {
          const runId = runIds.get(row.id)
          const parent = row.workId ?? row.id
          if (runId) checked.set(row.id, await this.proactiveTicket(tx, runId))
          else if (parent.startsWith('brief:')) checked.set(row.id, await this.briefTicket(tx,
            parent.slice(6), row.workId ? row.id.slice(5) : undefined))
        }
        const ticketId = checked.get(row.id)
        if (ticketId) row.ticketId = ticketId
      }
    })
  }

  async read(hourly = false, { from, to }: ProductUsageTimeRange = {}): Promise<ProductUsageReport> {
    if ([from, to].some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0 || value > 253402300800000))
      || from !== undefined && to !== undefined && from >= to) {
      throw new CoreError('INVALID_INPUT', 'Usage needs an ordered time range in milliseconds.')
    }
    const sources = await this.sources()
    const { useIndex, rangesBySession, mainWork } = sources
    const recent = [...sources.sessions].filter(([, source]) => source.work !== null)
      .sort((left, right) => right[1].createdAt - left[1].createdAt || left[0].localeCompare(right[0]))
    const selected = recent.slice(0, this.maxSessions)
    const roles: ProductUsageReport['roles'] = { main: emptyRole(), router: emptyRole(), worker: emptyRole() }
    const purposes: ProductUsageReport['purposes'] = {}
    const lanes: ProductUsageReport['lanes'] = {}
    const byWork = new Map<string, WorkTotal>()
    const works = new Map<string, WorkTotal>()
    const planning = new Map<string, WorkTotal>()
    const total = emptyUsage()
    const unattributed = emptyUsage()
    const buckets = new Map<string, ProductUsageBucket>()
    const receipts = new Set<string>()
    let missingSessions = 0
    let overBudgetSessions = 0
    let omittedEvents = 0
    let conflictingSessions = 0
    let missingTimeCalls = 0
    let duplicateReports = 0
    let hourlyTruncated = false
    let truncated = sources.truncated

    const record = (source: SessionSource, work: Reference, call: ProductUsageCall) => {
      if (work === null || !call.usage.calls) return
      if (call.callId) {
        const receipt = JSON.stringify([call.provider, call.callId])
        if (receipts.has(receipt)) { duplicateReports++; return }
        receipts.add(receipt)
      }
      const { at, provider, model, usage, estimated } = call
      const timed = at !== undefined && Number.isSafeInteger(at) && at > 0 && at <= 253402300799999
      if (!timed) {
        missingTimeCalls += usage.calls
        if (from !== undefined || to !== undefined) return
      } else if (from !== undefined && at < from || to !== undefined && at >= to) return
      const { role: owner, purpose: kind } = source
      const lane = source.lane ?? work?.lane ?? 'foreground'
      const charge = priceCall(call, this.options.prices ?? [])
      add(total, usage, charge, estimated)
      add(roles[owner] ??= emptyRole(), usage, charge, estimated)
      add(purposes[kind] ??= emptyUsage(), usage, charge, estimated)
      add(lanes[lane] ??= emptyUsage(), usage, charge, estimated)
      if (work) {
        recordWork(byWork, work, source, call, charge)
        if (owner === 'router') recordWork(planning, work, source, call, charge)
        if (work.item) recordWork(works, work.item, source, call, charge)
      } else add(unattributed, usage, charge, estimated)
      if (!hourly || !timed) return
      const start = Math.floor(at / hour) * hour
      const key = JSON.stringify([start, owner, provider, model, kind, lane, work?.id, work?.item?.id])
      let bucket = buckets.get(key)
      if (!bucket) {
        if (buckets.size >= 10_000) { hourlyTruncated = true; return }
        bucket = { at: start, owner, provider, model, kind, lane, usage: emptyUsage(),
          ...(work ? { workId: work.id } : {}), ...(work?.item ? { itemId: work.item.id } : {}) }
        buckets.set(key, bucket)
      }
      add(bucket.usage, usage, charge, estimated)
    }

    const unavailable = (sessionId: string, source: SessionSource) => {
      const role = roles[source.role] ??= emptyRole()
      role.unavailableSessions++
      // Without event times a missing Session cannot be attributed to a selected time interval.
      if (from !== undefined || to !== undefined) return
      const affected = new Set<WorkTotal>()
      const include = (work: Reference) => {
        if (!work) return
        affected.add(ensureWork(byWork, work))
        if (work.item) affected.add(ensureWork(works, work.item))
        if (source.role === 'router') affected.add(ensureWork(planning, work))
      }
      include(source.work)
      if (source.role === 'main') sources.mainBriefs.get(sessionId)?.forEach(include)
      for (const range of rangesBySession.get(sessionId) ?? []) if (range.role === source.role) include(range.work)
      for (const work of affected) work.unavailableSessions++
    }
    for (const [sessionId, source] of recent.slice(this.maxSessions)) unavailable(sessionId, source)
    for (const [sessionId, source] of selected) {
      const role = roles[source.role] ??= emptyRole()
      role.sessions++
      if (source.conflict) { conflictingSessions++; unavailable(sessionId, source); continue }
      const external = sources.externalCalls.get(sessionId)
      if (external) {
        if (external.length > this.maxSessionEvents) {
          unavailable(sessionId, source)
          overBudgetSessions++
          omittedEvents += external.length
          continue
        }
        for (const call of external) record(call.lane ? { ...source, lane: call.lane } : source, source.work, call)
        continue
      }
      const ranges = (rangesBySession.get(sessionId) ?? []).filter(range => source.role === range.role)
      const withheld = ranges.filter(range => range.work === null)
      if (ranges.length > 1000) truncated = true
      const attribution = new Map((ranges.length <= 1000 ? ranges : []).map(range => [range.id, range]))
      let snapshot: SessionUsageSnapshot | undefined
      try {
        snapshot = await this.sessions?.readUsageSnapshot(sessionId, { maxEvents: this.maxSessionEvents, calls: true,
          ranges: [...attribution.values()].map(({ id, startSeq, endSeq }) => ({ id, startSeq, endSeq })) })
      } catch { /* An unreadable Session is counted below, alongside missing persistence. */ }
      if (snapshot?.status !== 'available') {
        unavailable(sessionId, source)
        if (snapshot?.status === 'over-budget') { overBudgetSessions++; omittedEvents += snapshot.eventCount }
        else missingSessions++
        continue
      }
      const seen = new Set<number>()
      for (const call of snapshot.calls ?? aggregateCalls(snapshot, attribution)) {
        if (seen.has(call.seq)) { duplicateReports++; continue }
        seen.add(call.seq)
        // DSH omits rangeId when ranges overlap. A withheld interval still applies to those calls.
        if (!call.rangeId && withheld.length && (!snapshot.calls
          || withheld.some(range => range.startSeq <= call.seq && call.seq <= range.endSeq))) continue
        const work = source.role === 'main' ? mainWork(sessionId, call.messageId)
          : call.rangeId ? attribution.get(call.rangeId)?.work : source.work
        record(source, work, call)
      }
    }
    const seenAuxiliary = new Set<string>()
    for (const { entry, source } of sources.direct) {
      if (seenAuxiliary.has(entry.id)) { duplicateReports++; continue }
      seenAuxiliary.add(entry.id)
      record(source, source.work, { ...entry, seq: 0 })
    }
    for (const value of Object.values(roles)) value.status = roleStatus(value)
    if (byWork.size > 100 || planning.size > 100 || works.size > 100) truncated = true
    const omittedRoleUses = Math.max(0, useIndex.total - useIndex.items.length)
    const includedSessions = selected.length - missingSessions - overBudgetSessions - conflictingSessions
    const knownSessions = recent.length
    const partial = omittedRoleUses > 0 || includedSessions < knownSessions || truncated || hourlyTruncated
      || missingTimeCalls > 0 && (hourly || from !== undefined || to !== undefined)
      || Object.values(roles).some(role => role.status === 'partial' || role.status === 'unavailable')
    const coverage: ProductUsageReport['coverage'] = {
      status: !total.calls && !knownSessions && !useIndex.total ? 'none' : !total.calls && !includedSessions ? 'unavailable'
        : partial ? 'partial' : 'available',
      scope: 'recent-role-sessions',
      totalRoleUses: useIndex.total, includedRoleUses: useIndex.items.length,
      omittedRoleUses, knownSessions, includedSessions, omittedSessions: knownSessions - includedSessions,
      omittedEvents, missingSessions, overBudgetSessions, conflictingSessions, unattributedCalls: unattributed.calls,
      missingTimeCalls, missingUsageCalls: total.cost.missingUsageCalls, missingPriceCalls: total.cost.missingPriceCalls,
      pricedCalls: total.cost.actualCalls + total.cost.estimatedCalls, duplicateReports, hourlyTruncated,
      workRecordsTruncated: truncated,
      limits: { roleUses: this.maxRoleUses, sessions: this.maxSessions, eventsPerSession: this.maxSessionEvents },
    }
    const ranked = { byWork: rank(byWork), works: rank(works), planning: rank(planning) }
    await this.linkTickets([...ranked.byWork, ...ranked.works, ...ranked.planning], sources.runIds)
    return { createdAt: this.now(), total, roles, purposes, lanes, ...ranked,
      ...(hourly ? { hourly: [...buckets.values()].sort((left, right) => left.at - right.at) } : {}),
      unattributed, cost: total.cost, coverage }
  }
}
