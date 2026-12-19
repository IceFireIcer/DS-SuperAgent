import { productCall } from './api.js'
import { t } from './i18n.js'
import { runtimeConnectionKey } from './runtime-monitor.js'
import { createSource } from './sources.js'

const empty = () => ({ mode: 'results', items: [], pages: 0, busy: false, error: '', notice: '' })
const initial = () => ({ query: '', field: 'all', collection: 'active', groupId: '', from: '', to: '' })
const gone = () => Object.assign(new Error(), { code: 'NOT_FOUND' })
const stale = () => Object.assign(new Error(), { code: 'IDENTITY_CONFLICT' })
const unavailable = () => t('This search result is no longer available.')
const changed = () => t('The conversation list changed. Search again.')
const identity = ({ access, view }) => JSON.stringify([access?.instanceId, access?.scope, Boolean(access?.remote),
  runtimeConnectionKey(view?.getSnapshot().connection)])

function midnight(date, nextDay = false) {
  const time = new Date(`${date}T00:00:00`)
  if (nextDay) time.setDate(time.getDate() + 1)
  return time.getTime()
}

function requestFor({ instanceId, scope }, { query, field, collection, groupId, from, to }) {
  return { instanceId, scope, query: query.trim(), field, collection, ...(groupId ? { groupId } : {}),
    ...(from ? { from: midnight(from) } : {}), ...(to ? { to: midnight(to, true) } : {}) }
}

function waitForHistory(view, hit, signal) {
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer)
      unsubscribe()
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(signal.reason)
    const check = () => {
      const state = view.getSnapshot()
      if (state.conversationId !== hit.conversationId || state.route !== 'main') return finish(gone())
      if (state.binding?.mainId === hit.mainId && (state.mainInput || state.messages?.length)) finish()
    }
    const timer = setTimeout(() => finish(gone()), 10000)
    const unsubscribe = view.subscribe(check)
    signal.addEventListener('abort', abort, { once: true })
    check()
  })
}

async function focusMessage({ view, earlier }, hit, signal) {
  await waitForHistory(view, hit, signal)
  const current = () => {
    signal.throwIfAborted()
    const state = view.getSnapshot()
    if (state.conversationId !== hit.conversationId || state.binding?.mainId !== hit.mainId || state.route !== 'main') throw gone()
    return state
  }
  const loaded = () => current().messages.some(row => row.id === hit.messageId && row.sequence === hit.sequence)
  while (!loaded()) {
    const before = current().messageBefore
    if (!before || before <= hit.sequence || !earlier) throw gone()
    await earlier()
    if (current().messageBefore >= before) throw gone()
  }
  // Native turns can be virtualized. Only focus an exact, mounted turn from the newly selected Main.
  for (let frame = 0; frame < 3; frame++) {
    await new Promise(resolve => window.requestAnimationFrame(resolve))
    if (!loaded()) throw gone()
    const node = [...document.querySelectorAll('[data-main-message-id]')].find(element =>
      element.dataset.mainMessageId === hit.messageId && !element.closest('[inert],[hidden],[aria-hidden="true"]'))
    if (node) {
      if (node.tabIndex < 0) node.tabIndex = -1
      node.focus({ preventScroll: true })
      node.scrollIntoView?.({ block: 'center', behavior: 'instant' })
      return true
    }
  }
  return false
}

function sameHit(hit, pinned) {
  return hit && ['key', 'kind', 'collection', 'conversationId', 'mainId', 'messageId', 'sequence', 'workBriefId', 'workItemId', 'ticketId']
    .every(key => hit[key] === pinned[key])
}

