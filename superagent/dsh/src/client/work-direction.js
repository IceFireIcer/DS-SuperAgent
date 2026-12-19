import { createElement as h, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { productCall } from './api.js'
import { dateLocale, hostText, t } from './i18n.js'
import { directionSession, directionTarget, tooLarge } from './work-direction-state.js'

const statuses = {
  queued: 'Received', delivering: 'Delivery claimed', persisted: 'Saved to Worker history', ready: 'Adopted by Worker',
  processing: 'Being processed', waiting: 'Waiting for a person', 'handed-back': 'Returned to Main', stopped: 'Stopped', expired: 'Expired',
}
const blocks = {
  'read-only': 'Read-only direction history', stopped: 'Resume this work before adding a requirement.',
  paused: 'This work is paused.', waiting: 'Resolve the pending question before adding a requirement.',
  unavailable: 'The current direction is unavailable.',
}
const stages = { plan: 'Plan', direction: 'Direction changed', progress: 'Progress', failure: 'Failed check', completed: 'Result recorded' }
const checkpointState = { current: 'Current', review: 'Needs review', superseded: 'Superseded' }
const direction = version => t('Direction v{version}', { version })
const stamp = value => Number.isFinite(value) ? h('time', { dateTime: new Date(value).toISOString() },
  new Date(value).toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'short' })) : null

function fact(label, value) {
  const text = Array.isArray(value) ? value.join('\n') : value
  return text ? h('p', null, h('b', null, t(label)), text) : null
}

function FollowUp({ entry }) {
  const steps = [['Received', entry.createdAt], ['Delivery claimed', entry.claimedAt], ['Sent to Worker', entry.sentAt],
    ['Saved to Worker history', entry.persistedAt], [statuses[entry.status], entry.exhaustedAt ?? entry.completedAt]]
  const label = entry.status === 'delivering' && entry.sentAt !== undefined ? 'Sent to Worker' : statuses[entry.status]
  return h('li', { 'data-direction-entry': entry.id, 'data-follow-up': entry.status },
    h('div', { className: 'bt-direction-row' }, h('strong', null, t('Added requirement')),
      h('span', null, t(label ?? 'Status unconfirmed'))),
    h('p', null, entry.text),
    entry.reason && entry.reason !== 'The user explicitly directed this work item from its Main conversation.'
      ? fact('Reason', hostText(entry.reason)) : null,
    h('ol', { className: 'bt-direction-steps' }, steps.map(([step, time]) => step && Number.isFinite(time)
      ? h('li', { key: step }, t(step), ' ', stamp(time)) : null)))
}

function Evidence({ entry }) {
  const report = entry.kind === 'report'
  const state = report ? (entry.current ? 'Still valid' : 'Needs review') : checkpointState[entry.state]
  const title = report ? t('Worker result') : t('Checkpoint {revision} · {stage}', {
    revision: entry.revision, stage: t(stages[entry.stage] ?? 'Status unconfirmed'),
  })
  return h('li', { 'data-direction-entry': entry.id, 'data-evidence-state': report ? (entry.current ? 'current' : 'review') : entry.state },
    h('div', { className: 'bt-direction-row' }, h('strong', null, title), h('span', null, t(state ?? 'Status unconfirmed'))),
    stamp(entry.createdAt), entry.result ? h('p', null, entry.result) : null,
    entry.stage !== 'direction' ? fact('Plan', entry.plan) : null,
    entry.decision ? fact('Decision', hostText(entry.decision)) : null,
    entry.reason && entry.reason !== entry.decision ? fact('Reason', hostText(entry.reason)) : null,
    fact('Excluded options', entry.excluded), fact('Evidence', entry.evidence), fact('Pending checks', entry.pending),
    entry.nextStep ? fact('Next step', hostText(entry.nextStep)) : null)
}

