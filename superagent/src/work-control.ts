import { createHash } from 'node:crypto'
import type { Attention } from './attention.js'
import type { BackgroundCheckpoint } from './background-budget.js'
import type { BrowserOperation } from './browser-resources.js'
import type { ClientIdentity } from './client-access.js'
import { interruptedValidation, localValidationIn } from './checkpoint-recovery.js'
import { commandTransaction } from './commands.js'
import type { Effect } from './effects.js'
import { isEnvironmentHandoffActive, loadEnvironmentHandoff } from './environment-handoff.js'
import { jobSnapshotIn, matchesRemoteOperation, type Assignment, type Execution, type StopState } from './execution.js'
import { isExecutionPaused } from './execution-pauses.js'
import { hostLeaseKey, type HostLeaseRecord } from './host.js'
import { isHostTakeoverPending } from './host-takeover.js'
import type { MainBinding } from './main-conversation.js'
import { navigationScope } from './main-navigation.js'
import type { MainSourceHandoff } from './main-source.js'
import { CoreError, identifier, type RecordKind, type Work } from './model.js'
import { listOperationsIn, operationBlockedIn, remoteOperationId } from './operation-receipts.js'
import type { AsyncTx, Storage } from './storage.js'
import type { SubagentRecord } from './subagents.js'
import { readSupervisionDiagnosticsIn, supervisionGrantedIn, type WorkCondition } from './supervision-diagnostics.js'
import { latestWorkCheckpoint } from './work-checkpoints.js'
import { dependencyState } from './work-dependencies.js'
import { workerModelRoutingIn } from './worker-model-pool.js'
import type { MainWorkBrief, MainWorkItem, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'
import { mcpBlockIn } from './worker-mcp-calls.js'
import { currentNodeRunIn } from './worker-node-execution.js'
import type { WorkerNodes } from './worker-nodes.js'

const addressFields = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId'] as const
export const workControlFields = {
  'work-control-read': [...addressFields, 'pendingCommandId'],
  'work-control-command': [...addressFields, 'commandId', 'action', 'expectedRevision', 'expectedTicketVersion', 'expectedGeneration'],
} as const

type Target = Record<typeof addressFields[number], string>
type Action = 'stop' | 'retry' | 'resume' | 'reconcile'
type Guard = (tx: AsyncTx) => Promise<void>
type ExecutionControl = Pick<Execution, 'reconcileRemoteStop' | 'reconcileRemoteWork' | 'validationAdmissionIn'> & {
  [K in 'stopTicket' | 'resumeTicket' | 'retryTicket']: (command: Parameters<Execution[K]>[0], guard: Guard) => Promise<unknown>
}
interface Options {
  storage: Storage
  instanceId: string
  actorId: string
  clientId?: string | undefined
  bindingIn(tx: AsyncTx, request: Target): Promise<MainBinding>
  assertAdmissionIn?(tx: AsyncTx): Promise<void>
  canRead(trigger: Work['trigger']): boolean
  canCommand: boolean
  execution: ExecutionControl | undefined
  workerNodes?: WorkerNodes
  remote: boolean
}
interface Pending {
  kind: 'job' | 'remote-job' | 'subagent' | 'browser' | 'mcp' | 'operation' | 'delivery' | 'turn' | 'handoff'
  id: string
  state: 'starting' | 'running' | 'cancelling' | 'pending' | 'unknown'
}
interface Receipt { target: string; fingerprint: string; action: Action; applied: boolean }
interface PauseLayer { scope: 'work' | 'project' | 'background' | 'all'; targetId?: string; paused: boolean; revision: number; updatedAt: number }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const checkKey = (ticketId: string) => `work-control-check:${digest(ticketId)}`
const unavailable = () => new CoreError('NOT_FOUND', 'This work is unavailable in the selected conversation.')
const stale = () => new CoreError('WORK_VERSION_STALE', 'Work changed. Review the current work before trying again.')
const forbidden = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot control this work.')

async function currentWork(tx: AsyncTx, target: Target, options: Options, write: boolean) {
  const { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId } = target
  if (instanceId !== tx.instanceId || instanceId !== options.instanceId) throw unavailable()
  if (options.remote && !options.clientId) throw forbidden()
  let canCommand = options.canCommand
  if (options.clientId) {
    await navigationScope(tx, options.actorId, options.clientId, write)
    if (!write && canCommand) {
      const client = await tx.get<ClientIdentity>('client', options.clientId)
      canCommand = !!client?.grants.find(grant => grant.instanceId === instanceId)?.capabilities.includes('command')
    }
  }
  const binding = await options.bindingIn(tx, target)
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (binding.instanceId !== instanceId || binding.conversationId !== conversationId || binding.mainId !== mainId
    || brief?.id !== workBriefId || brief.instanceId !== instanceId || brief.mainId !== mainId
    || brief.workspace && brief.workspace.instanceId !== instanceId) throw unavailable()

  const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
  const item = split && await tx.get<MainWorkItem>('work-item', workItemId)
  if (split ? split.workBriefId !== workBriefId || !split.itemIds.includes(workItemId) || item?.id !== workItemId
    || item.workBriefId !== workBriefId || item.sourceEventId !== split.sourceEventId
    || brief.sourceEventId && brief.sourceEventId !== split.sourceEventId : workBriefId !== workItemId) throw unavailable()
  type Link = { ticketId?: string; workItemId?: string; workBriefId: string }
  const belongs = (link: Link) => link.workBriefId === workBriefId && (link.workItemId ?? workBriefId) === workItemId
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', workItemId)
  const back = await tx.get<Link>('work-ticket', ticketId)
  const forward = await tx.get<Link>('work-item-ticket', workItemId)
  if (receipt?.status !== 'accepted' || !belongs(receipt) || (receipt.ticketId ?? forward?.ticketId) !== ticketId
    || !back || !belongs(back) || (split || back.ticketId !== undefined) && back.ticketId !== ticketId
    || (split || forward) && (!forward || !belongs(forward) || forward.ticketId !== ticketId)) throw unavailable()

  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  const sourceEventId = split?.sourceEventId ?? brief.sourceEventId
  if (!ticket || ticket.id !== ticketId || ticket.instanceId !== instanceId || !trigger || trigger.id !== ticket.triggerId
    || trigger.instanceId !== instanceId || trigger.source.actorId !== options.actorId || !options.canRead(trigger)
    || sourceEventId && trigger.eventId !== sourceEventId || brief.authorization && (brief.authorization.actorId !== trigger.source.actorId
      || brief.authorization.sourceInstanceId !== trigger.source.sourceInstanceId)
    || intent?.ticketId !== ticketId || intent.instanceId !== instanceId
    || assignment && (assignment.ticketId !== ticketId || !assignment.generation || !assignment.sessionId)) throw unavailable()
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
  const stopId = head?.stopId ?? ticket.constraint?.stopId
  const previous = stopId ? await tx.get<StopState>('stop-state', stopId) : undefined
  if (stopId && (!previous || previous.id !== stopId || previous.ticketId !== ticketId || previous.instanceId !== instanceId)) throw stale()
  const stop = previous && previous.resumedAt === undefined ? previous : undefined
  const attentionHead = await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticketId]))
  const attention = attentionHead && await tx.get<Attention>('attention', attentionHead.attentionId)
  const waiting = ticket.constraint?.kind === 'waiting-human' || intent.reason === 'waiting-human'
    || !!attentionHead && (!attention || attention.ticketId !== ticketId || attention.id !== attentionHead.attentionId || attention.status === 'waiting')
  const question = [attentionHead?.attentionId, attention?.sequence, attention?.status, attention?.directionVersion]
  return { ticket, intent, assignment, stop, previous, waiting, question, trigger, brief, canCommand }
}

