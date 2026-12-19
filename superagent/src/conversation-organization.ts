import { createHash } from 'node:crypto'
import { canonicalJson } from './commands.js'
import type { ConversationObligation } from './conversation-obligations.js'
import { conversationPage, conversationView, type ConversationQuery, type MainConversationIndex } from './main-navigation.js'
import { CoreError, identifier } from './model.js'
import type { AsyncTx } from './storage.js'

type View = 'grouped' | 'project' | 'recent' | 'flat'
interface Group { id: string; name: string; members: string[]; manual: boolean; collapsed: boolean }
interface Removed { mainId: string; collection: 'archived' | 'trash'; movedAt: number }
interface Layout { revision: number; view: View; groups: Group[]; pinned: string[]; removed?: Removed[] }
type Obligations = (items: MainConversationIndex[]) => Promise<Map<string, ConversationObligation[]>>
interface Reading { revision: number; unread: boolean; through: number }
interface Receipt { fingerprint: string; savedRevision: number; groupId?: string }
type Check = (conversationId: string) => Promise<MainConversationIndex>
const fallback = 'ungrouped'
const digest = (value: unknown[]) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const invalid = () => new CoreError('INVALID_INPUT', 'Check the conversation action and try again.')
const unavailable = () => new CoreError('NOT_FOUND', 'The conversation or group is unavailable.')
const group = (id: string, name: string): Group => ({ id, name, members: [], manual: false, collapsed: false })
const homeOf = (layout: Layout, id: string) => layout.groups.find(item => item.members.includes(id)) ?? layout.groups.at(-1)!
const groupById = (layout: Layout, id: string) => {
  const result = layout.groups.find(item => item.id === id)
  if (!result) throw unavailable()
  return result
}
async function layoutIn(tx: AsyncTx, scope: string): Promise<Layout> {
  return await tx.get<Layout>('conversation-organization', scope)
    ?? { revision: 0, view: 'grouped', groups: [group(fallback, '')], pinned: [] }
}

export async function conversationCollectionsIn(tx: AsyncTx, scope: string) {
  const removed = new Map<string, Removed['collection']>()
  for (const { mainId, collection } of (await layoutIn(tx, scope)).removed ?? []) {
    if (removed.get(mainId) !== 'trash') removed.set(mainId, collection)
  }
  return removed
}

export async function activeConversations(tx: AsyncTx, scope: string, items: MainConversationIndex[]) {
  const removed = await conversationCollectionsIn(tx, scope)
  return items.filter(item => !removed.has(item.mainId))
}

