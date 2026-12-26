import { createElement as h, Fragment } from 'react'
import { t } from './i18n.js'
import { RoleContextMeter } from './role-context.js'

function mainReading(navigation, conversationId, mainGeneration) {
  if (navigation?.conversationId !== conversationId) return
  const { remaining, generation } = navigation
  // History and work-members can finish on opposite sides of a Main rollover.
  const version = generation ?? remaining?.generation
  if (mainGeneration != null && String(mainGeneration) !== String(version)) return
  if (remaining?.generation != null && String(remaining.generation) !== String(version)) return
  return remaining
}

export function dashboardContext({ roleNavigation, conversationId, allowed, offline, openContext, mainGeneration, memberStatus }) {
  if (!allowed || !conversationId) {
    return { children: null, onOpen: undefined, disabledReason: !allowed ? t('Access denied.') : t('Select a conversation first.') }
  }
  const remaining = mainReading(roleNavigation, conversationId, mainGeneration)
  if (memberStatus === 'denied' || memberStatus === 'unavailable') {
    return { disabledReason: memberStatus === 'denied' ? t('Access denied.') : t('Unavailable') }
  }
  const disabledReason = offline ? t('Offline') : openContext ? null : t('Unavailable')
  const hasReading = remaining && remaining.kind !== 'unavailable'
  const stale = hasReading && (offline || memberStatus === 'stale')
  const message = stale ? t('Out of date') : memberStatus === 'stale' ? t('Could not load context.')
    : !hasReading && memberStatus === 'loading' ? t('Loading…') : null
  const children = h(Fragment, null,
    hasReading || !message ? h(RoleContextMeter, { remaining }) : null,
    message ? h('span', { className: 'bt-health-note', role: 'status' }, message) : null)
  return { children, onOpen: disabledReason ? undefined : openContext, disabledReason }
}
