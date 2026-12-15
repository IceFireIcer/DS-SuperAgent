import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

const instanceId = 'context-observer'
const main = { instanceId, conversationId: 'main' }
const source = { sourceInstanceId: 'product-desktop', actorId: 'local', allowedActorIds: ['local'] }
const windows = { main: 32768, router: 65536, worker: 49152 }

async function fixture(t, respond) {
  const directory = await mkdtemp(join(tmpdir(), 'context-observations-runtime-'))
  const root = join(directory, 'workspace')
  const requests = []
  let storage, environment, native, sessions, engine
  t.after(async () => {
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await environment?.close()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  await mkdir(root)
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId, root,
    allowedActorIds: source.allowedActorIds, permissions: ['read', 'write'], commands: {} })
  native = await nativeContext(join(directory, 'sessions'), async function* (options) {
    requests.push(options.model)
    yield* respond(options)
  })
  native.llm.resolveModelInfo = async (provider, model) => ({ provider, id: model,
    context: { contextWindow: windows[model] }, reasoning: { efforts: [] } })
  sessions = new NativeSessions(native, { mainCwd: root,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' } })
  engine = new Engine(storage, instanceId, source, { scanIntervalMs: 25, retryDelayMs: 10 }, sessions, [environment])
  await engine.acquireHost()
  const binding = await engine.openMain(main)
  return { engine, sessions, requests, binding }
}

async function enableSkill(engine, role) {
  const library = engine.configureCapabilityLibrary()
  const skill = await library.dispatch('capability-save', { instanceId, commandId: `save-${role}`, expectedRevision: 0,
    name: `${role} review`, definition: { kind: 'skill', instructions: `Check evidence for ${role}.` } })
  const update = (endpoint, expectedRevision, fields) => library.dispatch(endpoint, { instanceId, id: skill.id,
    commandId: `${endpoint}-${role}-${expectedRevision}`, expectedRevision, ...fields })
  const approved = await update('capability-approve', skill.revision, { approved: true })
  const bound = await update('capability-bind', approved.revision, { enabled: true, scope: { role } })
  const policy = await update('capability-policy', bound.revision, { enabled: true, policy: { level: 'role', targetId: role, mode: 'always' } })
  return () => update('capability-approve', policy.revision, { approved: false })
}

test('observing a recorded Main turn leaves another running Main in focus and makes no model request', { timeout: 20000 }, async t => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.signal.addEventListener('abort', () => release.resolve(), { once: true })
  const { engine, sessions, requests, binding } = await fixture(t, async function* (options) {
    if (lastUserText(options).includes('second conversation')) {
      entered.resolve()
      await release.promise
      yield* textResponse('Second reply.', { inputTokens: 320, outputTokens: 10, totalTokens: 330 })
      return
    }
    yield* textResponse('First reply.', { inputTokens: 640, outputTokens: 40, totalTokens: 680 })
  })
  const revoke = await enableSkill(engine, 'main')
  const result = await engine.sendMainMessage({ ...main, commandId: 'first', text: 'Review the blue widget.' })
  assert.equal(result.status, 'completed')
  assert.deepEqual((await engine.observeContext(main)).currentCapabilities, [{ kind: 'skill', name: 'main review' }])
  await revoke()
  const events = await sessions.readSessionEvents(binding.mainSessionId)
  const usage = events.find(event => event.type === 'assistant/message' && event.data.usage?.totalTokens === 680)
  assert.ok(usage)

  const other = await engine.createMainConversation({ instanceId })
  const address = { instanceId, conversationId: other.conversationId }
  const pending = engine.sendMainMessage({ ...address, commandId: 'second', text: 'Stay in the second conversation.' })
  let second
  try {
    await Promise.race([entered.promise, pending])
    const before = await engine.getMainConversation(address)
    assert.equal(before.activeTurn?.status, 'running')
    assert.equal(before.mainSessionId, other.binding.mainSessionId)
    assert.notEqual(before.mainSessionId, binding.mainSessionId)
    assert.deepEqual(requests, ['main', 'main'])

    const page = await engine.observeContext({ instanceId, conversationId: 'main' })
    assert.equal(page.role, 'main')
    assert.equal(page.items.length, 1)
    const [turn] = page.items
    assert.equal(turn.role, 'main')
    assert.deepEqual(turn.loaded, [{ kind: 'skill', name: 'main review' }])
    assert.deepEqual(page.currentCapabilities, [])
    assert.doesNotMatch(JSON.stringify(await engine.observeContext(main, true)), /main review/u)
    assert.equal(turn.current, true)
    assert.equal(turn.generation, String(binding.generation))
    assert.equal(turn.provider, 'mock')
    assert.equal(turn.model, 'main')
    assert.equal(turn.windowTokens, windows.main)
    assert.ok(turn.reserveTokens > 0)
    assert.deepEqual(turn.input, { kind: 'actual', tokens: 640 })
    assert.deepEqual(turn.output, { kind: 'actual', tokens: 40 })
    assert.deepEqual(turn.remaining, { kind: 'actual', tokens: 32088 })
    assert.ok(turn.startSeq <= usage.seq && usage.seq <= turn.endSeq)
    assert.doesNotMatch(JSON.stringify(page), /blue widget|First reply|second conversation/u)
    assert.deepEqual((await engine.observeContext(main)).items, page.items)

    const after = await engine.getMainConversation(address)
    assert.equal(after.conversationId, other.conversationId)
    assert.equal(after.mainSessionId, before.mainSessionId)
    assert.deepEqual(after.activeTurn, before.activeTurn)
    assert.equal((await engine.getMainConversation(main)).mainSessionId, binding.mainSessionId)
    assert.deepEqual(await sessions.readSessionEvents(binding.mainSessionId), events)
    assert.deepEqual(requests, ['main', 'main'])
  } finally {
    release.resolve()
    second = await pending
  }
  assert.equal(second.status, 'completed')
  assert.equal(second.mainSessionId, other.binding.mainSessionId)
  assert.deepEqual((await engine.observeContext(address)).items.map(turn => turn.input), [{ kind: 'actual', tokens: 320 }])
  assert.deepEqual((await engine.observeContext(main)).items.map(turn => turn.input), [{ kind: 'actual', tokens: 640 }])
  assert.deepEqual(requests, ['main', 'main'])
})

test('delegation records Router and Worker turns scoped to the owning Main without replaying either role', { timeout: 45000 }, async t => {
  const file = 'observed-lime.txt'
  const delivered = 'The saved file confirms that lime has four letters.'
  const { engine, requests, binding } = await fixture(t, function* (options) {
    if (options.model === 'router') return yield* routerResponse(options)
    const completed = completedToolCount(options)
    if (options.model === 'main') {
      const text = lastUserText(options)
      if (text.startsWith('[Work update]')) {
        const { outcome } = JSON.parse(text.split('\n').at(-1))
        if (outcome?.status === 'success') return yield* textResponse(delivered, { inputTokens: 831, outputTokens: 19, totalTokens: 850 })
        return yield* textResponse('The work update was recorded.')
      }
      if (completed) return yield* textResponse('The letter count was delegated.')
      return yield* toolResponse('delegate_work', { items: [{ goal: `Save the letter count for lime in ${file}.`,
        constraints: `Write only ${file}.`, acceptanceCriteria: `Read ${file} back and verify the four letters and count.` }] })
    }
    if (completed === 0) return yield* toolResponse('write_file', { path: file, text: 'l, i, m, e = 4\n' }, 'worker-write')
    if (completed === 1) return yield* toolResponse('read_file', { path: file }, 'worker-read')
    if (completed === 2) return yield* toolResponse('report_ready', {
      result: `Saved four letters in ${file}.`, evidence: `Read back ${file} and verified l, i, m, e = 4.`, artifacts: file,
    }, 'worker-report')
    yield* textResponse('Reported.', { inputTokens: 440, outputTokens: 12, totalTokens: 452 })
  })
  await enableSkill(engine, 'router')
  engine.effects.start()
  const result = await engine.sendMainMessage({ ...main, commandId: 'delegate', environmentId: 'product-workspace',
    text: `Delegate saving the letters and count for lime in ${file}, then read it back to verify.` })
  assert.equal(result.status, 'completed')
  const deadline = Date.now() + 30000
  let conversation = await engine.getMainConversation(main)
  let work = conversation.works[0]
  while (work?.status !== 'success' || !conversation.messages.some(message => message.role === 'main'
    && message.status === 'completed' && message.text === delivered)) {
    if (Date.now() >= deadline || ['failed', 'rejected', 'stopped'].includes(work?.status)) {
      const reason = work?.receipt.reason ?? work?.outcome?.summary ?? work?.update?.summary
      assert.fail(`The delegated result did not reach Main. ${JSON.stringify({
        status: work?.status ?? 'missing', receipt: work?.receipt.status, owner: work?.update?.owner,
        reason: reason?.slice(0, 140), lastMessageStatus: conversation.messages.at(-1)?.status, recentRequests: requests.slice(-12),
      })}`)
    }
    await sleep(25)
    conversation = await engine.getMainConversation(main)
    work = conversation.works[0]
  }
  assert.equal(work.receipt.status, 'accepted')
  assert.deepEqual(work.outcome.artifacts.map(artifact => artifact.path), [file])
  await engine.effects.stop()

  const other = await engine.createMainConversation({ instanceId })
  const { items } = await engine.getWorkObservations(main)
  const count = requests.length
  const delivery = (await engine.observeContext(main)).items.filter(turn => turn.phase === 'delivery' && turn.input.tokens === 831)
  assert.equal(delivery.length, 1, 'Expected the successful Main delivery in the owning conversation.')
  assert.deepEqual(delivery[0].input, { kind: 'actual', tokens: 831 })
  assert.deepEqual(delivery[0].output, { kind: 'actual', tokens: 19 })
  assert.equal(delivery[0].generation, String(binding.generation))
  assert.equal((await engine.observeContext({ instanceId, conversationId: other.conversationId })).items.length, 0)
  for (const role of ['router', 'worker']) {
    const owner = items.find(item => item.role === role)
    assert.ok(owner, `Expected a ${role} observation for the delegated work.`)
    assert.ok(requests.includes(role))
    const request = { ...main, observationId: owner.id }
    if (role === 'worker') {
      assert.ok(owner.generation)
      request.generation = owner.generation
    }
    const page = await engine.observeContext(request)
    assert.equal(page.role, role)
    assert.ok(page.items.length > 0, `Expected a recorded ${role} turn.`)
    if (role === 'router') assert.ok(page.items.some(turn => turn.loaded.some(item => item.name === 'router review')))
    for (const turn of page.items) {
      assert.equal(turn.role, role)
      assert.equal(turn.model, role)
      assert.equal(turn.windowTokens, windows[role])
      if (role === 'worker') assert.equal(turn.generation, owner.generation)
    }
    await assert.rejects(engine.observeContext({ ...request, conversationId: other.conversationId }), { code: 'NOT_FOUND' })
  }
  assert.equal((await engine.getMainConversation(main)).mainSessionId, binding.mainSessionId)
  assert.equal(requests.length, count)
})
