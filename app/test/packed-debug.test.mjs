import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { launchPacked } from '../scripts/packed-debug.mjs'

function fakeElectron(t) {
  const app = new EventEmitter()
  app.stderr = new PassThrough()
  const spawn = t.mock.method(childProcess, 'spawn', () => app)
  t.after(() => app.stderr.end())
  return { app, args: () => spawn.mock.calls[0].arguments[1] }
}

test('the packed check lets both listeners bind their own ports and uses the announced endpoints', async t => {
  const { app, args } = fakeElectron(t)
  const { ports } = launchPacked('fixture', {}, { inspectMain: true })
  assert.deepEqual(args(), ['--remote-debugging-port=0', '--inspect=127.0.0.1:0'])
  app.stderr.write('Debugger listening on ws://127.0.0.1:45339/main\r\nDevTools liste')
  app.stderr.write('ning on ws://127.0.0.1:38607/devtools/browser/page\n')
  assert.deepEqual(await ports, { port: 38607, mainPort: 45339 })
})

test('the cold upgrade only needs the browser endpoint', async t => {
  const { app, args } = fakeElectron(t)
  const { ports } = launchPacked('fixture', {})
  assert.deepEqual(args(), ['--remote-debugging-port=0'])
  app.stderr.write('DevTools listening on ws://127.0.0.1:38607/devtools/browser/page\n')
  assert.equal((await ports).port, 38607)
})

test('a DevTools bind failure is reported before the window check', async t => {
  const { app } = fakeElectron(t)
  const { ports } = launchPacked('fixture', {}, { inspectMain: true })
  app.stderr.write('Debugger listening on ws://127.0.0.1:45339/main\n')
  app.stderr.write('[ERROR:devtools_http_handler.cc:311] Cannot start http server for devtools.\n')
  await assert.rejects(ports, /DevTools.*bind/u)
})
