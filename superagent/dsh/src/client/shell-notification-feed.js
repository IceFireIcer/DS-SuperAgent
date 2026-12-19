import { dateLocale, t } from './i18n.js'
import { notificationPreferences, subscribeNotifications } from './notification-preferences.js'
import { activityAccessError } from './return-summary.js'

const POLL_MS = 30000
const messages = {
  question: 'Waiting for your answer',
  approval: 'An action needs your approval',
  supervision: 'A task needs your attention',
  review: 'A result is ready for review',
}

function targetFor(item, instanceId, audience) {
  if (!item || Array.isArray(item) || item.instanceId !== instanceId || item.audience !== audience) return
  const { focusId, revision, key, kind } = item
  if (![focusId, revision, key, kind].every(value => typeof value === 'string' && value.trim()) || !Object.hasOwn(messages, kind)) return
  return { instanceId, audience, focusId, revision, key, kind }
}

// A denied system notification must leave the in-app action available.
async function desktop(method, ...args) {
  try { await window.dsSuperagentApp?.[method]?.(...args) } catch { /* The desktop bridge is optional. */ }
}

function notify(target, message) {
  const notice = { sessionId: 'main', target, body: t(message) }
  const lang = dateLocale()
  if (lang.startsWith('zh')) notice.lang = lang
  void desktop('notify', notice)
}

export function watchNotices(instanceId, actions, setList) {
  let preferences = notificationPreferences()
  let inbox
  let request
  let queued = false
  let stopped = false

  function clear() {
    inbox?.unsubscribe?.()
    inbox = undefined
    setList(null)
    void desktop('clearNotifications')
    void desktop('setBadge', 0)
  }

  function createInbox(audience) {
    const seen = new Set()
    const pending = new Map()
    let number = 0
    let reviewsReady = false
    const allowed = target => target.kind !== 'review' || preferences.importantResults
    function publish() {
      setList({ key: audience, items: [...pending.values()], open, dismiss })
      void desktop('setBadge', pending.size)
    }
    function hideReviews() {
      reviewsReady = false
      for (const [key, row] of pending) {
        if (row.target.kind !== 'review') continue
        pending.delete(key)
        seen.delete(key)
      }
      publish()
    }
    function dismiss(key) {
      if (inbox !== current) return
      seen.add(key)
      if (pending.delete(key)) publish()
    }
    async function open(value) {
      if (inbox !== current) return
      try {
        if (value === 'main') return await actions.current.onOpenMain?.()
        const target = targetFor(value, instanceId, audience)
        if (!target || !allowed(target)) return
        // The host can still resolve a notification answered or archived on another device.
        await actions.current.onOpenNotice(target)
        dismiss(target.key)
      } catch (error) {
        if (inbox === current && activityAccessError(error)) {
          cancel()
          clear()
        }
      }
    }
    function merge(items, initial) {
      let changed = initial
      for (const item of items) {
        const target = targetFor(item, instanceId, audience)
        if (!target || !allowed(target) || seen.has(target.key)) continue
        seen.add(target.key)
        const message = messages[target.kind]
        number += 1
        pending.set(target.key, { target, message, number })
        changed = true
        if (!initial && (target.kind !== 'review' || reviewsReady)) notify(target, message)
      }
      reviewsReady = preferences.importantResults
      if (changed) publish()
    }
    const current = { audience, merge, hideReviews, open }
    return current
  }

  function receive(page) {
    if (typeof page?.audience !== 'string' || !page.audience.trim() || !Array.isArray(page.items)) return
    if (inbox && inbox.audience !== page.audience) clear()
    const initial = !inbox
    inbox ??= createInbox(page.audience)
    inbox.merge(page.items, initial)
    // Subscribing drains queued cold-start clicks. Wait for the authorized audience first.
    if (initial) inbox.unsubscribe = window.dsSuperagentApp?.onOpenSession?.(inbox.open)
  }

  async function refresh() {
    if (stopped || !preferences.enabled) return
    if (request) {
      queued = true
      return
    }
    const controller = new window.AbortController()
    request = controller
    try {
      const page = await actions.current.readNotices(instanceId, controller.signal)
      if (!controller.signal.aborted) receive(page)
    } catch (error) {
      if (!controller.signal.aborted && activityAccessError(error)) {
        cancel()
        clear()
      }
    } finally {
      if (request === controller) {
        request = undefined
        if (queued) {
          queued = false
          void refresh()
        }
      }
    }
  }

  function cancel() {
    request?.abort()
    request = undefined
    queued = false
  }
  const unsubscribe = subscribeNotifications(() => {
    const previous = preferences
    preferences = notificationPreferences()
    if (previous.enabled === preferences.enabled && previous.importantResults === preferences.importantResults) return
    if (!preferences.enabled) {
      cancel()
      clear()
    } else {
      if (!preferences.importantResults) inbox?.hideReviews()
      void refresh()
    }
  })
  if (!preferences.enabled) clear()
  const timer = window.setInterval(refresh, POLL_MS)
  window.addEventListener('online', refresh)
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', refresh)
  function stop(identityChanged = false) {
    stopped = true
    cancel()
    unsubscribe()
    window.clearInterval(timer)
    window.removeEventListener('online', refresh)
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', refresh)
    if (inbox || identityChanged) clear()
  }
  return { refresh, stop }
}
