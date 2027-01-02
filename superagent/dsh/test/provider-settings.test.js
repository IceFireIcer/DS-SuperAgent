import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { ProviderSettingsPage } from '../src/client/provider-settings.js'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

const protocols = ['openai-completions', 'openai-responses', 'anthropic-messages']
const models = [{ id: 'family/chat', name: 'Chat' }, { id: 'family/reply', name: 'Reply' }]
  .map(model => ({ ...model, ref: `relay/${model.id}` }))
const relay = { id: 'relay', name: 'Relay', api: 'openai-responses', endpoint: 'https://relay.example/…/v1',
  checkable: true, key: { configured: true, writable: true }, models, declaredModels: models }
const view = { available: true, revision: 19, providers: [relay], protocols, addable: [] }

async function openProviders(context, responses) {
  const ui = await mountProduct(context, {
    responses: { providers: () => view, ...responses },
    settings: snapshot => ({ ...snapshot, revision: 4,
      roles: { ...snapshot.roles, main: { ...snapshot.roles.main, model: { provider: 'relay', model: 'family/reply', effort: 'high' } } },
      providers: [...snapshot.providers, { ...relay, models: models.map(model => ({ ...model, provider: 'relay', model: model.id })) }],
    }),
  })
  await ui.key(ui.findButton('Settings', ui.document.querySelector('.bt-product-footer')), 'ContextMenu')
  await ui.click(ui.findButton('Models and API keys', ui.document.querySelector('[role=menu]')))
  const page = ui.document.querySelector('.bt-provider-settings')
  assert.ok(page)
  const select = (label, value) => chooseMenu(page.querySelector(`button[aria-label^="${label}:"]`), value, ui.click)
  return { ...ui, page, select }
}

const account = { id: 'deepseek-account', name: 'DeepSeek Account', signedIn: true, key: null,
  models: models.map(item => ({ ...item, ref: 'deepseek-account/' + item.id })) }
const official = { id: 'deepseek-official', name: 'DeepSeek API', api: 'anthropic-messages', endpoint: 'https://api.deepseek.com',
  key: { configured: false, writable: true }, models: [{ id: 'family/chat', name: 'Chat', ref: 'deepseek-official/family/chat' }] }

test('the signed-in account leads the collapsed list even with a missing official key', async context => {
  const missing = { ...official, errorCode: 'PROVIDER_AUTH_FAILED', error: 'Check the provider API key and model access.' }
  const { page } = await openProviders(context, { providers: () => ({ ...view, providers: [missing, relay, account] }) })
  const rows = [...page.querySelectorAll('button[aria-expanded]')]
  assert.match(rows[0].textContent, /DeepSeek Account.*2 models/u)
  assert.match(rows[1].textContent, /DeepSeek API.*Not configured/u)
  assert.ok(rows[2].textContent.includes('Main · family/reply'))
  assert.ok(rows.every(row => row.getAttribute('aria-expanded') === 'false'))
  assert.doesNotMatch(page.textContent, /deepseek-official|deepseek-account|A model is available|Needs an API key|Check the provider API key|https:/u)
  assert.ok(!rows[1].querySelector('[data-error]'))
  assert.equal(page.querySelector('input'), null)
})

async function mountCatalog(context, props) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const { window } = dom
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    dom.window.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  const render = next => act(async () => root.render(h(ProviderSettingsPage, { instanceId: 'fixture', ...props, ...next })))
  await render()
  const click = node => act(async () => { node.focus(); node.click() })
  return { document, click, render }
}

test('the expanded account lists only available models and passes the full Main reference', async context => {
  const chosen = []
  const { document, click } = await mountCatalog(context, {
    call: async () => ({ ...view, providers: [{ ...account, checkableModels: [account.models[0]] }, relay] }),
    mainRef: 'relay/family/chat', onChooseMain: ref => chosen.push(ref),
  })
  await click(document.querySelector('button[aria-expanded]'))
  const model = document.querySelector('button[aria-pressed]')
  assert.ok(model, 'the account exposes its own models for Main')
  assert.equal(model.textContent, 'Chat')
  assert.equal(model.getAttribute('aria-pressed'), 'false')
  assert.doesNotMatch(document.body.textContent, /Reply|API Key|Check connection/u)
  await click(model)
  assert.deepEqual(chosen, ['deepseek-account/family/chat'])
})

