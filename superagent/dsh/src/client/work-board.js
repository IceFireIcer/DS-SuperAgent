import { createContext, createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { dateLocale, hostText, t } from './i18n.js'
import { ResultReviewSummary } from './result-review.js'
import { createSource } from './sources.js'
import { BoardActions } from './work-board-actions.js'
import { boardGroups, BoardControls, BoardFooter, EmptyBoard, sourceName } from './work-board-controls.js'
import { createBoardPosition } from './work-board-state.js'
import { workStatusCopy, workStatusMark } from './work-feedback.js'
import { PlanEvidence, WorkGraph } from './work-graph.js'
import { WorkTimeline } from './work-timeline.js'
import { sourceTarget, useWorkHistory, WorkHistoryControls, WorkHistoryFacts, WORK_HISTORY_CSS } from './work-history.js'
import { WORK_BOARD_CSS as BOARD_CSS } from './work-board-styles.js'

export { createBoardPosition }
export const WORK_BOARD_CSS = BOARD_CSS + WORK_HISTORY_CSS
export const BoardPosition = createContext(null)

const useSource = source => useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
const legacyGroups = { 'waiting-human': 'waiting', 'waiting-delivery': 'waiting', delivered: 'review', stopped: 'ended' }
const deliveryLabels = { dropped: 'Delivery failed', unknown: 'Delivery needs reconciliation', pending: 'Waiting for delivery', sent: 'Delivered' }
const waitingFor = {
  'environment-waiting': 'Execution device', 'worker-handback': 'Main review', 'handoff-pending': 'Device handoff',
  'slot-queued': 'Execution slot', 'slot-priority-waiting': 'Execution slot', 'recovery-pending': 'Recovery',
  'worker-not-enabled': 'Worker setup', 'setup-failed': 'Workspace setup', 'worker-background': 'Background job',
  'recovery-blocked': 'Recovery', 'recovery-exhausted': 'Recovery',
  'external-operation': 'External operation', 'setup-pending': 'Workspace setup', 'context-rollover': 'Session handoff',
  'followup-pending': 'Worker follow-up',
}
const nextSteps = {
  routing: 'Wait for Router', pending: 'Wait for assignment', accepted: 'Wait for assignment', assigned: 'Wait for Worker to start',
  running: 'Wait for the next update', stopping: 'Wait for stop confirmation', stopped: 'Review the stop record',
  waiting: 'Review the question', paused: 'Review the pause', blocked: 'Check the blocker', unknown: 'Verify the outcome',
  reported: 'Review the result', success: 'Review the result', failed: 'Review the failure', rejected: 'Review the reason',
  ended: 'Review work history', unconfirmed: 'Check the latest status',
}

function Facts({ item, status }) {
  const reason = status === 'stopping' ? 'Stop confirmation' : status === 'paused' ? 'Resume decision' : waitingFor[item.reason]
  const wait = item.question?.attention?.question || (reason && t(reason))
  const next = item.nextStep ? hostText(item.nextStep) : t(nextSteps[status] ?? nextSteps.unconfirmed)
  const delivery = deliveryLabels[item.delivery ?? (status === 'success' ? item.detail : undefined)]
  const observed = Number.isFinite(item.observedAt) && Math.abs(item.observedAt) <= 8.64e15 ? new Date(item.observedAt) : null
  return h('dl', { className: 'bt-board-facts' },
    wait ? h('dt', null, t('Waiting for')) : null, wait ? h('dd', { className: 'bt-board-wait' }, wait) : null,
    h('dt', null, t('Latest evidence')),
    h('dd', null, item.evidence || item.summary || t('Not recorded'),
      observed ? h('time', { dateTime: observed.toISOString() }, observed.toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'short' })) : null),
    h('dt', null, t('Next step')), h('dd', null, next),
    delivery ? h('dt', null, t('Delivery')) : null, delivery ? h('dd', null, t(delivery)) : null)
}

