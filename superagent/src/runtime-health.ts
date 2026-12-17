import { createHash } from 'node:crypto'
import type { Engine } from './engine.js'
import type { Jobs } from './jobs.js'
import type { Deliveries } from './deliveries.js'
import type { ExecutionEnvironment } from './environment.js'
import type { MainWorkCard } from './work-delegation.js'
import type { MainSourceHandoff } from './main-source.js'
import type { ChannelHealth } from './pollers.js'
import type { AsyncTx, Storage } from './storage.js'
import type { WatchdogState } from './watchdog.js'
import { CoreError } from './model.js'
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

// Project only the authorized card and its current Assignment. Job output and provider details stay on the Host.
export async function healthWorkIn(tx: AsyncTx, card: MainWorkCard, jobs: Jobs | undefined, deliveries: Deliveries) {
  const { brief, receipt, control, status } = card
  const ticketId = receipt.ticketId
  const assignment = control?.assignment
  const location = assignment?.environment ?? card.executionLocation
  const handoff = brief.sourceHandoffId ? await tx.get<MainSourceHandoff>('main-source-handoff', brief.sourceHandoffId) : undefined
  const ranges = []
  if (ticketId && jobs && assignment && control?.ticketId === ticketId) {
    for (const job of await jobs.listIn(tx, ticketId)) {
      if (job.environmentKind !== 'remote' || job.ticketId !== ticketId || job.assignmentId !== assignment.id
        || job.generation !== assignment.generation || job.environmentId !== location?.id) continue
      const operation = await readOperationIn(tx, remoteOperationId(ticketId, job.id))
      const receipt = operation?.ticketId === ticketId && operation.jobId === job.id ? operation : undefined
      const terminal = receipt?.externalReceipt?.kind === 'remote' && receipt.externalReceipt.jobId === job.id
        ? receipt.externalReceipt.outcome : undefined
      ranges.push({ id: job.id, state: terminal ?? job.state, decision: receipt?.decision,
        verifiedAt: receipt?.lastVerifiedAt ?? job.remote?.recoveredAt ?? job.finishedAt ?? job.startedAt,
        attached: jobs.hasLiveRange(job.id), revision: receipt?.revision ?? 0 })
    }
  }
  const delivery = ticketId ? (await deliveries.list(tx, ticketId)).filter(item => item.ticketId === ticketId
    && (!item.reportId || item.reportId === card.outcome?.reportId)).at(-1) : undefined
  return { id: brief.workItemId, title: brief.goal.slice(0, 160), ticketId, status,
    sourceId: handoff?.sourceInstanceId, environmentId: location?.id ?? brief.environmentId,
    generation: assignment?.generation, ticketVersion: control?.ticketVersion, ranges,
    updatedAt: card.outcome?.updatedAt ?? assignment?.createdAt ?? brief.createdAt,
    stop: control?.stop && control.stop.resumedAt === undefined ? { state: control.stop.state, pending: control.stop.pendingDeviceConfirmation,
      at: control.stop.cancellationConfirmedAt ?? control.stop.requestedAt } : undefined,
    delivery: delivery ? { state: delivery.state, sequence: delivery.sequence } : undefined }
}