test('newer sign-in results replace pending lists and an expired account offers sign-in without credential fields', async context => {
  const pending = Promise.withResolvers()
  let response = pending.promise
  let signIns = 0
  const { document, click, render } = await mountCatalog(context, {
    call: async () => response, catalogGeneration: 0, signIn: () => { signIns++ },
  })
  response = { ...view, providers: [account, official] }
  await render({ catalogGeneration: 1 })
  assert.match(document.body.textContent, /DeepSeek Account/u)
  await act(async () => pending.resolve(view))
  assert.doesNotMatch(document.body.textContent, /Relay|Sign in to DeepSeek/u)
  await click(document.querySelector('button[aria-expanded]'))
  response = { ...view, providers: [{ ...account, signedIn: false, errorCode: 'PROVIDER_AUTH_FAILED' }, official] }
  await render({ catalogGeneration: 2 })
  assert.match(document.body.textContent, /sign-in expired/u)
  assert.equal(document.querySelector('input, button[aria-pressed]'), null)
  const login = [...document.querySelectorAll('button')].find(node => node.textContent === 'Sign in to DeepSeek')
  await click(login)
  assert.equal(signIns, 1)
  response = { ...view, providers: [official] }
  await render({ catalogGeneration: 3 })
  assert.match(document.body.textContent, /Sign in to DeepSeek/u)
  assert.doesNotMatch(document.body.textContent, /DeepSeek Account/u)
})

test('empty and failed account catalogs refresh in place without picking a model or reusing a stale login', async context => {
  let result = { ...view, providers: [{ ...account, models: [] }, official] }
  let changes = 0
  const chosen = []
  const { document, click, render } = await mountCatalog(context, {
    catalogGeneration: 0, mainRef: 'deepseek-account/family/reply', onChooseMain: ref => chosen.push(ref),
    onChanged: () => { changes++ }, call: async endpoint => {
      assert.equal(endpoint, 'providers')
      if (!result) throw new Error('Directory unavailable')
      return result
    },
  })
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  await click(document.querySelector('.bt-provider-summary'))
  assert.match(document.body.textContent, /No account models are available/u)
  assert.equal(document.querySelector('button[aria-pressed]'), null)
  result = { ...view, providers: [{ ...account, errorCode: 'PROVIDER_UNAVAILABLE' }, official] }
  await click(button('Refresh models'))
  assert.match(document.body.textContent, /Could not check which models are available/u)
  assert.equal(document.querySelector('button[aria-pressed]'), null)
  result = { ...view, providers: [account, official] }
  await click(button('Refresh models'))
  assert.equal(changes, 2)
  assert.equal(button('Reply').getAttribute('aria-pressed'), 'true')
  assert.equal(button('Chat').getAttribute('aria-pressed'), 'false')
  assert.deepEqual(chosen, [])
  result = null
  await render({ catalogGeneration: 1 })
  assert.match(document.body.textContent, /Could not load this setting/u)
  assert.ok(!document.querySelector('button[aria-pressed]'), 'a failed login refresh hides previous account choices')
  result = { ...view, providers: [official] }
  await click(button('Retry'))
  assert.doesNotMatch(document.body.textContent, /DeepSeek Account|Sign in to DeepSeek/u)
  assert.equal(document.querySelector('fieldset').disabled, false)
})

