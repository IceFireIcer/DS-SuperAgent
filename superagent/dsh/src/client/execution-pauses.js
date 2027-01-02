import { createElement as h, useEffect, useRef, useState } from 'react'
import { EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { dateLocale, hostText, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { AutomationWorkLink } from './automation-work.js'

function Operations({ data, onViewWork }) {
  const names = { job: t('Local command'), 'remote-job': t('Remote job'), browser: t('Browser'), mcp: t('MCP'),
    subagent: t('Subagent'), delivery: t('Delivery'), operation: t('Operation'), proactive: t('Proactive preparation') }
  const states = { starting: t('Starting'), running: t('Running'), pending: t('Pending'),
    cancelling: t('Cancellation unconfirmed'), unknown: t('Unknown') }
  const tickets = new Map(data.work.filter(item => item.ticketId).map(item => [item.ticketId, item.title]))
  return h(SectionCard, { title: t('Operations in flight'),
    description: t('Last checked {time}', { time: new Date(data.at).toLocaleString(dateLocale()) }) },
  !data.inFlight.length && !data.truncated ? h(InlineNotice, { tone: 'neutral' }, t('No operations reported in flight.')) : null,
  data.inFlight.map(item => h(FieldRow, { key: JSON.stringify([item.kind, item.ticketId, item.id]),
    label: [names[item.kind], tickets.get(item.ticketId) ?? item.ticketId].filter(Boolean).join(' · '), hint: item.id,
    control: h('div', { className: 'bt-ps-actions' },
      h(StatusChip, { tone: item.state === 'running' ? 'neutral' : 'warn' }, states[item.state]),
      h(AutomationWorkLink, { onViewWork, ticketId: item.ticketId })) })))
}

function PauseControls({ data, busy, change, refresh, readOnly, onViewWork }) {
  const [scope, setScope] = useState('work')
  const [selected, setSelected] = useState('')
  const names = { work: t('Work'), project: t('Project'), background: t('Background automation'), all: t('All execution') }
  const projects = new Map(data.projects.map(project => [project.id, project.name]))
  const work = new Map(data.work.map(item => [item.targetId, item.title]))
  const targets = scope === 'work' ? work : scope === 'project' ? projects : null
  const targetId = targets?.has(selected) ? selected : undefined
  const current = data.layers.find(layer => layer.scope === scope && layer.targetId === targetId)
  const paused = data.layers.filter(layer => layer.paused)
  const affected = data.work.filter(item => item.pausedBy.length || item.manualStop || item.scheduledPause)
  const affectedSchedules = (data.schedules ?? []).filter(schedule => schedule.pausedBy.length)
  const label = layer => {
    const target = layer.scope === 'work' ? work.get(layer.targetId) : projects.get(layer.targetId)
    return [names[layer.scope], target ?? layer.targetId].filter(Boolean).join(' · ')
  }
  const select = (label, value, options, onChange) => h(FieldRow, { label, control: h(MenuSelect, {
    value, disabled: busy, onChange, options: options.map(([id, text]) => ({ value: id, label: text })),
  }) })

  return h('div', { className: 'bt-ps-content' },
    h(SectionCard, { title: t('Execution pauses'),
      description: t('Pause blocks new work, follow-ups and schedules in this scope. Operations already started may continue. Stop generating ends only the current reply.') },
    paused.length > 0 && h('div', { className: 'bt-ps-actions' }, h(StatusChip, { tone: 'warn' }, t('Paused') + ' · ' + paused.length),
      h('span', { className: 'bt-set-hint' }, t('Affected work') + ' · ' + affected.length + ' / ' + t('Scheduled tasks') + ' · ' + affectedSchedules.length)),
    !readOnly && select(t('Pause scope'), scope, Object.entries(names), next => { setScope(next); setSelected('') }),
    !readOnly && targets ? select(names[scope], targetId ?? '', [['', scope === 'work' ? t('Choose work') : t('Choose a project')],
      ...Array.from(targets, ([id, text]) => [id, text === id ? text : `${text} · ${id}`])], setSelected) : null,
    h('div', { className: 'bt-ps-actions' },
      !readOnly && h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm', disabled: busy || !!current?.paused || !!targets && !targetId,
        onClick: () => change({ scope, ...(targetId ? { targetId } : {}), paused: true, expectedRevision: current?.revision ?? 0 }) },
      current?.paused ? t('Paused') : t('Pause')),
      refresh),
    data.truncated ? h(InlineNotice, { tone: 'warn' }, t('Only part of the work and operation history is shown.')) : null,
    paused.map(layer => {
      const text = label(layer)
      return h(FieldRow, { key: JSON.stringify([layer.scope, layer.targetId]), label: text,
        hint: [t('Paused'), layer.targetId, new Date(layer.updatedAt).toLocaleString(dateLocale())].filter(Boolean).join(' · '),
        control: readOnly ? h(StatusChip, { tone: 'warn' }, t('Paused')) : h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
          'aria-label': `${t('Resume')} · ${text}`, onClick: () => change({ scope: layer.scope,
            ...(layer.targetId ? { targetId: layer.targetId } : {}), paused: false, expectedRevision: layer.revision }) }, t('Resume')) })
    })),
    paused.length || affected.length || affectedSchedules.length ? h(SectionCard, { title: t('Affected work'),
      description: t('Resume clears one pause. Other pauses, permissions and budgets still apply. Use Resume work on the work card to clear a manual stop.') },
    !affected.length && !affectedSchedules.length && !data.truncated ? h(EmptyState, { title: t('No work in this group.') }) : null,
    affected.map(item => {
      const details = [item.targetId, ...item.pausedBy.map(label)]
      if (item.scheduledPause) details.push(t('Background automation'), t('Scheduled tasks'))
      if (item.manualStop && !item.manualStop.cancellationConfirmed) details.push(t('Cancellation unconfirmed'))
      const status = item.pausedBy.length ? t('Paused') : `${t('Scheduled tasks')} · ${t('Paused')}`
      return h(FieldRow, { key: item.targetId, label: item.title, hint: details.join(' · '),
        control: h('div', { className: 'bt-ps-actions' }, h(StatusChip, { tone: 'warn' }, item.manualStop ? t('Manual stop') : status),
          h(AutomationWorkLink, { onViewWork, ticketId: item.ticketId, workBriefId: item.workBriefId })) })
    }),
    affectedSchedules.map(schedule => h(FieldRow, { key: `schedule:${schedule.ruleId}`, label: schedule.title,
      hint: [t('Scheduled tasks'), schedule.targetId ?? schedule.ruleId, ...schedule.pausedBy.map(label)].filter(Boolean).join(' · '),
      control: h(StatusChip, { tone: 'warn' }, t('Paused')) }))) : null,
    h(Operations, { data, onViewWork }))
}

