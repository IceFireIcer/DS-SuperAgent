import { createElement as h, Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CopyText } from './copy-text.js'
import { ChevronDownIcon } from './icons.js'
import { t } from './i18n.js'
import { InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { targetNotice } from './product-work-directory.js'

const permissionLabels = { read: 'Read access', write: 'Write access', search: 'Search access', command: 'Command access',
  browser: 'Browser', mcp: 'MCP', office: 'Office' }

export function permissionLabel(permission) {
  return t(permissionLabels[permission] ?? permission)
}

export function deviceScopeKey({ scopeKey, instanceId, binding, connection }) {
  return JSON.stringify([scopeKey, binding?.instanceId ?? instanceId, connection === undefined ? false : connection?.connected,
    connection?.address, connection?.instanceId, connection?.client?.id, connection?.capabilities])
}

export function canReadDevices(connection, instanceId) {
  if (connection === undefined || connection?.connected === false) return true
  return connection?.connected === true && typeof instanceId === 'string' && instanceId.length > 0 && connection.instanceId === instanceId
    && Array.isArray(connection.capabilities) && connection.capabilities.includes('read')
}

// Desktop IPC can still resolve after its consumer has left this Host.
export function useDeviceCall(call) {
  const active = useRef(null)
  useLayoutEffect(() => {
    const controller = new window.AbortController()
    active.current = controller
    return () => controller.abort()
  }, [call])
  return useCallback(async (endpoint, payload) => {
    const { signal } = active.current
    signal.throwIfAborted()
    const result = await call(endpoint, payload, signal)
    signal.throwIfAborted()
    return result
  }, [call])
}

export function groupEnvironments(environments) {
  const groups = new Map()
  const firstByDevice = new Map()
  for (const environment of environments) {
    const { kind, id, deviceId, deviceIncarnation } = environment
    const key = kind === 'local' ? 'local' : deviceId ? JSON.stringify([deviceId, deviceIncarnation]) : `unknown:${id}`
    if (!groups.has(key)) {
      const group = { key, deviceId, deviceIncarnation, environments: [] }
      groups.set(key, group)
      if (deviceId) {
        const first = firstByDevice.get(deviceId)
        if (first) {
          first.showIncarnation = Boolean(first.deviceIncarnation)
          group.showIncarnation = Boolean(deviceIncarnation)
        } else firstByDevice.set(deviceId, group)
      }
    }
    groups.get(key).environments.push(environment)
  }
  return [...groups.values()]
}

function workspaceEnvironments(targets, environments) {
  if (!targets) return environments
  const byId = new Map(environments.map(environment => [environment.id, environment]))
  return targets.map(target => {
    const facts = byId.get(target.id)
    if (!facts || target.status === 'unavailable' || target.status === 'changed') return target
    if (target.kind !== facts.kind || target.root !== facts.root || (target.kind === 'remote'
      && (!target.deviceId || target.deviceId !== facts.deviceId || !Number.isSafeInteger(target.pairedAt)
        || target.pairedAt !== facts.pairedAt || (facts.deviceIncarnation && target.deviceIncarnation !== facts.deviceIncarnation)))) {
      return { ...target, status: 'changed' }
    }
    const status = target.status === 'offline' && facts.online === true ? 'available' : target.status
    return { ...facts, ...target, status }
  })
}

function DeviceValue({ label, value }) {
  const [expanded, setExpanded] = useState(false)
  if (!value) return h('span', null, t('Unknown'))
  const long = value.length > 32
  const text = long && !expanded ? `${value.slice(0, 15)}…${value.slice(-14)}` : value
  return h('span', { className: 'bt-device-value', role: 'group', 'aria-label': label },
    long ? h('button', { type: 'button', className: 'bt-device-expand', title: value,
      'aria-expanded': expanded, onClick: () => setExpanded(!expanded) }, h('code', null, text), h(ChevronDownIcon))
      : h('code', null, text),
    h(CopyText, { key: value, text: value }))
}

function valueRow(label, value) {
  return h('div', { className: 'bt-device-fact' }, h('dt', null, label), h('dd', null, value))
}

function identityRow(label, value) {
  return valueRow(label, h(DeviceValue, { label, value }))
}

function capabilitySummary(environment) {
  const { capabilities, productCapabilities } = environment
  const features = [['Attachments', capabilities?.attachments?.supported], ['Skills', capabilities?.skills?.supported],
    ['Browser', productCapabilities?.browser], ['MCP', productCapabilities?.mcp], ['Office', productCapabilities?.office]]
  const labels = features.filter(([, supported]) => typeof supported === 'boolean')
    .map(([name, supported]) => `${t(name)} · ${supported ? t('Available') : t('Unavailable')}`)
  if (capabilities?.unavailable) labels.push(t('Capabilities unavailable'))
  return labels.join(' / ') || t('Not observable')
}

function deviceStatus(environments) {
  const online = environments.map(item => item.online ?? (item.status === 'offline' ? false : undefined))
  if (online.includes(true)) return t('Online')
  if (online.every(state => state === false)) return t('Offline')
  return t('Not observable')
}

function directoryStatus(environment) {
  const issue = targetNotice(environment.status, t)
  if (issue) return issue
  if (environment.online === false) return t('Offline')
  if (environment.permissions && (!environment.permissions.includes('read') || !environment.permissions.includes('write'))) {
    return t('Authorization required')
  }
  if (environment.status === 'available') return t('Available')
  return environment.root ? t('Configured') : t('Unknown')
}

export function DeviceGroups({ environments, renderAction }) {
  const groups = groupEnvironments(environments)
  return h('div', { className: 'bt-device-groups' },
    groups.map(group => {
      const first = group.environments[0]
      const local = first.kind === 'local'
      const label = local ? t('This Host') : first.label || t('Remote Environment')
      return h('section', { key: group.key, className: 'bt-device-group', 'data-device-id': group.deviceId,
        'aria-label': [label, group.deviceId, group.showIncarnation ? group.deviceIncarnation : null].filter(Boolean).join(' · ') },
        h('header', null, h('strong', null, label), h(StatusChip, null, local ? t('Local') : t('Remote')),
          h('span', { className: 'bt-ps-description' }, deviceStatus(group.environments))),
        local ? null : h('dl', null, identityRow(t('Device ID'), group.deviceId),
          group.showIncarnation ? identityRow(t('Device incarnation'), group.deviceIncarnation) : null),
        group.environments.map(environment => h('article', { key: environment.id, 'data-environment-id': environment.id,
          'aria-label': environment.id },
          h('div', { className: 'bt-device-heading' },
            environment.label && environment.label !== label && environment.label !== environment.root
              ? h('strong', null, environment.label) : null,
            h(StatusChip, { tone: environment.online === false || ['changed', 'unavailable', 'authorization-required', 'offline']
              .includes(environment.status) ? 'warn' : 'neutral' }, directoryStatus(environment))),
          h('dl', null, identityRow(t('Directory'), environment.root), identityRow(t('Environment ID'), environment.id),
            valueRow(t('Permissions'), environment.permissions?.map(permissionLabel).join(' · ')
              || (environment.permissions ? t('None') : t('Not observable'))),
            valueRow(t('Capabilities'), capabilitySummary(environment))),
          renderAction?.(environment))))
    }))
}

export function HostConnectionSummary({ instanceId, connection, runtime, openConnection, dialog = false }) {
  const remote = connection?.connected === true
  const state = runtime?.connection
  const client = { bridge: 'Client connection unavailable', offline: 'Offline', online: 'Online', unreachable: 'Online', catchup: 'Online' }[state]
  const host = { unreachable: 'Host unreachable', online: 'Online', catchup: 'Catching up' }[state]
  const available = canReadDevices(connection, instanceId)
  const access = remote && available && (connection.capabilities.includes('command') ? t('Read and command') : t('Read-only'))
  return h(SectionCard, { title: dialog ? null : t('Host connection') },
    h('div', { className: 'bt-device-host' }, h('style', null, styles),
      h('dl', null,
        valueRow(available ? (remote ? t('Remote Host') : t('Local Host')) : t('Product Host'), t(host ?? 'Not observable')),
        valueRow(t('Client'), [remote && available && connection.client?.label, access, t(client ?? 'Not observable')].filter(Boolean).join(' · ')),
        remote && available ? identityRow(t('Host address'), connection.address) : null,
        available && instanceId ? identityRow(t('Instance'), instanceId) : null,
        remote && available && connection.client?.id ? identityRow(t('Client ID'), connection.client.id) : null),
      openConnection && window.dsSuperagentApp?.productClient ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
        onClick: event => { event.currentTarget.focus({ preventScroll: true }); openConnection() } }, t('Connection details')) : null))
}

