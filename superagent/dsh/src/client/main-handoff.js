import { createElement as h } from 'react'
import { dateLocale, t } from './i18n.js'
import { roleName } from './roles.js'

export const isMainHandoff = message => message.role === 'system' && message.id.startsWith('main-session-rollover:')

export function handoffAnchor(message, entries) {
  const boundary = message.handoff?.throughSeq
  if (!Number.isSafeInteger(boundary)) return
  return entries.findLast(({ event }) => event.type === 'turn/end' && event.seq <= boundary)?.event.seq
}

function timestamp(value) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 8.64e15) return t('No record')
  const date = new Date(value)
  return h('time', { dateTime: date.toISOString() }, date.toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'medium' }))
}

function inheritance(record) {
  const checks = record.checks ?? []
  const row = (label, count, status, detail) => h('div', { key: label }, h('dt', null, label),
    h('dd', null, count > 0 ? [status, count, detail].filter(Boolean).join(' · ') : t('No record')))
  const references = (label, key, inherited = 0) => {
    const known = checks.filter(item => typeof item[key] === 'boolean')
    const valid = known.filter(item => item[key]).length
    const stale = known.length - valid
    return h('div', { key: label }, h('dt', null, label), h('dd', null, !known.length && !inherited ? t('No record')
      : [inherited && t('Inherited') + ' · ' + inherited, valid && t('Reference only') + ' · ' + valid, stale && t('No longer current') + ' · ' + stale].filter(Boolean).join(' / ')))
  }
  return h('dl', null,
    row(t('Work goals'), record.goals, t('Inherited')),
    references(t('Latest requirements'), 'requirementCurrent', record.requirements),
    references(t('Work directions'), 'directionCurrent'), references(t('Execution authority'), 'mandateCurrent'),
    references(t('User decisions'), 'answerCurrent'), references(t('Unanswered questions'), 'questionCurrent'),
    row(t('Queued inputs'), record.queue, t('Reference only'), record.queuedSequences?.map(seq => '#' + seq).join(', ')),
    row(t('Work index'), record.workCount, t('Inherited')), row(t('Evidence references'), record.evidenceCount, t('Reference only')))
}

export function MainHandoff({ message, current }) {
  const record = message.handoff
  if (!record) return h('p', { className: 'bt-handoff' }, t('Handoff details unavailable'))
  const reasons = { context: t('Context limit'), update: t('Context limit during a work update'),
    adoption: t('Session in use'), upgrade: t('Session upgrade'), source: t('Context limit during source processing') }
  const stage = (name, at, detail) => h('li', null, h('span', null, name), detail && h('span', null, detail), timestamp(at))
  const { firstReply, failure } = record
  return h('details', { className: 'bt-handoff', 'data-main-handoff': record.generation },
    h('summary', null, t('{role} handoff · generation {generation}', { role: roleName('main'), generation: record.generation }),
      h('span', null, firstReply ? t('Recovery confirmed') : failure ? t('Recovery failed · {code}', failure)
        : record.reason ? t('Awaiting the first reply') : t('Older handoff · approximate boundary'))),
    h('p', null, [reasons[record.reason], Number.isSafeInteger(current) && t('Current generation · {generation}', { generation: current }),
      Number.isSafeInteger(record.throughMessage) && t('Through message {sequence}', { sequence: record.throughMessage })].filter(Boolean).join(' · ')),
    h('ol', null, stage(t('Preparing handoff'), record.preparedAt),
      stage(t('Checkpoint saved'), record.checkpointAt, Number.isSafeInteger(record.throughSeq)
        ? t('Saved through event {sequence}', { sequence: record.throughSeq }) : undefined),
      stage(t('Successor created'), record.successorAt), stage(t('Binding switched'), record.switchedAt),
      failure && stage(t('Recovery failed · {code}', failure), failure.createdAt),
      firstReply ? stage(t('Recovery confirmed'), firstReply.createdAt, t('First reply · message {sequence}', firstReply))
        : h('li', null, record.reason ? t('Awaiting the first reply') : t('No record'))),
    inheritance(record))
}

export const MAIN_HANDOFF_CSS = `
.bt-handoff{min-width:0;width:100%;box-sizing:border-box;margin:12px auto;border-block:1px solid var(--bt-line);color:var(--bt-ink-2);font-size:var(--bt-font-small);overflow-wrap:anywhere}
.bt-handoff summary{cursor:pointer;color:var(--bt-ink);padding:10px 2px;font-weight:600}
.bt-handoff summary span{display:inline-block;margin-inline-start:10px;color:var(--bt-ink-2);font-weight:400}
.bt-handoff ol,.bt-handoff dl{padding:0;margin:10px 0 16px;display:grid;gap:6px}
.bt-handoff li,.bt-handoff dl>div{display:flex;gap:6px 12px;align-items:baseline;flex-wrap:wrap}
.bt-handoff li:before{content:'';align-self:center;width:6px;height:6px;border-radius:50%;background:var(--bt-accent-text)}
.bt-handoff li span:first-child,.bt-handoff dt{color:var(--bt-ink)}
.bt-handoff time,.bt-handoff dd{margin:0 0 0 auto;font-variant-numeric:tabular-nums}
.bt-handoff dl{grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));column-gap:24px;border-top:1px solid var(--bt-line);padding-top:10px}
`
