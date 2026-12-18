import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n.js'

const kinds = {
  turn: 'Recorded turn', work: 'Work requirements', decision: 'Acceptance decision', direction: 'Direction',
  message: 'Original message', report: 'Worker report', checkpoint: 'Work checkpoint', memory: 'Memory',
  project: 'Project index', external: 'External evidence', source: 'Original source',
}
const relations = {
  direct: 'Included directly', summary: 'Summary only', reference: 'Reference only', read: 'Read this turn',
  attempt: 'Read requested without a receipt',
}
const states = {
  restricted: 'Access restricted', unavailable: 'Record unavailable', stale: 'Out of date',
  unrecorded: 'Original version unrecorded', limited: 'Preview size limit reached',
}
const labels = [
  ['configured', 'Configured this turn'], ['loaded', 'Loaded this turn'],
  ['called', 'Tools called'], ['available', 'Available now'],
]
const button = (label, onClick, props) => h('button', { type: 'button', className: 'bt-soft', onClick, ...props }, label)
const title = node => [t(kinds[node.kind]), node.directionVersion != null && t('Direction {number}', { number: node.directionVersion }),
  node.revision != null && t('Revision {number}', { number: node.revision })].filter(Boolean).join(' · ')

function Capabilities({ values }) {
  return h('dl', { className: 'bt-chain-capabilities' }, labels.map(([key, label]) => {
    const entries = values[key]?.map(value => typeof value === 'string' ? value
      : [t(value.kind === 'mcp' ? 'MCP tool' : 'Skill'), value.name].filter(Boolean).join(' · '))
    return h('div', { key }, h('dt', null, t(label)), h('dd', null, entries ? entries.join(', ') || t('None') : t('Not recorded')))
  }))
}

function matches(result, address, role, ref) {
  return result?.role === role && result.instanceId === address.instanceId
    && result.conversationId === (address.conversationId ?? 'main') && result.observationId === address.observationId
    && result.generation === address.generation && result.reportId === address.reportId && result.checkpointId === address.checkpointId
    && (!address.turnId || result.turnId === address.turnId) && result.selectedRef === ref
    && Array.isArray(result.nodes) && result.nodes.every(node => node && Object.hasOwn(kinds, node.kind)
      && Object.hasOwn(relations, node.relation) && typeof node.id === 'string')
    && Array.isArray(result.links) && (!ref || result.nodes.some(node => node.id === ref))
    && (!result.content || ref && result.content.ref === ref && typeof result.content.text === 'string'
      && result.nodes.some(node => node.id === ref && node.state === 'available'))
}

