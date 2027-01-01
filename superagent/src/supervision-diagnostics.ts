import { createHash } from 'node:crypto'
import { redactObservationText } from './context-observations.js'
import type { Assignment, ReadyReport, StatusReport, StopState } from './execution.js'
import type { JobRecord } from './jobs.js'
import type { MainSessionLink } from './main-conversation.js'
import { CoreError, identifier, type Work } from './model.js'
import { sourceHumanGrant } from './source-ownership.js'
import type { AsyncTx } from './storage.js'
import { listSupervisorProposalsIn, sameSupervisionEvidence, type SupervisorFindingKind, type SupervisorObservationRecord,
  type SupervisorObservationResult, type SupervisorProposal } from './supervisor.js'
import type { WatchdogState } from './watchdog.js'
import type { MainWorkBrief, MainWorkItem } from './work-delegation.js'

const addressFields = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId'] as const
export type SupervisionDiagnosticsTarget = Record<typeof addressFields[number], string>
export interface WorkCondition {
  kind: 'dependency' | 'budget' | 'human' | 'environment' | 'model' | 'remote-job' | 'operation' | 'delivery' | 'validation'
  code: string
  reason: string
  lastEventAt?: number | undefined
  checkedAt?: number | undefined
  retryAt?: number | undefined
  attempts?: number | undefined
  operationId?: string | undefined
  operationRevision?: number | undefined
  jobId?: string | undefined
  consumedAt?: number | undefined
  upstreamWorkItemId?: string | undefined
}
export type SupervisionDiagnosticsControl = SupervisionDiagnosticsTarget & {
  revision: string
  ticketVersion: number
  generation?: string | undefined
  manualStop?: boolean | undefined
  unknown?: boolean | undefined
  paused?: boolean | undefined
  waiting?: boolean | undefined
  permissions: Partial<Record<'stop' | 'resume' | 'retry' | 'reconcile', boolean>>
}
export interface SupervisionDiagnosticsOptions {
  remote: boolean
  canDecide: boolean
  jobs?: readonly JobRecord[]
  conditions?: WorkCondition[]
  watchdogConfigured?: boolean
}
type Block = 'stopped' | 'unknown' | 'waiting' | 'paused' | 'stale' | 'remote' | 'permission' | 'closed' | 'deciding'
type InspectionState = { last?: { at: number; status: string; version: string; error?: string; partial?: boolean
  budget: { used: number; max: number; windowMs: number } } }

const clean = (value: unknown) => typeof value === 'string' ? redactObservationText(value).trim().slice(0, 2048) : ''
const validTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 8.64e15
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url')
const proposalKey = (id: string) => JSON.stringify(['supervisor-proposal', id])

// The caller has already checked local access. A persisted policy can revoke that grant between reads.
export async function supervisionGrantedIn(tx: AsyncTx, sourceInstanceId: string, actorId: string) {
  const grant = await sourceHumanGrant(tx, { sourceInstanceId, actorId, allowedActorIds: [actorId] }, sourceInstanceId)
  return Array.isArray(grant?.allowedRequesterIds) && grant.allowedRequesterIds.includes(actorId)
}

// Resolve the original physical Session even after Main has rolled over. Callers reauthorize the exact work card.
async function otherMainSupervisionTargetIn(tx: AsyncTx, ticketId: string): Promise<SupervisionDiagnosticsTarget | undefined> {
  const link = await tx.get<{ ticketId: string; workBriefId: string; workItemId: string }>('work-ticket', ticketId)
  if (!link?.workItemId || !link.workBriefId || link.ticketId !== ticketId) return
  const { workBriefId, workItemId } = link
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (!brief?.mainSessionId || brief.id !== workBriefId || brief.instanceId !== tx.instanceId) return
  const session = await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  if (!session?.conversationId || session.conversationId === 'main' || session.sessionId !== brief.mainSessionId
    || session.mainId !== brief.mainId) return
  const item = await tx.get<MainWorkItem>('work-item', workItemId)
  if (item?.id !== workItemId || item.workBriefId !== workBriefId) return
  return { instanceId: tx.instanceId, conversationId: session.conversationId, mainId: brief.mainId, workBriefId, workItemId, ticketId }
}

export async function otherMainSupervisionIn(tx: AsyncTx, listed: readonly SupervisorProposal[], ticketId?: string) {
  const known = new Set(listed.map(row => row.id))
  const groups = new Map<string, SupervisorProposal[]>()
  if (ticketId !== undefined) groups.set(ticketId, [])
  for (const proposal of await listSupervisorProposalsIn(tx, ticketId)) {
    if (known.has(proposal.id)) continue
    const group = groups.get(proposal.ticketId) ?? []
    group.push(proposal)
    groups.set(proposal.ticketId, group)
  }
  const result = []
  for (const [id, proposals] of groups) {
    const target = await otherMainSupervisionTargetIn(tx, id)
    if (target) result.push({ target, proposals })
  }
  return result
}

