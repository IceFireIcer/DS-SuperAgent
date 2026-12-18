import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { readContextEvidenceChain } from './context-evidence-chain.ts'
  export { ContextObservations } from './context-observations.ts'
  export { ContextEvidence } from './context-evidence.ts'
  export { recordWorkCheckpoint } from './work-checkpoints.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?context-evidence-chain', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { ContextEvidence, ContextObservations, readContextEvidenceChain, recordWorkCheckpoint } =
  await import(entry).finally(() => loader.deregister())

const instanceId = 'fixture'
const address = { instanceId, conversationId: 'main' }
const original = 'Check the archive 原始输入'
const message = { id: 'message', role: 'user', sequence: 1, text: original }
const scope = { role: 'main', sessionId: 'primary', generation: 1 }

function fixture() {
  const tables = {
    'main-state': { main: { instanceId, mainId: 'owner', mainSessionId: scope.sessionId, generation: 1, conversationId: 'main' } },
    'main-message-command': { message: { commandKey: 'command' } },
    'main-command': { command: { messageId: message.id, userSequence: 1, run: scope } },
    'main-message': { '0000000000000001': message },
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(tables[kind]?.[id]) },
    async insert(kind, id, value) {
      tables[kind] ??= {}
      assert.equal(tables[kind][id], undefined)
      tables[kind][id] = structuredClone(value)
    },
    async scan(kind, { after = '', limit }) {
      const keys = Object.keys(tables[kind] ?? {}).filter(id => id > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(tables[kind][id]) }))
      return { items, ...(keys.length > limit ? { cursor: items.at(-1).id } : {}) }
    },
  }
  const storage = { transaction(id, run) { assert.equal(id, instanceId); return run(tx) } }
  const contexts = new ContextObservations(storage, instanceId)
  const target = { role: 'main', mainId: 'owner', reader: { ...scope, conversationId: 'main' }, ranges: [{ ...scope, current: true }] }
  const resolve = async () => target
  const access = { authorizeEvidence: () => true, authorizeCheckpoint: () => true, currentCapabilities: [{ kind: 'mcp', name: 'current' }] }
  const observations = { contextTarget: resolve,
    context: (request, access) => contexts.page(request, access, resolve),
    contextEvidence: (request, access) => contexts.evidence(request, access, resolve) }
  const read = (params, originalInput) => readContextEvidenceChain({ ...address, ...params }, { storage, observations, access, originalInput })
  return { read, access, contexts, target, observations, tables, tx, storage }
}

function pair(name, args, body, seq) {
  const toolCallId = 'tool-' + seq
  return [{ type: 'tool/call', seq, data: { id: toolCallId, name, arguments: args } },
    { type: 'tool/result', seq: seq + 1, data: { message: { toolCallId, content: [{ type: 'text', text: JSON.stringify(body) }] } } }]
}

