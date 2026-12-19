import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { ConnectorSettings } from '../src/client/connector-settings.js'
import { ProductImSettings } from '../src/client/im-settings.js'
import { channelReceiptsZh, channelReceiptsZhTW } from '../src/client/channel-receipts-i18n.js'

const binding = { instanceId: 'fixture', clientId: 'reader' }
const registry = { readOnly: true, canStoreCredentials: false, canImport: false,
  items: [{ provider: 'github', state: 'authorized', revision: 4, sourceConfigured: true }] }
const sent = { id: 'first', kind: 'result', state: 'sent', createdAt: 10, confirmedAt: 20, text: 'private message', reason: 'private reason' }
const github = { instanceId: binding.instanceId, channel: 'github' }

async function mount(t, component, props) {
  const { window } = new JSDOM('<main></main>', { url: 'https://product.invalid/', pretendToBeVisual: true })
  window.innerWidth = 1000
  const { document } = window
  const keys = ['window', 'document', 'HTMLElement', 'IS_REACT_ACT_ENVIRONMENT']
  const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key))
  Object.assign(globalThis, { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    keys.forEach((key, index) => {
      if (previous[index]) Object.defineProperty(globalThis, key, previous[index])
      else delete globalThis[key]
    })
  })
  const render = async changes => act(async () => root.render(h(component, { binding, remote: true, ...props, ...changes })))
  const click = async label => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
    assert.ok(button, `Missing ${label}`)
    await act(async () => button.click())
    return button
  }
  await render()
  return { window, document, render, click, text: () => document.querySelector('main').textContent }
}

