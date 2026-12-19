import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { DeviceSettings, groupEnvironments } from '../src/client/device-settings.js'
import { HostConnectionDialog } from '../src/client/host-connection-dialog.js'
import { ProductWorkspacesSettings } from '../src/client/product-workspaces.js'

const remote = { connected: true, instanceId: 'studio', address: 'https://studio.invalid',
  client: { id: 'viewer', label: 'Studio viewer' }, capabilities: ['read'] }
const folder = { kind: 'remote', deviceId: 'machine-a', deviceIncarnation: 'first', label: 'Build server',
  id: 'source', root: '/work/source', pairedAt: 10, online: true, permissions: ['read', 'write'],
  capabilities: { attachments: { supported: true } } }

function mount(context, productClient = {}) {
  const { window } = new JSDOM('<button id="opener">Host</button><main></main>', { url: 'https://app.invalid/' })
  const { document } = window
  window.innerWidth = 1000
  window.dsSuperagentApp = { productClient }
  const globals = { window, document, navigator: window.navigator, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  const render = element => act(async () => root.render(element))
  const button = (label, container = document) => [...container.querySelectorAll('button')]
    .find(node => (node.getAttribute('aria-label') || node.textContent) === label)
  const click = node => act(async () => node.click())
  const input = (field, value) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(field, value)
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const escape = node => act(async () => {
    node.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  return { document, window, render, button, click, input, escape, close: () => root.render(null) }
}

test('device identity groups directories independently of labels, pairing time and missing IDs', () => {
  const groups = groupEnvironments([folder, { ...folder, id: 'output', label: 'Output', pairedAt: 11 },
    { ...folder, id: 'backup', deviceId: 'machine-b' }, { ...folder, id: 'replaced', deviceIncarnation: 'second' },
    { ...folder, id: 'legacy-a', deviceId: undefined }, { ...folder, id: 'legacy-b', deviceId: undefined },
    { id: 'local-a', kind: 'local' }, { id: 'local-b', kind: 'local' }])
  assert.deepEqual(groups.map(group => group.environments.map(item => item.id)), [
    ['source', 'output'], ['backup'], ['replaced'], ['legacy-a'], ['legacy-b'], ['local-a', 'local-b'],
  ])
  assert.deepEqual(groups.filter(group => group.showIncarnation).map(group => group.deviceIncarnation), ['first', 'second'])
})

test('one device shows per-directory access, capabilities, availability and complete copyable values', async context => {
  const { document, window, render, click, button } = mount(context)
  const copied = []
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async value => copied.push(value) } })
  const output = { ...folder, id: 'build-output-environment-with-a-long-identifier', root: '/work/build/output/releases/desktop/weekly',
    permissions: ['read'], online: false, capabilities: { attachments: { supported: false } }, productCapabilities: { office: true } }
  const call = async () => ({ environments: [folder, output, { ...folder, id: 'backup', deviceId: 'machine-b' }] })
  await render(h(DeviceSettings, { instanceId: 'studio', connection: remote, runtime: { connection: 'unreachable' }, call }))
  assert.match(document.querySelector('.bt-device-host').textContent, /Host unreachable.*Studio viewer · Read-only · Online/u)
  const groups = document.querySelectorAll('.bt-device-group')
  assert.equal(groups.length, 2)
  assert.equal(groups[0].getAttribute('aria-label'), 'Build server · machine-a')
  assert.equal(groups[1].getAttribute('aria-label'), 'Build server · machine-b')
  const [first, second] = groups[0].querySelectorAll('article')
  assert.match(first.textContent, /Read access · Write access.*Attachments · Available/u)
  assert.match(second.textContent, /Offline.*Read access.*Attachments · Unavailable.*Office · Available/u)
  assert.doesNotMatch(second.textContent, /Write access/u)
  for (const [label, value] of [['Directory', output.root], ['Environment ID', output.id]]) {
    const field = second.querySelector(`[aria-label="${label}"]`)
    const toggle = field.querySelector('[aria-expanded=false]')
    assert.match(toggle.textContent, /…/u)
    await click(toggle)
    assert.equal(toggle.textContent, value)
    await click(button('Copy', field))
    assert.equal(copied.at(-1), value)
  }
})

