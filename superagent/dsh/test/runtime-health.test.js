import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h, useSyncExternalStore } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createSource } from '../src/client/sources.js'
import { mountProduct } from './helpers/mount-product.js'
import { healthIndicator, RuntimeHealth } from '../src/client/runtime-health.js'
import { connectionFailure, createRuntimeMonitor, healthMaxAge } from '../src/client/runtime-monitor.js'

const checkedAt = Date.now()
const binding = { instanceId: 'personal', mainId: 'main-review', conversationId: 'review' }
const connection = { connected: true, address: 'host', instanceId: 'personal', client: { id: 'reader' } }
const range = { id: 'original', state: 'running', attached: true, revision: 3, attempts: 1, verifiedAt: 20 }
const work = { id: 'build', title: 'Verify build', ticketId: 'ticket', generation: 'g2', assignmentRevision: 2,
  ticketVersion: 3, status: 'running', environmentKind: 'remote', environmentId: 'lab', ranges: [range] }

function page(overrides = {}) {
  return { ...binding, checkedAt, hostAt: 90, epoch: 1, position: '9007199254740993', storage: 'sqlite',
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
  const card = id => document.querySelector('[data-health-card="' + id + '"]')
  const toggle = id => card(id).querySelector('[data-health-toggle]')
  return { document, row, status, titles, card, toggle }
}

test('the five cards count the highest impact per card and show its source, time and scope', () => {
  const snapshot = page({ work: [
    { ...work, status: 'waiting', ranges: [], delivery: { state: 'unknown' } },
    { ...work, id: 'late', status: 'blocked', delivery: { state: 'pending' } },
    { ...work, id: 'lost', delivery: { state: 'dropped' }, inspection: { finding: 'loop', at: 71000 } },
  ], channels: [{ kind: 'github', state: 'failed', confirmedAt: 12000 }],
  devices: [{ id: 'spare', label: 'Spare', state: 'online', confirmedAt: 4000 },
    { id: 'lab', label: 'Lab', state: 'offline', confirmedAt: 65000 }] })
  const original = structuredClone(snapshot)
  const { document, toggle, status } = render({ connection: 'online', snapshot })
  assert.deepEqual(Array.from(document.querySelectorAll('[data-health-card]'), node => node.dataset.healthCard),
    ['connection', 'roles', 'devices', 'delivery', 'supervision'])
  const summary = document.querySelector('[data-health-overall]')
  assert.equal(summary.dataset.healthOverall, 'failed')
  assert.deepEqual(Object.fromEntries(Array.from(summary.querySelectorAll('[data-health-count]'),
    node => [node.dataset.healthCount, Number(node.querySelector('b').textContent)])),
  { healthy: 1, warning: 1, failed: 2, waiting: 1, unknown: 0, unconfigured: 0 })
  assert.match(summary.textContent, /Host personal · Main review.*All work in this conversation · 3.*Last checked/u)
  assert.match(toggle('roles').textContent, /Worker.*Waiting for a person.*Configured.*Live model reachability unknown/u)
  assert.match(toggle('devices').textContent, /Lab.*Offline.*Waiting for a device.*Spare.*Paired device probe/u)
  const date = new Date(65000).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'medium' })
  assert.ok(toggle('devices').textContent.includes('Last confirmed ' + date))
  assert.match(toggle('delivery').textContent, /Delivery failed.*Delivery outcome unknown.*Waiting for delivery.*GitHub.*Failed/u)
  assert.equal(status('delivery'), 'dropped')
  assert.match(toggle('supervision').textContent, /Repeated attempts/u)
  assert.deepEqual(snapshot, original)
})

