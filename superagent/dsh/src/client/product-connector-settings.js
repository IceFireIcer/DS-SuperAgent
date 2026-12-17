import { createElement as h, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { ChatSecrets } from './chat-secrets.js'
import { ChannelAccess, ConnectorPage, settingsConflict } from './connector-settings-access.js'
import { t } from './i18n.js'
import { FieldRow, InlineNotice, StatusChip } from './product-settings-components.js'
import { ProductCredentialSettings } from './product-credentials.js'
import { OperationPolicySettings } from './operation-policy.js'
import { ProductPhoneSettings } from './product-phone-settings.js'

const reads = new Set(['phone-status', 'operation-policy-list', 'resource-list', 'resource-read', 'resource-rotation-read',
  'resource-request-list', 'resource-request-read', 'credential-import-list', 'feishu-status', 'github-status'])

async function recheck(call, endpoint, payload, signal) {
  if (endpoint.startsWith('phone-')) {
    const phone = await call('phone-status', {}, signal)
    if (endpoint === 'phone-remove' && !phone.phones.some(device => device.id === payload.id)) throw settingsConflict()
    return
  }
  if (endpoint.startsWith('operation-')) {
    const current = await call('operation-policy-list', {}, signal)
    if (payload.id && current.policies.find(rule => rule.id === payload.id)?.revision !== payload.expectedRevision) throw settingsConflict()
    if (payload.operationId && current.receipts?.find(item => item.operationId === payload.operationId)?.revision !== payload.expectedRevision) {
      throw settingsConflict()
    }
    if (payload.approvalId) {
      const approval = current.approvals?.find(item => item.id === payload.approvalId)
      const expected = endpoint === 'operation-approval-revoke' ? 'approved' : 'pending'
      if (approval?.status !== expected || approval.stale && expected === 'pending') throw settingsConflict()
    }
    return
  }
  if (endpoint.startsWith('credential-import-')) {
    await call('credential-import-list', { limit: 1 }, signal)
    return
  }
  if (payload.requestId) {
    const request = await call('resource-request-read', { requestId: payload.requestId }, signal)
    if (request.id !== payload.requestId || request.status !== 'pending') throw settingsConflict()
    if (!payload.resourceId) return
    if (request.resourceId !== payload.resourceId || !payload.purposes.includes(request.purpose)
      || ['role', 'workItemId', 'environmentId', 'sourceInstanceId'].some(field => request.scope[field] !== payload.scope[field])) {
      throw settingsConflict()
    }
  }
  if (!payload.resourceId) {
    await call('resource-list', { limit: 1 }, signal)
    return
  }
  const resource = await call('resource-read', { resourceId: payload.resourceId }, signal)
  if (resource.id !== payload.resourceId || payload.expectedRevision !== undefined && resource.revision !== payload.expectedRevision) {
    throw settingsConflict()
  }
}

function clearInputs(root) {
  for (const input of root.querySelectorAll('input[type=password],.bt-secret-input')) {
    input.value = ''
    input.removeAttribute('value')
  }
}

function localPage(component, channel, audience) {
  function LocalSettings({ call, instanceId, onOpenReceipts, ...props }) {
    const content = useRef(null)
    const [reset, setReset] = useState({ version: 0 })
    useLayoutEffect(() => {
      const root = content.current
      return () => clearInputs(root)
    }, [])
    const guardedCall = useCallback(async (endpoint, payload, signal) => {
      try {
        if (!reads.has(endpoint)) await recheck(call, endpoint, payload, signal)
        const result = await call(endpoint, payload, signal)
        if (!reads.has(endpoint)) setReset(current => current.message ? { version: current.version } : current)
        return result
      } catch (failure) {
        const code = failure?.code
        const message = ['CONFIG_REVISION_CONFLICT', 'RESOURCE_REVISION_CONFLICT', 'REQUEST_UNAVAILABLE'].includes(code)
          ? 'The settings changed. Review the latest values before saving.' : 'Could not finish the request. Check the Host connection and try again.'
        // The resource editor owns its controlled passwords. Retire that editor on a failed secret write.
        if (content.current && channel === 'credential-resources' && (endpoint === 'resource-create' || endpoint === 'resource-rotate')) {
          clearInputs(content.current)
          setReset(current => ({ version: current.version + 1, message }))
        }
        throw Object.assign(new Error(t(message)), { code })
      }
    }, [call])
    return h('div', { className: 'bt-ps-content', ref: content },
      channel === 'phone' ? h(ChannelAccess, { audience: t(audience), target: { instanceId, channel }, onOpenReceipts })
        : h(FieldRow, { label: t('Audience'), hint: t(audience), control: h(StatusChip, null, t('Host only')) }),
      reset.message ? h(InlineNotice, { tone: 'danger' }, t(reset.message)) : null,
      h(component, { ...props, key: reset.version, call: guardedCall, settings: channel === 'chat-secrets' }))
  }
  return function ProductSettingsPage(props) {
    return h(ConnectorPage, { ...props, localOnly: true, component: LocalSettings })
  }
}

export const ProductPhoneConnectorSettings = localPage(ProductPhoneSettings, 'phone', 'Paired phones and their message permissions')
export const ProductOperationPolicySettings = localPage(OperationPolicySettings, 'operation-policy', 'Operations covered by Host policies')
export const ProductChatSecretSettings = localPage(ChatSecrets, 'chat-secrets', 'Credentials shared with this conversation')
export const ProductCredentialResourceSettings = localPage(ProductCredentialSettings, 'credential-resources', 'Resources and authorized role scopes')
