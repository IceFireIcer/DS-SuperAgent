import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { AuxiliaryModels, createProductHost } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'

function storage(records = new Map()) {
  return {
    async transaction(instanceId, operation) {
      return operation({
        instanceId,
        async get(kind, id) { return structuredClone(records.get(`${instanceId}:${kind}:${id}`)) },
        async insert(kind, id, value) { records.set(`${instanceId}:${kind}:${id}`, structuredClone(value)) },
        async replace(kind, id, value) {
          const key = `${instanceId}:${kind}:${id}`
          if (!records.has(key)) return false
          records.set(key, structuredClone(value)); return true
        },
        async remove(kind, id) { return records.delete(`${instanceId}:${kind}:${id}`) },
        async list() { return [] },
        async scan() { return { items: [] } },
      })
    },
    async reconnect() { return this },
    async close() {},
  }
}

function fixture({ budgets, resolveMain } = {}) {
  const calls = []
  const settings = { api: 'openai-completions', baseURL: 'http://127.0.0.1:43127/v1' }
  const llm = {
    failure: null,
    listProviders: () => [{ id: 'fixture-route', name: 'Loopback fixture' }],
    listModels: async () => [{ id: 'fixture-classifier', name: 'Classifier' }, { id: 'fixture-summary', name: 'Summary' }, { id: 'fixture-embedding' }],
    listConfigurableProviders: () => [{ provider: 'fixture-route', settingsNs: 'llm-pi-ai', settingsPath: [], defaultBaseURL: settings.baseURL }],
    async prepareCall(config) {
      if (this.failure) throw this.failure
      await this.onPrepare?.(config)
      return {
        config,
        inputModalities: this.modalities ?? ['text'],
        stream: options => (async function* () {
          const text = options.messages.at(-1).content[0].text
          calls.push({ provider: options.provider, model: options.model, text })
          await llm.onDispatch?.()
          const answer = text.startsWith('Classify') ? '{"kind":"request"}' : 'The team chose a violet banner on Tuesday.'
          yield* textResponse(llm.answer ?? answer, llm.missingUsage ? undefined : { inputTokens: 7, outputTokens: 3, totalTokens: 10 })
        })(),
      }
    },
  }
  const context = { get(name) {
    if (name === 'llm') return llm
    if (name === 'settings') return { describe: () => [{ ns: 'llm-pi-ai', value: settings }] }
    return undefined
  } }
  const records = new Map()
  const store = storage(records)
  const models = new AuxiliaryModels(store, 'fixture-instance', context, budgets, resolveMain)
  const list = () => models.dispatch('auxiliary-models', { instanceId: 'fixture-instance' })
  const check = (purpose = 'summary') => models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose, expectedRevision: 1 })
  return { models, store, calls, llm, records, settings, list, check }
}

async function save(models, purpose, model, scopes, enabled = true, expectedRevision = 0) {
  return models.dispatch('auxiliary-model-save', { instanceId: 'fixture-instance', commandId: `${purpose}-${expectedRevision}`,
    purpose, expectedRevision, enabled, provider: 'fixture-route', model, scopes })
}

const mainSummary = { instanceId: 'fixture-instance', commandId: 'summary-main', purpose: 'summary',
  expectedRevision: 0, enabled: true, source: 'main', scopes: ['main'] }
const summaryRequest = { purpose: 'summary', scope: 'main', allowForward: true, canForward: () => true,
  text: 'Private fixture notes', maxTokens: 32, lane: 'background' }

const proposal = { instanceId: 'fixture-instance', requestId: 'display-1', provider: 'fixture-route', model: 'fixture-summary',
  instruction: 'Use dark mode，字号调大一点', current: { colorMode: 'light', fontSize: 14 } }

