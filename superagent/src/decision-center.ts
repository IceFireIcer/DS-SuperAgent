import { createHash } from 'node:crypto'
import { localReviewNotice, requiresLocalReview, type Attention } from './attention.js'
import type { ClientIdentity } from './client-access.js'
import { redactObservationText } from './context-observations.js'
import { conversationCollectionsIn } from './conversation-organization.js'
import type { Assignment, ReadyReport, StopState } from './execution.js'
import type { MainSessionLink } from './main-conversation.js'
import { conversationView, navigationScope, type MainConversationIndex } from './main-navigation.js'
import { checkQuestionIn, projectQuestionAccess } from './main-questions.js'
import { CoreError, identifier, type Work } from './model.js'
import type { OperationApproval, OperationContext, OperationDecision } from './operation-approval.js'
import { operationForQuestionIn } from './operation-receipts.js'
import { resultReviewVersion, type ResultReviewAccess, type ResultReviewVersion } from './result-review.js'
import type { AsyncTx } from './storage.js'
import { currentSupervisionProposalIn, otherMainSupervisionIn, supervisionGrantedIn } from './supervision-diagnostics.js'
import type { SupervisorProposal } from './supervisor.js'
import type { readWorkBoard } from './work-board.js'
import { boardFacts, boardTicket } from './work-board-facts.js'
import { supervisionWorkAvailableIn, workPausedIn } from './work-control.js'
import type { MainWorkBrief, MainWorkItem, MainWorkSplit, MainWorkUpdate } from './work-delegation.js'

const kinds = ['question', 'approval', 'supervision', 'review'] as const
const updates = ['failure', 'completion', 'information'] as const
export type DecisionKind = typeof kinds[number]

export interface DecisionNotice {
  instanceId: string
  audience: string
  focusId: string
  revision: string
  key: string
  kind: DecisionKind | typeof updates[number]
}

export type DecisionNoticeStatus = 'current' | 'resolved' | 'expired' | 'archived' | 'unavailable'

export interface DecisionCenterRequest {
  instanceId: string
  kind?: DecisionKind
  after?: string
  limit?: number
  focusId?: string
  notices?: true
  notice?: DecisionNotice
}

type ListedApproval = OperationApproval & { stale?: boolean; decision?: OperationDecision; reason?: string }
export type DecisionCenterOptions = Parameters<typeof readWorkBoard>[1] & {
  client?: ClientIdentity | undefined
  approvals?: readonly ListedApproval[] | undefined
  proposals?: readonly SupervisorProposal[] | undefined
  personal?: ResultReviewAccess['personal']
}

type Link = { workBriefId: string; workItemId?: string; ticketId?: string }
type Facts = Awaited<ReturnType<typeof boardFacts>>
type Question = NonNullable<Facts['question']>
type Origin = {
  conversationTitle: string
  projectName?: string
  goal: string
  work: {
    instanceId: string; conversationId: string; mainId: string; workBriefId: string; workItemId: string
    ticketId: string; directionVersion: number; generation?: string
  }
}
export type DecisionCenterItem = {
  id: string
  createdAt: number
  revision: string
} & (
  | Origin & { kind: 'question'; question?: Question; title: string; incomplete?: boolean; operation?: ReturnType<typeof operationScope> }
  | Partial<Origin> & { kind: 'approval'; approvalId: string; fingerprint: string; policyRevision: string
      operation: ReturnType<typeof operationScope>; parameterDigest: string; reason?: string }
  | Origin & { kind: 'supervision'; proposalId: string; fingerprint: string; version: string; assignmentId: string; action: 'pause' | 'correct'
      reason: string; recommendation: string; impact: string; evidence?: string }
  | Origin & { kind: 'review'; reportId: string; resultVersion: string }
)
type Item = DecisionCenterItem
export type DecisionResolution = { status: 'archived' | 'answered' | 'expired' | 'confirmed' | 'deciding' | 'approved' | 'rejected' | 'denied' | 'used' | 'revoked' | 'action-failed' | 'unavailable'
  title?: string; answerText?: string; answeredAt?: number }
type Resolution = DecisionResolution

const invalid = () => new CoreError('INVALID_INPUT', 'Check the decision filter and page size.')
const stale = () => new CoreError('WORK_VERSION_CHANGED', 'The pending decisions have changed. Refresh the list.')
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('base64url')
const clean = (value: unknown) => typeof value === 'string' ? redactObservationText(value).trim() : ''

