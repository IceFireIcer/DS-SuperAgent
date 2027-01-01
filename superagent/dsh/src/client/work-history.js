import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDownIcon, ClockIcon } from './icons.js'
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
  // Work and Collaboration share a panel. Only the board position survives a round trip.
  const { history } = position
  const saved = useSyncExternalStore(history.subscribe, history.getSnapshot, history.getSnapshot)
  const snapshot = enabled && saved && saved.scopeKey === scopeKey && saved.snapshot.instanceId === instanceId ? saved.snapshot : null
  const [time, setTime] = useState(() => localTime(snapshot?.at ?? Date.now()))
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
    if (saved && !snapshot) history.set(null)
  }, [history, saved, snapshot])
  useLayoutEffect(() => {
    if (page.items !== null || page.loading || page.error) return
    serial.current++
    setPending(false)
    setReturning(false)
  }, [page.items, page.loading, page.error])
  function revoke(failure) {
    const denied = activityAccessError(failure)
    const missing = failure?.code === 'NOT_FOUND' || /Refresh (?:Work to check the available history|the work list to see the available timeline)\.$/u.test(failure?.message ?? '')
    if (!mounted.current || !denied && !missing) return false
    serial.current++
    setPending(false)
    setReturning(false)
    if (denied) {
      setError('Access denied.')
      position.revoke(denied, callbacks.current.onRevoked)
    } else {
      setError('Could not load work history. Try again.')
      void position.refresh(undefined, true)
      history.set(null)
    }
    return true
  }
  const items = snapshot?.selection ?? rows?.map(address)
  const available = Boolean(items?.length && items.length <= 50 && items.every(item => item.workItemId && item.mainId && item.workBriefId && item.conversationId))
  async function load(checkpoint) {
    const at = checkpoint?.at ?? new Date(time).getTime()
    if (!Number.isSafeInteger(at) || at < 0 || at > Date.now()) { setError('Choose a recorded historical time.'); return }
    if (!available || pending || returning) return
    const request = ++serial.current
    setPending(true)
    setError('')
    try {
      const result = await callbacks.current.call('work-history', { instanceId, items, at })
      if (!mounted.current || request !== serial.current) return
      if (!validSnapshot(result, instanceId, items, at)) throw new Error('Invalid historical snapshot')
      if (checkpoint) setTime(localTime(at))
      history.set({ scopeKey, snapshot: result, checkpoint })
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
      history.set(null)
    } catch (failure) {
      if (revoke(failure) || !mounted.current || request !== serial.current) return
      setError('Could not verify current work. History remains read-only.')
    } finally { if (mounted.current && request === serial.current) setReturning(false) }
  }
  return { enabled: Boolean(enabled && call), snapshot, checkpoint: saved?.checkpoint, time, setTime, pending, returning, error, load, returnToPresent,
    locked: Boolean(snapshot || pending || returning), newer: Boolean(snapshot && (page.position > snapshot.position || page.newer)),
    available }
}

export function WorkHistoryControls({ history }) {
  if (!history.enabled) return null
  const { snapshot, pending, returning } = history
  const scope = t('History covers the selected work page. Missing facts are marked unavailable.')
  return h('section', { className: 'bt-work-history-controls', 'aria-label': t('Work history') },
    h('form', { onSubmit: event => { event.preventDefault(); void history.load() } },
      h('label', { title: scope }, h('span', null, h(ClockIcon), t('Historical time')),
        h('input', { className: 'bt-input', type: 'datetime-local', step: '0.001', 'aria-description': scope,
          value: history.time, max: localTime(Date.now()), required: true, disabled: pending || returning,
          onChange: event => history.setTime(event.currentTarget.value) })),
      h('button', { type: 'submit', className: 'bt-soft', disabled: !history.available || pending || returning },
        t(pending ? 'Loading history…' : 'View history')),
      snapshot ? h('button', { type: 'button', className: 'bt-soft bt-history-return', disabled: pending || returning,
        onClick: () => { void history.returnToPresent() } }, t(returning ? 'Checking current work…' : 'Return to now')) : null),
    snapshot ? h('p', { role: 'status', className: 'bt-history-at' }, t('History at {time} · read-only', { time: format(snapshot.at) })) : null,
    snapshot?.partial ? h('p', { role: 'status' }, t('Some historical sources are unavailable or exceed the reading limit.')) : null,
    history.newer ? h('p', { role: 'status' }, t('Current work has changed. Return to now to review updates.')) : null,
    history.error ? h('p', { role: 'alert' }, t(history.error)) : null)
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
    h('strong', { key: 'kind' }, t(sourceNames[source.kind] ?? 'Evidence source')),
    h('time', { key: 'time', dateTime: new Date(source.at).toISOString() }, format(source.at)),
    source.text ? h('p', { key: 'text' }, source.text) : null,
    h('code', { key: 'id' }, source.id),
  ] : t('Source record unavailable'))
}

