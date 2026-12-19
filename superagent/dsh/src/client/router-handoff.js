import { createElement as h, useLayoutEffect, useRef } from 'react'
import { dateLocale, hostText, t } from './i18n.js'
import { workStatusCopy } from './work-feedback.js'

const states = {
  preparing: 'Preparing handoff', prepared: 'Checkpoint saved', confirming: 'Binding switched',
  waiting: 'Awaiting coordination', pending: 'Coordination in progress', resumed: 'Recovery confirmed',
  failed: 'Coordination failed', superseded: 'Generation replaced',
  unconfirmed: 'Coordination unconfirmed',
}
const explanations = {
  preparing: 'The trigger was recorded. A saved checkpoint is still missing.',
  prepared: 'The checkpoint is saved. The previous binding is waiting to switch.',
  confirming: 'The successor has yet to acknowledge the checkpoint.',
  waiting: 'No completed successor turn was recorded for this delegation.',
  pending: 'The successor started a turn for this delegation. Its result is pending.',
  failed: 'The successor turn failed before coordination was confirmed.',
  unconfirmed: 'The successor finished a turn. A durable coordination receipt is still missing.',
  superseded: 'Another handoff occurred before recovery was confirmed for this delegation.',
}

function Item({ item, saved, Dependencies, TechnicalDetails }) {
  const version = item.directionVersion
  return h('li', { 'data-coordination-item': item.workItemId },
    h('div', { className: 'bt-router-line' }, h('strong', null, item.goal), h('span', null, workStatusCopy(item.status))),
    item.ticketId ? h('span', { className: 'bt-router-note' }, t('Ticket'),
      version != null ? ` · ${t('Direction v{version}', { version })}` : null,
      item.assigned || item.assignment ? ` · ${t('Assigned')}` : null) : null,
    item.requiresReplan ? h('div', null, t('Plan needs review')) : null,
    item.awaitingUpdate ? h('div', null, t('Awaiting Router update to Main')) : null,
    h(Dependencies, { item }),
    !saved && item.nextStep ? h('div', null, t('Next step'), ' · ', hostText(item.nextStep)) : null,
    h(TechnicalDetails, { values: { workItemId: item.workItemId, ticketId: item.ticketId,
      assignmentId: item.assignment?.id, prerequisites: item.dependencies.map(dep => dep.ticketId).filter(Boolean).join(', ') || undefined } }))
}

function Coordination({ brief, saved, ...props }) {
  const rows = saved ? saved.items.map(row => ({ ...row, goal: brief.items.find(item => item.workItemId === row.workItemId)?.goal })) : brief.items
  const planning = saved ? saved.planning : !rows.length && brief.status === 'pending'
  const arranged = []
  const pending = []
  for (const item of rows) {
    const blocked = item.requiresReplan || item.dependencies.some(dep => dep.status !== 'satisfied')
    const complete = ['reported', 'ended', 'stopped', 'rejected'].includes(item.status)
    const needsCoordination = blocked || !item.assignment && !item.assigned
      || ['routing', 'waiting', 'blocked', 'stopping', 'failed', 'unconfirmed'].includes(item.status)
    if (!item.awaitingUpdate && (complete || !needsCoordination)) arranged.push(item)
    else pending.push(item)
  }
  const group = (title, items) => items.length ? h('section', null,
    h('h4', null, t(title), ' · ', items.length), h('ul', { className: 'bt-router-arrangements' },
      items.map(item => h(Item, { ...props, key: item.workItemId, item, saved })))) : null
  return h('div', { 'data-router-coordination': saved ? 'checkpoint' : 'current' },
    h('h3', null, t(saved ? 'At the checkpoint' : 'Current coordination')),
    planning ? h('p', null, t('Work breakdown pending')) : null,
    !saved && !rows.length && brief.nextStep ? h('p', null, hostText(brief.nextStep)) : null,
    !planning && !rows.length ? h('p', null, t('Not recorded')) : null,
    group('Still to coordinate', pending), group('Arrangements recorded', arranged))
}

function Stages({ entry, format }) {
  const stage = (label, at, text) => h('li', { 'data-confirmed': at != null || Boolean(text) },
    h('span', null, t(label)), h('span', null, text, at != null && text ? ' · ' : null,
      at == null ? !text && t('Not recorded') : h('time', null, format(at))))
  const progress = entry.progress
  const progressText = progress && t(progress.phase === 'route' ? 'Initial routing' : 'Routing update')
  return h('ol', { className: 'bt-router-stages' },
    stage('Checkpoint saved', entry.checkpointAt, entry.throughSeq != null && t('Saved through event {sequence}', { sequence: entry.throughSeq })),
    stage('Binding switched', entry.switchedAt, entry.switchedAt == null && entry.successorSeen && t('Confirmed')),
    stage('Successor created', null, entry.successorSeen && t('Confirmed by turn history')),
    stage('First successor progress', progress?.at, progressText))
}

