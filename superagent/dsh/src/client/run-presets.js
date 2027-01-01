import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { modelChoices } from './model-readiness.js'
import { Card, Row } from './product-card.js'
import { DetailList, InlineNotice } from './product-settings-components.js'
import { ROLE_IDS, roleName } from './roles.js'
import { useSettingsDraft, useSettingsEdit } from './settings-edits.js'

const modes = { 'low-cost': 'Low cost', balanced: 'Balanced', 'high-performance': 'High performance', autonomous: 'Autonomous' }
const fields = { calls: 'Execution calls per day', concurrency: 'Concurrent execution calls',
  inputTokens: 'Estimated input tokens', outputTokens: 'Estimated output tokens' }
const scopes = { global: 'Global', foreground: 'Foreground', purpose: 'Work usage' }
const periods = { day: 'Daily', month: 'Monthly', lifetime: 'No reset' }
const metrics = { amount: 'Amount', calls: 'Calls', concurrency: 'Concurrent calls', tokens: 'Tokens', durationMs: 'Run time (seconds)' }
const grants = { 'enable-rule': 'Enable an automation rule', 'grant-resources': 'Grant resource access', 'high-risk-action': 'Approve a high-risk action' }
const route = model => model?.provider && model?.model ? model.provider + '/' + model.model : t('Not configured')
const number = value => value.toLocaleString(dateLocale(), { maximumSignificantDigits: 10 })

function commandDraft(draft) {
  const result = { mode: draft.mode }
  if (Object.keys(draft.targets ?? {}).length) result.targets = draft.targets
  for (const field of Object.keys(fields)) if (draft[field] !== undefined && draft[field] !== '') result[field] = Number(draft[field])
  return result
}

function previewResult(value, draft) {
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 1
    || JSON.stringify(value.draft) !== JSON.stringify(draft) || !Array.isArray(value.targets)
    || !value.targets.some(target => target.role === 'main') || !value.budget?.effective || !value.budget.requested
    || !Number.isSafeInteger(value.budget.expectedRevision) || !Number.isSafeInteger(value.budget.hostWorkerSlots)
    || !Array.isArray(value.budget.restrictions) || !value.budget.id
    || !Array.isArray(value.automation?.requiresAuthorization)) throw new Error(t('The run preset preview could not be verified.'))
  return value
}

function BudgetLimits({ preview }) {
  const { budget } = preview
  const values = rule => Object.entries(rule.limits).map(([metric, amount]) => {
    const shown = metric === 'durationMs' ? amount / 1000 : amount
    const unit = metric === 'amount' ? ' ' + (rule.currency ?? t('Unknown')) : ''
    return t(metrics[metric] ?? metric) + ' ' + number(shown) + unit
  }).join(' · ')
  return h(Card, { title: t('Execution budget') },
    h(DetailList, { items: [
      { label: t('Execution calls per day'), value: t('Requested {requested} · effective {effective}',
        { requested: number(budget.requested.calls), effective: number(budget.effective.calls) }) },
      { label: t('Concurrent execution calls'), value: t('Requested {requested} · effective {effective}',
        { requested: number(budget.requested.concurrency), effective: number(budget.effective.concurrency) }) },
      { label: t('Host Worker slots'), value: number(budget.hostWorkerSlots) },
    ] }),
    budget.restrictions.length ? h('details', { className: 'bt-run-preset-restrictions' },
      h('summary', null, t('Existing limits')),
      h(DetailList, { items: budget.restrictions.map(rule => ({
        label: t(scopes[rule.level] ?? rule.level) + ' · ' + t(periods[rule.period] ?? rule.period) + ' · v' + rule.revision,
        value: values(rule),
      })) })) : null)
}

