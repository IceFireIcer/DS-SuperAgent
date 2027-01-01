import { createHash } from 'node:crypto'
import { automationStateIn, recordAutomationActivity, type AutomationGuard, type AutomationOwner } from './automation-main.js'
import { canonicalJson, commandTransaction } from './commands.js'
import { isExecutionPaused } from './execution-pauses.js'
import type { GoalStep } from './goal-scope.js'
import type { JobRecord } from './jobs.js'
import type { MainSourceHandoff } from './main-source.js'
import { CoreError, identifier, type RecordKind } from './model.js'
import { nextAt, validWhen, type ScheduleWhen, type ProductSchedule } from './product-schedules.js'
import { isCurrentSourceEvent, type SourceEvent } from './source-events.js'
import { automationWorkspaceIn, type AutomationTarget } from './product-workspaces.js'
import { readResultReviewSummary } from './result-review.js'
import type { AsyncTx, Storage } from './storage.js'
import { goalBudgetIn, type UsageBudgetRule } from './usage-budgets.js'
import type { MainWorkBrief, MainWorkIntent, MainWorkItem, MainWorkSplit } from './work-delegation.js'
import { boardFacts, boardTicket } from './work-board-facts.js'
import type { Deliveries } from './deliveries.js'

export interface GoalCriterion extends MainWorkIntent {
  id: string
  value: number
  estimatedCost: number
  workItemId?: string
}

interface GoalBudget { period: UsageBudgetRule['period']; maxCalls: number; foregroundReserve: number }
export interface ProductGoal {
  id: string
  title: string
  instanceId: string
  target: AutomationTarget & { projectId: string }
  criteria: GoalCriterion[]
  when: ScheduleWhen
  timezone: string
  budget: GoalBudget
  authority: 'observe' | 'execute'
  stopAt: number
  pauseOnFailure: boolean
  authorizedBy: string
  revision: number
  controlRevision: number
  status: 'active' | 'paused' | 'stopped' | 'completed'
  budgetId: string
  createdAt: number
  updatedAt: number
  nextAt: number | undefined
  roundId?: string | undefined
  owner?: AutomationOwner
  reason?: string
  progress?: CriterionProgress[] | undefined
  completedAt?: number
}

interface CriterionProgress {
  criterionId: string
  state: 'missing' | 'in-flight' | 'passed' | 'unverified' | 'failed' | 'blocked' | 'unavailable'
  workItemId?: string
  ticketId?: string
  reportId?: string
  resultVersion?: string
  evidence?: string
}

export interface GoalRound extends GoalStep {
  dueAt: number
  status: 'scheduled' | 'consumed' | 'stale'
  ruleId: string
  handoffId?: string
  receipts?: { jobId: string; resultVersion: string; notifiedAt?: number; workConsumedAt?: number; businessConsumedAt?: number }[]
  createdAt: number
}

export interface GoalOptions {
  ensure(target: AutomationTarget, guard: AutomationGuard): Promise<AutomationOwner | undefined>
  authorizeIn(tx: AsyncTx, owner: AutomationOwner): Promise<unknown>
  canReadTicket: Parameters<typeof boardTicket>[3]
  deliveries: Pick<Deliveries, 'list'>
}

export const goalFields: Record<string, readonly string[]> = {
  'goal-create': ['instanceId', 'commandId', 'title', 'target', 'criteria', 'when', 'timezone', 'budget', 'authority', 'stopAt', 'pauseOnFailure'],
  'goal-read': ['instanceId', 'goalId'],
  'goal-list': ['instanceId'],
  'goal-update': ['instanceId', 'commandId', 'goalId', 'expectedRevision', 'criteria'],
  'goal-control': ['instanceId', 'commandId', 'goalId', 'expectedRevision', 'action'],
}

const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const invalid = (text: string): never => { throw new CoreError('INVALID_INPUT', text) }
const historyKey = (goalId: string, revision: number) => 'history:' + goalId + ':' + revision

export async function* goalRows<T>(tx: AsyncTx, kind: RecordKind, prefix: string) {
  let after = prefix
  for (;;) {
    const page = await tx.scan<T>(kind, { after, limit: 100 })
    for (const entry of page.items) {
      if (!entry.id.startsWith(prefix)) return
      yield entry.value
    }
    if (!page.cursor?.startsWith(prefix)) return
    after = page.cursor
  }
}

