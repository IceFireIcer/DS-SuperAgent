import type { DeliveryDestination } from './deliveries.js'
import { isExecutionPaused } from './execution-pauses.js'
import { CoreError, type Work } from './model.js'
import { digest } from './operation-approval.js'
import { automationTarget, type AutomationTarget } from './product-workspaces.js'
import { matchesProactiveRule, ownedByOtherWork, proactiveSourceGrant } from './proactive-actions.js'
import type { ProactiveCandidate, ProactiveOptions, ProactiveRule, ProactiveRun } from './proactive.js'
import { authorizedScheduleEvent } from './product-schedules.js'
import { isCurrentSourceEvent, normalizeProactiveIncident, type ProactiveIncident, type SourceEvent } from './source-events.js'
import type { AsyncTx } from './storage.js'

export { normalizeProactiveIncident, type ProactiveIncident } from './source-events.js'

interface IncidentRecord {
  id: string
  automation?: AutomationTarget
  facts: ProactiveIncident
  ruleScope?: string
  runId?: string
  ticketId?: string
}

interface Evidence {
  incidentId: string
  eventId: string
  sourceInstanceId: string
  sourceActorId: string
  sourceGrant?: string
  scheduleActorId?: string
  ruleId: string
  ruleRevision: number
  observedAt: number
  observationOnly?: boolean
}

export interface IncidentEvidenceView {
  eventId: string
  sourceInstanceId: string
  threadId: string
  objectId: string
  authorId: string
  version: SourceEvent['version']
  ruleId: string
  observedAt: number
  text: string
  destination?: DeliveryDestination
}

export interface RelatedIncident { id: string; runId: string; commit: string; check: string }

type Grants = Pick<ProactiveOptions, 'sourceAvailable' | 'authorizeWork'>
type Rules = { revision: number; rules: ProactiveRule[] }
const relatedPageSize = 100
const relatedScanLimit = 1000
const relatedLimit = 20

function normalizedText(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim()
}

export function incidentText({ repository, commit, check, failure }: ProactiveIncident) {
  return JSON.stringify({ repository, commit, check, failure })
}

function keyFor(facts: ProactiveIncident, rule: ProactiveRule) {
  const target = automationTarget(rule)
  return `incident:${digest([facts, rule.scope ?? null, rule.budget.maxArtifactBytes ?? 5 * 1024 * 1024, ...(target ? [target] : [])])}`
}

function relatedPrefix(facts: ProactiveIncident, ruleScope?: string, automation?: AutomationTarget) {
  const scope = [facts.repository.toLowerCase(), facts.visibility, facts.target ?? null, facts.authority ?? null,
    facts.executionScope ?? null, ruleScope ?? null, ...(automation ? [automation] : [])]
  return `related:${digest(scope)}:`
}

function similarFailure(left: string, right: string) {
  if (left === right) return true
  const leftTokens = new Set(normalizedText(left).split(' ').filter(token => token.length > 1).slice(0, 64))
  const rightTokens = new Set(normalizedText(right).split(' ').filter(token => token.length > 1).slice(0, 64))
  if (leftTokens.size < 3 || rightTokens.size < 3) return false
  let shared = 0
  for (const token of leftTokens) if (rightTokens.has(token)) shared++
  return shared >= 3 && shared / Math.max(leftTokens.size, rightTokens.size) >= 0.6
}

const evidenceKey = (id: string, eventId: string) => `${id}:${digest(eventId)}`
const reservationKey = (eventId: string) => `reserved:${digest(eventId)}`

async function* evidenceFor(tx: AsyncTx, id: string) {
  const prefix = `${id}:`
  let after = prefix
  for (;;) {
    const page = await tx.scan<Evidence>('proactive-evidence', { after, limit: 100 })
    for (const entry of page.items) {
      if (!entry.id.startsWith(prefix)) return
      yield entry.value
    }
    if (!page.cursor || !page.cursor.startsWith(prefix)) return
    after = page.cursor
  }
}

async function linkEvidence(tx: AsyncTx, eventId: string, runId: string, ticketId: string) {
  const existing = await tx.get<{ runId: string; ticketId: string }>('proactive-work-source', eventId)
  if (existing && (existing.runId !== runId || existing.ticketId !== ticketId)) {
    throw new CoreError('WORK_ALREADY_OWNED', 'The observation already belongs to another Ticket.')
  }
  if (!existing) await tx.insert('proactive-work-source', eventId, { runId, ticketId })
}