function WorkRow({ item, plan, position, draft, execute, renderDetails, renderQuestion, history, selected, onSelect, onHistoryEvidence, record }) {
  const status = item.detail === 'stopping' ? 'stopping' : item.status ?? item.detail ?? 'unconfirmed'
  const origin = [item.projectName || item.projectId || (item.conversationId && t('No project')),
    item.conversationTitle || item.conversationId, sourceName(item.source), item.deviceId].filter(Boolean)
  return h('article', { className: 'bt-work-board-item', tabIndex: -1, 'data-ticket-id': item.ticketId,
    'data-work-item-id': item.id, 'data-direction-version': item.directionVersion, 'data-selected': selected === item.id || undefined },
  h('div', { className: 'bt-board-summary' },
    h('div', { className: 'bt-board-status' },
      h('span', { role: 'status', 'data-mark': status === 'paused' ? 'waiting' : workStatusMark(status) },
        status === 'paused' ? t('Paused') : workStatusCopy(status)),
      item.directionVersion ? h('span', null, t('Direction v{version}', { version: item.directionVersion })) : null),
    h('h3', null, item.goal || (history ? t('Goal unavailable at this time') : '')),
    !history ? h(ResultReviewSummary, { summary: item.resultReview }) : null,
    plan && !history ? h(PlanEvidence, { plan, item, position }) : null,
    !history && origin.length ? h('p', { className: 'bt-board-origin' }, origin.join(' · ')) : null),
  history ? h(WorkHistoryFacts, { item, snapshot: history, selected, onSelect, onEvidence: onHistoryEvidence, record }) : h(Facts, { item, status }),
  !history ? h('div', { className: 'bt-board-row-actions' }, renderDetails?.(item), h(BoardActions, { item, position, draft, execute })) : null,
  !history && item.question ? renderQuestion?.(item) : null,
  !history && item.notes?.length ? h('ul', null, item.notes.map(note => h('li', { key: note.id }, note.text))) : null)
}

function Results({ rows, mode, drafts, graph, details, instanceId, scopeKey, call, onOpenRole, onRevoked, ...props }) {
  const { position } = props
  if (mode === 'graph') return h(WorkGraph, { key: scopeKey, items: rows, graph, instanceId, position, details,
    onOpenRole: props.history ? undefined : onOpenRole })
  if (mode === 'timeline') return h(WorkTimeline, { items: rows, position, instanceId, call, details, scopeKey,
    frozenPage: props.history?.timeline, onEvidence: props.history ? props.onTimelineEvidence : undefined,
    onCheckpoint: props.onCheckpoint,
    revoke: error => position.revoke(error, onRevoked) })
  const row = item => {
    const branch = graph && graph.instanceId === instanceId && graph.branches?.find(entry => entry.workItemId === item.id)
    const plan = branch && branch.ticketId === item.ticketId && branch.generation === item.generation
      && branch.directionVersion === item.directionVersion && branch.reportId === item.reportId ? branch.plan : undefined
    return h(WorkRow, { key: item.id, item, plan, draft: drafts[item.id], ...props })
  }
  if (mode === 'list') return h('section', { className: 'bt-work-group bt-board-list', 'aria-label': t('Work') }, rows.map(row))
  return h('div', { className: 'bt-board-columns' }, boardGroups.map(([state, label]) => {
    const matching = rows.filter(item => (legacyGroups[item.state] ?? item.state) === state)
    if (!matching.length) return null
    return h('section', { className: 'bt-work-group', key: state, 'data-work-group': state, 'aria-label': t(label) },
      h('h2', null, t(label), h('span', null, matching.length)), matching.map(row))
  }))
}

function legacyRows(items, { filter, sort, query }) {
  const search = query.trim().toLowerCase()
  return items?.filter(item => (!filter || item.state === filter) && (!search || [item.goal, item.summary, item.ticketId, item.id]
    .some(value => value?.toLowerCase().includes(search))))
    .sort((a, b) => (sort === 'oldest' ? 1 : -1) * (a.createdAt - b.createdAt) || a.id.localeCompare(b.id))
}

function rememberScroll(list, position) {
  position.scrollTop = list.scrollTop
  position.scrollLeft = list.scrollLeft
  const frame = list.getBoundingClientRect()
  for (const node of list.querySelectorAll('[data-work-item-id]')) {
    const rect = node.getBoundingClientRect()
    if (rect.bottom > frame.top && rect.top < frame.bottom && rect.right > frame.left && rect.left < frame.right) {
      position.anchor = { id: node.dataset.workItemId, offset: rect.top - frame.top }
      return
    }
  }
}

