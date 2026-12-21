import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { roleName } from './roles.js'
import { MenuSelect } from './menu-select.js'
export { SOURCE_CENTER_CSS } from './source-center-styles.js'

const types = { created: 'Created', edited: 'Edited', deleted: 'Withdrawn' }
const routes = { none: 'No dispatch recorded', background: 'Background context', main: 'New request to Main',
  'existing-work': 'Follow-up to existing work', candidate: 'Awaiting intake review' }
const targetStates = { owned: 'Owned by Worker', 'handed-back': 'Handed back', requeued: 'Requeued for review',
  context: 'Context only', accepted: 'Accepted work', unconfirmed: 'Ownership needs review' }
const subscriptions = { worker: 'Worker subscription active', context: 'Context subscription active', inactive: 'Subscription inactive' }
const classifierStates = { accept: 'Accepted', reject: 'Declined', uncertain: 'Uncertain' }
const deliveryStates = { claimed: 'Delivery claimed', sent: 'Sent to the session adapter', persisted: 'Confirmed in session history',
  processed: 'Processed by Worker', unconfirmed: 'Delivery unconfirmed' }
const mainStates = { pending: 'Awaiting Main', presented: 'Presented to Main', delegated: 'Delegated by Main', discarded: 'Discarded by Main' }
const receiptStates = { pending: 'Pending', sent: 'Sent', dropped: 'Not sent', unknown: 'Delivery unconfirmed' }
const purposes = { acknowledgement: 'Work acknowledgement', result: 'Work result', answer: 'Answer to a question',
  attention: 'Request for input', policy: 'Policy update' }
const outcomes = { accepted: 'Accepted', rejected: 'Declined', pending: 'Pending', unavailable: 'Unavailable' }
const reasons = {
  NEW_REQUEST: 'No eligible existing work was recorded. The request went to Main.',
  WORKER_SUBSCRIPTION: 'An authorized Worker subscription received this follow-up.',
  WAITING_ATTENTION: 'This event was associated with a pending question.',
  NO_ELIGIBLE_OWNER: 'No eligible owner was recorded.',
  CONTEXT_ONLY: 'The subscription retained context without assigning execution.',
  MAIN_INTAKE_DISABLED: 'Main intake was disabled for this source.',
  OBSERVE_ONLY: 'This source was in observation mode.',
  AWAITING_ASSESSMENT: 'Intake review was pending.',
  SOURCE_REPLAY: 'The native event had already been recorded.',
  SOURCE_NOT_CURRENT: 'This event was superseded, withdrawn or conflicted.',
  SOURCE_VERSION_UNVERIFIED: 'The native event version was unverified.',
  DELETED: 'The native event was withdrawn.',
  IM_AUDIENCE_CHANGED: 'The source audience authorization changed.',
  ACTOR_NOT_ALLOWED: 'The source actor lacked authority to direct this work.',
  NOT_ADMITTED: 'The event was retained without dispatch.',
  INFERENCE_OFF: 'Semantic review was disabled.',
  NO_MATCHED_RULE: 'No matched rule recorded',
  AMBIENT: 'The message was background context.',
  ATTENTION_ANSWER: 'This event was associated with a pending question.',
  STOP_REQUEST: 'A stop request was recorded.',
  ATTACHMENT_SCOPE_AMBIGUOUS: 'The attachment audience needs review.',
}
const revokedCodes = new Set(['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
  'SOURCE_SCOPE_DENIED', 'IM_AUDIENCE_CHANGED', 'HTTP_401', 'HTTP_403'])

function sourceName(source) {
  if (!source) return t('Unavailable')
  if (source.kind === 'im' || source.kind === 'feishu' || source.kind === 'desktop') return t(source.name)
  return source.name
}

function routeLabel(event) {
  if (event.processing) return t(routes[event.processing.route] ?? 'No dispatch recorded')
  if (event.main || event.mainState) return t('New request to Main')
  if (event.targets?.length || event.targetCount) return t('Follow-up to existing work')
  return t('No dispatch recorded')
}

