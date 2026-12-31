import { CoreError, identifier, type Work } from './model.js'
import { isExecutionPaused } from './execution-pauses.js'
import { digest, operationIdentity, operationRequestOf, type OperationIdentity, type OperationRequest } from './operation-approval.js'
import type { OperationAuthorization } from './operation-policy.js'
import type { StopState } from './execution.js'
import type { Delivery } from './deliveries.js'
import type { JobRecord } from './jobs.js'
import type { AsyncTx } from './storage.js'

export const operationReceiptKind = 'operation-receipt'
export const maxOperationAttempts = 3
export type OperationRecoveryDecision = 'hold' | 'recheck' | 'stop'
export type OperationState = 'not-applied' | 'running' | 'unknown' | 'applied'

interface OperationSource {
  source: 'policy' | 'github' | 'remote'
  actorId?: string
  targetId?: string
  deliveryId?: string
  effectId?: string
  jobId?: string
}

type ExternalReceipt = { kind: 'github'; messageId: string }
  | { kind: 'remote'; jobId: string; outcome: 'exited' | 'cancelled' }
  | { kind: 'adapter'; digest: string }

export interface OperationReceipt extends OperationIdentity, OperationSource {
  operationId: string
  ticketId?: string
  generation?: string
  state: OperationState
  attempts: number
  lastVerifiedAttempt?: number
  lastVerifiedAt?: number
  revision: number
  createdAt: number
  updatedAt: number
  policyRevision?: string
  approvalId?: string
  ruleIds?: string[]
  externalReceipt?: ExternalReceipt
  attentionId?: string
  decision?: OperationRecoveryDecision
  decidedAt?: number
}

const kind = operationReceiptKind
const receiptKey = (id: string) => `receipt:${digest(id)}`
const questionKey = (id: string) => `question:${digest(id)}`
const blockedPrefix = (ticketId: string) => `blocked:${digest(ticketId)}:`

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every(key => allowed.includes(key))
}

function operationSourceOf(source: OperationSource): OperationSource {
  if (!source || !['policy', 'github', 'remote'].includes(source.source)) {
    throw new CoreError('INVALID_INPUT', 'Choose a valid external operation source.')
  }
  const normalized: OperationSource = { source: source.source }
  for (const field of ['actorId', 'targetId', 'deliveryId', 'effectId', 'jobId'] as const) {
    const value = source[field]
    if (value !== undefined) {
      identifier(value, field)
      normalized[field] = value
    }
  }
  return normalized
}

function externalReceiptOf(value: unknown): ExternalReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CoreError('INVALID_INPUT', 'A trusted external receipt is required.')
  }
  const receipt = value as Record<string, unknown>
  if (receipt.kind === 'github' && hasOnlyKeys(receipt, ['kind', 'messageId'])) {
    identifier(receipt.messageId, 'messageId')
    if (!/^[1-9]\d*$/u.test(receipt.messageId)) throw new CoreError('INVALID_INPUT', 'A GitHub receipt needs a native comment ID.')
    return { kind: 'github', messageId: receipt.messageId }
  }
  if (receipt.kind === 'remote' && hasOnlyKeys(receipt, ['kind', 'jobId', 'outcome'])) {
    identifier(receipt.jobId, 'jobId')
    if (receipt.outcome !== 'exited' && receipt.outcome !== 'cancelled') {
      throw new CoreError('INVALID_INPUT', 'Choose a valid remote operation outcome.')
    }
    return { kind: 'remote', jobId: receipt.jobId, outcome: receipt.outcome }
  }
  if (receipt.kind === 'adapter' && hasOnlyKeys(receipt, ['kind', 'digest'])) {
    if (typeof receipt.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(receipt.digest)) {
      throw new CoreError('INVALID_INPUT', 'An adapter receipt must contain a SHA-256 digest.')
    }
    return { kind: 'adapter', digest: receipt.digest }
  }
  throw new CoreError('INVALID_INPUT', 'The external receipt contains unsupported or private fields.')
}

