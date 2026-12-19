import type { Attention } from './attention.js'
import type { Deliveries } from './deliveries.js'
import type { Assignment, StopState } from './execution.js'
import type { JobRecord } from './jobs.js'
import { mainPrefix, pendingMainConversationId, type MainActiveCommand } from './main-conversation.js'
import type { MainConversationIndex } from './main-navigation.js'
import type { MainSourceHandoff, MainSourceDeliveryView } from './main-source.js'
import type { RecordKind, Work } from './model.js'
import { sanitizeSecrets } from './sanitize.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief, MainWorkItem, MainWorkOutcome, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'

export interface ConversationObligation {
  kind: 'turn' | 'input' | 'work' | 'question' | 'external' | 'delivery' | 'source'
  workBriefId?: string
  workItemId?: string
  sourceId?: string
  title?: string
}
type Reason = ConversationObligation['kind']
type Link = { workBriefId: string; workItemId?: string; ticketId?: string }

async function* records<T>(tx: AsyncTx, kind: RecordKind, prefix = '') {
  let after: string | undefined = prefix
  do {
    const page: { items: { id: string; value: T }[]; cursor?: string } =
      await tx.scan<T>(kind, { limit: 100, ...(after ? { after } : {}) })
    for (const item of page.items) {
      if (!item.id.startsWith(prefix)) return
      yield item
    }
    after = page.cursor
  } while (after?.startsWith(prefix))
}

async function ticketObligations(tx: AsyncTx, deliveries: Deliveries, brief: MainWorkBrief, itemId: string) {
  const reasons = new Set<Reason>()
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', itemId)
  if (receipt?.workBriefId !== brief.id || (receipt.workItemId ?? brief.id) !== itemId) return reasons.add('work')
  if (receipt.status === 'rejected') return reasons
  const ticketId = receipt.ticketId
  if (!ticketId) return reasons.add('work')
  const back = await tx.get<Link>('work-ticket', ticketId)
  if (back?.workBriefId !== brief.id || (back.workItemId ?? brief.id) !== itemId
    || back.ticketId !== undefined && back.ticketId !== ticketId) return reasons.add('work')
  if (itemId !== brief.id) {
    const link = await tx.get<Link>('work-item-ticket', itemId)
    if (link?.workBriefId !== brief.id || link.workItemId !== itemId || link.ticketId !== ticketId) return reasons.add('work')
  }
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId) return reasons.add('work')
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  const outcome = await tx.get<MainWorkOutcome>('work-outcome', itemId)
  const head = await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticketId]))
  const attentionId = ticket.constraint?.attentionId ?? head?.attentionId
  const attention = attentionId && await tx.get<Attention>('attention', attentionId)
  const waiting = ticket.constraint?.kind === 'waiting-human' || attention && attention.ticketId === ticketId && attention.status === 'waiting'
  if (waiting) reasons.add('question')
  const stop = ticket.constraint?.stopId && await tx.get<StopState>('stop-state', ticket.constraint.stopId)
  if (stop && stop.ticketId === ticketId && stop.pendingDeviceConfirmation) reasons.add('external')
  const stopped = ticket.constraint?.kind === 'stopped' && intent?.reason !== 'stopping' && (!stop || stop.state === 'stopped')
  const ready = intent?.state === 'ready' && intent.reason === 'ready-report'
  if (!waiting && (assignment && assignment.state !== 'ended' && !ready
    || ticket.state === 'open' && !ready && !stopped)) reasons.add('work')
  if (outcome?.ticketId === ticketId && outcome.status === 'unknown') reasons.add('external')

  const prefix = `${JSON.stringify(['job', ticketId])}:`
  for await (const { id, value: job } of records<JobRecord>(tx, 'job', prefix)) {
    if (job.ticketId !== ticketId || id !== prefix + job.id) continue
    if (job.state === 'unknown') reasons.add('external')
    if (['starting', 'running', 'cancelling'].includes(job.state)) reasons.add('work')
  }

  const history = await deliveries.list(tx, ticketId)
  let result = false
  for (const delivery of history) {
    if (delivery.instanceId !== tx.instanceId || delivery.ticketId !== ticketId) continue
    if (delivery.state === 'unknown') reasons.add('external')
    if (delivery.directionVersion !== undefined && delivery.directionVersion !== (ticket.directionVersion ?? 1)) continue
    if (delivery.attentionId && (!waiting || delivery.attentionId !== attentionId)) continue
    if (delivery.reportId && outcome?.reportId && delivery.reportId !== outcome.reportId) continue
    if (delivery.state === 'pending') reasons.add('delivery')
    if (delivery.reportId && ['result', 'answer'].includes(delivery.purpose)) result = true
  }
  if (ready && !result && ticket.state === 'open') reasons.add('delivery')
  return reasons
}

