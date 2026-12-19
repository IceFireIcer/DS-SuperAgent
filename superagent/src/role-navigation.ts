import type { Attention } from './attention.js'
import { redactObservationText, remainingContextIn } from './context-observations.js'
import type { Assignment, ReadyReport, StopState } from './execution.js'
import type { MainBinding } from './main-conversation.js'
import type { Work } from './model.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief, MainWorkItem, MainWorkReceipt, MainWorkSplit, WorkRouterSessionState } from './work-delegation.js'
import { observationId } from './work-observations.js'

type TicketLink = { workBriefId: string; workItemId: string; ticketId: string }

async function ownedWork(tx: AsyncTx, binding: MainBinding, ticketId: string) {
  const link = await tx.get<TicketLink>('work-ticket', ticketId)
  if (!link?.workItemId || link.ticketId !== ticketId) return
  const brief = await tx.get<MainWorkBrief>('work-brief', link.workBriefId)
  if (brief?.id !== link.workBriefId || brief.mainId !== binding.mainId || brief.instanceId !== tx.instanceId) return
  const item = await tx.get<MainWorkItem>('work-item', link.workItemId)
  if (item?.id !== link.workItemId || item.workBriefId !== brief.id) return
  const split = await tx.get<MainWorkSplit>('work-split', brief.id)
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', item.id)
  const forward = await tx.get<TicketLink>('work-item-ticket', item.id)
  if (!split?.itemIds.includes(item.id) || receipt?.status !== 'accepted' || receipt.workBriefId !== brief.id
    || receipt.workItemId !== item.id || receipt.ticketId && receipt.ticketId !== ticketId
    || forward?.ticketId !== ticketId || forward.workItemId !== item.id || forward.workBriefId !== brief.id) return
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId) return
  return { brief, item, ticket }
}

async function workerState(tx: AsyncTx, ticket: Work['ticket'], assignment: Assignment) {
  const { constraint } = ticket
  if (constraint?.kind === 'stopped') {
    const stop = constraint.stopId && await tx.get<StopState>('stop-state', constraint.stopId)
    if (stop && stop.instanceId === tx.instanceId && stop.ticketId === ticket.id && stop.assignmentId === assignment.id
      && stop.resumedAt === undefined && stop.state === 'stopped' && !stop.pendingDeviceConfirmation
      && stop.cancellationConfirmedAt !== undefined) {
      return { status: 'stopped', endedAt: stop.cancellationConfirmedAt }
    }
    return { status: 'stopping' }
  }
  if (assignment.state === 'stopping') return { status: 'stopping' }
  if (constraint?.kind === 'waiting-human') {
    const question = constraint.attentionId && await tx.get<Attention>('attention', constraint.attentionId)
    if (question && question.id === constraint.attentionId && question.instanceId === tx.instanceId && question.status === 'waiting'
      && question.ticketId === ticket.id && question.assignmentId === assignment.id && question.sessionId === assignment.sessionId
      && (question.directionVersion === undefined || question.directionVersion === (ticket.directionVersion ?? 1))) {
      return { status: 'waiting', attentionId: question.id }
    }
    return { status: 'unconfirmed' }
  }
  const intent = await tx.get<Work['intent']>('intent', ticket.id)
  const reason = intent?.ticketId === ticket.id && intent.instanceId === tx.instanceId ? intent.reason : undefined
  if (reason === 'worker-failed' && intent?.failure?.assignmentId === assignment.id) {
    return { status: 'failed', endedAt: intent.failure.failedAt }
  }
  if (reason === 'ready-report' && intent?.state === 'ready') {
    const report = await tx.get<ReadyReport>('report', ticket.id)
    if (report?.ticketId === ticket.id && report.kind === 'ready' && report.directionVersion === ticket.directionVersion
      && report.assignmentId === assignment.id && report.sessionId === assignment.sessionId) {
      return { status: 'reported', endedAt: assignment.endedAt ?? report.createdAt }
    }
  }
  if (ticket.state === 'ended' || assignment.state === 'ended') return { status: 'ended', endedAt: assignment.endedAt }
  if (reason === 'worker-idle') return { status: 'failed', endedAt: assignment.endedAt }
  if (assignment.state === 'running' && intent?.state === 'running'
    && (reason === 'worker-running' || reason === 'worker-background')) return { status: 'running', reason }
  return { status: assignment.state === 'pending' ? 'assigned' : 'unconfirmed', reason }
}

