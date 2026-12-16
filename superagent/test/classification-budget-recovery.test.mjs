import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { AuxiliaryModels } from '../dist/auxiliary-models.js'
import { ExecutionPauses } from '../dist/execution-pauses.js'
import { NativeSessions } from '../dist/native-sessions.js'
import { classificationTask } from '../dist/source-classification.js'
import { SourceEvaluations } from '../dist/source-evaluations.js'
import { SourceEvents } from '../dist/source-events.js'
import { routeSourceIntake } from '../dist/source-intake.js'
import { SqliteStorage } from '../dist/storage.js'
import { UsageBudgets } from '../dist/usage-budgets.js'
import { completedToolCount } from './input-support.mjs'

const instanceId = 'private'
const sourceInstanceId = 'github:org/repo'
const source = { kind: 'github', sourceInstanceId, actorId: 'receiver', allowedActorIds: ['receiver'],
  allowedThreadIds: ['thread'], versionOrder: 'sequence' }
const policy = { mode: 'auto', maxBatchSize: 2, maxAttempts: 2, timeoutMs: 3000, classificationMaxTokens: 256,
  allowedRequesterIds: ['alice'], allowedBotActorIds: ['checks'],
  rules: [{ id: 'incident', actorKinds: ['ci'], addressing: ['direct'], mode: 'inferred' }] }
const policyKey = JSON.stringify(['policy-state', sourceInstanceId])
const request = () => ({ requestId: randomUUID(), provider: 'test', model: 'router', lane: 'background',
  purpose: 'classification', inputTokens: 10, outputTokens: 20, durationMs: 3000 })

