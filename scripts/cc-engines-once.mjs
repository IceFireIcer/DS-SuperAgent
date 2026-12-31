import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync, fork } from 'node:child_process'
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
  at: /cc-engines-once\.mjs:(\d+)/u.exec(error?.stack ?? '')?.[1],
  stage: /query-start|initialize|session-run|shutdown|spawn|capability|transport|model|provider|plugin|config|permission|aborted/iu.exec(error?.message ?? '')?.[0] })
const task = 'Check the assigned fixture. Return CC-REVIEW-OK.'
const file = 'review.txt'
const cwd = join(root, 'case')
const modelChecks = new Map()
const pending = new Map()
const releaseLateResponse = Promise.withResolvers()
const lateResponse = Promise.withResolvers()
for (const name of ['case', 'profile', 'parent', 'codex', 'codex-other', 'claude', 'sdk']) await mkdir(join(root, name))
process.env.DSH_HOME = join(root, 'profile')
const { nativeContext, routerResponse, textResponse, toolResponse } = await import('../superagent/dev/native-mock.mjs')
const { sendMockReply } = await import('../superagent/dsh/dev/mock-llm.mjs')
const [{ default: Fs }, { default: WorkingDirectory }, { default: Subprocess }, { default: Subagents }, { SessionId }] =
  await Promise.all(['fs-local', 'working-directory', 'subprocess-local', 'subagent', 'session'].map(id => imported('@deepseek-ai/dsh-' + id)))
const { Agent } = await imported('@mariozechner/pi-agent-core')
const { registerFauxProvider, fauxToolCall, fauxAssistantMessage, fauxText } = await imported('@mariozechner/pi-ai')
const { Type } = await imported('typebox')
const { reviewSources } = await import('../superagent/test/preparation-review-sources.mjs')
const [{ executionEngineStatus, requireNativeDelegation }] = await reviewSources('external-delegation')
if (process.argv[3] === '--pi-crash') {
  try { await piCrashChild(process.argv[4]) }
  catch (error) { process.send?.({ kind: 'failed', ...errorFacts(error) }) }
  process.exit(1)
}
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
  const key = raw.includes('CC-MODEL-MISSING') ? 'unavailable' : raw.includes('CC-CANCEL-ME') ? 'cancel'
    : raw.includes('CC-WRITE') ? 'write' : raw.includes('CC-READ') ? 'read' : 'base'
  const target = engine + '-' + key
  const count = (modelChecks.get(target) ?? 0) + 1
  modelChecks.set(target, count)
  if (process.argv[3] === '--provider-crash') {
    process.send({ kind: 'request', engine, count })
    return
  }
  if (key === 'unavailable') {
    response.writeHead(400, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'Controlled model is unavailable.', type: 'invalid_request_error', code: 'model_not_found' } }))
    return
  }
  if (key === 'cancel') {
    pending.get(target)?.()
    if (engine === 'codex') {
      await releaseLateResponse.promise
      const closed = response.destroyed || response.writableEnded
      if (!closed) codexReply(response, 'resp_' + id, 'CC-LATE-REPLY')
      lateResponse.resolve(closed ? 'transport-closed' : 'late-reply-sent')
      return
    }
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
    if (provider !== 'native') {
      const before = [...modelChecks]
      await assert.rejects(native.subagents.sendMessage(parent.agent, run.childId,
        [{ type: 'text', text: 'CC-DISALLOWED-FOLLOWUP' }], { signal: AbortSignal.timeout(3000) }))
      assert.deepEqual([...modelChecks], before)
    }
    const answer = result.output.some(block => block.type === 'text' && block.text.includes('CC-REVIEW-OK'))
    output(provider, { childId: run.childId, stop: result.stopReason, answer, diagnostic: !!result.diagnostic,
      stage: errorFacts({ message: result.diagnostic }).stage, usageAvailable: !!result.usage, cleanup: true,
      ...(provider !== 'native' ? { followup: 'rejected', delivery: 'caller' } : {}) })
    if (cancel) assert.equal(result.stopReason, 'aborted')
    else { assert.equal(result.stopReason, 'completed'); assert.equal(answer, true) }
    return result
  } finally { clearTimeout(limit) }
}