// Activity is paged by creation time. Its first page cannot determine which older Tickets are still active.
export async function roleNavigation(tx: AsyncTx, binding: MainBinding, canRead: (trigger: Work['trigger']) => boolean) {
  const workers = []
  const active = []
  const history = []
  let after: string | undefined
  do {
    const page = await tx.scan<Assignment>('assignment', { limit: 100, ...(after ? { after } : {}) })
    for (const { id: ticketId, value: assignment } of page.items) {
      if (assignment.ticketId !== ticketId || !assignment.id || !assignment.generation || !assignment.sessionId) continue
      const work = await ownedWork(tx, binding, ticketId)
      if (!work) continue
      const { brief, item, ticket } = work
      const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
      if (!trigger || trigger.instanceId !== tx.instanceId || !canRead(trigger)) continue
      const state = await workerState(tx, ticket, assignment)
      const goal = redactObservationText(item.goal)
      const ticketVersion = ticket.directionVersion ?? 1
      if (assignment.state === 'running' || assignment.state === 'stopping') {
        const target = assignment.state === 'running' && ticket.state === 'open' && !ticket.constraint
          ? { id: item.id, ticketId, goal, stop: { expectedTicketVersion: ticketVersion, expectedGeneration: assignment.generation } } : undefined
        workers.push({ sessionId: assignment.sessionId, state: assignment.state, ...(target ? { item: target } : {}) })
      }
      const row = { ticketId, ticketVersion, workBriefId: brief.id, workItemId: item.id,
        observationId: observationId({ version: 1, role: 'worker', workBriefId: brief.id, workItemId: item.id, ticketId }),
        briefTitle: redactObservationText(brief.originalUserText || brief.goal).trim().slice(0, 160),
        title: goal, createdAt: brief.createdAt, position: item.position, assignmentId: assignment.id,
        generation: assignment.generation, sessionId: assignment.sessionId, ...state }
      const range = { current: true, sessionId: assignment.sessionId, generation: assignment.generation,
        ...(assignment.sessionStartSeq === undefined ? {} : { startSeq: assignment.sessionStartSeq }) }
      const context = { role: 'worker' as const, mainId: binding.mainId, ticketId, workBriefId: brief.id, ranges: [range] }
      if (['reported', 'ended', 'failed', 'stopped'].includes(state.status)) {
        history.push({ row, context })
        continue
      }
      const remaining = await remainingContextIn(tx, context)
      active.push({ ...row, remaining })
    }
    after = page.cursor
  } while (after)
  history.sort(({ row: a }, { row: b }) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || a.ticketId.localeCompare(b.ticketId))
  const recent = []
  for (const { row, context } of history.slice(0, 20)) {
    recent.push({ ...row, remaining: await remainingContextIn(tx, context) })
  }
  const { mainId, conversationId, mainSessionId, generation, routerSessionId } = binding
  const remaining = await remainingContextIn(tx, { role: 'main', mainId, ranges: [{ current: true, sessionId: mainSessionId, generation }] })
  const router = await tx.get<WorkRouterSessionState>('work-router-state', routerSessionId)
  const routerRemaining = router?.routerSessionId === routerSessionId ? await remainingContextIn(tx, { role: 'router', mainId,
    ranges: [{ current: true, sessionId: router.sessionId, generation: router.generation }] }, routerSessionId) : { kind: 'unavailable' }
  return { workers, navigation: { mainId, conversationId, mainSessionId, generation, remaining, routerRemaining,
    observationPages: ['router', 'worker'],
    ...(router?.routerSessionId === routerSessionId ? { routerGeneration: router.generation } : {}), active, history: recent } }
}
