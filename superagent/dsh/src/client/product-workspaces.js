import { useSettingsForm } from './settings-edits.js'
import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { FieldRow, InlineNotice, SectionCard } from './product-settings-components.js'
import { workDirectoryRoot } from './product-work-directory.js'

const workspaceChanged = 'bt-workspace-changed'

function linkedTarget(targets, project, id) {
  const current = targets.get(id)
  const pinned = project?.remoteLinks?.find(link => link.id === id)
  if (pinned && (!current || current.status === 'unavailable')) return { ...pinned, status: 'unavailable' }
  if (pinned && (current.kind !== 'remote' || current.pairedAt !== pinned.pairedAt || current.root !== pinned.root
    || current.deviceId !== pinned.deviceId || current.deviceIncarnation !== pinned.deviceIncarnation)) {
    return { ...pinned, status: 'changed' }
  }
  return current ?? { id, kind: 'local', status: 'unavailable' }
}

function targetNotice(status, t) {
  if (status === 'offline') return t('Offline · work will wait for this device')
  if (status === 'authorization-required') return t('Authorization required')
  if (status === 'changed') return t('Device changed. Remove and add the folder again.')
  if (status === 'unavailable') return t('Unavailable work directory')
  return ''
}

function targetLabel(target, t) {
  const remote = target.kind === 'remote' ? [t('Remote'), target.label, target.deviceId] : []
  return [...remote, target.root ?? target.id, targetNotice(target.status, t)].filter(Boolean).join(' · ')
}

function selectionKey(value) {
  return value ? JSON.stringify([value.workspaceId, value.projectId, value.environmentId, value.target]) : ''
}

function targetOptions(registry, t) {
  const options = [{ value: '', label: t('No workspace'), selection: null }]
  if (!registry) return options
  const projects = new Map(registry.projects.map(project => [project.id, project]))
  const targets = new Map(registry.targets?.map(target => [target.id, target]))
  for (const workspace of registry.workspaces) {
    const ids = workspace.projectIds.filter(id => id !== workspace.defaultProjectId)
    if (workspace.defaultProjectId && workspace.projectIds.includes(workspace.defaultProjectId)) ids.unshift(workspace.defaultProjectId)
    const start = options.length
    for (const projectId of ids) {
      const project = projects.get(projectId)
      if (!project) continue
      for (const environmentId of project.environmentIds) {
        const target = linkedTarget(targets, project, environmentId)
        const selection = { workspaceId: workspace.id, projectId, environmentId,
          target: target.kind === 'remote' ? 'remote-only' : 'local-only' }
        const label = [workspace.name, project.name, target.label ?? environmentId].join(' / ')
        const notice = targetNotice(target.status, t)
        const detail = [projectId === workspace.defaultProjectId ? t('Default project') : '', targetLabel(target, t)]
          .filter(Boolean).join(' · ')
        options.push({ value: selectionKey(selection), label: notice ? `${notice} · ${label}` : label,
          detail, selection, disabled: !['available', 'offline'].includes(target.status) })
      }
    }
    if (options.length === start) options.push({ value: workspace.id, label: workspace.name, detail: t('No folder'), disabled: true })
  }
  return options
}

