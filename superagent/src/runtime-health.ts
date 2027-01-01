import { createHash } from 'node:crypto'
import { aborted } from 'node:util'
import type { Engine } from './engine.js'
import type { JobRecord, Jobs } from './jobs.js'
import type { Deliveries } from './deliveries.js'
import type { EnvironmentLocation, ExecutionEnvironment } from './environment.js'
import { jobSnapshotIn, matchesRemoteOperation, type Assignment, type ReadyReport, type StopState } from './execution.js'
import type { MainWorkBrief, MainWorkCard, MainWorkItem, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'
import type { MainSourceHandoff } from './main-source.js'
import type { ChannelHealth } from './pollers.js'
import type { AsyncTx, Storage } from './storage.js'
import type { SupervisorObservationRecord } from './supervisor.js'
import type { WatchdogState } from './watchdog.js'
import { CoreError, type Work } from './model.js'
import { readOperationIn, remoteOperationId } from './operation-receipts.js'

export interface HealthRequest { instanceId: string; conversationId?: string; after?: string; limit?: number }
interface Device { environment: ExecutionEnvironment; label: string; pairedAt: number }
interface DeviceStatus { id: string; label: string; state: 'online' | 'offline' | 'unobservable'; confirmedAt: number | null }
interface Source { id: string; health: ChannelHealth }
interface Options {
  instanceId: string
  actorId: string
  engine: Engine
  storage: Storage
  database: 'sqlite' | 'postgres'
  watchdogConfigured: boolean
  remote: ReadonlyMap<string, Device>
  unavailable: ReadonlyMap<string, string>
  channels: () => { feishu?: Source; github?: Source; im?: Source }
  channelErrors: { feishu: boolean; github: boolean; im: boolean }
  providers: () => Promise<{ id: string; models: { model: string }[]; key?: { configured: boolean; optional?: boolean } }[]>
}

function changed(): never {
  throw new CoreError('WORK_VERSION_CHANGED', 'Work changed. Refresh to check the latest direction.')
}

// The board and this projection run in different transactions. Check ownership again before joining a Ticket.
async function currentWork(tx: AsyncTx, { brief, receipt, control }: MainWorkCard) {
  const owner = await tx.get<MainWorkBrief>('work-brief', brief.id)
  const stored = await tx.get<MainWorkReceipt>('work-receipt', brief.workItemId)
  const split = await tx.get<MainWorkSplit>('work-split', brief.id)
  const item = split && await tx.get<MainWorkItem>('work-item', brief.workItemId)
  if (!owner || owner.id !== brief.id || owner.instanceId !== tx.instanceId || receipt.workBriefId !== brief.id
    || (receipt.workItemId ?? brief.id) !== brief.workItemId || (stored?.status ?? 'missing') !== receipt.status
    || stored && (stored.workBriefId !== brief.id || (stored.workItemId ?? brief.id) !== brief.workItemId
      || stored.ticketId && stored.ticketId !== receipt.ticketId)
    || (split ? split.workBriefId !== brief.id || !split.itemIds.includes(brief.workItemId)
      || item?.id !== brief.workItemId || item.workBriefId !== brief.id || item.sourceEventId !== split.sourceEventId
      : brief.workItemId !== brief.id)) changed()
  const ticketId = receipt.ticketId
  if (!ticketId) {
    if (control) changed()
    return { owner, assignment: undefined, stop: undefined, ticket: undefined }
  }
  type Link = { workBriefId: string; workItemId?: string; ticketId?: string }
  const link = await tx.get<Link>('work-ticket', ticketId)
  const forward = split && await tx.get<Link>('work-item-ticket', brief.workItemId)
  if (link?.workBriefId !== brief.id || (link.workItemId ?? brief.id) !== brief.workItemId
    || (split || link.ticketId !== undefined) && link.ticketId !== ticketId
    || split && (!forward || forward.workBriefId !== brief.id || forward.workItemId !== brief.workItemId
      || forward.ticketId !== ticketId)) changed()
  if (!control) return { owner, assignment: undefined, stop: undefined, ticket: undefined }
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  const location = assignment?.environment
  const expected = control.assignment?.environment
  if (control.workItemId !== brief.workItemId || control.ticketId !== ticketId || ticket?.id !== ticketId
    || ticket.instanceId !== tx.instanceId || (ticket.directionVersion ?? 1) !== control.ticketVersion
    || assignment && assignment.ticketId !== ticketId || assignment?.id !== control.assignment?.id
    || assignment?.generation !== control.assignment?.generation || assignment?.sessionId !== control.assignment?.sessionId
    || assignment?.state !== control.assignment?.state || location?.id !== expected?.id || location?.kind !== expected?.kind
    || location?.root !== expected?.root || location?.deviceId !== expected?.deviceId
    || location?.deviceIncarnation !== expected?.deviceIncarnation) changed()
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
  const stop = head && await tx.get<StopState>('stop-state', head.stopId)
  if (head && (!stop || stop.ticketId !== ticketId || stop.instanceId !== tx.instanceId || stop.id !== head.stopId)
    || ticket.constraint?.kind === 'stopped' && (!stop || stop.resumedAt !== undefined
      || ticket.constraint.stopId && ticket.constraint.stopId !== stop.id)
    || control.stop && stop?.id !== control.stop.id
    || stop?.resumedAt !== undefined && (!stop.resumeCommandId || stop.state !== 'stopped' || stop.pendingDeviceConfirmation
      || stop.resumedAt < (stop.cancellationConfirmedAt ?? stop.requestedAt)
      || control.stop && control.stop.resumedAt === undefined)) changed()
  return { owner, assignment, stop, ticket }
}

async function remoteRanges(tx: AsyncTx, jobs: Jobs, assignment: Assignment, location: EnvironmentLocation, resumedAt?: number) {
  const { ticketId } = assignment
  const records = (await jobSnapshotIn(tx, ticketId)).filter(job => job.assignmentId === assignment.id
    && job.generation === assignment.generation && job.environmentKind === 'remote' && job.environmentId === location.id)
  const ranges = []
  const settled = (job: JobRecord) => Number(job.state === 'exited' || job.state === 'cancelled')
  records.sort((a, b) => settled(a) - settled(b) || b.startedAt - a.startedAt)
  for (const job of records.slice(0, jobs.maxRecords)) {
    const remote = job.remote
    const operationId = remoteOperationId(ticketId, job.id)
    const receipt = await readOperationIn(tx, operationId)
    if (!remote || remote.deviceId !== location.deviceId || remote.deviceIncarnation !== location.deviceIncarnation
      || !matchesRemoteOperation(job, receipt)) {
      ranges.push({ id: job.id, state: 'unknown', attached: false, revision: 0, evidence: { kind: 'identity-mismatch' } })
      continue
    }
    const external = receipt?.externalReceipt
    const state = receipt?.state === 'applied'
      ? external?.kind === 'remote' && external.jobId === job.id ? external.outcome : 'unknown'
      : receipt?.state === 'unknown' ? 'unknown' : job.state
    const resumed = receipt?.decision === 'stop' && resumedAt !== undefined && receipt.decidedAt !== undefined
      && receipt.decidedAt <= resumedAt && state !== 'unknown'
    const recovery = remote.recovery
    const applied = receipt?.state === 'applied'
    const attached = state === 'running' && jobs.hasLiveRange(job.id)
    const verifiedAt = applied ? receipt.updatedAt : receipt?.lastVerifiedAt
      ?? (recovery?.kind === 'live-process' ? recovery.observedAt
        : !recovery && state !== 'starting' && state !== 'unknown' ? remote.recoveredAt ?? job.finishedAt ?? job.startedAt : undefined)
    const evidence = { kind: applied ? 'receipt' : recovery?.kind ?? (verifiedAt !== undefined || attached ? 'device-state' : 'dispatch-intent'),
      ...(recovery ? { observedAt: recovery.observedAt, processAlive: recovery.processAlive,
        rangeAlive: recovery.rangeAlive, rangeEvidence: recovery.rangeEvidence } : {}) }
    ranges.push({ id: job.id, state, decision: resumed ? undefined : receipt?.decision, decidedAt: receipt?.decidedAt,
      verifiedAt, evidence, deadlineAt: remote.deadlineAt,
      attached, revision: receipt?.revision ?? 0, attempts: receipt?.attempts })
  }
  return ranges
}

async function currentDelivery(tx: AsyncTx, deliveries: Deliveries, card: MainWorkCard, assignment?: Assignment) {
  const { control, outcome } = card
  if (!control || !outcome?.reportId && control.attention?.status !== 'waiting') return
  if (outcome?.reportId) {
    const report = await tx.get<ReadyReport>('report', control.ticketId)
    if (!assignment || outcome.ticketId !== control.ticketId || outcome.workBriefId !== card.brief.id
      || (outcome.workItemId ?? outcome.workBriefId) !== card.brief.workItemId || report?.kind !== 'ready'
      || report.ticketId !== control.ticketId || report.id !== outcome.reportId || report.directionVersion !== control.ticketVersion
      || report.assignmentId !== assignment.id || report.sessionId !== assignment.sessionId) return
  } else if (control.attention?.unavailable || control.attention?.assignmentId !== assignment?.id
    || control.attention?.sessionId !== assignment?.sessionId) return
  const items = await deliveries.list(tx, control.ticketId)
  const delivery = items.findLast(item => {
    if (item.instanceId !== tx.instanceId || item.ticketId !== control.ticketId) return false
    if (outcome?.reportId) return (item.purpose === 'result' || item.purpose === 'answer')
      && item.reportId === outcome.reportId && item.directionVersion === control.ticketVersion
    return item.purpose === 'attention' && control.attention?.status === 'waiting' && item.attentionId === control.attention.id
  })
  if (delivery) return { state: delivery.state, sequence: delivery.sequence, reportId: delivery.reportId }
  if (outcome?.reportId && card.status === 'success') return { state: 'pending' as const, sequence: 0, reportId: outcome.reportId }
}

// Job output, credentials, physical locations and supervisor evidence stay on the Host.
export async function healthWorkIn(tx: AsyncTx, card: MainWorkCard, jobs: Jobs | undefined, deliveries: Deliveries) {
  const { brief, receipt, control, status } = card
  const { owner, assignment, stop, ticket } = await currentWork(tx, card)
  const location = assignment?.environment ?? card.executionLocation ?? card.executionSelection?.selected ?? brief.workspace?.environment
  const handoff = owner.sourceHandoffId ? await tx.get<MainSourceHandoff>('main-source-handoff', owner.sourceHandoffId) : undefined
  const ranges = jobs && assignment && location?.kind === 'remote'
    ? await remoteRanges(tx, jobs, assignment, location, stop?.resumedAt) : []
  const observation = control && await tx.get<SupervisorObservationRecord>('supervisor-observation',
    JSON.stringify(['supervisor-observation', control.ticketId]))
  const last = observation?.last
  const inspection = control && observation?.instanceId === tx.instanceId && observation.ticketId === control.ticketId
    && last?.ticketId === control.ticketId && last.snapshot?.ticketId === control.ticketId && last.snapshot.directionVersion === control.ticketVersion
    && last.snapshot.assignmentId === assignment?.id && last.snapshot.generation === assignment?.generation
    ? { finding: last.finding, at: last.at } : undefined
  return { id: brief.workItemId, title: brief.goal.slice(0, 160), ticketId: receipt.ticketId, status,
    ownerMainId: owner.mainId, sourceId: handoff?.instanceId === tx.instanceId && handoff.mainId === owner.mainId
      && handoff.id === owner.sourceHandoffId ? handoff.sourceInstanceId : undefined,
    environmentId: location?.id ?? brief.environmentId, environmentKind: location?.kind,
    deviceId: location?.deviceId, incarnation: location?.deviceIncarnation,
    generation: assignment?.generation, assignmentRevision: control?.assignment?.revision, ticketVersion: control?.ticketVersion, ranges,
    sessionId: assignment?.sessionId, assignmentState: assignment?.state, ticketState: ticket?.state,
    updatedAt: card.outcome?.updatedAt ?? card.update?.createdAt ?? assignment?.createdAt ?? brief.createdAt,
    stop: stop && stop.resumedAt === undefined ? { state: stop.state, pending: !!stop.pendingDeviceConfirmation,
      confirmed: stop.cancellationConfirmedAt !== undefined, at: stop.cancellationConfirmedAt ?? stop.requestedAt } : undefined,
    resumedAt: stop?.resumedAt, inspection, delivery: stop && stop.resumedAt === undefined
      ? undefined : await currentDelivery(tx, deliveries, card, assignment) }
}

export function createRuntimeHealth(options: Options) {
  const { actorId, instanceId, storage, engine, remote } = options
  const probes = new Map<Device, Promise<DeviceStatus>>()
  const controller = new AbortController()
  let recovery: Promise<void> | undefined

  function ensureOpen() {
    if (controller.signal.aborted) throw new CoreError('RUNTIME_CLOSED', 'The product Host is closed.')
  }

  async function checkDevice(id: string, device: Device, timeout: number): Promise<DeviceStatus> {
    const { environment, label, pairedAt } = device
    if (environment.kind !== 'remote' || environment.config.instanceId !== instanceId || environment.config.id !== id) {
      return { id, label, state: 'unobservable', confirmedAt: null }
    }
    const key = createHash('sha256').update(JSON.stringify([id, environment.deviceId, environment.deviceIncarnation, pairedAt])).digest('hex')
    let state: DeviceStatus['state'] = 'unobservable'
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)])
    try {
      const result = await Promise.race([environment.probe?.({ actorId, instanceId }, signal), aborted(signal, device)])
      if (result && typeof result.online === 'boolean') state = result.online ? 'online' : 'offline'
    } catch (error) {
      if (error instanceof CoreError && error.code === 'DEVICE_UNAVAILABLE') state = 'offline'
    }
    ensureOpen()
    if (signal.aborted) state = timeout === 3500 ? 'offline' : 'unobservable'
    const confirmedAt = await storage.transaction(instanceId, async tx => {
      const previous = await tx.get<number>('runtime-device-health', key)
      if (state !== 'online' || remote.get(id) !== device || controller.signal.aborted) return previous ?? pairedAt
      const now = Math.max(previous ?? pairedAt, Date.now())
      if (previous === undefined) await tx.insert('runtime-device-health', key, now)
      else await tx.replace('runtime-device-health', key, now)
      return now
    }).catch(() => null)
    return { id, label, state, confirmedAt }
  }
  function probe(id: string, device: Device, timeout = 3500) {
    const pending = probes.get(device)
    if (pending) return pending
    const request = checkDevice(id, device, timeout).finally(() => probes.delete(device))
    probes.set(device, request)
    return request
  }
  async function devices() {
    const values: DeviceStatus[] = []
    const entries = [...remote]
    const deadline = Date.now() + 3500
    for (let offset = 0; offset < entries.length; offset += 8) {
      ensureOpen()
      const batch = entries.slice(offset, offset + 8)
      const remaining = offset === 0 ? 3500 : deadline - Date.now()
      const results = await Promise.all(batch.map(([id, device]) => remaining > 0 ? probe(id, device, remaining)
        : { id, label: device.label, state: 'unobservable' as const, confirmedAt: null }))
      for (const [index, result] of results.entries()) if (remote.get(result.id) === batch[index]![1]) values.push(result)
    }
    for (const id of options.unavailable.keys()) {
      if (!remote.has(id)) values.push({ id, label: id, state: 'unobservable', confirmedAt: null })
    }
    return values
  }

  // Host-owned recovery continues with no clients. Concurrent observers share probes but cannot dispatch work.
  function recover() {
    if (recovery || !remote.size || controller.signal.aborted) return recovery
    recovery = engine.recoverRuntimeDevices(async id => {
      const device = remote.get(id)
      if (!device || controller.signal.aborted) return false
      const result = await probe(id, device)
      return result.state === 'online' && remote.get(id) === device && !controller.signal.aborted
    }).catch(() => { /* The next pass rechecks the durable jobs. */ }).finally(() => { recovery = undefined })
    return recovery
  }
  const timer = setInterval(recover, 10_000)
  timer.unref()

  async function read(request: HealthRequest, clientId?: string) {
    ensureOpen()
    if (request.instanceId !== instanceId) throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'The Instance does not match this Host.')
    const target = await engine.runtimeHealthTarget(request, clientId)
    ensureOpen()
    const registry = new Map(remote)
    const [initialLease, roles, providers, paired, monitoring] = await Promise.all([
      engine.getHostLease(), engine.runtimeHealthRoles().catch(() => null), options.providers().catch(() => null), devices(),
      storage.transaction(instanceId, async tx => ({
        run: (await tx.get<{ last?: { status: string; at: number } }>('supervisor-run', 'product-supervisor'))?.last,
        watchdog: options.watchdogConfigured
          ? (await tx.get<WatchdogState>('watchdog-state', JSON.stringify(['watchdog-state', instanceId])))?.last : undefined,
      })).catch(() => null),
    ])
    // Probe latency must not hide a stop or a receipt that arrived while the device was reconnecting.
    ensureOpen()
    const facts = await engine.runtimeWorkPage(target.mainId, request)
    const current = await engine.runtimeHealthTarget(request, clientId)
    if (current.mainId !== target.mainId || current.conversationId !== target.conversationId
      || facts.work.some(item => item.ownerMainId !== target.mainId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Main conversation changed.')
    }
    const [lease, head] = await Promise.all([engine.getHostLease(),
      storage.transaction(instanceId, tx => tx.get<{ seq: number }>('client-journal', 'head'))])
    ensureOpen()
    if (initialLease?.epoch !== lease?.epoch || initialLease?.token !== lease?.token || lease?.releasedAt !== undefined) {
      throw new CoreError('HOST_LEASED', 'Another Host has replaced this Host lease.')
    }
    if (String(head?.seq ?? 0) !== facts.position) changed()
    const now = Date.now()
    const channels = options.channels()
    const sources = (['feishu', 'github', 'im'] as const).map(kind => {
      const source = channels[kind]
      return { kind, state: options.channelErrors[kind] ? 'setup' : source?.health.state ?? 'unconfigured',
        confirmedAt: source?.health.lastSuccessAt ?? (kind === 'im' && source?.health.state === 'polling' ? now : undefined),
      }
    })
    const models = (['main', 'router', 'worker'] as const).map(role => {
      const model = roles?.roles[role]?.model
      const provider = providers?.find(item => item.id === model?.provider)
      const missing = !model || model.provider === 'unconfigured' || model.model === 'unconfigured' || provider?.key?.configured === false
        && !(provider.key.optional ?? provider.id !== 'deepseek-official')
      const failed = role === 'main' && facts.main.state === 'degraded'
        && /MODEL|PROVIDER|RATE_LIMIT|LLM|AUTHENTICATION|API_KEY/iu.test(facts.main.errorCode ?? '')
      const state = !roles ? 'unobservable' : missing ? 'unconfigured' : failed ? 'unavailable' : !providers ? 'unobservable'
        : !provider?.models.some(item => item.model === model.model) ? 'unavailable' : 'configured'
      return { role, state, confirmedAt: failed ? facts.main.updatedAt : state === 'unobservable' ? undefined : now }
    })
    const run = monitoring?.run
    const watchdog = monitoring?.watchdog
    return { instanceId, conversationId: target.conversationId, mainId: target.mainId, checkedAt: now,
      position: facts.position, epoch: lease?.epoch, hostAt: lease?.renewedAt ?? now, storage: options.database,
      hostExpiresAt: lease?.expiresAt, hostState: !lease ? 'unobservable' : lease.expiresAt <= now ? 'expired' : 'active',
      main: { state: facts.main.state, confirmedAt: facts.main.updatedAt }, models,
      devices: paired.filter(device => registry.get(device.id) === remote.get(device.id)), channels: sources,
      supervision: { state: run?.status ?? 'unobservable', confirmedAt: run?.at },
      watchdog: { state: options.watchdogConfigured ? watchdog?.kind ?? 'unobservable' : 'unconfigured', confirmedAt: watchdog?.at },
      work: facts.work.map(({ sourceId, ownerMainId: _owner, deviceId, incarnation, ...item }) => {
        const device = item.environmentId && remote.get(item.environmentId)?.environment
        const deviceChanged = item.environmentKind === 'remote' && !!device
          && (deviceId !== device.deviceId || incarnation !== device.deviceIncarnation)
        return { ...item, deviceChanged,
          channel: (['feishu', 'github', 'im'] as const).find(kind => sourceId && channels[kind]?.id === sourceId) }
      }), cursor: facts.cursor }
  }
  return { read, async close() {
    clearInterval(timer)
    controller.abort()
    await Promise.allSettled([recovery, ...probes.values()])
  } }
}
