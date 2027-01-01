import { createElement as h, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CheckIcon, ChevronDownIcon } from './icons.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'
import { createSource } from './sources.js'
import { ProductWorkView, WorkAnswerFields } from './product-work-view.js'
import { ConnectorCard } from './connector-card.js'

const prefix = 'ds-superagent:question:'

function questionScope({ binding, connection }) {
  return prefix + JSON.stringify([binding?.instanceId, connection?.address, connection?.client?.id]) + ':'
}

function storedDrafts(scope) {
  const drafts = {}
  try {
    const saved = JSON.parse(sessionStorage.getItem(scope))
    for (const [key, edit] of Object.entries(saved ?? {})) {
      if (!key.startsWith('[') || !Number.isSafeInteger(edit?.version) || edit.version < 1) continue
      if (JSON.parse(key)[1] !== edit.version) continue
      const { draft, attempt, version } = edit
      if (draft?.text !== undefined && typeof draft.text !== 'string') continue
      if (draft?.choice !== undefined && typeof draft.choice !== 'string') continue
      if (Object.values(draft?.choices ?? {}).some(value => !Array.isArray(value))) continue
      const validAttempt = typeof attempt?.commandId === 'string' && attempt.commandId && attempt.answer
        && (typeof attempt.answer.text === 'string' || typeof attempt.answer.action === 'string' && attempt.answer.values)
      if (draft || validAttempt) drafts[key] = { version, draft, attempt: validAttempt ? attempt : null }
    }
  } catch { /* Memory still works with storage disabled or an unreadable entry. */ }
  return drafts
}

// Main and Work can mount independently. Only the user's edits and retry identity
// survive a tab reload. A fresh authorized projection always supplies the controls.
export function createQuestionEdits() {
  const records = new Map()
  return {
    forWork(state, control) {
      const scope = questionScope(state) + JSON.stringify([control.permissions?.actorId,
        state.conversationId ?? 'main', control.workItemId, control.ticketId])
      if (records.has(scope)) return records.get(scope)
      const source = createSource(storedDrafts(scope))
      const record = { ...source, update(key, patch) {
        if (records.get(scope) !== record) return
        source.set(before => ({ ...before, [key]: { ...before[key], ...patch } }))
        const drafts = {}
        for (const [id, { draft, attempt, version }] of Object.entries(source.getSnapshot())) {
          if (draft || attempt) drafts[id] = { draft, attempt, version }
        }
        try {
          if (Object.keys(drafts).length) sessionStorage.setItem(scope, JSON.stringify(drafts))
          else sessionStorage.removeItem(scope)
        } catch { /* The in-memory draft remains available. */ }
      } }
      records.set(scope, record)
      return record
    },
    clear(state) {
      records.clear()
      const revoked = questionScope(state)
      try {
        for (const key of Object.keys(sessionStorage)) if (key.startsWith(revoked)) sessionStorage.removeItem(key)
      } catch { /* Storage is disabled. */ }
    },
  }
}

export function questionVersion(control) {
  const { attention, assignment } = control
  return JSON.stringify([attention.id, attention.version, assignment?.generation, attention.directionVersion ?? control.ticketVersion])
}

function unavailable(control, canCommand) {
  const { attention, assignment } = control
  if (attention.status === 'answered') return 'answered'
  if (attention.status !== 'waiting' || control.stop && !control.stop.resumedAt) return 'expired'
  if (attention.unavailable) return attention.unavailable
  if (!assignment?.generation || attention.assignmentId && attention.assignmentId !== assignment.id
    || attention.sessionId && attention.sessionId !== assignment.sessionId) return 'assignment'
  if (attention.directionVersion !== undefined && control.ticketVersion !== undefined
    && attention.directionVersion !== control.ticketVersion) return 'direction'
  if (!canCommand || !control.permissions?.canAnswer) return 'permission'
  if (!control.workItemId || !control.ticketId || !attention.id || !Number.isSafeInteger(attention.version) || attention.version < 1) return 'expired'
}

