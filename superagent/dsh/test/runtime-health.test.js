import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createSource } from '../src/client/sources.js'
import { healthIndicator, RuntimeHealth } from '../src/client/runtime-health.js'
import { connectionFailure, createRuntimeMonitor } from '../src/client/runtime-monitor.js'

const binding = { instanceId: 'personal', mainId: 'main-review', conversationId: 'review' }
const connection = { connected: true, address: 'host', instanceId: 'personal', client: { id: 'reader' } }
const range = { id: 'original', state: 'running', attached: true, revision: 3, attempts: 1, verifiedAt: 20 }
const work = { id: 'build', title: 'Verify build', ticketId: 'ticket', generation: 'g2', assignmentRevision: 2,
  ticketVersion: 3, status: 'running', environmentKind: 'remote', environmentId: 'lab', ranges: [range] }

function page(overrides = {}) {
  return { ...binding, checkedAt: 100, hostAt: 90, epoch: 1, position: '9007199254740993', storage: 'sqlite',
    main: { state: 'ready', confirmedAt: 80 }, work: [work], devices: [{ id: 'lab', label: 'Lab', state: 'online', confirmedAt: 90 }],
    models: ['main', 'router', 'worker'].map(role => ({ role, state: 'configured', confirmedAt: 88 })),
    channels: [{ kind: 'github', state: 'polling', confirmedAt: 70 }, { kind: 'im', state: 'unconfigured' }],
    supervision: { state: 'completed', confirmedAt: 80 }, watchdog: { state: 'healthy', confirmedAt: 85 }, ...overrides }
}

function monitorFixture() {
  const view = createSource({ connection, binding, conversationId: 'review', conversationScope: 'reader', route: 'work',
    selectedWork: 'build', works: [{ executionLocation: { kind: 'remote' } }], runtime: null })
  const calls = [], revoked = []
  let epoch = 1
  const monitor = createRuntimeMonitor({ view, epoch: () => epoch, active: () => true,
    revoke(error) {
      if (error.code !== 'CLIENT_REVOKED') return false
      revoked.push(error)
      switchScope({ binding: null })
      return true
    },
    call(endpoint, payload, signal) {
      const request = Promise.withResolvers()
      calls.push({ ...request, endpoint, payload, signal })
      return request.promise
    } })
  function switchScope(fields) {
    epoch++
    view.set(state => ({ ...state, ...monitor.reset(), ...fields }))
  }
  const apply = async snapshot => {
    const reading = monitor.read()
    calls.at(-1).resolve(snapshot)
    await reading
  }
  return { monitor, view, calls, revoked, switchScope, apply, runtime: () => view.getSnapshot().runtime }
}

function render(runtime, props = {}) {
  const html = renderToStaticMarkup(h(RuntimeHealth, { runtime, instanceId: 'personal', monitor: {}, ...props }))
  const document = JSDOM.fragment(html)
  const row = id => document.querySelector(`[data-health-id="${id}"]`)
  const status = id => row(id).dataset.healthState
  const titles = id => Array.from(row(id).querySelectorAll('.bt-health-work button > span:first-child'), element => element.textContent)
  return { document, row, status, titles }
}

test('offline retains the selected work and snapshot, aborts late reads and catches up once before going online', async () => {
  const { monitor, view, calls, apply, runtime } = monitorFixture()
  await apply(page())
  const first = runtime().snapshot
  const stale = monitor.read()
  monitor.lost('offline')
  assert.equal(calls[1].signal.aborted, true)
  assert.equal(runtime().snapshot, first)
  assert.equal(runtime().loading, false)
  const offline = render(runtime())
  assert.equal(offline.status('client'), 'offline')
  assert.deepEqual(offline.titles('client'), ['Verify build'])
  assert.match(offline.document.textContent, /Offline snapshot from/u)
  for (const id of ['host', 'storage', 'worker', 'device:lab', 'model:main', 'channel:github', 'delivery', 'watchdog', 'supervision']) {
    assert.equal(offline.status(id), 'unobservable', id)
  }
  const recovering = monitor.connected()
  monitor.connected()
  monitor.poll()
  assert.equal(calls.length, 3)
  assert.equal(runtime().connection, 'catchup')
  assert.match(render(runtime()).document.textContent, /Catching up on original jobs and receipts/u)
  calls[2].resolve(page({ work: [{ ...work, ranges: [{ ...range, state: 'exited', attached: false, revision: 4 }] }] }))
  await recovering
  calls[1].resolve(page({ checkedAt: 500 }))
  await stale
  assert.equal(runtime().connection, 'online')
  assert.match(render(runtime()).row('device:lab').textContent, /Result received/u)
  assert.equal(view.getSnapshot().route, 'work')
  assert.equal(view.getSnapshot().selectedWork, 'build')
  assert.ok(calls.every(call => call.endpoint === 'runtime-health'))
  assert.deepEqual(calls[0].payload, { instanceId: 'personal', conversationId: 'review' })
})

