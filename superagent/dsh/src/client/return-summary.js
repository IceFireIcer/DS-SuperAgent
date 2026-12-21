import { createElement as h, Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import { CheckIcon, ClockIcon } from './icons.js'
import { dateLocale, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'

const periods = { since: 'Since last visit', today: 'Today', '24h': 'Last 24 hours', all: 'All changes' }
const labels = {
  question: 'Question raised', answered: 'Question answered', superseded: 'Question superseded', result: 'Result reported',
  blocked: 'Work blocked', accepted: 'Work accepted', routing: 'Routing started', pending: 'Work queued',
  running: 'Work started', waiting: 'Work waiting', success: 'Work completed', stopping: 'Stop requested',
  stopped: 'Work stopped', ended: 'Work ended',
}

export function activityAccessError(error) {
  if (['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED', 'HTTP_401',
    'HTTP_403', 'ACCESS_DENIED', 'ACTOR_NOT_ALLOWED', 'RETURN_SCOPE_CHANGED'].includes(error?.code)) return error
  // Electron can retain the host message alone on IPC failures.
  if (error?.message?.endsWith('Refresh changes for the current access scope.')) return { code: 'RETURN_SCOPE_CHANGED' }
  if (['This client credential was revoked.', 'The client credential is not valid.', 'This client cannot manage these conversations.',
    'This client is not authorized for the requested Instance and capability.', 'The activity scope is no longer available.']
    .some(message => error?.message?.endsWith(message))) return { code: 'ACCESS_DENIED' }
}

function matches(address, response) {
  return response?.instanceId === address.instanceId && response.conversationId === address.conversationId
    && response.scope === address.scope && (address.scope !== 'project' || response.projectId === address.projectId)
}

function validPage(response, address, request, previous) {
  if (!matches(address, response) || response.filter !== request.filter || !response.snapshot
    || typeof response.snapshot !== 'string' || !Number.isSafeInteger(response.position) || response.position < 0
    || !Number.isSafeInteger(response.startRevision) || response.startRevision < 0
    || response.cursor !== undefined && (!response.cursor || typeof response.cursor !== 'string')
    || response.gap && !response.cursor || request.after && response.cursor === request.after && !response.gap
    || !Number.isSafeInteger(response.syncedAt) || response.syncedAt < 0 || response.syncedAt > 8.64e15
    || request.snapshot && (response.snapshot !== request.snapshot || response.position !== previous.position
      || response.syncedAt !== previous.syncedAt || response.startRevision !== previous.startRevision)) return false
  return Array.isArray(response.items) && response.items.every(item => typeof item?.id === 'string' && item.id
    && typeof item.receipt === 'string' && item.receipt && typeof item.read === 'boolean'
    && Object.hasOwn(labels, item.kind) && Number.isSafeInteger(item.at) && item.at >= 0 && item.at <= 8.64e15
    && item.work?.instanceId === address.instanceId && item.work.mainId && item.work.workItemId && item.work.workBriefId
    && item.work.conversationId && (address.scope !== 'conversation' || item.work.conversationId === address.conversationId))
}

const formatTime = at => new Date(at).toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'short' })

function Change({ item, onOpen, onRead, selected, busy, saving, failed }) {
  const label = t(labels[item.kind])
  const title = item.title || t('Work item')
  const action = item.read ? t('Read') : saving ? t('Saving…') : failed ? t('Retry marking as read') : t('Mark as read')
  return h('article', { className: 'bt-return-row', 'data-change-id': item.id, 'data-read': item.read },
    h('div', { className: 'bt-return-fact' }, h('strong', null, label),
      h('time', { dateTime: new Date(item.at).toISOString() }, formatTime(item.at))),
    h('div', { className: 'bt-return-body' },
      h('h3', null, h('button', { type: 'button', 'data-collab-action': `activity:${item.id}`,
        'data-open-work': item.work.workItemId, 'aria-label': `${t('Open work')} · ${title} · ${label}`,
        'aria-current': selected || undefined, onClick: event => onOpen(item, event.currentTarget) }, title)),
      item.conversationTitle && item.conversationTitle !== title && h('span', null, item.conversationTitle),
      item.detail && item.detail !== title && item.detail !== item.conversationTitle && h('p', null, item.detail)),
    h('button', { type: 'button', className: 'bt-soft', 'aria-disabled': item.read || busy,
      'aria-label': `${action} · ${title} · ${label}`, onClick: () => { if (!item.read && !busy) void onRead(item) } }, item.read && h(CheckIcon), action),
    failed && h('span', { role: 'alert', className: 'bt-return-error' }, t('Could not save your reading position.')))
}

