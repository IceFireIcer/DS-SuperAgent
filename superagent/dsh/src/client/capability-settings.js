import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DetailList, EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { hostText, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { ROLE_IDS, roleName } from './roles.js'
import { McpResourceField, ProductMcpSettings } from './product-mcp-settings.js'
import { useSettingsEdit } from './settings-edits.js'
import { CopyText } from './copy-text.js'
import { SearchIcon } from './icons.js'
import { AccessImpact } from './capability-impact.js'
import { McpActivity } from './mcp-activity.js'
import { ProductTour } from './product-tour.js'

export { CAPABILITY_SETTINGS_CSS } from './capability-settings-styles.js'

const blank = { name: '', kind: 'skill', instructions: '', serverName: '', toolName: '', url: '', resourceId: '', members: [] }
const kindLabels = { skill: 'Skill', mcp: 'MCP tool', bundle: 'Capability bundle' }
const blankScope = { role: 'worker', workItemId: '', environmentId: '' }
const maxBundleMembers = 16
const row = (label, control, layout) => h(FieldRow, { label: t(label), control, layout })
const scopeLabel = scope => [roleName(scope.role), scope.workItemId && `${t('Work item')} ${scope.workItemId}`,
  scope.environmentId && `${t('Execution environment')} ${scope.environmentId}`].filter(Boolean).join(' · ')
const modes = { auto: 'Automatic', disabled: 'Disabled', always: 'Always load', manual: 'Manual only', task: 'Task only' }
const levels = { global: 'Global', workspace: 'Workspace scope', project: 'Project', role: 'Role', work: 'Work item' }
const reasons = {
  disabled: 'Disabled by policy', 'different-work': 'Restricted to another work item', manual: 'Select this capability for the work item',
  approval: 'Needs approval', binding: 'No matching binding', environment: 'Requires a local Worker environment',
  credential: 'No matching credential grant', budget: 'Context budget exceeded', 'tool-limit': 'Tool limit reached',
  members: 'No available bundle members', partial: 'Some bundle members are unavailable', 'on-demand': 'Available on demand',
  mismatch: 'Different environment', 'work-authorization': 'Work authorization inactive', unknown: 'Unknown', phase: 'Restricted phase',
}
const demands = { user: 'User selection', always: 'Always load', task: 'Task only', requested: 'Requested', bundle: 'Capability bundle' }
const roleOptions = () => ROLE_IDS.map(id => ({ id, name: roleName(id) }))
const options = labels => Object.entries(labels).map(([value, label]) => ({ value, label: t(label) }))
const choicesFor = (items, placeholder) => [
  { value: '', label: t(placeholder) },
  ...items.map(({ id, label, name }) => ({ value: id, label: label ?? name ?? id })),
]

function policyLabel(policy, choices) {
  const target = choices[policy.level]?.find(item => item.id === policy.targetId)?.name ?? policy.targetId
  const work = policy.level === 'work' ? '' : choices.work.find(item => item.id === policy.workItemId)?.name ?? policy.workItemId
  return [t(levels[policy.level]), target, t(modes[policy.mode]), work].filter(Boolean).join(' · ')
}

function LoadingPolicy({ current, call, instanceId, scope, works, preview, action, busy }) {
  const [registry, setRegistry] = useState({ workspaces: [], projects: [] })
  const [level, setLevel] = useState('global')
  const [targetId, setTarget] = useState('')
  const [mode, setMode] = useState('auto')
  const [resolved, setResolved] = useState(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const { role, workItemId, environmentId } = scope
  const status = resolved?.statuses?.find(item => item.id === current.id)
  const choices = { workspace: registry.workspaces, project: registry.projects, role: roleOptions(), work: works }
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

  const select = (label, value, onChange, options) => row(label, h(MenuSelect, { disabled: busy, value, onChange, options }))
  const target = level === 'work' ? workItemId : targetId
  const policy = { level, mode, ...(level === 'global' ? {} : { targetId: target }), ...(mode === 'task' ? { workItemId } : {}) }
  const update = (value, enabled, event) => preview('capability-policy', { ...address, policy: value, enabled }, event.currentTarget,
    t(enabled ? 'Save policy' : 'Remove policy') + ' · ' + policyLabel(value, choices))
  const yesNo = value => t(value ? 'Yes' : 'No')
  const names = (ids, items) => ids?.map(id => items.find(item => item.id === id)?.name ?? id).join(', ')
  const details = status && [
    { label: t('Workspace scope'), value: names(resolved.workspaceIds, registry.workspaces) },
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
      h(FieldRow, { label: policyLabel(item, choices), control: action('Remove policy', event => update(item, false, event)) }))),
    select('Policy scope', level, value => { setLevel(value); setTarget('') }, options(levels)),
    level !== 'global' && level !== 'work' ? select('Policy target', targetId, setTarget, choicesFor(choices[level], 'Choose a target')) : null,
    select('Loading mode', mode, setMode, options(modes)),
    row('Actions', action('Save policy', event => update(policy, true, event), level !== 'global' && !target || mode === 'task' && !workItemId)),
    row('Manual selection', action(selected ? 'Clear selection' : 'Select for this work', event =>
      preview('capability-select', { ...address, workItemId, enabled: !selected }, event.currentTarget), !workItemId)),
    row('Execution scope', action('Refresh status', () => setRefresh(value => value + 1))),
    error ? h(InlineNotice, { tone: 'danger' }, hostText(error)) : null,
    details ? h(DetailList, { items: details }) : null)
}

