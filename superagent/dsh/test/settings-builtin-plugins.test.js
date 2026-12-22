import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

async function openTools({ click, document }) {
  await click(document.querySelector('[data-superagent-settings-trigger]'))
  await click(document.querySelector('.bt-superagent-settings [data-group="tools"]'))
  return document.querySelector('.bt-settings-anchors [data-target="built-in-plugins"]')
}

test('Built-in plugins opens the native catalog after leaving settings and keeps the current Main', async context => {
  const remotes = {}
  const ui = await mountProduct(context, { native: true, remotes })
  const { act, click, document, layout, navigations, requests, slots } = ui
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
  assert.equal(opens, 1)
  assert.equal(document.querySelector('.bt-superagent-settings'), null)
  assert.match(document.body.textContent, /Host plugin catalog/u)
  assert.deepEqual(navigations, original)
  assert.ok(!requests.some(request => request.endpoint === 'builtin-plugins'))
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
  assert.match(pane.textContent, /This setting is unavailable here/u)
  assert.equal(opens, 0)
  remotes.pluginNavigation = { openList() { opens++ } }
  await click(findButton('Retry', pane))
  assert.equal(opens, 1)
  assert.equal(document.querySelector('.bt-superagent-settings'), null)
  assert.ok(!requests.some(({ endpoint }) => ['builtin-plugins', 'settings-save'].includes(endpoint)))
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
