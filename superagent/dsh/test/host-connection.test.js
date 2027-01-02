import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'

const hostTrigger = document => document.querySelector('.bt-sidebar-tools .bt-host-connection')
const hostMenu = document => document.querySelector('.bt-host-menu:not([inert])')
const dialog = document => document.querySelector('.bt-main-connect-dialog')

test('an unavailable client list can be retried without credential changes or exposing a raw error', async context => {
  let available = false
  const { click, document, findButton, requests } = await mountProduct(context, { responses: {
    'clients-list': () => {
      if (!available) throw new Error('private diagnostic')
      return [{ id: 'reader', label: 'Office desk', grants: [{ capabilities: ['read'] }] }]
    },
    'client-gateway-status': () => ({ instanceId: 'fixture', enabled: false }),
  } })
  await click(hostTrigger(document))
  await click(findButton('Remote clients', hostMenu(document)))
  const clients = document.querySelector('[data-part="remote-clients"]')
  assert.doesNotMatch(clients.textContent, /private diagnostic/u)
  available = true
  await click(findButton('Retry', clients))
  assert.match(clients.textContent, /Office desk.*Read-only/u)
  assert.equal(requests.some(({ endpoint }) => ['client-enroll', 'client-revoke'].includes(endpoint)), false)
})

test('local Host status offers explicit connection and the existing remote clients settings', async context => {
  const clientsList = []
  let confirmRevoke = false
  const { click, document, fill, findButton, key, requests, setWide } = await mountProduct(context, {
    extensions: window => { window.confirm = () => confirmRevoke },
    responses: {
      'client-gateway-status': () => ({ enabled: true, instanceId: 'fixture', addressType: 'loopback',
        url: 'http://127.0.0.1:19081', secure: false }),
      'clients-list': () => clientsList,
      'client-enroll': ({ label, capabilities }) => {
        clientsList.push({ id: 'fixture-client', label, grants: [{ capabilities }] })
        return {}
      },
      'client-revoke': () => { clientsList[0].revokedAt = 1; return {} },
    },
  })
  const trigger = hostTrigger(document)
  assert.equal(trigger.title, 'Host connection')
  assert.equal(trigger.getAttribute('aria-label'), trigger.title)
  assert.equal(dialog(document), null)
  assert.equal(findButton('Connect to Host', document.querySelector('.bt-product-side')), undefined)
  await key(trigger, 'ArrowDown')
  const menu = hostMenu(document)
  assert.equal(menu.id, trigger.getAttribute('aria-controls'))
  assert.equal(menu.querySelector('[role=status]').textContent, 'Local Host · fixture')
  assert.equal(dialog(document), null)
  const connect = findButton('Connection details', menu)
  assert.ok(document.activeElement === connect)
  await key(connect, 'ArrowDown')
  assert.ok(document.activeElement === findButton('Remote clients', menu))
  await key(document.activeElement, 'Escape')
  assert.ok(document.activeElement === trigger)
  assert.equal(hostMenu(document), null)
  await click(trigger)
  await click(findButton('Connection details', hostMenu(document)))
  assert.equal(hostMenu(document), null)
  assert.ok(!dialog(document).querySelector('form'), 'The Host form must wait for an explicit connection request')
  assert.ok(document.activeElement === findButton('Close connection', dialog(document)))
  await click(findButton('Connect to Host', dialog(document)))
  assert.ok(dialog(document).querySelector('form'))
  assert.ok(document.activeElement === document.getElementById('product-host-address'))
  await key(document.activeElement, 'Escape')
  assert.equal(dialog(document), null)
  assert.ok(document.activeElement === trigger)
  assert.equal(requests.some(request => request.endpoint === 'clients-list'), false)

  await setWide(false)
  const rail = hostTrigger(document)
  assert.equal(rail.getAttribute('aria-label'), 'Host connection')
  await click(rail)
  await click(findButton('Remote clients', hostMenu(document)))
  const clients = document.querySelector('.bt-superagent-settings [data-part="remote-clients"]')
  assert.ok(clients)
  assert.match(clients.textContent, /Authorized clients/u)
  assert.match(clients.textContent, /Client Gateway · fixture/u)
  assert.match(clients.textContent, /Loopback · http:\/\/127.0.0.1:19081/u)
  assert.ok(requests.some(request => request.endpoint === 'clients-list' && request.payload.instanceId === 'fixture'))
  const scope = clients.querySelector('#client-scope')
  assert.equal(scope.dataset.value, 'command')
  await chooseMenu(scope, 'read', click)
  await fill(clients.querySelector('#client-label'), 'Reader')
  await click(findButton('Issue credential', clients))
  const enrollment = requests.find(entry => entry.endpoint === 'client-enroll')
  assert.deepEqual([...enrollment.payload.capabilities], ['read'])
  assert.equal(clients.querySelector('.bt-main-client-row span:last-child').textContent, 'Read-only')
  await click(findButton('Revoke', clients))
  assert.equal(requests.some(entry => entry.endpoint === 'client-revoke'), false)
  confirmRevoke = true
  await click(findButton('Revoke', clients))
  assert.equal(requests.find(entry => entry.endpoint === 'client-revoke').payload.clientId, 'fixture-client')
  assert.equal(findButton('Revoke', clients), undefined)
  assert.equal(dialog(document), null)
})

