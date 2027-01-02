import { createElement as h, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArchiveIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, CloseIcon, PinIcon, PinMarkIcon, SlidersIcon, SwitchIcon } from './icons.js'
import { CopyText } from './product-chat.js'
import { hostText, t } from './i18n.js'
import { workStatusCopy, workStatusMark } from './work-feedback.js'
import { WorkDirection, WORK_DIRECTION_CSS } from './work-direction.js'
import { WorkControl, WORK_CONTROL_CSS } from './work-control.js'
import { FollowUpSummary } from './follow-up-summary.js'
import { McpActivity } from './mcp-activity.js'
import { WorkMigration } from './work-migration.js'
import { ResultReview, RESULT_REVIEW_CSS } from './result-review.js'
import { ResultPreviewTab, RESULT_PREVIEW_CSS } from './result-preview.js'
import { ResultAdjustment, RESULT_ADJUSTMENT_CSS } from './result-adjustment.js'
import { DeliveryReview, DELIVERY_REVIEW_CSS } from './delivery-review.js'
import { BoardPosition } from './work-board.js'
import { detailKind, detailTabId } from './work-detail-state.js'
import { DetailTabs, useReadingPosition, DETAIL_TABS_CSS } from './work-detail-tabs.js'

const useSource = source => useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)

export function WorkDetailButton({ details, item }) {
  const selection = useSource(details.selection)
  const selected = useSource(details.selected)
  const position = useContext(BoardPosition)
  if (!item.workItemId) return null
  const expanded = selection?.target.workItemId === item.workItemId
  const review = item.reportId && item.status === 'reported' && !item.resultReview?.restricted && !item.section
  return h('button', { type: 'button', className: 'bt-soft bt-work-open', 'data-open-work': item.workItemId,
    'aria-label': t('View details for {goal}', { goal: item.goal }), 'aria-expanded': expanded,
    'aria-current': selected === item.workItemId ? 'true' : undefined,
    onClick: event => details.open(event.currentTarget, review ? { ...item, section: 'resultReview' } : item, position) },
  expanded && selection.pinned ? h(PinMarkIcon) : null, t('Work details'), h(ChevronRightIcon))
}

export function WorkReturn({ details, messageId }) {
  const entry = useSource(details.origin)
  if (!entry || messageId && messageId !== entry.messageId) return null
  const button = h('button', { type: 'button', className: 'bt-soft', onClick: details.back,
    'data-work-original': messageId }, h(ChevronLeftIcon), t(entry.anchor.route === 'work' ? 'Back to work list' : 'Back to delegation'))
  if (messageId) return button
  return h('div', { className: 'bt-work-return' }, button,
    entry.fallback ? h('blockquote', null, entry.fallback) : null)
}

function Review({ selection, details }) {
  const { detail, kind, result, reading, previousReview, evidence } = selection
  const { remote, canCommand, scope } = details.permissions()
  const { call, changedWork, revoked, openPreview, openResult, read } = details
  const canConfirm = !remote && canCommand
  return h('div', null,
    h(ResultReview, { detail, call, onPreview: openPreview, onRefresh: changedWork, onRevoked: revoked,
      canConfirm, previous: previousReview, evidence, version: kind === 'result' ? result : undefined,
      reading, onVersion: kind ? undefined : openResult, onVerify: read }),
    !kind && canConfirm ? h(ResultAdjustment, { review: detail.resultReview, call, scope, onRefresh: changedWork,
      onRevoked: revoked, onOpenMain: details.openAdjustment, onOpenWork: details.openWork }) : null)
}