// Read the accepted input queue and work ledger inside the same transaction that moves the row.
// A later obligation on a hidden Main is surfaced by the same projection on the next list read.
export async function conversationObligations(tx: AsyncTx, items: MainConversationIndex[], deliveries: Deliveries,
  sourceReply: (handoff: MainSourceHandoff) => Promise<MainSourceDeliveryView | undefined>) {
  const pending = new Map<string, ConversationObligation[]>()
  const mains = new Map(items.map(item => [item.conversationId, item.mainId]))
  const prefixes = new Map<string, string>()
  for (const { mainId, conversationId } of items) {
    const prefix = mainPrefix(conversationId)
    prefixes.set(prefix, mainId)
    const reasons: ConversationObligation[] = []
    const state = await tx.get<{ activeCommand?: string }>('main-state', `${prefix}main`)
    if (state?.activeCommand) reasons.push({ kind: 'turn' })
    pending.set(mainId, reasons)
  }
  for await (const record of records<MainActiveCommand>(tx, 'main-active-command')) {
    const mainId = mains.get(pendingMainConversationId(record) ?? '')
    if (!mainId) continue
    const reasons = pending.get(mainId)!
    const kind = record.value.status === 'queued' ? 'input' : 'turn'
    if (!reasons.some(reason => reason.kind === kind)) reasons.push({ kind })
  }
  for await (const { id, value } of records<{ key: string }>(tx, 'main-reconcile-command')) {
    const key = JSON.stringify(['main-reconcile-command', value.key])
    if (!id.endsWith(key)) continue
    const mainId = prefixes.get(id.slice(0, -key.length))
    const reasons = mainId && pending.get(mainId)
    if (reasons && !reasons.some(reason => reason.kind === 'external')) reasons.push({ kind: 'external' })
  }
  for await (const { id, value: brief } of records<MainWorkBrief>(tx, 'work-brief')) {
    const reasons = pending.get(brief.mainId)
    if (!reasons || brief.instanceId !== tx.instanceId || brief.id !== id) continue
    const split = await tx.get<MainWorkSplit>('work-split', id)
    if (split && (split.workBriefId !== id || !split.itemIds.length)) {
      reasons.push({ kind: 'work', workBriefId: id })
      continue
    }
    for (const workItemId of split?.itemIds ?? [id]) {
      const item = split ? await tx.get<MainWorkItem>('work-item', workItemId) : undefined
      if (split && (!item || item.workBriefId !== brief.id || item.id !== workItemId)) {
        reasons.push({ kind: 'work', workBriefId: id })
        continue
      }
      const kinds = await ticketObligations(tx, deliveries, brief, workItemId)
      for (const kind of kinds) reasons.push({ kind, workBriefId: id, workItemId, title: sanitizeSecrets(item?.goal ?? brief.goal).slice(0, 120) })
    }
  }
  for await (const { id, value } of records<MainSourceHandoff>(tx, 'main-source-handoff')) {
    const reasons = pending.get(value.mainId)
    if (!reasons || value.instanceId !== tx.instanceId || id !== value.id || value.state === 'discarded') continue
    if (value.state === 'pending') reasons.push({ kind: 'source', sourceId: id })
    const reply = await sourceReply(value)
    if (reply?.state === 'unknown') reasons.push({ kind: 'external', sourceId: id })
    if (reply?.state === 'pending') reasons.push({ kind: 'delivery', sourceId: id })
  }
  return pending
}
