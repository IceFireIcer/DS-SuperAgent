import { createHash } from 'node:crypto'
import type { ClientIdentity } from './client-access.js'
import type { Effects } from './effects.js'
import { environmentLocation, sameEnvironment, type EnvironmentLocation, type ExecutionEnvironment } from './environment.js'
import { handoffDirectoryIn, handoffPairingIn, isEnvironmentHandoffActive, loadEnvironmentHandoff, sameHandoffLocation, type EnvironmentHandoffView } from './environment-handoff.js'
import { jobSnapshotIn, matchesRemoteOperation, type Assignment } from './execution.js'
import { isExecutionPaused } from './execution-pauses.js'
import { targetMatches, type ExecutionPolicyView } from './execution-target.js'
import type { Jobs } from './jobs.js'
import { CoreError, identifier, type Work } from './model.js'
import { operationBlockedIn, readOperationIn, remoteOperationId } from './operation-receipts.js'
import type { Previews } from './previews.js'
import type { AsyncTx } from './storage.js'
import type { Subagents } from './subagents.js'
import type { HandoffCopyView } from './work-copy.js'
import type { MainWorkControl } from './work-delegation.js'
import { mcpBlockIn } from './worker-mcp-calls.js'
import { currentNodeRunIn } from './worker-node-execution.js'

interface MigrationAccess {
  environments: readonly ExecutionEnvironment[]
  actorId: string
  sourceInstanceId: string
  clientId?: string | undefined
  migrationCommandId?: string | undefined
  jobs: Pick<Jobs, 'listIn'> | undefined
  subagents: Pick<Subagents, 'listIn'> | undefined
  previews: Pick<Previews, 'list'> | undefined
  effects: Pick<Effects, 'hasUnknownScopeInTransaction'>
  processingPaused: boolean
  registeredDirectories?: boolean
}

export interface MainMigrationCommand {
  instanceId: string
  conversationId?: string
  commandId: string
  workItemId: string
  ticketId: string
  expectedGeneration: string
  expectedMigration?: string
  targetEnvironmentId?: string
}

