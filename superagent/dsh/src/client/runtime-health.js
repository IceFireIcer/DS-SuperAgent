import { createElement as h, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { dateLocale, t } from './i18n.js'
import { ROLE_IDS, roleName } from './roles.js'
import { ChatsIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, GaugeIcon, PeopleIcon, PlugIcon, TerminalIcon } from './icons.js'
import { healthMaxAge } from './runtime-monitor.js'
import { workStatusCopy } from './work-feedback.js'

const signs = {
  online: 'Online', offline: 'Offline', bridge: 'Client connection unavailable', unreachable: 'Host unreachable',
  catchup: 'Catching up', unconfigured: 'Not configured', unobservable: 'Not observable', unavailable: 'Unavailable',
  ready: 'Ready', running: 'Running', degraded: 'Needs attention', failed: 'Failed', idle: 'Idle', configured: 'Configured',
  setup: 'Setup required', polling: 'Receiving', stopped: 'Stopped', waiting: 'Waiting for a person',
  'device-wait': 'Waiting for a device', blocked: 'Blocked',
  pending: 'Pending', unknown: 'Needs verification', dropped: 'Delivery failed', sent: 'Delivered',
  partial: 'Partial coverage', completed: 'Completed', 'budget-exhausted': 'Budget exhausted', healthy: 'Healthy',
  'normal-wait': 'Normal wait', recovered: 'Recovered', 'setup-missing': 'Not configured', 'setup-failed': 'Setup required',
  'restart-timeout': 'Needs verification', 'restart-failed': 'Failed', 'component-failure': 'Needs attention', 'service-failure': 'Failed',
}
const levels = { failed: 'Fault', warning: 'Needs attention', waiting: 'Waiting', unknown: 'Unknown',
  unconfigured: 'Not configured', healthy: 'Healthy' }
const priority = Object.keys(levels)
function levelOf(status) {
  if (['failed', 'offline', 'unreachable', 'unavailable', 'dropped', 'bridge', 'setup-failed', 'component-failure',
    'service-failure', 'restart-failed'].includes(status)) return 'failed'
  if (['degraded', 'stopped', 'setup', 'blocked', 'budget-exhausted', 'restart-timeout', 'loop', 'no-progress',
    'deviation', 'duplicate'].includes(status)) return 'warning'
  if (['waiting', 'pending', 'device-wait', 'catchup', 'normal-wait'].includes(status)) return 'waiting'
  if (['unconfigured', 'setup-missing'].includes(status)) return 'unconfigured'
  if (['online', 'ready', 'running', 'idle', 'polling', 'sent', 'healthy', 'completed', 'recovered'].includes(status)) return 'healthy'
  return 'unknown'
}
const worst = (...states) => priority.find(level => states.includes(level)) ?? 'unknown'
const byImpact = (a, b) => priority.indexOf(a.level) - priority.indexOf(b.level) || b.items.length - a.items.length
const time = value => new Date(value).toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'medium' })
const confirmed = value => Number.isFinite(value) && Number.isFinite(new Date(value).getTime())
  ? t('Last confirmed {time}', { time: time(value) }) : t('Not yet confirmed')
const stopped = item => item.stop || item.status === 'stopped' || item.ranges.some(job => job.decision === 'stop')
const active = item => !stopped(item) && !['success', 'failed', 'rejected'].includes(item.status)
const unresolved = job => !['exited', 'cancelled'].includes(job.state)
const pendingStop = item => item.stop?.pending || item.stop?.state === 'stopping'
  || item.ranges.some(job => job.decision === 'stop' && unresolved(job))
const awaitingCheck = item => active(item) || pendingStop(item) || !stopped(item) && ['pending', 'unknown', 'dropped'].includes(item.delivery?.state)
const usesDevice = (item, device) => !item.deviceChanged && item.environmentKind !== 'local' && item.environmentId === device.id
const affected = item => pendingStop(item) || active(item) && item.status !== 'waiting' && (item.ranges.some(unresolved)
  || !item.ranges.length && !['waiting', 'routing'].includes(item.status) && (item.status !== 'accepted' || !!item.generation))
const roleWork = (role, work) => work.filter(item => {
  if (!active(item) || role === 'main') return false
  if (role === 'router') return item.status === 'routing' || item.status === 'accepted' && !item.generation
  return !!item.ticketId && (!!item.generation || item.status === 'waiting')
})
const modelWork = (role, work) => roleWork(role, work).filter(item => !['waiting', 'blocked'].includes(item.status)
  && !item.ranges.some(job => job.decision === 'hold' && unresolved(job)))
