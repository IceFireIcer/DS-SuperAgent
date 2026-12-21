import { createElement as h, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ChatsIcon, ChevronDownIcon } from './icons.js'
import { t } from './i18n.js'

const shareKey = 'ds-superagent:sidebar-role-share'
const defaultShare = 45
const minShare = 20
const maxShare = 80
const clamp = share => Math.max(minShare, Math.min(maxShare, Math.round(share)))

function readShare() {
  try {
    const saved = Number(window.localStorage.getItem(shareKey))
    if (saved >= minShare && saved <= maxShare) return clamp(saved)
  } catch { /* Storage can be disabled in an embedded web view. */ }
  return defaultShare
}

function rememberShare(share) {
  try { window.localStorage.setItem(shareKey, String(share)) } catch { /* Keep the in-window value. */ }
}

export function SidebarSections({ wide, scope, positions, unread, conversations, children }) {
  const rolesId = useId()
  const conversationsId = useId()
  const roles = useRef(null)
  const chats = useRef(null)
  const toggle = useRef(null)
  const [share, setShare] = useState(readShare)
  const [expanded, setExpanded] = useState(() => Boolean(positions[wide ? 'wide' : 'rail']?.drawerOpen))
  const [focusList, setFocusList] = useState(false)
  const expandedRef = useRef(expanded)
  const drag = useRef(null)
  const mode = wide ? 'wide' : 'rail'
  const hasConversations = wide && Boolean(conversations)
  expandedRef.current = expanded

  // A drawer can unmount both outlets while a settings page has focus.
  useLayoutEffect(() => {
    const saved = positions[mode]
    const roleList = roles.current
    const chatList = chats.current
    roleList.scrollTop = saved && saved.scope === scope ? saved.roles : 0
    if (chatList) chatList.scrollTop = saved && saved.scope === scope ? saved.chats : 0
    return () => {
      positions[mode] = { scope, roles: roleList.scrollTop, chats: chatList?.scrollTop ?? 0, drawerOpen: expandedRef.current }
      drag.current = null
    }
  }, [positions, mode, scope])

  useLayoutEffect(() => {
    if (!focusList || !expanded) return
    setFocusList(false)
    const target = chats.current?.querySelector('.bt-conversation-row:not([disabled])') ?? toggle.current
    target?.focus({ preventScroll: true })
  }, [expanded, focusList])

  useEffect(() => {
    if (!hasConversations) return undefined
    const onKeyDown = event => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || !event.shiftKey
        || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'h' || event.keyCode === 229) return
      if (document.querySelector('[aria-modal="true"], [role=menu]:not([inert])')) return
      if (event.target?.closest?.('[contenteditable=true], input, textarea, [role=menu]:not([inert])')) return
      if (event.target?.closest?.('[role=dialog]') && !event.target.closest('.bt-product-side')) return
      event.preventDefault()
      event.stopPropagation()
      setExpanded(true)
      setFocusList(true)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [hasConversations])

  const change = value => {
    const next = clamp(value)
    setShare(next)
    rememberShare(next)
  }
  const onKeyDown = event => {
    const values = { ArrowUp: share - 5, ArrowDown: share + 5, Home: minShare, End: maxShare, Enter: defaultShare }
    if (!Object.hasOwn(values, event.key)) return
    event.preventDefault()
    change(values[event.key])
  }
  const onPointerDown = event => {
    if (event.button !== 0 || !event.isPrimary) return
    const handle = event.currentTarget
    const available = handle.parentElement.clientHeight - handle.offsetHeight
    if (available <= 0) return
    handle.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, y: event.clientY, share, available, next: share }
  }
  const onPointerMove = event => {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    start.next = clamp(start.share + (event.clientY - start.y) * 100 / start.available)
    setShare(start.next)
  }
  const finish = event => {
    if (!drag.current || drag.current.id !== event.pointerId) return
    if (event.type === 'pointercancel') setShare(drag.current.share)
    else rememberShare(drag.current.next)
    drag.current = null
  }
  const toggleDrawer = () => setExpanded(value => {
    expandedRef.current = !value
    return !value
  })
  const rows = hasConversations && expanded
    ? `minmax(min(40px, 42%), ${share}fr) 12px minmax(min(34px, 36%), ${100 - share}fr)`
    : hasConversations ? 'minmax(0,1fr) auto' : undefined

  return h('div', { className: 'bt-sidebar-sections', style: conversations ? {
    gridTemplateRows: rows,
  } : undefined },
  h('div', { ref: roles, id: rolesId, className: 'bt-sidebar-roles', 'data-layout': mode }, children),
  hasConversations && expanded ? h('div', { role: 'separator', tabIndex: 0, className: 'bt-sidebar-split',
    'aria-label': t('Resize roles and conversations'), title: t('Resize roles and conversations'),
    'aria-controls': rolesId, 'aria-orientation': 'horizontal', 'aria-valuemin': minShare, 'aria-valuemax': maxShare,
    'aria-valuenow': share, onKeyDown, onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish,
    onLostPointerCapture: finish, onDoubleClick: () => change(defaultShare) }) : null,
  hasConversations ? h('div', { className: 'bt-sidebar-conversation-drawer', 'data-open': expanded || undefined },
    h('button', { ref: toggle, type: 'button', className: 'bt-sidebar-action bt-sidebar-conversation-toggle',
      'data-sidebar-conversations-toggle': true, 'aria-label': t('Conversations'), 'aria-expanded': expanded,
      'aria-controls': conversationsId, 'aria-keyshortcuts': 'Control+Shift+H Meta+Shift+H',
      title: t('Conversations'), onClick: toggleDrawer },
    h(ChatsIcon), h('span', { className: 'bt-sidebar-conversation-label' }, t('Conversations')),
    unread ? h('span', { className: 'bt-sidebar-conversation-unread', role: 'img', 'aria-label': t('Unread activity') }) : null,
    h(ChevronDownIcon)),
    h('div', { ref: chats, id: conversationsId, className: 'bt-sidebar-conversations', hidden: !expanded }, conversations)) : null)
}

