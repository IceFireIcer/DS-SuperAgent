import { createElement as h, useEffect, useRef, useState } from 'react'
import { productCall } from './api.js'
import { ArchiveIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, ReplyIcon, TrashIcon } from './icons.js'
import { t } from './i18n.js'
import { rowIdentity } from './conversation-organization.js'

export function obligationLabel(reason) {
  const label = { turn: t('Main is responding'), input: t('Queued input'), work: t('Active work'),
    question: t('Waiting for your answer'), external: t('External result needs confirmation'),
    delivery: t('Pending delivery'), source: t('Pending source request') }[reason.kind]
  return reason.title ? `${label} · ${reason.title}` : label
}

export function ArchiveNotice({ undo, onDismiss, onRestore, busy }) {
  return h('div', { className: 'bt-archive-notice', role: 'status' },
    h('span', null, t('Conversation archived')),
    h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: () => onRestore(undo) }, t('Undo')),
    h('button', { type: 'button', className: 'bt-conversation-tool', 'aria-label': t('Dismiss'), onClick: onDismiss }, h(CloseIcon)))
}

function Collection({ collection, count, access, revision, onRestore, title, busy }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  const { instanceId, scope, onRevoked } = access
  const archive = collection === 'archived'
  const read = async previous => {
    const query = ++request.current
    setError('')
    setLoading(true)
    try {
      const result = await productCall('main-conversations', { instanceId, collection,
        ...(previous?.cursor ? { after: previous.cursor } : {}) })
      if (request.current !== query) return
      if (result.scope !== scope || result.organization?.revision !== revision) {
        setError(t('Refresh the conversation list and try again.'))
        return
      }
      setPage({ items: [...(previous?.items ?? []), ...result.items], cursor: result.cursor })
    } catch (failure) {
      if (request.current === query && !onRevoked(failure)) setError(t(failure.message || 'Could not update conversations.'))
    } finally { if (request.current === query) setLoading(false) }
  }
  useEffect(() => {
    setPage(null)
    if (open) void read()
    return () => { request.current++ }
  }, [instanceId, scope, revision, open])
  return h('div', { className: 'bt-conversation-section bt-removed-section' },
    h('button', { className: 'bt-conversation-toggle', type: 'button', 'aria-expanded': open,
      onClick: () => setOpen(value => !value) }, h(archive ? ArchiveIcon : TrashIcon),
    h('span', null, archive ? t('Archived') : t('Trash')), h('small', null, count), h(open ? ChevronDownIcon : ChevronRightIcon)),
    open ? h('div', { 'aria-busy': loading },
      page?.items.map(item => h('div', { key: item.mainId, className: 'bt-conversation-tools bt-removed-row' },
        h('span', { title: title(item) }, title(item)), h('button', { className: 'bt-conversation-tool', type: 'button',
          disabled: busy, onClick: () => onRestore(item), 'aria-label': t('Restore “{name}”', { name: title(item) }),
          title: t('Restore') }, h(ReplyIcon)))),
      error ? h('span', { role: 'alert' }, error) : null,
      loading ? h('span', { role: 'status' }, t('Loading…')) : null,
      error || page?.cursor ? h('button', { type: 'button', className: 'bt-conversation-load', disabled: loading,
        onClick: () => read(page) }, error ? t('Retry') : t('Load more')) : null) : null)
}

export function RemovedConversations({ organization, access, onRestore, title, busy }) {
  const { collections, revision } = organization
  if (!collections?.archived && !collections?.trash) return null
  return h('div', { className: 'bt-removed' }, ['archived', 'trash'].map(collection => collections[collection]
    ? h(Collection, { key: collection, collection, count: collections[collection], access, revision, onRestore, title, busy }) : null))
}

export function RemovedAttention({ items, title, onRestore, busy }) {
  if (!items?.length) return null
  return h('div', { className: 'bt-removed-attention', 'aria-label': t('Needs attention') }, items.map(item =>
    h('div', { key: item.mainId }, h('strong', null, title(item)),
      h('span', null, item.collection === 'trash' ? t('Trash') : t('Archived')),
      item.reasons.map((reason, index) => h('span', { key: index }, obligationLabel(reason))),
      h('button', { className: 'bt-soft', type: 'button', disabled: busy, onClick: () => onRestore(rowIdentity(item)) }, t('Restore')))))
}

export const REMOVED_CSS = `
.bt-removed{border-block-start:1px solid var(--bt-line);padding-block-start:6px;margin-block-start:6px}
.bt-removed-section>.bt-conversation-toggle{width:100%;color:var(--bt-ink-2)}
.bt-removed-row{padding-inline-start:28px;font-size:13px}
.bt-removed-row>span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;min-width:0;flex:1}
.bt-archive-notice,.bt-removed-attention>div{display:flex;align-items:center;gap:4px;padding:6px 8px;border-radius:var(--bt-radius-card);font:400 12px/18px var(--bt-font);background:var(--bt-main);color:var(--bt-ink);border:1px solid var(--bt-line-2);overflow-wrap:anywhere}
.bt-archive-notice{position:sticky;top:0;z-index:1}
.bt-archive-notice>span{flex:1;min-width:0}
.bt-removed-attention>div{flex-direction:column;align-items:start;gap:6px}
.bt-removed-attention span{color:var(--bt-ink-2)}
.bt-obligation-link{display:block;inline-size:100%;padding:6px 0;border:0;text-align:start;background:transparent;color:var(--bt-accent);overflow-wrap:anywhere;cursor:pointer;font:inherit}
.bt-obligation-link:hover{text-decoration:underline}
`
