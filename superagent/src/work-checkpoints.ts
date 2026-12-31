import { createHash } from 'node:crypto'
import type { Attention } from './attention.js'
import type { WorkCheckpointRecovery } from './checkpoint-recovery.js'
import { canonicalJson } from './commands.js'
import type { Assignment, ReadyReport } from './execution.js'
import { CoreError, identifier, type Work } from './model.js'
import { sanitizeSecrets } from './sanitize.js'
import type { AsyncTx } from './storage.js'
import { validateStoredRecord } from './storage-limits.js'
import type { MainWorkItem, MainWorkSplit } from './work-delegation.js'

export const workCheckpointKind = 'work-checkpoint'
const stages = ['plan', 'direction', 'failure', 'progress', 'completed'] as const
export type WorkCheckpointStage = typeof stages[number]

export interface WorkCheckpointInput {
  ticketId: string
  stage: WorkCheckpointStage
  eventId?: string
  expectedDirectionVersion?: number
  assignmentId?: string
  generation?: string
  plan?: string
  decision?: string
  reason?: string
  excluded?: readonly string[]
  evidence?: readonly string[]
  attempts?: readonly string[]
  pending?: readonly string[]
  nextStep?: string
  /** Only explicit prerequisite Tickets block recovery. Split order is recorded separately. */
  dependencies?: readonly string[]
  validationJobId?: string
  externalOperationIds?: readonly string[]
}

interface Dependency {
  ticketId: string
  directionVersion?: number
  targetVersion?: string
  reportId?: string
}

export interface WorkCheckpoint {
  id: string
  instanceId: string
  ticketId: string
  revision: number
  stage: WorkCheckpointStage
  directionVersion: number
  targetVersion: string
  mandateId: string
  assignmentId?: string
  generation?: string
  environmentVersion?: string
  workBriefId?: string
  workItemId?: string
  planItemIds: string[]
  planRevision?: number
  plan: string
  dependencies: Dependency[]
  decision: string
  reason: string
  excluded: string[]
  evidence: string[]
  attempts: string[]
  pending: string[]
  nextStep: string
  validationJobId?: string
  externalOperationIds: string[]
  requiresReplan: boolean
  invalidatedBy?: string
  recovery?: WorkCheckpointRecovery
  createdAt: number
}

function digest(value: unknown) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

function summary(text: string) {
  const clean = sanitizeSecrets(text).replaceAll('\u0000', '\\u0000')
  return clean.length > 2048 ? `${Array.from(clean).slice(0, 2047).join('')}…` : clean
}

function notes(values: readonly string[] = []) {
  return [...new Set(values.map(summary).filter(Boolean))]
}

function prefix(ticketId: string) { return `stage:${digest(ticketId)}:` }

export async function latestWorkCheckpoint(tx: AsyncTx, ticketId: string) {
  identifier(ticketId, 'ticketId')
  const after = prefix(ticketId)
  const [entry] = (await tx.scan<WorkCheckpoint>(workCheckpointKind, { after, limit: 1 })).items
  return entry?.id.startsWith(after) && entry.value.ticketId === ticketId && entry.value.instanceId === tx.instanceId
    ? entry.value : undefined
}

export async function checkpointBasis(tx: AsyncTx, ticketId: string) {
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId) return
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  const mandate = await tx.get<Work['mandate']>('mandate', ticket.mandateId)
  const decision = mandate && await tx.get<Work['decision']>('decision', mandate.decisionId)
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  if (!trigger || trigger.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId
    || !mandate || mandate.id !== ticket.mandateId || mandate.instanceId !== tx.instanceId
    || !decision || decision.id !== mandate.decisionId || decision.instanceId !== tx.instanceId
    || decision.triggerId !== trigger.id || decision.outcome !== 'accept'
    || intent?.ticketId !== ticketId || intent.instanceId !== tx.instanceId) return
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  if (assignment && assignment.ticketId !== ticketId) return
  const link = await tx.get<{ workBriefId: string; workItemId?: string; ticketId?: string }>('work-ticket', ticketId)
  const item = link?.workItemId ? await tx.get<MainWorkItem>('work-item', link.workItemId) : undefined
  const split = link && await tx.get<MainWorkSplit>('work-split', link.workBriefId)
  if (link?.ticketId && link.ticketId !== ticketId) return
  if (link?.workItemId && (!item || item.id !== link.workItemId || item.workBriefId !== link.workBriefId
    || split && (split.workBriefId !== link.workBriefId || !split.itemIds.includes(item.id)))) return
  const targetVersion = digest([trigger.id, trigger.source, trigger.text, trigger.nativeVersion ?? null,
    trigger.deliveryOrigin ?? null, trigger.environmentId ?? null, trigger.target ?? null, trigger.workspace ?? null,
    trigger.pathGrantVersion ?? null, trigger.pathGrants ?? [], trigger.capabilities ?? [], mandate, decision,
    link ?? null, item ?? null, split?.fingerprint ?? null])
  const environmentVersion = assignment?.environment && digest(assignment.environment)
  return { ticket, trigger, mandate, intent, assignment, link, split, item, directionVersion: ticket.directionVersion ?? 1,
    targetVersion, environmentVersion }
}

