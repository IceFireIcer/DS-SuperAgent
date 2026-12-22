import { useSettingsForm } from './settings-edits.js'
import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { DeviceInventory, DeviceSettings, HostConnectionSummary, deviceScopeKey, groupEnvironments, useDeviceCall } from './device-settings.js'
import { MenuSelect } from './menu-select.js'
import { FieldRow, InlineNotice, SectionCard } from './product-settings-components.js'
import { linkedTarget, targetNotice, workDirectoryRoot, workspaceChanged } from './product-work-directory.js'

function targetLabel(target, t) {
  const remote = target.kind === 'remote' ? [t('Remote'), target.label, target.deviceId] : []
  return [...remote, target.root ?? target.id, targetNotice(target.status, t)].filter(Boolean).join(' · ')
}

function sourceLabel(source) {
  if (source.kind === 'knowledge') return `${source.name} · ${source.reference}`
  const platform = source.kind === 'github' ? 'GitHub' : source.kind === 'feishu' ? t('Feishu') : 'IM'
  const thread = source.kind === 'im' ? source.threadId.slice(-10) : ''
  return [platform, source.name, thread, source.unavailable ? t('Unavailable') : ''].filter(Boolean).join(' · ')
}

function FolderChoices({ choices, links, setLinks, busy }) {
  return h('div', { role: 'group', 'aria-label': t('Linked folders') },
    groupEnvironments(choices).map(({ key, deviceId, deviceIncarnation, showIncarnation, environments }) => {
      const first = environments[0]
      const label = first.kind === 'local' ? t('This Host') : [first.label || t('Remote'), deviceId,
        showIncarnation ? deviceIncarnation : null].filter(Boolean).join(' · ')
      return h('div', { key, role: 'group', 'aria-label': label },
        h('strong', { className: 'bt-ps-description' }, label),
        environments.map(({ id, root, status }) => h(FieldRow, { key: id, label: root || id,
          hint: [root && id, targetNotice(status, t)].filter(Boolean).join(' · '),
          control: h('input', { type: 'checkbox', checked: links.includes(id),
            disabled: busy || (['unavailable', 'changed'].includes(status) && !links.includes(id)),
            onChange: event => setLinks(event.currentTarget.checked ? [...links, id] : links.filter(link => link !== id)) }) })))
    }))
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
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.stopPropagation()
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
    choices.length && project ? h(FolderChoices, { choices, links, setLinks, busy }) : null,
    choices.length && !project ? h('div', { role: 'group', 'aria-label': t('Linked projects') },
      choices.map(({ id, label, hint }) => h(FieldRow, { key: id, label, hint,
        control: h('input', { type: 'checkbox', checked: links.includes(id), disabled: busy,
          onChange: event => {
            if (!event.currentTarget.checked && id === defaultProjectId) setDefaultProjectId('')
            setLinks(event.currentTarget.checked ? [...links, id] : links.filter(link => link !== id))
          } }) }))) : null,
    !project && links.length ? h(FieldRow, { label: t('Default project'), control: h(MenuSelect, {
      label: t('Default project'), value: defaultProjectId, disabled: busy,
      onChange: setDefaultProjectId,
      options: [{ value: '', label: t('None') }, ...choices.filter(choice => links.includes(choice.id))
        .map(choice => ({ value: choice.id, label: choice.label, detail: choice.hint, title: choice.label }))],
    }) }) : null,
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

function WorkspaceRegistry({ instanceId, call: request, directories }) {
  const call = useDeviceCall(request)
  const [registry, setRegistry] = useState(null)
  const [editor, setEditor] = useState(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const launcher = useRef(null)
  // Finish an open edit before refreshing newly registered folders.
  const directoryIds = editor?.directoryIds ?? JSON.stringify(directories.map(directory => [directory.id, directory.root]))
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
  const folders = new Map(directories.map(directory => [directory.id, { ...directory, kind: 'local',
    status: directory.unavailable ? 'unavailable' : 'available' }]))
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
      .map(id => linkedTarget(folders, editor.item, id))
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
  return h(Fragment, null, section(false), section(true),
    h(DeviceInventory, { instanceId, call: request, targets: [...folders.values()] }))
}

export function ProductWorkspacesSettings(props) {
  const { binding, directories = [], defaultDirectory, connection, readOnly, runtime, openConnection } = props
  if (readOnly || connection !== undefined && connection?.connected !== false) return h(DeviceSettings, props)
  return h('div', { className: 'bt-ps-content' },
    !workDirectoryRoot(defaultDirectory) ? h(InlineNotice, { tone: 'warn' },
      t('Choose an authorized default work folder to start a new conversation.')) : null,
    h(HostConnectionSummary, { instanceId: binding.instanceId, connection, runtime, openConnection }),
    h(WorkspaceRegistry, { ...props, key: deviceScopeKey(props), instanceId: binding.instanceId, directories }))
}
