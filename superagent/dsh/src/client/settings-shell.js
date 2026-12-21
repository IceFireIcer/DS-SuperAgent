import { createElement as h, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SettingsEdits, useSettingsEdit } from './settings-edits.js'
import {
  CalendarIcon, ChevronLeftIcon, CloseIcon, ConnectorIcon, FolderIcon, GaugeIcon,
  GearIcon, GlobeIcon, InfoIcon, MemoryIcon, PeopleIcon, PlugIcon, SearchIcon, SideIcon, SlidersIcon,
  TerminalIcon,
} from './icons.js'
import { t } from './i18n.js'
import { reducedMotion, useLinger } from './motion.js'
import { ABOUT_SETTINGS_SECTION } from './settings-about.js'
import { SETTINGS_GROUPS, searchSettings, settingsParts, settingsTarget } from './settings-navigation.js'
import { SettingsOverview } from './settings-overview.js'
import { SettingsPage, StatusChip } from './product-settings-components.js'
import { SETTINGS_SECTION_SLOT, SettingsGuidance, settingsSectionAvailable, SettingsSectionContext,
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
  const dialog = event.target.closest('[role=alertdialog], [role=dialog]') ?? event.currentTarget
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
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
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

function SettingsWorkspace({ sections, renderSlot, initialPage, onClose, onNavigate, returnFocus, roleDraft,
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
  const [keptPalette, paletteLeaving] = useLinger(palette, 120)
  const [query, setQuery] = useState('')
  const [hitAt, setHitAt] = useState(0)
  const [pendingLeave, setConfirmation] = useState(null)
  const id = useId()
  const dialog = useRef(null)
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
      else if (canFocus(previous)) previous.focus()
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
    if (confirmation || palette) return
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
    if (!paletteInput.current?.closest('.bt-set-palette')?.contains(document.activeElement)) {
      paletteInput.current?.focus({ preventScroll: true })
    }
    if (hitId) document.getElementById(hitId)?.scrollIntoView?.({ block: 'nearest' })
  }, [hitId, palette, confirmation])
  useLayoutEffect(() => {
    const box = scroll.current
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
    if (!leaveRequest) return
    // Sidebar shortcuts can switch sections within the visit. Callbacks leave the workspace.
    leaveRequest.current = (action, trigger, targetId) => typeof action === 'string'
      ? navigateTo(action, { trigger, fromRail: true, fromPalette: palette })
      : requestLeave(action, trigger, targetId)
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
    const trigger = event?.currentTarget ?? dialog.current.ownerDocument.activeElement
    paletteTrigger.current = dialog.current.contains(trigger) && trigger !== dialog.current ? trigger : searchButton.current
    setPalette(true)
    setQuery('')
    setHitAt(0)
  }
  const navigateTo = (targetId, { fromPalette = false, fromRail = false, trigger } = {}) => {
    if (confirmation) return
    const next = resolveTarget(targetId)
    setUnavailable(!next)
    if (!next) return
    const part = next.section.id
    const move = () => {
      setSaveFailed(false)
      focusPart.current = fromPalette && 'page'
      focusNav.current = !fromPalette && (next.group !== group || fromRail)
      if (fromPalette) setPalette(false)
      if (part !== activePart) {
        positions.current.set(activePart, scroll.current.scrollTop)
        onNavigate?.(activePart, part)
        setDestination(part)
      }
    }
    if (part !== activePart) requestLeave(move, trigger, part)
    else move()
  }
  const pickHit = hit => {
    if (!hit) return
    navigateTo(hit.id, { fromPalette: true })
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
    if (event.defaultPrevented || confirmation || event.nativeEvent.isComposing || event.keyCode === 229) return
    // A section can open its own dialog, including through a portal outside the list item.
    const owner = event.target.closest('[role=alertdialog], [role=dialog]')
    if (event.key === 'Tab' && owner) return keepFocusInDialog(event)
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
      else requestLeave(onClose)
    }
  }
  const pageBody = h('section', { key: activePart, className: 'bt-set-part', 'data-part': activePart,
    tabIndex: -1, 'aria-label': t(target.section.label) },
  h('div', { id: partId, className: 'bt-set-part-body' },
    activePart === 'overview' ? h(SettingsOverview, { overview, available, isReadOnly, onNavigate: navigateTo })
      : h(SettingsEdits.Provider, { value: editable ? edits : null },
        saveFailed && editable ? h('p', { role: 'alert', className: 'bt-main-error' }, t('Request failed')) : null,
        !readOnly && section.readOnly ? h(StatusChip, null, t('Read-only')) : null,
        h(SettingsSectionOutlet, { id: activePart, section, readOnly, renderSlot,
          close: () => requestLeave(onClose), navigate: navigateTo }),
        editable && (!section.status || section.status === 'ready') && ['roles', 'usage-budgets', 'operation-policy'].includes(activePart)
          ? h(SettingsGuidance, { id: activePart, overview }) : null)))
  const anchors = parts.length > 1
    ? h('nav', { className: 'bt-settings-anchors', 'aria-label': t('On this page'),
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

  return h(SettingsSectionContext.Provider, { value: { sections, readOnly, navigate: navigateTo } },
    h('section', { ref: dialog, className: 'bt-superagent-settings',
      tabIndex: -1, 'aria-label': t('Settings'), onKeyDown },
      h('div', { className: 'bt-settings-rail', inert: palette || !!confirmation },
        h('button', { className: 'bt-settings-back bt-settings-close', type: 'button',
          onClick: event => requestLeave(onClose, event.currentTarget) }, h(ChevronLeftIcon), t('Back to workbench')),
        h('button', { ref: searchButton, type: 'button', className: 'bt-set-search', 'aria-label': t('Search'), 'aria-haspopup': 'dialog',
          'aria-keyshortcuts': mac ? 'Meta+K' : 'Control+K', onClick: openPalette },
        h(SearchIcon), h('span', { className: 'bt-set-search-label' }, t('Search')), h('kbd', { className: 'bt-set-kbd' }, searchShortcut)),
        h('nav', { id: `${id}-navigation`, className: 'bt-settings-nav', 'aria-label': t('Settings pages'),
          onKeyDown: event => moveFocus(event, 'ArrowUp', 'ArrowDown') }, groupButtons)),
      h('div', { className: 'bt-settings-main-wrap', inert: palette || !!confirmation }, h(SettingsPage, {
        title: h('span', { key: group.id, className: 'bt-settings-title' }, t(group.label)),
        actions: readOnly ? h(StatusChip, null, t('Read-only')) : null,
        scrollRef: scroll,
        tabs: anchors,
      }, unavailable || !requested || groups.length === 1 && parts.length === 1 ? h(SettingsSectionState) : null, pageBody)),
      keptPalette && !(paletteLeaving && (reducedMotion() || document.body?.dataset.btMotion === 'quiet')) ? h('div', { className: 'bt-set-palette-layer',
        inert: paletteLeaving || !!confirmation, 'data-leaving': paletteLeaving || undefined },
        h('div', { className: 'bt-set-palette-scrim', onMouseDown: event => event.preventDefault(), onClick: closePalette }),
        h('div', { className: 'bt-set-palette', role: 'dialog', 'aria-modal': !confirmation, 'aria-label': t('Search settings') },
          h('div', { className: 'bt-set-palette-head' },
            h(SearchIcon),
            h('input', { ref: paletteInput, className: 'bt-set-search-input', type: 'search', value: query, role: 'combobox',
              placeholder: t('Search settings'), 'aria-label': t('Search settings'), 'aria-expanded': Boolean(hits.length),
              'aria-controls': `${id}-results`, 'aria-autocomplete': 'list', 'aria-activedescendant': hitId,
              onInput: event => { setQuery(event.currentTarget.value); setHitAt(0) }, onKeyDown: onSearchKeyDown }),
            query ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => {
              setQuery(''); setHitAt(0); paletteInput.current?.focus()
            } }, t('Clear search')) : null,
            h('button', { type: 'button', className: 'bt-icon-btn', 'aria-label': t('Close search'), onClick: closePalette }, h(CloseIcon))),
          h('div', { className: 'bt-set-search-list', role: 'listbox', id: `${id}-results`, 'aria-label': t('Search settings'), hidden: !hits.length },
            hits.map((hit, index) => h('button', { key: `${hit.group}:${hit.id}`, type: 'button', role: 'option',
              id: `${id}-hit-${hit.id}`, tabIndex: -1, 'aria-selected': index === selectedHit,
              className: 'bt-set-search-hit', 'data-active': index === selectedHit || undefined, onMouseMove: () => setHitAt(index),
              onClick: () => pickHit(hit) },
            h('span', { className: 'bt-set-hit-icon' }, h(sectionIcons[hit.id] ?? pageIcons[hit.group] ?? GearIcon)),
            h('span', { className: 'bt-set-search-title' }, h(SearchTitle, { label: hit.label }))))),
          !hits.length && query.trim() ? h('p', { className: 'bt-set-search-empty', role: 'status' }, t('No matching settings')) : null)) : null,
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
            'aria-busy': savingLeave || undefined, onClick: saveAndLeave }, t(savingLeave ? 'Saving…' : 'Save and continue')) : null))) : null))
}

