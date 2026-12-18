import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { readWorkBoard } from './work-board.ts'
  export { readWorkGraph } from './work-graph.ts'
  export { recordWorkCheckpoint } from './work-checkpoints.ts'
  export { Engine } from './engine.ts'
  export { SourceEvents } from './source-events.ts'
  export { WorkInputs } from './work-inputs.ts'
  export { ignoredSourceIntake } from './source-intake.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?work-graph', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { readWorkBoard, readWorkGraph, recordWorkCheckpoint, Engine, SourceEvents, WorkInputs, ignoredSourceIntake } =
  await import(entry).finally(() => loader.deregister())

const instanceId = 'personal'
const actorId = 'owner'
const sourceInstanceId = 'desktop'
const workBriefId = 'release'
const sourceEventId = 'event'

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
      const keys = Object.keys(records[kind] ?? {}).filter(id => !after || id > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(records[kind][id]) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  const client = put('client', 'reader', { id: 'reader', grants: [{ instanceId, capabilities: ['read'] }] })
  const binding = put('main-state', 'main', { instanceId, conversationId: 'main', mainId: actorId, routerSessionId: 'router' })
  const index = put('main-conversation', 'main', { conversationId: 'main', mainId: actorId, title: 'Release' })
  const options = { actorId, sourceInstanceId, storage: { transaction: (id, operation) => operation(tx) },
    conversationIn: async () => ({ binding, index }), deliveries: { list: async () => [] },
    canReadTicket: trigger => trigger.source.actorId === actorId }
  put('work-brief', workBriefId, { instanceId, id: workBriefId, mainId: actorId, routerSessionId: 'router', sourceEventId,
    authorization: { kind: 'authorized-main-actor', actorId, sourceInstanceId }, goal: 'Full delegation', createdAt: 1 })
  const split = put('work-split', workBriefId, { workBriefId, sourceEventId, itemIds: [] })
  function add(id) {
    split.itemIds.push(id)
    const ticketId = `ticket-${id}`
    const link = { workBriefId, workItemId: id, ticketId }
    put('work-item', id, { id, workBriefId, sourceEventId, goal: `Check ${id}` })
    put('work-item-ticket', id, link)
    put('work-ticket', ticketId, link)
    const receipt = put('work-receipt', id, { ...link, status: 'accepted' })
    const trigger = put('trigger', id, { instanceId, id, source: { kind: 'desktop', actorId, sourceInstanceId },
      eventId: sourceEventId, threadId: 'common', text: `Do ${id}` })
    const ticket = put('ticket', ticketId, { instanceId, id: ticketId, triggerId: id, mandateId: id, directionVersion: 1, state: 'open' })
    put('mandate', id, { instanceId, id, decisionId: id })
    put('decision', id, { instanceId, id, triggerId: id, outcome: 'accept' })
    const intent = put('intent', ticketId, { instanceId, ticketId, state: 'running', reason: 'worker-running' })
    const assignment = put('assignment', ticketId, { id: `run-${id}`, ticketId, sessionId: `session-${id}`, generation: `g-${id}`,
      state: 'running', environment: { kind: 'local', id: 'dev', root: 'D:\\private' } })
    function ready(reportId) {
      Object.assign(intent, { state: 'ready', reason: 'ready-report' })
      return put('report', ticketId, { id: reportId, kind: 'ready', ticketId, assignmentId: assignment.id, sessionId: assignment.sessionId,
        directionVersion: ticket.directionVersion, result: 'Finished', artifacts: [], toolFacts: [], createdAt: 2 })
    }
    const plan = (...dependencies) => recordWorkCheckpoint(tx, { stage: 'plan', ticketId, dependencies })
    return { ...link, link, ticket, trigger, intent, assignment, receipt, ready, plan }
  }
  async function read(request = {}, clientId) {
    const access = { ...options, clientId }
    const page = await readWorkBoard({ instanceId, scope: 'conversation', sort: 'oldest', ...request }, access)
    const { graph } = page
    assert.deepEqual(graph.branches.map(branch => branch.workItemId), page.items.map(item => item.id))
    return page
  }
  return { add, read, options, records, put, tx, client, binding }
}

