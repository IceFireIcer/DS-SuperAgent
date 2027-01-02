// Ported from DS Bot v0.3.10's provider settings and adapted to SuperAgent's
// Main/Router/Worker roles and product Host protocol.
import { createElement as h, Fragment, useEffect, useId, useRef, useState } from 'react'
import { KeyIcon, MaskedInput } from './chat-secrets.js'
import { ProviderPage, PROVIDERS_CSS, ReferenceList, SponsoredTag } from './providers-page.js'
import { PlanSettings, PLAN_SETTINGS_CSS } from './provider-plans.js'
import { CheckIcon, ChevronDownIcon, PlusIcon, TrashIcon } from './icons.js'
import { hostText, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { selectableModels } from './model-readiness.js'
import { Segmented, SPRING_SHAPE } from './motion.js'
import { InlineNotice } from './product-settings-components.js'
import { roleName } from './roles.js'
import { useSettingsEdit } from './settings-edits.js'

const PROTOCOL_NAMES = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Google Gemini',
}
const ENDPOINT_HINTS = {
  'anthropic-messages': 'https://gateway.example',
  'google-generative-ai': 'https://generativelanguage.googleapis.com/v1beta',
}
const SHOWN_MODELS = 8
const ACCOUNT = 'deepseek-account'
const PROVIDER_ERRORS = {
  PROVIDER_PROTOCOL_MISMATCH: 'The endpoint did not accept this protocol. Check the base URL and protocol.',
  MODEL_NOT_FOUND: 'The provider could not find this model. Check the model ID or refresh the model list.',
  PROVIDER_UNAVAILABLE: 'The model service is unavailable. Check the endpoint or try again later.',
  PROVIDER_AUTH_FAILED: 'Check the provider API key and model access.',
  PROVIDER_REQUEST_FAILED: 'The model request failed. Check the provider settings.',
}

function providerMessage(error, fallback) {
  if (Object.hasOwn(PROVIDER_ERRORS, error?.code)) return hostText(PROVIDER_ERRORS[error.code])
  return hostText(fallback ?? error?.message ?? String(error))
}

function ProviderSection({ title, action, children }) {
  return h('section', { className: 'bt-set-section bt-ps-section bt-provider-section' },
    h('div', { className: 'bt-provider-section-head' },
      h('h3', null, title),
      action),
    h('div', { className: 'bt-set-card bt-ps-card' }, children))
}

const translated = promise => Promise.resolve(promise).catch(failure => {
  throw new Error(providerMessage(failure))
})

export function draftFrom(provider, discovered) {
  const existing = Array.isArray(provider.declaredModels) && provider.declaredModels.length > 0
    ? provider.declaredModels
    : (provider.models ?? [])
  const byId = new Map(existing.filter(model => typeof model?.id === 'string' && model.id !== '').map(model => [model.id, model]))
  const seen = new Set()
  const rows = []
  for (const model of Array.isArray(discovered) ? discovered : []) {
    const id = typeof model?.id === 'string' ? model.id.trim() : ''
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    rows.push({ id, model, existing: byId.has(id), returned: true, selected: true })
  }
  for (const model of existing) {
    if (typeof model?.id !== 'string' || model.id === '' || seen.has(model.id)) continue
    seen.add(model.id)
    rows.push({ id: model.id, model, existing: true, returned: false, selected: true })
  }
  return { rows }
}

export function draftSummary(draft) {
  const selected = draft.rows.filter(row => row.selected)
  return {
    selected,
    added: selected.filter(row => !row.existing).length,
    removed: draft.rows.filter(row => row.existing && !row.selected).length,
  }
}

const roleRef = role => role?.model ? `${role.model.provider}/${role.model.model}` : ''
const modelLabel = model => model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id
const rolesUsing = (provider, roles) => roles.filter(role => role?.model?.provider === provider.id)
const affectedRoles = (provider, draft, roles) => {
  const removed = new Set(draft.rows.filter(row => row.existing && !row.selected).map(row => `${provider.id}/${row.id}`))
  return roles.filter(role => removed.has(roleRef(role)))
}

function keyState(key) {
  if (!key || key.optional) return null
  if (!key.configured) return ['unset', t('Not configured')]
  return key.writable ? ['set', t('Key set')] : ['outside', t('Key set outside this product')]
}

const roleNames = roles => roles.map(role => roleName(role.id)).join(' · ')

function UsedBy({ roles }) {
  if (roles.length === 0) return null
  return h('span', { className: 'bt-provider-role' }, roles.map(role =>
    h('span', { key: role.id, title: roleRef(role) }, roleName(role.id), ' · ', role.model.model)))
}

export function ProviderSettingsPage(props) {
  return h(ProviderEditor, { ...props, key: props.instanceId })
}

