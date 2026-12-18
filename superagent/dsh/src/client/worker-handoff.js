import { createElement as h } from 'react'
import { CopyText } from './copy-text.js'
import { ContextEvidenceChain } from './context-evidence-chain.js'
import { dateLocale, t } from './i18n.js'
import { workStatusCopy } from './work-feedback.js'

const changes = { rollover: 'Context window handoff', retry: 'Execution retry', migration: 'Device migration', takeover: 'Host recovery' }
const stages = { created: 'Successor created', switched: 'Binding switched', confirmed: 'First successor progress' }
const fields = {
  goal: 'Original goal', constraints: 'Work constraints', mandate: 'Execution mandate', input: 'Follow-up at handoff',
  recovery: 'Follow-up recovery',
  latest: 'Latest follow-up', question: 'Pending question', decision: 'User decision', checkpoint: 'Work checkpoint',
  completed: 'Completed stages', report: 'Worker report', evidence: 'Original evidence',
}
const states = {
  included: 'Inherited', reference: 'Reference only', stale: 'Out of date', missing: 'Record unavailable', none: 'None',
  recorded: 'Recorded', waiting: 'Waiting for an answer', answered: 'Answered', queued: 'Queued', sent: 'Sent to Worker',
  persisted: 'Saved in session', 'handed-back': 'Returned to Router', handback: 'Returned to Router', requeued: 'Requeued',
  exhausted: 'Recovery attempts exhausted', ready: 'Report received', attention: 'Question submitted', delivered: 'Delivered',
}
const checkpoints = { plan: 'Plan', direction: 'Direction', failure: 'Failed attempt', progress: 'Progress', completed: 'Report received' }
const authority = { active: 'Holds execution authority', inactive: 'No active execution authority', unknown: 'Execution authority unconfirmed' }
const stamp = value => new Date(value).toLocaleString(dateLocale())
const direction = number => t('Direction {number}', { number })
export const runName = run => t('Run {number}', { number: run.arrangementNumber ?? run.number })
export const sessionName = run => t('Session {number}', { number: run.sessionGeneration ?? run.sessionNumber })
export const changeName = run => changes[run?.change] ? t(changes[run.change]) : ''
const binding = run => [runName(run), sessionName(run)].join(' · ')

export function WorkerAuthority({ data, openHistory }) {
  const { handoff } = data
  if (!handoff) return null
  const current = data.runs.find(run => run.current)
  const { automatic, constraint, currentDirection, currentReason, currentStatus } = handoff
  const status = constraint === 'stopped' ? t('Human stop in force') : currentReason === 'worker-handback'
    ? t('Returned to Router') : workStatusCopy(currentStatus)
  return h('div', { className: 'bt-worker-authority' },
    h('strong', null, t(authority[handoff.authority] ?? authority.unknown)),
    h('span', null, [current && binding(current), direction(currentDirection), status].filter(Boolean).join(' · ')),
    openHistory && automatic ? h('button', { type: 'button', className: 'bt-soft', onClick: openHistory },
      t('Context window handoff'), ' · ', t(stages[automatic.stage])) : null)
}

function runLink(data, choose, assignmentId) {
  const run = data.runs.find(row => row.assignmentId === assignmentId)
  if (!run) return null
  if (run.assignmentId === data.assignmentId) return h('strong', null, binding(run))
  return h('button', { type: 'button', className: 'bt-soft', onClick: () => choose(run) }, binding(run))
}

function AutomaticHandoff({ data, choose }) {
  const { automatic } = data.handoff
  const { timing, throughSeq, switchedAt, progress, failure } = automatic
  const confirmed = [
    ['Handoff prepared', timing?.preparedAt], ['Session checkpoint saved', timing?.checkpointAt],
    [stages.created, timing?.successorAt], [stages.switched, switchedAt], [stages.confirmed, progress?.at],
  ].filter(([, at]) => Number.isFinite(at))
  const previous = data.runs.find(row => row.assignmentId === automatic.previousAssignmentId)
  const ids = [previous?.sessionId, automatic.successorSessionId].filter(Boolean).join('\n')
  return h('section', { className: 'bt-worker-handoff' },
    h('h3', null, t('Context window handoff')),
    h('div', { className: 'bt-worker-actions' }, runLink(data, choose, automatic.previousAssignmentId),
      h('span', null, '→'), runLink(data, choose, automatic.assignmentId) ?? t('Binding switch unconfirmed'),
      automatic.directionVersion != null ? h('span', null, direction(automatic.directionVersion)) : null),
    h('p', null, t('Last confirmed stage'), ' · ', t(stages[automatic.stage])),
    failure ? h('p', null, t(automatic.assignmentId ? 'Successor execution failed' : 'Binding switch interrupted'), ' · ',
      failure.code, ' · ', stamp(failure.at)) : null,
    data.visibility === 'local' ? h('details', null, h('summary', null, t('Handoff milestones')),
      h('ol', null, confirmed.map(([label, at]) => h('li', { key: label }, t(label), ' · ', h('time', null, stamp(at))))),
      h('p', null, t('Last inherited event'), ' · ', throughSeq == null ? t('Unavailable') : `#${throughSeq}`),
      progress ? h('p', null, t('First successor progress'), ' · ', `#${progress.endSeq}`,
        progress.assignmentId && progress.assignmentId !== automatic.assignmentId ? runLink(data, choose, progress.assignmentId) : null) : null,
      ids ? h('pre', null, ids) : null, ids ? h(CopyText, { text: ids }) : null) : null)
}

