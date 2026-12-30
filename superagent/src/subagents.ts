import { randomUUID } from 'node:crypto'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { MessageId, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent, type SessionHeader, type TurnEndReason } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import { CoreError, identifier, type Work } from './model.js'
import type { Assignment } from './execution.js'
import type { AsyncTx, Storage } from './storage.js'
import { sessionUsage, type NativeTool, type SessionTokenUsage } from './native-sessions.js'
import type { UsageBudgets } from './usage-budgets.js'
import { estimateContextTokens } from './context-window.js'
import { BackgroundWork } from './background.js'
import type { RoleModel } from './config.js'

export type SubagentState = 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled' | 'unknown'
export type SubagentPhase = 'registered' | 'starting' | 'running' | 'cleanup' | 'settled'
export type SubagentCancelReason = 'human' | 'worker' | 'stop' | 'assignment-ended' | 'deadline'

export interface SubagentResult { text: string; truncated: boolean }

interface SubagentOutcome {
  state: 'completed' | 'failed' | 'cancelled'
  result?: SubagentResult
  reason?: string
  cancelReason?: SubagentCancelReason
}

interface SubagentEvidence {
  parentSessionId?: string
  cwd?: string
  tools?: string[]
  usage?: SessionTokenUsage
  deadlineAt?: number
  cleanupConfirmedAt?: number
  /** The original turn evidence stays separate while cleanup is pending or cancellation won. */
  outcome?: SubagentOutcome
}

/** One delegated subtask: a child Agent owned by the parent Worker's Assignment generation. */
export interface SubagentRecord extends SubagentEvidence {
  id: string
  ticketId: string
  assignmentId: string
  generation: string
  /** The Ticket Mandate the child acts under; it never receives a wider one. */
  mandateId: string
  environmentId: string
  sessionId: string
  messageId?: string
  configurationRevision?: number
  task: string
  state: SubagentState
  phase?: SubagentPhase
  startedAt: number
  runtimeToken: string
  finishedAt?: number
  result?: SubagentResult
  cancelReason?: SubagentCancelReason
  reason?: string
}

export interface SubagentView extends SubagentEvidence {
  id: string
  ticketId: string
  assignmentId: string
  generation: string
  mandateId: string
  environmentId: string
  configurationRevision?: number
  sessionId: string
  phase: SubagentPhase
  task: string
  state: SubagentState
  /** A completed, failed or cancelled child has finished; only `completed` succeeded. */
  settled: boolean
  succeeded: boolean
  startedAt: number
  finishedAt?: number
  result?: SubagentResult
  cancelReason?: SubagentCancelReason
  reason?: string
}

export interface SubagentReservation {
  id: string
  assignmentId: string
  generation: string
  mandateId: string
  environmentId: string
  state: SubagentState
}

export interface SubagentsOptions {
  /** Subagents allowed per Ticket at once. Defaults to 2. */
  maxPerTicket?: number
  /** How long one subagent may run before its declared deadline. Defaults to 10 minutes. */
  deadlineMs?: number
  /** Largest result kept from one subagent, in bytes. Defaults to 16384. */
  maxResultBytes?: number
  /** How long one child gets to confirm cancellation. Defaults to 5 s. */
  cleanupMs?: number
}

/** What a subagent is allowed to do: the parent's already-resolved world, never a fresh one. */
export interface SubagentScope {
  /** The parent Agent the child is registered under, from DSH's public ownership seam. */
  parent: Agent
  /** Absolute working directory of the Assignment Environment. */
  cwd: string
  environmentId: string
  /** The delegating Ticket's Mandate. */
  mandateId: string
  /** Tools that are safe to hand down. Router-only and delivery tools are never in this list. */
  tools: NativeTool[]
  model: RoleModel
  checkDestination?(toolResults: boolean): Promise<void>
  configurationRevision: number
  recordUse(sessionId: string): Promise<void>
  /** Revalidate delegated authority before launch and each native operation. */
  authorize(tx: AsyncTx): Promise<void>
  /** Re-checks, before every child tool call, that this subtask is still the live one. */
  guard(): Promise<void>
}

export interface SubagentStart {
  /** Caller-generated stable identity, so a rolled-back start can be abandoned by id. */
  id: string
  ticketId: string
  assignmentId: string
  generation: string
  mandateId: string
  task: string
  scope: SubagentScope
}

export interface SubagentHandlers {
  settled?(record: SubagentRecord): void
  deadline?(record: SubagentRecord): void
  /** Product hosts can enqueue the original Worker's relay in the settlement transaction. */
  settledIn?(tx: AsyncTx, record: SubagentRecord): Promise<void>
}

const prefix = (ticketId: string) => JSON.stringify(['subagent', ticketId])
const key = (ticketId: string, id: string) => `${prefix(ticketId)}:${id}`
const historyKey = (ticketId: string) => JSON.stringify(['subagent-history', ticketId])
interface SubagentHistory { ticketId: string; ids: string[]; activeCount?: number }
const settledStates: SubagentState[] = ['completed', 'failed', 'cancelled']

