import { createSource } from './sources.js'
import { t } from './i18n.js'
import { runtimeConnectionKey } from './runtime-monitor.js'
import { previewSelection, samePreview } from './result-preview-content.js'
import { reviewReport } from './result-review.js'

export const detailKind = 'superagent-work-detail'
export const detailTabId = 'ds-superagent/work-detail'

const canRead = state => state.binding && (!state.connection?.connected || state.connection.capabilities?.includes('read')
  && (!state.connection.instanceId || state.connection.instanceId === state.binding.instanceId))
  && (!state.binding.conversationId || state.binding.conversationId === (state.conversationId ?? 'main'))
const scopeKey = state => JSON.stringify([state.surface, runtimeConnectionKey(state.connection), canRead(state),
  state.connectionGeneration, state.connection?.capabilities?.slice().sort(), state.binding?.actorId,
  state.binding?.instanceId, state.conversationScope, state.conversationId, state.binding?.mainId,
  state.binding?.mainSessionId, state.binding?.generation])
const scrollSelector = '.bt-collab-list,.bt-work-results,.bt-main-history,[data-conversation-scroll]'
const changed = 'Work changed. Refresh to check the latest direction.'
const unavailable = 'This work item is no longer available.'
const missingWork = error => ['NOT_FOUND', 'IDENTITY_CONFLICT', 'INCOMPLETE_STATE'].includes(error.code)

function originalRow(state, entry) {
  return state.messages.find(row => row.id === entry.messageId && row.role === 'user'
    && (entry.messageSequence === undefined || row.sequence === entry.messageSequence))
}

function originalTarget(id) {
  const visible = node => !node.closest('[inert],[hidden],[aria-hidden="true"]')
  const action = [...document.querySelectorAll('[data-work-original]')].find(node => node.dataset.workOriginal === id && visible(node))
  return action ?? [...document.querySelectorAll('.bt-main-history [data-main-message-id]')]
    .find(node => node.dataset.mainMessageId === id && visible(node))
}

function focusOriginal(target, valid) {
  if (target.tabIndex < 0) target.tabIndex = -1
  target.focus({ preventScroll: true })
  const center = () => target.scrollIntoView({ block: 'center', behavior: 'instant' })
  center()
  const scroll = target.closest(scrollSelector)
  if (!scroll) return
  // A newly mounted conversation can restore its own scroll after the user action has received focus.
  const interaction = new window.AbortController()
  for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    document.addEventListener(event, () => interaction.abort(), { capture: true, passive: true, signal: interaction.signal })
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const interrupted = interaction.signal.aborted
    interaction.abort()
    if (interrupted || !valid() || !target.isConnected || document.activeElement !== target) return
    const frame = scroll.getBoundingClientRect()
    const rect = target.getBoundingClientRect()
    if (rect.top < frame.top || rect.bottom > frame.bottom) center()
  }))
}

function capture(node, workItemId, route, position) {
  const scroll = node.closest(scrollSelector)
  return { node, route, workItemId, action: node.dataset.collabAction, position, criteria: position?.criteria.getSnapshot(), scrollTop: scroll?.scrollTop,
    top: scroll ? node.getBoundingClientRect().top - scroll.getBoundingClientRect().top : null }
}

function restore(anchor, missing) {
  const list = anchor.route === 'collaboration' ? '.bt-workbench-panel' : anchor.route === 'work' ? '.bt-work-results' : '.bt-delegation'
  const buttons = `${list} [data-open-work]`
  const matches = button => button.dataset.openWork === anchor.workItemId && button.dataset.collabAction === anchor.action
    && !button.closest('[inert],[hidden]')
  const node = anchor.node.isConnected && (matches(anchor.node) || anchor.route === 'collaboration' && !anchor.node.closest('[inert],[hidden]'))
    ? anchor.node : [...document.querySelectorAll(buttons)].find(matches)
  if (missing || !node) {
    const fallback = anchor.route === 'collaboration' ? '.bt-collab-head select, .bt-collab-nav [aria-current]' : anchor.route === 'work' ? '.bt-work-filter' : '#main-message'
    document.querySelector(fallback)?.focus({ preventScroll: true })
    return false
  }
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true
  }
  const scroll = node.closest(scrollSelector)
  if (scroll && anchor.top !== null) {
    scroll.scrollTop = anchor.scrollTop
    scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - anchor.top
  }
  node.focus({ preventScroll: true })
  node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  return true
}