function ProviderEditor({ instanceId, call, roles = [], roleRevision, onChanged, initialProvider, onChooseMain, mainRef,
  catalogGeneration, signIn, readOnly, leaveRequest }) {
  const [view, setView] = useState(null)
  const [open, setOpen] = useState(initialProvider ?? null)
  const [adding, setAdding] = useState(false)
  const [route, setRoute] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [savedPendingRead, setSavedPendingRead] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const [revoked, setRevoked] = useState(false)
  const list = useRef(null)
  const returnToList = useRef(false)
  useEffect(() => {
    if (!route && !adding && !busy && returnToList.current) {
      const target = list.current?.querySelector('.bt-provider-summary[aria-expanded=true]') ?? list.current?.querySelector('.bt-provider-section-head .bt-with-icon')
      target?.focus()
      returnToList.current = false
    }
  }, [route, adding, busy])
  const active = useRef(true)
  const writing = useRef(false)
  const refreshAfterWrite = useRef(false)
  const readSequence = useRef(0)
  const request = async (endpoint, body = {}) => {
    const sequence = readSequence.current
    try { return await call(endpoint, { instanceId, ...body }) }
    catch (failure) {
      if (endpoint === 'providers' && sequence !== readSequence.current) throw failure
      if (['CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED', 'CLIENT_REVOKED'].includes(failure?.code)) {
        active.current = false
        setRevoked(true)
      }
      throw failure
    }
  }
  const actions = {
    providers: () => request('providers'),
    recover: token => request('provider-recover', { token }),
    providerModels: body => request('provider-models', body),
    checkProviderModel: body => request('provider-check', body),
    addProvider: async body => {
      try { return await request('provider-add', body) }
      catch (failure) {
        throw new Error(providerMessage(failure, 'The provider could not be added. Check its settings and try again.'))
      }
    },
    saveProviderModels: body => request('provider-models-save', body),
    removeProvider: (provider, options) => request('provider-remove', { provider, ...options }),
    setProviderKey: async (provider, value) => {
      const current = view.providers.find(item => item.id === provider)
      const version = view.editor ? { revision: view.revision, impact: current?.impact } : {}
      const result = await request('provider-key', { provider, value, ...version })
      if (result?.configured !== (value !== null) || result.provider && result.provider !== provider) {
        throw new Error('The provider key could not be changed.')
      }
      return result
    },
  }
  const read = async (afterSave, next, refreshSettings = false) => {
    const sequence = ++readSequence.current
    const current = () => active.current && sequence === readSequence.current
    try {
      const latest = next ?? await actions.providers()
      if (!current()) return
      if (!Array.isArray(latest?.providers) || typeof latest.available !== 'boolean') throw new Error()
      setView(latest)
      if ((afterSave || refreshSettings) && await onChanged?.() === false) throw new Error()
      if (!current()) return
      setReadFailed(false)
      setSavedPendingRead(false)
    } catch {
      if (!current()) return
      if (afterSave) setSavedPendingRead(true)
      else setReadFailed(true)
    } finally {
      if (current()) setBusy(false)
    }
  }
  const reload = (refreshSettings = false) => {
    if (!active.current) return
    if (writing.current) {
      readSequence.current++
      refreshAfterWrite.current = true
      return
    }
    setBusy(true)
    setError('')
    return read(savedPendingRead, null, refreshSettings)
  }
  const apply = async (write, keyChange = false) => {
    if (writing.current || busy || readFailed || savedPendingRead || !active.current) return false
    writing.current = true
    let saved = false
    setBusy(true)
    setError('')
    try {
      const next = await write()
      if (!active.current) return false
      saved = true
      if (next?.saved && next.refreshRequired) setSavedPendingRead(true)
      else {
        const refresh = keyChange || view?.recovery || refreshAfterWrite.current
        refreshAfterWrite.current = false
        await read(true, refresh ? null : next)
      }
      return true
    } catch (failure) {
      setError(keyChange ? 'The provider key could not be changed.' : providerMessage(failure))
      return false
    } finally {
      writing.current = false
      if (active.current && refreshAfterWrite.current) {
        refreshAfterWrite.current = false
        void read(saved)
      } else setBusy(false)
    }
  }
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useEffect(() => { void reload() }, [catalogGeneration])
  useEffect(() => {
    if (initialProvider) setOpen(initialProvider)
    else if (view?.recovery?.token) setOpen(view.recovery.provider)
  }, [initialProvider, view?.recovery?.token])
  if (revoked) return h(InlineNotice, { tone: 'danger' }, t('This setting is unavailable here.'))
  const retry = h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: () => reload(true) }, t('Retry'))
  const readError = readFailed && h(InlineNotice, { tone: 'danger', action: retry }, t('Could not load this setting.'))
  if (view === null) return readError || h('p', { className: 'bt-set-hint', role: 'status' }, t('Loading settings…'))
  if (readOnly) return h('div', { className: 'bt-ps-content bt-provider-settings' }, readError,
    h(InlineNotice, null, t('Read-only')),
    h(ProviderSection, { title: t('Model providers · {count}', { count: view.providers.length }) },
      view.providers.length ? view.providers.map(provider => h('div', { key: provider.id, className: 'bt-set-row' },
        h('strong', null, provider.name), provider.sponsored ? h(SponsoredTag) : null,
        h('span', { className: 'bt-set-hint' }, providerHint(provider, provider.errorCode))))
        : h('p', { className: 'bt-ps-empty' }, t('No providers yet'))))
  if (route && view.editor && !savedPendingRead && !readFailed) {
    const change = async (endpoint, body) => {
      let result
      const success = await apply(async () => { result = await request(endpoint, body); return result })
      if (!success) throw new Error(t('Could not save this setting.'))
      return result
    }
    const pageActions = {
      providers: () => Promise.resolve(view),
      providerDetail: (provider, options) => request('provider-detail', { provider, ...options }),
      providerModels: actions.providerModels,
      testProvider: body => translated(request('provider-probe', body)),
      cancelProbe: probeId => request('provider-cancel', { probeId }),
      openSettings: (_page, target, selected) => { setError(''); setRoute(target ?? null); if (selected) setOpen(selected) },
      addProvider: ({ config = {}, ...body }) => {
        const { displayName, ...fields } = config
        return change('provider-add', { ...body, ...fields, ...(displayName ? { name: displayName } : {}) })
      },
      saveProvider: async ({ patch, ...body }) => {
        const { displayName, ...fields } = patch
        await change('provider-update', { ...body, ...fields, ...(displayName !== undefined ? { name: displayName } : {}) })
        return request('provider-detail', { provider: body.provider })
      },
      removeProvider: (provider, options) => change('provider-remove', { provider, ...options }),
    }
    return h('div', { className: 'bt-ps-content bt-provider-settings' },
      h('div', { className: 'bt-ps-actions' }, h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
        onClick: event => {
          const back = () => { returnToList.current = true; setRoute(null); setError('') }
          if (leaveRequest?.current) leaveRequest.current(back, event.currentTarget)
          else back()
        } }, t('Back to providers'))),
      error ? h(InlineNotice, { tone: 'danger' }, t(error)) : null,
      h('fieldset', { className: 'bt-provider-controls', disabled: busy, 'aria-busy': busy }, h(ProviderPage, { route, actions: pageActions })))
  }
  const account = view.providers.find(item => item.id === ACCOUNT)
  const providers = view.providers.filter(item => ![ACCOUNT, 'openai-chatgpt', 'xai-plan'].includes(item.id))
  if (account && !readFailed) providers.unshift(account)
  const login = signIn && !readFailed && !account?.signedIn && h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
    onClick: signIn }, t('Sign in to DeepSeek'))
  const addBtn = adding ? null : h('button', { type: 'button', className: 'bt-soft bt-soft-sm bt-with-icon',
    onClick: () => { setOpen(null); if (view.editor) setRoute('add'); else setAdding(true); setError('') } }, h(PlusIcon), t('Add a provider'))
  return h('div', { ref: list, className: 'bt-ps-content bt-provider-settings' },
    readError,
    error ? h(InlineNotice, { tone: 'danger' }, t(error)) : null,
    view.recovery?.reason && h(InlineNotice, { tone: 'danger', action: retry }, hostText(view.recovery.reason)),
    view.recovery?.restored && h(InlineNotice, null, t('Gateway restored. Restart the app to enable the official API. Recheck any affected auxiliary models.')),
    savedPendingRead && h(InlineNotice, { tone: 'warn', action: retry }, t('Saved. Refresh to see the latest values.')),
    view.available === false
      ? h(InlineNotice, { tone: 'warn' }, t('This DSH cannot set up model providers.'))
      : h('fieldset', { className: 'bt-provider-controls', disabled: busy || readFailed || savedPendingRead, 'aria-busy': busy },
        h(ProviderSection, { title: t('Model providers · {count}', { count: providers.length }),
          action: h('div', { className: 'bt-ps-actions' }, login, addBtn) },
          providers.length
            ? providers.map(provider => h(ProviderRow, { key: provider.id, provider, actions, roles, roleRevision, apply, revision: view.revision,
              mainRef, onChooseMain, refreshCatalog: () => reload(true),
              onEdit: provider.editable ? () => setRoute('provider:' + provider.id) : undefined,
              onEnable: enabled => apply(() => request('provider-update', { provider: provider.id, revision: view.revision, impact: provider.impact, enabled })),
              recovery: view.recovery?.provider === provider.id && view.recovery.token ? view.recovery : null,
              open: open === provider.id, onToggle: () => {
                if (provider.id !== ACCOUNT) setAdding(false)
                setError('')
                setOpen(open === provider.id ? null : provider.id)
              } }))
            : h('p', { className: 'bt-ps-empty' }, t('No providers yet')),
          adding ? h(AddProvider, { key: 'add', view, apply, actions, onDone: provider => {
            returnToList.current = true
            setAdding(false)
            if (provider) setOpen(provider)
          } }) : null),
        view.editor ? h(PlanSettings, { providers: view.providers, instanceId, call, onChanged: () => reload(true), mainRef, onChooseMain, readOnly }) : null))
}

