import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer, request as httpRequest } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const version = '0.1.8096'
const checksum = '226b201a036f667f7f9477693b818d707695d74e3223a7d8deefbaa1d57ad07f'
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.platform, 'linux')
assert.equal(process.arch, 'x64')
assert.ok(process.getuid() > 0)
if (process.argv[2] !== '--isolated') {
  const root = await mkdtemp(join(process.env.RUNNER_TEMP, 'cc-magpie-'))
  const binary = join(root, 'magpie')
  const response = await fetch('https://github.com/yetone/magpie-releases/releases/download/v' + version + '/magpie-cli-linux-amd64')
  assert.equal(response.status, 200)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(createHash('sha256').update(bytes).digest('hex'), checksum)
  await writeFile(binary, bytes, { mode: 0o700 })
  await mkdir(join(root, 'scratch'))
  const helper = [
    'import os, subprocess, sys',
    'uid, gid, root, node, script = sys.argv[1:]',
    'subprocess.run(["/usr/sbin/ip","link","set","lo","up"],check=True)',
    'os.setgroups([])', 'os.setgid(int(gid))', 'os.setuid(int(uid))', 'os.chdir(root)',
    'env={"PATH":os.path.dirname(node)+":/usr/bin:/bin","HOME":root,"TMPDIR":os.path.join(root,"scratch"),"LANG":"C.UTF-8","CI":"true","GITHUB_ACTIONS":"true"}',
    'os.execve(node,[node,script,"--isolated"],env)',
  ].join('\n')
  execFileSync('sudo', ['-n', 'unshare', '--net', '--', '/usr/bin/python3', '-I', '-c', helper,
    String(process.getuid()), String(process.getgid()), root, process.execPath, fileURLToPath(import.meta.url)],
  { stdio: 'inherit', timeout: 480000 })
  process.exit(0)
}
assert.ok(Object.values(networkInterfaces()).flat().every(entry => entry.internal))
const root = process.cwd()
const bin = join(root, 'magpie')
const home = join(root, 'home')
const workspaceRoot = join(root, 'workspace')
for (const path of [home, workspaceRoot, join(root, 'data'), join(home, 'config'), join(home, 'cache'), join(home, 'state')]) await mkdir(path)
await writeFile(join(workspaceRoot, 'scope.txt'), 'Shared project')
const run = promisify(execFile)
const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_CACHE_HOME: join(home, 'cache'),
  XDG_STATE_HOME: join(home, 'state'), MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_STATS: '1', LANG: 'C.UTF-8' }
