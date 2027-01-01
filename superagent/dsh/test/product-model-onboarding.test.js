import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { mainModelSetup, SuperagentModelChoice } from '../src/client/product-model-onboarding.js'

import { main, mountProduct, official } from './helpers/mount-product.js'
import { openMenu } from './helpers/menu-select.js'

async function showMethods({ click, findButton }) {
  await click(findButton('Set up a model') ?? findButton('Set up another model'))
}

test('the initial guide exposes one setup action before showing available methods', async context => {
  const product = await mountProduct(context)
  const guide = product.document.querySelector('.bt-superagent-model-dock')
  assert.equal([...guide.querySelectorAll('button')].filter(button => !button.closest('[hidden]')).length, 1)
  await showMethods(product)
  assert.ok(product.findButton('Enter a DeepSeek API key'))
  assert.ok(product.findButton('Open Models settings'))
  assert.ok(!product.findButton('Sign in to DeepSeek'))
})

test('first use keeps one Main draft through a rejected write, language change and failed refresh, then sends it once', async context => {
  const dictionaries = new Map()
  let active = 'en'
  const locale = {
    register(_namespace, id, dictionary) { dictionaries.set(id, dictionary) },
    getLocale: () => ({ active, locales: [] }),
    bind: () => key => dictionaries.get(active)?.[key] ?? key,
  }
  const product = await mountProduct(context, { remotes: { locale }, responses: {
    send: request => ({ ...request, messageId: 'first-input', status: 'queued' }),
  } })
  const { click, document, fill, findButton, requests, responses, setWide, snapshot } = product
  const draft = document.querySelector('#main-message')
  const message = '请继续处理第一条消息'
  await fill(draft, message)
  await showMethods(product)
  await click(findButton('Enter a DeepSeek API key'))
  const input = document.querySelector('.bt-main-model-key input')
  responses['provider-key'] = () => { throw new Error('Fixture rejected') }
  await fill(input, 'fixture-rejected')
  await click(findButton('Save key'))
  assert.equal(input.value, '')
  active = 'zh'
  await setWide(true)
  assert.match(input.form.querySelector('[role=alert]').textContent, /请重新输入后重试/u)
  assert.equal(draft.value, message)
  responses['provider-key'] = () => {
    snapshot.providers[0].key = { ...official.key, configured: true }
    return { provider: official.id, configured: true }
  }
  responses.settings = () => { throw new Error('Unavailable catalog') }
  await fill(input, 'fixture-accepted')
  await click(input.form.querySelector('[type=submit]'))
  assert.match(document.querySelector('.bt-superagent-model-dock').textContent, /无法刷新模型设置/u)
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
  responses.settings = () => snapshot
  await click(findButton(dictionaries.get(active).Retry))
  assert.equal(document.querySelector('.bt-superagent-model-dock'), null)
  assert.equal(document.activeElement, draft)
  assert.equal(draft.value, message)
  await product.key(draft, 'Enter')
  assert.equal(requests.filter(item => item.endpoint === 'provider-key').length, 2)
  assert.equal(requests.filter(item => item.endpoint === 'open').length, 1)
  assert.deepEqual(requests.filter(item => item.endpoint === 'send').map(({ payload }) => payload.text), [message])
  assert.equal(locale.getLocale().active, 'zh')
})