function Time({ value }) {
  const date = new Date(value)
  return Number.isSafeInteger(value) && value >= 0 && Number.isFinite(date.getTime())
    ? h('time', { dateTime: date.toISOString() }, date.toLocaleString(dateLocale())) : t('Not recorded')
}

function Fields({ rows }) {
  return h('dl', { className: 'bt-source-fields' }, rows.map(([label, value]) => h('div', { key: label },
    h('dt', null, t(label)), h('dd', null, value ?? t('Not recorded')))))
}

function Technical({ values }) {
  const rows = Object.entries(values).filter(([, value]) => value !== undefined && value !== null && value !== '')
  if (!rows.length) return null
  return h('details', { className: 'bt-source-technical' }, h('summary', null, t('Technical details')),
    h(Fields, { rows: rows.map(([label, value]) => [label, String(value)]) }))
}

function reasonText(code) {
  return reasons[code] ? t(reasons[code]) : null
}

function Processing({ event }) {
  const { processing, reception, evaluations } = event
  const semantic = evaluations.filter(row => row.semanticCalled || row.classifier || row.routerReviewed)
  const reason = processing?.decision === 'ignore' ? reasonText(processing.reason) ?? reasonText(processing.routeReason)
    : reasonText(processing?.routeReason) ?? reasonText(processing?.reason)
  return h('section', { 'aria-label': t('Processing history') }, h('h3', null, t('Processing history')),
    h('ol', { className: 'bt-source-chain' },
      h('li', null, h('strong', null, t('Reception and deduplication')),
        h(Fields, { rows: [['Received', h(Time, { value: reception.receivedAt })],
          ['Recorded transport commands', reception.recordedCommands], ['Repeated native events', reception.duplicateCommands]] }),
        reception.incomplete ? h('p', { role: 'status' }, t('Some history is outside this query. Counts may be incomplete.')) : null),
      h('li', null, h('strong', null, t('Rule checks')),
        processing ? h('p', null, processing.matchedRules.length ? processing.matchedRules.join(', ') : t('No matched rule recorded'))
          : h('p', null, t('Not recorded')),
        evaluations.map(row => h('div', { key: row.id }, row.ruleResults.length ? h('ul', null, row.ruleResults.map(rule =>
          h('li', { key: rule.ruleId }, rule.ruleId, ' · ', t(rule.matched ? 'Matched' : 'Unmatched')))) : null,
        row.merged ? h('p', null, t('Reviewed together with other events in this discussion.')) : null,
        h('p', null, t(outcomes[row.outcome] ?? 'Unavailable'), ' · ', h(Time, { value: row.completedAt ?? row.createdAt }))))),
      h('li', null, h('strong', null, t('Semantic judgment')), semantic.length
        ? semantic.map(row => h('p', { key: row.id }, t(classifierStates[row.classifier] ?? outcomes[row.outcome] ?? 'Unavailable'),
          row.routerReviewed ? ` · ${t('Router review recorded')}` : null))
        : h('p', null, processing?.classificationCalls ? t('A classification call was recorded. Its result is unavailable.')
          : t('No semantic judgment recorded'))),
      h('li', null, h('strong', null, t('Dispatch')), h('p', null, routeLabel(event)),
        reason ? h('p', null, reason) : null,
        event.requeue ? h('p', null, t('Requeue state'), ' · ', t({ pending: 'Pending', claimed: 'Claimed', consumed: 'Consumed' }[event.requeue.state] ?? 'Unavailable')) : null)),
    h(Technical, { values: { 'Intake reason': processing?.reason, 'Dispatch reason': processing?.routeReason,
      'Policy revision': processing?.policyRevision, 'Evaluation IDs': evaluations.map(row => row.id).join(', '),
      'Review reasons': evaluations.map(row => row.reason).filter(Boolean).join(', ') } }))
}

