import { createElement as h, Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { GlobeIcon, PeopleIcon, PlugIcon } from './icons.js'
import { t } from './i18n.js'

export function HostConnectionMenu({ wide, modalOpen, canCreateConversation, instanceId, leaveDrawer, openConnection, openClients }) {
  const { button, menu, isOpen, open, close, leaving, shownPlace } = useAnchoredMenu({
    compact: !wide, dismiss: modalOpen, align: 'start', minWidth: 248,
  })
  const id = useId()
  const [status, setStatus] = useState(null)
  const [retry, setRetry] = useState(0)
  const launch = useRef(null)
  const label = t('Host connection')

  // The shell's command label is localized and does not describe the client's grant.
  useLayoutEffect(() => {
    if (!isOpen) return undefined
    let current = true
    setStatus(null)
    const read = async () => {
      try {
        const connection = await window.dsSuperagentApp?.productClient?.status()
        if (!current) return
        if (connection?.connected === false) {
          setStatus({ remote: false, instance: instanceId })
        } else if (connection?.connected === true && Array.isArray(connection.capabilities)
          && connection.capabilities.includes('read')) {
          setStatus({ remote: true, instance: connection.instanceId, command: connection.capabilities.includes('command') })
        } else setStatus({ unavailable: true })
      } catch {
        if (current) setStatus({ unavailable: true })
      }
    }
    void read()
    return () => { current = false }
  }, [isOpen, retry, instanceId, canCreateConversation])
  useEffect(() => {
    if (isOpen && shownPlace) (menu.current?.querySelector('[role=menuitem]') ?? menu.current)?.focus({ preventScroll: true })
  }, [isOpen, Boolean(shownPlace), status])
  useEffect(() => {
    if (!modalOpen || !launch.current) return undefined
    const { trigger, restore } = launch.current
    launch.current = null
    const dialog = document.querySelector('.bt-main-connect-dialog')
    if (!dialog) return undefined
    if (!dialog.contains(document.activeElement)) dialog.querySelector('.bt-settings-close')?.focus()
    return () => {
      // Let the Escape event finish before the drawer starts listening again.
      if (restore) requestAnimationFrame(restore)
      else if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [modalOpen])

  const onKeyDown = event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation() }
      close()
    } else focusMenuItem(event, menu.current)
  }
  const manage = () => {
    close()
    launch.current = { trigger: button.current, restore: leaveDrawer(button.current) }
    openConnection()
  }
  const access = status?.remote && (status.command ? t('Read and command') : t('Read-only'))
  const summary = !status ? t('Loading…') : status.unavailable ? t('Host status unavailable')
    : [status.remote ? t('Remote Host') : t('Local Host'), status.instance, access].filter(Boolean).join(' · ')
  const action = (text, Icon, onClick) => h('button', { type: 'button', role: 'menuitem', tabIndex: -1,
    'aria-describedby': `${id}-status`, onClick }, h(Icon), text)
  return h(Fragment, null,
    h('button', { ref: button, type: 'button', className: 'bt-sidebar-action bt-host-connection',
      title: label, 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': isOpen,
      'aria-controls': isOpen ? id : undefined, onClick: isOpen ? close : open,
      onKeyDown: event => {
        if (event.key === 'ArrowDown' && !isOpen) { event.preventDefault(); open() }
      } }, h(GlobeIcon), wide ? h('span', null, label) : null),
    shownPlace ? createPortal(h('div', { id, ref: menu, role: 'menu', tabIndex: -1, 'aria-label': label,
      className: 'bt-menu bt-host-menu', style: shownPlace, onKeyDown, inert: leaving,
      'aria-hidden': leaving || undefined, 'data-leaving': leaving || undefined, 'data-rail': !wide || undefined },
    h('div', { id: `${id}-status`, role: 'status' }, summary),
    status?.unavailable ? action(t('Retry'), GlobeIcon, () => setRetry(value => value + 1)) : null,
    status && !status.unavailable ? action(status.remote ? t('Connection details') : t('Connect to Host'), PlugIcon, manage) : null,
    status?.remote === false && openClients ? action(t('Remote clients'), PeopleIcon, () => {
      close()
      openClients(button.current)
    }) : null), document.body) : null)
}
