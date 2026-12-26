import { createElement as h, memo, useState } from 'react'
import { ContextDialog } from './context-observations.js'
import { dateLocale, language, t } from './i18n.js'
import { roleName } from './roles.js'

const count = value => Number.isSafeInteger(value) && value >= 0
const number = value => count(value) ? value.toLocaleString(dateLocale()) : '—'
const measured = value => (value?.kind === 'actual' || value?.kind === 'estimated') && count(value.tokens)
const source = value => value.kind === 'actual' ? t('Actual') : t('Estimated')

function percent(tokens, windowTokens) {
  const ratio = tokens / windowTokens
  const format = value => value.toLocaleString(dateLocale(), { style: 'percent', maximumFractionDigits: 1 })
  if (ratio > 0 && ratio < 0.001) return `<${format(0.001)}`
  if (ratio > 0.999 && ratio < 1) return `>${format(0.999)}`
  return format(ratio)
}

// This is also rendered inside the sidebar's role buttons. Keep a single keyboard target there.
export function RoleContextMeter({ remaining }) {
  const windowTokens = remaining?.windowTokens
  const known = measured(remaining) && (windowTokens === undefined || count(windowTokens) && windowTokens > 0 && remaining.tokens <= windowTokens)
  if (!known) return h('span', { className: 'bt-role-meter', 'data-kind': 'unavailable' },
    h('span', null, t('Context unavailable')), h('span', { className: 'bt-role-meter-track', 'aria-hidden': true }))
  const { tokens, kind } = remaining
  const label = tokens === 1 ? t('1 token left') : t('{count} tokens left', { count: number(tokens) })
  const fraction = windowTokens && percent(tokens, windowTokens)
  const description = `${label} · ${source(remaining)}`
  return h('span', { className: 'bt-role-meter', 'data-kind': kind },
    h('span', { className: 'bt-role-meter-line' }, h('span', null, description), fraction ? h('b', null, fraction) : null),
    windowTokens ? h('span', { className: 'bt-role-meter-track', role: 'meter', 'aria-label': t('Remaining tokens'),
      'aria-valuemin': 0, 'aria-valuemax': windowTokens, 'aria-valuenow': tokens,
      'aria-valuetext': `${description} · ${fraction}` },
    h('span', { style: { width: `${100 * tokens / windowTokens}%` } })) : null)
}

function quantity(value) {
  return measured(value) ? h('span', null, number(value.tokens), h('small', null, source(value)))
    : h('span', { 'aria-label': t('Unavailable') }, '—')
}

function time(value) {
  if (!count(value)) return '—'
  const instant = new Date(value)
  if (!Number.isFinite(instant.getTime())) return '—'
  return h('time', { dateTime: instant.toISOString() }, instant.toLocaleDateString(dateLocale()),
    h('small', null, instant.toLocaleTimeString(dateLocale())))
}

