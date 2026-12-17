import { t } from './i18n.js'

export async function readExportPage(call, target, part, after, signal) {
  signal.throwIfAborted()
  const page = await call('main-conversation-export', { ...target, part, ...(after === undefined ? {} : { after }) }, signal)
  signal.throwIfAborted()
  if (page?.part !== part || Object.keys(target).some(key => target[key] !== page[key])) {
    throw new Error('The conversation changed during export.')
  }
  return page
}

async function readMessages(call, target, signal) {
  const messages = new Map()
  const missing = []
  let through, prefixLength
  let after = 0
  let missingPrefix = false
  let unavailable = false
  for (;;) {
    const page = await readExportPage(call, target, 'messages', after, signal)
    // Freeze the upper bound so a busy conversation cannot keep extending an export.
    through ??= page.through
    prefixLength ??= page.prefixLength
    if (!Number.isSafeInteger(page.through) || page.through < 0 || page.through < through
      || !Number.isSafeInteger(page.prefixLength) || page.prefixLength < 0 || page.prefixLength > page.through
      || page.prefixLength !== prefixLength) throw new Error('The history range changed during export.')
    missingPrefix ||= page.missingPrefix
    unavailable ||= page.unavailable
    for (const message of page.messages) {
      if (!message.id || !Number.isSafeInteger(message.sequence) || message.sequence < 1) throw new Error('Invalid message.')
      if (message.sequence <= through && !messages.has(message.id)) messages.set(message.id, message)
    }
    if (page.cursor === undefined) break
    if (!Number.isSafeInteger(page.cursor) || page.cursor <= after) throw new Error('Invalid history cursor.')
    if (page.cursor >= through) break
    after = page.cursor
  }
  if (missingPrefix) missing.push({ kind: 'earlier-history' })
  if (unavailable) missing.push({ kind: 'session-unavailable' })
  const ordered = [...messages.values()].sort((a, b) => a.sequence - b.sequence)
  let next = 1
  for (const message of ordered) {
    if (message.sequence < next) throw new Error('Conflicting message sequence.')
    if (message.sequence > next) missing.push({ kind: 'messages', from: next, through: message.sequence - 1 })
    if (!message.text && !message.attachments) missing.push({ kind: 'content', sequence: message.sequence })
    next = message.sequence + 1
  }
  if (next <= through) missing.push({ kind: 'messages', from: next, through })
  return { messages: ordered, through, missing }
}

async function readWork(call, target, signal, messages, missing) {
  const visible = new Set(messages.map(message => message.id))
  const items = new Map()
  const cursors = new Set()
  let after
  let incomplete = false
  do {
    const page = await readExportPage(call, target, 'work', after, signal)
    incomplete ||= page.missingWork
    for (const work of page.work) {
      if (!visible.has(work.messageId)) { incomplete = true; continue }
      if (!work.workItemId || !work.workBriefId) throw new Error('Invalid work reference.')
      items.set(work.workItemId, work)
    }
    after = page.cursor
    if (after === undefined) break
    if (typeof after !== 'string' || !after || cursors.has(after)) throw new Error('Invalid work cursor.')
    cursors.add(after)
  } while (after)
  if (incomplete) missing.push({ kind: 'work' })
  return [...items.values()].sort((a, b) => a.createdAt - b.createdAt)
}

// Preserve literal user content, including embedded Markdown fences and HTML, without rendering it as markup.
function block(text) {
  const fence = '`'.repeat(Math.max(2, ...Array.from(text.matchAll(/`+/gu), match => match[0].length)) + 1)
  return `${fence}\n${text}\n${fence}`
}

function gapLabel(gap) {
  if (gap.kind === 'messages') return t('Missing messages {from}–{through}', gap)
  if (gap.kind === 'content') return t('Missing content for message {sequence}', gap)
  if (gap.kind === 'work') return t('Some work references are unavailable.')
  if (gap.kind === 'earlier-history') return t('Earlier history is unavailable.')
  return t('A session is unavailable. Recovered text is included.')
}

function markdown(data) {
  const { title, exportedAt, scope, conversationId, mainId, instanceId, messages, missing, work } = data
  const lines = [`# ${t('Conversation export')}`, block(title), t('Exported at {time}', { time: exportedAt }),
    t('Visible history through message {through} and linked work', scope), block(`instanceId = ${instanceId}\nconversationId = ${conversationId}\nmainId = ${mainId}`),
    `## ${t('Missing records')}`, ...missing.map(gap => `- ${gapLabel(gap)}`)]
  if (!missing.length) lines.push(t('None'))
  lines.push(`## ${t('Messages')}`)
  for (const message of messages) {
    const time = message.createdAt ? new Date(message.createdAt).toISOString() : '—'
    lines.push(`### ${message.sequence} · ${message.role} · ${time} · ${message.status}`, block(`${message.id}\n${message.text}`))
    if (message.attachments) lines.push(t('Attachment count: {count}', { count: message.attachments }))
  }
  lines.push(`## ${t('Work references')}`)
  if (!work.length) lines.push(t('None'))
  for (const item of work) {
    lines.push(block([`messageId = ${item.messageId}`, `workBriefId = ${item.workBriefId}`, `workItemId = ${item.workItemId}`,
      ...(item.ticketId ? [`ticketId = ${item.ticketId}`] : []), item.goal].join('\n')))
  }
  return lines.join('\n\n') + '\n'
}

export async function exportConversation({ call, target, signal, format, offerDownload }) {
  const { messages, through, missing } = await readMessages(call, target, signal)
  const work = await readWork(call, target, signal, messages, missing)
  // Reauthorize after the last page, before handing any bytes to the browser.
  const { instanceId, conversationId, mainId, title } = await readExportPage(call, target, 'identity', undefined, signal)
  const data = { instanceId, conversationId, mainId, title, exportedAt: new Date().toISOString(),
    scope: { kind: 'visible-history-and-linked-work', from: through ? 1 : null, through },
    complete: !missing.length, missing, messages, work }
  const name = `conversation-${conversationId.replace(/[^a-zA-Z0-9_-]/gu, '_').slice(0, 100)}${data.complete ? '' : '-partial'}`
  signal.throwIfAborted()
  if (format === 'json') offerDownload(JSON.stringify(data, null, 2), `${name}.json`, 'application/json;charset=utf-8')
  else offerDownload(markdown(data), `${name}.md`, 'text/markdown;charset=utf-8')
  return data.complete
}
