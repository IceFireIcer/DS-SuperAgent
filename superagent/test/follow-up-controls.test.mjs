import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ ProductSchedules }, { Proactive }] = await reviewSources('product-schedules', 'proactive')
const instanceId = 'local'

test('source pause keeps accepted work and revision checks prevent stale writes and duplicate deliveries', async () => {
  const storage = memoryStorage()
  const delivered = []
  const schedules = new ProductSchedules(storage, instanceId, 'owner', async () => {}, async (_, occurrence) => {
    delivered.push(occurrence.dueAt)
    return { status: 'accepted', ticketIds: ['ongoing'] }
  }, () => 10_000)
  const schedule = await schedules.create({ instanceId, commandId: 'daily', title: 'Daily', text: 'Check progress.',
    timezone: 'UTC', when: { kind: 'every', minutes: 1 }, target: { kind: 'main' } })
  const first = schedule.nextAt
  await schedules.tick(first)
  const pause = { instanceId, commandId: 'pause', enabled: false, expectedRevision: 0 }
  const next = first + 60_000
  await schedules.setSource(pause)
  await schedules.tick(next)
  assert.deepEqual(delivered, [first])
  assert.deepEqual(await schedules.sourceState({ instanceId }, 'task'), { enabled: true, revision: 0 })
  assert.deepEqual((await schedules.get({ instanceId, ruleId: schedule.ruleId })).occurrences[0].ticketIds, ['ongoing'])
  await assert.rejects(schedules.setSource({ ...pause, commandId: 'stale', enabled: true }), { code: 'CONFIG_REVISION_CONFLICT' })
  await schedules.setSource({ ...pause, commandId: 'resume', expectedRevision: 1, enabled: true })
  assert.deepEqual(await schedules.setSource(pause), { enabled: false })
  assert.deepEqual(await schedules.sourceState({ instanceId }), { enabled: true, revision: 2 })
  await assert.rejects(schedules.setSource({ ...pause, expectedRevision: 2 }), { code: 'IDENTITY_CONFLICT' })
  await Promise.all([schedules.tick(next), schedules.tick(next)])
  assert.deepEqual(delivered, [first, next])
})

test('single stop, pause, resume and replay keep independent preparation identities', async () => {
  const storage = memoryStorage()
  const proactive = new Proactive(storage, instanceId, { rootDirectory: process.cwd() })
  const first = { id: '["proactive-run","first"]:e1', state: 'running', instanceId, controlRevision: 1 }
  const second = { ...first, id: '["proactive-run","second"]:e2', state: 'budget-exhausted', budgetWait: { revision: 1 } }
  await storage.transaction(instanceId, async tx => {
    for (const run of [first, second]) await tx.insert('proactive-run', run.id, run)
  })
  const stop = { commandId: 'stop-first', runId: first.id, reason: 'Stopped by the user.' }
  assert.equal((await proactive.stop(stop)).state, 'stopped')
  assert.equal((await proactive.getRun(second.id)).state, 'budget-exhausted')
  assert.deepEqual(await proactive.control(), { paused: false, revision: 1 })
  const pause = { commandId: 'pause', paused: true, expectedRevision: 1 }
  await proactive.setPaused(pause)
  assert.equal((await proactive.getRun(second.id)).state, 'suppressed')
  await assert.rejects(proactive.setPaused({ ...pause, commandId: 'stale', paused: false }), { code: 'CONFIG_REVISION_CONFLICT' })
  await proactive.setPaused({ commandId: 'resume', paused: false, expectedRevision: 2 })
  const current = new AbortController()
  proactive.controllers.set('new', { controller: current, ruleRevision: 3, controlRevision: 3 })
  assert.deepEqual(await proactive.setPaused(pause), { paused: true, revision: 2 })
  assert.deepEqual(await proactive.control(), { paused: false, revision: 3 })
  assert.equal(current.signal.aborted, false)
  assert.equal((await proactive.stop(stop)).state, 'stopped')
  assert.equal((await proactive.getRun(second.id)).state, 'suppressed')
})