// Count distinct completed jobs. A repeated dispatch or a suppressed proposal says nothing about actual execution.
function repeatedExecution(jobs: readonly JobRecord[], assignment: Assignment | undefined, remote: boolean) {
  const groups = new Map<string, JobRecord[]>()
  const seen = new Set<string>()
  for (const job of jobs) {
    if (!assignment || job.ticketId !== assignment.ticketId || job.assignmentId !== assignment.id
      || job.generation !== assignment.generation || !job.environmentId || !job.command || !job.id || seen.has(job.id)
      || assignment.environment && job.environmentId !== assignment.environment.id
      || job.state !== 'exited' || job.cancelled || !Number.isInteger(job.exitCode) || !validTime(job.finishedAt)) continue
    seen.add(job.id)
    const key = digest([job.environmentId, job.remote?.deviceIncarnation, job.command])
    const group = groups.get(key) ?? []
    group.push(job)
    groups.set(key, group)
  }
  const repeated = [...groups.values()].filter(group => group.length > 1)
  if (!repeated.length) return { kind: seen.size ? 'none' as const : 'unavailable' as const }
  for (const group of repeated) group.sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0) || a.id.localeCompare(b.id))
  const latest = repeated.sort((a, b) => (b[0]?.finishedAt ?? 0) - (a[0]?.finishedAt ?? 0))[0]!
  const failures = latest.filter(job => job.exitCode !== 0).length
  return { kind: failures >= 2 && latest[0]?.exitCode !== 0 ? 'repeated-failure' as const : 'repeated' as const,
    executions: latest.length, failures, at: latest[0]?.finishedAt,
    ...(!remote ? { jobs: latest.slice(0, 10).map(job => ({ id: job.id, at: job.finishedAt, exitCode: job.exitCode })) } : {}) }
}

export async function currentSupervisionProposalIn(tx: AsyncTx, proposal: SupervisorProposal, ticket: Work['ticket'],
  assignment: Assignment | undefined) {
  const snapshot = proposal.evidence?.snapshot
  if (!proposal.id || !proposal.fingerprint || !proposal.version || !validTime(proposal.createdAt)
    || proposal.instanceId !== tx.instanceId || ticket.instanceId !== tx.instanceId || proposal.ticketId !== ticket.id
    || ticket.state !== 'open' || ticket.constraint || !assignment || assignment.ticketId !== ticket.id || assignment.state !== 'running'
    || !snapshot || snapshot.ticketId !== ticket.id || !snapshot.assignmentId || snapshot.assignmentId !== assignment.id
    || !snapshot.generation || snapshot.generation !== assignment.generation || snapshot.directionVersion !== (ticket.directionVersion ?? 1)
    || snapshot.stage !== 'running' || snapshot.waiting !== false || snapshot.paused !== false || snapshot.unknownEffects !== 0 || snapshot.unknownJobs !== 0
    || !proposal.evidence.assessment?.reason || !proposal.recommendation || !proposal.impact?.summary
    || proposal.kind !== 'correct' && proposal.kind !== 'pause') return false
  const [intent, config, record] = await Promise.all([
    tx.get<Work['intent']>('intent', ticket.id),
    tx.get<{ revision: number }>('role-config', 'role-config'),
    tx.get<SupervisorObservationRecord>('supervisor-observation', JSON.stringify(['supervisor-observation', ticket.id])),
  ])
  if (intent?.instanceId !== tx.instanceId || intent.ticketId !== ticket.id || intent.state !== snapshot.stage
    || intent.reason !== snapshot.intentReason || !['worker-running', 'worker-background'].includes(intent.reason)) return false
  if (config && /^supervisor-r[0-9]+$/.test(proposal.version) && proposal.version !== `supervisor-r${config.revision}`) return false
  if (!record) return true
  if (record.instanceId !== tx.instanceId || record.ticketId !== ticket.id
    || record.lastProposalId && record.lastProposalId !== proposal.id) return false
  const last = record.last
  if (!last || last.at < proposal.createdAt) return true
  const observed = last.snapshot
  return last.ticketId === ticket.id && !!observed && sameSupervisionEvidence(snapshot, observed)
    && (!last.proposalId || last.proposalId === proposal.id)
}