test('a saved key with an unreadable catalog can retry the read without resubmitting the key', async context => {
  const product = await mountProduct(context)
  const { click, document, fill, findButton, requests, responses, snapshot } = product
  const draft = document.querySelector('#main-message')
  await fill(draft, 'Keep this first message')
  await showMethods(product)
  await click(findButton('Enter a DeepSeek API key'))
  const keyField = document.querySelector('.bt-main-model-key input')
  await fill(keyField, 'fixture-refresh-value')
  responses['provider-key'] = () => {
    snapshot.providers[0].key = { ...official.key, configured: true }
    return { provider: official.id, configured: true }
  }
  responses.settings = () => { throw new Error('Catalog is unavailable') }
  await click(findButton('Save key'))
  assert.match(document.querySelector('.bt-superagent-model-dock').textContent, /Provider key saved.*Could not refresh/u)
  assert.ok(!findButton('Enter a DeepSeek API key'))
  assert.ok(!document.querySelector('.bt-main-model-key input'))
  responses.settings = () => snapshot
  await click(findButton('Retry'))
  assert.equal(requests.filter(({ endpoint }) => endpoint === 'provider-key').length, 1)
  assert.ok(!document.querySelector('.bt-superagent-model-dock'))
  assert.ok(document.activeElement === draft)
  assert.equal(draft.value, 'Keep this first message')
})

test('Models reloads a saved key without repeating the write after a failed refresh', async context => {
  const product = await mountProduct(context)
  const { click, document, fill, findButton, requests, responses, snapshot } = product
  await showMethods(product)
  await click(findButton('Open Models settings'))
  const dialog = document.querySelector('.bt-superagent-settings')
  await click(dialog.querySelector('.bt-provider-summary'))
  await fill(dialog.querySelector('input[type=password]'), 'fixture-provider-value')
  responses['provider-key'] = () => {
    snapshot.providers[0].key = { ...official.key, configured: true }
    return { provider: official.id, configured: true }
  }
  responses.settings = () => { throw new Error('Catalog is unavailable') }
  await click(findButton('Save key', dialog))
  assert.match(dialog.textContent, /Key set/u)
  assert.match(dialog.textContent, /Saved\./u)
  assert.equal(requests.filter(({ endpoint }) => endpoint === 'provider-key').length, 1)
})

test('losing the provider write target clears the key editor and exposes model selection', async context => {
  const appearance = { preference: 'system', fontSizes: { text: 14 } }
  const product = await mountProduct(context, {
    remotes: { theme: { getTheme: () => appearance, overrideTokens: () => () => {} } },
  })
  const { click, document, fill, findButton, snapshot } = product
  await showMethods(product)
  await click(findButton('Enter a DeepSeek API key'))
  await fill(document.querySelector('.bt-main-model-key input'), 'fixture-unused-key')
  snapshot.providers.push({ id: 'custom', name: 'Custom', models: [{ model: 'chat' }] })
  snapshot.providers[0].key = { configured: false, writable: false }
  await click(findButton('Settings'))
  const dialog = document.querySelector('.bt-superagent-settings')
  await click(dialog.querySelector('[data-target="appearance"]'))
  assert.ok(dialog.querySelector('button[aria-label^="Theme:"]'))
  assert.ok(!document.querySelector('.bt-main-model-key input'))
  await click(findButton('Back to workbench', dialog))
  assert.ok(findButton('Choose a model'))
})

test('only Main model readiness drives onboarding, independently of the provider key being writable', () => {
  assert.deepEqual(mainModelSetup({ roles: { main }, providers: [official] }), { keyProvider: official.id, canChooseModel: false })
  const configured = { ...official, key: { configured: true, writable: false } }
  assert.equal(mainModelSetup({ roles: { main }, providers: [configured] }), null)
  assert.deepEqual(mainModelSetup({ roles: {}, providers: [configured] }), { keyProvider: null, canChooseModel: true })
  assert.deepEqual(mainModelSetup({ roles: { main }, providers: [] }), { keyProvider: null, canChooseModel: false })
  const local = { id: 'local', key: { configured: false, writable: true }, models: [{ model: 'chat' }] }
  assert.equal(mainModelSetup({ roles: { main: { model: { provider: 'local', model: 'chat' } } }, providers: [local] }), null)
})

