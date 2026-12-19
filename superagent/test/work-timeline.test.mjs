import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: [fileURLToPath(new URL('../src/work-timeline.ts', import.meta.url))],
  platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?work-timeline', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { readWorkTimeline } = await import(entry).finally(() => loader.deregister())

const instanceId = 'personal'
const actorId = 'owner'
const sourceInstanceId = 'desktop'
const authorization = { kind: 'authorized-main-actor', actorId, sourceInstanceId }
const hash = value => createHash('sha256').update(value).digest('hex')
const key = (kind, owner, id) => `${JSON.stringify([kind, owner])}:${id}`
const event = (page, workItemId, kind) => page.items.find(row => row.kind === kind && row.workItemId === workItemId)

function fixture() {
  const store = new Map()
  const put = (kind, id, value) => {
    if (!store.has(kind)) store.set(kind, new Map())
    store.get(kind).set(id, value)
    return value
  }
  const scans = []
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(store.get(kind)?.get(id)) },
    async scan(kind, { after, limit }) {
      scans.push(kind)
      assert.ok(after && limit <= 101 && !['session', 'session-event', 'work-brief', 'ticket'].includes(kind))
      const keys = [...(store.get(kind)?.keys() ?? [])].filter(id => id > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(store.get(kind).get(id)) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  const client = put('client', 'reader', { id: 'reader', grants: [{ instanceId, capabilities: ['read'] }] })
  const binding = put('main-state', 'main', { instanceId, conversationId: 'main', mainId: 'home', mainSessionId: 'session', generation: 1 })
  put('client-journal', 'head', { seq: 64 })
  const outgoing = []
  const options = { actorId, sourceInstanceId,
    storage: { transaction(id, op) { assert.equal(id, instanceId); return op(tx) } },
    async conversationIn(transaction, id) {
      assert.equal(transaction, tx)
      return { binding, index: { conversationId: id, mainId: binding.mainId } }
    },
    canReadTicket: trigger => trigger.source.actorId === actorId,
    deliveries: { list: async () => outgoing },
  }
  const items = []
  function add(workItemId, createdAt) {
    const workBriefId = `brief-${workItemId}`
    const ticketId = `ticket-${workItemId}`
    const sourceEventId = `origin-${workItemId}`
    const address = { conversationId: 'main', mainId: 'home', workItemId, workBriefId, ticketId }
    items.push(address)
    const brief = put('work-brief', workBriefId, { id: workBriefId, instanceId, mainId: 'home', mainSessionId: 'session',
      mainMessageId: `message-${workItemId}`, routerSessionId: 'router', sourceEventId, createdAt, authorization, goal: 'private work goal' })
    const split = put('work-split', workBriefId, { workBriefId, itemIds: [workItemId], sourceEventId })
    put('work-item', workItemId, { id: workItemId, workBriefId, sourceEventId })
    put('work-ticket', ticketId, address)
    put('work-item-ticket', workItemId, address)
    put('work-receipt', workItemId, { ...address, status: 'accepted', createdAt: createdAt + 1 })
    const trigger = put('trigger', workItemId, { instanceId, id: workItemId, source: { sourceInstanceId, actorId } })
    const ticket = put('ticket', ticketId, { instanceId, id: ticketId, triggerId: trigger.id, state: 'open', directionVersion: 2 })
    const intent = put('intent', ticketId, { instanceId, ticketId, state: 'running', reason: 'worker-running' })
    const assignment = put('assignment', ticketId, { id: `assignment-${workItemId}`, ticketId, state: 'running',
      generation: `g-${workItemId}`, sessionId: `worker-${workItemId}`, createdAt: createdAt + 2 })
    put('assignment-history', key('assignment-history', ticketId, assignment.id), { ...assignment })
    const job = (id, extra) => put('job', key('job', ticketId, id), { id, ticketId, assignmentId: assignment.id,
      generation: assignment.generation, state: 'running', command: 'private job command', ...extra })
    return { address, ticketId, workBriefId, workItemId, ticket, trigger, brief, split, intent, assignment, job }
  }
  const read = (request = {}, access = {}) => readWorkTimeline({ instanceId, items, ...request }, { ...options, ...access })
  return { add, put, read, items, client, outgoing, scans, store }
}

test('overlapping work keeps exact turn and job boundaries, including duplicate assignments, late ends and missing starts', async () => {
  const { add, put, items, read, store } = fixture()
  const first = add('a', 10)
  const second = add('b', 20)
  const third = add('c', 30)
  const late = first.job('build', { startedAt: 15 })
  second.job('test', { startedAt: 27, finishedAt: 70, state: 'exited' })
  third.job('review', { finishedAt: 60, state: 'exited' })
  put('main-message-command', 'message-a', { commandKey: 'command' })
  put('main-command', 'command', { messageId: 'message-a', status: 'completed', userSequence: 1,
    run: { generation: 1, sessionId: 'session', messageId: 'message-a', startedAt: 3 }, updatedAt: 40 })
  put('main-message', '0000000000000001', { id: 'message-a', role: 'user', sequence: 1 })
  const id = key('work-router-turn', first.workBriefId, 'route')
  put('work-router-turn', id, { id, workBriefId: first.workBriefId, routerSessionId: 'router', sessionId: 'router', generation: 0,
    phase: 'route', status: 'completed', createdAt: 11, updatedAt: 35 })
  const before = structuredClone(store)
  const page = await read({ items: [...items, first.address] })
  assert.deepEqual(store, before)
  assert.equal(page.position, 64)
  assert.equal(page.items.filter(row => row.kind === 'assignment').length, 3)
  assert.equal(new Set(page.items.map(row => row.id)).size, page.total)
  assert.deepEqual(page.work.map(row => row.status), ['running', 'running', 'running'])
  assert.equal(event(page, 'a', 'main-turn').start, 3)
  assert.equal(event(page, 'a', 'main-turn').end, 40)
  assert.equal(event(page, 'a', 'routing').end, 35)
  assert.equal(event(page, 'b', 'routing'), undefined)
  assert.equal(event(page, 'c', 'external').start, null)
  assert.equal(event(page, 'c', 'external').end, 60)
  assert.equal(event(page, 'b', 'external').start, 27)
  const original = event(page, 'a', 'external')
  assert.equal(original.ongoing, true)
  assert.equal(original.end, null)
  Object.assign(late, { state: 'exited', finishedAt: 80 })
  const fresh = await read({ after: page.anchor })
  assert.deepEqual(event(fresh, 'a', 'external'), { ...original, end: 80, ongoing: false })
  assert.equal(fresh.total, page.total)
  assert.doesNotMatch(JSON.stringify(fresh), /private/u)
})

test('old generations, handoffs, compression and reports retain ownership without replacing a live direction', async () => {
  const { add, put, read } = fixture()
  const { ticketId, workBriefId, assignment, brief } = add('a', 40)
  const old = { id: 'old', ticketId, sessionId: 'previous', generation: 'g-old', state: 'ended', createdAt: 10, endedAt: 44 }
  put('assignment-history', key('assignment-history', ticketId, old.id), old)
  const handoff = key('session-rollover', ticketId, assignment.sessionId)
  put('session-rollover', handoff, { id: handoff, instanceId, ticketId, previousAssignmentId: old.id, previousSessionId: old.sessionId,
    assignmentId: assignment.id, sessionId: assignment.sessionId, createdAt: 44, directionVersion: 2 })
  const note = { id: 'changed', instanceId, workBriefId, workItemId: 'a', mainId: 'home', originalSourceEventId: brief.sourceEventId,
    ticketId, authorization, directionVersion: 2, createdAt: 42, text: 'private direction' }
  put('work-follow-up', key('work-follow-up', 'a', hash(note.id)), note)
  const report = { id: 'old-report', ticketId, assignmentId: old.id, sessionId: old.sessionId, directionVersion: 1,
    createdAt: 200, kind: 'ready', result: 'private result' }
  put('report-history', key('report-history', ticketId, report.id), report)
  put('report', ticketId, report)
  for (const startSeq of [1, 3]) {
    const id = `${hash(JSON.stringify(['worker', old.sessionId]))}:${String(Number.MAX_SAFE_INTEGER - startSeq).padStart(16, '0')}`
    put('context-observation', id, { id, role: 'worker', compacted: true, startSeq, endSeq: startSeq + 1, observedAt: 33,
      scope: { sessionId: old.sessionId, role: 'worker', ticketId: startSeq === 1 ? ticketId : 'other', generation: old.generation } })
  }
  const page = await read()
  assert.equal(event(page, 'a', 'handoff').at, 44)
  assert.equal(event(page, 'a', 'direction').directionVersion, 2)
  assert.equal(page.items.filter(row => row.kind === 'compression').length, 1)
  assert.equal(event(page, 'a', 'compression').historical, true)
  assert.equal(page.items.filter(row => row.kind === 'report').length, 1)
  assert.equal(event(page, 'a', 'report').historical, true)
  assert.equal(page.work[0].status, 'running')
  assert.equal(page.work[0].generation, assignment.generation)
  assert.doesNotMatch(JSON.stringify(page), /private/u)
})

test('input, device and prerequisite waits stay distinct and private checkpoints stay local', async () => {
  const { add, put, read, scans } = fixture()
  const a = add('a', 5)
  const b = add('b', 6)
  const c = add('c', 7)
  const id = key('attention', hash(a.ticketId), 'question')
  a.ticket.constraint = { kind: 'waiting-human', attentionId: id }
  put('attention', id, { id, instanceId, ticketId: a.ticketId, assignmentId: a.assignment.id, sessionId: a.assignment.sessionId,
    directionVersion: 2, status: 'waiting', createdAt: 55, destination: { actorId, sourceInstanceId }, question: 'private input' })
  Object.assign(b.intent, { state: 'pending', reason: 'environment-waiting' })
  put('execution-selection', `${JSON.stringify(['execution-selection'])}:${b.ticketId}`, { ticketId: b.ticketId, status: 'waiting', decidedAt: 51 })
  Object.assign(c.intent, { state: 'pending', reason: 'recovery-pending' })
  const checkpoint = `stage:${hash(JSON.stringify(c.ticketId))}:9007199254740990`
  put('work-checkpoint', checkpoint, { ...c.address, instanceId, id: checkpoint, stage: 'progress', directionVersion: 2,
    createdAt: 46, recovery: { checkpointId: checkpoint, ticketId: c.ticketId, action: 'wait', reason: 'dependency-pending', dependencyId: 'private task' } })
  const page = await read()
  assert.equal(event(page, 'a', 'input').ongoing, true)
  assert.equal(event(page, 'b', 'device').start, 51)
  assert.equal(event(page, 'c', 'dependency').start, null)
  assert.doesNotMatch(JSON.stringify(page), /private/u)
  scans.length = 0
  const remote = await read({}, { clientId: 'reader' })
  assert.equal(event(remote, 'c', 'dependency'), undefined)
  assert.equal(scans.includes('work-checkpoint'), false)
})

test('validation comes from a matching job and delivery uses its receipt, respecting audience changes', async () => {
  const { add, put, read, outgoing } = fixture()
  const { address, assignment, ticketId, intent, job, trigger } = add('a', 1)
  Object.assign(intent, { state: 'ready', reason: 'ready-report' })
  job('validate', { state: 'exited', startedAt: 10, finishedAt: 40, exitCode: 1 })
  const id = `stage:${hash(JSON.stringify(ticketId))}:9007199254740990`
  put('work-checkpoint', id, { ...address, id, instanceId, stage: 'completed', directionVersion: 2,
    assignmentId: assignment.id, generation: assignment.generation, validationJobId: 'validate', createdAt: 44 })
  put('report', ticketId, { ticketId, id: 'result', kind: 'ready', assignmentId: assignment.id, sessionId: assignment.sessionId,
    directionVersion: 2, createdAt: 50, result: 'private result' })
  const origin = 'feishu:bot'
  trigger.deliveryOrigin = { source: { sourceInstanceId: origin }, authorId: 'requester', threadId: 'thread' }
  const delivery = { instanceId, ticketId, id: 'delivery', reportId: 'result', directionVersion: 2, effectId: 'e', effectGeneration: 'g',
    destination: { sourceInstanceId: origin, actorId: 'requester', threadId: 'thread' }, purpose: 'result', state: 'sent', createdAt: 60 }
  outgoing.push(delivery)
  const page = await read()
  assert.equal(event(page, 'a', 'validation').outcome, 'failed')
  assert.equal(event(page, 'a', 'validation').at, 40)
  assert.equal(event(page, 'a', 'delivery-queued').at, 60)
  assert.equal(event(page, 'a', 'delivered').at, null)
  const idempotencyKey = JSON.stringify(['e', 'g'])
  put('channel-cursor', JSON.stringify(['feishu-delivery-receipt', origin, 'delivery', idempotencyKey]), {
    sourceInstanceId: origin, deliveryId: 'delivery', idempotencyKey, messageId: 'private message', recordedAt: 90 })
  assert.equal(event(await read(), 'a', 'delivered').at, 90)
  outgoing.push({ ...delivery, destination: { ...delivery.destination, actorId: 'other' } })
  assert.equal(event(await read(), 'a', 'delivered'), undefined)
})

test('pagination is bounded, stable across ties, scoped to the authorized selection and recoverable by event', async () => {
  const { add, read, items, client } = fixture()
  const a = add('a', 1)
  add('b', 1)
  const all = await read()
  const first = await read({ limit: 3 })
  const next = await read({ limit: 3, after: first.cursor })
  assert.deepEqual([...first.items, ...next.items], all.items.slice(0, 6))
  assert.deepEqual((await read({ limit: 3, after: next.previous })).items, first.items)
  assert.deepEqual((await read({ limit: 3, focusEvent: next.items[2].id })).items, next.items)
  for (const query of [{ items: [items[0]], after: first.cursor }, { limit: 101 }, { items: [] }, { after: 'broken' },
    { items: [{ ...items[0], unrelated: 'x' }] }, { after: first.cursor, focusEvent: next.items[0].id }]) {
    await assert.rejects(read(query), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(read({ after: first.cursor }, { clientId: 'reader' }), { code: 'INVALID_INPUT' })
  await assert.rejects(read({ items: [{ ...items[0], ticketId: items[1].ticketId }] }), { code: 'NOT_FOUND' })
  await assert.rejects(read({}, { canReadTicket: () => false }), { code: 'NOT_FOUND' })
  a.split.itemIds = []
  await assert.rejects(read(), { code: 'NOT_FOUND' })
  client.revokedAt = 123
  await assert.rejects(read({}, { clientId: 'reader' }), { code: 'CLIENT_REVOKED' })
})
