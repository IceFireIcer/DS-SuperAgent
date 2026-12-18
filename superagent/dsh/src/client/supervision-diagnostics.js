import { createElement as h, useLayoutEffect, useRef } from 'react'
import { dateLocale, t } from './i18n.js'

const addressFields = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId']
const address = target => Object.fromEntries(addressFields.map(key => [key, target[key]]))
const findings = { normal: 'Normal activity', 'normal-wait': 'Normal waiting', unknown: 'Unknown',
  'repeated-failure': 'Repeated job failures', stopped: 'Manually stopped',
  ready: 'Ready for review', ended: 'Execution ended', 'no-progress': 'No progress observed', loop: 'Repeated attempts',
  deviation: 'Goal deviation', duplicate: 'Duplicate proposal suppressed', 'budget-exhausted': 'Inspection budget reached' }
const blocks = { stopped: 'A manual stop protects this work. Review its confirmation before an explicit resume.',
  unknown: 'Verify the original operations before choosing a new attempt.',
  waiting: 'Review the pending question or external condition.', paused: 'Review the active execution pauses.',
  stale: 'Reload work to check its current execution and direction.', remote: 'Open the local product window to decide.',
  permission: 'Your current access allows observation.', closed: 'This work has ended.',
  deciding: 'A decision is in progress.' }
const nextSteps = { verify: 'Use Check original jobs to verify the outcome.', resume: 'Review Resume work to lift the manual stop.',
  receipts: 'Check the original device or external receipt before retrying.',
  'stop-protected': 'Keep the manual stop while its result is being verified.', refresh: 'Reload the latest work and diagnosis.',
  answer: 'Open the work question to review the waiting condition.', pause: 'Review Execution pauses before continuing.',
  decision: 'Review the current supervision proposal.', retry: 'Review Retry work after checking the original results.',
  observe: 'Continue observing the saved progress and evidence.' }
const proposalStates = { proposed: 'Awaiting a decision', deciding: 'Decision in progress', approved: 'Proposal approved', rejected: 'Proposal rejected' }
const faultKinds = { healthy: 'Host healthy', 'normal-wait': 'Host waiting normally', 'component-failure': 'Host component failure',
  'setup-missing': 'Host setup missing', 'setup-failed': 'Host setup failed', 'service-failure': 'Host service failure',
  recovered: 'Host recovered', 'restart-timeout': 'Host restart timed out', 'restart-failed': 'Host restart failed',
  'budget-exhausted': 'Host restart budget reached' }
const faultResults = { silent: 'Recorded', notified: 'Notification sent', suppressed: 'Repeated notification suppressed',
  stopped: 'Host stopped', recovered: 'Host recovered', timeout: 'Timed out', failed: 'Failed' }
const inspectionStates = { completed: 'Inspection completed', partial: 'Inspection partially completed',
  failed: 'Inspection failed', 'budget-exhausted': 'Inspection budget reached' }
const actionStates = { done: 'Action completed', failed: 'Action failed' }
const checkStates = { checked: 'Verification completed', failed: 'Verification failed', unknown: 'Verification outcome unknown' }
const timestamp = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 8.64e15
  ? new Date(value).toLocaleString(dateLocale()) : t('Time unknown')

function Entry({ label, children }) {
  return h('div', { className: 'bt-diagnostics-entry' }, h('dt', null, t(label)), h('dd', null, children))
}

function RepeatedExecution({ summary, restricted }) {
  if (summary?.kind === 'none') return t('No repeated completed jobs observed.')
  if (!summary?.executions) return t('Unknown')
  const label = t('Same command executed {executions} times, {failures} failed.', summary)
  if (restricted) return label
  return h('details', null,
    h('summary', null, label),
    h('p', null, t('Completed jobs in this execution and environment.')),
    summary.jobs?.length ? h('ol', null, summary.jobs.map(job => h('li', { key: job.id },
      h('code', null, job.id), ' · ', t('Exit code {code}', { code: job.exitCode }), ' · ', timestamp(job.at)))) : null)
}

