import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents:
  "export { createProductProviders } from './product-providers.ts'; export { createGatewayRecovery } from './gateway-recovery.ts'; export { RoleConfigStore } from './config.ts'" },
  platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?provider-readiness', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { createProductProviders, createGatewayRecovery, RoleConfigStore } = await import(entry).finally(() => loader.deregister())

test('gateway recovery commits defaults, explicit roles and auxiliary routes once across a power interruption', async t => {
  const { SqliteStorage } = await import('../dist/storage.js')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = await mkdtemp(join(tmpdir(), '.dsh-test-recovery-'))
  const path = join(root, 'state.sqlite')
  const marker = Symbol.for('ds-superagent.gateway-recovery')
  const previous = process.env.DS_SUPERAGENT_APP
  process.env.DS_SUPERAGENT_APP = '1'
  let storage = await SqliteStorage.open(path)
  t.after(async () => {
    delete globalThis[marker]
    if (previous === undefined) delete process.env.DS_SUPERAGENT_APP
    else process.env.DS_SUPERAGENT_APP = previous
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  const official = 'deepseek-official'
  const role = (name, provider, model) => ({ name, model: { provider, model }, instructions: '', skills: [] })
  const defaults = { main: role('Main', official, 'a'),
    router: { ...role('Router', 'pokexiao', 'independent'), modelSource: 'custom' },
    worker: { ...role('Worker', official, 'b'), modelSource: 'custom' } }
  const route = { api: 'anthropic-messages', baseURL: 'https://gateway.invalid', apiKeyEnv: 'GATEWAY_REFERENCE', models: ['a', 'b', 'c'].map(id => ({ id })) }
  const provider = 'recovered'
  const plan = { identity: 'fixture', provider, target: route.baseURL, api: route.api, models: route.models }
  const calls = []
  let fail = true
  const services = {
    launchEnvironment: { get: () => ({ value: JSON.stringify(plan) }) },
    settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: { recovered: route } }, revision: 1 }] },
    credentials: { describe: async name => ({ configured: name === route.apiKeyEnv }) },
    llm: {
      listConfigurableProviders: () => [{ provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider] }],
      listModels: async () => route.models,
      async *stream(request) {
        calls.push([request.provider, request.model])
        if (fail && request.model === 'b') throw Object.assign(new Error('internal'), { status: 401 })
        yield { type: 'block-end', block: { type: 'text', text: 'OK' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const context = { get: name => services[name] }
  const product = createProductProviders(context)
  for (const instance of ['virtual', 'explicit']) {
    const store = () => new RoleConfigStore(storage, instance, defaults)
    const open = () => createGatewayRecovery(context, product, storage, instance, () => store().ensure())
    await storage.transaction(instance, async tx => {
      if (instance === 'explicit') await store().write(tx, 1, defaults)
      await tx.insert('auxiliary-model', 'classification', { source: 'main', revision: 2, enabled: true, checkedRoute: 'old' })
      await tx.insert('auxiliary-model', 'summary', { source: 'custom', provider: official, model: 'c', revision: 3, checkedRoute: 'old' })
    })
    calls.length = 0
    fail = true
    globalThis[marker] = () => { throw new Error('power interruption') }
    const migrate = open()
    const initial = await migrate.status()
    assert.deepEqual(initial.affected.map(item => item.name), ['main', 'worker', 'classification', 'summary'])
    await assert.rejects(migrate.restore(initial.token), { code: 'PROVIDER_AUTH_FAILED' })
    assert.deepEqual((await store().ensure()).roles, defaults)
    fail = false
    await assert.rejects(migrate.restore(initial.token), { code: 'INVALID_CONFIG' })
    await storage.close()
    storage = await SqliteStorage.open(path)
    let completed = 0
    globalThis[marker] = () => { completed++ }
    const restart = open()
    assert.equal((await restart.status()).restored, true)
    assert.equal((await restart.status()).restored, true)
    assert.equal(completed, 1)
    const saved = await store().ensure()
    assert.equal(saved.revision, instance === 'explicit' ? 3 : 2)
    assert.deepEqual(saved.roles.router, defaults.router)
    assert.equal(saved.roles.worker.model.provider, provider)
    assert.equal(saved.roles.main.model.provider, provider)
    await storage.transaction(instance, async tx => {
      assert.deepEqual(await tx.get('auxiliary-model', 'classification'), { source: 'main', revision: 3, enabled: true })
      assert.deepEqual(await tx.get('auxiliary-model', 'summary'), { source: 'custom', provider, model: 'c', revision: 4 })
    })
    assert.deepEqual(calls, ['a', 'b', 'a', 'b', 'c'].map(model => [provider, model]))
  }
})

test('the official row shows its origin and checks only the selected DSH route', async () => {
  const provider = 'deepseek-official'
  const model = 'deepseek-flash'
  const calls = []
  const section = { ns: 'llm-deepseek', value: { baseURL: 'https://api.deepseek.com/anthropic', apiKeyEnv: 'OFFICIAL_REFERENCE' } }
  const services = {
    settings: { describe: () => [section, { ns: 'llm-pi-ai', revision: 2 }] },
    credentials: { describe: async ref => ({ configured: ref === 'OFFICIAL_REFERENCE' }) },
    llm: {
      listConfigurableProviders: () => [{ provider, settingsNs: section.ns, settingsPath: [] }],
      listProviders: () => [{ id: provider }],
      listModels: async id => { calls.push(['models', id]); return [{ id: model }] },
      async *stream(request) {
        calls.push(['check', request.provider, request.model])
        yield { type: 'block-end', block: { type: 'text', text: 'OK' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const product = createProductProviders({ get: name => services[name] })
  const { providers: [row], revision } = await product.providersView()
  assert.equal(row.endpoint, 'https://api.deepseek.com')
  assert.equal(row.checkable, true)
  const checked = await product.checkProviderModel({ provider, model, revision, baseURL: 'https://ignored.invalid' })
  assert.equal(checked.endpoint, row.endpoint)
  assert.deepEqual(calls, [['models', provider], ['models', provider], ['check', provider, model]])
  section.value.apiKeyEnv = 'DS_SUPERAGENT_PENDING_FIXTURE'
  await assert.rejects(product.checkProviderModel({ provider, model, revision }), { code: 'INVALID_CONFIG' })
  await assert.rejects(product.setProviderKey(provider, 'fixture'), { code: 'INVALID_CONFIG' })
  assert.deepEqual((await product.providerCatalog())[0].models, [])
  assert.equal(calls.length, 3)
})

test('a shared reference permits neither discovery, check nor deletion through either route', async () => {
  const providers = Object.fromEntries(['relay', 'other'].map(provider => [provider, {
    baseURL: 'https://' + provider + '.invalid', apiKeyEnv: 'RELAY_API_KEY', models: [{ id: 'chat' }],
  }]))
  const services = {
    credentials: { describe: async () => ({ configured: true, writable: true }), unset: () => assert.fail('shared reference removed') },
    settings: {
      describe: () => [{ ns: 'llm-pi-ai', value: { providers }, user: { providers }, revision: 1 }],
      mutate: async (_ns, [op]) => { delete providers[op.path[1]] },
    },
    llm: {
      listConfigurableProviders: () => Object.keys(providers).map(provider => ({ provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider] })),
      listProviders: () => Object.keys(providers).map(id => ({ id })),
      listModels: async () => [{ id: 'chat' }],
    },
  }
  const product = createProductProviders({ get: name => services[name] })
  for (const provider of Object.keys(providers)) {
    const denied = { code: 'PROVIDER_AUTH_FAILED' }
    await assert.rejects(product.discoverModels({ provider }), denied)
    await assert.rejects(product.checkProviderModel({ provider, model: 'chat', revision: 1 }), denied)
    await assert.rejects(product.setProviderKey(provider, null), denied)
  }
  await product.removeProvider('relay')
  assert.deepEqual(Object.keys(providers), ['other'])
})

test('provider catalog distinguishes empty and unavailable services without exposing their diagnostics', async () => {
  const llm = {
    listConfigurableProviders: () => [],
    listProviders: () => [{ id: 'empty' }, { id: 'unavailable' }, { id: 'deepseek-account' }],
    async listModels(id) {
      if (id === 'unavailable') throw Object.assign(new Error('private diagnostic'), { status: 503 })
      return []
    },
  }
  const product = createProductProviders({ get: name => name === 'llm' ? llm : undefined })
  assert.deepEqual(await product.providerCatalog(), [
    { id: 'empty', name: 'empty', models: [] },
    { id: 'unavailable', name: 'unavailable', models: [], errorCode: 'PROVIDER_UNAVAILABLE' },
  ])
})

test('an added provider survives a failed read and is visible to a new service without repeating the write', async () => {
  const providers = {}
  let mutations = 0
  let unavailable = false
  const settings = {
    describe() {
      if (unavailable) throw new Error('View unavailable')
      return [{ ns: 'llm-pi-ai', value: { providers }, user: { providers }, revision: 1 + mutations }]
    },
    async mutate(namespace, [change], revision) {
      assert.equal(namespace, 'llm-pi-ai')
      assert.equal(revision, 1)
      providers[change.path[1]] = change.value
      mutations++
      unavailable = true
    },
  }
  const llm = {
    listConfigurableProviders: () => Object.keys(providers).map(provider => ({ provider, settingsNs: 'llm-pi-ai',
      settingsPath: ['providers', provider], declared: true })),
    listProviders: () => Object.keys(providers).map(id => ({ id })),
    listModels: async id => providers[id].models,
  }
  const services = { settings, llm, credentials: { describe: async () => ({ configured: false }) } }
  const context = { get: name => services[name] }
  const result = await createProductProviders(context).addProvider({ custom: true, provider: 'fixture',
    baseURL: 'https://fixture.invalid/v1', api: 'openai-completions', models: [{ id: 'chat' }] })
  assert.deepEqual(result, { saved: true, refreshRequired: true })
  unavailable = false
  const restored = await createProductProviders(context).providersView()
  assert.equal(restored.providers[0].models[0].ref, 'fixture/chat')
  assert.equal(mutations, 1)
})
