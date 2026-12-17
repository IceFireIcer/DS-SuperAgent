import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { canReadDevices, DeviceInventory, deviceScopeKey, HostConnectionSummary } from './device-settings.js'
import { CloseIcon } from './icons.js'
import { t } from './i18n.js'

function HostForm({ busy, connect, cancel, form }) {
  const credential = useRef(null)
  const clearCredential = () => { credential.current.value = '' }
  useLayoutEffect(() => {
    const fields = form.current
    fields.elements.address.focus()
    return () => fields.reset()
  }, [form])
  return h('form', { className: 'bt-main-connect-body', ref: form, autoComplete: 'off', onSubmit: connect },
    h('label', { htmlFor: 'product-host-address' }, t('Host address')),
    h('input', { id: 'product-host-address', name: 'address', type: 'url', required: true, disabled: busy,
      placeholder: 'https://host.example:8443', spellCheck: false, onInput: clearCredential }),
    h('label', { htmlFor: 'product-host-instance' }, t('Instance')),
    h('input', { id: 'product-host-instance', name: 'instanceId', required: true, disabled: busy,
      maxLength: 128, defaultValue: 'personal', spellCheck: false, onInput: clearCredential }),
    h('label', { htmlFor: 'product-host-credential' }, t('Client credential')),
    h('input', { id: 'product-host-credential', name: 'credential', ref: credential, type: 'password', required: true,
      autoComplete: 'off', disabled: busy }),
    h('p', { className: 'bt-main-status' }, t('Use HTTPS or an authorized local SSH tunnel. The credential stays in this app process until disconnect or quit.')),
    h('div', { className: 'bt-ps-actions' },
      h('button', { type: 'submit', className: 'bt-soft bt-send', disabled: busy }, busy ? t('Connecting…') : t('Connect')),
      h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: cancel }, t('Cancel'))))
}

function ConnectionDetails({ connection, instanceId, runtime, call, onClose, onChanged }) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refreshRequired, setRefreshRequired] = useState(false)
  const [error, setError] = useState('')
  const close = useRef(null)
  const action = useRef(null)
  const form = useRef(null)
  const pending = useRef(null)
  const remote = connection?.connected === true
  const instance = remote ? connection.instanceId : instanceId
  const bridge = window.dsSuperagentApp?.productClient
  const ready = bridge && !refreshRequired && canReadDevices(connection, instance)
  useLayoutEffect(() => {
    const previous = document.activeElement
    close.current.focus({ preventScroll: true })
    return () => {
      pending.current = null
      if (previous?.isConnected && !previous.closest('[hidden],[inert],[aria-hidden=true]')) previous.focus({ preventScroll: true })
    }
  }, [])
  const cancel = () => {
    setEditing(false)
    setError('')
    action.current?.focus()
  }
  const dismiss = () => {
    form.current?.reset()
    pending.current = null
    onClose()
  }
  const change = async event => {
    event.preventDefault()
    if (pending.current || !ready) return
    const request = {}
    pending.current = request
    setBusy(true)
    setError('')
    let next
    try {
      if (remote) next = await bridge.disconnect()
      else {
        const fields = form.current.elements
        const operation = bridge.connect({ address: fields.address.value.trim(), instanceId: fields.instanceId.value.trim(),
          credential: fields.credential.value.trim() })
        form.current.reset()
        next = await operation
      }
      // Closing the dialog does not cancel a successful desktop switch. The shell still needs its public identity.
      if (remote) next = { connected: false }
      else {
        if (!next?.connected || !canReadDevices(next, next.instanceId)) throw new Error()
        const { address, instanceId, client, capabilities } = next
        next = { connected: true, address, instanceId, client: { id: client.id, label: client.label }, capabilities }
      }
    } catch {
      if (pending.current !== request) return
      pending.current = null
      form.current?.reset()
      setBusy(false)
      setError(remote ? t('Could not disconnect from the Host.') : t('Connection failed. Check the Host address, instance and credential.'))
      return
    }
    try {
      await onChanged(next)
      if (pending.current === request) dismiss()
    } catch {
      if (pending.current !== request) return
      pending.current = null
      setBusy(false)
      setEditing(false)
      setRefreshRequired(true)
      setError(t('Connection changed. Refresh the Host status.'))
    }
  }
  useLayoutEffect(() => {
    if (busy) close.current.focus({ preventScroll: true })
    else if (error) (form.current?.elements.address ?? action.current ?? close.current).focus()
  }, [busy, error])
  const onKeyDown = event => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    } else if (event.key === 'Tab') {
      const fields = [...event.currentTarget.querySelectorAll('button:enabled, input:enabled')]
      const first = fields[0]
      const last = fields.at(-1)
      if (event.target === (event.shiftKey ? first : last)) {
        event.preventDefault()
        const next = event.shiftKey ? last : first
        next.focus()
      }
    }
  }
  return h('div', { className: 'bt-settings-layer' },
    h('div', { className: 'bt-scrim', onMouseDown: dismiss }),
    h('div', { className: 'bt-settings bt-main-connect-dialog', role: 'dialog', 'aria-modal': true,
      'aria-label': t('Host connection'), onKeyDown },
      h('div', { className: 'bt-settings-main' },
        h('div', { className: 'bt-settings-head' }, h('h2', null, t('Host connection'))),
        h('div', { className: 'bt-main-connect-body' },
          h(HostConnectionSummary, { instanceId: instance, connection, runtime, dialog: true }),
          remote ? h('p', { className: 'bt-main-status' }, t('An independent Host can continue after you disconnect while its process, storage and required devices are available.')) : null,
          ready ? h('button', { type: 'button', className: 'bt-soft', ref: action, disabled: busy,
            'aria-expanded': remote ? undefined : editing,
            onClick: remote ? change : () => editing ? cancel() : setEditing(true) }, remote ? t('Disconnect') : t('Connect to Host'))
            : !error ? h('p', { role: 'status' }, t('Host status unavailable')) : null,
          error ? h('p', { className: 'bt-main-error', role: 'alert' }, error) : null),
        editing && ready && !remote ? h(HostForm, { busy, form, connect: change, cancel }) : null,
        ready && call && instance && !editing && !busy && (!instanceId || instanceId === instance)
          ? h('div', { className: 'bt-main-connect-body' }, h(DeviceInventory, { call, instanceId: instance })) : null,
        h('button', { type: 'button', ref: close, className: 'bt-settings-close', 'aria-label': t('Close connection'),
          onClick: dismiss }, h(CloseIcon)))))
}

export function HostConnectionDialog(props) {
  return h(ConnectionDetails, { ...props, key: deviceScopeKey(props) })
}
