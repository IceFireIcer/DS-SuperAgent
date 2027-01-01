import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ NativeSessions }, { mountSessionPersistence }, { NativeWorkerNode }, { workerNodeSessionId, workerNodeRun }] =
  await reviewSources('native-sessions', 'session-persistence', 'worker-node-runtime', 'worker-node-protocol')
const [{ ProductUsage }] = await reviewSources('product-usage')
const identity = { instanceId: 'worker-lab', actorId: 'operator', environmentId: 'remote', deviceId: 'node-a',
  deviceIncarnation: 'device-generation', pairingId: 'pairing-1', root: process.cwd(), rootFingerprint: 'root-a' }
const run = { ...identity, ticketId: 'ticket', assignmentId: 'assignment', generation: 'generation-a', hostEpoch: '9',
  sessionId: 'host-logical-session', runId: 'turn-1' }
const model = { provider: 'mock', model: 'agent-on-node' }
const usage = { inputTokens: 5, outputTokens: 2, totalTokens: 7 }

async function fixture(t, respond, options = {}) {
  const storage = memoryStorage()
  const log = memoryStorage()
  const calls = []
  const context = await nativeContext(undefined, function* (input) {
    calls.push(input)
    yield* respond(input, calls.length)
  }, { persistence: ctx => mountSessionPersistence(ctx, log, 'node-log') })
  const sessions = new NativeSessions(context, { router: { provider: 'mock', model: 'forbidden-router' }, worker: model, timeoutMs: 5000 })
  const runtime = new NativeWorkerNode(sessions, storage, identity, options)
  t.after(async () => { await runtime.close(); await sessions.close(); await context.fiber.dispose() })
  const { endpoint } = await runtime.status()
  const request = { ...run, endpoint, text: 'Inspect the selected file.', tools: [],
    profile: { name: 'Reviewer', model, modelSource: 'custom', instructions: '', skills: [] } }
  return { runtime, storage, sessions, request, calls }
}

async function next(runtime, request = run) {
  for (let i = 0; i < 500; i++) {
    const snapshot = await runtime.poll(request)
    if (snapshot.event || snapshot.state !== 'running') return snapshot
    await delay(3)
  }
  assert.fail('The Worker did not publish its next event.')
}

function answer(runtime, snapshot, value) {
  return runtime.reply({ ...workerNodeRun(snapshot), eventId: snapshot.event.id, ...(value === undefined ? {} : { value }) })
}

async function drive(runtime, request = run, handle = () => undefined) {
  const events = []
  for (let i = 0; i < 50; i++) {
    const snapshot = await next(runtime, request)
    if (!snapshot.event) return { events, snapshot }
    events.push(snapshot.event)
    await answer(runtime, snapshot, await handle(snapshot.event))
  }
  assert.fail('The Worker did not settle within its event budget.')
}

