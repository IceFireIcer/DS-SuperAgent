import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'
import { Card, Row } from './product-card.js'
import { DetailList, EmptyState, InlineNotice, StatGrid } from './product-settings-components.js'
import { dateLocale, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { ROLE_IDS, roleName } from './roles.js'
import { UsageHeatmap } from './usage-heatmap.js'
import { AutomationWorkLink } from './automation-work.js'
import { BackgroundCheckpoints } from './usage-budgets.js'
import { diagnosticSummary, downloadDiagnosticSummary } from './settings-feedback.js'
import { DesktopVersions } from './desktop-versions.js'
import { ReleaseNotes, RELEASE_NOTES_CSS } from './release-notes.js'

const number = value => Number(value ?? 0).toLocaleString()
const byteCount = value => {
  const bytes = Number(value ?? 0)
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
const updateCopy = phase => ({ checking: 'Checking for updates', current: 'Up to date', available: 'Update available',
  downloading: 'Downloading update', downloaded: 'Update ready', installing: 'Preparing to install update',
  failed: 'Update check failed' }[phase] ?? 'Update status unavailable')
const coverageCopy = status => ({ none: 'No usage yet.', available: 'Included Sessions read',
  partial: 'Partial usage', unavailable: 'Usage unavailable.' }[status] ?? 'Usage unavailable.')
const purposes = { conversation: 'Conversations', planning: 'Planning usage', execution: 'Work usage', delegation: 'Subagent',
  preparation: 'Preparation', supervision: 'Supervision', classification: 'Classification', summary: 'Summary', embedding: 'Embedding', other: 'Other' }
const lanes = { foreground: 'Foreground', background: 'Background' }
const ownerName = id => ROLE_IDS.includes(id) ? roleName(id) : t(id === 'subagent' ? 'Subagent' : 'Auxiliary calls')
const purposeName = id => t(purposes[id] ?? 'Other')
const modelName = row => [row.provider, row.model].filter(Boolean).join('/') || t('Unknown model')
const fraction = (included, known) => t('{included} of {known}', { included: number(included), known: number(known) })

function usageLine(value) {
  if (!value?.calls) return t(value?.status === 'unavailable' ? 'Usage unavailable.' : 'No model calls.')
  const tokens = value.reportedCalls || value.estimatedCalls ? number(value.totalTokens) : '—'
  const line = t('{tokens} tokens · {reported} of {calls} calls reported', {
    tokens, reported: number(value.reportedCalls), calls: number(value.calls),
  })
  return value.estimatedCalls ? `${line} · ${t('Estimated')} ${number(value.estimatedCalls)}` : line
}

function costLine(cost, showBasis = false) {
  if (cost?.reason) return t(cost.reason)
  const parts = (cost?.amounts ?? []).map(({ amount, currency, kind, basis }) => {
    const value = amount.toLocaleString(dateLocale(), { maximumSignificantDigits: 10 })
    return `${t(kind === 'actual' ? 'Actual' : 'Estimated')} ${currency} ${value}${showBasis ? ` · ${basis}` : ''}`
  })
  if (cost?.unknownCalls) parts.push(t('Unknown cost for {count} calls', { count: number(cost.unknownCalls) }))
  return parts.join(' · ') || t('Cost unavailable')
}

function usageDetail(value) {
  return value?.calls && value.cost ? `${usageLine(value)} · ${costLine(value.cost)}` : usageLine(value)
}

function UsageRows({ items, label }) {
  return Object.entries(items ?? {}).map(([key, value]) => h(Row, { key, label: label(key) }, usageDetail(value)))
}

function workUsage(item) {
  if (!item.unavailableSessions) return usageDetail(item.total)
  const usage = item.total.calls ? usageDetail(item.total) : t('Usage unavailable.')
  return `${usage} · ${t('{count} Session reads unavailable', { count: number(item.unavailableSessions) })}`
}

function UsageItems({ title, items, workItems = [], onViewWork, onNavigate }) {
  return h(Card, { title }, items?.length
    ? items.map(item => h('details', { className: 'bt-usage-work', key: item.id },
      h('summary', null, h('strong', null, item.title), h('span', { className: 'bt-product-operations-note' }, workUsage(item))),
      h(AutomationWorkLink, { onViewWork, workBriefId: item.id?.startsWith('brief:') ? item.id.slice(6) : undefined,
        ticketId: item.ticketId }),
      !item.ticketId && item.id?.startsWith('proactive:') && onNavigate
        ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => onNavigate('preparations') }, t('Proactive preparation')) : null,
      workItems.filter(child => child.workId === item.id).map(child => h(Row, { key: child.id, label: child.title }, workUsage(child),
        child.ticketId && child.ticketId !== item.ticketId ? h(AutomationWorkLink, { onViewWork, ticketId: child.ticketId }) : null)),
      h(UsageRows, { items: item.roles, label: ownerName }), h(UsageRows, { items: item.purposes, label: purposeName }),
      item.total.cost ? h(Row, { label: t('Price basis'), stack: true }, costLine(item.total.cost, true)) : null))
    : h(EmptyState, { title: t('No attributed work usage.') }))
}

