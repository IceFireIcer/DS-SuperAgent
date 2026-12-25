import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon } from './icons.js'
import { t } from './i18n.js'
import { activityAccessError } from './return-summary.js'
import { UsageHeatmap } from './usage-heatmap.js'
import { useDashboardWork } from './dashboard-work.js'

const titles = { recent: 'Recent tasks', context: 'Context', progress: 'Task progress', models: 'Models', channels: 'Message channels' }
const needsConversation = new Set(['recent', 'context', 'progress'])

export function DashboardCard({ id, title, position, onOpen, disabledReason, children }) {
  const enabled = Boolean(onOpen && !disabledReason)
  const open = event => {
    const trigger = event.currentTarget
    const page = trigger.closest('.bt-runtime-health')
    position.returnTo = { card: id, scrollTop: page.scrollTop, height: page.scrollHeight }
    onOpen(trigger)
  }
  return h('button', { type: 'button', className: 'bt-health-card', 'data-health-card': id,
    disabled: !enabled, onClick: enabled ? open : undefined },
  h('span', { className: 'bt-health-heading' }, title, enabled ? h(ChevronRightIcon) : null),
  children,
  disabledReason ? h('span', { className: 'bt-health-note' }, disabledReason) : null)
}

export function DashboardReturn({ onReturn }) {
  return h('div', { className: 'bt-health-return' },
    h('button', { type: 'button', className: 'bt-soft', onClick: onReturn }, h(ChevronLeftIcon), t('Back to dashboard')))
}

function useUsageReport({ instanceId, call, onRevoked, allowed, remote, refreshKey }) {
  const [usage, setUsage] = useState({ loading: true })
  useEffect(() => {
    // The paired Host gateway has no usage-breakdown read. Never substitute local usage.
    if (!allowed || remote || !call) return
    const controller = new AbortController()
    const { signal } = controller
    async function read() {
      setUsage(previous => ({ report: previous.report, loading: true }))
      try {
        const report = await call('usage-breakdown', { instanceId }, signal)
        if (signal.aborted) return
        if (report?.instanceId != null && report.instanceId !== instanceId) {
          setUsage({ error: 'Access denied.' })
          return
        }
        if (!['none', 'available', 'partial'].includes(report?.coverage?.status)) {
          setUsage({ error: 'Usage unavailable.' })
          return
        }
        const { createdAt, hourly, coverage } = report
        setUsage({ report: { createdAt, hourly, coverage } })
      } catch (error) {
        if (signal.aborted) return
        const denied = activityAccessError(error)
        if (denied || error?.code === 'FORBIDDEN' || error?.code === 'PERMISSION_DENIED' || error?.message === 'Access denied.') {
          setUsage({ error: 'Access denied.' })
          if (denied && !['ACCESS_DENIED', 'ACTOR_NOT_ALLOWED'].includes(error?.code)) onRevoked?.(denied)
        } else if (['UNAVAILABLE', 'NOT_FOUND', 'HTTP_404', 'UNSUPPORTED_CAPABILITY'].includes(error?.code)) {
          setUsage({ error: 'Usage unavailable.' })
        } else {
          setUsage(previous => ({ report: previous.report, error: 'Could not load usage.' }))
        }
      }
    }
    void read()
    return () => controller.abort()
  }, [instanceId, call, onRevoked, allowed, remote, refreshKey])
  if (!allowed) return { error: 'Access denied.' }
  if (remote || !call) return { error: 'Usage unavailable.' }
  return usage
}

function DashboardUsage({ usage, offline }) {
  const { report, error, loading } = usage
  const stale = report && (error || offline)
  const message = [error && t(error), stale && t('Out of date')].filter(Boolean).join(' · ')
  return h('div', { className: 'bt-dashboard-usage', 'aria-busy': Boolean(loading) },
    report ? h(UsageHeatmap, { compact: true, now: report.createdAt, rows: report.hourly, coverage: report.coverage })
      : h('h2', null, t('Active days (UTC)')),
    message || loading && !report ? h('p', { className: 'bt-health-note', role: 'status' }, message || t('Loading…')) : null)
}

