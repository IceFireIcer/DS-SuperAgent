import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'

const source = { sourceInstanceId: 'desktop', actorId: 'alice', allowedActorIds: ['alice'] }
const routes = { main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }

test('one Instance keeps a distinct Main conversation across windows and restart without making work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-'))
  const requests = []
  const native = await nativeContext(join(directory, 'sessions'), function* (request) {
    requests.push(request)
    const users = request.messages.filter(message => message.role === 'user')
    yield* textResponse(users.length === 1 ? 'Hello Alice.' : 'Your name is Alice.')
  })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, routes)
  let engine = new Engine(storage, 'personal', source, {}, sessions)
  t.after(async () => {
    await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const first = await engine.openMain({ instanceId: 'personal' })
  const otherWindow = await engine.openMain({ instanceId: 'personal' })
  assert.deepEqual(otherWindow, first)
  assert.notEqual(first.mainSessionId, first.routerSessionId)
  await Promise.all([
    engine.sendMainMessage({ instanceId: 'personal', commandId: 'hello', text: 'My name is Alice.' }),
    engine.sendMainMessage({ instanceId: 'personal', commandId: 'hello', text: 'My name is Alice.' }),
  ])
  await engine.shutdown()
  engine = new Engine(storage, 'personal', source, {}, sessions)
  assert.deepEqual(await engine.openMain({ instanceId: 'personal' }), first)
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'remember', text: 'What is my name?' })
  const history = await engine.getMainConversation({ instanceId: 'personal' })
  assert.deepEqual(history.messages.map(message => [message.role, message.text]), [
    ['user', 'My name is Alice.'], ['main', 'Hello Alice.'], ['user', 'What is my name?'], ['main', 'Your name is Alice.'],
  ])
  assert.equal(new Set(history.messages.map(message => message.id)).size, 4)
  const latest = await engine.getRecentMainConversation({ instanceId: 'personal', limit: 1 })
  assert.deepEqual(latest.messages.map(message => message.text), ['Your name is Alice.'])
  assert.equal(latest.cursor, 4)
  const earlier = await engine.getRecentMainConversation({ instanceId: 'personal', limit: 1, before: latest.cursor })
  assert.deepEqual(earlier.messages.map(message => message.text), ['What is my name?'])
  assert.equal(requests.length, 2)
  assert.ok(requests.every(request => request.model === 'main'))
  assert.deepEqual(requests[0].tools.map(tool => tool.name).sort(), ['delegate_work', 'follow_up_work', 'query_work', 'read_work_evidence'])
  assert.deepEqual((await engine.getRoleConfigUses(first.mainSessionId)).map(use => [use.role, use.revision, use.main.model]), [['main', 1, 'main'], ['main', 1, 'main']])
  assert.deepEqual((await engine.listTickets()).items, [])
})

test('Main history projects native user and assistant bodies without exposing internal Session instructions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-event-history-'))
  const native = await nativeContext(join(directory, 'sessions'), function* () { yield* textResponse('Reply from DSH events.') })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, routes)
  const engine = new Engine(storage, 'personal', source, {}, sessions)
  t.after(async () => {
    await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'event-history', text: 'Input from DSH events.' })
  const stored = await storage.transaction('personal', tx => tx.scan('main-message', { limit: 10 }))
  assert.deepEqual(stored.items.map(item => item.value.text), ['', ''], 'the durable Main message index stores no DSH transcript bodies')
  const commands = await storage.transaction('personal', tx => tx.scan('main-command', { limit: 10 }))
  assert.equal(commands.items.some(item => Object.hasOwn(item.value, 'text')), false,
    'completed Main commands release their temporary recovery input after DSH records it')
  for (const item of stored.items) {
    const message = item.value
    await storage.transaction('personal', tx => tx.replace('main-message', item.id, { ...message, text: 'Legacy body must not win.' }))
  }

  const history = await engine.getMainConversation({ instanceId: 'personal' })
  assert.deepEqual(history.messages.map(message => [message.role, message.text]), [
    ['user', 'Input from DSH events.'], ['main', 'Reply from DSH events.'],
  ])
  assert.equal(history.messages.some(message => message.text.includes('user-facing collaborator')), false)
})

