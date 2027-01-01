import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { instructionProblem } from '../../../src/instruction-history.ts'
import { resolveRoleModels } from '../../../src/role-models.ts'
import { MAIN_LOOK } from './characters.js'
import { dateLocale, t } from './i18n.js'
import { ChevronDownIcon } from './icons.js'
import { BotMark } from './mark.js'
import { MenuSelect } from './menu-select.js'
import { roleModelReady } from './model-readiness.js'
import { Card, Row } from './product-card.js'
import { StatusChip } from './product-settings-components.js'
import { RoleInstructions } from './role-instructions.js'
import { ROLE_IDS, roleName } from './roles.js'

const effortNames = new Set(['Off', 'Low', 'High', 'Max'])
const effortDescriptions = new Set([
  'Use for simple tasks that do not need reasoning.',
  'Prefer for routine or latency-sensitive tasks.',
  'The default balance for most tasks.',
  'Reserve for the hardest quality-first tasks.',
])

function effortOption({ id, name, description }) {
  return {
    value: id,
    label: effortNames.has(name) ? t(name) : name || id,
    detail: effortDescriptions.has(description) ? t(description) : description,
  }
}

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

function Capabilities({ instanceId, call, role, skills }) {
  const [statuses, setStatuses] = useState(null)
  useEffect(() => {
    let live = true
    async function load() {
      try {
        const [catalog, result] = await Promise.all([
          call('capability-list', { instanceId }), call('capability-resolve', { instanceId, scope: { role } }),
        ])
        if (!live) return
        const items = new Map(catalog.items.map(item => [item.id, item]))
        setStatuses(result.statuses.map(status => {
          const item = items.get(status.id) ?? result.items?.find(candidate => candidate.id === status.id)
          return { ...status, name: item?.name ?? status.id, kind: item?.definition?.kind ?? item?.kind }
        }))
      } catch {
        if (live) setStatuses(undefined)
      }
    }
    void load()
    return () => { live = false }
  }, [call, instanceId, role])
  if (statuses === null) return t('Loading…')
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

function RoleEditor({ role, snapshot, profile, mainModel, modelOptions, efforts, saving, mainModelField,
  updateModel, updateEffort, updateRole, problem }) {
  const id = useId()
  const card = useRef(null)
  const label = roleName(role)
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
        'data-settings-target': role + '-model',
        value: follows ? 'main' : ref, options: [...options, ...modelOptions], ref: main ? mainModelField : undefined,
        minWidth: 320, disabled: saving || main && !modelOptions.some(option => !option.disabled),
        'aria-invalid': invalidModel || undefined, 'aria-describedby': invalidModel ? id : id + '-route',
        title: follows ? t('Follow Main') + ' · ' + ref : current?.title ?? ref,
        onChange: next => { void updateModel(role, next) } })),
    h('div', { className: 'bt-role-route bt-ps-hint', id: id + '-route', title: ref },
      !current ? ref : follows ? current.label + ' · ' + current.group : h(StatusChip, null, current.group)),
    invalidModel ? h('p', { id, className: 'bt-main-error', role: 'alert' },
      main ? t('Select an available model for {role} before continuing.', { role: label }) : t('Select a model or follow Main.')) : null,
    levels.length || invalidEffort ? h(Row, { label: t('Thinking effort'), stack: true },
      h(MenuSelect, { className: 'bt-main-settings-select', label: t('{role} thinking effort', { role: label }),
        value: profile.model.effort ?? '', placeholder: invalidEffort ? t('Unavailable') : t('Provider default'),
        disabled: saving, onChange: next => updateEffort(role, next),
        'aria-invalid': invalidEffort || undefined, 'aria-describedby': invalidEffort ? id : undefined,
        options: [{ value: '', label: t('Provider default') }, ...levels.map(effortOption)] })) : null,
    invalidEffort ? h('p', { id, className: 'bt-main-error', role: 'alert' }, t('Select a supported thinking effort.')) : null,
    h('details', { className: 'bt-role-expand' },
      h('summary', { 'aria-label': t('{role} instructions', { role: label }) + ' · ' + t('Edit') }, t('Instructions')),
      h(RoleInstructions, { role, label, value: profile.instructions, history: snapshot.history,
        revision: snapshot.revision, disabled: saving, onChange: instructions => updateRole(role, { instructions }) }))
    ))
}

