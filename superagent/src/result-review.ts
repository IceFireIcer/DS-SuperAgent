import { createHash } from 'node:crypto'
import { canonicalJson } from './commands.js'
import { redactObservationText } from './context-observations.js'
import type { Deliveries, DeliveryView } from './deliveries.js'
import { environmentFingerprint, fileAssetId, matchesEnvironment } from './environment-assets.js'
import type { Artifact, Assignment, ReadyReport, StopState } from './execution.js'
import type { JobRecord } from './jobs.js'
import type { MainSessionLink } from './main-conversation.js'
import { CoreError, identifier, type Work } from './model.js'
import { operationBlockedIn } from './operation-receipts.js'
import { memoryMainIn } from './project-index.js'
import type { AsyncTx } from './storage.js'
import { boardTicket } from './work-board-facts.js'
import { checkpointBasis, readWorkCheckpoints, recordWorkCheckpoint, workCheckpointKind, type WorkCheckpoint } from './work-checkpoints.js'
import type { MainWorkBrief, MainWorkItem, MainWorkSplit } from './work-delegation.js'
import { mcpBlockIn } from './worker-mcp-calls.js'

export interface ResultReviewAddress {
  instanceId: string
  conversationId: string
  mainId: string
  workBriefId: string
  workItemId: string
  intake?: string
  ticketId?: string | undefined
  directionVersion?: number | undefined
  reportId?: string | undefined
  resultVersion?: string | undefined
  generation?: string | undefined
  assignment?: Pick<Assignment, 'id' | 'generation' | 'sessionId'> | undefined
}

export interface ResultReviewVersion {
  instanceId: string
  workBriefId: string
  workItemId: string
  ticketId: string
  directionVersion: number
  reportId: string
  resultVersion: string
}

export interface ResultConfirmation extends ResultReviewVersion {
  userId: string
  confirmedAt: number
}

export interface ConfirmResultRequest extends ResultReviewVersion {
  conversationId: string
  mainId: string
  commandId: string
}

export interface ResultReviewAccess {
  remote: boolean
  canReadTicket(trigger: Work['trigger']): boolean
  deliveries: Pick<Deliveries, 'list'>
  canReadDelivery?(delivery: DeliveryView, tx: AsyncTx): boolean | Promise<boolean>
  personal?: {
    userId: string
    read(tx: AsyncTx, version: ResultReviewVersion): Promise<ResultConfirmation | undefined>
  }
}

const unavailable = () => new CoreError('NOT_FOUND', 'This result is unavailable in the selected conversation.')
const changed = () => new CoreError('WORK_VERSION_CHANGED', 'Work changed. Refresh to check the latest direction.')
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const clean = (value: string) => redactObservationText(value).trim()
const historyKey = (kind: string, ticketId: string) => `${JSON.stringify([kind, ticketId])}:`

// References can be renewed without changing the bytes. A text-only report still has a version.
export function resultReviewVersion(report: Pick<ReadyReport, 'result' | 'artifacts' | 'view'>) {
  const files = (report.artifacts ?? []).map(({ path, bytes, sha256 }) => [path, bytes ?? null, sha256 ?? null])
  return digest(['result-v1', report.result, report.view ?? null, files])
}

export function resultCriteria(workItemId: string, acceptanceCriteria: string) {
  const text = acceptanceCriteria.trim()
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const entries = lines.map(line => /^(?:[-+*•]\s+|(\d+)(?:[.)]\s+|、\s*))(?:\[[ xX]\]\s+)?(.+)$/u.exec(line))
  // Prose and mixed lists have no reliable denominator. Checkbox marks are never verification facts.
  const counted = entries.length > 0 && entries.every((entry, index) => entry && !/^\[[ xX]\]$/u.test(entry[2]!) &&
    (entries[0]?.[1] ? Number(entry[1]) === index + 1 : !entry[1]))
  const labels = counted ? entries.map(entry => entry![2]!) : text ? [text] : []
  return { counted, items: labels.map((label, index) => ({ id: digest([workItemId, index, label]), text: clean(label) })) }
}

// The Host adds this reference to a validation checkpoint only when that job was assigned this exact check.
export function resultCheckEvidence(version: Pick<ResultReviewVersion, 'reportId' | 'resultVersion'>, criterionId: string) {
  return [version.reportId, `result-check:${criterionId}:${version.resultVersion}:${digest(version.reportId)}`]
}

async function blocked(tx: AsyncTx, ticketId: string) {
  try { return await operationBlockedIn(tx, ticketId) || Boolean(await mcpBlockIn(tx, ticketId)) }
  catch (error) {
    if (error instanceof CoreError && error.code === 'MCP_OUTCOME_UNKNOWN') return true
    throw error
  }
}