interface LiveChild {
  record: SubagentRecord & { messageId: string; deadlineAt: number }
  scope: SubagentScope
  handle?: AgentHandle
  run?: Promise<void>
  timer?: ReturnType<typeof setTimeout>
  stopping?: boolean
  cleaned?: boolean
  awaitingStop?: boolean
}

/**
 * Delegated subtasks run under the Worker's initiator scope with durable Session lineage.
 * A child's tools are the parent's restricted work tools, its directory is the
 * parent's bound Environment, and it is disposed (never left running) when its Assignment ends or the Ticket stops.
 */
export class Subagents {
  readonly maxPerTicket: number
  private budgets: UsageBudgets | undefined
  configureBudgets(budgets: UsageBudgets) { this.budgets = budgets }

  readonly deadlineMs: number
  readonly maxResultBytes: number
  readonly cleanupMs: number
  /** Subtasks one Ticket may report at once; older records stay in the store as evidence. */
  readonly maxRecords = 100
  private readonly running = new Map<string, LiveChild>()
  private closed = false
  private readonly index: BackgroundWork
  private handlers: SubagentHandlers | undefined
  constructor(private readonly context: Context, private readonly storage: Storage, private readonly instanceId: string,
    private readonly runtimeToken: string, options: SubagentsOptions = {}, private readonly now: () => number = Date.now) {
    this.maxPerTicket = options.maxPerTicket ?? 2
    this.deadlineMs = options.deadlineMs ?? 600000
    this.maxResultBytes = options.maxResultBytes ?? 16384
    this.cleanupMs = options.cleanupMs ?? 5000
    if (!Number.isInteger(this.maxPerTicket) || this.maxPerTicket < 1 || this.maxPerTicket > 8) throw new CoreError('INVALID_CONFIG', 'Invalid subagent budget.')
    if (!Number.isInteger(this.deadlineMs) || this.deadlineMs < 1000 || this.deadlineMs > 3600000) throw new CoreError('INVALID_CONFIG', 'Invalid subagent deadline.')
    if (!Number.isInteger(this.maxResultBytes) || this.maxResultBytes < 256 || this.maxResultBytes > 262144) throw new CoreError('INVALID_CONFIG', 'Invalid subagent result budget.')
    if (!Number.isInteger(this.cleanupMs) || this.cleanupMs < 100 || this.cleanupMs > 30000) throw new CoreError('INVALID_CONFIG', 'Invalid subagent cleanup budget.')
    this.index = new BackgroundWork('subagent', async (tx, request) => {
      const record = await tx.get<SubagentRecord>('subagent', key(request.ticketId, request.id))
      return record === undefined ? undefined : isActive(record.state)
    })
  }

  setHandlers(handlers: SubagentHandlers) { this.handlers = handlers }

  /** The budget and registration share the same transaction, including older unconfirmed children. */
  async start(tx: AsyncTx, request: SubagentStart): Promise<SubagentRecord> {
    const { scope, ticketId, assignmentId, generation, mandateId, id } = request
    identifier(ticketId, 'ticketId'); identifier(assignmentId, 'assignmentId'); identifier(id, 'subagentId')
    if (!request.task.trim() || Buffer.byteLength(request.task) > 16384) throw new CoreError('INVALID_INPUT', 'A subtask needs bounded nonempty text.')
    if (this.closed) throw new CoreError('RUNTIME_CLOSED', 'The child Agent runtime is shutting down.')
    if (this.running.has(id)) throw new CoreError('IDENTITY_CONFLICT', 'This child Agent already has an owner.')
    const header = scope.parent.session.header
    if ((header.delegationDepth ?? 0) > 0 || header.origin === 'subagent' || scope.tools.some(tool => tool.name === 'delegate_subagent')) {
      throw new CoreError('SUBAGENT_DEPTH', 'Only a Worker may delegate a direct subtask.')
    }
    if (mandateId !== scope.mandateId) throw new CoreError('MANDATE_CHANGED', 'The subtask must inherit the current Mandate.')
    if ((await this.activeIn(tx, ticketId)).length >= this.maxPerTicket) throw new CoreError('SUBAGENT_BUDGET', 'This Ticket already runs its declared number of subagents.')
    await scope.authorize(tx)
    const startedAt = this.now()
    const record: LiveChild['record'] = {
      id, ticketId, assignmentId, generation, mandateId, environmentId: scope.environmentId,
      sessionId: 'subagent-' + randomUUID(), messageId: randomUUID(), parentSessionId: scope.parent.id,
      cwd: scope.cwd, tools: scope.tools.map(tool => tool.name), configurationRevision: scope.configurationRevision,
      task: request.task, state: 'running', phase: 'registered', startedAt, deadlineAt: startedAt + this.deadlineMs,
      runtimeToken: this.runtimeToken,
    }
    if (!await this.belongsToWorker(tx, record)) throw new CoreError('STALE_ASSIGNMENT', 'The delegating Worker has changed.')
    await tx.insert('subagent', key(ticketId, id), record)
    await this.index.add(tx, ticketId, { id, assignmentId })
    await this.remember(tx, ticketId, id)
    this.running.set(id, { record: structuredClone(record), scope: { ...scope, tools: [...scope.tools], model: { ...scope.model } } })
    return record
  }

