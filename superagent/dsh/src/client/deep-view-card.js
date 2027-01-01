// Adapted from DS Bot v0.4.14, ui/deep-view.js and ui/deep-view-blocks.js (Apache-2.0).
import { createElement as h, useCallback, useEffect, useId, useRef, useState } from 'react'
import { CheckIcon, ChevronDownIcon, CloseIcon } from './icons.js'
import { hostText, t } from './i18n.js'

const ACTION_CLASS = {
  primary: 'bt-q-submit',
  secondary: 'bt-q-btn',
  danger: 'bt-q-btn bt-card-btn-danger',
}

export function renderActionButton(item, index) {
  if (!item) return null
  if (typeof item !== 'object' || !('label' in item)) return item
  const cls = [ACTION_CLASS[item.variant ?? 'secondary'] ?? 'bt-q-btn', item.className].filter(Boolean).join(' ')
  const content = !item.icon && !item.kbd
    ? [item.label]
    : [
        item.icon ? item.icon : null,
        h('span', null, item.label),
        item.kbd ? h('kbd', { className: 'bt-card-kbd', 'aria-hidden': true }, item.kbd) : null,
      ]
  return h('button', {
    key: item.key ?? index,
    ref: item.ref,
    type: item.type ?? 'button',
    className: cls,
    style: item.style,
    disabled: Boolean(item.disabled || item.busy),
    'aria-busy': item.busy || undefined,
    'aria-label': item.ariaLabel,
    'aria-expanded': item.ariaExpanded,
    title: item.title,
    onClick: item.onClick,
  }, ...content)
}

function PendingFrame({
  as = 'section',
  wide = false,
  icon = null,
  dotTone = null,
  title = null,
  titleId: givenTitleId = null,
  detail = null,
  headMeta = null,
  badge = null,
  headerAction = null,
  header = null,
  onDismiss = null,
  dismissLabel = '',
  dismissTitle = '',
  dismissDisabled = false,
  error = '',
  buttons = null,
  footer = null,
  hidden = false,
  busy = false,
  className = '',
  headClassName = '',
  footClassName = '',
  role = 'group',
  ariaLabel = undefined,
  ariaDescribedBy = undefined,
  tabIndex = undefined,
  cardRef = null,
  dataAttrs = null,
  onSubmit = undefined,
  onFocus = undefined,
  onBlur = undefined,
  onFocusCapture = undefined,
  onPointerDownCapture = undefined,
  onKeyDown = undefined,
  onKeyDownCapture = undefined,
  onKeyUpCapture = undefined,
  onCompositionStartCapture = undefined,
  onCompositionEndCapture = undefined,
  children = null,
}) {
  const autoTitleId = useId()
  const titleId = givenTitleId ?? (title ? autoTitleId : undefined)
  const cardClasses = ['bt-q', wide ? 'bt-q-wide' : '', className].filter(Boolean).join(' ')
  const shownIcon = icon ? h('span', { className: 'bt-card-icon', 'aria-hidden': true }, icon) : null
  const shownDot = !icon && dotTone ? h('span', { className: 'bt-card-dot', 'data-tone': dotTone, 'aria-hidden': true }) : null
  const hasHead = Boolean(shownIcon || shownDot || title || detail || headMeta || badge || headerAction || onDismiss)
  const footNode = footer !== null && footer !== undefined
    ? footer
    : Array.isArray(buttons) && buttons.some(Boolean)
      ? h('div', { className: footClassName ? `bt-q-foot ${footClassName}` : 'bt-q-foot' },
          buttons.map(renderActionButton))
      : null

  return h(as, {
    ref: cardRef,
    className: cardClasses,
    role: as === 'form' ? undefined : role,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabel ? undefined : titleId,
    'aria-describedby': ariaDescribedBy,
    'aria-busy': busy || undefined,
    tabIndex,
    onSubmit,
    onFocus,
    onBlur,
    onFocusCapture,
    onPointerDownCapture,
    onKeyDown,
    onKeyDownCapture,
    onKeyUpCapture,
    onCompositionStartCapture,
    onCompositionEndCapture,
    style: hidden ? { display: 'none' } : undefined,
    ...dataAttrs,
  },
  header !== null
    ? header
    : (hasHead ? h('div', { className: headClassName ? `bt-q-head ${headClassName}` : 'bt-q-head' },
        shownDot,
        shownIcon,
        h('div', { className: 'bt-q-text' },
          title ? h('div', { className: 'bt-q-title', id: titleId }, title) : null,
          detail ? h('div', { className: 'bt-q-detail' }, detail) : null,
          headMeta),
        badge,
        headerAction ? h('div', { className: 'bt-q-head-action' }, headerAction) : null,
        onDismiss ? h('button', {
          type: 'button',
          className: 'bt-q-x',
          'aria-label': dismissLabel || t('Dismiss'),
          title: dismissTitle || dismissLabel || t('Dismiss'),
          disabled: dismissDisabled,
          onClick: onDismiss,
        }, h(CloseIcon)) : null) : null),
  children,
  error ? h('div', { className: 'bt-q-error', role: 'alert' }, error) : null,
  footNode)
}

