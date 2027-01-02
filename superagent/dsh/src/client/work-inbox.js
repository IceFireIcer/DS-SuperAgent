import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { t } from './i18n.js'

function pendingItem(row, binding) {
  const work = row.work
  if (!row.id || !row.revision || !work?.ticketId || !work.workItemId || !work.workBriefId
    || work.instanceId !== binding.instanceId || work.conversationId !== binding.conversationId || work.mainId !== binding.mainId) return
  const item = { ...work, title: row.goal, source: [row.projectName, row.conversationTitle, work.ticketId].filter(Boolean).join(' · '),
    key: JSON.stringify([work.instanceId, work.mainId, work.ticketId, work.generation, row.id, row.revision]) }
  const question = row.question
  if (row.kind === 'question' && !row.incomplete && question?.attention?.status === 'waiting'
    && question.attention.id && question.attention.version && question.assignment?.id && work.generation
    && question.assignment.generation === work.generation && question.ticketId === work.ticketId
    && (!question.attention.assignmentId || question.attention.assignmentId === question.assignment.id)
    && (!question.attention.sessionId || question.attention.sessionId === question.assignment.sessionId)
    && question.workItemId === work.workItemId) {
    return { ...item, kind: 'question', attentionId: question.attention.id, attentionVersion: question.attention.version,
      assignmentId: question.assignment.id, generation: question.assignment.generation, revision: row.revision, description: row.title }
  }
  if (row.kind === 'approval' && row.approvalId) {
    return { ...item, kind: 'approval', focusId: row.id, revision: row.revision, description: row.operation?.action }
  }
  if (row.kind === 'review' && row.reportId && row.resultVersion) {
    return { ...item, kind: 'result', focusId: row.id, revision: row.revision, reportId: row.reportId,
      resultVersion: row.resultVersion, description: row.reportId }
  }
}

export async function readWorkInbox(call, binding, signal) {
  const rows = new Map()
  const seen = new Set()
  let after
  do {
    const page = await call('decision-center', { instanceId: binding.instanceId, limit: 25, ...(after ? { after } : {}) }, signal)
    signal.throwIfAborted()
    if (page.instanceId !== binding.instanceId || !Array.isArray(page.items)) throw new Error('Invalid decision page')
    for (const row of page.items) {
      const item = pendingItem(row, binding)
      if (item) rows.set(row.id, item)
    }
    after = page.cursor
    if (after && seen.has(after)) throw new Error('Stale decision page')
    seen.add(after)
  } while (after)
  return [...rows.values()]
}

