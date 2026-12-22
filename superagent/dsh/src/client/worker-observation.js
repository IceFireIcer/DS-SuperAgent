import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { ContextObserver } from './context-observations.js'
import { dateLocale, t } from './i18n.js'
import { CopyText } from './copy-text.js'
import { remainingCopy } from './role-cards.js'
import { roleName } from './roles.js'
import { runtimeConnectionKey } from './runtime-monitor.js'
import { workStatusCopy, workStatusMark } from './work-feedback.js'
import { changeName, runName, sessionName, WorkerAuthority, WorkerEvidence, WorkerHandoff, WORKER_HANDOFF_CSS } from './worker-handoff.js'
import { WORKER_OBSERVATION_CSS as baseStyles } from './worker-observation-styles.js'
import { MenuSelect } from './menu-select.js'

export const WORKER_OBSERVATION_CSS = baseStyles + WORKER_HANDOFF_CSS

const sections = { overview: 'Overview', process: 'Execution log', files: 'Files and results', context: 'Context', history: 'Run history' }
const reasons = {
  'worker-running': 'Worker running',
  'worker-idle': 'Worker ended without a verified report', 'worker-background': 'Waiting for background work',
  'worker-not-enabled': 'Worker execution is disabled', 'router-pending': 'Waiting for Router',
  'worker-handback': 'Returned to Router', 'followup-pending': 'Waiting for follow-up',
  'slot-queued': 'Queued', 'slot-priority-waiting': 'Queued', 'environment-waiting': 'Waiting for an execution environment',
  'setup-pending': 'Preparing', 'setup-failed': 'Environment setup failed', 'handoff-pending': 'Handoff requested',
  'context-rollover': 'Handing off…', 'recovery-pending': 'Waiting for recovery', 'recovery-blocked': 'Recovery blocked',
  'recovery-exhausted': 'Recovery attempts exhausted', 'mcp-unknown': 'MCP result awaiting confirmation',
}
const stages = { plan: 'Plan', direction: 'Direction', failure: 'Failed attempt', progress: 'Progress', completed: 'Report received' }
const stamp = value => Number.isFinite(value) ? new Date(value).toLocaleString(dateLocale()) : t('Unavailable')
const names = list => list ? list.join(' · ') || t('None') : t('Unavailable')
const model = context => [context?.provider, context?.model].filter(Boolean).join(' / ') || t('Unavailable')
const bindingName = run => run.current ? t('Current binding') : t('Read-only history')
const statusName = data => data.current ? workStatusCopy(data.status) : t('Read-only history')
const selectedIds = ({ assignmentId, generation, sessionId }) => ({
  ...(assignmentId ? { assignmentId } : {}), ...(generation ? { generation } : {}), ...(sessionId ? { sessionId } : {}),
})

function interval(run) {
  const end = run.endedAt != null ? stamp(run.endedAt)
    : run.current && run.state === 'running' ? t('Running work') : t('End time unavailable')
  return `${stamp(run.createdAt)} – ${end}`
}

function device(run) {
  const location = run.environment
  if (!location) return t('Unavailable')
  return location.deviceId || (location.kind === 'local' ? t('This device') : location.id || t('Remote device'))
}

function showDetails() {
  try { return JSON.parse(window.localStorage.getItem('ds-superagent:prefs'))?.thinking === true }
  catch { return false }
}

function fields(entries) {
  return h('dl', { className: 'bt-worker-fields' }, entries.map(([label, value]) =>
    h('div', { key: label }, h('dt', null, label), h('dd', null, value))))
}

