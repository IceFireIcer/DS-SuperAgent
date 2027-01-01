import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { t } from './i18n.js'
import { roleName } from './roles.js'
import { workStatusCopy, workStatusMark } from './work-feedback.js'

export { WORK_GRAPH_CSS } from './work-graph-styles.js'

const impact = {
  satisfied: 'Prerequisite met', pending: 'Waiting for the required result', failed: 'Prerequisite failed · branch blocked',
  changed: 'Version changed · review this branch', unverified: 'Version unconfirmed · branch blocked',
}
const pageFields = ['workBriefId', 'conversationId', 'mainId', 'ticketId', 'directionVersion', 'generation', 'status', 'reportId']
const groupSize = 6

const generatedKey = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-f0-9]{24,}/giu

function readableLabel(value) {
  // Preserve the rest of a real title when it mentions a generated key.
  const text = String(value ?? '').trim().replace(generatedKey, '…')
  return /^(?:[a-z0-9_:-]+[-_:])?…$/iu.test(text) ? '' : text
}

function workTitle(item) {
  return readableLabel(item.goal) || t(item.history ? 'Goal unavailable at this time' : 'Work item')
}

function graphRows(items, graph, instanceId) {
  // Page metadata can survive a filter change while the next page is loading. Treat it as one snapshot.
  const current = graph && graph.instanceId === instanceId && Array.isArray(graph.branches) && graph.branches.length === items.length
    && items.every((item, index) => {
      const branch = graph.branches[index]
      return branch?.workItemId === item.id && pageFields.every(key => branch[key] === item[key])
        && (!branch.worker || branch.worker.generation === item.generation)
        && (!branch.result || branch.result.reportId === item.reportId)
    })
  const input = items.map((item, index) => ({ item, facts: current ? graph.branches[index] : undefined }))
  const byId = new Map(input.map(row => [row.item.id, row]))
  const rows = []
  const visited = new Set()
  function visit(row) {
    if (!row || visited.has(row.item.id)) return
    visited.add(row.item.id)
    for (const edge of row.facts?.plan?.links ?? row.facts?.dependencies ?? []) visit(byId.get(edge.workItemId))
    rows.push(row)
  }
  input.forEach(visit)
  const briefs = new Map()
  for (const row of rows) {
    const key = row.item.workBriefId ?? row.item.id
    if (!briefs.has(key)) briefs.set(key, [])
    briefs.get(key).push(row)
  }
  const compact = rows.filter(row => row.facts?.worker).length > groupSize
  const groups = []
  for (const [id, entries] of briefs) {
    const size = compact && entries.filter(row => row.facts?.worker).length > groupSize ? groupSize : entries.length
    for (let start = 0; start < entries.length; start += size) {
      const part = entries.slice(start, start + size)
      const key = JSON.stringify([id, part[0].item.id])
      const range = size < entries.length ? t('Branches {first}–{last}', { first: start + 1, last: start + part.length }) : ''
      groups.push({ key, rows: part, range })
    }
  }
  return { current, compact, byId, groups }
}

function edge(kind, label) {
  return h('span', { className: 'bt-graph-edge', 'data-relation': kind }, label ? t(label) : null, h('i', { 'aria-hidden': true }))
}

function roleNode(role, row, actions) {
  const { item, facts } = row
  const worker = role === 'worker'
  const title = worker ? item.goal : role === 'router' ? facts.briefTitle ?? item.goal : item.conversationTitle
  const observationId = worker ? facts.worker.observationId : facts.routerObservationId
  const card = { role, id: worker ? `worker:${item.ticketId}` : role, title, conversationId: item.conversationId, mainId: item.mainId,
    ...(role === 'main' ? {} : { workBriefId: item.workBriefId, observationId }),
    ...(worker ? { workItemId: item.id, ticketId: item.ticketId, assignmentId: facts.worker.id, generation: facts.worker.generation } : {}) }
  const label = roleName(role)
  const name = t('Open {role} for {name}', { role: label, name: title || label })
  const device = item.deviceKind === 'local' ? t('This device') : item.deviceKind === 'remote' ? t('Remote device') : null
  const workerInfo = worker ? [item.deviceId && t('Execution device') + ' · ' + item.deviceId,
    facts.worker.generation && t('Generation {generation}', { generation: facts.worker.generation }),
    facts.worker.id && t('Assignment {id}', { id: facts.worker.id })].filter(Boolean).join('\n') : undefined
  return h('button', { className: 'bt-graph-node bt-graph-role', type: 'button', 'data-role': role,
    'aria-label': name, 'aria-description': workerInfo, title: workerInfo, disabled: !actions.role,
    onClick: () => actions.role(card, item) }, label,
  worker && device ? h('small', null, device) : null)
}