async function resolve(tx: AsyncTx, address: ResultReviewAddress, access: Pick<ResultReviewAccess, 'canReadTicket'>) {
  const { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId } = address
  if (!ticketId || address.intake && address.intake !== 'accepted') return
  const owner = await memoryMainIn(tx, conversationId)
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (instanceId !== tx.instanceId || owner.mainId !== mainId || brief?.id !== workBriefId || brief.mainId !== mainId
    || brief.instanceId !== instanceId || brief.workspace && brief.workspace.instanceId !== instanceId) throw unavailable()
  const origin = brief.mainSessionId && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  if (origin && (origin.sessionId !== brief.mainSessionId || origin.conversationId !== conversationId || origin.mainId !== mainId)) {
    throw unavailable()
  }
  const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
  const item = split && await tx.get<MainWorkItem>('work-item', workItemId)
  if (split ? split.workBriefId !== workBriefId || !split.itemIds.includes(workItemId) || item?.id !== workItemId
    || item.workBriefId !== workBriefId || item.sourceEventId !== split.sourceEventId
    || brief.sourceEventId && brief.sourceEventId !== item.sourceEventId : workItemId !== workBriefId) throw unavailable()
  const work = await boardTicket(tx, workBriefId, workItemId, access.canReadTicket)
  if (!work?.trigger || work.ticket?.id !== ticketId) throw unavailable()
  if (work.receipt?.status !== 'accepted') return
  const { ticket, trigger } = work
  if (brief.sourceEventId && trigger.eventId && trigger.eventId !== brief.sourceEventId) throw unavailable()
  if (brief.authorization && (brief.authorization.kind !== 'authorized-main-actor'
    || brief.authorization.actorId !== trigger.source.actorId || brief.authorization.sourceInstanceId !== trigger.source.sourceInstanceId)) {
    throw unavailable()
  }
  const directionVersion = ticket.directionVersion ?? 1
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  if (assignment && (assignment.ticketId !== ticketId || !assignment.id || !assignment.generation || !assignment.sessionId)) throw unavailable()
  if (address.directionVersion !== undefined && address.directionVersion !== directionVersion
    || address.generation !== undefined && address.generation !== assignment?.generation
    || address.assignment && (assignment?.id !== address.assignment.id || assignment.generation !== address.assignment.generation
      || assignment.sessionId !== address.assignment.sessionId)) throw changed()
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  const stopHead = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
  const stop = stopHead && await tx.get<StopState>('stop-state', stopHead.stopId)
  const submitted = await tx.get<ReadyReport>('report', ticketId)
  const report = submitted?.kind === 'ready' && typeof submitted.result === 'string' && submitted.ticketId === ticketId && submitted.id && assignment
    && submitted.assignmentId === assignment.id && submitted.sessionId === assignment.sessionId && assignment.state !== 'stopping'
    && submitted.directionVersion === directionVersion && !ticket.constraint && (!stopHead || stop?.resumedAt !== undefined
      && stop.id === stopHead.stopId && stop.ticketId === ticketId && stop.instanceId === instanceId)
    && intent?.ticketId === ticketId && intent.instanceId === instanceId && intent.state === 'ready' && intent.reason === 'ready-report'
    && !await blocked(tx, ticketId)
    ? submitted : undefined
  if (address.reportId !== undefined && address.reportId !== report?.id) throw changed()
  const identity = { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId, directionVersion }
  const version = report && { instanceId, workBriefId, workItemId, ticketId, directionVersion, reportId: report.id,
    resultVersion: resultReviewVersion(report) }
  if (address.resultVersion !== undefined && address.resultVersion !== version?.resultVersion) throw changed()
  return { identity, trigger, assignment, submitted, report, version, goal: clean((item ?? brief).goal ?? ''),
    criteria: resultCriteria(workItemId, (item ?? brief).acceptanceCriteria ?? '') }
}

type Resolved = NonNullable<Awaited<ReturnType<typeof resolve>>>

function reviewKey(userId: string, version: ResultReviewVersion) {
  const { instanceId, workBriefId, workItemId, ticketId, directionVersion, reportId, resultVersion } = version
  return digest(['work-review-v1', instanceId, userId, workBriefId, workItemId, ticketId, directionVersion, reportId, resultVersion])
}

export function personalReviews(sourceInstanceId: string, actorId: string) {
  const userId = digest([sourceInstanceId, actorId])
  return { userId, read: (tx: AsyncTx, version: ResultReviewVersion) =>
    tx.get<ResultConfirmation>('work-review', reviewKey(userId, version)) }
}

// All readers of this exact version receive the same write identity for the same account.
export async function confirmResultIn(tx: AsyncTx, request: ConfirmResultRequest,
  access: Pick<ResultReviewAccess, 'canReadTicket' | 'remote'> & { personal: NonNullable<ResultReviewAccess['personal']> }) {
  if (access.remote) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Open the report on the Host to confirm this result.')
  for (const key of ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId', 'reportId', 'resultVersion', 'commandId'] as const) {
    identifier(request[key], key)
  }
  if (!Number.isSafeInteger(request.directionVersion) || request.directionVersion < 1) throw changed()
  const target = await resolve(tx, request, access)
  if (!target?.version || !target.report) throw changed()
  const { userId } = access.personal
  const key = reviewKey(userId, target.version)
  if (request.commandId !== key) throw changed()
  const saved = await confirmation(tx, target.version, access.personal)
  if (saved.status === 'confirmed') return saved
  const confirmedAt = Date.now()
  await tx.insert<ResultConfirmation>('work-review', key, { ...target.version, userId, confirmedAt })
  return { status: 'confirmed' as const, confirmedAt }
}