function statusText(reason) {
  switch (reason) {
    case 'answered': return t('Answered')
    case 'permission': return t('Read-only')
    case 'assignment': return t('The execution has changed.')
    case 'direction': return t('The work requirements have changed.')
    case 'expired': return t('This question is no longer active.')
    default: return t('Waiting for your answer')
  }
}

function plainAnswer(draft) {
  return [draft.choice, draft.text?.trim()].filter(Boolean).join('\n')
}

function profileQuestion(attention) {
  const review = attention.profileReview
  if (!review) return attention
  const reasons = { approval: 'Needs approval', missing: 'Not installed', environment: 'Different execution environment',
    connection: 'Reconnect to verify', 'missing tool': 'Tool missing from MCP server',
    disabled: 'Disabled by policy', binding: 'No matching binding', credential: 'No matching credential grant',
    'unverified source': 'Unverified source', 'different capability kind': 'Different capability type', manual: 'Requires manual selection' }
  const permissions = { read: 'Read files', write: 'Write files', command: 'Command', 'tool credential': 'Tool credential',
    'Worker binding': 'Worker binding' }
  const names = items => items.map(item => Object.hasOwn(permissions, item) ? t(permissions[item]) : item).join(', ') || t('None')
  const environment = id => id === 'No working directory' ? t(id) : id
  const details = { ...attention, question: t(attention.question) }
  if (review.type === 'permissions') {
    return { ...details, reason: environment(attention.reason), evidence: names(attention.evidence.split(', ')) }
  }
  details.reason = Object.hasOwn(reasons, attention.reason) ? t(reasons[attention.reason]) : t('Capability unavailable')
  if (review.type === 'source') return details
  const source = review.source === 'Local capability library' ? t(review.source) : review.source
  const state = review.requiresRestart === null ? t('Not verified') : t(review.requiresRestart ? 'Yes' : 'No')
  return { ...details, question: t('Review {kind} · {name}', { kind: review.kind, name: review.name }), impact: t(attention.impact),
    evidence: [source, review.version, t('Dependencies · {items}', { items: review.dependencies.join(', ') || t('None') }),
      t('Environment · {name}', { name: environment(review.environment) }), t('Permissions · {items}', { items: names(review.permissions) }),
      t('Restart required · {state}', { state })].join('\n') }
}

function AnswerForm({ attention, draft, change, submit, busy }) {
  const composing = useRef(false)
  const answer = plainAnswer(draft)
  const canSubmit = !busy && answer && (attention.freeText !== false || attention.options.includes(answer))
  return h('form', { className: 'bt-question-stack bt-question-compose', onSubmit(event) {
    event.preventDefault()
    if (canSubmit) submit({ text: answer })
  } },
  attention.options?.length ? h('div', { className: 'bt-question-row', role: 'group', 'aria-label': attention.question },
    attention.options.map(option => {
      const selected = draft.choice === option
      return h('button', { key: option, className: 'bt-question-option', type: 'button', 'aria-pressed': selected,
        disabled: busy, onClick: () => change({ choice: selected ? undefined : option }) },
      selected ? h(CheckIcon) : null, attention.profileReview ? t(option) : option)
    })) : null,
  attention.freeText !== false ? h('textarea', { className: 'bt-input', value: draft.text ?? '', readOnly: busy,
    rows: 1, maxLength: 65536, 'aria-label': t('Answer this work question'),
    placeholder: t(draft.choice ? 'Add details (optional)' : 'Type an answer…'),
    onChange: event => change({ text: event.target.value }),
    onCompositionStart: () => { composing.current = true },
    onCompositionEnd: () => { composing.current = false },
    onBlur: () => { composing.current = false },
    onKeyDown(event) {
      if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
        if (event.key === 'Escape') event.stopPropagation()
        return
      }
      if (event.key !== 'Enter' || event.shiftKey) return
      event.preventDefault()
      if (canSubmit) event.currentTarget.form?.requestSubmit()
    } }) : null,
  h('button', { type: 'submit', className: 'bt-question-send', disabled: !canSubmit }, t(busy ? 'Sending answer…' : 'Send answer')))
}

