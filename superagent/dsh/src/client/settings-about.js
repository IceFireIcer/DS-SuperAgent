import { createElement as h, Fragment, useEffect, useState } from 'react'
import metadata from '../../../package.json' with { type: 'json' }
import { t } from './i18n.js'
import { FieldRow, SectionCard } from './product-settings-components.js'
import { ReleaseNotes } from './release-notes.js'
import { diagnosticSummary } from './settings-feedback.js'

function AboutSettings({ navigate, remote, app = globalThis.window?.dsSuperagentApp }) {
  const [versions, setVersions] = useState(null)
  useEffect(() => {
    if (remote) return
    let live = true
    setVersions(null)
    void Promise.allSettled([
      Promise.resolve().then(() => app?.diagnostics?.()),
      Promise.resolve().then(() => app?.updates?.state?.()),
    ]).then(([diagnostics, updates]) => {
      if (!live) return
      setVersions({ installed: diagnosticSummary(null, diagnostics.status === 'fulfilled' ? diagnostics.value : null).appVersion,
        available: updates.status === 'fulfilled' ? updates.value?.version : undefined })
    })
    return () => { live = false }
  }, [app, remote])
  return h(Fragment, null, h(SectionCard, { title: 'DS SuperAgent' },
    versions?.installed && h(FieldRow, { label: t('Installed version'), control: h('span', null, versions.installed) }),
    h(FieldRow, { label: t('Plugin version'), control: h('span', null, metadata.version) }),
    h(FieldRow, { label: t('Package'), control: h('span', null, metadata.name) }),
    h(FieldRow, { label: t('Author'), control: h('span', null, metadata.author) }),
    h(FieldRow, { label: t('License'), control: h('span', null, metadata.license) }),
    h(FieldRow, { label: t('Project on GitHub'), control: h('a', { href: metadata.homepage,
      target: '_blank', rel: 'noopener noreferrer' }, t('Open')) }),
    navigate ? h(FieldRow, { label: t('Updates'), control: h('button', { type: 'button', className: 'bt-soft',
      onClick: () => navigate('status') }, t('Open product status')) }) : null),
    h(ReleaseNotes, { page: 'about', currentVersion: versions?.installed, availableVersion: versions?.available,
      navigate, remote, pending: !remote && (!versions || typeof app?.diagnostics === 'function' && !versions.installed) }))
}

export const ABOUT_SETTINGS_SECTION = { render: props => h(AboutSettings, props) }
