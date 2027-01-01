import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { dateLocale, t } from './i18n.js'
import { MainQuestion } from './main-question.js'
import { createSource } from './sources.js'

export { DECISION_CENTER_CSS } from './decision-center-styles.js'

const filters = { all: 'All pending', question: 'Needs an answer', approval: 'Needs authorization',
  supervision: 'Supervision proposals', review: 'Ready for acceptance' }
const outcomes = { answered: 'Answered', expired: 'This item has expired.', confirmed: 'Result accepted', archived: 'Archived conversation',
  deciding: 'A decision is in progress.', approved: 'Approved', rejected: 'Proposal rejected', denied: 'Declined',
  'action-failed': 'The proposal was approved, but its action failed.',
  used: 'Approval used', revoked: 'Approval revoked', unavailable: 'This item is no longer available.' }
const revoked = new Set(['CLIENT_REVOKED', 'INSTANCE_NOT_AUTHORIZED', 'CLIENT_UNAUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
  'HTTP_401', 'HTTP_403', 'ACCESS_DENIED', 'ACTOR_NOT_ALLOWED'])
const changed = new Set(['PROPOSAL_NOT_FOUND', 'PROPOSAL_CLOSED', 'PROPOSAL_STALE', 'OPERATION_APPROVAL_STALE',
  'OPERATION_NOT_AUTHORIZED', 'WORK_VERSION_CHANGED', 'NOT_FOUND'])

function Timestamp({ value }) {
  if (!Number.isFinite(value) || value <= 0 || value > 8.64e15) return h('span', null, t('Time unknown'))
  const date = new Date(value)
  return h('time', { dateTime: date.toISOString() }, date.toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'short' }))
}

function Operation({ operation, parameterDigest }) {
  const risk = { high: 'High risk', medium: 'Medium risk', low: 'Low risk' }[operation.risk]
  const details = [['Capability', operation.capability], ['Resource', operation.resource], ['Operation', operation.operationId],
    ['Risk level', risk && t(risk)],
    ['Workspace', operation.workspaceId], ['Project', operation.projectId], ['Work', operation.workItemId],
    ['Ticket', operation.ticketId], ['Device ID', operation.deviceId], ['Assignment', operation.assignmentId],
    ['Generation', operation.generation], ['Parameter digest', parameterDigest]]
  return h('div', { className: 'bt-decision-operation' }, h('strong', null, operation.action),
    h('dl', null, details.filter(([, value]) => value).map(([name, value]) => h('div', { key: name },
      h('dt', null, t(name)), h('dd', null, value)))))
}

function Proposal({ item }) {
  return h('div', { className: 'bt-decision-proposal' },
    h('strong', null, t(item.action === 'pause' ? 'Pause this work' : 'Correct the work direction')),
    h('p', { className: 'bt-decision-version' }, t('Proposal version {version}', { version: item.version || t('Unknown') }),
      ' · ', t('Direction v{version}', { version: item.work.directionVersion }),
      item.assignmentId && ' · ' + t('Assignment') + ' ' + item.assignmentId,
      item.work.generation && ' · ' + t('Generation') + ' ' + item.work.generation),
    h('p', null, item.recommendation), item.reason !== item.recommendation && h('p', null, item.reason),
    h('p', null, h('strong', null, t('Impact')), ' · ', t(item.impact)),
    item.evidence && h('details', null, h('summary', null, t('Evidence')), h('p', null, item.evidence)))
}

const decisionScope = ({ binding, connection }) => 'ds-superagent:decision:'
  + JSON.stringify([binding.instanceId, connection?.address, connection?.client?.id]) + ':'

function attemptFor(attempts, state, item) {
  const key = decisionScope(state) + JSON.stringify([item.id, item.revision])
  if (attempts.has(key)) return attempts.get(key)
  let saved = null
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key))
    if (typeof value?.commandId === 'string' && value.commandId && typeof value.approve === 'boolean') {
      saved = { commandId: value.commandId, approve: value.approve, status: value.status === 'closed' ? 'closed' : 'unknown' }
    }
  } catch { /* The authorized list remains usable when browser storage is unavailable. */ }
  const source = createSource(saved)
  const record = { ...source, update(value) {
    if (attempts.get(key) !== record) return
    source.set(value)
    try {
      // A reload must reconcile an in-flight choice through the same native command.
      if (!value) window.sessionStorage.removeItem(key)
      else window.sessionStorage.setItem(key, JSON.stringify({ ...value, status: value.status === 'sending' ? 'unknown' : value.status }))
    } catch { /* Retry identity also survives row changes in memory. */ }
  } }
  attempts.set(key, record)
  return record
}

