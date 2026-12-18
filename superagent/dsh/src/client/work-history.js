import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { activityAccessError } from './return-summary.js'

const address = row => ({ conversationId: row.conversationId, mainId: row.mainId, workBriefId: row.workBriefId, workItemId: row.id,
  ...(row.ticketId ? { ticketId: row.ticketId } : {}) })
const key = item => JSON.stringify([item.conversationId, item.mainId, item.workBriefId, item.workItemId, item.ticketId])
const localTime = value => new Date(value - new Date(value).getTimezoneOffset() * 60000).toISOString().slice(0, 23)
const format = value => new Date(value).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'medium' })
const unavailable = error => ['UNSUPPORTED', 'UNKNOWN_ENDPOINT', 'HTTP_404'].includes(error?.code)
  || /unsupported|unknown (?:product )?(?:request|endpoint)/iu.test(error?.message ?? '')

function validSnapshot(value, instanceId, items, at) {
  if (!value || value.instanceId !== instanceId || value.at !== at || value.readOnly !== true
    || typeof value.version !== 'string' || !value.version || !Number.isSafeInteger(value.position)
    || !Array.isArray(value.items) || !Array.isArray(value.selection) || value.selection.length !== items.length
    || !value.graph || value.graph.version !== value.version || value.graph.instanceId !== instanceId
    || !Array.isArray(value.graph.branches) || value.graph.branches.length !== value.items.length
    || value.timeline?.version !== value.version || value.timeline.readOnly !== true
    || value.timeline.observedAt !== at || !Array.isArray(value.timeline.items) || !Array.isArray(value.timeline.work)) return false
  const recorded = time => Number.isSafeInteger(time) && time >= 0 && time <= at
  const expected = new Map(items.map(item => [item.workItemId, item]))
  const rows = new Map(value.items.map(row => [row.id, row]))
  if (value.position < 0 || value.timeline.position !== value.position || value.timeline.work.length !== value.items.length
    || value.selection.some((entry, index) => !entry || key(entry) !== key(items[index]))
    || rows.size !== value.items.length || expected.size !== items.length) return false
  for (const [index, row] of value.items.entries()) {
    const requested = expected.get(row.id)
    const facts = row.history
    const branch = value.graph.branches[index]
    const state = value.timeline.work[index]
    if (!requested || ['conversationId', 'mainId', 'workBriefId'].some(field => requested[field] !== row[field])
      || row.ticketId !== undefined && row.ticketId !== requested.ticketId || !recorded(row.createdAt) || facts?.at !== at
      || !Array.isArray(facts.missing) || !Array.isArray(facts.evidence) || !Array.isArray(facts.reports)
      || facts.evidence.some(source => !source.id || !source.kind || !recorded(source.at))
      || facts.reports.some(report => !recorded(report.observedAt) || report.applicable && report.id !== row.reportId
        || report.source && (report.source.at !== report.observedAt || report.source.kind !== 'client-event'))
      || !Array.isArray(facts.upstream) || !Array.isArray(facts.affected)
      || [...facts.upstream, ...facts.affected].some(id => id === row.id || !rows.has(id))
      || !branch || key(branch) !== key(address(row)) || state?.id !== row.id || state.state !== row.state
      || ['directionVersion', 'generation', 'status', 'reportId'].some(field => branch[field] !== row[field] || state[field] !== row[field])
      || branch.worker && branch.worker.generation !== row.generation || branch.result && branch.result.reportId !== row.reportId
      || !Array.isArray(branch.dependencies) || branch.dependencies.some(link => !facts.upstream.includes(link.workItemId)
        || rows.get(link.workItemId).ticketId !== link.ticketId || rows.get(link.workItemId).directionVersion !== link.currentVersion)) return false
  }
  return value.timeline.items.every(event => rows.has(event.workItemId) && event.historical === true
    && (event.type === 'point' ? recorded(event.at) : event.type === 'interval' && recorded(event.start)
      && (event.end === null || recorded(event.end) && event.end >= event.start)))
}

