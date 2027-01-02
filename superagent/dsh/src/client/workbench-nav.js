import { createElement as h, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { ConversationActions } from './conversation-actions.js'
import { ConversationForkAction } from './conversation-fork.js'
import { RenameField } from './conversation-nav.js'
import { ChatsIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, FolderIcon, GaugeIcon, PeopleIcon, PencilIcon, PinIcon, PlugIcon, PlusIcon, SlidersIcon } from './icons.js'
import { t } from './i18n.js'
import { NotificationList } from './shell-notification-list.js'
import { useWorkInbox, WORK_INBOX_CSS } from './work-inbox.js'
import { spring, SPRING_SHAPE, SPRING_TAP } from './motion.js'

const pinnedKey = 'ds-superagent-pinned-pages'

function readPins() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(pinnedKey))
    return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : []
  } catch { return [] }
}

const step = 48
const edge = 10
const scrollEdge = 28

function useHeaderSpace(bar, title, location, children, total) {
  const [slots, setSlots] = useState(5)
  useLayoutEffect(() => {
    const node = bar.current
    const frame = node.parentElement
    const header = frame.closest('[data-slot="conversation.header"] header')
    const overlay = window.navigator.windowControlsOverlay
    const heading = node.querySelector('.bt-page-heading')
    const tools = node.querySelector('.bt-workbench-tools')
    const measure = () => {
      const currentOverlay = window.navigator.windowControlsOverlay
      // Subtract only the part of the native caption buttons that actually overlaps this header.
      const area = currentOverlay?.visible && currentOverlay.getTitlebarAreaRect()
      const bounds = (header ?? frame).getBoundingClientRect()
      const inset = area && bounds.top < area.y + area.height && bounds.bottom > area.y
        ? Math.max(0, Math.ceil(bounds.right - area.x - area.width)) : 0
      // Main shares its header with native tools. Balance their space around the same centre as Work.
      const trailing = header
        ? bounds.right - frame.getBoundingClientRect().right - parseFloat(window.getComputedStyle(header).paddingRight) : 0
      frame.style.setProperty('--bt-leading-inset', Math.max(0, trailing - inset) + 'px')
      frame.style.setProperty('--bt-caption-inset', Math.max(0, inset - trailing) + 'px')
      const width = node.clientWidth
      if (!width) return
      const label = [...heading.children].reduce((sum, item) => sum + item.scrollWidth, 0)
      const utilities = [...tools.children].reduce((sum, item) => sum + Math.min(96, item.scrollWidth) + 4, 0)
      // Shorten a long title before removing a primary seat. Keep room for the host controls.
      const fits = (count, titleWidth) => {
        const side = Math.max(72, Math.min(titleWidth, label), utilities) + 12
        return width >= count * step + 2 * (side + (total > count ? scrollEdge : edge))
      }
      setSlots(fits(5, 168) ? 5 : fits(3, 128) ? 3 : 2)
    }
    measure()
    const observer = window.ResizeObserver && new window.ResizeObserver(measure)
    observer?.observe(node)
    observer?.observe(frame)
    if (header) observer?.observe(header)
    window.addEventListener('resize', measure)
    overlay?.addEventListener('geometrychange', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
      overlay?.removeEventListener('geometrychange', measure)
    }
  }, [bar, title, location, children, total])
  return slots
}

function navigateByKey(event) {
  if (!event.currentTarget.contains(event.target) || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
  const activate = event.key === 'Enter' || event.key === ' '
  if (event.nativeEvent.isComposing || event.keyCode === 229) {
    if (activate) event.preventDefault()
    return
  }
  if (activate) {
    event.preventDefault()
    if (!event.repeat) event.target.click()
    return
  }
  const buttons = [...event.currentTarget.querySelectorAll('button:enabled:not([data-pending-work])')]
  const target = event.target.matches('[data-pending-work]') ? event.target.parentElement.querySelector('[data-page]') : event.target
  const index = buttons.indexOf(target)
  const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: -1 }[event.key]
  if (next === undefined || index < 0) return
  event.preventDefault()
  buttons[(next + buttons.length) % buttons.length].focus({ preventScroll: true })
}

