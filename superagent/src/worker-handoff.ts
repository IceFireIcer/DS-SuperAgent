import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Assignment, ReadyReport, SessionRollover, StopState } from './execution.js'
import { CoreError, identifier, type Work } from './model.js'
import type { AsyncTx } from './storage.js'
import { changedTarget, checkpointBasis, latestWorkCheckpoint, type WorkCheckpointStage } from './work-checkpoints.js'
import type { WorkInput, WorkOwnership } from './work-inputs.js'

type ForkTiming = { preparedAt: number; checkpointAt: number; successorAt: number }
type Progress = { at: number; endSeq: number; assignmentId: string; generation: string }
type Failure = { at: number; code: string }
interface HandoffFacts {
  previousGeneration: string
  throughSeq?: number
  timing?: ForkTiming
  checkpoint?: { id: string; revision: number; stage: WorkCheckpointStage; directionVersion: number; usable: boolean }
  workItemId?: string
  constraints?: string
  failure?: Failure
}

export interface PreparedWorkerHandoff extends HandoffFacts {
  instanceId: string
  ticketId: string
  previousAssignmentId: string
  previousSessionId: string
  sessionId: string
  throughSeq: number
  triggerId: string
  mandateId: string
  inputId?: string
  directionVersion: number
}

export type WorkerRollover = SessionRollover & {
  continuity?: HandoffFacts & { generation: string; progress?: Progress }
}

// Only switched bindings belong in the public session-rollover history prefix.
const preparedKey = (run: Pick<Assignment, 'ticketId' | 'id'>) => JSON.stringify(['worker-handoff-prepared', run.ticketId, run.id])
const rolloverKey = (run: Assignment) => `${JSON.stringify(['session-rollover', run.ticketId])}:${run.sessionId}`
const stale = () => new CoreError('STALE_ASSIGNMENT', 'The Worker handoff no longer matches its execution binding.')
const sequence = (value: number | undefined): value is number => value !== undefined && Number.isSafeInteger(value) && value >= 0

function matches(row: Assignment | undefined, run: Assignment) {
  return row?.id === run.id && row.ticketId === run.ticketId && row.generation === run.generation && row.sessionId === run.sessionId
}

export async function workerStopIn(tx: AsyncTx, ticket: Work['ticket']) {
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticket.id]))
  const id = head?.stopId ?? ticket.constraint?.stopId
  const row = id ? await tx.get<StopState>('stop-state', id) : undefined
  const stop = row?.id === id && row?.instanceId === tx.instanceId && row.ticketId === ticket.id ? row : undefined
  return { blocked: ticket.constraint?.kind === 'stopped' || !!head && (!stop || !sequence(stop.resumedAt)), stop }
}

function sameEnvironment(previous: Assignment, next: Assignment) {
  return isDeepStrictEqual(previous.environment, next.environment) && previous.expectedPairedAt === next.expectedPairedAt
    && previous.environmentHandoffId === next.environmentHandoffId
}

async function executionLineage(tx: AsyncTx, run: Assignment) {
  const rows = [run]
  const seen = new Set([run.id])
  let cursor = run
  while (cursor.recovery?.reason === 'HOST_REPLACED' && rows.length < 1000) {
    const id = cursor.recovery.previousAssignmentId
    if (!cursor.recovery.takeoverId || seen.has(id)) break
    const previous = await tx.get<Assignment>('assignment-history', `${JSON.stringify(['assignment-history', run.ticketId])}:${id}`)
    if (previous?.id !== id || previous.ticketId !== run.ticketId || previous.sessionId !== run.sessionId
      || previous.generation === cursor.generation || previous.state !== 'ended' || !sameEnvironment(previous, cursor)) break
    rows.push(previous)
    seen.add(id)
    cursor = previous
  }
  return rows
}

