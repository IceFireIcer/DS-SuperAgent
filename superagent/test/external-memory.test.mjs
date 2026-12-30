import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { createProductHost, Engine, postgresMemorySchema } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import * as persistence from '../dist/session-persistence.js'
import { startPostgres } from './fixtures/postgres-harness.mjs'

const instanceId = 'external-memory'
const service = { id: 'notes', account: 'reader', database: 'notes', host: '127.0.0.1', port: 5432, ssl: false,
  method: 'postgres-keyword', billing: 'self-hosted-unmetered', password: async () => randomUUID() }
const other = { ...service, id: 'second', port: 5433 }
const keyword = 'fuchsia'
const requestFor = ({ id, account, destination }, conversationId = 'main') => ({
  serviceId: id, account, destination, conversationId, operation: 'query', keyword,
  transfer: true, maxBytes: 1024, maxAttempts: 2,
})

async function setup(t, services) {
  const path = () => fileURLToPath(new URL('../dist/' + randomUUID() + '.sqlite', import.meta.url))
  const databasePath = path()
  const sessions = path()
  let calls = 0
  const native = await nativeContext(fileURLToPath(new URL('../dist/', import.meta.url)), () => {
    calls++
    return textResponse('Unused.')
  }, { persistence, persistenceConfig: { databasePath: sessions } })
  const product = await createProductHost(native, { databasePath, instanceId, externalMemory: services,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  t.after(async () => {
    await product.close()
    await native.fiber.dispose()
    for (const file of [databasePath, sessions]) await rm(file, { force: true })
    assert.equal(calls, 0)
  })
  await product.dispatch('open')
  const call = (action, payload) => product.dispatch('memory-external-' + action, { instanceId, ...payload })
  const authorize = (request, commandId = randomUUID()) => call('authorize', { commandId, request })
  const run = (grant, request) => call('run', { grantId: grant.grantId, request })
  const save = (text, conversationId = 'main') => product.dispatch('memory-save', { instanceId, commandId: randomUUID(),
    scope: { kind: 'main', conversationId }, text })
  return { product, call, authorize, run, save, services: await call('services') }
}

function writeRequest(request, entry) {
  const { keyword: _keyword, ...scope } = request
  return { ...scope, operation: 'write', entryId: entry.id, revision: entry.revision }
}

test('external memory stays off for unknown methods and prices, local memory works offline', async t => {
  const { product, save, services, authorize } = await setup(t, [{ ...service, method: 'vector' }, { ...other, billing: 'unknown' }])
  assert.deepEqual(services, [])
  const entry = await save('Fuchsia public sample.')
  await assert.rejects(authorize(requestFor({ ...service, destination: 'unknown' })), { code: 'MEMORY_DENIED' })
  assert.equal((await product.dispatch('memory-side-query', { instanceId, target: { kind: 'main' }, query: keyword }))[0].id, entry.id)
  await assert.rejects(product.dispatch('memory-external-services', { instanceId }, { id: 'remote', role: 'command' }),
    { code: 'SOURCE_NOT_AUTHORIZED' })
})

function connection(t, handle) {
  const sent = []
  t.mock.method(Client.prototype, 'connect', async () => {})
  t.mock.method(Client.prototype, 'end', async () => {})
  t.mock.method(Client.prototype, 'query', async (sql, args) => {
    if (!args) return { rows: [{ account: 'reader', database: 'notes', readable: true, writable: true }] }
    sent.push(args)
    return handle(args, sent.length)
  })
  return sent
}

test('an exact grant can be claimed once, and changed fields, scope, stale writes and revoked grants send no data', async t => {
  const sent = connection(t, () => ({ rows: [] }))
  const { services, authorize, run, save, call, product } = await setup(t, [service, other])
  const request = requestFor(services[0])
  const local = await save('Sample never sent.')
  for (const changed of [{ transfer: false }, { account: 'another' }, { destination: services[1].destination }, { maxBytes: 1 },
    { projectId: 'project-unknown', workspaceId: 'workspace-missing' }, { workItemId: 'unknown' }, { summary: 'private copy' }]) {
    await assert.rejects(authorize({ ...request, ...changed }))
  }
  const write = writeRequest(request, local)
  const old = await authorize(write)
  await product.dispatch('memory-forget', { instanceId, id: local.id, commandId: 'forget', expectedRevision: local.revision })
  await assert.rejects(run(old, write))
  const grant = await authorize(request, 'once')
  await assert.rejects(run(grant, { ...request, keyword: 'unapproved' }))
  await assert.rejects(run(grant, { ...request, maxAttempts: 1 }))
  await call('revoke', { grantId: grant.grantId })
  await assert.rejects(run(await authorize(request, 'once'), request))
  assert.deepEqual(sent, [])
  const last = await authorize(request)
  const results = await Promise.allSettled([run(last, request), run(last, request)])
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1)
  assert.equal(sent.length, 1)
  assert.equal(sent[0][1], keyword)
})

test('a replacement endpoint stops retries, and revocation or an unrelated source discards late rows', async t => {
  const { services, authorize, run, call } = await setup(t, [service, other])
  const request = requestFor(services[0])
  let grant = await authorize(request)
  const sent = connection(t, async ([scope], attempt) => {
    if (attempt === 1) {
      await authorize(requestFor(services[1]))
      throw Object.assign(new Error('Connection closed.'), { code: 'ECONNRESET' })
    }
    if (attempt === 2) await call('revoke', { grantId: grant.grantId })
    return { rows: [{ scope_key: attempt === 3 ? 'other' : scope, source: 'example', revision: 1, content: 'Fuchsia card' }] }
  })
  await assert.rejects(run(grant, request), { code: 'MEMORY_DENIED' })
  assert.equal(sent.length, 1)
  grant = await authorize(request)
  await assert.rejects(run(grant, request), { code: 'MEMORY_DENIED' })
  grant = await authorize(request)
  await assert.rejects(run(grant, request), { code: 'MEMORY_DENIED' })
  assert.equal(sent.length, 3)
})

test('the byte budget covers every attempt even after a retryable service failure', async t => {
  const { services, authorize, run } = await setup(t, [service])
  const sent = connection(t, (_, attempt) => {
    if (attempt < 3) throw Object.assign(new Error('Retry.'), { code: '40001' })
    return { rows: [] }
  })
  const request = { ...requestFor(services[0]), maxBytes: 80 }
  await assert.rejects(run(await authorize(request), request))
  assert.equal(sent.length, 1)
  const approved = { ...request, maxBytes: 256 }
  assert.equal((await run(await authorize(approved), approved)).attempts, 2)
  assert.equal(sent.length, 3)
})

test('the original project, Main, active work and memory grant must still agree when retrying', async t => {
  const path = fileURLToPath(new URL('../dist/' + randomUUID() + '.sqlite', import.meta.url))
  const storage = await SqliteStorage.open(path)
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'product-desktop', actorId: 'owner', allowedActorIds: ['owner'] })
  t.after(async () => {
    await engine.shutdown()
    await storage.close()
    await rm(path, { force: true })
  })
  await engine.acquireHost()
  const workItemId = 'item'
  const workspace = { workspaceId: 'workspace-example', projectId: 'project-example' }
  await storage.transaction(instanceId, async tx => {
    await tx.insert('main-state', 'main', { instanceId, mainId: 'owner', mainSessionId: 'session', generation: 1 })
    await tx.insert('workspace-registry', workspace.workspaceId, { id: workspace.workspaceId, projectIds: [workspace.projectId], revision: 1 })
    await tx.insert('workspace-registry', workspace.projectId, { id: workspace.projectId, revision: 1 })
    await tx.insert('work-brief', 'brief', { instanceId, id: 'brief', mainId: 'owner', workspace })
    await tx.insert('work-item-ticket', workItemId, { ticketId: 'task', workBriefId: 'brief' })
    await tx.insert('work-ticket', 'task', { workItemId, workBriefId: 'brief' })
    await tx.insert('ticket', 'task', { instanceId, id: 'task', state: 'open' })
    await tx.insert('assignment', 'task', { id: 'worker', sessionId: 'running-worker', state: 'running' })
  })
  const external = engine.configureExternalMemory([service])
  const call = (action, fields) => external.dispatch('memory-external-' + action, { instanceId, ...fields })
  const selected = requestFor((await call('services'))[0])
  const request = { ...selected, ...workspace, workItemId }
  const approve = () => call('authorize', { commandId: randomUUID(), request })
  await assert.rejects(approve())
  await engine.grantProductWorkMemory({ instanceId, commandId: 'grant', workItemId, enabled: true, expectedRevision: 0 })
  await assert.rejects(call('authorize', { commandId: 'other', request: { ...selected, workItemId } }))
  const old = await approve()
  await storage.transaction(instanceId, tx => tx.replace('workspace-registry', workspace.projectId, { id: workspace.projectId, revision: 2 }))
  await assert.rejects(call('run', { grantId: old.grantId, request }))
  const sent = connection(t, async () => {
    await engine.grantProductWorkMemory({ instanceId, commandId: 'revoke', workItemId, enabled: false, expectedRevision: 1 })
    throw Object.assign(new Error('Service busy.'), { code: '40001' })
  })
  const { grantId } = await approve()
  await assert.rejects(call('run', { grantId, request }), { code: 'MEMORY_DENIED' })
  assert.equal(sent.length, 1)
})