function InputDelivery({ input }) {
  const delivery = input.delivery
  const rows = [['Input direction', t('Direction v{version}', { version: input.directionVersion })],
    ['Input received', h(Time, { value: input.receivedAt })]]
  if (delivery) {
    rows.push(['Delivery', t(deliveryStates[delivery.state] ?? 'Delivery unconfirmed')])
    if (delivery.sentAt !== undefined) rows.push(['Sent to adapter', h(Time, { value: delivery.sentAt })])
    if (delivery.persistedAt !== undefined) rows.push(['Session history confirmed', h(Time, { value: delivery.persistedAt })])
    if (delivery.completedAt !== undefined) rows.push(['Worker processed', h(Time, { value: delivery.completedAt })],
      ['Worker outcome', t({ ready: 'Report ready', attention: 'Requested input', handback: 'Handed back' }[delivery.outcome] ?? 'Unavailable')])
  } else rows.push(['Delivery', t('No delivery claim recorded')])
  return h('div', null, h(Fields, { rows }), h(Technical, { values: { 'Input ID': input.inputId, 'Message ID': delivery?.messageId,
    'Assignment ID': delivery?.assignmentId, 'Session ID': delivery?.sessionId, 'History sequence': delivery?.persistedSeq } }))
}

function DeliveryReceipts({ receipts }) {
  if (!receipts.length) return h('p', null, t('No outbound receipt recorded for this event.'))
  return h('ul', { className: 'bt-source-receipts' }, receipts.map(receipt => h('li', { key: receipt.id },
    h('span', null, t(purposes[receipt.purpose] ?? 'Delivery'), ' · ', t(receiptStates[receipt.state] ?? 'Delivery unconfirmed')),
    h(Time, { value: receipt.createdAt }), receipt.reconcileRequired ? h('strong', null, t('Needs confirmation')) : null,
    h(Technical, { values: { 'Delivery ID': receipt.id, 'Platform message ID': receipt.platformReceipt?.messageId,
      'Receipt sequence': receipt.sequence, 'Direction version': receipt.directionVersion } }))))
}

function WorkTarget({ target, onOpenWork }) {
  return h('article', { className: 'bt-source-target', 'data-source-target': target.ticketId },
    h('div', { className: 'bt-source-line' }, h('h4', null, target.goal), h('strong', null, t(targetStates[target.state] ?? 'Unavailable'))),
    h(Fields, { rows: [['Current work direction', t('Direction v{version}', { version: target.directionVersion })],
      ['Subscription', t(subscriptions[target.subscription] ?? 'Unavailable')],
      ...(target.assignedAt != null ? [['Assigned', h(Time, { value: target.assignedAt })]] : []),
      ...(target.endedAt != null ? [['Ownership ended', h(Time, { value: target.endedAt })]] : [])] }),
    target.input?.associated ? h('p', null, t('Explicitly linked to this work')) : null,
    reasonText(target.reason) ? h('p', null, reasonText(target.reason)) : null,
    target.input ? h(InputDelivery, { input: target.input }) : null, h(DeliveryReceipts, { receipts: target.receipts }),
    onOpenWork && target.workItemId ? h('button', { type: 'button', className: 'bt-soft', onClick: event => onOpenWork({
      id: target.workItemId, workItemId: target.workItemId, workBriefId: target.workBriefId, ticketId: target.ticketId,
      conversationId: target.conversationId, mainId: target.mainId, directionVersion: target.directionVersion,
    }, event.currentTarget) }, t('Open work')) : null,
    h(Technical, { values: { 'Ticket ID': target.ticketId, 'WorkBrief ID': target.workBriefId, 'Work item ID': target.workItemId,
      'Ownership ID': target.ownershipId, 'Association basis': target.basis, 'Dispatch reason': target.reason } }))
}