const findings = { loop: 'Repeated attempts', 'no-progress': 'No progress', deviation: 'Off course', duplicate: 'Duplicate execution',
  unknown: 'Needs verification', 'normal-wait': 'Normal wait', 'budget-exhausted': 'Budget exhausted' }

export function healthIndicator(runtime, main) {
  if (runtime?.connection && runtime.connection !== 'online') return t(signs[runtime.connection] ?? 'Not observable')
  if (runtime?.issue === 'storage') return `${t('Persistence')} · ${t('Unavailable')}`
  const data = runtime?.snapshot
  if (main?.state === 'degraded' && (runtime?.issue || !data?.models?.some(item => item.role === 'main' && item.state === 'unavailable'))) {
    return t('Main needs attention')
  }
  if (!data || runtime.issue || Date.now() - data.checkedAt >= healthMaxAge) return null
  if (data.devices?.some(device => device.state === 'offline' && data.work.some(item => usesDevice(item, device) && affected(item)))) {
    return t('Device offline')
  }
  const model = data.models?.find(item => item.state === 'unavailable'
    && (item.role === 'main' || modelWork(item.role, data.work).length))
  if (model) return `${t('{role} model', { role: roleName(model.role) })} · ${t('Unavailable')}`
  return null
}

function jobState(job) {
  if (job.decision === 'stop') return t(unresolved(job) ? 'Stop requested' : 'Stopped')
  if (job.decision === 'hold' && unresolved(job)) return t('On hold')
  if (job.state === 'unknown') return t('Check the original job')
  if (job.state === 'exited') return t('Result received')
  if (job.state === 'cancelled') return t('Cancelled')
  return t(job.attached ? 'Tracking original job' : 'Needs verification')
}

function workState(item) {
  if (item.stop?.pending) return t('Stop requested · waiting for device')
  if (pendingStop(item)) return t('Stop requested')
  if (item.stop?.confirmed === false) return t('Stopped · cancellation confirmation is unavailable.')
  if (stopped(item)) return t('Stopped')
  if (item.deviceChanged) return t('Check the original job')
  if (item.status === 'waiting') return t('Waiting for a person')
  if (item.status === 'blocked' && item.environmentKind === 'remote') return t('Waiting for a device')
  const job = item.ranges.find(range => range.decision === 'hold' && unresolved(range))
    ?? item.ranges.find(range => range.state === 'unknown')
    ?? item.ranges.find(range => unresolved(range) && !range.attached)
    ?? item.ranges.find(unresolved) ?? item.ranges[0]
  return job ? jobState(job) : workStatusCopy(item.status)
}

function roleStatus(role, work, data) {
  if (role === 'main') return data.main.state
  if (work.some(item => item.status === 'blocked' && item.environmentKind !== 'remote')) return 'blocked'
  if (work.some(item => item.status === 'unknown')) return 'unknown'
  if (work.some(item => item.status === 'waiting')) return 'waiting'
  if (work.some(item => item.status === 'blocked')) return 'device-wait'
  if (work.some(item => item.status === 'running' || item.status === 'routing')) return 'running'
  if (work.length) return 'pending'
  return data.cursor ? 'partial' : 'idle'
}

function deliveryText(state) {
  if (state === 'unknown') return t('Delivery outcome unknown')
  if (state === 'pending') return t('Waiting for delivery')
  return t(signs[state] ?? 'Not observable')
}

function workDestination(item, id, readOnly) {
  if (id === 'delivery' || id.startsWith('channel:') && item.delivery && item.delivery.state !== 'sent') {
    return { section: 'delivery', label: t('Delivery review') }
  }
  if (!stopped(item) && item.status === 'waiting') return { section: 'question', label: t('Review the question') }
  if (!readOnly && item.ticketId && (id.startsWith('device:') || id === 'device' || id === 'supervision')) {
    return { section: 'control', label: t('Work controls') }
  }
  return { label: t('Work details') }
}