async function latestProgress(tx: AsyncTx, assignment: Assignment, version: number, rows: SupervisorObservationResult[]) {
  const { ticketId, id, sessionId } = assignment
  const report = await tx.get<ReadyReport>('report', ticketId)
  const reports = []
  if (report?.ticketId === ticketId && report.assignmentId === id && report.sessionId === sessionId
    && report.directionVersion === version && report.id && validTime(report.createdAt)) {
    reports.push({ at: report.createdAt, reportId: report.id, assignmentId: id, evidence: clean(report.evidence || report.result) })
  }
  // Status reports predate versioned directions. A later correction can retain the same Assignment.
  if (version === 1) {
    const status = await tx.get<StatusReport>('status-report', `${JSON.stringify(['status-report', ticketId])}:current`)
    if (status?.ticketId === ticketId && status.assignmentId === id && validTime(status.createdAt) && status.text) {
      reports.push({ at: status.createdAt, assignmentId: id, evidence: clean(status.text) })
    }
  }
  for (const { snapshot } of rows) {
    const saved = snapshot.lastReport
    const at = saved?.createdAt ?? snapshot.lastReportAt
    const reportId = saved?.id ?? snapshot.lastReportId
    if (reportId && validTime(at) && at >= (assignment.createdAt ?? 0)) {
      reports.push({ at, reportId, assignmentId: id, evidence: clean(saved?.evidence || saved?.result), truncated: !!saved?.truncated })
    }
  }
  return reports.sort((a, b) => b.at - a.at)[0]
}

function matches(observation: SupervisorObservationResult, target: SupervisionDiagnosticsTarget, assignment: Assignment | undefined, version: number) {
  const { snapshot } = observation
  return observation.ticketId === target.ticketId && snapshot.ticketId === target.ticketId
    && snapshot.assignmentId === assignment?.id && snapshot.generation === assignment?.generation && snapshot.directionVersion === version
}

function observationView(observation: SupervisorObservationResult, current: boolean, remote: boolean) {
  const { at, finding, assessment, snapshot, proposalId } = observation
  const report = snapshot.lastReport
  return { at, finding, current, ...(remote ? {} : {
    ...(assessment?.reason ? { reason: clean(assessment.reason) } : {}),
    ...(proposalId ? { proposalId } : {}),
    evidence: { stage: snapshot.stage, intentReason: snapshot.intentReason, assignmentId: snapshot.assignmentId,
      generation: snapshot.generation, directionVersion: snapshot.directionVersion,
      unknownEffects: snapshot.unknownEffects, unknownJobs: snapshot.unknownJobs,
      ...(report || snapshot.lastReportId ? { reportId: report?.id ?? snapshot.lastReportId,
        text: clean(report?.evidence || report?.result), truncated: !!report?.truncated } : {}) },
  }) }
}

function proposalView(proposal: SupervisorProposal, control: SupervisionDiagnosticsControl, current: boolean, block: Block | undefined) {
  const unavailable: Block | undefined = proposal.status === 'deciding' ? 'deciding' : proposal.status !== 'proposed' ? 'closed' : block ?? (!current ? 'stale' : undefined)
  return { id: proposal.id, fingerprint: proposal.fingerprint, version: proposal.version, kind: proposal.kind, status: proposal.status,
    createdAt: proposal.createdAt, current, canDecide: !unavailable, ...(unavailable ? { unavailable } : {}),
    reason: clean(proposal.evidence.assessment?.reason), recommendation: clean(proposal.recommendation), impact: clean(proposal.impact?.summary),
    target: { ...Object.fromEntries(addressFields.map(key => [key, control[key]])),
      directionVersion: proposal.evidence.snapshot.directionVersion, generation: proposal.evidence.snapshot.generation,
      assignmentId: proposal.evidence.snapshot.assignmentId },
    evidence: observationView({ ticketId: proposal.ticketId, at: proposal.createdAt, finding: proposal.evidence.finding,
      snapshot: proposal.evidence.snapshot, assessment: proposal.evidence.assessment }, current, false).evidence,
    ...(proposal.decidedAt !== undefined ? { decidedAt: proposal.decidedAt } : {}),
    ...(proposal.decision ? { decision: proposal.decision } : {}),
    ...(proposal.action ? { action: { kind: proposal.action.kind, status: proposal.action.status,
      ...(proposal.action.error ? { error: clean(proposal.action.error) } : {}) } } : {}),
  }
}