const noticeFields = ['instanceId', 'audience', 'focusId', 'revision', 'key', 'kind'] as const
function checkNotice(notice: DecisionNotice) {
  if (!notice || typeof notice !== 'object' || Array.isArray(notice) || ![...kinds, ...updates].includes(notice.kind)
    || Object.keys(notice).length !== noticeFields.length) throw invalid()
  for (const field of noticeFields) {
    if (!Object.hasOwn(notice, field)) throw invalid()
    identifier(notice[field], field)
  }
}

function noticeKey(notice: Omit<DecisionNotice, 'key'>, work?: Link) {
  const address = work && [work.workBriefId, work.workItemId ?? work.workBriefId, work.ticketId]
  return digest([notice.instanceId, notice.audience, address, notice.kind, notice.focusId, notice.revision])
}

function noticeFor(instanceId: string, audience: string, item: Item): DecisionNotice {
  const notice = { instanceId, audience, focusId: item.id, revision: item.revision, kind: item.kind }
  return { ...notice, key: noticeKey(notice, item.work) }
}

async function* records<T>(tx: AsyncTx, kind: 'main-conversation' | 'ticket' | 'intent' | 'work-ticket') {
  let after: string | undefined
  do {
    const page = await tx.scan<T>(kind, { limit: 100, ...(after ? { after } : {}) })
    yield* page.items
    after = page.cursor
  } while (after)
}