test('an appearance proposal uses only the selected Main model and returns editable, available display values', async () => {
  const { models, calls, llm, records } = fixture({ resolveMain: async () => ({ ...proposal, instructions: 'Private role text' }) })
  llm.answer = JSON.stringify({ suggestions: [
    { key: 'colorMode', value: 'dark' }, { key: 'fontSize', value: 15 }, { key: 'motion', value: 'quiet' },
    { key: 'apiKey', value: 'private' }, { key: 'unsupported', value: 3 }, { key: 'fontSize', value: 500 },
  ], issues: ['ambiguous', 'private'] })
  const result = await models.dispatch('appearance-propose', proposal)
  assert.deepEqual(result.suggestions, [{ key: 'colorMode', value: 'dark' }, { key: 'fontSize', value: 15 }])
  assert.deepEqual(new Set(result.issues), new Set(['unavailable', 'sensitive', 'unknown', 'invalid', 'ambiguous']))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'fixture-summary')
  assert.match(calls[0].text, /Use dark mode，字号调大一点/u)
  assert.doesNotMatch(calls[0].text, /Private role text|fixture-route|fixture-instance|motion/u)
  assert.equal(records.size, 1)
  const [receipt] = records.values()
  assert.equal(receipt.usage.totalTokens, 10)
  assert.equal(receipt.lane, 'foreground')
  assert.equal(receipt.purpose, 'other')
  assert.doesNotMatch(JSON.stringify(receipt), /dark mode|Private role text/u)
})