test('missing, incomplete and old observations cannot establish live health', () => {
  const online = overrides => render({ connection: 'online', snapshot: page(overrides) })
  const initial = render(null)
  assert.equal(initial.document.querySelectorAll('[data-health-card]').length, 5)
  const empty = online({ devices: [], work: [] })
  assert.equal(empty.card('devices').dataset.healthLevel, 'unconfigured')
  assert.equal(empty.card('roles').dataset.healthLevel, 'unknown')
  assert.equal(empty.status('model:main'), 'configured')
  assert.match(empty.toggle('roles').textContent, /Live model reachability unknown/u)
  const partial = online({ cursor: 'next' })
  assert.match(partial.document.querySelector('[role=status]').textContent, /Partial coverage · Work items loaded 1/u)
  const offline = render({ connection: 'offline', snapshot: page({ cursor: 'next', checkedAt: checkedAt - healthMaxAge }) })
  assert.match(offline.document.querySelector('[role=status]').textContent, /Offline snapshot from.*Out of date/u)
  assert.match(offline.toggle('devices').textContent, /Last known · Unknown.*Partial coverage/u)
  assert.match(offline.toggle('roles').textContent, /Last known · Unknown/u)
  for (const id of ['roles', 'devices', 'delivery', 'supervision']) {
    assert.equal(partial.card(id).dataset.healthLevel, 'unknown')
    assert.match(partial.toggle(id).textContent, /Partial coverage/u)
  }
  const expired = online({ checkedAt: checkedAt - healthMaxAge })
  assert.match(expired.document.querySelector('[role=status]').textContent, /Out of date/u)
  assert.equal(expired.status('device:lab'), 'unobservable')
  assert.match(expired.toggle('devices').textContent, /Last known.*Online/u)
  assert.equal(expired.document.querySelector('[data-health-level=healthy]'), null)
})

test('a late bridge response cannot replace a fresh snapshot after a timeout and retry', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: checkedAt })
  const { monitor, calls, apply, runtime } = monitorFixture()
  await apply(page())
  const stalled = monitor.read()
  context.mock.timers.tick(healthMaxAge)
  assert.equal(calls[1].signal.aborted, true)
  assert.equal(runtime().loading, false)
  assert.equal(runtime().issue, 'stale')
  assert.equal(runtime().snapshot.checkedAt, checkedAt)
  await apply(page({ checkedAt: Date.now() }))
  calls[1].resolve(page({ checkedAt: Date.now() + 1, devices: [] }))
  await stalled
  assert.equal(runtime().snapshot.devices[0].id, 'lab')
  assert.equal(runtime().issue, null)
})

test('the mounted page opens the original work, refreshes manually and polls without losing the open card', async context => {
  const dom = new JSDOM('<main></main>')
  const { document } = dom.window
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    dom.window.close()
    Object.assign(globalThis, previous)
  })
  context.mock.timers.enable({ apis: ['Date'], now: checkedAt })
  const { monitor, view, calls } = monitorFixture()
  view.set(state => ({ ...state, route: 'health' }))
  const opened = []
  function Page() {
    const { runtime } = useSyncExternalStore(view.subscribe, view.getSnapshot)
    return h(RuntimeHealth, { runtime, monitor, instanceId: binding.instanceId, openWork: id => opened.push(id) })
  }
  await act(async () => root.render(h(Page)))
  await act(async () => calls[0].resolve(page()))
  const toggle = document.querySelector('[data-health-toggle=devices]')
  const details = document.getElementById(toggle.getAttribute('aria-controls'))
  assert.equal(details.hidden, true)
  await act(async () => toggle.click())
  assert.equal(details.hidden, false)
  details.querySelector('.bt-health-work button').click()
  assert.deepEqual(opened, ['build'])
  const refresh = document.querySelector('.bt-health-header button')
  await act(async () => refresh.click())
  assert.equal(refresh.disabled, true)
  await act(async () => calls[1].resolve(page({ devices: [] })))
  assert.equal(refresh.disabled, false)
  assert.doesNotMatch(toggle.textContent, /Lab/u)
  context.mock.timers.tick(10000)
  await act(async () => monitor.poll())
  await act(async () => calls[2].resolve(page({ checkedAt: Date.now() })))
  assert.match(toggle.textContent, /Lab.*Online/u)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.ok(calls.every(call => call.endpoint === 'runtime-health'))
})