async function fixture(t, sourceAvailable) {
  const root = await mkdtemp(join(tmpdir(), '.dsh-test-classification-budget-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'), { busyTimeoutMs: 2000 })
  const receivers = []
  const calls = []
  const reviews = []
  const accepted = []
  const clock = { at: Date.UTC(2026, 0, 31, 23, 59, 59) }
  const now = () => clock.at
  const control = { authorized: true, route: 'original', invalid: false }
  t.after(async () => {
    for (const { evaluations, connection } of receivers.toReversed()) {
      evaluations.stopClassifications()
      await connection.close()
    }
    await rm(root, { recursive: true, force: true })
  })
  const llm = {
    listConfigurableProviders: () => [{ provider: 'test', defaultBaseURL: control.route }],
    async prepareCall(config) {
      control.onPrepare?.()
      if (control.routeOnPrepare) control.route = control.routeOnPrepare
      return { config, async *stream(options) {
        const text = options.messages[0].content[0].text
        if (text.startsWith('Classify "Please close')) { yield* textResponse('{"kind":"request"}'); return }
        const events = JSON.parse(text.split('\n').at(-1))
        calls.push(events.map(event => event.text))
        await control.onClassify?.()
        const results = events.map(event => ({ eventId: event.eventId, outcome: event.text === 'unclear' ? 'uncertain' : 'accept',
          reason: 'Incident check.', evidence: 'A check was requested.' }))
        yield* textResponse(control.invalid ? '[]' : JSON.stringify(results), { inputTokens: 12, outputTokens: 8, totalTokens: 20 })
      } }
    },
  }
  const open = async connection => {
    const budgets = new UsageBudgets(connection, instanceId, [], now)
    const auxiliary = new AuxiliaryModels(connection, instanceId, { get: key => key === 'llm' ? llm : undefined }, budgets)
    const events = new SourceEvents(connection, instanceId, source)
    const evaluations = new SourceEvaluations(connection, instanceId, policy, events, async (tx, event) => {
      await control.onAccept?.(tx, event)
      accepted.push(event.id)
      return { instanceId, ticketId: `ticket-${accepted.length}`, triggerId: event.id, status: 'pending' }
    }, now, async (items, signal, delivered, revalidate) => {
      if (control.sessions) return control.sessions.assessSourceBatch(items, signal, delivered, revalidate)
      await control.beforeReview?.()
      await delivered()
      await revalidate()
      const reservation = await budgets.reserve({ ...request(), lane: 'foreground', purpose: 'planning' })
      reviews.push(items.map(item => item.eventId))
      await budgets.settle(reservation, undefined, 5)
      if (control.review) return control.review(items, revalidate)
      return items.map(({ eventId }) => ({ eventId, outcome: 'reject', reason: 'Already resolved.' }))
    })
    receivers.push({ evaluations, connection })
    evaluations.configureBackgroundBudget(budgets.background)
    evaluations.configureClassification({ auxiliary, authorize: () => control.authorized }, sourceAvailable)
    const receive = (id, overrides = {}) => events.receive({ commandId: id, objectId: id, version: '1', type: 'created',
      threadId: 'thread', authorId: 'checks', authorKind: 'ci', addressing: 'direct', text: id, ...overrides },
    (tx, event) => routeSourceIntake(tx, event, { source, policy, policyRevision: 1, evaluations,
      inputs: { recordFanout: async () => {}, threadHasWorkerSubscriptions: async () => false, ownershipsForEventInTransaction: async () => [] },
      hasWaitingSourceAttention: async () => false, mainId: 'main', handoff: async () => ({ id: 'handoff', mainId: 'main' }) }))
    const resume = () => budgets.background.resume((tx, checkpoint) => evaluations.revalidateBudgetIn(tx, checkpoint),
      (tx, checkpoint) => evaluations.resumeBudgetIn(tx, checkpoint))
    return { budgets, auxiliary, evaluations, receive, resume, drain: () => evaluations.drainClassifications(),
      list: async () => (await evaluations.list('thread')).items }
  }
  await storage.transaction(instanceId, tx => tx.insert('policy-state', policyKey, { revision: 1, configuration: policy }))
  const first = await open(storage)
  await first.auxiliary.configure({ instanceId, commandId: 'enable', purpose: 'classification', enabled: true,
    expectedRevision: 0, provider: 'test', model: 'classifier', scopes: ['github'] })
  await first.auxiliary.dispatch('auxiliary-model-check', { instanceId, purpose: 'classification', expectedRevision: 1 })
  const save = (limits, expectedRevision = 0) => first.budgets.dispatch('usage-budget-save', { instanceId, commandId: randomUUID(),
    id: 'classifications', level: 'purpose', targetId: 'classification', period: 'day', limits, expectedRevision })
  return { ...first, storage, save, calls, reviews, accepted, clock, control, reopen: async () => open(await storage.reconnect()) }
}

