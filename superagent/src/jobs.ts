import { recordRemoteOperationIn } from './operation-receipts.js'
import { CoreError, identifier } from './model.js'
import type { AsyncTx, Storage } from './storage.js'
import type { Artifact, LocalJob, LocalJobResult, RemoteJobObservation } from './local-environment.js'
import { BackgroundWork } from './background.js'
import { Previews, type PreviewRecord } from './previews.js'
import { createHash } from 'node:crypto'
import { canonicalJson } from './commands.js'

export type JobState = 'starting' | 'running' | 'cancelling' | 'exited' | 'cancelled' | 'unknown'
export type JobCancelReason = 'human' | 'worker' | 'deadline' | 'stop' | 'assignment-ended'

export interface JobStream { text: string; lossy: boolean }
export interface JobOutput { stdout: JobStream; stderr: JobStream }

/** One durable background job owned by the Assignment that started it. */
export interface JobRecord {
  background?: boolean
  resultDelivery?: JobResultDelivery
  id: string
  ticketId: string
  assignmentId: string
  generation: string
  environmentId: string
  environmentKind?: 'local' | 'remote'
  command: string
  state: JobState
  startedAt: number
  runtimeToken: string
  finishedAt?: number
  exitCode?: number | null
  cancelled?: boolean
  truncated?: boolean
  cancelReason?: JobCancelReason
  reason?: string
  output?: JobOutput
  /** Device ownership and local recovery evidence for a remote range. */
  remote?: RemoteJobObservation
}

export interface JobStart {
  ticketId: string
  assignmentId: string
  generation: string
  environmentId: string
  environmentKind?: 'local' | 'remote'
  command: string
  jobId: string
}

export interface JobsOptions {
  /** Background jobs allowed per Ticket at once. Defaults to 4. */
  maxPerTicket?: number
  /** How long background work may keep its Assignment after a turn. Defaults to 30 minutes. */
  waitMs?: number
}

/** The owner of the durable facts is told about completion and deadline, never the running process itself. */
export interface JobHandlers {
  settled(record: JobRecord): void
  deadline(record: JobRecord): void
  unknown?(record: JobRecord): void
}

export interface JobView {
  generation?: string
  resultDelivery?: JobResultDelivery
  id: string
  ticketId: string
  assignmentId: string
  command: string
  state: JobState
  settled: boolean
  succeeded: boolean
  startedAt: number
  finishedAt?: number
  exitCode?: number | null
  cancelled?: boolean
  truncated?: boolean
  cancelReason?: JobCancelReason
  reason?: string
  output: JobOutput
  remote?: RemoteJobObservation
}

const jobPrefix = (ticketId: string) => JSON.stringify(['job', ticketId])
export interface JobResultDelivery {
  resultVersion: string
  notifiedAt?: number
  consumed?: { assignmentId: string; generation: string; sessionId: string; turnId: string; at: number }
}

function jobResultVersion(record: JobRecord) {
  return createHash('sha256').update(canonicalJson([record.id, record.ticketId, record.assignmentId, record.generation,
    record.state, record.exitCode ?? null, record.output ?? null, record.finishedAt ?? null])).digest('hex')
}
const jobKey = (ticketId: string, jobId: string) => `${jobPrefix(ticketId)}:${jobId}`
const remotePrefix = (ticketId: string) => JSON.stringify(['remote-job', ticketId])
const remoteKey = (ticketId: string, jobId: string) => `${remotePrefix(ticketId)}:${jobId}`
const historyKey = (ticketId: string) => JSON.stringify(['job-history', ticketId])
interface JobHistory { ticketId: string; ids: string[] }
const emptyStream: JobStream = { text: '', lossy: false }
const settledStates: JobState[] = ['exited', 'cancelled']
const resultStates: JobState[] = [...settledStates, 'unknown']

/**
 * Durable background work. A job record spans start, bounded output/exit queries and settlement, and belongs to
 * the Assignment generation that launched it, so a late completion can be told apart from a newer Assignment's work.
 */
