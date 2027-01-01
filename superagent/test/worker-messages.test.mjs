import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { reviewSources } from './preparation-review-sources.mjs'
import { SqliteStorage } from '../dist/storage.js'

const [{ workerMessageTools }, { recordWorkCheckpoint }] = await reviewSources('worker-messages', 'work-checkpoints')
const instanceId = 'collaboration'
const source = { kind: 'desktop', sourceInstanceId: 'product-desktop', actorId: 'alice' }
const brief = { id: 'brief', instanceId, sourceEventId: 'main-work-source:brief', mainId: 'main',
  authorization: { kind: 'authorized-main-actor', sourceInstanceId: source.sourceInstanceId, actorId: source.actorId } }

async function setup(t) {
  const database = fileURLToPath(new URL('../dist/' + randomUUID() + '.sqlite', import.meta.url))
  let storage = await SqliteStorage.open(database)
  t.after(async () => {
    await storage.close()
    await rm(database, { force: true })
  })
  const tx = operation => storage.transaction(instanceId, operation)
  const assignments = new Map()
  const denied = new Set()
  await tx(async db => {
    await db.insert('work-brief', brief.id, brief)
    await db.insert('work-split', brief.id, { workBriefId: brief.id, sourceEventId: brief.sourceEventId,
      fingerprint: 'accepted', itemIds: ['item-a', 'item-b'] })
    for (const id of ['a', 'b']) {
      const item = { workBriefId: brief.id, workItemId: 'item-' + id, ticketId: id }
      const triggerId = 'trigger-' + id
      const mandateId = 'mandate-' + id
      const decisionId = 'decision-' + id
      const assignment = { id: 'assignment-' + id, ticketId: id, generation: 'generation-' + id,
        state: 'running', sessionId: 'worker-' + id, createdAt: 1 }
      assignments.set(id, assignment)
      await db.insert('trigger', triggerId, { id: triggerId, instanceId, eventId: brief.sourceEventId, source, text: 'Review contract' })
      await db.insert('decision', decisionId, { id: decisionId, instanceId, triggerId, outcome: 'accept' })
      await db.insert('mandate', mandateId, { id: mandateId, instanceId, decisionId, scope: 'contract' })
      await db.insert('ticket', id, { id, instanceId, triggerId, mandateId, directionVersion: 1, state: 'open' })
      await db.insert('assignment', id, assignment)
      await db.insert('intent', id, { instanceId, ticketId: id, state: 'running', reason: 'worker-running' })
      await db.insert('work-item', item.workItemId, { id: item.workItemId, workBriefId: brief.id, sourceEventId: brief.sourceEventId, goal: 'Review' })
      await db.insert('work-ticket', id, item)
      await db.insert('work-item-ticket', item.workItemId, item)
      await db.insert('work-receipt', item.workItemId, { ...item, status: 'accepted' })
      await recordWorkCheckpoint(db, { ticketId: id, stage: 'progress', evidence: ['contract-v1'] })
    }
  })
  const worker = id => {
    const tools = workerMessageTools(storage, instanceId, { assignment: assignments.get(id), directionVersion: 1,
      mandateId: 'mandate-' + id, async validate(_tx, _source, assignment) {
        if (denied.has(assignment.ticketId)) throw new Error('Authorization revoked')
      } })
    const run = (name, args) => tools.find(tool => tool.name === name).execute(args, new AbortController().signal).then(JSON.parse)
    return { read: messageId => run('read_work_messages', messageId ? { id: messageId } : {}),
      send: args => run('send_work_message', { ticketId: id === 'a' ? 'b' : 'a', kind: 'information_request', text: 'Share the API contract', ...args }) }
  }
  return { tx, worker, denied, async reopen() { await storage.close(); storage = await SqliteStorage.open(database) } }
}