function DraftReview({ edit }) {
  const draft = edit.draft ?? {}
  const answer = plainAnswer(draft) || (typeof edit.attempt?.answer.text === 'string' ? edit.attempt.answer.text : '')
  const values = edit.attempt?.answer.values ?? { ...draft.inputs, ...draft.choices, ...draft.forms }
  if (!answer && !Object.keys(values).length) return null
  return h('details', { className: 'bt-question-review' },
    h('summary', null, t('Review your local answer · v{version}', { version: edit.version }), h(ChevronDownIcon)),
    h('pre', { tabIndex: 0 }, answer || JSON.stringify(values, null, 2)))
}

function Evidence({ load, onFailure, redact }) {
  const [page, setPage] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  async function more() {
    setBusy(true)
    setError(false)
    try {
      const next = await load(page?.pagination?.cursor)
      setPage({ ...next, text: (page?.text ?? '') + next.text })
    } catch (problem) {
      onFailure(problem)
      setError(true)
    } finally { setBusy(false) }
  }
  return h('details', { onToggle: event => { if (event.currentTarget.open && !page && !busy) void more() } },
    h('summary', null, t('Original evidence'), h(ChevronDownIcon)),
    page ? h('pre', { tabIndex: 0 }, redact(page.text)) : null,
    busy ? h('span', { role: 'status' }, t('Loading…')) : null,
    error ? h('p', { role: 'alert' }, t('Evidence is no longer available.')) : null,
    error || page?.pagination?.truncated ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
      onClick: more }, t(error ? 'Retry' : 'Load more evidence')) : null)
}

