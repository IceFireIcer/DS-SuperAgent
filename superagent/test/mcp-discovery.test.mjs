import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { createProductHost, Engine } from '../dist/index.js'
import { CapabilityLifecycle } from '../dist/capability-lifecycle.js'
import { workerMcpDiscoveryTools } from '../dist/mcp-discovery.js'
import { CoreError } from '../dist/model.js'
import { SqliteStorage } from '../dist/storage.js'
import { WorkerMcpCalls, mcpBlockIn, mcpCallPageIn, mcpDenialPageIn } from '../dist/worker-mcp-calls.js'
import { workerMcpName } from '../dist/worker-mcp-tool.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

const secret = 'mock-discovery-credential'
const work = { instanceId: 'personal', ticketId: 'receipt-ticket', workItemId: 'order', assignmentId: 'worker',
  generation: 'first', environmentId: 'local-folder' }
const input = JSON.stringify({ receiptNumber: 'order-44' })

async function service(t) {
  const state = { version: '1.0', calls: [], authenticated: [], schema: { type: 'object', additionalProperties: false,
    properties: { receiptNumber: { type: 'string' } }, required: ['receiptNumber'] } }
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    const bytes = []
    for await (const chunk of req) bytes.push(chunk)
    if (!bytes.length) { res.writeHead(202).end(); return }
    const { method, params, id } = JSON.parse(Buffer.concat(bytes).toString('utf8'))
    state.authenticated.push(req.headers.authorization === `Bearer ${secret}`)
    if (id === undefined) { res.writeHead(202).end(); return }
    res.setHeader('content-type', 'application/json')
    const reply = result => res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'orders', version: state.version } })
    if (method === 'tools/list') {
      if (state.offline) { res.writeHead(403).end(); return }
      if (!params?.cursor) return reply({ tools: [{ name: 'unrelated', description: 'Manage schedules',
        inputSchema: { type: 'object', properties: { otherPrivateField: { type: 'string' } } } },
      { name: 'unsafe', description: secret, inputSchema: { type: 'object' } }], nextCursor: 'receipts' })
      const action = state.afterList
      state.afterList = undefined
      await action?.()
      return reply({ tools: [{ name: 'receipts.check', description: 'Verify a payment', inputSchema: state.schema }] })
    }
    if (method === 'tools/call') {
      state.calls.push({ name: params.name, input: params.arguments, requestId: params._meta?.['com.ds-superagent/requestId'] })
      if (state.interrupt) { res.destroy(); return }
      return reply({ isError: !!state.failure, content: [{ type: 'text', text: state.failure ? 'Rejected' : 'Receipt verified' }] })
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  return Object.assign(state, { url: `http://127.0.0.1:${server.address().port}/mcp` })
}

async function fixture(t, toolName = '*') {
  const server = await service(t)
  const root = await mkdtemp(join(tmpdir(), 'ds-mcp-discovery-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(root, { recursive: true, force: true }) })
  const { instanceId, ticketId, assignmentId, generation, environmentId, workItemId } = work
  const tx = callback => storage.transaction(instanceId, callback)
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] })
  const library = engine.configureCapabilityLibrary({ use: async (_use, consume) => consume(secret) })
  const scope = { role: 'worker', workItemId, environmentId }
  const resource = { id: 'receipts', instanceId, revision: 1, status: 'active', grants: [{ id: 'grant', scope, purposes: ['tool'] }] }
  const config = { serverName: 'orders', toolName, resourceId: resource.id, url: server.url }
  const capability = { id: 'service', name: 'Order tools', revision: 1, approved: true, bindings: [scope],
    definition: { kind: 'mcp', tool: config }, policies: [{ level: 'global', mode: 'always' }] }
  const assignment = { id: assignmentId, generation, ticketId, state: 'running', environment: { kind: 'local', id: environmentId } }
  await tx(async transaction => {
    await transaction.insert('resource-credential', resource.id, resource)
    await transaction.insert('capability-definition', capability.id, capability)
    await transaction.insert('ticket', ticketId, { id: ticketId, state: 'open' })
    await transaction.insert('assignment', ticketId, assignment)
    await transaction.insert('work-ticket', ticketId, { workItemId })
  })
  const runtime = (extra = {}) => library.runtime({ ...scope, environmentKind: 'local', ...extra })
  const { bindings } = await runtime()
  assert.equal(bindings.length, 1)
  const ledger = new WorkerMcpCalls(storage, instanceId)
  const records = []
  const current = { ...work }
  const create = (services = bindings, hooks = {}) => workerMcpDiscoveryTools(services, async () => current, ledger, {
    record: (tool, outcome, output) => records.push({ tool, outcome, output }),
    ...hooks,
  })
  const tools = create()
  const run = (name, args = {}) => tools.find(tool => tool.name === name).execute(args, new AbortController().signal)
  const read = async (name, args) => JSON.parse(await run(name, args))
  const select = async () => {
    const { tools: [match] } = await read('mcp_search', { query: 'payment' })
    await read('mcp_describe', { handle: match.handle })
    return match.handle
  }
  return { server, tx, resource, assignment, capability, current, records, bindings, runtime, create, run, read, select }
}

