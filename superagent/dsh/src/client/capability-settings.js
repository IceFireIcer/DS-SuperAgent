import { createElement as h, useEffect, useRef, useState } from 'react'
import { DetailList, EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { hostText, t } from './i18n.js'
import { ROLE_IDS, roleName } from './roles.js'

const blank = { name: '', kind: 'skill', instructions: '', serverName: '', toolName: '', url: '', resourceId: '', members: [] }
const kindLabels = { skill: 'Skill', mcp: 'MCP tool', bundle: 'Capability bundle' }
const blankScope = { role: 'worker', workItemId: '', environmentId: '' }
const row = (label, control, layout) => h(FieldRow, { label: t(label), control, layout })
const scopeLabel = scope => [roleName(scope.role), scope.workItemId, scope.environmentId].filter(Boolean).join(' · ')
const modes = { auto: 'Automatic', disabled: 'Disabled', always: 'Always load', manual: 'Manual only', task: 'Task only' }
const levels = { global: 'Global', workspace: 'Workspace', project: 'Project', role: 'Role', work: 'Work item' }
const reasons = {
  disabled: 'Disabled by policy', 'different-work': 'Restricted to another work item', manual: 'Select this capability for the work item',
  approval: 'Needs approval', binding: 'No matching binding', environment: 'Requires a local Worker environment',
  credential: 'No matching credential grant', budget: 'Context budget exceeded', 'tool-limit': 'Tool limit reached',
  members: 'No available bundle members', partial: 'Some bundle members are unavailable', 'on-demand': 'Available on demand',
}
const demands = { user: 'User selection', always: 'Always load', task: 'Task only', requested: 'Requested', bundle: 'Capability bundle' }
const roleOptions = ROLE_IDS.map(id => ({ id, name: roleName(id) }))
const options = labels => Object.entries(labels).map(([id, label]) => ({ id, name: t(label) }))

function policyLabel(policy, choices) {
  const target = choices[policy.level]?.find(item => item.id === policy.targetId)?.name ?? policy.targetId
  const work = policy.level === 'work' ? '' : choices.work.find(item => item.id === policy.workItemId)?.name ?? policy.workItemId
  return [t(levels[policy.level]), target, t(modes[policy.mode]), work].filter(Boolean).join(' · ')
}

function LoadingPolicy({ current, call, instanceId, scope, works, run, action, busy }) {
  const [registry, setRegistry] = useState({ workspaces: [], projects: [] })
  const [level, setLevel] = useState('global')
  const [targetId, setTarget] = useState('')
  const [mode, setMode] = useState('auto')
  const [resolved, setResolved] = useState(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const { role, workItemId, environmentId } = scope
  const status = resolved?.statuses?.find(item => item.id === current.id)
  const choices = { workspace: registry.workspaces, project: registry.projects, role: roleOptions, work: works }
  const address = { id: current.id, expectedRevision: current.revision }
  const selected = current.selectedWorkItemIds?.includes(workItemId)
  useEffect(() => {
    let live = true
    void call('workspace-list', { instanceId }).then(result => { if (live) setRegistry(result) },
      failure => { if (live) setError(failure.message) })
    return () => { live = false }
  }, [call, instanceId, refresh])
  useEffect(() => {
    let live = true
    setError('')
    setResolved(null)
    const target = { role, ...(workItemId ? { workItemId } : {}), ...(environmentId ? { environmentId } : {}) }
    void call('capability-resolve', { instanceId, scope: target }).then(result => {
      if (live) setResolved(result)
    }, failure => { if (live) setError(failure.message) })
    return () => { live = false }
  }, [call, instanceId, current.id, current.revision, role, workItemId, environmentId, refresh])

  const select = (label, value, update, items, placeholder) => row(label, h('select', {
    className: 'bt-bs-input', 'aria-label': t(label), disabled: busy, value, onChange: event => update(event.target.value),
  }, placeholder ? h('option', { value: '' }, t(placeholder)) : null,
  items.map(item => h('option', { key: item.id, value: item.id }, item.name))))
  const target = level === 'work' ? workItemId : targetId
  const policy = { level, mode, ...(level === 'global' ? {} : { targetId: target }), ...(mode === 'task' ? { workItemId } : {}) }
  const update = (value, enabled) => run('capability-policy', { ...address, policy: value, enabled })
  const yesNo = value => t(value ? 'Yes' : 'No')
  const names = (ids, items) => ids?.map(id => items.find(item => item.id === id)?.name ?? id).join(', ')
  const details = status && [
    { label: t('Workspace'), value: names(resolved.workspaceIds, registry.workspaces) },
    { label: t('Project'), value: names(resolved.projectIds, registry.projects) },
    { label: t('Execution environment'), value: resolved.environmentId },
    { label: t('Installed'), value: yesNo(status.installed) },
    { label: t('Enabled'), value: yesNo(status.enabled) },
    { label: t('Authorized'), value: yesNo(status.authorized) },
    { label: t('Loaded this turn'), value: status.turnId ? yesNo(status.loaded) : t('No matching turn') },
    { label: t('Turn'), value: status.turnId },
    { label: t('Effective policies'), value: status.policies.map(item => policyLabel(item, choices)).join(' / ')
      || t(current.policies === undefined && status.binding ? 'Always load' : 'Automatic') },
    { label: t('Binding'), value: status.binding && scopeLabel(status.binding) },
    { label: t('Capability bundle'), value: status.bundleId },
    { label: t('Credential grant'), value: status.credential?.grantId },
    { label: t('Load source'), value: status.demand && t(demands[status.demand]) },
    { label: t('Reason'), value: status.reason && t(reasons[status.reason]) },
  ].filter(item => item.value)
  return h(SectionCard, { title: t('Loading policy') },
    (current.policies ?? []).map(item => h('div', { key: JSON.stringify(item) },
      row(policyLabel(item, choices), action('Remove policy', () => update(item, false))))),
    select('Policy scope', level, value => { setLevel(value); setTarget('') }, options(levels)),
    level !== 'global' && level !== 'work' ? select('Policy target', targetId, setTarget, choices[level], 'Choose a target') : null,
    select('Loading mode', mode, setMode, options(modes)),
    row('Actions', action('Save policy', () => update(policy, true), level !== 'global' && !target || mode === 'task' && !workItemId)),
    row('Manual selection', action(selected ? 'Clear selection' : 'Select for this work', () =>
      run('capability-select', { ...address, workItemId, enabled: !selected }), !workItemId)),
    row('Execution scope', action('Refresh status', () => setRefresh(value => value + 1))),
    error ? h(InlineNotice, { tone: 'danger' }, hostText(error)) : null,
    details ? h(DetailList, { items: details }) : null)
}

function readDraft(item) {
  return { ...blank, id: item.id, name: item.name, revision: item.revision, kind: item.definition.kind,
    instructions: item.definition.instructions ?? '', ...item.definition.tool, members: item.definition.members ?? [] }
}

export function CapabilitySettings({ binding, call, works, environments }) {
  const instanceId = binding.instanceId
  const [items, setItems] = useState(null)
  const [resources, setResources] = useState([])
  const [draft, setDraft] = useState(blank)
  const [selected, select] = useState('')
  const [scope, setScope] = useState(blankScope)
  const [board, setBoard] = useState([])
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pending = useRef(null)
  const current = items?.find(item => item.id === selected)
  const workOptions = (works ?? board).map(work => ({ id: work.id, name: work.goal || work.id }))

  useEffect(() => {
    if (works || !current) return
    let live = true
    void (async () => {
      const items = new Map()
      let after
      do {
        const page = await call('work-board', { instanceId, conversationId: binding.conversationId ?? 'main', ...(after ? { after } : {}) })
        for (const work of page.items) items.set(work.id, work)
        after = page.cursor
      } while (live && after)
      if (live) setBoard([...items.values()])
    })().catch(failure => { if (live) setError(failure.message) })
    return () => { live = false }
  }, [call, instanceId, binding.conversationId, works, current?.id])

  const refresh = async () => {
    const catalog = await call('capability-list', { instanceId })
    setItems(catalog.items)
    return catalog.items
  }

  useEffect(() => {
    let live = true
    void call('capability-list', { instanceId }).then(result => {
      if (live) setItems(result.items)
    }, failure => { if (live) setError(failure.message) })
    void (async () => {
      const options = []
      let after
      do {
        const page = await call('resource-list', { instanceId, limit: 100, ...(after ? { after } : {}) })
        options.push(...page.items.filter(item => item.status === 'active'))
        after = page.cursor
      } while (after && live)
      if (live) setResources(options)
    })().catch(() => { if (live) setResources([]) })
    return () => { live = false }
  }, [call, instanceId])

  function choose(item) {
    select(item?.id ?? '')
    setDraft(item ? readDraft(item) : blank)
    setScope(blankScope)
    setConfirmDelete(false)
    setNotice('')
    setError('')
  }

  async function run(endpoint, payload) {
    if (pending.current?.running) return
    const identity = JSON.stringify([endpoint, payload])
    const commandId = pending.current?.identity === identity ? pending.current.commandId : crypto.randomUUID()
    pending.current = { identity, commandId, running: true }
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await call(endpoint, { instanceId, commandId, ...payload })
      pending.current = null
      if (result.deleted) {
        setItems(previous => previous.filter(item => item.id !== result.id))
        choose()
      } else {
        setItems(previous => [...previous.filter(item => item.id !== result.id), result])
        select(result.id)
        setDraft(readDraft(result))
      }
      setNotice(t(result.deleted ? 'Capability deleted.' : 'Capability saved.'))
    } catch (failure) {
      pending.current = { identity, commandId, running: false }
      setError(failure.message)
      if (failure.code === 'CAPABILITY_REVISION_CONFLICT') {
        try {
          const latest = (await refresh()).find(item => item.id === selected)
          if (latest) setDraft(readDraft(latest))
        } catch { /* Retain the command error. */ }
      }
    } finally { setBusy(false) }
  }

  const save = () => {
    let definition
    if (draft.kind === 'skill') definition = { kind: 'skill', instructions: draft.instructions }
    else if (draft.kind === 'mcp') definition = { kind: 'mcp', tool: { serverName: draft.serverName,
      toolName: draft.toolName, url: draft.url, resourceId: draft.resourceId } }
    else definition = { kind: 'bundle', members: draft.members }
    return run('capability-save', { ...(draft.id ? { id: draft.id } : {}), expectedRevision: draft.revision ?? 0,
      name: draft.name, definition })
  }
  const address = { id: current?.id, expectedRevision: current?.revision }
  const field = (label, key, input = 'input') => row(label, h(input, { className: 'bt-bs-input', value: draft[key], disabled: busy,
    onChange: event => setDraft(value => ({ ...value, [key]: event.target.value })) }), input === 'textarea' ? 'stack' : undefined)
  const scopeField = (label, key, choices) => row(label, h('select', { className: 'bt-bs-input', 'aria-label': t(label), value: scope[key], disabled: busy,
    onChange: event => setScope(value => ({ ...value, [key]: event.target.value })) },
  h('option', { value: '' }, t('Any')), choices.map(({ id, label: title, name }) => h('option', { key: id, value: id }, title ?? name ?? id))))
  const action = (label, onClick, disabled = false) => h('button', { className: 'bt-soft', type: 'button', onClick, disabled: busy || disabled }, t(label))
  const bind = () => run('capability-bind', { ...address, enabled: true, scope: { role: scope.role,
    ...(scope.role === 'worker' && scope.workItemId ? { workItemId: scope.workItemId } : {}),
    ...(scope.role === 'worker' && scope.environmentId ? { environmentId: scope.environmentId } : {}) } })
  if (items?.some(item => !item.definition)) {
    return h(SectionCard, { title: t('Capability library') }, items.map(item =>
      h('div', { key: item.id }, row(item.name, h(StatusChip, null, t(item.approved ? 'Approved' : 'Needs approval'))))))
  }
  return h('div', { className: 'bt-product-resource-selected' },
    error ? h(InlineNotice, { tone: 'danger' }, hostText(error)) : null,
    notice ? h(InlineNotice, { tone: 'success' }, notice) : null,
    h(SectionCard, { title: t('Capability library') },
      !items ? h(EmptyState, { title: t(error ? 'Capabilities unavailable' : 'Loading…'), action: error
        ? action('Retry', () => { setError(''); void refresh().catch(failure => setError(failure.message)) }) : undefined })
        : row('Capability', h('select', { className: 'bt-bs-input', 'aria-label': t('Capability'), value: selected, disabled: busy,
          onChange: event => choose(items.find(item => item.id === event.target.value)) },
        h('option', { value: '' }, t('New capability')),
        items.toSorted((left, right) => left.name.localeCompare(right.name)).map(item => h('option', { key: item.id, value: item.id }, item.name))))),
    items ? h(SectionCard, { title: current?.name ?? t('New capability') },
      field('Name', 'name'),
      row('Kind', h('select', { className: 'bt-bs-input', value: draft.kind, disabled: busy, onChange: event => {
        setDraft(value => ({ ...value, kind: event.target.value }))
      } }, Object.entries(kindLabels).map(([value, label]) => h('option', { key: value, value }, t(label))))),
      draft.kind === 'skill' ? field('Instructions', 'instructions', 'textarea') : null,
      draft.kind === 'mcp' ? h('div', null, field('MCP server name', 'serverName'), field('MCP tool name', 'toolName'), field('MCP endpoint', 'url'),
        row('MCP credential resource', h('select', { className: 'bt-bs-input', value: draft.resourceId, disabled: busy,
          onChange: event => setDraft(value => ({ ...value, resourceId: event.target.value })) },
        h('option', { value: '' }, t('Choose a resource')),
        resources.map(item => h('option', { key: item.id, value: item.id }, item.label))))) : null,
      draft.kind === 'bundle' ? row('Bundle members', h('select', { className: 'bt-bs-input', multiple: true, value: draft.members,
        disabled: busy, onChange: event => setDraft(value => ({ ...value, members: Array.from(event.target.selectedOptions, option => option.value) })) },
      items.filter(item => item.id !== selected && item.definition.kind !== 'bundle')
        .map(item => h('option', { key: item.id, value: item.id }, item.name))), 'stack') : null,
      row('Actions', h('div', { className: 'bt-product-resource-row' },
        action('Save capability', save, !draft.name.trim() || draft.kind === 'mcp' && !draft.resourceId),
        current ? action(confirmDelete ? 'Confirm delete' : 'Delete', () => {
          if (!confirmDelete) { setConfirmDelete(true); return }
          setConfirmDelete(false)
          void run('capability-delete', address)
        }) : null))) : null,
    current ? h(SectionCard, { title: t('Execution bindings') },
      row('Approval', h('div', { className: 'bt-product-resource-row' }, h(StatusChip, { tone: current.approved ? 'success' : 'neutral' },
        t(current.approved ? 'Approved' : 'Needs approval')),
      action(current.approved ? 'Revoke approval' : 'Approve', () => run('capability-approve', { ...address, approved: !current.approved })))),
      current.bindings.map(bindingScope => h('div', { key: JSON.stringify(bindingScope) },
        row(scopeLabel(bindingScope), action('Unbind', () => run('capability-bind', { ...address, enabled: false, scope: bindingScope }))))),
      row('Role', h('select', { className: 'bt-bs-input', value: scope.role, disabled: busy,
        onChange: event => setScope({ ...blankScope, role: event.target.value }) },
      ROLE_IDS.map(role => h('option', { value: role, key: role }, roleName(role))))),
      scopeField('Work item', 'workItemId', workOptions),
      scope.role === 'worker' ? scopeField('Execution environment', 'environmentId', environments ?? []) : null,
      row('Binding', action('Bind capability', bind, scope.role !== 'worker' && Boolean(scope.workItemId)
        || current.definition.kind === 'mcp' && (scope.role !== 'worker' || !(scope.environmentId || scope.workItemId))))) : null,
    current ? h(LoadingPolicy, { key: current.id, current, instanceId, call, scope, works: workOptions, run, action, busy }) : null)
}