function ModelCheck({ provider, revision, actions, users }) {
  const models = provider.checkableModels ?? provider.models
  const [model, setModel] = useState(() => {
    const saved = users.find(role => models.some(candidate => candidate.id === role.model.model))
    return saved?.model.model ?? models[0].id
  })
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState(null)
  const check = async () => {
    setChecking(true)
    setResult(null)
    try {
      await actions.checkProviderModel({ provider: provider.id, model, revision })
      setResult({ ok: true })
    } catch (error) {
      setResult({ ok: false, message: providerMessage(error) })
    } finally { setChecking(false) }
  }
  return h('div', { className: 'bt-secret-edit-block' },
    h('div', { className: 'bt-provider-check' },
      h(MenuSelect, { label: t('Model ID'), value: model, disabled: checking,
        options: models.map(option => ({ value: option.id, label: modelLabel(option) })),
        onChange: next => { setModel(next); setResult(null) } }),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: checking, 'aria-busy': checking,
        onClick: check }, checking ? t('Checking…') : t('Check connection'))),
    h('div', { className: 'bt-set-hint' }, t('The check sends a short sample to this model and may incur a charge.')),
    result ? h('div', { className: 'bt-set-hint', 'data-error': result.ok ? undefined : '', role: result.ok ? 'status' : 'alert' },
      result.ok ? t('Model responded.') : result.message) : null)
}

function AccountModels({ provider, mainRef, onChooseMain, refreshCatalog }) {
  const models = selectableModels(provider)
  return h('div', { className: 'bt-secret-edit-block', role: 'group', 'aria-label': t('Choose a model for Main') },
    h('div', { className: 'bt-provider-models-head' },
      models.length > 0 && h('span', { className: 'bt-secret-edit-label' }, t('Choose a model for Main')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: refreshCatalog }, t('Refresh models'))),
    h('div', { className: 'bt-provider-models' }, models.map(model => {
      const ref = provider.id + '/' + model.id
      const chosen = ref === mainRef
      return h('button', { key: ref, type: 'button', className: 'bt-provider-model-choice',
        title: modelLabel(model), 'aria-pressed': chosen, disabled: !onChooseMain, onClick: () => onChooseMain(ref) },
      model.name || model.id, chosen && h(CheckIcon))
    })))
}