function ContextRow({ role, worker, reading, generation, sessionId, mainId, instanceId, conversationId, call, onOpenRole,
  scopeKey, readOnly }) {
  const [selected, setSelected] = useState(null)
  const main = role === 'main'
  const current = generation == null || reading?.generation == null || String(generation) === String(reading.generation)
  const remaining = current ? reading : undefined
  const version = generation ?? remaining?.generation
  const observationId = worker?.observationId ?? remaining?.observationId
  const turnId = remaining?.turnId
  const label = roleName(role)
  const owner = worker?.title || remaining?.briefTitle
  const history = { instanceId, conversationId, ...(observationId ? { observationId } : {}),
    ...(worker && version != null ? { generation: String(version) } : {}) }
  const address = { ...history,
    ...(version == null ? {} : { generation: String(version) }), ...(turnId ? { turnId } : {}) }
  const target = { ...address, role, mainId, workBriefId: worker?.workBriefId ?? remaining?.workBriefId,
    workItemId: worker?.workItemId, ticketId: worker?.ticketId, assignmentId: worker?.assignmentId,
    sessionId, startSeq: remaining?.startSeq, endSeq: remaining?.endSeq }
  const canRead = call && instanceId && (main || turnId && observationId) && (!worker || version != null)
  const name = [label, owner].filter(Boolean).join(' · ')
  const model = [remaining?.provider, remaining?.model].filter(Boolean).join(' / ')
  const previous = remaining?.previousWindowTokens
  const assignment = worker?.assignmentId && `${t('Assignment')} ${worker.assignmentId}`
  const versionLabel = version == null ? null : `${t('Generation')} ${version}`
  return h('tr', { 'data-context-row': role, 'data-generation': version, 'data-assignment': worker?.assignmentId },
    h('th', { scope: 'row' },
      onOpenRole ? h('button', { type: 'button', className: 'bt-role-context-link', onClick: () => onOpenRole(target),
        'aria-label': [name, assignment].filter(Boolean).join(' · ') }, label, owner ? h('span', null, owner) : null)
        : h('span', null, label, owner ? h('span', null, owner) : null),
      worker?.briefTitle && worker.briefTitle !== owner ? h('small', { title: worker.briefTitle }, worker.briefTitle) : null,
      versionLabel ? h('small', { title: [versionLabel, assignment].filter(Boolean).join(' · ') }, versionLabel) : null),
    h('td', null, h(RoleContextMeter, { remaining })),
    h('td', null, h('span', { className: 'bt-role-context-model' }, model || '—'),
      h('small', null, previous ? h('span', { className: 'bt-role-context-change' },
        t('Window changed from {before} to {after}', { before: number(previous), after: number(remaining.windowTokens) }))
        : number(remaining?.windowTokens))),
    h('td', null, quantity(remaining?.input)),
    h('td', null, quantity(remaining?.output)),
    h('td', null, number(remaining?.reserveTokens)),
    h('td', null, time(remaining?.observedAt),
      canRead && turnId ? h('button', { type: 'button', className: 'bt-role-context-link', 'aria-haspopup': 'dialog',
        'aria-label': `${name} · ${t('Turn context')} #${remaining.startSeq}–${remaining.endSeq}`,
        onClick: event => setSelected({ address, opener: event.currentTarget }) }, `#${remaining.startSeq}–${remaining.endSeq}`) : null,
      canRead ? h('button', { type: 'button', className: 'bt-role-context-link', 'aria-haspopup': 'dialog',
        'data-context-role': role, 'aria-label': `${name} · ${t('Usage trend')}`,
        onClick: event => setSelected({ address: history, opener: event.currentTarget }) }, t('Usage trend')) : null,
      selected && canRead && selected.address.observationId === observationId
        ? h(ContextDialog, { role, call, scopeKey, readOnly, ...selected, showTrend: !selected.address.turnId,
          owner: [owner, assignment].filter(Boolean).join(' · '), onClose: () => setSelected(null) }) : null))
}

// Member polls return new objects even for untouched Workers. Compare only the compact row for this binding.
const WorkerRow = memo(function WorkerRow({ worker, ...props }) {
  return h(ContextRow, { ...props, role: 'worker', worker, reading: worker.remaining,
    generation: worker.generation, sessionId: worker.sessionId })
}, (before, after) => before.locale === after.locale && before.call === after.call && before.onOpenRole === after.onOpenRole
  && JSON.stringify(before.worker) === JSON.stringify(after.worker))

function ContextTable({ navigation, mainGeneration, ...props }) {
  const [showEnded, setShowEnded] = useState(false)
  const { mainId, mainSessionId, remaining, routerRemaining } = navigation
  const navigationGeneration = navigation.generation ?? remaining?.generation
  const generation = mainGeneration ?? navigationGeneration
  const mainCurrent = mainGeneration == null || String(mainGeneration) === String(navigationGeneration)
  const routerGeneration = navigation.routerGeneration ?? routerRemaining?.generation
  const active = navigation.active ?? []
  const history = navigation.history ?? []
  const workerRow = worker => h(WorkerRow, { ...props, mainId, worker, locale: language(),
    key: JSON.stringify([worker.ticketId, worker.assignmentId, worker.generation, worker.sessionId, worker.observationId]) })
  return h('section', { className: 'bt-role-context', 'aria-label': t('Context by role') },
    h('header', null, h('h2', null, t('Context by role')),
      history.length ? h('button', { type: 'button', className: 'bt-soft', 'aria-expanded': showEnded,
        onClick: () => setShowEnded(!showEnded) }, `${t('Ended')} (${number(history.length)})`) : null),
    h('p', null, t('Input includes cached tokens. Estimates use the output reserve when output is unknown.')),
    h('div', { className: 'bt-role-context-scroll', tabIndex: 0, role: 'region', 'aria-label': t('Remaining tokens') },
      h('table', null,
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('Role')), h('th', { scope: 'col' }, t('Remaining tokens')),
          h('th', { scope: 'col' }, t('Model'), h('small', null, t('Context window'))),
          h('th', { scope: 'col' }, t('Input')), h('th', { scope: 'col' }, t('Output')),
          h('th', { scope: 'col' }, t('Output reserve')), h('th', { scope: 'col' }, t('Last observed')))),
        h('tbody', null,
          h(ContextRow, { ...props, mainId, role: 'main', generation, sessionId: mainCurrent ? mainSessionId : undefined,
            reading: mainCurrent ? remaining : undefined, call: mainCurrent ? props.call : undefined,
            key: JSON.stringify(['main', mainSessionId, String(generation), mainCurrent]) }),
          h(ContextRow, { ...props, mainId, role: 'router', generation: routerGeneration, reading: routerRemaining,
            key: JSON.stringify(['router', routerGeneration, routerRemaining?.observationId]) }),
          active.map(workerRow)),
        showEnded && history.length ? h('tbody', null,
          h('tr', null, h('th', { scope: 'rowgroup', colSpan: 7 }, t('Ended'))), history.map(workerRow)) : null)))
}

