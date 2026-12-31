import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: [fileURLToPath(new URL('../src/engine.ts', import.meta.url))],
  platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?work-board', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Engine } = await import(entry).finally(() => loader.deregister())

const instanceId = 'personal'
const actorId = 'owner'
const sourceInstanceId = 'desktop'
const authorization = { kind: 'authorized-main-actor', actorId, sourceInstanceId }
const ids = page => page.items.map(item => item.id)

function fixture() {
  const records = {}
  const put = (kind, id, value) => {
    records[kind] ??= {}
    records[kind][id] = value
    return value
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(records[kind]?.[id]) },
    async insert(kind, id, value) {
      assert.equal(records[kind]?.[id], undefined)
      put(kind, id, structuredClone(value))
    },
    async replace(kind, id, value) {
      if (records[kind]?.[id] === undefined) return false
      put(kind, id, structuredClone(value))
      return true
    },
    async scan(kind, { after, limit }) {
      assert.ok(!['assignment-history', 'session', 'status-history'].includes(kind))
      const keys = Object.keys(records[kind] ?? {}).filter(id => !after || id > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(records[kind][id]) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  const client = put('client', 'reader', { id: 'reader', grants: [{ instanceId, capabilities: ['read'] }] })
  put('client-journal', 'head', { seq: 32 })
  const storage = { transaction(id, operation) { assert.equal(id, instanceId); return operation(tx) } }
  const sessions = { mainRoute: { provider: 'mock', model: 'main' }, persistedSession: async () => undefined,
    run: () => assert.fail('Reading Work cannot run a model') }
  const engine = new Engine(storage, instanceId, { actorId, sourceInstanceId, allowedActorIds: [actorId] }, {}, sessions)
  function add(id, createdAt, conversationId = 'first', projectId = 'one') {
    const mainId = `main-${conversationId}`
    const workBriefId = `brief-${id}`
    const ticketId = `ticket-${id}`
    const sourceEventId = `event-${id}`
    const environment = { id: `lab-${projectId}`, kind: 'remote', root: 'D:\\restricted', deviceId: 'internal-device' }
    const workspace = projectId ? { instanceId, projectId, projectName: `Project ${projectId}`, environment } : undefined
    if (!records['main-conversation']?.[conversationId]) {
      put('main-conversation', conversationId, { conversationId, mainId, title: `Chat ${conversationId}`, projectId })
      put('main-state', `main-conversation:${conversationId}:main`, { instanceId, conversationId, mainId, mainSessionId: 'session', generation: 1 })
    }
    const brief = put('work-brief', workBriefId, { instanceId, id: workBriefId, mainId, createdAt, sourceEventId,
      authorization: { ...authorization }, workspace, goal: `Brief ${id}` })
    const split = put('work-split', workBriefId, { workBriefId, sourceEventId, itemIds: [id] })
    put('work-item', id, { id, sourceEventId, workBriefId, goal: `Check ${id}` })
    const link = { workBriefId, workItemId: id, ticketId }
    put('work-ticket', ticketId, { ...link })
    put('work-item-ticket', id, { ...link })
    const receipt = put('work-receipt', id, { ...link, status: 'accepted', createdAt })
    const trigger = put('trigger', id, { instanceId, id, source: { actorId, sourceInstanceId, kind: 'desktop' } })
    const ticket = put('ticket', ticketId, { instanceId, id: ticketId, state: 'open', triggerId: id, directionVersion: 1 })
    const assignment = put('assignment', ticketId, { ticketId, id: `assignment-${id}`, sessionId: `worker-${id}`,
      state: 'running', generation: `g-${id}`, environment, createdAt })
    const intent = put('intent', ticketId, { instanceId, ticketId, state: 'running', reason: 'worker-running' })
    return { ...link, brief, split, receipt, trigger, ticket, assignment, intent }
  }
  const read = (request = {}, clientId) => engine.workBoard({ instanceId, scope: 'conversation', conversationId: 'first', ...request }, clientId)
  return { add, read, records, put, tx, client }
}

test('project and conversation scopes use the original assignment, including unbound and external work', async () => {
  const { add, read, put, records } = fixture()
  add('current', 1)
  const other = add('sibling', 2, 'other')
  other.split.itemIds.push('sibling')
  const imported = add('imported', 3, 'other', 'two')
  imported.brief.sourceHandoffId = 'handoff'
  put('main-source-handoff', 'handoff', { instanceId, id: 'handoff', mainId: 'main-other', workBriefId: imported.workBriefId,
    sourceInstanceId: 'github:review' })
  add('unbound', 4, 'first', null)
  records['main-conversation'].other.projectId = 'two'
  assert.deepEqual(ids(await read()), ['unbound', 'current'])
  assert.deepEqual(ids(await read({ scope: 'project' })), ['sibling', 'current'])
  assert.deepEqual(ids(await read({ scope: 'all', sort: 'oldest' })), ['current', 'sibling', 'imported', 'unbound'])
  const page = await read({ scope: 'all', query: '  IMPOrt  ', projectId: 'two', originConversationId: 'other',
    status: 'running', source: 'github:review', deviceId: 'lab-two' })
  assert.deepEqual(ids(page), ['imported'])
  assert.equal(page.position, 32)
  assert.equal(page.total, 1)
  assert.equal(page.items[0].conversationTitle, 'Chat other')
  assert.equal(page.items[0].mainId, 'main-other')
  assert.equal(page.items[0].projectName, 'Project two')
  assert.equal(page.items[0].workBriefId, 'brief-imported')
  assert.deepEqual(page.items[0].stop, { expectedTicketVersion: 1, expectedGeneration: 'g-imported' })
  assert.doesNotMatch(JSON.stringify(page), /restricted|internal-device/u)
  delete records['main-conversation'].first.projectId
  assert.equal((await read({ scope: 'project' })).hasProject, false)
  assert.deepEqual(ids(await read({ scope: 'project' })), [])
  assert.deepEqual(ids(await read()), ['unbound', 'current'])
})

test('same-name workspaces retain distinct facets, paging and authorized identities through a rename', async () => {
  const { add, read, put } = fixture()
  for (const [id, workspaceId] of [['a', 'east'], ['b', 'west'], ['c', 'east'], ['d', 'hidden']]) {
    const row = add(id, id.charCodeAt(0))
    Object.assign(row.brief.workspace, { workspaceId, workspaceName: 'Builds' })
    if (id === 'd') row.trigger.source.actorId = 'other-owner'
  }
  const request = { scope: 'all', workspaceId: 'east', projectId: 'one', originConversationId: 'first', status: 'running',
    source: 'main', deviceId: 'lab-one', limit: 1 }
  const first = await read(request)
  assert.equal(first.total, 2)
  assert.deepEqual(ids(first), ['c'])
  assert.equal(first.items[0].workspaceId, 'east')
  assert.deepEqual(first.filters.workspaces, [['east', 'Builds'], ['west', 'Builds']])
  await assert.rejects(read({ ...request, workspaceId: 'west', after: first.cursor }), { code: 'INVALID_INPUT' })
  put('workspace-registry', 'east', { id: 'east', name: 'Renamed', projectIds: ['one'] })
  const second = await read({ ...request, after: first.cursor })
  assert.deepEqual(ids(second), ['a'])
  assert.equal(second.items[0].workspaceName, 'Renamed')
  assert.deepEqual(second.filters.workspaces, [['east', 'Renamed'], ['west', 'Builds']])
})

test('denied directories, hidden tickets, removed conversations and mismatched links stay out of counts and facets', async () => {
  const { add, read, put, records, client, tx } = fixture()
  add('visible', 1)
  add('denied', 2, 'session:private', 'restricted')
  add('wrong', 3, 'secret', 'classified').trigger.source.actorId = 'another'
  add('foreign', 4, 'secret', 'classified').brief.authorization.actorId = 'another'
  add('broken', 5, 'broken', 'broken')
  records['work-item-ticket'].broken.workBriefId = 'unrelated'
  add('archived', 6, 'archived', 'archived')
  const get = tx.get
  tx.get = async (kind, id) => kind === 'conversation-organization' ? { removed: [{ mainId: 'main-archived' }] } : get(kind, id)
  const page = await read({ scope: 'all' }, 'reader')
  assert.deepEqual(ids(page), ['visible'])
  assert.equal(page.total, 1)
  assert.equal(page.items[0].canChange, false)
  assert.equal(page.items[0].stop, undefined)
  assert.doesNotMatch(JSON.stringify(page), /private|foreign|classified|restricted|secret|archived|broken/u)
  await assert.rejects(read({ instanceId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal((await read({ scope: 'all', query: 'classified' }, 'reader')).total, 0)
  tx.get = async (kind, id) => {
    if (kind === 'assignment') client.revokedAt = 8
    return get(kind, id)
  }
  await assert.rejects(read({}, 'reader'), { code: 'CLIENT_REVOKED' })
  put('client', 'reader', { id: 'reader', grants: [] })
  await assert.rejects(read({}, 'reader'), { code: 'INSTANCE_NOT_AUTHORIZED' })
})

test('stable page anchors survive inserts, tie breaks, back navigation, focus and removal', async () => {
  const { add, read, records } = fixture()
  for (const [index, id] of ['a', 'b', 'c', 'd', 'e'].entries()) add(id, Math.floor(index / 2) + 1)
  const page = await read({ limit: 2 })
  assert.deepEqual(ids(page), ['e', 'd'])
  add('f', 10)
  const next = await read({ limit: 2, after: page.cursor })
  assert.deepEqual(ids(next), ['c', 'b'])
  assert.equal(next.start, 2)
  assert.equal(next.total, 5)
  assert.equal(next.newer, 1)
  assert.deepEqual(ids(await read({ limit: 2, after: next.previous })), ids(page))
  assert.deepEqual(ids(await read({ limit: 2, after: next.anchor })), ids(next))
  assert.deepEqual(ids(await read({ limit: 2, after: next.cursor })), ['a'])
  assert.deepEqual(ids(await read({ limit: 2, focusItem: 'a' })), ['b', 'a'])
  assert.deepEqual(ids(await read({ limit: 2 })), ['f', 'e'])
  delete records['work-brief']['brief-c']
  assert.deepEqual(ids(await read({ limit: 2, after: next.anchor })), ['b', 'a'])
  for (const change of [{ sort: 'oldest' }, { scope: 'all' }, { query: 'other' }, { after: 'bad' }, { focusItem: 'a' }]) {
    await assert.rejects(read({ after: page.cursor, ...change }), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(read({ after: page.cursor }, 'reader'), { code: 'INVALID_INPUT' })
  await assert.rejects(read({ limit: 51 }), { code: 'INVALID_INPUT' })
})

test('active stop and pending device confirmation take precedence over questions and running observations', async () => {
  const { add, read, put, records } = fixture()
  const { ticket, ticketId, assignment } = add('check', 1)
  const one = async client => (await read({}, client)).items[0]
  ticket.constraint = { kind: 'waiting-human', attentionId: 'approval' }
  const question = put('attention', 'approval', { id: 'approval', ticketId, instanceId, sequence: 7, directionVersion: 1,
    question: 'Release now?', status: 'waiting', assignmentId: assignment.id, sessionId: assignment.sessionId,
    destination: { sourceInstanceId, actorId }, options: ['Later'], createdAt: 3 })
  assert.equal((await one()).question.permissions.canAnswer, true)
  assert.equal((await one('reader')).question.permissions.canAnswer, false)
  put('stop-head', JSON.stringify(['stop-head', ticketId]), { stopId: 'stop' })
  const stop = put('stop-state', 'stop', { instanceId, id: 'stop', ticketId, state: 'stopped', requestedAt: 4,
    pendingDeviceConfirmation: true, cancellationConfirmedAt: 5, reason: 'Owner stopped this run.' })
  const stopping = await one()
  assert.equal(stopping.status, 'stopping')
  assert.equal(stopping.question, undefined)
  assert.equal(stopping.stop, undefined)
  stop.pendingDeviceConfirmation = false
  assert.equal((await one()).state, 'ended')
  assert.equal((await one()).status, 'stopped')
  stop.resumedAt = 6
  assert.equal((await one()).question.attention.version, 7)
  question.directionVersion = 2
  assert.equal((await one()).status, 'unconfirmed')
  assert.equal((await one()).question, undefined)
  delete ticket.constraint
  delete records.assignment[ticketId]
  assert.equal((await one()).status, 'unconfirmed')
})

test('current evidence, notes, assignments and delivery outcomes are bound to the active direction', async () => {
  const { add, read, put } = fixture()
  const { ticketId, ticket, intent, assignment, workBriefId } = add('item', 1)
  const one = async () => (await read()).items[0]
  put('status-report', `${JSON.stringify(['status-report', ticketId])}:current`, { ticketId, assignmentId: assignment.id,
    text: 'Initial progress', createdAt: 12 })
  assert.equal((await one()).evidence, 'Initial progress')
  ticket.directionVersion = 2
  intent.state = 'ready'
  intent.reason = 'ready-report'
  assignment.state = 'ended'
  const report = put('report', ticketId, { id: 'r', ticketId, directionVersion: 1, assignmentId: assignment.id,
    sessionId: assignment.sessionId, kind: 'ready', evidence: 'Verified', createdAt: 15 })
  assert.equal((await one()).status, 'unconfirmed')
  assert.equal((await one()).evidence, undefined)
  report.directionVersion = 2
  for (const version of [1, 2]) put('work-follow-up', `["work-follow-up","item"]:${version}`, { id: `note-${version}`,
    mainId: 'main-first', instanceId, workBriefId, ticketId, workItemId: 'item', directionVersion: version, text: `Note ${version}` })
  const delivery = put('delivery-history', `${JSON.stringify(['delivery-history', ticketId])}:1`, { ticketId, instanceId,
    purpose: 'result', effectId: 'delivery', effectGeneration: 'generation', destination: { sourceInstanceId },
    basis: { kind: 'ready-report', reportId: 'r', directionVersion: 1 } })
  put('effect-receipt', JSON.stringify(['delivery', 'generation']), { delivery: 'unknown' })
  const current = await one()
  assert.equal(current.state, 'review')
  assert.equal(current.observedAt, 15)
  assert.equal(current.evidence, 'Verified')
  assert.deepEqual(current.notes, [{ id: 'note-2', text: 'Note 2' }])
  delivery.basis.directionVersion = 2
  assert.equal((await one()).status, 'unknown')
  report.assignmentId = 'old'
  assert.equal((await one()).state, 'waiting')
  assert.equal((await one()).reportId, undefined)
})

test('legacy routing and missing receipts preserve navigation without inferring active execution', async () => {
  const { add, read, records, put } = fixture()
  add('pending', 1)
  delete records['work-receipt'].pending
  put('work-brief', 'legacy', { id: 'legacy', mainId: 'main-first', instanceId, authorization, goal: 'Prepare a plan', createdAt: 2 })
  put('work-receipt', 'legacy', { workBriefId: 'legacy', status: 'routing', nextStep: 'Plan work' })
  const { items } = await read()
  assert.equal(items[0].state, 'unassigned')
  assert.equal(items[0].nextStep, 'Plan work')
  assert.equal(items[1].status, 'unconfirmed')
  assert.equal(items[1].ticketId, undefined)
  assert.equal(items[1].stop, undefined)
})
