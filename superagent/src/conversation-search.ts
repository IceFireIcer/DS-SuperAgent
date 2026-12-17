import { createHash } from 'node:crypto'
import type { ConversationTarget, exportMessages, exportWork } from './conversation-export.js'
import type { Engine } from './engine.js'
import { CoreError, identifier } from './model.js'
import { sanitizeSecrets } from './sanitize.js'

export interface ConversationSearchQuery {
  instanceId: string
  scope: string
  query: string
  field?: 'all' | 'title' | 'message' | 'work'
  collection?: 'active' | 'include-archived' | 'trash'
  groupId?: string
  from?: number
  to?: number
  after?: string
  limit?: number
  locate?: string
}

type Reader = Pick<Engine, 'listMainConversations' | 'exportMainConversation'>
type Work = Awaited<ReturnType<typeof exportWork>>['work'][number]
type Message = Awaited<ReturnType<typeof exportMessages>>['messages'][number]
type Collection = 'active' | 'archived' | 'trash'
interface Source {
  conversationId: string
  mainId: string
  title: string
  groupId: string
  collection: Collection
  createdAt: number
}
export interface ConversationSearchHit extends Source {
  key: string
  kind: 'title' | 'message' | 'work'
  summary: string
  messageId?: string
  sequence?: number
  role?: Message['role']
  workBriefId?: string
  workItemId?: string
  ticketId?: string
}

const digest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const invalid = () => new CoreError('INVALID_INPUT', 'Check the search terms and filters.')
const changed = () => new CoreError('IDENTITY_CONFLICT', 'The conversation list changed. Search again.')
const missing = () => new CoreError('NOT_FOUND', 'This search result is no longer available.')

function criteria(request: ConversationSearchQuery) {
  identifier(request?.instanceId, 'instanceId')
  identifier(request.scope, 'scope')
  if (request.groupId !== undefined) identifier(request.groupId, 'groupId')
  const { query, field = 'all', collection = 'active', from = 0, to = Number.MAX_SAFE_INTEGER, limit = 20, after, locate } = request
  if (typeof query !== 'string' || !query.trim() || query.length > 256
    || !['all', 'title', 'message', 'work'].includes(field) || !['active', 'include-archived', 'trash'].includes(collection)
    || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from >= to
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
    || after !== undefined && (typeof after !== 'string' || !/^[a-f0-9]{64}\.[a-f0-9]{64}\.[a-f0-9]{64}$/u.test(after))
    || locate !== undefined && (after !== undefined || typeof locate !== 'string' || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/u.test(locate))) throw invalid()
  const term = query.trim().replace(/\s+/gu, ' ').toLowerCase()
  const filter = digest(request.instanceId, request.scope, term, field, collection, request.groupId, from, to)
  return { field, limit, filter, term, inRange: (time: number) => time >= from && time < to }
}

// The navigation projection includes the viewer's personal titles, placements and hidden collections.
async function catalog(reader: Reader, request: ConversationSearchQuery, clientId?: string) {
  const { instanceId, scope, groupId } = request
  const collections: Collection[] = request.collection === 'trash' ? ['trash']
    : request.collection === 'include-archived' ? ['active', 'archived'] : ['active']
  let revision: number | undefined
  const sources = new Map<string, Source>()
  for (const collection of collections) {
    const seen = new Set<string>()
    let after: string | undefined
    do {
      const page = await reader.listMainConversations({ instanceId, limit: 100, ...(after ? { after } : {}),
        ...(collection === 'active' ? {} : { collection }) }, clientId)
      if (page.scope !== scope) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This search belongs to a different account or Host.')
      if (!('organization' in page) || !page.organization) throw changed()
      revision ??= page.organization.revision
      if (page.organization.revision !== revision) throw changed()
      const placements = new Map(page.organization.placements.map(item => [item.mainId, item.groupId]))
      for (const { mainId, conversationId, title, createdAt } of page.items) {
        const group = placements.get(mainId)
        if (!group || sources.has(mainId)) throw changed()
        if (!groupId || groupId === group) sources.set(mainId, { mainId, conversationId, title: sanitizeSecrets(title),
          createdAt, collection, groupId: group })
      }
      after = 'cursor' in page ? page.cursor : undefined
      if (after && seen.has(after)) throw changed()
      if (after) seen.add(after)
    } while (after)
  }
  // Reading or replying can reorder the sidebar between pages. Use immutable positions here.
  const rows = [...sources.values()].sort((a, b) => b.createdAt - a.createdAt || (a.mainId === b.mainId ? 0 : a.mainId < b.mainId ? -1 : 1))
  return { revision, rows, version: digest(revision, rows) }
}

function excerpt(text: string, term: string) {
  const line = text.replace(/\s+/gu, ' ').trim()
  const index = line.toLowerCase().indexOf(term)
  if (index < 0) return undefined
  const start = Math.max(0, index - 56)
  const end = index + term.length + 96
  return `${start ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`
}