  /** A committed registration can be attached once. Only drive owns the native handle and its disposal. */
  attach(record: SubagentRecord, scope: SubagentScope) {
    const entry = this.running.get(record.id)
    if (!entry || entry.run || entry.stopping || this.closed || entry.record.sessionId !== record.sessionId) return
    if (scope.parent !== entry.scope.parent) throw new CoreError('STALE_ASSIGNMENT', 'The child must attach under the original Worker.')
    const remaining = entry.record.deadlineAt - this.now()
    entry.timer = setTimeout(() => { void this.expire(entry).catch(() => this.cancel(entry)) }, Math.max(0, remaining))
    entry.timer.unref()
    entry.run = this.drive(entry).catch(() => {
      // A failed persistence or cleanup operation leaves the durable child reserved for reconciliation.
    }).finally(() => {
      clearTimeout(entry.timer)
      if (!entry.awaitingStop) this.running.delete(record.id)
    })
  }

  abandon(id: string) {
    if (!this.running.get(id)?.run) this.running.delete(id)
  }

  async get(tx: AsyncTx, ticketId: string, id: string): Promise<SubagentRecord | undefined> {
    const record = await tx.get<SubagentRecord>('subagent', key(ticketId, id))
    return record && this.reconcile(tx, record)
  }

  /** Status, cancellation and automatic delivery share the same ownership check. */
  async getForWorker(tx: AsyncTx, assignment: Assignment, id: string, delivery = false) {
    const record = await this.get(tx, assignment.ticketId, id)
    if (!record || record.assignmentId !== assignment.id || record.generation !== assignment.generation
      || delivery && !canReturn(record) || !await this.belongsToWorker(tx, record)) return undefined
    return record
  }

  async list(ticketId: string): Promise<SubagentView[]> {
    return this.storage.transaction(this.instanceId, async tx => (await this.listIn(tx, ticketId)).map(record => this.viewOf(record)))
  }

  /** Reads the durable record as a view; the public query and the conversation projection share one shape. */
  async view(ticketId: string, id: string): Promise<SubagentView> {
    const record = await this.storage.transaction(this.instanceId, tx => this.get(tx, ticketId, id))
    if (!record) throw new CoreError('NOT_FOUND', 'The subagent does not belong to this Ticket.')
    return this.viewOf(record)
  }

  async hasActive(tx: AsyncTx, ticketId: string, assignmentId?: string) {
    return (await this.activeIn(tx, ticketId, assignmentId)).length > 0
  }

  async reservations(tx: AsyncTx, ticketId: string, assignmentId?: string): Promise<SubagentReservation[]> {
    return (await this.activeIn(tx, ticketId, assignmentId)).map(record => ({
      id: record.id, assignmentId: record.assignmentId, generation: record.generation,
      mandateId: record.mandateId, environmentId: record.environmentId, state: record.state,
    }))
  }

  async requestCancel(tx: AsyncTx, request: { ticketId: string; id: string; reason: SubagentCancelReason; assignment?: Assignment }) {
    const record = request.assignment ? await this.getForWorker(tx, request.assignment, request.id)
      : await this.get(tx, request.ticketId, request.id)
    if (!record || record.ticketId !== request.ticketId) throw new CoreError('NOT_FOUND', 'The subagent does not belong to this Ticket.')
    return this.cancelIn(tx, record, request.reason)
  }

  private async cancelIn(tx: AsyncTx, record: SubagentRecord, reason: SubagentCancelReason) {
    if (!isActive(record.state) || record.cancelReason) return record
    const cancelling: SubagentRecord = { ...record, state: 'cancelling', cancelReason: reason }
    await tx.replace('subagent', key(record.ticketId, record.id), cancelling)
    return cancelling
  }

  async confirmCancelled(tx: AsyncTx, request: { ticketId: string; id: string }) {
    const record = await tx.get<SubagentRecord>('subagent', key(request.ticketId, request.id))
    if (!record || !isActive(record.state) || !record.cancelReason) return record
    const entry = this.running.get(record.id)
    if (entry?.cleaned && entry.record.sessionId === record.sessionId) return this.finish(tx, record)
    return this.reconcile(tx, record)
  }

  async markUnconfirmed(tx: AsyncTx, request: { ticketId: string; id: string }) {
    const record = await tx.get<SubagentRecord>('subagent', key(request.ticketId, request.id))
    if (!record || record.state !== 'cancelling') return record
    return this.unknown(tx, record, 'The cancellation was requested, but the child Agent has not confirmed cleanup.')
  }

