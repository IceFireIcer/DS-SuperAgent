import { useSettingsForm } from './settings-edits.js'
import { MenuSelect } from './menu-select.js'
import { createElement as h, useEffect, useRef, useState } from 'react'
import { DetailList, EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { hostText, t } from './i18n.js'

const levels = ['global', 'workspace', 'project', 'work', 'operation']
const names = {
  global: 'Global', workspace: 'Workspace', project: 'Project', work: 'Work', operation: 'Operation',
  allow: 'Allow', confirm: 'Confirm', deny: 'Deny', low: 'Low risk', medium: 'Medium risk', high: 'High risk',
  pending: 'Awaiting approval', approved: 'Approved', denied: 'Declined', revoked: 'Revoked', used: 'Used', blocked: 'Blocked',
  'not-applied': 'Not executed', running: 'Running', unknown: 'Needs verification', applied: 'Executed',
  hold: 'On hold', recheck: 'Recheck requested', stop: 'Stop requested',
}
const name = key => t(names[key] ?? key)
const summary = item => `${item.capability} / ${item.resource} / ${item.action}`
const scope = rule => [name(rule.level), rule.targetId].filter(Boolean).join(' · ')
const tone = decision => decision === 'deny' ? 'danger' : decision === 'confirm' ? 'warn' : 'success'
const blank = { level: 'global', targetId: '', capability: '', resource: '', action: '', decision: 'confirm', risk: 'low',
  description: '', enabled: true, reusable: false }

function RuleEditor({ rule, busy, cancel, save }) {
  const [draft, setDraft] = useState({ ...blank, ...rule })
  const canReuse = draft.level === 'project' && draft.decision !== 'deny' && draft.risk !== 'high'
    && draft.capability.trim() !== '*' && draft.resource.trim() !== '*' && ['comment', 'push'].includes(draft.action.trim())
  const valid = [draft.capability, draft.resource, draft.action, ...(draft.level === 'global' ? [] : [draft.targetId])]
    .every(value => value.trim())
  const field = (key, label, options) => {
    const update = value => setDraft(previous => ({ ...previous, [key]: value }))
    const control = options ? h(MenuSelect, { value: draft[key], disabled: busy, onChange: update,
      options: options.map(value => ({ value, label: name(value) })) })
      : h('input', { 'aria-label': label, value: draft[key], autoFocus: key === 'capability', disabled: busy, required: key !== 'description',
        className: 'bt-bs-input', maxLength: 512, onChange: event => update(event.currentTarget.value) })
    return h(FieldRow, { label, control })
  }
  const toggle = (key, label, hint) => h(FieldRow, { label, hint, control: h('input', {
    type: 'checkbox', 'aria-label': label, checked: draft[key], disabled: busy,
    onChange: event => setDraft({ ...draft, [key]: event.currentTarget.checked }),
  }) })
  const submit = event => {
    event?.preventDefault()
    if (!valid || busy) return
    return save('operation-policy-save', { expectedRevision: rule.revision ?? 0, ...(rule.id ? { id: rule.id } : {}),
      level: draft.level, ...(draft.level === 'global' ? {} : { targetId: draft.targetId.trim() }),
      capability: draft.capability.trim(), resource: draft.resource.trim(), action: draft.action.trim(), decision: draft.decision,
      risk: draft.risk, reusable: canReuse && draft.reusable, enabled: draft.enabled, description: draft.description.trim() })
  }
  const form = useSettingsForm({ submit, busy, valid })
  return h('form', { ...form, onKeyDown: event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    if (!busy) cancel()
  } },
  h('p', { className: 'bt-ps-description' }, t('Global, Workspace, Project, Work and Operation rules can each narrow access, with denials taking priority over confirmations and permissions.')),
  field('level', t('Policy level'), levels),
  draft.level !== 'global' ? field('targetId', t('Scope ID')) : null,
  field('capability', t('Capability')), field('resource', t('Resource')), field('action', t('Action')),
  h('details', null, h('summary', null, t('Examples')),
    h('p', { className: 'bt-ps-description' }, t('For Worker tools, use environment as the capability, the environment ID as the resource and read, write, test, command, shell, push or commit as the action.')),
    h('p', { className: 'bt-ps-description' }, t('For GitHub comments, use github as the capability, owner/repo as the resource and comment as the action.'))),
  field('decision', t('Decision'), ['allow', 'confirm', 'deny']), field('risk', t('Risk'), ['low', 'medium', 'high']),
  h('p', { className: 'bt-ps-description' }, t('Comments and pushes require initial approval, only exact project rules allow reuse, and high-risk actions always need approval.')),
  canReuse ? toggle('reusable', t('Allow project reuse'), t('Reuse requires the same resource, parameters, work, generation and device.')) : null,
  field('description', t('Description')), toggle('enabled', t('Rule active')),
  h('div', { className: 'bt-ps-actions bt-settings-save' },
    h('button', { type: 'submit', className: 'bt-send bt-soft bt-soft-sm', disabled: busy || !valid }, t('Save policy')),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: cancel, disabled: busy }, t('Cancel'))))
}

