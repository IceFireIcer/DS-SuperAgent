import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'

const stages = { reduce: 'Reduce recall', externalize: 'Externalize results', checkpoint: 'Save checkpoint', compact: 'Attempt compression' }
const actions = { reduce: 'Recall reduction', externalize: 'External storage', checkpoint: 'Checkpoint', compact: 'History compression' }
const outcomes = { applied: 'Applied', skipped: 'Skipped', failed: 'Failed' }
const triggers = { threshold: 'Pressure threshold reached', 'input-limit': 'Input limit exceeded',
  'inline-limit': 'Inline result limit exceeded', 'memory-budget': 'Recall allocation reached' }
const reasons = { 'no-safe-replacement': 'No settled range or no smaller checkpoint that fits.',
  'live-exchange': 'The tool exchange was still in progress.',
  unsettled: 'No settled history range was available.', 'does-not-fit': 'The checkpoint exceeds the available input space.',
  'no-reduction': 'The checkpoint would not reduce history.', exhausted: 'The request exceeded the input limit.',
  'not-applied': 'Replacement was not applied.', stale: 'The session, authorization or direction changed.',
  persistence: 'Storage could not confirm the change.', cancelled: 'Cancelled', denied: 'Access changed.', failed: 'Action failed.' }
const summaries = { local: 'Local checkpoint', summarized: 'Process notes selected', unavailable: 'Summary unavailable',
  timeout: 'Summary timed out', revoked: 'Summary access revoked', incompatible: 'Invalid summary response' }
const fields = { originalGoal: 'Original goal', latestRequirement: 'Latest requirement', priorRequests: 'Earlier requests',
  constraints: 'Constraints', permissions: 'Permissions', acceptanceCriteria: 'Acceptance criteria', unfinished: 'Unfinished work',
  dependencies: 'Dependencies', questions: 'Questions', decisions: 'Decisions', rejected: 'Rejected proposals',
  failedReasons: 'Failure reasons', files: 'File references', evidence: 'Evidence', deliverables: 'Deliverables' }
const gaps = { before: 'Missing history before compression.', after: 'Missing history after compression.', unknown: 'Comparison unavailable.',
  both: 'Both history readings are missing.', method: 'Estimation methods differ.', operation: 'Readings belong to different replacements.' }
const count = value => Number.isSafeInteger(value) && value >= 0
const number = value => count(value) ? value.toLocaleString(dateLocale()) : t('Unavailable')
const time = value => count(value) && value <= 8640000000000000 ? new Date(value).toLocaleString(dateLocale()) : t('Unavailable')
const label = (dictionary, key) => Object.hasOwn(dictionary, key) ? t(dictionary[key]) : t('Unavailable')
const percent = value => value.toLocaleString(dateLocale(), { style: 'percent', maximumFractionDigits: 4 })

function Thresholds({ policy, windowTokens, current, remaining }) {
  const levels = Object.entries(stages)
  const valid = levels.every(([name], index) => {
    const value = policy?.thresholds?.[name]
    return Number.isFinite(value) && value <= 1 && value > (index ? policy.thresholds[levels[index - 1][0]] : 0)
  })
  const measured = current && valid && ['estimated', 'actual'].includes(remaining?.kind) && count(remaining.tokens)
    && count(windowTokens) && windowTokens > 0 && remaining.tokens <= windowTokens
  const usage = measured ? (windowTokens - remaining.tokens) / windowTokens : undefined
  const reached = measured && levels.findLast(([name]) => usage >= policy.thresholds[name])
  return h('section', null,
    h('h4', null, current ? t('Next request thresholds') : t('Thresholds for this request')),
    measured ? h('p', null, t('Projected pressure at {ratio} occupancy · {action} · {basis}', {
      ratio: percent(usage), action: reached ? t(reached[1]) : t('Normal'),
      basis: t(remaining.kind === 'actual' ? 'Actual' : 'Estimated') })) : null,
    valid ? h('dl', { className: 'bt-pressure-levels' }, levels.map(([name, title]) => {
      const value = policy.thresholds[name]
      const lower = Math.floor(value * windowTokens)
      return h('div', { key: name }, h('dt', null, t(title)), h('dd', null, percent(value),
        count(windowTokens) && windowTokens > 0 ? h('small', null, t('From {count} tokens',
          { count: number(lower / windowTokens >= value ? lower : lower + 1) })) : null))
    })) : h('p', null, t('No policy snapshot available.')),
    valid && current ? h('p', null, t('Token limits assume the same window. The next input determines which thresholds are reached.')) : null)
}