async function proposalsIn(tx: AsyncTx, ticketId: string, observations: readonly SupervisorObservationResult[]) {
  const found = new Map<string, SupervisorProposal>()
  for (const id of new Set(observations.map(row => row.proposalId).filter((id): id is string => !!id))) {
    const proposal = await tx.get<SupervisorProposal>('supervisor-proposal', proposalKey(id))
    if (proposal?.id === id && proposal.ticketId === ticketId && proposal.instanceId === tx.instanceId) found.set(id, proposal)
  }
  let after: string | undefined
  let pages = 0
  do {
    const page = await tx.scan<SupervisorProposal>('supervisor-proposal', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value } of page.items) {
      if (id === proposalKey(value.id) && value.instanceId === tx.instanceId && value.ticketId === ticketId) found.set(value.id, value)
    }
    after = page.cursor
    pages++
  } while (after && pages < 10)
  const rows = [...found.values()].filter(row => row.evidence?.snapshot?.ticketId === ticketId && !!row.id)
    .sort((a, b) => Number(b.status === 'proposed') - Number(a.status === 'proposed') || b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  return { rows: rows.slice(0, 20), truncated: !!after || rows.length > 20 }
}

/** Extend the existing authorized work-control snapshot inside the same read transaction. */
export async function readSupervisionDiagnosticsIn(tx: AsyncTx, control: SupervisionDiagnosticsControl, options: SupervisionDiagnosticsOptions) {
  for (const key of addressFields) identifier(control[key], key)
  if (control.instanceId !== tx.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The diagnostics belong to another Instance.')
  const target = Object.fromEntries(addressFields.map(key => [key, control[key]])) as SupervisionDiagnosticsTarget
  const [ticket, assignment, record, stopHead, intent] = await Promise.all([
    tx.get<Work['ticket']>('ticket', target.ticketId),
    tx.get<Assignment>('assignment', target.ticketId),
    tx.get<SupervisorObservationRecord>('supervisor-observation', JSON.stringify(['supervisor-observation', target.ticketId])),
    tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', target.ticketId])),
    tx.get<Work['intent']>('intent', target.ticketId),
  ])
  const stop = stopHead && await tx.get<StopState>('stop-state', stopHead.stopId)
  const stopped = !!control.manualStop || ticket?.constraint?.kind === 'stopped'
    || !!stopHead && (!stop || stop.id !== stopHead.stopId || stop.ticketId !== target.ticketId || stop.instanceId !== tx.instanceId || stop.resumedAt === undefined)
  const version = ticket?.directionVersion ?? 1
  const stale = ticket?.id !== target.ticketId || ticket.instanceId !== tx.instanceId
    || assignment?.ticketId !== undefined && assignment.ticketId !== target.ticketId
    || version !== control.ticketVersion || assignment?.generation !== control.generation
  const waiting = control.waiting || ticket?.constraint?.kind === 'waiting-human'
  const conditions = (stale ? [] : options.conditions ?? []).map(condition => {
    const { kind, code, lastEventAt, checkedAt, retryAt, attempts, consumedAt } = condition
    const scope = { ticketId: target.ticketId, workItemId: target.workItemId }
    return options.remote ? { kind, code, lastEventAt, checkedAt, retryAt, attempts, consumedAt, scope } : { ...condition, scope }
  })
  const primary = !stopped && !control.paused && !stale ? options.conditions?.[0] : undefined
  const blocked: Block | undefined = stopped ? 'stopped' : control.unknown ? 'unknown' : stale ? 'stale'
    : ticket?.state !== 'open' ? 'closed'
    : waiting ? 'waiting' : control.paused ? 'paused' : primary?.kind === 'dependency' || primary?.kind === 'budget' ? 'waiting'
      : options.remote ? 'remote' : !options.canDecide ? 'permission' : undefined
  const stored = record?.instanceId === tx.instanceId && record.ticketId === target.ticketId ? record : undefined
  const unique = new Map<string, SupervisorObservationResult>()
  for (const row of [stored?.last, ...(stored?.history ?? [])]) {
    if (row && row.ticketId === target.ticketId && row.snapshot?.ticketId === target.ticketId && validTime(row.at)) unique.set(digest([row.at, row.finding, row.snapshot.progressFingerprint]), row)
  }
  const all = [...unique.values()].sort((a, b) => b.at - a.at)
  const history = all.slice(0, 20)
  const sameExecution = history.filter(row => !stale && matches(row, target, assignment, version))
  const current = sameExecution[0]
  const repeated = repeatedExecution(options.jobs ?? [], assignment, options.remote)
  let finding: SupervisorFindingKind | 'repeated-failure' | 'stopped' = current?.finding ?? 'unknown'
  if (stopped) finding = 'stopped'
  else if (control.unknown || stale) finding = 'unknown'
  else if (waiting || control.paused) finding = 'normal-wait'
  else if (intent?.state === 'ready') finding = 'ready'
  else if (ticket?.state === 'ended') finding = 'ended'
  else if (primary && ['budget', 'environment', 'remote-job', 'dependency'].includes(primary.kind)) finding = 'normal-wait'
  else if (repeated.kind === 'repeated-failure' && !current) finding = 'repeated-failure'
  const proposals = options.remote ? { rows: [], truncated: false } : await proposalsIn(tx, target.ticketId, history)
  const proposalRows = []
  for (const proposal of proposals.rows) {
    const bound = !stale && !!ticket && proposal.status === 'proposed'
      && await currentSupervisionProposalIn(tx, proposal, ticket, assignment)
    proposalRows.push(proposalView(proposal, control, bound, blocked))
  }
  const [watchdog, inspection] = options.remote ? [undefined, undefined] : await Promise.all([
    tx.get<WatchdogState>('watchdog-state', JSON.stringify(['watchdog-state', tx.instanceId])),
    tx.get<InspectionState>('supervisor-run', 'product-supervisor'),
  ])
  const faultRows = new Map([watchdog?.last, ...(watchdog?.history ?? [])]
    .filter((row): row is NonNullable<WatchdogState['last']> => !!row && row.instanceId === tx.instanceId && validTime(row.at))
    .map(row => [row.id, row]))
  const faults = watchdog?.instanceId === tx.instanceId ? [...faultRows.values()].sort((a, b) => b.at - a.at).slice(0, 20).map(row => ({
    id: row.id, at: row.at, kind: row.kind, action: row.action, result: row.result, budget: row.budget, scope: 'host' as const,
    ...(row.detail ? { detail: clean(row.detail) } : {}),
  })) : []
  const recoveries = history.flatMap(row => {
    const check = row.reconciliation
    return check ? [{ at: row.at, kind: check.kind,
      status: check.error ? 'failed' as const : check.result ? 'checked' as const : 'unknown' as const,
      current: !stale && matches(row, target, assignment, version),
      ...(!options.remote ? { evidence: observationView(row, matches(row, target, assignment, version), false).evidence } : {}),
      ...(!options.remote && check.error ? { error: clean(check.error) } : {}),
    }] : []
  })
  const run = inspection?.last
  const progress = !options.remote && !stale && assignment ? await latestProgress(tx, assignment, version, sameExecution) : undefined
  const next = stopped ? control.permissions.reconcile ? 'verify' : control.permissions.resume ? 'resume' : 'stop-protected'
    : control.unknown ? control.permissions.reconcile ? 'verify' : 'receipts'
    : stale ? 'refresh' : waiting ? 'answer' : control.paused ? 'pause'
      : primary?.kind === 'remote-job' && control.permissions.reconcile ? 'verify'
      : proposalRows.some(row => row.canDecide) ? 'decision' : control.permissions.retry ? 'retry'
        : primary ? 'observe'
        : proposalRows.some(row => row.unavailable === 'stale') ? 'refresh' : current || progress ? 'observe' : 'refresh'
  return { ...target, controlRevision: control.revision, ticketVersion: control.ticketVersion, generation: control.generation,
    revision: digest([control.revision, history, proposalRows, faults, run, repeated, progress, blocked, conditions]), restricted: options.remote,
    conditions,
    canDecide: options.canDecide && !options.remote && !blocked,
    diagnosis: { finding, current: !!current && !stale, ...(current ? { at: current.at } : {}),
      ...(!options.remote && primary ? { reason: primary.reason }
        : !options.remote && current?.finding === finding && current.assessment?.reason ? { reason: clean(current.assessment.reason) } : {}),
      ...(progress ? { progress } : {}) },
    ...(blocked ? { blocked } : {}), next, manualStop: stopped,
    history: history.map(row => observationView(row, !stale && matches(row, target, assignment, version), options.remote)),
    proposals: proposalRows, recoveries, repeatedExecution: repeated,
    faults: { scope: 'host' as const, configured: options.remote ? undefined : options.watchdogConfigured ?? !!watchdog, history: faults },
    ...(run ? { inspection: { at: run.at, status: run.status, version: run.version, budget: run.budget, partial: !!run.partial,
      ...(run.error ? { error: clean(run.error) } : {}) } } : {}),
    truncated: all.length > history.length || proposals.truncated,
  }
}

export type SupervisionDiagnosticsView = Awaited<ReturnType<typeof readSupervisionDiagnosticsIn>>
