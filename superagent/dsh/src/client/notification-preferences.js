export const NOTIFY_KEY = 'ds-superagent:notify'
export const NOTIFY_CHANGE = 'ds-superagent:notify-change'

export function notificationPreferences() {
  let preferences
  try { preferences = JSON.parse(window.localStorage.getItem(NOTIFY_KEY)) } catch { /* Storage can be unavailable. */ }
  return { enabled: preferences?.enabled !== false, importantResults: preferences?.importantResults === true }
}

export function saveNotificationPreference(name, value) {
  try {
    const updated = { ...notificationPreferences(), [name]: value }
    window.localStorage.setItem(NOTIFY_KEY, JSON.stringify(updated))
    window.dispatchEvent(new window.Event(NOTIFY_CHANGE))
    return true
  } catch { return false }
}

export function subscribeNotifications(refresh) {
  window.addEventListener(NOTIFY_CHANGE, refresh)
  window.addEventListener('storage', refresh)
  return () => {
    window.removeEventListener(NOTIFY_CHANGE, refresh)
    window.removeEventListener('storage', refresh)
  }
}
