import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RoleConfiguration, RoleEditors } from '../src/client/role-settings.js'
import { roleSettingsZh, roleSettingsZhTw } from '../src/client/role-settings-locales.js'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'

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

test('model changes distinguish inherited and independent routes with the same model and preserve role edits', async context => {
  const configured = (model, effort, modelSource) => ({ ...profile(model), model: { provider: 'mock', model, effort }, modelSource })
  const original = {
    main: configured('pro', 'high'),
    router: { ...configured('pro', 'low', 'main'), instructions: 'Plan {{goal}}.' },
    worker: { ...configured('flash', 'high', 'custom'), instructions: 'Check {{goal}} under {{constraints}}.' },
  }
  let saved
  const { click, document, findButton, requests } = await mountProduct(context, {
    settings: initial => ({ ...initial, roles: saved ?? original, revision: saved ? 2 : 1,
      providers: [{ id: 'mock', models: [{ model: 'pro' }, { model: 'flash' }] }] }),
    responses: {
      'settings-efforts': () => ({ efforts: [{ id: 'high' }, { id: 'low' }] }),
      'settings-save': ({ roles }) => { saved = roles; return { roles, revision: 2 } },
    },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const page = document.querySelector('[data-part=roles]')
  const main = page.querySelector('[data-settings-target=main-model]')
  const worker = page.querySelector('[data-settings-target=worker-model]')
  const impact = () => page.querySelector('.bt-model-impact')
  assert.equal(impact(), null)
  await chooseMenu(main, 'mock/flash', click)
  const rows = [...impact().tBodies[0].rows]
  assert.deepEqual(rows.map(row => row.hasAttribute('data-changed')), [true, true, false])
  assert.match(rows[1].cells[1].textContent, /mock\/pro.*Follow Main/u)
  assert.match(rows[1].cells[2].textContent, /mock\/flash.*Follow Main/u)
  assert.match(rows[2].cells[0].textContent, /Worker.*Unchanged/u)
  assert.match(rows[2].cells[2].textContent, /mock\/flash.*Independent/u)
  await chooseMenu(worker, 'main', click)
  assert.equal(rows[2].hasAttribute('data-changed'), true)
  assert.doesNotMatch(rows[2].cells[0].textContent, /Unchanged/u)
  assert.match(rows[2].cells[2].textContent, /mock\/flash.*Follow Main/u)
  await chooseMenu(worker, 'mock/flash', click)
  assert.equal(requests.some(item => item.endpoint === 'settings-save'), false)
  await click(findButton('Save configuration', page))
  assert.equal(impact(), null)
  for (const role of Object.keys(original)) {
    assert.equal(saved[role].model.model, 'flash')
    assert.equal(saved[role].modelSource, original[role].modelSource)
    assert.equal(saved[role].model.effort, original[role].model.effort)
    assert.equal(saved[role].instructions, original[role].instructions)
  }
})

test('remote role editors omit the local engine inspector even when the Host call is supplied', () => {
  const controls = { snapshot, draft: roles, instanceId: 'fixture', call: assert.fail, modelOptions: [], efforts: {} }
  assert.equal(render(RoleEditors, { ...controls, remote: true }).querySelector('.bt-agent-engines'), null)
  assert.ok(render(RoleEditors, { ...controls, remote: false }).querySelector('.bt-agent-engines'))
})

test('engine inspection is on demand, and registration never implies Worker availability', async context => {
  const available = { status: 'available', blockers: [] }
  const blocked = code => ({ status: 'blocked', blockers: [{ code }] })
  const { click, document, findButton, requests, responses } = await mountProduct(context, {
    responses: { 'worker-engine-status': () => { throw new Error('Inspection failed') } },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const toggle = findButton('Agent engine status')
  const inspections = () => requests.filter(item => item.endpoint === 'worker-engine-status')
  assert.equal(inspections().length, 0)
  await click(toggle)
  assert.match(document.querySelector('.bt-agent-engines').textContent, /Capability status unavailable/u)
  assert.deepEqual(inspections()[0].payload, { instanceId: 'fixture' })
  responses['worker-engine-status'] = () => ({ engines: [
    { engine: 'claude-code', version: '0.3.0', registered: true, delegation: blocked('TOOL_SCOPE_UNAVAILABLE'),
      worker: blocked('WORKER_LIFECYCLE_UNAVAILABLE') },
    { engine: 'codex', version: null, registered: false, delegation: blocked('PROVIDER_UNAVAILABLE'), worker: blocked('PROVIDER_UNAVAILABLE') },
    { engine: 'pi', registered: true, delegation: available, worker: blocked('WORKER_LIFECYCLE_UNAVAILABLE') },
  ] })
  await click(findButton('Retry', document.querySelector('.bt-agent-engines')))
  const table = document.querySelector('.bt-engine-status')
  const [claude, codex, pi] = table.tBodies[0].rows
  assert.match(claude.cells[0].textContent, /Claude Code.*Registered.*0\.3\.0/u)
  assert.match(claude.cells[1].textContent, /Blocked.*Tool and path limits/u)
  assert.match(claude.cells[2].textContent, /Blocked.*Worker lifecycle/u)
  assert.match(codex.cells[0].textContent, /Codex.*Not registered/u)
  assert.equal(pi.cells[1].textContent, 'Available')
  assert.match(pi.cells[2].textContent, /Blocked/u)
  assert.equal(table.querySelector('button, input, select'), null)
  await click(toggle)
  assert.equal(table.isConnected, false)
  assert.equal(inspections().length, 2)
  assert.equal(requests.some(item => item.endpoint === 'settings-save'), false)
})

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
