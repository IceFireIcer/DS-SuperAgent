import { createContext, createElement as h, Fragment, useCallback, useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { ChannelReceipts, CHANNEL_RECEIPTS_CSS } from './channel-receipts.js'
import { t } from './i18n.js'
import { FieldRow, StatusChip } from './product-settings-components.js'

const deniedCodes = new Set(['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
  'ACTOR_NOT_ALLOWED', 'HTTP_401', 'HTTP_403', 'ACCESS_DENIED'])
const denialMessages = ['Access denied.', 'This client credential was revoked.', 'The client credential is not valid.',
  'This client is not authorized for the requested Instance and capability.']
const ReceiptAccess = createContext(null)

function receiptBinding(endpoint, result) {
  if (endpoint === 'connector-registry') return result.items?.map(row => [row.provider, row.revision, row.state, row.sourceConfigured])
  if (endpoint === 'mailbox-account') return result.items?.map(row => [row.id, row.revision])
  if (endpoint === 'im-accounts') return result.accounts?.map(row => [row.platform, row.accountId, row.revision, row.configured,
    row.paused, row.paired, row.pairs?.map(pair => pair.pairId)])
  if (endpoint === 'phone-status') return [result.on, result.phones?.map(row => [row.id, row.pairedAt, row.command])]
}

export function settingsConflict() {
  return Object.assign(new Error(t('The settings changed. Review the latest values before saving.')), { code: 'CONFIG_REVISION_CONFLICT' })
}

export function ConnectorPage({ component, localOnly, ...props }) {
  const { binding, remote } = props
  const readOnly = Boolean(remote || props.readOnly || binding?.readOnly)
  if (!binding?.instanceId || readOnly && localOnly) return h('p', { role: 'status' }, t('Open these settings on the Host to continue.'))
  const key = JSON.stringify([binding.instanceId, binding.clientId, binding.conversationId, remote, readOnly,
    props.initialSection, props.platform, props.initialService, props.initialProvider, props.initialAccount, props.addCustom,
    props.scopeKey ?? props.scope])
  return h(AuthorizedPage, { ...props, key, component, localOnly, readOnly, instanceId: binding.instanceId })
}

function AuthorizedPage({ component, call, onRevoked, localOnly, ...props }) {
  const [lost, setLost] = useState(false)
  const [receiptScope, setReceiptScope] = useState('')
  const node = useRef(null)
  const restoreFocus = useRef(false)
  const lifetime = useRef(null)
  const revoked = useRef(onRevoked)
  useLayoutEffect(() => { revoked.current = onRevoked })
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [call])
  useLayoutEffect(() => {
    if (lost && restoreFocus.current) node.current?.focus()
  }, [lost])
  const invoke = useCallback(async (endpoint, payload = {}, signal) => {
    const owner = lifetime.current.signal
    const active = signal ? AbortSignal.any([owner, signal]) : owner
    active.throwIfAborted()
    try {
      const allowedRead = endpoint === 'connector-registry' || endpoint === 'channel-receipts' || endpoint === 'im-accounts' && payload.operation === 'list'
        || endpoint === 'connector-x' && payload.action === 'status'
        || (endpoint === 'mailbox-account' || endpoint === 'mailbox-rule') && payload.action === 'list'
      if (props.readOnly && !allowedRead) {
        throw Object.assign(new Error(), { code: 'SOURCE_NOT_AUTHORIZED' })
      }
      const request = { ...payload, instanceId: props.instanceId }
      // Resource grants carry the grantee's own scope. Only the connector protocol requires Main.
      if (endpoint.startsWith('connector-') || endpoint.startsWith('mailbox-') || endpoint === 'channel-receipts') request.scope = { role: 'main' }
      const result = await call(endpoint, request, active)
      active.throwIfAborted()
      if (result?.instanceId && result.instanceId !== props.instanceId || result?.readOnly && localOnly) {
        throw Object.assign(new Error(), { code: 'INSTANCE_NOT_AUTHORIZED' })
      }
      const binding = result && receiptBinding(endpoint, result)
      if (binding) setReceiptScope(JSON.stringify([endpoint, binding]))
      else if (!allowedRead && /^(?:connector-|mailbox-|phone-|im-accounts)/u.test(endpoint)) setReceiptScope('')
      return result
    } catch (failure) {
      active.throwIfAborted()
      if (deniedCodes.has(failure?.code) || denialMessages.some(message => failure?.message?.endsWith(message))) {
        restoreFocus.current = node.current?.contains(node.current.ownerDocument.activeElement)
        lifetime.current.abort()
        setLost(true)
        revoked.current?.(deniedCodes.has(failure.code) ? failure.code : 'ACCESS_DENIED')
      }
      throw failure
    }
  }, [call, props.instanceId, props.readOnly, localOnly])
  return h('div', { className: 'bt-connector-page', ref: node, tabIndex: -1 }, lost
    ? h('p', { role: 'alert' }, t('Access denied.'))
    : h(ReceiptAccess.Provider, { value: { call: invoke, scope: receiptScope } }, h(component, { ...props, call: invoke })))
}

