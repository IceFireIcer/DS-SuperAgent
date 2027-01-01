import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { BotMark } from './mark.js'
import { ChevronRightIcon, GaugeIcon, PeopleIcon } from './icons.js'
import { roleName } from './roles.js'
import { workStatusCopy, workStatusMark } from './work-feedback.js'
import { ContextObserver, CONTEXT_OBSERVER_CSS } from './context-observations.js'
import { RoleContextMeter } from './role-context.js'

const idleRouter = { id: 'router', role: 'router', status: 'idle', observation: null }

export function remainingCopy(reading) {
  if (!['actual', 'estimated'].includes(reading?.kind) || !Number.isSafeInteger(reading.tokens) || reading.tokens < 0) {
    return t('Context unavailable')
  }
  const tokens = reading.tokens === 1 ? t('1 token left') : t('{count} tokens left', { count: reading.tokens.toLocaleString(dateLocale()) })
  return `${tokens} · ${reading.kind === 'actual' ? t('Actual') : t('Estimated')}`
}

function roleActivity(card) {
  if (card.role === 'router') {
    if (card.status === 'idle') return [t('Waiting for delegation'), 'idle']
    return [workStatusCopy(card.status), card.status === 'routing' ? 'orbit' : 'idle']
  }
  if (card.status === 'waiting' && card.attentionId) return [t('Waiting for your answer'), 'alert']
  if (['running', 'assigned', 'unconfirmed'].includes(card.status)) {
    switch (card.reason) {
      case 'worker-background': return [t('Waiting for background work'), 'waiting']
      case 'environment-waiting': return [t('Waiting for an execution environment'), 'waiting']
      case 'slot-queued':
      case 'slot-priority-waiting': return [t('Queued'), 'waiting']
      case 'setup-pending': return [t('Preparing'), 'waiting']
      case 'setup-failed': return [t('Environment setup failed'), 'alert']
      case 'handoff-pending': return [t('Handoff requested'), 'waiting']
      case 'context-rollover': return [t('Handing off…'), 'orbit']
      case 'recovery-pending': return [t('Waiting for recovery'), 'waiting']
      case 'recovery-blocked': return [t('Recovery blocked'), 'alert']
      case 'recovery-exhausted': return [t('Recovery attempts exhausted'), 'alert']
    }
  }
  return [workStatusCopy(card.status), workStatusMark(card.status)]
}

// Context, decisions and Activity remain independent Tab stops. Arrow keys
// move the reading cursor without selecting a role or opening an observation.
export function roleNavigationKeyDown(event) {
  if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey
    || event.nativeEvent.isComposing || event.keyCode === 229) return
  const { target, key } = event
  const selector = '[data-role-card], .bt-role-card-history-summary'
  if (!target.matches(selector)) return
  const history = target.closest('.bt-role-card-history')
  if (history && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    event.preventDefault()
    if (key === 'ArrowLeft') history.querySelector('summary').focus()
    history.open = key === 'ArrowRight'
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return
  const scope = target.closest('.bt-sidebar-roles') ?? target.closest('.bt-role-cards')
  const nodes = [...scope.querySelectorAll(selector)].filter(node => node.tagName === 'SUMMARY' || !node.closest('details:not([open])'))
  const index = nodes.indexOf(target)
  const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: nodes.length - 1 }
  event.preventDefault()
  nodes[next[key]]?.focus()
}

