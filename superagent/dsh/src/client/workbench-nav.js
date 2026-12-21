import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { HealthButton } from './runtime-health.js'
import { ChatsIcon, DotsIcon, FolderIcon, GaugeIcon, PeopleIcon, PinIcon, PlugIcon } from './icons.js'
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

function actionList(source, target) {
  const resolved = typeof source === 'function' ? source(target) : source
  const entries = Array.isArray(resolved) ? resolved : resolved?.actions ?? resolved?.items ?? resolved?.entries
  return Array.isArray(entries) ? entries : []
}

function actionBinding(action) {
  return action?.sessionId ?? action?.conversationId ?? action?.bindingId
}

function isBound(action, binding) {
  const target = actionBinding(action)
  return target === undefined || binding === undefined || String(target) === String(binding)
}

function actionRun(action) {
  if (typeof action === 'function') return action
  return action?.run ?? action?.open ?? action?.onSelect
}

function normalizeAction(action, id, label) {
  if (typeof action === 'function') return { id, label, run: action }
  if (!action || typeof action !== 'object') return null
  return { ...action, id: action.id ?? id, label: action.label ?? label, run: actionRun(action) }
}

function actionIcon(action) {
  if (typeof action?.icon === 'function') return h(action.icon)
  return action?.icon ?? null
}

function menuActionButton(action, run, options = {}) {
  return h('button', { type: 'button', role: 'menuitem', key: options.key ?? action.id,
    'data-menu-action': action.id, 'aria-current': action.active ? 'page' : undefined,
    disabled: action.disabled, 'aria-disabled': action.disabled || undefined,
    'data-separator-before': action.separatorBefore || undefined, onClick: () => run(action) },
  actionIcon(action), h('span', null, action.label))
}

function menuGroup(id, label, content) {
  if (!content.length) return null
  return h('div', { key: id, className: 'bt-pages-menu-group', role: 'group', 'aria-label': label }, content)
}