test('the guide has one primary action for setup or selection', () => {
  const open = () => {}
  const labels = extra => {
    const dom = new JSDOM(renderToStaticMarkup(h(SuperagentModelChoice, {
      setup: { keyProvider: null, canChooseModel: false }, openModels: open, openRoles: open, ...extra,
    })))
    try {
      return [...dom.window.document.querySelectorAll('button')].filter(button => !button.closest('[hidden]')).map(button => button.textContent)
    } finally { dom.window.close() }
  }
  assert.deepEqual(labels(), ['Set up a model'])
  assert.deepEqual(labels({ setup: { keyProvider: official.id, canChooseModel: false }, signIn: open }),
    ['Set up a model'])
  assert.deepEqual(labels({ setup: { keyProvider: null, canChooseModel: true } }), ['Choose a model'])
})

test('Escape cancels API key entry, returns to its trigger and preserves the Main draft', async context => {
  const product = await mountProduct(context)
  const { click, document, fill, findButton, key, requests } = product
  const draft = document.querySelector('textarea')
  await fill(draft, 'Keep working here')
  await showMethods(product)
  const trigger = findButton('Enter a DeepSeek API key')
  await click(trigger)
  const input = document.querySelector('input[type="password"]')
  assert.ok(input && document.activeElement === input, 'opening the key form focuses its field')
  await click(findButton('Show API key'))
  assert.equal(input.type, 'text')
  await click(findButton('Hide API key'))
  assert.equal(input.type, 'password')
  await key(input, 'Escape')
  assert.ok(!document.querySelector('input[type="password"]'), 'Escape closes the key form')
  assert.ok(document.activeElement === trigger, 'focus returns to the key action')
  assert.equal(draft.value, 'Keep working here')
  assert.ok(!requests.some(({ endpoint }) => endpoint === 'provider-key' || endpoint === 'send'))
})

test('a rejected key stays in the guide and an accepted key returns to the same Main draft', async context => {
  const product = await mountProduct(context)
  const { click, document, fill, findButton, requests, responses, snapshot, window } = product
  const draft = document.querySelector('textarea')
  const fixtureValue = 'fixture-provider-value'
  await fill(draft, 'Continue the same Main conversation')
  await showMethods(product)
  await click(findButton('Enter a DeepSeek API key'))
  const input = document.querySelector('input[type="password"]')
  let reject = true
  responses['provider-key'] = payload => {
    assert.equal(payload.instanceId, 'fixture')
    assert.equal(payload.provider, official.id)
    assert.equal(payload.value === fixtureValue, true)
    if (reject) throw new Error('Fixture refused the write.')
    snapshot.providers[0].key = { ...official.key, configured: true }
    return { provider: official.id, configured: true }
  }
  await fill(input, fixtureValue)
  await click(findButton('Save key'))
  assert.match(input.form.querySelector('[role=alert]')?.textContent ?? '', /Could not save the API key/u)
  assert.equal(input.value, '')
  assert.ok(document.activeElement === input, 'a failed write keeps focus at the empty field')
  assert.equal(draft.value, 'Continue the same Main conversation')

  reject = false
  await fill(input, fixtureValue)
  await click(findButton('Save key'))
  assert.ok(!findButton('Enter a DeepSeek API key'), 'a ready Main no longer needs the guide')
  assert.ok(document.activeElement === draft, 'the composer receives focus when the guide disappears')
  assert.equal(draft.value, 'Continue the same Main conversation')
  assert.deepEqual(requests.map(({ endpoint }) => endpoint).filter(endpoint => ['open', 'settings', 'provider-key', 'send'].includes(endpoint)),
    ['open', 'settings', 'provider-key', 'provider-key', 'settings'])
  assert.equal(Object.values(window.localStorage).some(value => value.includes(fixtureValue)), false)
  assert.equal(Object.values(window.sessionStorage).some(value => value.includes(fixtureValue)), false)
})