function clearAttempts(attempts, state) {
  const scope = decisionScope(state)
  for (const key of attempts.keys()) if (key.startsWith(scope)) attempts.delete(key)
  try {
    for (const key of Object.keys(window.sessionStorage)) if (key.startsWith(scope)) window.sessionStorage.removeItem(key)
  } catch { /* Storage is unavailable. */ }
}

function NativeDecision({ item, decide, remote, attempt }) {
  const approval = item.kind === 'approval'
  const pending = useSyncExternalStore(attempt.subscribe, attempt.getSnapshot)
  const status = pending?.status ?? 'ready'
  async function submit(approve) {
    const current = attempt.getSnapshot()
    if (remote || current?.status === 'sending' || current?.status === 'closed' || current && current.approve !== approve) return
    const choice = current ?? { commandId: crypto.randomUUID(), approve }
    attempt.update({ ...choice, status: 'sending' })
    try {
      await decide(item, choice)
      attempt.update({ ...choice, status: 'closed' })
    } catch (error) {
      // A pause can temporarily block a proposal without changing its revision. An unclaimed choice can be made again.
      if (!approval && (error.code === 'PROPOSAL_STALE' || error.code === 'WORK_VERSION_CHANGED')) attempt.update(null)
      else attempt.update({ ...choice, status: changed.has(error.code) || revoked.has(error.code) ? 'closed' : 'unknown' })
    }
  }
  const disabled = status === 'sending' || status === 'closed'
  return h('div', { className: 'bt-decision-native' },
    item.goal && h('h3', null, item.goal), approval ? h(Operation, item) : h(Proposal, { item }),
    approval && h('p', null, t(item.operation.risk === 'high' || item.reason === 'high-risk-confirmation'
      ? 'High-risk actions require approval every time.' : 'Approval applies to this operation once.')),
    remote ? h('p', null, t('Open the local product window to decide.')) : h('div', { className: 'bt-decision-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-send', disabled: disabled || pending?.approve === false,
        onClick: () => void submit(true) }, t(approval ? 'Approve once' : 'Approve proposal')),
      h('button', { type: 'button', className: 'bt-soft', disabled: disabled || pending?.approve === true,
        onClick: () => void submit(false) }, t(approval ? 'Decline' : 'Reject proposal'))),
    status === 'unknown' && h('p', { role: 'alert' }, t('Decision unconfirmed. Retry the same choice to check it.')),
    status === 'closed' && h('p', { role: 'status' }, t('This decision has changed. Refresh to check its status.')))
}

function DecisionRow({ item, state, edits, call, onSettled, onFailure, onOpen, redact, decide, expanded, attempts, openConnectors }) {
  const { work, question, kind, operation } = item
  const review = kind === 'review'
  const open = event => onOpen({ ...work, kind: review ? 'result' : 'work',
    ...(review ? { reportId: item.reportId, resultVersion: item.resultVersion } : {}) }, event.currentTarget)
  return h('li', { 'data-decision-id': item.id, 'data-decision-revision': item.revision,
    'data-work-item-id': work?.workItemId, className: 'bt-decision-row' },
    h('div', { className: 'bt-decision-meta' }, h('span', null,
      [t(filters[kind]), item.projectName, item.conversationTitle || work?.conversationId].filter(Boolean).join(' · ')),
    h(Timestamp, { value: item.createdAt }),
    work && !review && h('button', { type: 'button', className: 'bt-soft', 'data-open-work': work.workItemId,
      onClick: open }, t('Open work'))),
    kind === 'question' && operation && h(Operation, item),
    kind === 'question' && (question ? h(MainQuestion, { control: question, goal: item.goal, expanded, edits, openConnectors,
      state: { ...state, conversationId: work.conversationId }, call, onFailure, onSettled: () => onSettled(item), redact })
      : h('div', { className: 'bt-decision-missing' }, item.goal && h('h3', null, item.goal), h('strong', null, item.title),
        h('p', null, t('The question record is incomplete. Open the work to check its source.')))),
    review && h('div', { className: 'bt-decision-review' }, h('h3', null, item.goal),
      h('button', { type: 'button', className: 'bt-soft bt-send', 'data-open-work': work.workItemId, onClick: open }, t('Review result'))),
    (kind === 'approval' || kind === 'supervision') && h(NativeDecision, { item, decide, remote: state.connection?.connected,
      attempt: attemptFor(attempts, state, item) }))
}

