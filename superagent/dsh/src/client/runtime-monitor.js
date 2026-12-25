import { productCall } from './api.js'
import { t } from './i18n.js'

const pollInterval = 10_000
export const healthMaxAge = 3 * pollInterval

export const runtimeConnectionKey = value => value?.connected
  ? JSON.stringify([value.address, value.instanceId, value.client?.id]) : 'local'

const offline = () => globalThis.window?.navigator?.onLine === false
const disconnected = state => ['offline', 'unreachable', 'bridge'].includes(state)

export function connectionFailure(error) {
  if (offline()) return 'offline'
  const message = error?.message ?? ''
  if (error?.code?.startsWith('DEVICE_')) return null
  if (message.endsWith(t('The remote Host connection is unavailable.')) || message.endsWith('Connect to a Host first.')
    || message.includes('ds-superagent:client-status') || message.includes('No handler registered for')) return 'bridge'
  if (['NETWORK', 'RUNTIME_CLOSED', 'HOST_LEASED', 'HOST_LEASE_EXPIRED', 'HOST_LEASE_LOST', 'HTTP_502', 'HTTP_503', 'HTTP_504'].includes(error?.code)
    || message.includes('Could not reach the authorized Host.') || message.endsWith('The product Host is closed.')
    || message.endsWith('The Host returned an invalid response.')) return 'unreachable'
  if (error?.code === 'HOST_TAKEOVER_PENDING') return 'catchup'
  if (['STORAGE_UNAVAILABLE', 'STORAGE_CLOSED', 'STORAGE_ERROR'].includes(error?.code)) return 'storage'
  return null
}

function address(state) {
  const conversationId = state.conversationId ?? 'main'
  const mainId = state.conversations?.find(item => item.conversationId === conversationId)?.mainId
    ?? ((state.binding?.conversationId ?? 'main') === conversationId ? state.binding?.mainId : undefined)
  return { instanceId: state.binding?.instanceId, conversationId, mainId }
}

function olderWork(item, previous) {
  if (!previous) return false
  if (previous.ticketId && item.ticketId !== previous.ticketId || (item.ticketVersion ?? 0) < (previous.ticketVersion ?? 0)
    || (item.assignmentRevision ?? 0) < (previous.assignmentRevision ?? 0)) return true
  if (previous.stop && !item.stop && !(item.resumedAt >= previous.stop.at)) return true
  if (item.stop && (item.stop.at < previous.stop?.at || previous.resumedAt > item.stop.at
    || item.stop.at === previous.stop?.at && previous.stop?.confirmed && !item.stop.confirmed)) return true
  if (!item.stop && previous.resumedAt !== undefined && !(item.resumedAt >= previous.resumedAt)) return true
  const jobs = new Map(item.ranges.map(job => [job.id, job]))
  // A stop on the original operation can precede the Ticket stop and outlive its Assignment.
  if (!item.stop && previous.ranges.some(prior => prior.decision === 'stop' && jobs.get(prior.id)?.decision !== 'stop'
    && !(item.resumedAt > (previous.resumedAt ?? 0) && item.resumedAt >= (prior.decidedAt ?? 0)))) return true
  if (previous.generation !== item.generation) {
    return !!previous.generation && !(item.assignmentRevision > previous.assignmentRevision || item.ticketVersion > previous.ticketVersion)
  }
  if (!item.stop && item.ticketVersion === previous.ticketVersion && previous.delivery?.reportId) {
    if (!item.delivery || item.delivery.sequence < previous.delivery.sequence) return true
    if (item.delivery.sequence === previous.delivery.sequence && (previous.delivery.reportId !== item.delivery.reportId
      || previous.delivery.state === 'sent' && item.delivery.state !== 'sent')) return true
  }
  return previous.ranges.some(prior => {
    const job = jobs.get(prior.id)
    const settled = ['exited', 'cancelled'].includes(prior.state)
    if (!job) return !settled && !item.stop
    return (job.revision ?? 0) < (prior.revision ?? 0) || settled && job.state !== prior.state
  })
}

function outdated(page, previous) {
  if (!previous) return false
  if ((page.epoch ?? 0) < (previous.epoch ?? 0) || BigInt(page.position) < BigInt(previous.position)
    || page.epoch === previous.epoch && page.checkedAt < previous.checkedAt) return true
  const items = new Map(page.work.map(item => [item.id, item]))
  const sameWindow = !page.cursor && !previous.cursor && page.position === previous.position
  return previous.work.some(prior => {
    const item = items.get(prior.id)
    if (item) return olderWork(item, prior)
    return sameWindow && (prior.stop || prior.delivery?.state === 'sent' || prior.ranges.some(job => job.decision === 'stop'))
  })
}

