import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, NativeSessions } from '../dist/index.js'
import { bindRecall, isRecallTool, prepareContextRecall } from '../dist/context-recall.js'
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

async function recordedFixture(t) {
  const calls = []
  const setup = await fixture(t, function* (options) {
    const system = options.system ?? options.messages.filter(message => message.role === 'system')
      .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
    const messages = JSON.stringify(options.messages.filter(message => message.role !== 'system'))
    calls.push({ model: options.model, system, messages, input: JSON.stringify([options.system, options.messages, options.tools]) })
    yield* textResponse('Received.')
  })
  return { ...setup, calls }
}

test('Main receives the best eight local memory and index references in one normal request', { timeout: 20000 }, async t => {
  const { engine, memory, calls } = await recordedFixture(t)
  await engine.openMain(home)
  const expected = []
  for (let i = 0; i < 4; i++) {
    const note = await memory.save({ commandId: `note-${i}`, scope: { kind: 'main' }, text: `Blue widget note ${i}` })
    const fact = await memory.projectIndex.dispatch('project-index-save', { instanceId, commandId: `fact-${i}`,
      scope: { kind: 'global' }, text: `Blue widget convention ${i}` })
    expected.push(note.id, fact.id)
  }
  const weak = await memory.projectIndex.dispatch('project-index-save', { instanceId, commandId: 'weak',
    scope: { kind: 'global' }, text: 'Blue overflow' })
  await engine.sendMainMessage({ instanceId, commandId: 'review', text: 'Review the blue widget.' })
  assert.deepEqual(calls.map(call => call.model), ['main'])
  const [call] = calls
  assert.match(call.messages, /Review the blue widget/u)
  const ids = call.system.split('\n').filter(line => /"tool":"read_(?:memory|project_index)"/u.test(line))
    .map(line => JSON.parse(line).id)
  assert.deepEqual(ids.sort(), expected.sort())
  assert.ok(!call.input.includes(weak.id))
  assert.doesNotMatch(call.input, /Blue overflow/u)
  assert.doesNotMatch(call.messages, /Blue widget note|Blue widget convention/u)
})

test('Router recalls only current project grants in its normal requests, including after withdrawal', { timeout: 20000 }, async t => {
  const { storage, engine, memory, sessions, calls } = await recordedFixture(t)
  const { mainId, mainSessionId, routerSessionId } = await engine.openMain(home)
  const reader = { role: 'router', sessionId: 'router-physical', routerSessionId, generation: 1, workBriefId: 'brief' }
  const workspace = { instanceId, workspaceId: 'workspace-team', projectId: 'project-api', environmentId: 'env-api' }
  const other = 'project-web'
  await storage.transaction(instanceId, async tx => {
    await tx.insert('workspace-registry', workspace.workspaceId, { id: workspace.workspaceId, revision: 1, projectIds: [workspace.projectId, other] })
    await tx.insert('workspace-registry', workspace.projectId, { id: workspace.projectId, revision: 1, environmentIds: [workspace.environmentId] })
    await tx.insert('workspace-registry', other, { id: other, revision: 1, environmentIds: ['env-web'] })
    await tx.insert('work-router-state', routerSessionId, { routerSessionId, sessionId: reader.sessionId, generation: reader.generation })
    await tx.insert('work-brief', reader.workBriefId, { id: reader.workBriefId, instanceId, mainId, mainSessionId, routerSessionId, workspace })
  })
  const save = (commandId, scope, text) => memory.projectIndex.dispatch('project-index-save', { instanceId, commandId, scope, text })
  const personal = await save('personal', { kind: 'global' }, 'Blue widget personal preference')
  await save('own', { kind: 'project', projectId: workspace.projectId }, 'Blue widget local contract')
  const hidden = await save('hidden', { kind: 'project', projectId: other }, 'Blue widget private layout')
  const shared = await save('shared', { kind: 'project', projectId: other }, 'Blue widget shared layout')
  const share = (commandId, expectedRevision, projectIds) => memory.projectIndex.dispatch('project-index-share',
    { instanceId, commandId, id: shared.id, expectedRevision, projectIds })
  const request = { role: reader.role, sessionId: reader.sessionId, text: 'Plan the blue widget.', tools: memoryToolsFor(memory, reader) }
  await share('grant', 1, [workspace.projectId])
  await sessions.run(request)
  assert.deepEqual(calls.map(call => call.model), ['router'])
  assert.match(calls[0].system, /shared layout/u)
  assert.ok(calls[0].system.includes(shared.id))
  await share('withdraw', 2, [])
  await sessions.run(request)
  assert.deepEqual(calls.map(call => call.model), ['router', 'router'])
  for (const call of calls) {
    assert.match(call.messages, /Plan the blue widget/u)
    assert.match(call.system, /local contract/u)
    assert.doesNotMatch(call.input, /private layout|personal preference/u)
    assert.ok(!call.input.includes(hidden.id) && !call.input.includes(personal.id))
  }
  assert.doesNotMatch(calls[1].input, /shared layout/u)
  assert.ok(!calls[1].input.includes(shared.id))
})

