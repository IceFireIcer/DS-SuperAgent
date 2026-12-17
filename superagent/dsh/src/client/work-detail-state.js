import { createSource } from './sources.js'
import { t } from './i18n.js'

export const detailKind = 'superagent-work-detail'
export const detailTabId = 'ds-superagent/work-detail'

const scopeKey = state => JSON.stringify([state.surface, state.connection?.address, state.connection?.client?.id,
  state.binding?.instanceId, state.conversationScope, state.conversationId, state.binding?.mainId])

function capture(node, workItemId, route) {
  const scroll = node.closest('.bt-work-results,.bt-main-history,[data-conversation-scroll]')
  return { node, route, workItemId, top: scroll ? node.getBoundingClientRect().top - scroll.getBoundingClientRect().top : null }
}

function restore(anchor) {
  if (!anchor) return
  const node = anchor.node.isConnected ? anchor.node : [...document.querySelectorAll('[data-open-work]')]
    .find(button => button.dataset.openWork === anchor.workItemId)
  if (!node) {
    document.querySelector('.bt-work-filter,#main-message')?.focus({ preventScroll: true })
    return
  }
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true
  }
  const scroll = node.closest('.bt-work-results,.bt-main-history,[data-conversation-scroll]')
  if (scroll && anchor.top !== null) scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - anchor.top
  node.focus({ preventScroll: true })
  node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

