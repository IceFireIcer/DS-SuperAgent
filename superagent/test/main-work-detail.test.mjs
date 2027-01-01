import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../dist/index.js'

const target = { instanceId: 'personal', conversationId: 'review', mainId: 'main-review', workBriefId: 'brief',
  workItemId: 'check', ticketId: 'ticket' }
const source = { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] }
const prefix = 'main-conversation:review:'
const messageKey = `${prefix}0000000000000007`

function fixture() {
  const { instanceId, mainId, conversationId, workBriefId, workItemId, ticketId } = target
  const environment = { id: 'device', kind: 'remote', deviceId: 'test-machine', root: 'D:\\review' }
  const link = { workBriefId, workItemId, ticketId }
  const brief = { id: workBriefId, instanceId, mainId, mainMessageId: 'request', goal: 'Prepare a release',
    constraints: 'Desktop', acceptanceCriteria: 'All systems checked', sourceEventId: 'request-event', target: 'auto',
    evidence: { kind: 'main-message', id: 'request' }, authorization: { ...source, kind: 'authorized-main-actor' },
    workspace: { instanceId, workspaceId: 'ws', workspaceName: 'Apps', projectId: 'app', projectName: 'Desktop',
      environment, directory: environment.root } }
  const assignment = { id: 'assignment', generation: 'g2', sessionId: 'worker', ticketId, state: 'running', environment }
  const note = { instanceId, ...link, mainId, id: 'note', text: 'Keep Windows 10 support', originalSourceEventId: brief.sourceEventId,
    directionVersion: 2, attachment: 'attached', createdAt: 2, source: { kind: 'main-message', id: 'follow-up' } }
  const records = {
    'main-state': { [`${prefix}main`]: { instanceId, mainId, conversationId, mainSessionId: 'session', generation: 1 } },
    'main-conversation': { review: { mainId, conversationId, title: 'Review' } },
    'main-message-command': { [`${prefix}request`]: { commandKey: 'submit' } },
    'main-command': { [`${prefix}submit`]: { messageId: 'request', userSequence: 7 } },
    'main-message': { [messageKey]: { id: 'request', role: 'user', sequence: 7, text: 'The full private input' } },
    'work-brief': { brief },
    'work-split': { brief: { id: workBriefId, workBriefId, sourceEventId: brief.sourceEventId, itemIds: [workItemId] } },
    'work-item': { check: { id: workItemId, workBriefId, sourceEventId: brief.sourceEventId, position: 0,
      goal: 'Verify the build', constraints: 'Windows', acceptanceCriteria: 'Run the app' } },
    'work-ticket': { ticket: { ...link } }, 'work-item-ticket': { check: { ...link } },
    'work-receipt': { check: { ...link, status: 'accepted', nextStep: 'Check the package' } },
    'work-follow-up': { '["work-follow-up","check"]:1': note,
      '["work-follow-up","check"]:2': { ...note, text: 'Stale request', directionVersion: 1, createdAt: 3 },
      '["work-follow-up","check"]:3': { ...note, text: 'Unrelated request', ticketId: 'other', createdAt: 4 } },
    ticket: { ticket: { id: ticketId, instanceId, directionVersion: 2, state: 'open', triggerId: 'trigger' } },
    trigger: { trigger: { id: 'trigger', instanceId, text: 'Run checks', source: { ...source, kind: 'desktop' } } },
    intent: { ticket: { id: ticketId, instanceId, ticketId, state: 'running', reason: 'worker-running' } },
    assignment: { ticket: assignment }, 'assignment-history': { '["assignment-history","ticket"]:1': assignment },
    client: { reader: { id: 'reader', grants: [{ instanceId, capabilities: ['read'] }] } },
  }
  const writes = []
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(records[kind]?.[id]) },
    async scan(kind, { after, limit }) {
      const rows = records[kind] ?? {}
      const ids = Object.keys(rows).sort().filter(id => !after || id > after).slice(0, limit)
      return { items: ids.map(id => ({ id, value: structuredClone(rows[id]) })) }
    },
    async list(kind, limit) { return (await tx.scan(kind, { limit })).items.map(entry => entry.value) },
    async insert(kind, id, value) {
      assert.equal(records[kind]?.[id], undefined)
      writes.push({ kind, id, value })
      records[kind] ??= {}
      records[kind][id] = structuredClone(value)
    },
    async replace(kind, id, value) {
      if (!records[kind]?.[id]) return false
      writes.push({ kind, id, value })
      records[kind][id] = structuredClone(value)
      return true
    },
  }
  const storage = { transaction: async (instance, operation) => {
    assert.equal(instance, instanceId)
    return operation(tx)
  } }
  const sessions = {
    mainRoute: { provider: 'mock', model: 'main' },
    setMainProfile() {}, setRoutes() {}, setRoleInstructions() {},
    run: () => assert.fail('Reading work must not call a model'),
  }
  const engine = new Engine(storage, instanceId, source, {}, sessions)
  return { records, tx, writes, read: (overrides = {}, client) => engine.getMainWorkDetail({ ...target, ...overrides }, client) }
}

