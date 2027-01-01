import { createSource } from './sources.js'
import { groupDelegations } from './delegation-state.js'
import { t } from './i18n.js'
import { createInputAttachments, withInputAttachments } from './main-input-attachments.js'
import { expireInput, forgetInput, pendingInputs, recoverInput, rememberInput } from './main-input-recovery.js'
import { pinLocation } from './main-location-options.js'
export { mainInputKey } from './main-input-recovery.js'

const statuses = new Set(['queued', 'running', 'stopping', 'completed', 'stopped', 'interrupted', 'failed'])
const uncertain = code => !code || ['NETWORK', 'STORAGE_UNAVAILABLE', 'STORAGE_CLOSED', 'COMMIT_UNKNOWN', 'RETRY_EXHAUSTED',
  'CLIENT_JOURNAL_UNAVAILABLE', 'PRODUCT_UNAVAILABLE', 'RUNTIME_CLOSED', 'HOST_SHUTDOWN'].includes(code) || String(code).startsWith('HTTP_5')

export const idleMainInput = createSource({ draft: { text: '' }, attachments: [], receipts: [] })

export function mainInputStatus(status) {
  return ({ queued: t('Queued'), running: t('Processing message'), stopping: t('Stopping…'),
    stopped: t('Reply stopped'), completed: t('Replied'), interrupted: t('Reply interrupted'), failed: t('Reply failed') })[status]
}

export function mainInputError(error) {
  if (error.code === 'ENVIRONMENT_CHANGED') return t('The execution location changed. Select it again before sending.')
  if (error.code !== 'NETWORK' && !error.message?.includes('Could not reach the authorized Host.')) return error.message
  const offline = t('Client offline. Reconnect to check your messages.')
  return error.message && !offline.startsWith(error.message) ? `${offline} ${error.message}` : offline
}

// A burst of inputs can push the active reply and earlier queued rows out of the newest page.
// Continue backward only while the active input or queued messages are outside the current window.
export async function refreshInputWindow(page, previous, readEarlier, receipts = []) {
  if (!Number.isSafeInteger(page.cursor) || page.cursor < 1) return page
  const earlier = previous.filter(item => item.sequence < page.cursor)
  const active = page.activeTurn?.messageId
  const queued = page.health?.queuedInputs ?? 0
  const last = previous.at(-1)?.sequence
  const firstPending = earlier.find(item => ['queued', 'running', 'stopping'].includes(item.status))
  const countQueued = messages => messages.reduce((count, item) => count + Number(item.status === 'queued'), 0)
  const previousActive = earlier.find(item => item.id === active)
  let foundActive = !active || page.messages.some(item => item.id === active)
  let visibleQueued = countQueued(earlier) + countQueued(page.messages)
  const missing = new Set(receipts.map(receipt => receipt.id))
  if (missing.size) {
    for (const row of earlier) missing.delete(row.id)
    for (const row of page.messages) missing.delete(row.id)
  }
  const changed = earlier.some(item => ['running', 'stopping'].includes(item.status) && item.id !== active)
    || previousActive && previousActive.status !== page.activeTurn?.status || visibleQueued !== queued
  const through = changed && firstPending ? firstPending.sequence : (last ?? page.cursor) + 1
  const pages = [page]
  let cursor = page.cursor
  // Replace stale cached rows as the cursor moves. Each row is visited once even for long queues.
  while (cursor) {
    if (!missing.size && cursor <= through && (foundActive || previousActive?.sequence < cursor) && visibleQueued >= queued) break
    const older = await readEarlier(cursor)
    if (!older) return page
    if (!Array.isArray(older.messages) || older.inputScope !== page.inputScope || older.mainId !== page.mainId
      || older.conversationId !== page.conversationId || older.instanceId !== page.instanceId
      || older.cursor !== undefined && (!Number.isSafeInteger(older.cursor) || older.cursor < 1 || older.cursor >= cursor)) {
      if (last && cursor > last + 1) throw new Error(t('Main history did not advance.'))
      break
    }
    pages.push(older)
    cursor = older.cursor
    while (earlier.length && earlier.at(-1).sequence >= (cursor ?? 1)) {
      if (earlier.pop().status === 'queued') visibleQueued--
    }
    visibleQueued += countQueued(older.messages)
    if (missing.size) for (const row of older.messages) missing.delete(row.id)
    foundActive ||= older.messages.some(item => item.id === active)
  }
  if (pages.length === 1) return page
  pages.reverse()
  const works = groupDelegations(pages.flatMap(part => part.works ?? [])).flatMap(group => group.rows)
  return { ...page, messages: pages.flatMap(part => part.messages), works, cursor }
}