test('appearance proposals reject extra data and recheck the chosen provider after preparation and cancellation', async () => {
  let main = { provider: proposal.provider, model: proposal.model }
  const { models, calls, llm } = fixture({ resolveMain: async () => main })
  for (const extra of [{ current: { authorization: true } }, { current: { fontSize: '15' } }, { history: ['private'] }]) {
    await assert.rejects(models.dispatch('appearance-propose', { ...proposal, ...extra }), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(models.dispatch('appearance-propose', { ...proposal, model: 'different' }), { code: 'CONFIG_REVISION_CONFLICT' })
  llm.onPrepare = () => { main = { ...main, provider: 'another-account' } }
  await assert.rejects(models.dispatch('appearance-propose', proposal), { code: 'CONFIG_REVISION_CONFLICT' })
  main = { provider: proposal.provider, model: proposal.model }
  llm.onPrepare = () => models.dispatch('appearance-proposal-cancel', { instanceId: proposal.instanceId, requestId: proposal.requestId })
  await assert.rejects(models.dispatch('appearance-propose', proposal), { code: 'AUXILIARY_ABORTED' })
  assert.equal(calls.length, 0)
  llm.onPrepare = undefined
  assert.deepEqual(await models.dispatch('appearance-propose', { ...proposal, instruction: '更新密钥和权限' }),
    { suggestions: [], issues: ['sensitive'] })
  assert.equal(calls.length, 0)
  llm.answer = 'invalid output'
  assert.deepEqual(await models.dispatch('appearance-propose', { ...proposal, requestId: 'retry' }), { suggestions: [], issues: ['invalid'] })
  llm.onDispatch = () => { main = { ...main, model: 'new-model' } }
  await assert.rejects(models.dispatch('appearance-propose', { ...proposal, requestId: 'late' }), { code: 'CONFIG_REVISION_CONFLICT' })
})

test('Main can be enabled before setup and never borrows a target from the request', async () => {
  const { models, records, calls, list, check } = fixture()
  const initial = await list()
  assert.equal(initial.main, null)
  assert.deepEqual(initial.items.map(item => [item.purpose, item.revision, item.source, item.enabled, item.scopes]), [
    ['classification', 0, 'main', false, []], ['summary', 0, 'main', false, []],
  ])
  assert.equal(records.size, 0)
  for (const invalid of [{ provider: 'fixture-route' }, { model: 'fixture-summary' }, { source: 'unknown' }, { source: 'custom' }]) {
    await assert.rejects(models.configure({ ...mainSummary, ...invalid }), { code: 'INVALID_INPUT' })
  }
  const saved = await models.configure(mainSummary)
  assert.deepEqual([saved.source, saved.enabled, saved.supported, saved.provider, saved.model, saved.status],
    ['main', true, true, '', '', 'missing-main'])
  assert.deepEqual((await list()).items[1], saved)
  await assert.rejects(check(), { code: 'AUXILIARY_MAIN_MISSING' })
  await assert.rejects(models.send(summaryRequest), { code: 'AUXILIARY_MAIN_MISSING' })
  assert.equal(calls.length, 0)
})

test('legacy records and their command retries keep the custom destination independently of Main', async () => {
  let main = { provider: 'fixture-route', model: 'fixture-classifier' }
  const { models, records, calls, list, check } = fixture({ resolveMain: async () => main })
  const legacy = { purpose: 'summary', enabled: true, revision: 1, provider: 'fixture-route', model: 'fixture-summary', scopes: ['main'] }
  records.set('fixture-instance:auxiliary-model:summary', legacy)
  records.set('fixture-instance:auxiliary-model:command:summary-0', legacy)
  assert.equal((await list()).items[1].source, 'custom')
  const replay = await save(models, 'summary', 'fixture-summary', ['main'])
  assert.deepEqual([replay.source, replay.revision, replay.model], ['custom', 1, 'fixture-summary'])
  await check()
  main = undefined
  const result = await models.send(summaryRequest)
  assert.equal(result.route, records.get('fixture-instance:auxiliary-model:summary').checkedRoute)
  assert.deepEqual(calls.map(call => call.model), ['fixture-summary', 'fixture-summary'])
  await assert.rejects(models.configure({ ...mainSummary, commandId: 'summary-0' }), { code: 'IDENTITY_CONFLICT' })
})

test('independent purpose settings save and reread while historical embedding settings remain read-only', async () => {
  const { models, calls, records } = fixture()
  await save(models, 'classification', 'fixture-classifier', ['feishu'])
  await save(models, 'summary', 'fixture-summary', ['main', 'router'])
  records.set('fixture-instance:auxiliary-model:embedding', { purpose: 'embedding', revision: 4, enabled: true,
    provider: 'fixture-route', model: 'fixture-embedding', scopes: ['memory'] })
  await assert.rejects(save(models, 'embedding', 'fixture-embedding', ['memory']), { code: 'AUXILIARY_UNSUPPORTED' })

  const view = await models.dispatch('auxiliary-models', { instanceId: 'fixture-instance' })
  assert.deepEqual(view.items.map(item => [item.purpose, item.provider, item.model, item.scopes, item.revision]), [
    ['classification', 'fixture-route', 'fixture-classifier', ['feishu'], 1],
    ['summary', 'fixture-route', 'fixture-summary', ['main', 'router'], 1],
    ['embedding', 'fixture-route', 'fixture-embedding', ['memory'], 4],
  ])
  const embedding = view.items.find(item => item.purpose === 'embedding')
  assert.equal(embedding.status, 'unavailable')
  assert.equal(embedding.supported, false)
  assert.equal(embedding.source, 'custom')
  assert.equal(embedding.enabled, false)
  assert.equal(embedding.checked, false)
  await assert.rejects(models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'embedding', expectedRevision: 1 }),
    { code: 'AUXILIARY_UNSUPPORTED' })
  await assert.rejects(models.send({ purpose: 'embedding', scope: 'memory', text: 'fixture', maxTokens: 8, lane: 'background',
    allowForward: true, canForward: () => true }), { code: 'AUXILIARY_UNSUPPORTED' })
  assert.equal(calls.length, 0)
  await assert.rejects(models.dispatch('auxiliary-model-save', { instanceId: 'fixture-instance', commandId: 'classification-retry',
    purpose: 'classification', expectedRevision: 0, enabled: true, provider: 'fixture-route', model: 'fixture-classifier', scopes: ['feishu'] }),
  { code: 'CONFIG_REVISION_CONFLICT' })
})

