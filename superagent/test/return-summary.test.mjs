import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export * from './return-summary.ts'
  export { ClientAccess } from './client-access.ts'
  export { CoreError } from './model.ts'
  export { readCollaborationOverview } from './collaboration-overview.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?return-summary', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { ClientAccess, CoreError, readCollaborationOverview, readReturnSummary, markReturnSummaryRead } =
  await import(entry).finally(() => loader.deregister())

const address = { instanceId: 'personal', conversationId: 'here', scope: 'all' }
const source = { actorId: 'owner', sourceInstanceId: 'desktop' }
const epoch = Date.parse('2026-12-17T05:30:00Z')
const kinds = page => page.items.map(item => item.kind)
const sequence = n => String(n).padStart(12, '0')
const code = expected => error => error.code === expected

function fixture(saved) {
  const tables = saved ? JSON.parse(saved) : {}
  const clock = { at: epoch }
  function put(kind, id, value) {
    tables[kind] ??= {}
    tables[kind][id] = value
    return value
  }
  const tx = {
    instanceId: address.instanceId,
    async get(kind, id) { return structuredClone(tables[kind]?.[id]) },
    async scan(kind, { after, limit }) {
      assert.ok(limit > 0 && limit <= 100)
      const keys = Object.keys(tables[kind] ?? {}).filter(id => !after || id > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(tables[kind][id]) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
    async insert(kind, id, value) {
      assert.equal(tables[kind]?.[id], undefined)
      put(kind, id, structuredClone(value))
    },
    async replace(kind, id, value) {
      if (tables[kind]?.[id] === undefined) return false
      put(kind, id, structuredClone(value))
      return true
    },
  }
  const storage = {
    async transaction(id, run) {
      assert.equal(id, address.instanceId)
      const previous = structuredClone(tables)
      try { return await run(tx) }
      catch (error) {
        for (const name of Object.keys(tables)) delete tables[name]
        Object.assign(tables, previous)
        throw error
      }
    },
    async reconnect() { return { transaction: storage.transaction, async close() {} } },
  }
  if (!saved) {
    for (const id of ['desktop', 'tablet']) put('client', id, { grants: [{ instanceId: address.instanceId, capabilities: ['read'] }] })
  }
  const options = { ...source, storage, clientId: 'desktop', userId: 'person', now: () => clock.at,
    canReadTicket: trigger => trigger.source.actorId === source.actorId,
    async conversationIn(transaction, id) {
      const index = await transaction.get('main-conversation', id)
      return { index, binding: { instanceId: transaction.instanceId, conversationId: id, mainId: index.mainId } }
    }, deliveries: { async list() { return [] } } }
  const events = new ClientAccess(storage, address.instanceId, options.now)
  function work(id = 'a', conversationId = 'here', projectId = 'project') {
    const instanceId = address.instanceId
    const mainId = `main-${conversationId}`
    const ticketId = `ticket-${id}`
    const sourceEventId = `source-${id}`
    put('main-conversation', conversationId, { conversationId, mainId, projectId, title: `Chat ${conversationId}`, updatedAt: 1 })
    const brief = put('work-brief', id, { id, instanceId, mainId, sourceEventId, createdAt: 1, goal: `Check ${id}`,
      authorization: { kind: 'authorized-main-actor', ...source }, workspace: { instanceId, projectId } })
    put('work-ticket', ticketId, { workBriefId: id, ticketId })
    put('work-receipt', id, { workBriefId: id, ticketId, status: 'accepted', createdAt: 1 })
    const ticket = put('ticket', ticketId, { instanceId, id: ticketId, triggerId: id, directionVersion: 3, state: 'open' })
    const trigger = put('trigger', id, { id, instanceId, source: { ...source }, eventId: sourceEventId })
    const assignment = put('assignment', ticketId, { id: `assignment-${id}`, ticketId, generation: 'generation-3',
      sessionId: `worker-${id}`, state: 'running', createdAt: 1 })
    const state = bucket => ({ key: `${ticketId}-${bucket}`, ticketId, kind: 'state', data: { ticketId, bucket } })
    return { id, ticketId, brief, trigger, ticket, assignment, state }
  }
  const read = (request = {}, override = {}) => readReturnSummary({ ...address, ...request }, { ...options, ...override })
  const mark = (page, commandId, items = page.items, override = {}) => markReturnSummaryRead({ ...address,
    conversationId: page.conversationId, scope: page.scope, snapshot: page.snapshot, commandId,
    receipts: items.map(item => item.receipt) }, { ...options, ...override })
  return { put, tables, tx, clock, storage, events, work, read, mark, options, save: () => JSON.stringify(tables) }
}

test('a frozen visit survives new commits and another device reading ahead, with sparse progress after reopening', async () => {
  const first = fixture()
  const { state } = first.work()
  await first.events.record(['pending', 'running', 'blocked', 'stopped'].map(state))
  const tablet = { clientId: 'tablet' }
  const page = await first.read({ limit: 2 })
  const other = await first.read({ limit: 2 }, tablet)
  const later = await first.read({ limit: 2, snapshot: other.snapshot, after: other.cursor }, tablet)
  assert.deepEqual(kinds(later), ['blocked', 'stopped'])
  await first.mark(later, 'other-page', later.items, tablet)
  first.clock.at += 500
  const late = first.work('late', 'new-chat').state('ended')
  late.data.createdAt = 1
  await first.events.record([late, state('running')])
  const next = await first.read({ snapshot: page.snapshot, after: page.cursor })
  assert.deepEqual(kinds(page).concat(kinds(next)), ['pending', 'running', 'blocked', 'stopped'])
  assert.equal(next.position, 4)
  assert.equal(next.hasNewer, true)
  assert.equal(next.cursor, undefined)
  assert.equal(next.syncedAt, page.syncedAt)
  assert.ok(next.items.every(item => item.read))
  assert.deepEqual(kinds(await first.read({ snapshot: page.snapshot })), ['pending', 'running', 'blocked', 'stopped'])
  const reopened = fixture(first.save())
  const missed = await reopened.read()
  assert.deepEqual(kinds(missed), ['pending', 'running', 'ended'])
  assert.equal(missed.items.at(-1).at, epoch + 500)
  await reopened.mark(missed, 'ends', [missed.items[2], missed.items[0]])
  assert.deepEqual(kinds(await reopened.read({}, tablet)), ['running'])
  await reopened.mark(missed, 'middle', [missed.items[1]])
  assert.deepEqual(kinds(await reopened.read()), [])
  const history = await reopened.read({ filter: 'all' })
  assert.equal(new Set(history.items.map(item => item.id)).size, 5)
  assert.ok(history.items.every(item => item.read))
})

test('the board reader identity merges ahead-of-page reads across authorized grants while receipts stay grant-bound', async () => {
  const { events, work, read, mark } = fixture()
  const { state } = work()
  await events.record([state('pending'), state('running')])
  const desktop = { userId: undefined, personal: { userId: 'board-owner' } }
  const tablet = { ...desktop, clientId: 'tablet' }
  const page = await read({}, desktop)
  await assert.rejects(mark(page, 'wrong-grant', page.items, tablet), code('RETURN_SCOPE_CHANGED'))
  await mark(page, 'last', [page.items.at(-1)], desktop)
  assert.deepEqual(kinds(await read({}, tablet)), ['pending'])
  assert.deepEqual(kinds(await read({}, { ...tablet, personal: { userId: 'distinct-user' } })), ['pending', 'running'])
})

test('calendar day, rolling day and visit filters share the original clock and leave unseen positions intact', async () => {
  const { clock, work, events, read, mark } = fixture()
  const { state } = work()
  for (const [bucket, hours] of [['pending', 25], ['running', 24], ['blocked', 1], ['stopped', 0]]) {
    clock.at = epoch - hours * 3600_000
    await events.record([state(bucket)])
  }
  const visit = await read({ timeZone: 'America/New_York', limit: 1 })
  const { snapshot } = visit
  clock.at += 2 * 86_400_000
  const today = await read({ snapshot, filter: 'today' })
  assert.deepEqual(kinds(today), ['stopped'])
  assert.deepEqual(kinds(await read({ snapshot, filter: '24h' })), ['running', 'blocked', 'stopped'])
  assert.deepEqual(kinds(await read({ snapshot, filter: 'all' })), ['pending', 'running', 'blocked', 'stopped'])
  await assert.rejects(read({ snapshot, after: visit.cursor, filter: '24h' }), code('RETURN_SCOPE_CHANGED'))
  await assert.rejects(read({ snapshot, timeZone: 'UTC' }), code('INVALID_INPUT'))
  await assert.rejects(read({ timeZone: 'not/a/zone' }), code('INVALID_INPUT'))
  await assert.rejects(read({ after: visit.cursor }), code('INVALID_INPUT'))
  await assert.rejects(read({ limit: 21 }), code('INVALID_INPUT'))
  await assert.rejects(read({ filter: 'week' }), code('INVALID_INPUT'))
  assert.equal((await read()).items.length, 4)
  await mark(today, 'today')
  assert.deepEqual(kinds(await read()), ['pending', 'running', 'blocked'])
  assert.equal((await read({ snapshot })).items.at(-1).read, true)
})

test('actual supervision history is projected once, with old worker results and outstanding decisions independent of reading', async () => {
  const { work, put, tables, events, read, mark, options } = fixture()
  const { ticketId, assignment, ticket } = work()
  const old = { id: 'old', ticketId, generation: 'g1', sessionId: 'old-session', state: 'ended' }
  put('assignment-history', `${JSON.stringify(['assignment-history', ticketId])}:old`, old)
  const report = put('report-history', `${JSON.stringify(['report-history', ticketId])}:previous`,
    { id: 'previous', kind: 'ready', ticketId, assignmentId: old.id, sessionId: old.sessionId, directionVersion: 1,
      result: 'Earlier result', evidence: 'private-evidence', createdAt: 1 })
  const question = put('attention', 'q', { instanceId: address.instanceId, id: 'q', ticketId, sequence: 3, status: 'waiting',
    directionVersion: 3, assignmentId: assignment.id, sessionId: assignment.sessionId, question: 'Release?',
    destination: { ...source }, options: ['private-option'], createdAt: 3 })
  ticket.constraint = { kind: 'waiting-human', attentionId: question.id }
  const engine = { async getSupervision() { return { items: [{ ticketId, bucket: 'needsHuman', state: 'open',
    lifecycle: 'waiting', nextAction: 'answer', attentionHistory: [question], reportHistory: [report] }] } } }
  const cold = await read()
  assert.equal(cold.position, 0)
  assert.equal((await readCollaborationOverview(address, options)).counts.questions, 1)
  await events.reconcile(engine)
  assert.deepEqual(kinds(await events.readEvents()), ['state', 'attention', 'result'])
  const frozen = await read({ filter: 'all', snapshot: cold.snapshot })
  assert.deepEqual(frozen.items, [])
  assert.equal(frozen.hasNewer, true)
  assert.deepEqual(kinds(await read({ filter: 'all' })), ['question', 'result'])
  await events.recordProductSnapshot({ messages: [], works: [{ brief: { workItemId: 'a' }, status: 'waiting',
    receipt: { status: 'accepted' }, control: { ticketId, attention: { id: 'q', version: 3, status: 'waiting' } } }] }, { items: [] })
  await events.reconcile(engine)
  const page = await read()
  assert.deepEqual(kinds(page), ['question', 'result'])
  assert.equal(page.items[1].detail, 'Earlier result')
  assert.doesNotMatch(JSON.stringify(page), /old-session|private-|assignmentId|sessionId/u)
  await mark(page, 'read-both')
  assert.deepEqual(kinds(await read()), [])
  assert.equal((await readCollaborationOverview(address, options)).counts.questions, 1)
  assert.equal(tables.attention.q.status, 'waiting')
  assert.equal(tables['work-review'], undefined)
  Object.assign(question, { status: 'answered', answerText: 'private-answer', answeredAt: 9 })
  await events.reconcile(engine)
  assert.deepEqual(kinds(await read()), ['answered'])
  assert.doesNotMatch(JSON.stringify(await read({ filter: 'all' })), /private-answer/u)
  old.sessionId = 'wrong-session'
  assert.deepEqual(kinds(await read({ filter: 'all' })), ['question', 'answered'])
})

test('project, grant, trusted identity and original work authorization are checked on reads and receipts', async () => {
  const { work, read, mark, tables, events, options } = fixture()
  const a = work()
  const sibling = work('sibling', 'sibling')
  const other = work('other', 'other', 'other-project')
  const denied = work('private', 'hidden')
  denied.trigger.source.actorId = 'someone-else'
  const wrong = work('unrelated')
  wrong.brief.sourceEventId = 'foreign'
  await events.record([a, sibling, other, denied, wrong].map(item => item.state('running')))
  const page = await read({ scope: 'project' })
  assert.deepEqual(page.items.map(item => item.work.workItemId), ['a', 'sibling'])
  assert.doesNotMatch(JSON.stringify(page), /private|unrelated|other-project/u)
  await mark(page, 'same-scope')
  assert.deepEqual(kinds(await read({ scope: 'project', conversationId: 'sibling' })), [])
  assert.equal((await read({ scope: 'conversation' })).items.length, 1)
  assert.equal((await read()).items.length, 3)
  assert.equal((await read({ scope: 'project' }, { userId: 'different' })).items.length, 2)
  assert.equal((await read({ scope: 'project' }, { userId: undefined })).items.length, 2)
  await assert.rejects(read({ userId: 'person' }), code('INVALID_INPUT'))
  await assert.rejects(read({ snapshot: page.snapshot }), code('RETURN_SCOPE_CHANGED'))
  await assert.rejects(mark(page, 'other', page.items, { clientId: 'tablet' }), code('RETURN_SCOPE_CHANGED'))
  await assert.rejects(mark(page, 'other', page.items, { userId: 'different' }), code('RETURN_SCOPE_CHANGED'))
  options.canReadTicket = () => false
  await assert.rejects(mark(page, 'same-scope'), code('RETURN_SCOPE_CHANGED'))
  tables.client.desktop.grants[0].capabilities = []
  await assert.rejects(read(), code('INSTANCE_NOT_AUTHORIZED'))
  tables.client.desktop.revokedAt = 10
  await assert.rejects(mark(page, 'same-scope'), code('CLIENT_REVOKED'))
})

test('untrusted receipts fail atomically and a lost acknowledgement reuses its command after reconnect', async () => {
  const { work, events, read, mark, storage, options } = fixture()
  const { state } = work()
  await events.record([state('pending'), state('running')])
  const page = await read()
  const [a, b] = page.items
  await assert.rejects(mark(page, 'bad', [a, { receipt: `${b.receipt}x` }]), code('RETURN_SCOPE_CHANGED'))
  await assert.rejects(mark(page, 'empty', []), code('INVALID_INPUT'))
  await assert.rejects(mark(page, 'duplicate', [b, b]), code('INVALID_INPUT'))
  assert.equal((await read()).startRevision, 0)
  let losses = 0
  const unstable = { ...storage, async transaction(id, run) {
    await storage.transaction(id, run)
    losses++
    throw new CoreError('COMMIT_UNKNOWN', 'Lost acknowledgement')
  } }
  const saved = await mark(page, 'recover', [b], { storage: unstable })
  assert.equal(losses, 1)
  assert.equal(saved.revision, 1)
  assert.deepEqual(await mark(page, 'recover', [b]), saved)
  await assert.rejects(mark(page, 'recover', [a]), code('COMMAND_CONFLICT'))
  assert.equal((await mark(page, 'another-read', [b])).revision, 1)
  assert.deepEqual(kinds(await read()), ['pending'])
  await assert.rejects(markReturnSummaryRead({ ...address, commandId: 'spoof', snapshot: page.snapshot,
    receipts: [a.receipt], userId: 'spoof' }, options), code('INVALID_INPUT'))
})

test('a journal hole halts paging, a repaired prefix is resumable and empty sparse pages have a bounded continuation', async () => {
  const { work, events, tables, read, mark } = fixture()
  const { state } = work()
  const filler = Array.from({ length: 300 }, (_, i) => ({ key: `noise-${i}`, kind: 'main', data: { hidden: true } }))
  await events.record([state('pending'), state('running'), ...filler, state('ended')])
  const second = tables['client-event'][sequence(2)]
  delete tables['client-event'][sequence(2)]
  const first = await read()
  assert.deepEqual(kinds(first), ['pending'])
  assert.equal(first.gap, true)
  const { snapshot } = first
  await mark(first, 'prefix')
  tables['client-event'][sequence(2)] = second
  const repaired = await read({ snapshot, after: first.cursor, limit: 1 })
  assert.deepEqual(kinds(repaired), ['running'])
  const empty = await read({ snapshot, after: repaired.cursor })
  assert.equal(empty.gap, false)
  assert.deepEqual(empty.items, [])
  assert.ok(empty.cursor)
  const last = await read({ snapshot, after: empty.cursor })
  assert.deepEqual(kinds(last), ['ended'])
  await mark(last, 'tail')
  assert.deepEqual(kinds(await read()), ['running'])
})
