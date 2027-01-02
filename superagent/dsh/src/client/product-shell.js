// Adapted from DS Bot v0.3.8 (Apache-2.0), ds-bot/src/client/{index,sidebar,header,overlays}.js.
import { createElement as h, Fragment, useEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { BotMark } from './mark.js'
import { MAIN_LOOK } from './characters.js'
import { ProductBrandMark } from './product-brand.js'
import { ChevronRightIcon, GaugeIcon, PlusIcon, SearchIcon } from './icons.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'
import { remainingCopy, roleNavigationKeyDown } from './role-cards.js'
import { RoleContextMeter } from './role-context.js'
import { navigationAssignments, ROLE_CARD_HISTORY_LIMIT } from './product-state.js'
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

function mainActivity(markState, pending) {
  if (markState === 'run') return [t('Replying'), 'working']
  if (markState === 'stopping') return [t('Stopping…'), 'waiting']
  if (markState === 'handoff') return [t('Handing off…'), 'orbit']
  if (markState === 'queued') return [t('Queued'), 'waiting']
  if (pending) return [t('Waiting for your answer'), 'alert']
  return [markState === 'idle' ? t('Idle') : null, 'idle']
}

function pendingQuestions(navigation, pending) {
  const questions = new Set(navigationAssignments(navigation?.active)
    .filter(row => row.status === 'waiting' && row.attentionId).map(row => row.attentionId))
  if (!navigation && pending) questions.add(pending)
  return questions
}

function MainRole({ wide, selected, markState, preview, unread, pending, navigation, generation, openMain, openDecisions }) {
  const questions = pendingQuestions(navigation, pending)
  const [activity, state] = mainActivity(markState, questions.size)
  const version = Number.isSafeInteger(generation) && generation > 0 ? `${t('Generation')} ${generation}` : null
  const action = [activity, version].filter(Boolean).join(' · ')
  const detail = state === 'alert' && openDecisions ? version : action
  const context = navigation ? remainingCopy(navigation.remaining) : null
  const decisions = questions.size ? t('Pending decisions · {count}', { count: questions.size }) : null
  const label = [roleName('main'), action, context, unread && t('Unread activity'), decisions].filter(Boolean).join(', ')
  return h('div', { className: 'bt-main-role' },
    h('button', {
      type: 'button', className: wide ? 'bt-tile' : 'bt-row', 'aria-current': selected ? 'page' : undefined,
      'data-role-card': 'main', 'data-card-id': 'main', 'aria-label': label, onKeyDown: roleNavigationKeyDown,
      title: wide && preview ? preview : label, onClick: openMain,
    }, h(MainMark, { size: wide ? 40 : 32, state }),
    wide ? h('span', { className: 'bt-role-card-copy' },
      h('strong', { className: 'bt-tile-name' }, roleName('main')),
      detail ? h('span', { className: 'bt-main-role-action' }, detail) : null,
      context ? h('span', { className: 'bt-role-remaining' }, h(RoleContextMeter, { remaining: navigation.remaining })) : null) : null,
    unread ? h('span', { className: 'bt-dot', 'aria-hidden': true }) : null),
    decisions && openDecisions ? h('button', { className: 'bt-main-decisions', type: 'button', 'aria-label': decisions,
      title: decisions, onClick: () => openDecisions(questions) },
    wide ? decisions : questions.size, wide ? h(ChevronRightIcon) : null) : null)
}

function ShellSidebar({ wide = true, useShell, actions, openPalette, leaveDrawer, WorkDirectory, RoleCards, ConversationNav, positions }) {
  const { activity, work, collaboration, runtimeHealth, roleActive, roleNavigation, mainGeneration, markState, preview, pending, unread,
    conversationUnread, createConversation,
    notificationScope, canCreateConversation, conversationCreating, connectLabel, modalOpen, settingsAvailable } = useShell()
  const mainSelected = !activity && !work && !collaboration && !runtimeHealth && !roleActive
  return h('nav', { className: `bt-side bt-product-side${wide ? '' : ' bt-rail'}`, 'aria-label': t('Work navigation') },
    h('div', { className: 'bt-sidebar-tools' },
      WorkDirectory ? h(WorkDirectory, { wide }) : null,
      createConversation ? h('button', {
        type: 'button', className: 'bt-sidebar-action bt-sidebar-new', title: t('New conversation'), 'aria-label': t('New conversation'),
        'aria-busy': conversationCreating || undefined, disabled: conversationCreating, onClick: createConversation,
      }, h(PlusIcon), wide ? h('span', null, t('New conversation')) : null) : null,
      connectLabel && actions.openConnection ? h(HostConnectionMenu, {
        wide, modalOpen, canCreateConversation, instanceId: notificationScope,
        leaveDrawer, openConnection: actions.openConnection,
        openClients: settingsAvailable && actions.openSettings
          ? trigger => actions.openSettings('remote-clients', { trigger }) : undefined,
      }) : null,
      h('button', { type: 'button', className: 'bt-sidebar-action', title: t('Search'), 'aria-label': t('Search'),
        onClick: openPalette }, h(SearchIcon)),
    ),
    h(SidebarSections, { wide, positions, scope: notificationScope, unread: conversationUnread || unread,
      conversations: wide && ConversationNav ? h(ConversationNav, { wide }) : null },
    h(MainRole, { wide, selected: mainSelected, markState, preview, pending, unread,
      navigation: roleNavigation, generation: mainGeneration, openMain: actions.openMain, openDecisions: actions.openDecisions }),
    RoleCards ? h(RoleCards, { wide }) : null,
    roleNavigation?.history?.length >= ROLE_CARD_HISTORY_LIMIT && actions.openActivity ? h('button', {
      className: 'bt-role-activity', type: 'button', 'aria-label': t('Activity'), title: t('Activity'), onClick: actions.openActivity,
    }, wide ? t('Activity') : h(GaugeIcon)) : null))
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
  // Headers come and go with the active page. The overlay owns the single inbox for this shell.
  const noticeSource = createSource(null)
  let restoreDrawer
  const openPalette = event => {
    restoreDrawer = leaveSidebarDrawer(ctx.layout, event?.currentTarget ?? document.activeElement)
    palette.set(true)
  }
  const reportError = error => toast.set({ text: error instanceof Error ? error.message : String(error) })
  const showNotice = text => toast.set({ text, tone: 'notice' })
  // Both slots can fire before React commits the disabled state, including while leaving Settings.
  const creating = createSource(false)
  const createConversation = async () => {
    if (creating.getSnapshot()) return
    creating.set(true)
    try { await actions.createConversation() }
    catch (error) { reportError(error) }
    finally { creating.set(false) }
  }
  function useNavigation() {
    const state = useShell()
    const busy = useSyncExternalStore(creating.subscribe, creating.getSnapshot, creating.getSnapshot)
    return { ...state, conversationCreating: busy || state.conversationCreating,
      createConversation: actions.createConversation && state.canCreateConversation !== false ? createConversation : undefined }
  }
  const positions = {}
  const Sidebar = props => h(ShellSidebar, { ...props, useShell: useNavigation, actions, openPalette,
    leaveDrawer: trigger => leaveSidebarDrawer(ctx.layout, trigger), WorkDirectory, RoleCards, ConversationNav, positions })
  const Settings = ({ wide = true }) => {
    const { settingsAvailable, modalOpen, signIn, classicAvailable, remote } = useShell()
    return settingsAvailable === false ? null : h(SuperagentAccountFooter, { wide, modalOpen, signIn, remote,
      openSettings: actions.openSettings, openClassic: classicAvailable ? actions.openClassic : undefined })
  }
  const Header = props => {
    const state = useNavigation()
    const inbox = useSyncExternalStore(noticeSource.subscribe, noticeSource.getSnapshot, noticeSource.getSnapshot)
    const notices = inbox && !state.modalOpen && inbox.identity === state.notificationIdentity
      && inbox.instanceId === state.notificationScope ? inbox.notices : null
    const current = state.collaboration ? 'collaboration' : state.runtimeHealth ? 'health' : state.work ? 'work'
      : state.observing || state.activity ? 'activity' : 'main'
    // Main history may only contain one page. Count distinct questions in the current role snapshot.
    const decisionCount = pendingQuestions(state.roleNavigation).size
    const pending = Boolean(state.pending || state.pendingDecision || decisionCount)
    return h(WorkbenchNav, { current, notices, healthLabel: state.healthLabel, modalOpen: state.modalOpen,
      actions: { ...actions, createConversation: state.createConversation }, conversationCreating: state.conversationCreating,
      unread: Boolean(state.unread || state.conversationUnread), workPending: state.workPending || pending,
      decisionCount, pending, workInbox: state.workInbox,
      conversation: state.conversation, views: state.views, ...props })
  }
  const Overlays = ({ renderSlot }) => {
    const { connectLabel, modalOpen, settingsAvailable } = useShell()
    const searchOpen = useSyncExternalStore(palette.subscribe, palette.getSnapshot, palette.getSnapshot)
    const currentToast = useSyncExternalStore(toast.subscribe, toast.getSnapshot, toast.getSnapshot)
    useEffect(() => {
      if (modalOpen) palette.set(false)
      const onKeyDown = event => {
        if (event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey
          || !(event.ctrlKey || event.metaKey) || event.keyCode === 229) return
        const key = event.key.toLowerCase()
        if (key !== 'k' && key !== 'l') return
        if (modalOpen || searchOpen || document.querySelector('[aria-modal="true"], [role=menu]:not([inert])')
          || event.target?.closest?.('.xterm, [role=dialog]')) return
        const fromComposer = key === 'k' && event.target?.id === 'main-message'
        if (!fromComposer && event.target?.closest?.('[contenteditable=true], input, textarea')) return
        event.preventDefault()
        event.stopPropagation()
        if (key === 'l') actions.openMain()
        else if (!actions.searchConversations?.()) openPalette()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [modalOpen, searchOpen])
    return h(Fragment, null,
      h(ShellNotificationWatcher, { useShell, noticeSource, onOpenMain: actions.openMain, showNotice,
        readNotices: actions.readNotices, onOpenNotice: actions.openNotice }),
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
.bt-product-side button:focus-visible,.bt-product-palette button:focus-visible,.bt-toast button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-main-decisions,.bt-role-activity{display:flex;align-items:center;justify-content:center;gap:8px;box-sizing:border-box;min-height:32px;max-width:100%;margin:2px auto;padding:4px 8px;border:0;border-radius:var(--bt-radius-input);font:500 13px/18px var(--bt-font);font-variant-numeric:tabular-nums;color:var(--bt-ink-2);background:transparent;cursor:pointer;overflow-wrap:anywhere}
.bt-main-decisions{font-weight:600;color:var(--bt-warn)}
.bt-main-decisions svg{flex:none;width:14px;height:14px;margin-inline-start:auto}
.bt-product-side.bt-rail :is(.bt-main-decisions,.bt-role-activity){width:44px;padding-inline:0}
.bt-main-decisions:hover,.bt-role-activity:hover{background:var(--bt-surface-hover)}
.bt-account-menu{min-width:0;overflow-y:auto;overscroll-behavior:contain}
.bt-account-menu.bt-menu button{min-height:36px;gap:10px;border-radius:var(--bt-radius-input)}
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
