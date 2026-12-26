import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createProductHost } from '../../superagent/dist/index.js'
import * as SqlitePersistence from '../../superagent/dist/session-persistence.js'
import { nativeContext, textResponse } from '../../superagent/dev/native-mock.mjs'
import { mountProduct } from '../../superagent/dsh/test/helpers/mount-product.js'
import { conversationDirectory, resolveConversationDirectory } from '../src/conversation-directory.mjs'
import { paths, state, shell } from './helpers/fake-electron.mjs'
import { HostProcess, state as hostState } from './helpers/fake-host-process.mjs'
import { productReady, startApp, startupView, trayQuit, waitFor, window } from './helpers/app-harness.mjs'
import { installHooks } from './helpers/register.mjs'

const target = { instanceId: 'personal', scope: 'owner', conversationId: 'second', mainId: 'two' }

function preload(win, invoke, { isMainFrame = true, url = win.webContents.getURL() } = {}) {
  const { preload, additionalArguments } = win.options.webPreferences
  const exposed = {}
  const contextBridge = { exposeInMainWorld(name, value) { exposed[name] = value } }
  runInNewContext(readFileSync(preload, 'utf8'), {
    require: () => ({ contextBridge, ipcRenderer: { invoke, on() {} } }),
    process: { argv: additionalArguments, isMainFrame }, location: new URL(url),
    document: { readyState: 'loading' }, window: { addEventListener() {} },
  })
  return exposed.dsSuperagentApp
}

