import type { Attention } from './attention.js'
import { redactObservationText } from './context-observations.js'
import type { EnvironmentHandoffView } from './environment-handoff.js'
import type { Assignment, ReadyReport, RetryDecision } from './execution.js'
import type { Work } from './model.js'
import type { AsyncTx } from './storage.js'
import { changedTarget, checkpointBasis, type WorkCheckpoint } from './work-checkpoints.js'
import type { MainWorkItem } from './work-delegation.js'
import type { WorkInput } from './work-inputs.js'
import { readPreparedWorkerHandoff, workerInputOwnership, workerStopIn, type PreparedWorkerHandoff, type WorkerRollover } from './worker-handoff.js'

type Source = {
  ticket: Work['ticket']
  item: MainWorkItem
  selected: Assignment
  head: Assignment | undefined
  runs: Assignment[]
}
type Transition = { kind: 'retry' | 'migration' | 'takeover' | 'rollover'; from: string; rollover?: WorkerRollover }
type Checkpoint = WorkCheckpoint & { invalidated: boolean }
const clean = (value: string) => redactObservationText(value).trim().slice(0, 2048)
const prefix = (kind: string, ticketId: string) => `${JSON.stringify([kind, ticketId])}:`

async function ticketRows<T extends { instanceId: string; ticketId: string; id: string }>(tx: AsyncTx,
  kind: 'session-rollover' | 'handoff-history' | 'retry-decision' | 'work-input', ticketId: string) {
  const start = prefix(kind, ticketId)
  const rows: T[] = []
  let after = start
  for (let page = 0; page < 10; page++) {
    const result = await tx.scan<T>(kind, { after, limit: 100 })
    for (const { id, value } of result.items) {
      if (!id.startsWith(start)) return { rows, partial: false }
      if (value.instanceId === tx.instanceId && value.ticketId === ticketId
        && (kind === 'handoff-history' ? id.endsWith(`:${value.id}`) : value.id === id)) rows.push(value)
    }
    if (!result.cursor?.startsWith(start)) return { rows, partial: false }
    after = result.cursor
  }
  return { rows, partial: true }
}

async function transitions(tx: AsyncTx, source: Source) {
  const { id } = source.ticket
  const assignments = new Map(source.runs.map(run => [run.id, run]))
  const edges = new Map<string, Transition>()
  const rollovers = await ticketRows<WorkerRollover>(tx, 'session-rollover', id)
  const retries = await ticketRows<RetryDecision>(tx, 'retry-decision', id)
  const moves = await ticketRows<EnvironmentHandoffView>(tx, 'handoff-history', id)
  let partial = rollovers.partial || retries.partial || moves.partial
  const ambiguous = new Set<string>()
  function link(to: string, edge: Transition) {
    if (edge.from === to || edges.has(to) || ambiguous.has(to)) {
      edges.delete(to)
      ambiguous.add(to)
      partial = true
    } else edges.set(to, edge)
  }
  for (const row of rollovers.rows) {
    const to = assignments.get(row.assignmentId)
    const from = assignments.get(row.previousAssignmentId)
    if (!to || !from || row.reason !== 'CONTEXT_WINDOW' || row.id !== prefix('session-rollover', id) + to.sessionId
      || to.sessionId !== row.sessionId || from.sessionId !== row.previousSessionId || from.sessionId === to.sessionId
      || row.continuity && (row.continuity.previousGeneration !== from.generation || row.continuity.generation !== to.generation)) {
      partial = true
      continue
    }
    link(to.id, { kind: 'rollover', from: from.id, rollover: row })
  }
  for (const row of retries.rows) {
    if (row.reason !== 'RETRY_REQUESTED' || row.blockedWork?.length || !row.previousAssignmentId) continue
    const from = assignments.get(row.previousAssignmentId)
    const to = assignments.get(row.assignmentId)
    if (from && to && from.generation === row.previousGeneration && to.sessionId === row.sessionId) {
      link(to.id, { kind: 'retry', from: from.id })
    } else partial = true
  }
  for (const row of moves.rows) {
    if (row.state !== 'completed' || !row.targetAssignmentId) continue
    const from = assignments.get(row.sourceAssignmentId)
    const to = assignments.get(row.targetAssignmentId)
    if (from && to && from.generation === row.sourceGeneration && to.generation === row.targetGeneration) {
      link(to.id, { kind: 'migration', from: from.id })
    } else partial = true
  }
  for (const run of assignments.values()) {
    if (run.recovery?.reason !== 'HOST_REPLACED') continue
    const from = assignments.get(run.recovery.previousAssignmentId)
    if (from && from.sessionId === run.sessionId) link(run.id, { kind: 'takeover', from: from.id })
    else partial = true
  }

  // Follow durable predecessors even when two bindings share a timestamp or the Host clock went backwards.
  const ordered = new Map<string, Assignment>()
  for (const run of source.runs) {
    const chain = new Set<string>()
    let cursor: string | undefined = run.id
    while (cursor && !ordered.has(cursor)) {
      if (chain.has(cursor)) {
        for (const key of chain) edges.delete(key)
        partial = true
        break
      }
      chain.add(cursor)
      cursor = edges.get(cursor)?.from
    }
    for (const key of [...chain].reverse()) ordered.set(key, assignments.get(key)!)
  }
  const groups = new Map<string, { arrangementId: string; arrangementNumber: number; sessionGeneration: number }>()
  let number = 0
  const runs = [...ordered.values()].map(run => {
    const edge = edges.get(run.id)
    const prior = edge?.kind === 'rollover' && groups.get(edge.from)
    const group = prior ? { ...prior, sessionGeneration: prior.sessionGeneration + 1 }
      : { arrangementId: run.id, arrangementNumber: ++number, sessionGeneration: 1 }
    groups.set(run.id, group)
    return { run, ...group, ...(edge ? { change: edge.kind, previousAssignmentId: edge.from } : {}) }
  })
  let origin = edges.get(source.selected.id)
  while (origin?.kind === 'takeover') origin = edges.get(origin.from)
  const incoming = origin?.rollover
  const outgoing = [...edges.values()].find(edge => edge.from === source.selected.id && edge.rollover)?.rollover
  return { runs, partial, incoming, outgoing }
}

