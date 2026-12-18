import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { readWorkerObservation } from './worker-observation.ts'
  export { Execution } from './execution.ts'
  export { WorkInputs } from './work-inputs.ts'
  export { prepareWorkerHandoff, pendingWorkerHandoff, commitWorkerHandoff, recordWorkerProgress, workerHandoffPrompt } from './worker-handoff.ts'
  export { WorkObservations } from './work-observations.ts'
  export { recordWorkCheckpoint } from './work-checkpoints.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?worker-observation', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { readWorkerObservation, WorkObservations, Execution, WorkInputs, recordWorkCheckpoint, prepareWorkerHandoff, pendingWorkerHandoff,
  commitWorkerHandoff, recordWorkerProgress, workerHandoffPrompt } = await import(entry).finally(() => loader.deregister())

const instanceId = 'product'
const binding = { instanceId, conversationId: 'main', mainId: 'owner', mainSessionId: 'primary', generation: 1 }
const link = { workBriefId: 'brief', workItemId: 'verify', ticketId: 'ticket' }
const request = { instanceId, conversationId: 'main', ...link }
const first = { id: 'first', ticketId: link.ticketId, generation: 'g1', sessionId: 'session-1', createdAt: 1, endedAt: 9,
  sessionStartSeq: 1, sessionEndSeq: 9, state: 'ended', environment: { id: 'desk', kind: 'local', root: 'C:\\project' } }
const second = { ...first, id: 'second', generation: 'g2', createdAt: 10, endedAt: 18, sessionStartSeq: 10, sessionEndSeq: 18 }
const current = { id: 'third', ticketId: link.ticketId, generation: 'g3', sessionId: 'session-2', createdAt: 20,
  state: 'running', runtimeToken: 'private-runtime', environment: { id: 'lab', deviceId: 'device-b', kind: 'remote', root: 'D:\\work' } }
const historyKey = (kind, id) => `${JSON.stringify([kind, link.ticketId])}:${id}`

function fixture() {
  const tables = {
    'main-state': { main: binding },
    'work-brief': { brief: { instanceId, id: 'brief', mainId: binding.mainId, sourceEventId: 'origin' } },
    'work-item': { verify: { id: 'verify', workBriefId: 'brief', sourceEventId: 'origin', goal: 'Check archive', constraints: '', acceptanceCriteria: '' } },
    'work-split': { brief: { workBriefId: 'brief', itemIds: ['verify', 'parallel'], sourceEventId: 'origin' } },
    'work-receipt': { verify: { ...link, status: 'accepted' } }, 'work-ticket': { ticket: link }, 'work-item-ticket': { verify: link },
    ticket: { ticket: { instanceId, id: 'ticket', triggerId: 'source', mandateId: 'mandate', state: 'open', directionVersion: 1 } },
    trigger: { source: { instanceId, id: 'source', text: 'Check archive', source: { kind: 'desktop' } } },
    mandate: { mandate: { instanceId, id: 'mandate', decisionId: 'decision' } },
    decision: { decision: { instanceId, id: 'decision', triggerId: 'source', outcome: 'accept' } },
    intent: { ticket: { instanceId, ticketId: 'ticket', state: 'running', reason: 'worker-running' } },
    assignment: { ticket: current },
    'assignment-history': Object.fromEntries([first, second, current].map(run => [historyKey('assignment-history', run.id), run])),
    'report-history': {},
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(tables[kind]?.[id]) },
    async insert(kind, id, value) {
      tables[kind] ??= {}
      assert.equal(tables[kind][id], undefined)
      tables[kind][id] = structuredClone(value)
    },
    async replace(kind, id, value) {
      if (!tables[kind]?.[id]) return false
      tables[kind][id] = structuredClone(value)
      return true
    },
    async remove(kind, id) {
      if (!tables[kind]?.[id]) return false
      return delete tables[kind][id]
    },
    async scan(kind, { limit, after = '' }) {
      const keys = Object.keys(tables[kind] ?? {}).filter(id => id > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(tables[kind][id]) }))
      return { items, ...(keys.length > limit ? { cursor: items.at(-1).id } : {}) }
    },
  }
  const storage = { transaction(id, run) { assert.equal(id, instanceId); return run(tx) } }
  const reads = []
  const sessions = { async readSessionEvents(sessionId) {
    reads.push(sessionId)
    return [
      { seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: 'internal instructions' }] } },
      { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Checking the archive' },
        { type: 'reasoning', text: 'optional reasoning' }] } } },
      { seq: 4, type: 'tool/call', data: { name: 'read_file', arguments: { path: 'private-argument' } } },
      { seq: 5, type: 'tool/call', data: { name: 'read_context_evidence' } },
      { seq: 6, type: 'tool/call', data: { name: 'shell' } },
      { seq: 12, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'later retry' }] } } },
    ]
  } }
  const observations = new WorkObservations(storage, instanceId, sessions, { history: async () => [] })
  const reader = { storage, binding, observations, remote: false, canReadTicket: trigger => !trigger.hidden,
    access: async () => ({ authorizeEvidence: async (_tx, scope, tool) => scope.ticketId === 'ticket' && tool !== 'shell' }) }
  const read = (values = {}) => readWorkerObservation({ ...request, ...values }, reader)
  return { read, tables, tx, reader, reads, sessions }
}

