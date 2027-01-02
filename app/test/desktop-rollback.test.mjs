import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDesktopRollback } from '../src/desktop-rollback.mjs'

const contract = { version: 1, runtimeSha256: '1'.repeat(64), dshVersion: '0.3.0-rc.1',
  businessSchemas: [1, 2], sessionVersion: 4, storage: 'jsonl' }
const target = { version: '1.8.1', filename: 'DS-SuperAgent-1.8.1-win-x64.exe', sha256: '2'.repeat(64),
  commit: '3'.repeat(40), dataCompatibility: contract }
const live = { schema: 2, unresolved: 0, storage: 'jsonl', sessionsReadable: true, baseline: 'data-1' }

test('rollback preflight confirms only the reviewed target and never snapshots unknown data contracts', async () => {
  let data = live
  let artifact = target
  let revision = 1
  let prompted = 0
  let snapshots = 0
  const service = createDesktopRollback({
    current: () => ({ version: '1.8.2', contract, revision }), readTarget: async () => artifact,
    readData: async () => data, confirm: async () => { prompted++; return true },
    prepare: async ({ baseline }) => { snapshots++; assert.equal(baseline, live.baseline); return { id: 'backup-a' } },
  })
  const report = await service.check('1.8.1')
  assert.equal(report.state, 'compatible')
  assert.equal(snapshots, 0)
  assert.equal((await service.prepare({ id: report.id, version: '1.8.0' })).state, 'stale')
  artifact = { ...target, dataCompatibility: undefined }
  const unknown = await service.check('1.8.1')
  assert.equal(unknown.state, 'unknown')
  await service.prepare({ id: unknown.id, version: unknown.version })
  assert.equal(prompted, 0)
  artifact = target
  const changed = await service.check('1.8.1')
  revision++
  assert.equal((await service.prepare({ id: changed.id, version: changed.version })).state, 'stale')
  assert.equal(snapshots, 0)
})

test('duplicate confirmations share one snapshot and cancellation keeps the prior recovery points', async () => {
  let confirmed = false
  let snapshots = 0
  let release
  const pending = new Promise(resolve => { release = resolve })
  const service = createDesktopRollback({
    current: () => ({ version: '1.8.2', contract, revision: 1 }), readTarget: async () => target,
    readData: async () => live, confirm: async () => { await pending; return confirmed },
    prepare: async () => { snapshots++; return { id: 'backup-a' } },
  })
  const report = await service.check('1.8.1')
  const request = { id: report.id, version: report.version }
  const canceled = service.prepare(request)
  release()
  assert.equal((await canceled).state, 'canceled')
  assert.equal(snapshots, 0)
  confirmed = true
  const fresh = await service.check('1.8.1')
  const next = { id: fresh.id, version: fresh.version }
  const first = service.prepare(next)
  const duplicate = service.prepare(next)
  assert.strictEqual(first, duplicate)
  assert.equal((await first).backup.id, 'backup-a')
  assert.equal((await service.prepare(next)).state, 'prepared')
  assert.equal(snapshots, 1)
})

