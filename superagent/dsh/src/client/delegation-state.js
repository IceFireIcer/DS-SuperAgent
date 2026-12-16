import { t } from './i18n.js'

const itemId = work => work.brief.workItemId ?? work.brief.id

function newerWork(previous, incoming) {
  if (!previous) return incoming
  if (['accepted', 'rejected'].includes(previous.receipt.status) && incoming.receipt.status === 'routing') return previous
  const current = previous.control
  const next = incoming.control
  if (current && !next && incoming.receipt.status === 'accepted' && !incoming.receipt.ticketId) return previous
  if (!current || !next || current.ticketId !== next.ticketId) return incoming
  if (current.ticketVersion !== next.ticketVersion) return current.ticketVersion > next.ticketVersion ? previous : incoming
  const before = current.assignment
  const after = next.assignment
  if (before && after && before.id !== after.id) {
    // Generation IDs are opaque. The Host counts durable Assignment identities, including ended ones.
    const order = (before.revision ?? 0) - (after.revision ?? 0) || (before.createdAt ?? 0) - (after.createdAt ?? 0)
    if (order > 0) return previous
  }
  if (before && before.id === after?.id && before.state === 'ended' && previous.progress?.report
    && incoming.progress?.running && incoming.progress.verification !== 'stale') return previous
  return incoming
}

export function groupDelegations(works) {
  const groups = new Map()
  for (const work of works) {
    const id = work.brief.id
    if (!groups.has(id)) groups.set(id, new Map())
    const items = groups.get(id)
    const key = itemId(work)
    items.set(key, newerWork(items.get(key), work))
  }
  return [...groups].map(([id, items]) => {
    if (items.size > 1 && items.get(id)?.brief.planned === false) items.delete(id)
    const rows = [...items.values()].sort((a, b) => a.brief.position - b.brief.position)
    return { id, rows, brief: rows[0].brief }
  })
}

export function mergeWorkHistory(previous, incoming, { earlier = false, retainedMessages = [] } = {}) {
  if (!incoming) return previous
  const visible = new Set(retainedMessages.map(message => message.id))
  const retained = new Set(retainedMessages.map(message => message.workUpdate?.workBriefId))
  const present = new Set(incoming.map(work => work.brief.id))
  const prior = previous.filter(({ brief }) => earlier || present.has(brief.id) || visible.has(brief.mainMessageId)
    || visible.has(`reply:${brief.mainMessageId}`) || retained.has(brief.id)
    || brief.sourceHandoffId && visible.has(`source-reply:${brief.sourceHandoffId}`))
  return groupDelegations(earlier ? [...incoming, ...prior] : [...prior, ...incoming]).flatMap(group => group.rows)
}

export async function readMainHistory(read, lastSequence, isCurrent) {
  const page = await read()
  if (!lastSequence || !page.cursor || page.cursor <= lastSequence + 1) return page
  // Reconnect can skip more than one page. Keep the latest snapshot authoritative for overlapping items.
  const pages = [page]
  let cursor = page.cursor
  while (cursor > lastSequence + 1 && isCurrent()) {
    const earlier = await read(cursor)
    if (earlier.cursor >= cursor) throw new Error(t('Main history did not advance.'))
    pages.push(earlier)
    cursor = earlier.cursor
  }
  pages.reverse()
  return { ...page, cursor, messages: pages.flatMap(item => item.messages),
    works: groupDelegations(pages.flatMap(item => item.works ?? [])).flatMap(group => group.rows) }
}

export function currentAssignment(work) {
  const { control, receipt } = work
  const assignment = control?.assignment
  if (receipt?.status !== 'accepted' || !receipt.ticketId || receipt.ticketId !== control?.ticketId
    || control.workItemId !== work.brief.workItemId || !assignment?.id || !assignment.generation || !assignment.sessionId) return null
  return assignment
}

