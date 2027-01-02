import { createElement as h, useId, useLayoutEffect, useRef, useState } from 'react'
import { COLLABORATION_OVERVIEW_CSS as overviewStyles } from './collaboration-overview-styles.js'
import { ChatsIcon, CheckIcon, ChevronRightIcon, ClockIcon, GaugeIcon, InfoIcon } from './icons.js'
import { workStatusCopy } from './work-feedback.js'
import { dateLocale, t } from './i18n.js'
import { activityAccessError, ReturnSummary, RETURN_SUMMARY_CSS } from './return-summary.js'
import { roleName } from './roles.js'
import { MenuSelect } from './menu-select.js'

export const COLLABORATION_OVERVIEW_CSS = overviewStyles + RETURN_SUMMARY_CSS

const headings = {
  decisions: 'Needs your decision', review: 'Ready for acceptance', blocked: 'Blocked work',
  active: 'In progress', preparations: 'Background preparations',
}
const sectionIcons = { decisions: ChatsIcon, review: CheckIcon, blocked: InfoIcon, active: GaugeIcon, preparations: ClockIcon }
const scopes = { project: 'Current project', conversation: 'Current conversation', all: 'All projects' }
const workerGroups = { decision: 'Needs your decision', review: 'Ready for acceptance', running: 'Running work',
  queued: 'Queued', internal: 'Internal wait', ended: 'Ended', unknown: 'Status unconfirmed' }
const workerReasons = { 'worker-background': 'Waiting for background work', 'environment-waiting': 'Waiting for an execution environment',
  'setup-pending': 'Preparing', 'recovery-pending': 'Waiting for recovery', 'handoff-pending': 'Handoff requested' }

function workerStatus(row) {
  if (row.group === 'internal' && Object.hasOwn(workerReasons, row.reason)) return t(workerReasons[row.reason])
  if (row.group === 'internal' && row.status === 'paused') return t('Paused')
  if (row.group === 'ended' && ['stopped', 'failed'].includes(row.status)) return workStatusCopy(row.status)
  return t(workerGroups[row.group])
}

function validWorkers(workers, binding) {
  return workers?.counts && Array.isArray(workers.items) && workers.items.every(({ id, work, group }) =>
    id && id === work?.workItemId && work.ticketId && work.instanceId === binding.instanceId
    && work.conversationId === (binding.conversationId ?? 'main') && work.mainId === binding.mainId
    && Object.hasOwn(workerGroups, group))
}

function WorkerSummary({ workers, binding, onOpen, loading, failed, onMore }) {
  const entries = Object.entries(workerGroups)
  return h('section', { className: 'bt-collab-workers', 'aria-label': t('Current conversation Workers'), 'data-worker-summary': '', 'aria-busy': loading },
    h('h2', null, t('Current conversation Workers')),
    !validWorkers(workers, binding) ? h('p', { role: 'status' }, t('Worker summary unavailable.')) : h('div', null,
      h('p', { className: 'bt-collab-worker-counts' }, entries.filter(([key]) => workers.counts[key] > 0)
        .map(([key, label]) => h('span', { key }, t(label), ' · ', workers.counts[key]))),
      workers.items.length ? h('ul', null, workers.items.map(row => h('li', { key: row.id },
        h('button', { type: 'button', className: 'bt-soft', 'data-open-work': row.work.workItemId, disabled: loading || failed,
          onClick: event => onOpen({ ...row.work, instanceId: binding.instanceId, kind: row.result ? 'result' : 'work',
            ...(row.result ? { reportId: row.result.reportId, resultVersion: row.result.resultVersion } : {}) }, event.currentTarget) },
        h('strong', { title: row.title }, row.title), h('span', null, workerStatus(row))))))
        : h('p', null, t('No active work')),
      workers.cursor && h('button', { type: 'button', className: 'bt-soft', disabled: loading || failed, onClick: onMore }, t('More workers'))))
}

export function collaborationLanding({ reason, target, summary }) {
  if (target) return { route: 'target', target }
  if (reason === 'new') return { route: 'main' }
  if (reason !== 'cold') return { route: 'keep' }
  const counts = summary?.counts
  if (counts?.questions || counts?.workItems || counts?.resultVersions || counts?.runningWorkers) return { route: 'collaboration' }
  return summary?.recentConversationId ? { route: 'main', conversationId: summary.recentConversationId } : { route: 'main' }
}

function Totals({ counts }) {
  const entries = [
    ['questions', t('Questions')], ['workItems', t('Work items')], ['resultVersions', t('Result versions')],
    ['runningWorkers', t('Running {role} sessions', { role: roleName('worker') })],
  ]
  return h('dl', { className: 'bt-collab-totals' }, entries.map(([key, label]) =>
    h('div', { key, hidden: !counts[key] }, h('dt', null, label), h('dd', null, counts[key]))))
}

