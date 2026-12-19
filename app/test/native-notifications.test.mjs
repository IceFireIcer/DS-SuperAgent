import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as nextTick } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { createNativeNotifications } from '../src/native-notifications.mjs'
import { RemoteProductClient } from '../src/remote-product-client.mjs'
import { startApp, trayQuit, waitFor, window } from './helpers/app-harness.mjs'
import { state } from './helpers/fake-electron.mjs'
import { state as host } from './helpers/fake-host-process.mjs'
import { installHooks } from './helpers/register.mjs'

const question = { instanceId: 'local', audience: 'owner', focusId: 'first', revision: '1', key: 'work:fact', kind: 'question' }
const second = { ...question, focusId: 'second' }
const request = (target, lang) => ({ sessionId: 'main', target, lang, title: 'private title', body: 'private contents' })
const legacy = { sessionId: 'main', body: 'A new reply is waiting' }
const wake = 'ds-superagent:notification-open'
const take = 'ds-superagent:notification-take'

function fixture() {
  const shown = []
  const opens = []
  class Notification extends EventEmitter {
    static isSupported() { return true }
    constructor(options) { super(); this.options = options }
    show() { shown.push(this) }
    close() { this.closed = true; this.emit('close') }
  }
  const notices = createNativeNotifications({ Notification, icon: 'icon', onOpen: () => opens.push('open') })
  return { notices, shown, opens, Notification }
}

test('independent targets deduplicate deliveries and retain their original references in click order', () => {
  const { notices, shown, opens } = fixture()
  const mutable = { ...question, content: 'private contents' }
  notices.show(request(mutable))
  mutable.revision = 'changed after show'
  notices.show(request(second))
  notices.show(request(question, 'zh-CN'))
  notices.show(legacy)
  assert.equal(shown.length, 3)
  assert.ok(shown.every(item => !item.closed))
  const [first, other, old] = shown
  other.emit('click')
  other.emit('close')
  other.emit('click')
  old.emit('click')
  first.emit('click')
  notices.show(request(second))
  assert.equal(shown.length, 3)
  assert.equal(opens.length, 3)
  assert.deepEqual(notices.takeOpen(), second)
  assert.equal(notices.takeOpen(), 'main')
  assert.deepEqual(notices.takeOpen(), question)
  assert.equal(notices.takeOpen(), null)
  for (const field of ['instanceId', 'audience', 'focusId', 'revision', 'key', 'kind']) {
    notices.show(request({ ...question, [field]: field === 'kind' ? 'approval' : 'different' }))
  }
  assert.equal(shown.length, 9)
})

test('only valid targets reach the native service with fixed, localized product copy', () => {
  const { notices, shown } = fixture()
  for (const [kind, lang, body] of [
    ['question', 'en', 'Waiting for your answer'], ['approval', 'zh-CN', '有一项操作等待授权'],
    ['supervision', 'zh-TW', '有一項任務需要你留意'], ['review', 'unknown', 'A result is ready for review'],
  ]) {
    notices.show(request({ ...question, kind }, lang))
    assert.deepEqual(shown.at(-1).options, { title: 'DS SuperAgent', icon: 'icon', body })
  }
  for (const field of Object.keys(question)) {
    for (const value of [undefined, '', '  ', 1]) {
      assert.throws(() => notices.show({ ...legacy, target: { ...question, [field]: value } }), /Unknown product/u)
    }
  }
  for (const invalid of [{ ...legacy, target: null }, { ...legacy, body: 'arbitrary' },
    request({ ...question, kind: 'constructor' }), { ...request(question), sessionId: 'worker' }]) {
    assert.throws(() => notices.show(invalid), /Unknown product/u)
  }
  assert.equal(shown.length, 4)
})

test('a failed notification can retry, a dismissed one stays silent, and old callbacks cannot affect a new batch', t => {
  const { notices, shown, opens, Notification } = fixture()
  t.mock.method(Notification, 'isSupported', () => false, { times: 1 })
  assert.throws(() => notices.show(request(question)), /does not provide/u)
  t.mock.method(Notification.prototype, 'show', () => { throw new Error('unavailable') }, { times: 1 })
  assert.throws(() => notices.show(request(question)), /unavailable/u)
  notices.show(request(question))
  shown[0].emit('failed')
  notices.show(request(question))
  shown[1].close()
  notices.show(request(question))
  assert.equal(shown.length, 2)
  notices.show(request(second))
  notices.show(legacy)
  shown[3].emit('click')
  notices.clear()
  assert.ok(shown[2].closed)
  assert.equal(notices.takeOpen(), null)
  notices.show(request(second))
  shown[2].emit('click')
  shown[2].emit('failed')
  notices.show(request(second))
  assert.equal(shown.length, 5)
  shown[4].emit('click')
  notices.show(request(question))
  notices.dispose()
  assert.ok(shown[5].closed)
  shown[5].emit('click')
  assert.equal(opens.length, 2)
  assert.equal(notices.takeOpen(), null)
})

function preload(ipcRenderer, url) {
  const location = new URL(url)
  let bridge
  const contextBridge = { exposeInMainWorld(name, value) { if (name === 'dsSuperagentApp') bridge = value } }
  runInNewContext(readFileSync(new URL('../src/preload.cjs', import.meta.url), 'utf8'), {
    require: () => ({ contextBridge, ipcRenderer }), location,
    process: { isMainFrame: true, argv: ['--ds-superagent-origin=' + location.origin] },
  })
  return bridge
}

