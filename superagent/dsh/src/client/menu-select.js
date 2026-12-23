import { createElement as h, Fragment, useId, useImperativeHandle, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { CheckIcon, ChevronDownIcon } from './icons.js'
import { markSettingsFieldChanged } from './settings-edits.js'

function groupedOptions(options) {
  const groups = []
  for (const option of options) {
    if (!groups.length || groups.at(-1).label !== option.group || option.separator) {
      groups.push({ label: option.group, options: [] })
    }
    groups.at(-1).options.push(option)
  }
  return groups
}

// Controlled like a select. Multiple choices use an array and stay open between picks.
export function MenuSelect({ value, options, label, onChange, multiple = false, placeholder, disabled = false,
  dismiss = false, className, minWidth = 220, align, preferAbove, ref, ...trigger }) {
  const { isOpen, shownPlace, leaving, button, menu, open, close } = useAnchoredMenu({
    dismiss: dismiss || disabled, minWidth, align, preferAbove,
  })
  const id = useId()
  useImperativeHandle(ref, () => button.current, [])
  const name = trigger['aria-label'] ?? label
  const values = new Set(multiple ? value : [value])
  const selected = options.filter(option => values.has(option.value))
  const caption = selected.map(option => option.label).join(', ') || placeholder || name || ''
  // A native modal makes sibling portals inert. The top layer also escapes clipped dialog content.
  const dialog = button.current?.closest('dialog, [role="dialog"][aria-modal="true"], [role="alertdialog"]')
  const popover = dialog && typeof dialog.showPopover === 'function' ? 'manual' : undefined
  useLayoutEffect(() => {
    const node = menu.current
    if (!isOpen || !node) return
    if (popover && !node.matches(':popover-open')) node.showPopover()
    const active = document.activeElement
    if (node.contains(active) && active !== node && !active.disabled) return
    const checked = node.querySelector('[aria-checked="true"]:not(:disabled)')
    const first = checked ?? node.querySelector('button:not(:disabled)')
    ;(first ?? node).focus()
  }, [isOpen, Boolean(shownPlace), popover, options])
  const keyDown = event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Tab') {
      // Restore the natural Tab order at the trigger before the browser or dialog moves on.
      close()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat && event.target !== menu.current) event.target.click()
      return
    }
    if (focusMenuItem(event, menu.current)) event.stopPropagation()
  }
  const choose = option => {
    if (!isOpen || disabled || dismiss || option.disabled || button.current?.matches(':disabled')) return
    let next = option.value
    if (multiple) {
      next = values.has(option.value) ? value.filter(member => member !== option.value) : [...value, option.value]
    } else {
      close()
      if (value === option.value) return
    }
    markSettingsFieldChanged(button.current)
    onChange(next)
  }
  const item = option => {
    const checked = values.has(option.value)
    return h('button', {
      key: option.value, type: 'button', role: multiple ? 'menuitemcheckbox' : 'menuitemradio',
      tabIndex: -1, className: 'bt-choice-item', 'data-value': option.value, lang: option.lang,
      'aria-checked': checked, 'aria-label': option.label, 'aria-description': option.detail,
      disabled: option.disabled || undefined, title: option.title ?? option.detail ?? option.label,
      onClick: () => choose(option),
    },
    h('span', { className: 'bt-choice-copy' },
      h('span', { className: 'bt-menu-label bt-choice-label' }, option.label),
      option.detail ? h('span', { className: 'bt-choice-detail' }, option.detail) : null),
    h('span', { className: 'bt-model-tick', 'aria-hidden': true }, checked ? h(CheckIcon) : null))
  }
  return h('span', { className: 'bt-choice' },
    h('button', {
      ...trigger, ref: button, type: 'button', className: `bt-model-trigger bt-choice-trigger${className ? ` ${className}` : ''}`,
      'aria-haspopup': 'menu', 'aria-expanded': isOpen, 'aria-controls': isOpen ? id : undefined,
      'aria-label': name && name !== caption ? `${name}: ${caption}` : caption,
      'data-value': multiple ? JSON.stringify(value) : value,
      title: trigger.title ?? (multiple ? caption : selected[0]?.title ?? selected[0]?.detail ?? caption),
      disabled: disabled || undefined,
      onClick: event => {
        trigger.onClick?.(event)
        if (event.defaultPrevented || dismiss || disabled) return
        if (isOpen) close()
        else open()
      },
      onKeyDown: event => {
        trigger.onKeyDown?.(event)
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented) return
        if (isOpen) keyDown(event)
        else if (!disabled && !dismiss && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) open()
        }
      },
    },
    h('span', { className: 'bt-model-copy' }, h('span', { className: 'bt-model-name', lang: multiple ? undefined : selected[0]?.lang }, caption)),
    h(ChevronDownIcon, { className: 'bt-model-caret' })),
    shownPlace ? createPortal(h('div', {
      ref: menu, id, className: `bt-menu bt-choice-menu${shownPlace.bottom !== undefined ? ' bt-menu-up' : ''}`,
      role: 'menu', tabIndex: -1, 'aria-label': name, 'aria-labelledby': trigger['aria-labelledby'], style: shownPlace, popover,
      'data-leaving': leaving || undefined, 'aria-hidden': leaving || undefined, inert: leaving, onKeyDown: keyDown,
    }, groupedOptions(options).map((group, index) => h(Fragment, { key: group.options[0].value },
      index > 0 ? h('div', { className: 'bt-menu-sep', role: 'separator' }) : null,
      group.label ? h('div', { role: 'group', 'aria-label': group.label, className: 'bt-choice-group' },
        h('div', { className: 'bt-model-group', 'aria-hidden': true }, group.label), group.options.map(item))
        : group.options.map(item)))), dialog ?? document.body) : null)
}