export function WorkbenchNav({ actions = {}, current, title, healthLabel, modalOpen, children,
  sessionId, conversation, views, contextActions, moreActions, moreGroups, outlineAction, toolsAction, moreLabel }) {
  const [pinned, setPinned] = useState(readPins)
  const menu = useAnchoredMenu({ dismiss: modalOpen, minWidth: 242 })
  const menuFirst = useRef(null)
  const menuTarget = useRef(null)
  const binding = sessionId ?? conversation?.sessionId ?? conversation?.conversationId ?? actions.sessionId ?? actions.conversationId
  const targetKey = [binding ?? '', current ?? ''].join(':')
  const currentTitle = title ?? conversation?.title
  const glide = useGlide(current, { selector: '[aria-current=page]' })
  const primary = [
    { id: 'main', name: t('Conversation'), icon: ChatsIcon, open: actions.openMain },
    { id: 'collaboration', name: t('Collaboration overview'), icon: PeopleIcon, open: actions.openCollaboration },
    { id: 'work', name: t('Work'), icon: FolderIcon, open: actions.openWork },
  ]
  const extra = [
    { id: 'activity', name: t('Activity'), icon: GaugeIcon, open: actions.openActivity },
    { id: 'health', name: t('Runtime health'), icon: PlugIcon, open: actions.openHealth },
  ].filter(page => typeof page.open === 'function')
  const viewSource = views ?? actions.views
  const viewEntries = actionList(viewSource, { sessionId: binding, current }).filter(view => isBound(view, binding))
  const viewOpen = typeof viewSource?.onOpen === 'function' ? viewSource.onOpen : actions.openView
  const viewPin = typeof viewSource?.onPinnedChange === 'function' ? viewSource.onPinnedChange : actions.onViewPinnedChange
  const suppliedContext = contextActions ?? conversation?.actions ?? actions.contextActions ?? actions.conversationActions
  const contextEntries = actionList(suppliedContext, { sessionId: binding, current })
    .map((action, index) => normalizeAction(action, 'context-' + index, t('Action')))
    .filter(action => action && isBound(action, binding))
  const suppliedMore = actionList(moreActions, { sessionId: binding, current })
    .map((action, index) => normalizeAction(action, 'more-' + index, t('Action')))
    .filter(action => action && isBound(action, binding))
  const independent = [
    normalizeAction(outlineAction ?? actions.outlineAction ?? actions.outline ?? actions.openOutline, 'outline', t('Outline')),
    normalizeAction(toolsAction ?? actions.toolsAction ?? actions.rightTools ?? actions.openRightTools, 'right-tools', t('Right tools')),
  ].filter(action => action && isBound(action, binding))
  const customGroups = (moreGroups ?? actions.moreGroups ?? [])
    .map((group, index) => ({ id: group.id ?? 'group-' + index, label: group.label ?? t('Actions'),
      actions: actionList(group.actions ?? group.items, { sessionId: binding, current })
        .map((action, actionIndex) => normalizeAction(action, (group.id ?? index) + '-' + actionIndex, t('Action')))
        .filter(action => action && isBound(action, binding)) }))
    .filter(group => group.actions.length)
  const hasMore = extra.length || viewEntries.length || contextEntries.length || suppliedMore.length || customGroups.length
  const activeMenu = menuTarget.current?.key === targetKey

  useEffect(() => {
    if (menu.isOpen && menu.shownPlace) {
      menuFirst.current = menu.menu.current?.querySelector('[role^="menuitem"]:not(:disabled)') ?? null
      menuFirst.current?.focus({ preventScroll: true })
    }
  }, [menu.isOpen, Boolean(menu.shownPlace), targetKey])
  useEffect(() => {
    if (menuTarget.current && menuTarget.current.key !== targetKey) {
      menuTarget.current = null
      menu.close()
    }
  }, [targetKey])
  useEffect(() => {
    if (!menu.isOpen) menuTarget.current = null
  }, [menu.isOpen])

  const togglePin = id => {
    const next = pinned.includes(id) ? pinned.filter(value => value !== id) : [...pinned, id]
    setPinned(next)
    try { window.localStorage.setItem(pinnedKey, JSON.stringify(next)) } catch { /* Storage can be disabled. */ }
  }
  const closeMenu = () => { if (menu.isOpen) menu.close() }
  const openMenu = () => {
    menuTarget.current = { key: targetKey }
    menu.open()
  }
  const runMenuAction = action => {
    if (!activeMenu || menuTarget.current?.key !== targetKey || action.disabled) return
    menuTarget.current = null
    menu.close()
    const run = actionRun(action)
    if (typeof run === 'function') run()
  }
  const pageButton = (page, secondary = false) => {
    const back = page.id === 'main' && current !== 'main'
    const label = back ? t('Back to Main') : page.name
    const available = typeof page.open === 'function'
    return h('button', { type: 'button', key: page.id, 'data-page': page.id,
      'aria-label': label, title: label, 'aria-current': current === page.id ? 'page' : undefined,
      className: secondary ? 'bt-page-extra' : undefined, disabled: !available,
      onClick: () => { if (available) { closeMenu(); page.open() } },
      'aria-keyshortcuts': page.id === 'main' ? 'Control+l Meta+l' : undefined },
    h(page.icon), h('span', null, back ? 'Main' : page.name))
  }
  const pageMenu = extra.map((page, index) => {
    const selected = pinned.includes(page.id)
    const pinLabel = t(selected ? 'Unpin {page}' : 'Pin {page}', { page: page.name })
    return h('div', { key: page.id, role: 'none' },
      menuActionButton({ id: page.id, label: page.name, icon: page.icon, active: page.id === current }, runMenuAction,
        { key: page.id + ':open' }),
      h('button', { type: 'button', role: 'menuitemcheckbox', key: page.id + ':pin', 'aria-checked': selected,
        'aria-label': pinLabel, title: pinLabel, onClick: () => togglePin(page.id),
        ref: index === 0 ? menuFirst : undefined }, h(PinIcon)))
  })
  const viewMenu = viewEntries.map((view, index) => {
    const id = view.id ?? 'view-' + index
    const label = view.label ?? id
    const open = normalizeAction({ id, label, run: () => viewOpen?.(id), active: view.active }, id, label)
    const pinnedView = view.pinned !== false
    const pinLabel = t(pinnedView ? 'Unpin {page}' : 'Pin {page}', { page: label })
    return h('div', { key: id, role: 'none' },
      menuActionButton(open, runMenuAction, { key: id + ':open' }),
      viewPin ? h('button', { type: 'button', role: 'menuitemcheckbox', key: id + ':pin', 'aria-checked': pinnedView,
        'aria-label': pinLabel, title: pinLabel, onClick: () => viewPin(id, !pinnedView) }, h(PinIcon)) : null)
  })
  const actionMenu = entries => entries.map(action => menuActionButton(action, runMenuAction))
  const groups = [
    menuGroup('pages', t('Workspace pages'), pageMenu),
    menuGroup('views', t('Views'), viewMenu),
    menuGroup('conversation', t('Conversation actions'), actionMenu(contextEntries)),
    menuGroup('more', t('Actions'), actionMenu(suppliedMore)),
    ...customGroups.map(group => menuGroup(group.id, group.label, actionMenu(group.actions))),
  ].filter(Boolean)
  const more = hasMore ? h('button', { type: 'button', className: 'bt-workbench-more', ref: menu.button,
    'aria-label': moreLabel ?? t('More pages'), title: moreLabel ?? t('More pages'), 'aria-haspopup': 'menu',
    'aria-expanded': menu.isOpen && activeMenu, onClick: menu.isOpen ? menu.close : openMenu,
    onKeyDown: event => {
      if (event.key === 'ArrowDown' && !event.nativeEvent.isComposing) { event.preventDefault(); openMenu() }
    } }, h(DotsIcon)) : null
  const popup = menu.shownPlace ? createPortal(h('div', {
    className: 'bt-pages-menu', ref: menu.menu, role: 'menu', 'aria-label': moreLabel ?? t('More pages'),
    style: menu.shownPlace, inert: !menu.isOpen || !activeMenu, 'data-leaving': menu.leaving || undefined,
    onKeyDown: event => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        event.stopPropagation()
        menu.close()
      } else focusMenuItem(event, menu.menu.current)
    },
  }, activeMenu ? groups : null), document.body) : null
  const tools = [
    independent.map(action => h('button', { type: 'button', key: action.id, className: 'bt-workbench-tool',
      'aria-label': action.label, title: action.label, onClick: actionRun(action) }, actionIcon(action), h('span', null, action.label))),
    current !== 'health' && healthLabel && actions.openHealth ? h(HealthButton, { key: 'health', label: healthLabel, open: actions.openHealth }) : null,
    children,
  ]
  return h('div', { className: 'bt-workbench-nav', 'data-window-drag': '' },
    h('nav', { className: 'bt-pages', ref: glide.box, 'aria-label': t('Workspace pages'), onKeyDown: navigateByKey },
      h('span', { ref: glide.thumb, className: 'bt-page-thumb', 'aria-hidden': true }),
      primary.map(page => pageButton(page)),
      extra.filter(page => current === page.id || pinned.includes(page.id)).map(page => pageButton(page, true)),
      currentTitle ? h('strong', { className: 'bt-page-title', title: currentTitle, 'aria-label': currentTitle }, currentTitle) : null,
      h('span', { className: 'bt-workbench-tools' }, tools), more),
    popup)
}

