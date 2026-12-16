import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, NativeSessions } from '../dist/index.js'
import { ProactiveWork } from '../dist/proactive-work.js'
import { SourceEvents } from '../dist/source-events.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { lastUserText } from './input-support.mjs'

test('proactive Router records the request snapshot when settings change before model dispatch', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-proactive-router-version-'))
  const requests = []
  const native = await nativeContext(join(directory, 'sessions'), function* (request) {
    const system = request.system ?? request.messages.filter(message => message.role === 'system')
      .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
    requests.push({ sessionId: request.sessionId, model: request.model, text: lastUserText(request), system })
    yield* textResponse('No further work is needed.')
  })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const instanceId = 'personal'
  const source = { kind: 'github', sourceInstanceId: 'github:example/project', actorId: 'receiver',
    allowedActorIds: ['receiver'], allowedThreadIds: ['example/project#1'], versionOrder: 'sequence' }
  const events = new SourceEvents(storage, instanceId, source)
  const engine = new Engine(storage, instanceId, source, {}, sessions, [], {}, {}, {}, {}, {}, {
    rootDirectory: join(directory, 'reviews'), prepare: async () => ({ summary: 'Review complete.' }),
    sourceAvailable: () => true, authorizeWork: async () => {}, authorizeAction: async () => {},
    onPrepared: (tx, run) => router.enqueue(tx, run), route: (id, signal) => router.route(id, signal),
  })
  const router = new ProactiveWork(storage, instanceId, engine, sessions, source.actorId)
  const captured = Promise.withResolvers()
  const resume = Promise.withResolvers()
  t.after(async () => {
    resume.resolve()
    await engine.shutdown(); await router.close(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  await engine.updateProactiveRules({ commandId: 'enable-review', expectedRevision: 1, rules: [{
    id: 'review', name: 'Review failures', enabled: true, mode: 'execute', communication: 'silent',
    match: { sourceInstanceIds: [source.sourceInstanceId], actorKinds: ['ci'], addressing: ['direct'] },
    budget: { maxRuns: 2, windowMs: 3_600_000 },
  }] })
  const prepare = async objectId => {
    const input = { threadId: 'example/project#1', objectId, authorKind: 'ci', authorId: source.actorId,
      addressing: 'direct', text: `Review failure ${objectId}.` }
    const receipt = await events.receive({ ...input, commandId: `receive-${objectId}`, type: 'created', version: '1' })
    assert.equal(receipt.status, 'recorded')
    const [run] = await engine.evaluateProactive({ ...input, eventId: receipt.eventId, sourceInstanceId: source.sourceInstanceId })
    assert.equal(run.authorization?.kind, 'rule')
    return run
  }
  const save = (base, model, instructions) => engine.updateRoleConfig({ commandId: `save-${model}`, expectedRevision: base.revision,
    roles: { ...base.roles, router: { ...base.roles.router, model: { provider: 'mock', model }, instructions } } })
  const before = await save(await engine.getRoleConfig(), 'router-old', 'Earlier Router instruction for {{goal}}')
  const first = await prepare('first')
  // The native prompt is already assembled here. Let the real use recorder run only after the save.
  const runSession = sessions.run.bind(sessions)
  t.mock.method(sessions, 'run', request => runSession({ ...request, onBeforeModel: async () => {
    captured.resolve(request.sessionId)
    await resume.promise
    await request.onBeforeModel()
  } }), { times: 1 })
  const routing = engine.effects.drain()
  let after
  try {
    const sessionId = await Promise.race([captured.promise, routing.then(() => assert.fail('Router ended before dispatch.'))])
    assert.equal(sessionId, (await router.view(first)).routerSessionId)
    assert.deepEqual(await engine.getRoleConfigUses(sessionId), [])
    assert.equal(requests.length, 0)
    after = await save(before, 'router-new', 'Updated Router instruction for {{goal}}')
    assert.equal(after.revision, before.revision + 1)
  } finally {
    resume.resolve()
    await routing
  }
  const second = await prepare('second')
  await engine.effects.drain()
  assert.equal(requests.length, 2)
  for (const [request, run, config, excluded] of [
    [requests[0], first, before, 'Updated Router instruction'],
    [requests[1], second, after, 'Earlier Router instruction'],
  ]) {
    const work = await router.view(run)
    assert.equal(work.reason, 'ROUTER_DECLINED')
    assert.equal(request.sessionId, work.routerSessionId)
    assert.equal(request.model, config.roles.router.model.model)
    assert.match(request.system, /You are the Router[\s\S]*Configured role instructions:/u)
    assert.ok(request.system.includes(config.roles.router.instructions.replace('{{goal}}', () => request.text)))
    assert.equal(request.system.includes(excluded), false)
    const uses = await engine.getRoleConfigUses(request.sessionId)
    assert.deepEqual(uses.map(use => [use.role, use.revision, use.router]), [['router', config.revision, config.roles.router.model]])
  }
})