export class Jobs {
  readonly maxPerTicket: number
  readonly waitMs: number
  /** Jobs a single Ticket may report at once; older records stay in the store as evidence. */
  readonly maxRecords = 100
  private readonly handles = new Map<string, { job: LocalJob; record: JobRecord }>()
  private readonly pending = new Map<string, { job: LocalJob; record: JobRecord }>()
  private readonly starting = new Map<string, { ready: Promise<LocalJob | undefined>; resolve: (job?: LocalJob) => void;
    stopRequested: boolean; provided: boolean }>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly claims = new Set<string>()
  private readonly index: BackgroundWork
  readonly previews: Previews
  private handlers: JobHandlers | undefined
  constructor(private readonly storage: Storage, private readonly instanceId: string, readonly runtimeToken: string,
    options: JobsOptions = {}, private readonly now: () => number = Date.now) {
    this.maxPerTicket = options.maxPerTicket ?? 4
    this.waitMs = options.waitMs ?? 1800000
    if (!Number.isInteger(this.maxPerTicket) || this.maxPerTicket < 1 || this.maxPerTicket > 16) throw new CoreError('INVALID_CONFIG', 'Invalid background job budget.')
    if (!Number.isInteger(this.waitMs) || this.waitMs < 100 || this.waitMs > 3600000) throw new CoreError('INVALID_CONFIG', 'Invalid background job wait budget.')
    this.previews = new Previews(runtimeToken, now, jobId => this.hasHandle(jobId), { maxPerTicket: this.maxPerTicket })
    this.index = new BackgroundWork('job', async (tx, request) => {
      const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.id))
      if (record === undefined) return undefined
      if (await this.previews.isPreview(tx, request.ticketId, request.id)) return false
      return isActive(record.state)
    })
  }

  setHandlers(handlers: JobHandlers) { this.handlers = handlers }

  /** The budget is checked inside the starting transaction, so two overlapping starts cannot both be admitted. */
  async assertCapacity(tx: AsyncTx, ticketId: string) {
    await this.migrateLegacyIndex(tx, ticketId)
    const active = await this.activeJobs(tx, ticketId)
    if (active.length >= this.maxPerTicket) throw new CoreError('JOB_BUDGET', 'This Ticket already runs its declared number of background jobs.')
  }

  /** Previews are not execution work: they are excluded from admission, slot holding and cleanup by ownership. */
  private async activeJobs(tx: AsyncTx, ticketId: string) {
    const active = await this.index.active(tx, ticketId)
    const entries: { id: string; assignmentId: string }[] = []
    for (const entry of active) {
      if (!await this.previews.isPreview(tx, ticketId, entry.id)) entries.push(entry)
      else await this.index.remove(tx, ticketId, entry.id)
    }
    return entries
  }

  /** Reserve a stable identity before a local start can create a process range. */
  reserveLocalStart(jobId: string) {
    if (this.closing) throw new CoreError('UNAVAILABLE', 'The Host is shutting down.')
    identifier(jobId, 'jobId')
    let resolve!: (job?: LocalJob) => void
    const ready = new Promise<LocalJob | undefined>(finish => { resolve = finish })
    this.starting.set(jobId, { ready, resolve, stopRequested: false, provided: false })
  }

  /** Publishes a late start to a waiting stop, terminating it immediately if cancellation already won. */
  provideLocalStart(jobId: string, job: LocalJob) {
    const start = this.starting.get(jobId)
    if (!start) { job.terminate(); return }
    if (start.stopRequested) job.terminate()
    start.provided = true
    start.resolve(job)
  }

  localStartWasStopped(jobId: string) { return this.starting.get(jobId)?.stopRequested === true }

  finishLocalStart(jobId: string) {
    const start = this.starting.get(jobId)
    if (start && !start.provided) start.resolve()
    this.starting.delete(jobId)
  }

  /** Persist the start intent and capacity before the provider is allowed to spawn. */
  async beginLocal(tx: AsyncTx, request: JobStart): Promise<JobRecord> {
    identifier(request.ticketId, 'ticketId'); identifier(request.assignmentId, 'assignmentId'); identifier(request.environmentId, 'environmentId')
    await this.assertCapacity(tx, request.ticketId)
    const record: JobRecord = { id: request.jobId, ticketId: request.ticketId, assignmentId: request.assignmentId,
      generation: request.generation, environmentId: request.environmentId, background: true,
      ...(request.environmentKind ? { environmentKind: request.environmentKind } : {}),
      command: request.command, state: 'starting', startedAt: this.now(), runtimeToken: this.runtimeToken }
    await tx.insert('job', jobKey(record.ticketId, record.id), record)
    await this.index.add(tx, record.ticketId, { id: record.id, assignmentId: record.assignmentId })
    await this.remember(tx, record.ticketId, record.id)
    if (request.environmentKind === 'remote') {
      await tx.insert('remote-job', remoteKey(record.ticketId, record.id), { ticketId: record.ticketId, jobId: record.id })
    }
    return record
  }

  /** The committed intent can become running only while its original Assignment still owns it. */
  async activateLocal(tx: AsyncTx, request: { ticketId: string; jobId: string; job: LocalJob }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (this.closing || !record || record.state !== 'starting' || record.runtimeToken !== this.runtimeToken) return record
    const active: JobRecord = { ...record, state: 'running', ...(request.job.remote ? { remote: request.job.remote } : {}) }
    await tx.replace('job', jobKey(request.ticketId, request.jobId), active)
    this.pending.set(active.id, { job: request.job, record: active })
    return active
  }

  /** A failed start leaves an auditable unknown outcome unless a concurrent stop owns cancellation. */
  async failLocalStart(tx: AsyncTx, ticketId: string, jobId: string) {
    const record = await tx.get<JobRecord>('job', jobKey(ticketId, jobId))
    if (!record || record.state === 'cancelling' || !['starting', 'running'].includes(record.state)) return
    await tx.replace('job', jobKey(ticketId, jobId), { ...record, state: 'unknown', finishedAt: this.now(),
      reason: 'The local start did not confirm a managed process range; its outcome is unknown.' })
    await this.index.remove(tx, ticketId, jobId)
  }

  private async updateJob(tx: AsyncTx, record: JobRecord) {
    if (record.background !== false && resultStates.includes(record.state) && !await this.previews.isPreview(tx, record.ticketId, record.id)) {
      const resultVersion = jobResultVersion(record)
      if (record.resultDelivery?.resultVersion !== resultVersion) record.resultDelivery = { resultVersion }
      if (record.resultDelivery.notifiedAt === undefined && record.resultDelivery.consumed === undefined
        && (settledStates.includes(record.state) || record.cancelReason === 'deadline')
        && !['human', 'worker', 'stop', 'assignment-ended'].includes(record.cancelReason ?? '')) {
        const key = 'job-result:' + createHash('sha256').update(JSON.stringify([record.ticketId, record.id])).digest('hex')
        if (!await tx.get('work-command', key)) await tx.insert('work-command', key, { ticketId: record.ticketId, jobId: record.id })
      }
    }
    await tx.replace('job', jobKey(record.ticketId, record.id), record)
    await recordRemoteOperationIn(tx, record)
  }

  /** Persists the original remote identity before any start request can leave the Host. */
  async beginRemote(tx: AsyncTx, request: { ticketId: string; assignmentId: string; generation: string; environmentId: string
    command: string; jobId: string; remote: RemoteJobObservation; background?: boolean }) {
    identifier(request.ticketId, 'ticketId'); identifier(request.assignmentId, 'assignmentId'); identifier(request.environmentId, 'environmentId')
    await this.assertCapacity(tx, request.ticketId)
    const record: JobRecord = { id: request.jobId, ticketId: request.ticketId, assignmentId: request.assignmentId,
      generation: request.generation, environmentId: request.environmentId, environmentKind: 'remote', command: request.command,
      background: request.background ?? true,
      state: 'starting', startedAt: this.now(), runtimeToken: this.runtimeToken, remote: request.remote }
    await tx.insert('job', jobKey(record.ticketId, record.id), record)
    await recordRemoteOperationIn(tx, record)
    await tx.insert('remote-job', remoteKey(record.ticketId, record.id), { ticketId: record.ticketId, jobId: record.id })
    await this.index.add(tx, record.ticketId, { id: record.id, assignmentId: record.assignmentId })
    await this.remember(tx, record.ticketId, record.id)
    return record
  }

  async noteResultNotification(tx: AsyncTx, record: JobRecord) {
    const current = await this.getRaw(tx, record.ticketId, record.id)
    if (!current || !resultStates.includes(current.state) || jobResultVersion(current) !== jobResultVersion(record)) return
    const delivery = current.resultDelivery ?? { resultVersion: jobResultVersion(current) }
    if (delivery.consumed || delivery.notifiedAt !== undefined) return
    await tx.replace('job', jobKey(current.ticketId, current.id), { ...current,
      resultDelivery: { ...delivery, notifiedAt: this.now() } })
    await this.forgetResult(tx, current.ticketId, current.id)
  }

  async consumeResult(tx: AsyncTx, job: JobRecord, consumed: NonNullable<JobResultDelivery['consumed']>) {
    const current = await this.getRaw(tx, job.ticketId, job.id)
    if (!current || !resultStates.includes(current.state) || jobResultVersion(current) !== jobResultVersion(job)) {
      throw new CoreError('JOB_CHANGED', 'The background result changed before it was consumed.')
    }
    const delivery = current.resultDelivery ?? { resultVersion: jobResultVersion(current) }
    if (delivery.consumed) return
    await tx.replace('job', jobKey(current.ticketId, current.id), { ...current, resultDelivery: { ...delivery, consumed } })
    await this.forgetResult(tx, current.ticketId, current.id)
  }

  async forgetResult(tx: AsyncTx, ticketId: string, jobId: string) {
    const key = 'job-result:' + createHash('sha256').update(JSON.stringify([ticketId, jobId])).digest('hex')
    await tx.remove('work-command', key)
  }

  pendingResults(tx: AsyncTx, after = 'job-result:') {
    return tx.scan<{ ticketId: string; jobId: string }>('work-command', { after, limit: 100 })
  }

  /** Binds the committed start intent to the provider handle and only then watches the range. */
  async activateRemote(tx: AsyncTx, request: { ticketId: string; jobId: string; job: LocalJob; remote?: RemoteJobObservation }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record || record.state !== 'starting') return record
    const active: JobRecord = { ...record, state: 'running',
      ...(request.remote ? { remote: { ...record.remote, ...request.remote } } : {}) }
    await this.updateJob(tx, active)
    this.pending.set(active.id, { job: request.job, record: active })
    return active
  }

  /** A remote start whose response was lost stays unknown but keeps its index for original-ID reconciliation. */
  async failRemoteStart(tx: AsyncTx, request: { ticketId: string; jobId: string; reason: string }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record || record.state === 'exited' || record.state === 'cancelled') return record
    const failed: JobRecord = { ...record, state: 'unknown', finishedAt: this.now(), reason: request.reason }
    await this.updateJob(tx, failed)
    await this.index.remove(tx, request.ticketId, request.jobId)
    return failed
  }

  /**
   * Starts watching a job whose record committed. Watching only after commit means a rolled-back start leaves no
   * handle or timer behind, and nothing in memory claims a job the store does not know.
   */
  attach(record: JobRecord) {
    const pending = this.pending.get(record.id)
    if (!pending) return
    this.pending.delete(record.id)
    const { job } = pending
    this.handles.set(record.id, { job, record })
    const remoteWait = record.remote?.deadlineAt === undefined ? undefined : Math.max(100, record.remote.deadlineAt - this.now())
    const timer = setTimeout(() => { void this.expire(record.id) }, remoteWait ?? this.waitMs)
    timer.unref()
    this.timers.set(record.id, timer)
    // Settlement is written once, by whichever path observes it; a stale runtime never writes a newer fact.
    void job.done.then(result => this.settle(record.id, result), () => this.settle(record.id, { exitCode: null, cancelled: false, truncated: false, settled: false }))
  }

  /** A start whose record did not commit: the process range is ended and nothing comes to life in memory. */
  async abandon(job: LocalJob) {
    for (const [jobId, pending] of this.pending) if (pending.job === job) this.pending.delete(jobId)
    job.terminate()
    return job.waitForExit(AbortSignal.timeout(5000)).catch(() => false)
  }

  async get(tx: AsyncTx, ticketId: string, jobId: string): Promise<JobRecord | undefined> {
    const record = await tx.get<JobRecord>('job', jobKey(ticketId, jobId))
    return record && this.reconcile(tx, record)
  }

  async getRaw(tx: AsyncTx, ticketId: string, jobId: string): Promise<JobRecord | undefined> {
    return tx.get<JobRecord>('job', jobKey(ticketId, jobId))
  }

  /**
   * Reads the retained output tail without consuming it. A live job reads the provider's own bounded window, so
   * repeated queries return the same text instead of draining it from the process.
   */
  read(ticketId: string, jobId: string): Promise<JobView> {
    return this.storage.transaction(this.instanceId, async tx => {
      const record = await this.get(tx, ticketId, jobId)
      if (!record) throw new CoreError('NOT_FOUND', 'The background job does not belong to this Ticket.')
      const handle = this.handles.get(record.id)
      if (!handle || record.state === 'exited' || record.state === 'cancelled' || record.state === 'unknown') return this.viewOf(record)
      const read = handle.job.read()
      const remote = handle.job.remote
      return { ...this.facts(record), ...(remote ? { remote: { ...record.remote, ...remote } } : {}),
        output: { stdout: read.stdout, stderr: read.stderr } }
    })
  }

  listViews(ticketId: string) {
    return this.storage.transaction(this.instanceId, async tx => (await this.listIn(tx, ticketId))
      .filter(record => record.state !== 'starting' || record.environmentKind === 'remote')
      .map(record => this.viewOf(record)))
  }

  async hasActive(tx: AsyncTx, request: { ticketId: string; assignmentId?: string }) {
    await this.migrateLegacyIndex(tx, request.ticketId)
    return (await this.activeJobs(tx, request.ticketId))
      .some(entry => request.assignmentId === undefined || entry.assignmentId === request.assignmentId)
  }

  /**
   * Records the cancellation decision without claiming the range is gone. The job reads `cancelling` until
   * quiescence is confirmed; only `confirmCancelled` writes the terminal `cancelled` fact.
   */
  async requestCancel(tx: AsyncTx, request: { ticketId: string; jobId: string; reason: JobCancelReason }) {
    const record = await this.get(tx, request.ticketId, request.jobId)
    if (!record) throw new CoreError('NOT_FOUND', 'The background job does not belong to this Ticket.')
    if (!isActive(record.state)) return record
    const cancelling: JobRecord = { ...record, state: 'cancelling', cancelReason: request.reason }
    await this.updateJob(tx, cancelling)
    return cancelling
  }

  /** Records `cancelled` only after the managed range was observed empty; without that evidence it stays pending. */
  async confirmCancelled(tx: AsyncTx, request: { ticketId: string; jobId: string; output?: JobOutput }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record || record.state !== 'cancelling') return record
    const output = request.output ?? record.output
    const cancelled: JobRecord = { ...record, state: 'cancelled', cancelled: true, finishedAt: this.now(), ...(output ? { output } : {}),
      ...(record.cancelReason === 'deadline' ? { reason: 'The declared background wait expired; the process range was confirmed stopped and no result was accepted.' } : {}) }
    await this.updateJob(tx, cancelled)
    await this.index.remove(tx, request.ticketId, request.jobId)
    await tx.remove('remote-job', remoteKey(request.ticketId, request.jobId))
    return cancelled
  }

  /** A reattached remote range was observed quiet; this may arrive after the job was marked unknown. */
  async confirmRemoteCancelled(tx: AsyncTx, request: { ticketId: string; jobId: string; output?: JobOutput }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record || record.environmentKind !== 'remote' || !['starting', 'running', 'cancelling', 'unknown'].includes(record.state)) {
      return record
    }
    const cancelled: JobRecord = { ...record, state: 'cancelled', cancelled: true, finishedAt: this.now(),
      ...(request.output ? { output: request.output } : {}) }
    await this.updateJob(tx, cancelled)
    await this.index.remove(tx, request.ticketId, request.jobId)
    await tx.remove('remote-job', remoteKey(request.ticketId, request.jobId))
    return cancelled
  }

  /** Adopts a still-live range by its original identity after a Host restart. */
  async adoptRemote(tx: AsyncTx, request: { ticketId: string; jobId: string; job: LocalJob, state: 'running' | 'cancelling',
    remote: RemoteJobObservation }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record || record.environmentKind !== 'remote' || settledStates.includes(record.state) || this.handles.has(record.id)) return record
    const adopted: JobRecord = { ...record, state: request.state, runtimeToken: this.runtimeToken,
      remote: { ...record.remote, ...request.remote, recoveredAt: this.now() },
      reason: 'The Host reattached to the original device range; its exit has not been observed by this process.' }
    await this.updateJob(tx, adopted)
    await this.index.add(tx, request.ticketId, { id: adopted.id, assignmentId: adopted.assignmentId })
    await this.remember(tx, request.ticketId, adopted.id)
    this.pending.set(adopted.id, { job: request.job, record: adopted })
    return adopted
  }

  /** A device-confirmed terminal fact for a range adopted from a previous Host. */
  async applyRemoteTerminal(tx: AsyncTx, request: { ticketId: string; jobId: string; state: 'exited' | 'cancelled' | 'unknown'
    remote: RemoteJobObservation; output?: JobOutput; exitCode?: number | null; reason?: string }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record) return record
    if (settledStates.includes(record.state)) return record
    const next: JobRecord = { ...record, state: request.state, finishedAt: this.now(), runtimeToken: this.runtimeToken,
      remote: { ...record.remote, ...request.remote, recoveredAt: this.now() },
      ...(request.output ? { output: request.output } : {}),
      ...(request.exitCode === undefined ? {} : { exitCode: request.exitCode }),
      ...(request.state === 'cancelled' ? { cancelled: true } : record.cancelled === undefined ? {} : { cancelled: record.cancelled }),
      ...(request.reason ? { reason: request.reason } : {}) }
    await this.updateJob(tx, next)
    await this.index.remove(tx, request.ticketId, request.jobId)
    if (request.state !== 'unknown') await tx.remove('remote-job', remoteKey(request.ticketId, request.jobId))
    return next
  }

  async markRemoteUnknown(tx: AsyncTx, request: { ticketId: string; jobId: string; remote: RemoteJobObservation; reason: string }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record || settledStates.includes(record.state)) return record
    // A late foreground failure adds no proof and would invalidate the stop's in-flight device inspection.
    if (record.state === 'unknown' && record.cancelReason === 'stop' && !request.remote.rangeSettled) return record
    const next: JobRecord = { ...record, state: 'unknown', finishedAt: this.now(),
      remote: { ...record.remote, ...request.remote, recoveredAt: this.now() }, reason: request.reason }
    await this.updateJob(tx, next)
    await this.index.remove(tx, request.ticketId, request.jobId)
    return next
  }

  /** Every remote record that may still need reconciliation, without first rewriting it as unknown. */
  async remoteRecords(tx: AsyncTx) {
    const records: JobRecord[] = []
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await tx.scan<{ ticketId: string; jobId: string }>('remote-job', { limit: 100, ...(cursor ? { after: cursor } : {}) })
      for (const item of page.items) {
        const record = await tx.get<JobRecord>('job', jobKey(item.value.ticketId, item.value.jobId))
        if (!record) {
          await tx.remove('remote-job', item.id)
          continue
        }
        if (!['starting', 'running', 'cancelling', 'unknown'].includes(record.state)) {
          await tx.remove('remote-job', item.id)
          continue
        }
        records.push(record)
      }
      cursor = page.cursor
      if (!cursor) return records.slice(0, 1000)
      if (pageCount === 9) throw new CoreError('JOB_BUDGET', 'The remote recovery scan exceeded its 1000-record budget.')
    }
    return records.slice(0, 1000)
  }

  /** Records the one durable question raised for an unobservable remote range. */
  async noteRecoveryQuestion(tx: AsyncTx, request: { ticketId: string; jobId: string; attentionId: string; evidence: string }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record?.remote) return record
    const next: JobRecord = { ...record, remote: { ...record.remote, recoveryQuestionId: request.attentionId,
      recoveryEvidence: request.evidence } }
    await this.updateJob(tx, next)
    return next
  }

  /**
   * A cancel whose range this Host could not observe becomes `unknown`: it is neither reported as stopped nor
   * left holding a slot, matching how an unprovable local execution is represented everywhere else.
   */
  async markUnconfirmed(tx: AsyncTx, request: { ticketId: string; jobId: string }) {
    const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, request.jobId))
    if (!record || record.state !== 'cancelling') return record
    const pending: JobRecord = { ...record, state: 'unknown', finishedAt: this.now(),
      reason: 'The cancellation was requested, but this Host could not confirm the process range stopped.' }
    await this.updateJob(tx, pending)
    await this.index.remove(tx, request.ticketId, request.jobId)
    return pending
  }

  async requestCancelTicket(tx: AsyncTx, request: { ticketId: string; reason: JobCancelReason }) {
    const active = await this.activeJobs(tx, request.ticketId)
    for (const job of active) await this.requestCancel(tx, { ticketId: request.ticketId, jobId: job.id, reason: request.reason })
    return active.map(job => job.id)
  }

  /** An Assignment that ended owns no more background work, so its jobs stop with it and cannot wake a successor. */
  async requestCancelAssignment(tx: AsyncTx, request: { ticketId: string; assignmentId: string; reason: JobCancelReason }) {
    const active = (await this.activeJobs(tx, request.ticketId))
      .filter(job => job.assignmentId === request.assignmentId)
    for (const job of active) await this.requestCancel(tx, { ticketId: request.ticketId, jobId: job.id, reason: request.reason })
    return active.map(job => job.id)
  }

  /**
   * A Host replacement adopts a still-observable remote range and binds it to the successor Assignment.
   * Only work this Host actually holds is moved; an old-runtime record is never presented as adopted.
   */
  async reassign(tx: AsyncTx, request: { ticketId: string; fromAssignmentId: string; assignmentId: string; generation: string }) {
    await this.migrateLegacyIndex(tx, request.ticketId)
    const records: JobRecord[] = []
    for (const entry of await this.index.active(tx, request.ticketId)) {
      const record = await tx.get<JobRecord>('job', jobKey(request.ticketId, entry.id))
      if (record) records.push(record)
    }
    const moved: string[] = []
    for (const record of records) {
      if (record.assignmentId !== request.fromAssignmentId || !isActive(record.state) || record.runtimeToken !== this.runtimeToken) continue
      const next: JobRecord = { ...record, assignmentId: request.assignmentId, generation: request.generation }
      await this.updateJob(tx, next)
      await this.index.add(tx, record.ticketId, { id: record.id, assignmentId: request.assignmentId })
      await this.remember(tx, record.ticketId, record.id)
      moved.push(record.id)
    }
    return moved
  }

  /** Retains one managed job as an explicit preview and removes it from the execution-work index. */
  async retainAsPreview(tx: AsyncTx, request: { ticketId: string; jobId: string; assignmentId: string; generation: string; purpose: string; artifact: Artifact }): Promise<PreviewRecord> {
    const record = await this.get(tx, request.ticketId, request.jobId)
    if (!record || record.state !== 'running' || record.runtimeToken !== this.runtimeToken
      || record.assignmentId !== request.assignmentId || record.generation !== request.generation) {
      throw new CoreError('NOT_FOUND', 'A preview needs a live managed job of this Assignment.')
    }
    const preview = await this.previews.start(tx, { job: record, purpose: request.purpose, artifact: request.artifact })
    await this.index.remove(tx, request.ticketId, request.jobId)
    return preview
  }

  /** Applies the preview's wait exemption only after its durable record committed. */
  async clearPreviewWait(ticketId: string, jobId: string) {
    if (!await this.storage.transaction(this.instanceId, transaction => this.previews.isPreview(transaction, ticketId, jobId))) return
    this.clearTimer(jobId)
  }

  private clearTimer(jobId: string) {
    const timer = this.timers.get(jobId)
    if (timer) clearTimeout(timer)
    this.timers.delete(jobId)
  }

  private hasHandle(jobId: string) {
    return this.handles.has(jobId) || this.pending.has(jobId) || this.starting.has(jobId) || this.claims.has(jobId)
  }

  hasLiveRange(jobId: string) {
    return this.hasHandle(jobId)
  }

  /** Keeps a foreground start intent from being mistaken for an abandoned record before its tool call returns. */
  holdExternal(jobId: string) { this.claim(jobId) }

  releaseExternal(jobId: string) { this.claims.delete(jobId) }

  /** The preview index also keeps a job out of the active index if it was retained before the first read. */
  async isPreview(tx: AsyncTx, ticketId: string, jobId: string) {
    return this.previews.isPreview(tx, ticketId, jobId)
  }

  /**
   * Terminates the named ranges and returns only the ids whose managed range was observed empty, with the
   * output tail read before the handle is dropped. An id this runtime never held has no evidence, so it is
   * never reported as stopped.
   */
  async stopRanges(jobIds: string[]): Promise<{ jobId: string; output?: JobOutput }[]> {
    const ranges = jobIds.flatMap(jobId => {
      const starting = this.starting.get(jobId)
      if (starting) starting.stopRequested = true
      const handle = this.handles.get(jobId)
      if (handle) return [{ jobId, job: handle.job, starting }]
      // A committed start can be stopped before `attach` receives its process handle.
      const pending = this.pending.get(jobId)
      return pending || starting ? [{ jobId, job: pending?.job, starting }] : []
    })
    // The ids stay claimed while the ranges settle, so a concurrent read cannot mistake a job that is being
    // stopped for one this process no longer holds.
    for (const { jobId } of ranges) this.claim(jobId)
    const outcomes = await Promise.all(ranges.map(async ({ jobId, job, starting }) => {
      const deadline = AbortSignal.timeout(5000)
      const range = job ?? (starting ? await Promise.race([starting.ready,
        new Promise<undefined>(resolve => deadline.addEventListener('abort', () => resolve(undefined), { once: true }))]) : undefined)
      if (!range) return undefined
      range.terminate()
      const quiescent = await range.waitForExit(deadline).catch(() => false)
      const output = quiescent ? { stdout: readWindow(range, 'stdout'), stderr: readWindow(range, 'stderr') } : undefined
      return quiescent ? { jobId, ...(output ? { output } : {}) } : undefined
    }))
    for (const { jobId } of ranges) this.release(jobId, true)
    return outcomes.filter(outcome => outcome !== undefined)
  }

  /** Releases the stop claims once the terminal fact is committed; see `stopRanges`. */
  finishStopped(jobIds: string[]) {
    for (const jobId of jobIds) this.claims.delete(jobId)
  }

  /** Reset must also observe exit for late starts, pending handles and previews. */
  async shutdownForReset() {
    const starts = [...this.starting.values()].map(start => start.ready)
    const local = [...this.handles.values(), ...this.pending.values()].filter(({ record }) => !record.remote)
    this.shutdown()
    const deadline = AbortSignal.timeout(10000)
    const expired = new Promise<false>(resolve => deadline.addEventListener('abort', () => resolve(false), { once: true }))
    const confirmed = async () => {
      const ranges = new Set([...local.map(({ job }) => job), ...await Promise.all(starts)])
      const exits = await Promise.all([...ranges].map(job => job ? job.waitForExit(deadline) : true))
      return exits.every(Boolean)
    }
    if (!await Promise.race([confirmed(), expired])) throw new CoreError('UNAVAILABLE', 'A local process could not confirm exit.')
  }

  /** Terminates every managed range without writing business facts; used when this runtime shuts down. */
  shutdown() {
    this.closing = true
    for (const start of this.starting.values()) start.stopRequested = true
    for (const { job } of this.handles.values()) job.terminate()
    for (const { job } of this.pending.values()) job.terminate()
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.handles.clear()
    this.pending.clear()
    this.timers.clear()
    this.claims.clear()
  }

  /** Waits for preview ranges to become quiet without inventing a durable exit fact during shutdown. */
  async shutdownPreviews(jobIds: string[]) {
    this.closing = true
    await Promise.all(jobIds.map(async jobId => {
      const handle = this.handles.get(jobId)?.job
      handle?.terminate()
      if (handle) await handle.waitForExit(AbortSignal.timeout(10000)).catch(() => false)
      this.release(jobId)
    }))
  }

  private closing = false

  private release(jobId: string, keepClaim = false) {
    const handle = this.handles.get(jobId)
    this.handles.delete(jobId)
    this.pending.delete(jobId)
    if (!keepClaim) this.claims.delete(jobId)
    handle?.job.terminate()
    const timer = this.timers.get(jobId)
    if (timer) clearTimeout(timer)
    this.timers.delete(jobId)
  }

  /** Marks a range as still owned while it is being stopped, so a read does not mistake it for abandoned. */
  private claim(jobId: string) { this.claims.add(jobId) }

  /**
   * Imports the pre-T13 `job-active` index into the shared background index. A database written by the previous
   * release must not lose track of jobs that are still running, so the migration runs before any admission or read.
   */
  private async migrateLegacyIndex(tx: AsyncTx, ticketId: string) {
    const legacyKey = JSON.stringify(['job-active', ticketId])
    const legacy = await tx.get<{ ticketId: string; jobs: { id: string; assignmentId: string }[] }>('job-active', legacyKey)
    if (!legacy) return
    for (const entry of legacy.jobs ?? []) {
      const record = await tx.get<JobRecord>('job', jobKey(ticketId, entry.id))
      if (record && isActive(record.state)) await this.index.add(tx, ticketId, { id: entry.id, assignmentId: entry.assignmentId })
    }
    await tx.remove('job-active', legacyKey)
  }

  /** The declared wait expired: the range is terminated, and only confirmed quiescence becomes `cancelled`. */
  private async expire(jobId: string) {
    const handle = this.handles.get(jobId)
    if (!handle) return
    if (await this.storage.transaction(this.instanceId, transaction => this.previews.isPreview(transaction, handle.record.ticketId, jobId))) {
      this.clearTimer(jobId)
      return
    }
    const { ticketId } = handle.record
    await this.requestCancelInOwnTransaction(ticketId, jobId, 'deadline')
    const [confirmed] = await this.stopRanges([jobId])
    let expired: JobRecord | undefined
    try {
      expired = await this.storage.transaction(this.instanceId, async tx => {
        const current = await tx.get<JobRecord>('job', jobKey(ticketId, jobId))
        if (!current || current.state !== 'cancelling' || current.runtimeToken !== this.runtimeToken) return undefined
        return confirmed
          ? this.confirmCancelled(tx, { ticketId, jobId, ...(confirmed.output ? { output: confirmed.output } : {}) })
          : this.markUnconfirmed(tx, { ticketId, jobId })
      })
    } catch { /* The pending cancel stays visible as `cancelling`; the claim is dropped below either way. */ }
    finally { this.finishStopped([jobId]) }
    if (expired) this.handlers?.deadline(expired)
  }

  private async requestCancelInOwnTransaction(ticketId: string, jobId: string, reason: JobCancelReason) {
    try { await this.storage.transaction(this.instanceId, tx => this.requestCancel(tx, { ticketId, jobId, reason })) }
    catch { /* The owning command's own fact stays authoritative. */ }
  }

  private async settle(jobId: string, result: LocalJobResult) {
    const handle = this.handles.get(jobId)
    if (!handle) return
    if (this.closing) { this.release(jobId); return }
    let preview = false
    try {
      preview = await this.storage.transaction(this.instanceId, transaction => this.previews.isPreview(transaction, handle.record.ticketId, jobId))
    } catch {
      this.release(jobId)
      return
    }
    if (preview) {
      await this.settlePreview(handle.record.ticketId, jobId, result)
      return
    }
    let settled: JobRecord | undefined
    try {
      settled = await this.storage.transaction(this.instanceId, async tx => {
        const current = await tx.get<JobRecord>('job', jobKey(handle.record.ticketId, jobId))
        // A cancel, a stop or an older generation already wrote its own fact; keep it.
        if (!current || current.state !== 'running' || current.runtimeToken !== this.runtimeToken) return undefined
        const output = { stdout: readWindow(handle.job, 'stdout'), stderr: readWindow(handle.job, 'stderr') }
        const state: JobState = result.outcome ?? (result.cancelled ? 'cancelled' : result.settled ? 'exited' : 'unknown')
        let remote = handle.job.remote ? { ...current.remote, ...handle.job.remote } : current.remote
        const reason = result.reason ?? (!result.settled ? 'The process range did not confirm exit; its outcome is unknown.' : undefined)
        if (state === 'unknown' && remote && !remote.recovery) {
          const detail = reason ?? 'The device no longer knows this job; its result and process range cannot be observed.'
          remote = { ...remote, recovery: { observedAt: this.now(), kind: 'unverifiable', processAlive: 'unknown',
            rangeAlive: 'unknown', rangeEvidence: 'none', reason: detail } }
        }
        const next: JobRecord = { ...current, state, ...(output ? { output } : {}), exitCode: result.exitCode, cancelled: result.cancelled,
          truncated: result.truncated, finishedAt: this.now(), ...(remote ? { remote: { ...current.remote, ...remote } } : {}),
          ...(reason ? { reason } : {}) }
        await this.updateJob(tx, next)
        await this.index.remove(tx, handle.record.ticketId, jobId)
        return next
      })
    } catch { /* A lost settlement stays a live record; the next read reconciles it instead of inventing an outcome. */ }
    // A natural exit that arrives while the range is being stopped must not drop the stop's claim: the
    // confirming transaction has not committed yet, and a read in that gap would otherwise write `unknown`.
    this.release(jobId, this.claims.has(jobId))
    if (settled) {
      if (settled.state === 'unknown') this.handlers?.unknown?.(settled)
      else this.handlers?.settled(settled)
    }
  }

  private async reconcile(tx: AsyncTx, record: JobRecord) {
    if (!isActive(record.state)) return record
    // A remote start has no handle until the device answers. Its committed intent is the only evidence
    // available in that window; downgrading it here would turn a slow start into a lost job.
    if (record.runtimeToken === this.runtimeToken && record.state === 'starting') return record
    // A record from an earlier runtime cannot be proven live; it stops counting as work this Host holds.
    // A record from THIS runtime with no handle is equally unprovable — a settlement that failed to commit
    // leaves exactly that, and reporting it `unknown` stops it holding a slot forever.
    if (record.runtimeToken === this.runtimeToken
      && (this.handles.has(record.id) || this.pending.has(record.id) || this.claims.has(record.id))) return record
    const recovered: JobRecord = { ...record, state: 'unknown', finishedAt: this.now(),
      reason: record.runtimeToken === this.runtimeToken
        ? 'This process no longer holds the job; its exit could not be recorded and is unknown.'
        : 'The Host restarted before this background job reported exit; its outcome is unknown.' }
    await this.updateJob(tx, recovered)
    await this.index.remove(tx, record.ticketId, record.id)
    return recovered
  }

  /** A preview exit is a durable review fact; it never announces a completion to the Worker. */
  private async settlePreview(ticketId: string, jobId: string, result: LocalJobResult) {
    const handle = this.handles.get(jobId)
    try {
      await this.storage.transaction(this.instanceId, async transaction => {
        const current = await transaction.get<JobRecord>('job', jobKey(ticketId, jobId))
        if (!current || current.state !== 'running' || current.runtimeToken !== this.runtimeToken) return
        const output = handle ? { stdout: readWindow(handle.job, 'stdout'), stderr: readWindow(handle.job, 'stderr') } : current.output
        const next: JobRecord = { ...current, state: result.cancelled ? 'cancelled' : result.settled ? 'exited' : 'unknown',
          ...(output ? { output } : {}), exitCode: result.exitCode, cancelled: result.cancelled, truncated: result.truncated, finishedAt: this.now(),
          ...(!result.settled ? { reason: 'The preview process range did not confirm exit; its outcome is unknown.' } : {}) }
        await transaction.replace('job', jobKey(ticketId, jobId), next)
        await this.previews.get(transaction, ticketId, jobId)
      })
    } finally { this.release(jobId, this.claims.has(jobId)) }
  }

  async listIn(tx: AsyncTx, ticketId: string): Promise<JobRecord[]> {
    identifier(ticketId, 'ticketId')
    const history = await tx.get<JobHistory>('background', historyKey(ticketId))
    // An index below the display capacity cannot be assumed complete: it may predate a record written by another
    // runtime or imported outside this class. Rebuild it from the durable records before trusting it.
    if (history && history.ids.length >= this.maxRecords) {
      const records: JobRecord[] = []
      for (const id of history.ids) {
        const record = await tx.get<JobRecord>('job', jobKey(ticketId, id))
        if (record) records.push(await this.reconcile(tx, record))
      }
      return this.order(records.map(record => ({ id: jobKey(ticketId, record.id), record })))
    }
    const ordered = this.order(await this.scanIn(tx, ticketId))
    await this.writeHistory(tx, ticketId, ordered.map(record => record.id))
    const records: JobRecord[] = []
    for (const record of ordered) records.push(await this.reconcile(tx, record))
    return records
  }

  /** Reads every retained record once, to seed the durable history index for a database written before it existed. */
  private async scanIn(tx: AsyncTx, ticketId: string) {
    const prefix = `${jobPrefix(ticketId)}:`
    const items: { id: string; record: JobRecord }[] = []
    let cursor = prefix
    for (;;) {
      const page = await tx.scan<JobRecord>('job', { limit: 100, after: cursor })
      for (const item of page.items) {
        // The cursor is a lower bound, not a prefix filter; another Ticket's key can sort inside this range.
        if (!item.id.startsWith(prefix)) continue
        items.push({ id: item.id, record: item.value })
      }
      if (!page.cursor || !page.cursor.startsWith(prefix)) break
      cursor = page.cursor
    }
    return items
  }

  private async remember(tx: AsyncTx, ticketId: string, ...ids: string[]) {
    const history = await tx.get<JobHistory>('background', historyKey(ticketId))
    const existing = history?.ids ?? this.order(await this.scanIn(tx, ticketId)).map(record => record.id)
    await this.writeHistory(tx, ticketId, existing, ids)
  }

  private async writeHistory(tx: AsyncTx, ticketId: string, existing: string[], appended: string[] = []) {
    const next: JobHistory = { ticketId, ids: [...existing.filter(id => !appended.includes(id)), ...appended].slice(-this.maxRecords) }
    if (!await tx.replace('background', historyKey(ticketId), next)) await tx.insert('background', historyKey(ticketId), next)
  }

  private order(items: { id: string; record: JobRecord }[]) {
    return items.map(item => item.record)
      .sort((left, right) => right.startedAt - left.startedAt || right.id.localeCompare(left.id))
      .slice(0, this.maxRecords)
      .sort((left, right) => left.startedAt - right.startedAt || left.id.localeCompare(right.id))
  }

  private viewOf(record: JobRecord): JobView {
    const window = record.output ?? { stdout: emptyStream, stderr: emptyStream }
    return { ...this.facts(record), output: { stdout: { ...window.stdout }, stderr: { ...window.stderr } } }
  }

  private facts(record: JobRecord): Omit<JobView, 'output'> {
    return { id: record.id, ticketId: record.ticketId, assignmentId: record.assignmentId, generation: record.generation,
      ...(record.resultDelivery ? { resultDelivery: structuredClone(record.resultDelivery) } : {}), command: record.command, state: record.state,
      // Only a confirmed exit or cancellation settles a job; a pending cancel or an unknown exit never reads as done.
      settled: settledStates.includes(record.state),
      succeeded: record.state === 'exited' && record.exitCode === 0 && !record.cancelled && !record.truncated,
      startedAt: record.startedAt, ...(record.finishedAt === undefined ? {} : { finishedAt: record.finishedAt }),
      ...(record.exitCode === undefined ? {} : { exitCode: record.exitCode }), ...(record.cancelled === undefined ? {} : { cancelled: record.cancelled }),
      ...(record.truncated === undefined ? {} : { truncated: record.truncated }), ...(record.cancelReason ? { cancelReason: record.cancelReason } : {}),
      ...(record.reason ? { reason: record.reason } : {}), ...(record.remote ? { remote: record.remote } : {}) }
  }
}

function isActive(state: JobState) {
  return state === 'starting' || state === 'running' || state === 'cancelling'
}

function readWindow(job: LocalJob, name: 'stdout' | 'stderr'): JobStream {
  const read = job.read()[name]
  return { text: read.text.slice(0, 8192), lossy: read.lossy }
}