function Evidence({ evidence, target, onOpenEvidence, disabled }) {
  if (!evidence) return null
  return h('details', { className: 'bt-diagnostics-evidence' },
    h('summary', null, t('Recorded evidence')),
    h('dl', null,
      h(Entry, { label: 'Execution arrangement' }, evidence.assignmentId || t('Unknown')),
      h(Entry, { label: 'Execution generation' }, evidence.generation || t('Unknown')),
      h(Entry, { label: 'Work direction' }, evidence.directionVersion ?? t('Unknown')),
      h(Entry, { label: 'Unknown effects' }, evidence.unknownEffects ?? t('Unknown')),
      h(Entry, { label: 'Unknown jobs' }, evidence.unknownJobs ?? t('Unknown'))),
    evidence.text ? h('p', { className: 'bt-diagnostics-text' }, evidence.text) : null,
    evidence.truncated ? h('p', null, t('The saved evidence is partial.')) : null,
    evidence.reportId && evidence.assignmentId && evidence.generation && evidence.directionVersion && onOpenEvidence
      ? h('button', { type: 'button', className: 'bt-soft', disabled,
        onClick: event => onOpenEvidence({ ...address(target), kind: 'report', reportId: evidence.reportId,
          generation: evidence.generation, assignmentId: evidence.assignmentId, directionVersion: evidence.directionVersion },
        event.currentTarget) }, t('Open Worker report')) : null)
}

function Proposals({ rows, control, blocked, canDecide, disabled, onOpenDecision, onOpenEvidence }) {
  return h('section', { 'aria-label': t('Proposals for human decision') }, h('h4', null, t('Proposals for human decision')),
    !rows.length ? h('p', null, t('No saved supervision proposals.')) : h('ul', null, rows.map(proposal => {
      const bound = !!proposal.version && !!proposal.fingerprint && !!proposal.id && !!proposal.target?.assignmentId
        && addressFields.every(key => proposal.target[key] === control[key]) && !!control.generation
        && proposal.target.generation === control.generation && proposal.target.directionVersion === control.ticketVersion
      const available = !!canDecide && proposal.canDecide && proposal.current && bound && !blocked && !control.manualStop
        && !control.unknown && !control.paused && !control.waiting && proposal.status === 'proposed'
      return h('li', { key: proposal.id, 'data-supervision-proposal': proposal.id },
        h('strong', null, t(proposal.kind === 'pause' ? 'Pause this work' : 'Correct the work direction')),
        h('p', null, t(proposalStates[proposal.status] || 'Unknown'), ' · ', timestamp(proposal.createdAt)),
        h('p', null, t('Proposal version {version}', { version: proposal.version || t('Unknown') })),
        proposal.reason ? h('p', { className: 'bt-diagnostics-text' }, proposal.reason) : null,
        h('dl', null, h(Entry, { label: 'Recommendation' }, proposal.recommendation || t('Unknown')),
          h(Entry, { label: 'Impact' }, t(proposal.impact || 'Unknown'))),
        proposal.decidedAt ? h('p', null, t('Decision time'), ' · ', timestamp(proposal.decidedAt)) : null,
        proposal.action ? h('p', null, t(proposal.action.kind === 'stop' ? 'Work stop' : 'Work direction'), ' · ',
          t(actionStates[proposal.action.status] || 'Unknown')) : null,
        proposal.action?.error ? h('p', { className: 'bt-diagnostics-text' }, proposal.action.error) : null,
        !available && proposal.status === 'proposed' ? h('p', null,
          t(blocks[proposal.unavailable || blocked] || (canDecide ? blocks.stale : blocks.permission))) : null,
        h(Evidence, { evidence: proposal.evidence, target: control, onOpenEvidence, disabled }),
        available && onOpenDecision ? h('button', { type: 'button', className: 'bt-soft', disabled,
          onClick: event => onOpenDecision({ kind: 'supervision', focusId: `supervision:${proposal.id}`,
            proposalId: proposal.id, fingerprint: proposal.fingerprint, work: proposal.target }, event.currentTarget) },
        t('Review supervision proposal')) : null)
    })))
}

