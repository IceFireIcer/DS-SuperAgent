import { createElement as h, useEffect, useRef, useState } from 'react'
import { instructionProblem } from '../../../src/instruction-history.ts'
import { dateLocale, t } from './i18n.js'
import { roleModelReady } from './model-readiness.js'
import { Card } from './product-card.js'
import { ROLE_IDS, roleName } from './roles.js'

const modelLabel = model => model?.provider && model.model ? `${model.provider}/${model.model}` : t('Not recorded')
const effortLabel = model => model?.effort || t('Provider default')
const skillLabel = profile => profile?.skills?.join(', ') || t('No reserved skills')
const configLabel = revision => `${t('Configuration')} v${revision}`
const timeLabel = time => new Date(time).toLocaleString(dateLocale())
const origins = { global: 'Global', workspace: 'Workspace', project: 'Project', role: 'Role', work: 'Work item' }
const reasons = {
  disabled: 'Disabled by policy', 'different-work': 'Restricted to another work item', manual: 'Select this capability for the work item',
  approval: 'Needs approval', binding: 'No matching binding', environment: 'Requires a local Worker environment',
  credential: 'No matching credential grant', budget: 'Context budget exceeded', 'tool-limit': 'Tool limit reached',
  members: 'No available bundle members', partial: 'Some bundle members are unavailable', 'on-demand': 'Available on demand',
  phase: 'Unavailable in this phase',
}

function instructionSource(profile) {
  if (typeof profile?.instructions !== 'string') return t('Not recorded')
  if (!profile.instructions.trim()) return t('Built-in instructions')
  return h('details', null, h('summary', null, t('Built-in and custom instructions')),
    h('div', { className: 'bt-role-text' }, profile.instructions))
}

function Profile({ profile }) {
  if (!profile) return t('Not configured')
  return h('div', { className: 'bt-role-values' }, h('span', null, profile.name), h('strong', null, modelLabel(profile.model)),
    h('span', null, effortLabel(profile.model)), instructionSource(profile), h('span', null, skillLabel(profile)))
}

function Use({ snapshot, use, showTime = true }) {
  // Other routes in the same receipt describe configuration, not other roles' turns.
  const version = snapshot.history?.find(entry => entry.revision === use.revision)
  const profile = version?.roles?.[use.role]
  const model = use[use.role]
  return h('details', { className: 'bt-role-use' },
    h('summary', null, `${configLabel(use.revision)} · ${modelLabel(model)}`),
    h('div', { className: 'bt-role-values' }, h('span', null, use.sessionId),
      showTime && use.createdAt != null ? h('time', null, timeLabel(use.createdAt)) : null,
      model ? h('span', null, effortLabel(model)) : null,
      profile ? instructionSource(profile) : h('span', null, t('Instructions for this version are unavailable.')),
      profile ? h('span', null, skillLabel(profile)) : null))
}

export function RoleUseHistory({ snapshot }) {
  const uses = snapshot.uses ?? []
  return h(Card, { title: t('Recent configuration uses') }, uses.length ? uses.map(use =>
    h('div', { className: 'bt-set-row bt-role-history', key: use.id },
      h('strong', null, roleName(use.role)), h(Use, { snapshot, use, showTime: false }), h('time', null, timeLabel(use.createdAt))))
    : h('p', { className: 'bt-main-status' }, t('No role turn has recorded a configuration version yet.')))
}

function capabilityLabel(item) {
  const source = item.policies?.map(policy => t(origins[policy.level] ?? policy.level)).join(' / ')
    || (item.bundleId ? t('Capability bundle') : item.binding && roleName(item.binding.role))
  const state = item.loaded && item.turnId ? t('Loaded this turn')
    : item.reason ? t(reasons[item.reason] ?? item.reason) : item.wouldLoad ? t('Loads on the next turn') : t('Available on demand')
  return [item.name, source, state].filter(Boolean).join(' · ')
}

function Capabilities({ role, skills, facts }) {
  const statuses = facts?.capabilities?.[role]
  if (!facts) return t('Loading…')
  if (!statuses) return t('Capability status unavailable')
  const visible = statuses.filter(item => item.discoverable || item.binding || item.policies?.length)
  const missing = (skills ?? []).filter(skill => !statuses.some(item => item.kind === 'skill' && item.discoverable
    && (item.id === skill || item.name === skill)))
  return h('div', { className: 'bt-role-values' },
    visible.length ? h('details', null, h('summary', null, t('{count} available in this scope', {
      count: visible.filter(item => item.discoverable).length,
    })), visible.map(item => h('div', { key: item.id }, capabilityLabel(item)))) : t('No matching capabilities'),
    missing.length ? h('span', { className: 'bt-main-health-warning' },
      t('No available skill matches {names}.', { names: missing.join(', ') })) : null)
}

