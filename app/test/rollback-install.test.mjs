import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { receiveRollbackPackage, installRollback, readRollbackOperation, reconcileRollback,
  restoreRollbackSnapshot, rollbackStart, verifyRollbackProgram } from '../src/rollback-install.mjs'

const bytes = Buffer.from('fixture installer')
const contract = { version: 1, runtimeSha256: '1'.repeat(64), dshVersion: '0.3.0-rc.1',
  businessSchemas: [1, 2], sessionVersion: 4, storage: 'jsonl' }
const identity = { id: '9d66dcd0-8d35-4d48-8f1f-68ec4bf51ee4', baseline: '2'.repeat(64) }
const target = { version: '1.8.1', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  filename: 'DS-SuperAgent-1.8.1-win-x64.exe', format: 'NSIS', manual: false, dataCompatibility: contract }
const backup = { id: '1700000000000-8b3996ac-9e8d-4470-9e97-889136f821fc', restorable: true, sourceVersion: '1.8.2', targetVersion: '1.8.1' }
const operation = { ...identity, version: target.version, sourceVersion: backup.sourceVersion, arch: 'x64',
  dataCompatibility: contract, backupId: backup.id, sha256: target.sha256, format: 'NSIS', state: 'installing' }

test('a single-use package must match both the release size and the SHA-256 before handoff', async () => {
  const saved = []
  const sink = chunk => saved.push(chunk)
  const source = new Response(bytes).body
  await receiveRollbackPackage(target, source, sink)
  assert.deepEqual(Buffer.concat(saved), bytes)
  await assert.rejects(receiveRollbackPackage(target, new Response('fixture INSTALLER').body, sink), /verification/u)
  await assert.rejects(receiveRollbackPackage(target, new Response('truncated').body, sink), /verification/u)
  await assert.rejects(receiveRollbackPackage(target, new Response('an oversized installer file').body, sink), /verification/u)
})

test('confirmed Windows and AppImage handoffs follow the verified recovery point and persist before launching', async () => {
  for (const format of ['NSIS', 'AppImage', 'ZIP', 'deb']) {
    const events = []
    const manual = ['ZIP', 'deb'].includes(format)
    const result = await installRollback({ ...identity, target: { ...target, format, manual }, backup,
      confirm: async () => { events.push('confirm'); return true }, verify: async () => events.push('verify'),
      record: async operation => events.push(operation.state),
      launch: async () => events.push('launch'), open: async () => events.push('open') })
    assert.equal(result.state, manual ? 'awaiting-installation' : 'installing')
    assert.deepEqual(events, ['prepared', 'confirm', 'verify', result.state, manual ? 'open' : 'launch'])
    assert.equal(reconcileRollback(result, { version: '1.8.1', healthy: true, compatible: true }).state, 'installed')
    assert.equal(reconcileRollback(result, { version: '1.8.0', healthy: true, compatible: true }).state, 'wrong-version')
    assert.equal(reconcileRollback(result, { version: '1.8.1', healthy: false, compatible: true }).state, 'host-failed')
    assert.equal(reconcileRollback(result, { version: '1.8.1', healthy: true, compatible: false }).state, 'data-unverified')
  }
})

test('cancellation, stale data and a failed installer keep the prior program available', async () => {
  const events = []
  const request = { ...identity, target, backup, confirm: async () => false, verify: assert.fail, launch: assert.fail,
    record: async operation => events.push(operation.state) }
  assert.equal((await installRollback(request)).state, 'prepared')
  await assert.rejects(installRollback({ ...request, confirm: async () => true, verify: async () => { throw new Error('stale') } }), /stale/u)
  assert.deepEqual(events, ['prepared', 'prepared'])
  await assert.rejects(installRollback({ ...request, confirm: async () => true, verify: async () => {},
    launch: async () => { throw new Error('installer failed') } }), /installer failed/u)
  assert.deepEqual(events, ['prepared', 'prepared', 'prepared', 'installing', 'install-failed'])
})

