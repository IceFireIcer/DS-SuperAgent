import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AccountModelOverview } from '../src/client/account-settings.js'
import { accountSettingsZh, accountSettingsZhTw } from '../src/client/account-settings-locales.js'
import { modelReadiness, roleModelReady } from '../src/client/model-readiness.js'
import { mainModelSetup } from '../src/client/product-model-onboarding.js'

const account = { id: 'deepseek-account', models: [{ model: 'chat' }] }
const local = { id: 'local', models: [{ id: 'fast' }, { id: 'archived' }], checkableModels: [{ id: 'fast' }] }
const failure = { id: 'other', models: [], errorCode: 'PROVIDER_UNAVAILABLE' }
const roles = { main: { model: { provider: local.id, model: 'archived' } }, router: { model: { provider: local.id, model: 'fast' } } }
const render = (overview, canEdit = () => true) => JSDOM.fragment(renderToStaticMarkup(h(AccountModelOverview, {
  overview: { signIn() {}, openClassic() {}, retryModels() {}, ...overview }, canEdit, onNavigate() {},
})))

test('the account, available models and selected role routes are independent facts', () => {
  const snapshot = { roles, providers: [account, local, failure] }
  const state = modelReadiness(snapshot)
  assert.equal(state.signedIn, true)
  assert.equal(state.modelCount, 2)
  assert.equal(state.providerCount, 2)
  assert.equal(state.incomplete, true)
  assert.deepEqual(state.roles, [
    { role: 'main', ref: 'local/archived', ready: false }, { role: 'router', ref: 'local/fast', ready: true },
    { role: 'worker', ref: '', ready: false },
  ])
  assert.equal(roleModelReady(roles.router.model, [{ ...local, key: { configured: false, optional: false } }]), false)
  assert.equal(mainModelSetup({ ...snapshot, roles: { main: roles.router } }), null)
  const overview = render({ snapshot })
  assert.match(overview.textContent, /Signed in to DeepSeek/u)
  assert.doesNotMatch(overview.textContent, /Sign in to DeepSeek/u)
  assert.match(overview.textContent, /2 configured providers · 2 selectable models/u)
  assert.match(overview.textContent, /Choose a model for Main/u)
  assert.match(overview.textContent, /Some provider catalogs could not be loaded/u)
  assert.match(overview.textContent, /Review auxiliary models/u)
  assert.match(overview.textContent, /Classic Agent mode/u)
})

test('the overview shows three role shortcuts, with catalog counts and full model routes on demand', () => {
  const snapshot = { roles: { ...roles, main: { model: { provider: account.id, model: 'chat' } }, worker: roles.router },
    providers: [account, local] }
  const overview = render({ snapshot })
  const details = overview.querySelector('details')
  assert.ok(details, 'model details are available')
  assert.equal(details.open, false)
  assert.match(details.textContent, /2 selectable models/u)
  assert.match(details.textContent, /Main model.*deepseek-account\/chat.*Router.*local\/fast.*Worker.*local\/fast/u)
  details.remove()
  assert.equal(overview.textContent.match(/DeepSeek/gu)?.length, 1)
  const shortcuts = [...overview.querySelectorAll('button.bt-ov-bot')]
  assert.deepEqual(shortcuts.map(button => button.querySelector('.bt-ov-bot-name').textContent), ['Main', 'Router', 'Worker'])
  assert.deepEqual(shortcuts.map(button => button.title), ['deepseek-account/chat', 'local/fast', 'local/fast'])
  assert.doesNotMatch(overview.textContent, /Ready|selectable models|deepseek-account\/chat|local\/fast/u)
})

test('loading, empty and failed catalogs offer the corresponding next step and respect permissions', () => {
  const snapshot = { roles, providers: [] }
  assert.match(render({ snapshot, loading: true }).textContent, /Loading model catalog/u)
  assert.match(render({ snapshot }).textContent, /Set up a model/u)
  const failed = { ...snapshot, providers: [failure] }
  assert.equal(mainModelSetup(failed).catalogFailed, true)
  assert.match(render({ snapshot: failed }).textContent, /Retry/u)
  assert.doesNotMatch(render({ snapshot: failed }).textContent, /0 selectable models/u)
  assert.equal(render({ snapshot }, () => false).childElementCount, 0)
  assert.doesNotMatch(render({ snapshot }, id => id === 'roles').textContent, /DeepSeek|Classic Agent|auxiliary models/u)
})

test('account translations preserve the placeholders used in the catalog counts', () => {
  for (const [key, value] of Object.entries(accountSettingsZh)) {
    const fields = text => (text.match(/\{\w+\}/gu) ?? []).sort()
    assert.deepEqual(fields(value), fields(key))
    assert.deepEqual(fields(accountSettingsZhTw[key]), fields(key))
  }
})
