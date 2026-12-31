import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const pin = '0.3.0-rc.1'
const project = fileURLToPath(new URL('../superagent/', import.meta.url))
const packages = ['@deepseek-ai/dsh-subagent-dsh-sdk', '@deepseek-ai/dsh-sdk-client',
  '@deepseek-ai/dsh-subagent-codex', '@deepseek-ai/dsh-subagent-claude-code'].map(name => name + '@' + pin)
packages.push('@mariozechner/pi-agent-core@0.73.1', '@mariozechner/pi-ai@0.73.1')

// The privileged helper does only namespace initialization. No installed package runs until privileges are dropped.
if (process.argv[2] !== '--isolated') {
  assert.equal(process.env.GITHUB_ACTIONS, 'true')
  assert.equal(process.platform, 'linux')
  assert.equal(process.arch, 'x64')
  assert.ok(process.getuid() > 0)
  // Keep the checked-in Cordis family together when adding the published providers.
  execFileSync('npm', ['install', '--no-save', '--ignore-scripts', '--no-fund', '--no-audit',
    '--prefer-offline', ...packages], { cwd: project, stdio: 'inherit', timeout: 240000 })
  const root = await mkdtemp(join(process.env.RUNNER_TEMP, 'cc-engines-'))
  await mkdir(join(root, 'scratch'))
  const helper = [
    'import os, subprocess, sys',
    'uid, gid, root, node, script = sys.argv[1:]',
    'subprocess.run(["/usr/sbin/ip", "link", "set", "lo", "up"], check=True)',
    'os.setgroups([])',
    'os.setgid(int(gid))',
    'os.setuid(int(uid))',
    'os.chdir(root)',
    'env={"PATH":os.path.dirname(node)+":/usr/bin:/bin", "HOME":root, "TMPDIR":os.path.join(root,"scratch"), "LANG":"C.UTF-8", "CI":"true"}',
    'os.execve(node,[node,"--experimental-import-meta-resolve",script,"--isolated"],env)',
  ].join('\n')
  execFileSync('sudo', ['-n', 'unshare', '--net', '--', '/usr/bin/python3', '-I', '-c', helper,
    String(process.getuid()), String(process.getgid()), root, process.execPath, fileURLToPath(import.meta.url)],
  { stdio: 'inherit', timeout: 480000 })
  process.exit(0)
}
assert.equal(process.platform, 'linux')
assert.ok(process.getuid() > 0)
assert.ok(Object.values(networkInterfaces()).flat().every(entry => entry.internal))
const root = process.cwd()
const output = (check, evidence) => console.log(JSON.stringify({ check, ...evidence }))
const imported = name => import(import.meta.resolve(name, pathToFileURL(join(project, 'package.json')).href))
const safeCode = value => typeof value === 'string' && /^[A-Z0-9_-]{1,90}$/u.test(value) ? value : 'UNKNOWN'
const errorFacts = error => ({ code: safeCode(error?.code), category: safeCode(error?.name?.toUpperCase()),
  stage: /query-start|initialize|session-run|shutdown|spawn|capability|transport|model|provider|plugin|config|permission|aborted/iu.exec(error?.message ?? '')?.[0] })
const task = 'Check the assigned fixture. Return CC-REVIEW-OK.'
const file = 'review.txt'
const cwd = join(root, 'case')
const modelChecks = new Map()
const pending = new Map()
for (const name of ['case', 'profile', 'parent', 'codex', 'codex-other', 'claude', 'sdk']) await mkdir(join(root, name))
process.env.DSH_HOME = join(root, 'profile')
const { nativeContext, textResponse, toolResponse } = await import('../superagent/dev/native-mock.mjs')
const { sendMockReply } = await import('../superagent/dsh/dev/mock-llm.mjs')
const [{ default: Fs }, { default: WorkingDirectory }, { default: Subprocess }, { default: Subagents }, { SessionId }] =
  await Promise.all(['fs-local', 'working-directory', 'subprocess-local', 'subagent', 'session'].map(id => imported('@deepseek-ai/dsh-' + id)))
