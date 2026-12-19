import { createSource } from './sources.js'

// Work details can unmount while a write is in flight. Restore only after a fresh read confirms the same principal.
const drafts = new WeakMap()
const unavailable = 'Could not verify this work item. Refresh to try again.'
const unsupported = 'This Host does not provide direction history.'
const revoked = new Set(['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED', 'HTTP_401', 'HTTP_403'])
const changed = new Set(['STALE_ASSIGNMENT', 'WORK_VERSION_CHANGED', 'TICKET_VERSION_CONFLICT', 'IDENTITY_CONFLICT'])
const versionKey = detail => JSON.stringify([detail.ticketId, detail.directionVersion, detail.assignment?.id,
  detail.assignment?.generation, detail.assignment?.sessionId])

export function directionTarget({ instanceId, conversationId, mainId, workBriefId, workItemId, ticketId }) {
  return { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId }
}

export function directionSession({ detail, call, readOnly, onRefresh }) {
  const target = directionTarget(detail)
  const state = createSource({ busy: 'read', draft: '' })
  let latest = detail
  let active
  let draftKey
  let command
  let base
  let previousScope
  let cache = drafts.get(call)
  if (!cache) {
    cache = new Map()
    drafts.set(call, cache)
  }

  function remember(draft) {
    cache.delete(draftKey)
    if (draft) cache.set(draftKey, { draft, base, command })
    if (cache.size > 32) cache.delete(cache.keys().next().value)
  }

  function edit(draft, rebind = false) {
    const current = state.getSnapshot()
    if (!current.writable || active || current.uncertain) return
    if (!current.draft || rebind) base = versionKey(current.data)
    if (rebind || command?.text !== draft.trim()) command = undefined
    remember(draft)
    state.set({ ...current, draft, saved: undefined, retry: !!command, stale: !!draft && base !== versionKey(current.data) })
  }

  function verify(result) {
    const history = result?.directionHistory
    if (!history?.scope || !Array.isArray(history.entries)) throw Object.assign(new Error(unsupported), { code: 'UNAVAILABLE' })
    if (previousScope && previousScope !== history.scope) throw Object.assign(new Error(unavailable), { code: 'INSTANCE_NOT_AUTHORIZED' })
    if (Object.entries(target).some(([key, value]) => !value || result[key] !== value)
      || result.intake !== 'accepted'
      || !Number.isSafeInteger(result.directionVersion) || result.directionVersion < 1
      || result.directionVersion < latest.directionVersion || (result.assignment?.revision ?? 0) < (latest.assignment?.revision ?? 0)) {
      throw Object.assign(new Error(unavailable), { code: 'WORK_VERSION_CHANGED' })
    }
    return history
  }

  async function load({ more, send, initial } = {}) {
    const before = state.getSnapshot()
    if (active || more && !before.data?.directionHistory.cursor) return
    const controller = new AbortController()
    const { signal } = controller
    active = controller
    state.set({ ...before, busy: send ? 'send' : 'read', error: undefined })
    let saved = before.saved
    let conflict = false
    let draft = before.draft
    const read = async cursor => {
      const result = await call('work-detail', { ...target, directionHistory: true,
        ...(cursor ? { directionCursor: cursor } : {}), ...(command ? { directionCommandId: command.commandId } : {}) }, signal)
      signal.throwIfAborted()
      verify(result)
      return result
    }
    try {
      if (send) {
        try {
          const receipt = await call('work-follow-up', command, signal)
          signal.throwIfAborted()
          if (receipt?.id && receipt.instanceId === target.instanceId && receipt.mainId === target.mainId
            && receipt.workBriefId === target.workBriefId && receipt.workItemId === target.workItemId
            && receipt.ticketId === target.ticketId && receipt.text === command.text && receipt.attachment === 'attached'
            && receipt.directionVersion === command.expectedTicketVersion + 1) {
            saved = receipt
            draft = ''
            command = undefined
            remember(draft)
          }
        } catch (failure) {
          signal.throwIfAborted()
          if (revoked.has(failure?.code)) throw failure
          conflict = changed.has(failure?.code)
        }
      }
      let data
      const previous = more && before.data.directionHistory
      if (initial?.directionHistory && !command) {
        verify(initial)
        data = initial
      } else {
        try { data = await read(previous?.cursor) }
        catch (failure) {
          if (!previous || failure?.code !== 'WORK_VERSION_CHANGED') throw failure
          data = await read()
          more = false
        }
      }
      signal.throwIfAborted()
      const { scope } = data.directionHistory
      if (!previousScope) {
        previousScope = scope
        draftKey = JSON.stringify([scope, target.instanceId, target.conversationId, target.mainId, target.workBriefId, target.workItemId])
        const restored = cache.get(draftKey)
        if (restored) {
          draft = restored.draft
          base = restored.base
          command = restored.command
          if (command && command.ticketId === target.ticketId) data = await read()
          else command = undefined
        }
      }
      signal.throwIfAborted()
      const history = data.directionHistory
      if (command) {
        // A Host that ignored the lookup cannot confirm the absence of a receipt.
        if (history.checkedCommandId !== command.commandId) throw new Error(unavailable)
        if (history.receipt) {
          const row = history.receipt
          if (!row.id || row.kind !== 'follow-up' || !row.attached || row.version !== command.expectedTicketVersion + 1) {
            throw new Error(unavailable)
          }
          saved = row
          draft = ''
          command = undefined
          remember(draft)
        } else if (conflict) {
          base = undefined
          remember(draft)
        }
      }
      if (saved && (saved.directionVersion ?? saved.version) > data.directionVersion) throw new Error(unavailable)
      if (more && versionKey(before.data) === versionKey(data)) {
        const entries = new Map([...previous.entries, ...history.entries].map(row => [`${row.kind}:${row.id}`, row]))
        data = { ...data, directionHistory: { ...history, entries: [...entries.values()] } }
      }
      latest = data
      const writable = !readOnly && history.canFollowUp === true && !history.blocked && !!history.current
        && (!data.assignment || !!data.assignment.generation) && !['stopping', 'stopped'].includes(data.status)
      const stale = !!draft && base !== versionKey(data)
      state.set({ data, draft, saved, stale, writable, retry: !!command && !stale })
    } catch (failure) {
      if (signal.aborted) return
      const denied = revoked.has(failure?.code)
      const missing = ['UNAVAILABLE', 'UNKNOWN_ENDPOINT', 'INVALID_INPUT', 'HTTP_404'].includes(failure?.code)
      state.set({ draft: denied ? '' : draft, saved: denied ? undefined : saved, uncertain: !!command,
        error: missing ? unsupported : command ? 'Receipt unconfirmed. Check again before retrying.' : unavailable })
    } finally {
      if (active === controller) active = undefined
      if (!signal.aborted && (saved && saved !== before.saved || conflict)) {
        try { await onRefresh?.() } catch { /* The command receipt is independent of the parent detail refresh. */ }
      }
    }
  }

  function submit(event) {
    event.preventDefault()
    const { data, draft, stale, writable } = state.getSnapshot()
    const text = draft.trim()
    if (active || !writable || stale || !text || tooLarge(text)) return
    const { instanceId, conversationId, workItemId, ticketId } = target
    command ??= { instanceId, conversationId, workItemId, ticketId, text, commandId: crypto.randomUUID(),
      expectedTicketVersion: data.directionVersion, ...(data.assignment ? { expectedGeneration: data.assignment.generation } : {}) }
    remember(draft)
    return load({ send: true })
  }

  function sync(next) {
    if (next.directionVersion < latest.directionVersion || (next.assignment?.revision ?? 0) < (latest.assignment?.revision ?? 0)) return
    latest = next
    if (active && state.getSnapshot().busy === 'send') return
    active?.abort()
    active = undefined
    return load({ initial: next })
  }

  function dispose() {
    active?.abort()
    active = undefined
  }

  return { state, edit, submit, load, sync, dispose }
}

export const tooLarge = text => new TextEncoder().encode(text).byteLength > 32768
