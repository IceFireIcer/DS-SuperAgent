import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'

const service = { id: 'github', name: 'GitHub', category: 'dev', state: 'ready', revision: 1, auth: { kind: 'none' } }
const github = { provider: 'github', state: 'authorized', revision: 1, sourceConfigured: false }
const account = (id, name) => ({ platform: 'telegram', accountId: id, label: name, configured: true,
  state: 'connected', paired: true, revision: 1, fields: [] })
const capability = { id: 'github', name: 'GitHub', approved: false, revision: 1,
  definition: { kind: 'skill', instructions: 'Review the supplied file.' }, bindings: [] }
const responses = {
  'connector-registry': () => ({ catalog: [service, { ...service, custom: true }], items: [github], canStoreCredentials: true }),
  'mailbox-account': () => ({ items: [{ id: 'mail', label: 'Support', revision: 1 }], canStoreCredentials: true }),
  'mailbox-rule': () => ({ items: [], sending: [] }),
  'im-accounts': () => ({ accounts: [account('one', 'Office bot'), account('two', 'Personal bot')] }),
  'capability-list': () => ({ items: [capability] }),
  'capability-resolve': () => ({ statuses: [], items: [] }),
  'capability-request-list': () => ({ requests: [] }),
  'builtin-plugins': () => ({ entries: [] }),
  'preset-list': () => ({ items: [], cursor: null }),
  'mcp-status': () => ({ configured: false }),
}

async function openDirectory(ui) {
  await ui.click(ui.document.querySelector('[data-superagent-settings-trigger]'))
  await ui.click(ui.document.querySelector('[data-group="tools"]'))
  await ui.click(ui.document.querySelector('[data-target="extensions"]'))
  return ui.document.querySelector('[data-part="extensions"]')
}

test('the extensions directory distinguishes same-name purposes and accounts and opens the exact service', async context => {
  const ui = await mountProduct(context, { responses })
  const pane = await openDirectory(ui)
  const { click, document, fill, findButton, key, requests } = ui
  const input = pane.querySelector('[data-extension-search]')
  await fill(input, 'github')
  const hits = pane.querySelectorAll('[data-extension-id]')
  assert.equal(hits.length, 3)
  assert.deepEqual([...hits].map(row => row.dataset.extensionKind).sort(), ['capability', 'service', 'source'])
  await key(input, 'ArrowDown')
  assert.equal(document.activeElement.dataset.extensionKind, 'capability')
  await click(pane.querySelector('[data-extension-kind="service"]'))
  assert.match(pane.textContent, /GitHub/u)
  assert.equal(pane.querySelector('[data-extension-search]'), null)
  assert.ok(pane.querySelector('.bt-app-detail'))
  await click(findButton('Back to extensions', pane))
  assert.equal(pane.querySelector('[data-extension-search]').value, 'github')
  assert.equal(document.activeElement.dataset.extensionKind, 'service')
  await fill(pane.querySelector('[data-extension-search]'), '机器人')
  assert.equal(pane.querySelectorAll('[data-extension-id]').length, 2)
  await click(pane.querySelector('[data-extension-id="two"]'))
  assert.match(pane.textContent, /Personal bot/u)
  assert.ok(!requests.some(r => ['connector-service', 'capability-save', 'settings-save'].includes(r.endpoint)))
})

test('failed directory sources retry independently and late reads cannot populate another page', async context => {
  let fail = true
  let pending
  const ui = await mountProduct(context, { responses: { ...responses,
    'mailbox-account': () => { if (fail) throw new Error('private text'); return { items: [] } },
  } })
  const pane = await openDirectory(ui)
  const { click, fill, act, document, findButton, requests } = ui
  assert.equal(pane.querySelectorAll('[data-extension-kind="im"]').length, 2)
  assert.doesNotMatch(pane.textContent, /private text/u)
  const row = pane.querySelector('[data-extension-source-error="mail"]')
  const before = requests.filter(r => r.endpoint === 'im-accounts').length
  fail = false
  await click(findButton('Retry', row))
  assert.equal(pane.querySelector('[data-extension-source-error="mail"]'), null)
  assert.equal(requests.filter(r => r.endpoint === 'im-accounts').length, before)
  ui.responses['connector-registry'] = () => new Promise(resolve => { pending = resolve })
  await click(findButton('Refresh', pane))
  await fill(pane.querySelector('[data-extension-search]'), 'telegram')
  await click(document.querySelector('[data-target="built-in-plugins"]'))
  await act(async () => pending({ catalog: [{ ...service, name: 'Late private object' }], items: [] }))
  assert.doesNotMatch(document.body.textContent, /Late private object/u)
})