export function ReturnSummary({ summary, call, onOpen, onRevoked, list, loading, refresh, updates, children }) {
  const { instanceId, conversationId, scope } = summary
  const address = { instanceId, conversationId, scope }
  const id = useId()
  const [changes, showChanges] = useState(false)
  const [filter, setFilter] = useState('since')
  const [page, setPage] = useState(null)
  const [pending, setPending] = useState(true)
  const [failure, setFailure] = useState(null)
  const [selected, select] = useState(null)
  const [saving, setSaving] = useState(null)
  const failedReads = useRef(new Map())
  const confirmed = useRef(new Set())
  const flight = useRef(null)
  const serial = useRef(0)
  const mounted = useRef(false)
  const activity = useRef(null)
  const anchor = useRef(null)
  const period = useRef(null)

  async function load(next, snapshot, after) {
    const request = ++serial.current
    const payload = { ...address, filter: next, ...(snapshot ? { snapshot } : { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      ...(after ? { after } : {}) }
    setFilter(next)
    setPending(true)
    setFailure(null)
    if (next !== filter) activity.current.scrollTop = 0
    try {
      const response = await call('return-summary', payload)
      if (serial.current !== request) return
      if (!validPage(response, summary, payload, page)) throw new Error('Invalid change list')
      if (!snapshot) {
        confirmed.current.clear()
        failedReads.current.clear()
        flight.current = null
        setSaving(null)
      }
      const rows = new Map(after ? page.items.map(item => [item.id, item]) : [])
      const added = after && response.items.find(item => !rows.has(item.id))
      for (const item of response.items) {
        if (item.read) failedReads.current.delete(item.receipt)
        rows.set(item.id, { ...item, read: item.read || confirmed.current.has(item.receipt) || Boolean(rows.get(item.id)?.read) })
      }
      if (after && (activity.current.ownerDocument.activeElement?.hasAttribute('data-return-more')
        || failure?.after && activity.current.ownerDocument.activeElement === activity.current.ownerDocument.body)) {
        anchor.current = { id: added?.id }
      }
      setPage({ ...response, items: [...rows.values()] })
    } catch (error) {
      if (!mounted.current) return
      const denied = activityAccessError(error)
      if (denied && denied.code !== 'RETURN_SCOPE_CHANGED') return onRevoked(denied)
      if (serial.current !== request) return
      if (denied) return onRevoked(denied)
      setFailure({ next, snapshot, after, unsupported: ['NOT_FOUND', 'NOT_SUPPORTED', 'UNSUPPORTED', 'HTTP_404'].includes(error?.code) })
    } finally {
      if (serial.current === request) setPending(false)
    }
  }

  async function mark(item) {
    if (flight.current || item.read || pending) return
    const payload = failedReads.current.get(item.receipt) ?? { ...address, commandId: crypto.randomUUID(),
      snapshot: page.snapshot, receipts: [item.receipt] }
    flight.current = payload
    setSaving(item.receipt)
    try {
      const response = await call('activity-cursor', payload)
      if (flight.current !== payload) return
      if (!matches(summary, response) || response.commandId !== payload.commandId || response.snapshot !== payload.snapshot
        || !Number.isSafeInteger(response.revision) || response.revision <= page.startRevision
        || !Array.isArray(response.receipts) || response.receipts.length !== 1 || response.receipts[0] !== item.receipt) {
        throw new Error('Invalid reading position')
      }
      confirmed.current.add(item.receipt)
      failedReads.current.delete(item.receipt)
      setPage(current => ({ ...current, items: current.items.map(row => row.receipt === item.receipt ? { ...row, read: true } : row) }))
    } catch (error) {
      const denied = activityAccessError(error)
      if (!mounted.current || flight.current !== payload && (!denied || denied.code === 'RETURN_SCOPE_CHANGED')) return
      if (denied) return onRevoked(denied)
      failedReads.current.set(item.receipt, payload)
    } finally {
      if (flight.current === payload) {
        flight.current = null
        setSaving(null)
      }
    }
  }

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      serial.current++
      flight.current = null
    }
  }, [])
  useLayoutEffect(() => { void load(filter) }, [refresh])
  useLayoutEffect(() => {
    if (!anchor.current) return
    const target = [...activity.current.querySelectorAll('[data-change-id]')].find(row => row.dataset.changeId === anchor.current.id)
    anchor.current = null
    const next = target?.querySelector('[data-open-work]') ?? activity.current.querySelector('[data-return-more]') ?? period.current
    if (activity.current.hidden) return
    next.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [page])

  const visible = filter === page?.filter ? page : null
  const unread = page?.items.some(item => !item.read)
  const status = pending ? t('Syncing changes…') : failure ? t('Changes unavailable')
    : visible?.gap ? t('Some changes are missing. Retry to continue.')
      : updates || page?.hasNewer || page && summary.position > page.position ? t('New changes available')
        : visible?.cursor ? t('More history to check') : null
  return h(Fragment, null,
    h('div', { className: 'bt-return-head' },
      h('button', { type: 'button', className: 'bt-soft', 'aria-pressed': !changes, 'aria-controls': `${id}-pending`,
        onClick: () => showChanges(false) }, t('Open items')),
      h('button', { type: 'button', className: 'bt-soft', 'aria-pressed': changes, 'aria-controls': `${id}-changes`,
        onClick: () => showChanges(true) }, h(ClockIcon), t('Changes'), unread && h('span', { className: 'bt-return-unread' }, t('Unread'))),
      h(MenuSelect, { ref: period, className: 'bt-select', label: t('Change period'), hidden: !changes,
        disabled: !page, value: filter, onChange: value => void load(value, page.snapshot),
        options: Object.entries(periods).map(([key, label]) => ({ value: key, label: t(label) })) }),
      h('div', { role: 'status' }, page && h('time', { dateTime: new Date(page.syncedAt).toISOString() },
        t('Last synced {time}', { time: formatTime(page.syncedAt) })), status && h('span', null, status))),
    h('div', { id: `${id}-pending`, className: 'bt-collab-list', ref: list, hidden: changes, 'aria-busy': loading }, children),
    h('div', { id: `${id}-changes`, className: 'bt-collab-list', ref: activity, hidden: !changes, 'aria-busy': pending,
      'data-change-position': visible?.position, 'data-change-filter': visible?.filter },
      h('section', { className: 'bt-return-changes', 'aria-label': t('Changes') },
        visible?.items.map(item => h(Change, { key: item.id, item, selected: selected === item.id,
          onOpen: (row, trigger) => { select(row.id); onOpen({ ...row.work, kind: 'work' }, trigger) },
          onRead: mark, busy: pending || Boolean(saving), saving: saving === item.receipt,
          failed: failedReads.current.has(item.receipt) && saving !== item.receipt })),
        !pending && !failure && visible && !visible.items.length && !visible.cursor
          ? h('p', { className: 'bt-empty' }, t('No changes in this period.')) : null,
        failure ? h('div', { role: 'alert', className: 'bt-return-error' }, failure.unsupported
          ? t('This host does not provide change history.') : t('Could not sync changes. Retry from the last sync.'),
        h('button', { className: 'bt-soft', type: 'button', 'data-return-more': true,
          onClick: () => void load(failure.next, failure.snapshot, failure.after) }, t('Retry')))
          : visible?.cursor ? h('button', { type: 'button', className: 'bt-soft', 'data-return-more': true, 'aria-disabled': pending,
            onClick: () => { if (!pending) void load(filter, visible.snapshot, visible.cursor) } },
          visible.gap ? t('Retry') : t('Load more changes')) : null)))
}

