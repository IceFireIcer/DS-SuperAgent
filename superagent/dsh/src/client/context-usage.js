import { createElement as h, Fragment, useLayoutEffect, useRef, useState } from 'react'
import { turnLabel, UsageDetails, UsageTrend } from './context-usage-details.js'
import { ContextEvidenceChain, CONTEXT_EVIDENCE_CHAIN_CSS } from './context-evidence-chain.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'
import { MenuSelect } from './menu-select.js'

function validPage(page, role, address) {
  if (page?.role !== role || !Array.isArray(page.items) || !address.instanceId) return false
  if (page.instanceId !== undefined && page.instanceId !== address.instanceId
    || page.conversationId !== undefined && page.conversationId !== address.conversationId) return false
  if (role !== 'main' && !address.observationId || role === 'worker' && !address.generation) return false
  if (address.turnId !== undefined && (page.items.length !== 1 || page.items[0]?.id !== address.turnId)) return false
  return page.items.every(turn => turn?.role === role && typeof turn.id === 'string' && turn.id
    && (address.generation === undefined || turn.generation === address.generation))
}

function appendEarlier(page, earlier) {
  // Only the head page describes the next request. The new cursor belongs to the tail.
  return { ...earlier, contextPolicy: page.contextPolicy, items: [...page.items, ...earlier.items] }
}

function TurnBrowser({ page: initial, role, address, call, scopeKey, readOnly, onClose, renderTurn, showTrend = false }) {
  const { turnId, ...scope } = address
  const [page, setPage] = useState(() => validPage(initial, role, address) ? initial : null)
  const [exact, setExact] = useState(turnId !== undefined)
  const [index, setIndex] = useState(0)
  const [trend, setTrend] = useState(showTrend)
  const [loading, setLoading] = useState(false)
  const [searchAfter, setSearchAfter] = useState()
  const [permissionRevision, setPermissionRevision] = useState(0)
  const request = useRef(null)
  const selector = useRef(null)
  const turn = page?.items[index]
  const previous = page?.items[index + 1]
  const canLoad = typeof call === 'function'
  useLayoutEffect(() => {
    const invalidate = () => {
      request.current?.abort()
      request.current = null
      setLoading(false)
      setPage(null)
      setIndex(0)
      setSearchAfter(undefined)
      setPermissionRevision(value => value + 1)
    }
    window.addEventListener('bt-context-evidence-invalidated', invalidate)
    return () => window.removeEventListener('bt-context-evidence-invalidated', invalidate)
  }, [])
  useLayoutEffect(() => {
    setPage(validPage(initial, role, address) ? initial : null)
    setExact(turnId !== undefined)
    setIndex(0)
    setLoading(false)
    setSearchAfter(undefined)
    setTrend(showTrend)
    if (initial === undefined) void load('initial')
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [initial])

  async function load(action) {
    if (request.current || !canLoad || !address.instanceId || role !== 'main' && !address.observationId
      || role === 'worker' && !address.generation) return
    const controller = new window.AbortController()
    request.current = controller
    const { signal } = controller
    setLoading(true)
    const read = async (after, pinned = false) => {
      const target = pinned ? address : scope
      const result = await call('observe-context', { ...target, limit: pinned ? 1 : 20, ...(after ? { after } : {}) }, signal)
      signal.throwIfAborted()
      if (!validPage(result, role, target) || result.cursor && result.cursor === after) throw new Error()
      return result
    }
    try {
      let next
      let selected = 0
      if (action === 'initial') {
        // A dialog may be mounted and discarded in the same React commit.
        await Promise.resolve()
        signal.throwIfAborted()
        next = await read(undefined, turnId !== undefined)
      } else if (action === 'compare' && exact) {
        // Exact links have no cursor. Locate the same authorized turn before enabling navigation.
        next = await read(searchAfter)
        selected = next.items.findIndex(item => item.id === turnId)
        if (selected < 0) {
          if (!next.cursor) throw new Error()
          setSearchAfter(next.cursor)
          return
        }
        if (selected === next.items.length - 1 && next.cursor) {
          const earlier = await read(next.cursor)
          next = appendEarlier(next, earlier)
        }
      } else if (action === 'earlier' || action === 'compare') {
        const earlier = await read(page.cursor)
        next = appendEarlier(page, earlier)
        selected = action === 'earlier' && earlier.items.length ? page.items.length : index
      } else {
        next = await read(undefined, exact)
      }
      signal.throwIfAborted()
      if (new Set(next.items.map(item => item.id)).size !== next.items.length) throw new Error()
      setPage(next)
      setIndex(selected)
      setSearchAfter(undefined)
      if (action === 'compare') setExact(false)
    } catch {
      if (signal.aborted) return
      setPage(null)
      setSearchAfter(undefined)
      setTrend(false)
    } finally {
      if (!signal.aborted) {
        request.current = null
        setLoading(false)
      }
    }
  }

  function select(next) {
    if (loading || exact) return
    if (page.items[next]) setIndex(next)
    else if (next === page.items.length && page.cursor) void load('earlier')
  }

  function navigate(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target.closest?.('[aria-haspopup="menu"], [role="menu"]')) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      select(index + (event.key === 'ArrowLeft' ? 1 : -1))
    }
  }

  const button = (label, click, disabled = false, props = {}) => h('button', { type: 'button', className: 'bt-soft',
    'aria-disabled': disabled || loading, onClick: () => { if (!disabled && !loading) click() }, ...props }, label)
  const controls = !turn ? null : h('div', { className: 'bt-context-controls', onKeyDown: navigate },
    exact ? null : h(MenuSelect, { ref: selector, label: t('Select turn'), value: turn.id,
      onChange: value => select(page.items.findIndex(item => item.id === value)),
      options: page.items.map(item => ({ value: item.id, label: turnLabel(item) })) }),
    exact ? null : button(t('Previous turn'), () => select(index + 1), !previous && !page.cursor),
    exact ? null : button(t('Next turn'), () => select(index - 1), index === 0),
    canLoad && (exact || !previous && page.cursor)
      ? button(searchAfter ? t('Continue finding this turn') : t('Compare turns'), () => load('compare')) : null,
    !exact && canLoad && page.cursor ? button(t('Earlier turns'), () => load('earlier')) : null,
    !exact && canLoad ? button(t('Latest turns'), () => load('latest')) : null,
    !exact && page.items.length > 1 ? button(t('Usage trend'), () => setTrend(!trend), false, { 'aria-expanded': trend }) : null)

  useLayoutEffect(() => {
    if (!loading && !exact && selector.current && document.activeElement === document.body) selector.current.focus()
  }, [loading, exact])

  return h('section', { className: 'bt-context-usage', 'aria-busy': loading },
    controls,
    loading ? h('p', { role: 'status' }, t('Loading…')) : null,
    !loading && !page ? h('p', { role: 'alert' }, t('Turn context is unavailable.')) : null,
    !loading && page && !turn ? h('p', { role: 'status' }, t('No turn context recorded.')) : null,
    !turn && !loading && canLoad ? button(page ? t('Latest turns') : t('Retry'), () => load('retry')) : null,
    turn ? h(Fragment, null,
      h('p', { className: 'bt-usage-position', 'aria-live': 'polite' }, turnLabel(turn)),
      trend && page.items.length > 1 ? h(UsageTrend, { items: page.items, turn, onSelect: select }) : null,
      h(UsageDetails, { turn, previous, page }),
      loading ? null : h(Fragment, { key: JSON.stringify([turn.id, permissionRevision]) },
        h(ContextEvidenceChain, { role, call, scopeKey, readOnly, address: { ...scope, turnId: turn.id } }),
        renderTurn?.(turn, page, exact ? address : scope))) : null,
    onClose ? h('button', { type: 'button', className: 'bt-soft bt-usage-return', onClick: onClose },
      t('Back to {role}', { role: roleName(role) })) : null)
}