function Confirmation({ label, confirm, busy, submit }) {
  const [pending, setPending] = useState(false)
  return h('button', { type: 'button', className: `bt-soft bt-soft-sm${pending ? ' bt-danger' : ''}`, disabled: busy,
    onBlur: () => setPending(false), onClick: () => pending ? submit() : setPending(true) }, pending ? confirm : label)
}

function RuleRow({ rule, edit, busy, save }) {
  const hint = [scope(rule), rule.id, rule.description, rule.reusable ? t('Allow project reuse') : null].filter(Boolean).join(' · ')
  return h(FieldRow, { label: summary(rule), hint, control: h('div', { className: 'bt-ps-actions' },
    h(StatusChip, { tone: rule.enabled ? tone(rule.decision) : 'neutral' }, rule.enabled ? name(rule.decision) : t('Off')),
    h('span', { className: 'bt-ps-hint' }, name(rule.risk)),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: edit }, t('Edit')),
    h(Confirmation, { label: t('Remove'), confirm: t('Confirm removal'), busy,
      submit: () => save('operation-policy-delete', { id: rule.id, expectedRevision: rule.revision }) })) })
}

function ApprovalRow({ approval, busy, save, focus }) {
  const row = useRef(null)
  useEffect(() => {
    if (!focus) return
    row.current?.focus({ preventScroll: true })
    row.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focus])
  const { request, rules = [], status, stale } = approval
  const pending = !stale && status === 'pending' && approval.decision !== 'deny'
  const decide = (approved, reusable = false) => save('operation-approval-decide', { approvalId: approval.id, approved, reusable })
  const items = [
    { label: t('Operation'), value: approval.operationId }, { label: t('Workspace'), value: request.workspaceId },
    { label: t('Project'), value: request.projectId }, { label: t('Work'), value: request.workItemId },
    { label: t('Device ID'), value: request.deviceId }, { label: t('Generation'), value: request.generation },
    { label: t('Parameter digest'), value: approval.parameterDigest, mono: true },
  ].filter(item => item.value)
  return h('div', { ref: row, tabIndex: -1, 'data-approval': approval.id },
    h('div', { className: 'bt-ps-actions' }, h('strong', null, summary(request)),
      h(StatusChip, { tone: stale ? 'neutral' : tone(approval.decision ?? 'confirm') }, stale ? t('Out of date') : name(status)),
      approval.reusable ? h(StatusChip, null, t('Project reuse')) : null),
    h(DetailList, { items }),
    approval.reason === 'high-risk-confirmation' ? h('p', { className: 'bt-ps-description' }, t('High-risk actions require approval every time.')) : null,
    approval.reason === 'mode-confirmation' ? h('p', { className: 'bt-ps-description' }, t('The current mode requires confirmation.')) : null,
    approval.reason === 'no-policy' ? h('p', { className: 'bt-ps-description' }, t('No rule grants this operation.')) : null,
    rules.map(rule => h('div', { className: 'bt-ps-hint', key: rule.id },
      [scope(rule), rule.id, summary(rule), rule.matched === false ? t('Outside allowed scope') : name(rule.decision)].join(' · '))),
    pending ? h('div', { className: 'bt-ps-actions' },
      h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm', disabled: busy, onClick: () => decide(true) }, t('Approve once')),
      approval.canReuse ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
        onClick: () => decide(true, true) }, t('Approve for this project')) : null,
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: () => decide(false) }, t('Decline'))) : null,
    status === 'approved' ? h(Confirmation, { label: t('Revoke approval'), confirm: t('Confirm revoke'), busy,
      submit: () => save('operation-approval-revoke', { approvalId: approval.id }) }) : null)
}