function observationOf(value: Observation): Observation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CoreError('INVALID_INPUT', 'An external operation observation is required.')
  }
  const observation = value as unknown as Record<string, unknown>
  if (observation.state === 'applied' && hasOnlyKeys(observation, ['state', 'externalReceipt'])) {
    return { state: 'applied', externalReceipt: externalReceiptOf(observation.externalReceipt) }
  }
  if ((observation.state === 'unknown' || observation.state === 'not-applied')
    && hasOnlyKeys(observation, ['state'])) {
    return { state: observation.state }
  }
  throw new CoreError('INVALID_INPUT', 'The external operation observation is invalid.')
}

export function readOperationIn(tx: AsyncTx, operationId: string) {
  identifier(operationId, 'operationId')
  return tx.get<OperationReceipt>(kind, receiptKey(operationId))
}

export async function listOperationsIn(tx: AsyncTx, ticketId?: string) {
  if (ticketId !== undefined) identifier(ticketId, 'ticketId')
  const receipts: OperationReceipt[] = []
  let after = 'receipt:'
  while (after) {
    const page = await tx.scan<OperationReceipt>(kind, { after, limit: 100 })
    for (const { id, value } of page.items) {
      if (id.startsWith('receipt:') && (!ticketId || value.ticketId === ticketId)) receipts.push(value)
    }
    after = page.cursor ?? ''
  }
  return receipts.sort((a, b) => Number(b.state === 'unknown') - Number(a.state === 'unknown') || b.updatedAt - a.updatedAt)
}

export async function operationBlockedIn(tx: AsyncTx, ticketId: string) {
  identifier(ticketId, 'ticketId')
  const prefix = blockedPrefix(ticketId)
  let after = prefix
  let resumedAt: number | undefined
  while (after) {
    const page = await tx.scan<string>(kind, { after, limit: 1 })
    const entry = page.items[0]
    if (!entry?.id.startsWith(prefix)) return false
    // A late terminal receipt cannot release a stop. Only an explicit, confirmed resume can do so.
    const operation = await readOperationIn(tx, entry.value)
    if (!operation || operation.ticketId !== ticketId || operation.state === 'unknown' || operation.decision !== 'stop'
      || operation.decidedAt === undefined) return true
    if (resumedAt === undefined) {
      const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
      const stop = head && await tx.get<StopState>('stop-state', head.stopId)
      if (!stop || stop.ticketId !== ticketId || stop.state !== 'stopped' || stop.pendingDeviceConfirmation
        || !stop.resumeCommandId || stop.resumedAt === undefined) return true
      resumedAt = stop.resumedAt
    }
    if (operation.decidedAt > resumedAt) return true
    after = page.cursor ?? ''
  }
  return false
}

function blocks(record: OperationReceipt) {
  return record.state === 'unknown' || record.decision === 'stop'
}

async function save(tx: AsyncTx, record: OperationReceipt, previous?: OperationReceipt) {
  const key = receiptKey(record.operationId)
  const next = { ...record, revision: (previous?.revision ?? 0) + 1, updatedAt: Date.now() }
  if (previous) {
    if (!await tx.replace(kind, key, next)) throw new CoreError('IDENTITY_CONFLICT', 'The operation receipt changed before it could be saved.')
  }
  else await tx.insert(kind, key, next)
  // One unresolved operation cannot clear another operation's hold on the same Ticket.
  if (record.ticketId && blocks(next) !== (previous ? blocks(previous) : false)) {
    const index = blockedPrefix(record.ticketId) + digest(record.operationId)
    if (blocks(next)) {
      const existing = await tx.get<string>(kind, index)
      if (existing === undefined) await tx.insert(kind, index, record.operationId)
      else if (existing !== record.operationId) throw new CoreError('IDENTITY_CONFLICT', 'The operation blocker index is inconsistent.')
    }
    else await tx.remove(kind, index)
  }
  return next
}

