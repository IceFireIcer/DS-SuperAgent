import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CloseIcon } from './icons.js'
import { t } from './i18n.js'
import { MenuSelect } from './menu-select.js'

export function DetailTabs({ details, selection, prefix }) {
  const tabs = useSyncExternalStore(details.tabs.subscribe, details.tabs.getSnapshot, details.tabs.getSnapshot)
  const strip = useRef(null)
  const drag = useRef(null)
  const [drop, setDrop] = useState(null)
  const [overflow, setOverflow] = useState(false)
  function cancelDrag() {
    drag.current = null
    setDrop(null)
  }
  useLayoutEffect(() => {
    const node = strip.current
    const measure = () => {
      const first = node.firstElementChild
      const last = node.lastElementChild
      if (node.clientWidth) setOverflow(Boolean(first && last && last.offsetLeft + last.offsetWidth - first.offsetLeft > node.clientWidth - 16))
    }
    const observer = window.ResizeObserver && new window.ResizeObserver(measure)
    observer?.observe(node)
    window.addEventListener('resize', measure)
    measure()
    if (drag.current && !tabs.some(tab => tab.id === drag.current)) cancelDrag()
    node.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [selection.id, tabs])
  function keyDown(event, index) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape' && drag.current) {
      event.preventDefault()
      return cancelDrag()
    }
    if (event.key === 'Delete' && !event.shiftKey) {
      event.preventDefault()
      if (!event.repeat) details.closeTab(tabs[index].id, false, true)
      return
    }
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key]
    if (!Number.isInteger(next)) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.shiftKey) details.selectTab(tabs[(next + tabs.length) % tabs.length].id, true)
    else if (tabs[next]) details.moveTab(tabs[index].id, tabs[next].id, next > index)
  }
  const names = tabs.map(tab => tabs.some(other => tab.id !== other.id && other.title === tab.title)
    ? tab.title + ' · ' + tab.workItemId : tab.title)
  return h('div', { className: 'bt-detail-strip' },
    h('div', { ref: strip, className: 'bt-detail-tabs', role: 'tablist', 'aria-label': t('Panel tabs') },
    tabs.map((tab, index) => {
      const active = selection.id === tab.id
      const label = names[index]
      const id = prefix + '-' + tab.id
      return h('div', { key: id, role: 'presentation', 'data-active': active || undefined,
        'data-drop': drop?.id === tab.id ? drop.side : undefined,
        onDragOver: event => {
          if (!drag.current || drag.current === tab.id) return setDrop(null)
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          const side = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
          if (drop?.id !== tab.id || drop.side !== side) setDrop({ id: tab.id, side })
        },
        onDrop: event => {
          event.preventDefault()
          if (drop?.id === tab.id) details.moveTab(drag.current, tab.id, drop.side === 'after')
          cancelDrag()
        } },
        h('button', { type: 'button', role: 'tab', id, draggable: true, title: label, 'aria-selected': active, tabIndex: active ? 0 : -1,
          'aria-keyshortcuts': 'Delete Shift+ArrowLeft Shift+ArrowRight Shift+Home Shift+End',
          onKeyDown: event => keyDown(event, index), onDragEnd: cancelDrag,
          onDragStart: event => {
            drag.current = tab.id
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData?.('application/x-superagent-work-tab', String(tab.id))
            }
          },
          'aria-posinset': index + 1, 'aria-setsize': tabs.length, 'aria-controls': active ? id + '-panel' : undefined,
          onClick: () => details.selectTab(tab.id) }, label),
        h('button', { type: 'button', 'data-close-tab': tab.id, 'data-active': active || undefined,
          title: t('Close tab'), 'aria-label': t('Close tab') + ' · ' + label,
          onMouseDown: event => { if (!active) event.preventDefault() },
          onClick: event => {
            if (!active && document.activeElement === event.currentTarget) strip.current.querySelector('[aria-selected=true]')?.focus()
            details.closeTab(tab.id, false, active)
          } }, h(CloseIcon)))
    })),
    overflow ? h(MenuSelect, { className: 'bt-detail-overflow', label: t('Panel tabs'), value: selection.id,
      options: tabs.map((tab, index) => ({ value: tab.id, label: names[index] })),
      onChange: id => details.selectTab(id, true) }) : null)
}

// Only the selected work mounts live controls. Preserve reading position through a fresh authorized read or dock move.
export function useReadingPosition(reading, visible, focusTab) {
  const body = useRef(null)
  const focusable = 'button,summary,input,textarea,select,a[href],[tabindex]'
  useLayoutEffect(() => {
    const node = body.current
    if (!node || !visible) return
    for (const [index, disclosure] of node.querySelectorAll('details').entries()) {
      if (reading.disclosures?.[index] === disclosure.querySelector('summary')?.textContent) disclosure.open = true
    }
    node.scrollTop = reading.top ?? 0
    if (reading.focus && !focusTab && !node.closest('[inert]')) {
      const element = node.querySelectorAll(focusable)[reading.focus.index]
      if (element?.tagName === reading.focus.tag && element.textContent === reading.focus.text && !element.disabled) {
        element.focus({ preventScroll: true })
      } else node.focus({ preventScroll: true })
    }
    return () => {
      reading.top = node.scrollTop
      reading.disclosures = [...node.querySelectorAll('details')].map(disclosure =>
        disclosure.open ? disclosure.querySelector('summary')?.textContent : null)
    }
  }, [reading, visible, focusTab])
  return { ref: body, onFocus: event => {
    const element = event.target
    const index = [...event.currentTarget.querySelectorAll(focusable)].indexOf(element)
    reading.focus = index < 0 ? undefined : { index, tag: element.tagName, text: element.textContent }
  } }
}

export const DETAIL_TABS_CSS = `
.bt-detail-strip{display:flex;flex:none;position:relative;align-items:center;min-width:0;border-bottom:1px solid var(--bt-line)}
.bt-detail-strip>.bt-choice{position:absolute;inset-inline-end:0;width:36px;box-shadow:-6px 0 8px var(--bt-surface-raised);background:var(--bt-surface-raised)}
.bt-detail-strip .bt-detail-overflow{justify-content:center;padding:4px;gap:0}
.bt-detail-strip .bt-detail-overflow>span{display:none}
.bt-detail-tabs{display:flex;flex:1;align-items:center;gap:4px;overflow-x:auto;scrollbar-width:thin;padding:6px 8px;scroll-padding-inline-end:44px}
.bt-detail-tabs:has(+.bt-choice)::after{content:'';flex:none;width:36px}
.bt-detail-tabs>div[data-drop=before]{box-shadow:-3px 0 var(--bt-accent-text)}
.bt-detail-tabs>div[data-drop=after]{box-shadow:3px 0 var(--bt-accent-text)}
.bt-detail-tabs>div{display:flex;flex:none;min-width:0;max-width:70%;align-items:center;border-radius:var(--bt-radius-input);color:var(--bt-ink-2)}
.bt-detail-tabs>div:hover,.bt-detail-tabs button:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-detail-tabs>div[data-active]{background:var(--bt-active);color:var(--bt-accent-text)}
.bt-detail-tabs button{display:block;min-width:0;background:transparent;border:0;color:inherit;border-radius:inherit;font:500 var(--bt-font-small)/1.4 var(--bt-font);padding:6px 8px;min-height:32px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-detail-tabs button[data-close-tab]{flex:none;display:grid;place-items:center;width:28px;padding:0}
.bt-detail-tabs button[data-close-tab] svg{width:14px;height:14px}
`