export function Dashboard({ position, instanceId, conversationId, mainId, call, onRevoked, allowed, remote, offline,
  openRecent, openProgress, refreshMembers, memberStatus, monitor, runtimeLoading, notices, cards = {} }) {
  const title = useRef(null)
  const [saved] = useState(() => position.returnTo)
  const [refreshKey, setRefreshKey] = useState(0)
  const usage = useUsageReport({ instanceId, call, onRevoked, allowed, remote, refreshKey })
  const work = useDashboardWork({ instanceId, conversationId, mainId, call: openRecent || openProgress ? call : undefined,
    allowed, offline, onRevoked, refreshKey, openRecent, openProgress })
  const busy = Boolean(usage.loading || runtimeLoading || work.loading || memberStatus === 'loading')
  useEffect(() => {
    if (allowed) void monitor.read()
  }, [allowed, monitor, refreshKey])
  useEffect(() => {
    if (allowed && conversationId && !offline) void refreshMembers?.()
  }, [allowed, conversationId, offline, refreshKey, refreshMembers])
  useLayoutEffect(() => {
    position.returnTo = null
    const page = title.current.closest('.bt-runtime-health')
    const card = saved && [...page.querySelectorAll('[data-health-card]:enabled')].find(node => node.dataset.healthCard === saved.card)
    if (saved) page.scrollTop = saved.scrollTop
    const target = card ?? title.current
    target.focus({ preventScroll: true })
  }, [position, saved])

  // Reserve the original scroll range while the report is loading on return.
  const style = saved && !refreshKey && usage.loading ? { minHeight: saved.height, alignContent: 'start' } : undefined
  return h('div', { className: 'bt-runtime-health' }, h('div', { className: 'bt-health-inner', style },
    h('div', { className: 'bt-health-header' }, h('h1', { tabIndex: -1, ref: title }, t('Dashboard')),
      h('button', { type: 'button', className: 'bt-soft', disabled: !allowed || busy || offline, 'aria-busy': busy,
        onClick: () => setRefreshKey(key => key + 1) }, t(busy ? 'Checking…' : 'Refresh'))),
    h(DashboardUsage, { usage, offline }),
    notices ? h('p', { className: 'bt-health-note', role: 'status' }, notices) : null,
    h('div', { className: 'bt-health-grid' }, Object.entries(titles).map(([id, title]) => {
      const card = allowed ? cards[id] ?? work.cards[id] : undefined
      const blocked = !allowed ? t('Access denied.') : !conversationId && needsConversation.has(id) ? t('Select a conversation first.') : null
      return h(DashboardCard, { key: id, id, position, title: t(title), onOpen: card?.onOpen,
        disabledReason: blocked || (card ? card.disabledReason : t('Unavailable')) }, blocked ? null : card?.children)
    }))))
}

export const DASHBOARD_CSS = `
.bt-runtime-health{min-height:0;min-width:0;flex:1;overflow-y:auto;overflow-x:hidden;container-type:inline-size;scrollbar-gutter:stable;overscroll-behavior:contain;background:var(--bt-main)}
.bt-health-inner{box-sizing:border-box;max-width:1120px;margin-inline:auto;padding:24px 32px 48px;display:grid;grid-template-columns:minmax(0,1fr);gap:16px;overflow-wrap:anywhere;color:var(--bt-ink)}
.bt-health-header,.bt-health-heading{display:flex;align-items:center;justify-content:space-between;gap:8px}
.bt-health-header h1{margin:0;font-size:22px;line-height:28px;font-weight:600;outline:none}
.bt-health-note{font-size:var(--bt-font-small);line-height:16px;color:var(--bt-ink-2);margin:0}
.bt-dashboard-usage,.bt-health-card{min-width:0;box-sizing:border-box;padding:16px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-card);background:var(--bt-card);font-variant-numeric:tabular-nums}
.bt-dashboard-usage{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:8px}
.bt-dashboard-usage .bt-us-heat{padding:0}
.bt-dashboard-usage h2,.bt-health-heading{margin:0;font-size:15px;line-height:20px;font-weight:600}
.bt-dashboard-usage .bt-us-heat-scroll>:is(.bt-us-heat-months,.bt-us-heat-plot){min-width:580px}
.bt-health-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.bt-health-card{display:flex;flex-direction:column;align-items:stretch;gap:12px;min-height:144px;font:inherit;color:inherit;text-align:start;white-space:normal;overflow-wrap:anywhere;cursor:pointer}
.bt-health-card[data-health-card=channels]{grid-column:span 2}
.bt-health-card>*{min-width:0}
.bt-health-card:disabled{cursor:default;opacity:1}
.bt-health-card:enabled:hover{border-color:var(--bt-line-2);background:var(--bt-surface-hover,var(--bt-hover))}
.bt-health-heading svg{flex:none;color:var(--bt-ink-2)}
.bt-health-return{display:flex;align-items:center;padding:8px 16px}
.bt-runtime-health button:focus-visible,.bt-health-return button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
@container (max-width:920px){
  .bt-health-inner{padding:16px 16px 32px;gap:12px}
  .bt-health-grid{gap:12px}
  .bt-dashboard-usage,.bt-health-card{padding:12px}
}
`
