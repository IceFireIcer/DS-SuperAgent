import { createElement as h, useEffect, useState } from 'react'
import { t } from './i18n.js'
import { EmptyState, FieldRow, SectionCard, StatusChip } from './product-settings-components.js'
import { SettingsSectionState } from './settings-sections.js'
import { CopyText } from './copy-text.js'

const phaseLabels = {
  active: 'Active', pending: 'Pending', loading: 'Loading…', failed: 'Failed', unloading: 'Unloading',
}

export function BuiltinPluginSettings(props) {
  return props.readOnly ? h(SettingsSectionState) : h(PluginInventory, { ...props, key: props.binding.instanceId })
}

function PluginInventory({ binding, call }) {
  const [inventory, setInventory] = useState({ status: 'loading' })
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setInventory({ status: 'loading' })
    void call('builtin-plugins', { instanceId: binding.instanceId }, controller.signal).then(
      ({ entries }) => { if (!controller.signal.aborted) setInventory({ status: 'ready', entries }) },
      () => { if (!controller.signal.aborted) setInventory({ status: 'unavailable' }) },
    )
    return () => controller.abort()
  }, [binding.instanceId, call, retry])
  if (inventory.status === 'loading') return h(SettingsSectionState, { status: 'loading' })
  if (inventory.status !== 'ready') return h(EmptyState, { title: t('This setting is unavailable here.'),
    action: h('button', { type: 'button', className: 'bt-soft', onClick: () => setRetry(value => value + 1) }, t('Retry')) })
  if (!inventory.entries.length) return h(EmptyState, { title: t('No built-in plugins are listed.') })
  return h(SectionCard, null, inventory.entries.map(entry => {
    const approval = typeof entry.approved === 'boolean' ? t(entry.approved ? 'Approved' : 'Needs approval') : t('Not reported')
    const scope = typeof entry.scope === 'string' && entry.scope ? entry.scope : t('Not reported')
    return h(FieldRow, { key: entry.id, label: entry.name,
      hint: t('Approval · {approval} / Scope · {scope}', { approval, scope }),
      control: h('div', { className: 'bt-ps-actions bt-plugin-state' },
        h(StatusChip, { tone: entry.enabled && entry.phase === 'active' ? 'success' : 'neutral' },
          t(entry.enabled ? phaseLabels[entry.phase] ?? 'Inactive' : 'Disabled')),
        h('details', null, h('summary', null, t('Plugin ID')), h('code', null, entry.id), h(CopyText, { text: entry.id }))) })
  }))
}