test('choosing an account model edits the Main draft and saves its provider even with matching API models', async context => {
  const providers = [relay, account, { ...official, key: { configured: true, writable: true } }]
  const role = { model: { provider: 'relay', model: 'family/reply' }, instructions: '', skills: [] }
  const catalog = providers.map(provider => ({ ...provider,
    models: provider.models.map(({ id, ref, name }) => ({ provider: provider.id, model: id, ref, name })) }))
  let saved = { revision: 1, uses: [], history: [], providers: catalog, roles: {
    main: role, router: { ...role, modelSource: 'custom', instructions: 'Plan {{goal}} in stages' }, worker: { ...role, modelSource: 'custom' },
  } }
  const { page, click, document, findButton, key, requests } = await openProviders(context, {
    providers: () => ({ ...view, providers }),
    settings: () => saved,
    'settings-save': ({ roles }) => {
      saved = { ...saved, roles, revision: saved.revision + 1 }
      return saved
    },
  })
  await click(page.querySelector('.bt-provider-summary'))
  const model = findButton('Chat', page)
  assert.ok(model, 'the account exposes its own models for Main')
  assert.equal(model.getAttribute('aria-pressed'), 'false')
  assert.equal(page.querySelector('input'), null)
  await click(model)
  const roles = document.querySelector('[data-part=roles]')
  const picker = roles.querySelector('button[aria-label^="Main model:"]')
  assert.equal(picker.dataset.value, 'deepseek-account/family/chat')
  picker.focus()
  await key(picker, 'Escape')
  await click(findButton('Keep editing'))
  assert.ok(document.activeElement === picker)
  assert.equal(picker.dataset.value, 'deepseek-account/family/chat')
  assert.equal(requests.some(request => request.endpoint === 'settings-save'), false)
  await click(findButton('Save configuration', roles))
  assert.equal(saved.roles.main.model.provider, account.id)
  assert.equal(saved.roles.main.model.model, 'family/chat')
  assert.equal(saved.roles.worker.model.provider, relay.id)
  assert.equal(saved.roles.router.instructions, 'Plan {{goal}} in stages')
  assert.ok(requests.slice(requests.findIndex(item => item.endpoint === 'settings-save') + 1).some(item => item.endpoint === 'settings'))
  assert.equal(requests.filter(request => request.endpoint === 'settings-save').length, 1)
  assert.equal(requests.some(request => request.endpoint === 'provider-key'), false)
})

test('choosing an account model respects the existing leave prompt for an unfinished provider', async context => {
  const { page, click, fill, document, findButton, requests } = await openProviders(context, {
    providers: () => ({ ...view, providers: [account, relay] }),
  })
  await click(findButton('Add a provider', page))
  const input = page.querySelector('input[aria-label="Provider ID"]')
  await fill(input, 'new-relay')
  await click(page.querySelector('.bt-provider-summary'))
  const model = findButton('Chat', page)
  await click(model)
  assert.ok(findButton('Keep editing'), 'switching to Roles protects the unfinished provider')
  await click(findButton('Keep editing'))
  assert.ok(document.activeElement === model)
  assert.ok(input.isConnected)
  assert.equal(input.value, 'new-relay')
  assert.equal(model.getAttribute('aria-pressed'), 'false', 'keeping the form leaves the original Main draft intact')
  await click(model)
  await click(findButton('Discard changes'))
  assert.equal(document.querySelector('[data-part=roles] button[aria-label^="Main model"]').dataset.value, 'deepseek-account/family/chat')
  assert.equal(requests.some(item => ['settings-save', 'provider-add'].includes(item.endpoint)), false)
})

test('the API shortcut expands only the official provider and identifies its destination before saving', async context => {
  const { document } = await mountCatalog(context, {
    initialProvider: official.id, call: async () => ({ ...view, providers: [account, relay, official] }),
  })
  const rows = [...document.querySelectorAll('.bt-provider-summary')]
  assert.deepEqual(rows.map(row => row.getAttribute('aria-expanded')), ['false', 'false', 'true'])
  const input = document.querySelector('input')
  assert.equal(input.getAttribute('aria-label'), 'API Key')
  const group = input.closest('[role=group]')
  const target = document.getElementById(group.getAttribute('aria-labelledby'))
  assert.equal(target.closest('details'), null)
  assert.equal(target.textContent, 'DeepSeek API · Anthropic Messages · https://api.deepseek.com')
  assert.doesNotMatch(group.textContent, /API API|relay.example/u)
})

