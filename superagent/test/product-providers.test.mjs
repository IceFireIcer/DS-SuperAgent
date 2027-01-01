import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProductProviders } from '../dist/product-providers.js'
import { textResponse } from '../dev/native-mock.mjs'

test('custom providers are added, discovered, saved and removed through the DSH settings seams', async () => {
  const user = { providers: {} }
  const base = {}
  const keys = new Map()
  let revision = 4
  const mutations = []
  const known = { provider: 'relay-known', displayName: 'Relay Known', defaultBaseURL: 'https://relay.example/private-route/v1',
    settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'relay-known'] }
  const mock = { provider: 'mock', displayName: 'Mock Provider', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'mock'] }
  const providers = () => {
    const declared = Object.keys(user.providers).filter(id => id !== 'mock').map(id => ({ provider: id,
      displayName: user.providers[id].displayName ?? id, settingsNs: 'llm-pi-ai', settingsPath: ['providers', id], declared: true }))
    return [known, mock, ...declared]
  }
  const value = () => ({ providers: { ...base.providers, ...user.providers, mock: { apiKeyEnv: 'MOCK_API_KEY' } } })
  const settings = {
    describe: () => [{ ns: 'llm-pi-ai', value: value(), user, base, revision }],
    mutate: async (ns, operations, expected) => {
      mutations.push({ ns, operations, expected })
      if (expected !== undefined && expected !== revision) throw new Error('stale')
      for (const operation of operations) {
        const target = operation.path[0] === 'providers' ? user.providers : undefined
        const id = operation.path[1]
        if (!target || !id) continue
        if (operation.op === 'unset') delete target[id]
        else if (operation.path.length === 2) target[id] = operation.value
        else target[id] = { ...target[id], [operation.path[2]]: operation.value }
      }
      revision += 1
    },
  }
  const credentials = {
    describe: async reference => ({ configured: keys.has(reference), writable: true }),
    set: async (reference, secret) => keys.set(reference, secret),
    unset: async reference => keys.delete(reference),
  }
  const llm = {
    listConfigurableProviders: providers,
    listModels: async provider => provider === 'mock' ? [{ id: 'main' }] : provider === 'my-gateway'
      ? [{ id: 'relay-large', name: 'Relay Large' }] : [],
    discoverModels: async (_ns, request) => {
      assert.equal(request.baseURL, 'https://relay.example/v1')
      assert.equal(request.api, 'openai-completions')
      assert.equal(request.apiKey, 'sk-relay-test')
      return [{ id: 'relay-large', name: 'Relay Large' }, { id: 'relay-small', name: 'Relay Small' }]
    },
  }
  const context = { get: name => name === 'settings' ? settings : name === 'credentials' ? credentials : name === 'llm' ? llm : undefined }
  const product = createProductProviders(context)

  const initial = await product.providersView()
  assert.equal(initial.available, true)
  assert.deepEqual(initial.addable.filter(entry => !entry.preset).map(entry => entry.id), ['relay-known'])
  const presets = initial.addable.filter(entry => entry.preset)
  assert.equal(presets.length, 19)
  assert.deepEqual(presets.filter(entry => entry.sponsored).map(entry => entry.id), ['xgit'])
  const xgit = presets.find(entry => entry.id === 'xgit')
  assert.equal(typeof xgit.popular, 'number')
  assert.equal(xgit.api, 'openai-responses')
  assert.equal(xgit.endpoint, 'https://git.xztoken.top/v1')
  assert.equal(xgit.keyUrl, 'https://git.xztoken.top/register?aff=5Y7LG3DT4UHM')
  const template = await product.providerDetail({ provider: 'xgit' })
  assert.equal(template.sponsored, true)
  assert.equal(template.keyUrl, xgit.keyUrl)
  assert.equal(template.api.value, xgit.api)
  assert.equal(template.baseURL.value, xgit.endpoint)
  const ordinary = presets.find(entry => entry.id === 'modelgo')
  assert.equal(ordinary.keyUrl, 'https://modelgo.ai/')
  assert.equal(ordinary.popular, undefined)
  assert.equal(ordinary.sponsored, undefined)
  assert.equal(initial.addable[0].endpoint, 'https://relay.example/…/v1')
  assert.doesNotMatch(JSON.stringify(initial.addable), /private-route/u)
  assert.equal(initial.providers.find(entry => entry.id === 'mock').key.configured, false)

  const discovered = await product.discoverModels({ baseURL: 'https://relay.example/v1', api: 'openai-completions', key: 'sk-relay-test' })
  assert.deepEqual(discovered.map(model => model.id), ['relay-large', 'relay-small'])

  const added = await product.addProvider({ custom: true, provider: 'my-gateway', name: 'My Gateway',
    baseURL: 'https://relay.example/v1', api: 'openai-completions', key: 'sk-relay-test',
    models: [{ id: 'relay-large', name: 'Relay Large' }] })
  assert.equal(added.providers.find(entry => entry.id === 'my-gateway').name, 'My Gateway')
  assert.match(added.providers.find(entry => entry.id === 'my-gateway').destination, /^[a-f0-9]{64}$/u)
  assert.equal(user.providers['my-gateway'].apiKeyEnv, 'MY_GATEWAY_API_KEY')
  assert.equal(keys.get('MY_GATEWAY_API_KEY'), 'sk-relay-test')
  assert.equal(mutations[0].operations[0].path.join('.'), 'providers.my-gateway')

  const saved = await product.saveProviderModels({ provider: 'my-gateway', revision: added.revision,
    models: [{ id: 'relay-large', name: 'Relay Large' }, { id: 'relay-small', name: 'Relay Small' }] })
  assert.deepEqual(user.providers['my-gateway'].models.map(model => model.id), ['relay-large', 'relay-small'])
  assert.equal(saved.providers.find(entry => entry.id === 'my-gateway').models.length, 2)
  assert.deepEqual(saved.providers.find(entry => entry.id === 'my-gateway').models.map(model => model.id), ['relay-large', 'relay-small'])

  const uses = [{ kind: 'role', id: 'main', name: 'Main', provider: 'my-gateway', model: 'relay-small', revision: 1 }]
  const editing = createProductProviders(context, { references: async () => uses })
  const detail = await editing.providerDetail({ provider: 'my-gateway' })
  assert.equal(detail.references[0].id, 'main')
  assert.doesNotMatch(JSON.stringify(detail), /MY_GATEWAY_API_KEY|sk-relay-test/u)
  const patch = { provider: 'my-gateway', revision: saved.revision, impact: detail.impact,
    models: [{ id: 'relay-large', contextWindow: 262144, maxTokens: 8192, input: ['text', 'image'], reasoningEfforts: { high: 'high' } }] }
  uses.push({ kind: 'pool', id: 'alternate', name: 'Pool', provider: 'my-gateway', model: 'relay-large', revision: 2 })
  await assert.rejects(editing.updateProvider(patch), { code: 'CONFIG_REVISION_CONFLICT' })
  assert.equal(user.providers['my-gateway'].models.length, 2)
  const latest = await editing.providerDetail({ provider: 'my-gateway' })
  await editing.updateProvider({ ...patch, impact: latest.impact })
  assert.deepEqual((await editing.providerDetail({ provider: 'my-gateway' })).models.user, patch.models)
  await assert.rejects(editing.updateProvider({ ...patch, impact: latest.impact }), { code: 'CONFIG_REVISION_CONFLICT' })

  const removed = await product.removeProvider('my-gateway')
  assert.equal(removed.providers.some(entry => entry.id === 'my-gateway'), false)
  assert.equal('my-gateway' in user.providers, false)
  assert.equal(keys.has('MY_GATEWAY_API_KEY'), false)
})

