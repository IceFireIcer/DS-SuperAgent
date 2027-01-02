import { createElement as h, Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n.js'

function visible(node) {
  if (!node?.isConnected || node.closest('[hidden], [inert], [aria-hidden=true]')) return false
  return node.checkVisibility?.({ visibilityProperty: true }) ?? true
}

function positionTip(tip, ring, target) {
  const { innerWidth, innerHeight } = tip.ownerDocument.defaultView
  const { width, height } = tip.getBoundingClientRect()
  const rect = target?.getBoundingClientRect()
  ring.hidden = !rect
  if (!rect) {
    tip.style.left = (innerWidth - width) / 2 + 'px'
    tip.style.top = (innerHeight - height) / 2 + 'px'
    return
  }
  Object.assign(ring.style, { left: rect.left - 4 + 'px', top: rect.top - 4 + 'px',
    width: rect.width + 8 + 'px', height: rect.height + 8 + 'px' })
  const gap = 16
  const clamp = (value, max) => Math.max(gap, Math.min(value, max - gap))
  const below = innerHeight - rect.bottom
  let left = rect.left + (rect.width - width) / 2
  let top = below >= height + gap * 2 || below >= rect.top ? rect.bottom + gap : rect.top - height - gap
  if (Math.max(below, rect.top) < height + gap * 2) {
    left = rect.left > innerWidth - rect.right ? rect.left - width - gap : rect.right + gap
    top = rect.top + (rect.height - height) / 2
  }
  tip.style.left = clamp(left, innerWidth - width) + 'px'
  tip.style.top = clamp(top, innerHeight - height) + 'px'
}

function Spotlight({ launcher, scope, steps, close }) {
  const [index, setIndex] = useState(0)
  const [missing, setMissing] = useState(false)
  const title = useId()
  const dialog = useRef(null)
  const ring = useRef(null)
  const tip = useRef(null)
  const next = useRef(null)
  const last = index === steps.length - 1
  const step = steps[index]
  useLayoutEffect(() => {
    const node = dialog.current
    const start = launcher.current
    const positions = []
    for (let parent = start.parentElement; parent; parent = parent.parentElement) {
      positions.push([parent, parent.scrollTop, parent.scrollLeft])
    }
    if (node.showModal) node.showModal()
    else node.open = true
    return () => {
      const restore = node.contains(node.ownerDocument.activeElement)
      node.close?.()
      if (restore && visible(start)) start.focus({ preventScroll: true })
      for (const [parent, top, left] of positions) {
        parent.scrollTop = top
        parent.scrollLeft = left
      }
    }
  }, [])
  useLayoutEffect(() => {
    const node = dialog.current
    const owner = node.ownerDocument
    const view = owner.defaultView
    const root = launcher.current.closest(scope)
    let target
    next.current.focus({ preventScroll: true })
    const position = () => {
      if (!visible(launcher.current)) return close()
      const element = root?.querySelector(step.target)
      const found = visible(element) ? element : null
      if (target !== found) {
        if (target) resize?.unobserve(target)
        target = found
        if (target) resize?.observe(target)
        setMissing(!target)
      }
      target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      positionTip(tip.current, ring.current, target)
    }
    const resize = view.ResizeObserver && new view.ResizeObserver(position)
    resize?.observe(tip.current)
    const changes = new view.MutationObserver(records => {
      if (records.some(record => !node.contains(record.target))) position()
    })
    changes.observe(root ?? owner.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['hidden', 'disabled', 'inert', 'aria-hidden', 'open', 'class'] })
    const leave = event => { if (!node.contains(event.target)) close() }
    owner.addEventListener('focusin', leave)
    owner.addEventListener('scroll', position, true)
    view.addEventListener('resize', position)
    position()
    return () => {
      resize?.disconnect()
      changes.disconnect()
      owner.removeEventListener('focusin', leave)
      owner.removeEventListener('scroll', position, true)
      view.removeEventListener('resize', position)
    }
  }, [step.target, index])
  const advance = () => last ? close() : setIndex(index + 1)
  return h('dialog', { ref: dialog, className: 'bt-product-tour', 'aria-labelledby': title,
    onCancel: event => { event.preventDefault(); close() }, onKeyDown: event => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') { event.preventDefault(); close() }
      if (event.key === 'ArrowLeft' && index) setIndex(index - 1)
      if (event.key === 'ArrowRight' && !last) setIndex(index + 1)
    } },
  h('div', { ref: ring, className: 'bt-tour-ring', 'aria-hidden': true }),
  h('div', { ref: tip, className: 'bt-tour-tip' },
    h('div', { 'aria-live': 'polite', 'aria-atomic': true },
      h('strong', { id: title }, step.title), h('span', null, (index + 1) + ' / ' + steps.length),
      h('p', null, missing ? t('This step is unavailable. You can wait for the control or skip the tour.') : step.description)),
    h('div', { className: 'bt-tour-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: close }, t('Skip tour')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: !index, onClick: () => setIndex(index - 1) }, t('Back')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm bt-send', ref: next, onClick: advance }, t(last ? 'Done' : 'Next')))))
}

export function ProductTour({ label, steps, scope, onOpenChange }) {
  const launcher = useRef(null)
  const [open, setOpen] = useState(false)
  const change = value => {
    setOpen(value)
    onOpenChange?.(value)
  }
  return h(Fragment, null,
    h('button', { ref: launcher, type: 'button', className: 'bt-tour-start bt-soft bt-soft-sm',
      'aria-haspopup': 'dialog', onClick: () => change(true) }, label),
    open && h(Spotlight, { launcher, steps, scope, close: () => change(false) }))
}

export const PRODUCT_TOUR_CSS = `
.bt-tour-start{justify-self:start}
.bt-product-tour{position:fixed;inset:0;box-sizing:border-box;width:100%;height:100%;max-width:none;max-height:none;padding:0;margin:0;border:none;overflow:hidden;background:transparent;color:var(--bt-ink);font:inherit;-webkit-app-region:no-drag}
.bt-product-tour::backdrop{background:transparent}
.bt-tour-ring,.bt-tour-tip{position:absolute;box-sizing:border-box}
.bt-tour-ring{pointer-events:none;border:2px solid var(--bt-focus);border-radius:var(--bt-radius-input);box-shadow:0 0 0 150vmax var(--bt-scrim)}
.bt-product-tour:has(.bt-tour-ring[hidden]){background:var(--bt-scrim)}
.bt-tour-tip{width:min(340px,100vw - 32px);max-height:calc(100vh - 32px);overflow:auto;padding:18px;border-radius:var(--bt-radius-popover);border:1px solid var(--bt-line);background:var(--bt-surface-raised);box-shadow:var(--bt-shadow-lg);font-size:var(--bt-font-body);line-height:1.5;overflow-wrap:anywhere}
.bt-tour-tip strong{font-size:var(--bt-font-heading)}
.bt-tour-tip strong+span{float:inline-end;font-variant-numeric:tabular-nums;color:var(--bt-ink-2)}
.bt-tour-tip p{margin:6px 0 16px;color:var(--bt-ink-2)}
.bt-tour-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bt-tour-actions button:first-child{margin-inline-end:auto}
.bt-tour-actions button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
`
