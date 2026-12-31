import { createHash } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import type { RoleModel } from './config.js'
import type { EnvironmentLocation, EnvironmentProbe, ExecutionEnvironment } from './environment.js'
import { CoreError, identifier, type PathGrantOperation, type Work } from './model.js'
import type { PersistedRemoteEnvironmentState } from './remote-environment.js'
import { remoteProtocolVersion } from './remote-protocol.js'
import type { AsyncTx, Storage } from './storage.js'
import { checkedWorkerStatus, sameWorkerNode, workerNodeRun, type WorkerNodeDescription, type WorkerNodeIdentity,
  type WorkerNodeOperation, type WorkerNodeRequest, type WorkerNodeSnapshot } from './worker-node-protocol.js'

export const workerNodeFields = {
  'worker-node-list': ['instanceId', 'projectId'],
  'worker-node-register': ['instanceId', 'commandId', 'environmentId', 'expectedPairedAt', 'projectId', 'endpoint', 'expectedRevision'],
  'worker-node-control': ['instanceId', 'commandId', 'nodeId', 'action', 'expectedRevision'],
} as const

export interface WorkerNodeBinding extends WorkerNodeIdentity {
  nodeId: string
  pairedAt: number
  projectId?: string
  revision: number
  model: RoleModel
  endpoint: string
  permissions: PathGrantOperation[]
}

interface Registration extends WorkerNodeBinding {
  label: string
  lastContact: number
  status: 'active' | 'paused' | 'removed' | 'revoked'
  approvedRevision: number
  updatedAt: number
}

interface Receipt { fingerprint: string; nodeId: string; revision: number }
interface Pairing { state: PersistedRemoteEnvironmentState; pairedAt: number; label: string }
interface Project { id: string; environmentIds: string[]; remoteLinks?: (EnvironmentLocation & { pairedAt: number })[] }
interface Run {
  nodeId: string
  runId: string
  ticketId: string
  assignmentId: string
  generation: string
  sessionId: string
  state: string
  startedAt: number
  endedAt?: number
  lastContact?: number
  physicalSessionId?: string
  pid?: number
  failure?: string
  lastEvent?: string
  lastEventId?: string
}

export interface WorkerNodeSelection {
  actorId: string
  projectId?: string
  environmentId?: string
  environmentIds?: readonly string[]
  nodeId?: string
  candidates?: readonly string[]
  model: RoleModel
  endpoint: string
  requiredPermissions?: readonly PathGrantOperation[]
}

type CheckedPair = { environment: ExecutionEnvironment; pairedAt: number; label: string; pairingId: string; fingerprint: string }
type Probe = { observed?: EnvironmentProbe; description?: WorkerNodeDescription; error?: string; checkedAt: number }

const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const changed = () => new CoreError('ENVIRONMENT_CHANGED', 'The Worker device, pairing, project or model changed. Review the current node before using it.')
const denied = () => new CoreError('ENVIRONMENT_DENIED', 'The current actor and project have no active Worker node grant.')
const conflict = () => new CoreError('CONFIG_REVISION_CONFLICT', 'Worker node settings changed. Reload the current revision.')
const sameModel = (left: RoleModel, right: RoleModel) => left.provider === right.provider && left.model === right.model && left.effort === right.effort
const samePermissions = (left: readonly PathGrantOperation[], right: readonly PathGrantOperation[]) =>
  left.length === right.length && left.every(permission => right.includes(permission))

async function rows<T>(tx: AsyncTx, kind: 'worker-node' | 'worker-node-run') {
  const values: T[] = []
  let after: string | undefined
  do {
    const page: { items: { value: T }[]; cursor?: string } = await tx.scan<T>(kind, { limit: 100, ...(after ? { after } : {}) })
    values.push(...page.items.map(item => item.value))
    after = page.cursor
  } while (after)
  return values
}