test('a node runs a real DSH Worker with one Host tool, step directions, model admission and per-attempt usage', async t => {
  const { runtime, request, calls, sessions, storage } = await fixture(t, function* (input, count) {
    if (count === 1) yield* toolResponse('read_file', { path: 'review.txt' })
    else yield* textResponse('Checked content is local to the node.', usage)
  })
  const start = { ...request, stepInputs: true, messageId: 'first-input', tools: [{ name: 'read_file',
    description: 'Read one allowed file.', parameters: { path: { type: 'string' } } }] }
  const [first, replay] = await Promise.all([runtime.start(start), runtime.start(start)])
  assert.equal(first.startedAt, replay.startedAt)
  assert.equal(first.physicalSessionId, workerNodeSessionId(start))
  assert.equal(first.pid, process.pid)
  assert.deepEqual((await runtime.status()).capacity, { active: 1, max: 1 })
  let collected = false
  const { events, snapshot } = await drive(runtime, run, async event => {
    if (event.kind === 'reserve') return event.request.requestId
    if (event.kind === 'collect') {
      if (collected) return []
      collected = true
      return [{ id: 'extra-input', text: 'Compare with version B.' }]
    }
    if (event.kind === 'tool') {
      assert.deepEqual(event.args, { path: 'review.txt' })
      assert.deepEqual((await runtime.poll(run)).event, event)
      return 'Version B content.'
    }
  })
  assert.equal(snapshot.state, 'completed', JSON.stringify(snapshot.error))
  assert.equal(snapshot.result.stepCount, 2)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map(call => call.model), [model.model, model.model])
  assert.deepEqual(calls[0].tools.map(tool => tool.name), ['read_file'])
  assert.match(JSON.stringify(calls[0].messages), /Compare with version B/u)
  assert.match(JSON.stringify(calls[1].messages), /Version B content/u)
  assert.equal(events.filter(event => event.kind === 'tool').length, 1)
  assert.equal(events.filter(event => event.kind === 'persisted').length, 1)
  assert.equal(events.find(event => event.kind === 'requested').receipt.sessionId, run.sessionId)
  const attempts = events.filter(event => event.kind === 'reserve').map(event => event.request)
  assert.equal(attempts.length, 2)
  assert.equal(attempts.every(item => item.ticketId === run.ticketId && item.sessionId === run.sessionId && item.model === model.model), true)
  const ids = attempts.map(item => item.requestId)
  assert.deepEqual(events.filter(event => event.kind === 'before-model').map(event => event.requestId), ids)
  const settled = events.filter(event => event.kind === 'settle')
  assert.deepEqual(settled.map(event => event.requestId), ids)
  assert.equal(settled[0].usage, undefined)
  assert.equal(settled[1].usage.totalTokens, 7)
  assert.doesNotMatch(JSON.stringify(snapshot), /Version B|Checked content|review.txt|Inspect the selected|events/u)
  assert.equal((await runtime.status()).capacity.active, 0)
  const session = await sessions.readSessionEvents(snapshot.physicalSessionId)
  assert.equal(session.filter(event => event.type === 'assistant/message').length, 2)
  const restored = new NativeWorkerNode(sessions, storage, identity)
  t.after(() => restored.close())
  assert.deepEqual(await restored.start(start), snapshot)
  assert.equal(calls.length, 2)
  await assert.rejects(restored.start({ ...start, text: 'Change the accepted input.' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(restored.start({ ...start, runId: 'replay' }), { code: 'IDENTITY_CONFLICT' })
})

test('a takeover fences the old Host, reuses the pending tool event and accepts identical reply retries once', async t => {
  const { runtime, request, calls } = await fixture(t, function* (input, count) {
    if (count === 1) yield* toolResponse('review', {})
    else yield* textResponse('Done.', usage)
  })
  await runtime.start({ ...request, tools: [{ name: 'review', description: 'Review the evidence.', parameters: {} }] })
  let pending = await next(runtime)
  while (pending.event && pending.event.kind !== 'tool') {
    await answer(runtime, pending)
    pending = await next(runtime)
  }
  assert.equal(pending.event.kind, 'tool')
  const nextHost = { ...run, hostEpoch: '10' }
  assert.deepEqual((await runtime.poll(nextHost)).event, pending.event)
  await assert.rejects(runtime.stop(run), { code: 'STALE_HOST' })
  await assert.rejects(answer(runtime, pending, 'stale'), { code: 'STALE_HOST' })
  const reply = { ...nextHost, eventId: pending.event.id, value: 'Confirmed.' }
  await Promise.all([runtime.reply(reply), runtime.reply(reply)])
  await assert.rejects(runtime.reply({ ...reply, value: 'Changed.' }), { code: 'IDENTITY_CONFLICT' })
  assert.equal((await drive(runtime, nextHost)).snapshot.state, 'completed')
  assert.equal(calls.length, 2)
  assert.match(JSON.stringify(calls[1].messages), /Confirmed/u)
  assert.doesNotMatch(JSON.stringify(calls), /stale|Changed/u)
})

test('route, identity, session ownership and capacity checks run before any model call', async t => {
  const { runtime, sessions, request, calls, storage } = await fixture(t, function* () { yield* textResponse('Unexpected.') })
  await assert.rejects(runtime.start({ ...request, actorId: 'other' }), { code: 'GRANT_DENIED' })
  await assert.rejects(runtime.start({ ...request, pairingId: 'other' }), { code: 'GRANT_DENIED' })
  await assert.rejects(runtime.start({ ...request, rootFingerprint: 'changed' }), { code: 'GRANT_DENIED' })
  await assert.rejects(runtime.start({ ...request, hostEpoch: '9.5' }), { code: 'STALE_HOST' })
  await assert.rejects(runtime.start({ ...request, endpoint: 'other' }), { code: 'CONTEXT_MODEL_CHANGED' })
  await assert.rejects(runtime.start({ ...request, cwd: 'other' }), { code: 'INVALID_INPUT' })
  await assert.rejects(runtime.start({ ...request, profile: { ...request.profile, model: { ...model, model: 'different' } } }),
    { code: 'CONTEXT_MODEL_CHANGED' })
  await runtime.start(request)
  const pending = await next(runtime)
  assert.equal(pending.event.kind, 'delivered')
  await assert.rejects(runtime.start({ ...request, runId: 'second' }), { code: 'WORKER_NODE_BUSY' })
  await assert.rejects(runtime.start({ ...request, runId: 'other', ticketId: 'other', sessionId: 'other' }), { code: 'WORKER_NODE_CAPACITY' })
  const restored = new NativeWorkerNode(sessions, storage, identity)
  assert.equal((await restored.poll(run)).state, 'unknown')
  assert.equal((await restored.start(request)).state, 'unknown')
  assert.equal((await restored.status()).capacity.active, 1)
  await restored.close()
  await runtime.stop(run)
  assert.equal((await next(runtime)).state, 'stopped')
  await assert.rejects(runtime.start({ ...request, runId: 'new', assignmentId: 'changed' }), { code: 'IDENTITY_CONFLICT' })
  assert.equal(calls.length, 0)
})

test('a pre-dispatch stop leaves an idempotent cancellation receipt and prevents provider dispatch', async t => {
  const { runtime, request, calls } = await fixture(t, function* () { yield* textResponse('Unexpected.') })
  await runtime.start(request)
  await answer(runtime, await next(runtime))
  const reserve = await next(runtime)
  assert.equal(reserve.event.kind, 'reserve')
  await answer(runtime, reserve)
  const admitted = await next(runtime)
  assert.equal(admitted.event.kind, 'before-model')
  await runtime.stop(run)
  const cancelled = await next(runtime)
  assert.equal(cancelled.event.kind, 'cancel')
  assert.equal(cancelled.event.requestId, reserve.event.request.requestId)
  await answer(runtime, cancelled)
  await answer(runtime, cancelled)
  assert.equal((await next(runtime)).state, 'stopped')
  assert.equal(calls.length, 0)
})

test('a denied budget and a rejected before-model decision are both fail-closed with distinct receipts', async t => {
  const { runtime, request, calls } = await fixture(t, function* () { yield* textResponse('Unexpected.') })
  await runtime.start(request)
  await answer(runtime, await next(runtime))
  const first = await next(runtime)
  assert.equal(first.event.kind, 'reserve')
  await runtime.reply({ ...run, eventId: first.event.id, error: { code: 'USAGE_BUDGET_EXCEEDED', message: 'Private billing detail.' } })
  const denied = await next(runtime)
  assert.equal(denied.state, 'failed')
  assert.equal(denied.error.code, 'USAGE_BUDGET_EXCEEDED')
  assert.doesNotMatch(JSON.stringify(denied), /Private billing detail/u)
  const second = { ...run, runId: 'turn-2' }
  await runtime.start({ ...request, ...second })
  await answer(runtime, await next(runtime, second))
  await answer(runtime, await next(runtime, second))
  const pending = await next(runtime, second)
  assert.equal(pending.event.kind, 'before-model')
  await runtime.reply({ ...second, eventId: pending.event.id, error: { code: 'STALE_ASSIGNMENT', message: 'Superseded.' } })
  const outcome = await drive(runtime, second)
  assert.deepEqual(outcome.events.map(event => event.kind), ['cancel'])
  assert.equal(outcome.snapshot.error.code, 'STALE_ASSIGNMENT')
  assert.equal(calls.length, 0)
})

test('a stop arriving before its start permanently fences the delayed run identity', async t => {
  const { runtime, request, calls } = await fixture(t, function* () { yield* textResponse('Unexpected.') })
  await assert.rejects(runtime.poll(run), { code: 'NOT_FOUND' })
  const stopped = await runtime.stop(run)
  assert.equal(stopped.state, 'stopped')
  assert.deepEqual(await runtime.start(request), stopped)
  assert.deepEqual(await runtime.stop(run), stopped)
  assert.equal((await runtime.status()).capacity.active, 0)
  assert.equal(calls.length, 0)
})

test('an interrupted model settlement survives shutdown with the original usage and no second launch', async t => {
  const { runtime, request, sessions, storage, calls } = await fixture(t, function* () { yield* textResponse('Checked.', usage) })
  await runtime.start(request)
  for (const kind of ['delivered', 'reserve', 'before-model']) {
    const snapshot = await next(runtime)
    assert.equal(snapshot.event.kind, kind)
    await answer(runtime, snapshot)
  }
  const settlement = await next(runtime)
  assert.equal(settlement.event.kind, 'settle')
  assert.equal(settlement.event.usage.totalTokens, 7)
  await runtime.close()
  const restored = new NativeWorkerNode(sessions, storage, identity)
  t.after(() => restored.close())
  const observed = await restored.poll({ ...run, hostEpoch: '10' })
  assert.equal(observed.state, 'stopped')
  assert.deepEqual(observed.event, settlement.event)
  assert.equal((await restored.status()).capacity.active, 1)
  await assert.rejects(restored.reply({ ...workerNodeRun(observed), eventId: settlement.event.id,
    error: { code: 'UNAVAILABLE', message: 'Billing unavailable.' } }), { code: 'UNKNOWN_OUTCOME' })
  assert.deepEqual((await restored.poll(workerNodeRun(observed))).event, settlement.event)
  await answer(restored, observed)
  await answer(restored, observed)
  assert.equal((await restored.status()).capacity.active, 0)
  assert.equal((await restored.poll(workerNodeRun(observed))).event, undefined)
  assert.equal(calls.length, 1)
})

test('a missing terminal write stays unknown, holds the slot and cannot replay model or tool side effects', async t => {
  const { runtime, request, storage, calls } = await fixture(t, function* () { yield* textResponse('Done.', usage) })
  const transaction = storage.transaction.bind(storage)
  storage.transaction = (instanceId, runTransaction) => transaction(instanceId, async tx => runTransaction({ ...tx,
    async replace(kind, key, value) {
      if (kind === 'worker-node-session' && value.snapshot?.state === 'completed') throw new Error('Terminal commit interrupted.')
      return tx.replace(kind, key, value)
    },
  }))
  await runtime.start(request)
  const outcome = await drive(runtime)
  assert.equal(outcome.snapshot.state, 'unknown')
  assert.equal(outcome.snapshot.error.code, 'UNKNOWN_OUTCOME')
  assert.equal((await runtime.start(request)).state, 'unknown')
  assert.equal((await runtime.status()).capacity.active, 1)
  assert.equal(calls.length, 1)
})

test('usage matches exact node and Pi run receipts, withholds inaccessible work and counts missing reports independently', async () => {
  const store = memoryStorage()
  const { instanceId, ticketId, sessionId, assignmentId, generation } = run
  const nodeId = 'node-a'
  const recorded = { ...model, ...run, nodeId, lane: 'foreground', purpose: 'execution', role: 'worker', at: 500, durationMs: 7 }
  const measured = { calls: 1, reportedCalls: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, ...usage }
  await store.transaction(instanceId, async tx => {
    await tx.insert('assignment-history', assignmentId, { id: assignmentId, nodeId, ticketId, sessionId, generation, createdAt: 5 })
    await tx.insert('worker-node-run', run.runId, { ...run, nodeId })
    await tx.insert('work-brief', 'brief', { id: 'brief', instanceId, mainId: 'main', goal: 'Count visible work.' })
    await tx.insert('work-ticket', ticketId, { ticketId, workBriefId: 'brief' })
    await tx.insert('worker-node-event', 'usage:one', { ...recorded, requestId: 'one', usage: measured })
    await tx.insert('worker-node-event', 'usage:two', { ...recorded, requestId: 'two', lane: 'background' })
    await tx.insert('worker-node-event', 'usage:three', { ...recorded, requestId: 'three', generation: 'stale', usage: measured })
    await tx.insert('worker-node-event', 'usage:four', { ...recorded, requestId: 'four', runId: 'missing', usage: measured })
    await tx.insert('worker-node-event', 'usage:five', { ...recorded, requestId: 'five', sessionId: 'other', usage: measured })
    await tx.insert('worker-node-event', 'usage:six', { ...recorded, requestId: 'six', nodeId: 'other', usage: measured })
    await tx.insert('worker-node-event', 'usage:wrong-key', { ...recorded, requestId: 'seven', usage: measured })
    await tx.insert('worker-node-run', 'wrong-run-key', { ...run, runId: 'mismatched', nodeId })
    await tx.insert('worker-node-event', 'usage:eight', { ...recorded, requestId: 'eight', runId: 'mismatched', usage: measured })
    await tx.insert('worker-node-event', 'tool:other', { ...recorded, requestId: 'discard', usage: measured })
    await tx.insert('subagent', 'child', { ...model, engine: 'pi', engineVersion: '0.73.1', ticketId,
      assignmentId, generation, parentSessionId: sessionId, sessionId: 'pi-leaf', startedAt: 600, usageCalls: [
        { ...model, seq: 1, callId: 'child-1', at: 700, usage: measured },
        { ...model, seq: 2, callId: 'child-1', at: 700, usage: measured },
      ] })
  })
  const usageReader = new ProductUsage(store, instanceId, undefined)
  const report = await usageReader.read(true)
  assert.equal(report.total.calls, 3)
  assert.equal(report.total.reportedCalls, 2)
  assert.equal(report.roles.worker.status, 'partial')
  assert.equal(report.roles.subagent.status, 'available')
  assert.equal(report.total.totalTokens, 14)
  assert.equal(report.coverage.missingUsageCalls, 1)
  assert.equal(report.coverage.duplicateReports, 1)
  assert.equal(report.coverage.missingSessions, 0)
  assert.equal(report.lanes.background.calls, 1)
  assert.equal(report.byWork[0].total.calls, 3)
  assert.equal((await usageReader.read(false, { from: 600, to: 800 })).total.calls, 1)
  const restricted = await new ProductUsage(store, instanceId, undefined, { canObserve: () => false }).read(true)
  assert.equal(restricted.total.calls, 0)
  assert.deepEqual(restricted.hourly, [])
})
