import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { Engine } from './engine.ts'
  export { captureRouterCoordination } from './router-handoff.ts'
  export { routerObservation } from './router-observation.ts'
  export { WorkDelegation } from './work-delegation.ts'
  export { recordWorkCheckpoint } from './work-checkpoints.ts'
  export { mainPrefix } from './main-conversation.ts'
  export { observationId } from './work-observations.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?router-observation', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Engine, WorkDelegation, captureRouterCoordination, routerObservation, recordWorkCheckpoint,
  mainPrefix, observationId } = await import(entry).finally(() => loader.deregister())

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
  return { records, reads, storage, tx, put, brief, ticket, read, calls: () => modelCalls }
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

const routerSessionId = 'router-main'
const handoffKey = generation => `${JSON.stringify(['work-router-handoff', routerSessionId])}:${String(generation).padStart(10, '0')}`

function turn(put, workBriefId, name, generation, fields = {}) {
  const id = `${JSON.stringify(['work-router-turn', workBriefId])}:${name}`
  const createdAt = generation * 10 + 2
  const value = { id, workBriefId, routerSessionId, generation, sessionId: generation ? `physical-${generation}` : routerSessionId,
    phase: 'route', status: 'completed', createdAt, updatedAt: createdAt + 1, startSeq: 1, endSeq: 9, ...fields }
  put('work-router-turn', id, value)
  return value
}

function prepared(put, sourceTurn, coordination) {
  const generation = sourceTurn.generation + 1
  const id = handoffKey(generation)
  const record = { version: 1, id, routerSessionId, sourceTurnId: sourceTurn.id, reason: 'CONTEXT_WINDOW',
    fromSessionId: sourceTurn.sessionId, fromGeneration: sourceTurn.generation, generation, sessionId: `physical-${generation}`,
    phase: 'prepared', createdAt: generation * 10, updatedAt: generation * 10, context: 'Private mixed checkpoint', coordination }
  put('work-router-handoff', id, record)
  put('work-router-state', routerSessionId, { version: 1, routerSessionId, sessionId: record.fromSessionId,
    generation: record.fromGeneration, pendingHandoffId: id, updatedAt: record.createdAt })
  return record
}

test('preparation saves the selected Router coordination before activation and recovery keeps the original checkpoint', async () => {
  const { storage, put, brief, records, read } = fixture()
  brief('new')
  const request = Object.assign(records['work-brief'].new, {
    mainSessionId: 'session-main', mainMessageId: 'message', evidence: { id: 'source' }, target: 'local-only',
    authorization: { kind: 'authorized-main-actor', sourceInstanceId: source.sourceInstanceId, actorId: source.actorId },
  })
  const binding = { routerSessionId, sessionId: routerSessionId, generation: 0 }
  put('work-router-state', routerSessionId, { ...binding, updatedAt: 1, version: 1 })
  const start = turn(put, 'new', 'start', 0, { handoffReason: 'CONTEXT_WINDOW' })
  const options = { instanceId, storage, source, now: () => 10, effects: { enqueue() {} } }
  const interrupted = new WorkDelegation(options)
  interrupted.activateRouterHandoff = async () => { throw new Error('Power interruption') }
  await assert.rejects(interrupted.rotateRouter(request, binding, start, 'CONTEXT_WINDOW'), /Power interruption/u)
  const saved = records['work-router-handoff'][handoffKey(1)]
  assert.equal(saved.phase, 'prepared')
  assert.equal(saved.consumedThroughSeq, 9)
  assert.deepEqual(saved.coordination, [{ workBriefId: 'new', mainId: 'main-main', sourceEventId: 'event-new', planning: true, items: [] }])
  assert.equal((await read('new')).selected.handoff.entries[0].status, 'prepared')
  const restarted = new WorkDelegation(options)
  await restarted.recoverContextHandoffs()
  await restarted.recoverContextHandoffs()
  assert.equal(records['work-router-state'][routerSessionId].sessionId, saved.sessionId)
  assert.deepEqual(records['work-router-handoff'][saved.id].coordination, saved.coordination)
  assert.equal((await read('new')).selected.handoff.currentGeneration, 1)
})

