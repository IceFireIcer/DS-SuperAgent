import { createElement as h, useLayoutEffect, useRef } from 'react'
import { DetailList, FieldRow, SectionCard, StatusChip } from './product-settings-components.js'
import { t } from './i18n.js'

const effects = { added: 'Access added', removed: 'Access removed', retained: 'Access retained',
  blocked: 'Blocked', unknown: 'Unknown', loading: 'Will load', unloading: 'Will stop loading' }
function changeLabel({ endpoint, payload, result }) {
  if (endpoint === 'capability-request-review' && !payload.approved && result.request?.decision === 'pending') return t('Reject')
  if (endpoint === 'capability-approve' || endpoint === 'capability-request-review') return t(payload.approved ? 'Approve' : 'Revoke approval')
  if (endpoint === 'capability-select') return [t(payload.enabled ? 'Select for this work' : 'Clear selection'), payload.workItemId].join(' · ')
  return null
}

function accessText(state, reasons, scopeLabel) {
  const reason = state.reason && t(reasons[state.reason] ?? 'Unknown')
  const source = state.binding && scopeLabel(state.binding)
  return [state.approved === undefined ? null : t(state.approved ? 'Approved' : 'Needs approval'),
    state.bound === false ? t('No matching binding') : source,
    state.bundleId && t('Capability bundle') + ' · ' + state.bundleId,
    state.credential === false ? t('No matching credential grant') : null,
    state.wouldLoad ? t('Will load') : state.discoverable ? t('Available on demand') : null,
    reason].filter((value, index, values) => value && values.indexOf(value) === index).join(' · ') || t('Unknown')
}

export function AccessImpact({ review, reasons, scopeLabel, onCancel, onConfirm }) {
  const heading = useRef(null)
  const { payload, result } = review
  useLayoutEffect(() => {
    heading.current.focus()
    heading.current.scrollIntoView?.({ block: 'nearest' })
  }, [])
  const request = result.request
  const action = review.summary ?? changeLabel(review) ?? t(payload.enabled ? 'Bind capability' : 'Unbind') + ' · ' + scopeLabel(payload.scope)
  return h('div', { 'data-capability-impact': 'preview', role: 'region', 'aria-label': t('Review access') },
    h(SectionCard, { title: t('Review access') },
      h('p', { ref: heading, tabIndex: -1, 'data-capability-impact': 'summary' }, action),
      request ? h(DetailList, { items: [
        { label: t('Name'), value: request.candidate.name + ' @ ' + request.candidate.version },
        { label: t('Source'), value: request.candidate.source },
        { label: t('Purpose'), value: request.purpose },
        { label: t('Approval'), value: t(({ approved: 'Approved', pending: 'Needs approval', rejected: 'Rejected' })[request.decision])
          + ' → ' + t(payload.approved ? 'Approved' : 'Rejected') },
        { label: t('Required permissions'), value: request.permissions.join(', ') || t('None') },
        { label: t('Execution environment'), value: request.environment },
        { label: t('Capability approval'), value: t('Binding and credential grants require separate confirmation') },
      ] }) : null,
      h('div', { className: 'bt-impact-rows' }, result.rows.map(row => {
        const label = [row.name, row.goal, scopeLabel(row.scope)].filter(Boolean).join(' · ')
        const before = accessText(row.before, reasons, scopeLabel)
        const after = accessText(row.after, reasons, scopeLabel)
        return h(FieldRow, { key: JSON.stringify([row.id, row.scope]), label,
          hint: [before === after ? after : before + ' → ' + after, row.activated && t('Loaded this turn')].filter(Boolean).join(' · '),
          control: h(StatusChip, { tone: row.effect === 'added' ? 'success' : row.effect === 'retained' ? 'neutral' : 'warn' },
            t(effects[row.effect] ?? 'Unknown')) })
      })),
      h('div', { className: 'bt-ps-actions' },
        h('button', { type: 'button', className: 'bt-soft', 'data-capability-impact': 'cancel', onClick: onCancel }, t('Cancel')),
        h('button', { type: 'button', className: 'bt-soft bt-send', 'data-capability-impact': 'confirm', onClick: onConfirm }, t('Confirm change')))))
}