export function workPhase(work) {
  const { receipt, control, progress, status } = work
  if (receipt.status === 'missing') return 'missing'
  if (receipt.status === 'rejected') return 'rejected'
  if (receipt.status === 'routing') return work.brief.planned ? 'routing' : 'planning'
  if (!receipt.ticketId) return 'unlinked'
  if (control?.stop && control.stop.resumedAt == null) return control.stop.state
  if (control?.attention?.status === 'waiting') return 'waiting'
  if (['stopped', 'waiting', 'unknown', 'failed', 'blocked'].includes(status)) return status
  const assignment = currentAssignment(work)
  if (!progress) return 'unconfirmed'
  if (!assignment) return control?.assignment ? 'unconfirmed' : 'accepted'
  if (assignment.state === 'stopping') return 'stopping'
  if (progress.report && progress.report.assignmentId === assignment.id
    && progress.report.directionVersion === control.ticketVersion) return 'reported'
  if (assignment.state === 'running' && progress.running && status === 'running') return 'running'
  if (assignment.state === 'pending') return 'assigned'
  if (assignment.state === 'ended') return 'ended'
  return 'unconfirmed'
}

export function linkedMessages(messages, works, sources = []) {
  const briefs = new Map(works.map(({ brief }) => [brief.id, brief]))
  const byMessage = new Map()
  const updates = new Map()
  const receipts = new Map()
  const link = (messageId, briefId) => {
    if (!messageId) return
    if (!byMessage.has(messageId)) byMessage.set(messageId, new Set())
    byMessage.get(messageId).add(briefId)
  }
  const linkTurn = (id, briefId) => {
    if (!id) return
    link(id, briefId)
    link(`reply:${id}`, briefId)
  }
  for (const { brief, followUps } of works) {
    linkTurn(brief.mainMessageId, brief.id)
    if (brief.sourceHandoffId) link(`source-reply:${brief.sourceHandoffId}`, brief.id)
    for (const followUp of followUps ?? []) linkTurn(followUp.source?.id, brief.id)
  }
  for (const source of sources) {
    for (const id of byMessage.get(source.mainMessageId) ?? []) link(`source-reply:${source.id}`, id)
  }
  const visible = []
  for (const message of messages) {
    const id = message.workUpdate?.workBriefId
    if (message.role !== 'main' || !briefs.has(id) || !message.workUpdate?.updateId) {
      const details = message.details?.filter(detail => {
        const briefId = detail.workBriefId
        if (message.role !== 'main' || detail.kind !== 'tool' || !byMessage.get(message.id)?.has(briefId)) return true
        if (!receipts.has(briefId)) receipts.set(briefId, [])
        receipts.get(briefId).push(detail)
        return false
      })
      visible.push(details?.length === message.details?.length ? message : { ...message, details })
      continue
    }
    if (!updates.has(id)) updates.set(id, [])
    updates.get(id).push(message)
  }
  return { visible, byMessage, updates, receipts }
}

// Native Main replaces private prompts with opaque markers. Only a complete, isolated
// Router turn can be folded into the verified work reply in product history.
export function nativeWorkReply(turn, rows, messages) {
  if (!turn.start || !turn.end || turn.status !== 'closed') return
  const inputs = rows.filter(({ event }) => event.type === 'user/message' || event.type === 'superagent/internal-input')
  if (inputs.length !== 1 || inputs[0].event.type !== 'superagent/internal-input') return
  const id = inputs[0].event.data?.workReplyId
  if (!id || !rows.some(({ event }) => event.type === 'turn/end' && event.seq === turn.end.seq && event.data.reason?.kind === 'completed')) return
  const reply = messages.find(message => message.id === id && message.role === 'main' && message.status === 'completed')
  if (!reply?.workUpdate?.updateId || !reply.workUpdate.workBriefId || !reply.text?.trim()) return
  const blocks = rows.filter(({ event }) => event.type === 'assistant/message').flatMap(({ event }) => event.data.message?.content ?? [])
  const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')
  if (text === reply.text) return reply
}