// Compute positions and counts over the authorized snapshot, before slicing a page. Never return the stored ID arrays.
export async function organizedPage(tx: AsyncTx, scope: string, candidates: MainConversationIndex[], query: ConversationQuery,
  local: boolean, obligations: Obligations) {
  if (query.collection !== undefined && query.collection !== 'archived' && query.collection !== 'trash') throw invalid()
  const layout = await layoutIn(tx, scope)
  const removed = new Map(layout.removed?.map(item => [item.mainId, item]))
  const hidden = candidates.filter(item => removed.has(item.mainId))
  const pending = !query.after && hidden.length ? await obligations(hidden) : new Map<string, ConversationObligation[]>()
  const collections = { archived: 0, trash: 0 }
  const attention = []
  for (const item of hidden) {
    const { mainId, conversationId } = item
    const { collection } = removed.get(mainId)!
    collections[collection]++
    const reasons = pending.get(mainId)
    if (reasons?.length) {
      const { title, titleSource } = await conversationView(tx, item, scope)
      attention.push({ mainId, conversationId, title, titleSource, collection, reasons })
    }
  }
  const rows = candidates.filter(item => removed.get(item.mainId)?.collection === query.collection)
  const pins = new Map(layout.pinned.map((id, index) => [id, index]))
  const members = new Map<string, { section: number; order: number }>()
  const groups = layout.groups.map(({ members: ids, ...item }, section) => {
    ids.forEach((id, order) => members.set(id, { section, order }))
    return { ...item, count: 0, visibleCount: 0 }
  })
  const home = (id: string) => members.get(id)?.section ?? groups.length - 1
  for (const { mainId } of candidates) {
    if (removed.has(mainId)) continue
    const item = groups[home(mainId)]!
    item.count++
    if (!pins.has(mainId)) item.visibleCount++
  }
  const revision = layout.revision ? `${scope}:${layout.revision}` : scope
  const page = conversationPage(rows, query.collection ? `${revision}:${query.collection}` : revision, query, item => {
    const { mainId, conversationId, updatedAt, createdAt } = item
    if (query.collection) return [0, 0, removed.get(mainId)!.movedAt, conversationId]
    const pin = pins.get(mainId)
    if (pin !== undefined) return [-1, pin, 0, conversationId]
    const section = layout.view === 'grouped' ? home(mainId) : 0
    const manual = layout.view === 'grouped' && groups[section]!.manual
    return [section, manual ? members.get(mainId)?.order ?? Number.MAX_SAFE_INTEGER : 0,
      manual && members.has(mainId) ? 0 : layout.view === 'flat' ? createdAt : updatedAt, conversationId]
  })
  const placements = []
  for (const { mainId, lastReplySequence = 0, projectId } of page.items) {
    const read = await tx.get<Reading>('conversation-reading', digest([scope, mainId]))
    const project = local && projectId ? await tx.get<{ id: string; name: string }>('workspace-registry', projectId) : undefined
    placements.push({ mainId, groupId: groups[home(mainId)]!.id, pinned: pins.has(mainId),
      unread: Boolean(read?.unread || lastReplySequence > (read?.through ?? 0)), through: lastReplySequence,
      readingRevision: read?.revision ?? 0, ...(project ? { projectId: project.id, projectName: project.name } : {}) })
  }
  return { ...page, organization: { revision: layout.revision, view: layout.view, groups, placements, collections, attention } }
}

const base = ['instanceId', 'scope', 'commandId', 'expectedRevision', 'action']
const row = ['conversationId', 'mainId']
const fields = {
  'conversation-group': { create: ['name'], rename: ['groupId', 'name'], collapse: ['groupId', 'collapsed'],
    delete: ['groupId', 'count'], reorder: ['groupId', 'anchorId', 'side'], automatic: ['groupId'] },
  'conversation-organize': { view: ['view'], pin: row, unpin: row, archive: row, trash: row, restore: row, move: [...row, 'groupId'],
    position: [...row, 'groupId', 'anchorId', 'anchorConversationId', 'side'] },
  'conversation-reading': { read: [...row, 'through'], unread: [...row, 'through'] },
}
export type OrganizationEndpoint = keyof typeof fields
export function isOrganizationEndpoint(endpoint: string): endpoint is OrganizationEndpoint { return Object.hasOwn(fields, endpoint) }
export function organizationFields(endpoint: OrganizationEndpoint, action: unknown) {
  const actions: Record<string, string[]> = fields[endpoint]
  if (typeof action !== 'string' || !Object.hasOwn(actions, action)) throw invalid()
  return [...base, ...actions[action]!]
}

export interface OrganizationCommand {
  instanceId: string; scope: string; commandId: string; expectedRevision: number
  action: string; groupId: string; name: string; collapsed: boolean; count: number; view: View
  mainId: string; conversationId: string; anchorId: string; anchorConversationId: string; side: 'before' | 'after'; through: number
}
function validate(endpoint: OrganizationEndpoint, command: OrganizationCommand) {
  const allowed = organizationFields(endpoint, command.action)
  if (Object.keys(command).length !== allowed.length) throw invalid()
  for (const key of allowed) {
    if (!Object.hasOwn(command, key)) throw invalid()
    const value = command[key as keyof OrganizationCommand]
    if (['expectedRevision', 'count', 'through'].includes(key)) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalid()
    } else if (key === 'collapsed') {
      if (typeof value !== 'boolean') throw invalid()
    } else identifier(value, key)
  }
  if (command.name && (Array.from(command.name).length > 80 || !command.name.trim() || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(command.name))) throw invalid()
  if (command.view && !['grouped', 'recent', 'flat', 'project'].includes(command.view)) throw invalid()
  if (command.side && !['before', 'after'].includes(command.side)) throw invalid()
}