test('the same-title row menu opens its own persisted directory through preload, desktop IPC and the local product Host', async t => {
  await installHooks()
  const { home, workspace } = await startApp({ packaged: false })
  t.after(() => { delete shell.openPath; trayQuit()?.click() })
  await waitFor(() => window() !== undefined, 'prepare the product window')
  const startup = startupView()
  hostState.release()
  await waitFor(productReady, 'open the product window')
  assert.ok(startup.webContents.isDestroyed())

  const first = await realpath(workspace)
  const second = await realpath(paths.downloads)
  const instanceId = 'fixture'
  const native = await nativeContext(undefined, () => textResponse('Answer'), {
    persistence: SqlitePersistence, persistenceConfig: { databasePath: join(home, 'superagent', 'sessions.sqlite') },
  })
  let product
  t.after(async () => { await product?.close(); await native.fiber.dispose() })
  product = await createProductHost(native, { instanceId, databasePath: join(home, 'superagent', 'state.sqlite'),
    workspaceRoot: first, main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' } })
  const call = (endpoint, payload = {}) => product.dispatch(endpoint, { instanceId, ...payload })
  const binding = await product.dispatch('open')
  await call('send', { commandId: 'first', text: 'Same' })
  const directory = await call('directory-register', { commandId: 'register', path: second })
  await call('directory-default-save', { commandId: 'switch', environmentId: directory.id, expectedRevision: 0 })
  const other = await call('main-conversation-create')
  await call('send', { commandId: 'second', conversationId: other.conversationId, text: 'Same' })
  const list = await call('main-conversations')
  assert.deepEqual(list.items.map(row => row.title), ['Same', 'Same'])

  const ui = await mountProduct(t, {
    extensions: view => { view.innerWidth = window().options.width },
    responses: { open: () => binding, 'main-conversations': () => list },
  })
  const sender = window().webContents
  const event = { sender, senderFrame: sender.mainFrame }
  const ipc = state.ipc.get('ds-superagent:conversation-directory')
  assert.throws(() => ipc({ sender: startup.webContents, senderFrame: startup.webContents.mainFrame }, target, true), /unknown page/u)
  assert.throws(() => ipc({ sender, senderFrame: { url: sender.mainFrame.url } }, target, true), /unknown page/u)
  const requests = []
  const send = HostProcess.prototype.send
  t.mock.method(HostProcess.prototype, 'send', function (message) {
    if (!resolveConversationDirectory(message, product, result => this.receive(result))) return send.call(this, message)
    requests.push(message)
    this.receive({ type: 'ds-superagent:conversation-directory-result', id: 'stale', path: null })
  })
  const opened = []
  shell.openPath = async path => { opened.push(path); return '' }
  const calls = []
  const invoke = (channel, identity, open) => {
    const result = state.ipc.get(channel)(event, structuredClone(identity), open)
    calls.push({ channel, open, result })
    return result
  }
  assert.equal(preload(window(), invoke, { isMainFrame: false }), undefined)
  assert.equal(preload(window(), invoke, { url: 'https://example.invalid/' }), undefined)
  const bridge = preload(window(), invoke)
  ui.window.dsSuperagentApp.conversationDirectory = bridge.conversationDirectory
  const row = mainId => [...ui.document.querySelectorAll('.bt-conversation-row')].find(node => node.dataset.navKey === mainId)
  for (const mainId of [other.mainId, binding.mainId]) {
    const { conversationId } = list.items.find(item => item.mainId === mainId)
    const identity = { instanceId, scope: list.scope, conversationId, mainId }
    const before = opened.length
    await ui.key(row(mainId), 'ContextMenu')
    await ui.act(async () => { assert.equal(await calls.at(-1).result, true) })
    assert.equal(calls.at(-1).open, false)
    assert.equal(opened.length, before)
    await ui.click(ui.findButton('Open work directory'))
    await ui.act(async () => { assert.equal(await calls.at(-1).result, true) })
    assert.equal(calls.at(-1).open, true)
    assert.equal(opened.length, before + 1)
    assert.equal(row(binding.mainId).getAttribute('aria-current'), 'page')
    assert.deepEqual(requests.splice(0).map(request => request.target), [identity, identity, identity])
  }
  assert.deepEqual(calls.map(call => call.open), [false, true, false, true])
  assert.ok(calls.every(call => call.channel === 'ds-superagent:conversation-directory'))
  assert.deepEqual(opened, [second, first])
  const identity = { instanceId, scope: list.scope, conversationId: other.conversationId, mainId: other.mainId }
  assert.equal(await bridge.conversationDirectory({ ...identity, path: first }, true), false)
  assert.equal(requests.length, 0)
  for (const change of [{ scope: 'old' }, { instanceId: 'elsewhere' }, { mainId: binding.mainId }, { conversationId: 'main' }]) {
    assert.equal(await bridge.conversationDirectory({ ...identity, ...change }, true), false)
  }
  assert.deepEqual(opened, [second, first])
})

test('the last authorization must still allow the exact directory checked for this click', async () => {
  const root = await realpath(import.meta.dirname)
  const different = await realpath(join(root, 'helpers'))
  const opened = []
  const listeners = new Set()
  const shell = { openPath(path) { opened.push(path); return '' } }
  for (const pair of [[null], ['relative'], [import.meta.filename], [join(root, 'missing')],
    [root, null], [root, different], [root, new Error('Revoked')]]) {
    const queries = []
    const product = { async dispatch(endpoint, identity) {
      queries.push({ endpoint, identity })
      const path = pair[queries.length - 1]
      if (path instanceof Error) throw path
      return path
    } }
    const host = {
      onMessage(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      send(message) { resolveConversationDirectory(message, product, result => listeners.forEach(fn => fn(result))) },
    }
    assert.equal(await conversationDirectory({ host, target, open: true, current: () => true, shell }), false)
    assert.deepEqual(queries, pair.map(() => ({ endpoint: 'main-conversation-directory', identity: target })))
    assert.equal(listeners.size, 0)
  }
  assert.deepEqual(opened, [])
})

test('the Host stopping on the final reply or a failed send leaves no pending listener or shell call', async t => {
  const path = await realpath(import.meta.dirname)
  let running = true
  let listener
  let requests = 0
  const host = {
    isRunning: () => running,
    onMessage(fn) { listener = fn; return () => { listener = undefined } },
    send({ id }) {
      requests++
      if (requests === 2) running = false
      if (requests === 3) throw new Error('IPC closed')
      listener({ type: 'ds-superagent:conversation-directory-result', id, path })
    },
  }
  const openPath = t.mock.fn(() => '')
  const open = () => conversationDirectory({ host, current: () => true, target, open: true, shell: { openPath } })
  assert.equal(await open(), false)
  assert.equal(requests, 2)
  assert.equal(listener, undefined)
  running = true
  assert.equal(await open(), false)
  assert.equal(requests, 3)
  assert.equal(listener, undefined)
  assert.equal(openPath.mock.callCount(), 0)
})

test('a connection change during the lookup or a file manager failure cancels the open', async () => {
  const path = await realpath(import.meta.dirname)
  let current = true
  let listener
  const host = { onMessage(fn) { listener = fn; return () => { listener = undefined } },
    send({ id }) { listener({ type: 'ds-superagent:conversation-directory-result', id, path }) } }
  const open = () => conversationDirectory({ host, current: () => current, target, open: true,
    shell: { openPath() { attempts++; return 'Unavailable' } } })
  let attempts = 0
  const pending = open()
  current = false
  assert.equal(await pending, false)
  assert.equal(await open(), false)
  assert.equal(attempts, 0)
  current = true
  assert.equal(await open(), false)
  assert.equal(attempts, 1)
  assert.equal(listener, undefined)
})
