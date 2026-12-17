import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { BotMark } from './mark.js'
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
      'data-card-id': card.id,
      'aria-label': label,
      'aria-current': selectedId === card.id ? 'page' : undefined,
      title: label,
      onFocus: event => { focused.current = event.currentTarget },
      onBlur: () => { focused.current = null },
      onClick: () => open(card),
    }, h('span', { className: 'bt-role-card-mark' },
      h(BotMark, { bot: { id: card.id, color: isRouter ? 'cyan' : undefined }, size: wide ? isRouter ? 36 : 28 : 24, state })),
    wide ? h('span', { className: 'bt-role-card-copy' },
      h('span', { className: 'bt-role-card-head' },
        h('span', { className: 'bt-role-card-role' }, roleName(card.role)),
        card.title ? h('strong', { className: 'bt-role-card-title' }, card.title) : null),
      h('span', { className: 'bt-role-card-status' }, status),
      context ? h('span', { className: 'bt-role-remaining' }, h(RoleContextMeter, { remaining })) : null) : null,
    unread ? h('span', { className: 'bt-role-card-unread', 'data-role-card-unread': '', 'aria-label': t('Unread activity') }) : null)
  }
  const historyUnread = history.some(card => !readCardIds.current.has(card.id))
  const groups = new Map()
  for (const worker of workers) {
    if (!groups.has(worker.workBriefId)) groups.set(worker.workBriefId, [])
    groups.get(worker.workBriefId).push(worker)
  }
  return h('section', { ref: list, className: 'bt-role-cards', 'aria-label': t('Execution process'), onKeyDown: roleNavigationKeyDown },
    navigation ? h('div', { className: 'bt-context-observer' }, h('button', { type: 'button', className: 'bt-soft',
      'aria-label': t('Context by role'), title: t('Context by role'), 'aria-current': selectedId === 'context' ? 'page' : undefined,
      onClick: () => onOpen({ role: 'context', id: 'context' }) }, wide ? t('Context by role') : '◫'))
      : h(ContextObserver, { call, instanceId, conversationId, wide }),
    renderCard(router),
    wide ? h('div', { className: 'bt-role-cards-head' }, roleName('worker'),
      h('span', { 'aria-hidden': true }, ' · '), h('span', null, workers.length || t('No active work'))) : null,
    [...groups].map(([id, rows]) => h('div', { key: id ?? 'legacy', className: 'bt-role-branch',
      role: 'group', 'data-role-brief': id, 'aria-label': rows[0].briefTitle || roleName('worker') },
    wide && rows[0].briefTitle ? h('div', { className: 'bt-role-brief-title', title: rows[0].briefTitle }, rows[0].briefTitle) : null,
    rows.map(card => renderCard(card)))),
    history.length ? h('details', {
      ref: historyGroup, className: 'bt-role-card-history',
      onToggle: event => {
        if (event.currentTarget.open) markRead(history.map(card => card.id))
      },
    }, h('summary', { className: 'bt-role-card-history-summary', 'aria-label': `${t('Ended')} (${history.length})` },
      h('span', null, wide ? `${t('Ended')} · ${history.length}` : String(history.length)),
      historyUnread ? h('span', { className: 'bt-role-card-history-unread', 'aria-label': t('Unread activity') }) : null),
    h('div', { className: 'bt-role-card-history-list' }, history.map(card => renderCard(card, true)))) : null)
}

