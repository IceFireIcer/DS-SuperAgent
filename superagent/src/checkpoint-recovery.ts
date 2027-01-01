import { operationBlockedIn } from './operation-receipts.js'
import { createHash } from 'node:crypto'
import type { Attention } from './attention.js'
import type { BrowserOperation } from './browser-resources.js'
import type { Effect, Effects } from './effects.js'
import type { ReadyReport, StopState } from './execution.js'
import type { JobRecord, Jobs } from './jobs.js'
import { digest } from './operation-approval.js'
import type { ExecutionEnvironment } from './environment.js'
import { CoreError, type Work } from './model.js'
import type { SourceProjection } from './source-events.js'
import type { AsyncTx } from './storage.js'
import { changedTarget, checkpointBasis, latestWorkCheckpoint, workCheckpointKind,
  type CheckpointBasis, type WorkCheckpoint } from './work-checkpoints.js'
import { mcpBlockIn } from './worker-mcp-calls.js'

type Check = boolean | Promise<boolean>
export interface CheckpointRecoveryOptions {
  authorize(tx: AsyncTx, ticketId: string, trigger: Work['trigger']): Check
  jobs?: Pick<Jobs, 'hasLiveRange' | 'runtimeToken'> | undefined
  effects?: Pick<Effects, 'hasUnknownScopeInTransaction'> | undefined
  /** The Host must verify the old range is quiet and this exact command is still a permitted, safe validation. */
  canRetryValidation?(tx: AsyncTx, job: JobRecord, trigger: Work['trigger']): Check
}

export interface WorkCheckpointRecovery {
  ticketId: string
  checkpointId?: string
  action: 'continue' | 'wait' | 'replan' | 'reconnect' | 'retry-validation' | 'completed'
  reason: string
  jobId?: string
  dependencyId?: string
}

type Decision = Omit<WorkCheckpointRecovery, 'ticketId' | 'checkpointId'>

export interface LocalValidation {
  commandVersion: string
  attempts: number
  checkpointId: string
  sessionId: string
  previousJobId?: string
}

export const validationKey = (ticketId: string, jobId: string) => 'validation:' + digest([ticketId, jobId])

// Only a named test in the retained root can be repeated without rerunning setup or replaying a shell payload.
export function validationCommandVersion(environment: ExecutionEnvironment, name: string, path?: string) {
  const { config } = environment
  if (environment.kind !== 'local' || config.setup || path !== undefined || name?.toLowerCase() !== 'test'
    || !config.permissions?.includes('command') || !config.commands || !Object.hasOwn(config.commands, name)
    || config.commandNames && !config.commandNames.includes(name)) return
  const command = config.commands[name]
  if (!command?.argv?.length || !command.timeoutMs) return
  return digest([config.instanceId ?? null, config.id ?? null, config.root ?? null, name, command.argv, command.timeoutMs,
    command.backgroundTimeoutMs ?? null, config.permissions, config.allowedActorIds ?? null])
}

export function interruptedValidation(job: JobRecord) {
  // Jobs confirms cancellation only after observing the managed range empty. A missing handle proves nothing.
  return job.environmentKind === 'local' && !job.remote && job.state === 'cancelled' && job.cancelled === true
    && (job.cancelReason === 'deadline' || job.cancelReason === undefined)
    && job.finishedAt !== undefined && job.finishedAt >= job.startedAt
}

export async function localValidationIn(tx: AsyncTx, job: JobRecord) {
  if (job.environmentKind !== 'local' || job.command?.toLowerCase() !== 'test' || job.remote) return
  return tx.get<LocalValidation>(workCheckpointKind, validationKey(job.ticketId, job.id))
}

export async function checkpointBlocker(tx: AsyncTx, current: CheckpointBasis) {
  const { ticket, trigger, assignment, intent } = current
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticket.id]))
  if (head) {
    const stop = await tx.get<StopState>('stop-state', head.stopId)
    if (!stop || stop.ticketId !== ticket.id || stop.id !== head.stopId || stop.resumedAt === undefined) return 'stopped'
  }
  if (ticket.constraint || assignment?.state === 'stopping') return ticket.constraint?.kind ?? 'stopping'
  const processing = await tx.get<{ paused: boolean }>('processing-state', JSON.stringify(['processing-state', trigger.source.sourceInstanceId]))
  if (processing?.paused) return 'processing-paused'
  const question = await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticket.id]))
  if (question) {
    const attention = await tx.get<Attention>('attention', question.attentionId)
    if (!attention || attention.ticketId !== ticket.id || attention.status === 'waiting') return 'waiting-human'
  }
  if (['stopped', 'stopping', 'waiting-human', 'recovery-blocked', 'recovery-exhausted', 'handoff-pending',
    'environment-waiting', 'setup-failed', 'setup-pending'].includes(intent.reason)) return intent.reason
}

