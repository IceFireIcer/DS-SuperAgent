import { useSettingsForm } from './settings-edits.js'
import { createElement as h, useEffect, useRef, useState } from 'react'
import { EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { dateLocale, hostText, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { AutomationWorkLink, checkpointReasons, workForBudget } from './automation-work.js'

const levels = { global: 'Global', workspace: 'Workspace', project: 'Project', work: 'Work', goal: 'Goal',
  foreground: 'Foreground', background: 'Background', purpose: 'Purpose' }
const periods = { day: 'Daily', month: 'Monthly', lifetime: 'No reset' }
const purposes = { classification: 'Classification', preparation: 'Preparation', supervision: 'Supervision',
  summary: 'Summary', conversation: 'Conversations', planning: 'Planning usage',
  execution: 'Work usage', delegation: 'Subagent', other: 'Other' }
const purposeLabels = { ...purposes, embedding: 'Embedding' }
const metrics = { amount: 'Amount', tokens: 'Tokens', durationMs: 'Run time (seconds)', calls: 'Calls', concurrency: 'Concurrent calls' }
const shared = level => level !== 'foreground' && level !== 'background'
const targeted = level => level !== 'global' && shared(level)
const display = (metric, value) => metric === 'durationMs' ? value / 1000 : value
const format = (metric, value) => display(metric, value).toLocaleString(dateLocale(), { maximumSignificantDigits: 12 })
const blank = { level: 'global', period: 'day', limits: {}, foregroundReserve: {} }

function fields(values) {
  return Object.fromEntries(Object.entries(values).map(([metric, value]) => [metric, String(display(metric, value))]))
}

function numbers(values) {
  const result = {}
  for (const [key, text] of Object.entries(values)) {
    if (text === '') continue
    const value = Number(text)
    result[key] = key === 'durationMs' ? Math.round(value * 1000) : value
  }
  return result
}

function BudgetEditor({ rule, busy, save, cancel, conflict }) {
  const [level, setLevel] = useState(rule.level)
  const [targetId, setTargetId] = useState(rule.targetId ?? '')
  const [period, setPeriod] = useState(rule.period)
  const [currency, setCurrency] = useState(rule.currency ?? '')
  const [limits, setLimits] = useState(() => fields(rule.limits))
  const [reserve, setReserve] = useState(() => fields(rule.foregroundReserve))
  const values = numbers(limits)
  const holds = shared(level) ? numbers(reserve) : {}
  const keys = Object.keys(values)
  const tooLarge = keys.some(key => holds[key] > values[key])
  const validTarget = level === 'purpose' ? Object.hasOwn(purposes, targetId) : !targeted(level) || targetId.trim()
  const valid = !conflict && keys.length && validTarget && !tooLarge
    && (values.amount === undefined || /^[A-Z]{3}$/u.test(currency))
    && keys.every(key => [values[key], holds[key] ?? 0].every(value => value >= 0
      && (key === 'amount' ? Number.isFinite(value) : Number.isSafeInteger(value))))
  const select = (label, value, options, onChange) => h(FieldRow, { label, control: h(MenuSelect, {
    value, disabled: busy, onChange, options: Object.entries(options).map(([id, text]) => ({ value: id, label: t(text) })),
  }) })
  const input = (label, value, update, props, hint) => h(FieldRow, { label, hint, control: h('input', {
    className: 'bt-bs-input', 'aria-label': label, value, disabled: busy, onChange: event => update(event.currentTarget.value), ...props,
  }) })
  const amount = (key, held) => {
    const label = held ? t('Foreground reserve · {metric}', { metric: t(metrics[key]) }) : t(metrics[key])
    const value = held ? reserve : limits
    const update = held ? setReserve : setLimits
    return input(label, value[key] ?? '', text => update({ ...value, [key]: text }), {
      type: 'number', min: 0, step: key === 'amount' ? 'any' : key === 'durationMs' ? 0.001 : 1,
      ...(held ? { max: limits[key] } : {}),
    })
  }
  const submit = event => {
    event?.preventDefault()
    if (!valid || busy) return
    const foregroundReserve = Object.fromEntries(keys.filter(key => holds[key] !== undefined).map(key => [key, holds[key]]))
    return save('usage-budget-save', { ...(rule.id ? { id: rule.id } : {}), expectedRevision: rule.revision ?? 0,
      level, period, ...(targeted(level) ? { targetId: targetId.trim() } : {}), limits: values, foregroundReserve,
      ...(values.amount === undefined ? {} : { currency }) })
  }
  const form = useSettingsForm({ submit, busy, valid })
  return h('form', { ...form, onKeyDown: event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
    event.preventDefault(); event.stopPropagation()
    if (!busy) cancel()
  } },
  select(t('Budget scope'), level, levels, next => { setLevel(next); setTargetId(next === 'purpose' ? 'classification' : '') }),
  level === 'purpose' ? select(t('Purpose'), targetId, purposes, setTargetId)
    : targeted(level) ? input(t('Scope ID'), targetId, setTargetId, { required: true, maxLength: 512 },
      level === 'work' ? t('Enter a work brief, work item or ticket ID. Child calls share this budget.') : undefined) : null,
  select(t('Reset period'), period, periods, setPeriod),
  h('p', { className: 'bt-ps-description' }, t('Leave a limit empty to skip it. A zero limit blocks that resource.')),
  Object.keys(metrics).map(key => h('div', { key }, amount(key, false),
    key === 'amount' && values.amount !== undefined ? input(t('Currency'), currency, text => setCurrency(text.toUpperCase()),
      { required: true, maxLength: 3, pattern: '[A-Z]{3}', placeholder: 'USD' },
      t('A spending limit blocks calls when the model price is unknown or uses another currency.')) : null,
    shared(level) && values[key] !== undefined ? amount(key, true) : null)),
  tooLarge ? h(InlineNotice, { tone: 'danger' }, t('The foreground reserve exceeds its limit.')) : null,
  h('p', { className: 'bt-ps-description' }, t('New limits apply to the next request, and calls already in progress still count toward usage.')),
  h('div', { className: 'bt-ps-actions bt-settings-save' },
    h('button', { type: 'submit', className: 'bt-send bt-soft bt-soft-sm', disabled: busy || !valid }, t('Save budget')),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: cancel }, t('Cancel'))))
}