function BundleMembers({ items, originalId, members, busy, onChange }) {
  const options = items.filter(item => item.id !== originalId && item.definition.kind !== 'bundle')
    .map(item => ({ value: item.id, label: item.name, detail: t(kindLabels[item.definition.kind]),
      disabled: item.disabled || (members.length >= maxBundleMembers && !members.includes(item.id)) }))
  return row('Bundle members', h(MenuSelect, {
    multiple: true, value: members, disabled: busy || !options.length, options,
    placeholder: t(options.length ? 'Not selected' : 'No available bundle members'),
    // Preserve the catalog order previously supplied by selectedOptions.
    onChange: next => onChange(options.filter(option => next.includes(option.value)).map(option => option.value)),
  }), 'stack')
}

function readDraft(item) {
  return { ...blank, id: item.id, name: item.name, revision: item.revision, kind: item.definition.kind,
    instructions: item.definition.instructions ?? '', ...item.definition.tool, members: item.definition.members ?? [] }
}

function mergeDraft(original, current, draft) {
  const previous = readDraft(original)
  const merged = readDraft(current)
  // A different kind has a different set of fields. Keep the edited definition together.
  const changed = Object.keys(blank).filter(key => JSON.stringify(previous[key]) !== JSON.stringify(draft[key]))
  if (draft.kind !== previous.kind || (merged.kind !== previous.kind && changed.some(key => key !== 'name'))) {
    return { ...draft, revision: current.revision, name: draft.name === previous.name ? current.name : draft.name }
  }
  for (const key of changed) merged[key] = draft[key]
  return merged
}

function definitionFor(draft, current) {
  if (draft.kind === 'skill') {
    const original = current?.definition.kind === 'skill' ? current.definition : {}
    return { ...original, kind: 'skill', instructions: draft.instructions }
  }
  if (draft.kind === 'mcp') return { kind: 'mcp', tool: { serverName: draft.serverName,
    toolName: draft.toolName, url: draft.url, resourceId: draft.resourceId } }
  return { kind: 'bundle', members: draft.members }
}

function canSave(draft, resolvedId) {
  if (!draft.name.trim()) return false
  if (draft.kind === 'skill') return Boolean(draft.instructions.trim())
  if (draft.kind === 'mcp') return Boolean(draft.resourceId && draft.resourceId === resolvedId
    && draft.url.trim() && draft.serverName.trim() && draft.toolName.trim())
  return draft.members.length > 0 && draft.members.length <= maxBundleMembers
}

function capabilityName(value) {
  return value.trim().normalize('NFKC').toLowerCase()
}

const requestDecision = { approved: 'Approved', rejected: 'Rejected', pending: 'Needs approval' }
const decisionOrder = { pending: 0, approved: 1, rejected: 2 }
const stepName = { installation: 'Installation', enablement: 'Activation', resourceGrant: 'Resource grant', actionGrant: 'Action permission' }
const stepState = { complete: 'Complete', pending: 'Pending', blocked: 'Blocked' }