const protocolName = api => PROTOCOL_NAMES[api] ?? api ?? t('Provider default')

function ProviderDetails({ provider, users, roleRevision }) {
  return h('div', { className: 'bt-set-effective' },
    h('details', null, h('summary', null, t('Details')),
      h('div', { className: 'bt-provider-route' },
        h('div', null, t('Provider ID'), ' · ', h('code', null, provider.id)),
        provider.id !== ACCOUNT && h('div', null, t('Protocol'), ' · ', protocolName(provider.api)),
        provider.id !== ACCOUNT && h('div', null, t('Endpoint'), ' · ', provider.endpoint ?? t('Provider default')),
        users.map(role => h('div', { key: role.id }, roleName(role.id), ' · ', h('code', null, roleRef(role)),
          role.model.effort ? ` · ${role.model.effort}` : null)),
        users.length > 0 && roleRevision !== undefined && h('div', { className: 'bt-set-hint' }, t('Configuration'), ' v', roleRevision))))
}

function ProviderRow(props) {
  const { provider, roles, roleRevision, open, onToggle, mainRef, onChooseMain, refreshCatalog } = props
  const account = provider.id === ACCOUNT
  const users = rolesUsing(provider, roles)
  const state = keyState(provider.key)
  const needsOfficialKey = provider.id === 'deepseek-official' && provider.key?.configured === false
    && provider.errorCode === 'PROVIDER_AUTH_FAILED' && (!provider.error || provider.error === PROVIDER_ERRORS.PROVIDER_AUTH_FAILED)
  const problem = !needsOfficialKey && (provider.error || provider.errorCode)
  return h('div', { className: 'bt-provider', 'data-open': open ? '' : undefined },
    h('button', { type: 'button', className: 'bt-set-row bt-provider-summary', 'aria-expanded': open, onClick: onToggle },
      h('span', { className: 'bt-set-copy' },
        h('span', { className: 'bt-provider-title' }, provider.name || (account ? 'DeepSeek Account' : provider.id),
          provider.sponsored ? h(SponsoredTag) : null),
        h('span', { className: 'bt-set-hint', 'data-error': problem ? '' : undefined }, providerHint(provider, problem))),
      h('span', { className: 'bt-set-control' }, h(UsedBy, { roles: users }),
        state ? h('span', { className: 'bt-provider-state', 'data-state': state[0] }, state[1]) : null,
        h(ChevronDownIcon, { className: 'bt-provider-chevron' }))),
    open && h('div', { className: 'bt-provider-edit' },
      account ? h(AccountModels, { provider, mainRef, onChooseMain, refreshCatalog })
        : h(ConnectionEditor, { ...props, key: JSON.stringify([provider.api, provider.endpoint]), users }),
      h(ProviderDetails, { provider, users, roleRevision })))
}

