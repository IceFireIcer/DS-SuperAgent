import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { backgroundBudgetRecordKind } from '../dist/background-budget.js'
import { ExecutionPauses } from '../dist/execution-pauses.js'
import { NativeSessions } from '../dist/native-sessions.js'
import { SqliteStorage } from '../dist/storage.js'
import { UsageBudgets } from '../dist/usage-budgets.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

const instanceId = 'local'
const classification = { id: 'batch', stage: 'classification', evidence: ['Two candidates accepted for review.'],
  evaluationId: 'evaluation', nextStep: 'Review the two remaining candidates.' }
const preparation = { id: 'prepare', stage: 'preparation', evidence: ['The schedule fired.'],
  nextStep: 'Prepare the report.', runId: 'run' }
const request = (overrides = {}) => ({ requestId: randomUUID(), lane: 'background', purpose: 'classification',
  provider: 'mock', model: 'local', inputTokens: 30, outputTokens: 20, durationMs: 1000, ...overrides })
const allow = async () => true
const enqueue = async (tx, checkpoint) => tx.insert('eval-command', `resume:${checkpoint.id}:${checkpoint.revision}`,
  { stage: checkpoint.stage, nextStep: checkpoint.nextStep })

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), '.dsh-test-background-budget-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'), { busyTimeoutMs: 2000 })
  const clock = { at: Date.UTC(2026, 0, 31, 23, 59, 59) }
  const now = () => clock.at
  const budgets = new UsageBudgets(storage, instanceId, [], now)
  const save = (id, limits, options = {}) => budgets.dispatch('usage-budget-save', { instanceId,
    commandId: randomUUID(), id, expectedRevision: 0, level: 'background', period: 'day', limits, ...options })
  const queued = () => storage.transaction(instanceId, tx => tx.list('eval-command', 100))
  const rows = async () => (await budgets.list()).background
  t.after(async () => {
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  return { root, storage, budgets, background: budgets.background, save, queued, rows, clock, now }
}

test('queued native Router turns keep their own background budget and leave a direct turn available', async t => {
  const { root, budgets, background, save, rows } = await fixture(t)
  await save('background-calls', { calls: 1 })
  const native = await nativeContext(root, () => textResponse('Done.'))
  const sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  sessions.configureBudgets(budgets)
  const firstStarted = Promise.withResolvers()
  const releaseFirst = Promise.withResolvers()
  const run = (sessionId, onBeforeModel) => sessions.run({ sessionId, role: 'router', tools: [], text: 'Review the finding.', onBeforeModel })
  try {
    const first = background.run(classification, () => run('budget-router-first', () => {
      firstStarted.resolve()
      return releaseFirst.promise
    }))
    await Promise.race([firstStarted.promise, first])
    const direct = run('budget-router-direct')
    const second = background.run(preparation, () => run('budget-router-second'))
    const results = Promise.allSettled([first, direct, second])
    releaseFirst.resolve()
    const [finished, foreground, held] = await results
    assert.equal(finished.status, 'fulfilled')
    assert.equal(foreground.status, 'fulfilled')
    assert.equal(held.status, 'rejected')
    assert.equal(held.reason.code, 'USAGE_BUDGET_EXCEEDED')
    assert.deepEqual((await rows()).map(checkpoint => [checkpoint.id, checkpoint.stage, checkpoint.state]),
      [[preparation.id, 'preparation', 'waiting']])
  } finally {
    releaseFirst.resolve()
    await sessions.close()
    await native.fiber.dispose()
  }
})

test('near the protected ceiling, only one background call starts and concurrent foreground input still fits', async t => {
  const { budgets, background, save, rows, storage, now, queued } = await fixture(t)
  await save('shared', { calls: 11 }, { level: 'global', foregroundReserve: { calls: 1 } })
  for (let index = 0; index < 8; index++) await budgets.settle(await budgets.reserve(request()), undefined, 50)
  const check = await background.check(classification)
  assert.equal(check.state, 'downshift')
  assert.equal(check.maxConcurrent, 1)
  assert.equal(check.checkpoint.metric, 'calls')
  assert.equal((await background.check(classification)).checkpoint.revision, check.checkpoint.revision)
  const second = await storage.reconnect()
  try {
    const other = new UsageBudgets(second, instanceId, [], now)
    assert.equal((await other.list()).background[0].state, 'downshift')
    const results = await Promise.allSettled([
      background.run(classification, () => budgets.reserve(request())),
      other.background.run(preparation, () => other.reserve(request({ purpose: 'preparation' }))),
      budgets.reserve(request({ lane: 'foreground', purpose: 'conversation' })),
    ])
    assert.equal(results[2].status, 'fulfilled')
    const contenders = results.slice(0, 2)
    assert.equal(contenders.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(contenders.find(result => result.status === 'rejected').reason.code, 'USAGE_BUDGET_EXCEEDED')
    assert.equal((await rows()).find(item => item.state === 'waiting').reason, 'capacity')
    assert.equal(await background.resume(allow, enqueue), 0)
    await budgets.settle(contenders.find(result => result.status === 'fulfilled').value, undefined, 25)
    await budgets.settle(results[2].value, undefined, 30)
    assert.equal(await background.resume(allow, enqueue), 1)
    assert.equal((await queued()).length, 1)
    assert.deepEqual(await rows(), [])
    const { budgets: [rule] } = await budgets.list()
    assert.equal(rule.used.calls, 10)
    assert.equal(rule.backgroundUsed.calls, 9)
  } finally { await second.close() }
})

test('the last fitting request saves progress before dispatch and its late usage cannot erase the next hold', async t => {
  const { budgets, background, save, rows, queued } = await fixture(t)
  await save('tokens', { tokens: 50 })
  assert.equal((await background.check(classification)).state, 'ready')
  const first = await background.run(classification, () => budgets.reserve(request()))
  const [near] = await rows()
  assert.equal(near.state, 'downshift')
  assert.equal(near.metric, 'tokens')
  const next = { ...classification, nextStep: 'Classify the last candidate.' }
  await assert.rejects(background.run(next, () => budgets.reserve(request({ inputTokens: 10 }))), { code: 'USAGE_BUDGET_EXCEEDED' })
  const [waiting] = await rows()
  assert.equal(waiting.state, 'waiting')
  assert.ok(waiting.revision > near.revision)
  assert.equal(await background.resume(allow, enqueue), 0)
  const actual = { calls: 1, reportedCalls: 1, inputTokens: 12, outputTokens: 8, cacheReadTokens: 0,
    cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 20 }
  await budgets.settle(first, actual, 50)
  await budgets.settle(first, actual, 50)
  assert.deepEqual(await rows(), [waiting])
  assert.equal((await budgets.list()).budgets[0].used.tokens, 20)
  assert.equal(await background.resume(allow, enqueue), 1)
  assert.deepEqual(await queued(), [{ stage: next.stage, nextStep: next.nextStep }])
})

test('exact denied estimates survive restart, partial top-ups and duplicate wakes with one durable enqueue', async t => {
  const { budgets, background, save, storage, now, rows, queued } = await fixture(t)
  const scoped = { level: 'purpose', targetId: 'classification' }
  await save('classifier', { tokens: 40 }, scoped)
  const task = { ...classification, evaluationId: JSON.stringify(['github', 's'.repeat(300), 't'.repeat(300)]),
    evidence: ['token=private-value', 'Two candidates.'], text: 'private source body' }
  await assert.rejects(background.run(task, () => budgets.reserve(request())), { code: 'USAGE_BUDGET_EXCEEDED' })
  const [saved] = await rows()
  assert.equal(saved.reason, 'limit')
  assert.equal(saved.metric, 'tokens')
  assert.equal(saved.nextStep, task.nextStep)
  assert.deepEqual(saved.evidence, ['token=[redacted]', 'Two candidates.'])
  assert.doesNotMatch(JSON.stringify(saved), /private|provider|inputTokens|estimate/u)
  assert.equal((await budgets.list()).pending, 0)
  assert.equal((await background.check(preparation)).state, 'ready')
  assert.equal((await background.check(task)).checkpoint.revision, saved.revision)
  await save('classifier', { tokens: 49 }, { ...scoped, expectedRevision: 1 })
  assert.equal(await background.resume(allow, enqueue), 0)
  await save('classifier', { tokens: 50 }, { ...scoped, expectedRevision: 2 })
  assert.equal((await background.check(task)).state, 'waiting')
  const second = await storage.reconnect()
  try {
    const recovered = new UsageBudgets(second, instanceId, [], now).background
    const validate = async (tx, checkpoint) => {
      assert.equal(tx.instanceId, instanceId)
      assert.equal(checkpoint.evaluationId, task.evaluationId)
      assert.equal(checkpoint.estimate.inputTokens, 30)
      assert.equal(checkpoint.estimate.outputTokens, 20)
      assert.equal(Object.hasOwn(checkpoint, 'text'), false)
      return true
    }
    const attempts = await Promise.all([background.resume(validate, enqueue), recovered.resume(validate, enqueue)])
    assert.deepEqual(attempts.toSorted(), [0, 1])
    assert.equal(await recovered.resume(validate, enqueue), 0)
    assert.deepEqual(await queued(), [{ stage: task.stage, nextStep: task.nextStep }])
    assert.equal((await recovered.check(task)).state, 'ready')
  } finally { await second.close() }
})

test('one failed queue transaction leaves its checkpoint and lets the other consumer wake', async t => {
  const { background, save, queued, rows } = await fixture(t)
  await save('calls', { calls: 0 })
  await background.check(classification)
  await background.check(preparation)
  await save('calls', { calls: 2 }, { expectedRevision: 1 })
  assert.equal(await background.resume(allow, async (tx, checkpoint) => {
    await enqueue(tx, checkpoint)
    if (checkpoint.stage === 'classification') throw new Error('queue unavailable')
  }), 1)
  assert.deepEqual((await rows()).map(item => item.stage), ['classification'])
  assert.deepEqual((await queued()).map(item => item.stage), ['preparation'])
  assert.equal(await background.resume(allow, enqueue), 1)
  assert.equal((await queued()).length, 2)
  assert.deepEqual(await rows(), [])
})

test('cooldown, the current source event and changed authorization are rechecked in the queue transaction', async t => {
  const { background, storage, clock, rows, queued } = await fixture(t)
  const source = { kind: 'schedule', sourceInstanceId: 'schedule:daily', actorId: 'owner' }
  const task = { ...preparation, sourceInstanceId: source.sourceInstanceId, eventIds: ['event'],
    ruleId: 'prepare-report', ruleRevision: 3, controlRevision: 2, cooldownUntil: clock.at + 250 }
  const rule = { id: task.ruleId, enabled: true, mode: 'prepare' }
  const rules = { revision: 3, rules: [rule] }
  const key = JSON.stringify([instanceId, source.kind, source.sourceInstanceId, 'thread', 'report'])
  await storage.transaction(instanceId, async tx => {
    await tx.insert('source-event', 'event', { id: 'event', instanceId, source, threadId: 'thread', objectId: 'report', type: 'created' })
    await tx.insert('source-object', key, { state: 'current', eventId: 'event' })
    await tx.insert('proactive-rule', 'proactive-rules', rules)
    await tx.insert('proactive-control', 'proactive-control', { revision: 2, paused: false })
    await tx.insert('operation-policy', 'policy:report', { decision: 'deny' })
    const check = await background.checkIn(tx, task)
    assert.equal(check.checkpoint.reason, 'cooldown')
    assert.equal(check.checkpoint.resetAt, task.cooldownUntil)
  })
  const validate = async tx => (await tx.get('operation-policy', 'policy:report')).decision === 'allow'
  assert.equal(await background.resume(allow, enqueue), 0)
  clock.at += 250
  assert.equal(await background.resume(validate, enqueue), 0)
  assert.equal((await rows())[0].reason, 'review')
  await storage.transaction(instanceId, async tx => {
    await tx.replace('operation-policy', 'policy:report', { decision: 'allow' })
    await tx.replace('proactive-rule', 'proactive-rules', { ...rules, revision: 4 })
  })
  assert.equal(await background.resume(validate, enqueue), 0)
  await storage.transaction(instanceId, tx => tx.replace('proactive-rule', 'proactive-rules', {
    ...rules, rules: [{ ...rule, enabled: false }],
  }))
  assert.equal(await background.resume(validate, enqueue), 0)
  await storage.transaction(instanceId, async tx => {
    await tx.replace('proactive-rule', 'proactive-rules', rules)
    await tx.replace('proactive-control', 'proactive-control', { revision: 3, paused: true })
  })
  assert.equal(await background.resume(validate, enqueue), 0)
  assert.equal((await rows())[0].reason, 'paused')
  await storage.transaction(instanceId, async tx => {
    await tx.replace('proactive-control', 'proactive-control', { revision: 2, paused: false })
    await tx.replace('source-object', key, { state: 'deleted', eventId: 'deleted' })
  })
  assert.equal(await background.resume(validate, enqueue), 0)
  assert.deepEqual(await queued(), [])
})

test('a daily reset retains project limits, layered pauses, manual stop and the accepted work direction', async t => {
  const { budgets, background, storage, save, rows, clock, queued } = await fixture(t)
  const task = { id: 'turn', stage: 'execution', ticketId: 'ticket', generation: 'g1',
    nextStep: 'Check the saved output.', evidence: ['Prepared the report.'] }
  const ticket = { id: task.ticketId, instanceId, state: 'open', directionVersion: 1, triggerId: 'trigger' }
  const pauses = new ExecutionPauses(storage, instanceId)
  const pause = paused => pauses.dispatch('execution-pause-set', { instanceId, commandId: randomUUID(),
    scope: 'project', targetId: 'project-a', paused, expectedRevision: paused ? 0 : 1 })
  await storage.transaction(instanceId, async tx => {
    await tx.insert('workspace-registry', 'project-a', { id: 'project-a', name: 'Project A', environmentIds: ['local'] })
    await tx.insert('ticket', task.ticketId, ticket)
    await tx.insert('trigger', 'trigger', { id: 'trigger', instanceId, workspace: { projectId: 'project-a' } })
    await tx.insert('assignment', task.ticketId, { ticketId: task.ticketId, generation: 'g1', state: 'running' })
  })
  await save('daily', { calls: 1 })
  await save('project', { calls: 1 }, { level: 'project', period: 'lifetime', targetId: 'project-a' })
  await budgets.settle(await budgets.reserve(request({ ticketId: task.ticketId })), undefined, 5)
  assert.equal((await background.check(task)).state, 'waiting')
  clock.at += 1000
  assert.equal(await background.resume(allow, enqueue), 0)
  assert.equal((await rows())[0].budgetId, 'project')
  assert.equal((await background.check({ ...preparation, projectId: 'project-b' })).state, 'ready')
  await save('project', { calls: 2 }, { level: 'project', period: 'lifetime', targetId: 'project-a', expectedRevision: 1 })
  await pause(true)
  assert.equal(await background.resume(allow, enqueue), 0)
  assert.equal((await rows())[0].reason, 'paused')
  await storage.transaction(instanceId, async tx => {
    await tx.insert('stop-head', JSON.stringify(['stop-head', task.ticketId]), { stopId: 'manual' })
    await tx.insert('stop-state', 'manual', { id: 'manual', ticketId: task.ticketId, state: 'stopped' })
  })
  await pause(false)
  assert.equal(await background.resume(allow, enqueue), 0)
  assert.equal((await rows())[0].reason, 'stopped')
  await storage.transaction(instanceId, async tx => {
    assert.equal((await tx.get('stop-state', 'manual')).resumedAt, undefined)
    await tx.replace('stop-state', 'manual', { id: 'manual', ticketId: task.ticketId, resumedAt: clock.at })
    await tx.replace('ticket', task.ticketId, { ...ticket, directionVersion: 2 })
  })
  assert.equal(await background.resume(allow, enqueue), 0)
  assert.equal((await rows())[0].reason, 'review')
  assert.deepEqual(await queued(), [])
})

test('a failed queue write rolls back the claim and a later exhaustion receives a new revision', async t => {
  const { background, storage, queued, clock, rows } = await fixture(t)
  const task = { ...preparation, cooldownUntil: clock.at + 1 }
  const first = await background.check(task)
  await assert.rejects(background.check({ ...task, projectId: 'another' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(storage.transaction('other', tx => background.checkIn(tx, task)), { code: 'SOURCE_NOT_AUTHORIZED' })
  clock.at++
  await assert.rejects(background.resume(allow, async (tx, item) => {
    await enqueue(tx, item)
    throw new Error('Queue interrupted')
  }), /Queue interrupted/u)
  assert.deepEqual(await queued(), [])
  assert.equal((await rows())[0].revision, first.checkpoint.revision)
  assert.equal(await background.resume(allow, enqueue), 1)
  const next = await background.check({ ...task, cooldownUntil: clock.at + 1 })
  assert.ok(next.checkpoint.revision > first.checkpoint.revision)
  clock.at++
  assert.equal(await background.resume(allow, enqueue), 1)
  assert.equal((await queued()).length, 2)
  assert.equal(await storage.transaction('other', async tx => (await tx.list(backgroundBudgetRecordKind, 10)).length), 0)
})
