import { createHash } from 'node:crypto'
import type { ClientEvent } from './client-access.js'
import { activeConversations } from './conversation-organization.js'
import { redactObservationText } from './context-observations.js'
import type { Assignment, ReadyReport } from './execution.js'
import type { JobRecord } from './jobs.js'
import { navigationScope } from './main-navigation.js'
import { CoreError, type RecordKind } from './model.js'
import { readResultMeasurements } from './result-review.js'
import type { AsyncTx } from './storage.js'
import type { WorkCheckpoint } from './work-checkpoints.js'
import { boardStates } from './work-board-facts.js'
import type { MainWorkFollowUp, MainWorkItem } from './work-delegation.js'
import { resolveTimelineAddress, timelineDirection, workTimelineAddresses, type WorkTimelineOptions, type WorkTimelineRequest } from './work-timeline.js'

export interface WorkHistoryRequest {
  instanceId: string
  items: WorkTimelineRequest['items']
  at: number
}

type Address = WorkHistoryRequest['items'][number]
type Source = { kind: RecordKind; id: string; at: number; text?: string; directionVersion?: number }
type HistoryEvent = { id: string; workItemId: string; role: 'main' | 'router' | 'worker'; evidenceId: string; evidenceKind: RecordKind;
  directionVersion?: number; generation?: string; assignmentId?: string; historical: true } & (
  { type: 'point'; kind: 'delegation' | 'accepted' | 'rejected' | 'direction' | 'report' | 'validation'; at: number;
    outcome?: 'passed' | 'failed' | 'unknown' | 'cancelled' }
  | { type: 'interval'; kind: 'assignment'; start: number; end: number | null; ongoing: boolean })

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const knownTime = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8.64e15
const clean = (value: unknown, limit = 600) => typeof value === 'string' ? redactObservationText(value).slice(0, limit) : ''
const prefix = (kind: string, owner: string) => `${JSON.stringify([kind, owner])}:`
const missing = () => new CoreError('NOT_FOUND', 'Refresh Work to check the available history.')
type Status = keyof typeof boardStates

// Each source is bounded independently. Missing older records remain explicitly unavailable.
async function history<T>(tx: AsyncTx, kind: RecordKind, start: string, cap = 500) {
  const entries: { id: string; value: T }[] = []
  let after = start
  while (entries.length < cap) {
    const page = await tx.scan<T>(kind, { after, limit: Math.min(100, cap - entries.length) })
    for (const entry of page.items) {
      if (!entry.id.startsWith(start)) return { entries, partial: false }
      entries.push(entry)
    }
    if (!page.cursor || !page.items.length) return { entries, partial: false }
    if (page.cursor <= after) break
    after = page.cursor
  }
  return { entries, partial: true }
}

async function observations(tx: AsyncTx, position: number) {
  const items: ClientEvent[] = []
  const start = Math.max(0, position - 2000)
  let after = String(start).padStart(12, '0')
  let expected = start + 1
  let gap = false
  for (let count = 0; count < 20; count++) {
    const page = await tx.scan<ClientEvent>('client-event', { after, limit: 100 })
    for (const { id, value } of page.items) {
      if (value?.seq > position) break
      if (!Number.isSafeInteger(value?.seq) || value.seq !== expected || id !== String(value.seq).padStart(12, '0') || !knownTime(value.at)) {
        gap = true
        continue
      }
      expected = value.seq + 1
      items.push(value)
    }
    if (!page.cursor || !page.items.length || expected > position) break
    if (page.cursor <= after) { gap = true; break }
    after = page.cursor
  }
  return { items, partial: start > 0 || gap || expected <= position, gap: gap || expected <= position }
}

interface ReportFact {
  id: string
  assignmentId: string
  directionVersion: number
  observedAt: number
  result: string
  evidence: string
  applicable: boolean
  source: Source
}

type ResultStatus = 'applicable' | 'superseded' | 'unverified' | 'missing'
export interface HistoricalFacts {
  at: number
  direction: string
  reason: string
  missing: string[]
  evidence: Source[]
  reports: ReportFact[]
  resultStatus: ResultStatus
  needsRevalidation: boolean
  affected: string[]
  upstream: string[]
  dependenciesOutsideSelection: number
}