test('only current assignments and explicit checkpoint prerequisites connect visible work, with report and Main update evidence', async () => {
  const { add, read, put, records, binding } = fixture()
  const a = add('a')
  const b = add('b')
  add('c')
  a.ready('ready-a')
  await b.plan(a.ticketId)
  const before = structuredClone(records)
  const { graph } = await read()
  assert.deepEqual(records, before)
  const [source, dependent, unrelated] = graph.branches
  assert.equal(source.briefTitle, 'Full delegation')
  assert.deepEqual(JSON.parse(Buffer.from(source.routerObservationId, 'base64url')), { version: 1, role: 'router', workBriefId })
  assert.deepEqual(JSON.parse(Buffer.from(source.worker.observationId, 'base64url')), { version: 1, role: 'worker', ...a.link })
  assert.equal(source.worker.generation, 'g-a')
  assert.deepEqual(source.result, { reportId: 'ready-a' })
  assert.deepEqual(dependent.dependencies, [{ workItemId: 'a', ticketId: a.ticketId, requiredVersion: 1, currentVersion: 1,
    status: 'satisfied', requiredReportId: 'ready-a' }])
  assert.deepEqual(unrelated.dependencies, [])
  assert.deepEqual(unrelated.subscriptions, [])
  assert.doesNotMatch(JSON.stringify(graph), /private|session-a|targetVersion|common/u)
  const update = put('work-update-head', 'a', { ...a.link, id: 'note', status: 'success' })
  const notice = put('work-update', 'note', { mainId: actorId, receipt: a.receipt, update,
    outcome: { ...a.link, status: 'success', reportId: 'late' } })
  assert.equal((await read()).graph.branches[0].result.updateId, undefined)
  notice.outcome.reportId = 'ready-a'
  assert.equal((await read()).graph.branches[0].result.updateId, 'note')
  binding.routerSessionId = 'replacement'
  assert.equal((await read()).graph.branches[0].routerObservationId, undefined)
})

test('failures, retries, changed directions, stale reports and invalid plans never release the dependent branch', async () => {
  const { add, read, put, records } = fixture()
  const a = add('a')
  const b = add('b')
  const status = async () => (await read()).graph.branches[1].dependencies[0]?.status
  await b.plan(a.ticketId)
  assert.equal(await status(), 'pending')
  Object.assign(a.intent, { reason: 'worker-failed', failure: { assignmentId: a.assignment.id, failedAt: 2, message: 'Failed' } })
  assert.equal(await status(), 'failed')
  a.ready('first')
  await b.plan(a.ticketId)
  assert.equal(await status(), 'satisfied')
  Object.assign(a.assignment, { id: 'retry', generation: 'new', sessionId: 'new-session' })
  const [source, downstream] = (await read()).graph.branches
  assert.equal(source.result, undefined)
  assert.equal(source.worker.generation, 'new')
  assert.equal(downstream.dependencies[0].status, 'pending')
  a.ready('replacement')
  assert.equal(await status(), 'changed')
  await b.plan(a.ticketId)
  const processing = put('processing-state', JSON.stringify(['processing-state', sourceInstanceId]), { paused: true })
  assert.equal(await status(), 'pending')
  processing.paused = false
  assert.equal(await status(), 'satisfied')
  const effect = put('effect', 'pending', { payload: { ticketId: a.ticketId }, state: 'unknown' })
  assert.equal(await status(), 'unverified')
  effect.state = 'done'
  put('browser-resource', 'tab', { id: 'tab' })
  put('browser-lease', 'tab', { ticketId: a.ticketId, operationId: 'save' })
  assert.equal(await status(), 'unverified')
  put('browser-operation', 'save', { ticketId: a.ticketId, state: 'succeeded' })
  assert.equal(await status(), 'satisfied')
  a.ticket.directionVersion++
  assert.equal(await status(), 'changed')
  assert.equal((await read()).graph.branches[0].result, undefined)
  a.ready('new-direction')
  const plan = await b.plan(a.ticketId)
  a.trigger.text = 'A changed target'
  assert.equal(await status(), 'changed')
  records['work-checkpoint'][plan.id].invalidatedBy = 'direction-changed'
  assert.equal(await status(), undefined)
})

