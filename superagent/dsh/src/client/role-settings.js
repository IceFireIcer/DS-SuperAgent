import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { instructionProblem } from '../../../src/instruction-history.ts'
import { resolveRoleModels } from '../../../src/role-models.ts'
import { MAIN_LOOK } from './characters.js'
import { dateLocale, t } from './i18n.js'
import { BotMark } from './mark.js'
import { MenuSelect } from './menu-select.js'
import { roleModelReady } from './model-readiness.js'
import { Card, Row } from './product-card.js'
import { RoleInstructions } from './role-instructions.js'
import { ROLE_IDS, roleName } from './roles.js'

const modelLabel = model => model?.provider && model.model ? `${model.provider}/${model.model}` : t('Not recorded')
const effortLabel = model => model?.effort || t('Provider default')
const sourceLabel = profile => t(profile?.modelSource === 'main' ? 'Follow Main' : 'Independent')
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

export function RoleConfiguration({ snapshot, use }) {
  // Other routes in the same receipt describe configuration, not other roles' turns.
  const version = snapshot.history?.find(entry => entry.revision === use.revision)
  const profile = version?.roles?.[use.role]
  const model = use[use.role]
  return h('details', { className: 'bt-role-use' },
    h('summary', null, `${configLabel(use.revision)} · ${modelLabel(model)}`),
    h('div', { className: 'bt-role-values' },
      use.createdAt != null ? h('time', null, timeLabel(use.createdAt)) : null,
      model ? h('span', null, effortLabel(model)) : null,
      profile ? instructionSource(profile) : h('span', null, t('Instructions for this version are unavailable.')),
      profile ? h('span', null, skillLabel(profile)) : null))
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
    // Changing Main also updates a follower's effective route in the history.
    const prior = previous.modelSource === 'main'
      ? { ...previous, model: { ...current.model, effort: previous.model.effort } } : previous
    if (!sameProfile(current, prior)) {
      return facts?.applicationsComplete ? configLabel(revision) : t('Saved source unavailable')
    }
  }
  return t('Instance defaults')
}

function runningSessions(snapshot, role) {
  if (!Array.isArray(snapshot.runningUseIds)) return t('Activity unavailable')
  const uses = snapshot.uses?.filter(use => use.role === role && snapshot.runningUseIds.includes(use.id))
  return uses?.length ? uses.map(use => h(RoleConfiguration, { key: use.id, snapshot, use })) : t('No running session observed')
}