async function visibleConversations(tx: AsyncTx, scope: string, options: DecisionCenterOptions, includeArchived: boolean, mainId?: string) {
  const removed = await conversationCollectionsIn(tx, scope)
  const origins = new Map<string, MainConversationIndex>()
  const archived = new Set<string>()
  for await (const { id, value } of records<MainConversationIndex>(tx, 'main-conversation')) {
    if (value.conversationId !== id || mainId !== undefined && value.mainId !== mainId) continue
    const collection = removed.get(value.mainId)
    if (collection && !(includeArchived && collection === 'archived')) continue
    try {
      const { index, binding } = await options.conversationIn(tx, id)
      if (binding.instanceId !== tx.instanceId || binding.mainId !== value.mainId || index.mainId !== value.mainId
        || index.conversationId !== id || (binding.conversationId ?? 'main') !== id) continue
      const { title } = await conversationView(tx, index, scope)
      origins.set(index.mainId, { ...index, title: clean(title) })
      if (collection === 'archived') archived.add(index.mainId)
    } catch (error) {
      if (!(error instanceof CoreError) || !['NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) throw error
    }
  }
  return { origins, archived }
}

async function resolveWork(tx: AsyncTx, ticketId: string, link: Link, origins: Map<string, MainConversationIndex>,
  options: DecisionCenterOptions) {
  const { workBriefId, workItemId = workBriefId } = link
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (!brief || brief.id !== workBriefId || brief.instanceId !== tx.instanceId || brief.authorization && (
    brief.authorization.kind !== 'authorized-main-actor' || brief.authorization.actorId !== options.actorId
    || brief.authorization.sourceInstanceId !== options.sourceInstanceId)) return
  const conversation = origins.get(brief.mainId)
  if (!conversation) return
  const { mainId, conversationId } = conversation
  const session = brief.mainSessionId && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  if (session && (session.sessionId !== brief.mainSessionId || session.mainId !== mainId || session.conversationId !== conversationId)) return
  const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
  const item = split && await tx.get<MainWorkItem>('work-item', workItemId)
  if (split ? split.workBriefId !== workBriefId || !split.itemIds.includes(workItemId) || item?.id !== workItemId
    || item.workBriefId !== workBriefId || item.sourceEventId !== split.sourceEventId
    || brief.sourceEventId && brief.sourceEventId !== split.sourceEventId : workItemId !== workBriefId) return
  const work = await boardTicket(tx, workBriefId, workItemId, options.canReadTicket)
  if (!work?.trigger || work.ticket?.id !== ticketId || work.receipt?.status !== 'accepted') return
  const { trigger, ticket } = work
  if (brief.sourceEventId && trigger.eventId && trigger.eventId !== brief.sourceEventId || brief.authorization && (
    trigger.source.actorId !== options.actorId || trigger.source.sourceInstanceId !== options.sourceInstanceId)) return
  const workspace = brief.workspace ?? trigger.workspace
  if (workspace && workspace.instanceId !== tx.instanceId) return
  const facts = await boardFacts(tx, brief, workItemId, work, {
    actorId: options.actorId, sourceInstanceId: options.sourceInstanceId, writable: true,
    canAnswer: !options.clientId?.startsWith('phone:') && options.canAnswer !== false,
    deliveries: { list: async () => [] },
  })
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
  const stop = head && await tx.get<StopState>('stop-state', head.stopId)
  const stopped = head && (stop?.resumedAt === undefined || stop.id !== head.stopId || stop.ticketId !== ticketId
    || stop.instanceId !== tx.instanceId) || ['stopped', 'stopping'].includes(facts.status)
  const origin: Origin = { conversationTitle: conversation.title, goal: clean(item?.goal ?? brief.goal ?? ''),
    ...(workspace?.projectName ? { projectName: clean(workspace.projectName) } : {}),
    work: { instanceId: tx.instanceId, mainId, conversationId, workBriefId, workItemId, ticketId,
      directionVersion: ticket.directionVersion ?? 1, ...(facts.generation ? { generation: facts.generation } : {}) } }
  return { origin, workspace, assignment, ticket, facts, stopped, actorId: options.actorId, sourceInstanceId: trigger.source.sourceInstanceId,
    localActor: (trigger.source.kind ?? 'desktop') === 'desktop' && trigger.source.actorId === options.actorId
      && trigger.source.sourceInstanceId === options.sourceInstanceId }
}

type Target = NonNullable<Awaited<ReturnType<typeof resolveWork>>>

async function workNotice(tx: AsyncTx, target: Target, audience: string): Promise<DecisionNotice | undefined> {
  const { ticket, origin: { work }, facts, stopped } = target
  if (stopped || ticket.constraint || facts.reportId) return
  const update = await tx.get<MainWorkUpdate>('work-update-head', work.workItemId)
  const valid = update && update.ticketId === ticket.id && update.workBriefId === work.workBriefId
    && (update.workItemId ?? update.workBriefId) === work.workItemId
  const kind = facts.status === 'failed' ? 'failure' : facts.status === 'ended' ? 'completion'
    : facts.status === 'running' && valid && update.status === 'running' ? 'information' : undefined
  if (!kind) return
  const focusId = kind + ':' + digest([work.workBriefId, work.workItemId, ticket.id])
  const revision = digest([work.directionVersion, work.generation, facts.reason, facts.observedAt, valid ? update.id : undefined])
  const notice = { instanceId: tx.instanceId, audience, kind, focusId, revision } as const
  return { ...notice, key: noticeKey(notice, work) }
}

// Expose the exact public operation scope, never invocation parameters, rules or tool output.
function operationScope(request: OperationContext) {
  const { operationId, action, resource, capability, risk, workspaceId, projectId, workItemId, ticketId,
    deviceId, assignmentId, generation } = request
  return { operationId, action, resource, capability, risk, workspaceId, projectId, workItemId, ticketId,
    deviceId, assignmentId, generation }
}

function questionResult(old: Attention, remote: boolean): Resolution {
  if (remote && requiresLocalReview(old)) return { status: old.status === 'answered' ? 'answered' : 'expired', title: localReviewNotice }
  const title = clean(old.question)
  if (old.status !== 'answered') return { status: 'expired', title }
  return { status: 'answered', title, ...(old.answerText ? { answerText: clean(old.answerText) } : {}),
    ...(old.answeredAt ? { answeredAt: old.answeredAt } : {}) }
}

async function pendingQuestion(tx: AsyncTx, target: Target, options: DecisionCenterOptions): Promise<Item | undefined> {
  const { ticket, origin, facts, assignment } = target
  const { constraint } = ticket
  if (ticket.state !== 'open' || target.stopped || constraint?.kind !== 'waiting-human') return
  const attentionId = constraint.attentionId
  const head = await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticket.id]))
  if (head && attentionId && head.attentionId !== attentionId) return
  const saved = attentionId ? await tx.get<Attention>('attention', attentionId) : undefined
  if (saved && (saved.id !== attentionId || saved.ticketId !== ticket.id || saved.instanceId !== tx.instanceId
    || saved.status !== 'waiting' || (saved.directionVersion ?? 1) !== origin.work.directionVersion
    || assignment && (assignment.ticketId !== ticket.id || assignment.id !== saved.assignmentId || assignment.sessionId !== saved.sessionId))) return
  const title = options.client && saved && requiresLocalReview(saved) ? localReviewNotice : clean(saved?.question) || clean(constraint.reason)
  if (!title) return
  const id = attentionId ? `question:${attentionId}` : `missing:${digest(origin.work)}`
  const revision = digest([id, saved?.sequence, saved?.assignmentId, saved?.sessionId, saved?.requestedPathGrants, origin.work,
    title, saved?.options, saved?.freeText, saved?.view, saved?.destination])
  const base = { ...origin, id, revision, kind: 'question' as const, title, createdAt: saved?.createdAt ?? 0 }
  const question = facts.question
  if (!saved || !head || !question || !Number.isSafeInteger(saved.sequence) || saved.sequence < 1 || !Array.isArray(saved.options)
    || saved.options.some(option => typeof option !== 'string' || !option.trim())
    || !saved.view && saved.freeText === false && !saved.options.length
    || !saved.destination?.actorId || !saved.destination.sourceInstanceId) return { ...base, incomplete: true }
  try {
    await checkQuestionIn(tx, { ...origin.work, attentionId: saved.id, attentionVersion: saved.sequence }, options.client, 'read')
  } catch (error) {
    if (!(error instanceof CoreError) || !['NOT_FOUND', 'ATTENTION_STALE'].includes(error.code)) throw error
    return { ...base, incomplete: true }
  }
  const external = await operationForQuestionIn(tx, saved.id)
  if (external && (external.ticketId !== ticket.id || external.state !== 'unknown'
    || external.generation && external.generation !== facts.generation)) return
  const attention = question.attention
  attention.question = title
  if (attention.reason) attention.reason = clean(attention.reason)
  if (attention.impact) attention.impact = clean(attention.impact)
  if (attention.evidence) attention.evidence = clean(attention.evidence)
  const grantsRequested = saved.requestedPathGrants
  if (grantsRequested && (!Array.isArray(grantsRequested) || grantsRequested.some(grant => !grant?.path
    || !Array.isArray(grant.operations) || !grant.operations.length || grant.operations.some(operation => typeof operation !== 'string')))) {
    return { ...base, incomplete: true }
  }
  if (saved.requestedPathGrants?.length) {
    const grants = saved.requestedPathGrants.map(grant => `${grant.path} · ${grant.operations.join(', ')}`)
    attention.impact = [attention.impact, ...grants].filter(Boolean).join('\n')
  }
  return { ...base, question, ...(external && !options.clientId ? { operation: operationScope(external.request) } : {}) }
}