export function RoleContextPage({ navigation, mainGeneration, instanceId, conversationId = 'main', call, onOpenRole, scopeKey, readOnly }) {
  if (!navigation || navigation.conversationId !== conversationId) {
    return h('p', { role: 'status' }, t('Context unavailable'))
  }
  return h(ContextTable, { key: JSON.stringify([scopeKey, readOnly, instanceId, conversationId, navigation.mainId]),
    navigation, mainGeneration, instanceId, conversationId, call, onOpenRole, scopeKey, readOnly })
}

export const ROLE_CONTEXT_CSS = `
.bt-role-meter{display:grid;gap:5px;min-width:0;width:100%;color:var(--bt-ink-2);font:400 12px/16px var(--bt-font);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.bt-role-meter-line{display:flex;align-items:baseline;flex-wrap:wrap;justify-content:space-between;gap:0 6px}
.bt-role-meter-line b{font-weight:600;color:var(--bt-ink)}
.bt-role-meter-track{display:block;position:relative;overflow:hidden;height:6px;border-radius:999px;background:var(--bt-line)}
.bt-role-meter-track>span{display:block;height:100%;background:var(--bt-accent)}
.bt-role-meter-track::after{content:'';position:absolute;inset:0;background:linear-gradient(to right,transparent calc(100% - 1px),var(--bt-card) 0) 0 0/25% 100%}
.bt-role-meter[data-kind=estimated] .bt-role-meter-track>span{background:repeating-linear-gradient(115deg,var(--bt-accent) 0 4px,transparent 4px 6px)}
.bt-role-meter[data-kind=unavailable] .bt-role-meter-track{height:0;border-top:1px dashed currentColor;margin-block:2px}
.bt-role-context{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0;height:100%;box-sizing:border-box;padding:20px 20px 12px;gap:12px;color:var(--bt-ink);font:400 13px/1.45 var(--bt-font)}
.bt-role-context>header{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:36px}
.bt-role-context h2{margin:0;font:600 18px/24px var(--bt-font)}
.bt-role-context>p{margin:0;color:var(--bt-ink-2)}
.bt-role-context-scroll{min-height:0;overflow:auto;border:1px solid var(--bt-line);border-radius:12px;background:var(--bt-card);overscroll-behavior:contain}
.bt-role-context table{width:100%;min-width:690px;table-layout:fixed;border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums}
.bt-role-context :is(th,td){box-sizing:border-box;padding:12px 8px;vertical-align:top;text-align:start;overflow-wrap:anywhere;border-block-end:1px solid var(--bt-line)}
.bt-role-context thead th{position:sticky;top:0;z-index:1;background:var(--bt-card);font-size:12px;color:var(--bt-ink-2);vertical-align:middle}
.bt-role-context thead th:first-child{width:18%}.bt-role-context thead th:nth-child(2){width:20%}.bt-role-context thead th:nth-child(3){width:15%}.bt-role-context thead th:last-child{width:14%}
.bt-role-context tbody:last-child tr:last-child>*{border-block-end:0}
.bt-role-context tbody tr:is(:hover,:focus-within),.bt-role-context th[scope=rowgroup]{background:var(--bt-hover)}
.bt-role-context :is(th,td):is(:nth-child(4),:nth-child(5),:nth-child(6)){text-align:end}
.bt-role-context small,.bt-role-context th[scope=row] span{display:block;font-size:12px;font-weight:400}
.bt-role-context small{margin-block-start:3px;color:var(--bt-ink-2)}
.bt-role-context th[scope=row] :is(small,span span,button span){overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.bt-role-context .bt-role-meter-line{flex-direction:column;gap:3px}
.bt-role-context .bt-role-meter-line b{font-size:15px;line-height:20px;order:-1}
.bt-role-context-change{color:var(--bt-accent-text)}
.bt-role-context-link{display:block;max-width:100%;min-height:32px;border:0;padding:0;background:transparent;color:var(--bt-accent-text);text-align:start;font:inherit;cursor:pointer;overflow-wrap:anywhere}
.bt-role-context-link:hover{text-decoration:underline}
.bt-role-context :focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:2px;border-radius:4px}
`
