import { createElement as h, useLayoutEffect, useRef } from 'react'
import { t } from './i18n.js'
import { ProductChatRow } from './product-chat.js'
import { roleName } from './roles.js'
import { workStatusCopy } from './work-feedback.js'
import { ContextObserver } from './context-observations.js'
import { RouterObservation, ROUTER_OBSERVATION_CSS } from './router-observation.js'

function roleMessages(card, observation) {
  if (observation?.messages) return observation.messages.toSorted((a, b) => a.time - b.time)
  // Older Hosts expose the assignment and verified result as facts. Session events include private model input echoes.
  const rows = []
  const goal = observation?.title ?? card.title
  if (goal) rows.push({ id: 'assignment', from: card.role === 'worker' ? 'router' : 'main', to: card.role, text: goal })
  const result = card.role === 'worker' && observation?.facts?.find(fact => fact.label === 'Result')
  if (result?.value) rows.push({ id: 'report', from: 'worker', to: 'router', text: result.value })
  return rows
}

export function RoleConversation(props) {
  if (props.card.role === 'router' && props.mainId) return h(RouterObservation, props)
  return h(ConversationHistory, props)
}

function ConversationHistory({ card, observation, overview, loading, error, onBrief, onGeneration, onDetails,
  call, instanceId, conversationId }) {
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
      h('strong', { className: 'bt-observation-role' }, roleName(role)),
      h('span', { className: 'bt-observation-status', role: 'status' }, observation ? workStatusCopy(observation.status) : card.status ? workStatusCopy(card.status) : t('Ready'),
        observation?.current === false ? ` · ${t('Historical generation')}` : null),
      h('span', { className: 'bt-observation-readonly' }, t('Read-only')),
      observation?.role === role && (!card.workBriefId || card.workBriefId === observation.workBriefId)
        && (!card.ticketId || card.ticketId === observation.ticketId)
        ? h(ContextObserver, { call, instanceId, conversationId, role, observationId: observation.id, generation: observation.generation }) : null,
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
      !rows.length && !error ? h('p', { className: 'bt-main-empty' }, t(loading ? 'Loading history…' : 'No messages yet')) : null,
      observation?.historyStatus === 'missing' ? h('p', { className: 'bt-main-status' }, t('The Session history is missing. Durable work facts remain available.')) : null)))
}

export const ROLE_CONVERSATION_CSS = `
.bt-role-conversation>.bt-main-history{flex:1;min-height:0;overflow:auto}
.bt-role-conversation .bt-observation-role{border:0;padding:0;color:var(--bt-ink);font:inherit;letter-spacing:normal;text-transform:none}
.bt-role-conversation .bt-role-address{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-role-row .bt-product-message{margin:4px 0}.bt-role-incoming .bt-role-address{text-align:right}
.bt-role-choices{flex:none;max-height:28%;overflow:auto;padding:6px 16px;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-role-choices summary{cursor:pointer}.bt-role-choices button{margin:4px}
${ROUTER_OBSERVATION_CSS}
`