test('a previous gateway opens on the affected model and retries verification in place', async context => {
  let attempts = 0
  const recovery = { provider: relay.id, ['to' + 'ken']: 'fixture-revision', affected: [{ name: 'main', model: 'family/chat' }] }
  const { page, click, findButton } = await openProviders(context, {
    providers: () => ({ ...view, recovery: attempts === 2 ? { provider: relay.id, restored: true } : recovery }),
    'provider-recover': body => {
      assert.equal(body.token, recovery.token)
      if (++attempts === 1) throw Object.assign(new Error('upstream detail'), { code: 'PROVIDER_AUTH_FAILED' })
      return { saved: true }
    },
  })
  assert.match(page.textContent, /Restore previous gateway/u)
  assert.match(page.textContent, /Main · family\/chat/u)
  await click(findButton('Verify and restore', page))
  assert.match(page.textContent, /Check the provider API key/u)
  assert.doesNotMatch(page.textContent, /upstream detail/u)
  await click(findButton('Verify and restore', page))
  assert.match(page.textContent, /Gateway restored/u)
  assert.equal(attempts, 2)
})

test('the provider keeps route and role details folded and checks the saved model using the provider revision', async context => {
  const { click, findButton, page, requests, select } = await openProviders(context, {
    'provider-check': payload => ({ ...payload, api: relay.api, endpoint: relay.endpoint }),
  })
  await click(page.querySelector('.bt-provider-summary'))
  const section = page.querySelector('details')
  assert.ok(section, 'technical details are available on demand')
  assert.equal(section.open, false)
  await click(section.querySelector('summary'))
  assert.equal(section.open, true)
  const details = section.textContent
  assert.match(details, /Provider ID · relay/u)
  assert.match(details, /OpenAI Responses/u)
  assert.ok(details.includes(relay.endpoint))
  assert.match(details, /Main · relay\/family\/reply · high/u)
  assert.match(details, /Configuration v4/u)
  assert.doesNotMatch(details, /v19|Router|Worker/u)
  assert.doesNotMatch(details, /turn already running keeps the version/u)
  assert.match(page.textContent, /Reply · family\/reply/u)
  assert.match(page.textContent, /may incur a charge/u)
  assert.equal(page.querySelector('button[aria-label^="Model ID:"]').dataset.value, 'family/reply')
  assert.equal(requests.filter(item => item.endpoint === 'provider-check').length, 0)
  await click(findButton('Check connection', page))
  const checks = requests.filter(item => item.endpoint === 'provider-check')
  assert.equal(checks.length, 1)
  assert.deepEqual(checks[0].payload, { instanceId: 'fixture', provider: 'relay', model: 'family/reply', revision: 19 })
  assert.match(page.textContent, /Model responded\./u)
  await select('Model ID', 'family/chat')
  assert.doesNotMatch(page.textContent, /Model responded\./u)
})

test('model check failures point to the correct field without displaying raw upstream diagnostics', async context => {
  let failure
  const { click, findButton, page } = await openProviders(context, {
    'provider-check': () => { throw Object.assign(new Error('private-upstream-text'), { code: failure }) },
  })
  await click(page.querySelector('.bt-provider-summary'))
  for (const [code, hint] of [
    ['PROVIDER_PROTOCOL_MISMATCH', /base URL and protocol/u],
    ['MODEL_NOT_FOUND', /model ID/u],
    ['PROVIDER_UNAVAILABLE', /try again later/u],
  ]) {
    failure = code
    await click(findButton('Check connection', page))
    assert.match(page.querySelector('[role=alert]').textContent, hint)
    assert.doesNotMatch(page.textContent, /private-upstream-text/u)
  }
})

test('refreshing a custom provider requires confirmation to remove a model in use', async context => {
  const { page, click, findButton, requests } = await openProviders(context, {
    providers: () => ({ ...view, providers: [{ ...relay, refreshable: true }] }),
    'provider-models': () => [{ id: 'family/chat', name: 'Chat' }],
    'provider-models-save': () => ({ ...view, providers: [{ ...relay, models: [models[0]] }] }),
  })
  await click(page.querySelector('.bt-provider-summary'))
  await click(findButton('Refresh models', page))
  await click(findButton('family/reply', page))
  assert.match(page.textContent, /Main uses a model that will be removed/u)
  await click(findButton('Save', page))
  assert.equal(requests.some(item => item.endpoint === 'provider-models-save'), false)
  await click(findButton('Save anyway', page))
  assert.deepEqual(requests.find(item => item.endpoint === 'provider-models-save').payload, {
    instanceId: 'fixture', provider: relay.id, models: [{ id: 'family/chat', name: 'Chat' }], revision: view.revision,
  })
})