export function DeviceInventory({ call, instanceId, targets }) {
  const read = useDeviceCall(call)
  const [snapshot, setSnapshot] = useState(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let current = true
    setSnapshot(null)
    void read('execution-options', { instanceId }).then(value => {
      if (current) setSnapshot(value)
    }, () => { if (current) setSnapshot({ failed: true }) })
    return () => { current = false }
  }, [read, instanceId, revision])
  const environments = workspaceEnvironments(targets, snapshot?.environments ?? [])
  return h(SectionCard, { title: t('Devices and Environments') },
    snapshot?.failed ? h(InlineNotice, { tone: 'warn' }, t('Could not read device permissions and capabilities.')) : null,
    environments.length ? h(DeviceGroups, { environments }) : null,
    !snapshot ? h(InlineNotice, { tone: 'neutral' }, t('Loading…')) : null,
    snapshot && !snapshot.failed && !environments.length ? h('p', { className: 'bt-ps-description' }, t('No execution environments.')) : null,
    h('div', { className: 'bt-ps-actions' }, h('button', { className: 'bt-soft bt-soft-sm', type: 'button', disabled: !snapshot,
      onClick: () => setRevision(current => current + 1) }, snapshot?.failed ? t('Retry') : t('Refresh devices'))))
}

export function DeviceSettings(props) {
  const { binding, call, targets, connection, runtime, openConnection } = props
  const instanceId = binding?.instanceId ?? props.instanceId
  return h(Fragment, null,
    h(HostConnectionSummary, { instanceId, connection, runtime, openConnection }),
    instanceId && call && canReadDevices(connection, instanceId) ? h(DeviceInventory, {
      key: deviceScopeKey(props), call, instanceId, targets }) : null)
}