  async requestCancelTicket(tx: AsyncTx, request: { ticketId: string; reason: SubagentCancelReason; assignmentId?: string }) {
    const active = await this.activeIn(tx, request.ticketId, request.assignmentId)
    for (const record of active) await this.cancelIn(tx, record, request.reason)
    return active.map(record => record.id)
  }

  async requestCancelAssignment(tx: AsyncTx, request: { ticketId: string; assignmentId: string; reason: SubagentCancelReason }) {
    return this.requestCancelTicket(tx, request)
  }

  private cancel(entry: LiveChild) {
    if (entry.stopping) return
    entry.stopping = true
    clearTimeout(entry.timer)
    if (!entry.run) entry.cleaned = true
    try { entry.handle?.agent.cancel({ kind: this.closed ? 'disposed' : 'parent' }) }
    catch { /* Only the owner's cleanup promise can prove that the child stopped. */ }
  }

  /** The timeout bounds the caller's wait, never the lifetime of the claim or the cleanup operation. */
  async stopChildren(ids: string[]): Promise<string[]> {
    const stopped: string[] = []
    const deadline = AbortSignal.timeout(this.cleanupMs)
    await Promise.all([...new Set(ids)].map(async id => {
      const entry = this.running.get(id)
      if (!entry) return
      this.cancel(entry)
      if (entry.run) await withTimeout(entry.run, deadline)
      if (entry.cleaned) stopped.push(id)
    }))
    return stopped
  }

  async finishStopped(ids: string[]) {
    for (const id of ids) {
      const entry = this.running.get(id)
      if (!entry) continue
      entry.awaitingStop = false
      if (entry.cleaned) this.running.delete(id)
    }
  }

  async shutdown() {
    this.closed = true
    const ids = [...this.running.keys()]
    await this.stopChildren(ids)
    await this.finishStopped(ids)
  }

  private async expire(entry: LiveChild) {
    const { ticketId, id } = entry.record
    const current = await this.storage.transaction(this.instanceId, tx => this.requestCancel(tx, { ticketId, id, reason: 'deadline' }))
    if (!isActive(current.state) || current.cancelReason !== 'deadline') return
    const stopped = await this.stopChildren([id])
    try {
      await this.storage.transaction(this.instanceId, tx => stopped.length
        ? this.confirmCancelled(tx, { ticketId, id }) : this.markUnconfirmed(tx, { ticketId, id }))
    } finally { await this.finishStopped([id]) }
  }

  private async advance(entry: LiveChild, scope: SubagentScope, phase: 'starting' | 'running') {
    const { record } = entry
    return this.storage.transaction(this.instanceId, async tx => {
      const current = await tx.get<SubagentRecord>('subagent', key(record.ticketId, record.id))
      if (!current || current.state !== 'running' || current.runtimeToken !== this.runtimeToken
        || current.sessionId !== record.sessionId || current.phase !== (phase === 'starting' ? 'registered' : 'starting')) return false
      await scope.authorize(tx)
      if (!await this.belongsToWorker(tx, current)) throw new CoreError('STALE_ASSIGNMENT', 'The delegating Worker has changed.')
      if (this.now() >= record.deadlineAt) {
        await this.requestCancel(tx, { ticketId: record.ticketId, id: record.id, reason: 'deadline' })
        return false
      }
      if (this.closed || entry.stopping) return false
      return tx.replace('subagent', key(record.ticketId, record.id), { ...current, phase })
    })
  }