test('a retry shares a physical Session, a device switch creates another, and late reports stay with their run', async () => {
  const { read, tables, reads } = fixture()
  const late = { id: 'late', ticketId: 'ticket', assignmentId: first.id, sessionId: first.sessionId, directionVersion: 1,
    kind: 'ready', result: 'Old report', evidence: 'Verified on desk', artifacts: [{ path: 'old.txt', bytes: 5, sha256: 'abc' }],
    toolFacts: [{ tool: 'read_file', outcome: 'success', output: { content: 'private-output' } }], createdAt: 30 }
  tables['report-history'][historyKey('report-history', late.id)] = late
  tables.report = { ticket: late }
  const latest = await read()
  assert.deepEqual(latest.runs.map(run => [run.sessionNumber, run.current]), [[1, false], [1, false], [2, true]])
  assert.equal(latest.runs[2].environment.deviceId, 'device-b')
  assert.equal(latest.status, 'running')
  assert.doesNotMatch(JSON.stringify(latest), /private-runtime|Old report|old\.txt/u)
  const past = await read({ assignmentId: first.id, generation: 'g1', sessionId: first.sessionId })
  assert.equal(past.current, false)
  assert.equal(past.report.result, 'Old report')
  assert.equal(past.report.artifacts[0].path, 'old.txt')
  assert.doesNotMatch(JSON.stringify(past), /private-output/u)
  assert.equal((await read({ generation: 'g2' })).report, undefined)
  assert.deepEqual(reads, [])
})

test('only the selected run is read, sensitive events require authority and the detail preference', async () => {
  const { read, reader, reads } = fixture()
  const query = { generation: 'g1', process: true }
  const basic = await read(query)
  assert.deepEqual(basic.process.events.map(event => event.seq), [3, 4])
  assert.doesNotMatch(JSON.stringify(basic), /internal instructions|optional reasoning|private-argument|argumentKeys|later retry|shell/u)
  const expanded = await read({ ...query, thinking: true })
  assert.equal(expanded.process.events[0].thinking, 'optional reasoning')
  assert.deepEqual(expanded.process.events[1].argumentKeys, ['path'])
  reader.access = async () => ({ authorizeEvidence: () => false })
  assert.equal((await read(query)).process, undefined)
  reader.remote = true
  const remote = await read({ ...query, thinking: true })
  assert.equal(remote.visibility, 'summary')
  assert.doesNotMatch(JSON.stringify(remote), /private-runtime|device-b|project|root|checkpoint|process|evidence/u)
  assert.deepEqual(reads, ['session-1', 'session-1'])
})

test('recheck Ticket authority and both work indexes after a Session read and reject inconsistent addresses', async () => {
  const { read, tables, sessions, reads } = fixture()
  for (const input of [{ conversationId: 'other' }, { workItemId: 'parallel' }, { generation: 'g2', assignmentId: first.id },
    { assignmentId: current.id, sessionId: first.sessionId }]) await assert.rejects(read(input), { code: 'NOT_FOUND' })
  await assert.rejects(read({ process: true, remote: false }), { code: 'INVALID_INPUT' })
  assert.deepEqual(reads, [])
  sessions.readSessionEvents = async () => { tables.trigger.source.hidden = true; return [] }
  await assert.rejects(read({ process: true }), { code: 'SOURCE_NOT_AUTHORIZED' })
  tables.trigger.source.hidden = false
  sessions.readSessionEvents = async () => { tables['work-item-ticket'].verify = { ...link, ticketId: 'parallel' }; return [] }
  await assert.rejects(read({ process: true }), { code: 'NOT_FOUND' })
})