export function SettingsShell({ open = true, sections, readOnly = false, ...props }) {
  return open ? h(SettingsWorkspace, { ...props, sections: { about: ABOUT_SETTINGS_SECTION, ...sections }, readOnly }) : null
}

export const SETTINGS_SHELL_CSS = `
.bt-superagent-settings {
  container: bt-settings-workspace / inline-size;
  position: relative; display: flex; min-width: 0; min-height: 0; width: 100%; height: 100%;
  overflow: hidden; box-sizing: border-box; font: var(--bt-font-body)/var(--bt-line-body) var(--bt-font);
  color: var(--bt-ink); background: var(--bt-surface-soft);
}
.bt-settings-rail {
  --bt-rail-inset: 12px;
  flex: none; width: clamp(200px, 22%, 240px); min-height: 0; display: flex; flex-direction: column;
  box-sizing: border-box; border-inline-end: 1px solid var(--bt-line);
  background: var(--bt-sidebar);
}
.bt-superagent-settings .bt-settings-back, .bt-set-search {
  position: static; flex: none; display: flex; gap: 8px; align-items: center; justify-content: flex-start;
  width: auto; height: auto; min-height: 36px; margin-inline: var(--bt-rail-inset); padding: 8px 12px;
  border-radius: var(--bt-radius-input); color: var(--bt-ink-2); background: transparent;
  font: 500 13px/20px var(--bt-font); text-align: start; overflow-wrap: anywhere; cursor: pointer;
}
.bt-superagent-settings .bt-settings-back { margin-block: 16px 8px; }
.bt-superagent-settings .bt-settings-back:hover { background: var(--bt-surface-hover); color: var(--bt-ink); }
.bt-set-search {
  margin-bottom: 16px; padding: 6px 8px 6px 12px; border: 1px solid var(--bt-line);
  background: var(--bt-surface-raised); box-shadow: var(--bt-shadow-sm); font-weight: 400;
}
.bt-set-search:hover { border-color: var(--bt-control-edge); color: var(--bt-ink); }
.bt-set-search-label, .bt-settings-label { flex: 1; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.bt-set-kbd { flex: none; padding: 0 4px; background: var(--bt-surface-soft); border-radius: var(--bt-radius-tag); font: 500 var(--bt-font-small)/20px var(--bt-font); }
.bt-superagent-settings .bt-settings-nav {
  display: flex; flex: 1; flex-direction: column; align-items: stretch; gap: 4px; min-height: 0; width: 100%;
  padding: 4px var(--bt-rail-inset) 24px; box-sizing: border-box; background: none; border: 0;
  overflow-y: auto; overscroll-behavior: contain; scroll-padding-block: 8px; scrollbar-width: thin;
}
.bt-superagent-settings .bt-settings-nav[hidden] { display: none; }
.bt-superagent-settings .bt-settings-item {
  flex: none; gap: 12px; padding: 8px 12px; min-height: 36px; min-width: 0; box-sizing: border-box;
  text-align: start; border-radius: var(--bt-radius-input); font-size: var(--bt-font-body); line-height: 20px;
  color: var(--bt-ink-2); background: transparent; box-shadow: none; transition: none;
}
.bt-settings-nav .bt-settings-item[data-divider] { margin-block-start: 16px; }
.bt-settings-nav .bt-settings-item[data-divider]::before {
  content: ''; position: absolute; inset: -10px 12px auto; height: 1px; background: var(--bt-line);
}
.bt-superagent-settings .bt-settings-item:hover { color: var(--bt-ink); background: var(--bt-surface-hover); }
.bt-settings-nav .bt-settings-item[aria-current=page] { background: var(--bt-active); color: var(--bt-accent-text); font-weight: 600; }
.bt-settings-nav .bt-settings-item[aria-current=page] > svg { color: var(--bt-accent-text); }
.bt-settings-nav .bt-settings-item::after {
  content: ''; position: absolute; inset-inline-start: 0; top: calc(50% - 8px); width: 3px; height: 16px;
  border-radius: var(--bt-radius-tag); opacity: 0; transform: scaleY(.4); background: var(--bt-accent-text);
}
.bt-settings-nav .bt-settings-item[aria-current=page]::after { opacity: 1; transform: scaleY(1); }
.bt-superagent-settings :is(.bt-settings-item, .bt-settings-back, .bt-set-search, .bt-ov-tile) > svg,
.bt-set-hit-icon > svg { flex: none; width: 16px; height: 16px; }
.bt-settings-dot { flex: none; width: 6px; height: 6px; border-radius: var(--bt-radius-round); background: var(--bt-warn); }

.bt-settings-main-wrap { flex: 1; min-width: 0; min-height: 0; display: flex; }
.bt-superagent-settings .bt-settings-main {
  --bt-set-gutter: 24px;
  --bt-set-inset: max(var(--bt-set-gutter), (100% - 960px) / 2);
  display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; min-width: 0;
}
.bt-superagent-settings .bt-ps-page > .bt-settings-head {
  flex: none; padding: 20px var(--bt-set-inset) 8px; background: var(--bt-main);
}
.bt-superagent-settings .bt-settings-head:not(:has(+ .bt-settings-anchors)) { padding-bottom: 16px; border-bottom: 1px solid var(--bt-line); }
.bt-superagent-settings .bt-settings-head h2 { font-size: var(--bt-font-page); line-height: 28px; font-weight: 600; letter-spacing: -.02em; animation: none; }
.bt-settings-title { display: block; }
.bt-settings-anchors {
  display: flex; align-items: stretch; flex: none; flex-wrap: wrap; gap: 0 24px; max-height: 30%;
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
.bt-superagent-settings .bt-settings-anchors .bt-anchor:focus-visible { outline: 2px solid var(--bt-focus); outline-offset: -2px; border-radius: var(--bt-radius-tag); }
.bt-superagent-settings .bt-ps-page > .bt-settings-scroll {
  padding: 24px var(--bt-set-inset) 40px; gap: 16px; min-width: 0; overflow-wrap: anywhere;
  overscroll-behavior: contain; scrollbar-gutter: stable; scroll-padding-block: 12px 24px;
}
.bt-set-part { flex: none; min-width: 0; width: 100%; max-width: 960px; margin-inline: auto; box-sizing: border-box; }
@container bt-settings-workspace (width < 900px) {
  .bt-settings-rail { --bt-rail-inset: 8px; width: 192px; }
  .bt-settings-rail :is(.bt-settings-item, .bt-settings-back, .bt-set-search) { gap: 8px; padding-inline: 8px; font-size: 13px; }
  .bt-superagent-settings .bt-settings-main { --bt-set-gutter: 16px; }
  .bt-settings-anchors { column-gap: 16px; }
}

.bt-set-palette-layer, .bt-settings-confirm-layer {
  position: absolute; inset: 0; z-index: 20; display: grid; grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr); padding: 16px; place-items: center;
}
.bt-set-palette-layer { padding-top: clamp(24px, 10vh, 96px); align-items: start; }
.bt-set-palette-layer[data-leaving] { pointer-events: none; opacity: 0; }
.bt-set-palette-scrim { position: absolute; inset: 0; background: var(--bt-scrim); }
.bt-set-palette, .bt-settings-confirm {
  position: relative; display: flex; flex-direction: column; box-sizing: border-box;
  border-radius: var(--bt-radius-popover); border: 1px solid var(--bt-line);
  background: var(--bt-surface-raised); box-shadow: var(--bt-shadow-lg); color: var(--bt-ink);
}
.bt-set-palette { width: min(100%, 600px); max-height: min(100%, 520px); overflow: hidden; }
.bt-set-palette-head { flex: none; display: flex; align-items: center; gap: 12px; padding: 12px 16px; color: var(--bt-ink-2); }
.bt-set-palette-head > svg { flex: none; width: 18px; height: 18px; }
.bt-set-search-input {
  flex: 1; min-width: 0; min-height: 32px; padding: 0; border: 0; border-radius: var(--bt-radius-tag);
  color: var(--bt-ink); background: none; font: inherit; font-size: var(--bt-font-heading);
}
.bt-set-search-input::placeholder { color: var(--bt-ink-3); }
.bt-set-search-input::-webkit-search-cancel-button { display: none; }
.bt-set-search-list:not([hidden]) {
  display: flex; flex-direction: column; gap: 4px; min-height: 0; overflow-y: auto; padding: 8px;
  border-top: 1px solid var(--bt-line); scroll-padding-block: 8px; overscroll-behavior: contain; scrollbar-width: thin;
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
.bt-set-search-empty { margin: 0; padding: 16px 16px 24px; text-align: center; color: var(--bt-ink-2); }
.bt-settings-confirm-layer { z-index: 30; }
.bt-settings-confirm { width: min(100%, 480px); max-height: 100%; overflow: auto; padding: 24px; }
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
  from { opacity: 0; translate: 0 4px; }
  to { opacity: 1; translate: 0 0; }
}
@keyframes bt-settings-open {
  from { opacity: 0; translate: 0 -4px; scale: .985; }
  to { opacity: 1; translate: 0 0; scale: 1; }
}
@media (prefers-reduced-motion: no-preference) {
  body:not([data-bt-motion=quiet]) .bt-superagent-settings :is(.bt-settings-item, .bt-set-search, .bt-anchor, .bt-ov-bot, .bt-ov-tile, .bt-set-search-hit) {
    transition: color var(--bt-duration-fast), background-color var(--bt-duration-fast), border-color var(--bt-duration-fast), scale var(--bt-duration-base) var(--bt-ease-spring);
  }
  body:not([data-bt-motion=quiet]) :is(.bt-settings-nav .bt-settings-item, .bt-anchor)::after {
    transition: opacity var(--bt-duration-fast), transform var(--bt-duration-base) var(--bt-ease-spring);
  }
  body:not([data-bt-motion=quiet]) :is(.bt-settings-back > svg, .bt-ov-tile > svg:last-child, .bt-ov-links button > svg:last-child) {
    transition: translate var(--bt-duration-base) var(--bt-ease-out), color var(--bt-duration-fast);
  }
  body:not([data-bt-motion=quiet]) .bt-settings-back:hover > svg { translate: -2px 0; }
  body:not([data-bt-motion=quiet]) .bt-ov-page :is(.bt-ov-tile, .bt-settings-item):hover > svg:last-child { translate: 2px 0; }
  body:not([data-bt-motion=quiet]) :is(.bt-settings-title, .bt-settings-scroll > .bt-set-part) {
    animation: bt-settings-enter var(--bt-duration-enter) var(--bt-ease-out);
  }
  body:not([data-bt-motion=quiet]) :is(.bt-set-palette, .bt-settings-confirm) { animation: bt-settings-open var(--bt-duration-enter) var(--bt-ease-out); }
  body:not([data-bt-motion=quiet]) .bt-set-palette-scrim { animation: bt-fade var(--bt-duration-fast) var(--bt-ease-out); }
  body:not([data-bt-motion=quiet]) .bt-set-palette-layer[data-leaving] { transition: opacity var(--bt-duration-fast) ease-in; }
}
body[data-bt-motion=quiet] .bt-settings-confirm-layer .bt-scrim { animation: none; }
@media (prefers-reduced-motion: reduce) {
  .bt-superagent-settings .bt-settings-page > *, .bt-settings-confirm-layer .bt-scrim { animation: none !important; }
}
`
