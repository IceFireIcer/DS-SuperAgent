import { createElement as h, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SettingsEdits, useSettingsEdit } from './settings-edits.js'
import { AppearanceEditor, AppearanceSearch } from './appearance.js'
import {
  CalendarIcon, CloseIcon, ConnectorIcon, FolderIcon, GaugeIcon,
  GearIcon, GlobeIcon, InfoIcon, MemoryIcon, PeopleIcon, PlugIcon, SearchIcon, SideIcon, SlidersIcon,
  TerminalIcon,
} from './icons.js'
import { language, t } from './i18n.js'
import { reducedMotion, useGlide } from './motion.js'
import { ABOUT_SETTINGS_SECTION } from './settings-about.js'
import { SETTINGS_GROUPS, searchSettings, settingsParts, settingsTarget } from './settings-navigation.js'
import { SettingsOverview } from './settings-overview.js'
import { SettingsPage, StatusChip } from './product-settings-components.js'
import { SETTINGS_SECTION_SLOT, settingsSectionAvailable, SettingsSectionContext,
  SettingsSectionOutlet, SettingsSectionState } from './settings-sections.js'

export { installSettingsSections } from './settings-sections.js'

// The settings panel owns the root declaration of the public section slot.
export const SETTINGS_CHILDREN = {
  [SETTINGS_SECTION_SLOT]: { kind: 'list', scope: 'root' },
}

const pageIcons = {
  overview: GaugeIcon, general: GearIcon, models: SlidersIcon, roles: PeopleIcon,
  workspaces: FolderIcon, remote: GlobeIcon, memory: MemoryIcon, privacy: GearIcon,
  work: CalendarIcon, connect: ConnectorIcon, tools: TerminalIcon, usage: GaugeIcon, about: InfoIcon,
}

const sectionIcons = {
  general: GearIcon, appearance: SlidersIcon, providers: SlidersIcon, presets: MemoryIcon, 'built-in-plugins': PlugIcon,
  roles: PeopleIcon, memory: MemoryIcon, execution: SlidersIcon, calendar: CalendarIcon, 'scheduled-tasks': CalendarIcon,
  preparations: CalendarIcon, supervision: GaugeIcon, connectors: ConnectorIcon, im: SideIcon, phone: ConnectorIcon,
  'browser-resources': GlobeIcon, 'browser-plugin': GlobeIcon, computer: TerminalIcon, capabilities: FolderIcon,
  'chat-secrets': GearIcon, 'credential-resources': GearIcon, 'remote-clients': ConnectorIcon,
  'usage-overview': GaugeIcon, status: GaugeIcon, feedback: SideIcon, about: InfoIcon,
  'usage-budgets': GaugeIcon, 'operation-policy': GearIcon, 'auxiliary-models': SlidersIcon,
  'source-classification': SlidersIcon, 'execution-pauses': CalendarIcon, workspaces: FolderIcon,
}

function SearchTitle({ label }) {
  const separator = ' › '
  const lastStep = label.lastIndexOf(separator)
  if (lastStep < 0) return label
  const offset = lastStep + separator.length
  return [h('span', { key: 'path', className: 'bt-set-search-path' }, label.slice(0, offset)), label.slice(offset)]
}

function canFocus(node) {
  if (!node?.isConnected || node.matches(':disabled, input[type=hidden]') || node.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  for (let details = node.closest('details:not([open])'); details; details = details.parentElement?.closest('details:not([open])')) {
    if (!details.querySelector(':scope > summary')?.contains(node)) return false
  }
  if (node.checkVisibility) return node.checkVisibility({ visibilityProperty: true })
  const view = node.ownerDocument.defaultView
  for (let parent = node; parent; parent = parent.parentElement) {
    const style = view.getComputedStyle(parent)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
  }
  return true
}

function keepFocusInDialog(event) {
  const dialog = event.target.closest('dialog, [role=alertdialog], [role=dialog]') ?? event.currentTarget
  const candidates = [...dialog.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]')]
    .filter(node => node.tabIndex >= 0)
  if (event.shiftKey) candidates.reverse()
  const current = candidates.indexOf(dialog.ownerDocument.activeElement)
  if (current >= 0 && canFocus(candidates[current + 1])) return
  event.preventDefault()
  const next = candidates.slice(current + 1).find(canFocus) ?? candidates.find(canFocus)
  next?.focus()
}

function moveFocus(event, previous, next) {
  if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const buttons = [...event.currentTarget.querySelectorAll('button')].filter(canFocus)
  const current = buttons.indexOf(event.target)
  if (current < 0) return
  let index
  if (event.key === 'Home') index = 0
  else if (event.key === 'End') index = buttons.length - 1
  else if (event.key === previous) index = (current + buttons.length - 1) % buttons.length
  else if (event.key === next) index = (current + 1) % buttons.length
  else return
  event.preventDefault()
  buttons[index].focus()
}

function GlidingNav({ axis, active, children, ...props }) {
  const positions = [language(), active, ...children.map(button => button.key)].join(':')
  const glide = useGlide(positions, { axis, selector: '[aria-current]' })
  return h('nav', { ...props, ref: glide.box }, h('span', { ref: glide.thumb, className: 'bt-thumb', 'aria-hidden': true }), children)
}

function SettingsNav({ axis, active, ...props }) {
  return typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function'
    ? h(GlidingNav, { ...props, axis, active }) : h('nav', props)
}

function focusSearchControl(part, control) {
  const locate = () => {
    if (!part.isConnected || part.ownerDocument.activeElement !== part) return true
    const target = part.querySelector(`[data-settings-target="${control}"]`)
    if (!canFocus(target)) return false
    target.focus({ preventScroll: true })
    if (control === 'mailbox' && target.getAttribute('aria-pressed') !== 'true') target.click()
    if (['agent-engines', 'engine-claude-code', 'engine-codex', 'code-mode'].includes(control)
      && target.getAttribute('aria-expanded') === 'false') target.click()
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    return true
  }
  if (locate()) return
  // A lazy slot can render its controls after the search has already closed.
  const observer = new window.MutationObserver(() => { if (locate()) observer.disconnect() })
  observer.observe(part, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'inert'] })
  const stop = () => observer.disconnect()
  part.addEventListener('blur', stop, { once: true })
  return () => {
    stop()
    part.removeEventListener('blur', stop)
  }
}

