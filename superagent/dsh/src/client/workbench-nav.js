import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { ConversationActions } from './conversation-actions.js'
import { ConversationForkAction } from './conversation-fork.js'
import { RenameField } from './conversation-nav.js'
import { ChatsIcon, ClockIcon, DotsIcon, FolderIcon, GaugeIcon, PeopleIcon, PencilIcon, PinIcon, PlusIcon } from './icons.js'
import { t } from './i18n.js'
import { spring, SPRING_SHAPE, SPRING_TAP } from './motion.js'

const pinnedKey = 'ds-superagent-pinned-pages'

function readPins() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(pinnedKey))
    return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : []
  } catch { return [] }
}

function navigateByKey(event) {
  if (event.nativeEvent.isComposing || event.defaultPrevented) return
  const buttons = [...event.currentTarget.querySelectorAll('button:enabled')].filter(button => button.getClientRects().length)
  const index = buttons.indexOf(event.target)
  const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: -1 }[event.key]
  if (next === undefined || !buttons.length) return
  event.preventDefault()
  buttons[(next + buttons.length) % buttons.length].focus()
}

function menuRow({ id, name, icon, open, selected, pinned, pin }, close) {
  const label = t(pinned ? 'Unpin {page}' : 'Pin {page}', { page: name })
  return h('div', { key: id, role: 'none' },
    h('button', { type: 'button', role: 'menuitem', 'data-menu-action': id, 'aria-current': selected ? 'page' : undefined,
      onClick: () => { close(); open() } }, icon && h(icon), h('span', null, name)),
    h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': pinned,
      'aria-label': label, title: label, onClick: () => pin(!pinned) }, h(PinIcon)))
}

export function WorkbenchNav(props) {
  const { conversation, current } = props
  // Remounting also aborts any in-flight export when authority or the session changes.
  return h(PageBar, { ...props, key: JSON.stringify([conversation?.key, current]) })
}

function PageHint({ button, page }) {
  const hint = useRef(null)
  useLayoutEffect(() => {
    const place = () => {
      const rect = button.getBoundingClientRect()
      hint.current.style.left = rect.left + rect.width / 2 + 'px'
      hint.current.style.top = rect.bottom + 8 + 'px'
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [button])
  return createPortal(h('div', { ref: hint, className: 'bt-island-hint', role: 'tooltip' },
    page.name, page.status && h('span', null, page.status)), document.body)
}

function NavigationIsland({ entries, activate }) {
  const [interaction, setInteraction] = useState({})
  const { pointer, focus, anchor, tip } = interaction
  const compact = entries.filter(page => page.compact)
  const expanded = Boolean(pointer || focus)
  const visible = expanded ? entries : compact
  const hinted = visible.find(page => page.id === tip?.dataset.page)
  // Keep the first hit in the same screen slot when a button is inserted before it.
  const slot = compact.findIndex(page => page.id === anchor)
  const shift = expanded && slot >= 0
    ? slot - entries.indexOf(compact[slot]) + (entries.length - compact.length) / 2 : 0

  function enter(kind, button) {
    setInteraction(previous => ({ ...previous, [kind]: button, tip: button,
      anchor: previous.pointer || previous.focus ? previous.anchor : kind === 'pointer' ? button.dataset.page : null }))
  }
  return h('div', { className: 'bt-island', 'data-expanded': expanded,
    style: { '--bt-island-shift': shift, '--bt-island-count': entries.length, '--bt-island-scale': visible.length / entries.length },
    onPointerOver: event => enter('pointer', event.target.closest('[data-page]') ?? event.currentTarget),
    onPointerLeave: () => setInteraction(previous => ({ ...previous, pointer: null, tip: previous.focus })),
    onFocus: event => enter('focus', event.target),
    onBlur: event => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setInteraction(previous => ({ ...previous, focus: null, tip: previous.pointer }))
      }
    },
    onKeyDown: navigateByKey,
  }, visible.map(page => h('button', { type: 'button', key: page.id, 'data-page': page.id,
    'aria-label': page.name, 'aria-current': page.selected ? 'page' : undefined,
    'aria-description': page.status || undefined, 'aria-busy': page.busy || undefined,
    'aria-keyshortcuts': page.id === 'main' ? 'Control+l Meta+l' : undefined,
    disabled: !page.open || page.busy, onClick: () => activate(page),
  }, h(page.icon), page.status && h('span', { className: 'bt-island-dot', 'aria-hidden': true }))),
  hinted && h(PageHint, { button: tip, page: hinted }))
}