export function WorkbenchNav(props) {
  const { conversation } = props
  // Remounting also aborts any in-flight export when authority or the session changes.
  return h(PageBar, { ...props, key: JSON.stringify([conversation?.key, props.workInbox?.identity]) })
}

function PageHint({ button, page, expanded }) {
  const hint = useRef(null)
  useLayoutEffect(() => {
    const place = () => {
      const rect = button.getBoundingClientRect()
      const inset = hint.current.offsetWidth / 2 + 8
      hint.current.style.left = Math.max(inset, Math.min(rect.left + rect.width / 2, window.innerWidth - inset)) + 'px'
      hint.current.style.top = rect.bottom + 8 + 'px'
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [button, expanded, page.name, page.status])
  return createPortal(h('div', { ref: hint, className: 'bt-island-hint', role: 'tooltip' },
    page.name, page.status && h('span', null, page.status)), document.body)
}

function useIslandTrack(track, size, expanded, focus, overflow, menuOpen) {
  useLayoutEffect(() => {
    track.current.scrollLeft = 0
  }, [track, expanded, size])

  useLayoutEffect(() => {
    if (!focus || menuOpen) return
    const node = track.current
    if (!focus.isConnected || focus.disabled) {
      node.querySelector('button:enabled')?.focus({ preventScroll: true })
      return
    }
    const index = [...node.children].indexOf(focus.closest('.bt-island-item'))
    if (index < 0) return
    const start = Math.round(node.scrollLeft / step)
    node.scrollLeft = Math.max(index - size + 1, Math.min(start, index)) * step
  })

  const scroll = useCallback(direction => {
    const node = track.current
    const cells = [...node.children]
    const positions = cells.length - size + 1
    const start = Math.round(node.scrollLeft / step)
    const next = (start + direction + positions) % positions
    node.scrollLeft = next * step
    const focused = cells.findIndex(cell => cell.contains(document.activeElement))
    if (focused >= 0 && (focused < next || focused >= next + size)) {
      const buttons = cells.slice(next, next + size).map(cell => cell.querySelector('button:enabled'))
      if (direction < 0) buttons.reverse()
      buttons.find(Boolean)?.focus({ preventScroll: true })
    }
  }, [track, size])

  useLayoutEffect(() => {
    if (!overflow || menuOpen) return
    const node = track.current.parentElement
    let distance = 0
    let previousTime = 0
    const wheel = event => {
      if (event.ctrlKey || event.metaKey || event.defaultPrevented) return
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
      if (!delta) return
      event.preventDefault()
      if (event.timeStamp - previousTime > 150 || distance * delta < 0) distance = 0
      previousTime = event.timeStamp
      distance += event.deltaMode ? Math.sign(delta) * step : delta
      if (Math.abs(distance) < step / 2) return
      scroll(Math.sign(distance))
      distance = 0
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [overflow, menuOpen, track, scroll])
  return scroll
}

function NavigationIsland({ entries, selected, slots, notices, menuOpen, trigger, showMenu, activate, inbox }) {
  const track = useRef(null)
  const [noticesOpen, setNoticesOpen] = useState(false)
  const [interaction, setInteraction] = useState({})
  const { pointer, focus, tip } = interaction
  const narrow = slots < 3
  const held = menuOpen || noticesOpen || inbox.expanded
  const expanded = Boolean(pointer || focus || held)
  const compact = narrow ? [selected, ...entries.filter(page => page.id === 'new')] : entries.filter(page => page.compact)
  // Add a pair of seats or none. A single extra seat would shift every target by half a step.
  const wings = slots === 5 && entries.length >= 5
  const count = wings ? 5 : compact.length
  const size = expanded ? count : compact.length
  const expandedPages = wings ? entries : [...compact, ...entries.filter(page => !compact.includes(page))]
  const pages = expanded ? expandedPages : compact
  // A pair of wings changes the track's origin. Keep the highlight relative to its centre.
  const current = pages.indexOf(selected)
  const offset = (current - (size - 1) / 2) * step
  const hinted = !held && pages.find(page => page.id === tip?.dataset.page)
  const overflow = expanded && entries.length > count
  const fullWidth = count * step + 2 * (entries.length > count ? scrollEdge : edge)
  const scroll = useIslandTrack(track, size, expanded, focus, overflow, held)

  function scrollButton(direction, label, icon) {
    return h('button', { type: 'button', className: 'bt-island-scroll', 'aria-label': label,
      disabled: held, onMouseDown: event => event.preventDefault(), onClick: () => scroll(direction),
    }, h(icon))
  }
  function enter(event) {
    if (!event.currentTarget.contains(event.target)) return
    const button = event.target.closest('button')
    setInteraction(previous => ({ ...previous, pointer: true, tip: button }))
  }
  function openPinMenu(event, page) {
    event.preventDefault()
    showMenu(page, event.currentTarget)
  }
  return h('div', { className: 'bt-island', 'data-expanded': expanded, 'data-narrow': narrow, 'data-overflow': overflow,
    'data-wings': expanded && wings,
    style: { '--bt-island-step': step + 'px', '--bt-island-edge': (overflow ? scrollEdge : edge) + 'px',
      '--bt-island-width': fullWidth + 'px', '--bt-island-scale': expanded ? 1 : (size * step + 2 * edge) / fullWidth },
    onPointerOver: enter,
    onPointerLeave: () => {
      setInteraction(previous => ({ ...previous, pointer: false, tip: previous.focus }))
    },
    onFocus: event => {
      if (!event.currentTarget.contains(event.target)) return
      const button = event.target
      setInteraction(previous => ({ ...previous, focus: button, tip: button }))
    },
    onBlur: event => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setInteraction(previous => ({ ...previous, focus: null, tip: previous.pointer ? previous.tip : null }))
      }
    },
  }, overflow && scrollButton(-1, t('Scroll left'), ChevronLeftIcon),
  h('div', { className: 'bt-island-track', ref: track,
    style: { width: size * step, '--bt-current-offset': current >= 0 ? offset + 'px' : undefined },
    onKeyDown: navigateByKey,
    onScroll: () => {
      setInteraction(previous => previous.tip === previous.focus ? previous : { ...previous, tip: previous.focus })
    },
  }, pages.map(page => {
    const actions = page.id === 'actions'
    const work = page.id === 'work'
    const badge = page.id === 'main' && notices?.items.length > 0
    return h('div', { className: 'bt-island-item', key: page.id, 'data-entry': page.id },
      h('button', { type: 'button', 'data-page': page.id,
        'aria-label': page.name, 'aria-current': page.selected ? 'page' : undefined,
        'aria-description': page.status || undefined, 'aria-busy': page.busy || undefined,
        'aria-keyshortcuts': page.id === 'main' ? 'Control+l Meta+l' : undefined,
        'aria-haspopup': actions ? 'menu' : undefined, 'aria-expanded': actions ? menuOpen && trigger === page.id : undefined,
        disabled: (!page.open && !actions) || page.busy,
        onClick: event => {
          if (inbox.expanded) inbox.hide()
          if (actions) showMenu(page, event.currentTarget)
          else activate(page)
        },
        onContextMenu: page.pin ? event => openPinMenu(event, page) : undefined,
        onKeyDown: event => {
          if (event.nativeEvent.isComposing) return
          if (page.pin && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) openPinMenu(event, page)
          if (actions && event.key === 'ArrowDown') {
            event.preventDefault()
            showMenu(page, event.currentTarget)
          }
        },
        ...(work ? inbox.seat : {}),
      }, h(page.icon), page.status && !badge && !(work && inbox.badge) && h('span', { className: 'bt-island-dot', 'aria-hidden': true },
        page.count ? (page.count > 99 ? '99+' : page.count) : null)),
      work && inbox.badge,
      badge ? h(NotificationList, { ...notices, onExpandedChange: setNoticesOpen }) : null)
  })), overflow && scrollButton(1, t('Scroll right'), ChevronRightIcon),
  hinted && h(PageHint, { button: tip, page: hinted, expanded }), inbox.panel)
}

function PageBar({ actions, current, title, unread, pending, workPending, decisionCount, healthLabel, conversationCreating,
  modalOpen, children, conversation, views, notices, workInbox }) {
  const [pinned, setPinned] = useState(readPins)
  const [editing, setEditing] = useState(false)
  const [trigger, setTrigger] = useState(null)
  const menu = useAnchoredMenu({ dismiss: modalOpen, minWidth: trigger === 'actions' ? 264 : 200 })
  const inbox = useWorkInbox(workInbox, modalOpen || menu.isOpen || editing)
  const count = inbox.count ?? decisionCount
  const active = current === 'main' ? views?.entries.find(view => view.active) : null
  const currentTitle = title ?? conversation?.title
  const primary = [
    { id: 'collaboration', name: t('Collaboration overview'), icon: PeopleIcon, open: actions.openCollaboration,
      status: pending && t('Needs your decision') },
    { id: 'main', name: t('Conversation'), icon: ChatsIcon, open: actions.openMain, compact: true,
      status: unread && t('Unread activity') },
    { id: 'work', name: t('Work'), icon: FolderIcon, open: actions.openWork, compact: true, count,
      status: count ? t('Pending decisions · {count}', { count }) : workPending && t('Needs attention') },
    { id: 'health', name: t('Dashboard'), icon: GaugeIcon, open: actions.openHealth, compact: true, status: healthLabel },
    { id: 'new', name: t('New conversation'), icon: PlusIcon, open: actions.createConversation,
      busy: conversationCreating, status: conversationCreating && t('Creating…') },
  ].filter(page => page.id !== 'new' || page.open).map(page => ({ ...page, selected: !active && current === page.id }))
  function pinnable(page) {
    return { ...page, pinned: pinned.includes(page.id), pin: enabled => {
      const next = enabled ? [...pinned, page.id] : pinned.filter(id => id !== page.id)
      setPinned(next)
      try { window.localStorage.setItem(pinnedKey, JSON.stringify(next)) } catch { /* Storage can be disabled. */ }
    } }
  }
  const extras = (views?.entries ?? []).map(view => ({ id: 'view:' + view.id, name: view.label, icon: PlugIcon,
    selected: active === view, pinned: view.pinned, open: () => views.onOpen(view.id),
    pin: views.onPinnedChange && (enabled => views.onPinnedChange(view.id, enabled)) }))
  if (actions.openActivity) extras.unshift(pinnable({ id: 'activity', name: t('Activity'), icon: ClockIcon,
    open: actions.openActivity, selected: current === 'activity' }))
  const entries = primary.map(page => page.id === 'health' ? pinnable(page) : page)
  if (conversation) entries.push({ id: 'actions', name: t('Conversation actions'), icon: SlidersIcon })
  entries.push(...extras.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))))
  const selected = entries.find(page => page.selected) ?? entries.find(page => page.id === 'main')
  const target = entries.find(page => page.id === trigger)
  const previousPage = useRef(selected.id)
  useLayoutEffect(() => {
    if (previousPage.current !== selected.id || !target) {
      if (menu.isOpen) menu.close()
      setEditing(false)
      previousPage.current = selected.id
    }
  }, [selected.id, target?.id])
  useEffect(() => {
    if (menu.isOpen && menu.shownPlace) menu.menu.current?.querySelector('[role^=menuitem]')?.focus({ preventScroll: true })
  }, [menu.isOpen, Boolean(menu.shownPlace), trigger])

  function showMenu(page, button) {
    if (menu.isOpen && trigger === page.id) return menu.close()
    menu.button.current = button
    setTrigger(page.id)
    menu.open()
  }
  function activate(page) {
    if (menu.isOpen) menu.close()
    page.open()
  }
  const label = target?.pin ? t(target.pinned ? 'Unpin {page}' : 'Pin {page}', { page: target.name }) : t('Conversation actions')
  const popup = menu.shownPlace && target ? createPortal(h('div', {
    className: 'bt-pages-menu', ref: menu.menu, role: 'menu', 'aria-label': label,
    style: menu.shownPlace, inert: !menu.isOpen, 'data-leaving': menu.leaving || undefined,
    onKeyDown: event => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        event.stopPropagation()
        menu.close()
      } else focusMenuItem(event, menu.menu.current)
    },
  }, target.pin ? h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-label': label, 'aria-checked': target.pinned,
    onClick: () => { menu.close(); target.pin(!target.pinned) } }, h(PinIcon), label)
    : conversation && h('div', { className: 'bt-pages-menu-group', role: 'group', 'aria-label': label },
      h(ConversationActions, { item: conversation.item, access: conversation.access, open: menu.isOpen, close: menu.close },
        conversation.onRename ? h('button', { type: 'button', role: 'menuitem', 'data-menu-action': 'rename',
          onClick: () => { menu.close(); setEditing(true) } }, h(PencilIcon), t('Rename')) : null,
        conversation.onFork ? h(ConversationForkAction, { item: conversation.item,
          onFork: conversation.onFork, close: menu.close }) : null,
        conversation.onOpenOrigin && conversation.item.fork ? h('button', { type: 'button', role: 'menuitem',
          title: t('Open original conversation'), onClick: () => { menu.close(); conversation.onOpenOrigin(conversation.item.fork) } },
        h(ChatsIcon), t('Branched after message {number}', { number: conversation.item.fork.sequence })) : null))), document.body) : null
  const heading = editing && conversation?.onRename
    ? h(RenameField, { item: conversation.item, onSave: conversation.onRename,
      onCancel: () => { setEditing(false); menu.button.current?.focus() } })
    : currentTitle && h('strong', { className: 'bt-page-title', title: currentTitle }, currentTitle)
  const bar = useRef(null)
  const location = !selected.compact && selected
  const slots = useHeaderSpace(bar, currentTitle, location?.name, children, entries.length)
  return h('div', { className: 'bt-workbench-nav', 'data-window-drag': '' },
    h('nav', { className: 'bt-pages', ref: bar, 'aria-label': t('Workspace pages') },
      h('span', { className: 'bt-page-heading' },
        location && !editing && h('strong', { className: 'bt-page-location', title: location.name }, location.name), heading),
      h(NavigationIsland, { entries, selected, activate, slots, notices, inbox, showMenu, trigger, menuOpen: menu.isOpen || editing }),
      h('span', { className: 'bt-workbench-tools' }, children)),
    popup)
}