function RunPicker({ runs, run, choose }) {
  const byId = new Map(runs.map(row => [row.assignmentId, row]))
  const assignments = new Map()
  const sessions = new Map()
  for (const row of runs) {
    const id = row.arrangementId ?? row.assignmentId
    if (!assignments.get(id)?.current) assignments.set(id, row)
    if (row.arrangementId === run.arrangementId && !sessions.get(row.sessionId)?.current) sessions.set(row.sessionId, row)
  }
  const current = runs.find(row => row.current)
  return h('div', { className: 'bt-worker-picker' },
    h('label', null, t('Execution assignment'),
      h(MenuSelect, { label: t('Execution assignment'), value: run.arrangementId ?? run.assignmentId,
        onChange: id => choose(assignments.get(id)),
        options: [...assignments].map(([id, row]) => ({ value: id,
          label: [runName(row), changeName(byId.get(id)), bindingName(row)].filter(Boolean).join(' · ') })) })),
    h('label', null, t('Physical session'),
      h(MenuSelect, { label: t('Physical session'), value: run.sessionId,
        onChange: id => choose(sessions.get(id)),
        options: [...sessions.values()].map(row => ({ value: row.sessionId,
          label: [sessionName(row), row.change === 'rollover' && changeName(row), row.arrangementId && bindingName(row)].filter(Boolean).join(' · ') })) })),
    current && !run.current ? h('button', { className: 'bt-soft', type: 'button', onClick: () => choose(current) }, t('View current run')) : null)
}

function RunInfo({ data, run }) {
  const ids = { Ticket: data.ticketId, Assignment: run.assignmentId, Session: run.sessionId, Generation: run.generation,
    ...(run.configurationRevision == null ? {} : { [t('Configuration revision')]: run.configurationRevision }) }
  const text = Object.entries(ids).map(([name, value]) => `${name}  ${value}`).join('\n')
  return h('details', { className: 'bt-worker-ids' }, h('summary', null, t('Technical details')),
    h('pre', null, text), h(CopyText, { text }))
}

function Overview({ data, run, openHistory, call }) {
  const { checkpoint, lastStatus, report, context, failures, reason } = data
  const fact = value => value === reason ? null : Object.hasOwn(reasons, value) ? t(reasons[value]) : value
  const latest = [lastStatus, report && { text: report.result, createdAt: report.createdAt },
    checkpoint && { text: fact(checkpoint.decision), createdAt: checkpoint.createdAt }]
    .filter(entry => entry?.text).sort((a, b) => b.createdAt - a.createdAt)[0]
  const reasonText = reasons[reason] && t(reasons[reason])
  return h('div', null,
    h(WorkerAuthority, { data, openHistory }),
    h('h3', null, t('Last confirmed progress')),
    h('p', { className: 'bt-worker-progress' }, data.question || reasonText || latest?.text || statusName(data)),
    latest ? h('p', { className: 'bt-worker-muted' }, (data.question || reasonText) ? `${latest.text} · ` : null, stamp(latest.createdAt)) : null,
    fields([[t('Model'), model(context)], [t('Run interval'), interval(run)], [t('Execution device'), device(run)],
      [t('Authorized directory'), run.environment?.root || t('Unavailable')], [t('Tools called'), names(context?.called)]]),
    failures?.length ? h('section', null, h('h3', null, t('Failed attempts')),
      h('ul', null, failures.map(text => h('li', { key: text }, text)))) : null,
    checkpoint ? h('section', null, h('h3', null, t('Valid checkpoint')),
      h('p', null, t(stages[checkpoint.stage]), ' · ', stamp(checkpoint.createdAt)),
      checkpoint.plan ? h('p', null, checkpoint.plan) : null,
      fact(checkpoint.reason) && checkpoint.reason !== latest?.text ? h('p', null, fact(checkpoint.reason)) : null,
      checkpoint.nextStep ? h('p', { className: 'bt-worker-muted' }, checkpoint.nextStep) : null)
      : data.current && data.visibility === 'local' ? h('p', { className: 'bt-worker-muted' }, t('No valid checkpoint recorded.')) : null,
    h(WorkerEvidence, { data, call, reportId: report?.id, checkpointId: checkpoint?.id }),
    h(RunInfo, { data, run }))
}

function LogEvent({ event, thinking }) {
  let title = event.text
  if (event.kind === 'tool-call') title = event.tool
  if (event.kind === 'tool-result') title = event.isError ? t('Tool call failed.') : t('Tool call completed.')
  if (event.kind === 'turn') title = t('Turn ended.')
  const detail = thinking && (event.thinking || event.argumentKeys?.join(', '))
  if (!title && !detail) return null
  return h('li', null, event.time != null ? h('time', null, stamp(event.time)) : null,
    title ? h('p', null, title) : null,
    detail ? h('details', null, h('summary', null, event.thinking ? t('Thinking process') : t('Tool argument names')), h('pre', null, detail)) : null)
}