export function RoleCards({ active = [], history = [], navigation, selectedId = null, wide = true, onOpen, call, instanceId, conversationId }) {
  const router = active.find(card => card.role === 'router') ?? idleRouter
  const workers = active.filter(card => card.role === 'worker')
  const readCardIds = useRef(null)
  if (readCardIds.current === null) readCardIds.current = new Set([router.id, ...workers.map(card => card.id), ...history.map(card => card.id)])
  const [, setReadVersion] = useState(0)
  const list = useRef(null)
  const historyGroup = useRef(null)
  const focused = useRef(null)
  const selectedHistoryId = history.find(card => card.id === selectedId)?.id
  useLayoutEffect(() => {
    if (selectedHistoryId && historyGroup.current) historyGroup.current.open = true
  }, [selectedHistoryId])
  // Moving between a branch and history replaces the button. Follow the Ticket
  // only when its removal cost the keyboard user their place in the list.
  useLayoutEffect(() => {
    const previous = focused.current
    if (!previous || previous.isConnected) return
    focused.current = null
    if (!list.current || document.activeElement !== document.body) return
    const next = [...list.current.querySelectorAll('[data-card-id]')].find(node => node.dataset.cardId === previous.dataset.cardId)
    const collapsed = next?.closest('details:not([open])')
    if (collapsed) collapsed.querySelector('summary').focus()
    else next?.focus()
  }, [active, history])
  if (navigation && conversationId && navigation.conversationId !== conversationId) return null
  const markRead = ids => {
    if (!ids.some(id => !readCardIds.current.has(id))) return
    for (const id of ids) readCardIds.current.add(id)
    setReadVersion(version => version + 1)
  }
  const open = card => {
    markRead([card.id])
    // The detail view retains this target across language changes.
    if (card.role === 'router' && card.status === 'idle') {
      onOpen({ ...card, get status() { return t('Waiting for delegation') } })
    } else onOpen(card)
  }
  const renderCard = (card, ended = false) => {
    const [status, state] = roleActivity(card)
    const isRouter = card.role === 'router'
    const remaining = isRouter ? navigation?.routerRemaining : card.remaining
    const context = navigation && (!ended || remaining) ? remainingCopy(remaining) : null
    const unread = !readCardIds.current.has(card.id)
    const label = [roleName(card.role), card.title, status, context].filter(Boolean).join(', ')
    return h('button', {
      key: card.id,
      type: 'button',
      className: 'bt-role-card',
      'data-role-card': card.role,
      'data-state': state,
      'data-card-id': card.id,
      'aria-label': label,
      'aria-current': selectedId === card.id ? 'page' : undefined,
      title: label,
      onFocus: event => { focused.current = event.currentTarget },
      onBlur: () => { focused.current = null },
      onClick: () => open(card),
    }, h('span', { className: 'bt-role-card-mark' },
      h(BotMark, { bot: { id: card.id, color: isRouter ? 'cyan' : undefined }, size: wide ? isRouter ? 32 : 28 : 24, state })),
    wide ? h('span', { className: 'bt-role-card-copy' },
      h('span', { className: 'bt-role-card-head' },
        h('span', { className: 'bt-role-card-role' }, roleName(card.role)),
        card.title && card.title !== roleName(card.role) ? h('strong', { className: 'bt-role-card-title' }, card.title) : null),
      h('span', { className: 'bt-role-card-status' }, status),
      context ? h('span', { className: 'bt-role-remaining', title: context }, h(RoleContextMeter, { remaining })) : null) : null,
    unread ? h('span', { className: 'bt-role-card-unread', 'data-role-card-unread': '', 'aria-label': t('Unread activity') }) : null)
  }
  const historyUnread = history.some(card => !readCardIds.current.has(card.id))
  const groups = new Map()
  for (const worker of workers) {
    if (!groups.has(worker.workBriefId)) groups.set(worker.workBriefId, [])
    groups.get(worker.workBriefId).push(worker)
  }
  return h('section', { ref: list, className: 'bt-role-cards', 'aria-label': t('Execution process'), onKeyDown: roleNavigationKeyDown },
    navigation ? h('div', { className: 'bt-context-observer bt-context-shortcut' }, h('button', { type: 'button', className: 'bt-soft',
      'aria-label': t('Context by role'), title: t('Context by role'), 'aria-current': selectedId === 'context' ? 'page' : undefined,
      onClick: () => onOpen({ role: 'context', id: 'context' }) }, h(GaugeIcon), h('span', null, t('Context by role'))))
      : h(ContextObserver, { call, instanceId, conversationId, wide }),
    renderCard(router),
    wide ? h('div', { className: 'bt-role-cards-head' },
      h('span', { className: 'bt-role-card-mark' }, workers.length ? h(PeopleIcon) : h(BotMark, { bot: { id: 'worker' }, size: 28 })),
      h('span', { className: 'bt-role-worker-label' }, roleName('worker'),
        h('span', { 'aria-hidden': true }, ' · '), h('span', null, workers.length || t('No active work')))) : null,
    [...groups].map(([id, rows]) => h('div', { key: id ?? 'legacy', className: 'bt-role-branch',
      role: 'group', 'data-role-brief': id, 'aria-label': rows[0].briefTitle || roleName('worker') },
    wide && rows[0].briefTitle && rows[0].briefTitle !== router.title && (rows.length > 1 || rows[0].briefTitle !== rows[0].title)
      ? h('div', { className: 'bt-role-brief-title', title: rows[0].briefTitle }, rows[0].briefTitle) : null,
    rows.map(card => renderCard(card)))),
    history.length ? h('details', {
      ref: historyGroup, className: 'bt-role-card-history',
      onToggle: event => {
        if (event.currentTarget.open) markRead(history.map(card => card.id))
      },
    }, h('summary', { className: 'bt-role-card-history-summary', 'aria-label': `${t('Ended')} (${history.length})` },
      h(ChevronRightIcon),
      h('span', null, wide ? `${t('Ended')} · ${history.length}` : String(history.length)),
      historyUnread ? h('span', { className: 'bt-role-card-history-unread', 'aria-label': t('Unread activity') }) : null),
    h('div', { className: 'bt-role-card-history-list' }, history.map(card => renderCard(card, true)))) : null)
}