test('checkpoint validity follows the recorded direction and a matching failure survives without a plan', async () => {
  const { read, tables, tx } = fixture()
  await recordWorkCheckpoint(tx, { ticketId: 'ticket', stage: 'progress', assignmentId: current.id, decision: 'Archive opened' })
  const page = await read()
  assert.equal(page.checkpoint.decision, 'Archive opened')
  assert.equal(page.checkpoint.plan, undefined)
  tables.ticket.ticket.directionVersion++
  tables.intent.ticket = { ...tables.intent.ticket, state: 'pending', reason: 'worker-failed',
    failure: { assignmentId: current.id, message: 'Missing manifest', failedAt: 40 } }
  const failed = await read()
  assert.equal(failed.checkpoint, undefined)
  assert.equal(failed.status, 'failed')
  assert.deepEqual(failed.failures, ['Missing manifest'])
  assert.deepEqual((await read({ generation: 'g2' })).failures, [])
})

const timings = { preparedAt: 31, checkpointAt: 32, successorAt: 33 }
const successor = { ...current, id: 'child', sessionId: 'session-3', generation: 'g4', createdAt: 34, state: 'pending' }
const material = (page, field) => page.handoff.materials.find(row => row.field === field)

function addInput(tables, version, text) {
  const sourceEventId = `event-${version}`
  const digest = createHash('sha256').update(sourceEventId).digest('hex')
  const id = historyKey('work-input', digest)
  const ownerId = historyKey('work-ownership', digest)
  const input = { id, sourceEventId, instanceId, ticketId: 'ticket', directionVersion: version, ownership: 'worker', text, state: 'pending' }
  const owner = { id: ownerId, sourceEventId, inputId: id, instanceId, ticketId: 'ticket', state: 'owned' }
  tables['work-input'] ??= {}
  tables['work-input'][id] = input
  tables['work-ownership'] ??= {}
  tables['work-ownership'][ownerId] = owner
  tables.ticket.ticket.directionVersion = version
  return { input, owner }
}

function switchBinding(tables, input) {
  tables['assignment-history'][historyKey('assignment-history', current.id)] = { ...current, state: 'ended', sessionEndSeq: 35, endedAt: 34 }
  tables['assignment-history'][historyKey('assignment-history', successor.id)] = successor
  tables.assignment.ticket = successor
  return { id: historyKey('session-rollover', successor.sessionId), instanceId, ticketId: 'ticket',
    previousAssignmentId: current.id, previousSessionId: current.sessionId, assignmentId: successor.id, sessionId: successor.sessionId,
    forked: true, goal: 'Check archive', mandateId: 'mandate', directionVersion: input?.directionVersion ?? 1,
    ...(input ? { inputId: input.id } : {}), pendingInputs: Object.values(tables['work-input'] ?? {}).map(({ id, text, directionVersion }) =>
      ({ id, text, directionVersion })), evidence: { triggerId: 'source' }, reason: 'CONTEXT_WINDOW', createdAt: 34 }
}

