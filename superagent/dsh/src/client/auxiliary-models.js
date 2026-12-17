import { useSettingsEdit } from './settings-edits.js'
import { createElement as h, useContext, useEffect, useMemo, useState } from 'react'
import { InlineNotice, SectionCard, StatusChip, FieldRow } from './product-settings-components.js'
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
    status: item?.status ?? '',
    scopes: [...(item?.scopes ?? [])],
    availableScopes: item?.availableScopes ?? [],
    supported,
    checkedModel: supported && item?.checked === true ? modelRef(item) : '',
    dirty: false,
  }
}

function statusOf(draft, model) {
  if (!draft.supported) return ['neutral', 'Unavailable']
  if (draft.source === 'main' && (draft.status === 'missing-main' || draft.enabled && !model)) return ['warn', 'Main model missing']
  if (draft.source === 'custom' && !model) return ['warn', 'Select a model']
  if (draft.enabled && !draft.scopes.length) return ['warn', 'Choose allowed data']
  if (draft.dirty) return ['warn', 'Save changes']
  if (!draft.enabled) return ['neutral', 'Off']
  if (draft.checkedModel !== model) return ['warn', 'Check required before sending data']
  return ['success', 'Ready for authorized data']
}

export function AuxiliaryModelSettings({ binding, call, readOnly }) {
  if (readOnly) return h(InlineNotice, null, t('Read-only'))
  return h(ModelSettings, { key: binding.instanceId, instanceId: binding.instanceId, call })
}

