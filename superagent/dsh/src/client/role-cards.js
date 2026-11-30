import { createElement as h, useRef, useState } from 'react'
import { t } from './i18n.js'
import { BotMark } from './mark.js'
import { roleName } from './roles.js'
import { workStatusCopy, workStatusMark } from './work-feedback.js'

const markState = card => card.role === 'router'
  ? card.status === 'routing' ? 'orbit' : 'idle'
  : workStatusMark(card.status)

export function RoleCards({ cards = [], selectedId = null, wide = true, onOpen }) {
  const readCardIds = useRef(null)
  if (readCardIds.current === null) readCardIds.current = new Set(cards.map(card => card.id))
  const [, setReadVersion] = useState(0)
  if (!cards.length) return null
  const open = card => {
    if (!readCardIds.current.has(card.id)) {
      readCardIds.current.add(card.id)
      setReadVersion(version => version + 1)
    }
    onOpen(card)
  }
  return h('section', { className: 'bt-role-cards', 'aria-label': t('Execution process') },
    h('div', { className: 'bt-role-cards-head' }, t('Execution process')),
    cards.map(card => {
      const status = workStatusCopy(card.status)
      const unread = !readCardIds.current.has(card.id)
      const label = `${roleName(card.role)}, ${card.title}, ${status}`
      return h('button', {
        key: card.id,
        type: 'button',
        className: 'bt-role-card',
        'data-role-card': card.role,
        'data-card-id': card.id,
        'aria-label': label,
        'aria-current': selectedId === card.id ? 'page' : undefined,
        title: wide ? undefined : label,
        onClick: () => open(card),
      }, h('span', { className: 'bt-role-card-mark' },
        h(BotMark, { bot: { id: card.id }, size: wide ? 28 : 24, state: markState(card) })),
      wide ? h('span', { className: 'bt-role-card-copy' },
        h('span', { className: 'bt-role-card-head' },
          h('span', { className: 'bt-role-card-role' }, roleName(card.role)),
          h('strong', { className: 'bt-role-card-title' }, card.title)),
        h('span', { className: 'bt-role-card-status' }, status)) : null,
      unread ? h('span', { className: 'bt-role-card-unread', 'data-role-card-unread': '', 'aria-label': t('Unread activity') }) : null)
    }))
}

export const ROLE_CARDS_CSS = `
.bt-role-cards{display:flex;flex-direction:column;gap:4px;padding:2px 8px 8px}
.bt-role-cards-head{padding:6px 8px 2px;color:var(--bt-ink-3);font-size:11px;line-height:16px;text-transform:uppercase;letter-spacing:.04em}
.bt-role-card{position:relative;display:flex;align-items:center;gap:8px;width:100%;min-height:48px;box-sizing:border-box;padding:6px 8px;border:1px solid transparent;border-radius:10px;background:transparent;color:var(--bt-ink);font:inherit;text-align:left;cursor:pointer}
.bt-role-card:hover,.bt-role-card:focus-visible,.bt-role-card[aria-current=page]{border-color:var(--bt-line);background:var(--bt-card)}
.bt-product-side .bt-role-card:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-role-card-mark{flex:none;display:flex;align-items:center;justify-content:center}
.bt-role-card-copy{min-width:0;flex:1;display:flex;flex-direction:column}
.bt-role-card-head{min-width:0;display:flex;align-items:baseline;gap:6px}
.bt-role-card-role{flex:none;color:var(--bt-ink-3);font-size:11px;line-height:16px}
.bt-role-card-title{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:16px;font-weight:500}
.bt-role-card-status{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bt-ink-2);font-size:11px;line-height:16px}
.bt-role-card-unread{position:absolute;top:6px;right:6px;width:6px;height:6px;border-radius:50%;corner-shape:round;background:var(--bt-accent)}
.bt-product-side.bt-rail .bt-role-cards{padding:0;align-items:center;gap:4px}
.bt-product-side.bt-rail .bt-role-cards-head{display:none}
.bt-product-side.bt-rail .bt-role-card{width:44px;height:44px;min-height:44px;padding:0;justify-content:center}
.bt-product-side.bt-rail .bt-role-card-unread{top:2px;right:2px}
`