test('a flushed successor survives interruption, switches once, and history reads never replay a turn or advance delivery', async () => {
  const { tx, read, tables, reads, reader } = fixture()
  tables['work-item'].verify.constraints = 'Preserve the manifest'
  const { input } = addInput(tables, 2, 'Check the signature')
  input.delivery = { assignmentId: current.id, sessionId: current.sessionId, persistedAt: 28, persistedSeq: 30 }
  await recordWorkCheckpoint(tx, { ticketId: 'ticket', stage: 'progress', assignmentId: current.id, decision: 'Manifest opened' })
  const prepare = () => prepareWorkerHandoff(tx, current, successor.sessionId, 35, timings, input.id)
  await prepare()
  await prepare()
  await assert.rejects(prepareWorkerHandoff(tx, current, 'other', 35, timings, input.id), { code: 'STALE_ASSIGNMENT' })
  const prepared = await read()
  assert.equal(prepared.handoff.automatic.stage, 'created')
  assert.equal(prepared.runs.length, 3)
  assert.equal(material(prepared, 'latest').state, 'persisted')
  assert.equal(Object.keys(tables['session-rollover']).filter(id => id.startsWith(historyKey('session-rollover', ''))).length, 0)
  const { input: later } = addInput(tables, 3, 'Keep this queued separately')
  const saved = await pendingWorkerHandoff(tx, structuredClone(current))
  assert.equal(saved.sessionId, successor.sessionId)
  assert.equal(saved.inputId, input.id)
  assert.equal(saved.throughSeq, 35)
  assert.doesNotMatch(JSON.stringify(saved), /private-runtime/u)
  const rollover = switchBinding(tables, input)
  await commitWorkerHandoff(tx, current, successor, rollover)
  await commitWorkerHandoff(tx, current, successor, rollover)
  assert.deepEqual(Object.keys(tables['session-rollover']), [rollover.id])
  assert.equal(await pendingWorkerHandoff(tx, current), undefined)
  await assert.rejects(prepare(), { code: 'STALE_ASSIGNMENT' })
  const prompt = workerHandoffPrompt(tables['session-rollover'][rollover.id])
  assert.match(prompt, /Preserve the manifest/u)
  assert.doesNotMatch(prompt, /Keep this queued separately|private-runtime/u)
  assert.equal(workerHandoffPrompt(rollover), '')
  const switched = await read()
  assert.equal(switched.handoff.automatic.stage, 'switched')
  assert.equal(switched.handoff.authority, 'inactive')
  assert.equal(switched.handoff.automatic.directionVersion, 2)
  assert.equal(switched.handoff.currentDirection, 3)
  assert.equal(material(switched, 'input').state, 'included')
  assert.equal(material(switched, 'latest').state, 'queued')
  assert.equal(material(switched, 'checkpoint').state, 'stale')
  assert.equal(material(switched, 'completed').state, 'missing')
  assert.deepEqual(switched.runs.slice(-2).map(row => [row.arrangementNumber, row.sessionGeneration]), [[3, 1], [3, 2]])
  tables.assignment.ticket = { ...successor, state: 'running' }
  await recordWorkerProgress(tx, current, { code: 'LATE_FAILURE' })
  await recordWorkerProgress(tx, { ...successor, generation: current.generation }, { endSeq: 38 })
  await recordWorkerProgress(tx, successor, { endSeq: 35 })
  assert.equal((await read()).handoff.automatic.stage, 'switched')
  await recordWorkerProgress(tx, successor, { endSeq: 41 })
  await recordWorkerProgress(tx, successor, { endSeq: 46 })
  await recordWorkerProgress(tx, successor, { code: 'OLD_ERROR' })
  const report = { id: 'result', ticketId: 'ticket', assignmentId: successor.id, sessionId: successor.sessionId, directionVersion: 3,
    kind: 'ready', result: 'Verified signature', evidence: 'SHA checked', artifacts: [], toolFacts: [], createdAt: 50 }
  tables.intent.ticket = { ...tables.intent.ticket, state: 'ready', reason: 'ready-report' }
  tables.report = { ticket: report }
  tables['report-history'][historyKey('report-history', report.id)] = report
  later.delivery = { assignmentId: successor.id, sessionId: successor.sessionId, completedAt: 50, outcome: 'ready' }
  later.state = 'delivered'
  await recordWorkCheckpoint(tx, { ticketId: 'ticket', stage: 'plan', assignmentId: successor.id })
  await recordWorkCheckpoint(tx, { ticketId: 'ticket', stage: 'completed', assignmentId: successor.id })
  const before = structuredClone(tables)
  const page = await read()
  assert.equal(page.handoff.automatic.stage, 'confirmed')
  assert.equal(page.handoff.automatic.progress.endSeq, 41)
  assert.equal(page.handoff.automatic.failure, undefined)
  assert.equal(page.handoff.authority, 'inactive')
  assert.equal(material(page, 'completed').state, 'recorded')
  assert.equal(material(page, 'latest').state, 'ready')
  assert.equal(material(page, 'report').text, 'Verified signature')
  assert.equal(material(page, 'evidence').text, 'SHA checked')
  const history = await read({ generation: current.generation })
  assert.equal(history.handoff.currentStatus, 'reported')
  assert.equal(history.report, undefined)
  assert.equal(history.handoff.automatic.progress.endSeq, 41)
  assert.equal(page.runs.filter(row => row.current).length, 1)
  assert.deepEqual(tables, before)
  assert.deepEqual(reads, [])
  reader.remote = true
  assert.doesNotMatch(JSON.stringify(await read()), /private-runtime|Verify signature|SHA checked|Preserve the manifest|queued separately|checkpoint|evidence|device-b|throughSeq/u)
})