function Savings({ history }) {
  const { beforeTokens, afterTokens, savedTokens, gap, method } = history ?? {}
  const comparable = !gap && method === 'event-json-utf8-v1' && count(beforeTokens) && count(afterTokens)
    && savedTokens === beforeTokens - afterTokens
  return h('div', { className: 'bt-pressure-savings' },
    h('span', null, t('History before · {tokens} tokens', { tokens: number(beforeTokens) })),
    h('span', null, t('History after · {tokens} tokens', { tokens: number(afterTokens) })),
    comparable ? h('strong', null, t(savedTokens < 0 ? 'Estimated increase · {count} tokens' : 'Estimated savings · {count} tokens',
      { count: number(Math.abs(savedTokens)) })) : h('strong', null, label(gaps, gap ?? (history ? 'unknown' : 'both'))),
    comparable ? h('small', null, t('Estimate per message or tool result, using UTF-8 JSON bytes divided by three and rounded up.')) : null)
}

function Original({ evidence, address, call, turnId }) {
  const [state, setState] = useState({})
  const active = useRef(null)
  useLayoutEffect(() => () => active.current?.abort(), [])
  const read = async after => {
    active.current?.abort()
    const controller = new window.AbortController()
    active.current = controller
    setState({ busy: true })
    try {
      const { instanceId, conversationId, observationId, generation } = address
      const page = await call('observe-context-evidence', { instanceId, ...(conversationId ? { conversationId } : {}),
        ...(observationId ? { observationId } : {}), ...(generation == null ? {} : { generation: String(generation) }), turnId, evidenceId: evidence.id,
        maxBytes: 4096, ...(after ? { after } : {}) }, controller.signal)
      if (controller.signal.aborted) return
      if (page?.turnId !== turnId || page.evidenceId !== evidence.id || typeof page.text !== 'string') throw new Error()
      setState({ text: page.text, cursor: page.pagination?.cursor })
    } catch {
      if (!controller.signal.aborted) setState({ error: true })
    }
  }
  return h('div', { className: 'bt-pressure-original' },
    h('button', { className: 'bt-soft', type: 'button', disabled: state.busy, onClick: () => read() },
      state.error ? t('Retry') : t('View evidence')),
    state.busy ? h('span', { role: 'status' }, t('Loading…')) : null,
    state.error ? h('span', { role: 'alert' }, t('Evidence is no longer available.')) : null,
    state.text !== undefined ? h('pre', { tabIndex: 0 }, state.text) : null,
    state.cursor ? h('button', { className: 'bt-soft', type: 'button', onClick: () => read(state.cursor) }, t('Next evidence page')) : null)
}

function Action({ item, turn, address, call, readOnly }) {
  const evidence = !readOnly && item.evidenceId && turn.evidence?.find(entry => entry.available && entry.id === item.evidenceId)
  const retained = !readOnly && item.retained?.filter(key => Object.hasOwn(fields, key)).map(key => t(fields[key]))
  const applied = item.status === 'applied'
  return h('details', { className: 'bt-pressure-action' },
    h('summary', null, h('strong', null, label(actions, item.kind)), ' · ', label(outcomes, item.status),
      h('span', null, item.observedTime ? t('Observed {time}', { time: time(item.at) }) : time(item.at))),
    h('p', null, label(triggers, item.trigger), item.reason ? ` · ${label(reasons, item.reason)}` : ''),
    item.range ? h('p', null, t('Replaced events {start}–{end}', { start: item.range.startSeq, end: item.range.endSeq })) : null,
    count(item.throughSeq) ? h('p', null, t('Saved through event {seq}', { seq: item.throughSeq })) : null,
    count(item.omittedInjections) ? h('p', null, t('{count} optional recall entries omitted', { count: number(item.omittedInjections) })) : null,
    count(item.omittedSummaries) ? h('p', null, t('References kept without summaries · {count}', { count: number(item.omittedSummaries) })) : null,
    !readOnly && item.checkpointId ? h('p', null, t('Checkpoint'), ' · ', h('code', null, item.checkpointId)) : null,
    item.summaryStatus ? h('p', null, label(summaries, item.summaryStatus)) : null,
    item.kind === 'compact' && applied ? h(Savings, { history: item.history }) : null,
    item.kind === 'compact' && applied ? h('p', null, item.summarySource === 'selected-notes'
      ? t('Retained local facts and selected process notes.') : item.summarySource === 'checkpoint'
        ? t('Retained local checkpoint facts.') : t('Summary source unavailable.')) : null,
    retained?.length ? h('p', null, retained.join(' · ')) : null,
    !readOnly && item.notes?.length ? h('ul', null, item.notes.map((note, index) => h('li', { key: index }, note))) : null,
    item.kind === 'externalize' && applied ? h('p', null, [evidence?.source, `${number(item.totalBytes)} B`].filter(Boolean).join(' · '),
      evidence && call ? null : ` · ${t('Unavailable')}`) : null,
    evidence && call ? h(Original, { key: evidence.id, evidence, call, address, turnId: turn.id }) : null)
}

function successfulActions(turns) {
  const compact = new Set()
  const external = new Set()
  for (const turn of turns) for (const report of turn.pressureHistory ?? []) for (const item of report.actions ?? []) {
    if (!item.id || item.status !== 'applied') continue
    if (item.kind === 'compact') compact.add(item.id)
    if (item.kind === 'externalize') external.add(item.id)
  }
  return { compact: number(compact.size), external: number(external.size) }
}

