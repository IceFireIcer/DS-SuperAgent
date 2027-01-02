// Adapted from DS Bot v0.3.8 (Apache-2.0), ds-bot/src/client/computer.js.
import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Card, Row, SwitchRow } from './product-card.js'
import { InlineNotice, StatusChip } from './product-settings-components.js'
import { hostText, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { useSettingsEdit } from './settings-edits.js'

const states = { off: 'Off', ready: 'Ready', unavailable: 'Unavailable', 'permission-required': 'Desktop permission required' }
const levels = { view: 'View only', background: 'Background control', foreground: 'Foreground control' }
const leaseStates = { approving: 'Waiting for local approval', active: 'Worker control', human: 'Human control' }
const actions = { click: 'Click', type: 'Type text', activate: 'Bring to front' }

export function ProductComputerSettings(props) {
  return props.readOnly ? h(InlineNotice, null, t('This setting is unavailable here.'))
    : h(ComputerControl, { ...props, key: props.scope ?? props.binding.instanceId })
}

function ComputerControl({ binding, call }) {
  const [model, setModel] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [apps, setApps] = useState([])
  const [selection, setSelection] = useState('')
  const [level, setLevel] = useState('view')
  const [preview, setPreview] = useState(null)
  const [pollError, setPollError] = useState('')
  const container = useRef(null)
  const returnFocus = useRef(null)
  const command = useRef(false)
  const revision = useRef(0)
  const invoke = (endpoint, payload = {}) => call(endpoint, { instanceId: binding.instanceId, ...payload })
  useSettingsEdit({ saving: () => busy })
  const updateStatus = value => {
    setPollError('')
    setModel(value)
    if (!value.enabled || !value.available) {
      if (container.current?.contains(document.activeElement)) returnFocus.current = container.current.querySelector('[role=switch]')
      setApps([])
      setSelection('')
      setLevel('view')
    } else if (value.discovered) {
      setApps(value.discovered)
      setSelection(id => value.discovered.some(app => app.id === id) ? id : '')
      setLevel('view')
    }
    setPreview(id => value.enabled && value.available && value.lease?.screenshot && value.lease.id === id ? id : null)
  }
  useLayoutEffect(() => {
    if (busy || !returnFocus.current) return
    const previous = returnFocus.current
    returnFocus.current = null
    if (document.activeElement !== document.body) return
    const target = previous.isConnected && !previous.disabled ? previous : container.current.querySelector('[role=switch]')
    target?.focus({ preventScroll: true })
  }, [busy, model])
  useEffect(() => {
    let active = true
    let timer
    const poll = async () => {
      const seen = revision.current
      try {
        if (command.current) return
        const status = await invoke('computer-status')
        if (active && revision.current === seen) updateStatus(status)
      } catch (failure) {
        if (active && revision.current === seen) {
          updateStatus({ available: false, enabled: false })
          setPollError(failure.message)
        }
      } finally { if (active) timer = window.setTimeout(poll, 2500) }
    }
    void poll()
    return () => { active = false; window.clearTimeout(timer) }
  }, [call, binding.instanceId])
  const run = async (endpoint, payload) => {
    if (command.current) return
    command.current = true
    revision.current++
    returnFocus.current = container.current.contains(document.activeElement) ? document.activeElement : null
    setBusy(true); setError('')
    try {
      const value = await invoke(endpoint, payload)
      updateStatus(value)
    } catch (failure) {
      if (failure.code === 'SOURCE_NOT_AUTHORIZED') updateStatus({ available: false, enabled: false })
      setError(failure.message)
    }
    finally { command.current = false; setBusy(false) }
  }
  const policy = (operation, payload) => run('computer-policy', { ...payload, operation })
  const control = operation => run('computer-control', { operation, leaseId: model.lease.id })
  const button = (label, action, disabled = false) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
    onClick: action, disabled: busy || disabled }, t(label))
  const enabled = model?.available && model.enabled
  const lease = enabled && model.lease
  const shot = preview && preview === lease?.id && lease.screenshot
  const session = lease ? h(Card, { title: t('Current computer session') },
    h(Row, { label: lease.app.name, hint: [t(leaseStates[lease.state]),
      lease.level && t(levels[lease.level])].filter(Boolean).join(' · ') },
      button(lease.state === 'human' ? 'Release control' : 'Take over', () => control(lease.state === 'human' ? 'return' : 'takeover')),
      button('Stop', () => control('stop'))),
    lease.screenshot ? h(Row, { label: t('Last window snapshot') }, button(shot ? 'Hide' : 'Show', () => setPreview(shot ? null : lease.id))) : null,
    shot ? h('img', { src: `data:${shot.mimeType};base64,${shot.data}`, alt: t('Last window snapshot'), className: 'bt-computer-shot' }) : null) : null
  return h('div', { ref: container, className: 'bt-ps-content bt-computer-settings' },
    error || pollError ? h(InlineNotice, { tone: 'danger' }, hostText(error || pollError)) : null,
    h(Card, null,
      h(SwitchRow, { label: t('Enable computer control'), on: model?.enabled === true,
        hint: !model ? t('Loading…') : !model.available && !pollError ? t('A local desktop driver is required.') : undefined,
        disabled: busy || !model || !model.available && !model.enabled, onChange: enabled => void policy('enable', { enabled }) }),
      enabled ? h(Row, { label: t('Native driver') }, h(StatusChip, { tone: model.provider === 'ready' ? 'success' : 'warn' },
        t(states[model.provider] ?? 'Unavailable')), button('Check permissions', () => policy('probe'))) : null,
      enabled && !lease ? h('div', { className: 'bt-computer-idle bt-ps-description' },
        h('span', null, t('Current computer session')), h('span', null, t('No current computer session'))) : null),
    session,
    enabled ? h(Fragment, null,
      h(Card, { title: t('Allowed applications') },
        ...(model.apps ?? []).map(app => h(Row, { key: app.id, label: app.name, hint: t(levels[app.level]) },
          button('Revoke', () => policy('revoke', { appId: app.id })))),
        h('div', { className: 'bt-computer-grant' },
          h(Row, { label: t('Running application') },
            h(MenuSelect, { className: 'bt-bs-input', label: t('Running application'), value: selection,
              disabled: busy || !apps.length, onChange: value => { setSelection(value); setLevel('view') },
              options: [{ value: '', label: t('Select an application') },
                ...apps.map(app => ({ value: app.id, label: app.name, detail: app.id, title: app.name }))] }),
          button('Refresh applications', () => policy('apps'))),
          h(Row, { label: t('Access level') },
            h(MenuSelect, { className: 'bt-bs-input', label: t('Access level'), value: level, disabled: busy || !selection,
              onChange: setLevel, options: Object.entries(levels).map(([id, label]) => ({ value: id, label: t(label), detail: id })) }),
          button('Allow application', () => policy('allow', { appId: selection, level }), !selection)))),
      model?.pending?.length ? h(Card, { title: t('Pending computer actions') },
        model.pending.map(entry => h(Row, { key: entry.operationId,
          label: entry.appName,
          hint: `${t(actions[entry.action])} · ${new Date(entry.recordedAt).toLocaleString()}`,
        }, button('Review on this computer', () => run('computer-control', {
          operation: 'reconcile', appId: entry.appId, operationId: entry.operationId,
        }))))) : null) : null)
}

export const PRODUCT_COMPUTER_CSS = `
.bt-computer-settings .bt-ps-card > .bt-computer-idle {
  display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 4px 24px; padding-block: 8px;
  background: var(--bt-surface-soft); border-end-start-radius: inherit; border-end-end-radius: inherit;
}
.bt-computer-settings .bt-ps-card > .bt-computer-grant { padding: 0; }
.bt-computer-grant .bt-ps-row { container-type: inline-size; }
.bt-computer-grant .bt-ps-row .bt-ps-control {
  display: grid; grid-template-columns: minmax(0, 1fr) 11em; width: 100%; max-width: 100%;
}
.bt-computer-grant .bt-ps-control > :is(.bt-choice, button) { width: 100%; min-width: 0; }
.bt-computer-grant .bt-ps-control > button { white-space: normal; }
@container (max-width: 348px) {
  .bt-computer-grant .bt-ps-row .bt-ps-control { grid-template-columns: minmax(0, 1fr); }
  .bt-computer-grant .bt-ps-control > button { width: fit-content; justify-self: end; }
}
.bt-computer-shot { display: block; max-inline-size: 100%; block-size: auto; object-fit: contain; }
`