test('denied token estimates preserve the batch across restart and only one concurrent wake can resume it', async t => {
  const { receive, save, budgets, drain, list, resume, reopen, calls, accepted, storage } = await fixture(t)
  await save({ tokens: 1 })
  const first = await receive('private incident')
  const second = await receive('related check')
  await drain()
  const [waiting] = await list()
  assert.deepEqual([waiting.state, waiting.attempt, waiting.classification.calls, calls.length], ['queued', 0, 0, 0])
  assert.ok(waiting.items.every(item => !item.semanticCalled && item.reason === 'AWAITING_BUDGET'))
  assert.equal((await receive('private incident')).intake.evidence.evaluationReason, 'AWAITING_BUDGET')
  const { background: [checkpoint], pending, budgets: [rule] } = await budgets.list()
  assert.deepEqual([checkpoint.stage, checkpoint.id, checkpoint.metric, pending, rule.used.calls],
    ['classification', waiting.batchId, 'tokens', 0, 0])
  assert.doesNotMatch(JSON.stringify(checkpoint), /private incident|related check/u)
  const checkedRoute = await storage.transaction(instanceId, async tx => (await tx.get('auxiliary-model', 'classification')).checkedRoute)
  const persistedCheckpoint = await storage.transaction(instanceId, async tx => {
    const page = await tx.scan('background-budget', { after: 'active:', limit: 10 })
    return page.items.find(item => item.id.startsWith('active:'))?.value
  })
  assert.equal(waiting.classification.auxiliaryRoute, checkedRoute)
  assert.equal(classificationTask(waiting).auxiliaryRoute, checkedRoute)
  assert.equal(persistedCheckpoint.auxiliaryRoute, checkedRoute)
  const direct = await receive('direct', { authorKind: 'human', authorId: 'alice' })
  assert.deepEqual([direct.intake.route, direct.intake.classificationCalls], ['main', 0])
  const restarted = await reopen()
  await save({ tokens: 10 }, 1)
  assert.equal(await restarted.resume(), 0)
  await save({ tokens: 10_000 }, 2)
  await restarted.drain()
  assert.deepEqual(calls, [])
  const wakes = await Promise.all([resume(), restarted.resume()])
  assert.equal(wakes[0] + wakes[1], 1)
  await Promise.all([drain(), restarted.drain()])
  assert.equal(await restarted.resume(), 0)
  assert.deepEqual(calls, [['private incident', 'related check']])
  assert.deepEqual(accepted, [first.eventId, second.eventId])
  const [completed] = await restarted.list()
  assert.deepEqual([completed.batchId, completed.state, completed.classification.totalTokens], [waiting.batchId, 'completed', 20])
  const settled = await budgets.list()
  assert.deepEqual([settled.background, settled.pending, settled.budgets[0].backgroundUsed.tokens], [[], 0, 20])
})

test('a depleted Router allowance resumes only uncertain candidates and preserves the classifier evidence', async t => {
  const { receive, save, drain, list, budgets, calls, reviews, accepted, reopen } = await fixture(t)
  await save({ calls: 1 })
  const clear = await receive('clear')
  const unclear = await receive('unclear')
  await drain()
  const [waiting] = await list()
  assert.deepEqual(waiting.items.map(item => item.classifier.outcome), ['accept', 'uncertain'])
  assert.deepEqual([waiting.state, waiting.classification.calls, waiting.classification.routerCalls], ['queued', 1, 0])
  assert.match((await budgets.list()).background[0].nextStep, /Router/u)
  const restarted = await reopen()
  await save({ calls: 2 }, 1)
  assert.equal(await restarted.resume(), 1)
  await restarted.drain()
  const [completed] = await restarted.list()
  assert.deepEqual(completed.classification.callIds, waiting.classification.callIds)
  assert.deepEqual([calls, reviews, accepted], [[['clear', 'unclear']], [[unclear.eventId]], [clear.eventId]])
  assert.deepEqual(completed.items.map(item => item.outcome), ['accepted', 'rejected'])
  assert.equal((await budgets.list()).budgets[0].backgroundUsed.calls, 2)
})

test('an expired running batch resumes when its denied reservation committed before the queue transfer', async t => {
  const { receive, save, budgets, list, storage, reopen, clock, calls, accepted } = await fixture(t)
  await save({ tokens: 1 })
  const intake = await receive('interrupted')
  const [batch] = await list()
  await storage.transaction(instanceId, async tx => {
    const running = { ...batch, state: 'running', status: 'running', deliveredAt: clock.at,
      classification: { ...batch.classification, runId: 'previous-run' } }
    await tx.replace('eval', batch.id, running)
    const headKey = `head:${JSON.stringify([source.kind, sourceInstanceId, batch.threadId])}`
    await tx.insert('eval', headKey, { evaluationId: batch.id, runId: 'previous-run' })
  })
  await assert.rejects(budgets.background.run(classificationTask(batch), () => budgets.reserve(request())), { code: 'USAGE_BUDGET_EXCEEDED' })
  await save({ tokens: 10_000 }, 1)
  const restarted = await reopen()
  assert.equal(await restarted.resume(), 0)
  assert.equal((await restarted.list())[0].state, 'running')
  clock.at += policy.timeoutMs * (policy.maxAttempts + 1) + 5000
  assert.equal(await restarted.resume(), 1)
  assert.equal(await restarted.resume(), 0)
  await restarted.drain()
  const [completed] = await restarted.list()
  assert.deepEqual([completed.batchId, completed.state, calls, accepted],
    [batch.batchId, 'completed', [['interrupted']], [intake.eventId]])
})