async function matchingWork(reader: Reader, target: ConversationTarget, search: ReturnType<typeof criteria>, clientId?: string) {
  const matches = new Map<string, Array<{ work: Work; summary: string }>>()
  const seen = new Set<string>()
  let after: string | undefined
  do {
    const page = await reader.exportMainConversation({ ...target, part: 'work', limit: 100, ...(after ? { after } : {}) }, clientId)
    if (!('work' in page) || !page.work) throw changed()
    for (const work of page.work) {
      if (!search.inRange(work.createdAt)) continue
      const summary = excerpt(work.goal, search.term) ?? excerpt(work.ticketId ?? '', search.term)
      if (!summary) continue
      const related = matches.get(work.messageId) ?? []
      related.push({ work, summary })
      matches.set(work.messageId, related)
    }
    after = page.cursor
    if (after && seen.has(after)) throw changed()
    if (after) seen.add(after)
  } while (after)
  return matches
}

async function* hits(reader: Reader, target: ConversationTarget, source: Source, prefix: string,
  search: ReturnType<typeof criteria>, clientId?: string): AsyncGenerator<ConversationSearchHit> {
  const { field, term, inRange } = search
  if (field === 'all' || field === 'title') {
    const summary = excerpt(source.title, term)
    if (summary && inRange(source.createdAt)) yield { ...source, key: prefix + digest('title'), kind: 'title', summary }
    if (field === 'title') return
  }
  const work = field === 'message' ? undefined : await matchingWork(reader, target, search, clientId)
  if (field === 'work' && !work?.size) return
  let after = 0
  let through: number | undefined
  let prefixLength: number | undefined
  for (;;) {
    const page = await reader.exportMainConversation({ ...target, part: 'messages', limit: 100, after }, clientId)
    if (!('messages' in page) || !page.messages) throw changed()
    through ??= page.through
    prefixLength ??= page.prefixLength
    if (page.through < through || prefixLength !== page.prefixLength) throw changed()
    for (const { id, role, text, sequence, createdAt } of page.messages) {
      if (role === 'system' || sequence > through) continue
      const origin = { ...source, messageId: id, role, sequence }
      if (field !== 'work' && inRange(createdAt)) {
        const summary = excerpt(text, term)
        if (summary) yield { ...origin, key: prefix + digest('message', id, sequence), kind: 'message', createdAt, summary }
      }
      // A valid receipt can outlive access to the original message. Require both projections to agree.
      for (const { work: item, summary } of work?.get(id) ?? []) {
        const { workBriefId, workItemId, ticketId } = item
        yield { ...origin, key: prefix + digest('work', id, sequence, workBriefId, workItemId), kind: 'work',
          createdAt: item.createdAt, workBriefId, workItemId, ...(ticketId ? { ticketId } : {}), summary }
      }
    }
    if (page.cursor === undefined || page.cursor >= through) return
    if (page.cursor <= after) throw changed()
    after = page.cursor
  }
}

async function original(reader: Reader, target: ConversationTarget, hit: ConversationSearchHit, clientId?: string) {
  const after = Math.max(0, (hit.sequence ?? 1) - 4)
  const page = await reader.exportMainConversation({ ...target, part: 'messages', after, limit: 7 }, clientId)
  if (!('messages' in page) || !page.messages) throw missing()
  const messages = page.messages.filter(message => message.role !== 'system')
  if (hit.messageId && !messages.some(message => message.id === hit.messageId && message.sequence === hit.sequence)) throw missing()
  return messages
}

export async function searchConversations(reader: Reader, request: ConversationSearchQuery, clientId?: string) {
  const search = criteria(request)
  const { instanceId, scope, after, locate } = request
  const { rows, revision, version } = await catalog(reader, request, clientId)
  const snapshot = digest(search.filter, version)
  if (after && !after.startsWith(`${snapshot}.`)) throw changed()
  let anchor = after?.slice(snapshot.length + 1)
  const items: ConversationSearchHit[] = []
  let cursor: string | undefined
  let messages: Message[] | undefined
  scan: for (const source of rows) {
    const { mainId, conversationId, collection } = source
    const prefix = `${digest(search.filter, mainId, conversationId, collection)}.`
    if (anchor && !anchor.startsWith(prefix) || locate && !locate.startsWith(prefix)) continue
    const target = { instanceId, scope, mainId, conversationId }
    for await (const hit of hits(reader, target, source, prefix, search, clientId)) {
      if (anchor) {
        if (anchor === hit.key) anchor = undefined
        continue
      }
      if (locate && hit.key !== locate) continue
      if (items.length === search.limit) {
        cursor = `${snapshot}.${items.at(-1)!.key}`
        break scan
      }
      items.push(hit)
      if (locate) {
        messages = await original(reader, target, hit, clientId)
        break scan
      }
    }
    if (anchor) throw changed()
  }
  if (anchor) throw changed()
  if (locate && !items.length) throw missing()
  // Re-check visibility after asynchronous transcript reads, including requests that matched nothing.
  if ((await catalog(reader, request, clientId)).version !== version) throw changed()
  return { instanceId, scope, revision, snapshot, items, ...(cursor ? { cursor } : {}), ...(messages ? { messages } : {}) }
}
