import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { productCall } from './api.js'
import { hostText, t } from './i18n.js'
import { ChevronRightIcon } from './icons.js'
import { ResultReviewSummary } from './result-review.js'
import { currentAssignment, groupDelegations, workPhase } from './delegation-state.js'
import { CopyText, ProductChatRow } from './product-chat.js'
import { workStatusCopy } from './work-feedback.js'

const deliveryLabels = { pending: 'Delivery pending', sent: 'Delivery sent', dropped: 'Delivery dropped', unknown: 'Delivery needs reconciliation' }
const phaseLabels = { planned: 'Planned', routing: 'Awaiting acceptance', ended: 'Execution ended', missing: 'Work receipt unavailable.',
  'environment-waiting': 'Waiting for an execution environment' }
const waitLabels = { 'slot-queued': 'Queued', 'slot-priority-waiting': 'Queued', 'setup-pending': 'Preparing',
  'setup-failed': 'Environment setup failed', 'recovery-pending': 'Waiting for recovery', 'handoff-pending': 'Handoff requested' }

function phaseLabel(phase) {
  return phaseLabels[phase] ? t(phaseLabels[phase]) : workStatusCopy(phase)
}

function Requirements({ intent }) {
  return h('div', { className: 'bt-brief-requirements' },
    h('strong', null, intent.goal),
    h('p', null, h('span', null, t('Constraints')), intent.constraints || t('Not recorded')),
    h('p', null, h('span', null, t('Acceptance criteria')), intent.acceptanceCriteria || t('Not recorded')))
}

function waitingReason(work, phase) {
  const { control, progress, executionSelection } = work
  const resource = progress?.resources?.find(item => item.state === 'waiting' || item.state === 'unknown')
  if (resource?.nextStep) return hostText(resource.nextStep)
  if (control?.stop && control.stop.resumedAt == null) return control.stop.reason || phaseLabel(phase)
  if (phase === 'environment-waiting') {
    return executionSelection?.status === 'waiting' && executionSelection.ticketId === work.receipt.ticketId && executionSelection.reason
      ? hostText(executionSelection.reason) : phaseLabel(phase)
  }
  const attention = control?.attention
  if (phase === 'waiting' && attention?.status === 'waiting' && (!attention.unavailable || attention.unavailable === 'permission')) {
    return attention.reason || attention.question || attention.evidence || phaseLabel(phase)
  }
  if (waitLabels[progress?.reason]) return t(waitLabels[progress.reason])
  if (['waiting', 'blocked', 'unknown'].includes(phase)) return hostText(work.outcome?.evidence || phaseLabel(phase))
  return t('No wait reason recorded')
}

// Fetch the same authorized review as Work details, only for an expanded, current report.
function Verification({ work, assignment }) {
  const { instanceId, conversationId, mainId } = work.reviewTarget
  const { id: workBriefId, workItemId } = work.brief
  const { ticketId } = work.receipt
  const { id: reportId, directionVersion } = work.progress.report
  const { id: assignmentId, generation, sessionId } = assignment
  const [summary, setSummary] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    const target = { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId }
    productCall('work-detail', { ...target, resultReview: true }, controller.signal).then(detail => {
      const review = detail?.resultReview?.summary
      if (controller.signal.aborted || !review || !Object.entries(target).every(([key, value]) => detail[key] === value)
        || detail.directionVersion !== directionVersion || detail.assignment?.id !== assignmentId
        || detail.assignment.sessionId !== sessionId || detail.assignment.generation !== generation
        || review.generation !== generation || review.reportId !== reportId || review.directionVersion !== directionVersion) return
      setSummary(review)
    }).catch(() => { /* The report remains readable when the review is unavailable. */ })
    return () => controller.abort()
  }, [instanceId, conversationId, mainId, workBriefId, workItemId, ticketId, assignmentId, generation, sessionId, reportId, directionVersion])
  return summary ? h(ResultReviewSummary, { summary }) : t('Verification needed')
}

