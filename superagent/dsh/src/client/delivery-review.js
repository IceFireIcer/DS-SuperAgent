import { createElement as h, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { productCall } from './api.js'
import { dateLocale, t } from './i18n.js'
import { createSource } from './sources.js'

const unavailable = 'Delivery records are unavailable.'
const unsupported = 'This Host does not provide delivery review.'
const missing = ['UNAVAILABLE', 'UNKNOWN_ENDPOINT', 'UNSUPPORTED_CAPABILITY', 'HTTP_404']
const revoked = ['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED', 'SOURCE_SCOPE_DENIED', 'HTTP_401', 'HTTP_403']
const uncertain = ['NETWORK', 'COMMIT_UNKNOWN', 'CLIENT_JOURNAL_UNAVAILABLE', 'PRODUCT_UNAVAILABLE', 'HTTP_502', 'HTTP_503', 'HTTP_504']
const disconnected = error => !error?.code || uncertain.includes(error.code)
const checkable = item => item.platform === 'github' && item.state === 'unknown' && !item.receipt && item.inspectable && item.canCheck
const stamp = value => new Date(value).toLocaleString(dateLocale())
const purpose = { acknowledgement: 'Acknowledgement', answer: 'Answer', result: 'Work result', attention: 'Question', policy: 'Policy update' }
const channel = { github: 'GitHub', feishu: 'Feishu', im: 'Paired chat', local: 'Local delivery' }
const status = { pending: 'Pending send', sent: 'Delivered', unknown: 'Outcome unknown', dropped: 'Dropped' }
const condition = { draft: 'Draft · awaiting merge', open: 'Open · awaiting merge', merged: 'Merged', closed: 'Closed without merging' }

function mergeRows(previous, rows, key) {
  return [...new Map([...previous, ...rows].map(row => [row[key], row])).values()]
}

function reviewSession({ target, directionVersion, call, onRevoked, canCommand }) {
  const state = createSource({ data: null, busy: true })
  const pending = new Map()
  let active
  let denied = false
  let pages = 1

  async function read(signal, previous) {
    let data = previous
    for (let index = 0; index < (previous ? 1 : pages); index++) {
      const result = await call('delivery-review', { ...target, ...(data?.cursor ? { after: data.cursor } : {}) }, signal)
      signal.throwIfAborted()
      if (!result || Object.entries(target).some(([key, value]) => result[key] !== value)
        || directionVersion && directionVersion !== result.directionVersion || !Array.isArray(result.items)
        || !Array.isArray(result.conditions) || !result.revision || data && data.revision !== result.revision) {
        throw Object.assign(new Error(unavailable), { code: 'WORK_VERSION_CHANGED' })
      }
      data = { ...result, items: mergeRows(data?.items ?? [], result.items, 'attemptKey'),
        conditions: mergeRows(data?.conditions ?? [], result.conditions, 'conditionKey') }
      if (!data.cursor) break
    }
    return data
  }

  async function load({ more = false, item } = {}) {
    if (active || denied) return
    const previous = state.getSnapshot().data
    if (item && (!canCommand || !checkable(item) || !previous?.items.includes(item))) return
    const controller = new AbortController()
    const { signal } = controller
    active = controller
    state.set({ data: previous, busy: true, checking: item?.attemptKey })
    try {
      if (item) {
        const { deliveryId, sequence, attemptKey } = item
        const command = pending.get(attemptKey) ?? { ...target, deliveryId, sequence, attemptKey,
          commandId: crypto.randomUUID(), expectedDirectionVersion: previous.directionVersion }
        pending.set(attemptKey, command)
        try {
          await call('delivery-review-check', command, signal)
          signal.throwIfAborted()
          pending.delete(attemptKey)
        } catch (error) {
          signal.throwIfAborted()
          if (error?.code === 'NOT_FOUND' || error?.code === 'WORK_VERSION_CHANGED') pending.delete(attemptKey)
          else if (!disconnected(error)) throw error
        }
      }
      // A disconnected check may already have succeeded. Read the original attempt before offering a retry.
      let data
      try {
        data = await read(signal, more ? previous : null)
        if (more) pages++
      } catch (error) {
        signal.throwIfAborted()
        if (error?.code !== 'WORK_VERSION_CHANGED' || !more && pages === 1) throw error
        data = await read(signal, null)
      }
      signal.throwIfAborted()
      for (const [key, command] of pending) {
        const row = data.items.find(row => row.attemptKey === key)
        if (!row || !checkable(row) || row.sequence !== command.sequence || row.deliveryId !== command.deliveryId
          || data.directionVersion !== command.expectedDirectionVersion) pending.delete(key)
      }
      state.set({ data, busy: false, uncertainKeys: new Set(pending.keys()) })
    } catch (error) {
      if (signal.aborted) return
      denied = revoked.includes(error?.code)
      if (!disconnected(error)) pending.clear()
      state.set({ data: null, busy: false, denied, error: missing.includes(error?.code) ? unsupported : unavailable })
      if (denied) onRevoked?.(error)
    } finally {
      if (active === controller) active = undefined
    }
  }

  function mount() {
    const refresh = () => {
      if (document.hidden) return
      // A response from before reconnect cannot attest to the current audience or its grants.
      active?.abort()
      active = undefined
      void load()
    }
    refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = window.setInterval(() => {
      if (!document.hidden && (state.getSnapshot().data || pending.size)) void load()
    }, 15000)
    return () => {
      active?.abort()
      active = undefined
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
      window.clearInterval(timer)
    }
  }
  return { state, load, mount }
}

function Attempt({ item, review, session, canCommand }) {
  const { platform, actorId, threadId, eventId, receipt, state, attemptKey } = item
  const checking = review.checking === attemptKey
  const retry = review.uncertainKeys?.has(attemptKey)
  const check = checking ? 'Checking receipt…' : retry ? 'Retry receipt check' : 'Check receipt'
  const destination = [threadId, eventId].filter(Boolean).join(' · ')
  return h('li', { 'data-delivery-attempt': attemptKey, 'data-delivery-state': state },
    h('div', { className: 'bt-delivery-row' }, h('strong', null, t(purpose[item.purpose])), h('span', { role: 'status' }, t(status[state]))),
    h('div', null, t(channel[platform]), ' · ', t('To {audience}', { audience: actorId })),
    h('div', { className: 'bt-delivery-meta' }, destination),
    h('div', { className: 'bt-delivery-meta' }, [item.directionVersion && t('Direction v{version}', { version: item.directionVersion }),
      t('Send attempts · {count}', { count: item.attempts }), t('Queued {time}', { time: stamp(item.createdAt) })].filter(Boolean).join(' · ')),
    receipt ? h('div', null, t('Platform receipt {id}', { id: receipt.messageId }), ' · ', stamp(receipt.recordedAt)) : null,
    !receipt && state === 'sent' && platform !== 'local' ? h('div', { className: 'bt-delivery-meta' }, t('No platform receipt recorded.')) : null,
    state === 'unknown' ? h('div', null, receipt ? t('Delivery status still needs confirmation.') : t('Awaiting receipt for {target}', { target: threadId || eventId })) : null,
    item.checkedAt ? h('div', { className: 'bt-delivery-meta' }, t('Last check requested {time}', { time: stamp(item.checkedAt) })) : null,
    state === 'unknown' && (!item.inspectable || platform !== 'github') ? h('div', { className: 'bt-delivery-meta' }, t('Only saved receipts are available for this attempt.')) : null,
    checkable(item) && canCommand ? h('div', { className: 'bt-delivery-meta' }, t('This check only reads the original GitHub discussion.')) : null,
    checkable(item) && canCommand ? h('button', { type: 'button', className: 'bt-soft', disabled: review.busy,
      'aria-label': t('{action} for {target}', { action: t(check), target: destination }),
      onClick: () => session.load({ item }) }, t(check)) : null)
}

function ReviewPanel(props) {
  const [session] = useState(() => reviewSession(props))
  const review = useSyncExternalStore(session.state.subscribe, session.state.getSnapshot, session.state.getSnapshot)
  const { data, busy, error } = review
  useLayoutEffect(session.mount, [session])
  return h('section', { className: 'bt-delivery-review', 'aria-label': t('Delivery review'), 'aria-busy': busy },
    h('div', { className: 'bt-delivery-row' },
      h('button', { type: 'button', className: 'bt-soft', disabled: busy || review.denied, onClick: () => session.load() }, t('Refresh'))),
    error ? h('div', { role: 'alert' }, t(error)) : null,
    busy && !data ? h('div', { role: 'status' }, t('Loading…')) : null,
    data ? h('div', null,
      h('div', { className: 'bt-delivery-row' }, t('Worker report'), h('span', null, data.workerReport ? stamp(data.workerReport.createdAt) : t('Not recorded'))),
      h('div', { className: 'bt-delivery-row' }, t('Main summary'), h('span', null, t(data.mainSummary ? 'Recorded' : 'Not recorded'))),
      data.conditions.length ? h('div', null, h('h4', null, t('Final delivery conditions')),
        h('ul', null, data.conditions.map(row => h('li', { key: row.conditionKey, 'data-condition': row.state },
          h('strong', null, `${row.repo} #${row.number}`), h('span', null, t(condition[row.state])),
          h('span', { className: 'bt-delivery-meta' }, stamp(row.updatedAt)))))) : null,
      h('h4', null, t('Delivery attempts')),
      data.items.length ? h('ul', null, data.items.map(item => h(Attempt, { key: item.attemptKey, item, review, session, canCommand: props.canCommand })))
        : h('div', { className: 'bt-delivery-meta' }, t('No delivery attempts to show.')),
      data.cursor ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
        onClick: () => session.load({ more: true }) }, t('More delivery records')) : null) : null)
}

