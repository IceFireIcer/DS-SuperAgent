import { createElement as h, useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { ClockIcon, ConnectorIcon, GaugeIcon, GearIcon, SideIcon, SlidersIcon, SwitchIcon } from './icons.js'
import { t } from './i18n.js'

const destinations = [
  ['Usage', GaugeIcon, 'usage-overview'],
  ['Models and API keys', SlidersIcon, 'models'],
  ['Connectors', ConnectorIcon, 'connectors'],
  ['IM', SideIcon, 'im'],
  ['Automation tasks', ClockIcon, 'scheduled-tasks'],
  ['Settings', GearIcon, 'overview'],
]

export function SuperagentAccountFooter({ wide, modalOpen, signIn, openClassic, openSettings, remote }) {
  const menuId = useId()
  const [drawer, setDrawer] = useState(null)
  const { isOpen, shownPlace, leaving, button, menu, open, close } = useAnchoredMenu({
    compact: !wide, dismiss: modalOpen, align: 'start', minWidth: 224,
  })
  useEffect(() => {
    if (isOpen && shownPlace) menu.current?.querySelector('[role=menuitem]')?.focus({ preventScroll: true })
  }, [isOpen, Boolean(shownPlace)])

  const onKeyDown = event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.key === 'Tab') { close(); return }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else focusMenuItem(event, menu.current)
  }
  const item = (label, Icon, action) => h('button', { key: label, type: 'button', role: 'menuitem', tabIndex: -1,
    onClick: () => { close(); action() } }, h(Icon), h('span', { className: 'bt-menu-label' }, t(label)))
  const showMenu = event => {
    event.preventDefault()
    if (isOpen) return
    // Keep the shortcuts in the modal drawer's stacking and focus scope.
    setDrawer(event.currentTarget.closest('[role="dialog"][aria-modal="true"]'))
    open()
  }
  const goTo = (event, page) => {
    if (isOpen) close()
    openSettings(page, { trigger: event.currentTarget })
  }
  const launcher = (label, Icon, page, props) => h('button', { type: 'button', className: 'bt-sidebar-action',
    'aria-label': t(label), title: t(label), onClick: event => goTo(event, page), ...props },
  h(Icon), wide ? h('span', null, t(label)) : null)
  const shortcuts = t('Right-click or press Shift+F10 for account shortcuts')

  return h('div', { className: 'bt-product-footer', role: 'group', 'aria-label': t('Account'), 'data-rail': !wide || undefined },
    launcher('Settings', GearIcon, 'overview', {
      ref: button, 'data-superagent-settings-trigger': '', title: `${t('Settings')} · ${shortcuts}`,
      'aria-description': shortcuts, 'aria-keyshortcuts': 'Shift+F10 ContextMenu ArrowDown', 'aria-expanded': isOpen,
      'aria-controls': isOpen ? menuId : undefined, onContextMenu: showMenu,
      onKeyDown: event => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10') || event.key === 'ArrowDown') showMenu(event)
      },
    }),
    launcher('Connectors', ConnectorIcon, 'connectors'),
    launcher('IM', SideIcon, 'im'),
    launcher('Providers', SlidersIcon, 'providers'),
    shownPlace ? createPortal(h('div', { ref: menu, id: menuId, className: 'bt-menu bt-menu-up bt-account-menu', role: 'menu',
      'aria-label': t('Account'), inert: leaving, 'aria-hidden': leaving || undefined,
      'data-leaving': leaving ? '' : undefined, style: shownPlace, onKeyDown },
    destinations.filter(([, , page]) => !remote || !['usage-overview', 'scheduled-tasks'].includes(page))
      .map(([label, Icon, page]) => item(label, Icon, () => openSettings(page, { trigger: button.current }))),
    openClassic || signIn ? h('div', { className: 'bt-menu-sep', role: 'separator' }) : null,
    openClassic ? item('Classic Agent mode', SwitchIcon, openClassic) : null,
    signIn ? item('Sign in to DeepSeek', SlidersIcon, signIn) : null), drawer ?? document.body) : null)
}