test('a refreshed inventory omits empty groups and absent IDs while keeping permission and capability states', async context => {
  const { document, render, click, button } = mount(context)
  let environments = []
  await render(h(DeviceSettings, { instanceId: 'studio', connection: remote, call: async () => ({ environments }) }))
  assert.equal(document.querySelector('.bt-device-groups'), null)
  assert.equal(document.body.textContent.match(/No execution environments\./gu)?.length, 1)
  environments = [{ ...folder, deviceId: undefined, permissions: [],
    capabilities: { unavailable: true, reason: 'ENVIRONMENT_DENIED' } }]
  await click(button('Refresh devices'))
  const device = document.querySelector('.bt-device-group')
  assert.doesNotMatch(device.textContent, /Device ID|ENVIRONMENT_DENIED|No execution environments/u)
  assert.equal(device.querySelector('dl:empty'), null)
  assert.match(device.textContent, /Authorization required.*PermissionsNone.*not authorized for the current Instance/u)
  assert.ok(button('Copy', device.querySelector('[aria-label="Environment ID"]')))
})

test('workspace links and inventory keep separate directory identities and reject replaced device facts', async context => {
  const { document, render, click, button } = mount(context)
  const source = { ...folder, status: 'offline', online: false }
  const output = { ...source, id: 'output', root: '/work/output', pairedAt: 11 }
  const targets = [source, output].map(({ id, deviceId, deviceIncarnation, pairedAt, root, kind, label, status }) =>
    ({ id, deviceId, deviceIncarnation, pairedAt, root, kind, label, status }))
  const call = async endpoint => endpoint === 'workspace-list' ? { projects: [], workspaces: [], targets }
    : { environments: [folder, { ...output, online: true, pairedAt: 12, permissions: ['command'] }] }
  await render(h(ProductWorkspacesSettings, { binding: { instanceId: 'studio' }, call }))
  const [first, second] = document.querySelectorAll('.bt-device-group article')
  assert.match(first.textContent, /Available.*Write access/u)
  assert.match(second.textContent, /Device changed/u)
  assert.doesNotMatch(second.textContent, /Command access/u)
  await click(button('New project'))
  const fields = document.querySelector('[aria-label="Linked folders"]')
  assert.equal(fields.querySelectorAll('[role=group]').length, 1)
  assert.equal(fields.querySelectorAll('input[type=checkbox]').length, 2)
  assert.match(fields.textContent, /Build server · machine-a.*\/work\/source.*\/work\/output/u)
})

test('a Host change and read revocation discard late inventory reads and local workspace drafts', async context => {
  const { document, render, click, button, input } = mount(context)
  const requests = []
  const call = async (endpoint, payload, signal) => {
    if (endpoint === 'workspace-list') return { projects: [], workspaces: [] }
    const pending = Promise.withResolvers()
    requests.push({ endpoint, payload, signal, ...pending })
    return pending.promise
  }
  const show = (connection, scopeKey) => render(h(ProductWorkspacesSettings, { binding: { instanceId: 'studio' },
    call, connection, scopeKey }))
  await show({ connected: false }, 1)
  await click(button('New workspace'))
  await input(document.querySelector('[aria-label="Workspace name"]'), 'Local draft')
  await show(remote, 2)
  assert.ok(requests[0].signal.aborted)
  assert.equal(document.querySelector('form'), null)
  assert.equal(button('New workspace'), undefined)
  await show({ ...remote, address: 'https://second.invalid' }, 3)
  assert.ok(requests[1].signal.aborted)
  await act(async () => {
    requests[2].resolve({ environments: [folder] })
    requests[1].resolve({ environments: [{ ...folder, root: '/old-host' }] })
  })
  assert.match(document.body.textContent, /\/work\/source/u)
  assert.doesNotMatch(document.body.textContent, /old-host/u)
  await click(button('Refresh devices'))
  await show({ ...remote, capabilities: [] }, 3)
  assert.ok(requests[3].signal.aborted)
  await act(async () => requests[3].resolve({ environments: [folder] }))
  assert.doesNotMatch(document.body.textContent, /\/work\/source|Studio viewer/u)
  await show({ ...remote, instanceId: 'elsewhere' }, 4)
  await show(null, 5)
  assert.equal(requests.length, 4)
  for (const { endpoint, payload } of requests) {
    assert.equal(endpoint, 'execution-options')
    assert.deepEqual(payload, { instanceId: 'studio' })
  }
  await show({ connected: false }, 6)
  await click(button('New workspace'))
  assert.equal(document.querySelector('[aria-label="Workspace name"]').value, '')
})