test('stops, handbacks, completed reports and changing input ownership block prepared takeover before and during the swap', async () => {
  const { tx, tables, read } = fixture()
  const { input, owner } = addInput(tables, 2, 'Review the manifest')
  input.delivery = { assignmentId: current.id, sessionId: current.sessionId, sentAt: 21 }
  await prepareWorkerHandoff(tx, current, successor.sessionId, 35, timings, input.id)
  tables.ticket.ticket.constraint = { kind: 'stopped', stopId: 'stop' }
  assert.equal(await pendingWorkerHandoff(tx, current), undefined)
  const historical = await read({ generation: first.generation })
  assert.equal(historical.handoff.constraint, 'stopped')
  assert.equal(historical.handoff.authority, 'inactive')
  tables.ticket.ticket.constraint = { kind: 'waiting-human', attentionId: 'question' }
  tables.attention = { question: { id: 'question', instanceId, ticketId: 'ticket', assignmentId: current.id,
    sessionId: current.sessionId, directionVersion: 2, question: 'Keep the archive?', status: 'waiting' } }
  assert.equal(await pendingWorkerHandoff(tx, current), undefined)
  assert.equal(material(await read(), 'question').text, 'Keep the archive?')
  delete tables.ticket.ticket.constraint
  tables.report = { ticket: { ticketId: 'ticket', assignmentId: current.id, sessionId: current.sessionId, inputId: input.id } }
  assert.equal(await pendingWorkerHandoff(tx, current), undefined)
  delete tables.report
  input.delivery.completedAt = 32
  assert.equal(await pendingWorkerHandoff(tx, current), undefined)
  delete input.delivery.completedAt
  assert.equal((await pendingWorkerHandoff(tx, current)).sessionId, successor.sessionId)
  owner.state = 'handed-back'
  assert.equal(await pendingWorkerHandoff(tx, current), undefined)
  assert.equal(material(await read(), 'latest').state, 'handed-back')
  const rollover = switchBinding(tables, input)
  await assert.rejects(commitWorkerHandoff(tx, current, successor, rollover), { code: 'STALE_ASSIGNMENT' })
  assert.equal(tables['session-rollover'][rollover.id], undefined)
})

test('confirmed transitions separate retry, migration and Host recovery from a fork even on a reused Session', async () => {
  const { tables, read, tx } = fixture()
  const retryId = historyKey('retry-decision', 'retry')
  tables['retry-decision'] = { [retryId]: { id: retryId, instanceId, ticketId: 'ticket', previousAssignmentId: first.id,
    previousGeneration: first.generation, assignmentId: second.id, sessionId: first.sessionId, reason: 'RETRY_REQUESTED' } }
  const moveId = historyKey('handoff-history', '0000000000000020:move')
  tables['handoff-history'] = { [moveId]: { id: 'move', instanceId, ticketId: 'ticket', sourceAssignmentId: second.id,
    sourceGeneration: second.generation, targetAssignmentId: current.id, targetGeneration: current.generation, state: 'completed' } }
  const rollover = switchBinding(tables)
  tables['session-rollover'] = { [rollover.id]: rollover }
  const recovered = { ...successor, id: 'recovered', generation: 'g5', createdAt: 35, state: 'running',
    recovery: { previousAssignmentId: successor.id, reason: 'HOST_REPLACED', takeoverId: 'takeover' } }
  tables['assignment-history'][historyKey('assignment-history', recovered.id)] = recovered
  tables.assignment.ticket = recovered
  const page = await read({ generation: successor.generation })
  assert.deepEqual(page.runs.map(row => row.change), [undefined, 'retry', 'migration', 'rollover', 'takeover'])
  assert.deepEqual(page.runs.map(row => row.arrangementNumber), [1, 2, 3, 3, 4])
  assert.equal(page.handoff.automatic.stage, 'switched')
  assert.equal(page.handoff.automatic.timing, undefined)
  assert.equal(material(page, 'checkpoint').state, 'missing')
  rollover.previousSessionId = first.sessionId
  const partial = await read({ generation: successor.generation })
  assert.equal(partial.handoff.automatic, undefined)
  assert.equal(partial.handoff.partial, true)
  await recordWorkerProgress(tx, recovered, { endSeq: 50 })
  assert.equal(rollover.continuity, undefined)
})