test('an adopted DSH Session keeps its transcript through paging, new input and Engine restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-adopted-history-'))
  const native = await nativeContext(join(directory, 'sessions'), function* (request) {
    const lastUser = request.messages.filter(message => message.role === 'user').at(-1)
    yield* textResponse(lastUser?.content?.[0]?.text === 'Earlier DSH input.' ? 'Earlier DSH reply.' : 'New Main reply.')
  })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const workspace = await realpath(directory)
  const sessions = new NativeSessions(native, { ...routes, mainCwd: workspace })
  let engine = new Engine(storage, 'personal', source, {}, sessions)
  t.after(async () => {
    await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  const sessionId = await sessions.createMainSession(workspace)
  await sessions.run({ role: 'main', sessionId, messageId: 'ordinary-input', text: 'Earlier DSH input.', tools: [] })
  const binding = await engine.adoptMainSession({ instanceId: 'personal', sessionId })
  const address = { instanceId: 'personal', conversationId: binding.conversationId }
  const metadata = await engine.mainConversationMetadata(address)
  assert.equal(metadata.title, 'Earlier DSH input.')
  assert.equal(metadata.titleSource, 'automatic')
  const adopted = await engine.getMainConversation({ ...address, limit: 1 })
  assert.deepEqual(adopted.messages.map(message => [message.role, message.text]), [['user', 'Earlier DSH input.']])
  assert.equal(adopted.cursor, 1)
  const adoptedReply = await engine.getMainConversation({ ...address, after: adopted.cursor })
  assert.deepEqual(adoptedReply.messages.map(message => [message.role, message.text]), [['main', 'Earlier DSH reply.']])
  assert.deepEqual((await engine.getMainConversation({ instanceId: 'personal' })).messages, [])

  await engine.sendMainMessage({ ...address, commandId: 'after-adoption', text: 'New Main input.' })
  const history = await engine.getMainConversation(address)
  assert.deepEqual(history.messages.map(message => [message.role, message.text]), [
    ['user', 'Earlier DSH input.'], ['main', 'Earlier DSH reply.'], ['user', 'New Main input.'], ['main', 'New Main reply.'],
  ])
  await engine.shutdown()
  engine = new Engine(storage, 'personal', source, {}, sessions)
  const recent = await engine.getRecentMainConversation({ ...address, limit: 2 })
  assert.equal(recent.mainId, binding.mainId)
  assert.equal(recent.routerSessionId, binding.routerSessionId)
  assert.deepEqual(recent.messages, history.messages.slice(2))
  const earlier = await engine.getRecentMainConversation({ ...address, before: recent.cursor })
  assert.deepEqual(earlier.messages, history.messages.slice(0, 2))
})

test('adopted attachment-only Session input remains in the Main transcript', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-adopted-attachment-'))
  const native = await nativeContext(join(directory, 'sessions'), function* () { yield* textResponse('Image received.') })
  await native.plugin(LocalAttachmentStore, { dshHome: join(directory, 'harness-home') })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const workspace = await realpath(directory)
  const sessions = new NativeSessions(native, { ...routes, mainCwd: workspace })
  const engine = new Engine(storage, 'personal', source, {}, sessions)
  t.after(async () => {
    await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  const sessionId = await sessions.createMainSession(workspace)
  const nativeAttachment = await native.attachments.admitEncodedFile({ data: Buffer.from('attachment without a text block').toString('base64'),
    name: 'source.txt' })
  await sessions.run({ role: 'main', sessionId, messageId: 'attachment-input',
    text: '', content: [{ type: 'file', attachment: nativeAttachment }], tools: [] })
  const binding = await engine.adoptMainSession({ instanceId: 'personal', sessionId })
  assert.equal((await engine.mainConversationMetadata(binding)).titleSource, 'placeholder')
  const history = await engine.getMainConversation({ instanceId: 'personal', conversationId: binding.conversationId })
  assert.equal(history.messages.length, 2)
  assert.deepEqual(history.messages[0].nativeAttachments, [{ type: 'file', attachment: nativeAttachment }])
  assert.equal(history.messages[0].text, '')
})

test('an exact remote Environment infers the remote execution target from a Main message', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-remote-target-'))
  const native = await nativeContext(join(directory, 'sessions'), function* () { yield* textResponse('Remote target recorded.') })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, routes)
  const remote = { kind: 'remote',
    config: { id: 'remote-work', instanceId: 'personal', root: '/device/work', allowedActorIds: ['alice'],
      permissions: ['read', 'write'], commands: {}, commandNames: [] } }
  const engine = new Engine(storage, 'personal', source, {}, sessions, [remote])
  t.after(async () => {
    await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  await engine.openMain({ instanceId: 'personal' })
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'remote-exact', text: 'Use the remote workspace.',
    environmentId: 'remote-work' })
  const commands = (await storage.transaction('personal', tx => tx.scan('main-command', { limit: 10 }))).items
  assert.equal(commands.find(item => item.value.messageId)?.value.target, 'remote-only')
})