async function interruptedProvider(provider, reason) {
  const prefix = provider === 'claude-code' ? 'claude' : 'sdk'
  const before = await snapshot()
  const started = Promise.withResolvers()
  const busy = (await native.subagents.capacityOf(parent.agent)).running
  pending.set(prefix + '-cancel', started.resolve)
  const run = await launch(provider, task + ' CC-CANCEL-ME')
  try {
    await Promise.race([started.promise, delay(16_000, null, { ref: false }).then(() => assert.fail('Model did not start.'))])
    if (reason === 'timeout') await delay(150)
    if (reason === 'parent') native.subagents.interrupt(run.childId, { kind: 'ancestor', agent: parent.agent })
    else await run.dispose()
    const result = await run.result
    await run.dispose()
    assert.equal(result.stopReason, 'aborted')
    assert.deepEqual(await run.result, result)
    assert.deepEqual(await snapshot(), before)
    assert.equal((await native.subagents.capacityOf(parent.agent)).running, busy)
    output('provider-stop', { provider, reason, childId: run.childId, stop: result.stopReason,
      changed: false, cleanup: true, returnedSlots: 1, usageAvailable: !!result.usage })
  } finally {
    pending.delete(prefix + '-cancel')
    await run.dispose()
  }
}

async function installServices(context, directory) {
  await context.plugin(Fs, { cwd: directory })
  await context.plugin(Subprocess)
  await context.plugin(WorkingDirectory, {})
  await context.plugin(Subagents, {})
}