type Step = 'prepare' | 'verify' | 'handoff'
const stale = () => new CoreError('HANDOFF_STALE', 'The work or its migration changed. Review the current handoff before continuing.')
const digest = (values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')

interface Destination {
  environment: ExecutionEnvironment
  label?: string
  pairedAt?: number
}

async function allowedEnvironments(tx: AsyncTx, { environments, actorId, registeredDirectories }: MigrationAccess) {
  const available: Destination[] = []
  for (const environment of environments) {
    const { config } = environment
    if (config.instanceId !== tx.instanceId || !config.allowedActorIds.includes(actorId) || !config.permissions.includes('read')
      || 'revoked' in environment && environment.revoked) continue
    try {
      environment.authorize({ instanceId: tx.instanceId, actorId })
    } catch { continue }
    if (environment.kind === 'local') {
      if (registeredDirectories && !await handoffDirectoryIn(tx, environmentLocation(environment))) continue
      available.push({ environment })
      continue
    }
    const pairing = await handoffPairingIn(tx, environmentLocation(environment), actorId, config.permissions)
    if (pairing) available.push({ environment, ...pairing })
  }
  return available
}

function place({ environment, label, pairedAt }: Destination, local: boolean) {
  const location = environmentLocation(environment)
  const { id, kind } = location
  const permissions = [...environment.config.permissions].sort()
  // A remote viewer can detect a replaced directory without receiving the Host path or device identifiers.
  return { id, kind, permissions, locationKey: digest([location, pairedAt, permissions]),
    ...(local ? { ...location, label, pairedAt } : {}), ...(kind === 'remote' ? { online: environment.online === true } : {}) }
}

export async function migrationOperationsIn(tx: AsyncTx, ticketId: string, access: MigrationAccess, assignment?: Assignment, intent?: Work['intent']) {
  const items: { kind: string; state: string; id?: string }[] = []
  const node = assignment?.nodeId && await currentNodeRunIn(tx, ticketId)
  if (node) {
    const confirmed = node.actorId === access.actorId && node.nodeId === assignment.nodeId
      && node.assignmentId === assignment.id && node.generation === assignment.generation && node.sessionId === assignment.sessionId
    items.push({ kind: 'turn', state: !confirmed || node.state === 'unknown' ? 'unknown' : 'running',
      ...(confirmed && !access.clientId ? { id: node.runId } : {}) })
  } else if (intent?.reason === 'worker-running') items.push({ kind: 'turn', state: 'running' })
  const jobs = await (access.jobs?.listIn(tx, ticketId) ?? jobSnapshotIn(tx, ticketId))
  for (const job of jobs) {
    if (job.ticketId !== ticketId) continue
    const remote = job.environmentKind === 'remote' || !!job.remote
    const terminal = job.state === 'exited' || job.state === 'cancelled'
    const receipt = remote ? await readOperationIn(tx, remoteOperationId(ticketId, job.id)) : undefined
    const location = assignment?.environment
    const currentRange = assignment?.id === job.assignmentId && assignment?.generation === job.generation
      && location?.kind === 'remote' && location.id === job.environmentId
      && location.deviceId === job.remote?.deviceId && location.deviceIncarnation === job.remote?.deviceIncarnation
    const valid = !remote || job.remote?.actorId === access.actorId && matchesRemoteOperation(job, receipt)
      && (assignment?.id !== job.assignmentId || currentRange)
    if (terminal && (!remote || valid && job.remote?.rangeSettled === true && (!receipt || receipt.state === 'applied'
      && receipt.externalReceipt?.kind === 'remote' && receipt.externalReceipt.outcome === job.state))) continue
    items.push({ kind: remote ? 'remote-job' : 'job', id: job.id,
      state: terminal || !valid || job.remote?.deviceState === 'unknown' ? 'unknown' : job.state })
  }
  const append = (kind: string, rows: { id: string; ticketId: string; state: string }[]) => {
    for (const row of rows) {
      if (row.ticketId === ticketId && ['running', 'cancelling', 'unknown'].includes(row.state)) {
        items.push({ kind, state: row.state, id: row.id })
      }
    }
  }
  append('subagent', await access.subagents?.listIn(tx, ticketId) ?? [])
  append('preview', await access.previews?.list(tx, ticketId) ?? [])
  // Outbound notifications have their own acknowledgement and do not own the execution range.
  try {
    if (await access.effects.hasUnknownScopeInTransaction(tx, ticketId, 'relay')
      || await operationBlockedIn(tx, ticketId) || await mcpBlockIn(tx, ticketId)) {
      items.push({ kind: 'effect', state: 'unknown' })
    }
  } catch (error) {
    if (!(error instanceof CoreError) || error.code !== 'MCP_OUTCOME_UNKNOWN') throw error
    items.push({ kind: 'effect', state: 'unknown' })
  }
  return items
}

function recordedHandoff(record: EnvironmentHandoffView, locate: (location: EnvironmentLocation, at: number, pairedAt?: number) => ReturnType<typeof place> | undefined) {
  const { id, state, source, target, requestedAt, completedAt, recoveredAt, promptStartedAt, copyId,
    sourceAssignmentId, sourceGeneration, targetAssignmentId, targetGeneration } = record
  return { id, state, source: locate(source, requestedAt, record.sourcePairedAt), target: locate(target, requestedAt, record.targetPairedAt),
    requestedAt, completedAt, recoveredAt,
    promptStartedAt, copyId, sourceAssignmentId, sourceGeneration, targetAssignmentId, targetGeneration,
    settledJobs: record.settledJobs?.length, blockers: [...new Set(record.blockers?.map(item => item.code))],
    steps: (record.steps ?? []).map(({ name, state, at }) => ({ name, state, at })) }
}

async function switchState(tx: AsyncTx, assignment: Assignment | undefined, record: EnvironmentHandoffView | undefined) {
  if (!record) return 'none'
  if (record.state !== 'completed') {
    if (record.sourceAssignmentId !== assignment?.id || record.sourceGeneration !== assignment.generation) {
      return isEnvironmentHandoffActive(record) ? 'unconfirmed' : 'historical'
    }
    return sameHandoffLocation(assignment.environment, record.source) ? record.state : 'unconfirmed'
  }
  if (!record.targetAssignmentId || !record.targetGeneration || !record.completedAt) return 'unconfirmed'
  if (record.targetAssignmentId !== assignment?.id || record.targetGeneration !== assignment.generation) {
    return record.sourceAssignmentId === assignment?.id ? 'unconfirmed' : 'historical'
  }
  const source = await tx.get<Assignment>('assignment-history', `${JSON.stringify(['assignment-history', record.ticketId])}:${record.sourceAssignmentId}`)
  if (source?.state !== 'ended' || source.ticketId !== record.ticketId || source.generation !== record.sourceGeneration
    || source.id !== record.sourceAssignmentId || source.id === assignment.id || source.sessionId !== assignment.sessionId
    || record.sourceGeneration === record.targetGeneration || !sameHandoffLocation(source.environment, record.source)
    || record.targetPairedAt !== undefined && assignment.expectedPairedAt !== record.targetPairedAt
    || record.id !== assignment.environmentHandoffId || !sameHandoffLocation(assignment.environment, record.target)) return 'unconfirmed'
  return record.promptStartedAt === undefined ? 'switched' : 'started'
}

function copyView(copy: HandoffCopyView, current: boolean, showFiles: boolean) {
  const { id, status, preparedAt, verifiedAt, totalBytes, files = [] } = copy
  return { id, current, status, preparedAt, verifiedAt, totalBytes, fileCount: files.length,
    blockers: [...new Set(copy.blockers?.map(item => item.code))],
    ...(showFiles ? { baseCommit: copy.baseCommit, branch: copy.branch, patch: copy.patch?.sha256,
      files: files.map(({ path, state, bytes, sha256, executable }) => ({ path, state, bytes, sha256, executable })) } : {}) }
}

async function appliedCommandIn(tx: AsyncTx, ticketId: string, access: MigrationAccess) {
  const { migrationCommandId, actorId, sourceInstanceId, clientId } = access
  if (migrationCommandId === undefined) return
  identifier(migrationCommandId, 'migrationCommandId')
  // Product Host scopes remote command IDs before Engine derives its work-command key.
  const commandId = clientId === undefined ? migrationCommandId
    : `client:${clientId}:${createHash('sha256').update(migrationCommandId).digest('hex')}`
  const key = digest([sourceInstanceId, actorId, commandId])
  const receipt = await tx.get<{ record?: HandoffCopyView | EnvironmentHandoffView }>('work-command', key)
  const record = receipt?.record
  if (!record || record.instanceId !== tx.instanceId || record.ticketId !== ticketId || !record.source || !record.target) return
  if ('assignmentId' in record) {
    if (['prepared', 'verified', 'handoff-blocked'].includes(record.status)) return migrationCommandId
  } else if (record.command?.key === key && record.requestedBy === actorId
    && (record.state === 'blocked' || record.state === 'completed')) return migrationCommandId
}

/** Called in the final work-detail transaction after checking the conversation, receipt and current Assignment. */
export async function readWorkMigration(tx: AsyncTx, control: MainWorkControl | undefined, access: MigrationAccess) {
  if (!control?.handoff || control.permissions.actorId !== access.actorId) return
  const { ticketId, workItemId, ticketVersion } = control
  const { instanceId } = tx
  const local = access.clientId === undefined
  const client = access.clientId !== undefined ? await tx.get<ClientIdentity>('client', access.clientId) : undefined
  const grant = client?.grants.find(item => item.instanceId === instanceId)
  if (!local && (client?.id !== access.clientId || !grant?.capabilities.includes('read') || client?.revokedAt !== undefined)) {
    throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'This client cannot read work details.')
  }
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  if (!ticket || ticket.id !== ticketId || ticket.instanceId !== instanceId || !trigger || trigger.id !== ticket.triggerId
    || trigger.instanceId !== instanceId || (ticket.directionVersion ?? 1) !== ticketVersion
    || assignment && assignment.ticketId !== ticketId || assignment?.id !== control.assignment?.id
    || assignment?.generation !== control.assignment?.generation) return
  const owner = trigger.source.actorId === access.actorId && trigger.source.sourceInstanceId === access.sourceInstanceId
  const writable = owner && (local || !!grant?.capabilities.includes('command'))
  const appliedCommandId = writable ? await appliedCommandIn(tx, ticketId, access) : undefined
  const available = await allowedEnvironments(tx, access)
  const find = (location: EnvironmentLocation) => location && available.find(item => sameEnvironment(location, item.environment))
  const locate = (location: EnvironmentLocation, at: number, pairedAt?: number) => {
    const entry = find(location)
    if (!entry || pairedAt !== undefined && entry.pairedAt !== pairedAt
      || entry.pairedAt !== undefined && (!Number.isFinite(at) || entry.pairedAt > at)) return
    return place(entry, local)
  }
  const record = await loadEnvironmentHandoff(tx, ticketId)
  const copy = await tx.get<HandoffCopyView>('handoff-copy', JSON.stringify(['handoff-copy', ticketId]))
  if (record && (record.instanceId !== instanceId || record.ticketId !== ticketId)
    || copy && (copy.instanceId !== instanceId || copy.ticketId !== ticketId)) return
  const source = assignment?.environment && find(assignment.environment)
  const expectedPairing = assignment?.expectedPairedAt ?? (assignment?.environmentHandoffId ? undefined : trigger.expectedPairedAt)
  const boundAt = assignment?.environmentHandoffId && assignment.environmentHandoffId === record?.id
    ? record.requestedAt : assignment?.createdAt
  const current = source && (expectedPairing === undefined || expectedPairing === source.pairedAt)
    && (source.pairedAt === undefined || boundAt === undefined || source.pairedAt <= boundAt) ? place(source, local) : undefined
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  const operations = await migrationOperationsIn(tx, ticketId, access, assignment, intent)
  const observed = await switchState(tx, assignment, record)
  const phase = !current && (observed === 'switched' || observed === 'started') ? 'unconfirmed' : observed
  const active = record && isEnvironmentHandoffActive(record)
  const stopped = control.stop && control.stop.resumedAt === undefined || ticket.constraint?.kind === 'stopped'
  const paused = access.processingPaused || await isExecutionPaused(tx, { ticketId })
  const blockers = new Set<string>()
  if (stopped || assignment?.state === 'stopping') blockers.add('ticket-stopping')
  if (!owner) blockers.add('source-owner')
  if (ticket.state !== 'open') blockers.add('ticket-ended')
  if (ticket.constraint?.kind === 'waiting-human' || control.attention?.status === 'waiting') blockers.add('waiting-human')
  if (paused) blockers.add('processing-paused')
  if (intent?.ticketId !== ticketId || intent.instanceId !== instanceId) blockers.add('status-unknown')
  if (intent?.state === 'ready') blockers.add('ready-report')
  if (intent?.reason === 'setup-failed') blockers.add(phase === 'switched' ? 'target-setup-failed' : 'setup-failed')
  if (!assignment) blockers.add('no-assignment')
  else if (!current) blockers.add('source-environment-changed')
  else if (assignment.state !== 'running' && phase !== 'switched') blockers.add('assignment-not-running')
  if (active || phase === 'switched') blockers.add('handoff-pending')
  if (phase === 'unconfirmed') blockers.add('status-unknown')
  if (!control.permissions.canHandoff && !active) {
    for (const { code } of control.handoff.blockers) blockers.add(code)
    if (!blockers.size) blockers.add('status-unknown')
  }
  const canAct = writable && control.permissions.canHandoff && !blockers.size && !operations.length
  const copySource = copy && locate(copy.source, copy.preparedAt, copy.sourcePairedAt)
  const copyTarget = copy && locate(copy.target, copy.preparedAt, copy.targetPairedAt)
  const currentCopy = Boolean(copy && copySource && copyTarget && copy.assignmentId === assignment?.id
    && copySource.locationKey === current?.locationKey && copySource.id !== copyTarget.id
    && Array.isArray(copy.files) && copy.patch && Number.isFinite(copy.preparedAt))
  const policy = await tx.get<ExecutionPolicyView>('execution-policy', JSON.stringify(['execution-policy']))
  const required: ExecutionPolicyView['requiredPermissions'] = policy?.requiredPermissions ?? ['read']
  const signature = [instanceId, access.actorId, access.sourceInstanceId, access.clientId, workItemId, ticketId, ticketVersion,
    trigger.target, trigger.capabilities, required, assignment?.id, assignment?.generation, current?.locationKey,
    copy?.id, copy?.status, copy?.preparedAt, copy?.verifiedAt, copy?.patch?.sha256, copy?.blockers?.map(item => item.code),
    record?.id, record?.state, record?.promptStartedAt]
  const targets = writable ? available.filter(item => item.environment.config.id !== assignment?.environment?.id).map(item => {
    const { environment } = item
    const target = place(item, local)
    const missingPermissions = required.filter(permission => !target.permissions.includes(permission))
    const eligible = !missingPermissions.length && (!trigger.target || targetMatches(environment.kind, trigger.target))
      && (!assignment?.nodeId || control.handoff?.targets.some(location => sameEnvironment(location, environment)) === true)
    const selected = currentCopy && target.locationKey === copyTarget?.locationKey
    const canPrepare = canAct && eligible && target.online !== false && current?.online !== false
    const canVerify = canPrepare && selected && !!copy?.baseCommit
    return { ...target, eligible, missingPermissions, canPrepare, canVerify,
      canHandoff: canVerify && copy?.status === 'verified' && Number.isFinite(copy.verifiedAt) && copy.blockers?.length === 0,
      expectedMigration: digest([...signature, target.locationKey]) }
  }) : []
  const authority = stopped || assignment?.state === 'stopping' ? 'stopped'
    : !assignment || ticket.state === 'ended' || assignment.state === 'ended' ? 'ended'
      : !current || phase === 'unconfirmed' ? 'unconfirmed' : 'assigned'
  return { authority, current, phase, writable, targets, blockers: [...blockers], operations,
    ...(appliedCommandId ? { appliedCommandId } : {}),
    ...(copy ? { copy: { ...copyView(copy, currentCopy, local && !!copySource && !!copyTarget), source: copySource, target: copyTarget } } : {}),
    ...(record ? { record: recordedHandoff(record, locate) } : {}) }
}

type MigrationDetail = { instanceId: string; conversationId: string; workItemId: string; ticketId?: string
  assignment?: { generation: string }; migration?: Awaited<ReturnType<typeof readWorkMigration>> }

export function assertWorkMigration(detail: MigrationDetail, command: { instanceId: string; conversationId?: string;
  ticketId: string; workItemId: string; expectedGeneration: string; targetEnvironmentId?: string; expectedMigration?: string }, step: Step) {
  const { migration } = detail
  const targetId = step === 'verify' ? migration?.copy?.target?.id : command.targetEnvironmentId
  const target = migration?.targets.find(item => item.id === targetId)
  if (!migration?.writable || !target || !command.expectedMigration || command.expectedMigration !== target.expectedMigration
    || command.targetEnvironmentId !== undefined && command.targetEnvironmentId !== targetId
    || detail.instanceId !== command.instanceId || detail.conversationId !== command.conversationId
    || detail.workItemId !== command.workItemId || detail.ticketId !== command.ticketId
    || command.expectedGeneration !== detail.assignment?.generation
    || !(step === 'prepare' ? target.canPrepare : step === 'verify' ? target.canVerify : target.canHandoff)) throw stale()
}