export function WorkerEvidence({ data, call, assignmentId = data.assignmentId, reportId, checkpointId }) {
  const run = data.runs.find(item => item.assignmentId === assignmentId)
  if (!run || !reportId && !checkpointId || data.visibility !== 'local') return null
  const address = { instanceId: data.instanceId, conversationId: data.conversationId, observationId: data.observationId,
    generation: run.generation, ...(reportId ? { reportId } : { checkpointId }) }
  return h(ContextEvidenceChain, { role: 'worker', address, scopeKey: data.mainId, call })
}

function Material({ row, data, choose, call }) {
  const metadata = [checkpoints[row.stage] && t(checkpoints[row.stage]), row.revision != null && t('Revision {number}', { number: row.revision }),
    row.directionVersion != null && direction(row.directionVersion)].filter(Boolean)
  return h('div', null, h('dt', null, t(fields[row.field])),
    h('dd', null, h('strong', null, t(states[row.state] ?? states.missing)),
      metadata.length ? h('span', { className: 'bt-worker-muted' }, ' · ', metadata.join(' · ')) : null,
      row.text ? h('p', null, row.text) : null,
      row.assignmentId && row.assignmentId !== data.assignmentId ? runLink(data, choose, row.assignmentId) : null,
      ['checkpoint', 'completed', 'report'].includes(row.field) && row.ref && row.assignmentId
        ? h(WorkerEvidence, { data, call, assignmentId: row.assignmentId,
          ...(row.field === 'report' ? { reportId: row.ref } : { checkpointId: row.ref }) }) : null,
      row.ref ? h('details', null, h('summary', null, t('Reference')), h('pre', null, row.ref), h(CopyText, { text: row.ref })) : null))
}

export function WorkerHandoff({ data, choose, call }) {
  const { handoff } = data
  if (!handoff) return h('p', { className: 'bt-worker-muted' }, t('Handoff records are unavailable on this Host.'))
  return h('section', { className: 'bt-worker-continuity' },
    h(WorkerAuthority, { data }),
    handoff.automatic ? h(AutomaticHandoff, { data, choose }) : null,
    handoff.partial ? h('p', { className: 'bt-worker-muted' }, t('Some history records are unavailable.')) : null,
    data.visibility === 'local' && handoff.materials?.length ? h('details', { className: 'bt-worker-materials' },
      h('summary', null, t('Requirements and retained results')),
      h('dl', { className: 'bt-worker-fields' }, handoff.materials.map((row, index) =>
        h(Material, { key: `${row.field}-${index}`, row, data, choose, call })))) : null)
}

export const WORKER_HANDOFF_CSS = `
.bt-worker-authority{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;padding:10px 0;border-bottom:1px solid var(--bt-line)}
.bt-worker-authority span,.bt-worker-handoff .bt-worker-actions{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-worker-authority button{margin-inline-start:auto}
.bt-worker-handoff .bt-worker-actions{margin:8px 0;align-items:baseline}
.bt-worker-continuity .bt-soft{font-size:var(--bt-font-small);margin:4px 0}
.bt-worker .bt-worker-materials>summary{color:var(--bt-ink);font:inherit;font-weight:600;padding:9px 0}
.bt-worker-materials dd{min-width:0}.bt-worker-materials dd strong{font-weight:500}
.bt-worker-materials dd details,.bt-worker-materials dd p{margin:4px 0}
.bt-worker-materials dd details summary{width:fit-content;padding:2px 0}
`
