import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { StatusChip } from './product-settings-components.js'

const kinds = {
  acknowledgement: 'Work acknowledgement', result: 'Work result', answer: 'Answer to a question',
  attention: 'Request for input', policy: 'Policy update', 'main-reply': 'Main reply',
  'mailbox-reply': 'Mailbox reply', 'phone-input': 'Phone message',
}
const states = {
  sent: ['Sent', 'success'], received: ['Received by Main', 'success'], pending: ['Pending', 'neutral'],
  dropped: ['Not sent', 'danger'], unknown: ['Delivery unconfirmed', 'warn'],
}
const pageSize = 10
const validTime = time => Number.isSafeInteger(time) && time >= 0 && time <= 8_640_000_000_000_000

function receiptPage(value, target) {
  if (!value || ['instanceId', 'channel', 'platform', 'accountId'].some(key => value[key] !== target[key])
    || !Array.isArray(value.items) || value.items.length > pageSize
    || value.cursor !== undefined && (typeof value.cursor !== 'string' || !value.cursor || value.cursor.length > 128)) throw new Error()
  const ids = new Set()
  const items = value.items.map(({ id, kind, state, createdAt, confirmedAt }) => {
    if (typeof id !== 'string' || !id || ids.has(id) || !Object.hasOwn(kinds, kind) || !Object.hasOwn(states, state)
      || !validTime(createdAt) || confirmedAt !== undefined && (!validTime(confirmedAt) || confirmedAt < createdAt)
      || (kind === 'phone-input') !== (target.channel === 'phone') || (kind === 'mailbox-reply') !== (target.channel === 'mailbox')
      || (state === 'received') !== (kind === 'phone-input')) throw new Error()
    ids.add(id)
    return { id, kind, state, createdAt, confirmedAt }
  })
  return { items, cursor: value.cursor }
}

function receiptError(code) {
  if (['UNAVAILABLE', 'UNSUPPORTED_CAPABILITY', 'HTTP_404', 'NOT_FOUND'].includes(code)) return 'This Host cannot show channel receipts.'
  if (['RESOURCE_UNAVAILABLE', 'GRANT_DENIED', 'MAILBOX_NOT_FOUND', 'CONNECTOR_VAULT_UNAVAILABLE'].includes(code)) {
    return 'Check the connection and authorization for this channel.'
  }
  if (code === 'INVALID_INPUT' || code === 'CONFIG_REVISION_CONFLICT') return 'This receipt page expired. Refresh to start again.'
  return 'Could not load receipts. Check the Host connection and try again.'
}

function ReceiptRow({ row }) {
  const [status, tone] = states[row.state]
  const confirmed = row.state === 'sent' && row.confirmedAt !== undefined
  const date = new Date(confirmed ? row.confirmedAt : row.createdAt)
  const timeLabel = confirmed ? 'Confirmed {time}' : row.state === 'received' ? 'Received {time}' : 'Requested {time}'
  return h('li', null, h('span', null, t(kinds[row.kind])), h(StatusChip, { tone }, t(status)),
    h('time', { dateTime: date.toISOString() }, t(timeLabel, { time: date.toLocaleString(dateLocale()) })))
}

export function ChannelReceipts({ id, target, call, close }) {
  const panel = useRef(null)
  const [page, setPage] = useState(null)
  const [history, setHistory] = useState([])
  const { instanceId, channel, platform, accountId } = target
  useLayoutEffect(() => {
    const node = panel.current
    const doc = node.ownerDocument
    const win = doc.defaultView
    const address = { instanceId, channel, ...(platform ? { platform } : {}), ...(accountId ? { accountId } : {}) }
    const after = history.at(-1)
    let pending
    const read = async () => {
      pending?.abort()
      const controller = new AbortController()
      pending = controller
      try {
        const result = await call('channel-receipts', { ...address, scope: { role: 'main' }, limit: pageSize,
          ...(after ? { after } : {}) }, controller.signal)
        if (!controller.signal.aborted) setPage(receiptPage(result, address))
      } catch (failure) {
        if (!controller.signal.aborted) setPage({ error: receiptError(failure?.code) })
      } finally {
        if (controller === pending) pending = null
      }
    }
    const recheck = () => {
      if (doc.visibilityState === 'hidden') {
        pending?.abort()
        setPage(null)
      } else void read()
    }
    setPage(null)
    node.focus({ preventScroll: true })
    node.scrollIntoView?.({ block: 'nearest' })
    void read()
    win.addEventListener('focus', recheck)
    doc.addEventListener('visibilitychange', recheck)
    const timer = win.setInterval(() => { if (!pending && doc.visibilityState === 'visible') void read() }, 15_000)
    return () => {
      pending?.abort()
      win.clearInterval(timer)
      win.removeEventListener('focus', recheck)
      doc.removeEventListener('visibilitychange', recheck)
    }
  }, [call, instanceId, channel, platform, accountId, history])
  const action = (label, navigate) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: navigate }, t(label))
  return h('section', { id, ref: panel, tabIndex: -1, className: 'bt-channel-receipts', 'aria-label': t('Channel receipts'),
    'aria-busy': !page, onKeyDown: event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    } },
  h('header', null, h('strong', null, t('Channel receipts')),
    page?.items ? h('span', { role: 'status' }, t('Receipts on this page · {count}', { count: page.items.length })) : null,
    h('div', { className: 'bt-ps-actions' }, action('Refresh receipts', () => setHistory([])), action('Close receipts', close))),
  !page ? h('p', { role: 'status' }, t('Loading receipts…'))
    : page.error ? h('p', { role: 'alert' }, t(page.error))
      : page.items.length ? h('ol', null, page.items.map(row => h(ReceiptRow, { key: row.id, row })))
        : h('p', { role: 'status' }, t(history.length || page.cursor ? 'No visible receipts on this page.' : 'No receipts for this channel yet.')),
  page?.items && (history.length || page.cursor) ? h('div', { className: 'bt-ps-actions' },
    history.length ? action('Previous receipts', () => setHistory(history.slice(0, -1))) : null,
    page.cursor ? action('Next receipts', () => setHistory([...history, page.cursor])) : null) : null)
}

export const CHANNEL_RECEIPTS_CSS = `
.bt-channel-receipts{min-width:0;padding:12px 16px;border-block-start:1px solid var(--bt-line);color:var(--bt-ink);font-size:13px}
.bt-channel-receipts:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-channel-receipts :is(header,li){display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px}
.bt-channel-receipts :is(header>span,time,p){color:var(--bt-ink-2);font-size:12px}
.bt-channel-receipts header>.bt-ps-actions,.bt-channel-receipts time{margin-inline-start:auto}
.bt-channel-receipts ol{list-style:none;margin:8px 0;padding:0;max-height:320px;overflow:auto;overscroll-behavior:contain}
.bt-channel-receipts li{padding-block:8px;border-block-start:1px solid var(--bt-line)}
.bt-channel-receipts time{font-variant-numeric:tabular-nums}
.bt-channel-receipts [role=alert]{color:var(--bt-danger)}
`
