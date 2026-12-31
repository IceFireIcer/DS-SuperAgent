import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }, { NativeSessions }, { LocalEnvironment }, { mountSessionPersistence }, { UsageBudgets }, { ContextCompaction }] =
  await reviewSources('engine', 'native-sessions', 'local-environment', 'session-persistence', 'usage-budgets', 'context-compaction')
const [{ WorkerModelRouting, workerModelRoutingIn }] = await reviewSources('worker-model-pool')
const [{ OperationPolicy }, { operationBlockedIn }, { contextEndpoint }] = await reviewSources('operation-policy', 'operation-receipts', 'role-context')
const instanceId = 'pool'
const actorId = 'owner'
const directory = fileURLToPath(new URL('../test/', import.meta.url))
const model = id => ({ provider: 'mock', model: id })
const request = { instanceId, environmentId: 'project', commandId: 'delegate', text: 'Review the contract.' }
const profile = { id: 'review', name: 'Review', engine: 'dsh', instructions: 'Check contract J17.', skills: [], mcp: [] }
const ref = { profileId: profile.id, revision: 1 }

async function setup(t, respond = () => textResponse('Checked.')) {
  const storage = memoryStorage()
  const sessionsData = memoryStorage()
  const observed = []
  async function* route(options) {
    if (options.model === 'main') {
      if (!completedToolCount(options) && !lastUserText(options).startsWith('[Work update]')) {
        yield* toolResponse('delegate_work', { items: ['Review the contract.', 'Check examples.'].map(goal => ({
          goal, constraints: 'Read local evidence.', acceptanceCriteria: 'Explain the result.',
        })) })
      } else yield* textResponse('Planned.')
    } else if (options.model === 'router') yield* routerResponse(options)
    else {
      observed.push({ model: options.model, provider: options.provider, tools: (options.tools ?? []).map(tool => tool.name),
        prompt: JSON.stringify(options.system ?? options.messages.filter(message => message.role === 'system')),
        messages: options.messages })
      yield* respond(options)
    }
  }
  const context = await nativeContext(undefined, route, { persistence: ctx => mountSessionPersistence(ctx, sessionsData, 'models') })
  const catalog = ['text', 'image', 'long', 'lower-cost']
  context.llm.listProviders = () => [{ id: 'mock' }]
  context.llm.listConfigurableProviders = () => []
  context.llm.listModels = async () => catalog.map(id => ({ id, name: id }))
  context.llm.resolveModelInfo = async (provider, id) => ({ provider, id, name: id,
    inputModalities: id === 'image' ? ['text', 'image'] : ['text'], defaultMaxTokens: 1024,
    context: { contextWindow: id === 'long' ? 128000 : 32000 } })
  const local = await LocalEnvironment.open({ id: 'project', instanceId, root: directory, permissions: ['read', 'write'],
    allowedActorIds: [actorId], commands: {} })
  const sessions = new NativeSessions(context, { main: model('main'), router: model('router'), worker: model('default'), mainCwd: directory })
  sessions.configureCompaction(new ContextCompaction(storage, instanceId))
  const engine = new Engine(storage, instanceId, { kind: 'desktop', sourceInstanceId: 'product-desktop', actorId,
    allowedActorIds: [actorId] }, { scanIntervalMs: 20, retryDelayMs: 20 }, sessions, [local])
  engine.configureCapabilityLibrary()
  const prices = [['text', 10], ['lower-cost', 2]].map(([id, price]) => ({ ...model(id), currency: 'USD',
    basis: 'fixture', inputPerMillion: price, outputPerMillion: price }))
  const budgets = new UsageBudgets(storage, instanceId, prices)
  engine.configureUsageBudgets(budgets)
  t.after(async () => {
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await context.fiber.dispose()
    await local.close()
  })
  await engine.openMain({ instanceId })
  engine.effects.start()
  const wait = async check => {
    for (let count = 0; count < 200; count++) {
      const value = await check()
      if (value) return value
      await delay(25)
    }
    assert.fail('Expected the selected Worker model to reach its next observable state.')
  }
  return { engine, observed, wait, catalog, context, budgets, sessions, storage }
}