type Material = {
  field: 'goal' | 'constraints' | 'mandate' | 'input' | 'latest' | 'recovery' | 'question' | 'decision' | 'checkpoint' | 'completed' | 'report' | 'evidence'
  state: 'included' | 'reference' | 'stale' | 'missing' | 'none' | 'recorded' | 'waiting' | 'answered' | 'queued' | 'sent'
    | 'persisted' | 'handed-back' | 'requeued' | 'exhausted' | 'ready' | 'attention' | 'handback' | 'delivered'
  text?: string
  ref?: string
  directionVersion?: number
  assignmentId?: string
  revision?: number
  stage?: WorkCheckpoint['stage']
}

async function inputMaterial(tx: AsyncTx, input: WorkInput, field: 'input' | 'latest' | 'recovery', inherited: boolean): Promise<Material> {
  const owner = await workerInputOwnership(tx, input)
  const { delivery, directionVersion, id: ref } = input
  if (!owner || input.association) return { field, state: 'missing', directionVersion }
  const base = { field, ref, directionVersion, text: clean(input.text) }
  if (owner.state !== 'owned') return { ...base, state: owner.state }
  if (field === 'input') return { ...base, state: inherited ? 'included' : 'reference' }
  if (delivery?.completedAt !== undefined) return { ...base, state: delivery.outcome ?? 'delivered' }
  if (delivery?.exhaustedAt !== undefined) return { ...base, state: 'exhausted' }
  if (input.state === 'delivered') return { ...base, state: 'delivered' }
  if (delivery?.persistedAt !== undefined) return { ...base, state: 'persisted' }
  return { ...base, state: delivery?.sentAt !== undefined ? 'sent' : 'queued' }
}

async function questionMaterial(tx: AsyncTx, source: Source, rollover: WorkerRollover | undefined): Promise<Material[]> {
  const { ticket, selected } = source
  const head = !ticket.constraint?.attentionId && !rollover?.evidence?.attentionId && source.head?.id === selected.id
    ? await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticket.id])) : undefined
  const id = ticket.constraint?.attentionId ?? rollover?.evidence?.attentionId ?? head?.attentionId
  if (!id) return [{ field: 'question', state: ticket.constraint?.kind === 'waiting-human' ? 'missing' : 'none' }]
  const question = await tx.get<Attention>('attention', id)
  const run = source.runs.find(row => row.id === question?.assignmentId && row.sessionId === question.sessionId)
  if (question?.id !== id || question.instanceId !== tx.instanceId || question.ticketId !== ticket.id || !run) {
    return [{ field: 'question', state: 'missing' }]
  }
  const stale = question.status === 'superseded' || question.directionVersion !== undefined
    && question.directionVersion !== (ticket.directionVersion ?? 1)
  const ref = { ref: id, assignmentId: run.id }
  const rows: Material[] = [{ field: 'question', ...ref, state: stale ? 'stale' : question.status === 'answered' ? 'answered'
    : ticket.constraint?.attentionId === id ? 'waiting' : 'reference',
    ...(selected.id === run.id ? { text: clean(question.question) } : {}) }]
  if (question.status === 'answered') rows.push({ field: 'decision', ...ref, state: stale ? 'stale' : 'reference',
    ...(selected.id === run.id && question.answerText ? { text: clean(question.answerText) } : {}) })
  return rows
}