// Role scopes show the library's effective policy. A Worker assignment can narrow it further.
export function useRoleFacts(instanceId, call, revision, readOnly = false) {
  const [facts, setFacts] = useState(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (readOnly || !call || !instanceId) return
    let live = true
    setFacts(null)
    const read = async (endpoint, fields) => {
      try { return await call(endpoint, { instanceId, ...fields }) }
      catch { return null }
    }
    void Promise.all([read('preset-applications', { limit: 50 }), read('capability-list'),
      ...ROLE_IDS.map(role => read('capability-resolve', { scope: { role } }))]).then(([applications, catalog, ...resolved]) => {
      if (!live) return
      const names = new Map(catalog?.items?.map(item => [item.id, item]))
      const capabilities = {}
      for (const [index, role] of ROLE_IDS.entries()) {
        const result = resolved[index]
        if (!Array.isArray(result?.statuses)) continue
        capabilities[role] = result.statuses.map(status => {
          const item = names.get(status.id) ?? result.items?.find(candidate => candidate.id === status.id)
          return { ...status, name: item?.name ?? status.id, kind: item?.definition?.kind ?? item?.kind }
        })
      }
      const applicationsAvailable = Array.isArray(applications?.items)
      setFacts({ instanceId, revision, capabilities, applications: applicationsAvailable ? applications.items : [],
        applicationsComplete: applicationsAvailable && !applications.cursor })
    })
    return () => { live = false }
  }, [call, instanceId, revision, reload, readOnly])
  if (readOnly || !call || !instanceId) return { capabilities: {}, applications: [], applicationsComplete: false }
  if (facts?.instanceId !== instanceId || facts.revision !== revision) return null
  return { ...facts, retry: () => setReload(value => value + 1) }
}

function roleSource(snapshot, role, facts) {
  const saved = snapshot.roles?.[role]
  if (!saved) return t('Not configured')
  if (snapshot.revision === 1) return t('Instance defaults')
  const versions = new Map(snapshot.history?.map(entry => [entry.revision, entry.roles?.[role]]))
  versions.set(snapshot.revision, saved)
  for (let revision = snapshot.revision; revision > 1; revision--) {
    const application = facts?.applications?.find(item => item.targetRole === role && item.revision === revision)
    if (application) return `${t('Preset')} · ${application.presetId} v${application.presetRevision}`
    const current = versions.get(revision)
    const previous = versions.get(revision - 1)
    if (!current || !previous) return t('Saved source unavailable')
    if (!sameProfile(current, previous)) {
      return facts?.applicationsComplete ? configLabel(revision) : t('Saved source unavailable')
    }
  }
  return t('Instance defaults')
}

export function RoleComparison({ binding, call, snapshot, draft, conflict, readOnly }) {
  const facts = useRoleFacts(binding?.instanceId, call, snapshot.revision, readOnly)
  return h(RoleComparisonTable, { snapshot, draft, conflict, facts })
}

export function RoleComparisonTable({ snapshot, draft, conflict, facts }) {
  const row = (title, value) => h('tr', null, h('th', { scope: 'row' }, title),
    ROLE_IDS.map(role => h('td', { key: role, 'data-role': role }, value(role))))
  const running = role => {
    if (!Array.isArray(snapshot.runningUseIds)) return t('Activity unavailable')
    const uses = snapshot.uses?.filter(use => use.role === role && snapshot.runningUseIds.includes(use.id))
    return uses?.length ? uses.map(use => h(Use, { key: use.id, snapshot, use })) : t('No running session observed')
  }
  const changed = draft && ROLE_IDS.some(role => !sameProfile(snapshot.roles[role], draft[role]))
  return h(Card, { title: t('Compare roles'), description: t('New turns use the saved configuration. Running sessions show their latest recorded use.') },
    h('table', { className: 'bt-role-table', 'aria-label': t('Compare roles') },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('Role')),
        ROLE_IDS.map(role => h('th', { key: role, scope: 'col' }, roleName(role))))),
      h('tbody', null,
        row(t('Saved source'), role => roleSource(snapshot, role, facts)),
        row(t('Next turn · v{revision}', { revision: snapshot.revision }), role => h(Profile, { profile: snapshot.roles[role] })),
        row(t('Running sessions'), running),
        row(t('Skills and tools'), role => h(Capabilities, { role, skills: snapshot.roles[role]?.skills, facts })),
        changed ? row(t('Current draft'), role => sameProfile(snapshot.roles[role], draft[role]) ? t('As saved') : h(Profile, { profile: draft[role] })) : null,
        conflict?.roles ? row(t('Latest configuration v{revision}', { revision: conflict.revision }),
          role => h(Profile, { profile: conflict.roles[role] })) : null)),
    h('div', { className: 'bt-role-footnote bt-set-hint' },
      snapshot.activityObservedAt ? h('time', null, timeLabel(snapshot.activityObservedAt)) : null,
      t('Worker access also depends on the work item and environment.'),
      facts?.retry ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: facts.retry }, t('Refresh capabilities')) : null))
}

