import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, NativeSessions } from '../dist/index.js'
import { isRecallTool, prepareContextRecall } from '../dist/context-recall.js'
import { estimateContextTokens, planContextWindow } from '../dist/context-window.js'
import { ProductMemory, memoryToolsFor } from '../dist/product-memory.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

const instanceId = 'recall'
const source = { sourceInstanceId: 'product-desktop', actorId: 'local', allowedActorIds: ['local'] }
const routes = { main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
  worker: { provider: 'mock', model: 'worker' } }
const home = { instanceId }

async function fixture(t, respond = () => textResponse('Received.'), binding = source) {
  const directory = await mkdtemp(join(tmpdir(), 'context-recall-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const native = await nativeContext(join(directory, 'sessions'), respond)
  native.llm.resolveModelInfo = async (provider, model) => ({ provider, id: model, context: { contextWindow: 32768 }, reasoning: { efforts: [] } })
  const sessions = new NativeSessions(native, { ...routes, mainCwd: directory })
  const engine = new Engine(storage, instanceId, binding, {}, sessions)
  t.after(async () => {
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  await engine.acquireHost()
  return { storage, sessions, engine, memory: new ProductMemory(storage, instanceId) }
}

test('recall ranks the new direction, budgets serialized references and suppresses stale sessions', async t => {
  const { storage, engine, memory } = await fixture(t)
  const binding = await engine.openMain(home)
  const reader = { role: 'main', sessionId: binding.mainSessionId, generation: binding.generation }
  const save = (commandId, text) => memory.save({ commandId, scope: { kind: 'main' }, text })
  const first = await save('before', 'Blue widget prototype')
  const latest = await save('direction', '绿色接口当前约定 ' + '🧭'.repeat(160) + ' tail-only')
  const weak = await save('weak', 'Blue unrelated sample')
  await save('unrelated', 'Unrelated travel advice')
  const tools = memoryToolsFor(memory, reader)
  const request = { ...reader, tools, text: 'blue widget', direction: '请核对绿色接口' }
  const plan = planContextWindow({ role: 'main', windowTokens: 8192 })
  const section = await prepareContextRecall({ ...request, plan })
  const [current, older, reference] = section.split('\n').slice(1).map(line => JSON.parse(line))
  assert.equal(current.id, latest.id)
  assert.match(current.summary, /绿色接口/u)
  assert.equal(older.id, first.id)
  assert.equal(reference.id, weak.id)
  assert.equal(reference.summary, undefined)
  assert.doesNotMatch(section, /tail-only|unrelated|travel|�/iu)
  const reduced = planContextWindow({ role: 'main', windowTokens: 4096, usedTokens: 2200 })
  const references = await prepareContextRecall({ ...request, plan: reduced })
  assert.ok(references.includes(latest.id))
  assert.doesNotMatch(references, /summary|绿色接口|prototype/u)
  const tight = await prepareContextRecall({ ...request, plan: { ...plan, remainingTokens: 85 } })
  assert.ok(tight.includes(latest.id))
  assert.ok(estimateContextTokens(`\n\n${tight}`) <= 85)
  assert.equal(await prepareContextRecall({ ...request, plan: { ...plan, remainingTokens: 1 } }), '')
  assert.equal(await prepareContextRecall({ ...request, plan: { ...plan, budgets: { ...plan.budgets, memory: 0 } } }), '')
  assert.equal(await prepareContextRecall({ ...request, role: 'router' }), '')
  assert.equal(await prepareContextRecall({ ...request, sessionId: 'foreign' }), '')
  const read = tools.find(tool => tool.name === 'read_memory')
  const signal = new AbortController().signal
  const page = JSON.parse(await read.execute({ id: current.id, maxBytes: 256 }, signal))
  assert.ok(page.pagination.cursor)
  const state = await storage.transaction(instanceId, tx => tx.get('main-state', 'main'))
  const next = { ...state, generation: state.generation + 1, mainSessionId: 'successor' }
  await storage.transaction(instanceId, tx => tx.replace('main-state', 'main', next))
  assert.equal(await prepareContextRecall(request), '')
  await assert.rejects(read.execute({ id: current.id, after: page.pagination.cursor }, signal), { code: 'MEMORY_DENIED' })
  const renewed = memoryToolsFor(memory, { ...reader, sessionId: next.mainSessionId, generation: next.generation })
  assert.match(await prepareContextRecall({ ...request, tools: renewed, sessionId: next.mainSessionId }), /绿色接口/u)
  await assert.rejects(renewed.find(tool => tool.name === 'read_memory').execute({ id: current.id, after: page.pagination.cursor }, signal),
    { code: 'MEMORY_CURSOR_STALE' })
  await memory.forget({ commandId: 'forget', id: latest.id, expectedRevision: 1 })
  assert.doesNotMatch(await prepareContextRecall({ ...request, tools: renewed, sessionId: next.mainSessionId }), /绿色接口/u)
})

test('native requests see only the current Main memories and shared facts, with fresh lookup after forgetting', { timeout: 20000 }, async t => {
  const calls = []
  const { engine, memory, sessions } = await fixture(t, function* (options) {
    const system = options.system ?? options.messages.filter(message => message.role === 'system')
      .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
    const messages = JSON.stringify(options.messages.filter(message => message.role !== 'system'))
    calls.push({ system, messages })
    yield* textResponse('Received.')
  })
  const main = await engine.openMain(home)
  const { conversationId } = await engine.createMainConversation(home)
  await memory.save({ commandId: 'first', scope: { kind: 'main' }, text: 'Blue widget private alpha' })
  await memory.save({ commandId: 'second', scope: { kind: 'main', conversationId }, text: 'Blue widget private beta' })
  const named = await memory.save({ commandId: 'named', scope: { kind: 'shared', main: true, conversationIds: [conversationId], workItemIds: [] },
    text: 'Blue widget named recipients' })
  const additional = await engine.createMainConversation(home)
  assert.deepEqual(await memory.sideSearch({ kind: 'main', conversationId: additional.conversationId }, 'recipients'), [])
  const shared = await memory.projectIndex.dispatch('project-index-save', { instanceId, commandId: 'preference',
    scope: { kind: 'global' }, text: 'Blue widget global preference' })
  await engine.sendMainMessage({ instanceId, commandId: 'ask-default', text: 'Review the blue widget.' })
  assert.match(calls.at(-1).system, /private alpha/u)
  assert.match(calls.at(-1).system, /global preference/u)
  assert.match(calls.at(-1).system, /named recipients/u)
  assert.doesNotMatch(calls.at(-1).system, /private beta/u)
  assert.doesNotMatch(calls.at(-1).messages, /private alpha|private beta|global preference|named recipients/u)
  await engine.sendMainMessage({ instanceId, conversationId, commandId: 'ask-other', text: 'Review the blue widget.' })
  assert.match(calls.at(-1).system, /private beta/u)
  assert.match(calls.at(-1).system, /global preference/u)
  assert.match(calls.at(-1).system, /named recipients/u)
  assert.doesNotMatch(calls.at(-1).system, /private alpha/u)
  assert.doesNotMatch(calls.at(-1).messages, /private alpha|private beta|global preference|named recipients/u)
  await memory.share({ commandId: 'narrow', id: named.id, expectedRevision: 1, main: true, workItemIds: [] })
  await assert.rejects(memory.sideRead({ kind: 'main', conversationId }, named.id), { code: 'NOT_FOUND' })
  await memory.projectIndex.dispatch('project-index-forget', { instanceId, commandId: 'withdraw', id: shared.id, expectedRevision: 1 })
  await engine.sendMainMessage({ instanceId, commandId: 'ask-again', text: 'Check the blue widget again.' })
  assert.match(calls.at(-1).system, /private alpha/u)
  assert.doesNotMatch(calls.at(-1).system, /global preference|private beta/u)
  assert.doesNotMatch(calls.at(-1).messages, /private alpha|private beta|global preference|named recipients/u)
  const events = await sessions.readSessionEvents(main.mainSessionId)
  assert.doesNotMatch(JSON.stringify(events.filter(event => event.type === 'user/message')), /private alpha|global preference/u)
})

test('a native Worker follows the recalled reference to the original source evidence', { timeout: 20000 }, async t => {
  const calls = []
  let eventId
  const { engine } = await fixture(t, function* (options) {
    if (options.model === 'router') { yield* routerResponse(options); return }
    const body = JSON.stringify([options.system, options.messages])
    calls.push(body)
    if (calls.length === 1) {
      yield* toolResponse('read_context', { kind: 'source-event', id: eventId, threadId: '', objectId: '', after: '', maxBytes: '4096' })
    } else yield* textResponse('Read the note.')
  }, { ...source, sourceInstanceId: 'desktop', allowedThreadIds: ['root', 'notes'], versionOrder: 'sequence' })
  const receive = (threadId, text) => engine.receiveSource({ commandId: `receive-${threadId}`, threadId, objectId: `message-${threadId}`,
    type: 'created', version: '1', text, authorId: source.actorId, authorKind: 'human', addressing: 'direct' })
  const root = await receive('root', 'Check the blue widget.')
  const { ticketId } = await engine.acceptSource({ commandId: 'accept', threadId: 'root', objectId: 'message-root', expectedEventId: root.eventId })
  eventId = (await receive('notes', 'Blue widget recovered detail ' + 'x'.repeat(400) + ' original ending')).eventId
  await engine.addThreadSubscription({ commandId: 'subscribe', ticketId, threadId: 'notes', mode: 'context', reason: 'Review related notes.' })
  for (let index = 0; index < 6; index++) await engine.effects.drain()
  assert.match(calls[0], /recovered detail/u)
  assert.doesNotMatch(calls[0], /original ending/u)
  assert.match(calls[1], /original ending/u)
})

test('only the scoped lookup tools need live reauthorization instead of generic spill copies', () => {
  for (const name of ['read_memory', 'search_memory', 'query_project_index', 'read_project_index', 'read_context', 'read_project_index_2']) {
    assert.equal(isRecallTool(name), true)
  }
  for (const name of ['read_context_evidence', 'read_file', 'report_ready', undefined]) assert.equal(isRecallTool(name), false)
})
