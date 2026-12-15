import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installDependencies } from './npm-ci.mjs'

test('transient npm failures retry three times with 10s and 20s waits', async () => {
  const waits = []
  let calls = 0
  await assert.rejects(installDependencies({ directory: '.', run: async () => {
    calls++
    return { status: 1, output: 'npm error code ECONNRESET' }
  }, wait: async delay => waits.push(delay) }), /ECONNRESET/u)
  assert.equal(calls, 3)
  assert.deepEqual(waits, [10000, 20000])
})

test('permanent install failures stop immediately and false removes the Electron switch', async () => {
  let calls = 0
  await assert.rejects(installDependencies({ directory: '.', skipElectron: false,
    env: { ELECTRON_SKIP_BINARY_DOWNLOAD: 'true' },
    run: async options => {
      calls++
      assert.equal(options.env.ELECTRON_SKIP_BINARY_DOWNLOAD, undefined)
      return { status: 1, output: 'npm error code EUSAGE' }
    }, wait: async () => assert.fail('permanent failures must stop immediately'),
  }), /EUSAGE/u)
  assert.equal(calls, 1)
})

test('successful retry keeps the explicitly enabled Electron skip', async () => {
  let calls = 0
  await installDependencies({ directory: '.', skipElectron: true, run: async options => {
    assert.equal(options.env.ELECTRON_SKIP_BINARY_DOWNLOAD, 'true')
    return ++calls === 1 ? { status: 1, output: 'npm error code EAI_AGAIN' } : { status: 0, output: '' }
  }, wait: async () => {} })
  assert.equal(calls, 2)
})
