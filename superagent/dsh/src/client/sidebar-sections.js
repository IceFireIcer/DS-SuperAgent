import { createElement as h, useId, useLayoutEffect, useRef, useState } from 'react'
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

export function SidebarSections({ wide, scope, positions, conversations, children }) {
  const rolesId = useId()
  const roles = useRef(null)
  const chats = useRef(null)
  const [share, setShare] = useState(readShare)
  const drag = useRef(null)
  const mode = wide ? 'wide' : 'rail'

  // A drawer can unmount both outlets while a settings page has focus.
  useLayoutEffect(() => {
    const saved = positions[mode]
    const roleList = roles.current
    const chatList = chats.current
    roleList.scrollTop = saved && saved.scope === scope ? saved.roles : 0
    if (chatList) chatList.scrollTop = saved && saved.scope === scope ? saved.chats : 0
    return () => {
      positions[mode] = { scope, roles: roleList.scrollTop, chats: chatList?.scrollTop ?? 0 }
      drag.current = null
    }
  }, [positions, mode, scope])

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

  return h('div', { className: 'bt-sidebar-sections', style: conversations ? {
    gridTemplateRows: `minmax(min(40px, 42%), ${share}fr) 12px minmax(min(34px, 36%), ${100 - share}fr)`,
  } : undefined },
  h('div', { ref: roles, id: rolesId, className: 'bt-sidebar-roles' }, children),
  conversations ? h('div', { role: 'separator', tabIndex: 0, className: 'bt-sidebar-split',
    'aria-label': t('Resize roles and conversations'), title: t('Resize roles and conversations'),
    'aria-controls': rolesId, 'aria-orientation': 'horizontal', 'aria-valuemin': minShare, 'aria-valuemax': maxShare,
    'aria-valuenow': share, onKeyDown, onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish,
    onLostPointerCapture: finish, onDoubleClick: () => change(defaultShare) }) : null,
  conversations ? h('div', { ref: chats, className: 'bt-sidebar-conversations' }, conversations) : null)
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
.bt-sidebar-tools .bt-host-connection{flex:0 1 auto;margin-inline-end:auto;justify-content:flex-start}
.bt-host-connection span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-sidebar-directory+.bt-host-connection span{display:none}
.bt-product-side.bt-rail .bt-host-connection{margin-inline-end:0}
.bt-menu.bt-host-menu{z-index:1000;min-width:0;overflow:auto;overscroll-behavior:contain}
@media (min-width:360px){.bt-menu.bt-host-menu[data-rail]{margin-inline-start:44px}}
.bt-host-menu [role=status]{padding:6px 8px;color:var(--bt-ink-2);font:500 12px/18px var(--bt-font);overflow-wrap:anywhere}
.bt-menu.bt-host-menu button{min-height:34px;gap:8px;overflow-wrap:anywhere}
.bt-host-menu button:focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:-2px}
.bt-sidebar-directory .bt-model-trigger{width:100%;justify-content:space-between;background:transparent}
.bt-sidebar-directory .bt-model-trigger:hover,.bt-sidebar-directory .bt-model-trigger[aria-expanded=true]{background:var(--bt-hover)}
.bt-sidebar-directory>.bt-main-error{position:absolute;top:100%;left:0;z-index:59;width:max-content;max-width:min(240px,calc(100vw - 24px));margin:4px 0 0;padding:6px 8px;border-radius:var(--bt-radius-input);background:var(--bt-card);box-shadow:var(--bt-glass-shadow);overflow-wrap:anywhere}
.bt-sidebar-action{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;gap:8px;min-width:32px;height:32px;padding:0 6px;border:0;border-radius:8px;background:transparent;color:var(--bt-ink);font:500 13px/18px var(--bt-font);cursor:pointer;touch-action:manipulation;transition:background-color .12s ease}
.bt-sidebar-action svg{flex:none}
.bt-sidebar-action:hover,.bt-sidebar-action[aria-expanded=true]{background:var(--bt-hover)}
.bt-sidebar-action:active{background:var(--bt-active)}
.bt-sidebar-action:disabled{opacity:.5;cursor:progress}
.bt-sidebar-sections{display:grid;grid-template-rows:minmax(0,1fr);grid-template-columns:minmax(0,1fr);min-height:0;min-width:0;flex:1;align-self:stretch}
.bt-sidebar-roles,.bt-sidebar-conversations{min-height:0;min-width:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:thin;padding-block:4px;box-sizing:border-box}
.bt-sidebar-split{display:grid;place-items:center;cursor:row-resize;touch-action:none;user-select:none;border-radius:4px}
.bt-sidebar-split::before,.bt-sidebar-split::after{content:'';grid-area:1/1;border-radius:4px;background:var(--bt-line)}
.bt-sidebar-split::before{height:1px;width:100%}
.bt-sidebar-split::after{height:4px;width:32px;background:var(--bt-ink-3)}
.bt-sidebar-split:is(:hover,:active,:focus-visible)::after{background:var(--bt-accent)}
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
`