export function WorkspaceTargetPicker({ api, instanceId, value, onChange, t: translate = t, h: render = h, disabled, dismiss }) {
  const call = typeof api === 'function' ? api : api?.productCall
  const [refresh, setRefresh] = useState(value ? 1 : 0)
  const [result, setResult] = useState(null)
  const reload = () => setRefresh(count => count + 1)
  useEffect(() => {
    const changed = event => { if (event.detail === instanceId) reload() }
    window.addEventListener(workspaceChanged, changed)
    return () => window.removeEventListener(workspaceChanged, changed)
  }, [instanceId])
  useEffect(() => {
    if (!refresh || !instanceId || !call) return
    let active = true
    void call('workspace-list', { instanceId }).then(registry => {
      if (active) setResult({ instanceId, registry })
    }).catch(() => { if (active) setResult({ instanceId, error: true }) })
    return () => { active = false }
  }, [call, instanceId, refresh])

  const current = result?.instanceId === instanceId ? result : null
  const options = targetOptions(current?.registry, translate)
  const key = selectionKey(value)
  const message = current?.error ? translate('Could not load workspace targets. Reopen to retry.')
    : current?.registry ? translate('Unavailable work directory') : translate('Loading…')
  if (value && !options.some(option => option.value === key)) {
    options.push({ value: key, label: message, detail: value.environmentId, disabled: true })
  } else if (!current?.registry) options.push({ value: 'status', label: message, disabled: true })
  else if (options.length === 1) options.push({ value: 'empty', label: translate('No folder'), disabled: true })

  // Refresh when opening the menu, including from the keyboard. A stale selection stays visible until explicitly cleared.
  const open = event => {
    if (event.target.closest('button[aria-expanded="false"]')) reload()
  }
  return render('span', { className: 'bt-main-directory', onClickCapture: open,
    onKeyDownCapture: event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') open(event) } },
  render(MenuSelect, { label: translate('Workspace target'), className: 'bt-choice-environment', value: key, options,
    disabled: disabled || !call || !instanceId, dismiss, onChange: next => {
      const selected = options.find(option => option.value === next)
      if (selected && !selected.disabled) onChange(selected.selection)
    } }))
}

function sourceLabel(source) {
  if (source.kind === 'knowledge') return `${source.name} · ${source.reference}`
  const platform = source.kind === 'github' ? 'GitHub' : source.kind === 'feishu' ? t('Feishu') : 'IM'
  const thread = source.kind === 'im' ? source.threadId.slice(-10) : ''
  return [platform, source.name, thread, source.unavailable ? t('Unavailable') : ''].filter(Boolean).join(' · ')
}

function SourceFields({ options, sources, setSources, busy }) {
  const change = (key, field, value) => setSources(sources.map(item => item.key === key ? { ...item, [field]: value } : item))
  return h('div', { role: 'group', 'aria-label': t('Linked sources') },
    options.map(source => h(FieldRow, { key: source.id, label: sourceLabel(source),
      control: h('input', { type: 'checkbox', checked: sources.includes(source.id), disabled: busy,
        onChange: event => setSources(event.currentTarget.checked ? [...sources, source.id] : sources.filter(item => item !== source.id)) }) })),
    sources.filter(source => source.kind === 'knowledge').map(({ key, name, reference }) => h('div', { key },
      h(FieldRow, { label: t('Knowledge base name'), control: h('input', { className: 'bt-bs-input', required: true,
        'aria-label': t('Knowledge base name'), value: name, disabled: busy, maxLength: 128,
        onChange: event => change(key, 'name', event.currentTarget.value) }) }),
      h(FieldRow, { label: t('Knowledge base ID or HTTPS link'), control: h('input', { className: 'bt-bs-input', required: true,
        'aria-label': t('Knowledge base ID or HTTPS link'), value: reference, disabled: busy, maxLength: 512,
        onChange: event => change(key, 'reference', event.currentTarget.value) }) }),
      h('div', { className: 'bt-ps-actions' }, h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
        onClick: () => setSources(sources.filter(item => item.key !== key)) }, t('Remove knowledge base'))))),
    h('div', { className: 'bt-ps-actions' }, h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
      onClick: () => setSources([...sources, { key: crypto.randomUUID(), kind: 'knowledge', name: '', reference: '' }]) },
    t('Add knowledge base'))))
}

