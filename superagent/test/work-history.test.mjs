import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: [fileURLToPath(new URL('../src/work-history.ts', import.meta.url))],
  platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?work-history', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { readWorkHistory } = await import(entry).finally(() => loader.deregister())

const instanceId = 'personal'
const actorId = 'owner'
const sourceInstanceId = 'desktop'
const authorization = { kind: 'authorized-main-actor', actorId, sourceInstanceId }
const hash = text => createHash('sha256').update(text).digest('hex')
const key = (kind, owner, id) => JSON.stringify([kind, owner]) + ':' + id
const find = (page, id) => page.items.find(item => item.id === id)
const link = (page, id) => page.graph.branches.find(branch => branch.workItemId === id).dependencies[0]

function fixture() {
  const store = new Map()
  function put(kind, id, value) {
    if (!store.has(kind)) store.set(kind, new Map())
    store.get(kind).set(id, value)
    return value
  }
  const reads = new Set()
  const tx = { instanceId,
    async get(kind, id) {
      reads.add(kind)
      return structuredClone(store.get(kind)?.get(id))
    },
    async scan(kind, { after, limit }) {
      reads.add(kind)
      assert.ok(after && limit <= 100)
      const keys = [...(store.get(kind)?.keys() ?? [])].filter(id => id > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(store.get(kind).get(id)) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  const binding = put('main-state', 'main', { instanceId, conversationId: 'main', mainId: 'home', mainSessionId: 'session' })
  put('main-session-link', 'session', { ...binding, sessionId: 'session' })
  const client = put('client', 'reader', { id: 'reader', grants: [{ instanceId, capabilities: ['read'] }] })
  const head = put('client-journal', 'head', { seq: 0 })
  put('activity-cursor', 'seen', { revision: 1 })
  put('main-message', '1', { id: 'message', sequence: 1 })
  const options = { actorId, sourceInstanceId,
    storage: { transaction(id, op) { assert.equal(id, instanceId); return op(tx) } },
    async conversationIn(transaction, id) {
      assert.equal(transaction, tx)
      return { binding, index: { conversationId: id, mainId: binding.mainId } }
    },
    canReadTicket: trigger => trigger.source.actorId === actorId,
  }
  const items = []
  function add(id) {
    const ticketId = 'ticket-' + id
    const address = { conversationId: 'main', mainId: 'home', workBriefId: id, workItemId: id, ticketId }
    items.push(address)
    const sourceEventId = 'origin-' + id
    put('work-brief', id, { id, instanceId, mainId: 'home', mainSessionId: 'session', sourceEventId,
      authorization, goal: 'Goal ' + id, createdAt: 10 })
    put('work-ticket', ticketId, address)
    put('work-receipt', id, { ...address, status: 'accepted', createdAt: 12 })
    const trigger = put('trigger', id, { instanceId, id, source: { actorId, sourceInstanceId }, eventId: sourceEventId })
    put('ticket', ticketId, { id: ticketId, instanceId, triggerId: id, directionVersion: 99 })
    const assignment = put('assignment', ticketId, { id: 'worker-' + id, generation: 'generation-' + id,
      ticketId, sessionId: 'session-' + id, state: 'ended', createdAt: 14, endedAt: 95 })
    put('assignment-history', key('assignment-history', ticketId, assignment.id), { ...assignment })
    let revision = 0
    function stage(stage, createdAt, extra = {}) {
      revision++
      const checkpoint = 'stage:' + hash(JSON.stringify(ticketId)) + ':' + String(Number.MAX_SAFE_INTEGER - revision).padStart(16, '0')
      return put('work-checkpoint', checkpoint, { id: checkpoint, instanceId, ...address, stage, revision, createdAt,
        directionVersion: 1, targetVersion: 'base', assignmentId: assignment.id, generation: assignment.generation,
        plan: 'Initial plan ' + id, reason: 'First request', dependencies: [], requiresReplan: false, ...extra })
    }
    function event(kind, at, data) {
      const seq = ++head.seq
      put('client-event', String(seq).padStart(12, '0'), { seq, ticketId, kind, data, at })
    }
    function report(name, directionVersion, createdAt, at) {
      const value = { id: name, ticketId, assignmentId: assignment.id, sessionId: assignment.sessionId,
        directionVersion, createdAt, kind: 'ready', result: 'Result ' + name, evidence: 'Test ' + name }
      put('report-history', key('report-history', ticketId, name), value)
      event('result', at, { id: name, result: value.result, evidence: value.evidence })
    }
    function revise(at) {
      const note = { ...address, instanceId, authorization, id: 'revision-' + id, text: 'New direction',
        reason: 'The format changed', directionVersion: 2, createdAt: at, originalSourceEventId: sourceEventId }
      put('work-follow-up', key('work-follow-up', id, hash(note.id)), note)
      stage('direction', at, { directionVersion: 2, targetVersion: 'second', requiresReplan: true })
    }
    const dependency = { ticketId, directionVersion: 1, targetVersion: 'base' }
    return { address, assignment, dependency, event, report, revise, stage, trigger }
  }
  const read = (at, request = {}, access = {}) => readWorkHistory({ instanceId, items, at, ...request }, { ...options, ...access })
  return { store, reads, add, read, put, client, items }
}

test('one historical version covers all views without applying future status, direction or late reports', async () => {
  const { add, read, store } = fixture()
  const work = add('design')
  work.stage('plan', 15)
  work.event('state', 16, { bucket: 'running' })
  work.report('first', 1, 18, 20)
  work.stage('completed', 21)
  work.event('state', 22, { bucket: 'ready' })
  work.revise(30)
  work.stage('plan', 36, { directionVersion: 2, targetVersion: 'second' })
  work.report('second', 2, 39, 40)
  work.event('state', 41, { bucket: 'ready' })
  const before = await read(25)
  assert.equal(find(before, 'design').reportId, 'first')
  assert.equal(find(before, 'design').history.direction, 'Initial plan design')
  assert.doesNotMatch(JSON.stringify(before), /New direction|Result second|format changed/)
  assert.equal(before.timeline.items.find(event => event.kind === 'assignment').end, null)
  work.report('late', 1, 19, 52)
  const saved = structuredClone(store)
  assert.equal((await read(25)).version, before.version)
  assert.deepEqual((await read(9)).items, [])
  assert.equal(find(await read(11), 'design').ticketId, undefined)
  assert.equal(find(await read(17), 'design').status, 'running')
  const revised = find(await read(32), 'design')
  assert.equal(revised.history.resultStatus, 'superseded')
  assert.equal(revised.history.needsRevalidation, true)
  assert.equal(revised.history.direction, 'New direction')
  assert.equal(revised.history.reason, 'The format changed')
  assert.equal(revised.reportId, undefined)
  assert.equal(find(await read(51), 'design').history.reports.length, 2)
  const after = await read(53)
  const row = after.items[0]
  assert.equal(row.reportId, 'second')
  assert.deepEqual(row.history.reports.map(report => [report.id, report.applicable]), [['first', false], ['second', true], ['late', false]])
  assert.equal(after.timeline.items.findLast(event => event.kind === 'report').at, 52)
  assert.equal(after.timeline.version, after.version)
  assert.equal(after.graph.version, after.version)
  assert.equal(after.timeline.position, after.position)
  assert.equal(after.readOnly, true)
  for (const field of ['status', 'reportId', 'directionVersion', 'generation']) {
    assert.equal(after.timeline.work[0][field], row[field])
    assert.equal(after.graph.branches[0][field], row[field])
  }
  for (const event of after.timeline.items) {
    assert.ok(row.history.evidence.some(source => source.kind === event.evidenceKind && source.id === event.evidenceId))
  }
  assert.deepEqual(store, saved)
})

test('failure and later direction changes propagate through visible dependencies in reverse order only', async () => {
  const { add, read, items } = fixture()
  const release = add('release')
  const tests = add('tests')
  const source = add('source')
  const independent = add('independent')
  for (const [work, dependencies] of [[source, []], [tests, [source.dependency]], [release, [tests.dependency]], [independent, []]]) {
    work.report(work.address.workItemId, 1, 17, 18)
    work.stage('completed', 19, { dependencies })
    work.event('state', 20, { bucket: 'ready' })
  }
  source.stage('failure', 30, { reason: 'Build failed' })
  source.revise(40)
  const good = await read(22)
  assert.equal(link(good, 'tests').status, 'satisfied')
  assert.equal(find(good, 'release').reportId, 'release')
  const failed = await read(32)
  assert.equal(link(failed, 'tests').status, 'failed')
  assert.deepEqual(find(failed, 'source').history.affected, ['tests'])
  assert.deepEqual(find(failed, 'tests').history.affected, ['release'])
  assert.equal(find(failed, 'release').reportId, undefined)
  assert.equal(find(failed, 'release').history.resultStatus, 'unverified')
  assert.equal(find(failed, 'independent').reportId, 'independent')
  assert.equal(link(await read(45), 'tests').status, 'changed')
  const subset = await read(32, { items: [items[1]] })
  assert.equal(subset.items[0].history.dependenciesOutsideSelection, 1)
  assert.deepEqual(subset.graph.branches[0].dependencies, [])
  assert.doesNotMatch(JSON.stringify(subset), /ticket-source|Goal source|Build failed/)
})

test('missing proof stays unavailable and remote reads exclude local checkpoints and validation jobs', async () => {
  const { add, read, reads, put, store } = fixture()
  const work = add('test')
  work.stage('completed', 20, { validationJobId: 'check' })
  work.report('ready', 1, 19, 21)
  const { ticketId } = work.address
  put('job', key('job', ticketId, 'check'), { id: 'check', ticketId, generation: work.assignment.generation,
    assignmentId: work.assignment.id, startedAt: 19, finishedAt: 30, state: 'exited', exitCode: 0 })
  const remote = await read(31, {}, { clientId: 'reader' })
  assert.equal(remote.graph.dependenciesAvailable, false)
  assert.ok(remote.items[0].history.missing.includes('dependencies'))
  assert.equal(remote.items[0].history.resultStatus, 'unverified')
  assert.equal(reads.has('work-checkpoint') || reads.has('job'), false)
  assert.equal(find(await read(24), 'test').history.resultStatus, 'unverified')
  assert.equal(find(await read(31), 'test').history.resultStatus, 'applicable')
  store.get('client-event').clear()
  const gap = await read(32)
  assert.equal(gap.partial, true)
  assert.ok(gap.items[0].history.missing.includes('result'))
  assert.equal(gap.items[0].reportId, undefined)
})

test('invalid times, foreign work, stale Main links and revoked grants fail closed', async () => {
  const { add, read, client, items, store } = fixture()
  const work = add('only')
  for (const at of [-1, 0.5, Date.now() + 60000]) await assert.rejects(read(at), { code: 'INVALID_INPUT' })
  await assert.rejects(read(20, { items: [{ ...items[0], ticketId: 'other' }] }), { code: 'NOT_FOUND' })
  work.trigger.eventId = 'other'
  await assert.rejects(read(20), { code: 'NOT_FOUND' })
  work.trigger.eventId = 'origin-only'
  store.get('main-session-link').get('session').conversationId = 'other'
  await assert.rejects(read(20), { code: 'NOT_FOUND' })
  client.revokedAt = 25
  await assert.rejects(read(20, {}, { clientId: 'reader' }), { code: 'CLIENT_REVOKED' })
})