function sumUsage(rows) {
  const cost = { amounts: [], actualCalls: 0, estimatedCalls: 0, unknownCalls: 0, missingUsageCalls: 0, missingPriceCalls: 0 }
  const total = { calls: 0, reportedCalls: 0, estimatedCalls: 0, totalTokens: 0, cost }
  for (const { usage } of rows) {
    for (const key of ['calls', 'reportedCalls', 'estimatedCalls', 'totalTokens']) total[key] += usage[key] ?? 0
    for (const key of ['actualCalls', 'estimatedCalls', 'unknownCalls', 'missingUsageCalls', 'missingPriceCalls']) cost[key] += usage.cost?.[key] ?? 0
    for (const amount of usage.cost?.amounts ?? []) {
      const prior = cost.amounts.find(value => value.basis === amount.basis && value.kind === amount.kind && value.currency === amount.currency)
      if (prior) prior.amount += amount.amount
      else cost.amounts.push({ ...amount })
    }
  }
  return total
}

function groupUsage(rows, key) {
  const groups = new Map()
  for (const row of rows) {
    const id = row[key]
    if (!id) continue
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(row)
  }
  return Object.fromEntries([...groups].map(([id, entries]) => [id, sumUsage(entries)]))
}

function filteredUsage(report, rows) {
  const total = sumUsage(rows)
  const itemTotals = groupUsage(rows, 'itemId')
  const works = (report.works ?? []).filter(item => itemTotals[item.id]).map(item => ({
    id: item.id, workId: item.workId, title: item.title, ticketId: item.ticketId, total: itemTotals[item.id],
  }))
  const byWork = (report.byWork ?? []).flatMap(work => {
    const entries = rows.filter(row => row.workId === work.id)
    return entries.length ? [{ id: work.id, title: work.title, ticketId: work.ticketId, total: sumUsage(entries),
      roles: groupUsage(entries, 'owner'), purposes: groupUsage(entries, 'kind') }] : []
  })
  return { total, cost: total.cost, byWork, works, roles: groupUsage(rows, 'owner'), purposes: groupUsage(rows, 'kind'),
    lanes: groupUsage(rows, 'lane'), unattributed: sumUsage(rows.filter(row => !row.workId)) }
}