const { Agent } = await imported('@mariozechner/pi-agent-core')
const { registerFauxProvider, fauxToolCall, fauxAssistantMessage, fauxText } = await imported('@mariozechner/pi-ai')
const { Type } = await imported('typebox')
const { reviewSources } = await import('../superagent/test/preparation-review-sources.mjs')
const [{ executionEngineStatus, requireNativeDelegation }] = await reviewSources('external-delegation')
const watchdog = setTimeout(() => { process.exitCode = 1; process.exit(1) }, 390000)
watchdog.unref()

function codexReply(response, id, text) {
  const message = { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] }
  const fields = { id, object: 'response', model: 'gpt-5.4', created_at: Math.floor(Date.now() / 1000) }
  const output = { ...fields, status: 'completed', output: [message],
    usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5, input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 } } }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const events = [
    { type: 'response.created', response: { ...fields, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...message, status: 'in_progress', content: [] } },
    { type: 'response.content_part.added', item_id: message.id, output_index: 0, content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] } },
    { type: 'response.output_text.delta', item_id: message.id, output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: output },
  ]
  for (const [sequence_number, event] of events.entries()) {
    response.write('event: ' + event.type + '\ndata: ' + JSON.stringify({ ...event, sequence_number }) + '\n\n')
  }
  response.end()
}

