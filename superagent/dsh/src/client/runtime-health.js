import { createElement as h, useEffect, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { roleName } from './roles.js'
import { healthMaxAge, runtimeConnectionKey } from './runtime-monitor.js'
import { Dashboard } from './dashboard.js'
import { dashboardConnections } from './dashboard-connections.js'
import { dashboardContext } from './dashboard-context.js'

export { DASHBOARD_CSS as RUNTIME_HEALTH_CSS } from './dashboard.js'

const signs = {
  offline: 'Offline', bridge: 'Client connection unavailable', unreachable: 'Host unreachable',
  catchup: 'Catching up', unobservable: 'Not observable',
}
const time = value => new Date(value).toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'medium' })
const stopped = item => item.stop || item.status === 'stopped' || item.ranges.some(job => job.decision === 'stop')
const active = item => !stopped(item) && !['success', 'failed', 'rejected'].includes(item.status)
const unresolved = job => !['exited', 'cancelled'].includes(job.state)
const pendingStop = item => item.stop?.pending || item.stop?.state === 'stopping'
  || item.ranges.some(job => job.decision === 'stop' && unresolved(job))
const usesDevice = (item, device) => !item.deviceChanged && item.environmentKind !== 'local' && item.environmentId === device.id
const affected = item => pendingStop(item) || active(item) && item.status !== 'waiting' && (item.ranges.some(unresolved)
  || !item.ranges.length && !['waiting', 'routing'].includes(item.status) && (item.status !== 'accepted' || !!item.generation))
const roleWork = (role, work) => work.filter(item => {
  if (!active(item) || role === 'main') return false
  if (role === 'router') return item.status === 'routing' || item.status === 'accepted' && !item.generation
  return !!item.ticketId && (!!item.generation || item.status === 'waiting')
})
const modelWork = (role, work) => roleWork(role, work).filter(item => !['waiting', 'blocked'].includes(item.status)
  && !item.ranges.some(job => job.decision === 'hold' && unresolved(job)))
export function healthIndicator(runtime, main) {
  if (runtime?.connection && runtime.connection !== 'online') return t(signs[runtime.connection] ?? 'Not observable')
  if (runtime?.issue === 'storage') return `${t('Persistence')} · ${t('Unavailable')}`
  const data = runtime?.snapshot
  if (main?.state === 'degraded' && (runtime?.issue || !data?.models?.some(item => item.role === 'main' && item.state === 'unavailable'))) {
    return t('Main needs attention')
  }
  if (!data || runtime.issue || Date.now() - data.checkedAt >= healthMaxAge) return null
  if (data.devices?.some(device => device.state === 'offline' && data.work.some(item => usesDevice(item, device) && affected(item)))) {
    return t('Device offline')
  }
  const model = data.models?.find(item => item.state === 'unavailable'
    && (item.role === 'main' || modelWork(item.role, data.work).length))
  if (model) return `${t('{role} model', { role: roleName(model.role) })} · ${t('Unavailable')}`
  return null
}

function useExpired(checkedAt) {
  const [expiredAt, setExpiredAt] = useState(null)
  useEffect(() => {
    if (!Number.isFinite(checkedAt)) return
    const delay = checkedAt + healthMaxAge - Date.now()
    if (delay <= 0) return
    const timer = setTimeout(() => setExpiredAt(checkedAt), delay)
    return () => clearTimeout(timer)
  }, [checkedAt])
  return Number.isFinite(checkedAt) && (expiredAt === checkedAt || Date.now() - checkedAt >= healthMaxAge)
}

export function RuntimeHealth({ runtime, connection, instanceId, conversationId, mainId, monitor, call,
  roleNavigation, mainGeneration, memberStatus, openRecent, openProgress, refreshMembers, openContext, openModels, openChannels,
  onRevoked, position: initialPosition, cards }) {
  const [position] = useState(() => initialPosition ?? {})
  const remote = Boolean(connection?.connected)
  const allowed = Boolean(instanceId && (!remote || connection.capabilities?.includes('read')
    && (!connection.instanceId || connection.instanceId === instanceId)))
  const readOnly = remote && !connection.capabilities?.includes('command')
  const snapshot = runtime?.snapshot
  const data = allowed && snapshot?.instanceId === instanceId && (!conversationId || snapshot?.conversationId === conversationId)
    && (!mainId || snapshot?.mainId === mainId) ? snapshot : null
  const state = runtime?.connection
  const disconnected = ['offline', 'unreachable', 'bridge'].includes(state)
  const expired = useExpired(data?.checkedAt)
  const message = state === 'catchup' ? t('Catching up on original jobs and receipts…')
    : disconnected ? t(signs[state]) : runtime?.issue === 'unavailable' ? t('This Host does not provide runtime health.')
      : runtime?.issue === 'storage' ? healthIndicator(runtime) : runtime?.issue ? t('Could not refresh runtime health.') : ''
  const notices = allowed ? [
    readOnly && t('Read-only connection'), message,
    disconnected && data && t('Offline snapshot from {time}', { time: time(data.checkedAt) }),
    (expired || runtime?.issue === 'stale' && data) && t('Out of date'),
  ].filter(Boolean).join(' · ') : ''
  const key = JSON.stringify([runtimeConnectionKey(connection), connection?.capabilities, instanceId, conversationId, mainId])
  const context = dashboardContext({ roleNavigation, conversationId, mainGeneration, memberStatus, allowed,
    offline: disconnected, openContext })
  const connections = dashboardConnections({ data, allowed, offline: disconnected, readOnly, openChannels,
    openModels: remote ? undefined : openModels, loading: runtime?.loading,
    stale: Boolean(runtime?.issue) || expired })
  return h(Dashboard, { key, position, instanceId, conversationId, mainId, call, onRevoked, allowed, remote, monitor,
    openRecent, openProgress, refreshMembers, memberStatus, runtimeLoading: runtime?.loading, offline: disconnected, notices,
    cards: { context, ...connections, ...cards } })
}
