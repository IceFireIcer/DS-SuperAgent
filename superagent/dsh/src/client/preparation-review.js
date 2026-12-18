import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { productCall } from './api.js'
import { dateLocale, t } from './i18n.js'
import { reviewSession } from './preparation-review-session.js'

const states = {
  observed: 'Observed', preparing: 'Preparing in isolation', reviewable: 'Ready for review', authorized: 'Continuation authorized',
  stopped: 'Stopped', failed: 'Preparation failed', expired: 'Preparation expired', waiting: 'Waiting for budget',
  'budget-exhausted': 'Preparation budget exhausted', suppressed: 'Preparation skipped', silent: 'No draft returned',
}
const blocked = {
  rule: 'The rule or preparation is no longer current.', paused: 'Processing is paused or its controls changed.',
  policy: 'Current policy prevents continuation.', owned: 'The source event already belongs to another work item.',
}
const routing = { routing: 'Router is reviewing the draft.', accepted: 'A Ticket was established.',
  declined: 'Router declined the draft.', suppressed: 'Routing was stopped.', unknown: 'Routing outcome is unknown.' }
const addressing = { mention: 'Mention', direct: 'Direct message', ambient: 'Background event' }
const authors = { human: 'Person', bot: 'Bot', ci: 'CI', system: 'System' }
const reasons = {
  REPEATED_ECHO: 'A matching event was already handled.', CONCURRENCY_LIMIT: 'The rule reached its concurrent run limit.',
  COOLDOWN: 'The rule is cooling down.', NO_USEFUL_RESULT: 'The preparation returned no usable draft.',
  HOST_RESTART: 'The Host restarted during preparation.', PREPARATION_TIMED_OUT: 'The preparation timed out.',
  NO_PREPARATION_ADAPTER: 'The preparation service is unavailable.', RULE_CHANGED: blocked.rule,
  SOURCE_STOPPED: 'The source was stopped.', USAGE_PRICE_UNKNOWN: 'The budget requires a known price.',
  USAGE_BUDGET_EXCEEDED: 'The usage budget was reached.', ARTIFACT_UNVERIFIED: 'The prepared files failed verification.',
  PROACTIVE_PAUSED: blocked.paused, PROCESSING_PAUSED: blocked.paused, AMBIENT: 'Background events are observation only.',
}
const time = value => new Date(value).toLocaleString(dateLocale())
const stateLabel = value => t(states[value] ?? 'Unknown status')
const button = (label, onClick, disabled = false, extra = {}) => h('button', { type: 'button', className: 'bt-soft',
  onClick, disabled, ...extra }, t(label))

function History({ data, busy, load, open }) {
  return h('div', null,
    data.items.length ? h('ol', null, data.items.map(item => h('li', { key: item.runId },
      h('button', { type: 'button', className: 'bt-prep-history', disabled: busy, 'data-run': item.runId,
        onClick: event => open(item.runId, event.currentTarget) },
        h('span', { className: 'bt-prep-line' }, h('strong', null, item.linked ? t('Merged observation') : stateLabel(item.state)),
          h('span', null, time(item.createdAt))),
        h('span', null, item.summary || item.ruleId),
        item.communication === 'silent' ? h('small', null, t('Silent rule')) : null))))
      : h('p', null, t('No visible preparations on this page.')),
    data.cursor ? button('More preparation history', () => load({ more: true }), busy) : null)
}

