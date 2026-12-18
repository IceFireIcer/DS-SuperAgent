import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { SupervisionDiagnostics, SUPERVISION_DIAGNOSTICS_CSS } from './supervision-diagnostics.js'

const actions = { stop: 'Stop work', resume: 'Resume work', retry: 'Retry work', reconcile: 'Check original jobs' }
const confirmation = { stop: 'Confirm stop', resume: 'Confirm work resume', retry: 'Confirm retry', reconcile: 'Check again' }
const consequences = {
  stop: 'Stop this work and request cancellation of its jobs. Check the result before resuming.',
  retry: 'Start a new attempt in the retained session and working directory. Check the original results first.',
  resume: 'Lift the manual stop and continue this work with the current permissions.',
  reconcile: 'Ask the original device for the outcome of its jobs. A manual stop stays in effect.',
}
const statuses = { requested: 'Stop requested', 'waiting-device': 'Stop requested · waiting for device',
  confirmed: 'Stop confirmed', 'in-flight': 'Operations in flight', decision: 'Waiting for a decision',
  unverified: 'Result needs verification', paused: 'Paused' }
const names = { job: 'Local command', 'remote-job': 'Remote job', browser: 'Browser', mcp: 'MCP', subagent: 'Subagent',
  delivery: 'Delivery', operation: 'Operation', proactive: 'Proactive preparation', turn: 'Worker turn', handoff: 'Execution handoff' }
const states = { starting: 'Starting', running: 'Running', pending: 'Pending', cancelling: 'Cancellation unconfirmed', unknown: 'Unknown' }
const scopes = { work: 'Work', project: 'Project', background: 'Background automation', all: 'All execution' }
const addressKeys = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId']
const timestamp = value => new Date(value).toLocaleString(dateLocale())
const uncertain = 'The command result is unverified. Check the latest state before trying again.'
const changed = 'Work changed. Review the current work before trying again.'

function selectedWork(data, detail) {
  return data.work.find(row => row.ticketId === detail.ticketId && (!row.workBriefId || row.workBriefId === detail.workBriefId)
    && (!row.workItemId || row.workItemId === detail.workItemId) && (row.targetId === detail.workItemId
      || !row.workItemId && row.workBriefId === detail.workBriefId && detail.workItemId === detail.workBriefId))
}

function scopeImpact(data, item, scope, view) {
  const targetId = scope === 'work' ? item.targetId : scope === 'project' ? item.projectId : undefined
  const layer = data.layers.find(row => row.scope === scope && row.targetId === targetId)
  const work = data.work.filter(row => scope === 'all' || scope === 'background' && (row.background || row.scheduledPause)
    || scope === 'project' && row.projectId === targetId || scope === 'work' && row.targetId === targetId)
  const counts = new Map()
  for (const row of work) counts.set(row.title, (counts.get(row.title) ?? 0) + 1)
  const label = row => counts.get(row.title) > 1 ? `${row.title} · ${row.targetId}` : row.title
  const targets = new Set(work.map(row => row.targetId))
  const tickets = new Map(work.filter(row => row.ticketId && (scope !== 'background' || row.background)).map(row => [row.ticketId, label(row)]))
  const schedules = data.schedules.filter(rule => scope === 'all' || scope === 'background' || targets.has(rule.targetId))
  const pending = new Map()
  const add = op => {
    const key = JSON.stringify([op.ticketId, op.kind, op.id])
    if (!pending.has(key) || op.state === 'unknown') pending.set(key, op)
  }
  for (const op of data.inFlight) {
    if (scope === 'all' || tickets.has(op.ticketId) || scope === 'background' && op.kind === 'proactive') add(op)
  }
  if (view && tickets.has(view.ticketId)) {
    for (const op of view.inFlight) add({ ...op, ticketId: view.ticketId })
  }
  return { work, schedules, operations: [...pending.values()], tickets, label, fields: { scope, ...(targetId ? { targetId } : {}),
    paused: !layer?.paused, expectedRevision: layer?.revision ?? 0 } }
}