function affectedWork(row, openWork, readOnly, partial) {
  const { id, items, level } = row
  if (!items.length) {
    if (!['failed', 'warning', 'waiting'].includes(level)) return null
    return h('span', { className: 'bt-health-more' },
      partial ? t('No affected work on the loaded pages.') : t('No affected work in this conversation.'))
  }
  const label = t(level === 'healthy' ? 'Related work' : 'Affected work')
  return h('div', { className: 'bt-health-related' },
    h('strong', null, label, ' · ', items.length),
    h('ul', { className: 'bt-health-work', 'aria-label': label }, items.map(item => {
      const status = id === 'delivery' ? deliveryText(item.delivery.state)
        : id === 'supervision' && !stopped(item) ? t(findings[item.inspection.finding]) : workState(item)
      const ranges = id.startsWith('device:') || ['client', 'host', 'device'].includes(id) ? item.ranges : []
      const destination = workDestination(item, id, readOnly)
      return h('li', { key: item.id }, h('button', { type: 'button', 'data-health-work': item.id, disabled: !openWork,
        onClick: event => openWork(item.id, event.currentTarget, destination.section) },
      h('span', { title: item.title }, item.title || item.id), h('span', null, status),
      h('span', { className: 'bt-health-job' }, t('Work item ID'), ' ', item.id),
      ...ranges.map(job => h('span', { key: job.id, className: 'bt-health-job' },
        `${t('Job ID')} ${job.id} · ${confirmed(job.verifiedAt)}`,
        ranges.length > 1 && !stopped(item) && !item.deviceChanged ? ` · ${jobState(job)}` : '',
        Number.isInteger(job.attempts) ? ` · ${t('Attempts')} ${job.attempts}` : '')),
      openWork ? h('span', { className: 'bt-health-destination' }, destination.label, h(ChevronRightIcon)) : null))
    })))
}

function fact(id, name, status, source, at, next, items = []) {
  const label = id === 'delivery' ? deliveryText(status) : t(signs[status] ?? 'Not observable')
  const level = levelOf(status)
  return { id, name, status, label, source, at, next, items,
    level: level === 'healthy' && !Number.isFinite(at) ? 'unknown' : level }
}

function roleFacts(data, settings, recheck) {
  return ROLE_IDS.map(role => {
    const related = roleWork(role, data.work)
    const source = role === 'main' ? t('Main activity') : role === 'router' ? t('Routing receipts') : t('Assignments')
    const activity = fact(role, roleName(role), roleStatus(role, related, data), source,
      role === 'main' ? data.main.confirmedAt : data.checkedAt,
      settings('roles', t('Roles')) ?? recheck, related)
    const model = data.models.find(item => item.role === role)
    const status = model?.state ?? 'unobservable'
    const configuration = fact('model:' + role, t('{role} model', { role: roleName(role) }), status,
      t('Model catalog'), model?.confirmedAt, settings('models', t('Models')) ?? recheck,
      ['unavailable', 'unconfigured'].includes(status) ? modelWork(role, data.work) : [])
    // The catalog checks configuration only. It cannot establish live model reachability.
    const level = status === 'configured' && Number.isFinite(model.confirmedAt)
      ? activity.level : worst(activity.level, configuration.level)
    const lead = level === activity.level ? activity : configuration
    return { ...lead, id: role, name: roleName(role), level, details: [activity, configuration],
      label: [activity.label, configuration.label].join(' · ') }
  })
}

function deviceFacts(data, settings, recheck, cached) {
  const { devices, work } = data
  const policy = settings('execution', t('Execution policy')) ?? recheck
  const rows = devices.map(device => {
    const related = work.filter(item => usesDevice(item, device) && (affected(item)
      || device.state !== 'offline' && (stopped(item) || item.status !== 'waiting' && item.ranges.length)))
    const next = !cached && device.state === 'offline'
      ? t('Reconnect the device. The Host checks the original job automatically.') : policy
    const row = fact('device:' + device.id, device.label, device.state, t('Paired device probe'), device.confirmedAt, next, related)
    const waiting = related.filter(item => pendingStop(item) || active(item) && (item.status === 'blocked'
      || device.state === 'offline' && affected(item)))
    const unknown = related.some(item => active(item) && item.ranges.some(job => job.state === 'unknown'))
    if (waiting.length) {
      row.level = worst(row.level, 'waiting')
      row.label += ' · ' + t('Waiting for a device') + ' (' + waiting.length + ')'
    } else if (unknown) {
      row.level = worst(row.level, 'unknown')
      row.label += ' · ' + t('Check the original job')
    }
    return row
  })
  const unpaired = work.filter(item => item.environmentKind === 'remote'
    && !devices.some(device => usesDevice(item, device)) && (affected(item) || stopped(item)))
  if (!devices.length || unpaired.length) {
    rows.push(fact('device', t('Paired devices'), unpaired.length ? 'unobservable' : 'unconfigured',
      t('Device registry'), data.checkedAt, policy, unpaired))
  }
  return rows
}