function Usage({ data }) {
  const { usage, budget } = data
  return h('section', null, h('h4', null, t('Preparation usage')),
    budget ? h('div', null, t('{used} of {max} runs used in {seconds} s · {remaining} remaining', {
      used: budget.used, max: budget.max, seconds: budget.windowMs / 1000, remaining: budget.remaining })) : null,
    usage?.status === 'available' ? h('div', null,
      h('div', null, t('Usage reported for {reported} of {calls} calls', usage),
        usage.tokens !== undefined ? ' · ' + t('{tokens} tokens', usage) : null),
      usage.charges.map(charge => h('div', { key: JSON.stringify([charge.kind, charge.currency, charge.basis]) },
        t(charge.kind === 'actual' ? 'Reported cost' : 'Estimated cost'), ' · ', charge.amount, ' ', charge.currency, ' · ', charge.basis)),
      usage.unpriced ? h('div', null, t('Price unavailable for {count} calls.', { count: usage.unpriced })) : null)
      : h('div', null, t(usage?.status === 'over-budget' ? 'Usage exceeds the observation limit.' : 'Preparation usage unavailable.')))
}

function Files({ review, session }) {
  const { data, busy, preview, retry } = review
  const opener = useRef(null)
  const region = useRef(null)
  const selected = data.files?.find(file => file.fileId === (preview?.fileId ?? review.loadingFile))
  const returning = useRef(false)
  useLayoutEffect(() => {
    region.current?.focus()
  }, [preview, review.loadingFile])
  useLayoutEffect(() => {
    if (returning.current && !busy) {
      opener.current?.focus()
      returning.current = false
    }
  }, [preview, review.loadingFile, busy])
  const close = () => {
    returning.current = true
    session.closePreview()
  }
  if (!data.files?.length) return h('p', null, t('No preparation files recorded.'))
  return h('section', null,
    h('h4', null, t('Preparation files')),
    h('ul', null, data.files.map(file => h('li', { key: file.fileId, className: 'bt-prep-line' },
      h('span', null, file.name, ' · ', t('{bytes} bytes', file)),
      data.canPreview ? button('Preview', event => {
        opener.current = event.currentTarget
        void session.load({ file })
      }, busy || !!retry, { 'aria-label': t('Preview {file}', { file: file.name }) }) : null))),
    selected ? h('section', { className: 'bt-prep-preview', onKeyDown: event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    } }, h('div', { className: 'bt-prep-line' }, h('strong', null, t('Read-only preview · {name}', { name: selected.name })),
      button('Close preview', close)),
    preview ? h('pre', { tabIndex: 0, ref: region, 'aria-label': selected.name }, preview.text)
      : h('p', { role: 'status', tabIndex: -1, ref: region }, t('Loading…')),
    preview?.offset > 0 ? button('Previous file page', () => session.load({ file: selected, offset: Math.max(0, preview.offset - 8192) }), busy) : null,
    preview?.hasMore ? button('Next file page', () => session.load({ file: selected, offset: preview.nextOffset }), busy) : null) : null)
}

function Decisions({ review, session, access }) {
  const { busy, data, retry } = review
  const approve = !access.readOnly && !access.remote && data.canContinue
  const stop = !access.readOnly && access.canStop && (data.canStop || retry === 'stop' && data.canRetryDecision)
  return h('section', { className: 'bt-prep-decision' },
    data.authorization ? h('div', null, t(data.authorization.kind === 'rule' ? 'Authorized by rule at {time}' : 'Approved at {time}',
      { time: time(data.authorization.authorizedAt) })) : null,
    routing[data.routing] ? h('div', null, t(routing[data.routing])) : null,
    data.state === 'reviewable' || data.state === 'authorized' ? h('p', null,
      t('Continuation lets Router consider one Ticket. Publishing still requires separate authorization and delivery checks.')) : null,
    blocked[data.blocked] ? h('p', null, t(blocked[data.blocked])) : null,
    data.commandsAvailable === false ? h('p', null, t('Versioned preparation decisions are unavailable on this Host.')) : null,
    access.remote && data.state === 'reviewable' ? h('p', null, t('Preview and approval are available on the local Host.')) : null,
    stop ? h('p', null, t('Stopping cancels pending preparation and requests a stop for related active work.')) : null,
    retry ? h('p', { role: 'status' }, t('No receipt yet. Retry the same decision or refresh.')) : null,
    h('div', { className: 'bt-prep-actions' },
      approve && (!retry || retry === 'continue') ? button(retry ? 'Retry approval' : 'Authorize continuation',
        () => session.load({ action: 'continue' }), busy, { className: 'bt-primary' }) : null,
      stop && (!retry || retry === 'stop') ? button(retry ? 'Retry stop' : 'Stop preparation',
        () => session.load({ action: 'stop' }), busy) : null))
}