function useBoardScroll(list, position, rows, mode) {
  const previousMode = useRef(mode)
  useLayoutEffect(() => {
    if (!rows) return
    const frame = list.current
    const nodes = [...frame.querySelectorAll('[data-work-item-id]')]
    const target = nodes.find(node => node.dataset.workItemId === position.focusItem)
    const anchor = nodes.find(node => node.dataset.workItemId === position.anchor?.id)
    const switched = previousMode.current !== mode
    previousMode.current = mode
    if (mode === 'timeline') return
    if (target) {
      position.focusItem = null
      const control = target.querySelector('.bt-graph-work') ?? target
      control.focus({ preventScroll: true })
      target.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    } else if (switched) {
      const selected = frame.querySelector('[data-open-work][aria-current=true]')
      const current = selected ?? frame.querySelector('[data-work-item-id][data-selected=true]') ?? anchor
      current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      rememberScroll(frame, position)
    } else {
      frame.scrollLeft = position.scrollLeft
      frame.scrollTop = position.scrollTop
      if (anchor) frame.scrollTop += anchor.getBoundingClientRect().top - frame.getBoundingClientRect().top - position.anchor.offset
      if (position.restoreWork) {
        const origin = nodes.find(node => node.dataset.workItemId === position.restoreWork)
        position.restoreWork = undefined
        const control = origin?.querySelector('.bt-graph-work') ?? origin
        control?.focus({ preventScroll: true })
      }
    }
  }, [list, position, rows, mode])
}

export function WorkBoard(props) {
  return h(WorkBoardSession, { key: JSON.stringify([props.instanceId, props.scopeKey]), ...props })
}

