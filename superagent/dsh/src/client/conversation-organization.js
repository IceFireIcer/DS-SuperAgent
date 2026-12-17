import { productCall } from './api.js'
import { t } from './i18n.js'

export function withPlacements(items, organization) {
  if (!organization) return items
  const placements = new Map(organization.placements.map(entry => [entry.mainId, entry]))
  return items.map(item => ({ ...item, placement: placements.get(item.mainId) }))
}

export function updateConversation(items, incoming) {
  if (!incoming) return items
  return items.map(item => {
    if (item.conversationId !== incoming.conversationId || item.mainId !== incoming.mainId
      || item.revision > incoming.revision) return item
    return { ...item, ...incoming }
  })
}

export const selectionKey = (instanceId, scope) => `ds-superagent-main-conversation:${instanceId}${scope ? `:${scope}` : ''}`

export function mergeConversationPage(items, incoming) {
  const rows = new Map(items.map(item => [item.conversationId, item]))
  for (const item of incoming) {
    const prior = rows.get(item.conversationId)
    if (!prior || prior.mainId === item.mainId && !(prior.revision > item.revision)) rows.set(item.conversationId, item)
  }
  return [...rows.values()]
}

export async function readConversationList(instanceId, previous, isCurrent) {
  let { items, cursor, scope, organization } = await productCall('main-conversations', { instanceId })
  if (!isCurrent()) return null
  const selected = previous.conversationScope === scope && previous.conversationId
    ? previous.conversationId : localStorage.getItem(selectionKey(instanceId, scope)) ?? 'main'
  items = withPlacements(items, organization)
  const loaded = previous.conversationScope === scope ? previous.conversations.length : 0
  // Keep the selection, loaded pages and the row being moved through a refresh.
  while (cursor && (items.length < loaded || !previous.removingSelection && !items.some(item => item.conversationId === selected)
    || previous.keepMainId && !items.some(item => item.mainId === previous.keepMainId))) {
    const page = await productCall('main-conversations', { instanceId, after: cursor })
    if (!isCurrent() || scope !== page.scope || cursor === page.cursor) return null
    if (organization?.revision !== page.organization?.revision) return null
    items = mergeConversationPage(items, withPlacements(page.items, page.organization))
    cursor = page.cursor
  }
  const previousIndex = previous.conversations.findIndex(item => item.conversationId === selected)
  const available = new Set(items.map(item => item.conversationId))
  const next = previousIndex < 0 ? null : previous.conversations.slice(previousIndex + 1)
    .find(item => available.has(item.conversationId))
  const conversationId = available.has(selected) ? selected : next?.conversationId
    ?? items[Math.max(0, Math.min(previousIndex, items.length - 1))]?.conversationId ?? (organization ? null : 'main')
  return { conversations: items, conversationId, conversationScope: scope, conversationCursor: cursor, conversationsLoaded: true,
    organization: organization ? { view: organization.view, groups: organization.groups, revision: organization.revision,
      collections: organization.collections, attention: organization.attention } : null }
}

