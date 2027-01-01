import { createElement as h, useEffect, useState } from 'react'
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, FolderIcon, SearchIcon, SlidersIcon } from './icons.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'
import { MenuSelect } from './menu-select.js'

export const boardGroups = [
  ['unassigned', 'Awaiting assignment'], ['running', 'In progress'], ['waiting', 'Waiting'],
  ['review', 'Ready for review'], ['ended', 'Ended'],
]

const legacyStates = [['running', 'Running'], ['waiting-delivery', 'Waiting for delivery'], ['waiting-human', 'Waiting for a person'],
  ['delivered', 'Delivered'], ['stopped', 'Stopped']]
const detailStates = [['stopping', 'Stopping…'], ['stopped', 'Stopped work'], ['paused', 'Paused'], ['blocked', 'Blocked work'],
  ['unknown', 'Work result unknown'], ['unconfirmed', 'Status unconfirmed'], ['rejected', 'Work declined'], ['failed', 'Work failed']]
const scopes = [['conversation', 'Current conversation'], ['project', 'Current project'], ['all', 'All authorized projects']]
const views = [['list', 'List'], ['board', 'Board'], ['graph', 'Graph'], ['timeline', 'Parallel timeline']]
const viewPaths = {
  list: 'M3 5h1m3 0h10M3 10h1m3 0h10M3 15h1m3 0h10',
  board: 'M3 4h5v12H3zM12 4h5v8h-5z',
  graph: 'M3 8h4v4H3zM13 3h4v4h-4zM13 13h4v4h-4zM7 10h3m3-5h-3v10h3',
  timeline: 'M3 3v14M6 5h6M9 10h8M6 15h4',
}

function ViewIcon({ view }) {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: viewPaths[view] }))
}

function focusView(event) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const buttons = [...event.currentTarget.querySelectorAll('button')]
  const index = buttons.indexOf(event.target)
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: -1 }[event.key]
  if (index < 0 || !Number.isInteger(next)) return
  event.preventDefault()
  buttons[(next + buttons.length) % buttons.length].focus()
}

export function sourceName(value) {
  if (value === 'main') return roleName(value)
  if (value === 'unconfirmed') return t('Not recorded')
  return value
}

function filterSelect(label, name, criteria, position, entries, empty, className, ref, disabled) {
  const values = criteria[name] && !entries.some(([id]) => id === criteria[name])
    ? [...entries, [criteria[name], t('Unavailable')]] : entries
  const options = [
    ...(empty ? [{ value: '', label: t(empty) }] : []),
    ...values.map(([id, text]) => ({ value: id, label: text?.trim() || id || t('Unavailable'),
      disabled: id === criteria[name] && !entries.some(([entry]) => entry === id) })),
  ]
  const select = h(MenuSelect, { className: ['bt-select', className].filter(Boolean).join(' '), 'aria-label': t(label),
    label: t(label), value: criteria[name] ?? '', ref, disabled, options,
    onChange(value) {
      if (name === 'scope') position.change({ scope: value, workspaceId: '', projectId: '', originConversationId: '', source: '', deviceId: '' })
      else position.change({ [name]: value })
    } })
  return h('div', { className: 'bt-board-select', 'data-field': name }, select)
}

function Search({ position, query, disabled }) {
  const [text, setText] = useState(query)
  useEffect(() => setText(query), [query])
  const input = h('input', { className: 'bt-input bt-work-search', type: 'search', 'aria-label': t('Search work'),
    placeholder: t('Search work'), maxLength: 256, value: text, disabled,
    onCompositionEnd: event => position.change({ query: event.currentTarget.value }),
    onChange(event) {
      const value = event.currentTarget.value
      setText(value)
      if (!event.nativeEvent.isComposing) position.change({ query: value })
    } })
  return h('div', { className: 'bt-board-search' }, h(SearchIcon), input)
}

export function hasFilters({ query, filter, source, deviceId, originConversationId, workspaceId, projectId }) {
  return Boolean(query || filter || source || deviceId || originConversationId || workspaceId || projectId)
}

function workspaceOptions(entries = []) {
  const counts = new Map()
  for (const [, name] of entries) counts.set(name, (counts.get(name) ?? 0) + 1)
  return entries.map(([id, name]) => [id, counts.get(name) > 1 ? `${name} (${id})` : name])
}