test('a slow settings page cannot replace model readiness after the guide saves a key', async context => {
  const product = await mountProduct(context)
  const { act, click, document, fill, findButton, key, responses, snapshot } = product
  const outdated = structuredClone(snapshot)
  const pending = Promise.withResolvers()
  responses.settings = ({ limit }) => limit === 50 ? pending.promise : snapshot
  await showMethods(product)
  const models = findButton('Open Models settings')
  await click(models)
  await key(document.querySelector('.bt-superagent-settings'), 'Escape')
  await act(async () => delay(5))

  responses['provider-key'] = () => {
    snapshot.providers[0].key = { ...official.key, configured: true }
    return { provider: official.id, configured: true }
  }
  await click(findButton('Enter a DeepSeek API key'))
  await fill(document.querySelector('input[type="password"]'), 'fixture-provider-value')
  await click(findButton('Save key'))
  assert.ok(!findButton('Enter a DeepSeek API key'))
  await act(async () => pending.resolve(outdated))
  assert.ok(!findButton('Enter a DeepSeek API key'), 'the older response does not bring back the guide')
})

test('an unavailable model check can be retried without losing the Main draft', async context => {
  let unavailable = true
  const { click, document, fill, findButton } = await mountProduct(context, { settings: snapshot => {
    if (unavailable) throw new Error('The catalog is temporarily unavailable.')
    return snapshot
  } })
  const draft = document.querySelector('textarea')
  await fill(draft, 'Continue after retrying')
  assert.match(document.querySelector('[role=alert]')?.textContent ?? '', /Could not check which models are available/u)
  unavailable = false
  await click(findButton('Retry'))
  assert.ok(findButton('Set up a model'))
  assert.equal(draft.value, 'Continue after retrying')
})

test('a failed reply in product history owns its model error and recovery action', async context => {
  const detail = 'The model request timed out.'
  const { document } = await mountProduct(context, { responses: { history: () => ({ mainSessionId: 'main-fixture',
    messages: [{ id: 'failed-turn', role: 'user', status: 'failed', text: 'Keep this message', errorMessage: detail }],
    works: [], health: { state: 'degraded', errorCode: 'TURN_TIMEOUT', errorMessage: detail } }) } })
  assert.equal(document.body.textContent.split(detail).length, 2)
  assert.match(document.querySelector('[data-main-message-id="failed-turn"]').textContent, /TURN_TIMEOUT/u)
  assert.equal(document.querySelector('.bt-main-health-warning'), null)
})

test('an expired account can retry a failed catalog read in place', async context => {
  let offline = false
  const { document, emit, findButton, click, requests } = await mountProduct(context, {
    settings(snapshot) {
      if (offline) throw new Error('Catalog offline')
      return { ...snapshot, providers: [{ id: 'deepseek-account', signedIn: false, errorCode: 'PROVIDER_AUTH_FAILED', models: [] }] }
    },
  })
  offline = true
  await emit('account-ui/change', {}, true)
  assert.match(document.querySelector('.bt-superagent-model-dock').textContent, /Could not check/u)
  offline = false
  await click(findButton('Retry'))
  assert.ok(findButton('Set up a model'))
  assert.ok(!requests.some(request => request.endpoint === 'settings-save'))
})

test('a degraded Main shows the reported model failure instead of only a generic notice', async context => {
  const { act, document } = await mountProduct(context, {
    native: true,
    responses: {
      history: () => ({ mainSessionId: 'main-fixture', messages: [], works: [],
        health: { state: 'degraded', errorCode: 'TURN_TIMEOUT',
          errorMessage: 'The main turn exceeded its 55000 ms budget.' } }),
    },
  })
  await act(async () => delay(200))
  const alert = document.querySelector('.bt-native-main-input [role="alert"]')
  assert.match(alert?.textContent ?? '', /The main turn exceeded its 55000 ms budget/u)
  assert.match(alert?.textContent ?? '', /TURN_TIMEOUT/u)
})

