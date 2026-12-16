import { Component, createContext, createElement as h, useContext } from 'react'
import { t } from './i18n.js'
import { DetailList } from './product-settings-components.js'
import { roleName } from './roles.js'
import { SETTINGS_SECTIONS } from './settings-navigation.js'

export const SETTINGS_SECTION_SLOT = 'settings.section'
export const SettingsSectionContext = createContext(null)

const statusCopy = new Map([
  ['loading', 'Loading settings…'],
  ['unavailable', 'This setting is unavailable here.'],
  ['error', 'Could not load this setting.'],
])

export function SettingsSectionState({ status = 'unavailable', message }) {
  return h('p', {
    role: status === 'error' ? 'alert' : 'status',
    className: status === 'error' ? 'bt-main-error' : 'bt-main-status',
  }, t(statusCopy.get(status) ?? statusCopy.get('unavailable')),
  typeof message === 'string' && message ? ` ${message}` : null)
}

export function SettingsGuidance({ id, overview }) {
  switch (id) {
    case 'general':
      return h('p', { className: 'bt-ps-description' }, t('Choose a folder for new work. You can override it for one request.'))
    case 'appearance':
      return h('p', { className: 'bt-ps-description' }, t('Appearance changes take effect immediately.'))
    case 'providers':
      return overview?.needsModel ? h('p', { className: 'bt-ps-description' }, t('Add a provider to make its models available for selection.')) : null
    case 'roles': {
      const saved = overview?.roles?.filter(role => role.model) ?? []
      return h('div', { className: 'bt-set-effective' },
        h('p', { className: 'bt-ps-description' }, t('Saved models and instructions apply on the next turn. Thinking effort follows the provider default unless you override it.')),
        saved.length ? h('details', null, h('summary', null, t('Saved role models')),
          h(DetailList, { items: saved.map(role => ({ label: roleName(role.id), value: role.model, mono: true })) })) : null)
    }
    case 'capabilities':
      return h('p', { className: 'bt-ps-description' }, t('Choose a tool to review its approval and where it can run.'))
    case 'workspaces':
      return h('p', { className: 'bt-ps-description' }, t('Link folders and sources to projects. New work uses the workspace default project unless you select another.'))
    case 'operation-policy':
      return h('p', { className: 'bt-ps-description' }, t('Review the resource and action before granting access. Rules are checked again before each operation.'))
    case 'usage-budgets':
      return h('p', { className: 'bt-ps-description' }, t('New limits apply to the next request. Calls already in progress still count toward usage.'))
    default: return null
  }
}

class SettingsSectionBoundary extends Component {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? h(SettingsSectionState, { status: 'error' }) : this.props.children
  }
}

export function settingsSectionAvailable(section, readOnly = false) {
  if (!section || section.status === 'unavailable') return false
  if (readOnly || section.readOnly) return typeof section.renderReadOnly === 'function'
  return typeof section.render === 'function' || section.status === 'loading' || section.status === 'error'
}

function SettingsSectionContent({ section, close, navigate, readOnly }) {
  if (!settingsSectionAvailable(section, readOnly)) return h(SettingsSectionState)
  if (section.status !== undefined && section.status !== 'ready') {
    return h(SettingsSectionState, { status: section.status, message: readOnly || section.readOnly ? undefined : section.message })
  }
  const render = readOnly || section.readOnly ? section.renderReadOnly : section.render
  return render({ close, navigate }) ?? h(SettingsSectionState)
}

export function SettingsSectionOutlet({ id, section, renderSlot, close, navigate, readOnly }) {
  if (!settingsSectionAvailable(section, readOnly)) return h(SettingsSectionState)
  const mode = readOnly || section.readOnly ? 'read-only' : 'editable'
  return h(SettingsSectionBoundary, { key: `${id}:${mode}` }, renderSlot
    ? h(SettingsSlotContent, { id, renderSlot, close })
    : h(SettingsSectionContent, { section, close, navigate, readOnly }))
}

function SettingsSlotContent({ id, renderSlot, close }) {
  return renderSlot(SETTINGS_SECTION_SLOT, { close }, { only: productSettingsSlotId(id), fallback: h(SettingsSectionState) })
}

const productSettingsSlotId = id => `superagent-${id}`

export function installSettingsSections(slots) {
  return slots.inject(SETTINGS_SECTION_SLOT, () => {
    const disposers = SETTINGS_SECTIONS.map(({ id, label }, order) => slots.register({
      name: SETTINGS_SECTION_SLOT, id: productSettingsSlotId(id), order, label: () => t(label),
    }, function ProductSettingsSection({ close }) {
      const context = useContext(SettingsSectionContext)
      const section = context?.sections && Object.hasOwn(context.sections, id) ? context.sections[id] : undefined
      return h(SettingsSectionContent, { section, close, navigate: context?.navigate, readOnly: context?.readOnly })
    }))
    return () => { for (const dispose of disposers.reverse()) dispose() }
  })
}