function WorkSections({ selection, details }) {
  const { detail, section, loading } = selection
  const { call, changedWork, revoked } = details
  const { remote, canCommand, scope } = details.permissions()
  const accepted = detail.ticketId && detail.intake === 'accepted'
  const controls = detail.ticketId || detail.intake === 'routing' && !remote && canCommand
  if (!controls) return null
  const execution = [
    ['control', t('Work controls'), SlidersIcon, h(WorkControl, { detail, call, scope, remote, canCommand, onChanged: changedWork, onRevoked: revoked,
      onOpenDecision: details.openDecision, onOpenEvidence: evidence => details.showSection('resultReview', evidence) })],
    accepted && ['direction', t('Direction history'), ClockIcon, h(WorkDirection, { detail, call, scope, readOnly: !canCommand, onRefresh: changedWork })],
    accepted && !remote && ['mcp', t('MCP activity'), ClockIcon, h(McpActivity, { key: detail.ticketId, instanceId: detail.instanceId, detail, call,
      onOpenCapability: details.showMcpCapability })],
    accepted && !remote && ['followUps', t('Follow-up summary'), ClockIcon,
      h(FollowUpSummary, { key: detail.ticketId, instanceId: detail.instanceId, detail, call, readOnly: !canCommand,
        onWorkControl: () => details.showSection('control'), onChanged: changedWork, onRevoked: revoked })],
    accepted && ['migration', t('Execution Environment handoff'), SwitchIcon, h(WorkMigration, { detail, call, scope, canCommand,
      reading: selection.reading, refresh: changedWork, revoke: revoked })],
  ]
  const results = [
    accepted && ['resultReview', t('Result review'), CheckIcon, h(Review, { selection, details })],
    accepted && ['delivery', t('Delivery review'), ArchiveIcon, h('div', null,
      h('button', { type: 'button', className: 'bt-soft', onClick: details.openDelivery }, t('Open delivery tab')),
      h(DeliveryReview, { detail, call, scope, canCommand, onRevoked: revoked }))],
  ]
  const panels = workStatusMark(detail.status) === 'done' ? results.concat(execution) : execution.concat(results)
  return h('div', { className: 'bt-detail-sections' }, panels.map(panel => {
    if (!panel) return null
    const [key, label, Icon, contents] = panel
    const expanded = section === key
    return h('div', { key },
      h('button', { type: 'button', 'data-work-section': key, 'aria-expanded': expanded,
        onClick: () => details.showSection(key) }, h(Icon), label, h(ChevronRightIcon)),
      expanded ? loading ? h('p', { role: 'status' }, t('Loading…')) : contents : null)
  }))
}