test('refresh reconciles a completed native reply after the business projection commit fails', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-reconcile-'))
  let calls = 0
  const native = await nativeContext(join(directory, 'sessions'), function* () { calls++; yield* textResponse('A reply already persisted in the native Session.') })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  let failProjection = true
  const interrupted = {
    ...storage,
    transaction: (id, operation) => storage.transaction(id, tx => operation({ ...tx, insert: async (kind, key, value) => {
      if (failProjection && kind === 'main-message' && value.role === 'main') throw new Error('Simulated business projection outage.')
      return tx.insert(kind, key, value)
    } })),
    reconnect: () => storage.reconnect(), close: () => storage.close(),
  }
  const sessions = new NativeSessions(native, routes)
  let engine = new Engine(interrupted, 'personal', source, {}, sessions)
  t.after(async () => {
    await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const command = { instanceId: 'personal', commandId: 'persist-once', text: 'Keep this reply.' }
  await assert.rejects(engine.sendMainMessage(command), { code: 'MAIN_TURN_FAILED' })
  await engine.shutdown()
  failProjection = false
  engine = new Engine(interrupted, 'personal', source, {}, sessions)
  const history = await engine.getMainConversation({ instanceId: 'personal' })
  assert.deepEqual(history.messages.map(message => message.text), ['Keep this reply.', 'A reply already persisted in the native Session.'])
  await engine.sendMainMessage(command)
  assert.equal((await engine.getMainConversation({ instanceId: 'personal' })).messages.length, 2)
  assert.equal(calls, 1, 'recovery reads the existing native turn instead of calling the model again')
  failProjection = true
  const delayed = { instanceId: 'personal', commandId: 'delayed', text: 'Keep the next reply too.' }
  await assert.rejects(engine.sendMainMessage(delayed), { code: 'MAIN_TURN_FAILED' })
  failProjection = false
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'followup', text: 'A follow-up before refreshing.' })
  await engine.sendMainMessage(delayed)
  assert.equal((await engine.getMainConversation({ instanceId: 'personal' })).messages.length, 6)
  assert.equal(calls, 3, 'a following input reconciles the previous reply before replacing its active identity')
})

test('Main executes the immutable role revision recorded before a concurrent configuration save', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-config-'))
  const native = await nativeContext(join(directory, 'sessions'), function* (request) { yield* textResponse(request.model) })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  let recorded, release
  const ready = new Promise(resolve => { recorded = resolve })
  const resume = new Promise(resolve => { release = resolve })
  let hold = true
  const delayedStore = {
    transaction: async (id, operation) => {
      let pause = false
      const result = await storage.transaction(id, tx => operation({ ...tx, insert: async (kind, key, value) => {
        await tx.insert(kind, key, value)
        if (hold && kind === 'role-config-use' && value.role === 'main') pause = true
      } }))
      if (pause) { hold = false; recorded(); await resume }
      return result
    },
    reconnect: () => storage.reconnect(), close: () => storage.close(),
  }
  const sessions = new NativeSessions(native, routes)
  const engine = new Engine(delayedStore, 'personal', source, {}, sessions)
  t.after(async () => {
    release(); await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const binding = await engine.openMain({ instanceId: 'personal' })
  const first = engine.sendMainMessage({ instanceId: 'personal', commandId: 'old-config', text: 'Answer with the recorded route.' })
  await ready
  const config = await engine.getRoleConfig()
  await engine.updateRoleConfig({ commandId: 'new-config', expectedRevision: config.revision, roles: {
    ...config.roles, main: { ...config.roles.main, model: { provider: 'mock', model: 'main-next' }, instructions: 'Use the next revision.' },
  } })
  release()
  await first
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'new-turn', text: 'Now use the next route.' })
  assert.deepEqual((await engine.getMainConversation({ instanceId: 'personal' })).messages.filter(message => message.role === 'main').map(message => message.text), ['main', 'main-next'])
  assert.deepEqual((await engine.getRoleConfigUses(binding.mainSessionId)).sort((left, right) => left.revision - right.revision).map(use => [use.revision, use.main.model]), [[1, 'main'], [2, 'main-next']])
})

