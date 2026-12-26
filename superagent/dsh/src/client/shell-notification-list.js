import { createElement as h, Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem } from './anchored-menu.js'
import { CloseIcon } from './icons.js'
import { t } from './i18n.js'
import { useViewport, viewBottom } from './motion.js'

export function NotificationList({ items, ...props }) {
  if (!items?.length) return null
  // The feed can retire one audience and publish another in the same React update.
  return h(NotificationBadge, { ...props, key: items[0].target.audience, items })
}

function stopPropagation(event) {
  event.stopPropagation()
}

function NotificationBadge({ items, open, dismiss, onExpandedChange }) {
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef(null)
  const panel = useRef(null)
  const previousFocus = useRef(null)
  const viewport = useViewport()
  const id = useId()
  const label = t('Notifications ({count})', { count: items.length })
  useLayoutEffect(() => {
    if (!expanded) return
    onExpandedChange?.(true)
    return () => onExpandedChange?.(false)
  }, [expanded, onExpandedChange])
  useLayoutEffect(() => {
    if (!expanded) return
    const anchor = trigger.current.closest('.bt-island-item') ?? trigger.current
    const list = panel.current
    const place = event => {
      if (event?.target === list) return
      const rect = anchor.getBoundingClientRect()
      const view = window.visualViewport
      const start = (view?.offsetLeft ?? 0) + 8
      const available = Math.max(0, (view?.width ?? window.innerWidth) - 16)
      const width = Math.min(328, available)
      const left = Math.max(start, Math.min(rect.left + (rect.width - width) / 2, start + available - width))
      const top = rect.bottom + 8
      list.style.left = left + 'px'
      list.style.top = top + 'px'
      list.style.width = width + 'px'
      list.style.maxHeight = Math.max(0, Math.min(420, viewBottom() - top - 8)) + 'px'
    }
    place()
    const observer = window.ResizeObserver && new window.ResizeObserver(place)
    observer?.observe(anchor.closest('.bt-pages') ?? anchor)
    anchor.addEventListener('animationend', place)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer?.disconnect()
      anchor.removeEventListener('animationend', place)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [expanded, viewport])
  useLayoutEffect(() => {
    if (expanded) panel.current?.querySelector('[data-notice-key]')?.focus({ preventScroll: true })
  }, [expanded])
  useEffect(() => {
    if (!expanded) return
    const outside = event => {
      if (!trigger.current?.contains(event.target) && !panel.current?.contains(event.target)) setExpanded(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [expanded])
  function collapse() {
    setExpanded(false)
    trigger.current?.focus({ preventScroll: true })
  }
  function keyDown(event) {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return
    if (event.key === 'Escape' && expanded) {
      event.preventDefault()
      event.stopPropagation()
      collapse()
    } else if (!expanded && event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      setExpanded(true)
    } else if (expanded) {
      event.stopPropagation()
      const selector = event.target.hasAttribute('data-notice-dismiss') ? '[data-notice-dismiss]' : '[data-notice-key]'
      focusMenuItem(event, panel.current, selector)
    }
  }
  function remove(key, index) {
    const buttons = panel.current.querySelectorAll('[data-notice-dismiss]')
    const fallback = previousFocus.current?.isConnected ? previousFocus.current : trigger.current.parentElement.querySelector('[data-page=main]')
    const next = buttons[index + 1] ?? buttons[index - 1] ?? fallback
    next?.focus()
    dismiss(key)
  }
  return h(Fragment, null,
    h('button', { type: 'button', ref: trigger, 'data-notice-toggle': '', title: label, 'aria-label': label,
      'aria-expanded': expanded, 'aria-controls': expanded ? id : undefined, onKeyDown: keyDown,
      onFocus: event => {
        const from = event.relatedTarget
        if (from?.nodeType && !panel.current?.contains(from)) previousFocus.current = from
      },
      onPointerDown: stopPropagation,
      onClick: event => { event.stopPropagation(); setExpanded(value => !value) } },
    h('span', { 'aria-live': 'polite' }, items.length > 99 ? '99+' : items.length)),
    expanded ? createPortal(h('ul', { id, ref: panel, className: 'bt-notifications', 'aria-label': label,
      onKeyDown: keyDown, onPointerDown: stopPropagation, onClick: stopPropagation, onWheel: stopPropagation },
    items.map(({ target, message, number }, index) => h('li', { key: target.key },
      h('button', { type: 'button', 'data-notice-key': target.key, onClick: () => { collapse(); void open(target) } },
        h('span', null, number), t(message)),
      h('button', { type: 'button', 'data-notice-dismiss': target.key, title: t('Dismiss'),
        'aria-label': t('Dismiss notification {number}', { number }), onClick: () => remove(target.key, index) }, h(CloseIcon))))), document.body) : null)
}

export const NOTIFICATION_CSS = `
.bt-island-item[data-entry=main]>button[data-notice-toggle]{position:absolute;top:1px;right:1px;z-index:1;box-sizing:border-box;display:flex;align-items:center;justify-content:center;min-width:18px;min-height:18px;width:auto;height:18px;padding:0 4px;border:0;border-radius:999px;corner-shape:round;box-shadow:0 0 0 1px var(--bt-surface-raised);background:var(--bt-accent);color:var(--bt-accent-ink);font:650 11px/1 var(--bt-font);font-variant-numeric:tabular-nums;cursor:pointer;-webkit-app-region:no-drag}
.bt-island-item button[data-notice-toggle]:is(:hover,[aria-expanded=true]){box-shadow:0 0 0 1px var(--bt-surface-raised),0 0 0 2px var(--bt-focus)}
.bt-island-item button[data-notice-toggle]:focus-visible{outline:2px solid var(--bt-focus);outline-offset:0}
.bt-notifications{position:fixed;z-index:30;box-sizing:border-box;list-style:none;overflow:auto;overscroll-behavior:contain;margin:0;padding:6px;border-radius:var(--bt-radius-card);border:1px solid var(--bt-line-2);background:var(--bt-card);box-shadow:var(--bt-glass-shadow);pointer-events:auto;-webkit-app-region:no-drag;font:var(--bt-font-body)/1.4 var(--bt-font);font-variant-numeric:tabular-nums;color:var(--bt-ink)}
.bt-notifications button{display:flex;align-items:center;justify-content:center;gap:6px;min-width:34px;min-height:34px;padding:5px 8px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:inherit;font:inherit;cursor:pointer;-webkit-app-region:no-drag}
.bt-notifications button svg{width:17px;height:17px;flex:none}
.bt-notifications button:hover{background:var(--bt-hover)}
.bt-notifications button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-notifications li{display:flex;align-items:center;gap:4px}
.bt-notifications li+li{margin-top:2px}
.bt-notifications [data-notice-key]{flex:1;min-width:0;justify-content:flex-start;text-align:start;overflow-wrap:anywhere}
.bt-notifications [data-notice-key] span,.bt-notifications [data-notice-dismiss]{color:var(--bt-ink-2)}
`
