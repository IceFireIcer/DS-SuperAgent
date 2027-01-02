import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ entryPoints: [fileURLToPath(new URL('../src/collaboration-overview.ts', import.meta.url))],
  platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?collaboration-overview', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { readCollaborationOverview } = await import(entry).finally(() => loader.deregister())

const instanceId = 'personal'
const source = { actorId: 'owner', sourceInstanceId: 'desktop' }
const bySection = (summary, id) => summary.sections.find(section => section.id === id)
const workIds = (summary, section) => bySection(summary, section).items.map(row => row.work.workItemId)

function fixture() {
  const tables = {}
  function put(kind, id, value) {
    tables[kind] ??= {}
    tables[kind][id] = value
    return value
  }
  const tx = {
    instanceId,
    async get(kind, id) {
      assert.ok(!['session', 'assignment-history', 'work-checkpoint', 'work-note', 'status-history'].includes(kind))
      return structuredClone(tables[kind]?.[id])
    },
    async scan(kind, { after, limit }) {
      assert.ok(!['session', 'assignment-history', 'work-checkpoint', 'work-note', 'status-history'].includes(kind))
      const keys = Object.keys(tables[kind] ?? {}).filter(id => !after || id > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(tables[kind][id]) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  const options = { ...source, now: () => 100, approvals: [], preparations: [],
    storage: { transaction(id, read) { assert.equal(id, instanceId); return read(tx) } },
    canReadTicket: trigger => trigger.source.actorId === source.actorId,
    async conversationIn(transaction, id) {
      const index = await transaction.get('main-conversation', id)
      return { index, binding: { instanceId, conversationId: id, mainId: index.mainId } }
    },
    deliveries: { async list(_tx, ticketId) { return tables.deliveries?.[ticketId] ?? [] } },
  }
  const client = put('client', 'reader', { grants: [{ instanceId, capabilities: ['read'] }] })
  put('client-journal', 'head', { seq: 42 })
  function add(id, createdAt, conversationId = 'here', projectId = 'p1') {
    const mainId = `main-${conversationId}`
    const ticketId = `ticket-${id}`
    const workBriefId = `brief-${id}`
    const sourceEventId = `event-${id}`
    put('main-conversation', conversationId, { conversationId, mainId, projectId, title: `Chat ${conversationId}`, updatedAt: createdAt })
    const brief = put('work-brief', workBriefId, { instanceId, id: workBriefId, mainId, sourceEventId, createdAt,
      authorization: { kind: 'authorized-main-actor', ...source }, workspace: projectId && { instanceId, projectId, projectName: 'Example' } })
    const split = put('work-split', workBriefId, { workBriefId, sourceEventId, itemIds: [id] })
    put('work-item', id, { id, sourceEventId, workBriefId, goal: `Check ${id}`, createdAt })
    const link = { workBriefId, workItemId: id, ticketId }
    put('work-ticket', ticketId, link)
    put('work-item-ticket', id, link)
    put('work-receipt', id, { ...link, status: 'accepted', createdAt })
    const ticket = put('ticket', ticketId, { instanceId, id: ticketId, state: 'open', triggerId: id, directionVersion: 3 })
    const trigger = put('trigger', id, { instanceId, id, eventId: sourceEventId, source: { ...source }, threadId: 'thread' })
    const assignment = put('assignment', ticketId, { ticketId, id: `assignment-${id}`, sessionId: `worker-${id}`,
      generation: `generation-${id}`, state: 'running', createdAt, environment: { id: 'lab', root: 'private-root' } })
    const intent = put('intent', ticketId, { instanceId, ticketId, state: 'running', reason: 'worker-running' })
    function question(at) {
      const attentionId = `question-${id}`
      ticket.constraint = { kind: 'waiting-human', attentionId }
      return put('attention', attentionId, { id: attentionId, instanceId, ticketId, directionVersion: 3, status: 'waiting',
        sequence: 8, assignmentId: assignment.id, sessionId: assignment.sessionId, createdAt: at, question: `Proceed with ${id}?`,
        options: ['private-options'], destination: { ...source } })
    }
    function approval(name, at) {
      const operationId = `operation-${name}`
      const approval = put('operation-policy', `approval:${name}`, { id: name, operationId, status: 'pending', fingerprint: name,
        policyRevision: 'revision', createdAt: at, request: { ticketId, workItemId: id, action: name,
          generation: assignment.generation, assignmentId: assignment.id, resource: 'private-resource' } })
      put('operation-policy', `exact:${operationId}`, name)
      options.approvals.push({ ...approval, stale: false })
      return approval
    }
    function report(at, delivery) {
      Object.assign(intent, { state: 'ready', reason: 'ready-report' })
      const report = put('report', ticketId, { id: `report-${id}`, ticketId, kind: 'ready', directionVersion: 3,
        assignmentId: assignment.id, sessionId: assignment.sessionId, createdAt: at, result: `Result ${id}`,
        artifacts: [{ path: 'private-file', bytes: 2, sha256: 'a' }] })
      if (delivery) put('deliveries', ticketId, [{ instanceId, ticketId, id: 'receipt', reportId: report.id, directionVersion: 3,
        purpose: 'result', destination: { ...source, threadId: 'thread' }, state: delivery }])
      return report
    }
    return { brief, split, ticket, trigger, assignment, intent, question, approval, report }
  }
  const read = (request = {}, more = {}) => readCollaborationOverview({ instanceId, conversationId: 'here', ...request }, { ...options, ...more })
  return { add, put, client, options, read, tables }
}

test('pending approval wins over a reviewable result and delivery failure, preserving every independent question', async () => {
  const { add, read } = fixture()
  const mixed = add('mixed', 1)
  mixed.split.itemIds.push('mixed')
  mixed.report(30, 'unknown')
  mixed.approval('second', 14)
  mixed.approval('first', 10)
  add('human', 2).question(8)
  add('older', 3).report(20)
  add('newer', 4).report(35)
  add('stalled', 5).intent.reason = 'recovery-blocked'
  add('busy', 6)
  const summary = await read()
  assert.deepEqual(summary.sections.map(section => section.id), ['decisions', 'review', 'blocked', 'active'])
  assert.deepEqual(summary.counts, { workItems: 6, questions: 3, resultVersions: 3, runningWorkers: 1 })
  assert.deepEqual(workIds(summary, 'decisions'), ['human', 'mixed'])
  assert.deepEqual(workIds(summary, 'review'), ['newer', 'older'])
  const [human, item] = summary.sections[0].items
  assert.equal(human.decisions[0].attentionVersion, 8)
  assert.equal(human.decisions[0].attentionId, 'question-human')
  assert.deepEqual(item.decisions.map(decision => decision.approvalId), ['first', 'second'])
  assert.equal(item.blocked, true)
  assert.equal(item.delivery, 'unknown')
  assert.equal(item.result.reportId, 'report-mixed')
  assert.match(item.result.resultVersion, /^[a-f0-9]{64}$/u)
  assert.equal(item.work.directionVersion, 3)
  assert.equal(item.work.generation, 'generation-mixed')
  assert.doesNotMatch(JSON.stringify(summary), /private-|sessionId|fingerprint|parameterDigest/u)
})

test('personal confirmation must match this reader, direction and exact result contents', async () => {
  const { add, read, tables } = fixture()
  const report = add('work', 1).report(10, 'dropped')
  let saved
  const personal = { userId: 'reader', async read(_tx, version) {
    saved ??= { ...version, userId: 'other', confirmedAt: 11 }
    return saved
  } }
  assert.equal((await read({}, { personal })).counts.resultVersions, 1)
  saved.userId = 'reader'
  const confirmed = await read({}, { personal })
  assert.deepEqual(confirmed.sections.map(section => section.id), ['blocked'])
  assert.equal(confirmed.counts.resultVersions, 0)
  tables.deliveries['ticket-work'][0].destination.actorId = 'another-reader'
  assert.deepEqual((await read({}, { personal })).sections, [])
  report.artifacts[0].sha256 = 'b'
  assert.equal((await read({}, { personal })).counts.resultVersions, 1)
  report.directionVersion = 2
  assert.equal((await read({}, { personal })).counts.resultVersions, 0)
})

test('project fallback, conversation scope, latest authorized origin and local preparations follow persisted ownership', async () => {
  const { add, read, put, options } = fixture()
  add('current', 1)
  add('sibling', 2, 'sibling')
  add('across', 3, 'elsewhere', 'p2')
  add('unbound', 4, 'solo', undefined).brief.workspace = undefined
  put('main-conversation', 'solo', { mainId: 'main-solo', conversationId: 'solo', title: 'No project', updatedAt: 4 })
  add('denied', 2).trigger.source.actorId = 'foreign'
  add('mismatch', 2).brief.sourceEventId = 'unrelated'
  add('wrong-binding', 100, 'hidden')
  const lookup = options.conversationIn
  options.conversationIn = async (...args) => {
    const result = await lookup(...args)
    if (args[1] === 'hidden') result.binding.instanceId = 'other'
    return result
  }
  put('proactive-rule', 'proactive-rules', { revision: 3, rules: [{ id: 'daily', communication: 'notify', enabled: true }] })
  put('proactive-notice', 'recent', ['fresh', 'old', 'expired', 'hidden'])
  for (const id of ['fresh', 'old', 'expired', 'hidden']) {
    const run = put('proactive-run', id, { id, instanceId, state: 'prepared', createdAt: 3, summary: `Prepare ${id}`,
      ruleId: 'daily', ruleRevision: id === 'old' ? 2 : 3, communication: 'notify', sourceInstanceId: 'desktop', expiresAt: id === 'expired' ? 90 : 150 })
    if (id !== 'hidden') options.preparations.push(run)
  }
  const project = await read()
  assert.equal(project.scope, 'project')
  assert.equal(project.position, 42)
  assert.equal(project.recentConversationId, 'solo')
  assert.deepEqual(workIds(project, 'active'), ['current', 'sibling'])
  assert.deepEqual(workIds(await read({ scope: 'conversation' }), 'active'), ['current'])
  const unbound = await read({ conversationId: 'solo' })
  assert.equal(unbound.scope, 'conversation')
  assert.deepEqual(workIds(unbound, 'active'), ['unbound'])
  const all = await read({ scope: 'all' })
  assert.deepEqual(workIds(all, 'active'), ['current', 'sibling', 'across', 'unbound'])
  assert.equal(all.conversationId, 'here')
  assert.deepEqual(bySection(all, 'preparations').items.map(row => row.runId), ['fresh'])
  await assert.rejects(read({ conversationId: 'hidden' }), { code: 'NOT_FOUND' })
})

test('50 running Workers have bounded rows, independent counts, scope-bound pages and no detail loading', async () => {
  const { add, read, client } = fixture()
  for (let index = 1; index <= 50; index++) add(String(index), index)
  const queued = add('queued', 51)
  queued.intent.reason = 'slot-queued'
  queued.assignment.state = 'pending'
  const first = await read()
  assert.deepEqual(first.counts, { workItems: 51, questions: 0, resultVersions: 0, runningWorkers: 50 })
  assert.deepEqual(workIds(first, 'active'), ['1', '2', '3', '4'])
  const request = { section: 'active', after: first.sections[0].cursor }
  assert.deepEqual(workIds(await read(request), 'active'), ['5', '6', '7', '8'])
  await assert.rejects(read({ ...request, scope: 'all' }), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(read(request, { clientId: 'reader' }), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(read({ ...request, section: 'review' }), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(read({ limit: 21 }), { code: 'INVALID_INPUT' })
  add('new', 0)
  await assert.rejects(read(request), { code: 'WORK_VERSION_CHANGED' })
  client.revokedAt = 50
  await assert.rejects(read({}, { clientId: 'reader' }), { code: 'CLIENT_REVOKED' })
})

test('a single work item with many decisions stays bounded and stale approvals are excluded', async () => {
  const { add, read, put } = fixture()
  const row = add('item', 1)
  row.question(1)
  row.approval('second', 2)
  row.approval('third', 3)
  row.approval('stale', 4)
  put('operation-policy', 'exact:operation-stale', 'replacement')
  const first = await read({ limit: 2 })
  assert.equal(first.counts.workItems, 1)
  assert.equal(first.counts.questions, 3)
  assert.equal(first.sections[0].items[0].decisions.length, 2)
  const next = await read({ section: 'decisions', after: first.sections[0].cursor, limit: 2 })
  assert.deepEqual(next.sections[0].items[0].decisions.map(item => item.approvalId), ['third'])
  assert.equal(next.sections[0].cursor, undefined)
  assert.equal((await read({}, { clientId: 'reader' })).counts.questions, 1)
})

test('conversation Workers use the current execution, prioritize decisions and keep ended work out of pending counts', async () => {
  const { add, read, put } = fixture()
  const pending = add('question', 7)
  const question = pending.question(8)
  pending.split.itemIds.push('question')
  add('review', 6).report(9)
  add('running', 1)
  add('queue', 5).intent.reason = 'slot-queued'
  add('device', 4).intent.reason = 'environment-waiting'
  add('child', 3).intent.reason = 'worker-background'
  const stopped = add('stopped', 2)
  stopped.ticket.constraint = { kind: 'stopped', stopId: 'stop' }
  put('stop-state', 'stop', { id: 'stop', instanceId, ticketId: stopped.ticket.id, state: 'stopped', cancellationConfirmedAt: 10 })
  add('foreign', 1, 'other').question(1)
  add('private', 1).trigger.source.actorId = 'elsewhere'
  const request = { scope: 'conversation', limit: 3 }
  const summary = await read(request)
  assert.deepEqual(summary.workers.counts, { decision: 1, review: 1, running: 1, queued: 1, internal: 2, ended: 1, unknown: 0 })
  assert.deepEqual(summary.workers.items.map(item => item.work.workItemId), ['question', 'review', 'running'])
  assert.equal(summary.workers.items[0].work.assignmentId, 'assignment-question')
  assert.equal(summary.workers.items[1].result.reportId, 'report-review')
  assert.equal(summary.counts.workItems, 6)
  const next = { ...request, section: 'workers', after: summary.workers.cursor }
  const page = await read(next)
  assert.deepEqual(page.workers.items.map(item => item.reason), ['slot-queued', 'worker-background', 'environment-waiting'])
  assert.equal((await read({ ...next, after: page.workers.cursor })).workers.items[0].status, 'stopped')
  question.status = 'answered'
  delete pending.ticket.constraint
  Object.assign(pending.assignment, { id: 'replacement', generation: 'g2' })
  await assert.rejects(read(next), { code: 'WORK_VERSION_CHANGED' })
  const fresh = await read({ scope: 'conversation', limit: 20 })
  assert.equal(fresh.workers.counts.decision, 0)
  assert.equal(fresh.workers.counts.running, 2)
  assert.equal(fresh.workers.items.find(item => item.work.workItemId === 'question').work.generation, 'g2')
  assert.doesNotMatch(JSON.stringify(fresh.workers), /private-|sessionId|assignment-question/u)
  assert.equal((await read({ scope: 'all' })).workers, undefined)
})
