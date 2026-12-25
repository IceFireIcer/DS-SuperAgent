import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { Dashboard, DASHBOARD_CSS } from '../src/client/dashboard.js'
import { dashboardConnections } from '../src/client/dashboard-connections.js'
import { healthMaxAge } from '../src/client/runtime-monitor.js'

const settings = { allowed: true, openModels() {}, openChannels() {} }
const sources = (feishu, github, im) => [
  { kind: 'feishu', state: feishu }, { kind: 'github', state: github }, { kind: 'im', state: im },
]
const content = card => JSDOM.fragment(renderToStaticMarkup(h('span', null, card.children))).firstChild
const rows = card => [...content(card).children].map(row => [...row.children].map(node => node.textContent))

test('model states follow role order and distinguish configuration, known failure and missing observations', () => {
  const data = { models: [{ role: 'worker', state: 'unavailable' }, { role: 'main', state: 'configured' },
    { role: 'router', state: 'unconfigured' }] }
  const { models } = dashboardConnections({ ...settings, data })
  assert.deepEqual(rows(models), [['Main', 'Configured'], ['Router', 'Not configured'], ['Worker', 'Unavailable']])
  const partial = { models: [{ role: 'router', state: 'unobservable' }, { role: 'worker', state: 'configured' }] }
  assert.deepEqual(rows(dashboardConnections({ ...settings, data: partial }).models),
    [['Main', 'Not observable'], ['Router', 'Not observable'], ['Worker', 'Configured']])
})

test('channel reception is independent of delivery and only a confirmed IM-only setup opens IM', () => {
  const calls = []
  const trigger = JSDOM.fragment('<button></button>').firstChild
  const card = channels => dashboardConnections({ ...settings, data: { channels },
    openChannels: (button, imOnly) => calls.push([button, imOnly]) }).channels
  const mixed = card(sources('failed', 'idle', 'polling').reverse())
  assert.deepEqual(rows(mixed), [['Feishu', 'Reception failed'], ['GitHub', 'Idle'], ['IM', 'Receiving messages']])
  mixed.onOpen(trigger)
  const im = card(sources('unconfigured', 'unconfigured', 'stopped'))
  assert.deepEqual(rows(im)[2], ['IM', 'Reception stopped'])
  im.onOpen(trigger)
  const partial = card([{ kind: 'feishu', state: 'setup' }, { kind: 'im', state: 'polling' }])
  assert.deepEqual(rows(partial).slice(0, 2), [['Feishu', 'Setup required'], ['GitHub', 'Not observable']])
  partial.onOpen(trigger)
  card(sources('unobservable', 'unconfigured', 'polling')).onOpen(trigger)
  const none = card(sources('unconfigured', 'unconfigured', 'unconfigured'))
  assert.equal(content(none).textContent, 'No message channels configured')
  none.onOpen(trigger)
  assert.deepEqual(calls.map(([, imOnly]) => imOnly), [false, true, false, false, false])
  assert.ok(calls.every(([button]) => button === trigger))
})

test('missing snapshots keep available destinations and distinguish unknown channels from unconfigured sources', () => {
  const empty = dashboardConnections({ ...settings, data: null })
  assert.equal(content(empty.models).textContent, 'No model status')
  assert.deepEqual(rows(empty.channels), [['Feishu', 'Not observable'], ['GitHub', 'Not observable'], ['IM', 'Not observable']])
  for (const card of Object.values(empty)) assert.equal(typeof card.onOpen, 'function')
})

test('refresh failure and expired snapshots mark saved values until a fresh reading arrives', () => {
  const data = { checkedAt: Date.now(), models: [{ role: 'main', state: 'configured' }],
    channels: sources('unconfigured', 'polling', 'unconfigured') }
  const expired = { ...data, checkedAt: data.checkedAt - healthMaxAge - 1 }
  for (const snapshot of [{ data, stale: true }, { data: expired }]) {
    const saved = dashboardConnections({ ...settings, ...snapshot })
    assert.deepEqual(rows(saved.models)[0], ['Main', 'Last known · Configured'])
    assert.deepEqual(rows(saved.channels)[1], ['GitHub', 'Last known · Receiving messages'])
    assert.deepEqual(rows(saved.models)[1], ['Router', 'Not observable'])
  }
  const fresh = dashboardConnections({ ...settings, data })
  assert.deepEqual(rows(fresh.channels)[1], ['GitHub', 'Receiving messages'])
})

test('restricted connections preserve only authorized readouts and explain unavailable settings', () => {
  const data = { models: [{ role: 'main', state: 'configured' }], channels: sources('polling', 'failed', 'unconfigured') }
  for (const [access, reason] of [[{ allowed: false }, 'Access denied.'], [{ readOnly: true }, 'Read-only connection'],
    [{ offline: true }, 'Offline']]) {
    const cards = dashboardConnections({ ...settings, data, ...access })
    for (const card of Object.values(cards)) {
      assert.equal(card.disabledReason, reason)
      assert.equal(card.onOpen, undefined)
      if (access.allowed === false) assert.equal(card.children, null)
      else assert.ok(content(card).textContent)
    }
    if (access.offline) assert.deepEqual(rows(cards.channels)[0], ['Feishu', 'Last known · Receiving messages'])
  }
  const cards = dashboardConnections({ ...settings, data, openChannels: undefined })
  assert.equal(cards.channels.disabledReason, 'Unavailable')
  assert.equal(cards.models.disabledReason, null)
})

test('Dashboard keeps a native button per settings card and restores its focus and scroll without a conversation', async context => {
  const { window } = new JSDOM('<main></main>', { url: 'https://dashboard.test/', pretendToBeVisual: true })
  const { document } = window
  const globals = { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  Object.assign(globalThis, globals)
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  const position = {}
  const opened = []
  const cards = dashboardConnections({ allowed: true, data: { channels: sources('unconfigured', 'unconfigured', 'polling') },
    openModels: trigger => opened.push([trigger, 'roles']),
    openChannels: (trigger, imOnly) => opened.push([trigger, imOnly ? 'im' : 'connectors']) })
  const show = () => act(async () => root.render(h(Dashboard, { allowed: true, remote: true, position, cards, monitor: { read() {} } })))
  await show()
  for (const [id, target] of [['models', 'roles'], ['channels', 'im']]) {
    const selector = '[data-health-card=' + id + ']'
    const button = document.querySelector(selector)
    assert.ok(button.matches('button:enabled'))
    assert.equal(button.querySelector('button, a, input, [tabindex]'), null)
    const page = document.querySelector('.bt-runtime-health')
    page.scrollTop = 146
    button.focus()
    assert.equal(document.activeElement, button)
    button.click()
    assert.equal(opened.length, 1)
    const [trigger, destination] = opened.pop()
    assert.equal(trigger, button)
    assert.equal(destination, target)
    assert.equal(position.returnTo.card, id)
    await act(async () => root.render(null))
    await show()
    assert.equal(document.activeElement, document.querySelector(selector))
    assert.equal(document.querySelector('.bt-runtime-health').scrollTop, 146)
  }
  assert.match(DASHBOARD_CSS, /\.bt-health-grid\{[^}]*grid-template-columns:repeat\(3,/u)
  assert.match(DASHBOARD_CSS, /\[data-health-card=channels\]\{[^}]*grid-column:span 2/u)
})
