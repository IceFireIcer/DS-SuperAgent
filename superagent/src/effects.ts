import { randomUUID } from 'node:crypto'
import { CoreError, identifier, type Work } from './model.js'
import type { Assignment, StopState } from './execution.js'
import type { RunRecord as WorkerNodeRunRecord } from './worker-node-execution.js'
import { operationBlockedIn } from './operation-receipts.js'
import type { AsyncTx, Storage } from './storage.js'
import { canonicalJson } from './commands.js'
import { digest } from './operation-approval.js'
import { hostLeaseKey, type HostLeaseRecord } from './host.js'
import { loadHostTakeover } from './host-takeover.js'

export type EffectStream = 'relay' | 'notice' | 'outbox'
export type EffectPayload = Record<string, unknown>
export interface EffectRequest { key: string; stream: EffectStream; scope: string; payload: EffectPayload }
export interface Effect extends EffectRequest {
  id: string
  generation: string
  queueKey: string
  state: 'pending' | 'running' | 'unknown' | 'failed'
  attempts: number
  reconcileAttempts?: number
  availableAt: number
  token?: string
  leaseUntil?: number
  reason?: string
  owner?: string
}
export interface EffectGate {
  hold?(transaction: AsyncTx, effect: Effect): Promise<boolean>
  paused(transaction: AsyncTx): Promise<boolean>
}
export interface EffectReceipt { id: string; generation: string; state: 'pending' | 'done' | 'failed' | 'unknown' | 'superseded'; delivery?: 'pending' | 'sent' | 'dropped' | 'unknown'; transient?: boolean; reason?: string; attempts?: number }
export type EffectResult = { type: 'success' } | { type: 'transient' | 'permanent' | 'unknown' | 'defer' | 'not-applied'; reason: string }
export interface EffectContext {
  idempotencyKey: string
  signal: AbortSignal
  /** Look up the original receipt without issuing or scheduling another external write. */
  inspectOnly?: boolean
}
export interface EffectHandler {
  execute(effect: Effect, context: EffectContext): Promise<EffectResult>
  reconcile?(effect: Effect, context: EffectContext): Promise<EffectResult>
  batch?: {
    maxSize: number
    key?(transaction: AsyncTx, effect: Effect): Promise<string | undefined>
    execute(effects: Effect[], context: { signal: AbortSignal }): Promise<EffectResult[]>
  }
}
export interface EffectsOptions {
  handlers?: Partial<Record<EffectStream, EffectHandler>>
  maxAttempts?: number
  retryDelayMs?: number
  operationTimeoutMs?: number
  scanIntervalMs?: number
  maxQueuedEffects?: number
  now?: () => number
  owner?: string
  claimUnowned?: boolean
  streamOwners?: Partial<Record<EffectStream, string>>
}

export class Effects {
  private readonly handlers: Partial<Record<EffectStream, EffectHandler>>
  private readonly maxAttempts: number
  private readonly retryDelayMs: number
  private readonly timeoutMs: number
  private readonly scanIntervalMs: number
  private readonly capacity: number
  private readonly now: () => number
  private readonly owner: string | undefined
  private readonly claimUnowned: boolean
  private readonly streamOwners: Partial<Record<EffectStream, string>>
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly passes = new Set<Promise<unknown>>()
  private readonly activeLanes = new Map<string, Promise<number>>()
  private scanning: Promise<Map<string, Effect[]>> | undefined
  private nextPass: Promise<number> | undefined
  private stopped = false
  private paused = false
  private gate: EffectGate | undefined
  private startup: (() => Promise<void>) | undefined
  private ready: Promise<void> | undefined

  /** Register the restart scan that must settle before the first dispatch pass. */
  setStartup(hook: () => Promise<void>) {
    this.startup = hook
  }

  configure(handlers: Partial<Record<EffectStream, EffectHandler>>): void {
    if (this.passes.size || this.activeLanes.size || this.timer) throw new CoreError('RUNTIME_ACTIVE', 'Configure effect adapters before starting the dispatcher.')
    for (const handler of Object.values(handlers)) this.validateHandler(handler)
    Object.assign(this.handlers, handlers)
  }