test('the remote connector entry expands in place, pages by opaque cursor and restores keyboard focus', async t => {
  const calls = []
  const call = async (endpoint, request) => {
    if (endpoint === 'connector-registry') return registry
    calls.push([endpoint, request])
    return request.after ? { ...github, items: [{ id: 'second', kind: 'answer', state: 'unknown', createdAt: 30 }] }
      : { ...github, items: [sent], cursor: 'next-page' }
  }
  const { click, document, window, text } = await mount(t, ConnectorSettings, { call })
  assert.deepEqual(calls, [])
  const button = await click('View receipts')
  assert.deepEqual(calls, [['channel-receipts', { ...github, scope: { role: 'main' }, limit: 10 }]])
  const section = document.getElementById(button.getAttribute('aria-controls'))
  assert.equal(document.activeElement, section)
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.equal(section.querySelectorAll('li').length, 1)
  assert.match(text(), /Receipts on this page · 1.*Work result.*Sent.*Confirmed/u)
  assert.equal(section.querySelector('time').dateTime, new Date(20).toISOString())
  assert.doesNotMatch(text(), /private/u)
  await click('Next receipts')
  assert.equal(calls.at(-1)[1].after, 'next-page')
  assert.match(text(), /Answer to a question.*Delivery unconfirmed.*Requested/u)
  assert.doesNotMatch(text(), /Work result/u)
  await click('Previous receipts')
  assert.equal(calls.at(-1)[1].after, undefined)
  assert.match(text(), /Work result/u)
  await act(async () => section.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(document.activeElement, button)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.ok(!section.isConnected)
})

test('changing the IM platform and reopening with another identity drops pending results and old counts', async t => {
  const pending = []
  const call = async (endpoint, request, signal) => {
    if (endpoint === 'im-accounts') return { readOnly: true, accounts: ['feishu', 'telegram'].map(platform => ({
      platform, state: 'connected', configured: true, paired: true, readOnly: true })) }
    return new Promise(resolve => pending.push({ request, resolve, signal }))
  }
  const { click, document, render, text } = await mount(t, ProductImSettings, { call, platform: 'feishu' })
  await click('View receipts')
  assert.equal(pending[0].request.platform, 'feishu')
  await render({ platform: 'telegram' })
  assert.equal(pending[0].signal.aborted, true)
  await click('View receipts')
  assert.deepEqual(pending[1].request, { instanceId: 'fixture', channel: 'im', platform: 'telegram', scope: { role: 'main' }, limit: 10 })
  const page = platform => ({ instanceId: 'fixture', channel: 'im', platform })
  await act(async () => pending[1].resolve({ ...page('telegram'), items: [] }))
  const focused = document.activeElement
  await act(async () => pending[0].resolve({ ...page('feishu'), items: [sent] }))
  assert.equal(document.activeElement, focused)
  assert.match(text(), /Receipts on this page · 0.*No receipts for this channel yet/u)
  assert.doesNotMatch(text(), /Work result|private/u)
  await click('Refresh receipts')
  await render({ platform: 'telegram', scope: 'other-connection' })
  assert.equal(pending[2].signal.aborted, true)
  await act(async () => pending[2].resolve({ ...page('telegram'), items: [sent] }))
  assert.doesNotMatch(text(), /Receipts on this page|Work result/u)
})

test('loss of read permission clears the open results, reports the code and returns focus to the denied page', async t => {
  const revoked = []
  let allowed = true
  const call = async endpoint => {
    if (endpoint === 'connector-registry') return registry
    if (!allowed) throw Object.assign(new Error('private failure'), { code: 'CLIENT_REVOKED' })
    return { ...github, items: [sent] }
  }
  const { window, document, click, text } = await mount(t, ConnectorSettings, { call, onRevoked: code => revoked.push(code) })
  await click('View receipts')
  assert.match(text(), /Work result/u)
  allowed = false
  await act(async () => window.dispatchEvent(new window.Event('focus')))
  assert.deepEqual(revoked, ['CLIENT_REVOKED'])
  assert.equal(text(), 'Access denied.')
  assert.equal(document.activeElement, document.querySelector('.bt-connector-page'))
})

test('a mailbox uses only the selected account, rejects a mismatched page and offers a read retry on older Hosts', async t => {
  const calls = []
  const call = async (endpoint, request) => {
    if (endpoint === 'mailbox-account') return { items: [{ id: 'selected', label: 'Selected mailbox', revision: 3 }], readOnly: true }
    if (endpoint === 'mailbox-rule') return { items: [] }
    if (endpoint === 'connector-registry') return registry
    calls.push([endpoint, request])
    const result = { instanceId: 'fixture', channel: 'mailbox', accountId: 'selected', items: [{ ...sent, kind: 'mailbox-reply' }] }
    if (calls.length === 1) return { ...result, accountId: 'wrong' }
    if (calls.length === 2) throw Object.assign(new Error('private diagnostic'), { code: 'UNAVAILABLE' })
    return result
  }
  const { click, text } = await mount(t, ConnectorSettings, { call, section: 'mailboxes' })
  await click('View receipts')
  assert.match(text(), /Could not load receipts/u)
  assert.doesNotMatch(text(), /Mailbox reply|private/u)
  await click('Refresh receipts')
  assert.match(text(), /This Host cannot show channel receipts/u)
  assert.doesNotMatch(text(), /private/u)
  await click('Refresh receipts')
  assert.match(text(), /Mailbox reply.*Sent/u)
  assert.deepEqual(calls, Array(3).fill(['channel-receipts', { instanceId: 'fixture', scope: { role: 'main' },
    channel: 'mailbox', accountId: 'selected', limit: 10 }]))
  await click('Close receipts')
  assert.doesNotMatch(text(), /Mailbox reply/u)
})

test('both Chinese dictionaries preserve every receipt placeholder', () => {
  const placeholders = text => text.match(/\{\w+\}/gu) ?? []
  assert.deepEqual(Object.keys(channelReceiptsZh), Object.keys(channelReceiptsZhTW))
  for (const dictionary of [channelReceiptsZh, channelReceiptsZhTW]) {
    for (const [source, translation] of Object.entries(dictionary)) {
      assert.ok(translation)
      assert.deepEqual(placeholders(source), placeholders(translation))
    }
  }
})
