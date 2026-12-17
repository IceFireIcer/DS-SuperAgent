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
        editable && (!section.status || section.status === 'ready') ? h(SettingsGuidance, { id: activePart, overview }) : null,
        h(SettingsSectionOutlet, { id: activePart, section, readOnly, renderSlot,
          close: () => requestLeave(onClose), navigate: navigateTo }))))
  const anchors = parts.length > 1
    ? h('nav', { className: 'bt-settings-anchors', 'aria-label': t('On this page'),
      onKeyDown: event => moveFocus(event, 'ArrowLeft', 'ArrowRight') },
      parts.map(part => h('button', { key: part.id, type: 'button', className: 'bt-anchor',
        'aria-current': activePart === part.id ? 'location' : undefined, 'data-target': part.id, 'aria-controls': activePart === part.id ? partId : undefined,
        onClick: () => navigateTo(part.id) },
      t(part.label))))
    : null
  const groupButtons = groups.flatMap(nextGroup => [
    nextGroup.id === 'advanced' ? h('span', { key: 'fill', className: 'bt-settings-fill', 'aria-hidden': true }) : null,
    h('button', {
      key: nextGroup.id,
      ref: nextGroup.id === group.id ? selectedGroup : undefined,
      type: 'button',
      className: 'bt-settings-item',
      'data-group': nextGroup.id,
      title: t(nextGroup.label),
      'aria-current': nextGroup.id === group.id ? 'page' : undefined,
      onClick: () => navigateTo(settingsParts(nextGroup, available)[0].id, { fromRail: true }),
    }, h(pageIcons[nextGroup.icon] ?? GearIcon),
    h('span', { className: 'bt-settings-label' }, t(nextGroup.label)),
    nextGroup.id === 'models' && overview?.needsModel && available({ id: 'providers' }) && !isReadOnly('providers')
      ? h('span', { className: 'bt-settings-dot', 'data-tone': 'warn' }) : null),
  ])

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
        title: t(group.label),
        actions: readOnly ? h(StatusChip, null, t('Read-only')) : null,
        scrollRef: scroll,
        tabs: anchors,
      }, unavailable || !requested || groups.length === 1 && parts.length === 1 ? h(SettingsSectionState) : null, pageBody)),
      keptPalette && !(paletteLeaving && reducedMotion()) ? h('div', { className: 'bt-set-palette-layer',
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
            h('span', { className: 'bt-set-search-title' }, hit.label)))),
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
            onClick: saveAndLeave }, t(savingLeave ? 'Saving…' : 'Save and continue')) : null))) : null))
}

export function SettingsShell({ open = true, sections, readOnly = false, ...props }) {
  return open ? h(SettingsWorkspace, { ...props, sections: { about: ABOUT_SETTINGS_SECTION, ...sections }, readOnly }) : null
}