function UsageBreakdown({ report, onViewWork, onNavigate }) {
  const [filters, setFilters] = useState({})
  const { owner, model, kind, work, lane, from, to } = filters
  const rows = report.hourly ?? []
  const models = [...new Set(rows.map(modelName))].sort()
  const owners = [...new Set([...ROLE_IDS, ...rows.map(row => row.owner)])]
  const kinds = [...new Set(rows.map(row => row.kind))]
  const start = from ? Date.parse(from) : -Infinity
  const end = to ? Date.parse(to) + 86_400_000 : Infinity
  const selected = rows.filter(row => row.at >= start && row.at < end && (!owner || row.owner === owner)
    && (!model || modelName(row) === model) && (!kind || row.kind === kind) && (!lane || row.lane === lane)
    && (!work || (row.workId ?? 'unattributed') === work))
  const filtered = Object.values(filters).some(Boolean)
  const usage = filtered ? filteredUsage(report, selected) : report
  const { cost, total } = usage
  const coverage = report.coverage
  const change = (key, value) => setFilters({ ...filters, [key]: value })
  const select = (label, key, entries) => h('label', { className: 'bt-set-copy' }, t(label),
    h(MenuSelect, { label: t(label), value: filters[key] ?? '', onChange: value => change(key, value),
      options: [{ value: '', label: t('Any') }, ...entries.map(([id, text]) => ({ value: id, label: text }))] }))
  const date = (label, key, bounds) => h('label', { className: 'bt-set-copy' }, t(label),
    h('input', { className: 'bt-select', type: 'date', 'aria-label': t(label), value: filters[key] ?? '',
      onChange: event => change(key, event.target.value), ...bounds }))
  return h(Fragment, null,
    h('div', { className: 'bt-us bt-product-usage-heatmap' },
      h(UsageHeatmap, { now: report.createdAt, rows: filtered ? selected : report.hourly, coverage }),
      h('div', { className: 'bt-usage-filters', role: 'group', 'aria-label': t('Activity filters') },
        select('Work', 'work', [...(report.byWork ?? []).map(item => [item.id, item.title]), ['unattributed', t('Unattributed usage')]]),
        select('Role', 'owner', owners.map(id => [id, ownerName(id)])), select('Purpose', 'kind', kinds.map(id => [id, purposeName(id)])),
        select('Model', 'model', models.map(value => [value, value])),
        select('Activity', 'lane', Object.entries(lanes).map(([key, label]) => [key, t(label)])),
        date('From (UTC)', 'from', { max: to }), date('Through (UTC)', 'to', { min: from }),
        filtered ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setFilters({}) }, t('Clear filters')) : null),
      start >= end ? h(InlineNotice, { tone: 'danger' }, t('Choose an end date on or after the start date.')) : null,
      coverage?.missingTimeCalls ? h('p', { className: 'bt-product-operations-note' },
        t('{count} calls without timestamps are excluded from filters.', { count: number(coverage.missingTimeCalls) })) : null,
      coverage?.hourlyTruncated ? h(InlineNotice, { tone: 'neutral' }, t('Some hourly records were outside the read limit.')) : null),
    h(Card, { title: t('Cost') }, total?.calls ? h(Fragment, null,
      h(Row, { label: t('Price basis'), stack: true }, costLine(cost, true)),
      h(Row, { label: t('Calls with a known price') }, fraction(cost.actualCalls + cost.estimatedCalls, total.calls)),
      h(Row, { label: t('Calls with reported usage') }, fraction(total.reportedCalls, total.calls)),
      cost.missingUsageCalls ? h(Row, { label: t('Missing usage') }, number(cost.missingUsageCalls)) : null,
      cost.missingPriceCalls ? h(Row, { label: t('Missing prices') }, number(cost.missingPriceCalls)) : null,
      h(UsageRows, { items: usage.lanes, label: key => t(lanes[key]) }))
      : h(EmptyState, { title: filtered ? t('Nothing in this range.') : costLine(cost) })),
    h('section', { className: 'bt-set-section bt-ps-section' }, h('h3', null, t('Token usage by role')),
      h(StatGrid, { columns: 3, items: Object.entries(usage.roles ?? {}).map(([id, value]) => ({ label: ownerName(id),
        value: value.reportedCalls || value.estimatedCalls ? number(value.totalTokens) : '—', detail: usageDetail(value) })) })),
    Object.keys(usage.purposes ?? {}).length ? h(Card, { title: t('What for') }, h(UsageRows, { items: usage.purposes, label: purposeName })) : null,
    h(UsageItems, { title: t('Work usage'), items: usage.byWork ?? usage.works, workItems: usage.byWork ? usage.works : [], onViewWork, onNavigate }),
    !usage.byWork ? h(UsageItems, { title: t('Planning usage'), items: usage.planning, onViewWork, onNavigate }) : null,
    usage.unattributed?.calls ? h(Card, { title: t('Unattributed usage') }, usageDetail(usage.unattributed)) : null)
}