/** Part of the pairing-removal transaction. Old receipts and unsettled runs keep their original node. */
export async function revokeWorkerNodesIn(tx: AsyncTx, environmentId: string, pairedAt: number) {
  for (const node of await rows<Registration>(tx, 'worker-node')) {
    if (node.environmentId === environmentId && node.pairedAt === pairedAt && node.status !== 'revoked') {
      await tx.replace('worker-node', node.nodeId, { ...node, status: 'revoked', revision: node.revision + 1, updatedAt: Date.now() })
    }
  }
}

function projectAllows(project: Project | undefined, pair: Pairing) {
  if (!project) return true
  const { id, root, deviceId, deviceIncarnation } = pair.state
  return project.environmentIds.includes(id) && project.remoteLinks?.some(link => link.id === id && link.root === root
    && link.kind === 'remote' && link.deviceId === deviceId && link.deviceIncarnation === deviceIncarnation && link.pairedAt === pair.pairedAt)
}

async function projectIn(tx: AsyncTx, projectId?: string) {
  if (projectId === undefined) return
  const project = projectId.startsWith('project-') ? await tx.get<Project>('workspace-registry', projectId) : undefined
  if (project?.id !== projectId || !Array.isArray(project.environmentIds)) throw denied()
  return project
}

function binding(node: Registration): WorkerNodeBinding {
  const { status: _status, label: _label, updatedAt: _at, lastContact: _contact, approvedRevision: _approval, ...selected } = node
  return selected
}

function matches(pair: CheckedPair, node: WorkerNodeBinding) {
  return pair.pairingId === node.pairingId && pair.pairedAt === node.pairedAt && pair.environment.deviceId === node.deviceId
    && pair.environment.deviceIncarnation === node.deviceIncarnation && pair.environment.config.root === node.root
}

const contactKey = (id: string, deviceId: string, incarnation: string, pairedAt: number) => digest([id, deviceId, incarnation, pairedAt])

function verified(node: WorkerNodeBinding, probe: Probe) {
  const { description, observed } = probe
  return !!(description && observed && sameWorkerNode(node, description.identity) && description.status.platform === 'linux'
    && node.endpoint === description.status.endpoint && sameModel(node.model, description.status.model)
    && samePermissions(node.permissions, observed.capabilities))
}

