import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: [fileURLToPath(new URL('../src/product-providers.ts', import.meta.url))],
  platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?provider-readiness', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { createProductProviders } = await import(entry).finally(() => loader.deregister())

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