function workSnapshot(state, target) {
  const card = state.works?.find(work => (work.brief.workItemId ?? work.brief.id) === target.workItemId)
  const row = state.boardItems?.find(item => item.id === target.workItemId)
  const control = card?.control
  const assignment = (row?.question?.assignment?.revision ?? 0) > (control?.assignment?.revision ?? 0)
    ? row.question.assignment : control?.assignment ?? row?.question?.assignment
  const version = Math.max(control?.ticketVersion ?? 0, row?.directionVersion ?? 0)
  const visibleVersion = state.route === 'main' ? control?.ticketVersion : row?.directionVersion
  const briefId = target.workBriefId ?? card?.brief.id
  const ticketId = target.ticketId ?? card?.receipt.ticketId ?? row?.ticketId
  const conflict = briefId && [card?.brief.id, row?.workBriefId].some(id => id && id !== briefId)
    || ticketId && [card?.receipt.ticketId, row?.ticketId, control?.ticketId].some(id => id && id !== ticketId)
    || control && control.workItemId !== target.workItemId
  const generation = state.route === 'main' ? assignment?.generation : row?.generation ?? assignment?.generation
  return { card, row, version, visibleVersion, assignment, generation, conflict,
    key: JSON.stringify([version, visibleVersion, assignment?.revision, assignment?.id, assignment?.generation, generation, row?.reportId,
      assignment?.sessionId, assignment?.state, card?.receipt.ticketId, row?.ticketId, card?.status, row?.status,
      card?.brief.mainMessageId, card?.progress?.report?.id, card?.followUps?.at(-1)?.status]) }
}

function matches(current, detail) {
  const { card, row } = current.snapshot
  return detail && Object.entries(current.target).every(([key, value]) => detail[key] === value)
    && (!row?.workBriefId || row.workBriefId === detail.workBriefId)
    && (!card || card.brief.id === detail.workBriefId)
    && (!card?.receipt.ticketId || card.receipt.ticketId === detail.ticketId)
    && (!row?.ticketId || row.ticketId === detail.ticketId)
    && (!detail.messageId || !card?.brief.mainMessageId || detail.messageId === card.brief.mainMessageId)
}

function currentVersion(current, detail) {
  const { assignment, visibleVersion } = current.snapshot
  const version = detail.directionVersion ?? 0
  const revision = detail.assignment?.revision ?? 0
  if (!Number.isSafeInteger(version) || !Number.isSafeInteger(revision)) return false
  current.version = Math.max(version, current.version)
  current.revision = Math.max(revision, current.revision)
  if (version < current.version || revision < current.revision) return false
  if (visibleVersion && version !== visibleVersion) return false
  if (current.snapshot.generation && current.snapshot.generation !== detail.assignment?.generation) return false
  if (current.expectedGeneration && current.expectedGeneration !== detail.assignment?.generation) return false
  if (current.expectedAssignment && current.expectedAssignment !== detail.assignment?.id) return false
  if (assignment && (assignment.revision ?? 0) === revision && (assignment.id !== detail.assignment?.id
    || assignment.generation !== detail.assignment?.generation || assignment.sessionId !== detail.assignment?.sessionId
    || assignment.state !== detail.assignment?.state)) return false
  if (current.route === 'main' && assignment?.revision !== undefined && assignment.revision !== revision) return false
  return true
}

