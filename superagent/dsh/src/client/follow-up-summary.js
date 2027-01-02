import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import { AutomationWorkLink } from './automation-work.js'
import { dateLocale, t } from './i18n.js'
import { roleName } from './roles.js'
import { ProactiveReview } from './product-proactive.js'
import { proactiveModeLabel } from './proactive.js'

const execution = { success: 'Work complete', 'ready-report': 'Ready for acceptance', ready: 'Ready for acceptance',
  stopped: 'Stopped work', stopping: 'Stopping…', failed: 'Work failed', 'worker-failed': 'Work failed', 'worker-idle': 'Work failed',
  'waiting-human': 'Waiting for an answer', 'environment-waiting': 'Waiting for an execution environment',
  'worker-running': 'Running work', 'worker-background': 'Waiting for background work', running: 'Running work',
  draft: 'Running work', pending: 'Pending', ended: 'Ended', paused: 'Paused', idle: 'Worker idle' }
const occurrences = { delegated: 'Delegated to Main', accepted: 'Accepted by work', pending: 'Pending delivery',
  waiting: 'Waiting for revalidation', blocked: 'Blocked work', cancelled: 'Cancelled', missed: 'Missed', failed: 'Delivery failed' }
const preparations = { running: 'Preparing', observed: 'Would prepare', prepared: 'Ready for review', silent: 'Ended quietly',
  suppressed: 'No longer current', 'budget-exhausted': 'Waiting for budget', failed: 'Preparation failed', stopped: 'Stopped',
  waiting: 'Waiting for revalidation' }

function timestamp(value, zone = 'UTC') {
  if (!Number.isFinite(value)) return t('Time unavailable')
  try {
    return new Date(value).toLocaleString(dateLocale(), { timeZone: zone, dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' }) + ' ' + zone
  } catch { return t('Time unavailable') }
}

function sameWork(detail, work) {
  return !detail || work?.ticketId === detail.ticketId && (!work.workBriefId || work.workBriefId === detail.workBriefId)
    && (!work.workItemId || work.workItemId === detail.workItemId)
}

async function readSchedules(read, family, detail) {
  const [list, source] = await Promise.all([read(family + '-list'), read(family + '-source-read')])
  const rows = []
  for (const item of list.items) {
    const rule = await read(family + '-read', { ruleId: item.ruleId })
    if (rule.ruleId !== item.ruleId || !Array.isArray(rule.occurrences)) throw new Error('Schedule unavailable')
    const latest = rule.occurrences.filter(run => (!run.ruleId || run.ruleId === rule.ruleId)
      && (!detail || run.ticketIds?.includes(detail.ticketId) && (!run.workBriefId || run.workBriefId === detail.workBriefId)))
      .sort((a, b) => b.dueAt - a.dueAt)[0]
    if (!latest && !sameWork(detail, rule.target)) continue
    rows.push({ family, rule, latest, enabled: source.enabled })
  }
  return { rows, source }
}

function matchesSource(rule, sourceInstanceId, scheduled = false) {
  const sources = rule.match.sourceInstanceIds
  if (!sourceInstanceId || (scheduled || rule.mode === 'execute') && sources?.length !== 1) return false
  return sources === undefined || sources.includes(sourceInstanceId)
}

async function readEvents(read, detail) {
  const snapshot = await read('proactive-rules')
  const rules = new Map(snapshot.rules.map(rule => [rule.id, rule]))
  const latest = new Map()
  const seen = new Set()
  let before
  // The Host pages by creation time, newest first. An old revision can arrive after a matching run.
  while (latest.size < rules.size) {
    const page = await read('proactive-list', before ? { before } : {})
    for (const run of page.items) {
      const rule = rules.get(run.ruleId)
      if (!rule || run.ruleRevision !== snapshot.revision || !sameWork(detail, run.work)
        || !matchesSource(rule, run.sourceInstanceId, !!run.scheduleActorId)) continue
      const current = latest.get(run.ruleId)
      if (!current || run.createdAt > current.createdAt || run.createdAt === current.createdAt && run.id.localeCompare(current.id) > 0) {
        latest.set(run.ruleId, run)
      }
    }
    before = page.before
    if (!before) break
    if (seen.has(before)) throw new Error('Run history unavailable')
    seen.add(before)
  }
  return { snapshot, latest }
}

async function readSummary(call, instanceId, detail, signal) {
  async function read(endpoint, fields) {
    signal.throwIfAborted()
    const value = await call(endpoint, { instanceId, ...fields }, signal)
    signal.throwIfAborted()
    if (!value || value.instanceId && value.instanceId !== instanceId) throw new Error('Follow-up unavailable')
    return value
  }
  const [calendar, tasks, events, pauses, budgets, supervision] = await Promise.all([
    readSchedules(read, 'schedule', detail), readSchedules(read, 'scheduled-task', detail), readEvents(read, detail),
    read('execution-pause-list'), read('usage-budget-list'), read('supervision', detail && { ticketId: detail.ticketId }),
  ])
  const { snapshot, latest } = events
  const rules = snapshot.rules.filter(rule => !detail || latest.has(rule.id))
  return { schedules: [...calendar.rows, ...tasks.rows], scheduleSources: { schedule: calendar.source, 'scheduled-task': tasks.source },
    rules, latest, snapshot, pauses, budgets, supervision }
}

function impact(data, ticketIds, ruleId) {
  const work = data.pauses.work?.filter(item => ticketIds.includes(item.ticketId)) ?? []
  const labels = []
  if (work.some(item => item.manualStop)) labels.push(t('Manual stop'))
  if (work.some(item => item.pausedBy?.length || item.scheduledPause)
    || ruleId && data.pauses.schedules?.some(item => item.ruleId === ruleId && item.pausedBy?.length)) labels.push(t('Paused'))
  if (data.budgets.background?.some(item => ticketIds.includes(item.ticketId) && ['limit', 'price', 'capacity'].includes(item.reason))) {
    labels.push(t('Waiting for budget'))
  }
  return labels.join(' · ')
}

function RuleLink({ navigate, page, id }) {
  if (!navigate) return null
  return h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: event => navigate(page, {
    trigger: event.currentTarget, fromPalette: true, control: 'follow-' + encodeURIComponent(id),
  }) }, t('View rule'))
}