function WorkFacts({ selection, details, visible }) {
  const { detail } = selection
  const reading = useReadingPosition(selection.reading, visible, selection.focusTab)
  if (selection.kind === 'delivery') {
    const { canCommand, scope } = details.permissions()
    return h('div', { ...reading, className: 'bt-detail-body', tabIndex: 0 },
      h('h2', null, detail.goal), h(DeliveryReview, { detail, call: details.call, scope, canCommand, onRevoked: details.revoked }))
  }
  if (selection.kind === 'result') {
    return h('div', { ...reading, className: 'bt-detail-body', tabIndex: 0 },
      h('h2', null, detail.goal), h(Review, { selection, details }))
  }
  const { assignment, environment, project, direction, directionVersion } = detail
  const state = { pending: 'Assigned', running: 'Running work', stopping: 'Stopping…', ended: 'Execution ended' }
  const target = { 'local-only': 'Local', 'remote-only': 'Remote', auto: 'Automatic selection' }
  const actor = assignment ? `Worker · ${t(state[assignment.state] ?? 'Status unconfirmed')}` : t('No assignment recorded')
  const place = environment ? [t(environment.kind === 'remote' ? 'Remote' : 'Local'), environment.deviceId, environment.root]
    : [target[detail.target] ? t(target[detail.target]) : null, detail.directory]
  const technical = JSON.stringify({ instanceId: detail.instanceId, conversationId: detail.conversationId, mainId: detail.mainId,
    messageId: detail.messageId, workBriefId: detail.workBriefId, workItemId: detail.workItemId, ticketId: detail.ticketId,
    directionVersion, assignmentId: assignment?.id, generation: assignment?.generation, sessionId: assignment?.sessionId,
    environmentId: environment?.id, workspaceId: project?.workspaceId, projectId: project?.projectId }, null, 2)
  const fact = (label, content) => h('div', null, h('dt', null, t(label)), h('dd', null, content || t('Not recorded')))
  return h('div', { ...reading, className: 'bt-detail-body', tabIndex: 0 },
    h('h2', null, detail.goal || t('Work item')),
    h('div', { className: 'bt-detail-status', 'data-mark': workStatusMark(detail.status) }, workStatusCopy(detail.status), directionVersion
      ? h('span', null, t('Direction v{version}', { version: directionVersion })) : null),
    detail.intake === 'missing' ? h('p', null, t('Work receipt unavailable.')) : null,
    detail.reason ? h('p', null, hostText(detail.reason)) : null,
    detail.nextStep ? h('dl', { className: 'bt-detail-next' }, fact('Next step', hostText(detail.nextStep))) : null,
    detail.adjustmentOrigin && details.openWork ? h('button', { type: 'button', className: 'bt-soft bt-detail-original',
      onClick: () => details.openWork(detail.adjustmentOrigin) }, t('Open original result'), ' · ',
      t('Direction v{version}', { version: detail.adjustmentOrigin.directionVersion }), h(ChevronRightIcon)) : null,
    h(WorkSections, { selection, details }),
    h('dl', { className: 'bt-detail-facts' },
      fact('Acceptance criteria', detail.acceptanceCriteria),
      fact('Work brief', detail.briefGoal),
      fact('Current direction', direction?.text || (directionVersion === 1 ? t('Original requirements') : null)),
      fact('Constraints', detail.constraints),
      fact('Execution by', actor), fact('Execution location', place.filter(Boolean).join(' · ')),
      project ? fact('Original project', [project.workspaceName, project.projectName].filter(Boolean).join(' / ')) : null),
    detail.ticketId && details.openSource ? h('button', { type: 'button', className: 'bt-soft bt-detail-original',
      onClick: event => details.openSource({ ticketId: detail.ticketId }, event.currentTarget) }, t('Sources'), h(ChevronRightIcon)) : null,
    detail.messageId ? h('button', { type: 'button', className: 'bt-soft bt-detail-original', onClick: details.openOriginal },
      t('Open original message'), h(ChevronRightIcon)) : h('p', null, t('Original message link unavailable.')),
    h('details', null, h('summary', null, t('Technical details')), h('pre', null, technical),
      h(CopyText, { text: technical, label: t('Copy details') })))
}

function WorkDetail({ details, selection, visible = true }) {
  const { detail, pinned, error, target, pendingSelection } = selection
  const title = useRef(null)
  const prefix = useId()
  const current = prefix + '-' + selection.id
  useLayoutEffect(() => {
    if (!visible) return
    if (selection.focusTab) document.getElementById(current)?.focus({ preventScroll: true })
    else if (!title.current.closest('aside').querySelector('.bt-detail-body')?.contains(document.activeElement)) {
      title.current.focus({ preventScroll: true })
    }
  }, [current, visible, selection.focusTab])
  const pin = t(pinned ? 'Unpin work details' : 'Pin work details')
  const heading = t(({ delivery: 'Delivery review', result: 'Result review', preview: 'Read-only result preview' })[selection.kind] ?? 'Work details')
  return h('aside', { className: 'bt-work-detail', 'aria-label': heading, 'data-work-detail': target.workItemId,
    'data-direction-version': detail?.directionVersion, onKeyDown: event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (selection.kind) details.backToWork()
      else details.close()
    } },
  h('header', null, h('h1', { tabIndex: -1, ref: title }, heading),
    selection.kind ? null : h('button', { type: 'button', 'aria-pressed': pinned, 'aria-label': pin, title: pin, onClick: details.pin }, h(pinned ? PinMarkIcon : PinIcon)),
    h('button', { type: 'button', 'aria-label': t('Close details'), title: t('Close details'),
      onClick: () => selection.kind ? details.closeTab(selection.id) : details.close() }, h(CloseIcon))),
  h(DetailTabs, { details, selection, prefix }),
  selection.kind ? h('div', { className: 'bt-detail-result-path' },
    h('span', null, selection.result ? t('Direction v{version}', { version: selection.result.directionVersion }) + ' · ' + selection.result.reportId
      : detail?.directionVersion ? t('Direction v{version}', { version: detail.directionVersion }) : null),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: details.backToWork },
      h(ChevronLeftIcon), t('Back to work details'))) : null,
  pendingSelection ? h('p', { role: 'status', className: 'bt-detail-note' }, t('Unpin to follow the selected work item.')) : null,
  h('div', { className: 'bt-detail-page', role: 'tabpanel', id: current + '-panel', 'aria-labelledby': current },
  error ? h('div', { role: 'alert', className: 'bt-detail-note' }, t(error),
    h('button', { type: 'button', className: 'bt-soft', onClick: details.read }, t('Retry'))) : null,
  selection.kind === 'preview' && detail ? h(ResultPreviewTab, { key: current, details, selection })
    : detail ? h(WorkFacts, { key: current + ':' + detail.assignment?.generation, selection, details, visible })
    : !error ? h('p', { role: 'status', className: 'bt-detail-note' }, t('Loading…')) : null))
}

