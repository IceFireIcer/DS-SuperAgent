import { useSettingsEdit } from './settings-edits.js'
import { createElement as h, Fragment, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { InlineNotice, StatusChip, FieldRow } from './product-settings-components.js'
import { ChevronDownIcon } from './icons.js'
import { MenuSelect } from './menu-select.js'
import { hostText, t } from './i18n.js'
import { roleName } from './roles.js'
import { selectableModels } from './model-readiness.js'
import { SettingsSectionContext } from './settings-sections.js'

const purposes = [
  { id: 'classification', title: 'Event classification', detail: 'Classify ambiguous events from the sources you allow. Clear requests and follow-ups go directly to Main.' },
  { id: 'summary', title: 'Summary and compression', detail: 'Shorten authorized progress notes when a conversation approaches its context limit.' },
]

const scopeLabels = {
  desktop: 'Desktop', feishu: 'Feishu', github: 'GitHub', schedule: 'Schedule', im: 'Paired IM',
}

function modelRef(route) {
  if (!route?.provider || !route.model || route.status === 'missing-main') return ''
  return `${route.provider}/${route.model}`
}

const errors = {
  AUXILIARY_INCOMPATIBLE: 'This model could not complete the selected task. Choose a compatible model.',
  AUXILIARY_MAIN_MISSING: 'Set a model for Main in Roles or choose a custom model.',
  AUXILIARY_UNSUPPORTED: 'This setting is unavailable here.',
  CONFIG_REVISION_CONFLICT: 'Auxiliary model settings changed. Reload before trying again.',
  MODEL_NOT_FOUND: 'The provider could not find this model. Check the model ID or refresh the model list.',
  PROVIDER_AUTH_FAILED: 'Check the provider API key and model access.',
  PROVIDER_PROTOCOL_MISMATCH: 'The endpoint did not accept this protocol. Check the base URL and protocol.',
  PROVIDER_UNAVAILABLE: 'The model service is unavailable. Check the endpoint or try again later.',
}

function draftOf(item) {
  const supported = item?.supported !== false && item?.status !== 'unavailable'
  // Older configurations stored an explicit route without a source.
  const source = item?.source ?? (modelRef(item) ? 'custom' : 'main')
  return {
    revision: item?.revision ?? 0,
    enabled: supported && item?.enabled === true,
    source,
    provider: source === 'custom' ? item.provider ?? '' : '',
    model: source === 'custom' ? item.model ?? '' : '',
    scopes: [...(item?.scopes ?? [])],
    availableScopes: item?.availableScopes ?? [],
    supported,
    checkedModel: supported && item?.checked === true ? modelRef(item) : '',
  }
}

function sameSettings(saved, draft) {
  return saved.enabled === draft.enabled && saved.source === draft.source
    && (draft.source === 'main' || saved.provider === draft.provider && saved.model === draft.model)
    && saved.scopes.length === draft.scopes.length && saved.scopes.every(scope => draft.scopes.includes(scope))
}

function problemOf(draft) {
  if (draft.source === 'custom' && !draft.provider) return 'Select a provider'
  if (draft.source === 'custom' && !draft.model) return 'Select a model'
  if (draft.enabled && !draft.scopes.length) return 'Choose allowed data'
}

function statusOf(draft, main, dirty) {
  if (!draft.supported) return ['neutral', 'Unavailable']
  const problem = problemOf(draft)
  if (problem) return ['warn', problem]
  if (dirty) return ['warn', 'Unsaved changes']
  if (!draft.enabled) return ['neutral', 'Off']
  const model = modelRef(draft.source === 'main' ? main : draft)
  if (!model) return ['warn', 'Main model missing']
  if (draft.checkedModel !== model) return ['warn', 'Check required before sending data']
  return ['success', 'Ready for authorized data']
}

function withCurrent(options, value) {
  if (!value || options.some(option => option.value === value)) return options
  return [{ value, label: `${value} · ${t('Unavailable')}`, disabled: true }, ...options]
}

function ModelFields({ purpose, draft, view, disabled, update }) {
  const settings = useContext(SettingsSectionContext)
  const custom = draft.source === 'custom'
  const provider = view.providers.find(item => item.id === draft.provider)
  const models = selectableModels(provider)
  const needsMain = !custom && !modelRef(view.main)
  const nextPage = view.providers.some(item => selectableModels(item).length) ? 'roles' : 'providers'
  const destination = settings?.sections?.[nextPage]
  const label = name => `${t(purpose.title)} · ${t(name)}`
  return h(Fragment, null,
    draft.enabled && h(FieldRow, { label: t('Model source'), control: h(MenuSelect, {
      label: label('Model source'), value: draft.source, disabled, onChange: source => update({ source }),
      options: [{ value: 'main', label: t('Follow Main') }, { value: 'custom', label: t('Custom model') }],
    }) }),
    draft.enabled && !custom && h(FieldRow, { label: t('Main model'),
      hint: needsMain ? t('Main model is not configured.') : undefined,
      control: needsMain && destination && !settings.readOnly && !destination.readOnly
        ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled,
          onClick: () => settings.navigate(nextPage) }, t(nextPage === 'roles' ? 'Choose a model for Main' : 'Set up a model'))
        : modelRef(view.main) }),
    draft.enabled && custom && h(FieldRow, { label: t('Provider'), control: h(MenuSelect, {
      label: label('Provider'), value: draft.provider, disabled, placeholder: t('Select a provider'),
      onChange: provider => update({ provider, model: '' }),
      options: withCurrent(view.providers.map(item => ({ value: item.id, label: item.name || item.id,
        disabled: !selectableModels(item).length })), draft.provider),
    }) }),
    draft.enabled && custom && h(FieldRow, { label: t('Model'), control: h(MenuSelect, {
      label: label('Model'), value: draft.model, disabled: disabled || !models.length, placeholder: t('Select a model'),
      onChange: model => update({ model }),
      options: withCurrent(models.map(item => ({ value: item.id,
        label: item.name && item.name !== item.id ? `${item.name} · ${item.id}` : item.id })), draft.model),
    }) }),
    h(FieldRow, { label: t('Allowed data'), hint: t(purpose.detail), layout: 'stack',
      control: h('div', { className: 'bt-ps-actions', role: 'group', 'aria-label': label('Allowed data') },
        draft.availableScopes.map(scope => h('label', { key: scope, className: 'bt-check' },
          h('input', { type: 'checkbox', checked: draft.scopes.includes(scope), disabled: disabled || !draft.enabled,
            onChange: event => update({ scopes: event.target.checked ? [...draft.scopes, scope] : draft.scopes.filter(value => value !== scope) }) }),
          h('span', null, purpose.id === 'summary' ? roleName(scope) : t(scopeLabels[scope]))))) }))
}