function Schedule({ item, data, navigate, onViewWork }) {
  const { rule, latest, family, enabled } = item
  const tickets = latest?.ticketIds?.length ? latest.ticketIds : rule.target.ticketId ? [rule.target.ticketId] : []
  const owner = rule.target.kind === 'main' ? roleName('main') : rule.target.kind === 'work' ? roleName('worker') : t('Proactive preparation')
  const prior = latest?.executionStatus ? execution[latest.executionStatus] : occurrences[latest?.status]
  const next = rule.status === 'cancelled' ? t('Cancelled') : rule.status === 'completed' ? t('Finished')
    : !enabled ? t('Paused') : timestamp(rule.nextAt, rule.timezone)
  const context = impact(data, tickets, rule.ruleId)
  return h('article', { 'data-follow-rule': rule.ruleId },
    h('strong', null, rule.title, ' · ', owner),
    h('p', null, t('Latest run'), ' · ', latest ? timestamp(latest.dueAt, rule.timezone) + ' · ' + t(prior ?? 'Work result unknown')
      : t(rule.historyTruncated ? 'Occurrence history unavailable.' : 'Not triggered yet')),
    h('p', null, t('Next check'), ' · ', next, context && ' · ' + context),
    h('div', { className: 'bt-actions' },
      h(RuleLink, { navigate, page: family === 'schedule' ? 'calendar' : 'scheduled-tasks', id: rule.ruleId }),
      tickets.length ? tickets.map(ticketId => h(AutomationWorkLink, { key: ticketId, ticketId, workBriefId: latest?.workBriefId, onViewWork }))
        : h(AutomationWorkLink, { workBriefId: latest?.workBriefId, onViewWork })))
}

function canStop(run) {
  if (!run?.id || !['running', 'prepared', 'waiting', 'budget-exhausted'].includes(run.state)) return false
  if (run.state === 'budget-exhausted' && !run.budgetWait) return false
  if (!run.work) return true
  return run.work.control?.canStop === true && (!run.work.ticketId || !!execution[run.work.stage])
    && !['ready', 'ready-report', 'ended', 'success', 'stopping', 'stopped'].includes(run.work.stage)
}

