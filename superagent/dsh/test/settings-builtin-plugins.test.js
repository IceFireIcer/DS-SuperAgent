import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

async function openTools({ click, document }) {
  await click(document.querySelector('[data-superagent-settings-trigger]'))
  await click(document.querySelector('.bt-superagent-settings [data-group="tools"]'))
  return document.querySelector('.bt-settings-anchors [data-target="built-in-plugins"]')
}

const inventory = { managementAvailable: true, entries: [
  { id: 'notes', name: '@deepseek-ai/notes', scope: 'Host', enabled: true, phase: 'active' },
  { id: 'review/notes', name: '@deepseek-ai/notes', scope: 'Agent preset · review (conditional)', enabled: 'conditional', phase: null },
  { id: 'failed', name: '@deepseek-ai/failed', scope: 'Host', enabled: true, phase: 'failed' },
] }

test('Built-in plugins keeps the searchable Host inventory open until an explicit hand-off and re-reads it on return', async context => {
  const remotes = {}
  let fresh = false
  const ui = await mountProduct(context, { native: true, remotes, responses: {
    'builtin-plugins': () => fresh ? { entries: [inventory.entries[2]] } : inventory,
  } })
  const { act, click, document, fill, layout, navigations, requests, slots } = ui
  const original = [...navigations]
  const anchor = await openTools(ui)
  let opens = 0
  await act(async () => {
    slots.register({ name: 'main', key: 'fixture-plugins' }, () => 'Host plugin catalog')
    remotes.pluginNavigation = { openList() {
      opens++
      layout.selectPanel('fixture-plugins')
    } }
  })
  await click(anchor)
  const pane = document.querySelector('[data-part="built-in-plugins"]')
  assert.equal(opens, 0)
  assert.match(pane.textContent, /Load failed/u)
  await fill(pane.querySelector('[data-plugin-search]'), 'notes')
  assert.equal(pane.querySelectorAll('[data-plugin-name]').length, 2)
  assert.match(pane.textContent, /Agent preset · review/u)
  assert.equal(pane.querySelector('[data-plugin-enabled="conditional"]').dataset.pluginScope, 'Agent preset · review')
  assert.match(pane.textContent, /Conditional/u)
  assert.match(pane.textContent, /Not loaded/u)
  assert.doesNotMatch(pane.textContent, /Load failed/u)
  await click(pane.querySelector('[data-plugin-manager]'))
  assert.equal(opens, 1)
  assert.equal(document.querySelector('.bt-superagent-settings'), null)
  assert.match(document.body.textContent, /Host plugin catalog/u)
  assert.deepEqual(navigations, original)
  fresh = true
  await act(async () => layout.selectPanel(null))
  await click(await openTools(ui))
  assert.equal(document.querySelectorAll('[data-plugin-name]').length, 1)
  assert.equal(requests.filter(request => request.endpoint === 'builtin-plugins').length, 2)
})

test('plugin navigation waits for the draft decision and rechecks the current Peer on retry', async context => {
  let opens = 0
  const remotes = { pluginNavigation: { openList() { opens++ } } }
  const { click, document, fill, findButton, requests } = await mountProduct(context, { remotes })
  await click(document.querySelector('[data-superagent-settings-trigger]'))
  await click(document.querySelector('[data-group="roles"]'))
  const field = document.querySelector('[aria-label="Main instructions"]')
  await fill(field, 'Review before leaving')
  await click(findButton('Search', document.querySelector('.bt-settings-rail')))
  await fill(document.querySelector('.bt-set-search-input'), 'Built-in plugins')
  const hit = document.querySelector('.bt-set-search-hit')
  await click(hit)
  await click(findButton('Keep editing'))
  assert.equal(field.value, 'Review before leaving')
  assert.equal(opens, 0)
  await click(hit)
  delete remotes.pluginNavigation
  await click(findButton('Discard changes'))
  const pane = document.querySelector('[data-part="built-in-plugins"]')
  assert.match(pane.textContent, /Could not load/u)
  assert.equal(pane.querySelector('[data-plugin-manager]'), null)
  assert.equal(opens, 0)
  remotes.pluginNavigation = { openList() { opens++ } }
  await click(findButton('Retry', pane))
  await click(pane.querySelector('[data-plugin-manager]'))
  assert.equal(opens, 1)
  assert.equal(document.querySelector('.bt-superagent-settings'), null)
  assert.equal(requests.filter(({ endpoint }) => endpoint === 'builtin-plugins').length, 2)
  assert.ok(!requests.some(({ endpoint }) => endpoint === 'settings-save'))
})

test('a paired read-only client cannot open the desktop plugin manager', async context => {
  const connection = { connected: true, address: 'https://fixture.invalid', instanceId: 'fixture',
    client: { id: 'viewer', label: 'Viewer' }, capabilities: ['read'] }
  let opens = 0
  const ui = await mountProduct(context, { connection, remotes: { pluginNavigation: { openList() { opens++ } } } })
  assert.equal(await openTools(ui), null)
  assert.equal(opens, 0)
  assert.ok(!ui.requests.some(request => request.endpoint === 'builtin-plugins'))
})

test('only a matching writable Host row can change after revalidation, with failure, retry and restart shown separately', async context => {
  const calls = []
  let response = 'failed'
  let writable = true
  const manager = {
    async listPlugins() {
      return { ok: true, value: [{ entryId: 'notes', moduleName: '@deepseek-ai/notes', enabled: true,
        ...(writable ? { patchId: 'notes' } : { readOnlyReason: 'managed' }) }] }
    },
    async setPluginEnabled(id, enabled) {
      calls.push([id, enabled])
      return { ok: true, value: { application: response, changed: response !== 'failed', target: id, enabled } }
    },
  }
  const ui = await mountProduct(context, { remotes: { 'remote.pluginManager': manager }, responses: { 'builtin-plugins': () => inventory } })
  const { click, document, findButton, requests } = ui
  await click(await openTools(ui))
  const row = () => document.querySelector('[data-plugin-name="@deepseek-ai/notes"]')
  await click(row())
  await click(findButton('Disable plugin'))
  assert.equal(calls.length, 0)
  await click(findButton('Confirm change'))
  assert.match(document.body.textContent, /Could not change this plugin/u)
  assert.deepEqual(calls, [['notes', false]])
  response = 'restart-required'
  await click(findButton('Disable plugin'))
  await click(findButton('Confirm change'))
  assert.match(document.body.textContent, /Restart DSH/u)
  assert.equal(calls.length, 2)
  assert.equal(requests.filter(r => r.endpoint === 'builtin-plugins').length, 3)
  await click(findButton('Refresh'))
  await click(findButton('Disable plugin'))
  writable = false
  await click(findButton('Confirm change'))
  assert.equal(calls.length, 2)
  assert.equal(findButton('Disable plugin'), undefined)
  assert.doesNotMatch(document.body.textContent, /managed|patchId/u)
})