test('key and provider removal name the affected roles before sending a change', async context => {
  let configured = true
  const { page, click, findButton, requests } = await openProviders(context, {
    providers: () => ({ ...view, providers: [{ ...relay, removable: true, key: { writable: true, configured } }] }),
    'provider-key': ({ provider, value }) => {
      configured = value !== null
      return { provider, configured }
    },
    'provider-remove': () => ({ ...view, providers: [] }),
  })
  await click(page.querySelector('.bt-provider-summary'))
  await click(findButton('Remove key', page))
  assert.equal(requests.some(item => item.endpoint === 'provider-key'), false)
  assert.match(page.textContent, /Affected roles · Main/u)
  await click(findButton('Keep', page))
  await click(findButton('Remove key', page))
  await click(findButton('Confirm removal', page))
  assert.deepEqual(requests.find(item => item.endpoint === 'provider-key').payload,
    { instanceId: 'fixture', provider: relay.id, value: null })
  assert.match(page.textContent, /Not configured/u)
  await click(findButton('Remove provider', page))
  assert.match(page.textContent, /Affected roles · Main/u)
  assert.equal(requests.some(item => item.endpoint === 'provider-remove'), false)
  await click(findButton('Remove', page))
  assert.match(page.textContent, /No providers yet/u)
  assert.equal(requests.find(item => item.endpoint === 'provider-remove').payload.provider, relay.id)
})

test('a login during a key change keeps a failed settings readback locked until retry succeeds', async context => {
  const pending = Promise.withResolvers()
  const after = { ...view, providers: [account, { ...relay, key: { configured: false, writable: true } }] }
  let reads = 0
  let writes = 0
  let settingsReads = 0
  const { document, click, render } = await mountCatalog(context, {
    catalogGeneration: 0, initialProvider: relay.id, onChanged: () => ++settingsReads > 1,
    call: async endpoint => {
      if (endpoint === 'providers') return ++reads === 1 ? view : after
      assert.equal(endpoint, 'provider-key')
      writes++
      return pending.promise
    },
  })
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  await click(button('Remove key'))
  await click(button('Confirm removal'))
  await render({ catalogGeneration: 1 })
  await act(async () => pending.resolve({ provider: relay.id, configured: false }))
  assert.match(document.body.textContent, /DeepSeek Account/u)
  assert.match(document.body.textContent, /Saved. Refresh to see the latest values./u)
  assert.equal(document.querySelector('fieldset').disabled, true)
  await click(button('Retry'))
  assert.equal(document.querySelector('fieldset').disabled, false)
  assert.equal(settingsReads, 2)
  assert.equal(writes, 1)
})

test('a saved provider key with a failed directory refresh allows only a read retry', async context => {
  let reads = 0
  const { page, click, fill, findButton, requests } = await openProviders(context, {
    providers: () => {
      if (++reads === 2) throw new Error('Directory unavailable')
      return view
    },
    'provider-key': ({ provider }) => ({ provider, configured: true }),
  })
  await click(page.querySelector('.bt-provider-summary'))
  const input = page.querySelector('.bt-provider-key-row input')
  await fill(input, 'fixture-only')
  const group = input.closest('[role=group]')
  assert.ok(group.textContent.includes('Relay · OpenAI Responses · ' + relay.endpoint))
  assert.match(group.textContent, /Affected roles · Main/u)
  await click(findButton('Save key', page))
  assert.equal(input.value, '')
  assert.equal(page.querySelector('fieldset').disabled, true)
  assert.match(page.textContent, /Saved\. Refresh to see the latest values\./u)
  await click(findButton('Retry', page))
  assert.equal(page.querySelector('fieldset').disabled, false)
  assert.equal(reads, 3)
  assert.equal(requests.filter(item => item.endpoint === 'provider-key').length, 1)
})