function Chain({ call, address, role }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [turnAfter, setTurnAfter] = useState()
  const [offsets, setOffsets] = useState([])
  const request = useRef(null)
  const opener = useRef(null)
  const anchor = useRef(null)
  const preview = useRef(null)
  const nodes = useRef(new Map())
  const cancel = () => {
    request.current?.abort()
    request.current = null
  }
  const close = () => {
    cancel()
    setOpen(false)
    setLoading(false)
    setPage(null)
    setError('')
    setTurnAfter(undefined)
    setOffsets([])
    anchor.current = null
  }
  useLayoutEffect(() => {
    window.addEventListener('bt-context-evidence-invalidated', close)
    return () => {
      window.removeEventListener('bt-context-evidence-invalidated', close)
      cancel()
    }
  }, [])
  useLayoutEffect(() => {
    if (page?.content) preview.current?.focus()
  }, [page])

  async function read({ ref, cursor, pages = [] } = {}) {
    if (request.current) return
    const controller = new window.AbortController()
    request.current = controller
    setOpen(true)
    setLoading(true)
    setError('')
    setPage(value => value && { ...value, content: undefined, selectedRef: undefined })
    const after = pages.at(-1)
    try {
      const result = await call('context-evidence-chain', { ...address, ...(cursor ? { turnAfter: cursor } : {}),
        ...(ref ? { ref, maxBytes: 4096 } : {}), ...(after ? { after } : {}) }, controller.signal)
      if (controller.signal.aborted) return
      if (!matches(result, address, role, ref) || cursor && cursor === result.cursor
        || after && after === result.content?.pagination?.cursor) throw new Error()
      setTurnAfter(cursor)
      setOffsets(pages)
      setPage(result)
    } catch (cause) {
      if (controller.signal.aborted) return
      setPage(null)
      setError(['SOURCE_NOT_AUTHORIZED', 'GRANT_DENIED', 'HTTP_403'].includes(cause?.code) ? 'Access restricted'
        : ['WORK_VERSION_CHANGED', 'CONTEXT_CURSOR_STALE', 'MEMORY_CURSOR_STALE'].includes(cause?.code)
          ? 'Out of date' : 'Evidence is no longer available.')
    } finally {
      if (request.current === controller) {
        request.current = null
        setLoading(false)
      }
    }
  }
  const back = () => {
    setPage(value => ({ ...value, content: undefined, selectedRef: undefined }))
    setOffsets([])
    const target = nodes.current.get(anchor.current) ?? opener.current
    target?.focus()
  }
  const selected = page?.nodes.find(node => node.id === page.selectedRef)
  const content = page?.content
  const more = content?.pagination?.cursor
  const show = node => {
    anchor.current = node.id
    void read({ ref: node.id, cursor: turnAfter })
  }
  const related = node => page.links.flatMap(link => {
    const other = link.from === node.id ? link.to : link.to === node.id ? link.from : undefined
    const found = other && page.nodes.find(item => item.id === other)
    return found ? [found] : []
  })
  return h('section', { className: 'bt-evidence-chain', 'aria-busy': loading },
    button(t('Evidence chain'), () => open ? close() : read(), { ref: opener, 'aria-expanded': open }),
    open && loading ? h('p', { role: 'status' }, t('Loading…')) : null,
    error ? h('p', { role: 'alert' }, t(error), ' ', button(t('Retry'), () => read())) : null,
    page ? h('div', null,
      !page.exactTurn ? h('p', { role: 'status' }, t('No matching turn on this page.'), ' ',
        page.cursor ? button(t('Search earlier turns'), () => read({ cursor: page.cursor }), { disabled: loading }) : null) : null,
      h('ol', { className: 'bt-chain-list' }, page.nodes.map(node => {
        const readable = node.state === 'available' && !['turn', 'direction'].includes(node.kind)
        const bind = element => {
          if (element) nodes.current.set(node.id, element)
          else nodes.current.delete(node.id)
        }
        return h('li', { key: node.id, 'data-state': node.state },
          readable ? button(title(node), () => show(node), { ref: bind, disabled: loading, 'aria-pressed': selected?.id === node.id })
            : h('strong', { ref: bind, tabIndex: -1 }, title(node)),
          h('span', null, [t(relations[node.relation]), node.state !== 'available' && t(states[node.state] ?? 'Record unavailable'),
            node.returnedBytes != null && [node.returnedBytes, node.totalBytes].join(' / ') + ' B',
            node.complete === false && t('Partial read')].filter(Boolean).join(' · ')))
      })),
      selected ? h('section', { className: 'bt-chain-preview' },
        h('h4', { ref: preview, tabIndex: -1 }, title(selected)),
        content ? h('pre', { tabIndex: 0 }, content.text) : h('p', { role: 'status' }, t(states[selected.state] ?? 'Record unavailable')),
        h('div', { className: 'bt-chain-actions' },
          offsets.length ? button(t('Previous evidence page'), () => read({ ref: selected.id, cursor: turnAfter, pages: offsets.slice(0, -1) })) : null,
          more ? button(t('Next evidence page'), () => read({ ref: selected.id, cursor: turnAfter, pages: [...offsets, more] })) : null,
          button(t('Back to evidence chain'), back)),
        h('div', { className: 'bt-chain-actions' }, related(selected).map(node => button('↔ ' + title(node),
          () => nodes.current.get(node.id)?.focus(), { key: node.id })))) : null,
      page.capabilities ? h(Capabilities, { values: page.capabilities }) : null) : null)
}

export function ContextEvidenceChain({ call, address, scopeKey, role, readOnly }) {
  if (readOnly || typeof call !== 'function' || !address?.instanceId || role === 'worker' && (!address.observationId || !address.generation)) return null
  return h(Chain, { key: JSON.stringify([scopeKey, role, address]), call, role, address })
}

export const CONTEXT_EVIDENCE_CHAIN_CSS = `
.bt-evidence-chain{min-width:0;max-width:100%;margin:10px 0;color:var(--bt-ink);overflow-wrap:anywhere}
.bt-evidence-chain :is(button,strong,h4){scroll-margin-block:72px 16px}
.bt-evidence-chain button{white-space:normal;max-width:100%;text-align:start;overflow-wrap:anywhere}
.bt-evidence-chain :focus-visible{outline:2px solid var(--bt-accent-text,var(--bt-ink));outline-offset:2px}
.bt-chain-list{margin:8px 0;padding:0;list-style:none}
.bt-chain-list li,.bt-chain-capabilities>div{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);align-items:baseline;gap:8px;padding:6px 0;border-block-end:1px solid var(--bt-line)}
.bt-chain-list button{justify-self:start}.bt-chain-list span,.bt-chain-capabilities dt{color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-chain-capabilities dd{min-width:0;margin:0}.bt-chain-preview{border-inline-start:2px solid var(--bt-line);padding-inline-start:10px}
.bt-chain-preview pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:36vh;overflow:auto;user-select:text}
.bt-chain-actions{display:flex;flex-wrap:wrap;gap:6px;margin-block:6px}
`
