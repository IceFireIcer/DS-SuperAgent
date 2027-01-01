// Adapted from DS Bot v0.4.14 client/connectors.js. MainQuestion owns the command, focus and retry state.
import { createElement as h } from 'react'
import { DeepView } from './deep-view-card.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'

export function ConnectorCard({ request, actions, busy, error, readOnly }) {
  const name = request.name ?? request.connectorId
  if (request.status !== 'pending') return h(SettledConnector, { request })
  const connect = event => {
    if (!busy && !readOnly) actions.openConnectors?.(event.currentTarget)
  }
  const dismiss = () => { void actions.submit({ text: 'Dismiss' }) }
  const expired = Date.now() >= request.expiresAt
  const scope = [t('Workspace · {name}', { name: request.workspaceId }),
    t('Source · {name}', { name: request.sourceId ?? t('Local') }),
    t('Environment · {name}', { name: request.environmentId }), t(request.access === 'write' ? 'Read and write' : 'Read only')]
  return h(DeepView, {
    className: 'bt-connector-card',
    title: t('{bot} needs {name}', { bot: roleName('worker'), name }),
    detail: request.purpose || null,
    busy,
    error,
    headMeta: h('div', { className: 'bt-q-detail' }, scope.join(' · ')),
    onDismiss: busy || readOnly || expired ? null : dismiss,
    buttons: readOnly ? [] : expired ? [
      { key: 'expiry', label: t('Connection request expired'), disabled: busy, onClick: () => void actions.submit({ text: 'Connection request expired' }) },
    ] : [
      { key: 'dismiss', label: t('Dismiss'), variant: 'secondary', disabled: busy, onClick: dismiss },
      { key: 'decline', label: t('Decline'), variant: 'secondary', disabled: busy, onClick: () => void actions.submit({ text: 'Decline for this work' }) },
      actions.openConnectors && { key: 'connect', label: t(request.connected ? 'Manage connection' : 'Connect'),
        variant: request.connected ? 'secondary' : 'primary', disabled: busy, onClick: connect },
      request.connected && { key: 'grant', label: t('Allow for this work'), variant: 'primary', disabled: busy,
        onClick: () => void actions.submit({ text: 'Allow for this work' }) },
    ],
  })
}

function SettledConnector({ request }) {
  const connected = request.status === 'connected'
  const badge = { expired: 'Connection request expired', declined: 'Declined', canceled: 'Canceled', connected: 'Connected' }
  return h(DeepView, {
    settled: true,
    className: 'bt-connector-card',
    title: t('{bot} needs {name}', { bot: roleName('worker'), name: request.name ?? request.connectorId }),
    detail: request.purpose || null,
    dismissed: !connected,
    checked: connected,
    checkedLabel: t('Connected'),
    badge: h('span', { className: 'bt-q-badge' }, t(badge[request.status])),
  })
}