type Checkpoint = WorkCheckpoint & { invalidated: boolean }
type Verification = 'passed' | 'failed' | 'unverified' | 'expired'
export interface ResultCheck {
  jobId?: string
  reportId?: string
  resultVersion?: string
  current?: boolean
  method?: string
  assignmentId: string
  generation: string
  directionVersion: number
  targetVersion: string
  checkpointId: string
  decision?: string
  reason?: string
  decisionId?: string
  mandateId?: string
  measurement?: Measurement
  at?: number
  state?: JobRecord['state']
  status: Verification
  exitCode?: number
}
export interface ResultCheckLink extends ResultCheck {
  criterionId: string
  reportId: string
  resultVersion: string
  current: boolean
}

async function runFor(tx: AsyncTx, target: Resolved, assignmentId: string) {
  const { assignment, identity: { ticketId } } = target
  if (assignment?.id === assignmentId) return assignment
  const run = await tx.get<Assignment>('assignment-history', historyKey('assignment-history', ticketId) + assignmentId)
  if (run?.id === assignmentId && run.ticketId === ticketId && run.generation && run.sessionId) return run
}

async function readJob(tx: AsyncTx, run: Assignment, jobId: string) {
  const { ticketId } = run
  const job = await tx.get<JobRecord>('job', historyKey('job', ticketId) + jobId)
  if (!job || job.id !== jobId || job.ticketId !== ticketId || job.assignmentId !== run.id
    || job.generation !== run.generation || !run.environment || job.environmentId !== run.environment.id
    || job.environmentKind && job.environmentKind !== run.environment.kind
    || await tx.get('preview', historyKey('preview', ticketId) + jobId)) return
  return job
}

export interface ResultCheckInput extends ResultReviewVersion {
  conversationId: string
  mainId: string
  assignmentId: string
  generation: string
  criterionId: string
  jobId: string
  decision: string
  reason?: string
}

export interface OfficeResultCheck {
  before: Artifact
  current: Artifact
  check: Record<string, unknown>
}

interface ReportCheckInput {
  report: ReadyReport
  checkpoint: WorkCheckpoint
  officeChecks: readonly OfficeResultCheck[]
}

interface Measurement {
  kind: 'sha256' | 'bytes' | 'office'
  path: string
  sha256: string
  expected: string | number
  observed: string | number
}

interface ResultProof {
  reportId: string
  resultVersion: string
  decisionId: string
  measurements: (Measurement & { criterionId?: string })[]
  binding: string
}

// Match the entire declared assertion. Neither a file mentioned in prose nor a Worker checkbox is a test.
function fileAssertion(text: string) {
  const hash = /^SHA-?256\s*\(([^()]+)\)\s*=\s*([a-f0-9]{64})$/iu.exec(text)
  if (hash) return { kind: 'sha256' as const, path: hash[1]!, expected: hash[2]!.toLowerCase() }
  const checksum = /^([a-f0-9]{64}) [ *](\S.*)$/iu.exec(text)
  if (checksum) return { kind: 'sha256' as const, path: checksum[2]!, expected: checksum[1]!.toLowerCase() }
  const size = /^bytes\s*\(([^()]+)\)\s*=\s*(\d+)$/iu.exec(text)
  if (size && Number.isSafeInteger(Number(size[2]))) return { kind: 'bytes' as const, path: size[1]!, expected: Number(size[2]) }
  const office = /^Office check\s*\(([^()]+\.docx)\)$/iu.exec(text)
  if (office) return { kind: 'office' as const, path: office[1]!, expected: 0 }
}

export function measuredFile(file: Artifact, run: Assignment) {
  const { reference, path, bytes, sha256 } = file
  const world = run.environment
  if (!world || reference?.kind !== 'artifact' || reference.environmentId !== world.id || reference.environmentKind !== world.kind
    || !reference.environmentFingerprint || typeof path !== 'string' || !path || path !== clean(path)) return false
  if (world.kind === 'remote') {
    if (!world.deviceId || !world.deviceIncarnation || !matchesEnvironment(reference, { id: world.id, kind: world.kind,
      deviceId: world.deviceId, deviceIncarnation: world.deviceIncarnation,
      fingerprint: environmentFingerprint('remote', { deviceId: world.deviceId, deviceIncarnation: world.deviceIncarnation }) })) return false
  } else if (reference.deviceId || reference.deviceIncarnation || world.fingerprint
    && reference.environmentFingerprint !== environmentFingerprint('local', { local: world.fingerprint })) return false
  return reference.id === fileAssetId(sha256) && reference.path === path && reference.bytes === bytes && reference.sha256 === sha256
    && Number.isSafeInteger(bytes) && bytes >= 0 && /^[a-f0-9]{64}$/u.test(sha256)
}

function officeFindings(file: Artifact, run: Assignment, checks: readonly OfficeResultCheck[]) {
  if (!file.path.toLowerCase().endsWith('.docx') || run.environment?.kind !== 'local') return
  const matches = checks.filter(row => row.current.path === file.path)
  if (matches.length !== 1) return
  const { before, current, check } = matches[0]!
  if (![before, current].every(sample => measuredFile(sample, run) && sample.path === file.path
    && sample.sha256 === file.sha256 && sample.bytes === file.bytes
    && sample.reference?.environmentFingerprint === file.reference?.environmentFingerprint)) return
  if (check.operation !== 'check' || check.input !== file.path || check.cancelled !== false || check.truncated !== false
    || check.exitCode !== 0 || typeof check.stdout !== 'string') return
  try {
    const result = JSON.parse(check.stdout)
    if (result?.ok === true && Array.isArray(result.data?.findings)) return result.data.findings.length as number
  } catch { /* An incomplete CLI response cannot attest to the package contents. */ }
}