function OverviewItem({ item, binding, expanded, onToggle, onOpen }) {
  const region = useId()
  const { work, result, decisions, blocked, runId } = item
  const otherConversation = work && work.conversationId !== (binding.conversationId ?? 'main')
  const origin = work && [item.projectName, item.conversationTitle].filter(Boolean).join(' · ')
  const timestamp = item.createdAt > 0 && item.createdAt <= 8.64e15 ? new Date(item.createdAt) : null
  const actions = []
  for (const decision of decisions) {
    const question = decision.kind === 'question'
    const address = question ? { attentionId: decision.attentionId, attentionVersion: decision.attentionVersion,
      assignmentId: decision.assignmentId } : { approvalId: decision.approvalId }
    actions.push({ key: decision.id, kind: decision.kind, address, context: decision.title,
      label: question ? t('Answer question') : t('Review approval') })
  }
  if (result) actions.push({ key: 'result', kind: 'result', label: t('Review result'),
    address: { reportId: result.reportId, resultVersion: result.resultVersion } })
  if (work) actions.push({ key: 'work', kind: 'work', label: blocked ? t('Check the blocker') : t('Open work') })
  if (runId) actions.push({ key: 'preparation', kind: 'preparation', label: t('Review preparation'), address: { runId } })
  const [primary, ...others] = actions
  const button = action => h('button', { key: action.key, type: 'button', className: 'bt-soft', 'data-collab-action': action.kind,
    'data-open-work': action.kind === 'work' || action.kind === 'result' ? work?.workItemId : undefined,
    'aria-label': `${action.label} · ${action.context || item.title}`,
    onClick: event => onOpen({ instanceId: binding.instanceId, ...work, kind: action.kind, ...action.address }, event.currentTarget),
  }, action.label, action === primary && h(ChevronRightIcon))
  const title = item.title || (runId ? t('Background preparation') : t('Work item'))
  const context = primary?.context !== title ? primary?.context : null
  const evidence = blocked && item.evidence && item.evidence !== title && item.evidence !== context
  const expandable = Boolean(context || evidence || item.delivery || others.length || otherConversation)
  return h('article', { className: 'bt-collab-item', 'data-collab-item': item.id, 'data-work-item-id': work?.workItemId },
    h('div', { className: 'bt-collab-lead' },
      h('div', { className: 'bt-collab-description' },
        h('h3', null, expandable ? h('button', { type: 'button', 'aria-expanded': expanded, 'aria-controls': region,
          onClick: onToggle }, h(ChevronRightIcon), title) : title),
        h('div', { className: 'bt-collab-meta' }, origin && origin !== title && h('span', null, origin),
          timestamp && h('time', { dateTime: timestamp.toISOString() }, timestamp.toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'short' })))),
      primary && button(primary)),
    expandable && h('div', { id: region, hidden: !expanded, className: 'bt-collab-details' },
      context && h('p', null, context),
      item.delivery && h('p', { className: 'bt-collab-delivery' }, item.delivery === 'dropped' ? t('Delivery failed') : t('Delivery needs reconciliation')),
      evidence && h('details', null, h('summary', null, t('Evidence')), h('p', null, item.evidence)),
      others.map(action => action.context && action.context !== title
        ? h('div', { key: action.key }, h('span', null, action.context), button(action)) : button(action)),
      otherConversation ? h('button', { type: 'button', className: 'bt-soft', 'data-collab-action': 'conversation',
        onClick: event => onOpen({ kind: 'conversation', instanceId: binding.instanceId, conversationId: work.conversationId,
          mainId: work.mainId }, event.currentTarget) }, t('Go to original conversation')) : null))
}

function appendSection(previous, next) {
  const items = new Map(previous.items.map(row => [row.id, row]))
  for (const row of next.items) {
    const earlier = items.get(row.id)
    if (!earlier) items.set(row.id, row)
    else {
      const decisions = new Map([...earlier.decisions, ...row.decisions].map(decision => [decision.id, decision]))
      items.set(row.id, { ...row, decisions: [...decisions.values()] })
    }
  }
  return { ...next, items: [...items.values()] }
}

