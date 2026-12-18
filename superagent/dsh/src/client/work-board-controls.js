import { createElement as h, useEffect, useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon } from './icons.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'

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

export function sourceName(value) {
  if (value === 'main') return roleName(value)
  if (value === 'unconfirmed') return t('Not recorded')
  return value
}

function filterSelect(label, name, criteria, position, entries, empty, className, ref, disabled) {
  const values = criteria[name] && !entries.some(([id]) => id === criteria[name])
    ? [...entries, [criteria[name], t('Unavailable')]] : entries
  return h('select', { className: `bt-select ${className ?? ''}`, 'aria-label': t(label), value: criteria[name], ref, disabled,
    onChange(event) {
      const value = event.currentTarget.value
      if (name === 'scope') position.change({ scope: value, projectId: '', originConversationId: '', source: '', deviceId: '' })
      else position.change({ [name]: value })
    } }, empty ? h('option', { value: '' }, t(empty)) : null,
  values.map(([id, text]) => h('option', { value: id, key: id }, text)))
}

function Search({ position, query, disabled }) {
  const [text, setText] = useState(query)
  useEffect(() => setText(query), [query])
  return h('input', { className: 'bt-input bt-work-search', type: 'search', 'aria-label': t('Search work'),
    placeholder: t('Search work'), maxLength: 256, value: text, disabled,
    onCompositionEnd: event => position.change({ query: event.currentTarget.value }),
    onChange(event) {
      const value = event.currentTarget.value
      setText(value)
      if (!event.nativeEvent.isComposing) position.change({ query: value })
    } })
}

export function hasFilters({ query, filter, source, deviceId, originConversationId, projectId }) {
  return Boolean(query || filter || source || deviceId || originConversationId || projectId)
}

export function BoardControls({ position, criteria, mode, page, select, switchMode, clear, empty, readOnlyHistory = false }) {
  const { filters = {}, legacy } = page
  const [more, setMore] = useState(Boolean(criteria.source || criteria.deviceId || criteria.originConversationId || criteria.projectId))
  const field = (label, name, values, empty, className, ref) => filterSelect(label, name, criteria, position, values, empty, className, ref, readOnlyHistory)
  const translated = rows => rows.map(([id, label]) => [id, t(label)])
  const states = legacy ? legacyStates : [...boardGroups, ...detailStates]
  const active = [criteria.source, criteria.deviceId, criteria.originConversationId, criteria.projectId].filter(Boolean).length
  return h('div', { className: 'bt-work-toolbar' },
    h('div', { className: 'bt-board-heading' }, h('h1', null, t('Work')),
      !legacy && !readOnlyHistory ? field('Work scope', 'scope', translated(scopes), null, 'bt-board-scope') : null,
      h('div', { className: 'bt-board-modes', role: 'group', 'aria-label': t('Work view') },
        views.map(([id, label]) => h('button', { type: 'button', key: id,
          'aria-pressed': id === mode, onClick: () => switchMode(id) }, t(label))))),
    !readOnlyHistory ? h('div', { className: 'bt-board-filters' },
      h(Search, { position, query: criteria.query, disabled: readOnlyHistory }),
      field('Filter work', 'filter', translated(states), 'All work', 'bt-work-filter', select),
      field('Sort work', 'sort', translated([['recent', 'Newest first'], ['oldest', 'Oldest first']]), null, 'bt-work-sort'),
      !legacy ? h('button', { type: 'button', className: 'bt-soft', 'aria-expanded': more, onClick: () => setMore(!more) },
        t('Filters'), active ? ` (${active})` : '') : null,
      !empty && hasFilters(criteria) ? h('button', { type: 'button', className: 'bt-soft', onClick: clear }, t('Clear filter')) : null) : null,
    legacy && !readOnlyHistory ? h('p', { className: 'bt-board-message' }, t('This Host only supports work in the current conversation.')) : null,
    !legacy && more && !readOnlyHistory ? h('div', { className: 'bt-board-more' },
      field('Project', 'projectId', filters.projects ?? [], 'All projects'),
      field('Conversation', 'originConversationId', filters.conversations ?? [], 'All conversations'),
      field('Source', 'source', (filters.sources ?? []).map(id => [id, sourceName(id)]), 'All sources'),
      field('Device', 'deviceId', (filters.devices ?? []).map(([id]) => [id, id]), 'All devices')) : null)
}

export function BoardFooter({ page, position, count }) {
  const { previous, cursor, newer, total, start = 0, loading } = page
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
    h('p', null, t(filtered ? 'No work matches this filter.' : labels[scope])),
    filtered ? h('button', { type: 'button', className: 'bt-soft', onClick: clear }, t('Clear filter')) : null,
    !filtered && !page.legacy && scope !== 'all' ? h('button', { type: 'button', className: 'bt-soft',
      onClick: () => position.change({ scope: 'all' }) }, t('View all projects')) : null,
    !filtered && onOpenMain ? h('button', { type: 'button', className: 'bt-soft', onClick: onOpenMain }, t('Go to Main')) : null)
}
