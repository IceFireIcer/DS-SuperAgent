import { mainPrefix, messageKey, type MainBinding, type MainMessage } from './main-conversation.js'
import type { Assignment, ReadyReport, StopState } from './execution.js'
import { CoreError, type Work } from './model.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief, MainWorkCard, MainWorkItem, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'

export interface MainWorkDetailRequest {
  instanceId: string
  conversationId: string
  mainId?: string
  workBriefId?: string
  workItemId: string
  ticketId?: string
}

async function originalMessage(tx: AsyncTx, conversationId: string, owner: MainWorkBrief) {
  const id = owner.mainMessageId
  if (!id || owner.evidence && (owner.evidence.kind !== 'main-message' || owner.evidence.id !== id)) return
  const prefix = mainPrefix(conversationId)
  const link = await tx.get<{ commandKey: string }>('main-message-command', prefix + id)
  if (!link?.commandKey) return
  const command = await tx.get<{ messageId: string; userSequence: number }>('main-command', prefix + link.commandKey)
  if (!command || command.messageId !== id || !Number.isSafeInteger(command.userSequence) || command.userSequence < 1) return
  const row = await tx.get<MainMessage>('main-message', prefix + messageKey(command.userSequence))
  if (row?.id === id && row.role === 'user' && row.sequence === command.userSequence) {
    return { messageId: id, messageSequence: row.sequence }
  }
}

const changed = () => new CoreError('WORK_VERSION_CHANGED', 'Work changed. Refresh to check the latest direction.')
const unavailable = () => new CoreError('NOT_FOUND', 'This work item is unavailable in the selected conversation.')

async function checkReceipt(tx: AsyncTx, card: MainWorkCard, split: boolean) {
  const { brief, receipt, outcome, control } = card
  const { id: workBriefId, workItemId } = brief
  const { ticketId } = receipt
  type Link = { workBriefId: string; workItemId?: string; ticketId?: string }
  const belongs = (link: Link) => link.workBriefId === workBriefId && (link.workItemId ?? workBriefId) === workItemId
  const stored = await tx.get<MainWorkReceipt>('work-receipt', workItemId)
  if (!belongs(receipt) || stored && !belongs(stored) || outcome && (!belongs(outcome) || outcome.ticketId !== ticketId)
    || control && (control.workItemId !== workItemId || control.ticketId !== ticketId)) throw unavailable()
  if ((stored?.status ?? 'missing') !== receipt.status || stored?.ticketId && stored.ticketId !== ticketId) throw changed()
  if (!stored) return

  // The Router may have committed both indexes while the receipt is still routing.
  const forward = split && await tx.get<Link>('work-item-ticket', workItemId)
  if (!ticketId) {
    if (forward && forward.ticketId) throw changed()
    return
  }
  const back = await tx.get<Link>('work-ticket', ticketId)
  if (!back || !belongs(back) || (split || back.ticketId !== undefined) && back.ticketId !== ticketId
    || split && (!forward || !belongs(forward) || forward.ticketId !== ticketId)) throw unavailable()
}

async function checkExecution(tx: AsyncTx, card: MainWorkCard) {
  const { control, progress, outcome } = card
  if (!control) return
  const { ticketId, assignment, ticketVersion } = control
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const current = await tx.get<Assignment>('assignment', ticketId)
  if (!ticket || ticket.instanceId !== tx.instanceId || ticket.id !== ticketId || current && current.ticketId !== ticketId) throw unavailable()
  if ((ticket.directionVersion ?? 1) !== ticketVersion || current?.id !== assignment?.id
    || current?.generation !== assignment?.generation || current?.sessionId !== assignment?.sessionId
    || current?.state !== assignment?.state || current?.environment?.id !== assignment?.environment?.id) throw changed()
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
  const stop = head && await tx.get<StopState>('stop-state', head.stopId)
  const activeStop = stop?.resumedAt === undefined ? stop : undefined
  if (activeStop?.id !== control.stop?.id || activeStop?.state !== control.stop?.state
    || activeStop && (activeStop.ticketId !== ticketId || activeStop.instanceId !== tx.instanceId)) throw changed()
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  if (progress && (intent?.ticketId !== ticketId || (activeStop?.state ?? intent.reason) !== progress.reason
    || progress.running && (intent.state !== 'running' || ticket.state !== 'open' || ticket.constraint))) throw changed()
  if (progress?.report || outcome?.reportId) {
    const report = await tx.get<ReadyReport>('report', ticketId)
    if (ticket.constraint || activeStop || intent?.state !== 'ready' || intent.reason !== 'ready-report'
      || !current || !report || report.kind !== 'ready' || report.ticketId !== ticketId
      || report.id !== progress?.report?.id || report.directionVersion !== ticketVersion
      || report.assignmentId !== current.id || report.sessionId !== current.sessionId
      || outcome?.reportId && outcome.reportId !== report.id) throw changed()
  }
}