  private async drive(entry: LiveChild) {
    const { record, scope } = entry
    const { ticketId, id, sessionId } = record
    let reservation: { id: string; offset: number; started: number } | undefined
    const settleBudget = async () => {
      if (!reservation) return
      const events = entry.handle!.agent.session.snapshotEvents().slice(reservation.offset)
      await this.budgets!.settle(reservation.id, sessionUsage(events), Math.max(0, Date.now() - reservation.started))
      reservation = undefined
    }
    const guard = async () => {
      await scope.guard()
      await this.storage.transaction(this.instanceId, async tx => {
        const live = await tx.get<SubagentRecord>('subagent', key(ticketId, id))
        if (live?.state !== 'running' || live.sessionId !== sessionId || !await this.belongsToWorker(tx, live)) {
          throw new CoreError('STALE_ASSIGNMENT', 'The subtask no longer belongs to the active Worker.')
        }
        await scope.authorize(tx)
      })
      if (entry.stopping || this.closed || this.now() >= record.deadlineAt) {
        throw new CoreError('SUBAGENT_CANCELLED', 'This child Agent can no longer start work.')
      }
    }
    let outcome: SubagentOutcome | undefined
    let sent = false
    try {
      if (!await this.advance(entry, scope, 'starting') || entry.stopping) return
      entry.handle = await this.context.agents.withInitiator(scope.parent, () => this.context.agents.create({
        sessionId: SessionId(sessionId),
        meta: { cwd: scope.cwd, origin: 'subagent', delegationDepth: 1, parentSession: scope.parent.id },
        agentOptions: { provider: scope.model.provider, model: scope.model.model,
          ...(scope.model.effort ? { reasoningEffort: ReasoningEffortId(scope.model.effort) } : {}) },
        setup: scoped => {
          scoped.on('llm/stream', async function* (options, next) {
            if (options.sessionId !== sessionId || options.purpose) return yield* next()
            if (options.provider !== scope.model.provider || options.model !== scope.model.model) {
              throw new CoreError('CONTEXT_MODEL_CHANGED', 'The child must use the delegating Worker model.')
            }
            await guard()
            await scope.checkDestination?.(options.messages.some(message => message.role === 'tool'))
            yield* next()
          })
          scoped.on('agent/request', async ({ agent }, next) => {
            await settleBudget()
            await guard()
            if (this.budgets) {
              const events = agent.session.snapshotEvents()
              const budgetId = await this.budgets.reserve({ requestId: randomUUID(), messageId: record.messageId, sessionId,
                role: 'subagent', purpose: 'delegation', lane: 'foreground', ticketId,
                afterSeq: Number(events.at(-1)?.seq ?? -1), provider: scope.model.provider, model: scope.model.model,
                durationMs: Math.max(1, record.deadlineAt - this.now()),
                inputTokens: estimateContextTokens(JSON.stringify([record.task, events, scope.tools])), outputTokens: 4096 })
              if (budgetId) reservation = { id: budgetId, offset: events.length, started: Date.now() }
              await guard()
            }
            return next()
          })
          scoped.tools.restrict({ allow: [] })
          for (const tool of scope.tools) scoped.tools.register(defineChildTool(tool, guard))
          scoped.systemPrompt.section({ name: 'superagent-subagent', order: 0, text: 'You are a delegated subtask of one Worker. Do the subtask, report what you did in plain text, and do not deliver results, ask a human or delegate further. Your working directory and tools are the Worker’s own.' })
        },
      }))
      if (entry.stopping) return
      await guard()
      await scope.recordUse(sessionId)
      if (!await this.advance(entry, scope, 'running') || entry.stopping) return
      const { agent } = entry.handle
      agent.followup({ id: MessageId(record.messageId), role: 'user', content: [{ type: 'text', text: record.task }], source: { kind: 'user' } })
      sent = true
      await agent.whenIdle()
      if (await this.context.sessions.flush(agent.session)) {
        outcome = childTurn(record, agent.session.snapshotEvents(), this.maxResultBytes)
      }
    } catch (error) {
      if (!sent) outcome = { state: 'failed', reason: error instanceof CoreError ? error.message : 'The child Agent could not start its subtask.' }
    } finally {
      clearTimeout(entry.timer)
      await settleBudget().catch(() => { /* Usage recovery retains the original message identity. */ })
      try {
        const usage = entry.handle && sessionUsage(entry.handle.agent.session.snapshotEvents())
        await this.storage.transaction(this.instanceId, async tx => {
          const current = await tx.get<SubagentRecord>('subagent', key(ticketId, id))
          if (!current || !isActive(current.state) || current.sessionId !== sessionId) return
          const deadline = !current.cancelReason && this.now() >= record.deadlineAt
          const pending: SubagentRecord = { ...current, phase: 'cleanup', state: current.cancelReason ? current.state : 'unknown',
            ...(deadline ? { cancelReason: 'deadline' as const } : {}),
            ...(outcome ? { outcome } : {}), ...(usage ? { usage } : {}), reason: 'The child Agent has not confirmed cleanup.' }
          await tx.replace('subagent', key(ticketId, id), pending)
        })
      } finally {
        await entry.handle?.dispose()
        entry.cleaned = true
      }
      const settled = await this.storage.transaction(this.instanceId, async tx => {
        const current = await tx.get<SubagentRecord>('subagent', key(ticketId, id))
        if (!current || !isActive(current.state) || current.sessionId !== sessionId) return
        if (!current.outcome && !current.cancelReason) return this.unknown(tx, current, 'No durable child turn outcome was confirmed.')
        // The stop transaction can commit just before the original turn drains, ahead of stopChildren().
        entry.awaitingStop = Boolean(current.cancelReason && current.cancelReason !== 'deadline' && !entry.stopping)
        return this.finish(tx, current)
      })
      if (settled && !this.handlers?.settledIn && !this.closed && canReturn(settled)
        && await this.storage.transaction(this.instanceId, tx => this.belongsToWorker(tx, settled))) {
        if (settled.cancelReason === 'deadline') this.handlers?.deadline?.(settled)
        else this.handlers?.settled?.(settled)
      }
    }
  }

