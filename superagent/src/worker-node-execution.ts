import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { commandTransaction } from './commands.js'
import type { RoleProfile } from './config.js'
import type { Assignment, ToolFact } from './execution.js'
import type { ExecutionSelectionView } from './execution-target.js'
import { isExecutionPaused } from './execution-pauses.js'
import { CoreError, identifier, type PathGrantOperation, type Work } from './model.js'
import type { NativeSessionRequest, NativeSessions, SessionTokenUsage } from './native-sessions.js'
import { digest } from './operation-approval.js'
import { operationBlockedIn } from './operation-receipts.js'
import { contextEndpoint, RoleContextAccess } from './role-context.js'
import type { AsyncTx, Storage } from './storage.js'
import type { UsageBudgets } from './usage-budgets.js'
import { applyWorkerProfile, selectedWorkerIn } from './worker-profiles.js'
import type { WorkerNodeBinding, WorkerNodes } from './worker-nodes.js'
import { workerNodeRun, type WorkerNodeEvent, type WorkerNodeReply, type WorkerNodeRun,
  type WorkerNodeSnapshot, type WorkerNodeStart } from './worker-node-protocol.js'

// Only the selected device's file tools and the original Ticket's control tools are exported.
const nodeTools = new Set(['read_file', 'write_file', 'glob', 'grep', 'run_command',
  'report_ready', 'report_status', 'ask_human', 'handback_input'])
const denied = () => new CoreError('ENVIRONMENT_DENIED', 'Verify the original Worker node and model authorization.')
const unknown = () => new CoreError('WORKER_NODE_UNCONFIRMED', 'Inspect the original node run before starting another Worker.')

export async function selectNodeForWork(storage: Storage, instanceId: string, nodes: WorkerNodes | undefined,
  trigger: Work['trigger'], selection: ExecutionSelectionView, worker: RoleProfile, requiredPermissions: PathGrantOperation[]) {
  const target = trigger.workerNode
  if (!target || !nodes || trigger.target !== 'remote-only' || trigger.source.sourceInstanceId !== 'product-desktop') throw denied()
  const profile = await storage.transaction(instanceId, async tx => {
    const link = await tx.get<{ workItemId: string }>('work-ticket', selection.ticketId)
    if (!link) throw denied()
    return (await selectedWorkerIn(tx, link.workItemId))?.profile
  })
  const role = profile ? applyWorkerProfile(worker, profile) : worker
  const eligible = selection.candidates.filter(row => row.eligible && row.kind === 'remote')
  const unsupported = profile?.model.mode === 'pool' || profile?.mcp.length || profile?.skills.length
    || profile?.agentPlugins?.length || role.skills.length
  const selected = unsupported ? { status: 'waiting' as const, reason: 'Choose a fixed Worker route with device tools only.' }
    : await nodes.select({ ...target, actorId: trigger.source.actorId, model: role.model,
      requiredPermissions: [...new Set([...requiredPermissions, ...profile?.requiredActions ?? []])],
      ...(trigger.workspace ? { projectId: trigger.workspace.projectId } : {}),
      environmentIds: eligible.map(row => row.id) })
  if (selected.status === 'waiting') {
    selection.status = 'waiting'
    selection.reason = selected.reason
    delete selection.selected
    for (const row of eligible) {
      row.eligible = false
      row.reasons.push(selected.reason)
    }
    return
  }
  const { node } = selected
  const candidate = eligible.find(row => row.id === node.environmentId && row.deviceId === node.deviceId
    && row.deviceIncarnation === node.deviceIncarnation && row.root === node.root)
  if (!candidate || trigger.expectedPairedAt !== undefined && trigger.expectedPairedAt !== node.pairedAt) throw denied()
  selection.selected = { id: node.environmentId, kind: 'remote', deviceId: node.deviceId, deviceIncarnation: node.deviceIncarnation,
    root: node.root, ...(candidate.version ? { version: candidate.version } : {}),
    ...(candidate.fingerprint ? { fingerprint: candidate.fingerprint } : {}) }
  return node
}

export function nodeSession(previous: Assignment | undefined) {
  return previous?.sessionId && !previous.nodeId ? previous.sessionId : 'worker-' + randomUUID()
}

