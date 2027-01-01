import { createHash } from 'node:crypto'
import type { RoleModel, RoleProfile } from './config.js'
import type { NativeTool, SessionTokenUsage, StepReceipt } from './native-sessions.js'
import type { UsageBudgetRequest, UsageBudgetScope } from './usage-budgets.js'
import { CoreError, identifier } from './model.js'
import { plainShape } from './remote-protocol.js'

/** Bound by the existing device pairing. Never accept these facts from the model. */
export interface WorkerNodeIdentity {
  instanceId: string
  environmentId: string
  pairingId: string
  actorId: string
  deviceId: string
  deviceIncarnation: string
  root: string
  rootFingerprint?: string
}

export interface WorkerNodeRun extends WorkerNodeIdentity {
  runId: string
  ticketId: string
  assignmentId: string
  generation: string
  sessionId: string
  hostEpoch: string
}

export interface WorkerNodeStart extends WorkerNodeRun {
  text: string
  messageId?: string
  profile: RoleProfile
  endpoint: string
  tools: Omit<NativeTool, 'execute'>[]
  stepBudget?: number
  timeoutMs?: number
  usageScope?: Partial<UsageBudgetScope>
  stepInputs?: boolean
}

export interface WorkerNodeStatus {
  version: 1
  platform: string
  engine: 'dsh'
  model: RoleModel
  endpoint: string
  capacity: { active: number; max: number }
}

export type WorkerNodeEvent = { id: string } & (
  | { kind: 'tool'; name: string; args: Record<string, unknown> }
  | { kind: 'collect' | 'validate' | 'delivered' }
  | { kind: 'before-model'; requestId: string }
  | { kind: 'requested'; receipt: StepReceipt }
  | { kind: 'persisted'; seq: number }
  | { kind: 'reserve'; request: UsageBudgetRequest }
  | { kind: 'settle'; requestId: string; usage?: SessionTokenUsage; durationMs: number }
  | { kind: 'cancel'; requestId: string }
)

export interface WorkerNodeReply extends WorkerNodeRun {
  eventId: string
  value?: unknown
  error?: { code: string; message: string }
}

export interface WorkerNodeSnapshot extends WorkerNodeRun {
  physicalSessionId: string
  state: 'running' | 'completed' | 'stopped' | 'failed' | 'unknown'
  startedAt: number
  endedAt?: number
  pid: number
  event?: WorkerNodeEvent
  result?: {
    status: string
    stepCount: number
    turnStartSeq?: number
    turnEndSeq?: number
    persisted?: boolean
    forkedSessionId?: string
  }
  error?: { code: string; message: string }
}

export interface WorkerNodeRuntime {
  status(): WorkerNodeStatus | Promise<WorkerNodeStatus>
  start(request: WorkerNodeStart): Promise<WorkerNodeSnapshot>
  poll(request: WorkerNodeRun): Promise<WorkerNodeSnapshot>
  reply(request: WorkerNodeReply): Promise<WorkerNodeSnapshot>
  stop(request: WorkerNodeRun): Promise<WorkerNodeSnapshot>
  close(): Promise<void>
}

export interface WorkerNodeDescription {
  identity: WorkerNodeIdentity
  status: WorkerNodeStatus
}

export type WorkerNodeOperation = 'start' | 'poll' | 'stop' | 'reply'
export type WorkerNodeRequest = WorkerNodeRun | WorkerNodeStart | WorkerNodeReply

export function workerNodeSessionId(run: WorkerNodeRun) {
  const { instanceId, environmentId, pairingId, actorId, sessionId } = run
  return 'node-worker-' + createHash('sha256').update(JSON.stringify([instanceId, environmentId, pairingId, actorId, sessionId])).digest('hex')
}

/** Project only wire identity. The Host keeps its registration and access records. */
export function workerNodeRun(run: WorkerNodeRun): WorkerNodeRun {
  const { instanceId, environmentId, actorId, deviceId, deviceIncarnation, pairingId, root, rootFingerprint,
    runId, ticketId, assignmentId, generation, sessionId, hostEpoch } = run
  return { instanceId, environmentId, actorId, deviceId, deviceIncarnation, pairingId, root,
    ...(rootFingerprint ? { rootFingerprint } : {}), runId, ticketId, assignmentId, generation, sessionId, hostEpoch }
}

export function sameWorkerNode(expected: WorkerNodeIdentity, current: WorkerNodeIdentity) {
  return current.instanceId === expected.instanceId && current.environmentId === expected.environmentId
    && current.actorId === expected.actorId && current.deviceId === expected.deviceId
    && current.deviceIncarnation === expected.deviceIncarnation && current.pairingId === expected.pairingId
    && current.root === expected.root && current.rootFingerprint === expected.rootFingerprint
}

const invalid = () => new CoreError('WORKER_NODE_PROTOCOL', 'The paired device returned an incompatible Worker runtime description.')

export function checkedWorkerStatus(value: unknown): WorkerNodeStatus {
  if (!plainShape(value, ['version', 'platform', 'engine', 'model', 'endpoint', 'capacity'])
    || value.version !== 1 || value.engine !== 'dsh' || typeof value.platform !== 'string'
    || typeof value.endpoint !== 'string' || !/^[a-f0-9]{64}$/u.test(value.endpoint)
    || !plainShape(value.model, ['provider', 'model', 'effort']) || !plainShape(value.capacity, ['active', 'max'])) throw invalid()
  const { active, max } = value.capacity
  if (typeof active !== 'number' || !Number.isSafeInteger(active) || active < 0 || typeof max !== 'number'
    || !Number.isSafeInteger(max) || max < 1 || active > max) throw invalid()
  identifier(value.model.provider, 'provider')
  identifier(value.model.model, 'model')
  if (value.model.effort !== undefined) identifier(value.model.effort, 'effort')
  return { version: 1, engine: 'dsh', platform: value.platform, endpoint: value.endpoint, capacity: { active, max },
    model: { provider: value.model.provider, model: value.model.model, ...(value.model.effort ? { effort: value.model.effort } : {}) } }
}
