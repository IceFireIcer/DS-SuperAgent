import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ContextPressureHistory, CONTEXT_PRESSURE_CSS } from './context-pressure.js'
import { ContextUsage, CONTEXT_USAGE_CSS } from './context-usage.js'
import { dateLocale, t } from './i18n.js'
import { roleName } from './roles.js'

const originLabels = { memory: 'Memory', project: 'Project index', source: 'Source event' }
const modeLabels = { summary: 'Recalled summary', reference: 'Recalled reference', read: 'Reader call' }
const pressureLabels = { normal: 'Normal', reduce: 'Reduce recall', externalize: 'Externalize results',
  checkpoint: 'Save checkpoint', compact: 'Compress history' }
const unavailable = () => t('Unavailable')
const number = value => Number.isFinite(value) ? value.toLocaleString(dateLocale()) : unavailable()
const names = items => items ? items.join(' · ') || t('None') : unavailable()

function rows(entries) {
  return h('dl', { className: 'bt-context-fields' }, entries.map(([label, value]) =>
    h('div', { key: label }, h('dt', null, label), h('dd', null, value))))
}

function Evidence({ turn, call, address }) {
  const [result, setResult] = useState(null)
  const request = useRef(null)
  useLayoutEffect(() => () => request.current?.abort(), [])
  const load = async (evidenceId, after) => {
    request.current?.abort()
    const controller = new window.AbortController()
    request.current = controller
    setResult({ evidenceId, loading: true })
    try {
      const page = await call('observe-context-evidence', { ...address, turnId: turn.id, evidenceId, maxBytes: 4096,
        ...(after ? { after } : {}) }, controller.signal)
      if (controller.signal.aborted) return
      if (page?.turnId !== turn.id || page.evidenceId !== evidenceId || typeof page.text !== 'string') throw new Error()
      setResult({ evidenceId, text: page.text, cursor: page.pagination?.cursor })
    } catch {
      if (!controller.signal.aborted) setResult({ evidenceId, error: true })
    }
  }
  // Pressure actions already provide a scoped reader for their own external results.
  const linked = new Set(turn.pressureHistory?.flatMap(report => report.actions?.map(action => action.evidenceId)))
  const evidence = turn.evidence?.filter(item => !item.id || !linked.has(item.id))
  if (!evidence?.length) return null
  return h('section', { className: 'bt-context-evidence' },
    h('h4', null, t('Original evidence')),
    h('p', null, t('Large tool results were stored outside the window.')),
    evidence.map((item, index) => h('div', { key: item.id ?? index },
      h('span', null, [item.source, `${number(item.totalBytes)} B`].filter(Boolean).join(' · ')),
      item.available && item.id ? h('button', { className: 'bt-soft', type: 'button',
        onClick: () => load(item.id), disabled: result?.loading, 'aria-pressed': item.id === result?.evidenceId }, t('View evidence'))
        : h('span', null, unavailable()))),
    result?.loading ? h('p', { role: 'status' }, t('Loading…')) : null,
    result?.error ? h('p', { role: 'alert' }, t('Evidence is no longer available.')) : null,
    result?.text !== undefined ? h('pre', { tabIndex: 0 }, result.text) : null,
    result?.cursor ? h('button', { className: 'bt-soft', type: 'button',
      onClick: () => load(result.evidenceId, result.cursor) }, t('Next evidence page')) : null)
}

function Turn({ turn, page, call, address, scopeKey, readOnly }) {
  const origins = turn.origins?.map(item => [t(originLabels[item.kind]), t(modeLabels[item.mode]), item.scope,
    item.id, item.revision == null ? null : `v${item.revision}`].filter(Boolean).join(' · '))
  const actions = [turn.checkpoint && t('Checkpoint saved'), turn.compacted && t('History compressed'),
    turn.handoff && [turn.handoff.reason === 'MAX_TOKENS' ? t('Output limit reached') : t('Context window reached'),
      turn.handoff.generation].filter(Boolean).join(' → ')].filter(Boolean)
  const facts = [[t('Sources'), names(origins)]]
  if (!turn.pressureHistory?.length) {
    facts.push([t('Projected pressure'), Object.hasOwn(pressureLabels, turn.pressure) ? t(pressureLabels[turn.pressure]) : unavailable()])
  }
  if (actions.length || !turn.pressureHistory?.length) facts.push([t('Window actions'), names(actions)])
  return h('article', { className: 'bt-context-turn' },
    rows(facts),
    h(ContextPressureHistory, { page, turn, address, call, scope: scopeKey, readOnly }),
    !readOnly && call ? h(Evidence, { turn, call, address }) : null)
}