function criteriaOf(input: unknown): GoalCriterion[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 30) return invalid('Provide one to thirty measurable checks.')
  const seen = new Set<string>()
  return input.map((row: GoalCriterion) => {
    if (!row || Object.keys(row).some(key => !['id', 'goal', 'constraints', 'acceptanceCriteria', 'value', 'estimatedCost', 'workItemId'].includes(key))) {
      invalid('A goal check needs its task, measurement, value and estimated cost.')
    }
    identifier(row.id, 'criterionId')
    if (seen.has(row.id)) invalid('Goal check identities must be unique.')
    seen.add(row.id)
    for (const field of ['goal', 'constraints', 'acceptanceCriteria'] as const) {
      if (typeof row[field] !== 'string' || !row[field].trim() || Buffer.byteLength(row[field]) > 4096) invalid('Describe the check, constraints and measurable evidence.')
    }
    if (!Number.isFinite(row.value) || row.value <= 0 || !Number.isFinite(row.estimatedCost) || row.estimatedCost <= 0) {
      invalid('Each check needs a positive value and estimated cost.')
    }
    if (row.workItemId !== undefined) identifier(row.workItemId, 'workItemId')
    return { ...structuredClone(row), goal: row.goal.trim(), constraints: row.constraints.trim(), acceptanceCriteria: row.acceptanceCriteria.trim() }
  })
}