function deliveryFacts(data, settings, recheck) {
  const rows = data.channels.map(channel => {
    const im = channel.kind === 'im'
    return fact('channel:' + channel.kind, channel.kind === 'github' ? 'GitHub' : im ? t('IM') : t('Feishu'),
      channel.state, t('Channel receiver'), channel.confirmedAt,
      settings(im ? 'im' : 'connectors', im ? t('IM') : t('Connectors')) ?? recheck,
      data.work.filter(item => item.channel === channel.kind && awaitingCheck(item)))
  })
  const order = ['dropped', 'unknown', 'pending']
  const receipts = data.work.filter(item => !stopped(item) && item.delivery && item.delivery.state !== 'sent')
    .sort((a, b) => order.indexOf(a.delivery.state) - order.indexOf(b.delivery.state))
  const status = receipts[0]?.delivery.state ?? (data.cursor ? 'partial' : data.work.some(item => item.delivery) ? 'sent' : 'idle')
  const delivery = fact('delivery', t('Delivery'), status, t('Delivery receipts'), data.checkedAt, recheck, receipts)
  if (receipts.length) {
    delivery.label = order.flatMap(state => {
      const count = receipts.filter(item => item.delivery.state === state).length
      return count ? [deliveryText(state) + ' (' + count + ')'] : []
    }).join(' · ') || delivery.label
  }
  return [delivery, ...rows]
}

function supervisionFacts(data, next) {
  const items = data.work.filter(item => item.inspection && Object.hasOwn(findings, item.inspection.finding) && awaitingCheck(item))
    .sort((a, b) => priority.indexOf(levelOf(a.inspection.finding)) - priority.indexOf(levelOf(b.inspection.finding)))
  const inspection = fact('supervision', t('Semantic inspection'), data.supervision.state, t('Inspection history'),
    data.supervision.confirmedAt, next, items)
  const finding = items.find(item => !stopped(item))?.inspection
  if (finding) {
    const level = levelOf(finding.finding)
    if (worst(inspection.level, level) === level) {
      inspection.level = level
      inspection.label = t(findings[finding.finding])
      inspection.at = finding.at
    }
  }
  return [inspection, fact('watchdog', t('Watchdog'), data.watchdog.state, t('Host probe'), data.watchdog.confirmedAt, next)]
}

function healthCard(id, title, icon, rows, cached, partial) {
  const ordered = rows.sort(byImpact)
  const lead = ordered[0]
  let lastLevel = lead?.level ?? 'unknown'
  if (partial && ['healthy', 'unconfigured'].includes(lastLevel)) lastLevel = 'unknown'
  if (id === 'roles' && lastLevel === 'healthy') lastLevel = 'unknown'
  return { id, title, icon, rows: ordered, lead, level: cached ? 'unknown' : lastLevel, lastLevel, cached, partial }
}

function HealthCard({ card, openWork, readOnly, expanded, incomplete }) {
  const { id, title, icon, rows, lead, level, cached, partial } = card
  const [open, setOpen] = useState(expanded)
  const detailsId = useId()
  const visible = id === 'devices' ? rows.slice(0, 3) : rows
  const detail = row => h('div', { className: 'bt-health-row', key: row.id, 'data-health-id': row.id,
    'data-health-state': cached ? 'unobservable' : row.status },
    h('div', { className: 'bt-health-label' }, h('strong', null, row.name),
      h('span', { className: 'bt-health-sign', 'data-level': cached ? 'unknown' : row.level },
        cached ? t('Last known · {status}', { status: row.label }) : row.label)),
    h('div', { className: 'bt-health-source' }, h('span', null, row.source), h('span', null, confirmed(row.at))),
    h('div', { className: 'bt-health-action' }, row.next), affectedWork(row, openWork, readOnly, incomplete))
  return h('section', { 'data-health-card': id, 'data-health-level': level, 'aria-label': title, className: 'bt-health-card' },
    h('h2', null, h('button', { type: 'button', className: 'bt-health-toggle', 'data-health-toggle': id,
      disabled: !rows.length, 'aria-expanded': open, 'aria-controls': detailsId, onClick: () => setOpen(!open) },
    h('span', { className: 'bt-health-heading' }, h(icon), h('strong', null, title), rows.length ? h(ChevronDownIcon, {}) : null),
    h('span', { className: 'bt-health-badge', 'data-level': level },
      cached && lead ? t('Last known · {status}', { status: t(levels[card.lastLevel]) }) : t(levels[level])),
    ...visible.map(row => h('span', { className: 'bt-health-fact', key: row.id, 'data-health-fact': row.id },
      h('span', null, row.name), h('span', { 'data-level': cached ? 'unknown' : row.level }, row.label))),
    rows.length > visible.length ? h('span', { className: 'bt-health-more' }, t('{count} more devices', { count: rows.length - visible.length })) : null,
    id === 'roles' && lead ? h('span', { className: 'bt-health-more' }, t('Live model reachability unknown')) : null,
    partial ? h('span', { 'data-level': 'warning' }, t('Partial coverage')) : null,
    h('span', { className: 'bt-health-meta' }, lead ? h('span', null, lead.source) : null, h('span', null, confirmed(lead?.at))))),
    h('div', { id: detailsId, 'data-health-details': id, hidden: !open }, rows.flatMap(row => row.details ?? [row]).map(detail)))
}