test('the Engine reads the current item, direction, assignment and original project without advancing work', async () => {
  const { read, writes } = fixture()
  const detail = await read()
  assert.equal(detail.goal, 'Verify the build')
  assert.equal(detail.briefGoal, 'Prepare a release')
  assert.equal(detail.constraints, 'Windows')
  assert.equal(detail.acceptanceCriteria, 'Run the app')
  assert.equal(detail.nextStep, 'Check the package')
  assert.equal(detail.directionVersion, 2)
  assert.deepEqual(detail.direction, { text: 'Keep Windows 10 support', status: 'queued' })
  assert.equal(detail.assignment.sessionId, 'worker')
  assert.equal(detail.assignment.revision, 1)
  assert.equal(detail.environment.root, 'D:\\review')
  assert.equal(detail.project.projectName, 'Desktop')
  assert.equal(detail.messageId, 'request')
  assert.equal(detail.messageSequence, 7)
  const remote = await read({}, 'reader')
  assert.deepEqual(remote.environment, { id: 'device', kind: 'remote' })
  assert.doesNotMatch(JSON.stringify(remote), /test-machine|private input|D:|Stale request|Unrelated request/u)
  // The shared snapshot refreshes empty job and subagent history indexes on read.
  for (const { kind, id, value } of writes) {
    if (kind === 'host-lease') continue
    assert.equal(kind, 'background')
    if (id === JSON.stringify(['subagent-history', target.ticketId])) {
      assert.deepEqual(value, { ticketId: target.ticketId, ids: [], activeCount: 0 })
    } else {
      assert.equal(id, JSON.stringify(['job-history', target.ticketId]))
      assert.deepEqual(value, { ticketId: target.ticketId, ids: [] })
    }
  }
})

test('a broken, non-user or unrelated message link cannot navigate to another input', async () => {
  const { read, records } = fixture()
  const message = records['main-message'][messageKey]
  for (const difference of [{ id: 'different' }, { sequence: 8 }, { role: 'main' }]) {
    records['main-message'][messageKey] = { ...message, ...difference }
    assert.equal((await read()).messageId, undefined)
  }
  records['main-message'][messageKey] = message
  records['work-brief'].brief.evidence.id = 'sibling'
  assert.equal((await read()).messageId, undefined)
  records['work-brief'].brief.evidence.id = message.id
  delete records['main-message-command'][`${prefix}request`]
  assert.equal((await read()).messageId, undefined)
})