function ExecutionLog({ data, thinking, pages, setPages }) {
  const page = data.process
  if (!data.contextAvailable) return h('p', null, t('Execution records are unavailable for this run.'))
  if (data.visibility !== 'local') return h('p', null, t('Execution details require access to the original environment.'))
  if (!page || page.after !== pages.at(-1)) return h('p', { role: 'status' }, t('Loading…'))
  return h('div', null,
    page.events.length ? h('ol', { className: 'bt-worker-events' }, page.events.map(event => h(LogEvent, { event, key: event.seq, thinking })))
      : h('p', null, page.historyStatus === 'missing' ? t('Execution records are unavailable for this run.') : t('No visible events on this page.')),
    h('div', { className: 'bt-worker-actions' },
      pages.length ? h('button', { type: 'button', className: 'bt-soft', onClick: () => setPages(pages.slice(0, -1)) }, t('Previous events')) : null,
      page.hasMore && Number.isSafeInteger(page.next) && page.next > (pages.at(-1) ?? -1)
        ? h('button', { type: 'button', className: 'bt-soft', onClick: () => setPages([...pages, page.next]) }, t('Next events')) : null))
}

function Files({ data, call }) {
  const { report } = data
  if (data.visibility === 'summary') return h('p', null, t('Files and evidence are available on the local Host.'))
  if (!report) return h('p', null, t('No confirmed report for this run.'))
  return h('section', null,
    h('h3', null, data.current ? t('Worker report') : t('Historical report')),
    h('p', { className: 'bt-worker-muted' }, t('Direction {number}', { number: report.directionVersion }), ' · ', stamp(report.createdAt)),
    h('p', null, report.result),
    h(WorkerEvidence, { data, call, reportId: report.id }),
    report.evidence ? h('details', null, h('summary', null, t('Original evidence')), h('pre', null, report.evidence)) : null,
    showDetails() && report.tools?.length ? h('details', null, h('summary', null, t('Tools called')),
      h('ul', null, report.tools.map((row, index) => h('li', { key: index }, row.tool, ' · ',
        row.outcome === 'success' ? t('Tool call completed.') : t('Tool call failed.'))))) : null,
    h('h3', null, t('Files')),
    !report.artifacts ? h('p', null, t('Execution details require access to the original environment.'))
      : report.artifacts.length ? h('ul', { className: 'bt-worker-files' }, report.artifacts.map((file, index) =>
        h('li', { key: index }, h('strong', null, file.path), h('p', { className: 'bt-worker-muted' }, `${file.bytes} B`),
          h('details', null, h('summary', null, 'SHA-256'), h('code', null, file.sha256)))))
        : h('p', null, t('No files recorded in this report.')))
}

function Context({ data, call }) {
  const { context } = data
  return h('section', null,
    context ? h('div', null, h('h3', null, t('Last model request')),
      h('p', { className: 'bt-worker-muted' }, stamp(context.observedAt), ' · ', remainingCopy(context.remaining)),
      fields([[t('Model'), model(context)], [t('Loaded this turn'), names(context.loaded)], [t('Tools exposed'), names(context.tools)],
        [t('Tools called'), names(context.called)], [t('Available now'), names(context.available)]]))
      : h('p', null, t('No turn context recorded.')),
    data.contextAvailable ? h(ContextObserver, { call, role: 'worker', instanceId: data.instanceId, conversationId: data.conversationId,
      observationId: data.observationId, generation: data.generation, scopeKey: data.mainId, readOnly: data.visibility !== 'local' }) : null)
}

function History({ data, choose }) {
  return h('ol', { className: 'bt-worker-runs' }, [...data.runs].reverse().map(run => h('li', { key: run.assignmentId },
    h('button', { type: 'button', 'aria-pressed': run.assignmentId === data.assignmentId, onClick: () => choose(run) },
      h('strong', null, runName(run), ' · ', sessionName(run)), h('span', null, [changeName(run), bindingName(run)].filter(Boolean).join(' · ')),
      h('span', null, device(run)), h('time', null, interval(run))))))
}