function previewSteps(review) {
  if (!review) return []
  return [
    { target: review.result.rows.length ? '.bt-impact-rows .bt-ps-row' : '[data-capability-impact=summary]',
      title: t('Access change preview'),
      description: review.result.rows.some(row => row.after?.reason === 'work-authorization')
        ? t('Work authorization is missing. A matching binding still leaves this Worker blocked.')
        : t('Review which work, role and environment would change before applying a binding or approval.') },
    { target: '[data-capability-impact=confirm]', title: t('Confirming an access change'),
      description: t('The preview expires when authority changes. You may inspect this confirmation control without submitting it.') },
  ]
}

function ExtensionRequests({ call, instanceId, initialId }) {
  const [requests, setRequests] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, reload] = useState(0)
  const [review, setReview] = useState(null)
  const command = useRef(null)
  const focus = useRef(initialId)
  const section = useRef(null)
  useEffect(() => {
    let current = true
    void call('capability-request-list', { instanceId }).then(result => {
      if (current) setRequests(result?.requests ?? [])
    }, failure => {
      if (!current) return
      setRequests([])
      setError(failure.message)
    })
    return () => { current = false }
  }, [call, instanceId, refresh])
  useLayoutEffect(() => {
    if (busy || !focus.current || !requests.length) return
    const summary = [...section.current?.querySelectorAll('summary') ?? []].find(item => item.dataset.extensionId === focus.current)
    if (summary && focus.current === initialId) summary.closest('details').open = true
    summary?.focus({ preventScroll: true })
    focus.current = null
  }, [requests, busy, review])

  async function update(request, action, approved, reviewKey) {
    if (command.current?.running) return
    const { id, revision: expectedRevision } = request
    const identity = JSON.stringify([id, expectedRevision, action, approved, reviewKey])
    const commandId = command.current?.identity === identity ? command.current.commandId : crypto.randomUUID()
    command.current = { identity, commandId, running: true }
    setBusy(true)
    setError('')
    try {
      const result = await call('capability-request-' + action, { instanceId, id, expectedRevision, commandId,
        ...(action === 'review' ? { approved, reviewKey } : {}) })
      const next = result.request ?? result
      setRequests(rows => rows.map(row => row.id === id ? next : row))
      if (action === 'review') reload(value => value + 1)
      command.current = null
    } catch (failure) {
      command.current.running = false
      setError(failure.message)
      if (failure.code === 'SOURCE_NOT_AUTHORIZED' || failure.code === 'CLIENT_REVOKED') setRequests([])
      if (failure.code === 'CAPABILITY_REVISION_CONFLICT') reload(value => value + 1)
    } finally {
      focus.current = id
      setBusy(false)
    }
  }
  async function previewRequest(request, approved) {
    if (busy || review) return
    setBusy(true)
    setError('')
    try {
      const payload = { id: request.id, expectedRevision: request.revision, approved }
      const result = await call('capability-preview', { instanceId, change: { endpoint: 'capability-request-review', ...payload } })
      if (!result?.reviewKey || result.id !== request.id || result.revision !== request.revision) {
        throw new Error(t('Access changed. Review the latest impact before confirming.'))
      }
      setReview({ endpoint: 'capability-request-review', payload, result })
    } catch (failure) { setError(failure.message); reload(value => value + 1) }
    finally { setBusy(false) }
  }

  if (!requests.length && !error) return null
  const ordered = requests.toSorted((a, b) => decisionOrder[a.decision] - decisionOrder[b.decision])
  return h('div', { ref: section, 'data-extension-requests': '', 'aria-busy': busy },
    error ? h(InlineNotice, { tone: 'danger', action: h('button', { type: 'button', className: 'bt-soft',
      onClick: () => { setError(''); reload(value => value + 1) } }, t('Retry')) }, hostText(error)) : null,
    requests.length ? h(SectionCard, { title: t('Extension requests') }, ordered.map(request => {
      const { id, candidate, decision, purpose, environment, permissions, stages, blocker, requiresRestart } = request
      const canInstall = candidate.kind === 'agent-plugin' && decision === 'approved'
      const installed = stages.installation === 'complete'
      const button = (label, action, approved) => h('button', { type: 'button', disabled: busy || !!review,
        className: approved || action === 'install' || action === 'enable' ? 'bt-soft bt-send' : 'bt-soft',
        'data-extension-action': action, onClick: () => action === 'review'
          ? previewRequest(request, approved) : update(request, action, approved) }, t(label))
      return h('details', { key: id, className: 'bt-extension-request' },
        h('summary', { 'data-extension-id': id }, h('span', { className: 'bt-extension-title' },
          h('span', null, candidate.name + ' @ ' + candidate.version),
          h(StatusChip, { tone: decision === 'pending' ? 'warn' : 'neutral' }, t(requestDecision[decision])))),
        h(DetailList, { items: [
          { label: t('Source'), value: candidate.source }, { label: t('Purpose'), value: purpose },
          { label: t('Execution environment'), value: environment },
          { label: t('Dependencies'), value: candidate.dependencies.join(', ') || t('None') },
          { label: t('Required permissions'), value: permissions.join(', ') || t('None') },
          { label: t('Restart required'), value: requiresRestart === null ? t('Unknown') : t(requiresRestart ? 'Yes' : 'No') },
          ...Object.entries(stepName).map(([key, label]) => ({ label: t(label), value: t(stepState[stages[key]]) })),
        ] }),
        blocker && decision !== 'rejected' ? h('p', { className: 'bt-ps-description' }, hostText(blocker)) : null,
        request.work && decision === 'pending' ? h('p', null, t('Review this request in the original Main conversation.')) : null,
        h('div', { className: 'bt-ps-actions' },
          decision === 'pending' && h(ProductTour, { key: JSON.stringify([id, request.revision, review?.result.reviewKey]),
            label: t('How access affects work'), scope: '.bt-extension-request', steps: [
              { target: '[data-extension-id]', title: t('Approval status'),
                description: request.work ? t('Review this request in the original Main conversation.')
                  : t('This capability still needs approval before it can be used.') },
              { target: '.bt-ps-details', title: t('Required permissions'),
                description: t('Binding and credential grants require separate confirmation') },
              ...previewSteps(review?.result.id === id ? review : undefined),
            ] }),
          !request.work && decision === 'pending' ? button('Reject', 'review', false) : null,
          !request.work && decision === 'pending' ? button('Approve', 'review', true) : null,
          !request.work && decision === 'approved' ? button('Revoke approval', 'review', false) : null,
          canInstall && !installed ? button('Install extension', 'install') : null,
          canInstall && installed && stages.enablement !== 'complete' ? button('Enable extension', 'enable') : null,
          canInstall && installed ? button('Verify installation', 'verify') : null),
        review?.result.id === id ? h(AccessImpact, { review, reasons, scopeLabel,
          onCancel: () => { setReview(null); focus.current = id }, onConfirm: () => {
            const current = requests.find(item => item.id === review.result.id)
            const { result, payload } = review
            setReview(null)
            if (current?.revision !== result.revision) {
              setError(t('Access changed. Review the latest impact before confirming.'))
              reload(value => value + 1)
              return
            }
            void update(current, 'review', payload.approved, result.reviewKey)
          } }) : null)
    })) : null)
}