const scope = createRequire(new URL('../superagent/package.json', import.meta.url))
const imported = name => import(pathToFileURL(scope.resolve(name)).href)
const events = []
const received = []
const upstreamCalls = []
const gatewayKey = randomBytes(24).toString('base64url')
const memoryKey = randomBytes(24).toString('base64url')
const projectKey = 'github.com/cc-fixture/magpie-verification'
let stage = 'start'
let child, host, native, holdReply, loseSaveReply
let upstreamFailure = false
const output = (check, facts) => console.log(JSON.stringify({ check, version, ...facts }))
const cli = async (...args) => {
  stage = args.slice(0, 2).join('-')
  return (await run(bin, args, { cwd: home, env, timeout: 20000, maxBuffer: 4 * 1024 * 1024 })).stdout
}
const withInput = async (args, input) => new Promise((resolve, reject) => {
  const process = execFile(bin, args, { cwd: home, env, timeout: 15000 }, (error, stdout) => error ? reject(error) : resolve(stdout))
  process.stdin.end(input)
})
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return 'http://127.0.0.1:' + server.address().port }
const close = server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
const upstream = createServer(async (request, response) => {
  const path = request.url
  if (request.method === 'GET') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ object: 'list', data: ['fixture-a', 'fixture-b'].map(id => ({ id, object: 'model', owned_by: 'cc-fixture' })) }))
    return
  }
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  const side = path.startsWith('/first/') ? 'first' : 'second'
  upstreamCalls.push({ side, model: body.model, stream: body.stream, content: JSON.stringify(body), tools: body.tools?.map(item => item.function?.name) ?? [] })
  if (side === 'first' && upstreamFailure) {
    response.writeHead(503, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: { type: 'service_unavailable', message: 'Controlled upstream unavailable.' } }))
    return
  }
  const firstTurn = !body.messages?.some(row => row.role === 'tool')
  const invoice = side === 'first' && firstTurn && JSON.stringify(body.messages).includes('CC-INVOICE')
  const wantsTool = invoice || firstTurn && JSON.stringify(body.messages).includes('CC-TOOL')
  const delta = wantsTool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture-tool', type: 'function', function: { name: invoice ? 'post_comment' : 'query_fixture', arguments: '{}' } }] }
    : { role: 'assistant', content: 'CC-MAGPIE-OK' }
  if (body.stream) {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [part, finish_reason] of [[delta, null], [{}, wantsTool ? 'tool_calls' : 'stop']]) {
      response.write('data: ' + JSON.stringify({ id: 'cc-' + randomUUID(), object: 'chat.completion.chunk', created: 1,
        model: body.model, choices: [{ index: 0, delta: part, finish_reason }] }) + '\n\n')
    }
    response.end('data: ' + JSON.stringify({ id: 'usage', object: 'chat.completion.chunk', model: body.model, choices: [],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }) + '\n\ndata: [DONE]\n\n')
  } else {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ id: 'cc-' + randomUUID(), object: 'chat.completion', created: 1, model: body.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'CC-MAGPIE-OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }))
  }
})
let gateway
const proxy = createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  if (request.method === 'POST' && request.url.includes('/mcp/')) received.push(JSON.parse(body.toString()))
  const headers = { ...request.headers, 'x-forwarded-for': '192.0.2.20' }
  delete headers.host
  const outgoing = httpRequest(new URL(request.url, gateway), { method: request.method, headers }, incoming => {
    const answer = []
    incoming.on('data', part => answer.push(part))
    incoming.on('end', async () => {
      if (loseSaveReply && request.url.includes('/mcp/') && body.includes(Buffer.from('memory_save'))) {
        loseSaveReply = false
        response.writeHead(503).end()
        return
      }
      if (holdReply && request.url.includes('/mcp/') && body.includes(Buffer.from('memory_search'))) {
        const waiting = holdReply
        holdReply = undefined
        waiting.entered.resolve()
        await waiting.release.promise
      }
      response.writeHead(incoming.statusCode, incoming.headers)
      response.end(Buffer.concat(answer))
    })
  })
  outgoing.on('error', () => response.writeHead(503).end())
  outgoing.end(body)
})
try {
  const origin = await listen(upstream)
  const reserve = createServer()
  gateway = await listen(reserve)
  await close(reserve)
  env.MAGPIE_ADDR = new URL(gateway).host
  assert.match(await cli('--version'), /0[.]1[.]8096/u)
  await cli('accounts', 'discovery', 'off')
  await cli('lan', 'on')
  await cli('provider', 'add', 'CC First', 'id=cc-first', 'url=' + origin + '/first/v1', 'models=fixture-a')
  await cli('provider', 'add', 'CC Second', 'id=cc-second', 'url=' + origin + '/second/v1', 'models=fixture-b')
  for (const id of ['cc-first/fixture-a', 'cc-second/fixture-b']) {
    await cli('model', 'context', id, '32000')
    await cli('model', 'output', id, '2048')
  }
  await cli('model', 'price', 'cc-first/fixture-a', '10,10,0,0')
  await cli('model', 'price', 'cc-second/fixture-b', '2,2,0,0')
  await cli('group', 'add', 'CC fallback', 'id=cc-pool', 'models=cc-first/fixture-a,cc-second/fixture-b', 'routing=order', 'stays=off')
  await withInput(['gateway-key', 'add', 'CC Gateway', '--key', '-'], gatewayKey)
  await withInput(['gateway-key', 'add', 'cc-memory', '--key', '-'], memoryKey)
  const keys = await cli('gateway-key', 'list')
  const idFor = name => keys.split(/\r?\n/u).find(line => line.includes(name))?.trim().split(/\s+/u)[0]
  const gatewayId = idFor('CC Gateway'), memoryId = idFor('cc-memory')
  assert.ok(gatewayId && memoryId && gatewayId !== memoryId)
  await cli('gateway-key', 'models', gatewayId, 'cc-first/fixture-a', 'group/cc-pool')
  await cli('gateway-key', 'models', memoryId, 'none')
  await cli('gateway-key', 'memory', memoryId, 'on')
  child = spawn(bin, ['serve'], { cwd: home, env, stdio: ['ignore', 'ignore', 'pipe'] })
  child.stderr.resume()
  const publicOrigin = await listen(proxy)
  const headers = key => ({ authorization: 'Bearer ' + key, 'content-type': 'application/json' })
  const waitUntil = async check => {
    for (let i = 0; i < 250; i++) { if (await check().catch(() => false)) return; await delay(30) }
    throw new Error('WAIT_TIMEOUT')
  }
  await waitUntil(async () => (await fetch(publicOrigin + '/v1/models', { headers: headers(gatewayKey) })).ok)
  stage = 'gateway'
  const catalog = await (await fetch(publicOrigin + '/v1/models', { headers: headers(gatewayKey) })).json()
  assert.ok(catalog.data.some(row => row.id === 'cc-first/fixture-a' && row.context_window === 32000))
  assert.ok(catalog.data.some(row => row.id === 'group/cc-pool'))
  const chat = async (model, session) => {
    const response = await fetch(publicOrigin + '/v1/chat/completions', { method: 'POST', headers: { ...headers(gatewayKey), 'X-Magpie-Session': session },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'CC-ROUTE' }], max_tokens: 32, stream: false }) })
    return { status: response.status, body: await response.json() }
  }
  const locked = await chat('cc-first/fixture-a', 'locked')
  assert.equal(locked.status, 200)
  assert.equal(locked.body.usage?.total_tokens, 7)
  assert.equal(upstreamCalls.at(-1).side, 'first')
  upstreamFailure = true
  const before = upstreamCalls.length
  assert.ok((await chat('cc-first/fixture-a', 'locked-failure')).status >= 400)
  assert.ok(upstreamCalls.slice(before).every(row => row.side === 'first'))
  assert.equal((await chat('group/cc-pool', 'fallback')).status, 200)
  assert.equal(upstreamCalls.at(-1).side, 'second')
  const route = await (await fetch(publicOrigin + '/v1/magpie/route?session=fallback', { headers: headers(gatewayKey) })).json()
  assert.match(JSON.stringify(route), /cc-second/u)
  const sentBeforeRefusal = upstreamCalls.length
  assert.equal((await chat('cc-second/fixture-b', 'not-granted')).status, 403)
  assert.equal(upstreamCalls.length, sentBeforeRefusal)
  upstreamFailure = false
  output('gateway-route', { platform: process.platform, protocol: 'openai-completions', auth: 'separate-bearer', contextWindow: 32000,
    locked: 'cc-first/fixture-a', standby: 'cc-second/fixture-b', refusal: 403, calls: upstreamCalls.length, routeVerified: true })

  stage = 'product'
  const [{ nativeContext, textResponse, toolResponse, routerResponse }, PiAi, { createProductHost, NativeSessions }] = await Promise.all([
    import('../superagent/dev/native-mock.mjs'), imported('@deepseek-ai/dsh-llm-pi-ai'), import('../superagent/dist/index.js'),
  ])
  let mockCalls = 0
  native = await nativeContext(join(root, 'sessions'), function* (request) {
    mockCalls++
    if (request.model === 'router') return yield* routerResponse(request)
    const completed = request.messages.filter(row => row.role === 'tool').length
    if (request.model === 'worker' && !completed) return yield* toolResponse('read_file', { path: 'scope.txt' }, 'check-project')
    if (request.model === 'worker' && completed === 1) return yield* toolResponse('report_ready', { result: 'Verified.',
      evidence: 'Read scope.txt on the selected project.' }, 'report-project')
    if (completed) return yield* textResponse('Recorded.')
    if (request.model === 'main') return yield* toolResponse('delegate_work', {
      items: [{ goal: 'Check the shared record', constraints: 'Use the selected project.', acceptanceCriteria: 'Confirm the scope.' }],
    })
    return yield* textResponse('Recorded.')
  })
  const references = new Map()
  native.provide('credentials', {
    describe: async ref => ({ configured: references.has(ref), writable: true }),
    resolve: async ref => references.has(ref) ? { value: references.get(ref), source: 'fixture' } : undefined,
    set: async (ref, value) => { references.set(ref, value) },
    readRecord: async () => undefined, listRecords: async () => [],
  })
  const plugin = native.plugin(PiAi, { providers: {} })
  await plugin
  let value = { providers: {} }, revision = 1
  native.provide('settings', { describe: () => [{ ns: 'llm-pi-ai', value, user: value, revision }],
    async mutate(namespace, [operation], expected) {
      assert.equal(namespace, 'llm-pi-ai')
      assert.equal(expected, revision)
      assert.equal(operation.op, 'set')
      const [, id] = operation.path
      const next = { providers: { ...value.providers, [id]: operation.value } }
      await plugin.update(structuredClone(next), true)
      value = next
      revision++
    } })
  const instanceId = 'magpie-verified'
  let holdCredential
  const service = { id: 'magpie-notes', account: 'cc-memory', endpoint: publicOrigin + '/mcp/magpie/memory',
    projectKey, version, method: 'magpie-keyword', billing: 'self-hosted-unmetered', password: async () => {
      if (holdCredential && received.length > holdCredential.baseline && received.at(-1)?.params?.name === 'memory_context') {
        const gate = holdCredential
        holdCredential = undefined
        gate.entered.resolve()
        await gate.release.promise
      }
      return memoryKey
    } }
  const config = { databasePath: join(root, 'data', 'product.sqlite'), instanceId, actorId: 'owner', workspaceRoot,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' }, externalMemory: [service] }
  host = await createProductHost(native, { ...config, externalMemory: [] })
  const call = (endpoint, payload = {}) => {
    stage = endpoint
    events.push(endpoint)
    return host.dispatch(endpoint, { instanceId, ...payload })
  }
  await host.dispatch('open')
  const { projects, workspaces } = await call('workspace-list')
  const project = projects.find(item => item.root === workspaceRoot) ?? projects[0]
  const workspace = workspaces.find(item => item.projectIds.includes(project.id))
  const projectScope = { workspaceId: workspace.id, projectId: project.id }
  service.projectId = project.id
  await host.close()
  host = await createProductHost(native, config)
  await host.dispatch('open')
  const model = 'cc-first/fixture-a'
  await call('provider-add', { provider: 'magpie-test', custom: true, api: 'openai-completions', baseURL: publicOrigin + '/v1', key: gatewayKey,
    models: [model, 'group/cc-pool'].map(id => ({ id, contextWindow: 32000, maxTokens: 2048 })) })
  await call('provider-check', { provider: 'magpie-test', model, revision })
  const checked = (await call('providers')).providers.find(item => item.id === 'magpie-test')
  assert.ok(checked.checkedSamples.some(item => item.model === model && item.usageReported))
  assert.equal(upstreamCalls.at(-1).model, 'fixture-a')
  const verifiedRoute = { provider: 'magpie-test', model }
  const sessions = new NativeSessions(native, { main: verifiedRoute, router: verifiedRoute, worker: verifiedRoute })
  let toolCalls = 0
  stage = 'native-tool'
  const count = upstreamCalls.length
  try {
    const outcome = await sessions.run({ role: 'worker', sessionId: 'cc-magpie-tools', text: 'CC-TOOL', tools: [{ name: 'query_fixture',
      description: 'Read only the fixture.', parameters: {}, execute: async () => { toolCalls++; return 'fixture checked' } }] })
    assert.ok(outcome.events.some(event => event.type === 'assistant/message'))
  } finally { await sessions.close() }
  assert.equal(toolCalls, 1)
  assert.equal(upstreamCalls.length, count + 2)
  assert.ok(upstreamCalls.slice(count).every(row => row.model === 'fixture-a' && row.side === 'first' && row.tools.includes('query_fixture')))
  output('product-gateway', { actualModel: model, protocol: checked.api, measuredUsage: true, customEntry: true, toolCalls, mockCalls })

  stage = 'invoice'
  try {
    const { verifyInvoice } = await import('./cc-invoice-once.mjs')
    await verifyInvoice({ origin: publicOrigin, gateway, gatewayKey, gatewayId, headers, model,
      upstreamCalls, cli, host, call, checked, native, root, setFailure: value => { upstreamFailure = value } })
    output('invoice-complete', { independentLedger: true })
  } catch (error) {
    console.error(JSON.stringify({ stage: 'invoice', code: /^[A-Z0-9_]{1,80}$/u.test(error.code ?? '') ? error.code : 'CHECK_FAILED',
      at: /cc-invoice-once[.]mjs:(\d+)/u.exec(error.stack ?? '')?.[1], type: error.constructor.name }))
    process.exitCode = 1
  } finally { upstreamFailure = false }
  stage = 'memory'
  const denyMemory = await fetch(service.endpoint, { method: 'POST', headers: headers(gatewayKey),
    body: JSON.stringify({ jsonrpc: '2.0', id: 'no', method: 'tools/list', params: {} }) })
  assert.ok([401, 403].includes(denyMemory.status))
  const denyModel = await fetch(publicOrigin + '/v1/chat/completions', { method: 'POST', headers: headers(memoryKey),
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'No model grant' }] }) })
  assert.equal(denyModel.status, 403)
  const identity = await (await fetch(publicOrigin + '/v1/magpie/limit', { headers: headers(memoryKey) })).json()
  assert.equal(identity.key, service.account)
  assert.deepEqual(identity.models, ['-'])
  const services = await call('memory-external-services')
  assert.equal(services[0].method, 'magpie-keyword')
  const selected = { serviceId: service.id, account: service.account, destination: service.endpoint }
  const verified = await call('memory-external-verify', selected)
  assert.equal(verified.verified, true)
  assert.equal(verified.deletable, false)
  output('memory-auth', { protocol: 'Streamable HTTP MCP', service: 'magpie-memory', projectScope: true, gatewayOnly: denyMemory.status,
    memoryOnly: denyModel.status, operations: verified.operations, physicalDelete: verified.deletable })
  await call('send', { commandId: 'project-work', text: 'Check a project.', target: 'local-only',
    environmentId: project.environmentIds[0], ...projectScope })
  await waitUntil(async () => (await call('history')).works?.some(item => item.status === 'success'))
  const work = (await call('history')).works.find(item => item.status === 'success')
  assert.equal(work.brief.workspace.projectId, project.id)
  const { binding } = await call('main-conversation-create', { commandId: randomUUID() })
  const conversationId = binding.conversationId
  const query = { ...selected, ...projectScope, conversationId, transfer: true, maxBytes: 65536, maxAttempts: 1, operation: 'query', keyword: 'fuchsia' }
  const grant = request => call('memory-external-authorize', { commandId: randomUUID(), request })
  const execute = async request => call('memory-external-run', { grantId: (await grant(request)).grantId, request })
  const save = (text, scope = { kind: 'main' }) => call('memory-save', { commandId: randomUUID(), text, scope })
  const privateText = 'CC-PRIVATE-fuchsia-' + randomUUID()
  const privateNote = await save(privateText)
  const workPrivate = 'CC-WORK-fuchsia-' + randomUUID()
  const privateWork = await save(workPrivate, { kind: 'work', workItemId: work.brief.workItemId })
  const retrievalStart = { mock: mockCalls, upstream: upstreamCalls.length }
  const shared = []
  for (let i = 0; i < 10; i++) {
    const note = await save('Fuchsia shared fact ' + i)
    shared.push(await call('memory-share', { commandId: 'share-' + i, id: note.id, expectedRevision: note.revision,
      main: true, conversationIds: [conversationId], workItemIds: [] }))
  }
  const { keyword: _, ...fields } = query
  await assert.rejects(grant({ ...fields, conversationId: 'main', operation: 'write', entryId: privateNote.id, revision: privateNote.revision }), { code: 'MEMORY_DENIED' })
  await assert.rejects(grant({ ...fields, operation: 'write', entryId: privateNote.id, revision: privateNote.revision }), { code: 'MEMORY_DENIED' })
  await assert.rejects(grant({ ...fields, operation: 'write', entryId: privateWork.id, revision: privateWork.revision }), { code: 'MEMORY_DENIED' })
  const exportRequest = note => ({ ...fields, conversationId: 'main', operation: 'write', entryId: note.id, revision: note.revision })
  await assert.rejects(grant({ ...exportRequest(shared[0]), maxBytes: 140 }), { code: 'MEMORY_DENIED' })
  await assert.rejects(grant({ ...query, projectId: 'project-other' }), { code: 'MEMORY_DENIED' })
  const request = exportRequest(shared[0])
  const authorized = await grant(request)
  const gate = { baseline: received.length, entered: Promise.withResolvers(), release: Promise.withResolvers() }
  holdCredential = gate
  const blocked = call('memory-external-run', { grantId: authorized.grantId, request })
  await Promise.race([gate.entered.promise, blocked.then(() => assert.fail('Expected a held credential.'))])
  await call('memory-external-revoke', { grantId: authorized.grantId })
  gate.release.resolve()
  await assert.rejects(blocked, { code: 'MEMORY_DENIED' })
  assert.equal(received.filter(row => row.params?.name === 'memory_save').length, 0)
  loseSaveReply = true
  await assert.rejects(execute(request), { code: 'UNAVAILABLE' })
  assert.equal(loseSaveReply, false)
  for (const note of shared) {
    const saved = await execute(exportRequest(note))
    const lastSave = received.findLast(row => row.params?.name === 'memory_save')
    assert.equal(saved.transferred, Buffer.byteLength(lastSave.params.arguments.text))
  }
  const correction = await call('memory-correct', { commandId: 'correct-shared', id: shared[0].id,
    expectedRevision: shared[0].revision, text: 'Fuchsia revised fact' })
  await assert.rejects(grant(exportRequest(correction)), { code: 'MEMORY_DENIED' })
  const republished = await call('memory-share', { commandId: 'reshare', id: correction.id,
    expectedRevision: correction.revision, main: true, conversationIds: [conversationId], workItemIds: [] })
  await execute(exportRequest(republished))
  output('memory-export', { approvedWrites: 11, privateRejected: true, revisionRequiresApproval: true, encodedBudgetChecked: true, preSendRevocation: true, lostReplyRecoveredOnce: true })
  const first = await execute(query)
  assert.equal(first.items.length, 8)
  assert.ok(first.cursor)
  const second = await execute({ ...query, after: first.cursor })
  assert.equal(second.items.length, 2)
  const combined = [...first.items, ...second.items]
  assert.equal(new Set(combined.map(row => row.source)).size, 10)
  assert.equal(combined.find(row => row.source === 'local:' + correction.id).content, 'Fuchsia revised fact')
  const reference = { ...selected, ...projectScope, conversationId, transfer: true, maxBytes: 65536, maxAttempts: 1,
    operation: 'read', fromGrantId: second.grantId, source: second.items[0].source, revision: second.items[0].revision }
  const reread = await execute(reference)
  assert.equal(reread.items.length, 1)
  const deletion = await execute({ ...reference, operation: 'delete', fromGrantId: reread.grantId })
  assert.equal(deletion.remoteDeletion, 'unsupported')
  assert.equal(deletion.localInvalidated, true)
  const receipt = await call('memory-external-receipt', { grantId: deletion.grantId })
  assert.equal(receipt.remoteDeletion, 'unsupported')
  assert.equal(receipt.attempts, 0)
  await assert.rejects(grant(reference), { code: 'MEMORY_DENIED' })
  const page = await execute(query)
  assert.equal(page.items.some(item => item.source === reference.source), false)
  const waiting = { entered: Promise.withResolvers(), release: Promise.withResolvers() }
  holdReply = waiting
  const pending = execute({ ...query, after: page.cursor })
  await Promise.race([waiting.entered.promise, pending.then(() => assert.fail('Expected a held search result.'))])
  await call('memory-external-revoke', { grantId: page.grantId })
  waiting.release.resolve()
  await assert.rejects(pending, { code: 'MEMORY_DENIED' })
  await assert.rejects(grant({ ...query, after: page.cursor }), { code: 'MEMORY_DENIED' })
  const visible = await execute(query)
  const withdrawn = visible.items[0]
  await call('memory-share', { commandId: 'unshare', id: withdrawn.source.slice(6),
    expectedRevision: withdrawn.revision, main: false, conversationIds: [], workItemIds: [] })
  await assert.rejects(grant({ ...reference, fromGrantId: visible.grantId, source: withdrawn.source,
    revision: withdrawn.revision }), { code: 'MEMORY_DENIED' })
  const afterRevocation = await execute(query)
  assert.equal(afterRevocation.items.length, 8)
  assert.equal(afterRevocation.cursor, undefined)
  assert.ok(afterRevocation.items.every(row => row.source !== withdrawn.source && row.source !== reference.source))
  output('memory-revoke', { oldCursorDenied: true, oldReferenceDenied: true, unsharedFiltered: true, lateResultDenied: true,
    authorizedRows: 8, receipt: receipt.remoteDeletion })
  const text = JSON.stringify(received)
  assert.equal(text.includes(privateText), false)
  assert.equal(text.includes(workPrivate), false)
  const disclosures = received.filter(row => row.params?.name === 'memory_save').map(row =>
    JSON.parse(Buffer.from(row.params.arguments.text.slice('DS-SA-MEMORY-v1 '.length), 'base64url').toString('utf8')))
  const approved = [...shared, republished]
  assert.deepEqual(disclosures.map(row => row.content), [...Array.from({ length: 10 }, (_, i) => 'Fuchsia shared fact ' + i), 'Fuchsia revised fact'])
  assert.ok(disclosures.every((row, i) => row.source === 'local:' + approved[i].id && row.revision === approved[i].revision))
  assert.ok(received.filter(row => row.params?.name === 'memory_search').every(row => !row.params.arguments.query))
  assert.equal(mockCalls, retrievalStart.mock)
  assert.equal(upstreamCalls.length, retrievalStart.upstream)
  const callsBeforeOffline = upstreamCalls.length
  const rpc = async (name, args) => {
    const response = await fetch(service.endpoint, { method: 'POST', headers: { ...headers(memoryKey), 'X-Magpie-Memory-Project-Key': projectKey },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } }) })
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.ok(!result.error && !result.result.isError)
    return result.result.content[0].text
  }
  const serverMemory = await rpc('memory_search', { scope: 'project', limit: 50 })
  const memRows = serverMemory.split(/\r?\n/u).filter(line => line.includes('DS-SA-MEMORY-v1'))
  assert.equal(memRows.length, 11)
  assert.deepEqual(memRows.map(line => JSON.parse(Buffer.from(line.split('DS-SA-MEMORY-v1 ')[1], 'base64url').toString('utf8')).content).sort(),
    disclosures.map(row => row.content).sort())
  const remoteId = /^\[([a-zA-Z0-9_-]+)\]/u.exec(memRows[0])[1]
  assert.ok((await rpc('memory_forget', { id: remoteId })).startsWith('Forgotten: [' + remoteId + ']'))
  assert.equal((await rpc('memory_search', { scope: 'project', limit: 50 })).includes('[' + remoteId + ']'), false)
  output('server-facts', { receivedRows: memRows.length, privateSends: 0, archiveConfirmed: true, reversibleSummarySends: 0 })
  await cli('gateway-key', 'memory', memoryId, 'off')
  await assert.rejects(execute(query), { code: 'UNAVAILABLE' })
  assert.equal(upstreamCalls.length, callsBeforeOffline)
  const local = await call('memory-side-query', { target: { kind: 'main', conversationId }, query: 'fuchsia' })
  assert.equal(local.length, 9)
  output('memory-controls', { account: 'separate-test-identity', project: projectKey, protocol: 'MCP-2024-11-05', records: 10,
    pages: [first.items.length, second.items.length], privateOutbound: 0, retrievalModelCalls: 0,
    revokedLateResult: 'denied', physicalDeletion: 'unsupported', localInvalidation: true, localFallback: true })
  output('complete', { source: 'published-binary', checksumVerified: true, noPublicNetwork: true })
} catch (error) {
  console.error(JSON.stringify({ stage, code: /^[A-Z0-9_]{1,80}$/u.test(error.code ?? '') ? error.code : 'CHECK_FAILED',
    recent: events.slice(-4), toolDispatches: upstreamCalls.filter(row => row.tools.length > 0).length,
    rpc: received.slice(-4).map(row => row.params?.name ?? row.method),
    at: /cc-magpie-once[.]mjs:(\d+)/u.exec(error.stack ?? '')?.[1], type: error.constructor.name }))
  process.exitCode = 1
} finally {
  holdReply?.release.resolve()
  await host?.close().catch(() => {})
  await native?.fiber.dispose().catch(() => {})
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await Promise.race([once(child, 'exit'), delay(5000)]); if (child.exitCode === null) child.kill('SIGKILL') }
  await close(proxy).catch(() => {})
  await close(upstream).catch(() => {})
}