export const WORKBENCH_CSS = `
.bt-workbench-panel{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;box-sizing:border-box;font:var(--bt-font-body)/1.5 var(--bt-font);color:var(--bt-ink);background:var(--bt-main)}
.bt-workbench-panel>:is(.bt-main-conversation,.bt-observation){height:auto;flex:1;min-height:0}
.bt-workbench-nav{display:flex;align-items:center;gap:16px;box-sizing:border-box;min-width:0;max-width:100%;font:var(--bt-font-body)/var(--bt-line-heading) var(--bt-font);color:var(--bt-ink);flex:none}
.bt-workbench-panel>.bt-workbench-nav{min-height:54px;padding:8px 18px 8px max(18px,var(--dsh-frame-leading-clearance,0px));border-bottom:1px solid var(--bt-line);background:var(--bt-surface-raised)}
.bt-workbench-panel>:not(.bt-workbench-nav,.bt-collab-nav){animation:bt-surface-enter var(--bt-duration-enter) var(--bt-ease-out)}
.bt-pages,.bt-pages-menu>div{display:flex;align-items:center;gap:4px;min-width:0}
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
.bt-workbench-tool{max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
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
/* The host supplies the drawer opener in shell.leading, above every page. */
[data-slot="conversation.header"] header:has(.bt-pages){align-items:center;min-height:54px;padding-block:8px;padding-inline:18px;background:var(--bt-surface-raised)}
[data-slot="conversation.header"] header:has(.bt-pages):has([role=tablist]){grid-template-columns:auto auto minmax(0,1fr);grid-template-rows:auto;gap:8px}
[data-slot="conversation.header"]:has([role=tablist]) .bt-pages [data-page=main]{display:none}
[data-slot="conversation.header"] header:has([role=tablist])>:has(>[data-slot="conversation.header.leading"]){grid-area:1/2}
[data-slot="conversation.header"]:has(.bt-pages) [data-slot="conversation.session.header"]:has([role=tablist])>:not(:has([role=tablist])){grid-area:1/3;min-width:0}
[data-slot="conversation.header"]:has(.bt-pages) [data-slot="conversation.session.header"]>:has(>[role=tablist]){grid-area:1/1;min-width:0;align-items:center;margin:0;padding:0}
[data-slot="conversation.header"]:has(.bt-pages) [data-slot="conversation.session.header"] [role=tablist]{padding:0;margin-inline:8px}
[data-slot="conversation.header"]:has(.bt-pages) [role=tab]{color:var(--bt-ink-2)}
[data-slot="conversation.header"]:has(.bt-pages) [role=tab][aria-selected=true]{color:var(--bt-accent-text);font-weight:600}
[data-slot="conversation.session.header"] nav span:has(+[data-slot="conversation.session.header.lineage"]>.bt-page-title){display:none}
/* An empty Environment section still leaves a docked panel frame in the host. */
[data-slot="conversation.chat.aside"] [data-session-panel]:has(>[data-session-panel-section]:only-child [data-slot="conversation.session.panel.environment.row"]):not(:has([data-slot="conversation.session.panel.environment.row"]>[data-slot-item]>*)){display:none}
body[data-bt-motion=quiet] :is(.bt-pages button,.bt-pages-menu,.bt-soft){transition:none}
@media(prefers-reduced-motion:reduce){:is(.bt-pages button,.bt-pages-menu,.bt-soft){transition:none}}
@media(max-width:1279px){.bt-pages .bt-page-extra:not([aria-current]){display:none}}
@media(max-width:1151px){.bt-workbench-nav{gap:8px}.bt-pages{gap:2px}.bt-pages button{padding-inline:8px}.bt-workbench-tool{max-width:132px}}
`