function matchesOperation(request: OperationContext, target: Target) {
  const { origin: { work }, workspace, assignment, facts } = target
  return (!request.ticketId || request.ticketId === work.ticketId) && (!request.workItemId || request.workItemId === work.workItemId)
    && (!request.projectId || request.projectId === workspace?.projectId) && (!request.workspaceId || request.workspaceId === workspace?.workspaceId)
    && (!request.deviceId || request.deviceId === facts.deviceId) && (!request.generation || request.generation === facts.generation)
    && (!request.assignmentId || assignment?.id === request.assignmentId && assignment.ticketId === work.ticketId && !!facts.generation)
}

function approvalTitle(request: Pick<OperationContext, 'action' | 'resource'>) {
  return [clean(request.action), clean(request.resource)].filter(Boolean).join(' · ')
}

async function approvalItem(tx: AsyncTx, listed: ListedApproval, target?: Target, archived = false): Promise<Item | Resolution | undefined> {
  const stored = await tx.get<OperationApproval>('operation-policy', `approval:${listed.id}`)
  if (!stored || stored.id !== listed.id || stored.operationId !== listed.operationId || stored.fingerprint !== listed.fingerprint
    || stored.policyRevision !== listed.policyRevision || stored.parameterDigest !== listed.parameterDigest) return
  const { request, fingerprint, policyRevision, parameterDigest, createdAt } = stored
  if (target ? !matchesOperation(request, target) : request.ticketId || request.workItemId || request.generation || request.assignmentId) return
  if (stored.status !== 'pending') return { status: stored.status === 'blocked' ? 'expired' : stored.status,
    ...(archived ? { title: approvalTitle(request) } : {}) }
  if (listed.status !== 'pending' || listed.stale !== false || listed.decision && listed.decision !== 'confirm'
    || target && (target.stopped || target.ticket.state !== 'open') || !policyRevision || !fingerprint
    || await tx.get<string>('operation-policy', `exact:${stored.operationId}`) !== stored.id) return
  const id = `approval:${stored.id}`
  return { ...target?.origin, kind: 'approval', id, approvalId: stored.id, createdAt, policyRevision, fingerprint,
    revision: digest([id, fingerprint, policyRevision, target?.origin.work]), operation: operationScope(request), parameterDigest,
    ...(listed.reason ? { reason: listed.reason } : {}) }
}