function pausePreview(data, detail, scope, view) {
  const item = selectedWork(data, detail)
  if (!item || data.truncated) return null
  const { work, schedules, operations, fields } = scopeImpact(data, item, scope, view)
  return JSON.stringify([fields, work, schedules, operations])
}

function matchesLayer(layer, intent) {
  return layer?.scope === intent.scope && layer.targetId === intent.targetId && layer.paused === intent.paused
    && layer.revision === intent.expectedRevision + 1
}

function pauseNotes(row, fields) {
  const notes = []
  if (row.manualStop) notes.push(t('Manual stop'), t(row.manualStop.cancellationConfirmed ? 'Stop confirmed' : 'Cancellation unconfirmed'))
  if (row.scheduledPause && (fields.scope !== 'background' || !row.background)) notes.push(t('Scheduled follow-ups paused'))
  const remaining = (row.pausedBy ?? []).filter(layer => layer.scope !== fields.scope || layer.targetId !== fields.targetId)
  if (remaining.length) notes.push(t('Also paused by {scopes}', { scopes: remaining.map(layer => t(scopes[layer.scope])).join(' · ') }))
  return notes.length ? ` · ${notes.join(' · ')}` : null
}

function InFlight({ operations, tickets, truncated }) {
  if (!operations.length) return truncated ? null : h('p', null, t('No operations reported in flight.'))
  return h('div', { className: 'bt-control-operations' }, h('strong', null, t('Operations in flight')),
    h('ul', { tabIndex: 0 }, operations.map((op, index) => h('li', { key: index },
      [tickets?.get(op.ticketId), t(names[op.kind] ?? 'Operation'), t(states[op.state] ?? 'Unknown')].filter(Boolean).join(' · ')))),
    operations.some(op => op.id) ? h('details', null, h('summary', null, t('Technical details')),
      h('pre', null, operations.map(op => [t(names[op.kind] ?? 'Operation'), op.id].join(' · ')).join('\n'))) : null)
}

function PauseReview({ data, detail, view, busy, submit, cancel, initialScope }) {
  const [selection, setScope] = useState(initialScope ?? 'work')
  const item = selectedWork(data, detail)
  if (!item) return h('div', null, h('p', { role: 'alert' }, t(data.truncated
    ? 'Only part of the work and operation history is shown.' : 'No active work in this scope.')), cancel)
  const project = data.projects.find(row => row.id === item.projectId)
  const scope = selection === 'project' && !project ? 'work' : selection
  const { fields, work, schedules, operations, tickets, label } = scopeImpact(data, item, scope, view)
  return h('div', { className: 'bt-control-review' },
    h('label', null, t('Pause scope'), h('select', { className: 'bt-select', 'aria-label': t('Pause scope'), value: scope, disabled: busy,
      onChange: event => setScope(event.currentTarget.value) }, Object.entries(scopes).map(([key, label]) => {
      if (key === 'project' && !project) return null
      return h('option', { key, value: key }, key === 'project' ? `${t(label)} · ${project.name}` : t(label))
    }))),
    h('p', null, fields.paused
      ? t('Pause blocks new work, follow-ups and schedules in this scope. Operations already started may continue. Stop generating ends only the current reply.')
      : t('Clear only this pause. Other pauses and manual stops stay in effect.')),
    h('strong', null, t('Affected work'), ' · ', t('{work} work items · {schedules} schedules · {operations} operations in flight',
      { work: work.length, schedules: schedules.length, operations: operations.length })),
    work.length || schedules.length ? h('ul', { tabIndex: 0 },
      work.map(row => h('li', { key: row.targetId }, label(row), pauseNotes(row, fields))),
      schedules.map(rule => h('li', { key: `schedule:${rule.ruleId}` }, `${t('Scheduled tasks')} · ${rule.title}`, pauseNotes(rule, fields))))
      : h('p', null, t('No active work in this scope.')),
    h(InFlight, { operations, tickets, truncated: data.truncated }),
    h('p', null, t('Last checked {time}', { time: timestamp(data.at) })),
    data.truncated ? h('p', { role: 'alert' }, t('Only part of the work and operation history is shown.')) : null,
    h('div', { className: 'bt-control-buttons' }, cancel,
      h('button', { type: 'button', className: 'bt-soft', disabled: busy || data.truncated,
        onClick: () => submit('execution-pause-set', { instanceId: detail.instanceId, ...fields }) },
      t(fields.paused ? 'Confirm pause' : 'Clear this pause'))))
}