function PresetPreview({ preview, focus }) {
  return h('section', { className: 'bt-run-preset-review', 'data-run-preset-preview': preview.revision,
    ref: focus, tabIndex: -1, 'aria-label': t('Run preset preview') },
  h(Card, { title: t('Configuration') + ' v' + preview.revision },
    h('div', { className: 'bt-table-scroll' },
      h('table', { className: 'bt-role-table' },
        h('thead', null, h('tr', null, ['Role', 'Model', 'Model source', 'Estimated cost per request'].map(label => h('th', { key: label, scope: 'col' }, t(label))))),
        h('tbody', null, preview.targets.map(target => h('tr', { key: target.role, 'data-run-preset-target': target.role },
          h('th', { scope: 'row' }, roleName(target.role)),
          h('td', null, route(target),
            !target.available ? h('p', { className: 'bt-main-error' }, t('Unavailable')) : null,
            target.contextWindow ? h('div', { className: 'bt-ps-description' },
              t('Context window {tokens} tokens', { tokens: number(target.contextWindow) })) : null),
          h('td', null, t(target.source === 'main' ? 'Follow Main' : 'Independent')),
          h('td', null, target.estimated ? number(target.estimated.amount) + ' ' + target.estimated.currency : t('Missing price'),
            target.pressure ? h('div', { className: 'bt-main-health-warning' }, t('Current budget requires review.')) : null))))))),
  h(BudgetLimits, { preview }),
  h(Card, { title: t('Automation scope') },
    h(DetailList, { items: [{ label: t('Automation rules'), value: t(preview.automation.scope === 'enabled-rules-only'
      ? 'Only enabled rules may run.' : 'Existing automation rules keep their current scope.') },
    { label: t('Separate authorization'), value: preview.automation.requiresAuthorization.map(action => t(grants[action] ?? action)).join(' · ') },
    { label: t('Model locks'), value: t('Work-specific model locks still apply.') }] })))
}

function SavedRun({ applied, settings }) {
  if (!applied) return null
  const current = settings.revision === applied.revision
  return h('div', { 'data-run-preset-applied': applied.revision },
    h('div', { className: 'bt-main-status', role: 'status' }, current
      ? t('Configuration v{revision} is active for new turns.', { revision: applied.revision })
      : t('Saved configuration v{revision}.', { revision: applied.revision })),
    current ? h(DetailList, { items: ROLE_IDS.filter(role => settings.roles[role]).map(role => ({
      label: roleName(role), value: [route(settings.roles[role].model),
        t(settings.roles[role].modelSource === 'main' ? 'Follow Main' : 'Independent')].join(' · '),
    })) }) : null,
    applied.limits ? h('div', { className: 'bt-ps-description' }, t('Execution budget v{version} · {calls} calls per day · {concurrency} concurrent',
      { version: applied.budget.revision, calls: number(applied.limits.calls), concurrency: number(applied.limits.concurrency) })) : null)
}