test('only successful paired results are reads, references and summaries stay distinct, capabilities retain their own time', async () => {
  const { read, storage, contexts, observations, access, tables } = fixture()
  const store = new ContextEvidence(storage, instanceId).bind(scope, () => true)
  const spill = await store.store('reply 你好', 'read_file')
  const result = await store.read({ id: spill.id, maxBytes: 6 })
  const unused = await store.store('reference only', 'read_file')
  const memory = { id: 'memo', revision: 2, text: 'visible', status: 'active', scope: { kind: 'main' } }
  tables['product-memory'] = { memo: memory }
  const recall = [{ tool: 'read_memory', id: 'memo', revision: 2, scope: 'main', summary: 'summary' },
    { tool: 'read_memory', id: 'lost', revision: 3 }].map(value => JSON.stringify(value))
  const events = [{ type: 'user/message', seq: 1, data: { id: message.id } },
    ...pair('read_context_evidence', { id: spill.id }, result, 2),
    ...pair('read_memory', { id: 'memo' }, { id: 'memo', revision: 2, text: 'visible',
      pagination: { totalBytes: 7, returnedBytes: 7, truncated: false } }, 4),
    ...pair('read_project_index', { id: 'absent' }, {}, 6).slice(0, 1)]
  await contexts.record({ scope, startSeq: 1, endSeq: 6, events, recall,
    evidence: [spill, unused].map(row => ({ ...row, source: 'read_file' })),
    configuredCapabilities: [{ kind: 'skill', name: '仅配置' }], active: [{ kind: 'mcp', name: 'loaded' }] })
  const page = await observations.context(address, access)
  const turnId = page.items[0].id
  assert.equal(page.items[0].usage.evidence, undefined)
  const chain = await read({ turnId })
  assert.deepEqual(chain.nodes.filter(row => row.kind === 'external').map(row => row.relation), ['read', 'reference'])
  assert.deepEqual(chain.nodes.filter(row => row.kind === 'memory').map(row => row.relation), ['summary', 'reference', 'read'])
  assert.equal(chain.nodes.find(row => row.kind === 'project').relation, 'attempt')
  assert.equal(chain.capabilities.configured[0].name, '仅配置')
  assert.equal(chain.capabilities.loaded[0].name, 'loaded')
  assert.deepEqual(chain.capabilities.called, ['read_context_evidence', 'read_memory', 'read_project_index'])
  assert.equal(chain.capabilities.available[0].name, 'current')
  assert.doesNotMatch(JSON.stringify(chain), /reply 你好|reference only|visible|原始输入/u)
  const external = chain.nodes.find(row => row.kind === 'external' && row.relation === 'read')
  assert.equal(external.complete, false)
  const first = await read({ turnId, ref: external.id, maxBytes: 6 })
  const next = await read({ turnId, ref: external.id, after: first.content.pagination.cursor, maxBytes: 6 })
  assert.equal(first.content.text + next.content.text, 'reply 你好')
  const ref = chain.nodes.find(row => row.kind === 'memory' && row.relation === 'read').id
  assert.equal((await read({ turnId, ref })).content.text, 'visible')
  memory.revision++
  memory.text = 'replacement'
  const changed = await read({ turnId, ref })
  assert.equal(changed.nodes.find(row => row.id === ref).state, 'stale')
  assert.equal(changed.content, undefined)
  delete tables['product-memory'].memo
  assert.equal((await read({ turnId, ref })).content, undefined)
  access.authorizeEvidence = (_tx, _scope, tool) => tool !== 'read_file'
  const revoked = await read({ turnId, ref: external.id })
  assert.equal(revoked.content, undefined)
  assert.equal(revoked.nodes.find(row => row.id === external.id).state, 'restricted')
  access.remote = true
  await assert.rejects(read({ turnId }), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('report and checkpoint resolve the authorized turn, decision, direction and original message across pages', async () => {
  const { read, tables, tx, contexts, target, access, observations } = fixture()
  const worker = { role: 'worker', ticketId: 'ticket', sessionId: 'child', generation: 'g1' }
  const ids = { ticketId: 'ticket', workBriefId: 'brief', workItemId: 'item' }
  const request = { observationId: 'worker', generation: 'g1' }
  const report = { id: 'proof', ticketId: 'ticket', assignmentId: 'run', sessionId: 'child', directionVersion: 1,
    kind: 'ready', result: 'Passed', evidence: 'File exists' }
  const assignment = { id: 'run', ...worker, state: 'ended' }
  Object.assign(target, { ...ids, role: 'worker', assignment, reader: undefined, ranges: [{ ...worker, current: true }] })
  Object.assign(tables, {
    'work-brief': { brief: { id: 'brief', instanceId, mainId: 'owner', mainMessageId: 'message', goal: 'Verify' } },
    'work-item': { item: { id: 'item', workBriefId: 'brief', goal: 'Verify' } }, 'work-ticket': { ticket: ids },
    ticket: { ticket: { id: 'ticket', instanceId, directionVersion: 1, triggerId: 'source', mandateId: 'permit' } },
    trigger: { source: { id: 'source', instanceId, text: original, source: { kind: 'desktop' } } },
    intent: { ticket: { ticketId: 'ticket', instanceId, reason: 'ready-report' } },
    mandate: { permit: { id: 'permit', instanceId, scope: 'Verify', decisionId: 'accepted' } },
    decision: { accepted: { id: 'accepted', instanceId, triggerId: 'source', outcome: 'accept' } },
    report: { ticket: report }, assignment: { ticket: assignment },
  })
  const point = await recordWorkCheckpoint(tx, { ticketId: 'ticket', assignmentId: 'run', stage: 'completed', decision: report.result })
  await contexts.record({ scope: worker, startSeq: 1, endSeq: 2, events: [], workLinks: [
    { kind: 'checkpoint', id: point.id }, { kind: 'report', id: report.id }] })
  for (let seq = 3; seq < 35; seq++) await contexts.record({ scope: worker, startSeq: seq, endSeq: seq, events: [] })
  for (const anchor of [{ reportId: report.id }, { checkpointId: point.id }]) {
    const page = await read({ ...request, ...anchor })
    assert.ok(page.cursor)
    const params = { ...request, ...anchor, turnAfter: page.cursor }
    const chain = await read(params)
    assert.ok(chain.exactTurn)
    for (const kind of ['turn', 'work', 'message', 'decision', 'direction', 'report', 'checkpoint']) {
      const node = chain.nodes.find(row => row.kind === kind)
      assert.equal(node?.state, 'available', kind)
      assert.ok(chain.links.some(link => link.from === node.id || link.to === node.id), kind)
    }
    const ref = chain.nodes.find(row => row.kind === 'message').id
    assert.equal((await read({ ...params, ref })).content.text, original)
    tables['main-message']['0000000000000001'] = { ...message, text: '' }
    const projected = await read({ ...params, ref }, async (mainId, id, sequence) => {
      assert.deepEqual([mainId, id, sequence], ['owner', 'message', 1])
      return original
    })
    assert.equal(projected.content.text, original)
    assert.equal((await read({ ...params, ref })).content, undefined)
    tables['main-message']['0000000000000001'] = message
    const reverse = await read({ ...request, turnId: chain.turnId })
    assert.ok(reverse.nodes.some(row => row.kind === 'report'))
  }
  const readPage = observations.context
  observations.context = async (...args) => {
    const result = await readPage(...args)
    access.authorizeEvidence = () => false
    return result
  }
  await assert.rejects(read({ ...request, reportId: report.id }), { code: 'SOURCE_NOT_AUTHORIZED' })
  access.authorizeEvidence = () => true
  report.assignmentId = 'different'
  await assert.rejects(read({ ...request, reportId: report.id }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(read({ ...request, reportId: report.id, checkpointId: point.id }), { code: 'INVALID_INPUT' })
})
