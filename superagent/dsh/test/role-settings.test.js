import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RoleConfiguration } from '../src/client/role-settings.js'
import { roleSettingsZh, roleSettingsZhTw } from '../src/client/role-settings-locales.js'
import { mountProduct } from './helpers/mount-product.js'

const render = (component, props) => JSDOM.fragment(renderToStaticMarkup(h(component, props)))
const profile = model => ({ name: model, model: { provider: 'mock', model }, instructions: `Follow ${model}`, skills: [] })
const roles = { main: profile('main-current'), router: { ...profile('Router'), instructions: '', modelSource: 'main', model: profile('main-current').model },
  worker: { ...profile('worker-current'), instructions: '', modelSource: 'custom', skills: ['review', 'missing'] } }
const use = { id: 'use-1', role: 'worker', sessionId: 'session-1', revision: 2, createdAt: 100,
  worker: { provider: 'mock', model: 'at-execution', effort: 'high' }, router: { provider: 'mock', model: 'other-route' } }
const snapshot = { revision: 3, roles, uses: [use], runningUseIds: [use.id], activityObservedAt: 101,
  history: [{ revision: 2, roles: { ...roles, worker: profile('older') } }] }

for (const [name, data] of [['empty configuration', {}], ['running session', snapshot], ['reserved skills', { roles }]]) {
  test('role cards only request editable settings with ' + name, async context => {
    const { click, document, findButton, requests } = await mountProduct(context, {
      settings: initial => ({ ...initial, ...data }),
    })
    await click(findButton('Settings'))
    await click(document.querySelector('[data-group=roles]'))
    const page = document.querySelector('[data-part=roles]')
    assert.deepEqual(requests.filter(({ endpoint }) => ['capability-list', 'capability-resolve', 'preset-applications'].includes(endpoint)), [])
    assert.doesNotMatch(page.textContent, /Details|Saved source|Effective model|Running sessions|Skills and tools|Refresh capabilities|at-execution/u)
    assert.deepEqual([...page.querySelectorAll('[data-role] summary[aria-label]')].map(item => item.getAttribute('aria-label')),
      ['Main', 'Router', 'Worker'].map(role => role + ' instructions · Edit'))
  })
}

test('history uses the recorded route and exact instruction version, including sparse older records', () => {
  const history = render(RoleConfiguration, { snapshot, use })
  assert.match(history.textContent, /at-execution/u)
  assert.match(history.textContent, /Follow older/u)
  assert.doesNotMatch(history.textContent, /worker-current|other-route/u)
  const older = { ...snapshot, history: [], uses: [{ ...use, role: 'main' }], runningUseIds: undefined }
  const sparse = render(RoleConfiguration, { snapshot: older, use: older.uses[0] })
  assert.match(sparse.textContent, /Not recorded/u)
  assert.match(sparse.textContent, /Instructions for this version are unavailable/u)
  assert.doesNotMatch(sparse.textContent, /at-execution|other-route|main-current/u)
})

test('both role dictionaries cover the same messages and preserve interpolation', () => {
  assert.deepEqual(Object.keys(roleSettingsZh).sort(), Object.keys(roleSettingsZhTw).sort())
  const variables = text => (text.match(/\{\w+\}/gu) ?? []).sort()
  for (const messages of [roleSettingsZh, roleSettingsZhTw]) {
    for (const [key, text] of Object.entries(messages)) assert.deepEqual(variables(text), variables(key))
  }
})
