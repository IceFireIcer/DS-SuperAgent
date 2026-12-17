import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { Engine } from './engine.ts'
  export { mainPrefix, messageKey } from './main-conversation.ts'
  export { searchConversations } from './conversation-search.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?conversation-search', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Engine, mainPrefix, messageKey, searchConversations } = await import(entry).finally(() => loader.deregister())

const instanceId = 'search-test'
const source = { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] }

async function fixture() {
  const records = new Map()
  const table = kind => {
    if (!records.has(kind)) records.set(kind, new Map())
    return records.get(kind)
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(table(kind).get(id)) },
    async insert(kind, id, value) { assert.ok(!table(kind).has(id)); table(kind).set(id, structuredClone(value)) },
    async replace(kind, id, value) {
      if (!table(kind).has(id)) return false
      table(kind).set(id, structuredClone(value))
      return true
    },
    async remove(kind, id) { return table(kind).delete(id) },
    async scan(kind, { after, limit }) {
      const ids = [...table(kind).keys()].filter(id => !after || id > after).sort()
      const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(table(kind).get(id)) }))
      return { items, cursor: ids.length > limit ? items.at(-1).id : undefined }
    },
    async list(kind, limit) { return (await tx.scan(kind, { limit })).items.map(row => row.value) },
  }
  const storage = { async transaction(id, run) { assert.equal(id, instanceId); return run(tx) } }
  const sessions = {
    mainRoute: { provider: 'mock', model: 'main' },
    run: () => assert.fail('Search must not run a model'),
    async readSessionEvents(id) {
      if (id !== 'previous') return []
      return [
        { type: 'user/message', data: { id: 'old', content: [{ type: 'text', text: 'Decision in the first generation' }] } },
        { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Decision approved' }] } } },
        { type: 'turn/end', data: { reason: { kind: 'completed' } } },
      ]
    },
  }
  const engine = new Engine(storage, instanceId, source, {}, sessions)
  const add = (conversationId, createdAt, sequence = 1) => {
    const mainId = `owner-${conversationId}`
    const prefix = mainPrefix(conversationId)
    table('main-state').set(`${prefix}main`, { instanceId, conversationId, mainId, sequence, generation: 1,
      mainSessionId: `current-${conversationId}`, routerSessionId: `router-${conversationId}` })
    table('main-conversation').set(conversationId, { mainId, conversationId, title: 'Same title',
      titleSource: 'manual', createdAt, updatedAt: createdAt })
    const message = (number, id, text, extra) => table('main-message').set(prefix + messageKey(number),
      { id, sequence: number, text, createdAt: createdAt + number, role: 'user', status: 'completed', ...extra })
    message(1, 'old', `Decision from ${conversationId}`)
    return message
  }
  const message = add('main', 40, 102)
  add('second', 30)
  add('archive', 20)
  add('deleted', 10)
  message(1, 'old', '', { inputFrom: 'previous' })
  message(2, 'reply:old', '', { role: 'main', replyFrom: { sessionId: 'previous', messageId: 'old' } })
  message(3, 'excluded', 'Decision foreign', { inputFrom: 'outside' })
  message(4, 'system-row', 'Decision rollover', { role: 'system' })
  for (let i = 5; i <= 101; i++) message(i, `row-${i}`, 'Other text')
  message(102, 'latest', 'Decision after rollover')
  table('main-session-link').set('previous', { sessionId: 'previous', mainId: 'owner-main', conversationId: 'main', current: false })
  const work = (id, mainMessageId, actorId) => {
    table('work-brief').set(id, { id, mainId: 'owner-main', instanceId, mainSessionId: 'previous', mainMessageId,
      goal: `Review decision ${id}`, createdAt: 52, authorization: { actorId, sourceInstanceId: 'desktop' } })
    table('work-receipt').set(id, { workBriefId: id, ticketId: `ticket-${id}`, status: 'accepted' })
  }
  work('check', 'old', 'owner')
  work('outside', 'excluded', 'owner')
  work('private', 'old', 'another-actor')
  const { scope } = await engine.listMainConversations({ instanceId })
  const layout = { revision: 7, view: 'grouped', pinned: [], groups: [
    { id: 'release', name: 'Release', members: ['owner-main', 'owner-archive'], manual: false, collapsed: true },
    { id: 'ungrouped', name: '', members: [], manual: false, collapsed: false },
  ], removed: [{ mainId: 'owner-archive', collection: 'archived', movedAt: 17 },
    { mainId: 'owner-deleted', collection: 'trash', movedAt: 18 }] }
  table('conversation-organization').set(scope, layout)
  const search = (changes = {}, clientId) => searchConversations(engine, { instanceId, scope, query: 'DECISION', ...changes }, clientId)
  return { search, table, engine, layout, sessions, scope, add }
}

