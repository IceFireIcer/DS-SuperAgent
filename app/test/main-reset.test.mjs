import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { finishProductReset } from '../src/product-reset.mjs'
import { startApp, waitFor, window } from './helpers/app-harness.mjs'
import { app, paths, state } from './helpers/fake-electron.mjs'
import { state as hostState } from './helpers/fake-host-process.mjs'
import { installHooks } from './helpers/register.mjs'

await installHooks()

test('only a confirmed local owner can queue one offline reset and restart setup', async t => {
  t.after(() => app.quit())
  const { home: dataDir, workspace } = await startApp({ packaged: false })
  hostState.release()
  await waitFor(() => window()?.visible && state.windows[0].isDestroyed(), 'show the local product')
  const main = window()
  const sender = main.webContents
  const event = { sender, senderFrame: sender.mainFrame }
  const reset = state.ipc.get('ds-superagent:reset-app')
  const home = join(dataDir, 'superagent')
  const account = join(home, 'profiles', 'ds-superagent', 'package.json')
  const locations = join(paths.userData, 'locations.json')
  const original = readFileSync(locations)
  writeFileSync(account, JSON.stringify({ dsh: { profile: { bundles: ['ds-superagent'] } } }))
  const project = join(workspace, 'project.txt')
  writeFileSync(project, '')
  assert.equal(typeof reset, 'function')
  await assert.rejects(async () => reset(event, dataDir))
  await assert.rejects(async () => reset({ ...event, senderFrame: {} }))
  await assert.rejects(async () => reset({ ...event, sender: {} }))
  assert.equal(state.dialogs.length, 0)
  main.hide()
  await assert.rejects(reset(event), /local desktop connection/u)
  assert.equal(state.dialogs.length, 0, 'a hidden window cannot open a native warning')
  main.show()
  main.minimize()
  await assert.rejects(reset(event), /local desktop connection/u)
  assert.equal(state.dialogs.length, 0, 'a minimized window cannot open a native warning')
  assert.equal(hostState.stops, 0)
  main.restore()
  state.dialogAnswer = { response: 0 }
  assert.equal(await reset(event), false)
  const prompt = state.dialogs.at(-1)
  assert.equal(prompt.buttons[prompt.defaultId], 'Cancel', prompt.message)
  assert.equal(prompt.defaultId, prompt.cancelId)
  assert.match(prompt.detail, /cannot be undone/u)
  assert.ok(prompt.detail.includes(realpathSync.native(home)) && prompt.detail.includes(realpathSync.native(paths.userData)))
  assert.deepEqual(readFileSync(locations), original)
  assert.equal(hostState.stops, 0)

  state.dialogAnswer = () => {
    state.ipc.get('ds-superagent:client-disconnect')(event)
    return { response: 1 }
  }
  assert.equal(await reset(event), false)
  assert.equal(hostState.stops, 0)
  state.dialogAnswer = () => { hostState.readOnly = true; return { response: 1 } }
  assert.equal(await reset(event), false)
  assert.equal(hostState.stops, 0)
  hostState.readOnly = false
  state.dialogAnswer = () => {
    writeFileSync(locations, JSON.stringify({ dataDir: workspace }))
    return { response: 1 }
  }
  assert.equal(await reset(event), false)
  assert.equal(hostState.stops, 0, 'a changed location cancels before touching the Host')
  writeFileSync(locations, original)
  state.dialogAnswer = { response: 1 }
  hostState.directories = [join(home, 'workspace')]
  assert.equal(await reset(event), false)
  assert.equal(hostState.stops, 0)
  hostState.directories = []
  hostState.stopFails = true
  assert.equal(await reset(event), false)
  assert.equal(hostState.stops, 1)
  assert.equal(existsSync(account), true)
  assert.equal(state.relaunches.length, 0)
  hostState.stopFails = false
  await waitFor(() => hostState.running && window()?.visible, 'return to the local Host')
  mkdirSync(join(home, 'core'), { recursive: true })
  new DatabaseSync(join(home, 'core', 'state.sqlite')).close()
  state.dialogAnswer = async () => {
    await assert.rejects(async () => reset(event), /busy/u)
    assert.throws(() => state.ipc.get('ds-superagent:backup-create')(event), /busy/u)
    assert.throws(() => state.ipc.get('ds-superagent:backup-restore')(event, 'snapshot'), /busy/u)
    assert.equal(await state.ipc.get('ds-superagent:move-data')(event), false)
    return { response: 1 }
  }
  assert.equal(await reset(event), true)
  assert.deepEqual(hostState.stopPurposes, ['reset', 'reset'])
  assert.equal(hostState.running, false)
  assert.equal(state.relaunches.length, 1)
  assert.equal(state.quitPrevented, false)
  assert.equal(finishProductReset({ desktop: paths.userData }), true)
  assert.equal(existsSync(locations), false)
  assert.equal(existsSync(account), false)
  assert.equal(existsSync(project), true)
})