export type CheckpointBasis = NonNullable<Awaited<ReturnType<typeof checkpointBasis>>>

export function changedTarget(record: WorkCheckpoint, current: CheckpointBasis) {
  if (record.directionVersion !== current.directionVersion) return 'direction-changed'
  if (record.targetVersion !== current.targetVersion || record.mandateId !== current.ticket.mandateId) return 'target-changed'
  if (record.environmentVersion && record.environmentVersion !== current.environmentVersion) return 'environment-changed'
}

async function prerequisites(tx: AsyncTx, ticketId: string, ids: readonly string[]) {
  const unique = new Set(ids)
  if (unique.has(ticketId) || unique.size > 64) throw new CoreError('INVALID_INPUT', 'Invalid checkpoint prerequisites.')
  const dependencies: Dependency[] = []
  for (const id of unique) {
    identifier(id, 'dependency ticketId')
    const current = await checkpointBasis(tx, id)
    const report = await tx.get<ReadyReport>('report', id)
    dependencies.push({ ticketId: id,
      ...(current ? { directionVersion: current.directionVersion, targetVersion: current.targetVersion } : {}),
      ...(report?.ticketId === id && report.directionVersion === current?.directionVersion
        && report.assignmentId === current?.assignment?.id ? { reportId: report.id } : {}) })
  }
  return dependencies
}

const nextSteps: Record<WorkCheckpointStage, string> = {
  plan: 'Check prerequisites before dispatch.',
  direction: 'Ask Router to review the new direction.',
  failure: 'Verify the last attempt and any outstanding effects.',
  progress: 'Check the latest evidence before continuing.',
  completed: 'Reconcile the recorded result with its delivery.',
}