function budgetTitle(rule) {
  const target = rule.level === 'purpose' ? t(purposeLabels[rule.targetId]) : rule.targetId
  return [t(levels[rule.level]), target, t(periods[rule.period])].filter(Boolean).join(' · ')
}

export function BackgroundCheckpoints({ data, onViewWork }) {
  if (!data.background?.length) return null
  const budgets = new Map(data.budgets.map(rule => [rule.id, budgetTitle(rule)]))
  const stages = { classification: t('Classification'), preparation: t('Preparation'), execution: t('Execution') }
  return h(SectionCard, { title: t('Background checkpoints'),
    description: t('Resume requires available budget, current rules, source access and permission. Manual stops require a separate resume.') },
  data.background.map(item => {
    const label = [stages[item.stage], item.projectId, item.ticketId ?? item.id].filter(Boolean).join(' · ')
    const details = [budgets.get(item.budgetId), item.metric && t(metrics[item.metric])]
    if (item.resetAt !== undefined) {
      const time = new Date(item.resetAt).toLocaleString(dateLocale())
      details.push(item.reason === 'cooldown' ? t('Cooldown until {time}', { time }) : t('Budget resets {time}', { time }))
    }
    if (item.evidence?.length) details.push(t('Evidence'), ...item.evidence)
    details.push(t('Next step'), item.nextStep)
    return h(FieldRow, { key: JSON.stringify([item.stage, item.id]), label, hint: details.filter(Boolean).join(' · '),
      control: h('div', { className: 'bt-ps-actions' },
        h(StatusChip, { tone: 'warn' }, t(checkpointReasons[item.reason] ?? 'Waiting for revalidation')),
        h(AutomationWorkLink, { onViewWork, ticketId: item.ticketId })) })
  }))
}

const exhausted = rule => Object.values(rule.remaining).includes(0)

function budgetPriority(rule) {
  if (exhausted(rule)) return 2
  return rule.priceUnknown || rule.unreconciledCalls || rule.lastPriceFailureAt !== undefined ? 1 : 0
}

function BudgetRow({ rule, busy, edit, save, readOnly, works, onViewWork }) {
  const [confirm, setConfirm] = useState(false)
  const editable = rule.level !== 'purpose' || Object.hasOwn(purposes, rule.targetId)
  const remove = () => {
    if (!confirm) { setConfirm(true); return }
    save('usage-budget-delete', { id: rule.id, expectedRevision: rule.revision })
  }
  return h(SectionCard, { title: budgetTitle(rule) },
    exhausted(rule) && h(StatusChip, { tone: 'warn' }, t('Budget exhausted')),
    rule.priceUnknown ? h(InlineNotice, { tone: 'warn' }, t('Unknown cost. Some calls lack a price in the selected currency.')) : null,
    rule.lastPriceFailureAt !== undefined ? h(InlineNotice, { tone: 'warn' }, t('Call blocked by unknown price · {time}', {
      time: new Date(rule.lastPriceFailureAt).toLocaleString(dateLocale()),
    })) : null,
    rule.missingUsageCalls ? h(InlineNotice, { tone: 'warn' }, t('Estimated usage for {count} calls without a report.', { count: rule.missingUsageCalls })) : null,
    rule.unreconciledCalls ? h(InlineNotice, { tone: 'warn' }, t('Waiting for receipts for {count} calls. Their estimates remain reserved.', { count: rule.unreconciledCalls })) : null,
    Object.entries(rule.limits).map(([metric, limit]) => {
      const show = value => format(metric, value)
      const label = [t(metrics[metric]), metric === 'amount' && rule.currency].filter(Boolean).join(' · ')
      const details = [t('Limit {value}', { value: show(limit) })]
      if (metric !== 'concurrency') details.push(t('Used {value}', { value: metric === 'amount' && rule.priceUnknown ? t('Unknown') : show(rule.used[metric]) }))
      details.push(t('Reserved {value}', { value: show(rule.reserved[metric]) }))
      if (rule.foregroundReserve[metric] !== undefined) {
        details.push(t('Protected for foreground {value}', { value: show(rule.foregroundReserve[metric]) }),
          t('Available to background {value}', { value: show(rule.backgroundRemaining[metric]) }))
      }
      return h(FieldRow, { key: metric, label, hint: details.join(' · '), control: h(StatusChip, {
        tone: rule.remaining[metric] === 0 ? 'warn' : 'neutral',
      }, t('{value} left', { value: show(rule.remaining[metric]) })) })
    }),
    rule.level === 'work' ? h(AutomationWorkLink, { onViewWork, ...workForBudget(rule.targetId, works) }) : null,
    !readOnly && h('div', { className: 'bt-ps-actions' },
      editable ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: edit }, t('Edit')) : null,
      h('button', { type: 'button', className: `bt-soft bt-soft-sm${confirm ? ' bt-danger' : ''}`, disabled: busy,
        onClick: remove, onBlur: () => setConfirm(false) }, confirm ? t('Confirm removal') : t('Remove'))))
}

