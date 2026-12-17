import { createElement as h, Fragment, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { FolderMenu, folderName } from './folder-menu.js'
import { CheckIcon, ChevronDownIcon, FolderIcon, GearIcon, InfoIcon } from './icons.js'
import { language, t } from './i18n.js'
import { locationKey, locationRequest, mainLocationOptions, pinLocation } from './main-location-options.js'
import { directoryMenuOptions, workDirectoryRoot, workspaceChanged } from './product-work-directory.js'

const permissionLabels = { read: 'Read access', write: 'Write access', search: 'Search access', command: 'Command access' }

function locationName(choice) {
  if (choice.target === 'auto') return choice.folderless ? t('No folder') : t('Auto')
  if (!choice.target) return t('No folder')
  const device = choice.target === 'local-only' ? t('Local') : choice.label || choice.deviceId || t('Remote only')
  const folder = choice.project || (choice.root && folderName(choice.root)) || choice.environmentId
  return [device, folder].filter(Boolean).join(' · ')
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
      const { pending, nextLocation, executionTarget } = input.getSnapshot()
      const request = pending?.request
      if (!request?.target || pending.needsInput) return
      if (submitted.get(input)?.commandId === request.commandId) return
      if (nextLocation && locationKey(nextLocation) === locationKey(request)) {
        submitted.set(input, { choice: nextLocation, commandId: request.commandId })
      } else if (!nextLocation && executionTarget && !pending.directoryOverride) {
        // A restored outbox command still owns its workspace and device if its next attempt is rejected.
        input.update({ nextLocation: locationRequest(request), executionTarget: null })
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
        const label = [locationName(choice), key === savedKey && t('Instance default')].filter(Boolean).join(' · ')
        return h('button', { type: 'button', key, role: 'menuitemradio', tabIndex: -1, 'aria-checked': active,
          title: choice.root, 'aria-disabled': readOnly || undefined,
          disabled: !readOnly && (!canChange || choice.blocked || loading || registry.loading),
          onClick: () => choose(key === savedKey ? null : choice) },
        h('span', { className: 'bt-folder-copy' }, h('span', null, label),
          h('span', { className: 'bt-location-detail' }, locationDetails(choice))),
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
  const name = locationName(current)
  const scope = compose.nextLocation ? t('Next message only') : undefined
  const canChange = canCommand && !locationLocked(state, input)
  const error = compose.directoryError || state.directoryError
  const label = `${t('Execution location')}: ${name}`
  const renderTrigger = props => {
    const summary = h('span', { className: 'bt-model-name' }, name)
    const button = { ...props, className: 'bt-model-trigger bt-location', 'aria-label': label, 'aria-description': scope,
      title: current.root || label }
    return h(Fragment, null,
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
  return { directoryControl, request, environmentId, uploadEnvironmentId, ready: Boolean(input && (pending || current && !current.blocked)) }
}

export const MAIN_LOCATION_CSS = `
.bt-main-location{min-width:0;max-width:100%;display:flex;align-items:center;flex-wrap:wrap;gap:4px}
.bt-main-location .bt-location,.bt-location-static{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;color:var(--bt-ink-2);background:transparent}
.bt-location-static{max-width:calc(100% - 40px)}
.bt-main-location svg{flex:none;width:16px;height:16px}
.bt-main-location .bt-location:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-location-scope{font-size:var(--bt-font-small);color:var(--bt-accent);overflow-wrap:anywhere}
.bt-main-location :is(.bt-main-error,.bt-main-directory-note){margin:0;overflow-wrap:anywhere}
.bt-location-choices,.bt-location-choices .bt-folder-copy,.bt-location-choices .bt-model-group{min-width:0;overflow-wrap:anywhere;white-space:normal}
.bt-menu .bt-location-choices button{height:auto;min-height:34px;overflow-wrap:anywhere;white-space:normal}
.bt-location-choices .bt-location-detail{font-size:var(--bt-font-small);line-height:1.45;color:var(--bt-ink-2);user-select:text}
.bt-location-choices button[aria-checked=true]{background:var(--bt-active)}
.bt-location-choices button:disabled{color:var(--bt-ink-3);cursor:default}
.bt-location-choices button[aria-disabled=true]{cursor:default}
.bt-location-choices button:disabled:hover{background:none}
`