async function materials(tx: AsyncTx, source: Source, rollover: WorkerRollover | undefined,
  prepared: PreparedWorkerHandoff | undefined, points: Checkpoint[], report: ReadyReport | undefined) {
  const { ticket, selected, item } = source
  const facts = prepared ?? rollover?.continuity
  const direction = ticket.directionVersion ?? 1
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  const matchesGoal = rollover && trigger?.id === rollover.evidence?.triggerId && rollover.goal === trigger?.text
  const mandate = await tx.get<Work['mandate']>('mandate', ticket.mandateId)
  const mandateId = prepared?.mandateId ?? rollover?.mandateId
  const constraint = facts?.workItemId === item.id ? facts.constraints : undefined
  const rows: Material[] = [
    { field: 'goal', state: rollover ? matchesGoal ? 'included' : 'stale' : 'recorded', text: clean(item.goal), ref: item.id },
    { field: 'constraints', state: constraint === undefined ? item.constraints ? 'reference' : 'missing'
      : constraint !== item.constraints ? 'stale' : !constraint ? 'none' : rollover ? 'included' : 'recorded',
      text: clean(constraint ?? item.constraints ?? ''), ref: item.id },
    { field: 'mandate', state: mandate?.instanceId !== tx.instanceId || mandate.id !== ticket.mandateId ? 'missing'
      : mandateId && mandateId !== mandate.id ? 'stale' : 'reference', ref: ticket.mandateId },
  ]
  const inputs = await ticketRows<WorkInput>(tx, 'work-input', ticket.id)
  const owned = inputs.rows.filter(input => input.ownership === 'worker' && !input.association)
  const latest = owned.filter(input => input.directionVersion === direction).sort((a, b) => b.receivedAt - a.receivedAt || b.id.localeCompare(a.id))[0]
  const inputId = prepared?.inputId ?? rollover?.inputId
  const prior = owned.find(input => input.id === inputId)
  if (inputId) {
    const included = rollover?.pendingInputs?.some(row => row.id === prior?.id && row.directionVersion === prior?.directionVersion
      && row.text === prior?.text) === true
    rows.push(prior ? await inputMaterial(tx, prior, 'input', included) : { field: 'input', state: 'missing' })
  }
  rows.push(latest ? await inputMaterial(tx, latest, 'latest', false)
    : { field: 'latest', state: direction > 1 || inputs.partial ? 'missing' : 'none' })
  const recovery = owned.filter(row => row.id !== latest?.id && (row.state === 'pending' || row.delivery?.assignmentId === selected.id
    || row.id === inputId || rollover?.pendingInputs?.some(value => value.id === row.id)))
    .sort((a, b) => b.receivedAt - a.receivedAt)
  for (const row of recovery.slice(0, 20)) rows.push(await inputMaterial(tx, row, 'recovery', false))
  rows.push(...await questionMaterial(tx, source, rollover))

  const belongs = (row: WorkCheckpoint) => row.ticketId === ticket.id && row.instanceId === tx.instanceId
    && row.workItemId === item.id && row.workBriefId === item.workBriefId
    && (!row.assignmentId || source.runs.some(run => row.assignmentId === run.id && row.generation === run.generation))
  const linked = points.filter(belongs)
  const ref = facts?.checkpoint
  // A selected generation may predate the bounded progress page by many revisions.
  if (ref && !linked.some(row => row.id === ref.id)) {
    const retained = await tx.get<WorkCheckpoint>('work-checkpoint', ref.id)
    if (retained?.id === ref.id && belongs(retained)) {
      const basis = await checkpointBasis(tx, ticket.id)
      linked.push({ ...retained, invalidated: !basis || !!retained.invalidatedBy || !!changedTarget(retained, basis) })
    }
  }
  const point = ref ? linked.find(row => row.id === ref.id && row.revision === ref.revision && row.stage === ref.stage)
    : !rollover && linked.find(row => row.assignmentId === selected.id)
  if (point) {
    rows.push({ field: 'checkpoint', state: point.invalidated || point.requiresReplan || ref && !ref.usable ? 'stale' : 'reference',
      ref: point.id, revision: point.revision, stage: point.stage, directionVersion: point.directionVersion,
      ...(point.assignmentId ? { assignmentId: point.assignmentId } : {}),
      ...(point.assignmentId === selected.id ? { text: clean(point.decision) } : {}) })
  } else rows.push({ field: 'checkpoint', state: 'missing' })

  const reportId = rollover?.evidence?.reportId
  const retained = reportId && await tx.get<ReadyReport>('report-history', prefix('report-history', ticket.id) + reportId)
  const priorReport = retained && retained.id === reportId && retained.kind === 'ready' && retained.ticketId === ticket.id
    && retained.createdAt <= rollover!.createdAt && source.runs.some(run => run.id === retained.assignmentId && run.sessionId === retained.sessionId)
    ? retained : undefined
  const committed = !report && await tx.get<ReadyReport>('report', ticket.id)
  const submitted = committed && committed.kind === 'ready' && committed.ticketId === ticket.id
    && committed.assignmentId === selected.id && committed.sessionId === selected.sessionId ? committed : undefined
  const reports = [priorReport, report, submitted].filter((row): row is ReadyReport => !!row)
  const completed = linked.filter(row => row.stage === 'completed' && reports.some(value => value.assignmentId === row.assignmentId
    && value.directionVersion === row.directionVersion && row.evidence.includes(value.id)))
  if (!completed.length) rows.push({ field: 'completed', state: 'missing' })
  for (const row of completed.slice(0, 10)) {
    rows.push({ field: 'completed', state: row.invalidated || row.requiresReplan ? 'stale' : 'recorded',
      ref: row.id, revision: row.revision, directionVersion: row.directionVersion, stage: row.stage,
      ...(row.assignmentId ? { assignmentId: row.assignmentId } : {}) })
  }
  if (!reports.length || reportId && !priorReport) {
    rows.push({ field: 'report', state: 'missing' }, { field: 'evidence', state: 'missing' })
  }
  for (const value of new Map(reports.map(row => [row.id, row])).values()) {
    const selectedReport = value.assignmentId === selected.id
    const state = value.directionVersion !== direction ? 'stale' : value === submitted ? 'ready' : selectedReport ? 'recorded' : 'reference'
    const reference = { ref: value.id, assignmentId: value.assignmentId, directionVersion: value.directionVersion }
    rows.push({ field: 'report', ...reference, state, ...(selectedReport ? { text: clean(value.result) } : {}) },
      { field: 'evidence', ...reference, state: value.evidence || value.artifacts?.length ? state : 'missing',
        ...(selectedReport && value.evidence ? { text: clean(value.evidence) } : {}) })
  }
  return { rows, partial: inputs.partial || completed.length > 10 || recovery.length > 20 }
}