function Dependency({ link, source, item, actions }) {
  if (!source || source.ticketId !== link.ticketId || source.directionVersion !== link.currentVersion || source.id === item.id) return null
  return h('div', { className: 'bt-graph-link', 'data-dependency': link.status },
    h('button', { type: 'button', className: 'bt-graph-jump', title: source.ticketId,
      onClick: () => actions.locate(source.id) }, workTitle(source)),
    edge('dependency', 'Prerequisite for'), h('span', { title: item.ticketId }, workTitle(item)),
    h('span', { className: 'bt-graph-impact' }, link.requiredVersion
      ? t('Requires v{required} · current v{current}', { required: link.requiredVersion, current: link.currentVersion })
      : t('Required version unknown'), ' · ', t(impact[link.status] ?? impact.unverified)),
    link.requiredReportId ? h('details', { className: 'bt-graph-report' },
      h('summary', { title: t('Required report · {id}', { id: link.requiredReportId }) }, t('Worker report')),
      h('small', null, t('Required report · {id}', { id: link.requiredReportId }))) : null)
}

const blockers = {
  'verification-pending': 'Waiting for same-version verification', 'verification-failed': 'Verification failed',
  'artifact-missing': 'Required file missing', 'artifact-changed': 'Required file changed',
  'artifact-unavailable': 'Required file unavailable', 'dependency-changed': 'Version changed · review this branch',
  'dependency-pending': 'Waiting for the required result', 'plan-decision-pending': 'Waiting for a decision',
  'interface-changed': 'Interface changed', 'operation-unconfirmed': 'Operation unconfirmed',
}
const decisions = { retain: 'Result retained', pause: 'Branch paused', recheck: 'Recheck required', reassign: 'Reassigned' }

export function PlanEvidence({ plan, item, position, locate }) {
  return h('div', { className: 'bt-plan-evidence', 'data-plan-revision': plan.revision },
    plan.impact ? h('small', null, t('Plan v{version}', { version: plan.revision }), ' · ', t(decisions[plan.impact.action])) : null,
    plan.blocked ? h('small', { 'data-blocker': plan.blocked }, t(blockers[plan.blocked] ?? 'A prerequisite is unavailable')) : null,
    plan.links?.map(link => h('div', { key: JSON.stringify([link.workItemId, link.artifact]),
      className: 'bt-graph-link', 'data-dependency': link.status, 'data-condition': link.condition },
    h('button', { type: 'button', className: 'bt-graph-jump', 'data-prerequisite': link.workItemId,
      onClick: () => locate ? locate(link.workItemId) : position.locateUpstream(link.workItemId, item.id) }, workTitle(link)),
    edge('dependency', 'Prerequisite for'), h('span', null, link.artifact),
    h('span', { className: 'bt-graph-impact', title: link.sha256 },
      t('Requires v{required} · current v{current}', { required: link.requiredVersion, current: link.currentVersion }), ' · ',
      t(link.condition === 'verified' ? 'Must pass verification' : 'Must be readable'), ' · ',
      t(link.passed ? 'Verification passed' : link.available ? 'File available' : link.reported ? 'Report received' : 'Awaiting report'),
      ' · ', t(impact[link.status] ?? impact.unverified)))),
    plan.references?.map((entry, index) => h('small', { key: index, 'data-relation': entry.mode },
      t(entry.mode === 'reference' ? 'Reference only' : 'Interface subscription'), ' · ',
      t({ project: 'Project', memory: 'Memory', work: 'Work' }[entry.kind]))))
}

function SourceLinks({ item, facts, open }) {
  if (!item.ticketId || !open || !Number.isSafeInteger(facts?.sourceEventCount) || facts.sourceEventCount < 0
    || !Array.isArray(facts.sourceEvents)) return null
  const incomplete = facts.sourceIncomplete
    ? h('small', { role: 'status' }, t('Some history is outside this query. Counts may be incomplete.')) : null
  if (!facts.sourceEventCount) return incomplete
  return h('div', { className: 'bt-graph-link bt-graph-sources' },
    h('button', { type: 'button', className: 'bt-graph-jump', 'data-graph-source': item.ticketId,
      title: item.ticketId, onClick: event => open(event.currentTarget, item) }, t('Source events · {count}', { count: facts.sourceEventCount })),
    facts.sourceEvents.slice(0, 3).map(source => {
      if (!source?.eventId || !source.version) return null
      const version = readableLabel(source.version.value)
      const label = [readableLabel(source.sourceInstanceId) || t('Source event'), version && t('Version {version}', { version }),
        t(source.type === 'deleted' ? 'Withdrawn' : source.current ? 'Current' : 'Historical version')]
      return h('button', { type: 'button', key: source.eventId, className: 'bt-graph-jump', 'data-graph-source-event': source.eventId,
        title: [source.sourceInstanceId, source.eventId, source.version.value].filter(Boolean).join('\n'),
        onClick: event => open(event.currentTarget, item, source.eventId) }, label.filter(Boolean).join(' · '))
    }), incomplete)
}