async function providerCrash(provider) {
  const directory = await mkdtemp(join(root, 'external-host-'))
  const child = fork(fileURLToPath(import.meta.url), ['--isolated', '--provider-crash', provider],
    { cwd: directory, env: { ...process.env, HOME: directory }, detached: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const started = Promise.withResolvers()
  const accepted = Promise.withResolvers()
  const death = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
  child.on('message', event => {
    if (event.kind === 'request') started.resolve(event)
    if (event.kind === 'accepted') accepted.resolve(event)
  })
  child.once('error', started.reject)
  const source = join(directory, 'case')
  let receipt
  try {
    const [request, original] = await Promise.race([
      Promise.all([started.promise, accepted.promise]),
      death.then(() => assert.fail('Host exited before acceptance.')),
      delay(25_000, null, { ref: false }).then(() => assert.fail('External provider did not begin.')),
    ])
    assert.equal(request.engine, provider === 'codex' ? 'codex' : 'claude')
    assert.equal(request.count, 1)
    assert.equal(original.provider, provider)
    receipt = original
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      // Only this detached fixture Host and its provider process group have this id.
      process.kill(-child.pid, 'SIGKILL')
      assert.equal((await death).signal, 'SIGKILL')
    }
  }
  const restored = await nativeContext(join(directory, 'parent'), () => assert.fail('Cannot reopen a one-shot child.'))
  let owner
  try {
    await installServices(restored, source)
    const plugin = await imported('@deepseek-ai/dsh-subagent-' + provider)
    await restored.plugin(plugin.default ?? plugin, provider === 'codex' ? codex : claude)
    owner = await restored.agents.resume({ resumeSessionId: SessionId(receipt.parentId) })
    const members = () => owner.agent.session.snapshotEvents().filter(event => event.type === 'subagent/catalog')
    const initial = members()
    assert.equal(initial.length, 1)
    assert.ok(JSON.stringify(initial[0].data).includes(receipt.childId))
    assert.ok(JSON.stringify(initial[0].data).includes('external'))
    const before = [...modelChecks]
    await assert.rejects(restored.subagents.sendMessage(owner.agent, SessionId(receipt.childId),
      [{ type: 'text', text: 'CC-DISALLOWED-FOLLOWUP' }], { signal: AbortSignal.timeout(3000) }))
    assert.deepEqual(members(), initial)
    assert.deepEqual([...modelChecks], before)
    assert.equal(restored.subagents.capacityOf(owner.agent).running, 0)
    assert.equal(await readFile(join(source, file), 'utf8'), 'CC-ORIGINAL\n')
    output('provider-host-exit', { provider, parentId: owner.agent.id, childId: receipt.childId, signal: 'SIGKILL',
      membership: 'external', result: 'unknown', cleanup: 'unknown', relaunches: 0, followup: 'rejected', changed: false })
  } finally { await owner?.dispose(); await restored.fiber.dispose() }
}

async function piCrashChild(mode) {
  const { SqliteStorage } = await import('../superagent/dist/storage.js')
  const [{ Subagents: ProductSubagents }, { UsageBudgets }] = await reviewSources('subagents', 'usage-budgets')
  const ledger = await SqliteStorage.open(join(root, 'work.sqlite'))
  const instanceId = 'pi-crash'
  const ticketId = 'controlled-ticket'
  const generation = 'controlled-generation'
  const assignmentId = 'controlled-assignment'
  const mandateId = 'approved'
  const hang = () => new Promise(() => {})
  await writeFile(join(cwd, file), 'CC-ORIGINAL\n')
  const context = await nativeContext(join(root, 'sessions'), function* () {
    process.send({ kind: 'model' })
    if (mode === 'model') yield* textResponse('Completed answer before billing acknowledgement.', { inputTokens: 7, outputTokens: 2, totalTokens: 9 })
    else yield* toolResponse('write_file', { path: file, text: 'CC-WRITTEN\n' }, 'crash-write')
  })
  const caller = await context.agents.create({ sessionId: SessionId('original-worker'), meta: { cwd },
    agentOptions: { provider: 'mock', model: 'worker' } })
  const runtime = new ProductSubagents(context, ledger, instanceId, 'first-process', { pi: 'read-write' })
  runtime.setHandlers({ settledIn: async (_tx, record) => { process.send({ kind: 'failed', code: 'EARLY_' + record.state.toUpperCase() }) } })
  const budgets = new UsageBudgets(ledger, instanceId)
  await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'child-cost', expectedRevision: 0,
    level: 'purpose', targetId: 'delegation', period: 'lifetime', limits: { calls: 3 } })
  runtime.configureBudgets({
    reserve: request => budgets.reserve(request),
    cancel: id => budgets.cancel(id),
    async settle(id, usage, durationMs) {
      if (mode === 'model') { process.send({ kind: 'ready' }); await hang() }
      await budgets.settle(id, usage, durationMs)
    },
  })
  const tool = { name: 'write_file', description: 'Write the approved isolated fixture.',
    parameters: { path: { type: 'string', required: true }, text: { type: 'string', required: true } },
    async execute(args) {
      assert.equal(args.path, file)
      assert.equal(args.text, 'CC-WRITTEN\n')
      await writeFile(join(cwd, file), args.text)
      process.send({ kind: 'ready' })
      await hang()
    } }
  const scope = { parent: caller.agent, cwd, environmentId: 'fixture', mandateId,
    tools: [tool], model: { provider: 'mock', model: 'worker' }, configurationRevision: 1,
    authorize: async () => {}, guard: async () => {}, checkDestination: async () => {}, recordUse: async () => {} }
  const record = await ledger.transaction(instanceId, async tx => {
    const triggerId = 'controlled-trigger'
    await tx.insert('trigger', triggerId, { id: triggerId, source: { kind: 'user' } })
    await tx.insert('ticket', ticketId, { id: ticketId, state: 'open', mandateId, triggerId })
    await tx.insert('assignment', ticketId, { ticketId, id: assignmentId, generation, state: 'running',
      sessionId: caller.agent.id, environment: { id: 'fixture' } })
    return runtime.start(tx, { engine: 'pi', id: 'original-child', ticketId, assignmentId, generation, mandateId,
      task: 'Write the fixture only when authorized.', scope })
  })
  const { id, sessionId } = record
  process.send({ kind: 'accepted', record: { id, sessionId, ticketId, generation, assignmentId } })
  runtime.attach(record, scope)
  await hang()
}

