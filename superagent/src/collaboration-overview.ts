import { createHash } from 'node:crypto'
import type { Attention } from './attention.js'
import { redactObservationText } from './context-observations.js'
import { activeConversations } from './conversation-organization.js'
import type { Assignment, ReadyReport, StopState } from './execution.js'
import type { MainSessionLink } from './main-conversation.js'
import { conversationView, navigationScope, type MainConversationIndex } from './main-navigation.js'
import { CoreError, identifier } from './model.js'
import type { OperationApproval } from './operation-approval.js'
import type { ProactiveRule, ProactiveRun } from './proactive.js'
import { resultReviewVersion, type ResultReviewAccess, type ResultReviewVersion } from './result-review.js'
import type { AsyncTx } from './storage.js'
import type { readWorkBoard } from './work-board.js'
import { boardFacts, boardTicket, type BoardAccess } from './work-board-facts.js'
import type { MainWorkBrief, MainWorkItem, MainWorkSplit } from './work-delegation.js'

const sections = ['decisions', 'review', 'blocked', 'active', 'preparations'] as const
type Section = typeof sections[number]
type Scope = 'conversation' | 'project' | 'all'

export interface CollaborationOverviewRequest {
  instanceId: string
  conversationId?: string
  scope?: Scope
  section?: Section | 'workers'
  after?: string
  limit?: number
}

export type CollaborationOverviewOptions = Parameters<typeof readWorkBoard>[1] & {
  personal?: ResultReviewAccess['personal']
  approvals?: readonly (OperationApproval & { stale?: boolean })[]
  preparations?: readonly ProactiveRun[]
  now?: () => number
}

type Decision = { id: string; title: string; createdAt: number } & (
  { kind: 'question'; attentionId: string; attentionVersion: number; assignmentId: string }
  | { kind: 'approval'; approvalId: string })

export interface Row {
  id: string
  section: Section
  title: string
  createdAt: number
  decisions: Decision[]
  blocked?: boolean
  delivery?: 'unknown' | 'dropped'
  evidence?: string
  conversationTitle?: string
  projectName?: string
  work?: {
    instanceId: string; mainId: string; conversationId: string; workBriefId: string; workItemId: string
    ticketId?: string | undefined; directionVersion?: number | undefined; generation?: string | undefined
  }
  result?: { reportId: string; resultVersion: string; createdAt: number }
  runId?: string
  running?: boolean
}

const invalid = () => new CoreError('INVALID_INPUT', 'Check the collaboration scope and page size.')
const stale = () => new CoreError('WORK_VERSION_CHANGED', 'Refresh the collaboration overview to continue.')
const text = (value: string) => redactObservationText(value).trim().slice(0, 240)
const oldest = (a: { createdAt: number; id: string }, b: { createdAt: number; id: string }) =>
  a.createdAt - b.createdAt || a.id.localeCompare(b.id)

async function* records<T>(tx: AsyncTx, kind: Parameters<AsyncTx['scan']>[0]) {
  let after: string | undefined
  do {
    const page = await tx.scan<T>(kind, { limit: 100, ...(after ? { after } : {}) })
    yield* page.items
    after = page.cursor
  } while (after)
}