function WorkspaceEditor({ project, item, choices, sourceOptions, onSave, onCancel, reload }) {
  const [name, setName] = useState(item?.name ?? '')
  const [links, setLinks] = useState(item?.environmentIds ?? item?.projectIds ?? [])
  const [defaultProjectId, setDefaultProjectId] = useState(item?.defaultProjectId ?? '')
  const [sources, setSources] = useState(() => (item?.sources ?? []).map(source => source.kind === 'knowledge'
    ? { key: source.id, kind: source.kind, name: source.name, reference: source.reference } : source.id))
  const options = new Map((item?.sources ?? []).filter(source => source.kind !== 'knowledge').map(source => [source.id, source]))
  for (const source of sourceOptions) options.set(source.id, source)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const command = useRef(null)
  const submit = async event => {
    event?.preventDefault()
    if (busy || !name.trim()) return
    const fields = { name: name.trim(), expectedRevision: item?.revision ?? 0,
      ...(project ? { environmentIds: links } : { projectIds: links }) }
    if (item) fields[project ? 'projectId' : 'workspaceId'] = item.id
    if (!project && (defaultProjectId || item?.defaultProjectId)) fields.defaultProjectId = defaultProjectId || null
    if (sources.length || item?.sources?.length) fields.sources = sources.map(source => typeof source === 'string' ? source
      : { kind: 'knowledge', name: source.name.trim(), reference: source.reference.trim() })
    const key = JSON.stringify(fields)
    if (command.current?.key !== key) command.current = { key, id: crypto.randomUUID() }
    setBusy(true)
    setError(null)
    try { await onSave({ ...fields, commandId: command.current.id }); return true }
    catch (failure) {
      setError(failure)
      setBusy(false)
    }
  }
  const cancelOnEscape = event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    if (!busy) onCancel()
  }
  const label = project ? t('Project name') : t('Workspace name')
  const conflict = error?.code === 'CONFIG_REVISION_CONFLICT'
  const create = project ? t('Create project') : t('Create workspace')
  const form = useSettingsForm({ submit, busy, valid: !conflict && name.trim() })
  return h('form', { ...form, onKeyDown: cancelOnEscape },
    h(FieldRow, { label, control: h('input', { className: 'bt-bs-input', 'aria-label': label,
      autoFocus: true, required: true, maxLength: 128, value: name, disabled: busy,
      onChange: event => setName(event.currentTarget.value) }) }),
    choices.length ? h('div', { role: 'group', 'aria-label': project ? t('Linked folders') : t('Linked projects') },
      choices.map(({ id, label, hint, unavailable }) => h(FieldRow, { key: id, label, hint,
        control: h('input', { type: 'checkbox', checked: links.includes(id), disabled: busy || unavailable && !links.includes(id),
          onChange: event => {
            if (!event.currentTarget.checked && id === defaultProjectId) setDefaultProjectId('')
            setLinks(event.currentTarget.checked ? [...links, id] : links.filter(link => link !== id))
          } }) }))) : null,
    !project && links.length ? h(FieldRow, { label: t('Default project'), control: h('select', {
      className: 'bt-select', 'aria-label': t('Default project'), value: defaultProjectId, disabled: busy,
      onChange: event => setDefaultProjectId(event.currentTarget.value),
    }, h('option', { value: '' }, t('None')), choices.filter(choice => links.includes(choice.id))
      .map(choice => h('option', { key: choice.id, value: choice.id }, choice.label))) }) : null,
    !links.length ? h('p', { className: 'bt-ps-description' }, t('No folder')) : null,
    h(SourceFields, { options: [...options.values()], sources, setSources, busy }),
    error ? h(InlineNotice, { tone: 'danger', action: conflict ? reload : null },
      conflict ? t('Workspace settings changed. Reload before saving.')
        : error.code === 'ENVIRONMENT_DENIED' ? t('Choose a registered work directory.') : t(error.message)) : null,
    h('div', { className: 'bt-ps-actions' },
      h('button', { type: 'submit', className: 'bt-send bt-soft bt-soft-sm', disabled: busy || conflict || !name.trim() },
        busy ? t('Saving…') : item ? t('Save changes') : create),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: onCancel }, t('Cancel'))))
}