async function piProcessCrash(mode) {
  const [{ Subagents: ProductSubagents }, { UsageBudgets }] = await reviewSources('subagents', 'usage-budgets')
  const { SqliteStorage } = await import('../superagent/dist/storage.js')
  const directory = await mkdtemp(join(root, 'pi-crash-'))
  const child = fork(fileURLToPath(import.meta.url), ['--isolated', '--pi-crash', mode],
    { cwd: directory, env: { ...process.env, HOME: directory }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  let accepted
  let calls = 0
  let exited = false
  const death = new Promise(resolve => child.once('exit', (code, signal) => { exited = true; resolve({ code, signal }) }))
  const stopped = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', () => reject(new Error('Pi process exited before its verified boundary.')))
    child.on('message', event => {
      if (event.kind === 'accepted') accepted = event.record
      if (event.kind === 'model') calls++
      if (event.kind === 'failed') reject(Object.assign(new Error('Pi stopped before the checkpoint.'), { code: event.code }))
      if (event.kind === 'ready') resolve()
    })
  })
  try {
    await Promise.race([stopped, delay(15_000, undefined, { ref: false }).then(() => assert.fail('No durable Pi boundary.'))])
    child.kill('SIGKILL')
    assert.equal((await death).signal, 'SIGKILL')
    assert.equal(calls, 1)
    const ledger = await SqliteStorage.open(join(directory, 'work.sqlite'))
    const recovered = new ProductSubagents({ get: () => undefined }, ledger, 'pi-crash', 'replacement-process')
    let relays = 0
    recovered.setHandlers({ settledIn: async () => { relays++ } })
    try {
      const budgets = new UsageBudgets(ledger, 'pi-crash')
      const first = await budgets.reconcile()
      const repeat = await budgets.reconcile()
      assert.deepEqual(first, { settled: mode === 'model' ? 1 : 0, unresolved: 0 })
      assert.deepEqual(repeat, { settled: 0, unresolved: 0 })
      const balance = (await budgets.list()).budgets[0]
      assert.equal(balance.used.calls, 1)
      if (mode === 'model') assert.equal(balance.used.tokens, 9)
      await recovered.recover()
      const view = await recovered.view(accepted.ticketId, accepted.id)
      assert.equal(view.state, 'unknown')
      assert.equal(view.sessionId, accepted.sessionId)
      assert.equal(view.generation, accepted.generation)
      assert.equal(view.assignmentId, accepted.assignmentId)
      assert.equal(view.cleanupConfirmedAt, undefined)
      assert.equal((await ledger.transaction('pi-crash', tx => recovered.reservations(tx, accepted.ticketId))).length, 1)
      assert.equal(await readFile(join(directory, 'case', file), 'utf8'), mode === 'model' ? 'CC-ORIGINAL\n' : 'CC-WRITTEN\n')
      assert.equal(view.operations?.[0]?.state, mode === 'model' ? undefined : 'pending')
      assert.equal(relays, 0)
      output('pi-process-exit', { mode, pid: child.pid, id: accepted.id, sessionId: view.sessionId, generation: view.generation,
        assignmentId: view.assignmentId, calls, state: view.state, tokens: view.usage.totalTokens, settled: first.settled,
        pendingWrite: mode === 'write', returned: relays })
    } finally { await recovered.shutdown(); await ledger.close() }
  } finally { if (!exited) { child.kill('SIGKILL'); await death } }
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
    if (mode === 'cancel' || mode === 'timeout') {
      while (!input.signal.aborted) await delay(4)
      yield* textResponse('CC-LATE-OUTPUT')
      return
    }
    if (mode === 'stale') {
      await store.transaction(instance, async tx => {
        const current = await tx.get('assignment', ticketId)
        await tx.replace('assignment', ticketId, { ...current, generation: 'replacement' })
      })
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
  const runtime = new ProductSubagents(context, store, instance, 'first-host', { pi: permissions, deadlineMs: mode === 'timeout' ? 1000 : 8000 })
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
      if (mode === 'lost-receipt' || mode === 'read-failure') throw new Error('Lost fixture operation response.')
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
      if (view.settled || view.state === 'unknown' && mode === 'lost-receipt' && view.phase === 'cleanup') break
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
      id, mandateId, sessionId: view.sessionId, state: view.state, phase: view.phase, version: view.engineVersion ?? pin, tools: view.tools,
      touched, changed, calls: view.usage?.calls, tokens: view.usage?.totalTokens, charges: charges.size, callbackCount,
      measured: view.usage?.reportedCalls, stop: view.cancelReason, cleaned: !!view.cleanupConfirmedAt })
    assert.equal(view.parentSessionId, caller.agent.id)
    assert.equal(view.assignmentId, assignmentId)
    assert.equal(view.generation, generation)
    assert.equal(view.cwd, cwd)
    const unreconciled = mode === 'lost-receipt'
    const expectedCallbacks = ['cancel', 'stale', 'lost-receipt'].includes(mode) ? 0 : 1
    assert.equal(view.settled, !unreconciled)
    assert.equal(!!view.cleanupConfirmedAt, !unreconciled)
    const terminal = { normal: 'completed', cancel: 'cancelled', timeout: 'cancelled', 'lost-receipt': 'unknown' }
    assert.equal(view.state, terminal[mode] ?? 'failed')
    if (engine === 'pi') {
      assert.deepEqual(view.operations?.map(row => row.tool) ?? [], touched)
      for (const operation of view.operations ?? []) {
        assert.match(operation.id, /^[a-f0-9]{64}$/u)
        assert.equal(operation.state, unreconciled ? 'pending' : mode === 'read-failure' ? 'failed' : 'completed')
        assert.equal('parameterDigest' in operation || 'resultDigest' in operation, false)
        assert.equal(!!operation.endedAt, !unreconciled)
      }
    }
    if (mode === 'timeout') assert.equal(view.cancelReason, 'deadline')
    assert.equal(callbackCount, expectedCallbacks)
    assert.ok([...charges.values()].every(value => value !== 'held'))
    if (mode === 'normal') {
      assert.deepEqual(touched, [action])
      assert.equal(changed, action === 'write_file')
      assert.equal(view.result.text, 'CC-REVIEW-OK')
      assert.equal(view.usage.totalTokens, 9)
      assert.equal(view.usage.calls, 2)
      assert.equal(view.usage.reportedCalls, 1)
      assert.equal(charges.size, 2)
    } else {
      assert.equal(changed, unreconciled)
      assert.equal(toolSets.length, 1)
      assert.deepEqual(touched, ['read-failure', 'lost-receipt', 'revoke'].includes(mode) ? [action] : [])
    }
    const restored = new ProductSubagents(context, store, instance, 'next-host', { pi: permissions })
    await restored.recover()
    const after = await restored.view(ticketId, id)
    if (unreconciled) {
      assert.equal(after.state, 'unknown')
      assert.equal(after.sessionId, view.sessionId)
      assert.equal((await store.transaction(instance, tx => restored.reservations(tx, ticketId))).length, 1)
      assert.deepEqual(touched, ['write_file'])
    } else assert.deepEqual(after, view)
    await restored.shutdown()
    assert.equal(callbackCount, expectedCallbacks)
  } finally {
    await runtime.shutdown()
    await caller.dispose()
    await context.fiber.dispose()
  }
}