test('a failed switch preserves the last saved stage, and a restricted observer only sees the binding summary', async () => {
  const { tx, tables, reader, read } = fixture()
  tables['work-item'].verify.constraints = 'Restricted text'
  await prepareWorkerHandoff(tx, current, successor.sessionId, 35, timings)
  await recordWorkerProgress(tx, current, { code: 'Host failure with sensitive text' })
  assert.equal(await pendingWorkerHandoff(tx, current), undefined)
  const page = await read()
  assert.equal(page.handoff.automatic.stage, 'created')
  assert.equal(page.handoff.automatic.failure.code, 'WORKER_FAILED')
  reader.access = async () => ({ authorizeEvidence: () => false })
  const limited = await read()
  assert.equal(limited.visibility, 'restricted')
  assert.equal(limited.handoff.materials, undefined)
  assert.doesNotMatch(JSON.stringify(limited), /Restricted text|Host failure|throughSeq|device-b|private-runtime|session-3/u)
})

test('only a confirmed Host takeover can continue the first successor progress on a reused physical Session', async () => {
  const { tx, tables, read } = fixture()
  await prepareWorkerHandoff(tx, current, successor.sessionId, 35, timings)
  const rollover = switchBinding(tables)
  await commitWorkerHandoff(tx, current, successor, rollover)
  const another = { ...successor, id: 'new-run', generation: 'g5', state: 'running', createdAt: 39, runtimeToken: 'new-host' }
  tables.assignment.ticket = another
  tables['assignment-history'][historyKey('assignment-history', another.id)] = another
  await recordWorkerProgress(tx, another, { endSeq: 40 })
  await recordWorkerProgress(tx, successor, { endSeq: 41 })
  assert.equal((await read({ generation: successor.generation })).handoff.automatic.stage, 'switched')
  another.recovery = { previousAssignmentId: successor.id, reason: 'HOST_REPLACED', takeoverId: 'takeover' }
  tables['assignment-history'][historyKey('assignment-history', successor.id)] = { ...successor, state: 'ended' }
  await recordWorkerProgress(tx, another, { endSeq: 42 })
  const result = await read()
  assert.equal(result.runs.at(-1).change, 'takeover')
  assert.equal(result.handoff.automatic.stage, 'confirmed')
  assert.equal(result.handoff.automatic.progress.assignmentId, another.id)
  assert.equal((await read({ generation: successor.generation })).handoff.automatic.progress.endSeq, 42)
})

test('committed handoffs remain idempotent after execution advances and reject altered immutable facts', async () => {
  const { tx, tables } = fixture()
  await prepareWorkerHandoff(tx, current, successor.sessionId, 35, timings)
  const rollover = switchBinding(tables)
  await commitWorkerHandoff(tx, current, successor, rollover)
  tables.assignment.ticket = { ...successor, state: 'running' }
  await recordWorkerProgress(tx, successor, { endSeq: 40 })
  const before = structuredClone(tables)
  await commitWorkerHandoff(tx, current, successor, structuredClone(rollover))
  assert.deepEqual(tables, before)
  for (const changed of [{ directionVersion: 9 }, { goal: 'Changed' }, { pendingInputs: [{ id: 'x', text: 'x', directionVersion: 1 }] },
    { evidence: { triggerId: 'other' } }, { forked: false }]) {
    await assert.rejects(commitWorkerHandoff(tx, current, successor, { ...rollover, ...changed }), { code: 'STALE_ASSIGNMENT' })
  }
  tables['assignment-history'][historyKey('assignment-history', successor.id)] = { ...successor, state: 'ended' }
  tables.assignment.ticket = { ...current, id: 'later', generation: 'later' }
  await commitWorkerHandoff(tx, current, successor, rollover)
  await assert.rejects(commitWorkerHandoff(tx, current, { ...successor, expectedPairedAt: 9 }, rollover), { code: 'STALE_ASSIGNMENT' })
})