async function proposalItem(tx: AsyncTx, listed: SupervisorProposal, target: Target, archived = false): Promise<Item | Resolution | undefined> {
  const proposal = await tx.get<SupervisorProposal>('supervisor-proposal', JSON.stringify(['supervisor-proposal', listed.id]))
  const { origin, assignment, ticket } = target
  if (!proposal || proposal.id !== listed.id || proposal.ticketId !== ticket.id || proposal.instanceId !== tx.instanceId
    || proposal.fingerprint !== listed.fingerprint || !proposal.fingerprint || proposal.version !== listed.version) return
  const summary = archived ? { title: clean(proposal.recommendation) } : {}
  if (proposal.status !== 'proposed') return { status: proposal.action?.status === 'failed' ? 'action-failed' : proposal.status, ...summary }
  if (!target.localActor || !await supervisionGrantedIn(tx, target.sourceInstanceId, target.actorId)) return
  if (listed.status !== 'proposed' || target.stopped || target.facts.status !== 'running' || !assignment
    || await workPausedIn(tx, origin.work, target.sourceInstanceId)
    || !await currentSupervisionProposalIn(tx, proposal, ticket, assignment)
    || !await supervisionWorkAvailableIn(tx, assignment, target.actorId)) return { status: 'expired', ...summary }
  const { snapshot, assessment } = proposal.evidence
  const id = `supervision:${proposal.id}`
  return { ...origin, id, kind: 'supervision', revision: digest([id, proposal.version, proposal.fingerprint, assignment.id, origin.work]),
    version: proposal.version, assignmentId: assignment.id,
    proposalId: proposal.id, fingerprint: proposal.fingerprint, createdAt: proposal.createdAt, action: proposal.kind,
    reason: clean(assessment.reason), recommendation: clean(proposal.recommendation), impact: clean(proposal.impact.summary),
    ...(snapshot.lastReport?.evidence ? { evidence: clean(snapshot.lastReport.evidence).slice(0, 1024) } : {}) }
}

async function reportDecision(tx: AsyncTx, origin: Origin, report: ReadyReport, personal: ResultReviewAccess['personal']) {
  const { instanceId, workBriefId, workItemId, ticketId } = origin.work
  const { directionVersion } = report
  const resultVersion = resultReviewVersion(report)
  const version: ResultReviewVersion = { instanceId, workBriefId, workItemId, ticketId, directionVersion,
    reportId: report.id, resultVersion }
  const id = `review:${report.id}:${resultVersion}`
  const saved = await personal?.read(tx, version)
  if (saved && saved.userId === personal?.userId && Number.isSafeInteger(saved.confirmedAt)
    && (Object.keys(version) as (keyof ResultReviewVersion)[]).every(key => saved[key] === version[key])) {
    return { id, status: 'confirmed' as const }
  }
  return { ...origin, id, kind: 'review' as const, createdAt: report.createdAt, reportId: report.id, resultVersion, revision: digest(version) }
}

async function reviewItem(tx: AsyncTx, target: Target, personal: ResultReviewAccess['personal']) {
  const { origin, ticket, facts, stopped } = target
  if (!facts.reportId || stopped || ticket.constraint) return
  const report = await tx.get<ReadyReport>('report', ticket.id)
  if (report?.id !== facts.reportId || typeof report.result !== 'string') return
  return reportDecision(tx, origin, report, personal)
}

