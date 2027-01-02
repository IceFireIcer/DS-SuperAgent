import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dataCompatibility, compareDataCompatibility } from '../src/desktop-compatibility.mjs'

const runtime = [['dist/index.js', 'export const engine = 1'], ['dist/storage.js', 'export const database = 2']]
const dependencies = { '@deepseek-ai/dsh': '0.3.0-rc.1', '@deepseek-ai/dsh-session-store': '0.3.0-rc.1' }
const manifest = { dependencies, peerDependencies: {}, name: 'ds-superagent' }
const live = { schema: 2, records: 7, unresolved: 0, sessionsReadable: true, storage: 'jsonl' }

test('the same shipped runtime and DSH dependencies share a data contract across desktop versions', () => {
  const current = dataCompatibility({ files: runtime, manifest, dshVersion: '0.3.0-rc.1', sessionVersion: 4 })
  const target = dataCompatibility({ files: [...runtime].reverse(), manifest: { ...manifest, version: '0.9.0' },
    dshVersion: '0.3.0-rc.1', sessionVersion: 4 })
  assert.deepEqual(target, current)
  assert.equal(compareDataCompatibility({ current, target, data: live }).state, 'compatible')
  assert.equal(compareDataCompatibility({ current, target, data: { ...live, schema: 99 } }).state, 'incompatible')
  assert.equal(compareDataCompatibility({ current, target, data: { ...live, sessionsReadable: false } }).state, 'incompatible')
  assert.equal(compareDataCompatibility({ current, target, data: { ...live, storage: 'sqlite' } }).state, 'incompatible')
})

test('missing declarations, altered runtime or DSH versions never infer backward compatibility', () => {
  const current = dataCompatibility({ files: runtime, manifest, dshVersion: '0.3.0-rc.1', sessionVersion: 4 })
  for (const target of [undefined, { ...current, dshVersion: '0.3.0-rc.0' },
    { ...current, runtimeSha256: '0'.repeat(64) }, { ...current, storage: 'external' }]) {
    assert.equal(compareDataCompatibility({ current, target, data: live }).state, 'unknown')
  }
  assert.equal(compareDataCompatibility({ current, target: current, data: { ...live, unresolved: 1 } }).state, 'backup-required')
  assert.equal(compareDataCompatibility({ current, target: current, data: { ...live, sessionsReadable: undefined } }).state, 'unknown')
  assert.throws(() => dataCompatibility({ files: [], manifest, dshVersion: '0.3.0-rc.1', sessionVersion: 4 }), /runtime/u)
})
