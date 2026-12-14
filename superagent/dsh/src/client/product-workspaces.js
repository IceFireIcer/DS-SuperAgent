import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { FieldRow, InlineNotice, SectionCard } from './product-settings-components.js'

function WorkspaceEditor({ project, item, choices, onSave, onCancel, reload }) {
  const [name, setName] = useState(item?.name ?? '')
  const [links, setLinks] = useState(item?.environmentIds ?? item?.projectIds ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const command = useRef(null)
  const submit = async event => {
    event.preventDefault()
    if (busy || !name.trim()) return
    const fields = { name: name.trim(), expectedRevision: item?.revision ?? 0,
      ...(project ? { environmentIds: links } : { projectIds: links }) }
    if (item) fields[project ? 'projectId' : 'workspaceId'] = item.id
    const key = JSON.stringify(fields)
    if (command.current?.key !== key) command.current = { key, id: crypto.randomUUID() }
    setBusy(true)
    setError(null)
    try { await onSave({ ...fields, commandId: command.current.id }) }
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
  return h('form', { onSubmit: submit, onKeyDown: cancelOnEscape },
    h(FieldRow, { label, control: h('input', { className: 'bt-bs-input', 'aria-label': label,
      autoFocus: true, required: true, maxLength: 128, value: name, disabled: busy,
      onChange: event => setName(event.currentTarget.value) }) }),
    choices.length ? h('div', { role: 'group', 'aria-label': project ? t('Linked folders') : t('Linked projects') },
      choices.map(({ id, label, hint }) => h(FieldRow, { key: id, label, hint,
        control: h('input', { type: 'checkbox', checked: links.includes(id), disabled: busy,
          onChange: event => setLinks(event.currentTarget.checked ? [...links, id] : links.filter(link => link !== id)) }) }))) : null,
    !links.length ? h('p', { className: 'bt-ps-description' }, t('No folder')) : null,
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
  const folders = new Map(directories.map(directory => [directory.id, directory.root]))
  const folderLabel = id => folders.get(id) ?? t('Unavailable work directory')
  const summary = item => {
    if (item.projectIds) {
      const linked = item.projectIds.map(id => projects.get(id)).filter(Boolean)
      const labels = linked.map(project => project.name)
      if (!linked.some(project => project.environmentIds.length)) labels.push(t('No folder'))
      return labels.join(' · ')
    }
    const paths = item.environmentIds.map(folderLabel)
    if (!paths.length) paths.push(t('No folder'))
    if (item.kind === 'repository') {
      const label = t('Repository root: {path}', { path: item.root })
      if (paths.length === 1 && paths[0] === item.root) return label
      paths.unshift(label)
    }
    return paths.join(' · ')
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
  }
  const form = project => {
    if (editor?.project !== project) return null
    const choices = project ? [...new Set([...folders.keys(), ...(editor.item?.environmentIds ?? [])])]
      .map(id => ({ id, label: folderLabel(id) }))
      : registry.projects.map(item => ({ id: item.id, label: item.name, hint: summary(item) }))
    return h(WorkspaceEditor, { project, item: editor.item, choices, onSave: save, onCancel: () => setEditor(null), reload })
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
    !defaultDirectory?.root || defaultDirectory.unavailable ? h(InlineNotice, { tone: 'warn' },
      t('Choose an authorized default work directory above to start a new Main conversation.')) : null,
    h(WorkspaceRegistry, { key: binding.instanceId, instanceId: binding.instanceId, call, directories }))
}
