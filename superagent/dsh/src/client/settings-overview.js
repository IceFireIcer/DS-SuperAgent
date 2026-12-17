import { createElement as h } from 'react'
import { AccountModelOverview } from './account-settings.js'
import { getAppearance } from './appearance.js'
import {
  CalendarIcon, ChevronRightIcon, ConnectorIcon, FolderIcon, GaugeIcon, GearIcon, PeopleIcon,
  PlusIcon, SlidersIcon, TerminalIcon,
} from './icons.js'
import { t } from './i18n.js'
import { ProductLogo } from './product-logo.js'
import { roleName } from './roles.js'
import { allThemes } from './themes.js'

function RoleCard({ role, loading, onOpen }) {
  const Icon = role.id === 'worker' ? TerminalIcon : role.id === 'router' ? GearIcon : PeopleIcon
  return h('button', { type: 'button', className: 'bt-ov-bot', onClick: onOpen },
    h('span', { className: 'bt-ov-role-face' },
      role.id === 'main' ? h(ProductLogo, { size: 38 }) : h(Icon)),
    h('span', { className: 'bt-ov-bot-name' }, roleName(role.id)),
    h('span', { className: 'bt-ov-bot-model', title: role.model }, role.model || (loading ? t('Loading…') : t('No model selected'))))
}

function Tile({ icon: Icon, title, onOpen, value, unit, wrapValue, children }) {
  return h('button', { type: 'button', className: 'bt-ov-tile', 'data-wrap-value': wrapValue || undefined, onClick: onOpen },
    h('span', { className: 'bt-ov-tile-head' },
      h(Icon), h('span', { className: 'bt-ov-tile-title' }, title), h(ChevronRightIcon)),
    value != null ? h('span', { className: 'bt-ov-tile-body' },
      h('span', { className: 'bt-ov-value', title: String(value) }, value, unit ? h('span', { className: 'bt-ov-unit' }, unit) : null)) : null,
    children ? h('span', { className: 'bt-ov-tile-foot' }, children) : null)
}

export function SettingsOverview({ overview = {}, onNavigate, available = () => true, isReadOnly = () => false }) {
  const appearance = getAppearance()
  const themes = allThemes()
  const theme = themes[appearance.theme] ?? themes.deepseek
  const canOpen = id => available({ id })
  const canEdit = id => canOpen(id) && !isReadOnly(id)
  const roles = canEdit('roles') ? overview.roles ?? [] : []
  const models = [...new Set(roles.map(role => role.model).filter(Boolean))]
  const folder = canEdit('general') ? overview.defaultDirectory : undefined
  const folderValue = folder?.unavailable ? t('Unavailable work directory') : folder?.root ?? (folder === null ? t('No folder') : undefined)
  const showAccount = Object.hasOwn(overview, 'snapshot')
  const attention = !showAccount && overview.needsModel && canEdit('providers') ? h('section', {
    className: 'bt-ov-attention', 'aria-label': t('Needs your attention'),
  }, h('div', { className: 'bt-ov-alert' },
    h('span', { className: 'bt-ov-alert-icon', 'aria-hidden': true }, h(GearIcon)),
    h('span', { className: 'bt-ov-alert-copy' },
      h('span', { className: 'bt-ov-alert-title' }, t('Add a model provider')),
      h('span', { className: 'bt-ov-alert-meta' }, t('Add a provider to make its models available for selection.'))),
    h('button', { type: 'button', className: 'bt-send', onClick: () => onNavigate('providers') }, t('Set up')))) : null
  const rolesSection = showAccount ? h(AccountModelOverview, { overview, onNavigate, canEdit }) : canEdit('roles') ? h('section', { className: 'bt-ov-section' },
    h('div', { className: 'bt-ov-head' },
      h('h3', null, t('Roles')),
      h('button', { type: 'button', className: 'bt-ov-link', onClick: () => onNavigate('roles') },
        t('Open role settings'))),
    h('div', { className: 'bt-ov-roles' },
      roles.map(role => h(RoleCard, { key: role.id, role, loading: overview.loading, onOpen: () => onNavigate('roles') })),
      canEdit('providers') ? h('button', { type: 'button', className: 'bt-ov-bot bt-ov-new', onClick: () => onNavigate('providers') },
        h(PlusIcon), h('span', { className: 'bt-ov-bot-name' }, t('Configure models'))) : null)) : null
  const tiles = [
    canEdit('general') && h(Tile, { key: 'general', icon: FolderIcon, title: t('Default work folder'),
      value: folderValue, wrapValue: true, onOpen: () => onNavigate('general') }, t('Choose a folder for new work. You can override it for one request.')),
    !showAccount && canEdit('providers') && h(Tile, { key: 'providers', icon: SlidersIcon, title: t('Models and providers'),
      onOpen: () => onNavigate('providers'), value: overview.loading ? t('Loading…') : overview.modelCount,
      unit: overview.loading ? null : overview.modelCount === 1 ? t('model') : t('models') },
    models.slice(0, 3).map(model => h('span', { key: model, className: 'bt-ov-chip' }, model))),
    canEdit('capabilities') && h(Tile, { key: 'capabilities', icon: TerminalIcon, title: t('Tool permissions'),
      onOpen: () => onNavigate('capabilities') }, t('Choose a tool to review its approval and where it can run.')),
  ].filter(Boolean)
  const links = [
    ...[
      ['general', FolderIcon, 'Default work folder'],
      ['providers', SlidersIcon, 'Models and providers'],
      ['roles', PeopleIcon, 'Roles'],
      ['capabilities', TerminalIcon, 'Tool permissions'],
    ].filter(([id]) => isReadOnly(id)),
    ['appearance', SlidersIcon, 'Look and feel', isReadOnly('appearance') ? null : t(theme.label)],
    ['connectors', ConnectorIcon, 'Connectors'],
    ['scheduled-tasks', CalendarIcon, 'Scheduled tasks'],
    ['usage-overview', GaugeIcon, 'Usage'],
  ].filter(([id]) => canOpen(id))
  return h('div', { className: 'bt-settings-page bt-ov-page', 'data-page': 'overview' }, attention, rolesSection,
    tiles.length ? h('section', { className: 'bt-ov-tiles', 'aria-label': t('Overview') }, tiles) : null,
    links.length ? h('nav', { className: 'bt-ov-links', 'aria-label': t('Settings pages') },
      links.map(([id, Icon, label, value]) => h('button', { key: id, type: 'button', className: 'bt-settings-item',
        onClick: () => onNavigate(id) }, h(Icon), h('span', { className: 'bt-settings-label' }, t(label)),
      value ? h('span', { className: 'bt-ov-chip' }, value) : null, h(ChevronRightIcon)))) : null)
}