function Branch({ row, byId, actions, selected }) {
  const { item, facts } = row
  const { id, ticketId, directionVersion, status } = item
  const goal = workTitle(item)
  const direction = directionVersion ? t('Direction v{version}', { version: directionVersion }) : null
  const result = facts?.result
  const open = event => actions.detail(event.currentTarget, item)
  return h('li', { className: 'bt-graph-branch', tabIndex: -1, 'data-work-item-id': id, 'data-ticket-id': ticketId,
    'data-direction-version': directionVersion, 'data-selected': selected || undefined },
  h('div', { className: 'bt-graph-flow' },
    facts?.routerObservationId ? edge('delegation', 'Routes') : null,
    h('button', { type: 'button', className: 'bt-graph-node bt-graph-work', 'data-open-work': id,
      'aria-current': selected ? 'true' : undefined, title: item.goal !== goal ? item.goal : undefined, onClick: open },
    h('strong', null, goal), h('small', { 'data-mark': workStatusMark(status) }, status === 'paused' ? t('Paused') : workStatusCopy(status))),
    ticketId ? edge('delegation') : null,
    ticketId ? h('button', { type: 'button', className: 'bt-graph-node bt-graph-ticket', onClick: open, title: ticketId,
      'aria-label': [t('Ticket'), direction, goal].filter(Boolean).join(' · '), 'aria-description': ticketId },
      h('span', null, t('Ticket')), direction ? h('small', null, direction) : null) : null,
    facts?.worker ? edge('delegation', 'Assigned to') : null,
    facts?.worker ? roleNode('worker', row, actions) : null),
  facts?.dependencies?.map(link => h(Dependency, { key: link.ticketId, link, source: byId.get(link.workItemId)?.item, item, actions })),
  facts?.plan ? h(PlanEvidence, { plan: facts.plan, item, locate: id => actions.locate(id, item.id) }) : null,
  facts?.subscriptions?.map(thread => h('div', { key: thread, className: 'bt-graph-link' },
    h('span', { title: thread }, readableLabel(thread) || t('Source')), edge('subscription', 'Direct subscription'),
    h('span', { title: ticketId }, t('Ticket')))),
  h(SourceLinks, { item, facts, open: actions.source }),
  h('div', { className: 'bt-graph-actions' },
    result ? h('div', { className: 'bt-graph-link' }, roleName('worker'), edge('result', 'Returns result'),
      h('span', { title: result.updateId || ticketId }, result.updateId ? roleName('main') : t('Ticket')),
      h('button', { type: 'button', className: 'bt-graph-jump', 'data-open-work': id, title: result.reportId,
        'aria-label': t('View result evidence for {name}', { name: goal }), onClick: event => actions.detail(event.currentTarget, item, true) },
      t('View result evidence'))) : null,
    h('button', { type: 'button', className: 'bt-graph-jump bt-graph-original', onClick: () => actions.list(item),
      'aria-label': t('Show {name} in work list', { name: goal }) }, t('Show in work list'))))
}

function Delegation({ group, expanded, compact, selected, byId, actions }) {
  const first = group.rows[0]
  const { item, facts } = first
  const title = readableLabel(facts?.briefTitle) || workTitle(item)
  const conversation = readableLabel(item.conversationTitle)
  const label = [title, group.range].filter(Boolean).join(' · ')
  return h('section', { className: 'bt-graph-group', 'aria-label': label },
    h('header', null, h('h2', { title: facts?.briefTitle !== title ? facts?.briefTitle : undefined },
      compact ? h('button', { type: 'button', 'aria-expanded': expanded,
      onClick: () => actions.toggle(group.key, !expanded) }, h('span', { 'aria-hidden': true }, expanded ? '▾' : '▸'), label,
    h('small', null, t('{count} work items', { count: group.rows.length }))) : label),
    conversation && conversation !== title ? h('small', { title: item.conversationTitle }, conversation) : null),
    expanded && facts ? h('div', { className: 'bt-graph-origin' }, roleNode('main', first, actions),
      facts.routerObservationId ? edge('delegation', 'Delegates') : null,
      facts.routerObservationId ? roleNode('router', first, actions) : null) : null,
    expanded ? h('ol', { className: 'bt-graph-branches', 'data-routed': Boolean(facts?.routerObservationId) },
      group.rows.map(row => h(Branch, { key: row.item.id, row, byId, actions, selected: selected === row.item.id }))) : null)
}