export const SETTINGS_SHELL_CSS = `
.bt-superagent-settings{--bt-set-nav-w:clamp(176px,22%,224px);position:relative;display:flex;min-width:0;min-height:0;height:100%;width:100%;box-sizing:border-box;overflow:hidden;font:var(--bt-font-body)/1.5 var(--bt-font);color:var(--bt-ink);background:var(--bt-main);container:bt-settings-workspace / inline-size}
.bt-superagent-settings .bt-settings-back{position:static;display:flex;gap:8px;align-items:center;justify-content:flex-start;width:auto;height:auto;min-height:36px;flex:none;margin:12px 10px 0;padding:6px 8px;border-radius:8px;background:transparent;color:var(--bt-ink);font:inherit;font-weight:500;overflow-wrap:anywhere;text-align:start}
.bt-superagent-settings .bt-settings-back:hover{background:var(--bt-hover)}
.bt-settings-back svg{flex:none;width:16px;height:16px}
.bt-settings-rail{width:var(--bt-set-nav-w);flex:none;display:flex;flex-direction:column;min-height:0;border-right:.5px solid var(--bt-line);background:color-mix(in srgb,var(--bt-sidebar) 88%,var(--bt-main));box-sizing:border-box}
.bt-set-search{flex:none;display:flex;align-items:center;gap:7px;margin:16px 10px 10px;padding:0 6px 0 10px;height:32px;border-radius:10px;border:.5px solid var(--bt-line);background:var(--bt-card);color:var(--bt-ink-3);font:inherit;font-size:12px;line-height:16px;text-align:left;cursor:pointer;transition:border-color .14s ease,box-shadow .14s ease,color .14s ease}
.bt-set-search:hover{color:var(--bt-ink-2);border-color:var(--bt-line-2)}
.bt-set-search:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-set-search-label{flex:1;min-width:0}
.bt-set-kbd{flex:none;font:500 var(--bt-font-caption)/16px var(--bt-font);padding:0 5px;border-radius:4px;background:var(--bt-hover);color:var(--bt-ink-2)}
.bt-set-search>svg{flex:none;width:14px;height:14px}
.bt-set-search-input{flex:1;min-width:0;border:0;outline:none;background:none;color:var(--bt-ink);font:inherit;font-size:13px;line-height:18px}
.bt-set-search-input::placeholder{color:var(--bt-ink-3)}
.bt-set-search-list{flex:1;min-height:0;overflow-y:auto;padding:4px 10px 16px;display:flex;flex-direction:column;gap:2px;scrollbar-width:thin}
.bt-set-search-hit{display:flex;align-items:center;gap:10px;min-height:40px;padding:7px 10px;border:0;border-radius:10px;background:none;color:var(--bt-ink-2);font:inherit;font-size:13px;line-height:18px;text-align:left;cursor:pointer;transition:background-color .12s ease,color .12s ease}
.bt-set-search-hit:hover,.bt-set-search-hit[data-active]{background:var(--bt-hover);color:var(--bt-ink)}
.bt-set-hit-icon{flex:none;width:22px;height:22px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;background:var(--bt-hover);color:var(--bt-ink-2)}
.bt-set-hit-icon svg{width:14px;height:14px}
.bt-set-search-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-set-search-empty{padding:16px 10px;font-size:12px;line-height:16px;color:var(--bt-ink-3);text-align:center}
.bt-set-palette-layer{position:absolute;inset:0;z-index:20;display:flex;justify-content:center;padding-top:84px;border-radius:inherit}
.bt-set-palette-scrim{position:absolute;inset:0;background:color-mix(in srgb,var(--bt-shadow-ink) 28%,transparent);border-radius:inherit;animation:bt-fade .16s ease-out}
.bt-set-palette{position:relative;align-self:flex-start;width:min(620px,calc(100% - 32px));max-height:min(520px,calc(100% - 120px));display:flex;flex-direction:column;border-radius:16px;border:.5px solid var(--bt-glass-rim);background:var(--bt-card);box-shadow:var(--bt-dialog-shadow);overflow:hidden;animation:bt-q-in 420ms cubic-bezier(.2,.8,.2,1),bt-veil-in .16s ease-out}
.bt-set-palette-head{flex:none;display:flex;align-items:center;gap:12px;height:52px;padding:0 16px;border-bottom:.5px solid var(--bt-line);color:var(--bt-ink-3)}
.bt-set-palette-head>svg{flex:none;width:18px;height:18px}
.bt-set-palette .bt-set-search-list{padding:6px 8px 10px}
.bt-superagent-settings .bt-settings-nav{position:relative;width:100%;flex:1;min-height:0;padding:0 10px 16px;border:0;background:none;overflow-y:auto;scrollbar-width:thin;display:flex;flex-direction:column;gap:2px;box-sizing:border-box}
.bt-superagent-settings .bt-settings-nav[hidden]{display:none}
.bt-settings-item{position:relative;z-index:1;display:flex;align-items:center;gap:10px;min-height:34px;padding:7px 10px;border:0;border-radius:10px;background:none;color:var(--bt-ink-2);font:inherit;font-size:13px;line-height:20px;font-weight:450;cursor:pointer;text-align:left;transition:background-color .14s ease,color .14s ease}
.bt-settings-item:hover{color:var(--bt-ink);background:var(--bt-hover)}
.bt-settings-item[aria-current=page]{background:var(--bt-nav-thumb-bg);box-shadow:var(--bt-nav-thumb-shadow);color:var(--bt-ink);font-weight:500}
.bt-settings-item[aria-current=page]>svg{color:var(--bt-accent)}
.bt-settings-item>svg{flex:none;width:15px;height:15px}
.bt-settings-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-settings-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--bt-ink-3)}
.bt-settings-dot[data-tone=warn]{background:var(--bt-warn)}
.bt-settings-fill{flex:1 0 12px}
.bt-settings-main-wrap{flex:1;min-width:0;min-height:0;display:flex}
.bt-superagent-settings .bt-settings-main{width:100%;height:100%;min-height:0;min-width:0}
.bt-superagent-settings .bt-ps-page>.bt-settings-head{padding:16px 24px 12px;flex:none}
.bt-superagent-settings .bt-settings-head h2{font-size:22px;line-height:30px;font-weight:600;letter-spacing:-.015em}
.bt-settings-anchors{position:relative;flex:none;display:flex;align-items:center;gap:2px;padding:0 16px;border-bottom:1px solid var(--bt-line);flex-wrap:wrap;overflow-y:auto;max-height:30%;scrollbar-width:thin}
.bt-anchor{position:relative;flex:none;display:inline-flex;align-items:center;gap:6px;max-width:100%;min-height:38px;padding:4px 8px;box-sizing:border-box;border:0;background:none;color:var(--bt-ink-2);font:inherit;font-size:13px;line-height:18px;cursor:pointer;overflow-wrap:anywhere;transition:color .14s ease}
.bt-anchor:hover,.bt-anchor[aria-current=location]{color:var(--bt-ink)}
.bt-anchor[aria-current=location]{font-weight:500}
.bt-anchor::after{content:'';position:absolute;left:6px;right:6px;bottom:-.5px;height:2px;border-radius:999px;background:var(--bt-ink);opacity:0;transform:scaleX(.4);transition:opacity .14s ease,transform .2s ease}
.bt-anchor[aria-current=location]::after{opacity:1;transform:scaleX(1)}
.bt-anchor:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-4px;border-radius:8px}
.bt-superagent-settings .bt-ps-page>.bt-settings-scroll{padding:20px 24px 28px;gap:16px;overflow-wrap:anywhere;overscroll-behavior:contain;min-width:0;scrollbar-gutter:stable}
.bt-set-part{display:flex;flex:none;flex-direction:column;gap:12px;min-width:0;width:100%;max-width:960px;margin-inline:auto;box-sizing:border-box}
.bt-settings-page>.bt-set-part{animation:bt-fade .16s ease-out}
.bt-ov-page{display:flex;flex-direction:column;gap:24px;min-width:0;width:100%;box-sizing:border-box}
.bt-ov-attention{display:flex;flex-direction:column;gap:8px}
.bt-ov-alert{display:flex;align-items:center;gap:14px;padding:10px 10px 10px 14px;border-radius:12px;border:.5px solid color-mix(in srgb,var(--bt-warn) 30%,transparent);background:color-mix(in srgb,var(--bt-warn) 8%,var(--bt-card))}
.bt-ov-alert-icon{flex:none;width:32px;height:32px;border-radius:8px;display:flex;align-items:center;justify-content:center;background:var(--bt-card);color:var(--bt-warn);box-shadow:inset 0 0 0 .5px color-mix(in srgb,var(--bt-warn) 30%,transparent)}
.bt-ov-alert-icon svg{width:16px;height:16px}
.bt-ov-alert-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.bt-ov-alert-title{font-size:13px;line-height:18px;font-weight:600}
.bt-ov-alert-meta{display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;line-height:16px;color:var(--bt-ink-2)}
.bt-ov-section{display:flex;flex-direction:column;gap:10px}
.bt-ov-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:0 4px}
.bt-ov-head>h3{margin:0;font-size:13px;line-height:18px;font-weight:600}
.bt-ov-link{display:inline-flex;gap:12px;border:0;background:none;padding:0;font:inherit;font-size:12px;line-height:16px;color:var(--bt-ink-2);cursor:pointer}
.bt-ov-link:hover{color:var(--bt-ink)}
.bt-ov-roles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.bt-ov-bot{min-width:0;display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 8px 12px;border-radius:12px;border:.5px solid var(--bt-glass-rim);background:var(--bt-card);box-shadow:var(--bt-card-shadow);color:var(--bt-ink);font:inherit;cursor:pointer;transition:border-color .14s ease,background-color .14s ease}
.bt-ov-bot:hover{border-color:var(--bt-line-2)}
.bt-ov-role-face{height:40px;display:flex;align-items:center;justify-content:center;color:var(--bt-ink)}
.bt-ov-role-face>svg{width:22px;height:22px}
.bt-ov-bot-name{max-width:100%;font-size:13px;line-height:18px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-ov-bot-model{max-width:100%;font-size:11px;line-height:16px;color:var(--bt-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-ov-new{justify-content:center;background:none;box-shadow:none;border-style:dashed;border-color:var(--bt-line-2);color:var(--bt-ink-2)}
.bt-ov-new svg{width:20px;height:20px;margin-top:8px}
.bt-ov-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.bt-ov-tile{min-width:0;display:flex;flex-direction:column;align-items:stretch;gap:6px;min-height:112px;padding:14px 16px;border-radius:12px;border:.5px solid var(--bt-glass-rim);background:var(--bt-card);box-shadow:var(--bt-card-shadow);color:var(--bt-ink);font:inherit;text-align:left;cursor:pointer;transition:border-color .14s ease}
.bt-ov-tile:hover{border-color:var(--bt-line-2)}
.bt-ov-tile-head{display:flex;align-items:center;gap:8px;font-size:12px;line-height:16px;font-weight:500;color:var(--bt-ink-2)}
.bt-ov-tile-head>svg{flex:none;width:15px;height:15px}
.bt-ov-tile-head>svg:last-child{width:14px;height:14px;color:var(--bt-ink-3)}
.bt-ov-tile-title{flex:1;min-width:0}
.bt-ov-tile-body{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;min-height:28px}
.bt-ov-value{min-width:0;font-size:22px;line-height:28px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-ov-unit{margin-left:6px;font-size:13px;font-weight:400;color:var(--bt-ink-2)}
.bt-ov-tile-foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:18px;font-size:12px;line-height:16px;color:var(--bt-ink-3)}
.bt-ov-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;font-size:11px;line-height:18px;padding:0 7px;border-radius:999px;background:var(--bt-tag-bg);color:var(--bt-tag-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-settings-confirm-layer{position:absolute;inset:0;display:grid;place-items:center;padding:16px;z-index:30}
.bt-settings-confirm{position:relative;box-sizing:border-box;width:min(100%,420px);padding:20px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-dialog);background:var(--bt-main);color:var(--bt-ink);box-shadow:var(--bt-dialog-shadow)}
.bt-settings-confirm h2{margin:0;font-size:var(--bt-font-title)}
.bt-settings-confirm p{color:var(--bt-ink-2);font-size:var(--bt-font-body)}
.bt-settings-confirm .bt-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px}
.bt-settings-confirm button:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
@container bt-settings-workspace (width < 650px){
  .bt-settings-rail{width:160px}
  .bt-superagent-settings .bt-ps-page>.bt-settings-scroll,.bt-superagent-settings .bt-ps-page>.bt-settings-head{padding-inline:12px}
  .bt-set-kbd{display:none}
  .bt-settings-anchors{padding-inline:4px}
}
@media (prefers-reduced-motion:reduce){.bt-settings-page>.bt-set-part,.bt-set-palette{animation:none!important}.bt-anchor::after{transition:none}}
`