function Budgets({ instanceId, call, readOnly, works, onViewWork, onNavigate }) {
  const [data, setData] = useState(null)
  const [editor, setEditor] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [revision, setRevision] = useState(0)
  const command = useRef(null)
  const conflict = error?.code === 'CONFIG_REVISION_CONFLICT'
  const launcher = useRef(null)
  const add = useRef(null)
  const edit = (event, rule) => { launcher.current = event.currentTarget; setEditor(rule) }
  useEffect(() => {
    if (editor || !data || !launcher.current) return
    const target = launcher.current.isConnected ? launcher.current : add.current
    target?.focus()
    launcher.current = null
  }, [editor, data])
  useEffect(() => {
    let active = true
    setData(null)
    setError(null)
    void call('usage-budget-list', { instanceId }).then(result => {
      if (active) setData(result)
    }).catch(failure => { if (active) setError(failure) })
    return () => { active = false }
  }, [call, instanceId, revision])
  const reload = () => { setEditor(null); setRevision(value => value + 1) }
  const save = async (endpoint, fields) => {
    if (busy || readOnly || conflict) return false
    const key = JSON.stringify([endpoint, fields])
    if (command.current?.key !== key) command.current = { key, id: crypto.randomUUID() }
    setBusy(true)
    setError(null)
    try {
      await call(endpoint, { instanceId, commandId: command.current.id, ...fields })
      command.current = null
      reload()
      return true
    } catch (failure) { setError(failure) }
    finally { setBusy(false) }
  }
  const refresh = h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: reload, disabled: busy }, t('Reload'))
  const notice = error ? h(InlineNotice, { tone: 'danger', action: refresh }, conflict
    ? t('This rule changed. Reload and review the latest version before trying again.') : hostText(error.message ?? String(error))) : null
  if (!data) return notice ?? h(InlineNotice, { tone: 'neutral' }, t('Loading…'))
  return h('div', { className: 'bt-ps-content bt-usage-budgets' }, notice,
    h(SectionCard, { description: t('Each request must fit every matching budget, with daily and monthly limits resetting at midnight UTC and foreground reserves reducing background capacity.') },
      h('div', { className: 'bt-product-operations-toolbar' },
        h('div', { className: 'bt-product-operations-summary' },
          data.pending ? h('span', null, t('Pending reservations: {count}', { count: data.pending })) : null,
          data.at ? h('span', { className: 'bt-set-hint' }, t('Last checked {time}', { time: new Date(data.at).toLocaleString(dateLocale()) })) : null),
        !editor && h('div', { className: 'bt-product-operations-actions' },
          onNavigate && h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => onNavigate('usage-overview') }, t('Usage')),
          error ? null : refresh,
          !readOnly && h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm', ref: add,
            onClick: event => edit(event, blank), disabled: busy }, t('Add budget')))),
      editor && !readOnly ? h(BudgetEditor, { rule: editor, busy, save, conflict, cancel: () => {
        if (conflict) reload()
        else { setEditor(null); setError(null) }
      } }) : null,
      !editor && !data.budgets.length ? h(EmptyState, { title: t('No usage budgets configured.') }) : null),
    h(BackgroundCheckpoints, { data, onViewWork }),
    [...data.budgets].sort((left, right) => budgetPriority(right) - budgetPriority(left)).map(rule => h(BudgetRow, {
      key: `${rule.id}:${rule.revision}`, rule, busy: busy || !!editor || conflict,
      save, edit: event => edit(event, rule), readOnly, works, onViewWork })))
}

export function UsageBudgetSettings({ binding, call, readOnly, works = [], onViewWork, onNavigate }) {
  return h(Budgets, { key: binding.instanceId, instanceId: binding.instanceId, call, readOnly, works, onViewWork, onNavigate })
}