export function WorkGraph({ items, graph, instanceId, position, details, onOpenRole, selectedItemId }) {
  const selection = useSyncExternalStore(details.selected.subscribe, details.selected.getSnapshot, details.selected.getSnapshot)
  const [ordered, setOrdered] = useState(false)
  const [full, setFull] = useState(false)
  const [expanded, setExpanded] = useState(new Map())
  const [focus, setFocus] = useState(null)
  const frame = useRef(null)
  const screen = useRef(null)
  const restore = useRef(false)
  const { current, groups, byId, compact } = graphRows(items ?? [], graph, instanceId)
  const selected = selectedItemId ?? position.focusItem ?? selection
  const selectedGroup = groups.find(group => group.rows.some(row => row.item.id === selected))?.key
  const visible = Boolean(items?.length)
  const dialog = full && visible

  useLayoutEffect(() => {
    if (!selectedGroup || !compact) return
    setExpanded(previous => previous.get(selectedGroup) === false ? new Map(previous).set(selectedGroup, true) : previous)
  }, [selected, selectedGroup, compact])

  useLayoutEffect(() => {
    if (!visible) {
      setFull(false)
      return
    }
    const node = frame.current
    if (dialog) {
      if (node.showModal) node.showModal()
      else node.setAttribute('open', '')
    }
    if (dialog || restore.current) screen.current.focus({ preventScroll: true })
    restore.current = false
    return () => { if (node.open) node.close?.() }
  }, [dialog, visible])

  useLayoutEffect(() => {
    const id = focus ?? selected
    if (!id || !frame.current) return
    const node = [...frame.current.querySelectorAll('.bt-graph-work')].find(button => button.dataset.openWork === id)
    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    if (focus) {
      node?.focus({ preventScroll: true })
      setFocus(null)
    }
  }, [focus, selected, selectedGroup, dialog, ordered, expanded])

  if (!visible) return null
  function exit(restoreFocus = true) {
    if (!full) return
    restore.current = restoreFocus
    frame.current.close?.()
    setFull(false)
  }
  const toggle = (key, open) => setExpanded(previous => new Map(previous).set(key, open))
  const actions = {
    toggle,
    locate(id, from) {
      const group = groups.find(entry => entry.rows.some(row => row.item.id === id))
      if (!group) {
        if (from) {
          exit(false)
          position.locateUpstream(id, from)
        }
        return
      }
      toggle(group.key, true)
      details.selected.set(id)
      setFocus(id)
    },
    list(item) {
      exit(false)
      details.selected.set(item.id)
      position.showInList(item.id)
    },
    detail(node, item, evidence) {
      exit(false)
      details.open(node, { ...item, workItemId: item.id }, position)
      const active = details.selection?.getSnapshot()
      if (evidence && active?.target?.workItemId === item.id && active.target.ticketId === item.ticketId
        && active.section !== 'resultReview') details.showSection('resultReview')
    },
    source: details.openSource && ((node, item, eventId) => {
      exit(false)
      details.selected.set(item.id)
      details.openSource({ ticketId: item.ticketId, ...(eventId ? { eventId } : {}) }, node)
    }),
    role: onOpenRole && ((card, item) => {
      exit(false)
      details.selected.set(item.id)
      onOpenRole(card)
    }),
  }
  function move(event) {
    if (!event.target.matches('.bt-graph-work') || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    const nodes = [...frame.current.querySelectorAll('.bt-graph-work')]
    const index = nodes.indexOf(event.target)
    const target = { ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1,
      Home: 0, End: nodes.length - 1 }[event.key]
    if (!nodes[target]) return
    event.preventDefault()
    event.stopPropagation()
    nodes[target].focus()
  }
  return h(dialog ? 'dialog' : 'section', { ref: frame, className: 'bt-work-graph', 'data-ordered': ordered, onKeyDown: move,
    'aria-label': t('Work relationships'), onCancel: event => { event.preventDefault(); exit() } },
  h('div', { className: 'bt-graph-tools' },
    h('button', { type: 'button', className: 'bt-soft', 'aria-pressed': ordered, onClick: () => setOrdered(!ordered) }, t('Ordered list')),
    h('button', { type: 'button', className: 'bt-soft', ref: screen, onClick: () => dialog ? exit() : setFull(true) },
      t(dialog ? 'Exit full screen' : 'Full screen'))),
  !current ? h('p', { role: 'status' }, t('Relationship details are unavailable for this work list.'))
    : graph.dependenciesAvailable === false ? h('p', { role: 'status' }, t('Checkpoint dependencies are available in the local window.')) : null,
  groups.map(group => h(Delegation, { key: group.key, group, byId, actions, selected, compact: compact && !ordered,
    expanded: ordered || !compact || (expanded.get(group.key) ?? group.key === selectedGroup) })))
}
