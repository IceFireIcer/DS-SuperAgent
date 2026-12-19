import { createElement as h, useEffect, useState } from 'react'
import { ContextObserver } from './context-observations.js'
import { dateLocale, t } from './i18n.js'
import { Card } from './product-card.js'
import { DetailList, InlineNotice } from './product-settings-components.js'

const pressure = { normal: 'Normal', reduce: 'Reduce recall', externalize: 'Externalize results',
  checkpoint: 'Save checkpoint', compact: 'Compress history' }
const stages = ['reduce', 'externalize', 'checkpoint', 'compact']
const tokens = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString(dateLocale()) : t('Unavailable')
const ratio = value => Number.isFinite(value) && value > 0 && value <= 1
const percent = value => value.toLocaleString(dateLocale(), { style: 'percent', maximumFractionDigits: 4 })

function CurrentTurn({ turn }) {
  if (!turn) return h('p', null, t('No turn context recorded.'))
  const { remaining } = turn
  const measured = ['actual', 'estimated'].includes(remaining?.kind) && Number.isSafeInteger(remaining.tokens) && remaining.tokens >= 0
  const actions = [turn.checkpoint && t('Checkpoint saved'), turn.compacted && t('History compressed'),
    turn.handoff && t('Handoff recorded')].filter(Boolean)
  return h(DetailList, { items: [
    { label: t('Last model request'), value: [turn.provider, turn.model,
      Number.isFinite(turn.observedAt) && new Date(turn.observedAt).toLocaleString(dateLocale())].filter(Boolean).join(' · ') || t('Unavailable') },
    { label: t('Context window'), value: tokens(turn.windowTokens) },
    { label: t('Remaining tokens'), value: measured
      ? `${tokens(remaining.tokens)} · ${t(remaining.kind === 'actual' ? 'Actual' : 'Estimated')}` : t('Unavailable') },
    { label: t('Output reserve'), value: tokens(turn.reserveTokens) },
    { label: t('Projected pressure'), value: Object.hasOwn(pressure, turn.pressure) ? t(pressure[turn.pressure]) : t('Unavailable') },
    { label: t('Recorded actions'), value: actions.join(' · ') || t('Not recorded') },
  ] })
}

function ContextPolicy({ policy }) {
  const { thresholds, overrides, routerHandoff } = policy ?? {}
  const valid = stages.every((key, index) => ratio(thresholds?.[key])
    && (index === 0 || thresholds[key] > thresholds[stages[index - 1]]))
  if (!valid) return h(InlineNotice, { tone: 'warn' }, t('This Host has not reported its effective context policy.'))
  const rows = stages.map(key => {
    const source = Array.isArray(overrides) ? t(overrides.includes(key) ? 'Host configuration' : 'Host default') : t('Source unavailable')
    return { label: t(pressure[key]), value: `${percent(thresholds[key])} · ${source}` }
  })
  rows.push({ label: t('Main and Worker handoff'), value: t('After the turn, check usage against the compression threshold of {limit}.',
    { limit: percent(thresholds.compact) }) })
  rows.push({ label: t('Router handoff'), value: ratio(routerHandoff)
    ? t('Host rule · peak usage reaches {limit} or the output limit is reached.', { limit: percent(routerHandoff) }) : t('Unavailable') })
  return h('div', { className: 'bt-memory-policy' },
    h('h4', null, t('Effective thresholds and handoff rules')),
    h('p', null, t('These Host rules are read-only. Forecasts guide the next request. Recorded actions come from the turn history.')),
    h(DetailList, { items: rows }))
}

export function MemoryContextSettings({ instanceId, conversationId, generation, call, scopeKey, readOnly }) {
  const [state, setState] = useState({ loading: true })
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    const controller = new window.AbortController()
    const { signal } = controller
    const address = { instanceId, conversationId, limit: 1, ...(generation == null ? {} : { generation: String(generation) }) }
    setState({ loading: true })
    void call('observe-context', address, signal).then(page => {
      if (signal.aborted) return
      if (page?.role !== 'main' || !Array.isArray(page.items) || page.instanceId && page.instanceId !== instanceId
        || page.conversationId && page.conversationId !== conversationId) {
        setState({ failed: true })
        return
      }
      const latest = page.items[0]
      const current = latest?.role === 'main' && latest.current === true
        && (generation == null || String(generation) === latest.generation)
      setState({ page: current ? page : null, policy: page.contextPolicy })
    }, () => { if (!signal.aborted) setState({ failed: true }) })
    return () => controller.abort()
  }, [call, instanceId, conversationId, generation, scopeKey, readOnly, refresh])
  return h(Card, { title: t('Context and handoff') },
    h('div', { className: 'bt-product-memory-form' }, h('strong', null, t('Main conversation · {id}', { id: conversationId })),
      h('button', { type: 'button', className: 'bt-soft', disabled: state.loading,
        onClick: () => setRefresh(value => value + 1) }, t('Refresh'))),
    state.loading ? h('p', { role: 'status' }, t('Loading…'))
      : state.failed ? h(InlineNotice, { tone: 'warn' }, t('Turn context is unavailable.'))
        : h(CurrentTurn, { turn: state.page?.items[0] }),
    state.page?.items[0].id ? h(ContextObserver, { page: state.page, call, instanceId, conversationId, generation,
      scopeKey, readOnly }) : null,
    !state.loading && !state.failed ? h(ContextPolicy, { policy: state.policy }) : null)
}