test('only described tools become active, with a credential-safe paged catalog and turn-local handles', async t => {
  const { server, read, run, create, runtime, tx, records, capability } = await fixture(t)
  assert.throws(() => workerMcpName(capability.definition.tool), { code: 'INVALID_CONFIG' })
  for (const different of [{ workItemId: 'elsewhere' }, { environmentId: 'different' }, { environmentKind: 'remote' }]) {
    assert.deepEqual(create((await runtime(different)).bindings), [])
  }
  assert.deepEqual(server.authenticated, [])
  const search = await read('mcp_search')
  assert.deepEqual(search.tools.map(tool => tool.toolName), ['unrelated', 'receipts.check'])
  assert.doesNotMatch(JSON.stringify(search), /inputSchema|receiptNumber|otherPrivateField|mock-discovery-credential/u)
  const { handle } = search.tools[1]
  assert.deepEqual((await read('mcp_list_active')).tools, [])
  await assert.rejects(run('mcp_call', { handle, input }), { code: 'MCP_TOOL_NOT_SELECTED' })
  const description = await read('mcp_describe', { handle })
  assert.deepEqual(description.inputSchema, server.schema)
  assert.doesNotMatch(JSON.stringify(description), /otherPrivateField|unrelated/u)
  assert.deepEqual((await read('mcp_list_active')).tools, [{ handle, serverName: 'orders', toolName: 'receipts.check' }])
  const child = create().find(tool => tool.name === 'mcp_call')
  await assert.rejects(child.execute({ handle, input }, new AbortController().signal), { code: 'MCP_TOOL_STALE' })
  await assert.rejects(run('mcp_call', { handle, input: '{"receiptNumber":1}' }), { code: 'INVALID_INPUT' })
  assert.equal(server.calls.length, 0)
  assert.equal(await run('mcp_call', { handle, input }), 'Receipt verified')
  const [call] = (await tx(transaction => mcpCallPageIn(transaction, work.ticketId))).items
  assert.deepEqual(server.calls, [{ name: 'receipts.check', input: JSON.parse(input), requestId: call.requestId }])
  assert.equal(call.outcome, 'success')
  assert.match(call.toolVersion, /^[a-f0-9]{64}$/u)
  assert.equal(records.at(-1).output.requestId, call.requestId)
  assert.doesNotMatch(JSON.stringify([call, records]), /order-44|receiptNumber|mock-discovery-credential/u)
  assert.ok(server.authenticated.every(Boolean))
})

test('a phase boundary keeps a frequently called MCP tool, releases the rest and requires a fresh search', async t => {
  const { bindings, create, server } = await fixture(t)
  const lifecycle = new CapabilityLifecycle({ phase: 'research', generation: work.generation, budgetTokens: 1000 })
  const tools = create(bindings, { lifecycle })
  const run = (name, args = {}) => tools.find(tool => tool.name === name).execute(args, new AbortController().signal)
  const search = async () => JSON.parse(await run('mcp_search')).tools
  const [cold, hot] = await search()
  for (const { handle } of [cold, hot]) await run('mcp_describe', { handle })
  for (let n = 0; n < 2; n++) await run('mcp_call', { handle: hot.handle, input })
  lifecycle.used('run_shell')
  assert.deepEqual(JSON.parse(await run('mcp_list_active')).tools.map(item => item.handle), [hot.handle])
  await assert.rejects(run('mcp_call', { handle: cold.handle, input: '{}' }), { code: 'MCP_TOOL_STALE' })
  assert.notEqual((await search())[0].handle, cold.handle)
  lifecycle.rebuild()
  assert.deepEqual(JSON.parse(await run('mcp_list_active')).tools, [])
  await assert.rejects(run('mcp_call', { handle: hot.handle, input }), { code: 'MCP_TOOL_STALE' })
  assert.equal(server.calls.length, 2)
})

