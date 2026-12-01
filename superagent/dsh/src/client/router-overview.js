import { createElement as h, useLayoutEffect, useRef } from 'react'
import { t } from './i18n.js'
import { ProductChatRow } from './product-chat.js'
import { roleName } from './roles.js'
import { workStatusCopy } from './work-feedback.js'

function roleMessages(card, observation) {
  const role = card.role
  const parent = role === 'worker' ? 'router' : 'main'
  const rows = [...(observation?.messages ?? [])]
  if (!rows.length && card.title) rows.push({ id: 'assignment', from: parent, to: role, text: card.title, time: 0 })
  // Shared Router session text may cover several briefs. Its addressed handoffs come from durable facts.
  if (role === 'worker') {
    for (const event of observation?.events ?? []) {
      if (event.kind !== 'assistant-message' || !event.text) continue
      rows.push({ id: `event:${event.seq}`, from: role, to: parent, text: event.text, time: event.time ?? 0 })
    }
  }
  return rows.sort((a, b) => a.time - b.time)
}

export function RoleConversation({ card, observation, overview, loading, error, onBrief, onGeneration, onMore, onBack, onDetails, dock }) {
  const role = card.role
  const rows = roleMessages(card, observation)
  const scroll = useRef(null)
  const following = useRef(true)
  const last = rows.at(-1)?.id
  useLayoutEffect(() => {
    if (following.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [last])
  return h('section', { className: `bt-main-conversation bt-observation bt-role-conversation${overview ? ' bt-router-overview' : ''}`, 'aria-label': roleName(role) },
    h('header', { className: 'bt-main-header' },
      h('button', { type: 'button', className: 'bt-soft', onClick: onBack }, t('Back to Main')),
      h('strong', { className: 'bt-observation-role' }, roleName(role)),
      h('span', { className: 'bt-observation-status', role: 'status' }, observation ? workStatusCopy(observation.status) : card.status ? workStatusCopy(card.status) : t('Ready'),
        observation?.current === false ? ` · ${t('Historical generation')}` : null),
      h('span', { className: 'bt-observation-readonly' }, t('Read-only')),
      observation ? h('button', { type: 'button', className: 'bt-soft', onClick: onDetails }, t('Activity')) : null),
    overview?.items.length ? h('details', { className: 'bt-role-choices' },
      h('summary', null, card.title || t('WorkBriefs')),
      h('div', { className: 'bt-observation-summary' }, t('{routing} routing · {accepted} accepted · {total} WorkBriefs',
        { routing: overview.routingCount, accepted: overview.acceptedCount, total: overview.total })),
      overview.items.map(item => h('button', { type: 'button', key: item.id, className: 'bt-soft', 'data-router-brief': item.workBriefId,
        'aria-pressed': item.workBriefId === card.workBriefId, onClick: () => onBrief(item) }, item.title))) : null,
    observation?.generations?.length > 1 ? h('details', { className: 'bt-role-choices' }, h('summary', null, t('Assignment generations')),
      observation.generations.map(g => h('button', { type: 'button', key: g.assignmentId, className: 'bt-soft bt-observation-generation',
        'aria-current': g.current ? 'true' : undefined, 'aria-pressed': g.generation === observation.generation,
        disabled: g.generation === observation.generation, onClick: () => onGeneration(g.generation) }, g.generation))) : null,
    h('div', { className: 'bt-main-history', ref: scroll, onScroll: event => {
      const node = event.currentTarget
      following.current = node.scrollHeight - node.clientHeight - node.scrollTop < 80
    } }, h('div', { className: 'bt-main-messages' },
      error ? h('p', { role: 'alert', className: 'bt-main-error' }, error) : null,
      rows.map(row => h('article', { key: row.id, 'data-speaker': roleName(row.from), className: `bt-role-row${row.from === role ? '' : ' bt-role-incoming'}` },
        h('div', { className: 'bt-role-address' }, roleName(row.from), ' → ', roleName(row.to)),
        h(ProductChatRow, { kind: row.from === role ? 'bot' : 'user', text: row.text }))),
      !rows.length && !error ? h('p', { className: 'bt-main-empty' }, t(loading ? 'Loading history…' : 'No messages yet.')) : null,
      observation?.historyStatus === 'missing' ? h('p', { className: 'bt-main-status' }, t('The Session history is missing. Durable work facts remain available.')) : null,
      observation?.hasMore ? h('button', { type: 'button', className: 'bt-soft', onClick: onMore }, t('Load more history')) : null)),
    dock)
}

export const ROLE_CONVERSATION_CSS = `
.bt-role-conversation>.bt-main-history{flex:1;min-height:0;overflow:auto}
.bt-role-conversation .bt-role-address{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-role-row .bt-product-message{margin:4px 0}.bt-role-incoming .bt-role-address{text-align:right}
.bt-role-choices{flex:none;max-height:28%;overflow:auto;padding:6px 16px;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-role-choices summary{cursor:pointer}.bt-role-choices button{margin:4px}
`
