import { createElement as h, Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { productCall } from './api.js'
import { hostText, t } from './i18n.js'
import { modelChoices } from './model-readiness.js'

const kinds = { skill: 'skills', mcp: 'mcp', 'agent-plugin': 'agentPlugins' }
const actions = { read: 'Read files', write: 'Write files', command: 'Command' }
const blank = () => ({ id: crypto.randomUUID(), name: '', instructions: '', engine: 'dsh',
  model: { mode: 'follow-worker' }, skills: [], mcp: [] })

async function catalog(instanceId, signal) {
  const query = endpoint => productCall(endpoint, { instanceId }, signal)
  const [profiles, settings, library, reviews] = await Promise.all([
    query('worker-profile-list'), query('settings'), query('capability-list'), query('capability-request-list'),
  ])
  const entries = library.items.filter(item => Object.hasOwn(kinds, item.definition.kind)).map(item => ({ id: item.id,
    field: kinds[item.definition.kind], name: item.name, status: item.approved ? '' : t('Needs approval') }))
  for (const { id, work, decision, candidate, environment } of reviews.requests) {
    if (work || decision !== 'approved') continue
    entries.push({ id, field: kinds[candidate.kind], name: candidate.name + ' ' + candidate.version,
      status: t('Requires review') + ' · ' + environment })
  }
  return { profiles: profiles.filter(item => item.status === 'active'), models: modelChoices(settings.providers ?? []), entries }
}

function ProfileEditor({ draft, data, change }) {
  const route = draft.model.route
  const model = route ? route.provider + '/' + route.model : ''
  const setModel = value => {
    if (!value) return change({ model: { mode: 'follow-worker' } })
    const separator = value.indexOf('/')
    change({ model: { mode: 'fixed', route: { provider: value.slice(0, separator), model: value.slice(separator + 1) } } })
  }
  const check = (field, id, label) => {
    const ids = draft[field] ?? []
    return h('label', { key: id }, h('input', { type: 'checkbox', checked: ids.includes(id),
      onChange: event => change({ [field]: event.target.checked ? [...ids, id] : ids.filter(value => value !== id) }) }), label)
  }
  const capabilities = (field, label) => {
    const options = data.entries.filter(item => item.field === field)
    const missing = (draft[field] ?? []).filter(id => !options.some(item => item.id === id))
    return h('fieldset', null, h('legend', null, label),
      options.map(item => check(field, item.id, [item.name, item.status].filter(Boolean).join(' · '))),
      missing.map(id => check(field, id, t('Missing capability: {capability}', { capability: id }))),
      !options.length && !missing.length ? t('None') : null)
  }
  return h(Fragment, null,
    h('label', null, t('Name'), h('input', { className: 'bt-input', required: true, value: draft.name,
      onChange: event => change({ name: event.target.value }) })),
    h('label', null, t('Model') + ' · DSH', h('select', { className: 'bt-input', value: model, onChange: event => setModel(event.target.value) },
      h('option', { value: '' }, t('Follow the Worker role')),
      model && !data.models.some(item => item.value === model) ? h('option', { value: model, disabled: true }, model + ' · ' + t('Unavailable')) : null,
      data.models.map(item => h('option', { key: item.value, value: item.value }, t('Lock model') + ' · ' + item.value)))),
    h('label', null, t('Instructions'), h('textarea', { className: 'bt-input', value: draft.instructions, rows: 3,
      onChange: event => change({ instructions: event.target.value }) })),
    h('fieldset', null, h('legend', null, t('Required permissions')), Object.entries(actions).map(([id, label]) => check('requiredActions', id, t(label)))),
    capabilities('skills', t('Skills')), capabilities('mcp', t('MCP tools')), capabilities('agentPlugins', t('Agent plugins')))
}

function ProfileDialog({ instanceId, value, onChange, close }) {
  const title = useId()
  const dialog = useRef(null)
  const [data, setData] = useState()
  const [index, setIndex] = useState(0)
  const [draft, setDraft] = useState()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const attempt = useRef()
  const selected = value?.[index]
  const current = data?.profiles.find(item => item.id === selected?.profileId)
  const change = patch => { attempt.current = undefined; setDraft({ ...draft, ...patch }) }
  const select = entry => {
    const selectedRef = entry ? { profileId: entry.id, revision: entry.revision } : null
    const refs = Array.from({ length: 4 }, (_, i) => {
      const prior = value?.[i] ?? null
      return i === index || (entry && prior?.profileId === entry.id) ? selectedRef : prior
    })
    while (refs.length && !refs.at(-1)) refs.pop()
    onChange(refs.length ? refs : undefined)
    setDraft(undefined)
    setError('')
  }
  useLayoutEffect(() => {
    const node = dialog.current
    const controller = new AbortController()
    if (node.showModal) node.showModal()
    else node.open = true
    node.querySelector('button').focus()
    catalog(instanceId, controller.signal).then(result => {
      if (!controller.signal.aborted) setData(result)
    }).catch(e => { if (!controller.signal.aborted) setError(hostText(e.message)) })
    return () => { controller.abort(); node.close?.() }
  }, [instanceId])
  async function save() {
    if (saving) return
    setSaving(true)
    setError('')
    const previous = data.profiles.find(entry => entry.id === draft.id)
    attempt.current ??= crypto.randomUUID()
    try {
      const saved = await productCall(previous ? 'worker-profile-update' : 'worker-profile-create', {
        instanceId, profile: { ...draft, name: draft.name.trim() }, commandId: attempt.current,
        ...(previous ? { expectedRevision: previous.revision } : {}),
      })
      if (!dialog.current) return
      setData({ ...data, profiles: [...data.profiles.filter(item => item.id !== saved.id), saved] })
      select(saved)
    } catch (e) { setError(hostText(e.message)) }
    finally { setSaving(false) }
  }
  const edit = profile => { attempt.current = undefined; setDraft(profile); setError('') }
  return h('dialog', { ref: dialog, className: 'bt-worker-profiles', 'aria-labelledby': title,
    onCancel: event => { event.preventDefault(); if (!saving) close() }, onKeyDown: event => {
      event.stopPropagation()
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); if (!saving) close() }
    } },
  h('div', null, h('strong', { id: title }, t('Worker profiles')), h('button', { type: 'button', className: 'bt-soft', disabled: saving, onClick: close }, t('Close'))),
  error ? h('p', { role: 'alert' }, error) : null,
  data && !draft ? h(Fragment, null,
    h('label', null, t('Work item'), h('select', { className: 'bt-input', value: index, onChange: event => setIndex(Number(event.target.value)) },
      [0, 1, 2, 3].map(i => h('option', { key: i, value: i }, (i + 1) + ' · ' + (data.profiles.find(item => item.id === value?.[i]?.profileId)?.profile.name ?? t('Default Worker')))))),
    h('label', null, t('Worker profile'), h('select', { className: 'bt-input', value: current?.id ?? '',
      onChange: event => select(data.profiles.find(item => item.id === event.target.value)) },
    h('option', { value: '' }, t('Default Worker')),
    data.profiles.map(item => h('option', { key: item.id, value: item.id }, item.profile.name + ' · v' + item.revision)))),
    selected && selected.revision !== current?.revision ? h('button', { type: 'button', className: 'bt-soft', onClick: () => select(current) }, t('Refresh selection')) : null,
    h('div', null, h('button', { type: 'button', className: 'bt-soft', onClick: () => edit(blank()) }, t('New profile')),
      current ? h('button', { type: 'button', className: 'bt-soft', onClick: () => edit(current.profile) }, t('View and edit')) : null)) : null,
  draft ? h('form', { onSubmit: event => { event.preventDefault(); event.stopPropagation(); void save() } },
    h('fieldset', { disabled: saving }, h(ProfileEditor, { draft, data, change }),
      h('div', null, h('button', { type: 'button', className: 'bt-soft', onClick: () => edit(undefined) }, t('Cancel')),
        h('button', { className: 'bt-soft', disabled: !draft.name.trim(), type: 'submit' }, t('Save and select'))))) : null)
}

