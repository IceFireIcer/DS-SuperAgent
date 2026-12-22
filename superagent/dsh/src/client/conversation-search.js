import { createElement as h, Fragment, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { groupName } from './conversation-organization.js'
import { ChevronLeftIcon, CloseIcon, SearchIcon } from './icons.js'
import { t } from './i18n.js'
import { reducedMotion } from './motion.js'
import { roleName } from './roles.js'
import { MenuSelect } from './menu-select.js'
export { createConversationSearch } from './conversation-search-state.js'

const dateLabel = time => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const roleLabel = role => role === 'user' ? t('You') : roleName('main')
const collectionLabel = name => name === 'trash' ? t('Trash') : name === 'archived' ? t('Archived') : ''
const backLabel = () => t('Back to search results')

function highlight(text, term) {
  const query = term.trim().replace(/\s+/gu, ' ')
  const start = text.toLowerCase().indexOf(query.toLowerCase())
  if (start < 0) return text
  const end = start + query.length
  return h(Fragment, null, text.slice(0, start), h('mark', null, text.slice(start, end)), text.slice(end))
}

function SearchForm({ search, state, groups, input, composing }) {
  const { filters, busy } = state
  const field = (name, label, options) => h('label', null, label,
    h(MenuSelect, { name, label, className: 'bt-select', value: filters[name],
      onChange: value => search.edit({ [name]: value }),
      options: options.map(([value, text]) => ({ value, label: text })) }))
  const date = (name, label) => h('label', null, label, h('input', { type: 'date', name, value: filters[name],
    onChange: event => search.edit({ [name]: event.target.value }) }))
  return h('form', { role: 'search', onSubmit: event => {
    event.preventDefault()
    if (!busy && !composing.current) void search.load()
  } },
  h('div', { className: 'bt-search-query' }, h(SearchIcon), h('input', {
    type: 'search', ref: input, name: 'query', autoComplete: 'off', maxLength: 256,
    value: filters.query, placeholder: t('Search titles, messages and work'), 'aria-label': t('Search conversations'),
    onChange: event => search.edit({ query: event.target.value }),
    onCompositionStart: () => { composing.current = true }, onCompositionEnd: () => { composing.current = false },
    onKeyDown: event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return
      event.preventDefault()
      if (!busy) void search.load()
    },
  }), h('button', { type: 'submit', disabled: busy || !filters.query.trim() }, t('Search'))),
  h('div', { className: 'bt-search-filters' },
    field('field', t('Search in'), [['all', t('All fields')], ['title', t('Titles')], ['message', t('Messages')], ['work', t('Work')]]),
    field('collection', t('Conversations'), [['active', t('Active')], ['include-archived', t('Include archived')], ['trash', t('Trash')]]),
    field('groupId', t('Group'), [['', t('All groups')], ...groups.map(group => [group.id, groupName(group)])]),
    date('from', t('From')), date('to', t('Through'))))
}

function ResultList({ search, state, groups, results }) {
  const { items, filters, busy, pages, cursor, selected } = state
  const visit = (hit, work) => search.visit(hit, results.current.scrollTop, work)
  const names = new Map(groups.map(group => [group.id, groupName(group)]))
  return h(Fragment, null,
    state.notice ? h('div', { className: 'bt-search-notice', role: 'status' }, state.notice) : null,
    state.error ? h('div', { className: 'bt-search-notice', role: 'alert' }, state.error,
      !state.unsupported && !state.invalid ? h('button', { type: 'button', onClick: () => search.load() }, t('Retry')) : null) : null,
    busy || pages ? h('div', { className: 'bt-search-count', role: 'status' }, busy ? t('Loading…')
      : items.length ? t('Results shown: {count}', { count: items.length }) : t('No results')) : null,
    h('div', { ref: results, className: 'bt-search-results', role: 'list', 'aria-label': t('Results'), 'aria-busy': busy },
      items.map(item => {
        const work = item.kind === 'work'
        const kind = work ? t('Work') : item.kind === 'title' ? t('Title') : roleLabel(item.role)
        const metadata = [collectionLabel(item.collection), names.get(item.groupId), kind, dateLabel(item.createdAt)]
        return h('div', { key: item.key, role: 'listitem', className: 'bt-search-result' },
          h('button', { type: 'button', className: 'bt-search-hit', 'data-search-hit': item.key,
            'aria-current': item.key === selected || undefined, 'aria-disabled': busy, onClick: () => visit(item, work) },
          h('span', { className: 'bt-search-meta' }, metadata.filter(Boolean).join(' · ')),
          h('strong', null, item.kind === 'title' ? highlight(item.title, filters.query) : item.title),
          item.kind !== 'title' ? h('span', null, highlight(item.summary, filters.query)) : null),
          work ? h('button', { type: 'button', disabled: busy, onClick: () => visit(item, false) }, t('Original message')) : null)
      }),
      cursor ? h('button', { type: 'button', className: 'bt-search-more', disabled: busy,
        onClick: () => search.load({ more: true }) }, t('Load more')) : null))
}

