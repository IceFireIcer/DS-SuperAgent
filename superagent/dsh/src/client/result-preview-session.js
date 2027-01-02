import { createSource } from './sources.js'
import { completePreview, MAX_VIEW_BYTES, previewResponse, previewSelection } from './result-preview-content.js'

const denied = ['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
  'SOURCE_SCOPE_DENIED', 'GRANT_DENIED', 'ENVIRONMENT_DENIED', 'HTTP_401', 'HTTP_403']
const unavailable = ['UNAVAILABLE', 'UNKNOWN_ENDPOINT', 'UNSUPPORTED_CAPABILITY', 'ENVIRONMENT_UNSUPPORTED', 'HTTP_404']
const offline = ['NETWORK', 'PRODUCT_UNAVAILABLE', 'HTTP_502', 'HTTP_503', 'HTTP_504']
const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

function openOriginal(url) {
  const link = document.createElement('a')
  link.rel = 'noopener noreferrer'
  link.target = '_blank'
  link.href = url
  link.click()
}

function download(name, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  try {
    const link = document.createElement('a')
    link.download = name
    link.href = url
    link.click()
  } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

async function withImage(side, call, origin, signal) {
  if (side?.kind !== 'image' || side.reason) return side
  if (side.selection.artifact.bytes > MAX_VIEW_BYTES) return { ...side, reason: 'too-large' }
  if (!imageTypes.includes(side.mediaType)) return { ...side, reason: 'damaged-preview' }
  if (!globalThis.crypto?.subtle || !URL.createObjectURL) return { ...side, reason: 'reader-unavailable' }
  const image = await completePreview(call, origin, side.selection, signal, side)
  return { ...side, image }
}

// A page, its comparison, and any handoff to a browser or download share one access lifetime.
export function previewSession(origin, selection, handlers, reading, onVersion) {
  const state = createSource({ loading: true })
  let active
  let revoked = false
  let current = reading?.preview ?? { selected: previewSelection(selection), offsets: [0], compareOffsets: [0] }

  function cancel() {
    active?.abort()
    active = undefined
  }

  function fail(error) {
    const code = error?.code
    if (denied.includes(code)) {
      revoked = true
      state.set({ error: 'Access to this result was revoked.', revoked })
      handlers.current.onRevoked?.(error)
    } else if (offline.includes(code)) state.set({ error: 'Reconnect to reload this result.' })
    else if (unavailable.includes(code)) state.set({ error: 'This Host cannot preview the selected result.' })
    else if (code === 'DAMAGED_PREVIEW') state.set({ error: 'File verification failed. The preview was cleared.' })
    else if (code === 'PREVIEW_TOO_LARGE') state.set({ error: 'The original exceeds the 8 MiB viewer limit.' })
    else if (code === 'SOURCE_REMOVED') state.set({ error: 'This source is no longer available in the report.' })
    else state.set({ error: 'This result version is unavailable. Refresh the work details.' })
  }

  async function load(next = current) {
    if (revoked) return
    cancel()
    current = next
    if (reading) reading.preview = current
    const { selected, comparison, offsets, compareOffsets } = current
    const offset = offsets.at(-1), compareOffset = compareOffsets.at(-1)
    const controller = new AbortController()
    const { signal } = controller
    const { call } = handlers.current
    active = controller
    state.set({ loading: true })
    try {
      const request = { ...origin, ...selected, ...(selected.artifact && { offset }), ...(comparison && { compare: comparison, compareOffset }) }
      const response = await call('result-preview', request, signal)
      signal.throwIfAborted()
      const data = previewResponse(response, selected, comparison, offset, compareOffset, origin)
      const main = await withImage(data.selected, call, origin, signal)
      const other = await withImage(data.comparison, call, origin, signal)
      signal.throwIfAborted()
      state.set({ data: { ...data, selected: main, comparison: other }, offsets, compareOffsets })
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally {
      if (active === controller) active = undefined
    }
  }

  function select(value, compare) {
    if (!compare && onVersion) return onVersion({ ...value, criterionId: origin.criterionId })
    const selected = compare ? current.selected : previewSelection(value)
    const comparison = compare && value ? previewSelection(value) : undefined
    return load({ selected, comparison, offsets: [0], compareOffsets: [0] })
  }

  function turn(compare, forward) {
    const page = state.getSnapshot().data?.[compare ? 'comparison' : 'selected']?.page
    const key = compare ? 'compareOffsets' : 'offsets'
    const stack = current[key]
    if (!page || (forward ? !page.hasMore : stack.length < 2)) return
    return load({ ...current, [key]: forward ? [...stack, page.nextOffset] : stack.slice(0, -1) })
  }

  async function open(side, url) {
    const snapshot = state.getSnapshot()
    if (active || revoked || !side || ![snapshot.data?.selected, snapshot.data?.comparison].includes(side)) return
    const controller = new AbortController()
    const { signal } = controller
    active = controller
    state.set({ ...snapshot, busy: true })
    try {
      const { call, openBrowser = openOriginal, saveFile = download } = handlers.current
      if (url !== undefined) {
        const version = previewSelection(side.selection)
        delete version.artifact
        const response = await call('result-preview', { ...origin, ...version }, signal)
        signal.throwIfAborted()
        const checked = previewResponse(response, version, undefined, 0, 0, origin).selected
        if (checked.reason || !side.sources.includes(url) || !checked.sources.includes(url)) {
          throw Object.assign(new Error(), { code: 'SOURCE_REMOVED' })
        }
        await openBrowser(url)
      } else {
        const file = await completePreview(call, origin, side.selection, signal)
        signal.throwIfAborted()
        const name = side.selection.artifact.path.replaceAll(String.fromCharCode(92), '/').split('/').at(-1)
        await saveFile(name, file.bytes, file.mediaType || 'application/octet-stream')
      }
      if (!signal.aborted) state.set(snapshot)
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally {
      if (active === controller) active = undefined
    }
  }

  function mount() {
    function refresh() {
      if (revoked) return
      if (!document.hidden) void load()
      else { cancel(); state.set({ loading: true }) }
    }
    function disconnect() {
      cancel()
      if (!revoked) fail({ code: 'NETWORK' })
    }
    refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('offline', disconnect)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancel()
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', disconnect)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }

  return { state, mount, load, select, turn, open }
}