test('a model route change after a wake prevents reuse of saved classifier decisions', async t => {
  const { receive, save, drain, resume, control, calls, reviews, accepted, list } = await fixture(t)
  await save({ calls: 1 })
  await receive('clear')
  await receive('unclear')
  await drain()
  const [waiting] = await list()
  assert.deepEqual(waiting.items.map(item => item.classifier.outcome), ['accept', 'uncertain'])
  await save({ calls: 2 }, 1)
  assert.equal(await resume(), 1)
  control.route = 'changed-after-wake'
  await drain()
  const [finished] = await list()
  assert.deepEqual(finished.items.map(item => item.reason), ['AUXILIARY_UNCHECKED', 'AUXILIARY_UNCHECKED'])
  assert.deepEqual([calls, reviews, accepted], [[['clear', 'unclear']], [], []])
})

test('a replacement route checked at the same revision cannot resume a pinned batch', async t => {
  const { receive, save, drain, resume, control, auxiliary, storage, budgets, list, calls, accepted } = await fixture(t)
  await save({ calls: 0 })
  await receive('held on original route')
  await drain()
  const [waiting] = await list()
  const originalRoute = waiting.classification.auxiliaryRoute
  control.route = 'replacement-route'
  await budgets.dispatch('usage-budget-delete', { instanceId, commandId: randomUUID(), id: 'classifications', expectedRevision: 1 })
  await auxiliary.dispatch('auxiliary-model-check', { instanceId, purpose: 'classification', expectedRevision: 1 })
  await save({ calls: 0 })
  const replacement = await storage.transaction(instanceId, async tx => tx.get('auxiliary-model', 'classification'))
  assert.equal(replacement.revision, waiting.classification.auxiliaryRevision)
  assert.notEqual(replacement.checkedRoute, originalRoute)
  assert.equal(await resume(), 0)
  assert.equal((await budgets.list()).background[0].reason, 'limit')
  await drain()
  const [held] = await list()
  assert.equal(held.classification.auxiliaryRoute, originalRoute)
  assert.equal(held.state, 'queued')
  assert.deepEqual([calls, accepted], [[], []])
})

test('a legacy queued batch without a pinned route is retired without model or Router work', async t => {
  const { receive, save, drain, resume, storage, budgets, list, calls, accepted } = await fixture(t)
  await save({ calls: 0 })
  await receive('legacy unpinned batch')
  await drain()
  const [waiting] = await list()
  assert.equal(waiting.state, 'queued')
  await storage.transaction(instanceId, async tx => {
    const current = await tx.get('eval', waiting.id)
    delete current.classification.auxiliaryRoute
    await tx.replace('eval', current.id, current)
  })
  await save({ calls: 2 }, 1)
  assert.equal(await resume(), 0)
  const [retired] = await list()
  assert.deepEqual([retired.state, retired.items[0].reason], ['unavailable', 'AUXILIARY_ROUTE_UNAVAILABLE'])
  assert.deepEqual([calls, accepted, (await budgets.list()).background], [[], [], []])
})

test('route changes during model preparation release the reservation before recording delivery', async t => {
  const { receive, save, drain, control, calls, budgets, list } = await fixture(t)
  await save({ calls: 3 })
  await receive('changed route')
  control.routeOnPrepare = 'changed-during-prepare'
  await drain()
  const [finished] = await list()
  assert.deepEqual([finished.attempt, finished.classification.calls, finished.items[0].reason], [0, 0, 'AUXILIARY_UNCHECKED'])
  const usage = await budgets.list()
  assert.deepEqual([calls, usage.pending, usage.budgets[0].backgroundUsed.calls], [[], 0, 0])
})