test('an expired account offers recovery once while retaining the active message', async context => {
  const account = { id: 'deepseek-account', signedIn: false, errorCode: 'PROVIDER_AUTH_FAILED', models: [] }
  const { document, fill, findButton, click, act, slots, requests } = await mountProduct(context, {
    settings: snapshot => ({ ...snapshot, providers: [account, ...snapshot.providers] }),
    responses: { history: () => ({ mainSessionId: 'main-fixture', messages: [], works: [],
      health: { state: 'degraded', errorCode: 'ACCOUNT_TOKEN_INVALID' } }) },
  })
  await act(async () => slots.register({ name: 'settings.models.sign-in' }, ({ complete }) =>
    h('button', { onClick: complete }, 'Cancel sign-in')))
  const composer = document.querySelector('#main-message')
  await fill(composer, 'Continue once signed in')
  assert.equal(document.querySelector('.bt-main-health-warning'), null)
  assert.match(document.querySelector('.bt-superagent-model-dock').textContent, /sign-in expired/u)
  await click(findButton('Set up a model'))
  const button = findButton('Sign in to DeepSeek')
  await click(button)
  await click(findButton('Cancel sign-in'))
  assert.equal(composer.value, 'Continue once signed in')
  assert.equal(document.activeElement, button)
  assert.ok(!requests.some(request => ['send', 'settings-save'].includes(request.endpoint)))
})

test('completing public sign-in inside Settings refreshes the current page without changing the Main model', async context => {
  const { act, click, document, findButton, slots, requests, snapshot } = await mountProduct(context)
  await act(async () => slots.register({ name: 'settings.models.sign-in' }, ({ complete }) =>
    h('button', { onClick: () => {
      snapshot.providers.push({ id: 'deepseek-account', name: 'DeepSeek Account', models: [{ model: 'chat' }, { model: 'fast' }] })
      complete()
    } }, 'Complete sign-in')))
  await click(findButton('Settings'))
  const dialog = document.querySelector('.bt-superagent-settings')
  await click(findButton('Sign in to DeepSeek', dialog))
  await click(findButton('Complete sign-in'))
  assert.match(dialog.textContent, /Signed in to DeepSeek/u)
  assert.equal(requests.filter(item => item.endpoint === 'settings-save').length, 0)
  await click([...dialog.querySelectorAll('.bt-settings-item')].find(button => button.querySelector('.bt-settings-label')?.textContent === 'Roles'))
  await click(findButton('Roles', dialog.querySelector('.bt-settings-anchors')))
  const menu = await openMenu(dialog.querySelector('[aria-label^="Main model"]'))
  assert.equal(menu.querySelectorAll('[role=group][aria-label="DeepSeek Account"] [role=menuitemradio]').length, 2)
})

test('an account lifecycle change refreshes an open role draft and removes revoked choices', async context => {
  const product = await mountProduct(context)
  const { click, document, emit, fill, findButton, key, requests, snapshot } = product
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const page = document.querySelector('[data-part=roles]')
  const instructions = page.querySelector('[data-role=router] textarea')
  await fill(instructions, 'Preserve this Router instruction')
  const change = status => emit('account-ui/change', { view: { status } }, true)
  snapshot.providers.push({ id: 'deepseek-account', name: 'Account', models: [{ model: 'flash' }] })
  await change('credential-stored')
  const picker = page.querySelector('[aria-label^="Main model:"]')
  const menu = await openMenu(picker, click)
  assert.ok(menu.querySelector('[data-value="deepseek-account/flash"]'))
  await key(document.activeElement, 'Escape')
  snapshot.providers.pop()
  await change('signed-out')
  assert.equal(picker.disabled, true)
  assert.equal(instructions.value, 'Preserve this Router instruction')
  assert.ok(!requests.some(request => request.endpoint === 'settings-save'))
})