function proofKey(checkpoint: WorkCheckpoint) {
  return `result-proof:${digest([checkpoint.ticketId, checkpoint.id])}`
}

async function checkpointEvent(tx: AsyncTx, checkpoint: WorkCheckpoint, eventId: string) {
  const event = await tx.get<{ id: string; fingerprint: string }>(workCheckpointKind, `event:${digest([checkpoint.ticketId, eventId])}`)
  if (event?.id === checkpoint.id) return event
}

function reportEventFingerprint(report: ReadyReport) {
  return digest({ ticketId: report.ticketId, stage: 'completed', eventId: report.id,
    assignmentId: report.assignmentId, decision: report.result, evidence: [report.evidence] })
}

function proofBinding(checkpoint: WorkCheckpoint, sessionId: string, proof: Omit<ResultProof, 'binding'>) {
  return digest([checkpoint.instanceId, checkpoint.ticketId, checkpoint.id, checkpoint.createdAt, checkpoint.workBriefId,
    checkpoint.workItemId ?? checkpoint.workBriefId, checkpoint.assignmentId, checkpoint.generation, sessionId,
    checkpoint.directionVersion, checkpoint.targetVersion, checkpoint.environmentVersion, checkpoint.mandateId,
    proof.decisionId, proof.reportId, proof.resultVersion, proof.measurements])
}

function measureFiles(report: ReadyReport, run: Assignment, criteria: Resolved['criteria'], officeChecks: readonly OfficeResultCheck[]) {
  const assertions = criteria.items.map(row => ({ criterionId: row.id, assertion: fileAssertion(row.text) }))
  const measurements: ResultProof['measurements'] = []
  for (const file of report.artifacts) {
    if (!measuredFile(file, run) || report.artifacts.filter(row => row.path === file.path).length !== 1) continue
    const findings = officeFindings(file, run, officeChecks)
    let linkedOffice = false
    for (const { criterionId, assertion } of assertions) {
      if (!assertion || assertion.path !== file.path) continue
      const observed = assertion.kind === 'office' ? findings : file[assertion.kind]
      if (observed === undefined) continue
      measurements.push({ ...assertion, criterionId, sha256: file.sha256, observed })
      if (assertion.kind === 'office') linkedOffice = true
    }
    if (findings !== undefined && !linkedOffice) {
      measurements.push({ kind: 'office', path: file.path, sha256: file.sha256, expected: 0, observed: findings })
    }
  }
  return measurements
}

// report_ready commits the evidence before the turn changes its intent to ready. Only the reader can promote it.
async function recordMeasurements(tx: AsyncTx, { report, checkpoint, officeChecks }: ReportCheckInput) {
  const { workBriefId, workItemId = workBriefId, ticketId, assignmentId, generation } = checkpoint
  if (!workBriefId || !workItemId || !assignmentId || !generation || !checkpoint.environmentVersion || !report.artifacts.length
    || checkpoint.instanceId !== tx.instanceId || checkpoint.stage !== 'completed' || checkpoint.validationJobId
    || report.kind !== 'ready' || report.ticketId !== ticketId || report.assignmentId !== assignmentId
    || report.directionVersion !== checkpoint.directionVersion || !checkpoint.evidence.includes(report.id)) return
  const owner = checkpoint.workItemId ? await tx.get<MainWorkItem>('work-item', workItemId)
    : await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (owner?.id !== workItemId) return
  const run = await tx.get<Assignment>('assignment', ticketId)
  if (run?.id !== assignmentId || run.ticketId !== ticketId || run.generation !== generation || run.sessionId !== report.sessionId
    || !run.environment || digest(run.environment) !== checkpoint.environmentVersion || run.state === 'stopping') return
  const criteria = resultCriteria(workItemId, owner.acceptanceCriteria ?? '')
  const measurements = measureFiles(report, run, criteria, officeChecks)
  if (!measurements.length) return
  const mandate = await tx.get<Work['mandate']>('mandate', checkpoint.mandateId)
  const stored = await tx.get<ReadyReport>('report', ticketId)
  const saved = await tx.get<WorkCheckpoint>(workCheckpointKind, checkpoint.id)
  const event = await checkpointEvent(tx, checkpoint, report.id)
  if (mandate?.instanceId !== tx.instanceId || mandate.id !== checkpoint.mandateId || !mandate.decisionId
    || event?.fingerprint !== reportEventFingerprint(report)
    || !saved || digest(saved) !== digest(checkpoint) || !stored || stored.id !== report.id || stored.ticketId !== ticketId
    || stored.assignmentId !== assignmentId || stored.sessionId !== run.sessionId || stored.directionVersion !== checkpoint.directionVersion
    || resultReviewVersion(stored) !== resultReviewVersion(report)) throw changed()
  const facts = { reportId: report.id, resultVersion: resultReviewVersion(report), decisionId: mandate.decisionId, measurements }
  const binding = proofBinding(checkpoint, run.sessionId, facts)
  const key = proofKey(checkpoint)
  const previous = await tx.get<ResultProof>(workCheckpointKind, key)
  if (previous && previous.binding !== binding) throw changed()
  if (!previous) await tx.insert(workCheckpointKind, key, { ...facts, binding })
}

