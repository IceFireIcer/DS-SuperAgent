import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { SessionId } from '@deepseek-ai/dsh-session'
import { canonicalJson, commandTransaction } from './commands.js'
import type { RoleModel } from './config.js'
import { CoreError, identifier } from './model.js'
import type { NativeSessionRequest, NativeSessions, StepInput } from './native-sessions.js'
import { plainShape } from './remote-protocol.js'
import { contextEndpoint } from './role-context.js'
import type { AsyncTx, Storage } from './storage.js'
import { sameWorkerNode, workerNodeRun, workerNodeSessionId, type WorkerNodeEvent, type WorkerNodeIdentity,
  type WorkerNodeReply, type WorkerNodeRun, type WorkerNodeRuntime, type WorkerNodeSnapshot, type WorkerNodeStart,
  type WorkerNodeStatus } from './worker-node-protocol.js'

export interface NativeWorkerNodeOptions {
  capacity?: number
  authorize?: () => Promise<void>
}

interface NodeIndex {
  hostEpoch: string
  active: { runId: string; ticketId: string; sessionId: string }[]
}

interface RunRecord {
  snapshot: WorkerNodeSnapshot
  fingerprint?: string
  owner: string
  claim: string
  stopping?: boolean
  replies: Record<string, string>
}

interface ActiveTurn {
  controller: AbortController
  events: Promise<void>
  done: Promise<void>
  waiter?: { id: string; resolve(value: unknown): void; reject(reason: unknown): void }
}

const kind = 'worker-node-session'
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const conflict = () => new CoreError('IDENTITY_CONFLICT', 'The Worker run identity or its accepted input has changed.')
const stale = () => new CoreError('STALE_HOST', 'The node requires a current Host ownership epoch.')
const interrupted = () => new CoreError('WORKER_NODE_STOPPED', 'The node Worker was stopped.')
const invalid = () => new CoreError('INVALID_INPUT', 'The node requires a bounded Worker request and an approved tool list.')
const accounting = (event?: WorkerNodeEvent) => event?.kind === 'settle' || event?.kind === 'cancel'

function checkInput(value: unknown): StepInput[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 100) throw invalid()
  return value.map(item => {
    if (!plainShape(item, ['id', 'text']) || typeof item.text !== 'string') throw invalid()
    identifier(item.id, 'input id')
    return { id: item.id, text: item.text }
  })
}

function validateStart(request: WorkerNodeStart) {
  if (!plainShape(request, [...Object.keys(workerNodeRun(request)), 'text', 'messageId', 'profile', 'endpoint',
    'tools', 'stepBudget', 'timeoutMs', 'usageScope', 'stepInputs']) || typeof request.text !== 'string'
    || !request.text.trim() || request.stepInputs !== undefined && typeof request.stepInputs !== 'boolean'
    || !plainShape(request.profile, ['name', 'model', 'modelSource', 'instructions', 'skills', 'appearance'])
    || typeof request.profile.instructions !== 'string' || request.profile.modelSource === 'main'
    || !Array.isArray(request.profile.skills) || request.profile.skills.some(name => typeof name !== 'string')
    || !Array.isArray(request.tools) || request.tools.length > 256
    || request.timeoutMs !== undefined && (!Number.isInteger(request.timeoutMs) || request.timeoutMs < 100 || request.timeoutMs > 60_000)
    || request.stepBudget !== undefined && (!Number.isInteger(request.stepBudget) || request.stepBudget < 1 || request.stepBudget > 100)) throw invalid()
  if (request.messageId !== undefined) identifier(request.messageId, 'messageId')
  if (request.usageScope && (!plainShape(request.usageScope, ['lane', 'purpose', 'role', 'workspaceId', 'projectId',
    'workBriefId', 'workItemId', 'ticketId', 'goalId', 'sessionId', 'messageId'])
    || request.usageScope.ticketId !== undefined && request.usageScope.ticketId !== request.ticketId)) throw invalid()
  const names = new Set<string>()
  for (const tool of request.tools) {
    if (!plainShape(tool, ['name', 'description', 'parameters']) || typeof tool.description !== 'string'
      || !tool.parameters || typeof tool.parameters !== 'object' || Array.isArray(tool.parameters)) throw invalid()
    identifier(tool.name, 'tool name')
    if (names.has(tool.name)) throw invalid()
    names.add(tool.name)
  }
}