function EventDetail({ event, sources, choose, back, onOpenWork, onOpenMain }) {
  const heading = useRef(null)
  useLayoutEffect(() => { heading.current?.focus() }, [event.eventId])
  const versions = [...event.versions].sort((a, b) => {
    if (a.version.order === 'sequence' && b.version.order === 'sequence' && /^\d+$/u.test(a.version.value) && /^\d+$/u.test(b.version.value)) {
      return BigInt(a.version.value) < BigInt(b.version.value) ? -1 : BigInt(a.version.value) > BigInt(b.version.value) ? 1 : 0
    }
    return (a.receivedAt ?? 0) - (b.receivedAt ?? 0)
  })
  return h('section', { className: 'bt-source-detail', 'aria-label': t('Source event details') },
    h('div', { className: 'bt-source-line' }, h('button', { type: 'button', className: 'bt-soft', onClick: back }, t('Back to events')),
      h('label', null, t('Event version'), h(MenuSelect, { className: 'bt-select', label: t('Event version'), value: event.eventId,
        onChange: choose, options: versions.map(version => ({ value: version.eventId,
          label: [t('Version {version}', { version: version.version.value }), t(types[version.type]),
            version.current && t('Current')].filter(Boolean).join(' · ') })) }))),
    h('h2', { ref: heading, tabIndex: -1 }, t(types[event.type]), ' · ', t('Version {version}', { version: event.version.value })),
    h(Fields, { rows: [['Source', sourceName(sources.find(source => source.id === event.sourceInstanceId))],
      ['Version state', t(!event.verified ? 'Unverified version' : event.projection === 'deleted' ? 'Object withdrawn'
        : event.projection === 'conflict' ? 'Conflicting native versions' : event.current ? 'Current' : 'Historical version')]] }),
    event.relatedVersion ? h('p', null, t('This work is linked through another version of this event.')) : null,
    event.text ? h('p', { className: 'bt-source-content' }, event.text) : null,
    event.attachmentCount ? h('p', null, t('{count} source attachments', { count: event.attachmentCount })) : null,
    h(Processing, { event }), h('section', { 'aria-label': t('Destinations') }, h('h3', null, t('Destinations')),
      event.main ? h('article', { className: 'bt-source-target' }, h('h4', null, roleName('main')),
        h('p', null, t(mainStates[event.main.state] ?? 'Unavailable'), ' · ', h(Time, { value: event.main.updatedAt })),
        onOpenMain ? h('button', { type: 'button', className: 'bt-soft', onClick: input => onOpenMain({
          conversationId: event.main.conversationId, mainId: event.main.mainId,
        }, input.currentTarget) }, t('Open Main')) : null,
        h(Technical, { values: { 'Main handoff ID': event.main.id } })) : null,
      event.targets.map(target => h(WorkTarget, { key: target.ticketId, target, onOpenWork })),
      !event.targets.length && !event.main ? h('p', null, t('No visible destination recorded.')) : null),
    event.incomplete ? h('p', { role: 'status' }, t('Some history is outside this query. Counts may be incomplete.')) : null,
    h(Technical, { values: { 'Event ID': event.eventId, 'Source instance ID': event.sourceInstanceId,
      'Thread ID': event.threadId, 'Object ID': event.objectId } }))
}

function validPage(data, request) {
  if (!data || data.instanceId !== request.instanceId || data.sourceInstanceId !== (request.sourceInstanceId ?? null)
    || data.ticketId !== (request.ticketId ?? null) || !Array.isArray(data.sources) || !Array.isArray(data.items)
    || !Number.isSafeInteger(data.total) || data.total < data.items.length || data.items.length > 50
    || data.selected?.eventId !== request.eventId || request.eventId && !Array.isArray(data.selected?.versions)) return false
  const sourceIds = new Set(data.sources.map(source => source.id))
  if (sourceIds.size !== data.sources.length || new Set(data.items.map(item => item.eventId)).size !== data.items.length) return false
  const validEvent = item => typeof item.eventId === 'string' && sourceIds.has(item.sourceInstanceId) && types[item.type]
    && typeof item.version?.value === 'string' && item.reception && (!request.sourceInstanceId || item.sourceInstanceId === request.sourceInstanceId)
  if (!data.items.every(validEvent) || request.sourceInstanceId && !sourceIds.has(request.sourceInstanceId)
    || data.discussions?.some(row => !sourceIds.has(row.sourceInstanceId)
      || request.sourceInstanceId && row.sourceInstanceId !== request.sourceInstanceId)) return false
  const selected = data.selected
  return !selected || validEvent(selected) && Array.isArray(selected.targets) && Array.isArray(selected.evaluations)
    && (!selected.processing || Array.isArray(selected.processing.matchedRules))
    && selected.evaluations.every(row => Array.isArray(row.ruleResults))
    && selected.versions.every(version => typeof version.eventId === 'string' && types[version.type] && typeof version.version?.value === 'string')
    && selected.versions.some(version => version.eventId === selected.eventId && version.version.value === selected.version.value)
    && new Set(selected.targets.map(target => target.ticketId)).size === selected.targets.length
    && selected.targets.every(target => Array.isArray(target.receipts))
    && (!request.ticketId || selected.relatedVersion === true || selected.targets.some(target => target.ticketId === request.ticketId))
}