test('a daily reset retains the original attempt limit and charges only dispatched classifier calls', async t => {
  const { receive, save, drain, list, clock, resume, control, calls, budgets } = await fixture(t)
  await save({ calls: 1 })
  control.invalid = true
  await receive('retry')
  await drain()
  const [waiting] = await list()
  assert.deepEqual([waiting.state, waiting.attempt, waiting.classification.calls, calls.length], ['queued', 1, 1, 1])
  assert.match((await budgets.list()).background[0].evidence[0], /Classifier calls 1/u)
  clock.at += 1000
  assert.equal(await resume(), 1)
  await drain()
  const [done] = await list()
  assert.deepEqual([done.state, done.attempt, done.classification.calls, calls.length], ['unavailable', 2, 2, 2])
  assert.equal(done.items[0].reason, 'INVALID_CLASSIFICATION')
  assert.equal(await resume(), 0)
})

test('paused source processing holds a replenished batch and newer arrivals keep their own membership', async t => {
  const { receive, save, drain, resume, calls, storage, budgets } = await fixture(t)
  await save({ calls: 0 })
  const held = await receive('held')
  await drain()
  const later = await receive('later')
  assert.notEqual(later.intake.evidence.batchId, held.intake.evidence.batchId)
  const key = JSON.stringify(['processing-state', sourceInstanceId])
  await storage.transaction(instanceId, tx => tx.insert('processing-state', key, { paused: true }))
  await save({ calls: 2 }, 1)
  assert.equal(await resume(), 0)
  assert.equal((await budgets.list()).background[0].reason, 'paused')
  await storage.transaction(instanceId, tx => tx.replace('processing-state', key, { paused: false }))
  assert.equal(await resume(), 1)
  await drain()
  assert.deepEqual(calls, [['held'], ['later']])
})

test('a stopped receiver holds a replenished Router review both before and after the budget wake', async t => {
  let running = true
  const { receive, save, drain, resume, list, budgets, calls, reviews, accepted } = await fixture(t, async () => running)
  await save({ calls: 1 })
  const clear = await receive('clear')
  const unclear = await receive('unclear')
  await drain()
  const [waiting] = await list()
  running = false
  await save({ calls: 2 }, 1)
  assert.equal(await resume(), 0)
  const [checkpoint] = (await budgets.list()).background
  assert.deepEqual([checkpoint.id, checkpoint.state, checkpoint.reason], [waiting.batchId, 'waiting', 'review'])
  assert.equal((await list())[0].classification.waitingForBudget, checkpoint.revision)

  running = true
  assert.equal(await resume(), 1)
  running = false
  await drain()
  assert.equal((await list())[0].state, 'queued')
  assert.deepEqual([calls, reviews, accepted], [[['clear', 'unclear']], [], []])

  running = true
  await drain()
  assert.equal(await resume(), 0)
  await drain()
  const [completed] = await list()
  assert.deepEqual([completed.batchId, completed.state], [waiting.batchId, 'completed'])
  assert.deepEqual([calls, reviews, accepted], [[['clear', 'unclear']], [[unclear.eventId]], [clear.eventId]])
})

test('a receiver stopped during classifier preparation blocks dispatch and releases the reservation', async t => {
  let running = true
  const { receive, save, drain, resume, control, list, budgets, calls, accepted } = await fixture(t, () => running)
  await save({ calls: 0 })
  await receive('held')
  await drain()
  await save({ calls: 2 }, 1)
  assert.equal(await resume(), 1)
  control.onPrepare = () => { running = false }
  await drain()
  const [held] = await list()
  assert.deepEqual([held.state, held.attempt, held.classification.calls, held.items[0].reason], ['queued', 0, 0, 'SOURCE_STOPPED'])
  const usage = await budgets.list()
  assert.deepEqual([calls, accepted, usage.pending, usage.budgets[0].backgroundUsed.calls], [[], [], 0, 0])
  assert.equal(await resume(), 0)
  running = true
  delete control.onPrepare
  assert.equal(await resume(), 1)
  await drain()
  assert.deepEqual([calls, accepted], [[['held']], [held.items[0].eventId]])
})