function WorkspaceRegistry({ instanceId, call, directories }) {
  const [registry, setRegistry] = useState(null)
  const [editor, setEditor] = useState(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const launcher = useRef(null)
  // Finish an open edit before refreshing newly registered folders.
  const directoryIds = editor?.directoryIds ?? JSON.stringify(directories.map(directory => directory.id))
  useEffect(() => {
    let active = true
    setRegistry(null)
    setEditor(null)
    setError('')
    void call('workspace-list', { instanceId }).then(value => {
      if (active) setRegistry(value)
    }).catch(failure => { if (active) setError(failure.message) })
    return () => { active = false }
  }, [call, instanceId, directoryIds, refresh])
  useEffect(() => {
    if (!editor && launcher.current) {
      launcher.current.focus()
      launcher.current = null
    }
  }, [editor])

  const reload = h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setRefresh(value => value + 1) }, t('Reload'))
  if (error) return h(InlineNotice, { tone: 'danger', action: reload }, t(error))
  if (!registry) return h(InlineNotice, { tone: 'neutral' }, t('Loading…'))
  const projects = new Map(registry.projects.map(project => [project.id, project]))
  const folders = new Map(directories.map(directory => [directory.id, { ...directory, kind: 'local', status: 'available' }]))
  for (const target of registry.targets ?? []) folders.set(target.id, target)
  const summary = item => {
    const sources = (item.sources ?? []).map(sourceLabel)
    if (item.projectIds) {
      const linked = item.projectIds.map(id => projects.get(id)).filter(Boolean)
      const labels = linked.map(project => project.id === item.defaultProjectId
        ? `${project.name} (${t('Default project')})` : project.name)
      if (!linked.some(project => project.environmentIds.length)) labels.push(t('No folder'))
      return [...labels, ...sources].join(' · ')
    }
    const paths = item.environmentIds.map(id => targetLabel(linkedTarget(folders, item, id), t))
    if (!paths.length) paths.push(t('No folder'))
    if (item.kind === 'repository') {
      const label = t('Repository root: {path}', { path: item.root })
      if (paths.length === 1 && paths[0] === item.root) paths[0] = label
      else paths.unshift(label)
    }
    return [...paths, ...sources].join(' · ')
  }
  const edit = (event, project, item) => {
    launcher.current = event.currentTarget
    setEditor({ project, item, directoryIds })
  }
  const save = async fields => {
    const group = editor.project ? 'projects' : 'workspaces'
    const saved = await call(editor.project ? 'workspace-project-save' : 'workspace-save', { instanceId, ...fields })
    setRegistry(current => {
      if (!current) return current
      const items = current[group]
      return { ...current, [group]: editor.item ? items.map(item => item.id === saved.id ? saved : item) : [...items, saved] }
    })
    setEditor(null)
    window.dispatchEvent(new window.CustomEvent(workspaceChanged, { detail: instanceId }))
  }
  const form = project => {
    if (editor?.project !== project) return null
    const choices = project ? [...new Set([...folders.keys(), ...(editor.item?.environmentIds ?? [])])]
      .map(id => {
        const target = linkedTarget(folders, editor.item, id)
        return { id, label: targetLabel(target, t), unavailable: ['unavailable', 'changed'].includes(target.status) }
      })
      : registry.projects.map(item => ({ id: item.id, label: item.name, hint: summary(item) }))
    return h(WorkspaceEditor, { project, item: editor.item, choices, sourceOptions: registry.sourceOptions ?? [],
      onSave: save, onCancel: () => setEditor(null), reload })
  }
  const section = project => h(SectionCard, { title: project ? t('Projects') : t('Workspaces'),
    description: project ? t('Linking folders keeps their existing access permissions.') : undefined },
    (project ? registry.projects : registry.workspaces).map(item => h(FieldRow, { key: item.id, label: item.name, hint: summary(item),
      control: h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(editor),
        'aria-label': project ? t('Edit project {name}', { name: item.name }) : t('Edit workspace {name}', { name: item.name }),
        onClick: event => edit(event, project, item) }, t('Edit')) })),
    h('div', { className: 'bt-ps-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(editor),
        onClick: event => edit(event, project, null) }, project ? t('New project') : t('New workspace')),
      !project && !editor ? reload : null),
    form(project))
  return h(Fragment, null, section(false), section(true))
}

export function ProductWorkspacesSettings({ binding, call, directories = [], defaultDirectory }) {
  return h('div', { className: 'bt-ps-content' },
    !workDirectoryRoot(defaultDirectory) ? h(InlineNotice, { tone: 'warn' },
      t('Choose an authorized default work folder to start a new conversation.')) : null,
    h(WorkspaceRegistry, { key: binding.instanceId, instanceId: binding.instanceId, call, directories }))
}