async function readPages(call, target, count, request, current) {
  const { instanceId, conversationId, mainId } = target
  const rows = new Map()
  const seen = new Set()
  let latest, cursor, loaded = 0
  do {
    const page = await call('runtime-health', { instanceId, conversationId, ...(cursor ? { after: cursor } : {}) }, request.signal)
    if (!current() || offline()) return null
    if (page?.instanceId !== instanceId || page.conversationId !== conversationId || !page.mainId
      || mainId && page.mainId !== mainId || latest && latest.mainId !== page.mainId) {
      return { invalid: true }
    }
    if (!/^\d+$/u.test(page.position) || !Number.isFinite(page.checkedAt) || !Number.isFinite(new Date(page.checkedAt).getTime())
      || !Array.isArray(page.work)
      || page.epoch !== undefined && !Number.isSafeInteger(page.epoch)
      || !Array.isArray(page.devices) || !Array.isArray(page.models) || !Array.isArray(page.channels)
      || !page.main || !page.supervision || !page.watchdog
      || page.cursor != null && (typeof page.cursor !== 'string' || !page.cursor || seen.has(page.cursor))) {
      throw new Error('Invalid health snapshot')
    }
    if (latest && (latest.epoch !== page.epoch || latest.position !== page.position || latest.checkedAt > page.checkedAt)) return { moved: true }
    latest = page
    for (const item of page.work) {
      if (!item.id || !Array.isArray(item.ranges) || item.ranges.some(job => !job?.id)) throw new Error('Invalid work snapshot')
      if (rows.has(item.id)) return { moved: true }
      rows.set(item.id, item)
    }
    cursor = page.cursor
    if (cursor) seen.add(cursor)
    loaded++
  } while (cursor && loaded < count)
  return { snapshot: { ...latest, work: [...rows.values()], cursor }, loaded }
}

// Only complete pages from the same Host lease and journal position can replace the in-memory snapshot.
export function createRuntimeMonitor({ view, epoch, active, revoke, call = productCall }) {
  let pending
  let scope
  let pages = 1
  let next = 0
  const update = fields => view.set(state => ({ ...state, runtime: { ...state.runtime, ...fields } }))
  const scopeKey = state => JSON.stringify([epoch(), runtimeConnectionKey(state.connection), state.connection?.capabilities,
    state.conversationScope, address(state)])
  const reset = () => {
    pending?.abort()
    pending = undefined
    scope = undefined
    pages = 1
    next = 0
    return { runtime: null }
  }
  function currentState() {
    const key = scopeKey(view.getSnapshot())
    if (scope !== undefined && scope !== key) {
      const cleared = reset()
      view.set(state => ({ ...state, ...cleared }))
    }
    scope = key
    return view.getSnapshot()
  }
  const lost = reason => {
    if (!reason || !active()) return
    const { runtime } = currentState()
    pending?.abort()
    pending = undefined
    if (runtime?.connection !== reason) next = 0
    if (reason === 'storage') update({ connection: 'online', issue: reason, loading: false })
    else update({ connection: reason, issue: null, loading: false })
  }
  const connected = () => {
    if (!active()) return
    if (offline()) return lost('offline')
    const { runtime } = currentState()
    if (disconnected(runtime?.connection) || runtime?.issue === 'storage') return read()
    if (runtime?.connection !== 'catchup' && runtime?.issue !== 'stale') update({ connection: 'online', lastContact: Date.now() })
  }
  const read = async (more = false) => {
    if (!active()) return
    const state = currentState()
    if (offline()) { lost('offline'); return }
    if (pending || !state.binding) return
    if (state.connection?.connected && state.connection.capabilities && !state.connection.capabilities.includes('read')) return
    const previous = state.runtime?.snapshot
    const target = address(state)
    target.mainId ??= previous?.mainId
    const request = new AbortController()
    pending = request
    const current = () => active() && pending === request && scopeKey(view.getSnapshot()) === scope
    // A desktop bridge call may outlive its signal. Release this read and fence its late reply.
    const deadline = setTimeout(() => {
      if (!current()) return
      request.abort()
      pending = undefined
      next = Date.now() + pollInterval
      update({ loading: false, issue: 'stale', connection: 'unobservable' })
    }, healthMaxAge)
    request.signal.addEventListener('abort', () => clearTimeout(deadline), { once: true })
    const catchingUp = disconnected(state.runtime?.connection) || state.runtime?.issue === 'storage'
    update({ loading: true, ...(catchingUp ? { connection: 'catchup', issue: null } : {}) })
    try {
      const load = () => readPages(call, target, pages + Number(more), request, current)
      let result = await load()
      if (result?.moved && current()) result = await load()
      if (!current()) return
      if (!result || offline()) { lost('offline'); return }
      if (result.invalid) update({ snapshot: null, issue: 'unavailable', connection: 'unobservable' })
      else if (result.moved || outdated(result.snapshot, previous)) update({ issue: 'stale', connection: 'unobservable' })
      else {
        pages = result.loaded
        update({ snapshot: result.snapshot, connection: 'online', lastContact: Date.now(), issue: null })
      }
    } catch (error) {
      if (!current() || revoke(error)) return
      const reason = connectionFailure(error)
      if (reason === 'storage') update({ connection: 'online', issue: reason })
      else if (reason) update({ connection: reason, issue: null })
      else if (['UNAVAILABLE', 'NOT_FOUND', 'HTTP_404', 'UNSUPPORTED_CAPABILITY', 'FORBIDDEN', 'PERMISSION_DENIED'].includes(error?.code)) {
        update({ snapshot: null, issue: 'unavailable', connection: 'online' })
      } else update({ issue: 'stale', connection: 'unobservable' })
    } finally {
      clearTimeout(deadline)
      if (pending === request) {
        const valid = current()
        pending = undefined
        next = Date.now() + pollInterval
        if (valid) update({ loading: false })
        else if (active()) currentState()
      }
    }
  }
  const poll = () => {
    if (!active()) return
    const { route, runtime, works } = currentState()
    if (offline()) {
      if (runtime?.connection !== 'offline') lost('offline')
      return
    }
    if (Date.now() < next || pending) return
    const tracking = runtime?.connection === 'catchup' || runtime?.snapshot || works?.some(work => work.executionLocation?.kind === 'remote')
    if (route === 'health' || tracking && runtime?.issue !== 'unavailable') void read()
  }
  return { reset, read, poll, connected, lost }
}