test('a restart between save and switch reuses one plan and one ticket, keeping a late callback in the old generation', async () => {
  const { tx, storage, put, brief, ticket, records, read, calls } = fixture()
  brief('plan')
  brief('ongoing', ['compile', 'compile', 'ship'])
  const compile = ticket('compile', 'running')
  const ship = ticket('ship')
  await recordWorkCheckpoint(tx, { ticketId: ship, stage: 'plan', dependencies: [compile] })
  const trigger = turn(put, 'plan', 'trigger', 0, { handoffReason: 'CONTEXT_WINDOW' })
  const old = turn(put, 'plan', 'late', 0, { status: 'pending', createdAt: 5 })
  const saved = await captureRouterCoordination(tx, routerSessionId)
  assert.doesNotMatch(JSON.stringify(saved), /Goal |Request |Verify output|Local files/u)
  const record = prepared(put, trigger, saved)
  const before = await read('plan')
  const checkpoint = before.selected.handoff.entries[0]
  assert.equal(checkpoint.status, 'prepared')
  assert.equal(checkpoint.throughSeq, 9, 'the source receipt retains the boundary when the checkpoint omitted it')
  assert.equal(checkpoint.saved.planning, true)
  assert.equal(before.selected.handoff.currentGeneration, 0)
  assert.ok(before.selected.turns.every(turn => !turn.current), 'pending switch suspends scheduling')
  assert.equal(records['work-router-state'][routerSessionId].pendingHandoffId, record.id)

  let now = 10
  let dispatches = 0
  let runs = 0
  const options = { instanceId, storage, source, now: () => ++now, effects: { enqueue() {} },
    routerProfile: async () => ({ revision: 1, roles: { router: { model: 'mock' } } }),
    sessions: { resolveContextWindow: async () => 1000, async run(request) {
      runs++
      assert.equal(request.sessionId, 'physical-1')
      assert.match(request.text, /Private mixed checkpoint/u)
      const plan = { items: [{ goal: 'Build once', constraints: 'Local', acceptanceCriteria: 'Check once' }] }
      await request.tools[0].execute(plan, request.signal)
      await request.tools[0].execute(plan, request.signal)
      return { status: 'completed', sessionId: request.sessionId, turnStartSeq: 1, turnEndSeq: 8, events: [] }
    } },
    async createTicket(_brief, item) {
      dispatches++
      return { ticketId: ticket(item.id, 'running') }
    } }
  const restarted = new WorkDelegation(options)
  await restarted.recoverContextHandoffs()
  await restarted.recoverContextHandoffs()
  const switched = (await read('plan')).selected.handoff
  assert.equal(switched.currentGeneration, 1)
  assert.equal(switched.entries[0].switchedAt, 12)
  assert.equal(switched.entries[0].status, 'confirming')
  assert.equal(runs, 0)
  const signal = new AbortController().signal
  await restarted.route('plan', signal)
  await restarted.route('plan', signal)
  await restarted.finishRouterTurn(old, { status: 'completed', turnStartSeq: 10, turnEndSeq: 12 })
  assert.equal(records['work-router-turn'][old.id].errorCode, 'STALE_ROUTER')
  assert.equal(dispatches, 1)
  assert.equal(Object.keys(records['work-update']).length, 1)
  const snapshot = structuredClone(records)
  const page = await read('plan')
  const { selected } = page
  assert.equal(selected.observationId, before.selected.observationId)
  assert.deepEqual(page.counts, { pending: 0, waiting: 1, coordinating: 1 })
  assert.deepEqual([selected.total, selected.accepted, selected.assigned], [1, 1, 1])
  assert.equal(selected.handoff.entries[0].status, 'resumed')
  assert.equal(selected.handoff.entries[0].progress.throughSeq, 8)
  assert.equal(selected.handoff.entries[0].saved.planning, true)
  assert.deepEqual(selected.turns.filter(turn => turn.current).map(turn => turn.generation), [1])
  assert.equal(selected.turns.find(turn => turn.late).generation, 0)
  assert.doesNotMatch(JSON.stringify(selected), /Private mixed|ongoing|ticket-ship|ticket-compile/u)
  const second = (await read('ongoing')).selected
  assert.equal(second.handoff.entries[0].status, 'waiting', 'another delegation cannot confirm recovery')
  assert.equal(second.handoff.entries[0].saved.items.length, 2)
  assert.equal(second.handoff.entries[0].saved.items[1].dependencies[0].status, 'pending')
  assert.deepEqual(records, snapshot)
  assert.equal(runs, 1)
  assert.equal(calls(), 0)
})