/** One pairing owns the run journal. Native Session logs, tool execution and credentials never ride in a snapshot. */
export class NativeWorkerNode implements WorkerNodeRuntime {
  private readonly model: RoleModel
  private readonly endpoint: string
  private readonly capacity: number
  private readonly scope: string
  private readonly owner = randomUUID()
  private readonly live = new Map<string, ActiveTurn>()
  private readonly unconfirmed = new Set<string>()
  private closed = false

  constructor(private readonly sessions: NativeSessions, private readonly storage: Storage,
    private readonly identity: WorkerNodeIdentity, private readonly options: NativeWorkerNodeOptions = {}) {
    this.identity = structuredClone(identity)
    for (const key of ['instanceId', 'environmentId', 'pairingId', 'actorId', 'deviceId', 'deviceIncarnation'] as const) {
      identifier(identity[key], key)
    }
    this.capacity = options.capacity ?? 1
    if (!isAbsolute(identity.root) || !Number.isSafeInteger(this.capacity) || this.capacity < 1 || this.capacity > 64) {
      throw new CoreError('INVALID_CONFIG', 'A native Worker node requires an absolute device root and 1 to 64 slots.')
    }
    this.model = sessions.getRoutes().worker
    this.endpoint = contextEndpoint(sessions.context, this.model.provider)
    this.scope = digest([identity.instanceId, identity.deviceId, identity.pairingId, identity.actorId]) + ':'
  }

  private async authorize() {
    await this.options.authorize?.()
    if (this.closed) throw new CoreError('RUNTIME_CLOSED', 'This Worker node is closed.')
    if (!isDeepStrictEqual(this.model, this.sessions.getRoutes().worker)
      || this.endpoint !== contextEndpoint(this.sessions.context, this.model.provider)) {
      throw new CoreError('CONTEXT_MODEL_CHANGED', 'Verify the changed node model and endpoint before dispatch.')
    }
  }

  async status(): Promise<WorkerNodeStatus> {
    await this.authorize()
    const index = await this.storage.transaction(this.identity.instanceId, tx => tx.get<NodeIndex>(kind, this.scope))
    return { version: 1, platform: process.platform, engine: 'dsh', model: { ...this.model }, endpoint: this.endpoint,
      capacity: { active: index?.active.length ?? 0, max: this.capacity } }
  }

  private runKey(runId: string) { return this.scope + 'run:' + digest(runId) }

  private checkIdentity(request: WorkerNodeRun) {
    if (!request || !sameWorkerNode(this.identity, request)) throw new CoreError('GRANT_DENIED', 'The run is outside this pairing.')
    for (const key of ['ticketId', 'assignmentId', 'generation', 'runId', 'sessionId', 'hostEpoch'] as const) identifier(request[key], key)
    if (!/^(?:0|[1-9][0-9]{0,38})$/u.test(request.hostEpoch)) throw stale()
  }

  private async access<T>(request: WorkerNodeRun, action: 'start' | 'poll' | 'stop' | 'reply',
    handle: (tx: AsyncTx, index: NodeIndex, row: RunRecord | undefined) => Promise<T>) {
    this.checkIdentity(request)
    if (this.closed) throw new CoreError('RUNTIME_CLOSED', 'This Worker node is closed.')
    return commandTransaction(this.storage, this.identity.instanceId, async tx => {
      const index = await tx.get<NodeIndex>(kind, this.scope) ?? { hostEpoch: request.hostEpoch, active: [] }
      if (BigInt(request.hostEpoch) < BigInt(index.hostEpoch)) throw stale()
      const row = await tx.get<RunRecord>(kind, this.runKey(request.runId))
      if (!row && action !== 'start' && action !== 'stop') throw new CoreError('NOT_FOUND', 'No matching node run was accepted.')
      if (row && !isDeepStrictEqual({ ...workerNodeRun(row.snapshot), hostEpoch: request.hostEpoch }, workerNodeRun(request))) throw conflict()
      if (index.hostEpoch !== request.hostEpoch && (action === 'reply' || action === 'start' && row)) throw stale()
      const previous = index.hostEpoch
      index.hostEpoch = request.hostEpoch
      const result = await handle(tx, index, row)
      if (action === 'start' || previous !== index.hostEpoch || action === 'stop' && !row) {
        if (!await tx.replace(kind, this.scope, index)) await tx.insert(kind, this.scope, index)
      }
      return result
    })
  }