function HealthSummary({ cards, data, message, cached }) {
  const counts = Object.fromEntries(priority.map(level => [level, cards.filter(card => card.level === level).length]))
  const overall = worst(...cards.map(card => card.level))
  return h('div', { className: 'bt-health-summary', role: 'status', 'data-health-overall': overall },
    h('div', { className: 'bt-health-counts' }, h('strong', { 'data-level': overall }, t(levels[overall])),
      ...priority.map(level => h('span', { key: level, className: 'bt-health-sign', 'data-health-count': level,
        'data-level': counts[level] ? level : undefined }, t(levels[level]), ' ', h('b', null, counts[level])))),
    data ? h('div', { className: 'bt-health-scope' }, h('span', null, t('Host {instance} · Main {conversation}',
      { instance: data.instanceId, conversation: data.conversationId })),
    h('span', { 'data-level': data.cursor ? 'warning' : undefined },
      t(data.cursor ? 'Partial coverage · Work items loaded {count}' : 'All work in this conversation · {count}', { count: data.work.length })),
    h('span', null, t('Last checked {time}', { time: time(data.checkedAt) }))) : null,
    message ? h('div', { 'data-level': cached ? 'warning' : undefined }, message) : null)
}

function useExpired(checkedAt) {
  const [expiredAt, setExpiredAt] = useState(null)
  useEffect(() => {
    if (!Number.isFinite(checkedAt)) return
    const delay = checkedAt + healthMaxAge - Date.now()
    if (delay <= 0) return
    const timer = setTimeout(() => setExpiredAt(checkedAt), delay)
    return () => clearTimeout(timer)
  }, [checkedAt])
  return Number.isFinite(checkedAt) && (expiredAt === checkedAt || Date.now() - checkedAt >= healthMaxAge)
}

function rememberHealthPosition(position, trigger) {
  const page = trigger.closest('.bt-runtime-health')
  const toggles = page.querySelectorAll('[data-health-toggle][aria-expanded=true]')
  position.returnTo = {
    expanded: Array.from(toggles, button => button.dataset.healthToggle),
    card: trigger.closest('[data-health-card]').dataset.healthCard,
    row: trigger.closest('[data-health-id]').dataset.healthId,
    work: trigger.dataset.healthWork, settings: trigger.dataset.healthSettings,
    scrollTop: page.scrollTop, offset: trigger.getBoundingClientRect().top - page.getBoundingClientRect().top,
  }
}

function restoreHealthPosition(title, saved) {
  if (!saved) return title.focus({ preventScroll: true })
  const page = title.closest('.bt-runtime-health')
  const row = [...page.querySelectorAll('[data-health-id]')].find(node => node.dataset.healthId === saved.row)
  const trigger = Array.from(row?.querySelectorAll('button:enabled') ?? []).find(button => saved.work
    ? button.dataset.healthWork === saved.work : button.dataset.healthSettings === saved.settings)
  const fallback = [...page.querySelectorAll('[data-health-toggle]:enabled')].find(button => button.dataset.healthToggle === saved.card)
  page.scrollTop = saved.scrollTop
  if (trigger) page.scrollTop += trigger.getBoundingClientRect().top - page.getBoundingClientRect().top - saved.offset
  const target = trigger ?? fallback ?? title
  target.focus({ preventScroll: true })
  if (!trigger) target.scrollIntoView?.({ block: 'nearest' })
}

export function HealthWorkReturn({ target, position, details, onReturn }) {
  const page = useSyncExternalStore(position.page.subscribe, position.page.getSnapshot)
  const back = useRef(null)
  const handled = useRef(false)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    if (handled.current || page === target.previousPage || page.loading || page.error || !page.items) return
    const item = page.items.find(row => row.id === target.id)
    const list = back.current.closest('.bt-workbench-panel')
    const button = [...list.querySelectorAll('.bt-work-results [data-open-work]')].find(node => node.dataset.openWork === target.id)
    if (!item || !button || item.mainId && item.mainId !== target.mainId
      || item.conversationId && item.conversationId !== target.conversationId || target.ticketId && target.ticketId !== item.ticketId
      || target.ticketVersion && item.directionVersion !== target.ticketVersion) {
      handled.current = true
      setMissing(true)
      return
    }
    handled.current = true
    setMissing(false)
    if (target.section === 'question') {
      const question = button.closest('[data-work-item-id]').querySelector('.bt-question-header')
      if (question) {
        question.focus({ preventScroll: true })
        question.scrollIntoView?.({ block: 'nearest' })
        return
      }
    }
    details.open(button, { ...item, workItemId: item.id, section: target.section === 'question' ? undefined : target.section }, position)
  }, [page, target, position, details])
  return h('div', { className: 'bt-health-return' },
    h('button', { type: 'button', className: 'bt-soft', ref: back, onClick: onReturn }, h(ChevronLeftIcon), t('Back to runtime health')),
    missing ? h('span', { role: 'status' }, t('Work changed. Refresh to check the latest direction.')) : null)
}