function useSettingsExit(dialog, onClose) {
  const animation = useRef(null)
  const [closing, setClosing] = useState(false)
  const cancel = () => {
    const current = animation.current
    animation.current = null
    current?.cancel()
  }
  useLayoutEffect(() => cancel, [])
  const reopen = () => {
    if (!animation.current) return
    cancel()
    setClosing(false)
  }
  const close = () => {
    const layer = dialog.current?.parentElement
    if (!layer || animation.current) return
    if (reducedMotion() || !layer.animate) return onClose()
    layer.focus({ preventScroll: true })
    const exit = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' })
    animation.current = exit
    setClosing(true)
    // The shell can reopen an existing visit before the browser delivers finish.
    exit.onfinish = exit.oncancel = () => {
      if (animation.current !== exit) return
      animation.current = null
      onClose()
    }
  }
  return { closing, close, reopen }
}

function SettingsWorkspace({ sections, renderSlot, initialPage, onClose, onNavigate, returnFocus, backLabel, roleDraft,
  leaveRequest, overview, readOnly }) {
  const available = entry => entry.id === 'overview' || (Object.hasOwn(sections, entry.id)
    && settingsSectionAvailable(sections[entry.id], readOnly))
  const isReadOnly = id => readOnly || Boolean(sections[id]?.readOnly)
  const resolveTarget = targetId => settingsTarget(targetId, available)
  // Resolve a group shortcut once. Newly available siblings must not replace the active editor.
  const [destination, setDestination] = useState(() => resolveTarget(initialPage)?.section.id ?? initialPage ?? 'overview')
  const requested = resolveTarget(destination)
  const target = requested ?? resolveTarget('overview')
  const [unavailable, setUnavailable] = useState(false)
  const positions = useRef(new Map())
  const drafts = useRef(new Map())
  const [savingLeave, setSavingLeave] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const savingRequest = useRef(null)
  const [palette, setPalette] = useState(false)
  const [releaseReturn, setReleaseReturn] = useState(null)
  const [landing, setLanding] = useState(null)
  const [direction, setDirection] = useState(null)
  const [query, setQuery] = useState('')
  const [hitAt, setHitAt] = useState(0)
  const [pendingLeave, setConfirmation] = useState(null)
  const id = useId()
  const dialog = useRef(null)
  const { closing, close, reopen } = useSettingsExit(dialog, onClose)
  const partRef = useRef(null)
  const scroll = useRef(null)
  const selectedGroup = useRef(null)
  const searchButton = useRef(null)
  const paletteInput = useRef(null)
  const paletteTrigger = useRef(null)
  const keepEditing = useRef(null)
  const confirmDialog = useRef(null)
  const restoredFocus = useRef(null)
  const focusPart = useRef(false)
  const focusNav = useRef(true)
  const mac = /Mac|iPhone|iPad/u.test(window.navigator.platform)
  const searchShortcut = mac ? '⌘K' : 'Ctrl K'
  const group = target.group
  const activePart = target.section.id
  const parts = settingsParts(group, available)
  const groups = SETTINGS_GROUPS.filter(item => settingsParts(item, available).length)
  const hits = palette && query.trim() ? searchSettings(query, available) : []
  const selectedHit = Math.max(0, Math.min(hitAt, hits.length - 1))
  const hitId = hits[selectedHit] && `${id}-hit-${hits[selectedHit].id}`
  const editable = Boolean(requested && !isReadOnly(activePart))
  const edits = useMemo(() => ({ edits: new Set(), drafts: drafts.current, target: activePart, setSaveFailed }), [activePart, editable])
  useSettingsEdit(editable && activePart === 'roles' ? roleDraft : null, edits)
  const pendingTarget = pendingLeave?.targetId
  const targetAllowed = !pendingTarget || (resolveTarget(pendingTarget) && (pendingLeave.targetReadOnly || !isReadOnly(pendingTarget)))
  const confirmation = editable && pendingLeave?.from === activePart && targetAllowed ? pendingLeave : null
  const section = sections[activePart]
  const partId = `${id}-part-${activePart}`
  useLayoutEffect(() => {
    if (!requested) {
      setDestination('overview')
      setUnavailable(true)
    }
    for (const key of drafts.current.keys()) {
      const part = key.split(':')[0]
      if (!resolveTarget(part) || isReadOnly(part)) drafts.current.delete(key)
    }
  })

  useLayoutEffect(() => {
    const previous = dialog.current.ownerDocument.activeElement
    return () => {
      if (returnFocus) returnFocus()
      else if (canFocus(previous)) previous.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => {
    if (!pendingLeave) return
    if (confirmation) {
      const control = savingLeave ? confirmDialog.current : keepEditing.current
      control?.focus()
    } else {
      restoredFocus.current = pendingLeave.source
      setSavingLeave(false)
      setConfirmation(null)
    }
  }, [confirmation, pendingLeave, savingLeave])
  // A revoked target or an unmounted visit invalidates only its own in-flight continuation.
  useLayoutEffect(() => () => { savingRequest.current = null }, [confirmation])
  useLayoutEffect(() => {
    if (closing || confirmation || palette) return
    if (focusPart.current && requested) {
      const part = scroll.current.querySelector(`[data-part="${activePart}"]`)
      const invalid = focusPart.current === 'validation'
        && [...part.querySelectorAll('input:invalid, select:invalid, textarea:invalid')].find(canFocus)
      if (invalid) {
        invalid.focus()
        invalid.reportValidity()
      } else part.focus({ preventScroll: true })
    } else if (focusNav.current || document.activeElement === document.body) {
      const control = selectedGroup.current
      control?.focus({ preventScroll: true })
      control?.scrollIntoView?.({ block: 'nearest' })
    }
    focusPart.current = false
    focusNav.current = false
  })
  useLayoutEffect(() => {
    if (!palette || confirmation) return
    const owner = paletteInput.current?.closest('.bt-set-palette')
    if (document.activeElement === searchButton.current || !owner?.contains(document.activeElement)) {
      paletteInput.current?.focus({ preventScroll: true })
    }
    if (hitId) document.getElementById(hitId)?.scrollIntoView?.({ block: 'nearest' })
  }, [hitId, palette, confirmation])
  useLayoutEffect(() => {
    const box = scroll.current
    dialog.current.querySelector('.bt-anchor[aria-current=location]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    const desired = positions.current.get(activePart) ?? 0
    box.scrollTop = desired
    // Sections can briefly shrink to their loading state on remount.
    if (desired <= box.scrollTop || !window.ResizeObserver) return
    const observer = new window.ResizeObserver(() => {
      box.scrollTop = desired
      if (box.scrollTop >= desired) observer.disconnect()
    })
    observer.observe(box.querySelector('[data-part]'))
    const stop = () => observer.disconnect()
    box.addEventListener('wheel', stop)
    box.addEventListener('pointerdown', stop)
    box.addEventListener('keydown', stop)
    return () => {
      stop()
      box.removeEventListener('wheel', stop)
      box.removeEventListener('pointerdown', stop)
      box.removeEventListener('keydown', stop)
    }
  }, [activePart])
  useLayoutEffect(() => {
    if (landing?.id !== activePart || palette || confirmation || !requested) return
    return focusSearchControl(partRef.current, landing.control)
  }, [landing, activePart, palette, confirmation, editable])
  useLayoutEffect(() => {
    if (!leaveRequest) return
    // Sidebar shortcuts can switch sections within the visit. Callbacks leave the workspace.
    leaveRequest.current = (action, trigger, targetId) => {
      reopen()
      return typeof action === 'string'
        ? navigateTo(action, { trigger, fromRail: true, fromPalette: palette })
        : requestLeave(action, trigger, targetId)
    }
    return () => { leaveRequest.current = null }
  })
  useLayoutEffect(() => {
    const restored = restoredFocus.current
    if (!restored) return
    restoredFocus.current = null
    const fallback = palette ? paletteInput.current : searchButton.current
    const control = canFocus(restored) ? restored : fallback
    control?.focus({ preventScroll: true })
  }, [confirmation, pendingLeave, palette])

  const requestLeave = (action, trigger = dialog.current.ownerDocument.activeElement, targetId) => {
    if (confirmation || savingRequest.current) return
    const pending = [...edits.edits]
    if (pending.some(ref => ref.current.saving?.())) return
    const dirty = pending.filter(ref => ref.current.dirty)
    if (!editable || !dirty.length) return action()
    setSaveFailed(false)
    const source = dialog.current.contains(trigger) ? trigger : selectedGroup.current
    setConfirmation({ action, source, targetId, targetReadOnly: targetId && isReadOnly(targetId), from: activePart, dirty })
  }
  const keep = () => {
    if (savingRequest.current) return
    restoredFocus.current = confirmation.source
    setConfirmation(null)
  }
  const discard = () => {
    if (savingRequest.current) return
    if ([...edits.edits].some(ref => !confirmation.dirty.includes(ref) || ref.current.saving?.())) return keep()
    for (const ref of edits.edits) {
      if (ref.current.dirty) ref.current.discard?.()
    }
    for (const key of drafts.current.keys()) {
      if (key.startsWith(`${activePart}:`)) drafts.current.delete(key)
    }
    setConfirmation(null)
    confirmation.action()
  }
  const saveAndLeave = async () => {
    if (savingRequest.current) return
    savingRequest.current = confirmation
    setSavingLeave(true)
    let saved = false
    try {
      for (const ref of confirmation.dirty) {
        if (!edits.edits.has(ref) || ref.current.saving?.() || !ref.current.dirty) return
        if (!await ref.current.save?.() || savingRequest.current !== confirmation) return
      }
      saved = ![...edits.edits].some(ref => ref.current.dirty && !confirmation.dirty.includes(ref))
    } catch {
      if (savingRequest.current === confirmation) setSaveFailed(true)
    } finally {
      if (savingRequest.current === confirmation) {
        savingRequest.current = null
        setSavingLeave(false)
        setConfirmation(null)
        if (!saved) {
          setPalette(false)
          focusPart.current = 'validation'
        }
      }
    }
    if (saved) confirmation.action()
  }
  const closePalette = () => {
    restoredFocus.current = paletteTrigger.current ?? searchButton.current
    setPalette(false)
  }
  const openPalette = event => {
    if (confirmation) return
    if (palette) {
      paletteInput.current?.focus()
      return
    }
    const trigger = event?.currentTarget ?? dialog.current.ownerDocument.activeElement
    paletteTrigger.current = dialog.current.contains(trigger) && trigger !== dialog.current ? trigger : searchButton.current
    setPalette(true)
    setLanding(null)
    setQuery('')
    setHitAt(0)
  }
  const navigateTo = (targetId, { fromPalette = false, fromRail = false, trigger, onArrive, control, returnTo } = {}) => {
    if (confirmation) return
    const next = resolveTarget(targetId)
    setUnavailable(!next)
    if (!next) return
    const part = next.section.id
    const move = () => {
      setSaveFailed(false)
      setReleaseReturn(returnTo ?? null)
      setLanding(control ? { id: part, control } : null)
      focusPart.current = (fromPalette || Boolean(control)) && 'page'
      focusNav.current = !fromPalette && (next.group !== group || fromRail)
      if (fromPalette) setPalette(false)
      if (part !== activePart) {
        if (next.group === group) {
          const order = parts.map(item => item.id)
          setDirection(order.indexOf(part) > order.indexOf(activePart) ? 'right' : 'left')
        } else setDirection(groups.indexOf(next.group) > groups.indexOf(group) ? 'down' : 'up')
        if (control) positions.current.delete(part)
        positions.current.set(activePart, scroll.current.scrollTop)
        onNavigate?.(activePart, part)
        setDestination(part)
      }
      onArrive?.()
    }
    if (part !== activePart) requestLeave(move, trigger, part)
    else move()
  }
  const pickHit = hit => {
    if (!hit) return
    const returnTo = paletteTrigger.current?.closest?.('[data-release-notes]') && hit.id !== activePart
      ? { page: activePart, control: 'release-search' } : undefined
    navigateTo(hit.id, { fromPalette: true, control: hit.control, returnTo })
  }
  const onSearchKeyDown = event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!hits.length) return
      setHitAt((selectedHit + (event.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length)
    } else if (event.key === 'Enter' && hits[selectedHit]) {
      event.preventDefault()
      pickHit(hits[selectedHit])
    }
  }
  const onKeyDown = event => {
    if (event.defaultPrevented || confirmation || closing || event.nativeEvent.isComposing || event.keyCode === 229) return
    // A section can open its own dialog, including through a portal outside the list item.
    const owner = event.target.closest('dialog, [role=alertdialog], [role=dialog]')
    if (event.key === 'Tab') return keepFocusInDialog(event)
    if (owner && owner !== event.currentTarget && !palette) return
    const modifier = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    if (modifier && !event.altKey && !event.shiftKey && String(event.key).toLowerCase() === 'k') {
      event.preventDefault()
      if (palette) closePalette()
      else openPalette()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (palette) closePalette()
      else requestLeave(close)
    }
  }
  const pageBody = h('section', { key: activePart, ref: partRef, className: 'bt-set-part', 'data-part': activePart, 'data-move': direction,
    tabIndex: -1, 'aria-label': t(target.section.label) },
  h('div', { id: partId, className: 'bt-set-part-body' },
    activePart === 'overview' ? h(SettingsOverview, { overview, available, isReadOnly, onNavigate: navigateTo })
      : h(SettingsEdits.Provider, { value: editable ? edits : null },
        saveFailed && editable ? h('p', { role: 'alert', className: 'bt-main-error' }, t('Request failed')) : null,
        !readOnly && section.readOnly ? h(StatusChip, null, t('Read-only')) : null,
        h(SettingsSectionOutlet, { id: activePart, section, readOnly, renderSlot,
          close: () => requestLeave(close), navigate: navigateTo }))))
  const anchors = parts.length > 1
    ? h(SettingsNav, { axis: 'x', active: activePart, className: 'bt-settings-anchors', 'aria-label': t('On this page'),
      onKeyDown: event => moveFocus(event, 'ArrowLeft', 'ArrowRight') },
      parts.map(part => h('button', { key: part.id, type: 'button', className: 'bt-anchor',
        'aria-current': activePart === part.id ? 'location' : undefined, 'data-target': part.id, 'aria-controls': activePart === part.id ? partId : undefined,
        onClick: () => navigateTo(part.id) },
      t(part.label))))
    : null
  const groupButtons = groups.map((nextGroup, index) =>
    h('button', {
      key: nextGroup.id,
      ref: nextGroup.id === group.id ? selectedGroup : undefined,
      type: 'button',
      className: 'bt-settings-item',
      'data-group': nextGroup.id,
      'data-divider': index > 0 && groups[index - 1].cluster !== nextGroup.cluster ? true : undefined,
      title: t(nextGroup.label),
      'aria-current': nextGroup.id === group.id ? 'page' : undefined,
      onClick: () => navigateTo(settingsParts(nextGroup, available)[0].id, { fromRail: true }),
    }, h(pageIcons[nextGroup.icon] ?? GearIcon),
    h('span', { className: 'bt-settings-label' }, t(nextGroup.label)),
    nextGroup.id === 'models' && overview?.needsModel && available({ id: 'providers' }) && !isReadOnly('providers')
      ? h('span', { className: 'bt-settings-dot', 'data-tone': 'warn' }) : null))

  const closeLabel = backLabel ?? t('Back to workbench')
  const toolbar = h('div', { className: palette ? 'bt-settings-top bt-set-palette' : 'bt-settings-top',
    role: palette ? 'dialog' : undefined, 'aria-modal': palette ? !confirmation : undefined,
    'aria-label': palette ? t('Search settings') : undefined },
  h('div', { className: 'bt-set-palette-head' },
    h('button', { ref: searchButton, type: 'button', className: 'bt-set-search', 'aria-label': t('Search'),
      tabIndex: -1, onClick: openPalette }, h(SearchIcon)),
    h('input', { ref: paletteInput, className: 'bt-set-search-input', type: 'search', value: palette ? query : '', role: 'combobox',
      placeholder: t('Search settings'), 'aria-label': t('Search settings'), 'aria-expanded': Boolean(hits.length),
      'aria-keyshortcuts': mac ? 'Meta+K' : 'Control+K',
      'aria-controls': `${id}-results`, 'aria-autocomplete': 'list', 'aria-activedescendant': hitId,
      onClick: openPalette, onInput: event => {
        if (!palette) openPalette(event)
        setQuery(event.currentTarget.value)
        setHitAt(0)
      }, onKeyDown: onSearchKeyDown }),
    !palette ? h('kbd', { className: 'bt-set-kbd' }, searchShortcut) : null,
    palette && query ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => {
      setQuery(''); setHitAt(0); paletteInput.current?.focus()
    } }, t('Clear search')) : null,
    palette ? h('button', { type: 'button', className: 'bt-icon-btn', 'aria-label': t('Close search'), onClick: closePalette }, h(CloseIcon))
      : h('button', { className: 'bt-settings-back bt-settings-close', type: 'button', 'aria-label': closeLabel, title: closeLabel,
        onClick: event => requestLeave(close, event.currentTarget) }, h(CloseIcon))),
  palette && !isReadOnly('appearance') && sections.appearance?.render
    ? h(AppearanceSearch, { control: hits[0]?.id === 'appearance' ? hits[0].control : undefined }) : null,
  h('div', { className: 'bt-set-search-list', role: 'listbox', id: `${id}-results`, 'aria-label': t('Search settings'), hidden: !hits.length },
    hits.map((hit, index) => h('button', { key: `${hit.group}:${hit.id}`, type: 'button', role: 'option',
      id: `${id}-hit-${hit.id}`, tabIndex: -1, 'aria-selected': index === selectedHit,
      className: 'bt-set-search-hit', 'data-active': index === selectedHit || undefined, onMouseMove: () => setHitAt(index),
      onClick: () => pickHit(hit) },
    h('span', { className: 'bt-set-hit-icon' }, h(sectionIcons[hit.id] ?? pageIcons[hit.group] ?? GearIcon)),
    h('span', { className: 'bt-set-search-title' }, h(SearchTitle, { label: hit.label }))))),
  palette && !hits.length && query.trim() ? h('p', { className: 'bt-set-search-empty', role: 'status' }, t('No matching settings')) : null)

  return h(SettingsSectionContext.Provider, { value: { sections, readOnly, navigate: navigateTo, requestLeave,
    control: landing?.id === activePart ? landing.control : undefined,
    openSearch: trigger => openPalette({ currentTarget: trigger }) } },
    h('div', { className: 'bt-settings-layer bt-superagent-settings-layer', tabIndex: -1,
      'data-closing': closing || undefined, onKeyDown: closing ? event => { event.preventDefault(); event.stopPropagation() } : undefined },
    h('div', { className: 'bt-scrim', 'aria-hidden': true, onMouseDown: event => event.preventDefault(),
      onClick: () => {
        if (confirmation || closing) return
        if (palette) closePalette()
        else requestLeave(close)
      } }),
    h('section', { ref: dialog, className: 'bt-settings bt-superagent-settings', role: 'dialog', 'aria-modal': !confirmation && !palette,
      tabIndex: -1, 'aria-label': t('Settings'), onKeyDown, inert: closing },
      h('div', { className: 'bt-settings-rail', inert: !!confirmation }, toolbar,
        h(SettingsNav, { axis: 'y', active: group.id, id: `${id}-navigation`, className: 'bt-settings-nav', inert: palette,
          'aria-label': t('Settings pages'), onKeyDown: event => moveFocus(event, 'ArrowUp', 'ArrowDown') }, groupButtons)),
      h('div', { className: 'bt-settings-main-wrap', inert: palette || !!confirmation }, h(SettingsPage, {
        title: h('span', { key: group.id, className: 'bt-settings-title' }, t(group.label)),
        actions: readOnly ? h(StatusChip, null, t('Read-only'))
          : releaseReturn && resolveTarget(releaseReturn.page) ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
            onClick: event => navigateTo(releaseReturn.page, { control: releaseReturn.control, fromPalette: true,
              trigger: event.currentTarget }) }, t('Back to release notes')) : null,
        scrollRef: scroll,
        tabs: anchors,
      }, unavailable || !requested || groups.length === 1 && parts.length === 1 ? h(SettingsSectionState) : null, pageBody)),
      palette ? h('div', { className: 'bt-set-palette-scrim', 'aria-hidden': true,
        onMouseDown: event => event.preventDefault(), onClick: closePalette }) : null,
      confirmation ? h('div', { className: 'bt-settings-confirm-layer' },
        h('div', { className: 'bt-scrim', onClick: keep }),
        h('div', { ref: confirmDialog, tabIndex: -1, className: 'bt-settings-confirm', role: 'alertdialog', 'aria-modal': true,
          'aria-busy': savingLeave,
          'aria-labelledby': `${id}-unsaved`, 'aria-describedby': `${id}-discard`, onKeyDown: event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Tab') keepFocusInDialog(event)
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            keep()
          } },
        h('h2', { id: `${id}-unsaved` }, t('Unsaved changes')),
        h('p', { id: `${id}-discard` }, t('Save your changes before leaving this page?')),
        h('div', { className: 'bt-actions' },
          h('button', { ref: keepEditing, type: 'button', className: 'bt-soft', disabled: savingLeave, onClick: keep }, t('Keep editing')),
          h('button', { type: 'button', className: 'bt-soft bt-danger', disabled: savingLeave, onClick: discard }, t('Discard changes')),
          confirmation.dirty.every(ref => ref.current?.save) ? h('button', { type: 'button', className: 'bt-send bt-soft', disabled: savingLeave,
            'aria-busy': savingLeave || undefined, onClick: saveAndLeave }, t(savingLeave ? 'Saving…' : 'Save and continue')) : null))) : null)))
}