type CheckAccess = Pick<ResultReviewAccess, 'canReadTicket' | 'remote'>
export function recordResultCheck(tx: AsyncTx, input: ReportCheckInput): Promise<void>
export function recordResultCheck(tx: AsyncTx, input: ResultCheckInput, access: CheckAccess): Promise<WorkCheckpoint>
export async function recordResultCheck(tx: AsyncTx, input: ReportCheckInput | ResultCheckInput, access?: CheckAccess) {
  if ('report' in input && !access) return recordMeasurements(tx, input)
  if ('report' in input || access?.remote !== false) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Result checks require the local host.')
  const { ticketId, criterionId, jobId, assignmentId, generation, decision, reason } = input
  identifier(jobId, 'jobId')
  const target = await resolve(tx, input, access)
  if (!target?.version || !input.reportId || !input.resultVersion || !input.directionVersion || !target.assignment || target.assignment.id !== assignmentId
    || target.assignment.generation !== generation || !target.criteria.items.some(row => row.id === criterionId)) throw changed()
  if (!decision?.trim() || !await readJob(tx, target.assignment, jobId)) throw unavailable()
  // One command may check several conditions, but its exit cannot certify a later result.
  const key = `result-job:${digest([ticketId, jobId])}`
  const binding = digest([target.version, assignmentId, generation])
  const prior = await tx.get<string>(workCheckpointKind, key)
  if (prior !== undefined && prior !== binding) throw changed()
  const checkpoint = await recordWorkCheckpoint(tx, { ticketId, stage: 'completed', expectedDirectionVersion: input.directionVersion,
    assignmentId, generation, validationJobId: jobId, decision, ...(reason ? { reason } : {}),
    eventId: `result-check:${digest([target.version, criterionId, jobId])}`,
    evidence: resultCheckEvidence(target.version, criterionId) })
  if (prior === undefined) await tx.insert(workCheckpointKind, key, binding)
  return checkpoint
}

function applies(target: Resolved, checkpoint: Checkpoint, reportId: string, resultVersion: string) {
  return !checkpoint.invalidated && !checkpoint.requiresReplan && target.assignment?.id === checkpoint.assignmentId
    && target.assignment?.generation === checkpoint.generation && target.version?.reportId === reportId
    && target.version.resultVersion === resultVersion && target.version.directionVersion === checkpoint.directionVersion
}

async function measurementsFor(tx: AsyncTx, target: Resolved, checkpoint: Checkpoint, tests: ResultCheck[]) {
  const { ticketId, assignmentId, generation, mandateId, directionVersion, targetVersion } = checkpoint
  if (!assignmentId || !generation || !checkpoint.environmentVersion) return []
  const proof = await tx.get<ResultProof>(workCheckpointKind, proofKey(checkpoint))
  if (!proof && (!target.report?.artifacts?.length || !checkpoint.evidence.includes(target.report.id)
    || !target.criteria.items.some(row => fileAssertion(row.text)))) return []
  const reportId = proof?.reportId ?? target.report?.id
  const resultVersion = proof?.resultVersion ?? target.version?.resultVersion
  if (!reportId || !resultVersion || !checkpoint.evidence.includes(reportId)) return
  if (!target.report && reportId === target.submitted?.id && target.assignment?.id === assignmentId
    && target.identity.directionVersion === directionVersion) return []
  const event = await checkpointEvent(tx, checkpoint, reportId)
  if (!event) return proof ? undefined : []
  const run = await runFor(tx, target, assignmentId)
  if (!run?.environment || run.generation !== generation || digest(run.environment) !== checkpoint.environmentVersion) return
  if (proof && (!proof.decisionId || !Array.isArray(proof.measurements) || proofBinding(checkpoint, run.sessionId, proof) !== proof.binding)) return
  const mandate = await tx.get<Work['mandate']>('mandate', mandateId)
  const decisionId = mandate?.decisionId
  if (!mandate || !decisionId || mandate.instanceId !== tx.instanceId || mandate.id !== mandateId || proof && proof.decisionId !== decisionId) return
  const decision = await tx.get<Work['decision']>('decision', decisionId)
  if (decision?.id !== decisionId || decision.instanceId !== tx.instanceId || decision.triggerId !== target.trigger.id
    || decision.outcome !== 'accept') return
  const report = await tx.get<ReadyReport>('report-history', historyKey('report-history', ticketId) + reportId)
  if (report?.kind !== 'ready' || report.ticketId !== ticketId || report.id !== reportId || report.directionVersion !== directionVersion
    || report.assignmentId !== assignmentId || report.sessionId !== run.sessionId || !Array.isArray(report.artifacts)
    || typeof report.result !== 'string' || typeof report.evidence !== 'string' || resultReviewVersion(report) !== resultVersion
    || event.fingerprint !== reportEventFingerprint(report)) return
  const current = applies(target, checkpoint, reportId, resultVersion)
  // Older report_ready events retain Host file measurements but no final Office response.
  if (!proof && !current) return []
  const measurements = proof?.measurements ?? measureFiles(report, run, target.criteria, [])
  const links: ResultCheckLink[] = []
  for (const { criterionId, ...measurement } of measurements) {
    const file = report.artifacts.find(item => item.path === measurement.path)
    if (!file || !measuredFile(file, run) || file.sha256 !== measurement.sha256
      || (measurement.kind !== 'office' && file[measurement.kind] !== measurement.observed)) return
    const status: Verification = measurement.observed === measurement.expected ? 'passed' : 'failed'
    const check = { checkpointId: checkpoint.id, assignmentId, generation, directionVersion, targetVersion, decisionId, mandateId,
      reportId, resultVersion, measurement, at: checkpoint.createdAt, current, status }
    if (!criterionId) {
      tests.push(check)
      continue
    }
    const criterion = target.criteria.items.find(row => row.id === criterionId)
    const assertion = criterion && fileAssertion(criterion.text)
    if (!assertion || assertion.path !== measurement.path || assertion.kind !== measurement.kind || assertion.expected !== measurement.expected) return
    links.push({ ...check, criterionId })
  }
  return links
}