export const SIDEBAR_CSS = `
.bt-product-brand-name{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;font-size:14px}
/* The workspace outlet normally grows to its content inside a scrolling grid.
   Let this product's two panes own that remaining height instead. */
[data-slot="sidebar"]:has(.bt-product-side) :has(>[data-slot="sidebar.session.action"]),
[data-slot="sidebar"]:has(.bt-product-side) nav:has([data-slot="sidebar.panellist"]){display:none}
[data-sidebar-scrollport]:has(.bt-product-side){display:flex;flex-direction:column;margin-inline:0}
[data-sidebar-scrollport]>:has(>[data-slot="sidebar.workspaces"]>.bt-product-side){flex:1;min-height:0}
.bt-side.bt-product-side{height:100%;width:100%;box-sizing:border-box;min-width:0;padding:0 var(--dsh-sidebar-inline-padding,8px);gap:4px}
.bt-sidebar-tools{display:flex;flex:none;align-items:center;justify-content:flex-end;gap:4px;min-width:0;padding-block:4px}
.bt-sidebar-directory{position:relative;min-width:0;flex:1}
.bt-product-side:not(.bt-rail) .bt-sidebar-tools{flex-wrap:wrap}
.bt-product-side:not(.bt-rail) .bt-sidebar-new{order:1;flex-basis:100%;justify-content:flex-start;color:var(--bt-accent-text);background:var(--bt-accent-soft,var(--bt-active))}
.bt-product-side:not(.bt-rail) .bt-sidebar-new:hover{background:var(--bt-hover)}
.bt-sidebar-tools .bt-host-connection{flex:0 1 auto;margin-inline-end:auto;justify-content:flex-start}
.bt-host-connection span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-sidebar-directory~.bt-host-connection span{display:none}
.bt-product-side.bt-rail .bt-host-connection{margin-inline-end:0}
.bt-menu.bt-host-menu{z-index:1000;min-width:0;overflow:auto;overscroll-behavior:contain}
@media (min-width:360px){.bt-menu.bt-host-menu[data-rail]{margin-inline-start:44px}}
.bt-host-menu [role=status]{padding:6px 8px;color:var(--bt-ink-2);font:500 12px/18px var(--bt-font);overflow-wrap:anywhere}
.bt-menu.bt-host-menu button{min-height:34px;gap:8px;overflow-wrap:anywhere}
.bt-host-menu button:focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:-2px}
.bt-sidebar-directory .bt-model-trigger{width:100%;justify-content:space-between;background:transparent}
.bt-sidebar-directory .bt-model-trigger:hover,.bt-sidebar-directory .bt-model-trigger[aria-expanded=true]{background:var(--bt-hover)}
.bt-sidebar-directory>.bt-main-error{position:absolute;top:100%;left:0;z-index:59;width:max-content;max-width:min(240px,calc(100vw - 24px));margin:4px 0 0;padding:6px 8px;border-radius:var(--bt-radius-input);background:var(--bt-card);box-shadow:var(--bt-glass-shadow);overflow-wrap:anywhere}
.bt-sidebar-action{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;gap:8px;min-width:32px;height:32px;padding:0 8px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:var(--bt-ink-2);font:500 13px/18px var(--bt-font);cursor:pointer;touch-action:manipulation;transition:background-color var(--bt-duration-fast) var(--bt-ease-out),color var(--bt-duration-fast) var(--bt-ease-out)}
.bt-sidebar-action svg{width:16px;height:16px;flex:none}
.bt-sidebar-action:hover,.bt-sidebar-action[aria-expanded=true]{background:var(--bt-surface-hover,var(--bt-hover));color:var(--bt-ink)}
.bt-sidebar-action:active{background:var(--bt-accent-soft,var(--bt-active))}
.bt-sidebar-action:disabled{opacity:.5;cursor:progress}
.bt-sidebar-sections{display:grid;grid-template-rows:minmax(0,1fr);grid-template-columns:minmax(0,1fr);min-height:0;min-width:0;flex:1;align-self:stretch}
.bt-sidebar-roles,.bt-sidebar-conversations{min-height:0;min-width:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:thin;padding-block:4px;scroll-padding-block:8px;box-sizing:border-box}
.bt-sidebar-conversation-drawer{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden}
.bt-sidebar-conversation-toggle{width:100%;justify-content:flex-start;text-align:start}
.bt-sidebar-conversation-toggle .bt-sidebar-conversation-label{min-width:0;margin-inline-end:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-sidebar-conversation-toggle>svg:last-child{rotate:180deg}
.bt-sidebar-conversation-toggle[aria-expanded=true]>svg:last-child{rotate:0deg}
.bt-sidebar-conversation-toggle .bt-sidebar-conversation-unread{flex:none;width:7px;height:7px;margin-inline:8px 4px;border-radius:var(--bt-radius-round);background:var(--bt-accent)}
.bt-sidebar-conversation-toggle .bt-sidebar-conversation-unread[role=img]{font-size:0}
.bt-sidebar-conversation-drawer[data-open] .bt-sidebar-conversations{flex:1}
.bt-sidebar-roles{--bt-main-axis:32px;--bt-tree-line:color-mix(in srgb,var(--bt-ink-3) 36%,transparent);position:relative}
.bt-sidebar-roles .bt-main-role{position:relative}
.bt-sidebar-roles[data-layout=wide] .bt-main-role:has(+.bt-role-cards)>.bt-tile::after{content:'';pointer-events:none;position:absolute;inset-inline-start:var(--bt-main-axis);top:calc(50% + 24px);bottom:0;border-inline-start:1px solid var(--bt-tree-line)}
.bt-sidebar-roles[data-layout=wide] .bt-main-role:has(+.bt-role-cards)>.bt-main-decisions{position:relative}
.bt-sidebar-roles[data-layout=wide] .bt-main-role:has(+.bt-role-cards)>.bt-main-decisions::before{content:'';pointer-events:none;position:absolute;inset-inline-start:calc(var(--bt-main-axis) - 60px);inset-block:0;border-inline-start:1px solid var(--bt-tree-line)}
.bt-product-side .bt-sidebar-roles .bt-main-role .bt-tile{box-sizing:border-box;min-height:64px;gap:12px;padding:8px;border-radius:var(--bt-radius-row);text-align:start}
.bt-main-role .bt-tile>.bt-mark{max-width:48px;max-height:48px}
.bt-sidebar-roles .bt-main-role .bt-tile-name{font:600 16px/22px var(--bt-font);max-width:100%}
.bt-sidebar-roles .bt-main-role-action{font:400 12px/16px var(--bt-font);overflow-wrap:anywhere}
.bt-main-role:has(.bt-mark:is([data-state=idle],[data-state=alert])) .bt-main-role-action{display:none}
.bt-sidebar-roles .bt-main-role [data-role-card]:hover{background:var(--bt-surface-hover,var(--bt-hover))}
.bt-sidebar-roles .bt-main-role [aria-current=page]{background:var(--bt-accent-soft,var(--bt-active))}
.bt-main-role [aria-current=page] .bt-tile-name{color:var(--bt-accent-text)}
.bt-sidebar-roles .bt-main-role .bt-dot{inset:8px auto auto 48px;width:6px;height:6px}
.bt-sidebar-roles[data-layout=wide] .bt-main-role:has(+.bt-role-cards>.bt-context-shortcut) .bt-tile{padding-inline-end:48px}
.bt-sidebar-roles[data-layout=wide] .bt-main-role+.bt-role-cards>.bt-context-shortcut{position:absolute;inset-block-start:20px;inset-inline-end:8px;z-index:1}
.bt-sidebar-roles[data-layout=wide] :is(.bt-main-decisions,.bt-role-activity){display:block;max-width:calc(100% - 60px);margin:0;margin-inline-start:60px;padding:4px 8px;text-align:start;border-radius:var(--bt-radius-input);background:transparent;font:500 13px/18px var(--bt-font)}
.bt-sidebar-roles[data-layout=wide] :is(.bt-main-decisions,.bt-role-activity):hover{background:var(--bt-accent-soft,var(--bt-active))}
.bt-sidebar-roles .bt-role-remaining:has([data-kind=unavailable]){display:none}
.bt-sidebar-roles .bt-role-meter{gap:4px}
.bt-sidebar-roles .bt-role-meter:has([role=meter]){grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px}
.bt-sidebar-roles .bt-role-meter-line:has(b)>span{display:none}
.bt-sidebar-roles .bt-role-meter-line b{font-weight:500;color:var(--bt-ink-2)}
.bt-sidebar-roles .bt-role-meter-track[role=meter]{grid-area:1/1;height:4px;background:var(--bt-line-2)}
.bt-sidebar-roles .bt-role-meter-track::after{display:none}
.bt-sidebar-roles .bt-role-meter[data-kind=actual] .bt-role-meter-track>span{background:color-mix(in srgb,var(--bt-accent) 68%,var(--bt-sidebar))}
.bt-sidebar-split{display:grid;place-items:center;cursor:row-resize;touch-action:none;user-select:none;border-radius:var(--bt-radius-input)}
.bt-sidebar-split::before,.bt-sidebar-split::after{content:'';grid-area:1/1;background:var(--bt-line)}
.bt-sidebar-split::before{height:1px;width:100%}
.bt-sidebar-split::after{height:3px;width:32px;border-radius:var(--bt-radius-round);background:var(--bt-control-edge,var(--bt-ink-3))}
.bt-sidebar-split:is(:hover,:active,:focus-visible)::after{background:var(--bt-accent);scale:1.25 1}
.bt-product-footer{display:flex;align-items:center;justify-content:space-evenly;flex:none;box-sizing:border-box;min-width:0;width:100%;height:52px;padding:8px;gap:4px;border-top:1px solid var(--bt-line);color:var(--bt-ink);container-type:inline-size}
.bt-product-footer .bt-sidebar-action{flex:1;height:34px}
.bt-product-footer[data-rail]{min-width:32px;flex-direction:column;height:auto;padding:4px 0}
.bt-product-footer[data-rail] .bt-sidebar-action{flex:none;height:32px}
@container (width < 216px){.bt-product-footer .bt-sidebar-action span{display:none}}
:is(.bt-product-footer,.bt-product-side) .bt-sidebar-action:focus-visible,.bt-sidebar-split:focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:-2px}
.bt-product-side .bt-tile-wrap{padding:4px 0 8px}
.bt-product-side .bt-tile,.bt-product-side .bt-row{position:relative}
.bt-product-side.bt-rail{padding-inline:0}
.bt-product-side.bt-rail .bt-sidebar-tools{flex-direction:column}
.bt-product-side.bt-rail .bt-row{width:100%;height:44px;min-height:44px}
.bt-product-side.bt-rail :is(.bt-role-card,.bt-context-observer,.bt-context-observer>button,.bt-role-card-history,.bt-role-card-history-summary){max-width:100%}
.bt-product-side.bt-rail .bt-sidebar-roles{scrollbar-width:none}
.bt-product-side.bt-rail .bt-context-observer>button{padding-inline:0}
.bt-product-side.bt-rail .bt-folder-trigger{width:32px;height:32px}
.bt-product-side.bt-rail .bt-row>.bt-mark::before{inset:0}
.bt-product-side.bt-rail .bt-main-role .bt-row{justify-content:center;padding:0}
.bt-product-side.bt-rail .bt-main-role .bt-dot{inset:4px 4px auto auto}
.bt-product-side.bt-rail .bt-role-cards .bt-context-shortcut>button{justify-content:center;width:44px}
.bt-product-side.bt-rail .bt-role-card:focus-visible{outline-offset:-2px}
@media (max-height:520px){
  .bt-product-side .bt-tile{width:100%;flex-direction:row;gap:8px;padding:4px 8px}
  .bt-product-side .bt-tile>.bt-mark{max-width:32px;max-height:32px}
  .bt-product-side .bt-tile-wrap{padding:0 0 4px}
}
@media (max-height:360px){
  [data-slot="sidebar"]>:has(.bt-product-side)>:has(.bt-product-brand-name){height:32px;padding-block:0}
  .bt-sidebar-tools,.bt-sidebar-roles,.bt-sidebar-conversations{padding-block:0}
  .bt-sidebar-directory .bt-model-provider{display:none}
  .bt-sidebar-roles .bt-role-cards{padding-block:0}
  .bt-sidebar-roles .bt-role-card{min-height:40px;padding-block:3px}
}
.bt-sidebar-conversations{padding-bottom:12px;scroll-padding-bottom:12px}
body[data-bt-motion=quiet] .bt-sidebar-action{transition:none}
@media (prefers-reduced-motion:reduce){.bt-sidebar-action{transition:none}}
@media (prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-sidebar-split::after{transition:scale var(--bt-duration-base) var(--bt-ease-spring),background-color var(--bt-duration-fast) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-sidebar-roles :is(.bt-role-card-mark,.bt-main-role .bt-mark){transition:scale var(--bt-duration-base) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) .bt-sidebar-roles [data-role-card]:is(:hover,:focus-visible)>:is(.bt-role-card-mark,.bt-mark){scale:1.06}
  body:not([data-bt-motion=quiet]) .bt-sidebar-roles .bt-role-meter-track>span{transition:width var(--bt-duration-base) var(--bt-ease-out)}
}
`
