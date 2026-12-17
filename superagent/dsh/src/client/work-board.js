import { createContext, createElement as h, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { t } from './i18n.js'
import { createSource } from './sources.js'
import { workStatusCopy } from './work-feedback.js'

const groups = [
  ['running', 'Running'],
  ['waiting-delivery', 'Waiting for delivery'],
  ['waiting-human', 'Waiting for a person'],
  ['delivered', 'Delivered'],
  ['stopped', 'Stopped'],
]

function StopWork({ item, execute }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const identity = useRef(null)
  const version = `${item.stop?.expectedTicketVersion}:${item.stop?.expectedGeneration}`
  useEffect(() => { setConfirming(false); identity.current = null }, [version])
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), 5000)
    return () => clearTimeout(timer)
  }, [confirming])

  async function stop() {
    if (!confirming) { setConfirming(true); return }
    setConfirming(false)
    setBusy(true)
    setError('')
    identity.current ??= crypto.randomUUID()
    try {
      await execute('work-stop', { workItemId: item.id, ticketId: item.ticketId,
        ...item.stop, commandId: identity.current, reason: 'Stopped by the user from Work.' })
      identity.current = null
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  return h('div', { className: 'bt-work-stop' },
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
      'aria-label': t(confirming ? 'Confirm stop for {goal}' : 'Stop work: {goal}', { goal: item.goal }),
      onKeyDown: event => { if (event.key === 'Escape') setConfirming(false) }, onClick: stop },
    busy ? t('Stopping…') : t(confirming ? 'Confirm stop' : 'Stop work')),
    error ? h('span', { className: 'bt-main-error', role: 'alert' }, error) : null)
}

export const BoardPosition = createContext(null)

export function createBoardPosition() {
  const criteria = createSource({ filter: '', sort: 'recent' })
  return { drafts: createSource({}), requests: new Map(), criteria, scrollTop: 0,
    get filter() { return criteria.getSnapshot().filter },
    set filter(filter) { criteria.set(current => ({ ...current, filter })) },
    get sort() { return criteria.getSnapshot().sort },
    set sort(sort) { criteria.set(current => ({ ...current, sort })) } }
}

const deliveryDetails = { dropped: 'Delivery failed', unknown: 'Delivery needs reconciliation' }

export function WorkBoard({ items, error, execute, renderQuestion, renderDetails, position, onRetry }) {
  const [initial] = useState(() => position ?? createBoardPosition())
  const { requests, drafts: notes, criteria } = initial
  const drafts = useSyncExternalStore(notes.subscribe, notes.getSnapshot, notes.getSnapshot)
  const { filter, sort } = useSyncExternalStore(criteria.subscribe, criteria.getSnapshot, criteria.getSnapshot)
  const list = useRef(null)
  const select = useRef(null)
  const setDraft = (id, change) => notes.set(current => ({ ...current, [id]: { ...current[id], ...change } }))
  const changeFilter = value => {
    initial.filter = value
    initial.scrollTop = list.current.scrollTop = 0
    select.current.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    list.current.scrollTop = initial.scrollTop
    select.current.focus({ preventScroll: true })
  }, [initial])

  useLayoutEffect(() => {
    if (!initial.focusItem || !items) return
    const target = [...list.current.querySelectorAll('[data-work-item-id]')].find(node => node.dataset.workItemId === initial.focusItem)
    if (target) {
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'center' })
      initial.focusItem = null
    }
  }, [items, initial])
  async function saveNote(item) {
    const text = drafts[item.id]?.text?.trim()
    if (!text || requests.get(item.id)?.running) return
    const previous = requests.get(item.id)
    const commandId = previous?.text === text ? previous.commandId : crypto.randomUUID()
    requests.set(item.id, { text, commandId, running: true })
    setDraft(item.id, { busy: true, error: '', saved: false })
    try {
      await execute('work-follow-up', { commandId, workItemId: item.id, ticketId: item.ticketId, text })
      requests.delete(item.id)
      setDraft(item.id, { text: '', open: false, busy: false, saved: true })
    } catch (failure) {
      requests.set(item.id, { text, commandId, running: false })
      setDraft(item.id, { busy: false, error: failure.message })
    }
  }

  const sorted = (items ?? []).toSorted((first, second) => (sort === 'oldest' ? 1 : -1) * (first.createdAt - second.createdAt)
    || first.id.localeCompare(second.id))
  const matchingGroups = groups.filter(([state]) => !filter || filter === state)
    .map(([state, label]) => ({ state, label, matching: sorted.filter(item => item.state === state) }))
    .filter(group => group.matching.length)
  return h('div', { className: 'bt-work-board', 'aria-label': t('Work') },
    h('div', { className: 'bt-work-toolbar' },
      h('h1', null, t('Work')),
      h('select', { className: 'bt-select bt-work-filter', ref: select, 'aria-label': t('Filter work'),
        value: filter, onChange: event => changeFilter(event.target.value) },
      h('option', { value: '' }, t('All work')),
      groups.map(([state, label]) => h('option', { value: state, key: state }, t(label)))),
      h('select', { className: 'bt-select bt-work-sort', 'aria-label': t('Sort work'), value: sort,
        onChange: event => {
          initial.sort = event.target.value
          initial.scrollTop = list.current.scrollTop = 0
        } }, h('option', { value: 'recent' }, t('Newest first')), h('option', { value: 'oldest' }, t('Oldest first')))),
    h('div', { className: 'bt-work-results', ref: list, onScroll: event => { initial.scrollTop = event.currentTarget.scrollTop } },
      error ? h('div', { role: 'alert', className: 'bt-main-error' }, error,
        onRetry ? h('button', { type: 'button', className: 'bt-soft', onClick: onRetry }, t('Retry')) : null) : null,
      !items && !error ? h('p', { role: 'status', className: 'bt-empty' }, t('Loading…')) : null,
      items && !error && !matchingGroups.length ? h('div', { className: 'bt-work-empty', role: 'status' },
        h('p', null, t(filter ? 'No work matches this filter.' : 'No work in this conversation yet.')),
        filter ? h('button', { type: 'button', className: 'bt-soft', onClick: () => changeFilter('') }, t('Clear filter')) : null) : null,
      matchingGroups.map(({ state, label, matching }) => h('section', { className: 'bt-work-group', key: state, 'aria-label': t(label) },
        h('h2', null, t(label), h('span', null, matching.length)),
        matching.map(item => {
          const draft = drafts[item.id] ?? {}
          const deliveryDetail = item.status === 'success' ? deliveryDetails[item.detail] : undefined
          return h('article', { key: item.id, className: 'bt-work-board-item', tabIndex: -1, 'data-ticket-id': item.ticketId,
            'data-work-item-id': item.id, 'data-direction-version': item.directionVersion },
            h('h3', null, item.goal), h('p', { role: 'status' }, workStatusCopy(item.status ?? item.detail)),
            item.directionVersion ? h('p', null, t('Direction v{version}', { version: item.directionVersion })) : null,
            deliveryDetail ? h('p', null, t(deliveryDetail)) : null,
            item.summary ? h('p', null, item.summary) : null,
            renderDetails ? h(BoardPosition.Provider, { value: initial }, renderDetails(item)) : null, renderQuestion?.(item),
            item.notes?.length ? h('ul', null, item.notes.map(note => h('li', { key: note.id }, note.text))) : null,
            execute && item.ticketId && state !== 'stopped' ? h('div', { className: 'bt-work-actions' },
              item.stop ? h(StopWork, { item, execute }) : null,
              h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'aria-expanded': Boolean(draft.open),
                disabled: draft.busy, onClick: () => setDraft(item.id, { open: !draft.open, saved: false }) },
              t(draft.open ? 'Close note' : 'Add note'))) : null,
            draft.open && execute ? h('form', { onSubmit: event => { event.preventDefault(); void saveNote(item) } },
              h('label', { className: 'bt-field' }, t('Work follow-up'),
                h('textarea', { className: 'bt-input', value: draft.text ?? '', maxLength: 32768, disabled: draft.busy,
                  onChange: event => setDraft(item.id, { text: event.target.value }) })),
              h('button', { type: 'submit', className: 'bt-soft bt-soft-sm', disabled: draft.busy || !draft.text?.trim() }, t('Send follow-up'))) : null,
            draft.error ? h('p', { role: 'alert', className: 'bt-main-error' }, draft.error) : null,
            draft.saved ? h('p', { role: 'status' }, t('Follow-up saved.')) : null)
        })))))
}