const eventSource = (event: ClientEvent): Source => ({ kind: 'client-event', id: String(event.seq).padStart(12, '0'), at: event.at })
const validVersion = (value: number) => Number.isSafeInteger(value) && value > 0
const byTime = (a: { createdAt: number }, b: { createdAt: number }) => a.createdAt - b.createdAt

async function arrangements(tx: AsyncTx, ticketId: string, at: number) {
  const start = prefix('assignment-history', ticketId)
  const saved = await history<Assignment>(tx, 'assignment-history', start)
  const known = new Map<string, Assignment>()
  function keep(value: Assignment) {
    if (value.ticketId === ticketId && value.id && value.generation && value.sessionId
      && knownTime(value.createdAt) && value.createdAt <= at) known.set(value.id, value)
  }
  for (const { id, value } of saved.entries) if (id === start + value.id) keep(value)
  const historicalIds = new Set(known.keys())
  const current = await tx.get<Assignment>('assignment', ticketId)
  if (current) keep(current)
  const ordered = [...known.values()].sort(byTime)
  const latest = ordered.at(-1)
  // The persisted order within a single millisecond cannot be inferred from random Assignment IDs.
  const assignment = latest && ordered.at(-2)?.createdAt !== latest.createdAt ? latest : undefined
  return { ordered, known, assignment, historicalIds, partial: saved.partial }
}

async function checkpointsAt(tx: AsyncTx, item: Address, ticketId: string, at: number, assignments: Map<string, Assignment>) {
  const start = `stage:${hash(ticketId)}:`
  const saved = await history<WorkCheckpoint>(tx, 'work-checkpoint', start)
  const checkpoints = []
  for (const { id, value } of saved.entries) {
    if (id !== value.id || !validVersion(value.revision) || id !== start + String(Number.MAX_SAFE_INTEGER - value.revision).padStart(16, '0')
      || value.instanceId !== tx.instanceId || value.ticketId !== ticketId
      || value.workBriefId && value.workBriefId !== item.workBriefId || value.workItemId && value.workItemId !== item.workItemId
      || !knownTime(value.createdAt) || value.createdAt > at || !validVersion(value.directionVersion)) continue
    const owner = value.assignmentId && assignments.get(value.assignmentId)
    if (value.assignmentId && (!owner || owner.generation !== value.generation || owner.createdAt > value.createdAt)) continue
    checkpoints.push(value)
  }
  checkpoints.sort((a, b) => a.revision - b.revision || byTime(a, b))
  return { checkpoints, partial: saved.partial }
}

async function validationAt(tx: AsyncTx, checkpoint: WorkCheckpoint, at: number) {
  const { ticketId, validationJobId, assignmentId, generation } = checkpoint
  if (!validationJobId || !assignmentId || !generation) return
  const id = prefix('job', ticketId) + validationJobId
  const job = await tx.get<JobRecord>('job', id)
  if (!job || job.id !== validationJobId || job.ticketId !== ticketId || job.assignmentId !== assignmentId
    || job.generation !== generation || !knownTime(job.finishedAt) || job.finishedAt > at || job.finishedAt < job.startedAt) return
  const outcome = job.state === 'exited' && typeof job.exitCode === 'number' ? job.exitCode === 0 ? 'passed' : 'failed'
    : job.state === 'cancelled' ? 'cancelled' : 'unknown'
  return { id, outcome, at: job.finishedAt } as const
}

async function reportsAt(tx: AsyncTx, ticketId: string, visible: ClientEvent[], assignments: Map<string, Assignment>,
  checkpoint: WorkCheckpoint | undefined, assignment: Assignment | undefined, directionVersion: number | undefined) {
  const reports = new Map<string, ReportFact>()
  const current = await tx.get<ReadyReport>('report', ticketId)
  const start = prefix('report-history', ticketId)
  for (const event of visible) {
    if (event.kind !== 'result') continue
    const seen = event.data as Partial<ReadyReport> | null
    if (!seen?.id || reports.has(seen.id)) continue
    const stored = current?.id === seen.id ? current : await tx.get<ReadyReport>('report-history', start + seen.id)
    const owner = stored && assignments.get(stored.assignmentId)
    if (!stored || !owner || stored.id !== seen.id || stored.ticketId !== ticketId || stored.kind !== 'ready'
      || stored.sessionId !== owner.sessionId || !validVersion(stored.directionVersion)
      || stored.result !== seen.result || stored.evidence !== seen.evidence || seen.assignmentId && seen.assignmentId !== stored.assignmentId
      || seen.directionVersion !== undefined && seen.directionVersion !== stored.directionVersion
      || !knownTime(stored.createdAt) || stored.createdAt > event.at || owner.createdAt > stored.createdAt) continue
    const source = { ...eventSource(event), directionVersion: stored.directionVersion, text: clean(stored.result) }
    const applicable = stored.directionVersion === directionVersion && owner.id === assignment?.id
      && (!checkpoint?.assignmentId || checkpoint.assignmentId === owner.id)
    reports.set(seen.id, { id: seen.id, assignmentId: owner.id, directionVersion: stored.directionVersion, observedAt: event.at,
      result: source.text, evidence: clean(stored.evidence), applicable, source })
  }
  return [...reports.values()]
}