test('one authorized graph read agrees with Router and Sources across replay, edits, withdrawal and changes to the audience', async () => {
  const { add, read, records, tx, options } = fixture()
  const source = { actorId, sourceInstanceId, allowedActorIds: [actorId] }
  const github = { kind: 'github', sourceInstanceId: 'github:acme/demo', actorId: 'adapter', allowedActorIds: ['adapter'],
    allowedThreadPrefixes: ['topic:'], versionOrder: 'sequence', intake: { allowedRequesterIds: ['reader'] } }
  const channels = { github: { binding: github, owner: 'acme', repo: 'demo', trusted: true, available: () => true } }
  const engine = Object.assign(Object.create(Engine.prototype), { instanceId, source, storage: options.storage,
    deliveries: options.deliveries, conversationIndexIn: options.conversationIn, canReadTicket: options.canReadTicket })
  const board = async (request = {}, clientId) => (await engine.workBoard({ instanceId, scope: 'conversation', sort: 'oldest',
    ...request }, clientId, channels)).graph.branches
  const receiver = new SourceEvents(options.storage, instanceId, github)
  const inputs = new WorkInputs(options.storage, instanceId, github, receiver, async () => {})
  const threadId = 'topic:review'
  async function receive(commandId, changes = {}, fanout = false) {
    const result = await receiver.receive({ commandId, threadId, objectId: 'comment', authorId: 'reader', version: '1',
      type: 'created', addressing: 'direct', authorKind: 'human',
      ...(changes.type === 'deleted' ? {} : { text: 'Private review content' }), ...changes }, async (transaction, event) => {
      if (fanout) await inputs.recordFanout(transaction, event)
      return ignoredSourceIntake(event, event.type === 'deleted' ? 'DELETED' : 'OBSERVE_ONLY')
    })
    assert.equal(result.status, 'recorded')
    return records['source-event'][result.eventId]
  }
  const original = await receive('original', { objectId: 'origin' })
  const a = add('a')
  const b = add('b')
  for (const { trigger } of [a, b]) {
    trigger.deliveryOrigin = { sourceEventId: original.id, source: original.source, authorId: original.authorId,
      eventId: original.objectId, threadId, nativeVersion: original.version, reference: 'original' }
  }
  const subscribe = (ticket, thread, mode) => inputs.addSubscription(tx, ticket, thread, 'trigger', true, mode, 'Review', actorId)
  const sub = await subscribe(a.ticketId, threadId, 'worker')
  await subscribe(b.ticketId, threadId, 'context')
  await subscribe(a.ticketId, 'topic:second', 'worker')
  const first = await receive('follow', {}, true)
  await receive('replay', {}, true)
  const edit = await receive('edit', { version: '2', type: 'edited' })
  const withdrawal = await receive('withdraw', { version: '3', type: 'deleted', deletionEvidence: 'recall' })
  const other = await receive('other', { threadId: 'topic:second', objectId: 'other' }, true)
  const scans = []
  const scan = tx.scan
  tx.scan = async (kind, page) => {
    scans.push(kind)
    return scan(kind, page)
  }
  const snapshot = structuredClone(records)
  const branches = await board()
  assert.deepEqual(records, snapshot)
  assert.equal(scans.filter(kind => kind === 'source-event').length, 1)
  assert.ok(!scans.includes('ticket-thread-subscription'))
  assert.deepEqual(branches[0].subscriptions.toSorted(), [threadId, 'topic:second'])
  assert.deepEqual(branches[1].subscriptions, [])
  assert.deepEqual(branches.map(branch => branch.sourceEventCount), [4, 3])
  assert.deepEqual(branches[0].sourceEvents.map(event => event.eventId).sort(), [first.id, edit.id, withdrawal.id, other.id].sort())
  assert.doesNotMatch(JSON.stringify(branches), /Private review content|recall|reception/u)
  const router = (await engine.observeRouter({ instanceId, conversationId: 'main', workBriefId }, undefined, channels)).selected
  for (const branch of branches) {
    const item = router.items.find(item => item.ticketId === branch.ticketId)
    const center = await engine.sourceCenter({ instanceId, ticketId: branch.ticketId }, channels)
    assert.equal(branch.sourceEventCount, center.total)
    assert.equal(branch.sourceEventCount, item.sourceEventCount)
    assert.deepEqual(branch.sourceEvents, item.sourceEvents)
    assert.deepEqual(branch.sourceEvents.map(row => [row.eventId, row.version]), center.items.map(row => [row.eventId, row.version]))
  }
  assert.doesNotMatch(JSON.stringify(await board({ query: 'Check b' })), /topic:second|ticket-a/u)
  assert.equal((await board({}, 'reader'))[0].sourceEventCount, 4)
  const withoutReader = await read()
  assert.equal(withoutReader.graph.branches[0].sourceEventCount, undefined)
  const mismatched = await readWorkGraph(tx, withoutReader.items, { ...options, clientId: 'reader', sourceAccess: engine.sourceCenterOptions(channels) })
  assert.doesNotMatch(JSON.stringify(mismatched), /topic:review|sourceEventCount/u)
  const live = records['thread-subscription'][sub.id]
  const reverse = Object.values(records['ticket-thread-subscription']).find(row => row.id === sub.id)
  live.mode = 'context'
  assert.deepEqual((await board())[0].subscriptions, ['topic:second'])
  live.mode = 'worker'
  live.sourceInstanceId = reverse.sourceInstanceId = 'elsewhere'
  assert.deepEqual((await board())[0].subscriptions, ['topic:second'])
  live.sourceInstanceId = reverse.sourceInstanceId = github.sourceInstanceId
  delete records['thread-subscription'][sub.id]
  assert.deepEqual((await board())[0].subscriptions, ['topic:second'])
  channels.github.available = () => false
  assert.doesNotMatch(JSON.stringify(await board()), /github:acme|topic:|sourceEvents|sourceEventCount/u)
})

