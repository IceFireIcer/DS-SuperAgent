import { createElement as h, Fragment, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { FolderMenu, folderName } from './folder-menu.js'
import { CheckIcon, ChevronDownIcon, FolderIcon, GearIcon, InfoIcon } from './icons.js'
import { language, t } from './i18n.js'
import { locationKey, locationRequest, mainLocationOptions, pinLocation } from './main-location-options.js'
import { directoryMenuOptions, workDirectoryRoot, workspaceChanged } from './product-work-directory.js'

const permissionLabels = { read: 'Read access', write: 'Write access', search: 'Search access', command: 'Command access' }

function locationName(choice, choices = []) {
  if (choice.target === 'auto') return choice.folderless ? t('No folder') : t('Auto')
  if (!choice.target) return t('No folder')
  const device = choice.target === 'local-only' ? t('Local') : choice.label || choice.deviceId || t('Remote only')
  const folder = choice.project || (choice.root && folderName(choice.root)) || choice.environmentId
  const name = [device, folder].filter(Boolean).join(' · ')
  const ambiguous = choice.environmentId && choices.some(other => other.environmentId && other.environmentId !== choice.environmentId
    && locationName(other) === name)
  return ambiguous ? `${name} · ${choice.environmentId}` : name
}

function locationDetails(choice) {
  const project = [choice.workspace, choice.project, choice.defaultProject && t('Default project')].filter(Boolean).join(' / ')
  const permissions = choice.permissions?.map(permission => t(permissionLabels[permission] ?? permission)).join(', ')
  return [project, choice.root, choice.environmentId && `${t('Permissions')}: ${permissions || t('Unknown')}`, choice.notice]
    .filter(Boolean).join(' · ')
}

function locationLocked(state, input) {
  const compose = input?.getSnapshot()
  return !compose || compose.sending !== false || state.directoryBusy || compose.directoryBusy || compose.uploading || Boolean(input.pendingRequest())
}

function locationSelection(compose) {
  const pending = compose.pending
  return compose.nextLocation ?? (pending?.request.target && !pending.needsInput ? pending.request : null)
}

// Main can accept a command after this conversation has left the screen. Keep its identity with the choice.
const submitted = new WeakMap()

function useLocationReceipt(input) {
  useLayoutEffect(() => {
    if (!input) return
    const observe = () => {
      const { pending, nextLocation } = input.getSnapshot()
      const request = pending?.request
      if (!request?.target || pending.needsInput) return
      if (submitted.get(input)?.commandId === request.commandId) return
      if (nextLocation && locationKey(nextLocation) === locationKey(request)) {
        submitted.set(input, { choice: nextLocation, commandId: request.commandId })
      }
    }
    const unsubscribe = input.subscribe(observe)
    observe()
    return unsubscribe
  }, [input])
}

export function acceptMainLocation(input) {
  const { nextLocation, lastAccepted } = input.getSnapshot()
  if (!lastAccepted?.commandId) return
  const sent = submitted.get(input)
  if (sent?.commandId !== lastAccepted.commandId) return
  submitted.delete(input)
  if (sent.choice === nextLocation) input.update({ nextLocation: null, directoryError: null })
}

function useLocationCatalog(input, instanceId, call, connected, selected) {
  const [result, setResult] = useState(null)
  const [refresh, setRefresh] = useState(null)
  const reload = () => setRefresh({ key: input?.key })
  const enabled = Boolean(input && instanceId && (refresh?.key === input.key || selected))
  const source = useMemo(() => enabled ? { input, instanceId, connected } : null, [enabled, input, instanceId, connected, call, refresh])
  useEffect(() => {
    if (connected || !input) return
    const changed = event => { if (event.detail === instanceId) reload() }
    window.addEventListener(workspaceChanged, changed)
    return () => window.removeEventListener(workspaceChanged, changed)
  }, [connected, instanceId, input])
  useEffect(() => {
    if (!source) return
    let active = true
    void call(connected ? 'execution-options' : 'workspace-list', { instanceId }).then(data => {
      if (active) setResult({ source, data })
    }).catch(error => { if (active) setResult({ source, error }) })
    return () => { active = false }
  }, [source, instanceId, connected, call])
  const current = source && result?.source.input === input && result.source.instanceId === instanceId && result.source.connected === connected ? result : null
  const error = current?.error && (connected ? t(current.error.message) : t('Could not load workspace targets. Reopen to retry.'))
  return { data: current?.data, error, reload, loading: enabled && current?.source !== source }
}

function setLocation(input, choice) {
  input.update({ nextLocation: choice ? pinLocation(choice) : null, directoryOverride: null, executionTarget: null,
    localEnvironmentOverride: null, remoteEnvironmentOverride: null, workspaceTarget: null, directoryError: null })
}

function directoryProps({ state, input, call, loadDirectories }) {
  const { binding, directoryOptions } = state
  const { instanceId } = binding
  const pickNative = () => call('directory-pick', { instanceId })
  const choose = async pick => {
    if (locationLocked(state, input) || state.connection?.connected) return
    input.update({ directoryBusy: true, directoryError: null })
    try {
      const path = await pick()
      if (path == null || !input.getSnapshot().directoryBusy) return
      const useLocal = !['remote-only', 'auto'].includes(directoryOptions.execution.policy?.defaultTarget)
      if (!path || useLocal && path === workDirectoryRoot(directoryOptions.default)) {
        setLocation(input, null)
        return
      }
      const registered = await call('directory-register', { instanceId, commandId: crypto.randomUUID(), path })
      if (!input.getSnapshot().directoryBusy) return
      const options = await loadDirectories(binding)
      if (!input.getSnapshot().directoryBusy) return
      const requested = { target: 'local-only', environmentId: registered.id, root: registered.root }
      const { current } = mainLocationOptions(options, null, false, requested)
      if (current.blocked) throw new Error(current.notice)
      setLocation(input, current)
    } catch (error) { input.update({ directoryError: t(error.message) }) }
    finally { input.update({ directoryBusy: false }) }
  }
  return { actions: {
    folders: async () => directoryMenuOptions(await loadDirectories(binding)),
    folderList: path => call('directory-list', { instanceId, ...(path ? { path } : {}) }),
    folderPick: pickNative,
  }, onNativePick: () => choose(pickNative), onPick: path => choose(() => path) }
}

function dismissed(state) {
  return state.settingsOpen || state.connectOpen || state.signInOpen
}

export function MainLocationDirectory({ state, input, compose, call, loadDirectories, wide = true }) {
  const options = state.directoryOptions
  const selection = locationSelection(compose)
  const visible = Boolean(state.binding && input && options?.execution && !state.connection?.connected)
  const model = useMemo(() => visible ? mainLocationOptions(options, null, false, selection) : null, [visible, options, selection, language()])
  if (!model) return null
  const { current, saved } = model
  if (current.target !== 'local-only' || current.workspaceId || saved.target !== 'local-only' || current.blocked) return null
  const error = compose.directoryError || state.directoryError
  return h('div', { className: 'bt-sidebar-directory' },
    h(FolderMenu, { ...directoryProps({ state, input, call, loadDirectories }), key: input.key,
      oneTime: true, value: compose.nextLocation ? current.root : undefined,
      defaultPath: compose.nextLocation ? workDirectoryRoot(options.default) : current.root,
      label: t('Work directory'), fallbackLabel: t('Instance default'), compact: !wide,
      dismiss: dismissed(state), disabled: locationLocked(state, input) }),
    error ? h('p', { className: 'bt-main-error', role: 'alert' }, error) : null)
}

function locationRows({ model, selection, registry, canChange, readOnly, onManage, onChoose, close, trigger, loading }) {
  const { current, choices, saved } = model
  const currentKey = locationKey(current)
  const savedKey = locationKey(saved)
  const groups = new Map()
  for (const choice of choices) {
    const device = choice.environmentId ? choice.target === 'local-only' ? t('This Host') : choice.deviceId || t('Remote')
      : choice.workspaceId ? t('Workspaces') : t('Execution policy')
    const group = choice.environmentId ? `${choice.target}:${device}` : device
    if (!groups.has(group)) groups.set(group, { device, rows: [] })
    groups.get(group).rows.push(choice)
  }
  const choose = choice => {
    if (!canChange || choice?.blocked) return
    close()
    onChoose(choice)
  }
  const manage = (page, label) => h('button', { type: 'button', role: 'menuitem', tabIndex: -1, onClick: () => {
    close()
    onManage(page, trigger)
  } }, h(GearIcon), label)
  return h('div', { className: 'bt-location-choices' },
    h('div', { className: 'bt-model-group' }, t('Next message only')),
    selection && !choices.some(choice => locationKey(choice) === savedKey && !choice.blocked) ? h('button', {
      type: 'button', role: 'menuitem', tabIndex: -1, disabled: !canChange,
      onClick: () => choose(null) }, t('Instance default'), ' · ', locationName(saved)) : null,
    [...groups].map(([group, { device, rows }]) => h('div', { key: group, role: 'group', 'aria-label': device },
      h('div', { className: 'bt-model-group' }, device),
      rows.map(choice => {
        const key = locationKey(choice)
        const active = key === currentKey && !current.blocked
        const label = [locationName(choice, choices), key === savedKey && t('Instance default')].filter(Boolean).join(' · ')
        const detail = locationDetails(choice)
        return h('button', { type: 'button', key, role: 'menuitemradio', tabIndex: -1, 'aria-checked': active,
          title: choice.root, 'aria-disabled': readOnly || undefined,
          disabled: !readOnly && (!canChange || choice.blocked || loading || registry.loading),
          onClick: () => choose(key === savedKey ? null : choice) },
        h('span', { className: 'bt-folder-copy' }, h('span', { className: 'bt-location-name' }, label),
          detail ? h('span', { className: 'bt-location-detail' }, detail) : null),
        active ? h(CheckIcon) : null)
      }))),
    registry.loading && !loading ? h('div', { className: 'bt-model-none', role: 'status' }, t('Loading…')) : null,
    registry.error ? h('div', { role: 'alert', className: 'bt-folder-error' }, registry.error) : null,
    onManage ? h(Fragment, null, h('div', { className: 'bt-menu-sep', role: 'separator' }),
      manage('workspaces', t('Workspaces and devices')), manage('execution', t('Execution policy'))) : null)
}

function LocationControl({ state, input, compose, call, loadDirectories, onManage, canCommand, registry, model, selection }) {
  const connected = state.connection?.connected
  const { current } = model
  const unique = model.unique && !compose.nextLocation
  const name = locationName(current, model.choices)
  const scope = compose.nextLocation ? t('Next message only') : undefined
  const canChange = canCommand && !locationLocked(state, input)
  const error = compose.directoryError || state.directoryError
  const label = `${t('Execution location')}: ${name}`
  const renderTrigger = props => {
    const summary = h('span', { className: 'bt-model-name' }, name)
    const button = { ...props, className: 'bt-model-trigger bt-location', 'aria-label': label, 'aria-description': scope,
      'data-execution-target': current.target, 'data-environment-id': current.environmentId,
      'data-info': unique || undefined,
      title: current.root || label }
    return h('div', { className: 'bt-location-picker' },
      unique ? h('span', { className: 'bt-location-static', title: current.root }, h(FolderIcon), summary) : null,
      h('button', button, unique ? h(InfoIcon) : h(Fragment, null, h(FolderIcon), summary,
        scope ? h('span', { className: 'bt-location-scope' }, scope) : null, h(ChevronDownIcon, { className: 'bt-model-caret' }))))
  }
  const onChoose = choice => {
    if (canCommand && !locationLocked(state, input)) setLocation(input, choice)
  }
  return h('div', { className: 'bt-main-context bt-main-location' },
    h(FolderMenu, { ...(connected || !canChange ? {} : directoryProps({ state, input, call, loadDirectories })),
      value: current.target === 'local-only' ? current.root : undefined, label: t('Execution location'),
      minWidth: 420, dismiss: dismissed(state), onOpen: registry.reload, renderTrigger, choicesLoading: registry.loading,
      renderChoices: props => locationRows({ ...props, model, selection, registry, canChange, readOnly: !canCommand,
        onChoose, onManage: connected ? null : onManage }) }),
    current.notice ? h('span', { role: 'status', className: 'bt-main-directory-note bt-main-directory-warning' }, current.notice) : null,
    error ? h('span', { role: 'alert', className: 'bt-main-error' }, error) : null)
}

export function useMainLocation({ state, input, compose, canCommand, call, loadDirectories, onManage }) {
  const connected = Boolean(state.connection?.connected)
  const pending = input?.pendingRequest()?.request
  const selection = locationSelection(compose)
  useLocationReceipt(input)
  const needsRegistry = Boolean(selection?.workspaceId || selection?.deviceIncarnation)
  const registry = useLocationCatalog(input, state.binding?.instanceId, call, connected, needsRegistry)
  const options = state.directoryOptions
  const model = useMemo(() => {
    const catalog = connected && registry.data ? { execution: registry.data } : options
    if (!catalog?.execution) return null
    const result = mainLocationOptions(catalog, registry.data, connected, selection)
    if ((needsRegistry || connected) && (registry.loading || registry.error)) {
      result.current = { ...result.current, blocked: true, notice: registry.loading ? t('Loading…') : registry.error }
      if (connected && registry.error) result.choices = []
    }
    return result
  }, [options, registry.data, registry.loading, registry.error, needsRegistry, connected, selection, language()])
  const current = model?.current
  const environmentId = current?.blocked ? undefined : current?.environmentId
  const uploadEnvironmentId = !connected && canCommand && !pending && current?.attachments && current.status !== 'offline' ? environmentId : undefined
  const request = () => {
    if (!input || !canCommand || !current) throw new Error(t('Main is unavailable.'))
    if (locationLocked(state, input) || input.getSnapshot().nextLocation !== compose.nextLocation) {
      throw new Error(t('Wait for the current action before sending.'))
    }
    if (current.blocked) throw new Error(current.notice)
    return locationRequest(current)
  }
  const directoryControl = model && state.binding ? h(LocationControl, { key: input?.key, state, input, compose, call,
    loadDirectories, onManage, canCommand, registry, model, selection }) : state.directoryError
      ? h('span', { className: 'bt-main-error', role: 'alert' }, state.directoryError) : null
  return { current, directoryControl, request, environmentId, uploadEnvironmentId, ready: Boolean(input && (pending || current && !current.blocked)) }
}

export const MAIN_LOCATION_CSS = `
.bt-main-location{container:bt-location/inline-size;min-width:0;max-width:100%;display:flex;align-items:center;flex-wrap:wrap;gap:4px}
.bt-location-picker,.bt-main-location .bt-location,.bt-location-static{display:inline-flex;align-items:center;gap:8px;min-width:0;max-width:100%;box-sizing:border-box;color:var(--bt-ink-2);background:transparent}
.bt-location-picker{gap:4px;max-width:min(100%,420px)}
.bt-location-static{padding-inline-start:4px}
.bt-main-location .bt-model-name{min-width:0;font-size:13px;line-height:20px;font-weight:500}
.bt-main-location svg{flex:none;width:16px;height:16px}
.bt-main-location .bt-location{height:auto;min-height:36px;padding:4px 8px;border-radius:var(--bt-radius-input)}
.bt-location-picker .bt-location[data-info]{flex:none;justify-content:center;width:32px;min-width:32px;color:var(--bt-ink-3)}
.bt-location-picker .bt-location:hover{background:var(--bt-surface-hover);color:var(--bt-ink)}
.bt-location-picker .bt-location[aria-expanded=true]{background:var(--bt-accent-soft);color:var(--bt-accent-text)}
.bt-main-location .bt-location:focus-visible{outline:2px solid var(--bt-focus);outline-offset:1px}
.bt-location-scope{font-size:12px;line-height:16px;font-weight:500;color:var(--bt-accent-text);white-space:nowrap}
.bt-main-location :is(.bt-main-error,.bt-main-directory-note){flex-basis:100%;margin:0;padding-inline:4px;overflow-wrap:anywhere}
@container bt-location (max-width:304px){
  .bt-location-picker .bt-location:has(.bt-location-scope){display:grid;grid-template-columns:16px minmax(0,1fr) 16px;gap:0 8px}
  .bt-location-picker .bt-location:has(.bt-location-scope)>svg{grid-row:1 / 3}
  .bt-location-scope{grid-column:2;grid-row:2;white-space:normal;overflow-wrap:anywhere}
}
.bt-location-choices,.bt-location-choices .bt-folder-copy,.bt-location-choices .bt-model-group{min-width:0;overflow-wrap:anywhere;white-space:normal}
.bt-location-choices .bt-model-group{padding:8px 12px 4px;font-size:12px;line-height:16px;color:var(--bt-ink-2)}
.bt-location-choices>.bt-model-group{padding-block:8px;border-block-end:1px solid var(--bt-line);color:var(--bt-ink);font-weight:600}
.bt-menu .bt-location-choices button{height:auto;min-height:36px;gap:8px;padding:8px 12px;overflow-wrap:anywhere;white-space:normal;border-radius:var(--bt-radius-input)}
.bt-menu .bt-location-choices button:enabled:hover{background:var(--bt-surface-hover)}
.bt-location-choices .bt-folder-copy{gap:4px}
.bt-location-name{font-weight:500;line-height:20px}
.bt-location-detail{font-size:12px;line-height:18px;color:var(--bt-ink-2);user-select:text}
.bt-menu .bt-location-choices button[aria-checked=true]{background:var(--bt-accent-soft)}
.bt-location-choices [aria-checked=true] :is(.bt-location-name,svg){color:var(--bt-accent-text)}
.bt-menu .bt-location-choices button:disabled{background:none;color:var(--bt-ink-3);cursor:default}
.bt-location-choices button[aria-disabled=true]{cursor:default}
.bt-menu .bt-location-choices button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-main-location .bt-model-caret{transition:transform var(--bt-duration-base) var(--bt-ease-out)}
.bt-location-picker .bt-location{transition:background-color var(--bt-duration-fast) var(--bt-ease-out),color var(--bt-duration-fast) var(--bt-ease-out)}
`
