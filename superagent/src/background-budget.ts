import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import type { Assignment, StopState } from './execution.js'
import { isExecutionPaused } from './execution-pauses.js'
import { CoreError, identifier, type Work } from './model.js'
import type { ProactiveRule } from './proactive.js'
import { authorizedScheduleEvent } from './product-schedules.js'
import { productUsagePurposes, type ProductUsagePurpose } from './product-usage.js'
import { sanitizeSecrets } from './sanitize.js'
import { isCurrentSourceEvent, type SourceEvent } from './source-events.js'
import type { AsyncTx, Storage } from './storage.js'
import type { UsageBudgetLimits, UsageBudgetRequest, UsageBudgetScope } from './usage-budgets.js'
import type { WorkInput } from './work-inputs.js'

export const backgroundBudgetRecordKind = 'background-budget'
const kind = backgroundBudgetRecordKind
const stages = ['classification', 'preparation', 'execution'] as const
const scopeFields = ['workspaceId', 'projectId', 'workBriefId', 'workItemId', 'ticketId', 'goalId'] as const
const identities = [...scopeFields, 'sourceInstanceId', 'evaluationId', 'runId', 'ruleId', 'inputId', 'generation', 'auxiliaryRoute'] as const

export interface BackgroundTask extends Pick<UsageBudgetScope, typeof scopeFields[number]> {
  id: string
  stage: typeof stages[number]
  evidence: readonly string[]
  nextStep: string
  purpose?: ProductUsagePurpose
  sourceInstanceId?: string
  eventIds?: readonly string[]
  evaluationId?: string
  runId?: string
  ruleId?: string
  ruleRevision?: number
  controlRevision?: number
  auxiliaryRoute?: string
  inputId?: string
  generation?: string
  cooldownUntil?: number
}

export type BackgroundEstimate = Pick<UsageBudgetRequest, 'provider' | 'model' | 'inputTokens' | 'outputTokens' | 'durationMs'>
export interface BackgroundPressure {
  state: 'downshift' | 'waiting'
  reason: 'near' | 'limit' | 'capacity' | 'price' | 'cooldown' | 'paused' | 'stopped' | 'review'
  budgetId?: string
  metric?: keyof UsageBudgetLimits
  resetAt?: number
}

export interface BackgroundCheckpoint extends BackgroundTask, BackgroundPressure {
  instanceId: string
  revision: number
  updatedAt: number
  estimate?: BackgroundEstimate
  reservationId?: string
  directionVersion?: number
}

export interface BackgroundCheck {
  state: 'ready' | 'downshift' | 'waiting'
  maxConcurrent?: number
  checkpoint?: BackgroundCheckpoint
}

type Inspect = (tx: AsyncTx, task: BackgroundTask, estimate?: BackgroundEstimate) => Promise<{
  scope: UsageBudgetScope; pressure: BackgroundPressure | undefined
}>
type Revalidate = (tx: AsyncTx, checkpoint: BackgroundCheckpoint) => Promise<boolean>
type Enqueue = (tx: AsyncTx, checkpoint: BackgroundCheckpoint) => Promise<void>
interface Claim { revision: number; wakeId: string; interrupted?: true }

function reference(task: Pick<BackgroundTask, 'id' | 'stage'>) {
  return createHash('sha256').update(canonicalJson([task.stage, task.id])).digest('hex')
}

function note(value: string) {
  if (typeof value !== 'string') throw new CoreError('INVALID_INPUT', 'Provide text for saved progress.')
  return Array.from(sanitizeSecrets(value).replace(/\s+/gu, ' ').trim()).slice(0, 512).join('')
}

// Evaluation and event keys combine several validated source identifiers with a sequence or digest.
function sourceKey(value: string) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > 4096 || /[\p{Cc}\p{Cs}]/u.test(value)) {
    throw new CoreError('INVALID_INPUT', 'Invalid background source key.')
  }
}