test('deleting a profile stops new selections while both accepted Workers keep their own revisions', async t => {
  const { engine, observed, wait } = await setup(t)
  const reviewProfile = { ...profile, model: { mode: 'fixed', route: model('review-model') } }
  const development = { ...profile, id: 'development', name: 'Development', instructions: 'Implement example C31.',
    model: { mode: 'follow-worker' } }
  await engine.createWorkerProfile({ instanceId, commandId: 'review', profile: reviewProfile })
  const saved = await engine.createWorkerProfile({ instanceId, commandId: 'develop', profile: development })
  const selections = [ref, { profileId: development.id, revision: 1 }]
  await engine.sendMainMessage({ ...request, workerProfiles: selections })
  const remove = { instanceId, commandId: 'remove', profileId: profile.id, expectedRevision: 1 }
  await assert.rejects(engine.deleteWorkerProfile({ ...remove, expectedRevision: 2 }), { code: 'PRESET_REVISION_CONFLICT' })
  const deleted = await engine.deleteWorkerProfile(remove)
  assert.equal(deleted.status, 'deleted')
  assert.equal(deleted.revision, 2)
  assert.deepEqual(await engine.deleteWorkerProfile(remove), deleted)
  await assert.rejects(engine.deleteWorkerProfile({ ...remove, profileId: development.id }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(engine.sendMainMessage({ ...request, commandId: 'later', workerProfiles: selections }),
    { code: 'PRESET_REVISION_CONFLICT' })
  assert.deepEqual((await engine.listWorkerProfiles(instanceId)).find(entry => entry.id === development.id), saved)
  await wait(() => observed.length === 2)
  const review = observed.find(entry => entry.model === 'review-model')
  const developer = observed.find(entry => entry.model === 'default')
  assert.match(review.prompt, /contract J17/u)
  assert.doesNotMatch(review.prompt, /example C31/u)
  assert.match(developer.prompt, /example C31/u)
  assert.doesNotMatch(developer.prompt, /contract J17/u)
  assert.ok(review.tools.includes('read_file') && developer.tools.includes('read_file'))
  assert.deepEqual((await engine.getMainConversation({ instanceId })).works.map(item => item.brief.workerProfile), selections)
})

test('purpose, the live catalog and comparable prices select the two actual Worker destinations independently', async t => {
  const { engine, observed, wait } = await setup(t)
  const models = await engine.workerModelCatalog(instanceId)
  const candidates = models.map(({ provider, model, billingChannel, destination, protocol }) => ({
    id: model, provider, model, billingChannel, destination, protocol, purposes: ['vision', 'general'], priority: 1, tools: true,
  }))
  for (const [id, purpose] of [['review', 'vision'], ['examples', 'general']]) {
    await engine.createWorkerProfile({ instanceId, commandId: id, profile: { ...profile, id,
      model: { mode: 'pool', purpose, currency: 'USD', candidates } } })
  }
  await engine.sendMainMessage({ ...request, workerProfiles: [ref, { profileId: 'examples', revision: 1 }] })
  await wait(() => observed.length >= 2)
  assert.deepEqual(observed.map(item => item.model).sort(), ['image', 'lower-cost'])
  assert.ok(observed.every(item => item.tools.includes('read_file')))
  const cards = (await engine.getMainConversation({ instanceId })).works
  for (const work of cards) {
    const { modelRouting: routing } = await engine.observeWorker({ instanceId, conversationId: 'main', ticketId: work.receipt.ticketId })
    const [attempt] = routing.attempts
    assert.equal(attempt.selection, 'ranked')
    if (routing.purpose === 'vision') {
      assert.equal(attempt.target, 'image')
      assert.equal(attempt.expectedCost, undefined)
      assert.equal(routing.choices.find(row => row.id === 'text').excluded, 'modality')
    } else {
      assert.equal(attempt.target, 'lower-cost')
      assert.ok(attempt.expectedCost > 0)
    }
  }
})

test('fast, reasoning, coding and long-context routes check tools, protocol and window before standby order', async t => {
  const { sessions, storage, engine, observed } = await setup(t)
  const catalog = await engine.workerModelCatalog(instanceId)
  const purposes = ['fast', 'reasoning', 'coding', 'long-context']
  const candidates = catalog.map(item => ({ ...item, id: item.model, priority: item.model === 'text' ? 0 : 1,
    purposes, tools: item.model !== 'image', ...(item.model === 'lower-cost' ? { protocol: 'old-protocol' } : {}) }))
  for (const purpose of purposes) {
    const pool = { mode: 'pool', purpose, candidates, ...(purpose === 'long-context' ? { minWindow: 65536 } : {}),
      fallback: { order: ['lower-cost', 'long'], on: ['rate-limit'], maxAttempts: 3 } }
    await sessions.run({ sessionId: purpose, role: 'worker', profile: { ...profile, model: model('text') },
      text: 'Read the allowed evidence.', tools: [{ name: 'check', description: 'Check.', parameters: {}, execute: async () => 'OK' }],
      modelPool: { storage, instanceId, assignmentId: purpose, operation: 'launch', profileRevision: 1,
        profileId: 'review', pool, current: async () => {} } })
    const state = await storage.transaction(instanceId, tx => workerModelRoutingIn(tx, purpose))
    assert.equal(state.choices.find(row => row.id === 'image').excluded, 'tools')
    assert.equal(state.choices.find(row => row.id === 'lower-cost').excluded, 'destination-changed')
    if (purpose === 'long-context') assert.equal(state.choices.find(row => row.id === 'text').excluded, 'window')
  }
  assert.deepEqual(observed.map(row => row.model), ['text', 'text', 'text', 'long'])
})

test('an interrupted Worker reconciles an accepted comment before switching and charges each provider request once', async t => {
  const invoices = [], comments = [], order = []
  let lookups = 0
  const service = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname === '/comment') {
      if (request.method === 'POST') {
        let text = ''
        for await (const chunk of request) text += chunk
        order.push('send')
        comments.push({ id: url.searchParams.get('id'), text })
        response.destroy()
        return
      }
      order.push('check')
      const comment = comments.find(item => item.id === url.searchParams.get('id'))
      if (++lookups === 1 || !comment) response.writeHead(503).end()
      else response.end(JSON.stringify({ id: 'received-comment', operationId: comment.id }))
      return
    }
    const provider = url.pathname.slice(1)
    const model = url.searchParams.get('model')
    order.push('model-' + model)
    const usage = { inputTokens: 7, outputTokens: 3, totalTokens: 10 }
    invoices.push({ provider, model, usage, amount: provider === 'mock' ? 0.0001 : 0.00002 })
    response.end(JSON.stringify(usage))
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  t.after(() => new Promise(resolve => service.close(resolve)))
  const origin = 'http://127.0.0.1:' + service.address().port
  const charge = async options => (await fetch(origin + '/' + options.provider + '?model=' + options.model)).json()
  const { sessions, engine, storage, context } = await setup(t, async function* (options) {
    const usage = await charge(options)
    if (invoices.length === 1) {
      const response = [...toolResponse('post_comment', {})]
      yield* response.slice(0, -1)
      yield { type: 'usage', usage }
      yield response.at(-1)
    } else if (invoices.length === 2) {
      yield { type: 'usage', usage }
      yield { type: 'usage', usage }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'STREAM_CLOSED', message: 'Interrupted' } } }
    } else assert.fail('The first provider must hand off exactly once.')
  })
  class Standby extends LlmAdapter {
    async *stream(options) {
      yield* textResponse('Resumed after the original comment was found.', await charge(options))
    }
  }
  context.llm.registerAdapter(['standby'], new Standby())
  context.llm.listProviders = () => [{ id: 'mock' }, { id: 'standby' }]
  context.llm.listModels = async provider => [{ id: provider === 'standby' ? 'lower-cost' : 'text' }]
  const budgets = new UsageBudgets(storage, instanceId, [
    { ...model('text'), currency: 'USD', basis: 'Provider one test', inputPerMillion: 10, outputPerMillion: 10 },
    { provider: 'standby', model: 'lower-cost', currency: 'USD', basis: 'Provider two test', inputPerMillion: 2, outputPerMillion: 2 },
  ])
  engine.configureUsageBudgets(budgets)
  await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'cost', id: 'cost', level: 'global', period: 'day',
    limits: { amount: 5, calls: 6 }, currency: 'USD', expectedRevision: 0 })
  const policy = new OperationPolicy(storage, instanceId)
  const comment = { operationId: 'review:comment:1', ticketId: 'review-ticket', capability: 'github', action: 'comment',
    resource: 'local/review', params: { body: 'Checked.' } }
  await policy.dispatch('operation-policy-save', { instanceId, commandId: 'policy', expectedRevision: 0, level: 'global',
    capability: 'github', resource: 'local/review', action: 'comment', decision: 'allow' })
  await policy.dispatch('operation-policy-save', { instanceId, commandId: 'share', expectedRevision: 0, level: 'global',
    capability: 'model-context', resource: contextEndpoint(context, 'standby'), action: '*', decision: 'allow' })
  await policy.dispatch('operation-approval-decide', { instanceId, commandId: 'accept', request: comment, approved: true })
  const url = request => origin + '/comment?id=' + encodeURIComponent(request.operationId)
  const send = () => policy.execute(comment, async request => {
    await assert.rejects(fetch(url(request), { method: 'POST', body: request.params.body }), TypeError)
    return { type: 'unknown' }
  })
  const pool = await poolFor(engine, { currency: 'USD', fallback: { order: ['lower-cost'], on: ['interrupted'], maxAttempts: 3 } })
  const modelPool = { storage, instanceId, pool, profileId: 'review', profileRevision: 1, operation: 'launch', assignmentId: 'worker',
    async current(tx) {
      if (await operationBlockedIn(tx, comment.ticketId)) throw new Error('Reconcile the original operation first.')
    } }
  const request = { sessionId: 'reviewer', role: 'worker', text: 'Post the review once.', profile: { ...profile, model: model('text') },
    tools: [{ name: 'post_comment', description: 'Send a comment once.', parameters: {}, execute: async () => {
      await send()
      return 'Receipt unavailable.'
    } }], modelPool }
  await assert.rejects(sessions.run(request), /Reconcile the original operation first/u)
  assert.deepEqual(comments, [{ id: comment.operationId, text: comment.params.body }])
  await assert.rejects(send(), { code: 'OPERATION_OUTCOME_UNKNOWN' })
  await sessions.close()
  const next = new NativeSessions(context, { main: model('main'), router: model('router'), worker: model('default'), mainCwd: directory })
  next.configureCompaction(new ContextCompaction(storage, instanceId))
  next.configureBudgets(budgets)
  t.after(() => next.close())
  const resumed = new OperationPolicy(storage, instanceId)
  const inspect = async checked => {
    const response = await fetch(url(checked))
    return response.ok ? { type: 'success', receipt: await response.json() } : { type: 'unknown' }
  }
  assert.equal((await resumed.reconcile(comment, inspect)).state, 'unknown')
  await assert.rejects(next.run(request), /Reconcile the original operation first/u)
  const receipt = await resumed.reconcile(comment, inspect)
  assert.equal(receipt.state, 'applied')
  await assert.rejects(send(), { code: 'OPERATION_ALREADY_EXECUTED' })
  await next.run({ ...request, requireExisting: true, text: 'Use the original receipt and continue.' })
  const routing = await storage.transaction(instanceId, tx => workerModelRoutingIn(tx, 'worker'))
  assert.equal(comments.length, 1)
  assert.deepEqual(order, ['model-text', 'send', 'check', 'check', 'model-text', 'model-lower-cost'])
  assert.deepEqual(routing.attempts.map(({ provider, model, usage }) => ({ provider, model, usage })),
    invoices.map(({ provider, model, usage }) => ({ provider, model, usage })))
  assert.deepEqual(routing.attempts.map(row => row.result), ['completed', 'interrupted', 'completed'])
  assert.deepEqual(routing.attempts.map(row => row.billingChannel), ['provider:mock', 'provider:mock', 'provider:standby'])
  assert.deepEqual(routing.attempts.map(row => row.usage.totalTokens), [10, 10, 10])
  for (const row of routing.attempts) await budgets.settle(row.id, undefined, 0)
  const [account] = (await budgets.list()).budgets
  assert.equal(account.used.calls, 3)
  assert.equal(account.used.tokens, 30)
  assert.equal(account.missingUsageCalls, 0)
  assert.ok(Math.abs(account.used.amount - invoices.reduce((sum, invoice) => sum + invoice.amount, 0)) < 1e-10)
})