// A pause followed by a release must invalidate a preview even if the effective boolean is unchanged.
async function pauseVersions(tx: AsyncTx, target: Target, brief: MainWorkBrief, trigger: Work['trigger']) {
  const keys = new Set(['layer:all:', `layer:work:${target.ticketId}`, `layer:work:${target.workItemId}`, `layer:work:${target.workBriefId}`])
  const project = brief.workspace?.projectId ?? trigger.workspace?.projectId
  if (project) keys.add(`layer:project:${project}`)
  const handoff = brief.sourceHandoffId && await tx.get<MainSourceHandoff>('main-source-handoff', brief.sourceHandoffId)
  if (trigger.proactive || trigger.source.kind === 'schedule' || trigger.deliveryOrigin?.source.kind === 'schedule'
    || handoff && handoff.sourceInstanceId.startsWith('schedule:')) keys.add('layer:background:')
  const versions = []
  for (const key of keys) versions.push([key, (await tx.get<PauseLayer>('execution-pause', key))?.revision ?? 0])
  return versions
}

async function* records<T>(tx: AsyncTx, kind: RecordKind, prefix = '') {
  let after = prefix
  while (true) {
    const page = await tx.scan<T>(kind, { after, limit: 100 })
    for (const row of page.items) {
      if (!row.id.startsWith(prefix)) return
      yield row.value
    }
    if (!page.cursor || !page.cursor.startsWith(prefix)) return
    after = page.cursor
  }
}