async function healthWorkbench(context, { connection, responses } = {}) {
  const target = { instanceId: 'fixture', conversationId: 'main', mainId: 'main' }
  const question = { ...work, id: 'ask', title: 'Choose the target', ranges: [], ticketId: 'ask-ticket', status: 'waiting' }
  const delivery = { ...work, id: 'receipt', title: 'Publish results', ticketId: 'receipt-ticket', status: 'success',
    channel: 'github', ranges: [], delivery: { state: 'unknown', sequence: 2 } }
  const snapshot = page({ ...target, checkedAt: Date.now(), work: [work, question, delivery],
    models: page().models.map(model => model.role === 'worker' ? { ...model, state: 'unavailable' } : model),
    devices: [{ id: 'lab', label: 'Lab', state: 'offline', confirmedAt: 70 }],
    channels: [{ kind: 'github', state: 'failed', confirmedAt: 60 }] })
  const board = snapshot.work.map(item => ({ ...target, id: item.id, goal: item.title, ticketId: item.ticketId,
    workBriefId: 'brief-' + item.id, directionVersion: item.ticketVersion, status: item.status, createdAt: 1,
    question: item === question ? { workItemId: item.id, ticketId: item.ticketId, ticketVersion: 3,
      permissions: { canAnswer: true }, assignment: { generation: 'g2' },
      attention: { id: 'choice', version: 1, question: item.title, status: 'waiting', read: false } } : undefined }))
  const app = await mountProduct(context, { connection, responses: {
    'runtime-health': () => snapshot,
    'work-board': ({ focusItem }) => ({ items: board.filter(row => !focusItem || row.id === focusItem), total: 40, start: 25 }),
    'work-detail': payload => ({ ...payload, goal: 'Detail ' + payload.workItemId, intake: 'accepted', directionVersion: 3 }),
    'work-control-read': payload => ({ ...payload, permissions: { reconcile: true }, revision: 'current', inFlight: [] }),
    'delivery-review': payload => ({ ...payload, revision: 'current', directionVersion: 3, conditions: [],
      items: [{ state: 'unknown', purpose: 'result', createdAt: 50, inspectable: true, attemptKey: 'attempt',
        platform: 'github', sequence: 2, attempts: 1, threadId: 'build' }] }),
    ...responses,
  } })
  const { click, document, findButton } = app
  const openHealth = async () => {
    await click(document.querySelector('.bt-pages [aria-haspopup=menu]'))
    await click(findButton('Runtime health'))
  }
  await openHealth()
  const toggle = name => document.querySelector('[data-health-toggle="' + name + '"]')
  const row = name => document.querySelector('[data-health-id="' + name + '"]')
  const link = (name, id) => row(name).querySelector('[data-health-work="' + id + '"]')
  return { ...app, openHealth, row, toggle, link, health: snapshot, board }
}

function assertReadsOnly(requests) {
  const writes = requests.filter(({ endpoint }) => /^(work-answer|work-question-read|work-control-command|delivery-review-check|reconcile-delivery|work-stop|work-retry|work-resume|settings-save)/u.test(endpoint))
  assert.deepEqual(writes, [])
}

test('health drilldown targets the original job, waiting question and delivery, and restores the card and scroll', async context => {
  const { click, document, findButton, toggle, link, row, requests, health } = await healthWorkbench(context)
  const before = structuredClone(health)
  const back = () => click(findButton('Back to runtime health'))
  await click(toggle('devices'))
  await click(toggle('roles'))
  assert.match(row('device:lab').textContent, /Paired device probe.*Last confirmed.*Reconnect the device.*Verify build.*Work controls/u)
  assert.equal(link('device:lab', 'ask'), null)
  assert.equal(link('model:worker', 'ask'), null)
  assert.ok(link('model:worker', 'build'))
  document.querySelector('.bt-runtime-health').scrollTop = 310
  await click(link('device:lab', 'build'))
  assert.ok(requests.some(call => call.endpoint === 'work-board' && call.payload.focusItem === 'build'))
  assert.equal(document.querySelector('[data-work-control]')?.dataset.workControl, 'build')
  assert.ok(findButton('Check original jobs'))
  await back()
  assert.equal(document.activeElement, link('device:lab', 'build'))
  assert.equal(document.querySelector('.bt-runtime-health').scrollTop, 310)
  assert.equal(toggle('roles').getAttribute('aria-expanded'), 'true')
  await click(link('worker', 'ask'))
  assert.equal(document.activeElement.closest('[data-main-question]')?.dataset.mainQuestion, 'choice')
  assert.ok(document.querySelector('.bt-question textarea'))
  await back()
  await click(toggle('delivery'))
  assert.ok(link('channel:github', 'receipt'))
  assert.equal(link('channel:github', 'build'), null)
  await click(link('delivery', 'receipt'))
  assert.equal(document.querySelector('[data-work-detail]')?.dataset.workDetail, 'receipt')
  assert.ok(document.querySelector('[data-delivery-state=unknown]'))
  assert.deepEqual(requests.find(call => call.endpoint === 'work-detail' && call.payload.workItemId === 'receipt')?.payload,
    { instanceId: 'fixture', conversationId: 'main', mainId: 'main', workItemId: 'receipt', workBriefId: 'brief-receipt', ticketId: 'receipt-ticket' })
  await back()
  assert.equal(document.activeElement, link('delivery', 'receipt'))
  assert.deepEqual(health, before)
  assertReadsOnly(requests)
})