// Recheck the split and both ticket indexes after the card's asynchronous execution read.
export async function mainWorkDetail(tx: AsyncTx, request: MainWorkDetailRequest, binding: MainBinding,
  card: MainWorkCard, briefGoal: string, remote: boolean) {
  const { brief, receipt, control, outcome, progress } = card
  const { conversationId, workItemId } = request
  const { ticketId } = receipt
  if (request.instanceId !== tx.instanceId || binding.instanceId !== tx.instanceId || binding.conversationId !== conversationId
    || request.mainId !== undefined && request.mainId !== binding.mainId
    || request.workBriefId !== undefined && request.workBriefId !== brief.id
    || request.ticketId !== undefined && request.ticketId !== ticketId || workItemId !== brief.workItemId) throw unavailable()
  const owner = await tx.get<MainWorkBrief>('work-brief', brief.id)
  if (!owner || owner.mainId !== binding.mainId || owner.instanceId !== tx.instanceId || owner.id !== brief.id
    || owner.workspace && owner.workspace.instanceId !== tx.instanceId) throw unavailable()
  const split = await tx.get<MainWorkSplit>('work-split', brief.id)
  const item = split && await tx.get<MainWorkItem>('work-item', workItemId)
  if (split ? split.workBriefId !== brief.id || !split.itemIds.includes(workItemId) || item?.id !== workItemId
    || item.workBriefId !== brief.id || split.sourceEventId !== item.sourceEventId || item.sourceEventId !== brief.sourceEventId
    || owner.sourceEventId && owner.sourceEventId !== split.sourceEventId : workItemId !== brief.id) throw unavailable()
  if (owner.goal !== briefGoal || owner.mainMessageId !== brief.mainMessageId) throw changed()
  await checkReceipt(tx, card, !!split)
  await checkExecution(tx, card)
  const assignment = control?.assignment
  const directionVersion = control?.ticketVersion
  const direction = control && card.followUps?.findLast(note => note.instanceId === tx.instanceId
    && note.workItemId === workItemId && note.workBriefId === brief.id && note.originalSourceEventId === brief.sourceEventId
    && note.ticketId === ticketId && note.mainId === binding.mainId && note.directionVersion === directionVersion)
  const workspace = owner.workspace
  const location = assignment?.environment ?? card.executionLocation ?? workspace?.environment
  const intent = item ?? owner
  const original = await originalMessage(tx, conversationId, owner)
  return {
    instanceId: tx.instanceId, conversationId, mainId: binding.mainId, workBriefId: brief.id, workItemId,
    briefGoal, goal: intent.goal, constraints: intent.constraints, acceptanceCriteria: intent.acceptanceCriteria,
    status: card.status, intake: receipt.status, nextStep: outcome?.nextStep ?? receipt.nextStep,
    ...(receipt.status === 'rejected' ? { reason: receipt.reason } : {}),
    ...original, ...(ticketId ? { ticketId } : {}),
    ...(directionVersion ? { directionVersion } : {}),
    ...(direction ? { direction: { text: direction.text, status: direction.status } } : {}),
    ...(assignment ? { assignment: { id: assignment.id, generation: assignment.generation,
      sessionId: assignment.sessionId, state: assignment.state, revision: assignment.revision } } : {}),
    ...(progress ? { verification: progress.verification, running: progress.running } : {}),
    ...(workspace ? { project: { workspaceId: workspace.workspaceId, workspaceName: workspace.workspaceName,
      projectId: workspace.projectId, projectName: workspace.projectName } } : {}),
    target: brief.target,
    ...(location ? { environment: { id: location.id, kind: location.kind,
      ...(!remote ? { root: location.root, deviceId: location.deviceId } : {}) } } : {}),
    ...(!remote && !location && brief.directory ? { directory: brief.directory } : {}),
  }
}