function HandoffRecord({ entry, brief, target, latest, format, TechnicalDetails, Dependencies }) {
  const row = useRef(null)
  useLayoutEffect(() => {
    if (!target && !latest) return
    row.current.open = true
    if (target) {
      row.current.querySelector('summary').focus({ preventScroll: true })
      row.current.scrollIntoView?.({ block: 'nearest' })
    }
  }, [target, latest])
  const from = entry.fromGeneration + 1
  const to = entry.generation + 1
  const late = brief.turns.filter(turn => turn.generation === entry.fromGeneration && turn.late)
  return h('details', { className: 'bt-router-handoff', ref: row, 'data-router-handoff': entry.generation },
    h('summary', null, h('strong', null, t('Generation {from} → {to}', { from, to })),
      h('span', null, t(states[entry.status])), entry.checkpointAt != null ? h('time', null, format(entry.checkpointAt)) : null),
    h('div', { className: 'bt-router-note' }, t(entry.reason === 'MAX_TOKENS' ? 'Output limit reached' : 'Context limit')),
    explanations[entry.status] ? h('p', null, t(explanations[entry.status])) : null,
    h(Stages, { entry, format }),
    entry.saved ? h(Coordination, { brief, saved: entry.saved, TechnicalDetails, Dependencies })
      : entry.checkpointAt != null ? h('p', null, t('No item snapshot was recorded for this delegation.')) : null,
    late.length ? h('p', null, t('Late turns kept in generation {generation} · {count}', { generation: from, count: late.length })) : null,
    h(TechnicalDetails, { values: { routerSessionId: brief.handoff.routerSessionId, workBriefId: brief.workBriefId,
      fromSessionId: entry.fromSessionId, sessionId: entry.sessionId, successorEndSeq: entry.progress?.throughSeq, errorCode: entry.code } }))
}

export function RouterHandoffs({ brief, generation, ...props }) {
  const history = brief.handoff
  if (history?.workBriefId !== brief.workBriefId || !Array.isArray(history?.entries)) {
    return h('p', { role: 'status' }, t('Handoff details unavailable'))
  }
  const format = new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'short', timeStyle: 'medium' }).format
  const { currentGeneration, entries } = history
  const missing = generation != null && !entries.some(entry => entry.generation === generation)
  return h('section', { className: 'bt-router-handoffs', 'aria-label': t('Automatic handoffs') },
    Number.isSafeInteger(currentGeneration) ? h('strong', null, t(history.switching ? 'Switch pending · bound generation {generation}'
      : 'Current generation · {generation}', { generation: currentGeneration + 1 })) : null,
    history.incomplete ? h('p', { role: 'status' }, t('Part of the handoff history is unavailable.')) : null,
    missing ? h('p', { role: 'status' }, t('The selected handoff is unavailable for this delegation.')) : null,
    !entries.length && !history.incomplete && !missing ? h('p', null, t('No automatic handoffs recorded for this delegation.')) : null,
    entries.map((entry, index) => h(HandoffRecord, { ...props, key: entry.generation, entry, brief, format,
      target: generation === entry.generation, latest: generation == null && index === 0 })),
    h(Coordination, { ...props, brief }))
}

export const ROUTER_HANDOFF_CSS = `
.bt-router-handoffs{min-width:0;overflow-wrap:anywhere}
.bt-router-handoff>summary:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-router-handoffs p{margin:6px 0 12px}
.bt-router-handoff{border-top:1px solid var(--bt-line);margin-top:12px;padding-block:4px}
.bt-router-handoff>summary{box-sizing:border-box;width:100%;color:var(--bt-ink);font:inherit;padding:10px 2px}
.bt-router-handoff>summary span,.bt-router-handoff>summary time{display:inline-block;margin-inline-start:12px;font-size:var(--bt-font-small);font-variant-numeric:tabular-nums}
.bt-router-handoff>summary span{color:var(--bt-ink-cyan)}
.bt-router-stages,.bt-router-arrangements{list-style:none;margin:8px 0 12px;padding:0}
.bt-router-stages{border-inline-start:2px solid var(--bt-line);padding-inline-start:14px}
.bt-router-stages li{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:2px 14px;position:relative;padding:4px 0;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-router-stages li[data-confirmed=true] span:first-child{color:var(--bt-ink)}
.bt-router-stages li[data-confirmed=true]:before{content:'';position:absolute;inset-inline-start:-18px;top:calc(4px + .55em);width:6px;height:6px;border-radius:50%;background:var(--bt-ink-cyan)}
.bt-router-handoffs h4{margin:10px 0 4px;font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-router-arrangements>li{padding:8px 0;border-top:1px solid var(--bt-line-2)}
.bt-router-handoff [data-router-coordination]{padding-inline-start:16px}
`