test('Main freezes its instructions before publishing the running turn', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-main-running-config-'))
  const prompts = []
  const native = await nativeContext(join(directory, 'sessions'), function* (request) {
    prompts.push(request.system ?? request.messages.filter(message => message.role === 'system')
      .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n'))
    yield* textResponse('Done.')
  })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const running = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const observed = {
    transaction: async (id, operation) => {
      let runningId
      const result = await storage.transaction(id, tx => operation({ ...tx, replace: async (kind, key, value) => {
        const replaced = await tx.replace(kind, key, value)
        if (replaced && kind === 'main-command' && value.status === 'running') runningId = value.messageId
        return replaced
      } }))
      // Pause after commit so the running turn is visible and the settings write can acquire SQLite.
      if (runningId) {
        running.resolve(runningId)
        await resume.promise
      }
      return result
    },
    reconnect: () => storage.reconnect(), close: () => storage.close(),
  }
  const sessions = new NativeSessions(native, structuredClone(routes))
  const engine = new Engine(observed, 'personal', source, {}, sessions)
  t.after(async () => {
    resume.resolve()
    await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const address = { instanceId: 'personal' }
  const binding = await engine.openMain(address)
  const save = (base, commandId, instructions) => engine.updateRoleConfig({ commandId, expectedRevision: base.revision,
    roles: { ...base.roles, main: { ...base.roles.main, instructions } } })
  const before = await save(await engine.getRoleConfig(), 'first-template', 'Earlier Main instruction for {{goal}}')
  const first = engine.sendMainMessage({ ...address, commandId: 'first-input', text: 'First request.' })
  let after
  try {
    const messageId = await Promise.race([running.promise, first.then(() => assert.fail('Main ended before running.'))])
    const page = await engine.getMainConversation(address)
    assert.deepEqual(page.activeTurn, { messageId, status: 'running' })
    assert.equal(prompts.length, 0)
    after = await save(before, 'second-template', 'Updated Main instruction for {{goal}}')
    assert.equal(after.revision, before.revision + 1)
  } finally {
    resume.resolve()
    await first
  }
  await engine.sendMainMessage({ ...address, commandId: 'second-input', text: 'Second request.' })
  assert.equal(prompts.length, 2)
  assert.match(prompts[0], /You are Main[\s\S]*Configured role instructions:\nEarlier Main instruction for First request\./u)
  assert.doesNotMatch(prompts[0], /Updated Main instruction/u)
  assert.match(prompts[1], /You are Main[\s\S]*Configured role instructions:\nUpdated Main instruction for Second request\./u)
  assert.match(prompts[1], /The following replaces the earlier instructions from superagent-role\.[\s\S]*Configured role instructions:\nUpdated Main instruction for Second request\./u)
  const uses = await engine.getRecentRoleConfigUses()
  assert.deepEqual(uses.map(use => [use.sessionId, use.role, use.revision]), [
    [binding.mainSessionId, 'main', after.revision], [binding.mainSessionId, 'main', before.revision],
  ])
})

test('Main rejects cross-Instance access and conflicting identities, and unavailable delegation starts no work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-scope-'))
  const native = await nativeContext(join(directory, 'sessions'), function* (request) {
    const userIndex = request.messages.findLastIndex(message => message.role === 'user')
    const result = request.messages.slice(userIndex + 1).find(message => message.role === 'tool')
    if (result) { yield* textResponse(JSON.stringify(result.content)); return }
    yield* toolResponse('delegate_work', { goal: 'Please edit a file.', constraints: 'Do not use a workspace that has not been authorized.', acceptanceCriteria: 'Read back the completed file.' })
  })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, routes)
  const engine = new Engine(storage, 'personal', source, {}, sessions)
  const other = new Engine(storage, 'team', source, {}, sessions)
  const intruder = new Engine(storage, 'personal', { ...source, actorId: 'mallory' }, {}, sessions)
  t.after(async () => {
    await engine.shutdown(); await other.shutdown(); await intruder.shutdown()
    await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  for (const action of [
    () => engine.openMain({ instanceId: 'team' }),
    () => engine.getMainConversation({ instanceId: 'team' }),
    () => engine.sendMainMessage({ instanceId: 'team', commandId: 'cross', text: 'Read private history.' }),
    () => intruder.openMain({ instanceId: 'personal' }),
  ]) await assert.rejects(action(), { code: 'SOURCE_NOT_AUTHORIZED' })
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'delegate', text: 'Please edit a file.' })
  await assert.rejects(engine.sendMainMessage({ instanceId: 'personal', commandId: 'delegate', text: 'Publish everything.' }), { code: 'IDENTITY_CONFLICT' })
  const history = await engine.getMainConversation({ instanceId: 'personal', limit: 1 })
  assert.equal(history.messages[0].text, 'Please edit a file.')
  const next = await engine.getMainConversation({ instanceId: 'personal', after: history.cursor })
  assert.match(next.messages[0].text, /DELEGATION_UNAVAILABLE/u)
  assert.deepEqual((await engine.listTickets()).items, [])
  const team = await other.getMainConversation({ instanceId: 'team' })
  assert.deepEqual(team.messages, [])
  assert.notEqual(team.mainId, history.mainId)
  assert.notEqual(team.routerSessionId, history.routerSessionId)
})