export function ProductOperationsSettings({ binding, call, onNavigate, onViewWork, openHealth, readOnly, showBudgetImpact,
  section = 'combined', app = globalThis.window?.dsSuperagentApp }) {
  const showStatus = section !== 'usage'
  const showUsage = section !== 'status'
  const [status, setStatus] = useState(null)
  const [usage, setUsage] = useState(null)
  const [budget, setBudget] = useState(null)
  const [updates, setUpdates] = useState(null)
  const [backups, setBackups] = useState([])
  const [diagnostics, setDiagnostics] = useState(null)
  const [resetFailed, setResetFailed] = useState(false)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [checkedAt, setCheckedAt] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const request = useRef(0)
  const working = useRef(false)

  const refresh = async () => {
    const current = ++request.current
    const results = await Promise.allSettled([
      showStatus ? call('product-status', { instanceId: binding.instanceId }) : null,
      showUsage ? call('usage-breakdown', { instanceId: binding.instanceId }) : null,
      showStatus && !readOnly ? app?.backups?.list?.() ?? [] : [],
      showStatus ? app?.diagnostics?.() ?? null : null,
      showUsage && showBudgetImpact ? call('usage-budget-list', { instanceId: binding.instanceId }) : null,
    ])
    if (current !== request.current) return
    if (results[0].status === 'fulfilled') setStatus(results[0].value)
    else { setStatus(null); setError(t('Status unavailable')) }
    if (results[1].status === 'fulfilled') setUsage(results[1].value)
    else { setUsage(null); setError(t(results[1].reason?.message === 'Access denied.' ? 'Access denied.' : 'Usage unavailable.')) }
    if (results[2].status === 'fulfilled') {
      setBackups(results[2].value)
      setConfirm(current => current && results[2].value.find(backup => backup.id === current.id
        && backup.createdAt === current.createdAt && backup.restorable))
    } else { setConfirm(null); setBackups([]); setError(t('Backups could not be listed.')) }
    if (results[3].status === 'fulfilled') setDiagnostics(results[3].value)
    else { setDiagnostics(null); setError(t('Diagnostics could not be loaded.')) }
    setBudget(results[4].value ?? null)
    if (showStatus && results[0].status === 'fulfilled' || showUsage && results[1].status === 'fulfilled') {
      setCheckedAt(Date.now())
    }
  }
  useEffect(() => {
    setError(null)
    setCheckedAt(null)
    setConfirm(null)
    setStatus(null)
    setBudget(null)
    setBackups([])
    setDiagnostics(null)
    setResetFailed(false)
    setUsage(null)
    void refresh()
    return () => { request.current++ }
  }, [binding.instanceId, call, showStatus, showUsage, showBudgetImpact, readOnly, app])
  useEffect(() => {
    setUpdates(null)
    if (!showStatus) return
    let current = true
    let changed = false
    const off = app?.updates?.subscribe?.(value => {
      if (!current) return
      changed = true
      setUpdates(value)
    })
    void app?.updates?.state?.().then(value => { if (current && !changed) setUpdates(value) }).catch(() => {
      if (current && !changed) setUpdates({ phase: 'failed' })
    })
    return () => { current = false; off?.() }
  }, [app, showStatus])

  const run = async operation => {
    if (working.current) return
    working.current = true
    setBusy(true); setError(null)
    try { await operation(); await refresh() }
    catch { setError(t('Could not finish the request. Check the Host connection and try again.')) }
    finally { working.current = false; setBusy(false) }
  }
  const reset = async () => {
    setResetFailed(false)
    try { await app.resetApp() }
    catch { setResetFailed(true) }
  }
  const summary = showStatus ? diagnosticSummary(status, diagnostics) : null
  const downloadDiagnostics = () => downloadDiagnosticSummary(`${JSON.stringify(summary, null, 2)}\n`)
  const statusRows = showStatus && status ? [
    [roleName('main'), t({ ready: 'Main ready', running: 'Main running', degraded: 'Main degraded' }[summary.mainState] ?? 'Status unavailable')],
    [t('Processing'), status?.processingPaused ? t('Paused') : t('Running')],
    [t('Semantic inspection'), status?.supervision?.semanticInspection
      ? `${t(status.supervision.semanticInspection.status)}${status.supervision.semanticInspection.errorCode ? ` · ${status.supervision.semanticInspection.errorCode}` : ''}`
      : t('No inspection recorded')],
    [t('Watchdog'), status?.supervision?.watchdog
      ? `${t(status.supervision.watchdog.kind)} · ${new Date(status.supervision.watchdog.at).toLocaleString()}`
      : status?.supervision?.watchdogConfigured ? t('No inspection recorded') : t('Not configured')],
  ] : []
  const coverage = usage?.coverage
  const withBudget = showUsage && showBudgetImpact
  const updateError = updates?.failure === 'install_failed' ? 'Update installation failed'
    : updates?.failure === 'download_failed' ? 'Update download failed' : updates?.phase === 'failed' ? 'Update check failed' : null
  return h('section', { className: 'bt-ps-content bt-product-operations', 'aria-label': t(showStatus && showUsage ? 'Status and usage' : showStatus ? 'Status' : 'Usage') },
    h('div', { className: 'bt-product-operations-toolbar' },
      h('div', { className: 'bt-product-operations-summary' },
        withBudget && budget ? h('span', null, t('Current budgets: {count} · Background checkpoints: {pending}', {
          count: budget.budgets.length, pending: budget.background?.length ?? 0 })) : null,
        h('span', { role: 'status' }, busy ? t('Working…') : checkedAt ? t('Last checked {time}', { time: new Date(checkedAt).toLocaleTimeString() }) : '')),
      h('div', { className: 'bt-product-operations-actions' },
        withBudget && onNavigate ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => onNavigate('usage-budgets') }, t('Usage budgets')) : null,
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, 'aria-busy': busy,
          onClick: () => { void run(() => Promise.resolve()) } }, t('Refresh status and usage')))),
    error ? h(InlineNotice, { tone: 'danger' }, error) : null,
    showStatus ? h(Card, { title: t('Product health') },
      statusRows.length ? h(DetailList, { items: statusRows.map(([label, value]) => ({ label, value })) })
        : h(EmptyState, { title: error ? t('Status unavailable') : t('Loading…') }),
      h('div', { className: 'bt-product-operations-actions' },
          typeof openHealth === 'function' ? h('button', { type: 'button', className: 'bt-soft', onClick: openHealth }, t('Dashboard')) : null,
          onNavigate && h('button', { type: 'button', className: 'bt-soft', onClick: () => onNavigate('supervision') }, t('Open supervision')),
          onNavigate && !readOnly && h('button', { type: 'button', className: 'bt-soft', onClick: () => onNavigate('roles') }, t('Open role settings')))) : null,
    showUsage && !usage && !showStatus ? h(InlineNotice, { tone: 'neutral' }, t(error ? 'Usage unavailable.' : 'Loading…')) : null,
    withBudget && !budget && checkedAt ? h(InlineNotice, { tone: 'warn' }, t('Some pause or budget information is unavailable.')) : null,
    showUsage && budget ? h(BackgroundCheckpoints, { data: budget, onViewWork }) : null,
    showUsage && usage ? h(UsageBreakdown, { report: usage, key: binding.instanceId, onViewWork, onNavigate }) : null,
    showUsage && coverage ? h(Card, { title: t('Usage coverage') },
      h(Row, { label: t('Coverage') }, t(coverageCopy(coverage.status))),
      h(Row, { label: t('Sessions included') }, t('{included} of {known}', {
        included: number(coverage.includedSessions), known: number(coverage.knownSessions),
      })),
      h(Row, { label: t('Omitted') }, t('{uses} role uses · {sessions} Sessions · at least {events} events', {
        uses: number(coverage.omittedRoleUses), sessions: number(coverage.omittedSessions), events: number(coverage.omittedEvents),
      })),
      coverage.missingSessions ? h(Row, { label: t('Unreadable Sessions') }, number(coverage.missingSessions)) : null,
      coverage.overBudgetSessions ? h(Row, { label: t('Sessions over the read limit') }, number(coverage.overBudgetSessions)) : null,
      coverage.conflictingSessions ? h(Row, { label: t('Sessions with conflicting roles') }, number(coverage.conflictingSessions)) : null,
      coverage.workRecordsTruncated ? h('p', null, t('Some work records were outside the attribution limits.')) : null,
      coverage.duplicateReports ? h(Row, { label: t('Duplicate reports excluded') }, number(coverage.duplicateReports)) : null,
      h('details', null, h('summary', null, t('Details')),
        h('p', { className: 'bt-product-operations-note' }, t('Coverage includes recent Main, Router and Worker Sessions, subagents and recorded auxiliary calls.')),
        h('p', { className: 'bt-product-operations-note' }, t('Limits: {roles} role uses · {sessions} Sessions · {events} events per Session', {
          roles: number(coverage.limits.roleUses), sessions: number(coverage.limits.sessions), events: number(coverage.limits.eventsPerSession),
        })))) : null,
    showStatus ? h(Fragment, null,
      h(Card, { title: t('Updates') },
      summary.appVersion ? h(Row, { label: t('Installed version') }, summary.appVersion) : null,
      h(Row, { label: t('Plugin version') }, summary.pluginVersion),
      summary.dshVersion ? h(Row, { label: 'DSH' }, summary.dshVersion) : null,
      updates?.version && updates.version !== summary.appVersion ? h(Row, { label: t('Available version') }, updates.version) : null,
      updateError ? h(InlineNotice, { tone: 'danger' }, t(updateError)) : h(Row, { label: t('Status') }, t(updateCopy(updates?.phase))),
      !readOnly && typeof app?.updates?.install === 'function' && updates?.phase === 'downloaded' ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
        onClick: () => { void run(() => app?.updates?.install?.()) } }, t('Install and restart')) : null,
      !readOnly && typeof app?.updates?.check === 'function' && ['failed', 'current', 'available'].includes(updates?.phase) ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
        onClick: () => { void run(() => app.updates.check()) } }, t('Check for updates')) : null,
      !readOnly && typeof app?.updates?.open === 'function' && updates?.phase === 'available' ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
        onClick: () => { void run(() => app.updates.open()) } }, t('Open download page')) : null,
      updates === null ? h('p', { className: 'bt-product-operations-note' }, t('Updates come with the DS SuperAgent app.')) : null,
      !readOnly && typeof app?.updates?.history === 'function'
        ? h(DesktopVersions, { key: binding.instanceId, updates: app.updates, busy }) : null),
    h(ReleaseNotes, { currentVersion: summary.appVersion, availableVersion: updates?.version, remote: readOnly,
      pending: typeof app?.diagnostics === 'function' && !summary.appVersion, navigate: onNavigate }),
    !readOnly && diagnostics?.backupsAvailable && app?.backups ? h(Card, { title: t('Backups') },
      h('p', { className: 'bt-product-operations-note' }, t('Business state and DSH Sessions are backed up separately. Restores refuse changed authority or unresolved external effects.')),
      h('div', { className: 'bt-product-operations-actions' },
        typeof app.backups.create === 'function' && h('button', { type: 'button', className: 'bt-soft', disabled: busy,
          onClick: () => { void run(() => app.backups.create()) } }, t('Create backup'))),
      confirm ? h('div', { className: 'bt-product-operations-actions', role: 'group', 'aria-label': t('Restore this backup') },
        h('p', null, t('Restore the business and Session snapshot from {time}? The Host will restart.', { time: new Date(confirm.createdAt).toLocaleString() })),
        h('button', { type: 'button', className: 'bt-soft bt-danger', disabled: busy, onClick: () => {
          void run(() => app.backups.restore(confirm.id)); setConfirm(null)
        } }, t('Confirm restore')),
        h('button', { type: 'button', className: 'bt-soft', onClick: () => setConfirm(null) }, t('Cancel'))) : null,
      backups.length ? h('ul', { className: 'bt-product-operations-list' }, backups.slice(0, 10).map(backup => h('li', { key: backup.id },
        h('div', null, h('strong', null, new Date(backup.createdAt).toLocaleString()),
          h('span', null, t('{records} records · {sessions} Sessions · {size}', {
            records: number(backup.business.recordCount), sessions: number(backup.sessions.sessionCount ?? backup.sessions.fileCount),
            size: byteCount(backup.business.sizeBytes + backup.sessions.totalBytes),
          }))),
        typeof app.backups.restore === 'function' && h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy || !backup.restorable,
          title: backup.restorable ? t('Restore this backup') : t('Unresolved external effects prevent restoring this backup.'),
          onClick: () => setConfirm(backup) }, t('Restore')))))
        : h(EmptyState, { title: t('No backups yet.') })) : null,
    h(Card, { title: t('Diagnostics') },
      h('details', null, h('summary', null, t('Review diagnostic summary')),
        h('pre', { tabIndex: 0 }, JSON.stringify(summary, null, 2))),
      h('button', { type: 'button', className: 'bt-soft', onClick: downloadDiagnostics }, t('Download diagnostic summary')),
      onNavigate && h('button', { type: 'button', className: 'bt-soft', onClick: () => onNavigate('feedback') }, t('Feedback'))),
    !readOnly && diagnostics?.resetAvailable && typeof app?.resetApp === 'function' && h(Card, { title: t('Reset app') },
      h('p', { className: 'bt-product-operations-note' }, t('Permanently delete local app data and restart setup while keeping project files.')),
      resetFailed && h(InlineNotice, { tone: 'danger' }, t('Reset unavailable. Check the local connection and try again after maintenance finishes.')),
      h('button', { type: 'button', className: 'bt-soft bt-danger', disabled: busy,
        onClick: () => { void run(reset) } }, t('Reset app and clear data')))) : null)
}