/** Device access and project access are checked on both sides of every network wait. */
export class WorkerNodes {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly actorId: string,
    private readonly environments: readonly ExecutionEnvironment[], private readonly admission?: (tx: AsyncTx) => Promise<void>) {}

  private async pairIn(tx: AsyncTx, id: string, project?: Project): Promise<CheckedPair | undefined> {
    const environment = this.environments.find(item => item.kind === 'remote' && item.config.id === id)
    if (!environment || environment.config.instanceId !== this.instanceId || !environment.config.allowedActorIds.includes(this.actorId)) return
    try { environment.authorize({ instanceId: this.instanceId, actorId: this.actorId }) } catch { return }
    const pair = await tx.get<Pairing>('product-remote-environment', id)
    if (!pair || !projectAllows(project, pair)) return
    const { state, pairedAt, label } = pair
    if (state.version !== remoteProtocolVersion || state.id !== id || state.instanceId !== this.instanceId
      || state.deviceId !== environment.deviceId || state.deviceIncarnation !== environment.deviceIncarnation
      || state.root !== environment.config.root || !state.allowedActorIds.includes(this.actorId)
      || !samePermissions(state.permissions, environment.config.permissions) || !environment.workerPairingMatches?.(state.pairingId)) return
    return { environment, pairedAt, label, pairingId: state.pairingId,
      fingerprint: [state.deviceId, state.deviceIncarnation, state.deviceKeyFingerprint].join(':') }
  }

  private async probe(pair: CheckedPair, signal = AbortSignal.timeout(5000)): Promise<Probe> {
    const { environment } = pair
    const actor = { instanceId: this.instanceId, actorId: this.actorId }
    let observed: EnvironmentProbe | undefined
    try {
      const status = await environment.probe?.(actor, signal)
      if (!status?.online) throw new CoreError('DEVICE_UNAVAILABLE', 'The device is offline.')
      if (status.version !== 'remote-v' + remoteProtocolVersion || status.fingerprint !== pair.fingerprint
        || status.root !== environment.config.root || !status.capabilities.every(item => environment.config.permissions.includes(item))) throw changed()
      observed = status
      if (!environment.describeWorker || !environment.requestWorker || !status.capabilities.includes('read')) {
        return { observed, error: 'UNSUPPORTED_CAPABILITY', checkedAt: Date.now() }
      }
      const description = await environment.describeWorker(actor, signal)
      const identity = description.identity
      if (identity.instanceId !== this.instanceId || identity.actorId !== this.actorId || identity.environmentId !== environment.config.id
        || identity.pairingId !== pair.pairingId || identity.deviceId !== environment.deviceId || identity.root !== status.root
        || identity.deviceIncarnation !== environment.deviceIncarnation || !identity.rootFingerprint
        || !/^[a-f0-9]{64}$/u.test(identity.rootFingerprint)) throw changed()
      const worker = checkedWorkerStatus(description.status)
      if (worker.platform !== 'linux') return { observed, error: 'WORKER_PLATFORM_UNSUPPORTED', checkedAt: Date.now() }
      return { observed, description: { identity, status: worker }, checkedAt: Date.now() }
    } catch (error) {
      return { ...(observed ? { observed } : {}), error: error instanceof CoreError ? error.code : 'DEVICE_UNAVAILABLE', checkedAt: Date.now() }
    }
  }

  private async confirmedAt(tx: AsyncTx, pair: CheckedPair, probe: Probe) {
    const { environment, pairedAt } = pair
    const key = contactKey(environment.config.id, environment.deviceId!, environment.deviceIncarnation!, pairedAt)
    const prior = await tx.get<number>('runtime-device-health', key)
    const at = Math.max(prior ?? pairedAt, probe.observed ? probe.checkedAt : pairedAt)
    if (at !== prior && probe.observed) {
      if (prior === undefined) await tx.insert('runtime-device-health', key, at)
      else await tx.replace('runtime-device-health', key, at)
    }
    return at
  }

  async assertCurrentIn(tx: AsyncTx, node: WorkerNodeBinding, existing = false) {
    if (tx.instanceId !== this.instanceId || node.actorId !== this.actorId || node.instanceId !== this.instanceId) throw denied()
    const current = await tx.get<Registration>('worker-node', node.nodeId)
    if (!current || current.status !== 'active' && !(existing && current.status === 'paused') || current.projectId !== node.projectId
      || !sameWorkerNode(current, node) || current.endpoint !== node.endpoint || !sameModel(current.model, node.model)
      || current.pairedAt !== node.pairedAt || !samePermissions(current.permissions, node.permissions)
      || (existing ? node.revision < current.approvedRevision || node.revision > current.revision : node.revision !== current.revision)) throw denied()
    const pair = await this.pairIn(tx, node.environmentId, await projectIn(tx, node.projectId))
    if (!pair || !matches(pair, current)) throw changed()
    return pair.environment
  }

  private async inventory(projectId?: string) {
    const pairs = await this.storage.transaction(this.instanceId, async tx => {
      await this.admission?.(tx)
      const project = await projectIn(tx, projectId)
      const paired: CheckedPair[] = []
      for (const environment of this.environments) {
        if (environment.kind !== 'remote') continue
        const pair = await this.pairIn(tx, environment.config.id, project)
        if (pair) paired.push(pair)
      }
      return paired
    })
    const probes = new Map<CheckedPair, Probe>()
    const deadline = AbortSignal.timeout(5000)
    for (let offset = 0; offset < pairs.length; offset += 8) {
      await Promise.all(pairs.slice(offset, offset + 8).map(async pair => probes.set(pair, await this.probe(pair, deadline))))
    }
    return this.storage.transaction(this.instanceId, async tx => {
      await this.admission?.(tx)
      const project = await projectIn(tx, projectId)
      const devices = []
      const confirmed = new Map<string, { pair: CheckedPair; probe: Probe; lastContact: number }>()
      for (const pair of pairs) {
        const { environment, pairedAt } = pair
        const environmentId = environment.config.id
        const current = await this.pairIn(tx, environmentId, project)
        if (!current || current.environment !== environment || pairedAt !== current.pairedAt || pair.pairingId !== current.pairingId) continue
        const probe = probes.get(pair)!
        const lastContact = await this.confirmedAt(tx, current, probe)
        confirmed.set(environmentId, { pair: current, probe, lastContact })
        const observed = probe.observed
        devices.push({ environmentId, label: current.label, pairedAt, deviceId: environment.deviceId, deviceIncarnation: environment.deviceIncarnation,
          root: environment.config.root, online: !!observed, lastContact, version: observed?.version,
          permissions: observed?.capabilities ?? [], toolCapacity: observed?.capacity ?? 'unknown',
          kind: probe.description ? 'worker' : probe.error === 'UNSUPPORTED_CAPABILITY' ? 'tools-only' : 'unverified',
          ...(probe.description ? { worker: probe.description.status } : { reason: probe.error }) })
      }
      const nodes = []
      const runs = await rows<Run>(tx, 'worker-node-run')
      for (const node of await rows<Registration>(tx, 'worker-node')) {
        if (node.instanceId !== this.instanceId || node.actorId !== this.actorId || projectId && node.projectId !== projectId) continue
        const current = confirmed.get(node.environmentId)
        let linked = current && matches(current.pair, node) ? current : undefined
        if (linked && node.projectId && !projectId) {
          const owner = await tx.get<Project>('workspace-registry', node.projectId)
          if (!owner || !await this.pairIn(tx, node.environmentId, owner)) linked = undefined
        }
        if (!linked && projectId) continue
        const probe = linked?.probe
        const authorized = !!probe && verified(node, probe)
        const capacity = authorized ? probe.description!.status.capacity : undefined
        const reason = node.status !== 'active' ? node.status : !linked ? 'PAIRING_UNAVAILABLE' : !authorized ? probe?.error ?? 'ENVIRONMENT_CHANGED'
          : capacity && capacity.active >= capacity.max ? 'WORKER_CAPACITY' : undefined
        const work = []
        const history = []
        for (const run of runs) {
          if (run.nodeId !== node.nodeId) continue
          const ticket = await tx.get<Work['ticket']>('ticket', run.ticketId)
          const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
          if (!trigger || trigger.instanceId !== this.instanceId || trigger.source.actorId !== this.actorId
            || trigger.source.sourceInstanceId !== 'product-desktop' || trigger.workspace?.projectId !== node.projectId) continue
          const entry = { runId: run.runId, ticketId: run.ticketId, assignmentId: run.assignmentId, generation: run.generation,
            sessionId: run.sessionId, state: run.state, startedAt: run.startedAt, lastContact: run.lastContact,
            physicalSessionId: run.physicalSessionId, pid: run.pid, endedAt: run.endedAt, failure: run.failure,
            settlesWhen: 'The original run confirms completion or cancellation and its pending effects are reconciled.' }
          if (run.endedAt !== undefined && run.state !== 'unknown') history.push(entry)
          else work.push(entry)
        }
        const lastContact = linked?.lastContact ?? await tx.get<number>('runtime-device-health',
          contactKey(node.environmentId, node.deviceId, node.deviceIncarnation, node.pairedAt)) ?? node.lastContact
        nodes.push({ nodeId: node.nodeId, revision: node.revision, label: node.label, projectId: node.projectId, status: node.status,
          environmentId: node.environmentId, deviceId: node.deviceId, deviceIncarnation: node.deviceIncarnation, root: node.root,
          pairedAt: node.pairedAt, lastContact, online: !!probe?.observed,
          version: authorized ? probe.description!.status.version : undefined, engine: 'dsh', model: node.model, endpoint: node.endpoint,
          permissions: authorized ? node.permissions : [], capacity, selectable: !reason, reason, work,
          history: history.sort((left, right) => right.startedAt - left.startedAt).slice(0, 20) })
      }
      return { nodes, devices }
    })
  }

  async select(input: WorkerNodeSelection): Promise<{ status: 'selected'; node: WorkerNodeBinding } | { status: 'waiting'; reason: string }> {
    if (input.actorId !== this.actorId) throw denied()
    const { nodes } = await this.inventory(input.projectId)
    const scoped = nodes.filter(node => node.projectId === input.projectId && (!input.nodeId || input.nodeId === node.nodeId)
      && (!input.environmentId || input.environmentId === node.environmentId) && (!input.candidates || input.candidates.includes(node.nodeId))
      && (!input.environmentIds || input.environmentIds.includes(node.environmentId)))
    const eligible = scoped.filter(node => node.selectable && node.endpoint === input.endpoint && sameModel(node.model, input.model)
      && input.requiredPermissions?.every(item => node.permissions.includes(item)) !== false)
    const load = (node: typeof eligible[number]) => node.capacity!.active / node.capacity!.max
    const choice = eligible.sort((a, b) => load(a) - load(b) || a.nodeId.localeCompare(b.nodeId))[0]
    if (!choice) return { status: 'waiting', reason: scoped.find(node => node.reason)?.reason
      ?? 'No approved Linux Worker node matches this project, working directory, model destination and required permissions.' }
    return this.storage.transaction(this.instanceId, async tx => {
      await this.admission?.(tx)
      const node = await tx.get<Registration>('worker-node', choice.nodeId)
      if (!node || node.revision !== choice.revision) return { status: 'waiting' as const, reason: 'The Worker node registration changed.' }
      await this.assertCurrentIn(tx, node)
      return { status: 'selected' as const, node: binding(node) }
    })
  }

  async dispatch(endpoint: keyof typeof workerNodeFields, payload: Record<string, unknown>) {
    if (payload.instanceId !== this.instanceId) throw denied()
    const allowed: readonly string[] = workerNodeFields[endpoint]
    if (!Object.hasOwn(workerNodeFields, endpoint) || Object.keys(payload).some(key => !allowed.includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Choose a supported Worker node operation and its fields.')
    }
    const { projectId, commandId, expectedRevision } = payload
    if (projectId !== undefined) identifier(projectId, 'projectId')
    if (endpoint === 'worker-node-list') return this.inventory(projectId)
    identifier(commandId, 'commandId')
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw conflict()
    const key = digest([this.actorId, commandId])
    const fingerprint = digest([endpoint, payload])
    const priorIn = async (tx: AsyncTx) => {
      await this.admission?.(tx)
      const prior = await tx.get<Receipt>('worker-node-command', key)
      if (prior && prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This Worker node command already has different input.')
      if (prior) return { nodeId: prior.nodeId, revision: prior.revision }
    }
    const prior = await this.storage.transaction(this.instanceId, priorIn)
    if (prior) return prior
    let checked: { pair: CheckedPair; probe: Probe } | undefined
    if (endpoint === 'worker-node-register') {
      const { environmentId, expectedPairedAt } = payload
      identifier(environmentId, 'environmentId')
      const pair = await this.storage.transaction(this.instanceId, async tx => this.pairIn(tx, environmentId, await projectIn(tx, projectId)))
      if (!pair || pair.pairedAt !== expectedPairedAt) throw changed()
      const probe = await this.probe(pair)
      if (!probe.description || !probe.observed) throw new CoreError(probe.error ?? 'UNSUPPORTED_CAPABILITY', 'A verified native Linux Worker runtime is required.')
      if (probe.description.status.endpoint !== payload.endpoint) throw changed()
      checked = { pair, probe }
    }
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const replay = await priorIn(tx)
      if (replay) return replay
      let node: Registration
      const updatedAt = Date.now()
      const revision = expectedRevision + 1
      if (checked) {
        const { pair, probe } = checked
        const { identity, status } = probe.description!
        const current = await this.pairIn(tx, identity.environmentId, await projectIn(tx, projectId))
        if (!current || current.pairedAt !== pair.pairedAt || current.environment !== pair.environment || current.pairingId !== pair.pairingId) throw changed()
        const nodeId = 'worker-node-' + digest([this.instanceId, this.actorId, identity.deviceId, identity.deviceIncarnation,
          identity.environmentId, identity.pairingId, projectId ?? null])
        const previous = await tx.get<Registration>('worker-node', nodeId)
        if ((previous?.revision ?? 0) !== expectedRevision || previous?.status === 'revoked') throw conflict()
        node = { ...identity, nodeId, revision, approvedRevision: revision, updatedAt, lastContact: probe.checkedAt, label: pair.label, status: 'active',
          pairedAt: pair.pairedAt, ...(projectId ? { projectId } : {}), model: status.model, endpoint: status.endpoint,
          permissions: probe.observed!.capabilities }
        await this.confirmedAt(tx, current, probe)
      } else {
        const { action, nodeId } = payload
        identifier(nodeId, 'nodeId')
        const previous = await tx.get<Registration>('worker-node', nodeId)
        if (!previous || previous.actorId !== this.actorId || previous.instanceId !== this.instanceId) throw denied()
        if (previous.revision !== expectedRevision || previous.status === 'revoked' || previous.status === 'removed') throw conflict()
        if (action !== 'pause' && action !== 'resume' && action !== 'remove') throw new CoreError('INVALID_INPUT', 'Choose pause, resume or remove.')
        if (action === 'resume') await this.assertCurrentIn(tx, previous, true)
        node = { ...previous, revision, updatedAt, status: action === 'pause' ? 'paused' : action === 'resume' ? 'active' : 'removed' }
      }
      if (!await tx.replace('worker-node', node.nodeId, node)) await tx.insert('worker-node', node.nodeId, node)
      const receipt = { nodeId: node.nodeId, revision }
      await tx.insert('worker-node-command', key, { ...receipt, fingerprint })
      return receipt
    })
  }

  async handoffDestinationsIn(tx: AsyncTx, ticketId: string, nodeId: string) {
    const source = await tx.get<WorkerNodeBinding>('worker-node-event', 'binding:' + ticketId)
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    const target = trigger?.workerNode
    const destinations = new Set<string>()
    if (!source || source.nodeId !== nodeId || !target || target.nodeId || trigger?.source.actorId !== this.actorId
      || trigger.target !== 'remote-only' || source.projectId !== trigger.workspace?.projectId
      || await tx.get('worker-node-event', 'active:' + ticketId)) return destinations
    try { await this.assertCurrentIn(tx, source, true) } catch { return destinations }
    for (const node of await rows<Registration>(tx, 'worker-node')) {
      if (node.environmentId === source.environmentId || node.projectId !== source.projectId
        || node.endpoint !== target.endpoint || !sameModel(node.model, source.model)
        || target.candidates && !target.candidates.includes(node.nodeId)
        || !source.permissions.every(permission => node.permissions.includes(permission))) continue
      try { await this.assertCurrentIn(tx, node) } catch { continue }
      destinations.add(node.environmentId)
    }
    return destinations
  }

  async controlIn(tx: AsyncTx, ticketId: string, nodeId: string) {
    const node = await tx.get<WorkerNodeBinding>('worker-node-event', 'binding:' + ticketId)
    const current = await tx.get<Registration>('worker-node', nodeId)
    const denied = { start: false, check: false, revision: current?.revision }
    if (!node || node.nodeId !== nodeId || node.actorId !== this.actorId || node.instanceId !== tx.instanceId
      || !current || current.status === 'revoked' || current.actorId !== this.actorId) return denied
    try {
      const pair = await this.pairIn(tx, node.environmentId, await projectIn(tx, node.projectId))
      if (!pair || !matches(pair, node)) return denied
      if (current.status !== 'active' || current.approvedRevision > node.revision) return { ...denied, check: true }
      await this.assertCurrentIn(tx, node, true)
      return { start: node.revision === current.revision, check: true, revision: current.revision }
    } catch { return denied }
  }

  async retiredIn(tx: AsyncTx, node: WorkerNodeBinding) {
    const current = await tx.get<Registration>('worker-node', node.nodeId)
    if (!current || current.actorId !== this.actorId || current.instanceId !== this.instanceId) return false
    return current.status === 'removed' || current.status === 'revoked' || node.revision < current.approvedRevision
  }

  // A removed registration can only settle the exact run recorded before removal. This still requires
  // the original device pairing, project access and a matching accounting event for an empty reply.
  private async cleanupIn(tx: AsyncTx, node: WorkerNodeBinding, operation: WorkerNodeOperation, request: WorkerNodeRequest) {
    if (operation === 'start' || node.instanceId !== tx.instanceId || node.actorId !== this.actorId) return
    const current = await tx.get<Registration>('worker-node', node.nodeId)
    if (!current || current.status === 'revoked' || current.actorId !== this.actorId || current.instanceId !== this.instanceId) return
    if (operation !== 'reply' && current.status !== 'removed' && node.revision >= current.approvedRevision) return
    const active = await tx.get<string>('worker-node-event', 'active:' + request.ticketId)
    const run = active && await tx.get<Run>('worker-node-run', active)
    if (!run || active !== request.runId || run.runId !== request.runId || run.ticketId !== request.ticketId
      || run.sessionId !== request.sessionId || run.assignmentId !== request.assignmentId || run.generation !== request.generation
      || run.nodeId !== node.nodeId || run.endedAt !== undefined) return
    if (operation === 'reply' && (!('eventId' in request) || request.value !== undefined || request.error !== undefined
      || run.lastEventId !== request.eventId || !['settle', 'cancel'].includes(run.lastEvent ?? ''))) return
    const original = await tx.get<WorkerNodeBinding>('worker-node-event', 'binding:' + run.ticketId)
    if (!original || canonicalJson(original) !== canonicalJson(node)) return
    const pair = await this.pairIn(tx, node.environmentId, await projectIn(tx, node.projectId))
    if (pair && matches(pair, node)) return pair.environment
  }

  async request(node: WorkerNodeBinding, operation: WorkerNodeOperation, request: WorkerNodeRequest,
    signal?: AbortSignal): Promise<WorkerNodeSnapshot> {
    if (!sameWorkerNode(node, request)) throw changed()
    const check = async (tx: AsyncTx) => {
      const cleanup = await this.cleanupIn(tx, node, operation, request)
      const dispatch = !cleanup && (operation === 'start' || operation === 'reply')
      if (dispatch) await this.admission?.(tx)
      const environment = cleanup ?? await this.assertCurrentIn(tx, node, operation !== 'start')
      const pair = await this.pairIn(tx, node.environmentId)
      if (!pair || pair.environment !== environment || !environment.requestWorker) throw changed()
      return { ...pair, dispatch }
    }
    const current = await this.storage.transaction(this.instanceId, check)
    // Poll and stop use the device's authenticated grant and exact run binding directly. A changed
    // model route must not prevent reading an outstanding receipt or asking the old run to stop.
    if (current.dispatch) {
      const probe = await this.probe(current, signal)
      if (!verified(node, probe)) throw new CoreError(probe.error ?? 'ENVIRONMENT_CHANGED', 'The Worker runtime could not be verified on the original node.')
      const refreshed = await this.storage.transaction(this.instanceId, check)
      if (refreshed.environment !== current.environment) throw changed()
    }
    const run = workerNodeRun(request)
    let wire: WorkerNodeRequest = run
    if (operation === 'start') {
      if (!('profile' in request) || !sameModel(node.model, request.profile.model) || request.endpoint !== node.endpoint) throw changed()
      const { text, messageId, profile, endpoint, tools, stepBudget, timeoutMs, usageScope, stepInputs } = request
      wire = { ...run, text, profile, endpoint, tools, ...(messageId ? { messageId } : {}), ...(usageScope ? { usageScope } : {}),
        ...(stepBudget !== undefined ? { stepBudget } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(stepInputs ? { stepInputs } : {}) }
    } else if (operation === 'reply') {
      if (!('eventId' in request)) throw changed()
      wire = { ...run, eventId: request.eventId, ...(request.value !== undefined ? { value: request.value } : {}), ...(request.error ? { error: request.error } : {}) }
    }
    const snapshot = await current.environment.requestWorker!(operation, wire, signal)
    await this.storage.transaction(this.instanceId, async tx => {
      if ((await check(tx)).environment !== current.environment) throw changed()
    })
    return snapshot
  }
}