test('a paid classifier response held by a late pause can be accepted at zero remaining calls', async t => {
  const { receive, save, drain, resume, list, storage, budgets, control, calls, accepted, reopen } = await fixture(t)
  const pauses = new ExecutionPauses(storage, instanceId)
  const pause = paused => pauses.dispatch('execution-pause-set', { instanceId, commandId: randomUUID(), scope: 'background',
    paused, expectedRevision: paused ? 0 : 1 })
  await save({ calls: 0 })
  const original = await receive('clear')
  await drain()
  await save({ calls: 1 }, 1)
  assert.equal(await resume(), 1)
  control.onClassify = () => pause(true)
  await drain()
  const [held] = await list()
  assert.deepEqual([held.state, held.items[0].reason, held.items[0].classifier.outcome, accepted], ['queued', 'EVAL_PAUSED', 'accept', []])
  const next = await reopen()
  await next.drain()
  assert.deepEqual(accepted, [])
  await pause(false)
  await next.drain()
  const [done] = await next.list()
  assert.deepEqual([done.state, done.classification.calls, calls, accepted], ['completed', 1, [['clear']], [original.eventId]])
  const usage = await budgets.list()
  assert.deepEqual([usage.background, usage.pending, usage.budgets[0].backgroundUsed.calls], [[], 0, 1])
})

for (const interruption of ['background pause', 'receiver stop']) {
  test(`a ${interruption} while the resumed review is queued preserves its classifier checkpoint`, async t => {
    let running = true
    const { receive, save, drain, resume, list, storage, budgets, control, calls, reviews, accepted, reopen } = await fixture(t, () => running)
    const pauses = new ExecutionPauses(storage, instanceId)
    const hold = async paused => {
      if (interruption === 'receiver stop') running = !paused
      else await pauses.dispatch('execution-pause-set', { instanceId, commandId: randomUUID(), scope: 'background',
        paused, expectedRevision: paused ? 0 : 1 })
    }
    await save({ calls: 1 })
    const clear = await receive('clear')
    const unclear = await receive('unclear')
    await drain()
    const [original] = await list()
    await save({ calls: 2 }, 1)
    assert.equal(await resume(), 1)
    control.beforeReview = () => hold(true)
    await drain()
    delete control.beforeReview
    const [held] = await list()
    const [checkpoint] = (await budgets.list()).background
    assert.equal(held.batchId, original.batchId)
    assert.deepEqual([held.state, held.classification.routerCalls, held.classification.waitingForBudget], ['queued', 0, checkpoint.revision])
    assert.ok(checkpoint.revision > original.classification.waitingForBudget)
    assert.deepEqual(held.items.map(item => item.classifier.outcome), ['accept', 'uncertain'])
    assert.equal(await resume(), 0)
    assert.deepEqual([calls, reviews, accepted], [[['clear', 'unclear']], [], []])
    const next = await reopen()
    await hold(false)
    assert.equal(await next.resume(), 1)
    assert.equal(await resume(), 0)
    await next.drain()
    const [done] = await next.list()
    assert.deepEqual([done.state, done.classification.routerCalls, reviews, accepted], ['completed', 1, [[unclear.eventId]], [clear.eventId]])
    assert.deepEqual(calls, [['clear', 'unclear']])
    assert.deepEqual((await budgets.list()).background, [])
  })
}