export const PRODUCT_OPERATIONS_CSS = RELEASE_NOTES_CSS + `
.bt-product-operations-toolbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;min-height:32px;color:var(--bt-ink-2);font-size:var(--bt-ps-small)}
.bt-product-operations-summary{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 16px}
.bt-product-operations-summary>span:not([role],.bt-set-hint){color:var(--bt-ink)}
.bt-product-operations-toolbar>.bt-product-operations-actions{margin-inline-start:auto}
.bt-product-operations-list{display:grid;gap:9px;margin:0;padding:0;list-style:none}
.bt-product-operations-list li{display:flex;justify-content:space-between;align-items:center;gap:12px;min-width:0}
.bt-product-operations-list li>div{display:grid;gap:3px;min-width:0}
.bt-product-operations-list li span{color:var(--bt-ink-2);font-size:var(--bt-ps-small);overflow-wrap:anywhere}
.bt-product-operations-list li strong{overflow-wrap:anywhere}
.bt-product-operations-actions{display:flex;flex-wrap:wrap;gap:8px}
.bt-automation-settings .bt-product-usage-heatmap{overflow:visible}
.bt-product-usage-heatmap{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0;container:usage / inline-size}
.bt-usage-filters{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));align-items:end;gap:12px 16px;border-top:1px solid var(--bt-line);padding-top:16px}
.bt-usage-filters .bt-set-copy{display:grid;grid-template-columns:minmax(0,1fr);gap:4px;min-width:0;max-width:100%;color:var(--bt-ink-2);font-size:var(--bt-ps-small);line-height:var(--bt-line-heading)}
.bt-usage-filters>.bt-soft{justify-self:end}
.bt-product-usage-heatmap .bt-select{min-width:0;max-width:100%}
.bt-product-usage-heatmap input[type=date]{background:var(--bt-surface-soft);border-color:var(--bt-line);padding-inline:10px}
.bt-product-usage-heatmap input[type=date]:hover{background:var(--bt-surface-hover)}
.bt-product-operations .bt-ps-stats{padding:12px 0;gap:16px 24px;background:none;font-variant-numeric:tabular-nums}
.bt-product-operations .bt-ps-stat{min-width:0}
.bt-product-operations .bt-set-control{font-variant-numeric:tabular-nums;text-align:end}
.bt-product-operations .bt-ps-stack .bt-set-control{text-align:start}
.bt-usage-budgets .bt-ps-card>.bt-ps-actions{justify-content:flex-end}
.bt-usage-budgets .bt-ps-chip,.bt-usage-budgets .bt-set-hint,.bt-usage-budgets input{font-variant-numeric:tabular-nums}
.bt-usage-budgets form>.bt-ps-description{margin:12px 0}
.bt-usage-budgets form>div:has(.bt-set-row)+div:has(.bt-set-row){border-top:1px solid var(--bt-line)}
@container usage (width < 630px){.bt-usage-filters{grid-template-columns:repeat(3,minmax(0,1fr));column-gap:12px}}
@container usage (width < 470px){.bt-usage-filters{grid-template-columns:repeat(2,minmax(0,1fr))}}
.bt-usage-work{min-width:0;overflow-wrap:anywhere}
.bt-product-operations .bt-ps-card>.bt-usage-work{padding:0}
.bt-usage-work summary{padding:12px 0;cursor:pointer}
.bt-usage-work summary:hover{background:var(--bt-hover)}
.bt-usage-work summary:focus-visible,.bt-product-usage-heatmap .bt-select:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-usage-work summary .bt-product-operations-note{display:block;margin-top:4px}
.bt-product-operations-note{margin:0;color:var(--bt-ink-2);font-size:var(--bt-ps-small);line-height:18px;overflow-wrap:anywhere}
@media(max-width:640px){.bt-product-operations-list li{align-items:flex-start;flex-wrap:wrap}.bt-product-operations-list li>button{margin-left:auto}}
`