export async function nodeBindingIn(tx: AsyncTx, assignment: Assignment) {
  const node = await tx.get<WorkerNodeBinding>('worker-node-event', 'binding:' + assignment.ticketId)
  if (!node || node.nodeId !== assignment.nodeId || node.instanceId !== tx.instanceId
    || assignment.environment?.id !== node.environmentId || assignment.environment.kind !== 'remote'
    || assignment.environment.deviceId !== node.deviceId || assignment.environment.deviceIncarnation !== node.deviceIncarnation
    || assignment.environment.root !== node.root) throw denied()
  return node
}

export interface RunRecord extends WorkerNodeRun {
  nodeId: string
  effectId: string
  inputId?: string
  state: 'starting' | WorkerNodeSnapshot['state']
  startedAt: number
  endedAt?: number
  physicalSessionId?: string
  pid?: number
  result?: WorkerNodeSnapshot['result']
  lastContact?: number
  lastEvent?: string
  lastEventId?: string
  failure?: string
}

export async function currentNodeRunIn(tx: AsyncTx, ticketId: string) {
  const id = await tx.get<string>('worker-node-event', 'active:' + ticketId)
  if (!id) return
  const run = await tx.get<RunRecord>('worker-node-run', id)
  if (!run || run.ticketId !== ticketId || run.runId !== id) throw unknown()
  return run
}

type Reply = Pick<WorkerNodeReply, 'value' | 'error'>
interface EventRecord { fingerprint: string; claim: string; reply?: Reply }
interface Attempt {
  id?: string
  at: number
  lane: 'foreground' | 'background'
  state: 'reserving' | 'reserved' | 'dispatched' | 'settle' | 'cancel'
  reservationEvent?: string
  dispatchEvent?: string
}
interface NodeTurn {
  assignment: Assignment
  effectId: string
  inputId?: string
  request: NativeSessionRequest
  toolFacts: ToolFact[]
  onToolResult?(): Promise<void>
  revalidateIn(tx: AsyncTx): Promise<void>
}

const isAccounting = (event: WorkerNodeEvent) => event.kind === 'settle' || event.kind === 'cancel'

function validateUsage(usage: SessionTokenUsage | undefined) {
  if (!usage) return
  if (usage.calls !== 1 || usage.reportedCalls !== 1 || ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens',
    'reasoningTokens', 'totalTokens'].some(key => {
    const count = usage[key as keyof SessionTokenUsage]
    return !Number.isSafeInteger(count) || count < 0
  })) throw new CoreError('INVALID_INPUT', 'Expected measured usage for one node model call.')
}

