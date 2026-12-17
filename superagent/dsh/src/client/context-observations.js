import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { roleName } from './roles.js'

const categoryLabels = { system: 'System instructions', history: 'History', task: 'Task', memory: 'Memory',
  tools: 'Tool definitions', results: 'Tool results' }
const originLabels = { memory: 'Memory', project: 'Project index', source: 'Source event' }
const modeLabels = { summary: 'Recalled summary', reference: 'Recalled reference', read: 'Reader call' }
const pressureLabels = { normal: 'Normal', reduce: 'Reduce recall', externalize: 'Externalize results',
  checkpoint: 'Save checkpoint', compact: 'Compress history' }
const unavailable = () => t('Unavailable')
const number = value => Number.isFinite(value) ? value.toLocaleString(dateLocale()) : unavailable()
const names = items => items ? items.join(' · ') || t('None') : unavailable()
const metric = value => value?.kind === 'actual' || value?.kind === 'estimated'
  ? `${number(value.tokens)} · ${value.kind === 'actual' ? t('Actual') : t('Estimated')}` : unavailable()

function capabilityNames(items) {
  return names(items?.map(item => [item.kind === 'skill' ? t('Skill') : t('MCP tool'), item.name ?? unavailable(),
    item.uses ? `×${item.uses}` : null].filter(Boolean).join(' ')))
}

function rows(entries) {
  return h('dl', { className: 'bt-context-fields' }, entries.map(([label, value]) =>
    h('div', { key: label }, h('dt', null, label), h('dd', null, value))))
}

function turnName(turn) {
  const generation = turn.current ? t('Current generation') : t('Historical generation')
  return [Number.isFinite(turn.observedAt) ? new Date(turn.observedAt).toLocaleString(dateLocale()) : null,
    `${generation} ${turn.generation ?? ''}`.trim(), `#${turn.startSeq}–${turn.endSeq}`].filter(Boolean).join(' · ')
}

