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

function fixture() {
  const calls = []
  const settings = { api: 'openai-completions', baseURL: 'http://127.0.0.1:43127/v1' }
  const llm = {
    failure: null,
    listProviders: () => [{ id: 'fixture-route', name: 'Loopback fixture' }],
    listModels: async () => [{ id: 'fixture-classifier', name: 'Classifier' }, { id: 'fixture-summary', name: 'Summary' }, { id: 'fixture-embedding' }],
    listConfigurableProviders: () => [{ provider: 'fixture-route', settingsNs: 'llm-pi-ai', settingsPath: [], defaultBaseURL: settings.baseURL }],
    async prepareCall(config) {
      if (this.failure) throw this.failure
      await this.onPrepare?.()
      return {
        config,
        inputModalities: this.modalities ?? ['text'],
        stream: options => (async function* () {
          const text = options.messages.at(-1).content[0].text
          calls.push({ provider: options.provider, model: options.model, text })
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
  return { models: new AuxiliaryModels(storage(records), 'fixture-instance', context), calls, llm, records, settings }
}

async function save(models, purpose, model, scopes, enabled = true, expectedRevision = 0) {
  return models.dispatch('auxiliary-model-save', { instanceId: 'fixture-instance', commandId: `${purpose}-${expectedRevision}`,
    purpose, expectedRevision, enabled, provider: 'fixture-route', model, scopes })
}

test('independent purpose settings save and reread while embedding remains explicitly unsupported', async () => {
  const { models, calls } = fixture()
  await save(models, 'classification', 'fixture-classifier', ['feishu'])
  await save(models, 'summary', 'fixture-summary', ['main', 'router'])
  await save(models, 'embedding', 'fixture-embedding', ['memory'])

  const view = await models.dispatch('auxiliary-models', { instanceId: 'fixture-instance' })
  assert.deepEqual(view.items.map(item => [item.purpose, item.provider, item.model, item.scopes, item.revision]), [
    ['classification', 'fixture-route', 'fixture-classifier', ['feishu'], 1],
    ['summary', 'fixture-route', 'fixture-summary', ['main', 'router'], 1],
    ['embedding', 'fixture-route', 'fixture-embedding', ['memory'], 1],
  ])
  const embedding = view.items.find(item => item.purpose === 'embedding')
  assert.equal(embedding.status, 'unavailable')
  assert.equal(embedding.supported, false)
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
