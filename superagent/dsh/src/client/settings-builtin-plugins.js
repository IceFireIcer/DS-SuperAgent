import { createElement as h, useEffect, useState } from 'react'
import { t } from './i18n.js'
import { EmptyState } from './product-settings-components.js'
import { SettingsSectionState } from './settings-sections.js'

// Mount only after the settings shell has resolved any unsaved changes.
export function BuiltinPluginSettings({ openList }) {
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    if (!openList()) setUnavailable(true)
  }, [openList])
  if (!unavailable) return h(SettingsSectionState, { status: 'loading' })
  return h(EmptyState, { title: t('This setting is unavailable here.'),
    action: h('button', { type: 'button', className: 'bt-soft', onClick: openList }, t('Retry')) })
}
