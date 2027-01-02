import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { ConnectorSettings } from '../src/client/connector-settings.js'
import { ProductImSettings } from '../src/client/im-settings.js'
import { CONNECTOR_ZH, CONNECTOR_ZH_TW } from '../src/client/connector-settings-zh.js'
import { IM_ZH, IM_ZH_TW } from '../src/client/im-settings-zh.js'
import { ProductChatSecretSettings, ProductCredentialResourceSettings, ProductOperationPolicySettings,
  ProductPhoneConnectorSettings } from '../src/client/product-connector-settings.js'
import { chooseMenu } from './helpers/menu-select.js'

async function withDom(callback) {
  const { window } = new JSDOM('<main></main>', { url: 'https://product.invalid/' })
  window.innerWidth = 1000
  const { document } = window
  const keys = ['window', 'document', 'HTMLElement', 'IS_REACT_ACT_ENVIRONMENT']
  const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key))
  Object.assign(globalThis, { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  try {
    await callback({ window, document, root })
  } finally {
    await act(async () => root.unmount())
    window.close()
    keys.forEach((key, index) => {
      if (previous[index]) Object.defineProperty(globalThis, key, previous[index])
      else delete globalThis[key]
    })
  }
}

const click = async (document, label) => {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
  assert.ok(button, `Missing ${label}`)
  await act(async () => button.click())
  return button
}

const enter = async (window, input, value) => {
  assert.ok(input)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

const field = (document, label) => [...document.querySelectorAll('label')]
  .find(item => item.textContent.startsWith(label))?.querySelector('input,textarea')

test('read-only connector and IM views expose only permitted summaries and scoped receipts', async () => {
  await withDom(async ({ document, root }) => {
    const receipts = []
    const call = async (endpoint, payload) => {
      assert.equal(payload.instanceId, 'remote-instance')
      if (endpoint === 'im-accounts') assert.deepEqual(payload, { instanceId: 'remote-instance', operation: 'list' })
      else assert.deepEqual(payload.scope, { role: 'main' })
      if (endpoint === 'connector-registry') return { readOnly: true, canStoreCredentials: false, canImport: false,
        items: [{ provider: 'github', state: 'authorized', revision: 4, sourceConfigured: true }] }
      if (endpoint === 'mailbox-account') return { readOnly: true, canStoreCredentials: false,
        items: [{ id: 'mailbox-first', label: 'First mailbox', revision: 1 },
          { id: 'mailbox-fixture', label: 'Fixture mailbox', revision: 2 }] }
      if (endpoint === 'mailbox-rule') return { items: [] }
      if (endpoint === 'im-accounts') return { readOnly: true, accounts: [{ platform: 'feishu', state: 'connected', configured: true,
        paired: true, fields: [{ name: 'appSecret', value: 'must-stay-private', secret: true }], pairing: { senderId: 'private-id' } },
          { platform: 'telegram', state: 'connected', configured: true, paired: true }] }
      assert.fail(`Unexpected request ${endpoint}`)
    }
    const props = { binding: { instanceId: 'remote-instance' }, remote: true, call, onOpenReceipts: target => receipts.push(target) }
    await act(async () => root.render(h(ConnectorSettings, props)))
    assert.ok(document.querySelector('main').textContent.includes('GitHub'))
    assert.equal([...document.querySelectorAll('button')].some(button => ['Configure OAuth', 'Authorize', 'Disconnect'].includes(button.textContent)), false)
    await click(document, 'View receipts')
    assert.deepEqual(receipts[0], { instanceId: 'remote-instance', channel: 'github' })
    await click(document, 'Mailbox')
    await chooseMenu(document.querySelector('button[aria-label^="Mailbox account: "]'), 'mailbox-fixture')
    assert.ok(document.querySelector('main').textContent.includes('Fixture mailbox'))
    assert.equal([...document.querySelectorAll('button')].some(button => ['Add mailbox', 'Edit mailbox', 'Check connection'].includes(button.textContent)), false)
    await click(document, 'View receipts')
    assert.deepEqual(receipts[1], { instanceId: 'remote-instance', channel: 'mailbox', accountId: 'mailbox-fixture' })

    await act(async () => root.render(h(ProductImSettings, props)))
    assert.ok(document.querySelector('main').textContent.includes('Feishu'))
    await act(async () => [...document.querySelectorAll('.bt-im-bot')].find(item => item.textContent.includes('Telegram')).click())
    assert.equal(document.querySelector('input[type=password]'), null)
    assert.equal(document.querySelector('main').textContent.includes('private-id'), false)
    assert.equal([...document.querySelectorAll('button')].some(button => ['Reconnect', 'Start pairing', 'Disconnect'].includes(button.textContent)), false)
    await click(document, 'View receipts')
    assert.deepEqual(receipts[2], { instanceId: 'remote-instance', channel: 'im', platform: 'telegram' })
  })
})

test('connector directory prioritizes pending and connected services once, keeping separate identities and Main access', async () => {
  await withDom(async ({ window, document, root }) => {
    const service = (id, state, extra = {}) => ({ id, name: id, category: 'dev', state, revision: 2, auth: { kind: 'none' }, ...extra })
    const catalog = [service('github', 'ready', { name: 'GitHub', account: 'Private team' }),
      service('mail', 'off'), service('github', 'ready'), service('custom-1', 'off', { name: 'GitHub', custom: true }),
      service('retry', 'error'), service('client', 'needs-client'), service('sign', 'needs-sign-in'),
      service('authorizing', 'connecting', { pending: { kind: 'browser' } }), service('other', 'off', { category: 'new' }),
      ...Array.from({ length: 7 }, (_, i) => service('extra-' + i, 'off'))]
    const writes = []
    const call = async (endpoint, payload) => {
      assert.equal(payload.instanceId, 'profile')
      assert.deepEqual(payload.scope, { role: 'main' })
      if (endpoint === 'connector-registry') return { catalog, items: [{ provider: 'github', state: 'not-configured' }], canStoreCredentials: true }
      if (endpoint === 'mailbox-account') return { items: [], canStoreCredentials: true }
      assert.equal(endpoint, 'connector-service')
      writes.push(payload)
      catalog.find(item => item.id === payload.id).state = 'ready'
      return {}
    }
    const props = { binding: { instanceId: 'profile' }, call }
    await act(async () => root.render(h(ConnectorSettings, props)))
    const ids = () => [...document.querySelectorAll('[data-service]')].map(row => row.dataset.service)
    assert.deepEqual(ids().slice(0, 7), ['retry', 'client', 'sign', 'authorizing', 'github', 'custom-1', 'mail'])
    assert.equal(ids().length, new Set(ids()).size)
    assert.ok(ids().includes('other'))
    assert.ok(!ids().includes('extra-6'))
    assert.equal(document.querySelectorAll('.bt-app[data-signing]').length, 1)
    assert.equal(document.querySelector('.bt-app-summary > span:last-of-type').textContent, '1 connected')
    const source = document.querySelector('.bt-source-access')
    assert.match(source.querySelector('summary').textContent, /GitHub source.*Not configured/u)
    await act(async () => source.querySelector('summary').click())
    assert.equal(source.open, true)
    assert.ok(source.textContent.includes('Configure OAuth'))
    const search = document.querySelector('.bt-app-search input')
    await enter(window, search, 'GitHub')
    assert.deepEqual(ids(), ['github', 'custom-1'])
    await enter(window, search, 'Private team')
    assert.deepEqual(ids(), ['github'])
    await enter(window, search, '')
    await click(document, 'See all')
    assert.ok(ids().includes('extra-6'))
    assert.ok(ids().includes('github'))
    await click(document, 'All')
    const retry = document.querySelector('[data-service=retry] .bt-app-btn')
    await act(async () => retry.click())
    assert.equal(writes.length, 1)
    assert.equal(writes[0].action, 'retry')
    assert.equal(writes[0].expectedRevision, 2)
    assert.equal(writes[0].id, 'retry')
    assert.equal(document.querySelector('.bt-app-summary > span:last-of-type').textContent, '2 connected')
    assert.equal(document.querySelector('[data-service=retry] .bt-app-btn'), retry)
    assert.equal(document.querySelector('.bt-source-access').open, true)
    const mailbox = document.querySelector('[data-settings-target=mailbox]')
    await act(async () => mailbox.click())
    assert.equal(mailbox.getAttribute('aria-pressed'), 'true')
    assert.ok(document.body.textContent.includes('No mailbox accounts'))
    await act(async () => root.render(h(ConnectorSettings, { ...props, remote: true })))
    assert.equal(document.querySelector('.bt-app-pill').disabled, true)
    assert.equal(document.querySelector('[data-service=mail] .bt-app-btn').disabled, true)
    assert.equal(document.querySelector('.bt-app[data-signing]'), null)
    assert.equal(writes.length, 1)
  })
})

test('reopening a link discards its old response and keeps the current content, count and focus', async () => {
  await withDom(async ({ document, root }) => {
    let finishOld
    let oldSignal
    const call = (endpoint, payload, signal) => {
      if (endpoint !== 'connector-registry') assert.fail(`Unexpected request ${endpoint}`)
      if (payload.instanceId === 'old-instance' && !finishOld) {
        oldSignal = signal
        return new Promise(resolve => { finishOld = resolve })
      }
      return Promise.resolve({ items: [{ provider: 'github', state: 'authorized', revision: 1,
        clientId: 'current-account', sourceConfigured: false }], canStoreCredentials: true, canImport: false })
    }
    await act(async () => root.render(h(ConnectorSettings, { binding: { instanceId: 'old-instance' }, call })))
    await act(async () => root.render(h(ConnectorSettings, { binding: { instanceId: 'new-instance' }, call })))
    assert.equal(oldSignal.aborted, true)
    await act(async () => root.render(h(ConnectorSettings, { binding: { instanceId: 'old-instance' }, call })))
    await click(document, 'Configure OAuth')
    const focused = field(document, 'OAuth client ID')
    focused.focus()
    await act(async () => finishOld({ items: [{ provider: 'feishu', state: 'expired', revision: 1,
      clientId: 'stale-account', sourceConfigured: false }], canStoreCredentials: true, canImport: false }))
    assert.doesNotMatch(document.body.textContent, /Feishu|stale-account|Authorization expired/u)
    assert.match(document.body.textContent, /Authorized/u)
    assert.equal(document.querySelectorAll('section').length, 1)
    assert.equal(document.activeElement, focused)
    assert.equal(focused.value, 'current-account')
  })
})

test('a revision conflict preserves ordinary form text, clears the secret, and requires reopening to use the latest revision', async () => {
  await withDom(async ({ document, window, root }) => {
    let current = { provider: 'github', state: 'configured', revision: 1, clientId: 'original-client-id',
      hasClientSecret: true, authorization: null, sourceConfigured: false }
    const writes = []
    const call = async (endpoint, payload) => {
      if (endpoint === 'connector-registry') return { items: [{ ...current }], canStoreCredentials: true, canImport: false }
      if (endpoint === 'connector-save') { writes.push(payload); return current }
      assert.fail(`Unexpected request ${endpoint}`)
    }
    await act(async () => root.render(h(ConnectorSettings, { binding: { instanceId: 'fixture' }, call })))
    await click(document, 'Configure OAuth')
    await enter(window, field(document, 'OAuth client ID'), 'draft-client-id')
    const secret = field(document, 'OAuth client secret')
    await enter(window, secret, 'fixture-secret')
    assert.equal(document.body.innerHTML.includes('fixture-secret'), false)
    current = { ...current, revision: 2, clientId: 'latest-client-id' }
    await click(document, 'Save')
    assert.match(document.querySelector('[role=alert]').textContent, /settings changed/iu)
    assert.equal(writes.length, 0)
    assert.equal(field(document, 'OAuth client ID').value, 'draft-client-id')
    assert.equal(field(document, 'OAuth client secret').value, '')
    await click(document, 'Close')
    await click(document, 'Configure OAuth')
    assert.equal(field(document, 'OAuth client ID').value, 'latest-client-id')
    assert.equal(field(document, 'OAuth client secret').value, '')
  })
})

test('a confirmed save with a failed refresh offers a read-only retry', async () => {
  await withDom(async ({ document, window, root }) => {
    let registryReads = 0
    const writes = []
    let current = { provider: 'github', state: 'not-configured', revision: 0, hasClientSecret: false,
      authorization: null, sourceConfigured: false }
    const call = async (endpoint, payload) => {
      if (endpoint === 'connector-registry') {
        registryReads++
        if (registryReads === 3) throw new Error('read after confirmed save failed')
        return { items: [{ ...current }], canStoreCredentials: true, canImport: false }
      }
      if (endpoint === 'connector-save') {
        writes.push(payload)
        current = { ...current, state: 'configured', revision: 1, clientId: payload.clientId, hasClientSecret: true }
        return current
      }
      assert.fail(`Unexpected request ${endpoint}`)
    }
    await act(async () => root.render(h(ConnectorSettings, { binding: { instanceId: 'fixture' }, call })))
    await click(document, 'Configure OAuth')
    await enter(window, field(document, 'OAuth client ID'), 'fixture-client')
    await enter(window, field(document, 'OAuth client secret'), 'fixture-secret')
    await click(document, 'Save')
    assert.equal(writes.length, 1)
    assert.ok(document.querySelector('main').textContent.includes('Saved. Refresh to see the latest values.'))
    await click(document, 'Refresh')
    assert.equal(writes.length, 1)
    assert.equal(registryReads, 4)
    assert.equal(document.querySelector('main').textContent.includes('Saved. Refresh to see the latest values.'), false)
  })
})

test('a revoked preflight withdraws the form, clears its value and restores focus without sending a write', async () => {
  await withDom(async ({ document, window, root }) => {
    const requests = []
    const revoked = []
    const call = async endpoint => {
      requests.push(endpoint)
      if (requests.length === 1) return { canStoreCredentials: true, items: [
        { provider: 'github', state: 'configured', revision: 1, clientId: 'local-app', hasClientSecret: true }] }
      throw Object.assign(new Error('private diagnostic'), { code: 'CLIENT_REVOKED' })
    }
    await act(async () => root.render(h(ConnectorSettings, { binding: { instanceId: 'local' }, call,
      onRevoked: code => revoked.push(code) })))
    await click(document, 'Configure OAuth')
    const input = field(document, 'OAuth client secret')
    await enter(window, input, 'fixture-value')
    input.focus()
    await click(document, 'Save')
    assert.deepEqual(requests, ['connector-registry', 'connector-registry'])
    assert.deepEqual(revoked, ['CLIENT_REVOKED'])
    assert.equal(input.value, '')
    assert.equal(document.querySelector('form, button, input'), null)
    assert.equal(document.querySelector('[role=alert]').textContent, 'Access denied.')
    assert.doesNotMatch(document.body.innerHTML, /GitHub|local-app|private diagnostic|fixture-value/u)
    assert.equal(document.activeElement, document.querySelector('.bt-connector-page'))
  })
})

test('a direct mailbox link hides local account details and rule filters when the parent is read only', async () => {
  await withDom(async ({ document, window, root }) => {
    const requests = []
    const call = async (endpoint, payload) => {
      requests.push(endpoint)
      assert.equal(payload.action, 'list')
      if (endpoint === 'mailbox-account') return { canStoreCredentials: true, items: [
        { id: 'one', label: 'Support', revision: 1, email: 'private@example.invalid' }] }
      if (endpoint === 'mailbox-rule') return { items: [{ id: 'rule', label: 'Invoices', enabled: true, sender: 'hidden@example.invalid' }] }
      assert.fail(endpoint)
    }
    const props = { binding: { instanceId: 'local' }, section: 'mailboxes', call }
    await act(async () => root.render(h(ConnectorSettings, props)))
    await click(document, 'Edit mailbox')
    const password = field(document, 'Mail password')
    await enter(window, password, 'sample-password')
    await act(async () => root.render(h(ConnectorSettings, { ...props, readOnly: true })))
    assert.deepEqual(requests, ['mailbox-account', 'mailbox-rule', 'mailbox-account', 'mailbox-rule'])
    assert.equal(password.value, '')
    assert.match(document.body.textContent, /Support.*Read only.*Invoices/u)
    assert.doesNotMatch(document.body.innerHTML, /@example.invalid|sample-password|Edit mailbox|Add mailbox|Refresh inbox|Check connection/u)
  })
})

test('mailbox rule refresh after a confirmed write keeps the account and retries only the rule list', async () => {
  await withDom(async ({ document, window, root }) => {
    const calls = []
    let saved
    let failRefresh = true
    const call = async (endpoint, payload) => {
      calls.push(`${endpoint}/${payload.action}`)
      assert.deepEqual(payload.scope, { role: 'main' })
      if (endpoint === 'mailbox-account') return { canStoreCredentials: true, items: [{ id: 'one', label: 'Support', revision: 2 }] }
      assert.equal(endpoint, 'mailbox-rule')
      assert.equal(payload.accountId, 'one')
      if (payload.action === 'save') {
        saved = { ...payload.rule, id: 'receipt-rule', revision: 1 }
        return saved
      }
      if (saved && failRefresh) { failRefresh = false; throw new Error('read failed') }
      return { items: saved ? [saved] : [] }
    }
    await act(async () => root.render(h(ConnectorSettings, { binding: { instanceId: 'local' }, call, section: 'mailboxes' })))
    await click(document, 'Add mailbox rule')
    await enter(window, field(document, 'Rule name'), 'Receipts')
    await enter(window, field(document, 'Subject contains'), 'Payment')
    await click(document, 'Save rule')
    assert.match(document.body.textContent, /Support/u)
    assert.doesNotMatch(document.body.textContent, /Loading connection settings|Save rule/u)
    await click(document, 'Refresh')
    assert.match(document.body.textContent, /Receipts.*Payment/u)
    assert.deepEqual(calls, ['mailbox-account/list', 'mailbox-rule/list', 'mailbox-account/list', 'mailbox-rule/save',
      'mailbox-rule/list', 'mailbox-rule/list'])
  })
})

test('source status and controls recheck the bound source and use the Host field whitelist', async () => {
  await withDom(async ({ document, root }) => {
    const calls = []
    let state = 'stopped'
    const call = async (endpoint, payload) => {
      calls.push(endpoint)
      if (endpoint === 'connector-registry') return { canStoreCredentials: true, items: [
        { provider: 'github', state: 'authorized', revision: 4, sourceConfigured: true }] }
      assert.deepEqual(payload, { instanceId: 'local' })
      if (endpoint === 'github-start') state = 'polling'
      return { configured: true, state, sourceInstanceId: 'repo-source' }
    }
    await act(async () => root.render(h(ConnectorSettings, { binding: { instanceId: 'local' }, call })))
    await click(document, 'Start source')
    assert.deepEqual(calls.slice(0, 5), ['connector-registry', 'github-status', 'connector-registry', 'github-status', 'github-start'])
    assert.match(document.body.textContent, /Receiving messages.*Stop source/u)
  })
})

test('IM puts approval requests and errors first without duplicating accounts or merging platforms', async () => {
  await withDom(async ({ document, root }) => {
    const account = (platform, accountId, state, extra = {}) => ({ platform, accountId, state, fields: [],
      configured: true, paired: false, label: 'Team', ...extra })
    const waiting = account('wechat', 'one', 'connected', { pairing: { proposalId: 'proposal', expiresAt: Date.now() + 60_000 } })
    const accounts = [account('telegram', 'two', 'paused'), account('telegram', 'one', 'connected'),
      waiting, { ...waiting, platform: 'weixin' }, account('slack', 'one', 'login-expired')]
    await act(async () => root.render(h(ProductImSettings, { binding: { instanceId: 'local' }, call: async () => ({ accounts }) })))
    const visible = [...document.querySelectorAll('.bt-im-bot')].map(row => JSON.parse(row.dataset.account))
    assert.deepEqual(visible, [['wechat', 'one'], ['slack', 'one'], ['telegram', 'one'], ['telegram', 'two']])
    assert.equal(document.querySelectorAll('.bt-im-count').length, 1)
    assert.equal(document.querySelectorAll('[data-platform=wechat]').length, 1)
  })
})

test('IM direct links clear the previous input, and a failed submission keeps only ordinary fields', async () => {
  await withDom(async ({ document, root, window }) => {
    const accounts = ['feishu', 'telegram'].map(platform => ({ platform, state: 'disconnected', configured: false, paired: false,
      fields: [{ name: 'id', label: 'App ID' }, { name: 'secret', label: 'App secret', secret: true }] }))
    const operations = []
    const call = async (endpoint, payload) => {
      assert.equal(endpoint, 'im-accounts')
      assert.equal(Object.hasOwn(payload, 'scope'), false)
      operations.push(payload.operation)
      if (payload.operation === 'list') return { accounts }
      assert.equal(payload.platform, 'telegram')
      throw new Error(`sensitive diagnostic ${payload.credentials.secret}`)
    }
    const props = { binding: { instanceId: 'local' }, call }
    await act(async () => root.render(h(ProductImSettings, { ...props, platform: 'feishu' })))
    const first = field(document, 'App secret')
    await enter(window, first, 'first-private-value')
    await act(async () => root.render(h(ProductImSettings, { ...props, platform: 'telegram' })))
    assert.equal(first.value, '')
    assert.equal(document.querySelector('.bt-app-sub-head h3').textContent, 'Telegram')
    await enter(window, field(document, 'App ID'), 'ordinary-id')
    await enter(window, field(document, 'App secret'), 'second-private-value')
    await click(document, 'Connect')
    assert.deepEqual(operations, ['list', 'list', 'list', 'connect', 'list'])
    assert.equal(field(document, 'App ID').value, 'ordinary-id')
    assert.equal(field(document, 'App secret').value, '')
    assert.doesNotMatch(document.body.innerHTML, /private-value|sensitive diagnostic/u)
    assert.equal(window.sessionStorage.length + window.localStorage.length, 0)
  })
})

test('an interrupted phone pairing withdraws the image and requires an online relay to pair again', async () => {
  await withDom(async ({ document, root }) => {
    const connected = { on: true, server: 'wss://relay.invalid', status: 'online', phones: [],
      pairing: { qrImage: 'data:,fixture', expiresAt: Date.now() + 60_000 } }
    let state = connected
    const call = async endpoint => {
      assert.equal(endpoint, 'phone-status')
      return state
    }
    await act(async () => root.render(h(ProductPhoneConnectorSettings, { binding: { instanceId: 'local' }, call })))
    assert.ok(document.querySelector('.bt-phone img'))
    state = { ...connected, status: 'offline' }
    await click(document, 'Refresh')
    assert.equal(document.querySelector('.bt-phone img'), null)
    assert.match(document.body.textContent, /Relay not connected/u)
    assert.ok([...document.querySelectorAll('button')].find(button => button.textContent === 'Show').disabled)
    state = { ...connected, pairing: null }
    await click(document, 'Refresh')
    assert.equal([...document.querySelectorAll('button')].find(button => button.textContent === 'Show').disabled, false)
  })
})

test('Host-only sections withhold their data from remote and read-only clients', async () => {
  await withDom(async ({ document, root }) => {
    const calls = []
    const props = { binding: { instanceId: 'local' }, call: async endpoint => { calls.push(endpoint) } }
    for (const component of [ProductPhoneConnectorSettings, ProductOperationPolicySettings, ProductChatSecretSettings, ProductCredentialResourceSettings]) {
      for (const mode of [{ remote: true }, { readOnly: true }]) {
        await act(async () => root.render(h(component, { ...props, ...mode })))
        assert.match(document.body.textContent, /on the Host/u)
        assert.equal(document.querySelector('input,button'), null)
      }
    }
    assert.deepEqual(calls, [])
  })
})

test('local chat settings survive parent updates and recheck the exact request and Worker resource before granting', async () => {
  await withDom(async ({ document, root, window }) => {
    const scope = { role: 'worker', workItemId: 'fixture-work', environmentId: 'fixture-device' }
    const request = { id: 'request', resourceId: 'resource', status: 'pending', scope, purpose: 'tool' }
    const calls = []
    const call = async (endpoint, payload) => {
      calls.push({ endpoint, payload })
      if (endpoint === 'resource-request-list') return { items: [request] }
      if (endpoint === 'resource-request-read') return request
      if (endpoint === 'resource-read') return { id: 'resource', label: 'Test resource', status: 'active', revision: 3 }
      if (endpoint === 'resource-grant') return { revision: 4 }
      assert.fail(endpoint)
    }
    const render = () => act(async () => root.render(h(ProductChatSecretSettings, { binding: { instanceId: 'local' }, call })))
    await render()
    await enter(window, field(document, 'Name'), 'Ordinary draft')
    await render()
    assert.equal(field(document, 'Name').value, 'Ordinary draft')
    await click(document, 'Allow')
    assert.deepEqual(calls.map(item => item.endpoint), ['resource-request-list', 'resource-read', 'resource-request-read', 'resource-read', 'resource-grant'])
    assert.deepEqual(calls[2].payload, { instanceId: 'local', requestId: 'request' })
    assert.deepEqual(calls[3].payload, { instanceId: 'local', resourceId: 'resource' })
    assert.deepEqual(calls[4].payload.scope, scope)
    assert.equal(calls[4].payload.expectedRevision, 3)
    assert.match(document.body.textContent, /No pending credential requests/u)
  })
})

test('a failed chat credential list has a retry state and clears stale approval controls', async () => {
  await withDom(async ({ document, root }) => {
    let fail = true
    const call = async endpoint => {
      assert.equal(endpoint, 'resource-request-list')
      if (fail) throw new Error('private diagnostic')
      return { items: [] }
    }
    await act(async () => root.render(h(ProductChatSecretSettings, { binding: { instanceId: 'local' }, call })))
    assert.doesNotMatch(document.body.textContent, /private diagnostic|No pending credential requests/u)
    assert.match(document.body.textContent, /Could not load this setting/u)
    fail = false
    await click(document, 'Retry')
    assert.match(document.body.textContent, /No pending credential requests/u)
    assert.equal(document.querySelector('[role=alert]'), null)
  })
})

test('a rejected local credential write clears the resource editor and suppresses Host diagnostics', async () => {
  await withDom(async ({ document, root, window }) => {
    const calls = []
    const call = async (endpoint, payload) => {
      calls.push(endpoint)
      assert.equal(Object.hasOwn(payload, 'scope'), false)
      if (endpoint === 'resource-create') throw new Error(`private diagnostic ${payload.value}`)
      if (endpoint === 'github-status' || endpoint === 'feishu-status') return { configured: false }
      return { items: [] }
    }
    await act(async () => root.render(h(ProductCredentialResourceSettings, { binding: { instanceId: 'local' }, call })))
    await enter(window, field(document, 'Resource name'), 'Example resource')
    const input = field(document, 'Credential value')
    await enter(window, input, 'fixture-only-value')
    await click(document, 'Save resource')
    assert.equal(calls.filter(endpoint => endpoint === 'resource-create').length, 1)
    assert.equal(calls[calls.indexOf('resource-create') - 1], 'resource-list')
    assert.equal(input.value, '')
    assert.equal(field(document, 'Credential value').value, '')
    assert.doesNotMatch(document.body.innerHTML, /private diagnostic|fixture-only-value/u)
    assert.match(document.querySelector('[role=alert]').textContent, /Could not finish/u)
  })
})

test('connector and IM dictionaries cover both Chinese variants and preserve placeholders', () => {
  for (const [simplified, traditional] of [[CONNECTOR_ZH, CONNECTOR_ZH_TW], [IM_ZH, IM_ZH_TW]]) {
    assert.deepEqual(Object.keys(simplified).sort(), Object.keys(traditional).sort())
    for (const key of Object.keys(simplified)) {
      for (const value of [simplified[key], traditional[key]]) {
        assert.ok(value.trim(), key)
        assert.deepEqual(value.match(/\{\w+\}/gu), key.match(/\{\w+\}/gu), key)
      }
    }
  }
})