test('saved dependencies use current authorization but retain their historical status and exclude foreign sources', async () => {
  const { tx, records, put, brief, ticket } = fixture()
  brief('release', ['ship'])
  brief('check', ['tests'])
  brief('unplanned')
  const tests = ticket('tests', 'running')
  const ship = ticket('ship')
  const authorization = { kind: 'authorized-main-actor', actorId: source.actorId, sourceInstanceId: source.sourceInstanceId }
  for (const value of Object.values(records['work-brief'])) value.authorization = { ...authorization }
  const read = id => routerObservation(tx, records['main-state'].main, trigger => trigger.source.actorId === source.actorId, id, source)
  await recordWorkCheckpoint(tx, { ticketId: ship, stage: 'plan', dependencies: [tests] })
  const saved = await captureRouterCoordination(tx, routerSessionId)
  const trigger = turn(put, 'check', 'trigger', 0)
  const record = prepared(put, trigger, saved)
  records.ticket[tests].directionVersion = 2
  const release = (await read('release')).selected
  assert.equal(release.items[0].dependencies[0].status, 'changed')
  assert.equal(release.handoff.entries[0].saved.items[0].dependencies[0].status, 'pending')
  assert.equal(release.handoff.entries[0].throughSeq, undefined)
  records['work-brief'].unplanned.authorization.sourceInstanceId = 'elsewhere'
  records.trigger.tests.source.actorId = 'elsewhere'
  assert.doesNotMatch(JSON.stringify(await read('release')), /tests|unplanned|Private mixed|elsewhere/u)
  await assert.rejects(read('unplanned'), { code: 'NOT_FOUND' })
  await assert.rejects(read('check'), { code: 'NOT_FOUND' })
  records['work-router-handoff'][record.id].coordination.find(row => row.workBriefId === 'release').items[0].ticketId = tests
  assert.deepEqual((await read('release')).selected.handoff.entries, [])
})