export function WorkerProfiles({ instanceId, disabled, value, onChange }) {
  const button = useRef(null)
  const [container, setContainer] = useState(null)
  const close = () => { setContainer(null); button.current?.focus() }
  const count = value?.filter(Boolean).length
  return h(Fragment, null, h('button', { ref: button, type: 'button', className: 'bt-soft bt-soft-sm', 'aria-haspopup': 'dialog',
    'aria-label': t('Worker profiles'), title: t('Worker profiles'), disabled,
    onClick: event => setContainer(event.currentTarget.form.parentElement) }, count ? 'Worker · ' + count : 'Worker'),
  container && !disabled ? createPortal(h(ProfileDialog, { instanceId, value, onChange, close }), container) : null)
}

export const WORKER_PROFILE_CSS = `
.bt-worker-profiles{box-sizing:border-box;width:min(460px,92vw);max-height:84vh;overflow:auto;border:1px solid var(--bt-line-2);border-radius:var(--bt-radius-popover);padding:18px;background:var(--bt-card);color:var(--bt-ink);font:inherit;overflow-wrap:anywhere}
.bt-worker-profiles::backdrop{background:rgb(0 0 0 / .32)}
.bt-worker-profiles[open],.bt-worker-profiles label,.bt-worker-profiles fieldset{display:grid;gap:10px;min-width:0}
.bt-worker-profiles fieldset{border:0;padding:0;margin:0}
.bt-worker-profiles fieldset fieldset{border-top:1px solid var(--bt-line-2);padding-top:6px}
.bt-worker-profiles div,.bt-worker-profiles fieldset fieldset label{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bt-worker-profiles div{justify-content:space-between}
.bt-worker-profiles .bt-input{box-sizing:border-box;min-width:0;width:100%}
`
