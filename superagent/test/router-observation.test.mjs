import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { Engine } from './engine.ts'
  export { recordWorkCheckpoint } from './work-checkpoints.ts'
  export { mainPrefix } from './main-conversation.ts'
  export { observationId } from './work-observations.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?router-observation', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Engine, recordWorkCheckpoint, mainPrefix, observationId } = await import(entry).finally(() => loader.deregister())

const instanceId = 'fixture'
const source = { sourceInstanceId: 'product-desktop', actorId: 'owner', allowedActorIds: ['owner'] }
const empty = { pending: 0, coordinating: 0, waiting: 0 }

function fixture() {
  const records = {}
  const reads = []
  const put = (kind, id, value) => {
    records[kind] ??= {}
    records[kind][id] = structuredClone(value)
  }
  const tx = {
    instanceId,
    async get(kind, id) {
      reads.push([kind, id])
      return structuredClone(records[kind]?.[id])
    },
    async insert(kind, id, value) {
      assert.equal(records[kind]?.[id], undefined)
      put(kind, id, value)
    },
    async replace(kind, id, value) {
      if (records[kind]?.[id] === undefined) return false
      put(kind, id, value)
      return true
    },
    async scan(kind, { after, limit }) {
      reads.push([kind, after])
      const keys = Object.keys(records[kind] ?? {}).sort().filter(id => !after || id > after)
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(records[kind][id]) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  const storage = { transaction: async (id, run) => {
    assert.equal(id, instanceId)
    return run(tx)
  } }
  let modelCalls = 0
  const sessions = { mainRoute: { provider: 'mock', model: 'mock' }, run() { modelCalls++; assert.fail('Router observation invoked the model') } }
  // Keep lease renewal timestamps stable while comparing the full storage snapshot.
  const engine = new Engine(storage, instanceId, source, {}, sessions, [], {}, {}, {}, {}, { now: () => 100 })
  for (const conversationId of ['main', 'other']) {
    put('main-state', `${mainPrefix(conversationId)}main`, { instanceId, conversationId, mainId: `main-${conversationId}`,
      mainSessionId: `session-${conversationId}`, routerSessionId: `router-${conversationId}`, generation: 0 })
  }
  function brief(id, itemIds, conversationId = 'main') {
    const sourceEventId = `event-${id}`
    const intent = { goal: `Goal ${id}`, constraints: 'Local files', acceptanceCriteria: 'Verify output' }
    put('work-brief', id, { ...intent, instanceId, mainId: `main-${conversationId}`, routerSessionId: `router-${conversationId}`,
      id, sourceEventId, originalUserText: `Request ${id}`, createdAt: 1 })
    put('work-receipt', id, { workBriefId: id, status: 'routing', nextStep: 'Check the plan' })
    if (!itemIds) return
    put('work-split', id, { workBriefId: id, itemIds, sourceEventId, fingerprint: `plan-${id}` })
    for (const workItemId of new Set(itemIds)) {
      put('work-item', workItemId, { ...intent, id: workItemId, workBriefId: id, sourceEventId, goal: `Goal ${workItemId}` })
      put('work-receipt', workItemId, { workBriefId: id, workItemId, status: 'routing', nextStep: 'Await intake' })
    }
  }
  function ticket(workItemId, state) {
    const { workBriefId } = records['work-receipt'][workItemId]
    const ticketId = `ticket-${workItemId}`
    const link = { workBriefId, workItemId, ticketId }
    put('work-receipt', workItemId, { ...link, status: 'accepted', nextStep: 'Verify the output' })
    put('work-item-ticket', workItemId, link)
    put('work-ticket', ticketId, link)
    put('ticket', ticketId, { instanceId, id: ticketId, triggerId: workItemId, mandateId: workItemId, directionVersion: 1, state: 'open' })
    put('trigger', workItemId, { instanceId, id: workItemId, text: `Task ${workItemId}`,
      source: { kind: 'desktop', sourceInstanceId: source.sourceInstanceId, actorId: source.actorId } })
    put('mandate', workItemId, { instanceId, id: workItemId, decisionId: workItemId })
    put('decision', workItemId, { instanceId, id: workItemId, triggerId: workItemId, outcome: 'accept' })
    put('intent', ticketId, { instanceId, ticketId, state: state ?? 'pending', reason: state === 'running' ? 'worker-running' : 'router-pending' })
    if (state) put('assignment', ticketId, { id: `assignment-${workItemId}`, ticketId, generation: 'attempt-2',
      createdAt: 3, sessionId: `worker-${workItemId}`, state })
    return ticketId
  }
  const read = (workBriefId, conversationId = 'main') => engine.observeRouter({ instanceId, conversationId, workBriefId })
  return { records, reads, tx, put, brief, ticket, read, calls: () => modelCalls }
}

test('the Router counts each delegation once, isolates Main conversations and only reads selected routing history', async () => {
  const { records, reads, put, brief, ticket, read, calls } = fixture()
  assert.deepEqual((await read()).counts, empty)
  brief('build', ['compile', 'compile', 'review', 'publish'])
  brief('audit', ['check'])
  brief('hidden', ['outside'], 'other')
  ticket('compile', 'running')
  ticket('review')
  ticket('check', 'pending')
  ticket('outside')
  Object.assign(records['work-receipt'].publish, { status: 'rejected', reason: 'Not authorized', nextStep: 'Review permissions' })
  put('work-router-state', 'router-main', { routerSessionId: 'router-main', sessionId: 'router-next', generation: 1 })
  for (const [generation, sessionId] of ['router-main', 'router-next'].entries()) {
    put('work-router-turn', `["work-router-turn","build"]:${generation}`, { workBriefId: 'build', routerSessionId: 'router-main',
      sessionId, generation, phase: generation ? 'update' : 'route', status: 'completed', createdAt: generation + 1, startSeq: 1, endSeq: 5 })
  }
  const subscription = { id: 'sub', instanceId, ticketId: 'ticket-compile', sourceInstanceId: source.sourceInstanceId,
    threadId: 'discussion', required: true, mode: 'context', reason: 'private details' }
  put('thread-subscription', 'sub', subscription)
  for (const key of ['a', 'b']) put('ticket-thread-subscription', `["ticket-thread-subscription","ticket-compile"]:${key}`, subscription)
  const snapshot = structuredClone(records)
  const overview = await read()
  assert.deepEqual(overview.counts, { pending: 1, coordinating: 1, waiting: 0 })
  assert.equal(overview.items.length, 2)
  assert.equal(overview.selected, undefined)
  assert.equal(reads.some(([kind]) => ['work-router-turn', 'ticket-thread-subscription'].includes(kind)), false)
  assert.doesNotMatch(JSON.stringify(overview), /hidden|outside|discussion|private details/u)
  const { selected } = await read('build')
  assert.equal(selected.observationId, observationId({ version: 1, role: 'router', workBriefId: 'build' }))
  assert.deepEqual([selected.total, selected.accepted, selected.assigned, selected.rejected], [3, 2, 1, 1])
  assert.deepEqual(selected.items.map(item => item.status), ['running', 'accepted', 'rejected'])
  assert.equal(selected.items[0].assignment.sessionId, 'worker-compile')
  assert.deepEqual(selected.items[0].subscriptions, [{ threadId: 'discussion', mode: 'context', required: true }])
  assert.equal(selected.items[1].assignment, undefined)
  assert.equal(selected.items[2].ticketId, undefined)
  assert.equal(selected.items[2].nextStep, 'Review permissions')
  assert.deepEqual(selected.turns.map(turn => [turn.generation, turn.current, turn.hasContext]), [[1, true, true], [0, false, true]])
  assert.equal((await read('audit')).selected.items[0].status, 'assigned')
  assert.deepEqual((await read('hidden', 'other')).counts, { ...empty, pending: 1 })
  assert.deepEqual(records, snapshot)
  assert.equal(calls(), 0)
})

test('explicit prerequisites require the current direction, target, assignment and report, independent of split order', async () => {
  const { tx, records, put, brief, ticket, read } = fixture()
  brief('release', ['test', 'ship'])
  brief('private', ['separate'], 'other')
  const first = ticket('test', 'running')
  const second = ticket('ship')
  const foreign = ticket('separate', 'running')
  await recordWorkCheckpoint(tx, { ticketId: second, stage: 'plan', plan: 'Prepare release' })
  const item = async () => (await read('release')).selected.items[1]
  assert.deepEqual((await item()).dependencies, [])
  await recordWorkCheckpoint(tx, { ticketId: second, stage: 'plan', dependencies: [first, first, foreign], nextStep: 'Check tests' })
  const blocked = await read('release')
  assert.deepEqual(blocked.counts, { ...empty, waiting: 1 })
  assert.equal(blocked.selected.items[1].plan, 'Prepare release')
  assert.equal(blocked.selected.items[1].nextStep, 'Check tests')
  assert.deepEqual(blocked.selected.items[1].dependencies, [{ ticketId: first, goal: 'Goal test', requiredVersion: 1,
    currentVersion: 1, status: 'pending' }, { status: 'unverified' }])
  assert.doesNotMatch(JSON.stringify(blocked), /private|separate/u)
  await recordWorkCheckpoint(tx, { ticketId: second, stage: 'plan', dependencies: [first] })
  Object.assign(records.intent[first], { state: 'ready', reason: 'ready-report' })
  put('report', first, { id: 'result', ticketId: first, kind: 'ready', assignmentId: 'old', sessionId: 'worker-test', directionVersion: 1 })
  assert.equal((await item()).dependencies[0].status, 'pending')
  records.report[first].assignmentId = 'assignment-test'
  assert.equal((await item()).dependencies[0].status, 'satisfied')
  assert.deepEqual((await read()).counts, { ...empty, pending: 1 })
  records.trigger.test.text = 'Changed target'
  assert.equal((await item()).dependencies[0].status, 'changed')
  records.ticket[first].directionVersion = 2
  assert.equal((await item()).dependencies[0].currentVersion, 2)
  assert.deepEqual((await read()).counts, { ...empty, waiting: 1 })
})

test('foreign briefs are rejected before reading their children and inaccessible or mismatched tickets disclose no detail', async () => {
  const { records, reads, brief, ticket, read } = fixture()
  brief('foreign', ['other-file'], 'other')
  await assert.rejects(read('foreign'), { code: 'NOT_FOUND' })
  assert.deepEqual(reads.filter(([kind]) => kind.startsWith('work-')), [['work-brief', 'foreign']])
  brief('mine', ['file'])
  const id = ticket('file', 'running')
  records.trigger.file.source.actorId = 'other-actor'
  await assert.rejects(read('mine'), { code: 'NOT_FOUND' })
  assert.deepEqual((await read()).items, [])
  assert.equal(reads.some(([kind]) => kind === 'assignment'), false)
  records.trigger.file.source.actorId = source.actorId
  records['work-ticket'][id].workBriefId = 'foreign'
  await assert.rejects(read('mine'), { code: 'NOT_FOUND' })
  records['work-ticket'][id].workBriefId = 'mine'
  records['work-brief'].mine.routerSessionId = 'router-other'
  await assert.rejects(read('mine'), { code: 'NOT_FOUND' })
})

test('a committed assignment stays distinct from intake and a stop request waits for confirmation', async () => {
  const { records, brief, ticket, read, put } = fixture()
  brief('pending', ['file'])
  const id = ticket('file', 'pending')
  records['work-receipt'].file = { workBriefId: 'pending', workItemId: 'file', status: 'routing' }
  const item = (await read('pending')).selected.items[0]
  assert.deepEqual([item.intake, item.status, item.ticketId], ['routing', 'assigned', id])
  records.ticket[id].constraint = { kind: 'stopped', stopId: 'stop' }
  assert.equal((await read('pending')).selected.items[0].status, 'stopping')
  put('stop-state', 'stop', { instanceId, ticketId: id, state: 'stopped', assignmentId: 'assignment-file', cancellationConfirmedAt: 12 })
  assert.equal((await read('pending')).selected.items[0].status, 'stopped')
  assert.deepEqual((await read()).counts, empty)
})