function page(rows: Item[], request: DecisionCenterRequest, identity: string, resolved?: Resolution) {
  const counts = { total: rows.length, question: 0, approval: 0, supervision: 0, review: 0 }
  for (const item of rows) counts[item.kind]++
  const filtered = rows.filter(item => !request.kind || item.kind === request.kind)
    .sort((left, right) => {
      if (left.kind === 'review' && right.kind === 'review') return right.createdAt - left.createdAt || left.id.localeCompare(right.id)
      if (left.kind === 'review' || right.kind === 'review') return left.kind === 'review' ? 1 : -1
      return left.createdAt - right.createdAt || left.id.localeCompare(right.id)
    })
  const limit = request.limit ?? 12
  const signature = digest([identity, request.kind, limit, filtered.map(item => item.revision)])
  const cursor = (offset: number) => `${signature}.${offset}`
  const index = filtered.findIndex(item => item.id === request.focusId)
  let offset = index < 0 ? 0 : Math.floor(index / limit) * limit
  if (request.after) {
    offset = Number(request.after.split('.')[1])
    if (request.after !== cursor(offset) || !Number.isSafeInteger(offset) || offset < 0 || offset % limit || offset >= filtered.length) throw stale()
  }
  return { counts, kind: request.kind ?? 'all', items: filtered.slice(offset, offset + limit), offset,
    ...(offset > 0 ? { previous: cursor(offset - limit) } : {}),
    ...(offset + limit < filtered.length ? { cursor: cursor(offset + limit) } : {}),
    ...(request.focusId && index < 0 ? { resolved: resolved ?? { status: 'unavailable' as const } } : {}) }
}

// Resolve the opaque address before opening any conversation or reading a question body.
async function noticeTarget(tx: AsyncTx, notice: DecisionNotice, scope: string, options: DecisionCenterOptions) {
  for await (const { id, value } of records<Link>(tx, 'work-ticket')) {
    if (value.ticketId !== undefined && value.ticketId !== id || noticeKey(notice, { ...value, ticketId: id }) !== notice.key) continue
    const brief = await tx.get<MainWorkBrief>('work-brief', value.workBriefId)
    if (!brief?.mainId || brief.instanceId !== tx.instanceId || brief.id !== value.workBriefId) return
    const { origins, archived } = await visibleConversations(tx, scope, options, true, brief.mainId)
    const target = await resolveWork(tx, id, value, origins, options)
    if (target) return { target, archived: archived.has(brief.mainId) }
    return
  }
}

async function noticeFact(tx: AsyncTx, notice: DecisionNotice, options: DecisionCenterOptions,
  match?: { target: Target; archived: boolean }): Promise<Item | Resolution | undefined> {
  const { focusId, kind } = notice
  const target = match?.target
  if (kind === 'approval') {
    const listed = options.approvals?.find(entry => 'approval:' + entry.id === focusId)
    if (!listed || !!target !== !!(listed.request.ticketId || listed.request.workItemId)) return
    return await approvalItem(tx, listed, target, match?.archived) ?? { status: 'expired' }
  }
  if (!target) return
  const { ticket, origin } = target
  if (kind === 'supervision') {
    const listed = options.proposals
    if (!listed) return
    let proposal = listed.find(entry => 'supervision:' + entry.id === focusId && entry.ticketId === ticket.id)
    if (!proposal && origin.work.conversationId !== 'main') {
      const [group] = await otherMainSupervisionIn(tx, listed, ticket.id)
      proposal = group?.proposals.find(entry => 'supervision:' + entry.id === focusId)
    }
    return proposal && proposalItem(tx, proposal, target, match?.archived)
  }
  if (kind === 'question') {
    const item = await pendingQuestion(tx, target, options)
    if (item?.id === focusId) return item
    if (!focusId.startsWith('question:')) return
    const old = await tx.get<Attention>('attention', focusId.slice('question:'.length))
    if (old?.instanceId === tx.instanceId && old.ticketId === ticket.id && 'question:' + old.id === focusId) return questionResult(old, !!options.client)
    return
  }
  const review = await reviewItem(tx, target, options.personal)
  if (review?.id === focusId) return review
  // A newer report can replace the current one after the original was confirmed.
  const reportId = focusId.slice('review:'.length, focusId.lastIndexOf(':'))
  if (!reportId || !focusId.startsWith('review:')) return
  const report = await tx.get<ReadyReport>('report-history', JSON.stringify(['report-history', ticket.id]) + ':' + reportId)
  if (report?.kind === 'ready' && report.id === reportId && report.ticketId === ticket.id && typeof report.result === 'string') {
    const previous = await reportDecision(tx, origin, report, options.personal)
    if (previous.id === focusId && 'status' in previous) return previous
  }
  return { status: 'expired' }
}

