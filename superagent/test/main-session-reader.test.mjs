import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createProductHost, Engine, NativeSessions } from '../dist/index.js'
import { exposeMainSession } from '../dist/session-reader.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { lastUserText } from './input-support.mjs'

const instanceId = 'personal'
const actorId = 'alice'
const routes = { main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }

function* maxTokensResponse(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'max-tokens' } }
}

test('a pre-navigation Main state starts the Host and retains its conversation across restart', async context => {
  const root = await mkdtemp(join(tmpdir(), 'superagent-main-navigation-upgrade-'))
  const native = await nativeContext(join(root, 'sessions'), function* (request) {
    const users = request.messages.filter(message => message.role === 'user')
    yield* textResponse(users.length === 1 ? 'Earlier reply' : 'Continued with prior context')
  })
  const databasePath = join(root, 'state.sqlite')
  const config = { databasePath, instanceId, actorId, ...routes }
  let host
  context.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host = await createProductHost(native, config)
  const original = await host.dispatch('open')
  await host.dispatch('send', { instanceId, commandId: 'before-navigation', text: 'Earlier message' })
  const before = await host.dispatch('history', { instanceId })
  await host.close()
  host = undefined

  const storage = await SqliteStorage.open(databasePath)
  let legacy
  try {
    legacy = await storage.transaction(instanceId, async tx => {
      const { conversationId, ...state } = await tx.get('main-state', 'main')
      assert.equal(conversationId, 'main')
      await tx.replace('main-state', 'main', state)
      await tx.remove('main-conversation', 'main')
      assert.deepEqual(await tx.get('main-state', 'main'), state)
      assert.equal(await tx.get('main-conversation', 'main'), undefined)
      return state
    })
  } finally { await storage.close() }

  host = await createProductHost(native, config)
  assert.deepEqual(await host.dispatch('open'), original)
  assert.deepEqual((await host.dispatch('history', { instanceId })).messages, before.messages)
  const conversations = await host.dispatch('main-conversations', { instanceId })
  assert.deepEqual(conversations.items.map(item => [item.conversationId, item.mainId]), [['main', original.mainId]])
  await host.close()
  host = undefined

  const migratedStorage = await SqliteStorage.open(databasePath)
  try {
    assert.deepEqual(await migratedStorage.transaction(instanceId, tx => tx.get('main-state', 'main')),
      { ...legacy, conversationId: 'main' })
  } finally { await migratedStorage.close() }

  host = await createProductHost(native, config)
  assert.deepEqual(await host.dispatch('open'), original)
  await host.dispatch('send', { instanceId, commandId: 'after-navigation', text: 'Continue this conversation' })
  const after = await host.dispatch('history', { instanceId })
  assert.equal(after.mainSessionId, original.mainSessionId)
  assert.deepEqual(after.messages.filter(message => message.role !== 'system').map(message => message.text),
    ['Earlier message', 'Earlier reply', 'Continue this conversation', 'Continued with prior context'])
})

test('legacy Main upgrades at boot once and retains its transcript and model context', async context => {
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(join(temp, 'superagent-legacy-main-'))
  const workspace = await mkdtemp(join(temp, 'superagent-legacy-main-workspace-'))
  const native = await nativeContext(join(root, 'sessions'), function* (request) {
    const users = request.messages.filter(message => message.role === 'user')
    yield* textResponse(users.length === 1 ? 'Earlier reply' : 'Continued with prior context')
  })
  let host
  context.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    assert.equal(dirname(await realpath(root)), temp)
    await rm(root, { recursive: true, force: true })
    await rm(workspace, { recursive: true, force: true })
  })
  const databasePath = join(root, 'state.sqlite')
  const storage = await SqliteStorage.open(databasePath)
  const sessions = new NativeSessions(native, routes)
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'product-desktop', actorId, allowedActorIds: [actorId] }, {}, sessions)
  let original
  try {
    original = await engine.openMain({ instanceId })
    await engine.sendMainMessage({ instanceId, commandId: 'before-upgrade', text: 'Earlier message' })
  } finally {
    await engine.shutdown()
    await sessions.close()
    await storage.close()
  }
  const id = SessionId(original.mainSessionId)
  const before = await native.sessionPersistence.stat(id)
  assert.equal(before.header.cwd, undefined)
  const readSession = async sessionId => {
    const handle = await native.sessionPersistence.open(SessionId(sessionId), 'read')
    try { return { header: handle.header, inheritedEventCount: handle.inheritedEventCount, events: (await handle.read()).events } }
    finally { await handle.close() }
  }
  const originalLog = await readSession(id)
  const config = { databasePath, workspaceRoot: workspace, instanceId, actorId, ...routes }
  const writer = await native.sessionPersistence.open(id, 'write')
  try {
    const busy = await createProductHost(native, config)
    try {
      assert.equal((await busy.dispatch('open')).mainSessionMode, 'product-history')
      assert.deepEqual((await busy.dispatch('history', { instanceId })).messages.map(message => message.text),
        ['Earlier message', 'Earlier reply'])
    } finally { await busy.close() }
    assert.deepEqual((await native.sessionPersistence.list()).map(snapshot => snapshot.header.id), [id])
  } finally { await writer.close() }

  const migration = new NativeSessions(native, { ...routes, mainCwd: workspace })
  let preparedId
  try {
    await assert.rejects(migration.upgradeLegacyMainSession(id, async childId => {
      preparedId = childId
      throw new Error('Simulated failure before publishing the rollover')
    }), /Simulated failure before publishing/u)
  } finally { await migration.close() }

  const orphanWriter = await native.sessionPersistence.open(SessionId(preparedId), 'write')
  const retry = new NativeSessions(native, { ...routes, mainCwd: workspace })
  try {
    await assert.rejects(retry.upgradeLegacyMainSession(id, async () => {}), { code: 'MAIN_SESSION_UPGRADE_BUSY' })
  } finally {
    await retry.close()
    await orphanWriter.close()
  }

  host = await createProductHost(native, config)
  const upgraded = await host.dispatch('open')
  assert.notEqual(upgraded.mainSessionId, id)
  assert.deepEqual(upgraded, { ...original, mainSessionId: preparedId, generation: original.generation + 1, mainSessionMode: 'native' })
  const child = await readSession(upgraded.mainSessionId)
  assert.equal(child.header.cwd, workspace)
  assert.equal(child.header.parentSession, id)
  assert.equal(child.inheritedEventCount, originalLog.events.length)
  assert.deepEqual(child.events.slice(0, child.inheritedEventCount), originalLog.events)
  const history = await host.dispatch('history', { instanceId })
  assert.equal(history.mainSessionMode, 'native')
  assert.equal(history.mainRollover.previousSessionId, id)
  assert.equal(history.mainRollover.sessionId, upgraded.mainSessionId)
  const transcript = page => page.messages.filter(message => message.role !== 'system')
  assert.deepEqual(transcript(history).map(message => message.text), ['Earlier message', 'Earlier reply'])
  assert.equal(child.events.find(event => event.type === 'user/message').data.id, transcript(history)[0].id)

  await host.close()
  host = await createProductHost(native, config)
  assert.deepEqual(await host.dispatch('open'), upgraded)

  await host.dispatch('send', { instanceId, commandId: 'after-upgrade', text: 'Continue this conversation' })
  const updated = await host.dispatch('history', { instanceId })
  assert.equal(updated.mainSessionId, upgraded.mainSessionId)
  assert.equal(updated.generation, upgraded.generation)
  assert.deepEqual(transcript(updated).map(message => message.text), [
    'Earlier message', 'Earlier reply', 'Continue this conversation', 'Continued with prior context',
  ])
  assert.equal(updated.messages.filter(message => message.id === history.mainRollover.id).length, 1)
  assert.deepEqual(await readSession(id), originalLog)
  assert.equal((await native.sessionPersistence.stat(id)).revision, before.revision)
})