test('two Main conversations send only their chosen keywords and approved revisions to a real PostgreSQL service', { timeout: 60000 }, async t => {
  const postgres = await startPostgres('ds-external-memory-')
  t.after(() => postgres.close())
  const { name, client } = await postgres.database()
  await client.query(postgresMemorySchema)
  const actual = { ...service, account: postgres.configuration.user, database: name, port: postgres.port, password: async () => postgres.password }
  const { services, authorize, run, save, product } = await setup(t, [actual])
  const { binding } = await product.dispatch('main-conversation-create', { instanceId })
  const main = requestFor(services[0])
  const second = { ...requestFor(services[0], binding.conversationId), keyword: 'daisy' }
  assert.equal(services[0].billing, 'self-hosted-unmetered')
  assert.equal(services[0].method, 'postgres-keyword')
  assert.deepEqual(services[0].operations, ['query', 'write'])
  const request = async action => run(await authorize(action), action)
  const firstEntry = await save('Fuchsia reference A')
  const secondEntry = await save('Daisy reference B', binding.conversationId)
  await save('Unselected sample')
  await assert.rejects(authorize(writeRequest(second, firstEntry)))
  const a = await request(writeRequest(main, firstEntry))
  const b = await request(writeRequest(second, secondEntry))
  assert.notEqual(a.scope, b.scope)
  assert.deepEqual((await client.query('SELECT content FROM public.ds_keyword_memory ORDER BY content')).rows,
    [{ content: 'Daisy reference B' }, { content: 'Fuchsia reference A' }])
  assert.deepEqual((await request(main)).items.map(row => row.content), ['Fuchsia reference A'])
  assert.deepEqual((await request(second)).items.map(row => row.content), ['Daisy reference B'])
  assert.deepEqual((await request({ ...second, keyword })).items, [])
  assert.deepEqual((await request({ ...main, keyword: 'daisy' })).items, [])
  await client.query('INSERT INTO public.ds_keyword_memory VALUES ($1, $2, $3, $4)', [a.scope, 'sample-note', 2, 'Public iris fact'])
  assert.deepEqual((await request({ ...main, keyword: 'iris' })).items, [{ source: 'sample-note', revision: 2, content: 'Public iris fact' }])
  assert.deepEqual((await request({ ...second, keyword: 'iris' })).items, [])
  await product.dispatch('memory-forget', { instanceId, commandId: 'forget', id: firstEntry.id, expectedRevision: firstEntry.revision })
  assert.deepEqual((await request(main)).items, [])
})
