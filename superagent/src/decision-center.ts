import { createHash } from 'node:crypto'
import type { Attention } from './attention.js'
import type { ClientIdentity } from './client-access.js'
import { redactObservationText } from './context-observations.js'
import { activeConversations } from './conversation-organization.js'
import type { Assignment, ReadyReport, StopState } from './execution.js'
import type { MainSessionLink } from './main-conversation.js'
import { conversationView, navigationScope, type MainConversationIndex } from './main-navigation.js'
import { checkQuestionIn, projectQuestionAccess } from './main-questions.js'
import { CoreError, identifier, type Work } from './model.js'
import type { OperationApproval, OperationContext, OperationDecision } from './operation-approval.js'
import { operationForQuestionIn } from './operation-receipts.js'
import { resultReviewVersion, type ResultReviewAccess, type ResultReviewVersion } from './result-review.js'
import type { AsyncTx } from './storage.js'
import { currentSupervisionProposalIn } from './supervision-diagnostics.js'
import type { SupervisorProposal } from './supervisor.js'
import type { readWorkBoard } from './work-board.js'
import { boardFacts, boardTicket } from './work-board-facts.js'
import { supervisionWorkAvailableIn } from './work-control.js'
import type { MainWorkBrief, MainWorkItem, MainWorkSplit } from './work-delegation.js'

const kinds = ['question', 'approval', 'supervision', 'review'] as const
export type DecisionKind = typeof kinds[number]