function Detail({ review, session, access, open }) {
  const { data, busy } = review
  const { remote, onViewWork, onViewSource } = access
  const { source, ruleName, ruleId, ruleRevision, ticketId } = data
  return h('div', { 'data-preparation-state': data.state },
    h('div', { className: 'bt-prep-line' }, h('strong', { role: 'status' }, stateLabel(data.state)), h('span', null, time(data.createdAt))),
    h('div', { className: 'bt-prep-columns' },
      h('section', null, h('h4', null, t('What triggered it')),
        h('div', null, t('Rule {name} · v{revision}', { name: ruleName || ruleId, revision: ruleRevision })),
        data.scope && !remote ? h('div', null, data.scope) : null,
        h('div', null, [authors[data.authorKind], addressing[data.addressing], data.communication === 'silent' && 'Silent rule']
          .filter(Boolean).map(value => t(value)).join(' · ')),
        !remote && source ? h('div', null, [source.sourceInstanceId, source.objectId, data.sourceVersion].filter(Boolean).join(' · ')) : null,
        !remote && data.text ? h('p', null, data.text) : null),
      h('section', null, h('h4', null, t('Work performed')),
        h('p', null, data.summary || t('No preparation summary recorded.')),
        reasons[data.reason] ? h('p', null, t(reasons[data.reason])) : null,
        data.modelSteps !== undefined ? h('div', null, t('Model calls completed · {count}', { count: data.modelSteps })) : null,
        data.writtenBytes !== undefined ? h('div', null, t('Bytes written · {count}', { count: data.writtenBytes })) : null,
        !remote ? h('div', null, h('h4', null, t('Verification evidence')), h('p', null, data.evidence || t('No verification evidence recorded.'))) : null)),
    !remote && data.state !== 'observed' ? h(Usage, { data }) : null,
    !remote && data.state !== 'observed' ? h(Files, { review, session }) : null,
    data.expiresAt && !remote ? h('div', null, t(data.expired ? 'Preparation files unavailable.' : 'Files retained until {time}',
      { time: time(data.expiresAt) })) : null,
    h('div', { className: 'bt-prep-actions' },
      data.linkedRunId ? button('View original preparation', event => open(data.linkedRunId, event.currentTarget), busy,
        { 'data-run': data.linkedRunId }) : null,
      ticketId && onViewWork ? button('View work', () => onViewWork({ ticketIds: [ticketId] }), busy) : null,
      !remote && source && onViewSource ? button('View source', () => onViewSource(source), busy) : null),
    h(Decisions, { review, session, access }))
}

function Panel({ access, runId, navigation, open, back }) {
  const handlers = useRef(access)
  const panel = useRef(null)
  handlers.current = access
  const [session] = useState(() => reviewSession({ ...access, runId, navigation }, handlers))
  const review = useSyncExternalStore(session.state.subscribe, session.state.getSnapshot, session.state.getSnapshot)
  useLayoutEffect(session.mount, [session])
  useLayoutEffect(() => {
    if (review.busy || !navigation.restore) return
    const target = [...panel.current.querySelectorAll('[data-run]')].find(node => node.dataset.run === navigation.restore.runId)
    target?.focus({ preventScroll: true })
    for (const [node, top] of navigation.restore.scroll) if (node.isConnected) node.scrollTop = top
    delete navigation.restore
  }, [navigation, review.busy])
  return h('section', { ref: panel, className: 'bt-preparation-review', 'aria-busy': review.busy },
    h('div', { className: 'bt-prep-line' }, h('h3', null, t(runId ? 'Preparation review' : 'Preparation history')),
      h('div', { className: 'bt-prep-actions' },
        back ? button('Back', back) : null,
        runId && !back ? button('Preparation history', event => open(undefined, event.currentTarget), false, { 'data-run': '' }) : null,
        button('Refresh', () => session.load(), review.busy || review.denied))),
    review.error ? h('div', { role: 'alert' }, t(review.error)) : null,
    review.busy && !review.data ? h('div', { role: 'status' }, t('Loading…')) : null,
    review.data ? runId ? h(Detail, { review, session, access, open })
      : h(History, { ...review, load: session.load, open }) : null)
}

