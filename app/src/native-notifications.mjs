import { PRODUCT_NAME } from './product.mjs'

const messages = {
  question: { en: 'Waiting for your answer', 'zh-CN': '等你回答', 'zh-TW': '等待你的回答' },
  approval: { en: 'An action needs your approval', 'zh-CN': '有一项操作等待授权', 'zh-TW': '有一項操作等待授權' },
  supervision: { en: 'A task needs your attention', 'zh-CN': '有一项任务需要你关注', 'zh-TW': '有一項任務需要你留意' },
  review: { en: 'A result is ready for review', 'zh-CN': '有一项成果等待验收', 'zh-TW': '有一項成果等待驗收' },
}
const legacyBodies = new Set([...Object.values(messages.question), 'A new reply is waiting', '有一条新回复', '有一條新回覆'])

function notification(request) {
  if (request?.sessionId !== 'main') throw new Error('Unknown product notification.')
  if (request.target === undefined && legacyBodies.has(request.body)) {
    return { id: 'main', target: 'main', body: request.body }
  }
  const { instanceId, audience, focusId, revision, key, kind } = request.target ?? {}
  const target = { instanceId, audience, focusId, revision, key, kind }
  if (Array.isArray(request.target) || Object.values(target).some(value => typeof value !== 'string' || !value.trim())
    || !Object.hasOwn(messages, kind)) throw new Error('Unknown product notification.')
  const lang = request.lang === 'zh-CN' || request.lang === 'zh-TW' ? request.lang : 'en'
  return { id: JSON.stringify(target), target, body: messages[kind][lang] }
}

export function createNativeNotifications({ Notification, onOpen, icon }) {
  // Keep dismissed identities until the audience changes so reconnects cannot re-alert them.
  const notices = new Map()
  const pending = []
  const clear = () => {
    const active = [...notices.values()]
    notices.clear()
    pending.length = 0
    for (const notice of active) {
      try { notice?.close() } catch { /* The system may have already removed it. */ }
    }
  }
  return {
    show(request) {
      const { id, target, body } = notification(request)
      if (id !== 'main' && notices.has(id)) return
      if (!Notification.isSupported()) throw new Error('This desktop does not provide native notifications.')
      const notice = new Notification({ title: PRODUCT_NAME, body, icon })
      const previous = notices.get(id)
      notices.set(id, notice)
      previous?.close()
      const release = () => {
        if (notices.get(id) !== notice) return
        if (id === 'main') notices.delete(id)
        else notices.set(id, null)
      }
      const failed = () => { if (notices.get(id) === notice) notices.delete(id) }
      notice.once('click', () => {
        if (notices.get(id) !== notice) return
        release()
        pending.push(target)
        onOpen()
      })
      notice.once('close', release)
      notice.once('failed', failed)
      try { notice.show() }
      catch (error) { failed(); throw error }
    },
    hasPending: () => pending.length > 0,
    takeOpen: () => pending.shift() ?? null,
    clear,
    dispose: clear,
  }
}
