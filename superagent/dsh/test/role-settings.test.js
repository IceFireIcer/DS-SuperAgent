import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RoleComparisonTable, RoleConfiguration } from '../src/client/role-settings.js'
import { roleSettingsZh, roleSettingsZhTw } from '../src/client/role-settings-locales.js'

const render = (component, props) => JSDOM.fragment(renderToStaticMarkup(h(component, props)))
const profile = model => ({ name: model, model: { provider: 'mock', model }, instructions: `Follow ${model}`, skills: [] })
const roles = { main: profile('main-current'), router: profile('router-current'),
  worker: { ...profile('worker-current'), skills: ['review', 'missing'] } }
const use = { id: 'use-1', role: 'worker', sessionId: 'session-1', revision: 2, createdAt: 100,
  worker: { provider: 'mock', model: 'at-execution', effort: 'high' }, router: { provider: 'mock', model: 'other-route' } }
const snapshot = { revision: 3, roles, uses: [use], runningUseIds: [use.id], activityObservedAt: 101,
  history: [{ revision: 2, roles: { ...roles, worker: profile('older') } }] }

test('role comparison separates saved, running, draft and concurrent revisions with scoped permissions', () => {
  const facts = { applications: [{ targetRole: 'worker', revision: 3, presetId: 'reviewer', presetRevision: 7 }],
    applicationsComplete: true, capabilities: { main: [], worker: [
      { name: 'review', id: 'skill-1', kind: 'skill', discoverable: true, reason: 'approval', policies: [{ level: 'role' }] },
    ] } }
  const table = render(RoleComparisonTable, { snapshot, facts, draft: { ...roles, main: profile('draft') },
    conflict: { revision: 4, roles: { ...roles, main: profile('remote') } } })
  assert.deepEqual([...table.querySelectorAll('thead th')].map(cell => cell.textContent), ['Role', 'Main', 'Router', 'Worker'])
  const row = title => [...table.querySelectorAll('tbody tr')].find(item => item.querySelector('th').textContent === title)
  assert.match(row('Saved source').textContent, /Preset · reviewer v7/u)
  assert.match(row('Next turn · v3').textContent, /mock\/worker-current/u)
  assert.match(row('Running sessions').textContent, /Configuration v2 · mock\/at-execution/u)
  assert.doesNotMatch(row('Running sessions').textContent, /other-route|worker-current/u)
  assert.match(row('Skills and tools').textContent, /review · Role · Needs approval/u)
  assert.match(row('Skills and tools').textContent, /No available skill matches missing\./u)
  assert.match(row('Current draft').textContent, /mock\/draft/u)
  assert.match(row('Latest configuration v4').textContent, /mock\/remote/u)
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
  const comparison = render(RoleComparisonTable, { snapshot: older, facts: { applications: [], capabilities: {} } })
  assert.match(comparison.textContent, /Saved source unavailable/u)
  assert.match(comparison.textContent, /Activity unavailable/u)
  assert.match(comparison.textContent, /Capability status unavailable/u)
})

test('both role dictionaries cover the same messages and preserve interpolation', () => {
  assert.deepEqual(Object.keys(roleSettingsZh).sort(), Object.keys(roleSettingsZhTw).sort())
  const variables = text => (text.match(/\{\w+\}/gu) ?? []).sort()
  for (const messages of [roleSettingsZh, roleSettingsZhTw]) {
    for (const [key, text] of Object.entries(messages)) assert.deepEqual(variables(text), variables(key))
  }
})