export function RuntimeHealth({ runtime, connection, desktop, instanceId, conversationId, mainId, monitor,
  openWork, openSettings, openConnection, position: initialPosition }) {
  const [position] = useState(() => initialPosition ?? {})
  const remote = Boolean(connection?.connected)
  const allowed = !remote || connection.capabilities?.includes('read') && (!connection.instanceId || connection.instanceId === instanceId)
  const readOnly = remote && !connection.capabilities?.includes('command')
  const snapshot = runtime?.snapshot
  const data = allowed && snapshot?.instanceId === instanceId && (!conversationId || snapshot?.conversationId === conversationId)
    && (!mainId || snapshot?.mainId === mainId) ? snapshot : null
  const state = runtime?.connection ?? 'unobservable'
  const offline = ['offline', 'unreachable', 'bridge'].includes(state)
  const expired = useExpired(data?.checkedAt)
  const cached = state !== 'online' || !!runtime?.issue || expired
  const work = data?.work ?? []
  const title = useRef(null)
  const [saved] = useState(() => position.returnTo)
  useLayoutEffect(() => {
    position.returnTo = null
    restoreHealthPosition(title.current, saved)
  }, [position, saved])
  useEffect(() => {
    if (allowed) void monitor.read()
  }, [instanceId, monitor, allowed])
  const action = (label, click) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: click }, label)
  const refresh = () => { void monitor.read() }
  const settings = (target, label) => openSettings && !remote && !cached
    ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'data-health-settings': target, onClick: event => {
      rememberHealthPosition(position, event.currentTarget)
      openSettings(target, { trigger: event.currentTarget })
    } }, label) : null
  const visitWork = data && !cached && openWork ? (id, trigger, section) => {
    rememberHealthPosition(position, trigger)
    openWork(id, section)
  } : null
  const check = h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: runtime?.loading || state === 'offline',
    onClick: refresh }, t('Refresh'))
  const recheck = offline ? t('Reconnect to verify') : check
  if (!allowed) return h('div', { className: 'bt-runtime-health' }, h('h1', { tabIndex: -1, ref: title }, t('Runtime health')),
    h('p', { role: 'status' }, t('Access denied.')))
  const clientState = ['offline', 'bridge', 'unobservable'].includes(state) ? state : 'online'
  const hostState = state === 'offline' || state === 'bridge' || expired && state === 'online' ? 'unobservable' : state
  const connectionAction = desktop ? action(connection?.connected ? t('Connection details') : t('Connect to Host'), openConnection) : recheck
  const storage = data?.storage === 'postgres' ? 'PostgreSQL' : data?.storage === 'sqlite' ? 'SQLite' : null
  const connectionFacts = [
    fact('client', t('Client'), clientState, desktop ? t('Desktop client') : t('Web client'),
      runtime?.lastContact ?? data?.checkedAt, clientState === 'offline' ? t('Check your network') : connectionAction,
      clientState !== 'online' ? work.filter(awaitingCheck) : []),
    fact('host', connection?.connected ? t('Remote Host') : t('Product Host'), hostState,
      instanceId ?? t('Host connection'), data?.hostAt ?? runtime?.lastContact, state === 'unreachable' ? check : recheck,
      ['unreachable', 'catchup'].includes(hostState) ? work.filter(awaitingCheck) : []),
    fact('storage', t('Persistence'), runtime?.issue === 'storage' ? 'unavailable' : storage && !cached ? 'ready' : 'unobservable',
      storage ?? t('Host storage'), data?.checkedAt, settings('status', t('Status')) ?? recheck,
      runtime?.issue === 'storage' ? work.filter(awaitingCheck) : []),
  ]
  const partial = Boolean(data?.cursor)
  const cards = [
    healthCard('connection', t('Connection and storage'), PlugIcon, connectionFacts, false, false),
    healthCard('roles', t('Roles and models'), PeopleIcon,
      data ? roleFacts(data, settings, cached ? recheck : t('Ask the Host operator')) : [], cached, partial),
    healthCard('devices', t('Execution devices'), TerminalIcon, data ? deviceFacts(data, settings, recheck, cached) : [], cached, partial),
    healthCard('delivery', t('Message channels and delivery'), ChatsIcon, data ? deliveryFacts(data, settings, recheck) : [], cached, partial),
    healthCard('supervision', t('Supervision and watchdog'), GaugeIcon,
      data ? supervisionFacts(data, settings('supervision', t('Open supervision')) ?? recheck) : [], cached, partial),
  ]
  const message = state === 'catchup' ? t('Catching up on original jobs and receipts…')
    : offline ? t(signs[state]) : runtime?.issue === 'unavailable' ? t('This Host does not provide runtime health.')
      : runtime?.issue ? t('Could not refresh runtime health.') : !data ? t('Loading…') : ''
  const snapshotTime = offline && data ? t('Offline snapshot from {time}', { time: time(data.checkedAt) }) : ''
  const freshness = expired || runtime?.issue === 'stale' && data ? t('Out of date') : ''
  const lifecycle = desktop && !connection?.connected
    ? t('Closing this window keeps the desktop Host running. Quitting the app stops it.')
    : t('An independent Host can continue after you disconnect while its process, storage and required devices are available.')
  return h('div', { className: 'bt-runtime-health' }, h('div', { className: 'bt-health-inner' },
    h('div', { className: 'bt-health-header' }, h('h1', { tabIndex: -1, ref: title }, t('Runtime health')),
      h('button', { type: 'button', className: 'bt-soft', disabled: runtime?.loading || state === 'offline', onClick: refresh },
        t(runtime?.loading ? 'Checking…' : 'Refresh'))),
    readOnly ? h('p', { className: 'bt-health-note' }, t('Read-only connection')) : null,
    h(HealthSummary, { cards, data, cached, message: [message, snapshotTime, freshness].filter(Boolean).join(' · ') }),
    h('div', { className: 'bt-health-grid' }, cards.map(card => h(HealthCard, { key: card.id, card, openWork: visitWork,
      readOnly, incomplete: partial, expanded: saved?.expanded.includes(card.id) ?? false }))),
    h('p', { className: 'bt-health-note' }, lifecycle),
    desktop && !connection?.connected ? h('p', { className: 'bt-health-note' },
      t('An independent Host can continue after you disconnect while its process, storage and required devices are available.')) : null,
    data?.cursor ? h('button', { type: 'button', className: 'bt-soft', disabled: cached || runtime.loading,
      onClick: () => { void monitor.read(true) } }, t('Load more work')) : null))
}