test('provider input refuses a credential-shaped key and an invalid endpoint', async () => {
  const context = {
    get: name => name === 'settings' ? {
      describe: () => [{ ns: 'llm-pi-ai', value: { providers: {} }, user: { providers: {} }, revision: 1 }],
      mutate: async () => {},
    } : name === 'credentials' ? {
      describe: async () => ({ configured: false, writable: true }), set: async () => {}, unset: async () => {},
    } : name === 'llm' ? { listConfigurableProviders: () => [], listModels: async () => [], discoverModels: async () => [] } : undefined,
  }
  const product = createProductProviders(context)
  await assert.rejects(product.addProvider({ provider: 'relay', custom: true, baseURL: 'not-a-url',
    api: 'openai-completions', key: 'sk-good', models: [{ id: 'a' }] }), /http or https/u)
  await assert.rejects(product.addProvider({ provider: 'relay', custom: true, baseURL: 'https://relay.example/v1',
    api: 'openai-completions', key: 'NAME=value', models: [{ id: 'a' }] }), /NAME=value/u)
})

function configuredProvider() {
  const profile = { api: 'openai-responses', baseURL: 'https://relay.example/private-path/v1',
    apiKeyEnv: 'TEST_REFERENCE', headers: { 'X-Test': 'fixture-only' }, models: [{ id: 'family/model', name: 'Display name' }] }
  const section = { ns: 'llm-pi-ai', value: { providers: { relay: profile } }, revision: 7 }
  const entry = { provider: 'relay', settingsPath: ['providers', 'relay'], settingsNs: section.ns, declared: true }
  const requests = []
  const llm = {
    listConfigurableProviders: () => [entry],
    listModels: async () => profile.models,
    discoverModels: async (namespace, request) => { requests.push({ namespace, request }); return profile.models },
    stream: async function* (request) { requests.push(request); yield* textResponse('fixture-response') },
  }
  const services = { llm, credentials: { describe: async () => ({ configured: true }) },
    settings: { describe: options => { assert.deepEqual(options, { redactSecrets: true }); return [section] } } }
  const product = createProductProviders({ get: name => services[name] })
  return { product, llm, profile, entry, section, requests }
}