function Resolved({ resolved, dismiss, archived }) {
  return h('div', { className: 'bt-decision-resolved', role: 'status', tabIndex: -1 },
    h('div', null, h('strong', null, t(outcomes[resolved.status] ?? outcomes.unavailable)),
      archived && resolved.status !== 'archived' && h('span', null, t('Archived conversation')),
      resolved.answeredAt && h(Timestamp, { value: resolved.answeredAt }),
      resolved.title && h('p', null, resolved.title), resolved.answerText && h('p', null, resolved.answerText)),
    h('button', { type: 'button', className: 'bt-soft', onClick: dismiss }, t('Dismiss')))
}

const rowButton = row => row?.querySelector('.bt-question-header') ?? row?.querySelector('.bt-decision-actions button:enabled')
  ?? row?.querySelector('[data-open-work]')
const rowsIn = list => [...list.querySelectorAll('[data-decision-id]')]

function Center({ state, call, edits, redact, onOpen, onSettled, onRevoked, focusId, initialKind, position, attempts,
  notification, onShowAll, openConnectors }) {
  const { instanceId } = state.binding
  const [kind, setKind] = useState(initialKind ?? 'all')
  const [page, setPage] = useState(null)
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const list = useRef(null)
  const selected = useRef(null)
  const active = useRef(false)
  const request = useRef(null)
  const verifications = useRef(new Set())
  const newerPosition = useRef(0)
  const restore = useRef(null)
  const refresh = useRef(null)
  const query = useRef({ kind, focusId })

  function revoke(error) {
    if (!active.current) return true
    if (!revoked.has(error.code)) return false
    active.current = false
    request.current?.abort()
    for (const controller of verifications.current) controller.abort()
    edits.clear(state)
    clearAttempts(attempts, state)
    setPage(null)
    setNotice(null)
    setBusy(false)
    setFailure('Access to pending decisions was revoked.')
    onRevoked?.(error)
    return true
  }

  async function read({ kind, after, focusId }, signal) {
    const result = await call('decision-center', { instanceId, ...(kind !== 'all' ? { kind } : {}),
      ...(after ? { after } : {}), ...(focusId ? { focusId } : {}), ...(notification ? { notice: notification } : {}) }, signal)
    if (result?.instanceId !== instanceId || result.kind !== kind || !result.counts || !Array.isArray(result.items)
      || result.items.some(item => !item.id || !item.revision || !Object.hasOwn(filters, item.kind)
        || kind !== 'all' && item.kind !== kind || item.work && item.work.instanceId !== instanceId)) {
      throw new Error('Invalid decision scope')
    }
    if (notification) {
      const [item] = result.items
      if (notification.instanceId !== instanceId || notification.kind !== kind || notification.focusId !== focusId
        || !['current', 'archived', 'resolved', 'expired', 'unavailable'].includes(result.noticeStatus)) {
        throw Object.assign(new Error('Cannot verify notification'), { code: 'UNSUPPORTED_ENDPOINT' })
      }
      if (result.noticeStatus === 'current') {
        if (result.items.length !== 1 || item.id !== focusId || item.revision !== notification.revision) {
          throw new Error('Invalid notification target')
        }
      } else if (result.items.length || !result.resolved) throw new Error('Invalid notification result')
    }
    return result
  }

  async function load(next, mode = 'refresh') {
    if (!active.current) return
    request.current?.abort()
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    query.current = next
    setBusy(true)
    setFailure(null)
    if (mode === 'filter' || mode === 'page') {
      setKind(next.kind)
      setPage(null)
      setNotice(null)
    }
    try {
      let result
      try { result = await read(next, signal) }
      catch (error) {
        if (signal.aborted || error.code !== 'WORK_VERSION_CHANGED' || !next.after) throw error
        result = await read({ kind: next.kind, focusId: next.anchor }, signal)
      }
      if (signal.aborted || !active.current) return
      const rows = rowsIn(list.current)
      const focused = document.activeElement?.closest('[data-decision-id]')
      const index = rows.indexOf(focused)
      const top = list.current.getBoundingClientRect().top
      const anchor = rows.find(row => row.getBoundingClientRect().bottom > top)
      restore.current = { index, focused, anchor, offset: anchor && anchor.getBoundingClientRect().top - top,
        select: mode === 'open' ? next.focusId : undefined, start: mode === 'page' || mode === 'filter' }
      if (notification) setNotice(result.resolved ?? null)
      else if (result.resolved && (mode === 'open' || mode === 'settle' || index >= 0 && focused.dataset.decisionId === next.focusId)) {
        setNotice(result.resolved)
      }
      if (!notification) query.current = { kind: next.kind, focusId: result.items.find(item => item.id === next.focusId)?.id ?? result.items[0]?.id }
      setPage(result)
      if (newerPosition.current > result.position) {
        newerPosition.current = 0
        void load(query.current)
      }
    } catch (error) {
      if (signal.aborted || revoke(error)) return
      setPage(null)
      setNotice(null)
      setFailure(['UNAVAILABLE', 'UNSUPPORTED_ENDPOINT', 'UNKNOWN_ENDPOINT', 'PRODUCT_ENDPOINT_UNKNOWN', 'HTTP_404'].includes(error.code)
        ? 'This Host does not support the decision center.' : 'Could not refresh pending decisions.')
    } finally {
      if (!signal.aborted) { request.current = null; setBusy(false) }
    }
  }

  useLayoutEffect(() => {
    refresh.current = () => {
      if (document.hidden || request.current || !active.current) return
      const focused = document.activeElement?.closest('[data-decision-id]')
      const anchor = list.current.contains(focused) && focused?.dataset.decisionId
      void load(anchor ? { kind: query.current.kind, focusId: anchor } : query.current)
    }
  })
  useLayoutEffect(() => {
    active.current = true
    void load(query.current, 'open')
    const check = () => refresh.current()
    window.addEventListener('online', check)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    const timer = window.setInterval(check, 15000)
    return () => {
      active.current = false
      request.current?.abort()
      for (const controller of verifications.current) controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [])
  useLayoutEffect(() => {
    if (request.current) newerPosition.current = position ?? 0
    else if (page && position > page.position && active.current) refresh.current()
  }, [position])
  useLayoutEffect(() => {
    if (state.workRefresh && active.current) refresh.current()
  }, [state.workRefresh])
  useLayoutEffect(() => {
    const target = restore.current
    if (!page || !target) return
    restore.current = null
    const rows = rowsIn(list.current)
    if (target.start) list.current.scrollTop = 0
    else if (target.anchor?.isConnected) {
      list.current.scrollTop += target.anchor.getBoundingClientRect().top - list.current.getBoundingClientRect().top - target.offset
    }
    if (target.select) {
      const row = rows.find(row => row.dataset.decisionId === target.select)
      const button = rowButton(row) ?? list.current.querySelector('.bt-decision-resolved')
      button?.focus({ preventScroll: true })
      button?.scrollIntoView?.({ block: 'nearest' })
    } else if (target.index >= 0 && !target.focused.isConnected || target.start && document.activeElement === document.body) {
      const index = Math.max(0, Math.min(rows.length - 1, target.index))
      const control = rowButton(rows[index]) ?? list.current.querySelector('.bt-decision-resolved') ?? selected.current
      control?.focus()
    }
  }, [page])

  async function settled(item) {
    if (!active.current) return
    const current = query.current
    const visible = rowsIn(list.current).some(row => row.dataset.decisionId === item.id)
    await load(visible ? { kind: current.kind, focusId: item.id } : current, 'settle')
    if (active.current) {
      try { await onSettled?.() }
      catch (error) { if (!revoke(error)) setFailure('Could not refresh pending decisions.') }
    }
  }

  async function decide(item, { commandId, approve }) {
    const controller = new AbortController()
    verifications.current.add(controller)
    try {
      // A proposal may have expired while its row was open. Recheck both choices before the native command.
      const fresh = await read({ kind: item.kind, focusId: item.id }, controller.signal)
      if (!active.current || controller.signal.aborted || !rowsIn(list.current).some(row => row.dataset.decisionId === item.id
        && row.dataset.decisionRevision === item.revision)) {
        throw Object.assign(new Error('Decision verification interrupted'), { code: 'ABORTED' })
      }
      if (!fresh.items.some(row => row.id === item.id && row.revision === item.revision)) {
        throw Object.assign(new Error('Decision changed'), { code: 'WORK_VERSION_CHANGED' })
      }
      const command = { instanceId, commandId, fingerprint: item.fingerprint }
      if (item.kind === 'approval') {
        await call('operation-approval-decide', { ...command, approvalId: item.approvalId, policyRevision: item.policyRevision,
          approved: approve, reusable: false })
      } else {
        await call('supervision-decide', { ...command, proposalId: item.proposalId, decision: approve ? 'approve' : 'reject' })
      }
    } catch (error) {
      revoke(error)
      throw error
    } finally {
      verifications.current.delete(controller)
      await settled(item)
    }
  }

  function navigate(event) {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey
      || !event.target.matches('.bt-question-header,[data-open-work],.bt-decision-actions button')) return
    const rows = rowsIn(list.current)
    const index = rows.indexOf(event.target.closest('[data-decision-id]'))
    const destination = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 }[event.key]
    const button = rowButton(rows[destination])
    if (button) { event.preventDefault(); button.focus() }
  }

  const counts = page?.counts
  const total = counts?.[kind === 'all' ? 'total' : kind]
  const pageButton = (after, label) => h('button', { type: 'button', className: 'bt-soft', disabled: !after || busy,
    onClick: () => void load({ kind, after, anchor: page.items[0]?.id }, 'page') }, t(label))
  return h('section', { className: 'bt-decisions', 'aria-label': t('Decision center') },
    h('div', { className: 'bt-decision-filters', role: 'group', 'aria-label': t('Filter pending decisions') },
      notification ? h('button', { type: 'button', className: 'bt-soft', ref: selected, onClick: onShowAll }, t('All pending'))
        : Object.entries(filters).map(([key, title]) => h('button', { key, type: 'button', className: 'bt-soft',
        ref: key === kind ? selected : undefined, 'aria-pressed': key === kind, 'data-decision-filter': key,
        onClick: () => { if (key !== kind) void load({ kind: key }, 'filter') } },
      t(title), counts && h('span', null, counts[key === 'all' ? 'total' : key]))),
      h('button', { type: 'button', className: 'bt-soft', disabled: busy || !active.current && !!failure,
        onClick: () => void load(query.current) }, t('Refresh'))),
    h('div', { className: 'bt-decision-scroll', ref: list, onKeyDown: navigate, 'aria-busy': busy },
      notice && h(Resolved, { resolved: notice, archived: page?.noticeStatus === 'archived',
        dismiss: notification ? onShowAll : () => { setNotice(null); selected.current?.focus() } }),
      failure && h('p', { role: 'alert' }, t(failure)),
      !page && busy && h('p', { role: 'status' }, t('Loading…')),
      page && !notification && !page.items.length && h('p', { role: 'status' }, t(counts.total ? 'No pending items match this filter.' : 'No pending decisions.')),
      page?.items.length ? h('ul', null, page.items.map(item => h(DecisionRow, { key: item.revision,
        item, state, call, edits, onOpen, decide, onSettled: settled, onFailure: revoke, redact, attempts, openConnectors,
        expanded: item.id === focusId }))) : null),
    page && !notification && (page.previous || page.cursor) && h('div', { className: 'bt-decision-pages' },
      pageButton(page.previous, 'Previous'), h('span', null, t('{first}–{last} of {total}', {
        first: page.offset + 1, last: page.offset + page.items.length, total })), pageButton(page.cursor, 'Next')))
}

export function DecisionCenter(props) {
  const attempts = useRef(new Map())
  const { state, scopeKey, initialKind, focusId } = props
  if (!state.binding) return null
  const { binding, connection } = state
  const key = JSON.stringify([scopeKey, binding.instanceId, binding.mainId, state.conversationId, connection?.address,
    connection?.connected, connection?.client?.id, connection?.capabilities, initialKind, focusId, props.notification?.key, props.visit])
  return h(Center, { ...props, key, attempts: attempts.current })
}