export const RETURN_SUMMARY_CSS = `
.bt-return-head,.bt-return-head [role=status],.bt-return-error{display:flex;align-items:center;flex-wrap:wrap;min-width:0;gap:4px 12px}
.bt-return-head{padding:4px var(--collab-inset) 12px;gap:4px 8px;background:var(--bt-surface-raised,var(--bt-main))}
.bt-return-head .bt-soft{display:inline-flex;align-items:center;gap:8px;padding:4px 12px;border:0;background:transparent;color:var(--bt-ink-2);font-size:var(--bt-font-body);font-weight:500}
.bt-return-head .bt-soft:hover{background:var(--bt-surface-hover,var(--bt-hover));color:var(--bt-ink)}
.bt-return-head button[aria-pressed=true]{background:var(--bt-accent-soft,var(--bt-active));color:var(--bt-accent-text);font-weight:600}
.bt-return-head button svg{width:16px;height:16px;color:var(--bt-ink-2)}
.bt-return-head [role=status],.bt-return-fact time,.bt-return-body>span,.bt-return-error{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-return-head [role=status]{margin-inline-start:auto;padding-block:8px}
.bt-return-head [role=status]:empty{display:none}
.bt-return-head [role=status] span,.bt-return-unread,.bt-return-row[data-read=false] strong{color:var(--bt-accent-text)}
.bt-return-unread{display:inline-flex;gap:4px;align-items:center;font-size:var(--bt-font-small);font-weight:500}
.bt-return-unread::before{content:'';width:6px;height:6px;border-radius:50%;background:var(--bt-accent)}
.bt-return-head time,.bt-return-fact time{font-variant-numeric:tabular-nums}
.bt-return-changes{max-width:1120px;margin-inline:auto;container:changes / inline-size}
.bt-return-changes:has(.bt-return-row){padding-block:8px;background:var(--bt-surface-raised,var(--bt-main));box-shadow:var(--bt-shadow-sm);border-radius:var(--bt-radius-card)}
.bt-return-row{display:grid;grid-template-columns:minmax(148px,21%) minmax(0,1fr) auto;position:relative;align-items:start;gap:4px 24px;padding:20px 24px 20px 52px}
.bt-return-row::before,.bt-return-row::after{content:'';position:absolute}
.bt-return-row::before{inset:0 auto 0 28px;border-inline-start:1px solid var(--bt-line-2)}
.bt-return-row:first-child::before{top:30px}
.bt-return-row:last-of-type::before{bottom:calc(100% - 30px)}
.bt-return-row::after{inset:26px auto auto 24px;width:9px;height:9px;box-sizing:border-box;border-radius:50%;border:2px solid var(--bt-line-2);background:var(--bt-surface-raised,var(--bt-main))}
.bt-return-row[data-read=false]::after{background:var(--bt-accent);border-color:transparent;box-shadow:0 0 0 4px var(--bt-accent-soft)}
.bt-return-row:has([aria-current=true]){background:var(--bt-surface-soft,var(--bt-hover))}
.bt-return-fact{display:flex;flex-direction:column;gap:4px;color:var(--bt-ink-2);font-size:13px}
.bt-return-fact strong{font-weight:600}
.bt-return-body h3,.bt-return-body p{margin:0}
.bt-return-body h3{font-weight:600;font-size:var(--bt-font-heading);line-height:1.5}
.bt-return-body p{max-width:72ch;white-space:pre-wrap;margin-top:8px;line-height:1.6}
.bt-return-body>span{display:block;margin-top:4px}
.bt-return-row h3 button{color:inherit;background:none;border:0;padding:4px 0;margin:-4px 0;min-height:32px;cursor:pointer;text-align:start;overflow-wrap:anywhere;font:inherit}
.bt-return-row h3 button:is(:hover,[aria-current=true]){color:var(--bt-accent-text);text-decoration:underline;text-underline-offset:4px}
.bt-return-row>.bt-soft{display:inline-flex;align-items:center;justify-content:center;gap:4px;max-width:156px;color:var(--bt-accent-text);font-size:13px;background:var(--bt-accent-soft,var(--bt-active))}
.bt-return-row>.bt-soft:hover{background:var(--bt-active)}
.bt-return-row[data-read=true]>.bt-soft{background:transparent;color:var(--bt-ink-2);cursor:default}
.bt-return-error{grid-column:1/-1;padding:8px 16px;color:var(--bt-danger,var(--bt-ink))}
.bt-return-changes>[data-return-more]{display:block;margin:8px auto;background:transparent;color:var(--bt-accent-text)}
.bt-return-changes>[data-return-more]:hover{background:var(--bt-surface-hover,var(--bt-hover))}
.bt-collab-list[hidden],.bt-return-head [hidden]{display:none}
@container changes (max-width:760px){
  .bt-return-row{grid-template-columns:minmax(0,1fr) auto;padding-inline-end:16px;column-gap:12px}
  .bt-return-fact{flex-flow:row wrap;align-items:baseline;gap:4px 12px}
  .bt-return-body{grid-column:1}
  .bt-return-row>.bt-soft{grid-row:1/3;grid-column:2;align-self:center}
}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-return-row::after{transition:background-color var(--bt-duration-base) var(--bt-ease-out),box-shadow var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-return-row[data-read=true]>.bt-soft svg{animation:bt-collab-reveal var(--bt-duration-base) var(--bt-ease-spring)}
}
`