export function conversationOrganizer({ view, epoch, active, revoke, switchSelection }) {
  let nextPoll = 0
  let flight = 0
  let writing = 0
  const sync = async (keepMainId, more = false, saved) => {
    const state = view.getSnapshot()
    const { binding, conversationScope, conversationCursor, organization } = state
    const session = epoch()
    const request = ++flight
    const current = () => active() && session === epoch() && request === flight
      && view.getSnapshot().conversationScope === conversationScope
    try {
      if (more && conversationCursor) {
        try {
          const page = await productCall('main-conversations', { instanceId: binding.instanceId, after: conversationCursor })
          if (!current() || page.scope !== conversationScope) return
          if (page.organization?.revision === organization?.revision) {
            const incoming = withPlacements(page.items, page.organization)
            view.set(snapshot => ({ ...snapshot, conversations: mergeConversationPage(snapshot.conversations, incoming),
              conversationCursor: page.cursor }))
            return
          }
        } catch (error) { if (error.code !== 'INVALID_INPUT' || !current()) throw error }
      }
      const removingSelection = saved?.conversationId === state.conversationId && ['archive', 'trash'].includes(saved?.action)
      const result = await readConversationList(binding.instanceId, { ...state, keepMainId, removingSelection }, current)
      if (!current() || !result || result.conversationScope !== conversationScope) return
      if (saved?.action === 'archive') {
        result.archiveUndo = { ...rowIdentity(saved), scope: conversationScope }
      } else if (saved?.action === 'restore') {
        if (state.archiveUndo?.mainId === saved.mainId) result.archiveUndo = null
        if (result.conversations.some(item => item.mainId === saved.mainId)) result.conversationId = saved.conversationId
      }
      if (result.conversationId !== state.conversationId) {
        switchSelection(result)
        return true
      }
      view.set(snapshot => {
        const previous = new Map(snapshot.conversations.map(item => [item.mainId, item]))
        const conversations = result.conversations.map(item => {
          const prior = previous.get(item.mainId)
          return prior?.revision > item.revision ? { ...item, title: prior.title, titleSource: prior.titleSource, revision: prior.revision } : item
        })
        return { ...snapshot, ...result, conversations }
      })
      return true
    } catch (error) {
      if (current() && !revoke(error)) throw error
    } finally {
      if (current()) nextPoll = Date.now() + 5000
    }
  }
  const commit = async (endpoint, command) => {
    const { binding, conversationScope } = view.getSnapshot()
    const session = epoch()
    const current = () => active() && session === epoch() && conversationScope === view.getSnapshot().conversationScope
    flight++
    writing++
    try {
      const receipt = await productCall(endpoint, { instanceId: binding.instanceId, scope: conversationScope, ...command })
      if (!current()) return null
      if (receipt.status === 'blocked') return receipt
      const removing = command.action === 'archive' || command.action === 'trash'
      const applied = await sync(removing ? undefined : command.mainId, false, receipt.status === 'saved' ? command : null)
      if (!applied && !current()) return null
      if (!applied) throw new Error(t('Refresh the conversation list and try again.'))
      return receipt
    } catch (error) {
      if (current() && !revoke(error)) throw error
      return null
    } finally { writing-- }
  }
  const poll = () => {
    const state = view.getSnapshot()
    if (!state.organization || !state.binding || writing || Date.now() < nextPoll) return
    nextPoll = Date.now() + 5000
    void sync().catch(() => { nextPoll = Date.now() + 5000 })
  }
  return { commit, poll, more: () => sync(undefined, true), invalidate: () => { flight++; nextPoll = 0 } }
}

export const groupName = group => group.id === 'ungrouped' ? t('Ungrouped') : group.name
export const viewNames = () => ({ grouped: t('Grouped'), project: t('By project'), recent: t('Recent activity'), flat: t('Flat') })
export const rowIdentity = ({ conversationId, mainId }) => ({ conversationId, mainId })
export const rowPosition = (row, groupId, anchor, side) => ({ action: 'position', ...rowIdentity(row), groupId,
  anchorId: anchor.mainId, anchorConversationId: anchor.conversationId, side })
export const groupPosition = (group, anchor, side) => ({ action: 'reorder', groupId: group.id, anchorId: anchor.id, side })

export function conversationSections(items, organization) {
  if (!organization) return [{ id: 'flat', items }]
  const pins = { id: 'pinned', name: t('Pinned'), items: [] }
  const sections = new Map()
  if (organization.view === 'grouped') {
    for (const group of organization.groups) sections.set(group.id, { id: group.id, name: groupName(group), group, items: [] })
  }
  for (const item of items) {
    const placement = item.placement
    if (placement?.pinned) { pins.items.push(item); continue }
    const project = organization.view === 'project'
    const id = project ? placement?.projectId ?? 'none'
      : organization.view === 'grouped' ? placement?.groupId ?? 'ungrouped' : 'flat'
    if (!sections.has(id)) sections.set(id, { id, name: project ? placement?.projectName ?? t('No project') : null, items: [] })
    sections.get(id).items.push(item)
  }
  return pins.items.length ? [pins, ...sections.values()] : [...sections.values()]
}