  private view(row: RunRecord, epoch: string) {
    const view = { ...structuredClone(row.snapshot), hostEpoch: epoch }
    if (view.state === 'running' && (row.owner !== this.owner || this.unconfirmed.has(view.runId))) {
      view.state = 'unknown'
      view.error = { code: 'UNKNOWN_OUTCOME', message: 'The original node process has not confirmed this turn ended.' }
    }
    if ((view.state === 'unknown' || row.stopping) && !accounting(view.event)) delete view.event
    return view
  }

  async start(input: WorkerNodeStart) {
    const request = structuredClone(input)
    this.checkIdentity(request)
    validateStart(request)
    await this.authorize()
    if (request.endpoint !== this.endpoint || !isDeepStrictEqual(request.profile.model, this.model)) {
      throw new CoreError('CONTEXT_MODEL_CHANGED', 'The requested route differs from the approved Worker model.')
    }
    const { hostEpoch, ...payload } = request
    const fingerprint = digest(payload)
    const claim = randomUUID()
    const run = workerNodeRun(request)
    const physicalSessionId = workerNodeSessionId(run)
    const previous = await this.sessions.context.sessionPersistence.stat(SessionId(physicalSessionId))
    const sessionKey = this.scope + 'session:' + physicalSessionId
    const binding = digest([this.identity, run.ticketId, run.assignmentId, run.generation, this.endpoint, this.model])
    const accepted = await this.access(run, 'start', async (tx, index, existing) => {
      if (existing) {
        if (existing.fingerprint && existing.fingerprint !== fingerprint) throw conflict()
        return { snapshot: this.view(existing, hostEpoch), launch: existing.claim === claim }
      }
      const owner = await tx.get<string>(kind, sessionKey)
      if (owner ? owner !== binding : previous !== undefined) throw conflict()
      if (index.active.some(item => item.ticketId === run.ticketId || item.sessionId === run.sessionId)) {
        throw new CoreError('WORKER_NODE_BUSY', 'Reconcile the previous node turn before scheduling this work again.')
      }
      if (index.active.length >= this.capacity) throw new CoreError('WORKER_NODE_CAPACITY', 'All Worker slots on the node are in use.')
      if (request.messageId) {
        const messageKey = this.scope + 'message:' + digest([physicalSessionId, request.messageId])
        if (await tx.get(kind, messageKey)) throw conflict()
        await tx.insert(kind, messageKey, run.runId)
      }
      if (!owner) await tx.insert(kind, sessionKey, binding)
      const snapshot: WorkerNodeSnapshot = { ...run, physicalSessionId, pid: process.pid, state: 'running', startedAt: Date.now() }
      const row: RunRecord = { snapshot, fingerprint, owner: this.owner, claim, replies: {} }
      index.active.push({ runId: run.runId, ticketId: run.ticketId, sessionId: run.sessionId })
      await tx.insert(kind, this.runKey(run.runId), row)
      return { snapshot, launch: true }
    })
    if (accepted.launch) {
      const turn: ActiveTurn = { controller: new AbortController(), events: Promise.resolve(), done: Promise.resolve() }
      this.live.set(run.runId, turn)
      // A failed final commit leaves the durable slot occupied. Never retry the model to recreate its receipt.
      turn.done = this.execute(turn, request, physicalSessionId)
        .catch(() => { this.unconfirmed.add(run.runId) })
        .finally(() => this.live.delete(run.runId))
    }
    return accepted.snapshot
  }

  async poll(request: WorkerNodeRun) {
    return this.access(request, 'poll', async (_tx, index, row) => this.view(row!, index.hostEpoch))
  }

  async stop(request: WorkerNodeRun) {
    const view = await this.access(request, 'stop', async (tx, index, row) => {
      // A lost start acknowledgment and a delayed start packet are indistinguishable to the Host.
      if (!row) {
        const now = Date.now()
        const snapshot: WorkerNodeSnapshot = { ...workerNodeRun(request), physicalSessionId: workerNodeSessionId(request),
          state: 'stopped', startedAt: now, endedAt: now, pid: process.pid }
        await tx.insert<RunRecord>(kind, this.runKey(request.runId), { snapshot, owner: this.owner, claim: randomUUID(), replies: {} })
        return snapshot
      }
      if (row.snapshot.state === 'running' && !row.stopping) {
        row.stopping = true
        await tx.replace(kind, this.runKey(request.runId), row)
      }
      return this.view(row, index.hostEpoch)
    })
    this.live.get(request.runId)?.controller.abort(interrupted())
    return view
  }

