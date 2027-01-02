import { createElement as h, useContext } from 'react'
import metadata from '../../../package.json' with { type: 'json' }
import { t } from './i18n.js'
import { SearchIcon } from './icons.js'
import { SettingsSectionContext, settingsSectionAvailable } from './settings-sections.js'

const highlights = [
  { id: 'search', title: 'Settings search', action: 'Try settings search',
    description: 'Search by task or control name and jump straight to the setting.' },
  { id: 'usage', title: 'Daily usage grid', action: 'Try daily usage',
    description: 'Select a square or use the arrow keys to review token usage for a UTC day.' },
]

function Preview({ id }) {
  if (id === 'search') return h('div', { className: 'bt-note-search', 'aria-hidden': true },
    h(SearchIcon), h('span', null, t('Search settings')))
  if (id === 'usage') return h('div', { className: 'bt-note-usage', 'aria-hidden': true },
    [...'212011031140030241431303041204123022404222'].map((level, index) =>
      h('i', { key: index, style: { opacity: 0.1 + level * 0.2 } })))
  return null
}

export function ReleaseNotes({ currentVersion, availableVersion, remote, navigate, pending, page = 'status' }) {
  const workspace = useContext(SettingsSectionContext)
  const installed = currentVersion ?? metadata.version
  const current = installed === metadata.version
  const canTry = id => {
    if (pending || !current || !navigate || remote || !workspace || workspace.readOnly) return false
    if (id === 'search') return typeof workspace.openSearch === 'function'
    const usage = workspace.sections['usage-overview']
    return id === 'usage' && !usage?.readOnly && settingsSectionAvailable(usage) && (!usage.status || usage.status === 'ready')
  }
  const tryNote = (id, trigger) => {
    if (!trigger.isConnected || !canTry(id)) return
    if (id === 'search') workspace.openSearch(trigger)
    else navigate('usage-overview', { trigger, control: 'usage-grid', fromPalette: true,
      returnTo: { page, control: 'release-usage' } })
  }
  const update = typeof availableVersion === 'string' && availableVersion !== installed && availableVersion.length <= 64
    && /^[0-9]+[.][0-9]+[.][0-9]+(?:-[a-zA-Z0-9.-]+)?$/u.test(availableVersion)
  return h('section', { 'data-release-notes': true, className: 'bt-release-notes', 'aria-label': t("What's new") },
    h('h3', null, t("What's new"), ' · ', t(currentVersion ? 'Installed version' : 'Plugin version'), ' ', installed,
      installed.includes('-') && ' · ' + t('Pre-release')),
    update && h('p', null, t(availableVersion.includes('-') ? 'Pre-release' : 'Available version'), ' · ', availableVersion),
    !current && h('p', null, t('The installed app and plugin versions differ. These notes cover plugin {version}.', { version: metadata.version })),
    highlights.map(({ id, title, action, description }) => h('article', { key: id, tabIndex: -1,
      'aria-label': t(title), 'data-settings-target': 'release-' + id },
    h(Preview, { id }), h('div', null, h('strong', null, t(title)), h('p', null, t(description))),
    canTry(id) && h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
      onClick: event => tryNote(id, event.currentTarget) }, t(action)))),
    h('details', null, h('summary', null, t('Previous releases')),
      h('p', null, '1.0.0 · ', t('Desktop packages and the plugin follow the same release version.'))))
}

export const RELEASE_NOTES_CSS = `
.bt-release-notes{container:release-notes / inline-size;min-width:0;display:grid;gap:12px;overflow-wrap:anywhere}
.bt-ps-section+.bt-release-notes{margin-top:var(--bt-ps-gap)}
.bt-release-notes :is(h3,p){margin:0}
.bt-release-notes h3{font-size:var(--bt-font-heading);line-height:1.5}
.bt-release-notes p{color:var(--bt-ink-2);font-size:var(--bt-ps-small);line-height:1.5}
.bt-release-notes article{display:grid;grid-template-columns:124px minmax(0,1fr) auto;align-items:center;gap:16px;padding:14px 16px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-card);background:var(--bt-surface-raised)}
.bt-release-notes article:focus{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-release-notes article strong{font-size:var(--bt-font-body)}
.bt-release-notes article p{margin-top:4px}
.bt-release-notes summary{font-size:var(--bt-ps-small);color:var(--bt-accent-text);cursor:pointer}
.bt-release-notes summary+p{margin-top:8px}
.bt-note-search{display:flex;align-items:center;gap:6px;color:var(--bt-ink-2);font-size:var(--bt-ps-caption);border-radius:var(--bt-radius-input);padding:8px;background:var(--bt-surface-soft)}
.bt-note-search svg{flex:none;width:15px;height:15px}
.bt-note-usage{display:grid;justify-content:center;grid-template-rows:repeat(7,7px);grid-auto-flow:column;grid-auto-columns:7px;gap:2px}
.bt-note-usage i{border-radius:var(--bt-radius-hairline);background:var(--bt-accent-text)}
@container release-notes (width < 560px){
  .bt-release-notes article{grid-template-columns:84px minmax(0,1fr);gap:8px 12px}
  .bt-release-notes article button{grid-column:2;justify-self:start}
}
`