/** Store the checkpoint in the same transaction as the fact that justified it. */
export async function recordWorkCheckpoint(tx: AsyncTx, input: WorkCheckpointInput): Promise<WorkCheckpoint> {
  const { ticketId, stage } = input
  identifier(ticketId, 'ticketId')
  if (!stages.includes(stage)) throw new CoreError('INVALID_INPUT', 'Unknown work checkpoint stage.')
  // A Trigger ID combines several already validated identifiers. Only its digest is used as a record key.
  if (input.eventId !== undefined && (typeof input.eventId !== 'string' || !input.eventId.trim())) {
    throw new CoreError('INVALID_INPUT', 'A checkpoint event needs a stable identity.')
  }
  const eventKey = input.eventId && `event:${digest([ticketId, input.eventId])}`
  const fingerprint = digest(input)
  if (eventKey) {
    const prior = await tx.get<{ id: string; fingerprint: string }>(workCheckpointKind, eventKey)
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The checkpoint event changed.')
      const saved = await tx.get<WorkCheckpoint>(workCheckpointKind, prior.id)
      if (!saved || saved.ticketId !== ticketId) throw new CoreError('INCOMPLETE_STATE', 'Missing checkpoint for this event.')
      return saved
    }
  }
  const current = await checkpointBasis(tx, ticketId)
  if (!current) throw new CoreError('INCOMPLETE_STATE', 'The checkpoint needs the accepted Ticket and its authority.')
  const { ticket, trigger, intent, assignment, link, split, item, directionVersion, targetVersion, environmentVersion } = current
  if (input.expectedDirectionVersion !== undefined && input.expectedDirectionVersion !== directionVersion
    || input.assignmentId !== undefined && input.assignmentId !== assignment?.id
    || input.generation !== undefined && input.generation !== assignment?.generation) {
    throw new CoreError('STALE_ASSIGNMENT', 'The checkpoint belongs to an earlier work direction or Assignment.')
  }
  const previous = await latestWorkCheckpoint(tx, ticketId)
  const changed = previous && (previous.invalidatedBy ?? changedTarget(previous, current))
  const inherited = changed || stage === 'direction' ? undefined : previous
  const report = await tx.get<ReadyReport>('report', ticketId)
  const ready = report?.ticketId === ticketId && report.assignmentId === assignment?.id && report.directionVersion === directionVersion
  const attentionId = ticket.constraint?.attentionId
  const attention = attentionId && await tx.get<Attention>('attention', attentionId)
  const pending = attention && attention.ticketId === ticketId && attention.status === 'waiting' ? [attention.question] : []
  const dependencyIds = input.dependencies ?? (stage === 'plan' ? previous?.dependencies.map(item => item.ticketId) : undefined)
  const dependencies = dependencyIds ? await prerequisites(tx, ticketId, dependencyIds) : previous?.dependencies ?? []
  const externalOperationIds = [...new Set([...(previous?.externalOperationIds ?? []), ...(input.externalOperationIds ?? [])])]
  for (const id of externalOperationIds) identifier(id, 'operationId')
  if (input.validationJobId !== undefined) identifier(input.validationJobId, 'validationJobId')
  const revision = (previous?.revision ?? 0) + 1
  // Descending sequence keys keep newest-first pagination stable when clocks move or another stage is committed.
  const id = `${prefix(ticketId)}${String(Number.MAX_SAFE_INTEGER - revision).padStart(16, '0')}`
  const failure = stage === 'failure' ? intent.failure?.message : undefined
  const record: WorkCheckpoint = {
    id, instanceId: tx.instanceId, ticketId, revision, stage, directionVersion, targetVersion, mandateId: ticket.mandateId,
    ...(assignment ? { assignmentId: assignment.id, generation: assignment.generation } : {}),
    ...(environmentVersion ? { environmentVersion } : {}),
    ...(link ? { workBriefId: link.workBriefId } : {}), ...(item ? { workItemId: item.id } : {}),
    planItemIds: split?.itemIds ?? [], ...(split ? { planRevision: split.revision ?? 1 } : {}),
    plan: summary(input.plan ?? inherited?.plan ?? item?.goal ?? trigger.text), dependencies,
    decision: summary(input.decision ?? intent.reason), reason: summary(input.reason ?? failure ?? ticket.constraint?.reason ?? intent.reason),
    excluded: notes(input.excluded), evidence: notes([trigger.id, ticket.mandateId, ...(item ? [item.id] : []),
      ...(ready ? [report.id] : []), ...(attentionId ? [attentionId] : []), ...(input.evidence ?? [])]),
    attempts: notes([...(input.attempts ?? []), ...(failure ? [failure] : [])]), pending: notes([...pending, ...(input.pending ?? [])]),
    nextStep: summary(input.nextStep ?? nextSteps[stage]), externalOperationIds,
    ...(input.validationJobId ? { validationJobId: input.validationJobId } : {}),
    requiresReplan: stage === 'direction' || stage !== 'plan' && Boolean(changed || previous?.requiresReplan),
    createdAt: Date.now(),
  }
  validateStoredRecord(record)
  await tx.insert(workCheckpointKind, id, record)
  if (eventKey) await tx.insert(workCheckpointKind, eventKey, { id, fingerprint })
  return record
}

export async function readWorkCheckpoints(tx: AsyncTx, ticketId: string, options: { limit?: number; cursor?: string } = {}) {
  identifier(ticketId, 'ticketId')
  const start = prefix(ticketId)
  const { limit = 20, cursor } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || cursor !== undefined
    && (typeof cursor !== 'string' || !cursor.startsWith(start) || !/^\d{16}$/u.test(cursor.slice(start.length)))) {
    throw new CoreError('INVALID_INPUT', 'Invalid work checkpoint page or Ticket cursor.')
  }
  const page = await tx.scan<WorkCheckpoint>(workCheckpointKind, { after: cursor ?? start, limit: limit + 1 })
  const records = page.items.filter(entry => entry.id.startsWith(start) && entry.value.ticketId === ticketId
    && entry.value.instanceId === tx.instanceId)
  const current = await checkpointBasis(tx, ticketId)
  const items = records.slice(0, limit).map(({ value }) => {
    const invalidatedBy = value.invalidatedBy ?? (current ? changedTarget(value, current) : 'missing-evidence')
    return { ...value, invalidated: Boolean(invalidatedBy), ...(invalidatedBy ? { invalidatedBy } : {}) }
  })
  return { ticketId, items, ...(records.length > limit ? { cursor: records[limit - 1]!.id } : {}) }
}