function WorkFacts({ work, assignment, phase, expanded }) {
  const { brief, receipt, progress, control } = work
  const report = progress?.report
  const current = report?.id && assignment && report.assignmentId === assignment.id && report.directionVersion === control.ticketVersion
    && progress.verification !== 'stale' && (!work.outcome?.reportId || work.outcome.reportId === report.id)
  const deliveries = current ? progress.deliveries ?? [] : []
  const evidence = current && progress.verification === 'evidence' ? t('Evidence recorded')
    : progress?.verification === 'stale' || report && !current ? t('Evidence out of date') : t('No evidence recorded')
  const state = assignment?.state === 'pending' || assignment?.state === 'running' && !progress?.running ? 'assigned' : assignment?.state
  const arrangement = assignment
    ? [workStatusCopy(state), assignment.environment?.id].filter(Boolean).join(' · ')
    : t('No assignment recorded')
  const plan = brief.planned ? t('Planned') : receipt.status === 'routing' ? t('Planning') : phaseLabel(receipt.status)
  const facts = [
    [t('Plan'), plan],
    ...(brief.workerProfile ? [[t('Worker profile'), brief.workerProfile.profileId + ' · v' + brief.workerProfile.revision]] : []),
    [t('Waiting reason'), waitingReason(work, phase)],
    [t('Assignment'), arrangement],
    [t('Verification'), current && expanded && work.reviewTarget
      ? h(Verification, { key: JSON.stringify([work.reviewTarget, brief.id, brief.workItemId, receipt.ticketId,
        assignment.id, assignment.generation, assignment.sessionId, report.id, report.directionVersion]), work, assignment }) : evidence],
    [t('Delivery'), [...deliveries.map(item => t(deliveryLabels[item.state] ?? 'Delivery needs reconciliation')),
      ...(current && progress.deliveryPending ? [t('Delivery conditions open')] : [])].join(' · ') || t('No delivery receipt')],
  ]
  return h('dl', { className: 'bt-brief-facts' }, facts.map(([label, value]) => h('div', { key: label },
    h('dt', null, label), h('dd', null, value))))
}

function WorkItem({ work, onRole, renderItem, renderDetails }) {
  const { brief, receipt, control } = work
  const assignment = currentAssignment(work)
  const [expanded, setExpanded] = useState(false)
  let phase = workPhase(work)
  if (phase === 'routing' && !receipt.ticketId) phase = 'planned'
  if (phase === 'blocked' && work.progress?.reason === 'environment-waiting' && !assignment) phase = 'environment-waiting'
  if (phase === 'reported' && (work.progress.verification === 'stale'
    || work.outcome?.reportId && work.outcome.reportId !== work.progress.report.id)) phase = 'unconfirmed'
  return h('details', { className: 'bt-brief-item', onToggle: event => setExpanded(event.currentTarget.open), 'data-work-item-id': brief.workItemId ?? brief.id,
    'data-ticket-id': receipt.ticketId, 'data-direction-version': control?.ticketVersion, tabIndex: -1 },
    h('summary', null, h(ChevronRightIcon),
      h('span', { className: 'bt-brief-goal' }, brief.goal || t('Work item')),
      control?.ticketVersion ? h('span', { className: 'bt-brief-version' }, t('Direction v{version}', { version: control.ticketVersion })) : null,
      h('span', { className: 'bt-brief-phase', role: 'status', 'data-phase': phase }, phaseLabel(phase))),
    h('div', { className: 'bt-brief-body' },
      receipt.reason ? h('p', { className: 'bt-main-error' }, receipt.reason) : null,
      h(WorkFacts, { work, assignment, phase, expanded }),
      receipt.ticketId && !work.progress ? h('p', { className: 'bt-main-status' }, t('This record lacks execution and delivery details.')) : null,
      h('div', { className: 'bt-brief-links' },
        renderDetails?.(work),
        assignment ? h('button', { type: 'button', className: 'bt-soft', onClick: () => onRole({ role: 'worker',
          id: `worker:${receipt.ticketId}`, workBriefId: brief.id, ticketId: receipt.ticketId, title: brief.goal }) }, t('View in Worker')) : null),
      renderItem(work)))
}