async function productEngineAdmission() {
  const { createProductHost } = await import('../superagent/dist/index.js')
  const directory = await mkdtemp(join(root, 'product-admission-'))
  const context = await nativeContext(join(directory, 'sessions'), () => assert.fail('No model request expected.'))
  const instanceId = 'engine-admission'
  const route = model => ({ model, provider: 'mock' })
  let host
  try {
    host = await createProductHost(context, { databasePath: join(directory, 'work.sqlite'), instanceId, actorId: 'owner',
      main: route('main'), router: route('router'), worker: route('worker'), subagents: { pi: 'read' } })
    const status = await host.dispatch('worker-engine-status', { instanceId })
    await assert.rejects(host.dispatch('worker-engine-status', { instanceId }, { id: 'remote' }), { code: 'SOURCE_NOT_AUTHORIZED' })
    const external = status.engines.filter(engine => engine.engine !== 'dsh')
    assert.equal(external.length, 4)
    assert.deepEqual(status.engines.filter(engine => engine.worker.status === 'available').map(row => row.engine), ['dsh'])
    const pi = external.find(entry => entry.engine === 'pi')
    assert.equal(pi.delegation.status, 'available')
    assert.deepEqual(pi.tools, ['read_file'])
    const profile = { id: 'review', name: 'Review', instructions: 'Review the file only.', model: { mode: 'follow-worker' }, skills: [], mcp: [] }
    for (const { engine } of external) {
      await assert.rejects(host.dispatch('worker-profile-create', { instanceId, commandId: 'request-' + engine,
        profile: { ...profile, engine } }), { code: 'UNAVAILABLE' })
    }
    assert.equal((await host.dispatch('worker-profile-list', { instanceId })).length, 0)
    await host.dispatch('worker-profile-create', { instanceId, commandId: 'request-dsh', profile: { ...profile, engine: 'dsh' } })
    assert.equal((await host.dispatch('worker-profile-list', { instanceId })).length, 1)
    output('product-engine-admission', { instanceId, worker: 'dsh', blocked: external.map(item => item.engine),
      piScope: pi.scope, tools: pi.tools, launches: status.assessment.launches, remote: 'rejected' })
  } finally { await host?.close(); await context.fiber.dispose() }
}

