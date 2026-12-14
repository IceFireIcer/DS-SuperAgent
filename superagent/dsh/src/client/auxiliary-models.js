import { createElement as h, useEffect, useMemo, useState } from 'react'
import { InlineNotice, SectionCard, StatusChip, FieldRow } from './product-settings-components.js'
import { hostText, t } from './i18n.js'

const purposes = [
  { id: 'classification', title: 'Event classification', detail: 'Use this model only for selected source events.' },
  { id: 'summary', title: 'Summary and compression', detail: 'Use this model only for selected conversation roles.' },
  { id: 'embedding', title: 'Embedding', detail: 'Embedding is saved separately for a future DSH capability.' },
]

const scopeLabels = {
  desktop: 'Desktop', feishu: 'Feishu', github: 'GitHub', schedule: 'Schedule', im: 'Paired IM',
  main: 'Main', router: 'Router', worker: 'Worker', memory: 'Memory', project: 'Project',
}

const purposeById = new Map(purposes.map(purpose => [purpose.id, purpose]))

function modelOptions(providers, provider) {
  return providers.find(item => item.id === provider)?.models ?? []
}

const errors = {
  AUXILIARY_INCOMPATIBLE: 'This model could not complete the selected task. Choose a compatible model.',
  AUXILIARY_UNSUPPORTED: 'This setting is unavailable here.',
  CONFIG_REVISION_CONFLICT: 'Auxiliary model settings changed. Reload before trying again.',
  MODEL_NOT_FOUND: 'The provider could not find this model. Check the model ID or refresh the model list.',
  PROVIDER_AUTH_FAILED: 'Check the provider API key and model access.',
  PROVIDER_PROTOCOL_MISMATCH: 'The endpoint did not accept this protocol. Check the base URL and protocol.',
  PROVIDER_UNAVAILABLE: 'The model service is unavailable. Check the endpoint or try again later.',
}

function draftOf(item, purpose) {
  const supported = purpose.id !== 'embedding' && item?.supported === true && item.status !== 'unavailable'
  return {
    purpose: purpose.id,
    revision: item?.revision ?? 0,
    enabled: supported && item.enabled === true,
    provider: item?.provider ?? '',
    model: item?.model ?? '',
    scopes: [...(item?.scopes ?? [])],
    availableScopes: item?.availableScopes ?? [],
    supported,
    checked: supported && item.checked === true,
    dirty: false,
  }
}

function statusOf(draft) {
  if (draft.purpose === 'embedding') return ['neutral', 'Embedding unavailable in this DSH']
  if (!draft.supported) return ['neutral', 'Unavailable']
  if (draft.dirty) return ['warn', 'Save changes']
  if (!draft.enabled) return ['neutral', 'Off']
  if (!draft.provider || !draft.model || !draft.scopes.length) return ['warn', 'Choose a model and data scope']
  if (!draft.checked) return ['warn', 'Check required before sending data']
  return ['success', 'Ready for authorized data']
}

export function AuxiliaryModelSettings({ binding, call }) {
  return h(ModelSettings, { key: binding.instanceId, instanceId: binding.instanceId, call })
}