export const WORKBENCH_CSS = `
${WORK_INBOX_CSS}
.bt-workbench-panel{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;box-sizing:border-box;font:var(--bt-font-body)/1.5 var(--bt-font);color:var(--bt-ink);background:var(--bt-main)}
.bt-workbench-panel>:is(.bt-main-conversation,.bt-observation){height:auto;flex:1;min-height:0}
.bt-workbench-nav{display:flex;align-items:center;gap:16px;box-sizing:border-box;min-width:0;max-width:100%;font:var(--bt-font-body)/var(--bt-line-heading) var(--bt-font);color:var(--bt-ink);flex:none;-webkit-app-region:drag;container-type:inline-size}
.bt-workbench-nav :is(button,input,.bt-conversation-edit,.bt-island){-webkit-app-region:no-drag}
.bt-workbench-nav>.bt-pages{margin-inline:var(--bt-leading-inset,0px) var(--bt-caption-inset,0px)}
.bt-workbench-panel>.bt-workbench-nav{min-height:54px;padding:8px 18px 8px max(18px,var(--dsh-frame-leading-clearance,0px));border-bottom:1px solid var(--bt-line);background:var(--bt-main)}
.bt-pages{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:12px;min-width:0;flex:1;width:100%}
.bt-pages button,.bt-pages-menu button{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:7px;min-height:35px;min-width:34px;max-width:100%;padding:6px 11px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:var(--bt-ink-2);font:inherit;font-weight:500;cursor:pointer;-webkit-app-region:no-drag;transition:background-color var(--bt-duration-fast),color var(--bt-duration-fast),scale var(--bt-duration-base) var(--bt-ease-spring)}
.bt-pages button>svg,.bt-pages-menu button>svg{width:17px;height:17px;flex:none}
.bt-pages button:hover,.bt-pages-menu button:hover,.bt-pages button[aria-expanded=true]{background:var(--bt-hover);color:var(--bt-ink)}
.bt-pages button[aria-current],.bt-pages-menu :is([aria-checked=true],[aria-current]){background:var(--bt-active);color:var(--bt-accent-text);font-weight:600}
.bt-pages button:focus-visible,.bt-pages-menu button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-page-heading,.bt-workbench-tools{display:flex;align-items:center;gap:8px;min-width:0}
.bt-page-title,.bt-page-location,.bt-workbench-tools>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-page-title,.bt-page-location{font-weight:600}
.bt-page-location{flex:0 0 auto;max-width:100%}
.bt-page-location+.bt-page-title{font-weight:400;color:var(--bt-ink-2)}
.bt-page-heading>.bt-conversation-edit{flex:1;min-width:0}
.bt-island{position:relative;isolation:isolate;display:flex;align-items:center;padding:2px var(--bt-island-edge);-webkit-app-region:no-drag}
.bt-island::before{content:'';position:absolute;z-index:-1;pointer-events:none;inset:2px auto 2px 50%;width:var(--bt-island-width);translate:-50% 0;scale:var(--bt-island-scale) 1;box-sizing:border-box;border:1px solid var(--bt-line);border-radius:var(--bt-radius-pill);corner-shape:round;background:var(--bt-surface-raised);box-shadow:var(--bt-shadow-md)}
.bt-island[data-overflow=true]::before{
  --bt-fade-low:color-mix(in srgb,var(--bt-ink) 18%,transparent);
  --bt-fade-high:color-mix(in srgb,var(--bt-ink) 65%,transparent);
  mask-image:linear-gradient(to right,transparent,var(--bt-fade-low) 10%,var(--bt-fade-high) 23%,var(--bt-ink) 36%,var(--bt-ink) 64%,var(--bt-fade-high) 77%,var(--bt-fade-low) 90%,transparent);
  mask-clip:no-clip
}
.bt-island .bt-island-scroll{position:absolute;width:var(--bt-island-edge);min-width:0;height:36px;padding:0;border-radius:999px;corner-shape:round}
.bt-island .bt-island-scroll:first-child{left:0}
.bt-island .bt-island-scroll:last-child{right:0}
.bt-island .bt-island-scroll>svg{width:18px;height:18px;pointer-events:none}
.bt-island-track{position:relative;display:flex;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;scroll-behavior:auto;scroll-snap-type:x mandatory}
.bt-island-track:has([data-page][aria-current])::before{content:'';position:absolute;pointer-events:none;inset-block:4px;left:50%;width:calc(var(--bt-island-step) - 6px);transform:translateX(calc(var(--bt-current-offset) - 50%));border-radius:var(--bt-radius-pill);corner-shape:round;background:var(--bt-active)}
.bt-island-item{position:relative;flex:none;width:var(--bt-island-step);height:44px;scroll-snap-align:start}
.bt-pages .bt-island button[data-page]{position:relative;box-sizing:border-box;width:100%;height:100%;padding:0;border-radius:var(--bt-radius-pill);corner-shape:round;background:transparent}
.bt-island button[data-page]:enabled:is(:hover,:focus-visible,[aria-expanded=true]):not([aria-current])::before{content:'';position:absolute;inset:4px 3px;background:var(--bt-surface-hover);border-radius:inherit;corner-shape:round}
.bt-island button[data-page]>svg{position:relative;width:20px;height:20px;pointer-events:none}
.bt-island button:disabled{cursor:default;color:var(--bt-ink-3)}
.bt-island button[aria-busy=true]{cursor:progress}
.bt-island-dot{position:absolute;top:4px;right:6px;width:8px;height:8px;border-radius:var(--bt-radius-pill);corner-shape:round;background:var(--bt-accent);box-shadow:0 0 0 1.5px var(--bt-surface-raised);pointer-events:none}
.bt-island :is([data-page=collaboration],[data-page=work]) .bt-island-dot{background:var(--bt-warn)}
.bt-island [data-page=work] .bt-island-dot:not(:empty){display:grid;place-items:center;box-sizing:border-box;top:1px;right:0;width:auto;min-width:16px;height:16px;padding-inline:4px;font:600 var(--bt-font-caption)/1 var(--bt-font);font-variant-numeric:tabular-nums;color:var(--bt-card)}
.bt-island [data-page=health] .bt-island-dot{background:var(--bt-danger)}
.bt-island-hint{position:fixed;z-index:1000;translate:-50% 0;pointer-events:none;width:max-content;max-width:min(240px,calc(100vw - 40px));padding:6px 10px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-surface-raised);color:var(--bt-ink);box-shadow:var(--bt-shadow-md);font:500 var(--bt-font-small)/1.5 var(--bt-font);text-align:center;overflow-wrap:anywhere}
.bt-island-hint span{display:block;color:var(--bt-ink-2);font-weight:400}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-workbench-panel>:not(.bt-workbench-nav,.bt-collab-nav){animation:bt-surface-enter var(--bt-duration-enter) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-island::before{transition:${spring(SPRING_SHAPE, 'scale')}}
  body:not([data-bt-motion=quiet]) .bt-island-track::before{transition:${spring(SPRING_TAP, 'transform')}}
  body:not([data-bt-motion=quiet]) .bt-island-hint{animation:bt-island-hint-in var(--bt-duration-fast) var(--bt-ease-out)}
  .bt-island[data-wings=true] .bt-island-item:first-child{--bt-enter-from:20px}
  .bt-island[data-wings=true] .bt-island-item:nth-child(5){--bt-enter-from:-20px}
  body:not([data-bt-motion=quiet]) .bt-island[data-wings=true] .bt-island-item:is(:first-child,:nth-child(5)) button>:is(svg,.bt-island-dot),
  body:not([data-bt-motion=quiet]) .bt-island-scroll>svg{animation:bt-island-enter ${SPRING_TAP.duration}ms ${SPRING_TAP.easing}}
}
@keyframes bt-island-enter{from{opacity:0;transform:translateX(var(--bt-enter-from,0px))}to{opacity:1;transform:none}}
@keyframes bt-island-hint-in{from{opacity:0;transform:translateY(-4px)}}
.bt-workbench-tools{grid-column:3;grid-row:1;justify-content:flex-end;gap:4px}
@container (max-width:360px){
  .bt-pages .bt-workbench-tools:not(:empty){grid-row:2;grid-column:1/-1;justify-content:flex-start;margin-right:0}
  .bt-pages:has(.bt-conversation-edit) .bt-page-heading{grid-column:1/-1;grid-row:2}
  .bt-pages:has(.bt-conversation-edit) .bt-island{grid-column:2;grid-row:1}
  .bt-pages:has(.bt-conversation-edit) .bt-workbench-tools:not(:empty){grid-row:3}
}
.bt-pages-menu{position:fixed;z-index:1000;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;padding:6px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-card);background:var(--bt-surface-raised);box-shadow:var(--bt-shadow-lg);font:var(--bt-font-body)/1.4 var(--bt-font);transform-origin:top center}
.bt-pages-menu-group{display:flex;flex-direction:column;gap:2px;min-width:0}
.bt-pages-menu [role=menuitem]{flex:1;min-width:0;justify-content:flex-start;gap:10px;overflow-wrap:anywhere;color:var(--bt-ink)}
.bt-pages-menu [role=menuitem] span{min-width:0;overflow-wrap:anywhere;text-align:start}
.bt-pages-menu [role=menuitemcheckbox]{min-width:34px;padding-inline:8px}
.bt-pages-menu [data-separator-before]{margin-top:4px;border-top:1px solid var(--bt-line)}
.bt-pages-menu[data-leaving]{opacity:0;pointer-events:none}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-pages-menu{animation:bt-menu-enter var(--bt-duration-base) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) .bt-pages-menu[data-leaving]{scale:.985;transition:opacity var(--bt-duration-fast),scale var(--bt-duration-fast)}
}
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
body[data-bt-motion=quiet] :is(.bt-pages button,.bt-pages-menu button,.bt-soft){transition:none}
@media(prefers-reduced-motion:reduce){:is(.bt-pages button,.bt-pages-menu button,.bt-soft){transition:none}}
@media(max-width:1151px){.bt-workbench-nav{gap:8px}.bt-pages{gap:8px}.bt-pages button{padding-inline:8px}}
`
