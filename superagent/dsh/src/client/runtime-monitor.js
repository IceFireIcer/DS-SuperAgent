import { productCall } from './api.js'

export const runtimeConnectionKey = value => value?.connected
  ? JSON.stringify([value.address, value.instanceId, value.client?.id]) : 'local'

export function connectionFailure(error) {
  if (window.navigator.onLine === false) return 'offline'
  if (['NETWORK', 'RUNTIME_CLOSED', 'HTTP_502', 'HTTP_503', 'HTTP_504'].includes(error?.code)
    || error?.message?.includes('Could not reach the authorized Host.')) return 'unreachable'
  return null
}

// Keep one in-memory snapshot. The enclosing product invalidates its epoch on every change of Main or access.
export function createRuntimeMonitor({ view, epoch, active, revoke, call = productCall }) {
  let request = 0
  let pending = false
  let pages = 1
  let next = 0
  const update = fields => view.set(state => ({ ...state, runtime: { ...state.runtime, ...fields } }))
  const reset = () => {
    request++
    pending = false
    pages = 1
    next = 0
    return { runtime: null }
  }
  const lost = reason => {
    if (!reason || !active()) return
    request++
    pending = false
    next = 0
    update({ connection: reason, loading: false })
  }
  const connected = () => {
    if (!active() || window.navigator.onLine === false) return
    const { runtime, route } = view.getSnapshot()
    const recovering = ['offline', 'unreachable', 'bridge'].includes(runtime?.connection)
    const connection = recovering && (route === 'health' || runtime?.snapshot) ? 'catchup' : 'online'
    if (runtime?.connection !== 'catchup') update({ connection, lastContact: Date.now() })
    if (connection === 'catchup') void read()
  }
  const read = async (more = false) => {
    const state = view.getSnapshot()
    if (pending || !active() || !state.binding) return
    if (window.navigator.onLine === false) { lost('offline'); return }
    const { instanceId } = state.binding
    const conversationId = state.conversationId ?? 'main'
    const mainId = state.conversations.find(item => item.conversationId === conversationId)?.mainId
      ?? (state.binding.conversationId === conversationId ? state.binding.mainId : undefined)
    const scope = runtimeConnectionKey(state.connection)
    const session = epoch()
    const token = ++request
    const current = () => active() && token === request && session === epoch()
      && runtimeConnectionKey(view.getSnapshot().connection) === scope
      && view.getSnapshot().binding?.instanceId === instanceId
      && (view.getSnapshot().conversationId ?? 'main') === conversationId
    pending = true
    update({ loading: true, issue: null })
    try {
      const rows = new Map()
      const seen = new Set()
      const count = pages + Number(more)
      let first, cursor, loaded = 0
      do {
        const page = await call('runtime-health', { instanceId, conversationId, ...(cursor ? { after: cursor } : {}) })
        if (!current()) return
        if (page?.instanceId !== instanceId || page.conversationId !== conversationId || !page.mainId
          || mainId && page.mainId !== mainId || !Array.isArray(page.work)) {
          update({ snapshot: null, issue: 'unavailable' })
          return
        }
        first ??= page
        if (first.mainId !== page.mainId || first.epoch !== page.epoch || page.cursor && seen.has(page.cursor)) {
          throw new Error('Inconsistent health snapshot')
        }
        for (const item of page.work) rows.set(item.id, item)
        cursor = page.cursor
        if (cursor) seen.add(cursor)
        loaded++
      } while (cursor && loaded < count)
      const previous = view.getSnapshot().runtime?.snapshot
      if (previous && previous.mainId === first.mainId && (first.epoch < previous.epoch
        || first.epoch === previous.epoch && Number(first.position) < Number(previous.position))) {
        update({ issue: 'stale' })
        return
      }
      pages = loaded
      update({ snapshot: { ...first, work: [...rows.values()], cursor }, connection: 'online', lastContact: Date.now(), issue: null })
    } catch (error) {
      if (!current() || revoke(error)) return
      const reason = connectionFailure(error)
      if (reason) update({ connection: reason })
      else update({ issue: ['UNAVAILABLE', 'NOT_FOUND', 'HTTP_404'].includes(error.code) ? 'unavailable' : 'stale', connection: 'online' })
    } finally {
      if (token === request) {
        pending = false
        next = Date.now() + 10_000
        if (current()) update({ loading: false })
      }
    }
  }
  const poll = () => {
    if (view.getSnapshot().route === 'health' && Date.now() >= next) void read()
  }
  return { reset, read, poll, connected, lost }
}