test('a late read or denial after switching client, instance or Main cannot overwrite the new scope', async () => {
  const { monitor, view, calls, switchScope, revoked, apply, runtime } = monitorFixture()
  const old = monitor.read()
  switchScope({ binding: { ...binding, instanceId: 'second' } })
  assert.equal(runtime(), null)
  const second = monitor.read()
  switchScope({ binding })
  await apply(page())
  calls[0].reject(Object.assign(new Error('expired'), { code: 'CLIENT_REVOKED' }))
  calls[1].resolve(page({ instanceId: 'second', checkedAt: 600 }))
  await Promise.all([old, second])
  assert.equal(revoked.length, 0)
  assert.equal(runtime().snapshot.instanceId, 'personal')
  view.set(state => ({ ...state, connection: { ...connection, client: { id: 'another' } } }))
  const next = monitor.read()
  assert.equal(runtime().snapshot, undefined)
  calls.at(-1).resolve(page({ mainId: 'wrong' }))
  await next
  assert.equal(runtime().snapshot, null)
  await apply(page())
  const denial = monitor.read()
  calls.at(-1).reject(Object.assign(new Error('revoked'), { code: 'CLIENT_REVOKED' }))
  await denial
  assert.equal(revoked.length, 1)
  assert.equal(runtime(), null)
})

test('paged reads restart on journal drift and retain the previous complete snapshot if a later page fails', async () => {
  const { monitor, calls, apply, runtime } = monitorFixture()
  const next = () => new Promise(resolve => setImmediate(resolve))
  await apply(page({ cursor: 'next' }))
  const loading = monitor.read(true)
  calls[1].resolve(page({ cursor: 'next' }))
  await next()
  assert.equal(calls[2].payload.after, 'next')
  const position = '9007199254740994'
  calls[2].resolve(page({ position, work: [{ ...work, id: 'discarded' }] }))
  await next()
  assert.equal(calls[3].payload.after, undefined)
  calls[3].resolve(page({ position, cursor: 'new', work: [] }))
  await next()
  calls[4].resolve(page({ position, work: [work, { ...work, id: 'retained' }] }))
  await loading
  const complete = runtime().snapshot
  assert.deepEqual(complete.work.map(item => item.id), ['build', 'retained'])
  const failed = monitor.read()
  calls[5].resolve(page({ position, cursor: 'next', work: [] }))
  await next()
  calls[6].reject(Object.assign(new Error('Host offline'), { code: 'NETWORK' }))
  await failed
  assert.equal(runtime().snapshot, complete)
  assert.equal(runtime().connection, 'unreachable')
  assert.equal(render(runtime()).status('client'), 'online')
  assert.equal(render(runtime()).status('host'), 'unreachable')
})

test('late receipts, missing ranges and old generations cannot undo a human stop or a confirmed delivery', async () => {
  const { monitor, apply, runtime } = monitorFixture()
  const stop = { at: 25, pending: true, state: 'stopped', confirmed: false }
  const stopped = { ...work, stop, ranges: [{ ...range, decision: 'stop', decidedAt: 24, state: 'unknown' }] }
  await apply(page({ work: [stopped] }))
  const first = runtime().snapshot
  assert.match(render(runtime()).row('device:lab').textContent, /Stop requested · waiting for device/u)
  for (const stale of [work, { ...work, ranges: [] }, { ...stopped, generation: 'g1', assignmentRevision: 1 },
    { ...stopped, stop: undefined, resumedAt: 20 }, { ...stopped, ranges: [{ ...range, revision: 1 }] }]) {
    await apply(page({ checkedAt: 104, work: [stale] }))
    assert.equal(runtime().snapshot, first)
    assert.equal(runtime().issue, 'stale')
  }
  monitor.connected()
  assert.equal(runtime().connection, 'unobservable')
  const exited = { ...range, state: 'exited', revision: 4, attached: false }
  const confirmed = { ...stopped, stop: { ...stop, at: 35, pending: false, confirmed: true }, ranges: [{ ...exited, decision: 'stop' }] }
  await apply(page({ work: [confirmed] }))
  assert.match(render(runtime()).row('device:lab').textContent, /Stopped/u)
  assert.doesNotMatch(render(runtime()).row('device:lab').textContent, /Result received/u)
  const resumed = { ...work, ranges: [exited], resumedAt: 40, status: 'success', delivery: { reportId: 'result', sequence: 3, state: 'sent' } }
  await apply(page({ work: [resumed] }))
  const latest = runtime().snapshot
  assert.equal(latest.work[0].resumedAt, 40)
  for (const change of [{ position: '9007199254740992' }, { epoch: 0 }, { work: [{ ...resumed, ranges: [range] }] },
    { work: [] }, { work: [{ ...resumed, delivery: undefined }] }, { work: [{ ...resumed, delivery: { ...resumed.delivery, state: 'pending' } }] }]) {
    await apply(page(change))
    assert.equal(runtime().snapshot, latest)
  }
})

