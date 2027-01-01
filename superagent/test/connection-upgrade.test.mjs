import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { nativeContext } from '../dev/native-mock.mjs'
import { sendMockReply } from '../dsh/dev/mock-llm.mjs'
import { createProductHost } from '../dist/index.js'
import { mountSessionPersistence } from '../dist/session-persistence.js'
import { SqliteStorage } from '../dist/storage.js'
import { seedConnectionUpgrade } from './fixtures/connection-upgrade.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'

const instanceId = 'upgrade'
const scope = { role: 'main' }

async function waitFor(check) {
  const deadline = Date.now() + 10000
  while (!await check()) {
    if (Date.now() >= deadline) assert.fail('The restored chat did not settle.')
    await delay(25)
  }
}

async function fixture(t) {
  const databasePath = fileURLToPath(new URL('../dist/upgrade-' + randomUUID() + '.sqlite', import.meta.url))
  const sessions = memoryStorage()
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push([new URL(req.url, 'http://127.0.0.1').pathname, body.model])
    sendMockReply(res, body, 'upgrade-reply', { type: 'text', text: 'Original route' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  let host, native
  async function close() {
    await host?.close()
    await native?.fiber.dispose()
    host = native = undefined
  }
  t.after(async () => {
    await close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    for (const suffix of ['', '-wal', '-shm']) await rm(databasePath + suffix, { force: true })
  })
  const storage = await SqliteStorage.open(databasePath)
  const sample = await seedConnectionUpgrade(storage, instanceId, 'http://127.0.0.1:' + server.address().port)
    .finally(() => storage.close())
  const { records, github, feishu, profile } = sample
  const sent = []
  const updates = []
  const im = { fetch: async (url, request) => {
    const action = new URL(url).pathname.split('/').at(-1)
    const input = JSON.parse(request.body)
    if (action === 'getMe') return Response.json({ ok: true, result: { id: 123456, is_bot: true } })
    if (action === 'getUpdates') return Response.json({ ok: true, result: updates.filter(item => item.update_id >= input.offset) })
    assert.equal(action, 'sendMessage')
    sent.push([input.chat_id, input.text])
    return Response.json({ ok: true, result: { message_id: 9 } })
  } }
  async function open() {
    await close()
    native = await nativeContext(undefined, () => assert.fail('Unexpected fallback route.'), {
      persistence: ctx => mountSessionPersistence(ctx, sessions, 'upgrade'),
    })
    native.provide('credentials', records)
    native.provide('settings', { describe: () => [{ ns: 'llm-pi-ai', user: profile, value: profile, revision: 5 }] })
    await native.plugin(PiAi, structuredClone(profile))
    const receiver = { actorId: 'owner', allowedActorIds: ['owner'] }
    host = await createProductHost(native, { instanceId, databasePath, im,
      github: { ...github, ...receiver, transport: { listEvents: async () => ({ events: [] }) } },
      feishu: { ...receiver, tenantKey: feishu.tenantKey, chatIds: ['room'], selfActorIds: ['bot'],
        api: { appId: feishu.appId, fetch: async () => Response.json({ code: 1 }) } },
    })
    const [first, second] = await Promise.all([host.dispatch('open'), host.dispatch('open')])
    assert.equal(first.mainId, second.mainId)
    return first.mainId
  }
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId, ...payload })
  return { databasePath, sample, sent, updates, requests, call, open, close }
}

