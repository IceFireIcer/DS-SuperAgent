// Adapted from DS Bot v0.3.8 (Apache-2.0), ds-bot/src/client/{index,sidebar,header,overlays}.js.
import { createElement as h, Fragment, useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { BotMark } from './mark.js'
import { MAIN_LOOK } from './characters.js'
import { ProductBrandMark } from './product-brand.js'
import { PlusIcon, SearchIcon } from './icons.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'
import { createSource } from './sources.js'
import { WorkbenchNav, WORKBENCH_CSS } from './workbench-nav.js'
import { ShellPalette } from './shell-palette.js'
import { ShellNotificationWatcher, ShellToast } from './shell-notifications.js'
import { HostConnectionMenu } from './host-connection-menu.js'
import { SIDEBAR_CSS, SidebarSections } from './sidebar-sections.js'
import { SuperagentAccountFooter } from './product-account.js'
import { installCompiledStyles } from './styles.js'

const BRAND = 'DS SuperAgent'
const ShellBrandName = () => h('span', { className: 'bt-product-brand-name' }, BRAND)
const MainMark = ({ state = 'idle', size }) => h(BotMark, { look: MAIN_LOOK, size, state, live: true })

function ShellSidebar({ wide = true, useShell, actions, openPalette, leaveDrawer, reportError, WorkDirectory, RoleCards, ConversationNav, positions }) {
  const { activity, work, roleActive, markState, preview, pending, unread, notificationScope, canCreateConversation,
    connectLabel, modalOpen, settingsAvailable } = useShell()
  const [creating, setCreating] = useState(false)
  const mainSelected = !activity && !work && !roleActive
  const mainLabel = [roleName('main'), pending ? t('Waiting for your answer') : unread ? t('Unread activity') : ''].filter(Boolean).join(', ')
  const create = async () => {
    if (creating || canCreateConversation === false) return
    setCreating(true)
    try { await actions.createConversation() }
    catch (error) { reportError(error) }
    finally { setCreating(false) }
  }
  const main = h('button', {
    type: 'button', className: wide ? 'bt-tile' : 'bt-row', 'aria-current': mainSelected ? 'page' : undefined,
    'data-role-card': 'main', 'data-card-id': 'main', 'aria-label': mainLabel,
    title: wide ? preview || roleName('main') : mainLabel, onClick: actions.openMain,
  }, h(MainMark, { size: wide ? 60 : 32, state: markState }),
  wide ? h('span', { className: 'bt-tile-name' }, roleName('main')) : null,
  (pending || unread) && !mainSelected ? h('span', { className: 'bt-dot', 'aria-hidden': true }) : null)

  return h('nav', { className: `bt-side bt-product-side${wide ? '' : ' bt-rail'}`, 'aria-label': t('Work navigation') },
    h('div', { className: 'bt-sidebar-tools' },
      WorkDirectory ? h(WorkDirectory, { wide }) : null,
      connectLabel && actions.openConnection ? h(HostConnectionMenu, {
        wide, modalOpen, canCreateConversation, instanceId: notificationScope,
        leaveDrawer, openConnection: actions.openConnection,
        openClients: settingsAvailable && actions.openSettings
          ? trigger => actions.openSettings('remote-clients', { trigger }) : undefined,
      }) : null,
      h('button', { type: 'button', className: 'bt-sidebar-action', title: t('Search'), 'aria-label': t('Search'),
        'aria-keyshortcuts': 'Control+k Meta+k', onClick: openPalette }, h(SearchIcon)),
      actions.createConversation && canCreateConversation !== false ? h('button', {
        type: 'button', className: 'bt-sidebar-action', title: t('New conversation'), 'aria-label': t('New conversation'),
        'aria-busy': creating || undefined, disabled: creating, onClick: create,
      }, h(PlusIcon)) : null),
    h(SidebarSections, { wide, positions, scope: notificationScope,
      conversations: wide && ConversationNav ? h(ConversationNav, { wide }) : null },
    wide ? h('div', { className: 'bt-tile-wrap' }, main) : main,
    RoleCards ? h(RoleCards, { wide }) : null))
}

// The host's modal drawer owns Tab and Escape until it closes. Hand them to
// the product dialog, then restore the same drawer and scroll position.
export function leaveSidebarDrawer(layout, trigger) {
  const sidebar = trigger?.closest?.('.bt-product-footer, .bt-product-side')
  if (!sidebar?.closest('[role="dialog"]') || !layout?.toggleSidebar) return
  layout.toggleSidebar()
  return () => {
    if (!trigger.isConnected || !trigger.closest('[inert]')) return false
    layout.toggleSidebar()
    requestAnimationFrame(() => {
      if (trigger.isConnected && !trigger.closest('[inert]')) trigger.focus({ preventScroll: true })
    })
    return true
  }
}

export function installProductShell(ctx, { useShell, actions, Overlay, overlayChildren, WorkDirectory, RoleCards, ConversationNav, collect, settingsInSidebar = true, nativeHeader = false }) {
  const palette = createSource(false)
  const toast = createSource(null)
  let restoreDrawer
  const openPalette = event => {
    restoreDrawer = leaveSidebarDrawer(ctx.layout, event?.currentTarget ?? document.activeElement)
    palette.set(true)
  }
  const reportError = error => toast.set({ text: error instanceof Error ? error.message : String(error) })
  const showNotice = text => toast.set({ text, tone: 'notice' })
  const positions = {}
  const Sidebar = props => h(ShellSidebar, { ...props, useShell, actions, openPalette, reportError,
    leaveDrawer: trigger => leaveSidebarDrawer(ctx.layout, trigger), WorkDirectory, RoleCards, ConversationNav, positions })
  const Settings = ({ wide = true }) => {
    const { settingsAvailable, modalOpen, signIn, classicAvailable } = useShell()
    return settingsAvailable === false ? null : h(SuperagentAccountFooter, { wide, modalOpen, signIn,
      openSettings: actions.openSettings, openClassic: classicAvailable ? actions.openClassic : undefined })
  }
  const Header = props => {
    const state = useShell()
    const current = state.work ? 'work' : state.observing || state.activity ? 'activity' : 'main'
    return h(WorkbenchNav, { current, modalOpen: state.modalOpen, actions, ...props })
  }
  const Overlays = ({ renderSlot }) => {
    const { connectLabel, modalOpen, settingsAvailable } = useShell()
    const searchOpen = useSyncExternalStore(palette.subscribe, palette.getSnapshot)
    const currentToast = useSyncExternalStore(toast.subscribe, toast.getSnapshot)
    useEffect(() => {
      if (modalOpen) palette.set(false)
      const onKeyDown = event => {
        if (event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey
          || !(event.ctrlKey || event.metaKey) || event.keyCode === 229) return
        const key = event.key.toLowerCase()
        if (key !== 'k' && key !== 'l') return
        if (modalOpen || searchOpen || document.querySelector('[aria-modal="true"], [role=menu]:not([inert])')
          || event.target?.closest?.('.xterm, [role=dialog], [contenteditable=true], input, textarea')) return
        event.preventDefault()
        event.stopPropagation()
        if (key === 'l') actions.openMain()
        else openPalette()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [modalOpen, searchOpen])
    return h(Fragment, null,
      h(ShellNotificationWatcher, { useShell, onOpenMain: actions.openMain, showNotice }),
      Overlay ? createPortal(h(Overlay, { renderSlot }), document.body) : null,
      searchOpen && !modalOpen ? createPortal(h(ShellPalette, { actions, connectLabel, settingsAvailable,
        onClose: selected => {
          palette.set(false)
          if (!selected) restoreDrawer?.()
          restoreDrawer = undefined
        }, reportError }), document.body) : null,
      currentToast ? createPortal(h(ShellToast, { toast: currentToast, onOpenMain: actions.openMain, onDismiss: () => {
        toast.set(value => value === currentToast ? null : value)
      } }), document.body) : null)
  }

  const register = (name, component, options = { priority: -200 }) => {
    const install = () => ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, component))
    return collect ? collect(install) : install()
  }
  const installStyles = () => installCompiledStyles(PRODUCT_SHELL_CSS + SIDEBAR_CSS + WORKBENCH_CSS, 'product-shell')
  if (collect) collect(installStyles)
  else ctx.effect(installStyles, 'superagent: product shell styles')
  register('sidebar.workspaces', Sidebar)
  if (settingsInSidebar && actions.openSettings) register('sidebar.settings', Settings)
  register('sidebar.brand.mark', ProductBrandMark)
  register('sidebar.brand.name', ShellBrandName)
  if (nativeHeader) register('conversation.session.header', ({ hideChrome }) => hideChrome ? null : h(Header))
  register('shell.overlay', Overlays, { id: 'superagent-shell', order: 50, ...(overlayChildren ? { children: overlayChildren } : {}) })
  return { Header, openPalette, reportError, closeOverlays() { palette.set(false); toast.set(null) } }
}

const PRODUCT_SHELL_CSS = `
.bt-conversation-nav{display:flex;flex-direction:column;gap:2px;margin:12px 0 4px;min-width:0}
.bt-conversation-heading{display:flex;align-items:center;justify-content:space-between;padding:4px 8px;color:var(--bt-ink-2);font-size:12px}
.bt-conversation-row{min-height:34px;overflow:hidden;padding:6px 10px;border:0;border-radius:8px;background:transparent;color:var(--bt-ink);font:inherit;font-size:13px;text-align:left;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
.bt-conversation-row:hover,.bt-conversation-row.is-selected{background:var(--bt-hover)}
.bt-product-side button:focus-visible,.bt-product-palette button:focus-visible,.bt-toast button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-account-menu{min-width:0;overflow-y:auto}
.bt-account-menu button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-product-palette-layer{max-width:none;max-height:none;width:auto;height:auto;margin:0;padding:0;border:0;background:transparent;color:inherit}
.bt-product-palette-layer::backdrop{background:transparent}
.bt-product-palette{max-height:calc(100% - 24px)}
.bt-toast{position:fixed;left:50%;bottom:calc(28px + env(safe-area-inset-bottom,0px));z-index:1000;display:flex;align-items:center;gap:8px;max-width:min(560px,calc(100vw - 32px));padding:8px 8px 8px 14px;border-radius:12px;background:var(--bt-card);color:var(--bt-ink);border:1px solid var(--bt-line-2);box-shadow:var(--bt-glass-shadow);font:13px/18px var(--bt-font);transform:translateX(-50%);animation:bt-toast-in .2s ease-out}
.bt-toast[data-leaving]{opacity:0;transition:opacity .18s ease-in}
.bt-toast-text{flex:1;min-width:0;overflow-wrap:anywhere}
.bt-toast-text::before{content:'';display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--bt-danger);margin:0 8px 1px 0}
.bt-toast[data-tone=notice] .bt-toast-text::before{background:var(--bt-accent)}
.bt-toast-link{flex:none;border:0;background:none;color:var(--bt-ink);font:inherit;cursor:pointer;padding:4px 6px;border-radius:6px}
.bt-toast-link:hover{background:var(--bt-hover)}
.bt-toast-close{flex:none}
@keyframes bt-toast-in{from{opacity:0}}
body[data-bt-motion=quiet] :is(.bt-product-palette-layer,.bt-product-palette-layer *, .bt-product-head *, .bt-account-menu, .bt-toast){animation:none!important;transition:none!important}
@media(prefers-reduced-motion:reduce){:is(.bt-product-palette-layer,.bt-product-palette-layer *, .bt-account-menu, .bt-toast){animation:none!important;transition:none!important}}
`