export const MENU_SELECT_CSS = `
.bt-choice{display:inline-flex;max-width:100%;min-width:0}
.bt-appearance .bt-choice{width:216px}
.bt-set-control>.bt-choice{width:100%}
.bt-choice-trigger{width:100%;justify-content:space-between;min-height:36px;box-sizing:border-box}
.bt-choice-trigger:disabled{opacity:.6;cursor:default;background:var(--bt-hover)}
.bt-menu.bt-choice-menu{min-width:0;overflow:auto;scrollbar-width:thin;overscroll-behavior:contain}
.bt-choice-menu[popover]{inset:auto;margin:0;height:auto}
.bt-choice-group{display:flex;flex-direction:column;gap:2px;flex:none;overflow-wrap:anywhere}
.bt-choice-menu .bt-choice-item{display:grid;flex:none;grid-template-columns:minmax(0,1fr) 16px;align-items:center;gap:10px;padding:7px 8px}
.bt-choice-menu .bt-choice-item:disabled{opacity:.6;cursor:default;background:none}
.bt-choice-copy{display:flex;flex-direction:column;min-width:0;overflow-wrap:anywhere}
.bt-choice-menu .bt-choice-label{flex:none;white-space:normal;font-size:var(--bt-font-body);line-height:18px}
.bt-choice-item[aria-checked=true] .bt-choice-label{font-weight:500}
.bt-choice-detail{min-width:0;font-size:var(--bt-font-small);line-height:16px;color:var(--bt-ink-3)}
.bt-choice .bt-choice-trigger:focus-visible,.bt-choice-menu .bt-choice-item:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
body[data-bt-motion=quiet] :is(.bt-choice-menu,.bt-choice-trigger,.bt-choice-trigger .bt-model-caret){animation:none!important;transition:none!important}
@media (prefers-reduced-motion:reduce){:is(.bt-choice-menu,.bt-choice-trigger,.bt-choice-trigger .bt-model-caret){animation:none!important;transition:none!important}}
`
