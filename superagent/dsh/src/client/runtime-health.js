import { createElement as h, useEffect, useRef } from 'react'
import { dateLocale, t } from './i18n.js'
import { roleName } from './roles.js'
import { PlugIcon } from './icons.js'

const signs = {
  online: 'Online', offline: 'Offline', bridge: 'Client connection unavailable', unreachable: 'Host unreachable',
  catchup: 'Catching up', unconfigured: 'Not configured', unobservable: 'Not observable', unavailable: 'Unavailable',
  ready: 'Ready', running: 'Running', degraded: 'Needs attention', failed: 'Failed', idle: 'Idle', configured: 'Configured',
  setup: 'Setup required', polling: 'Receiving', stopped: 'Stopped', waiting: 'Waiting for your answer',
  pending: 'Pending', unknown: 'Needs verification', dropped: 'Delivery failed', sent: 'Delivered',
  partial: 'Partial coverage', completed: 'Completed', 'budget-exhausted': 'Budget exhausted', healthy: 'Healthy',
  'normal-wait': 'Normal wait', recovered: 'Recovered', 'setup-missing': 'Not configured', 'setup-failed': 'Setup required',
  'restart-timeout': 'Needs verification', 'restart-failed': 'Failed', 'component-failure': 'Needs attention', 'service-failure': 'Failed',
}
const problem = new Set(['failed', 'offline', 'unreachable', 'unavailable', 'degraded', 'unknown', 'dropped', 'bridge',
  'setup-failed', 'component-failure', 'service-failure', 'restart-timeout', 'restart-failed'])
const time = value => value ? new Date(value).toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'medium' }) : t('Not yet confirmed')
const stopped = item => item.stop || item.status === 'stopped' || item.ranges.some(job => job.decision === 'stop')
const active = item => !stopped(item) && !['success', 'failed', 'rejected'].includes(item.status)
const uncertain = item => item.status === 'unknown' || item.ranges.some(job => job.state === 'unknown')
const awaitingCheck = item => active(item) || item.stop?.pending || item.delivery?.state === 'unknown'

export function healthIndicator(runtime, main) {
  if (runtime?.connection && runtime.connection !== 'online') return t(signs[runtime.connection])
  if (main?.state === 'degraded') return t('Main needs attention')
  if (runtime?.snapshot?.devices.some(item => item.state === 'offline')) return t('Device offline')
  return null
}

function workState(item) {
  if (item.stop?.pending) return t('Stop requested · waiting for device')
  if (stopped(item)) return t('Stopped')
  if (item.ranges.some(job => job.decision === 'hold' && job.state === 'unknown')) return t('On hold')
  if (uncertain(item)) return t('Check the original job')
  if (item.ranges.some(job => job.attached)) return t('Tracking original job')
  if (item.ranges.some(job => job.state === 'exited')) return t('Result received')
  if (item.ranges.some(job => job.state === 'cancelled')) return t('Cancelled')
  return t(signs[item.status] ?? 'Open work')
}

function roleStatus(role, work, data) {
  if (role === 'main') return data.main.state
  if (work.some(item => item.status === 'failed' || item.status === 'rejected')) return 'degraded'
  if (work.some(item => item.status === 'running' || item.status === 'routing')) return 'running'
  if (work.some(item => item.status === 'waiting')) return 'waiting'
  return 'idle'
}