function verified(page, snapshot, position) {
  return page && page === position.page.getSnapshot() && !page.loading && !page.error && !page.legacy
    && Number.isSafeInteger(page.position) && page.position >= snapshot.position && Array.isArray(page.items)
    && page.graph?.instanceId === snapshot.instanceId && page.graph.branches?.length === page.items.length
    && page.items.every((item, index) => {
      const branch = page.graph.branches[index]
      return branch?.workItemId === item.id && ['conversationId', 'mainId', 'workBriefId', 'ticketId', 'status', 'directionVersion',
        'generation', 'reportId'].every(field => branch[field] === item[field])
    })
}

export function useWorkHistory({ enabled, instanceId, scopeKey, rows, page, call, position, onRevoked, onReturnToPresent }) {
  const [snapshot, setSnapshot] = useState(null)
  const [time, setTime] = useState(() => localTime(Date.now()))
  const [pending, setPending] = useState(false)
  const [returning, setReturning] = useState(false)
  const [error, setError] = useState('')
  const serial = useRef(0)
  const mounted = useRef(true)
  const callbacks = useRef({ call, onRevoked, onReturnToPresent })
  useLayoutEffect(() => { callbacks.current = { call, onRevoked, onReturnToPresent } })
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; serial.current++ }
  }, [])
  useLayoutEffect(() => {
    serial.current++
    setSnapshot(null)
    setPending(false)
    setReturning(false)
    setError('')
  }, [instanceId, scopeKey])
  useLayoutEffect(() => {
    if (page.items !== null || page.loading) return
    serial.current++
    setSnapshot(null)
    setPending(false)
    setReturning(false)
  }, [page.items, page.loading])
  function revoke(failure) {
    const denied = activityAccessError(failure)
    const missing = failure?.code === 'NOT_FOUND' || /Refresh (?:Work to check the available history|the work list to see the available timeline)\.$/u.test(failure?.message ?? '')
    if (!mounted.current || !denied && !missing) return false
    serial.current++
    setSnapshot(null)
    setPending(false)
    setReturning(false)
    if (denied) {
      setError('Access denied.')
      position.revoke(denied, callbacks.current.onRevoked)
    } else {
      setError('Could not load work history. Try again.')
      void position.refresh(undefined, true)
    }
    return true
  }
  const items = snapshot?.selection ?? rows?.map(address)
  const available = Boolean(items?.length && items.length <= 50 && items.every(item => item.workItemId && item.mainId && item.workBriefId && item.conversationId))
  async function load() {
    const at = new Date(time).getTime()
    if (!Number.isSafeInteger(at) || at < 0 || at > Date.now()) { setError('Choose a recorded historical time.'); return }
    if (!available || pending || returning) return
    const request = ++serial.current
    setPending(true)
    setError('')
    try {
      const result = await callbacks.current.call('work-history', { instanceId, items, at })
      if (!mounted.current || request !== serial.current) return
      if (!validSnapshot(result, instanceId, items, at)) throw new Error('Invalid historical snapshot')
      setSnapshot(result)
    } catch (failure) {
      if (revoke(failure) || !mounted.current || request !== serial.current) return
      setError(unavailable(failure) ? 'This Host does not provide work history.' : 'Could not load work history. Try again.')
    } finally { if (mounted.current && request === serial.current) setPending(false) }
  }
  async function returnToPresent() {
    if (returning || pending) return
    const request = ++serial.current
    setReturning(true)
    setError('')
    try {
      // A poll started before the user requested a return cannot authorize current actions.
      const fresh = await position.refresh(undefined, false, true)
      if (!mounted.current || request !== serial.current) return
      if (!verified(fresh, snapshot, position) || await callbacks.current.onReturnToPresent?.({ snapshot, page: fresh }) === false) {
        throw new Error('Current work has not been revalidated')
      }
      if (!mounted.current || request !== serial.current) return
      if (!verified(fresh, snapshot, position)) throw new Error('Current work changed during verification')
      setSnapshot(null)
    } catch (failure) {
      if (revoke(failure) || !mounted.current || request !== serial.current) return
      setError('Could not verify current work. History remains read-only.')
    } finally { if (mounted.current && request === serial.current) setReturning(false) }
  }
  return { enabled: Boolean(enabled && call), snapshot, time, setTime, pending, returning, error, load, returnToPresent,
    locked: Boolean(snapshot || pending || returning), newer: Boolean(snapshot && (page.position > snapshot.position || page.newer)),
    available }
}