/** Called in the Engine's Ticket transaction. Later observations use the same reverse index. */
export async function linkIncidentTicket(tx: AsyncTx, run: ProactiveRun, ticketId: string) {
  const id = run.incidentId
  if (!id) return
  const record = await tx.get<IncidentRecord>('proactive-incident', id)
  if (!record || record.runId !== run.id || record.ticketId && record.ticketId !== ticketId) {
    throw new CoreError('WORK_ALREADY_OWNED', 'The incident has a different work reservation.')
  }
  await tx.replace('proactive-incident', record.id, { ...record, ticketId })
  for await (const evidence of evidenceFor(tx, record.id)) {
    const claim = await tx.get<string>('proactive-incident', reservationKey(evidence.eventId))
    if (claim && claim !== record.id) continue
    await linkEvidence(tx, evidence.eventId, run.id, ticketId)
  }
}

export async function incidentForCandidate(tx: AsyncTx, candidate: ProactiveCandidate, rule: ProactiveRule) {
  const event = await tx.get<SourceEvent>('source-event', candidate.eventId)
  if (!event?.incident) return
  const facts = normalizeProactiveIncident(event.incident)
  if (event.source.sourceInstanceId !== candidate.sourceInstanceId || event.threadId !== candidate.threadId
    || event.objectId !== candidate.objectId || event.authorId !== candidate.authorId || event.authorKind !== candidate.authorKind
    || event.addressing !== candidate.addressing || event.text !== candidate.text || !matchesProactiveRule(rule, candidate)
    || !await isCurrentSourceEvent(tx, event) || (event.source.kind === 'schedule') !== !!candidate.scheduleActorId
    || event.source.kind === 'github' && event.source.sourceInstanceId.toLowerCase() !== `github:${facts.repository}`) {
    throw new CoreError('SOURCE_NOT_CURRENT', 'The observation no longer matches the source event.')
  }
  const id = keyFor(facts, rule)
  const record = await tx.get<IncidentRecord>('proactive-incident', id)
  const claim = await tx.get<string>('proactive-incident', reservationKey(event.id))
  if (claim && claim !== id || await ownedByOtherWork(tx, event.id, record?.runId)) {
    throw new CoreError('WORK_ALREADY_OWNED', 'This observation already has a Ticket.')
  }
  return { id, facts, record, event, ruleScope: rule.scope }
}

/** The reservation and the first evidence row commit with the run, before any model call. */
export async function recordIncident(tx: AsyncTx, observation: NonNullable<Awaited<ReturnType<typeof incidentForCandidate>>>,
  run: ProactiveRun, reserve: boolean) {
  const { id, facts, event } = observation
  const previousRecord = await tx.get<IncidentRecord>('proactive-incident', id)
  const record: IncidentRecord = previousRecord ? { ...previousRecord } : { id, facts, ...(observation.ruleScope ? { ruleScope: observation.ruleScope } : {}),
    ...(run.automationTarget && { automation: run.automationTarget }) }
  if (previousRecord && (digest(previousRecord.facts) !== digest(facts)
    || (previousRecord.ruleScope ?? null) !== (observation.ruleScope ?? null))) {
    throw new CoreError('IDENTITY_CONFLICT', 'The incident key already belongs to different source facts.')
  }
  if (reserve && record.runId && record.runId !== run.id) {
    throw new CoreError('WORK_ALREADY_OWNED', 'A different preparation already owns this incident.')
  }
  if (record.runId || reserve) {
    const claim = await tx.get<string>('proactive-incident', reservationKey(event.id))
    if (claim && claim !== id) throw new CoreError('WORK_ALREADY_OWNED', 'The event has a different preparation.')
    if (!claim) await tx.insert('proactive-incident', reservationKey(event.id), id)
  }
  if (reserve && !record.runId) record.runId = run.id
  if (!previousRecord) {
    await tx.insert('proactive-incident', id, record)
    await tx.insert('proactive-incident', `${relatedPrefix(facts, observation.ruleScope, record.automation)}${id}`, { id })
  } else if (record.runId !== previousRecord.runId) await tx.replace('proactive-incident', id, record)
  const key = evidenceKey(id, event.id)
  const previous = await tx.get<Evidence>('proactive-evidence', key)
  const evidence: Evidence = { incidentId: id, eventId: event.id, sourceInstanceId: event.source.sourceInstanceId,
    sourceActorId: event.source.actorId, ruleId: run.ruleId, ruleRevision: run.ruleRevision, observedAt: run.createdAt,
    ...(run.mode === 'observe' || run.addressing === 'ambient' || !reserve && !record.runId ? { observationOnly: true } : {}),
    ...(run.sourceGrant ? { sourceGrant: run.sourceGrant } : {}), ...(run.scheduleActorId ? { scheduleActorId: run.scheduleActorId } : {}) }
  if (!previous) await tx.insert('proactive-evidence', key, evidence)
  else if (reserve || previous.observationOnly && !evidence.observationOnly) await tx.replace('proactive-evidence', key, evidence)
  if (record.ticketId && record.runId) await linkEvidence(tx, event.id, record.runId, record.ticketId)
  return { incidentId: id, runId: record.runId, isPrimaryRun: record.runId === run.id }
}

