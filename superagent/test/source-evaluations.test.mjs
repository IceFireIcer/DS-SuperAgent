import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AuxiliaryModels, Engine } from '../dist/index.js'
import { SourceClassificationSettings } from '../dist/source-classification.js'
import { SqliteStorage } from '../dist/storage.js'
import { textResponse } from '../dev/native-mock.mjs'

function result(event, outcome = 'accept') {
  return { eventId: event.eventId, outcome, reason: `Classifier ${outcome}`, evidence: event.text }
}

async function fixture(t, changes = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ds-source-evaluations-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  const instanceId = 'private'
  const calls = []
  const escalations = []
  const control = { answer: events => JSON.stringify(events.map(event => result(event))) }
  const llm = {
    async prepareCall(config) {
      await control.prepare?.()
      return { config, async *stream(options) {
        const text = options.messages[0].content[0].text
        if (text.startsWith('Classify "Please close')) { yield* textResponse('{"kind":"request"}'); return }
        const events = JSON.parse(text.split('\n').at(-1))
        calls.push({ ...config, text, events })
        yield* textResponse(await control.answer(events, options.signal), { inputTokens: 8, outputTokens: 12, totalTokens: 20 })
      } }
    },
  }
  const auxiliary = new AuxiliaryModels(storage, instanceId, { get: key => key === 'llm' ? llm : undefined })
  const config = { instanceId, purpose: 'classification', provider: 'test', model: 'lightweight', scopes: ['github'], enabled: true }
  await auxiliary.configure({ ...config, expectedRevision: 0, commandId: 'configure' })
  await auxiliary.dispatch('auxiliary-model-check', { instanceId, purpose: 'classification', expectedRevision: 1 })
  const sourceInstanceId = 'github:org/repo'
  const binding = { kind: 'github', sourceInstanceId, actorId: 'receiver', allowedActorIds: ['receiver'],
    allowedThreadIds: ['one', 'two'], versionOrder: 'sequence', intake: {
      mode: 'auto', allowedRequesterIds: [], allowedBotActorIds: ['checks', 'builder'], maxBatchSize: 3, timeoutMs: 2000,
      maxAttempts: 2, classificationPrompt: 'Use the incident criteria.', classificationMaxTokens: 640,
      rules: [{ id: 'ci', mode: 'inferred', actorKinds: ['ci'], addressing: ['direct'] }],
      assess: async (events, _signal, delivered) => {
        await delivered()
        escalations.push(events)
        return events.map(event => ({ eventId: event.eventId, outcome: 'reject', reason: 'Router declined', evidence: 'Already fixed.' }))
      }, ...changes } }
  const engines = []
  const open = async () => {
    const engine = new Engine(storage, instanceId, binding)
    await engine.configureSourceClassification(auxiliary)
    engines.push(engine)
    return engine
  }
  const engine = await open()
  t.after(async () => {
    for (const receiver of engines) { await receiver.effects.stop(); await receiver.shutdown() }
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  const receive = (id, overrides = {}) => engine.receiveSource({ commandId: id, objectId: id, version: '1', type: 'created',
    authorId: 'checks', authorKind: 'ci', addressing: 'direct', threadId: 'one', text: id, ...overrides })
  const history = new SourceClassificationSettings(instanceId, [{ kind: 'github', sourceInstanceId, engine }])
  const revokeSource = () => storage.transaction(instanceId, async tx => {
    await tx.insert('product-github-credential', sourceInstanceId, { resourceId: 'removed', updatedAt: 1 })
  })
  return { engine, calls, control, escalations, open, receive, revokeSource, list: async () => (await engine.listEvaluations('one')).items,
    recent: async () => (await history.dispatch('source-classification-history', { instanceId, sourceInstanceId })).items,
    revoke: () => auxiliary.configure({ ...config, commandId: 'revoke', expectedRevision: 1, enabled: false }) }
}

test('bounded batches isolate actors and threads, resume once and escalate only the uncertain event', async t => {
  const { engine, receive, list, calls, escalations, control, open, recent } = await fixture(t)
  control.answer = events => JSON.stringify(events.map(event => result(event,
    event.text === 'unclear' ? 'uncertain' : event.text === 'request' ? 'accept' : 'reject')))
  await engine.setProcessingPaused({ commandId: 'pause', paused: true })
  const accepted = await receive('request')
  const uncertain = await receive('unclear')
  const rejected = await receive('update')
  await receive('overflow')
  await receive('other-author', { authorId: 'builder' })
  await receive('other-thread', { threadId: 'two' })
  const replay = await receive('redelivery', { objectId: 'request', text: 'request' })
  assert.equal(replay.intake.reason, 'SOURCE_REPLAY')
  assert.equal(calls.length, 0)
  const queued = await list()
  assert.deepEqual(queued.map(batch => batch.classification.hits), [3, 1, 1])
  assert.equal(accepted.intake.evidence.evaluationId, queued[0].id)
  assert.equal(uncertain.intake.evidence.batchId, queued[0].batchId)
  assert.equal(rejected.intake.evidence.batchId, queued[0].batchId)
  await engine.setProcessingPaused({ commandId: 'resume', paused: false })
  const restarted = await open()
  await Promise.all([engine.drainClassifications(), restarted.drainClassifications()])
  await engine.drainClassifications()
  assert.equal(calls.length, 4)
  assert.ok(calls.every(call => call.model === 'lightweight' && call.maxTokens === 640 && call.text.startsWith('Use the incident criteria.')))
  assert.deepEqual(calls.find(call => call.events.length === 3).events.map(event => event.text), ['request', 'unclear', 'update'])
  assert.deepEqual(escalations.map(events => events.map(event => event.eventId)), [[uncertain.eventId]])
  const [batch] = await list()
  assert.deepEqual(batch.items.map(item => item.outcome), ['accepted', 'rejected', 'rejected'])
  assert.equal(batch.items[1].classifier.outcome, 'uncertain')
  assert.equal(batch.items[1].reason, 'Router declined')
  assert.equal(batch.items[2].evidence, 'update')
  const stats = batch.classification
  assert.deepEqual([stats.hits, stats.calls, stats.routerCalls, stats.cost, stats.totalTokens], [3, 1, 1, 'unknown', 20])
  assert.equal(stats.callIds.length, 1)
  assert.equal((await recent()).length, 4)
  assert.equal((await engine.listTickets()).items.length, 1)
  const final = await engine.getSourceReceipt('request')
  assert.deepEqual([final.intake.classificationCalls, final.intake.evidence.evaluationOutcome, final.intake.evidence.ticketIds],
    [1, 'accepted', [batch.receipts[0].ticketId]])
  assert.deepEqual(await receive('request'), final)
  await engine.drainClassifications()
  assert.equal(calls.length, 4)
})

test('invalid or partial answers exhaust the attempt limit without accepting a valid-looking subset', async t => {
  const { engine, receive, calls, control, list, escalations } = await fixture(t)
  await engine.setProcessingPaused({ commandId: 'pause', paused: true })
  await receive('first')
  await receive('second')
  control.answer = events => JSON.stringify([result(events[0]), result(events[0])])
  await engine.setProcessingPaused({ commandId: 'resume', paused: false })
  await engine.drainClassifications()
  await engine.drainClassifications()
  const [batch] = await list()
  assert.deepEqual([batch.state, batch.attempt, batch.classification.calls, calls.length], ['unavailable', 2, 2, 2])
  assert.ok(batch.items.every(item => item.reason === 'INVALID_CLASSIFICATION'))
  assert.deepEqual(escalations, [])
  assert.equal((await engine.listTickets()).items.length, 0)
})

test('an invalid Router review leaves only the uncertain event unavailable', async t => {
  const { engine, receive, control, list } = await fixture(t, { assess: async (_events, _signal, delivered) => {
    await delivered()
    return []
  } })
  await engine.setProcessingPaused({ commandId: 'pause', paused: true })
  await receive('resolved')
  await receive('ambiguous')
  control.answer = events => JSON.stringify([result(events[0]), result(events[1], 'uncertain')])
  await engine.setProcessingPaused({ commandId: 'resume', paused: false })
  await engine.drainClassifications()
  const [batch] = await list()
  assert.deepEqual(batch.items.map(item => item.outcome), ['accepted', 'unavailable'])
  assert.equal(batch.items[1].reason, 'INVALID_ASSESSMENT')
  assert.equal(batch.items[1].classifier.evidence, 'ambiguous')
  assert.equal(batch.receipts.length, 1)
})

test('timeouts abort every bounded attempt and leave the reason on the original receipt', { timeout: 10000 }, async t => {
  const { engine, receive, calls, control } = await fixture(t, { timeoutMs: 300 })
  let aborted = 0
  control.answer = (_events, signal) => new Promise(resolve => signal.addEventListener('abort', () => { aborted++; resolve('[]') }, { once: true }))
  await receive('timeout')
  await engine.drainClassifications()
  const { intake } = await engine.getSourceReceipt('timeout')
  assert.deepEqual([intake.evidence.evaluationReason, intake.classificationCalls, calls.length, aborted], ['EVAL_TIMEOUT', 2, 2, 2])
  assert.equal((await engine.listTickets()).items.length, 0)
})

for (const change of ['edit', 'policy', 'source', 'model', 'during-prepare']) {
  test(`classification rechecks ${change} before accepting a model result`, async t => {
    const { engine, receive, control, calls, revoke, revokeSource } = await fixture(t)
    if (change === 'during-prepare') control.prepare = revokeSource
    control.answer = async events => {
      if (change === 'source') await revokeSource()
      if (change === 'model') await revoke()
      if (change === 'edit') await receive('replacement', { objectId: 'original', type: 'edited', version: '2', authorId: 'unlisted' })
      if (change === 'policy') {
        const { policy, revision } = await engine.getIntakePolicy()
        await engine.updateIntakePolicy({ commandId: 'off', expectedRevision: revision, policy: { ...policy, mode: 'off' } })
      }
      return JSON.stringify(events.map(event => result(event)))
    }
    await receive('original')
    await engine.drainClassifications()
    const { intake } = await engine.getSourceReceipt('original')
    assert.equal(calls.length, change === 'during-prepare' ? 0 : 1)
    assert.equal(intake.evidence.evaluationOutcome, 'unavailable')
    assert.ok(['SOURCE_EVENT_NOT_CURRENT', 'POLICY_CHANGED', 'SOURCE_NOT_AUTHORIZED', 'CONFIG_REVISION_CONFLICT'].includes(intake.evidence.evaluationReason), intake.evidence.evaluationReason)
    assert.equal((await engine.listTickets()).items.length, 0)
  })
}