function History({ data }) {
  const { entries, peers, restricted } = data.directionHistory
  const versions = new Map([[1, []]])
  for (const row of entries) {
    if (!versions.has(row.version)) versions.set(row.version, [])
    versions.get(row.version).push(row)
  }
  return h('div', { className: 'bt-direction-history' },
    restricted ? h('p', { className: 'bt-direction-note' }, t('Checkpoint and report evidence is available on the Host.')) : null,
    peers?.length ? h('section', { className: 'bt-direction-peers' }, h('h3', null, t('Related work')),
      peers.map(peer => {
        const links = [peer.upstream && t('Prerequisite'), peer.downstream && t('Depends on this work')].filter(Boolean)
        const status = peer.review ? 'Needs review' : peer.result ? 'Still valid' : 'No confirmed result'
        return h('div', { key: peer.workItemId, 'data-direction-peer': peer.workItemId },
          h('div', { className: 'bt-direction-row' }, links.join(' · ') || t('Parallel work'), h('span', null, t(status))),
          h('strong', null, peer.goal), ' · ', direction(peer.version), peer.result ? h('p', null, peer.result) : null)
      })) : null,
    [...versions].sort(([left], [right]) => right - left).map(([version, rows]) =>
      h('section', { key: version, className: 'bt-direction-version', 'data-direction-version': version },
        h('h3', null, direction(version)),
        version === 1 ? h('div', { className: 'bt-direction-original' }, fact('Original requirements', data.goal),
          fact('Constraints', data.constraints), fact('Acceptance criteria', data.acceptanceCriteria)) : null,
        rows.length ? h('ol', null, rows.map(entry => h(entry.kind === 'follow-up' ? FollowUp : Evidence,
          { key: `${entry.kind}:${entry.id}`, entry }))) : null)))
}

function DirectionPanel(props) {
  const [session] = useState(() => directionSession(props))
  const { state, edit, load, submit } = session
  const { data, draft, saved, busy, writable, retry, stale, error, uncertain } = useSyncExternalStore(state.subscribe,
    state.getSnapshot, state.getSnapshot)
  const { detail } = props
  useLayoutEffect(() => session.dispose, [session])
  useLayoutEffect(() => { void session.sync(detail) }, [session, detail])
  const history = data?.directionHistory
  const limit = tooLarge(draft.trim())
  const blocked = props.readOnly ? 'read-only' : history?.blocked
  const receipt = saved && (history?.entries.find(row => row.kind === 'follow-up' && row.id === saved.id) ?? saved)
  return h('section', { className: 'bt-work-direction', 'data-direction-panel': detail.workItemId, 'aria-busy': !!busy,
    'aria-label': t('Direction history') },
    h('div', { className: 'bt-direction-row' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: !!busy,
        onClick: () => load() }, t(uncertain ? 'Check receipt' : 'Refresh'))),
    busy === 'read' && !data ? h('p', { role: 'status' }, t('Loading direction history…')) : null,
    error ? h('p', { className: 'bt-main-error', role: 'alert' }, t(error)) : null,
    data ? h('div', { className: 'bt-direction-current' }, h('strong', null, data.goal),
      h('div', null, t('Accepted Ticket'), ' ', h('code', null, data.ticketId)),
      h('div', null, direction(data.directionVersion), ' · ', t('Current direction')),
      h('p', null, history.current || t('Not recorded')),
      blocked ? h('p', { role: 'status' }, t(blocks[blocked] ?? blocks.unavailable)) : null) : null,
    writable || draft ? h('form', { className: 'bt-direction-form', onSubmit: submit },
      h('label', { className: 'bt-field' }, t('Add a requirement'),
        h('textarea', { className: 'bt-input', value: draft, maxLength: 32768, rows: 3, readOnly: !writable || !!busy,
          'aria-invalid': limit, onChange: event => edit(event.target.value) })),
      limit ? h('p', { role: 'alert' }, t('Use up to 32,768 UTF-8 bytes.')) : null,
      stale ? h('p', { role: 'status' }, t('The direction or Worker changed. Review the new target before sending.')) : null,
      writable && stale ? h('button', { type: 'button', className: 'bt-soft', disabled: !!busy, onClick: () => edit(draft, true) },
        t('Use the latest direction')) : null,
      writable ? h('button', { type: 'submit', className: 'bt-soft', disabled: !!busy || !draft.trim() || stale || limit },
        t(busy === 'send' ? 'Sending…' : retry ? 'Retry requirement' : 'Send requirement')) : null) : null,
    receipt ? h('p', { role: 'status', className: 'bt-direction-success' }, direction(receipt.directionVersion ?? receipt.version),
      ' · ', t(statuses[receipt.status] ?? 'Received')) : null,
    data ? h(History, { data }) : null,
    history?.cursor ? h('button', { type: 'button', className: 'bt-soft', disabled: !!busy,
      onClick: () => load({ more: true }) }, t('Load older direction history')) : null)
}