export class WorkerNodeExecution {
  private budgets?: UsageBudgets
  private readonly access: RoleContextAccess

  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly nodes: WorkerNodes,
    private readonly sessions: NativeSessions, private readonly epoch?: () => number | undefined) {
    this.access = new RoleContextAccess(storage, instanceId)
  }

  configureBudgets(budgets: UsageBudgets) { this.budgets = budgets }

  private get hostEpoch() { return String(this.epoch?.() ?? 0) }

  private async current(tx: AsyncTx, turn: NodeTurn, node: WorkerNodeBinding) {
    const { assignment, request } = turn
    const { ticketId } = assignment
    const active = await tx.get<Assignment>('assignment', ticketId)
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    if (active?.id !== assignment.id || active.generation !== assignment.generation || active.sessionId !== assignment.sessionId
      || active.nodeId !== node.nodeId || active.state !== 'running' || active.runtimeToken !== assignment.runtimeToken
      || ticket?.state !== 'open' || ticket.constraint?.kind === 'stopped' || request.signal?.aborted
      || await isExecutionPaused(tx, { ticketId }) || await operationBlockedIn(tx, ticketId)) throw denied()
    await this.nodes.assertCurrentIn(tx, node, true)
    await turn.revalidateIn(tx)
  }

  private async accounting(run: RunRecord, event: Extract<WorkerNodeEvent, {kind: 'reserve' | 'before-model' | 'cancel' | 'settle'}>,
    turn?: NodeTurn) {
    const requestId = event.kind === 'reserve' ? event.request.requestId : event.requestId
    identifier(requestId, 'node model request')
    const key = digest([run.runId, requestId])
    const attemptKey = 'attempt:' + key
    const read = () => this.storage.transaction(this.instanceId, tx => tx.get<Attempt>('worker-node-event', attemptKey))
    const previous = await read()
    const node = await this.storage.transaction(this.instanceId, tx => tx.get<WorkerNodeBinding>('worker-node-event', 'binding:' + run.ticketId))
    if (!node || node.nodeId !== run.nodeId) throw denied()
    if (event.kind === 'reserve') {
      const req = event.request
      if (!turn || req.ticketId !== run.ticketId || req.sessionId !== run.sessionId || req.role !== 'worker'
        || req.purpose !== 'execution' || req.provider !== node.model.provider || req.model !== node.model.model) throw denied()
      if (previous && previous.reservationEvent !== event.id) throw denied()
      if (previous?.state === 'reserved') return requestId
      if (previous && previous.state !== 'reserving') throw denied()
      const intent: Attempt = previous ?? { state: 'reserving', at: Date.now(), lane: turn.request.usageScope?.lane ?? 'foreground',
        reservationEvent: event.id }
      if (!previous) await this.storage.transaction(this.instanceId, tx => tx.insert('worker-node-event', attemptKey, intent))
      // The budget and the node journal share the same request ID. A replacement resumes this exact reservation.
      const id = await this.budgets?.reserve({ requestId: key, sessionId: run.sessionId, ticketId: run.ticketId,
        lane: intent.lane, role: 'worker', purpose: 'execution', provider: node.model.provider, model: node.model.model,
        inputTokens: req.inputTokens, outputTokens: req.outputTokens, durationMs: req.durationMs })
      await this.storage.transaction(this.instanceId, tx => tx.replace('worker-node-event', attemptKey,
        { ...intent, state: 'reserved', ...(id ? { id } : {}) }))
      return requestId
    }
    if (!previous) {
      if (event.kind === 'cancel') return
      throw unknown()
    }
    if (event.kind === 'before-model') {
      if (previous.state === 'dispatched' && previous.dispatchEvent === event.id) return
      if (!turn || previous.state !== 'reserved') throw denied()
      await turn.request.onBeforeModel?.(node.model)
      await this.storage.transaction(this.instanceId, tx => tx.replace('worker-node-event', attemptKey,
        { ...previous, state: 'dispatched', dispatchEvent: event.id }))
      return
    }
    if (previous.state === event.kind) return
    if (previous.state === 'cancel' || previous.state === 'settle') throw unknown()
    if (event.kind === 'cancel') {
      try { await this.budgets?.cancel(previous.state === 'reserving' ? key : previous.id) }
      catch (error) {
        if (previous.state !== 'reserving' || !(error instanceof CoreError) || error.code !== 'NOT_FOUND') throw error
      }
    } else {
      if (previous.state !== 'dispatched') throw unknown()
      validateUsage(event.usage)
      await this.budgets?.settle(previous.id, event.usage, event.durationMs)
    }
    await commandTransaction(this.storage, this.instanceId, async tx => {
      const current = await tx.get<Attempt>('worker-node-event', attemptKey)
      if (current?.state === event.kind) return
      if (current?.state !== previous.state) throw unknown()
      if (event.kind === 'settle') {
        const { runId, nodeId, ticketId, assignmentId, generation, sessionId } = run
        await tx.insert('worker-node-event', 'usage:' + key, { runId, nodeId, ticketId, assignmentId, generation, sessionId,
          requestId: key, at: previous.at, lane: previous.lane, purpose: 'execution', role: 'worker', ...node.model,
          durationMs: event.durationMs, ...(event.usage ? { usage: event.usage } : {}) })
      }
      await tx.replace('worker-node-event', attemptKey, { ...previous, state: event.kind })
    })
  }

  private async invoke(run: RunRecord, turn: NodeTurn, event: WorkerNodeEvent) {
    const { request } = turn
    switch (event.kind) {
      case 'collect': return request.stepInputs?.collect()
      case 'validate': return request.stepInputs?.validate()
      case 'delivered': return request.onDelivered?.()
      case 'requested': {
        if (event.receipt.sessionId !== run.sessionId || !Number.isSafeInteger(event.receipt.step)
          || !Number.isSafeInteger(event.receipt.turn)) throw denied()
        return request.stepInputs?.requested(event.receipt)
      }
      case 'persisted': {
        if (!Number.isSafeInteger(event.seq) || event.seq < 0) throw denied()
        return request.onMessagePersisted?.(event.seq)
      }
      case 'tool': {
        const tool = request.tools.find(item => item.name === event.name && nodeTools.has(item.name))
        if (!tool || !event.args || typeof event.args !== 'object' || Array.isArray(event.args)
          || Object.values(event.args).some(value => typeof value !== 'string')) throw denied()
        return tool.execute(event.args, request.signal ?? AbortSignal.timeout(this.sessions.timeoutMs))
      }
      default: return this.accounting(run, event, turn)
    }
  }

  // Record a claim before invoking a Host tool. A missing reply after a crash must never replay a write.
  private async eventReply(run: RunRecord, node: WorkerNodeBinding, event: WorkerNodeEvent, turn?: NodeTurn): Promise<WorkerNodeReply> {
    identifier(event.id, 'node event')
    const key = 'reply:' + digest([run.runId, event.id])
    const claim = randomUUID()
    const fingerprint = digest(event)
    const receipt = await commandTransaction(this.storage, this.instanceId, async tx => {
      const previous = await tx.get<EventRecord>('worker-node-event', key)
      if (previous) {
        const retryable = isAccounting(event) || event.kind === 'reserve' || event.kind === 'before-model' || event.kind === 'validate'
        if (previous.fingerprint !== fingerprint || !previous.reply && previous.claim !== claim && !retryable) throw unknown()
        return previous
      }
      const record = { claim, fingerprint }
      await tx.insert('worker-node-event', key, record)
      return record as EventRecord
    })
    const address = { ...workerNodeRun(run), eventId: event.id }
    if (receipt.reply) return { ...address, ...receipt.reply }
    let reply: Reply
    try {
      let value: unknown
      if (event.kind === 'settle' || event.kind === 'cancel') await this.accounting(run, event)
      else {
        if (!turn) throw denied()
        await this.storage.transaction(this.instanceId, tx => this.current(tx, turn, node))
        await turn.request.revalidate?.()
        value = await this.invoke(run, turn, event)
      }
      reply = value === undefined ? {} : { value }
    } catch (error) {
      if (isAccounting(event)) throw error
      const code = error instanceof CoreError ? error.code : 'NODE_ACTION_FAILED'
      reply = { error: { code, message: 'The Host could not authorize or complete this node request.' } }
    }
    await commandTransaction(this.storage, this.instanceId, async tx => {
      await tx.replace('worker-node-event', key, { ...receipt, reply })
      if (event.kind === 'tool' && turn) {
        const facts = 'facts:' + run.runId
        if (!await tx.replace('worker-node-event', facts, turn.toolFacts)) await tx.insert('worker-node-event', facts, turn.toolFacts)
      }
    })
    return { ...address, ...reply }
  }

  private async observe(run: RunRecord, snapshot: WorkerNodeSnapshot) {
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<RunRecord>('worker-node-run', run.runId)
      if (!prior || prior.assignmentId !== run.assignmentId || prior.generation !== run.generation) throw unknown()
      if (prior.endedAt !== undefined) return prior
      // A stopped device cannot attest to a Host tool that was claimed before a crash.
      if (prior.lastEvent === 'tool' && (snapshot.event?.kind !== 'tool' || prior.lastEventId !== snapshot.event.id)) {
        if (!prior.lastEventId) throw unknown()
        const tool = await tx.get<EventRecord>('worker-node-event', 'reply:' + digest([run.runId, prior.lastEventId]))
        if (tool && !tool.reply) throw unknown()
      }
      const terminal = ['completed', 'stopped', 'failed'].includes(snapshot.state) && !snapshot.event
      if (terminal && !Number.isSafeInteger(snapshot.endedAt)) throw unknown()
      if (prior.physicalSessionId && prior.physicalSessionId !== snapshot.physicalSessionId || prior.pid && prior.pid !== snapshot.pid) throw unknown()
      const { failure: _previousFailure, lastEvent: _previousEvent, lastEventId: _previousId, ...observed } = prior
      const next: RunRecord = { ...observed, startedAt: snapshot.startedAt, hostEpoch: run.hostEpoch,
        physicalSessionId: snapshot.physicalSessionId, pid: snapshot.pid,
        state: snapshot.state, lastContact: Date.now(), ...(snapshot.event ? { lastEvent: snapshot.event.kind, lastEventId: snapshot.event.id } : {}),
        ...(terminal ? { endedAt: snapshot.endedAt!, ...(snapshot.result ? { result: snapshot.result } : {}) } : {}),
        ...(snapshot.error ? { failure: snapshot.error.code } : {}) }
      await tx.replace('worker-node-run', run.runId, next)
      if (terminal && (await currentNodeRunIn(tx, run.ticketId))?.runId === run.runId) {
        await tx.remove('worker-node-event', 'active:' + run.ticketId)
        const key = 'settled:' + run.ticketId
        if (!await tx.replace('worker-node-event', key, run.runId)) await tx.insert('worker-node-event', key, run.runId)
      }
      return next
    })
  }

  private async drive(run: RunRecord, node: WorkerNodeBinding, turn?: NodeTurn, start?: WorkerNodeStart) {
    let snapshot: WorkerNodeSnapshot | undefined
    let stopped = false
    const deadline = Date.now() + (turn ? this.sessions.timeoutMs + 5000 : 5000)
    let misses = 0
    while (Date.now() < deadline) {
      const stop = !turn || turn.request.signal?.aborted
      try {
        if (stop && !stopped) {
          snapshot = await this.nodes.request(node, 'stop', run)
          stopped = true
        } else if (start) {
          const initial = start
          start = undefined
          snapshot = await this.nodes.request(node, 'start', initial, turn?.request.signal)
        } else if (!snapshot) {
          snapshot = await this.nodes.request(node, 'poll', run)
        }
        misses = 0
        const saved = await this.observe(run, snapshot)
        if (saved.endedAt !== undefined) return saved
        if (snapshot.event && (!stop || isAccounting(snapshot.event))) {
          if (snapshot.event.kind === 'tool') await turn?.onToolResult?.()
          const reply = await this.eventReply(run, node, snapshot.event, turn)
          if (!isAccounting(snapshot.event) && turn) {
            await this.storage.transaction(this.instanceId, tx => this.current(tx, turn, node))
            await turn.request.revalidate?.()
          }
          snapshot = await this.nodes.request(node, 'reply', reply)
          continue
        }
        if (snapshot.state === 'unknown') throw unknown()
        snapshot = undefined
        await delay(35)
      } catch (error) {
        if (error instanceof CoreError && error.code === 'DEVICE_UNAVAILABLE' && ++misses <= 5) {
          snapshot = undefined
          await delay(80 * misses)
          continue
        }
        if (!stop && turn?.request.signal?.aborted) continue
        throw error
      }
    }
    throw unknown()
  }

  async handoffSource(assignment: Assignment) {
    const { ticketId } = assignment
    const origin = await this.storage.transaction(this.instanceId, async tx => {
      const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
      const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
      if (!trigger?.workerNode || trigger.target !== 'remote-only' || trigger.source.sourceInstanceId !== 'product-desktop'
        || await currentNodeRunIn(tx, ticketId) || await operationBlockedIn(tx, ticketId)) throw denied()
      const source = await nodeBindingIn(tx, assignment)
      await this.nodes.assertCurrentIn(tx, source, true)
      const runId = await tx.get<string>('worker-node-event', 'settled:' + ticketId)
      const settled = runId && await tx.get<RunRecord>('worker-node-run', runId)
      if (!settled || settled.ticketId !== ticketId || settled.assignmentId !== assignment.id || settled.generation !== assignment.generation
        || settled.sessionId !== assignment.sessionId || settled.nodeId !== source.nodeId || !settled.result?.persisted
        || settled.state !== 'completed' || !settled.endedAt) throw unknown()
      return { source, settled, target: trigger.workerNode }
    })
    const proof = await this.nodes.request(origin.source, 'poll', { ...origin.settled, hostEpoch: this.hostEpoch })
    if (proof.state !== 'completed' || proof.event || proof.pid !== origin.settled.pid || proof.endedAt !== origin.settled.endedAt
      || !proof.result?.persisted || proof.physicalSessionId !== origin.settled.physicalSessionId) throw unknown()
    return { source: origin.source, runId: origin.settled.runId, target: origin.target }
  }

  async handoffTarget(origin: Awaited<ReturnType<WorkerNodeExecution['handoffSource']>>, target: string) {
    const selected = await this.nodes.select({ ...origin.target, actorId: origin.source.actorId, model: origin.source.model,
      environmentId: target, requiredPermissions: origin.source.permissions,
      ...(origin.source.projectId ? { projectId: origin.source.projectId } : {}) })
    if (selected.status !== 'selected') throw denied()
    return { source: origin.source, runId: origin.runId, target: selected.node }
  }

  async checkHandoffIn(tx: AsyncTx, assignment: Assignment, proof: Awaited<ReturnType<WorkerNodeExecution['handoffTarget']>>) {
    if (await currentNodeRunIn(tx, assignment.ticketId) || !isDeepStrictEqual(await nodeBindingIn(tx, assignment), proof.source)
      || await tx.get<string>('worker-node-event', 'settled:' + assignment.ticketId) !== proof.runId) throw unknown()
    await this.nodes.assertCurrentIn(tx, proof.source, true)
    await this.nodes.assertCurrentIn(tx, proof.target)
  }

  async stop(assignment: Assignment) {
    const saved = await this.storage.transaction(this.instanceId, tx => currentNodeRunIn(tx, assignment.ticketId))
    if (!saved) return true
    if (saved.assignmentId !== assignment.id || saved.generation !== assignment.generation) return false
    const node = await this.storage.transaction(this.instanceId, tx => nodeBindingIn(tx, assignment))
    try {
      const result = await this.drive({ ...saved, hostEpoch: this.hostEpoch }, node)
      return result.endedAt !== undefined
    } catch (error) {
      await this.unconfirmed(saved, error)
      return false
    }
  }

  private async unconfirmed(run: RunRecord, error: unknown) {
    await this.storage.transaction(this.instanceId, async tx => {
      const current = await currentNodeRunIn(tx, run.ticketId)
      if (current?.runId === run.runId) await tx.replace('worker-node-run', run.runId, { ...current, state: 'unknown',
        failure: error instanceof CoreError ? error.code : 'DEVICE_UNAVAILABLE' })
    })
  }

  async run(turn: NodeTurn): Promise<Awaited<ReturnType<NativeSessions['run']>>> {
    const { assignment, request, effectId } = turn
    const { ticketId, generation, sessionId } = assignment
    const node = await this.storage.transaction(this.instanceId, tx => nodeBindingIn(tx, assignment))
    if (!request.profile || request.modelPool || request.content || !isDeepStrictEqual(request.profile.model, node.model)) throw denied()
    const endpoint = contextEndpoint(this.sessions.context, node.model.provider)
    const tools = request.tools.filter(tool => nodeTools.has(tool.name))
    const access = this.access.bind({ ...request, tools }, [], node.model.provider, node.endpoint, endpoint)
    turn = { ...turn, onToolResult: async () => {
      access.kinds.add('tool-results')
      await access.verify(true)
    }, request: { ...request, tools, revalidate: async () => {
      await request.revalidate?.()
      await access.verify()
    } } }
    await access.verify(true)
    const runId = digest([this.instanceId, node.nodeId, ticketId, assignment.id, generation, effectId])
    const run = await commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<RunRecord>('worker-node-run', runId)
      const active = await currentNodeRunIn(tx, ticketId)
      if (active && active.runId !== runId) throw unknown()
      if (existing) return { ...existing, hostEpoch: this.hostEpoch, launch: false }
      await this.current(tx, turn, node)
      const record: RunRecord = { ...workerNodeRun({ ...node, runId, ticketId, assignmentId: assignment.id, generation, sessionId,
        hostEpoch: this.hostEpoch }), nodeId: node.nodeId, state: 'starting', effectId, startedAt: Date.now(),
        ...(turn.inputId ? { inputId: turn.inputId } : {}) }
      await tx.insert('worker-node-run', runId, record)
      await tx.insert('worker-node-event', 'active:' + ticketId, runId)
      return { ...record, launch: true }
    })
    let completed: RunRecord = run
    if (run.endedAt === undefined) {
      const facts = await this.storage.transaction(this.instanceId, tx => tx.get<ToolFact[]>('worker-node-event', 'facts:' + runId))
      if (facts) turn.toolFacts.push(...facts)
      if (turn.toolFacts.length) access.kinds.add('tool-results')
      const start: WorkerNodeStart = { ...workerNodeRun(run), text: request.text, endpoint: node.endpoint,
        profile: { name: request.profile.name, model: node.model, modelSource: 'custom', instructions: request.profile.instructions, skills: [] },
        tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
        usageScope: { ticketId, lane: request.usageScope?.lane ?? 'foreground' }, stepInputs: !!request.stepInputs,
        ...(request.messageId ? { messageId: request.messageId } : {}),
        ...(request.stepBudget ? { stepBudget: request.stepBudget } : {}) }
      try {
        await turn.request.revalidate?.()
        completed = await this.drive(run, node, turn, run.launch ? start : undefined)
      } catch (error) {
        await this.unconfirmed(run, error)
        throw unknown()
      }
    }
    if (completed.state !== 'completed' || !completed.result) {
      throw new CoreError(completed.failure ?? 'WORKER_NODE_FAILED', 'The original node did not complete its Worker turn.')
    }
    return { sessionId, ...completed.result, events: [] }
  }
}