export function SupervisionDiagnostics({ diagnostics, control, onOpenDecision, onOpenEvidence, canDecide = false, disabled = false }) {
  const root = useRef(null)
  const focused = useRef(null)
  useLayoutEffect(() => {
    const previous = focused.current
    if (previous && (!previous.isConnected || previous.disabled)
      && (document.activeElement === document.body || document.activeElement === previous)) root.current?.focus()
  })
  const focusProps = { ref: root, tabIndex: -1, onFocusCapture: event => { focused.current = event.target } }
  if (!diagnostics) return h('p', { ...focusProps, className: 'bt-supervision-diagnostics' }, t('This Host has no saved diagnostics in the work response.'))
  const matches = addressFields.every(key => diagnostics[key] === control?.[key])
    && diagnostics.controlRevision === control?.revision && diagnostics.ticketVersion === control?.ticketVersion
    && diagnostics.generation === control?.generation
  if (!matches) return h('p', { ...focusProps, className: 'bt-supervision-diagnostics', role: 'status' }, t('Reload work to check the current diagnosis.'))
  const { diagnosis = {}, proposals = [], history = [], recoveries = [], faults = {}, inspection, restricted } = diagnostics
  const authorized = !!canDecide && !!diagnostics.canDecide && !restricted && !diagnostics.blocked
  return h('section', { ...focusProps, className: 'bt-supervision-diagnostics', 'aria-label': t('Supervision diagnosis'),
    'data-supervision-diagnostics': diagnostics.ticketId },
    h('h3', null, t('Supervision diagnosis')),
    h('dl', null,
      h(Entry, { label: 'Saved finding' }, t(findings[diagnosis.finding] || 'Unknown')),
      h(Entry, { label: 'Last inspection' }, timestamp(diagnosis.at)),
      h(Entry, { label: 'Repeated execution' }, h(RepeatedExecution, { summary: diagnostics.repeatedExecution, restricted })),
      h(Entry, { label: 'Decision access' }, t(authorized ? 'May decide on current proposals' : 'Observation only'))),
    !restricted && diagnosis.reason ? h('p', { className: 'bt-diagnostics-text' }, diagnosis.reason) : null,
    diagnostics.blocked ? h('p', null, t(blocks[diagnostics.blocked] || blocks.stale)) : null,
    h('p', null, h('strong', null, t('Next step')), ' · ', t(nextSteps[diagnostics.next] || nextSteps.refresh)),
    !restricted && diagnosis.progress ? h('div', null, h('h4', null, t('Latest Worker progress')),
      h('p', null, timestamp(diagnosis.progress.at)),
      h(Evidence, { evidence: { reportId: diagnosis.progress.reportId, text: diagnosis.progress.evidence,
        truncated: diagnosis.progress.truncated, generation: control.generation,
        assignmentId: diagnosis.progress.assignmentId, directionVersion: control.ticketVersion },
      target: control, onOpenEvidence, disabled })) : !restricted && h('p', null, t('No Worker report is attached to this observation.')),
    restricted ? h('p', null, t('Open the local product window for diagnostic evidence and proposals.'))
      : h(Proposals, { rows: proposals, control, blocked: diagnostics.blocked, canDecide: authorized, disabled, onOpenDecision, onOpenEvidence }),
    h('section', { 'aria-label': t('Automatic recovery and verification') }, h('h4', null, t('Automatic recovery and verification')),
      !recoveries.length ? h('p', null, t('No saved automatic verification.')) : h('ul', null, recoveries.map((row, index) =>
        h('li', { key: `${row.at}:${row.kind}:${index}` },
          h('p', null, t(row.kind === 'stop' ? 'Stop verification' : 'Remote work verification'), ' · ', t(checkStates[row.status] || 'Unknown')),
          h('p', null, timestamp(row.at), ' · ', t(row.current ? 'Same execution and direction' : 'Earlier execution or direction')),
          !restricted && row.error ? h('p', { className: 'bt-diagnostics-text' }, row.error) : null,
          !restricted ? h(Evidence, { evidence: row.evidence, target: control, onOpenEvidence, disabled }) : null))),
      !restricted && faults.history?.some(row => row.action === 'restart') ? h('p', null, t('Host restart outcomes are recorded under Host fault detection.')) : null),
    h('details', null, h('summary', null, t('Observation history')),
      !history.length ? h('p', null, t('No saved supervision observation.')) : h('ol', null, history.map((row, index) =>
        h('li', { key: `${row.at}:${row.finding}:${index}` },
          h('p', null, t(findings[row.finding] || 'Unknown'), ' · ', timestamp(row.at)),
          h('p', null, t(row.current ? 'Same execution and direction' : 'Earlier execution or direction')),
          !restricted && row.reason ? h('p', { className: 'bt-diagnostics-text' }, row.reason) : null,
          !restricted ? h(Evidence, { evidence: row.evidence, target: control, onOpenEvidence, disabled }) : null)))),
    h('details', null, h('summary', null, t('Host fault detection')),
      h('p', null, t('These records apply to the Host.')),
      diagnostics.restricted ? h('p', null, t('Host diagnostic details require local access.'))
        : !faults.history?.length ? h('p', null, t(faults.configured ? 'No saved Host fault inspection.' : 'Host fault detection has no saved configuration.'))
          : h('ol', null, faults.history.map(row => h('li', { key: row.id },
            h('p', null, t(faultKinds[row.kind] || 'Unknown'), ' · ', timestamp(row.at)),
            h('p', null, t(row.action === 'restart' ? 'Host restart' : 'Host observation'), ' · ', t(faultResults[row.result] || 'Unknown')),
            row.budget ? h('p', null, t('Restart budget {used} / {max}', row.budget)) : null,
            row.detail ? h('p', { className: 'bt-diagnostics-text' }, row.detail) : null))),
      !restricted && inspection ? h('div', null, h('p', null, t(inspectionStates[inspection.status] || 'Unknown'), ' · ', timestamp(inspection.at)),
        inspection.budget ? h('p', null, t('Inspection budget {used} / {max}', inspection.budget)) : null,
        inspection.error ? h('p', { className: 'bt-diagnostics-text' }, inspection.error) : null) : null),
    diagnostics.truncated ? h('p', null, t('The saved diagnostic history is partial.')) : null)
}