function PageBar({ actions, current, title, unread, pending, workPending, healthLabel, conversationCreating,
  modalOpen, children, conversation, views }) {
  const [pinned, setPinned] = useState(readPins)
  const [editing, setEditing] = useState(false)
  const menu = useAnchoredMenu({ dismiss: modalOpen, minWidth: 264 })
  const active = current === 'main' ? views?.entries.find(view => view.active) : null
  const currentTitle = title ?? conversation?.title
  const primary = [
    { id: 'main', name: t('Conversation'), icon: ChatsIcon, open: actions.openMain, compact: true,
      status: unread && t('Unread activity') },
    { id: 'collaboration', name: t('Collaboration overview'), icon: PeopleIcon, open: actions.openCollaboration,
      status: pending && t('Needs your decision') },
    { id: 'work', name: t('Work'), icon: FolderIcon, open: actions.openWork, compact: true,
      status: workPending && t('Needs attention') },
    { id: 'health', name: t('Dashboard'), icon: GaugeIcon, open: actions.openHealth, compact: true, status: healthLabel },
    { id: 'new', name: t('New conversation'), icon: PlusIcon, open: actions.createConversation,
      busy: conversationCreating, status: conversationCreating && t('Creating…') },
  ].filter(page => page.id !== 'new' || page.open).map(page => ({ ...page, selected: !active && current === page.id }))
  const pages = [
    { id: 'activity', name: t('Activity'), icon: ClockIcon, open: actions.openActivity },
    primary.find(page => page.id === 'health'),
  ].filter(page => typeof page.open === 'function').map(page => ({ ...page,
    selected: current === page.id, pinned: pinned.includes(page.id), pin: enabled => {
      const next = enabled ? [...pinned, page.id] : pinned.filter(id => id !== page.id)
      setPinned(next)
      try { window.localStorage.setItem(pinnedKey, JSON.stringify(next)) } catch { /* Storage can be disabled. */ }
    },
  }))
  const extensions = (views?.entries ?? []).map(view => ({ id: 'view:' + view.id, name: view.label,
    selected: active === view, pinned: view.pinned, open: () => views.onOpen(view.id),
    pin: enabled => views.onPinnedChange(view.id, enabled) }))
  useEffect(() => {
    if (menu.isOpen && menu.shownPlace) menu.menu.current?.querySelector('[role=menuitem]')?.focus({ preventScroll: true })
  }, [menu.isOpen, Boolean(menu.shownPlace)])

  function activate(page) {
    if (menu.isOpen) menu.close()
    page.open()
  }
  function extraButton(page) {
    return h('button', { type: 'button', key: page.id, 'data-page': page.id,
      'aria-label': page.name, title: page.name, 'aria-current': page.selected ? 'page' : undefined,
      className: 'bt-page-extra', onClick: () => activate(page) },
    page.icon && h(page.icon), h('span', null, page.name))
  }
  const popup = menu.shownPlace ? createPortal(h('div', {
    className: 'bt-pages-menu', ref: menu.menu, role: 'menu', 'aria-label': t('More pages'),
    style: menu.shownPlace, inert: !menu.isOpen, 'data-leaving': menu.leaving || undefined,
    onKeyDown: event => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        event.stopPropagation()
        menu.close()
      } else focusMenuItem(event, menu.menu.current)
    },
  },
  h('div', { className: 'bt-pages-menu-group', role: 'group', 'aria-label': t('Workspace pages') },
    pages.map(page => menuRow(page, menu.close))),
  extensions.length ? h('div', { className: 'bt-pages-menu-group', role: 'group', 'aria-label': t('Views') },
    extensions.map(page => menuRow(page, menu.close))) : null,
  conversation ? h('div', { className: 'bt-pages-menu-group', role: 'group', 'aria-label': t('Conversation actions') },
    h(ConversationActions, { item: conversation.item, access: conversation.access, open: menu.isOpen, close: menu.close },
      conversation.onRename ? h('button', { type: 'button', role: 'menuitem', 'data-menu-action': 'rename',
        onClick: () => { menu.close(); setEditing(true) } }, h(PencilIcon), t('Rename')) : null,
      conversation.onFork ? h(ConversationForkAction, { item: conversation.item,
        onFork: conversation.onFork, close: menu.close }) : null)) : null), document.body) : null
  const heading = editing && conversation?.onRename
    ? h(RenameField, { item: conversation.item, onSave: conversation.onRename,
      onCancel: () => { setEditing(false); menu.button.current?.focus() } })
    : currentTitle && h('strong', { className: 'bt-page-title', title: currentTitle }, currentTitle)
  const location = primary.find(page => page.selected && !page.compact)
  const extras = [...pages, ...extensions].filter(page => page.id !== 'health' && (page.selected || page.pinned))
  return h('div', { className: 'bt-workbench-nav', 'data-window-drag': '' },
    h('nav', { className: 'bt-pages', 'aria-label': t('Workspace pages') },
      h('span', { className: 'bt-page-heading' },
        location && h('strong', { className: 'bt-page-location', title: location.name }, location.name), heading),
      h(NavigationIsland, { entries: primary, activate }),
      h('span', { className: 'bt-workbench-tools' }, children,
        extras.map(extraButton)),
      pages.length || extensions.length || conversation ? h('button', { type: 'button', className: 'bt-workbench-more', ref: menu.button,
        'aria-label': t('More pages'), title: t('More pages'), 'aria-haspopup': 'menu', 'aria-expanded': menu.isOpen,
        onClick: menu.isOpen ? menu.close : menu.open,
        onKeyDown: event => {
          if (event.key === 'ArrowDown' && !event.nativeEvent.isComposing) { event.preventDefault(); menu.open() }
        } }, h(DotsIcon)) : null),
    popup)
}

