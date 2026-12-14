import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, NativeSessions } from '../dist/index.js'
import { ProductSchedules } from '../dist/product-schedules.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'wo19-schedule-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const native = await nativeContext(join(directory, 'sessions'), function* () { yield* textResponse('Recorded.') })
  const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const routed = [], prepared = []
  const instance = { instanceId: 'personal' }
  const engine = new Engine(storage, instance.instanceId, { sourceInstanceId: 'product-desktop', actorId: 'owner',
    allowedActorIds: ['owner'] }, {}, sessions, [], {}, {}, {}, {}, {}, {
    rootDirectory: join(directory, 'reviews'), pauseSourceInstanceId: 'product-desktop',
    prepare: async ({ candidate }) => {
      prepared.push(candidate.eventId)
      return { summary: 'Scheduled review.', evidence: candidate.text }
    },
    sourceAvailable: (sourceId, actorId) => sourceId.startsWith('schedule:') && actorId === 'schedule',
    authorizeAction: async (_tx, request) => assert.equal(request.action, 'establish-ticket'),
    authorizeWork: async (_tx, run, event) => {
      assert.equal(run.scheduleActorId, 'owner')
      assert.equal(event.source.kind, 'schedule')
    },
    onPrepared: async (tx, run) => {
      await tx.insert('proactive-work', run.id, { runId: run.id, eventId: run.eventId, status: 'routing' })
      routed.push(run.id)
    },
  })
  t.after(async () => {
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const schedule = await engine.createSchedule({ ...instance, commandId: 'nightly', title: 'Nightly review',
    text: 'Review CI results.', timezone: 'UTC', when: { kind: 'every', minutes: 1 }, target: { kind: 'proactive' } })
  const save = (mode, revision, enabled = true) => engine.updateProactiveRules({ commandId: `save-${revision}`,
    expectedRevision: revision, rules: [{ id: 'nightly', name: 'Review CI', mode, enabled,
      match: { sourceInstanceIds: [`schedule:${schedule.ruleId}`], actorKinds: ['system'], addressing: ['direct'] },
      budget: { maxRuns: 5, windowMs: 3600000 }, communication: 'silent', scope: 'Review in isolation.' }] })
  const view = () => engine.getSchedule({ ...instance, ruleId: schedule.ruleId })
  return { instance, engine, schedule, view, save, prepared, routed }
}

test('scheduled proactive rules use one occurrence and never fall back to Main', async t => {
  const { engine, schedule, view, save, prepared, routed } = await fixture(t)
  const due = schedule.nextAt
  await save('execute', 1, false)
  await engine.tickSchedules(due)
  assert.equal((await view()).occurrences[0].reason, 'NO_PROACTIVE_RULE')
  await save('observe', 2)
  await engine.tickSchedules(due + 60_000)
  assert.equal((await engine.listProactiveRuns())[0].state, 'observed')
  assert.deepEqual(prepared, [])
  await save('prepare', 3)
  await engine.tickSchedules(due + 120_000)
  assert.equal(prepared.length, 1)
  assert.deepEqual(routed, [])
  await save('execute', 4)
  await Promise.all([engine.tickSchedules(due + 180_000), engine.tickSchedules(due + 180_000)])
  await engine.tickSchedules(due + 180_000)
  const { occurrences } = await view()
  assert.equal(occurrences.length, 4)
  assert.equal(occurrences[3].attempts, 1)
  assert.deepEqual(occurrences[3].proactiveRunIds, routed)
  assert.equal(occurrences.every(item => !item.handoffId && !item.inputId), true)
  assert.equal(prepared.length, 2)
  assert.equal(routed.length, 1)
  const result = await engine.getProactiveRun(routed[0])
  assert.equal(result.authorization.kind, 'rule')
  assert.equal(result.eventId, occurrences[3].eventId)
  assert.equal((await engine.listTickets()).items.length, 0)
})

test('closing a schedule invalidates outstanding reviews across re-enable, pause and cancellation', async t => {
  const { instance, engine, schedule, view, save, routed } = await fixture(t)
  await save('prepare', 1)
  await engine.tickSchedules(schedule.nextAt)
  const approval = async index => {
    const occurrence = (await view()).occurrences[index]
    return engine.approveProactiveRun({ commandId: `approve-${index}`, runId: occurrence.proactiveRunIds[0], expectedRevision: 2 }, 'owner')
  }
  await engine.setScheduleSource({ ...instance, commandId: 'close', enabled: false })
  await assert.rejects(approval(0), { code: 'SOURCE_NOT_AUTHORIZED' })
  await engine.setScheduleSource({ ...instance, commandId: 'enable', enabled: true })
  await assert.rejects(approval(0), { code: 'SOURCE_NOT_AUTHORIZED' })
  await engine.tickSchedules(schedule.nextAt + 60_000)
  await engine.setProactivePaused({ commandId: 'pause', paused: true })
  await assert.rejects(approval(1), { code: 'PROACTIVE_PAUSED' })
  await engine.setProactivePaused({ commandId: 'resume', paused: false })
  await assert.rejects(approval(1), { code: 'PROACTIVE_PAUSED' })
  await engine.tickSchedules(schedule.nextAt + 120_000)
  await engine.cancelSchedule({ ...instance, ruleId: schedule.ruleId, commandId: 'cancel' })
  await assert.rejects(approval(2), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.deepEqual(routed, [])
})

test('overlapping schedule pollers claim a due occurrence once while the first callback waits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wo19-clock-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  let now = 10_000, calls = 0
  const open = () => new ProductSchedules(storage, 'private', 'owner', async () => {}, async () => {
    calls++
    entered.resolve()
    if (calls === 1) await release.promise
    return { status: 'accepted' }
  }, () => now)
  const first = open(), second = open()
  const schedule = await first.create({ instanceId: 'private', commandId: 'once', title: 'Check', text: 'Check.',
    timezone: 'UTC', when: { kind: 'at', at: 20_000 }, target: { kind: 'proactive' } })
  now = schedule.nextAt
  const active = first.tick()
  try {
    await entered.promise
    await second.tick()
    assert.equal(calls, 1)
  } finally { release.resolve(); await active }
  await open().tick()
  assert.equal(calls, 1)
})