async function poolFor(engine, overrides = {}) {
  const catalog = await engine.workerModelCatalog(instanceId)
  const candidates = catalog.map((item, index) => ({ ...item, id: item.model, purposes: ['coding'], priority: index,
    tools: true, standby: index > 0 }))
  return { mode: 'pool', purpose: 'coding', candidates,
    fallback: { order: ['long', 'lower-cost'], on: ['rate-limit', 'unavailable', 'interrupted'], maxAttempts: 3 }, ...overrides }
}

test('an empty rejected stream retains its cost estimate before a priced standby runs', async t => {
  const { engine, sessions, storage, observed, budgets } = await setup(t, function* (options) {
    if (options.model === 'text') {
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'HTTP_503', message: 'Service unavailable.' } } }
    } else yield* textResponse('Resumed.', { inputTokens: 5, outputTokens: 2, totalTokens: 7 })
  })
  await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'price', id: 'cost', level: 'global', period: 'day',
    limits: { amount: 1, calls: 2 }, currency: 'USD', expectedRevision: 0 })
  const pool = await poolFor(engine, { currency: 'USD', fallback: { order: ['lower-cost'], on: ['unavailable'], maxAttempts: 2 } })
  await sessions.run({ role: 'worker', sessionId: 'failed-stream', text: 'Review the contract.', tools: [],
    profile: { ...profile, model: model('text') }, modelPool: { instanceId, assignmentId: 'stream', operation: 'run',
      profileRevision: 1, profileId: 'review', storage, pool, current: async () => {} } })
  const routing = await storage.transaction(instanceId, tx => workerModelRoutingIn(tx, 'stream'))
  assert.deepEqual(observed.map(item => item.model), ['text', 'lower-cost'])
  assert.deepEqual(routing.attempts.map(row => row.result), ['unavailable', 'completed'])
  const [account] = (await budgets.list()).budgets
  assert.equal(account.used.calls, 2)
  assert.equal(account.missingUsageCalls, 1)
  assert.equal(account.priceUnknown, false)
  assert.ok(Math.abs(account.used.amount - routing.attempts[0].expectedCost - 0.000014) < 1e-10)
})