test('filters, pagination, read-only access and revocation remove inaccessible titles, counts, versions and edges', async () => {
  const { add, read, tx, options, client } = fixture()
  const a = add('a')
  const b = add('b')
  a.ready('hidden-result')
  await b.plan(a.ticketId)
  const full = await read()
  const filtered = await read({ query: 'Check b' })
  const paged = await read({ limit: 1, sort: 'recent' })
  assert.equal(filtered.total, 1)
  assert.deepEqual(filtered.graph, paged.graph)
  assert.doesNotMatch(JSON.stringify(filtered.graph), /ticket-a|Full delegation|hidden-result/u)
  const remote = await read({}, 'reader')
  assert.equal(remote.graph.dependenciesAvailable, false)
  assert.deepEqual(remote.graph.branches[1].dependencies, [])
  a.trigger.source.actorId = 'other'
  const revoked = await read()
  assert.equal(revoked.total, 1)
  assert.deepEqual(revoked.graph, filtered.graph)
  assert.deepEqual(await readWorkGraph(tx, full.items, options), filtered.graph)
  const original = tx.get
  tx.get = async (kind, id) => {
    if (kind === 'work-brief') client.revokedAt = 9
    return original(kind, id)
  }
  await assert.rejects(readWorkGraph(tx, full.items, { ...options, clientId: 'reader' }), { code: 'CLIENT_REVOKED' })
})