function ConnectionEditor({ provider, actions, roles, users, apply, revision, recovery, onEdit, onEnable, mainRef, onChooseMain }) {
  const [removal, setRemoval] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [draft, setDraft] = useState(null)
  const [confirmAffected, setConfirmAffected] = useState(false)
  const key = provider.key
  const shown = provider.models.slice(0, SHOWN_MODELS)
  const canRefresh = !onEdit && provider.refreshable === true
  const refresh = () => {
    if (!canRefresh || refreshing) return
    setRefreshing(true)
    setRefreshError('')
    setDraft(null)
    void translated((async () => {
      const freshView = await actions.providers()
      const fresh = freshView.providers.find(entry => entry.id === provider.id)
      if (!fresh) throw new Error('The provider is no longer available.')
      const list = await actions.providerModels({ provider: provider.id })
      setDraft({ ...draftFrom(fresh, list), revision: freshView.revision, provider: fresh })
    })()).catch(failure => setRefreshError(failure?.message ?? String(failure))).finally(() => setRefreshing(false))
  }
  const toggle = id => {
    setConfirmAffected(false)
    setDraft(current => current && ({
      ...current,
      rows: current.rows.map(row => row.id === id ? { ...row, selected: !row.selected } : row),
    }))
  }
  const save = () => {
    if (draft === null) return
    const { selected } = draftSummary(draft)
    if (selected.length === 0) return
    const affected = affectedRoles(provider, draft, roles)
    if (affected.length > 0 && !confirmAffected) {
      setConfirmAffected(true)
      return
    }
    const models = selected.map(row => row.returned ? row.model : { id: row.id })
    void apply(() => actions.saveProviderModels({ provider: provider.id, models, revision: draft.revision ?? revision })).then(ok => {
      if (!ok) return
      setDraft(null)
      setConfirmAffected(false)
    })
  }
  const modelsBlock = (provider.models.length > 0 || canRefresh)
    ? h('div', { className: 'bt-secret-edit-block' },
      h('div', { className: 'bt-provider-models-head' },
        h('span', { className: 'bt-secret-edit-label' }, t('Models')),
        canRefresh ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: refreshing,
          'aria-busy': refreshing || undefined, onClick: refresh }, refreshing ? t('Refreshing…') : t('Refresh models')) : null),
      draft !== null
        ? h(ModelDraft, { provider, draft, roles, onToggle: toggle, onSave: save,
          onCancel: () => { setDraft(null); setConfirmAffected(false) }, confirmAffected })
        : [
          provider.models.length > 0
            ? h('div', { key: 'models', className: 'bt-provider-models' },
              shown.map(model => h('span', { key: model.ref, className: 'bt-tag', title: model.ref }, modelLabel(model))),
              provider.models.length > shown.length ? h('span', { className: 'bt-set-hint' }, t('and {count} more', { count: provider.models.length - shown.length })) : null)
            : h('div', { key: 'models', className: 'bt-set-hint' }, t('No models')),
          refreshError ? h('div', { key: 'error', className: 'bt-set-hint', 'data-error': '', role: 'alert' }, refreshError) : null,
        ])
    : null
  const choices = selectableModels(provider)
  return h(Fragment, null,
    onEdit && h('div', { className: 'bt-provider-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: onEdit }, t('Edit provider'))),
    provider.enabled !== undefined && h('div', { className: 'bt-provider-actions' },
      removal === 'enabled' ? h(Fragment, null,
        h(ReferenceList, { references: provider.references }),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setRemoval(null) }, t('Cancel')),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => void onEnable(!provider.enabled).then(ok => { if (ok) setRemoval(null) }) }, t('Confirm')))
        : h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setRemoval('enabled') }, provider.enabled ? t('Disable provider') : t('Enable provider'))),
    onChooseMain && choices.length > 0 && h('div', { className: 'bt-provider-models' },
      h('span', { className: 'bt-secret-edit-label' }, t('Choose a model for Main')),
      choices.map(model => {
        const ref = provider.id + '/' + model.id
        return h('button', { key: ref, type: 'button', className: 'bt-provider-model-choice',
          title: modelLabel(model), 'aria-pressed': mainRef === ref, onClick: () => onChooseMain(ref) }, model.name || model.id)
      })),
    recovery && h('div', { className: 'bt-secret-edit-block', role: 'status' },
      h('strong', null, t('Restore previous gateway')),
      recovery.affected.map(item => h('div', { key: item.name },
        item.name === 'classification' ? t('Event classification') : item.name === 'summary' ? t('Summary and compression') : roleName(item.name),
        ' · ', h('code', null, item.model))),
      h('div', { className: 'bt-set-hint' }, key?.configured
        ? t('Send a short sample to each affected model. Restore bindings only after all checks pass. Charges may apply.')
        : t('Enter a separate API key for this gateway before restoring the previous bindings.')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: !key?.configured,
        onClick: () => void apply(() => actions.recover(recovery.token)) }, t('Verify and restore'))),
    key?.writable ? h(KeyEditor, { provider, users, apply, actions, removal, setRemoval }) : null,
    key && !key.writable ? h('div', { className: 'bt-set-hint' },
      t('This key comes from outside this product, such as an environment variable, and cannot be changed here.')) : null,
    modelsBlock,
    !recovery && provider.checkable && selectableModels(provider).length > 0 && !draft && (key?.optional || key?.configured !== false)
      ? h(ModelCheck, { key: revision, provider, revision, actions, users }) : null,
    provider.removable ? h('div', { className: 'bt-provider-actions' },
      removal === 'provider'
        ? [
          h('span', { key: 'q', className: 'bt-set-hint' }, t('Remove {name}? Roles using its models need another model.', { name: provider.name })),
          h(RoleImpact, { key: 'impact', users }),
          h(ReferenceList, { key: 'references', references: provider.references }),
          h('button', { key: 'no', type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setRemoval(null) }, t('Keep')),
          h('button', { key: 'yes', type: 'button', className: 'bt-soft bt-soft-sm bt-danger',
            onClick: () => void apply(() => actions.removeProvider(provider.id, provider.impact ? { revision, impact: provider.impact } : {})) }, t('Remove')),
        ]
        : h('button', { type: 'button', className: 'bt-soft bt-soft-sm bt-danger', onClick: () => setRemoval('provider') },
          h(TrashIcon), t('Remove provider'))) : null)
}

function providerHint(provider, problem) {
  if (provider.enabled === false) return t('Disabled')
  if (provider.id === ACCOUNT) {
    if (provider.errorCode === 'PROVIDER_AUTH_FAILED') return t('DeepSeek sign-in expired.')
    if (provider.errorCode) return t('Could not check which models are available.')
    const count = selectableModels(provider).length
    return count ? t('{count} models', { count }) : t('No account models are available.')
  }
  if (problem) return provider.error ? hostText(provider.error) : providerMessage({ code: provider.errorCode }, PROVIDER_ERRORS.PROVIDER_REQUEST_FAILED)
  const count = (provider.checkableModels ?? provider.models).length
  return count === 0 ? t('No models') : t('{count} models', { count })
}