export function useWorkInbox(source, dismiss) {
  const [items, setItems] = useState(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const flight = useRef(null)
  const keyboard = useRef(false)
  const leaveTimer = useRef(null)
  const menu = useAnchoredMenu({ dismiss, minWidth: 352 })
  const expanded = menu.isOpen
  const restoring = useRef(false)
  const count = items?.length ?? 0

  async function read() {
    flight.current?.abort()
    const controller = new window.AbortController()
    flight.current = controller
    setBusy(true)
    try {
      const rows = await source.read(controller.signal)
      if (controller.signal.aborted) return
      setItems(rows)
      setFailed(false)
      return rows
    } catch {
      if (!controller.signal.aborted) { setItems(null); setFailed(true) }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  useEffect(() => {
    if (!source) return
    void read()
    window.addEventListener('online', read)
    window.addEventListener('focus', read)
    return () => {
      flight.current?.abort()
      window.removeEventListener('online', read)
      window.removeEventListener('focus', read)
    }
  }, [source?.identity, source?.position])
  useLayoutEffect(() => {
    if (menu.isOpen && menu.shownPlace && keyboard.current) {
      keyboard.current = false
      menu.menu.current?.querySelector('button')?.focus({ preventScroll: true })
    }
  }, [menu.isOpen, menu.shownPlace])
  useEffect(() => {
    if (!expanded) return
    const outside = event => {
      if (!menu.button.current?.parentElement?.contains(event.target) && !menu.menu.current?.contains(event.target)) menu.hide()
    }
    const escape = event => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      clearTimeout(leaveTimer.current)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [expanded])

  function leave() {
    clearTimeout(leaveTimer.current)
    leaveTimer.current = setTimeout(() => {
      if (!menu.menu.current?.contains(document.activeElement) && !menu.button.current?.parentElement?.contains(document.activeElement)) menu.hide()
    }, 160)
  }

  function show(focus = false) {
    clearTimeout(leaveTimer.current)
    if (!count || dismiss || restoring.current) return
    if (focus && menu.menu.current) return menu.menu.current.querySelector('button')?.focus()
    keyboard.current = focus
    menu.open()
  }
  function close() {
    restoring.current = true
    menu.close()
    restoring.current = false
  }
  function keyDown(event) {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return
    if (event.key === 'ArrowDown' && count && !menu.menu.current?.contains(event.target)) {
      event.preventDefault()
      event.stopPropagation()
      show(true)
    } else if (menu.menu.current?.contains(event.target)) focusMenuItem(event, menu.menu.current, 'button:enabled')
  }
  async function activate(item) {
    if (busy) return
    const fresh = (await read())?.find(row => row.key === item.key)
    if (!fresh || !menu.menu.current?.isConnected) return
    close()
    source.open(fresh, menu.button.current)
  }
  const labels = { question: 'Answer question', approval: 'Review approval', result: 'Review result' }
  const badge = count > 0 && h('button', { type: 'button', 'data-pending-work': '', className: 'bt-work-inbox-badge',
    'aria-label': t('Pending decisions · {count}', { count }), 'aria-expanded': expanded, 'aria-haspopup': 'dialog',
    onPointerEnter: () => show(), onPointerLeave: leave,
    onClick: event => { event.stopPropagation(); show(true) }, onKeyDown: keyDown }, count > 99 ? '99+' : count)
  const panel = menu.isOpen && menu.shownPlace && createPortal(h('section', { className: 'bt-work-inbox', 'data-work-inbox': '',
    style: menu.shownPlace, ref: menu.menu, role: 'dialog', 'aria-label': t('Pending decisions'), onKeyDown: keyDown,
    onPointerEnter: () => clearTimeout(leaveTimer.current), onPointerLeave: leave },
  failed && h('p', { role: 'alert' }, t('Pending work unavailable.')),
  !count && !busy && !failed && h('p', { role: 'status' }, t('No pending decisions.')),
  h('ul', null, items?.map(item => h('li', { key: item.key }, h('button', { type: 'button', 'aria-disabled': busy,
    onClick: () => void activate(item) }, h('strong', null, item.title), h('span', null, item.source),
  h('span', null, t(labels[item.kind]), ' · ', item.description)))))), document.body)
  return { seat: { ref: menu.button, 'aria-expanded': count ? expanded : undefined, 'aria-haspopup': count ? 'dialog' : undefined,
    onPointerEnter: () => show(), onPointerLeave: leave, onFocus: () => show(), onKeyDown: keyDown },
    badge, panel, expanded, count: items?.length, hide: menu.hide }
}

export const WORK_INBOX_CSS = `
.bt-pages .bt-island .bt-work-inbox-badge{position:absolute;z-index:2;right:0;top:1px;box-sizing:border-box;min-width:18px;min-height:18px;height:18px;padding:0 4px;display:grid;place-items:center;border:0;border-radius:999px;background:var(--bt-warn);color:var(--bt-card);font:600 var(--bt-font-caption)/1 var(--bt-font)}
.bt-work-inbox{position:fixed;z-index:1000;box-sizing:border-box;padding:8px;overflow:auto;overscroll-behavior:contain;background:var(--bt-surface-raised);color:var(--bt-ink);font:400 var(--bt-font-body)/1.5 var(--bt-font);border:1px solid var(--bt-line);border-radius:var(--bt-radius-card);box-shadow:var(--bt-shadow-md);-webkit-app-region:no-drag}
.bt-work-inbox ul{list-style:none;margin:0;padding:0}
.bt-work-inbox li+li{border-top:1px solid var(--bt-line)}
.bt-work-inbox button{display:flex;flex-direction:column;align-items:flex-start;width:100%;gap:2px;padding:8px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer;overflow-wrap:anywhere}
.bt-work-inbox button:hover{background:var(--bt-surface-hover)}
.bt-work-inbox button:focus-visible,.bt-work-inbox-badge:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-work-inbox strong{font-weight:500}
.bt-work-inbox span{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
`