test('authorized send uses the checked provider/model, records auxiliary-usage, and never routes denied data', async () => {
  const { models, calls, records } = fixture()
  await save(models, 'classification', 'fixture-classifier', ['feishu'])
  await models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'classification', expectedRevision: 1 })
  let allowed = true
  const access = {
    purpose: 'classification', scope: 'feishu', allowForward: true,
    canForward: async (_tx, target) => { assert.equal(target.provider, 'fixture-route'); assert.equal(target.model, 'fixture-classifier'); return allowed },
    text: 'A non-sensitive fixture event', maxTokens: 64, lane: 'foreground',
  }
  const result = await models.send(access)
  assert.equal(result.text, 'The team chose a violet banner on Tuesday.')
  assert.equal(result.provider, 'fixture-route')
  assert.equal(result.model, 'fixture-classifier')
  assert.equal(calls.length, 2)
  assert.equal(calls.at(-1).provider, 'fixture-route')
  assert.equal(calls.at(-1).model, 'fixture-classifier')
  const receipt = records.get(`fixture-instance:auxiliary-usage:${result.callId}`)
  assert.equal(receipt.purpose, 'classification')
  assert.equal(receipt.lane, 'foreground')
  assert.equal(receipt.usage.totalTokens, 10)
  const view = await models.dispatch('auxiliary-models', { instanceId: 'fixture-instance' })
  assert.equal(view.items.find(item => item.purpose === 'classification').checked, true)

  allowed = false
  await assert.rejects(models.send(access), { code: 'AUXILIARY_REVOKED' })
  assert.equal(calls.length, 2)
  await assert.rejects(models.send({ ...access, scope: 'github' }), { code: 'AUXILIARY_SCOPE_DENIED' })
  assert.equal(calls.length, 2)
  await assert.rejects(models.send({ ...access, allowForward: false }), { code: 'AUXILIARY_FORWARDING_DENIED' })
  assert.equal(calls.length, 2)
})

test('Main source follows the injected Main target and pins every successful check generation', async () => {
  let main = { provider: 'fixture-route', model: 'fixture-summary' }
  const { models, records } = fixture({ resolveMain: async () => main })
  const initial = await models.dispatch('auxiliary-models', { instanceId: 'fixture-instance' })
  assert.deepEqual(initial.main, main)
  const defaultItem = initial.items.find(item => item.purpose === 'classification')
  assert.deepEqual([defaultItem.source, defaultItem.enabled, defaultItem.scopes, defaultItem.provider, defaultItem.model],
    ['main', false, [], 'fixture-route', 'fixture-summary'])

  await assert.rejects(models.dispatch('auxiliary-model-save', { instanceId: 'fixture-instance', commandId: 'classification-main-target',
    purpose: 'classification', expectedRevision: 0, enabled: true, source: 'main', provider: 'fixture-route',
    model: 'fixture-classifier', scopes: ['feishu'] }), { code: 'INVALID_INPUT' })
  await models.dispatch('auxiliary-model-save', { instanceId: 'fixture-instance', commandId: 'classification-main',
    purpose: 'classification', expectedRevision: 0, enabled: true, source: 'main', scopes: ['feishu'] })
  const saved = records.get('fixture-instance:auxiliary-model:classification')
  assert.equal(saved.source, 'main')
  assert.equal(Object.hasOwn(saved, 'provider'), false)
  assert.equal(Object.hasOwn(saved, 'model'), false)
  await models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'classification', expectedRevision: 1 })
  const original = await models.authorize({ purpose: 'classification', scope: 'feishu', allowForward: true, canForward: () => true })
  assert.match(original.route, /^[a-f0-9]{64}$/u)

  main = { provider: 'fixture-route', model: 'fixture-classifier' }
  await assert.rejects(models.authorize({ purpose: 'classification', scope: 'feishu', allowForward: true, canForward: () => true }),
    { code: 'AUXILIARY_UNCHECKED' })
  main = { provider: 'fixture-route', model: 'fixture-summary' }
  await assert.rejects(models.authorize({ purpose: 'classification', scope: 'feishu', allowForward: true, canForward: () => true }),
    { code: 'AUXILIARY_UNCHECKED' })

  await models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'classification', expectedRevision: 1 })
  const rechecked = await models.authorize({ purpose: 'classification', scope: 'feishu', allowForward: true, canForward: () => true })
  assert.notEqual(rechecked.route, original.route)
  await assert.rejects(models.authorize({ purpose: 'classification', scope: 'feishu', allowForward: true, expectedRoute: original.route,
    canForward: () => true }), { code: 'AUXILIARY_UNCHECKED' })

  main = undefined
  const missing = await models.dispatch('auxiliary-models', { instanceId: 'fixture-instance' })
  const item = missing.items.find(candidate => candidate.purpose === 'classification')
  assert.equal(missing.main, null)
  assert.deepEqual([item.source, item.enabled, item.supported, item.provider, item.model, item.status],
    ['main', true, true, '', '', 'missing-main'])
  await assert.rejects(models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'classification', expectedRevision: 1 }),
    { code: 'AUXILIARY_MAIN_MISSING' })
})