export const WORK_BOARD_CSS = `
.bt-work-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.bt-work-board-item .bt-q-dock{margin:0;width:100%;max-width:none}
.bt-work-board{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;--bt-board-gutter:clamp(12px,2.4vw,32px);color:var(--bt-ink)}
.bt-work-toolbar{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:8px;padding:16px var(--bt-board-gutter);flex:none}
.bt-work-toolbar h1{font-size:var(--bt-font-page);font-weight:600;line-height:1.3;margin:0 auto 0 0}
.bt-work-toolbar .bt-select{width:auto;min-width:0;max-width:100%;font-size:var(--bt-font-body);padding-right:8px}
.bt-work-board-item:has(.bt-work-open[aria-current=true]),.bt-brief-item:has(.bt-work-open[aria-current=true]){background:var(--bt-active);box-shadow:inset 3px 0 var(--bt-accent)}
.bt-work-results{min-height:0;flex:1;overflow:auto;overscroll-behavior:contain;scroll-padding-block:12px;padding:0 var(--bt-board-gutter) max(32px,env(safe-area-inset-bottom,0px))}
.bt-work-empty{display:flex;flex-direction:column;align-items:center;gap:12px;padding-block:12vh;text-align:center;color:var(--bt-ink-2)}
.bt-work-empty p{margin:0}
.bt-work-group+.bt-work-group{margin-top:24px}
.bt-work-group h2,.bt-work-board-item h3{margin:0;font-size:var(--bt-font-body);font-weight:600}
.bt-work-group h2{display:flex;align-items:center;gap:8px;font-size:var(--bt-font-large);padding-bottom:8px;border-bottom:1px solid var(--bt-line-2)}
.bt-work-group h2 span{color:var(--bt-ink-2);font-size:var(--bt-font-body);font-variant-numeric:tabular-nums}
.bt-work-board-item{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:16px 12px;overflow-wrap:anywhere}
.bt-work-board-item+.bt-work-board-item{border-top:1px solid var(--bt-line)}
.bt-work-board-item p,.bt-work-board-item ul{margin:0;color:var(--bt-ink-2)}
.bt-work-board-item p[role=status]{font-size:var(--bt-font-small);font-weight:500;color:var(--bt-accent-text)}
.bt-work-board-item form{display:grid;gap:8px;justify-items:start}
.bt-work-board-item form label{width:100%}
.bt-work-board-item textarea{min-height:80px;resize:vertical}
.bt-work-board :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
@media(max-height:540px){.bt-work-toolbar{padding-block:8px}.bt-work-toolbar h1{font-size:var(--bt-font-large)}}
@media(max-height:360px){.bt-work-empty{padding-block:8px}.bt-work-results{padding-bottom:12px}}
`