// A device receipt and the process range describe the same operation. Both must be quiet.
async function pendingWork(tx: AsyncTx, ticketId: string, assignment: Assignment | undefined, previous: StopState | undefined, actorId: string) {
  const stop = previous?.resumedAt === undefined ? previous : undefined
  const pending = new Map<string, Pending>()
  const add = (item: Pending) => {
    const key = `${item.kind}:${item.id}`
    if (!pending.has(key) || item.state === 'unknown') pending.set(key, item)
  }
  let lastVerifiedAt = 0
  let lastReceiptAt = 0
  let canCheck = false
  const receipts = await listOperationsIn(tx, ticketId)
  const remote = new Map(receipts.map(row => [row.operationId, row]))
  const versions: unknown[] = receipts.map(row => [row.operationId, row.revision, row.state, row.decision, row.decidedAt,
    row.generation, row.fingerprint, row.externalReceipt])
  if (assignment?.nodeId) {
    const run = await currentNodeRunIn(tx, ticketId)
    if (run) {
      const current = run.actorId === actorId && run.assignmentId === assignment.id && run.generation === assignment.generation
        && run.nodeId === assignment.nodeId && run.sessionId === assignment.sessionId
      const state = !current || run.state === 'unknown' ? 'unknown' : stop ? 'cancelling'
        : run.state === 'starting' ? 'starting' : 'running'
      add({ kind: 'turn', id: current ? run.runId : assignment.id, state })
      versions.push([run.runId, run.assignmentId, run.generation, state, run.failure])
      if (current) {
        lastReceiptAt = run.lastContact ?? 0
        canCheck = !!stop?.pendingDeviceConfirmation && stop.assignmentId === assignment.id
      }
    }
  }
  const jobs = await jobSnapshotIn(tx, ticketId)
  for (const job of jobs) {
    const device = job.environmentKind === 'remote' || !!job.remote
    const terminal = job.state === 'exited' || job.state === 'cancelled'
    const receipt = remote.get(remoteOperationId(ticketId, job.id))
    const valid = device && job.remote?.actorId === actorId && matchesRemoteOperation(job, receipt)
    const current = valid && assignment?.id === job.assignmentId && assignment.generation === job.generation
      && assignment.environment?.kind === 'remote' && assignment.environment.id === job.environmentId
      && assignment.environment.deviceId === job.remote?.deviceId && assignment.environment.deviceIncarnation === job.remote?.deviceIncarnation
    const external = receipt?.externalReceipt
    const outcome = external?.kind === 'remote' ? external.outcome : undefined
    const applied = valid && receipt?.state === 'applied' && outcome !== undefined
    versions.push([job.id, job.assignmentId, job.generation, job.environmentId, job.state, job.cancelReason, job.startedAt,
      job.finishedAt, job.remote?.deviceId, job.remote?.deviceIncarnation, job.remote?.deviceState, job.remote?.rangeSettled,
      job.remote?.recovery?.observedAt, job.remote?.deadlineAt, job.remote?.recoveredAt, job.resultDelivery, valid])
    if (current && applied) lastReceiptAt = Math.max(lastReceiptAt, receipt.updatedAt)
    if (terminal && !device) continue
    if (terminal && valid && (current || assignment?.id !== job.assignmentId) && job.remote?.rangeSettled && (!receipt || applied && outcome === job.state)) {
      if (applied && (current || previous?.assignmentId === job.assignmentId)) lastVerifiedAt = Math.max(lastVerifiedAt, receipt.updatedAt)
      continue
    }
    if (current && !terminal && job.environmentKind === 'remote' && (stop ? stop.pendingDeviceConfirmation && stop.assignmentId === assignment.id
      : assignment.state === 'running' && job.cancelReason !== 'stop' && receipt?.decision !== 'hold' && receipt?.decision !== 'stop')) canCheck = true
    const state = job.state === 'exited' || job.state === 'cancelled' || device && (!current || applied || job.remote?.deviceState === 'unknown')
      ? 'unknown' : job.state
    add({ kind: device ? 'remote-job' : 'job', id: job.id, state })
  }
  for (const receipt of receipts) {
    if (receipt.state !== 'unknown' && receipt.state !== 'running') continue
    if (receipt.source === 'remote' && receipt.jobId) add({ kind: 'remote-job', id: receipt.jobId, state: receipt.state })
    else if (receipt.source === 'github' && receipt.effectId) add({ kind: 'delivery', id: receipt.effectId, state: receipt.state })
    else add({ kind: 'operation', id: receipt.operationId, state: receipt.state })
  }
  for await (const child of records<SubagentRecord>(tx, 'subagent', `${JSON.stringify(['subagent', ticketId])}:`)) {
    if (child.ticketId === ticketId) versions.push([child.id, child.generation, child.state, child.finishedAt])
    if (child.ticketId === ticketId && (child.state === 'running' || child.state === 'cancelling' || child.state === 'unknown')) {
      add({ kind: 'subagent', id: child.id, state: child.state })
    }
  }
  for await (const operation of records<BrowserOperation>(tx, 'browser-operation')) {
    if (operation.ticketId === ticketId) versions.push([operation.id, operation.generation, operation.state, operation.settledAt])
    if (operation.ticketId === ticketId && (operation.state === 'pending' || operation.state === 'unknown')) {
      add({ kind: 'browser', id: operation.id, state: operation.state })
    }
  }
  for await (const effect of records<Effect>(tx, 'effect')) {
    if (effect.scope !== ticketId && effect.payload.ticketId !== ticketId) continue
    if (effect.state === 'unknown' || effect.state === 'running' && effect.stream === 'outbox') {
      versions.push([effect.id, effect.generation, effect.attempts, effect.reconcileAttempts, effect.state])
      add({ kind: effect.stream === 'outbox' ? 'delivery' : 'operation', id: effect.id, state: effect.state })
    }
  }
  const call = await mcpBlockIn(tx, ticketId)
  if (call) add({ kind: 'mcp', id: call.id, state: 'unknown' })
  return { inFlight: [...pending.values()], lastVerifiedAt, lastReceiptAt, canCheck, versions, jobs, receipts }
}

