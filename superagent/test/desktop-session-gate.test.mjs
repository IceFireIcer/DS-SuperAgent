import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { apply } from '../dist/desktop-session-gate.js'

function ownerPeer() {
  const lifetime = new AbortController()
  return { principal: { kind: 'owner' }, interactions: 'answer', signal: lifetime.signal,
    async dispose() { lifetime.abort() } }
}

function gateFixture(handler) {
  let route
  const browserPeer = ownerPeer()
  const services = new Map([
    ['connection', { browserPeer, admit() { assert.fail('WebServer already admitted the upgrade.') } }],
    ['superagentDesktopWebServer', { registerUpgrade(value) { route = value } }],
  ])
  apply({ get: key => services.get(key), provide: (key, value) => services.set(key, value), effect() {} })
  services.get('webServer').registerUpgrade({ path: '/api/remote.mux', handler })
  return { gate: services.get('superagentDesktopSessionGate'), browserPeer, upgrade: route.handler }
}

test('the desktop gate forwards the admitted upgrade peer and the protocol handler promise', () => {
  const desktop = ownerPeer()
  const request = {}
  const socket = Object.assign(new EventEmitter(), { destroy() { this.destroyed = true } })
  const head = Buffer.from([1, 2])
  const completion = Promise.resolve()
  const { gate, upgrade } = gateFixture((received, stream, buffer, peer) => {
    assert.equal(received, request)
    assert.equal(stream, socket)
    assert.equal(buffer, head)
    assert.equal(peer, desktop)
    return completion
  })
  assert.equal(gate.bindDesktop(desktop, 'fixture'), true)
  assert.equal(upgrade(request, socket, head, desktop), completion)
  assert.equal(gate.bindDesktop(ownerPeer(), 'fixture'), true)
  assert.equal(socket.destroyed, true)
  assert.equal(desktop.signal.aborted, true)
})

test('desktop maintenance requires a live interactive owner on the bound connection', async () => {
  const { gate, upgrade } = gateFixture(() => {})
  const desktop = ownerPeer()
  assert.equal(gate.hasDesktopOwner(), false)
  assert.equal(gate.bindDesktop({ ...desktop, interactions: 'observe' }, 'fixture'), false)
  gate.bindDesktop(desktop, 'fixture')
  const socket = Object.assign(new EventEmitter(), { destroy() {} })
  upgrade({}, socket, Buffer.alloc(0), desktop)
  assert.equal(gate.hasDesktopOwner(), true)
  socket.emit('close')
  assert.equal(gate.hasDesktopOwner(), false)
  upgrade({}, socket, Buffer.alloc(0), desktop)
  await desktop.dispose()
  assert.equal(gate.hasDesktopOwner(), false)
})

test('only the current live desktop peer can upgrade, even when the request names the bound peer', async () => {
  const { gate, browserPeer, upgrade } = gateFixture(() => assert.fail('The upgrade must be refused.'))
  const desktop = ownerPeer()
  const denied = peer => {
    const socket = { end(response) { this.response = response } }
    upgrade({ peer: desktop }, socket, Buffer.alloc(0), peer)
    assert.match(socket.response, /^HTTP\/1\.1 403 Forbidden/u)
  }
  denied(desktop)
  assert.equal(gate.bindDesktop(browserPeer, 'fixture'), false)
  assert.equal(gate.bindDesktop(desktop, 'fixture'), true)
  denied(undefined)
  denied(browserPeer)
  denied(ownerPeer())
  await desktop.dispose()
  denied(desktop)
})