// Global main panels have no mounted Session. They share the tab body and use their own available column width.
const widthKey = 'ds-superagent:work-detail-width'
function storedWidth() {
  try {
    const width = Number(localStorage.getItem(widthKey))
    if (width >= 300 && width <= 480) return width
  } catch { /* Width preferences are optional. */ }
  return 336
}

function DetailColumn({ details, selection }) {
  const column = useRef(null)
  const [width, setWidth] = useState(storedWidth)
  const [limit, setLimit] = useState(480)
  useLayoutEffect(() => {
    const frame = column.current.parentElement
    const measure = () => {
      const overlay = window.innerWidth < 1280 || frame.clientWidth < 900
      setLimit(overlay ? 480 : Math.min(480, frame.clientWidth - 600))
    }
    const observer = window.ResizeObserver && new window.ResizeObserver(measure)
    observer?.observe(frame)
    window.addEventListener('resize', measure)
    measure()
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])
  const size = Math.min(width, limit)
  const resize = value => {
    const next = Math.max(300, Math.min(limit, Math.round(value)))
    setWidth(next)
    return next
  }
  const save = value => {
    try { localStorage.setItem(widthKey, String(value)) } catch { /* Optional preference. */ }
  }
  return h('div', { className: 'bt-detail-column', ref: column, style: { '--bt-detail-width': `${size}px` } },
    h('div', { role: 'separator', className: 'bt-detail-resize', 'aria-label': t('Resize work details'), tabIndex: 0,
      'aria-orientation': 'vertical', 'aria-valuenow': size, 'aria-valuemin': 300, 'aria-valuemax': limit,
      onKeyDown: event => {
        if (event.nativeEvent.isComposing || event.defaultPrevented) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          details.close()
          return
        }
        const steps = { ArrowLeft: size + 16, ArrowRight: size - 16, Home: 300, End: limit }
        if (!Object.hasOwn(steps, event.key)) return
        event.preventDefault()
        save(resize(steps[event.key]))
      },
      onPointerDown: event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId) },
      onPointerMove: event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(column.current.getBoundingClientRect().right - event.clientX)
      }, onLostPointerCapture: () => save(size) }),
    h(WorkDetail, { details, selection }))
}

export function WorkDetailFrame({ details, children, work = false }) {
  const selection = useSource(details.selection)
  return h('div', { className: 'bt-detail-frame' }, children,
    selection && (work || !selection.native) ? h(DetailColumn, { details, selection }) : null)
}