function replyDestination(event: SourceEvent): DeliveryDestination | undefined {
  if (event.source.kind === 'schedule' || event.addressing === 'ambient') return
  const sourceInstanceId = event.source.sourceInstanceId
  let eventId = event.objectId
  if (event.source.kind === 'github') {
    // A check run is evidence on its parent PR. The GitHub channel accepts the discussion object as the reply target.
    const match = /^(pr|issue):([1-9]\d*)(?::(ci|comment|review):([^:]+))?$/u.exec(event.objectId)
    if (!match || event.threadId !== `${sourceInstanceId}#${match[2]}` || !Number.isSafeInteger(Number(match[2]))) return
    if (match[3] === 'ci') {
      if (match[1] !== 'pr') return
      eventId = `pr:${match[2]}`
    } else if (match[3] && !/^[1-9]\d*$/u.test(match[4]!)) return
  } else if (event.source.kind !== 'feishu' || !/^message:[^:]+$/u.test(event.objectId)) return
  return { sourceInstanceId, actorId: event.authorId, threadId: event.threadId, eventId }
}

function withSource(run: ProactiveRun, evidence: Evidence, event: SourceEvent): ProactiveRun {
  const { sourceGrant, scheduleActorId, ...rest } = run
  return { ...rest, ruleId: evidence.ruleId, ruleRevision: evidence.ruleRevision,
    sourceInstanceId: evidence.sourceInstanceId, eventId: event.id,
    threadId: event.threadId, objectId: event.objectId, authorId: event.authorId, authorKind: event.authorKind,
    addressing: event.addressing, ...(evidence.sourceGrant ? { sourceGrant: evidence.sourceGrant } : {}),
    ...(evidence.scheduleActorId ? { scheduleActorId: evidence.scheduleActorId } : {}) }
}

export function proactiveSourceDenied(error: unknown): error is CoreError {
  return error instanceof CoreError && ['SOURCE_STOPPED', 'SOURCE_NOT_CURRENT', 'SOURCE_NOT_AUTHORIZED', 'GRANT_DENIED',
    'RESOURCE_UNAVAILABLE', 'CONNECTOR_VAULT_UNAVAILABLE', 'RESOURCE_STALE',
    'SOURCE_SCOPE_DENIED', 'PROACTIVE_REVOKED', 'WORK_ALREADY_OWNED', 'OPERATION_NOT_AUTHORIZED', 'OPERATION_APPROVAL_REQUIRED'].includes(error.code)
}