export async function workerInputOwnership(tx: AsyncTx, input: WorkInput) {
  const suffix = createHash('sha256').update(input.sourceEventId).digest('hex')
  const key = `${JSON.stringify(['work-ownership', input.ticketId])}:${suffix}`
  const owner = await tx.get<WorkOwnership>('work-ownership', key)
  if (owner?.id === key && owner.instanceId === tx.instanceId && owner.ticketId === input.ticketId
    && owner.inputId === input.id && owner.sourceEventId === input.sourceEventId) return owner
}

async function handoffBasis(tx: AsyncTx, run: Assignment, inputId?: string) {
  const { ticketId } = run
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  const lineage = await executionLineage(tx, run)
  if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId || ticket.state !== 'open' || ticket.constraint
    || intent?.ticketId !== ticketId || intent.instanceId !== tx.instanceId || intent.state === 'ready'
    || !['worker-running', 'worker-background', 'followup-pending'].includes(intent.reason)
      && !(lineage.length > 1 && intent.reason === 'recovery-pending')) return
  if ((await workerStopIn(tx, ticket)).blocked) return
  const report = await tx.get<ReadyReport>('report', ticketId)
  if (report?.ticketId === ticketId && lineage.some(row => report.assignmentId === row.id && report.sessionId === row.sessionId)
    && report.inputId === inputId) return
  if (!inputId) return { ticket, directionVersion: ticket.directionVersion ?? 1 }
  const input = await tx.get<WorkInput>('work-input', inputId)
  if (input?.id !== inputId || input.instanceId !== tx.instanceId || input.ticketId !== ticketId || input.state !== 'pending'
    || input.ownership !== 'worker' || !input.delivery
    || !lineage.some(row => input.delivery?.assignmentId === row.id && input.delivery.sessionId === row.sessionId)
    || input.delivery.completedAt !== undefined || input.delivery.exhaustedAt !== undefined
    || (await workerInputOwnership(tx, input))?.state !== 'owned') return
  return { ticket, directionVersion: input.directionVersion }
}

async function retainedFacts(tx: AsyncTx, run: Assignment): Promise<HandoffFacts> {
  const basis = await checkpointBasis(tx, run.ticketId)
  const record = await latestWorkCheckpoint(tx, run.ticketId)
  const item = basis?.item
  const usable = !!basis && !!record && !record.requiresReplan && !record.invalidatedBy && !changedTarget(record, basis)
    && (!record.workItemId || record.workItemId === item?.id && record.workBriefId === item.workBriefId)
  return { previousGeneration: run.generation,
    ...(item ? { workItemId: item.id, constraints: item.constraints } : {}),
    ...(record ? { checkpoint: { id: record.id, revision: record.revision, stage: record.stage,
      directionVersion: record.directionVersion, usable } } : {}) }
}

export async function readPreparedWorkerHandoff(tx: AsyncTx, run: Assignment) {
  for (const owner of await executionLineage(tx, run)) {
    const saved = await tx.get<PreparedWorkerHandoff>('session-rollover', preparedKey(owner))
    if (saved?.instanceId === tx.instanceId && saved.ticketId === run.ticketId && saved.previousAssignmentId === owner.id
      && saved.previousGeneration === owner.generation && saved.previousSessionId === run.sessionId && saved.sessionId
      && saved.sessionId !== run.sessionId && sequence(saved.throughSeq)) return saved
  }
}

export async function prepareWorkerHandoff(tx: AsyncTx, run: Assignment, sessionId: string, throughSeq: number,
  timing?: ForkTiming, inputId?: string) {
  identifier(sessionId, 'sessionId')
  const current = await tx.get<Assignment>('assignment', run.ticketId)
  if (!matches(current, run) || current?.state !== 'running' || current.runtimeToken !== run.runtimeToken
    || sessionId === run.sessionId || !sequence(throughSeq) || throughSeq < (current.sessionEndSeq ?? 0)) throw stale()
  const basis = await handoffBasis(tx, run, inputId)
  if (!basis) throw stale()
  const existing = await readPreparedWorkerHandoff(tx, run)
  if (existing) {
    if (existing.sessionId !== sessionId || existing.throughSeq !== throughSeq || existing.inputId !== inputId) throw stale()
    return
  }
  if (timing && (!sequence(timing.preparedAt) || !sequence(timing.checkpointAt) || !sequence(timing.successorAt))) throw stale()
  const saved: PreparedWorkerHandoff = { instanceId: tx.instanceId, ticketId: run.ticketId, previousAssignmentId: run.id,
    previousSessionId: run.sessionId, sessionId, throughSeq, triggerId: basis.ticket.triggerId, mandateId: basis.ticket.mandateId,
    directionVersion: basis.directionVersion, ...(inputId ? { inputId } : {}),
    ...(timing ? { timing: { preparedAt: timing.preparedAt, checkpointAt: timing.checkpointAt, successorAt: timing.successorAt } } : {}),
    ...await retainedFacts(tx, run) }
  await tx.insert('session-rollover', preparedKey(run), saved)
}