// Persist identifiers and short observations only. Source bodies and model inputs stay in their original records.
function taskOf(input: BackgroundTask): BackgroundTask {
  identifier(input.id, 'background task id')
  const nextStep = note(input.nextStep)
  if (!stages.includes(input.stage) || !nextStep || !Array.isArray(input.evidence)
    || input.purpose !== undefined && (!productUsagePurposes.includes(input.purpose)
      || input.stage !== 'execution' && input.purpose !== input.stage)) {
    throw new CoreError('INVALID_INPUT', 'A background task needs a stage, evidence and a next step.')
  }
  const task: BackgroundTask = { id: input.id, stage: input.stage, nextStep,
    evidence: input.evidence.slice(0, 20).map(note).filter(Boolean) }
  if (input.purpose !== undefined) task.purpose = input.purpose
  for (const key of identities) {
    const value = input[key]
    if (value === undefined) continue
    if (key === 'evaluationId') sourceKey(value)
    else if (key === 'auxiliaryRoute') {
      if (typeof value !== 'string' || !/^[a-f0-9]{64}$/iu.test(value)) throw new CoreError('INVALID_INPUT', 'Invalid background model route.')
    } else identifier(value, key)
    task[key] = value
  }
  for (const key of ['ruleRevision', 'controlRevision', 'cooldownUntil'] as const) {
    const value = input[key]
    if (value === undefined) continue
    if (!Number.isSafeInteger(value) || value < 0) throw new CoreError('INVALID_INPUT', 'Invalid background revision or cooldown.')
    task[key] = value
  }
  if (input.eventIds !== undefined) {
    if (!Array.isArray(input.eventIds) || input.eventIds.length > 20) throw new CoreError('INVALID_INPUT', 'Invalid source batch.')
    for (const eventId of input.eventIds) sourceKey(eventId)
    task.eventIds = [...new Set(input.eventIds)]
  }
  return task
}

function scoped(task: BackgroundTask, scope: UsageBudgetScope) {
  const result = { ...task, purpose: scope.purpose }
  for (const key of scopeFields) {
    const value = scope[key]
    if (value !== undefined) result[key] = value
  }
  return result
}

function checkIdentity(previous: BackgroundTask, task: BackgroundTask) {
  for (const key of [...identities, 'ruleRevision', 'controlRevision', 'eventIds'] as const) {
    if (canonicalJson(previous[key] ?? null) !== canonicalJson(task[key] ?? null)) {
      throw new CoreError('IDENTITY_CONFLICT', 'This background task belongs to a different scope.')
    }
  }
}

async function holdReason(tx: AsyncTx, task: BackgroundTask, now: number): Promise<BackgroundPressure | undefined> {
  if (task.ticketId) {
    const ticket = await tx.get<Work['ticket']>('ticket', task.ticketId)
    const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', task.ticketId]))
    if (head) {
      const stop = await tx.get<StopState>('stop-state', head.stopId)
      if (stop?.ticketId !== task.ticketId || stop.resumedAt === undefined) return { state: 'waiting', reason: 'stopped' }
    }
    if (ticket?.constraint?.kind === 'stopped') return { state: 'waiting', reason: 'stopped' }
    if (!ticket || ticket.instanceId !== tx.instanceId || ticket.state !== 'open' || ticket.constraint) {
      return { state: 'waiting', reason: 'review' }
    }
    const assignment = await tx.get<Assignment>('assignment', ticket.id)
    if (assignment?.state === 'stopping') return { state: 'waiting', reason: 'stopped' }
    if (task.generation && (!assignment || assignment.ticketId !== ticket.id || assignment.generation !== task.generation)) {
      return { state: 'waiting', reason: 'review' }
    }
    if (assignment?.state === 'ended') {
      // An authorized follow-up can reuse a completed Assignment, but its previous wake cannot.
      const input = task.inputId && await tx.get<WorkInput>('work-input', task.inputId)
      if (!input || input.ticketId !== ticket.id || input.state !== 'pending' || input.directionVersion !== ticket.directionVersion
        || input.delivery?.completedAt !== undefined || input.delivery?.exhaustedAt !== undefined) return { state: 'waiting', reason: 'review' }
    }
    if (task.sourceInstanceId?.startsWith('schedule:') && !task.runId) {
      const eventId = task.eventIds?.[0]
      const event = eventId && await tx.get<SourceEvent>('source-event', eventId)
      const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
      if (!trigger || !event || event.source.sourceInstanceId !== task.sourceInstanceId) return { state: 'waiting', reason: 'review' }
      try {
        const rule = await authorizedScheduleEvent(tx, event, trigger.source.actorId, task.inputId ? 'work' : 'main')
        if (rule.target.kind === 'work' && rule.target.ticketId !== ticket.id) return { state: 'waiting', reason: 'review' }
      } catch (error) {
        if (error instanceof CoreError && error.code === 'SOURCE_NOT_AUTHORIZED') return { state: 'waiting', reason: 'review' }
        throw error
      }
    }
  }
  if (await isExecutionPaused(tx, { ...task, background: true })) return { state: 'waiting', reason: 'paused' }
  if (task.sourceInstanceId) {
    const key = JSON.stringify(['processing-state', task.sourceInstanceId])
    if ((await tx.get<{ paused: boolean }>('processing-state', key))?.paused) return { state: 'waiting', reason: 'paused' }
  }
  if (task.stage === 'preparation' && (task.ruleId || task.ruleRevision !== undefined || task.controlRevision !== undefined)) {
    const control = await tx.get<{ paused: boolean; revision: number }>('proactive-control', 'proactive-control')
    if (control?.paused) return { state: 'waiting', reason: 'paused' }
    if (task.controlRevision !== undefined && (control?.revision ?? 1) !== task.controlRevision) {
      return { state: 'waiting', reason: 'review' }
    }
    const rules = await tx.get<{ revision: number; rules: ProactiveRule[] }>('proactive-rule', 'proactive-rules')
    if (task.ruleRevision !== undefined && rules?.revision !== task.ruleRevision
      || task.ruleId && !rules?.rules?.some(rule => rule.id === task.ruleId && rule.enabled && rule.mode !== 'observe')) {
      return { state: 'waiting', reason: 'review' }
    }
  }
  if (task.cooldownUntil && task.cooldownUntil > now) return { state: 'waiting', reason: 'cooldown', resetAt: task.cooldownUntil }
}