async function executionHolds(tx: AsyncTx, ticket: Work['ticket'], assignment?: Assignment) {
  const conditions: WorkCondition[] = []
  const dependency = await dependencyState(tx, ticket.id)
  if (dependency.blocked) {
    const reason = dependency.blocked === 'verification-failed'
      ? 'An upstream result failed verification. Recheck that version and its required artifact before continuing.'
      : 'An upstream requirement is still open. Verify the required artifact and its current version before continuing.'
    conditions.push({ kind: 'dependency', code: dependency.blocked, reason,
      checkedAt: dependency.failure?.checkedAt, upstreamWorkItemId: dependency.failure?.workItemId })
  }
  const budgets = []
  if (assignment) for await (const checkpoint of records<BackgroundCheckpoint>(tx, 'background-budget', 'active:')) {
    if (checkpoint.instanceId !== tx.instanceId || checkpoint.ticketId !== ticket.id || checkpoint.stage !== 'execution'
      || checkpoint.generation !== assignment.generation || checkpoint.directionVersion !== (ticket.directionVersion ?? 1)
      || checkpoint.state !== 'waiting' || !['limit', 'capacity', 'price', 'cooldown'].includes(checkpoint.reason)) continue
    budgets.push([checkpoint.id, checkpoint.revision, checkpoint.updatedAt, checkpoint.reason, checkpoint.resetAt])
    conditions.push({ kind: 'budget', code: checkpoint.reason, checkedAt: checkpoint.updatedAt, retryAt: checkpoint.resetAt,
      reason: checkpoint.reason === 'price' ? 'Review the missing model price before the budget can authorize this work.'
        : 'The execution budget is on hold. The Host will recheck the original work when capacity returns.' })
  }
  return { conditions, versions: [dependency, budgets] }
}

