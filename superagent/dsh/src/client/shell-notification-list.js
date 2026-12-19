import { createElement as h, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem } from './anchored-menu.js'
import { CloseIcon, UnreadIcon } from './icons.js'
import { t } from './i18n.js'

export function NotificationList({ items, open, dismiss }) {
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef(null)
  const panel = useRef(null)
  const previousFocus = useRef(null)
  const id = useId()
  const label = t('Notifications ({count})', { count: items.length })
  useLayoutEffect(() => {
    if (expanded) panel.current?.querySelector('[data-notice-key]')?.focus({ preventScroll: true })
  }, [expanded])
  useEffect(() => {
    if (!expanded) return
    const outside = event => {
      if (!trigger.current?.contains(event.target) && !panel.current?.contains(event.target)) setExpanded(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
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
      setExpanded(true)
    } else if (expanded) {
      const selector = event.target.hasAttribute('data-notice-dismiss') ? '[data-notice-dismiss]' : '[data-notice-key]'
      focusMenuItem(event, panel.current, selector)
    }
  }
  function remove(key, index) {
    const buttons = panel.current.querySelectorAll('[data-notice-dismiss]')
    const next = buttons[index + 1] ?? buttons[index - 1] ?? previousFocus.current
    next?.focus?.()
    dismiss(key)
  }
  return createPortal(h('div', { className: 'bt-notifications', onKeyDown: keyDown,
    onFocus: event => {
      if (event.relatedTarget?.nodeType && !event.currentTarget.contains(event.relatedTarget)) previousFocus.current = event.relatedTarget
    } },
  h('button', { type: 'button', ref: trigger, 'data-notice-toggle': '', title: label, 'aria-label': label,
    'aria-expanded': expanded, 'aria-controls': expanded ? id : undefined, onClick: () => setExpanded(!expanded) },
  h(UnreadIcon), h('span', { 'aria-live': 'polite' }, items.length > 99 ? '99+' : items.length)),
  expanded ? h('ul', { id, ref: panel, 'aria-label': label }, items.map(({ target, message, number }, index) =>
    h('li', { key: target.key },
      h('button', { type: 'button', 'data-notice-key': target.key, onClick: () => { collapse(); void open(target) } },
        h('span', null, number), t(message)),
      h('button', { type: 'button', 'data-notice-dismiss': target.key, title: t('Dismiss'),
        'aria-label': t('Dismiss notification {number}', { number }), onClick: () => remove(target.key, index) }, h(CloseIcon))))) : null), document.body)
}

export const NOTIFICATION_CSS = `
body:has(>.bt-notifications) :is(.bt-work-detail>header,.bt-workbench-panel>.bt-workbench-nav,[data-slot="conversation.header"] header:has(.bt-pages)){padding-inline-end:88px}
.bt-notifications{--bt-notice-top:var(--dsh-frame-chrome-top,0px);position:fixed;top:calc(var(--bt-notice-top) + 7px);right:12px;z-index:30;pointer-events:auto;-webkit-app-region:no-drag;font:var(--bt-font-body)/1.4 var(--bt-font);font-variant-numeric:tabular-nums;color:var(--bt-ink)}
html[data-windows-titlebar]:not([data-fullscreen]) .bt-notifications{--bt-notice-top:max(var(--dsh-frame-chrome-top,0px),var(--dsh-windows-titlebar-height,0px))}
.bt-notifications button{display:flex;align-items:center;justify-content:center;gap:6px;min-width:34px;min-height:34px;padding:5px 8px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:inherit;font:inherit;cursor:pointer;-webkit-app-region:no-drag}
.bt-notifications button svg{width:17px;height:17px;flex:none}
.bt-notifications [data-notice-toggle]{color:var(--bt-accent-text);background:var(--bt-active);font-weight:600}
.bt-notifications button:hover,.bt-notifications button[aria-expanded=true]{background:var(--bt-hover)}
.bt-notifications button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-notifications ul{position:absolute;right:0;top:calc(100% + 6px);box-sizing:border-box;list-style:none;width:328px;max-height:min(420px,calc(100vh - var(--bt-notice-top) - 64px));overflow:auto;overscroll-behavior:contain;margin:0;padding:6px;border-radius:var(--bt-radius-card);border:1px solid var(--bt-line-2);background:var(--bt-card);box-shadow:var(--bt-glass-shadow)}
.bt-notifications li{display:flex;align-items:center;gap:4px}
.bt-notifications li+li{margin-top:2px}
.bt-notifications [data-notice-key]{flex:1;min-width:0;justify-content:flex-start;text-align:start;overflow-wrap:anywhere}
.bt-notifications [data-notice-key] span,.bt-notifications [data-notice-dismiss]{color:var(--bt-ink-2)}
`