const selected = { provider: 'relay', model: 'family/model', revision: 7 }

test('provider views show the saved protocol and model mapping while keeping connection details private', async () => {
  const { product, llm, profile, entry, requests } = configuredProvider()
  const view = await product.providersView()
  assert.equal(view.revision, 7)
  const [provider] = view.providers
  assert.equal(provider.endpoint, 'https://relay.example/…/v1')
  assert.equal(provider.api, 'openai-responses')
  assert.equal(provider.checkable, true)
  assert.deepEqual(provider.models, [{ id: 'family/model', name: 'Display name', ref: 'relay/family/model' }])
  assert.doesNotMatch(JSON.stringify(view), /TEST_REFERENCE|fixture-only|private-path/u)
  assert.deepEqual(requests, [])

  profile.baseURL = 'https://private-user:private-password@relay.example/private-path?private-query#private-fragment'
  entry.error = 'Invalid protocol. private-diagnostic'
  delete profile.apiKeyEnv
  llm.listModels = async () => { throw new Error('private-diagnostic') }
  const repaired = await product.providersView()
  assert.deepEqual(repaired.providers[0].models, provider.models)
  assert.equal(repaired.providers[0].checkable, false)
  assert.deepEqual(repaired.providers[0].declaredModels, provider.models)
  assert.doesNotMatch(JSON.stringify(repaired), /private-|fixture-only/u)
  assert.ok(repaired.providers[0].error)
})

test('discovery validates drafts and uses only the selected saved provider for refresh', async () => {
  const { product, profile, requests } = configuredProvider()
  const draft = { api: 'openai-completions', baseURL: 'https://other.example/v1', key: 'fixture-only' }
  await assert.rejects(product.discoverModels({ ...draft, api: 'unsupported' }), { code: 'PROVIDER_PROTOCOL_MISMATCH' })
  await assert.rejects(product.discoverModels({ ...draft, provider: 'removed' }), { code: 'INVALID_INPUT' })
  for (const baseURL of ['https://example.test/v1?key=private', 'https://user:private@example.test/', 'https://example.test/#private']) {
    await assert.rejects(product.discoverModels({ ...draft, baseURL }), { code: 'INVALID_INPUT' })
  }
  assert.deepEqual(requests, [])
  await product.discoverModels({ ...draft, provider: 'relay' })
  assert.deepEqual(requests, [{ namespace: 'llm-pi-ai', request: { provider: 'relay', baseURL: profile.baseURL, api: profile.api } }])
  profile.api = 'unrecognized'
  await assert.rejects(product.discoverModels({ provider: 'relay' }), { code: 'PROVIDER_PROTOCOL_MISMATCH' })
  assert.equal(requests.length, 1)
})