test('a low-level DSH retry uses one more authorized request and cannot reset the standby budget', async t => {
  const { sessions, storage, engine, observed, context } = await setup(t, function* (options) {
    if (options.model === 'text') {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'Retry.' } } }
    } else yield* textResponse('Checked on standby.')
  })
  let errors = 0
  context.on('agent/request-error', async (_, next) => ++errors === 1 ? { kind: 'retry' } : next())
  const pool = await poolFor(engine)
  const run = { role: 'worker', sessionId: 'low-level-retry', text: 'Review the contract.', tools: [],
    profile: { ...profile, model: model('text') }, modelPool: { instanceId, assignmentId: 'active', operation: 'run',
      profileRevision: 1, profileId: 'review', storage, pool, current: async () => {} } }
  await sessions.run(run).catch(async error => {
    const state = await storage.transaction(instanceId, tx => workerModelRoutingIn(tx, 'active'))
    assert.fail(JSON.stringify({ code: error.code, errors, records: state.attempts.map(row => row.result), observed: observed.map(row => row.model) }))
  })
  assert.deepEqual(observed.map(row => row.model), ['text', 'text', 'long'])
  const routing = await storage.transaction(instanceId, tx => workerModelRoutingIn(tx, 'active'))
  assert.equal(routing.remaining, 0)
  assert.deepEqual(routing.attempts.map(row => row.result), ['unavailable', 'unavailable', 'completed'])
  assert.deepEqual(routing.attempts.map(row => row.selection), ['ranked', 'ranked', 'standby'])
  await assert.rejects(sessions.run({ ...run, text: 'Repeat the same request.' }), /attempt limit/u)
  await assert.rejects(sessions.run({ ...run, modelPool: { ...run.modelPool, pool: { ...pool,
    fallback: { ...pool.fallback, maxAttempts: 5 } } } }), /pool changed/u)
  assert.equal(observed.length, 3)
})

