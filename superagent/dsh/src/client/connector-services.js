import { createElement as h, useEffect, useRef, useState } from 'react'
import { ConnectorsPage } from './connectors-page.js'
import { XConnectorSettings } from './x-connector-settings.js'
import { t } from './i18n.js'
import { FieldRow, InlineNotice, SectionCard } from './product-settings-components.js'

function accessRows(registry, environmentId) {
  const rows = []
  for (const workspace of registry.workspaces) {
    const projects = registry.projects.filter(item => workspace.projectIds.includes(item.id))
    if (environmentId && !projects.some(item => item.environmentIds.includes(environmentId))) continue
    rows.push({ workspaceId: workspace.id, label: workspace.name })
    const sources = [...(workspace.sources ?? []), ...projects.flatMap(item => item.sources ?? [])]
    for (const source of new Map(sources.map(item => [item.id, item])).values()) {
      if (source.kind === 'knowledge' || source.unavailable) continue
      rows.push({ workspaceId: workspace.id, sourceId: source.id, label: workspace.name + ' · ' + source.name +
        (source.kind === 'im' ? ' · ' + source.id.slice(-8) : '') })
    }
  }
  return rows
}

function ServiceAccess({ item, actions, readOnly, call }) {
  const [workspaces, setWorkspaces] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (readOnly) return
    const controller = new AbortController()
    void call('workspace-list', {}, controller.signal).then(value => {
      if (!controller.signal.aborted) setWorkspaces(accessRows(value, item.environmentId))
    }).catch(() => { if (!controller.signal.aborted) setError(t('Could not load workspaces.')) })
    return () => controller.abort()
  }, [call, readOnly, version, item.environmentId])
  if (readOnly) return null
  const invoke = async task => {
    setBusy(true)
    setError(null)
    try { await task() } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }
  const grants = item.grants ?? []
  const save = next => invoke(() => actions.connectorGrant(item.id, next))
  return h(SectionCard, { title: t('Worker access') },
    item.id !== 'x' && item.id !== 'mail' ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
      onClick: () => invoke(() => actions.connectorRetry(item.id)) }, t('Refresh tools')) : null,
    error ? h(InlineNotice, { tone: 'danger', action: h('button', { className: 'bt-soft', type: 'button',
      onClick: () => { setError(null); setVersion(value => value + 1) } }, t('Retry')) }, error) : null,
    workspaces?.length === 0 ? h('p', { className: 'bt-channel-hint' }, t('Set up a local workspace first.')) : null,
    workspaces?.map(({ workspaceId, sourceId, label }) => {
      const selected = grants.find(grant => grant.workspaceId === workspaceId && grant.sourceId === sourceId && !grant.workItemId && !grant.environmentId)
      const parent = grants.find(grant => grant.workspaceId === workspaceId && !grant.sourceId && !grant.workItemId && !grant.environmentId)
      const value = selected ? (selected.ask ? 'ask-' : '') + selected.access : ''
      const change = next => {
        const retained = grants.filter(grant => {
          if (grant.workspaceId !== workspaceId || sourceId && grant.sourceId !== sourceId) return true
          if (!next || grant === selected || grant.workItemId) return false
          return true
        })
        if (next) retained.push({ workspaceId, ...(sourceId && { sourceId }), access: next.endsWith('write') ? 'write' : 'read', ask: next.startsWith('ask-') })
        void save(retained)
      }
      return h(FieldRow, { key: workspaceId + ':' + (sourceId ?? ''), label,
        control: h('select', { 'aria-label': label, className: 'bt-input', disabled: busy || Boolean(sourceId && !parent), value,
          onChange: event => change(event.target.value) },
        h('option', { value: '' }, t('Off')),
        h('option', { value: 'read' }, t('Read-only')),
        h('option', { value: 'write', disabled: item.readOnly || Boolean(sourceId && parent?.access !== 'write') }, t('Read and write')),
        h('option', { value: 'ask-read' }, t('Ask for each work item · Read')),
        h('option', { value: 'ask-write', disabled: item.readOnly || Boolean(sourceId && parent?.access !== 'write') }, t('Ask for each work item · Write'))) })
    }),
    grants.filter(grant => grant.workItemId).map(grant => h(FieldRow, { key: grant.workItemId, label: grant.workItemId,
      control: h('button', { type: 'button', className: 'bt-soft', disabled: busy,
        onClick: () => save(grants.filter(row => row !== grant)) }, t('Revoke')) })))
}

export function ServiceCatalog({ catalog, call, readOnly, reload, openMail, initialService, addCustom, onBack }) {
  const callback = useRef(reload)
  callback.current = reload
  const pending = catalog.some(item => item.loginId)
  useEffect(() => {
    if (readOnly || !pending) return
    const controller = new AbortController()
    let refreshing = false
    const timer = setInterval(async () => {
      if (refreshing) return
      refreshing = true
      try { await callback.current(controller.signal) } catch { /* Retry while the sign-in is pending. */ }
      finally { refreshing = false }
    }, 1400)
    return () => { controller.abort(); clearInterval(timer) }
  }, [pending, readOnly])
  const invoke = async (action, id, fields) => {
    if (readOnly) throw new Error(t('Open these settings on the Host to continue.'))
    const item = catalog.find(entry => entry.id === id)
    const result = await call('connector-service', { action, commandId: crypto.randomUUID(),
      ...(item && { id, expectedRevision: item.revision, ...(item.loginId && { loginId: item.loginId }) }), ...fields })
    if (action === 'scan') return result
    const registry = await reload()
    if (result.skipped?.length) throw new Error(t('Some servers could not be imported. Check the selection and try again.'))
    return { connectors: registry?.catalog ?? [] }
  }
  const actions = {
    connectorConnect: (id, settings) => invoke('connect', id, { settings }),
    connectorSet: (id, settings) => invoke('set', id, { settings }),
    connectorRetry: id => invoke('retry', id),
    connectorCancel: id => invoke('cancel', id),
    connectorDisconnect: id => invoke('disconnect', id),
    connectorSignInCode: (id, input) => invoke('code', id, { settings: { input } }),
    connectorClient: (id, clientId, clientSecret) => invoke('client', id, { settings: { clientId, ...(clientSecret && { clientSecret }) } }),
    connectorImportScan: () => invoke('scan'),
    connectorImport: items => invoke('import', undefined, { items }),
    connectorAdd: settings => invoke('add', undefined, { settings }),
    connectorEdit: (id, settings) => invoke('edit', id, { settings }),
    connectorGrant: (id, grants) => invoke('grant', id, { grants }),
    workspaces: signal => call('workspace-list', {}, signal),
  }
  const detail = (item, row) => h('div', { className: 'bt-ps-content' },
    item.id === 'x' ? h(XConnectorSettings, { call, readOnly, onChanged: reload })
      : item.id === 'mail' ? h('button', { type: 'button', className: 'bt-soft', onClick: openMail }, t('Manage mailboxes')) : row,
    item.state === 'ready' ? h(ServiceAccess, { item, actions, readOnly, call }) : null)
  return h(ConnectorsPage, { catalog, actions, readOnly, detail, initialService, addCustom, onBack })
}
