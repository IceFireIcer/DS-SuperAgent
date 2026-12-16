import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Effects } from '../dist/effects.js'
import { ExecutionPauses } from '../dist/execution-pauses.js'
import { CoreError } from '../dist/model.js'
import { Proactive } from '../dist/proactive.js'
import { ProactiveWork } from '../dist/proactive-work.js'
import { productProactivePreparation } from '../dist/product-proactive.js'
import { scheduledOccurrenceKey } from '../dist/product-schedules.js'
import { SourceEvents } from '../dist/source-events.js'
import { SqliteStorage } from '../dist/storage.js'
import { UsageBudgets } from '../dist/usage-budgets.js'

const instanceId = 'local'
const sourceId = 'github:example/project'
const modelRequest = () => ({ requestId: randomUUID(), provider: 'mock', model: 'local', lane: 'foreground',
  purpose: 'conversation', inputTokens: 30, outputTokens: 20, durationMs: 1000 })

function resume(budgets, proactive) {
  return budgets.background.resume((tx, checkpoint) => proactive.revalidateBudgetIn(tx, checkpoint),
    (tx, checkpoint) => proactive.resumeBudgetIn(tx, checkpoint))
}

async function consume(proactive, item) {
  const [run] = await proactive.evaluate(item.candidate, item.ruleRevision, item.controlRevision)
  await proactive.completePending(item.id)
  return run
}