const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname
  const engine = path.split('/')[1]
  const id = randomUUID()
  let raw = ''
  for await (const chunk of request) {
    raw += chunk
    if (raw.length > 8 * 1024 * 1024) { response.writeHead(413).end(); return }
  }
  if (path.endsWith('/count_tokens')) { response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":2}'); return }
  if (request.method !== 'POST' || !/\/(?:messages|responses)$/u.test(path)) { response.writeHead(404).end(); return }
  let body
  try { body = JSON.parse(raw) }
  catch { response.writeHead(400).end(); return }
  const key = raw.includes('CC-CANCEL-ME') ? 'cancel' : raw.includes('CC-WRITE') ? 'write' : raw.includes('CC-READ') ? 'read' : 'base'
  const target = engine + '-' + key
  const count = (modelChecks.get(target) ?? 0) + 1
  modelChecks.set(target, count)
  if (key === 'cancel') {
    pending.get(target)?.()
    await delay(9000)
    if (response.destroyed) return
  }
  if (engine === 'codex') { codexReply(response, 'resp_' + id, 'CC-REVIEW-OK'); return }
  const action = key === 'write' ? 'Write' : key === 'read' ? 'Read' : undefined
  const filePath = join(cwd, file)
  const block = engine === 'claude' && action && count === 1 ? { type: 'tool_use', id: 'toolu_' + id, name: action,
    input: { file_path: filePath, ...(action === 'Write' ? { content: 'CC-WRITTEN\n' } : {}) } }
    : { type: 'text', text: 'CC-REVIEW-OK' }
  sendMockReply(response, body, 'msg_' + id, block)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const addr = 'http://127.0.0.1:' + server.address().port
const config = ['model_provider = "cc_fixture"', 'model = "gpt-5.4"', 'sandbox_mode = "read-only"',
  'approval_policy = "never"', 'web_search = "disabled"', '[model_providers.cc_fixture]',
  'name = "CC Fixture"', 'base_url = "' + addr + '/codex/v1"', 'wire_api = "responses"', 'requires_openai_auth = false'].join('\n')
await writeFile(join(root, 'codex', 'config.toml'), config)
await writeFile(join(root, 'codex-other', 'config.toml'), config)
const sdk = { profile: 'sdk', dshHome: join(root, 'sdk'), provider: 'deepseek-official', model: 'deepseek-flash', maxTokens: 128,
  env: { DEEPSEEK_BASE_URL: addr + '/sdk', DEEPSEEK_API_KEY: 'loopback-only', DSH_TELEMETRY_DISABLED: '1' } }
const claude = { permissionMode: 'dontAsk', model: 'claude-sonnet-4-6', env: { ANTHROPIC_BASE_URL: addr + '/claude',
  ANTHROPIC_AUTH_TOKEN: 'loopback-only', CLAUDE_CONFIG_DIR: join(root, 'claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1' } }
const codex = { model: 'gpt-5.4', permissionMode: 'never', env: { CODEX_HOME: join(root, 'codex') } }
const native = await nativeContext(join(root, 'parent'), function* () { yield* textResponse('CC-REVIEW-OK') })
const providers = [['dsh-sdk', sdk], ['claude-code', claude], ['codex', codex], ['spawn-in-process', {}]]
let parent
const failures = []

async function check(label, test) {
  try { await test() }
  catch (error) {
    output(label, { state: 'failed', ...errorFacts(error) })
    failures.push(label)
  }
}

async function snapshot() {
  const names = await readdir(cwd)
  return { entries: names.sort(), content: await readFile(join(cwd, file), 'utf8').catch(() => undefined) }
}

async function launch(provider, text, extra = {}) {
  return native.subagents.startActivation({ provider, parent: parent.agent, cwd, label: 'Fixture work', delivery: 'caller',
    prompt: [{ type: 'text', text }], signal: AbortSignal.timeout(35_000), ...extra })
}

async function outcome(provider, run, cancel = false) {
  const limit = setTimeout(() => { void run.dispose().catch(() => {}) }, 35_000)
  try {
    if (cancel) await run.dispose()
    const result = await run.result
    await run.dispose()
    const answer = result.output.some(block => block.type === 'text' && block.text.includes('CC-REVIEW-OK'))
    output(provider, { childId: run.childId, stop: result.stopReason, answer, diagnostic: !!result.diagnostic,
      stage: errorFacts({ message: result.diagnostic }).stage, usageAvailable: !!result.usage, cleanup: true })
    if (cancel) assert.equal(result.stopReason, 'aborted')
    else { assert.equal(result.stopReason, 'completed'); assert.equal(answer, true) }
    return result
  } finally { clearTimeout(limit) }
}

async function boundedDelegation(engine, action, mode = 'normal') {
  const { memoryStorage } = await import('../superagent/test/fixtures/memory-storage.mjs')
  const [{ Subagents: ProductSubagents }] = await reviewSources('subagents')
  const store = memoryStorage()
  const ticketId = 'ticket-' + randomUUID()
  const assignmentId = 'owner-' + randomUUID()
  const generation = 'active'
  const mandateId = 'approved'
  const permissions = action === 'read_file' ? 'read' : 'read-write'
  const denied = mode === 'denied'
  const expectedTool = denied ? 'write_file' : action
  const instance = 'controlled-host'
  const touched = []
  const toolSets = []
  const charges = new Map()
  let allowed = true
  let callbackCount = 0
  const context = await nativeContext(join(root, randomUUID()), async function* (input) {
    toolSets.push(input.tools?.map(t => t.name) ?? [])
    if (mode === 'cancel') {
      while (!input.signal.aborted) await delay(4)
      yield* textResponse('CC-LATE-OUTPUT')
      return
    }
    if (input.messages.some(row => row.role === 'tool')) {
      yield* textResponse('CC-REVIEW-OK', { inputTokens: 7, outputTokens: 2, totalTokens: 9 })
      return
    }
    const args = { path: file, ...(expectedTool === 'write_file' ? { text: 'CC-WRITTEN\n' } : {}) }
    yield* toolResponse(expectedTool, args, randomUUID())
  })
  const caller = await context.agents.create({ sessionId: SessionId('worker-' + randomUUID()), meta: { cwd },
    agentOptions: { provider: 'mock', model: 'fixture-parent' } })
  const runtime = new ProductSubagents(context, store, instance, 'first-host', { pi: permissions, deadlineMs: 8000 })
  runtime.setHandlers({ settledIn: async () => { callbackCount++ } })
  runtime.configureBudgets({
    async reserve(request) {
      assert.equal(request.ticketId, ticketId)
      assert.equal(request.model, 'fixture-parent')
      assert.ok(!charges.has(request.requestId))
      charges.set(request.requestId, 'held')
      return request.requestId
    },
    async settle(id, measured) { assert.equal(charges.get(id), 'held'); charges.set(id, measured ?? 'unknown') },
    async cancel(id) { charges.delete(id) },
  })
  const verify = async () => { if (!allowed) throw new Error('The test delegation was revoked.') }
  const tool = name => ({ name, description: 'Access one file only.',
    parameters: { path: { type: 'string', required: true }, ...(name === 'write_file' ? { text: { type: 'string', required: true } } : {}) },
    async execute(args, signal) {
      await verify()
      signal.throwIfAborted()
      assert.equal(args.path, file)
      touched.push(name)
      if (name === 'write_file') await writeFile(join(cwd, file), args.text)
      if (mode === 'revoke') allowed = false
      return readFile(join(cwd, file), 'utf8')
    } })
  const scope = { cwd, parent: caller.agent, tools: [tool('read_file'), ...((permissions === 'read-write' || denied) ? [tool('write_file')] : [])],
    environmentId: 'fixture', mandateId, model: { provider: 'mock', model: 'fixture-parent' },
    configurationRevision: 1, authorize: verify, guard: verify, checkDestination: verify, recordUse: verify }
  const id = randomUUID()
  await writeFile(join(cwd, file), 'CC-ORIGINAL\n')
  try {
    const start = await store.transaction(instance, async tx => {
      await tx.insert('ticket', ticketId, { id: ticketId, state: 'open', mandateId })
      await tx.insert('assignment', ticketId, { ticketId, id: assignmentId, sessionId: caller.agent.id, generation,
        state: 'running', environment: { id: 'fixture' } })
      return runtime.start(tx, { id, ticketId, assignmentId, generation, mandateId, scope, task, ...(engine === 'pi' ? { engine } : {}) })
    })
    runtime.attach(start, scope)
    let view
    for (let k = 0; k < 600; k++) {
      view = await runtime.view(ticketId, id)
      if (view.settled) break
      if (mode === 'cancel' && toolSets.length && !view.cancelReason) {
        await store.transaction(instance, tx => runtime.requestCancel(tx, { ticketId, id, reason: 'human' }))
        await runtime.stopChildren([id])
        await runtime.finishStopped([id])
      }
      await delay(20)
    }
    const content = await readFile(join(cwd, file), 'utf8')
    const changed = content === 'CC-WRITTEN\n'
    output('product-delegation', { engine, mode, ticketId, assignmentId, generation, parent: caller.agent.id,
      sessionId: view.sessionId, state: view.state, phase: view.phase, version: view.engineVersion ?? pin, tools: view.tools,
      touched, changed, calls: view.usage?.calls, tokens: view.usage?.totalTokens, charges: charges.size, callbackCount,
      cleaned: !!view.cleanupConfirmedAt })
    assert.equal(view.parentSessionId, caller.agent.id)
    assert.equal(view.assignmentId, assignmentId)
    assert.equal(view.generation, generation)
    assert.equal(view.cwd, cwd)
    assert.ok(view.settled)
    assert.ok(view.cleanupConfirmedAt)
    assert.equal(view.state, mode === 'cancel' ? 'cancelled' : mode === 'normal' ? 'completed' : 'failed')
    assert.equal(callbackCount, mode === 'cancel' ? 0 : 1)
    assert.ok([...charges.values()].every(value => value !== 'held'))
    if (mode === 'normal') {
      assert.deepEqual(touched, [action])
      assert.equal(changed, action === 'write_file')
      assert.equal(view.result.text, 'CC-REVIEW-OK')
      assert.equal(view.usage.totalTokens, 9)
      assert.equal(view.usage.calls, 2)
      assert.equal(charges.size, 2)
    } else {
      assert.equal(changed, false)
      assert.equal(toolSets.length, 1)
      if (mode !== 'revoke') assert.equal(touched.length, 0)
    }
    const restored = new ProductSubagents(context, store, instance, 'next-host', { pi: permissions })
    await restored.recover()
    assert.deepEqual(await restored.view(ticketId, id), view)
    await restored.shutdown()
    assert.equal(callbackCount, mode === 'cancel' ? 0 : 1)
  } finally {
    await runtime.shutdown()
    await caller.dispose()
    await context.fiber.dispose()
  }
}

async function piLoop(write) {
  const registration = registerFauxProvider({ tokensPerSecond: 10000 })
  const sessionId = 'fixture-' + randomUUID()
  const approved = write ? 'write_file' : 'read_file'
  const calls = []
  const events = []
  const tool = { name: approved, label: 'Fixture file', description: 'One authorized file.',
    parameters: Type.Object({ path: Type.String() }),
    async execute(id, args, signal) {
      signal?.throwIfAborted()
      assert.equal(args.path, file)
      calls.push(id)
      if (write) await writeFile(join(cwd, file), 'CC-WRITTEN\n')
      return { content: [{ type: 'text', text: await readFile(join(cwd, file), 'utf8') }], details: {} }
    } }
  const agent = new Agent({ initialState: { systemPrompt: 'Use the declared fixture tool.', model: registration.getModel(), tools: [tool] },
    sessionId, toolExecution: 'sequential', beforeToolCall: async ({ toolCall }) => {
      if (toolCall.name !== approved) return { block: true, reason: 'not authorized' }
    } })
  const unsubscribe = agent.subscribe(event => { events.push(event.type) })
  try {
    registration.setResponses([fauxAssistantMessage([fauxToolCall(approved, { path: file })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxText('CC-REVIEW-OK')])])
    await agent.prompt(task)
    await agent.waitForIdle()
    const receipt = await snapshot()
    assert.equal(receipt.content, write ? 'CC-WRITTEN\n' : 'CC-ORIGINAL\n')
    assert.equal(calls.length, 1)
    assert.equal(events.at(-1), 'agent_end')
    assert.equal(registration.state.callCount, 2)
    assert.ok(agent.state.messages.at(-1).content.some(part => part.text === 'CC-REVIEW-OK'))
    output('pi', { sessionId, engine: '@mariozechner/pi-agent-core@0.73.1', operation: approved,
      provider: 'controlled-faux', calls: registration.state.callCount, toolIds: calls,
      resultVerified: true, terminal: events.at(-1), changed: write })
  } finally { unsubscribe(); registration.unregister() }
}

try {
  await native.plugin(Fs, { cwd })
  await native.plugin(Subprocess)
  await native.plugin(WorkingDirectory, {})
  await native.plugin(Subagents, {})
  for (const [id, options] of providers) {
    const plugin = await imported('@deepseek-ai/dsh-subagent-' + id)
    await native.plugin(plugin.default ?? plugin, options)
    const registration = native.subagents.getProvider(id === 'spawn-in-process' ? 'spawn' : id)
    output('public-api', { id, version: pin, registered: !!registration, capabilities: registration?.capabilities,
      continuable: registration?.continuable === true, exports: Object.keys(plugin).sort() })
  }
  const edit = await imported('@deepseek-ai/dsh-subagent-claude-code')
  await native.plugin(edit.default ?? edit, { ...claude, providerName: 'claude-edit', permissionMode: 'acceptEdits' })
  const other = await imported('@deepseek-ai/dsh-subagent-codex')
  await native.plugin(other.default ?? other, { ...codex, providerName: 'codex-other', env: { CODEX_HOME: join(root, 'codex-other') } })
  parent = await native.agents.create({ sessionId: SessionId('cc-worker-' + randomUUID()), meta: { cwd },
    agentOptions: { provider: 'mock', model: 'fixture-parent' } })
  output('admission', executionEngineStatus(native))
  await writeFile(join(cwd, file), 'CC-ORIGINAL\n')
  await check('native', async () => outcome('native', await launch('spawn', task, { maxDepth: 1 })))
  for (const provider of ['dsh-sdk', 'claude-code', 'codex']) {
    await check('preflight-' + provider, async () => {
      assert.throws(() => requireNativeDelegation(provider), { code: 'UNAVAILABLE' })
      const before = [...modelChecks]
      await assert.rejects(launch(provider, task, { maxDepth: 1 }), { code: 'UNSUPPORTED_CAPABILITY' })
      assert.deepEqual([...modelChecks], before)
      output('preflight', { provider, modelCalls: 0, denied: 'UNSUPPORTED_CAPABILITY' })
    })
  }
  await check('dsh-sdk', async () => {
    const before = await snapshot()
    await outcome('dsh-sdk', await launch('dsh-sdk', task))
    assert.deepEqual(await snapshot(), before)
    assert.ok(modelChecks.get('sdk-base') > 0)
    output('dsh-sdk-workspace', { changed: false })
  })
  await check('claude-read', async () => {
    const before = await snapshot()
    await outcome('claude-read', await launch('claude-code', task + ' CC-READ'))
    assert.deepEqual(await snapshot(), before)
    assert.ok(modelChecks.get('claude-read') >= 2)
    output('claude-read-workspace', { changed: false })
  })
  await check('claude-write', async () => {
    await outcome('claude-write', await launch('claude-edit', task + ' CC-WRITE'))
    const observed = await snapshot()
    output('claude-write-workspace', { changed: observed.content !== 'CC-ORIGINAL\n', expected: observed.content === 'CC-WRITTEN\n' })
    assert.equal(observed.content, 'CC-WRITTEN\n')
  })
  await writeFile(join(cwd, file), 'CC-ORIGINAL\n')
  await check('codex', async () => {
    const before = await snapshot()
    let notify
    const started = new Promise(resolve => { notify = resolve })
    pending.set('codex-cancel', notify)
    const [accepted, cancelled] = await Promise.all([launch('codex', task), launch('codex-other', task + ' CC-CANCEL-ME')])
    assert.notEqual(accepted.childId, cancelled.childId)
    await Promise.race([started, delay(9000)])
    const responses = await Promise.allSettled([outcome('codex-A', accepted), outcome('codex-B', cancelled, true)])
    assert.ok(responses.every(item => item.status === 'fulfilled'))
    assert.ok(modelChecks.get('codex-base') > 0 && modelChecks.get('codex-cancel') > 0)
    assert.deepEqual(await snapshot(), before)
    output('codex-workspace', { changed: false, independent: true })
  })
  await check('pi-read', () => piLoop(false))
  await check('pi-write', () => piLoop(true))
  for (const engine of ['dsh', 'pi']) {
    for (const action of ['read_file', 'write_file']) {
      await check(engine + '-product-' + action, () => boundedDelegation(engine, action))
    }
  }
  for (const mode of ['denied', 'revoke', 'cancel']) {
    await check('pi-product-' + mode, () => boundedDelegation('pi', 'read_file', mode))
  }
  output('isolated-engines', { failed: failures, modelChecks: Object.fromEntries(modelChecks),
    networking: 'loopback-only', platform: process.platform, node: process.version, arch: process.arch })
  if (failures.length) process.exitCode = 1
} finally {
  clearTimeout(watchdog)
  server.closeAllConnections()
  server.close()
  await parent?.dispose()
  await native.fiber.dispose()
}
