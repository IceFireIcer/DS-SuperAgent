import { createHash } from 'node:crypto'
import type { Attention } from './attention.js'
import type { ClientEvent } from './client-access.js'
import { activeConversations } from './conversation-organization.js'
import { redactObservationText } from './context-observations.js'
import type { Assignment, ReadyReport } from './execution.js'
import type { MainSessionLink } from './main-conversation.js'
import { conversationView, navigationScope, type MainConversationIndex } from './main-navigation.js'
import { CoreError, triggerDeliveryTarget } from './model.js'
import type { ReturnSummaryOptions, ReturnSummaryRequest } from './return-summary.js'
import type { AsyncTx } from './storage.js'
import { boardTicket } from './work-board-facts.js'
import type { MainWorkBrief, MainWorkItem, MainWorkSplit } from './work-delegation.js'

export const digest = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const excerpt = (value: string) => typeof value === 'string' ? redactObservationText(value).trim().slice(0, 200) : ''
const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'The activity scope is no longer available.')

export async function returnAccess(tx: AsyncTx, request: ReturnSummaryRequest, options: ReturnSummaryOptions) {
  const { actorId, sourceInstanceId, clientId } = options
  const userId = options.userId ?? options.personal?.userId
  const identity = await navigationScope(tx, actorId, clientId)
  const candidates: MainConversationIndex[] = []
  let after: string | undefined
  do {
    const page = await tx.scan<MainConversationIndex>('main-conversation', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value } of page.items) {
      if (value.conversationId === id && (request.scope !== 'conversation' || id === request.conversationId)) candidates.push(value)
    }
    after = page.cursor
  } while (after)
  const origins = new Map<string, MainConversationIndex>()
  for (const candidate of await activeConversations(tx, identity, candidates)) {
    try {
      const { binding, index } = await options.conversationIn(tx, candidate.conversationId)
      if (binding.instanceId !== tx.instanceId || binding.mainId !== candidate.mainId || index.mainId !== candidate.mainId
        || binding.conversationId !== candidate.conversationId || index.conversationId !== candidate.conversationId) continue
      origins.set(index.mainId, index)
    } catch (error) {
      if (!(error instanceof CoreError) || !['SOURCE_NOT_AUTHORIZED', 'NOT_FOUND'].includes(error.code)) throw error
    }
  }
  const current = [...origins.values()].find(origin => origin.conversationId === request.conversationId)
  if (!current && request.scope !== 'all') throw denied()
  const scope = request.scope === 'project' && !current?.projectId ? 'conversation' : request.scope
  const boundary = scope === 'all' ? null : scope === 'project' ? current?.projectId : current?.mainId
  // A trusted account may span devices. A client grant by itself identifies only that client.
  const owner = await navigationScope(tx, actorId)
  const principal = digest([owner, sourceInstanceId, userId ? ['user', userId] : ['grant', identity]])
  const reader = digest([principal, scope, boundary])
  // New conversations can arrive during paging. A removal or a denied binding invalidates the old view.
  const excluded = candidates.filter(item => origins.get(item.mainId)?.conversationId !== item.conversationId)
  const visibility = digest([reader, identity, request.conversationId, current?.mainId,
    excluded.map(origin => [origin.mainId, origin.conversationId])])
  const address = { instanceId: tx.instanceId, conversationId: request.conversationId, scope,
    ...(scope === 'project' ? { projectId: current?.projectId } : {}) }
  const works = new Map<string, ResolvedWork | undefined>()
  return {
    address, reader, principal, visibility,
    async verify() {
      if (identity !== await navigationScope(tx, actorId, clientId)) throw denied()
    },
    async resolve(event: ClientEvent) {
      if (!event.data || typeof event.data !== 'object' || !['state', 'attention', 'result', 'work'].includes(event.kind)) return
      const data = event.data as Record<string, unknown>
      const itemId = event.kind === 'work' && typeof data.workItemId === 'string' ? data.workItemId : undefined
      if (event.kind === 'work' ? !itemId : !event.ticketId) return
      if (data.ticketId !== undefined && data.ticketId !== event.ticketId) return
      const key = JSON.stringify([event.ticketId, itemId])
      if (!works.has(key)) works.set(key, await resolveWork(tx, event.ticketId, itemId, options, origins, identity, address))
      const work = works.get(key)
      if (!work) return
      const fact = await projectFact(tx, work, event, data)
      if (!fact) return
      return { ...fact, at: event.at, title: work.title, conversationTitle: work.conversationTitle, work: work.address }
    },
  }
}

type ResolvedWork = NonNullable<Awaited<ReturnType<typeof resolveWork>>>