test('native requests see only the current Main memories and shared facts, with fresh lookup after forgetting', { timeout: 20000 }, async t => {
  const { engine, memory, sessions, calls } = await recordedFixture(t)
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
  await memory.share({ commandId: 'narrow', id: named.id, expectedRevision: 1, main: false, workItemIds: [] })
  await assert.rejects(memory.sideRead({ kind: 'main', conversationId }, named.id), { code: 'NOT_FOUND' })
  await engine.sendMainMessage({ instanceId, conversationId, commandId: 'ask-narrowed', text: 'Check the blue widget again.' })
  const narrowed = calls.at(-1).system
  assert.match(narrowed, /private beta/u)
  assert.doesNotMatch(narrowed, /named recipients|private alpha/u)
  assert.ok(!narrowed.includes(named.id))
  await memory.projectIndex.dispatch('project-index-forget', { instanceId, commandId: 'withdraw', id: shared.id, expectedRevision: 1 })
  await engine.sendMainMessage({ instanceId, commandId: 'ask-again', text: 'Check the blue widget again.' })
  assert.deepEqual(calls.map(call => call.model), ['main', 'main', 'main', 'main'])
  const forgotten = calls.at(-1).system
  assert.ok(!forgotten.includes(shared.id))
  assert.match(forgotten, /private alpha/u)
  assert.doesNotMatch(forgotten, /global preference|private beta|named recipients/u)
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
    calls.push({ model: options.model, body })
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
  assert.deepEqual(calls.map(call => call.model), ['worker', 'worker'])
  assert.match(calls[0].body, /recovered detail/u)
  assert.doesNotMatch(calls[0].body, /original ending/u)
  assert.match(calls[1].body, /original ending/u)
})

test('only the scoped lookup tools need live reauthorization instead of generic spill copies', () => {
  for (const name of ['read_memory', 'search_memory', 'query_project_index', 'read_project_index', 'read_context', 'read_project_index_2']) {
    assert.equal(isRecallTool(name), true)
  }
  for (const name of ['read_context_evidence', 'read_file', 'report_ready', undefined]) assert.equal(isRecallTool(name), false)
})