  async reply(request: WorkerNodeReply) {
    identifier(request.eventId, 'eventId')
    if (request.error && (!plainShape(request.error, ['code', 'message']) || typeof request.error.message !== 'string'
      || typeof request.error.code !== 'string' || !/^[A-Z][A-Z0-9_]{0,80}$/u.test(request.error.code))) throw invalid()
    const reply = digest([request.value ?? null, request.error ?? null])
    const view = await this.access(request, 'reply', async (tx, index, row) => {
      if (!row) throw conflict()
      const previous = Object.hasOwn(row.replies, request.eventId) && row.replies[request.eventId]
      if (previous) {
        if (previous !== reply) throw conflict()
      } else {
        const event = row.snapshot.event
        if (!event || event.id !== request.eventId) throw conflict()
        if (row.owner !== this.owner && row.snapshot.state === 'running' || row.stopping && !accounting(event)) throw interrupted()
        if (event.kind === 'tool' && !request.error && typeof request.value !== 'string') throw invalid()
        if (event.kind === 'collect' && !request.error) checkInput(request.value)
        if (event.kind === 'reserve' && request.value != null && request.value !== event.request.requestId) throw conflict()
        if (accounting(event) && request.error) throw new CoreError('UNKNOWN_OUTCOME', 'Reconcile the pending model charge before continuing.')
        row.replies[event.id] = reply
        delete row.snapshot.event
        await tx.replace(kind, this.runKey(request.runId), row)
        if (row.snapshot.endedAt !== undefined) await this.release(tx, index, request.runId)
      }
      return this.view(row, index.hostEpoch)
    })
    const waiter = this.live.get(request.runId)?.waiter
    if (waiter?.id === request.eventId) {
      if (request.error) waiter.reject(new CoreError(request.error.code, 'The current Host declined the Worker request.'))
      else waiter.resolve(structuredClone(request.value))
    }
    return view
  }

  private async release(tx: AsyncTx, index: NodeIndex, runId: string) {
    index.active = index.active.filter(item => item.runId !== runId)
    await tx.replace(kind, this.scope, index)
  }

  private async owned(tx: AsyncTx, runId: string) {
    const row = await tx.get<RunRecord>(kind, this.runKey(runId))
    if (!row || row.owner !== this.owner || row.snapshot.state !== 'running') throw interrupted()
    return row
  }

  private async exchange(turn: ActiveTurn, runId: string, event: WorkerNodeEvent) {
    const signal = turn.controller.signal
    if (!accounting(event)) {
      signal.throwIfAborted()
      await this.authorize()
    }
    const response = new Promise<unknown>((resolve, reject) => { turn.waiter = { id: event.id, resolve, reject } })
    // A stop may race with the transaction publishing the event.
    void response.catch(() => {})
    const abort = () => accounting(event) ? turn.waiter?.resolve(undefined) : turn.waiter?.reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    try {
      await commandTransaction(this.storage, this.identity.instanceId, async tx => {
        const row = await this.owned(tx, runId)
        if (!accounting(event) && (row.stopping || signal.aborted)) throw interrupted()
        if (Object.hasOwn(row.replies, event.id)) return
        row.snapshot.event = event
        await tx.replace(kind, this.runKey(runId), row)
      })
      if (signal.aborted) abort()
      return await response
    } finally {
      signal.removeEventListener('abort', abort)
      delete turn.waiter
    }
  }