function ModelImpact({ base, draft }) {
  const before = resolveRoleModels(base)
  const after = resolveRoleModels(draft)
  const changed = role => before[role]?.modelSource !== after[role]?.modelSource
    || before[role]?.model?.provider !== after[role]?.model?.provider
    || before[role]?.model?.model !== after[role]?.model?.model
  if (!ROLE_IDS.some(changed)) return null
  const route = (role, profile) => h('td', null, modelLabel(profile?.model),
    role !== 'main' && profile && h('span', { className: 'bt-ps-hint' }, sourceLabel(profile)))
  return h('table', { className: 'bt-role-table bt-model-impact', 'aria-label': t('Model changes') },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('Model changes')),
      h('th', { scope: 'col' }, t('Saved configuration')), h('th', { scope: 'col' }, t('Current draft')))),
    h('tbody', null, ROLE_IDS.map(role => {
      const affected = changed(role)
      return h('tr', { key: role, 'data-changed': affected || undefined },
        h('th', { scope: 'row' }, roleName(role), !affected && h('span', { className: 'bt-ps-hint' }, t('Unchanged'))),
        route(role, before[role]), route(role, after[role]))
    })))
}

const engineNames = { dsh: 'DSH', 'dsh-sdk': 'DSH SDK', 'claude-code': 'Claude Code', codex: 'Codex', pi: 'Pi' }
const engineBlockers = {
  PACKAGE_UNAVAILABLE: 'Package information unavailable', PROVIDER_UNAVAILABLE: 'Execution service unavailable',
  DELEGATION_DISABLED: 'Delegation disabled', UNVERIFIED_PLATFORM: 'Unverified platform',
  UNVERIFIED_API_VERSION: 'Unverified package or API version', AGENT_RUNTIME_UNAVAILABLE: 'Agent runtime unavailable',
  TOOL_SCOPE_UNAVAILABLE: 'Tool and path limits unavailable', USAGE_UNAVAILABLE: 'Usage and budget tracking unavailable',
  DEPTH_SCOPE_UNAVAILABLE: 'Delegation depth limit unavailable', WORKER_LIFECYCLE_UNAVAILABLE: 'Worker lifecycle unsupported',
}

function Admission({ value }) {
  if (value?.status === 'available') return h(StatusChip, { tone: 'success' }, t('Available'))
  if (value?.status !== 'blocked') return t('Unknown')
  const reasons = Array.isArray(value.blockers) ? value.blockers.filter(item => typeof item?.code === 'string') : []
  if (!reasons.length) return t('Blocked')
  return h('details', null, h('summary', null, t('Blocked')),
    h('ul', { className: 'bt-ps-hint' }, reasons.map(({ code }) =>
      h('li', { key: code }, Object.hasOwn(engineBlockers, code) ? t(engineBlockers[code]) : code))))
}