test('Main merges confirmed bilingual facts across readers and checks the source again on every read', async t => {
  const { engine, memory, calls } = await recordedFixture(t)
  const main = await engine.openMain(home)
  const { conversationId } = await engine.createMainConversation(home)
  const reader = { role: 'main', sessionId: main.mainSessionId, generation: main.generation }
  const tools = memoryToolsFor(memory, reader)
  const run = (name, args) => tools.find(tool => tool.name === name).execute(args, new AbortController().signal).then(JSON.parse)
  const text = 'Blue widget 接口约定 ' + 'field '.repeat(60)
  const publish = commandId => memory.projectIndex.dispatch('project-index-save', { instanceId, commandId,
    scope: { kind: 'global' }, text })
  const fact = await publish('fact')
  const independent = await publish('independent')
  const proposal = await run('propose_memory', { text, reason: 'Reviewed contract', factId: fact.id, factRevision: fact.revision })
  const saved = await memory.decide({ commandId: 'approve', proposalId: proposal.id, approve: true })
  const [match] = await run('search_memory', { query: '接口约定' })
  assert.equal(match.id, saved.entryId)
  assert.deepEqual(match.fact, { id: fact.id, revision: fact.revision })
  const first = await run('read_memory', { id: match.id, maxBytes: 256 })
  assert.ok(first.pagination.cursor)
  assert.equal((await run('query_project_index', { query: '完全无关' })).items.length, 0)
  assert.equal(await prepareContextRecall({ ...reader, tools, text: '完全无关' }), '')
  const browse = await run('query_project_index', { source: 'main', scope: 'global', limit: 1 })
  assert.ok(browse.cursor)
  assert.deepEqual((await run('query_project_index', { source: 'work' })).items, [])
  await assert.rejects(run('query_project_index', { source: 'invalid' }), { code: 'INVALID_INPUT' })
  await assert.rejects(run('query_project_index', { after: browse.cursor }), { code: 'CONTEXT_CURSOR_STALE' })
  assert.equal(calls.length, 0)

  const ask = async (commandId, target = {}) => {
    await engine.sendMainMessage({ instanceId, commandId, ...target, text: 'Review blue widget 接口约定' })
    const lines = calls.at(-1).system.split('\n').filter(line => /"tool":"read_(?:memory|project_index)"/u.test(line))
    assert.ok(estimateContextTokens(lines.join('\n')) <= 1024)
    return lines.map(line => JSON.parse(line).id).sort()
  }
  const expected = [fact.id, independent.id].sort()
  assert.deepEqual(await ask('first'), expected)
  assert.deepEqual(await ask('second', { conversationId }), expected)
  await memory.projectIndex.dispatch('project-index-forget', { instanceId, commandId: 'withdraw', id: fact.id, expectedRevision: 1 })
  await assert.rejects(run('read_memory', { id: match.id, after: first.pagination.cursor }), { code: 'NOT_FOUND' })
  await assert.rejects(run('read_project_index', { id: fact.id }), { code: 'NOT_FOUND' })
  assert.equal((await run('read_project_index', { id: independent.id })).text, text.trim())
  assert.deepEqual(await ask('after-withdrawal'), [independent.id])
  assert.deepEqual(calls.map(call => call.model), ['main', 'main', 'main'])
})

test('recall deduplicates only candidates with the same verified source identity and version', async () => {
  const owner = { role: 'main', sessionId: 'session' }
  const candidate = (id, score, source, revision) => ({
    id, score, snippet: 'Blue widget source', fact: { id: source, revision },
  })
  const bind = (name, matches) => bindRecall({ name, execute: async () => '' }, owner, async () => matches)
  const tools = [
    bind('read_memory', [candidate('memory-a', 2, 'fact-1', 3)]),
    bind('read_project_index', [
      candidate('fact-a', 4, 'fact-1', 3),
      candidate('fact-b', 3, 'fact-1', 4),
      candidate('fact-c', 2, 'fact-2', 3),
      { id: 'fact-d', score: 1, snippet: 'Blue widget source' },
    ]),
  ]
  const section = await prepareContextRecall({ ...owner, tools, text: 'blue widget' })
  const refs = section.split('\n').slice(1).map(line => JSON.parse(line))
  assert.deepEqual(refs.map(ref => ref.id), ['fact-a', 'fact-b', 'fact-c', 'fact-d'])
  assert.ok(refs.every(ref => !Object.hasOwn(ref, 'fact')))
})