test('the reader uses a boot-provisioned Session and refuses legacy or unrelated Session reads', async context => {
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(join(temp, 'superagent-main-reader-'))
  const workspace = await mkdtemp(join(temp, 'superagent-main-reader-workspace-'))
  const native = await nativeContext(join(root, 'sessions'), () => assert.fail('Session reads must not call the model'))
  let host
  context.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    assert.equal(dirname(await realpath(root)), temp)
    await rm(root, { recursive: true, force: true })
    await rm(workspace, { recursive: true, force: true })
  })
  host = await createProductHost(native, { databasePath: join(root, 'state.sqlite'), workspaceRoot: workspace, instanceId, actorId, ...routes })
  const [initial] = await native.sessionPersistence.list()
  const binding = await host.dispatch('open')
  assert.equal(binding.mainSessionMode, 'native')
  const { mainSessionId } = binding
  assert.equal(initial.header.id, mainSessionId)
  assert.equal(initial.header.cwd, workspace)

  const requests = []
  const input = (id, seq) => ({ type: 'event', event: { type: 'user/message', seq, time: seq, surfaceOp: 'append',
    data: { id, content: [{ type: 'text', text: '[Work update]\nprivate relay payload' }], source: { kind: 'user' } } } })
  const human = input('main-input-example', 1)
  const relay = input('main-update:example:0', 2)
  const reply = { type: 'event', event: { type: 'assistant/message', seq: 3, time: 3, data: { message: { content: [{ type: 'text', text: 'The report is ready.' }] } } } }
  const handoff = input('main-source-message:example', 4)
  handoff.event.data.content = [{ type: 'text', text: 'Internal handoff instructions\n{"sourceEventId":"source-one","text":"Please inspect this file."}' }]
  const records = [human, relay, reply, handoff, input('main-continue:example:2', 5)]
  const controller = {
    async list() { return { items: [{ sessionId: 'unrelated' }, { sessionId: mainSessionId }] } },
    async events(request) { requests.push(request); return { records, hasMore: true } },
    async *follow(request) { requests.push(request); yield { type: 'snapshot', records, assistantStream: { revision: 0 } }; yield relay; yield reply },
    async *control() {
      yield { type: 'baseline', value: { projections: { [mainSessionId]: 'main', unrelated: 'unrelated' } } }
      yield { type: 'projection', sessionId: 'unrelated' }
      yield { type: 'projection', sessionId: mainSessionId }
    },
  }
  let current = binding
  let reads = 0
  native.provide('superagentSessionReader', controller)
  await exposeMainSession(native, { dispatch: async (endpoint, payload) => {
    if (endpoint === 'open') { reads += 1; return current }
    if (endpoint === 'main-sessions') {
      return { items: current.mainSessionMode === 'native' ? [{ sessionId: current.mainSessionId }] : [] }
    }
    if (endpoint === 'main-session-read') {
      return payload.sessionId === current.mainSessionId ? current : undefined
    }
    assert.fail(`Unexpected host call: ${endpoint}`)
  } })
  const readerFor = principal => native.extend({ invocation: { peer: { principal } } }).get('sessionController')
  const reader = readerFor({ kind: 'owner' })
  const remoteReader = readerFor({ kind: 'remote' })
  const signal = new AbortController().signal
  const address = { kind: 'session', sessionId: mainSessionId }
  const denied = { code: 'SOURCE_NOT_AUTHORIZED' }
  await assert.rejects(remoteReader.list({}, signal), denied)
  await assert.rejects(remoteReader.events({ address }, signal), denied)
  await assert.rejects(remoteReader.follow({ address }, signal).next(), denied)
  await assert.rejects(remoteReader.control(signal).next(), denied)
  assert.equal(reads, 0)
  assert.deepEqual(await reader.list({}, signal), { items: [{ sessionId: mainSessionId }] })
  const page = await reader.events({ address }, signal)
  assert.deepEqual(page.records.filter(record => record.event.type === 'user/message').map(record => record.event.data.content[0].text),
    [human.event.data.content[0].text, 'Please inspect this file.'])
  assert.deepEqual(page.records.map(record => record.event.seq), [1, 2, 3, 4, 5])
  assert.equal(page.records[1].event.ignorable, true)
  assert.equal(page.records[4].event.ignorable, true)
  assert.equal(JSON.stringify(page.records[1]).includes('private relay payload'), false)
  assert.deepEqual(page.records[2], reply)
  const follow = { address, assistantStream: true, maxMessages: 24, turnWindow: { minMessages: 8, minTurns: 2 } }
  assert.deepEqual(await Array.fromAsync(reader.follow({ ...follow, activate: true }, signal)), [
    { type: 'snapshot', records: page.records, assistantStream: { revision: 0 } }, page.records[1], reply,
  ])
  assert.deepEqual(requests, [{ address }, follow])
  assert.deepEqual(await Array.fromAsync(reader.control(signal)), [
    { type: 'baseline', value: { projections: { [mainSessionId]: 'main' } } },
    { type: 'projection', sessionId: mainSessionId },
  ])
  assert.equal((await native.sessionPersistence.stat(SessionId(mainSessionId))).revision, initial.revision)

  current = { ...binding, mainSessionMode: 'product-history' }
  await assert.rejects(reader.events({ address }, signal), { code: 'MAIN_SESSION_REQUIRES_PRODUCT_HISTORY' })
  await assert.rejects(reader.follow({ address }, signal).next(), { code: 'MAIN_SESSION_REQUIRES_PRODUCT_HISTORY' })
  await assert.rejects(reader.events({ address: { ...address, sessionId: 'unrelated' } }, signal), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.deepEqual(await reader.list({}, signal), { items: [] })
  assert.deepEqual(await Array.fromAsync(reader.control(signal)), [{ type: 'baseline', value: { projections: {} } }])
  assert.equal(requests.length, 2)
  assert.equal(await native.sessionPersistence.stat(SessionId('unrelated')), undefined)
})