test('a retry, offline read and refusal keep one delivery per identity and two existing Tickets', async t => {
  const { tx, worker, reopen, denied } = await setup(t)
  const request = { commandId: 'contract' }
  const [first, retry] = await Promise.all([worker('a').send(request), worker('a').send(request)])
  assert.deepEqual(first, retry)
  await assert.rejects(worker('a').send({ ...request, text: 'Changed' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(worker('a').send({ ticketId: 'foreign', commandId: 'foreign' }), { code: 'WORK_MESSAGE_DENIED' })
  await reopen()
  const b = worker('b')
  const a = worker('a')
  assert.deepEqual((await b.read()).inbox, [{ id: first.id, ticketId: 'a', kind: 'information_request', received: false }])
  const received = await b.read(first.id)
  assert.equal(received.text, 'Share the API contract')
  assert.equal(received.from.directionVersion, 1)
  assert.equal(received.evidence.revision, 1)
  assert.equal((await b.read(first.id)).receivedAt, received.receivedAt)
  assert.equal((await b.read()).inbox[0].received, true)
  const refusal = await b.send({ commandId: 'decline', replyTo: first.id, declined: true, text: 'The draft is unavailable.' })
  const response = await a.read(refusal.id)
  assert.equal(response.replyTo, first.id)
  assert.equal(response.declined, true)
  await assert.rejects(a.send({ commandId: 'again', replyTo: response.id }), { code: 'WORK_MESSAGE_DENIED' })
  denied.add('a')
  await assert.rejects(b.read(first.id), /Authorization revoked/u)
  await assert.rejects(a.send(request), /Authorization revoked/u)
  assert.equal((await tx(db => db.list('ticket', 10))).length, 2)
  assert.deepEqual(await tx(db => db.list('effect', 10)), [])
})

test('messages cannot outlive an execution, direction or checkpoint and repeated negotiation has a ceiling', async t => {
  const { worker, tx } = await setup(t)
  const a = worker('a')
  const b = worker('b')
  const start = await a.send({ commandId: 'first', kind: 'review_request' })
  const opened = await b.read(start.id)
  let last = start
  for (const [index, kind] of ['interface_changed', 'conflict_detected', 'handoff'].entries()) {
    const sender = index % 2 ? a : b
    await sender.read(last.id)
    last = await sender.send({ commandId: kind, kind, replyTo: last.id })
  }
  await a.read(last.id)
  await assert.rejects(a.send({ commandId: 'limit', replyTo: last.id }), { code: 'WORK_MESSAGE_LIMIT' })
  for (const kind of ['artifact_available', 'dependency_ready']) await b.send({ kind, commandId: kind })
  await tx(async db => {
    const point = await db.get('work-checkpoint', opened.evidence.checkpointId)
    await db.replace('work-checkpoint', point.id, { ...point, invalidatedBy: 'withdrawn' })
  })
  await assert.rejects(b.read(start.id), { code: 'WORK_MESSAGE_DENIED' })
  await assert.rejects(a.read(last.id), { code: 'WORK_MESSAGE_DENIED' })
  assert.deepEqual((await a.read()).inbox.map(row => row.kind), ['artifact_available', 'dependency_ready'])
  await tx(async db => {
    const assignment = await db.get('assignment', 'b')
    await db.replace('assignment', 'b', { ...assignment, generation: 'replacement' })
  })
  assert.deepEqual((await a.read()).inbox, [])
  await assert.rejects(a.send({ commandId: 'first', kind: 'review_request' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(b.read(start.id))
  await tx(async db => {
    const ticket = await db.get('ticket', 'a')
    await db.replace('ticket', 'a', { ...ticket, directionVersion: 2 })
  })
  await assert.rejects(a.read(), { code: 'WORK_MESSAGE_DENIED' })
  assert.equal((await tx(db => db.list('ticket', 10))).length, 2)
})

test('two native Workers request and answer a contract through the original Main delegation', { timeout: 30000 }, async t => {
  const [{ Engine }, { NativeSessions }, { LocalEnvironment }] = await reviewSources('engine', 'native-sessions', 'local-environment')
  const { nativeContext, routerResponse, textResponse, toolResponse } = await import('../dev/native-mock.mjs')
  const { completedToolCount, lastUserText } = await import('./input-support.mjs')
  const persistence = await import('../dist/session-persistence.js')
  const directory = fileURLToPath(new URL('../dist/', import.meta.url))
  const statePath = fileURLToPath(new URL('../dist/' + randomUUID() + '.sqlite', import.meta.url))
  const sessionPath = fileURLToPath(new URL('../dist/' + randomUUID() + '.sqlite', import.meta.url))
  const storage = await SqliteStorage.open(statePath)
  const both = Promise.withResolvers()
  const sent = Promise.withResolvers()
  const replied = Promise.withResolvers()
  const done = Promise.withResolvers()
  const started = new Set()
  const results = new Map()
  const contract = 'The response includes an integer revision.'
  const notices = ['dependency_ready', 'interface_changed', 'conflict_detected', 'review_request', 'handoff']
  const request = { commandId: 'contract', kind: 'information_request', text: 'Which field identifies the version?' }
  const read = 'read_work_messages'
  const send = 'send_work_message'
  const timeout = setTimeout(() => done.reject(new Error('The two Worker turns did not finish exchanging the contract.')), 20000)
  async function* respond(options) {
    const step = completedToolCount(options)
    if (options.model === 'main') {
      if (!step && !lastUserText(options).startsWith('[Work update]')) {
        const items = ['Ask for the published API field.', 'Explain the published API field.'].map(goal => ({
          goal, constraints: 'Only share the reviewed contract.', acceptanceCriteria: 'Verify the version field.' }))
        yield* toolResponse('delegate_work', { items, constraints: 'Use only the accepted tickets.', acceptanceCriteria: 'Verify both sides.' })
      } else yield* textResponse('The two items are planned.')
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    try {
      const asking = lastUserText(options).includes('Goal:\nAsk for the published API field.')
      const key = asking ? 'ask' : 'answer'
      assert.ok(options.tools.some(tool => tool.name === read))
      assert.ok(options.tools.some(tool => tool.name === send))
      started.add(key)
      if (started.size === 2) both.resolve()
      await both.promise
      const reply = () => JSON.parse(options.messages.findLast(message => message.role === 'tool').content.map(block => block.text).join(''))
      if (asking) {
        if (step === 0) { yield* toolResponse(read, {}, 'peers'); return }
        if (step === 1) {
          const { peers } = reply()
          assert.equal(peers.length, 1)
          request.ticketId = peers[0]
          yield* toolResponse(send, request, 'ask')
          return
        }
        if (step === 2) { results.set('receipt', reply()); yield* toolResponse(send, request, 'retry'); return }
        if (step === 3) {
          assert.deepEqual(reply(), results.get('receipt'))
        }
        const notice = notices[step - 3]
        if (notice) {
          yield* toolResponse(send, { ...request, kind: notice, commandId: notice, text: contract }, notice)
          return
        }
        if (step === 3 + notices.length) {
          assert.ok(reply().id)
          sent.resolve()
          await replied.promise
          yield* toolResponse(read, { id: results.get('response').id }, 'read-response')
          return
        }
        const response = reply()
        assert.equal(response.text, contract)
        assert.equal(response.replyTo, results.get('receipt').id)
        assert.ok(response.evidence.revision > 0)
        done.resolve()
      } else {
        if (step === 0) { await sent.promise; yield* toolResponse(read, {}, 'inbox'); return }
        if (step === 1) {
          const { inbox } = reply()
          assert.deepEqual(inbox.map(row => row.kind), [request.kind, ...notices])
          assert.equal(new Set(inbox.map(row => row.id)).size, notices.length + 1)
          results.set('inbox', inbox)
          assert.equal(inbox[0].id, results.get('receipt').id)
          yield* toolResponse(read, { id: inbox.at(-1).id }, 'last-first')
          return
        }
        if (step >= 2 && step < notices.length + 2) {
          const index = notices.length + 1 - step
          const message = reply()
          assert.equal(message.kind, notices[index])
          assert.equal(message.text, contract)
          assert.ok(message.evidence.revision > 0)
          assert.equal(message.to.ticketId, request.ticketId)
          assert.ok(message.receivedAt >= message.createdAt)
          yield* toolResponse(read, { id: results.get('inbox')[index].id }, 'detail-' + index)
          return
        }
        if (step === notices.length + 2) {
          const message = reply()
          assert.equal(message.text, request.text)
          assert.equal(message.to.ticketId, request.ticketId)
          yield* toolResponse(send, { ticketId: message.from.ticketId, commandId: 'answer', replyTo: message.id,
            kind: 'artifact_available', text: contract }, 'reply')
          return
        }
        results.set('response', reply())
        replied.resolve()
      }
      yield* textResponse('Exchange completed.')
    } catch (error) { done.reject(error); throw error }
  }
  const env = await LocalEnvironment.open({ id: 'workspace', instanceId, root: directory,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const native = await nativeContext(directory, respond, { persistence, persistenceConfig: { databasePath: sessionPath } })
  const model = name => ({ provider: 'mock', model: name })
  const sessions = new NativeSessions(native, { main: model('main'), router: model('router'), worker: model('worker'), mainCwd: directory })
  const engine = new Engine(storage, instanceId, { ...source, allowedActorIds: ['alice'] }, { scanIntervalMs: 20, retryDelayMs: 20 }, sessions, [env])
  t.after(async () => {
    clearTimeout(timeout)
    both.resolve()
    sent.resolve()
    replied.resolve()
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
    await env.close()
    await storage.close()
    for (const file of [statePath, sessionPath]) await rm(file, { force: true })
  })
  await engine.openMain({ instanceId })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId, commandId: 'delegate', environmentId: env.config.id,
    text: 'Have two workers review the API version together.' })
  const plan = await engine.getMainConversation({ instanceId })
  assert.ok(plan.works.length > 0, 'Main must accept the delegation before the two Workers can exchange messages')
  await done.promise
  assert.equal((await engine.getMainConversation({ instanceId })).works.length, 2)
  assert.equal((await storage.transaction(instanceId, tx => tx.list('ticket', 10))).length, 2)
})