export function RuntimeHealth({ runtime, connection, desktop, instanceId, monitor, openWork, openSettings, openConnection }) {
  const data = runtime?.snapshot
  const state = runtime?.connection ?? 'unobservable'
  const offline = ['offline', 'unreachable', 'bridge'].includes(state)
  const cached = offline || state === 'catchup' || runtime?.issue
  const work = data?.work ?? []
  const title = useRef(null)
  useEffect(() => {
    title.current?.focus({ preventScroll: true })
    void monitor.read()
  }, [instanceId, monitor])
  const action = (label, click) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: click }, label)
  const refresh = () => { void monitor.read() }
  const settings = (target, label) => openSettings && !offline
    ? action(label, event => openSettings(target, { trigger: event.currentTarget })) : null
  const jobs = items => items.length ? h('ul', { className: 'bt-health-work', 'aria-label': t('Affected work') },
    items.map(item => h('li', { key: item.id }, h('button', { type: 'button', onClick: () => openWork(item.id) },
      h('span', { title: item.title }, item.title), h('span', null, workState(item)))))) : null
  const entry = (id, name, status, source, at, next, items = []) => h('div', { className: 'bt-health-row', key: id,
    'data-health-id': id, 'data-health-state': status },
  h('div', { className: 'bt-health-label' }, h('strong', null, name),
    h('span', { className: 'bt-health-sign', 'data-problem': problem.has(status) || undefined }, t(signs[status] ?? 'Not observable'))),
  h('div', { className: 'bt-health-source' }, h('span', null, source), h('span', null, t('Last confirmed {time}', { time: time(at) }))),
  h('div', { className: 'bt-health-action' }, next), jobs(items))
  const section = (name, ...rows) => h('section', { 'aria-label': name, className: 'bt-health-section' }, h('h2', null, name), rows)
  const workAction = action(t('Open work'), () => openWork())
  const check = action(t('Refresh'), refresh)
  const recheck = offline ? t('Reconnect to verify') : check
  const clientState = ['offline', 'bridge'].includes(state) ? state : 'online'
  const hostState = state === 'offline' || state === 'bridge' ? 'unobservable' : state
  const connectionAction = desktop ? action(connection?.connected ? t('Connection details') : t('Connect to Host'), openConnection) : recheck
  const paired = data?.devices ?? []
  const delivery = work.filter(item => item.delivery && item.delivery.state !== 'sent')
  const deliveryState = ['unknown', 'dropped', 'pending'].find(value => delivery.some(item => item.delivery.state === value))
    ?? (work.some(item => item.delivery) ? 'sent' : 'idle')
  const lifecycle = desktop && !connection?.connected
    ? t('Closing this window keeps the desktop Host running. Quitting the app stops it.')
    : t('An independent Host can continue after you disconnect while its process, storage and required devices are available.')
  return h('div', { className: 'bt-runtime-health' }, h('div', { className: 'bt-health-inner' },
    h('div', { className: 'bt-health-header' }, h('h1', { tabIndex: -1, ref: title }, t('Runtime health')),
      h('button', { type: 'button', className: 'bt-soft', disabled: runtime?.loading || state === 'offline', onClick: refresh },
        t(runtime?.loading ? 'Checking…' : 'Refresh'))),
    h('p', { className: 'bt-health-summary', role: 'status' },
      state === 'catchup' ? t('Catching up on original jobs and receipts…')
        : offline ? t(signs[state]) : runtime?.issue === 'unavailable' ? t('This Host does not provide runtime health.')
          : runtime?.issue ? t('Could not refresh runtime health.') : data ? t('Last checked {time}', { time: time(data.checkedAt) }) : t('Loading…'),
      cached && data ? ` · ${t('Offline snapshot from {time}', { time: time(data.checkedAt) })}` : ''),
    section(t('Connection'),
      entry('client', t('Client'), clientState, desktop ? t('Desktop client') : t('Web client'),
        clientState === 'online' ? Date.now() : runtime?.lastContact, clientState === 'offline' ? t('Check your network') : connectionAction),
      entry('host', connection?.connected ? t('Remote Host') : t('Product Host'), hostState,
        instanceId ?? t('Host connection'), data?.hostAt ?? runtime?.lastContact, state === 'unreachable' ? check : recheck,
        cached ? work.filter(awaitingCheck) : []),
      entry('storage', t('Persistence'), data ? 'ready' : 'unobservable', data ? data.storage === 'postgres' ? 'PostgreSQL' : 'SQLite'
        : t('Host storage'), data?.checkedAt, settings('status', t('Status')) ?? recheck)),
    h('p', { className: 'bt-health-note' }, lifecycle),
    desktop && !connection?.connected ? h('p', { className: 'bt-health-note' },
      t('An independent Host can continue after you disconnect while its process, storage and required devices are available.')) : null,
    data ? section(t('Execution devices'), ...(paired.length ? paired.map(device => {
      const related = work.filter(item => item.environmentId === device.id && (awaitingCheck(item) || item.ranges.length || stopped(item)))
      const next = device.state === 'offline' ? t('Reconnect the device. The Host checks the original job automatically.')
        : settings('execution', t('Execution policy')) ?? recheck
      return entry(`device:${device.id}`, device.label, device.state, t('Paired device probe'), device.confirmedAt, next, related)
    }) : [entry('device', t('Paired devices'), 'unconfigured', t('Device registry'), data.checkedAt,
      settings('execution', t('Execution policy')) ?? t('Ask the Host operator'))])) : null,
    data ? section(t('Roles and models'), ...data.models.map(model => {
      const role = model.role
      const related = role === 'main' ? [] : work.filter(item => role === 'router'
        ? ['routing', 'rejected', 'accepted'].includes(item.status) : Boolean(item.ticketId) && !['success', 'stopped'].includes(item.status))
      const at = role === 'main' ? data.main.confirmedAt : data.checkedAt
      const status = model.state === 'unconfigured' ? model.state : roleStatus(role, related, data)
      return entry(role, roleName(role), status, role === 'main' ? t('Main activity') : role === 'router' ? t('Routing receipts') : t('Assignments'),
        at, related.length ? workAction : settings('roles', t('Roles')) ?? recheck, related)
    }), ...data.models.map(model => entry(`model:${model.role}`, t('{role} model', { role: roleName(model.role) }), model.state,
      t('Model catalog'), data.checkedAt, settings('models', t('Models')) ?? t('Ask the Host operator'),
      model.role === 'worker' && model.state === 'unavailable' ? work.filter(active) : []))) : null,
    data ? section(t('Channels and delivery'), ...data.channels.map(channel => entry(`channel:${channel.kind}`,
      channel.kind === 'github' ? 'GitHub' : channel.kind === 'im' ? t('IM') : t('Feishu'), channel.state, t('Channel receiver'), channel.confirmedAt,
      settings(channel.kind === 'im' ? 'im' : 'connectors', channel.kind === 'im' ? t('IM') : t('Connectors')) ?? recheck, work.filter(item => item.channel === channel.kind && awaitingCheck(item)))),
    entry('delivery', t('Delivery'), deliveryState, t('Delivery receipts'), data.checkedAt, workAction, delivery)) : null,
    data ? section(t('Supervision'), entry('supervision', t('Semantic inspection'), data.supervision.state, t('Inspection history'),
      data.supervision.confirmedAt, settings('supervision', t('Open supervision')) ?? recheck),
    entry('watchdog', t('Watchdog'), data.watchdog.state, t('Host probe'), data.watchdog.confirmedAt,
      settings('supervision', t('Open supervision')) ?? recheck)) : null,
    data?.cursor ? h('button', { type: 'button', className: 'bt-soft', disabled: offline || runtime.loading,
      onClick: () => { void monitor.read(true) } }, t('Load more work')) : null))
}