function observedStatus(event: ClientEvent, assignment?: Assignment): Status | undefined {
  const data = event.data as { bucket?: string; state?: string; reason?: string } | null
  if (data?.bucket === 'running' && (!assignment || assignment.createdAt > event.at
    || knownTime(assignment.endedAt) && assignment.endedAt <= event.at)) return
  if (data?.bucket === 'stopped' && (data.reason === 'stopping' || data.state === 'stopping')) return 'stopping'
  const buckets: Record<string, Status> = { needsHuman: 'waiting', ready: 'reported', blocked: 'blocked', stopped: 'stopped',
    running: 'running', ended: 'ended', pending: 'pending', failed: 'failed', waiting: 'waiting' }
  return data?.bucket && Object.hasOwn(buckets, data.bucket) ? buckets[data.bucket] : undefined
}

async function freezeWork(tx: AsyncTx, item: Address, at: number, journal: Awaited<ReturnType<typeof observations>>,
  options: WorkTimelineOptions) {
  const { brief, receipt } = await resolveTimelineAddress(tx, item, options)
  const child = item.workBriefId !== item.workItemId ? await tx.get<MainWorkItem>('work-item', item.workItemId) : undefined
  const createdAt = child ? child.createdAt : brief.createdAt
  if (!knownTime(createdAt) || createdAt > at) return
  const goal = clean(child ? child.goal : brief.goal, 300)
  const origin: Source = { kind: child ? 'work-item' : 'work-brief', id: item.workItemId, at: createdAt, text: goal }
  const evidence: Source[] = [origin]
  const events: HistoryEvent[] = []
  function point(role: HistoryEvent['role'], kind: Extract<HistoryEvent, { type: 'point' }>['kind'], source: Source,
    outcome?: 'passed' | 'failed' | 'unknown' | 'cancelled') {
    events.push({ id: hash([item.workItemId, kind, source.id]), workItemId: item.workItemId, role, evidenceId: source.id,
      type: 'point', kind, at: source.at, evidenceKind: source.kind, historical: true,
      ...(source.directionVersion ? { directionVersion: source.directionVersion } : {}),
      ...(outcome ? { outcome } : {}) })
  }
  point('main', 'delegation', origin)
  let status: Status = 'unconfirmed'
  let ticketId: string | undefined
  if (receipt && knownTime(receipt.createdAt) && receipt.createdAt <= at) {
    status = receipt.status
    ticketId = receipt.ticketId
    const source: Source = { kind: 'work-receipt', id: item.workItemId, at: receipt.createdAt, text: clean(receipt.reason) }
    evidence.push(source)
    if (receipt.status === 'accepted' || receipt.status === 'rejected') point('router', receipt.status, source)
  }
  const absent = new Set<string>()
  if (!goal) absent.add('goal')
  let partial = false
  let assignment: Assignment | undefined
  let checkpoint: WorkCheckpoint | undefined
  let directionVersion: number | undefined
  let direction = ''
  let reason = ''
  let reports: ReportFact[] = []
  let validationMissing = false
  if (ticketId) {
    const arranged = await arrangements(tx, ticketId, at)
    assignment = arranged.assignment
    partial = arranged.partial
    for (const value of arranged.ordered) {
      const ended = knownTime(value.endedAt) && value.endedAt >= value.createdAt && value.endedAt <= at
      const current = !arranged.historicalIds.has(value.id)
      const source: Source = { kind: current ? 'assignment' : 'assignment-history', at: value.createdAt,
        id: current ? ticketId : prefix('assignment-history', ticketId) + value.id }
      evidence.push(source)
      events.push({ id: hash([item.workItemId, 'assignment', value.id]), workItemId: item.workItemId, role: 'worker',
        evidenceId: source.id, evidenceKind: source.kind, type: 'interval', kind: 'assignment', start: value.createdAt,
        end: ended ? value.endedAt! : null, ongoing: false,
        generation: value.generation, assignmentId: value.id, historical: true })
    }
    const notes = await history<MainWorkFollowUp>(tx, 'work-follow-up', prefix('work-follow-up', item.workItemId))
    partial ||= notes.partial
    const changes = notes.entries.filter(({ id, value }) => knownTime(value.createdAt) && value.createdAt <= at
      && validVersion(value.directionVersion) && timelineDirection(id, value, item, brief, options))
      .sort((a, b) => a.value.directionVersion - b.value.directionVersion || byTime(a.value, b.value))
    for (const { value } of changes) {
      const source: Source = { kind: 'work-follow-up', id: value.id, at: value.createdAt, text: clean(value.text), directionVersion: value.directionVersion }
      point('main', 'direction', source)
      evidence.push(source)
    }
    const latestNote = changes.at(-1)?.value
    if (options.clientId === undefined) {
      const saved = await checkpointsAt(tx, item, ticketId, at, arranged.known)
      partial ||= saved.partial
      checkpoint = saved.checkpoints.at(-1)
      if (checkpoint && latestNote && latestNote.directionVersion > checkpoint.directionVersion) checkpoint = undefined
      const outcomes = await readResultMeasurements(tx, { instanceId: tx.instanceId, ...item }, saved.checkpoints,
        { remote: false, canReadTicket: options.canReadTicket })
      for (const value of saved.checkpoints) {
        const source: Source = { kind: 'work-checkpoint', id: value.id, at: value.createdAt, directionVersion: value.directionVersion,
          text: [clean(value.plan), clean(value.decision), clean(value.reason)].filter(Boolean).join(' · ') }
        evidence.push(source)
        const outcome = outcomes.get(value.id)
        if (outcome) {
          point('worker', 'validation', source, outcome)
          if (value.directionVersion === checkpoint?.directionVersion && value.assignmentId === checkpoint.assignmentId) {
            validationMissing = outcome !== 'passed'
          }
        }
        if (value.stage === 'direction' && !changes.some(change => change.value.directionVersion === value.directionVersion)) {
          point('router', 'direction', source)
        }
      }
      const revision = saved.checkpoints.findLast(value => value.directionVersion === checkpoint?.directionVersion && value.stage === 'direction')
      reason = clean(revision?.reason ?? checkpoint?.reason)
      if (checkpoint?.validationJobId) {
        const validation = await validationAt(tx, checkpoint, at)
        validationMissing ||= validation?.outcome !== 'passed'
        if (!validation) absent.add('validation')
        else {
          const source: Source = { kind: 'job', id: validation.id, at: validation.at, directionVersion: checkpoint.directionVersion }
          evidence.push(source)
          point('worker', 'validation', source, validation.outcome)
        }
      }
    }
    directionVersion = checkpoint?.directionVersion ?? latestNote?.directionVersion
    if (latestNote && directionVersion === latestNote.directionVersion) {
      direction = clean(latestNote.text)
      reason = clean(latestNote.reason) || reason
    }
    direction ||= clean(checkpoint?.plan)
    const visible = journal.items.filter(event => event.ticketId === ticketId && event.at <= at && event.at >= createdAt
      && (!(event.data as { ticketId?: string } | null)?.ticketId || (event.data as { ticketId: string }).ticketId === ticketId))
    const latest = visible.findLast(event => event.kind === 'state')
    const observed = latest && !journal.gap ? observedStatus(latest, assignment) : undefined
    if (observed && latest && latest.at >= Math.max(assignment?.createdAt ?? 0, latestNote?.createdAt ?? 0)) {
      status = observed
      evidence.push(eventSource(latest))
    } else absent.add('status')
    if (checkpoint?.stage === 'failure' && (!latest || checkpoint.createdAt >= latest.at)) {
      status = 'failed'
      absent.delete('status')
    }
    reports = await reportsAt(tx, ticketId, visible, arranged.known, checkpoint, assignment, directionVersion)
    for (const report of reports) {
      evidence.push(report.source)
      point('worker', 'report', report.source)
    }
  }
  if (!assignment) absent.add('assignment')
  if (!direction || !directionVersion) absent.add('direction')
  if (directionVersion && directionVersion > 1 && !reason) absent.add('reason')
  if (!Array.isArray(checkpoint?.dependencies)) absent.add('dependencies')
  if (status !== 'running' && !reports.length) absent.add('execution')
  const matching = reports.findLast(value => value.applicable)
  const report = matching ?? reports.at(-1)
  if (!report) absent.add('result')
  const uncertain = journal.gap || partial || validationMissing || !checkpoint?.targetVersion || checkpoint.requiresReplan
    || !Array.isArray(checkpoint.dependencies)
    || ['failed', 'stopped', 'rejected', 'blocked'].includes(status)
  const superseded = report && (directionVersion && report.directionVersion !== directionVersion
    || assignment && assignment.id !== report.assignmentId)
  let resultStatus: ResultStatus = 'missing'
  if (superseded) resultStatus = 'superseded'
  else if (report) resultStatus = matching && !uncertain ? 'applicable' : 'unverified'
  for (const value of reports) value.applicable = value === matching && resultStatus === 'applicable'
  if (status === 'reported' && resultStatus !== 'applicable') status = 'unconfirmed'
  if (status === 'unconfirmed') absent.add('status')
  evidence.sort((a, b) => a.at - b.at)
  partial ||= evidence.length > 100 || reports.length > 20
  const visibleReports = reports.slice(-20)
  if (matching && !visibleReports.includes(matching)) visibleReports[0] = matching
  const visibleEvidence = evidence.slice(-100)
  if (!visibleEvidence.includes(origin)) visibleEvidence.unshift(origin)
  const facts: HistoricalFacts = { at, direction, reason, missing: [...absent], evidence: visibleEvidence, reports: visibleReports,
    resultStatus, needsRevalidation: Boolean(checkpoint?.requiresReplan || validationMissing || report && resultStatus !== 'applicable'),
    affected: [], upstream: [], dependenciesOutsideSelection: 0 }
  const row = { id: item.workItemId, workBriefId: item.workBriefId, conversationId: item.conversationId, mainId: item.mainId,
    ticketId, goal, createdAt, state: boardStates[status], status, directionVersion, generation: assignment?.generation,
    reportId: resultStatus === 'applicable' ? report?.id : undefined, history: facts }
  return { row, events, checkpoint, assignment, partial }
}