export function WorkDirection({ detail, call = productCall, readOnly = false, onRefresh, scope }) {
  if (!detail?.ticketId || detail.intake !== 'accepted') return null
  return h(DirectionPanel, { key: JSON.stringify([scope, directionTarget(detail), readOnly]), detail, call, readOnly, onRefresh })
}

export const WORK_DIRECTION_CSS = `
.bt-work-direction{margin-block:16px 8px;padding-top:14px;border-top:1px solid var(--bt-line);font:400 13px/1.5 var(--bt-font);color:var(--bt-ink);overflow-wrap:anywhere}
.bt-work-direction,.bt-direction-form,.bt-direction-form label,.bt-direction-history,.bt-direction-peers{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
.bt-direction-row{display:flex;align-items:baseline;flex-wrap:wrap;justify-content:space-between;gap:4px 8px}
.bt-work-direction h2,.bt-work-direction h3{margin:0;font-size:14px;font-weight:600}.bt-work-direction h3{font-variant-numeric:tabular-nums}
.bt-work-direction .bt-soft{min-height:32px;max-width:100%;height:auto;white-space:normal;justify-self:start}
.bt-work-direction :is(button,textarea):focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-work-direction p{margin:4px 0 0;color:var(--bt-ink);white-space:pre-wrap}.bt-work-direction p b{display:block;font-weight:500}
.bt-direction-current{background:var(--bt-sidebar);border-radius:var(--bt-radius-input);padding:10px 12px}.bt-direction-current div{margin-top:4px;color:var(--bt-ink-2);font-size:12px}
.bt-direction-form label{gap:6px}.bt-direction-form textarea{box-sizing:border-box;width:100%;min-height:74px;resize:vertical;font:inherit;color:var(--bt-ink);background:var(--bt-main)}
.bt-direction-version,.bt-direction-peers{border-top:1px solid var(--bt-line);padding-top:12px}.bt-direction-version ol{list-style:none;padding:0;margin:0}
.bt-direction-version>ol>li,.bt-direction-original{margin-top:10px;padding-inline-start:10px;border-inline-start:2px solid var(--bt-line-2)}
.bt-direction-version>ol>li[data-follow-up]{border-inline-start-color:var(--bt-accent-text)}
.bt-direction-row span,.bt-work-direction .bt-direction-success{color:var(--bt-accent-text);font-weight:500}
.bt-direction-version p b,.bt-direction-version time,.bt-direction-steps,.bt-work-direction .bt-direction-note{font-size:12px;color:var(--bt-ink-2)}
.bt-direction-version .bt-direction-steps{margin-top:5px}.bt-direction-steps li{display:flex;justify-content:space-between;gap:2px 6px;flex-wrap:wrap}
.bt-direction-steps time{font-variant-numeric:tabular-nums}.bt-work-direction [role=alert]{color:var(--bt-danger,var(--bt-ink))}
`