test('a model check requires the selected route and revision, including changes during catalog loading', async () => {
  const { product, llm, section, requests } = configuredProvider()
  await assert.rejects(product.checkProviderModel({ ...selected, provider: 'removed' }), { code: 'INVALID_INPUT' })
  await assert.rejects(product.checkProviderModel({ ...selected, revision: 6 }), { code: 'CONFIG_REVISION_CONFLICT' })
  await assert.rejects(product.checkProviderModel({ ...selected, model: 'Display name' }), { code: 'MODEL_NOT_FOUND' })
  const list = llm.listModels
  llm.listModels = async () => { section.revision++; return list() }
  await assert.rejects(product.checkProviderModel(selected), { code: 'CONFIG_REVISION_CONFLICT' })
  assert.deepEqual(requests, [])
  llm.listModels = list
  const result = await product.checkProviderModel({ ...selected, revision: 8, text: 'private-input', baseURL: 'https://other.example' })
  assert.deepEqual(result, { ...selected, revision: 8, api: 'openai-responses', endpoint: 'https://relay.example/…/v1' })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].model, selected.model)
  assert.equal(requests[0].provider, selected.provider)
  assert.equal(requests[0].messages.length, 1)
  assert.doesNotMatch(JSON.stringify([result, requests]), /private-|fixture-response|other\.example|TEST_REFERENCE/u)
  llm.stream = async function* () {
    section.revision++
    yield* textResponse('stale-result')
  }
  await assert.rejects(product.checkProviderModel({ ...selected, revision: 8 }), { code: 'CONFIG_REVISION_CONFLICT' })
})

test('model discovery and DSH stream failures return actionable, bounded diagnostics without upstream text', async () => {
  const { product, llm } = configuredProvider()
  for (const [failure, code, guidance] of [
    [{ status: 404, message: 'No route' }, 'PROVIDER_PROTOCOL_MISMATCH', /protocol/u],
    [{ status: 404, code: 'model_not_found' }, 'MODEL_NOT_FOUND', /model ID/u],
    [{ message: 'The model `fixture` does not exist' }, 'MODEL_NOT_FOUND', /model ID/u],
    [{ status: 503 }, 'PROVIDER_UNAVAILABLE', /try again/u],
    [{ code: 'NETWORK_ERROR' }, 'PROVIDER_UNAVAILABLE', /try again/u],
    [{ code: 'AUTH' }, 'PROVIDER_AUTH_FAILED', /API key/u],
    [{ code: 'ACCOUNT_SIGN_IN_REQUIRED' }, 'PROVIDER_AUTH_FAILED', /Sign in/u],
    [{ code: 'HTTP_401' }, 'PROVIDER_AUTH_FAILED', /API key/u],
    [{ code: 'MODEL_UNSUPPORTED' }, 'MODEL_NOT_FOUND', /model ID/u],
    [{ code: 'RATE_LIMIT' }, 'PROVIDER_UNAVAILABLE', /try again/u],
    [{ code: 'INVALID_CREDENTIAL' }, 'PROVIDER_AUTH_FAILED', /API key/u],
    [{ code: 'UNKNOWN' }, 'PROVIDER_REQUEST_FAILED', /provider settings/u],
  ]) {
    const detail = { ...failure, message: `${failure.message ?? ''} private-diagnostic https://private.example/` }
    llm.discoverModels = async () => { throw Object.assign(new Error('private-outer'), { failure: detail }) }
    llm.stream = async function* () { yield { type: 'finish', reason: { kind: 'error', failure: detail } } }
    for (const operation of [() => product.discoverModels({ provider: 'relay' }), () => product.checkProviderModel(selected)]) {
      await assert.rejects(operation, error => {
        assert.equal(error.code, code)
        assert.match(error.message, guidance)
        assert.doesNotMatch(error.message, /private/u)
        return true
      })
    }
  }
  llm.stream = async function* () { yield { type: 'finish', reason: { kind: 'stop' } } }
  await assert.rejects(product.checkProviderModel(selected), { code: 'PROVIDER_PROTOCOL_MISMATCH' })
})