function RoleEditor({ role, snapshot, profile, mainModel, facts, modelOptions, efforts, saving, mainModelField,
  updateModel, updateEffort, updateRole, problem }) {
  const id = useId()
  const card = useRef(null)
  const label = roleName(role)
  const saved = snapshot.roles[role]
  const main = role === 'main'
  const follows = !main && profile.modelSource === 'main'
  const ref = modelLabel(profile.model)
  const current = modelOptions.find(option => option.value === ref && !option.disabled)
  const options = main ? [] : [{ value: 'main', label: t('Follow Main'), detail: modelLabel(mainModel) }]
  if (!current && !follows) options.push({ value: ref, label: t('Unavailable'), detail: ref, disabled: true })
  const levels = efforts[ref]?.efforts ?? []
  const appearance = profile.appearance
  const bot = { id: role, avatar: appearance, color: appearance?.color ?? (role === 'router' ? 'cyan' : undefined) }
  const invalidModel = problem?.field === 'model'
  const invalidEffort = problem?.field === 'effort'
  useEffect(() => {
    if (!problem || saving) return
    const field = card.current?.querySelector('[aria-invalid=true]')
    const section = field?.closest('details')
    if (section) section.open = true
    field?.focus()
  }, [problem, saving])
  return h('div', { ref: card, className: 'bt-role-editor', 'data-role': role, role: 'group', 'aria-label': label },
    h(Card, { title: h('span', { className: 'bt-role-editor-title' },
      h(BotMark, { bot, look: main && !appearance ? MAIN_LOOK : undefined, size: 28 }), label) },
    h(Row, { label: t('Model'), stack: true },
      h(MenuSelect, { className: 'bt-main-settings-select', label: t('{role} model', { role: label }),
        value: follows ? 'main' : ref, options: [...options, ...modelOptions], ref: main ? mainModelField : undefined,
        minWidth: 320, disabled: saving || main && !modelOptions.some(option => !option.disabled),
        'aria-invalid': invalidModel || undefined, 'aria-describedby': invalidModel ? id : id + '-route',
        title: follows ? t('Follow Main') + ' · ' + ref : current?.title ?? ref,
        onChange: next => { void updateModel(role, next) } })),
    h('div', { className: 'bt-role-route bt-ps-hint', id: id + '-route', title: ref },
      follows && current ? current.label + ' · ' + current.group : current?.group ?? ref),
    invalidModel ? h('p', { id, className: 'bt-main-error', role: 'alert' },
      main ? t('Select an available model for {role} before continuing.', { role: label }) : t('Select a model or follow Main.')) : null,
    levels.length || invalidEffort ? h(Row, { label: t('Thinking effort'), stack: true },
      h(MenuSelect, { className: 'bt-main-settings-select', label: t('{role} thinking effort', { role: label }),
        value: profile.model.effort ?? '', placeholder: invalidEffort ? t('Unavailable') : t('Provider default'),
        disabled: saving, onChange: next => updateEffort(role, next),
        'aria-invalid': invalidEffort || undefined, 'aria-describedby': invalidEffort ? id : undefined,
        options: [{ value: '', label: t('Provider default') }, ...levels.map(item => ({
          value: item.id, label: item.name || item.id, detail: item.description,
        }))] })) : null,
    invalidEffort ? h('p', { id, className: 'bt-main-error', role: 'alert' }, t('Select a supported thinking effort.')) : null,
    h('details', { className: 'bt-role-expand' },
      h('summary', { 'aria-label': t('{role} instructions', { role: label }) + ' · ' + t('Edit') }, t('Instructions')),
      h(RoleInstructions, { role, label, value: profile.instructions, history: snapshot.history,
        revision: snapshot.revision, disabled: saving, onChange: instructions => updateRole(role, { instructions }) })),
    h('details', { className: 'bt-role-expand' },
      h('summary', { 'aria-label': t('{role} details', { role: label }) }, t('Details')),
      h('div', { className: 'bt-role-values' },
        h('strong', null, configLabel(snapshot.revision)),
        h('span', null, t('Saved source'), ' · ', roleSource(snapshot, role, facts)),
        main ? null : h('span', null, t('Model source'), ' · ', sourceLabel(saved)),
        h('span', null, t('Effective model'), ' · ', modelLabel(saved?.model)),
        h('span', null, effortLabel(saved?.model)),
        h('strong', null, t('Running sessions')), runningSessions(snapshot, role),
        h('strong', null, t('Skills and tools')), h('span', null, skillLabel(saved)),
        h(Capabilities, { role, skills: saved?.skills, facts }),
        role === 'worker' ? h('span', { className: 'bt-set-hint' }, t('Worker access also depends on the work item and environment.')) : null,
        facts?.retry ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: facts.retry }, t('Refresh capabilities')) : null))
    ))
}

export function RoleEditors({ binding, call, snapshot, draft, problem, ...controls }) {
  const facts = useRoleFacts(binding.instanceId, call, snapshot.revision)
  return h('div', { className: 'bt-role-editors' }, h('div', { className: 'bt-role-grid' },
    ROLE_IDS.map(role => draft[role] && h(RoleEditor, { key: role, role, snapshot, facts, profile: draft[role],
      mainModel: draft.main?.model, problem: problem?.role === role ? problem : null, ...controls }))))
}