const styles = `
.bt-device-groups,.bt-device-group,.bt-device-host,.bt-device-group article{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:10px;overflow-wrap:anywhere;justify-items:stretch}
.bt-main-connect-body .bt-ps-section{width:100%;max-width:100%}
.bt-main-connect-dialog .bt-main-connect-body{min-width:0;flex-shrink:0}
.bt-main-connect-dialog .bt-settings-main{overflow:visible}
.bt-device-group+.bt-device-group{border-top:1px solid var(--bt-line-2);padding-top:16px}
.bt-device-group article{border-top:1px solid var(--bt-line);padding:10px 0;gap:6px}
.bt-device-group header,.bt-device-heading,.bt-device-value{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;min-width:0}
.bt-device-group .bt-ps-chip,.bt-device-host button,.bt-device-group button{width:fit-content;max-width:100%;justify-self:start;white-space:normal;overflow-wrap:anywhere}
:is(.bt-device-group,.bt-device-host) dl{display:grid;margin:0;gap:5px;min-width:0}
.bt-device-fact{display:grid;grid-template-columns:minmax(80px,24%) minmax(0,1fr);align-items:baseline;gap:10px;font-size:var(--bt-ps-small,12px);line-height:1.5}
.bt-device-fact dt{color:var(--bt-ink-2)}
.bt-device-fact dd{margin:0;min-width:0}
.bt-device-value code{font:inherit;font-family:var(--bt-mono,monospace);white-space:pre-wrap;min-width:0;overflow-wrap:anywhere;user-select:text}
.bt-device-value button.bt-soft{height:auto;min-height:24px;padding:2px 7px;font-size:inherit}
.bt-device-expand{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:100%;padding:0;text-align:start;background:transparent;color:inherit;font:inherit;border:0;cursor:pointer}
.bt-device-expand svg{flex:none}
.bt-device-expand[aria-expanded=true] svg{transform:rotate(180deg)}
.bt-device-expand:hover{text-decoration:underline}
`
