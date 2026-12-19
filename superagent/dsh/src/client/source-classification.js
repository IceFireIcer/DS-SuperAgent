import { useSettingsEdit } from './settings-edits.js'
import { createElement as h, useEffect, useRef, useState } from 'react'
import { AutomationWorkLink } from './automation-work.js'
import { FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { t } from './i18n.js'
import { Segmented } from './motion.js'

const sourceNames = { github: 'GitHub', feishu: 'Feishu', im: 'Paired IM' }
const scopes = { github: 'Allowed bots and CI checks', feishu: 'Unaddressed group messages from allowed people', im: 'Forwarded messages from paired accounts' }
const modes = { off: 'Off', observe: 'Observe', auto: 'Auto' }
const hints = {
  off: 'Skip inference. Direct requests still go to Main.',
  observe: 'Record rule matches without sending data to a model.',
  auto: 'Use the checked classification model. Accepted events can open Tickets. Only uncertain events go to Router for review.',
}

function ClassificationHistory({ instanceId, sourceInstanceId, call, onViewWork }) {
  const [items, setItems] = useState(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const load = async () => {
    setBusy(true)
    setFailed(false)
    try { setItems((await call('source-classification-history', { instanceId, sourceInstanceId })).items) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return h('div', { className: 'bt-set-row bt-ps-row bt-ps-stack' },
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: () => void load() },
      t(items ? 'Refresh decisions' : 'Recent decisions')),
    failed ? h(InlineNotice, { tone: 'danger' }, t('Could not load decisions. Try again.')) : null,
    items?.length === 0 ? h('p', { className: 'bt-set-hint', role: 'status' }, t('No matches yet.')) : null,
    items?.map(item => {
      const batch = item.classification
      return h('details', { key: item.id },
        h('summary', null, `${item.threadId} · ${t(item.state)} · ${batch.hits} ${t('matches')} · ${batch.calls} ${t('model calls')}`),
        h('p', { className: 'bt-set-hint' }, [batch.model, `${batch.routerCalls} ${t('Router reviews')}`,
          batch.cost === 'unknown' ? t('Cost unknown') : t('No model cost'), `${t('Batch')} ${item.batchId}`].filter(Boolean).join(' · ')),
        item.items.map(decision => h('div', { className: 'bt-set-copy', key: decision.eventId },
          h('code', null, decision.eventId),
          h('span', null, `${t(decision.outcome)} · ${decision.reason}`),
          decision.classifier?.outcome === 'uncertain' ? h('span', null, `${t('Router review')} · ${decision.classifier.reason}`) : null,
          decision.evidence || decision.classifier?.evidence ? h('span', { className: 'bt-set-hint' }, decision.evidence ?? decision.classifier.evidence) : null,
          decision.receipt ? h('code', null, decision.receipt.ticketId) : null,
          h(AutomationWorkLink, { onViewWork, ticketId: decision.receipt?.ticketId }))))
    }))
}

function SourceRule({ item, instanceId, call, readOnly, onViewWork }) {
  const [draft, setDraft] = useState(item)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dirty, setDirty] = useState(false)
  const [conflict, setConflict] = useState(false)
  const command = useRef(null)
  const reload = async () => {
    setBusy(true)
    try {
      const result = await call('source-classification', { instanceId })
      const latest = result.items.find(source => source.sourceInstanceId === item.sourceInstanceId)
      if (!latest) { setDraft(null); return }
      setDraft(latest)
      command.current = null
      setDirty(false)
      setConflict(false)
      setError('')
    } catch { setError(t('Could not load source settings.')) }
    finally { setBusy(false) }
  }
  const update = values => {
    setError('')
    setDirty(true)
    setDraft(current => ({ ...current, ...values }))
  }
  const { sourceInstanceId, kind, mode, classificationPrompt, maxBatchSize, classificationMaxTokens, revision } = draft ?? item
  const valid = classificationPrompt.trim() && new TextEncoder().encode(classificationPrompt).length <= 4096
    && Number.isInteger(maxBatchSize) && maxBatchSize >= 1 && maxBatchSize <= 20
    && Number.isInteger(classificationMaxTokens) && classificationMaxTokens >= 1 && classificationMaxTokens <= 8192
  const save = async () => {
    if (!valid || busy || conflict || readOnly || !draft) return false
    setBusy(true)
    setError('')
    try {
      const fields = { instanceId, sourceInstanceId, expectedRevision: revision, mode, classificationPrompt, maxBatchSize, classificationMaxTokens }
      const key = JSON.stringify(fields)
      if (command.current?.key !== key) command.current = { key, commandId: crypto.randomUUID() }
      const saved = await call('source-classification-save', { ...fields, commandId: command.current.commandId })
      command.current = null
      setDraft(saved)
      setDirty(false)
      return true
    } catch (failure) {
      setConflict(failure.code === 'POLICY_REVISION_CONFLICT')
      setError(failure.code === 'POLICY_REVISION_CONFLICT' ? t('This source changed. Reload its settings.') : t('Could not save classification settings. Try again.'))
    } finally { setBusy(false) }
  }
  useSettingsEdit({ dirty: dirty && !!draft, saving: () => busy, save })
  if (!draft) return h(InlineNotice, null, t('No sources are connected.'))
  const locked = busy || readOnly || conflict
  const field = (key, label, max) => h(FieldRow, { label: t(label), control: h('input', { className: 'bt-bs-input',
    disabled: locked, type: 'number', min: 1, max, step: 1, value: draft[key],
    onChange: event => update({ [key]: event.target.value === '' ? '' : event.target.valueAsNumber }) }) })
  return h(SectionCard, { title: `${t(sourceNames[kind])} · ${t('Event classification')}`, description: `${sourceInstanceId} · ${t('Saved rules apply to new matching events.')}` },
    h(FieldRow, { label: t('Mode'), hint: t(hints[mode]), control: h(Segmented, { label: t('Mode'), value: mode },
      Object.entries(modes).map(([id, label]) => h('button', { key: id, type: 'button', disabled: locked,
        'aria-pressed': mode === id, onClick: () => update({ mode: id }) }, t(label)))) }),
    h(FieldRow, { label: t('Eligible events'), hint: draft.ruleIds.length ? draft.ruleIds.join(', ') : t(scopes[kind]),
      control: h(StatusChip, { tone: dirty ? 'warn' : 'neutral' }, dirty ? t('Unsaved changes') : `${t('Configuration version')} ${revision}`) }),
    kind === 'github' && !draft.allowedBots && mode !== 'off' ? h(InlineNotice, { tone: 'warn' }, t('No bots or CI accounts are authorized for this repository.')) : null,
    h(FieldRow, { label: t('Classification instructions'), layout: 'stack', control: h('textarea', {
      className: 'bt-bs-input', rows: 3, disabled: locked, required: true, value: classificationPrompt,
      onChange: event => update({ classificationPrompt: event.target.value }) }) }),
    field('maxBatchSize', 'Events per batch', 20), field('classificationMaxTokens', 'Output tokens per batch', 8192),
    !valid ? h(InlineNotice, { tone: 'danger' }, t('Use instructions of 1–4096 bytes, 1–20 events and 1–8192 tokens.')) : null,
    error ? h(InlineNotice, { tone: 'danger', action: h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: reload }, t('Reload')) }, error,
      dirty ? ` ${t('Reload replaces this draft only.')}` : null) : null,
    !readOnly && h('div', { className: 'bt-ps-actions bt-settings-save' }, h('button', { type: 'button', className: 'bt-soft', disabled: !valid || !dirty || locked,
      onClick: () => void save() }, t('Save classification settings'))),
    h(ClassificationHistory, { instanceId, sourceInstanceId, call, onViewWork }))
}

export function SourceClassificationSettings({ binding, call, readOnly, onViewWork }) {
  const { instanceId } = binding
  const [view, setView] = useState(null)
  const [generation, setGeneration] = useState(0)
  const reload = () => setGeneration(previous => previous + 1)
  useEffect(() => {
    let active = true
    setView(null)
    void call('source-classification', { instanceId }).then(result => {
      if (active) setView({ instanceId, items: result.items })
    }).catch(() => { if (active) setView({ instanceId, error: true }) })
    return () => { active = false }
  }, [instanceId, call, generation])
  if (view?.instanceId !== instanceId) return h(InlineNotice, null, t('Loading settings…'))
  if (view.error) return h(InlineNotice, { tone: 'danger', action: h('button', { type: 'button', className: 'bt-soft', onClick: reload }, t('Reload')) }, t('Could not load source settings.'))
  if (!view.items?.length) return h(InlineNotice, null, t('No sources are connected.'))
  return h('div', { className: 'bt-ps-content bt-source-classification' }, view.items.map(item =>
    h(SourceRule, { key: item.sourceInstanceId, item, instanceId, call, readOnly, onViewWork })))
}