export function ContextPressureHistory({ page, turn: selection = page?.items?.[0], address, call, scope, readOnly = false }) {
  if (!selection) return h('p', { role: 'status' }, t('No turn context recorded.'))
  // A refresh can revoke the evidence of the same turn while the parent still holds an earlier selection.
  const turn = page?.items?.find(entry => entry.id === selection.id)
  if (!turn || !address?.instanceId || page.role !== turn.role || turn.role !== selection.role || turn.generation !== selection.generation
    || address.turnId && address.turnId !== turn.id || address.generation != null && String(address.generation) !== turn.generation
    || turn.role !== 'main' && !address.observationId) return h('p', { role: 'alert' }, t('Turn context is unavailable.'))
  const key = JSON.stringify([scope, address.instanceId, address.conversationId, address.observationId, turn.role,
    turn.generation, turn.id, readOnly])
  const current = turn.current && page.items[0]?.id === turn.id && !address.turnId && !address.after && page.contextPolicy
  const reports = [...new Map((turn.pressureHistory ?? []).map(report => [report.id, report])).values()]
  return h('section', { key, className: 'bt-pressure', 'aria-label': t('Compression history') },
    h('h3', null, t('Compression history')),
    h('p', null, t('Turn {start}–{end}', { start: turn.startSeq, end: turn.endSeq }),
      turn.generation == null ? '' : ` · ${t(turn.current ? 'Current generation' : 'Historical generation')} ${turn.generation}`),
    current ? h(Thresholds, { policy: page.contextPolicy, windowTokens: turn.windowTokens, remaining: turn.remaining, current: true }) : null,
    page.items.some(item => item.pressureHistory?.length) ? h('p', { className: 'bt-pressure-count' },
      t('Confirmed on this page · Compressions {compact} · External results {external}', successfulActions(page.items))) : null,
    !reports.length ? h('p', null, t('This turn has no detailed pressure record.')) : null,
    reports.map(report => {
      const { forecast } = report
      const predicted = forecast && count(forecast.projectedTokens) && count(forecast.windowTokens) && forecast.windowTokens > 0
      const entries = [...new Map((report.actions ?? []).map(item => [item.id, item])).values()]
      return h('article', { key: report.id },
        h('h4', null, report.beforeNext ? t('Before the following request') : t('Request forecast')),
        h('p', null, predicted ? t('{used} of {window} tokens · {ratio} · {action}', { used: number(forecast.projectedTokens),
          window: number(forecast.windowTokens), ratio: percent(forecast.projectedTokens / forecast.windowTokens),
          action: forecast.pressure === 'normal' ? t('Normal') : label(stages, forecast.pressure) }) : t('Unavailable')),
        h(Thresholds, { policy: report.policy, windowTokens: forecast?.windowTokens }),
        h('h4', null, t('Recorded actions')),
        entries.length ? entries.map(item => h(Action, { key: item.id, item, turn, address, call, readOnly }))
          : h('p', null, t('No actions recorded.')))
    }))
}

export const CONTEXT_PRESSURE_CSS = `
.bt-pressure{container:pressure / inline-size;max-width:960px;min-width:0;color:var(--bt-ink);font-size:var(--bt-font-small);line-height:1.5;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.bt-pressure h3,.bt-pressure h4{font-weight:600;margin:14px 0 4px}.bt-pressure p{margin:4px 0;color:var(--bt-ink-2)}
.bt-pressure-levels{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin:6px 0}
.bt-pressure-levels>div{padding:8px 10px;background:var(--bt-hover);border-radius:8px}
.bt-pressure .bt-pressure-levels dd{margin:0;text-align:start;font-weight:600}.bt-pressure-levels small,.bt-pressure-savings small{display:block;font-weight:400;color:var(--bt-ink-2);font-size:inherit}
.bt-pressure .bt-pressure-count{margin-block:12px;color:var(--bt-ink)}
.bt-pressure-action{border-top:1px solid var(--bt-line);padding-block:6px}.bt-pressure-action summary{cursor:pointer;padding:6px 0;min-height:24px}
.bt-pressure-action summary span{color:var(--bt-ink-2);margin-inline-start:10px}.bt-pressure-action li{white-space:pre-wrap}
.bt-pressure-savings{display:grid;gap:4px;padding:8px 0}.bt-pressure-original pre{max-height:32vh;white-space:pre-wrap;overflow:auto;overflow-wrap:anywhere;padding:10px;background:var(--bt-hover);border-radius:8px}
.bt-pressure :is(summary,button,pre):focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
@container pressure (width < 640px){.bt-pressure-levels{grid-template-columns:repeat(2,minmax(0,1fr))}.bt-pressure-action summary span{display:block;margin:2px 0 0}}
`