export async function prepareOperationIn(tx: AsyncTx, input: OperationRequest, source: OperationSource, authorization?: OperationAuthorization) {
  const identity = operationIdentity(operationRequestOf(input))
  const { operationId, ticketId, generation } = identity.request
  const normalizedSource = operationSourceOf(source)
  if (authorization && authorization.fingerprint !== identity.fingerprint) {
    throw new CoreError('IDENTITY_CONFLICT', 'The authorization belongs to a different operation.')
  }
  const current = await readOperationIn(tx, operationId)
  if (current) {
    if (current.fingerprint !== identity.fingerprint || current.source !== normalizedSource.source
      || current.actorId !== normalizedSource.actorId || current.targetId !== normalizedSource.targetId
      || (current.deliveryId ?? operationId) !== (normalizedSource.deliveryId ?? operationId)
      || current.effectId !== normalizedSource.effectId || current.jobId !== normalizedSource.jobId) {
      throw new CoreError('IDENTITY_CONFLICT', 'The original operation has a different target, owner or parameter digest.')
    }
    if (authorization?.configured && !current.policyRevision && !current.attempts && current.state === 'not-applied') {
      return save(tx, { ...current, policyRevision: authorization.policyRevision }, current)
    }
    return current
  }
  const now = Date.now()
  return save(tx, { ...identity, operationId, ...normalizedSource, ...(ticketId ? { ticketId } : {}),
    ...(authorization?.configured ? { policyRevision: authorization.policyRevision } : {}),
    ...(generation ? { generation } : {}), state: 'not-applied', attempts: 0, revision: 0, createdAt: now, updatedAt: now })
}

async function currentOperation(tx: AsyncTx, expected: OperationReceipt) {
  const current = await readOperationIn(tx, expected.operationId)
  if (!current || current.operationId !== expected.operationId || current.fingerprint !== expected.fingerprint) {
    throw new CoreError('IDENTITY_CONFLICT', 'The original operation could not be verified.')
  }
  return current
}

/** An older dispatch intent proves that an attempt was reserved, but cannot prove its outcome. */
export async function restoreDispatchIn(tx: AsyncTx, expected: OperationReceipt,
  legacy?: { policyRevision: string; approvalId?: string; startedAt: number }) {
  const current = await currentOperation(tx, expected)
  if (current.state !== 'not-applied' || current.attempts !== 0) return current
  return save(tx, { ...current, state: 'unknown', attempts: 1,
    ...(legacy ? { policyRevision: legacy.policyRevision, createdAt: legacy.startedAt } : {}),
    ...(legacy?.approvalId ? { approvalId: legacy.approvalId } : {}) }, current)
}

/** Commit the claim with the adapter's own authority checks and native dispatch intent. */
export async function claimOperationIn(tx: AsyncTx, expected: OperationReceipt, authorization?: OperationAuthorization) {
  const current = await currentOperation(tx, expected)
  if (current.state === 'applied') throw new CoreError('OPERATION_ALREADY_EXECUTED', 'This operation already has a recorded result.')
  if (current.state === 'running') throw new CoreError('OPERATION_IN_PROGRESS', 'This operation is already running.')
  if (current.state !== 'not-applied' || current.attempts > 0 && current.lastVerifiedAttempt !== current.attempts) {
    throw new CoreError('OPERATION_OUTCOME_UNKNOWN', 'Check the original operation before continuing.')
  }
  if (current.decision === 'stop' || current.decision === 'hold' || current.revision !== expected.revision) {
    throw new CoreError('OPERATION_BLOCKED', 'The operation was paused, stopped or changed.')
  }
  if (current.attempts >= maxOperationAttempts) throw new CoreError('OPERATION_RETRY_EXHAUSTED', 'The operation attempt limit was reached.')
  if (current.ticketId && (await tx.get<Work['ticket']>('ticket', current.ticketId))?.constraint?.kind === 'stopped') {
    throw new CoreError('TICKET_STOPPED', 'The work was stopped before dispatch.')
  }
  if (current.ticketId && await operationBlockedIn(tx, current.ticketId) || await isExecutionPaused(tx, current.request)) {
    throw new CoreError('OPERATION_BLOCKED', 'Resolve the pending external operation or resume the work before dispatch.')
  }
  if ((current.source === 'policy' || current.policyRevision) && !authorization?.configured
    || authorization && (authorization.fingerprint !== current.fingerprint || authorization.decision !== 'allow')) {
    throw new CoreError('OPERATION_NOT_AUTHORIZED', 'The current authorization does not cover the original operation.')
  }
  const { approvalId: _approval, policyRevision: _revision, ruleIds: _rules, attentionId: _question,
    decidedAt: _decidedAt, decision: _decision, ...base } = current
  return save(tx, { ...base, state: 'running', attempts: current.attempts + 1,
    ...(authorization?.configured ? { policyRevision: authorization.policyRevision,
      ruleIds: authorization.rules.filter(rule => rule.matched).map(rule => rule.id) } : {}),
    ...(authorization?.approval ? { approvalId: authorization.approval.id } : {}) }, current)
}

