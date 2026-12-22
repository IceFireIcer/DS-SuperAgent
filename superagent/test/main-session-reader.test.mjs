import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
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

function persistedReader(native) {
  async function events({ address, throughSeq, beforeSeq }) {
    const handle = await native.sessionPersistence.open(address.sessionId, 'read')
    try {
      const log = (await handle.read()).events
      const cursor = throughSeq ?? log.at(-1)?.seq ?? -1
      const records = log.filter(event => event.seq <= cursor && (beforeSeq === undefined || event.seq < beforeSeq))
        .map(event => ({ type: 'event', event }))
      return { records, hasMore: false, cursor }
    } finally { await handle.close() }
  }
  return {
    events,
    async *follow(request, signal) {
      const page = await events(request)
      let cursor = page.cursor
      yield { type: 'snapshot', header: { id: request.address.sessionId }, ...page, projections: { asOfSeq: cursor, values: {} },
        ...(request.assistantStream ? { assistantStream: { revision: 0 } } : {}) }
      while (!signal.aborted) {
        await delay(10)
        if (signal.aborted) return
        for (const record of (await events(request)).records) {
          if (record.event.seq <= cursor) continue
          cursor = record.event.seq
          yield record
        }
      }
    },
  }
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
  assert.deepEqual(conversations.items.map(item => [item.conversationId, item.mainId, item.title]), [['main', original.mainId, 'Earlier message']])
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
  const updateId = `main-update:${'a'.repeat(64)}:0`
  const relay = input(updateId, 2)
  relay.event.data.source = { kind: 'superagent-relay', form: 'relay', sender: 'router' }
  const reply = { type: 'event', event: { type: 'assistant/message', seq: 3, time: 3, data: { message: { content: [{ type: 'text', text: 'The report is ready.' }] } } } }
  const handoff = input('main-source-message:example', 4)
  handoff.event.data.content = [{ type: 'text', text: 'Internal handoff instructions\n{"sourceEventId":"source-one","text":"Please inspect this file."}' }]
  const records = [human, relay, reply, handoff, input('main-continue:example:2', 5), input(updateId, 6)]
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
  assert.deepEqual(page.records.map(record => record.event.seq), [1, 2, 3, 4, 5, 6])
  assert.equal(page.records[1].event.ignorable, true)
  assert.deepEqual(page.records[1].event.data, { workReplyId: `reply:${updateId}` })
  assert.deepEqual(page.records[4].event.data, {})
  assert.deepEqual(page.records[5].event.data, {})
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
    ...persistedReader(native),
    async prompt() { assert.fail('Main prompts must not write directly through the DSH Session controller.') },
    cancel() { assert.fail('Main cancellation must not write directly through the DSH Session controller.') },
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
  const projectionReads = []
  const baseline = { kind: 'sequenced', asOfSeq: 3, values: { title: 'Main', other: 42 } }
  const controller = {
    async list() { return { items: [...sessions.values()] } },
    async create() { assert.fail('Classic Session creation must use the Main product command.') },
    async events() { return { records: [] } },
    async *follow({ address }) { yield { type: 'snapshot', header: { id: address.sessionId }, records: [], projections: baseline, assistantStream: { revision: 0 } } },
    async *control() {
      yield { type: 'baseline', value: { projections: { 'created-next': baseline, [binding.routerSessionId]: baseline } } }
      yield { type: 'projection', sessionId: 'created-next', seq: 4, changes: [{ key: 'title', val: 'Main' }, { key: 'other', val: 43 }] }
    },
    async prompt() { return { accepted: true } },
    async cancel() { return { cancelled: true } },
    async updateQueue() { return { accepted: true } },
    async rename() { return { renamed: true } },
    async selectModel() { return { selected: true } },
    async projections({ sessionId }, signal) {
      signal.throwIfAborted()
      projectionReads.push(sessionId)
      return baseline
    },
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
    if (endpoint === 'main-sessions') return { items: [...new Set(mains.values())].map(main => ({ sessionId: main.mainSessionId,
      conversationId: main.conversationId, mainId: main.mainId, title: main.title })) }
    if (endpoint === 'main-session-read') return mains.get(payload.sessionId)
    if (endpoint === 'main-conversation-create') {
      const sessionId = `main-created-${++mainCreatedCount}`
      const main = { ...binding, mainId: `logical-${mainCreatedCount}`, conversationId: `conversation-${mainCreatedCount}`,
        mainSessionId: sessionId, mainSessionMode: 'native' }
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
  assert.equal(reader.modelCatalog, undefined)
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
  await assert.rejects(browserReader.projections({ sessionId: created.sessionId }, signal), denied)
  await assert.rejects(reader.projections({ sessionId: binding.routerSessionId }, signal), denied)
  assert.deepEqual(projectionReads, [])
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
  const rolled = { ...createdBinding, mainSessionId: 'created-next', generation: 1, title: 'New conversation' }
  mains.set(created.sessionId, rolled)
  mains.set(rolled.mainSessionId, rolled)
  sessions.set(rolled.mainSessionId, { sessionId: rolled.mainSessionId, cwd: root, projections: baseline })
  const expected = { ...baseline, values: { ...baseline.values, title: rolled.title } }
  assert.deepEqual((await reader.list({}, signal)).items.find(item => item.sessionId === rolled.mainSessionId).projections, expected)
  assert.deepEqual(await Array.fromAsync(reader.control(signal)), [
    { type: 'baseline', value: { projections: { 'created-next': expected } } },
    { type: 'projection', sessionId: 'created-next', seq: 4, changes: [{ key: 'title', val: rolled.title }, { key: 'other', val: 43 }] },
  ])
  assert.equal(baseline.values.title, 'Main')
  assert.deepEqual((await reader.list({}, signal)).items.map(item => item.sessionId).sort(),
    [mainSessionId, rolled.mainSessionId, 'main-created-2'].sort())
  const reconnect = async sessionId => {
    const frames = await Array.fromAsync(reader.follow({ address: { kind: 'session', sessionId } }, signal))
    assert.equal(frames[0].header.id, rolled.mainSessionId)
    assert.deepEqual(frames[0].projections, expected)
  }
  await reconnect(rolled.mainSessionId)
  assert.equal((await classic.dispatch('classic-renew', { instanceId }, 'desktop-proof', desktopPeer)).sessionId, rolled.mainSessionId)
  await reconnect(created.sessionId)
  assert.deepEqual(await reader.projections({ sessionId: created.sessionId }, signal), expected)
  assert.deepEqual(projectionReads, [rolled.mainSessionId])
  mains.set(created.sessionId, { ...rolled, readableThroughSeq: 2 })
  assert.equal(await reader.projections({ sessionId: created.sessionId }, signal), null)
  assert.deepEqual(projectionReads, [rolled.mainSessionId])
  mains.set(created.sessionId, rolled)
  await classic.dispatch('classic-close', { instanceId }, 'desktop-proof', desktopPeer)
  assert.deepEqual((await reader.list({}, signal)).items.map(item => item.sessionId).sort(),
    [mainSessionId, rolled.mainSessionId, 'main-created-2'].sort())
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
  const binding = { mainSessionId: 'main-follow', mainId: 'logical-main', conversationId: 'main', mainSessionMode: 'native' }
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
    if (endpoint !== 'main-session-read') return binding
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
  binding.mainId = 'another-logical-main'
  assert.equal((await revoked.next()).done, true)
  assert.equal(upstreamSignal.aborted, true)
})

test('an idle Main follow bridges a limited rollover snapshot and restarts assistant streaming in order', { timeout: 10_000 }, async context => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-main-stream-'))
  const native = await nativeContext(join(root, 'sessions'), () => assert.fail('Reading must not call the model'))
  const abort = new AbortController()
  context.after(async () => {
    abort.abort()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const binding = { instanceId, mainSessionId: 'original', mainId: 'logical', conversationId: 'selected', routerSessionId: 'router',
    mainSessionMode: 'native', generation: 0 }
  const message = (seq, id) => ({ type: 'event', event: { type: 'user/message', seq, time: seq, data: { id,
    content: [{ type: 'text', text: id }, { type: 'file', attachment: { name: `${id}.txt` } }] } } })
  const original = message(1, 'one')
  const missed = message(2, 'two')
  const latest = message(3, 'three')
  const reply = { type: 'event', event: { type: 'assistant/message', seq: 4, time: 4, data: { message: { id: 'reply' } } } }
  const stream = frame => ({ type: 'assistant-stream', frame })
  const pages = []
  let oldSignal
  native.provide('superagentSessionReader', {
    async events(request) {
      pages.push(request)
      return { records: [original, missed], hasMore: false, cursor: 3 }
    },
    async *follow({ address, activate }, signal) {
      assert.equal(activate, undefined)
      if (address.sessionId === 'original') {
        oldSignal = signal
        yield { type: 'snapshot', cursor: 1, records: [original], hasMore: false, assistantStream: { revision: 7 } }
        if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        return
      }
      assert.equal(address.sessionId, 'new')
      yield { type: 'snapshot', cursor: 3, records: [latest], hasMore: true, assistantStream: { revision: 0 } }
      yield stream({ type: 'start', revision: 1, attemptId: 'next', startedAfterSeq: 3, turn: 2, step: 1 })
      yield stream({ type: 'chunk', revision: 2, attemptId: 'next', index: 0, time: 4, chunk: { type: 'block-start', index: 0, blockType: 'text' } })
      yield reply
      yield stream({ type: 'end', revision: 3, attemptId: 'next', index: 1, outcome: { kind: 'committed', seq: 4, eventType: 'assistant/message' } })
    },
  })
  await exposeMainSession(native, { dispatch: async () => binding })
  const follow = native.get('sessionController').follow({ address: { kind: 'session', sessionId: 'original' }, activate: true,
    maxMessages: 1, assistantStream: true }, abort.signal)
  const opening = (await follow.next()).value
  assert.deepEqual(opening.records, [original])
  binding.mainSessionId = 'new'
  binding.generation++
  const frames = await Array.fromAsync(follow)
  assert.equal(oldSignal.aborted, true)
  assert.deepEqual(frames.filter(frame => frame.type !== 'assistant-stream'), [missed, latest, reply])
  assert.deepEqual(frames.map(frame => frame.frame?.revision ?? frame.event.seq), [2, 3, 8, 9, 4, 10])
  assert.deepEqual(pages.map(page => [page.address.sessionId, page.beforeSeq, page.throughSeq]), [['new', 3, 3]])
})

test('a disconnected predecessor cannot leave an orphaned assistant stream on the new Main', { timeout: 10_000 }, async context => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-main-disconnect-'))
  const native = await nativeContext(join(root, 'sessions'), () => assert.fail('Reading must not call the model'))
  const disconnect = Promise.withResolvers()
  context.after(async () => {
    disconnect.resolve()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const binding = { instanceId, mainSessionId: 'old', mainId: 'logical', conversationId: 'selected', routerSessionId: 'router',
    mainSessionMode: 'native', generation: 0 }
  const reply = { type: 'event', event: { type: 'assistant/message', seq: 1, time: 1, data: { message: { id: 'reply' } } } }
  native.provide('superagentSessionReader', {
    async *follow({ address }) {
      const attemptId = address.sessionId
      yield { type: 'snapshot', cursor: 0, records: [], hasMore: false, assistantStream: { revision: 4,
        activeAttempt: { attemptId, nextIndex: 2, startedAfterSeq: 0, turn: 1, step: 1, stream: [] } } }
      if (attemptId === 'old') {
        await disconnect.promise
        throw new Error('Previous Session disconnected')
      }
      yield { type: 'assistant-stream', frame: { type: 'chunk', revision: 5, attemptId, index: 2, time: 1, chunk: {} } }
      yield reply
      yield { type: 'assistant-stream', frame: { type: 'end', revision: 6, attemptId, index: 3,
        outcome: { kind: 'committed', seq: 1, eventType: 'assistant/message' } } }
    },
  })
  await exposeMainSession(native, { dispatch: async () => binding })
  const follow = native.get('sessionController').follow({ address: { kind: 'session', sessionId: 'old' }, assistantStream: true }, context.signal)
  assert.equal((await follow.next()).value.assistantStream.activeAttempt.attemptId, 'old')
  binding.mainSessionId = 'new'
  binding.generation++
  disconnect.resolve()
  assert.deepEqual(await Array.fromAsync(follow), [
    { type: 'assistant-stream', frame: { type: 'end', revision: 5, attemptId: 'old', index: 2, outcome: { kind: 'abandoned' } } }, reply,
  ])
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

  const seed = async (sessionId, cwd, extra = {}, title = sessionId) => {
    const handle = await native.agents.create({ sessionId: SessionId(sessionId), meta: { cwd, ...extra },
      setup: (_scope, agent) => { agent.session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } }) } })
    await native.sessions.flush(handle.agent.session)
    await handle.dispose()
  }
  await seed('native-eligible', workspace, {}, 'Main')
  await seed('native-outside', other)
  await seed('native-child', workspace, { parentSession: SessionId(binding.mainSessionId) })
  await seed('native-subagent', workspace, { origin: 'subagent' })
  await seed(binding.routerSessionId, workspace)
  await seed('native-ambiguous-child', workspace, { delegationDepth: 1 })
  await seed('native-canonical', workspace + '/.', {}, 'New conversation')

  const navigation = await host.dispatch('main-conversations', { instanceId })
  assert.deepEqual(navigation.items.map(item => item.conversationId).sort(), ['main', 'session:native-canonical', 'session:native-eligible'])
  const manual = navigation.items.find(item => item.conversationId === 'session:native-eligible')
  assert.equal(manual.title, 'Main')
  assert.equal(manual.titleSource, 'manual')
  const named = navigation.items.find(item => item.conversationId === 'session:native-canonical')
  assert.equal(named.title, 'New conversation')
  assert.equal(named.titleSource, 'manual')
  const list = await host.dispatch('main-sessions', { instanceId })
  assert.deepEqual(list.items.map(item => item.sessionId).sort(),
    [binding.mainSessionId, 'native-eligible', 'native-canonical'].sort())
  const adopted = list.items.find(item => item.sessionId === 'native-eligible')
  assert.ok(adopted?.conversationId && adopted.mainId)
  assert.equal((await native.sessionPersistence.stat(SessionId('native-eligible'))).header.cwd, workspace)

  const commandId = '3704ea21-e994-4045-a960-70c97eff8460'
  const created = await host.dispatch('main-conversation-create', { instanceId, commandId })
  assert.equal(created.conversationId, `new:${commandId}`)
  await assert.rejects(host.dispatch('main-conversation-create', { instanceId, commandId }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(host.dispatch('main-conversation-create', { instanceId, commandId: 'main' }), { code: 'INVALID_INPUT' })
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
  const directory = await host.dispatch('directory-register', { instanceId, commandId: 'register', path: other })
  await host.dispatch('directory-default-save', { instanceId, commandId: 'switch', environmentId: directory.id, expectedRevision: 0 })
  const moved = await host.dispatch('main-conversations', { instanceId })
  assert.deepEqual(moved.items.map(item => item.conversationId).sort(), ['main', created.conversationId, 'session:native-outside'].sort())
  const address = { instanceId, conversationId: named.conversationId }
  const denied = { code: 'SOURCE_NOT_AUTHORIZED' }
  await assert.rejects(host.dispatch('history', address), denied)
  await assert.rejects(host.dispatch('main-conversation-rename', { ...address, scope: navigation.scope, mainId: named.mainId,
    expectedRevision: named.revision, commandId: 'expired', title: 'Expired' }), denied)
  await assert.rejects(host.dispatch('send', { ...address, commandId: 'expired', text: 'Expired' }), denied)
  await assert.rejects(host.dispatch('send', { instanceId, conversationId: 'session:unknown', commandId: 'unknown', text: 'Unknown' }),
    { code: 'NOT_FOUND' })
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

async function checkInheritedHistory(context, native, reader, old, currentId) {
  const persistence = native.sessionPersistence
  const current = await persistence.open(SessionId(currentId), 'read')
  const inheritedThrough = Number(current.inheritedEventCount) - 1
  await current.close()
  old.agent.followup({ id: 'outside-fork', role: 'user', content: [{ type: 'text', text: 'Only on the old branch.' }], source: { kind: 'user' } })
  await old.agent.whenIdle()
  await native.sessions.flush(old.agent.session)
  const stat = persistence.stat.bind(persistence)
  const missing = context.mock.method(persistence, 'stat', id => id === currentId ? undefined : stat(id))
  const address = { kind: 'session', sessionId: old.agent.session.id }
  const signal = AbortSignal.timeout(8_000)
  const page = await reader.events({ address, throughSeq: inheritedThrough + 100 }, signal)
  assert.equal(page.cursor, inheritedThrough)
  assert.equal(page.records.some(record => record.event.data.id === 'outside-fork'), false)
  assert.equal(page.records.filter(record => record.event.data.id === 'original').length, 1)
  const follow = reader.follow({ address, assistantStream: true }, signal)
  try {
    const opening = (await follow.next()).value
    assert.equal(opening.cursor, inheritedThrough)
    assert.deepEqual(opening.records, page.records)
    assert.deepEqual(opening.projections, { asOfSeq: inheritedThrough, values: {} })
    assert.deepEqual(opening.assistantStream, { revision: 0 })
    missing.mock.restore()
    const received = []
    while (received.length < 2) {
      const { value, done } = await follow.next()
      assert.equal(done, false)
      if (value.event?.type === 'user/message') received.push(value.event.data.content[0].text)
    }
    assert.deepEqual(received, ['First', 'Second'])
  } finally { await follow.return() }
}

for (const retained of [false, true]) {
  test(`adopted Main resumes two queued inputs after restart with the writer ${retained ? 'retained' : 'released'}`,
    { timeout: 20_000 }, async context => {
      const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-main-queue-'))
      const workspace = join(root, 'workspace')
      await Promise.all([mkdir(workspace), mkdir(join(root, 'state'))])
      const entered = Promise.withResolvers()
      const release = Promise.withResolvers()
      const preparing = Promise.withResolvers()
      const publish = Promise.withResolvers()
      const calls = []
      const native = await nativeContext(join(root, 'sessions'), async function* (request) {
        if (request.model === 'previous') {
          entered.resolve()
          await release.promise
          yield* textResponse('Original reply.')
          return
        }
        const text = lastUserText(request)
        const prompt = request.messages.findLast(message => message.role === 'system')
        calls.push([text, request.model, JSON.stringify(prompt).includes('Use the latest Main instructions.')])
        yield* textResponse(`Reply to ${text}`)
      })
      native.llm.listProviders = () => [{ id: 'mock' }]
      native.llm.listModels = async () => ['main', 'main-next', 'router', 'worker'].map(id => ({ id }))
      await native.plugin(LocalAttachmentStore, { dshHome: join(root, 'harness-home') })
      const config = { databasePath: join(root, 'state', 'state.sqlite'), workspaceRoot: workspace, instanceId, actorId, ...routes }
      let host, old, reader
      context.after(async () => {
        release.resolve()
        publish.resolve()
        await host?.close()
        await old?.dispose()
        await native.fiber.dispose()
        await rm(root, { recursive: true, force: true })
      })
      host = await createProductHost(native, config)
      const sessionId = SessionId('ordinary-running')
      old = await native.agents.create({ sessionId, meta: { cwd: workspace }, agentOptions: { provider: 'mock', model: 'previous' } })
      const attachment = await native.attachments.admitEncodedFile({ name: 'original.txt', data: Buffer.from('Test').toString('base64') })
      old.agent.followup({ id: 'original', role: 'user', content: [{ type: 'text', text: 'Original input.' },
        { type: 'file', attachment }], source: { kind: 'user' } })
      await entered.promise
      const main = await host.dispatch('main-session-adopt', { instanceId, sessionId })
      const address = { instanceId, conversationId: main.conversationId }
      assert.deepEqual((await host.dispatch('history', address)).messages.map(message => message.text), ['Original input.'])
      const inputs = ['First', 'Second'].map(text => ({ instanceId, sessionId, commandId: `queued-${text}`, text }))
      for (const input of inputs) assert.deepEqual(await host.dispatch('session-main-send', input), { accepted: true })
      const queued = (await host.dispatch('history', address)).messages.filter(message => message.status === 'queued')
      assert.deepEqual(queued.map(message => message.text), ['First', 'Second'])
      const { roles, revision } = await host.dispatch('settings', { instanceId })
      await host.dispatch('settings-save', { instanceId, commandId: 'latest-main', expectedRevision: revision, roles: {
        ...roles, main: { ...roles.main, model: { provider: 'mock', model: 'main-next' }, instructions: 'Use the latest Main instructions.' },
      } })
      await host.close()
      assert.equal(old.agent.status, 'running')
      if (retained) {
        const persistence = native.sessionPersistence
        const create = persistence.create.bind(persistence)
        context.mock.method(persistence, 'create', async (header, options) => {
          if (header.parentSession === sessionId) {
            preparing.resolve(Number(options.inheritedEventCount) - 1)
            await publish.promise
          }
          return create(header, options)
        })
        host = await createProductHost(native, config)
        native.provide('superagentSessionReader', persistedReader(native))
        await exposeMainSession(native, host)
        reader = native.extend({ invocation: { peer: { principal: { kind: 'owner' } } } }).get('sessionController')
      }
      assert.deepEqual(calls, [])
      release.resolve()
      await old.agent.whenIdle()
      if (retained) {
        const throughSeq = await preparing.promise
        old.agent.followup({ id: 'during-fork', role: 'user', content: [{ type: 'text', text: 'Not inherited.' }], source: { kind: 'user' } })
        await old.agent.whenIdle()
        await native.sessions.flush(old.agent.session)
        const follow = reader.follow({ address: { kind: 'session', sessionId } }, context.signal)
        try {
          const opening = (await follow.next()).value
          assert.equal(opening.cursor, throughSeq)
          assert.equal(opening.records.some(record => record.event.data.id === 'during-fork'), false)
        } finally { publish.resolve(); await follow.return() }
      } else {
        await old.dispose()
        old = undefined
        host = await createProductHost(native, config)
      }
      let history
      const deadline = Date.now() + 8_000
      do {
        history = await host.dispatch('history', address)
        if (history.messages.some(message => message.text === 'Reply to Second')) break
        await delay(20)
      } while (Date.now() < deadline)
      assert.deepEqual(history.messages.filter(message => message.role !== 'system').map(message => message.text),
        ['Original input.', 'Original reply.', 'First', 'Second', 'Reply to First', 'Reply to Second'])
      assert.deepEqual(history.messages.flatMap(message => message.nativeAttachments ?? []), [{ type: 'file', attachment }])
      assert.deepEqual(history.messages.filter(message => queued.some(input => input.id === message.id)).map(message => [message.id, message.status]),
        queued.map(message => [message.id, 'completed']))
      assert.equal(history.generation, retained ? 1 : 0)
      assert.equal(history.mainSessionId === sessionId, !retained)
      for (const id of new Set([sessionId, history.mainSessionId])) {
        const binding = await host.dispatch('main-session-read', { instanceId, sessionId: id })
        assert.deepEqual([binding.mainId, binding.routerSessionId, binding.mainSessionId], [main.mainId, main.routerSessionId, history.mainSessionId])
      }
      const visible = (await host.dispatch('main-sessions', { instanceId })).items.filter(item => item.mainId === main.mainId)
      assert.deepEqual(visible.map(item => [item.sessionId, item.title]), [[history.mainSessionId, 'Original input.']])
      const nav = await host.dispatch('main-conversations', { instanceId })
      assert.deepEqual(nav.items.filter(item => item.mainId === main.mainId).map(item => item.title), ['Original input.'])
      for (const input of inputs) await host.dispatch('session-main-send', input)
      assert.deepEqual(calls, [['First', 'main-next', true], ['Second', 'main-next', true]])
      if (retained) await checkInheritedHistory(context, native, reader, old, history.mainSessionId)
    })
}

test('context rollover keeps one logical Main entry while history spans both Session generations', { timeout: 30_000 }, async context => {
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
  native.provide('superagentSessionReader', persistedReader(native))
  await exposeMainSession(native, host)
  const owner = native.extend({ invocation: { peer: { principal: { kind: 'owner' } } } }).get('sessionController')
  const signal = AbortSignal.timeout(20_000)
  const degraded = await host.dispatch('history', { instanceId })
  assert.equal(degraded.health.state, 'degraded')
  assert.equal(degraded.health.errorCode, 'MAIN_SESSION_UNAVAILABLE')
  assert.equal(degraded.messages[0].text, 'Hello.')
  const offline = await host.dispatch('main-sessions', { instanceId })
  assert.deepEqual(offline.items.map(({ sessionId, mainId, errorCode }) => [sessionId, mainId, errorCode]),
    [[first.mainSessionId, first.mainId, 'MAIN_SESSION_UNAVAILABLE']])
  assert.equal((await host.dispatch('main-session-adopt', { instanceId, sessionId: first.mainSessionId })).mainSessionMode, 'product-history')
  const address = { kind: 'session', sessionId: SessionId(first.mainSessionId) }
  const predecessor = await owner.events({ address }, signal)
  const predecessorMessages = predecessor.records.filter(record => record.event?.type === 'user/message'
    || record.event?.type === 'assistant/message')
  assert.equal(predecessorMessages.some(record => JSON.stringify(record).includes('Hello.')), true)
  assert.equal(new Set(predecessorMessages.map(record => record.event.seq)).size, predecessorMessages.length)
  const following = owner.follow({ address }, signal)
  const snapshot = await following.next()
  assert.equal(snapshot.value.type, 'snapshot')
  assert.equal(snapshot.value.records.some(record => JSON.stringify(record).includes('Hello.')), true)
  await following.return()
  await assert.rejects(owner.prompt({ sessionId: address.sessionId, requestId: randomUUID(), content: [
    { type: 'text', text: 'Do not write to the previous generation.' },
  ] }, signal), { code: 'MAIN_SESSION_REQUIRES_PRODUCT_HISTORY' })
  const unresolvedCurrent = await host.dispatch('main-session-read', { instanceId, sessionId: second.mainSessionId })
  assert.equal(unresolvedCurrent.mainId, first.mainId)
  assert.equal(unresolvedCurrent.routerSessionId, first.routerSessionId)
  assert.equal(unresolvedCurrent.mainSessionMode, 'product-history')
  const currentAddress = { kind: 'session', sessionId: SessionId(second.mainSessionId) }
  assert.deepEqual(await owner.events({ address: currentAddress }, signal), predecessor)
  await assert.rejects(owner.cancel({ sessionId: currentAddress.sessionId }), { code: 'MAIN_SESSION_REQUIRES_PRODUCT_HISTORY' })
  await assert.rejects(owner.events({ address: { kind: 'session', sessionId: first.routerSessionId } }, signal), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.deepEqual((await host.dispatch('main-conversations', { instanceId })).items.map(item => item.mainId), [first.mainId])
  const retry = { instanceId, commandId: 'retry-after-restore', text: 'Continue after restoring the Session.' }
  await assert.rejects(host.dispatch('send', retry), { code: 'MAIN_SESSION_UNAVAILABLE' })
  unavailable = undefined
  const restored = await host.dispatch('send', retry)
  assert.equal(restored.mainSessionId, second.mainSessionId)
  assert.equal(restored.status, 'completed')
  assert.deepEqual(await turns(), [...expected, retry.text, 'Hello from Main.'])

  const liveFollow = owner.follow({ address: currentAddress, assistantStream: true }, signal)
  context.after(async () => { await liveFollow.return() })
  const opening = await liveFollow.next()
  assert.equal(opening.value.type, 'snapshot')
  const seenSequences = new Set(opening.value.records.map(record => record.event?.seq).filter(Number.isSafeInteger))
  const rollover = await host.dispatch('send', { instanceId, commandId: 'live-follow-rollover', text: 'Fill the main context.' })
  assert.equal(rollover.status, 'interrupted')
  const continuedText = 'Continue while the native follow stays open.'
  await host.dispatch('send', { instanceId, commandId: 'live-follow-continuation', text: continuedText })
  let continued = false
  while (!continued) {
    const next = await liveFollow.next()
    assert.equal(next.done, false, 'native follow remains open after Main rollover')
    const frame = next.value
    if (frame.type !== 'event') continue
    const event = frame.event
    if (Number.isSafeInteger(event.seq)) {
      assert.equal(seenSequences.has(event.seq), false, `Session event ${event.seq} is not repeated after rollover`)
      seenSequences.add(event.seq)
    }
    continued = event.type === 'user/message' && event.data.content?.some(part => part.type === 'text' && part.text === continuedText)
  }
  await liveFollow.return()
  const third = await host.dispatch('open')
  for (const sessionId of [first.mainSessionId, second.mainSessionId, third.mainSessionId]) {
    const reconnect = owner.follow({ address: { kind: 'session', sessionId } }, signal)
    const snapshot = (await reconnect.next()).value
    await reconnect.return()
    assert.equal(snapshot.header.id, third.mainSessionId)
    assert.equal(snapshot.records.filter(record => record.event.type === 'user/message'
      && record.event.data.content.some(part => part.text === continuedText)).length, 1)
  }
})

test('Main navigation keeps distinct equal names, repairs old indexes and replays a rename once across Host restarts', async context => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-nav-'))
  const workspaceRoot = join(root, 'workspace')
  await mkdir(workspaceRoot)
  await mkdir(join(root, 'state'))
  const inputs = []
  const native = await nativeContext(join(root, 'sessions'), function* (request) {
    inputs.push(lastUserText(request))
    yield* textResponse('Recorded.')
  })
  const databasePath = join(root, 'state', 'nav.sqlite')
  const config = { databasePath, workspaceRoot, instanceId, actorId, ...routes }
  let host
  context.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host = await createProductHost(native, config)
  const { mainId } = await host.dispatch('open')
  const second = await host.dispatch('main-conversation-create', { instanceId })
  const original = '  \r\n\r\n...\n\n发布   验证\n说明\n\nPrivate paragraph'
  const send = { instanceId, commandId: 'original', text: original }
  await host.dispatch('send', send)
  await host.dispatch('send', send)
  await host.dispatch('send', { ...send, commandId: 'second', conversationId: second.conversationId })
  const list = () => host.dispatch('main-conversations', { instanceId })
  const before = await list()
  assert.equal(before.items.length, 2)
  assert.deepEqual(before.items.map(item => item.title), ['发布 验证 说明', '发布 验证 说明'])
  assert.equal((await host.dispatch('history', { instanceId })).messages[0].text, original)
  assert.equal(inputs.length, 2)
  await host.close()
  host = undefined
  const storage = await SqliteStorage.open(databasePath)
  try {
    await storage.transaction(instanceId, async tx => {
      await tx.remove('main-conversation', second.conversationId)
      await tx.replace('main-conversation', 'main', { conversationId: 'main', mainId, title: 'Main conversation', createdAt: 1, updatedAt: 2 })
    })
  } finally { await storage.close() }
  host = await createProductHost(native, config)
  const recovered = await host.dispatch('history', { instanceId, conversationId: second.conversationId })
  assert.equal(recovered.conversation.mainId, second.mainId)
  assert.equal(recovered.conversation.title, '发布 验证 说明')
  assert.equal(recovered.messages[0].text, original)
  assert.equal(inputs.length, 2)
  const upgraded = await list()
  assert.deepEqual(upgraded.items.find(item => item.mainId === second.mainId), recovered.conversation)
  assert.deepEqual(await list(), upgraded)
  assert.deepEqual(upgraded.items.map(item => item.title), ['发布 验证 说明', '发布 验证 说明'])
  assert.equal(upgraded.scope, before.scope)
  const main = upgraded.items.find(item => item.mainId === mainId)
  const edit = { instanceId, scope: upgraded.scope, mainId, conversationId: 'main', title: 'Main conversation',
    expectedRevision: main.revision, commandId: 'rename-one' }
  const rename = payload => host.dispatch('main-conversation-rename', payload)
  await assert.rejects(rename({ ...edit, actorId: 'another' }), { code: 'INVALID_INPUT' })
  await assert.rejects(rename({ ...edit, title: '  ' }), { code: 'INVALID_INPUT' })
  await assert.rejects(rename({ ...edit, title: 'a'.repeat(129) }), { code: 'INVALID_INPUT' })
  await assert.rejects(rename({ ...edit, conversationId: second.conversationId }), { code: 'NOT_FOUND' })
  await assert.rejects(rename({ ...edit, scope: 'old-host' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(rename({ ...edit, instanceId: 'another' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const saved = await rename(edit)
  assert.equal(saved.status, 'saved')
  assert.equal(saved.conversation.titleSource, 'manual')
  assert.equal(saved.savedRevision, main.revision + 1)
  assert.deepEqual(await rename(edit), saved)
  await assert.rejects(rename({ ...edit, title: 'Other text' }), { code: 'IDENTITY_CONFLICT' })
  const conflict = await rename({ ...edit, commandId: 'stale', title: 'My edit' })
  assert.deepEqual(conflict, { status: 'conflict', conversation: saved.conversation })
  await host.dispatch('send', { ...send, commandId: 'next', text: 'Later input' })
  await host.close()
  host = await createProductHost(native, config)
  const replay = await rename(edit)
  assert.equal(replay.savedRevision, saved.savedRevision)
  assert.equal(replay.conversation.title, 'Main conversation')
  assert.equal((await host.dispatch('main-sessions', { instanceId })).items.find(row => row.mainId === mainId).title, 'Main conversation')
  const visible = await list()
  assert.equal(visible.items.find(item => item.mainId === second.mainId).title, '发布 验证 说明')
  const concurrent = await Promise.all(['Alpha', 'Beta'].map(title => rename({ ...edit, commandId: title, title,
    expectedRevision: replay.savedRevision })))
  assert.deepEqual(concurrent.map(item => item.status).sort(), ['conflict', 'saved'])
  assert.deepEqual(concurrent[0].conversation, concurrent[1].conversation)
  assert.equal((await rename(edit)).conversation.title, concurrent[0].conversation.title)
  assert.equal(inputs.length, 3)
  const page = after => host.dispatch('main-conversations', { instanceId, limit: 1, ...(after ? { after } : {}) })
  const first = await page()
  assert.equal(first.items.length, 1)
  assert.equal(first.items[0].mainId, mainId)
  assert.ok(first.cursor)
  const [created, listed] = await Promise.all([host.dispatch('main-conversation-create', { instanceId }), list()])
  assert.equal(listed.items.filter(item => item.mainId === created.mainId).length, 1)
  const next = await page(first.cursor)
  assert.deepEqual(next.items.map(item => item.mainId), [second.mainId])
  assert.equal(next.cursor, undefined)
  await assert.rejects(page('corrupt'), { code: 'INVALID_INPUT' })
  await host.close()
  host = await createProductHost(native, { ...config, actorId: 'another-user' })
  await assert.rejects(page(first.cursor), { code: 'INVALID_INPUT' })
  const other = await list()
  assert.notEqual(other.scope, before.scope)
  assert.equal(other.items.find(item => item.mainId === mainId).title, '发布 验证 说明')
  await assert.rejects(rename(edit), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal(inputs.length, 3)
})

test('automatic Main titles ignore empty paragraphs and preserve grapheme boundaries and original text', async context => {
  const root = await mkdtemp(join(tmpdir(), 'superagent-nav-text-'))
  const native = await nativeContext(join(root, 'sessions'), function* () { yield* textResponse('Done') })
  const host = await createProductHost(native, { databasePath: join(root, 'state.sqlite'), instanceId, actorId, ...routes })
  context.after(async () => {
    await host.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const row = async () => (await host.dispatch('main-conversations', { instanceId })).items[0]
  await host.dispatch('send', { instanceId, commandId: 'first', text: '...\n\n' })
  assert.equal((await row()).titleSource, 'placeholder')
  const name = 'e\u0301'.repeat(127) + '👩🏽‍💻'
  const text = name + 'x\n\nMore text'
  await host.dispatch('send', { instanceId, commandId: 'second', text })
  assert.equal((await row()).title, name)
  assert.equal((await host.dispatch('history', { instanceId })).messages.find(message => message.text === text)?.role, 'user')
})
