import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as core from '../dist/index.js'
import { ContextReader } from '../dist/context.js'
import { ContextEvidence } from '../dist/context-evidence.js'
import { prepareContextRecall } from '../dist/context-recall.js'
import { SourceEvents } from '../dist/source-events.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'

async function directFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-context-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  return { engine, storage }
}

test('context cards paginate by UTF-8 bytes and reconstruct the full original request', async t => {
  const { engine } = await directFixture(t)
  const text = `${'a'.repeat(700)}🧭${'b'.repeat(700)}`
  const receipt = await engine.submit({ commandId: 'long-context', eventId: 'long-context-message', text })
  const pages = []
  let after
  for (let index = 0; index < 20; index++) {
    const card = await engine.readContext({ ticketId: receipt.ticketId, ref: { kind: 'trigger', ticketId: receipt.ticketId }, maxBytes: 512, ...(after ? { after } : {}) })
    pages.push(card.text)
    assert.ok(Buffer.byteLength(card.text) <= 512)
    assert.equal(card.pagination.totalBytes, Buffer.byteLength(text))
    if (!card.pagination.cursor) { assert.equal(card.pagination.truncated, false); break }
    assert.equal(card.pagination.truncated, true)
    after = card.pagination.cursor
  }
  assert.equal(pages.join(''), text)
  const first = await engine.readContext({ ticketId: receipt.ticketId, ref: { kind: 'trigger', ticketId: receipt.ticketId }, maxBytes: 512 })
  assert.equal(first.title, 'Original request')
  assert.ok(Buffer.byteLength(first.summary) <= 240)
  assert.ok(first.next.some(ref => ref.kind === 'ticket'))
  await assert.rejects(engine.readContext({ ticketId: receipt.ticketId, ref: { kind: 'trigger', ticketId: receipt.ticketId }, after: '999999' }), { code: 'INVALID_INPUT' })
})

test('context evidence survives a fresh binding, UTF-8 storage boundaries and repeated writes', async t => {
  const { storage } = await directFixture(t)
  const scope = { role: 'worker', sessionId: 'worker-1', ticketId: 'work-1', generation: 'active' }
  const source = 'read_file'
  const authorize = (tx, owner, tool) => tx.instanceId === 'private' && owner.generation === 'active' && tool === source
  const bound = new ContextEvidence(storage, 'private').bind(scope, authorize)
  assert.equal(await bound.hasReferences(), false)
  const original = '墨'.repeat(80) + 'a'.repeat(49151 - 240) + '🧭' + '\u0000\n结果'.repeat(15000)
  const [ref, retry] = await Promise.all([bound.store(original, source), bound.store(original, source)])
  assert.deepEqual(ref, retry)
  assert.equal(ref.truncated, true)
  assert.equal(ref.totalBytes, Buffer.byteLength(original))
  assert.ok(Buffer.byteLength(ref.summary) <= 240)
  assert.ok(ref.summary.endsWith('…'))
  const resumed = new ContextEvidence(storage, 'private').bind(scope, authorize)
  assert.equal(await resumed.hasReferences(), true)
  let after
  const pages = []
  for (let index = 0; index < 20; index++) {
    const { text, pagination } = await resumed.read({ id: ref.id, after, maxBytes: 16384 })
    assert.equal(pagination.returnedBytes, Buffer.byteLength(text))
    assert.ok(pagination.returnedBytes > 0 && pagination.returnedBytes <= 16384)
    assert.equal(pagination.totalBytes, ref.totalBytes)
    pages.push(text)
    if (!pagination.truncated) break
    assert.ok(pagination.cursor && after !== pagination.cursor)
    after = pagination.cursor
  }
  assert.equal(pages.join(''), original)
  await assert.rejects(resumed.read({ id: ref.id, after: `1:${ref.id}` }), { code: 'INVALID_INPUT' })
  await assert.rejects(resumed.read({ id: ref.id, after: '12' }), { code: 'CONTEXT_CURSOR_STALE' })
  await assert.rejects(resumed.read({ id: ref.id, maxBytes: 16385 }), { code: 'INVALID_INPUT' })
})