function archivedResolution(row: Item | Resolution, origin: Origin): Resolution {
  const goal = origin.goal || origin.conversationTitle
  if ('status' in row) {
    if (row.status === 'answered') return row
    return { status: row.status, title: row.title || goal }
  }
  let title = goal
  if (row.kind === 'question') title = row.title
  if (row.kind === 'approval') title = approvalTitle(row.operation)
  if (row.kind === 'supervision') title = row.recommendation || row.reason
  return { status: 'archived', title: title || goal }
}

async function noticePage(tx: AsyncTx, request: DecisionCenterRequest, notice: DecisionNotice, options: DecisionCenterOptions,
  scope: string, audience: string) {
  const closed = (noticeStatus: DecisionNoticeStatus, resolved?: Resolution) => ({ ...page([], request, audience, resolved), noticeStatus })
  if (notice.instanceId !== tx.instanceId || notice.audience !== audience || notice.focusId !== request.focusId
    || request.kind && notice.kind !== request.kind || options.client && ['approval', 'supervision'].includes(notice.kind)) {
    return closed('unavailable')
  }
  const standalone = notice.kind === 'approval' && notice.key === noticeKey(notice)
  const match = standalone ? undefined : await noticeTarget(tx, notice, scope, options)
  if (!standalone && !match) return closed('unavailable')
  if (match && updates.some(kind => kind === notice.kind)) {
    if (match.archived) return closed('archived', { status: 'archived' })
    const current = await workNotice(tx, match.target, audience)
    if (!current || current.key !== notice.key) return closed('expired', { status: 'expired' })
    return { ...page([], request, audience), noticeStatus: 'current' as const, noticeWork: match.target.origin.work }
  }
  const row = await noticeFact(tx, notice, options, match)
  if (!row) return closed('unavailable')
  if ('kind' in row && (row.kind !== notice.kind || row.id !== notice.focusId || row.revision !== notice.revision)) {
    return closed('expired', { status: 'expired' })
  }
  if (match?.archived) return closed('archived', archivedResolution(row, match.target.origin))
  if ('status' in row) return closed(row.status === 'expired' ? 'expired' : 'resolved', row)
  return { ...page([row], request, audience), noticeStatus: 'current' as const }
}

async function candidates(tx: AsyncTx, options: DecisionCenterOptions, origins: Map<string, MainConversationIndex>, focus?: string, notices = false) {
  const old = focus?.startsWith('question:') ? await tx.get<Attention>('attention', focus.slice('question:'.length)) : undefined
  const ids = new Set<string>()
  if (old?.ticketId && old.instanceId === tx.instanceId) ids.add(old.ticketId)
  // Scan only current state, then resolve the work and conversation for pending Tickets.
  for await (const { id, value } of records<Work['ticket']>(tx, 'ticket')) {
    if (value.id === id && (value.constraint?.kind === 'waiting-human' || notices && value.state === 'ended')) ids.add(id)
  }
  for await (const { id, value } of records<Work['intent']>(tx, 'intent')) {
    if (value.ticketId === id && (value.state === 'ready' || notices && ['worker-failed', 'worker-idle', 'worker-running'].includes(value.reason))) ids.add(id)
  }
  const approvals = new Map<string, ListedApproval[]>()
  const standalone: ListedApproval[] = []
  const proposals = new Map<string, SupervisorProposal[]>()
  if (!options.client) {
    for (const entry of options.approvals ?? []) {
      if (entry.status !== 'pending' && `approval:${entry.id}` !== focus) continue
      const { ticketId, workItemId } = entry.request
      if (!ticketId && !workItemId) { standalone.push(entry); continue }
      const link = !ticketId && workItemId ? await tx.get<Link>('work-item-ticket', workItemId) : undefined
      const id = ticketId ?? link?.ticketId
      if (!id) continue
      ids.add(id)
      const group = approvals.get(id) ?? []
      group.push(entry)
      approvals.set(id, group)
    }
    const listed = options.proposals
    const additional = listed && [...origins.values()].some(origin => origin.conversationId !== 'main')
      ? await otherMainSupervisionIn(tx, listed) : []
    const visible = additional.filter(({ target }) => origins.get(target.mainId)?.conversationId === target.conversationId)
    for (const proposal of [...(listed ?? []), ...visible.flatMap(group => group.proposals)]) {
      if (proposal.status !== 'proposed' && focus !== `supervision:${proposal.id}`) continue
      ids.add(proposal.ticketId)
      const group = proposals.get(proposal.ticketId) ?? []
      group.push(proposal)
      proposals.set(proposal.ticketId, group)
    }
  }
  return { ids, old, standalone, approvals, proposals }
}