test('durable stops block late progress before the assignment and ticket constraint catch up', async () => {
  const { tx, tables, read } = fixture()
  await prepareWorkerHandoff(tx, current, successor.sessionId, 35, timings)
  const rollover = switchBinding(tables)
  await commitWorkerHandoff(tx, current, successor, rollover)
  tables.assignment.ticket = { ...successor, state: 'running' }
  tables['stop-head'] = { [JSON.stringify(['stop-head', 'ticket'])]: { stopId: 'stop' } }
  for (const row of [undefined, { id: 'stop', instanceId, ticketId: 'other', resumedAt: 80 },
    { id: 'stop', instanceId, ticketId: 'ticket', assignmentId: successor.id, state: 'stopping' }]) {
    tables['stop-state'] = row ? { stop: row } : {}
    await recordWorkerProgress(tx, successor, { endSeq: 40 })
    await recordWorkerProgress(tx, successor, { code: 'LATE_FAILURE' })
    const page = await read()
    assert.equal(page.status, 'stopping')
    assert.equal(page.handoff.constraint, 'stopped')
    assert.equal(page.handoff.authority, 'inactive')
    assert.equal(page.handoff.automatic.stage, 'switched')
    assert.equal(page.handoff.automatic.failure, undefined)
  }
  tables['stop-state'].stop = { id: 'stop', instanceId, ticketId: 'ticket', resumedAt: 80 }
  await recordWorkerProgress(tx, successor, { endSeq: 45 })
  assert.equal((await read()).handoff.automatic.stage, 'confirmed')
})

test('a Host replacement reuses the flushed successor only through the verified predecessor binding', async () => {
  const { tx, tables, read } = fixture()
  const { input } = addInput(tables, 2, 'Placeholder')
  input.delivery = { assignmentId: current.id, sessionId: current.sessionId, persistedAt: 28, persistedSeq: 30 }
  await prepareWorkerHandoff(tx, current, successor.sessionId, 35, { ...timings, ignored: 'omit' }, input.id)
  const recovered = { ...current, id: 'recovered', generation: 'recovered', state: 'pending', runtimeToken: 'new-host',
    recovery: { reason: 'HOST_REPLACED', previousAssignmentId: current.id, takeoverId: 'takeover' } }
  tables['assignment-history'][historyKey('assignment-history', current.id)] = { ...current, state: 'ended', sessionEndSeq: 35 }
  tables['assignment-history'][historyKey('assignment-history', recovered.id)] = recovered
  tables.assignment.ticket = recovered
  tables.intent.ticket.reason = 'recovery-pending'
  const saved = await pendingWorkerHandoff(tx, recovered)
  assert.equal(saved.sessionId, successor.sessionId)
  assert.deepEqual(saved.timing, timings)
  assert.equal((await read()).handoff.automatic.stage, 'created')
  assert.equal(await pendingWorkerHandoff(tx, { ...recovered, runtimeToken: 'old-host' }), undefined)
  tables.assignment.ticket = { ...recovered, expectedPairedAt: 8 }
  assert.equal(await pendingWorkerHandoff(tx, tables.assignment.ticket), undefined)
  tables.assignment.ticket = { ...recovered, recovery: undefined }
  assert.equal(await pendingWorkerHandoff(tx, tables.assignment.ticket), undefined)
  tables.assignment.ticket = successor
  tables['assignment-history'][historyKey('assignment-history', recovered.id)] = { ...recovered, state: 'ended', sessionEndSeq: 35 }
  tables['assignment-history'][historyKey('assignment-history', successor.id)] = successor
  const rollover = { ...switchBinding(tables, input), previousAssignmentId: recovered.id, previousSessionId: recovered.sessionId }
  await commitWorkerHandoff(tx, recovered, successor, rollover)
  assert.deepEqual(Object.keys(tables['session-rollover']), [rollover.id])
  assert.equal(tables['session-rollover'][rollover.id].continuity.previousGeneration, recovered.generation)
})

