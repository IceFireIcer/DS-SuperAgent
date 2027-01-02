import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Card, Row } from './product-card.js'
import { hostText, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { useSettingsEdit } from './settings-edits.js'
import { ProductBrowserImport, PRODUCT_BROWSER_IMPORT_CSS } from './product-browser-import.js'
import { EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'

const BROWSER_STATES = {
  available: 'Available',
  busy: 'In use',
  human: 'Human control',
  unknown: 'Outcome unknown',
  importing: 'Importing',
  revoked: 'Revoked',
}
const OPERATION_STATES = {
  pending: 'Pending',
  succeeded: 'Succeeded',
  denied: 'Denied',
  unknown: 'Outcome unknown',
  resolved: 'Checked',
}
const OBSERVATIONS = {
  UNCHANGED: 'Page stayed on the original view',
  CHANGED: 'Page visibly changed',
  CLOSED: 'Browser page was closed',
  INSPECTED: 'I inspected the page without recording its contents',
}
const DETERMINISTIC = new Set(['INVALID_INPUT', 'RESOURCE_STALE', 'SOURCE_NOT_AUTHORIZED', 'ENVIRONMENT_DENIED',
  'RESOURCE_LIMIT', 'IDENTITY_CONFLICT', 'BROWSER_RECONCILE_REQUIRED', 'BROWSER_DENIED', 'BROWSER_HUMAN_CONTROL', 'NOT_FOUND', 'UNAVAILABLE'])

const BROWSER_MODES = { off: 'Basic browsing', refs: 'Link references', script: 'Step script', task: 'Task plan' }
const lostAccess = failure => ['SOURCE_NOT_AUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'CLIENT_UNAUTHORIZED', 'CLIENT_REVOKED',
  'ACCESS_DENIED', 'HTTP_401', 'HTTP_403'].includes(failure.code)

export function ProductBrowserPluginSettings(props) {
  return props.readOnly ? h(InlineNotice, null, t('This setting is unavailable here.'))
    : h(BrowserPlugin, { ...props, key: props.scope ?? props.binding.instanceId })
}

function BrowserPlugin({ binding, call }) {
  const instanceId = binding.instanceId
  const [setting, setSetting] = useState(null)
  const [mode, setMode] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const pending = useRef(null)
  const edit = useRef(null)
  const restore = useRef(false)
  const [reload, setReload] = useState(0)
  const editing = mode !== null
  const unavailableText = 'The local Host has no CDP browser bridge. Browser work remains unavailable.'
  const read = async signal => {
    const value = await call('browser-plugin', { instanceId, scope: { role: 'main' } }, signal)
    if (!signal?.aborted) {
      setSetting(value)
      setError(null)
    }
  }
  const problem = failure => lostAccess(failure) ? t('Access denied.') : failure.code === 'UNAVAILABLE' ? t(unavailableText) : hostText(failure.message)
  useEffect(() => {
    const controller = new AbortController()
    void read(controller.signal).catch(failure => { if (!controller.signal.aborted) setError(problem(failure)) })
    return () => controller.abort()
  }, [instanceId, call, reload])
  useLayoutEffect(() => {
    if (restore.current && !editing && !busy) {
      edit.current?.focus()
      restore.current = false
    }
  }, [editing, busy])
  const close = () => {
    restore.current = true
    setMode(null)
    setError(null)
  }
  const dirty = editing && (mode !== setting?.mode || Boolean(pending.current))
  const save = async () => {
    if (busy || !setting?.modes.includes(mode) || !dirty) return false
    const next = pending.current ?? { commandId: crypto.randomUUID(), expectedRevision: setting.revision, mode }
    pending.current = next
    setBusy(true); setError(null)
    try {
      const value = await call('browser-plugin-save', { instanceId, scope: { role: 'main' }, ...next })
      pending.current = null
      setSetting(value)
      close()
      return true
    } catch (failure) {
      if (DETERMINISTIC.has(failure.code) || failure.code === 'CONFIG_REVISION_CONFLICT') pending.current = null
      if (lostAccess(failure) || failure.code === 'UNAVAILABLE') {
        pending.current = null
        setSetting(null); setMode(null)
      }
      if (failure.code === 'CONFIG_REVISION_CONFLICT') await read().catch(() => { setSetting(null); setMode(null) })
      setError(problem(failure))
      return false
    } finally { setBusy(false) }
  }
  useSettingsEdit({ dirty, saving: () => busy, save, discard: close })
  const interactive = setting && setting.modes.some(value => value !== 'off')
  return h(SectionCard, null,
    error ? h(InlineNotice, { tone: 'danger', action: !setting ? h('button', { type: 'button', className: 'bt-soft',
      onClick: () => { setError(null); setReload(value => value + 1) } }, t('Retry')) : null }, error) : null,
    !setting && !error ? h('p', { role: 'status' }, t('Loading…')) : null,
    setting && !interactive ? h(InlineNotice, { tone: 'warn' }, t('This Host bridge supports only basic browsing.')) : null,
    setting ? h(FieldRow, { label: t('Worker browser mode'), hint: t('Requires a browser grant for each work item.'),
      control: h('div', { className: 'bt-ps-actions' },
      h(StatusChip, null, t(BROWSER_MODES[setting.mode] ?? 'Unavailable')),
      interactive && !editing ? h('button', { ref: edit, type: 'button', className: 'bt-soft', onClick: () => {
        setMode(pending.current?.mode ?? setting.mode)
      } }, t('Edit')) : null) }) : null,
    editing ? h(Fragment, null,
      h(FieldRow, { label: t('New mode'), control: h(MenuSelect, { className: 'bt-bs-input', label: t('New mode'), autoFocus: true,
        value: mode, disabled: busy || Boolean(pending.current), onChange: setMode,
        options: Object.entries(BROWSER_MODES).map(([value, label]) => ({ value, label: t(label),
          disabled: !setting.modes.includes(value) })) }) }),
      h('div', { className: 'bt-settings-save' },
        dirty ? h('span', { role: 'status' }, t('Unsaved changes')) : null,
        h('button', { className: 'bt-soft', type: 'button', disabled: busy || Boolean(pending.current), onClick: close }, t('Cancel')),
        h('button', { className: 'bt-soft bt-send', type: 'button', disabled: busy || !setting.modes.includes(mode) || !dirty,
          onClick: () => void save() }, t(busy ? 'Saving…' : pending.current ? 'Retry' : 'Save')))) : null)
}

export function ProductBrowserSettings(props) {
  return props.readOnly ? h(InlineNotice, null, t('This setting is unavailable here.'))
    : h(BrowserResources, { ...props, key: props.scope ?? props.binding.instanceId })
}

function BrowserResources({ binding, works = [], directoryOptions, call, browserBridge }) {
  const instanceId = binding.instanceId
  const storageKey = `product-browser-command:${instanceId}`
  const acceptedWorks = works.filter(work => work.receipt?.status === 'accepted' && work.brief?.workItemId)
  const directories = directoryOptions?.directories ?? []
  const [resources, setResources] = useState(null)
  const [selectedId, setSelectedId] = useState('')
  const [workItemId, setWorkItemId] = useState('')
  const [environmentId, setEnvironmentId] = useState(directories[0]?.id ?? '')
  const [label, setLabel] = useState('')
  const [reasons, setReasons] = useState({})
  const [pending, setPending] = useState({})
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [manual, setManual] = useState(null)
  const [page, setPage] = useState('list')
  const [loadError, setLoadError] = useState('')
  const add = useRef(null)
  const importButton = useRef(null)
  const restore = useRef(null)
  const inFlight = useRef({})
  const refreshGeneration = useRef(0)
  const selected = resources?.find(resource => resource.id === selectedId)
  const selectedWorks = acceptedWorks.filter(work => !selected?.environmentId || !work.brief.environmentId
    || work.brief.environmentId === selected.environmentId)
  const activeGrant = selected?.grants?.find(grant => grant.workItemId === workItemId && grant.active)
  const validWork = selectedWorks.some(work => work.brief.workItemId === workItemId)
  const canImport = browserBridge?.importPick || browserBridge?.importLive

  useLayoutEffect(() => {
    if (page !== 'list' || !restore.current || busy) return
    restore.current.current?.focus()
    restore.current = null
  }, [page, busy])
  const close = () => {
    restore.current = page === 'import' ? importButton : add
    setPage('list')
    setLabel('')
    setError(null)
  }

  const actionKey = (endpoint, input) => endpoint === 'browser-create' ? `create:${input.environmentId}`
    : endpoint === 'browser-grant' ? `grant:${input.resourceId}:${input.workItemId}`
      : endpoint === 'browser-revoke' ? `resource:${input.resourceId}`
        : endpoint === 'browser-resolve' ? `resolve:${input.resourceId}:${input.operationId}`
          : endpoint === 'browser-take' || endpoint === 'browser-return' ? `control:${input.resourceId}` : endpoint
  const actionLabel = attempt => attempt.endpoint === 'browser-create'
    ? t('Create browser in {environment}', { environment: attempt.input.environmentId })
    : attempt.endpoint === 'browser-grant' ? t('Change browser grant for {workItemId}', { workItemId: attempt.input.workItemId })
      : attempt.endpoint === 'browser-revoke' ? t('Revoke browser {resourceId}', { resourceId: attempt.input.resourceId })
        : attempt.endpoint === 'browser-take' ? t('Take over browser')
          : attempt.endpoint === 'browser-return' ? t('Give browser back')
            : t('Check browser operation {operationId}', { operationId: attempt.input.operationId })
  const remember = (attempt, key) => {
    const next = { ...inFlight.current }
    if (attempt) next[key] = attempt
    else delete next[key]
    inFlight.current = next
    setPending(next)
    try {
      if (Object.keys(next).length) window.sessionStorage.setItem(storageKey, JSON.stringify(next))
      else window.sessionStorage.removeItem(storageKey)
    } catch { /* The current view still keeps the command available for retry. */ }
  }

  const refresh = async () => {
    const generation = ++refreshGeneration.current
    try {
      const items = await call('browser-list', { instanceId })
      if (generation !== refreshGeneration.current) return items
      setLoadError('')
      setResources(items)
      setSelectedId(current => items.some(resource => resource.id === current) ? current : '')
      setUnavailable(false)
      return items
    } catch (failure) {
      if (generation !== refreshGeneration.current) return []
      setResources(null)
      setSelectedId(''); setWorkItemId(''); setReasons({}); setManual(null)
      setNotice(null); setError(null)
      if (failure.code === 'UNAVAILABLE' || lostAccess(failure)) {
        setUnavailable(true)
        setLoadError(lostAccess(failure) ? t('Access denied.') : '')
        setPage('list')
        setLabel('')
        return []
      }
      setUnavailable(false)
      setLoadError(t('Could not load this setting.'))
      return []
    }
  }

  useEffect(() => {
    let live = true
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(storageKey))
      const values = saved && typeof saved === 'object'
        ? saved.endpoint ? [saved] : Object.values(saved) : []
      const valid = Object.fromEntries(values.filter(attempt =>
        attempt && ['browser-create', 'browser-grant', 'browser-revoke', 'browser-resolve', 'browser-take', 'browser-return'].includes(attempt.endpoint)
        && typeof attempt.commandId === 'string' && attempt.input && typeof attempt.input === 'object')
        .map(attempt => [actionKey(attempt.endpoint, attempt.input), attempt]))
      inFlight.current = valid
      setPending(valid)
    } catch { /* The Host receipt remains authoritative when session storage is unavailable. */ }
    void refresh()
    const timer = window.setInterval(() => { if (live && !document.hidden) void refresh() }, 15_000)
    return () => { live = false; refreshGeneration.current += 1; window.clearInterval(timer) }
  }, [call, instanceId])

  useEffect(() => {
    if (!directories.some(directory => directory.id === environmentId)) setEnvironmentId(directories[0]?.id ?? '')
  }, [directoryOptions])
  useEffect(() => {
    if (page === 'import' && !canImport) setPage('list')
  }, [page, canImport])
  useEffect(() => {
    if (!selectedWorks.some(work => work.brief.workItemId === workItemId)) setWorkItemId(selectedWorks[0]?.brief?.workItemId ?? '')
  }, [selectedId, resources, workItemId, works])

  useEffect(() => {
    let live = true
    const control = selected?.control
    if (page === 'list' && control?.state === 'held' && browserBridge?.views) {
      void call('browser-control-view', { instanceId, resourceId: selected.id, controlId: control.id })
        .then(result => { if (live) setManual({ resourceId: selected.id, controlId: control.id, profile: result.profileKey }) })
        .catch(failure => { if (live) setError(failure.message) })
    } else setManual(null)
    return () => { live = false }
  }, [selected?.id, selected?.control?.id, selected?.control?.state, browserBridge, call, instanceId, page])

  const execute = async (endpoint, input, success, retry = false, explicit = null) => {
    const key = actionKey(endpoint, input)
    if (busy || inFlight.current[key] && !retry) return
    const fingerprint = JSON.stringify([endpoint, input])
    const attempt = retry ? explicit ?? inFlight.current[key] : { endpoint, input, fingerprint, commandId: crypto.randomUUID() }
    if (!attempt) return
    remember(attempt, key)
    setBusy(true); setError(null); setNotice(null)
    try {
      const result = await call(endpoint, { instanceId, commandId: attempt.commandId, ...attempt.input })
      remember(null, key)
      await refresh()
      if (endpoint === 'browser-create' && page === 'create' && attempt.input.environmentId === environmentId
        && attempt.input.label === label.trim()) close()
      setNotice(t(success))
      return result
    } catch (failure) {
      if (DETERMINISTIC.has(failure.code)) remember(null, key)
      setError(failure.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const create = async () => {
    if (!label.trim() || !environmentId || busy || !resources) return false
    const waiting = pending[actionKey('browser-create', { environmentId })]
    if (waiting && waiting.input.label !== label.trim()) return false
    return Boolean(await execute('browser-create', { environmentId, label: label.trim() }, 'Browser resource created.', Boolean(waiting)))
  }
  const dirty = page === 'create' && Boolean(label || environmentId !== directories[0]?.id && environmentId)
  useSettingsEdit({ dirty, saving: () => busy, save: create, discard: close })
  const setGrant = active => {
    if (!selected || !validWork || busy || selected.state === 'revoked') return
    void execute('browser-grant', { resourceId: selected.id, workItemId, expectedRevision: selected.revision, active },
      active ? 'Browser access granted.' : 'Browser access revoked.')
  }
  const revoke = () => {
    if (!selected || busy || !['available', 'busy', 'human', 'unknown'].includes(selected.state)
      || !window.confirm(t('Revoke this browser resource and all of its work grants?'))) return
    void execute('browser-revoke', { resourceId: selected.id, expectedRevision: selected.revision },
      'Browser resource revoked.')
  }
  const resolve = operation => {
    const reason = reasons[operation.id]?.trim()
    if (!selected || !reason || busy) return
    void execute('browser-resolve', { resourceId: selected.id, operationId: operation.id, reason },
      'Browser operation checked.', false).then(result => {
      if (result) setReasons(current => ({ ...current, [operation.id]: '' }))
    })
  }
  const take = () => {
    if (!selected || !validWork || busy || selected.state === 'revoked' || !browserBridge?.views) return
    void execute('browser-take', { resourceId: selected.id, workItemId, expectedRevision: selected.revision },
      'Browser control taken.')
  }
  const reconcileTake = () => {
    if (!selected?.control || busy) return
    setBusy(true); setError(null)
    void call('browser-reconcile-take', { instanceId, resourceId: selected.id, controlId: selected.control.id })
      .then(async () => { remember(null, actionKey('browser-take', { resourceId: selected.id })); await refresh() },
        failure => setError(failure.message)).finally(() => setBusy(false))
  }
  const giveBack = () => {
    if (!selected?.control || busy) return
    void execute('browser-return', { resourceId: selected.id, controlId: selected.control.id },
      'Browser control returned.').then(result => { if (result) setManual(null) })
  }
  const stop = () => {
    const work = works.find(item => item.brief?.workItemId === selected?.control?.workItemId)
    if (!work?.receipt?.ticketId || !work.control?.assignment || busy) return
    void execute('work-stop', { workItemId: selected.control.workItemId, ticketId: work.receipt.ticketId,
      expectedGeneration: work.control.assignment.generation, expectedTicketVersion: work.control.ticketVersion,
      reason: 'Stopped by the user during browser control.' }, 'Work stop requested.')
  }

  const reload = h('button', { type: 'button', className: 'bt-product-browser-refresh bt-soft bt-soft-sm', disabled: busy,
    onClick: () => { void refresh() } }, t('Refresh browser resources'))
  if (unavailable) return h(InlineNotice, { tone: 'warn', action: reload },
    loadError || t('The local Host has no CDP browser bridge. Browser work remains unavailable.'))

  if (page === 'import' && canImport) return h(Card, null,
    h('button', { type: 'button', className: 'bt-soft', autoFocus: true, onClick: close }, t('Back to browsers')),
    h(ProductBrowserImport, { binding, call, browserBridge, directoryOptions, onChanged: () => {
      close(); setNotice(t('Browser data imported into a new isolated resource.')); void refresh()
    } }))

  return h(Fragment, null,
    h(Card, { title: page === 'create' ? t('Add browser') : undefined },
      page === 'list' ? h('div', { className: 'bt-ps-actions' },
        resources ? h('button', { ref: add, type: 'button', className: 'bt-soft bt-send', disabled: busy,
          onClick: () => { setPage('create'); setEnvironmentId(directories[0]?.id ?? ''); setNotice(null); setError(null) } }, t('Add browser')) : null,
        resources && canImport ? h('button', { ref: importButton, type: 'button', className: 'bt-soft', disabled: busy,
          onClick: () => { setPage('import'); setNotice(null); setError(null) } }, t('Import browser data')) : null,
        reload) : null,
      loadError ? h(InlineNotice, { tone: 'danger', action: page !== 'list' && reload }, loadError) : null,
      page !== 'list' || !resources && loadError ? null : !resources ? h('p', { role: 'status' }, t('Loading…'))
        : resources.length === 0 ? h(EmptyState, { title: t('No browser resources yet.') })
          : h('div', { className: 'bt-product-resource-list' }, resources.map(resource => h('div', {
            key: resource.id, className: 'bt-product-browser-resource',
          },
          h('button', { type: 'button', className: 'bt-soft', disabled: Boolean(busy),
            'aria-pressed': selectedId === resource.id, onClick: () => {
              if (selectedId === resource.id) return
              setSelectedId(resource.id); setWorkItemId(''); setReasons({}); setError(null); setNotice(null)
            } }, resource.label),
          h(StatusChip, { tone: resource.state === 'available' ? 'success' : resource.state === 'unknown' || !BROWSER_STATES[resource.state] ? 'warn' : 'neutral' },
            `${t(BROWSER_STATES[resource.state] ?? 'Unavailable')} · ${directories.find(directory => directory.id === resource.environmentId)?.title ?? resource.environmentId}`)))),
      error ? h(InlineNotice, { tone: 'danger' }, hostText(error)) : null,
      notice ? h(InlineNotice, { tone: 'success' }, notice) : null,
      resources && Object.values(pending).map(attempt => h('div', { key: attempt.commandId, className: 'bt-product-resource-row', role: 'status' },
        h('span', null, `${actionLabel(attempt)} · ${t('pending confirmation. Retry the same command.')}`),
        h('button', { className: 'bt-soft', type: 'button', disabled: Boolean(busy),
          'aria-label': t('Retry {action}', { action: actionLabel(attempt) }),
          onClick: () => void execute(attempt.endpoint, attempt.input, 'Browser change confirmed.', true, attempt) },
        t('Retry pending browser change')))),
      page === 'create' ? h('form', { className: 'bt-product-browser-create', onSubmit: event => { event.preventDefault(); void create() } },
        h('p', { className: 'bt-product-resource-note' },
          t('Each browser has a separate profile. Approve each local task before it can open pages or read snapshots.')),
        h(Row, { label: t('Browser name') }, h('input', { className: 'bt-bs-input', value: label, maxLength: 128, autoFocus: true, required: true,
          disabled: Boolean(busy), placeholder: t('Research browser'),
          onChange: event => setLabel(event.target.value) })),
        h(Row, { label: t('Browser Environment') }, h(MenuSelect, { className: 'bt-bs-input', label: t('Browser Environment'),
          value: environmentId, disabled: Boolean(busy) || directories.length === 0,
          onChange: setEnvironmentId,
          options: directories.length ? directories.map(directory => ({ value: directory.id,
            label: directory.title ?? directory.id, detail: directory.id, title: directory.title ?? directory.id }))
            : [{ value: '', label: t('No local Environment'), disabled: true }] })),
        h('div', { className: 'bt-settings-save' },
          dirty ? h('span', { role: 'status' }, t('Unsaved changes')) : null,
          h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: close }, t('Cancel')),
          h('button', { className: 'bt-soft bt-send', type: 'submit', disabled: Boolean(busy) || !resources
            || Boolean(pending[actionKey('browser-create', { environmentId })]) || !label.trim() || !environmentId },
          busy ? t('Saving…') : t('Create browser resource')))) : null),
    page === 'list' && selected ? h(Card, { title: t('Browser work access') },
      h('div', { className: 'bt-product-resource-selected' },
        h('h3', null, selected.label),
        selected.owner ? h('p', { className: 'bt-product-resource-note' },
          `${t('Browser owner')}: ${selected.owner.ticketId} · ${selected.owner.generation}`) : null,
        selected.control ? h('div', { className: 'bt-product-browser-control', role: 'status' },
          h('p', null, t('A person controls this browser. Worker browser calls wait for explicit return.')),
          selected.control.state === 'held' && manual?.resourceId === selected.id && manual.controlId === selected.control.id && manual.profile && browserBridge?.views
            ? h(ManualBrowserView, { browserBridge, profile: manual.profile, label: selected.label }) : null,
          selected.control.state === 'held' || selected.control.state === 'returning'
            ? h('button', { className: 'bt-soft', type: 'button', disabled: Boolean(busy)
              || Boolean(pending[actionKey('browser-return', { resourceId: selected.id })]), onClick: giveBack }, t('Give browser back')) : null,
          selected.control.state === 'taking'
            ? h('button', { className: 'bt-soft', type: 'button', disabled: Boolean(busy), onClick: reconcileTake }, t('Reconnect browser control')) : null)
          : selectedWorks.length > 0 && browserBridge?.views ? h('button', { className: 'bt-soft', type: 'button', disabled: Boolean(busy)
            || selected.state === 'revoked' || !validWork || !activeGrant
            || Boolean(pending[actionKey('browser-take', { resourceId: selected.id })]), onClick: take }, t('Take over browser')) : null,
        selected.control && works.some(item => item.brief?.workItemId === selected.control.workItemId
          && item.control?.assignment && item.control.stop?.state !== 'stopped')
          ? h('button', { className: 'bt-soft', type: 'button', disabled: Boolean(busy), onClick: stop }, t('Stop browser work')) : null,
        h('div', { className: 'bt-product-resource-row' },
          h('button', { className: 'bt-soft', type: 'button', disabled: Boolean(busy)
            || Boolean(pending[actionKey('browser-revoke', { resourceId: selected.id })])
            || selected.state === 'importing' || selected.state === 'revoked',
          onClick: revoke }, t('Revoke browser resource'))),
        selected.grantsTruncated ? h('p', { className: 'bt-product-resource-note', role: 'status' },
          t('This resource has more than 100 grants. No new grant can be added until stored grants are cleaned up.')) : null,
        selectedWorks.length === 0 ? h('p', { className: 'bt-main-status' },
          t('No accepted work item is available in this Environment.'))
          : h(Fragment, null,
            h(Row, { label: t('Browser work item') }, h(MenuSelect, { className: 'bt-bs-input', label: t('Browser work item'),
              value: workItemId, disabled: Boolean(busy) || selected.state === 'revoked', onChange: setWorkItemId,
              options: selectedWorks.map(work => ({ value: work.brief.workItemId,
                label: work.brief.goal || work.brief.workItemId, detail: work.brief.workItemId,
                title: work.brief.goal || work.brief.workItemId })) })),
            h('div', { className: 'bt-product-resource-row' },
              h('button', { className: 'bt-soft', type: 'button', disabled: Boolean(busy)
                || Boolean(selected && pending[actionKey('browser-grant', { resourceId: selected.id, workItemId })])
                || selected.state === 'revoked' || !validWork, onClick: () => setGrant(!activeGrant) },
              t(activeGrant ? 'Revoke browser from this work' : 'Grant browser to this work')))),
        selected.grants?.length ? h('div', { className: 'bt-product-resource-list' },
          selected.grants.map(grant => h('div', { key: grant.workItemId, className: 'bt-product-resource-row' },
            h('span', null, `${grant.workItemId} · ${t(grant.active ? 'Allowed' : 'Revoked')}`)))) : null,
        h('details', { className: 'bt-product-browser-operations', open: selected.state === 'unknown' || undefined },
          h('summary', null, t('Recent browser operations')),
          selected.operations?.length
            ? selected.operations.slice().reverse().map(operation => h('div', {
              key: operation.id, className: 'bt-product-browser-operation',
            },
            h('p', null, `${operation.action} · ${t(OPERATION_STATES[operation.state] ?? operation.state)} · ${new Date(operation.createdAt).toLocaleString()}`),
            h('span', { className: 'bt-set-hint' }, operation.id),
            operation.code ? h('p', { className: 'bt-main-error' }, operation.code) : null,
            operation.resolution ? h('p', { className: 'bt-set-hint' },
              t(OBSERVATIONS[operation.resolution] ?? 'Browser operation checked')) : null,
            operation.state === 'unknown' || selected.state === 'unknown' && operation.state === 'pending'
              ? h('div', { className: 'bt-product-browser-resolve' },
                h(MenuSelect, { className: 'bt-bs-input', label: t('Observed browser state'),
                  value: reasons[operation.id] ?? '', disabled: Boolean(busy),
                  onChange: value => setReasons(current => ({ ...current, [operation.id]: value })),
                  options: [{ value: '', label: t('Choose the observed browser state') },
                    ...Object.entries(OBSERVATIONS).map(([value, label]) => ({ value, label: t(label) }))] }),
                h('button', { className: 'bt-soft', type: 'button', disabled: Boolean(busy)
                  || Boolean(pending[actionKey('browser-resolve', { resourceId: selected.id, operationId: operation.id })])
                  || !(reasons[operation.id] ?? '').trim(), onClick: () => resolve(operation) },
                t('Record browser check')))
              : null))
            : h('p', { className: 'bt-set-hint' }, t('No browser operations yet.'))))) : null)
}

function ManualBrowserView({ browserBridge, profile, label }) {
  const frame = useRef(null)
  const tabId = useRef(null)
  if (!tabId.current) tabId.current = crypto.randomUUID()
  const [address, setAddress] = useState('')
  const [error, setError] = useState(null)
  useEffect(() => {
    let live = true
    const tab = tabId.current
    const place = () => {
      if (!live || !frame.current) return
      const box = frame.current.getBoundingClientRect()
      const scroll = frame.current.closest('.bt-settings-scroll')?.getBoundingClientRect()
      const visible = !document.hidden && box.width > 0 && box.height > 0 && (!scroll || box.top >= scroll.top && box.bottom <= scroll.bottom)
      void browserBridge.views.place(tab, { left: box.left, top: box.top, width: box.width, height: box.height }, visible)
    }
    void browserBridge.views.create(profile, tab, 'about:blank').then(place, failure => {
      if (live) setError(failure.message)
    })
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null
    if (frame.current) observer?.observe(frame.current)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    document.addEventListener('visibilitychange', place)
    return () => {
      live = false
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
      document.removeEventListener('visibilitychange', place)
      void browserBridge.views.place(tab, null, false)
      void browserBridge.views.close(profile, tab)
    }
  }, [browserBridge, profile])
  const open = event => {
    event.preventDefault()
    const url = address.trim()
    if (!/^https?:\/\//iu.test(url)) { setError(t('Enter an HTTP or HTTPS address.')); return }
    setError(null)
    void browserBridge.views.navigate(profile, tabId.current, url).catch(failure => setError(failure.message))
  }
  return h('div', { className: 'bt-product-manual-browser' },
    h('p', { className: 'bt-product-resource-note' }, t('Manual browser control: {label}', { label })),
    h('form', { onSubmit: open, className: 'bt-product-manual-browser-form' },
      h('input', { className: 'bt-bs-input', value: address, 'aria-label': t('Browser address'),
        onChange: event => setAddress(event.target.value) }),
      h('button', { className: 'bt-soft', type: 'submit' }, t('Open'))),
    error ? h('p', { className: 'bt-main-error', role: 'alert' }, error) : null,
    h('div', { ref: frame, className: 'bt-product-manual-browser-frame', role: 'region', 'aria-label': t('Manual browser') }))
}

export const PRODUCT_BROWSER_CSS = PRODUCT_BROWSER_IMPORT_CSS + `
.bt-product-browser-resource{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.bt-product-browser-resource :is(button,.bt-ps-chip){max-width:100%;min-width:0;overflow-wrap:anywhere;white-space:normal;height:auto;min-height:34px}
.bt-product-browser-resource button[aria-pressed=true]{background:var(--bt-hover);font-weight:600;color:var(--bt-accent)}
.bt-product-browser-control{margin-top:10px;padding:10px;border:1px solid var(--bt-line-2);border-radius:var(--bt-ps-radius-control);background:var(--bt-hover)}
.bt-product-browser-control>p{margin:0 0 8px;font-size:var(--bt-ps-small);color:var(--bt-ink-2)}
.bt-product-manual-browser{margin:10px 0}
.bt-product-manual-browser-form{display:flex;gap:6px;margin-bottom:8px}
.bt-product-manual-browser-form input{flex:1;min-width:0}
.bt-product-manual-browser-frame{height:280px;min-height:160px;border:1px solid var(--bt-line-2);border-radius:var(--bt-ps-radius-control);overflow:hidden;background:var(--bt-main)}
.bt-ps-card>form.bt-product-browser-create{display:flex;flex-direction:column;align-items:stretch;padding:0}
.bt-product-browser-create>:is(p,.bt-settings-save){margin:0;padding:12px 16px}
.bt-product-browser-operations{margin-top:12px}
.bt-product-browser-operations summary{cursor:pointer;font-size:var(--bt-ps-small);color:var(--bt-ink-2)}
.bt-product-browser-operation{padding:9px 0;border-top:1px solid var(--bt-line-2);font-size:var(--bt-ps-small)}
.bt-product-browser-operation>p{margin:3px 0;overflow-wrap:anywhere}
.bt-product-browser-resolve{display:flex;gap:8px;align-items:center;margin-top:8px}
.bt-product-browser-resolve input{flex:1;min-width:0}
.bt-product-browser-resolve .bt-choice{flex:1;min-width:0}
.bt-product-browser-refresh:focus-visible,:is(.bt-product-browser-resource,.bt-product-browser-create,.bt-product-resource-selected) :is(button,input,select,summary):focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:2px}
@container bt-settings-content (width < 640px){.bt-product-browser-resource{align-items:flex-start;flex-direction:column}.bt-product-browser-resolve{align-items:stretch;flex-direction:column}}
`
