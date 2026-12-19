import { createElement as h, useId, useLayoutEffect, useRef, useState } from 'react'
import { productCall } from './api.js'
import { dateLocale, t } from './i18n.js'

const kinds = { criterion: 'Acceptance condition', file: 'Reported file', evidence: 'Report evidence' }
const routes = { direction: 'Add a requirement to this work item', main: 'Ask Main to start linked work',
  question: 'Ask Main a question with these references' }
const success = { direction: 'Requirement accepted for this work item.', main: 'Main received the request for linked work.',
  question: 'Main received your question.' }
const denied = new Set(['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
  'SOURCE_SCOPE_DENIED', 'ACCESS_DENIED', 'ACTOR_NOT_ALLOWED', 'HTTP_401', 'HTTP_403'])
const stale = new Set(['WORK_VERSION_CHANGED', 'TICKET_VERSION_CONFLICT', 'REFERENCE_STALE', 'REFERENCE_UNAVAILABLE',
  'REFERENCE_REVOKED', 'GRANT_DENIED', 'INVALID_INPUT', 'IDENTITY_CONFLICT', 'NOT_FOUND'])
const unsupported = new Set(['UNAVAILABLE', 'UNKNOWN_ENDPOINT', 'UNSUPPORTED_CAPABILITY', 'HTTP_404'])
const changed = 'The direction, result or available references changed. Select the references again.'
const unavailable = 'Adjustment requests are unavailable for this result.'
const unknown = 'The receipt is still unknown. Check it before sending again.'
const empty = { request: '', ids: [], question: false, open: false }
const button = (label, onClick, props) => h('button', { type: 'button', className: 'bt-soft', onClick, ...props }, t(label))
const workFields = ['instanceId', 'workBriefId', 'workItemId', 'ticketId']
const versionFields = ['directionVersion', 'reportId', 'resultVersion']
const present = value => typeof value === 'string' && !!value.trim()

function validReference(row) {
  return present(row?.id) && Object.hasOwn(kinds, row.kind) && present(row.label)
}

function currentVersion(review, target) {
  const { version, summary } = review
  return version && workFields.every(key => version[key] === target[key])
    && Number.isSafeInteger(version.directionVersion) && version.directionVersion > 0
    && present(version.reportId) && present(version.resultVersion)
    && versionFields.every(key => (summary?.[key] == null || version[key] === summary[key])
      && (review[key] == null || version[key] === review[key]))
}

function receiptMatches(receipt, command) {
  if (receipt?.commandId !== command.commandId || receipt.route !== command.route || !present(receipt.request)
    || !versionFields.every(key => receipt[key] === command[key]) || !Array.isArray(receipt.references)
    || receipt.references.length !== command.referenceIds.length) return false
  const ids = new Set(receipt.references.filter(validReference).map(row => row.id))
  return ids.size === command.referenceIds.length && command.referenceIds.every(id => ids.has(id))
}

function Version({ version }) {
  return h('div', { className: 'bt-adjustment-version' },
    t('Direction v{version}', { version: version.directionVersion }), ' · ', t('Worker report {report}', { report: version.reportId }),
    h('code', null, version.resultVersion))
}

function Reference({ row }) {
  return h('span', null, h('small', null, t(kinds[row.kind])), ' · ', row.label)
}

function History({ rows, target, onOpenMain, onOpenWork }) {
  if (!rows.length) return null
  const { conversationId, mainId, instanceId } = target
  return h('section', { className: 'bt-adjustment-history' }, h('h4', null, t('Adjustment history')),
    h('ol', null, rows.map(row => {
      const { commandId, at, route, messageId, workBriefId, workItemId, ticketId } = row
      const linked = present(workItemId) || present(workBriefId) || present(ticketId)
      const open = event => onOpenWork({ instanceId, conversationId, mainId, ...(workBriefId && { workBriefId }),
        ...(workItemId && { workItemId }), ...(ticketId && { ticketId, ticketIds: [ticketId] }) }, event.currentTarget)
      return h('li', { key: commandId, 'data-adjustment-receipt': commandId },
        h('strong', null, t(success[route])),
        Number.isFinite(at) ? h('time', null, new Date(at).toLocaleString(dateLocale())) : null,
        h(Version, { version: row }), h('p', null, row.request),
        row.references.filter(validReference).map(reference => h('div', { key: reference.id }, h(Reference, { row: reference }))),
        h('div', { className: 'bt-adjustment-actions' },
          onOpenMain && present(messageId) ? button('Open Main message', event => onOpenMain({ conversationId, mainId, messageId },
            event.currentTarget)) : null,
          onOpenWork && linked ? button('Open follow-up work', open) : null))
    })))
}