export function createMainInput({ key, instanceId, conversationId, call, onAccepted, onRevoked }) {
  const address = { instanceId, conversationId }
  const waiting = pendingInputs(key)
  const expiry = new Map(waiting.map(item => [item.request.commandId, expireInput(key, item)]))
  const initialDraft = { text: '' }
  const source = createSource({ draft: initialDraft, attachments: [], sending: false, uploading: false,
    pending: waiting.shift() ?? null, receipts: [], error: null, stopping: null })
  let disposed = false
  let checking
  let stopRequest
  const selection = { current: null, remember(range) {
    if (!disposed) selection.current = range
  } }
  const pendingRequest = () => {
    const { pending } = source.getSnapshot()
    return pending?.needsInput ? null : pending
  }
  const update = patch => {
    if (disposed) return
    source.set(state => {
      const next = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
      if (state.pending && !next.pending) {
        const { commandId } = state.pending.request
        clearTimeout(expiry.get(commandId))
        expiry.delete(commandId)
        forgetInput(key, state.pending)
        next.pending = waiting.shift() ?? null
      }
      return next
    })
  }
  const dispose = ({ forget = true } = {}) => {
    disposed = true
    selection.current = null
    for (const timer of expiry.values()) clearTimeout(timer)
    expiry.clear()
    if (forget) {
      const { pending } = source.getSnapshot()
      if (pending) forgetInput(key, pending)
      for (const item of waiting) forgetInput(key, item)
    }
    waiting.length = 0
    source.set(idleMainInput.getSnapshot())
  }

  function accepted(pending, receipt) {
    if (disposed || source.getSnapshot().pending !== pending) return
    const { request } = pending
    if (typeof receipt?.messageId !== 'string' || !receipt.messageId.trim() || !statuses.has(receipt.status)
      || receipt.commandId !== undefined && receipt.commandId !== request.commandId
      || receipt.conversationId !== undefined && receipt.conversationId !== conversationId
      || receipt.instanceId !== undefined && receipt.instanceId !== instanceId) throw new Error(t('Awaiting confirmation'))
    update(state => {
      const clearDraft = pending.draft === state.draft && pending.draft?.text === request.text
      if (clearDraft) selection.current = null
      const received = { id: receipt.messageId, text: request.text ?? '', status: receipt.status, attachments: pending.attachments }
      return { pending: null, draft: clearDraft ? { text: '' } : state.draft,
        ...(state.workerProfiles === request.workerProfiles ? { workerProfiles: undefined } : {}),
        attachments: state.attachments.filter(item => !pending.attachments?.includes(item)),
        lastAccepted: { commandId: request.commandId, messageId: receipt.messageId, status: receipt.status },
        receipts: [...state.receipts.filter(item => item.id !== receipt.messageId), received],
        error: receipt.status === 'failed' ? t('Main could not finish this reply. Your message is saved.') : null,
        ...(request.target === 'local-only' && state.directoryOverride === pending.directoryOverride ? { directoryOverride: null } : {}),
        ...(state.localEnvironmentOverride === request.environmentId ? { localEnvironmentOverride: null } : {}),
        ...(state.remoteEnvironmentOverride === request.environmentId ? { remoteEnvironmentOverride: null } : {}),
        directoryError: null }
    })
    onAccepted(request.text ?? '')
  }

  async function lookup(pending) {
    const { commandId } = pending.request
    const result = await call('history', { ...address, commandId })
    if (result?.instanceId !== instanceId || result.conversationId !== conversationId || result.commandId !== commandId
      || !Object.hasOwn(result, 'receipt')) throw new Error(t('Awaiting confirmation'))
    if (disposed || source.getSnapshot().pending !== pending) return null
    if (result.receipt !== null) {
      accepted(pending, result.receipt)
    } else if (pending.needsInput) {
      return null
    } else if (pending.request.text === undefined) {
      // The Host must confirm access and the absence of a receipt before reopening the outbox.
      const restored = await recoverInput(key, pending)
      if (disposed || source.getSnapshot().pending !== pending) return null
      if (!restored) {
        update({ pending: { ...pending, needsInput: true },
          error: t('Main has no receipt and this message could not be restored. Please enter it again.') })
        return null
      }
      const draft = { text: restored.request.text }
      // Restore the submitted location even if the Host now lists a new pairing under the same ID.
      const location = restored.request.target ? pinLocation(restored.request) : null
      update(state => ({ pending: { ...restored, draft, savedAt: pending.savedAt },
        draft: state.draft === initialDraft ? draft : state.draft, attachments: [...restored.attachments, ...state.attachments],
        nextLocation: state.nextLocation ?? location,
        error: t('Main has no receipt for this message yet.') }))
    } else if (!source.getSnapshot().sending && !source.getSnapshot().error) {
      update({ error: t('Main has no receipt for this message yet.') })
    }
    return result.receipt
  }

  function check(pending) {
    if (checking?.pending !== pending) {
      checking = { pending, result: lookup(pending).finally(() => {
        if (checking?.pending === pending) checking = undefined
      }) }
    }
    return checking.result
  }

  // Only an explicit retry can write. A reconnect always reads the old identity first.
  async function reconcile(messages) {
    const { receipts, pending, sending } = source.getSnapshot()
    const seen = new Set(messages.map(message => message.id))
    const remaining = receipts.filter(item => !seen.has(item.id))
    if (remaining.length !== receipts.length) update({ receipts: remaining })
    if (!pending || sending || checking || disposed) return
    try {
      let current = pending
      do {
        await check(current)
        current = source.getSnapshot().pending
      } while (!disposed && current && current !== pending && !current.needsInput && current.request.text === undefined)
    } catch (error) { if (!disposed && !onRevoked(error)) update({ error: mainInputError(error) }) }
  }

  async function send(payload) {
    const state = source.getSnapshot()
    if (disposed || state.sending || state.uploading || state.directoryBusy) throw new Error(t('Wait for the current action before sending.'))
    if (payload && state.pending && !state.pending.needsInput) throw new Error(t('Awaiting confirmation'))
    if (!payload && !state.pending) throw new Error(t('Main is unavailable.'))
    if (!payload && state.pending.request.text === undefined) throw new Error(t('Awaiting confirmation'))
    const submission = payload && withInputAttachments(payload, state.attachments)
    update({ sending: true, error: null })
    let writing = false
    try {
      if (state.pending) {
        const found = await check(state.pending)
        if (found) return found
        if (disposed || source.getSnapshot().pending !== state.pending) throw new Error(t('Main is unavailable.'))
      }
      const pending = payload ? { request: { ...submission, commandId: state.pending?.request.commandId ?? crypto.randomUUID() },
        draft: state.draft, attachments: state.attachments, directoryOverride: state.directoryOverride,
        savedAt: state.pending?.savedAt ?? Date.now() } : state.pending
      if (payload) {
        update({ pending })
        if (!state.pending) expiry.set(pending.request.commandId, expireInput(key, pending))
        await rememberInput(key, pending)
      }
      if (disposed || source.getSnapshot().pending !== pending) throw new Error(t('Main is unavailable.'))
      writing = true
      const result = await call('send', { ...pending.request, ...address, waitFor: 'accepted' })
      accepted(pending, result)
      return result
    } catch (error) {
      if (!disposed && !onRevoked(error)) {
        update({ error: mainInputError(error), ...(writing && !uncertain(error.code) ? { pending: null } : {}) })
      }
      throw error
    } finally { update({ sending: false }) }
  }

  async function stop(messageId) {
    if (disposed || source.getSnapshot().stopping === messageId) return
    if (stopRequest?.messageId !== messageId) stopRequest = { ...address, messageId, commandId: crypto.randomUUID() }
    update({ stopping: messageId, error: null })
    try { await call('stop-main', stopRequest) }
    catch (error) {
      if (!disposed && !onRevoked(error) && source.getSnapshot().stopping === messageId) update({ error: mainInputError(error) })
    } finally {
      if (source.getSnapshot().stopping === messageId) update({ stopping: null })
    }
  }

  const attachments = createInputAttachments({ key, instanceId, call, getSnapshot: source.getSnapshot, update, onRevoked })
  return { ...source, ...attachments, key, selection, pendingRequest, update, send, reconcile, stop, dispose }
}
