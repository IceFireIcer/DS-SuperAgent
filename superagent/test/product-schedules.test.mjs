import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, NativeSessions } from '../dist/index.js'
import { ExecutionPauses } from '../dist/execution-pauses.js'
import { authorizedScheduleEvent, ProductSchedules } from '../dist/product-schedules.js'
import { SourceEvents } from '../dist/source-events.js'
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
  return { instance, engine, schedule, view, save, prepared, routed, storage }
}

test('background and all pauses preserve the original due time until both are lifted', async t => {
  const { instance, engine, schedule, view, save, prepared, storage } = await fixture(t)
  await save('prepare', 1)
  const pauses = new ExecutionPauses(storage, instance.instanceId)
  const change = (scope, paused) => pauses.dispatch('execution-pause-set', { ...instance, commandId: `${scope}-${paused}`,
    scope, paused, expectedRevision: paused ? 0 : 1 })
  await change('background', true)
  await change('all', true)
  await engine.tickSchedules(schedule.nextAt)
  await change('all', false)
  await engine.tickSchedules(schedule.nextAt)
  assert.equal((await view()).nextAt, schedule.nextAt)
  assert.deepEqual((await view()).occurrences, [])
  assert.deepEqual(prepared, [])
  await change('background', false)
  await engine.tickSchedules(schedule.nextAt)
  await engine.tickSchedules(schedule.nextAt)
  assert.equal(prepared.length, 1)
  assert.deepEqual((await view()).occurrences.map(row => [row.dueAt, row.attempts]), [[schedule.nextAt, 1]])
})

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

async function clock(t, deliver) {
  const directory = await mkdtemp(join(tmpdir(), 'wo13-clock-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const instanceId = 'local'
  const pauses = new ExecutionPauses(storage, instanceId)
  const change = (scope, paused, targetId) => pauses.dispatch('execution-pause-set', { instanceId,
    scope, paused, commandId: `${scope}-${paused}`, expectedRevision: paused ? 0 : 1, ...(targetId ? { targetId } : {}) })
  const open = () => new ProductSchedules(storage, instanceId, 'owner', async () => {}, deliver, () => 10_000)
  const create = (commandId, target, family) => open().create({ instanceId, commandId, title: commandId, text: 'Check.',
    timezone: 'UTC', when: { kind: 'at', at: 20_000 }, target }, family)
  const tick = () => open().tick(20_000)
  const read = (rule, family) => open().get({ instanceId, ruleId: rule.ruleId }, family)
  return { storage, instanceId, change, create, tick, read }
}

test('a project pause holds a work schedule, and a work pause holds retries after a scheduler restart', async t => {
  const sent = []
  const { storage, instanceId, change, create, tick, read } = await clock(t, async rule => {
    sent.push(rule.title)
    if (rule.title === 'work' && sent.length === 2) throw new Error('Temporary failure')
    return { status: 'accepted' }
  })
  await storage.transaction(instanceId, async tx => {
    await tx.insert('workspace-registry', 'project-a', { id: 'project-a', name: 'Project A', environmentIds: [] })
    await tx.insert('ticket', 'ticket', { id: 'ticket', state: 'open', triggerId: 'trigger' })
    await tx.insert('trigger', 'trigger', { workspace: { projectId: 'project-a' }, source: { kind: 'desktop' } })
    await tx.insert('work-item', 'item', { id: 'item', workBriefId: 'brief', goal: 'Check.' })
    await tx.insert('work-ticket', 'ticket', { ticketId: 'ticket', workBriefId: 'brief', workItemId: 'item' })
  })
  const rule = await create('work', { kind: 'work', ticketId: 'ticket', workItemId: 'item' })
  await create('unrelated', { kind: 'main' })
  await change('project', true, 'project-a')
  await tick()
  assert.deepEqual(sent, ['unrelated'])
  assert.equal((await read(rule)).nextAt, 20_000)
  await change('project', false, 'project-a')
  await tick()
  await change('work', true, 'item')
  await tick()
  assert.deepEqual(sent, ['unrelated', 'work'])
  assert.equal((await read(rule)).occurrences[0].attempts, 1)
  await change('work', false, 'item')
  await tick()
  assert.deepEqual(sent, ['unrelated', 'work', 'work'])
  assert.equal((await read(rule)).occurrences[0].status, 'accepted')
})

test('a pause between task claim and source admission rolls back the event, preserving the attempt budget', async t => {
  let deliveries = 0
  const { storage, instanceId, change, create, tick, read } = await clock(t, async (rule, occurrence) => {
    deliveries++
    if (deliveries === 1) await change('background', true)
    const threadId = `schedule:${rule.ruleId}`
    const source = new SourceEvents(storage, instanceId, { kind: 'schedule', sourceInstanceId: threadId,
      actorId: 'schedule', allowedActorIds: ['schedule'], allowedThreadIds: [threadId], versionOrder: 'sequence' })
    const result = await source.receive({ commandId: `source-${occurrence.dueAt}`, threadId, objectId: `occurrence:${occurrence.dueAt}`,
      version: String(occurrence.dueAt), type: 'created', authorId: 'schedule', authorKind: 'system', addressing: 'direct', text: rule.text },
    async (tx, event) => { await authorizedScheduleEvent(tx, event, 'owner', 'main') })
    return { status: 'accepted', eventId: result.eventId }
  })
  const task = await create('task', { kind: 'main' }, 'task')
  await tick()
  await tick()
  const pending = (await read(task, 'task')).occurrences[0]
  assert.equal(deliveries, 1)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.reason, 'EXECUTION_PAUSED')
  assert.equal(pending.leaseUntil, undefined)
  assert.equal(pending.attempts, 0)
  assert.deepEqual(await storage.transaction(instanceId, tx => tx.list('source-event', 10)), [])
  await change('background', false)
  await tick()
  await tick()
  const [accepted] = (await read(task, 'task')).occurrences
  assert.equal(deliveries, 2)
  assert.equal(accepted.attempts, 1)
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.reason, undefined)
  assert.ok(accepted.eventId)
  assert.equal((await storage.transaction(instanceId, tx => tx.list('source-event', 10))).length, 1)
})