function ReceiptRow({ receipt, busy, save }) {
  const { operationId, request, revision, state, decision, externalReceipt } = receipt
  const unresolved = state === 'unknown'
  const decide = value => save('operation-receipt-decide', { operationId, expectedRevision: revision, decision: value })
  const items = [
    { label: t('Operation'), value: operationId }, { label: t('Ticket'), value: receipt.ticketId },
    { label: t('Project'), value: request.projectId }, { label: t('Work'), value: request.workItemId },
    { label: t('Generation'), value: receipt.generation }, { label: t('Attempts'), value: String(receipt.attempts) },
    { label: t('Approval'), value: receipt.approvalId }, { label: t('Operation policies'), value: receipt.ruleIds?.join(', ') },
    { label: t('Parameter digest'), value: receipt.parameterDigest, mono: true },
    { label: t('Comment ID'), value: externalReceipt?.messageId }, { label: t('Job ID'), value: receipt.jobId },
    { label: t('Receipt digest'), value: externalReceipt?.digest, mono: true },
  ].filter(item => item.value)
  return h('div', null,
    h('details', { open: unresolved },
      h('summary', null, h('strong', null, summary(request)), receipt.targetId ? ` · ${receipt.targetId} ` : ' ',
        h(StatusChip, { tone: unresolved ? 'warn' : state === 'applied' ? 'success' : 'neutral' },
          externalReceipt?.outcome === 'cancelled' ? t('Cancelled') : name(state)),
        decision && (unresolved || decision === 'stop') ? h(StatusChip, { tone: decision === 'stop' ? 'danger' : 'neutral' }, name(decision)) : null),
      h(DetailList, { items })),
    unresolved && decision !== 'stop' ? h('div', { className: 'bt-ps-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: () => decide('recheck') }, t('Check again')),
      decision !== 'hold' ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
        onClick: () => decide('hold') }, t('Keep paused')) : null,
      h(Confirmation, { label: receipt.ticketId ? t('Stop work') : t('Stop'), confirm: t('Confirm stop'), busy,
        submit: () => decide('stop') })) : null)
}

function PolicySettings({ instanceId, call, approvalId }) {
  const [data, setData] = useState(null)
  const [editor, setEditor] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [refresh, setRefresh] = useState(0)
  const command = useRef(null)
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
    void call('operation-policy-list', { instanceId }).then(result => {
      if (active) setData(result)
    }).catch(failure => { if (active) setError(failure) })
    return () => { active = false }
  }, [instanceId, call, refresh])
  const reload = () => { setEditor(null); setRefresh(value => value + 1) }
  const save = async (endpoint, fields) => {
    if (busy) return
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
  const retry = h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: reload }, t('Reload'))
  const notice = error ? h(InlineNotice, { tone: 'danger', action: retry }, hostText(error.message ?? String(error))) : null
  if (!data) return notice ?? h(InlineNotice, { tone: 'neutral' }, t('Loading…'))
  const approvals = data.approvals ?? []
  const receipts = data.receipts ?? []
  return h('div', { className: 'bt-ps-content bt-operation-policy' }, notice,
    receipts.length ? h(SectionCard, { title: t('Operation receipts') },
      receipts.map(receipt => h(ReceiptRow, { key: receipt.operationId, receipt, busy: busy || !!editor, save }))) : null,
    h(SectionCard, { title: t('Operation requests'), description: approvals.some(item => !item.stale && item.status === 'pending')
      ? t('Review the operation and its rules. After approval, retry the same operation to apply the decision.') : undefined },
      approvals.length ? approvals.map(approval => h(ApprovalRow, { key: approval.id, approval, focus: approval.id === approvalId, busy: busy || !!editor, save }))
        : h(EmptyState, { title: t('No operation requests.') }),
      !editor && !error ? retry : null),
    h(SectionCard, { title: t('Operation policies') },
      levels.flatMap(level => (data.policies ?? []).filter(rule => rule.level === level).map(rule => h(RuleRow, { key: rule.id, rule,
        busy: busy || !!editor, edit: event => edit(event, rule), save }))),
      editor ? h(RuleEditor, { rule: editor, busy, save, cancel: () => { setEditor(null); setError(null) } })
        : h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm', ref: add, disabled: busy, onClick: event => edit(event, blank) }, t('Add policy'))))
}

export function OperationPolicySettings({ binding, call, approvalId }) {
  return h(PolicySettings, { key: binding.instanceId, instanceId: binding.instanceId, call, approvalId })
}