test('removing a different work grant leaves the selected MCP tool usable until its own grant changes', async t => {
  const { tx, resource, runtime, create, server } = await fixture(t)
  const other = { ...resource.grants[0], id: 'other', scope: { ...resource.grants[0].scope, workItemId: 'other' } }
  await tx(transaction => transaction.replace('resource-credential', resource.id, { ...resource, revision: 2, grants: [...resource.grants, other] }))
  const turn = await runtime({ phase: 'research', generation: work.generation })
  const tools = create(turn.available, { lifecycle: turn.lifecycle, selected: turn.selected })
  const run = (name, args = {}) => tools.find(tool => tool.name === name).execute(args, new AbortController().signal)
  const { handle } = JSON.parse(await run('mcp_search', { query: 'payment' })).tools[0]
  await run('mcp_describe', { handle })
  await tx(transaction => transaction.replace('resource-credential', resource.id, { ...resource, revision: 3 }))
  await turn.lifecycle.beforeStep()
  assert.equal(await run('mcp_call', { handle, input }), 'Receipt verified')
  await tx(transaction => transaction.replace('resource-credential', resource.id, { ...resource, revision: 4, grants: [] }))
  await turn.lifecycle.beforeStep()
  assert.deepEqual(turn.lifecycle.snapshot().active, [])
  await assert.rejects(run('mcp_call', { handle, input }), { code: 'MCP_TOOL_STALE' })
  assert.equal(server.calls.length, 1)
})

test('describe awaits activation of the original library binding and leaves a rejected selection inactive', async t => {
  const { bindings, create, server } = await fixture(t)
  const selections = []
  const tools = create(bindings, { selected: async (binding, toolName) => {
    selections.push({ binding, toolName })
    assert.deepEqual(JSON.parse(await run('mcp_list_active')).tools, [])
    if (selections.length === 1) throw new CoreError('GRANT_DENIED', 'The selection could not be saved.')
  } })
  const run = (name, args = {}) => tools.find(tool => tool.name === name).execute(args, new AbortController().signal)
  const { handle } = JSON.parse(await run('mcp_search', { query: 'payment' })).tools[0]
  assert.deepEqual(selections, [])
  await assert.rejects(run('mcp_describe', { handle }), { code: 'GRANT_DENIED' })
  assert.deepEqual(JSON.parse(await run('mcp_list_active')).tools, [])
  await assert.rejects(run('mcp_call', { handle, input }), { code: 'MCP_TOOL_NOT_SELECTED' })
  assert.deepEqual(server.calls, [])
  await run('mcp_describe', { handle })
  assert.equal(selections.length, 2)
  for (const selection of selections) {
    assert.equal(selection.binding, bindings[0])
    assert.equal(selection.binding.config.toolName, '*')
    assert.equal(selection.toolName, 'receipts.check')
  }
  assert.deepEqual(JSON.parse(await run('mcp_list_active')).tools.map(tool => tool.handle), [handle])
})

test('a single-tool library grant excludes other tools and invalidates changed parameters, versions and disconnected handles', async t => {
  const { run, read, select, server, current } = await fixture(t, 'receipts.check')
  assert.deepEqual((await read('mcp_search', { query: 'unrelated' })).tools, [])
  const handle = await select()
  server.schema.properties.receiptNumber.maxLength = 250
  await assert.rejects(run('mcp_call', { handle, input }), { code: 'MCP_TOOL_STALE' })
  const next = await select()
  assert.notEqual(handle, next)
  server.version = '2.0'
  assert.deepEqual((await read('mcp_list_active')).tools, [])
  await assert.rejects(run('mcp_call', { handle: next, input }), { code: 'MCP_TOOL_STALE' })
  const offline = await select()
  server.offline = true
  await assert.rejects(run('mcp_call', { handle: offline, input }), { code: 'MCP_TOOL_UNAVAILABLE' })
  server.offline = false
  const stale = await select()
  current.generation = 'replacement'
  await assert.rejects(run('mcp_call', { handle: stale, input }), { code: 'STALE_ASSIGNMENT' })
  assert.deepEqual(server.calls, [])
})

test('library and credential revisions are rechecked across discovery and the live Assignment is checked in the dispatch transaction', async t => {
  for (const kind of ['capability-definition', 'resource-credential', 'assignment']) {
    await t.test(kind, async context => {
      const { server, tx, select, run, assignment, resource, capability, read } = await fixture(context)
      const handle = await select()
      server.afterList = () => tx(async transaction => {
        if (kind === 'assignment') await transaction.replace(kind, work.ticketId, { ...assignment, generation: 'new' })
        if (kind === 'resource-credential') await transaction.replace(kind, resource.id, { ...resource, revision: 2, grants: [] })
        if (kind === 'capability-definition') await transaction.replace(kind, capability.id, { ...capability, revision: 2 })
      })
      await assert.rejects(run('mcp_call', { handle, input }), { code: kind === 'assignment' ? 'STALE_ASSIGNMENT' : 'GRANT_DENIED' })
      assert.deepEqual(server.calls, [])
      assert.deepEqual((await read('mcp_list_active')).tools, [])
      assert.deepEqual((await tx(transaction => mcpCallPageIn(transaction, work.ticketId))).items, [])
      if (kind !== 'assignment') {
        const [denial] = (await tx(transaction => mcpDenialPageIn(transaction, work.ticketId))).items
        assert.equal(denial.code, 'GRANT_DENIED')
        assert.equal(denial.toolName, 'receipts.check')
      }
    })
  }
})

