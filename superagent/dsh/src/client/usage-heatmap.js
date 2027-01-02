// Derived from DS Bot 0.3.8 (Apache-2.0), 5e9b7da8882da3b68d8a0624342708c2150a9156:ds-bot/src/client/usage-page.js.
import { createElement as h, useState } from 'react'
import { dateLocale, t } from './i18n.js'

const DAY_MS = 86_400_000
const mondayOf = ms => ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS
const dayKey = ms => new Date(ms).toISOString().slice(0, 10)
const HEAT_WEEKS = 53
const dates = options => new Intl.DateTimeFormat(dateLocale(), { ...options, timeZone: 'UTC' })
const full = total => Number(total).toLocaleString(dateLocale())
const levels = [0.3, 0.52, 0.76, 1]

export function UsageHeatmap({ now, rows, compact = false, coverage }) {
  const [hover, setHover] = useState(null)
  const [selectedDay, setSelectedDay] = useState('')
  const title = t(compact ? 'Active days (UTC)' : 'Activity (UTC)')
  if (coverage?.status === 'unavailable' || !Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())
    || !Array.isArray(rows) || rows.some(row => !Number.isFinite(row?.at) || !Number.isFinite(row.usage?.totalTokens))) {
    return h('section', { className: 'bt-us-card bt-us-heat', 'aria-label': title },
      h('span', { role: 'status' }, t('Usage unavailable.')))
  }
  const today = Math.floor(now / DAY_MS) * DAY_MS
  const first = mondayOf(today) - (HEAT_WEEKS - 1) * 7 * DAY_MS
  const selected = Date.parse(selectedDay)
  const moveDay = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const offset = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key]
    if (!Number.isInteger(offset)) return
    event.preventDefault()
    setHover(null)
    const from = Number.isFinite(selected) ? selected : today
    const next = Math.min(today, Math.max(first, from + offset * DAY_MS))
    setSelectedDay(dayKey(next))
    event.currentTarget.querySelector('.bt-us-heat-grid').children[(next - first) / DAY_MS]
      .scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
  const daily = new Map()
  for (const row of rows) {
    const day = Math.floor(row.at / DAY_MS) * DAY_MS
    if (day >= first && day <= today) daily.set(day, (daily.get(day) ?? 0) + row.usage.totalTokens)
  }
  const most = Math.max(0, ...daily.values())
  const month = dates({ month: 'short' })
  const months = []
  const cells = []
  for (let week = 0; week < HEAT_WEEKS; week += 1) {
    const monday = first + week * 7 * DAY_MS
    if (week > 0 && new Date(monday).getUTCMonth() !== new Date(monday - 7 * DAY_MS).getUTCMonth()) {
      months.push(h('span', { key: week, style: { gridColumn: week + 1, justifySelf: week >= HEAT_WEEKS - 2 ? 'end' : 'start' } }, month.format(monday)))
    }
    for (let day = 0; day < 7; day += 1) {
      const ms = monday + day * DAY_MS
      const value = daily.get(ms) ?? 0
      const level = value > 0 ? Math.max(1, Math.ceil(4 * Math.sqrt(value / most))) : 0
      cells.push(h('span', {
        key: ms, className: 'bt-us-cell',
        'data-on': !compact && hover?.ms === ms ? '' : undefined,
        'data-selected': !compact && selected === ms ? '' : undefined,
        'data-future': ms > today ? '' : undefined, 'data-today': ms === today ? '' : undefined,
        onMouseEnter: compact || ms > today ? undefined : () => setHover({ ms, week, day }),
        onClick: compact || ms > today ? undefined : () => setSelectedDay(dayKey(ms)),
      }, level > 0 ? h('i', { style: { opacity: levels[level - 1] } }) : null))
    }
  }
  const tipSide = hover ? {
    ...(hover.week >= HEAT_WEEKS / 2
      ? { right: `calc(${((HEAT_WEEKS - hover.week) / HEAT_WEEKS) * 100}% + 8px)` }
      : { left: `calc(${((hover.week + 1) / HEAT_WEEKS) * 100}% + 8px)` }),
    top: `${(hover.day / 6) * 100}%`,
    translate: `0 -${(hover.day / 6) * 100}%`,
  } : null
  const active = [...daily.values()].filter(value => value > 0).length
  const incomplete = coverage?.status === 'partial' || coverage?.missingTimeCalls || coverage?.missingUsageCalls
    || coverage?.hourlyTruncated || coverage?.workRecordsTruncated
  const dailyTotal = ms => ms < first || ms > today || (incomplete && !daily.has(ms))
    ? t('Usage unavailable.') : t('{count} tokens', { count: full(daily.get(ms) ?? 0) })
  const summary = !active && incomplete ? t('Active days unavailable')
    : active === 1 ? t('Active on 1 day in the last year') : t('Active on {count} days in the last year', { count: active })
  const notices = [
    incomplete ? t('Partial usage') : coverage?.status === 'none' ? t('No usage yet.') : '',
    compact && coverage?.hourlyTruncated && t('Some hourly records were outside the read limit.'),
    compact && coverage?.workRecordsTruncated && t('Some work records were outside the attribution limits.'),
  ].filter(Boolean)
  return h('section', { className: 'bt-us-card bt-us-heat', 'data-compact': compact ? '' : undefined },
    h('div', { className: 'bt-us-card-head' }, h(compact ? 'h2' : 'h3', null, title), h('span', { className: 'bt-us-head-note' }, summary)),
    notices.length ? h('span', { className: 'bt-us-head-note', role: 'status' }, notices.join(' · ')) : null,
    h('div', { className: 'bt-us-heat-scroll', role: 'region', 'aria-label': title, tabIndex: 0,
      'data-settings-target': compact ? undefined : 'usage-grid',
      onKeyDown: compact ? undefined : moveDay, 'aria-keyshortcuts': compact ? undefined : 'ArrowUp ArrowDown ArrowLeft ArrowRight' },
      h('div', { className: 'bt-us-heat-months', 'aria-hidden': true }, months),
      h('div', { className: 'bt-us-heat-plot', onMouseLeave: compact ? undefined : () => setHover(null) },
        h('div', { className: 'bt-us-heat-grid', role: 'img', 'aria-label': summary }, cells),
        !compact && hover ? h('div', { className: 'bt-us-tip bt-us-heat-tip', style: tipSide },
          h('div', { className: 'bt-us-tip-title' }, dates({ month: 'long', day: 'numeric', weekday: 'short' }).format(hover.ms)),
          h('div', { className: 'bt-us-tip-total' }, dailyTotal(hover.ms))) : null)),
    h('div', { className: 'bt-us-heat-footer' },
      compact ? null : h('label', { className: 'bt-us-day' }, t('Daily usage (UTC)'),
        h('input', { className: 'bt-select', type: 'date', value: selectedDay, min: dayKey(first), max: dayKey(today),
          onChange: event => setSelectedDay(event.target.value) })),
      !compact && selectedDay ? h('output', { 'aria-label': selectedDay }, dailyTotal(selected)) : null,
      h('div', { className: 'bt-us-heat-scale', 'aria-hidden': true }, t('Light'),
        levels.map(opacity => h('span', { key: opacity, className: 'bt-us-cell' }, h('i', { style: { opacity } }))),
        t('Heavy'))))
}