test('DeepSeek account models follow the live catalog and only the official API route takes a key', async () => {
  const official = 'deepseek-official'
  const account = 'deepseek-account'
  const live = [{ id: official, name: 'API' }, { id: account, name: 'Account' }]
  const directory = [{ provider: official, settingsNs: 'llm-deepseek', settingsPath: [], displayName: 'API' }]
  const section = { ns: 'llm-deepseek', value: { models: [{ id: 'unlisted' }] } }
  const keys = new Set()
  let signedIn = false
  const services = {
    credentials: {
      describe: async ref => {
        assert.equal(ref, 'DEEPSEEK_API_KEY')
        return { configured: keys.has(ref), writable: true, preview: 'hidden-preview' }
      },
      set: async ref => keys.add(ref), unset: async ref => keys.delete(ref),
    },
    settings: { describe: () => [section], mutate: () => assert.fail('The default key needs no configuration edit') },
    llm: {
      listProviders: () => live, listConfigurableProviders: () => directory,
      listModels: async id => (id === account ? signedIn : keys.size > 0) ? [{ id: 'deepseek-flash', name: 'Flash' }] : [],
    },
  }
  const product = createProductProviders({ get: name => services[name] })
  const before = await product.providersView()
  assert.deepEqual(before.providers.map(provider => provider.id), [official])
  assert.deepEqual(before.providers[0].models, [])
  assert.deepEqual(before.providers[0].key, { configured: false, writable: true })
  signedIn = true
  const signedInView = await product.providersView()
  assert.equal(signedInView.providers.find(row => row.id === account).key, null)
  directory.push({ provider: account, settingsNs: 'llm-deepseek-account', settingsPath: [], displayName: 'Account' })
  await assert.rejects(product.setProviderKey(account, 'fixture-only'), { code: 'INVALID_INPUT' })
  await product.setProviderKey(official, 'fixture-only')
  assert.deepEqual([...keys], ['DEEPSEEK_API_KEY'])
  const catalog = await product.providerCatalog()
  assert.equal(catalog.find(row => row.id === account).key, undefined)
  assert.equal(catalog.find(row => row.id === official).models[0].model, 'deepseek-flash')
  assert.doesNotMatch(JSON.stringify(catalog), /fixture-only|hidden-preview|API_KEY|unlisted/u)
  signedIn = false
  await product.setProviderKey(official, null)
  assert.deepEqual((await product.providerCatalog()).map(row => row.id), [official])
})

test('a signed-in account with no models, an expired account and failed discovery remain distinguishable', async () => {
  let error
  const account = 'deepseek-account'
  const services = {
    deepseekAccount: { getState: async () => ({ status: 'credential-stored' }) },
    settings: { describe: () => [] }, credentials: {},
    llm: {
      listConfigurableProviders: () => [], listProviders: () => [{ id: account, name: 'DeepSeek Account' }],
      async listModels() { if (error) throw error; return [] },
    },
  }
  const providers = createProductProviders({ get: name => services[name] })
  for (const read of [providers.providerCatalog, async () => (await providers.providersView()).providers]) {
    error = undefined
    const [empty] = await read()
    assert.equal(empty.signedIn, true)
    assert.deepEqual(empty.models, [])
    error = { code: 'ACCOUNT_TOKEN_INVALID' }
    const [expired] = await read()
    assert.equal(expired.signedIn, false)
    assert.equal(expired.errorCode, 'PROVIDER_AUTH_FAILED')
    error = { status: 503 }
    const [failed] = await read()
    assert.equal(failed.signedIn, true)
    assert.equal(failed.errorCode, 'PROVIDER_UNAVAILABLE')
  }
})

test('native authentication stays reference-free until a key is explicitly bound', async () => {
  const { product, entry, section, profile } = configuredProvider()
  entry.declared = false
  entry.nativeAuth = { env: ['RELAY_ENDPOINT'], oauth: true }
  entry.baseURLEnv = ['RELAY_ENDPOINT']
  delete profile.apiKeyEnv
  assert.equal((await product.providersView()).providers[0].key, null)
  await assert.rejects(product.setProviderKey('relay', 'fixture-only'), { code: 'INVALID_INPUT' })
  entry.nativeAuth.env.push('RELAY_API_KEY')
  assert.equal((await product.providersView()).providers[0].key.optional, true)
  section.value = { providers: {} }
  assert.equal((await product.providersView()).addable[0].acceptsKey, true)
})