test('revoking one service at the dispatch boundary preserves another selection in the same turn', async t => {
  const { bindings: [binding], create, tx, server } = await fixture(t)
  let blocked = false
  const second = { ...binding, config: { ...binding.config, serverName: 'second' } }
  const tools = create([{ ...binding, revalidate: async transaction => {
    await binding.revalidate?.(transaction)
    if (blocked) throw new CoreError('GRANT_DENIED', 'Approval withdrawn.')
  } }, second])
  const run = (name, args = {}) => tools.find(tool => tool.name === name).execute(args, new AbortController().signal)
  const { tools: matches } = JSON.parse(await run('mcp_search', { query: 'payment' }))
  assert.deepEqual(matches.map(item => item.serverName), ['orders', 'second'])
  for (const { handle } of matches) await run('mcp_describe', { handle })
  blocked = true
  await assert.rejects(run('mcp_call', { handle: matches[0].handle, input }), { code: 'GRANT_DENIED' })
  assert.equal(server.calls.length, 0)
  assert.equal(await tx(transaction => mcpBlockIn(transaction, work.ticketId)), undefined)
  const denials = await tx(transaction => mcpDenialPageIn(transaction, work.ticketId))
  assert.deepEqual(denials.items.map(({ serverName, toolName, code }) => ({ serverName, toolName, code })),
    [{ serverName: 'orders', toolName: 'receipts.check', code: 'GRANT_DENIED' }])
  assert.deepEqual(JSON.parse(await run('mcp_list_active')).tools.map(tool => tool.serverName), ['second'])
  assert.equal(await run('mcp_call', { handle: matches[1].handle, input }), 'Receipt verified')
  assert.equal(server.calls.length, 1)
})

test('a reported MCP error is confirmed as failed and a disconnect after dispatch blocks another request', async t => {
  const { server, select, run, tx, records } = await fixture(t)
  server.failure = true
  await assert.rejects(run('mcp_call', { handle: await select(), input }), { code: 'MCP_TOOL_FAILED' })
  const [failed] = (await tx(transaction => mcpCallPageIn(transaction, work.ticketId))).items
  assert.equal(failed.outcome, 'failed')
  assert.equal(failed.state, 'confirmed')
  server.failure = false
  server.interrupt = true
  await assert.rejects(run('mcp_call', { handle: await select(), input }), { code: 'MCP_OUTCOME_UNKNOWN' })
  const block = await tx(transaction => mcpBlockIn(transaction, work.ticketId))
  assert.equal(block.requestId, server.calls[1].requestId)
  assert.equal(records.at(-1).output.state, 'unknown')
  await assert.rejects(run('mcp_call', { handle: await select(), input }), { code: 'MCP_OUTCOME_UNKNOWN' })
  assert.equal(server.calls.length, 2)
})