type Observation = { state: 'unknown' | 'not-applied' } | { state: 'applied'; externalReceipt: ExternalReceipt }

/** Only trusted adapters can attest to an outcome. Decisions never supply platform evidence. */
export async function observeOperationIn(tx: AsyncTx, expected: OperationReceipt, observation: Observation) {
  const normalized = observationOf(observation)
  const current = await currentOperation(tx, expected)
  if (normalized.state === 'applied') {
    const evidence = normalized.externalReceipt
    if (evidence.kind !== (current.source === 'policy' ? 'adapter' : current.source)
      || evidence.kind === 'remote' && evidence.jobId !== current.jobId) {
      throw new CoreError('IDENTITY_CONFLICT', 'The external receipt belongs to a different operation source or job.')
    }
  }
  if (current.state === 'applied') {
    if (normalized.state === 'applied' && (!current.externalReceipt || digest(externalReceiptOf(current.externalReceipt)) !== digest(normalized.externalReceipt))) {
      throw new CoreError('IDENTITY_CONFLICT', 'Two external receipts disagree about the same operation.')
    }
    return current
  }
  if (current.attempts !== expected.attempts) return current
  if (current.state === normalized.state && (current.state !== 'not-applied' || !current.attempts || current.lastVerifiedAttempt === current.attempts)) return current
  if (normalized.state !== 'applied' && expected.revision !== current.revision) return current
  if (normalized.state === 'applied') return save(tx, { ...current, state: 'applied', externalReceipt: normalized.externalReceipt }, current)
  if (normalized.state === 'not-applied' && current.attempts > 0) {
    return save(tx, { ...current, state: 'not-applied', lastVerifiedAttempt: current.attempts, lastVerifiedAt: Date.now() }, current)
  }
  return save(tx, { ...current, state: normalized.state }, current)
}

export async function linkOperationQuestionIn(tx: AsyncTx, operationId: string, attentionId: string) {
  identifier(attentionId, 'attentionId')
  const record = await readOperationIn(tx, operationId)
  if (!record || record.state !== 'unknown' || record.decision === 'stop') return record
  if (record.attentionId === attentionId) return record
  const key = questionKey(attentionId)
  if (record.attentionId || await tx.get(kind, key)) throw new CoreError('IDENTITY_CONFLICT', 'The recovery question is already linked.')
  await tx.insert(kind, key, operationId)
  return save(tx, { ...record, attentionId }, record)
}

export async function operationForQuestionIn(tx: AsyncTx, attentionId: string) {
  identifier(attentionId, 'attentionId')
  const id = await tx.get<string>(kind, questionKey(attentionId))
  const record = id ? await readOperationIn(tx, id) : undefined
  return record?.attentionId === attentionId ? record : undefined
}