export async function targetStatus(tx: AsyncTx, trigger: Work['trigger']): Promise<Decision | undefined> {
  const origin = trigger.deliveryOrigin ?? trigger
  if (origin.threadId && origin.nativeVersion) {
    const key = JSON.stringify([tx.instanceId, origin.source.kind, origin.source.sourceInstanceId, origin.threadId, origin.eventId])
    const projection = await tx.get<SourceProjection>('source-object', key)
    if (projection?.state !== 'current') return { action: 'wait', reason: 'source-unverified' }
    if (projection.version.order !== origin.nativeVersion.order || projection.version.value !== origin.nativeVersion.value) {
      return { action: 'replan', reason: 'source-changed' }
    }
  }
  const scope = trigger.workspace
  if (!scope) return
  const workspace = await tx.get<{ revision: number; projectIds: string[] }>('workspace-registry', scope.workspaceId)
  const project = await tx.get<{ revision: number; environmentIds: string[] }>('workspace-registry', scope.projectId)
  if (!workspace?.projectIds.includes(scope.projectId) || !project?.environmentIds.includes(scope.environmentId)) {
    return { action: 'wait', reason: 'workspace-unavailable' }
  }
  if (workspace.revision !== scope.workspaceRevision || project.revision !== scope.projectRevision) {
    return { action: 'replan', reason: 'workspace-changed' }
  }
}

export async function readyReport(tx: AsyncTx, current: CheckpointBasis) {
  const { assignment, intent, ticket, directionVersion } = current
  if (!assignment || intent.state !== 'ready' || intent.reason !== 'ready-report') return
  const report = await tx.get<ReadyReport>('report', ticket.id)
  if (report?.ticketId === ticket.id && report.kind === 'ready' && report.directionVersion === directionVersion
    && report.assignmentId === assignment.id && report.sessionId === assignment.sessionId) return report
}

async function dependencies(tx: AsyncTx, checkpoint: WorkCheckpoint, options: CheckpointRecoveryOptions): Promise<Decision | undefined> {
  for (const dependency of checkpoint.dependencies) {
    const dependencyId = dependency.ticketId
    const current = await checkpointBasis(tx, dependencyId)
    if (!current || dependency.directionVersion === undefined) return { action: 'wait', reason: 'dependency-unverified', dependencyId }
    if (current.directionVersion !== dependency.directionVersion || current.targetVersion !== dependency.targetVersion) {
      return { action: 'replan', reason: 'dependency-changed', dependencyId }
    }
    const report = await readyReport(tx, current)
    if (!report || await checkpointBlocker(tx, current)) return { action: 'wait', reason: 'dependency-pending', dependencyId }
    const prerequisite = await latestWorkCheckpoint(tx, dependencyId)
    if (prerequisite && (prerequisite.invalidatedBy || changedTarget(prerequisite, current))) {
      return { action: 'replan', reason: 'dependency-changed', dependencyId }
    }
    if (await targetStatus(tx, current.trigger) || await unconfirmedOperation(tx, dependencyId, prerequisite, options)) {
      return { action: 'wait', reason: 'dependency-unverified', dependencyId }
    }
    if (dependency.reportId && report.id !== dependency.reportId) return { action: 'replan', reason: 'dependency-changed', dependencyId }
  }
}

async function unknownEffect(tx: AsyncTx, ticketId: string, options: Pick<CheckpointRecoveryOptions, 'effects'>) {
  if (options.effects) return options.effects.hasUnknownScopeInTransaction(tx, ticketId)
  let after: string | undefined
  for (let count = 0; count < 10; count++) {
    const page = await tx.scan<Effect>('effect', { limit: 100, ...(after ? { after } : {}) })
    if (page.items.some(({ value }) => value.state === 'unknown'
      && (value.scope === ticketId || value.payload.ticketId === ticketId))) return true
    if (!page.cursor) return false
    after = page.cursor
  }
  return true
}