  setPaused(paused: boolean) {
    this.paused = paused
    if (!paused && !this.stopped) this.wake()
  }

  setGate(gate: EffectGate) {
    this.gate = gate
  }

  private validateHandler(handler: EffectHandler) {
    if (handler.batch && (!Number.isInteger(handler.batch.maxSize) || handler.batch.maxSize < 1 || handler.batch.maxSize > 20)) throw new CoreError('INVALID_CONFIG', 'An effect batch needs a size between 1 and 20.')
  }

  constructor(private readonly storage: Storage, private readonly instanceId: string, options: EffectsOptions = {}) {
    identifier(instanceId, 'instanceId')
    this.handlers = { ...options.handlers }
    for (const handler of Object.values(this.handlers)) this.validateHandler(handler)
    this.maxAttempts = options.maxAttempts ?? 3
    this.retryDelayMs = options.retryDelayMs ?? 1000
    this.timeoutMs = options.operationTimeoutMs ?? 10000
    this.scanIntervalMs = options.scanIntervalMs ?? 1000
    this.capacity = options.maxQueuedEffects ?? 1000
    this.now = options.now ?? Date.now
    this.owner = options.owner
    this.claimUnowned = options.claimUnowned !== false
    this.streamOwners = options.streamOwners ?? {}
    for (const [value, maximum] of [[this.maxAttempts, 10], [this.retryDelayMs, 60000], [this.timeoutMs, 60000], [this.scanIntervalMs, 60000], [this.capacity, 1000]]) {
      if (!Number.isInteger(value) || value! < 1 || value! > maximum!) throw new CoreError('INVALID_CONFIG', 'Invalid bounded effects budget.')
    }
  }

  private key(request: Pick<EffectRequest, 'key' | 'stream' | 'scope'>): string { return JSON.stringify([request.stream, request.scope, request.key]) }
  private receiptKey(id: string, generation: string): string { return JSON.stringify([id, generation]) }

  async enqueue(transaction: AsyncTx, request: EffectRequest): Promise<Effect> {
    if (transaction.instanceId !== this.instanceId) throw new CoreError('INSTANCE_MISMATCH', 'Effects must share the command instance and transaction.')
    identifier(request.key, 'effect key')
    identifier(request.scope, 'effect scope')
    if (!['relay', 'notice', 'outbox'].includes(request.stream)) throw new CoreError('INVALID_INPUT', 'Unknown effect stream.')
    const payload = canonicalJson(request.payload)
    if (!payload || Buffer.byteLength(payload) > 65536 || !request.payload || typeof request.payload !== 'object' || Array.isArray(request.payload)) throw new CoreError('INVALID_INPUT', 'Effect payload must be a bounded JSON object.')
    request = { key: request.key, scope: request.scope, stream: request.stream, payload: JSON.parse(payload) }
    const key = this.key(request)
    const index = await transaction.get<{ queueKey: string; completed?: Effect }>('effect-key', key)
    // JSONB does not preserve object key order, so a stored payload is compared in its canonical form too.
    if (index?.completed && canonicalJson(index.completed.payload) === payload) return index.completed
    const previous = index ? await transaction.get<Effect>('effect', index.queueKey) : undefined
    if (previous && canonicalJson(previous.payload) === payload) return previous
    let queueKey = previous?.queueKey
    if (!queueKey) {
      const count = await transaction.get<number>('effect-meta', 'count') ?? 0
      if (count >= this.capacity) throw new CoreError('QUEUE_FULL', 'The durable effect queue is full; no command has been accepted.')
      if (!await transaction.replace('effect-meta', 'count', count + 1)) await transaction.insert('effect-meta', 'count', count + 1)
      const sequence = (await transaction.get<number>('effect-meta', 'sequence') ?? 0) + 1
      if (!Number.isSafeInteger(sequence)) throw new CoreError('QUEUE_FULL', 'Effect sequence exhausted.')
      if (!await transaction.replace('effect-meta', 'sequence', sequence)) await transaction.insert('effect-meta', 'sequence', sequence)
      queueKey = String(sequence).padStart(16, '0')
    }
    const owner = this.streamOwners[request.stream] ?? this.owner
    const effect: Effect = {
      key: request.key, stream: request.stream, scope: request.scope, payload: JSON.parse(payload),
      id: previous?.id ?? randomUUID(), generation: randomUUID(), queueKey,
      state: 'pending', attempts: 0, availableAt: this.now(),
      ...(owner ? { owner } : {}),
    }
    if (previous) {
      await this.writeReceipt(transaction, previous, 'superseded')
      await transaction.replace('effect', queueKey, effect)
    } else {
      await transaction.insert('effect', queueKey, effect)
      if (!await transaction.replace('effect-key', key, { queueKey })) await transaction.insert('effect-key', key, { queueKey })
    }
    await this.writeReceipt(transaction, effect, 'pending')
    return effect
  }