export async function pendingWorkerHandoff(tx: AsyncTx, run: Assignment) {
  const saved = await readPreparedWorkerHandoff(tx, run)
  if (!saved || saved.failure) return
  const current = await tx.get<Assignment>('assignment', run.ticketId)
  if (!matches(current, run) || current?.runtimeToken !== run.runtimeToken
    || current?.state !== 'running' && !(current?.state === 'pending' && current.recovery?.reason === 'HOST_REPLACED')
    || (current.sessionEndSeq ?? 0) > saved.throughSeq) return
  const basis = await handoffBasis(tx, run, saved.inputId)
  if (basis && basis.ticket.triggerId === saved.triggerId && basis.ticket.mandateId === saved.mandateId
    && (!saved.inputId || basis.directionVersion === saved.directionVersion)) return saved
}

/** The caller has already saved both Assignments in this transaction. */
export async function commitWorkerHandoff(tx: AsyncTx, previous: Assignment, next: Assignment, rollover: SessionRollover) {
  const { ticketId } = previous
  const current = await tx.get<Assignment>('assignment', ticketId)
  const ended = await tx.get<Assignment>('assignment-history', `${JSON.stringify(['assignment-history', ticketId])}:${previous.id}`)
  const persistedNext = matches(current, next) ? current
    : await tx.get<Assignment>('assignment-history', `${JSON.stringify(['assignment-history', ticketId])}:${next.id}`)
  if (!matches(persistedNext, next) || !matches(ended, previous) || ended?.state !== 'ended'
    || next.ticketId !== ticketId || previous.id === next.id || previous.sessionId === next.sessionId || previous.generation === next.generation
    || !sameEnvironment(previous, next) || !sameEnvironment(ended, persistedNext!)
    || rollover.instanceId !== tx.instanceId || rollover.ticketId !== ticketId || rollover.id !== rolloverKey(next)
    || rollover.previousAssignmentId !== previous.id || rollover.previousSessionId !== previous.sessionId
    || rollover.assignmentId !== next.id || rollover.sessionId !== next.sessionId || rollover.reason !== 'CONTEXT_WINDOW'
    || !sequence(rollover.createdAt)) throw stale()
  const existing = await tx.get<WorkerRollover>('session-rollover', rollover.id)
  if (existing) {
    const { continuity, ...recorded } = existing
    if (!isDeepStrictEqual(recorded, rollover) || continuity?.generation !== next.generation
      || continuity.previousGeneration !== previous.generation) throw stale()
    return
  }
  if (!matches(current, next) || current?.state !== 'pending') throw stale()
  const prepared = await readPreparedWorkerHandoff(tx, previous)
  const basis = await handoffBasis(tx, previous, rollover.inputId)
  if (!basis || basis.ticket.triggerId !== rollover.evidence.triggerId || basis.ticket.mandateId !== rollover.mandateId
    || (rollover.directionVersion ?? 1) !== basis.directionVersion || rollover.constraint
    || prepared && (!rollover.forked || prepared.failure || prepared.sessionId !== next.sessionId
      || prepared.inputId !== rollover.inputId || prepared.triggerId !== basis.ticket.triggerId || prepared.mandateId !== basis.ticket.mandateId
      || prepared.throughSeq !== ended.sessionEndSeq || prepared.inputId && prepared.directionVersion !== basis.directionVersion)) throw stale()
  const facts = prepared ?? await retainedFacts(tx, previous)
  const continuity: WorkerRollover['continuity'] = { previousGeneration: previous.generation, generation: next.generation,
    ...(facts.timing ? { timing: facts.timing } : {}), ...(prepared ? { throughSeq: prepared.throughSeq } : {}),
    ...(facts.checkpoint ? { checkpoint: facts.checkpoint } : {}),
    ...(facts.workItemId ? { workItemId: facts.workItemId, constraints: facts.constraints ?? '' } : {}) }
  await saveProgress(tx, previous, { endSeq: ended.sessionEndSeq })
  await tx.insert<WorkerRollover>('session-rollover', rollover.id, { ...rollover, continuity })
  if (prepared) await tx.remove('session-rollover', preparedKey({ ticketId, id: prepared.previousAssignmentId }))
}