function EngineList({ instanceId, call }) {
  const [engines, setEngines] = useState(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const result = await call('worker-engine-status', { instanceId }, controller.signal)
        if (controller.signal.aborted) return
        const valid = Array.isArray(result?.engines) && result.engines.every(item => typeof item?.engine === 'string')
        setEngines(valid ? result.engines : undefined)
      } catch (error) {
        if (!controller.signal.aborted) setEngines(error?.code === 'SOURCE_NOT_AUTHORIZED' ? 'denied' : undefined)
      }
    }
    void load()
    return () => controller.abort()
  }, [instanceId, call, attempt])
  if (engines === null) return h('span', { role: 'status' }, t('Loading…'))
  if (engines === 'denied') return h('span', { role: 'alert' }, t('Access denied.'))
  if (!engines) return h('div', { className: 'bt-ps-actions' }, h('span', { role: 'alert' }, t('Capability status unavailable')),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
      onClick: () => { setEngines(null); setAttempt(attempt + 1) } }, t('Retry')))
  if (!engines.length) return h('span', { role: 'status' }, t('No engines reported by this Host.'))
  return h('table', { className: 'bt-role-table bt-engine-status', 'aria-label': t('Agent engine status') },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('Agent engine')),
      h('th', { scope: 'col' }, t('Delegation')), h('th', { scope: 'col' }, t('Independent Worker')))),
    h('tbody', null, engines.map(({ engine, version, registered, delegation, worker }) => h('tr', { key: engine },
      h('th', { scope: 'row' }, Object.hasOwn(engineNames, engine) ? engineNames[engine] : engine,
        h('span', { className: 'bt-ps-hint' }, [registered === true ? t('Registered') : registered === false ? t('Not registered') : t('Unknown'),
          version].filter(Boolean).join(' · '))),
      h('td', null, h(Admission, { value: delegation })), h('td', null, h(Admission, { value: worker }))))))
}

function AgentEngines({ instanceId, call }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return h('div', { className: 'bt-agent-engines' },
    h('button', { type: 'button', className: 'bt-set-row', 'data-settings-target': 'agent-engines', 'aria-expanded': open, 'aria-controls': id,
      onClick: () => setOpen(!open) }, t('Agent engine status'), h(ChevronDownIcon)),
    h('div', { id, hidden: !open }, open && h(EngineList, { instanceId, call })))
}

export function RoleEditors({ snapshot, base = snapshot.roles, draft, problem, instanceId, call, remote, ...controls }) {
  return h('div', { className: 'bt-role-editors' },
    h('div', { className: 'bt-role-grid' }, ROLE_IDS.map(role => draft[role] && h(RoleEditor, {
      key: role, role, snapshot, profile: draft[role], mainModel: draft.main?.model,
      problem: problem?.role === role ? problem : null, ...controls }))),
    base && h(ModelImpact, { base, draft }),
    !remote && instanceId && call && h(AgentEngines, { key: instanceId, instanceId, call }))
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

export function RoleChangeReview({ snapshot, review, instanceId, call, blocked, busy, onCancel, onConfirm }) {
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
    h(Capabilities, { key: [instanceId, role, snapshot.revision].join(':'), instanceId, call, role, skills: profile.skills }),
    problem ? h('p', { role: 'alert', className: 'bt-main-error' }, problem) : null,
    h('div', { className: 'bt-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: onCancel }, t('Cancel')),
      h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm',
        disabled: busy || blocked || !changed.length || Boolean(problem), onClick: onConfirm },
      t(restore ? 'Restore role' : 'Apply preset'))))
}