export function MainQuestion({ control, goal, state, edits, expanded, call, onSettled, onFailure, redact, openConnectors }) {
  const { assignment } = control
  const attention = profileQuestion(control.attention)
  const { id, version, view } = attention
  const key = questionVersion(control)
  const target = { instanceId: state.binding.instanceId, conversationId: state.conversationId ?? 'main',
    workItemId: control.workItemId, ticketId: control.ticketId, attentionId: id, attentionVersion: version }
  const source = edits.forWork(state, control)
  const records = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const edit = records[key] ?? {}
  const update = patch => source.update(key, { version, ...patch })
  const [open, setOpen] = useState(expanded)
  const header = useRef(null)
  const answering = useRef(false)
  const titleId = useId()
  const panelId = useId()
  const allowed = !state.connection?.connected || !attention.localOnly && state.connection.capabilities.includes('command')
  const reason = unavailable(control, allowed) ?? edit.lock
  const read = edit.read || attention.read
  useLayoutEffect(() => {
    if (!reason || !answering.current) return
    answering.current = false
    if (document.activeElement === document.body) header.current?.focus({ preventScroll: true })
  }, [reason])
  const markRead = async () => {
    if (read || source.getSnapshot()[key]?.reading) return
    if (attention.read === undefined) { update({ read: true }); return }
    update({ reading: true, readError: false })
    try {
      await call('work-question-read', target)
      update({ read: true })
    } catch (error) {
      onFailure(error)
      update({ readError: true })
    } finally { update({ reading: false }) }
  }
  const submit = async answer => {
    const current = source.getSnapshot()[key]
    if (reason || current?.lock || current?.busy) return
    const attempt = JSON.stringify(current?.attempt?.answer) === JSON.stringify(answer)
      ? current.attempt : { commandId: crypto.randomUUID(), answer }
    answering.current = header.current?.parentElement.contains(document.activeElement)
    update({ attempt, busy: true, error: null })
    try {
      const receipt = await call(view ? 'work-answer-view' : 'work-answer', { ...target, ...answer,
        commandId: attempt.commandId, expectedGeneration: assignment.generation, expectedDirectionVersion: control.ticketVersion })
      update({ lock: 'answered', draft: null, attempt: null, receipt: receipt?.attention })
    } catch (error) {
      if (onFailure(error)) return
      const stale = ['ATTENTION_STALE', 'TICKET_STOPPED', 'NOT_FOUND'].includes(error.code)
      update({ lock: stale ? 'expired' : undefined, error: stale ? null : error.message })
    } finally {
      await onSettled()
      update({ busy: false })
    }
  }
  const answer = attention.status === 'answered' ? attention : edit.receipt
  const connector = attention.connectorRequest
  const connectorStatus = !answer ? reason === 'expired' ? 'expired' : 'pending'
    : ({ 'Allow for this work': 'connected', 'Connection ready': 'connected', 'Connection request expired': 'expired',
      'Decline for this work': 'declined' })[answer.answerText] ?? 'canceled'
  const controls = { draft: edit.draft ?? {}, busy: edit.busy, submit,
    change: patch => update({ draft: { ...edit.draft, ...patch }, attempt: null, error: null }) }
  const title = connector ? t('Connector request') : view?.title || (attention.localOnly ? t(attention.question) : attention.question)
  const toggle = () => {
    if (!open) void markRead()
    setOpen(!open)
  }
  return h('article', { className: 'bt-question', 'data-main-question': id, 'data-question-version': version,
    'aria-labelledby': titleId, 'data-state': reason ?? 'waiting', onKeyDown: event => {
      if (open && event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !event.defaultPrevented) {
        event.stopPropagation()
        setOpen(false)
        header.current.focus()
      }
    } },
  h('button', { type: 'button', ref: header, className: 'bt-question-header', 'aria-expanded': open,
    'aria-controls': panelId, onClick: toggle },
    h('span', { id: titleId, className: 'bt-question-title' }, title),
    !open || reason ? h('span', { className: 'bt-question-source', title: goal }, roleName('worker'), ' · ', goal) : null,
    h('span', { className: 'bt-question-state', role: 'status' }, !read ? h('span', { className: 'bt-question-unread', 'aria-label': t('Unread') }) : null,
      reason === 'answered' ? h(CheckIcon) : null, statusText(reason)),
    h(ChevronDownIcon, { className: 'bt-question-caret' })),
  h('div', { id: panelId, hidden: !open, className: 'bt-question-panel' }, open ? [
    attention.reason && attention.reason !== title ? h('p', { key: 'reason' }, attention.reason) : null,
    attention.impact ? h('p', { key: 'impact' }, h('strong', null, t('Impact')), ' · ', attention.impact) : null,
    attention.evidence ? h('p', { key: 'evidence' }, h('strong', null, t('Evidence')), ' · ', attention.evidence) : null,
    !reason ? h('p', { key: 'destination', className: 'bt-question-source bt-question-note' },
      t('Answer goes to {role} · {goal}', { role: roleName('worker'), goal })) : null,
    reason === 'permission' ? h('p', { key: 'permission' }, t('You can view this question, but only an authorized user can answer.')) : null,
    reason && view ? h(ProductWorkView, { key: 'result', title: '', view: view.view, answer: answer?.answerView ?? null }) : null,
    connector ? h(ConnectorCard, { key: 'connector', request: { ...connector, status: connectorStatus },
      actions: { submit, openConnectors }, readOnly: Boolean(reason), busy: !!edit.busy, error: edit.error ? t(edit.error) : '' }) : null,
    reason && !connector && !view && attention.options?.length ? h('p', { key: 'options', className: 'bt-question-note' },
      attention.options.map(option => attention.profileReview ? t(option) : option).join(' · ')) : null,
    answer && !connector && !view ? h('p', { key: 'answer', className: 'bt-question-answer' }, answer.answeredBy ? `${t('Answered by')} ${answer.answeredBy} · ` : '',
      attention.profileReview && answer.answerText ? t(answer.answerText) : answer.answerText) : null,
    ...Object.entries(records).filter(([id]) => id !== key || reason).map(([id, value]) => h(DraftReview, { key: id, edit: value })),
    !reason && !connector ? h('div', { key: 'fields', className: 'bt-question-fields', 'aria-busy': !!edit.busy,
      onFocus: () => void markRead() }, view ? h(WorkAnswerFields, { ...controls, view: view.view }) : h(AnswerForm, { ...controls, attention })) : null,
    edit.error && !reason && !connector ? h('p', { key: 'error', role: 'alert', className: 'bt-main-error' }, t(edit.error)) : null,
    h('div', { key: 'context', className: 'bt-question-context' },
      h(Evidence, { onFailure, redact, load: after => call('evidence', { instanceId: target.instanceId,
        conversationId: target.conversationId, workItemId: target.workItemId, ref: { kind: 'trigger' }, maxBytes: 4096, after }) }),
      h('details', null, h('summary', null, `${t('Question version')} ${version}`, h(ChevronDownIcon)),
        h('pre', { tabIndex: 0 }, [control.workItemId, control.ticketId, attention.assignmentId, assignment?.generation, id].filter(Boolean).join('\n'))),
      read ? h('span', null, t('Question read')) : h('button', { className: 'bt-question-link', type: 'button',
        disabled: edit.reading, onClick: event => {
          if (event.detail === 0) header.current?.focus()
          void markRead()
        } }, t('Mark as read'))),
    edit.readError ? h('p', { key: 'read-error', role: 'alert' }, t('Could not mark this question as read.')) : null,
  ] : null))
}

