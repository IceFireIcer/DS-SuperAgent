import { createElement as h } from 'react'
import { t } from './i18n.js'
import { ROLE_IDS, roleName } from './roles.js'
import { healthMaxAge } from './runtime-monitor.js'

const modelStates = new Map([
  ['configured', 'Configured'], ['unconfigured', 'Not configured'], ['unavailable', 'Unavailable'],
])
const channelStates = new Map([
  ['idle', 'Idle'], ['polling', 'Receiving messages'], ['connecting', 'Connecting'],
  ['stopped', 'Reception stopped'], ['failed', 'Reception failed'],
  ['setup', 'Setup required'], ['unconfigured', 'Not configured'],
])

function statusLabel(label, stale) {
  if (!label) return t('Not observable')
  return stale ? t('Last known · {status}', { status: t(label) }) : t(label)
}

function summaryRow(name, label, stale) {
  const alert = !stale && ['Unavailable', 'Reception failed', 'Setup required'].includes(label)
  return h('span', { key: name, className: 'bt-health-row', 'data-alert': alert ? '' : undefined }, h('span', null, name),
    h('span', { className: 'bt-health-note' }, statusLabel(label, stale)))
}

function modelSummary(models, stale) {
  const states = ROLE_IDS.map(role => models.find(item => item?.role === role)?.state)
  if (!states.some(Boolean)) return h('span', { className: 'bt-health-note' }, t('No model status'))
  return ROLE_IDS.map((role, index) => summaryRow(roleName(role), modelStates.get(states[index]), stale))
}

export function dashboardConnections({ data, allowed, offline, readOnly, openModels, openChannels, loading, stale = false }) {
  const blocked = !allowed ? t('Access denied.') : readOnly ? t('Read-only connection') : offline ? t('Offline') : null
  function card(children, onOpen) {
    const disabledReason = blocked || (onOpen ? null : t('Unavailable'))
    return { children, onOpen: disabledReason ? undefined : onOpen, disabledReason }
  }
  if (!allowed) return { models: card(null), channels: card(null) }
  if (loading && !data) {
    const pending = h('span', { className: 'bt-health-note', role: 'status' }, t('Loading…'))
    return { models: card(pending, openModels), channels: card(pending, openChannels) }
  }

  const lastKnown = stale || offline || Number.isFinite(data?.checkedAt) && Date.now() - data.checkedAt >= healthMaxAge
  const models = Array.isArray(data?.models) ? data.models : []
  const channels = Array.isArray(data?.channels) ? data.channels : []
  const sources = ['feishu', 'github', 'im'].map(kind => channels.find(item => item?.kind === kind)?.state)
  const names = [t('Feishu'), 'GitHub', 'IM']
  const channelSummary = sources.every(state => state === 'unconfigured')
    ? h('span', { className: 'bt-health-note' }, statusLabel('No message channels configured', lastKnown))
    : sources.map((state, index) => summaryRow(names[index], channelStates.get(state), lastKnown))

  // Missing connector readings cannot establish that IM is the only configured source.
  const [feishu, github, im] = sources
  const imOnly = feishu === 'unconfigured' && github === 'unconfigured'
    && channelStates.has(im) && im !== 'unconfigured' && im !== 'setup'
  return {
    models: card(modelSummary(models, lastKnown), openModels),
    channels: card(channelSummary, openChannels && (trigger => openChannels(trigger, imOnly))),
  }
}