export function ChannelAccess(props) {
  const access = useContext(ReceiptAccess)
  return h(ChannelRow, { ...props, call: access?.call, key: JSON.stringify([props.target, props.readOnly, access?.scope]) })
}

function ChannelRow({ audience, readOnly, target, onOpenReceipts, call }) {
  const [expanded, setExpanded] = useState(false)
  const button = useRef(null)
  const id = useId()
  const close = () => { setExpanded(false); button.current?.focus() }
  return h(Fragment, null,
    h(FieldRow, { label: t('Audience'), hint: audience, control: h('div', { className: 'bt-ps-actions' },
      h(StatusChip, { tone: 'neutral' }, t(readOnly ? 'Read only' : 'Manage connection')),
      target && (onOpenReceipts || call) ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', ref: button,
        'aria-expanded': onOpenReceipts ? undefined : expanded, 'aria-controls': expanded ? id : undefined,
        onClick: () => onOpenReceipts ? onOpenReceipts(target) : setExpanded(!expanded) }, t('View receipts')) : null) }),
    expanded ? h(ChannelReceipts, { id, target, call, close }) : null)
}

// An uncontrolled native input keeps secrets out of form drafts and serialized HTML.
export function SensitiveField({ label, hint, layout, resetKey, ...props }) {
  const input = useRef(null)
  useLayoutEffect(() => {
    const field = input.current
    return () => { field.value = '' }
  }, [resetKey])
  return h(FieldRow, { label, hint, layout, control: h('input', { className: 'bt-bs-input', autoComplete: 'new-password',
    ...props, type: 'password', ref: input, autoCorrect: 'off', autoCapitalize: 'off', spellCheck: false, 'data-sensitive': '' }) })
}

export function takeSecret(field) {
  const value = field.value
  field.value = ''
  return value
}

export const CONNECTOR_SETTINGS_CSS = `
${CHANNEL_RECEIPTS_CSS}
.bt-connector-page{min-width:0;max-width:100%;overflow-wrap:anywhere;color:var(--bt-ink)}
.bt-extension-list>.bt-ps-actions{flex-wrap:wrap}
.bt-extension-list .bt-app-search{min-width:160px;flex:1 1 200px}
.bt-extension-list .bt-extension-row{width:100%;text-align:start;cursor:pointer;border:0;background:transparent;color:inherit;font:inherit;gap:12px}
.bt-extension-row:not(:disabled):is(:hover,[aria-pressed=true]){background:var(--bt-hover)}
.bt-extension-row:focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-extension-row .bt-set-copy,.bt-extension-list h3{min-width:0;overflow-wrap:anywhere}
.bt-extension-row .bt-set-copy{flex:1}
.bt-extension-row>svg{width:16px;height:16px;color:var(--bt-ink-2);flex:none}
.bt-connector-page :is(.bt-ps-actions,.bt-product-resource-row){flex-wrap:wrap;row-gap:6px}
.bt-connector-page :is(select,input,textarea,img,.bt-soft){max-width:100%;box-sizing:border-box}
.bt-connector-page .bt-soft{height:auto;min-height:32px;white-space:normal}
.bt-connector-page :is(button,input,select,textarea,a,summary):focus-visible,.bt-connector-page:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-channel-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:8px}
.bt-channel-list>button{display:grid;text-align:start;gap:3px;padding:10px 12px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);color:inherit;background:var(--bt-card);font:inherit;cursor:pointer}
.bt-channel-list>button[aria-pressed=true]{border-color:var(--bt-accent-text);background:var(--bt-sidebar)}
.bt-channel-list span,.bt-connector-page .bt-channel-hint{font-size:12px;color:var(--bt-ink-2);line-height:1.5}
@media print{.bt-connector-page :is([data-sensitive],input[type=password],.bt-secret-input,.bt-phone img){visibility:hidden}}
`
