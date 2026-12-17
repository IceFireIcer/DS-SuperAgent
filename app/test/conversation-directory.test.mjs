import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { conversationDirectory } from '../src/conversation-directory.mjs'
import { state, shell } from './helpers/fake-electron.mjs'
import { state as hostState } from './helpers/fake-host-process.mjs'
import { startApp, trayQuit, waitFor, window } from './helpers/app-harness.mjs'
import { installHooks } from './helpers/register.mjs'

const target = { instanceId: 'personal', scope: 'owner', conversationId: 'second', mainId: 'two' }

test('only the authorized local window can request the Host directory and the shell receives its canonical path', async t => {
  await installHooks()
  const { home } = await startApp({ packaged: false })
  t.after(() => trayQuit()?.click())
  await waitFor(() => window() !== undefined, 'prepare the product window')
  const startup = state.windows[0]
  hostState.release()
  await waitFor(() => window().visible && startup.isDestroyed(), 'open the product window')
  const invoke = state.ipc.get('ds-superagent:conversation-directory')
  const event = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame })
  const local = event(window())
  const root = await realpath(join(home, 'workspace'))
  const opened = []
  shell.openPath = async path => { opened.push(path); return '' }
  assert.throws(() => invoke(event(startup), target, true), /unknown page/u)
  assert.equal(await invoke(local, { ...target, path: root }, true), false)
  for (const [open, path, expected] of [[false, root, true], [true, root, true], [true, null, false],
    [true, join(home, 'gone'), false], [true, import.meta.filename, false]]) {
    const result = invoke(local, target, open)
    const request = hostState.sent.at(-1)
    assert.equal(request.type, 'ds-superagent:conversation-directory')
    assert.deepEqual(request.target, target)
    hostState.emit({ type: 'ds-superagent:conversation-directory-result', id: 'stale', path: null })
    hostState.emit({ type: 'ds-superagent:conversation-directory-result', id: request.id, path })
    assert.equal(await result, expected)
  }
  assert.deepEqual(opened, [root])
})

test('a connection change during the lookup or a file manager failure cancels the open', async () => {
  let current = true
  let listener
  const host = { onMessage(fn) { listener = fn; return () => { listener = undefined } },
    send({ id }) { listener({ type: 'ds-superagent:conversation-directory-result', id, path: import.meta.dirname }) } }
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