function AdjustmentPanel({ review, target, call, onRefresh, onRevoked, onOpenWork, onOpenMain }) {
  const { adjustment, version } = review
  const route = adjustment?.route
  const references = Array.isArray(adjustment?.references) ? adjustment.references.filter(validReference) : []
  const history = Array.isArray(adjustment?.history) ? adjustment.history.filter(row => present(row?.commandId)
    && Object.hasOwn(success, row.route) && Array.isArray(row.references)) : []
  const available = !!currentVersion(review, target) && ['direction', 'main'].includes(route)
  const signature = JSON.stringify([available, route, ...versionFields.map(key => version?.[key]),
    references.map(row => [row.id, row.kind, row.label]).sort(([a], [b]) => a.localeCompare(b))])
  const latest = useRef(signature)
  const flight = useRef()
  const [draft, setDraft] = useState(empty)
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState()
  const [revoked, setRevoked] = useState(false)
  const radioName = useId()
  const heading = useRef(null)
  const selected = references.filter(row => draft.ids.includes(row.id))
  const destination = draft.question ? 'question' : route
  const ready = available && draft.request.trim() && selected.length && selected.length === draft.ids.length
  const { command, uncertain } = draft
  const preview = !!command && signature === latest.current && !draft.changed

  useLayoutEffect(() => () => flight.current?.abort(), [])
  useLayoutEffect(() => { setConfirmed(undefined) }, [adjustment])
  useLayoutEffect(() => {
    if (latest.current === signature) return
    latest.current = signature
    setDraft(value => {
      if (!value.open) return empty
      // An old command can still have committed. Retain its identity for lookup only.
      const pending = value.sending || value.uncertain ? { command: value.command, uncertain: true } : {}
      return { ...empty, ...pending, open: true, request: value.request, changed: true, error: changed }
    })
  }, [signature])
  useLayoutEffect(() => { heading.current?.focus() }, [preview, draft.open])

  function edit(patch) {
    if (flight.current || uncertain) return
    setDraft(value => ({ ...value, command: undefined, retry: false, failure: undefined,
      error: value.changed ? changed : undefined, ...patch }))
  }
  function prepare() {
    if (!ready || busy || signature !== latest.current || uncertain) return
    const next = { ...version, mainId: target.mainId, conversationId: target.conversationId, commandId: crypto.randomUUID(),
      request: draft.request.trim(), route: destination, referenceIds: selected.map(row => row.id) }
    setDraft({ ...draft, command: next, changed: false, error: undefined })
  }
  async function submit(lookup = false) {
    if (flight.current || !command || revoked || !lookup && (!preview || !ready || uncertain)) return
    const controller = new AbortController()
    const { signal } = controller
    flight.current = controller
    setBusy(true)
    setDraft(value => ({ ...value, sending: true, error: undefined }))
    let failure = draft.failure
    let refresh = false
    try {
      let result
      if (!lookup) {
        try { result = await call('work-adjustment', command, signal) }
        catch (error) {
          if (denied.has(error?.code)) throw error
          failure = error?.code
        }
        signal.throwIfAborted()
      }
      if (result?.status !== 'accepted' || !receiptMatches(result.receipt, command)) {
        result = await call('work-adjustment-receipt', { ...target, commandId: command.commandId }, signal)
        signal.throwIfAborted()
      }
      if (result?.status === 'accepted' && receiptMatches(result.receipt, command)) {
        setDraft(empty)
        if (latest.current === signature && !draft.changed) setConfirmed(result.receipt)
        refresh = true
      } else if (result?.status === 'missing') {
        if (latest.current !== signature || draft.changed || stale.has(failure)) {
          setDraft({ ...empty, open: true, request: draft.request, changed: true, error: changed })
          refresh = true
        } else if (unsupported.has(failure)) {
          setDraft({ ...empty, open: true, request: draft.request, error: unavailable })
        } else {
          setDraft({ ...draft, sending: false, uncertain: false, retry: true, error: 'No receipt found. Retry the same request.' })
        }
      } else throw new Error(unknown)
    } catch (error) {
      if (signal.aborted) return
      if (denied.has(error?.code)) {
        setRevoked(true)
        setDraft(empty)
        setConfirmed(undefined)
        onRevoked?.(error)
      } else if (unsupported.has(error?.code) && unsupported.has(failure)) {
        setDraft({ ...empty, open: true, request: draft.request, error: unavailable })
      } else {
        const withdrawn = stale.has(failure) || stale.has(error?.code)
        setDraft(value => ({ ...value, sending: false, uncertain: true, failure, error: unknown,
          ...(withdrawn && { changed: true, ids: [] }) }))
        refresh = withdrawn
      }
    } finally {
      if (flight.current === controller) flight.current = undefined
      if (!signal.aborted) setBusy(false)
    }
    if (refresh && !signal.aborted) {
      try { await onRefresh?.() } catch { /* Keep the accepted receipt until the next work refresh. */ }
    }
  }

  if (revoked) return h('p', { role: 'alert' }, t('Access to this result was revoked.'))
  if (!adjustment && !version && !draft.open) return null
  const rows = confirmed && !history.some(row => row.commandId === confirmed.commandId) ? [confirmed, ...history] : history
  const choose = (row, checked) => edit({ ids: checked ? [...draft.ids, row.id] : draft.ids.filter(id => id !== row.id),
    changed: false, error: undefined })
  const submitLabel = draft.retry ? 'Retry request' : destination === 'question' ? 'Send question' : 'Send adjustment'
  const controls = busy ? h('p', { role: 'status' }, t('Checking request status…'))
    : uncertain ? button('Check receipt', () => submit(true))
      : h('div', { className: 'bt-adjustment-actions' },
        preview ? button(submitLabel, () => submit(), { className: 'bt-primary', disabled: !ready })
          : button('Review request', prepare, { disabled: !ready }),
        preview ? button('Edit request', () => edit({})) : button('Cancel', () => setDraft(empty)))
  return h('section', { className: 'bt-result-adjustment', 'aria-label': t('Result adjustments'), 'aria-busy': busy },
    !available ? h('p', { role: 'status' }, t(unavailable)) : !references.length
      ? h('p', { role: 'status' }, t('No references are available for this result.')) : null,
    !draft.open && available && references.length ? button('Request adjustment', () => setDraft({ ...empty, open: true })) : null,
    draft.open ? h('div', { className: 'bt-adjustment-editor' },
      h('h4', { tabIndex: -1, ref: heading }, t(preview ? 'Review request' : 'Request adjustment')),
      preview ? h('div', { className: 'bt-adjustment-confirm' },
        h('strong', null, t(routes[command.route])),
        h('p', null, review.goal), h('code', null, t('Work item {item} · Ticket {ticket}', { item: target.workItemId, ticket: target.ticketId })),
        h('div', null, t('Main conversation {conversation}', { conversation: target.conversationId })),
        h(Version, { version: command }),
        h('ul', null, selected.map(row => h('li', { key: row.id }, h(Reference, { row })))),
        h('p', null, command.request))
        : h('div', null,
          available && references.length ? h('fieldset', { disabled: !!(busy || uncertain) }, h('legend', null, t('Select references')),
            h('div', { className: 'bt-adjustment-references' }, references.map(row => h('label', { key: row.id },
              h('input', { type: 'checkbox', checked: draft.ids.includes(row.id), value: row.id, 'data-reference-kind': row.kind,
                onChange: event => choose(row, event.target.checked) }), h(Reference, { row }))))) : null,
          h('label', { className: 'bt-adjustment-text' }, t('What should change?'), h('textarea', { className: 'bt-input', rows: 3,
            value: draft.request, readOnly: !!(busy || uncertain), onChange: event => edit({ request: event.target.value }) })),
          available ? h('fieldset', { disabled: !!(busy || uncertain) }, h('legend', null, t('Send to')),
            [route, 'question'].map(value => h('label', { key: value }, h('input', { type: 'radio', name: radioName, value,
              checked: destination === value, onChange: () => edit({ question: value === 'question' }) }), t(routes[value])))) : null),
      draft.error ? h('p', { role: 'alert' }, t(draft.error)) : null, controls) : null,
    h(History, { rows, target, onOpenWork, onOpenMain }))
}

