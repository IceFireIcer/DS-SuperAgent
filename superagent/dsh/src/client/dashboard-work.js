import { createElement as h, useEffect, useState } from 'react'
import { t } from './i18n.js'
import { activityAccessError } from './return-summary.js'
import { workStatusCopy } from './work-feedback.js'

const recentCriteria = { scope: 'conversation', sort: 'recent' }
const sections = [
  ['active', 'In progress'], ['decisions', 'Needs a decision'],
  ['review', 'Ready for acceptance'], ['blocked', 'Blocked work'],
]

export function prepareRecentWork(position) {
  // Keep unsent feedback when leaving a filtered or historical board.
  position.history.set(null)
  position.showInList()
  position.change({ ...recentCriteria, filter: '', query: '', projectId: '', originConversationId: '', source: '', deviceId: '' })
}

function recentTasks(page, { instanceId, conversationId, mainId }) {
  if (!Array.isArray(page?.items)) throw new Error('Invalid work board')
  if (page.instanceId != null && page.instanceId !== instanceId || page.scope != null && page.scope !== 'conversation'
    || page.conversationId != null && page.conversationId !== conversationId
    || page.items.some(item => item.conversationId !== conversationId || mainId && item.mainId !== mainId)) return null
  // Preserve the board's ordering, including its tie-break for equal creation times.
  return page.items.slice(0, 3).map(item => ({ id: item.id, title: item.goal,
    status: item.detail === 'stopping' ? 'stopping' : item.status ?? item.detail ?? 'unconfirmed' }))
}

function progressTotals(summary, { instanceId, conversationId }) {
  if (!Array.isArray(summary?.sections)) throw new Error('Invalid collaboration summary')
  if (summary.instanceId !== instanceId || summary.conversationId !== conversationId || summary.scope !== 'conversation') return null
  return sections.map(([id]) => {
    const section = summary.sections.find(item => item.id === id)
    if (!section) return 0
    if (!Number.isSafeInteger(section.total) || section.total < 0) throw new Error('Invalid work total')
    return section.total
  })
}

const rowStyle = { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }
const titleStyle = { minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }
const note = text => h('span', { className: 'bt-health-note' }, text)

function recentRows(tasks) {
  if (!tasks.length) return note(t('No tasks yet'))
  return tasks.map(({ id, title, status }) => h('span', { key: id, style: rowStyle },
    h('span', { style: titleStyle, title }, title || t('Work item')),
    h('span', { className: 'bt-health-note', style: { maxWidth: '55%' } }, status === 'paused' ? t('Paused') : workStatusCopy(status))))
}

function progressRows(totals) {
  if (!totals.some(Boolean)) return note(t('No tasks in progress'))
  return sections.map(([id, label], index) => h('span', { key: id, style: rowStyle }, note(t(label)), h('span', null, totals[index])))
}

export function useDashboardWork({ instanceId, conversationId, mainId, scopeKey, call, allowed, offline, onRevoked,
  refreshKey = 0, openRecent, openProgress }) {
  const key = JSON.stringify([scopeKey, instanceId, conversationId, mainId])
  const [state, setState] = useState({})
  const blocked = !allowed || !instanceId ? 'Access denied.' : !conversationId ? 'Select a conversation first.' : !call ? 'Unavailable' : null
  useEffect(() => {
    if (blocked) {
      setState({})
      return
    }
    if (offline) return
    const controller = new AbortController()
    const { signal } = controller
    const address = { instanceId, conversationId, scope: 'conversation' }
    setState(previous => ({ key, refreshKey,
      recent: { loading: true, data: previous.key === key ? previous.recent?.data : undefined },
      progress: { loading: true, data: previous.key === key ? previous.progress?.data : undefined } }))

    async function read(id, endpoint, payload, project) {
      try {
        const response = await call(endpoint, payload, signal)
        if (signal.aborted) return
        const data = project(response, { instanceId, conversationId, mainId })
        setState(current => ({ ...current, [id]: data ? { data } : { disabled: 'Access denied.' } }))
      } catch (error) {
        if (signal.aborted) return
        const denied = activityAccessError(error)
        // Electron may forward only the Host's revocation message over IPC.
        if (denied && !['ACCESS_DENIED', 'ACTOR_NOT_ALLOWED'].includes(error?.code)) {
          controller.abort()
          setState({ key, refreshKey, denied: true })
          onRevoked?.(denied)
          return
        }
        const unavailable = ['UNAVAILABLE', 'NOT_FOUND', 'HTTP_404', 'UNSUPPORTED_CAPABILITY'].includes(error?.code)
          || error?.message?.endsWith('The product request contains unsupported fields.')
        const disabled = denied || ['FORBIDDEN', 'PERMISSION_DENIED'].includes(error?.code) || error?.message === 'Access denied.'
          ? 'Access denied.' : unavailable ? 'Unavailable' : null
        setState(current => ({ ...current, [id]: disabled ? { disabled } : { data: current[id].data, failed: true } }))
      }
    }
    void read('recent', 'work-board', { ...address, ...recentCriteria, limit: 3 }, recentTasks)
    void read('progress', 'collaboration-summary', { ...address, limit: 1 }, progressTotals)
    return () => controller.abort()
  }, [key, instanceId, conversationId, mainId, call, blocked, offline, onRevoked, refreshKey])

  const current = state.key === key ? state : {}
  const loading = !blocked && !offline && (current.refreshKey !== refreshKey || Boolean(current.recent?.loading || current.progress?.loading))
  function card(source, render, onOpen, failure) {
    const reason = blocked || (current.denied && 'Access denied.') || source?.disabled || (offline && 'Offline') || (!onOpen && 'Unavailable')
    const data = !blocked && source?.data
    const status = [source?.failed && t(failure), data && (source.failed || offline) && t('Out of date'),
      !reason && !data && !source?.failed && t('Loading…')].filter(Boolean).join(' · ')
    return { onOpen: reason ? undefined : onOpen, disabledReason: reason ? t(reason) : null,
      children: h('span', { style: { display: 'grid', gap: 8 }, 'aria-busy': Boolean(!reason && source?.loading) },
        data ? render(data) : null, status ? note(status) : null) }
  }
  return { loading, cards: {
    recent: card(current.recent, recentRows, openRecent, 'Could not refresh Work.'),
    progress: card(current.progress, progressRows, openProgress, 'Could not load the collaboration overview.'),
  } }
}