  async cancel(transaction: AsyncTx, request: Pick<EffectRequest, 'key' | 'stream' | 'scope'>): Promise<boolean> {
    if (transaction.instanceId !== this.instanceId) throw new CoreError('INSTANCE_MISMATCH', 'Invalid transaction instance.')
    const key = this.key(request)
    const index = await transaction.get<{ queueKey: string; completed?: Effect }>('effect-key', key)
    const effect = index && await transaction.get<Effect>('effect', index.queueKey)
    if (!effect) return transaction.remove('effect-key', key)
    await transaction.remove('effect', effect.queueKey)
    await this.releaseSlot(transaction)
    await transaction.remove('effect-key', key)
    await this.writeReceipt(transaction, effect, 'superseded')
    return true
  }

  async cancelScope(transaction: AsyncTx, request: { ticketId: string; scope?: string; streams?: EffectStream[] }) {
    const matching: Effect[] = []
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<Effect>('effect', { limit: 100, ...(cursor ? { after: cursor } : {}) })
      for (const item of page.items) {
        const effect = item.value
        if (effect.state !== 'pending') continue
        if (request.streams && !request.streams.includes(effect.stream)) continue
        if (effect.scope !== request.scope && effect.payload.ticketId !== request.ticketId) continue
        matching.push(effect)
      }
      if (!page.cursor) break
      cursor = page.cursor
      if (pageCount === 9) throw new CoreError('QUEUE_FULL', 'The stop cancellation scan exceeded its bounded effect budget.')
    }
    for (const effect of matching) await this.cancel(transaction, effect)
    return matching.length
  }

  async listByScope(ticketId: string) {
    return this.storage.transaction(this.instanceId, async transaction => {
      const effects: Effect[] = []
      let cursor: string | undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page = await transaction.scan<Effect>('effect', { limit: 100, ...(cursor ? { after: cursor } : {}) })
        effects.push(...page.items.map(item => item.value).filter(effect => effect.scope === ticketId || effect.payload.ticketId === ticketId))
        if (!page.cursor) return effects
        cursor = page.cursor
      }
      throw new CoreError('QUEUE_FULL', 'The scoped Effect query exceeded its bounded budget.')
    })
  }

  async hasUnknownScope(ticketId: string) {
    return this.storage.transaction(this.instanceId, transaction => this.hasUnknownScopeInTransaction(transaction, ticketId))
  }

  async hasUnknownScopeInTransaction(transaction: AsyncTx, ticketId: string, stream?: EffectStream) {
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<Effect>('effect', { limit: 100, ...(cursor ? { after: cursor } : {}) })
      if (page.items.some(item => item.value.state === 'unknown' && (!stream || item.value.stream === stream)
        && (item.value.scope === ticketId || item.value.payload.ticketId === ticketId))) return true
      if (!page.cursor) return false
      cursor = page.cursor
      if (pageCount === 9) throw new CoreError('QUEUE_FULL', 'The unknown outcome scan exceeded its bounded effect budget.')
    }
    return false
  }

  /** Whether an ordered stream still has queued work for this scope, checked inside the caller's transaction. */
  async hasPendingInTransaction(transaction: AsyncTx, request: { ticketId: string; stream: EffectStream }) {
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<Effect>('effect', { limit: 100, ...(cursor === undefined ? {} : { after: cursor }) })
      if (page.items.some(item => item.value.stream === request.stream && item.value.state === 'pending'
        && (item.value.payload.ticketId === request.ticketId || item.value.scope === request.ticketId))) return true
      if (!page.cursor) return false
      cursor = page.cursor
    }
    throw new CoreError('QUEUE_FULL', 'The pending effect scan exceeded its bounded queue budget.')
  }

  list(after?: string): Promise<{ items: Effect[]; cursor?: string }> {
    return this.storage.transaction(this.instanceId, async transaction => {
      const page = await transaction.scan<Effect>('effect', { limit: 100, ...(after === undefined ? {} : { after }) })
      return { items: page.items.map(item => item.value), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) }
    })
  }

  async status() {
    const counts = { pending: 0, running: 0, unknown: 0, failed: 0 }
    return this.storage.transaction(this.instanceId, async tx => {
      let after: string | undefined
      for (let index = 0; index < 10; index++) {
        const page = await tx.scan<Effect>('effect', { limit: 100, ...(after === undefined ? {} : { after }) })
        for (const { value } of page.items) counts[value.state]++
        if (!page.cursor) return { ...counts, partial: false }
        after = page.cursor
      }
      return { ...counts, partial: true }
    })
  }

  receipt(id: string, generation: string): Promise<EffectReceipt | undefined> {
    identifier(id, 'effect ID')
    identifier(generation, 'effect generation')
    return this.storage.transaction(this.instanceId, transaction => this.receiptInTransaction(transaction, id, generation))
  }

  receiptInTransaction(transaction: AsyncTx, id: string, generation: string) {
    identifier(id, 'effect ID')
    identifier(generation, 'effect generation')
    return transaction.get<EffectReceipt>('effect-receipt', this.receiptKey(id, generation))
  }

  /** Reconcile one unknown external outcome under its original Effect identity and idempotency key. */
  async reconcile(id: string, generation: string, options: { allowPending?: boolean; inspectOnly?: boolean } = {}): Promise<boolean> {
    identifier(id, 'effect ID')
    identifier(generation, 'effect generation')
    const inspectOnly = options.inspectOnly === true
    const allowPending = !inspectOnly && options.allowPending === true
    const matches = (effect: Effect) => effect.id === id && effect.generation === generation
      && (!inspectOnly || effect.stream === 'outbox')
      && (effect.state === 'unknown' || allowPending && effect.state === 'pending' && effect.attempts > 0)
    let queueKey: string | undefined
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10 && queueKey === undefined; pageCount++) {
      const page = await this.list(cursor)
      const match = page.items.find(matches)
      if (match) queueKey = match.queueKey
      else if (page.cursor === undefined) break
      else cursor = page.cursor
    }
    if (queueKey === undefined) return false
    const claimed = await this.storage.transaction(this.instanceId, async transaction => {
      const current = await transaction.get<Effect>('effect', queueKey!)
      if (!current || !matches(current)) return undefined
      return this.claim(transaction, queueKey!, undefined, inspectOnly ? 'inspect' : 'manual')
    })
    if (!claimed || claimed.id !== id || claimed.generation !== generation) return false
    const result = await this.invoke(claimed, inspectOnly)
    await this.settle(claimed, result, inspectOnly)
    return (await this.receipt(id, generation))?.state === 'done'
  }

  private async nodeRelayIn(transaction: AsyncTx, ticketId: string, operationId: string) {
    let after: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<Effect>('effect', { limit: 100, ...(after ? { after } : {}) })
      const effect = page.items.find(({ value }) => value.stream === 'relay' && value.scope === ticketId
        && value.payload.ticketId === ticketId && digest([value.id, value.generation]) === operationId)?.value
      if (effect) return !effect.owner || effect.owner === this.owner ? effect : undefined
      if (!page.cursor) return
      after = page.cursor
    }
    throw new CoreError('QUEUE_FULL', 'The node relay recovery exceeded its bounded effect scan.')
  }

  /** The new fenced Host may poll an existing node run before its predecessor's relay lease expires. */
  async reclaimNodeRelayIn(transaction: AsyncTx, ticketId: string, operationId: string, epoch: number) {
    const lease = await transaction.get<HostLeaseRecord>('host-lease', hostLeaseKey(this.instanceId))
    const takeover = await loadHostTakeover(transaction, this.instanceId, epoch)
    if (transaction.instanceId !== this.instanceId || lease?.epoch !== epoch || lease.releasedAt !== undefined
      || takeover?.state !== 'pending' || takeover.previousEpoch === undefined || takeover.previousEpoch >= epoch) {
      throw new CoreError('STALE_HOST', 'A current Host takeover is required to reclaim the original node relay.')
    }
    const effect = await this.nodeRelayIn(transaction, ticketId, operationId)
    if (!effect || !this.handlers.relay?.reconcile || effect.state === 'failed') return false
    const resumed = { ...effect, state: 'unknown' as const, availableAt: this.now(),
      reason: 'The replacement Host is polling the original Worker node run.' }
    delete resumed.token
    delete resumed.leaseUntil
    await transaction.replace('effect', effect.queueKey, resumed)
    await this.writeReceipt(transaction, resumed, 'unknown', resumed.reason)
    return true
  }

  /** A terminal device receipt may arrive before the replacement Host's polling relay leaves the queue. */
  async settleStoppedNodeRelayIn(tx: AsyncTx, assignment: Assignment) {
    const { ticketId, id, generation, nodeId, sessionId } = assignment
    if (!nodeId || tx.instanceId !== this.instanceId || await tx.get('worker-node-event', 'active:' + ticketId)) return
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    const current = await tx.get<Assignment>('assignment', ticketId)
    if (ticket?.constraint?.kind !== 'stopped' || !ticket.constraint.stopId || current?.id !== id || current.state !== 'ended'
      || current.generation !== generation || current.sessionId !== sessionId || current.nodeId !== nodeId) return
    const stop = await tx.get<StopState>('stop-state', ticket.constraint.stopId)
    if (stop?.ticketId !== ticketId || stop.assignmentId !== id || stop.state !== 'stopped' || !stop.cancellationConfirmedAt
      || stop.pendingDeviceConfirmation || stop.resumedAt !== undefined || await operationBlockedIn(tx, ticketId)) return
    const runId = await tx.get<string>('worker-node-event', 'settled:' + ticketId)
    const run = runId && await tx.get<WorkerNodeRunRecord>('worker-node-run', runId)
    const lease = await tx.get<HostLeaseRecord>('host-lease', hostLeaseKey(this.instanceId))
    if (!run || run.runId !== runId || run.instanceId !== this.instanceId || run.nodeId !== nodeId || run.ticketId !== ticketId || run.assignmentId !== id
      || run.generation !== generation || run.sessionId !== sessionId || !run.endedAt || run.lastEvent || run.lastEventId
      || !['stopped', 'completed', 'failed'].includes(run.state) || !lease || lease.releasedAt !== undefined
      || run.hostEpoch !== String(lease.epoch)) return
    const effect = await this.nodeRelayIn(tx, ticketId, run.effectId)
    if (effect?.state !== 'unknown' || effect.payload.assignmentId !== undefined && effect.payload.assignmentId !== id) return
    await this.cancel(tx, effect)
  }

  private async writeReceipt(transaction: AsyncTx, effect: Effect, state: EffectReceipt['state'], reason?: string, transient = false) {
    const receipt: EffectReceipt = { id: effect.id, generation: effect.generation, state, attempts: effect.attempts,
      ...(transient ? { transient: true } : {}), ...(reason === undefined ? {} : { reason }) }
    if (effect.stream === 'outbox') {
      receipt.delivery = state === 'done' ? 'sent' : state === 'unknown' ? 'unknown'
        : state === 'superseded' || state === 'failed' && !transient ? 'dropped' : 'pending'
    }
    const key = this.receiptKey(effect.id, effect.generation)
    if (!await transaction.replace('effect-receipt', key, receipt)) await transaction.insert('effect-receipt', key, receipt)
  }

  private async releaseSlot(transaction: AsyncTx) {
    const count = await transaction.get<number>('effect-meta', 'count') ?? 0
    await transaction.replace('effect-meta', 'count', Math.max(0, count - 1))
  }

  private async hasEarlier(transaction: AsyncTx, effect: Effect, batchKeys: Set<string>): Promise<boolean> {
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<Effect>('effect', { limit: 100, ...(cursor === undefined ? {} : { after: cursor }) })
      for (const item of page.items) {
        if (item.id >= effect.queueKey) return false
        if (item.value.stream === effect.stream && item.value.scope === effect.scope && item.value.state !== 'failed' && !batchKeys.has(item.id)) return true
      }
      cursor = page.cursor
      if (cursor === undefined) return false
    }
    throw new CoreError('QUEUE_FULL', 'The ordered lane check exceeded the durable queue budget.')
  }

  private async claim(transaction: AsyncTx, queueKey: string, batchKeys = new Set<string>(),
    mode: 'scheduled' | 'manual' | 'inspect' = 'scheduled'): Promise<Effect | undefined> {
    if (this.stopped || this.paused || await this.gate?.paused(transaction)) return undefined
    const effect = await transaction.get<Effect>('effect', queueKey)
    if (!effect || effect.state === 'failed' || mode === 'scheduled' && effect.availableAt > this.now()) return undefined
    // Manual checks may bypass backoff, but an in-flight lookup still owns its lease.
    if (effect.leaseUntil !== undefined && effect.leaseUntil > this.now()) return undefined
    const inspectOnly = mode === 'inspect'
    if (inspectOnly && (effect.state !== 'unknown' || effect.stream !== 'outbox' || !this.handlers.outbox?.reconcile)) return undefined
    if (effect.owner && effect.owner !== this.owner) return undefined
    if (!effect.owner && !this.claimUnowned) return undefined
    if (!this.handlers[effect.stream]) return undefined
    if (effect.state === 'pending' && await this.gate?.hold?.(transaction, effect)) return undefined
    if (await this.hasEarlier(transaction, effect, batchKeys)) return undefined
    const recovering = effect.state === 'running' || effect.state === 'unknown'
    if (recovering && !this.handlers[effect.stream]?.reconcile) {
      effect.state = 'unknown'
      effect.reason = 'External outcome requires reconciliation with the original idempotency key.'
      await transaction.replace('effect', queueKey, effect)
      await this.writeReceipt(transaction, effect, 'unknown', effect.reason)
      return undefined
    }
    const attempts = recovering ? effect.reconcileAttempts ?? 0 : effect.attempts
    if (!inspectOnly && attempts >= this.maxAttempts) {
      effect.state = recovering ? 'unknown' : 'failed'
      effect.reason = 'The effect attempt budget was exhausted.'
      await transaction.replace('effect', queueKey, effect)
      await this.writeReceipt(transaction, effect, effect.state, effect.reason)
      return undefined
    }
    effect.state = recovering ? 'unknown' : 'running'
    if (!inspectOnly) {
      effect.attempts++
      if (recovering) effect.reconcileAttempts = (effect.reconcileAttempts ?? 0) + 1
    }
    effect.token = randomUUID()
    effect.leaseUntil = this.now() + this.timeoutMs + 1000
    if (!inspectOnly) effect.availableAt = effect.leaseUntil
    await transaction.replace('effect', queueKey, effect)
    return effect
  }

  private claimBatch(queueKey: string) {
    return this.storage.transaction(this.instanceId, async transaction => {
      if (this.paused || await this.gate?.paused(transaction)) return undefined
      const first = await this.claim(transaction, queueKey)
      if (!first) return undefined
      const batch = [first]
      const adapter = this.handlers[first.stream]?.batch
      if (!adapter || first.state === 'unknown') return batch
      const key = await adapter.key?.(transaction, first)
      if (adapter.key && key === undefined) return batch
      const limit = adapter.maxSize
      const batchKeys = new Set([first.queueKey])
      let cursor: string = first.queueKey
      for (let pageCount = 0; pageCount < 10 && batch.length < limit; pageCount++) {
        const page = await transaction.scan<Effect>('effect', { limit: 100, after: cursor })
        for (const entry of page.items) {
          const candidate = entry.value
          if (candidate.stream !== first.stream || candidate.state === 'failed') continue
          if (candidate.state !== 'pending') return batch
          if (adapter.key && await adapter.key(transaction, candidate) !== key) return batch
          const claimed = await this.claim(transaction, entry.id, batchKeys)
          if (!claimed) return batch
          batch.push(claimed); batchKeys.add(claimed.queueKey)
          if (batch.length === limit) return batch
        }
        if (!page.cursor) break
        cursor = page.cursor
      }
      return batch
    })
  }

  private async settle(effect: Effect, result: EffectResult, inspectOnly = false) {
    return this.storage.transaction(this.instanceId, async transaction => {
      const current = await transaction.get<Effect>('effect', effect.queueKey)
      if (!current || current.id !== effect.id || current.generation !== effect.generation || current.token !== effect.token) return false
      if (result.type === 'success') {
        await transaction.remove('effect', effect.queueKey)
        await this.releaseSlot(transaction)
        await transaction.replace('effect-key', this.key(effect), { queueKey: effect.queueKey, completed: effect })
        await this.writeReceipt(transaction, effect, 'done')
        return true
      }
      current.reason = result.reason.slice(0, 1024)
      // A defer means "not now", not "failed": keep the attempt budget intact so a bounded wait cannot exhaust it.
      if (!inspectOnly && result.type === 'defer') {
        current.attempts = Math.max(0, current.attempts - 1)
        if (effect.state === 'unknown' && current.reconcileAttempts) current.reconcileAttempts--
      }
      // Even a negative lookup must not turn an inspection into an implicit retry.
      const unresolved = inspectOnly || result.type === 'unknown' || (effect.state === 'unknown' && result.type !== 'not-applied')
      const exhausted = result.type === 'permanent' || current.attempts >= this.maxAttempts
      const state = unresolved ? 'unknown' : exhausted ? 'failed' : 'pending'
      current.state = state
      if (!inspectOnly) {
        current.availableAt = this.now() + (result.type === 'defer' ? 0 : Math.min(60000, this.retryDelayMs * 2 ** (current.attempts - 1)))
      }
      delete current.token
      delete current.leaseUntil
      await transaction.replace('effect', effect.queueKey, current)
      await this.writeReceipt(transaction, current, state, current.reason, result.type === 'transient')
      return state === 'failed'
    })
  }

  private async invoke(effect: Effect, inspectOnly = false): Promise<EffectResult> {
    const handler = this.handlers[effect.stream]
    const action = inspectOnly || effect.state === 'unknown' ? handler?.reconcile?.bind(handler) : handler?.execute.bind(handler)
    if (!action) return { type: 'permanent', reason: 'No adapter is configured for this effect stream.' }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => action(structuredClone(effect), { idempotencyKey: this.receiptKey(effect.id, effect.generation),
          signal: controller.signal, ...(inspectOnly ? { inspectOnly: true } : {}) })),
        new Promise<EffectResult>(resolve => { timer = setTimeout(() => { controller.abort(); resolve({ type: 'unknown', reason: 'The adapter deadline expired; reconcile before another execution.' }) }, this.timeoutMs) }),
      ])
      if (!result || !['success', 'transient', 'permanent', 'unknown', 'defer', 'not-applied'].includes(result.type) || result.type !== 'success' && typeof result.reason !== 'string' || result.type === 'not-applied' && effect.state !== 'unknown') return { type: 'unknown', reason: 'The adapter returned an invalid outcome.' }
      return result
    } catch { return { type: 'unknown', reason: 'The adapter threw without a confirmed external outcome.' } }
    finally { if (timer) clearTimeout(timer) }
  }

  private async invokeBatch(effects: Effect[]): Promise<EffectResult[]> {
    const first = effects[0]!
    if (effects.length === 1) return [await this.invoke(first)]
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const unknown = (): EffectResult[] => effects.map(() => ({ type: 'unknown', reason: 'The batch adapter did not confirm individual outcomes; reconcile before retrying.' }))
    try {
      const results = await Promise.race([
        this.handlers[first.stream]!.batch!.execute(structuredClone(effects), { signal: controller.signal }),
        new Promise<EffectResult[]>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(unknown()) }, this.timeoutMs) }),
      ])
      if (!Array.isArray(results) || results.length !== effects.length) return unknown()
      return effects.map((_effect, index) => {
        const result = results[index]
        return result && ['success', 'transient', 'permanent', 'unknown', 'defer'].includes(result.type) && (result.type === 'success' || typeof result.reason === 'string') ? result : { type: 'unknown', reason: 'The batch adapter returned no valid outcome for this item.' }
      })
    } catch { return unknown() }
    finally { if (timer) clearTimeout(timer) }
  }

  drain(): Promise<number> {
    if (this.stopped || this.paused) return Promise.resolve(0)
    if (this.ready) return this.ready.then(() => this.drain())
    if (this.scanning) {
      // Work may have committed after the current snapshot. One more scan serves all those wakes.
      const next = () => { this.nextPass = undefined; return this.drain() }
      this.nextPass ??= this.scanning.then(next, next)
      return this.nextPass
    }
    this.scanning = this.scanLanes()
    const pass = this.run(this.scanning)
    this.passes.add(pass)
    return pass.finally(() => { this.passes.delete(pass) })
  }

  private async scanLanes(): Promise<Map<string, Effect[]>> {
    const lanes = new Map<string, Effect[]>()
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await this.list(cursor)
      for (const effect of page.items) {
        const lane = JSON.stringify([effect.stream, effect.scope])
        const items = lanes.get(lane) ?? []
        items.push(effect)
        lanes.set(lane, items)
      }
      cursor = page.cursor
      if (cursor === undefined) break
    }
    return lanes
  }

  private async run(scan: Promise<Map<string, Effect[]>>): Promise<number> {
    let lanes: Map<string, Effect[]>
    try { lanes = await scan } finally { this.scanning = undefined }
    const results = await Promise.allSettled([...lanes].map(([lane, effects]) => this.runLane(lane, effects)))
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
    return results.reduce((count, result) => count + (result.status === 'fulfilled' ? result.value : 0), 0)
  }

  // Each lane is one independent attempt. A lane that is already running is left alone, so a slow Worker turn
  // cannot postpone effects that arrive later. Turn concurrency itself is bounded by the execution slots.
  private runLane(lane: string, effects: Effect[]): Promise<number> {
    if (this.activeLanes.has(lane)) return Promise.resolve(0)
    const task = this.attemptLane(effects).finally(() => { this.activeLanes.delete(lane) })
    this.activeLanes.set(lane, task)
    return task
  }

  private async attemptLane(effects: Effect[]): Promise<number> {
    let dispatched = 0
    for (const effect of effects) {
      if (this.stopped || this.paused) break
      const batch = await this.claimBatch(effect.queueKey)
      if (!batch?.length) {
        if (effect.state === 'failed') continue
        break
      }
      const results = await this.invokeBatch(batch)
      let released = true
      for (const [index, claimed] of batch.entries()) {
        if (!await this.settle(claimed, results[index]!)) released = false
        dispatched++
      }
      if (!released) break
    }
    return dispatched
  }

  start(): void {
    if (this.timer) return
    this.stopped = false
    this.timer = setInterval(() => this.wake(), this.scanIntervalMs)
    this.timer.unref()
    const scan = (async () => {
      try { await this.startup?.() } catch { /* A failed startup scan is retried by the next process start; the periodic pass only dispatches durable effects. */ }
    })()
    this.ready = scan
    this.passes.add(scan)
    void scan.then(() => {
      this.passes.delete(scan)
      if (this.ready === scan) this.ready = undefined
      if (!this.stopped) this.wake()
    })
  }

  wake(): void {
    if (!this.ready && !this.nextPass) void this.drain().catch(() => {})
  }

  async resume() {
    this.paused = false
    for (let index = 0; index < 10; index++) {
      if (await this.drain() === 0) return
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    await Promise.allSettled(this.passes)
    await Promise.allSettled(this.activeLanes.values())
  }
}