test('retrying device discovery after an outage keeps the Host dialog and read-only access', async context => {
  const { document, render, click, button } = mount(context)
  let online = false
  const call = async () => {
    if (!online) throw new Error('offline')
    return { environments: [folder] }
  }
  const show = connection => render(h(HostConnectionDialog, { connection: remote, runtime: { connection }, call,
    instanceId: 'studio' }))
  await show('unreachable')
  const dialog = document.querySelector('[role=dialog]')
  assert.match(dialog.textContent, /Host unreachable.*Read-only/u)
  assert.ok(button('Disconnect'))
  online = true
  await show('online')
  await click(button('Retry'))
  assert.ok(dialog === document.querySelector('[role=dialog]'))
  assert.ok(dialog.querySelector('[data-device-id="machine-a"]'))
  assert.equal(dialog.querySelector('form'), null)
  assert.equal(button('Revoke device'), undefined)
})

test('Host details require explicit connection and clear inputs on target change, failure, cancel and Escape', async context => {
  const { document, render, click, button, input, escape, close } = mount(context, {
    connect: async () => { throw new Error('private bridge diagnostic') },
  })
  const opener = document.querySelector('#opener')
  opener.focus()
  const show = instanceId => render(h(HostConnectionDialog, { connection: { connected: false }, instanceId,
    call: async () => ({ environments: [folder] }), onClose: close }))
  await show('studio')
  assert.equal(document.activeElement, button('Close connection'))
  assert.ok(document.querySelector('.bt-main-connect-dialog [data-device-id="machine-a"]'))
  assert.equal(document.querySelector('form'), null)
  await click(button('Connect to Host'))
  const { address, instanceId, credential } = document.querySelector('form').elements
  assert.equal(document.activeElement, address)
  await input(credential, 'fixture')
  await input(address, remote.address)
  assert.equal(credential.value, '')
  await input(credential, 'fixture')
  await input(instanceId, remote.instanceId)
  assert.equal(credential.value, '')
  await input(credential, 'fixture')
  await click(button('Connect'))
  assert.equal(address.value, '')
  assert.equal(instanceId.value, 'personal')
  assert.equal(credential.value, '')
  assert.equal(document.activeElement, address)
  assert.match(document.querySelector('[role=alert]').textContent, /Connection failed/u)
  assert.doesNotMatch(document.body.textContent, /private bridge diagnostic/u)
  await input(credential, 'fixture')
  await click(button('Cancel'))
  assert.equal(credential.value, '')
  assert.equal(document.activeElement, button('Connect to Host'))
  await click(button('Connect to Host'))
  const old = document.querySelector('input[type=password]')
  await input(old, 'fixture')
  await show('another')
  assert.equal(old.value, '')
  assert.equal(document.querySelector('form'), null)
  assert.equal(document.activeElement, button('Close connection'))
  await click(button('Connect to Host'))
  const last = document.querySelector('input[type=password]')
  await input(last, 'fixture')
  await escape(last)
  assert.equal(last.value, '')
  assert.equal(document.activeElement, opener)
})

for (const action of ['connect', 'disconnect']) {
  test(`closing during ${action} still delivers the public identity exactly once and preserves a reopened dialog`, async context => {
    const pending = Promise.withResolvers()
    const { document, render, click, button, input, close } = mount(context, { [action]: () => pending.promise })
    const changed = []
    const local = { connected: false }
    const show = () => render(h(HostConnectionDialog, { connection: action === 'connect' ? local : remote,
      instanceId: 'studio', onClose: close, onChanged: next => changed.push(next) }))
    await show()
    if (action === 'connect') {
      await click(button('Connect to Host'))
      const fields = document.querySelector('form').elements
      await input(fields.address, remote.address)
      await input(fields.instanceId, remote.instanceId)
      await input(fields.credential, 'fixture')
      await click(button('Connect'))
      assert.equal(fields.credential.value, '')
    } else await click(button('Disconnect'))
    await click(button('Close connection'))
    await show()
    const reopened = document.querySelector('[role=dialog]')
    const result = action === 'connect' ? remote : local
    await act(async () => pending.resolve({ ...result, binding: {}, history: {}, observations: {} }))
    assert.deepEqual(changed, [result])
    assert.equal(document.querySelector('[role=dialog]'), reopened)
  })
}