export function createRuntimeHealth(options: Options) {
  const { actorId, instanceId, storage, engine, remote } = options
  const probes = new Map<Device, Promise<DeviceStatus>>()
  const controller = new AbortController()
  let recovery: Promise<void> | undefined

  async function checkDevice(id: string, device: Device): Promise<DeviceStatus> {
    const { environment, label, pairedAt } = device
    const key = createHash('sha256').update(JSON.stringify([id, environment.deviceId, environment.deviceIncarnation, pairedAt])).digest('hex')
    let state: DeviceStatus['state'] = 'unobservable'
    try {
      const result = await environment.probe?.({ actorId, instanceId }, AbortSignal.any([controller.signal, AbortSignal.timeout(3500)]))
      if (result) state = result.online ? 'online' : 'offline'
    } catch (error) {
      if (error instanceof CoreError && error.code === 'DEVICE_UNAVAILABLE') state = 'offline'
    }
    const confirmedAt = await storage.transaction(instanceId, async tx => {
      const previous = await tx.get<number>('runtime-device-health', key)
      if (state !== 'online' || remote.get(id) !== device || controller.signal.aborted) return previous ?? pairedAt
      const now = Date.now()
      if (previous === undefined) await tx.insert('runtime-device-health', key, now)
      else await tx.replace('runtime-device-health', key, now)
      return now
    })
    return { id, label, state, confirmedAt }
  }
  function probe(id: string, device: Device) {
    const pending = probes.get(device)
    if (pending) return pending
    const request = checkDevice(id, device).finally(() => probes.delete(device))
    probes.set(device, request)
    return request
  }
  async function devices() {
    const values: DeviceStatus[] = []
    const entries = [...remote]
    for (let offset = 0; offset < entries.length; offset += 8) {
      const batch = entries.slice(offset, offset + 8)
      const results = await Promise.all(batch.map(([id, device]) => probe(id, device)))
      for (const [index, result] of results.entries()) if (remote.get(result.id) === batch[index]![1]) values.push(result)
    }
    for (const id of options.unavailable.keys()) values.push({ id, label: id, state: 'unobservable', confirmedAt: null })
    return values
  }

  // Recovery belongs to the Host even while every client is disconnected. A read never starts a Worker.
  const timer = setInterval(() => {
    if (recovery || !remote.size) return
    recovery = engine.recoverRuntimeDevices(async id => {
      const device = remote.get(id)
      if (!device) return false
      const result = await probe(id, device)
      return result.state === 'online' && remote.get(id) === device && !controller.signal.aborted
    }).catch(() => { /* The next pass rechecks the durable jobs. */ }).finally(() => { recovery = undefined })
  }, 10_000)
  timer.unref()

  async function read(request: HealthRequest, clientId?: string) {
    const target = await engine.mainConversationMetadata(request, clientId)
    const [facts, lease, roles, providers, paired, monitoring] = await Promise.all([
      engine.runtimeWorkPage(target.mainId, request), engine.getHostLease(), engine.getRoleConfig().catch(() => null),
      options.providers().catch(() => null), devices(),
      storage.transaction(instanceId, async tx => ({
        run: (await tx.get<{ last?: { status: string; at: number } }>('supervisor-run', 'product-supervisor'))?.last,
        watchdog: options.watchdogConfigured
          ? (await tx.get<WatchdogState>('watchdog-state', JSON.stringify(['watchdog-state', instanceId])))?.last : undefined,
      })).catch(() => null),
    ])
    const current = await engine.mainConversationMetadata(request, clientId)
    if (current.mainId !== target.mainId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Main conversation changed.')
    const now = Date.now()
    const channels = options.channels()
    const sources = (['feishu', 'github', 'im'] as const).map(kind => {
      const source = channels[kind]
      return { kind, state: options.channelErrors[kind] ? 'setup' : source?.health.state ?? 'unconfigured',
        confirmedAt: source?.health.lastSuccessAt ?? (source?.health.state === 'polling' ? now : undefined),
      }
    })
    const models = (['main', 'router', 'worker'] as const).map(role => {
      const model = roles?.roles[role]?.model
      const provider = providers?.find(item => item.id === model?.provider)
      const missing = !model || model.provider === 'unconfigured' || provider?.key?.configured === false
        && !(provider.key.optional ?? provider.id !== 'deepseek-official')
      const failed = role === 'main' && facts.main.state === 'degraded'
        && /MODEL|PROVIDER|RATE_LIMIT|LLM|AUTHENTICATION/u.test(facts.main.errorCode ?? '')
      const state = !roles ? 'unobservable' : missing ? 'unconfigured' : failed ? 'unavailable' : !providers ? 'unobservable'
        : !provider?.models.some(item => item.model === model.model) ? 'unavailable' : 'configured'
      return { role, state }
    })
    const run = monitoring?.run
    const watchdog = monitoring?.watchdog
    return { instanceId, conversationId: target.conversationId, mainId: target.mainId, checkedAt: now,
      position: facts.position, epoch: lease?.epoch, hostAt: lease?.renewedAt ?? now, storage: options.database,
      main: { state: facts.main.state, confirmedAt: facts.main.updatedAt }, models, devices: paired, channels: sources,
      supervision: { state: run?.status ?? 'unobservable', confirmedAt: run?.at },
      watchdog: { state: options.watchdogConfigured ? watchdog?.kind ?? 'unobservable' : 'unconfigured', confirmedAt: watchdog?.at },
      work: facts.work.map(({ sourceId, ...item }) => ({ ...item,
        channel: (['feishu', 'github', 'im'] as const).find(kind => sourceId && channels[kind]?.id === sourceId) })), cursor: facts.cursor }
  }
  return { read, async close() {
    clearInterval(timer)
    controller.abort()
    await Promise.allSettled([recovery, ...probes.values()])
  } }
}