function Status({ view }) {
  const label = statuses[view.status]
  return h('div', { className: 'bt-control-status', 'data-control-state': view.status },
    label ? h('strong', null, view.manualStop && view.status === 'in-flight' ? t('Stop requested · operations in flight') : t(label)) : null,
    view.manualStop && view.status === 'unverified' ? h('p', null, t('Manual stop')) : null,
    Number.isFinite(view.requestedAt) ? h('p', null, t('Stop requested {time}', { time: timestamp(view.requestedAt) })) : null,
    view.lastReceiptAt > (view.lastVerifiedAt ?? 0) ? h('p', null, t('Device receipt received {time} · awaiting job verification',
      { time: timestamp(view.lastReceiptAt) })) : null,
    Number.isFinite(view.lastVerifiedAt) ? h('p', null, t('Last device confirmation {time}', { time: timestamp(view.lastVerifiedAt) })) : null,
    Number.isFinite(view.confirmedAt) ? h('p', null, t('Stop confirmed {time}', { time: timestamp(view.confirmedAt) })) : null,
    Number.isFinite(view.resumedAt) ? h('p', null, t('Work resumed manually {time}', { time: timestamp(view.resumedAt) })) : null,
    view.status === 'waiting-device' ? h('p', null, t('Reconnect the original device and check its jobs.'), ' ',
      view.lastVerifiedAt || view.lastReceiptAt ? null : t('No device confirmation yet.')) : null,
    view.unknown ? h('p', null, t('Verify the original external result before retrying or resuming.')) : null,
    view.waiting ? h('p', null, t('Answer the pending question in Main before continuing.')) : null,
    view.paused && view.status !== 'paused' ? h('p', null, t('An execution pause also applies.')) : null,
    view.inFlight.length ? h(InFlight, { operations: view.inFlight }) : null)
}

// Keep only the ID and the exact versioned intent. A reconnect can read its receipt, never submit it automatically.
const outstanding = new Map()
function pendingCommand(key) {
  if (outstanding.has(key)) return outstanding.get(key)
  try { return JSON.parse(window.sessionStorage.getItem(key)) } catch { return null }
}
function remember(key, command) {
  if (command) outstanding.set(key, command)
  else outstanding.delete(key)
  try {
    if (command) window.sessionStorage.setItem(key, JSON.stringify(command))
    else window.sessionStorage.removeItem(key)
  } catch { /* Memory also covers windows with storage disabled. */ }
}

