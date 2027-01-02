import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'
import { ClockIcon, PlusIcon, TrashIcon } from './icons.js'
import { Segmented } from './motion.js'
import { SwitchRow } from './product-card.js'
import { EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { dateLocale, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { roleName } from './roles.js'
import { timingText } from './schedule-timing.js'
import { AutomationWorkLink, checkpointReasons } from './automation-work.js'
import { useSettingsEdit } from './settings-edits.js'

const pad = value => String(value).padStart(2, '0')
const nextHour = () => {
  const date = new Date(Date.now() + 3_600_000)
  date.setMinutes(0, 0, 0)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:00`
}
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const kinds = [['at', 'Once'], ['daily', 'Every day'], ['weekly', 'Every week'], ['every', 'Repeat']]
function whenText(rule) {
  const when = rule.when
  if (when.kind === 'at') return t('Once')
  return timingText({ kind: when.kind, everySeconds: when.minutes * 60, time: when.time, weekdays: when.weekdays })
}

function ScheduleTime({ at, zone, next = false }) {
  const value = new Date(at)
  if (!Number.isFinite(at) || !Number.isFinite(value.getTime())) return t('Unavailable')
  let time
  try {
    time = value.toLocaleString(dateLocale(), { timeZone: zone }) + ' · ' + (zone || localZone())
  } catch {
    time = value.toLocaleString(dateLocale(), { timeZone: 'UTC' }) + ' · UTC'
  }
  return h('time', { dateTime: value.toISOString() }, next ? t('Next: {time}', { time }) : time)
}

function occurrenceText(occurrence, zone) {
  const state = { delegated: 'Delegated to Main', accepted: 'Accepted by work', pending: 'Pending delivery',
    waiting: 'Waiting', blocked: 'Blocked', cancelled: 'Cancelled', missed: 'Missed', failed: 'Delivery failed' }[occurrence.status] ?? 'Unknown'
  const reason = { SCHEDULE_CANCELLED: 'This task was cancelled.', SCHEDULE_SOURCE_CLOSED: 'The schedule source is paused. Resume it to continue.',
    TICKET_STOPPED: 'This work is stopped. Resume it before scheduling more work.',
    SOURCE_NOT_AUTHORIZED: 'This schedule no longer has access to the work.',
    SOURCE_NOT_CURRENT: 'The source request is no longer current.' }[occurrence.reason] ?? 'This scheduled delivery could not complete. Check the work status.'
  return h(Fragment, null, h(ScheduleTime, { at: occurrence.dueAt, zone }), ' · ', t(state), occurrence.reason && ' · ' + t(reason))
}
function executionText(status) {
  const label = { stopped: 'Stopped work', 'waiting-human': 'Waiting for an answer', success: 'Work complete',
    failed: 'Work failed', unknown: 'Work result unknown', 'worker-idle': 'Work failed',
    'ready-report': 'Work complete', 'environment-waiting': 'Blocked work', running: 'Running work',
    'worker-running': 'Running work', paused: 'Paused', pending: 'Pending' }[status] ?? 'Work result unknown'
  return t(label)
}

function ScheduleImpact({ impact, ticketIds = [], ruleId, workBriefId }) {
  if (!impact) return null
  const { pauses, budgets } = impact
  const schedule = ruleId && pauses?.schedules?.find(row => row.ruleId === ruleId)
  const matches = item => ticketIds.includes(item.ticketId) || workBriefId && item.workBriefId === workBriefId
  const work = pauses?.work?.filter(matches) ?? []
  const labels = new Set()
  if (work.some(item => item.manualStop)) labels.add(t('Manual stop'))
  if (schedule?.pausedBy?.length || work.some(item => item.pausedBy?.length || item.scheduledPause)) labels.add(t('Paused'))
  for (const row of budgets?.background ?? []) {
    if (!matches(row)) continue
    labels.add([t(checkpointReasons[row.reason] ?? 'Waiting for revalidation'), row.budgetId, row.ticketId].filter(Boolean).join(' · '))
  }
  for (const budget of budgets?.budgets ?? []) {
    if (budget.level !== 'work' || !budget.targetId) continue
    const applies = ticketIds.includes(budget.targetId) || budget.targetId === workBriefId
      || work.some(item => [item.workItemId, item.ticketId, item.workBriefId].includes(budget.targetId))
    if (applies && Object.values(budget.remaining).includes(0)) labels.add(`${t('Budget exhausted')} · ${budget.id}`)
  }
  return labels.size ? h('span', { className: 'bt-set-hint' }, [...labels].join(' · ')) : null
}

function occurrenceHistory(occurrences, visibleOccurrences, loadEarlier, onViewWork, impact, zone) {
  if (!occurrences.length) return h('p', { className: 'bt-set-hint' }, t('No occurrences yet.'))
  const rows = visibleOccurrences.map(occurrence => {
    const tickets = occurrence.ticketIds?.map(ticketId => h('p', { key: ticketId, className: 'bt-set-hint' }, t('Ticket {id}', { id: ticketId })))
    const workButtons = occurrence.ticketIds?.length
      ? occurrence.ticketIds.map(ticketId => h(AutomationWorkLink, { key: `view:${ticketId}`, ticketId, workBriefId: occurrence.workBriefId, onViewWork }))
      : h(AutomationWorkLink, { workBriefId: occurrence.workBriefId, onViewWork })
    return h('div', { key: occurrence.dueAt, className: 'bt-product-schedule-occurrence' },
      h('p', { className: 'bt-task-prompt' }, occurrenceText(occurrence, zone)),
      occurrence.executionStatus ? h('p', { className: 'bt-task-prompt', role: 'status' }, executionText(occurrence.executionStatus)) : null,
      occurrence.workBriefId ? h('p', { className: 'bt-set-hint' }, t('Work brief {id}', { id: occurrence.workBriefId })) : null,
      h(ScheduleImpact, { impact, ticketIds: occurrence.ticketIds, workBriefId: occurrence.workBriefId }), tickets, workButtons)
  })
  const loadEarlierButton = occurrences.length > visibleOccurrences.length
    ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: loadEarlier }, t('Load earlier occurrences')) : null
  return h('details', { className: 'bt-product-schedule-history' },
    h('summary', null, t('Occurrence history ({count})', { count: occurrences.length })),
    h('div', { className: 'bt-product-schedule-history-list' }, rows), loadEarlierButton)
}

export function ProductScheduleSettings({ binding, works = [], call, onViewWork, onNavigate, readOnly, taskMode = false, followRevision }) {
  const family = taskMode ? 'scheduled-task' : 'schedule'
  const [rules, setRules] = useState(null)
  const [sourceEnabled, setSourceEnabled] = useState(null)
  const [impact, setImpact] = useState(null)
  const [details, setDetails] = useState({})
  const [historyCounts, setHistoryCounts] = useState({})
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [kind, setKind] = useState('daily')
  const [at, setAt] = useState(nextHour)
  const [time, setTime] = useState('09:00')
  const [weekdays, setWeekdays] = useState([1, 2, 3, 4, 5])
  const [minutes, setMinutes] = useState(60)
  const [targetId, setTargetId] = useState('main')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(null)
  const [error, setError] = useState('')
  const pending = useRef(null)
  const pendingSource = useRef(null)
  const request = useRef(0)
  const available = taskMode ? [] : works.filter(work => work.receipt?.status === 'accepted' && work.control?.ticketId)
  const refresh = async () => {
    const current = ++request.current
    const payload = { instanceId: binding.instanceId }
    try {
      const [list, source, pauses, budgets] = await Promise.all([
        call(`${family}-list`, payload), call(`${family}-source-read`, payload),
        onNavigate ? call('execution-pause-list', payload).catch(() => null) : null,
        onNavigate ? call('usage-budget-list', payload).catch(() => null) : null,
      ])
      if (current !== request.current) return
      const rows = await Promise.all(list.items.map(async rule => {
        try { return [rule.ruleId, await call(`${family}-read`, { instanceId: binding.instanceId, ruleId: rule.ruleId })] }
        catch { return [rule.ruleId, null] }
      }))
      if (current !== request.current) return
      setRules(list.items)
      setImpact(onNavigate ? { pauses, budgets } : null)
      setSourceEnabled(source.enabled)
      if (pendingSource.current?.enabled === source.enabled) pendingSource.current = null
      setDetails(Object.fromEntries(rows))
      setError('')
    } catch (failure) { if (current === request.current) setError(failure.message) }
  }
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => { void refresh() }, 15_000)
    return () => { request.current++; clearInterval(timer) }
  }, [binding.instanceId, family, call, followRevision])
  useEffect(() => {
    if (!confirming) return undefined
    const timer = setTimeout(() => setConfirming(null), 3_000)
    return () => clearTimeout(timer)
  }, [confirming])

  const submit = async event => {
    event?.preventDefault()
    if (busy || readOnly || !title.trim() || !text.trim() || kind === 'weekly' && !weekdays.length) return false
    const work = available.find(item => item.brief.workItemId === targetId)
    const target = targetId === 'main' ? { kind: 'main' } : work
      ? { kind: 'work', workItemId: work.brief.workItemId, ticketId: work.control.ticketId } : null
    const when = kind === 'at' ? { kind, at: new Date(at).getTime() }
      : kind === 'every' ? { kind, minutes: Number(minutes) }
        : kind === 'weekly' ? { kind, time, weekdays } : { kind, time }
    if (!target || kind === 'at' && (!Number.isFinite(when.at) || when.at <= Date.now())) {
      setError(t(kind === 'at' ? 'Pick a time in the future' : 'Choose an authorized work item.'))
      return
    }
    const request = { instanceId: binding.instanceId, title, text, timezone: localZone(), when, ...(taskMode ? {} : { target }) }
    const fingerprint = JSON.stringify(request)
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, commandId: crypto.randomUUID() }
    setBusy(true); setError('')
    try {
      await call(`${family}-create`, { ...request, commandId: pending.current.commandId })
      pending.current = null
      setAdding(false); setTitle(''); setText(''); setTargetId('main')
      await refresh()
      return true
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }
  useSettingsEdit({ dirty: adding && Boolean(title || text || !taskMode && targetId !== 'main'), saving: () => busy, save: submit })
  const cancel = async ruleId => {
    if (confirming !== ruleId) { setConfirming(ruleId); return }
    setBusy(true); setError('')
    try {
      await call(`${family}-cancel`, { instanceId: binding.instanceId, commandId: `cancel:${ruleId}`, ruleId })
      setConfirming(null)
      await refresh()
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }
  const setSource = async enabled => {
    if (busy || readOnly || sourceEnabled === null) return
    if (pendingSource.current?.enabled !== enabled) pendingSource.current = { enabled, commandId: crypto.randomUUID() }
    setBusy(true); setError('')
    try {
      await call(`${family}-source-set`, { instanceId: binding.instanceId, ...pendingSource.current })
      pendingSource.current = null
      setSourceEnabled(enabled)
      await refresh()
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  const today = new Date()
  return h('section', { className: 'bt-ps-content bt-product-schedules', 'aria-label': t(taskMode ? 'Scheduled tasks' : 'Calendar') },
    h('time', { className: 'bt-ps-description', dateTime: today.toISOString(), 'aria-current': 'date' },
      t('Today'), ' · ', today.toLocaleDateString(dateLocale(), { dateStyle: 'full' }), ' · ', localZone()),
    h(SectionCard, null, h(SwitchRow, { label: t('Schedule source'),
      hint: sourceEnabled === false ? t('Scheduled tasks are paused; existing work continues.')
        : t('Changes apply to future deliveries from this source.'),
      on: sourceEnabled === true, disabled: readOnly || busy || sourceEnabled === null, onChange: value => { void setSource(value) } })),
    h('div', { className: 'bt-actions' }, !readOnly ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm bt-with-icon',
      disabled: busy, onClick: () => setAdding(value => !value) }, h(PlusIcon), t('New task')) : null,
    onNavigate ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => onNavigate('execution-pauses') }, t('Execution pauses')) : null,
    onNavigate ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => onNavigate('usage-budgets') }, t('Usage budgets')) : null),
    impact && (!impact.pauses || !impact.budgets || impact.pauses.truncated)
      ? h(InlineNotice, { tone: 'warn' }, t('Some pause or budget information is unavailable.')) : null,
    adding && !readOnly ? h('form', { className: 'bt-set-card bt-task-form', onSubmit: submit },
      h(FieldRow, { label: t('Send to'), control: taskMode ? roleName('main') : h(MenuSelect, { className: 'bt-task-bot',
        value: targetId, onChange: setTargetId, disabled: busy, placeholder: t('Choose an authorized work item.'),
        options: [{ value: 'main', label: roleName('main') }, ...available.map(({ brief }) => ({
          value: brief.workItemId, label: brief.goal,
        }))] }) }),
      h(FieldRow, { label: t('Name'), control: h('input', { className: 'bt-bs-input', value: title, maxLength: 120, autoFocus: true,
        required: true, onChange: event => setTitle(event.target.value) }) }),
      h(FieldRow, { label: t('What to do'), layout: 'stack', control: h('textarea', { className: 'bt-bs-input bt-bs-area', value: text,
        maxLength: 32768, required: true, rows: 3, onChange: event => setText(event.target.value) }) }),
      h('div', { className: 'bt-set-row bt-bs-row bt-bs-stack' }, h('span', { className: 'bt-set-copy' }, t('When')),
        h(Segmented, { label: t('When'), value: kind }, kinds.map(([value, label]) => h('button', {
          key: value, type: 'button', 'aria-pressed': kind === value, onClick: () => setKind(value),
        }, t(label)))),
        h('div', { className: 'bt-task-when' },
          kind === 'at' ? h('input', { type: 'datetime-local', className: 'bt-input', value: at,
            'aria-label': t('Date and time'), onChange: event => setAt(event.target.value) }) : null,
          kind === 'daily' || kind === 'weekly' ? h('input', { type: 'time', className: 'bt-input bt-task-time', value: time,
            'aria-label': t('Time'), onChange: event => setTime(event.target.value) }) : null,
          kind === 'every' ? h(Fragment, null, h('span', null, t('Every')),
            h('input', { type: 'number', className: 'bt-input bt-task-count', value: minutes, min: 1, max: 525600,
              'aria-label': t('Minutes'), onChange: event => setMinutes(event.target.value) }), t('minutes')) : null,
          kind === 'weekly' ? h('div', { className: 'bt-task-days', role: 'group', 'aria-label': t('Days') },
            [1, 2, 3, 4, 5, 6, 7].map(day => h('button', { type: 'button', key: day, className: 'bt-task-day',
              'aria-pressed': weekdays.includes(day), onClick: () => setWeekdays(current => current.includes(day)
                ? current.filter(value => value !== day) : [...current, day].sort()),
            }, new Intl.DateTimeFormat(undefined, { weekday: 'narrow', timeZone: 'UTC' }).format(Date.UTC(2024, 0, day))))) : null)),
      h('p', { className: 'bt-main-status' }, `${t('Time zone')}: ${localZone()}`),
      h('div', { className: 'bt-set-row bt-task-foot' },
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setAdding(false) }, t('Cancel')),
        h('button', { type: 'submit', className: 'bt-send bt-soft-sm', disabled: busy || !title.trim() || !text.trim()
          || kind === 'weekly' && weekdays.length === 0 }, busy ? t('Creating…') : t('Create task')))) : null,
    error ? h(InlineNotice, { tone: 'danger', action: h('button', { type: 'button', disabled: busy, className: 'bt-soft', onClick: refresh }, t('Reload')) }, error) : null,
    !rules ? !error && h(InlineNotice, { tone: 'neutral' }, t('Loading…')) : rules.length === 0
      ? h(SectionCard, null, h(EmptyState, { title: t('No scheduled tasks yet.') }))
        : h(SectionCard, null, rules.map(rule => {
          const occurrences = [...(details[rule.ruleId]?.occurrences ?? [])].sort((left, right) => left.dueAt - right.dueAt)
          const last = occurrences.at(-1)
          const visibleCount = Math.min(occurrences.length, historyCounts[rule.ruleId] ?? 20)
          const visibleOccurrences = occurrences.slice(-visibleCount)
          const history = details[rule.ruleId] ? occurrenceHistory(occurrences, visibleOccurrences, () => setHistoryCounts(current => ({ ...current,
            [rule.ruleId]: Math.min(occurrences.length, (current[rule.ruleId] ?? 20) + 20) })), onViewWork, impact, rule.timezone)
            : h(InlineNotice, { tone: 'warn' }, t('Occurrence history unavailable.'))
          const work = available.find(item => item.brief.workItemId === rule.target.workItemId)
          const target = rule.target.kind === 'main' ? roleName('main') : rule.target.kind === 'proactive'
            ? t('Proactive preparation') : work?.brief.goal ?? rule.target.ticketId
          return h('div', { key: rule.ruleId, className: 'bt-set-row bt-task bt-product-schedule-row' },
            h(ClockIcon), h('span', { className: 'bt-set-copy' },
              h('strong', { className: 'bt-task-title', tabIndex: -1, 'data-settings-target': 'follow-' + encodeURIComponent(rule.ruleId) }, rule.title),
              h('span', { className: 'bt-set-hint' }, whenText(rule), ' · ', rule.timezone, ' · ', target),
              rule.status !== 'active' && rule.when.kind === 'at' ? h(ScheduleTime, { at: rule.when.at, zone: rule.timezone }) : null,
              h(ScheduleImpact, { impact, ruleId: rule.ruleId, ticketIds: rule.target.ticketId ? [rule.target.ticketId] : [] }),
              rule.target.ticketId && !last?.ticketIds?.includes(rule.target.ticketId)
                ? h(AutomationWorkLink, { onViewWork, ticketId: rule.target.ticketId }) : null,
              h('span', { className: 'bt-task-prompt' }, rule.text),
              last ? h('span', { className: 'bt-task-prompt', role: 'status',
                'data-error': ['failed', 'blocked', 'missed'].includes(last.status) || last.executionStatus === 'failed' || undefined },
                occurrenceText(last, rule.timezone),
                last.executionStatus ? ` · ${executionText(last.executionStatus)}` : null,
                h(ScheduleImpact, { impact, ticketIds: last.ticketIds, workBriefId: last.workBriefId }),
                onViewWork && last.ticketIds?.length ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
                  'aria-label': t('View work for Ticket {id}', { id: last.ticketIds[0] }),
                  onClick: () => onViewWork?.({ workBriefId: last.workBriefId, ticketIds: last.ticketIds }) }, t('View work'))
                  : onViewWork && last.workBriefId ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
                    'aria-label': t('View work brief {id}', { id: last.workBriefId }),
                    onClick: () => onViewWork?.({ workBriefId: last.workBriefId, ticketIds: [] }) }, t('View work')) : null) : null),
            rule.status === 'active' ? h(StatusChip, { tone: sourceEnabled ? 'accent' : 'warn' },
              sourceEnabled ? h(ScheduleTime, { at: rule.nextAt, zone: rule.timezone, next: true }) : t('Paused'))
              : h(StatusChip, null, t(rule.status === 'cancelled' ? 'Cancelled' : 'Finished')),
            !readOnly && rule.status === 'active' ? h('button', { type: 'button', className: 'bt-mini bt-task-remove',
              'data-confirm': confirming === rule.ruleId || undefined, 'aria-label': confirming === rule.ruleId ? t('Click again to delete') : t('Delete task'),
              disabled: busy, onClick: () => { void cancel(rule.ruleId) } }, confirming === rule.ruleId ? t('Delete') : h(TrashIcon)) : null,
            history)
        })))
}

export const PRODUCT_SCHEDULE_CSS = `
.bt-product-schedule-row{gap:10px;align-items:flex-start;flex-wrap:wrap}
.bt-product-schedule-row>svg{width:18px;height:18px;flex:none;color:var(--bt-ink-2)}
.bt-product-schedule-row .bt-set-copy{min-width:0;display:flex;flex-direction:column;gap:4px}
.bt-product-schedule-row .bt-task-title,.bt-product-schedule-row .bt-task-prompt,.bt-product-schedule-row .bt-ps-chip{white-space:normal;overflow-wrap:anywhere;max-width:100%}
.bt-product-schedule-row .bt-task-prompt[data-error]{color:var(--bt-danger)}
.bt-product-schedule-history{flex-basis:100%;min-width:0}
.bt-product-schedule-history summary{cursor:pointer;overflow-wrap:anywhere;color:var(--bt-ink-2)}
.bt-product-schedule-history summary:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-product-schedule-history-list{padding-left:12px}
.bt-product-schedule-occurrence{padding:8px 0;border-top:1px solid var(--bt-line-2)}
.bt-product-schedule-occurrence p{overflow-wrap:anywhere}
@media(prefers-reduced-motion:reduce){.bt-product-schedules .bt-task-form{animation:none}}
`