async function workConditions(tx: AsyncTx, work: Awaited<ReturnType<typeof currentWork>>,
  pending: Awaited<ReturnType<typeof pendingWork>>, holds: Awaited<ReturnType<typeof executionHolds>>, execution: ExecutionControl | undefined) {
  const { ticket, intent, assignment, waiting } = work
  const { jobs, inFlight, receipts } = pending
  const conditions: WorkCondition[] = []
  const checkpoint = await latestWorkCheckpoint(tx, ticket.id)
  const current = checkpoint && checkpoint.assignmentId === assignment?.id && checkpoint.generation === assignment?.generation
    && checkpoint.directionVersion === (ticket.directionVersion ?? 1) && !checkpoint.invalidatedBy ? checkpoint : undefined
  let validationAllowed = true
  let validationRevision: string | undefined
  for (const receipt of receipts) {
    if (receipt.source === 'remote' || receipt.state !== 'unknown') continue
    conditions.push({ kind: receipt.source === 'github' ? 'delivery' : 'operation', code: 'outcome-unknown',
      operationId: receipt.operationId, operationRevision: receipt.revision, attempts: receipt.attempts,
      lastEventAt: receipt.updatedAt, checkedAt: receipt.lastVerifiedAttempt === receipt.attempts ? receipt.lastVerifiedAt : undefined,
      reason: 'Inspect the original external receipt before repeating the operation.' })
  }
  const receiptEffects = new Set(receipts.map(receipt => receipt.effectId))
  for (const item of inFlight) {
    if (item.state !== 'unknown' || item.kind === 'remote-job' || item.kind === 'job'
      || item.kind === 'delivery' && receiptEffects.has(item.id) || item.kind === 'operation' && receipts.some(receipt => receipt.operationId === item.id)) continue
    conditions.push({ kind: item.kind === 'delivery' ? 'delivery' : 'operation', code: item.kind + '-unknown',
      reason: 'Verify the original execution and its cleanup before making another attempt.' })
  }
  if (waiting) conditions.push({ kind: 'human', code: 'waiting-human', reason: 'Review the open question before continuing.' })
  conditions.push(...holds.conditions)
  if (intent.reason === 'environment-waiting' || intent.reason === 'setup-failed') {
    conditions.push({ kind: 'environment', code: intent.reason,
      reason: 'Restore the authorized execution environment and verify its original working directory.' })
  }
  const route = assignment && await workerModelRoutingIn(tx, assignment.id)
  const attempt = route?.attempts.at(-1)
  if (attempt?.result === 'rate-limit' && attempt.at >= (assignment?.createdAt ?? 0)) {
    conditions.push({ kind: 'model', code: attempt.result, checkedAt: attempt.at, attempts: route?.attempts.length,
      reason: 'The last model request was rate limited. Check provider availability before another attempt.' })
  }
  if (intent.reason === 'worker-failed' && intent.failure?.assignmentId === assignment?.id && intent.failure) {
    const { code, failedAt } = intent.failure
    if (code === 'USAGE_BUDGET_EXCEEDED' || code === 'USAGE_PRICE_UNKNOWN') {
      conditions.push({ kind: 'budget', code, checkedAt: failedAt, reason: 'Review the execution budget and price before another model request.' })
    } else if (!attempt && (code === 'RATE_LIMIT' || code === 'HTTP_429')) {
      conditions.push({ kind: 'model', code: 'rate-limit', checkedAt: failedAt, reason: 'Check the model provider rate limit before another request.' })
    }
  }
  for (const job of jobs) {
    if (job.assignmentId !== assignment?.id || job.generation !== assignment.generation || job.environmentId !== assignment.environment?.id) continue
    if (job.remote && job.environmentKind === 'remote') {
      const state = inFlight.find(item => item.kind === 'remote-job' && item.id === job.id)?.state
      if (!state) continue
      const receipt = receipts.find(item => item.operationId === remoteOperationId(ticket.id, job.id))
      const valid = matchesRemoteOperation(job, receipt) && job.remote.deviceId === assignment.environment.deviceId
        && job.remote.deviceIncarnation === assignment.environment.deviceIncarnation && job.remote.actorId === work.trigger.source.actorId
      conditions.push({ kind: 'remote-job', code: valid ? state : 'identity-mismatch', jobId: job.id,
        ...(valid ? { attempts: receipt?.attempts, lastEventAt: receipt?.updatedAt, checkedAt: job.remote.recovery?.observedAt ?? job.remote.recoveredAt,
          operationId: receipt?.operationId, operationRevision: receipt?.revision } : {}),
        reason: state === 'running' && valid ? 'The original remote job is running. Wait for its verified result.'
          : 'Reconnect the original device and check the original job before attempting more work.' })
    } else if (current?.validationJobId === job.id && job.environmentKind === 'local') {
      const validation = await localValidationIn(tx, job)
      const interrupted = interruptedValidation(job)
      if (interrupted) {
        const admission = await execution?.validationAdmissionIn(tx, current, job)
        validationAllowed = !!admission
        validationRevision = admission?.policyRevision
      }
      const code = interrupted ? validationAllowed ? 'validation-interrupted' : 'validation-unverified' : job.state
      const reason = code === 'validation-interrupted' ? 'The previous test timed out and its process range stopped. Retry the same authorized test.'
        : job.state === 'exited' ? 'Inspect the recorded test exit and its result before continuing.'
          : 'Verify the test command, authority and process range before retrying.'
      conditions.push({ kind: 'validation', code, jobId: job.id, attempts: validation?.attempts ?? 1,
        checkedAt: job.finishedAt ?? current.createdAt, consumedAt: job.resultDelivery?.consumed?.at, reason })
    }
  }
  return { conditions, validationAllowed,
    versions: [current?.id, current?.recovery, attempt?.id, attempt?.result, route?.remaining, validationRevision] }
}