async function currentEvidence(tx: AsyncTx, run: ProactiveRun, evidence: Evidence, rules: Rules, options: Grants) {
  const event = await tx.get<SourceEvent>('source-event', evidence.eventId)
  const rule = rules.rules.find(item => item.id === evidence.ruleId)
  if (!event?.incident || event.id !== evidence.eventId || event.text === undefined || !rule?.enabled
    || rules.revision !== evidence.ruleRevision || evidence.incidentId !== run.incidentId || run.instanceId !== tx.instanceId
    || event.source.sourceInstanceId !== evidence.sourceInstanceId || event.source.actorId !== evidence.sourceActorId
    || keyFor(normalizeProactiveIncident(event.incident), rule) !== run.incidentId || !await isCurrentSourceEvent(tx, event)
    || options.sourceAvailable && !options.sourceAvailable(evidence.sourceInstanceId, evidence.sourceActorId)) return
  const active = withSource(run, evidence, event)
  if (rule.communication === 'silent') active.communication = 'silent'
  if (!matchesProactiveRule(rule, { ...active, threadId: event.threadId, objectId: event.objectId, text: event.text })) return
  const claim = await tx.get<string>('proactive-incident', reservationKey(event.id))
  if (claim && claim !== run.incidentId || await ownedByOtherWork(tx, event.id, run.id)) return
  const grant = await proactiveSourceGrant(tx, evidence.sourceInstanceId)
  if (grant === null || grant !== evidence.sourceGrant) return
  const processing = await tx.get<{ paused: boolean }>('processing-state', JSON.stringify(['processing-state', evidence.sourceInstanceId]))
  if (processing?.paused) return
  try {
    if (event.source.kind === 'schedule') {
      if (!evidence.scheduleActorId) return
      await authorizedScheduleEvent(tx, event, evidence.scheduleActorId, 'proactive')
    }
    await options.authorizeWork?.(tx, active, event)
  } catch (error) {
    if (proactiveSourceDenied(error)) return
    throw error
  }
  return { run: active, event, rule }
}

/** Always try the original observation first. A compatible observation must pass its own live checks. */
export async function* incidentSources(tx: AsyncTx, run: ProactiveRun, rules: Rules, options: Grants) {
  const id = run.incidentId
  if (!id) return
  const record = await tx.get<IncidentRecord>('proactive-incident', id)
  const rule = rules.rules.find(item => item.id === run.ruleId)
  if (!record || record.runId !== run.id || incidentText(record.facts) !== run.text || !rule?.enabled
    || rules.revision !== run.ruleRevision || rule.mode !== run.mode || keyFor(record.facts, rule) !== id) return
  const original = await tx.get<Evidence>('proactive-evidence', evidenceKey(record.id, run.eventId))
  if (original && !original.observationOnly && original.ruleId === run.ruleId && original.sourceInstanceId === run.sourceInstanceId) {
    const current = await currentEvidence(tx, run, original, rules, options)
    if (current && current.rule.mode === run.mode) yield current
  }
  for await (const evidence of evidenceFor(tx, record.id)) {
    if (evidence.eventId === run.eventId || evidence.observationOnly) continue
    const current = await currentEvidence(tx, run, evidence, rules, options)
    if (current && current.rule.mode === run.mode && current.rule.match.sourceInstanceIds?.length === 1) yield current
  }
}

/** The Host also uses the run index for recovery. Keep its directory identity even when source content is unavailable. */
export async function incidentRunView(tx: AsyncTx, run: ProactiveRun, options: Grants): Promise<ProactiveRun> {
  if (!run.incidentId) return run
  const rules = await tx.get<Rules>('proactive-rule', 'proactive-rules')
  const record = await tx.get<IncidentRecord>('proactive-incident', run.incidentId)
  if (rules && record?.runId === run.id) {
    for await (const source of incidentSources(tx, run, rules, options)) return source.run
  } else if (rules && record) {
    const evidence = await tx.get<Evidence>('proactive-evidence', evidenceKey(record.id, run.eventId))
    const owner = record.runId ? await tx.get<ProactiveRun>('proactive-run', record.runId) : run
    if (owner && evidence && await currentEvidence(tx, owner, evidence, rules, options)) return run
  }
  return withoutIncidentSource(run)
}

export function withoutIncidentSource(run: ProactiveRun): ProactiveRun {
  const { sourceGrant, scheduleActorId, threadId, objectId, summary, evidence, artifacts, ...index } = run
  return { ...index, text: '', authorId: '', eventId: '', sourceInstanceId: '', communication: 'silent' }
}