function ModelSettings({ instanceId, call }) {
  const settings = useContext(SettingsSectionContext)
  const [view, setView] = useState(null)
  const [drafts, setDrafts] = useState({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [version, setVersion] = useState(0)

  useEffect(() => {
    let live = true
    setView(null); setError(''); setNotice('')
    void call('auxiliary-models', { instanceId }).then(next => {
      if (!live) return
      setDrafts(Object.fromEntries(purposes.map(purpose => [purpose.id,
        draftOf(next.items.find(item => item.purpose === purpose.id))])))
      setView({ providers: next.providers, main: next.main ?? null })
    }).catch(() => { if (live) setError(t('Could not load this setting.')) })
    return () => { live = false }
  }, [instanceId, call, version])

  const providers = view?.providers ?? []
  const providerNames = useMemo(() => new Map(providers.map(provider => [provider.id, provider.name ?? provider.id])), [providers])
  const update = (purpose, values) => {
    setNotice(''); setError('')
    setDrafts(current => ({ ...current, [purpose]: { ...current[purpose], ...values, status: '', checkedModel: '', dirty: true } }))
  }

  const run = async (purpose, operation) => {
    const draft = drafts[purpose]
    if (!draft || busy) return
    setBusy(purpose); setError(''); setNotice('')
    try {
      const payload = { instanceId, purpose, expectedRevision: draft.revision }
      const value = operation === 'save'
        ? await call('auxiliary-model-save', { ...payload, commandId: crypto.randomUUID(), enabled: draft.enabled,
          source: draft.source, scopes: draft.scopes,
          ...(draft.source === 'custom' ? { provider: draft.provider, model: draft.model } : {}) })
        : await call('auxiliary-model-check', payload)
      if (value.source === 'main') setView(current => ({ ...current, main: value.status === 'missing-main' ? null : value }))
      setDrafts(current => ({ ...current, [purpose]: draftOf(value) }))
      setNotice(operation === 'save' ? t('Saved.') : t('Model responded.'))
      return true
    } catch (failure) {
      if (failure?.code === 'AUXILIARY_MAIN_MISSING') setView(current => ({ ...current, main: null }))
      setDrafts(current => ({ ...current, [purpose]: { ...current[purpose], checkedModel: '' } }))
      setError(Object.hasOwn(errors, failure?.code) ? hostText(errors[failure.code]) : t('The auxiliary model request failed.'))
    }
    finally { setBusy('') }
  }

  const changed = purposes.filter(({ id }) => drafts[id]?.dirty)
  useSettingsEdit({ dirty: changed.length > 0, saving: () => Boolean(busy), save: async () => {
    for (const { id } of changed) {
      const draft = drafts[id]
      if (!draft.supported || draft.source === 'custom' && !modelRef(draft) || draft.enabled && !draft.scopes.length) return false
      if (!await run(id, 'save')) return false
    }
    return true
  } })
  const problem = error && h(InlineNotice, { tone: 'danger', action: h('button', { type: 'button', className: 'bt-soft',
    disabled: !!busy, onClick: () => setVersion(current => current + 1) }, t('Reload')) }, error)
  if (!view) return problem || h('p', { className: 'bt-set-hint', role: 'status' }, t('Loading settings…'))

  const needsMain = !modelRef(view.main) && Object.values(drafts).some(draft => draft.supported && draft.source === 'main')
  const nextPage = providers.some(provider => selectableModels(provider).length) ? 'roles' : 'providers'
  const destination = settings?.sections?.[nextPage]
  return h('div', { className: 'bt-ps-content bt-auxiliary-model-settings' },
    problem,
    notice ? h(InlineNotice, { tone: 'accent' }, notice) : null,
    h(InlineNotice, { tone: 'accent' },
      t('Both tasks are off by default. Choose which data each model can receive, then save and check it with a sample.')),
    needsMain && destination && !settings.readOnly && !destination.readOnly && h(InlineNotice, { tone: 'warn',
      action: h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: !!busy,
        onClick: () => settings.navigate(nextPage) }, t(nextPage === 'roles' ? 'Choose a model for Main' : 'Set up a model')) },
    t('Set a model for Main in Roles or choose a custom model.')),
    purposes.map(purpose => {
      const draft = drafts[purpose.id]
      const custom = draft.source === 'custom'
      const model = custom ? modelRef(draft) : modelRef(view.main)
      const [tone, status] = statusOf(draft, model)
      const models = providers.find(item => item.id === draft.provider)?.models ?? []
      const disabled = !!busy || !draft.supported
      const invalid = (custom && !model) || (draft.enabled && !draft.scopes.length)
      const saveDisabled = disabled || !draft.dirty || invalid
      const checkDisabled = disabled || draft.dirty || !draft.enabled || !draft.revision || invalid
      const label = name => `${t(purpose.title)} · ${t(name)}`
      return h(SectionCard, { key: purpose.id, title: t(purpose.title), description: t(purpose.detail) },
        h(FieldRow, { label: t('Status'), hint: `${t('Configuration version')} v${draft.revision}`, control: h(StatusChip, { tone }, t(status)) }),
        h(FieldRow, { label: t('Enabled'), hint: t('Off never borrows another provider.'), control: h('button', {
          type: 'button', role: 'switch', className: 'bt-switch', 'aria-checked': draft.enabled,
          'aria-label': t(`Enable ${purpose.title}`), disabled,
          onClick: () => update(purpose.id, { enabled: !draft.enabled }),
        }, h('span', { className: 'bt-switch-knob', 'aria-hidden': true })) }),
        h(FieldRow, { label: t('Model source'), control: h('select', { className: 'bt-select', value: draft.source,
          'aria-label': label('Model source'), disabled,
            onChange: event => update(purpose.id, { source: event.target.value }) },
          h('option', { value: 'main' }, t('Follow Main')),
          h('option', { value: 'custom' }, t('Custom model'))) }),
        !custom && h(FieldRow, { label: t('Main model'), control: h('span', { className: 'bt-set-hint' },
          model || t('Main model is not configured.')) }),
        custom && h(FieldRow, { label: t('Provider'), control: h('select', { className: 'bt-select', value: draft.provider,
          'aria-label': label('Provider'), disabled,
          onChange: event => update(purpose.id, { provider: event.target.value, model: '' }) },
        h('option', { value: '' }, t('Select a provider')),
        draft.provider && !providerNames.has(draft.provider) && h('option', { value: draft.provider, disabled: true }, `${draft.provider} · ${t('Unavailable')}`),
        providers.map(provider => h('option', { key: provider.id, value: provider.id }, providerNames.get(provider.id)))) }),
        custom && h(FieldRow, { label: t('Model'), control: h('select', { className: 'bt-select', value: draft.model,
          'aria-label': label('Model'), disabled: disabled || !draft.provider,
          onChange: event => update(purpose.id, { model: event.target.value }) },
        h('option', { value: '' }, t('Select a model')),
        draft.model && !models.some(item => item.id === draft.model) && h('option', { value: draft.model, disabled: true }, `${draft.model} · ${t('Unavailable')}`),
        models.map(model => h('option', { key: model.id, value: model.id }, model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id))) }),
        h(FieldRow, { label: t('Allowed data'), layout: 'stack', control: h('div', { className: 'bt-ps-actions', role: 'group', 'aria-label': label('Allowed data') },
          draft.availableScopes.map(scope => h('label', { key: scope, className: 'bt-check' },
            h('input', { type: 'checkbox', checked: draft.scopes.includes(scope), disabled,
              onChange: event => update(purpose.id, { scopes: event.target.checked ? [...draft.scopes, scope] : draft.scopes.filter(value => value !== scope) }) }),
            h('span', null, purpose.id === 'summary' ? roleName(scope) : t(scopeLabels[scope]))))) }),
        draft.supported && h('p', { className: 'bt-set-hint' }, t('The sample check and subsequent requests may incur charges. Check again after changing the model or endpoint.')),
        h('div', { className: 'bt-ps-actions', role: 'group', 'aria-label': t(purpose.title) },
          h('button', { type: 'button', className: 'bt-soft', disabled: saveDisabled,
            onClick: () => void run(purpose.id, 'save') }, t('Save settings')),
          h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: checkDisabled,
            onClick: () => void run(purpose.id, 'check') }, t('Check with a safe sample'))))
    }),
  )
}