export async function workerHandoffView(tx: AsyncTx, source: Source, current: { status: string; reason?: string | undefined },
  points: Checkpoint[] | undefined, report: ReadyReport | undefined) {
  const { ticket, selected, head } = source
  const stop = await workerStopIn(tx, ticket)
  const { runs, partial, incoming, outgoing } = await transitions(tx, source)
  const prepared = await readPreparedWorkerHandoff(tx, selected)
  const rollover = prepared ? undefined : incoming ?? outgoing
  const facts = prepared ?? rollover?.continuity
  const savedProgress = rollover?.continuity?.progress
  const progress = savedProgress && runs.some(({ run }) => run.id === savedProgress.assignmentId
    && run.generation === savedProgress.generation && run.sessionId === rollover?.sessionId) ? savedProgress : undefined
  const authority = ticket.constraint || stop.blocked || ticket.state !== 'open' ? 'inactive'
    : !head || ['unknown', 'unconfirmed'].includes(current.status) ? 'unknown'
    : head.state === 'running' && current.status === 'running' ? 'active' : 'inactive'
  const details = points && await materials(tx, source, rollover, prepared, points, report)
  const automatic = prepared || rollover ? {
    previousAssignmentId: prepared?.previousAssignmentId ?? rollover?.previousAssignmentId,
    assignmentId: rollover?.assignmentId, directionVersion: prepared?.directionVersion ?? rollover?.directionVersion,
    stage: progress ? 'confirmed' : rollover ? 'switched' : 'created',
    ...(details ? { timing: facts?.timing, throughSeq: facts?.throughSeq, switchedAt: rollover?.createdAt,
      progress, failure: facts?.failure, successorSessionId: prepared?.sessionId ?? rollover?.sessionId } : {}),
  } : undefined
  return { runs, handoff: { authority, currentStatus: current.status, currentReason: current.reason,
    constraint: stop.blocked ? 'stopped' : ticket.constraint?.kind, currentDirection: ticket.directionVersion ?? 1, partial: partial || !!details?.partial,
    ...(automatic ? { automatic } : {}), ...(details ? { materials: details.rows } : {}) } }
}