export async function unconfirmedOperation(tx: AsyncTx, ticketId: string, checkpoint: WorkCheckpoint | undefined,
  options: Pick<CheckpointRecoveryOptions, 'effects'> = {}) {
  if (await unknownEffect(tx, ticketId, options)) return true
  if (await mcpBlockIn(tx, ticketId) || await operationBlockedIn(tx, ticketId)) return true
  for (const operationId of checkpoint?.externalOperationIds ?? []) {
    const receipt = await tx.get<{ state: string }>('operation-policy', `execution:${operationId}`)
    if (receipt?.state !== 'succeeded') return true
  }
  const resources = await tx.list<{ id: string }>('browser-resource', 101)
  if (resources.length > 100) return true
  for (const resource of resources) {
    const lease = await tx.get<{ ticketId: string; operationId?: string }>('browser-lease', resource.id)
    if (lease?.ticketId !== ticketId || !lease.operationId) continue
    const operation = await tx.get<BrowserOperation>('browser-operation', lease.operationId)
    if (operation?.ticketId !== ticketId || operation.state === 'pending' || operation.state === 'unknown') return true
  }
  return false
}

async function jobDecision(tx: AsyncTx, current: CheckpointBasis, checkpoint: WorkCheckpoint,
  options: CheckpointRecoveryOptions): Promise<Decision | undefined> {
  const { ticket, assignment, trigger } = current
  const prefix = `${JSON.stringify(['job', ticket.id])}:`
  let after = prefix
  let validation: JobRecord | undefined
  let reconnect: JobRecord | undefined
  // Jobs.listIn reconciles old handles as unknown. Inspect the original ranges before changing any job state.
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const page = await tx.scan<JobRecord>('job', { after, limit: 100 })
    for (const { id, value: job } of page.items) {
      if (!id.startsWith(prefix)) break
      const jobId = job.id
      if (job.ticketId !== ticket.id || id !== `${prefix}${jobId}`) return { action: 'wait', reason: 'job-unverified' }
      if (jobId === checkpoint.validationJobId) validation = job
      if (job.state === 'exited' || job.state === 'cancelled') {
        if (job.remote && !job.remote.rangeSettled) return { action: 'wait', reason: 'range-unverified', jobId }
        continue
      }
      if (!assignment?.environment || job.assignmentId !== assignment.id || job.generation !== assignment.generation
        || job.environmentId !== assignment.environment.id) return { action: 'wait', reason: 'range-unverified', jobId }
      if (job.state === 'cancelling' || job.cancelReason) return { action: 'wait', reason: 'cancelling', jobId }
      if (options.jobs?.hasLiveRange(job.id)) return { action: 'wait', reason: 'job-active', jobId }
      if (job.environmentKind === 'remote' || job.remote) {
        const remote = job.remote
        if (!remote || remote.actorId !== trigger.source.actorId || remote.ownerId && remote.ownerId !== trigger.source.actorId
          || assignment.environment.kind !== 'remote'
          || remote.deviceId !== assignment.environment.deviceId || remote.deviceIncarnation !== assignment.environment.deviceIncarnation
          || job.state !== 'running' || remote.rangeSettled || remote.deviceState !== 'running') {
          return { action: 'wait', reason: 'remote-unverified', jobId }
        }
        reconnect ??= job
      } else return { action: 'wait', reason: 'job-unverified', jobId }
    }
    if (!page.cursor?.startsWith(prefix)) break
    if (pageNumber === 9) return { action: 'wait', reason: 'job-scan-incomplete' }
    after = page.cursor
  }
  if (reconnect) return { action: 'reconnect', reason: 'remote-running', jobId: reconnect.id }
  const jobId = checkpoint.validationJobId
  if (!jobId) return
  const retained = assignment?.state === 'ended' && options.canRetryValidation && validation && interruptedValidation(validation)
  if (!validation || !assignment || assignment.state !== 'running' && !retained
    || validation.assignmentId !== assignment.id || validation.generation !== assignment.generation
    || validation.environmentKind !== 'local' || validation.remote || assignment.environment?.kind !== 'local'
    || validation.environmentId !== assignment.environment.id) return { action: 'wait', reason: 'validation-unverified', jobId }
  if (validation.state === 'exited') return
  if (!interruptedValidation(validation)
    || !options.jobs || options.jobs.hasLiveRange(jobId) || !options.canRetryValidation
    || await options.canRetryValidation(tx, validation, trigger) !== true) {
    return { action: 'wait', reason: 'validation-unverified', jobId }
  }
  const key = `retry:${createHash('sha256').update(JSON.stringify([ticket.id, jobId])).digest('hex')}`
  if (await tx.get(workCheckpointKind, key)) return { action: 'wait', reason: 'validation-already-requested', jobId }
  // The caller queues the verified local check in this transaction. A repeated wake cannot reserve it twice.
  await tx.insert(workCheckpointKind, key, { checkpointId: checkpoint.id, jobId })
  return { action: 'retry-validation', reason: 'validation-interrupted', jobId }
}