export function BoardControls({ position, criteria, mode, page, select, switchMode, clear, empty, readOnlyHistory = false }) {
  const { filters = {}, legacy } = page
  const active = [criteria.source, criteria.deviceId, criteria.originConversationId, criteria.workspaceId, criteria.projectId].filter(Boolean).length
  const [more, setMore] = useState(Boolean(active))
  const field = (label, name, values, empty, className, ref) => filterSelect(label, name, criteria, position, values, empty, className, ref, readOnlyHistory)
  const translated = rows => rows.map(([id, label]) => [id, t(label)])
  const states = legacy ? legacyStates : [...boardGroups, ...detailStates]
  const showFilters = !legacy && !readOnlyHistory && Boolean(active || filters.workspaces?.length || filters.projects?.length || filters.conversations?.length
    || filters.sources?.length || filters.devices?.length)
  return h('div', { className: 'bt-work-toolbar' },
    h('div', { className: 'bt-board-heading' }, h('h1', null, t('Work')),
      !legacy && !readOnlyHistory ? field('Work scope', 'scope', translated(scopes), null, 'bt-board-scope') : null,
      h('div', { className: 'bt-board-modes', role: 'group', 'aria-label': t('Work view'), onKeyDown: focusView },
        views.map(([id, label]) => h('button', { type: 'button', key: id, ref: readOnlyHistory && id === mode ? select : null,
          'aria-pressed': id === mode, onClick: () => switchMode(id) }, h(ViewIcon, { view: id }), t(label))))),
    !readOnlyHistory ? h('div', { className: 'bt-board-filters' },
      h(Search, { position, query: criteria.query, disabled: readOnlyHistory }),
      field('Filter work', 'filter', translated(states), 'All work', 'bt-work-filter', select),
      field('Sort work', 'sort', translated([['recent', 'Newest first'], ['oldest', 'Oldest first']]), null, 'bt-work-sort'),
      showFilters ? h('button', { type: 'button', className: 'bt-soft', 'aria-expanded': more, onClick: () => setMore(!more) },
        h(SlidersIcon), t('Filters'), active ? ` (${active})` : '', h(ChevronDownIcon)) : null,
      !empty && hasFilters(criteria) ? h('button', { type: 'button', className: 'bt-soft bt-board-clear', onClick: clear }, t('Clear filter')) : null) : null,
    legacy && !readOnlyHistory ? h('p', { className: 'bt-board-message' }, t('This Host only supports work in the current conversation.')) : null,
    showFilters && more ? h('div', { className: 'bt-board-more' },
      filters.workspaces?.length || criteria.workspaceId
        ? field('Workspace filter', 'workspaceId', workspaceOptions(filters.workspaces), 'All workspaces') : null,
      filters.projects?.length || criteria.projectId ? field('Project', 'projectId', filters.projects ?? [], 'All projects') : null,
      filters.conversations?.length || criteria.originConversationId
        ? field('Conversation', 'originConversationId', filters.conversations ?? [], 'All conversations') : null,
      filters.sources?.length || criteria.source
        ? field('Source', 'source', (filters.sources ?? []).map(id => [id, sourceName(id)]), 'All sources') : null,
      filters.devices?.length || criteria.deviceId
        ? field('Device', 'deviceId', (filters.devices ?? []).map(([id]) => [id, id]), 'All devices') : null) : null)
}

export function BoardFooter({ page, position, count }) {
  const { previous, cursor, newer, total, start = 0, loading } = page
  if (!count && !total && !previous && !cursor && !newer) return null
  const label = previous || cursor ? t('{start}–{end} of {count} work items', { start: start + 1, end: start + count, count: total })
    : t('{count} work items', { count: total ?? count })
  return h('div', { className: 'bt-board-footer' },
    h('span', { 'aria-live': 'polite' }, label),
    newer ? h('button', { type: 'button', className: 'bt-soft', onClick: () => position.change({}) },
      newer === 1 ? t('Show 1 new work item') : t('Show {count} new work items', { count: newer })) : null,
    previous || cursor ? h('div', { className: 'bt-board-pager' },
      h('button', { type: 'button', className: 'bt-soft', disabled: !previous || loading,
        onClick: () => position.change({ after: previous }) }, h(ChevronLeftIcon), t('Previous page')),
      h('button', { type: 'button', className: 'bt-soft', disabled: !cursor || loading,
        onClick: () => position.change({ after: cursor }) }, t('Next page'), h(ChevronRightIcon))) : null)
}

export function EmptyBoard({ criteria, page, position, clear, onOpenMain }) {
  const filtered = hasFilters(criteria)
  const { scope } = criteria
  const labels = { conversation: 'No work in this conversation yet.', project: page.hasProject === false
    ? 'This conversation has no current project.' : 'No work in this project yet.', all: 'No work yet.' }
  return h('div', { className: 'bt-work-empty', role: 'status' },
    h('span', { className: 'bt-board-empty-icon' }, filtered ? h(SearchIcon) : h(FolderIcon)),
    h('p', null, t(filtered ? 'No work matches this filter.' : labels[scope])),
    h('div', { className: 'bt-board-empty-actions' },
      filtered ? h('button', { type: 'button', className: 'bt-soft', onClick: clear }, t('Clear filter')) : null,
      !filtered && !page.legacy && scope !== 'all' ? h('button', { type: 'button', className: 'bt-soft',
        onClick: () => position.change({ scope: 'all' }) }, t('View all projects')) : null,
      !filtered && onOpenMain ? h('button', { type: 'button', className: 'bt-soft', onClick: onOpenMain }, t('Go to Main')) : null))
}