function WorkBoardSession({ items, error, execute, renderQuestion, renderDetails, position, onRetry, onOpenMain,
  details, instanceId, scopeKey, call, onOpenRole, onRevoked, onOpenWork, historyEnabled = false, onHistoryChange,
  onOpenHistoryEvidence, onReturnToPresent }) {
  const [initial] = useState(() => position ?? createBoardPosition())
  const [localSelection] = useState(() => createSource(null))
  const selected = details?.selected ?? localSelection
  const [pastSelection] = useState(() => createSource(null))
  const [record, setRecord] = useState(null)
  const [pastPosition] = useState(() => ({ scrollTop: 0, scrollLeft: 0, showInList(id) {
    pastPosition.focusItem = id
    initial.mode.set('list')
  } }))
  const open = onOpenWork ?? details?.open ?? ((node, item) => { selected.set(item.id); initial.showInList(item.id) })
  const drafts = useSource(initial.drafts)
  const criteria = useSource(initial.criteria)
  const result = useSource(initial.page)
  const mode = useSource(initial.mode)
  const list = useRef(null)
  const select = useRef(null)
  const livePage = Object.hasOwn(result, 'items') ? result : { ...result, items, legacy: Boolean(items) }
  const liveRows = livePage.legacy ? legacyRows(livePage.items, criteria) : livePage.items
  const history = useWorkHistory({ enabled: historyEnabled, instanceId, scopeKey, rows: liveRows, page: livePage, call,
    position: initial, onRevoked, onReturnToPresent })
  const snapshot = history.snapshot
  const page = snapshot ?? livePage
  const rows = history.locked ? snapshot?.items ?? null : liveRows
  const selection = useSource(snapshot ? pastSelection : selected)
  const viewPosition = snapshot ? pastPosition : initial
  const notify = useRef(onHistoryChange)
  const wasLocked = useRef(Boolean(initial.history.getSnapshot()))
  useLayoutEffect(() => { notify.current = onHistoryChange })
  useLayoutEffect(() => {
    if (history.locked !== wasLocked.current) notify.current?.(history.locked)
    wasLocked.current = history.locked
  }, [history.locked])
  useLayoutEffect(() => () => {
    // A first read can be cancelled on unmount, but a saved snapshot still owns the lock.
    if (wasLocked.current && !initial.history.getSnapshot()) notify.current?.(false)
  }, [initial])
  useLayoutEffect(() => {
    if (!history.locked) return
    details?.close?.(false)
    return details?.selection?.subscribe(() => {
      if (details.selection.getSnapshot()) details.close?.(false)
    })
  }, [history.locked, details])
  useLayoutEffect(() => {
    setRecord(null)
    if (!snapshot || !snapshot.items.some(item => item.id === pastSelection.getSnapshot())) pastSelection.set(null)
    if (!snapshot || !history.checkpoint) return
    const item = snapshot.items.find(entry => entry.id === history.checkpoint.workItemId)
    if (!item) return
    const source = item.history.evidence.find(entry => entry.kind === 'work-checkpoint' && entry.id === history.checkpoint.id)
    pastSelection.set(item.id)
    setRecord({ item, source })
  }, [snapshot, pastSelection, history.checkpoint])
  function selectHistorical(id, locate) {
    setRecord(null)
    pastSelection.set(id)
    if (!locate) return
    const target = [...list.current.querySelectorAll('[data-work-item-id]')].find(node => node.dataset.workItemId === id)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
  function showEvidence(item, source, node) {
    pastSelection.set(item.id)
    setRecord({ item, source })
    if (source) onOpenHistoryEvidence?.(sourceTarget(item, snapshot, source), node)
  }
  function timelineEvidence({ event, node }) {
    const item = snapshot.items.find(row => row.id === event.workItemId)
    const source = item.history.evidence.find(entry => entry.id === event.evidenceId && entry.kind === event.evidenceKind)
      ?? item.history.reports.find(report => report.source?.id === event.evidenceId && report.source.kind === event.evidenceKind)?.source
    showEvidence(item, source, node)
  }
  const workDetails = snapshot ? { selected: pastSelection, open(node, row) {
    if (mode === 'timeline') return
    const item = snapshot.items.find(entry => entry.id === row.id)
    const report = item.history.reports.find(entry => entry.applicable)
    const source = node.classList.contains('bt-graph-jump') ? report?.source : item.history.evidence[0]
    showEvidence(item, source, node)
  } } : { ...details, selected, open }
  const historicalItem = snapshot?.items.find(item => item.id === selection)
  const message = history.locked ? '' : page.error ?? error
  const clear = () => {
    initial.clear()
    select.current.focus({ preventScroll: true })
  }
  useLayoutEffect(() => { select.current.focus({ preventScroll: true }) }, [initial])
  useBoardScroll(list, viewPosition, rows, mode)
  return h(BoardPosition.Provider, { value: initial },
    h('div', { className: 'bt-work-board', 'aria-label': t('Work'), 'data-work-view': mode,
      'data-history-version': snapshot?.version, 'data-history-locked': history.locked || undefined,
      'data-workbench-ready': rows && !page.loading && !message ? 'work' : undefined },
      h(BoardControls, { position: initial, criteria, mode, page, select, switchMode: initial.mode.set, clear,
        empty: rows?.length === 0, readOnlyHistory: history.locked }),
    !history.locked && initial.previousPage ? h('button', { type: 'button', className: 'bt-soft bt-return-to-branch',
      onClick: initial.returnFromLink }, t('Back to filtered work')) : null,
    h(WorkHistoryControls, { history }),
      h('div', { className: 'bt-work-results', ref: list, 'aria-busy': Boolean(page.loading),
        onScroll: event => { if (rows) rememberScroll(event.currentTarget, viewPosition) } },
      message ? h('div', { role: 'alert', className: 'bt-main-error' }, message,
        h('button', { type: 'button', className: 'bt-soft', onClick: onRetry ?? (() => initial.refresh()) }, t('Retry'))) : null,
      !rows && !message ? h('p', { role: 'status', className: 'bt-empty' }, t('Loading…')) : null,
      rows?.length === 0 && !message ? snapshot ? h('p', { role: 'status' }, t('No selected work existed at this time.'))
        : h(EmptyBoard, { criteria, page, position: initial, clear, onOpenMain }) : null,
      rows?.length ? h(Results, { rows, mode, drafts, position: viewPosition, execute, renderDetails, renderQuestion,
        graph: page.graph, details: workDetails, instanceId, scopeKey, call, onOpenRole, onRevoked, history: snapshot,
        onCheckpoint: history.enabled && !history.locked ? event => history.load({ ...event.checkpoint, workItemId: event.workItemId }) : undefined,
        selected: selection, onSelect: selectHistorical, onHistoryEvidence: showEvidence, onTimelineEvidence: timelineEvidence, record }) : null,
      historicalItem && ['graph', 'timeline'].includes(mode) ? h(WorkHistoryFacts, { item: historicalItem, snapshot,
        selected: selection, onSelect: selectHistorical, onEvidence: showEvidence, record }) : null),
      rows && !history.locked ? h(BoardFooter, { page, position: initial, count: rows.length }) : null))
}