for (const [access, capabilities] of [['Read and command', ['read', 'command']], ['Read-only', ['read']]]) {
  test(`remote Host status routes ${access} to connection details without local management`, async context => {
    const connection = { connected: true, address: 'https://fixture.invalid', instanceId: 'fixture',
      client: { id: 'viewer', label: 'Viewer' }, capabilities }
    const { click, document, findButton, key, requests, setWide } = await mountProduct(context, { connection })
    if (access === 'Read-only') await setWide(false)
    const trigger = hostTrigger(document)
    assert.ok(trigger)
    assert.ok(findButton('Settings', document.querySelector('.bt-product-footer')))
    assert.equal(dialog(document), null)
    await click(trigger)
    const menu = hostMenu(document)
    assert.equal(menu.querySelector('[role=status]').textContent, `Remote Host · fixture · ${access}`)
    assert.equal(findButton('Remote clients', menu), undefined)
    assert.equal(findButton('Connect to Host', menu), undefined)
    await click(findButton('Connection details', menu))
    assert.match(dialog(document).textContent, /Viewer/u)
    assert.ok(dialog(document).textContent.includes(access))
    assert.ok(findButton('Disconnect', dialog(document)))
    assert.equal(dialog(document).querySelector('form'), null)
    assert.ok(document.activeElement === findButton('Close connection', dialog(document)))
    await key(document.activeElement, 'Escape')
    assert.equal(dialog(document), null)
    assert.ok(document.activeElement === trigger)
    const local = ['clients-list', 'client-gateway-status', 'client-enroll', 'client-revoke', 'settings', 'directory-options']
    assert.equal(requests.some(({ endpoint }) => local.includes(endpoint)), false)
  })
}

test('failed and late status reads cannot enable local management for a restricted connection', async context => {
  const connection = { connected: true, instanceId: 'fixture', address: 'https://fixture.invalid',
    client: { id: 'viewer', label: 'Viewer' }, capabilities: ['read'] }
  const { act, click, document, findButton, key, window } = await mountProduct(context, { connection })
  const bridge = window.dsSuperagentApp.productClient
  const original = bridge.status
  const pending = Promise.withResolvers()
  bridge.status = () => pending.promise
  const trigger = hostTrigger(document)
  await click(trigger)
  assert.equal(hostMenu(document).querySelector('[role=menuitem]'), null)
  await key(document.activeElement, 'Escape')
  bridge.status = async () => { throw new Error('Unavailable') }
  await click(trigger)
  assert.equal(hostMenu(document).querySelector('[role=status]').textContent, 'Host status unavailable')
  assert.equal(findButton('Connect to Host', hostMenu(document)), undefined)
  bridge.status = original
  await click(findButton('Retry', hostMenu(document)))
  await act(async () => pending.resolve({ connected: false }))
  const menu = hostMenu(document)
  assert.equal(menu.querySelector('[role=status]').textContent, 'Remote Host · fixture · Read-only')
  assert.ok(findButton('Connection details', menu))
  assert.equal(findButton('Remote clients', menu), undefined)
  assert.equal(dialog(document), null)
})

test('an unbound local Host can connect without opening device management', async context => {
  const { click, document, findButton, requests } = await mountProduct(context, {
    responses: { open: () => { throw new Error('Main unavailable') } },
  })
  await click(hostTrigger(document))
  const menu = hostMenu(document)
  assert.equal(menu.querySelector('[role=status]').textContent, 'Local Host')
  assert.equal(findButton('Remote clients', menu), undefined)
  assert.equal(dialog(document), null)
  await click(findButton('Connection details', menu))
  assert.ok(!dialog(document).querySelector('form'), 'The Host form must wait for an explicit connection request')
  await click(findButton('Connect to Host', dialog(document)))
  assert.ok(dialog(document).querySelector('form'))
  assert.equal(requests.some(request => request.endpoint === 'clients-list'), false)
})

test('an incomplete bridge status cannot grant local or remote actions', async context => {
  const { click, document, findButton, window } = await mountProduct(context)
  for (const status of [{}, { connected: true, capabilities: [] }, { connected: true, capabilities: ['read'] }]) {
    window.dsSuperagentApp.productClient.status = async () => status
    await click(hostTrigger(document))
    const menu = hostMenu(document)
    assert.equal(menu.querySelector('[role=status]').textContent, 'Host status unavailable')
    assert.equal(menu.querySelectorAll('[role=menuitem]').length, 1)
    assert.ok(findButton('Retry', menu))
    await click(hostTrigger(document))
  }
})

test('the Web shell omits desktop Host controls when there is no client bridge', async context => {
  const { act, document, setWide, window } = await mountProduct(context)
  assert.ok(hostTrigger(document))
  await act(async () => { delete window.dsSuperagentApp.productClient })
  await setWide(false)
  assert.equal(hostTrigger(document), null)
  await setWide(true)
  assert.equal(hostTrigger(document), null)
  assert.ok(document.querySelector('.bt-sidebar-tools [aria-label=Search]'))
})