test('health drilldown returns from model and channel settings to the exact row after remount', async context => {
  const { click, document, findButton, window, act, row, toggle, requests } = await healthWorkbench(context)
  for (const [card, id, destination] of [['roles', 'model:worker', 'models'], ['delivery', 'channel:github', 'connectors']]) {
    await click(toggle(card))
    const action = () => row(id).querySelector('[data-health-settings="' + destination + '"]')
    document.querySelector('.bt-runtime-health').scrollTop = 210
    await click(action())
    assert.ok(findButton('Back to workbench'))
    await click(findButton('Back to workbench'))
    await act(async () => new Promise(resolve => window.requestAnimationFrame(resolve)))
    assert.equal(document.activeElement, action())
    assert.equal(document.querySelector('.bt-runtime-health').scrollTop, 210)
  }
  assertReadsOnly(requests)
})

test('health drilldown limits readers to authorized work, receipts and question text', async context => {
  const reader = { ...connection, instanceId: 'fixture', capabilities: ['read'] }
  const { click, document, findButton, toggle, link, requests } = await healthWorkbench(context, { connection: reader })
  await click(toggle('delivery'))
  assert.equal(document.querySelector('[data-health-settings]'), null)
  assert.match(document.querySelector('.bt-runtime-health').textContent, /Read-only connection/u)
  await click(link('delivery', 'receipt'))
  assert.ok(document.querySelector('[data-delivery-state=unknown]'))
  assert.equal(document.querySelectorAll('.bt-delivery-review button').length, 1)
  await click(findButton('Back to runtime health'))
  await click(toggle('roles'))
  await click(link('worker', 'ask'))
  assert.equal(document.querySelector('[data-main-question]')?.dataset.state, 'permission')
  assert.equal(document.querySelector('.bt-question textarea'), null)
  assertReadsOnly(requests)
})

test('health drilldown rejects stale scopes, disabled access and partial or disconnected claims', () => {
  const snapshot = page({ cursor: 'next', work: [work], channels: [{ state: 'failed', kind: 'github' }] })
  const runtime = { connection: 'online', snapshot }
  for (const props of [{ conversationId: 'another' }, { mainId: 'another' }, { connection: { ...connection, capabilities: [] } }]) {
    const { document } = render(runtime, props)
    assert.doesNotMatch(document.textContent, /Verify build|Job ID original/u)
  }
  assert.match(render(runtime).row('channel:github').textContent, /No affected work on the loaded pages/u)
  const offline = render({ ...runtime, connection: 'offline' }, { openWork: () => {}, openSettings: () => {} })
  assert.equal(offline.document.querySelector('[data-health-settings], [data-health-work]:enabled'), null)
  assert.match(offline.row('device:lab').textContent, /Last known.*Verify build/u)
  const recovered = render(runtime, { openWork: () => {} })
  assert.ok(recovered.row('device:lab').querySelector('[data-health-work]:enabled'))
})

test('health drilldown ignores a work response received after changing Main conversations', async context => {
  const pending = Promise.withResolvers()
  const { click, act, requests, toggle, link, document, findButton } = await healthWorkbench(context, { responses: {
    'main-conversations': () => ({ items: ['main', 'second'].map(conversationId => ({ conversationId, mainId: conversationId, title: conversationId })) }),
    history: ({ conversationId }) => ({ conversationId, mainId: conversationId, mainSessionId: 'main-fixture', works: [], messages: [], health: { state: 'ready' } }),
    'work-detail': () => pending.promise,
  } })
  await click(toggle('devices'))
  await click(link('device:lab', 'build'))
  const read = requests.find(call => call.endpoint === 'work-detail')
  assert.ok(read)
  await click(findButton('Conversations'))
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  await act(async () => pending.resolve({ ...read.payload, directionVersion: 3, goal: 'Superseded job' }))
  assert.equal(findButton('Back to runtime health'), undefined)
  assert.doesNotMatch(document.body.textContent, /Superseded job/u)
  assert.equal(requests.some(call => call.endpoint === 'work-control-read'), false)
})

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
  calls[1].resolve(page({ checkedAt: checkedAt + 500 }))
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
  calls[1].resolve(page({ instanceId: 'second', checkedAt: checkedAt + 600 }))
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
    await apply(page({ checkedAt: checkedAt + 4, work: [stale] }))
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