async function conversations(tx: AsyncTx, identity: string, options: CollaborationOverviewOptions) {
  const candidates = []
  for await (const { id, value } of records<MainConversationIndex>(tx, 'main-conversation')) {
    if (value.conversationId === id) candidates.push(value)
  }
  const origins = new Map<string, MainConversationIndex>()
  for (const candidate of await activeConversations(tx, identity, candidates)) {
    try {
      const { binding, index } = await options.conversationIn(tx, candidate.conversationId)
      if (binding.instanceId !== tx.instanceId || binding.mainId !== candidate.mainId || index.mainId !== candidate.mainId
        || binding.conversationId !== candidate.conversationId || index.conversationId !== candidate.conversationId) continue
      const { title } = await conversationView(tx, index, identity)
      origins.set(index.mainId, { ...index, title: text(title) })
    } catch (error) {
      if (!(error instanceof CoreError) || !['NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) throw error
    }
  }
  return origins
}

type Ticket = NonNullable<Awaited<ReturnType<typeof boardTicket>>>
type Facts = Awaited<ReturnType<typeof boardFacts>>

const workerOrder = ['decision', 'review', 'running', 'queued', 'internal', 'ended', 'unknown'] as const
type WorkerGroup = typeof workerOrder[number]
export interface WorkerRow {
  id: string
  title: string
  work: NonNullable<Row['work']> & { assignmentId?: string }
  group: WorkerGroup
  status: Facts['status']
  reason?: string
  result?: NonNullable<Row['result']>
  createdAt: number
}

function workerGroup({ status, reason }: Facts, decisions: Decision[], result: Row['result']): WorkerGroup {
  if (decisions.length) return 'decision'
  if (result) return 'review'
  if (status === 'reported' || status === 'ended' || status === 'failed' || status === 'stopped') return 'ended'
  if (reason === 'slot-queued' || reason === 'slot-priority-waiting' || status === 'assigned' || status === 'accepted') return 'queued'
  if (status === 'running' && reason === 'worker-running') return 'running'
  if (status === 'blocked' || status === 'paused' || status === 'stopping' || reason === 'worker-background') return 'internal'
  return 'unknown'
}

function accessFor(work: Ticket, options: CollaborationOverviewOptions): BoardAccess {
  const { actorId, sourceInstanceId } = options
  const { trigger } = work
  return { actorId, sourceInstanceId, writable: false, canAnswer: false, deliveries: {
    async list(tx, ticketId) {
      if (!trigger) return []
      const rows = await options.deliveries.list(tx, ticketId)
      const latest = new Map(rows.filter(row => row.instanceId === tx.instanceId && row.ticketId === ticketId)
        .map(row => [JSON.stringify([row.effectId ?? row.id, row.effectGeneration]), row]))
      return [...latest.values()].filter(row => row.destination?.sourceInstanceId === trigger.source.sourceInstanceId
        && row.destination.actorId === trigger.source.actorId && row.destination.threadId === trigger.threadId)
    },
  } }
}

// boardFacts verifies the active report and direction. A confirmation applies only to the exact content and reader.
async function pendingResult(tx: AsyncTx, brief: MainWorkBrief, work: Ticket, facts: Facts, personal: ResultReviewAccess['personal']) {
  const { ticketId, directionVersion, reportId } = facts
  if (!ticketId || !directionVersion || !reportId || work.receipt?.status !== 'accepted' || work.ticket?.constraint) return
  const report = await tx.get<ReadyReport>('report', ticketId)
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  if (report?.id !== reportId || report.ticketId !== ticketId || report.directionVersion !== directionVersion
    || !assignment || assignment.state === 'stopping' || report.assignmentId !== assignment.id || report.sessionId !== assignment.sessionId) return
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
  if (head) {
    const stop = await tx.get<StopState>('stop-state', head.stopId)
    if (stop?.resumedAt === undefined || stop.id !== head.stopId || stop.ticketId !== ticketId || stop.instanceId !== tx.instanceId) return
  }
  const resultVersion = resultReviewVersion(report)
  if (personal) {
    const version: ResultReviewVersion = { instanceId: tx.instanceId, workBriefId: brief.id, workItemId: facts.id,
      ticketId, directionVersion, reportId, resultVersion }
    const saved = await personal.read(tx, version)
    if (saved?.userId === personal.userId && Number.isSafeInteger(saved.confirmedAt)
      && (Object.keys(version) as (keyof ResultReviewVersion)[]).every(key => saved[key] === version[key])) return
  }
  return { reportId, resultVersion, createdAt: report.createdAt }
}

async function pendingApprovals(tx: AsyncTx, options: CollaborationOverviewOptions) {
  const pending = new Map<string, OperationApproval>()
  if (options.clientId !== undefined) return pending
  // The authorized policy list evaluates staleness. Recheck its exact pending identity in this read transaction.
  for (const item of options.approvals ?? []) {
    if (item.status !== 'pending' || item.stale !== false) continue
    const stored = await tx.get<OperationApproval>('operation-policy', `approval:${item.id}`)
    if (stored?.status !== 'pending' || stored.id !== item.id || stored.fingerprint !== item.fingerprint
      || stored.policyRevision !== item.policyRevision || stored.operationId !== item.operationId
      || await tx.get<string>('operation-policy', `exact:${item.operationId}`) !== item.id) continue
    pending.set(stored.id, stored)
  }
  return pending
}

function approvalDecision(approval: OperationApproval): Decision {
  return { kind: 'approval', id: `approval:${approval.id}`, approvalId: approval.id,
    title: text(approval.request.action), createdAt: approval.createdAt }
}

async function decisionsFor(tx: AsyncTx, facts: Facts, projectId: string | undefined, approvals: Map<string, OperationApproval>) {
  const decisions: Decision[] = []
  const question = facts.question
  if (question && Number.isSafeInteger(question.attention.version) && question.attention.version > 0) {
    const { attention, assignment } = question
    const saved = await tx.get<Attention>('attention', attention.id)
    if (saved && saved.sequence === attention.version) decisions.push({ kind: 'question', id: `question:${attention.id}`,
      title: text(attention.question), createdAt: saved.createdAt, attentionId: attention.id,
      attentionVersion: attention.version, assignmentId: assignment.id })
  }
  for (const approval of approvals.values()) {
    const request = approval.request
    if (!request.workItemId && !request.ticketId || request.workItemId && request.workItemId !== facts.id
      || request.ticketId && request.ticketId !== facts.ticketId || request.projectId && request.projectId !== projectId
      || request.generation && request.generation !== facts.generation || request.deviceId && request.deviceId !== facts.deviceId) continue
    if (request.assignmentId) {
      const assignment = facts.ticketId && await tx.get<Assignment>('assignment', facts.ticketId)
      if (!assignment || assignment.id !== request.assignmentId || assignment.ticketId !== facts.ticketId
        || assignment.generation !== facts.generation) continue
    }
    decisions.push(approvalDecision(approval))
    approvals.delete(approval.id)
  }
  return decisions.sort(oldest)
}

const normalWait = new Set(['slot-queued', 'slot-priority-waiting', 'setup-pending', 'context-rollover', 'followup-pending', 'worker-background'])

async function workRows(tx: AsyncTx, options: CollaborationOverviewOptions, origins: Map<string, MainConversationIndex>,
  scope: Scope, current: MainConversationIndex | undefined) {
  const rows: Row[] = []
  const workers: WorkerRow[] = []
  const seen = new Set<string>()
  const approvals = await pendingApprovals(tx, options)
  for await (const { id, value: brief } of records<MainWorkBrief>(tx, 'work-brief')) {
    const origin = origins.get(brief.mainId)
    if (!origin || scope === 'conversation' && origin !== current || brief.id !== id || brief.instanceId !== tx.instanceId
      || brief.workspace && brief.workspace.instanceId !== tx.instanceId || brief.authorization && (
        brief.authorization.kind !== 'authorized-main-actor' || brief.authorization.actorId !== options.actorId
        || brief.authorization.sourceInstanceId !== options.sourceInstanceId)) continue
    const link = brief.mainSessionId && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
    if (link && (link.sessionId !== brief.mainSessionId || link.mainId !== origin.mainId || link.conversationId !== origin.conversationId)) continue
    const split = await tx.get<MainWorkSplit>('work-split', id)
    if (split && (split.workBriefId !== id || brief.sourceEventId && split.sourceEventId !== brief.sourceEventId)) continue
    for (const itemId of split?.itemIds ?? [id]) {
      if (seen.has(itemId)) continue
      const item = split && await tx.get<MainWorkItem>('work-item', itemId)
      if (split && (!item || item.id !== itemId || item.workBriefId !== id || item.sourceEventId !== split.sourceEventId)) continue
      const work = await boardTicket(tx, id, itemId, options.canReadTicket)
      if (!work || !brief.authorization && !work.trigger) continue
      const { trigger } = work
      if (trigger && (brief.sourceEventId && trigger.eventId && trigger.eventId !== brief.sourceEventId
        || brief.authorization && (trigger.source.actorId !== brief.authorization.actorId
          || trigger.source.sourceInstanceId !== brief.authorization.sourceInstanceId))) continue
      const project = brief.workspace ?? trigger?.workspace
      if (project && project.instanceId !== tx.instanceId || scope === 'project' && project?.projectId !== current?.projectId) continue
      seen.add(itemId)
      const facts = await boardFacts(tx, brief, itemId, work, accessFor(work, options))
      const { status, reason, ticketId, directionVersion, generation } = facts
      const ended = ['ended', 'rejected', 'stopped'].includes(status)
      const decisions = ended ? [] : await decisionsFor(tx, facts, project?.projectId, approvals)
      const result = ended ? undefined : await pendingResult(tx, brief, work, facts, options.personal)
      const address = { instanceId: tx.instanceId, mainId: origin.mainId, conversationId: origin.conversationId, workBriefId: id,
        workItemId: itemId, ticketId, directionVersion, generation }
      const title = text(item?.goal ?? brief.goal)
      if (scope === 'conversation' && ticketId && work.receipt?.status === 'accepted') {
        // Only the current assignment may identify an execution. Activity can still refer to a replaced generation.
        const assignment = generation && await tx.get<Assignment>('assignment', ticketId)
        const assignmentId = assignment && assignment.ticketId === ticketId && assignment.generation === generation && assignment.id
        workers.push({ id: itemId, title, work: { ...address, ...(assignmentId ? { assignmentId } : {}) },
          group: workerGroup(facts, decisions, result), status, ...(reason ? { reason } : {}), ...(result ? { result } : {}),
          createdAt: facts.observedAt ?? item?.createdAt ?? brief.createdAt ?? 0 })
      }
      if (ended) continue
      const blocked = ['failed', 'unknown', 'unconfirmed', 'paused'].includes(status)
        || status === 'blocked' && !normalWait.has(reason ?? '') || status === 'waiting' && !decisions.length
      if (status === 'reported' && !result && !decisions.length) continue
      const section = decisions.length ? 'decisions' : result ? 'review' : blocked ? 'blocked' : 'active'
      rows.push({ id: `work:${itemId}`, section, title, decisions, blocked,
        createdAt: decisions[0]?.createdAt ?? result?.createdAt ?? item?.createdAt ?? brief.createdAt ?? 0,
        work: address, conversationTitle: origin.title,
        ...(project?.projectName ? { projectName: text(project.projectName) } : {}), ...(result ? { result } : {}),
        ...(facts.delivery === 'unknown' || facts.delivery === 'dropped' ? { delivery: facts.delivery } : {}),
        ...(facts.evidence ? { evidence: text(facts.evidence) } : {}), running: status === 'running' })
    }
  }
  for (const approval of approvals.values()) {
    const request = approval.request
    if (request.workItemId || request.ticketId || request.assignmentId || request.generation || scope === 'conversation'
      || scope === 'project' && request.projectId !== current?.projectId) continue
    const decision = approvalDecision(approval)
    rows.push({ id: decision.id, section: 'decisions', title: decision.title, createdAt: approval.createdAt, decisions: [decision] })
  }
  return { rows, workers }
}

async function preparations(tx: AsyncTx, notices: readonly ProactiveRun[], now: number) {
  const rows: Row[] = []
  const rules = await tx.get<{ revision: number; rules: ProactiveRule[] }>('proactive-rule', 'proactive-rules')
  if (!rules) return rows
  const visible = new Set(rules.rules.filter(rule => rule.enabled && rule.communication === 'notify').map(rule => rule.id))
  // Only the notices service can resolve the current authorized source of a merged incident.
  const recent = new Set(await tx.get<string[]>('proactive-notice', 'recent'))
  for (const notice of notices) {
    const { id } = notice
    if (!recent.delete(id) || notice.instanceId !== tx.instanceId || !notice.sourceInstanceId || notice.communication !== 'notify'
      || notice.state !== 'prepared' || notice.ruleRevision !== rules.revision) continue
    const run = await tx.get<ProactiveRun>('proactive-run', id)
    if (!run || run.id !== id || run.instanceId !== tx.instanceId || run.state !== 'prepared' || run.authorization
      || run.ruleId !== notice.ruleId || run.createdAt !== notice.createdAt
      || !visible.has(run.ruleId) || run.ruleRevision !== rules.revision || run.communication !== 'notify'
      || run.cleanedAt !== undefined || run.expiresAt !== undefined && run.expiresAt <= now) continue
    rows.push({ id: `preparation:${id}`, section: 'preparations', title: text(notice.summary ?? ''), runId: id,
      createdAt: run.createdAt, decisions: [] })
  }
  return rows
}

function readOffset(after: string, digest: string) {
  let value: { digest: string; offset: number }
  try { value = JSON.parse(Buffer.from(after, 'base64url').toString('utf8')) } catch { throw invalid() }
  if (value?.digest !== digest || !Number.isSafeInteger(value.offset) || value.offset < 1) throw stale()
  return value.offset
}

function pageWindow(sorted: Row[] | WorkerRow[], id: Section | 'workers', request: CollaborationOverviewRequest, identity: string) {
  const digest = createHash('sha256').update(JSON.stringify([identity, id, sorted])).digest('hex')
  const offset = request.after ? readOffset(request.after, digest) : 0
  const limit = request.limit ?? 4
  const next = (total: number) => {
    if (offset && offset >= total) throw stale()
    return total > offset + limit ? { cursor: Buffer.from(JSON.stringify({ digest, offset: offset + limit })).toString('base64url') } : {}
  }
  return { offset, limit, next }
}

function workerPage(workers: WorkerRow[], request: CollaborationOverviewRequest, identity: string) {
  const counts = { decision: 0, review: 0, running: 0, queued: 0, internal: 0, ended: 0, unknown: 0 }
  for (const row of workers) counts[row.group]++
  workers.sort((a, b) => workerOrder.indexOf(a.group) - workerOrder.indexOf(b.group)
    || (a.group === 'ended' ? oldest(b, a) : oldest(a, b)))
  const { offset, limit, next } = pageWindow(workers, 'workers', request, identity)
  return { counts, items: workers.slice(offset, offset + limit), ...next(workers.length) }
}

function page(rows: Row[], id: Section, request: CollaborationOverviewRequest, identity: string) {
  const sorted = rows.filter(row => row.section === id).sort(id === 'review' ? (a, b) => oldest(b, a) : oldest)
  const { offset, limit, next } = pageWindow(sorted, id, request, identity)
  const items: Row[] = []
  // Questions count against the page budget even when they share one work item.
  let index = 0
  for (const row of sorted) {
    const start = index
    index += Math.max(1, row.decisions.length)
    if (index <= offset || start >= offset + limit) continue
    items.push({ ...row, decisions: row.decisions.slice(Math.max(0, offset - start), offset + limit - start) })
  }
  return { id, total: sorted.length, items, ...next(index) }
}

export async function readCollaborationOverview(request: CollaborationOverviewRequest, options: CollaborationOverviewOptions) {
  if (!request || request.scope !== undefined && !['conversation', 'project', 'all'].includes(request.scope)
    || request.section === 'workers' && request.scope !== 'conversation'
    || request.section !== undefined && request.section !== 'workers' && !sections.includes(request.section)
    || request.after !== undefined && (!request.section || typeof request.after !== 'string' || !request.after || request.after.length > 512)
    || request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 20)) throw invalid()
  identifier(request.instanceId, 'instanceId')
  if (request.conversationId !== undefined) identifier(request.conversationId, 'conversationId')
  const { actorId, clientId, sourceInstanceId, personal } = options
  return options.storage.transaction(request.instanceId, async tx => {
    const identity = await navigationScope(tx, actorId, clientId)
    const origins = await conversations(tx, identity, options)
    const available = [...origins.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.conversationId.localeCompare(b.conversationId))
    const recentConversationId = available[0]?.conversationId
    const conversationId = request.conversationId ?? recentConversationId ?? 'main'
    const current = available.find(origin => origin.conversationId === conversationId)
    if (request.conversationId && !current && request.scope !== 'all') throw new CoreError('NOT_FOUND', 'This conversation is unavailable.')
    const scope = request.scope === 'all' ? 'all' : request.scope === 'conversation' || !current?.projectId ? 'conversation' : 'project'
    const position = (await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0
    const { rows, workers } = await workRows(tx, options, origins, scope, current)
    if (scope === 'all' && options.preparations?.length) rows.push(...await preparations(tx, options.preparations, options.now?.() ?? Date.now()))
    const filter = JSON.stringify([identity, sourceInstanceId, personal?.userId, conversationId, current?.mainId, current?.projectId, scope])
    const includeWorkers = scope === 'conversation' && (!request.section || request.section === 'workers')
    const selected = request.section === 'workers' ? [] : request.section ? [request.section] : sections
    const pages = selected.map(id => page(rows, id, request, filter)).filter(value => value.total)
    if (identity !== await navigationScope(tx, actorId, clientId)) throw stale()
    const counts = { workItems: rows.filter(row => row.work).length,
      questions: rows.reduce((count, row) => count + row.decisions.length, 0),
      resultVersions: rows.filter(row => row.result).length,
      runningWorkers: new Set(rows.filter(row => row.running).map(row => JSON.stringify([row.work?.ticketId, row.work?.generation]))).size }
    return { instanceId: tx.instanceId, conversationId, scope, hasProject: Boolean(current?.projectId),
      ...(current?.projectId ? { projectId: current.projectId } : {}), ...(recentConversationId ? { recentConversationId } : {}),
      position, counts, sections: pages, ...(includeWorkers ? { workers: workerPage(workers, request, filter) } : {}) }
  })
}