test('native Main prompt and cancel use product commands for default, second and adopted conversations', async context => {
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(join(temp, 'superagent-main-native-commands-'))
  const workspace = await mkdtemp(join(temp, 'superagent-main-native-workspace-'))
  const stoppedTurn = Promise.withResolvers()
  const modelEntered = Promise.withResolvers()
  const steeringTurnEntered = Promise.withResolvers()
  const modelInputOrder = []
  const native = await nativeContext(join(root, 'sessions'), async function* (request) {
    const user = request.messages.filter(message => message.role === 'user').at(-1)
    const text = user?.content.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
    modelInputOrder.push(text)
    if (text.includes('Hold this Main turn for cancellation.') || text.includes('Hold this Main turn for steering.')) {
      if (text.includes('cancellation')) modelEntered.resolve()
      else steeringTurnEntered.resolve()
      await new Promise((resolve, reject) => {
        const cancel = () => reject(new Error('The Main turn was cancelled.'))
        request.signal.addEventListener('abort', cancel, { once: true })
        stoppedTurn.promise.then(resolve)
      })
    }
    yield* textResponse(`Reply to ${text}`)
  })
  let host
  context.after(async () => {
    stoppedTurn.resolve()
    await host?.close()
    await native.fiber.dispose()
    assert.equal(dirname(await realpath(root)), temp)
    await rm(root, { recursive: true, force: true })
    await rm(workspace, { recursive: true, force: true })
  })

  host = await createProductHost(native, { databasePath: join(root, 'state.sqlite'), workspaceRoot: workspace,
    instanceId, actorId, ...routes })
  const defaultMain = await host.dispatch('open')
  const secondMain = (await host.dispatch('main-conversation-create', { instanceId })).binding
  const adoptedHandle = await native.agents.create({ sessionId: SessionId('adopted-native-main'), meta: { cwd: workspace },
    setup: (_scope, agent) => { agent.session.append('session/title', { title: 'Adopted Main', messageSeqs: [], source: { kind: 'user' } }) } })
  try { await native.sessions.flush(adoptedHandle.agent.session) }
  finally { await adoptedHandle.dispose() }
  const adoptedMain = await host.dispatch('main-session-adopt', { instanceId, sessionId: 'adopted-native-main' })

  const productCommands = []
  const dispatch = host.dispatch.bind(host)
  host.dispatch = async (endpoint, payload, ...rest) => {
    if (endpoint.startsWith('session-main-')) productCommands.push({ endpoint, payload })
    return dispatch(endpoint, payload, ...rest)
  }
  native.provide('superagentSessionReader', {
    async prompt() { assert.fail('Main prompts must not write directly through the DSH Session controller.') },
    cancel() { assert.fail('Main cancellation must not write directly through the DSH Session controller.') },
    async *follow(request, signal) {
      const sessionId = request.address.sessionId
      let cursor = -1
      let snapshot = true
      while (!signal.aborted) {
        const handle = await native.sessionPersistence.open(sessionId, 'read')
        let events
        try { events = (await handle.read()).events }
        finally { await handle.close() }
        if (snapshot) {
          snapshot = false
          cursor = events.at(-1)?.seq ?? -1
          yield { type: 'snapshot', records: events.map(event => ({ type: 'event', event })), assistantStream: { revision: 0 } }
        } else {
          for (const event of events) {
            if (event.seq <= cursor) continue
            cursor = event.seq
            yield { type: 'event', event }
          }
        }
        if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 10))
      }
    },
    async events(request) {
      const handle = await native.sessionPersistence.open(request.address.sessionId, 'read')
      try {
        const events = (await handle.read()).events
        return { records: events.map(event => ({ type: 'event', event })), hasMore: false, cursor: events.at(-1)?.seq }
      } finally { await handle.close() }
    },
  })
  await exposeMainSession(native, host)
  const readerFor = principal => native.extend({ invocation: { peer: { principal } } }).get('sessionController')
  const owner = readerFor({ kind: 'owner' })
  const remote = readerFor({ kind: 'remote' })
  const signal = new AbortController().signal
  const promptIds = new Map()
  const send = (sessionId, text, mode = 'queue') => {
    const requestId = randomUUID()
    promptIds.set(text, requestId)
    return owner.prompt({ sessionId: SessionId(sessionId), requestId, mode, content: [{ type: 'text', text }] }, signal)
  }
  const waitForHistory = async (conversationId, predicate) => {
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const page = await host.dispatch('history', { instanceId, conversationId })
      if (predicate(page)) return page
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail(`Main conversation ${conversationId} did not reach the expected state.`)
  }

  for (const [binding, text] of [
    [defaultMain, 'Input through the default native Main.'],
    [secondMain, 'Input through the second native Main.'],
    [adoptedMain, 'Input through the adopted native Main.'],
  ]) {
    assert.deepEqual(await send(binding.mainSessionId, text), { accepted: true })
    const page = await waitForHistory(binding.conversationId, current => current.messages.some(message => message.text === text)
      && current.messages.some(message => message.text === `Reply to ${text}`))
    assert.equal(page.mainId, binding.mainId)
    const session = await owner.events({ address: { kind: 'session', sessionId: SessionId(binding.mainSessionId) } }, signal)
    assert.ok(session.records.some(record => record.event?.type === 'user/message'
      && record.event.data.source?.rpcId === promptIds.get(text)
      && record.event.data.content?.some(part => part.type === 'text' && part.text === text)))
  }

  const followController = new AbortController()
  const followed = owner.follow({ address: { kind: 'session', sessionId: SessionId(defaultMain.mainSessionId) }, assistantStream: true },
    followController.signal)
  assert.equal((await followed.next()).value.type, 'snapshot')
  const liveText = 'Stream this native Main reply.'
  assert.deepEqual(await send(defaultMain.mainSessionId, liveText), { accepted: true })
  let liveReply
  const liveDeadline = Date.now() + 5_000
  while (Date.now() < liveDeadline && !liveReply) {
    const frame = await followed.next()
    if (frame.done) break
    if (frame.value.type === 'event' && frame.value.event.type === 'assistant/message'
      && frame.value.event.data.message?.content?.some(part => part.type === 'text' && part.text === `Reply to ${liveText}`)) {
      liveReply = frame.value
    }
  }
  followController.abort()
  await followed.return()
  assert.ok(liveReply, 'native follow publishes the assistant response written by the Main product command')
  await waitForHistory(defaultMain.conversationId, page => page.messages.some(message => message.text === `Reply to ${liveText}`))

  const stopText = 'Hold this Main turn for cancellation.'
  assert.deepEqual(await send(defaultMain.mainSessionId, stopText), { accepted: true })
  await modelEntered.promise
  assert.deepEqual(await owner.cancel({ sessionId: SessionId(defaultMain.mainSessionId) }), { accepted: true })
  const stopped = await waitForHistory(defaultMain.conversationId, page => !page.activeTurn
    && page.messages.some(message => message.text === stopText && message.status === 'stopped'))
  assert.equal(stopped.mainId, defaultMain.mainId)

  const steeringHold = 'Hold this Main turn for steering.'
  await send(defaultMain.mainSessionId, steeringHold)
  await steeringTurnEntered.promise
  const queuedBeforeSteer = 'Run this queued Main input after the steer.'
  assert.deepEqual(await send(defaultMain.mainSessionId, queuedBeforeSteer), { accepted: true })
  const steeringText = 'Steer the next Main response.'
  assert.deepEqual(await send(defaultMain.mainSessionId, steeringText, 'steer'), { accepted: true })
  const steered = await waitForHistory(defaultMain.conversationId, page => !page.activeTurn
    && page.messages.some(message => message.text === steeringHold && message.status === 'stopped')
    && page.messages.some(message => message.text === `Reply to ${steeringText}`)
    && page.messages.some(message => message.text === `Reply to ${queuedBeforeSteer}`))
  assert.equal(steered.mainId, defaultMain.mainId)
  assert.ok(modelInputOrder.indexOf(steeringText) < modelInputOrder.indexOf(queuedBeforeSteer),
    'a steer runs before queued Main inputs accepted earlier')

  const commandCount = productCommands.length
  const deniedPrompt = { sessionId: SessionId(defaultMain.mainSessionId), requestId: randomUUID(), mode: 'queue',
    content: [{ type: 'text', text: 'Remote peers cannot write Main.' }] }
  await assert.rejects(remote.prompt(deniedPrompt, signal), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(remote.cancel({ sessionId: SessionId(defaultMain.mainSessionId) }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(remote.updateQueue({ sessionId: SessionId(defaultMain.mainSessionId), itemId: 'pending', action: { kind: 'remove' } }),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal(productCommands.length, commandCount)
  assert.deepEqual(productCommands.map(command => command.endpoint), [
    'session-main-send', 'session-main-send', 'session-main-send', 'session-main-send', 'session-main-send',
    'session-main-stop', 'session-main-send', 'session-main-send', 'session-main-send',
  ])
})

test('Classic desktop mode opens and creates Main conversations through product commands', async context => {
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(join(temp, 'superagent-classic-reader-'))
  const native = await nativeContext(join(root, 'sessions'), () => assert.fail('Session creation must not call the model'))
  const abort = new AbortController()
  let host
  let desktopPeer
  context.after(async () => {
    await host?.close()
    abort.abort()
    await native.fiber.dispose()
    assert.equal(dirname(await realpath(root)), temp)
    await rm(root, { recursive: true, force: true })
  })
  host = await createProductHost(native, { databasePath: join(root, 'state.sqlite'), instanceId, actorId, ...routes })
  const binding = { ...await host.dispatch('open'), mainSessionMode: 'native' }
  const { mainSessionId } = binding
  const sessions = new Map([
    [mainSessionId, { sessionId: SessionId(mainSessionId), cwd: root }],
    [binding.routerSessionId, { sessionId: SessionId(binding.routerSessionId), cwd: root }],
  ])
  const mains = new Map([[mainSessionId, binding]])
  let mainCreatedCount = 0
  const productCommands = []
  const controller = {
    async list() { return { items: [...sessions.values()] } },
    async create() { assert.fail('Classic Session creation must use the Main product command.') },
    async events() { return { records: [] } },
    async *follow() { yield { type: 'snapshot', records: [], assistantStream: { revision: 0 } } },
    async *control() { yield { type: 'baseline', value: { projections: {} } } },
    async prompt() { return { accepted: true } },
    async cancel() { return { cancelled: true } },
    async updateQueue() { return { accepted: true } },
    async rename() { return { renamed: true } },
    async selectModel() { return { selected: true } },
    async modelCatalog() { return { groups: [] } },
    async projections() { return { values: {} } },
  }
  native.provide('superagentSessionReader', controller)
  const browserPeer = { principal: { kind: 'owner' } }
  native.provide('connection', { browserPeer, allowsRemoteAuthorities: false })
  const workspace = { id: 'classic-workspace', sessionIds: [], attachSession: async sessionId => { workspace.sessionIds.push(sessionId) } }
  native.provide('workspaceRegistry', { create: async () => workspace })
  const hostFacade = { dispatch: async (endpoint, payload) => {
    if (endpoint === 'open') return binding
    if (endpoint === 'directory-options') {
      assert.equal(payload.instanceId, instanceId)
      return { default: { root } }
    }
    if (endpoint === 'main-sessions') return { items: [...mains.values()].map(main => ({ sessionId: main.mainSessionId, conversationId: main.conversationId })) }
    if (endpoint === 'main-session-read') return mains.get(payload.sessionId)
    if (endpoint === 'main-conversation-create') {
      const sessionId = `main-created-${++mainCreatedCount}`
      const main = { ...binding, conversationId: `conversation-${mainCreatedCount}`, mainSessionId: sessionId, mainSessionMode: 'native' }
      mains.set(sessionId, main)
      sessions.set(sessionId, { sessionId: SessionId(sessionId), cwd: root })
      return { binding: main }
    }
    if (endpoint === 'session-main-send' || endpoint === 'session-main-stop') {
      productCommands.push({ endpoint, payload })
      return { accepted: true }
    }
    assert.fail(`Unexpected host call: ${endpoint}`)
  } }
  await exposeMainSession(native, hostFacade, true)
  const classic = native.get('superagentClassicSession')
  desktopPeer = { signal: abort.signal, principal: { kind: 'owner' }, interactions: 'answer' }
  classic.bindDesktop(desktopPeer, 'desktop-proof')
  const opened = await classic.dispatch('classic-open', { instanceId }, 'desktop-proof', desktopPeer)
  const readerFor = peer => native.extend({ invocation: { peer } }).get('sessionController')
  const reader = readerFor(desktopPeer)
  const signal = abort.signal
  assert.equal(opened.workspaceId, workspace.id)
  assert.equal(opened.sessionId, mainSessionId, 'Classic opens the existing default Main Session')
  assert.deepEqual((await reader.list({}, signal)).items.map(item => item.sessionId), [mainSessionId],
    'the Classic Session list excludes internal Router Sessions')
  const created = await reader.create({ workspaceId: workspace.id })
  assert.equal(created.sessionId, 'main-created-1', 'Classic creation allocates a product Main Session')
  assert.deepEqual(workspace.sessionIds, [mainSessionId, created.sessionId])
  assert.deepEqual((await reader.list({}, signal)).items.map(item => item.sessionId).sort(),
    [mainSessionId, created.sessionId].sort())
  assert.equal((await reader.create({ sessionId: created.sessionId })).sessionId, created.sessionId,
    'continuing an existing Classic Session resolves to its logical Main')
  assert.equal((await reader.prompt({ sessionId: created.sessionId, requestId: 'classic-main-request', mode: 'queue',
    content: [{ type: 'text', text: 'Send through the Main command path.' }] }, signal)).accepted, true)
  assert.equal(productCommands.length, 1)
  assert.equal(productCommands[0].endpoint, 'session-main-send')
  assert.deepEqual({ ...productCommands[0].payload, commandId: undefined }, {
    instanceId, sessionId: created.sessionId, commandId: undefined,
    nativeRequestId: 'classic-main-request', text: 'Send through the Main command path.', mode: 'queue',
  })
  assert.match(productCommands[0].payload.commandId, /^native-main-/u)
  assert.deepEqual(await reader.cancel({ sessionId: created.sessionId }), { accepted: true })
  assert.deepEqual(productCommands[1], { endpoint: 'session-main-stop', payload: { instanceId, sessionId: created.sessionId } })
  const denied = { code: 'SOURCE_NOT_AUTHORIZED' }
  await assert.rejects(reader.rename({ sessionId: created.sessionId, title: 'Direct rename' }), denied)
  const createdBinding = mains.get(created.sessionId)
  mains.delete(created.sessionId)
  const stale = { sessionId: created.sessionId }
  await assert.rejects(reader.prompt({ ...stale, requestId: 'expired', mode: 'queue', content: [{ type: 'text', text: 'Expired' }] }, signal), denied)
  await assert.rejects(reader.cancel(stale), denied)
  await assert.rejects(reader.updateQueue(stale), denied)
  await assert.rejects(reader.selectModel(stale), denied)
  await assert.rejects(reader.rename({ ...stale, title: 'Expired' }), denied)
  await assert.rejects(reader.create(stale), denied)
  assert.equal(productCommands.length, 2)
  mains.set(created.sessionId, createdBinding)
  assert.deepEqual(workspace.sessionIds, [mainSessionId, created.sessionId], 'continuation attaches each Main exactly once')
  await assert.rejects(reader.create({ workspaceId: 'another-workspace' }), denied)
  await assert.rejects(reader.create({ cwd: join(root, 'outside') }), denied)
  assert.equal((await reader.create({ sessionId: SessionId(mainSessionId) })).sessionId, mainSessionId,
    'continuing the default Main keeps its original logical identity')
  await assert.rejects(reader.create({ sessionId: SessionId(binding.routerSessionId) }), denied)
  await assert.rejects(reader.prompt({ sessionId: binding.routerSessionId, requestId: 'router-input', mode: 'queue',
    content: [{ type: 'text', text: 'Do not write internal Sessions.' }] }, signal), denied)
  const browserReader = readerFor(browserPeer)
  assert.equal((await browserReader.create({ workspaceId: workspace.id })).sessionId, 'main-created-2')
  assert.deepEqual(await browserReader.events({ address: { kind: 'session', sessionId: created.sessionId } }, signal), { records: [] })
  await assert.rejects(browserReader.events({ address: { kind: 'session', sessionId: binding.routerSessionId } }, signal), denied)
  const remoteReader = readerFor({ principal: { kind: 'remote' } })
  await assert.rejects(remoteReader.create({ workspaceId: workspace.id }), denied)
  await assert.rejects(remoteReader.prompt({ sessionId: created.sessionId, requestId: 'remote-input', mode: 'queue',
    content: [{ type: 'text', text: 'Remote peers cannot write Main.' }] }, signal), denied)
  await classic.dispatch('classic-close', { instanceId }, 'desktop-proof', desktopPeer)
  const selected = { instanceId, conversationId: 'conversation-1' }
  await assert.rejects(classic.dispatch('classic-open', { ...selected, conversationId: 'unknown' }, 'desktop-proof', desktopPeer),
    { code: 'CLASSIC_UNAVAILABLE' })
  assert.equal((await classic.dispatch('classic-open', selected, 'desktop-proof', desktopPeer)).sessionId, created.sessionId)
  assert.equal((await classic.dispatch('classic-renew', { instanceId }, 'desktop-proof', desktopPeer)).sessionId, created.sessionId)
  await classic.dispatch('classic-close', { instanceId }, 'desktop-proof', desktopPeer)
  assert.deepEqual((await reader.list({}, signal)).items.map(item => item.sessionId).sort(),
    [mainSessionId, 'main-created-1', 'main-created-2'].sort())
  assert.equal((await reader.create({ workspaceId: workspace.id })).sessionId, 'main-created-3')
})

test('Main follow keeps receiving frames while authorization or its consumer waits', async context => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-main-follow-'))
  const native = await nativeContext(join(root, 'sessions'), () => assert.fail('Reading must not call the model'))
  const abort = new AbortController()
  context.after(async () => {
    abort.abort()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const binding = { mainSessionId: 'main-follow', mainSessionMode: 'native' }
  const address = { kind: 'session', sessionId: binding.mainSessionId }
  const authorization = Promise.withResolvers()
  const checking = Promise.withResolvers()
  const received = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const frames = [
    { type: 'snapshot', records: [], assistantStream: { revision: 0 } },
    { type: 'assistant-stream', frame: { type: 'start', revision: 1, attemptId: 'attempt', turn: 1, step: 1, startedAfterSeq: 7 } },
    { type: 'assistant-stream', frame: { type: 'chunk', revision: 2, attemptId: 'attempt', index: 0, time: 1,
      chunk: { type: 'block-start', index: 0, blockType: 'text' } } },
    { type: 'event', event: { type: 'assistant/message', seq: 8, time: 2, data: { turn: 1, step: 1 } } },
    { type: 'assistant-stream', frame: { type: 'end', revision: 3, attemptId: 'attempt', index: 1,
      outcome: { kind: 'committed', seq: 8, eventType: 'assistant/message' } } },
  ]
  let reads = 0
  let upstreamSignal
  native.provide('superagentSessionReader', { async *follow(_request, signal) {
    upstreamSignal = signal
    try {
      for (const frame of frames) yield frame
      received.resolve()
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    } finally { closed.resolve() }
  } })
  await exposeMainSession(native, { dispatch: async endpoint => {
    if (endpoint === 'main-session-read') return binding
    reads++
    if (reads === 2) {
      checking.resolve()
      await authorization.promise
    }
    return binding
  } })
  const follow = native.get('sessionController').follow({ address, assistantStream: true }, abort.signal)
  context.after(async () => {
    authorization.resolve()
    await follow.return()
  })
  const opening = follow.next()
  await checking.promise
  let timeout
  try {
    await Promise.race([received.promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Authorization blocked the upstream Main stream')), 1000)
    })])
  } finally { clearTimeout(timeout); authorization.resolve() }
  assert.deepEqual((await opening).value, frames[0])
  const actual = [frames[0]]
  for (let index = 1; index < frames.length; index++) actual.push((await follow.next()).value)
  assert.deepEqual(actual, frames)
  await follow.return()
  await closed.promise
  assert.equal(upstreamSignal.aborted, true)

  const revoked = native.get('sessionController').follow({ address, assistantStream: true }, abort.signal)
  assert.deepEqual((await revoked.next()).value, frames[0])
  binding.mainSessionId = 'another-main'
  assert.equal((await revoked.next()).done, true)
  assert.equal(upstreamSignal.aborted, true)
})

test('ordinary product Sessions become Main conversations in place and only inside the authorized directory', async context => {
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(join(temp, 'superagent-native-main-'))
  const workspace = join(root, 'workspace')
  const other = join(root, 'other')
  await mkdir(workspace)
  await mkdir(other)
  await mkdir(join(root, 'state'))
  const native = await nativeContext(join(root, 'sessions'), () => assert.fail('Adoption must not call the model'))
  let host
  context.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host = await createProductHost(native, { databasePath: join(root, 'state', 'state.sqlite'), instanceId, actorId,
    workspaceRoot: workspace, ...routes })
  const binding = await host.dispatch('open')
  assert.equal(binding.mainSessionMode, 'native')
  assert.ok((await native.sessionPersistence.stat(SessionId(binding.mainSessionId)))?.header.cwd)

  const seed = async (sessionId, cwd, extra = {}) => {
    const handle = await native.agents.create({ sessionId: SessionId(sessionId), meta: { cwd, ...extra },
      setup: (_scope, agent) => { agent.session.append('session/title', { title: sessionId, messageSeqs: [], source: { kind: 'user' } }) } })
    await native.sessions.flush(handle.agent.session)
    await handle.dispose()
  }
  await seed('native-eligible', workspace)
  await seed('native-outside', other)
  await seed('native-child', workspace, { parentSession: SessionId(binding.mainSessionId) })
  await seed('native-subagent', workspace, { origin: 'subagent' })
  await seed(binding.routerSessionId, workspace)
  await seed('native-ambiguous-child', workspace, { delegationDepth: 1 })
  await seed('native-canonical', workspace + '/.')

  const list = await host.dispatch('main-sessions', { instanceId })
  assert.deepEqual(list.items.map(item => item.sessionId).sort(),
    [binding.mainSessionId, 'native-eligible', 'native-canonical'].sort())
  const adopted = list.items.find(item => item.sessionId === 'native-eligible')
  assert.ok(adopted?.conversationId && adopted.mainId)
  assert.equal((await native.sessionPersistence.stat(SessionId('native-eligible'))).header.cwd, workspace)

  const created = await host.dispatch('main-conversation-create', { instanceId })
  assert.equal(created.binding.mainSessionMode, 'native')
  assert.equal((await native.sessionPersistence.stat(SessionId(created.binding.mainSessionId))).header.cwd, workspace)
  assert.deepEqual(await host.dispatch('main-session-adopt', { instanceId, sessionId: created.binding.mainSessionId }), created.binding)
  const after = await host.dispatch('main-sessions', { instanceId })
  assert.deepEqual(after.items.map(item => item.sessionId).sort(),
    [binding.mainSessionId, 'native-eligible', 'native-canonical', created.binding.mainSessionId].sort())
  await assert.rejects(host.dispatch('main-session-adopt', { instanceId, sessionId: 'native-outside' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('main-session-adopt', { instanceId, sessionId: 'native-subagent' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('main-session-adopt', { instanceId, sessionId: binding.routerSessionId }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('main-session-adopt', { instanceId, sessionId: 'native-ambiguous-child' }), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('a Host without native Sessions refuses Main creation instead of a product-history-only Main', async context => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-native-unavailable-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'product-desktop', actorId, allowedActorIds: [actorId] }, {})
  context.after(async () => {
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  try {
    await assert.rejects(engine.createMainConversation({ instanceId }), { code: 'MAIN_SESSION_UNAVAILABLE' })
    await assert.rejects(engine.listMainSessions({ instanceId }), { code: 'MAIN_SESSION_UNAVAILABLE' })
  } finally { await engine.shutdown() }
})

test('Main creation refuses missing native persistence or an unavailable authorized directory without partial product records', async context => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-main-prerequisites-'))
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  await mkdir(join(root, 'state'))
  const unavailablePersistence = await nativeContext(join(root, 'sessions-without-persistence'), () => assert.fail('Creation prerequisites must fail before model execution.'),
    { persistence: false })
  let persistenceHost
  context.after(async () => {
    await persistenceHost?.close()
    await unavailablePersistence.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const persistenceDatabase = join(root, 'state', 'without-persistence.sqlite')
  persistenceHost = await createProductHost(unavailablePersistence, { databasePath: persistenceDatabase, instanceId, actorId,
    workspaceRoot: workspace, ...routes })
  const persistenceBefore = await persistenceHost.dispatch('main-conversations', { instanceId })
  await assert.rejects(persistenceHost.dispatch('main-conversation-create', { instanceId }), {
    code: 'PERSISTENCE_REQUIRED', message: 'Native Session persistence is unavailable.',
  })
  assert.deepEqual(await persistenceHost.dispatch('main-conversations', { instanceId }), persistenceBefore)
  await persistenceHost.close()
  persistenceHost = undefined
  assert.equal((await unavailablePersistence.get('sessionPersistence')?.list())?.length ?? 0, 0)

  const noDirectoryNative = await nativeContext(join(root, 'sessions-no-directory'), () => assert.fail('Creation prerequisites must fail before model execution.'))
  const noDirectoryDatabase = join(root, 'state', 'without-directory.sqlite')
  let noDirectoryHost
  context.after(async () => {
    await noDirectoryHost?.close()
    await noDirectoryNative.fiber.dispose()
  })
  noDirectoryHost = await createProductHost(noDirectoryNative, { databasePath: noDirectoryDatabase, instanceId, actorId, ...routes })
  const noDirectoryBefore = await noDirectoryHost.dispatch('main-conversations', { instanceId })
  await assert.rejects(noDirectoryHost.dispatch('main-conversation-create', { instanceId }), {
    code: 'MAIN_SESSION_UNAVAILABLE', message: /authorized work directory/u,
  })
  assert.deepEqual(await noDirectoryHost.dispatch('main-conversations', { instanceId }), noDirectoryBefore)
  await noDirectoryHost.close()
  noDirectoryHost = undefined
  assert.equal((await noDirectoryNative.get('sessionPersistence').list()).length, 0)
})

test('context rollover keeps one logical Main entry while history spans both Session generations', async context => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-main-list-rollover-'))
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  await mkdir(join(root, 'state'))
  const native = await nativeContext(join(root, 'sessions'), function* (request) {
    if (request.model !== 'main') { yield* textResponse('unused'); return }
    if (lastUserText(request) === 'Fill the main context.') { yield* maxTokensResponse('The context is full.'); return }
    yield* textResponse('Hello from Main.')
  })
  let host
  context.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host = await createProductHost(native, { databasePath: join(root, 'state', 'state.sqlite'), instanceId, actorId,
    workspaceRoot: workspace, ...routes })
  const first = await host.dispatch('open')
  await host.dispatch('send', { instanceId, commandId: 'hello', text: 'Hello.' })
  const rolled = await host.dispatch('send', { instanceId, commandId: 'fill', text: 'Fill the main context.' })
  assert.equal(rolled.status, 'interrupted')
  const second = await host.dispatch('open')
  assert.equal(second.mainId, first.mainId)
  assert.notEqual(second.mainSessionId, first.mainSessionId)
  assert.equal(second.generation, first.generation + 1)
  const list = await host.dispatch('main-sessions', { instanceId })
  assert.deepEqual(list.items.map(item => item.sessionId), [second.mainSessionId])
  assert.deepEqual((await host.dispatch('main-conversations', { instanceId })).items.map(item => item.conversationId), ['main'])
  const history = await host.dispatch('history', { instanceId })
  assert.equal(history.mainSessionId, second.mainSessionId)
  assert.equal(history.mainRollover.previousSessionId, first.mainSessionId)
  assert.equal(history.mainRollover.sessionId, second.mainSessionId)
  for (const sessionId of [first.mainSessionId, second.mainSessionId]) {
    assert.deepEqual(await host.dispatch('main-session-adopt', { instanceId, sessionId }), second)
  }
  await host.dispatch('send', { instanceId, commandId: 'after', text: 'Continue here.' })
  const turns = async () => (await host.dispatch('history', { instanceId })).messages
    .filter(message => message.role !== 'system').map(message => message.text)
  const expected = ['Hello.', 'Hello from Main.', 'Fill the main context.', 'Continue here.', 'Hello from Main.']
  assert.deepEqual(await turns(), expected)

  const persistence = native.sessionPersistence
  const stat = persistence.stat.bind(persistence)
  const listSessions = persistence.list.bind(persistence)
  let unavailable = first.mainSessionId
  context.mock.method(persistence, 'stat', id => id === unavailable ? undefined : stat(id))
  context.mock.method(persistence, 'list', async (...args) => (await listSessions(...args)).filter(item => item.header.id !== unavailable))
  assert.deepEqual(await turns(), expected, 'the current fork retains the unavailable predecessor’s events')
  unavailable = second.mainSessionId
  await host.close()
  host = await createProductHost(native, { databasePath: join(root, 'state', 'state.sqlite'), instanceId, actorId,
    workspaceRoot: workspace, ...routes })
  const degraded = await host.dispatch('history', { instanceId })
  assert.equal(degraded.health.state, 'degraded')
  assert.equal(degraded.health.errorCode, 'MAIN_SESSION_UNAVAILABLE')
  assert.equal(degraded.messages[0].text, 'Hello.')
  const offline = await host.dispatch('main-sessions', { instanceId })
  assert.deepEqual(offline.items.map(({ sessionId, mainId, errorCode }) => [sessionId, mainId, errorCode]),
    [[first.mainSessionId, first.mainId, 'MAIN_SESSION_UNAVAILABLE']])
  assert.equal((await host.dispatch('main-session-adopt', { instanceId, sessionId: first.mainSessionId })).mainSessionMode, 'product-history')
  assert.deepEqual((await host.dispatch('main-conversations', { instanceId })).items.map(item => item.mainId), [first.mainId])
  const retry = { instanceId, commandId: 'retry-after-restore', text: 'Continue after restoring the Session.' }
  await assert.rejects(host.dispatch('send', retry), { code: 'MAIN_SESSION_UNAVAILABLE' })
  unavailable = undefined
  const restored = await host.dispatch('send', retry)
  assert.equal(restored.mainSessionId, second.mainSessionId)
  assert.equal(restored.status, 'completed')
  assert.deepEqual(await turns(), [...expected, retry.text, 'Hello from Main.'])
})