async function checkOwnership({ call, sample }) {
  const { mailbox, rule, route, feishu } = sample
  const accounts = (await call('im-accounts', { operation: 'list' })).accounts.filter(account => account.configured)
  assert.equal(accounts.length, 1)
  assert.equal(accounts[0].paired, true)
  const { items, catalog } = await call('connector-registry', { scope })
  assert.ok(catalog.length && catalog.every(service => service.grants.length === 0), 'existing sources do not grant new tool access')
  assert.deepEqual(items.map(item => [item.provider, item.state, item.sourceConfigured]),
    [['github', 'authorized', true], ['feishu', 'authorized', true]])
  assert.equal(items[0].repository, 'fixture/project')
  assert.equal(items[0].repositoryAccess, 'public')
  assert.equal(items[1].clientId, feishu.appId)
  for (const channel of ['github', 'feishu']) {
    const page = await call('channel-receipts', { scope, channel })
    assert.equal(page.channel, channel, 'the original source binding still authorizes receipt reads')
  }
  const accountId = mailbox.id
  const mailboxes = (await call('mailbox-account', { scope, action: 'list' })).items
  assert.deepEqual(mailboxes.map(item => [item.id, item.email, item.revision]), [[accountId, mailbox.email, 4]])
  assert.deepEqual((await call('mailbox-rule', { scope, action: 'list', accountId })).items, [rule])
  const history = await call('channel-receipts', { scope, channel: 'mailbox', accountId })
  assert.deepEqual(history.items.map(receipt => [receipt.state, receipt.confirmedAt]), [['sent', 18]])
  const { roles } = await call('settings')
  for (const role of ['main', 'router', 'worker']) assert.deepEqual(roles[role].model, route)
  assert.equal(roles.router.modelSource, 'custom')
  assert.equal(roles.worker.modelSource, 'main')
  const { providers } = await call('providers')
  const routes = providers.filter(item => item.id === route.provider)
  assert.deepEqual(routes.flatMap(item => item.models.map(model => model.id)), [route.model])
  assert.equal(routes[0].key.configured, true)
  assert.equal(/vault-|apiKeyEnv/u.test(JSON.stringify([accounts, items, routes, mailboxes])), false)
  return history.items[0].id
}

test('the pre-upgrade role selection, source grants, mailbox and receipt survive concurrent opens and restart',
  { timeout: 30000 }, async t => {
    const f = await fixture(t)
    const main = await f.open()
    const receipt = await checkOwnership(f)
    await f.call('send', { commandId: 'first-turn', text: 'Continue.' })
    assert.equal(await f.open(), main)
    assert.equal(await checkOwnership(f), receipt)
    await f.call('send', { commandId: 'next-turn', text: 'Continue again.' })
    const conversation = await f.call('history')
    assert.deepEqual(conversation.messages.filter(message => message.role === 'user').map(message => message.text),
      ['Continue.', 'Continue again.'])
    assert.deepEqual(f.requests, [['/v1/messages', 'existing-model'], ['/v1/messages', 'existing-model']])
  })

function interruptAccountWrite(path, enabled) {
  const database = new DatabaseSync(path)
  try {
    database.exec(enabled ? `CREATE TRIGGER interrupt_upgrade BEFORE UPDATE ON records
      WHEN OLD.kind = 'product-im-account' BEGIN SELECT RAISE(ABORT, 'upgrade interrupted'); END`
      : 'DROP TRIGGER interrupt_upgrade')
  } finally { database.close() }
}

test('interrupting the first account write preserves the private chat, cursor and pairing on retry',
  { timeout: 30000 }, async t => {
    const f = await fixture(t)
    const { telegram } = f.sample
    const update = (id, type) => ({ update_id: id, message: { message_id: id, text: 'Continue the original chat.',
      chat: { id: 42, type }, from: { id: 42, is_bot: false } } })
    // A transport checkpoint is the first write to the legacy record, even for an unapproved group.
    f.updates.push(update(6, 'private'), update(7, 'group'))
    interruptAccountWrite(f.databasePath, true)
    await f.open()
    const account = async () => (await f.call('im-accounts', { operation: 'list' })).accounts
      .find(item => item.platform === 'telegram' && item.configured)
    await waitFor(async () => (await account())?.state === 'retrying')
    assert.deepEqual(f.sent, [])
    await f.close()
    interruptAccountWrite(f.databasePath, false)
    await f.open()
    f.updates.push(update(8, 'private'))
    await waitFor(() => f.sent.length === 1)
    assert.deepEqual(f.sent, [['42', 'Original route']])
    const receipts = async () => (await f.call('channel-receipts', { scope, channel: 'im', platform: 'telegram' })).items
    await waitFor(async () => (await receipts()).some(row => row.state === 'sent'))
    const before = await receipts()
    await f.open()
    await waitFor(async () => (await account())?.state === 'connected')
    const restored = await account()
    assert.equal(restored.accountId, telegram.accountId)
    assert.equal(restored.pairs.length, 1)
    assert.deepEqual(await receipts(), before)
    assert.equal(f.sent.length, 1)
    await checkOwnership(f)
  })