for (const metered of [true, false]) {
  test('revocation before the actual Worker send restores its attempt allowance, metered=' + metered, async t => {
    const { sessions, engine, storage, observed, budgets } = await setup(t)
    if (metered) await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'limit', expectedRevision: 0,
      level: 'global', period: 'day', id: 'one-call', limits: { calls: 1, concurrency: 1 } })
    const pool = await poolFor(engine, { fallback: { order: ['long'], on: ['interrupted'], maxAttempts: 1 } })
    const operation = { sessionId: 'preflight', role: 'worker', text: 'Check authorization.', tools: [],
      profile: { ...profile, model: model('text') }, modelPool: { pool, instanceId, assignmentId: 'active', operation: 'run',
        profileRevision: 1, profileId: 'review', storage, current: async () => {} } }
    const record = () => storage.transaction(instanceId, tx => workerModelRoutingIn(tx, 'active'))
    await assert.rejects(sessions.run({ ...operation, revalidate: async () => {
      if ((await record())?.attempts.at(-1)?.result === 'pending') throw new Error('Authorization withdrawn before send.')
    } }), /Authorization withdrawn before send/u)
    assert.equal(observed.length, 0)
    assert.deepEqual((await record()).attempts, [])
    assert.equal((await record()).remaining, 1)
    if (metered) {
      const [rule] = (await budgets.list()).budgets
      assert.equal(rule.reserved.concurrency, 0)
      assert.equal(rule.used.calls, 0)
    }
    await sessions.run(operation)
    assert.deepEqual(observed.map(row => row.model), ['text'])
    assert.deepEqual((await record()).attempts.map(row => row.result), ['completed'])
    assert.equal((await record()).remaining, 0)
    if (metered) assert.equal((await budgets.list()).budgets[0].used.calls, 1)
  })
}

