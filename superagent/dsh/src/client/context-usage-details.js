import { createElement as h, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'

const categories = { system: 'System instructions', history: 'History', task: 'Task', memory: 'Memory',
  tools: 'Tool definitions', results: 'Tool results', output: 'Output' }
const count = value => Number.isSafeInteger(value) && value >= 0
const number = value => count(value) ? value.toLocaleString(dateLocale()) : t('Unavailable')
const percent = ratio => ratio.toLocaleString(dateLocale(), { style: 'percent', maximumFractionDigits: 2 })
const model = turn => [turn.provider, turn.model].filter(Boolean).join(' / ') || t('Unavailable')
const tokens = value => count(value) ? t('{count} tokens', { count: number(value) }) : t('Unavailable')

export function turnLabel(turn) {
  const generation = turn.current ? t('Current generation') : t('Historical generation')
  const time = new Date(turn.observedAt)
  return [`${generation} ${turn.generation ?? ''}`.trim(), `#${turn.startSeq}–${turn.endSeq}`,
    count(turn.observedAt) && Number.isFinite(time.getTime()) ? time.toLocaleString(dateLocale()) : t('Unavailable')].join(' · ')
}

function reading(turn, key) {
  if (key === 'total') {
    const usage = turn.usage
    if (usage?.reportedCalls && count(usage.totalTokens)) {
      return { tokens: usage.totalTokens, kind: 'actual', partial: usage.reportedCalls < usage.calls }
    }
  } else if (Object.hasOwn(categories, key) && key !== 'output') {
    const estimate = turn.estimates?.[key]
    if (count(estimate)) return { tokens: estimate, kind: 'estimated' }
  } else {
    const value = turn[key]
    if (count(value?.tokens) && ['actual', 'estimated'].includes(value.kind)) return value
  }
}

function quantity(value) {
  if (!value) return t('Unavailable')
  const estimate = value.kind === 'estimated'
  return [`${estimate ? '≈' : ''}${number(value.tokens)}`, estimate ? t('Estimated') : t('Actual'),
    value.partial && t('Partial coverage')].filter(Boolean).join(' · ')
}

function fields(entries) {
  return h('dl', { className: 'bt-context-fields' }, entries.map(([label, value]) =>
    h('div', { key: label }, h('dt', null, label), h('dd', null, value))))
}

function change(turn, previous) {
  if (!previous) return null
  const before = previous.windowTokens
  const after = turn.windowTokens
  const changed = previous.model && turn.model && previous.model !== turn.model
    || previous.provider && turn.provider && previous.provider !== turn.provider
  const windowChanged = before > 0 && after > 0 && before !== after
  if (!changed && !windowChanged) return null
  return [changed && `${model(previous)} → ${model(turn)}`, windowChanged
    ? t('Window changed from {before} to {after}', { before: tokens(before), after: tokens(after) })
    : `${tokens(before)} → ${tokens(after)}`].filter(Boolean).join(' · ')
}

function Composition({ turn, previous }) {
  const heading = [t('Context composition'), t('Selected turn'), ...(previous ? [t('Previous turn'), t('Change in tokens')] : []),
    t('Budget share and tokens')]
  const comparison = previous && change(turn, previous)
  return h('section', { className: 'bt-usage-composition' },
    previous ? h('p', null, `${t('Previous turn')} · ${turnLabel(previous)}`) : null,
    comparison ? h('p', { className: 'bt-usage-change' }, comparison) : null,
    h('div', { role: 'table', 'aria-label': t('Context composition'), 'data-compare': !!previous },
      h('div', { role: 'row' }, heading.map(label => h('span', { role: 'columnheader', key: label }, label))),
      Object.entries(categories).map(([key, label]) => {
        const value = reading(turn, key)
        const prior = previous && reading(previous, key)
        const budget = turn.usage?.budgets?.[key]
        const delta = value && prior && value.kind === prior.kind ? value.tokens - prior.tokens : undefined
        return h('div', { key, role: 'row', 'data-category': key },
          h('span', { role: 'rowheader' }, t(label)), h('span', { role: 'cell' }, quantity(value)),
          previous ? h('span', { role: 'cell' }, quantity(prior)) : null,
          previous ? h('span', { role: 'cell' }, delta === undefined ? t('Unavailable')
            : delta.toLocaleString(dateLocale(), { signDisplay: 'exceptZero' })) : null,
          h('span', { role: 'cell' }, count(budget) && turn.windowTokens > 0
            ? `${percent(budget / turn.windowTokens)} · ${number(budget)}` : t('Unavailable')))
      })),
    h('p', null, t('Values are in tokens. Input estimates can overlap. Budget shares use the window allocated for this turn.')))
}

function charges(turns) {
  const amounts = new Map()
  let partial = false
  for (const { usage } of turns) {
    let priced = 0
    for (const cost of usage?.costs ?? []) {
      const key = JSON.stringify([cost.currency, cost.kind, cost.basis])
      const amount = (amounts.get(key)?.amount ?? 0) + cost.amount
      amounts.set(key, { ...cost, amount })
      priced += cost.calls
    }
    if (!usage?.calls || priced < usage.calls) partial = true
  }
  if (!amounts.size) return t('Unavailable')
  return h('div', { className: 'bt-usage-charges' }, [...amounts].map(([key, cost]) =>
    h('div', { key }, [cost.currency, cost.amount.toLocaleString(dateLocale(), { maximumSignificantDigits: 10 }),
      cost.kind === 'actual' ? t('Actual') : t('Estimated'), cost.basis].join(' · '))), partial ? t('Partial coverage') : null)
}

function turnTotals(turn, turns) {
  const { usage } = turn
  const forecast = Number.isFinite(usage?.projectedUsage) && count(usage.projectedTokens)
    ? `${percent(usage.projectedUsage)} · ${tokens(usage.projectedTokens)}` : t('Unavailable')
  const reported = usage?.calls ? t('{reported} of {calls} calls reported usage', {
    reported: number(usage.reportedCalls), calls: number(usage.calls) }) : t('Unavailable')
  return fields([[t('Turn tokens across all calls'), quantity(reading(turn, 'total'))], [t('Usage reports'), reported],
    [t('Projected window usage'), forecast], [t('Turn cost'), charges([turn])],
    [t('Total cost for {count} loaded turns', { count: number(turns.length) }), charges(turns)]])
}

function names(items) {
  if (!Array.isArray(items)) return t('Unavailable')
  return items.join(' · ') || t('None')
}

function capabilities(items) {
  return names(items?.map(item => [item.kind === 'skill' ? t('Skill') : t('MCP tool'), item.name ?? t('Unavailable'),
    count(item.uses) ? `×${number(item.uses)}` : null, count(item.tokens) ? tokens(item.tokens) : null].filter(Boolean).join(' ')))
}

export function UsageDetails({ turn, previous, page }) {
  const remaining = reading(turn, 'remaining')
  const fraction = remaining && turn.windowTokens > 0 && remaining.tokens <= turn.windowTokens
    ? ` · ${percent(remaining.tokens / turn.windowTokens)}` : ''
  return h('article', { className: 'bt-usage-details' },
    h('div', { className: 'bt-usage-summary' },
      h('section', null, h('h4', null, t('Last model request')),
        fields([[t('Model'), model(turn)], [t('Context window'), tokens(turn.windowTokens)],
          [t('Input tokens'), quantity(reading(turn, 'input'))], [t('Output tokens'), quantity(reading(turn, 'output'))],
          [t('Output reserve'), tokens(turn.reserveTokens)], [t('Remaining tokens'), quantity(remaining) + fraction]])),
      h('section', null, h('h4', null, t('Turn usage and cost')), turnTotals(turn, page.items))),
    h('p', null, t('Input includes cached tokens. Estimates use the output reserve when output is unknown.')),
    h(Composition, { turn, previous }),
    h('h4', null, t('Tools and capabilities')),
    fields([[t('Tools exposed'), names(turn.tools)], [t('Loaded this turn'), capabilities(turn.loaded)],
      [t('Tools called'), names(turn.called)], [t('Available now'), capabilities(page.currentCapabilities)]]))
}

export function UsageTrend({ items, turn, onSelect }) {
  const [category, setCategory] = useState('results')
  const readings = items.map(item => reading(item, category))
  const scale = readings.reduce((max, value) => Math.max(max, value?.tokens ?? 0), 1)
  const labels = { ...categories, input: 'Input tokens', remaining: 'Remaining tokens', total: 'Turn tokens across all calls' }
  return h('section', { className: 'bt-usage-trend', 'aria-label': t('Usage trend') },
    h('label', null, t('Trend in tokens'), h(MenuSelect, { label: t('Trend in tokens'), value: category,
      onChange: setCategory, options: Object.entries(labels).map(([key, label]) => ({ value: key, label: t(label) })) })),
    h('ol', null, items.map((item, index) => {
      const value = readings[index]
      const difference = change(item, items[index + 1])
      return h('li', { key: item.id }, h('button', { type: 'button', 'aria-pressed': item.id === turn.id,
        onClick: () => onSelect(index) },
      h('span', null, turnLabel(item), h('small', null, `${model(item)} · ${tokens(item.windowTokens)}`),
        difference ? h('small', { className: 'bt-usage-change' }, difference) : null),
      h('span', { className: 'bt-usage-track', 'aria-hidden': true }, value
        ? h('span', { style: { width: `${100 * value.tokens / scale}%` } }) : null),
      h('span', null, quantity(value))))
    }).reverse()))
}