async function currentScope(tx: AsyncTx, checkpoint: BackgroundCheckpoint) {
  if (checkpoint.ticketId && checkpoint.directionVersion !== undefined) {
    const ticket = await tx.get<Work['ticket']>('ticket', checkpoint.ticketId)
    if (!ticket || (ticket.directionVersion ?? 1) !== checkpoint.directionVersion) return false
  }
  for (const id of checkpoint.eventIds ?? []) {
    const event = await tx.get<SourceEvent>('source-event', id)
    if (!event || event.id !== id || checkpoint.sourceInstanceId && event.source.sourceInstanceId !== checkpoint.sourceInstanceId
      || !await isCurrentSourceEvent(tx, event)) return false
  }
  return true
}

function decision(checkpoint: BackgroundCheckpoint): BackgroundCheck {
  return { state: checkpoint.state, checkpoint, ...(checkpoint.state === 'downshift' ? { maxConcurrent: 1 } : {}) }
}

function samePressure(left: BackgroundPressure, right: BackgroundPressure) {
  return left.reason === right.reason && left.budgetId === right.budgetId && left.metric === right.metric && left.resetAt === right.resetAt
}

export class BackgroundBudget {
  private readonly context = new AsyncLocalStorage<BackgroundTask>()

  constructor(private readonly storage: Storage, private readonly instanceId: string,
    private readonly inspect: Inspect, private readonly now: () => number = Date.now) {}

  get current() { return this.context.getStore() }

  /** Bind only the background model operation. Concurrent direct requests keep their own lane. */
  run<T>(task: BackgroundTask, operation: () => T): T {
    return this.context.run(taskOf(task), operation)
  }