export function WorkHistoryControls({ history }) {
  if (!history.enabled) return null
  const { snapshot, pending, returning } = history
  return h('section', { className: 'bt-work-history-controls', 'aria-label': t('Work history') },
    h('form', { onSubmit: event => { event.preventDefault(); void history.load() } },
      h('label', null, t('Historical time'), h('input', { className: 'bt-input', type: 'datetime-local', step: '0.001',
        value: history.time, max: localTime(Date.now()), required: true, disabled: pending || returning,
        onChange: event => history.setTime(event.currentTarget.value) })),
      h('button', { type: 'submit', className: 'bt-soft', disabled: !history.available || pending || returning },
        t(pending ? 'Loading history…' : 'View history')),
      snapshot ? h('button', { type: 'button', className: 'bt-soft', disabled: pending || returning,
        onClick: () => { void history.returnToPresent() } }, t(returning ? 'Checking current work…' : 'Return to now')) : null),
    snapshot ? h('p', { role: 'status' }, t('History at {time} · read-only', { time: format(snapshot.at) })) : null,
    snapshot?.partial ? h('p', { role: 'status' }, t('Some historical sources are unavailable or exceed the reading limit.')) : null,
    history.newer ? h('p', { role: 'status' }, t('Current work has changed. Return to now to review updates.')) : null,
    history.error ? h('p', { role: 'alert' }, t(history.error)) : null,
    h('small', null, t('History covers the selected work page. Missing facts are marked unavailable.')))
}

const fields = { goal: 'Goal', direction: 'Direction', dependencies: 'Dependencies', assignment: 'Worker assignment',
  status: 'Status', result: 'Result', execution: 'Worker execution', validation: 'Validation', reason: 'Reason for change' }
const applicability = { applicable: 'Matches the recorded direction and assignment', superseded: 'Superseded result',
  unverified: 'Result applicability unavailable', missing: 'Result unavailable at this time' }

const sourceNames = { 'work-brief': 'Work request', 'work-item': 'Work branch', 'work-receipt': 'Router receipt',
  assignment: 'Worker assignment', 'assignment-history': 'Worker assignment', 'work-follow-up': 'Direction changed',
  'work-checkpoint': 'Work checkpoint', job: 'Validation', 'client-event': 'Work update' }

export function sourceTarget(item, snapshot, source) {
  return { kind: 'work-history-evidence', instanceId: snapshot.instanceId, ...address(item), at: snapshot.at,
    version: snapshot.version, recordKind: source.kind, recordId: source.id, observedAt: source.at, readOnly: true }
}

function RecordedSource({ record }) {
  const target = useRef(null)
  useLayoutEffect(() => {
    target.current.focus({ preventScroll: true })
    target.current.scrollIntoView?.({ block: 'nearest' })
  }, [record])
  const { source } = record
  return h('section', { ref: target, className: 'bt-history-source', tabIndex: -1, 'aria-label': t('Evidence source'),
    'data-history-source': source?.kind ?? 'unavailable' }, source ? [
    h('strong', { key: 'kind' }, t(sourceNames[source.kind] ?? 'Evidence source'), ' · ', format(source.at)),
    source.text ? h('p', { key: 'text' }, source.text) : null,
    h('code', { key: 'id' }, source.id),
  ] : t('Source record unavailable'))
}

