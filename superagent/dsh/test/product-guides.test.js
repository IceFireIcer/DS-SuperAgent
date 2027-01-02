import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseMenu } from './helpers/menu-select.js'
import { mountProduct } from './helpers/mount-product.js'
import metadata from '../../package.json' with { type: 'json' }
import { DICTIONARY } from '../src/client/i18n.js'
import { tourZh, tourZhTW } from '../src/client/product-tour-i18n.js'

test('role tour follows the live model draft and returns to the original position without saving', async context => {
  const { click, document, findButton, key, requests } = await mountProduct(context, {
    settings: initial => ({ ...initial, roles: {
      main: initial.roles.main,
      router: { ...initial.roles.router, modelSource: 'main' },
      worker: { ...initial.roles.worker, modelSource: 'custom' },
    }, providers: [{ ...initial.providers[0], key: { configured: true }, models: [{ model: 'chat' }, { model: 'next' }] }] }),
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const main = document.querySelector('[data-settings-target=main-model]')
  await chooseMenu(main, 'deepseek-official/next', click)
  const start = findButton('How model following works')
  assert.ok(start)
  const scroll = start.closest('.bt-settings-scroll')
  scroll.scrollTop = 36
  await click(start)
  const tour = document.querySelector('dialog[open]')
  assert.ok(tour.contains(document.activeElement))
  assert.ok(tour.textContent.includes('deepseek-official/next'))
  await click(findButton('Next', tour))
  assert.match(tour.textContent, /Router follows Main/u)
  await click(findButton('Next', tour))
  assert.match(tour.textContent, /Worker uses its own model/u)
  await click(findButton('Back', tour))
  assert.match(tour.textContent, /Router follows Main/u)
  await key(document.activeElement, 'ArrowRight')
  await key(document.activeElement, 'ArrowRight')
  assert.match(tour.textContent, /Model changes/u)
  assert.match(document.querySelector('.bt-model-impact').textContent, /WorkerUnchanged/u)
  scroll.scrollTop = 220
  await key(document.activeElement, 'Escape')
  assert.equal(document.querySelector('dialog[open]'), null)
  assert.equal(document.activeElement, start)
  assert.equal(scroll.scrollTop, 36)
  assert.equal(main.dataset.value, 'deepseek-official/next')
  assert.ok(findButton('Save configuration'))
  assert.equal(requests.some(item => item.endpoint === 'settings-save'), false)
})

test('role tour explains an empty model catalog and supports skipping from a missing target', async context => {
  const { act, click, document, findButton, requests } = await mountProduct(context, {
    settings: initial => ({ ...initial, providers: [] }),
  })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=roles]'))
  const start = findButton('How model following works')
  await click(start)
  const tour = document.querySelector('dialog[open]')
  assert.match(tour.textContent, /No models are available/u)
  const target = document.querySelector('[data-settings-target=main-model]')
  await act(async () => { target.hidden = true })
  assert.match(tour.textContent, /This step is unavailable/u)
  await act(async () => { target.hidden = false })
  assert.match(tour.textContent, /No models are available/u)
  await click(findButton('Skip tour', tour))
  assert.equal(document.activeElement, start)
  assert.equal(document.querySelector('.bt-model-impact'), null)
  assert.equal(requests.some(item => item.endpoint === 'settings-save'), false)
})

test('offline release notes open settings search and the actual daily grid, then return to the selected note', async context => {
  const { click, document, findButton, key, window } = await mountProduct(context, {
    responses: {
      'product-status': () => ({ main: { state: 'ready' } }),
      'usage-breakdown': () => ({ createdAt: Date.now(), total: { calls: 0 }, roles: {}, hourly: [], byWork: [], works: [] }),
      'usage-budget-list': () => ({ budgets: [], background: [] }),
    },
  })
  window.dsSuperagentApp.updates = { state: async () => { throw new Error('offline') } }
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=advanced]'))
  await click(document.querySelector('[data-target=about]'))
  const notes = document.querySelector('[data-release-notes]')
  assert.ok(notes?.textContent.includes(metadata.version))
  const search = findButton('Try settings search', notes)
  await click(search)
  assert.equal(document.activeElement.type, 'search')
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, search)
  await click(findButton('Try daily usage', notes))
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Activity (UTC)')
  assert.equal(document.activeElement.querySelectorAll('.bt-us-cell').length, 371)
  await key(document.activeElement, 'ArrowLeft')
  assert.ok(document.activeElement.querySelector('[data-selected]'))
  await click(findButton('Back to release notes'))
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Daily usage grid')
  assert.ok(document.querySelector('[data-part=about]'))
  await click(findButton('Try settings search'))
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement.textContent, 'Try settings search')
})

test('mismatched app and preview updates remain readable and cannot supply trial actions', async context => {
  const { click, document, findButton, window } = await mountProduct(context, {
    responses: { 'product-status': () => ({ main: { state: 'ready' } }) },
  })
  let checks = 0
  window.dsSuperagentApp.diagnostics = async () => ({ appVersion: '1.0.0' })
  window.dsSuperagentApp.updates = {
    state: async () => ({ phase: 'available', version: '7.2.0-rc.2', target: 'reset-app', notes: '<button>Fake action</button>' }),
    check: async () => { checks++ },
  }
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=advanced]'))
  const notes = document.querySelector('[data-release-notes]')
  assert.ok(notes?.textContent.includes('1.0.0'))
  assert.ok(notes.textContent.includes('Pre-release'))
  assert.ok(notes.textContent.includes('7.2.0-rc.2'))
  assert.equal(notes.querySelector('button'), null)
  assert.equal(checks, 0)
  await click(findButton('Check for updates'))
  assert.equal(checks, 1)
})