  private async unknown(tx: AsyncTx, record: SubagentRecord, reason: string) {
    if (record.state === 'unknown' && record.reason === reason && record.finishedAt === undefined) return record
    const pending: SubagentRecord = { ...record, state: 'unknown', reason }
    delete pending.finishedAt
    await tx.replace('subagent', key(record.ticketId, record.id), pending)
    return pending
  }

  private async finish(tx: AsyncTx, record: SubagentRecord) {
    const now = this.now()
    const final: SubagentRecord = { ...record, phase: 'settled', finishedAt: now, cleanupConfirmedAt: now }
    delete final.reason
    delete final.result
    if (record.cancelReason || record.state === 'cancelling') {
      final.state = 'cancelled'
    } else if (record.outcome) {
      Object.assign(final, record.outcome)
      delete final.outcome
    } else {
      throw new CoreError('INCOMPLETE_STATE', 'The child has no confirmed outcome.')
    }
    await tx.replace('subagent', key(record.ticketId, record.id), final)
    await this.index.remove(tx, record.ticketId, record.id)
    const history = await tx.get<SubagentHistory>('background', historyKey(record.ticketId))
    if (history?.activeCount) {
      await tx.replace('background', historyKey(record.ticketId), { ...history, activeCount: history.activeCount - 1 })
    }
    if (this.handlers?.settledIn && canReturn(final) && await this.belongsToWorker(tx, final)) {
      await this.handlers.settledIn(tx, final)
    }
    return final
  }

  /** Only the original Worker can consume the result, including when a relay is replayed. */
  private async belongsToWorker(tx: AsyncTx, record: SubagentRecord) {
    const current = await tx.get<Assignment>('assignment', record.ticketId)
    const ticket = await tx.get<Work['ticket']>('ticket', record.ticketId)
    return current?.state === 'running' && current.id === record.assignmentId && current.generation === record.generation
      && (!record.parentSessionId || current.sessionId === record.parentSessionId)
      && current.environment?.id === record.environmentId && ticket?.state === 'open' && !ticket.constraint
      && ticket.mandateId === record.mandateId
  }

  private async reconcile(tx: AsyncTx, record: SubagentRecord): Promise<SubagentRecord> {
    if (!isActive(record.state)) return record
    if (record.runtimeToken === this.runtimeToken && this.running.get(record.id)?.record.sessionId === record.sessionId) return record
    // The starting phase commits before the first native create. A registered child cannot have a writer.
    if (record.phase === 'registered') {
      return this.finish(tx, { ...record, outcome: { state: 'failed', reason: 'The Host stopped before starting the child Agent.' } })
    }
    // Older records predate parentSessionId. Recover that identity from the original Assignment if retained.
    if (!record.parentSessionId) {
      const current = await tx.get<Assignment>('assignment', record.ticketId)
      const assignment = current?.id === record.assignmentId ? current : await tx.get<Assignment>('assignment-history',
        JSON.stringify(['assignment-history', record.ticketId]) + ':' + record.assignmentId)
      if (assignment?.generation === record.generation && assignment.sessionId) record = { ...record, parentSessionId: assignment.sessionId }
    }
    const owner = this.context.agents?.get(SessionId(record.sessionId))
    if (owner?.status === 'running' && record.phase !== 'cleanup' && matchesChild(record, owner.session.header)) {
      const state = record.cancelReason ? 'cancelling' : 'running'
      const live: SubagentRecord = { ...record, state, usage: sessionUsage(owner.session.snapshotEvents()) }
      delete live.finishedAt
      delete live.reason
      if (record.state !== state || record.finishedAt !== undefined) await tx.replace('subagent', key(record.ticketId, record.id), live)
      return live
    }
    const evidence = !owner && await this.persistedOutcome(record)
    if (evidence) return this.finish(tx, { ...record, ...evidence })
    return this.unknown(tx, record, record.cancelReason
      ? 'Cancellation is pending confirmation of the original child Session and its cleanup.'
      : 'The child Session has no verified turn outcome and cleanup receipt.')
  }

  private async persistedOutcome(record: SubagentRecord) {
    try {
      const persistence = this.context.get('sessionPersistence')
      if (!persistence) return
      const id = SessionId(record.sessionId)
      const signal = AbortSignal.timeout(this.cleanupMs)
      const metadata = await persistence.stat(id, { signal })
      if (!metadata || metadata.formatStatus === 'migration-required') return
      if (!matchesChild(record, metadata.header)) return
      // A read handle can see turn/end while the old writer is still draining. Take and release exclusive
      // ownership without resuming the Agent or manufacturing an interrupted turn.
      await using handle = await persistence.open(id, 'write', { signal })
      if (handle.access !== 'write' || !matchesChild(record, handle.header)) return
      const { events } = await handle.read(0, undefined, { signal })
      if ((record.phase === 'starting' || record.phase === 'cleanup' && record.cancelReason) && events.length === 0) {
        return { outcome: { state: 'failed' as const, reason: 'The Host stopped before dispatching the child turn.' } }
      }
      const outcome = childTurn(record, events, this.maxResultBytes)
      if (outcome) return { outcome, usage: sessionUsage(events) }
    } catch { /* A busy writer, unavailable provider or failed close is not cleanup evidence. */ }
  }