function Pauses({ instanceId, call, readOnly, onViewWork }) {
  const [snapshot, setSnapshot] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [revision, setRevision] = useState(0)
  const command = useRef(null)
  const busy = saving || (snapshot !== null && snapshot.revision !== revision)
  useEffect(() => {
    if (saving || error) return
    let active = true
    let timer
    const load = async () => {
      try {
        const result = await call('execution-pause-list', { instanceId })
        if (!active) return
        setSnapshot({ revision, data: result })
        if (result.inFlight.length || result.layers.some(layer => layer.paused)
          || result.work.some(item => item.manualStop && !item.manualStop.cancellationConfirmed)) {
          timer = setTimeout(load, 10_000)
        }
      } catch (failure) {
        if (active) { setSnapshot(null); setError(failure) }
      }
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [call, instanceId, revision, saving, error])

  const reload = () => { setError(null); setRevision(value => value + 1) }
  const change = async fields => {
    if (busy || readOnly) return
    const key = JSON.stringify(fields)
    if (command.current?.key !== key) command.current = { key, id: crypto.randomUUID() }
    setSaving(true)
    setError(null)
    try {
      await call('execution-pause-set', { instanceId, commandId: command.current.id, ...fields })
      command.current = null
      reload()
    } catch (failure) { setError(failure) }
    finally { setSaving(false) }
  }
  const refresh = h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: reload }, t('Reload'))
  const conflict = error?.code === 'CONFIG_REVISION_CONFLICT'
  const notice = error ? h(InlineNotice, { tone: 'danger', action: refresh }, conflict
    ? t('This rule changed. Reload and review the latest version before trying again.') : hostText(error.message ?? String(error))) : null
  if (!snapshot) return notice ?? h(InlineNotice, { tone: 'neutral' }, t('Loading…'))
  return h('div', null, notice, h(PauseControls, { data: snapshot.data, busy: busy || conflict, change, readOnly, onViewWork,
    refresh: error ? null : refresh }))
}

export function ExecutionPauseSettings({ binding, call, readOnly, onViewWork }) {
  return h(Pauses, { key: binding.instanceId, instanceId: binding.instanceId, call, readOnly, onViewWork })
}