function ReviewNavigation(access) {
  const [stack, setStack] = useState(() => [{ runId: access.runId, navigation: {} }])
  const { runId, navigation } = stack.at(-1)
  function open(id, trigger) {
    const scroll = []
    for (let node = trigger.parentElement; node; node = node.parentElement) {
      if (node.scrollTop) scroll.push([node, node.scrollTop])
    }
    navigation.restore = { runId: id ?? '', scroll }
    setStack([...stack, { runId: id, navigation: {} }])
  }
  return h(Panel, { key: stack.length, access, runId, navigation, open,
    back: stack.length > 1 ? () => setStack(stack.slice(0, -1)) : undefined })
}

export function PreparationReview({ call = productCall, remote = false, canStop = !remote, readOnly = false, ...props }) {
  const key = JSON.stringify([props.instanceId, props.scopeKey, props.runId, remote, canStop, readOnly])
  return h(ReviewNavigation, { ...props, key, call, remote, canStop, readOnly })
}

export const PREPARATION_REVIEW_CSS = `
.bt-preparation-review{container-type:inline-size;max-width:960px;min-width:0;margin-inline:auto;color:var(--bt-ink);font:400 13px/1.55 var(--bt-font);overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.bt-preparation-review h3,.bt-preparation-review h4{font-weight:600;font-size:14px;margin:0}
.bt-preparation-review h4{font-size:13px;margin-block:12px 4px}
.bt-preparation-review p{white-space:pre-wrap;margin-block:4px 8px}
.bt-preparation-review :is(ol,ul){padding:0;margin:0;list-style:none}
.bt-preparation-review li,.bt-prep-decision{border-block-start:1px solid var(--bt-line);padding-block:8px}
.bt-prep-columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 24px}
.bt-prep-line,.bt-prep-actions{display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px}
.bt-prep-line{justify-content:space-between;padding-block:4px}
.bt-prep-line>span:last-child,.bt-preparation-review small{color:var(--bt-ink-2)}
.bt-preparation-review [role=status],.bt-preparation-review button.bt-soft{color:var(--bt-accent-text)}
.bt-preparation-review button{min-height:36px;max-width:100%;white-space:normal;overflow-wrap:anywhere}
.bt-preparation-review button:disabled{opacity:.55;cursor:default}
.bt-preparation-review .bt-primary{padding-inline:14px;border:1px solid var(--bt-accent-text);border-radius:8px;font:inherit;font-weight:600;background:var(--bt-active);color:var(--bt-accent-text);cursor:pointer}
.bt-prep-decision{margin-top:12px}
.bt-prep-history{display:grid;grid-template-columns:minmax(0,1fr);width:100%;background:transparent;color:inherit;font:inherit;border:0;text-align:start;cursor:pointer}
.bt-prep-history:hover,.bt-prep-preview{background:var(--bt-active)}
.bt-prep-preview{padding:8px 12px;border-radius:8px}
.bt-prep-preview pre{max-height:40vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.bt-preparation-review :focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
@container(max-width:639px){.bt-prep-columns{grid-template-columns:minmax(0,1fr)}}
@media(pointer:coarse){.bt-preparation-review button{min-height:44px}}
`