  /** Recheck outstanding children on Host startup even when no one opens their work cards. */
  async recover(sourceInstanceId?: string) {
    let after: string | undefined
    do {
      const page = await this.storage.transaction(this.instanceId, tx =>
        tx.scan<SubagentRecord>('subagent', { limit: 100, ...(after ? { after } : {}) }))
      for (const { value } of page.items) {
        if (!isActive(value.state)) continue
        await this.storage.transaction(this.instanceId, async tx => {
          if (sourceInstanceId) {
            const ticket = await tx.get<Work['ticket']>('ticket', value.ticketId)
            const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
            if (trigger?.source.sourceInstanceId !== sourceInstanceId) return
          }
          await this.get(tx, value.ticketId, value.id)
        })
      }
      after = page.cursor
    } while (after && !this.closed)
  }

  /** Older Hosts dropped unknown children from the background index. Repair the full Ticket once,
   * before using either its concurrency budget or its bounded history. */
  private async historyIn(tx: AsyncTx, ticketId: string, activeCount?: number) {
    const history = await tx.get<SubagentHistory>('background', historyKey(ticketId))
    if (history?.activeCount !== undefined && (activeCount === undefined || history.activeCount === activeCount)) return history
    const items = await this.scanIn(tx, ticketId)
    const active = items.filter(item => isActive(item.state))
    for (const item of active) await this.index.add(tx, ticketId, item)
    const ids = items.sort(byStart).slice(-this.maxRecords).map(item => item.id)
    const next = { ticketId, ids, activeCount: active.length }
    if (history) await tx.replace('background', historyKey(ticketId), next)
    else await tx.insert('background', historyKey(ticketId), next)
    return next
  }

  private async activeIn(tx: AsyncTx, ticketId: string, assignmentId?: string) {
    let entries = await this.index.active(tx, ticketId)
    const history = await this.historyIn(tx, ticketId, entries.length)
    if (history.activeCount !== entries.length) entries = await this.index.active(tx, ticketId)
    const records: SubagentRecord[] = []
    for (const entry of entries) {
      if (assignmentId !== undefined && entry.assignmentId !== assignmentId) continue
      const current = await this.get(tx, ticketId, entry.id)
      if (current && isActive(current.state)) records.push(current)
    }
    return records
  }

  /** Handoff callers also use this projection. An active child must survive history rotation. */
  async listIn(tx: AsyncTx, ticketId: string) {
    const active = await this.activeIn(tx, ticketId)
    const history = await this.historyIn(tx, ticketId)
    const records = [...active]
    const included = new Set(active.map(record => record.id))
    for (const id of [...history.ids].reverse()) {
      if (records.length >= this.maxRecords) break
      if (included.has(id)) continue
      const record = await this.get(tx, ticketId, id)
      if (record) records.push(record)
    }
    return records.sort(byStart)
  }

  private async scanIn(tx: AsyncTx, ticketId: string) {
    const items: SubagentRecord[] = []
    const recordPrefix = `${prefix(ticketId)}:`
    let cursor = recordPrefix
    for (;;) {
      const page = await tx.scan<SubagentRecord>('subagent', { limit: 100, after: cursor })
      for (const item of page.items) {
        // The cursor is a lower bound, not a prefix filter; another Ticket's key can sort inside this range.
        if (!item.id.startsWith(recordPrefix)) continue
        items.push(item.value)
      }
      if (!page.cursor || !page.cursor.startsWith(recordPrefix)) break
      cursor = page.cursor
    }
    return items
  }

  private async remember(tx: AsyncTx, ticketId: string, id: string) {
    const history = await this.historyIn(tx, ticketId)
    await tx.replace('background', historyKey(ticketId), { ...history, activeCount: (history.activeCount ?? 0) + 1,
      ids: [...history.ids, id].slice(-this.maxRecords) })
  }

  private viewOf(record: SubagentRecord): SubagentView {
    const handle = this.running.get(record.id)?.handle
    const usage = record.usage ?? (handle?.agent.id === record.sessionId ? sessionUsage(handle.agent.session.snapshotEvents()) : undefined)
    return { id: record.id, ticketId: record.ticketId, assignmentId: record.assignmentId, generation: record.generation,
      mandateId: record.mandateId, ...(record.configurationRevision === undefined ? {} : { configurationRevision: record.configurationRevision }), sessionId: record.sessionId,
      phase: record.phase ?? (isActive(record.state) ? 'running' : 'settled'), environmentId: record.environmentId,
      ...(record.cwd ? { cwd: record.cwd } : {}), ...(record.tools ? { tools: record.tools } : {}),
      ...(record.parentSessionId ? { parentSessionId: record.parentSessionId } : {}),
      ...(usage ? { usage } : {}), ...(record.outcome ? { outcome: record.outcome } : {}),
      ...(record.deadlineAt === undefined ? {} : { deadlineAt: record.deadlineAt }),
      ...(record.cleanupConfirmedAt === undefined ? {} : { cleanupConfirmedAt: record.cleanupConfirmedAt }),
      task: record.task, state: record.state,
      settled: settledStates.includes(record.state), succeeded: record.state === 'completed',
      startedAt: record.startedAt, ...(record.finishedAt === undefined ? {} : { finishedAt: record.finishedAt }),
      ...(record.result ? { result: record.result } : {}), ...(record.cancelReason ? { cancelReason: record.cancelReason } : {}),
      ...(record.reason ? { reason: record.reason } : {}) }
  }
}