/** Return one authorized, read-only projection. Keep this response together when switching views. */
export async function readWorkHistory(request: WorkHistoryRequest, options: WorkTimelineOptions) {
  if (!request || Object.keys(request).some(key => !['instanceId', 'items', 'at'].includes(key))
    || !knownTime(request.at) || request.at > Date.now()) throw new CoreError('INVALID_INPUT', 'Choose a recorded historical time.')
  const items = workTimelineAddresses({ instanceId: request.instanceId, items: request.items })
  return options.storage.transaction(request.instanceId, async tx => {
    const scope = await navigationScope(tx, options.actorId, options.clientId)
    const indexes = []
    for (const conversationId of new Set(items.map(item => item.conversationId))) {
      const { binding, index } = await options.conversationIn(tx, conversationId)
      if (binding.instanceId !== tx.instanceId || binding.conversationId !== conversationId || index.conversationId !== conversationId
        || binding.mainId !== index.mainId || items.some(item => item.conversationId === conversationId && item.mainId !== binding.mainId)) throw missing()
      indexes.push(index)
    }
    if ((await activeConversations(tx, scope, indexes)).length !== indexes.length) throw missing()
    const position = (await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0
    const journal = await observations(tx, position)
    const frozen = []
    for (const item of items) {
      const result = await freezeWork(tx, item, request.at, journal, options)
      if (result) frozen.push(result)
    }
    const byTicket = new Map(frozen.filter(value => value.row.ticketId).map(value => [value.row.ticketId!, value]))
    const links = frozen.map(({ row, checkpoint }) => {
      const dependencies = []
      for (const requirement of Array.isArray(checkpoint?.dependencies) ? checkpoint.dependencies : []) {
        const upstream = byTicket.get(requirement.ticketId)
        if (!upstream || upstream.row.id === row.id) {
          row.history.dependenciesOutsideSelection = 1
          row.history.needsRevalidation = true
          continue
        }
        const source = upstream.row
        if (row.history.upstream.includes(source.id)) continue
        let status = 'pending'
        if (['failed', 'stopped', 'rejected'].includes(source.status)) status = 'failed'
        else if (requirement.directionVersion && source.directionVersion && requirement.directionVersion !== source.directionVersion) status = 'changed'
        else if (!requirement.directionVersion || !requirement.targetVersion || !upstream.checkpoint?.targetVersion) status = 'unverified'
        else if (requirement.targetVersion !== upstream.checkpoint.targetVersion
          || requirement.reportId && source.reportId && requirement.reportId !== source.reportId) status = 'changed'
        else if (source.history.resultStatus === 'applicable' && upstream.checkpoint.stage === 'completed' && !upstream.checkpoint.requiresReplan) status = 'satisfied'
        else if (source.history.needsRevalidation) status = 'unverified'
        dependencies.push({ workItemId: source.id, ticketId: requirement.ticketId, requiredVersion: requirement.directionVersion,
          currentVersion: source.directionVersion, status, ...(requirement.reportId ? { requiredReportId: requirement.reportId } : {}) })
        row.history.upstream.push(source.id)
        if (['changed', 'failed', 'unverified'].includes(status)) {
          row.history.needsRevalidation = true
        }
      }
      return dependencies
    })
    // Propagate only through proven links, independently of page order. Each row can become invalid once.
    let changed = true
    while (changed) {
      changed = false
      for (const [index, { row }] of frozen.entries()) {
        for (const link of links[index]!) {
          const source = byTicket.get(link.ticketId)!.row
          if (source.history.needsRevalidation && ['satisfied', 'pending'].includes(link.status)) link.status = 'unverified'
          if (link.status === 'satisfied' || link.status === 'pending' && !row.reportId) continue
          if (!source.history.affected.includes(row.id)) source.history.affected.push(row.id)
          if (!row.history.needsRevalidation) {
            row.history.needsRevalidation = true
            changed = true
          }
        }
      }
    }
    const branches = frozen.map(({ row, assignment }, index) => {
      const dependencies = links[index]!
      if (row.history.needsRevalidation && row.reportId) {
        row.reportId = undefined
        row.history.resultStatus = 'unverified'
        for (const report of row.history.reports) report.applicable = false
        if (row.status === 'reported') {
          row.status = 'unconfirmed'
          row.state = boardStates.unconfirmed
          if (!row.history.missing.includes('status')) row.history.missing.push('status')
        }
      }
      return { workItemId: row.id, workBriefId: row.workBriefId, mainId: row.mainId, conversationId: row.conversationId,
        ticketId: row.ticketId, directionVersion: row.directionVersion, generation: row.generation, status: row.status, reportId: row.reportId,
        dependencies, ...(assignment ? { worker: { id: assignment.id, generation: assignment.generation } } : {}),
        ...(row.reportId ? { result: { reportId: row.reportId } } : {}) }
    })
    const rows = frozen.map(value => value.row)
    const events = frozen.flatMap(value => value.events).sort((a, b) => (a.type === 'point' ? a.at : a.start)
      - (b.type === 'point' ? b.at : b.start) || a.id.localeCompare(b.id))
    const partial = journal.partial || frozen.some(value => value.partial) || events.length > 2000
    const version = hash([scope, options.sourceInstanceId, request.at, items, rows, branches, events])
    if (scope !== await navigationScope(tx, options.actorId, options.clientId)) throw missing()
    return { instanceId: tx.instanceId, at: request.at, version, position, readOnly: true as const, selection: items, partial,
      items: rows, total: rows.length, start: 0, graph: { instanceId: tx.instanceId, version, dependenciesAvailable: options.clientId === undefined, branches },
      timeline: { items: events.slice(0, 2000), total: Math.min(events.length, 2000), start: 0, partial, work: rows.map(row => ({
        id: row.id, state: row.state, status: row.status, directionVersion: row.directionVersion, generation: row.generation, reportId: row.reportId })),
      position, observedAt: request.at, version, readOnly: true as const } }
  })
}