test('the public sign-in slot can hand off to the product API key settings', async context => {
  const product = await mountProduct(context)
  const { act, click, document, fill, findButton, key, requests, slots } = product
  assert.ok(!findButton('Sign in to DeepSeek'))
  const draft = document.querySelector('textarea')
  await fill(draft, 'Keep the login draft')
  await act(async () => slots.register({ name: 'settings.models.sign-in' }, ({ complete, useApiKey }) =>
    h('section', { role: 'dialog', 'aria-modal': true, 'aria-label': 'DeepSeek sign-in fixture' },
      h('button', { type: 'button', onClick: complete }, 'Cancel sign-in'),
      h('button', { type: 'button', onClick: useApiKey }, 'Use API key instead'))))
  await act(async () => slots.register({ name: 'settings.section', id: 'models' }, () => h('p', null, 'Native models fixture')))
  await showMethods(product)

  const signIn = findButton('Sign in to DeepSeek')
  await click(signIn)
  await click(findButton('Cancel sign-in'))
  assert.ok(!document.querySelector('[role=dialog]'))
  assert.ok(document.activeElement === signIn, 'cancel returns focus to the sign-in trigger')
  assert.equal(draft.value, 'Keep the login draft')

  await click(signIn)
  await click(findButton('Use API key instead'))
  const dialog = document.querySelector('.bt-superagent-settings')
  assert.ok(findButton('Save key', dialog), 'the alternate sign-in action opens the product key editor')
  assert.doesNotMatch(dialog.textContent, /Native models fixture/u)
  await key(dialog, 'Escape')
  await act(async () => delay(30))
  assert.ok(document.activeElement === findButton('Sign in to DeepSeek'), 'closing the key editor returns focus to the original trigger')
  assert.equal(document.querySelector('#main-message').value, 'Keep the login draft')
  assert.equal(requests.filter(({ endpoint }) => endpoint === 'open').length, 1)
})

test('first model selection skips unavailable choices and returns the original draft to Main after readback', async context => {
  const name = 'Family / ' + 'long model name '.repeat(8).trim()
  const ref = 'custom/family/chat'
  let saved
  const { act, click, document, fill, findButton, key, requests } = await mountProduct(context, {
    settings(initial) {
      saved ??= { ...initial, roles: { ...initial.roles, main: { ...initial.roles.main, model: { provider: 'old', model: 'missing' } } },
        providers: [{ ...initial.providers[0], key: { configured: true } }, { id: 'empty', name: 'Empty', models: [] },
          { id: 'custom', name: 'Custom', models: [{ model: 'family/chat', name, ref }] }] }
      return saved
    },
    responses: { 'settings-save': ({ roles }) => {
      saved = { ...saved, roles, revision: saved.revision + 1 }
      return saved
    } },
  })
  await fill(document.querySelector('#main-message'), 'Resume after model selection')
  const trigger = findButton('Choose a model')
  await key(trigger, 'ArrowDown')
  const menu = await openMenu(trigger, click)
  assert.deepEqual([...menu.querySelectorAll('[role=group]')].map(group => group.getAttribute('aria-label')), ['DeepSeek', 'Custom'])
  assert.ok(!menu.querySelector('[data-value="old/missing"]'))
  assert.equal(document.activeElement.dataset.value, 'deepseek-official/chat')
  await key(document.activeElement, 'ArrowDown')
  assert.equal(document.activeElement.dataset.value, ref)
  assert.ok(document.activeElement.title.includes(name))
  await key(document.activeElement, 'Enter')
  await act(async () => delay(30))
  assert.equal(requests.filter(request => request.endpoint === 'settings-save').length, 1)
  assert.deepEqual(saved.roles.main.model, { provider: 'custom', model: 'family/chat' })
  assert.equal(document.querySelector('.bt-superagent-settings'), null)
  const composer = document.querySelector('#main-message')
  assert.ok(document.activeElement === composer)
  assert.equal(composer.value, 'Resume after model selection')
})