async function resolveWork(tx: AsyncTx, ticketId: string | undefined, itemId: string | undefined, options: ReturnSummaryOptions,
  origins: Map<string, MainConversationIndex>, identity: string, address: { scope: string; conversationId: string; projectId?: string | undefined }) {
  const link = ticketId ? await tx.get<{ workBriefId: string; workItemId?: string }>('work-ticket', ticketId) : undefined
  if (ticketId && !link) return
  const id = link ? link.workItemId ?? link.workBriefId : itemId
  if (!id || itemId && id !== itemId) return
  const item = await tx.get<MainWorkItem>('work-item', id)
  const briefId = link?.workBriefId ?? item?.workBriefId ?? id
  const brief = await tx.get<MainWorkBrief>('work-brief', briefId)
  if (!brief || brief.id !== briefId || brief.instanceId !== tx.instanceId || brief.workspace && brief.workspace.instanceId !== tx.instanceId
    || brief.authorization && (brief.authorization.kind !== 'authorized-main-actor' || brief.authorization.actorId !== options.actorId
      || brief.authorization.sourceInstanceId !== options.sourceInstanceId)) return
  const origin = origins.get(brief.mainId)
  if (!origin || address.scope === 'conversation' && origin.conversationId !== address.conversationId) return
  const main = brief.mainSessionId && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  if (main && (main.sessionId !== brief.mainSessionId || main.mainId !== brief.mainId || main.conversationId !== origin.conversationId)) return
  const split = await tx.get<MainWorkSplit>('work-split', briefId)
  if (split) {
    if (split.workBriefId !== briefId || !split.itemIds.includes(id) || !item || item.id !== id || item.workBriefId !== briefId
      || item.sourceEventId !== split.sourceEventId || brief.sourceEventId && brief.sourceEventId !== split.sourceEventId) return
  } else if (id !== briefId) return
  const work = await boardTicket(tx, briefId, id, options.canReadTicket)
  if (!work || !brief.authorization && !work.trigger || ticketId && work.ticket?.id !== ticketId) return
  const trigger = work.trigger
  if (trigger && (trigger.workspace && trigger.workspace.instanceId !== tx.instanceId
    || brief.sourceEventId && trigger.eventId && trigger.eventId !== brief.sourceEventId
    || brief.authorization && (trigger.source.actorId !== brief.authorization.actorId
      || trigger.source.sourceInstanceId !== brief.authorization.sourceInstanceId))) return
  if (address.scope === 'project' && (brief.workspace ?? trigger?.workspace)?.projectId !== address.projectId) return
  const { title } = await conversationView(tx, origin, identity)
  return { title: excerpt(split && item ? item.goal : brief.goal), conversationTitle: excerpt(title),
    audience: trigger && triggerDeliveryTarget(trigger).source,
    address: { instanceId: tx.instanceId, conversationId: origin.conversationId, mainId: origin.mainId,
      workBriefId: briefId, workItemId: id, ...(work.ticket ? { ticketId: work.ticket.id } : {}) } }
}

async function assignmentMatches(tx: AsyncTx, fact: Attention | ReadyReport) {
  const { ticketId, assignmentId, sessionId } = fact
  if (!assignmentId || !sessionId) return false
  const current = await tx.get<Assignment>('assignment', ticketId)
  const assignment = current?.id === assignmentId ? current
    : await tx.get<Assignment>('assignment-history', `${JSON.stringify(['assignment-history', ticketId])}:${assignmentId}`)
  return Boolean(assignment?.generation && assignment.id === assignmentId && assignment.ticketId === ticketId
    && assignment.sessionId && assignment.sessionId === sessionId)
}

// Journal payloads can contain replies, paths or an entire report. Only project validated historical facts.
async function projectFact(tx: AsyncTx, work: ResolvedWork, event: ClientEvent, data: Record<string, unknown>) {
  const ticketId = work.address.ticketId
  if (event.kind === 'attention') {
    if (!ticketId || typeof data.id !== 'string') return
    const question = await tx.get<Attention>('attention', data.id)
    if (!question || question.id !== data.id || question.instanceId !== tx.instanceId || question.ticketId !== ticketId
      || !work.audience || question.destination?.actorId !== work.audience.actorId
      || question.destination.sourceInstanceId !== work.audience.sourceInstanceId || data.question !== question.question
      || !await assignmentMatches(tx, question)) return
    if (data.status === 'waiting') return { kind: 'question', detail: excerpt(question.question) }
    if (data.status === 'answered' && question.status === 'answered') return { kind: 'answered' }
    if (data.status === 'superseded' && question.status === 'superseded') return { kind: 'superseded' }
    return
  }
  if (event.kind === 'result') {
    if (!ticketId || typeof data.id !== 'string') return
    const current = await tx.get<ReadyReport>('report', ticketId)
    const report = current?.id === data.id ? current
      : await tx.get<ReadyReport>('report-history', `${JSON.stringify(['report-history', ticketId])}:${data.id}`)
    if (!report || report.id !== data.id || report.ticketId !== ticketId || report.kind !== 'ready'
      || report.result !== data.result || report.evidence !== data.evidence || !await assignmentMatches(tx, report)) return
    return { kind: 'result', detail: excerpt(report.result) }
  }
  const status = event.kind === 'state' ? data.bucket : data.status
  if (typeof status !== 'string') return
  // Product history also mirrors ticket progress. Keep its routing facts, then use supervision for ticket transitions.
  if (event.kind === 'work' && event.ticketId && !['accepted', 'routing', 'rejected'].includes(status)) return
  // The supervision journal records the matching question and report separately.
  if (event.kind === 'state' && (status === 'needsHuman' || status === 'ready')) return
  if (event.kind === 'state' && status === 'stopped' && (data.reason === 'stopping' || data.state === 'stopping')) return { kind: 'stopping' }
  if (['failed', 'unknown', 'blocked', 'rejected'].includes(status)) return { kind: 'blocked' }
  if (['accepted', 'routing', 'pending', 'running', 'waiting', 'success', 'stopped', 'ended'].includes(status)) {
    return { kind: status }
  }
}