type ProgressResult = { endSeq: number | undefined } | { code: string | undefined }

function failure(code: string | undefined): Failure {
  return { at: Date.now(), code: code && /^[A-Z][A-Z0-9_]{0,63}$/u.test(code) ? code : 'WORKER_FAILED' }
}

// A Host takeover replaces the execution identity. A retry can reuse the same Session but starts a separate attempt.
async function continuesRollover(tx: AsyncTx, run: Assignment, row: WorkerRollover) {
  return (await executionLineage(tx, run)).some(owner => owner.id === row.assignmentId && owner.generation === row.continuity?.generation)
}

async function saveProgress(tx: AsyncTx, run: Assignment, result: ProgressResult) {
  const id = rolloverKey(run)
  const row = await tx.get<WorkerRollover>('session-rollover', id)
  const facts = row?.continuity
  if (!row || row.id !== id || row.instanceId !== tx.instanceId || row.ticketId !== run.ticketId || row.sessionId !== run.sessionId
    || !facts || facts.progress || !await continuesRollover(tx, run, row)) return
  if ('code' in result) {
    if (facts.failure) return
    facts.failure = failure(result.code)
  } else {
    if (!sequence(result.endSeq) || result.endSeq <= (facts.throughSeq ?? -1)) return
    facts.progress = { at: Date.now(), endSeq: result.endSeq, assignmentId: run.id, generation: run.generation }
  }
  await tx.replace('session-rollover', id, row)
}

export async function recordWorkerProgress(tx: AsyncTx, run: Assignment, result: ProgressResult) {
  const current = await tx.get<Assignment>('assignment', run.ticketId)
  if (!current || !matches(current, run) || current.runtimeToken !== run.runtimeToken || current.state !== 'running') return
  const ticket = await tx.get<Work['ticket']>('ticket', run.ticketId)
  if (ticket?.id !== run.ticketId || ticket.instanceId !== tx.instanceId || ticket.state !== 'open'
    || (await workerStopIn(tx, ticket)).blocked) return
  if ('code' in result) {
    const prepared = await readPreparedWorkerHandoff(tx, run)
    if (prepared && !prepared.failure) {
      await tx.replace('session-rollover', preparedKey({ ticketId: run.ticketId, id: prepared.previousAssignmentId }),
        { ...prepared, failure: failure(result.code) })
    }
  }
  await saveProgress(tx, current, result)
}

export function workerHandoffPrompt(rollover: WorkerRollover) {
  const facts = rollover.continuity
  if (!facts) return ''
  const parts = ['Verify saved results before repeating any stage or external delivery. Keep pending questions and human stops in force.']
  if (facts.constraints) parts.push(`Work item constraints: ${JSON.stringify(facts.constraints)}.`)
  const point = facts.checkpoint
  if (point?.usable && point.directionVersion === rollover.directionVersion) {
    parts.push(`Check the retained ${point.stage} checkpoint (revision ${point.revision}, direction ${point.directionVersion}) against its evidence.`)
  } else if (point) parts.push('Recheck the earlier checkpoint against the current direction before continuing.')
  return `\n${parts.join('\n')}`
}