test('the access tour shows a binding and its preview without submitting or discarding the change', async context => {
  const item = { id: 'read', name: 'Read', revision: 2, definition: { kind: 'skill', instructions: 'Read.' }, approved: true,
    bindings: [{ role: 'worker', workItemId: 'work-1' }], policies: [] }
  const { click, document, findButton, key, requests } = await mountProduct(context, { responses: {
    'capability-list': () => ({ items: [item] }),
    'capability-resolve': () => ({ statuses: [{ id: 'read', policies: [], reason: 'work-authorization' }] }),
    'workspace-list': () => ({ projects: [], workspaces: [] }),
    'capability-request-list': () => ({ requests: [] }),
    'mcp-status': () => ({ configured: false }),
    'capability-preview': () => ({ id: 'read', revision: 2, reviewKey: 'access-1', rows: [{ id: 'read', name: 'Read',
      scope: item.bindings[0], effect: 'blocked', before: { bound: true }, after: { reason: 'work-authorization' } }] }),
  } })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=tools]'))
  await click(findButton('Access for Read'))
  await click(findButton('Unbind'))
  const confirm = findButton('Confirm change')
  const start = findButton('How access affects work')
  await click(start)
  const tour = document.querySelector('dialog[open]')
  assert.match(tour.textContent, /approved for use/u)
  await click(findButton('Next', tour))
  assert.match(tour.textContent, /Worker · Work item work-1/u)
  await key(document.activeElement, 'ArrowRight')
  assert.match(tour.textContent, /Task authorization/u)
  await click(findButton('Next', tour))
  assert.match(tour.textContent, /Access change preview/u)
  assert.match(tour.textContent, /Work authorization is missing/u)
  await click(findButton('Next', tour))
  assert.match(tour.textContent, /Confirming an access change/u)
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, start)
  assert.equal(findButton('Confirm change'), confirm)
  assert.equal(requests.filter(row => row.endpoint === 'capability-preview').length, 1)
  assert.equal(requests.some(row => row.endpoint === 'capability-bind'), false)
})

test('pending requests explain approval and the current grant separately without starting a review', async context => {
  const candidate = { kind: 'agent-plugin', source: 'npm', name: 'Export', version: '1', dependencies: [] }
  const { click, document, findButton, key, requests } = await mountProduct(context, { responses: {
    'capability-list': () => ({ items: [] }),
    'capability-request-list': () => ({ requests: [{ id: 'pending', revision: 1, candidate, permissions: ['read'],
      purpose: 'Export', environment: 'workspace', decision: 'pending', requiresRestart: false,
      stages: { installation: 'pending', enablement: 'pending', resourceGrant: 'pending', actionGrant: 'pending' } }] }),
    'mcp-status': () => ({ configured: false }),
  } })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=tools]'))
  await click(document.querySelector('[data-extension-id]'))
  const start = findButton('How access affects work')
  await click(start)
  await key(document.activeElement, 'ArrowRight')
  const tour = document.querySelector('dialog[open]')
  assert.match(tour.textContent, /Binding and credential grants require separate confirmation/u)
  await click(findButton('Done', tour))
  assert.equal(document.activeElement, start)
  assert.equal(requests.some(row => ['capability-preview', 'capability-request-review'].includes(row.endpoint)), false)
})

test('paired clients read release notes and a limited approval tour without loading local diagnostic or policy data', async context => {
  const connection = { connected: true, address: 'https://fixture.invalid', instanceId: 'fixture',
    client: { id: 'viewer', label: 'Viewer' }, capabilities: ['read'] }
  const { click, document, findButton, requests, window } = await mountProduct(context, { connection,
    responses: { 'capability-list': () => ({ items: [{ id: 'read', name: 'Read', approved: true, kind: 'skill' }] }) } })
  let localReads = 0
  window.dsSuperagentApp.diagnostics = () => { localReads++ }
  window.dsSuperagentApp.updates = { state: () => { localReads++ } }
  await click(findButton('Settings', document.querySelector('.bt-product-footer')))
  await click(document.querySelector('[data-group=tools]'))
  await click(findButton('How access affects work'))
  const tour = document.querySelector('dialog[open]')
  assert.match(tour.textContent, /read-only/u)
  await click(findButton('Done', tour))
  await click(document.querySelector('[data-group=advanced]'))
  await click(document.querySelector('[data-target=about]'))
  const notes = document.querySelector('[data-release-notes]')
  assert.ok(notes.textContent.includes('Daily usage grid'))
  assert.equal(notes.querySelector('button'), null)
  assert.equal(localReads, 0)
  assert.equal(requests.some(row => ['capability-preview', 'capability-resolve', 'product-status'].includes(row.endpoint)), false)
})

test('tour and release copy is registered in both Chinese locales with the original placeholders', () => {
  assert.deepEqual(Object.keys(tourZh).sort(), Object.keys(tourZhTW).sort())
  const fields = text => (text.match(/[{][a-z]+[}]/gu) ?? []).sort()
  for (const locale of ['zh', 'zh-TW']) {
    for (const key of Object.keys(tourZh)) {
      const translated = DICTIONARY[locale][key]
      assert.ok(translated, key)
      assert.deepEqual(fields(translated), fields(key), key)
    }
  }
})
