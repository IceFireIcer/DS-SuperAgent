import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { dateLocale, t } from './i18n.js'
import { roleName } from './roles.js'
import { workStatusCopy } from './work-feedback.js'

export { WORK_TIMELINE_CSS } from './work-timeline-styles.js'

const labels = {
  'main-turn': 'Main turn', routing: 'Routing work', update: 'Router update', assignment: 'Worker assignment',
  execution: 'Worker execution', queue: 'Waiting for a slot', input: 'Waiting for input', device: 'Waiting for a device',
  dependency: 'Waiting for a dependency', external: 'Waiting for an external result', delegation: 'Work delegated',
  accepted: 'Accepted by Router', rejected: 'Work declined', direction: 'Direction changed', compression: 'Context compressed',
  handoff: 'Session handoff', migration: 'Device handoff', validation: 'Validation', report: 'Report received',
  failure: 'Worker failed', 'plan-revision': 'Plan revised',
  'delivery-queued': 'Delivery queued', delivered: 'Delivered', 'delivery-unknown': 'Delivery unconfirmed', 'delivery-failed': 'Delivery failed',
}
const results = { passed: 'Validation passed', failed: 'Validation failed', unknown: 'Validation unconfirmed', cancelled: 'Validation cancelled' }
const changes = { retain: 'Result retained', pause: 'Branch paused', recheck: 'Recheck required', reassign: 'Reassigned' }
const invalidations = { 'direction-changed': 'Direction changed since this result', 'environment-changed': 'Environment changed since this result' }
const sections = { direction: 'direction', migration: 'migration', device: 'migration', validation: 'resultReview', report: 'resultReview',
  input: 'control', 'delivery-queued': 'delivery', delivered: 'delivery', 'delivery-unknown': 'delivery', 'delivery-failed': 'delivery' }
const positions = new WeakMap()
const noSelection = { subscribe: () => () => {}, getSnapshot: () => null }
const known = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
const eventName = event => t(results[event.outcome] ?? labels[event.kind])
const statusOf = row => row.status === 'paused' ? t('Paused') : workStatusCopy(row.status)
const address = row => ({ conversationId: row.conversationId, mainId: row.mainId, workBriefId: row.workBriefId,
  workItemId: row.id, ...(row.ticketId ? { ticketId: row.ticketId } : {}) })

function eventTime(event, format) {
  if (event.type === 'point') return known(event.at) ? format(event.at) : t('Time unknown')
  const from = known(event.start) ? format(event.start) : t('Start unknown')
  const to = known(event.end) ? format(event.end) : event.ongoing ? t('In progress') : t('End unknown')
  return `${from} → ${to}`
}

function description(event, row, format) {
  return [roleName(event.role), row.goal, eventName(event), eventTime(event, format), event.historical && t('Historical event'),
    event.directionVersion && t('Direction v{version}', { version: event.directionVersion }),
    event.decision?.revision && t('Plan v{version}', { version: event.decision.revision }),
    event.decision?.action && t(changes[event.decision.action]),
    event.decision && (event.decision.reason || t('Reason unavailable')),
    event.checkpoint?.invalidatedBy && t(invalidations[event.checkpoint.invalidatedBy] ?? 'Evidence no longer current'),
    event.generation !== undefined && t('Generation {generation}', { generation: event.generation }),
    t(row.history ? 'Historical status · {status}' : 'Current status · {status}', { status: statusOf(row) })].filter(Boolean).join(' · ')
}

// The common scale only uses known boundaries. Unknown instants have their own column, outside the time scale.
export function timelineLayout(events, observedAt) {
  const spans = events.map(event => {
    if (event.type === 'point') return { event, from: event.at, to: event.at }
    const to = event.ongoing && known(event.start) && observedAt >= event.start ? observedAt : event.end
    return { event, from: event.start ?? to, to: to ?? event.start }
  })
  const times = spans.flatMap(span => [span.from, span.to]).filter(known)
  const min = times.length ? Math.min(...times) : 0
  const max = times.length ? Math.max(...times) : 0
  const ticks = times.length && min === max ? [min] : Array.from({ length: times.length ? 5 : 0 },
    (_, index) => Math.round(min + (max - min) * index / 4))
  const x = value => max === min ? 0 : 100 * (value - min) / (max - min)
  const lanes = new Map()
  const untimed = spans.some(span => !known(span.from))
  for (const { event, from, to } of spans) {
    const key = JSON.stringify([event.role, event.workItemId])
    if (!lanes.has(key)) lanes.set(key, { key, role: event.role, id: event.workItemId, marks: [], ends: [] })
    const lane = lanes.get(key)
    const left = known(from) ? x(from) : 125
    const width = known(to) && known(from) ? Math.max(0, x(to) - left) : 0
    // Each label has room at the minimum plot width, including simultaneous point events.
    let track = lane.ends.findIndex(end => end <= left)
    if (track < 0) track = lane.ends.length
    lane.ends[track] = left + Math.max(24, width + 1)
    lane.marks.push({ event, left, width, track })
  }
  return { lanes, ticks: [...new Set(ticks)].map(at => ({ at, left: x(at) })), untimed }
}