test('two restarts after interruption, failed startup or an unexpected version never repeat a handoff', () => {
  for (const [state, version, healthy, compatible, plan, expected] of [
    ['prepared', '1.8.2', true, false, 'ordinary', 'prepared'],
    ['installing', '1.8.2', true, false, 'ordinary', 'interrupted'],
    ['installing', '1.8.0', false, false, 'wrong-version', 'wrong-version'],
    ['installing', '1.8.1', false, true, 'verify', 'host-failed'],
    ['installing', '1.8.1', false, false, 'verify', 'data-unverified'],
    ['awaiting-installation', '1.8.2', true, false, 'ordinary', 'awaiting-installation'],
    ['host-failed', '1.8.1', true, true, 'verify', 'installed'],
    ['data-unverified', '1.8.1', true, true, 'verify', 'installed'],
    ['wrong-version', '1.8.2', true, false, 'ordinary', 'interrupted'],
    ['host-failed', '1.8.3', true, false, 'ordinary', 'superseded'],
  ]) {
    const original = readRollbackOperation({ ...operation, state })
    assert.equal(rollbackStart(original, version), plan)
    const first = reconcileRollback(original, { version, healthy, compatible })
    const second = readRollbackOperation(structuredClone(first))
    assert.equal(first.state, expected)
    assert.strictEqual(reconcileRollback(second, { version, healthy, compatible }), second)
    assert.equal(second.id, operation.id)
  }
})

test('the installed architecture, package, runtime and operation must match before a Host can open the data', () => {
  const facts = { version: target.version, arch: 'x64', format: 'NSIS', contract }
  verifyRollbackProgram(operation, facts)
  for (const mismatch of [{ version: '1.8.0' }, { arch: 'arm64' }, { format: 'ZIP' }, { contract: { ...contract, sessionVersion: 5 } }]) {
    assert.throws(() => verifyRollbackProgram(operation, { ...facts, ...mismatch }), /verification/u)
  }
  for (const mismatch of [{ id: '../redirect' }, { backupId: 'wrong' }, { baseline: null }, { state: 'relaunch' }, { version: '1.8.3' }]) {
    assert.throws(() => readRollbackOperation({ ...operation, ...mismatch }), /verification/u)
  }
})

test('a restore requires a separate decision, verified recovery point and a durable current copy before replacement', async () => {
  const safety = { id: '1700000000042-78162d99-8a41-4aa2-8269-7e0b4be7a54c', restorable: true }
  const events = []
  let saved
  const options = { operation: { ...operation, state: 'host-failed' }, requestedId: operation.id,
    inspect: async () => { events.push('inspect'); return backup },
    confirm: async snapshot => { assert.equal(snapshot.id, backup.id); events.push('confirm'); return true },
    preserve: async () => { events.push('preserve'); return safety },
    record: async value => { saved = value; events.push('record') },
    restore: async id => { assert.equal(id, backup.id); events.push('restore') } }
  assert.equal(await restoreRollbackSnapshot({ ...options, confirm: async () => false }), false)
  assert.deepEqual(events.splice(0), ['inspect'])
  await assert.rejects(restoreRollbackSnapshot({ ...options, requestedId: 'stale' }), /verification/u)
  await assert.rejects(restoreRollbackSnapshot({ ...options, inspect: async () => ({ ...backup, restorable: false }) }), /verification/u)
  assert.deepEqual(events, [])
  await assert.rejects(restoreRollbackSnapshot({ ...options, preserve: async () => { throw new Error('full') } }), /full/u)
  assert.deepEqual(events.splice(0), ['inspect', 'confirm'])
  let changed = false
  await assert.rejects(restoreRollbackSnapshot({ ...options, inspect: async () => {
    if (changed) return { ...backup, id: 'replaced' }
    changed = true
    return backup
  } }), /verification/u)
  assert.deepEqual(events.splice(0), ['confirm', 'preserve'])
  assert.equal(await restoreRollbackSnapshot(options), true)
  assert.equal(saved.safetyBackupId, safety.id)
  assert.deepEqual(events.splice(0), ['inspect', 'confirm', 'preserve', 'inspect', 'record', 'restore'])
  await assert.rejects(restoreRollbackSnapshot({ ...options, operation: saved }), /verification/u)
  assert.deepEqual(events, [])
})