export function createWorkDetails({ view, call, revoke, report, navigate, earlier, refreshWork, openDecision, openSource, openWork, openCapability }) {
  const selection = createSource(null)
  const selected = createSource(null)
  const origin = createSource(null)
  const tabs = createSource([])
  const entries = new Map()
  let sequence = 0
  let lastVisit = 0
  let active
  let next
  let flight
  let tab
  let openingTab
  let expandedByDetail
  let unwatchTab
  let sidebar
  let mode
  let minDockWidth = 1280
  let navigation = 0
  let presentationFrame
  let nextRead = 0
  let visit = 0
  let scope = scopeKey(view.getSnapshot())
  let lastWorks
  let lastBoard

  function publishTabs() {
    tabs.set([...entries.values()].map(({ id, title, target }) => ({ id, title, workItemId: target.workItemId })))
  }

  function restoreSidebar() {
    const opened = expandedByDetail
    expandedByDetail = undefined
    if (opened && sidebar.mounted.getSnapshot() === opened.sessionId && sidebar.isExpanded()
      && sidebar.active()?.id === opened.id) sidebar.toggleExpanded()
  }

  function releaseTab() {
    const previous = tab
    const pending = openingTab
    unwatchTab?.()
    unwatchTab = undefined
    tab = undefined
    openingTab = undefined
    mode = undefined
    minDockWidth = 1280
    restoreSidebar()
    if (previous && !previous.signal.aborted) previous.actions.close()
    else if (pending && sidebar.mounted.getSnapshot() === pending.sessionId) sidebar.close?.(pending.id)
  }

  function returnTo(anchor, missing = false) {
    const ticket = ++visit
    if (anchor.position) {
      anchor.position.scrollTop = anchor.scrollTop
      anchor.position.criteria.set(anchor.criteria)
    }
    selected.set(missing ? null : anchor.workItemId)
    requestAnimationFrame(() => {
      if (ticket !== visit || active || anchor.route !== view.getSnapshot().route) return
      if (!restore(anchor, missing) && !missing) {
        selected.set(null)
        if (anchor.route !== 'collaboration') report(new Error(t(unavailable)))
      }
    })
  }

  function close(focus = true, missing = false) {
    const current = next ?? active
    active = next = undefined
    entries.clear()
    publishTabs()
    flight?.abort()
    flight = undefined
    selection.set(null)
    releaseTab()
    if (!focus || !current) return
    const { route } = view.getSnapshot()
    if (current.anchor.route === route) returnTo(current.anchor, missing)
    else if (route === 'main' || route === 'work') {
      document.querySelector(route === 'work' ? '.bt-work-filter' : '#main-message')?.focus({ preventScroll: true })
    }
  }

  function reset() {
    visit++
    origin.set(null)
    selected.set(null)
    close(false)
  }

  const gone = () => {
    if (active) closeTab(active.id, true)
    report(new Error(t(unavailable)))
  }

  function revoked(error) {
    if (['GRANT_DENIED', 'SOURCE_SCOPE_DENIED', 'ENVIRONMENT_DENIED'].includes(error.code)) {
      if (active) clearResults(active.target)
      return true
    }
    if (!revoke(error) && !['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
      'INSTANCE_NOT_AUTHORIZED', 'HTTP_401', 'HTTP_403'].includes(error.code)) return false
    reset()
    return true
  }

  function showSection(section, evidence) {
    if (!active) return
    active.section = active.section === section ? undefined : section
    active.evidence = evidence
    const expanded = active.section
    const loading = expanded === 'resultReview' || expanded === 'migration'
    selection.set(state => ({ ...state, section: expanded, loading, evidence }))
    if (loading) void read()
  }

  function clearResults(target) {
    const matches = entry => entry.kind && entry.target.workItemId === target.workItemId && entry.target.conversationId === target.conversationId
    for (const entry of entries.values()) if (entry !== active && matches(entry)) entries.delete(entry.id)
    if (active && matches(active)) closeTab(active.id, true)
    else publishTabs()
  }

  function openResult(version, kind = 'result') {
    const parent = active
    const detail = selection.getSnapshot()?.detail
    const report = reviewReport(detail, version)
    if (!parent || !report) return
    const result = previewSelection(version)
    const existing = [...entries.values()].find(entry => entry.kind === kind && samePreview(entry.result, result)
      && entry.target.conversationId === detail.conversationId && entry.target.mainId === detail.mainId
      && entry.assignmentId === report.assignmentId && entry.generation === detail.assignment?.generation)
    if (existing === active) return
    const current = existing ?? { target: parent.target, scope, snapshot: parent.snapshot, kind,
      title: [version.artifact?.path || (kind === 'result' ? detail.goal : t('Read report sources')),
        version.reportId, version.resultVersion.slice(0, 12)].join(' · '),
      version: parent.version, revision: parent.revision, result, assignmentId: report.assignmentId,
      generation: detail.assignment?.generation, section: 'resultReview' }
    current.rootId = parent.rootId ?? parent.id
    current.returnId = parent.kind === 'preview' ? parent.returnId : parent.id
    current.anchor = parent.anchor
    current.evidence = { reportId: version.reportId, resultVersion: version.resultVersion, criterionId: version.criterionId }
    visit++
    display(current, false)
  }

  function openPreview(version) {
    openResult(version, 'preview')
  }

  function openDelivery() {
    const parent = active
    const detail = selection.getSnapshot()?.detail
    if (!parent || parent.kind || !detail?.ticketId || detail.intake !== 'accepted') return
    const existing = [...entries.values()].find(entry => entry.kind === 'delivery' && entry.target.ticketId === parent.target.ticketId
      && entry.target.conversationId === parent.target.conversationId && entry.target.workItemId === parent.target.workItemId
      && entry.generation === detail.assignment?.generation && entry.version === detail.directionVersion)
    const current = existing ?? { target: parent.target, scope, snapshot: parent.snapshot, kind: 'delivery',
      title: t('Delivery review') + ' · ' + detail.goal, version: detail.directionVersion, revision: parent.revision,
      generation: detail.assignment?.generation, section: 'delivery', rootId: parent.id, anchor: parent.anchor }
    current.rootId = parent.id
    current.anchor = parent.anchor
    visit++
    display(current, false)
  }

  function backToWork() {
    const current = active
    if (!current?.kind) return
    const parent = entries.get(current.returnId) ?? entries.get(current.rootId) ?? [...entries.values()].find(entry =>
      !entry.kind && entry.target.workItemId === current.target.workItemId && entry.target.conversationId === current.target.conversationId)
    if (parent) return selectTab(parent.id)
    const { anchor, target, version, revision, snapshot } = current
    visit++
    display({ anchor, target, version, revision, snapshot, scope, title: selection.getSnapshot()?.detail?.goal || target.workItemId,
      section: current.section, evidence: current.evidence }, false)
  }

  function permissions() {
    const { connection } = view.getSnapshot()
    const remote = Boolean(connection?.connected)
    return { remote, scope, canCommand: !remote || Boolean(connection.capabilities?.includes('command')) }
  }

  async function changedWork({ migrationCommandId } = {}) {
    const current = active
    if (!current) return
    await refreshWork?.(view.getSnapshot().binding)
    if (active === current) return read(migrationCommandId)
  }

  async function showMcpCapability(item, trigger) {
    const current = active
    if (!current || permissions().remote || !openCapability || !item.capabilityId && item.mode !== 'direct') return
    const { instanceId, workItemId } = current.target
    const history = await call('capability-mcp-history', { instanceId, workItemId, ticketId: item.work.ticketId,
      ...(item.capabilityId ? { id: item.capabilityId } : { host: true }), limit: 1 })
    if (active !== current || current.scope !== scope || current.section !== 'mcp' || permissions().remote) return
    if (!history.items.length) throw new Error(t('MCP activity is unavailable.'))
    openCapability(item.capabilityId ? { initialPage: 'access', initialId: item.capabilityId } : { initialPage: 'mcp' }, trigger)
  }

  async function read(migrationCommandId) {
    const current = active
    if (!current || !canRead(view.getSnapshot())) return
    flight?.abort()
    const request = new AbortController()
    flight = request
    const { target } = current
    try {
      const section = current.section
      const expanded = section === 'resultReview' || section === 'migration'
      const payload = expanded ? { ...target, [section]: true } : target
      if (section === 'migration' && typeof migrationCommandId === 'string') payload.migrationCommandId = migrationCommandId
      const detail = await call('work-detail', payload, request.signal)
      if (flight !== request || current !== active) return
      if (!matches(current, detail)) return gone()
      if (!currentVersion(current, detail)) {
        selection.set(state => ({ ...state, detail: null, error: changed }))
        return
      }
      if (section === 'resultReview' && detail.resultReview?.summary?.restricted) {
        clearResults(current.target)
        if (current !== active) return
        current.reading = {}
        current.evidence = undefined
      }
      if (current.kind && (current.result && reviewReport(detail, current.result)?.assignmentId !== current.assignmentId
        || current.generation !== detail.assignment?.generation || current.kind === 'delivery' && detail.intake !== 'accepted')) {
        closeTab(current.id, true)
        report(new Error(t('The selected report is unavailable.')))
        return
      }
      current.expectedGeneration = current.expectedAssignment = undefined
      if (!current.kind && detail.goal && detail.goal !== current.title) {
        current.title = detail.goal
        publishTabs()
      }
      if (current.generation !== detail.assignment?.generation) {
        if (current.generation) {
          current.reading = {}
          current.evidence = current.reviewVersion = current.previousReview = undefined
        }
        current.generation = detail.assignment?.generation
      }
      if (section === 'resultReview' && detail.resultReview?.summary && !detail.resultReview.summary.restricted) {
        const version = detail.resultReview.version
        const prior = current.reviewVersion
        if (prior && (prior.directionVersion !== detail.directionVersion || prior.reportId !== version?.reportId
          || prior.resultVersion !== version?.resultVersion)) {
          current.previousReview = prior
          if (!current.kind) current.reading = {}
        }
        if (version) current.reviewVersion = version
      } else {
        current.reviewVersion = current.previousReview = undefined
      }
      selection.set(state => ({ ...state, detail, reading: current.reading, evidence: current.evidence,
        previousReview: current.previousReview, loading: false, error: '' }))
      return detail
    } catch (error) {
      if (flight !== request || current !== active || revoked(error)) return
      if (missingWork(error)) return gone()
      const message = ['UNAVAILABLE', 'HTTP_404', 'DELEGATION_UNAVAILABLE', 'UNSUPPORTED_CAPABILITY'].includes(error.code) ? 'This Host does not provide work details.'
        : error.code === 'WORK_VERSION_CHANGED' ? changed : 'Could not load work details.'
      selection.set(state => ({ ...state, detail: null, error: message }))
    } finally {
      if (flight === request) {
        flight = undefined
        nextRead = Date.now() + 5000
      }
    }
  }

  function openTab(sessionId, key, destination, expanded) {
    // The public float operation takes a rectangle only when moving a docked tab.
    const place = destination === 'float' && mode !== 'float' && sidebar.float && sidebar.active && sidebar.toggleExpanded
    const host = place ? 'sidebar' : destination
    mode = destination
    sidebar.openContent(detailKind, { selection: key }, { key: 'selection', destination: host })
    const opened = sidebar.active?.()
    if (opened?.kind !== detailKind) return
    openingTab = { id: opened.id, sessionId }
    if (host === 'sidebar' && expanded === false && sidebar.toggleExpanded) expandedByDetail = openingTab
    if (place) {
      // An expanded dock automatically backfills its empty pane with Start when the last tab floats.
      restoreSidebar()
      sidebar.float(opened.id, { x: window.innerWidth - 336, y: 20, width: 336, height: Math.max(1, window.innerHeight - 40) })
    }
  }

  function present(reveal = false) {
    const state = view.getSnapshot()
    if (!active || !canRead(state)) return
    if (state.route !== 'main' || state.connection?.connected || state.binding.mainSessionMode === 'product-history'
      || !state.binding.mainSessionId || sidebar?.mounted?.getSnapshot() !== state.binding.mainSessionId) {
      if (mode) {
        releaseTab()
        selection.set(snapshot => ({ ...snapshot, native: false }))
      }
      return
    }
    // Keep the current dock and its reading position under the settings overlay.
    if (state.settingsOpen || !reveal && tab && !tab.visible) return
    const center = document.querySelector('[data-conversation-scroll]')?.clientWidth
    const expanded = sidebar.isExpanded?.()
    // Moving the tab to a float widens the conversation again. Wait for room to dock before moving it back.
    if (expanded && center) minDockWidth = window.innerWidth + 600 - center
    const cramped = !expanded && center && center < 900
    const destination = window.innerWidth < Math.max(1280, minDockWidth) || cramped ? 'float' : 'sidebar'
    if (!reveal && mode === destination) return
    const key = ++navigation
    selection.set(snapshot => ({ ...snapshot, native: true, key }))
    try { openTab(state.binding.mainSessionId, key, destination, expanded) }
    catch (error) { close(); report(error) }
  }

  function schedulePresentation() {
    if (presentationFrame !== undefined) return
    presentationFrame = window.requestAnimationFrame(() => {
      presentationFrame = undefined
      present()
    })
  }

  function display(current, reveal = true, focusTab = false) {
    if (!canRead(view.getSnapshot()) || current.scope !== scope) return
    const previous = selection.getSnapshot()
    if (!current.id) {
      current.id = ++sequence
      current.reading = {}
      entries.set(current.id, current)
      publishTabs()
    }
    active = current
    current.lastVisit = ++lastVisit
    active.route = view.getSnapshot().route
    active.settingsOpen = view.getSnapshot().settingsOpen
    next = undefined
    selected.set(current.target.workItemId)
    selection.set({ id: current.id, kind: current.kind, result: current.result,
      target: current.target, reading: current.reading, focusTab, pinned: !reveal && previous?.pinned,
      native: Boolean(previous?.native), key: previous?.key, detail: null, error: '', section: current.section, evidence: current.evidence })
    present(reveal)
    void read()
  }

  function selectTab(id, focusTab = false) {
    const current = entries.get(id)
    if (!current || current === active) return
    if (!updateSnapshot(current, view.getSnapshot())) return closeTab(id, true)
    visit++
    display(current, false, focusTab)
  }

  function moveTab(id, targetId, after) {
    const current = entries.get(id)
    if (!current || id === targetId || !entries.has(targetId)) return
    const order = [...entries.values()].filter(entry => entry !== current)
    const index = order.findIndex(entry => entry.id === targetId)
    order.splice(after ? index + 1 : index, 0, current)
    entries.clear()
    for (const entry of order) entries.set(entry.id, entry)
    publishTabs()
  }

  function closeTab(id, missing = false, focusTab = false) {
    const current = entries.get(id)
    if (!current) return
    entries.delete(id)
    if (next === current) {
      next = undefined
      selected.set(active.target.workItemId)
      selection.set(state => ({ ...state, pendingSelection: false }))
    }
    if (current === active) {
      let fallback
      for (const entry of entries.values()) {
        if (!updateSnapshot(entry, view.getSnapshot())) entries.delete(entry.id)
        else if (!fallback || entry.lastVisit > fallback.lastVisit) fallback = entry
      }
      if (!fallback) {
        if (missing) selected.set(null)
        return close(true, missing)
      }
      visit++
      display(fallback, false, focusTab)
    }
    publishTabs()
  }

  function open(node, item, position) {
    const state = view.getSnapshot()
    if (!canRead(state) || !item.workItemId || item.instanceId && item.instanceId !== state.binding.instanceId) return
    if (!sidebar && node.closest('.bt-native-turn-cards')) {
      report(new Error(t('This Host does not provide work details.')))
      return
    }
    const { instanceId } = state.binding
    const mainId = item.mainId ?? state.binding.mainId
    const target = { instanceId, conversationId: item.conversationId ?? state.conversationId ?? 'main', workItemId: item.workItemId,
      ...(mainId ? { mainId } : {}), ...(item.workBriefId ? { workBriefId: item.workBriefId } : {}),
      ...(item.ticketId ? { ticketId: item.ticketId } : {}) }
    const snapshot = workSnapshot(state, target)
    const existing = [...entries.values()].find(entry => !entry.kind && entry.target.workItemId === target.workItemId
      && entry.target.conversationId === target.conversationId && entry.target.mainId === target.mainId)
    if (snapshot.conflict || existing && ['workBriefId', 'ticketId'].some(key =>
      target[key] && existing.target[key] && target[key] !== existing.target[key])) {
      report(new Error(t(unavailable)))
      return
    }
    const current = existing ?? { target, scope, snapshot, title: item.goal || snapshot.row?.goal || snapshot.card?.brief.goal || item.workItemId,
      version: 0, revision: 0 }
    if (existing) current.target = { ...existing.target, ...target }
    current.anchor = capture(node, item.workItemId, state.route, position)
    current.snapshot = snapshot
    current.version = Math.max(current.version, item.directionVersion ?? 0, snapshot.version)
    current.revision = Math.max(current.revision, snapshot.assignment?.revision ?? 0)
    current.expectedGeneration = item.generation
    current.expectedAssignment = item.assignmentId
    if (item.section) {
      current.section = item.section
      current.evidence = item.reportId ? { reportId: item.reportId, resultVersion: item.resultVersion,
        assignmentId: item.assignmentId, directionVersion: item.directionVersion } : undefined
    }
    visit++
    origin.set(null)
    selected.set(item.workItemId)
    if (selection.getSnapshot()?.pinned) {
      next = active === current ? undefined : current
      selection.set(snapshot => ({ ...snapshot, pendingSelection: Boolean(next) }))
      if (tab && !tab.visible) present(true)
      return
    }
    display(current)
  }

  function pin() {
    if (next) return display(next)
    if (!active) return
    selection.set(state => ({ ...state, pinned: !state.pinned }))
  }

  function updateSnapshot(current, state) {
    const previous = current.snapshot
    const snapshot = workSnapshot(state, current.target)
    const samePage = current.anchor.position?.criteria.getSnapshot() === current.anchor.criteria
    if (snapshot.conflict || previous.row && !snapshot.row && samePage && current.anchor.route === 'work'
      || previous.card && !snapshot.card && current.anchor.route === 'main'
      || current.kind && snapshot.generation && snapshot.generation !== current.generation) return false
    current.snapshot = snapshot
    current.version = Math.max(snapshot.version, current.version)
    current.revision = Math.max(snapshot.assignment?.revision ?? 0, current.revision)
    return true
  }

  function sync() {
    const state = view.getSnapshot()
    const refreshed = state.works !== lastWorks || state.boardItems !== lastBoard
    lastWorks = state.works
    lastBoard = state.boardItems
    const currentScope = scopeKey(state)
    if (currentScope !== scope) {
      scope = currentScope
      reset()
      return
    }
    const entry = origin.getSnapshot()
    if (entry) {
      if (state.route !== 'main') return reset()
      if (refreshed && (!updateSnapshot(entry.current, state) || !entry.adjustment && entry.current.snapshot.card?.brief.mainMessageId
        && entry.current.snapshot.card.brief.mainMessageId !== entry.messageId)) {
        reset()
        if (entry.anchor.route !== state.route) navigate(entry.anchor.route)
        returnTo(entry.anchor, true)
        report(new Error(t(unavailable)))
      } else if (entry.fallback && !originalRow(state, entry) && entry.fallback !== t('Original message link unavailable.')) {
        origin.set({ ...entry, fallback: t('Original message link unavailable.') })
      }
      return
    }
    if (!active) return
    const moved = state.route !== active.route
    if (moved && !selection.getSnapshot().pinned) return close(false)
    if (moved || state.settingsOpen !== active.settingsOpen) {
      visit++
      active.route = state.route
      active.settingsOpen = state.settingsOpen
      if (state.route === 'main' && !state.settingsOpen) schedulePresentation()
      else present()
    }
    if (!refreshed && !moved) return
    for (const entry of entries.values()) {
      if (entry === active || entry === next) continue
      if (!updateSnapshot(entry, state)) closeTab(entry.id, true)
    }
    if (next && !updateSnapshot(next, state)) {
      if (next.id) closeTab(next.id, true)
      next = undefined
      selected.set(active.target.workItemId)
      selection.set(snapshot => ({ ...snapshot, pendingSelection: false }))
      report(new Error(t(unavailable)))
    }
    const previous = active.snapshot
    if (!updateSnapshot(active, state)) return gone()
    if (previous.key !== active.snapshot.key) {
      // Preserve the editor while refreshing. It invalidates the selection on a changed result.
      if (active.section !== 'resultReview' || previous.generation !== active.snapshot.generation) {
        selection.set(snapshot => ({ ...snapshot, detail: null, error: '' }))
      }
      void read()
    }
  }

  function openOriginal() { return openMessage() }

  function openAdjustment({ messageId }) { return openMessage(messageId) }

  async function openMessage(adjustment) {
    const current = active
    const visitId = visit
    const message = detail => adjustment ? detail?.resultReview?.adjustment?.history?.find(row => row.messageId === adjustment) : detail
    const previous = message(selection.getSnapshot()?.detail)
    if (!previous?.messageId) return
    const detail = message(await read())
    if (visitId !== visit || current !== active) return
    if (!detail?.messageId) return report(new Error(t('Original message link unavailable.')))
    if (detail.messageId !== previous.messageId || detail.messageSequence !== previous.messageSequence) return gone()
    const tabsBeforeReturn = [...entries.values()]
    close(false)
    if (view.getSnapshot().route !== 'main') navigate('main')
    if (visitId !== visit || scope !== current.scope) return
    const entry = { anchor: current.anchor, current, adjustment, messageId: detail.messageId,
      messageSequence: detail.messageSequence, tabs: tabsBeforeReturn }
    origin.set(entry)
    const valid = () => visit === visitId && origin.getSnapshot()?.current === current && !view.getSnapshot().settingsOpen
    while (valid() && !originalRow(view.getSnapshot(), entry)) {
      const before = view.getSnapshot().messageBefore
      if (!before || before <= detail.messageSequence) break
      try { await earlier() } catch (error) {
        if (!valid() || revoked(error)) return
        break
      }
      if (view.getSnapshot().messageBefore >= before) break
    }
    const locate = attempts => requestAnimationFrame(() => {
      if (!valid()) return
      const row = originalRow(view.getSnapshot(), entry)
      const target = row && originalTarget(row.id)
      if (target) {
        focusOriginal(target, () => valid() && originalRow(view.getSnapshot(), entry))
      } else if (row && attempts > 0) {
        locate(attempts - 1)
      } else {
        origin.set({ ...entry, fallback: row?.text || t('Original message link unavailable.') })
        document.querySelector('.bt-work-return button')?.focus({ preventScroll: true })
      }
    })
    locate(2)
  }

  async function back() {
    const entry = origin.getSnapshot()
    if (!entry || flight) return
    const { current, anchor } = entry
    const request = new AbortController()
    flight = request
    let missing = false
    try {
      const detail = await call('work-detail', current.target, request.signal)
      if (flight !== request || origin.getSnapshot()?.current !== current) return
      missing = !matches(current, detail)
      if (!missing && !currentVersion(current, detail)) report(new Error(t(changed)))
    } catch (error) {
      if (flight !== request || origin.getSnapshot()?.current !== current || revoked(error)) return
      missing = missingWork(error)
      if (!missing) {
        report(new Error(t(error.code === 'WORK_VERSION_CHANGED' ? changed : 'Could not load work details.')))
        return
      }
    } finally {
      if (flight === request) flight = undefined
    }
    origin.set(null)
    if (anchor.route !== view.getSnapshot().route) navigate(anchor.route)
    if (!missing && entries.size === 0 && entry.current.scope === scope) {
      for (const tab of entry.tabs) {
        if (updateSnapshot(tab, view.getSnapshot())) entries.set(tab.id, tab)
      }
      publishTabs()
    }
    returnTo(anchor, missing)
    if (missing) report(new Error(t(unavailable)))
  }

  function bindTab(owner) {
    const key = owner.navigation?.params?.selection
    const snapshot = selection.getSnapshot()
    if (!snapshot?.native || owner.signal.aborted || key !== snapshot.key) return
    unwatchTab?.()
    openingTab = undefined
    tab = owner
    if (!owner.visible) expandedByDetail = undefined
    const removed = () => {
      if (tab?.signal !== owner.signal || key !== selection.getSnapshot()?.key) return
      tab = undefined
      close(owner.visible)
    }
    owner.signal.addEventListener('abort', removed, { once: true })
    unwatchTab = () => owner.signal.removeEventListener('abort', removed)
    const unbind = owner.actions.bindCommands?.({ refresh: () => {
      if (tab === owner && key === selection.getSnapshot()?.key) void read()
    } })
    const center = owner.visible ? document.querySelector('[data-conversation-scroll]') : null
    const observer = center && window.ResizeObserver && new window.ResizeObserver(schedulePresentation)
    observer?.observe(center)
    return () => {
      unbind?.()
      observer?.disconnect()
    }
  }

  function install(controller) {
    sidebar = controller
    scope = scopeKey(view.getSnapshot())
    const unsubscribe = view.subscribe(sync)
    const mounted = sidebar?.mounted?.subscribe(() => {
      const sessionId = sidebar.mounted.getSnapshot()
      const state = view.getSnapshot()
      if (sessionId && state.route === 'main' && !state.connection?.connected && state.binding?.mainSessionMode !== 'product-history'
        && sessionId !== state.binding?.mainSessionId) return reset()
      schedulePresentation()
    })
    window.addEventListener('resize', schedulePresentation)
    return () => {
      unsubscribe()
      mounted?.()
      window.removeEventListener('resize', schedulePresentation)
      if (presentationFrame !== undefined) window.cancelAnimationFrame(presentationFrame)
      presentationFrame = undefined
      reset()
      sidebar = undefined
    }
  }

  function poll() {
    if (!active || flight || Date.now() < nextRead || view.getSnapshot().settingsOpen) return
    if (active.route === 'work' || active.route === 'collaboration' || active.route === 'main' && (!mode || tab?.visible)) void read()
  }

  return { selection, selected, origin, tabs, selectTab, closeTab, moveTab, open, close, pin, read, openOriginal, openAdjustment, back, bindTab, install, reset, poll,
    showSection, permissions, call, revoked, changedWork, openDecision, openSource, openWork, openResult, openPreview, openDelivery, backToWork,
    showMcpCapability }
}