function isActive(state: SubagentState) {
  return state === 'running' || state === 'cancelling' || state === 'unknown'
}

function matchesChild(record: SubagentRecord, header: SessionHeader) {
  return header.id === record.sessionId && header.origin === 'subagent' && header.delegationDepth === 1 && !!header.parentSession
    && (!record.parentSessionId || header.parentSession === record.parentSessionId)
    && (!record.cwd || header.cwd === record.cwd)
}

function byStart(left: SubagentRecord, right: SubagentRecord) {
  return left.startedAt - right.startedAt || left.id.localeCompare(right.id)
}

function canReturn(record: SubagentRecord) {
  return record.state === 'completed' || record.state === 'failed'
    || record.state === 'cancelled' && record.cancelReason === 'deadline'
}

function withTimeout(promise: Promise<void>, deadline: AbortSignal) {
  let onAbort: () => void
  const expired = new Promise<void>(resolve => {
    onAbort = () => resolve()
    if (deadline.aborted) resolve()
    else deadline.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([promise, expired]).finally(() => deadline.removeEventListener('abort', onAbort))
}

/** DSH enters the turn before persisting the user message. A child owns just one input. */
function childTurn(record: SubagentRecord, events: readonly SessionEvent[], maxBytes: number): SubagentOutcome | undefined {
  const inputs = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')
  const input = inputs[0]
  if (inputs.length !== 1 || input?.type !== 'user/message') return
  if (record.messageId) {
    if (input.data.id !== record.messageId) return
  } else {
    // Legacy children had a unique Session but no saved message id. Never guess between multiple inputs.
    const [part] = input.data.content
    if (input.data.content.length !== 1 || part?.type !== 'text' || part.text !== record.task) return
  }
  const index = events.indexOf(input)
  const start = events.slice(0, index).findLast(event => event.type === 'turn/start' || event.type === 'turn/end')
  if (start?.type !== 'turn/start') return
  const texts: string[] = []
  for (let position = index + 1; position < events.length; position++) {
    const event = events[position]!
    if (event.type === 'turn/start') return
    if (event.type === 'assistant/message' && event.data.turn === start.data.turn) {
      for (const block of event.data.message.content) if (block.type === 'text' && block.text) texts.push(block.text)
    }
    if (event.type !== 'turn/end') continue
    if (event.data.turn !== start.data.turn || events.slice(position + 1).some(next => next.type === 'turn/start')) return
    const outcome = turnOutcome(event.data.reason)
    if (!outcome) return
    const bytes = Buffer.from(texts.join('\n'))
    const truncated = bytes.length > maxBytes
    let end = Math.min(bytes.length, maxBytes)
    while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--
    return { ...outcome, result: { text: bytes.toString('utf8', 0, end), truncated } }
  }
}

function turnOutcome(reason: TurnEndReason): SubagentOutcome | undefined {
  switch (reason?.kind) {
    case 'completed': return { state: 'completed' }
    case 'error': return { state: 'failed', reason: `The child turn ended with an error: ${reason.error.message}` }
    case 'max-tokens': return { state: 'failed', reason: 'The child turn reached an output-token limit.' }
    case 'blocked': return { state: 'failed', reason: 'The child turn was blocked.' }
    case 'interrupted': return { state: 'failed', reason: 'The child turn was interrupted by a restart.' }
    case 'aborted': return reason.reason.kind === 'user' || reason.reason.kind === 'parent' || reason.reason.kind === 'disposed'
      ? { state: 'cancelled', cancelReason: reason.reason.kind === 'user' ? 'human' : reason.reason.kind === 'parent' ? 'worker' : 'stop' }
      : { state: 'failed', reason: `The child turn was cancelled: ${reason.reason.kind}.` }
    default: return undefined
  }
}

/** Registers one inherited tool in the child's own scope through the public tool helper. */
function defineChildTool(tool: NativeTool, guard: () => Promise<void>) {
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (args, execution) => {
      // A child that was stopped, replaced or whose Assignment ended must not keep mutating the shared directory
      // just because its own turn has not unwound yet.
      await guard()
      execution.signal.throwIfAborted()
      return tool.execute(args as Record<string, string>, execution.signal)
    },
  })
}