export function ContextDialog({ role, address, call, onClose, owner, opener, page, scopeKey, readOnly, showTrend }) {
  const dialog = useRef(null)
  useLayoutEffect(() => {
    const node = dialog.current
    const trigger = opener ?? node.ownerDocument.activeElement
    if (node.showModal) node.showModal()
    else {
      node.setAttribute('open', '')
      node.querySelector('header button')?.focus()
    }
    return () => {
      if (node.open) node.close?.()
      if (trigger?.isConnected && !trigger.closest('[hidden],[inert]')) trigger.focus({ preventScroll: true })
    }
  }, [])
  const title = [roleName(role), owner, t('Turn context')].filter(Boolean).join(' · ')
  return h('dialog', { ref: dialog, className: 'bt-context-dialog', role: 'dialog', 'aria-label': title, onCancel: onClose,
    onKeyDown: event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } },
    h('header', null, h('strong', null, title), h('span', null, t('Read-only')),
      h('button', { className: 'bt-soft', type: 'button', onClick: onClose }, t('Close'))),
    h(ContextUsage, { page, role, address, call, scopeKey, onClose, showTrend, readOnly,
      renderTurn: (turn, visiblePage, visibleAddress) => h(Turn, { turn, page: visiblePage, address: visibleAddress,
        call, scopeKey, readOnly }) }))
}

export function ContextObserver({ call, instanceId, conversationId = 'main', role = 'main', observationId, generation, turnId,
  page, scopeKey, readOnly, wide = true }) {
  const [open, setOpen] = useState(null)
  const opener = useRef(null)
  const address = { instanceId, conversationId, ...(observationId ? { observationId } : {}),
    ...(generation == null ? {} : { generation: String(generation) }), ...(turnId === undefined ? {} : { turnId }) }
  const key = JSON.stringify([scopeKey, readOnly, role, address])
  useEffect(() => setOpen(null), [key])
  if (!call || !instanceId || role !== 'main' && !observationId || role === 'worker' && !address.generation) return null
  const label = `${roleName(role)} · ${t('Turn context')}`
  return h('div', { className: 'bt-context-observer' },
    h('button', { ref: opener, type: 'button', className: 'bt-soft', 'data-context-role': role, 'aria-label': label,
      'aria-haspopup': 'dialog', 'aria-expanded': open === key, title: label, onClick: () => setOpen(key) },
    wide ? role === 'main' ? label : t('Turn context') : h('span', { 'aria-hidden': true }, '◫')),
    open === key ? h(ContextDialog, { key, role, address, call, page, scopeKey, readOnly, opener: opener.current,
      onClose: () => setOpen(null) }) : null)
}

export const CONTEXT_OBSERVER_CSS = `
.bt-context-observer{flex:none;min-width:0}
.bt-role-cards .bt-context-observer>button{width:100%;min-height:32px;justify-content:flex-start}
.bt-product-side.bt-rail .bt-context-observer>button{width:44px;justify-content:center;font-size:18px}
.bt-context-dialog{width:min(620px,calc(100vw - 32px));max-height:calc(100dvh - 48px);overflow:auto;box-sizing:border-box;border:1px solid var(--bt-line);border-radius:16px;padding:0 20px 18px;margin:auto;color:var(--bt-ink);background:var(--bt-card);font:inherit;text-align:left;font-size:var(--bt-font-small);line-height:1.5;overflow-wrap:anywhere}
.bt-context-dialog::backdrop{background:var(--bt-scrim)}
.bt-context-dialog header,.bt-context-controls,.bt-context-evidence>div{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.bt-context-dialog header{position:sticky;top:0;background:var(--bt-card);padding:14px 0;border-bottom:1px solid var(--bt-line);margin-bottom:14px}
.bt-context-dialog header strong{font-size:15px}.bt-context-dialog header button{margin-inline-start:auto}
.bt-context-dialog header span,.bt-context-dialog dt,.bt-context-evidence p{color:var(--bt-ink-2)}
.bt-context-controls select{flex:1 1 16em;min-width:0;max-width:100%;padding:7px;border:1px solid var(--bt-line);border-radius:8px;color:inherit;font:inherit;background:var(--bt-card)}
.bt-context-dialog h4{margin:18px 0 6px;font:inherit;font-weight:600}
.bt-context-fields{margin:0}.bt-context-fields>div{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:12px;padding:5px 0;border-bottom:1px solid var(--bt-line)}
.bt-context-dialog dd{margin:0;font-variant-numeric:tabular-nums;text-align:end}
.bt-context-evidence>div{justify-content:space-between}.bt-context-evidence pre{max-height:32vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;border-radius:8px;background:var(--bt-hover)}
.bt-context-dialog :focus-visible,.bt-context-observer>button:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
${CONTEXT_USAGE_CSS}
${CONTEXT_PRESSURE_CSS}
`