export const WORKBENCH_CSS = `
.bt-workbench-panel{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;box-sizing:border-box;font:var(--bt-font-body)/1.5 var(--bt-font);color:var(--bt-ink);background:var(--bt-main)}
.bt-workbench-panel>:is(.bt-main-conversation,.bt-observation){height:auto;flex:1;min-height:0}
.bt-workbench-nav{display:flex;align-items:center;gap:16px;box-sizing:border-box;min-width:0;max-width:100%;font:var(--bt-font-body)/var(--bt-line-heading) var(--bt-font);color:var(--bt-ink);flex:none}
.bt-workbench-panel>.bt-workbench-nav{min-height:54px;padding:8px 18px 8px max(18px,var(--dsh-frame-leading-clearance,0px));border-bottom:1px solid var(--bt-line);background:var(--bt-main)}
.bt-workbench-panel>:not(.bt-workbench-nav,.bt-collab-nav){animation:bt-surface-enter var(--bt-duration-enter) var(--bt-ease-out)}
.bt-pages{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:12px;min-width:0;flex:1;width:100%}
.bt-pages button,.bt-pages-menu button{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:7px;min-height:35px;min-width:34px;max-width:100%;padding:6px 11px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:var(--bt-ink-2);font:inherit;font-weight:500;cursor:pointer;-webkit-app-region:no-drag;transition:background-color var(--bt-duration-fast),color var(--bt-duration-fast),scale var(--bt-duration-base) var(--bt-ease-spring)}
.bt-pages button>svg,.bt-pages-menu button>svg{width:17px;height:17px;flex:none;transition:translate var(--bt-duration-base) var(--bt-ease-spring)}
@media(prefers-reduced-motion:no-preference){body:not([data-bt-motion=quiet]) .bt-pages button:hover>svg{translate:0 -1px}}
.bt-pages button[aria-haspopup=menu]>svg{stroke-width:3;stroke-linecap:round}
.bt-pages button:hover,.bt-pages-menu button:hover,.bt-pages button[aria-expanded=true]{background:var(--bt-hover);color:var(--bt-ink)}
.bt-pages button[aria-current],.bt-pages-menu :is([aria-checked=true],[aria-current]){background:var(--bt-active);color:var(--bt-accent-text);font-weight:600}
.bt-pages button:focus-visible,.bt-pages-menu button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-page-heading,.bt-workbench-tools{display:flex;align-items:center;gap:8px;min-width:0}
.bt-page-title,.bt-page-location,.bt-workbench-tools>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-page-title,.bt-page-location{font-weight:600}
.bt-page-location{flex:0 0 auto;max-width:100%}
.bt-page-location+.bt-page-title{font-weight:400;color:var(--bt-ink-2)}
.bt-page-heading>.bt-conversation-edit{flex:1;min-width:0}
.bt-island{--bt-island-step:40px;--bt-island-offset:calc(var(--bt-island-shift) * var(--bt-island-step));position:relative;isolation:isolate;display:flex;align-items:center;translate:var(--bt-island-offset) 0;margin-inline:abs(var(--bt-island-offset));-webkit-app-region:no-drag}
.bt-island::before{content:'';position:absolute;z-index:-1;pointer-events:none;inset:-2px auto -2px 50%;width:calc(var(--bt-island-count) * var(--bt-island-step) + 8px);translate:-50% 0;scale:var(--bt-island-scale) 1;box-sizing:border-box;border:1px solid var(--bt-line);border-radius:999px;corner-shape:round;background:var(--bt-surface-raised);box-shadow:var(--bt-shadow-sm)}
.bt-pages .bt-island button{position:relative;box-sizing:border-box;width:var(--bt-island-step);height:36px;padding:0;border-radius:999px;corner-shape:round}
.bt-island button>svg{width:19px;height:19px;pointer-events:none}
.bt-island button:disabled{cursor:default;color:var(--bt-ink-3)}
.bt-island button[aria-busy=true]{cursor:progress}
.bt-island-dot{position:absolute;top:4px;right:6px;width:7px;height:7px;border-radius:999px;corner-shape:round;background:var(--bt-accent);box-shadow:0 0 0 1.5px var(--bt-surface-raised);pointer-events:none}
.bt-island :is([data-page=collaboration],[data-page=work]) .bt-island-dot{background:var(--bt-warn)}
.bt-island [data-page=health] .bt-island-dot{background:var(--bt-danger)}
.bt-island-hint{position:fixed;z-index:1000;translate:-50% 0;pointer-events:none;max-width:240px;padding:5px 10px;border-radius:var(--bt-radius-input);background:var(--bt-ink);color:var(--bt-main);box-shadow:var(--bt-shadow-md);font:500 var(--bt-font-small)/1.5 var(--bt-font);text-align:center;overflow-wrap:anywhere}
.bt-island-hint span{display:block;font-weight:400}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-island::before{transition:${spring(SPRING_SHAPE, 'scale')}}
  body:not([data-bt-motion=quiet]) .bt-island :is([data-page=collaboration],[data-page=new])>svg{animation:bt-island-enter ${SPRING_TAP.duration}ms ${SPRING_TAP.easing}}
}
@keyframes bt-island-enter{from{opacity:0;scale:.8}to{opacity:1;scale:1}}
.bt-workbench-tools{grid-column:3;grid-row:1;justify-content:flex-end;gap:4px}
.bt-workbench-tools:has(+.bt-workbench-more){margin-right:46px}
.bt-pages .bt-page-extra{min-width:0;max-width:min(16vw,180px);flex:0 1 auto}
.bt-page-extra span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-workbench-more{grid-column:3;grid-row:1;justify-self:end}
.bt-pages-menu{position:fixed;z-index:1000;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;padding:6px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-card);background:var(--bt-surface-raised);box-shadow:var(--bt-shadow-lg);font:var(--bt-font-body)/1.4 var(--bt-font);transform-origin:top center;animation:bt-menu-enter var(--bt-duration-base) var(--bt-ease-spring)}
.bt-pages-menu-group{display:flex;flex-direction:column;gap:2px;min-width:0}
.bt-pages-menu-group+.bt-pages-menu-group{margin-top:4px;padding-top:4px;border-top:1px solid var(--bt-line)}
.bt-pages-menu>[role=group]>[role=none]{display:flex;align-items:center;gap:4px;min-width:0}
.bt-pages-menu [role=menuitem]{flex:1;min-width:0;justify-content:flex-start;gap:10px;overflow-wrap:anywhere;color:var(--bt-ink)}
.bt-pages-menu [role=menuitem] span{min-width:0;overflow-wrap:anywhere;text-align:start}
.bt-pages-menu [role=menuitemcheckbox]{min-width:34px;padding-inline:8px}
.bt-pages-menu [data-separator-before]{margin-top:4px;border-top:1px solid var(--bt-line)}
.bt-pages-menu[data-leaving]{opacity:0;scale:.985;transition:opacity var(--bt-duration-fast),scale var(--bt-duration-fast);pointer-events:none}
/* Use the same leading seat at every Session width. The native utilities and corner retain their own controls. */
[data-slot="conversation.header"] header:has(.bt-pages){display:flex;align-items:center;gap:8px;min-height:54px;box-sizing:border-box;padding:8px 18px 8px max(18px,var(--dsh-frame-leading-clearance,0px));background:var(--bt-main);border-bottom:1px solid var(--bt-line)}
[data-slot="conversation.header"] header:has(.bt-pages)>:has(>[data-slot="conversation.header.leading"]){flex:1;min-width:0;display:flex}
[data-slot="conversation.header.leading"]>.bt-workbench-nav{flex:1;min-width:0}
[data-slot="conversation.header"]:has(.bt-pages) [data-slot="conversation.session.header"]>:has(>[role=tablist]),
[data-slot="conversation.header"]:has(.bt-pages) [data-slot="conversation.session.header"] nav,
[data-slot="conversation.header"]:has(.bt-pages) [data-slot="conversation.session.header.utilities"]~* >button[aria-haspopup=menu]{display:none}
[data-slot="conversation.header"]:has(.bt-pages) [data-slot="conversation.session.header"]>:has([data-slot="conversation.session.header.corner"]){display:contents}
[data-slot="conversation.header"]:has(.bt-pages) [data-slot="conversation.session.header"] :has(>nav){flex:0 1 auto;min-width:0}
/* An empty Environment section still leaves a docked panel frame in the host. */
[data-slot="conversation.chat.aside"] [data-session-panel]:has(>[data-session-panel-section]:only-child [data-slot="conversation.session.panel.environment.row"]):not(:has([data-slot="conversation.session.panel.environment.row"]>[data-slot-item]>*)){display:none}
body[data-bt-motion=quiet] :is(.bt-pages button,.bt-pages-menu,.bt-soft){transition:none}
@media(prefers-reduced-motion:reduce){:is(.bt-pages button,.bt-pages-menu,.bt-soft){transition:none}}
@media(max-width:1279px){.bt-pages .bt-page-extra:not([aria-current]){display:none}}
@media(max-width:1151px){.bt-workbench-nav{gap:8px}.bt-pages{gap:8px}.bt-pages button{padding-inline:8px}}
`