function Original({ state, back }) {
  const { hit, messages, work, filters } = state
  const target = useRef(null)
  useLayoutEffect(() => {
    target.current?.focus({ preventScroll: true })
    target.current?.scrollIntoView?.({ block: 'center' })
  }, [])
  return h(Fragment, null,
    h('button', { type: 'button', className: 'bt-search-back', onClick: back }, h(ChevronLeftIcon), backLabel()),
    h('div', { className: 'bt-search-original' },
      h('h3', null, [collectionLabel(hit.collection), hit.title].filter(Boolean).join(' · ')),
      work ? h('article', { ref: target, tabIndex: -1 }, h('strong', null, t('Work')), h('p', null, highlight(work.goal, filters.query)),
        work.acceptanceCriteria ? h('p', null, t('Acceptance criteria'), ' · ', work.acceptanceCriteria) : null,
        work.nextStep ? h('p', null, t('Next step'), ' · ', work.nextStep) : null) : null,
      messages.map(message => {
        const current = message.id === hit.messageId && message.sequence === hit.sequence
        return h('article', { key: message.sequence, tabIndex: -1, ref: current && !work ? target : undefined, 'aria-current': current || undefined },
          h('span', { className: 'bt-search-meta' }, roleLabel(message.role), ' · ', dateLabel(message.createdAt)),
          h('p', null, message.text ? highlight(message.text, filters.query) : t('Message text unavailable in this history.')))
      })))
}

function SearchDialog({ search, state, access, groups }) {
  const dialog = useRef(null)
  const input = useRef(null)
  const results = useRef(null)
  const composing = useRef(false)
  const [leaving, setLeaving] = useState(false)
  const timer = useRef(null)
  useLayoutEffect(() => {
    const node = dialog.current
    if (node.showModal) node.showModal()
    else node.open = true
    return () => {
      clearTimeout(timer.current)
      if (node.open) node.close?.()
    }
  }, [])
  useLayoutEffect(() => {
    const { mode, focusKey, selected, scrollTop } = state
    if (mode !== 'results') return
    const list = results.current
    if (!focusKey || !list) return input.current?.focus()
    const row = [...list.querySelectorAll('[data-search-hit]')].find(node => node.dataset.searchHit === focusKey)
    if (selected) list.scrollTop = scrollTop
    row?.focus({ preventScroll: true })
    if (!selected) row?.scrollIntoView?.({ block: 'nearest' })
  }, [state.mode, state.focusKey])
  const close = () => {
    if (leaving) return
    search.cancel()
    if (reducedMotion() || document.body.dataset.btMotion === 'quiet') return search.close()
    setLeaving(true)
    timer.current = setTimeout(search.close, 120)
  }
  const escape = () => {
    if (composing.current) return
    if (state.mode === 'original') void search.back()
    else close()
  }
  const keyDown = event => {
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      return escape()
    }
    if (!results.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const rows = [...results.current.querySelectorAll('[data-search-hit]')]
    const index = rows.indexOf(event.target)
    if (!rows.length || index < 0 && event.target !== input.current) return
    if (index >= 0 && event.key === 'Enter') {
      event.preventDefault()
      return event.target.click()
    }
    let next
    if (event.key === 'ArrowDown') next = rows[Math.min(rows.length - 1, index + 1)]
    if (event.key === 'ArrowUp') next = index < 0 ? rows.at(-1) : rows[index - 1] ?? input.current
    if (index >= 0 && event.key === 'Home') next = rows[0]
    if (index >= 0 && event.key === 'End') next = rows.at(-1)
    if (next) {
      event.preventDefault()
      next.focus()
    }
  }
  return h('dialog', { ref: dialog, className: 'bt-conversation-search', role: 'dialog', 'aria-modal': true,
    'aria-label': t('Search conversations'), 'data-leaving': leaving || undefined, onKeyDown: keyDown,
    onCancel: event => { event.preventDefault(); escape() } },
  h('header', null, h('h2', null, t('Search conversations')),
    h('button', { type: 'button', onClick: close, 'aria-label': t('Close search') }, h(CloseIcon))),
  !access ? h('p', { role: 'status' }, t('Conversation search is unavailable on this Host.'))
    : state.mode === 'original' ? h(Original, { state, back: search.back })
      : h(Fragment, null, h(SearchForm, { search, state, groups, input, composing }), h(ResultList, { search, state, groups, results })))
}

export function ConversationSearch({ search, ...context }) {
  const state = useSyncExternalStore(search.subscribe, search.getSnapshot)
  useLayoutEffect(() => { search.connect(context) })
  useLayoutEffect(() => {
    const unsubscribe = context.view?.subscribe(search.watch)
    return () => { unsubscribe?.(); search.reset() }
  }, [search, context.view])
  if (!state) return null
  if (state.mode === 'away') return h('div', { className: 'bt-search-return' },
    h('button', { type: 'button', onClick: search.back }, h(ChevronLeftIcon), backLabel()),
    h('button', { type: 'button', 'aria-label': t('Dismiss'), onClick: search.reset }, h(CloseIcon)))
  return createPortal(h(SearchDialog, { search, state, access: context.access, groups: context.organization?.groups ?? [] }),
    state.container?.isConnected ? state.container : document.body)
}
