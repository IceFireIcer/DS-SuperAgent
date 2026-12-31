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
let child, host, native, holdReply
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
  const wantsTool = JSON.stringify(body.messages).includes('CC-TOOL') && !body.messages?.some(row => row.role === 'tool')
  const delta = wantsTool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture-tool', type: 'function', function: { name: 'query_fixture', arguments: '{}' } }] }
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
  await cli('group', 'add', 'CC fallback', 'id=cc-pool', 'models=cc-first/fixture-a,cc-second/fixture-b', 'routing=order', 'stays=off')
  await withInput(['gateway-key', 'add', 'CC Gateway', '--key', '-'], gatewayKey)
  await withInput(['gateway-key', 'add', 'CC Memory', '--key', '-'], memoryKey)
  const keys = await cli('gateway-key', 'list')
  const idFor = name => keys.split(/\r?\n/u).find(line => line.includes(name))?.trim().split(/\s+/u)[0]
  const gatewayId = idFor('CC Gateway'), memoryId = idFor('CC Memory')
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
    const completed = request.messages.some(row => row.role === 'tool')
    if (completed) return yield* textResponse('Recorded.')
    if (request.model === 'main') return yield* toolResponse('delegate_work', {
      items: [{ goal: 'Check the shared record', constraints: 'Use the selected project.', acceptanceCriteria: 'Confirm the scope.' }],
    })
    return yield* toolResponse('report_ready', { result: 'Verified.', evidence: 'Used the selected project scope.' })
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
  const service = { id: 'magpie-notes', account: 'cc-memory', endpoint: publicOrigin + '/mcp/magpie/memory',
    projectKey, version, method: 'magpie-keyword', billing: 'self-hosted-unmetered', password: async () => memoryKey }
  const config = { databasePath: join(root, 'data', 'product.sqlite'), instanceId, actorId: 'owner', workspaceRoot,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' }, externalMemory: [service] }
  host = await createProductHost(native, config)
  const call = (endpoint, payload = {}) => {
    stage = endpoint
    events.push(endpoint)
    return host.dispatch(endpoint, { instanceId, ...payload })
  }
  await host.dispatch('open')
  const model = 'cc-first/fixture-a'
  await call('provider-add', { provider: 'magpie-test', custom: true, api: 'openai-completions', baseURL: publicOrigin + '/v1', key: gatewayKey,
    models: [{ id: model, contextWindow: 32000, maxTokens: 2048 }] })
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

  stage = 'memory'
  const denyMemory = await fetch(service.endpoint, { method: 'POST', headers: headers(gatewayKey),
    body: JSON.stringify({ jsonrpc: '2.0', id: 'no', method: 'tools/list', params: {} }) })
  assert.ok([401, 403].includes(denyMemory.status))
  const denyModel = await fetch(publicOrigin + '/v1/chat/completions', { method: 'POST', headers: headers(memoryKey),
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'No model grant' }] }) })
  assert.equal(denyModel.status, 403)
  const services = await call('memory-external-services')
  assert.equal(services[0].method, 'magpie-keyword')
  const selected = { serviceId: service.id, account: service.account, destination: service.endpoint }
  const verified = await call('memory-external-verify', selected)
  assert.equal(verified.verified, true)
  assert.equal(verified.deletable, false)
  const { projects, workspaces } = await call('workspace-list')
  const project = projects.find(item => item.root === workspaceRoot) ?? projects[0]
  const workspace = workspaces.find(item => item.projectIds.includes(project.id))
  const projectScope = { workspaceId: workspace.id, projectId: project.id }
  await call('send', { commandId: 'project-work', text: 'Check a project.', target: 'local-only',
    environmentId: project.environmentIds[0], ...projectScope })
  await waitUntil(async () => (await call('history')).works?.some(item => item.status === 'success'))
  const work = (await call('history')).works.find(item => item.status === 'success')
  assert.equal(work.brief.workspace.projectId, project.id)
  const { binding } = await call('main-conversation-create', { commandId: 'second' })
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
  await assert.rejects(grant({ ...fields, operation: 'write', entryId: privateNote.id, revision: privateNote.revision }), { code: 'MEMORY_DENIED' })
  await assert.rejects(grant({ ...fields, operation: 'write', entryId: privateWork.id, revision: privateWork.revision }), { code: 'MEMORY_DENIED' })
  for (const note of shared) {
    await execute({ ...fields, operation: 'write', entryId: note.id, revision: note.revision })
  }
  const first = await execute(query)
  assert.equal(first.items.length, 8)
  assert.ok(first.cursor)
  const second = await execute({ ...query, after: first.cursor })
  assert.equal(second.items.length, 2)
  const reference = { ...selected, ...projectScope, conversationId, transfer: true, maxBytes: 65536, maxAttempts: 1,
    operation: 'read', fromGrantId: second.grantId, source: second.items[0].source, revision: second.items[0].revision }
  const reread = await execute(reference)
  assert.equal(reread.items.length, 1)
  const deletion = await execute({ ...reference, operation: 'delete', fromGrantId: reread.grantId })
  assert.equal(deletion.remoteDeletion, 'unsupported')
  assert.equal(deletion.localInvalidated, true)
  await assert.rejects(grant(reference), { code: 'MEMORY_DENIED' })
  const page = await execute(query)
  const waiting = { entered: Promise.withResolvers(), release: Promise.withResolvers() }
  holdReply = waiting
  const pending = execute({ ...query, after: page.cursor })
  await Promise.race([waiting.entered.promise, pending.then(() => assert.fail('Expected a held search result.'))])
  await call('memory-external-revoke', { grantId: page.grantId })
  waiting.release.resolve()
  await assert.rejects(pending, { code: 'MEMORY_DENIED' })
  const text = JSON.stringify(received)
  assert.equal(text.includes(privateText), false)
  assert.equal(text.includes(workPrivate), false)
  const disclosures = received.filter(row => row.params?.name === 'memory_save').map(row =>
    JSON.parse(Buffer.from(row.params.arguments.text.slice('DS-SA-MEMORY-v1 '.length), 'base64url').toString('utf8')))
  assert.deepEqual(disclosures.map(row => row.content), Array.from({ length: 10 }, (_, i) => 'Fuchsia shared fact ' + i))
  assert.ok(disclosures.every((row, i) => row.source === 'local:' + shared[i].id && row.revision === shared[i].revision))
  assert.ok(received.filter(row => row.params?.name === 'memory_search').every(row => !row.params.arguments.query))
  assert.equal(mockCalls, retrievalStart.mock)
  assert.equal(upstreamCalls.length, retrievalStart.upstream)
  const callsBeforeOffline = upstreamCalls.length
  await cli('gateway-key', 'memory', memoryId, 'off')
  await assert.rejects(execute(query), { code: 'UNAVAILABLE' })
  assert.equal(upstreamCalls.length, callsBeforeOffline)
  const local = await call('memory-side-query', { target: { kind: 'main', conversationId }, query: 'fuchsia' })
  assert.equal(local.length, 10)
  output('memory-controls', { account: service.account, project: projectKey, protocol: 'MCP-2024-11-05', records: 10,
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