test('a replacement Host continues the original model attempt ledger, refuses pending requests and respects exhaustion', async t => {
  const { engine, context } = await setup(t)
  const storage = memoryStorage()
  const pool = await poolFor(engine, { fallback: { order: ['long'], on: ['interrupted'], maxAttempts: 2 } })
  const access = { bind: () => ({ verify: async () => {} }) }
  const routing = (assignmentId, recoveryFromAssignmentId) => new WorkerModelRouting(context,
    { text: 'Check original receipts.', tools: [], sessionId: 'retained', role: 'worker' },
    { assignmentId, ...(recoveryFromAssignmentId ? { recoveryFromAssignmentId } : {}),
      pool, instanceId, storage, profileId: 'review', profileRevision: 1, operation: recoveryFromAssignmentId ? 'host-takeover' : 'launch',
      current: async () => {} }, access, undefined, pool.candidates[0].destination, [])
  const launch = routing('original')
  assert.equal((await launch.select()).model, 'text')
  const request = { inputTokens: 100, outputTokens: 200, durationMs: 100, messageId: 'operation', afterSeq: 1 }
  await launch.start(request)
  await assert.rejects(routing('replacement', 'original').select(), /previous model attempt/u)
  const fail = async operation => {
    const stream = (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'STREAM_CLOSED' } } }
    })()
    for await (const chunk of operation.observe(stream)) assert.equal(chunk.type, 'finish')
  }
  await fail(launch)
  const next = routing('replacement', 'original')
  assert.equal((await next.select()).model, 'long')
  await next.start(request)
  await fail(next)
  await assert.rejects(routing('another-host', 'replacement').select(), /attempt limit/u)
  const state = await storage.transaction(instanceId, tx => workerModelRoutingIn(tx, 'another-host'))
  assert.equal(state.remaining, 0)
  assert.deepEqual(state.attempts.map(item => item.target), ['text', 'long'])
  assert.equal(new Set(state.attempts.map(item => item.id)).size, 2)
})

test('a failed Worker switches once in the authorized order, preserving its original input and role-use history', async t => {
  const { engine, observed, wait } = await setup(t, function* (options) {
    if (options.model === 'text') yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'limited' } } }
    else yield* textResponse('Resumed.')
  })
  const pool = await poolFor(engine)
  await engine.createWorkerProfile({ instanceId, commandId: 'create', profile: { ...profile, model: pool } })
  await engine.sendMainMessage({ ...request, workerProfiles: [ref] })
  await wait(() => observed.length >= 3)
  assert.deepEqual(observed.map(entry => entry.model).filter(id => id !== 'default'), ['text', 'long'])
  const resumed = observed.find(entry => entry.model === 'long')
  assert.equal(resumed.messages.filter(item => item.role === 'user' && JSON.stringify(item).includes('Review the contract.')).length, 1)
  const uses = (await engine.getRecentRoleConfigUses(20)).filter(item => item.role === 'worker' && item.worker.model !== 'default')
  assert.deepEqual(uses.map(item => item.worker.model), ['long', 'text'])
  assert.equal(uses[0].sessionId, uses[1].sessionId)
})

