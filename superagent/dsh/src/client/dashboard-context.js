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

export function dashboardContext({ roleNavigation, conversationId, allowed, offline, openContext, mainGeneration }) {
  if (!allowed || !conversationId) {
    return { children: null, onOpen: undefined, disabledReason: !allowed ? t('Access denied.') : t('Select a conversation first.') }
  }
  const remaining = mainReading(roleNavigation, conversationId, mainGeneration)
  const disabledReason = offline ? t('Offline') : openContext ? null : t('Unavailable')
  const meter = h(RoleContextMeter, { remaining })
  const children = offline && remaining && remaining.kind !== 'unavailable'
    ? h(Fragment, null, meter, h('span', { className: 'bt-health-note' }, t('Out of date'))) : meter
  return { children, onOpen: disabledReason ? undefined : openContext, disabledReason }
}