export function CapabilitySettings(props) {
  return h(CapabilityLibrary, { ...props, key: JSON.stringify([props.binding.instanceId, Boolean(props.readOnly), props.initialPage, props.initialId]) })
}

function CapabilityLibrary({ binding, call, works, environments, readOnly = false, initialId, initialPage, onOpenWork }) {
  const instanceId = binding.instanceId
  const [items, setItems] = useState(null)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState('list')
  const [hasHostTool, setHasHostTool] = useState(null)
  const [editingHost, setEditingHost] = useState(false)
  const [hostBusy, setHostBusy] = useState(false)
  const [draft, setDraft] = useState(blank)
  const [resolvedId, setResolvedId] = useState()
  const [original, setOriginal] = useState(null)
  const [scope, setScope] = useState(blankScope)
  const [board, setBoard] = useState([])
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [review, setReview] = useState(null)
  const returnTo = useRef(null)
  const arrived = useRef(false)
  const [error, setError] = useState('')
  const pending = useRef(null)
  const container = useRef(null)
  const restore = useRef(null)
  const restricted = readOnly || items?.some(item => !item.definition)
  const current = items?.find(item => item.id === original?.id)
  const tourSteps = [
    { target: '[data-capability-impact=approval]', title: t('Approval status'),
      description: current?.approved ? t('This capability is approved for use. Approval does not grant a particular Worker access to it.')
        : t('This capability still needs approval before it can be used.') },
    { target: '[data-tour=role-scope]', title: t('Execution binding'),
      description: current?.bindings?.length ? t('This capability is bound to {scope}. Inspect the listed roles, work items and environments.', {
        scope: current.bindings.map(scopeLabel).join(' / '),
      }) : t('This capability has no execution binding yet. Review the default role, work and environment selection.') },
    { target: '[data-tour=execution-policy]', title: t('Task authorization'),
      description: t("Check the work-specific loading and selection policy. A registered tool or broad binding alone does not satisfy a work item's authorization.") },
    ...previewSteps(review),
  ]
  const conflict = page === 'edit' && original && current?.revision !== original.revision
  const dirty = page === 'edit' && JSON.stringify(draft) !== JSON.stringify(original ? readDraft(original) : blank)
  const unchangedName = current && capabilityName(current.name) === capabilityName(draft.name)
  const duplicateName = page === 'edit' && !unchangedName && items?.some(item => item.id !== original?.id
    && capabilityName(item.name) === capabilityName(draft.name))
  const workOptions = (works ?? board).map(work => ({ id: work.id, name: work.goal || work.id }))

  useLayoutEffect(() => {
    if (arrived.current || restricted || !items || !container.current || !initialPage && !initialId) return
    if (initialPage === 'mcp' && hasHostTool === null) return
    arrived.current = true
    if (initialPage === 'mcp') container.current.querySelector('[data-host-mcp-edit]')?.focus()
    if (initialPage === 'new') choose('edit')
    if (initialPage === 'access' || !initialPage && initialId) {
      const item = items.find(candidate => candidate.id === initialId)
      if (item) choose('access', item)
    }
  }, [items, restricted, initialId, initialPage, hasHostTool])

  useLayoutEffect(() => {
    if (review || busy || !returnTo.current) return
    const trigger = returnTo.current
    returnTo.current = null
    const target = trigger.isConnected ? trigger : container.current?.querySelector('button')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [review, busy])

  useLayoutEffect(() => {
    if (page !== 'list' || !restore.current || busy || !container.current) return
    const { trigger, top } = restore.current
    restore.current = null
    const box = container.current.closest('.bt-settings-scroll')
    if (box) box.scrollTop = top
    const target = [...container.current.querySelectorAll('[data-cap-trigger]')].find(node => node.dataset.capTrigger === trigger)
    const button = target ?? container.current.querySelector('[data-cap-trigger="add"]')
    button?.focus({ preventScroll: true })
    button?.scrollIntoView?.({ block: 'nearest' })
  }, [page, busy])

  useEffect(() => {
    if (works || page !== 'access' || !current || restricted) return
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
  }, [call, instanceId, binding.conversationId, works, current?.id, page, restricted])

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
    return () => { live = false }
  }, [call, instanceId])

  function choose(next, item) {
    if (next !== 'list') {
      const box = container.current.closest('.bt-settings-scroll')
      restore.current = { trigger: item ? `${next}:${item.id}` : 'add', top: box?.scrollTop ?? 0 }
      if (box) box.scrollTop = 0
    }
    setPage(next)
    setOriginal(item ?? null)
    setDraft(item ? readDraft(item) : blank)
    setScope(blankScope)
    setConfirmDelete(false)
    setReview(null)
    returnTo.current = null
    setError('')
    pending.current = null
  }

  async function run(endpoint, payload) {
    if (pending.current?.running || restricted) return false
    const identity = JSON.stringify([endpoint, payload])
    const commandId = pending.current?.identity === identity ? pending.current.commandId : crypto.randomUUID()
    pending.current = { identity, commandId, running: true }
    setBusy(true); setError('')
    try {
      const result = await call(endpoint, { instanceId, commandId, ...payload })
      pending.current = null
      if (result.deleted) {
        setItems(previous => previous.filter(item => item.id !== result.id))
        choose('list')
      } else {
        setItems(previous => [...previous.filter(item => item.id !== result.id), result])
        if (endpoint === 'capability-save') {
          if (!capabilityName(result.name).includes(capabilityName(query))) setQuery('')
          choose('list')
        } else {
          setOriginal(result)
          try {
            const latest = await refresh()
            const confirmed = latest.find(item => item.id === result.id)
            if (confirmed) setOriginal(confirmed)
            else choose('list')
          } catch (failure) {
            if (failure.code === 'SOURCE_NOT_AUTHORIZED' || failure.code === 'CLIENT_REVOKED') {
              choose('list')
              setItems(null)
            }
            setError(failure.message)
          }
        }
      }
      return true
    } catch (failure) {
      pending.current = { identity, commandId, running: false }
      setError(failure.message)
      setConfirmDelete(false)
      if (failure.code === 'SOURCE_NOT_AUTHORIZED') {
        choose('list')
        setItems(null)
        setError(failure.message)
        restore.current = null
      } else if (failure.code === 'CAPABILITY_REVISION_CONFLICT' || failure.code === 'NOT_FOUND') {
        try { await refresh() } catch { /* Keep the draft and the original command error. */ }
      }
      return false
    } finally { setBusy(false) }
  }

  async function preview(endpoint, payload, trigger, summary) {
    if (busy || review || restricted) return
    returnTo.current = trigger
    setBusy(true)
    setError('')
    try {
      const result = await call('capability-preview', { instanceId, change: { endpoint, ...payload } })
      if (!result?.reviewKey || result.id !== payload.id || result.revision !== payload.expectedRevision) {
        throw new Error(t('Access changed. Review the latest impact before confirming.'))
      }
      setReview({ endpoint, payload, result, summary })
    } catch (failure) {
      setError(failure.message)
      if (failure.code === 'CAPABILITY_REVISION_CONFLICT' || failure.code === 'NOT_FOUND') {
        await refresh().catch(() => {})
      }
    } finally { setBusy(false) }
  }

  async function confirmReview() {
    if (!review || busy || restricted || pending.current?.running) return
    const { endpoint, payload, result } = review
    setReview(null)
    if (current?.id !== result.id || current.revision !== result.revision) {
      setError(t('Access changed. Review the latest impact before confirming.'))
      return
    }
    await run(endpoint, { ...payload, reviewKey: result.reviewKey })
  }

  const validDraft = dirty && !duplicateName && canSave(draft, resolvedId)
  const save = (asNew = false) => {
    if (!validDraft || (conflict && !asNew)) return false
    return run('capability-save', { ...(asNew || !draft.id ? {} : { id: draft.id }), expectedRevision: asNew ? 0 : draft.revision ?? 0,
      name: draft.name, definition: definitionFor(draft, current ?? original) })
  }
  useSettingsEdit({ dirty: !restricted && dirty, saving: () => busy, save: () => save(), discard: () => choose('list') })
  const address = { id: current?.id, expectedRevision: current?.revision }
  const field = (label, key, input = 'input') => row(label, h(input, { className: 'bt-bs-input', value: draft[key], disabled: busy,
    'aria-label': t(label), autoFocus: key === 'name', required: true, autoComplete: 'off',
    maxLength: key === 'name' ? 128 : key === 'instructions' ? 16384 : undefined,
    onChange: event => setDraft(value => ({ ...value, [key]: event.target.value })) }), input === 'textarea' ? 'stack' : undefined)
  const scopeField = (label, key, choices) => row(label, h(MenuSelect, {
    value: scope[key], disabled: busy || !!review, options: choicesFor(choices, 'Any'),
    onChange: next => setScope(value => ({ ...value, [key]: next })),
  }))
  const action = (label, onClick, disabled = false, props) => h('button', { className: 'bt-soft', type: 'button', onClick, disabled: busy || !!review || disabled, ...props }, t(label))
  const bind = event => preview('capability-bind', { ...address, enabled: true, scope: { role: scope.role,
    ...(scope.role === 'worker' && scope.workItemId ? { workItemId: scope.workItemId } : {}),
    ...(scope.role === 'worker' && scope.environmentId ? { environmentId: scope.environmentId } : {}) } }, event.currentTarget)
  const back = () => choose('list')
  const retry = () => { setError(''); void refresh().catch(failure => setError(failure.message)) }
  const messages = error ? h(InlineNotice, { tone: 'danger' }, hostText(error)) : null
  if (!items) return h(SectionCard, null, messages, h(EmptyState, { title: t(error ? 'Capabilities unavailable' : 'Loading…'),
    action: error ? action('Retry', retry) : null }))

  const pageProps = { ref: container, className: 'bt-ps-content bt-capabilities', onKeyDown: event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || page === 'list' || dirty) return
    event.preventDefault()
    event.stopPropagation()
    if (review) setReview(null)
    else if (!busy) back()
  } }
  if (page === 'list' || restricted) {
    const add = restricted || (!items.length && hasHostTool === null) ? null : action('Add capability', () => choose('edit'), hostBusy,
      { 'data-cap-trigger': 'add', className: 'bt-send bt-soft' })
    const empty = !items.length && (restricted || hasHostTool === false)
    const phrase = capabilityName(query)
    const searchable = items.length > 6 || Boolean(query)
    const matches = items.filter(item => capabilityName(item.name).includes(phrase))
      .sort((a, b) => Number(a.approved === true) - Number(b.approved === true) || a.name.localeCompare(b.name))
    return h('div', pageProps,
      !editingHost ? h(Fragment, null, messages,
        restricted ? null : h(ExtensionRequests, { call, instanceId, initialId: initialPage === 'requests' ? initialId : undefined }),
        empty ? h(EmptyState, { title: t('No capabilities yet.'), action: add })
          : add || searchable ? h('div', { className: 'bt-ps-actions bt-cap-toolbar' },
            searchable ? h('label', { className: 'bt-app-search' }, h(SearchIcon),
              h('input', { type: 'search', value: query, onChange: event => setQuery(event.target.value),
                'aria-label': t('Search capabilities'), placeholder: t('Search capabilities') })) : null, add) : null,
        items.length && !matches.length ? h(EmptyState, { title: t('No results') }) : null,
        matches.length ? h(SectionCard, null,
          matches.map(item => {
            const kind = kindLabels[item.kind ?? item.definition?.kind] ?? 'Capability'
            const scope = restricted ? null : item.bindings?.length
              ? t('Binding') + ' · ' + item.bindings.map(scopeLabel).join(' / ') : t('No execution bindings')
            return h(FieldRow, { key: item.id, label: item.name, hint: [t(kind), scope].filter(Boolean).join(' · '),
              control: h(Fragment, null,
                h(StatusChip, { tone: item.approved ? 'success' : 'warn' }, t(item.approved ? 'Approved' : 'Needs approval')),
                restricted && h(ProductTour, { scope: '.bt-ps-row', label: t('How access affects work'),
                  steps: [{ target: '.bt-ps-chip', title: t('Approval status'),
                    description: t('This view is read-only. Check task bindings and approve changes on the Host.') }] }),
                restricted ? null : action('Access', () => choose('access', item), hostBusy,
                  { 'aria-label': t('Access for {name}', { name: item.name }), 'data-cap-trigger': `access:${item.id}` }),
                restricted ? null : action('Edit', () => choose('edit', item), hostBusy,
                  { 'aria-label': t('Edit {name}', { name: item.name }), 'data-cap-trigger': `edit:${item.id}` })) })
          })) : null) : null,
      restricted ? null : h(ProductMcpSettings, { binding, call, onConfigured: setHasHostTool, onEditing: setEditingHost,
        onBusy: setHostBusy, onOpenWork }))
  }
  if (page === 'edit') return h('div', pageProps, messages,
    conflict && current ? h(SectionCard, { title: t('Latest configuration v{revision}', { revision: current.revision }) },
      h(DetailList, { items: [
        { label: t('Name'), value: current.name }, { label: t('Kind'), value: t(kindLabels[current.definition.kind]) },
        ...(current.definition.kind === 'mcp' ? [
          { label: t('MCP server name'), value: current.definition.tool.serverName },
          { label: t('MCP tool name'), value: current.definition.tool.toolName },
          { label: t('MCP endpoint'), value: current.definition.tool.url },
          { label: t('MCP credential resource'), value: current.definition.tool.resourceId },
        ] : current.definition.kind === 'bundle' ? [{ label: t('Bundle members'), value: current.definition.members.join(', ') }]
          : [{ label: t('Instructions'), value: current.definition.instructions }]),
      ] }),
      h('div', { className: 'bt-ps-actions' },
        action('Use latest values', () => { setDraft(readDraft(current)); setOriginal(current); setError('') }),
        action('Keep my changes', () => {
          setDraft(mergeDraft(original, current, draft))
          setOriginal(current)
          setError('')
        }))) : null,
    h('form', { onSubmit: event => { event.preventDefault(); void save() } },
    h(SectionCard, { title: original ? t('Edit {name}', { name: original.name }) : t('New capability') },
      field('Name', 'name'),
      row('Kind', h(MenuSelect, { value: draft.kind, disabled: busy, options: options(kindLabels),
        onChange: kind => setDraft(value => ({ ...value, kind })) })),
      draft.kind === 'skill' ? field('Instructions', 'instructions', 'textarea') : null,
      draft.kind === 'mcp' ? h(Fragment, null, field('MCP server name', 'serverName'), field('MCP tool name', 'toolName'), field('MCP endpoint', 'url'),
        h(McpResourceField, { call, instanceId, resourceId: draft.resourceId, disabled: busy, onResolved: setResolvedId,
          onChange: resourceId => setDraft(value => ({ ...value, resourceId })) })) : null,
      draft.kind === 'bundle' ? h(BundleMembers, { items, originalId: original?.id, members: draft.members, busy,
        onChange: members => setDraft(value => ({ ...value, members })) }) : null,
      duplicateName ? h(InlineNotice, { tone: 'danger' }, t('A capability with this name already exists.')) : null,
      current?.approved ? h('p', { className: 'bt-ps-description' }, t('Saving the definition requires a new approval.')) : null),
      h('div', { className: 'bt-settings-save' },
        dirty ? h('span', { role: 'status' }, t('Unsaved changes')) : null,
        current && !conflict ? action(confirmDelete ? 'Confirm delete' : 'Delete', () => {
          if (!confirmDelete) { setConfirmDelete(true); return }
          setConfirmDelete(false)
          void run('capability-delete', address)
        }, false, { className: 'bt-soft bt-danger' }) : null,
        action('Cancel', back),
        conflict && !current ? action('Save as new capability', () => save(true), !validDraft,
          { className: 'bt-soft bt-send' })
          : h('button', { type: 'submit', className: 'bt-soft bt-send', disabled: busy || Boolean(conflict) || !validDraft },
            t(busy ? 'Saving…' : 'Save capability')))))

  return h('div', pageProps, messages,
    h('div', { className: 'bt-ps-actions' }, action('Back to library', back, false, { autoFocus: true }),
      current && h(ProductTour, { key: JSON.stringify([current.id, current.revision, scope, review?.result.reviewKey]),
        label: t('How access affects work'), scope: '.bt-capabilities', steps: tourSteps }),
      h('strong', null, current?.name)),
    current ? h(SectionCard, { title: t('Execution bindings') },
      h('details', null, h('summary', null, t('Capability ID')), h('code', null, current.id), h(CopyText, { text: current.id })),
      row('Approval', h('div', { className: 'bt-product-resource-row', 'data-capability-impact': 'approval' }, h(StatusChip, { tone: current.approved ? 'success' : 'neutral' },
        t(current.approved ? 'Approved' : 'Needs approval')),
      action(current.approved ? 'Revoke approval' : 'Approve', event => preview('capability-approve',
        { ...address, approved: !current.approved }, event.currentTarget)))),
      current.bindings.map(bindingScope => h(FieldRow, { key: JSON.stringify(bindingScope), label: scopeLabel(bindingScope),
        control: action('Unbind', event => preview('capability-bind', { ...address, enabled: false, scope: bindingScope }, event.currentTarget)) })),
      row('Role', h(MenuSelect, { value: scope.role, 'data-tour': 'role-scope', disabled: busy || !!review,
        options: ROLE_IDS.map(value => ({ value, label: roleName(value), disabled: current.definition.kind === 'mcp' && value !== 'worker' })),
        onChange: role => setScope({ ...blankScope, role }) })),
      scopeField('Work item', 'workItemId', workOptions),
      scope.role === 'worker' ? scopeField('Execution environment', 'environmentId', environments ?? []) : null,
      row('Binding', action('Bind capability', bind, scope.role !== 'worker' && Boolean(scope.workItemId)
        || current.definition.kind === 'mcp' && (scope.role !== 'worker' || !(scope.environmentId || scope.workItemId)),
      { 'data-capability-impact': 'scope' }))) : null,
    review ? h(AccessImpact, { review, reasons, scopeLabel, onCancel: () => setReview(null), onConfirm: confirmReview }) : null,
    current?.definition.kind === 'mcp' ? h(McpActivity, { key: current.id, id: current.id, instanceId, call, onOpenWork }) : null,
    current ? h('div', { 'data-tour': 'execution-policy' },
      h(LoadingPolicy, { key: current.id, current, instanceId, call, scope, works: workOptions, preview, action,
        busy: busy || !!review })) : null)
}
