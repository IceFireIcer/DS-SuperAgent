import { createElement as h } from 'react'
import { t } from './i18n.js'

export function AutomationWorkLink({ onViewWork, ticketId, workBriefId }) {
  if (!onViewWork || !ticketId && !workBriefId) return null
  const target = { ticketIds: ticketId ? [ticketId] : [], ...(workBriefId ? { workBriefId } : {}) }
  return h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => onViewWork(target),
    'aria-label': ticketId ? t('View work for Ticket {id}', { id: ticketId })
      : t('View work brief {id}', { id: workBriefId }) }, t('View work'))
}

export function workForBudget(targetId, works) {
  if (!targetId) return null
  const matches = works.filter(({ brief, control, receipt }) =>
    [brief?.id, brief?.workItemId, control?.ticketId, receipt?.ticketId].includes(targetId))
  if (matches.length !== 1) return null
  const { brief, control, receipt } = matches[0]
  return { workBriefId: brief?.id, ticketId: control?.ticketId ?? receipt?.ticketId }
}

export const checkpointReasons = { near: 'Near the limit · one call at a time', limit: 'Budget exhausted',
  capacity: 'Waiting for capacity', price: 'Waiting for a valid price', paused: 'Paused', stopped: 'Manual stop',
  review: 'Waiting for revalidation' }
