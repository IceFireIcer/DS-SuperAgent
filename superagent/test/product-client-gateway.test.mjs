import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createProductHost, productHttpPlugin } from '../dist/index.js'
import { createProductApi } from '../dsh/src/client/api.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { RemoteProductClient } from '../../app/src/remote-product-client.mjs'

async function fixture(t, { beforeReply, gateway = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'r5-product-client-'))
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'r5-product-client-workspace-'))
  const native = await nativeContext(join(directory, 'sessions'), async function* (request) {
    if (request.model !== 'main') throw new Error('Only Main may answer the client.')
    await beforeReply?.()
    yield* textResponse('The same Main is here.')
  })
  const product = await createProductHost(native, {
    databasePath: join(directory, 'business.sqlite'), instanceId: 'personal', workspaceRoot,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' }, ...(gateway ? { clientGateway: { port: 0 } } : {}),
  })
  t.after(async () => {
    await product.close(); await native.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
    await rm(workspaceRoot, { recursive: true, force: true })
  })
  return { native, product, address: product.clientGateway?.url }
}

async function direct(address, token, path, body) {
  const response = await fetch(`${address}/instances/personal/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: response.status, body: await response.json() }
}

test('a new Web client recovers the same Main and receipt through /api/product with the desktop gateway off', async t => {
  const { native, product } = await fixture(t, { gateway: false })
  const routes = new Map()
  native.provide('superagentProduct', product)
  native.provide('connection', { fetch: { register(route) {
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  } } })
  native.provide('connection.authentication', {})
  await native.plugin(productHttpPlugin)
  const openPage = () => createProductApi({ fetch: async (url, options) => {
    const request = new Request(new URL(url, 'http://fixture/'), options)
    assert.equal(request.credentials, 'same-origin')
    return routes.get(new URL(request.url).pathname).fetch(request)
  } }).productCall
  const web = openPage()
  const { instanceId, mainId } = await web('open')
  assert.equal(instanceId, 'personal')
  assert.deepEqual(await web('client-gateway-status', { instanceId }), { instanceId, enabled: false })
  const command = { instanceId, commandId: 'page-reload', text: 'Keep this Web conversation.' }
  const receipt = await web('send', command)
  const reconnected = openPage()
  assert.equal((await reconnected('open')).mainId, mainId)
  assert.equal((await reconnected('send', command)).messageId, receipt.messageId)
  const { messages } = await reconnected('history', { instanceId })
  assert.equal(messages[0].id, receipt.messageId)
  assert.deepEqual(messages.map(message => message.text), [command.text, 'The same Main is here.'])
})

test('the Host completes an admitted turn while the desktop is disconnected', { timeout: 30000 }, async t => {
  const started = Promise.withResolvers()
  const proceed = Promise.withResolvers()
  const { product, address } = await fixture(t, { beforeReply() { started.resolve(); return proceed.promise } })
  const instanceId = 'personal'
  assert.deepEqual(await product.dispatch('client-gateway-status', { instanceId }), {
    instanceId, enabled: true, addressType: 'loopback', url: address, secure: false,
  })
  const enrollment = await product.dispatch('client-enroll', { instanceId, commandId: 'laptop', label: 'Laptop', capabilities: ['read', 'command'] })
  const desktop = new RemoteProductClient()
  const connection = { instanceId, address, credential: enrollment.token }
  const initial = await desktop.connect(connection)
  assert.equal((await direct(address, enrollment.token, 'product/client-gateway-status', { instanceId })).status, 404)
  assert.equal(initial.binding.mainId, (await product.dispatch('open')).mainId)
  const command = { instanceId, commandId: 'away', text: 'Finish while I am away.', waitFor: 'accepted' }
  let accepted
  try {
    accepted = await desktop.call('send', command)
    await started.promise
    assert.equal(desktop.disconnect().connected, false)
  } finally { proceed.resolve() }
  const messages = async () => (await product.dispatch('history', { instanceId })).messages
  for (let retry = 0; retry < 200 && !(await messages()).some(row => row.role === 'main' && row.status === 'completed'); retry++) await delay(50)
  const history = await messages()
  assert.equal(history.find(row => row.id === accepted.messageId).source.clientId, initial.client.id)
  assert.equal(history.at(-1).text, 'The same Main is here.')
  const reconnected = await desktop.connect(connection)
  assert.equal(reconnected.client.id, initial.client.id)
  assert.equal(reconnected.binding.mainId, initial.binding.mainId)
  assert.deepEqual(reconnected.history.messages.map(row => row.id), history.map(row => row.id))
  assert.equal((await desktop.call('send', command)).messageId, accepted.messageId)
  assert.equal((await messages()).length, 2)
})

test('an authorized desktop reconnects to the same Main and catches up without replaying commands', { timeout: 60000 }, async t => {
  const { product, address } = await fixture(t)
  const first = await product.clients.enroll({ commandId: 'enroll-one', label: 'Desktop one',
    grants: [{ instanceId: 'personal', capabilities: ['read', 'command'] }] })
  const second = await product.clients.enroll({ commandId: 'enroll-two', label: 'Desktop two',
    grants: [{ instanceId: 'personal', capabilities: ['read', 'command'] }] })
  const client = new RemoteProductClient()
  const snapshot = await client.connect({ address, instanceId: 'personal', credential: first.token })
  assert.equal(snapshot.binding.mainId, (await product.dispatch('open')).mainId)
  assert.equal(snapshot.history.messages.length, 0)
  assert.equal(client.status().capabilities.includes('command'), true)
  assert.equal(JSON.stringify(client.status()).includes(first.token), false)
  await product.clients.record([{ key: 'legacy:private-ticket', kind: 'state', ticketId: 'private-ticket',
    data: { private: 'Legacy Ticket details must not enter the product feed.' } }])

  const command = { instanceId: 'personal', commandId: 'same-id', text: 'Stay with this conversation.' }
  const reply = await client.call('send', command)
  assert.equal(reply.status, 'completed')
  assert.deepEqual(await client.call('send', command), reply)
  const otherClient = new RemoteProductClient()
  await otherClient.connect({ address, instanceId: 'personal', credential: second.token })
  await otherClient.call('send', { ...command, text: 'I am another authorized client.' })
  const history = await client.call('history', { instanceId: 'personal' })
  assert.deepEqual(history.messages.filter(message => message.role === 'user').map(message => message.text),
    ['Stay with this conversation.', 'I am another authorized client.'])
  assert.deepEqual(history.messages.filter(message => message.role === 'user').map(message => message.source),
    [{ kind: 'client', clientId: first.client.id }, { kind: 'client', clientId: second.client.id }])
  const events = await client.events()
  assert.ok(events.some(event => event.kind === 'main'))
  assert.ok(events.some(event => event.kind === 'product-receipt'))
  assert.equal(events.some(event => event.key === 'legacy:private-ticket'), false)
  assert.deepEqual(await client.events(), [])
  await assert.rejects(client.call('work-stop', { instanceId: 'personal', commandId: 'stop-guessed',
    workItemId: 'guessed', ticketId: 'guessed', expectedTicketVersion: 1, reason: 'No work exists.' }),
  error => error.code === 'NOT_FOUND')
  await assert.rejects(client.call('work-reconcile-stop', { instanceId: 'personal', commandId: 'reconcile-guessed',
    workItemId: 'guessed', ticketId: 'guessed' }), error => error.code === 'NOT_FOUND')
  const guessedHandoff = { instanceId: 'personal', workItemId: 'guessed', ticketId: 'guessed',
    expectedGeneration: 'guessed', targetEnvironmentId: 'guessed' }
  await assert.rejects(client.call('work-handoff-prepare', { ...guessedHandoff, commandId: 'handoff-missing-version' }),
    { code: 'INVALID_INPUT', message: /expectedMigration/u })
  await assert.rejects(client.call('work-handoff-prepare', { ...guessedHandoff, commandId: 'handoff-guessed',
    expectedMigration: 'guessed' }), error => error.code === 'NOT_FOUND')
  await assert.rejects(client.call('work-answer', { instanceId: 'personal', commandId: 'answer-guessed',
    workItemId: 'guessed', ticketId: 'guessed', expectedGeneration: 'guessed', attentionId: 'guessed',
    attentionVersion: 1, text: 'No.' }), error => error.code === 'NOT_FOUND')
  client.disconnect()
  assert.equal(client.status().connected, false)
  const reconnected = await client.connect({ address, instanceId: 'personal', credential: first.token })
  assert.deepEqual(reconnected.binding, snapshot.binding)
  assert.equal(reconnected.history.messages.length, history.messages.length)
  assert.equal((await product.dispatch('history', { instanceId: 'personal' })).messages.length, history.messages.length,
    'disconnecting a desktop does not close the product Host')
})

test('read-only client routes cannot write, guessed routes cannot bypass product access, and revocation applies immediately', { timeout: 60000 }, async t => {
  const { product, address } = await fixture(t)
  const viewer = await product.clients.enroll({ commandId: 'viewer', label: 'Observer',
    grants: [{ instanceId: 'personal', capabilities: ['read'] }] })
  const client = new RemoteProductClient()
  await client.connect({ address, instanceId: 'personal', credential: viewer.token })
  assert.deepEqual((await client.call('observe-list', { instanceId: 'personal' })).items, [])
  assert.equal((await client.call('execution-options', { instanceId: 'personal' })).policy.defaultTarget, 'local')
  const voice = await client.call('voice-capabilities', { instanceId: 'personal', conversationId: 'main' })
  assert.equal(voice.paired, true)
  assert.equal(voice.authorized, false)
  assert.equal(voice.ready, false)
  assert.ok(voice.blockers.some(item => item.code === 'MAIN_COMMAND_REQUIRED'))
  assert.equal((await direct(address, viewer.token, 'product/voice-capabilities', { instanceId: 'personal', audio: 'unexpected' })).status, 400)
  await assert.rejects(client.call('send', { instanceId: 'personal', commandId: 'blocked', text: 'No.' }), /not authorized/u)
  for (const endpoint of ['send', 'stop-main', 'work-stop', 'work-reconcile-stop',
    'work-handoff-prepare', 'work-handoff-verify', 'work-handoff', 'work-answer', 'work-answer-view', 'work-resume',
    'work-retry', 'reconcile-delivery', 'proactive-stop']) {
    assert.equal((await direct(address, viewer.token, `product/${endpoint}`, { instanceId: 'personal', commandId: 'no' })).status, 403)
  }
  assert.equal((await direct(address, viewer.token, 'product/settings-save', {})).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/client-enroll', {})).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/client-revoke', {})).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/schedule-list', { instanceId: 'personal' })).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/schedule-create', { instanceId: 'personal' })).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/proactive-save', { instanceId: 'personal' })).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/execution-policy-save', { instanceId: 'personal' })).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/remote-environment-pair', { instanceId: 'personal' })).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/remote-environment-revoke', { instanceId: 'personal' })).status, 404)
  assert.deepEqual((await client.call('proactive-list', { instanceId: 'personal' })).items, [])
  assert.equal((await direct(address, viewer.token, 'commands/submit', {})).status, 404)
  assert.equal((await direct(address, viewer.token, 'product/observe-read', { instanceId: 'personal', observationId: 'guessed', text: 'write' })).status, 400)
  const other = await fetch(`${address}/instances/other/product/snapshot`, { headers: { authorization: `Bearer ${viewer.token}` } })
  assert.equal(other.status, 403)
  await product.clients.revoke({ commandId: 'revoke-viewer', clientId: viewer.client.id, reason: 'Access withdrawn.' })
  await assert.rejects(client.call('voice-capabilities', { instanceId: 'personal' }), error => error.code === 'CLIENT_REVOKED')
  assert.equal((await direct(address, viewer.token, 'product/snapshot')).status, 401)
  await assert.rejects(client.events(), error => error.code === 'CLIENT_REVOKED')
  assert.equal((await direct(address, viewer.token, 'product/send', { instanceId: 'personal', commandId: 'no' })).status, 401)
})

test('a snapshot cursor replays a fact committed during the snapshot window', { timeout: 30000 }, async t => {
  const { product, address } = await fixture(t)
  const viewer = await product.clients.enroll({ commandId: 'cursor-viewer', label: 'Observer',
    grants: [{ instanceId: 'personal', capabilities: ['read'] }] })
  const dispatch = product.dispatch.bind(product)
  let committed = false
  product.dispatch = async (endpoint, payload, client) => {
    const result = await dispatch(endpoint, payload, client)
    if (endpoint === 'history' && !committed) {
      committed = true
      await product.clients.record([{ key: 'main:during-snapshot', kind: 'main', data: { id: 'during-snapshot' } }])
    }
    return result
  }
  const client = new RemoteProductClient()
  await client.connect({ address, instanceId: 'personal', credential: viewer.token })
  const events = await client.events()
  assert.equal(events.filter(event => event.key === 'main:during-snapshot').length, 1)
  assert.deepEqual(await client.events(), [])
  await assert.rejects(client.call('settings', { instanceId: 'personal' }), /not authorized/u)
  await assert.rejects(new RemoteProductClient().connect({ address: 'http://example.com:8080', instanceId: 'personal', credential: viewer.token }),
    /HTTPS Host/u)
})

test('trusted local settings issue and revoke a credential while the remote gateway stays online', { timeout: 30000 }, async t => {
  const { product, address } = await fixture(t)
  const enrollment = { instanceId: 'personal', commandId: 'client-enroll-1', label: 'Travel laptop', capabilities: ['read', 'command'] }
  const issued = await product.dispatch('client-enroll', enrollment)
  assert.match(issued.token, /^sc1\./u)
  assert.equal((await product.dispatch('client-enroll', enrollment)).token, undefined, 'the credential is shown once')
  const listed = await product.dispatch('clients-list', { instanceId: 'personal' })
  assert.equal(listed[0].id, issued.client.id)
  assert.equal(JSON.stringify(listed).includes(issued.token), false)
  const client = new RemoteProductClient()
  await client.connect({ address, instanceId: 'personal', credential: issued.token })
  assert.equal((await direct(address, issued.token, 'product/clients-list', { instanceId: 'personal' })).status, 404)
  const revoked = await product.dispatch('client-revoke', { instanceId: 'personal', commandId: 'client-revoke-1',
    clientId: issued.client.id, reason: 'The operator revoked this client.' })
  assert.equal(revoked.id, issued.client.id)
  await assert.rejects(client.call('history', { instanceId: 'personal' }), error => error.code === 'CLIENT_REVOKED')
  await assert.rejects(client.call('send', { instanceId: 'personal', commandId: 'after-revocation', text: 'No.' }),
    error => error.code === 'CLIENT_REVOKED')
})

test('conversation titles and retry identities stay with their authorized remote client', async t => {
  const { product, address } = await fixture(t)
  const instanceId = 'personal'
  const connect = async (label, capabilities) => {
    const enrollment = await product.clients.enroll({ commandId: `enroll-${label}`, label, grants: [{ instanceId, capabilities }] })
    const client = new RemoteProductClient()
    await client.connect({ address, instanceId, credential: enrollment.token })
    return { client, enrollment }
  }
  const { client, enrollment } = await connect('writer', ['read', 'command'])
  const { client: reader, enrollment: readOnly } = await connect('reader', ['read'])
  const { scope, items: [row] } = await client.call('main-conversations', { instanceId })
  const edit = { instanceId, scope, conversationId: row.conversationId, mainId: row.mainId,
    commandId: 'my-command', expectedRevision: row.revision, title: 'Private title' }
  const saved = await client.call('main-conversation-rename', edit)
  assert.equal(saved.status, 'saved')
  assert.deepEqual(await client.call('main-conversation-rename', edit), saved)
  assert.equal((await client.call('history', { instanceId })).conversation.title, edit.title)
  const second = await reader.call('main-conversations', { instanceId })
  assert.notEqual(second.scope, scope)
  assert.notEqual(second.items[0].title, edit.title)
  assert.notEqual((await product.dispatch('main-conversations', { instanceId })).items[0].title, edit.title)
  assert.equal((await direct(address, readOnly.token, 'product/main-conversation-rename', { ...edit, scope: second.scope })).status, 403)
  assert.equal(JSON.stringify(await product.clients.readProductEvents()).includes('Private title'), false)
  const create = { instanceId, scope, commandId: 'personal-group', action: 'create', expectedRevision: 0, name: 'Private folder' }
  const created = await client.call('conversation-group', create)
  assert.equal(created.status, 'saved')
  const pin = { instanceId, scope, commandId: 'personal-pin', action: 'pin', expectedRevision: 1,
    mainId: row.mainId, conversationId: row.conversationId }
  assert.equal((await client.call('conversation-organize', pin)).status, 'saved')
  assert.equal((await client.call('main-conversations', { instanceId })).organization.placements[0].pinned, true)
  assert.equal((await direct(address, readOnly.token, 'product/conversation-group', { ...create, scope: second.scope })).status, 403)
  assert.equal((await direct(address, readOnly.token, 'product/conversation-organize', { ...pin, scope: second.scope })).status, 403)
  const marker = { ...pin, scope: second.scope, action: 'unread', through: second.organization.placements[0].through, expectedRevision: 0 }
  assert.equal((await reader.call('conversation-reading', marker)).status, 'saved')
  assert.equal((await reader.call('main-conversations', { instanceId })).organization.placements[0].unread, true)
  assert.equal((await client.call('main-conversations', { instanceId })).organization.placements[0].readingRevision, 0)
  assert.equal((await direct(address, readOnly.token, 'product/conversation-reading', { ...marker, action: 'pin' })).status, 400)
  assert.equal((await product.dispatch('main-conversations', { instanceId })).organization.revision, 0)
  assert.equal(JSON.stringify(await product.clients.readProductEvents()).includes('Private folder'), false)
  await product.clients.revoke({ commandId: 'revoke-writer', clientId: enrollment.client.id, reason: 'Finished' })
  await assert.rejects(product.dispatch('conversation-organize', pin, enrollment.client), { code: 'CLIENT_REVOKED' })
  await assert.rejects(product.dispatch('main-conversation-rename', edit, enrollment.client), { code: 'CLIENT_REVOKED' })
})