export async function readResultMeasurements(tx: AsyncTx, address: ResultReviewAddress, checkpoints: readonly WorkCheckpoint[],
  access: CheckAccess) {
  const outcomes = new Map<string, 'passed' | 'failed' | 'unknown'>()
  if (access.remote !== false) return outcomes
  const candidates = checkpoints.filter(row => row.stage === 'completed' && !row.validationJobId && row.environmentVersion
    && row.ticketId === address.ticketId && row.instanceId === tx.instanceId && Array.isArray(row.evidence)
    && row.workBriefId === address.workBriefId && (row.workItemId ?? row.workBriefId) === address.workItemId)
  if (!candidates.length) return outcomes
  const target = await resolve(tx, address, access)
  if (!target) return outcomes
  for (const checkpoint of candidates) {
    if (checkpoint.directionVersion < 1 || checkpoint.directionVersion > target.identity.directionVersion) continue
    const tests: ResultCheck[] = []
    const links = await measurementsFor(tx, target, { ...checkpoint, invalidated: Boolean(checkpoint.invalidatedBy) }, tests)
    if (!links) outcomes.set(checkpoint.id, 'unknown')
    else if (links.length || tests.length) {
      const failed = [...links, ...tests].some(row => row.status === 'failed')
      outcomes.set(checkpoint.id, failed ? 'failed' : 'passed')
    }
  }
  return outcomes
}

async function verification(tx: AsyncTx, target: Resolved, checkpoint: Checkpoint, jobId: string) {
  const { assignmentId, generation, evidence, directionVersion } = checkpoint
  if (!assignmentId || !generation) return
  const run = await runFor(tx, target, assignmentId)
  if (!run || run.generation !== generation) return
  const job = await readJob(tx, run, jobId)
  if (!job && !checkpoint.validationJobId) return
  const check: ResultCheck = { jobId, assignmentId, generation, directionVersion,
    targetVersion: checkpoint.targetVersion, checkpointId: checkpoint.id, decision: clean(checkpoint.decision),
    reason: clean(checkpoint.reason), status: 'unverified',
    ...(job ? { method: clean(job.command), at: job.finishedAt ?? job.startedAt, state: job.state } : {}),
    ...(typeof job?.exitCode === 'number' && Number.isInteger(job.exitCode) ? { exitCode: job.exitCode } : {}) }
  const links: ResultCheckLink[] = []
  for (const entry of checkpoint.validationJobId ? evidence : []) {
    const match = /^result-check:([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64})$/u.exec(entry)
    if (!match) continue
    const [, criterionId, resultVersion, reportHash] = match
    const reportId = evidence.find(id => digest(id) === reportHash)
    if (!reportId || !criterionId || !resultVersion) continue
    const { instanceId, ticketId, workBriefId, workItemId } = target.identity
    const version = { instanceId, ticketId, workBriefId, workItemId, directionVersion, reportId, resultVersion }
    const binding = await tx.get<string>(workCheckpointKind, `result-job:${digest([ticketId, jobId])}`)
    const event = `result-check:${digest([version, criterionId, jobId])}`
    if (binding !== digest([version, assignmentId, generation]) || !await checkpointEvent(tx, checkpoint, event)) continue
    // The job link identifies the attempt. Its process exit alone cannot establish what the file or test proved.
    links.push({ ...check, criterionId, reportId, resultVersion, current: applies(target, checkpoint, reportId, resultVersion) })
  }
  return { check, links, missing: !job || Boolean(checkpoint.validationJobId && !links.length) }
}