test('one account choice with duplicate model IDs writes once even when readback fails', async context => {
  let failRead = false
  const account = { id: 'deepseek-account', name: 'Account', models: [{ model: 'chat' }, { model: 'fast' }] }
  const product = await mountProduct(context, { settings: snapshot => {
    if (failRead) throw new Error('Temporary catalog outage')
    return { ...snapshot, providers: [...snapshot.providers, account, { id: 'local', name: 'Local', models: [{ model: 'chat' }] }] }
  } })
  const { click, document, fill, findButton, requests, responses, snapshot } = product
  const composer = document.querySelector('#main-message')
  await fill(composer, 'My first draft')
  responses['settings-save'] = ({ roles, expectedRevision }) => {
    assert.equal(expectedRevision, snapshot.revision)
    snapshot.roles = roles
    snapshot.revision++
    failRead = true
    return snapshot
  }
  const menu = await openMenu(findButton('Choose a model'), click)
  assert.deepEqual([...menu.querySelectorAll('[role=menuitemradio]')].map(item => item.dataset.value),
    ['deepseek-account/chat', 'deepseek-account/fast', 'local/chat'])
  await click(menu.querySelector('[data-value="deepseek-account/chat"]'))
  assert.ok(findButton('Retry'))
  assert.ok(!findButton('Choose a model'))
  failRead = false
  await click(findButton('Retry'))
  assert.equal(requests.filter(item => item.endpoint === 'settings-save').length, 1)
  assert.equal(snapshot.roles.main.model.provider, account.id)
  assert.equal(document.activeElement, composer)
  assert.equal(composer.value, 'My first draft')
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 0)
})

test('custom model setup lands on providers, offers the native editor and rechecks Main on return', async context => {
  const product = await mountProduct(context)
  const { act, click, document, fill, findButton, key, responses, slots, snapshot } = product
  const draft = document.querySelector('textarea')
  await fill(draft, 'Keep the custom model draft')
  await showMethods(product)
  await click(findButton('Open Models settings'))
  const productDialog = document.querySelector('.bt-superagent-settings')
  await click(productDialog.querySelector('.bt-provider-summary'))
  assert.ok(findButton('Save key', productDialog), 'the fallback offers the product provider settings')
  await key(productDialog, 'Escape')
  await act(async () => delay(30))

  await act(async () => slots.register({ name: 'settings.section', id: 'models' }, () =>
    h('button', { type: 'button', onClick: () => {
      snapshot.providers[0].key = { ...official.key, configured: true }
      snapshot.providers.push({ id: 'custom', name: 'Custom provider', models: [{ model: 'chat', name: 'Custom chat', ref: 'custom/chat' }] })
    } }, 'Apply native model fixture')))
  const oldCatalog = structuredClone(snapshot)
  const firstRead = Promise.withResolvers()
  let holdRead = true
  responses.settings = ({ limit }) => {
    if (limit === 50 && holdRead) { holdRead = false; return firstRead.promise }
    return snapshot
  }
  await click(findButton('Open Models settings'))
  assert.ok(document.querySelector('[data-part="providers"] .bt-provider-settings'))
  await click(findButton('Open DSH model settings'))
  await click(findButton('Apply native model fixture'))
  const nativeDialog = document.querySelector('.bt-superagent-settings')
  const roles = [...nativeDialog.querySelectorAll('.bt-settings-item')]
    .find(button => button.querySelector('.bt-settings-label')?.textContent === 'Roles')
  await click(roles)
  await click(findButton('Roles', nativeDialog.querySelector('.bt-settings-anchors')))
  const picker = nativeDialog.querySelector('button[aria-label^="Main model:"]')
  const menu = await openMenu(picker, click)
  const customModel = () => menu.querySelector('[role=menuitemradio][data-value="custom/chat"]:enabled')
  assert.ok(customModel(), 'the latest native catalog is selectable')
  await act(async () => firstRead.resolve(oldCatalog))
  assert.ok(customModel(), 'the older settings response does not replace the new catalog')
  await key(document.activeElement, 'Escape')
  assert.ok(document.activeElement === picker)
  await key(nativeDialog, 'Escape')
  await act(async () => delay(30))
  assert.ok(!document.querySelector('.bt-superagent-settings'))
  assert.ok(!findButton('Enter a DeepSeek API key'))
  assert.ok(document.activeElement === document.querySelector('#main-message'))
  assert.equal(document.querySelector('#main-message').value, 'Keep the custom model draft')
})

