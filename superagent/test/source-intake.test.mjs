import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Engine, GitHubRuntime, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

const threadId = 'github:acme/repo#7'
const issue = { repo: 'acme/repo', kind: 'issue', number: 7, id: '7', action: 'created',
  authorId: 'alice', body: 'Please check the login failure.', updatedAt: '2026-11-15T10:00:00Z' }

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ds-source-intake-'))
  const root = join(directory, 'work')
  await mkdir(root)
  let storage, engine, native, sessions, environment, runtime
  t.after(async () => {
    await runtime?.stop()
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await environment?.close()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const calls = { main: 0, assessment: 0 }
  native = await nativeContext(join(directory, 'sessions'), options => {
    if (options.model === 'main') calls.main++
    if (options.tools?.some(tool => tool.name === 'record_batch_assessment')) calls.assessment++
    return textResponse('I received your request.')
  })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  environment = await LocalEnvironment.open({ id: 'workspace', root, instanceId: 'private', allowedActorIds: ['receiver'],
    permissions: ['read', 'write'], commands: {} })
  sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' } })
  let events = []
  runtime = new GitHubRuntime({ storage, instanceId: 'private', owner: 'acme', repo: 'repo', actorId: 'receiver',
    allowedActorIds: ['receiver'], selfActorIds: ['own-bot'], transport: { listEvents: async () => ({ events }) },
    intake: { mode: 'off', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 1000, allowedRequesterIds: ['alice'],
      allowedBotActorIds: ['checks'], rules: [{ id: 'review-check', actorKinds: ['ci'], addressing: ['direct'], mode: 'inferred' }],
      assess: async () => { calls.assessment++; return [] } } })
  engine = new Engine(storage, 'private', runtime.sourceBinding, {}, sessions, [environment])
  runtime.bind(engine)
  await engine.openMain({ instanceId: 'private' })
  const poll = async page => {
    events = page
    await runtime.start()
    for (let attempt = 0; attempt < 100 && runtime.health().passes === 0; attempt++) await sleep(20)
    const health = runtime.health()
    await runtime.stop()
    assert.ok(health.passes > 0, health.lastError)
    assert.equal(health.failedItems, 0)
    return health
  }
  const update = async change => {
    const { revision, policy } = await engine.getIntakePolicy()
    return engine.updateIntakePolicy({ commandId: `update-${revision}`, expectedRevision: revision, policy: { ...policy, ...change } })
  }
  return { engine, calls, poll, update, receipt: id => engine.getSourceReceipt(`github:${id}`) }
}

test('GitHub polling records separate decisions and destinations under the live intake policy', { timeout: 25000 }, async t => {
  const { engine, calls, poll, update, receipt } = await fixture(t)
  const check = (cursor, authorId = 'checks') => ({ ...issue, cursor, deliveryId: `check-${cursor}`, kind: 'ci',
    action: 'completed', id: cursor, authorId, body: 'CI failed.' })
  const health = await poll([
    { ...issue, cursor: '1', deliveryId: 'request' },
    check('2'),
    { ...issue, cursor: '3', deliveryId: 'self', id: 'self', kind: 'comment', authorId: 'own-bot', authorKind: 'bot' },
    { ...issue, cursor: '4', deliveryId: 'denied', id: 'guest', kind: 'comment', authorId: 'guest' },
    { ...issue, cursor: '5', deliveryId: 'foreign', repo: 'acme/other' },
  ])
  assert.equal(health.malformed, 1)
  assert.equal(await receipt('foreign'), undefined)
  const request = await receipt('request')
  assert.deepEqual([request.intake.decision, request.intake.route, request.intake.evidence.mode], ['explicit', 'main', 'off'])
  const off = (await receipt('check-2')).intake
  assert.deepEqual([off.decision, off.reason, off.route, off.evidence.authorKind], ['background', 'INFERENCE_OFF', 'background', 'ci'])
  assert.deepEqual(off.evidence.matchedRules, ['review-check'])
  const echo = await receipt('self')
  assert.deepEqual([echo.status, echo.intake.reason, echo.intake.route], ['filtered', 'SOURCE_SELF_MESSAGE', 'none'])
  assert.equal((await receipt('denied')).intake.reason, 'ACTOR_NOT_ALLOWED')
  assert.equal(calls.main, 0)
  await update({ mode: 'observe' })
  await poll([check('6')])
  const observed = (await receipt('check-6')).intake
  assert.deepEqual([observed.decision, observed.route, observed.routeReason], ['candidate', 'background', 'OBSERVE_ONLY'])
  await update({ mode: 'auto' })
  await poll([check('7'), check('8', 'unlisted-checks')])
  const auto = await receipt('check-7')
  assert.deepEqual([auto.intake.decision, auto.intake.route, auto.intake.routeReason], ['candidate', 'candidate', 'AWAITING_ASSESSMENT'])
  assert.deepEqual(auto.intake.evidence.matchedRules, ['review-check'])
  assert.equal(auto.intake.evidence.policyRevision, (await engine.getIntakePolicy()).revision)
  assert.equal((await receipt('check-8')).intake.reason, 'ACTOR_NOT_ALLOWED')
  const history = await engine.getSourceHistory({ threadId, objectId: 'pr:7:ci:7' })
  assert.equal(history.items[0].id, auto.eventId)
  assert.deepEqual(history.items[0].intake, auto.intake)
  assert.equal((await engine.listEvaluations(threadId)).items.length, 0)
  for (let pass = 0; pass < 6; pass++) await engine.effects.drain()
  assert.deepEqual(calls, { main: 1, assessment: 0 })
  assert.equal((await engine.getMainSources({ instanceId: 'private' })).items.length, 1)
  assert.equal((await engine.listTickets()).items.length, 0)
  assert.deepEqual(await receipt('request'), request, 'later policy changes preserve the original intake evidence')
})

test('GitHub polling persists conflicts and tombstones without handing stale facts to Main', { timeout: 20000 }, async t => {
  const { engine, poll, receipt, calls } = await fixture(t)
  const duplicate = { ...issue, cursor: '2', deliveryId: 'first' }
  await poll([duplicate, { ...duplicate, deliveryId: 'again' }, { ...duplicate, deliveryId: 'conflict', authorId: 'guest' }])
  const first = await receipt('first')
  const again = await receipt('again')
  assert.equal(first.eventId, again.eventId)
  assert.equal(again.intake.reason, 'SOURCE_REPLAY')
  const conflict = await receipt('conflict')
  assert.deepEqual([conflict.intake.reason, conflict.intake.evidence.projectionState], ['SOURCE_NOT_CURRENT', 'conflict'])
  const ref = { threadId, objectId: 'issue:7' }
  assert.equal((await engine.getSourceObject(ref)).state, 'conflict')
  const history = await engine.getSourceHistory(ref)
  assert.equal(history.items.length, 2)
  assert.deepEqual(history.items.find(event => event.id === first.eventId).intake, first.intake)
  await poll([{ ...issue, cursor: '3', deliveryId: 'remove', action: 'deleted' },
    { ...issue, cursor: '4', deliveryId: 'after-delete', action: 'edited' }])
  assert.equal((await engine.getSourceObject(ref)).state, 'deleted')
  assert.equal((await receipt('remove')).intake.reason, 'DELETED')
  assert.equal((await receipt('after-delete')).intake.reason, 'SOURCE_NOT_CURRENT')
  await engine.effects.drain()
  const handoffs = (await engine.getMainSources({ instanceId: 'private' })).items
  assert.deepEqual(handoffs.map(handoff => [handoff.sourceEventId, handoff.state]), [[first.eventId, 'discarded']])
  assert.deepEqual(calls, { main: 0, assessment: 0 })
})
