import { createElement as h, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CheckIcon, ChevronDownIcon } from './icons.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'
import { createSource } from './sources.js'
import { ProductWorkView, WorkAnswerFields } from './product-work-view.js'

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

function AnswerForm({ attention, draft, change, submit, busy }) {
  const answer = plainAnswer(draft)
  const canSubmit = !busy && answer && (attention.freeText !== false || attention.options.includes(answer))
  return h('form', { className: 'bt-question-stack', onSubmit(event) {
    event.preventDefault()
    if (canSubmit) submit({ text: answer })
  } },
  attention.options?.length ? h('div', { className: 'bt-question-row', role: 'group', 'aria-label': attention.question },
    attention.options.map(option => {
      const selected = draft.choice === option
      return h('button', { key: option, className: 'bt-question-option', type: 'button', 'aria-pressed': selected,
        disabled: busy, onClick: () => change({ choice: selected ? undefined : option }) },
      selected ? h(CheckIcon) : null, option)
    })) : null,
  attention.freeText !== false ? h('textarea', { className: 'bt-input', value: draft.text ?? '', readOnly: busy,
    rows: 2, maxLength: 65536, 'aria-label': t('Answer this work question'),
    placeholder: t(draft.choice ? 'Add details (optional)' : 'Type an answer…'),
    onChange: event => change({ text: event.target.value }), onKeyDown(event) {
      if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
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
    h('summary', null, t('Review your local answer · v{version}', { version: edit.version })),
    h('pre', null, answer || JSON.stringify(values, null, 2)))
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
    h('summary', null, t('Original evidence')),
    page ? h('pre', null, redact(page.text)) : null,
    busy ? h('span', { role: 'status' }, t('Loading…')) : null,
    error ? h('p', { role: 'alert' }, t('Evidence is no longer available.')) : null,
    error || page?.pagination?.truncated ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
      onClick: more }, t(error ? 'Retry' : 'Load more evidence')) : null)
}

export function MainQuestion({ control, goal, state, edits, expanded, call, onSettled, onFailure, redact }) {
  const { attention, assignment } = control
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
  const allowed = !state.connection?.connected || state.connection.capabilities.includes('command')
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
  const controls = { draft: edit.draft ?? {}, busy: edit.busy, submit,
    change: patch => update({ draft: { ...edit.draft, ...patch }, attempt: null, error: null }) }
  const title = view?.title || attention.question
  const toggle = () => {
    if (!open) void markRead()
    setOpen(!open)
  }
  return h('article', { className: 'bt-question', 'data-main-question': id, 'data-question-version': version,
    'aria-labelledby': titleId, 'data-state': reason ?? 'waiting', onKeyDown: event => {
      if (open && event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
        event.stopPropagation()
        setOpen(false)
        header.current.focus()
      }
    } },
  h('button', { type: 'button', ref: header, className: 'bt-question-header', 'aria-expanded': open,
    'aria-controls': panelId, onClick: toggle },
    h('span', { className: 'bt-question-source' }, roleName('worker'), ' · ', goal),
    h('span', { className: 'bt-question-state', role: 'status' }, !read ? h('span', { className: 'bt-question-unread', 'aria-label': t('Unread') }) : null,
      reason === 'answered' ? h(CheckIcon) : null, statusText(reason), h(ChevronDownIcon)),
    h('span', { id: titleId, className: 'bt-question-title' }, title)),
  h('div', { id: panelId, hidden: !open, className: 'bt-question-panel' }, open ? [
    attention.reason ? h('p', { key: 'reason' }, attention.reason) : null,
    attention.impact ? h('p', { key: 'impact' }, h('strong', null, t('Impact')), ' · ', attention.impact) : null,
    attention.evidence ? h('p', { key: 'evidence' }, h('strong', null, t('Evidence')), ' · ', attention.evidence) : null,
    h('div', { key: 'context', className: 'bt-question-context' },
      h('span', null, t('Answer goes to {role} · {goal}', { role: roleName('worker'), goal })),
      h(Evidence, { onFailure, redact, load: after => call('evidence', { instanceId: target.instanceId,
        conversationId: target.conversationId, workItemId: target.workItemId, ref: { kind: 'trigger' }, maxBytes: 4096, after }) }),
      h('details', { className: 'bt-question-note' }, h('summary', null, `${t('Question version')} ${version}`),
        h('pre', null, [control.workItemId, control.ticketId, attention.assignmentId, assignment?.generation, id].filter(Boolean).join('\n'))),
      read ? h('span', null, t('Question read')) : h('button', { className: 'bt-question-link', type: 'button',
        disabled: edit.reading, onClick: markRead }, t('Mark as read'))),
    edit.readError ? h('p', { key: 'read-error', role: 'alert' }, t('Could not mark this question as read.')) : null,
    reason === 'permission' ? h('p', { key: 'permission' }, t('You can view this question, but only an authorized user can answer.')) : null,
    reason && view ? h(ProductWorkView, { key: 'result', title: '', view: view.view, answer: answer?.answerView ?? null }) : null,
    reason && !view && attention.options?.length ? h('p', { key: 'options', className: 'bt-question-note' }, attention.options.join(' · ')) : null,
    answer && !view ? h('p', { key: 'answer' }, answer.answeredBy ? `${t('Answered by')} ${answer.answeredBy} · ` : '', answer.answerText) : null,
    ...Object.entries(records).filter(([id]) => id !== key || reason).map(([id, value]) => h(DraftReview, { key: id, edit: value })),
    !reason ? h('div', { key: 'fields', className: 'bt-question-fields', 'aria-busy': !!edit.busy,
      onFocus: () => void markRead() }, view ? h(WorkAnswerFields, { ...controls, view: view.view }) : h(AnswerForm, { ...controls, attention })) : null,
    edit.error && !reason ? h('p', { key: 'error', role: 'alert', className: 'bt-main-error' }, t(edit.error)) : null,
  ] : null))
}

