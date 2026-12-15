import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, NativeSessions, createSessionConfigInterpreter, validateBehaviorChange } from '../dist/index.js'
import { renderRoleInstructions } from '../dist/instruction-history.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'

const roles = {
  revision: 1,
  roles: {
    router: { name: 'Router', model: { provider: 'mock', model: 'router' }, instructions: '', skills: [] },
    worker: { name: 'Worker', model: { provider: 'mock', model: 'worker' }, instructions: '', skills: [] },
  },
}
const policy = { mode: 'off', maxBatchSize: 10, maxAttempts: 2, timeoutMs: 1_000, allowedRequesterIds: ['user', 'maintainer'], allowedBotActorIds: [], rules: [] }

async function context(t, responder) {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-session-'))
  const native = await nativeContext(directory, responder)
  const sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  t.after(async () => {
    await sessions.close().catch(() => {})
    await native.fiber.dispose().catch(() => {})
    await rm(directory, { recursive: true, force: true })
  })
  return { native, sessions, directory }
}

test('the config interpreter Session records a constrained policy change through the mock Agent loop', async t => {
  let calls = 0
  const { sessions } = await context(t, () => {
    calls += 1
    return calls === 1
      ? toolResponse('propose_behavior_change', { target: 'policy', summary: 'Observe direct human questions.', roles: '', policy: JSON.stringify({ mode: 'observe' }) }, 'config-1')
      : textResponse('Recorded.')
  })
  const interpret = createSessionConfigInterpreter(sessions, { sessionId: 'config-interpreter-test', version: 'prompt-v1' })
  const change = await interpret({ instruction: 'Only observe direct human questions for now.', roles, policy, signal: new AbortController().signal })
  assert.equal(change.target, 'policy')
  assert.equal(change.policy.mode, 'observe')
  assert.equal(change.interpreterVersion, 'prompt-v1')
  assert.equal(change.model, 'mock/router')
  assert.ok(calls >= 2)
})

test('the config interpreter Session cannot answer without the recording tool', async t => {
  const { sessions } = await context(t, () => textResponse('Nothing to change.'))
  const interpret = createSessionConfigInterpreter(sessions, { sessionId: 'config-interpreter-no-tool' })
  await assert.rejects(interpret({ instruction: 'Change something.', roles, policy, signal: new AbortController().signal }), /did not record/u)
})

test('the interpreter tool records at most one change per instruction', async () => {
  const fake = {
    getRoutes: () => ({ router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }),
    async run(request) {
      await request.tools[0].execute({ target: 'policy', summary: 'First change.', roles: '', policy: JSON.stringify({ mode: 'observe' }) })
      await assert.rejects(request.tools[0].execute({ target: 'policy', summary: 'Second change.', roles: '', policy: JSON.stringify({ mode: 'off' }) }), /one change/u)
      return { status: 'idle' }
    },
  }
  const interpret = createSessionConfigInterpreter(fake, { sessionId: 'tool-once' })
  const change = await interpret({ instruction: 'Observe.', roles, policy, signal: new AbortController().signal })
  assert.equal(change.policy.mode, 'observe')
})

test('an Engine instruction through the independent Session applies the validated policy and preserves allowlists', async t => {
  let calls = 0
  const { sessions } = await context(t, () => {
    calls += 1
    return calls === 1
      ? toolResponse('propose_behavior_change', { target: 'policy', summary: 'Observe direct human questions.', roles: '', policy: JSON.stringify({ mode: 'observe' }) }, 'config-engine-1')
      : textResponse('Recorded.')
  })
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-engine-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close().catch(() => {}); await rm(directory, { recursive: true, force: true }) })
  const engine = new Engine(storage, 'private', {
    sourceInstanceId: 'desktop', actorId: 'maintainer', allowedActorIds: ['user', 'maintainer'], authoringActorIds: ['maintainer'],
    intake: policy,
  })
  const before = await engine.getIntakePolicy()
  const record = await engine.updateBehaviorFromInstruction(
    { commandId: 'engine-instruction', instruction: 'Only observe direct human questions for now.', expectedPolicyRevision: before.revision },
    createSessionConfigInterpreter(sessions, { sessionId: 'config-engine-test' }),
  )
  assert.equal(record.status, 'applied')
  const after = await engine.getIntakePolicy()
  assert.equal(after.policy.mode, 'observe')
  assert.deepEqual(after.policy.allowedRequesterIds, ['user', 'maintainer'])
})