const fields = [
  ['Name', profile => profile.name],
  ['Model source', sourceLabel],
  ['Model', profile => modelLabel(profile.model)],
  ['Thinking effort', profile => effortLabel(profile.model)],
  ['Instructions', profile => profile.instructions || t('Built-in instructions')],
  ['Skills', skillLabel],
  ['Preset appearance', profile => [profile.appearance?.shape, profile.appearance?.color,
    profile.appearance?.image && t('Uploaded image')].filter(Boolean).join(' · ') || t('Default')],
]

export function sameProfile(left, right) {
  if (!left || !right) return left === right
  return left.name === right.name && (left.modelSource ?? 'custom') === (right.modelSource ?? 'custom')
    && left.model?.provider === right.model?.provider && left.model?.model === right.model?.model
    && left.model?.effort === right.model?.effort && left.instructions === right.instructions
    && JSON.stringify(left.skills) === JSON.stringify(right.skills) && left.appearance?.shape === right.appearance?.shape
    && left.appearance?.color === right.appearance?.color && left.appearance?.image === right.appearance?.image
}

function changeProblem(snapshot, role, roles) {
  const problem = instructionProblem(role, roles[role].instructions)
  if (problem) return t(problem)
  for (const id of ROLE_IDS) {
    if (!roleModelReady(roles[id]?.model, snapshot.providers ?? [])) {
      return t('Select an available model for {role} before continuing.', { role: roleName(id) })
    }
  }
}

export function RoleChangeReview({ snapshot, review, facts, blocked, busy, onCancel, onConfirm }) {
  const { role, source, restore } = review
  const roles = resolveRoleModels({ ...snapshot.roles, [role]: review.profile })
  const profile = roles[role]
  const current = snapshot.roles[role]
  const problem = changeProblem(snapshot, role, roles)
  const heading = useRef(null)
  useEffect(() => { heading.current?.focus() }, [review])
  const changed = fields.filter(([name, read]) => !current || read(current) !== read(profile)
    || name === 'Preset appearance' && current.appearance?.image !== profile.appearance?.image)
  const affectsFollowers = role === 'main' && modelLabel(current?.model) !== modelLabel(profile.model)
  return h('section', { className: 'bt-role-review', 'aria-label': t('Review changes') },
    h('h3', { ref: heading, tabIndex: -1 }, `${restore ? configLabel(source) : source} → ${roleName(role)}`),
    h('p', null, affectsFollowers && [snapshot.roles.router, snapshot.roles.worker].some(item => item?.modelSource === 'main')
      ? t('Following roles will use this model.') : t('Only {role} changes, starting with its next turn. Skill names grant no permissions.', { role: roleName(role) })),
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
.bt-role-editors{container:role-editors / inline-size;min-width:0}
.bt-role-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:start;gap:16px}
@container role-editors (width < 744px){.bt-role-grid{grid-template-columns:minmax(0,1fr)}}
.bt-role-editor{min-width:0;overflow-wrap:anywhere}
.bt-role-editor-title{display:flex;align-items:center;gap:8px}
.bt-role-editor .bt-ps-card>.bt-role-route{padding:0 16px 12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:-6px}
.bt-role-editor .bt-role-expand{border-top:1px solid var(--bt-line);font-size:var(--bt-font-body)}
.bt-role-editor .bt-ps-card>.bt-role-expand{padding:0 16px}
.bt-role-editor summary{cursor:pointer;line-height:20px;padding:10px 0;font-weight:500}
.bt-role-expand>.bt-role-values,.bt-role-expand>.bt-role-instructions{padding-bottom:12px}
.bt-role-editor .bt-role-values{font-size:var(--bt-ps-caption);line-height:16px}
.bt-role-editor .bt-role-values strong{margin-top:4px}
.bt-role-editor .bt-main-error{padding-top:0}
.bt-role-editor .bt-role-use summary{padding:4px 0}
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
:is(.bt-role-table,.bt-role-review) summary{cursor:pointer}
:is(.bt-role-table,.bt-role-review) :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
`