export function HealthButton({ label, open }) {
  return h('button', { type: 'button', className: 'bt-health-button', 'aria-label': `${label} · ${t('Runtime health')}`,
    title: label, onClick: open }, h(PlugIcon), h('span', null, label))
}

export const RUNTIME_HEALTH_CSS = `
.bt-runtime-health{min-height:0;flex:1;overflow:auto;container-type:inline-size;scrollbar-gutter:stable;overscroll-behavior:contain}
.bt-health-inner{max-width:960px;margin-inline:auto;padding:24px 28px 48px;line-height:1.5;overflow-wrap:anywhere}
.bt-health-header,.bt-health-label,.bt-health-button{display:flex;align-items:center;gap:10px}
.bt-health-header{justify-content:space-between}
.bt-health-header h1{margin:0;font-size:20px;line-height:28px;font-weight:600;outline:none}
.bt-health-summary,.bt-health-note{font-size:13px;line-height:20px;color:var(--bt-ink-2);margin:6px 0 0}
.bt-health-section{margin-block:24px 10px}
.bt-health-section h2{font-size:14px;font-weight:600;margin:0;padding-bottom:8px;border-bottom:1px solid var(--bt-line-2)}
.bt-health-row{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr) minmax(112px,.8fr);gap:8px 16px;align-items:center;min-height:44px;padding:10px 0;border-bottom:1px solid var(--bt-line)}
.bt-health-label{flex-wrap:wrap;gap:4px 10px;font-size:14px}
.bt-health-label strong{font-weight:550}
.bt-health-sign,.bt-health-source,.bt-health-action{color:var(--bt-ink-2);font-size:12px;line-height:18px}
.bt-health-sign{display:inline-flex;gap:5px;align-items:center}
.bt-health-sign:before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
.bt-health-sign[data-problem]{color:var(--bt-danger)}
.bt-health-source{display:flex;flex-direction:column;font-variant-numeric:tabular-nums}
.bt-health-action{text-align:end}
.bt-health-work{grid-column:1/-1;list-style:none;padding:0;margin:0;display:grid;gap:4px}
.bt-health-work button,.bt-health-button{font:inherit;cursor:pointer;min-height:32px;border:0;border-radius:var(--bt-radius-input);color:var(--bt-accent-text);background:transparent}
.bt-health-work button{display:flex;width:100%;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;background:var(--bt-card);padding:6px 10px;text-align:start;font-size:13px}
.bt-health-work button span:last-child{color:var(--bt-ink-2)}
.bt-health-button{min-width:32px;max-width:180px;gap:6px;padding:4px 8px;-webkit-app-region:no-drag}
.bt-health-button svg{width:16px;height:16px;flex:none}
.bt-health-button span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-health-work button:hover,.bt-health-button:hover{background:var(--bt-hover)}
.bt-runtime-health button:focus-visible,.bt-health-button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
@container (max-width:660px){.bt-health-inner{padding:16px}.bt-health-row{grid-template-columns:minmax(0,1fr) minmax(96px,.7fr);gap:4px 12px}.bt-health-source{grid-area:2/1}.bt-health-action{grid-area:1/2/3/3}}
`