function SourceCenterPage({ binding, call, eventId, ticketId, refreshKey, onOpenWork, onOpenMain, onBack, onRevoked }) {
  const [source, setSource] = useState('')
  const [selection, setSelection] = useState(eventId ?? '')
  const [history, setHistory] = useState([])
  const [page, setPage] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const owner = useRef({ active: false, revoked: false, sequence: 0 })
  const callbacks = useRef({ onRevoked })
  const list = useRef(null)
  const focusEvent = useRef(eventId)
  callbacks.current = { onRevoked }
  const instanceId = binding?.instanceId
  const after = history.at(-1)
  useLayoutEffect(() => {
    const context = owner.current
    context.active = true
    return () => { context.active = false }
  }, [])
  useLayoutEffect(() => {
    owner.current.sequence++
    setPage(null)
  }, [refreshKey])
  useEffect(() => {
    const context = owner.current
    if (!instanceId || context.revoked) { setLoading(false); return }
    const sequence = ++context.sequence
    const controller = new AbortController()
    let timer
    const request = { instanceId, limit: 25, ...(source ? { sourceInstanceId: source } : {}),
      ...(selection ? { eventId: selection } : {}), ...(ticketId ? { ticketId } : {}), ...(after ? { after } : {}) }
    setLoading(true)
    setError('')
    async function load() {
      try {
        const result = await call('source-center', request, controller.signal)
        if (!context.active || context.revoked || controller.signal.aborted || sequence !== context.sequence) return
        if (!validPage(result, request)) throw new Error('Invalid source event response')
        setPage(result)
        setLoading(false)
        timer = setTimeout(() => setRevision(value => value + 1), 15000)
      } catch (failure) {
        if (!context.active) return
        // A late authorization failure invalidates every response for this mounted scope.
        if (revokedCodes.has(failure.code)) {
          context.revoked = true
          context.sequence++
          setPage(null)
          setLoading(false)
          setError(t('Source access changed. Reopen the source event center.'))
          callbacks.current.onRevoked?.(failure)
          return
        }
        if (controller.signal.aborted || sequence !== context.sequence || context.revoked) return
        setPage(null)
        setLoading(false)
        if (failure.code === 'INVALID_INPUT' && after) { setHistory([]); return }
        setError(t('Could not load source events.'))
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [instanceId, call, ticketId, source, selection, after, revision, refreshKey])
  useLayoutEffect(() => {
    if (selection || !focusEvent.current || !page || loading) return
    const button = [...list.current?.querySelectorAll('[data-source-event]') ?? []]
      .find(node => node.dataset.sourceEvent === focusEvent.current)
    ;(button ?? list.current)?.focus()
    focusEvent.current = null
  }, [selection, page, loading])
  function choose(id, fromList = false) {
    if (id === selection) return
    if (fromList) focusEvent.current = id
    setSelection(id)
    setPage(current => current ? { ...current, selected: undefined } : null)
  }
  function back() {
    setSelection('')
    setPage(current => current ? { ...current, selected: undefined } : null)
  }
  const selected = page?.selected?.eventId === selection ? page.selected : null
  return h('section', { className: `bt-source-center${selected ? ' has-selection' : ''}`, 'aria-label': t('Source events') },
    h('header', { className: 'bt-source-toolbar' }, onBack ? h('button', { type: 'button', className: 'bt-soft', onClick: onBack }, t('Back')) : null,
      h('h1', null, t('Source events')), h('label', null, t('Source'), h(MenuSelect, { className: 'bt-select', label: t('Source'), value: source,
        disabled: owner.current.revoked, onChange: value => { setSource(value); setHistory([]); setSelection(''); setPage(null) },
        options: [{ value: '', label: t('All connected sources') }, ...(page?.sources ?? []).map(item => ({ value: item.id, label: sourceName(item) }))] })),
      h('button', { type: 'button', className: 'bt-soft', disabled: loading || owner.current.revoked,
        onClick: () => setRevision(value => value + 1) }, t('Refresh'))),
    error ? h('div', { role: 'alert' }, h('p', null, error), !owner.current.revoked ? h('button', { type: 'button',
      onClick: () => { setSelection(''); setHistory([]); setRevision(value => value + 1) } }, t('Retry')) : null) : null,
    loading ? h('p', { role: 'status' }, t('Loading source events…')) : null,
    page ? h('div', { className: 'bt-source-columns' }, h('section', { className: 'bt-source-list', ref: list, tabIndex: -1, 'aria-label': t('Event list') },
      h('p', { className: 'bt-source-count', 'aria-live': 'polite' }, t('{count} visible events', { count: page.total })),
      page.discussions?.length ? h('details', null, h('summary', null, t('Related discussion streams')),
        h('ul', null, page.discussions.map(discussion => h('li', { key: JSON.stringify([discussion.sourceInstanceId, discussion.threadId]) },
          sourceName(page.sources.find(source => source.id === discussion.sourceInstanceId)), ' · ', discussion.threadId,
          ' · ', t(subscriptions[discussion.mode] ?? 'Historical association'))))) : null,
      page.items.length ? h('ol', null, page.items.map(item => h('li', { key: item.eventId },
        h('button', { type: 'button', 'data-source-event': item.eventId, 'aria-pressed': selection === item.eventId,
          onClick: () => choose(item.eventId, true) }, h('strong', null, item.text || t(types[item.type])),
        h('span', null, sourceName(page.sources.find(source => source.id === item.sourceInstanceId))),
        h('span', null, t(types[item.type]), ' · ', t('Version {version}', { version: item.version.value })),
        h('span', null, routeLabel(item), item.mainState ? ' · ' + t(mainStates[item.mainState] ?? 'Unavailable') : null),
        item.targetStates?.length ? h('span', null, [...new Set(item.targetStates)].map(state => t(targetStates[state] ?? 'Unavailable')).join(' · ')) : null,
        h(Time, { value: item.reception.receivedAt }), h('span', null, t('{count} visible destinations', { count: item.targetCount }))))))
        : h('p', null, t('No source events in this scope.')),
      h('nav', { className: 'bt-source-line', 'aria-label': t('Source event pages') },
        h('button', { type: 'button', className: 'bt-soft', disabled: loading || !history.length, onClick: () => {
          setHistory(values => values.slice(0, -1)); setSelection(''); setPage(null) } }, t('Previous')),
        h('button', { type: 'button', className: 'bt-soft', disabled: loading || !page.cursor, onClick: () => {
          setHistory(values => [...values, page.cursor]); setSelection(''); setPage(null) } }, t('Next'))),
      page.incomplete ? h('p', { role: 'status' }, t('Some history is outside this query. Counts may be incomplete.')) : null),
    selected ? h(EventDetail, { event: selected, sources: page.sources, choose, back, onOpenWork, onOpenMain }) : null) : null)
}

export function SourceCenter(props) {
  return h(SourceCenterPage, { ...props, key: JSON.stringify([props.binding?.instanceId, props.scopeKey, props.ticketId, props.eventId]) })
}