function Plot({ page, rows, action, selected, format }) {
  const { lanes, ticks, untimed } = timelineLayout(page.items, page.observedAt)
  const ordered = ['main', 'router', 'worker'].flatMap(role => [...rows.keys()].map(id => lanes.get(JSON.stringify([role, id]))).filter(Boolean))
  const tickFormat = new Intl.DateTimeFormat(dateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    second: '2-digit', ...(ticks.length > 1 && ticks[1].at - ticks[0].at < 1000 ? { fractionalSecondDigits: 3 } : {}) })
  return h('div', { className: 'bt-timeline-plot', 'data-untimed': untimed },
    h('div', { className: 'bt-timeline-axis', 'aria-hidden': true },
      h('div', { className: 'bt-timeline-key' }, t('Role and work')),
      h('div', { className: 'bt-timeline-track' }, ticks.map(tick => h('span', { key: tick.at, title: format(tick.at),
        style: { left: `${tick.left}%` } }, tickFormat.format(tick.at))),
      untimed ? h('span', { style: { left: '125%' } }, t('Time unknown')) : null)),
    ordered.map(({ role, id, key, marks, ends }) => {
      const row = rows.get(id)
      return h('section', { className: 'bt-timeline-lane', key, 'data-role': role, 'data-selected': selected === id,
        'aria-label': `${roleName(role)} · ${row.goal}` },
      h('div', { className: 'bt-timeline-key', title: row.goal }, h('strong', null, roleName(role)), h('span', null, row.goal),
        h('small', null, statusOf(row))),
      h('div', { className: 'bt-timeline-track', style: { minHeight: `${ends.length * 42 + 12}px` } },
        ticks.map(tick => h('i', { key: tick.at, 'aria-hidden': true, style: { left: `${tick.left}%` } })),
        marks.map(({ event, left, width, track }) => h('button', { ...action(event), key: event.id,
          className: 'bt-timeline-mark', 'data-type': event.type, 'data-ongoing': event.ongoing,
          style: { left: `${left}%`, width: `${Math.max(width, 22)}%`, '--span': `${Math.min(100, width / 0.22)}%`, top: `${track * 42 + 6}px` } },
        h('span', null, eventName(event)), h('small', null, eventTime(event, format))))))
    }))
}

function Sequence({ page, rows, action, format }) {
  return h('ol', { className: 'bt-timeline-sequence', start: page.start + 1 }, page.items.map(event => {
    const row = rows.get(event.workItemId)
    return h('li', { key: event.id }, h('button', { ...action(event), 'data-role': event.role },
      h('span', null, h('strong', null, roleName(event.role)), ' · ', row.goal),
      h('span', null, eventName(event), event.historical ? ` · ${t('Historical event')}` : ''),
      h('span', null, eventTime(event, format)), h('small', null, t(row.history ? 'Historical status · {status}' : 'Current status · {status}', { status: statusOf(row) }))))
  }))
}

function remembered(position, key) {
  const prior = positions.get(position)
  if (prior?.key === key) return prior
  return { key, mode: 'chart', top: 0, left: 0 }
}

function updateScroll(node, memory) {
  memory.top = node.scrollTop
  memory.left = node.scrollLeft
}

function restoreFocus(frame, id) {
  const button = [...frame.querySelectorAll('[data-timeline-event]')].find(node => node.dataset.timelineEvent === id)
  button?.focus({ preventScroll: true })
  button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}