export function HealthButton({ label, open }) {
  return h('button', { type: 'button', className: 'bt-health-button', 'aria-label': `${label} · ${t('Runtime health')}`,
    title: label, onClick: open }, h(PlugIcon), h('span', null, label))
}

export const RUNTIME_HEALTH_CSS = `
.bt-runtime-health{min-height:0;flex:1;overflow:auto;container-type:inline-size;scrollbar-gutter:stable;overscroll-behavior:contain}
.bt-health-inner{max-width:1120px;margin-inline:auto;padding:24px 28px 48px;line-height:1.5;overflow-wrap:anywhere;color:var(--bt-ink)}
.bt-health-header,.bt-health-label,.bt-health-button,.bt-health-heading{display:flex;align-items:center;gap:10px}
.bt-health-header{justify-content:space-between}
.bt-health-header h1{margin:0;font-size:20px;line-height:28px;font-weight:600;outline:none}
.bt-health-summary,.bt-health-note{font-size:13px;line-height:20px;color:var(--bt-ink-2);margin:8px 0 0}
.bt-health-summary{display:grid;gap:6px;font-variant-numeric:tabular-nums}
.bt-health-counts,.bt-health-scope{display:flex;align-items:baseline;gap:4px 16px;flex-wrap:wrap}
.bt-health-counts strong{font-size:16px;font-weight:600}
.bt-health-counts b{font-size:14px;font-weight:600}
.bt-health-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin:20px 0 16px}
.bt-health-grid:has(.bt-health-toggle[aria-expanded=true]){align-items:start}
.bt-health-card{display:flex;flex-direction:column;background:var(--bt-card);border:1px solid var(--bt-line-2);border-radius:var(--bt-radius-card);min-width:0}
.bt-health-card[data-health-card=delivery]{grid-column:span 2}
.bt-health-card h2{display:flex;flex:1;margin:0;font-size:13px;font-weight:400}
.bt-health-toggle{display:flex;flex-direction:column;gap:6px;align-items:stretch;width:100%;min-width:0;padding:16px 18px;cursor:pointer;text-align:start;font:inherit;overflow-wrap:anywhere;color:inherit;background:transparent;border:0;border-radius:var(--bt-radius-card)}
.bt-health-toggle:disabled{cursor:default}
.bt-health-toggle:hover:enabled{background:var(--bt-hover)}
.bt-health-heading{font-size:15px;line-height:22px;gap:8px}
.bt-health-heading strong{flex:1;font-weight:600}
.bt-health-heading svg{flex:none;color:var(--bt-ink-2)}
.bt-health-heading svg:first-child{width:18px;height:18px;color:var(--bt-accent-text)}
.bt-health-toggle[aria-expanded=true] .bt-health-heading svg:last-child{transform:rotate(180deg)}
.bt-health-badge{display:flex;align-items:center;align-self:flex-start;gap:6px;font-weight:550;font-size:13px;border-radius:12px;background:color-mix(in srgb,currentColor 9%,transparent);margin:4px 0 6px;padding:2px 9px}
.bt-health-fact{display:flex;align-items:baseline;justify-content:space-between;gap:4px 12px}
.bt-health-fact span:last-child{text-align:end}
.bt-health-more,.bt-health-meta{font-size:12px;line-height:18px;color:var(--bt-ink-2)}
.bt-health-meta{display:flex;flex-wrap:wrap;gap:0 12px;justify-content:space-between;margin-top:auto;padding-top:8px;font-variant-numeric:tabular-nums}
.bt-health-row{display:grid;gap:6px;align-items:center;padding:12px 16px;border-top:1px solid var(--bt-line)}
.bt-health-label{flex-wrap:wrap;gap:4px 10px;font-size:14px}
.bt-health-label strong{font-weight:550}
.bt-health-sign,.bt-health-source,.bt-health-action{color:var(--bt-ink-2);font-size:12px;line-height:18px}
.bt-health-sign{display:inline-flex;gap:5px;align-items:center}
.bt-health-sign:before,.bt-health-badge:before{content:'';flex:none;width:6px;height:6px;border-radius:50%;background:currentColor}
.bt-runtime-health [data-level=healthy]{color:var(--bt-green)}
.bt-runtime-health [data-level=warning],.bt-runtime-health [data-level=waiting]{color:var(--bt-warn)}
.bt-runtime-health [data-level=failed]{color:var(--bt-danger)}
.bt-runtime-health [data-level=unknown]{color:var(--bt-ink-2)}
.bt-runtime-health [data-level=unconfigured]{color:var(--bt-ink-2)}
.bt-runtime-health [data-level=unconfigured]:before{box-sizing:border-box;background:transparent;border:1px solid currentColor}
.bt-health-source{display:flex;flex-direction:column;font-variant-numeric:tabular-nums}
.bt-health-return{display:flex;gap:12px;align-items:center;padding:8px 16px;font-size:13px;color:var(--bt-ink-2)}
.bt-health-related{display:grid;gap:6px;font-size:12px;color:var(--bt-ink-2)}
.bt-health-related strong{font-weight:550}
.bt-health-work{grid-column:1/-1;list-style:none;padding:0;margin:0;display:grid;gap:4px}
.bt-health-work button,.bt-health-button{font:inherit;cursor:pointer;min-height:32px;border:0;border-radius:var(--bt-radius-input);color:var(--bt-accent-text);background:transparent}
.bt-health-work button{display:flex;width:100%;justify-content:space-between;align-items:center;gap:4px 10px;flex-wrap:wrap;background:var(--bt-surface-soft);padding:8px 10px;text-align:start;font-size:13px;color:var(--bt-ink);overflow-wrap:anywhere}
.bt-health-work button span:not(:first-child){color:var(--bt-ink-2);font-size:12px}
.bt-health-work button .bt-health-destination:last-child{display:inline-flex;align-items:center;gap:4px;color:var(--bt-accent-text)}
.bt-health-work button:disabled{cursor:default}
.bt-health-job{flex-basis:100%;font-variant-numeric:tabular-nums}
.bt-health-button{min-width:32px;max-width:180px;gap:6px;padding:4px 8px;-webkit-app-region:no-drag}
.bt-health-button svg{width:16px;height:16px;flex:none}
.bt-health-button span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-health-work button:enabled:hover,.bt-health-button:hover{background:var(--bt-hover)}
.bt-runtime-health button:focus-visible,.bt-health-button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
@container (max-width:920px){
  .bt-health-inner{padding:16px 20px 32px}
  .bt-health-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
  .bt-health-card[data-health-card=delivery]{grid-column:auto}
  .bt-health-card[data-health-card=supervision]{grid-column:1/-1}
}
@container (max-width:600px){
  .bt-health-inner{padding:16px}
  .bt-health-grid{grid-template-columns:minmax(0,1fr)}
}
`