test('the product Worker discovers one library tool on demand without an explicit Host binding', { timeout: 60_000 }, async t => {
  const server = await service(t)
  const root = await mkdtemp(join(tmpdir(), 'ds-mcp-library-'))
  const workspaceRoot = join(root, 'work')
  await Promise.all([mkdir(workspaceRoot), mkdir(join(root, 'state'))])
  await writeFile(join(workspaceRoot, 'receipt.txt'), 'order-44')
  const requests = []
  const goal = 'Verify the payment in this folder.'
  let handle
  let modelFailure
  const native = await nativeContext(join(root, 'sessions'), function* (options) {
    try {
      const step = completedToolCount(options)
      const names = options.tools.map(tool => tool.name).filter(name => name.startsWith('mcp_'))
      const request = JSON.stringify({ system: options.system, tools: options.tools, messages: options.messages })
      requests.push({ role: options.model, step, names, request })
      if (options.model === 'main') {
        if (step === 0 && !lastUserText(options).startsWith('[Work update]')) {
          yield* toolResponse('delegate_work', { goal, constraints: 'Use the selected folder.', acceptanceCriteria: 'Verify the receipt.' })
        } else yield* textResponse('Recorded.')
        return
      }
      if (options.model === 'router') { yield* routerResponse(options); return }
      const content = options.messages.findLast(message => message.role === 'tool')?.content
      const last = Array.isArray(content) ? content.find(block => block.type === 'text')?.text : content
      if (step === 0) yield* toolResponse('mcp_search', { query: 'payment' }, 'search')
      else if (step === 1) {
        const matches = JSON.parse(last).tools
        assert.deepEqual(matches.map(item => item.toolName), ['receipts.check'])
        handle = matches[0].handle
        yield* toolResponse('mcp_describe', { handle }, 'describe')
      } else if (step === 2) {
        assert.deepEqual(JSON.parse(last).inputSchema, server.schema)
        yield* toolResponse('mcp_call', { handle, input }, 'call')
      } else if (step === 3) {
        assert.equal(last, 'Receipt verified')
        yield* toolResponse('mcp_list_active', {}, 'list')
      } else if (step === 4) {
        assert.deepEqual(JSON.parse(last).tools, [{ handle, serverName: 'orders', toolName: 'receipts.check' }])
        yield* toolResponse('run_shell', { command: 'node --version' }, 'verify')
      } else if (step === 5) {
        yield* toolResponse('report_ready', { result: 'Receipt verified.', evidence: 'Checked the payment and local evidence.',
          artifacts: 'receipt.txt' }, 'report')
      } else yield* textResponse('Finished.')
    } catch (error) { modelFailure = error; throw error }
  })
  let host
  t.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await native.plugin(LocalCredentials, { path: join(root, 'credentials.yaml'), watch: false })
  host = await createProductHost(native, { databasePath: join(root, 'state', 'product.sqlite'), workspaceRoot,
    instanceId: work.instanceId, actorId: 'owner', main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const command = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId: work.instanceId, ...payload })
  const [directory] = (await command('directory-options')).directories
  const scope = { role: 'worker', environmentId: directory.id }
  const resource = await command('resource-create', { commandId: 'create-resource', label: 'Order service', value: secret })
  await command('resource-grant', { commandId: 'grant-tool', resourceId: resource.id, scope, purposes: ['tool'],
    expectedRevision: resource.revision })
  const saved = await command('capability-save', { commandId: 'save', expectedRevision: 0, name: 'Order service',
    definition: { kind: 'mcp', tool: { serverName: 'orders', toolName: '*', url: server.url, resourceId: resource.id } } })
  const bound = await command('capability-bind', { commandId: 'bind', id: saved.id, scope, enabled: true, expectedRevision: saved.revision })
  await command('capability-approve', { commandId: 'approve', id: saved.id, approved: true, expectedRevision: bound.revision })
  await command('send', { commandId: 'verify', text: goal })
  const deadline = Date.now() + 30_000
  let result
  do {
    if (modelFailure) throw modelFailure
    result = (await command('history')).works.find(item => item.brief?.goal === goal)
    if (result?.outcome?.status === 'success' || result?.outcome?.status === 'failed') break
    await delay(25)
  } while (Date.now() < deadline)
  assert.equal(result?.outcome?.status, 'success')
  assert.equal(server.calls.length, 1)
  assert.equal(server.calls[0].name, 'receipts.check')
  assert.deepEqual(server.calls[0].input, JSON.parse(input))
  assert.ok(server.authenticated.every(Boolean))
  const worker = requests.filter(item => item.role === 'worker')
  assert.ok(worker.length >= 5)
  assert.deepEqual(worker[0].names.toSorted(), ['mcp_call', 'mcp_describe', 'mcp_list_active', 'mcp_search'])
  assert.ok(requests.filter(item => item.role !== 'worker').every(item => !item.names.length))
  assert.ok(worker.slice(0, 2).every(item => !item.request.includes('receiptNumber')))
  assert.ok(worker[2].request.includes('receiptNumber'))
  assert.ok(requests.every(item => !item.request.includes('otherPrivateField') && !item.request.includes(secret)))
  assert.equal(JSON.stringify(result).includes(secret), false)

  const observations = await command('observe-list', { query: result.receipt.ticketId })
  const owner = observations.items.find(item => item.role === 'worker')
  const address = { conversationId: 'main', observationId: owner.id, generation: owner.generation }
  const [turn] = (await command('observe-context', address)).items
  const { capabilities } = await command('context-evidence-chain', { ...address, turnId: turn.id })
  assert.deepEqual(capabilities.configured.filter(item => item.kind === 'mcp'), [{ kind: 'mcp', name: 'Order service' }])
})
