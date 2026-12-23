import { createElement as h } from 'react'
import { t } from './i18n.js'
import { modelReadiness } from './model-readiness.js'
import { DetailList, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { roleName } from './roles.js'

const action = (label, onClick) => onClick && h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick }, t(label))

export function AccountModelOverview({ overview, onNavigate, canEdit = () => false }) {
  const { snapshot, loading, signIn, openClassic, retryModels } = overview
  const providers = canEdit('providers')
  const roles = canEdit('roles')
  if (!providers && !roles) return null
  const state = modelReadiness(snapshot, { loading, failed: overview.modelSettingsError })
  const main = state.roles.find(item => item.role === 'main')
  const others = roles ? state.roles.filter(item => item.role !== 'main') : []
  const openProviders = providers && (() => onNavigate('providers'))
  const openRoles = roles && (() => onNavigate('roles'))
  const loaded = state.catalog === 'available' || state.catalog === 'empty'
  const details = others.map(item => ({ label: roleName(item.role), value: modelStatus(item) }))
  if (providers) details.unshift({ label: t('Model catalog'),
    value: t('{providers} configured providers · {models} selectable models', { providers: state.providerCount, models: state.modelCount }) })
  return h(SectionCard, null,
    providers && h(FieldRow, { label: t(state.signedIn ? 'Signed in to DeepSeek' : 'DeepSeek account'),
      hint: !loading && (state.expired ? t('DeepSeek sign-in expired.') : state.emptyAccount
        ? t('No account models are available.') : !state.signedIn && t('Account status unavailable')),
      control: h('div', { className: 'bt-ps-actions' },
        state.emptyAccount && action('Refresh models', retryModels),
        !loading && !state.signedIn && action('Sign in to DeepSeek', signIn), action('Classic Agent mode', openClassic)) }),
    state.catalog === 'loading' && h('p', { role: 'status', className: 'bt-set-row' }, t('Loading model catalog…')),
    state.catalog === 'failed' && h(InlineNotice, { tone: 'danger', action: action('Retry', retryModels) },
      t('Could not check which models are available.')),
    loaded && roles && h(FieldRow, { label: t('Main model'), hint: modelStatus(main),
      control: state.catalog === 'empty' ? action('Set up a model', openProviders)
        : !main.ready ? action('Choose a model for Main', openRoles) : action('Models and providers', openProviders) }),
    loaded && !roles && action(state.catalog === 'empty' ? 'Set up a model' : 'Models and providers', openProviders),
    state.catalog === 'available' && state.incomplete && providers && h(InlineNotice, { tone: 'warn', action: action('Retry', retryModels) },
      t('Some provider catalogs could not be loaded.')),
    loaded && h('div', { className: 'bt-set-effective' },
      h('details', null, h('summary', null, t('Model details'),
        main.ready && others.filter(item => !item.ready).map(item => h(StatusChip, { key: item.role, tone: 'warn' },
          roleName(item.role), ' · ', t(item.ref ? 'Model unavailable' : 'No model selected')))),
      h(DetailList, { items: details }), action('Open role settings', openRoles))),
    canEdit('auxiliary-models') && action('Review auxiliary models', () => onNavigate('auxiliary-models')))
}

function modelStatus(item) {
  if (!item.ref) return t('No model selected')
  return item.ready ? item.ref : [item.ref, t('Model unavailable')].join(' · ')
}