function ModelDraft({ provider, draft, roles, onToggle, onSave, onCancel, confirmAffected }) {
  const { selected, added, removed } = draftSummary(draft)
  const affected = affectedRoles(provider, draft, roles)
  const returned = draft.rows.filter(row => row.returned)
  const unreturned = draft.rows.filter(row => !row.returned)
  const modelButton = row => h('button', { key: row.id, type: 'button', className: 'bt-provider-model-choice',
    'aria-pressed': row.selected, title: row.model.name && row.model.name !== row.id ? row.model.name : undefined,
    onClick: () => onToggle(row.id) }, h('code', null, row.id), row.selected ? h(CheckIcon) : null)
  return h('div', { className: 'bt-provider-draft' },
    h('span', { className: 'bt-set-hint' }, t('{added} added · {removed} removed · {count} selected', { added, removed, count: selected.length })),
    returned.length > 0 ? h('div', { className: 'bt-provider-draft-group' },
      h('div', { className: 'bt-secret-edit-label' }, t('Models from the endpoint')),
      h('div', { className: 'bt-provider-found' }, returned.map(modelButton)))
      : h('div', { className: 'bt-set-hint' }, t('The endpoint lists no models.')),
    unreturned.length > 0 ? h('div', { className: 'bt-provider-draft-group' },
      h('div', { className: 'bt-secret-edit-label' }, t("Upstream didn't return")),
      h('div', { className: 'bt-set-hint' }, t('Keep the ids you still want by hand.')),
      h('div', { className: 'bt-provider-found' }, unreturned.map(modelButton))) : null,
    selected.length === 0 ? h('div', { className: 'bt-set-hint', 'data-error': '', role: 'status' }, t('Select at least one model')) : null,
    affected.map(role => h('div', { key: role.id, className: 'bt-set-hint', 'data-error': '', role: 'status' },
      t('{name} uses a model that will be removed. Update the role after saving.', { name: roleName(role.id) }))),
    h('div', { className: 'bt-provider-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: onCancel }, t('Cancel')),
      h('button', { type: 'button', className: 'bt-send bt-soft-sm', disabled: selected.length === 0, onClick: onSave },
        confirmAffected && affected.length > 0 ? t('Save anyway') : t('Save'))))
}

function KeyDestination({ id, provider }) {
  const route = provider.api ? protocolName(provider.api) : provider.endpoint ? t('Protocol') + ' · ' + t('Provider default') : null
  return h('div', { id, className: 'bt-provider-destination' },
    [provider.name || provider.id, route, provider.endpoint ?? t('Provider default')].filter(Boolean).join(' · '))
}

function RoleImpact({ users }) {
  return users.length > 0 && h('div', { className: 'bt-set-hint' }, t('Affected roles'), ' · ',
    roleNames(users))
}

export function KeyEditor({ provider, users, apply, actions, removal, setRemoval }) {
  const destination = useId()
  const [value, setValue] = useState('')
  const ready = value.trim() !== ''
  const removing = removal === 'key' && provider.key.configured
  const changeKey = next => {
    if (next !== null && !ready) return
    setValue('')
    setRemoval(null)
    return apply(() => actions.setProviderKey(provider.id, next), true)
  }
  const save = () => changeKey(value)
  return h('div', { className: 'bt-secret-edit-block', role: 'group', 'aria-labelledby': destination,
    'data-key-idle': !ready && !removing && provider.key.configured ? '' : undefined },
    h('div', { className: 'bt-provider-key-row' },
      h('label', { className: 'bt-secret-field' }, h(KeyIcon),
        h(MaskedInput, { value, onChange: next => { setValue(next); setRemoval(null) }, onEnter: save, label: t('API Key') })),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: !ready, onClick: save }, t('Save key')),
      provider.key.configured ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm bt-danger',
        'aria-expanded': removing, onClick: () => setRemoval(removing ? null : 'key') }, t('Remove key')) : null),
    h(KeyDestination, { id: destination, provider }),
    (ready || removing) && h(RoleImpact, { users }),
    removing && h(ReferenceList, { references: provider.references }),
    removing && h('div', { className: 'bt-provider-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setRemoval(null) }, t('Keep')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm bt-danger',
        onClick: () => void changeKey(null) }, t('Confirm removal'))))
}

function AddProvider({ view, apply, actions, onDone }) {
  const [mode, setMode] = useState(view.addable.length > 0 ? 'known' : 'custom')
  return h('div', { className: 'bt-provider-add' },
    h(Segmented, { label: t('Kind of provider'), value: mode },
      [['known', t('Known provider')], ['custom', t('Custom API')]].map(([id, label]) => h('button', {
        key: id, type: 'button', 'aria-pressed': mode === id, disabled: id === 'known' && view.addable.length === 0,
        onClick: () => setMode(id),
      }, label))),
    h('div', null, h(mode === 'known' ? KnownForm : CustomForm, { view, apply, actions, onDone })))
}

function KnownForm({ view, apply, actions, onDone }) {
  const destination = useId()
  const [provider, setProvider] = useState('')
  const [key, setKey] = useState('')
  const selected = view.addable.find(option => option.id === provider)
  const acceptsKey = selected?.acceptsKey !== false
  useEffect(() => { setKey('') }, [provider, selected?.api, selected?.endpoint, acceptsKey])
  const options = [...view.addable].sort((a, b) => a.name.localeCompare(b.name))
  const add = async () => {
    if (!selected) return false
    setKey('')
    const ok = await apply(() => actions.addProvider({ provider, ...(acceptsKey ? { key } : {}) }))
    if (ok) onDone(provider)
    return ok
  }
  useSettingsEdit({ dirty: Boolean(provider || key), save: selected ? add : undefined })
  return h('div', { className: 'bt-provider-form' },
    h(MenuSelect, { label: t('Provider'), value: provider, onChange: setProvider,
      options: [{ value: '', label: t('Choose a provider'), disabled: true },
        ...options.map(option => ({ value: option.id, label: option.name, detail: option.id, title: option.name }))] }),
    acceptsKey && h('div', { className: 'bt-secret-edit-block', role: 'group', 'aria-labelledby': selected && destination },
      selected && h(KeyDestination, { id: destination, provider: selected }),
      h('label', { className: 'bt-secret-field' }, h(KeyIcon),
        h(MaskedInput, { value: key, onChange: setKey, onEnter: add, label: t('API Key'), disabled: !selected }))),
    h(FormActions, { onCancel: onDone, onAdd: add, ready: Boolean(selected) }))
}