function runAddress(run) {
  return JSON.stringify([run.id, run.eventId, run.sourceInstanceId, run.ruleId, run.ruleRevision, run.state,
    run.work?.ticketId, run.work?.assignment?.id, run.work?.assignment?.generation])
}

function ConfirmChange({ actions, label, confirm, target, consequence, change }) {
  const [review, setReview] = useState(null)
  if (actions.readOnly) return null
  if (review !== actions.data) return h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: actions.busy,
    onClick: () => setReview(actions.data) }, t(label))
  return h('div', { role: 'group', 'aria-label': t(confirm) },
    h('p', null, t(label), ' · ', target), h('p', null, t(consequence)),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: actions.busy,
      onClick: () => setReview(null) }, t('Cancel')),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: actions.busy,
      onClick: () => { setReview(null); void actions.run(change) } }, t(confirm)))
}

function EventRule({ rule, data, navigate, onViewWork, instanceId, call, actions }) {
  const run = data.latest.get(rule.id)
  const [review, setReview] = useState(null)
  const { snapshot } = data
  const paused = !rule.enabled || snapshot.control.paused
  const target = run?.work
  const state = target?.stage ? execution[target.stage] : preparations[run?.state]
  const trigger = [...(rule.match.sourceInstanceIds ?? []), ...rule.match.actorKinds, ...rule.match.addressing, rule.match.textPattern]
    .filter(Boolean).join(' · ')
  const context = impact(data, target?.ticketId ? [target.ticketId] : [])
  const knownSource = snapshot.sources.some(source => matchesSource(rule, source.sourceInstanceId, source.kind === 'schedule'))
  const canChange = Number.isSafeInteger(snapshot.revision) && typeof rule.enabled === 'boolean' && (rule.enabled || knownSource)
  const stoppable = canStop(run) && snapshot.sources.some(source => source.sourceInstanceId === run.sourceInstanceId)
  return h('article', { 'data-follow-rule': rule.id },
    h('strong', null, rule.name, ' · ', proactiveModeLabel(rule.mode)),
    h('p', null, t('Latest run'), ' · ', run ? timestamp(run.createdAt) + ' · ' + t(state ?? 'Work result unknown') : t('Not triggered yet'),
      run?.summary && ' · ' + run.summary, context && ' · ' + context),
    h('p', null, t('Next matching event'), ' · ', paused && t('Paused') + ' · ', trigger),
    !knownSource && h('p', null, t('Source unavailable. Check the rule before resuming.')),
    run && !stoppable && !actions.readOnly && h('p', null, t('This run cannot be stopped in its current state.')),
    h('div', { className: 'bt-actions' },
      h(RuleLink, { navigate, page: 'preparations', id: rule.id }),
      canChange && h(ConfirmChange, { actions, label: rule.enabled ? 'Disable rule' : 'Enable rule',
        confirm: rule.enabled ? 'Confirm disable' : 'Confirm enable', target: rule.name + ' · ' + trigger,
        consequence: 'Saving creates a new rule set. Active preparations and reviews across all rules expire. Linked work may stop.',
        change: { endpoint: 'proactive-save', fields: { expectedRevision: snapshot.revision,
          rules: snapshot.rules.map(item => item.id === rule.id ? { ...item, enabled: !rule.enabled } : item) },
        matches: fresh => fresh.snapshot.revision === snapshot.revision + 1
          && fresh.snapshot.rules.some(item => item.id === rule.id && item.enabled === !rule.enabled) } }),
      stoppable && h(ConfirmChange, { actions, label: 'Stop this run', confirm: 'Confirm stop',
        target: [rule.name, timestamp(run.createdAt), target?.ticketId ?? run.eventId].join(' · '),
        consequence: 'Stop this preparation and request cancellation of its linked work. Future triggers stay enabled by the current rule.',
        change: { endpoint: 'proactive-stop', fields: { runId: run.id, reason: 'Stopped by the user.' }, run,
          matches: fresh => fresh.latest.get(rule.id)?.id === run.id && fresh.latest.get(rule.id).state === 'stopped' } }),
      run && h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'aria-expanded': review === run.id,
        onClick: () => setReview(review === run.id ? null : run.id) }, t('Review preparation')),
      h(AutomationWorkLink, { onViewWork, ticketId: target?.ticketId, workBriefId: target?.workBriefId })),
    run && review === run.id && h(ProactiveReview, { key: run.id, instanceId, runId: run.id, call, remote: true, canStop: false, onViewWork }))
}