function WorkUpdates({ updates, onQuote }) {
  const disclosure = useRef(null)
  const [originals, setOriginals] = useState(false)
  const [hasOriginals, setHasOriginals] = useState(false)
  const replyIds = JSON.stringify(updates.map(update => update.id))
  useLayoutEffect(() => {
    const flow = disclosure.current.closest('[data-chat-flow]')
    if (!flow) return
    const ids = new Set(JSON.parse(replyIds))
    const folded = new Set()
    const sync = () => {
      const rows = new Set()
      for (const marker of flow.querySelectorAll('[data-native-work-reply]')) {
        if (!ids.has(marker.dataset.nativeWorkReply)) continue
        const tail = marker.closest('[data-chat-flow-kind="turn-tail"][data-chat-turn]')
        if (!tail) continue
        for (let row = tail; row?.dataset.chatTurn === tail.dataset.chatTurn; row = row.previousElementSibling) {
          if (row !== tail || !row.querySelector('.bt-time-sep')) rows.add(row)
        }
      }
      setHasOriginals(rows.size > 0)
      for (const row of folded) {
        if (!originals && rows.has(row)) continue
        row.removeAttribute('data-bt-folded-reply')
        folded.delete(row)
      }
      if (!originals) for (const row of rows) {
        if (!folded.has(row)) row.setAttribute('data-bt-folded-reply', '')
        folded.add(row)
      }
    }
    sync()
    // Chat can page the original turn and its updates in or out independently.
    const observer = new MutationObserver(records => {
      if (records.some(record => record.type === 'attributes' || [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1 &&
        (node.matches('[data-chat-turn],[data-native-work-reply],.bt-time-sep') || node.querySelector('[data-native-work-reply]'))))) sync()
    })
    observer.observe(flow, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-native-work-reply'] })
    return () => {
      observer.disconnect()
      for (const row of folded) row.removeAttribute('data-bt-folded-reply')
    }
  }, [replyIds, originals])
  return h('details', { className: 'bt-brief-updates', ref: disclosure, onToggle: event => {
    if (!event.currentTarget.open) setOriginals(false)
  } },
    h('summary', null, t('Main updates ({count})', { count: updates.length })),
    hasOriginals ? h('button', { type: 'button', className: 'bt-soft', 'aria-pressed': originals,
      onClick: () => setOriginals(value => !value) }, t('Show original turns')) : null,
    updates.map(message => h(ProductChatRow, { key: message.id, kind: 'bot', text: message.text, message, onQuote })))
}

function Delegation({ group, updates, receipts, onQuote, onRole, renderItem, renderDetails }) {
  const { id, brief, rows } = group
  const requested = brief.requestedItems?.length ? brief.requestedItems : [brief]
  const placeholder = brief.planned === false && !rows[0].receipt.ticketId && rows[0].receipt.status !== 'accepted'
  const original = requested[0].goal ?? brief.goal
  const conflict = rows[0].planConflict
  const ids = JSON.stringify({ workBriefId: id, mainMessageId: brief.mainMessageId, conflict, items: rows.map(work => ({
    workItemId: work.brief.workItemId, ticketId: work.receipt.ticketId, directionVersion: work.control?.ticketVersion,
    assignmentId: work.control?.assignment?.id, generation: work.control?.assignment?.generation,
    sessionId: work.control?.assignment?.sessionId, reportId: work.progress?.report?.id, deliveries: work.progress?.deliveries,
  })) }, null, 2)
  return h('article', { className: 'bt-main-work bt-delegation', 'data-work-brief-id': id, tabIndex: -1,
    'aria-label': t('Delegation for {goal}', { goal: original }) },
    h('header', null, h('strong', null, t('Work brief')),
      placeholder ? h('span', { role: 'status' }, phaseLabel(workPhase(rows[0])))
        : h('span', null, rows.length === 1 ? t('1 work item') : t('{count} work items', { count: rows.length })),
      h('button', { type: 'button', className: 'bt-soft', onClick: () => onRole({ role: 'router', id: 'router',
        workBriefId: id, title: original }) }, t('View in Router'))),
    !brief.mainMessageId ? h('p', { className: 'bt-main-status' }, t('Original message link unavailable.')) : null,
    conflict ? h('p', { className: 'bt-main-error' }, t('Conflicting request. The original plan was kept.')) : null,
    placeholder ? h('div', null, requested.map((intent, index) => h(Requirements, { key: index, intent })), renderDetails?.(rows[0]),
      rows[0].receipt.reason ? h('p', { className: 'bt-main-error' }, rows[0].receipt.reason) : null)
      : rows.map(work => h(WorkItem, { key: work.brief.workItemId ?? id, work, onRole, renderItem, renderDetails })),
    h('footer', null,
      !placeholder && brief.requestedItems?.length ? h('details', null, h('summary', null, t('Original requirements')),
        requested.map((intent, index) => h(Requirements, { key: index, intent }))) : null,
      updates?.length ? h(WorkUpdates, { updates, onQuote }) : null,
      h('details', null, h('summary', null, t('Technical details')),
        h('pre', { tabIndex: 0 }, ids), h(CopyText, { text: ids, label: t('Copy details') }),
        receipts?.map((detail, index) => h('div', { key: index }, h('strong', null, t('Tool output')),
          h('pre', { tabIndex: 0 }, detail.text), detail.truncated ? h('p', null, t('Only the first part of this turn is available here.')) : null)))))
}

export function DelegationCards({ works, history, ...props }) {
  return groupDelegations(works).map(group => h(Delegation, { key: group.id, group,
    updates: history.updates.get(group.id), receipts: history.receipts.get(group.id), ...props }))
}

export const DELEGATION_CSS = `
[data-chat-flow] [data-bt-folded-reply]{display:none!important}
.bt-native-message-actions{display:flex;gap:4px 20px;flex-wrap:wrap;align-items:center;font-size:13px;color:var(--bt-ink-2)}
.bt-native-message-actions .bt-message-actions+ .bt-message-actions{border-inline-start:1px solid var(--bt-line);padding-inline-start:12px}
.bt-brief-updates button[aria-pressed=true]{background:var(--bt-active);color:var(--bt-ink)}
.bt-main-work.bt-delegation{
  width:100%;max-width:100%;min-width:0;margin:8px auto 0;padding:0;border:0;background:transparent;
  font:400 var(--dsh-content-font-size,var(--bt-font-body))/1.55 var(--bt-font);color:var(--bt-ink);overflow-wrap:anywhere
}
.bt-delegation>header,.bt-delegation>footer,.bt-brief-links,.bt-message-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;color:var(--bt-ink-2);font-size:13px;line-height:20px}
.bt-delegation>header{padding:0 8px 4px 12px}
.bt-delegation>header strong{color:var(--bt-ink);font-size:var(--bt-font-body);font-weight:600}
.bt-delegation button.bt-soft,.bt-message-actions button.bt-soft{min-height:32px;height:auto;white-space:normal;overflow-wrap:anywhere;max-width:100%;padding:4px 8px;border-radius:var(--bt-radius-input)}
.bt-delegation>header button.bt-soft{margin-inline-start:auto;border:0;background:transparent;font-size:inherit;color:var(--bt-ink-2)}
.bt-delegation>header button.bt-soft:hover{background:var(--bt-surface-hover);color:var(--bt-ink)}
.bt-delegation :is(button,summary,details,pre):focus-visible,.bt-message-actions button:focus-visible,.bt-message-extra summary:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-delegation summary,.bt-message-extra summary{cursor:pointer;min-height:34px;line-height:20px;padding:8px 0;box-sizing:border-box}
.bt-delegation summary::marker,.bt-message-extra summary::marker{color:var(--bt-ink-2)}.bt-delegation summary:hover{color:var(--bt-accent)}
.bt-brief-item{padding-inline:12px;background:var(--bt-surface-raised)}
.bt-brief-item:first-of-type{border-start-start-radius:var(--bt-radius-card);border-start-end-radius:var(--bt-radius-card)}
.bt-brief-item:last-of-type{border-end-start-radius:var(--bt-radius-card);border-end-end-radius:var(--bt-radius-card)}
.bt-brief-item+.bt-brief-item>summary{border-block-start:1px solid var(--bt-line)}
.bt-brief-item:not([open]):hover{background:var(--bt-surface-hover)}
.bt-brief-item>summary{display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;padding:10px 4px;line-height:1.5;list-style:none}
.bt-brief-item>summary::-webkit-details-marker{display:none}
.bt-brief-item>summary>svg{flex:none;width:16px;height:16px;color:var(--bt-ink-2)}
.bt-brief-item[open]>summary>svg{transform:rotate(90deg)}
.bt-brief-goal{flex:1 1 160px;min-width:0;white-space:pre-wrap;color:var(--bt-ink);font-weight:500}
.bt-brief-version{font-size:var(--bt-font-small);color:var(--bt-ink-2);font-variant-numeric:tabular-nums}
.bt-brief-phase{min-width:0;margin-inline-start:auto;color:var(--bt-ink-2);font-size:13px;font-weight:500;display:inline-flex;align-items:center;gap:8px}
.bt-brief-phase:before{content:'';background:currentColor;border-radius:var(--bt-radius-round);width:6px;height:6px;flex:none}
.bt-brief-phase[data-phase=running]{color:var(--bt-accent-text)}
.bt-brief-phase[data-phase=reported]{color:var(--bt-green)}
.bt-brief-phase:is([data-phase=waiting],[data-phase=environment-waiting],[data-phase=blocked]){color:var(--bt-warn)}
.bt-brief-phase:is([data-phase=waiting],[data-phase=environment-waiting],[data-phase=blocked]):before{border-radius:0;transform:rotate(45deg)}
.bt-brief-phase:is([data-phase=failed],[data-phase=rejected]){color:var(--bt-danger)}
.bt-brief-phase:is([data-phase=failed],[data-phase=rejected]):before{border-radius:0}
.bt-brief-body{padding:0 4px 16px}.bt-brief-body :is(.bt-main-work-detail,.bt-main-work-id){margin-top:8px;line-height:20px;white-space:pre-wrap}
.bt-brief-body .bt-main-work-handoff-actions label{min-width:0;max-width:100%}.bt-brief-body select{max-width:100%}
.bt-brief-facts{margin:0 0 8px;padding:8px 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(120px,100%),1fr));gap:12px;font-size:13px}
.bt-brief-facts dt,.bt-brief-requirements span{color:var(--bt-ink-2);font-size:12px}.bt-brief-facts dd{margin:4px 0 0}
.bt-delegation>footer{gap:0 16px;padding:0 12px;font-size:var(--bt-font-small)}
.bt-delegation>footer details{min-width:0;max-width:100%}
.bt-delegation>footer details[open]{flex-basis:100%;padding-bottom:8px}
.bt-brief-requirements{margin:8px 0;color:var(--bt-ink);white-space:pre-wrap}.bt-brief-requirements p{margin:4px 0}.bt-brief-requirements span{margin-inline-end:8px}
.bt-delegation pre,.bt-message-extra pre{overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;font-size:12px;line-height:20px;color:var(--bt-ink)}
.bt-message-extra{font-size:13px;color:var(--bt-ink-2)}.bt-product-message .bt-bubble{min-width:0;overflow-wrap:anywhere}.bt-product-message pre{overflow:auto;max-width:100%}
.bt-message-actions{gap:4px}.bt-product-message-user+.bt-message-actions{justify-content:flex-end}
.bt-message-actions button.bt-soft{margin:0;color:var(--bt-ink-2);background:transparent;font-size:13px}
.bt-message-actions button.bt-soft:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-main-messages:has(>[data-main-message-id]){gap:8px}
.bt-main-messages .bt-product-message{margin:0 0 4px}.bt-message-extra+.bt-product-message{margin-top:4px}
:where(body:not([data-bt-layout=flat])) .bt-main-messages .bt-product-message[data-main-chat=bot]>.bt-bubble{
  padding:8px 16px;background:var(--bt-bubble);border-radius:var(--bt-radius-popover);border-end-start-radius:var(--bt-radius-menu-item)
}
.bt-main-messages .bt-product-message .bt-bubble :is(pre,table){max-width:100%;overflow:auto;scrollbar-width:thin}
.bt-main-messages .bt-product-message .bt-bubble:has(table){overflow-x:auto}
.bt-main-messages .bt-main-error{white-space:pre-wrap;overflow-wrap:anywhere}
:is(.bt-main-messages,.bt-native-turn-cards) .bt-main-message-attachments button.bt-soft{
  min-width:0;height:auto;white-space:normal;text-align:start;overflow-wrap:anywhere;
  color:var(--bt-ink);font-size:13px;border:0;background:var(--bt-surface-soft)
}
:is(.bt-main-messages,.bt-native-turn-cards) .bt-main-message-attachments button.bt-soft:enabled:hover{background:var(--bt-surface-hover)}
.bt-main-messages .bt-product-message-user~.bt-main-message-attachments{justify-content:flex-end}
@media(hover:hover) and (pointer:fine){
  .bt-main-messages .bt-message-actions[data-message-role] button.bt-soft{min-height:28px;font-size:var(--bt-font-small)}
  .bt-main-messages>[data-main-message-id]:has(+[data-main-message-id])>div:not(:hover,:focus-within)>
    .bt-message-actions:not(:has(.bt-message-feedback,[aria-expanded=true])){opacity:0}
}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-main-messages .bt-message-actions{transition:opacity var(--bt-duration-fast) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-brief-item>summary>svg{transition:transform var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-brief-item[open]>.bt-brief-body{animation:bt-main-reveal var(--bt-duration-base) var(--bt-ease-out)}
}
`
