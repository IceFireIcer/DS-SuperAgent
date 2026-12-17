import { mainPrefix, type MainBinding, type MainMessage } from './main-conversation.js'
import type { Assignment } from './execution.js'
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

async function originalMessage(tx: AsyncTx, conversationId: string, id: string) {
  if (!id) return
  const prefix = mainPrefix(conversationId)
  const link = await tx.get<{ commandKey: string }>('main-message-command', prefix + id)
  const command = link && await tx.get<{ messageId: string; userSequence: number }>('main-command', prefix + link.commandKey)
  if (!command || command.messageId !== id || !Number.isSafeInteger(command.userSequence)) return
  const row = await tx.get<MainMessage>('main-message', prefix + String(command.userSequence).padStart(16, '0'))
  if (row?.id === id && row.role === 'user') return id
}

// Recheck the split and both ticket indexes after the card's asynchronous execution read.
export async function mainWorkDetail(tx: AsyncTx, request: MainWorkDetailRequest, binding: MainBinding,
  card: MainWorkCard, briefGoal: string, remote: boolean) {
  const { brief, receipt, control, outcome, progress } = card
  const { conversationId, workItemId } = request
  const { ticketId } = receipt
  const owner = await tx.get<MainWorkBrief>('work-brief', brief.id)
  const split = await tx.get<MainWorkSplit>('work-split', brief.id)
  const item = split && await tx.get<MainWorkItem>('work-item', workItemId)
  const stored = await tx.get<MainWorkReceipt>('work-receipt', workItemId)
  type Link = { workBriefId: string; workItemId?: string; ticketId?: string }
  const back = ticketId && await tx.get<Link>('work-ticket', ticketId)
  const forward = ticketId && split && await tx.get<Link>('work-item-ticket', workItemId)
  if (!owner || owner.mainId !== binding.mainId || owner.instanceId !== tx.instanceId || owner.id !== brief.id
    || request.mainId !== undefined && request.mainId !== binding.mainId
    || request.workBriefId !== undefined && request.workBriefId !== brief.id
    || request.ticketId !== undefined && request.ticketId !== ticketId
    || workItemId !== brief.workItemId || (split ? !split.itemIds.includes(workItemId) || item?.workBriefId !== brief.id : workItemId !== brief.id)
    || stored && (stored.workBriefId !== brief.id || (stored.workItemId ?? brief.id) !== workItemId)
    || ticketId && (!back || back.workBriefId !== brief.id || (back.workItemId ?? brief.id) !== workItemId
      || back.ticketId !== undefined && back.ticketId !== ticketId
      || split && (!forward || forward.workBriefId !== brief.id || forward.workItemId !== workItemId || forward.ticketId !== ticketId))
    || control && (control.workItemId !== workItemId || control.ticketId !== ticketId)) {
    throw new CoreError('NOT_FOUND', 'This work item is unavailable in the selected conversation.')
  }
  const assignment = control?.assignment
  const directionVersion = control?.ticketVersion
  if (control) {
    const ticket = await tx.get<Work['ticket']>('ticket', control.ticketId)
    const current = await tx.get<Assignment>('assignment', control.ticketId)
    if (!ticket || ticket.instanceId !== tx.instanceId || ticket.id !== control.ticketId
      || current && current.ticketId !== ticket.id) throw new CoreError('NOT_FOUND', 'The selected work is unavailable.')
    if ((ticket.directionVersion ?? 1) !== directionVersion || current?.id !== assignment?.id
      || current?.generation !== assignment?.generation || current?.sessionId !== assignment?.sessionId) {
      throw new CoreError('WORK_VERSION_CHANGED', 'Work changed. Refresh to check the latest direction.')
    }
  }
  if ((stored?.status ?? 'missing') !== receipt.status || stored?.ticketId && stored.ticketId !== ticketId) {
    throw new CoreError('WORK_VERSION_CHANGED', 'Work changed. Refresh to check the latest direction.')
  }
  const direction = card.followUps?.findLast(note => note.workItemId === workItemId && note.workBriefId === brief.id
    && note.ticketId === ticketId && note.mainId === binding.mainId && note.directionVersion === directionVersion)
  const location = assignment?.environment ?? card.executionLocation ?? brief.workspace?.environment
  const workspace = brief.workspace
  const messageId = await originalMessage(tx, conversationId, brief.mainMessageId)
  return {
    instanceId: tx.instanceId, conversationId, mainId: binding.mainId, workBriefId: brief.id, workItemId,
    briefGoal, goal: brief.goal, constraints: brief.constraints, acceptanceCriteria: brief.acceptanceCriteria,
    status: card.status, intake: receipt.status, nextStep: outcome?.nextStep ?? receipt.nextStep,
    ...(receipt.status === 'rejected' ? { reason: receipt.reason } : {}),
    ...(messageId ? { messageId } : {}), ...(ticketId ? { ticketId } : {}),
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