export const SUPERVISION_DIAGNOSTICS_CSS = `
.bt-supervision-diagnostics{display:grid;gap:10px;min-width:0;padding-block:12px;border-block-start:1px solid var(--bt-line);color:var(--bt-ink);font:14px/1.5 var(--bt-font);overflow-wrap:anywhere}
.bt-supervision-diagnostics :is(h3,h4,p,dl,dd){margin:0}.bt-supervision-diagnostics h3{font-size:15px;font-weight:600}.bt-supervision-diagnostics h4{font-size:14px;font-weight:600}
.bt-supervision-diagnostics :is(section,details,li){display:block;min-width:0}.bt-supervision-diagnostics section>*+*,.bt-supervision-diagnostics details[open]>*+*,.bt-supervision-diagnostics li>*+*{margin-block-start:6px}
.bt-supervision-diagnostics dl{display:grid;gap:4px}.bt-diagnostics-entry{display:grid;grid-template-columns:minmax(140px,1fr) minmax(0,3fr);gap:12px}.bt-diagnostics-entry dt{color:var(--bt-ink-2)}
.bt-work-control .bt-supervision-diagnostics :is(ul,ol){max-height:360px;overflow:auto;overscroll-behavior:contain;padding-inline-start:20px;margin-block:8px}
.bt-supervision-diagnostics li+li{margin-block-start:12px}.bt-supervision-diagnostics summary{cursor:pointer;min-height:28px}.bt-supervision-diagnostics .bt-diagnostics-text{white-space:pre-wrap}
.bt-supervision-diagnostics :is(button,summary):focus-visible,.bt-supervision-diagnostics:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-supervision-diagnostics :is(dd,li,summary,code){min-width:0;overflow-wrap:anywhere}.bt-supervision-diagnostics code{white-space:pre-wrap}
.bt-supervision-diagnostics [data-supervision-proposal]{border-inline-start:2px solid var(--bt-line);padding-inline-start:12px}
.bt-supervision-diagnostics .bt-diagnostics-entry:first-child dd{font-weight:600}
`