// A newly uncertain job may predate the next supervisor inspection and have no operation receipt yet.
export async function supervisionWorkAvailableIn(tx: AsyncTx, assignment: Assignment, actorId: string) {
  const { ticketId } = assignment
  const handoff = await loadEnvironmentHandoff(tx, ticketId)
  if (handoff && isEnvironmentHandoffActive(handoff)) return false
  const { inFlight } = await pendingWork(tx, ticketId, assignment, undefined, actorId)
  return !inFlight.some(item => item.state === 'unknown')
}

export async function workPausedIn(tx: AsyncTx, target: Target, sourceInstanceId: string) {
  const key = JSON.stringify(['processing-state', sourceInstanceId])
  const processing = await tx.get<{ paused: boolean }>('processing-state', key)
  return processing?.paused === true || isExecutionPaused(tx, target)
}

async function snapshot(tx: AsyncTx, target: Target, options: Options, write = false) {
  const work = await currentWork(tx, target, options, write)
  const { ticket, intent, assignment, stop, previous, waiting, question, trigger, brief, canCommand } = work
  const pending = await pendingWork(tx, target.ticketId, assignment, previous, options.actorId)
  const { inFlight, lastVerifiedAt, lastReceiptAt, canCheck, versions, jobs } = pending
  const holds = await executionHolds(tx, ticket, assignment)
  const diagnosis = await workConditions(tx, work, pending, holds, options.execution)
  const handoff = await loadEnvironmentHandoff(tx, target.ticketId)
  if (handoff && isEnvironmentHandoffActive(handoff)) inFlight.push({ kind: 'handoff', id: handoff.id, state: 'running' })
  if (assignment && intent.reason === 'worker-running' && !inFlight.some(row => row.kind === 'turn')) {
    inFlight.push({ kind: 'turn', id: assignment.id, state: 'running' })
  }
  const node = assignment?.nodeId ? await options.workerNodes?.controlIn(tx, ticket.id, assignment.nodeId) : undefined
  if (assignment?.nodeId) versions.push([assignment.nodeId, node])
  const paused = await workPausedIn(tx, target, trigger.source.sourceInstanceId)
  const layers = await pauseVersions(tx, target, brief, trigger)
  const lease = await tx.get<HostLeaseRecord>('host-lease', hostLeaseKey(tx.instanceId))
  const admitted = lease?.releasedAt === undefined && !await isHostTakeoverPending(tx, tx.instanceId, lease?.epoch)
  const lastCheck = await tx.get<string>('work-command', checkKey(ticket.id))
  const manualStop = !!stop || ticket.constraint?.kind === 'stopped'
  const waitingDevice = !!stop?.pendingDeviceConfirmation
  const boundStop = !!stop && stop.assignmentId === assignment?.id && ticket.constraint?.kind === 'stopped' && ticket.constraint.stopId === stop.id
  const confirmed = boundStop && stop.state === 'stopped' && !waitingDevice && stop.cancellationConfirmedAt !== undefined
    && (!assignment || assignment.state === 'ended')
  // A settled operation with a human stop remains blocked until the explicit resume commits.
  const unknown = inFlight.some(item => item.state === 'unknown') || (manualStop
    ? !boundStop || stop.state === 'stopped' && !confirmed : await operationBlockedIn(tx, target.ticketId))
  const mayAct = canCommand && !!options.execution && admitted
  const quiet = mayAct && (!assignment?.nodeId || node?.start === true) && !paused && !waiting && !unknown
    && !inFlight.length && !holds.conditions.length && intent.reason !== 'environment-waiting'
    && ticket.state === 'open' && intent.state !== 'ready'
  const permissions = {
    stop: mayAct && !manualStop && ticket.state === 'open' && intent.state !== 'ready',
    resume: quiet && confirmed,
    retry: quiet && diagnosis.validationAllowed && !manualStop && !ticket.constraint && !!assignment && assignment.state !== 'stopping'
      && ['worker-idle', 'recovery-blocked', 'recovery-exhausted'].includes(intent.reason),
    reconcile: mayAct && canCheck && (!assignment?.nodeId || node?.check === true)
      && (waitingDevice && boundStop || !manualStop && !ticket.constraint),
  }
  const ticketVersion = ticket.directionVersion ?? 1
  const revision = digest([target, ticketVersion, ticket.state, ticket.constraint, ticket.triggerId, trigger.expectedPairedAt,
    trigger.pathGrantVersion, assignment?.id, assignment?.generation, assignment?.sessionId, assignment?.state,
    assignment?.environment, assignment?.expectedPairedAt, assignment?.configurationRevision, assignment?.runtimeToken,
    intent.state, intent.reason, handoff?.id, handoff?.state, previous?.id, previous?.state, previous?.assignmentId,
    previous?.cancellationConfirmedAt, previous?.resumedAt, confirmed, waitingDevice, question, waiting, paused, layers,
    unknown, inFlight, versions, lease?.epoch, admitted, lastCheck, holds.versions, diagnosis.versions, diagnosis.conditions])
  const status = manualStop ? waitingDevice ? 'waiting-device' : unknown ? 'unverified' : inFlight.length ? 'in-flight' : confirmed ? 'confirmed' : 'requested'
    : waiting ? 'decision' : unknown ? 'unverified' : paused ? 'paused' : inFlight.length ? 'in-flight' : 'clear'
  const view = { ...target, revision, ticketVersion, generation: assignment?.generation, permissions, status, manualStop, waiting,
    paused, unknown, canPause: canCommand && !options.remote && admitted,
    requestedAt: previous?.requestedAt, resumedAt: previous?.resumedAt,
    confirmedAt: confirmed || previous?.resumedAt !== undefined ? previous?.cancellationConfirmedAt : undefined,
    lastReceiptAt: lastReceiptAt || undefined, lastVerifiedAt: lastVerifiedAt || undefined, at: Date.now(),
    inFlight: options.remote ? inFlight.map(({ kind, state }) => ({ kind, state })) : inFlight }
  return { view, jobs, source: trigger.source, conditions: diagnosis.conditions }
}