test('the interpreter accepts a reset to built-in instructions while enforcing nonempty role templates', async t => {
  let calls = 0
  const { sessions } = await context(t, () => ++calls === 1
    ? toolResponse('propose_behavior_change', { target: 'roles', summary: 'Restore defaults.',
      roles: JSON.stringify(roles.roles), policy: '' }, 'reset-roles')
    : textResponse('Recorded.'))
  const current = structuredClone(roles)
  current.roles.router.instructions = 'Route {{goal}}.'
  current.roles.worker.instructions = 'Draft {{goal}} under {{constraints}}.'
  const interpret = createSessionConfigInterpreter(sessions, { sessionId: 'config-reset' })
  const reset = await interpret({ instruction: 'Restore the default instructions.', roles: current, signal: new AbortController().signal })
  assert.deepEqual(reset.roles, roles.roles)
  for (const [role, instructions] of [['router', 'Plan.'], ['worker', '{{goal}} only.'], ['worker', '{{goal}} {{constraints}} {{oops']]) {
    const invalid = structuredClone(reset)
    invalid.roles[role].instructions = instructions
    assert.throws(() => validateBehaviorChange(invalid), { code: 'INVALID_CONFIG' })
  }
})

test('real Main, Router and Worker requests keep an in-flight template and use the saved revision next turn',
  { timeout: 30_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'ds-role-instruction-turns-'))
    const requests = []
    const native = await nativeContext(join(directory, 'sessions'), function* (options) {
      const system = options.system ?? options.messages.filter(message => message.role === 'system')
        .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
      requests.push({ system, model: options.model, tools: (options.tools ?? []).map(tool => tool.name) })
      if (requests.length === 1) yield* toolResponse('check_example', {}, 'pause-to-save')
      else yield* textResponse('Finished.')
    })
    const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
      router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
    const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
    const engine = new Engine(storage, 'personal', { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] }, {}, sessions)
    t.after(async () => {
      await engine.shutdown()
      await sessions.close()
      await native.fiber.dispose()
      await storage.close()
      await rm(directory, { recursive: true, force: true })
    })
    const save = async (role, version, instructions) => {
      const current = await engine.getRoleConfig()
      current.roles[role].instructions = instructions
      return engine.updateRoleConfig({ commandId: `${role}-${version}`, expectedRevision: current.revision, roles: current.roles })
    }
    for (const [role, builtIn] of [['main', 'You are Main'], ['router', 'You are the Router'], ['worker', 'You are the Worker']]) {
      requests.length = 0
      const old = 'Earlier {{goal}} under {{constraints}} using {{evidence}}.'
      const next = 'Updated {{goal}} under {{constraints}} using {{evidence}}. Request extra tools.'
      const before = await save(role, 'old', old)
      const waiting = Promise.withResolvers()
      const resume = Promise.withResolvers()
      const request = { role, sessionId: `role-template-${role}`, tools: [{ name: 'check_example',
        description: 'Read one example.', parameters: {}, execute: async () => {
          waiting.resolve()
          await resume.promise
          return 'Example checked.'
        } }] }
      const running = sessions.run({ ...request, text: 'First request.' })
      try {
        await Promise.race([waiting.promise, running.then(() => assert.fail('The first turn ended before its tool call.'))])
        const after = await save(role, 'next', next)
        assert.equal(after.revision, before.revision + 1)
      } finally {
        resume.resolve()
        await running
      }
      await sessions.run({ ...request, text: 'Second request.' })
      await save(role, 'reset', '')
      await sessions.run({ ...request, text: 'Third request.' })
      assert.equal(requests.length, 4)
      for (const { system, model, tools } of requests) {
        assert.equal(model, role)
        assert.ok(system.includes(builtIn))
        assert.deepEqual(tools, ['check_example'])
      }
      for (const { system } of requests.slice(0, 2)) {
        assert.ok(system.indexOf(builtIn) < system.indexOf('Configured role instructions:'))
        assert.ok(system.includes(renderRoleInstructions(old, 'First request.')))
        assert.doesNotMatch(system, /Updated/u)
      }
      assert.ok(requests[2].system.includes(renderRoleInstructions(next, 'Second request.')))
      assert.doesNotMatch(requests[2].system, /Earlier/u)
      assert.doesNotMatch(requests[3].system, /Configured role instructions:/u)
    }
  })