test('the mounted account menu opens existing settings and returns focus to its launcher', async context => {
  const { act, click, document, findButton, key, window } = await mountProduct(context)
  const sidebar = document.querySelector('.bt-product-side')
  const footer = document.querySelector('.bt-product-footer')
  const account = findButton('Settings', footer)
  const connectors = findButton('Connectors', footer)
  assert.ok(!sidebar.contains(footer))
  assert.ok(!findButton('Connect to Host', sidebar))
  await key(account, 'ContextMenu')
  const menu = document.getElementById(account.getAttribute('aria-controls'))
  const items = [...menu.querySelectorAll('[role=menuitem]')]
  await key(items[0], 'End')
  assert.ok(document.activeElement === items.at(-1))
  await key(items.at(-1), 'ArrowUp')
  await click(document.activeElement)
  assert.ok(!menu.isConnected, 'reduced motion removes the menu immediately')
  const dialog = document.querySelector('.bt-superagent-settings')
  assert.equal(dialog.querySelector('.bt-anchor[aria-current=location]')?.textContent, 'Scheduled tasks')
  await key(dialog, 'Escape')
  await act(async () => delay(30))
  assert.ok(document.activeElement === account)

  await key(account, 'ContextMenu')
  await act(async () => document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
  assert.equal(account.getAttribute('aria-expanded'), 'false')
  assert.ok(document.activeElement === account)

  await click(connectors)
  const connectorDialog = document.querySelector('.bt-superagent-settings')
  assert.equal(connectorDialog.querySelector('[aria-current=page] .bt-settings-label')?.textContent, 'Connect')
  assert.ok(findButton('Mailbox', connectorDialog), 'the real connector settings mounted')
  await click(findButton('Back to workbench', connectorDialog))
  await act(async () => delay(30))
  assert.ok(document.activeElement === connectors)
})

test('a paired viewer can open settings and connection details without access to local setup', async context => {
  const connection = { connected: true, address: 'https://fixture.invalid', instanceId: 'fixture', client: { id: 'viewer', label: 'Viewer' },
    capabilities: ['read'] }
  const { act, click, document, findButton, key, requests, window } = await mountProduct(context, { connection })
  const footer = document.querySelector('.bt-product-footer')
  const settings = findButton('Settings', footer)
  await key(settings, 'ContextMenu')
  const menu = document.getElementById(settings.getAttribute('aria-controls'))
  assert.ok(findButton('Connectors', menu))
  assert.ok(!findButton('Usage', menu))
  assert.ok(!findButton('Automation tasks', menu))
  await key(menu, 'Escape')
  assert.ok(findButton('Connectors', footer))
  assert.ok(!findButton('Enter a DeepSeek API key'))
  assert.ok(document.querySelector('#main-message').disabled)
  window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
  await click(findButton('Search', document.querySelector('.bt-product-side')))
  await click(findButton('Connection', document.querySelector('.bt-product-palette')))
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)))
  assert.match(document.querySelector('[role=dialog]').textContent, /Read-only/u)
  assert.ok(!requests.some(({ endpoint }) => endpoint === 'settings' || endpoint === 'provider-key'))
})

test('Main follows the signed-in account catalog independently of the official API key route', () => {
  const account = { id: 'deepseek-account', models: [{ model: 'deepseek-flash' }] }
  const roles = { main: { model: { provider: account.id, model: 'deepseek-flash' } } }
  assert.equal(mainModelSetup({ roles, providers: [official, account] }), null)
  assert.deepEqual(mainModelSetup({ roles, providers: [official, { ...account, models: [] }] }),
    { keyProvider: official.id, canChooseModel: false })
  assert.deepEqual(mainModelSetup({ roles, providers: [{ ...account, models: [{ model: 'deepseek-v4-pro' }] }] }),
    { keyProvider: null, canChooseModel: true, signedIn: true })
})