export function installWorkDetails(ctx, details) {
  const controller = ctx.get('sidebarRight') ?? ctx.sidebarRight
  const tabs = ctx.get('sidebarRightTabs') ?? ctx.sidebarRightTabs
  if (!controller?.openContent || !tabs?.register) return details.install()
  const unregister = tabs.register({ id: detailTabId, kind: detailKind, title: () => t('Work details'), keepMounted: true })
  const slot = 'sidebar.right.pane.tab'
  const Body = ({ useTabInfo }) => {
    const { tab } = useTabInfo()
    const selection = useSource(details.selection)
    const matches = selection?.native && selection.key === tab.navigation?.params?.selection && !tab.signal.aborted
    useLayoutEffect(() => matches ? details.bindTab(tab) : undefined, [matches, tab])
    return matches ? h(WorkDetail, { details, selection, visible: tab.visible }) : null
  }
  const remove = ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: detailTabId }, Body))
  const actions = 'conversation.chat.user-actions'
  const removeOriginal = ctx.slots.inject(actions, () => ctx.slots.register({ name: actions, id: detailTabId },
    ({ messageId }) => messageId ? h(WorkReturn, { details, messageId }) : null))
  const dispose = details.install(controller)
  return () => { dispose(); removeOriginal(); remove(); unregister() }
}