function matches(data, query, mainId) {
  if (!data || data.mainId !== mainId || !data.assignmentId || !data.generation || !data.sessionId || !data.observationId
    || !data.workBriefId || !data.workItemId || !Array.isArray(data.runs)) return false
  for (const key of ['instanceId', 'conversationId', 'ticketId', 'workBriefId', 'workItemId', 'assignmentId', 'generation', 'sessionId']) {
    if (query[key] && query[key] !== data[key]) return false
  }
  const run = data.runs.find(row => row.assignmentId === data.assignmentId)
  return run?.generation === data.generation && run.sessionId === data.sessionId && run.current === data.current
}

function WorkerPage({ card, state, call, revoke, onMain, onWork, target, mainId }) {
  const [section, setSection] = useState('overview')
  const [pages, setPages] = useState([])
  const [data, setData] = useState(null)
  const [failure, setFailure] = useState('')
  const [revision, setRevision] = useState(0)
  const selection = useRef(selectedIds(card.observation ?? card))
  const active = useRef(null)
  const scroll = useRef(null)
  const { ticketId } = target
  const row = state.roleNavigation?.active?.find(item => item.ticketId === ticketId)
    ?? state.roleNavigation?.history?.find(item => item.ticketId === ticketId)
  const version = JSON.stringify([row?.assignmentId, row?.generation, row?.status, row?.reason, row?.ticketVersion,
    state.binding.mainSessionId, state.binding.generation])
  const process = section === 'process'
  const thinking = process && showDetails()
  const after = process ? pages.at(-1) : undefined
  const refresh = () => { setFailure(''); setRevision(value => value + 1) }
  const choose = run => {
    if (!run || run.assignmentId === selection.current.assignmentId) return
    active.current?.abort()
    selection.current = selectedIds(run)
    setPages([])
    refresh()
  }
  const denied = error => {
    if (revoke?.(error) || ['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'SOURCE_NOT_AUTHORIZED', 'INSTANCE_NOT_AUTHORIZED',
      'HTTP_401', 'HTTP_403'].includes(error.code)) {
      active.current?.abort()
      setData(null)
      setFailure('denied')
      return true
    }
    return false
  }
  useLayoutEffect(() => {
    if (failure === 'denied') return
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    let timer
    async function read(retry = true) {
      if (signal.aborted) return
      const query = { ...target, ...selection.current, ...(process ? { process, thinking, limit: 40 } : {}),
        ...(after === undefined ? {} : { after }) }
      try {
        const next = await call('worker-observation', query, signal)
        if (signal.aborted) return
        if (!matches(next, query, mainId)) throw new Error()
        // Keep the run that was opened, including after a retry has acquired a new binding.
        selection.current = selectedIds(next)
        setData(next.process ? { ...next, process: { ...next.process, after } } : next)
        setFailure('')
        timer = setTimeout(read, 5000)
      } catch (error) {
        if (signal.aborted) return
        if (retry && error.code === 'WORK_VERSION_CHANGED') return read(false)
        if (denied(error)) return
        setData(null)
        setFailure(error.code === 'UNAVAILABLE' ? 'legacy' : 'unavailable')
      }
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [version, revision, process, after, thinking])

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [section, after])

  const contextCall = async (endpoint, payload, childSignal) => {
    const controller = new window.AbortController()
    const parentSignal = active.current.signal
    const cancel = () => controller.abort()
    const signals = [parentSignal, childSignal].filter(Boolean)
    for (const source of signals) {
      source.addEventListener('abort', cancel, { once: true })
      if (source.aborted) cancel()
    }
    const { signal } = controller
    try {
      signal.throwIfAborted()
      const result = await call(endpoint, payload, signal)
      signal.throwIfAborted()
      return result
    } catch (error) {
      if (!signal.aborted && !(endpoint === 'context-evidence-chain' && error?.code === 'SOURCE_NOT_AUTHORIZED')) denied(error)
      throw error
    } finally {
      for (const source of signals) source.removeEventListener('abort', cancel)
    }
  }
  const run = data?.runs.find(item => item.assignmentId === selection.current.assignmentId)
  const ready = data && run?.assignmentId === data.assignmentId
  const workItemId = data?.workItemId ?? (failure === 'legacy' ? target.workItemId : undefined)
  const openWork = () => onWork({ ticketId, workItemId })
  return h('section', { className: 'bt-main-conversation bt-worker', 'aria-label': roleName('worker') },
    h('header', { className: 'bt-worker-top' },
      h('strong', { className: 'bt-observation-role' }, roleName('worker')),
      ready ? h('span', { className: 'bt-observation-status', role: 'status', 'data-state': data.current ? workStatusMark(data.status) : 'idle' }, statusName(data)) : null,
      h('span', { className: 'bt-worker-muted' }, t('Read-only')),
      h('div', { className: 'bt-worker-actions' },
        workItemId && onWork ? h('button', { type: 'button', className: 'bt-soft', onClick: openWork }, t('Manage work')) : null,
        h('button', { type: 'button', className: 'bt-soft', onClick: () => onMain() }, t('Back to Main')))),
    h('div', { className: 'bt-worker-scroll', ref: scroll, tabIndex: 0, 'data-conversation-scroll': true },
      failure ? h('div', { role: 'alert' },
        failure === 'legacy' ? h('p', null, t('This Host does not provide Worker details.'))
          : h('p', null, t('Worker details are unavailable.')),
        failure === 'unavailable' ? h('button', { type: 'button', className: 'bt-soft', onClick: refresh }, t('Retry')) : null)
        : !data ? h('p', { role: 'status' }, t('Loading…'))
          : h('div', { className: 'bt-worker-content' },
            h('h2', null, data.goal),
            data.visibility !== 'local' ? h('p', { className: 'bt-worker-muted' }, data.visibility === 'summary'
              ? t('Remote access · summary only') : t('Some execution details are restricted.')) : null,
            h(RunPicker, { runs: data.runs, run, choose }),
            h('nav', { 'aria-label': t('Worker details') }, Object.entries(sections).map(([id, label]) =>
              h('button', { type: 'button', key: id, 'data-worker-section': id, 'aria-pressed': section === id,
                onClick: () => setSection(id) }, t(label)))),
            !ready ? h('p', { role: 'status' }, t('Loading…')) : null,
            ready && section === 'overview' ? h(Overview, { data, run, call: contextCall, openHistory: () => setSection('history') }) : null,
            ready && section === 'process' ? h(ExecutionLog, { data, thinking, pages, setPages }) : null,
            ready && section === 'files' ? h(Files, { data, call: contextCall }) : null,
            ready && section === 'context' ? h(Context, { data, call: contextCall, key: `${data.generation}:${data.visibility}` }) : null,
            ready && section === 'history' ? h(WorkerHandoff, { key: data.assignmentId, data, choose, call: contextCall }) : null,
            section === 'history' ? h(History, { data, choose }) : null)))
}

export function WorkerObservation(props) {
  const { state, card, onMain } = props
  const { binding, connection, conversationId: currentConversation = 'main' } = state
  const conversationId = card.conversationId ?? currentConversation
  const mainId = conversationId === currentConversation ? binding?.mainId : card.mainId
  const ticketId = card.ticketId ?? card.observation?.ticketId
  const workBriefId = card.workBriefId ?? card.observation?.workBriefId
  const workItemId = card.workItemId ?? card.observation?.workItemId
  if (!binding?.instanceId || !binding.mainId || !mainId || !ticketId || card.role !== 'worker'
    || binding.conversationId && binding.conversationId !== currentConversation
    || connection?.connected && (!connection.capabilities?.includes('read') || connection.instanceId && connection.instanceId !== binding.instanceId)) {
    return h('section', { className: 'bt-main-conversation bt-worker' }, h('p', { role: 'alert' }, t('Worker details are unavailable.')),
      h('button', { type: 'button', className: 'bt-soft', onClick: () => onMain() }, t('Back to Main')))
  }
  const target = { instanceId: binding.instanceId, conversationId, ticketId,
    ...(workBriefId ? { workBriefId } : {}), ...(workItemId ? { workItemId } : {}) }
  const key = JSON.stringify([target, mainId, binding.mainId, state.conversationScope, state.connectionGeneration, runtimeConnectionKey(connection),
    selectedIds(card.observation ?? card)])
  return h(WorkerPage, { ...props, key, target, mainId })
}