test('foreign targets, invalid split membership and broken ticket indexes are unavailable', async () => {
  const { read, records } = fixture()
  await assert.rejects(read({ instanceId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  for (const key of ['conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId']) {
    await assert.rejects(read({ [key]: 'other' }), { code: 'NOT_FOUND' })
  }
  for (const [kind, id, field] of [['work-ticket', 'ticket', 'workItemId'], ['work-item-ticket', 'check', 'ticketId'],
    ['work-split', 'brief', 'sourceEventId'], ['work-item', 'check', 'id'], ['work-receipt', 'check', 'workBriefId']]) {
    const row = records[kind][id]
    const prior = row[field]
    row[field] = 'other'
    await assert.rejects(read(), { code: 'NOT_FOUND' })
    row[field] = prior
  }
})

test('access and execution are rechecked after the ticket snapshot, including a same-generation stop', async () => {
  for (const [change, code] of [
    [records => { records.client.reader.revokedAt = 1 }, 'CLIENT_REVOKED'],
    [records => { records.client.reader.grants = [] }, 'INSTANCE_NOT_AUTHORIZED'],
    [records => { records.ticket.ticket.directionVersion++ }, 'WORK_VERSION_CHANGED'],
    [records => { records.assignment.ticket.state = 'stopping' }, 'WORK_VERSION_CHANGED'],
    [records => { records.assignment.ticket.generation = 'new' }, 'WORK_VERSION_CHANGED'],
    [records => { records.intent.ticket.reason = 'worker-idle' }, 'WORK_VERSION_CHANGED'],
    [records => { records.ticket.ticket.constraint = { kind: 'stopped' } }, 'WORK_VERSION_CHANGED'],
    [records => { records['work-receipt'].check.status = 'rejected' }, 'WORK_VERSION_CHANGED'],
  ]) {
    const { read, records, tx } = fixture()
    const get = tx.get
    let reads = 0
    tx.get = async (kind, id) => {
      if (kind === 'client' && ++reads === 2) change(records)
      return get(kind, id)
    }
    await assert.rejects(read({}, 'reader'), { code })
  }
})

test('a late report from an earlier direction cannot replace the verified current result', async () => {
  const { records, tx, read } = fixture()
  records.intent.ticket = { ...records.intent.ticket, state: 'ready', reason: 'ready-report' }
  records.assignment.ticket.state = 'ended'
  records.report = { ticket: { id: 'result', ticketId: 'ticket', assignmentId: 'assignment', sessionId: 'worker',
    kind: 'ready', directionVersion: 2, evidence: 'Verified', result: 'Done', artifacts: [], createdAt: 5 } }
  assert.equal((await read()).verification, 'evidence')
  const get = tx.get
  let reads = 0
  tx.get = async (kind, id) => {
    if (kind === 'client' && ++reads === 2) records.report.ticket.directionVersion = 1
    return get(kind, id)
  }
  await assert.rejects(read({}, 'reader'), { code: 'WORK_VERSION_CHANGED' })
  assert.equal((await read()).verification, 'stale')
})

test('a missing receipt preserves the work item without claiming its execution, and routing can have linked indexes', async () => {
  const { read, records } = fixture()
  delete records['work-receipt'].check
  const missing = await read({ ticketId: undefined })
  assert.equal(missing.intake, 'missing')
  assert.equal(missing.goal, 'Verify the build')
  assert.equal(missing.assignment, undefined)
  assert.equal(missing.ticketId, undefined)
  records['work-receipt'].check = { workBriefId: 'brief', workItemId: 'check', status: 'routing', nextStep: 'Establish the item' }
  const routing = await read()
  assert.equal(routing.ticketId, target.ticketId)
  assert.equal(routing.intake, 'routing')
  assert.equal(routing.assignment, undefined)
})

test('an unsplit legacy delegation keeps its own requirements and can lack an original link or ticket', async () => {
  const { records, read } = fixture()
  delete records['work-split'].brief
  delete records['main-command'][`${prefix}submit`]
  records['work-receipt'].brief = { workBriefId: 'brief', status: 'routing', nextStep: 'Plan work' }
  const detail = await read({ workItemId: 'brief', ticketId: undefined })
  assert.equal(detail.goal, detail.briefGoal)
  assert.equal(detail.messageId, undefined)
  assert.equal(detail.ticketId, undefined)
  assert.equal(detail.directionVersion, undefined)
  assert.equal(detail.nextStep, 'Plan work')
})