export function SettingsShell({ open = true, sections, appearanceContext, appearanceScope, appearanceCall, appearanceInstanceId,
  appearanceMainModel, readOnly = false, ...props }) {
  if (!open) return null
  const workspace = h(SettingsWorkspace, { ...props, sections: { about: ABOUT_SETTINGS_SECTION, ...sections }, readOnly })
  return appearanceContext && !readOnly ? h(AppearanceEditor, { ctx: appearanceContext, scope: appearanceScope,
    call: appearanceCall, instanceId: appearanceInstanceId, mainModel: appearanceMainModel }, workspace) : workspace
}

export const SETTINGS_SHELL_CSS = `
.bt-superagent-settings-layer {
  inset: 0; align-items: center; justify-content: center; pointer-events: auto;
  padding: max(24px, var(--dsh-frame-overlay-top, 0px)) 24px; box-sizing: border-box;
  overscroll-behavior: contain; -webkit-app-region: no-drag;
}
.bt-superagent-settings-layer > .bt-scrim { background: color-mix(in srgb, var(--bt-scrim) 65%, transparent); }
body[data-ds-dark-theme] .bt-superagent-settings { color-scheme: dark; }
.bt-settings.bt-superagent-settings {
  --bt-set-top: 60px;
  container: bt-settings-workspace / inline-size;
  position: relative; display: flex; min-width: 0; min-height: 0; width: min(1100px, 100%); height: min(780px, 100%);
  padding: var(--bt-set-top) 10px 10px 0; overflow: hidden; box-sizing: border-box;
  border-radius: var(--bt-radius-dialog); border: 1px solid var(--bt-line); box-shadow: var(--bt-shadow-lg);
  font: var(--bt-font-body)/var(--bt-line-body) var(--bt-font); color: var(--bt-ink); background: var(--bt-sidebar);
}
.bt-settings-rail {
  --bt-rail-inset: 12px;
  flex: none; width: 204px; min-height: 0; display: flex; flex-direction: column; box-sizing: border-box;
}
.bt-settings-top {
  position: absolute; inset: 0 0 auto; z-index: 20; display: flex; flex-direction: column;
  max-height: calc(100% - 10px); color: var(--bt-ink);
}
.bt-set-palette-head {
  flex: none; height: var(--bt-set-top); display: flex; align-items: center; gap: 8px; box-sizing: border-box;
  padding: 0 14px 0 18px; color: var(--bt-ink-2);
}
.bt-settings-top :is(.bt-settings-close, .bt-icon-btn, .bt-set-search) {
  display: inline-flex; flex: none; position: static; align-items: center; justify-content: center;
  width: 32px; height: 32px; padding: 0; color: var(--bt-ink-2); border: 0; cursor: pointer;
  border-radius: var(--bt-radius-input); background: transparent;
}
.bt-settings-top :is(.bt-settings-close, .bt-icon-btn, .bt-set-search):hover { color: var(--bt-ink); background: var(--bt-surface-hover); }
.bt-superagent-settings .bt-set-search { width: 24px; }
.bt-settings-label { flex: 1; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.bt-set-kbd { flex: none; padding: 0 6px; background: var(--bt-surface-hover); border-radius: var(--bt-radius-tag); font: 500 var(--bt-font-small)/20px var(--bt-font); }
.bt-superagent-settings .bt-settings-nav {
  display: flex; flex: 1; flex-direction: column; align-items: stretch; gap: 2px; min-height: 0; width: 100%;
  padding: 4px var(--bt-rail-inset) 16px; box-sizing: border-box; background: none; border: 0;
  overflow-y: auto; overscroll-behavior: contain; scroll-padding-block: 8px; scrollbar-width: thin;
}
.bt-superagent-settings .bt-settings-nav[hidden] { display: none; }
.bt-superagent-settings .bt-settings-item {
  flex: none; gap: 10px; padding: 7px 10px; min-height: 34px; min-width: 0; box-sizing: border-box;
  text-align: start; border-radius: var(--bt-radius-input); font-size: var(--bt-font-body); line-height: 20px;
  color: var(--bt-ink-2); background: transparent; box-shadow: none; transition: none;
}
.bt-settings-nav .bt-settings-item[data-divider] { margin-block-start: 16px; }
.bt-superagent-settings .bt-settings-item:hover { color: var(--bt-ink); background: var(--bt-surface-hover); }
.bt-superagent-settings .bt-settings-nav .bt-settings-item[aria-current=page] {
  background: var(--bt-surface-pressed); color: var(--bt-ink); font-weight: 600;
}
.bt-superagent-settings .bt-settings-nav[data-glide] .bt-settings-item[aria-current=page] { background: transparent; }
.bt-superagent-settings .bt-settings-nav > .bt-thumb {
  inset-inline: var(--bt-rail-inset); background: var(--bt-surface-pressed); box-shadow: none;
}
.bt-settings-nav .bt-settings-item[aria-current=page] > svg { color: var(--bt-accent-text); }
.bt-superagent-settings :is(.bt-settings-item, .bt-settings-back, .bt-set-search, .bt-ov-tile) > svg,
.bt-set-hit-icon > svg { flex: none; width: 16px; height: 16px; }
.bt-settings-dot { flex: none; width: 6px; height: 6px; border-radius: var(--bt-radius-round); background: var(--bt-warn); }

.bt-settings-main-wrap {
  flex: 1; min-width: 0; min-height: 0; display: flex; overflow: hidden; box-sizing: border-box;
  border-radius: var(--bt-radius-card); background: var(--bt-main); box-shadow: 0 0 0 1px var(--bt-line);
}
.bt-superagent-settings .bt-settings-main {
  --bt-set-gutter: 32px;
  --bt-set-inset: max(var(--bt-set-gutter), (100% - 960px) / 2);
  display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; min-width: 0;
}
.bt-superagent-settings .bt-ps-page > .bt-settings-head {
  flex: none; padding: 22px var(--bt-set-inset) 8px; background: var(--bt-main);
}
.bt-superagent-settings .bt-settings-head:not(:has(+ .bt-settings-anchors)) { padding-bottom: 16px; border-bottom: 1px solid var(--bt-line); }
.bt-superagent-settings .bt-settings-head h2 { font-size: var(--bt-font-page); line-height: 28px; font-weight: 600; letter-spacing: -.02em; animation: none; }
.bt-settings-title { display: block; }
.bt-settings-anchors {
  position: relative; display: flex; align-items: stretch; flex: none; gap: 24px; max-height: 30%;
  padding-inline: var(--bt-set-inset); overflow: auto; scrollbar-width: thin; overscroll-behavior: contain;
  background: var(--bt-main); border-bottom: 1px solid var(--bt-line);
}
.bt-anchor {
  position: relative; flex: none; max-width: 100%; min-height: 40px; padding: 8px 0 12px; box-sizing: border-box;
  border: 0; background: transparent; color: var(--bt-ink-2); font: 500 var(--bt-font-body)/20px var(--bt-font);
  text-align: start; overflow-wrap: anywhere; cursor: pointer;
}
.bt-anchor:hover, .bt-anchor[aria-current=location] { color: var(--bt-accent-text); }
.bt-anchor::after {
  content: ''; position: absolute; inset: auto 0 0; height: 2px; border-radius: var(--bt-radius-tag);
  background: currentColor; opacity: 0; transform: scaleX(.5);
}
.bt-anchor[aria-current=location]::after { opacity: 1; transform: scaleX(1); }
.bt-settings-anchors[data-glide] .bt-anchor::after { display: none; }
.bt-settings-anchors > .bt-thumb { top: auto; bottom: 0; height: 2px; border-radius: var(--bt-radius-tag); background: var(--bt-accent-text); }
.bt-superagent-settings .bt-settings-anchors .bt-anchor:focus-visible { outline: 2px solid var(--bt-focus); outline-offset: -2px; border-radius: var(--bt-radius-tag); }
.bt-superagent-settings .bt-ps-page > .bt-settings-scroll {
  padding: 20px var(--bt-set-inset) 32px; gap: 16px; min-width: 0; overflow-wrap: anywhere;
  overscroll-behavior: contain; scrollbar-gutter: stable; scrollbar-color: var(--bt-line-2) transparent; scroll-padding-block: 12px 24px;
}
.bt-set-part { flex: none; min-width: 0; width: 100%; max-width: 960px; margin-inline: auto; box-sizing: border-box; }
@container bt-settings-workspace (width < 960px) {
  .bt-settings-rail { --bt-rail-inset: 8px; width: 184px; }
  .bt-settings-rail .bt-settings-item { gap: 8px; padding-inline: 8px; font-size: 13px; }
  .bt-superagent-settings .bt-settings-main { --bt-set-gutter: 20px; }
  .bt-settings-anchors { column-gap: 16px; }
}

.bt-settings-confirm-layer {
  position: absolute; inset: 0; z-index: 30; display: grid; grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr); padding: 16px; place-items: center;
}
.bt-set-palette-scrim { position: absolute; inset: var(--bt-set-top) 0 0; z-index: 10; }
.bt-set-search-list:not([hidden]), .bt-set-search-empty, .bt-settings-confirm {
  position: relative; display: flex; flex-direction: column; box-sizing: border-box;
  border-radius: var(--bt-radius-card); border: 1px solid var(--bt-line);
  background: var(--bt-surface-raised); box-shadow: var(--bt-shadow-lg); color: var(--bt-ink);
}
.bt-settings-top :is(.bt-set-search-list, .bt-set-search-empty) { margin-inline: 12px; }
.bt-set-quick { margin: 0 12px 6px; overflow-y: auto; overscroll-behavior: contain; }
.bt-set-quick .bt-set-row { flex-wrap: wrap; }
.bt-set-quick .bt-actions { padding: 8px 12px; display: flex; flex-wrap: wrap; gap: 8px; }
.bt-appearance-review { padding: 12px; min-width: 0; }
.bt-appearance-review h3 { margin: 0 0 12px; font-size: var(--bt-font-heading); }
.bt-appearance-review-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; padding-block: 8px; border-block-start: 1px solid var(--bt-line); }
.bt-appearance-review-row label { display: flex; align-items: center; gap: 8px; min-width: 152px; }
.bt-appearance-review-row small { color: var(--bt-ink-2); }
.bt-appearance-review-row input[type=number] { width: 64px; }
.bt-appearance-review-row [role=status] { margin-inline-start: auto; }
.bt-appearance-proposal { display: flex; flex-direction: column; gap: 10px; padding: 12px; }
.bt-appearance-proposal > label:first-child { display: flex; flex-direction: column; gap: 6px; }
.bt-appearance-proposal textarea { width: 100%; min-height: 72px; resize: vertical; box-sizing: border-box; }
.bt-appearance-proposal-consent { display: flex; align-items: flex-start; gap: 8px; }
.bt-appearance-proposal-source { color: var(--bt-ink-2); overflow-wrap: anywhere; }
.bt-appearance-proposal-issues { margin: 0; padding-inline-start: 24px; color: var(--bt-warn); }
.bt-set-save-error { display: flex; align-items: center; gap: 8px; padding: 8px 12px; color: var(--bt-danger); }
.bt-set-search-input {
  flex: 1; min-width: 0; min-height: 32px; padding: 0; border: 0; border-radius: var(--bt-radius-tag);
  color: var(--bt-ink); background: none; font: inherit; font-size: var(--bt-font-heading);
}
.bt-set-search-input::placeholder { color: var(--bt-ink-3); }
.bt-set-search-input::-webkit-search-cancel-button { display: none; }
.bt-set-search-list:not([hidden]) {
  gap: 4px; min-height: 0; max-height: 460px; overflow-y: auto; padding: 8px;
  scroll-padding-block: 8px; overscroll-behavior: contain; scrollbar-width: thin;
}
.bt-set-search-hit {
  flex: none; display: flex; align-items: center; gap: 12px; min-height: 40px; padding: 8px 12px;
  border: 0; border-radius: var(--bt-radius-input); background: transparent; color: var(--bt-ink);
  font: inherit; font-weight: 500; text-align: start; cursor: pointer;
}
.bt-set-search-hit[data-active] { background: var(--bt-active); }
.bt-set-hit-icon { flex: none; display: flex; color: var(--bt-ink-2); }
.bt-set-search-hit[data-active] .bt-set-hit-icon { color: var(--bt-accent-text); }
.bt-set-search-title { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.bt-set-search-path { color: var(--bt-ink-2); font-size: 13px; font-weight: 400; }
.bt-set-search-empty { margin-block: 0; padding: 16px; text-align: center; color: var(--bt-ink-2); }
.bt-settings-confirm { width: min(100%, 480px); max-height: 100%; overflow: auto; padding: 24px; border-radius: var(--bt-radius-popover); }
.bt-settings-confirm h2 { margin: 0; font-size: var(--bt-font-title); line-height: 24px; }
.bt-settings-confirm p { margin: 8px 0 24px; color: var(--bt-ink-2); }
.bt-settings-confirm .bt-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.bt-superagent-settings :is(.bt-settings-item, .bt-settings-back, .bt-set-search, .bt-set-part, .bt-set-palette button, .bt-set-search-input, .bt-settings-confirm button):focus-visible {
  outline: 2px solid var(--bt-focus); outline-offset: 2px;
}

.bt-ov-page { display: flex; flex-direction: column; gap: 24px; min-width: 0; }
.bt-ov-attention {
  display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 16px;
  border-radius: var(--bt-radius-row); background: color-mix(in srgb, var(--bt-warn) 10%, var(--bt-surface-raised));
}
.bt-ov-section > h3 { margin: 0 0 8px; font-size: var(--bt-font-heading); font-weight: 600; }
.bt-ov-tiles, .bt-ov-roles, .bt-ov-links { display: grid; gap: 8px 12px; min-width: 0; }
.bt-ov-tiles { grid-template-columns: repeat(var(--bt-ov-columns), minmax(0, 1fr)); }
.bt-ov-roles { grid-template-columns: repeat(auto-fit, minmax(min(156px, 100%), 1fr)); }
.bt-ov-links { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 4px; }
.bt-ov-bot, .bt-ov-tile {
  display: flex; align-items: center; gap: 12px; min-width: 0; padding: 16px; text-align: start;
  background: var(--bt-surface-raised); color: var(--bt-ink); border: 1px solid var(--bt-line);
  border-radius: var(--bt-radius-card); box-shadow: var(--bt-card-shadow); overflow-wrap: anywhere;
  font: 500 var(--bt-font-body)/20px var(--bt-font); cursor: pointer;
}
.bt-ov-bot, .bt-ov-tile-copy { display: flex; flex-direction: column; align-items: stretch; gap: 4px; min-width: 0; }
.bt-ov-tile-copy { flex: 1; }
.bt-ov-value, .bt-ov-bot-model { color: var(--bt-ink-2); font-size: 13px; font-weight: 400; line-height: 18px; overflow-wrap: anywhere; }
.bt-ov-links .bt-settings-item { min-height: 40px; padding-inline: 16px; color: var(--bt-ink); }
.bt-ov-links .bt-settings-item > svg, .bt-ov-tile > svg { color: var(--bt-ink-2); }
.bt-ov-bot:hover, .bt-ov-tile:hover { background: var(--bt-surface-hover); border-color: var(--bt-line-2); }
.bt-superagent-settings :is(.bt-settings-item, .bt-settings-back, .bt-set-search, .bt-ov-bot, .bt-ov-tile):active {
  background: var(--bt-surface-pressed); color: var(--bt-ink);
}
.bt-settings-nav .bt-settings-item[aria-current=page]:hover { box-shadow: inset 0 0 0 1px var(--bt-line-2); }
.bt-anchor:active { color: var(--bt-ink); }
.bt-ov-page :is(.bt-settings-item, .bt-ov-tile):is(:hover, :focus-visible) > svg { color: var(--bt-accent-text); }
@container bt-settings-content (width < 640px) {
  .bt-ov-tiles, .bt-ov-links { grid-template-columns: minmax(0, 1fr); }
  .bt-ov-roles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .bt-ov-page { gap: 16px; }
}

@keyframes bt-settings-enter {
  from { opacity: 0; translate: var(--bt-set-from, 0 4px); }
  to { opacity: 1; translate: 0 0; }
}
@keyframes bt-settings-open {
  from { opacity: 0; translate: 0 8px; scale: .985; }
  to { opacity: 1; translate: 0 0; scale: 1; }
}
@media (prefers-reduced-motion: no-preference) {
  .bt-set-part[data-move=up] { --bt-set-from: 0 -8px; }
  .bt-set-part[data-move=down] { --bt-set-from: 0 8px; }
  .bt-set-part[data-move=left] { --bt-set-from: -12px 0; }
  .bt-set-part[data-move=right] { --bt-set-from: 12px 0; }
  body:not([data-bt-motion=quiet]) .bt-superagent-settings :is(.bt-settings-item, .bt-set-search, .bt-anchor, .bt-ov-bot, .bt-ov-tile, .bt-set-search-hit) {
    transition: color var(--bt-duration-fast), background-color var(--bt-duration-fast), border-color var(--bt-duration-fast), scale var(--bt-duration-base) var(--bt-ease-spring);
  }
  body:not([data-bt-motion=quiet]) :is(.bt-ov-tile > svg:last-child, .bt-ov-links button > svg:last-child) {
    transition: translate var(--bt-duration-base) var(--bt-ease-out), color var(--bt-duration-fast);
  }
  body:not([data-bt-motion=quiet]) .bt-ov-page :is(.bt-ov-tile, .bt-settings-item):hover > svg:last-child { translate: 2px 0; }
  body:not([data-bt-motion=quiet]) :is(.bt-settings-title, .bt-settings-scroll > .bt-set-part) {
    animation: bt-settings-enter var(--bt-duration-enter) var(--bt-ease-out);
  }
  body:not([data-bt-motion=quiet]) :is(.bt-superagent-settings, .bt-settings-confirm) { animation: bt-settings-open var(--bt-duration-enter) var(--bt-ease-out); }
  body:not([data-bt-motion=quiet]) .bt-superagent-settings-layer[data-closing] > .bt-superagent-settings {
    animation: bt-dialog-sink 160ms ease-in forwards;
  }
  body:not([data-bt-motion=quiet]) .bt-set-palette :is(.bt-set-search-list, .bt-set-search-empty) { animation: bt-settings-enter var(--bt-duration-base) var(--bt-ease-out); }
  body:not([data-bt-motion=quiet]) .bt-superagent-settings-layer .bt-scrim { animation: bt-fade var(--bt-duration-fast) var(--bt-ease-out); }
}
body[data-bt-motion=quiet] .bt-superagent-settings-layer :is(.bt-superagent-settings, .bt-scrim) { animation: none; }
@media (prefers-reduced-motion: reduce) {
  .bt-superagent-settings-layer :is(.bt-superagent-settings, .bt-settings-page > *, .bt-scrim) { animation: none !important; }
}
`