function SourceControl({ page, actions }) {
  const { data } = actions
  const preparation = page === 'preparations'
  const source = preparation ? data.snapshot.control : data.scheduleSources[page]
  const enabled = preparation ? source.paused === false : source.enabled
  const names = preparation ? data.snapshot.rules.filter(rule => rule.enabled).map(rule => rule.name)
    : data.schedules.filter(item => item.family === page && item.rule.status === 'active').map(item => item.rule.title)
  if (!names.length && enabled) return null
  const label = t(preparation ? 'Proactive preparation' : page === 'schedule' ? 'Calendar' : 'Scheduled tasks')
  const available = Number.isSafeInteger(source.revision) && typeof (preparation ? source.paused : source.enabled) === 'boolean'
  const consequence = preparation
    ? enabled ? 'Pause all event rules. Active and queued preparations are cancelled. Linked work may stop.'
      : 'New matching events can trigger enabled rules. Stopped runs stay stopped.'
    : enabled ? 'Pause all future deliveries from this source. Existing work continues. Pending reviews may expire.'
      : 'Resume all schedules from this source. The latest eligible delivery may run. Completed work is not repeated.'
  const change = preparation ? { endpoint: 'proactive-pause', fields: { paused: enabled, expectedRevision: source.revision },
    matches: fresh => fresh.snapshot.control.paused === enabled && fresh.snapshot.control.revision === source.revision + 1 }
    : { endpoint: page + '-source-set', fields: { enabled: !enabled, expectedRevision: source.revision },
      matches: fresh => fresh.scheduleSources[page].enabled === !enabled && fresh.scheduleSources[page].revision === source.revision + 1 }
  return h('article', { 'data-follow-control': page }, h('strong', null, label, ' · ',
    t(!available ? 'Status unconfirmed' : enabled ? 'Active' : 'Paused')),
  available && h(ConfirmChange, { actions, label: enabled ? 'Pause future checks' : 'Resume future checks',
    confirm: enabled ? 'Confirm pause' : 'Confirm resume', target: [label, ...names].join(' · '), consequence, change }))
}

function Inspection({ supervision, detail }) {
  const last = supervision.run?.last
  const status = { completed: 'Inspection complete', partial: 'Partial inspection', failed: 'Inspection failed',
    'budget-exhausted': 'Inspection budget exhausted' }
  const observation = detail && supervision.observation?.history?.slice().sort((a, b) => b.at - a.at)[0]
  return h('article', null, h('strong', null, t('Supervision')),
    h('p', null, t('Semantic inspection'), ' · ', last ? timestamp(last.at) + ' · ' + t(status[last.status] ?? 'Status unconfirmed') : t('Not triggered yet')),
    observation && h('p', null, timestamp(observation.at), ' · ', observation.finding),
    h('p', null, t('Next check'), ' · ', t('Time unavailable')))
}

const accessErrors = new Set(['INSTANCE_NOT_AUTHORIZED', 'CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED',
  'SOURCE_NOT_AUTHORIZED', 'HTTP_401', 'HTTP_403'])