export function createWorkDetails({ view, call, revoke, report, navigate, earlier }) {
  const selection = createSource(null)
  const origin = createSource(null)
  let active
  let next
  let flight
  let tab
  let sidebar
  let mode
  let nextRead = 0
  let visit = 0
  let scope = scopeKey(view.getSnapshot())

  function close(focus = true) {
    const current = active
    active = next = undefined
    flight?.abort()
    flight = undefined
    selection.set(null)
    const previous = tab
    tab = undefined
    mode = undefined
    if (previous && !previous.signal.aborted) previous.actions.close()
    if (focus && current) {
      const ticket = visit
      requestAnimationFrame(() => {
        if (ticket === visit && !active && current.anchor.route === view.getSnapshot().route) restore(current.anchor)
      })
    }
  }

  function reset() {
    visit++
    origin.set(null)
    close(false)
  }

  const gone = () => {
    close()
    report(new Error(t('This work item is no longer available.')))
  }

  async function read() {
    const current = active
    if (!current) return
    flight?.abort()
    const request = new AbortController()
    flight = request
    const { target } = current
    try {
      const detail = await call('work-detail', target, request.signal)
      if (flight !== request || current !== active) return
      if (!detail || Object.entries(target).some(([key, value]) => detail[key] !== value)) return gone()
      const prior = selection.getSnapshot()?.detail
      if ((detail.directionVersion ?? 0) < current.version
        || prior?.assignment?.revision > detail.assignment?.revision && prior.directionVersion === detail.directionVersion) {
        selection.set(state => ({ ...state, detail: null, error: t('Work changed. Refresh to check the latest direction.') }))
        return
      }
      current.version = detail.directionVersion ?? 0
      selection.set(state => ({ ...state, detail, error: '' }))
      return detail
    } catch (error) {
      if (flight !== request || current !== active || revoke(error)) return
      if (['NOT_FOUND', 'IDENTITY_CONFLICT', 'INCOMPLETE_STATE'].includes(error.code)) return gone()
      const message = error.code === 'UNAVAILABLE' ? 'This Host does not provide work details.'
        : error.code === 'WORK_VERSION_CHANGED' ? 'Work changed. Refresh to check the latest direction.' : 'Could not load work details.'
      selection.set(state => ({ ...state, detail: null, error: t(message) }))
    } finally {
      if (flight === request) {
        flight = undefined
        nextRead = Date.now() + 5000
      }
    }
  }

  function present() {
    const state = view.getSnapshot()
    if (!active || state.route !== 'main' || state.connection?.connected || !state.binding?.mainSessionId
      || sidebar?.mounted?.getSnapshot() !== state.binding.mainSessionId) return
    const destination = window.innerWidth < 1280 ? 'float' : 'sidebar'
    if (mode === destination) return
    mode = destination
    selection.set(snapshot => ({ ...snapshot, native: true }))
    try {
      sidebar.openContent(detailKind, { selection: active.key }, { key: 'selection', destination })
    } catch (error) { close(); report(error) }
  }

  function display(current) {
    if (!view.getSnapshot().binding || current.scope !== scope) return
    active = current
    next = undefined
    mode = undefined
    selection.set({ target: current.target, pinned: false, native: false, detail: null, error: '' })
    present()
    void read()
  }

  function open(node, item) {
    const state = view.getSnapshot()
    if (!state.binding || !item.workItemId) return
    const { instanceId, mainId } = state.binding
    const target = { instanceId, conversationId: state.conversationId ?? 'main', workItemId: item.workItemId,
      ...(mainId ? { mainId } : {}), ...(item.workBriefId ? { workBriefId: item.workBriefId } : {}),
      ...(item.ticketId ? { ticketId: item.ticketId } : {}) }
    const current = { target, scope, key: ++visit, anchor: capture(node, item.workItemId, state.route), version: item.directionVersion ?? 0 }
    origin.set(null)
    if (selection.getSnapshot()?.pinned) {
      next = current
      selection.set(snapshot => ({ ...snapshot, pendingSelection: active.target.workItemId !== target.workItemId }))
      if (tab && !tab.visible && state.route === 'main') { mode = undefined; present() }
      return
    }
    display(current)
  }

  function pin() {
    if (next) return display(next)
    if (active) selection.set(state => ({ ...state, pinned: !state.pinned }))
  }

  function sync() {
    const state = view.getSnapshot()
    if (scopeKey(state) !== scope) {
      scope = scopeKey(state)
      reset()
      return
    }
    if (origin.getSnapshot() && state.route !== 'main') origin.set(null)
    if (!active) return
    if (state.route !== active.anchor.route && !selection.getSnapshot().pinned) return close(false)
    if (state.route === 'main') present()
    const { workItemId } = active.target
    const card = state.works.find(work => (work.brief.workItemId ?? work.brief.id) === workItemId)
    const row = state.boardItems?.find(item => item.id === workItemId)
    const version = Math.max(card?.control?.ticketVersion ?? 0, row?.directionVersion ?? 0)
    if (version > active.version) {
      active.version = version
      selection.set(snapshot => ({ ...snapshot, detail: null }))
      void read()
    }
  }

  async function openOriginal() {
    const current = active
    const detail = await read()
    if (!detail?.messageId || current !== active) return
    const visitId = visit
    close(false)
    if (current.anchor.route !== 'main') navigate('main')
    const entry = { anchor: current.anchor, messageId: detail.messageId }
    origin.set(entry)
    const valid = () => visit === visitId && origin.getSnapshot() === entry
    const message = () => view.getSnapshot().messages.find(row => row.id === detail.messageId && row.role === 'user')
    while (valid() && !message()) {
      const before = view.getSnapshot().messageBefore
      if (!before) break
      await earlier()
      if (view.getSnapshot().messageBefore === before) break
    }
    requestAnimationFrame(() => {
      if (!valid()) return
      const target = [...document.querySelectorAll('[data-main-message-id]')].find(node => node.dataset.mainMessageId === detail.messageId)
      if (target) {
        target.tabIndex = -1
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'center' })
      } else {
        origin.set({ ...entry, fallback: message()?.text || t('Original message link unavailable.') })
        document.querySelector('.bt-work-return button')?.focus()
      }
    })
  }

  function back() {
    const entry = origin.getSnapshot()
    if (!entry) return
    const ticket = ++visit
    origin.set(null)
    if (entry.anchor.route !== view.getSnapshot().route) navigate(entry.anchor.route)
    requestAnimationFrame(() => { if (ticket === visit) restore(entry.anchor) })
  }

  function bindTab(owner) {
    if (!active || owner.navigation?.params?.selection !== active.key) return
    tab = owner
    const removed = () => {
      if (tab?.signal !== owner.signal) return
      tab = undefined
      if (selection.getSnapshot()?.native) close()
    }
    owner.signal.addEventListener('abort', removed, { once: true })
    return () => owner.signal.removeEventListener('abort', removed)
  }

  function install(controller) {
    sidebar = controller
    scope = scopeKey(view.getSnapshot())
    const unsubscribe = view.subscribe(sync)
    const mounted = sidebar?.mounted?.subscribe(() => {
      mode = undefined
      requestAnimationFrame(present)
    })
    window.addEventListener('resize', present)
    return () => {
      unsubscribe()
      mounted?.()
      window.removeEventListener('resize', present)
      reset()
      sidebar = undefined
    }
  }

  function poll() {
    if (active && !flight && Date.now() >= nextRead) void read()
  }

  return { selection, origin, open, close, pin, read, openOriginal, back, bindTab, install, reset, poll }
}