export async function decideOperationIn(tx: AsyncTx, operationId: string, decision: OperationRecoveryDecision, expectedRevision?: number) {
  identifier(operationId, 'operationId')
  if (decision !== 'hold' && decision !== 'stop' && decision !== 'recheck') {
    throw new CoreError('INVALID_INPUT', 'Choose whether to hold, recheck or stop this operation.')
  }
  const record = await readOperationIn(tx, operationId)
  if (!record) throw new CoreError('NOT_FOUND', 'The external operation does not exist.')
  if (expectedRevision !== undefined && expectedRevision !== record.revision) {
    throw new CoreError('CONFIG_REVISION_CONFLICT', 'The operation changed. Review the latest receipt.')
  }
  if (record.decision === 'stop' && decision === 'stop') return record
  const ticket = record.ticketId ? await tx.get<Work['ticket']>('ticket', record.ticketId) : undefined
  if (record.state !== 'unknown' || record.decision === 'stop'
    || decision !== 'stop' && ticket?.constraint?.kind === 'stopped') {
    throw new CoreError('OPERATION_BLOCKED', 'This operation is already resolved or stopped.')
  }
  if (ticket && record.source === 'github' && record.deliveryId) {
    const delivery = await tx.get<Delivery>('delivery', record.deliveryId)
    if (!delivery || delivery.ticketId !== ticket.id || delivery.effectId !== record.effectId
      || delivery.effectGeneration !== record.generation
      || delivery.basis.kind === 'ready-report' && delivery.basis.directionVersion !== (ticket.directionVersion ?? 1)) {
      throw new CoreError('REFERENCE_STALE', 'Review the current result before deciding on a delivery.')
    }
  }
  return save(tx, { ...record, decision, decidedAt: Date.now() }, record)
}

export function remoteOperationId(ticketId: string, jobId: string) {
  return `remote:${digest([ticketId, jobId])}`
}

export async function recordRemoteOperationIn(tx: AsyncTx, job: JobRecord | undefined) {
  if (!job?.remote || job.environmentKind !== 'remote') return
  const { remote, ticketId, id: jobId } = job
  const wrongOwner = remote.ownerId !== undefined && remote.ownerId !== remote.actorId
  const operationId = remoteOperationId(ticketId, jobId)
  const previous = await readOperationIn(tx, operationId)
  // A live range can be adopted by a successor Assignment. Its launch authority stays with the original generation.
  const record = await prepareOperationIn(tx, { operationId, ticketId, capability: 'environment', action: 'command', risk: 'high',
    resource: job.environmentId, deviceId: remote.deviceId, assignmentId: previous?.request.assignmentId ?? job.assignmentId,
    generation: previous?.generation ?? job.generation, params: { command: job.command, jobId, deviceIncarnation: remote.deviceIncarnation,
      actorId: remote.actorId } }, { source: 'remote', actorId: remote.actorId, jobId, targetId: remote.deviceId })
  if (job.state === 'starting') {
    if (wrongOwner) throw new CoreError('OPERATION_NOT_AUTHORIZED', 'The original device job belongs to a different actor.')
    if (previous) throw new CoreError('OPERATION_IN_PROGRESS', 'Inspect the original device job before starting another range.')
    return claimOperationIn(tx, record)
  }
  if (record.state === 'applied') {
    if (job.state === 'exited' || job.state === 'cancelled') {
      return observeOperationIn(tx, record, { state: 'applied', externalReceipt: {
        kind: 'remote', jobId, outcome: job.state === 'exited' ? 'exited' : 'cancelled' } })
    }
    return record
  }
  const terminal = job.state === 'exited' || job.state === 'cancelled'
  const state = wrongOwner || job.state === 'unknown' ? 'unknown' : terminal ? 'applied' : 'running'
  const stopped = job.cancelReason === 'stop' && record.decision !== 'stop'
  let updated = record
  if (state !== record.state || stopped) {
    updated = await save(tx, { ...record, attempts: Math.max(1, record.attempts), state,
      ...(stopped ? { decision: 'stop', decidedAt: Date.now() } : {}),
      ...(state === 'applied' ? { externalReceipt: { kind: 'remote', jobId, outcome: job.state === 'exited' ? 'exited' : 'cancelled' } } : {}) }, record)
  }
  if (remote.recoveryQuestionId && state === 'unknown') return linkOperationQuestionIn(tx, operationId, remote.recoveryQuestionId)
  return updated
}