export const ROLE_SETTINGS_CSS = `
.bt-role-editors{container:role-editors / inline-size;display:grid;grid-template-columns:minmax(0,1fr);gap:var(--bt-ps-gap);min-width:0}
.bt-role-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:start;gap:16px}
@container role-editors (width < 744px){.bt-role-grid{grid-template-columns:minmax(0,1fr)}}
.bt-role-editor{min-width:0;overflow-wrap:anywhere;--bt-ps-inset:12px}
.bt-role-editor .bt-ps-card{box-shadow:none}
.bt-role-editor .bt-ps-card:focus-within{border-color:var(--bt-control-edge)}
.bt-role-editor-title{display:flex;align-items:center;gap:8px}
.bt-role-editor .bt-ps-card>.bt-role-route{padding:0 var(--bt-ps-inset) 12px;margin-top:-4px;border-top:0;min-width:0;overflow-wrap:anywhere}
.bt-role-route .bt-ps-chip{justify-content:center;text-align:center}
/* Share row heights across the three cards when a provider name or route wraps. */
@container role-editors (width >= 744px){
  .bt-role-grid{row-gap:0;grid-template-rows:repeat(7,auto) 1fr}
  .bt-role-editor,.bt-role-editor>.bt-ps-section,.bt-role-editor .bt-ps-card{
    display:grid;grid-template-rows:subgrid;grid-template-columns:minmax(0,1fr);row-gap:0;align-self:stretch
  }
  .bt-role-editor,.bt-role-editor>.bt-ps-section{grid-row:span 8}
  .bt-role-editor>.bt-ps-section>h3{padding-bottom:8px}
  .bt-role-editor .bt-ps-card{grid-row:span 6}
  .bt-role-editor .bt-ps-card:has(.bt-role-expand[open]){grid-row:span 7}
  .bt-role-editor .bt-role-route~.bt-set-row{grid-row:4}
  .bt-role-editor .bt-role-route~.bt-set-row+.bt-main-error{grid-row:5}
  .bt-role-editor .bt-role-expand{grid-row:6/-1}
}
.bt-role-editor .bt-role-expand{border-top:1px solid var(--bt-line);font-size:var(--bt-font-body)}
.bt-role-editor .bt-ps-card>.bt-role-expand{padding:0 var(--bt-ps-inset)}
.bt-role-editor summary{cursor:pointer;line-height:20px;padding:10px 0;font-weight:500}
.bt-role-expand>.bt-role-instructions{padding-bottom:12px}
.bt-role-editor .bt-main-error{padding-top:0}
.bt-role-table{width:100%;table-layout:fixed;border-collapse:collapse;text-align:left;font-size:14px;line-height:21px;color:var(--bt-ink)}
.bt-role-table :is(th,td){padding:10px 12px;vertical-align:top;overflow-wrap:anywhere;border-bottom:1px solid var(--bt-line)}
.bt-role-table th:first-child{width:18%;color:var(--bt-ink-2)}
.bt-role-table thead{background:var(--bt-sidebar)}
.bt-role-editors .bt-role-table thead{background:none;color:var(--bt-ink-2);font-size:var(--bt-ps-small)}
.bt-role-editors .bt-role-table :is(th,td){padding:8px 8px 8px 0;vertical-align:middle}
.bt-role-editors .bt-role-table th{font-weight:500}
.bt-role-editors .bt-role-table .bt-ps-hint{display:block;font-weight:400;font-size:var(--bt-ps-caption)}
.bt-role-editors .bt-role-table tbody th,.bt-role-editors .bt-model-impact thead th:first-child{color:var(--bt-ink);font-weight:600}
.bt-model-impact tr[data-changed] td:last-child,.bt-model-impact tr[data-changed] td:last-child .bt-ps-hint{color:var(--bt-accent-text)}
.bt-model-impact tr[data-changed] td:last-child{font-weight:500}
.bt-agent-engines .bt-set-row{justify-content:space-between;font-weight:500;cursor:pointer;--bt-ps-inset:0px}
.bt-agent-engines .bt-set-row:hover,.bt-engine-status summary:hover{color:var(--bt-accent-text)}
.bt-agent-engines button[aria-expanded=true] svg{transform:rotate(180deg)}
.bt-agent-engines .bt-engine-status th:first-child{width:36%}
.bt-engine-status ul{margin:4px 0 0;padding-inline-start:16px}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-agent-engines button svg{transition:transform var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) :is(.bt-model-impact,.bt-engine-status){animation:bt-settings-enter var(--bt-duration-enter) var(--bt-ease-out)}
}
.bt-role-values,.bt-role-review{display:grid;gap:6px;min-width:0;overflow-wrap:anywhere}
.bt-role-text{white-space:pre-wrap;overflow-wrap:anywhere}
.bt-role-values details>div,.bt-role-use>.bt-role-values{padding:6px 0;color:var(--bt-ink-2)}
.bt-role-review{padding:12px;gap:12px;border:1px solid var(--bt-line);border-radius:12px}
.bt-role-review :is(h3,p){margin:0}
.bt-role-review .bt-actions{justify-content:flex-end;gap:8px}
:is(.bt-role-table,.bt-role-review) summary{cursor:pointer}
:is(.bt-role-table,.bt-role-review) :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
`
