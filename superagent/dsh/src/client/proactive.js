import { createElement as h, Fragment, useState } from 'react'
import { t } from './i18n.js'
import { Segmented } from './motion.js'

const modes = { observe: 'Observe', prepare: 'Prepare', execute: 'Execute' }

export function proactiveModeLabel(mode) {
  return t(modes[mode === 'auto' ? 'prepare' : mode] ?? 'Observe')
}

export function proactiveMatch(source) {
  const schedule = source.kind === 'schedule'
  return { sourceInstanceIds: [source.sourceInstanceId], addressing: schedule ? ['direct'] : ['direct', 'mention'],
    actorKinds: schedule ? ['system'] : source.kind === 'github' ? ['bot', 'ci'] : ['bot'] }
}

export function ProactiveRuleFields({ draft, update, busy }) {
  const mode = draft.mode === 'auto' ? 'prepare' : draft.mode
  const field = (key, label, fallback, unit, min, max) => h('label', null, t(label),
    h('input', { type: 'number', className: 'bt-bs-input', required: true, disabled: busy, min, max, step: 'any',
      value: draft.budget[key] === '' ? '' : (draft.budget[key] ?? fallback) / unit,
      onChange: event => update(['budget', key], event.target.value === '' ? '' : Math.round(event.target.valueAsNumber * unit)) }))
  return h(Fragment, null,
    h(Segmented, { label: t('Mode'), value: mode }, Object.keys(modes).map(key =>
      h('button', { key, type: 'button', disabled: busy, 'aria-pressed': mode === key,
        onClick: () => update(['mode'], key) }, proactiveModeLabel(key)))),
    h('p', { className: 'bt-set-hint', role: 'status' }, mode === 'execute'
      ? t('Allow a Ticket for each verified result within this rule’s scope. High-risk actions still require confirmation.')
      : mode === 'prepare' ? t('Prepare files in isolation and wait for your approval before opening a Ticket.')
        : t('Record matches without calling a model.')),
    mode !== 'observe' ? h(Fragment, null,
      field('maxConcurrent', 'Concurrent preparations', 1, 1, 1, 100),
      field('cooldownMs', 'Cooldown (seconds)', 0, 1000, 0, 2_592_000),
      field('retentionMs', 'Keep preparation files (hours)', 604_800_000, 3_600_000, 1 / 3_600_000, 720)) : null)
}

export function ProactiveApproval({ run, instanceId, call, remote, busy, onApproved }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  if (run?.state !== 'prepared' || run.cleanedAt !== undefined) return null
  if (run.authorization) return h('p', { role: 'status' }, run.authorization.kind === 'approval'
    ? t('Approved for bounded work.') : t('Execution authorized by rule.'))
  if (remote || run.work || run.mode === 'observe' || !run.isolatedDirectory) return null
  const approve = async () => {
    setPending(true)
    setError('')
    try {
      const approved = await call('proactive-approve', { instanceId, runId: run.id, expectedRevision: run.ruleRevision,
        commandId: `approve-preparation:${run.id}:${run.ruleRevision}` })
      onApproved(approved)
    } catch (failure) { setError(failure.message) }
    finally { setPending(false) }
  }
  return h(Fragment, null,
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy || pending,
      onClick: () => { void approve() } }, pending ? t('Approving…') : t('Approve for one Ticket')),
    error ? h('p', { className: 'bt-main-error', role: 'alert' }, error) : null)
}