async function checks(tx: AsyncTx, target: Resolved, remote: boolean, summaryOnly = false) {
  const { ticketId, workBriefId, workItemId, directionVersion } = target.identity
  const page = remote ? { items: [], cursor: undefined } : await readWorkCheckpoints(tx, ticketId, { limit: 100 })
  const records = page.items.filter(row => row.workBriefId === workBriefId && (row.workItemId ?? workBriefId) === workItemId
    && row.directionVersion > 0 && row.directionVersion <= directionVersion)
  const tests: ResultCheck[] = []
  const links: ResultCheckLink[] = []
  const linkedJobs = new Set(records.map(record => record.validationJobId).filter(Boolean))
  let missing = false
  for (const record of records) {
    if (!record.validationJobId && record.stage === 'completed') {
      const measurements = await measurementsFor(tx, target, record, tests)
      if (!measurements) missing = true
      else links.push(...measurements)
    }
    if (summaryOnly && !record.validationJobId) continue
    // A background start persists its job in both pending and evidence. It has no criterion binding by itself.
    const pending = record.pending?.find(id => record.evidence.includes(id) && !linkedJobs.has(id))
    const jobId = record.validationJobId ?? pending
    if (!jobId) continue
    const result = await verification(tx, target, record, jobId)
    if (!result) { if (record.validationJobId) missing = true; continue }
    missing ||= result.missing
    const matching = result.links.filter(link => target.criteria.items.some(row => row.id === link.criterionId))
    if (!matching.length) tests.push(result.links[0] ?? result.check)
    links.push(...matching)
  }
  const criteria = target.criteria.items.map(criterion => {
    const history = links.filter(link => link.criterionId === criterion.id)
    // Checkpoints are newest first by durable revision. Completion time cannot promote an older attempt.
    const latest = history.find(link => link.current)
    const status: Verification = latest?.status ?? (history.length ? 'expired' : 'unverified')
    return { ...criterion, status, latest, history }
  })
  const passed = criteria.filter(row => row.status === 'passed').length
  const verificationState: Verification = criteria.some(row => row.status === 'failed') ? 'failed'
    : criteria.some(row => row.status === 'expired') ? 'expired' : criteria.length && passed === criteria.length ? 'passed' : 'unverified'
  const summary = { directionVersion, generation: target.assignment?.generation, reportId: target.report?.id,
    verification: verificationState, restricted: remote,
    ...(!remote && target.version ? { resultVersion: target.version.resultVersion } : {}),
    ...(!remote && target.criteria.counted ? { passed, total: criteria.length } : {}) }
  return { summary, criteria, tests, records, missing, partial: Boolean(page.cursor) }
}

export async function readResultReviewSummary(tx: AsyncTx, address: ResultReviewAddress,
  access: Pick<ResultReviewAccess, 'remote' | 'canReadTicket' | 'personal'>) {
  const target = await resolve(tx, address, access)
  if (!target || !target.report && !target.criteria.items.length) return
  const { summary } = await checks(tx, target, access.remote !== false, true)
  const personal = await confirmation(tx, target.version, access.personal)
  return { ...summary, ...(personal.status === 'confirmed' ? { confirmedAt: personal.confirmedAt } : {}) }
}

function reportView(report: ReadyReport) {
  const tools = (report.toolFacts ?? []).filter(fact => ['run_shell', 'run_command', 'run_office', 'read_file', 'grep', 'glob'].includes(fact.tool))
  return { reportId: report.id, assignmentId: report.assignmentId, directionVersion: report.directionVersion,
    resultVersion: resultReviewVersion(report), at: report.createdAt, result: clean(report.result), evidence: clean(report.evidence ?? ''),
    artifacts: (report.artifacts ?? []).slice(0, 10).map(({ path, bytes, sha256 }) => ({ path: clean(path), bytes, sha256 })),
    tools: tools.slice(-20).map(({ tool, outcome }) => ({ tool, outcome })), partial: tools.length > 20,
    moreFiles: (report.artifacts?.length ?? 0) > 10 }
}

async function readPreviousReports(tx: AsyncTx, target: Resolved) {
  const { ticketId } = target.identity
  const prefix = historyKey('report-history', ticketId)
  const page = await tx.scan<ReadyReport>('report-history', { after: prefix, limit: 21 })
  const rows = page.items.filter(row => row.id.startsWith(prefix) && row.id === prefix + row.value.id)
  const candidates = rows.slice(0, 20).map(row => row.value)
  if (target.submitted) candidates.push(target.submitted)
  const reports = new Map<string, ReturnType<typeof reportView>>()
  let missing = false
  for (const row of candidates) {
    if (row.kind !== 'ready' || typeof row.result !== 'string' || row.ticketId !== ticketId || !row.id || !row.assignmentId || !row.sessionId) continue
    if (!Number.isSafeInteger(row.directionVersion) || row.directionVersion < 1 || row.directionVersion > target.identity.directionVersion) {
      missing = true
      continue
    }
    // report_ready writes history before the Worker turn commits its ready intent.
    if (!target.report && row.id === target.submitted?.id && row.directionVersion === target.identity.directionVersion
      && row.assignmentId === target.assignment?.id) continue
    if (row.id === target.report?.id && resultReviewVersion(row) === target.version?.resultVersion) continue
    const run = await runFor(tx, target, row.assignmentId)
    if (run?.sessionId !== row.sessionId) { missing = true; continue }
    reports.set(row.id, reportView(row))
  }
  return { reports: [...reports.values()].sort((a, b) => b.at - a.at), missing, partial: rows.length > 20 }
}

