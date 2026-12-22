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

test('role details distinguish saved and running models and refresh scoped permissions independently of the draft', async context => {
  const router = { ...roles.router, model: profile('old-main').model }
  let enabled = false
  const { click, document, findButton } = await mountProduct(context, {
    settings: initial => ({ ...initial, ...snapshot, history: [
      { revision: 1, roles: { router } }, { revision: 2, roles: { ...snapshot.history[0].roles, router } },
    ] }),
    responses: {
      'preset-applications': () => ({ items: [{ targetRole: 'worker', revision: 3, presetId: 'reviewer', presetRevision: 7 }] }),
      'capability-list': () => ({ items: [{ id: 'skill-1', name: 'review', kind: 'skill' }] }),
      'capability-resolve': ({ scope }) => ({ statuses: scope.role === 'worker' ? [
        { id: 'skill-1', discoverable: true, reason: enabled ? undefined : 'approval', wouldLoad: enabled, policies: [{ level: 'role' }] },
      ] : [] }),
    },
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const details = label => document.querySelector(`summary[aria-label="${label} details"]`)
  await click(details('Worker'))
  const worker = details('Worker').parentElement
  assert.match(worker.textContent, /Preset · reviewer v7/u)
  assert.match(worker.textContent, /Effective model · mock\/worker-current/u)
  const running = worker.querySelector('.bt-role-use')
  assert.match(running.textContent, /Configuration v2 · mock\/at-execution/u)
  assert.doesNotMatch(running.textContent, /other-route|worker-current/u)
  assert.match(worker.textContent, /review · Role · Needs approval/u)
  assert.match(worker.textContent, /No available skill matches missing\./u)
  enabled = true
  await click(findButton('Refresh capabilities', worker))
  assert.match(worker.textContent, /review · Role · Loads on the next turn/u)
  await click(details('Router'))
  const plan = details('Router').parentElement.textContent
  assert.match(plan, /Model source · Follow Main/u)
  assert.match(plan, /Saved source · Instance defaults/u)
  assert.doesNotMatch(plan, /review · Role/u)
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

test('role details keep unavailable history, activity and capability status explicit', async context => {
  const { click, document, findButton } = await mountProduct(context, { settings: initial => ({ ...initial, revision: 3 }) })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const details = document.querySelector('summary[aria-label="Main details"]')
  await click(details)
  assert.match(details.parentElement.textContent, /Saved source unavailable/u)
  assert.match(details.parentElement.textContent, /Activity unavailable/u)
  assert.match(details.parentElement.textContent, /Capability status unavailable/u)
})

test('both role dictionaries cover the same messages and preserve interpolation', () => {
  assert.deepEqual(Object.keys(roleSettingsZh).sort(), Object.keys(roleSettingsZhTw).sort())
  const variables = text => (text.match(/\{\w+\}/gu) ?? []).sort()
  for (const messages of [roleSettingsZh, roleSettingsZhTw]) {
    for (const [key, text] of Object.entries(messages)) assert.deepEqual(variables(text), variables(key))
  }
})
