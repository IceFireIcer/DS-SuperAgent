import { createElement as h, useEffect, useRef, useState } from 'react'
import { t } from './i18n.js'

function StopWork({ item, execute }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const identity = useRef(null)
  const version = `${item.stop.expectedTicketVersion}:${item.stop.expectedGeneration}`
  useEffect(() => { setConfirming(false); identity.current = null }, [version])
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), 5000)
    return () => clearTimeout(timer)
  }, [confirming])

  async function stop() {
    if (!confirming) { setConfirming(true); return }
    setConfirming(false)
    setBusy(true)
    setError('')
    identity.current ??= crypto.randomUUID()
    try {
      await execute('work-stop', { workItemId: item.id, ticketId: item.ticketId,
        ...item.stop, commandId: identity.current, reason: 'Stopped by the user from Work.' })
      identity.current = null
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  return h('div', { className: 'bt-work-stop' },
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
      'aria-label': t(confirming ? 'Confirm stop for {goal}' : 'Stop work: {goal}', { goal: item.goal }),
      onKeyDown: event => { if (event.key === 'Escape') setConfirming(false) }, onClick: stop },
    busy ? t('Stopping…') : t(confirming ? 'Confirm stop' : 'Stop work')),
    error ? h('span', { className: 'bt-main-error', role: 'alert' }, error) : null)
}

export function BoardActions({ item, execute, position, draft = {} }) {
  if (!execute || !item.ticketId || item.canChange === false || item.state === 'stopped'
    || ['stopped', 'stopping'].includes(item.detail) || ['stopped', 'stopping'].includes(item.status)) return null
  const { requests, drafts } = position
  const setDraft = change => drafts.set(current => ({ ...current, [item.id]: { ...current[item.id], ...change } }))
  async function saveNote(event) {
    event.preventDefault()
    const text = draft.text?.trim()
    const previous = requests.get(item.id)
    if (!text || previous?.running) return
    const commandId = previous?.text === text ? previous.commandId : crypto.randomUUID()
    const request = { text, commandId, running: true }
    requests.set(item.id, request)
    setDraft({ busy: true, error: '', saved: false })
    try {
      await execute('work-follow-up', { commandId, workItemId: item.id, ticketId: item.ticketId, text,
        ...(item.conversationId ? { conversationId: item.conversationId } : {}) })
      if (requests.get(item.id) !== request) return
      requests.delete(item.id)
      setDraft({ text: '', open: false, busy: false, saved: true })
    } catch (failure) {
      if (requests.get(item.id) !== request) return
      request.running = false
      setDraft({ busy: false, error: failure.message })
    }
  }
  return h('div', { className: 'bt-work-actions' },
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'aria-expanded': Boolean(draft.open),
      disabled: draft.busy, onClick: () => setDraft({ open: !draft.open, saved: false }) }, t(draft.open ? 'Close note' : 'Add note')),
    item.stop ? h(StopWork, { item, execute }) : null,
    draft.open ? h('form', { onSubmit: saveNote },
      h('label', { className: 'bt-field' }, t('Work follow-up'),
        h('textarea', { className: 'bt-input', value: draft.text ?? '', maxLength: 32768, disabled: draft.busy,
          onChange: event => setDraft({ text: event.target.value }) })),
      h('button', { type: 'submit', className: 'bt-soft bt-soft-sm', disabled: draft.busy || !draft.text?.trim() }, t('Send follow-up'))) : null,
    draft.error ? h('p', { role: 'alert', className: 'bt-main-error' }, draft.error) : null,
    draft.saved ? h('p', { role: 'status' }, t('Follow-up saved.')) : null)
}