test('rejected changes clear credential input and revocation removes the editor', async context => {
  let revoked = false
  const { page, document, click, fill, findButton } = await openProviders(context, {
    'provider-key': () => { throw Object.assign(new Error('private-upstream-text'), { code: revoked ? 'CLIENT_REVOKED' : 'INVALID_CONFIG' }) },
  })
  await click(page.querySelector('.bt-provider-summary'))
  const input = page.querySelector('.bt-provider-key-row input')
  await fill(input, 'fixture-only')
  await click(findButton('Save key', page))
  assert.equal(input.value, '')
  assert.match(page.textContent, /The provider key could not be changed/u)
  assert.doesNotMatch(page.textContent, /private-upstream-text/u)
  revoked = true
  await fill(input, 'fixture-retry')
  await click(findButton('Save key', page))
  assert.equal(document.querySelector('.bt-provider-key-row'), null)
})

test('changing provider kind drops the previous form and its sensitive input', async context => {
  const { page, click, fill, select, findButton, key, requests } = await openProviders(context, {
    providers: () => ({ ...view, addable: [
      { id: 'other', name: 'Other', api: 'openai-completions', endpoint: 'https://other.example/…/v1' },
      { id: 'second', name: 'Second', api: 'openai-responses', endpoint: 'https://second.example' },
      { id: 'known', name: 'Known', acceptsKey: true, endpoint: 'https://known.example' },
      { id: 'native', name: 'Native', acceptsKey: true },
    ] }),
  })
  await click(findButton('Add a provider', page))
  await select('Provider', 'other')
  await key(page.querySelector('button[aria-label^="Provider:"]'), 'Escape')
  await click(findButton('Keep editing'))
  assert.equal(page.querySelector('button[aria-label^="Provider:"]').dataset.value, 'other')
  assert.equal(requests.some(request => request.endpoint === 'provider-add'), false)
  const input = () => page.querySelector('.bt-provider-add input[aria-label="API Key"]')
  await fill(input(), 'fixture-only')
  assert.ok(page.textContent.includes('Other · OpenAI Chat Completions · https://other.example/…/v1'))
  await select('Provider', 'second')
  assert.equal(input().value, '')
  assert.ok(page.textContent.includes('Second · OpenAI Responses · https://second.example'))
  assert.doesNotMatch(page.textContent, /other.example/u)
  await select('Provider', 'known')
  assert.equal(input().closest('[role=group]').textContent, 'Known · Protocol · Provider default · https://known.example')
  await select('Provider', 'native')
  assert.equal(input().closest('[role=group]').textContent, 'Native · Provider default')
  await fill(input(), 'fixture-only')
  await click(findButton('Custom API', page))
  assert.equal(input().value, '')
  await fill(input(), 'fixture-custom')
  await click(findButton('Known provider', page))
  assert.equal(input().value, '')
  assert.equal(page.querySelectorAll('.bt-provider-add input[aria-label="API Key"]').length, 1)
})

test('changing a custom endpoint or protocol discards old discovery results and saves only the selected model IDs', async context => {
  const pending = Promise.withResolvers()
  const { act, click, fill, findButton, page, requests, select } = await openProviders(context, {
    providers: () => ({ ...view, providers: [] }),
    'provider-models': payload => payload.api === 'openai-completions' ? pending.promise : [{ id: 'family/reply', name: 'Reply' }],
    'provider-add': () => view,
  })
  await click(findButton('Add a provider', page))
  const form = page.querySelector('.bt-provider-add > div:not([hidden]) .bt-provider-form')
  const input = (label, value) => fill(form.querySelector(`input[aria-label="${label}"]`), value)
  await input('Provider ID', 'relay')
  await input('Endpoint', 'https://old.example/v1')
  await input('API Key', 'fixture-only')
  await click(findButton('Fetch models', form))
  await select('Protocol', 'openai-responses')
  assert.equal(form.querySelector('input[aria-label="API Key"]').value, '')
  await input('API Key', 'fixture-custom')
  await click(findButton('Fetch models', form))
  await click(findButton('family/reply', form))
  assert.equal(findButton('Add', form).disabled, false)
  await input('Endpoint', 'https://relay.example/v1')
  assert.equal(form.querySelector('input[aria-label="API Key"]').value, '')
  assert.equal(findButton('Add', form).disabled, true)
  await act(async () => { pending.resolve([{ id: 'old-model' }]) })
  assert.doesNotMatch(form.textContent, /old-model|family\/reply/u)
  await click(findButton('Fetch models', form))
  await click(findButton('family/reply', form))
  await input('Model ids', 'family/chat, family/chat, family/reply')
  await click(findButton('Add', form))
  const added = requests.find(item => item.endpoint === 'provider-add').payload
  assert.equal(added.api, 'openai-responses')
  assert.equal(added.baseURL, 'https://relay.example/v1')
  assert.deepEqual(added.models, [{ id: 'family/reply', name: 'Reply' }, { id: 'family/chat' }])
  assert.match(page.querySelector('.bt-provider-route').textContent, /OpenAI Responses/u)
})