async function deliveryStates(tx: AsyncTx, target: Resolved, access: ResultReviewAccess) {
  if (!target.version) return []
  const { ticketId, reportId, directionVersion } = target.version
  const { source, threadId } = target.trigger
  const visible = access.canReadDelivery ?? ((row: DeliveryView) => row.destination?.sourceInstanceId === source.sourceInstanceId
    && row.destination.actorId === source.actorId && row.destination.threadId === threadId)
  const rows = await access.deliveries.list(tx, ticketId)
  // A pre-dispatch redirect changes the audience of the same effect and receipt.
  const latest = new Map(rows.filter(row => row.instanceId === tx.instanceId && row.ticketId === ticketId)
    .map(row => [JSON.stringify([row.effectId ?? row.id, row.effectGeneration]), row]))
  const deliveries = []
  for (const row of latest.values()) {
    if (row.reportId !== reportId || row.directionVersion !== directionVersion || !['result', 'answer'].includes(row.purpose)
      || !await visible(row, tx)) continue
    deliveries.push({ id: row.id, state: row.state, sequence: row.sequence })
  }
  return deliveries
}

async function confirmation(tx: AsyncTx, version: ResultReviewVersion | undefined, personal: ResultReviewAccess['personal']) {
  if (!version || !personal) return { status: 'unavailable' as const }
  const saved = await personal.read(tx, version)
  if (saved && saved.userId === personal.userId && saved.instanceId === version.instanceId
    && saved.ticketId === version.ticketId && saved.workBriefId === version.workBriefId && saved.workItemId === version.workItemId
    && saved.directionVersion === version.directionVersion && saved.reportId === version.reportId
    && saved.resultVersion === version.resultVersion && Number.isSafeInteger(saved.confirmedAt)) {
    return { status: 'confirmed' as const, confirmedAt: saved.confirmedAt }
  }
  return { status: 'pending' as const }
}

async function prerequisites(tx: AsyncTx, target: Resolved, checkpoint: Checkpoint | undefined, access: ResultReviewAccess) {
  const rows = []
  for (const dependency of checkpoint?.dependencies ?? []) {
    const basis = await checkpointBasis(tx, dependency.ticketId)
    if (!basis?.link || !access.canReadTicket(basis.trigger)) continue
    const { workBriefId, workItemId = workBriefId } = basis.link
    const { instanceId, conversationId, mainId } = target.identity
    const address = { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId: dependency.ticketId }
    const other = await resolve(tx, address, access).catch(error => {
      if (!(error instanceof CoreError && error.code === 'NOT_FOUND')) throw error
    })
    if (!other) continue
    const state = !dependency.targetVersion || !dependency.directionVersion ? 'unverified'
      : dependency.targetVersion !== basis.targetVersion || dependency.directionVersion !== basis.directionVersion
        || dependency.reportId && other.report && dependency.reportId !== other.report.id ? 'changed'
        : other.report ? 'available' : 'pending'
    rows.push({ goal: other.goal, ticketId: dependency.ticketId, state, requiredVersion: dependency.directionVersion,
      currentVersion: basis.directionVersion, requiredReportId: dependency.reportId })
  }
  return rows
}

/** Extend the authorized work-detail snapshot in the same transaction. */
export async function readResultReview(tx: AsyncTx, address: ResultReviewAddress, access: ResultReviewAccess) {
  const target = await resolve(tx, address, access)
  if (!target) return
  const { summary, criteria, tests, records, missing, partial } = await checks(tx, target, access.remote !== false)
  const deliveries = await deliveryStates(tx, target, access)
  const personal = await confirmation(tx, target.version, access.personal)
  const base = { ...target.identity, goal: target.goal, generation: target.assignment?.generation,
    summary: { ...summary, ...(personal.status === 'confirmed' ? { confirmedAt: personal.confirmedAt } : {}) },
    criteria, tests, deliveries, personal }
  if (summary.restricted) return { ...base, history: 'restricted' as const }
  const previous = await readPreviousReports(tx, target)
  const previousReports = await Promise.all(previous.reports.map(async row => {
    const version = { ...target.identity, directionVersion: row.directionVersion, reportId: row.reportId, resultVersion: row.resultVersion }
    const prior = await confirmation(tx, version, access.personal)
    return { ...row, ...(prior.status === 'confirmed' ? { confirmedAt: prior.confirmedAt } : {}) }
  }))
  const active = records.find(row => !row.invalidated && !row.requiresReplan && (!row.assignmentId
    || row.assignmentId === target.assignment?.id && row.generation === target.assignment.generation))
  const dependencies = await prerequisites(tx, target, active, access)
  const unavailableReport = criteria.some(row => row.history.some(check => !check.current
    && !previous.reports.some(old => old.reportId === check.reportId && old.resultVersion === check.resultVersion)))
  const history = missing || previous.missing || previous.partial || partial || unavailableReport
    || dependencies.length < (active?.dependencies.length ?? 0) ? 'partial'
    : previous.reports.length ? 'available' : 'none'
  return { ...base, history, version: target.version, report: target.report && reportView(target.report),
    ...(access.personal && target.version ? { confirmationId: reviewKey(access.personal.userId, target.version) } : {}),
    previousReports, dependencies }
}