export function FollowUpSummary({ instanceId, detail, call, onViewWork, navigate, onRevoked, onChanged, onWorkControl, readOnly = true }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const request = useRef(null)
  const write = useRef(null)
  const pending = useRef(null)
  const { ticketId, workBriefId, workItemId } = detail ?? {}
  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new window.AbortController()
    request.current = controller
    try {
      const work = ticketId ? { ticketId, workBriefId, workItemId } : undefined
      const result = await readSummary(call, instanceId, work, controller.signal)
      if (controller.signal.aborted) return
      setData(result)
      setError(false)
      return result
    } catch (failure) {
      if (controller.signal.aborted) return
      controller.abort()
      if (accessErrors.has(failure.code)) onRevoked?.(failure)
      setData(null)
      setError(true)
    }
  }, [call, instanceId, ticketId, workBriefId, workItemId, onRevoked])
  useEffect(() => {
    // The work panel polls with a fresh detail object even while a command is in flight.
    pending.current = null
    setBusy(false)
    setFeedback('')
    setData(null)
    const refresh = () => { if (!write.current) void load() }
    refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      request.current?.abort()
      write.current?.abort()
      write.current = null
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [load, readOnly])

  async function run({ endpoint, fields, run: selected, matches }) {
    if (write.current || readOnly || !data) return
    const controller = new window.AbortController()
    write.current = controller
    request.current?.abort()
    setBusy(true)
    setFeedback('')
    const key = JSON.stringify([instanceId, endpoint, fields])
    if (pending.current?.key !== key) pending.current = { key, commandId: selected ? 'stop-preparation:' + selected.id : crypto.randomUUID() }
    const commandId = pending.current.commandId
    let conflict = false
    try {
      if (selected) {
        const current = await call('proactive-read', { instanceId, runId: selected.id }, controller.signal)
        conflict = !canStop(current) || runAddress(current) !== runAddress(selected)
      }
      if (!conflict && !controller.signal.aborted) await call(endpoint, { instanceId, commandId, ...fields }, controller.signal)
    } catch (failure) {
      if (controller.signal.aborted) return
      if (accessErrors.has(failure.code)) {
        setData(null)
        setError(true)
        setBusy(false)
        write.current = null
        onRevoked?.(failure)
        return
      }
      conflict = failure.code === 'CONFIG_REVISION_CONFLICT'
    }
    if (controller.signal.aborted) return
    const fresh = await load()
    if (controller.signal.aborted) return
    const confirmed = fresh && matches(fresh)
    if (confirmed || conflict) pending.current = null
    setFeedback(conflict ? 'Follow-up changed elsewhere. Review its current state.'
      : confirmed ? 'Follow-up updated.' : 'The command result is unverified. Check the latest state before trying again.')
    write.current = null
    setBusy(false)
    onChanged?.()
  }

  const actions = { data, run, busy, readOnly: readOnly || !!data?.pauses.truncated }

  return h('section', { 'data-follow-ups': '', className: 'bt-follow-ups', 'aria-label': t('Follow-up summary') },
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: () => { void load() } }, t(error ? 'Retry' : 'Refresh')),
    readOnly && h('span', null, ' · ', t('Read-only')),
    feedback && h('p', { role: 'status' }, t(feedback)),
    error && h('p', { role: 'alert' }, t('Follow-up history unavailable.')),
    !data && !error && h('p', { role: 'status' }, t('Loading…')),
    data?.pauses.truncated && h('p', { role: 'status' }, t('Some pause or budget information is unavailable.')),
    data?.schedules.map(item => h(Schedule, { key: item.family + ':' + item.rule.ruleId, item, data, navigate, onViewWork })),
    data?.rules.map(rule => h(EventRule, { key: rule.id, rule, data, navigate, onViewWork, instanceId, call, actions })),
    data && !detail && ['schedule', 'scheduled-task', 'preparations'].map(page => h(SourceControl, { key: page, page, actions })),
    data && detail && !actions.readOnly && onWorkControl && h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
      disabled: busy, onClick: onWorkControl }, t('Work controls')),
    data && h(Inspection, { supervision: data.supervision, detail }))
}

export const FOLLOW_UP_CSS = `
.bt-follow-ups{min-width:0;max-width:100%;padding:8px 0;overflow-wrap:anywhere;color:var(--bt-ink)}
.bt-follow-ups article{padding:12px 0;border-top:1px solid var(--bt-line)}
.bt-follow-ups p{margin:4px 0;font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-follow-ups .bt-actions{display:flex;gap:6px;flex-wrap:wrap}
.bt-follow-ups .bt-soft{font-size:var(--bt-font-small);white-space:normal}
.bt-follow-ups .bt-soft:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
`