function ModelSettings({ instanceId, call }) {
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
        draftOf(next.items.find(item => item.purpose === purpose.id), purpose)])))
      setView(next)
    }).catch(() => { if (live) setError(t('Could not load this setting.')) })
    return () => { live = false }
  }, [instanceId, call, version])

  const providers = view?.providers ?? []
  const providerNames = useMemo(() => new Map(providers.map(provider => [provider.id, provider.name ?? provider.id])), [providers])
  const update = (purpose, values) => {
    setNotice('')
    setDrafts(current => ({ ...current, [purpose]: { ...current[purpose], ...values, checked: false, dirty: true } }))
  }

  const run = async (purpose, operation) => {
    const draft = drafts[purpose]
    if (!draft || busy) return
    setBusy(purpose); setError(''); setNotice('')
    try {
      const payload = { instanceId, purpose, expectedRevision: draft.revision }
      const value = operation === 'save'
        ? await call('auxiliary-model-save', { ...payload, commandId: crypto.randomUUID(), enabled: draft.enabled,
          provider: draft.provider, model: draft.model, scopes: draft.scopes })
        : await call('auxiliary-model-check', payload)
      setDrafts(current => ({ ...current, [purpose]: draftOf(value, purposeById.get(purpose)) }))
      setNotice(operation === 'save' ? t('Saved.') : t('Model responded.'))
    } catch (failure) {
      setDrafts(current => ({ ...current, [purpose]: { ...current[purpose], checked: false } }))
      setError(Object.hasOwn(errors, failure?.code) ? hostText(errors[failure.code]) : t('The auxiliary model request failed.'))
    }
    finally { setBusy('') }
  }

  const problem = error && h(InlineNotice, { tone: 'danger', action: h('button', { type: 'button', className: 'bt-soft',
    disabled: !!busy, onClick: () => setVersion(current => current + 1) }, t('Reload')) }, error)
  if (!view) return problem || h('p', { className: 'bt-set-hint', role: 'status' }, t('Loading settings…'))

  return h('div', { className: 'bt-ps-content bt-auxiliary-model-settings' },
    problem,
    notice ? h(InlineNotice, { tone: 'accent' }, notice) : null,
    h(InlineNotice, { tone: 'accent', title: t('Authorized auxiliary models') },
      t('Each purpose has its own model and data scope. A request is checked again before it leaves this product.')),
    purposes.map(purpose => {
      const draft = drafts[purpose.id]
      if (!draft) return null
      const [tone, status] = statusOf(draft)
      const models = modelOptions(providers, draft.provider)
      const invalid = !draft.provider || !draft.model || draft.enabled && !draft.scopes.length
      const saveDisabled = !!busy || !draft.dirty || invalid
      const checkDisabled = !!busy || draft.dirty || !draft.enabled || !draft.revision || invalid
      return h(SectionCard, { key: purpose.id, title: t(purpose.title), description: t(purpose.detail) },
        h(FieldRow, { label: t('Status'), hint: `${t('Configuration version')} v${draft.revision}`, control: h(StatusChip, { tone }, t(status)) }),
        h(FieldRow, { label: t('Enabled'), hint: t('Off never borrows another provider.'), control: h('button', {
          type: 'button', role: 'switch', className: 'bt-switch', 'aria-checked': draft.enabled,
          'aria-label': t(`Enable ${purpose.title}`), disabled: busy !== '' || purpose.id === 'embedding' || !draft.supported,
          onClick: () => update(purpose.id, { enabled: !draft.enabled }),
        }, h('span', { className: 'bt-switch-knob', 'aria-hidden': true })) }),
        h(FieldRow, { label: t('Provider'), control: h('select', { className: 'bt-select', value: draft.provider,
          'aria-label': `${t(purpose.title)} · ${t('Provider')}`, disabled: busy !== '',
          onChange: event => update(purpose.id, { provider: event.target.value, model: '' }) },
        h('option', { value: '' }, t('Select a provider')),
        draft.provider && !providerNames.has(draft.provider) && h('option', { value: draft.provider, disabled: true }, `${draft.provider} · ${t('Unavailable')}`),
        providers.map(provider => h('option', { key: provider.id, value: provider.id }, providerNames.get(provider.id)))) }),
        h(FieldRow, { label: t('Model'), control: h('select', { className: 'bt-select', value: draft.model,
          'aria-label': `${t(purpose.title)} · ${t('Model')}`, disabled: busy !== '' || !draft.provider,
          onChange: event => update(purpose.id, { model: event.target.value }) },
        h('option', { value: '' }, t('Select a model')),
        draft.model && !models.some(item => item.id === draft.model) && h('option', { value: draft.model, disabled: true }, `${draft.model} · ${t('Unavailable')}`),
        models.map(model => h('option', { key: model.id, value: model.id }, model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id))) }),
        h(FieldRow, { label: t('Allowed data'), layout: 'stack', control: h('div', { className: 'bt-ps-actions', role: 'group', 'aria-label': `${t(purpose.title)} · ${t('Allowed data')}` },
          draft.availableScopes.map(scope => h('label', { key: scope, className: 'bt-check' },
            h('input', { type: 'checkbox', checked: draft.scopes.includes(scope), disabled: busy !== '',
              onChange: event => update(purpose.id, { scopes: event.target.checked ? [...draft.scopes, scope] : draft.scopes.filter(value => value !== scope) }) }),
            h('span', null, t(scopeLabels[scope]))))) }),
        draft.supported && h('p', { className: 'bt-set-hint' }, t('The check sends a short sample to this model and may incur a charge.')),
        h('div', { className: 'bt-ps-actions' },
          h('button', { type: 'button', className: 'bt-soft', disabled: saveDisabled,
            onClick: () => void run(purpose.id, 'save') }, t('Save settings')),
          h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: checkDisabled,
            onClick: () => void run(purpose.id, 'check') }, t('Check with a safe sample'))))
    }),
  )
}