export function CustomForm({ view, apply, actions, onDone }) {
  const protocols = view.protocols?.length ? view.protocols : ['openai-completions']
  const [draft, setDraft] = useState({ provider: '', name: '', baseURL: '', api: protocols[0], key: '', typed: '' })
  const [found, setFound] = useState(null)
  const [picked, setPicked] = useState([])
  const [asking, setAsking] = useState(false)
  const [discoveryError, setDiscoveryError] = useState('')
  const discovery = useRef(0)
  const set = (field, value) => {
    const changedTarget = ['baseURL', 'api', 'provider'].includes(field)
    if (changedTarget || field === 'key') {
      discovery.current += 1
      setAsking(false)
      setFound(null)
      setPicked([])
      setDiscoveryError('')
    }
    setDraft(current => ({ ...current, ...(changedTarget ? { key: '' } : {}), [field]: value }))
  }
  const typed = [...new Set(draft.typed.split(/[\s,]+/u).filter(Boolean))]
  const models = [...(found ?? []).filter(model => picked.includes(model.id)), ...typed.filter(id => !picked.includes(id)).map(id => ({ id }))]
  const needsKey = draft.api === 'google-generative-ai' && !draft.key.trim()
  const missing = []
  if (!draft.provider.trim()) missing.push(t('Provider ID'))
  if (!draft.baseURL.trim()) missing.push(t('Endpoint'))
  if (needsKey) missing.push(t('API Key'))
  if (models.length === 0) missing.push(t('At least one model'))
  const ready = missing.length === 0
  const fetchModels = async () => {
    const request = ++discovery.current
    setDiscoveryError('')
    setAsking(true)
    try {
      const list = await actions.providerModels({ baseURL: draft.baseURL, api: draft.api, key: draft.key })
      if (request !== discovery.current) return
      setFound(list)
      setPicked([])
    } catch (error) {
      if (request === discovery.current) setDiscoveryError(providerMessage(error, PROVIDER_ERRORS.PROVIDER_REQUEST_FAILED))
    } finally {
      if (request === discovery.current) setAsking(false)
    }
  }
  const toggle = id => setPicked(list => list.includes(id) ? list.filter(item => item !== id) : [...list, id])
  const add = async () => {
    if (!ready) return false
    discovery.current++
    setAsking(false)
    setDraft(current => ({ ...current, key: '' }))
    const ok = await apply(() => actions.addProvider({ custom: true, provider: draft.provider.trim(), name: draft.name,
      baseURL: draft.baseURL, api: draft.api, key: draft.key, models }))
    if (ok) onDone(draft.provider.trim())
    return ok
  }
  const dirty = Boolean(draft.api !== protocols[0] || draft.provider || draft.name || draft.baseURL || draft.key || draft.typed || picked.length)
  useSettingsEdit({ dirty, save: ready ? add : undefined })
  const input = (field, label, placeholder) => h('input', { className: 'bt-input', 'aria-label': label,
    placeholder, value: draft[field], spellCheck: false, autoComplete: 'off', onChange: event => set(field, event.target.value) })
  return h('div', { className: 'bt-provider-form' },
    h('div', { className: 'bt-provider-pair' },
      input('provider', t('Provider ID'), t('Provider ID, e.g. my-gateway')),
      input('name', t('Name'), t('Name (optional)'))),
    h('div', { className: 'bt-provider-pair' },
      input('baseURL', t('Endpoint'), ENDPOINT_HINTS[draft.api] ?? 'https://gateway.example/v1'),
      h(MenuSelect, { label: t('Protocol'), value: draft.api, onChange: next => set('api', next),
        options: protocols.map(api => ({ value: api, label: PROTOCOL_NAMES[api] ?? api })) })),
    h('label', { className: 'bt-secret-field' }, h(KeyIcon),
      h(MaskedInput, { value: draft.key, onChange: value => set('key', value), onEnter: add, label: t('API Key') })),
    h('div', { className: 'bt-secret-edit-block' },
      h('div', { className: 'bt-provider-models-head' },
        h('span', { className: 'bt-secret-edit-label' }, t('Models')),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: asking || needsKey || !draft.baseURL.trim(), onClick: fetchModels },
          asking ? t('Asking…') : t('Fetch models'))),
      discoveryError ? h('div', { role: 'alert', className: 'bt-set-hint bt-provider-missing' }, discoveryError) : null,
      found !== null && found.length === 0 ? h('div', { className: 'bt-set-hint' }, t('The endpoint lists no models. Enter their ids below.')) : null,
      found !== null && found.length > 0 ? h('div', { className: 'bt-provider-found' }, found.map(model => h('button', {
        key: model.id, type: 'button', className: 'bt-provider-model-choice', 'aria-pressed': picked.includes(model.id),
        title: model.name && model.name !== model.id ? model.name : undefined, onClick: () => toggle(model.id),
      }, h('code', null, model.id), picked.includes(model.id) ? h(CheckIcon) : null))) : null,
      input('typed', t('Model ids'), t('Model ids, separated by commas'))),
    ready ? null : h('div', { className: 'bt-set-hint bt-provider-missing', role: 'status' },
      t('Still needed: {fields}', { fields: missing.join(t(', ')) })),
    h(FormActions, { onCancel: onDone, onAdd: add, ready }))
}

function FormActions({ onCancel, onAdd, ready }) {
  return h('div', { className: 'bt-provider-actions' },
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => onCancel() }, t('Cancel')),
    h('button', { type: 'button', className: 'bt-send bt-soft-sm', disabled: !ready, onClick: onAdd }, t('Add')))
}