export class ProductGoals {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly actorId: string,
    private readonly sourceInstanceId: string, private readonly options: GoalOptions, private readonly now = Date.now) {}

  private async current(tx: AsyncTx, goalId: string) {
    identifier(goalId, 'goalId')
    const goal = await tx.get<ProductGoal>('product-goal', goalId)
    if (!goal || goal.id !== goalId || goal.instanceId !== this.instanceId || goal.authorizedBy !== this.actorId) {
      throw new CoreError('NOT_FOUND', 'This goal is unavailable.')
    }
    await automationWorkspaceIn(tx, goal.target)
    return goal
  }

  async dispatch(endpoint: string, payload: Record<string, unknown>) {
    const fields = goalFields[endpoint]
    if (!fields || Object.keys(payload).some(key => !fields.includes(key))) invalid('Unexpected goal field.')
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This goal belongs to a different Instance.')
    if (endpoint === 'goal-list') return this.storage.transaction(this.instanceId, async tx => {
      const items = []
      for await (const goal of goalRows<ProductGoal>(tx, 'product-goal', 'goal-')) {
        if (goal.authorizedBy !== this.actorId) continue
        try { items.push(await this.current(tx, goal.id)) }
        catch (error) { if (!(error instanceof CoreError) || !['NOT_FOUND', 'ENVIRONMENT_DENIED'].includes(error.code)) throw error }
      }
      return { items }
    })
    if (endpoint === 'goal-read') return this.storage.transaction(this.instanceId, async tx => {
      const goal = await this.current(tx, payload.goalId as string)
      const rounds = []
      for await (const round of goalRows<GoalRound>(tx, 'product-goal-round', 'round:' + goal.id + ':')) rounds.push(round)
      return { ...goal, rounds, budgetState: await goalBudgetIn(tx, goal.budgetId, goal.id, this.now()) }
    })
    identifier(payload.commandId, 'commandId')
    const fingerprint = digest([endpoint, payload])
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const key = 'command:' + this.actorId + ':' + payload.commandId
      const previous = await tx.get<{ fingerprint: string; result: ProductGoal }>('product-goal', key)
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This goal command has different input.')
        await this.current(tx, previous.result.id)
        return previous.result
      }
      const result = endpoint === 'goal-create' ? await this.createIn(tx, payload as unknown as ProductGoal, payload.commandId as string)
        : await this.changeIn(tx, endpoint, payload)
      await tx.insert('product-goal', key, { fingerprint, result })
      return result
    })
  }

  private async createIn(tx: AsyncTx, input: ProductGoal, commandId: string) {
    if (typeof input.title !== 'string' || !input.title.trim() || Buffer.byteLength(input.title) > 120
      || !['observe', 'execute'].includes(input.authority) || typeof input.pauseOnFailure !== 'boolean'
      || !Number.isSafeInteger(input.stopAt) || input.stopAt <= this.now()) invalid('Confirm the title, authority, expiry and failure pause condition.')
    const target = input.target
    if (!target || Object.keys(target).some(key => !['workspaceId', 'projectId', 'environmentId'].includes(key))) invalid('Select the goal workspace and project.')
    identifier(target.projectId, 'projectId')
    identifier(target.workspaceId, 'workspaceId')
    if (target.environmentId !== undefined) identifier(target.environmentId, 'environmentId')
    await automationWorkspaceIn(tx, target)
    const when = validWhen(input.when)
    if (when.kind === 'at') invalid('A long-term goal needs a repeat interval.')
    if (!input.timezone || typeof input.timezone !== 'string' || input.timezone.length > 128) invalid('Choose an IANA timezone.')
    try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }) }
    catch { invalid('Choose an IANA timezone.') }
    const budget = input.budget
    if (!budget || Object.keys(budget).some(key => !['period', 'maxCalls', 'foregroundReserve'].includes(key))
      || !['day', 'month', 'lifetime'].includes(budget.period) || !Number.isSafeInteger(budget.maxCalls) || budget.maxCalls < 1
      || !Number.isSafeInteger(budget.foregroundReserve) || budget.foregroundReserve < 0 || budget.foregroundReserve > budget.maxCalls) {
      invalid('Confirm a model-call limit, period and protected foreground calls.')
    }
    const id = 'goal-' + digest([this.instanceId, this.actorId, commandId])
    const goal: ProductGoal = { instanceId: this.instanceId, id, title: input.title.trim(), authorizedBy: this.actorId,
      target: { ...structuredClone(target), goalId: id }, criteria: criteriaOf(input.criteria), when, timezone: input.timezone,
      budget: structuredClone(budget), authority: input.authority, stopAt: input.stopAt, pauseOnFailure: input.pauseOnFailure,
      revision: 1, controlRevision: 1, status: 'active', budgetId: 'goal-budget:' + id, createdAt: this.now(), updatedAt: this.now(),
      nextAt: nextAt({ when, timezone: input.timezone, createdAt: this.now() }, this.now()) }
    const rule: UsageBudgetRule = { id: goal.budgetId, revision: 1, level: 'goal', targetId: id, period: budget.period,
      limits: { calls: budget.maxCalls }, foregroundReserve: { calls: budget.foregroundReserve } }
    await tx.insert('usage-budget', 'rule:' + rule.id, rule)
    if (!await tx.get('product-goal', 'enabled')) await tx.insert('product-goal', 'enabled', true)
    await tx.insert('product-goal', goal.id, goal)
    await tx.insert('product-goal', historyKey(id, 1), goal)
    return goal
  }

  private async changeIn(tx: AsyncTx, endpoint: string, payload: Record<string, unknown>) {
    const goal = await this.current(tx, payload.goalId as string)
    const version = endpoint === 'goal-update' ? goal.revision : goal.controlRevision
    if (payload.expectedRevision !== version) throw new CoreError('CONFIG_REVISION_CONFLICT', 'This goal changed. Reload before saving.')
    if (['completed', 'stopped'].includes(goal.status)) throw new CoreError('GOAL_TERMINAL', 'This goal has ended. Create a new goal for further work.')
    let next: ProductGoal
    if (endpoint === 'goal-update') {
      if (goal.roundId) {
        const round = await tx.get<GoalRound>('product-goal-round', goal.roundId)
        if (round?.status === 'scheduled') await tx.replace('product-goal-round', round.roundId, { ...round, status: 'stale' })
      }
      next = { ...goal, revision: goal.revision + 1, criteria: criteriaOf(payload.criteria), roundId: undefined, progress: undefined,
        updatedAt: this.now(), nextAt: this.now(), reason: 'GOAL_REVISED' }
      await tx.insert('product-goal', historyKey(goal.id, next.revision), next)
    } else {
      const action = payload.action
      if (!['pause', 'resume', 'stop'].includes(action as string)) invalid('Choose pause, resume or stop.')
      if (action === 'resume' && this.now() >= goal.stopAt) throw new CoreError('GOAL_EXPIRED', 'The goal authorization expired.')
      next = { ...goal, controlRevision: goal.controlRevision + 1,
        status: action === 'resume' ? 'active' : action === 'stop' ? 'stopped' : 'paused', updatedAt: this.now(),
        nextAt: action === 'stop' ? undefined : goal.nextAt,
        reason: action === 'resume' ? 'RESUMED' : action === 'stop' ? 'HUMAN_STOPPED' : 'HUMAN_PAUSED' }
    }
    await tx.replace('product-goal', goal.id, next)
    return next
  }

  private async criterionIn(tx: AsyncTx, goal: ProductGoal, criterion: GoalCriterion): Promise<CriterionProgress> {
    const candidates = new Set(criterion.workItemId ? [criterion.workItemId] : [])
    let hasPending = false
    for await (const round of goalRows<GoalRound>(tx, 'product-goal-round', 'round:' + goal.id + ':')) {
      if (round.revision !== goal.revision || round.criterionId !== criterion.id) continue
      const source = await tx.get<{ revision?: number }>('product-schedule-source', 'product-schedule-source')
      const rule = await tx.get<ProductSchedule>('product-schedule', JSON.stringify(['product-schedule', round.ruleId]))
      if (round.actorId !== this.actorId || round.goalId !== goal.id || (source?.revision ?? 0) !== round.sourceRevision
        || rule?.status === 'cancelled' || rule?.authorizedBy !== goal.authorizedBy || rule.goal?.roundId !== round.roundId
        || rule.target.kind !== 'main' || rule.target.goalId !== goal.id || rule.target.workspaceId !== goal.target.workspaceId
        || rule.target.projectId !== goal.target.projectId) return { criterionId: criterion.id, state: 'unavailable' }
      const handoff = round.handoffId ? await tx.get<MainSourceHandoff>('main-source-handoff', round.handoffId) : undefined
      if (!handoff || handoff.goal?.roundId !== round.roundId || handoff.goal.revision !== goal.revision) {
        hasPending ||= round.status === 'scheduled'
        continue
      }
      const event = await tx.get<SourceEvent>('source-event', handoff.sourceEventId)
      if (handoff.instanceId !== tx.instanceId || handoff.mainId !== goal.owner?.mainId || handoff.state === 'discarded'
        || !event || event.source.sourceInstanceId !== 'schedule:' + round.ruleId || event.text !== rule.text
        || !await isCurrentSourceEvent(tx, event)) return { criterionId: criterion.id, state: 'unavailable' }
      const split = handoff.workBriefId ? await tx.get<MainWorkSplit>('work-split', handoff.workBriefId) : undefined
      if (!split?.itemIds.length) hasPending = true
      for (const id of split?.itemIds ?? []) candidates.add(id)
    }
    let progress: CriterionProgress = { criterionId: criterion.id, state: hasPending ? 'in-flight' : 'missing' }
    for (const workItemId of candidates) {
      const item = await tx.get<MainWorkItem>('work-item', workItemId)
      const brief = item && await tx.get<MainWorkBrief>('work-brief', item.workBriefId)
      if (!item || !brief || brief.instanceId !== tx.instanceId || brief.workspace?.workspaceId !== goal.target.workspaceId
        || brief.workspace.projectId !== goal.target.projectId || brief.authorization?.actorId !== this.actorId
        || brief.authorization.sourceInstanceId !== this.sourceInstanceId || item.acceptanceCriteria !== criterion.acceptanceCriteria) {
        return { criterionId: criterion.id, state: 'unavailable' }
      }
      const work = await boardTicket(tx, brief.id, item.id, this.options.canReadTicket)
      if (!work) return { criterionId: criterion.id, state: 'unavailable' }
      const facts = await boardFacts(tx, brief, item.id, work, { actorId: this.actorId, sourceInstanceId: this.sourceInstanceId,
        writable: false, canAnswer: false, deliveries: this.options.deliveries })
      const origin = await tx.get<{ conversationId: string }>('main-session-link', brief.mainSessionId)
      const review = await readResultReviewSummary(tx, { instanceId: tx.instanceId, conversationId: origin?.conversationId ?? goal.owner?.conversationId ?? 'main',
        mainId: brief.mainId, workBriefId: brief.id, workItemId: item.id, ticketId: facts.ticketId },
      { remote: false, canReadTicket: this.options.canReadTicket })
      const passed = facts.status === 'reported' && review?.verification === 'passed' && review.reportId === facts.reportId
      const state = passed ? 'passed' : ['failed', 'rejected'].includes(facts.status) || review?.verification === 'failed' ? 'failed'
        : ['reported', 'ended'].includes(facts.status) ? 'unverified' : ['routing', 'accepted', 'pending', 'running'].includes(facts.status) ? 'in-flight' : 'blocked'
      const current: CriterionProgress = { criterionId: criterion.id, state, workItemId: item.id,
        ...(facts.ticketId ? { ticketId: facts.ticketId } : {}), ...(facts.reportId ? { reportId: facts.reportId } : {}),
        ...(review?.resultVersion ? { resultVersion: review.resultVersion } : {}), ...(facts.evidence ? { evidence: facts.evidence.slice(0, 512) } : {}) }
      if (state === 'passed') return current
      if (state === 'in-flight' || progress.state === 'missing') progress = current
    }
    return progress
  }

  private async consumeIn(tx: AsyncTx, goal: ProductGoal, progress: CriterionProgress[]) {
    for await (const round of goalRows<GoalRound>(tx, 'product-goal-round', 'round:' + goal.id + ':')) {
      if (round.revision !== goal.revision || round.status === 'stale' || round.status === 'consumed') continue
      const result = progress.find(row => row.criterionId === round.criterionId)
      if (!result?.ticketId) continue
      const assignment = await tx.get<{ id: string; generation: string; sessionId: string }>('assignment', result.ticketId)
      if (!assignment) continue
      const receipts = round.receipts ?? []
      for await (const job of goalRows<JobRecord>(tx, 'job', JSON.stringify(['job', result.ticketId]) + ':')) {
        const receipt = job.resultDelivery
        if (!receipt || job.ticketId !== result.ticketId || job.assignmentId !== assignment.id || job.generation !== assignment.generation
          || !['exited', 'cancelled', 'unknown'].includes(job.state)) continue
        const consumed = receipt.consumed?.assignmentId === assignment.id && receipt.consumed.generation === assignment.generation
          && receipt.consumed.sessionId === assignment.sessionId ? receipt.consumed : undefined
        const previous = receipts.find(row => row.jobId === job.id && row.resultVersion === receipt.resultVersion)
        const fact = { jobId: job.id, resultVersion: receipt.resultVersion,
          ...(receipt.notifiedAt === undefined ? {} : { notifiedAt: receipt.notifiedAt }),
          ...(consumed ? { workConsumedAt: consumed.at } : {}),
          ...(previous?.businessConsumedAt === undefined ? {} : { businessConsumedAt: previous.businessConsumedAt }) }
        if (consumed && job.state === 'exited' && job.exitCode === 0 && result.state === 'passed'
          && fact.businessConsumedAt === undefined) fact.businessConsumedAt = this.now()
        if (previous) Object.assign(previous, fact)
        else receipts.push(fact)
      }
      await tx.replace('product-goal-round', round.roundId, { ...round, receipts,
        ...(result.state === 'passed' ? { status: 'consumed' } : {}) })
    }
  }

  async tick(now = this.now()) {
    const candidates = await this.storage.transaction(this.instanceId, async tx => {
      const items = []
      for await (const goal of goalRows<ProductGoal>(tx, 'product-goal', 'goal-')) if (goal.authorizedBy === this.actorId) items.push(goal)
      return items
    })
    for (const item of candidates) {
      try { await this.advance(item.id, now) }
      catch (error) {
        if (!(error instanceof CoreError)) throw error
        await this.storage.transaction(this.instanceId, async tx => {
          const current = await tx.get<ProductGoal>('product-goal', item.id)
          if (current?.revision === item.revision && current.status === 'active') await tx.replace('product-goal', item.id,
            { ...current, reason: error.code, updatedAt: now })
        })
      }
    }
  }

  private async advance(goalId: string, now: number) {
    const initial = await this.storage.transaction(this.instanceId, tx => this.current(tx, goalId))
    if (initial.status === 'completed' || initial.status === 'stopped') return
    if (initial.stopAt <= now) {
      await commandTransaction(this.storage, this.instanceId, async tx => {
        const current = await this.current(tx, goalId)
        if ((current.status === 'active' || current.status === 'paused') && current.stopAt <= now) {
          await tx.replace('product-goal', current.id, { ...current, status: 'stopped', reason: 'GOAL_EXPIRED', updatedAt: now, nextAt: undefined })
        }
      })
      return
    }
    if (initial.status !== 'active' || initial.nextAt === undefined || initial.nextAt > now) return
    const owner = await this.options.ensure(initial.target, async tx => {
      const current = await this.current(tx, goalId)
      return current.status === 'active' && current.revision === initial.revision && now < current.stopAt
    })
    if (!owner) return
    await commandTransaction(this.storage, this.instanceId, async tx => {
      const goal = await this.current(tx, goalId)
      if (goal.status !== 'active' || goal.revision !== initial.revision) return
      const source = await tx.get<{ enabled: boolean; revision?: number }>('product-schedule-source', 'product-schedule-source')
      if (source?.enabled === false) return
      await this.options.authorizeIn(tx, owner)
      if (now >= goal.stopAt) {
        await tx.replace('product-goal', goal.id, { ...goal, status: 'stopped', reason: 'GOAL_EXPIRED', updatedAt: now, nextAt: undefined })
        return
      }
      const budget = await goalBudgetIn(tx, goal.budgetId, goal.id, now)
      const paused = await isExecutionPaused(tx, { background: true, projectId: goal.target.projectId })
      if (paused || !budget) {
        await tx.replace('product-goal', goal.id, { ...goal, reason: paused ? 'EXECUTION_PAUSED' : 'BUDGET_EXHAUSTED', updatedAt: now })
        return
      }
      const progress: CriterionProgress[] = []
      for (const criterion of goal.criteria) progress.push(await this.criterionIn(tx, goal, criterion))
      const completed = progress.every(row => row.state === 'passed')
      const failure = goal.pauseOnFailure && progress.some(row => row.state === 'failed')
      // The last authorized call may have spent the remaining budget. Settling it needs no new call.
      await this.consumeIn(tx, goal, progress)
      const exhausted = (budget.backgroundRemaining.calls ?? 0) <= 0
      const reason = completed ? 'GOAL_COMPLETED' : failure ? 'CHECK_FAILED' : exhausted ? 'BUDGET_EXHAUSTED'
        : progress.some(row => row.state === 'in-flight') ? 'WORK_IN_FLIGHT'
          : progress.some(row => row.state === 'unavailable') ? 'EVIDENCE_UNAVAILABLE' : undefined
      let updated: ProductGoal = { ...goal, owner, progress, status: completed ? 'completed' : failure ? 'paused' : 'active',
        updatedAt: now, ...(reason ? { reason } : {}), ...(completed ? { completedAt: now, nextAt: undefined } : {}) }
      if (digest(goal.progress ?? []) !== digest(progress) || completed) {
        const state = await automationStateIn(tx, goal.target, this.actorId)
        if (state) await recordAutomationActivity(tx, state, 'goal-progress:' + goal.id + ':' + digest([goal.revision, progress]),
          goal.title + '\n' + JSON.stringify({ revision: goal.revision, progress, budget, reason: reason ?? 'CHECKPOINT_SAVED' }))
      }
      if (reason || goal.authority === 'observe' || goal.nextAt === undefined || goal.nextAt > now) {
        if (goal.authority === 'observe' && !reason) updated = { ...updated, reason: 'OBSERVATION_ONLY' }
        await tx.replace('product-goal', goal.id, updated)
        return
      }
      const currentRound = goal.roundId ? await tx.get<GoalRound>('product-goal-round', goal.roundId) : undefined
      if (currentRound?.status === 'scheduled' && currentRound.revision === goal.revision) {
        await tx.replace('product-goal', goal.id, updated)
        return
      }
      const available = goal.criteria.filter(criterion => progress.find(row => row.criterionId === criterion.id)?.state === 'missing')
        .sort((a, b) => b.value / b.estimatedCost - a.value / a.estimatedCost || a.id.localeCompare(b.id))
      const criterion = available[0]
      if (!criterion) {
        await tx.replace('product-goal', goal.id, { ...updated, reason: 'NO_ACTIONABLE_STEP' })
        return
      }
      const roundId = 'round:' + goal.id + ':' + String(now).padStart(16, '0') + ':' + goal.revision
      const step: GoalStep = { goalId: goal.id, revision: goal.revision, roundId, criterionId: criterion.id,
        sourceRevision: source?.revision ?? 0, actorId: this.actorId,
        intent: { goal: criterion.goal, constraints: criterion.constraints, acceptanceCriteria: criterion.acceptanceCriteria } }
      const round: GoalRound = { ...step, dueAt: now, status: 'scheduled', createdAt: now, ruleId: 'goal-step-' + digest(roundId) }
      updated = { ...updated, reason: 'CHECK_SELECTED', roundId, nextAt: nextAt(goal, Math.max(now, goal.nextAt ?? now)) }
      await tx.insert('product-goal-round', roundId, round)
      await tx.replace('product-goal', goal.id, updated)
      const rule: ProductSchedule = { ruleId: round.ruleId, instanceId: tx.instanceId, authorizedBy: goal.authorizedBy,
        title: goal.title, text: 'Verify this one authorized goal check.\n' + JSON.stringify(round.intent), timezone: goal.timezone,
        when: { kind: 'at', at: now }, target: { kind: 'main', ...goal.target }, status: 'active', nextAt: now,
        createdAt: now, updatedAt: now, goal: step }
      await tx.insert('product-schedule', JSON.stringify(['product-schedule', rule.ruleId]), rule)
    })
  }
}