  private async execute(turn: ActiveTurn, request: WorkerNodeStart, physicalSessionId: string) {
    const { runId, sessionId, ticketId } = request
    const signal = turn.controller.signal
    const timer = setTimeout(() => turn.controller.abort(new CoreError('TURN_TIMEOUT', 'The Worker node turn expired.')),
      request.timeoutMs ?? this.sessions.timeoutMs)
    const ask = (event: WorkerNodeEvent) => {
      // DSH can call tools in parallel. Publish one event at a time so polling cannot drop an invocation.
      const response = turn.events.then(() => this.exchange(turn, runId, event))
      turn.events = response.then(() => {}, () => {})
      return response
    }
    const notify = async (event: WorkerNodeEvent) => { await ask(event) }
    const revalidate = async () => {
      await this.authorize()
      signal.throwIfAborted()
      const row = await this.storage.transaction(this.identity.instanceId, tx => this.owned(tx, runId))
      if (row.stopping) throw interrupted()
    }
    let result: WorkerNodeSnapshot['result']
    let error: WorkerNodeSnapshot['error']
    try {
      await revalidate()
      const nativeRequest: NativeSessionRequest = {
        role: 'worker', sessionId: physicalSessionId, cwd: this.identity.root, text: request.text,
        signal, revalidate, profile: { ...request.profile, model: this.model, modelSource: 'custom' },
        ...(request.stepBudget ? { stepBudget: request.stepBudget } : {}),
        ...(request.timeoutMs ? { timeoutMs: request.timeoutMs } : {}),
        ...(request.messageId ? { messageId: request.messageId,
          onMessagePersisted: seq => notify({ kind: 'persisted', id: randomUUID(), seq }) } : {}),
        onDelivered: () => notify({ kind: 'delivered', id: randomUUID() }),
        tools: request.tools.map(tool => ({ ...tool, execute: async args =>
          await ask({ kind: 'tool', id: randomUUID(), name: tool.name, args }) as string })),
        ...(request.stepInputs ? { stepInputs: {
          collect: async () => checkInput(await ask({ kind: 'collect', id: randomUUID() })),
          validate: () => notify({ kind: 'validate', id: randomUUID() }),
          requested: async receipt => {
            if (!await this.sessions.flush(physicalSessionId)) throw new CoreError('PERSISTENCE_REQUIRED', 'Save the node Session before acknowledging input.')
            await notify({ kind: 'requested', id: randomUUID(), receipt: { ...receipt, sessionId } })
          },
        } } : {}),
        usageScope: { ...request.usageScope, ticketId },
        workerDispatch: {
          reserve: async attempt => {
            try { await notify({ kind: 'reserve', id: randomUUID(), request: { ...attempt, sessionId } }) }
            catch (reason) {
              if (signal.aborted) await notify({ kind: 'cancel', id: randomUUID(), requestId: attempt.requestId })
              throw reason
            }
          },
          beforeModel: requestId => notify({ kind: 'before-model', id: randomUUID(), requestId }),
          cancel: requestId => notify({ kind: 'cancel', id: randomUUID(), requestId }),
          settle: (requestId, usage, durationMs) => notify({ kind: 'settle', id: randomUUID(), requestId,
            durationMs, ...(usage ? { usage } : {}) }),
        },
      }
      const completed = await this.sessions.run(nativeRequest)
      const { status, stepCount, turnStartSeq, turnEndSeq } = completed
      if (!await this.sessions.flush(physicalSessionId)) throw new CoreError('PERSISTENCE_REQUIRED', 'Persist the node Session before confirming completion.')
      result = { status, stepCount, persisted: true, ...(turnStartSeq !== undefined ? { turnStartSeq } : {}),
        ...(turnEndSeq !== undefined ? { turnEndSeq } : {}) }
    } catch (reason) {
      const failure = signal.aborted ? signal.reason : reason
      const code = failure instanceof CoreError ? failure.code : 'WORKER_NODE_FAILED'
      error = { code, message: 'The node Worker turn ended before its completion receipt.' }
    } finally { clearTimeout(timer) }
    await turn.events
    await commandTransaction(this.storage, this.identity.instanceId, async tx => {
      const key = this.runKey(runId)
      const row = await tx.get<RunRecord>(kind, key)
      if (row?.owner !== this.owner || row.snapshot.state !== 'running') return
      const stopped = row.stopping || this.closed || signal.aborted && signal.reason?.code !== 'TURN_TIMEOUT'
      if (!accounting(row.snapshot.event)) delete row.snapshot.event
      row.snapshot.state = stopped ? 'stopped' : error || signal.aborted ? 'failed' : 'completed'
      row.snapshot.endedAt = Date.now()
      if (row.snapshot.state === 'completed' && result) row.snapshot.result = result
      if (row.snapshot.state === 'failed') row.snapshot.error = error ?? { code: 'TURN_TIMEOUT', message: 'The Worker node turn expired.' }
      await tx.replace(kind, key, row)
      if (!row.snapshot.event) {
        const index = await tx.get<NodeIndex>(kind, this.scope)
        if (!index) throw conflict()
        await this.release(tx, index, runId)
      }
    })
  }

  async close() {
    this.closed = true
    const turns = [...this.live.values()]
    for (const turn of turns) turn.controller.abort(interrupted())
    await Promise.all(turns.map(turn => turn.done))
  }
}