export const PROVIDER_SETTINGS_CSS = `${PROVIDERS_CSS}
${PLAN_SETTINGS_CSS}
.bt-pv-page .bt-la-sec-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.bt-pv-uses{overflow-wrap:anywhere;display:grid;gap:4px}

.bt-provider-settings{gap:var(--bt-ps-gap)}
.bt-provider-controls{min-width:0;margin:0;padding:0;border:0}
.bt-provider-settings :is(button,input,select,summary):focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-provider-section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.bt-provider-section-head>h3{margin:0;font-size:var(--bt-font-heading);line-height:var(--bt-line-control);font-weight:600}
.bt-provider-section .bt-ps-card>.bt-provider{padding:0}
.bt-provider{border-top:.5px solid var(--bt-line)}
.bt-provider:first-of-type{border-top:0}
.bt-provider-summary{width:100%;cursor:pointer}
.bt-provider-chevron{flex:none;color:var(--bt-ink-2)}
.bt-provider-summary[aria-expanded=true] .bt-provider-chevron{transform:rotate(180deg);color:var(--bt-accent-text)}
.bt-provider-summary .bt-set-control{gap:12px;min-width:0;max-width:60%;flex-wrap:wrap;justify-content:flex-end}
.bt-provider-title{display:flex;align-items:center;gap:8px;min-width:0;font-weight:500}
.bt-provider .bt-set-hint[data-error]{color:var(--bt-danger)}
.bt-provider-state{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:16px;color:var(--bt-ink-2);white-space:nowrap}
.bt-provider-state::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--bt-ink-3)}
.bt-provider-state[data-state=set]::before{background:var(--bt-green)}
.bt-provider-edit{padding:8px 0 16px;display:flex;flex-direction:column;gap:12px}
.bt-provider-route,.bt-provider-destination{overflow-wrap:anywhere;color:var(--bt-ink);font-size:var(--bt-ps-caption);line-height:16px}
.bt-provider-route{display:grid;gap:4px}
.bt-provider-settings .bt-secret-edit-block{display:flex;flex-direction:column;gap:6px;min-width:0}
.bt-provider-settings [data-key-idle]:not(:focus-within) .bt-provider-destination{display:none}
.bt-provider-check{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.bt-provider-check .bt-choice{min-width:0;max-width:100%;flex:1 1 180px}
.bt-provider-role{display:grid;gap:2px;min-width:0;text-align:end;color:var(--bt-ink-2);font-size:var(--bt-ps-small);line-height:18px;overflow-wrap:anywhere}
.bt-provider-key-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bt-provider-key-row .bt-secret-field{flex:1 1 260px;min-width:0;display:flex;align-items:center;gap:8px;min-height:32px;padding:0 10px;border:.5px solid var(--bt-line-2);border-radius:var(--bt-radius-input);background:var(--bt-card)}
.bt-provider-key-row .bt-secret-input{border:0;padding:0;background:none}
.bt-provider-models{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.bt-provider-models .bt-tag{max-width:100%;white-space:normal;overflow-wrap:anywhere}
.bt-provider-models-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.bt-provider-add{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border-top:.5px solid var(--bt-line);background:color-mix(in srgb,var(--bt-hover) 35%,transparent);animation:bt-page-up ${SPRING_SHAPE.duration}ms ${SPRING_SHAPE.easing} backwards}
.bt-provider-add>.bt-seg{align-self:flex-start}
.bt-provider-add .bt-seg button{flex:none;padding:0 14px;white-space:nowrap}
.bt-provider-form{display:flex;flex-direction:column;gap:10px}
.bt-provider-form .bt-secret-field{min-height:34px;display:flex;align-items:center;gap:8px;padding:0 10px;border:.5px solid var(--bt-line-2);border-radius:var(--bt-radius-input);background:var(--bt-card)}
.bt-provider-form .bt-secret-input{border:0;padding:0;background:none}
.bt-provider-form .bt-secret-field>svg{flex:none;color:var(--bt-ink-3)}
.bt-provider-pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.bt-provider-pair .bt-input,.bt-provider-pair .bt-choice{min-width:0;width:100%}
.bt-provider-missing{color:var(--bt-danger)}
.bt-provider-draft{display:flex;flex-direction:column;gap:8px}
.bt-provider-draft-group{display:flex;flex-direction:column;gap:6px}
.bt-provider-found{display:flex;flex-wrap:wrap;gap:6px;max-height:180px;overflow-y:auto;scrollbar-width:thin;padding:3px;margin:-3px}
.bt-provider-model-choice{display:inline-flex;align-items:center;gap:6px;min-height:28px;max-width:100%;white-space:normal;overflow-wrap:anywhere;padding:2px 8px;border:.5px solid var(--bt-line-2);border-radius:var(--bt-radius-pill);background:var(--bt-card);color:var(--bt-ink-2);font:inherit;cursor:pointer}
.bt-provider-model-choice[aria-pressed=true]{border-color:var(--bt-accent);color:var(--bt-ink);background:color-mix(in srgb,var(--bt-accent) 8%,var(--bt-card))}
.bt-provider-model-choice code{font:11px/16px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.bt-provider-model-choice svg{width:13px;height:13px;color:var(--bt-accent)}
.bt-provider-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px}
.bt-provider-actions .bt-set-hint{margin-right:auto}
body[data-bt-motion=quiet] .bt-provider-add{animation:none}
@media(prefers-reduced-motion:reduce){.bt-provider-add{animation:none}}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-provider-chevron{transition:transform var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-provider-edit{animation:bt-settings-enter var(--bt-duration-enter) var(--bt-ease-out)}
}
`