export const MAIN_QUESTION_CSS = `
.bt-main-questions{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;width:min(100%,880px);margin:8px auto}
.bt-native-main-input .bt-main-questions{max-height:min(52vh,max(152px,100vh - 300px));overflow:auto;overscroll-behavior:contain;padding:4px;box-sizing:border-box}
.bt-question{min-width:0;background:var(--bt-card);color:var(--bt-ink);border:1px solid var(--bt-line-2);border-radius:16px;overflow-wrap:anywhere;font:400 14px/1.5 var(--bt-font);text-align:start;container-type:inline-size}
.bt-question[data-state=waiting]{border-color:color-mix(in srgb,var(--bt-accent) 32%,var(--bt-line-2))}
.bt-question :is(p,pre){margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.bt-question pre{font:400 13px/1.5 ui-monospace,Consolas,monospace;max-height:16em;overflow:auto;margin-block:8px}
.bt-question button,.bt-question summary{font:inherit;color:inherit;cursor:pointer;overflow-wrap:anywhere;white-space:normal;min-width:0;max-width:100%;height:auto}
.bt-question button{box-sizing:border-box;min-height:36px;border-radius:8px;border:0;transition:background-color .12s ease}
.bt-question button:disabled{opacity:.55;cursor:default}
.bt-question :is(button,input,textarea,select,summary):focus-visible{outline:2px solid color-mix(in srgb,var(--bt-accent) 45%,var(--bt-ink));outline-offset:2px}
.bt-question .bt-question-header{width:100%;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;align-items:center;padding:12px 16px;text-align:start;border-radius:16px;background:transparent}
.bt-question .bt-question-header:focus-visible{outline-offset:-3px}
.bt-question :is(.bt-question-header,.bt-question-link,.bt-question-option:not([aria-pressed=true])):enabled:hover{background:var(--bt-hover)}
.bt-question .bt-question-source,.bt-question .bt-question-note,.bt-question-context,.bt-question-state{font-size:13px;color:color-mix(in srgb,var(--bt-ink) 74%,var(--bt-card))}
.bt-question-source{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-question-title{grid-column:1/-1;font-weight:600;white-space:pre-wrap;font-size:var(--dsh-content-font-size,14px)}
.bt-question-header[aria-expanded=false] .bt-question-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-question-state,.bt-question-check{display:flex;align-items:center;gap:8px}
.bt-question-state svg,.bt-question-option svg{flex:none;width:16px;height:16px}
.bt-question-header[aria-expanded=true] .bt-question-state svg:last-child{transform:rotate(180deg)}
.bt-question-unread{width:8px;height:8px;background:var(--bt-accent);border-radius:50%;corner-shape:round}
.bt-question-panel:not([hidden]),.bt-question-stack,.bt-question-fields,.bt-question-field{display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
.bt-question-panel:not([hidden]){padding:0 16px 12px}
.bt-question-row,.bt-question-context{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.bt-question-context{border-block:1px solid var(--bt-line);padding-block:4px;gap:4px 12px}
.bt-question-context>*{min-width:0;max-width:100%}.bt-question-context>span:first-child{flex:1 1 200px}
.bt-question-context details[open]{flex-basis:100%}
.bt-question summary{line-height:1.5;min-height:32px;box-sizing:border-box;padding-block:6px}
.bt-question .bt-question-link{background:transparent;padding:4px 8px;text-decoration:underline;text-underline-offset:4px}
.bt-question-field{font-size:13px;flex:1 1 160px;min-width:0;gap:4px}
.bt-question-check{min-height:36px;accent-color:var(--bt-accent)}
.bt-question :is(.bt-input,.bt-select),.bt-question .bt-question-option{width:100%;box-sizing:border-box;background:var(--bt-card);color:var(--bt-ink);font:inherit;min-height:36px;height:auto;min-width:0;border:1px solid color-mix(in srgb,var(--bt-ink) 55%,var(--bt-card));border-radius:8px;padding:8px 12px}
.bt-question textarea.bt-input{resize:vertical;min-height:60px}
.bt-question .bt-question-option{display:flex;align-items:center;gap:8px;text-align:start;flex-wrap:wrap;width:auto;justify-content:flex-start}
.bt-question-option>.bt-question-note{flex-basis:100%}
.bt-question .bt-question-option[aria-pressed=true]{border-color:color-mix(in srgb,var(--bt-accent) 45%,var(--bt-ink));background:color-mix(in srgb,var(--bt-accent) 12%,var(--bt-card));font-weight:600}
.bt-question .bt-question-send{justify-self:end;padding:8px 16px;font-weight:500;color:var(--bt-accent-ink);background:var(--bt-accent);position:relative;isolation:isolate}
/* Increase contrast in either theme when the accent is close to the ink crossover. */
.bt-question .bt-question-send::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:inherit;background:var(--bt-accent-ink);filter:invert(1);opacity:.08}
.bt-question .bt-question-send:enabled:hover::before{opacity:.16}
.bt-question-review{background:var(--bt-hover);border-radius:8px;padding:4px 12px;font-size:13px}
.bt-question .bt-main-work-view{min-width:0;max-width:100%;overflow:auto}
@container (max-width:420px){.bt-question .bt-question-header{grid-template-columns:minmax(0,1fr);padding:12px}.bt-question-state svg:last-child{margin-inline-start:auto}.bt-question-panel:not([hidden]){padding:0 12px 12px}}
@media(prefers-reduced-motion:reduce){.bt-question button{transition:none}}
`