export function DeliveryReview({ detail, canCommand, scope, onRevoked, call = productCall }) {
  if (!detail?.ticketId) return null
  const { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId, directionVersion } = detail
  const target = { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId }
  return h(ReviewPanel, { key: JSON.stringify([scope, target, directionVersion, canCommand]), target, directionVersion, canCommand, onRevoked, call })
}

export const DELIVERY_REVIEW_CSS = `
.bt-delivery-review{border-block:1px solid var(--bt-line);margin-block:16px 8px;padding-block:12px;overflow-wrap:anywhere;color:var(--bt-ink);font:400 13px/1.55 var(--bt-font)}
.bt-delivery-review h3,.bt-delivery-review h4{margin:0;font-size:14px;font-weight:600}
.bt-delivery-review h4{margin-block:16px 6px;font-size:13px}
.bt-delivery-row{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 8px;align-items:baseline}
.bt-delivery-row>span,.bt-delivery-meta{color:var(--bt-ink-2);font-variant-numeric:tabular-nums}
.bt-delivery-review ul{list-style:none;padding:0;margin:0}
.bt-delivery-review li{display:grid;gap:4px;min-width:0;grid-template-columns:minmax(0,1fr);padding-block:10px;border-top:1px solid var(--bt-line)}
.bt-delivery-review [data-delivery-state=unknown]{border-inline-start:3px solid var(--bt-accent);padding-inline-start:10px;background:var(--bt-active)}
.bt-delivery-review [data-delivery-state=unknown] .bt-delivery-row>span,.bt-delivery-review :is([data-condition=open],[data-condition=draft])>span:first-of-type{color:var(--bt-accent-text);font-weight:600}
.bt-delivery-review button.bt-soft{min-height:36px;padding:6px 10px;justify-self:start;color:var(--bt-accent-text);white-space:normal;max-width:100%}
.bt-delivery-review button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
@media(pointer:coarse){.bt-delivery-review button.bt-soft{min-height:44px}}
`