test('observed provider changes and checks cannot revive an earlier route digest', async () => {
  const { models, settings, store, records, check, list, calls } = fixture()
  await models.configure({ ...mainSummary, source: 'custom', provider: 'fixture-route', model: 'fixture-summary' })
  await check()
  const original = await store.transaction('fixture-instance', tx => models.authorizeIn(tx, summaryRequest))
  const queued = { ...summaryRequest, expectedRevision: original.revision, expectedRoute: original.route }
  settings.api = 'openai-responses'
  assert.equal((await list()).items[1].checked, false)
  assert.equal(records.get('fixture-instance:auxiliary-model:summary').checkedRoute, undefined)
  settings.api = 'openai-completions'
  await assert.rejects(models.authorize(summaryRequest), { code: 'AUXILIARY_UNCHECKED' })

  await check()
  const next = await models.authorize(summaryRequest)
  assert.notEqual(next.route, original.route)
  await assert.rejects(models.send(queued), { code: 'AUXILIARY_UNCHECKED' })
  await assert.rejects(store.transaction('fixture-instance', tx => models.authorizeIn(tx, queued)), { code: 'AUXILIARY_UNCHECKED' })
  assert.equal(calls.length, 2)
  assert.equal((await models.send({ ...queued, expectedRoute: next.route })).route, next.route)
  assert.doesNotMatch(JSON.stringify([...records.values()]), /127\.0\.0\.1|openai-completions|Private fixture notes/u)
})

test('a pending sample cannot approve a route that changed and returned during the budget wait', async () => {
  const canceled = []
  const budgets = {
    async reserve() {
      const previous = settings.baseURL
      settings.baseURL = 'http://127.0.0.1:43128/v1'
      await list()
      settings.baseURL = previous
      return 'sample'
    },
    async cancel(id) { canceled.push(id) },
    async settle() { assert.fail('The sample must stay local') },
  }
  const { models, settings, list, calls, check } = fixture({ budgets })
  await save(models, 'summary', 'fixture-summary', ['main'])
  await assert.rejects(check(), { code: 'AUXILIARY_UNCHECKED' })
  assert.deepEqual(canceled, ['sample'])
  assert.equal(calls.length, 0)
  assert.equal((await list()).items[1].checked, false)
})

test('a new Main approval during preparation or delivery cannot redirect an older send', async () => {
  let main = { provider: 'fixture-route', model: 'first' }
  const { models, llm, check, calls, records } = fixture({ resolveMain: async tx => {
    assert.equal(tx.instanceId, 'fixture-instance')
    return main
  } })
  await models.configure(mainSummary)
  await check()
  llm.onPrepare = async () => {
    delete llm.onPrepare
    main = { provider: 'second-provider', model: 'second' }
    await check()
  }
  let delivered = 0
  await assert.rejects(models.send({ ...summaryRequest, onDelivered: async () => { delivered++ } }), { code: 'CONFIG_REVISION_CONFLICT' })
  assert.equal(delivered, 0)
  await assert.rejects(models.send({ ...summaryRequest, onDelivered: async () => { await check() } }), { code: 'AUXILIARY_UNCHECKED' })
  assert.deepEqual(calls.map(call => call.model), ['first', 'second', 'second'])
  assert.ok(calls.every(call => call.text !== summaryRequest.text))
  const result = await models.send(summaryRequest)
  assert.deepEqual([result.provider, result.model], ['second-provider', 'second'])
  assert.equal(result.route, records.get('fixture-instance:auxiliary-model:summary').checkedRoute)
  assert.equal(Object.hasOwn(records.get('fixture-instance:auxiliary-model:summary'), 'provider'), false)
})

