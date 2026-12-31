import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ ExternalMemory }, { ProductMemory }] = await reviewSources('external-memory', 'product-memory')
const instanceId = 'personal'
const service = { id: 'documents', account: 'reader', database: 'notes', host: '127.0.0.1', port: 5432, ssl: false,
  method: 'postgres-keyword', billing: 'self-hosted-unmetered', password: async () => randomUUID() }
const request = { serviceId: service.id, account: service.account, destination: '127.0.0.1:5432/notes', conversationId: 'main',
  transfer: true, maxBytes: 1024, maxAttempts: 2 }
const query = { ...request, operation: 'query', keyword: 'fuchsia' }
const item = (source, content = 'Fuchsia') => ({ source, revision: 1, content })
const ref = (page, operation) => ({ ...request, operation, fromGrantId: page.grantId, source: page.items[0].source, revision: page.items[0].revision })

async function fixture(t) {
  const storage = memoryStorage()
  await storage.transaction(instanceId, async tx => {
    await tx.insert('main-state', 'main', { instanceId, mainId: 'a', mainSessionId: 'a1', generation: 1 })
    await tx.insert('main-state', 'main-conversation:b:main', { instanceId, mainId: 'b', conversationId: 'b', mainSessionId: 'b1', generation: 1 })
  })
  const memory = new ProductMemory(storage, instanceId)
  const second = { ...service, id: 'replacement', port: 5433 }
  const connect = () => new ExternalMemory(storage, instanceId, memory, [service, second])
  let external = connect()
  const call = (endpoint, fields) => external.dispatch('memory-external-' + endpoint, { instanceId, ...fields })
  const approve = request => call('authorize', { commandId: randomUUID(), request })
  const run = async request => call('run', { grantId: (await approve(request)).grantId, request })
  const sent = []
  const server = { deletable: true, rows: [], offline: false }
  t.mock.method(Client.prototype, 'connect', async () => {
    if (server.offline) throw Object.assign(new Error('Offline'), { code: 'ECONNREFUSED' })
  })
  t.mock.method(Client.prototype, 'end', async () => {})
  t.mock.method(Client.prototype, 'query', async (sql, args) => {
    if (!args) return { rows: [{ account: service.account, database: service.database, readable: true, writable: true, deletable: server.deletable }] }
    sent.push(args)
    if (server.reply) return server.reply(args)
    return { rows: server.rows.map(row => ({ scope_key: args[0], ...row })) }
  })
  return { memory, call, approve, run, sent, server, reopen() { external = connect() } }
}

test('partial pages retain only distinct, unambiguous sources in the current scope', async t => {
  const { run, server } = await fixture(t)
  server.rows = [item('a'), item('a'), item('b'), item('b', 'Conflicting fuchsia'), item('c'),
    { ...item('elsewhere'), scope_key: 'another-main' }, item('local:forgotten'), item('invalid', null)]
  const page = await run(query)
  assert.deepEqual(page.items, [item('a'), item('c')])
  assert.equal(page.partial, true)
  assert.equal(page.cursor, undefined)
})

test('only the active result can authorize its next page, and an ancestor revocation invalidates late reads', async t => {
  const { run, approve, call, server, sent, reopen } = await fixture(t)
  server.rows = Array.from('abcdefghi', letter => item(letter))
  const page = await run(query)
  assert.equal(page.items.length, 8)
  assert.ok(page.cursor)
  reopen()
  const more = { ...query, after: page.cursor }
  for (const fields of [{ conversationId: 'b' }, { keyword: 'another' }, { after: 'forged' }]) {
    await assert.rejects(approve({ ...more, ...fields }), { code: 'MEMORY_DENIED' })
  }
  server.rows = [item('i')]
  const last = await run(more)
  assert.deepEqual(sent[1].slice(1), ['fuchsia', 'h'])
  assert.deepEqual(last.items, [item('i')])
  await assert.rejects(approve(more), { code: 'MEMORY_DENIED' })
  const original = ref(last, 'read')
  server.reply = async ([scope_key]) => {
    await call('revoke', { grantId: page.grantId })
    return { rows: [{ scope_key, ...item('i') }] }
  }
  await assert.rejects(run(original), { code: 'MEMORY_DENIED' })
  assert.equal(sent.length, 3)
})

test('a new endpoint or scope cannot reuse a former reference, and offline reads leave local memory available', async t => {
  const { memory, run, approve, server, sent } = await fixture(t)
  const local = await memory.save({ commandId: 'remember', scope: { kind: 'main' }, text: 'Local fuchsia' })
  server.rows = [item('fuchsia')]
  const page = await run(query)
  const read = ref(page, 'read')
  await assert.rejects(approve({ ...read, conversationId: 'b' }), { code: 'MEMORY_DENIED' })
  await assert.rejects(approve({ ...read, revision: 2 }), { code: 'MEMORY_DENIED' })
  const verified = await run(read)
  assert.deepEqual(verified.items, [item('fuchsia')])
  server.offline = true
  await assert.rejects(run({ ...query, serviceId: 'replacement', destination: '127.0.0.1:5433/notes' }), { code: 'UNAVAILABLE' })
  server.offline = false
  await assert.rejects(approve(ref(verified, 'read')), { code: 'MEMORY_DENIED' })
  assert.equal((await memory.sideSearch({ kind: 'main' }, 'fuchsia'))[0].id, local.id)
  assert.deepEqual(await memory.sideSearch({ kind: 'main', conversationId: 'b' }, 'fuchsia'), [])
  assert.equal(sent.length, 2)
})

for (const outcome of ['unsupported', 'confirmed', 'unknown']) {
  test('deletion (' + outcome + ') invalidates old pages and keeps the actual receipt across restart', async t => {
    const { call, approve, run, sent, server, reopen } = await fixture(t)
    server.rows = [item('a')]
    const page = await run(query)
    const deletion = ref(page, 'delete')
    const { grantId } = await approve(deletion)
    server.deletable = outcome !== 'unsupported'
    server.reply = async ([scope_key, source, revision]) => {
      if (outcome === 'unknown') throw Object.assign(new Error('Receipt lost.'), { code: 'ECONNRESET' })
      return { rows: [{ scope_key, source, revision }] }
    }
    const result = await call('run', { grantId, request: deletion })
    assert.equal(result.localInvalidated, true)
    assert.equal(result.remoteDeletion, outcome)
    assert.equal(sent.length, outcome === 'unsupported' ? 1 : 2)
    assert.ok(!sent[1]?.includes('Fuchsia'))
    reopen()
    const receipt = await call('receipt', { grantId })
    assert.equal(receipt.remoteDeletion, outcome)
    assert.equal(receipt.localInvalidated, true)
    assert.equal(receipt.attempts, outcome === 'unsupported' ? 0 : 1)
    await assert.rejects(call('run', { grantId, request: deletion }), { code: 'MEMORY_DENIED' })
    await assert.rejects(approve(ref(page, 'read')), { code: 'MEMORY_DENIED' })
    server.reply = undefined
    assert.deepEqual((await run(query)).items, [])
    server.rows = [{ ...item('a'), revision: 2 }]
    assert.equal((await run(query)).items[0].revision, 2)
  })
}
