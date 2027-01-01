import { createElement as h } from 'react'
import { AccountModelOverview } from './account-settings.js'
import { getAppearance } from './appearance.js'
import {
  CalendarIcon, ChevronRightIcon, ConnectorIcon, FolderIcon, GaugeIcon, PeopleIcon,
  SideIcon, SlidersIcon, TerminalIcon,
} from './icons.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'
import { allThemes } from './themes.js'

function RoleCard({ role, loading, onOpen }) {
  return h('button', { type: 'button', className: 'bt-ov-bot', onClick: onOpen },
    h('span', { className: 'bt-ov-bot-name' }, roleName(role.id)),
    h('span', { className: 'bt-ov-bot-model', title: role.model }, role.model || (loading ? t('Loading…') : t('No model selected'))))
}

function Tile({ icon: Icon, title, onOpen, value }) {
  return h('button', { type: 'button', className: 'bt-ov-tile', onClick: onOpen },
    h(Icon),
    h('span', { className: 'bt-ov-tile-copy' }, title,
      value != null ? h('span', { className: 'bt-ov-value' }, value) : null),
    h(ChevronRightIcon))
}

function modelCountLabel({ loading, modelCount }) {
  if (loading) return t('Loading…')
  if (modelCount == null) return null
  return `${modelCount} ${modelCount === 1 ? t('model') : t('models')}`
}

export function SettingsOverview({ overview = {}, onNavigate, available = () => true, isReadOnly = () => false }) {
  const appearance = getAppearance()
  const themes = allThemes()
  const theme = themes[appearance.theme] ?? themes.deepseek
  const canOpen = id => available({ id })
  const canEdit = id => canOpen(id) && !isReadOnly(id)
  const roles = canEdit('roles') ? overview.roles ?? [] : []
  const folder = canEdit('general') ? overview.defaultDirectory : undefined
  const folderValue = folder?.unavailable ? t('Unavailable work directory') : folder?.root ?? (folder === null ? t('No folder') : undefined)
  const showAccount = Object.hasOwn(overview, 'snapshot')
  const showModelCount = !showAccount && !overview.needsModel && canEdit('providers')
  const modelCount = showModelCount ? modelCountLabel(overview) : null
  const attention = !showAccount && overview.needsModel && canEdit('providers') ? h('section', {
    className: 'bt-ov-attention', 'aria-label': t('Needs your attention'),
  }, h('span', null, t('Add a model provider')),
  h('button', { type: 'button', className: 'bt-send', onClick: () => onNavigate('providers') }, t('Set up'))) : null
  const rolesSection = showAccount ? h(AccountModelOverview, { overview, onNavigate, canEdit }) : canEdit('roles') ? h('section', { className: 'bt-ov-section' },
    h('h3', null, t('Roles')),
    h('div', { className: 'bt-ov-roles' },
      roles.map(role => h(RoleCard, { key: role.id, role, loading: overview.loading, onOpen: () => onNavigate('roles') })),
      !roles.length ? h('button', { type: 'button', className: 'bt-ov-bot', onClick: () => onNavigate('roles') },
        t('Open role settings')) : null,
      showModelCount ? h('button', { type: 'button', className: 'bt-ov-bot', onClick: () => onNavigate('providers') },
        h('span', { className: 'bt-ov-bot-name' }, t('Configure models')),
        modelCount && h('span', { className: 'bt-ov-bot-model' }, modelCount)) : null)) : null
  const tiles = [
    canEdit('general') && h(Tile, { key: 'general', icon: FolderIcon, title: t('Default work folder'),
      value: folderValue, onOpen: () => onNavigate('general') }),
    canEdit('appearance') && h(Tile, { key: 'appearance', icon: SlidersIcon, title: t('Look and feel'),
      value: t(theme.label), onOpen: () => onNavigate('appearance') }),
    showModelCount && !canEdit('roles') && h(Tile, { key: 'providers', icon: SlidersIcon, title: t('Models and providers'),
      value: modelCount, onOpen: () => onNavigate('providers') }),
  ].filter(Boolean)
  const links = [
    ...[
      ['general', FolderIcon, 'Default work folder'],
      ['providers', SlidersIcon, 'Models and providers'],
      ['roles', PeopleIcon, 'Roles'],
      ['appearance', SlidersIcon, 'Look and feel'],
    ].filter(([id]) => isReadOnly(id)),
    ['capabilities', TerminalIcon, 'Tool permissions'],
    ['connectors', ConnectorIcon, 'Connectors'],
    ['im', SideIcon, 'IM'],
    ['scheduled-tasks', CalendarIcon, 'Scheduled tasks'],
    ['usage-overview', GaugeIcon, 'Usage'],
  ].filter(([id]) => canOpen(id))
  return h('div', { className: 'bt-settings-page bt-ov-page', 'data-page': 'overview' }, attention, rolesSection,
    tiles.length ? h('section', { className: 'bt-ov-tiles', 'aria-label': t('Overview'),
      style: { '--bt-ov-columns': tiles.length } }, tiles) : null,
    links.length ? h('nav', { className: 'bt-ov-links', 'aria-label': t('Settings pages') },
      links.map(([id, Icon, label]) => h('button', { key: id, type: 'button', className: 'bt-settings-item',
        onClick: () => onNavigate(id) }, h(Icon), h('span', { className: 'bt-settings-label' }, t(label)),
      h(ChevronRightIcon)))) : null)
}