export const ROLE_CARDS_CSS = `
${CONTEXT_OBSERVER_CSS}
.bt-role-cards{display:flex;flex-direction:column;gap:4px;min-width:0;padding:4px 0}
.bt-role-cards .bt-context-observer>button{display:flex;align-items:center;gap:8px;padding:4px 8px;border:0;background:transparent;font:500 12px/16px var(--bt-font);color:var(--bt-ink-2)}
.bt-role-cards .bt-context-observer>button:is(:hover,:focus-visible){background:var(--bt-surface-hover);color:var(--bt-ink)}
.bt-role-cards .bt-context-observer>button[aria-current]{background:var(--bt-active);color:var(--bt-accent-text)}
.bt-role-cards .bt-context-shortcut>button{width:32px;height:32px;justify-content:center}
.bt-context-shortcut>button>span{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.bt-context-shortcut svg{width:16px;height:16px;flex:none}
.bt-role-card,.bt-role-cards-head{position:relative;display:flex;align-items:center;gap:10px;min-width:0;box-sizing:border-box;padding:6px 12px;color:var(--bt-ink);text-align:start}
.bt-role-card{width:100%;min-height:48px;border:0;border-radius:var(--bt-radius-row);background:transparent;font:inherit;cursor:pointer}
.bt-role-card:is(:hover,:focus-visible),.bt-role-card-history-summary:is(:hover,:focus-visible){background:var(--bt-surface-hover);color:var(--bt-ink)}
.bt-role-card[aria-current=page]{background:var(--bt-active)}
.bt-role-card[aria-current=page] :is(.bt-role-card-role,.bt-role-card-title){font-weight:600;color:var(--bt-accent-text)}
.bt-product-side :is(.bt-role-card,.bt-role-card-history-summary):focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:-2px}
.bt-role-card-mark{position:relative;flex:none;display:grid;place-items:center}
.bt-rail .bt-role-card[data-state=alert] .bt-role-card-mark::after{content:'';position:absolute;inset-inline-end:0;bottom:0;width:7px;height:7px;border-radius:var(--bt-radius-round);box-shadow:0 0 0 2px var(--bt-sidebar);background:var(--bt-warn)}
.bt-role-card-copy{min-width:0;flex:1;display:flex;flex-direction:column;align-items:stretch;gap:2px}
.bt-role-card-head{min-width:0;display:flex;align-items:baseline;gap:8px}
.bt-role-card-role,.bt-role-worker-label{font:600 var(--bt-font-body)/var(--bt-line-heading) var(--bt-font)}
.bt-role-card-role{flex:none}
.bt-role-card-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:500 var(--bt-font-body)/var(--bt-line-heading) var(--bt-font)}
.bt-role-card[data-role-card=router] .bt-role-card-title{color:var(--bt-ink-2);font-size:var(--bt-font-small);font-weight:400}
.bt-role-card[data-role-card=worker] .bt-role-card-role:has(+.bt-role-card-title){display:none}
.bt-role-card-status,.bt-role-remaining,.bt-role-worker-label span{overflow-wrap:anywhere;color:var(--bt-ink-2);font:400 var(--bt-font-small)/var(--bt-line-caption) var(--bt-font)}
.bt-role-card[data-state=alert] .bt-role-card-status{color:var(--bt-warn);font-weight:500}
.bt-role-remaining,.bt-role-worker-label{font-variant-numeric:tabular-nums}
.bt-role-cards-head{min-height:44px}
.bt-role-cards-head:not(:has(+.bt-role-branch)) .bt-role-worker-label>span:first-child{display:none}
.bt-role-cards-head:not(:has(+.bt-role-branch)) .bt-role-worker-label>span:last-child{display:block}
.bt-role-cards-head:has(+.bt-role-branch){min-height:32px;padding-block:4px}
.bt-role-cards-head .bt-role-card-mark{width:28px}
.bt-role-cards-head .bt-role-card-mark>svg{width:18px;height:18px;color:var(--bt-ink-2)}
.bt-role-branch{position:relative;min-width:0}
.bt-role-brief-title{padding:4px 8px 4px 12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bt-ink-2);font:500 12px/16px var(--bt-font)}
/* Each elbow meets its parent's avatar axis. Only continued branches draw past the row's midpoint. */
.bt-sidebar-roles[data-layout=wide] .bt-role-cards{padding-inline-start:var(--bt-main-axis)}
.bt-sidebar-roles[data-layout=wide] :is(.bt-role-cards-head,.bt-role-branch){margin-inline-start:28px}
.bt-sidebar-roles[data-layout=wide] :is(.bt-role-cards>.bt-role-card,.bt-role-cards-head,.bt-role-branch>.bt-role-card)::before{content:'';position:absolute;inset-inline-start:0;top:-4px;bottom:50%;width:10px;border-inline-start:1px solid var(--bt-tree-line);border-bottom:1px solid var(--bt-tree-line);border-end-start-radius:var(--bt-radius-input);pointer-events:none}
.bt-sidebar-roles[data-layout=wide] .bt-role-cards>.bt-role-card::after{content:'';position:absolute;inset-inline-start:28px;top:calc(50% + 16px);bottom:0;border-inline-start:1px solid var(--bt-tree-line);pointer-events:none}
.bt-sidebar-roles[data-layout=wide] :is(.bt-role-cards-head:has(+.bt-role-branch),.bt-role-branch:has(+.bt-role-branch)>.bt-role-card,.bt-role-branch>.bt-role-card:not(:last-child))::after{content:'';position:absolute;inset-inline-start:0;top:calc(50% - 8px);bottom:0;border-inline-start:1px solid var(--bt-tree-line);pointer-events:none}
.bt-sidebar-roles[data-layout=wide] .bt-role-brief-title{margin-top:-4px;padding-top:8px;border-inline-start:1px solid var(--bt-tree-line)}
.bt-sidebar-roles[data-layout=wide] .bt-role-branch>.bt-role-card:not(:first-child)::before{top:0}
.bt-sidebar-roles[data-layout=wide] .bt-role-card:is([aria-current],:hover,:focus-visible)::before{border-color:var(--bt-accent)}
.bt-sidebar-roles[data-layout=wide] .bt-role-card[data-state=alert]:not([aria-current],:hover,:focus-visible)::before{border-color:var(--bt-warn)}
.bt-role-card-unread,.bt-role-card-history-unread{flex:none;width:6px;height:6px;border-radius:var(--bt-radius-round);corner-shape:round;background:var(--bt-accent)}
.bt-role-card-unread{position:absolute;inset-block-start:8px;inset-inline-end:4px}
.bt-role-card-history{margin-top:4px;min-width:0}
.bt-role-card-history-summary{display:flex;align-items:center;gap:8px;min-height:36px;box-sizing:border-box;padding:4px 8px;border-radius:var(--bt-radius-row);color:var(--bt-ink-2);font:500 13px/18px var(--bt-font);font-variant-numeric:tabular-nums;cursor:pointer;list-style:none}
.bt-role-card-history-summary::-webkit-details-marker{display:none}
.bt-role-card-history-summary svg{width:16px;height:16px;flex:none}
.bt-role-card-history[open] .bt-role-card-history-summary svg{rotate:90deg}
.bt-role-card-history-list{display:flex;flex-direction:column;gap:4px;padding-block-start:4px}
.bt-product-side.bt-rail .bt-role-cards{padding:0;align-items:center}
.bt-product-side.bt-rail .bt-role-branch{max-width:100%}
.bt-product-side.bt-rail .bt-role-card-history{width:44px}
.bt-product-side.bt-rail .bt-role-card-history-summary{width:44px;min-height:32px;justify-content:center;padding:0;gap:4px}
.bt-product-side.bt-rail .bt-role-card{width:44px;height:44px;min-height:44px;padding:0;justify-content:center}
.bt-product-side.bt-rail :is(.bt-role-branch>.bt-role-card,.bt-role-cards>.bt-role-card)::before{content:'';position:absolute;top:-4px;bottom:calc(50% + 16px);border-inline-start:1px solid var(--bt-tree-line);pointer-events:none}
.bt-product-side.bt-rail :is(.bt-role-card:has(+.bt-role-branch),.bt-role-branch:has(+.bt-role-branch)>.bt-role-card,.bt-role-branch>.bt-role-card:not(:last-child))::after{content:'';position:absolute;top:calc(50% + 16px);bottom:0;border-inline-start:1px solid var(--bt-tree-line);pointer-events:none}
.bt-product-side.bt-rail .bt-role-card-unread{top:2px;right:2px}
@media (prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-role-cards :is(.bt-role-card,.bt-role-card-history-summary,.bt-context-shortcut>button){transition:background-color var(--bt-duration-fast) var(--bt-ease-out),color var(--bt-duration-fast) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-role-card::before{transition:border-color var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-role-card-history-summary svg{transition:rotate var(--bt-duration-base) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) .bt-role-card-history[open] .bt-role-card-history-list{animation:bt-role-reveal var(--bt-duration-enter) var(--bt-ease-out)}
}
@keyframes bt-role-reveal{from{opacity:0;translate:0 -4px}}
`