  private requireInstance(tx: AsyncTx) {
    if (tx.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This background task belongs to another Instance.')
  }

  check(task: BackgroundTask) {
    return commandTransaction(this.storage, this.instanceId, tx => this.checkIn(tx, task))
  }

  async checkIn(tx: AsyncTx, input: BackgroundTask): Promise<BackgroundCheck> {
    this.requireInstance(tx)
    const task = taskOf(input)
    const { pressure, scope } = await this.inspect(tx, task)
    return this.recordIn(tx, task, scope, pressure)
  }

  async wasInterruptedIn(tx: AsyncTx, task: BackgroundTask): Promise<boolean> {
    this.requireInstance(tx)
    return (await tx.get<Claim>(kind, `claim:${reference(task)}`))?.interrupted === true
  }

  async finishWorkerIn(tx: AsyncTx, task: BackgroundTask) {
    this.requireInstance(tx)
    const ref = reference(task)
    await tx.remove(kind, `active:${ref}`)
    await tx.remove(kind, `claim:${ref}`)
  }

  async completeIn(tx: AsyncTx, task: Pick<BackgroundCheckpoint, 'id' | 'stage' | 'revision'>, reservationId: string) {
    this.requireInstance(tx)
    const key = `active:${reference(task)}`
    const current = await tx.get<BackgroundCheckpoint>(kind, key)
    if (current?.state === 'downshift' && current.revision === task.revision && current.reservationId === reservationId) {
      await tx.remove(kind, key)
    }
  }

  /** Called in the reservation transaction, before an attempt is sent or the rejection is returned. */
  async recordIn(tx: AsyncTx, input: BackgroundTask, scope: UsageBudgetScope | UsageBudgetRequest,
    pressure: BackgroundPressure | undefined): Promise<BackgroundCheck> {
    this.requireInstance(tx)
    const request = 'requestId' in scope ? scope : undefined
    const task = scoped(input, scope)
    const ref = reference(task)
    const existing = await tx.get<BackgroundCheckpoint>(kind, `active:${ref}`)
    if (existing) {
      checkIdentity(existing, task)
      // Replenishment alone cannot bypass the atomic revalidation and queue handoff.
      if (existing.state === 'waiting') return decision(existing)
    }
    const condition = await holdReason(tx, task, this.now()) ?? pressure
    if (!condition) {
      if (existing && !existing.reservationId) await tx.remove(kind, `active:${ref}`)
      return { state: 'ready' }
    }
    if (existing && !request && samePressure(existing, condition) && existing.nextStep === task.nextStep
      && canonicalJson(existing.evidence) === canonicalJson(task.evidence)) return decision(existing)
    const revision = existing?.revision ?? (await tx.get<Claim>(kind, `claim:${ref}`))?.revision ?? 0
    const checkpoint: BackgroundCheckpoint = { ...task, ...condition, instanceId: tx.instanceId,
      revision: revision + 1, updatedAt: this.now() }
    if (request) {
      const { provider, model, inputTokens, outputTokens, durationMs } = request
      checkpoint.estimate = { provider, model, inputTokens, outputTokens, durationMs }
      if (condition.state === 'downshift') checkpoint.reservationId = request.requestId
    }
    if (task.ticketId) {
      const ticket = await tx.get<Work['ticket']>('ticket', task.ticketId)
      if (ticket) checkpoint.directionVersion = ticket.directionVersion ?? 1
    }
    if (existing) await tx.replace(kind, `active:${ref}`, checkpoint)
    else await tx.insert(kind, `active:${ref}`, checkpoint)
    return decision(checkpoint)
  }

  private async activeIn(tx: AsyncTx) {
    this.requireInstance(tx)
    const active: BackgroundCheckpoint[] = []
    let after = 'active:'
    for (;;) {
      const page = await tx.scan<BackgroundCheckpoint>(kind, { after, limit: 100 })
      for (const { id, value } of page.items) {
        if (!id.startsWith('active:')) return active
        active.push(value)
      }
      if (!page.cursor) return active
      after = page.cursor
    }
  }

  async listIn(tx: AsyncTx) {
    return (await this.activeIn(tx)).map(checkpoint => {
      const { id, stage, state, reason, budgetId, metric, resetAt, evidence, nextStep, updatedAt, revision, projectId, ticketId } = checkpoint
      return { id, stage, state, reason, budgetId, metric, resetAt, evidence, nextStep, updatedAt, revision, projectId, ticketId }
    })
  }

  private async recheck(tx: AsyncTx, checkpoint: BackgroundCheckpoint, revalidate: Revalidate) {
    const blocked = await holdReason(tx, checkpoint, this.now())
    if (blocked) return blocked
    const review: BackgroundPressure = { state: 'waiting', reason: 'review' }
    try {
      const { scope, pressure } = await this.inspect(tx, checkpoint, checkpoint.estimate)
      checkIdentity(checkpoint, scoped(checkpoint, scope))
      if (pressure?.state === 'waiting') return pressure
    } catch (error) {
      if (error instanceof CoreError && error.code === 'IDENTITY_CONFLICT') return review
      throw error
    }
    if (!await currentScope(tx, checkpoint) || !await revalidate(tx, checkpoint)) return review
  }

  /** A durable queue write and the claim commit together. Neither callback may perform an external action. */
  async resume(revalidate: Revalidate, enqueue: Enqueue): Promise<number> {
    const active = await this.storage.transaction(this.instanceId, tx => this.activeIn(tx))
    let resumed = 0
    let failure: unknown
    for (const snapshot of active) {
      if (snapshot.state !== 'waiting') continue
      const ref = reference(snapshot)
      const wakeId = randomUUID()
      const claimed = await commandTransaction(this.storage, this.instanceId, async tx => {
        const prior = await tx.get<Claim>(kind, `claim:${ref}`)
        if (prior?.wakeId === wakeId) return true
        const key = `active:${ref}`
        const checkpoint = await tx.get<BackgroundCheckpoint>(kind, key)
        if (checkpoint?.state !== 'waiting' || checkpoint.revision !== snapshot.revision) return false
        const condition = await this.recheck(tx, checkpoint, revalidate)
        if (condition) {
          if (!samePressure(checkpoint, condition)) {
            const updated = { ...checkpoint, updatedAt: this.now() }
            delete updated.budgetId
            delete updated.metric
            delete updated.resetAt
            await tx.replace(kind, key, { ...updated, ...condition })
          }
          return false
        }
        await enqueue(tx, checkpoint)
        const claim: Claim = { revision: checkpoint.revision, wakeId,
          ...((prior?.interrupted || checkpoint.ticketId && checkpoint.estimate) ? { interrupted: true } : {}) }
        if (prior) await tx.replace(kind, `claim:${ref}`, claim)
        else await tx.insert(kind, `claim:${ref}`, claim)
        await tx.remove(kind, key)
        return true
      }).catch(error => {
        failure ??= error
        return false
      })
      if (claimed) resumed++
    }
    // Committed claims must wake their consumers even when another queue rolled back.
    if (!resumed && failure) throw failure
    return resumed
  }
}