const fields = [
  ['Name', profile => profile.name],
  ['Model', profile => modelLabel(profile.model)],
  ['Thinking effort', profile => effortLabel(profile.model)],
  ['Instructions', profile => profile.instructions || t('Built-in instructions')],
  ['Skills', skillLabel],
  ['Appearance', profile => [profile.appearance?.shape, profile.appearance?.color,
    profile.appearance?.image && t('Uploaded image')].filter(Boolean).join(' · ') || t('Default')],
]

export function sameProfile(left, right) {
  if (!left || !right) return left === right
  return left.name === right.name && left.model?.provider === right.model?.provider && left.model?.model === right.model?.model
    && left.model?.effort === right.model?.effort && left.instructions === right.instructions
    && JSON.stringify(left.skills) === JSON.stringify(right.skills) && left.appearance?.shape === right.appearance?.shape
    && left.appearance?.color === right.appearance?.color && left.appearance?.image === right.appearance?.image
}

function changeProblem(snapshot, role, profile) {
  const problem = instructionProblem(role, profile.instructions)
  if (problem) return t(problem)
  for (const id of ROLE_IDS) {
    const model = (id === role ? profile : snapshot.roles[id])?.model
    if (!roleModelReady(model, snapshot.providers ?? [])) {
      return t('Select an available model for {role} before continuing.', { role: roleName(id) })
    }
  }
}

export function RoleChangeReview({ snapshot, review, facts, blocked, busy, onCancel, onConfirm }) {
  const { role, profile, source, restore } = review
  const current = snapshot.roles[role]
  const problem = changeProblem(snapshot, role, profile)
  const heading = useRef(null)
  useEffect(() => { heading.current?.focus() }, [review])
  const changed = fields.filter(([name, read]) => !current || read(current) !== read(profile)
    || name === 'Appearance' && current.appearance?.image !== profile.appearance?.image)
  const affectsFollowers = role === 'main' && modelLabel(current?.model) !== modelLabel(profile.model)
  return h('section', { className: 'bt-role-review', 'aria-label': t('Review changes') },
    h('h3', { ref: heading, tabIndex: -1 }, `${restore ? configLabel(source) : source} → ${roleName(role)}`),
    h('p', null, t('Only {role} changes, starting with its next turn. Skill names grant no permissions.', { role: roleName(role) })),
    affectsFollowers ? h('p', { className: 'bt-main-health-warning' }, t('Auxiliary models following Main will need review.')) : null,
    changed.length ? h('table', { className: 'bt-role-table', 'aria-label': t('Review changes') },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('Profile')),
        h('th', { scope: 'col' }, configLabel(snapshot.revision)), h('th', { scope: 'col' }, t('Next turn')))),
      h('tbody', null, changed.map(([name, read]) => h('tr', { key: name }, h('th', { scope: 'row' }, t(name)),
        h('td', { className: 'bt-role-text' }, current ? read(current) : t('Not configured')),
        h('td', { className: 'bt-role-text' }, read(profile)))))) : h('p', null, t('This profile already matches the saved role.')),
    h(Capabilities, { facts, role, skills: profile.skills }),
    problem ? h('p', { role: 'alert', className: 'bt-main-error' }, problem) : null,
    h('div', { className: 'bt-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: onCancel }, t('Cancel')),
      h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm',
        disabled: busy || blocked || !changed.length || Boolean(problem), onClick: onConfirm },
      t(restore ? 'Restore role' : 'Apply preset'))))
}

export const ROLE_SETTINGS_CSS = `
.bt-role-table{width:100%;table-layout:fixed;border-collapse:collapse;text-align:left;font-size:14px;line-height:21px;color:var(--bt-ink)}
.bt-role-table :is(th,td){padding:10px 12px;vertical-align:top;overflow-wrap:anywhere;border-bottom:1px solid var(--bt-line)}
.bt-role-table th:first-child{width:18%;color:var(--bt-ink-2)}
.bt-role-table thead{background:var(--bt-sidebar)}
.bt-role-values,.bt-role-review{display:grid;gap:6px;min-width:0;overflow-wrap:anywhere}
.bt-role-text{white-space:pre-wrap;overflow-wrap:anywhere}
.bt-role-values details>div,.bt-role-use>.bt-role-values{padding:6px 0;color:var(--bt-ink-2)}
.bt-role-review{padding:12px;gap:12px;border:1px solid var(--bt-line);border-radius:12px}
.bt-role-review :is(h3,p){margin:0}
.bt-role-review .bt-actions{justify-content:flex-end;gap:8px}
.bt-role-history{display:grid;grid-template-columns:72px minmax(0,1fr) auto;align-items:baseline;gap:12px;overflow-wrap:anywhere}
.bt-role-footnote{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:10px 12px}
:is(.bt-role-table,.bt-role-history,.bt-role-review) summary{cursor:pointer}
:is(.bt-role-table,.bt-role-history,.bt-role-review) :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
`