test('a saved model stays visible while connection checks select only the currently advertised models', async context => {
  const { page, click, requests, findButton } = await openProviders(context, {
    providers: () => ({ ...view, providers: [{ ...relay, checkableModels: [models[0]],
      key: { optional: true, configured: false, writable: true } }] }),
    'provider-check': payload => payload,
  })
  await click(page.querySelector('.bt-provider-summary'))
  assert.match(page.textContent, /Reply · family\/reply/u)
  assert.doesNotMatch(page.textContent, /Needs an API key/u)
  const choices = await openMenu(page.querySelector('button[aria-label^="Model ID:"]'), click)
  assert.deepEqual([...choices.querySelectorAll('[role=menuitemradio]')].map(option => option.dataset.value), ['family/chat'])
  await click(findButton('Check connection', page))
  assert.equal(requests.find(item => item.endpoint === 'provider-check').payload.model, 'family/chat')
})

test('the Gemini protocol requires a key before discovery or creation', async context => {
  const { page, click, fill, findButton, select } = await openProviders(context, {
    providers: () => ({ ...view, providers: [], protocols: [...protocols, 'google-generative-ai'] }),
  })
  await click(findButton('Add a provider', page))
  const form = page.querySelector('.bt-provider-add > div:not([hidden]) .bt-provider-form')
  await select('Protocol', 'google-generative-ai')
  await fill(form.querySelector('input[aria-label="Provider ID"]'), 'relay')
  await fill(form.querySelector('input[aria-label="Endpoint"]'), 'https://relay.example/v1beta')
  await fill(form.querySelector('input[aria-label="Model ids"]'), 'fixture')
  assert.equal(findButton('Fetch models', form).disabled, true)
  assert.equal(findButton('Add', form).disabled, true)
  await fill(form.querySelector('input[aria-label="API Key"]'), 'fixture-only')
  assert.equal(findButton('Fetch models', form).disabled, false)
  assert.equal(findButton('Add', form).disabled, false)
})

test('the product editor selects a preset and submits the chosen model and revision through the Host', async context => {
  const preset = { id: 'stepfun-plan-cn', name: 'StepFun Step Plan CN', tileName: 'StepFun', region: 'cn',
    billing: 'token-plan', aliases: ['阶跃星辰'], preset: true }
  const { page, click, fill, findButton, requests } = await openProviders(context, {
    providers: () => ({ ...view, editor: true, addable: [preset] }),
    'provider-detail': ({ provider }) => ({ ...preset, id: provider, revision: 19, isNew: true, family: 'pi-ai', declared: true,
      fields: ['displayName', 'api', 'baseURL', 'models'], displayName: { value: preset.name }, key: { configured: false, writable: true },
      baseURL: { value: 'https://relay.example/v1' }, api: { value: protocols[0], choices: protocols },
      models: { user: [{ id: 'selected-model' }], listable: true } }),
    'provider-add': () => ({ ...view, editor: true, revision: 20 }),
  })
  await click(findButton('Add a provider', page))
  await fill(page.querySelector('input[aria-label="Search providers"]'), '阶跃星辰')
  await click(page.querySelector('.bt-pv-grid-tiles button'))
  await fill(page.querySelector('input[aria-label="API key"]'), 'fixture-only')
  await click(findButton('Add provider', page))
  const payload = requests.find(item => item.endpoint === 'provider-add').payload
  assert.equal(payload.provider, preset.id)
  assert.equal(payload.revision, 19)
  assert.deepEqual(payload.models, [{ id: 'selected-model' }])
  assert.equal(payload.baseURL, 'https://relay.example/v1')
  assert.equal(payload.name, preset.name)
  assert.equal(payload.api, protocols[0])
})