test('a route change while budget reservation is pending cancels before dispatch', async () => {
  let releaseReservation
  let markWaiting
  const waiting = new Promise(resolve => { markWaiting = resolve })
  let holdReservation = false
  let canceled = 0
  const budgets = {
    async reserve() {
      if (!holdReservation) return undefined
      holdReservation = false
      await new Promise(resolve => { releaseReservation = resolve; markWaiting() })
      return 'fixture-reservation'
    },
    async cancel() { canceled++ },
    async settle() {},
  }
  const { models, settings, calls } = fixture({ budgets })
  await save(models, 'summary', 'fixture-summary', ['main'])
  await models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'summary', expectedRevision: 1 })
  holdReservation = true
  const pending = models.send({ purpose: 'summary', scope: 'main', allowForward: true, canForward: () => true,
    text: 'Queued route fixture', maxTokens: 32, lane: 'background' })
  await waiting
  settings.baseURL = 'http://127.0.0.1:43128/v1'
  releaseReservation()
  await assert.rejects(pending, { code: 'AUXILIARY_UNCHECKED' })
  assert.deepEqual([calls.length, canceled], [1, 1])
})

test('a route change during an in-flight response prevents returning a result as approved', async () => {
  const { models, settings, llm, calls } = fixture()
  await save(models, 'summary', 'fixture-summary', ['main'])
  await models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'summary', expectedRevision: 1 })
  llm.onDispatch = () => { settings.baseURL = 'http://127.0.0.1:43128/v1' }
  await assert.rejects(models.send({ purpose: 'summary', scope: 'main', allowForward: true, canForward: () => true,
    text: 'In-flight route fixture', maxTokens: 32, lane: 'background' }), { code: 'AUXILIARY_UNCHECKED' })
  assert.equal(calls.length, 2)
  settings.baseURL = 'http://127.0.0.1:43127/v1'
  await assert.rejects(models.authorize({ purpose: 'summary', scope: 'main', allowForward: true, canForward: () => true }),
    { code: 'AUXILIARY_UNCHECKED' })
})

test('provider failures are classified without exposing upstream text or borrowing another model', async () => {
  const { models, llm, calls } = fixture()
  await save(models, 'summary', 'fixture-summary', ['main'])
  await models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'summary', expectedRevision: 1 })
  llm.failure = Object.assign(new Error('private fixture upstream detail'), { status: 401, code: 'unauthorized' })
  await assert.rejects(models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'summary', expectedRevision: 1 }), error => {
    assert.equal(error.code, 'PROVIDER_AUTH_FAILED')
    assert.doesNotMatch(error.message, /private fixture upstream detail/u)
    return true
  })
  assert.equal(calls.length, 1)
  llm.failure = null
  const request = { purpose: 'summary', scope: 'main', allowForward: true, canForward: () => true,
    text: 'fixture after failed check', maxTokens: 32, lane: 'background' }
  await assert.rejects(models.send(request), { code: 'AUXILIARY_UNCHECKED' })
  assert.equal(calls.length, 1)
})

test('preparation cannot bypass scope revocation, route changes or text capability checks', async () => {
  const { models, calls, llm, settings, records } = fixture()
  await save(models, 'summary', 'fixture-summary', ['worker'])
  const check = () => models.dispatch('auxiliary-model-check', { instanceId: 'fixture-instance', purpose: 'summary', expectedRevision: 1 })
  llm.modalities = ['image']
  await assert.rejects(check(), { code: 'AUXILIARY_INCOMPATIBLE' })
  assert.equal(calls.length, 0)
  llm.modalities = ['text']
  llm.answer = 'invalid sample'
  llm.missingUsage = true
  await assert.rejects(check(), { code: 'AUXILIARY_INCOMPATIBLE' })
  const receipts = [...records.values()].filter(record => record.callId)
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].usage.reportedCalls, 0)
  assert.doesNotMatch(JSON.stringify(receipts), /violet|invalid sample/u)
  llm.answer = undefined
  await check()
  let authorized = true
  const request = { purpose: 'summary', scope: 'worker', allowForward: true, canForward: () => authorized,
    text: 'denied fixture', maxTokens: 32, lane: 'background' }
  llm.onPrepare = () => { authorized = false }
  await assert.rejects(models.send(request), { code: 'AUXILIARY_REVOKED' })
  authorized = true
  llm.onPrepare = () => { settings.baseURL = 'http://127.0.0.1:43128/v1' }
  await assert.rejects(models.send(request), { code: 'AUXILIARY_UNCHECKED' })
  assert.equal(calls.length, 2)
})