test('a reference or cursor cannot transfer authority or outlive a revoked grant', async t => {
  const { storage } = await directFixture(t)
  const evidence = new ContextEvidence(storage, 'private')
  const scope = { role: 'worker', sessionId: 'worker-1', ticketId: 'ticket-1', generation: 1 }
  let granted = true
  const owner = evidence.bind(scope, (_tx, _scope, source) => granted && source === 'read_file')
  const ref = await owner.store('Before and after read permission changes.', 'read_file')
  const next = await owner.store('Another independent result.', 'read_file')
  const signal = new AbortController().signal
  const first = JSON.parse(await owner.tool.execute({ id: ref.id, after: '', maxBytes: '6' }, signal))
  assert.equal(first.text, 'Before')
  const after = first.pagination.cursor
  assert.ok(after)
  await assert.rejects(owner.read({ id: next.id, after }), { code: 'CONTEXT_CURSOR_STALE' })
  for (const change of [{ role: 'router' }, { sessionId: 'other' }, { ticketId: 'ticket-2' }, { generation: 2 }]) {
    const other = evidence.bind({ ...scope, ...change }, () => true)
    await assert.rejects(other.read({ id: ref.id, after }), { code: 'SOURCE_NOT_AUTHORIZED' })
  }
  const otherInstance = new ContextEvidence(storage, 'other').bind(scope, () => true)
  await assert.rejects(otherInstance.read({ id: ref.id }), { code: 'SOURCE_NOT_AUTHORIZED' })
  granted = false
  await assert.rejects(owner.tool.execute({ id: ref.id, after, maxBytes: '6' }, signal), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(owner.store('Before and after read permission changes.', 'read_file'), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('a Worker reads the original request and the public cards expose report, question and delivery evidence', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-context-runtime-'))
  let native, storage, sessions, engine
  t.after(async () => {
    await engine?.effects.stop(); await sessions?.close(); await native?.fiber.dispose(); await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const workerToolResults = []
  const toolsSeen = []
  native = await nativeContext(directory, async function* (options) {
    const user = options.messages.filter(message => message.role === 'user').at(-1)
    const text = user.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const completed = options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
    if (options.model === 'worker') {
      toolsSeen.push(options.tools.map(tool => tool.name))
      const toolResults = options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool')
      for (const result of toolResults) workerToolResults.push(result.content.map(block => block.text ?? '').join(''))
      if (text === 'Use the full request.' && completed === 0) {
        yield* toolResponse('read_context', { kind: 'trigger', id: '', threadId: '', objectId: '', after: '', maxBytes: '16384' })
      } else if (text === 'Use the full request.' && completed === 1) {
        yield* toolResponse('ask_human', { question: 'Which option should be used?', options: 'Blue\nGreen' })
      } else if (text === 'Use the blue option.' && completed === 0) {
        yield* toolResponse('report_ready', { result: 'The full request was used.', evidence: 'Read the original trigger text through read_context.' })
      } else yield* textResponse('Recorded.')
      return
    }
    const tool = options.tools[completed]
    if (!tool) { yield* textResponse('Router complete.'); return }
    if (tool.name.startsWith('deliver_result')) {
      const ready = JSON.parse(text.slice('Ready report:'.length))
      yield* toolResponse(tool.name, { reportId: ready.id }, `router-${completed}`)
    } else yield* toolResponse(tool.name, {}, `router-${completed}`)
  })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = new core.NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] }, {}, sessions)
  const receipt = await engine.submit({ commandId: 'context-runtime', eventId: 'context-runtime-message', text: 'Use the full request.' })
  for (let index = 0; index < 6; index++) await engine.effects.drain()
  const waiting = await engine.conversation(receipt.ticketId)
  assert.equal(waiting.status, 'waiting-human')
  assert.ok(workerToolResults.some(result => result.includes('"title":"Original request"') && result.includes('Use the full request.')))
  assert.ok(toolsSeen.some(tools => tools.includes('read_context')))

  const attentionCard = await engine.readContext({ ticketId: receipt.ticketId, ref: { kind: 'attention', ticketId: receipt.ticketId } })
  assert.equal(attentionCard.facts.status, 'waiting')
  assert.match(attentionCard.text, /Which option/u)
  const attentionDelivery = (await engine.getTicketDeliveries(receipt.ticketId)).find(delivery => delivery.purpose === 'attention')
  const deliveryCard = await engine.readContext({ ticketId: receipt.ticketId, ref: { kind: 'delivery', ticketId: receipt.ticketId, id: attentionDelivery.id } })
  assert.equal(deliveryCard.facts.state, 'sent')
  assert.match(deliveryCard.text, /Which option/u)

  await engine.answerAttention({ commandId: 'context-answer', attentionId: waiting.attention.id, text: 'Use the blue option.' })
  for (let index = 0; index < 6; index++) await engine.effects.drain()
  const report = (await engine.conversation(receipt.ticketId)).reports[0]
  const reportCard = await engine.readContext({ ticketId: receipt.ticketId, ref: { kind: 'report', ticketId: receipt.ticketId, id: report.id } })
  assert.match(reportCard.text, /The full request was used/u)
  assert.equal(reportCard.facts.assignmentId, report.assignmentId)
})

test('context reads stay inside the Ticket’s reachable source threads', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-context-scope-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const source = { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'], allowedThreadIds: ['room-a', 'room-b'], versionOrder: 'sequence' }
  const scoped = new core.Engine(storage, 'private', source)
  const a = await scoped.receiveSource({ commandId: 'a-event', threadId: 'room-a', objectId: 'a-1', type: 'created', version: '1', text: 'Room A request.', authorId: 'user', authorKind: 'human', addressing: 'direct' })
  const ticketA = (await scoped.acceptSource({ commandId: 'a-accept', threadId: 'room-a', objectId: 'a-1', expectedEventId: a.eventId })).ticketId
  const b = await scoped.receiveSource({ commandId: 'b-event', threadId: 'room-b', objectId: 'b-1', type: 'created', version: '1', text: 'Room B request.', authorId: 'user', authorKind: 'human', addressing: 'direct' })
  await scoped.acceptSource({ commandId: 'b-accept', threadId: 'room-b', objectId: 'b-1', expectedEventId: b.eventId })
  await assert.rejects(scoped.readContext({ ticketId: ticketA, ref: { kind: 'source-event', ticketId: ticketA, id: b.eventId } }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(scoped.readContext({ ticketId: ticketA, ref: { kind: 'source-thread', ticketId: ticketA, threadId: 'room-b' } }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const own = await scoped.readContext({ ticketId: ticketA, ref: { kind: 'source-thread', ticketId: ticketA, threadId: 'room-a' } })
  assert.match(own.text, /Room A request/u)
  const beforeSubscriptions = (await scoped.getTicketDirection(ticketA)).subscriptions.length
  const candidates = await scoped.findContextCandidates(ticketA, 'room a request build', 10)
  assert.ok(candidates.length >= 1)
  assert.ok(candidates.every(candidate => candidate.ref.threadId === 'room-a'))
  assert.equal((await scoped.getTicketDirection(ticketA)).subscriptions.length, beforeSubscriptions, 'similarity never creates a subscription')
})

test('Worker recall follows current source versions, live subscriptions and the running assignment on every page', async t => {
  const { storage } = await directFixture(t)
  const source = { sourceInstanceId: 'team', actorId: 'user', allowedActorIds: ['user'], allowedThreadIds: ['root', 'notes'], versionOrder: 'sequence' }
  const engine = new core.Engine(storage, 'private', source)
  const receive = (commandId, text, version, threadId = 'notes') => engine.receiveSource({ commandId, threadId,
    objectId: threadId, type: version === '1' ? 'created' : 'edited', version, text, authorId: 'user', authorKind: 'human', addressing: 'direct' })
  const start = await receive('start', 'Investigate route handling', '1', 'root')
  const { ticketId } = await engine.acceptSource({ commandId: 'accept', threadId: 'root', objectId: 'root', expectedEventId: start.eventId })
  const original = await receive('note', 'Blue contract retired', '1')
  const text = 'Blue contract changed ' + '证据🧭'.repeat(150) + ' evidence tail'
  const event = await receive('edit', text, '2')
  const foreign = new core.Engine(storage, 'private', { ...source, sourceInstanceId: 'foreign' })
  await foreign.receiveSource({ commandId: 'other', threadId: 'notes', objectId: 'private', type: 'created', version: '1',
    text: 'Blue contract foreign', authorId: 'user', authorKind: 'human', addressing: 'direct' })
  const subscription = { ticketId, threadId: 'notes', reason: 'Read contract notes' }
  await engine.addThreadSubscription({ ...subscription, commandId: 'add', mode: 'context' })
  const candidates = await engine.findContextCandidates(ticketId, 'blue contract')
  assert.deepEqual(candidates.map(candidate => candidate.ref.id), [event.eventId])
  assert.ok(Buffer.byteLength(candidates[0].snippet) <= 240)
  let granted = true
  const reader = new ContextReader(storage, 'private', new SourceEvents(storage, 'private', source), undefined, undefined, async () => granted)
  const assignment = { id: 'assignment', ticketId, generation: 'current', sessionId: 'worker-context', state: 'running' }
  await storage.transaction('private', tx => tx.insert('assignment', ticketId, assignment))
  const tool = reader.bindWorkerTool({ name: 'read_context', parameters: {}, description: 'Read current evidence',
    execute: async ({ id, after }) => JSON.stringify(await reader.read({ ticketId, ref: { ticketId, id, kind: 'source-event' }, after, maxBytes: 256 })) },
  { ticketId, assignmentId: assignment.id, sessionId: assignment.sessionId, generation: assignment.generation })
  const recall = () => prepareContextRecall({ role: 'worker', sessionId: assignment.sessionId, tools: [tool], text: 'blue contract' })
  const prompt = await recall()
  assert.match(prompt, /Blue contract changed/u)
  assert.doesNotMatch(prompt, /retired|foreign|evidence tail/u)
  const ref = JSON.parse(prompt.split('\n')[1])
  assert.equal(ref.tool, 'read_context')
  assert.equal(ref.id, event.eventId)
  const read = async (id, after) => JSON.parse(await tool.execute({ id, kind: ref.kind, after }, new AbortController().signal))
  await assert.rejects(read(original.eventId), { code: 'SOURCE_NOT_CURRENT' })
  const first = await read(ref.id)
  let full = first.text
  let cursor = first.pagination.cursor
  assert.ok(cursor)
  while (cursor) {
    const page = await read(ref.id, cursor)
    full += page.text
    cursor = page.pagination.cursor
  }
  assert.equal(full, text)
  granted = false
  assert.equal(await recall(), '')
  await assert.rejects(read(ref.id, first.pagination.cursor), { code: 'SOURCE_NOT_AUTHORIZED' })
  granted = true
  await engine.removeThreadSubscription({ ...subscription, commandId: 'remove' })
  assert.equal(await recall(), '')
  await assert.rejects(read(ref.id), { code: 'SOURCE_NOT_AUTHORIZED' })
  await storage.transaction('private', tx => tx.replace('assignment', ticketId, { ...assignment, generation: 'successor' }))
  await assert.rejects(read(start.eventId), { code: 'MEMORY_DENIED' })
  assert.equal(await prepareContextRecall({ role: 'worker', sessionId: assignment.sessionId, tools: [tool], text: 'route handling' }), '')
})
