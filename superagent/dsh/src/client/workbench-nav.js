import { createElement as h, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { ConversationActions } from './conversation-actions.js'
import { ConversationForkAction } from './conversation-fork.js'
import { RenameField } from './conversation-nav.js'
import { HealthButton } from './runtime-health.js'
import { ChatsIcon, DotsIcon, FolderIcon, GaugeIcon, PeopleIcon, PencilIcon, PinIcon, PlugIcon } from './icons.js'
import { t } from './i18n.js'
import { useGlide } from './motion.js'

const pinnedKey = 'ds-superagent-pinned-pages'

function readPins() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(pinnedKey))
    return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : []
  } catch { return [] }
}

function navigateByKey(event) {
  if (event.nativeEvent.isComposing || event.defaultPrevented) return
  const buttons = [...event.currentTarget.querySelectorAll('button')].filter(button => button.getClientRects().length)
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

function PageBar({ actions, current, title, healthLabel, modalOpen, children, conversation, views }) {
  const [pinned, setPinned] = useState(readPins)
  const [editing, setEditing] = useState(false)
  const menu = useAnchoredMenu({ dismiss: modalOpen, minWidth: 264 })
  const active = current === 'main' ? views?.entries.find(view => view.active) : null
  const currentTitle = title ?? conversation?.title
  const glide = useGlide(active?.id ?? current, { selector: '[aria-current=page]' })
  const primary = [
    { id: 'main', name: t('Conversation'), icon: ChatsIcon, open: actions.openMain },
    { id: 'collaboration', name: t('Collaboration overview'), icon: PeopleIcon, open: actions.openCollaboration },
    { id: 'work', name: t('Work'), icon: FolderIcon, open: actions.openWork },
  ]
  const pages = [
    { id: 'activity', name: t('Activity'), icon: GaugeIcon, open: actions.openActivity },
    { id: 'health', name: t('Runtime health'), icon: PlugIcon, open: actions.openHealth },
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

  function pageButton(page, secondary = false) {
    const label = page.id === 'main' && (current !== 'main' || active) ? t('Back to Main') : page.name
    const selected = secondary ? page.selected : !active && current === page.id
    return h('button', { type: 'button', key: page.id, 'data-page': page.id,
      'aria-label': label, title: label, 'aria-current': selected ? 'page' : undefined,
      className: secondary ? 'bt-page-extra' : undefined, disabled: !page.open,
      onClick: () => { if (menu.isOpen) menu.close(); page.open() },
      'aria-keyshortcuts': page.id === 'main' ? 'Control+l Meta+l' : undefined },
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
  return h('div', { className: 'bt-workbench-nav', 'data-window-drag': '' },
    h('nav', { className: 'bt-pages', ref: glide.box, 'aria-label': t('Workspace pages'), onKeyDown: navigateByKey },
      h('span', { ref: glide.thumb, className: 'bt-page-thumb', 'aria-hidden': true }),
      primary.map(page => pageButton(page)),
      [...pages, ...extensions].filter(page => page.selected || page.pinned).map(page => pageButton(page, true)),
      heading,
      h('span', { className: 'bt-workbench-tools' }, children,
        current !== 'health' && healthLabel && actions.openHealth ? h(HealthButton, { label: healthLabel, open: actions.openHealth }) : null),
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
.bt-workbench-panel>.bt-workbench-nav{min-height:54px;padding:8px 18px 8px max(18px,var(--dsh-frame-leading-clearance,0px));border-bottom:1px solid var(--bt-line);background:var(--bt-surface-raised)}
.bt-workbench-panel>:not(.bt-workbench-nav,.bt-collab-nav){animation:bt-surface-enter var(--bt-duration-enter) var(--bt-ease-out)}
.bt-pages{display:flex;align-items:center;gap:4px;min-width:0}
.bt-pages{isolation:isolate;position:relative;flex:1;width:100%}
.bt-page-thumb{position:absolute;inset:0 auto 0 0;z-index:-1;pointer-events:none;background:var(--bt-active);border-radius:var(--bt-radius-input)}
.bt-page-thumb[data-hidden]{display:none}
.bt-pages button,.bt-pages-menu button{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:7px;min-height:35px;min-width:34px;max-width:100%;padding:6px 11px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:var(--bt-ink-2);font:inherit;font-weight:500;cursor:pointer;-webkit-app-region:no-drag;transition:background-color var(--bt-duration-fast),color var(--bt-duration-fast),scale var(--bt-duration-base) var(--bt-ease-spring)}
.bt-pages button>svg,.bt-pages-menu button>svg{width:17px;height:17px;flex:none;transition:translate var(--bt-duration-base) var(--bt-ease-spring)}
@media(prefers-reduced-motion:no-preference){body:not([data-bt-motion=quiet]) .bt-pages button:hover>svg{translate:0 -1px}}
.bt-pages button[aria-haspopup=menu]>svg{stroke-width:3;stroke-linecap:round}
.bt-pages button:hover,.bt-pages-menu button:hover,.bt-pages button[aria-expanded=true]{background:var(--bt-hover);color:var(--bt-ink)}
.bt-pages button[aria-current],.bt-pages-menu :is([aria-checked=true],[aria-current]){background:var(--bt-active);color:var(--bt-accent-text);font-weight:600}
.bt-pages[data-glide] button[aria-current]{background:transparent}
.bt-pages button:focus-visible,.bt-pages-menu button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-page-title{flex:1;min-width:0;margin-inline:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.bt-workbench-tools{display:flex;align-items:center;gap:4px;min-width:0;margin-left:auto}
.bt-pages>.bt-conversation-edit{flex:1;margin-inline:8px}
.bt-pages .bt-page-extra{max-width:min(16vw,180px)}
.bt-page-extra span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-workbench-more{margin-left:4px}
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
[data-slot="conversation.header"] header:has(.bt-pages){display:flex;align-items:center;gap:8px;min-height:54px;box-sizing:border-box;padding:8px 18px 8px max(18px,var(--dsh-frame-leading-clearance,0px));background:var(--bt-surface-raised);border-bottom:1px solid var(--bt-line)}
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
@media(max-width:1151px){.bt-workbench-nav{gap:8px}.bt-pages{gap:2px}.bt-pages button{padding-inline:8px}}
`
