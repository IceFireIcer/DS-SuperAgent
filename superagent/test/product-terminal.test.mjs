import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { createProductHost, Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

async function until(check) {
  const deadline = Date.now() + integrationBudget(25_000)
  while (!await check()) {
    if (Date.now() > deadline) throw new Error('The background terminal did not finish.')
    await sleep(20)
  }
}

test('the sidebar can create and close a local shell on an idle new Main before the first prompt', async t => {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'main-terminal-'))
  const workspaceRoot = join(base, 'workspace')
  await mkdir(workspaceRoot)
  await mkdir(join(base, 'core'))
  let calls = 0
  const native = await nativeContext(join(base, 'sessions'), async function* (request) {
    calls++
    if (lastUserText(request) === 'Hold') {
      if (!request.signal.aborted) await new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true }))
      return
    }
    yield* textResponse('Main reply')
  })
  let host
  t.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(base, { recursive: true, force: true })
  })
  const routes = new Map()
  const owner = { signal: new AbortController().signal, interactions: 'answer', principal: { kind: 'owner' } }
  let peer = owner
  const connection = { allowsRemoteAuthorities: false, admit: () => ({ peer }),
    fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } }
  native.provide('connection', connection)
  native.provide('connection.authentication', {})
  let grant
  native.provide('superagentClassicSession', { isDesktopPeer: candidate => candidate === owner, forPeer: () => grant })
  let shells = [{ path: 'preferred' }, { path: 'default' }]
  const open = new Map()
  const environment = agent => ({ cwd: agent.session.header.cwd })
  const retained = new Map()
  native.provide('superagentNativeTerminals', { list: () => [...open.values()], environment,
    close: (_agent, id) => open.delete(id),
    async *retain(sessionId, id, signal) {
      retained.set(id, { sessionId, signal })
      yield { type: 'retained' }
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    } })
  native.provide('typertGateway', { async invoke({ method, args }) {
    const agent = native.agents.get(args.agentId)
    if (!agent) throw new Error('Agent lookup failed before terminal creation')
    if (method === 'environment') return environment(agent)
    if (method === 'shells') return shells
    if (method === 'close') { open.delete(args.id); return }
    assert.equal(method, 'create')
    const terminal = { ...environment(agent), id: args.request.id, state: 'running', shell: args.request.shellPath ?? 'default' }
    open.set(terminal.id, terminal)
    return terminal
  } })
  host = await createProductHost(native, { databasePath: join(base, 'core', 'state.sqlite'), workspaceRoot, instanceId: 'terminals',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const { instanceId } = await host.dispatch('open')
  const originalRoute = routes.get('/api/terminal/create')
  const auxiliary = await createProductHost(native, { instanceId: 'auxiliary', workspaceRoot,
    databasePath: join(base, 'core', 'auxiliary.sqlite'), main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  await auxiliary.close()
  assert.ok(originalRoute && originalRoute === routes.get('/api/terminal/create'))
  const { binding } = await host.dispatch('main-conversation-create', { instanceId })
  const agentId = binding.mainSessionId
  const call = async (method, options = {}) => {
    const path = '/api/terminal/' + method
    const response = await routes.get(path).fetch(new Request('http://localhost' + path, { method: 'POST',
      body: JSON.stringify({ type: 'client-request', rpcId: 'fixture', method: 'terminal/' + method, payload: { args: { agentId, ...options } } }) }))
    return (await response.json()).result
  }
  assert.equal(native.agents.get(agentId), undefined)
  for (const denied of [{ ...owner, interactions: 'none' }, { ...owner, principal: { kind: 'remote' } }]) {
    peer = denied
    assert.equal((await call('environment')).ok, false)
  }
  peer = owner
  connection.allowsRemoteAuthorities = true
  assert.equal((await call('environment')).ok, false)
  connection.allowsRemoteAuthorities = false
  assert.equal((await call('environment', { agentId: binding.routerSessionId })).ok, false)
  assert.equal((await call('environment')).value.cwd, workspaceRoot)
  assert.equal((await call('shells')).value.length, 2)
  assert.equal(native.agents.get(agentId), undefined)
  const create = (id, shellPath) => call('create', { request: { id, shellPath, cols: 80, rows: 24 } })
  const first = await create('first', 'preferred')
  assert.equal(first.value.shell, 'preferred')
  assert.equal(first.value.cwd, workspaceRoot)
  const agent = native.agents.get(agentId)
  assert.ok(agent)
  assert.equal(calls, 0)
  const address = { instanceId, conversationId: binding.conversationId }
  const send = text => host.dispatch('send', { ...address, text, commandId: text })
  const [second, firstReply] = await Promise.all([create('second', 'missing'), send('First')])
  assert.equal(second.value.shell, 'default')
  assert.equal(firstReply.status, 'completed')
  assert.equal((await send('Next')).status, 'completed')
  const receipt = await host.dispatch('send', { ...address, commandId: 'hold', text: 'Hold', waitFor: 'accepted' })
  await until(() => calls === 3)
  await host.dispatch('stop-main', { ...address, commandId: 'stop', messageId: receipt.messageId })
  await until(async () => (await host.dispatch('history', { ...address, commandId: 'hold' })).receipt.status === 'stopped')
  const manager = native.get('superagentMainTerminals')
  for (const id of ['first', 'second']) {
    const lifetime = await manager.authorizeStream(owner, agentId, id)
    assert.ok(lifetime === retained.get(id).signal && !lifetime.aborted)
    await assert.rejects(manager.authorizeStream({ ...owner }, agentId, id), { code: 'SOURCE_NOT_AUTHORIZED' })
  }
  assert.equal((await call('close', { id: 'first' })).ok, true)
  assert.ok(retained.get('first').signal.aborted)
  assert.equal(retained.get('second').sessionId, agentId)
  assert.equal(retained.get('second').signal.aborted, false)
  assert.ok(native.agents.get(agentId) === agent, 'the second terminal still owns the original Main writer')
  assert.equal((await call('close', { id: 'second' })).ok, true)
  assert.equal(native.agents.get(agentId), undefined)
  assert.ok((await create('third')).ok)
  const stream = await manager.authorizeStream(owner, agentId, 'third')
  grant = { mainIds: new Set(['unrelated-main']) }
  await assert.rejects(manager.authorizeStream(owner, agentId, 'third'), { code: 'SOURCE_NOT_AUTHORIZED' })
  await until(() => stream.aborted && !native.agents.get(agentId))
  assert.equal(open.size, 0)
  grant = undefined
  shells = []
  assert.match((await call('shells')).error.message, /shell.*retry/iu)
  assert.equal(native.agents.get(agentId), undefined)
  shells = [{ path: 'default' }]
  await rmdir(workspaceRoot)
  assert.match((await call('environment')).error.message, /directory.*retry/iu)
  await mkdir(workspaceRoot)
  assert.equal(calls, 3)
  assert.ok((await create('fourth')).ok)
  const replacedSession = await manager.authorizeStream(owner, agentId, 'fourth')
  await manager.revoke(agentId)
  await until(() => replacedSession.aborted && !native.agents.get(agentId))
  assert.equal(open.size, 0)
  assert.ok((await create('fifth')).ok)
  const hostExit = await manager.authorizeStream(owner, agentId, 'fifth')
  await host.close()
  host = undefined
  await until(() => hostExit.aborted && !native.agents.get(agentId))
  assert.equal(open.size, 0)
  await assert.rejects(manager.authorizeStream(owner, agentId, 'fifth'), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('a selected work directory owns a terminal job and wakes only its original Worker', { timeout: integrationBudget(50_000) }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'r5-product-terminal-'))
  const root = join(base, 'work')
  await mkdir(root)
  const workerEvents = []
  const environment = await LocalEnvironment.open({ id: 'terminal-work', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write', 'search', 'command'], commands: {}, allowShell: true,
    assetsPath: join(base, 'assets') })
  const native = await nativeContext(join(base, 'sessions'), function* (options) {
    const text = lastUserText(options)
    const count = completedToolCount(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) { yield* textResponse('The result is available.'); return }
      if (count === 0) yield* toolResponse('delegate_work', {
        goal: 'Create terminal.txt with a PTY and verify it.', constraints: 'Use only the selected work directory.',
        acceptanceCriteria: 'Read terminal.txt and check a shell command before reporting.',
      })
      else yield* textResponse('Worker started.')
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (count === 0) workerEvents.push(text)
    if (text.startsWith('Background job')) {
      if (count === 0) yield* toolResponse('read_job_output', {
        jobId: text.match(/^Background job ([a-f0-9-]+)/u)[1], stream: 'stdout', offset: '0', maxBytes: '8192',
      })
      else if (count === 1) yield* toolResponse('read_file', { path: 'terminal.txt' })
      else if (count === 2) yield* toolResponse('run_shell', { command: process.platform === 'win32' ? 'Write-Output verified' : 'printf verified' })
      else if (count === 3) yield* toolResponse('report_ready', {
        result: 'Terminal job finished.', evidence: 'Read the file and checked shell output.', artifacts: 'terminal.txt',
      })
      else yield* textResponse('No further actions.')
      return
    }
    if (count === 0) yield* toolResponse('start_terminal', {
      command: process.platform === 'win32' ? "Set-Content -Encoding utf8 terminal.txt 'from terminal'" : "printf 'from terminal\\n' > terminal.txt",
    })
    else yield* textResponse('Terminal started in the background.')
  })
  const storage = await SqliteStorage.open(join(base, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close(); await native.fiber.dispose()
    await environment.close(); await storage.close(); await rm(base, { recursive: true, force: true })
  })
  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'run-terminal', text: 'Run a terminal job here.' })
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works[0]?.outcome?.status === 'success')
  const work = (await engine.getMainConversation({ instanceId: 'personal' })).works[0]
  const [job] = await engine.listJobs(work.receipt.ticketId)
  assert.equal(job.state, 'exited')
  assert.equal(job.exitCode, 0)
  assert.match(workerEvents.find(text => text.startsWith('Background job')), new RegExp(job.id, 'u'))
  assert.equal((await engine.conversation(work.receipt.ticketId)).assignments[0].environment.root, root)
  assert.equal((await readFile(join(root, 'terminal.txt'), 'utf8')).trim(), 'from terminal')
})