export const USAGE_HEATMAP_CSS = `
.bt-us-heat{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:12px;font-variant-numeric:tabular-nums}
.bt-us-card-head{display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px}
.bt-us-card-head h3{margin:0;font-size:var(--bt-font-heading);line-height:var(--bt-line-control);font-weight:600}
.bt-us-head-note,.bt-us-tip-title{font-size:var(--bt-ps-small);color:var(--bt-ink-2)}
.bt-us-heat-scroll{min-width:0;overflow-x:auto;overscroll-behavior-inline:contain;scrollbar-width:thin;padding:2px}
.bt-us-heat-scroll:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-us-heat-scroll>:is(.bt-us-heat-months,.bt-us-heat-plot){min-width:530px}
.bt-us-heat-scroll>.bt-us-heat-months{margin-bottom:8px}
.bt-us-heat-months,.bt-us-heat-grid{display:grid;grid-template-columns:repeat(${HEAT_WEEKS},minmax(0,1fr));gap:3px}
.bt-us-heat-months{height:14px;font-size:var(--bt-font-caption);line-height:14px;color:var(--bt-ink-2)}
.bt-us-heat-months span{white-space:nowrap}
.bt-us-heat-plot{position:relative}
.bt-us-heat-grid{grid-template-rows:repeat(7,auto);grid-auto-flow:column}
.bt-us-heat:not([data-compact]) .bt-us-heat-grid .bt-us-cell{cursor:pointer}
.bt-us-heat-grid .bt-us-cell:is([data-on],[data-selected]){outline:2px solid var(--bt-focus);outline-offset:0}
.bt-us-heat-tip{position:absolute;z-index:2;white-space:nowrap;pointer-events:none;padding:6px 10px;border-radius:var(--bt-radius-input);background:var(--bt-card);border:1px solid var(--bt-line-2);box-shadow:var(--bt-shadow-sm);font-size:var(--bt-font-small);color:var(--bt-ink)}
.bt-us-cell{position:relative;align-self:start;width:100%;aspect-ratio:1;border-radius:var(--bt-radius-hairline);background:var(--bt-hover);overflow:hidden}
.bt-us-cell>i{position:absolute;inset:0;background:var(--bt-accent)}
.bt-us-cell[data-today]{outline:1px solid var(--bt-ink-2);outline-offset:1px}
.bt-us-cell[data-future]{visibility:hidden}
.bt-us-heat-footer,.bt-us-day{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;font-size:var(--bt-ps-small)}
.bt-us-day{color:var(--bt-ink-2)}
.bt-us-day .bt-select{width:10.5em}
.bt-us-heat-footer output,.bt-us-tip-total{font-weight:600}
.bt-us-heat-scale{display:flex;align-items:center;gap:4px;margin-inline-start:auto;font-size:var(--bt-font-caption);line-height:14px;color:var(--bt-ink-2)}
.bt-us-heat-scale .bt-us-cell{width:10px}
`
