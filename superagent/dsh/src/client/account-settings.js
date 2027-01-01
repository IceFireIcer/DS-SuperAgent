import { createElement as h, Fragment } from 'react'
import { MAIN_LOOK } from './characters.js'
import { t } from './i18n.js'
import { BotMark } from './mark.js'
import { modelReadiness, selectableModels } from './model-readiness.js'
import { DetailList, FieldRow, InlineNotice, SectionCard } from './product-settings-components.js'
import { roleName } from './roles.js'

const action = (label, onClick) => onClick && h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick }, t(label))

export function RoleCard({ id, appearance, model, title, unavailable, onOpen }) {
  const bot = { id, avatar: appearance, color: appearance?.color ?? (id === 'router' ? 'cyan' : undefined) }
  return h('button', { type: 'button', className: 'bt-ov-bot', onClick: onOpen, title },
    h(BotMark, { bot, look: id === 'main' && !appearance ? MAIN_LOOK : undefined, size: 36 }),
    h('span', { className: 'bt-ov-bot-name' }, roleName(id)),
    h('span', { className: 'bt-ov-bot-model', 'data-unavailable': unavailable || undefined }, model))
}

function roleModelName(item, snapshot) {
  if (!item.ready) return t(item.ref ? 'Model unavailable' : 'No model selected')
  const model = snapshot.roles[item.role].model
  const provider = snapshot.providers.find(row => row.id === model.provider)
  return selectableModels(provider).find(row => (row.model ?? row.id) === model.model)?.name || model.model
}

export function AccountModelOverview({ overview, onNavigate, canEdit = () => false }) {
  const { snapshot, loading, signIn, openClassic, retryModels } = overview
  const providers = canEdit('providers')
  const roles = canEdit('roles')
  if (!providers && !roles) return null
  const state = modelReadiness(snapshot, { loading, failed: overview.modelSettingsError })
  const main = state.roles.find(item => item.role === 'main')
  const openProviders = providers && (() => onNavigate('providers'))
  const openRoles = roles && (() => onNavigate('roles'))
  const loaded = state.catalog === 'available' || state.catalog === 'empty'
  const details = roles ? state.roles.map(item => ({
    label: item.role === 'main' ? t('Main model') : roleName(item.role), value: modelStatus(item),
  })) : []
  if (providers) details.unshift({ label: t('Model catalog'),
    value: t('{providers} configured providers · {models} selectable models', { providers: state.providerCount, models: state.modelCount }) })
  return h(Fragment, null,
    providers && h(SectionCard, null, h(FieldRow, { label: t(state.signedIn ? 'Signed in to DeepSeek' : 'DeepSeek account'),
      hint: !loading && (state.expired ? t('DeepSeek sign-in expired.') : state.emptyAccount
        ? t('No account models are available.') : !state.signedIn && t('Account status unavailable')),
      control: h('div', { className: 'bt-ps-actions' },
        state.emptyAccount && action('Refresh models', retryModels),
        !loading && !state.signedIn && action('Sign in to DeepSeek', signIn), action('Classic Agent mode', openClassic)) })),
    state.catalog === 'loading' && h('p', { role: 'status', className: 'bt-set-row' }, t('Loading model catalog…')),
    state.catalog === 'failed' && h(InlineNotice, { tone: 'danger', action: action('Retry', retryModels) },
      t('Could not check which models are available.')),
    state.catalog === 'available' && state.incomplete && providers && h(InlineNotice, { tone: 'warn', action: action('Retry', retryModels) },
      t('Some provider catalogs could not be loaded.')),
    h('section', { className: 'bt-ov-section' },
      h('div', { className: 'bt-ov-head' }, h('h3', null, t(roles ? 'Roles' : 'Models')),
        h('div', { className: 'bt-ps-actions' },
          loaded && (state.catalog === 'empty' ? action('Set up a model', openProviders)
            : roles && !main.ready ? action('Choose a model for Main', openRoles) : action('Models and providers', openProviders)),
          canEdit('auxiliary-models') && action('Review auxiliary models', () => onNavigate('auxiliary-models')))),
      loaded && roles && h('div', { className: 'bt-ov-roles' }, state.roles.map(item => h(RoleCard, {
        key: item.role, id: item.role, appearance: snapshot.roles?.[item.role]?.appearance, model: roleModelName(item, snapshot),
        unavailable: !item.ready, title: modelStatus(item), onOpen: openRoles,
      }))),
      loaded && h('div', { className: 'bt-set-effective' },
        h('details', null, h('summary', null, t('Model details')),
          h(DetailList, { items: details }), action('Open role settings', openRoles)))))
}

function modelStatus(item) {
  if (!item.ref) return t('No model selected')
  return item.ready ? item.ref : [item.ref, t('Model unavailable')].join(' · ')
}