test('local Host dispatch and public DSH prepared calls send only checked, authorized data to loopback', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), '.dsh-test-auxiliary-'))
  const databasePath = join(root, 'state.sqlite')
  const requests = []
  let native, host, store
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    requests.push(body)
    response.end(body.model === 'classifier' ? '{"kind":"request"}' : 'The violet banner goes up Tuesday.')
  })
  t.after(async () => {
    await store?.close()
    await host?.close()
    await native?.fiber.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/fixture`
  native = await nativeContext(join(root, 'sessions'), async function* (options) {
    const body = JSON.stringify({ model: options.model, text: options.messages[0].content[0].text })
    const response = await fetch(url, { method: 'POST', body, signal: options.signal })
    yield* textResponse(await response.text(), { inputTokens: 7, outputTokens: 3, totalTokens: 10 })
  })
  const instanceId = 'fixture'
  const route = model => ({ provider: 'mock', model })
  host = await createProductHost(native, { databasePath, instanceId, main: route('main'), router: route('router'), worker: route('worker') })
  const initial = await host.dispatch('settings', { instanceId })
  const config = { instanceId, commandId: 'classification-on', purpose: 'classification', enabled: true, expectedRevision: 0,
    ...route('classifier'), scopes: ['github'] }
  await assert.rejects(host.dispatch('auxiliary-model-save', config, { id: 'remote' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const saved = await host.dispatch('auxiliary-model-save', config)
  assert.equal(saved.status, 'unchecked')
  assert.deepEqual(await host.dispatch('auxiliary-model-save', config), saved)
  const check = { instanceId, purpose: 'classification', expectedRevision: 1 }
  await assert.rejects(host.dispatch('auxiliary-model-check', { ...check, text: 'denied fixture' }), { code: 'INVALID_INPUT' })
  assert.equal(requests.length, 0)
  assert.equal((await host.dispatch('auxiliary-model-check', check)).status, 'ready')
  await host.dispatch('auxiliary-model-save', { ...config, ...route('compressor'), commandId: 'summary-on', purpose: 'summary', scopes: ['main'] })
  await host.dispatch('auxiliary-model-check', { ...check, purpose: 'summary' })
  assert.equal((await host.dispatch('auxiliary-models', { instanceId })).items.filter(item => item.checked).length, 2)
  store = await SqliteStorage.open(databasePath)
  const models = new AuxiliaryModels(store, instanceId, native)
  const request = { purpose: 'classification', scope: 'github', text: 'denied fixture', maxTokens: 64,
    lane: 'background', allowForward: true, canForward: () => true }
  await assert.rejects(models.send({ ...request, allowForward: false }), { code: 'AUXILIARY_FORWARDING_DENIED' })
  await assert.rejects(models.send({ ...request, canForward: () => false }), { code: 'AUXILIARY_REVOKED' })
  await assert.rejects(models.send({ ...request, scope: 'im' }), { code: 'AUXILIARY_SCOPE_DENIED' })
  await models.send({ ...request, text: 'authorized fixture' })
  await host.dispatch('auxiliary-model-save', { ...config, commandId: 'classification-off', enabled: false, expectedRevision: 1 })
  await assert.rejects(models.send(request), { code: 'AUXILIARY_DISABLED' })
  assert.deepEqual(requests.map(item => item.model), ['classifier', 'compressor', 'classifier'])
  assert.match(requests[0].text, /Classify/u)
  assert.match(requests[1].text, /violet/u)
  assert.equal(requests[2].text, 'authorized fixture')
  assert.doesNotMatch(JSON.stringify(requests), /denied fixture/u)
  const usage = await host.dispatch('product-usage', { instanceId })
  assert.equal(usage.purposes.classification.calls, 2)
  assert.equal(usage.purposes.summary.totalTokens, 10)
  assert.equal(usage.roles.auxiliary.totalTokens, 30)
  assert.doesNotMatch(JSON.stringify(usage), /authorized fixture|denied fixture|violet/u)
  const current = await host.dispatch('settings', { instanceId })
  assert.equal(current.revision, initial.revision)
  assert.deepEqual(current.roles, initial.roles)
})