function Evidence({ turn, call, address }) {
  const [result, setResult] = useState(null)
  const sequence = useRef(0)
  useEffect(() => () => { sequence.current++ }, [])
  const load = async (evidenceId, after) => {
    const request = ++sequence.current
    setResult({ evidenceId, loading: true })
    try {
      const page = await call('observe-context-evidence', { ...address, turnId: turn.id, evidenceId, maxBytes: 4096,
        ...(after ? { after } : {}) })
      if (request !== sequence.current) return
      if (page?.turnId !== turn.id || page.evidenceId !== evidenceId || typeof page.text !== 'string') throw new Error()
      setResult({ evidenceId, text: page.text, cursor: page.pagination?.cursor })
    } catch {
      if (request === sequence.current) setResult({ evidenceId, error: true })
    }
  }
  if (!turn.evidence?.length) return null
  return h('section', { className: 'bt-context-evidence' },
    h('h4', null, t('Original evidence')),
    h('p', null, t('Large tool results were stored outside the window.')),
    turn.evidence.map((item, index) => h('div', { key: item.id ?? index },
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

function Turn({ turn, currentCapabilities, call, address }) {
  const origins = turn.origins?.map(item => [t(originLabels[item.kind]), t(modeLabels[item.mode]), item.scope,
    item.id, item.revision == null ? null : `v${item.revision}`].filter(Boolean).join(' · '))
  const actions = [turn.checkpoint && t('Checkpoint saved'), turn.compacted && t('History compressed'),
    turn.handoff && [turn.handoff.reason === 'MAX_TOKENS' ? t('Output limit reached') : t('Context window reached'),
      turn.handoff.generation].filter(Boolean).join(' → ')].filter(Boolean)
  return h('article', { className: 'bt-context-turn' },
    h('h4', null, t('Last model request')),
    rows([[t('Model'), [turn.provider, turn.model].filter(Boolean).join(' / ') || unavailable()],
      [t('Context window'), number(turn.windowTokens)], [t('Input tokens'), metric(turn.input)],
      [t('Output tokens'), metric(turn.output)], [t('Output reserve'), number(turn.reserveTokens)],
      [t('Remaining tokens'), metric(turn.remaining)]]),
    h('h4', null, t('Estimated input by category')),
    rows(Object.entries(categoryLabels).map(([key, label]) => [t(label), number(turn.estimates?.[key])])),
    h('h4', null, t('Turn context')),
    rows([[t('Context pressure'), pressureLabels[turn.pressure] ? t(pressureLabels[turn.pressure]) : unavailable()],
      [t('Window actions'), names(actions)], [t('Sources'), names(origins)],
      [t('Loaded this turn'), capabilityNames(turn.loaded)], [t('Tools exposed'), names(turn.tools)],
      [t('Tools called'), names(turn.called)], [t('Available now'), capabilityNames(currentCapabilities)]]),
    h(Evidence, { turn, call, address }))
}

export function ContextDialog({ role, address, call, onClose, owner }) {
  const dialog = useRef(null)
  const sequence = useRef(0)
  const exact = address.turnId !== undefined
  const [page, setPage] = useState(null)
  const [selection, setSelection] = useState('')
  const [failed, setFailed] = useState(false)
  const load = async after => {
    const request = ++sequence.current
    setPage(null)
    setFailed(false)
    try {
      const next = await call('observe-context', { ...address, limit: exact ? 1 : 20, ...(after ? { after } : {}) })
      if (request !== sequence.current) return
      if (next?.role !== role || !Array.isArray(next.items)) throw new Error()
      if (exact) {
        const turn = next.items[0]
        if (next.items.length !== 1 || turn?.id !== address.turnId || turn.role !== role
          || address.generation !== undefined && turn.generation !== address.generation) throw new Error()
      }
      setPage(next)
      setSelection(next.items[0]?.id ?? '')
    } catch {
      if (request === sequence.current) setFailed(true)
    }
  }
  useLayoutEffect(() => {
    const node = dialog.current
    if (node.showModal) node.showModal()
    else node.setAttribute('open', '')
    void load()
    return () => {
      sequence.current++
      if (node.open) node.close?.()
    }
  }, [])
  const turn = page?.items.find(item => item.id === selection)
  const title = [roleName(role), owner, t('Turn context')].filter(Boolean).join(' · ')
  return h('dialog', { ref: dialog, className: 'bt-context-dialog', 'aria-label': title, onCancel: onClose },
    h('header', null, h('strong', null, title), h('span', null, t('Read-only')),
      h('button', { className: 'bt-soft', type: 'button', onClick: onClose }, t('Close'))),
    failed ? h('p', { role: 'alert' }, t('Turn context is unavailable.'))
      : !page ? h('p', { role: 'status' }, t('Loading…'))
        : !turn ? h('p', { role: 'status' }, t('No turn context recorded.')) : null,
    exact && turn ? h('p', null, turnName(turn)) : null,
    exact && failed ? h('button', { type: 'button', className: 'bt-soft', onClick: () => load() }, t('Retry')) : null,
    !exact && (page || failed) ? h('div', { className: 'bt-context-controls' },
      turn ? h('select', { 'aria-label': t('Select turn'), value: selection, onChange: event => setSelection(event.target.value) },
        page.items.map(item => h('option', { key: item.id, value: item.id }, turnName(item)))) : null,
      page?.cursor ? h('button', { type: 'button', className: 'bt-soft', onClick: () => load(page.cursor) }, t('Earlier turns')) : null,
      h('button', { type: 'button', className: 'bt-soft', onClick: () => load() }, t('Latest turns'))) : null,
    turn ? h(Turn, { key: turn.id, turn, currentCapabilities: page.currentCapabilities, call, address }) : null)
}

export function ContextObserver({ call, instanceId, conversationId = 'main', role = 'main', observationId, generation, turnId, wide = true }) {
  const [open, setOpen] = useState(null)
  const address = { instanceId, conversationId, ...(observationId ? { observationId } : {}),
    ...(generation == null ? {} : { generation: String(generation) }), ...(turnId === undefined ? {} : { turnId }) }
  const key = JSON.stringify([role, address])
  useEffect(() => setOpen(null), [key])
  if (!call || !instanceId || role !== 'main' && !observationId || role === 'worker' && !address.generation) return null
  const label = `${roleName(role)} · ${t('Turn context')}`
  return h('div', { className: 'bt-context-observer' },
    h('button', { type: 'button', className: 'bt-soft', 'data-context-role': role, 'aria-label': label,
      'aria-haspopup': 'dialog', 'aria-expanded': open === key, title: label, onClick: () => setOpen(key) },
    wide ? role === 'main' ? label : t('Turn context') : h('span', { 'aria-hidden': true }, '◫')),
    open === key ? h(ContextDialog, { key, role, address, call, onClose: () => setOpen(null) }) : null)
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
@media(max-width:480px){.bt-context-dialog{padding:0 12px 12px}.bt-context-controls select{flex-basis:100%}}
`