test('a stopped source retains the completed Router decision for authorized acceptance after restart', async t => {
  let running = true
  const { receive, save, drain, resume, list, budgets, control, calls, reviews, accepted, reopen } = await fixture(t, () => running)
  await save({ calls: 1 })
  const unclear = await receive('unclear')
  await drain()
  await save({ calls: 2 }, 1)
  assert.equal(await resume(), 1)
  control.review = async (items, revalidate) => {
    await revalidate()
    running = false
    await assert.rejects(revalidate(), { code: 'SOURCE_STOPPED' })
    return items.map(({ eventId }) => ({ eventId, outcome: 'accept', reason: 'Verified by Router.', evidence: 'Check failed.' }))
  }
  await drain()
  const [held] = await list()
  assert.deepEqual([held.state, held.items[0].reason, held.classification.routerCalls, accepted], ['queued', 'SOURCE_STOPPED', 1, []])
  assert.equal(held.classification.callIds.length, 1)
  const next = await reopen()
  await next.drain()
  assert.deepEqual(accepted, [])
  running = true
  await next.drain()
  await drain()
  const [done] = await next.list()
  assert.deepEqual([done.batchId, done.state, done.items[0].reason, done.items[0].evidence],
    [held.batchId, 'completed', 'Verified by Router.', 'Check failed.'])
  assert.deepEqual([calls, reviews, accepted], [[['unclear']], [[unclear.eventId]], [unclear.eventId]])
  const usage = await budgets.list()
  assert.deepEqual([usage.background, usage.pending, usage.budgets[0].backgroundUsed.calls], [[], 0, 2])
})

test('pausing between two acceptances retains the first receipt and commits the saved review once', async t => {
  const { receive, save, drain, resume, list, storage, budgets, control, calls, reviews, accepted, reopen } = await fixture(t)
  const key = JSON.stringify(['processing-state', sourceInstanceId])
  await save({ calls: 1 })
  const clear = await receive('clear')
  const unclear = await receive('unclear')
  await drain()
  await save({ calls: 2 }, 1)
  assert.equal(await resume(), 1)
  control.review = items => items.map(({ eventId }) => ({ eventId, outcome: 'accept', reason: 'Confirmed.' }))
  control.onAccept = async (tx, event) => {
    if (event.id === clear.eventId) await tx.insert('processing-state', key, { paused: true })
  }
  await drain()
  const [held] = await list()
  assert.deepEqual([held.state, held.items[1].reason, held.receipts.length, accepted], ['queued', 'EVAL_PAUSED', 1, [clear.eventId]])
  const next = await reopen()
  await next.drain()
  assert.deepEqual(accepted, [clear.eventId])
  await storage.transaction(instanceId, tx => tx.replace('processing-state', key, { paused: false }))
  await next.drain()
  await drain()
  const [done] = await next.list()
  assert.equal(done.state, 'completed')
  assert.deepEqual(done.receipts.map(receipt => receipt.ticketId), ['ticket-1', 'ticket-2'])
  assert.deepEqual([calls, reviews, accepted], [[['clear', 'unclear']], [[unclear.eventId]], [clear.eventId, unclear.eventId]])
  assert.deepEqual((await budgets.list()).background, [])
})

test('a denied native Router acknowledgement leaves one accepted assessment and no replayable checkpoint', { timeout: 15000 }, async t => {
  const { receive, save, drain, resume, list, budgets, control, calls, accepted } = await fixture(t)
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-review-ack-'))
  let native, requests = 0
  t.after(async () => { await control.sessions?.close(); await native?.fiber.dispose(); await rm(directory, { recursive: true, force: true }) })
  await save({ calls: 1 })
  const unclear = await receive('unclear')
  await drain()
  native = await nativeContext(directory, options => {
    requests++
    if (completedToolCount(options)) return textResponse('Recorded.')
    const decision = { eventId: unclear.eventId, outcome: 'accept', reason: 'Confirmed.' }
    return toolResponse('record_batch_assessment', { results: JSON.stringify([decision]) })
  })
  control.sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  control.sessions.configureBudgets(budgets)
  await save({ calls: 2 }, 1)
  assert.equal(await resume(), 1)
  await drain()
  const [done] = await list()
  assert.deepEqual([done.state, done.classification.routerCalls, done.items[0].reason], ['completed', 1, 'Confirmed.'])
  const usage = await budgets.list()
  assert.deepEqual([usage.background, usage.pending, usage.budgets[0].backgroundUsed.calls], [[], 0, 2])
  await save({ calls: 4 }, 2)
  assert.equal(await resume(), 0)
  await drain()
  assert.deepEqual([calls, requests, accepted], [[['unclear']], 1, [unclear.eventId]])
})

