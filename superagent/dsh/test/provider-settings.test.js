import assert from 'node:assert/strict'
import { test } from 'node:test'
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

test('Models shows the saved endpoint, protocol, role model and role revision separately from the provider revision', async context => {
  const { click, findButton, page, requests, select } = await openProviders(context, {
    'provider-check': payload => ({ ...payload, api: relay.api, endpoint: relay.endpoint }),
  })
  await click(page.querySelector('.bt-provider-summary'))
  const details = page.querySelector('.bt-provider-route').textContent
  assert.match(details, /OpenAI Responses/u)
  assert.ok(details.includes(relay.endpoint))
  assert.match(details, /Main · relay\/family\/reply · high/u)
  assert.match(details, /Configuration v4/u)
  assert.doesNotMatch(details, /v19|Router|Worker/u)
  assert.match(details, /turn already running keeps the version/u)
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
    providers: () => ({ ...view, addable: [{ id: 'other', name: 'Other' }, { id: 'second', name: 'Second' }] }),
  })
  await click(findButton('Add a provider', page))
  await select('Provider', 'other')
  await key(page.querySelector('button[aria-label^="Provider:"]'), 'Escape')
  await click(findButton('Keep editing'))
  assert.equal(page.querySelector('button[aria-label^="Provider:"]').dataset.value, 'other')
  assert.equal(requests.some(request => request.endpoint === 'provider-add'), false)
  const input = () => page.querySelector('.bt-provider-add input[aria-label="API key"]')
  await fill(input(), 'fixture-only')
  await select('Provider', 'second')
  assert.equal(input().value, '')
  await fill(input(), 'fixture-only')
  await click(findButton('Custom API', page))
  assert.equal(input().value, '')
  await fill(input(), 'fixture-custom')
  await click(findButton('Known provider', page))
  assert.equal(input().value, '')
  assert.equal(page.querySelectorAll('.bt-provider-add input[aria-label="API key"]').length, 1)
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
  await input('API key', 'fixture-only')
  await click(findButton('Fetch models', form))
  await select('Protocol', 'openai-responses')
  assert.equal(form.querySelector('input[aria-label="API key"]').value, '')
  await input('API key', 'fixture-custom')
  await click(findButton('Fetch models', form))
  await click(findButton('family/reply', form))
  assert.equal(findButton('Add', form).disabled, false)
  await input('Endpoint', 'https://relay.example/v1')
  assert.equal(form.querySelector('input[aria-label="API key"]').value, '')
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
  await fill(form.querySelector('input[aria-label="API key"]'), 'fixture-only')
  assert.equal(findButton('Fetch models', form).disabled, false)
  assert.equal(findButton('Add', form).disabled, false)
})