test('the projected transcript finds the previous generation and pages by logical Main, message and work identity', async () => {
  const { search, table } = await fixture()
  const first = await search({ limit: 2 })
  assert.equal(first.revision, 7)
  assert.deepEqual(first.items.map(row => [row.kind, row.messageId, row.sequence]), [['message', 'old', 1], ['work', 'old', 1]])
  assert.equal(first.items[0].summary, 'Decision in the first generation')
  assert.equal(first.items[1].ticketId, 'ticket-check')
  assert.ok(!JSON.stringify(first).includes('previous'))
  table('main-conversation').get('second').updatedAt = 200
  const next = await search({ after: first.cursor })
  assert.deepEqual(next.items.map(row => [row.mainId, row.messageId, row.sequence]),
    [['owner-main', 'reply:old', 2], ['owner-main', 'latest', 102], ['owner-second', 'old', 1]])
  assert.equal(next.cursor, undefined)
  const located = await search({ locate: first.items[1].key })
  assert.equal(located.items[0].workItemId, 'check')
  assert.equal(located.messages[1].text, 'Decision approved')
  assert.ok(!located.messages.some(row => row.id === 'excluded' || row.role === 'system'))
  const second = await search({ locate: next.items.at(-1).key })
  assert.deepEqual(second.messages.map(row => row.text), ['Decision from second'])
  assert.equal((await search({ query: 'ticket-check', field: 'work' })).items[0].workBriefId, 'check')
  assert.deepEqual((await search({ query: 'unmatched' })).items, [])
})

test('filters separate visible, archived and trashed results, including group, date and cursor boundaries', async () => {
  const { search, layout, add } = await fixture()
  const query = { query: 'Same', field: 'title' }
  assert.deepEqual((await search(query)).items.map(row => row.conversationId), ['main', 'second'])
  const archive = { ...query, collection: 'include-archived', groupId: 'release' }
  const page = await search(archive)
  assert.deepEqual(page.items.map(row => row.collection), ['active', 'archived'])
  assert.equal((await search({ ...archive, locate: page.items[1].key })).messages[0].text, 'Decision from archive')
  assert.deepEqual((await search({ collection: 'trash' })).items.map(row => row.conversationId), ['deleted'])
  assert.deepEqual((await search({ field: 'message', from: 42, to: 142 })).items.map(row => row.messageId), ['reply:old'])
  const first = await search({ limit: 1 })
  await assert.rejects(search({ after: first.cursor, collection: 'trash' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(search({ after: first.cursor, query: 'other' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(search({ locate: page.items[1].key }), { code: 'NOT_FOUND' })
  layout.revision++
  await assert.rejects(search({ after: first.cursor }), { code: 'IDENTITY_CONFLICT' })
  for (const bad of [{ query: ' ' }, { limit: 101 }, { after: 'bad' }, { from: 3, to: 3 }, { field: 'private' }]) {
    await assert.rejects(search(bad), { code: 'INVALID_INPUT' })
  }
  for (let i = 0; i < 102; i++) add(`extra-${i}`, 200 + i)
  const many = await search({ ...query, limit: 100 })
  assert.equal(many.items.length, 100)
  assert.equal((await search({ ...query, after: many.cursor })).items.length, 4)
})

test('old links stop resolving when their session or logical Main vanishes', async () => {
  const { search, table } = await fixture()
  const page = await search()
  table('main-session-link').delete('previous')
  await assert.rejects(search({ locate: page.items[0].key }), { code: 'NOT_FOUND' })
  assert.deepEqual((await search({ field: 'work' })).items, [])
  table('main-state').delete(`${mainPrefix('second')}main`)
  await assert.rejects(search({ locate: page.items.at(-1).key }), { code: 'NOT_FOUND' })
})

test('read-only viewer scope, mid-read revocation and a revoked pagination cursor use the same authorization', async () => {
  const { engine, table, sessions, search } = await fixture()
  const client = { id: 'reader', grants: [{ instanceId, capabilities: ['read'] }] }
  table('client').set(client.id, client)
  const { scope } = await engine.listMainConversations({ instanceId }, client.id)
  await assert.rejects(search({}, client.id), { code: 'SOURCE_NOT_AUTHORIZED' })
  const page = await search({ scope, limit: 1 }, client.id)
  assert.ok(page.cursor)
  const read = sessions.readSessionEvents
  sessions.readSessionEvents = id => { client.revokedAt = 10; return read(id) }
  await assert.rejects(search({ scope, locate: page.items[0].key }, client.id), { code: 'CLIENT_REVOKED' })
  await assert.rejects(search({ scope, after: page.cursor }, client.id), { code: 'CLIENT_REVOKED' })
  await assert.rejects(search({ scope, query: 'absent' }, client.id), { code: 'CLIENT_REVOKED' })
})
