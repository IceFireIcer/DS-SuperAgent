import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { state } from './helpers/fake-electron.mjs'
import { state as hostState } from './helpers/fake-host-process.mjs'
import { productReady, startApp, startEmptyUpdateFeed, startupView, trayMenu, trayQuit, waitFor, window } from './helpers/app-harness.mjs'
import { installHooks } from './helpers/register.mjs'

await installHooks()

let updateFeed
before(async () => {
  updateFeed = await startEmptyUpdateFeed()
  hostState.fail = true
  state.reducedMotion = true
  await startApp()
  if (process.platform !== 'win32') await waitFor(() => updateFeed.requests() > 0, 'check the update feed')
})
after(async () => { await updateFeed.close() })

const readStartup = () => decodeURIComponent(startupView()?.url ?? '')
function choose(action, sender = startupView().webContents, senderFrame = sender.mainFrame) {
  state.ipc.get('ds-superagent:startup-action')({ sender, senderFrame }, action)
}

test('the same visible Main window recovers from Host and page failures and ignores stale retries', async () => {
  await waitFor(() => window() !== undefined && hostState.starts === 1, 'prepare Main and start the Host')
  const main = window()
  const start = startupView()
  assert.match(readStartup(), /Starting…/u)
  assert.equal(main.visible, true)
  assert.equal(state.windows.length, 1)
  const firstHost = hostState.options
  const workspace = hostState.options.env.DS_SUPERAGENT_WORKSPACE
  hostState.release()
  await waitFor(() => readStartup().includes('Try again'), 'offer a retry on the startup surface')
  assert.match(readStartup(), /the Host did not start/)
  assert.match(readStartup(), /<button[^>]+autofocus[^>]*>Try again<\/button>/)
  assert.equal(main.visible, true)
  const previous = start.webContents.mainFrame
  choose('quit', main.webContents)
  choose('quit', start.webContents, { url: previous.url })
  assert.equal(hostState.starts, 1)
  hostState.fail = false
  main.rejectLoads = true
  choose('retry')
  choose('retry')
  await waitFor(() => readStartup().includes('product window could not load'), 'show the product load failure')
  assert.doesNotMatch(readStartup(), /test-token/u)
  assert.equal(hostState.starts, 2)
  assert.equal(startupView(), start)
  choose('quit', start.webContents, previous)
  main.rejectLoads = false
  const load = main.loadURL.bind(main)
  main.loadURL = async url => {
    await load(url)
    main.webContents.emit('did-navigate', {}, url, 503)
  }
  choose('retry')
  await waitFor(() => readStartup().includes('HTTP 503'), 'report the HTTP error')
  assert.equal(hostState.starts, 3)
  main.loadURL = load
  const delayed = Promise.withResolvers()
  const execute = main.webContents.executeJavaScript
  let waiting = false
  main.webContents.executeJavaScript = async () => { waiting = true; return delayed.promise }
  choose('retry')
  await waitFor(() => waiting, 'wait for the real first screen')
  assert.equal(main.webContents.throttled, false)
  firstHost.onFailure(new Error('old Host'))
  assert.match(readStartup(), /data-status="loading"/u)
  main.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 19 })
  await waitFor(() => readStartup().includes('crashed, exit 19'), 'report renderer failure during readiness')
  delayed.resolve({ ready: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(startupView(), start, 'a late ready result cannot remove the recovery controls')
  main.webContents.executeJavaScript = execute
  choose('retry')
  await waitFor(productReady, 'hand over to Main')
  assert.equal(start.webContents.isDestroyed(), true)
  assert.equal(window(), main)
  assert.ok(main.loaded.some(url => url.startsWith('http://127.0.0.1:')))
  assert.equal(hostState.options.env.DS_SUPERAGENT_WORKSPACE, workspace)
  assert.equal(hostState.starts, 5)
  assert.equal(main.shown, 1)
  assert.equal(main.webContents.focused, true)
  assert.equal(main.webContents.throttled, true)
  assert.equal(main.opacities, undefined, 'a reduced-motion handoff skips the fade')
  assert.equal(state.quits, 0, 'the app goes on')
})

test('tray replay returns focus to the same workbench without another Host or navigation', async () => {
  const main = window()
  const starts = hostState.starts
  const loads = main.loaded.length
  const shown = main.shown
  main.webContents.focused = false
  const replay = trayMenu().find(item => item.label === 'Replay startup animation')
  assert.equal(replay.enabled, true)
  replay.click()
  const overlay = startupView()
  assert.match(readStartup(), /data-motion="manual".*data-clip="intro"/u)
  const completed = Promise.withResolvers()
  overlay.webContents.executeJavaScript = async code => code.includes('.wait()') ? completed.promise : false
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(startupView(), overlay)
  completed.resolve(false)
  await waitFor(productReady, 'finish the requested replay')
  assert.equal(overlay.webContents.isDestroyed(), true)
  assert.equal(main.webContents.focused, true)
  assert.equal(main.webContents.throttled, true)
  assert.equal(main.loaded.length, loads)
  assert.equal(hostState.starts, starts)
  assert.equal(main.shown, shown + 1)
})

test('quitting during a retry discards late success and failure callbacks', async () => {
  const main = window()
  const shown = main.shown
  hostState.die(new Error('Host disconnected'))
  await waitFor(() => readStartup().includes('Host disconnected'), 'offer recovery')
  const start = startupView()
  const pending = Promise.withResolvers()
  let waiting = false
  main.webContents.executeJavaScript = () => { waiting = true; return pending.promise }
  choose('retry')
  await waitFor(() => waiting, 'wait for the new product page')
  trayQuit().click()
  await waitFor(() => state.tray.destroyed, 'end the app')
  pending.resolve({ ready: true })
  hostState.options.onFailure(new Error('late failure'))
  choose('retry', start.webContents)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(start.webContents.isDestroyed(), true)
  assert.equal(startupView(), undefined)
  assert.equal(state.windows.length, 1)
  assert.equal(main.shown, shown)
  assert.equal(hostState.starts, 6)
})