test('near the ceiling a pass dispatches one batch and later arrivals can coalesce before the next pass', async t => {
  const { receive, save, drain, calls, budgets, list } = await fixture(t)
  await save({ calls: 5 })
  for (let index = 0; index < 4; index++) await budgets.settle(await budgets.reserve(request()), undefined, 1)
  for (const id of ['first', 'second', 'third']) await receive(id)
  await drain()
  assert.deepEqual(calls, [['first', 'second']])
  const fourth = await receive('fourth')
  await drain()
  const [, waiting] = await list()
  assert.equal(fourth.intake.evidence.batchId, waiting.batchId)
  assert.deepEqual([waiting.classification.hits, waiting.classification.calls, calls.length], [2, 0, 1])
  assert.equal((await budgets.list()).background[0].state, 'waiting')
})

test('background preparation blocks classification at shared capacity while the foreground retains its slot', async t => {
  const { receive, save, drain, resume, calls, budgets, list } = await fixture(t)
  await save({ calls: 1 })
  await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'shared-capacity', id: 'shared', level: 'global',
    period: 'day', limits: { concurrency: 2 }, foregroundReserve: { concurrency: 1 }, expectedRevision: 0 })
  const preparation = await budgets.reserve({ ...request(), purpose: 'preparation' })
  const foreground = await budgets.reserve({ ...request(), lane: 'foreground', purpose: 'conversation' })
  assert.ok(preparation)
  assert.ok(foreground)
  await receive('shared capacity')
  await drain()
  const [checkpoint] = (await budgets.list()).background
  assert.deepEqual([checkpoint.budgetId, checkpoint.metric, checkpoint.reason, calls], ['shared', 'concurrency', 'capacity', []])
  await budgets.settle(preparation, undefined, 1)
  assert.equal(await resume(), 1)
  await drain()
  assert.deepEqual(calls, [['shared capacity']])
  assert.equal((await list())[0].state, 'completed')
  assert.equal((await budgets.list()).pending, 1)
  await budgets.settle(foreground, undefined, 1)
  assert.equal((await budgets.list()).pending, 0)
})

for (const change of ['edit', 'policy', 'grant', 'route', 'ownership', 'authorization']) {
  test(`budget replenishment rechecks ${change} before requeuing the original source batch`, async t => {
    const { receive, save, drain, resume, storage, budgets, calls, control } = await fixture(t)
    await save({ calls: 0 })
    const original = await receive('original')
    await drain()
    if (change === 'edit') await receive('edit', { objectId: 'original', version: '2', type: 'edited', authorId: 'unlisted' })
    if (change === 'policy') await storage.transaction(instanceId, tx => tx.replace('policy-state', policyKey, { revision: 2, configuration: policy }))
    if (change === 'grant') await storage.transaction(instanceId, tx => tx.insert('product-github-credential', sourceInstanceId,
      { resourceId: 'revoked', updatedAt: 1 }))
    if (change === 'route') control.route = 'changed'
    if (change === 'ownership') await storage.transaction(instanceId, tx => tx.insert('proactive-work-source', original.eventId, { runId: 'other' }))
    if (change === 'authorization') control.authorized = false
    await save({ calls: 2 }, 1)
    assert.equal(await resume(), 0)
    await drain()
    assert.deepEqual(calls, [])
    assert.equal((await budgets.list()).background[0].reason, 'review')
  })
}
