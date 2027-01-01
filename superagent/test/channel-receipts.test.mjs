import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: [fileURLToPath(new URL('../src/product-connectors/index.ts', import.meta.url))],
  platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?channel-receipts', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { ProductConnectors, connectorFields, isConnectorRead } = await import(entry).finally(() => loader.deregister())

const instanceId = 'receipt-fixture'
const scope = { role: 'main' }
const viewer = { id: 'reader', createdAt: 5, grants: [{ instanceId, capabilities: ['read'] }] }
const github = { sourceInstanceId: 'github:fixture/project', actorId: 'requester', threadId: 'github:fixture/project#7', eventId: 'issue:7' }
const feishu = { sourceInstanceId: 'feishu:tenant:room:app:app', actorId: 'requester', threadId: 'room', eventId: 'message:fixture' }
const im = { sourceInstanceId: 'im:paired', actorId: 'owner', threadId: 'im-thread:fixture', eventId: 'paired-event' }
const hash = value => createHash('sha256').update(value).digest('hex')
const reference = `ds-superagent-profile/vault-${hash(instanceId)}-00000000-0000-4000-8000-000000000000`

function fixture(t) {
  const data = new Map()
  const scans = []
  const writes = []
  const put = (kind, id, value) => {
    if (!data.has(kind)) data.set(kind, new Map())
    data.get(kind).set(id, value)
    return value
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(data.get(kind)?.get(id)) },
    async insert(kind, id, value) {
      assert.ok(!data.get(kind)?.has(id))
      writes.push(kind)
      put(kind, id, structuredClone(value))
    },
    async replace(kind, id, value) {
      if (!data.get(kind)?.has(id)) return false
      writes.push(kind)
      put(kind, id, structuredClone(value))
      return true
    },
    async scan(kind, { after, limit }) {
      assert.ok(limit <= 100)
      scans.push(kind)
      const keys = [...(data.get(kind)?.keys() ?? [])].filter(key => after === undefined || key > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(data.get(kind).get(id)) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  put('main-state', 'main', { mainId: 'main-id', instanceId })
  const current = put('client', viewer.id, structuredClone(viewer))
  const sources = { github: { owner: 'fixture', repo: 'project' }, feishu: { appId: 'app', tenantKey: 'tenant' } }
  const grant = { reference, authorizedAt: 10, expiresAt: null, method: 'oauth' }
  const state = put('product-connectors-state', 'main', { connectors: {
    github: { revision: 1, grant: { ...grant, binding: { provider: 'github', ...sources.github, access: 'public' } } },
    feishu: { clientId: 'app', clientSecretReference: reference, revision: 3,
      grant: { ...grant, binding: { provider: 'feishu', ...sources.feishu } } },
  }, accounts: [{ id: 'box', revision: 3, email: 'box@fixture.invalid', reference }, { id: 'other', revision: 1, reference }], rules: [] })
  const flags = { paired: true, available: true, sent: 0, fail: false }
  const connectors = new ProductConnectors({ instanceId, sources,
    storage: { transaction(id, op) { assert.equal(id, instanceId); return op(tx) } },
    records: {
      async readRecord(id) { if (id === reference && flags.available) return { kind: 'api-key', key: 'fixture' } },
      async modifyRecord() { assert.fail('unexpected credential write') }, async deleteRecord() { assert.fail('unexpected removal') },
    },
    mailbox: {
      async read() { return [{ from: 'author@fixture.invalid', replyTo: 'to@fixture.invalid', subject: 'Private subject',
        messageId: '<letter@fixture.invalid>', preview: 'Private preview' }] },
      async reply() { flags.sent++; if (flags.fail) throw new Error('private server error') },
    },
    receiptAccess: { actorId: 'owner', sources: [
      { kind: 'github', sourceInstanceId: github.sourceInstanceId, actorId: 'bot', allowedActorIds: ['bot', 'requester'],
        allowedThreadPrefixes: [`${github.sourceInstanceId}#`] },
      { kind: 'feishu', sourceInstanceId: feishu.sourceInstanceId, actorId: 'bot', allowedActorIds: ['bot', 'requester'], allowedThreadIds: ['room'] },
    ], authorizeIm: async (transaction, threadId, eventId) => flags.paired && transaction === tx && threadId === im.threadId && eventId === im.eventId },
  })
  t.after(() => connectors.close())
  const call = (endpoint, request, client) => connectors.dispatch(endpoint, { instanceId, scope, ...request }, client)
  const read = (request, client) => call('channel-receipts', request, client)
  function effect(id, destination, status = 'sent') {
    const record = { id, effectId: `effect-${id}`, effectGeneration: 'generation', destination, text: 'private delivery', createdAt: 20 }
    const key = JSON.stringify([record.effectId, record.effectGeneration])
    put('effect-receipt', key, { id: record.effectId, generation: record.effectGeneration,
      state: status === 'sent' ? 'done' : 'unknown', delivery: status, reason: 'private diagnostic' })
    return record
  }
  function delivery(id, destination, status) {
    const ticketId = `ticket-${id}`
    const triggerId = `trigger-${id}`
    put('ticket', ticketId, { id: ticketId, instanceId, triggerId })
    put('trigger', triggerId, { id: triggerId, instanceId, source: { sourceInstanceId: destination.sourceInstanceId, actorId: destination.actorId },
      threadId: destination.threadId, eventId: destination.eventId })
    return put('delivery', id, { ...effect(id, destination, status), instanceId, ticketId, purpose: 'result', basis: { kind: 'ready-report' } })
  }
  function reply(id, destination) {
    const handoff = put('main-source-handoff', id, { id, instanceId, mainId: 'main-id', state: 'presented', sourceEventId: `source-${id}`,
      nativeVersion: { order: 'opaque', value: '1' }, authorId: destination.actorId, sourceInstanceId: destination.sourceInstanceId,
      threadId: destination.threadId, objectId: destination.eventId })
    const replyId = `main-source-reply:${id}`
    return put('main-source-reply', replyId, { ...effect(replyId, destination), handoffId: id, sourceEventId: handoff.sourceEventId,
      nativeVersion: handoff.nativeVersion, mainId: handoff.mainId })
  }
  return { read, call, delivery, reply, tx, put, current, flags, state, scans, writes }
}

test('the connector protocol rejects unscoped, unbounded and revoked reads before scanning', async t => {
  const { read, scans, current } = fixture(t)
  assert.equal(isConnectorRead('channel-receipts'), true)
  assert.deepEqual(connectorFields['channel-receipts'], ['instanceId', 'scope', 'channel', 'platform', 'accountId', 'after', 'limit'])
  for (const changes of [{ limit: 26 }, { limit: 0 }, { accountId: 'spoof' }, { channel: 'im', platform: 'unknown' },
    { channel: 'mailbox' }, { sourceInstanceId: 'forged' }, { action: 'send' }, { after: 'private key' }]) {
    await assert.rejects(read({ channel: 'github', ...changes }), { code: 'INVALID_INPUT' })
  }
  for (const request of [{ instanceId: 'other' }, { scope: { role: 'worker' } }, { scope: { role: 'main', workItemId: 'other' } }]) {
    await assert.rejects(read({ channel: 'github', ...request }, viewer), { code: 'SOURCE_NOT_AUTHORIZED' })
  }
  current.revokedAt = 6
  await assert.rejects(read({ channel: 'github' }, viewer), { code: 'CLIENT_REVOKED' })
  assert.deepEqual(scans, [])
})

test('GitHub uses current destinations, grants, policy, generation and client-bound opaque paging', async t => {
  const { read, delivery, tx, put, state, current, flags, writes } = fixture(t)
  delivery('private-A', github)
  delivery('private-B', github, 'unknown')
  delivery('private-C', { ...github, actorId: 'unapproved' })
  delivery('private-D', { ...github, eventId: 'issue:99' })
  delivery('private-E', github).createdAt = 9
  delivery('private-F', github).effectGeneration = 'old'
  delivery('private-G', github).instanceId = 'other'
  delivery('private-H', github).ticketId = 'unrelated'
  put('delivery-history', 'private-redirect', { ...github })
  const first = await read({ channel: 'github', limit: 1 }, viewer)
  assert.equal(first.items.length, 1)
  assert.equal(first.items[0].state, 'sent')
  assert.equal(first.items[0].confirmedAt, undefined)
  assert.ok(first.cursor)
  assert.doesNotMatch(JSON.stringify(first), /private|requester|fixture\/project|effect-|generation|ticket-/u)
  const next = { channel: 'github', after: first.cursor, limit: 1 }
  const second = await read(next, viewer)
  assert.deepEqual(second.items.map(row => row.state), ['unknown'])
  assert.equal(second.cursor, undefined)
  assert.notEqual(second.items[0].id, first.items[0].id)
  await assert.rejects(read(next), { code: 'INVALID_INPUT' })
  await assert.rejects(read({ ...next, channel: 'feishu' }, viewer), { code: 'INVALID_INPUT' })
  state.connectors.github.revision++
  await assert.rejects(read(next, viewer), { code: 'INVALID_INPUT' })
  put('policy-state', JSON.stringify(['policy-state', github.sourceInstanceId]), { configuration: { allowedRequesterIds: [] } })
  assert.deepEqual((await read({ channel: 'github' }, viewer)).items, [])
  flags.available = false
  await assert.rejects(read({ channel: 'github' }, viewer), { code: 'RESOURCE_UNAVAILABLE' })
  flags.available = true
  const scan = tx.scan
  tx.scan = async (...args) => { current.revokedAt = 11; return scan(...args) }
  await assert.rejects(read({ channel: 'github' }, viewer), { code: 'CLIENT_REVOKED' })
  state.connectors.github.grant.binding.repo = 'other'
  await assert.rejects(read({ channel: 'github' }), { code: 'GRANT_DENIED' })
  assert.deepEqual(writes, [])
})

test('Feishu checks the configured thread and exact platform receipt and includes ticketless Main replies', async t => {
  const { read, delivery, reply, put, state } = fixture(t)
  const row = reply('private-source', feishu)
  const key = JSON.stringify([row.effectId, row.effectGeneration])
  const receipt = put('channel-cursor', JSON.stringify(['feishu-delivery-receipt', feishu.sourceInstanceId, row.id, key]), {
    sourceInstanceId: feishu.sourceInstanceId, deliveryId: row.id, idempotencyKey: key, messageId: 'private-native', recordedAt: 42 })
  delivery('private-delivery', feishu)
  delivery('elsewhere', { ...feishu, threadId: 'elsewhere' })
  reply('old', feishu).mainId = 'other'
  const result = await read({ channel: 'feishu' }, viewer)
  assert.deepEqual(result.items.map(item => [item.kind, item.confirmedAt]), [['main-reply', 42], ['result', undefined]])
  assert.doesNotMatch(JSON.stringify(result), /room|private|requester|tenant/u)
  receipt.idempotencyKey = 'other'
  assert.equal((await read({ channel: 'feishu' })).items[0].confirmedAt, undefined)
  state.connectors.feishu.grant.expiresAt = 1
  await assert.rejects(read({ channel: 'feishu' }), { code: 'RESOURCE_UNAVAILABLE' })
})

test('IM requires the current live pair, account, platform and original audience across both delivery paths', async t => {
  const { read, delivery, reply, put, flags } = fixture(t)
  const pair = { senderId: 'private-sender', conversationId: 'private-chat', pairId: 'pair-1' }
  const account = put('product-im-account', 'telegram', { accountId: 'private-account', pair: { ...pair } })
  const route = put('im-main-address', im.eventId, { threadId: im.threadId,
    address: { ...pair, messageId: 'private-message', platform: 'telegram', accountId: account.accountId } })
  reply('direct', im)
  delivery('response', im)
  const request = { channel: 'im', platform: 'telegram' }
  const first = await read({ ...request, limit: 1 }, viewer)
  assert.equal(first.items[0].kind, 'main-reply')
  assert.doesNotMatch(JSON.stringify(first), /private|pair-1|im-thread/u)
  assert.equal((await read({ ...request, after: first.cursor }, viewer)).items[0].kind, 'result')
  flags.paired = false
  assert.deepEqual((await read(request)).items, [])
  flags.paired = true
  route.address.platform = 'slack'
  assert.deepEqual((await read(request)).items, [])
  route.address.platform = 'telegram'
  account.pair.pairId = 'pair-2'
  await assert.rejects(read({ ...request, after: first.cursor }, viewer), { code: 'INVALID_INPUT' })
  assert.deepEqual((await read(request)).items, [])
  account.removing = true
  await assert.rejects(read(request), { code: 'RESOURCE_UNAVAILABLE' })
})

test('IM receipt reads isolate multiple accounts and require the group initiator and bound Main', async t => {
  const { read, delivery, reply, put } = fixture(t)
  const group = { senderId: 'approver', conversationId: 'group', pairId: 'group-pair', chatType: 'group' }
  const origin = { ...im, actorId: 'member' }
  const direct = { senderId: 'member', conversationId: 'dm', pairId: 'dm-pair' }
  put('product-im-account', 'telegram', { accountId: 'one', pairs: [direct] })
  put('product-im-account', 'telegram:two', { accountId: 'two', pairs: [direct, group] })
  put('im-main-address', im.eventId, { threadId: im.threadId, address: { ...group, senderId: 'member', messageId: 'original',
    platform: 'telegram', accountId: 'two' } })
  delivery('own', origin)
  delivery('different-actor', { ...origin, actorId: 'approver' })
  const first = reply('chat', origin)
  first.mainId = 'group-main'
  put('main-source-handoff', 'chat', { id: 'chat', instanceId, sourceEventId: first.sourceEventId, authorId: origin.actorId,
    objectId: im.eventId, threadId: im.threadId, sourceInstanceId: im.sourceInstanceId, state: 'presented', nativeVersion: first.nativeVersion,
    mainId: first.mainId, imDestination: { mainId: first.mainId, conversationId: 'group-chat' } })
  put('main-state', 'main-conversation:group-chat:main', { mainId: first.mainId, instanceId })
  const request = { channel: 'im', platform: 'telegram' }
  await assert.rejects(read(request), { code: 'RESOURCE_UNAVAILABLE' })
  assert.deepEqual((await read({ ...request, accountId: 'one' })).items, [])
  const result = await read({ ...request, accountId: 'two' })
  assert.deepEqual(result.items.map(row => row.kind), ['main-reply', 'result'])
})

test('only the Host sees phone messages tied to a current command-enabled pairing and matching Main command', async t => {
  const { read, put } = fixture(t)
  const phone = { deviceId: 'device', command: true, pairedAt: 100 }
  put('phone-link-settings', 'link', { on: true, phones: [phone] })
  for (const sequence of [1, 2, 3]) {
    const messageId = `private-input-${sequence}`
    put('main-message', String(sequence).padStart(16, '0'), { id: messageId, sequence, role: 'user',
      source: { kind: 'client', clientId: 'phone:device' }, text: 'private text', createdAt: sequence * 60 })
    put('main-message-command', messageId, { commandKey: messageId })
    put('main-command', messageId, { messageId, clientId: sequence === 3 ? 'other' : 'phone:device', userSequence: sequence })
  }
  await assert.rejects(read({ channel: 'phone' }, viewer), { code: 'SOURCE_NOT_AUTHORIZED' })
  const result = await read({ channel: 'phone' })
  assert.deepEqual(result.items.map(row => [row.kind, row.state, row.createdAt]), [['phone-input', 'received', 120]])
  assert.doesNotMatch(JSON.stringify(result), /device|private/u)
  phone.pairedAt = 130
  assert.deepEqual((await read({ channel: 'phone' })).items, [])
  phone.command = false
  phone.pairedAt = 0
  assert.deepEqual((await read({ channel: 'phone' })).items, [])
})

test('mailbox sends retain idempotency and project only the matching account revision, including ambiguous outcomes', async t => {
  const { call, read, put, flags, state, writes } = fixture(t)
  const target = { channel: 'mailbox', accountId: 'box' }
  put('product-mailbox-reply', 'private-legacy', { fingerprint: 'private', status: 'sent' })
  const inbox = async () => (await call('mailbox-reply', { action: 'inbox', accountId: 'box' })).items[0].key
  const send = { action: 'send', accountId: 'box', messageKey: await inbox(), commandId: 'private-command-1', text: 'private body' }
  await call('mailbox-reply', send)
  await call('mailbox-reply', send)
  assert.equal(flags.sent, 1)
  flags.fail = true
  const uncertain = { ...send, messageKey: await inbox(), commandId: 'private-command-2' }
  await assert.rejects(call('mailbox-reply', uncertain), { code: 'MAILBOX_REPLY_UNKNOWN' })
  await assert.rejects(call('mailbox-reply', uncertain), { code: 'MAILBOX_REPLY_UNKNOWN' })
  assert.equal(flags.sent, 2)
  const result = await read(target, viewer)
  assert.deepEqual(result.items.map(row => row.state), ['sent', 'unknown'])
  assert.ok(result.items[0].confirmedAt >= result.items[0].createdAt)
  assert.equal(result.items[1].confirmedAt, undefined)
  assert.doesNotMatch(JSON.stringify(result), /private|fixture.invalid|fingerprint|@/iu)
  assert.deepEqual((await read({ ...target, accountId: 'other' }, viewer)).items, [])
  state.accounts[0].revision++
  assert.deepEqual((await read(target)).items, [])
  state.accounts.shift()
  await assert.rejects(read(target), { code: 'MAILBOX_NOT_FOUND' })
  assert.deepEqual(writes, Array(3).fill('product-mailbox-reply'))
})

test('sparse pages bound storage scans and continue without disclosing raw storage keys', async t => {
  const { read, put, scans } = fixture(t)
  for (let i = 0; i < 264; i++) put('product-mailbox-reply', `hidden-${i}`, { status: 'unknown' })
  put('product-mailbox-reply', 'visible', { status: 'unknown', accountId: 'box', revision: 3, createdAt: 20 })
  const request = { channel: 'mailbox', accountId: 'box' }
  const page = await read(request)
  assert.equal(scans.length, 4)
  assert.deepEqual(page.items, [])
  assert.doesNotMatch(page.cursor, /hidden/u)
  const next = await read({ ...request, after: page.cursor })
  assert.equal(next.items.length, 1)
  assert.equal(next.cursor, undefined)
})