test('paired read-only directories use authorized summaries and erase results on access loss', async context => {
  const connection = { connected: true, address: 'https://fixture.invalid', instanceId: 'fixture', client: { id: 'reader' }, capabilities: ['read'] }
  let denied = false
  const ui = await mountProduct(context, { connection, responses: { ...responses,
    'capability-list': () => {
      if (denied) throw Object.assign(new Error('Access denied.'), { code: 'SOURCE_NOT_AUTHORIZED' })
      return { items: [{ id: 'github', name: 'GitHub', revision: 1, kind: 'skill', approved: true }] }
    },
  } })
  const pane = await openDirectory(ui)
  assert.ok(pane.querySelector('[data-extension-kind="capability"]'))
  assert.equal(pane.querySelector('[data-extension-add]'), null)
  assert.equal(ui.requests.filter(r => ['builtin-plugins', 'preset-list', 'mcp-status', 'capability-request-list'].includes(r.endpoint)).length, 0)
  denied = true
  await ui.click(ui.findButton('Refresh', pane))
  assert.equal(ui.document.querySelector('[data-part="extensions"]'), null)
  assert.doesNotMatch(ui.document.body.textContent, /Personal bot/u)
})

test('purpose and state counts agree after an approval, repeated receipts, scope changes and partial failure', async context => {
  let approved = false
  let revoke
  const plugin = { id: 'host-row', scope: 'Host', name: '@deepseek-ai/notes', enabled: true, phase: 'active' }
  const preset = { id: 'private', revision: 1, status: 'active', preset: { id: 'private', name: 'Research', model: { provider: 'local', model: 'demo' } } }
  const remotes = { remoteAccess: { whenAccess(action, grant) {
    const dispose = grant()
    if (action === 'pluginInventory/list') revoke = dispose
    return dispose
  } } }
  const ui = await mountProduct(context, { remotes, responses: { ...responses,
    'builtin-plugins': () => ({ entries: [plugin, plugin, { ...plugin, id: 'writer/host-row', scope: 'Agent preset · writer', phase: 'failed' }] }),
    'preset-list': ({ after }) => after ? { items: [preset] } : { items: [], cursor: 'more' },
    'capability-list': () => ({ items: [{ ...capability, approved }] }),
    'mailbox-account': () => { throw new Error('unavailable') },
  } })
  const pane = await openDirectory(ui)
  const { click, act, findButton, fill } = ui
  const hits = () => pane.querySelectorAll('button[data-extension-id]')
  const needs = () => pane.querySelector('[data-extension-filter="attention"]')
  assert.equal(hits().length, 8)
  assert.equal(pane.querySelectorAll('[data-extension-kind="plugin"]').length, 2)
  assert.equal(pane.querySelectorAll('[data-extension-kind="preset"]').length, 1)
  assert.match(needs().textContent, /2/u)
  await click(needs())
  assert.equal(hits().length, 2)
  await chooseMenu(pane.querySelector('.bt-extension-list .bt-choice-trigger'), 'capability', click)
  await fill(pane.querySelector('[data-extension-search]'), 'github')
  assert.equal(hits().length, 1)
  await click(hits()[0])
  approved = true
  await click(findButton('Back to extensions', pane))
  assert.equal(hits().length, 0)
  assert.match(needs().textContent, /0/u)
  assert.match(pane.textContent, /No results/u)
  assert.equal(pane.querySelector('[data-extension-search]').value, 'github')
  await chooseMenu(pane.querySelector('.bt-extension-list .bt-choice-trigger'), '', click)
  await fill(pane.querySelector('[data-extension-search]'), '')
  assert.equal(hits().length, 1)
  await act(async () => revoke())
  assert.equal(hits().length, 0)
  assert.match(needs().textContent, /0/u)
})

test('returning to the extension search keeps an edited OAuth form until discard is explicit', async context => {
  const ui = await mountProduct(context, { responses })
  const pane = await openDirectory(ui)
  const { click, fill, findButton, document } = ui
  await click(pane.querySelector('[data-extension-kind="source"]'))
  await click(findButton('Configure OAuth', pane))
  const field = pane.querySelector('form input[type="text"]')
  await fill(field, 'Unsaved draft')
  await click(findButton('Back to extensions', pane))
  await click(findButton('Keep editing'))
  assert.equal(field.value, 'Unsaved draft')
  await click(findButton('Back to extensions', pane))
  await click(findButton('Discard changes'))
  assert.equal(document.activeElement.dataset.extensionKind, 'source')
})

test('the directory locates a preset beyond the first page without previewing or applying it', async context => {
  const entry = { id: 'two', revision: 1, status: 'active', preset: { id: 'two', name: 'Research',
    model: { provider: 'local', model: 'demo' }, instructions: '', skills: [], appearance: {} } }
  const ui = await mountProduct(context, { responses: { ...responses,
    'preset-list': ({ after }) => after ? { items: [entry] } : { items: [], cursor: 'next' },
  } })
  const pane = await openDirectory(ui)
  await ui.click(pane.querySelector('[data-extension-kind="preset"]'))
  assert.ok(ui.document.activeElement.matches('.bt-product-preset-item'))
  assert.match(ui.document.activeElement.textContent, /Research/u)
  assert.ok(!ui.requests.some(r => ['preset-preview', 'preset-apply'].includes(r.endpoint)))
})