export function RunPresetSettings({ binding, call, roleSettings, rolesDirty, onApplied, onReload, onRevoked }) {
  const instanceId = binding.instanceId
  const [draft, setDraft] = useSettingsDraft('run-preset', null)
  const [prepared, setPrepared] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [revoked, setRevoked] = useState(false)
  const [applied, setApplied] = useState(null)
  const live = useRef(false)
  const submitting = useRef(false)
  const command = useRef(null)
  const trigger = useRef(null)
  const form = useRef(null)
  const review = useRef(null)
  const problem = useRef(null)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  useLayoutEffect(() => {
    if (busy) return
    if (error) problem.current?.focus()
    else if (prepared) review.current?.focus()
    else if (!draft && trigger.current) {
      trigger.current.focus()
      trigger.current = null
    }
  }, [busy, prepared, draft, error])
  const rememberError = failure => {
    if (['CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED', 'CLIENT_REVOKED'].includes(failure?.code)) {
      setRevoked(true); setDraft(null); setPrepared(null); onRevoked?.()
      return
    }
    setError(failure?.code === 'CONFIG_REVISION_CONFLICT' ? t('The configuration changed elsewhere. Your draft is still here.')
      : failure?.message ?? t('The preset operation failed.'))
    if (failure?.code === 'CONFIG_REVISION_CONFLICT') setConflict(true)
  }
  const update = change => {
    if (submitting.current || revoked) return
    setDraft(previous => ({ ...previous, ...change })); setPrepared(null); setError(''); setConflict(false)
    command.current = null
  }
  const discard = () => {
    if (submitting.current) return
    setDraft(null); setPrepared(null); setError(''); setConflict(false); command.current = null
  }
  const preview = async (nextDraft = draft) => {
    if (!nextDraft || submitting.current || revoked || rolesDirty || form.current && !form.current.checkValidity()) return false
    submitting.current = true; setBusy(true); setError('')
    try {
      const input = commandDraft(nextDraft)
      const value = previewResult(await call('preset-run-preview', { instanceId, draft: input }), input)
      if (!live.current) return false
      setPrepared({ value, fingerprint: JSON.stringify(input) }); setConflict(false)
      if (value.revision !== roleSettings.revision) await onReload?.()
      return true
    } catch (failure) { if (live.current) rememberError(failure); return false }
    finally { submitting.current = false; if (live.current) setBusy(false) }
  }
  const save = async () => {
    if (!draft || submitting.current || revoked || rolesDirty || !form.current?.checkValidity()) return false
    const input = commandDraft(draft)
    if (!prepared || prepared.fingerprint !== JSON.stringify(input) || conflict) { await preview(); return false }
    const value = prepared.value
    if (value.targets.some(target => !target.available) || value.budget.effective.calls < 1 || value.budget.effective.concurrency < 1) return false
    const payload = { instanceId, draft: input, expectedRevision: value.revision, expectedBudgetRevision: value.budget.expectedRevision }
    const fingerprint = JSON.stringify(payload)
    if (command.current?.fingerprint !== fingerprint) command.current = { fingerprint, id: crypto.randomUUID() }
    submitting.current = true; setBusy(true); setError('')
    try {
      const result = await call('preset-run-apply', { ...payload, commandId: command.current.id })
      if (!live.current) return false
      if (result?.mode !== input.mode || result.revision !== value.revision + 1 || result.budget?.id !== value.budget.id
        || result.budget.revision !== value.budget.expectedRevision + 1) throw new Error(t('The run preset save could not be verified.'))
      setApplied(result); setDraft(null); setPrepared(null); command.current = null
      try {
        const [rules] = await Promise.all([call('usage-budget-list', { instanceId }), onApplied?.(result)])
        if (!live.current) return true
        const rule = rules.budgets.find(row => row.id === result.budget.id && row.revision === result.budget.revision
          && row.level === 'purpose' && row.targetId === 'execution' && row.period === 'day')
        if (!rule) setError(t('The execution budget has changed. Check the latest limits.'))
        else setApplied({ ...result, limits: rule.limits })
      } catch { if (live.current) setError(t('Configuration saved. Could not refresh model settings.')) }
      return true
    } catch (failure) { if (live.current) rememberError(failure); return false }
    finally { submitting.current = false; if (live.current) setBusy(false) }
  }
  useSettingsEdit({ dirty: !!draft, saving: () => submitting.current, save, discard })
  const selectRole = (role, value) => {
    const targets = { ...draft.targets }
    if (value === 'current') delete targets[role]
    else {
      const follows = value === 'main'
      const ref = follows ? route(roleSettings.roles.main.model) : value
      const split = ref.indexOf('/')
      targets[role] = { ...roleSettings.roles[role].model, provider: ref.slice(0, split), model: ref.slice(split + 1) }
      if (role !== 'main') targets[role].modelSource = follows ? 'main' : 'custom'
    }
    update({ targets })
  }
  if (revoked) return h(InlineNotice, { tone: 'danger' }, t('Role presets require the local authorized product settings.'))
  const options = modelChoices(roleSettings.providers ?? [])
  const selected = prepared?.value
  const invalid = !selected || conflict || selected.targets.some(target => !target.available)
    || selected.budget.effective.calls < 1 || selected.budget.effective.concurrency < 1
  return h('section', { className: 'bt-run-presets bt-ps-content', 'aria-label': t('Run presets'), 'data-run-presets': true },
    h(Card, { title: t('Run presets') },
      h('div', { className: 'bt-set-row bt-product-preset-actions' }, Object.entries(modes).filter(([mode]) => roleSettings.runPresets.includes(mode)).map(([mode, label]) => h('button', {
        key: mode, type: 'button', className: 'bt-soft bt-soft-sm', 'data-run-preset-mode': mode, 'aria-pressed': draft?.mode === mode,
        disabled: busy || !!rolesDirty || !!draft, onClick: event => {
          trigger.current = event.currentTarget
          const next = { mode }
          setDraft(next); setPrepared(null); setApplied(null); setConflict(false); command.current = null
          void preview(next)
        },
      }, t(label)))),
      h(SavedRun, { applied, settings: roleSettings }),
      rolesDirty ? h(InlineNotice, null, t('Save or discard your role edits before changing a role here.')) : null),
    draft ? h('form', { ref: form, 'data-run-preset-draft': draft.mode, className: 'bt-product-preset-form',
      onSubmit: event => { event.preventDefault(); void preview() } },
    h(Card, { title: t(modes[draft.mode]) },
      ROLE_IDS.filter(role => roleSettings.roles[role]).map(role => {
        const target = draft.targets?.[role]
        const selected = target ? target.modelSource === 'main' ? 'main' : route(target) : 'current'
        const modelOptions = [{ value: 'current', label: t('Keep current selection'), detail: route(roleSettings.roles[role].model) },
          ...(role === 'main' ? [] : [{ value: 'main', label: t('Follow Main') }]), ...options]
        if (!modelOptions.some(option => option.value === selected)) modelOptions.push({ value: selected, label: t('Unavailable'), detail: selected, disabled: true })
        return h(Row, { key: role, label: roleName(role), hint: t('Model source') }, h(MenuSelect, { value: selected, options: modelOptions,
          label: t('{role} model for this preset', { role: roleName(role) }), 'data-run-preset-model': role,
          disabled: busy || !!rolesDirty, onChange: value => selectRole(role, value) }))
      }),
      Object.entries(fields).map(([field, label]) => h(Row, { key: field, label: t(label) },
        h('input', { className: 'bt-bs-input', type: 'number', min: 1, max: field === 'concurrency' ? 20 : 10_000_000, step: 1,
          'data-run-preset-field': field, 'aria-label': t(label), disabled: busy || !!rolesDirty, value: draft[field] ?? '',
          placeholder: String(field === 'inputTokens' ? 2048 : field === 'outputTokens' ? 1024 : selected?.budget.requested[field] ?? ''),
          onChange: event => update({ [field]: event.currentTarget.value }) })))),
    selected ? h(PresetPreview, { preview: selected, focus: review }) : null,
    conflict ? h(InlineNotice, { tone: 'warn' }, t('Refresh the preview to review the latest configuration and limits.')) : null,
    h('div', { className: 'bt-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: discard, 'data-run-preset-cancel': true }, t('Cancel')),
      h('button', { type: 'submit', className: 'bt-soft bt-soft-sm', disabled: busy || !!rolesDirty, 'data-run-preset-preview-button': true },
        t(conflict ? 'Refresh preview' : 'Preview changes')),
      h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm', 'data-run-preset-save': true, disabled: busy || !!rolesDirty || invalid,
        onClick: () => { void save() } }, t('Save run preset')))) : null,
    error ? h('div', { ref: problem, tabIndex: -1 }, h(InlineNotice, { tone: 'danger' }, error)) : null)
}

export const RUN_PRESET_CSS = `
.bt-run-presets{min-width:0}
.bt-run-presets .bt-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px}
.bt-run-preset-review{display:grid;gap:12px;outline-offset:3px}
.bt-run-preset-review:focus-visible{outline:2px solid var(--bt-focus)}
.bt-run-preset-restrictions summary{cursor:pointer;font-weight:500}
.bt-run-preset-review .bt-role-table p{margin:4px 0 0}
.bt-run-presets button[aria-pressed=true]{background:var(--bt-active);color:var(--bt-accent-text)}
`