function Overview({ binding, call, position, onOpen, onRevoked, initialScope, initialSummary, returnSummary, refreshKey }) {
  const instanceId = binding.instanceId
  const conversationId = binding.conversationId ?? 'main'
  const [scope, setScope] = useState(initialScope ?? 'project')
  const [summary, setSummary] = useState(() => {
    if (!initialSummary || !Object.hasOwn(scopes, scope) || initialSummary.scope !== scope
      || initialSummary.instanceId !== instanceId || initialSummary.conversationId !== conversationId
      || !initialSummary.counts || !Array.isArray(initialSummary.sections)
      || !initialSummary.sections.every(section => section && Object.hasOwn(headings, section.id) && Array.isArray(section.items))) return null
    return initialSummary
  })
  // An explicit collapse must survive foreground refreshes, including when the first work item changes.
  const [selection, setSelection] = useState()
  const first = summary?.sections[0]?.items[0]
  const prompt = first?.decisions[0]?.title
  const initial = first?.delivery || (prompt && prompt !== first.title) ? first.id : null
  const expanded = selection === undefined ? initial : selection
  const [loading, setLoading] = useState(!summary)
  const [failure, setFailure] = useState(null)
  const [refresh, setRefresh] = useState(0)
  const serial = useRef(0)
  const mounted = useRef(false)
  const list = useRef(null)
  const selector = useRef(null)
  const restore = useRef(null)
  const lastRefresh = useRef(refreshKey)
  const refreshPending = useRef(false)
  const accessLost = useRef(false)

  function clearAccess(error) {
    serial.current++
    accessLost.current = error.code !== 'RETURN_SCOPE_CHANGED'
    refreshPending.current = false
    restore.current = null
    setSummary(null)
    setSelection(undefined)
    setLoading(false)
    setFailure({ revoked: error.code !== 'RETURN_SCOPE_CHANGED' })
    onRevoked?.(error)
  }

  async function load(requested, section, background = false) {
    if (accessLost.current) return
    const request = ++serial.current
    setLoading(true)
    setFailure(null)
    if (requested !== scope) {
      setScope(requested)
      setSummary(null)
      setSelection(undefined)
      list.current.scrollTop = 0
    }
    try {
      const response = await call('collaboration-summary', { instanceId, conversationId, scope: requested,
        ...(section ? { section: section.id, after: section.cursor } : {}) })
      if (serial.current !== request) return
      if (response.instanceId !== instanceId || response.conversationId !== conversationId
        || response.scope !== requested && !(requested === 'project' && !response.hasProject && response.scope === 'conversation')) {
        throw new Error('Invalid collaboration scope')
      }
      if (section?.id === 'workers') {
        if (!validWorkers(response.workers, binding) || response.scope !== 'conversation') throw new Error('Invalid worker page')
        const items = new Map(summary.workers.items.map(item => [item.id, item]))
        for (const item of response.workers.items) items.set(item.id, item)
        restore.current = { worker: response.workers.items[0]?.work.workItemId }
        setSummary({ ...summary, workers: { ...response.workers, items: [...items.values()] } })
      } else if (section) {
        const page = response.sections.find(value => value.id === section.id)
        if (!page || response.scope !== summary.scope || response.projectId !== summary.projectId) throw new Error('Invalid collaboration page')
        const merged = appendSection(section, page)
        const previous = new Set(section.items.map(item => item.id))
        const added = page.items.find(item => !previous.has(item.id))
        if (!added && page.items.length) setSelection(page.items[0].id)
        restore.current = { id: added?.id ?? page.items[0]?.id, trigger: section.id }
        setSummary({ ...summary, sections: summary.sections.map(item => item.id === section.id ? merged : item) })
      } else {
        const rows = response.sections.flatMap(group => group.items)
        setSelection(current => current && !rows.some(item => item.id === current) ? undefined : current)
        setScope(response.scope)
        setSummary(response)
        if (!background) setRefresh(value => value + 1)
      }
    } catch (error) {
      if (!mounted.current) return
      const denied = activityAccessError(error)
      if (denied && denied.code !== 'RETURN_SCOPE_CHANGED') return clearAccess(denied)
      if (serial.current !== request) return
      if (denied || error?.code === 'NOT_FOUND') clearAccess(denied ?? error)
      else setFailure({ section: error?.code === 'WORK_VERSION_CHANGED' ? undefined : section, background })
    } finally {
      if (serial.current === request) setLoading(false)
    }
  }

  useLayoutEffect(() => {
    mounted.current = true
    if (!summary) void load(scope)
    return () => {
      mounted.current = false
      serial.current++
    }
  }, [])
  useLayoutEffect(() => {
    const owner = selector.current.ownerDocument
    const foreground = () => {
      if (owner.hidden || accessLost.current) return
      if (loading) {
        refreshPending.current = true
        return
      }
      refreshPending.current = false
      // Review confirmations change personal counts without advancing the shared journal.
      void load(scope, undefined, true)
    }
    if (!Object.is(lastRefresh.current, refreshKey)) {
      lastRefresh.current = refreshKey
      refreshPending.current = true
    }
    if (refreshPending.current && !loading) foreground()
    owner.defaultView?.addEventListener('focus', foreground)
    owner.defaultView?.addEventListener('online', foreground)
    owner.addEventListener('visibilitychange', foreground)
    return () => {
      owner.defaultView?.removeEventListener('focus', foreground)
      owner.defaultView?.removeEventListener('online', foreground)
      owner.removeEventListener('visibilitychange', foreground)
    }
  }, [refreshKey, loading, scope, call])
  useLayoutEffect(() => {
    const pending = restore.current
    restore.current = null
    if (!pending || !summary) return
    if (pending.worker) {
      const target = [...list.current.querySelectorAll('[data-worker-summary] [data-open-work]')]
        .find(node => node.dataset.openWork === pending.worker)
      target?.focus({ preventScroll: true })
      target?.scrollIntoView?.({ block: 'nearest' })
      return
    }
    const active = list.current.ownerDocument.activeElement
    if (active !== list.current.ownerDocument.body && active?.dataset?.collabMore !== pending.trigger) return
    const row = [...list.current.querySelectorAll('[data-collab-item]')].find(node => node.dataset.collabItem === pending.id)
    const target = row?.querySelector('[aria-expanded], [data-collab-action]') ?? selector.current
    target.focus({ preventScroll: true })
    row?.scrollIntoView?.({ block: 'nearest' })
  }, [summary])

  const updates = summary && Number.isSafeInteger(position) && position > summary.position
  const activity = returnSummary && summary
  return h('div', { className: 'bt-collab', 'data-workbench-ready': summary && !loading && !failure ? 'collaboration' : undefined },
    h('div', { className: 'bt-collab-head' },
      h('h1', null, t('Collaboration overview')),
      summary && h(Totals, { counts: summary.counts }),
      h(MenuSelect, { ref: selector, className: 'bt-select', value: scope, label: t('Collaboration scope'),
        disabled: Boolean(failure?.revoked), onChange: value => void load(value),
        options: Object.entries(scopes).map(([key, label]) => ({ value: key, label: t(label),
          disabled: key === 'project' && summary?.hasProject === false })) }),
      h('button', { type: 'button', className: 'bt-soft', 'aria-disabled': loading, disabled: Boolean(failure?.revoked),
        onClick: () => { if (!loading) void load(scope) } }, t('Refresh'))),
    !activity && h('div', { role: 'status', className: 'bt-collab-notice' }, loading ? t('Loading…') : updates ? t('New changes available') : null),
    failure ? h('div', { role: 'alert', className: 'bt-main-error' }, failure.revoked ? t('This overview is no longer available.')
      : t('Could not load the collaboration overview.'), failure.revoked ? null : h('button', { className: 'bt-soft', type: 'button',
        onClick: () => void load(scope, failure.section, failure.background) }, t('Retry'))) : null,
    h(activity ? ReturnSummary : 'div', activity ? {
      key: JSON.stringify([scope, summary.projectId]), summary, call, onOpen, onRevoked: clearAccess, list, loading, refresh, updates,
    } : { className: 'bt-collab-list', ref: list, 'aria-busy': loading },
      summary && scope === 'conversation' && h(WorkerSummary, { workers: summary.workers, binding, onOpen, loading,
        failed: Boolean(failure || updates), onMore: () => void load(scope, { id: 'workers', cursor: summary.workers.cursor }) }),
      summary?.sections.length === 0 && h('p', { className: 'bt-empty' }, t('No pending work in this scope.')),
      summary?.sections.length > 0 && h('div', { className: 'bt-collab-groups' }, summary.sections.map(section =>
        h('section', { key: section.id, 'data-collab-section': section.id, 'aria-label': t(headings[section.id]) },
          h('h2', null, h(sectionIcons[section.id]), t(headings[section.id])),
          section.items.map(item => h(OverviewItem, { key: item.id, item, binding, expanded: expanded === item.id,
            onToggle: () => setSelection(expanded === item.id ? null : item.id), onOpen })),
          section.cursor ? h('button', { type: 'button', className: 'bt-soft', 'data-collab-more': section.id,
            'aria-disabled': loading, onClick: () => { if (!loading) void load(scope, section) } }, t('Load more')) : null)))))
}

export function CollaborationOverview(props) {
  const { binding, scopeKey, initialScope } = props
  // Changing the authorization key remounts the reader, but must never replay a previous user's cold-start page.
  const mounted = useRef(false)
  useLayoutEffect(() => { mounted.current = true }, [])
  return h(Overview, { ...props, initialSummary: mounted.current ? undefined : props.initialSummary,
    key: JSON.stringify([binding.instanceId, binding.conversationId, binding.mainId, scopeKey, initialScope]) })
}