export function WorkHistoryFacts({ item, snapshot, selected, onSelect, onEvidence, record }) {
  const facts = item.history
  const branch = snapshot.graph.branches.find(entry => entry.workItemId === item.id)
  const expanded = selected === item.id
  const activeRecord = record?.item === item ? record : null
  const hasEvidence = Boolean(facts.evidence.length || facts.reports.length || activeRecord)
  const missing = facts.resultStatus === 'missing' ? facts.missing.filter(field => field !== 'result') : facts.missing
  function related(ids, label) {
    if (!ids.length) return null
    return h('div', { className: 'bt-history-links' }, h('span', null, t(label)), ids.map(id => {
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
  function evidenceRow(source, index) {
    const current = activeRecord?.source
    const selectedSource = current?.kind === source.kind && current.id === source.id && current.at === source.at
    const isReport = facts.reports.some(report => report.source?.id === source.id && report.source.kind === source.kind)
    return h('li', { key: index },
      h('button', { type: 'button', className: 'bt-soft', 'data-record-kind': source.kind, 'aria-current': selectedSource || undefined,
        onClick: event => onEvidence(item, source, event.currentTarget) },
        h('span', null, t(isReport ? 'Worker report' : sourceNames[source.kind] ?? 'Evidence source')),
        h('time', { dateTime: new Date(source.at).toISOString() }, format(source.at))))
  }
  return h('section', { className: 'bt-work-history-facts', 'aria-label': t('Recorded facts'), 'data-history-version': snapshot.version },
    facts.direction ? h('p', { className: 'bt-history-field' }, h('span', null, t('Recorded direction')), facts.direction) : null,
    facts.reason ? h('p', { className: 'bt-history-field' }, h('span', null, t('Reason for change')), facts.reason) : null,
    branch.worker ? h('p', { className: 'bt-history-assignment' },
      branch.worker.id ? h('span', null, t('Assignment {id}', { id: branch.worker.id })) : null,
      item.generation != null ? h('span', null, t('Generation {generation}', { generation: item.generation })) : null) : null,
    h('p', null, t(applicability[facts.resultStatus] ?? applicability.unverified)),
    facts.needsRevalidation ? h('p', { className: 'bt-history-review' }, t('Requires revalidation')) : null,
    missing.length ? h('p', { className: 'bt-history-missing' }, t('Unavailable at this time'), ' · ', missing.map(field => t(fields[field] ?? field)).join(', ')) : null,
    facts.dependenciesOutsideSelection ? h('p', null, t('Some dependencies are outside this authorized page.')) : null,
    related(facts.affected, 'Affected downstream work'), related(facts.upstream, 'Recorded prerequisites'),
    hasEvidence || expanded ? h('button', { type: 'button', className: 'bt-soft bt-history-toggle', 'data-open-work': item.id,
      'aria-current': expanded || undefined, 'aria-expanded': expanded, onClick: () => onSelect(expanded ? null : item.id) },
      h(ChevronDownIcon), t('Recorded evidence')) : null,
    expanded ? h('div', { className: 'bt-history-evidence' },
      activeRecord ? h(RecordedSource, { record: activeRecord }) : null,
      facts.reports.map(report => h('p', { key: report.id, className: 'bt-history-report' },
        h('span', null, report.directionVersion != null ? t('Direction v{version}', { version: report.directionVersion }) + ' · ' : '',
          t(applicability[reportStatus(report)])),
        report.result ? h('span', null, report.result) : null,
        report.evidence ? h('span', null, report.evidence) : null)),
      facts.evidence.length ? h('ul', null, facts.evidence.map(evidenceRow)) : null,
      !hasEvidence ? h('p', null, t('Source record unavailable')) : null) : null)
}

export const WORK_HISTORY_CSS = `
.bt-work-history-controls,.bt-work-history-controls form,.bt-work-history-controls label,.bt-work-history-controls label span{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.bt-work-history-controls{box-sizing:border-box;flex:none;gap:8px 16px;padding:4px var(--bt-board-gutter) 12px;border-bottom:1px solid var(--bt-line);background:var(--bt-board-paper);overflow:auto;overscroll-behavior:contain;max-height:34%;color:var(--bt-ink-2);font-size:13px}
.bt-work-history-controls label span{gap:6px;font-weight:500}
.bt-work-history-controls label svg{width:16px;height:16px}
.bt-work-history-controls input{box-sizing:border-box;max-width:100%;min-width:0;width:auto;font-variant-numeric:tabular-nums;background:var(--bt-board-soft);border-color:transparent;cursor:text}
.bt-work-history-controls input:hover{border-color:var(--bt-board-edge)}
.bt-work-history-controls input:focus{background:var(--bt-board-paper);border-color:var(--bt-focus)}
.bt-work-history-controls input::-webkit-calendar-picker-indicator{cursor:pointer}
.bt-work-history-controls .bt-soft{background:transparent;color:var(--bt-accent-text)}
.bt-work-history-controls .bt-soft:hover:enabled,.bt-work-history-controls .bt-history-return{background:var(--bt-board-tint)}
.bt-work-history-controls .bt-history-return:hover:enabled{background:var(--bt-active)}
.bt-work-history-controls p,.bt-work-history-facts p{margin:0;overflow-wrap:anywhere}
.bt-work-history-controls .bt-history-at{color:var(--bt-accent-text);font-weight:500;font-variant-numeric:tabular-nums}
.bt-work-history-controls [role=alert]{color:var(--bt-danger)}
.bt-work-history-facts{container:bt-facts / inline-size;display:grid;grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content;align-content:start;gap:6px;min-width:0;overflow-wrap:anywhere;font-size:var(--bt-font-body)}
.bt-work-results>.bt-work-history-facts{background:var(--bt-board-paper);padding:16px;border-radius:var(--bt-radius-card);margin-top:12px;box-sizing:border-box}
.bt-history-field{display:grid;grid-template-columns:minmax(0,1fr);gap:2px;align-items:baseline;white-space:pre-wrap}
.bt-history-field>span,.bt-history-assignment,.bt-history-missing,.bt-history-links>span,.bt-history-report>span:first-child,.bt-history-source code,.bt-work-history-facts time{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-history-assignment:empty{display:none}
.bt-history-assignment,.bt-history-links{display:flex;align-items:baseline;gap:4px 12px;flex-wrap:wrap}
.bt-history-assignment>span{min-width:0;user-select:text}
.bt-history-review{color:var(--bt-warn,var(--bt-ink));font-weight:500}
.bt-history-links .bt-soft,.bt-work-history-facts .bt-history-toggle{color:var(--bt-accent-text);background:transparent;padding:4px 8px;justify-self:start}
.bt-work-history-facts .bt-history-toggle{display:inline-flex;align-items:center;gap:6px;margin-inline-start:-4px}
.bt-history-toggle svg{flex:none;rotate:-90deg;width:16px;height:16px}
.bt-history-toggle[aria-expanded=true] svg{rotate:0deg}
.bt-history-evidence{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0}
.bt-history-source,.bt-history-report{padding:12px;display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;min-width:0;white-space:pre-wrap;background:var(--bt-board-soft);border-radius:var(--bt-radius-row)}
.bt-history-source{background:var(--bt-board-tint);scroll-margin:8px}
.bt-history-source strong{font-weight:600}
.bt-history-source code,.bt-history-source p,.bt-history-report span{flex-basis:100%;min-width:0;user-select:text}
.bt-history-source:focus{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-history-evidence ul{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,328px),1fr));align-content:start;list-style:none;padding:0;margin:0;gap:0 16px;min-width:0}
.bt-history-evidence li{min-width:0;border-top:1px solid var(--bt-line)}
.bt-work-history-facts button{max-width:100%;white-space:normal;text-align:start;overflow-wrap:anywhere}
.bt-history-evidence [data-record-kind]{display:flex;align-items:baseline;flex-wrap:wrap;gap:2px 12px;background:transparent;width:100%;height:100%;padding:8px;font-weight:400;color:var(--bt-ink)}
.bt-history-evidence [data-record-kind]>span{min-width:0;font-weight:500}
.bt-work-history-facts time{font-variant-numeric:tabular-nums;margin-inline-start:auto}
.bt-work-history-facts .bt-soft:hover{background:var(--bt-board-hover)}
.bt-history-evidence [aria-current=true]{background:var(--bt-board-tint);color:var(--bt-accent-text)}
.bt-work-history-controls input:focus-visible,.bt-work-history-facts button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
@container bt-facts (width >= 440px){
  .bt-history-field{grid-template-columns:136px minmax(0,1fr);gap:12px}
}
@container bt-facts (width >= 760px){
  .bt-history-evidence:has(.bt-history-report){grid-template-columns:repeat(auto-fit,minmax(360px,1fr));align-items:start}
  .bt-history-evidence ul{grid-column:1/-1}
}
`
