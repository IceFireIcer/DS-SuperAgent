import type { MainBinding, MainConversation, MainSessionLink } from './main-conversation.js'
import type { DesktopSource } from './model.js'
import { CoreError, identifier } from './model.js'
import { sanitizeSecrets } from './sanitize.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief, MainWorkItem, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'

export interface ConversationTarget { instanceId: string; scope: string; conversationId: string; mainId: string }
export interface ConversationExportQuery extends ConversationTarget {
  part: 'identity' | 'messages' | 'work'
  after?: number | string
  limit?: number
}

export function exportTarget(request: ConversationTarget, scope: string, mainId: string) {
  if (scope !== request.scope || mainId !== request.mainId) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This conversation is no longer available to the current account.')
  }
  return { instanceId: request.instanceId, scope, mainId, conversationId: request.conversationId }
}

export async function belongsToConversation(tx: AsyncTx, binding: MainBinding, sessionId: string) {
  if (!sessionId) return false
  if (sessionId === binding.mainSessionId) return true
  const link = await tx.get<MainSessionLink>('main-session-link', sessionId)
  return link?.sessionId === sessionId && link.mainId === binding.mainId && link.conversationId === binding.conversationId
}

export async function exportMessages(main: MainConversation, request: ConversationExportQuery) {
  const { instanceId, conversationId, after = 0, limit = 50 } = request
  if (typeof after !== 'number' || typeof limit !== 'number') throw new CoreError('INVALID_INPUT', 'Invalid history page.')
  const { page, through, prefixLength, missingPrefix } = await main.transcriptPage({ instanceId, conversationId, after, limit }, belongsToConversation)
  if (page.mainId !== request.mainId || page.conversationId !== conversationId || after > through) {
    throw new CoreError('IDENTITY_CONFLICT', 'The conversation changed while reading its history.')
  }
  // Only the public transcript belongs in a portable file. Omit native file handles and source metadata.
  const messages = page.messages.map(message => ({
    id: message.role === 'system' ? `system:${message.sequence}` : message.id,
    sequence: message.sequence, role: message.role, createdAt: message.createdAt, status: message.status,
    text: sanitizeSecrets(message.text), attachments: message.attachments?.length || message.nativeAttachments?.length || 0,
  }))
  return { messages, through, prefixLength, missingPrefix, unavailable: page.health.errorCode === 'MAIN_SESSION_UNAVAILABLE',
    ...(page.cursor === undefined ? {} : { cursor: page.cursor }) }
}

export async function exportWork(tx: AsyncTx, request: ConversationExportQuery, source: DesktopSource, binding: MainBinding) {
  const { limit = 50 } = request
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new CoreError('INVALID_INPUT', 'Invalid work page size.')
  if (request.after !== undefined) identifier(request.after, 'after')
  let after: string | undefined = request.after
  const briefs: MainWorkBrief[] = []
  let missingWork = false
  let pages = 0
  // Never return the cursor or the size of a scan that includes someone else's work.
  while (briefs.length <= limit && pages++ < 100) {
    const page = await tx.scan<MainWorkBrief>('work-brief', { limit: 100, ...(after === undefined ? {} : { after }) })
    for (const { id, value } of page.items) {
      if (value.id !== id || value.mainId !== request.mainId || value.instanceId !== tx.instanceId) continue
      if (value.authorization && (value.authorization.actorId !== source.actorId
        || value.authorization.sourceInstanceId !== source.sourceInstanceId)) continue
      if (!await belongsToConversation(tx, binding, value.mainSessionId)) continue
      briefs.push(value)
      if (briefs.length > limit) break
    }
    if (!page.cursor) break
    after = page.cursor
  }
  if (pages > 100) missingWork = true
  const work = []
  for (const brief of briefs.slice(0, limit)) {
    const split = await tx.get<MainWorkSplit>('work-split', brief.id)
    if (split && split.workBriefId !== brief.id) { missingWork = true; continue }
    for (const id of split?.itemIds ?? [brief.id]) {
      const item = split ? await tx.get<MainWorkItem>('work-item', id) : undefined
      const receipt = await tx.get<MainWorkReceipt>('work-receipt', id)
      if (split && (item?.id !== id || item.workBriefId !== brief.id) || receipt?.workBriefId !== brief.id
        || (receipt.workItemId ?? brief.id) !== id) { missingWork = true; continue }
      const ticket = await tx.get<{ ticketId: string; workBriefId: string; workItemId: string }>('work-item-ticket', id)
      if (ticket && (ticket.workBriefId !== brief.id || ticket.workItemId !== id || ticket.ticketId !== receipt.ticketId)) {
        missingWork = true
        continue
      }
      work.push({ workBriefId: brief.id, workItemId: id, messageId: brief.mainMessageId,
        createdAt: brief.createdAt, goal: sanitizeSecrets(item?.goal ?? brief.goal),
        ...(receipt.ticketId ? { ticketId: receipt.ticketId } : {}) })
    }
  }
  return { work, missingWork, ...(briefs.length > limit ? { cursor: briefs[limit - 1]!.id } : {}) }
}