test('preload handles a wake during an empty take, a listener remount and a delayed take across a clear', async () => {
  const ipc = new EventEmitter()
  const empty = Promise.withResolvers()
  const remount = Promise.withResolvers()
  const late = Promise.withResolvers()
  const responses = [empty.promise, question, null, remount.promise, null, late.promise, second, null]
  ipc.invoke = async channel => channel === take ? responses.shift() : undefined
  const bridge = preload(ipc, 'http://127.0.0.1:4000/')
  const delivered = []
  const unsubscribe = bridge.onOpenSession(target => delivered.push(target))
  ipc.emit(wake)
  empty.resolve(null)
  await nextTick()
  assert.deepEqual(delivered, [question])
  ipc.emit(wake)
  unsubscribe()
  assert.equal(ipc.listenerCount(wake), 0)
  remount.resolve('main')
  await nextTick()
  const listen = bridge.onOpenSession(target => delivered.push(target))
  await nextTick()
  assert.deepEqual(delivered, [question, 'main'])
  ipc.emit(wake)
  await bridge.clearNotifications()
  ipc.emit(wake)
  late.resolve(question)
  await nextTick()
  assert.deepEqual(delivered, [question, 'main', second])
  listen()
})

test('the desktop holds clicks until Main loads, then waits for each lookup and clears targets on a Host switch or window destruction', async t => {
  await installHooks()
  await startApp({ packaged: false })
  const ready = Promise.withResolvers()
  t.after(() => { ready.resolve(); trayQuit()?.click() })
  await waitFor(() => window() !== undefined, 'prepare the product window')
  const main = window()
  const load = main.loadURL.bind(main)
  t.mock.method(main, 'loadURL', async url => { await load(url); await ready.promise })
  host.release()
  const sender = main.webContents
  await waitFor(() => sender.getURL()?.startsWith('http://'), 'start loading the product')
  const event = { sender, senderFrame: sender.mainFrame }
  const ipc = new EventEmitter()
  ipc.invoke = async (channel, ...args) => state.ipc.get(channel)(event, ...args)
  const send = sender.send.bind(sender)
  t.mock.method(sender, 'send', (channel, ...args) => { send(channel, ...args); ipc.emit(channel, {}, ...args) })
  const bridge = preload(ipc, sender.getURL())
  for (const channel of [take, 'ds-superagent:notify', 'ds-superagent:notification-clear']) {
    assert.throws(() => state.ipc.get(channel)({ sender, senderFrame: { ...sender.mainFrame } }, legacy), /unknown page/u)
  }
  const delivered = []
  const lookup = Promise.withResolvers()
  const stop = bridge.onOpenSession(async target => {
    delivered.push(target)
    if (delivered.length === 1) await lookup.promise
  })
  await bridge.notify(request(question))
  await bridge.notify(request(second))
  await bridge.notify(request(second))
  assert.equal(state.notifications.length, 2)
  state.notifications[1].emit('click')
  state.notifications[0].emit('click')
  assert.equal(await ipc.invoke(take), null)
  assert.deepEqual(delivered, [])
  ready.resolve()
  await waitFor(() => delivered.length > 0, 'deliver the first buffered click')
  await bridge.notify(legacy)
  state.notifications.at(-1).emit('click')
  assert.deepEqual(delivered, [second])
  lookup.resolve()
  await waitFor(() => delivered.length === 3, 'drain pending clicks')
  assert.deepEqual(delivered, [second, question, 'main'])
  stop()
  await bridge.clearNotifications()
  await bridge.notify(request(second))
  const stale = state.notifications.at(-1)
  let connection = { connected: false }
  t.mock.method(RemoteProductClient.prototype, 'status', () => connection)
  t.mock.method(RemoteProductClient.prototype, 'connect', async options => {
    connection = { connected: true, ...options }
    return connection
  })
  const remote = { address: 'https://example.invalid', instanceId: 'remote', client: { id: 'client' } }
  const remoteTarget = { ...question, instanceId: remote.instanceId, audience: remote.client.id }
  await bridge.productClient.connect(remote)
  stale.emit('click')
  assert.equal(await ipc.invoke(take), null)
  await bridge.notify(request(remoteTarget))
  const active = state.notifications.at(-1)
  await bridge.productClient.connect(remote)
  await bridge.notify(request(remoteTarget))
  assert.equal(state.notifications.at(-1), active)
  active.emit('click')
  assert.deepEqual(await ipc.invoke(take), remoteTarget)
  await bridge.notify(request({ ...remoteTarget, revision: '2' }))
  const oldRevision = state.notifications.at(-1)
  await bridge.notify(request({ ...remoteTarget, focusId: 'another' }))
  state.notifications.at(-1).emit('click')
  await bridge.productClient.disconnect()
  oldRevision.emit('click')
  assert.equal(await ipc.invoke(take), null)
  await bridge.notify(request(question))
  const last = state.notifications.at(-1)
  let closed = false
  last.on('close', () => { closed = true })
  main.destroy()
  assert.ok(closed)
  last.emit('click')
  assert.equal(window(), main)
})
