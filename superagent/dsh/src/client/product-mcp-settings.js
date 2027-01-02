import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { hostText, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { useSettingsEdit } from './settings-edits.js'
import { roleName } from './roles.js'
import { McpActivity } from './mcp-activity.js'

export function McpResourceField({ instanceId, call, resourceId, disabled, onChange, onResolved, autoFocus }) {
  const [resources, setResources] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setError('')
    void (async () => {
      const items = []
      let after
      for (let page = 0; page < 10; page++) {
        const result = await call('resource-list', { instanceId, limit: 100, ...(after ? { after } : {}) })
        if (!live) return
        items.push(...result.items.filter(item => item.status === 'active'))
        if (!result.cursor) return setResources(items)
        after = result.cursor
      }
      throw new Error(t('The credential resource list exceeds its bounded limit.'))
    })().catch(failure => { if (live) setError(failure.message) })
    return () => { live = false }
  }, [call, instanceId, attempt])
  const resource = resources?.find(item => item.id === resourceId)
  useLayoutEffect(() => {
    onResolved?.(resource?.id)
    return () => onResolved?.(undefined)
  }, [onResolved, resource?.id])
  if (error) return h(InlineNotice, { tone: 'danger', action: h('button', { type: 'button', className: 'bt-soft',
    onClick: () => setAttempt(value => value + 1) }, t('Retry')) }, hostText(error))
  if (!resources) return h('p', { role: 'status' }, t('Loading…'))
  const grants = resource?.grants?.filter(grant => grant.scope.role === 'worker' && grant.purposes.includes('tool'))
  const scope = grants?.map(({ scope }) => [roleName(scope.role), scope.workItemId && `${t('Work item')} ${scope.workItemId}`,
    scope.environmentId && `${t('Execution environment')} ${scope.environmentId}`,
    scope.sourceInstanceId && `${t('Source')} ${scope.sourceInstanceId}`].filter(Boolean).join(' · '))
  return h(Fragment, null,
    h(FieldRow, { label: t('MCP credential resource'), control: h(MenuSelect, {
      value: resource?.id ?? '', autoFocus, disabled, onChange,
      options: [{ value: '', label: t(resources.length ? 'Choose a resource' : 'No credential resources yet.') },
        ...resources.map(item => ({ value: item.id, label: item.label }))],
    }) }),
    scope ? h(FieldRow, { label: t('Credential grant'), control: scope.join(' / ') || t('No matching credential grant') }) : null)
}

export function ProductMcpSettings(props) {
  return props.readOnly ? null : h(HostMcpTool, { ...props, key: props.binding.instanceId })
}

