import { t } from './i18n.js'
import { activityAccessError } from './return-summary.js'
import { createSource } from './sources.js'

const defaults = { scope: 'conversation', sort: 'recent', filter: '', query: '', workspaceId: '', projectId: '', originConversationId: '',
  source: '', deviceId: '', after: '' }

function requestFor({ instanceId, conversationId }, criteria, focusItem) {
  const { scope, filter, query, sort, workspaceId, projectId, originConversationId, source, deviceId, after } = criteria
  return { instanceId, conversationId, scope, sort, limit: 25, ...(filter ? { status: filter } : {}),
    ...(query.trim() ? { query: query.trim() } : {}), ...(workspaceId ? { workspaceId } : {}), ...(projectId ? { projectId } : {}),
    ...(originConversationId ? { originConversationId } : {}), ...(source ? { source } : {}), ...(deviceId ? { deviceId } : {}),
    ...(focusItem ? { focusItem } : after ? { after } : {}) }
}

async function legacyPage({ call, instanceId, conversationId }, signal, first) {
  const items = new Map()
  const seen = new Set()
  let page = first ?? await call('work-board', { instanceId, conversationId }, signal)
  for (;;) {
    signal.throwIfAborted()
    for (const item of page.items) items.set(item.id, item)
    if (!page.cursor) return { items: [...items.values()], legacy: true }
    if (seen.has(page.cursor)) throw new Error(t('Could not refresh Work.'))
    seen.add(page.cursor)
    page = await call('work-board', { instanceId, conversationId, after: page.cursor }, signal)
  }
}

async function readPage(context, payload, signal) {
  let result
  try {
    result = await context.call('work-board', payload, signal)
  } catch (error) {
    signal.throwIfAborted()
    if (error.code === 'INVALID_INPUT' && payload.after) {
      const { after: _cursor, ...first } = payload
      return readPage(context, first, signal)
    }
    if (error.message?.endsWith('The product request contains unsupported fields.')) {
      return legacyPage(context, signal)
    }
    throw error
  }
  return Number.isSafeInteger(result.total) ? result : legacyPage(context, signal, result)
}

export function createBoardPosition() {
  const criteria = createSource(defaults)
  const page = createSource({})
  const history = createSource(null)
  const drafts = createSource({})
  const requests = new Map()
  let owner
  let flight
  let focusItem
  let previousPage
  let settingAnchor = false

  async function load(context, request, payload) {
    const { publish, revoke } = context
    try {
      const result = await readPage(context, payload, request.signal)
      if (flight !== request) return
      const previous = page.getSnapshot()
      if (previous.items && Number.isSafeInteger(previous.position) && result.position < previous.position) {
        page.set({ ...previous, loading: false })
        return
      }
      const { items, ...metadata } = result
      const after = result.anchor ?? ''
      if (criteria.getSnapshot().after !== after) {
        settingAnchor = true
        criteria.set(current => ({ ...current, after }))
        settingAnchor = false
      }
      if (request.focusItem && !items.some(item => item.id === request.focusItem)) focusItem = undefined
      const current = { ...metadata, items, loading: false }
      page.set(current)
      publish(items, '')
      return current
    } catch (error) {
      if (flight !== request) return
      if (position.revoke(error, revoke)) return
      const message = error.message || t('Could not refresh Work.')
      page.set(current => ({ ...current, loading: false, error: message }))
      publish(page.getSnapshot().items ?? null, message)
    } finally {
      if (flight === request) flight = undefined
    }
  }

  function refresh(context = owner, changed = false, force = false) {
    if (!context) return
    if (owner && (owner.instanceId !== context.instanceId || owner.conversationId !== context.conversationId)) position.reset()
    owner = context
    const payload = requestFor(context, criteria.getSnapshot(), focusItem)
    if (flight && !changed && !force && flight.focusItem === focusItem) return flight.promise
    flight?.abort()
    const request = new AbortController()
    flight = request
    request.focusItem = focusItem
    page.set(current => ({ ...current, ...(changed ? { items: null, graph: undefined, cursor: null, previous: null, total: null, newer: 0 } : {}),
      loading: true, error: '' }))
    request.promise = load(context, request, payload)
    return request.promise
  }

  const position = { criteria, drafts, requests, page, history, refresh, scrollTop: 0, scrollLeft: 0, mode: createSource('list'),
    get previousPage() { return previousPage },
    locateUpstream(id, from) {
      previousPage = { criteria: criteria.getSnapshot(), from, anchor: position.anchor, scrollTop: position.scrollTop,
        scrollLeft: position.scrollLeft }
      focusItem = id
      criteria.set({ ...defaults, scope: 'all' })
    },
    returnFromLink() {
      if (!previousPage) return
      const saved = previousPage
      previousPage = undefined
      Object.assign(position, { anchor: saved.anchor, scrollTop: saved.scrollTop, scrollLeft: saved.scrollLeft })
      focusItem = undefined
      position.restoreWork = saved.from
      criteria.set({ ...saved.criteria })
    },
    get filter() { return criteria.getSnapshot().filter },
    set filter(filter) { position.change({ filter }) },
    get sort() { return criteria.getSnapshot().sort },
    set sort(sort) { position.change({ sort }) },
    get focusItem() { return focusItem },
    set focusItem(id) {
      focusItem = id
      if (id) position.change(defaults)
    },
    showInList(id) {
      focusItem = id
      position.mode.set('list')
    },
    revoke(error, notify) {
      const publish = owner?.publish
      const denied = activityAccessError(error)
      if (!notify?.(denied ?? error) && !denied) return false
      position.reset()
      publish?.(null, '')
      return true
    },
    change(change) {
      previousPage = undefined
      position.restoreWork = undefined
      position.scrollLeft = position.scrollTop = 0
      position.anchor = null
      criteria.set(current => ({ ...current, after: '', ...change }))
    },
    clear() { position.change({ ...defaults, scope: criteria.getSnapshot().scope, sort: position.sort }) },
    reset() {
      flight?.abort()
      flight = owner = focusItem = undefined
      previousPage = position.restoreWork = undefined
      position.scrollLeft = position.scrollTop = 0
      position.anchor = null
      requests.clear()
      drafts.set({})
      criteria.set(defaults)
      page.set({ items: null })
      history.set(null)
    } }

  // Work details restore the captured criteria directly on return from the original message.
  criteria.subscribe(() => {
    if (!settingAnchor && !page.getSnapshot().legacy) void refresh(owner, true)
  })
  return position
}
