import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }, { WorkerMcpCalls }, { workerMcpDiscoveryTools }, { CoreError }] = await reviewSources('engine', 'worker-mcp-calls', 'mcp-discovery', 'model')
const instanceId = 'personal'
const work = { instanceId, ticketId: 'ticket', workItemId: 'brief', environmentId: 'desk', assignmentId: 'execution', generation: 'first' }

async function fixture(t) {
  const storage = memoryStorage()
  const engine = new Engine(storage, instanceId, { actorId: 'owner', sourceInstanceId: 'desktop', allowedActorIds: ['owner'] })
  t.after(() => engine.shutdown())
  const tx = run => storage.transaction(instanceId, run)
  const config = { serverName: 'receipts', toolName: '*', resourceId: 'orders', url: 'https://example.org' }
  const capability = { id: 'orders', name: 'Orders', revision: 1, approved: true, bindings: [{ role: 'worker', workItemId: 'brief' }],
    policies: [], definition: { kind: 'mcp', tool: config } }
  await tx(async db => {
    await db.insert('main-conversation', 'main', { conversationId: 'main', mainId: 'main', title: 'Orders' })
    await db.insert('main-state', 'main', { instanceId, conversationId: 'main', mainId: 'main', mainSessionId: 'main-session' })
    await db.insert('work-brief', 'brief', { id: 'brief', instanceId, mainId: 'main', goal: 'Private receipt review',
      sourceEventId: 'event', authorization: { kind: 'authorized-main-actor', actorId: 'owner', sourceInstanceId: 'desktop' } })
    await db.insert('work-receipt', 'brief', { workBriefId: 'brief', workItemId: 'brief', ticketId: 'ticket', status: 'accepted' })
    await db.insert('work-ticket', 'ticket', { workBriefId: 'brief', workItemId: 'brief', ticketId: 'ticket' })
    await db.insert('ticket', 'ticket', { id: 'ticket', instanceId, triggerId: 'trigger', state: 'open' })
    await db.insert('trigger', 'trigger', { id: 'trigger', instanceId, source: { kind: 'desktop', sourceInstanceId: 'desktop', actorId: 'owner' } })
    await db.insert('assignment', 'ticket', { id: 'execution', generation: 'first', sessionId: 'worker-session', ticketId: 'ticket', state: 'running',
      environment: { id: 'desk', kind: 'local' } })
    await db.insert('capability-definition', capability.id, capability)
    await db.insert('resource-credential', 'orders', { id: 'orders', instanceId, revision: 1, status: 'active',
      grants: [{ id: 'grant', scope: { role: 'worker', workItemId: 'brief', environmentId: 'desk' }, purposes: ['tool'] }] })
  })
  const rpc = []
  let deny = false
  const binding = { id: 'orders', config, credentials: { use: async (_use, consume) => {
    if (deny) throw new CoreError('GRANT_DENIED', 'Denied')
    return consume('private-test-credential')
  } }, transport: () => ({ sensitive: ['private-test-credential'], transport: {
    async start() {},
    async close() { this.onclose?.() },
    async send({ id, method, params }) {
      if (id === undefined) return
      rpc.push(method)
      const result = method === 'initialize' ? { protocolVersion: params.protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
        : method === 'tools/list' ? { tools: [{ name: 'verify', description: 'Verify one receipt',
          inputSchema: { type: 'object', properties: { receipt: { type: 'string' } } } }] }
          : { content: [{ type: 'text', text: 'private receipt response' }] }
      this.onmessage({ id, jsonrpc: '2.0', result })
    },
  } }) }
  const ledger = new WorkerMcpCalls(storage, instanceId)
  const library = engine.configureCapabilityLibrary(binding.credentials)
  const tools = workerMcpDiscoveryTools([binding], async () => work, ledger)
  const run = (name, args = {}) => tools.find(tool => tool.name === name).execute(args, new AbortController().signal)
  const history = (extra = {}, remote = false) => library.dispatch('capability-mcp-history', { instanceId, id: 'orders', ...extra }, remote)
  return { tx, library, history, run, rpc, ledger, binding, deny: () => { deny = true } }
}

test('MCP history links authorized work and library without exposing inputs, responses or credentials', async t => {
  const { run, history, rpc, tx, deny } = await fixture(t)
  const initial = await history()
  assert.equal(initial.summary.calls, 0)
  assert.deepEqual(rpc, [])
  const { tools: [{ handle }] } = JSON.parse(await run('mcp_search', { query: 'verify' }))
  await run('mcp_describe', { handle })
  for (let count = 0; count < 2; count++) await run('mcp_call', { handle, input: JSON.stringify({ receipt: 'private receipt input' }) })
  await assert.rejects(run('mcp_call', { handle: 'old-handle', input: '{}' }), { code: 'MCP_TOOL_STALE' })
  deny()
  await assert.rejects(run('mcp_describe', { handle }), { code: 'GRANT_DENIED' })
  const callsBefore = rpc.length
  const view = await history()
  assert.equal(rpc.length, callsBefore)
  assert.equal(view.summary.calls, 2)
  assert.equal(view.summary.successes, 2)
  assert.equal(view.summary.cost, 'unknown')
  assert.equal(view.items.filter(item => item.event === 'searched').length, 1)
  assert.equal(view.items.filter(item => item.event === 'activated').length, 1)
  assert.equal(view.items.filter(item => item.event === 'failed').length, 1)
  assert.ok(view.summary.schemaTokens > 0)
  assert.ok(view.items.every(item => item.work.conversationId === 'main' && item.work.workItemId === 'brief'))
  assert.ok(view.items.filter(item => item.event === 'called').every(item => item.toolVersion && item.sessionId === 'worker-session'))
  for (const call of view.items.filter(item => item.event === 'called')) {
    assert.equal(call.inputBytes, Buffer.byteLength('{"receipt":"private receipt input"}'))
    assert.equal(call.resultBytes, Buffer.byteLength('private receipt response'))
    assert.ok(call.elapsedMs >= 0)
  }
  const all = await history({ id: undefined, workItemId: 'brief' })
  assert.ok(all.items.some(item => item.event === 'failed' && item.code === 'MCP_TOOL_STALE'))
  assert.doesNotMatch(JSON.stringify([view, all]), /private-test-credential|private receipt input|private receipt response|receipt.*properties|inputSha256/u)
  const page = await history({ limit: 2 })
  assert.equal(page.items.length, 2)
  const second = await history({ limit: 2, after: page.cursor })
  assert.ok(second.items.every(item => !page.items.some(previous => previous.id === item.id)))
  await assert.rejects(history({}, true), { code: 'SOURCE_NOT_AUTHORIZED' })
  await tx(async db => db.replace('trigger', 'trigger', { ...await db.get('trigger', 'trigger'), source: { actorId: 'someone-else' } }))
  assert.equal((await history()).items.length, 0)
})

test('direct Host loads, interrupted calls and unlinked older records remain separate from library discovery', async t => {
  const { tx, ledger, history, binding } = await fixture(t)
  const assignment = { id: work.assignmentId, generation: work.generation }
  const config = { ...binding.config, toolName: 'verify' }
  const origin = { mode: 'direct', role: 'worker' }
  const query = { id: undefined, host: true }
  const use = { instanceId, role: 'worker', purpose: 'tool', resourceId: config.resourceId,
    workItemId: work.workItemId, environmentId: work.environmentId }
  await ledger.activity(work, [{ ...origin, event: 'loaded', serverName: config.serverName, toolName: 'verify', bytes: 120, tokens: 40 }])
  const pending = await ledger.begin(work.ticketId, assignment, use, config, { private: 'not shown' }, { toolVersion: 'a'.repeat(64), origin })
  const inFlight = await history(query)
  assert.equal(inFlight.summary.calls, 1)
  assert.equal(inFlight.summary.schemaTokens, 40)
  assert.equal(inFlight.items.find(item => item.event === 'called').outcome, 'unknown')
  await ledger.confirm(pending, 'success')
  await tx(async db => {
    const original = await db.get('worker-mcp-call', pending.id)
    await db.insert('worker-mcp-call', original.id + '-retry', { ...original, id: original.id + '-retry' })
    await db.insert('worker-mcp-call', original.id + '-historic', { ...original, id: original.id + '-historic',
      requestId: 'older', origin: undefined, toolVersion: undefined })
    await db.replace('ticket', work.ticketId, { ...await db.get('ticket', work.ticketId), constraint: { kind: 'stopped' } })
  })
  await ledger.recordNotDispatched(work.ticketId, assignment, config, 'TICKET_BLOCKED', origin)
  const direct = await history(query)
  assert.equal(direct.summary.calls, 1)
  assert.ok(direct.items.some(item => item.event === 'denied' && item.code === 'TICKET_BLOCKED'))
  const all = await history({ id: undefined, workItemId: 'brief', ticketId: 'ticket' })
  assert.equal(all.summary.calls, 2)
  assert.ok(all.legacy)
  assert.equal((await history()).items.length, 0)
  await assert.rejects(history({ id: undefined, workItemId: 'brief', ticketId: 'different' }), { code: 'NOT_FOUND' })
  assert.doesNotMatch(JSON.stringify(all), /not shown|inputSha256|private-test-credential/u)
})