function Controls({ detail, target, call, canCommand, remote, onChanged, onRevoked, onOpenDecision, onOpenEvidence, identity }) {
  const [view, setView] = useState(null)
  const [pause, setPause] = useState(null)
  const [busy, setBusy] = useState(true)
  const [review, setReview] = useState(null)
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const request = useRef(null)
  const submitting = useRef(false)
  const opener = useRef(null)
  const buttons = useRef(null)
  const reviewBox = useRef(null)
  const refresh = useRef(null)
  const key = `ds-superagent:work-control:${identity}`
  const hasTicket = !!target.ticketId
  const allowed = !!canCommand && !busy
  const reload = () => {
    request.current?.abort()
    setBusy(true)
    setReview(null)
    setPause(null)
    setRevision(n => n + 1)
  }
  const revoked = error => {
    if (!onRevoked?.(error) && !['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED',
      'SOURCE_NOT_AUTHORIZED', 'HTTP_401', 'HTTP_403', 'NOT_FOUND'].includes(error?.code)) return false
    remember(key, null)
    setView(null)
    setPause(null)
    setReview(null)
    setBusy(false)
    setNotice('Work controls unavailable. Reload to check again.')
    return true
  }
  const readView = async (signal, pending) => {
    if (!hasTicket) return null
    const latest = await call('work-control-read', { ...target, ...(pending ? { pendingCommandId: pending.id } : {}) }, signal)
    if (!latest?.permissions || !latest.revision || !Array.isArray(latest.inFlight)
      || !addressKeys.every(field => latest[field] === target[field])) throw new Error('Mismatched work target')
    return latest
  }
  const readPause = async signal => {
    const latest = await readView(signal)
    if (signal.aborted) return
    setView(latest)
    if (latest?.canPause === false) throw Object.assign(new Error('Pause access revoked'), { code: 'SOURCE_NOT_AUTHORIZED' })
    const data = await call('execution-pause-list', { instanceId: target.instanceId }, signal)
    if (![data?.work, data?.projects, data?.schedules, data?.layers, data?.inFlight].every(Array.isArray)) throw new Error('Invalid pause view')
    return { data, latest }
  }
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    const pending = canCommand && pendingCommand(key)
    async function load() {
      try {
        const latest = await readView(signal, pending)
        if (signal.aborted) return
        const confirmed = pending && (pending.endpoint === 'execution-pause-set'
          ? latest?.pauseReceipt?.commandId === pending.id && matchesLayer(latest.pauseReceipt, pending)
          : latest?.appliedCommandId === pending.id)
        if (confirmed) {
          remember(key, null)
          setNotice('Command confirmed.')
        } else if (pending) setNotice(uncertain)
        setView(latest)
        setBusy(false)
        return confirmed
      } catch (error) {
        if (signal.aborted || revoked(error)) return
        setView(null)
        setBusy(false)
        setNotice('Work controls unavailable. Reload to check again.')
      }
    }
    const reconnect = () => {
      if (submitting.current || signal.aborted) return
      setNotice('')
      reload()
    }
    window.addEventListener('online', reconnect)
    void load().then(confirmed => { if (confirmed && !signal.aborted) onChanged?.() })
    return () => { controller.abort(); window.removeEventListener('online', reconnect) }
  }, [call, key, revision])

  useEffect(() => {
    if (!hasTicket || busy || !view) return
    const controller = new AbortController()
    const { signal } = controller
    let reading = false
    async function check() {
      if (reading || document.hidden || submitting.current || signal.aborted) return
      reading = true
      try {
        const latest = await readView(signal)
        if (signal.aborted || submitting.current) return
        // A proposal may close without changing the work revision. Keep an unrelated confirmation open.
        if (review && (latest.revision !== view.revision || (review === 'pause' ? !latest.canPause : !latest.permissions[review]))) {
          setReview(null)
          setPause(null)
          setNotice(changed)
        }
        setView(latest)
      } catch (error) {
        if (signal.aborted || submitting.current || revoked(error)) return
        setReview(null)
        setPause(null)
        setView(null)
        setNotice('Work controls unavailable. Reload to check again.')
      } finally { reading = false }
    }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    const timer = window.setInterval(check, 15000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [call, key, busy, review, view])

  useLayoutEffect(() => {
    if (review) reviewBox.current?.focus()
    else if (opener.current && !busy) {
      const previous = buttons.current?.querySelector(`[data-control-action="${opener.current}"]`)
      opener.current = null
      if (previous && !previous.disabled) previous.focus()
      else refresh.current?.focus()
    }
  }, [review, busy])

  const cancel = () => { setReview(null); setPause(null) }
  const open = async action => {
    if (!allowed) return
    opener.current = action
    if (action !== 'pause') { setReview(action); return }
    const { signal } = request.current
    setBusy(true)
    try {
      const result = await readPause(signal)
      if (signal.aborted) return
      const { data } = result
      const pending = pendingCommand(key)
      if (pending?.endpoint === 'execution-pause-set') {
        const layer = data.layers.find(row => row.scope === pending.scope && row.targetId === pending.targetId)
        if (layer?.revision > pending.expectedRevision) {
          remember(key, null)
          setNotice(changed)
        }
      }
      setPause({ data, initialScope: pending?.scope })
      setReview(action)
    } catch (error) {
      if (!signal.aborted && !revoked(error)) setNotice('Work controls unavailable. Reload to check again.')
    } finally { if (!signal.aborted) setBusy(false) }
  }

  const submit = async (endpoint, fields) => {
    if (!allowed || !review || submitting.current || remote && endpoint === 'execution-pause-set') return
    const { signal } = request.current
    const pending = pendingCommand(key)
    const signature = JSON.stringify([endpoint, fields])
    const id = pending?.signature === signature ? pending.id : crypto.randomUUID()
    submitting.current = true
    setBusy(true)
    let sent = false
    try {
      if (endpoint === 'execution-pause-set') {
        const result = await readPause(signal)
        if (signal.aborted) return
        const { data, latest } = result
        const current = pausePreview(data, detail, fields.scope, latest)
        if (!current || current !== pausePreview(pause.data, detail, fields.scope, view)) {
          setNotice(changed)
          setPause({ data, initialScope: fields.scope })
          setBusy(false)
          return
        }
      }
      remember(key, { id, signature, endpoint, scope: fields.scope, targetId: fields.targetId, paused: fields.paused, expectedRevision: fields.expectedRevision })
      sent = true
      setNotice('Command requested…')
      const result = await call(endpoint, { ...fields, commandId: id }, signal)
      if (signal.aborted) return
      if (endpoint === 'work-control-command' && (result?.appliedCommandId !== id
        || !addressKeys.every(field => result[field] === target[field]))) throw new Error('Missing command receipt')
      if (endpoint === 'execution-pause-set' && !matchesLayer(result, fields)) throw new Error('Mismatched pause receipt')
      remember(key, null)
      setNotice('Command confirmed.')
      reload()
    } catch (error) {
      if (signal.aborted || revoked(error)) return
      if (!sent) {
        setNotice('Work controls unavailable. Reload to check again.')
        setBusy(false)
        return
      }
      const conflict = ['CONFIG_REVISION_CONFLICT', 'WORK_VERSION_STALE', 'WORK_VERSION_CHANGED', 'IDENTITY_CONFLICT'].includes(error.code)
      const rejected = ['INVALID_INPUT', 'WORK_UNCONFIRMED', 'ENVIRONMENT_CHANGED', 'WORKER_NOT_ENABLED', 'WORK_UNAVAILABLE',
        'STOPPING', 'CANCELLATION_UNCONFIRMED', 'TURN_ACTIVE', 'UNKNOWN_OUTCOME', 'MCP_OUTCOME_UNKNOWN', 'WAITING_HUMAN',
        'TICKET_STOPPED', 'TICKET_BLOCKED', 'STOP_REQUIRED', 'ENVIRONMENT_WAITING', 'PREVIEW_ACTIVE'].includes(error.code)
      if (conflict || rejected) remember(key, null)
      setNotice(conflict ? changed : rejected ? 'The command was declined. Review the current state.' : uncertain)
      reload()
      if (conflict || rejected) onChanged?.()
      return
    } finally { submitting.current = false }
    onChanged?.()
  }

  const cancelButton = h('button', { className: 'bt-soft', type: 'button', disabled: busy, onClick: cancel }, t('Cancel'))
  const available = !hasTicket || !!view
  const actionButton = (action, caption) => h('button', { key: action, type: 'button', className: 'bt-soft',
    'data-control-action': action, disabled: !allowed, onClick: () => open(action) }, t(caption))
  return h('section', { className: 'bt-work-control', 'data-work-control': target.workItemId, 'aria-busy': busy,
    'aria-label': t('Work controls') },
  h('div', { className: 'bt-control-heading' },
    h('button', { className: 'bt-soft', type: 'button', ref: refresh, disabled: busy,
      onClick: () => { setNotice(''); reload() } }, t('Reload'))),
  h('p', null, t('Stop generating ends only the current Main reply. These controls apply to work.')),
  notice ? h('p', { role: notice === uncertain || !available ? 'alert' : 'status' }, t(notice)) : null,
  busy && !view && !notice ? h('p', { role: 'status' }, t('Loading…')) : null,
  view ? h(Status, { view }) : null,
  view ? h(SupervisionDiagnostics, { diagnostics: view.diagnostics, control: view, onOpenDecision, onOpenEvidence,
    canDecide: !!canCommand && !remote && !!view.permissions.stop, disabled: busy || !!review }) : null,
  available && canCommand && !review ? h('div', { ref: buttons, className: 'bt-control-buttons' },
    !remote && view?.canPause !== false ? actionButton('pause', 'Execution pauses') : null,
    Object.entries(actions).map(([action, caption]) => view?.permissions[action] ? actionButton(action, caption) : null)) : null,
  review ? h('div', { ref: reviewBox, tabIndex: -1, onKeyDown: event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || busy) return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  } }, review === 'pause' ? h(PauseReview, { ...pause, detail, view, busy, submit, cancel: cancelButton })
    : h('div', { className: 'bt-control-review' }, h('strong', null, t(actions[review])),
      h('div', null, detail.goal, ' · ', t('Direction v{version}', { version: view.ticketVersion })),
      h('p', null, t(consequences[review])),
      !view.inFlight.length ? h('p', null, t('No operations reported in flight.')) : null,
      h('div', { className: 'bt-control-buttons' }, cancelButton,
        h('button', { type: 'button', className: 'bt-soft', 'data-control-confirm': review, disabled: !allowed,
          onClick: () => submit('work-control-command', { ...target, action: review, expectedRevision: view.revision,
            expectedTicketVersion: view.ticketVersion, ...(view.generation ? { expectedGeneration: view.generation } : {}) }) },
        t(confirmation[review]))))) : null)
}