export function ResultAdjustment({ review, call = productCall, onRefresh, onRevoked, onOpenWork, onOpenMain, scope }) {
  if (!review || review.summary?.restricted) return null
  const { conversationId, mainId } = review
  const target = { conversationId, mainId }
  for (const key of workFields) target[key] = review[key] ?? review.version?.[key]
  if (!Object.values(target).every(present)) return null
  const key = JSON.stringify([scope, target])
  return h(AdjustmentPanel, { key, review, target, call, onRefresh, onRevoked, onOpenWork, onOpenMain })
}

export const RESULT_ADJUSTMENT_CSS = `
.bt-result-adjustment{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin-block:14px 8px;border-top:1px solid var(--bt-line);padding-top:14px;color:var(--bt-ink);font:400 13px/1.55 var(--bt-font);overflow-wrap:anywhere}
.bt-result-adjustment h4{font-size:14px;margin:0}
.bt-result-adjustment p{margin:6px 0;white-space:pre-wrap}
.bt-result-adjustment :is(small,time,legend){color:var(--bt-ink-2);font-size:12px}
.bt-result-adjustment :is(time,code){display:block;white-space:normal;overflow-wrap:anywhere}
.bt-result-adjustment :is(ul,ol){margin:8px 0;padding:0;list-style:none}
.bt-result-adjustment button{justify-self:start;min-height:34px;max-width:100%;height:auto;white-space:normal;overflow-wrap:anywhere}
.bt-result-adjustment button.bt-primary{padding-inline:12px;border:1px solid var(--bt-accent-text);border-radius:var(--bt-radius-input);background:var(--bt-active);color:var(--bt-accent-text);font:inherit;font-weight:600;cursor:pointer}
.bt-result-adjustment button:disabled{opacity:.55;cursor:default}
.bt-result-adjustment :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-result-adjustment [role=alert]{color:var(--bt-danger,var(--bt-ink))}
.bt-adjustment-editor fieldset{border:none;min-width:0;margin:10px 0;padding:0}
.bt-adjustment-editor fieldset label{display:flex;gap:8px;align-items:baseline;min-height:30px;padding:4px 2px;cursor:pointer}
.bt-adjustment-editor input{flex:none;margin:0;accent-color:var(--bt-accent-text)}
.bt-adjustment-text textarea{display:block;box-sizing:border-box;width:100%;margin-top:4px;min-height:78px;resize:vertical;font:inherit;color:inherit;background:var(--bt-main)}
.bt-adjustment-references{overflow:auto;max-height:32vh;overscroll-behavior:contain}
.bt-adjustment-confirm{padding:10px 12px;margin-block:8px;background:var(--bt-sidebar);border-radius:var(--bt-radius-input)}
.bt-adjustment-version{font-size:12px;color:var(--bt-ink-2);margin-block:6px}
.bt-adjustment-actions{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap}
.bt-adjustment-history ol>li{border-inline-start:2px solid var(--bt-line-2);padding-inline-start:10px;margin-block:12px}
.bt-adjustment-history .bt-adjustment-actions{margin-top:6px}
@media(pointer:coarse){.bt-result-adjustment button,.bt-adjustment-editor fieldset label{min-height:44px}}
`
