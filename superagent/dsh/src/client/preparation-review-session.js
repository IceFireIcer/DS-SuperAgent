import { createSource } from './sources.js'

const denied = ['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
  'SOURCE_NOT_CURRENT', 'SOURCE_SCOPE_DENIED', 'NOT_FOUND', 'HTTP_401', 'HTTP_403']
const unsupported = ['UNKNOWN_ENDPOINT', 'UNSUPPORTED_CAPABILITY', 'UNAVAILABLE', 'HTTP_404']
const uncertain = ['NETWORK', 'COMMIT_UNKNOWN', 'CLIENT_JOURNAL_UNAVAILABLE', 'PRODUCT_UNAVAILABLE',
  'HTTP_502', 'HTTP_503', 'HTTP_504']
const changed = 'This preparation changed. Review its current state.'
const unavailable = 'Preparation details are unavailable.'
const oldHost = 'This Host does not provide preparation review.'

export function reviewSession({ instanceId, runId, canStop, remote, readOnly, navigation = {} }, handlers) {
  const state = createSource({ busy: true })
  let active
  let pending = navigation.pending
  let previousRevision
  let deniedAccess = false
  let pages = navigation.pages ?? 1

  async function request(endpoint, args, signal) {
    const result = await handlers.current.call(endpoint, { instanceId, ...args }, signal)
    signal.throwIfAborted()
    if (!result || result.instanceId !== instanceId || runId && (result.runId !== runId || !result.revision)) {
      throw Object.assign(new Error(unavailable), { code: 'INSTANCE_NOT_AUTHORIZED' })
    }
    if (!runId && (!Array.isArray(result.items) || result.items.length > 50)) throw new Error(unavailable)
    return result
  }

  async function history(signal, previous) {
    const rows = new Map(previous?.items.map(item => [item.runId, item]))
    let cursor = previous?.cursor
    const count = previous ? 1 : pages
    for (let i = 0; i < count; i++) {
      const page = await request('preparation-review-list', cursor ? { after: cursor } : {}, signal)
      for (const item of page.items) rows.set(item.runId, item)
      cursor = page.cursor
      if (!cursor) break
    }
    if (previous) pages++
    navigation.pages = pages
    return { items: [...rows.values()].sort((a, b) => b.createdAt - a.createdAt), cursor }
  }

  function fail(error) {
    if (denied.includes(error?.code)) {
      deniedAccess = true
      pending = undefined
      delete navigation.pending
      state.set({ busy: false, denied: true, error: unavailable })
      handlers.current.onRevoked?.(error)
      return
    }
    state.set({ busy: false, error: unsupported.includes(error?.code) ? oldHost
      : pending ? 'Reconnect to check whether your decision was recorded.'
        : uncertain.includes(error?.code) ? 'Reconnect to refresh preparation details.' : unavailable })
  }

  async function load({ more = false, action, file, offset = 0 } = {}) {
    if (active || deniedAccess || action && !['continue', 'stop'].includes(action)) return
    const previous = state.getSnapshot()
    const { data } = previous
    if (more && !data?.cursor) return
    if (action) {
      if (!runId || readOnly || !data || pending && pending.action !== action) return
      const replay = pending && data.canRetryDecision && data.receipt?.commandId === pending.commandId
      if (action === 'continue' ? remote || !data.canContinue : !canStop || !data.canStop && !replay) return
      pending ??= { commandId: crypto.randomUUID(), expectedRevision: data.revision, runId, action }
      navigation.pending = pending
    }
    if (file && (remote || !data?.canPreview || !data.files?.includes(file) || pending)) return
    const controller = new AbortController()
    const { signal } = controller
    active = controller
    state.set({ data, busy: true, retry: pending?.action, loadingFile: file?.fileId,
      preview: !action && !file ? previous.preview : undefined })
    try {
      if (!runId) {
        const list = await history(signal, more ? data : undefined)
        if (!signal.aborted) state.set({ busy: false, data: list })
        return
      }
      let error
      if (file) {
        try {
          const preview = await request('preparation-review-preview', {
            runId, expectedRevision: data.revision, fileId: file.fileId, offset,
          }, signal)
          if (preview.revision === data.revision && preview.fileId === file.fileId && preview.offset === offset
            && preview.nextOffset === Math.min(offset + 8192, file.bytes) && preview.hasMore === (preview.nextOffset < file.bytes)
            && typeof preview.text === 'string') {
            state.set({ data, busy: false, preview })
            return
          }
          error = changed
        } catch (fault) {
          if (signal.aborted || denied.includes(fault?.code)) throw fault
          error = fault?.code === 'WORK_VERSION_CHANGED' ? changed : 'File verification failed. Refresh before trying again.'
        }
      }
      if (action) {
        try {
          await handlers.current.call('preparation-review-command', { instanceId, ...pending }, signal)
        } catch (fault) {
          if (signal.aborted || denied.includes(fault?.code)) throw fault
          if (fault?.code && !uncertain.includes(fault.code)) {
            pending = undefined
            delete navigation.pending
            error = unsupported.includes(fault.code) ? oldHost : fault.code === 'WORK_VERSION_CHANGED' ? changed
              : 'The decision was rejected. Check the current rule and files.'
          }
        }
      }
      signal.throwIfAborted()
      const current = await request('preparation-review', { runId, ...(pending && { pendingCommandId: pending.commandId }) }, signal)
      const updated = previousRevision && previousRevision !== current.revision
      const recorded = pending && current.receipt?.commandId === pending.commandId && current.receipt.action === pending.action
      const confirmed = recorded && current.receipt.complete !== false
      if (pending && (confirmed || !recorded && pending.expectedRevision !== current.revision)) pending = undefined
      navigation.pending = pending
      if (updated && !confirmed) error ??= changed
      previousRevision = current.revision
      const preview = state.getSnapshot().preview
      state.set({ data: current, busy: false, error, retry: pending?.action,
        preview: current.canPreview && preview?.revision === current.revision ? preview : undefined })
      if (updated || confirmed) handlers.current.onChanged?.({ runId, state: current.state })
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally {
      if (active === controller) active = undefined
    }
  }

  function cancel() {
    active?.abort()
    active = undefined
  }

  function mount() {
    const refresh = () => {
      if (deniedAccess) return
      cancel()
      state.set({ busy: true })
      if (!document.hidden) void load()
    }
    const offline = () => {
      cancel()
      if (!deniedAccess) fail({ code: 'NETWORK' })
    }
    refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('offline', offline)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = window.setInterval(() => {
      if (!document.hidden && (pending || state.getSnapshot().data)) void load()
    }, 15_000)
    return () => {
      cancel()
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', offline)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
      window.clearInterval(timer)
    }
  }
  return { state, load, mount, closePreview: () => {
    if (state.getSnapshot().loadingFile) cancel()
    state.set(current => ({ ...current, busy: !!active, preview: undefined, loadingFile: undefined }))
  } }
}