// Local pause commands have their own durable receipts. A newer layer alone does not identify its writer.
async function pauseReceipt(tx: AsyncTx, target: Target, id: string) {
  const stored = await tx.get<{ result: PauseLayer; fingerprint: string }>('execution-pause', `command:${id}`)
  if (!stored) return
  const { scope, targetId, revision, paused } = stored.result
  if (stored.fingerprint !== digest([scope, targetId ?? null, paused, revision - 1])) return
  if (scope === 'work' && ![target.workItemId, target.workBriefId, target.ticketId].includes(targetId ?? '')) return
  if (scope === 'project') {
    const brief = await tx.get<MainWorkBrief>('work-brief', target.workBriefId)
    const ticket = await tx.get<Work['ticket']>('ticket', target.ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!targetId || targetId !== (brief?.workspace?.projectId ?? trigger?.workspace?.projectId)) return
  }
  return { commandId: id, scope, targetId, paused, revision }
}

export async function dispatchWorkControl(endpoint: string, payload: Record<string, unknown>, options: Options) {
  if (endpoint !== 'work-control-read' && endpoint !== 'work-control-command') throw unavailable()
  const fields: readonly string[] = workControlFields[endpoint]
  if (!payload || Object.keys(payload).some(key => !fields.includes(key))) throw new CoreError('INVALID_INPUT', 'Unexpected work control field.')
  const target = {} as Target
  for (const field of addressFields) {
    const value = payload[field]
    identifier(value, field)
    target[field] = value
  }
  const { instanceId, ticketId } = target
  const { storage, execution, actorId } = options
  if (instanceId !== options.instanceId) throw unavailable()
  const targetHash = digest(target)
  const key = (id: string) => `work-control:${digest([actorId, options.clientId, id])}`
  const read = (pendingId?: string) => storage.transaction(instanceId, async tx => {
    const { view, jobs, source, conditions } = await snapshot(tx, target, options)
    const canDecide = !options.remote && source.kind === 'desktop' && view.permissions.stop
      && !view.inFlight.some(item => item.kind === 'handoff') && await supervisionGrantedIn(tx, source.sourceInstanceId, actorId)
    const diagnostics = await readSupervisionDiagnosticsIn(tx, view, {
      remote: options.remote, canDecide, jobs, conditions,
    })
    const prior = pendingId ? await tx.get<Receipt>('work-command', key(pendingId)) : undefined
    const pause = pendingId && view.canPause && !prior ? await pauseReceipt(tx, target, pendingId) : undefined
    return { ...view, diagnostics, ...(prior?.target === targetHash && prior.applied ? { appliedCommandId: pendingId } : {}),
      ...(pause ? { pauseReceipt: pause } : {}) }
  })
  if (endpoint === 'work-control-read') {
    const pending = payload.pendingCommandId
    if (pending !== undefined) identifier(pending, 'pendingCommandId')
    return read(pending)
  }
  if (!options.canCommand || !execution) throw forbidden()
  const { commandId, action, expectedRevision, expectedGeneration, expectedTicketVersion } = payload
  identifier(commandId, 'commandId')
  identifier(expectedRevision, 'expectedRevision')
  if (expectedGeneration !== undefined) identifier(expectedGeneration, 'expectedGeneration')
  if (typeof expectedTicketVersion !== 'number' || !Number.isSafeInteger(expectedTicketVersion) || expectedTicketVersion < 1
    || action !== 'stop' && action !== 'resume' && action !== 'retry' && action !== 'reconcile') {
    throw new CoreError('INVALID_INPUT', 'Choose a work control and the displayed work version.')
  }
  const commandKey = key(commandId)
  const fingerprint = digest([target, action, expectedRevision, expectedTicketVersion, expectedGeneration])
  const receipt: Receipt = { target: targetHash, fingerprint, action, applied: action !== 'reconcile' }
  const reserve = async (tx: AsyncTx) => {
    await options.assertAdmissionIn?.(tx)
    const { view } = await snapshot(tx, target, options, true)
    const prior = await tx.get<Receipt>('work-command', commandKey)
    if (prior && prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The work command was reused for a different operation.')
    if (prior) return
    if (expectedRevision !== view.revision || expectedTicketVersion !== view.ticketVersion || expectedGeneration !== view.generation) throw stale()
    if (!view.permissions[action]) throw new CoreError('WORK_UNCONFIRMED', 'Review the original work and its outstanding operations first.')
    await tx.insert('work-command', commandKey, receipt)
    return view
  }
  // The receipt and the execution change must commit in the same transaction. Execution handles replay of its own command.
  const guard: Guard = async tx => { await reserve(tx) }
  const command = { ticketId, actorId, commandId: commandKey, ...(expectedGeneration ? { expectedGeneration } : {}) }
  if (action === 'stop') await execution.stopTicket({ ...command, expectedTicketVersion, reason: 'Stop requested from work controls.' }, guard)
  if (action === 'resume') await execution.resumeTicket(command, guard)
  if (action === 'retry') await execution.retryTicket({ ...command, reason: 'Retry requested from work controls.' }, guard)
  if (action === 'reconcile') {
    const check = await commandTransaction(storage, instanceId, async tx => {
      const view = await reserve(tx)
      if (!view) return
      // Consume the displayed revision before leaving the transaction to inspect the device.
      const head = checkKey(ticketId)
      if (!await tx.replace('work-command', head, commandKey)) await tx.insert('work-command', head, commandKey)
      return view.manualStop ? 'stop' : 'jobs'
    })
    if (check) {
      if (check === 'stop') await execution.reconcileRemoteStop(ticketId)
      else await execution.reconcileRemoteWork(ticketId)
      await commandTransaction(storage, instanceId, tx => tx.replace('work-command', commandKey, { ...receipt, applied: true }))
    }
  }
  return read(commandId)
}