export function createConversationSearch({ call = productCall } = {}) {
  const source = createSource(null)
  const { getSnapshot, set } = source
  let context, owner, revision, flight, trigger, restoreDrawer

  function cancel() {
    flight?.abort()
    flight = null
  }
  function reset() {
    cancel()
    set(null)
    trigger = restoreDrawer = null
  }
  function close() {
    const previous = trigger
    const restore = restoreDrawer
    reset()
    restore?.()
    if (previous?.isConnected) previous.focus({ preventScroll: true })
  }
  function open(node = document.activeElement, restore) {
    if (getSnapshot()?.mode === 'away') return back()
    if (getSnapshot()) return
    trigger = node
    restoreDrawer = restore
    set({ ...empty(), filters: initial(), container: node?.closest?.('[role="dialog"][aria-modal="true"]') })
  }
  function connect(next) {
    const viewer = identity(next)
    const version = next.organization?.revision
    const state = getSnapshot()
    if (state && viewer !== owner) reset()
    else if (state && revision !== version) {
      cancel()
      const filters = { ...state.filters }
      if (!next.organization?.groups?.some(group => group.id === filters.groupId)) filters.groupId = ''
      set({ ...empty(), filters, container: state.container, error: changed() })
    }
    context = next
    owner = viewer
    revision = version
  }
  function watch() {
    const state = getSnapshot()
    if (!state) return
    const current = context.view.getSnapshot()
    const { connection, binding, conversationScope, conversations, conversationsLoaded, conversationCursor } = current
    if (identity(context) !== owner || binding?.instanceId !== context.access?.instanceId || conversationScope !== context.access?.scope
      || connection?.connected && !connection.capabilities?.includes('read') || current.surface === 'classic') return reset()
    if (!conversationsLoaded || conversationCursor || !conversations) return
    const missing = hit => hit.collection === 'active' && !conversations.some(row => row.conversationId === hit.conversationId && row.mainId === hit.mainId)
    if (state.items.some(missing) || state.hit && missing(state.hit)) {
      cancel()
      set({ ...empty(), filters: state.filters, container: state.container, error: unavailable() })
    }
  }
  function edit(patch) {
    const state = getSnapshot()
    cancel()
    set({ ...empty(), filters: { ...state.filters, ...patch }, container: state.container })
  }
  function start() {
    cancel()
    flight = new AbortController()
    return flight.signal
  }
  async function read(filters, options, signal) {
    const { access } = context
    const page = await call('main-conversation-search', { ...requestFor(access, filters), ...options }, signal)
    signal.throwIfAborted()
    if (page?.instanceId !== access.instanceId || page.scope !== access.scope || !Array.isArray(page.items)
      || revision !== undefined && page.revision !== revision || !page.snapshot) throw stale()
    return page
  }
  function failure(error, signal) {
    if (signal.aborted) return
    if (context.access?.onRevoked?.(error) || ['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED',
      'SOURCE_NOT_AUTHORIZED', 'HTTP_401', 'HTTP_403'].includes(error?.code)) return reset()
    const state = getSnapshot()
    const unsupported = ['UNAVAILABLE', 'UNKNOWN_ENDPOINT', 'HTTP_404'].includes(error?.code)
    const message = unsupported ? t('Conversation search is unavailable on this Host.')
      : error.code === 'IDENTITY_CONFLICT' ? changed() : error.code === 'NOT_FOUND' ? unavailable()
        : t('Could not load search results.')
    set({ ...empty(), filters: state.filters, container: state.container, error: message, unsupported })
  }
  async function load({ more = false, restore = false, notice = '' } = {}) {
    const state = getSnapshot()
    const { filters, container } = state
    if (!context.access || !filters.query.trim()) return
    if (filters.from && filters.to && filters.to < filters.from) {
      set({ ...empty(), container, filters, error: t('Choose an end date on or after the start date.'), invalid: true })
      return
    }
    const signal = start()
    const base = more ? state : { ...empty(), filters, container }
    set({ ...base, busy: true, error: '', notice })
    try {
      let { cursor, snapshot, pages } = base
      const items = [...base.items]
      do {
        const page = await read(filters, cursor ? { after: cursor } : {}, signal)
        signal.throwIfAborted()
        if (snapshot && page.snapshot !== snapshot || cursor && cursor === page.cursor) throw stale()
        snapshot = page.snapshot
        cursor = page.cursor
        items.push(...page.items)
        pages++
      } while (restore && cursor && pages < state.pages)
      const selected = restore && items.some(item => item.key === state.selected) ? state.selected : undefined
      if (restore && state.selected && !selected) notice ||= unavailable()
      set({ ...base, pages, cursor, snapshot, items, busy: false, notice, selected,
        scrollTop: selected ? state.scrollTop : 0, focusKey: more ? items[state.items.length]?.key : selected })
    } catch (error) { failure(error, signal) }
  }
  function back() {
    return load({ restore: true })
  }
  async function visit(item, scrollTop, openWork = false) {
    const state = getSnapshot()
    if (state.busy) return
    const signal = start()
    const { access, onSelect, onWork, view } = context
    set({ ...state, busy: true, selected: item.key, scrollTop, notice: '' })
    try {
      const page = await read(state.filters, { locate: item.key }, signal)
      signal.throwIfAborted()
      const hit = page.items[0]
      if (!sameHit(hit, item) || !Array.isArray(page.messages) || hit.messageId && !page.messages.some(message =>
        message.id === hit.messageId && message.sequence === hit.sequence)) throw gone()
      const saved = { ...empty(), filters: state.filters, container: state.container, pages: state.pages,
        selected: item.key, scrollTop, hit }
      if (hit.collection === 'active' && (openWork ? onWork : onSelect)) {
        set({ ...saved, mode: 'away' })
        if (openWork) {
          await onWork(hit)
          return
        }
        await onSelect(hit.conversationId)
        signal.throwIfAborted()
        if (!hit.messageId || view && await focusMessage(context, hit, signal)) return
      }
      let work
      if (openWork) {
        const { mainId, conversationId, workItemId, workBriefId, ticketId } = hit
        const target = { instanceId: access.instanceId, mainId, conversationId, workBriefId, workItemId, ...(ticketId ? { ticketId } : {}) }
        work = await call('work-detail', target, signal)
        signal.throwIfAborted()
        if (Object.keys(target).some(key => work?.[key] !== target[key]) || work.messageId && work.messageId !== hit.messageId) throw gone()
      }
      set({ ...saved, mode: 'original', messages: page.messages, work })
    } catch (error) {
      if (signal.aborted) return
      if (['NOT_FOUND', 'IDENTITY_CONFLICT', 'WORK_VERSION_CHANGED'].includes(error?.code)) {
        return load({ restore: true, notice: unavailable() })
      }
      failure(error, signal)
    }
  }
  return { getSnapshot, subscribe: source.subscribe, connect, watch, open, cancel, close, reset, edit, load, visit, back }
}