export interface DecisionCenterRequest {
  instanceId: string
  kind?: DecisionKind
  after?: string
  limit?: number
  focusId?: string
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
export type DecisionResolution = { status: 'answered' | 'expired' | 'confirmed' | 'deciding' | 'approved' | 'rejected' | 'denied' | 'used' | 'revoked' | 'action-failed' | 'unavailable'
  title?: string; answerText?: string; answeredAt?: number }
type Resolution = DecisionResolution

const invalid = () => new CoreError('INVALID_INPUT', 'Check the decision filter and page size.')
const stale = () => new CoreError('WORK_VERSION_CHANGED', 'The pending decisions have changed. Refresh the list.')
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('base64url')
const clean = (value: unknown) => typeof value === 'string' ? redactObservationText(value).trim() : ''

async function* records<T>(tx: AsyncTx, kind: 'main-conversation' | 'ticket' | 'intent') {
  let after: string | undefined
  do {
    const page = await tx.scan<T>(kind, { limit: 100, ...(after ? { after } : {}) })
    yield* page.items
    after = page.cursor
  } while (after)
}

async function visibleConversations(tx: AsyncTx, scope: string, options: DecisionCenterOptions) {
  const candidates = []
  for await (const { id, value } of records<MainConversationIndex>(tx, 'main-conversation')) {
    if (value.conversationId === id) candidates.push(value)
  }
  const origins = new Map<string, MainConversationIndex>()
  for (const candidate of await activeConversations(tx, scope, candidates)) {
    try {
      const { index, binding } = await options.conversationIn(tx, candidate.conversationId)
      if (binding.instanceId !== tx.instanceId || binding.mainId !== candidate.mainId || index.mainId !== candidate.mainId
        || index.conversationId !== candidate.conversationId || (binding.conversationId ?? 'main') !== index.conversationId) continue
      const { title } = await conversationView(tx, index, scope)
      origins.set(index.mainId, { ...index, title: clean(title) })
    } catch (error) {
      if (!(error instanceof CoreError) || !['NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) throw error
    }
  }
  return origins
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
  return { origin, workspace, assignment, ticket, facts, stopped, actorId: options.actorId }
}

type Target = NonNullable<Awaited<ReturnType<typeof resolveWork>>>

// Expose the exact public operation scope, never invocation parameters, rules or tool output.
function operationScope(request: OperationContext) {
  const { operationId, action, resource, capability, risk, workspaceId, projectId, workItemId, ticketId,
    deviceId, assignmentId, generation } = request
  return { operationId, action, resource, capability, risk, workspaceId, projectId, workItemId, ticketId,
    deviceId, assignmentId, generation }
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
  const title = clean(saved?.question) || clean(constraint.reason)
  if (!title) return
  const id = attentionId ? `question:${attentionId}` : `missing:${digest(origin.work)}`
  const revision = digest([id, saved?.sequence, saved?.assignmentId, saved?.sessionId, saved?.requestedPathGrants, origin.work])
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

async function approvalItem(tx: AsyncTx, listed: ListedApproval, target?: Target): Promise<Item | Resolution | undefined> {
  const stored = await tx.get<OperationApproval>('operation-policy', `approval:${listed.id}`)
  if (!stored || stored.id !== listed.id || stored.operationId !== listed.operationId || stored.fingerprint !== listed.fingerprint
    || stored.policyRevision !== listed.policyRevision || stored.parameterDigest !== listed.parameterDigest) return
  const { request, fingerprint, policyRevision, parameterDigest, createdAt } = stored
  if (target ? !matchesOperation(request, target) : request.ticketId || request.workItemId || request.generation || request.assignmentId) return
  if (stored.status !== 'pending') return { status: stored.status === 'blocked' ? 'expired' : stored.status }
  if (listed.status !== 'pending' || listed.stale !== false || listed.decision && listed.decision !== 'confirm'
    || target && (target.stopped || target.ticket.state !== 'open') || !policyRevision || !fingerprint
    || await tx.get<string>('operation-policy', `exact:${stored.operationId}`) !== stored.id) return
  const id = `approval:${stored.id}`
  return { ...target?.origin, kind: 'approval', id, approvalId: stored.id, createdAt, policyRevision, fingerprint,
    revision: digest([id, fingerprint, policyRevision, target?.origin.work]), operation: operationScope(request), parameterDigest,
    ...(listed.reason ? { reason: listed.reason } : {}) }
}

async function proposalItem(tx: AsyncTx, listed: SupervisorProposal, target: Target): Promise<Item | Resolution | undefined> {
  const proposal = await tx.get<SupervisorProposal>('supervisor-proposal', JSON.stringify(['supervisor-proposal', listed.id]))
  const { origin, assignment, ticket } = target
  if (!proposal || proposal.id !== listed.id || proposal.ticketId !== ticket.id || proposal.instanceId !== tx.instanceId
    || proposal.fingerprint !== listed.fingerprint || !proposal.fingerprint || proposal.version !== listed.version) return
  if (proposal.status !== 'proposed') return { status: proposal.action?.status === 'failed' ? 'action-failed' : proposal.status }
  if (listed.status !== 'proposed' || target.stopped || target.facts.status !== 'running' || !assignment
    || !await currentSupervisionProposalIn(tx, proposal, ticket, assignment)
    || !await supervisionWorkAvailableIn(tx, assignment, target.actorId)) return { status: 'expired' }
  const { snapshot, assessment } = proposal.evidence
  const id = `supervision:${proposal.id}`
  return { ...origin, id, kind: 'supervision', revision: digest([id, proposal.version, proposal.fingerprint, assignment.id, origin.work]),
    version: proposal.version, assignmentId: assignment.id,
    proposalId: proposal.id, fingerprint: proposal.fingerprint, createdAt: proposal.createdAt, action: proposal.kind,
    reason: clean(assessment.reason), recommendation: clean(proposal.recommendation), impact: clean(proposal.impact.summary),
    ...(snapshot.lastReport?.evidence ? { evidence: clean(snapshot.lastReport.evidence).slice(0, 1024) } : {}) }
}

async function reviewItem(tx: AsyncTx, target: Target, personal: ResultReviewAccess['personal']) {
  const { origin, ticket, facts, stopped } = target
  if (!facts.reportId || stopped || ticket.constraint) return
  const report = await tx.get<ReadyReport>('report', ticket.id)
  if (report?.id !== facts.reportId || typeof report.result !== 'string') return
  const { instanceId, workBriefId, workItemId, ticketId, directionVersion } = origin.work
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

async function candidates(tx: AsyncTx, options: DecisionCenterOptions, focus?: string) {
  const old = focus?.startsWith('question:') ? await tx.get<Attention>('attention', focus.slice('question:'.length)) : undefined
  const ids = new Set<string>()
  if (old?.ticketId && old.instanceId === tx.instanceId) ids.add(old.ticketId)
  // Scan only current state, then resolve the work and conversation for pending Tickets.
  for await (const { id, value } of records<Work['ticket']>(tx, 'ticket')) {
    if (value.id === id && value.constraint?.kind === 'waiting-human') ids.add(id)
  }
  for await (const { id, value } of records<Work['intent']>(tx, 'intent')) {
    if (value.ticketId === id && value.state === 'ready') ids.add(id)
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
    for (const proposal of options.proposals ?? []) {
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
  if (!request || Object.keys(request).some(key => !['instanceId', 'kind', 'limit', 'after', 'focusId'].includes(key))
    || request.kind !== undefined && !kinds.includes(request.kind)
    || request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 25)
    || request.after !== undefined && (typeof request.after !== 'string' || !request.after || request.after.length > 128
      || request.focusId !== undefined)) throw invalid()
  identifier(request.instanceId, 'instanceId')
  if (request.focusId !== undefined) identifier(request.focusId, 'focusId')
  const { actorId, clientId, client, personal } = options
  if (client?.id !== clientId) throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'The client identity does not match this request.')
  return options.storage.transaction(request.instanceId, async tx => {
    const scope = await navigationScope(tx, actorId, clientId)
    await projectQuestionAccess(tx, [], actorId, client)
    const origins = await visibleConversations(tx, scope, options)
    const items = new Map<string, Item>()
    const focus = request.focusId
    const { ids, old, standalone, approvals, proposals } = await candidates(tx, options, focus)
    let resolved: Resolution | undefined
    function collect(id: string, row?: Item | Resolution) {
      if (row && 'kind' in row) items.set(row.id, row)
      else if (id === focus && row) resolved = row
    }
    for (const listed of standalone) collect(`approval:${listed.id}`, await approvalItem(tx, listed))
    for (const id of ids) {
      const link = await tx.get<Link>('work-ticket', id)
      if (!link || link.ticketId !== undefined && link.ticketId !== id) continue
      const target = await resolveWork(tx, id, link, origins, options)
      if (!target) continue
      if (old?.ticketId === id && old.instanceId === tx.instanceId && focus === `question:${old.id}`) {
        resolved = old.status === 'answered' ? { status: 'answered', title: clean(old.question ?? ''),
          ...(old.answerText ? { answerText: clean(old.answerText) } : {}), ...(old.answeredAt ? { answeredAt: old.answeredAt } : {}) }
          : { status: 'expired', title: clean(old.question ?? '') }
      }
      const question = await pendingQuestion(tx, target, options)
      if (question) items.set(question.id, question)
      for (const listed of approvals.get(id) ?? []) collect(`approval:${listed.id}`, await approvalItem(tx, listed, target))
      for (const listed of proposals.get(id) ?? []) collect(`supervision:${listed.id}`, await proposalItem(tx, listed, target))
      const review = await reviewItem(tx, target, personal)
      if (review) collect(review.id, review)
    }
    const result = page([...items.values()], request, digest([scope, options.sourceInstanceId, personal?.userId]), resolved)
    await projectQuestionAccess(tx, result.items.map(item => item.kind === 'question' ? item.question : undefined), actorId, client)
    const position = (await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0
    if (scope !== await navigationScope(tx, actorId, clientId)) throw stale()
    return { instanceId: tx.instanceId, position, ...result }
  })
}