test('an operation stop survives an incomplete snapshot and an assignment change until a later resume', async () => {
  const { apply, runtime } = monitorFixture()
  const stopped = { ...work, ranges: [{ ...range, decision: 'stop', decidedAt: 30 }] }
  const successor = { ...work, generation: 'g3', assignmentRevision: 3, ranges: [] }
  await apply(page({ work: [stopped] }))
  const first = runtime().snapshot
  await apply(page({ work: [] }))
  assert.equal(runtime().snapshot, first)
  await apply(page({ work: [successor] }))
  assert.equal(runtime().snapshot, first)
  await apply(page({ work: [{ ...successor, resumedAt: 31 }] }))
  assert.equal(runtime().snapshot.work[0].generation, 'g3')
})

test('only affected work raises a device alert, while model, delivery, channel and inspection show their own scopes', () => {
  const devices = [{ id: 'lab', state: 'offline', label: 'Lab', confirmedAt: 70 }]
  const local = { ...work, id: 'local', title: 'Local checks', environmentKind: 'local', ranges: [] }
  const changed = { ...work, id: 'replaced', title: 'Old pairing', deviceChanged: true }
  const finished = { ...work, id: 'finished', title: 'Finished', status: 'success', ranges: [{ ...range, state: 'exited' }] }
  const awaitingRouter = { ...work, id: 'accepted', status: 'accepted', generation: undefined, ranges: [] }
  const unrelated = [local, changed, finished, awaitingRouter]
  const runtime = { connection: 'online', snapshot: page({ devices, work: unrelated }) }
  assert.equal(healthIndicator(runtime), null)
  const item = { ...work, channel: 'github', inspection: { finding: 'loop', at: 80 }, delivery: { state: 'unknown', sequence: 4 },
    ranges: [{ ...range, state: 'unknown', attached: false }] }
  runtime.snapshot.work = [item, ...unrelated]
  assert.equal(healthIndicator(runtime), 'Device offline')
  const { row, status, titles, document } = render(runtime, { desktop: true, connection: { connected: false } })
  assert.equal(status('host'), 'online')
  assert.equal(status('storage'), 'ready')
  assert.equal(status('device:lab'), 'offline')
  assert.equal(status('channel:im'), 'unconfigured')
  assert.equal(status('delivery'), 'unknown')
  assert.deepEqual(titles('device'), ['Old pairing'])
  for (const id of ['device:lab', 'channel:github', 'delivery', 'supervision']) assert.deepEqual(titles(id), ['Verify build'])
  assert.match(row('supervision').textContent, /Repeated attempts/u)
  assert.match(row('device:lab').textContent, /Check the original job.*Job ID original.*Attempts 1/u)
  assert.match(document.textContent, /Quitting the app stops it/u)
  const web = render(runtime).document.textContent
  assert.match(web, /An independent Host can continue/u)
  assert.doesNotMatch(web, /Quitting the app/u)
  runtime.snapshot.devices[0].state = 'online'
  runtime.snapshot.models[2].state = 'unavailable'
  runtime.snapshot.work = [item, { ...local, status: 'waiting' }]
  assert.equal(healthIndicator(runtime), 'Worker model · Unavailable')
  assert.deepEqual(render(runtime).titles('model:worker'), ['Verify build'])
  runtime.snapshot.models[0].state = 'unavailable'
  assert.equal(healthIndicator(runtime, { state: 'degraded' }), 'Main model · Unavailable')
  assert.equal(render(runtime, { instanceId: 'another' }).row('device:lab'), null)
})

test('bridge, Host, takeover, storage and device errors have separate effects on the monitor', async () => {
  assert.equal(connectionFailure({ message: 'No handler registered for ds-superagent:client-status' }), 'bridge')
  assert.equal(connectionFailure({ code: 'NETWORK' }), 'unreachable')
  assert.equal(connectionFailure({ code: 'HOST_TAKEOVER_PENDING' }), 'catchup')
  assert.equal(connectionFailure({ code: 'DEVICE_UNAVAILABLE' }), null)
  assert.equal(connectionFailure({ code: 'MODEL_UNAVAILABLE' }), null)
  const { monitor, calls, apply, runtime } = monitorFixture()
  await apply(page())
  const saved = runtime().snapshot
  const reading = monitor.read()
  calls.at(-1).reject(Object.assign(new Error('storage'), { code: 'STORAGE_UNAVAILABLE' }))
  await reading
  assert.equal(runtime().snapshot, saved)
  assert.equal(render(runtime()).status('storage'), 'unavailable')
  assert.equal(healthIndicator(runtime()), 'Persistence · Unavailable')
  const retry = monitor.connected()
  calls.at(-1).reject(Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_CAPABILITY' }))
  await retry
  assert.equal(runtime().snapshot, null)
  assert.match(render(runtime()).document.textContent, /This Host does not provide runtime health/u)
})