export async function incidentReplyIn(tx: AsyncTx, run: ProactiveRun, eventId: string, options: Grants) {
  const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'The original reply audience is unavailable.')
  const id = run.incidentId
  if (!id) throw denied()
  const record = await tx.get<IncidentRecord>('proactive-incident', id)
  const evidence = await tx.get<Evidence>('proactive-evidence', evidenceKey(id, eventId))
  const rules = await tx.get<Rules>('proactive-rule', 'proactive-rules')
  if (!rules || !record?.ticketId || record.runId !== run.id || run.state !== 'prepared' || !run.authorization || !evidence
    || evidence.observationOnly || evidence.eventId !== eventId || rules.revision !== run.ruleRevision) throw denied()
  const ticket = await tx.get<Work['ticket']>('ticket', record.ticketId)
  const link = await tx.get<{ runId: string; ticketId: string }>('proactive-work-source', eventId)
  if (!ticket || ticket.instanceId !== tx.instanceId || ticket.id !== record.ticketId || ticket.state !== 'open' || ticket.constraint
    || link?.runId !== run.id || link.ticketId !== record.ticketId
    || await isExecutionPaused(tx, { background: true, ticketId: record.ticketId })) throw denied()
  const current = await currentEvidence(tx, run, evidence, rules, options)
  const destination = current && current.rule.mode === run.mode && current.rule.match.sourceInstanceIds?.length === 1
    && replyDestination(current.event)
  if (!destination) throw denied()
  return destination
}

export async function readIncident(tx: AsyncTx, run: ProactiveRun, options: Grants) {
  const id = run.incidentId
  if (!id) return
  const record = await tx.get<IncidentRecord>('proactive-incident', id)
  const rules = await tx.get<Rules>('proactive-rule', 'proactive-rules')
  if (!record || !rules || run.instanceId !== tx.instanceId) return
  if (record.runId && run.id !== record.runId) {
    const owner = await tx.get<ProactiveRun>('proactive-run', record.runId)
    if (!owner || owner.incidentId !== id) return
    // A linked observation is a lookup through its own source grant. The primary work may
    // continue via another audience after that grant is revoked.
    const original = await tx.get<Evidence>('proactive-evidence', evidenceKey(id, run.eventId))
    if (!original || original.eventId !== run.eventId || original.sourceInstanceId !== run.sourceInstanceId
      || !await currentEvidence(tx, owner, original, rules, options)) return
    run = owner
  }
  const evidence: IncidentEvidenceView[] = []
  for await (const item of evidenceFor(tx, record.id)) {
    const current = await currentEvidence(tx, run, item, rules, options)
    if (!current) continue
    const { event } = current
    const destination = !item.observationOnly && current.rule.mode === run.mode
      && current.rule.match.sourceInstanceIds?.length === 1 ? replyDestination(event) : undefined
    evidence.push({ eventId: event.id, sourceInstanceId: event.source.sourceInstanceId, threadId: event.threadId,
      objectId: event.objectId, authorId: event.authorId, version: event.version, ruleId: item.ruleId,
      observedAt: item.observedAt, text: event.text!.slice(0, 4096), ...(destination ? { destination } : {}) })
  }
  if (!evidence.length) return
  const related: RelatedIncident[] = []
  const prefix = relatedPrefix(record.facts, record.ruleScope, record.automation)
  let after = prefix
  let scanned = 0
  while (scanned < relatedScanLimit && related.length < relatedLimit) {
    const page = await tx.scan<{ id: string }>('proactive-incident', { after, limit: Math.min(relatedPageSize, relatedScanLimit - scanned) })
    for (const entry of page.items) {
      if (!entry.id.startsWith(prefix)) return incidentView(record, run, evidence, related)
      scanned++
      after = entry.id
      if (entry.value.id === record.id) continue
      const other = await tx.get<IncidentRecord>('proactive-incident', entry.value.id)
      if (!other || !similarFailure(record.facts.failure, other.facts.failure)) continue
      const peer = other.runId && await tx.get<ProactiveRun>('proactive-run', other.runId)
      if (!peer) continue
      const live = await incidentSources(tx, peer, rules, options).next()
      if (!live.done) related.push({ id: other.id, runId: peer.id, commit: other.facts.commit, check: other.facts.check })
      if (related.length === relatedLimit) break
    }
    if (!page.cursor || !page.cursor.startsWith(prefix)) break
    after = page.cursor
  }
  return incidentView(record, run, evidence, related)
}

function incidentView(record: IncidentRecord, run: ProactiveRun, evidence: IncidentEvidenceView[], related: RelatedIncident[]) {
  const { visibility } = record.facts
  return { id: record.id, runId: record.runId ?? run.id, ...(record.ticketId ? { ticketId: record.ticketId } : {}),
    repository: record.facts.repository, commit: record.facts.commit, check: record.facts.check,
    failure: record.facts.failure, visibility, evidence, related }
}