export const MAIN_QUESTION_CSS = `
.bt-connector-card .bt-q-foot{flex-wrap:wrap}
.bt-connector-card .bt-q-error{color:var(--bt-danger);overflow-wrap:anywhere}
.bt-main-questions{
  display:grid;grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content;align-content:start;
  box-sizing:border-box;width:min(100%,880px);margin:8px auto;background:var(--bt-surface-raised);
  border:1px solid var(--bt-line);border-radius:var(--bt-radius-card)
}
.bt-main-questions:has(>.bt-question){background:transparent;border:0;row-gap:8px}
.bt-native-main-input .bt-main-questions{
  width:min(880px,100% - 32px);margin:8px auto 4px;min-height:72px;max-height:min(46vh,max(152px,100vh - 320px));
  overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scroll-padding:8px
}
.bt-question{
  container:bt-question/inline-size;min-width:0;box-sizing:border-box;overflow-wrap:anywhere;text-align:start;
  background:var(--bt-surface-raised);color:var(--bt-ink);border-radius:var(--bt-radius-card);
  font:400 var(--dsh-content-font-size,var(--bt-font-body))/1.55 var(--bt-font)
}
.bt-main-questions>.bt-question[data-state=waiting]{border:1px solid var(--bt-line);box-shadow:var(--bt-shadow-sm)}
.bt-main-questions>.bt-question:not([data-state=waiting]):has(>.bt-question-header[aria-expanded=false]){background:transparent}
.bt-question :is(p,pre){margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.bt-question strong{font-weight:600}
.bt-question pre{font:400 13px/1.55 ui-monospace,Consolas,monospace;max-height:16em;overflow:auto;scrollbar-width:thin;margin-block:4px 8px;padding:12px;border-radius:var(--bt-radius-input);background:var(--bt-surface-soft);color:var(--bt-ink)}
.bt-question button,.bt-question summary{font:inherit;color:inherit;cursor:pointer;overflow-wrap:anywhere;white-space:normal;min-width:0;max-width:100%;height:auto}
.bt-question button{box-sizing:border-box;min-height:36px;border-radius:var(--bt-radius-input);border:0}
.bt-question button:disabled{opacity:.6;cursor:default}
.bt-question :is(button,input,textarea,select,summary,pre):focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-question .bt-question-header{
  width:100%;display:grid;grid-template-columns:minmax(0,1fr) fit-content(44%) 16px;gap:4px 12px;
  align-items:center;padding:12px 16px;text-align:start;border-radius:var(--bt-radius-card);background:transparent
}
.bt-question .bt-question-header:focus-visible{outline-offset:-3px}
.bt-question .bt-question-header:hover{background:var(--bt-surface-hover)}
.bt-question-title{grid-area:1/1;min-width:0;font-weight:600;white-space:pre-wrap;line-height:1.45;font-size:var(--dsh-content-font-size,var(--bt-font-heading))}
.bt-question[data-state=answered] .bt-question-title{font-weight:500}
.bt-question-header .bt-question-source{grid-area:2/1;min-width:0;font-size:12px;line-height:18px;color:var(--bt-ink-2)}
.bt-question-header[aria-expanded=false] :is(.bt-question-title,.bt-question-source){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-question-state,.bt-question-check{display:flex;align-items:center;gap:8px;min-width:0}
.bt-question-state{grid-area:1/2;justify-self:end;color:var(--bt-ink-2);font-size:12px;line-height:18px;font-weight:500}
.bt-question[data-state=waiting] .bt-question-state{color:var(--bt-accent-text)}
.bt-main-questions>.bt-question[data-state=waiting] .bt-question-state{background:var(--bt-accent-soft);padding:4px 8px;border-radius:var(--bt-radius-row)}
.bt-question[data-state=answered] .bt-question-state{color:var(--bt-green)}
.bt-question-state svg,.bt-question-option svg,.bt-question-caret{flex:none;width:16px;height:16px}
.bt-question-caret{grid-area:1/3;color:var(--bt-ink-2)}
.bt-question-source~:is(.bt-question-state,.bt-question-caret){grid-row:1 / span 2}
.bt-question-header[aria-expanded=true] .bt-question-caret{transform:rotate(180deg)}
.bt-question-unread{flex:none;width:6px;height:6px;background:var(--bt-accent);border-radius:var(--bt-radius-round);corner-shape:round}
.bt-question-panel:not([hidden]),.bt-question-stack,.bt-question-fields,.bt-question-field{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:8px}
.bt-question-panel:not([hidden]){padding:0 16px 8px}
.bt-question-panel>[role=alert]{color:var(--bt-danger);font-size:13px;line-height:1.55}
.bt-question .bt-question-note{font-size:13px;line-height:20px;color:var(--bt-ink-2)}
.bt-question .bt-question-answer{
  justify-self:end;max-width:min(86%,680px);box-sizing:border-box;padding:8px 16px;
  border-radius:var(--bt-radius-popover);border-end-end-radius:var(--bt-radius-menu-item);background:var(--bt-user);color:var(--bt-user-ink)
}
.bt-question-row,.bt-question-context{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.bt-question-context{gap:4px 16px;color:var(--bt-ink-2);font-size:12px;line-height:18px}
.bt-question-context>*{min-width:0;max-width:100%}
.bt-question-context>:last-child{margin-inline-start:auto}
.bt-question-context details[open]{flex-basis:100%}
.bt-question-context summary,.bt-question-review summary{display:flex;align-items:center;gap:4px;width:fit-content;min-height:32px;box-sizing:border-box;list-style:none;border-radius:var(--bt-radius-tag)}
.bt-question :is(.bt-question-context,.bt-question-review) summary:hover{color:var(--bt-ink)}
.bt-question :is(.bt-question-context,.bt-question-review) summary svg{width:14px;height:14px;flex:none}
.bt-question :is(.bt-question-context details,.bt-question-review)[open]>summary svg{transform:rotate(180deg)}
.bt-question .bt-question-link{min-height:32px;background:transparent;color:var(--bt-accent-text);padding:4px 8px}
.bt-question .bt-question-link:enabled:hover{background:var(--bt-accent-soft)}
.bt-question-review{padding:4px 12px;border-radius:var(--bt-radius-input);background:var(--bt-surface-soft);font-size:13px}
.bt-question .bt-main-work-view{min-width:0;max-width:100%;overflow:auto}

.bt-question-field{font-size:13px;flex:1 1 160px;gap:4px}
.bt-question-check{min-height:36px;accent-color:var(--bt-accent)}
.bt-question :is(.bt-input,.bt-select),.bt-question .bt-question-option{
  width:100%;box-sizing:border-box;background:var(--bt-surface-raised);color:var(--bt-ink);font:400 var(--dsh-content-font-size,var(--bt-font-body))/1.55 var(--bt-font);
  min-height:36px;height:auto;min-width:0;border:1px solid var(--bt-line-2);border-radius:var(--bt-radius-input);padding:8px 12px
}
.bt-question :is(.bt-input,.bt-select):hover{border-color:var(--bt-control-edge)}
.bt-question :is(.bt-input,.bt-select):focus{border-color:var(--bt-focus);box-shadow:0 0 0 3px var(--bt-accent-soft)}
.bt-question :is(.bt-input,.bt-select):focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-question textarea.bt-input{resize:vertical;field-sizing:content;min-height:40px;max-height:160px;scrollbar-width:thin;overflow-wrap:anywhere}
.bt-question-compose textarea.bt-input:not(:focus,:hover){background:var(--bt-surface-soft);border-color:transparent}
.bt-question textarea.bt-input::placeholder{color:var(--bt-ink-3);opacity:1}
.bt-question .bt-question-option{display:flex;align-items:center;gap:4px 8px;text-align:start;flex-wrap:wrap;width:auto;justify-content:flex-start;padding-block:6px;background:var(--bt-surface-soft);border-color:transparent}
.bt-question .bt-question-option:enabled:hover{background:var(--bt-surface-hover);border-color:var(--bt-line-2)}
.bt-question-option>.bt-question-note{flex-basis:100%}
.bt-question .bt-question-option[aria-pressed]{position:relative;padding-inline-start:36px}
.bt-question-compose .bt-question-option{border-radius:var(--bt-radius-popover);padding-inline-end:16px}
.bt-question-option[aria-pressed]::before,.bt-question-option[aria-pressed]>svg{position:absolute;inset-inline-start:12px;top:calc(.5lh - 2px);width:16px;height:16px;box-sizing:border-box}
.bt-question-option[aria-pressed]::before{content:'';border:1px solid var(--bt-control-edge);border-radius:var(--bt-radius-tag);background:var(--bt-surface-raised)}
.bt-question-compose .bt-question-option[aria-pressed]::before{border-radius:var(--bt-radius-round);corner-shape:round}
.bt-question .bt-question-option[aria-pressed=true],.bt-question .bt-question-option[aria-pressed=true]:enabled:hover{border-color:var(--bt-focus);background:var(--bt-accent-soft)}
.bt-question-option[aria-pressed=true]::before{background:var(--bt-accent);border-color:transparent}
.bt-question-option[aria-pressed=true]>svg{color:var(--bt-accent-ink)}
.bt-question .bt-question-send{
  justify-self:end;align-self:end;padding:8px 16px;min-height:40px;border-radius:var(--bt-radius-popover);
  font-size:var(--bt-font-body);line-height:20px;font-weight:500;color:var(--bt-accent-ink);background:var(--bt-accent);position:relative;isolation:isolate
}
.bt-question .bt-question-send:disabled{opacity:1;background:var(--bt-surface-soft);color:var(--bt-ink-3)}
.bt-question .bt-question-send:enabled::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:inherit;background:var(--bt-accent-ink);filter:invert(1);opacity:.08}
.bt-question .bt-question-send:enabled:hover::before{opacity:.16}
@container bt-question (min-width:440px){
  .bt-question-compose{grid-template-columns:minmax(0,1fr) fit-content(40%);align-items:end}
  .bt-question-compose:has(>textarea)>.bt-question-row{grid-column:1/-1}
  .bt-question-compose>.bt-question-send{grid-column:2}
}
@container bt-question (max-width:439px){
  .bt-question .bt-question-header{grid-template-columns:minmax(0,1fr) 16px;padding:12px;gap:4px 8px}
  .bt-question-header .bt-question-state{grid-area:auto/1;justify-self:start}
  .bt-question-header .bt-question-caret{grid-area:1/2}
  .bt-question-panel:not([hidden]){padding:0 12px 8px}
  .bt-question-context{column-gap:12px}
}
@keyframes bt-question-select{from{opacity:0;scale:.72}to{opacity:1;scale:1}}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-question :is(.bt-question-panel:not([hidden]),details[open]>pre){animation:bt-main-reveal var(--bt-duration-enter) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-question :is(.bt-question-caret,summary svg){transition:transform var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-question :is(.bt-question-option[aria-pressed=true]>svg,.bt-question-state>svg){animation:bt-question-select var(--bt-duration-enter) var(--bt-ease-spring,var(--bt-ease-out))}
  body:not([data-bt-motion=quiet]) .bt-question-option::before,
  body:not([data-bt-motion=quiet]) .bt-question :is(.bt-question-option,.bt-input,.bt-question-header,.bt-question-send){transition:background-color var(--bt-duration-fast) var(--bt-ease-out),border-color var(--bt-duration-fast) var(--bt-ease-out),box-shadow var(--bt-duration-fast) var(--bt-ease-out)}
}
`