// Compact settled frame left in the transcript, optionally expandable.
// Uses `<div class="bt-q-head">` (with role="button" + Enter/Space when expandable) and
// `<div class="bt-q-title">` to prevent button-in-button or div-in-p invalid HTML.
// Interactive header controls belong in `headerAction`, rendered as a sibling outside
// the expandable toggle target. `badge` MUST be non-interactive.
function SettledFrame({
  title = null,
  detail = null,
  headMeta = null,
  icon = null,
  dotTone = null,
  badge = null,
  headerAction = null,
  checked = false,
  checkedLabel = '',
  dismissed = false,
  answered = false,
  wide = false,
  expandable = false,
  open = false,
  onToggle = null,
  onCardClick = null,
  cardRef = null,
  bodyRef = null,
  showBody = false,
  leaving = false,
  foldTop = 44,
  className = '',
  headClassName = '',
  ariaLabel = undefined,
  dataAttrs = null,
  summary = null,
  children = null,
}) {
  const cardClasses = [
    'bt-q',
    'bt-q-settled',
    wide ? 'bt-q-wide' : '',
    answered ? 'bt-q-answered' : '',
    dismissed ? 'bt-q-dismissed' : '',
    className,
  ].filter(Boolean).join(' ')
  const statusTrailing = badge
    ?? (checked ? h('span', { className: 'bt-q-check', title: checkedLabel || t('Done') }, h(CheckIcon)) : null)
  const shownIcon = icon ? h('span', { className: 'bt-card-icon', 'aria-hidden': true }, icon) : null
  const shownDot = !icon && dotTone ? h('span', { className: 'bt-card-dot', 'data-tone': dotTone, 'aria-hidden': true }) : null

  const onHeadKeyDown = (event) => {
    if (!expandable || typeof onToggle !== 'function') return
    if (event.key !== 'Enter' && event.key !== ' ') return
    if (event.target !== event.currentTarget && event.target?.closest?.('button, a, input, textarea, select')) return
    event.preventDefault()
    onToggle(event)
  }

  const headContent = [
    shownDot,
    shownIcon,
    h('div', { key: 'text', className: 'bt-q-text' },
      title ? h('div', { className: 'bt-q-title' }, title) : null,
      detail ? h('div', { className: 'bt-q-detail' }, detail) : null,
      headMeta),
    statusTrailing,
    expandable ? h('span', { key: 'chev', className: 'bt-q-chevron', 'aria-hidden': true }, h(ChevronDownIcon)) : null,
  ]

  let head = null
  if (expandable) {
    const foldHead = h('div', {
      role: 'button',
      tabIndex: 0,
      className: ['bt-q-head', 'bt-q-fold', headClassName].filter(Boolean).join(' '),
      'aria-expanded': open,
      title: open ? t('Show less') : t('Show more'),
      onClick: onToggle,
      onKeyDown: onHeadKeyDown,
    }, ...headContent)
    head = headerAction
      ? h('div', { className: 'bt-q-head-row' }, foldHead, h('div', { className: 'bt-q-head-action' }, headerAction))
      : foldHead
  } else if (shownDot || shownIcon || title || detail || headMeta || statusTrailing || headerAction) {
    head = h('div', { className: headClassName ? `bt-q-head ${headClassName}` : 'bt-q-head' },
      ...headContent,
      headerAction ? h('div', { className: 'bt-q-head-action' }, headerAction) : null)
  }

  return h('div', {
    ref: cardRef,
    className: cardClasses,
    role: 'group',
    'aria-label': ariaLabel ?? (typeof title === 'string' ? title : undefined),
    'data-open': open ? '' : undefined,
    'data-folding': leaving ? '' : undefined,
    'data-expandable': expandable ? '' : undefined,
    onClick: expandable && !open ? onCardClick : undefined,
    ...dataAttrs,
  },
  head,
  !open ? summary : null,
  showBody ? h('div', {
    ref: bodyRef,
    className: 'bt-q-expand',
    'data-leaving': leaving ? '' : undefined,
    style: leaving ? { '--bt-fold-top': `${foldTop}px` } : undefined,
  }, children) : null)
}

export function DeepView(props) {
  const { settled = false, children, ...rest } = props
  const kids = children === undefined ? [] : Array.isArray(children) ? children : [children]
  return h(settled ? SettledFrame : PendingFrame, rest, ...kids)
}

export function DeepViewActions({ actions: items = [], start = null, className = '' }) {
  const list = Array.isArray(items) ? items.filter(Boolean) : []
  if (list.length === 0 && !start) return null
  return h('div', { className: ['bt-q-foot', start ? 'bt-q-foot-split' : '', className].filter(Boolean).join(' ') },
    start ? h('div', { className: 'bt-q-foot-start' }, start) : null,
    start
      ? h('div', { className: 'bt-q-foot-end' }, list.map(renderActionButton))
      : list.map(renderActionButton))
}

export function useCardAction(send, {
  readOnly = false,
  formatError = hostText,
  keepBusyOnSuccess = false,
  initialError = '',
  onSuccess = null,
  onError = null,
} = {}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(initialError)
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const sendRef = useRef(send)
  const onSuccessRef = useRef(onSuccess)
  const onErrorRef = useRef(onError)
  sendRef.current = send
  onSuccessRef.current = onSuccess
  onErrorRef.current = onError
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const run = useCallback(async (...args) => {
    if (busyRef.current || readOnly || typeof sendRef.current !== 'function') return undefined
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const value = await sendRef.current(...args)
      onSuccessRef.current?.(value, ...args)
      if (!keepBusyOnSuccess) {
        busyRef.current = false
        if (mountedRef.current) setBusy(false)
      }
      return value
    } catch (failure) {
      busyRef.current = false
      onErrorRef.current?.(failure, ...args)
      if (mountedRef.current) {
        setError(formatError(failure?.message ?? String(failure)))
        setBusy(false)
      }
      return undefined
    }
  }, [readOnly, formatError, keepBusyOnSuccess])
  return { busy, error, setError, run }
}