export function WorkControl(props) {
  const { detail, remote, canCommand } = props
  if (!detail?.workItemId || !detail.instanceId || !detail.ticketId && (remote || !canCommand || detail.intake !== 'routing')) return null
  const target = Object.fromEntries(addressKeys.map(field => [field, detail[field]]))
  if (target.ticketId && !addressKeys.every(field => target[field])) return null
  const identity = JSON.stringify([target, !!remote, props.scope])
  return h(Controls, { ...props, key: JSON.stringify([identity, canCommand, detail.directionVersion, detail.assignment?.generation]), target, identity })
}

export const WORK_CONTROL_CSS = SUPERVISION_DIAGNOSTICS_CSS + `
.bt-work-control{display:grid;gap:10px;min-width:0;padding-block:16px;border-block-end:1px solid var(--bt-line);font:14px/1.5 var(--bt-font);color:var(--bt-ink);overflow-wrap:anywhere}
.bt-work-control>*{min-width:0}.bt-work-control strong{font-weight:600}
.bt-work-control p{margin:0;color:var(--bt-ink-2);font-size:13px;line-height:20px}
.bt-work-control [role=alert],.bt-work-control [data-control-state=waiting-device] strong{color:var(--bt-ink);font-weight:500}
.bt-control-heading,.bt-control-buttons{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.bt-control-heading{justify-content:space-between}.bt-control-buttons:empty{display:none}
.bt-work-control .bt-soft{min-height:34px;max-width:100%;height:auto;white-space:normal}
.bt-work-control :is(button,summary,select,ul):focus-visible{outline:2px solid var(--bt-focus);outline-offset:1px}
.bt-control-status,.bt-control-review,.bt-control-operations{display:grid;gap:6px;min-width:0}
.bt-control-status:empty{display:none}.bt-control-review{padding:12px;border-radius:10px;background:var(--bt-sidebar);gap:10px}
.bt-control-review label{display:grid;gap:6px;min-width:0}.bt-control-review select{width:100%;min-height:34px;min-width:0}
.bt-work-control ul{margin:0;padding-inline-start:18px;max-height:180px;overflow:auto;overscroll-behavior:contain;font-size:13px}
.bt-work-control li+li{margin-top:4px}.bt-work-control pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
`