function HostMcpTool({ binding, call, onConfigured, onEditing, onBusy, onOpenWork }) {
  const instanceId = binding.instanceId
  const [status, setStatus] = useState(null)
  const [resourceId, setResourceId] = useState(null)
  const [resolvedId, setResolvedId] = useState()
  const [pending, setPending] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const inFlight = useRef(null)
  const edit = useRef(null)
  const restore = useRef(false)
  const storageKey = `product-mcp-command:${instanceId}`
  const editing = resourceId !== null
  const dirty = editing && (resourceId !== status?.resourceId || status?.error === 'CONFIG_CHANGED')

  useLayoutEffect(() => {
    if (restore.current && !editing && !busy) {
      restore.current = false
      edit.current?.focus()
    }
  }, [editing, busy])

  const close = () => {
    restore.current = true
    setResourceId(null)
    onEditing?.(false)
    setError(null)
  }

  useEffect(() => {
    let live = true
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(storageKey))
      if (saved && ['mcp-save', 'mcp-approve', 'mcp-connect', 'mcp-disconnect', 'mcp-retry'].includes(saved.endpoint)
        && typeof saved.commandId === 'string' && Number.isSafeInteger(saved.expectedRevision)
        && saved.expectedRevision >= 0 && (saved.endpoint !== 'mcp-save' || typeof saved.resourceId === 'string')
        && (saved.endpoint !== 'mcp-approve' || typeof saved.approved === 'boolean')) {
        const attempt = { endpoint: saved.endpoint, commandId: saved.commandId, expectedRevision: saved.expectedRevision,
          ...(saved.endpoint === 'mcp-save' ? { resourceId: saved.resourceId } : {}),
          ...(saved.endpoint === 'mcp-approve' ? { approved: saved.approved } : {}) }
        inFlight.current = attempt
        setPending(attempt)
      } else if (saved) {
        window.sessionStorage.removeItem(storageKey)
      }
    } catch { /* An unavailable session store does not affect the Host receipt. */ }
    setError(null)
    void call('mcp-status', { instanceId }).then(next => {
      if (!live) return
      setStatus(next)
      onConfigured?.(next.configured)
    }, failure => {
      if (!live) return
      setError(failure.message)
      onConfigured?.(undefined)
    })
    return () => { live = false }
  }, [call, instanceId, attempt, onConfigured])

  const remember = attempt => {
    inFlight.current = attempt
    setPending(attempt)
    try {
      if (attempt) window.sessionStorage.setItem(storageKey, JSON.stringify(attempt))
      else window.sessionStorage.removeItem(storageKey)
    } catch { /* Keep the command identity until the view closes. */ }
  }

  const execute = async (endpoint, extra = {}, retry = false) => {
    if (busy || !status?.configured || inFlight.current && !retry) return false
    const attempt = retry ? inFlight.current : { endpoint, commandId: crypto.randomUUID(), expectedRevision: status.revision,
      ...extra }
    if (!attempt) return false
    remember(attempt)
    onBusy?.(true)
    setBusy(true); setError(null); setNotice(null)
    try {
      const saved = await call(attempt.endpoint, { instanceId, commandId: attempt.commandId,
        expectedRevision: attempt.expectedRevision, ...(attempt.resourceId ? { resourceId: attempt.resourceId } : {}),
        ...(typeof attempt.approved === 'boolean' ? { approved: attempt.approved } : {}) })
      remember(null)
      setStatus(saved)
      if (attempt.endpoint === 'mcp-save') close()
      setNotice(t('MCP setting saved.'))
      return true
    } catch (failure) {
      if (['GRANT_DENIED', 'MCP_NOT_APPROVED', 'RESOURCE_UNAVAILABLE', 'CONFIG_CHANGED',
        'MCP_REVISION_CONFLICT', 'INVALID_CONFIG', 'IDENTITY_CONFLICT', 'SOURCE_NOT_AUTHORIZED'].includes(failure.code)) remember(null)
      if (failure.code === 'SOURCE_NOT_AUTHORIZED') {
        close()
        setStatus(null)
        onConfigured?.(undefined)
        setError(failure.message)
        return false
      }
      setError(failure.message)
      try {
        const latest = await call('mcp-status', { instanceId })
        setStatus(latest)
        onConfigured?.(latest.configured)
        if (!latest.configured) close()
      } catch { /* Keep the draft and command error. */ }
      return false
    } finally { setBusy(false); onBusy?.(false) }
  }

  const canSave = dirty && Boolean(resourceId) && resourceId === resolvedId
  const save = () => canSave && execute('mcp-save', { resourceId })
  useSettingsEdit({ dirty, saving: () => busy, save, discard: close })
  if (!status) return error ? h(InlineNotice, { tone: 'danger', action: h('button', { type: 'button', className: 'bt-soft',
    onClick: () => setAttempt(value => value + 1) }, t('Retry')) }, hostText(error)) : h('p', { role: 'status' }, t('Loading…'))
  if (!status.configured) return null
  const name = `${status.serverName} / ${status.toolName}`
  const locked = busy || Boolean(pending)
  const canConnect = status.approved && status.state !== 'error'
  return h(SectionCard, { title: editing ? t('Edit {name}', { name }) : undefined },
    error ? h(InlineNotice, { tone: 'danger' }, hostText(error)) : null,
    notice ? h(InlineNotice, { tone: 'success' }, notice) : null,
    pending && !busy ? h(InlineNotice, { tone: 'warn', action: h('button', { className: 'bt-soft', type: 'button',
      onClick: () => void execute(pending.endpoint, {}, true) }, t('Retry pending change')) },
    t('MCP change pending confirmation. Retry the same command.')) : null,
    h(FieldRow, { label: editing ? t('Current credential resource') : name,
      hint: editing ? status.resourceId : `${t('MCP tool')} · ${roleName('worker')} · ${t('Host only; remote execution unsupported.')}`,
      control: h(Fragment, null,
        h(StatusChip, { tone: status.approved ? 'success' : 'neutral' }, t(status.approved ? 'Approved' : 'Needs approval')),
        h('span', { role: 'status' }, `${t('MCP state')}: ${t(status.state)} · v${status.revision}`),
        editing ? null : h('button', { ref: edit, 'data-host-mcp-edit': '', className: 'bt-soft', type: 'button', disabled: locked,
          'aria-label': t('Edit {name}', { name }), onClick: () => {
            setResourceId(status.resourceId); setNotice(null); setError(null); onEditing?.(true)
          } }, t('Edit'))) }),
    editing ? h(Fragment, null,
      h('p', { className: 'bt-ps-description' }, t('Grant Worker/tool for the intended work item or Environment in Credential resources. The MCP endpoint is checked when work calls it.')),
      h(McpResourceField, { instanceId, call, resourceId, disabled: locked, onChange: setResourceId, onResolved: setResolvedId, autoFocus: true }),
      h('div', { className: 'bt-settings-save' },
        dirty ? h('span', { role: 'status' }, t('Unsaved changes')) : null,
        h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: close }, t('Cancel')),
        h('button', { type: 'button', className: 'bt-soft bt-send', disabled: locked || !canSave,
          onClick: () => void save() }, t('Save MCP resource'))))
      : h('div', { className: 'bt-ps-actions' },
        h('button', { type: 'button', className: 'bt-soft', disabled: locked || status.state === 'error' && !status.approved,
          onClick: () => void execute('mcp-approve', { approved: !status.approved }) },
        t(status.approved ? 'Revoke tool approval' : 'Approve tool')),
        h('button', { type: 'button', className: 'bt-soft', disabled: locked || !status.connected && !canConnect,
          onClick: () => void execute(status.connected ? 'mcp-disconnect' : 'mcp-connect') }, t(status.connected ? 'Disconnect' : 'Connect')),
        h('button', { type: 'button', className: 'bt-soft', disabled: locked || !canConnect,
          onClick: () => void execute('mcp-retry') }, t('Try again'))),
    !editing && onOpenWork ? h(McpActivity, { key: status.revision, host: true, instanceId, call, onOpenWork }) : null)
}