async function originalMain(engineId, write) {
  const [{ Engine }, { NativeSessions }, { LocalEnvironment }, { ProductUsage }] =
    await reviewSources('engine', 'native-sessions', 'local-environment', 'product-usage')
  const { memoryStorage } = await import('../superagent/test/fixtures/memory-storage.mjs')
  const { lastUserText, completedToolCount } = await import('../superagent/test/input-support.mjs')
  const instanceId = 'original-main'
  const actorId = 'controlled-user'
  const attempt = randomUUID()
  const expected = write ? 'CC-WRITTEN' : 'CC-ORIGINAL'
  const scope = write ? 'read-write' : 'read'
  await writeFile(join(cwd, file), 'CC-ORIGINAL\n')
  const environment = await LocalEnvironment.open({ id: 'approved-project', root: cwd, instanceId,
    allowedActorIds: [actorId], permissions: ['read', 'write'], commands: {} })
  const storage = memoryStorage()
  const seen = []
  const relays = []
  const context = await nativeContext(join(root, attempt), function* (options) {
    const input = lastUserText(options)
    const count = completedToolCount(options)
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (options.model === 'main') {
      if (!count && !input.startsWith('[Work update]')) yield* toolResponse('delegate_work', { items: [{
        goal: write ? 'Write review.txt and read it back.' : 'Inspect review.txt.',
        constraints: 'Use the approved project only.', acceptanceCriteria: 'Check the file independently.' }] })
      else yield* textResponse('Main acknowledged the work.')
      return
    }
    if (input === task) {
      seen.push(options.tools.map(tool => tool.name).sort())
      if (write && !count) yield* toolResponse('write_file', { path: file, text: 'CC-WRITTEN\n' }, 'child-write')
      else if (count === Number(write)) yield* toolResponse('read_file', { path: file }, 'child-read')
      else {
        assert.ok(JSON.stringify(options.messages.at(-1)).includes(expected))
        yield* textResponse('CC-REVIEW-OK', { inputTokens: 7, outputTokens: 2, totalTokens: 9 })
      }
      return
    }
    if (input.startsWith('Subagent ')) {
      if (!count) {
        relays.push({ parent: options.sessionId, input })
        yield* toolResponse('read_file', { path: file }, 'parent-read')
      } else if (count === 1) {
        assert.ok(JSON.stringify(options.messages.at(-1)).includes(expected))
        yield* toolResponse('report_ready', { result: 'The review file is verified.', evidence: 'The original Worker read ' + expected,
          ...(write ? { artifacts: file } : {}) }, 'parent-report')
      } else yield* textResponse('Verified.')
      return
    }
    if (!count) yield* toolResponse('delegate_subagent', { task, engine: engineId })
    else yield* textResponse('Child started.')
  })
  const route = model => ({ provider: 'mock', model })
  const sessions = new NativeSessions(context, { main: route('main'), router: route('router'), worker: route('worker') })
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'product-desktop', actorId, allowedActorIds: [actorId],
    authoringActorIds: [actorId] }, { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment], {}, {}, { pi: scope })
  try {
    const status = executionEngineStatus(context, undefined, scope).engines.find(row => row.engine === 'pi')
    assert.equal(status.delegation.status, 'available')
    assert.equal(status.worker.status, 'blocked')
    await assert.rejects(engine.createWorkerProfile({ instanceId, commandId: 'reject-pi', profile: {
      id: 'candidate', name: 'Candidate', engine: 'pi', model: { mode: 'follow-worker' }, instructions: '', skills: [], mcp: [],
    } }), { code: 'UNAVAILABLE' })
    assert.equal((await engine.listWorkerProfiles(instanceId)).length, 0)
    assert.equal(seen.length, 0)
    await engine.openMain({ instanceId })
    engine.effects.start()
    await engine.sendMainMessage({ instanceId, commandId: 'dispatch', environmentId: environment.config.id,
      text: write ? 'Write and verify review.txt.' : 'Inspect review.txt.' })
    let work
    for (let k = 0; k < 450; k++) {
      work = (await engine.getMainConversation({ instanceId })).works[0]
      if (work?.outcome?.status === 'success' || work?.control?.assignment?.state === 'ended' && work?.outcome?.status === 'failed') break
      await delay(25)
    }
    const ticketId = work?.receipt?.ticketId
    const children = ticketId ? await engine.listSubagents(ticketId) : []
    const child = children[0]
    const ticket = ticketId ? await engine.conversation(ticketId) : undefined
    const childUsage = (await new ProductUsage(storage, instanceId, sessions).read()).roles.subagent
    const observed = await snapshot()
    output('original-main', { engine: engineId, ticketId, assignmentId: child?.assignmentId, generation: child?.generation,
      mandateId: child?.mandateId, parent: child?.parentSessionId, sessionId: child?.sessionId, messageId: child?.messageId,
      engineVersion: child?.engineVersion ?? pin, id: child?.id, scope, status: child?.state, work: work?.outcome?.status,
      mainReceipt: work?.receipt?.status, returned: relays.length, verified: observed.content === expected + '\n',
      childCalls: seen.length, reportedCalls: childUsage?.reportedCalls, tokens: childUsage?.totalTokens,
      missingUsage: childUsage?.cost.missingUsageCalls, stopped: !!child?.cleanupConfirmedAt,
      independentPi: status.worker.status, piProfileLaunches: 0 })
    assert.equal(work?.outcome?.status, 'success')
    assert.equal(children.length, 1)
    assert.equal(child.engine ?? 'dsh', engineId)
    assert.equal(child.cwd, cwd)
    assert.equal(child.state, 'completed')
    assert.equal(child.result.text, 'CC-REVIEW-OK')
    assert.equal(child.generation, ticket.assignments[0].generation)
    assert.equal(child.assignmentId, ticket.assignments[0].id)
    assert.equal(child.parentSessionId, ticket.assignments[0].sessionId)
    assert.equal(ticket.reports.length, 1)
    assert.ok(ticket.reports[0].toolFacts.some(fact => fact.tool === 'read_file' && fact.outcome === 'success'))
    assert.equal(relays.length, 1)
    assert.equal(relays[0].parent, child.parentSessionId)
    assert.ok(relays[0].input.includes(child.id))
    assert.equal(childUsage.calls, 2 + Number(write))
    assert.equal(childUsage.reportedCalls, 1)
    assert.equal(childUsage.totalTokens, 9)
    assert.equal(childUsage.cost.missingUsageCalls, 1 + Number(write))
    assert.equal(observed.content, expected + '\n')
    assert.equal(seen.length, childUsage.calls)
    if (engineId === 'pi') for (const names of seen) assert.deepEqual(names, write ? ['read_file', 'write_file'] : ['read_file'])
  } finally {
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await context.fiber.dispose()
    await environment.close()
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
  await installServices(native, cwd)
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
  if (process.argv[3] === '--provider-crash') {
    const provider = process.argv[4]
    const run = await launch(provider, task, { delivery: 'parent' })
    assert.ok(await native.sessions.flush(parent.agent.session))
    process.send({ kind: 'accepted', parentId: parent.agent.id, provider, childId: run.childId })
    await run.result
    assert.fail('The external run ended before its Host was killed.')
  }
  await check('native', async () => outcome('native', await launch('spawn', task, { maxDepth: 1 })))
  for (const provider of ['dsh-sdk', 'claude-code', 'codex']) {
    await check('preflight-' + provider, async () => {
      assert.throws(() => requireNativeDelegation(provider), { code: 'UNAVAILABLE' })
      const before = [...modelChecks]
      await assert.rejects(launch(provider, task, { maxDepth: 1 }), { code: 'UNSUPPORTED_CAPABILITY' })
      await assert.rejects(launch(provider, task, { signal: AbortSignal.abort() }))
      assert.deepEqual([...modelChecks], before)
      output('preflight', { provider, modelCalls: 0, denied: 'UNSUPPORTED_CAPABILITY', preCancelled: 'rejected' })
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
    await Promise.race([started, delay(16000, null, { ref: false }).then(() => assert.fail('No second Codex request.'))])
    const responses = await Promise.allSettled([outcome('codex-A', accepted), outcome('codex-B', cancelled, true)])
    releaseLateResponse.resolve()
    const late = await lateResponse.promise
    assert.ok(responses.every(item => item.status === 'fulfilled'))
    assert.deepEqual(await cancelled.result, responses[1].value)
    assert.equal(responses[1].value.output.some(part => part.text?.includes('CC-LATE-REPLY')), false)
    assert.ok(modelChecks.get('codex-base') > 0 && modelChecks.get('codex-cancel') > 0)
    assert.deepEqual(await snapshot(), before)
    output('codex-workspace', { changed: false, independent: true, late, lateDelivery: false })
  })
  await check('provider-unavailable', async () => {
    const before = [...modelChecks]
    await assert.rejects(launch('cc-provider-not-installed', task))
    assert.deepEqual([...modelChecks], before)
    output('provider-unavailable', { modelCalls: 0, fallback: false })
  })
  await check('claude-start-failure', async () => {
    const before = [...modelChecks]
    const busy = native.subagents.capacityOf(parent.agent).running
    const run = await launch('claude-code', task, { cwd: join(root, 'unavailable-claude-project') }).catch(() => undefined)
    if (run) {
      const result = await run.result
      await run.dispose()
      assert.equal(result.stopReason, 'error')
    }
    assert.equal(native.subagents.capacityOf(parent.agent).running, busy)
    assert.deepEqual([...modelChecks], before)
    output('claude-start-failure', { stop: run ? 'error' : 'rejected', modelCalls: 0, slotsLost: 0 })
  })
  for (const id of ['claude-code', 'codex']) await check('host-exit-' + id, () => providerCrash(id))
  for (const [provider, reason] of [['dsh-sdk', 'timeout'], ['claude-code', 'cancel'], ['claude-code', 'parent'], ['claude-code', 'timeout']]) {
    await check(provider + '-' + reason, () => interruptedProvider(provider, reason))
  }
  await check('codex-unavailable', async () => {
    const before = await snapshot()
    const run = await launch('codex', task + ' CC-MODEL-MISSING')
    const result = await run.result
    await run.dispose()
    assert.equal(result.stopReason, 'error')
    assert.ok(modelChecks.get('codex-unavailable') > 0)
    assert.deepEqual(await snapshot(), before)
    output('codex-unavailable', { childId: run.childId, stop: result.stopReason, diagnostic: !!result.diagnostic,
      changed: false, cleanup: true, usageAvailable: !!result.usage })
  })
  await check('pi-read', () => piLoop(false))
  await check('pi-write', () => piLoop(true))
  await check('product-engine-admission', productEngineAdmission)
  for (const engine of ['dsh', 'pi']) {
    for (const action of ['read_file', 'write_file']) {
      await check(engine + '-product-' + action, () => boundedDelegation(engine, action))
    }
  }
  for (const engine of ['dsh', 'pi']) for (const mode of ['cancel', 'timeout']) {
    await check(engine + '-product-' + mode, () => boundedDelegation(engine, 'read_file', mode))
  }
  for (const mode of ['denied', 'revoke', 'read-failure', 'stale']) {
    await check('pi-product-' + mode, () => boundedDelegation('pi', 'read_file', mode))
  }
  await check('pi-product-lost-receipt', () => boundedDelegation('pi', 'write_file', 'lost-receipt'))
  for (const mode of ['model', 'write']) await check('pi-crash-' + mode, () => piProcessCrash(mode))
  for (const engine of ['dsh', 'pi']) for (const write of [false, true]) {
    await check(engine + '-main-' + (write ? 'write' : 'read'), () => originalMain(engine, write))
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