test('a model lock excludes another live account with the same model id after sign-out', async t => {
  const { engine, observed, context, wait } = await setup(t)
  const account = 'deepseek-account'
  const official = 'deepseek-official'
  let signedIn = true
  context.llm.listProviders = () => [{ id: account }, { id: official }]
  context.llm.listModels = async provider => provider === account && !signedIn ? [] : [{ id: 'shared' }]
  const candidates = (await engine.workerModelCatalog(instanceId)).map(item => ({ ...item, id: item.provider, purposes: ['fast'],
    priority: 1, tools: true }))
  assert.deepEqual(candidates.map(row => row.billingChannel), ['deepseek-account', 'deepseek-official-api'])
  const locked = { mode: 'pool', purpose: 'fast', locked: account, candidates }
  await engine.createWorkerProfile({ instanceId, commandId: 'create', profile: { ...profile, model: locked } })
  signedIn = false
  await engine.sendMainMessage({ ...request, workerProfiles: [ref] })
  const work = await wait(async () => (await engine.getMainConversation({ instanceId })).works.find(item => item.brief.workerProfile && item.control?.assignment?.state === 'ended'))
  const observation = await engine.observeWorker({ instanceId, conversationId: 'main', ticketId: work.receipt.ticketId })
  assert.equal(observation.status, 'failed')
  assert.equal(observation.modelRouting.locked, account)
  assert.deepEqual(observation.modelRouting.choices, [{ id: account, excluded: 'unavailable' }])
  assert.deepEqual(observation.modelRouting.attempts, [])
  assert.deepEqual(observed.filter(item => item.provider === official || item.provider === account), [])
})

async function stoppedRouting(engine, wait) {
  const work = await wait(async () => (await engine.getMainConversation({ instanceId })).works.find(item =>
    item.brief.workerProfile && item.control?.assignment?.state === 'ended'))
  const { modelRouting } = await engine.observeWorker({ instanceId, conversationId: 'main', ticketId: work.receipt.ticketId })
  return modelRouting
}

test('a paid standby cannot read private history and tool results without a separate transfer grant', async t => {
  const { engine, observed, context, wait } = await setup(t, function* (options) {
    if (options.model !== 'text') yield* textResponse('Independent work.')
    else if (!completedToolCount(options)) yield* toolResponse('read_file', { path: 'worker-model-pool.test.mjs' })
    else yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'temporarily unavailable' } } }
  })
  const forwarded = []
  class Other extends LlmAdapter {
    async *stream(options) {
      forwarded.push(options)
      yield* textResponse('Unexpected forwarding.')
    }
  }
  context.llm.registerAdapter(['other'], new Other())
  context.llm.listProviders = () => [{ id: 'mock' }, { id: 'other' }]
  context.llm.listModels = async provider => [{ id: provider === 'other' ? 'standby' : 'text' }]
  const pool = await poolFor(engine, { fallback: { order: ['standby'], on: ['unavailable'], maxAttempts: 3 } })
  await engine.createWorkerProfile({ instanceId, commandId: 'create', profile: { ...profile, model: pool } })
  await engine.sendMainMessage({ ...request, workerProfiles: [ref] })
  const result = await stoppedRouting(engine, wait)
  assert.deepEqual(result.choices, [{ id: 'standby', excluded: 'transfer-denied' }])
  assert.equal(observed.filter(item => item.model === 'text').length, 2)
  assert.deepEqual(forwarded, [])
})

for (const [failure, expected] of [['AUTH', 'configuration'], ['MODEL_UNSUPPORTED', 'capability'], ['STREAM_CLOSED', 'interrupted']]) {
  test('Worker failure ' + failure + ' cannot escape its authorization and attempt limit', async t => {
    const { engine, observed, wait } = await setup(t, function* (options) {
      if (options.model === 'default') yield* textResponse('Independent work.')
      else yield { type: 'finish', reason: { kind: 'error', failure: { code: failure, message: 'private provider error' } } }
    })
    const pool = await poolFor(engine, { fallback: { order: ['long', 'lower-cost'], on: ['interrupted'], maxAttempts: 2 } })
    await engine.createWorkerProfile({ instanceId, commandId: 'create', profile: { ...profile, model: pool } })
    await engine.sendMainMessage({ ...request, workerProfiles: [ref] })
    const result = await stoppedRouting(engine, wait)
    const routes = expected === 'interrupted' ? ['text', 'long'] : ['text']
    assert.deepEqual(observed.map(row => row.model).filter(id => id !== 'default'), routes)
    assert.deepEqual(result.attempts.map(item => item.result), routes.map(() => expected))
    assert.equal(result.remaining, 2 - routes.length)
    assert.doesNotMatch(JSON.stringify(result), /private provider error/u)
  })
}