function TimelinePage({ items, position, instanceId, call, details, revoke, onEvidence, onCheckpoint, identity, frozenPage }) {
  const [memory] = useState(() => remembered(position, identity))
  const [mode, setMode] = useState(memory.mode)
  const [page, setPage] = useState(frozenPage ?? null)
  const [error, setError] = useState('')
  const [request, setRequest] = useState({})
  const [focused, setFocused] = useState(memory.event)
  const frame = useRef(null)
  const callbacks = useRef({ call, revoke })
  const selectedSource = details?.selected ?? noSelection
  const selected = useSyncExternalStore(selectedSource.subscribe, selectedSource.getSnapshot)
  useLayoutEffect(() => { callbacks.current = { call, revoke } })
  useLayoutEffect(() => {
    if (position) positions.set(position, memory)
    if (frozenPage) { setPage(frozenPage); return }
    const controller = new AbortController()
    const { signal } = controller
    const payload = { instanceId, items: items.map(address), limit: 50 }
    const after = memory.after
    const focusEvent = memory.event
    async function load() {
      const allowed = new Set(items.map(item => item.id))
      const fetchPage = async query => {
        const result = await callbacks.current.call('work-timeline', { ...payload, ...query }, signal)
        signal.throwIfAborted()
        if (!Array.isArray(result?.items) || !Array.isArray(result.work)) throw new Error('Unsupported timeline')
        if (result.items.some(event => !allowed.has(event.workItemId) || !Object.hasOwn(labels, event.kind))) throw new Error('Invalid timeline')
        return result
      }
      let next
      try {
        next = await fetchPage(after ? { after } : focusEvent ? { focusEvent } : {})
      } catch (failure) {
        if (failure.code !== 'INVALID_INPUT' || !after || signal.aborted) throw failure
        next = await fetchPage(focusEvent ? { focusEvent } : {})
      }
      if (signal.aborted) return
      if (focusEvent && !next.items.some(event => event.id === focusEvent) && after && !memory.paging) {
        const anchored = await fetchPage({ focusEvent })
        if (signal.aborted) return
        if (anchored.items.some(event => event.id === focusEvent)) next = anchored
      }
      memory.after = next.anchor
      memory.restore = memory.paging || frame.current?.contains(document.activeElement)
      if (memory.paging) {
        memory.event = memory.paging === 'previous' ? next.items.at(-1)?.id : next.items[0]?.id
        memory.paging = null
        memory.top = memory.left = 0
      } else if (!next.items.some(event => event.id === memory.event)) memory.event = undefined
      setFocused(memory.event)
      setError('')
      setPage(next)
    }
    void load().catch(failure => {
      if (signal.aborted) return
      setPage(null)
      memory.paging = null
      memory.after = undefined
      if (callbacks.current.revoke?.(failure) || ['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED',
        'SOURCE_NOT_AUTHORIZED', 'HTTP_401', 'HTTP_403'].includes(failure.code)) {
        positions.delete(position)
        setError('Access denied.')
      } else {
        setError(['UNAVAILABLE', 'UNSUPPORTED', 'UNKNOWN_ENDPOINT', 'HTTP_404'].includes(failure.code)
          || /unsupported|unknown (?:product )?(?:request|endpoint)/iu.test(failure.message)
          ? 'This Host does not provide a work timeline.' : 'Could not load the timeline. Refresh Work and try again.')
      }
    })
    return () => controller.abort()
  }, [instanceId, items, position, memory, request, frozenPage])

  useLayoutEffect(() => {
    if (!page || !frame.current) return
    frame.current.scrollTop = memory.top
    frame.current.scrollLeft = memory.left
    if (memory.restore && memory.event) restoreFocus(frame.current, memory.event)
    memory.restore = false
  }, [page, mode, memory])

  if (error) return h('div', { role: 'alert', className: 'bt-main-error' }, t(error), error !== 'Access denied.'
    ? h('button', { type: 'button', className: 'bt-soft', onClick: () => { setError(''); setRequest({}) } }, t('Retry')) : null)
  if (!page) return h('p', { role: 'status' }, t('Loading…'))
  const states = new Map(page.work.map(row => [row.id, row]))
  const rows = new Map(items.map(row => [row.id, { ...row, ...states.get(row.id) }]))
  const format = new Intl.DateTimeFormat(dateLocale(), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit',
    minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 }).format
  const current = page.items.find(event => event.id === focused) ?? page.items.find(event => event.workItemId === selected) ?? page.items[0]
  function changePage(direction) {
    const cursor = direction === 'previous' ? page.previous : page.cursor
    if (!cursor || memory.paging) return
    memory.paging = direction
    memory.after = cursor
    setRequest({})
  }
  function move(event, key) {
    if (key.altKey || key.metaKey || key.ctrlKey || key.shiftKey) return
    const index = page.items.indexOf(event)
    const target = { ArrowLeft: index - 1, ArrowUp: index - 1, ArrowRight: index + 1, ArrowDown: index + 1,
      Home: 0, End: page.items.length - 1 }[key.key]
    if (!Number.isInteger(target)) return
    key.preventDefault()
    if (page.items[target]) restoreFocus(frame.current, page.items[target].id)
    else changePage(target < 0 ? 'previous' : 'next')
  }
  function action(event) {
    const row = rows.get(event.workItemId)
    const label = description(event, row, format)
    const remember = () => { memory.event = event.id; setFocused(event.id) }
    return { type: 'button', title: label, 'aria-label': label, tabIndex: current === event ? 0 : -1,
      'data-open-work': row.id, 'data-work-item-id': row.id, 'data-timeline-event': event.id, 'data-historical': event.historical,
      'data-event-kind': event.kind,
      'aria-current': selected === row.id && current === event ? 'true' : undefined,
      onFocus: remember, onKeyDown: key => move(event, key), onClick: click => {
        remember()
        updateScroll(frame.current, memory)
        const item = { ...row, workItemId: row.id }
        const node = click.currentTarget
        details?.open(node, item, position)
        const opened = details?.selection?.getSnapshot()
        if (opened?.pinned && opened.target?.workItemId !== row.id) return
        const section = sections[event.kind]
        if (section && opened?.target?.workItemId === row.id && opened.section !== section) details.showSection(section)
        onEvidence?.({ item, event, node, section, position })
      } }
  }
  function switchMode(next) {
    if (mode === next) return
    memory.mode = next
    memory.event = current?.id
    memory.restore = true
    memory.top = memory.left = 0
    setMode(next)
  }
  const button = { type: 'button', className: 'bt-soft bt-soft-sm' }
  return h('section', { className: 'bt-timeline', 'aria-label': t('Parallel timeline') },
    h('div', { className: 'bt-timeline-tools' },
      h('button', { ...button, 'aria-pressed': mode === 'chart', onClick: () => switchMode('chart') }, t('Time chart')),
      h('button', { ...button, 'aria-pressed': mode === 'list', onClick: () => switchMode('list') }, t('Event list')),
      h('span', { role: 'status' }, page.total ? t('Events {first}–{last} of {total}', {
        first: page.start + 1, last: page.start + page.items.length, total: page.total }) : t('No timeline events')),
      h('button', { ...button, disabled: !page.previous, onClick: () => changePage('previous') }, t('Earlier events')),
      h('button', { ...button, disabled: !page.cursor, onClick: () => changePage('next') }, t('Later events'))),
    page.partial ? h('p', { role: 'status' }, t('Some history exceeds the timeline reading limit.')) : null,
    h('div', { className: 'bt-timeline-scroll', ref: frame, onScroll: e => updateScroll(e.currentTarget, memory) },
      h(mode === 'chart' ? Plot : Sequence, { page, rows, action, selected, format })),
    current ? h('p', { className: 'bt-timeline-reading' }, description(current, rows.get(current.workItemId), format),
      onCheckpoint && current.checkpoint ? h('button', { ...button, 'data-open-checkpoint': current.checkpoint.id,
        onClick: () => onCheckpoint(current) }, t('Open checkpoint {revision}', { revision: current.checkpoint.revision }))
        : onCheckpoint && ['report', 'failure', 'plan-revision'].includes(current.kind) ? ' · ' + t('Checkpoint unavailable') : null) : null)
}

export function WorkTimeline({ items, scopeKey, ...props }) {
  if (!items?.length) return null
  if (items.length > 50 || items.some(row => !row.workBriefId || !row.conversationId || !row.mainId || !row.id)) {
    return h('p', { role: 'status' }, t('This Host does not provide a work timeline.'))
  }
  const scope = scopeKey ?? props.details?.permissions?.().scope
  const identity = JSON.stringify([props.instanceId, scope, props.frozenPage?.version, items.map(row => JSON.stringify(address(row))).sort()])
  return h(TimelinePage, { key: identity, identity, items, ...props })
}