export function ContextUsage(props) {
  const { role, address, scopeKey } = props
  return h(TurnBrowser, { ...props, key: JSON.stringify([scopeKey, role, address.instanceId, address.conversationId,
    address.observationId, address.generation, address.turnId]) })
}

export const CONTEXT_USAGE_CSS = CONTEXT_EVIDENCE_CHAIN_CSS + `
.bt-context-dialog:has(.bt-context-usage){width:min(912px,calc(100vw - 48px));font-variant-numeric:tabular-nums}
.bt-context-dialog:has(.bt-context-usage)>header{z-index:2}
.bt-context-usage{min-width:0;overflow-wrap:anywhere}
.bt-context-usage :is(button,.bt-choice-trigger){scroll-margin-block:72px 12px}
.bt-context-usage button[aria-disabled=true]{cursor:default;opacity:.6}
.bt-context-usage .bt-context-controls{gap:6px}
.bt-context-usage .bt-context-controls .bt-choice-trigger{flex-basis:100%}
.bt-context-usage .bt-usage-position{margin:12px 0 0;font-weight:600}
.bt-usage-summary{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}
.bt-usage-summary .bt-context-fields>div{grid-template-columns:minmax(0,1fr) minmax(0,1.2fr)}
.bt-usage-details p{color:var(--bt-ink-2);margin:8px 0 12px}
.bt-usage-details .bt-usage-change,.bt-context-usage .bt-usage-change{color:var(--bt-accent-text,var(--bt-ink));font-weight:600}
.bt-usage-composition{margin-top:18px}
.bt-usage-composition [role=row]{display:grid;grid-template-columns:1.2fr 1fr 1.3fr;gap:10px;align-items:center;padding:7px 8px;border-bottom:1px solid var(--bt-line);text-align:end}
.bt-usage-composition [data-compare=true] [role=row]{grid-template-columns:1.15fr 1fr 1fr .8fr 1.2fr}
.bt-usage-composition [role=row]>:first-child{text-align:start}
.bt-usage-composition [role=row]:first-child{background:var(--bt-hover);font-weight:600}
.bt-usage-trend{margin:12px 0;border-block:1px solid var(--bt-line);padding:12px 0}
.bt-usage-trend label{display:flex;align-items:center;gap:12px;font-weight:600}
.bt-usage-trend .bt-choice-trigger{font:inherit;color:inherit;background:var(--bt-card);border:1px solid var(--bt-line);border-radius:6px;padding:6px}
.bt-usage-trend ol{list-style:none;max-height:32vh;overflow:auto;margin:8px 0 0;padding:4px}
.bt-usage-trend button{display:grid;width:100%;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) minmax(0,.8fr);align-items:center;gap:12px;padding:8px;border:0;border-inline-start:3px solid transparent;border-radius:4px;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer;white-space:normal;overflow-wrap:anywhere}
.bt-usage-trend button:hover,.bt-usage-trend button[aria-pressed=true]{background:var(--bt-hover)}
.bt-usage-trend button[aria-pressed=true]{border-inline-start-color:var(--bt-accent);font-weight:600}
.bt-usage-trend button>span:last-child{text-align:end}
.bt-usage-trend small{display:block;color:var(--bt-ink-2);font-size:inherit}
.bt-usage-track,.bt-usage-track>span{display:block;height:8px;border-radius:4px;background:var(--bt-line)}
.bt-usage-track>span{background:var(--bt-accent)}
.bt-context-usage .bt-usage-return{margin-top:16px}
`