function recoveryFixture() {
  const result = fixture()
  const { tables, reader, sessions } = result
  const run = { ...current, environment: first.environment }
  tables.assignment.ticket = run
  tables['assignment-history'][historyKey('assignment-history', run.id)] = run
  tables.trigger.source.source.actorId = 'local'
  const effects = new Map()
  const queue = {
    async enqueue(_tx, request) { effects.set(request.key, request) },
    async cancel(_tx, request) { effects.delete(request.key) },
    async hasUnknownScopeInTransaction() { return false },
  }
  const inputs = new WorkInputs(reader.storage, instanceId, { allowedActorIds: ['local'] }, {}, queue.enqueue)
  const environment = { kind: 'local', config: { ...first.environment, permissions: ['read'] } }
  const execution = new Execution(reader.storage, instanceId, queue, sessions, inputs, { current: async () => undefined }, {},
    ['local'], [environment], undefined, undefined, undefined, undefined, {}, {}, {})
  return { ...result, run, effects, execution }
}

test('startup switches a flushed fork exactly once, preserves the unread boundary and fences late executors', async () => {
  const { tables, tx, execution, run, effects, reads, read } = recoveryFixture()
  const { input } = addInput(tables, 2, 'Keep the archive')
  input.delivery = { assignmentId: run.id, sessionId: run.sessionId, attempts: 1, persistedAt: 25 }
  tables['pending-input'] = { [historyKey('pending-input', 'queued')]: { ticketId: run.ticketId, inputId: input.id } }
  const point = await recordWorkCheckpoint(tx, { ticketId: run.ticketId, stage: 'progress', assignmentId: run.id, decision: 'Archive checked' })
  await prepareWorkerHandoff(tx, run, successor.sessionId, 35, timings, input.id)
  await execution.recoverInputs()
  const next = tables.assignment.ticket
  assert.equal(next.sessionId, successor.sessionId)
  assert.notEqual(next.generation, run.generation)
  assert.equal(tables['assignment-history'][historyKey('assignment-history', run.id)].sessionEndSeq, 35)
  const binding = tables['session-rollover'][historyKey('session-rollover', next.sessionId)]
  assert.equal(binding.continuity.checkpoint.id, point.id)
  assert.equal(binding.inputId, input.id)
  await execution.recoverInputs()
  await execution.failWorkerAssignment(run.ticketId, run, new Error('late error'))
  assert.equal(await execution.rolloverSession(run.ticketId, run, tables.trigger.source, 'late-session', input), false)
  assert.deepEqual(tables.assignment.ticket, next)
  assert.equal(Object.keys(tables['session-rollover']).length, 1)
  assert.deepEqual([...effects.keys()], ['followup:' + input.id])
  assert.equal(tables.intent.ticket.reason, 'context-rollover')
  await read({ assignmentId: run.id, generation: run.generation, sessionId: run.sessionId })
  assert.deepEqual(reads, [])
})

test('restart keeps a human stop and reconciles a committed report with one durable notice', async () => {
  const stopped = recoveryFixture()
  await prepareWorkerHandoff(stopped.tx, stopped.run, successor.sessionId, 35, timings)
  stopped.tables.ticket.ticket.constraint = { kind: 'stopped', stopId: 'stop' }
  await stopped.execution.recoverInputs()
  assert.equal(stopped.effects.size, 0)
  assert.equal(stopped.tables.assignment.ticket.id, stopped.run.id)
  const { tables, run, effects, execution } = recoveryFixture()
  const report = { id: 'finished', kind: 'ready', ticketId: run.ticketId, assignmentId: run.id, sessionId: run.sessionId,
    result: 'Verified', evidence: 'Archive', directionVersion: 1, createdAt: 32 }
  tables.report = { ticket: report }
  assert.equal((await execution.takeOverTicket(run.ticketId, 'restart')).outcome, 'ended')
  assert.equal(await execution.finishInterruptedReport(run), false)
  assert.equal(tables.intent.ticket.reason, 'ready-report')
  assert.deepEqual([...effects.keys()], [report.id])
  assert.equal(effects.get(report.id).stream, 'notice')
})