async function decide(tx: AsyncTx, checkpoint: WorkCheckpoint, options: CheckpointRecoveryOptions): Promise<Decision> {
  const current = await checkpointBasis(tx, checkpoint.ticketId)
  if (!current) return { action: 'wait', reason: 'missing-evidence' }
  const { ticket, trigger, assignment, intent } = current
  const control = await checkpointBlocker(tx, current)
  const explicitReview = control === 'recovery-blocked' && options.canRetryValidation && checkpoint.validationJobId
  if (control && !explicitReview) return { action: 'wait', reason: control }
  if (await options.authorize(tx, ticket.id, trigger) !== true) return { action: 'wait', reason: 'not-authorized' }
  if (await unconfirmedOperation(tx, ticket.id, checkpoint, options)) return { action: 'wait', reason: 'external-unverified' }
  const invalidatedBy = checkpoint.invalidatedBy ?? changedTarget(checkpoint, current)
  if (invalidatedBy) return { action: 'replan', reason: invalidatedBy }
  const target = await targetStatus(tx, trigger)
  if (target) return target
  const dependency = await dependencies(tx, checkpoint, options)
  if (dependency) return dependency
  if (await readyReport(tx, current)) return { action: 'completed', reason: 'ready-report' }
  if (ticket.state !== 'open' || checkpoint.stage === 'completed' || intent.state === 'ready') {
    return { action: 'wait', reason: 'result-unverified' }
  }
  if (checkpoint.requiresReplan) return { action: 'replan', reason: 'direction-changed' }
  if (checkpoint.assignmentId && (assignment?.id !== checkpoint.assignmentId || assignment.generation !== checkpoint.generation)) {
    return { action: 'wait', reason: 'assignment-changed' }
  }
  const job = await jobDecision(tx, current, checkpoint, options)
  if (job) return job
  if (assignment?.state === 'ended' || checkpoint.stage === 'failure' || intent.reason === 'worker-failed') {
    return { action: 'wait', reason: 'attempt-unverified' }
  }
  return { action: 'continue', reason: 'current' }
}

/** A decision references durable identities only. It never invokes commands or replays a checkpoint payload. */
export async function recoverWorkCheckpoint(tx: AsyncTx, ticketId: string, options: CheckpointRecoveryOptions): Promise<WorkCheckpointRecovery> {
  const checkpoint = await latestWorkCheckpoint(tx, ticketId)
  if (!checkpoint) return { ticketId, action: 'wait', reason: 'no-checkpoint' }
  let decision: Decision
  try { decision = await decide(tx, checkpoint, options) }
  catch (error) {
    if (!(error instanceof CoreError) || !['SOURCE_NOT_CURRENT', 'SOURCE_NOT_AUTHORIZED', 'PROACTIVE_REVOKED',
      'ENVIRONMENT_DENIED', 'OPERATION_NOT_AUTHORIZED', 'OPERATION_APPROVAL_REQUIRED', 'MCP_OUTCOME_UNKNOWN', 'QUEUE_FULL'].includes(error.code)) throw error
    decision = { action: 'wait', reason: error.code }
  }
  const recovery = { ticketId, checkpointId: checkpoint.id, ...decision }
  // A new direction is current evidence for Router. Only the plan it superseded is stale.
  const invalidated = decision.action === 'replan' && !(checkpoint.requiresReplan && decision.reason === 'direction-changed')
  const updated = { ...checkpoint, recovery, ...(invalidated ? { invalidatedBy: decision.reason } : {}) }
  if (!await tx.replace(workCheckpointKind, checkpoint.id, updated)) throw new CoreError('INCOMPLETE_STATE', 'The recovery checkpoint is missing.')
  return recovery
}