export const ROLE_CARDS_CSS = `
${CONTEXT_OBSERVER_CSS}
.bt-role-cards{display:flex;flex-direction:column;gap:4px;padding:2px 4px 4px}
.bt-role-cards .bt-context-observer>button{padding:4px 8px;background:transparent;font:500 12px/16px var(--bt-font);color:var(--bt-ink-2)}
.bt-role-cards .bt-context-observer>button:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-role-cards-head{display:flex;align-items:baseline;gap:4px;padding:8px 8px 4px;color:var(--bt-ink);font:600 13px/18px var(--bt-font);text-transform:none}
.bt-role-cards-head span{min-width:0;overflow-wrap:anywhere;color:var(--bt-ink-2);font-weight:400;font-variant-numeric:tabular-nums}
.bt-role-branch{min-width:0;margin-inline-start:12px;padding-inline-start:8px;border-inline-start:1px solid var(--bt-line-2)}
.bt-role-brief-title{padding:2px 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bt-ink-2);font:500 12px/16px var(--bt-font)}
.bt-role-branch .bt-role-card::before{content:'';position:absolute;inset-inline-start:-9px;width:8px;border-top:1px solid var(--bt-line-2)}
.bt-role-card{position:relative;display:flex;align-items:center;gap:8px;width:100%;min-height:48px;box-sizing:border-box;padding:6px 8px;border:1px solid transparent;border-radius:10px;background:transparent;color:var(--bt-ink);font:inherit;text-align:start;cursor:pointer}
.bt-role-card:hover,.bt-role-card:focus-visible{background:var(--bt-hover)}
.bt-role-card[aria-current=page]{border-color:var(--bt-line);background:var(--bt-active)}
.bt-role-card[aria-current=page] .bt-role-card-title{font-weight:600}
.bt-product-side .bt-role-card:focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:-2px}
.bt-role-card-mark{flex:none;display:flex;align-items:center;justify-content:center}
.bt-role-card-copy{min-width:0;flex:1;display:flex;flex-direction:column}
.bt-role-card-head{min-width:0;display:flex;align-items:baseline;gap:6px}
.bt-role-card-role{flex:none;color:var(--bt-ink-2);font-size:12px;line-height:16px}
[data-role-card=router] .bt-role-card-role{color:var(--bt-ink);font:600 14px/20px var(--bt-font)}
.bt-role-card-title{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:18px;font-weight:500}
.bt-role-card-status,.bt-role-remaining{overflow-wrap:anywhere;color:var(--bt-ink-2);font:400 12px/16px var(--bt-font)}
.bt-role-remaining{font-variant-numeric:tabular-nums}
.bt-role-card-unread,.bt-role-card-history-unread{width:6px;height:6px;border-radius:50%;corner-shape:round;background:var(--bt-accent)}
.bt-role-card-unread{position:absolute;top:6px;right:6px}
.bt-role-card-history{margin-top:2px}
.bt-role-card-history-summary{display:flex;align-items:center;gap:6px;min-height:32px;padding:4px 8px;border-radius:10px;color:var(--bt-ink-2);font-size:13px;line-height:18px;cursor:pointer}
.bt-role-card-history-summary:hover,.bt-role-card-history-summary:focus-visible{background:var(--bt-hover);color:var(--bt-ink)}
.bt-role-card-history-summary::before{content:'';width:6px;height:6px;border-inline-end:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg)}
.bt-role-card-history[open] .bt-role-card-history-summary::before{transform:rotate(45deg)}
.bt-role-card-history-summary:focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:-2px}
.bt-role-card-history-list{display:flex;flex-direction:column;gap:4px;padding-top:4px}
.bt-product-side.bt-rail .bt-role-cards{padding:0;align-items:center;gap:4px}
.bt-product-side.bt-rail .bt-role-branch{max-width:100%;margin:0;padding:0;border:0}
.bt-product-side.bt-rail .bt-role-branch .bt-role-card::before{display:none}
.bt-product-side.bt-rail .bt-role-card-history{width:44px}
.bt-product-side.bt-rail .bt-role-card-history-summary{width:44px;min-height:32px;justify-content:center;padding:0}
.bt-product-side.bt-rail .bt-role-card{width:44px;height:44px;min-height:44px;padding:0;justify-content:center}
.bt-product-side.bt-rail .bt-role-card-unread{top:2px;right:2px}
`