export const WORK_DETAIL_CSS = DETAIL_TABS_CSS + WORK_DIRECTION_CSS + WORK_CONTROL_CSS + DELIVERY_REVIEW_CSS + RESULT_REVIEW_CSS + RESULT_PREVIEW_CSS + RESULT_ADJUSTMENT_CSS + `
.bt-detail-page{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0}
.bt-detail-result-path{display:flex;flex:none;align-items:center;justify-content:space-between;gap:8px;padding:5px 14px;border-bottom:1px solid var(--bt-line);background:var(--bt-sidebar);color:var(--bt-ink-2);font-size:12px}
.bt-detail-result-path .bt-soft{min-height:28px;padding:3px 8px}
.bt-detail-sections{margin:16px 0;min-width:0;padding-top:8px;border-top:1px solid var(--bt-line);overflow-wrap:anywhere}
.bt-detail-sections>div>button{
  display:flex;width:100%;align-items:center;gap:8px;margin-block:4px;padding:10px 8px;
  background:transparent;border:0;border-radius:var(--bt-radius-input);color:var(--bt-ink);
  font:500 var(--bt-font-body)/var(--bt-line-heading) var(--bt-font);text-align:start;cursor:pointer;
  transition:background-color var(--bt-duration-fast),color var(--bt-duration-fast)
}
.bt-detail-sections>div>button:hover{background:var(--bt-surface-soft)}
.bt-detail-sections>div>button svg{width:16px;height:16px;flex:none;color:var(--bt-ink-2)}
.bt-detail-sections>div>button svg:last-child{margin-inline-start:auto}
.bt-detail-sections>div>button[aria-expanded=true]{background:var(--bt-surface-soft);font-weight:600}
.bt-detail-sections>div>button[aria-expanded=true] svg{color:var(--bt-accent-text)}
.bt-detail-sections>div>button[aria-expanded=true] svg:last-child{transform:rotate(90deg)}
.bt-detail-frame{position:relative;display:flex;min-width:0;min-height:0;height:100%;container:bt-detail-frame / inline-size}
.bt-detail-frame>.bt-workbench-panel{flex:1 1 0;min-width:0}
.bt-detail-column{position:relative;flex:none;width:min(var(--bt-detail-width),100% - 600px);height:100%;min-width:300px;max-width:480px;box-sizing:border-box;border-inline-start:1px solid var(--bt-line-2);background:var(--bt-main)}
.bt-detail-resize{position:absolute;left:-5px;top:0;bottom:0;width:10px;touch-action:none;cursor:col-resize;z-index:1}
.bt-detail-resize:is(:hover,:focus-visible)::after{content:'';display:block;width:2px;height:100%;margin-inline:auto;background:var(--bt-focus)}
.bt-work-detail{display:flex;flex-direction:column;min-height:0;min-width:0;height:100%;width:100%;font:var(--bt-font-body)/1.5 var(--bt-font);color:var(--bt-ink);background:var(--bt-surface-raised);overflow-wrap:anywhere}
.bt-work-detail>header{display:flex;align-items:center;gap:4px;min-height:52px;flex:none;padding-inline:20px 12px;border-bottom:1px solid var(--bt-line);box-sizing:border-box}
.bt-work-detail h1,.bt-work-detail h2{margin:0;line-height:1.4;font-size:var(--bt-font-heading);font-weight:600}
.bt-work-detail h1{flex:1;outline:none}
.bt-work-detail h2{font-size:var(--bt-font-title);white-space:pre-wrap}
.bt-work-detail>header button{display:grid;place-items:center;color:var(--bt-ink-2);background:transparent;min-width:32px;height:32px;border:0;cursor:pointer;border-radius:var(--bt-radius-input);transition:background-color var(--bt-duration-fast),color var(--bt-duration-fast)}
.bt-work-detail>header button:hover{color:var(--bt-ink);background:var(--bt-hover)}
.bt-work-detail>header button[aria-pressed=true],.bt-work-open[aria-expanded=true]{background:var(--bt-active);color:var(--bt-accent-text)}
.bt-detail-body{min-height:0;overflow:auto;overscroll-behavior:contain;padding:20px;flex:1;scrollbar-width:thin;scroll-padding-block:16px}
.bt-detail-facts{display:grid;gap:16px;margin:0;padding-block:16px;border-block:1px solid var(--bt-line)}
.bt-detail-next{margin:16px 0 0}
.bt-detail-next>div{display:flex;align-items:baseline;gap:12px}
.bt-detail-next dt{flex:none;max-width:40%}
.bt-detail-body>.bt-detail-next dd{margin:0}
.bt-detail-body>dl dt,.bt-detail-note,.bt-detail-body>p{color:var(--bt-ink-2);font-size:13px;line-height:20px}
.bt-detail-note{padding:8px 16px;margin:0;background:var(--bt-sidebar)}
.bt-detail-body>dl dd{margin:4px 0 0;white-space:pre-wrap}
.bt-detail-status{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:6px;font-size:var(--bt-font-small);font-weight:500;color:var(--bt-accent-text)}
.bt-detail-status::before{content:'';width:6px;height:6px;border-radius:var(--bt-radius-round);background:currentColor}
.bt-detail-status[data-mark=done]{color:var(--bt-green)}
.bt-detail-status[data-mark=idle]{color:var(--bt-ink-2)}
.bt-detail-status[data-mark=alert]{color:var(--bt-danger)}
.bt-detail-status[data-mark=waiting]{color:var(--bt-warn)}
.bt-detail-status span{margin-inline-start:auto;color:var(--bt-ink-2);font-variant-numeric:tabular-nums}
.bt-detail-body summary{cursor:pointer;font-size:13px;color:var(--bt-ink-2);padding-block:8px}
.bt-detail-body pre{white-space:pre-wrap;font-size:12px}.bt-detail-body .bt-detail-original{margin-top:12px}
.bt-work-return{flex:none;padding:4px 16px;background:var(--bt-sidebar)}.bt-work-return blockquote{white-space:pre-wrap;overflow-wrap:anywhere;max-height:20vh;overflow:auto;margin:8px}
.bt-work-open,.bt-detail-original,.bt-work-return button,[data-work-original]{display:inline-flex;align-items:center;justify-self:start;gap:4px;min-height:34px;height:auto;max-width:100%;white-space:normal}
.bt-work-detail :is(button,summary,.bt-detail-body):focus-visible,.bt-work-open:focus-visible,.bt-work-return button:focus-visible,.bt-main-history [data-main-message-id]:focus,[data-work-original]:focus{outline:2px solid var(--bt-focus);outline-offset:-2px}
@container bt-detail-frame (width < 900px){.bt-detail-column{position:absolute;inset:0 0 0 auto;width:var(--bt-detail-width);z-index:40;box-shadow:var(--bt-glass-shadow)}}
@media(max-width:1279.98px){.bt-detail-column{position:absolute;inset:0 0 0 auto;width:var(--bt-detail-width);z-index:40;box-shadow:var(--bt-glass-shadow)}}
@keyframes bt-detail-in{from{opacity:0;translate:12px 0}}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-work-detail{animation:bt-detail-in var(--bt-duration-enter) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) [data-work-section] svg:last-child{transition:transform var(--bt-duration-base) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) [data-work-section][aria-expanded=true]+*{animation:bt-surface-enter var(--bt-duration-base) var(--bt-ease-out)}
}
`