export function AuxiliaryModelSettings({ binding, call, readOnly, leaveRequest }) {
  if (readOnly) return h(InlineNotice, null, t('Read-only'))
  return h(ModelSettings, { key: binding.instanceId, instanceId: binding.instanceId, call, leaveRequest })
}

function ModelSettings({ instanceId, call, leaveRequest }) {
  const [view, setView] = useState(null)
  const [expanded, setExpanded] = useState(null)
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reload, setReload] = useState(0)
  const prefix = useId()
  const focusAfterMove = useRef(null)
  const command = useRef(null)

  useEffect(() => {
    let live = true
    setBusy('load')
    void call('auxiliary-models', { instanceId }).then(next => {
      if (!live) return
      const saved = Object.fromEntries(purposes.map(({ id }) => [id, draftOf(next.items.find(item => item.purpose === id))]))
      setView({ providers: next.providers ?? [], main: next.main ?? null, saved })
      setDraft(null); setError(''); setNotice('')
      command.current = null
    }).catch(() => { if (live) setError('load') })
      .finally(() => { if (live) setBusy('') })
    return () => { live = false }
  }, [instanceId, call, reload])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 2200)
    return () => clearTimeout(timer)
  }, [notice])

  useLayoutEffect(() => {
    focusAfterMove.current?.focus()
    focusAfterMove.current = null
  }, [expanded, reload])

  const active = draft ?? view?.saved[expanded]
  const dirty = Boolean(draft && !sameSettings(view.saved[expanded], draft))
  const conflict = error === 'CONFIG_REVISION_CONFLICT' || error === 'load'
  const update = values => {
    setDraft({ ...active, ...values })
    setNotice(''); setError('')
    command.current = null
  }
  const move = (id, trigger, toggle = false) => {
    if (busy) return
    const change = () => {
      const saved = view.saved[id]
      setExpanded(id)
      setDraft(toggle ? { ...saved, enabled: !saved.enabled } : null)
      setNotice(''); setError('')
      command.current = null
      focusAfterMove.current = trigger
    }
    if (!dirty) return change()
    leaveRequest?.current?.(change, trigger)
  }

  const run = async operation => {
    if (!active?.supported || busy || conflict) return false
    const problem = problemOf(active)
    if (problem) { setError(problem); return false }
    const save = operation === 'save'
    if (save ? !dirty : dirty || !active.enabled) return false
    setBusy(operation); setError(''); setNotice('')
    try {
      const payload = { instanceId, purpose: expanded, expectedRevision: active.revision }
      if (save) command.current ??= crypto.randomUUID()
      const value = save
        ? await call('auxiliary-model-save', { ...payload, commandId: command.current, enabled: active.enabled,
          source: active.source, scopes: active.scopes,
          ...(active.source === 'custom' ? { provider: active.provider, model: active.model } : {}) })
        : await call('auxiliary-model-check', payload)
      setView(current => ({ ...current, main: value.source === 'main' ? value : current.main,
        saved: { ...current.saved, [expanded]: draftOf(value) } }))
      command.current = null
      setDraft(null)
      setNotice(save ? 'Saved.' : 'Model responded.')
      return true
    } catch (failure) {
      if (!save) setView(current => ({ ...current, main: failure?.code === 'AUXILIARY_MAIN_MISSING' ? null : current.main,
        saved: { ...current.saved, [expanded]: { ...current.saved[expanded], checkedModel: '' } } }))
      setError(Object.hasOwn(errors, failure?.code) ? failure.code : 'The auxiliary model request failed.')
      return false
    } finally { setBusy('') }
  }
  useSettingsEdit({ dirty, saving: () => busy === 'save' || busy === 'check', save: () => run('save'), discard: () => setDraft(null) })

  const problem = error && h(InlineNotice, { tone: 'danger', action: conflict && h('button', { type: 'button', className: 'bt-soft',
    disabled: !!busy, onClick: () => {
      focusAfterMove.current = document.getElementById(`${prefix}-${expanded}`)
      setReload(current => current + 1)
    } }, t('Reload')) }, error === 'load' ? t('Could not load this setting.') : errors[error] ? hostText(errors[error]) : t(error))
  if (!view) return problem || h('p', { className: 'bt-set-hint', role: 'status' }, t('Loading settings…'))

  return h('div', { className: 'bt-ps-content bt-auxiliary-model-settings' }, purposes.map(purpose => {
    const { id, title } = purpose
    const open = expanded === id
    const item = open ? active : view.saved[id]
    const disabled = !!busy || !item.supported || open && conflict
    const [tone, status] = statusOf(item, view.main, open && dirty)
    const route = item.source === 'main' ? view.main : item
    const source = item.source === 'main' ? t('Follow Main') : t('Custom model')
    const heading = `${prefix}-${id}`
    const panel = `${heading}-panel`
    const close = () => move(null, document.getElementById(heading))
    const cost = t('The sample check and subsequent requests may incur charges. Check again after changing the model or endpoint.')
    return h('section', { key: id, className: 'bt-set-card', 'data-purpose': id, 'aria-labelledby': heading,
      onKeyDown: event => {
        if (!open || event.defaultPrevented || event.nativeEvent.isComposing || event.key !== 'Escape') return
        event.preventDefault(); event.stopPropagation()
        close()
      } },
    h('div', { className: 'bt-set-row', style: { padding: 0, paddingInlineEnd: 16 } },
      h('button', { type: 'button', id: heading, className: 'bt-set-row', 'aria-label': t(title), 'aria-expanded': open,
        'aria-describedby': `${heading}-state`, 'aria-controls': open ? panel : undefined,
        onClick: event => open ? close() : move(id, event.currentTarget) },
      h('span', { className: 'bt-set-copy bt-ps-label' }, t(title),
        item.supported && h('span', { className: 'bt-set-hint' }, [source, modelRef(route)].filter(Boolean).join(' · '))),
      h('span', { id: `${heading}-state` }, h(StatusChip, { tone }, t(status))), h(ChevronDownIcon, { className: 'bt-model-caret' })),
      h('span', { className: 'bt-ps-control' }, h('button', {
        type: 'button', role: 'switch', className: 'bt-switch', 'aria-checked': item.enabled,
        'aria-label': t(`Enable ${title}`), disabled,
        onClick: event => {
          if (!open) return move(id, event.currentTarget, true)
          const route = item.enabled && item.source === 'custom' && !modelRef(item) ? view.saved[id] : item
          update({ ...route, enabled: !item.enabled })
        },
      }, h('span', { className: 'bt-switch-knob', 'aria-hidden': true })))),
    open && h('div', { id: panel, role: 'region', 'aria-labelledby': heading },
      h(ModelFields, { purpose, draft: item, view, disabled, update }),
      problem,
      item.supported && (item.enabled || dirty || notice) && h('div', { className: 'bt-set-row bt-settings-save' },
        notice && h('span', { role: 'status' }, t(notice)),
        item.enabled && h('span', { id: heading + '-cost', className: 'bt-set-hint' }, cost),
        item.enabled && h('button', { type: 'button', className: 'bt-soft', 'aria-describedby': heading + '-cost',
          disabled: disabled || dirty || !!problemOf(item), 'aria-busy': busy === 'check',
          onClick: () => void run('check') }, t('Check with a safe sample')),
        h('button', { type: 'button', className: 'bt-send bt-soft', disabled: disabled || !dirty || !!problemOf(item),
          'aria-busy': busy === 'save', onClick: () => void run('save') }, t('Save settings')))))
  }))
}