function place<T>(list: T[], value: T, anchor: T, side: string) {
  if (value === anchor || !list.includes(anchor)) throw unavailable()
  const index = list.indexOf(value)
  if (index >= 0) list.splice(index, 1)
  list.splice(list.indexOf(anchor) + (side === 'after' ? 1 : 0), 0, value)
}

// Freeze the complete group on the first manual move, including rows beyond the loaded page.
async function orderedMembers(tx: AsyncTx, layout: Layout, target: Group, check: Check) {
  const members = new Set(target.members)
  const other = new Set(layout.groups.filter(item => item !== target).flatMap(item => item.members))
  const rows: MainConversationIndex[] = []
  let after: string | undefined
  do {
    const page = await tx.scan<MainConversationIndex>('main-conversation', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value } of page.items) {
      if (target.id === fallback ? other.has(value.mainId) : !members.has(value.mainId)) continue
      try {
        const current = await check(id)
        if (current.mainId === value.mainId) rows.push(current)
      } catch (error) {
        if (!(error instanceof CoreError && ['NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code))) throw error
      }
    }
    after = page.cursor
  } while (after)
  rows.sort((a, b) => b.updatedAt - a.updatedAt || (a.conversationId === b.conversationId ? 0 : a.conversationId < b.conversationId ? -1 : 1))
  const ids = rows.map(item => item.mainId)
  if (target.manual) return [...target.members, ...ids.filter(id => !members.has(id))]
  const visible = new Set(ids)
  return [...ids, ...target.members.filter(id => !visible.has(id))]
}

async function editGroup(tx: AsyncTx, layout: Layout, command: OrganizationCommand, check: Check) {
  const { groupId, action, anchorId } = command
  const target = groupById(layout, groupId)
  if (action === 'collapse') { target.collapsed = command.collapsed; return }
  if (action === 'automatic') {
    target.manual = false
    if (groupId === fallback) target.members = []
    return
  }
  if (groupId === fallback) throw invalid()
  if (action === 'rename') target.name = command.name.trim()
  if (action === 'reorder') {
    if (anchorId === fallback) throw invalid()
    place(layout.groups, target, groupById(layout, anchorId), command.side)
  }
  if (action === 'delete') {
    // A revoked directory can leave personal group IDs that are no longer visible to this Host.
    const visible = new Set<string>()
    let after: string | undefined
    do {
      const page = await tx.scan<MainConversationIndex>('main-conversation', { limit: 100, ...(after ? { after } : {}) })
      for (const { id, value } of page.items) {
        if (!target.members.includes(value.mainId) || layout.removed?.some(item => item.mainId === value.mainId)) continue
        try {
          if ((await check(id)).mainId === value.mainId) visible.add(value.mainId)
        } catch (error) {
          if (!(error instanceof CoreError && ['NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code))) throw error
        }
      }
      after = page.cursor
    } while (after)
    if (command.count !== visible.size) throw unavailable()
    layout.groups.splice(layout.groups.indexOf(target), 1)
    const ungrouped = groupById(layout, fallback)
    if (ungrouped.manual) ungrouped.members.push(...target.members)
    if (command.count) ungrouped.collapsed = false
  }
}

async function editRow(tx: AsyncTx, layout: Layout, command: OrganizationCommand, check: Check) {
  const { action, mainId, groupId, anchorId, side } = command
  if (action === 'pin') {
    if (!layout.pinned.includes(mainId)) layout.pinned.push(mainId)
    return
  }
  if (action === 'unpin') {
    layout.pinned = layout.pinned.filter(id => id !== mainId)
    return
  }
  if (action === 'position' && groupId === 'pinned') {
    place(layout.pinned, mainId, anchorId, side)
    return
  }
  const target = groupById(layout, groupId)
  const source = homeOf(layout, mainId)
  if (action === 'position') {
    if (homeOf(layout, anchorId) !== target || layout.pinned.includes(anchorId)) throw unavailable()
    target.members = await orderedMembers(tx, layout, target, check)
    target.manual = true
    place(target.members, mainId, anchorId, side)
    layout.pinned = layout.pinned.filter(id => id !== mainId)
  } else if (target !== source && (target.manual || target.id !== fallback)) target.members.push(mainId)
  if (source !== target) source.members = source.members.filter(id => id !== mainId)
}

export async function organizeIn(tx: AsyncTx, scope: string, endpoint: OrganizationEndpoint, command: OrganizationCommand,
  check: Check, obligations: Obligations) {
  validate(endpoint, command)
  if (scope !== command.scope) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The conversation belongs to a different account or Host.')
  const { action, mainId, expectedRevision } = command
  const index = mainId ? await check(command.conversationId) : undefined
  if (index && index.mainId !== mainId) throw unavailable()
  if (action === 'position' && (await check(command.anchorConversationId)).mainId !== command.anchorId) throw unavailable()
  const key = digest([scope, command.commandId])
  const fingerprint = digest([endpoint, command])
  const prior = await tx.get<Receipt>('conversation-organization-command', key)
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This conversation command was already used.')
    const { fingerprint: _fingerprint, ...receipt } = prior
    return { status: 'saved', ...receipt }
  }
  const receipt: Receipt = { fingerprint, savedRevision: expectedRevision + 1 }
  if (endpoint === 'conversation-reading') {
    const id = digest([scope, mainId])
    const current = await tx.get<Reading>('conversation-reading', id)
    const revision = current?.revision ?? 0
    if (revision !== expectedRevision || command.through !== (index?.lastReplySequence ?? 0)) return { status: 'conflict', revision }
    const value = { revision: revision + 1, unread: action === 'unread', through: command.through }
    if (current) await tx.replace('conversation-reading', id, value)
    else await tx.insert('conversation-reading', id, value)
  } else {
    const layout = await layoutIn(tx, scope)
    if (layout.revision !== expectedRevision) return { status: 'conflict', revision: layout.revision }
    const removed = layout.removed ?? []
    if (index && removed.some(item => item.mainId === mainId) !== (action === 'restore')) throw unavailable()
    if (action === 'position' && removed.some(item => item.mainId === command.anchorId)) throw unavailable()
    if (action === 'archive' || action === 'trash') {
      const reasons = (await obligations([index!])).get(mainId)
      if (reasons?.length) return { status: 'blocked', reasons }
      layout.removed = [...removed, { mainId, collection: action === 'archive' ? 'archived' : 'trash', movedAt: Date.now() }]
    } else if (action === 'restore') {
      layout.removed = removed.filter(item => item.mainId !== mainId)
      homeOf(layout, mainId).collapsed = false
    } else if (action === 'create') {
      receipt.groupId = `group-${key}`
      layout.groups.splice(-1, 0, group(receipt.groupId, command.name.trim()))
      layout.view = 'grouped'
    } else if (endpoint === 'conversation-group') await editGroup(tx, layout, command, check)
    else if (action === 'view') layout.view = command.view
    else await editRow(tx, layout, command, check)
    layout.revision++
    if (expectedRevision) await tx.replace('conversation-organization', scope, layout)
    else await tx.insert('conversation-organization', scope, layout)
  }
  await tx.insert('conversation-organization-command', key, receipt)
  return { status: 'saved', savedRevision: receipt.savedRevision, ...(receipt.groupId ? { groupId: receipt.groupId } : {}) }
}