async function fixture(t, { schedule = false, mode = 'prepare', maxRuns = 1 } = {}) {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-proactive-budget-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'), { busyTimeoutMs: 2000 })
  const connections = [storage]
  const routers = []
  t.after(async () => {
    for (const router of routers) await router.close()
    for (const connection of connections) await connection.close()
    await rm(directory, { recursive: true, force: true })
  })
  const clock = { at: Date.UTC(2026, 0, 1, 23, 59, 59) }
  const now = () => clock.at
  const budgets = new UsageBudgets(storage, instanceId, [], now)
  const save = (targetId, limits, expectedRevision = 0) => budgets.dispatch('usage-budget-save', {
    commandId: randomUUID(), instanceId, id: targetId, level: 'purpose', period: 'day', targetId, expectedRevision, limits })
  const sourceInstanceId = schedule ? 'schedule:daily' : sourceId
  const actorId = schedule ? 'schedule' : 'receiver'
  const threadId = schedule ? sourceInstanceId : 'example/project#1'
  const events = new SourceEvents(storage, instanceId, { kind: schedule ? 'schedule' : 'github', sourceInstanceId,
    actorId, allowedActorIds: [actorId], allowedThreadIds: [threadId], versionOrder: 'sequence' })
  const rule = { id: 'review', name: 'Review failures', enabled: true, mode, communication: 'notify',
    match: { actorKinds: ['system', 'ci'], addressing: ['direct'], sourceInstanceIds: [sourceInstanceId], textPattern: 'failure' },
    budget: { maxRuns, maxConcurrent: 1, windowMs: 3600000, maxArtifactBytes: 1024 } }
  const access = { online: true, source: true, action: true }
  const options = { rootDirectory: join(directory, 'reviews'), now, pauseSourceInstanceId: 'product-desktop',
    sourceAvailable: () => access.online,
    authorizeWork: async () => { if (!access.source) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Source access changed.') },
    authorizeAction: async () => { if (!access.action) throw new CoreError('OPERATION_NOT_AUTHORIZED', 'Operation revoked.') } }
  await storage.transaction(instanceId, tx => new Proactive(storage, instanceId, options).setRules(tx, 1, [rule]))
  const receive = async (objectId = 'pr:1:ci:1', version = '1') => {
    const text = `Private failure details for ${objectId}`
    const input = { threadId, objectId, authorKind: schedule ? 'system' : 'ci', authorId: actorId, addressing: 'direct', text }
    const receipt = await events.receive({ ...input, commandId: randomUUID(), version, type: version === '1' ? 'created' : 'edited' })
    assert.equal(receipt.status, 'recorded')
    return { ...input, eventId: receipt.eventId, sourceInstanceId }
  }
  const reconnect = async () => {
    const other = await storage.reconnect()
    connections.push(other)
    return { storage: other, budgets: new UsageBudgets(other, instanceId, [], now) }
  }
  return { storage, budgets, save, clock, options, receive, reconnect, access, routers, rule }
}

test('scheduled preparation waits before creating a directory and resumes once on the desktop queue after restart', async t => {
  const { storage, budgets, save, options, receive, reconnect, clock, access } = await fixture(t, { schedule: true })
  const candidate = await receive('occurrence:1')
  const schedule = { instanceId, ruleId: 'daily', target: { kind: 'proactive' }, authorizedBy: 'owner',
    text: candidate.text, status: 'active' }
  const scheduleKey = JSON.stringify(['product-schedule', 'daily'])
  const calls = []
  const prepare = async request => {
    calls.push(request)
    return { summary: 'Review complete.' }
  }
  const original = new Proactive(storage, instanceId, { ...options, prepare, background: budgets.background })
  await save('preparation', { calls: 0 })
  await storage.transaction(instanceId, async tx => {
    await tx.insert('product-schedule', scheduleKey, schedule)
    await tx.insert('product-schedule-occurrence', scheduledOccurrenceKey('daily', 1), { ruleId: 'daily', dueAt: 1,
      status: 'accepted', eventId: candidate.eventId, sourceRevision: 0 })
    await original.enqueueScheduled(tx, await tx.get('source-event', candidate.eventId), 'owner')
  })
  const [initial] = await original.pending('product-desktop')
  const [waiting] = await original.evaluate(initial.candidate, initial.ruleRevision, initial.controlRevision)
  assert.equal(waiting.state, 'budget-exhausted')
  assert.equal(waiting.directoryIdentity, undefined)
  assert.equal(calls.length, 0)
  const [checkpoint] = (await budgets.list()).background
  assert.equal(checkpoint.stage, 'preparation')
  assert.equal(checkpoint.reason, 'limit')
  assert.doesNotMatch(JSON.stringify(checkpoint), /Private failure details/u)
  const replacement = await reconnect()
  const next = new Proactive(replacement.storage, instanceId, { ...options, prepare })
  next.configureBackground(replacement.budgets.background)
  assert.equal(await next.recoverInterrupted(), 0)
  await save('preparation', { calls: 2 }, 1)
  const pause = new ExecutionPauses(storage, instanceId)
  const toggle = (paused, expectedRevision) => pause.dispatch('execution-pause-set', { instanceId, commandId: randomUUID(),
    scope: 'background', paused, expectedRevision })
  await toggle(true, 0)
  assert.equal(await resume(budgets, original), 0)
  assert.equal((await budgets.list()).background[0].reason, 'paused')
  await toggle(false, 1)
  access.online = false
  assert.equal(await resume(budgets, original), 0)
  access.online = true
  await storage.transaction(instanceId, tx => tx.replace('product-schedule', scheduleKey, { ...schedule, status: 'cancelled' }))
  assert.equal(await resume(budgets, original), 0)
  await storage.transaction(instanceId, tx => tx.replace('product-schedule', scheduleKey, schedule))
  clock.at += 1000
  const results = await Promise.all([resume(budgets, original), resume(replacement.budgets, next)])
  assert.deepEqual(results.toSorted(), [0, 1])
  await original.completePending(initial.id)
  assert.equal((await original.evaluate(initial.candidate))[0].state, 'budget-exhausted')
  assert.deepEqual(await next.pending(candidate.sourceInstanceId), [])
  const queued = await next.pending('product-desktop')
  assert.equal(queued.length, 1)
  assert.notEqual(queued[0].id, initial.id)
  const done = await consume(next, queued[0])
  assert.equal(done.state, 'prepared')
  assert.equal(done.id, waiting.id)
  assert.equal(done.budgetSnapshot.usedRuns, 1)
  assert.equal(calls[0].candidate.scheduleActorId, 'owner')
  await consume(next, queued[0])
  assert.equal(calls.length, 1)
  assert.equal(await resume(budgets, original), 0)
  assert.deepEqual((await budgets.list()).background, [])
})

test('discarding a claimed preparation releases its rule slot and prevents a stale queue item from running', async t => {
  const { storage, budgets, save, options, receive } = await fixture(t, { maxRuns: 2 })
  const calls = []
  const proactive = new Proactive(storage, instanceId, { ...options, background: budgets.background,
    prepare: async ({ candidate }) => {
      calls.push(candidate.eventId)
      return { summary: 'Review complete.' }
    } })
  await save('preparation', { calls: 0 })
  const [waiting] = await proactive.evaluate(await receive())
  await save('preparation', { calls: 2 }, 1)
  assert.equal(await resume(budgets, proactive), 1)
  const [claimed] = await proactive.pending(sourceId)
  await proactive.discardPending(sourceId)
  assert.deepEqual(await proactive.pending(sourceId), [])

  const following = await receive('pr:1:ci:2')
  const [prepared] = await proactive.evaluate(following)
  assert.equal(prepared.state, 'prepared')
  const discarded = await consume(proactive, claimed)
  assert.equal(discarded.id, waiting.id)
  assert.equal(discarded.state, 'stopped')
  assert.equal(discarded.reason, 'SOURCE_STOPPED')
  assert.deepEqual(calls, [following.eventId])
  assert.equal(await resume(budgets, proactive), 0)
})

test('a denied preparation keeps its files, remaining steps and sealed result across two quota resets', async t => {
  const { storage, budgets, save, options, receive, clock } = await fixture(t)
  const candidate = await receive()
  await save('preparation', { calls: 1 })
  const turns = []
  const signal = new AbortController().signal
  let proactive
  const owner = { getRoleConfig: async () => ({ roles: { worker: { model: { provider: 'mock' } } } }),
    assertProactiveRunCurrent: (...args) => proactive.assertCurrent(...args) }
  const sessions = { readUsage: async () => ({ calls: turns.length }), run: async request => {
    const task = budgets.background.current
    assert.equal(task.stage, 'preparation')
    assert.equal(task.purpose, 'preparation')
    assert.equal(task.sourceInstanceId, sourceId)
    assert.deepEqual(task.eventIds, [candidate.eventId])
    assert.deepEqual(request.usageScope, { lane: 'background', purpose: 'preparation' })
    turns.push(request)
    await request.onBeforeModel()
    const hold = await budgets.reserve(modelRequest())
    const invoke = (name, args) => request.tools.find(tool => tool.name === name).execute(args, signal)
    if (turns.length === 1) await invoke('write_file', { path: 'review.md', text: 'x'.repeat(900) })
    else {
      assert.equal((await readFile(join(request.cwd, 'review.md'), 'utf8')).length, 900)
      await assert.rejects(invoke('write_file', { path: 'extra.md', text: 'x'.repeat(125) }), { code: 'ARTIFACT_BUDGET' })
      await invoke('submit_preparation', { summary: 'Saved review.', evidence: 'Review file.', paths: '["review.md"]' })
    }
    await budgets.settle(hold, undefined, 10)
    await request.revalidate()
    try { await budgets.reserve(modelRequest()) }
    catch (error) { throw Object.assign(error, { stepCount: 2 }) }
    assert.fail('The follow-up should have been rejected before dispatch.')
  } }
  const prepare = productProactivePreparation({ instanceId, actorId: 'owner', sessions, engineForSource: () => owner })
  const start = () => new Proactive(storage, instanceId, { ...options, background: budgets.background, prepare })
  proactive = start()
  const [first] = await proactive.evaluate(candidate)
  assert.equal(first.state, 'budget-exhausted')
  assert.equal(first.modelSteps, 1)
  assert.equal(first.writtenBytes, 900)
  assert.match((await budgets.list()).background[0].evidence.join(' '), /900 bytes/u)
  assert.equal(await resume(budgets, proactive), 0)
  assert.equal((await budgets.list()).budgets[0].backgroundUsed.calls, 1)
  proactive = start()
  clock.at += 1000
  assert.equal(await resume(budgets, proactive), 1)
  const second = await consume(proactive, (await proactive.pending(sourceId))[0])
  assert.equal(second.directoryIdentity, first.directoryIdentity)
  assert.equal(second.state, 'budget-exhausted')
  assert.equal(second.modelSteps, 2)
  assert.equal(turns[1].sessionId, turns[0].sessionId)
  assert.deepEqual(turns.map(turn => turn.stepBudget), [8, 7])
  assert.match((await budgets.list()).background[0].nextStep, /Verify the saved review/u)
  clock.at += 86_400_000
  assert.equal(await resume(budgets, proactive), 1)
  const final = await consume(proactive, (await proactive.pending(sourceId))[0])
  assert.equal(final.id, first.id)
  assert.equal(final.state, 'prepared')
  assert.equal(final.summary, 'Saved review.')
  assert.equal(final.artifacts[0].bytes, 900)
  assert.equal(turns.length, 2)
  assert.equal((await proactive.recentNotices()).length, 1)
  assert.deepEqual((await budgets.list()).background, [])
})

test('manual stop, superseded events, revoked source access and rule edits override a replenished budget', async t => {
  const { storage, budgets, save, options, receive, access, rule } = await fixture(t, { maxRuns: 4 })
  const proactive = new Proactive(storage, instanceId, { ...options, background: budgets.background,
    prepare: async () => assert.fail('A held preparation reached the model.') })
  await save('preparation', { calls: 0 })
  const [stopped] = await proactive.evaluate(await receive('pr:1:ci:stop'))
  const [stale] = await proactive.evaluate(await receive('pr:1:ci:stale'))
  await proactive.evaluate(await receive('pr:1:ci:grant'))
  await proactive.stop({ commandId: randomUUID(), runId: stopped.id, reason: 'Stopped by operator.' })
  await receive(stale.objectId, '2')
  access.source = false
  await save('preparation', { calls: 10 }, 1)
  assert.equal(await resume(budgets, proactive), 0)
  access.source = true
  assert.equal(await resume(budgets, proactive), 1)
  const [queued] = await proactive.pending(sourceId)
  assert.equal(queued.candidate.objectId, 'pr:1:ci:grant')
  access.source = false
  assert.equal((await consume(proactive, queued)).state, 'suppressed')
  assert.equal((await proactive.getRun(stopped.id)).state, 'stopped')
  assert.equal((await proactive.getRun(stale.id)).state, 'budget-exhausted')
  access.source = true
  await save('preparation', { calls: 0 }, 2)
  const [oldRule] = await proactive.evaluate(await receive('pr:1:ci:revoked'))
  await storage.transaction(instanceId, tx => proactive.setRules(tx, 2, [{ ...rule, enabled: false }]))
  await save('preparation', { calls: 10 }, 3)
  assert.equal(await resume(budgets, proactive), 0)
  assert.equal((await proactive.getRun(oldRule.id)).reason, 'RULE_CHANGED')
  assert.deepEqual(await proactive.pending(sourceId), [])
})

test('a committed denial survives interruption before settlement and fences the old adapter callback', { timeout: 20000 }, async t => {
  const { storage, budgets, save, options, receive, reconnect } = await fixture(t)
  const candidate = await receive()
  await save('preparation', { tokens: 40 })
  const denied = Promise.withResolvers()
  const releaseOld = Promise.withResolvers()
  const resumed = Promise.withResolvers()
  const releaseNew = Promise.withResolvers()
  const original = new Proactive(storage, instanceId, { ...options, background: budgets.background, prepare: async () => {
    await assert.rejects(budgets.reserve(modelRequest()), { code: 'USAGE_BUDGET_EXCEEDED' })
    denied.resolve()
    await releaseOld.promise
    return { summary: 'Late result.' }
  } })
  const initial = original.evaluate(candidate)
  await denied.promise
  const replacement = await reconnect()
  const next = new Proactive(replacement.storage, instanceId, { ...options, background: replacement.budgets.background,
    prepare: async () => {
      resumed.resolve()
      await releaseNew.promise
      return { summary: 'Current result.' }
    } })
  assert.equal(await next.recoverInterrupted(), 1)
  assert.equal(await next.recoverInterrupted(), 0)
  await save('preparation', { tokens: 100 }, 1)
  assert.equal(await resume(replacement.budgets, next), 1)
  const [item] = await next.pending(sourceId)
  const current = consume(next, item)
  await resumed.promise
  releaseOld.resolve()
  const [late] = await initial
  assert.equal(late.state, 'running')
  assert.equal((await next.recentNotices()).length, 0)
  releaseNew.resolve()
  assert.equal((await current).summary, 'Current result.')
  assert.deepEqual((await next.recentNotices()).map(run => run.summary), ['Current result.'])
})

test('automatic routing rechecks approval and retries only the denied request after a persisted Router message', async t => {
  const { storage, budgets, save, options, receive, access, routers } = await fixture(t, { mode: 'execute' })
  await save('planning', { tokens: 40 })
  const effects = new Effects(storage, instanceId)
  const messages = new Set()
  let attempts = 0, dispatched = 0, prepared = 0
  const sessions = {
    readUsage: async () => ({ calls: dispatched }),
    hasMessage: async (_session, messageId) => ({ found: messages.has(messageId) }),
    run: async request => {
      attempts++
      assert.equal(request.role, 'router')
      assert.deepEqual(request.usageScope, { lane: 'background', purpose: 'planning' })
      assert.equal(budgets.background.current.stage, 'execution')
      assert.equal(budgets.background.current.purpose, 'planning')
      assert.equal(messages.has(request.messageId), false)
      messages.add(request.messageId)
      await request.onBeforeModel()
      await request.revalidate()
      const hold = await budgets.reserve(modelRequest())
      dispatched++
      await budgets.settle(hold, undefined, 10)
      return { stepCount: 1 }
    },
  }
  let router
  const proactive = new Proactive(storage, instanceId, { ...options, background: budgets.background,
    prepare: async () => { prepared++; return { summary: 'Review the failed check.', evidence: 'The check failed.' } },
    onPrepared: (tx, run) => router.enqueue(tx, run) })
  const engine = { effects, registerProactiveEnvironment: async () => {}, recordProactiveRouterUse: async () => {},
    getRoleConfig: async () => ({ roles: { router: { model: { provider: 'mock' } } } }),
    assertProactiveWorkCurrent: runId => storage.transaction(instanceId, tx => proactive.assertPreparedIn(tx, runId)) }
  const start = () => {
    const work = new ProactiveWork(storage, instanceId, engine, sessions, 'owner', budgets.background)
    routers.push(work)
    return work
  }
  router = start()
  const [run] = await proactive.evaluate(await receive())
  assert.equal(run.authorization.kind, 'rule')
  const route = () => router.route(run.id, new AbortController().signal)
  await route()
  const [checkpoint] = (await budgets.list()).background
  assert.equal(checkpoint.stage, 'execution')
  assert.equal(checkpoint.metric, 'tokens')
  assert.equal(checkpoint.reason, 'limit')
  assert.equal((await router.view(run)).waitingRevision, checkpoint.revision)
  assert.equal((await router.view(run)).status, 'routing')
  assert.equal(dispatched, 0)
  await router.close()
  routers.pop()
  router = start()
  await router.recover()
  await route()
  assert.equal(attempts, 1)
  await save('planning', { tokens: 49 }, 1)
  assert.equal(await resume(budgets, proactive), 0)
  await save('planning', { tokens: 50 }, 2)
  access.action = false
  assert.equal(await resume(budgets, proactive), 0)
  assert.equal((await budgets.list()).background[0].reason, 'review')
  access.action = true
  assert.equal(await resume(budgets, proactive), 1)
  assert.equal(await resume(budgets, proactive), 0)
  const notices = (await effects.list()).items.filter(effect => effect.payload.runId === run.id)
  assert.equal(notices.length, 2)
  assert.equal(new Set(notices.map(effect => effect.key)).size, 2)
  await Promise.all([route(), route()])
  await route()
  assert.equal((await router.view(run)).status, 'declined')
  assert.equal(prepared, 1)
  assert.equal(attempts, 2)
  assert.equal(dispatched, 1)
  assert.equal(messages.size, 2)
  assert.equal((await budgets.list()).budgets[0].backgroundUsed.calls, 1)
  assert.deepEqual((await budgets.list()).background, [])
})

test('an established Ticket survives a denied Router acknowledgement and is rebound after restart', async t => {
  const { storage, budgets, save, options, receive, routers } = await fixture(t, { mode: 'execute' })
  await save('planning', { calls: 1 })
  const effects = new Effects(storage, instanceId)
  const ticketId = 'existing-ticket'
  const bindings = []
  let turns = 0, admissions = 0, router
  const proactive = new Proactive(storage, instanceId, { ...options, background: budgets.background,
    prepare: async () => ({ summary: 'Review complete.' }), onPrepared: (tx, run) => router.enqueue(tx, run) })
  const engine = {
    effects,
    registerProactiveEnvironment: async () => {},
    recordProactiveRouterUse: async () => {},
    getRoleConfig: async () => ({ roles: { router: { model: { provider: 'mock' } } } }),
    assertProactiveWorkCurrent: runId => storage.transaction(instanceId, tx => proactive.assertPreparedIn(tx, runId)),
    getProactiveRun: runId => proactive.getRun(runId),
    getTicket: async id => {
      assert.equal(id, ticketId)
      return { ticket: { state: 'open' }, intent: { state: 'pending' } }
    },
    admitProactiveWork: runId => storage.transaction(instanceId, async tx => {
      admissions++
      const record = await tx.get('proactive-work', runId)
      assert.equal(record.status, 'routing')
      await tx.replace('proactive-work', runId, { ...record, status: 'accepted', ticketId })
      await tx.insert('proactive-work-source', record.eventId, { runId, ticketId })
      return { ticketId }
    }),
    retryExecutionTarget: async request => { bindings.push(request) },
  }
  const signal = new AbortController().signal
  const sessions = {
    hasMessage: async () => ({ found: false }),
    run: async request => {
      turns++
      await request.onBeforeModel()
      await request.revalidate()
      const hold = await budgets.reserve(modelRequest())
      await budgets.settle(hold, undefined, 10)
      const establish = request.tools.find(tool => tool.name === 'establish_proactive_ticket')
      assert.equal(JSON.parse(await establish.execute({}, signal)).ticketId, ticketId)
      await request.revalidate()
      try { await budgets.reserve(modelRequest()) }
      catch (error) { throw Object.assign(error, { stepCount: 2 }) }
      assert.fail('The acknowledgement should have been denied before dispatch.')
    },
  }
  const start = () => {
    const work = new ProactiveWork(storage, instanceId, engine, sessions, 'owner', budgets.background)
    routers.push(work)
    return work
  }
  router = start()
  const [run] = await proactive.evaluate(await receive())
  await router.route(run.id, signal)
  const [checkpoint] = (await budgets.list()).background
  assert.equal(checkpoint.stage, 'execution')
  assert.match(checkpoint.nextStep, /existing Ticket receipt/u)
  const receipt = () => storage.transaction(instanceId, tx => tx.get('proactive-work', run.id))
  assert.equal((await receipt()).routerSteps, 1)
  await router.close()
  routers.pop()
  router = start()
  await router.recover()
  await save('planning', { calls: 2 }, 1)
  assert.equal(await resume(budgets, proactive), 1)
  assert.equal(await resume(budgets, proactive), 0)

  const notices = (await effects.list()).items.filter(effect => effect.payload.runId === run.id)
  assert.equal(notices.length, 1)
  await router.route(run.id, signal)
  assert.deepEqual(bindings, Array(2).fill({ commandId: `proactive-bind:${run.id}`, ticketId }))
  assert.equal((await receipt()).ticketId, ticketId)
  assert.equal(admissions, 1)
  assert.equal(turns, 1)
  assert.deepEqual((await budgets.list()).background, [])
})