export function WorkHistoryFacts({ item, snapshot, selected, onSelect, onEvidence, record }) {
  const facts = item.history
  const branch = snapshot.graph.branches.find(entry => entry.workItemId === item.id)
  const expanded = selected === item.id
  function related(ids, label) {
    if (!ids.length) return null
    return h('div', { className: 'bt-history-links' }, t(label), ids.map(id => {
      const row = snapshot.items.find(entry => entry.id === id)
      return h('button', { type: 'button', key: id, className: 'bt-soft', onClick: () => onSelect(id, true) },
        row.goal || t('Goal unavailable at this time'))
    }))
  }
  function reportStatus(report) {
    if (report.applicable) return 'applicable'
    if (item.directionVersion && report.directionVersion !== item.directionVersion
      || branch.worker && branch.worker.id !== report.assignmentId) return 'superseded'
    return 'unverified'
  }
  return h('section', { className: 'bt-work-history-facts', 'aria-label': t('Recorded facts'), 'data-history-version': snapshot.version },
    facts.direction ? h('p', null, t('Recorded direction'), ' · ', facts.direction) : null,
    facts.reason ? h('p', null, t('Reason for change'), ' · ', facts.reason) : null,
    branch.worker ? h('p', null, t('Assignment {id}', { id: branch.worker.id }), ' · ', t('Generation {generation}', { generation: item.generation })) : null,
    h('p', null, t(applicability[facts.resultStatus])),
    facts.needsRevalidation ? h('p', null, t('Requires revalidation')) : null,
    facts.missing.length ? h('p', null, t('Unavailable at this time'), ' · ', facts.missing.map(field => t(fields[field] ?? field)).join(', ')) : null,
    facts.dependenciesOutsideSelection ? h('p', null, t('Some dependencies are outside this authorized page.')) : null,
    related(facts.affected, 'Affected downstream work'), related(facts.upstream, 'Recorded prerequisites'),
    h('button', { type: 'button', className: 'bt-soft', 'data-open-work': item.id, 'aria-current': expanded || undefined,
      'aria-expanded': expanded, onClick: () => onSelect(expanded ? null : item.id) }, t('Recorded evidence')),
    expanded ? h('div', null,
      record?.item === item ? h(RecordedSource, { record }) : null,
      facts.reports.map(report => h('p', { key: report.id }, t('Direction v{version}', { version: report.directionVersion }), ' · ',
        report.result, ' · ', t(applicability[reportStatus(report)]), ' · ', report.evidence)),
      h('ul', null, facts.evidence.map((source, index) => h('li', { key: index },
        h('button', { type: 'button', className: 'bt-soft', 'data-record-kind': source.kind,
          onClick: event => onEvidence(item, source, event.currentTarget) },
        t(facts.reports.some(report => report.source?.id === source.id) ? 'Worker report' : sourceNames[source.kind] ?? 'Evidence source'),
        ' · ', format(source.at)))))) : null)
}

export const WORK_HISTORY_CSS = `
.bt-work-history-controls{padding:10px var(--bt-board-gutter);border-bottom:1px solid var(--bt-line);min-width:0;overflow:auto;max-height:34%;flex:none}
.bt-work-history-controls input{box-sizing:border-box;max-width:100%;min-width:0;width:auto;font-variant-numeric:tabular-nums}
.bt-work-history-controls form{display:flex;align-items:end;gap:8px;flex-wrap:wrap}
.bt-work-history-controls label{display:grid;gap:4px;min-width:0}
.bt-work-history-controls p,.bt-work-history-facts p{margin:7px 0;overflow-wrap:anywhere}
.bt-work-history-controls small{color:var(--bt-ink-2)}
.bt-work-history-facts{min-width:0;overflow-wrap:anywhere}
.bt-history-links{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-block:6px}
.bt-history-source{margin:10px 2px;padding:10px;background:var(--bt-active);border-inline-start:3px solid var(--bt-accent)}
.bt-history-source code{display:block;font-size:var(--bt-font-small);overflow-wrap:anywhere;white-space:pre-wrap;user-select:text}
.bt-history-source:focus{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-work-history-facts ul{padding-inline-start:22px}
.bt-work-history-facts li{margin-block:5px}
.bt-work-history-facts button{max-width:100%;white-space:normal;text-align:start;overflow-wrap:anywhere}
.bt-work-history-controls input:focus-visible,.bt-work-history-facts button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
`
