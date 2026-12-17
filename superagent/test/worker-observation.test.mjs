import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { readWorkerObservation } from './worker-observation.ts'
  export { WorkObservations } from './work-observations.ts'
  export { recordWorkCheckpoint } from './work-checkpoints.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?worker-observation', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { readWorkerObservation, WorkObservations, recordWorkCheckpoint } = await import(entry).finally(() => loader.deregister())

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