test('only linked switches and successful successor receipts confirm recovery, even with partial legacy history', async () => {
  const { records, put, brief, read, tx } = fixture()
  brief('build')
  const start = turn(put, 'build', 'start', 0, { handoffReason: 'MAX_TOKENS' })
  put('work-router-state', routerSessionId, { routerSessionId, generation: 0, sessionId: routerSessionId })
  const history = async () => (await read('build')).selected.handoff
  assert.equal((await history()).entries[0].status, 'preparing')
  const first = prepared(put, start)
  Object.assign(records['work-router-handoff'][first.id], { phase: 'active', reason: 'MAX_TOKENS', updatedAt: 11 })
  put('work-router-state', routerSessionId, { routerSessionId, generation: 1, sessionId: first.sessionId })
  turn(put, 'build', 'wrong-owner', 1, { sessionId: 'rogue' })
  turn(put, 'build', 'wrong-brief', 1, { workBriefId: 'elsewhere' })
  turn(put, 'build', 'wrong-id', 1, { id: 'other' })
  turn(put, 'build', 'failure', 1, { status: 'failed', errorCode: 'PRIVATE_DIAGNOSTICS' })
  const failed = (await history()).entries[0]
  assert.equal(failed.status, 'failed')
  assert.equal(failed.saved, undefined)
  assert.doesNotMatch(JSON.stringify(await read('build')), /PRIVATE_DIAGNOSTICS|rogue|elsewhere|Private mixed/u)
  turn(put, 'build', 'no-plan', 1, { createdAt: 13, updatedAt: 14, startSeq: 10, endSeq: 12 })
  const unconfirmed = (await history()).entries[0]
  assert.equal(unconfirmed.status, 'unconfirmed')
  assert.equal(unconfirmed.progress, undefined, 'a finished model turn cannot replace a durable plan receipt')
  turn(put, 'build', 'retry', 1, { phase: 'update', createdAt: 14, updatedAt: 15, startSeq: 10, endSeq: 15 })
  const follow = turn(put, 'build', 'next', 1, { createdAt: 16, updatedAt: 17, startSeq: 16, endSeq: 20 })
  const second = prepared(put, follow, await captureRouterCoordination(tx, routerSessionId))
  records['work-router-handoff'][second.id].phase = 'active'
  put('work-router-state', routerSessionId, { routerSessionId, generation: 2, sessionId: second.sessionId })
  turn(put, 'build', 'old', 1, { createdAt: 22, updatedAt: 23, startSeq: 0, endSeq: 1 })
  assert.deepEqual((await history()).entries.map(entry => [entry.generation, entry.status, entry.progress?.throughSeq]),
    [[2, 'waiting', undefined], [1, 'resumed', 15]])
  records['work-router-handoff'][first.id].sessionId = 'wrong-session'
  const broken = await history()
  assert.equal(broken.incomplete, true)
  assert.deepEqual(broken.entries.map(entry => entry.generation), [2])
  assert.doesNotMatch(JSON.stringify(broken), /wrong-session/u)
})

test('a current Worker report stays in coordination until its matching update to Main is recorded', async () => {
  const { tx, records, put, brief, ticket, read } = fixture()
  brief('release', ['publish'])
  const ticketId = ticket('publish', 'running')
  Object.assign(records.intent[ticketId], { state: 'ready', reason: 'ready-report' })
  put('report', ticketId, { id: 'result', ticketId, kind: 'ready', assignmentId: 'assignment-publish',
    sessionId: 'worker-publish', directionVersion: 1 })
  const before = await read('release')
  assert.equal(before.selected.items[0].status, 'reported')
  assert.equal(before.selected.items[0].awaitingUpdate, true)
  assert.deepEqual(before.counts, { ...empty, coordinating: 1 })
  const saved = await captureRouterCoordination(tx, routerSessionId)
  assert.equal(saved[0].items[0].awaitingUpdate, true)
  prepared(put, turn(put, 'release', 'checkpoint', 0), saved)
  put('work-outcome', 'publish', { version: 1, workBriefId: 'release', workItemId: 'publish', ticketId,
    status: 'success', reportId: 'result', summary: 'Published report', evidence: 'Recorded update', artifacts: [],
    nextStep: 'Review with Main', updatedAt: 2 })
  assert.equal((await read('release')).selected.items[0].awaitingUpdate, true, 'an older assignment outcome is insufficient')
  Object.assign(records['work-outcome'].publish, { updatedAt: 12, reportId: 'old-result' })
  assert.equal((await read('release')).selected.items[0].awaitingUpdate, true, 'the update must reference the current report')
  records['work-outcome'].publish.reportId = 'result'
  const published = await read('release')
  assert.equal(published.selected.items[0].awaitingUpdate, undefined)
  assert.deepEqual(published.counts, empty)
  assert.equal(published.selected.handoff.entries[0].saved.items[0].awaitingUpdate, true, 'the checkpoint keeps the earlier coordination state')
})