export async function readDecisionCenter(request: DecisionCenterRequest, options: DecisionCenterOptions) {
  if (!request || Object.keys(request).some(key => !['instanceId', 'kind', 'limit', 'after', 'focusId', 'notices', 'notice'].includes(key))
    || request.notices !== undefined && request.notices !== true
    || request.notice !== undefined && (request.notices || request.focusId === undefined)
    || request.kind !== undefined && !kinds.includes(request.kind)
    || request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 25)
    || request.after !== undefined && (typeof request.after !== 'string' || !request.after || request.after.length > 128
      || request.focusId !== undefined)) throw invalid()
  identifier(request.instanceId, 'instanceId')
  if (request.focusId !== undefined) identifier(request.focusId, 'focusId')
  if (request.notice !== undefined) checkNotice(request.notice)
  const { actorId, clientId, client, personal } = options
  if (client?.id !== clientId) throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'The client identity does not match this request.')
  return options.storage.transaction(request.instanceId, async tx => {
    const scope = await navigationScope(tx, actorId, clientId)
    await projectQuestionAccess(tx, [], actorId, client)
    const audience = digest([scope, options.sourceInstanceId, actorId, clientId, client?.createdAt, personal?.userId])
    const result = request.notice ? await noticePage(tx, request, request.notice, options, scope, audience)
      : await decisionList(tx, request, options, scope, audience)
    await projectQuestionAccess(tx, result.items.map(item => item.kind === 'question' ? item.question : undefined), actorId, client)
    const position = (await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0
    if (scope !== await navigationScope(tx, actorId, clientId)) throw stale()
    return { instanceId: tx.instanceId, position, ...result }
  })
}

async function decisionList(tx: AsyncTx, request: DecisionCenterRequest, options: DecisionCenterOptions, scope: string, audience: string) {
  const { origins, archived } = await visibleConversations(tx, scope, options, !!request.notices)
  const items = new Map<string, Item>()
  const notices = new Map<string, DecisionNotice>()
  const focus = request.notices ? undefined : request.focusId
  const { ids, old, standalone, approvals, proposals } = await candidates(tx, options, origins, focus, request.notices)
  let resolved: Resolution | undefined
  function collect(id: string, row?: Item | Resolution, archivedWork = false) {
    if (!row) return
    if ('status' in row) {
      if (!archivedWork && id === focus) resolved = row
      return
    }
    if (request.notices) {
      const notice = noticeFor(tx.instanceId, audience, row)
      notices.set(notice.key, notice)
    } else if (!archivedWork) items.set(row.id, row)
  }
  for (const listed of standalone) collect(`approval:${listed.id}`, await approvalItem(tx, listed))
  for (const id of ids) {
    const link = await tx.get<Link>('work-ticket', id)
    if (!link || link.ticketId !== undefined && link.ticketId !== id) continue
    const target = await resolveWork(tx, id, link, origins, options)
    if (!target) continue
    const hidden = archived.has(target.origin.work.mainId)
    if (request.notices && !hidden) {
      const notice = await workNotice(tx, target, audience)
      if (notice) notices.set(notice.key, notice)
    }
    if (!hidden && old?.ticketId === id && old.instanceId === tx.instanceId && focus === `question:${old.id}`) {
      resolved = questionResult(old, !!options.client)
    }
    const question = await pendingQuestion(tx, target, options)
    if (question) collect(question.id, question, hidden)
    for (const listed of approvals.get(id) ?? []) collect(`approval:${listed.id}`, await approvalItem(tx, listed, target), hidden)
    for (const listed of proposals.get(id) ?? []) collect(`supervision:${listed.id}`, await proposalItem(tx, listed, target), hidden)
    const review = await reviewItem(tx, target, options.personal)
    if (review) collect(review.id, review, hidden)
  }
  if (request.notices) return { items: [], notices: { audience, items: [...notices.values()] } }
  return page([...items.values()], request, digest([scope, options.sourceInstanceId, options.personal?.userId]), resolved)
}
