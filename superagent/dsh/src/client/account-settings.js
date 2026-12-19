import { createElement as h } from 'react'
import { t } from './i18n.js'
import { modelReadiness } from './model-readiness.js'
import { FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { roleName } from './roles.js'

const action = (label, onClick) => onClick && h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick }, t(label))

export function AccountModelOverview({ overview, onNavigate, canEdit = () => false }) {
  const { snapshot, loading, signIn, openClassic, retryModels } = overview
  const providers = canEdit('providers')
  const roles = canEdit('roles')
  if (!providers && !roles) return null
  const state = modelReadiness(snapshot, { loading, failed: overview.modelSettingsError })
  const main = state.roles.find(item => item.role === 'main')
  const account = state.signedIn ? 'Signed in to DeepSeek' : 'Account status unavailable'
  const openProviders = providers && (() => onNavigate('providers'))
  const openRoles = roles && (() => onNavigate('roles'))
  const needsRole = state.roles.some(item => !item.ready)
  return h(SectionCard, { title: t('Account and models') },
    providers && h(FieldRow, { label: t('DeepSeek account'), hint: t(loading ? 'Loading…' : account),
      control: h('div', { className: 'bt-ps-actions' },
        !loading && !state.signedIn && action('Sign in to DeepSeek', signIn), action('Classic Agent mode', openClassic)) }),
    state.catalog === 'loading' ? h('p', { role: 'status', className: 'bt-set-row' }, t('Loading model catalog…'))
      : state.catalog === 'failed' ? h(InlineNotice, { tone: 'danger', action: action('Retry', retryModels) },
        t('Could not check which models are available.'))
        : providers && h(FieldRow, { label: t('Model catalog'),
          hint: t('{providers} configured providers · {models} selectable models', { providers: state.providerCount, models: state.modelCount }),
          control: state.catalog === 'empty' ? action('Set up a model', openProviders)
            : !main.ready && roles ? action('Choose a model for Main', openRoles) : action('Models and providers', openProviders) }),
    state.catalog === 'available' && state.incomplete && providers && h(InlineNotice, { tone: 'warn', action: action('Retry', retryModels) },
      t('Some provider catalogs could not be loaded.')),
    roles && ['available', 'empty'].includes(state.catalog) && h(FieldRow, { label: t('Role models'),
      hint: state.roles.filter(item => item.ref).map(item => `${roleName(item.role)} · ${item.ref}`).join(' / '),
      control: h('div', { className: 'bt-ps-actions' }, state.roles.map(item => h(StatusChip, {
        key: item.role, tone: item.ready ? 'success' : 'warn',
      }, roleName(item.role), ' · ', t(item.ready ? 'Ready' : item.ref ? 'Model unavailable' : 'No model selected'))),
      needsRole && state.modelCount > 0 && (main.ready || !providers) && action('Open role settings', openRoles)) }),
    canEdit('auxiliary-models') && h(FieldRow, { label: t('Auxiliary models'),
      hint: t('Event classification') + ' · ' + t('Summary and compression'),
      control: action('Review auxiliary models', () => onNavigate('auxiliary-models')) }))
}
