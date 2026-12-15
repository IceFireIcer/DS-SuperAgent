import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import * as core from '../dist/index.js'
import { Engine } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import * as SqlitePersistence from '../dist/session-persistence.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, initialWorkReady, lastUserText, sourceConfig } from './input-support.mjs'

const execute = promisify(execFile)
const fixture = fileURLToPath(new URL('./fixtures/input-crash.mjs', import.meta.url))
const phases = [
  ['before-claim', 21],
  ['after-claim', 22],
  ['after-append', 23],
  ['flush-failure', 24],
  ['after-receipt', 25],
]

function respond(options) {
  if (options.model === 'router') return routerResponse(options)
  const text = lastUserText(options)
  if (completedToolCount(options)) return textResponse('Recorded.')
  if (text.includes('Follow-up change.') || text.includes('persisted follow-up') || text === 'Later change.') {
    return toolResponse('report_ready', { result: 'Recovered follow-up complete.', evidence: 'Inspected retained state and completed the request.' })
  }
  if (text === 'Initial request.') return toolResponse('report_ready', { result: 'Initial complete.', evidence: 'Completed the initial request.' })
  return textResponse('Continue.')
}

const messageText = event => event.data.content.filter(block => block.type === 'text').map(block => block.text).join('')

async function reopen(directory, databasePath, sessionDatabasePath, t, { takeover = false, responder = respond, now = () => Date.now() + 600000 } = {}) {
  const storage = await SqliteStorage.open(databasePath)
  if (!takeover) await storage.transaction('private', async transaction => {
    const key = JSON.stringify(['host-lease', 'private'])
    const lease = await transaction.get('host-lease', key)
    if (lease) await transaction.replace('host-lease', key, { ...lease, releasedAt: Date.now(), expiresAt: 0 })
  })
  const native = await nativeContext(directory, responder,
    { persistence: SqlitePersistence, persistenceConfig: { databasePath: sessionDatabasePath } })
  const sessions = new core.NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(storage, 'private', sourceConfig(), { now }, sessions, [], {}, {}, {}, {},
    { hostId: takeover ? 'input-successor' : 'input-crash', leaseMs: 60000, now })
  t.after(async () => { await engine.effects.stop(); await sessions.close(); await native.fiber.dispose(); await storage.close(); await rm(directory, { recursive: true, force: true }) })
  if (takeover) engine.effects.setPaused(true)
  await engine.acquireHost()
  return { engine, native }
}

async function crashAndReopen(t, phase, code, options) {
  const directory = await mkdtemp(join(tmpdir(), `ds-superagent-input-crash-${phase}-`))
  const databasePath = join(directory, 'state.sqlite')
  const sessionDatabasePath = join(directory, 'sessions.sqlite')
  const markerPath = join(directory, 'marker.txt')
  const crash = (stage, expected) => assert.rejects(execute(process.execPath,
    [fixture, databasePath, sessionDatabasePath, stage, markerPath, options?.scenario ?? ''], { timeout: 30000 }), error => {
    assert.equal(error.code, expected, `${stage}: ${error.stderr ?? ''}`)
    return true
  })
  if (options?.upgradeFixture) {
    await copyFile(join(options.upgradeFixture, 'state.sqlite'), databasePath)
    await copyFile(join(options.upgradeFixture, 'sessions.sqlite'), sessionDatabasePath)
  } else {
    await crash(phase, code)
    if (options?.retry) await crash(...options.retry)
  }
  const storage = await SqliteStorage.open(databasePath)
  const before = await storage.transaction('private', async transaction => {
    const inputs = (await transaction.scan('work-input', { limit: 10 })).items.map(item => item.value)
    const other = inputs.find(input => input.threadId === 'other')
    return { inputs, other: other && await transaction.get('assignment', other.ticketId) }
  }).finally(() => storage.close())
  return { ...await reopen(directory, databasePath, sessionDatabasePath, t, options), before }
}

test('restart without takeover finishes the initial report without repeating the request', { timeout: 40000 }, async t => {
  const workerTurns = []
  const { engine } = await crashAndReopen(t, 'after-initial-report', 30, { responder: options => {
    if (options.model === 'worker') workerTurns.push(lastUserText(options))
    return respond(options)
  } })
  const ticketId = (await engine.listTickets()).items[0].ticket.id
  const committed = (await engine.conversation(ticketId)).reports[0]
  engine.effects.start()
  await engine.effects.drain()
  const work = await engine.conversation(ticketId)
  assert.equal(work.stage, 'ready')
  assert.equal(work.assignments[0].state, 'ended')
  assert.deepEqual(work.reportHistory, [committed])
  assert.deepEqual(workerTurns, [])
})

test('a Host replacing an interrupted handback leaves the decision with the user', { timeout: 40000 }, async t => {
  const { engine, before } = await crashAndReopen(t, 'after-handback', 31, { takeover: true })
  const [input] = before.inputs
  assert.equal(input.delivery.outcome, 'handback')
  await engine.effects.resume()
  const work = await engine.conversation(input.ticketId)
  assert.equal(work.assignments[0].id, input.delivery.assignmentId)
  assert.equal(work.assignments[0].state, 'ended')
  assert.equal(work.assignmentHistory.length, 1)
  const { events } = await engine.getSessionHistory(input.delivery.sessionId)
  assert.deepEqual(events.filter(event => event.type === 'user/message').map(messageText), ['Initial request.', input.text])
  const [recovered] = (await engine.getTicketDirection(input.ticketId)).inputs
  assert.equal(recovered.delivery.outcome, 'handback')
  assert.equal(recovered.delivery.persistedSeq, events.find(event => event.data?.id === input.delivery.messageId).seq)
})

test('restart without takeover finishes a committed follow-up report without replaying the Worker', { timeout: 40000 }, async t => {
  const { engine, before } = await crashAndReopen(t, 'after-report', 26)
  const [input] = before.inputs
  const { ticketId } = input
  const committed = (await engine.conversation(ticketId)).reports[0]
  assert.equal(committed.inputId, input.id)
  assert.equal(await engine.getHostTakeover(), undefined)

  engine.effects.start()
  await engine.effects.drain()
  const work = await engine.conversation(ticketId)
  assert.equal(work.stage, 'ready')
  assert.equal(work.assignments[0].state, 'ended')
  assert.equal(work.assignments[0].id, committed.assignmentId)
  assert.deepEqual(work.reports, [committed])
  const { events } = await engine.getSessionHistory(input.delivery.sessionId)
  assert.deepEqual(events.filter(event => event.type === 'user/message').map(messageText), ['Initial request.', input.text])
  const [recovered] = (await engine.getTicketDirection(ticketId)).inputs
  assert.equal(recovered.delivery.persistedSeq, events.find(event => event.data?.id === input.delivery.messageId).seq)
  assert.equal(recovered.delivery.outcome, 'ready')
})

test('a replacement Host finishes a committed report without starting another Worker turn', { timeout: 40000 }, async t => {
  // An after-report snapshot from the previous DSH release exercises the same recovery path on upgrade.
  const workerTurns = []
  const { engine } = await crashAndReopen(t, 'after-report', 26, { takeover: true,
    upgradeFixture: process.env.DS_SUPERAGENT_UPGRADE_FIXTURE, responder: options => {
      if (options.model === 'worker') workerTurns.push(lastUserText(options))
      return respond(options)
    } })
  const takeover = await engine.getHostTakeover()
  const [{ ticketId, outcome }] = takeover.tickets
  assert.equal(outcome, 'ended')
  const effects = (await engine.effects.list()).items
  const oldInputEffect = effects.find(effect => typeof effect.payload.inputId === 'string')
  assert.ok(oldInputEffect)
  const reportId = (await engine.conversation(ticketId)).reports[0].id
  const deliveries = effects.filter(effect => effect.payload.type === 'report-ready' && effect.payload.reportId === reportId)
  assert.equal(deliveries.length, 1)
  await engine.effects.resume()
  await engine.effects.drain()
  assert.deepEqual(workerTurns, [])
  assert.equal((await engine.effects.receipt(deliveries[0].id, deliveries[0].generation)).state, 'done')
  assert.equal((await engine.effects.receipt(oldInputEffect.id, oldInputEffect.generation)).state, 'done')
  const [input] = (await engine.getTicketDirection(ticketId)).inputs
  assert.equal(input.delivery.outcome, 'ready')
  const conversation = await engine.conversation(ticketId)
  assert.equal(conversation.stage, 'ready')
  assert.equal(conversation.assignments[0].id, input.delivery.assignmentId)
  assert.equal(conversation.assignments[0].state, 'ended')
  assert.equal(conversation.assignmentHistory.length, 1)
  assert.equal(conversation.reports[0].inputId, input.id)
  assert.equal(conversation.reportHistory.filter(report => report.inputId === input.id).length, 1)
  const history = await engine.getSessionHistory(input.delivery.sessionId)
  assert.deepEqual(history.events.filter(event => event.type === 'user/message').map(messageText), ['Initial request.', 'Follow-up change.'])
  const original = history.events.find(event => event.type === 'user/message' && event.data.id === input.delivery.messageId)
  assert.equal(input.delivery.persistedSeq, original.seq)
})

test('a transient history read failure does not strand the next unread input', { timeout: 40000 }, async t => {
  let time = Date.now() + 600000
  const { engine, native, before } = await crashAndReopen(t, 'after-append', 23, { takeover: true, scenario: 'parallel', now: () => time })
  const first = before.inputs.find(input => input.threadId === 'room' && input.delivery)
  const persistence = native.get('sessionPersistence')
  const open = persistence.open.bind(persistence)
  let failed = false
  persistence.open = async (id, access, options) => {
    if (!failed && id === first.delivery.sessionId && access === 'read') {
      failed = true
      throw new Error('Session history is temporarily unavailable.')
    }
    return open(id, access, options)
  }
  await engine.effects.resume()
  assert.equal(failed, true)
  assert.equal((await engine.getTicketDirection(first.ticketId)).inputs[1].delivery, undefined)
  time += 10000
  await engine.effects.resume()
  const { inputs } = await engine.getTicketDirection(first.ticketId)
  assert.deepEqual(inputs.map(input => input.delivery?.outcome), ['ready', 'ready'])
  const { events } = await engine.getSessionHistory(first.delivery.sessionId)
  const messages = events.filter(event => event.type === 'user/message').map(messageText)
  assert.equal(messages.filter(text => text === first.text).length, 1)
  assert.match(messages.at(-2), /persisted follow-up/u)
  assert.equal(messages.at(-1), 'Later change.')
})

test('a recovery interrupted before append reuses its stable message identity on the next Host', { timeout: 60000 }, async t => {
  const { engine, before } = await crashAndReopen(t, 'after-append', 23, { takeover: true, retry: ['recovery-before-append', 27] })
  const [input] = before.inputs
  assert.ok(input.delivery.recoveryMessageId)
  assert.equal(input.delivery.recoveryAttempts, 1)
  assert.equal(input.delivery.persistedMessageId, input.delivery.messageId)

  await engine.effects.resume()
  const [after] = (await engine.getTicketDirection(input.ticketId)).inputs
  assert.equal(after.state, 'delivered', JSON.stringify(after))
  assert.equal(after.delivery.recoveryMessageId, input.delivery.recoveryMessageId)
  assert.equal(after.delivery.recoveryAttempts, 1)
  const { events } = await engine.getSessionHistory(after.delivery.sessionId)
  assert.equal(after.delivery.persistedMessageId, after.delivery.recoveryMessageId)
  assert.equal(events.filter(event => event.type === 'user/message' && messageText(event) === 'Follow-up change.').length, 1)
  const recoveries = events.filter(event => event.type === 'user/message' && messageText(event).includes('persisted follow-up'))
  assert.equal(recoveries.length, 1)
  assert.equal(recoveries[0].data.id, input.delivery.recoveryMessageId)
  assert.equal(after.delivery.persistedSeq, recoveries[0].seq)
})

test('an idle retry after a pre-append crash remains recoverable on the next Host', { timeout: 60000 }, async t => {
  const { engine, before } = await crashAndReopen(t, 'after-claim', 22, { takeover: true, retry: ['recovery-idle', 29] })
  const [input] = before.inputs
  assert.equal(input.state, 'pending')
  assert.equal(input.delivery.persistedMessageId, input.delivery.messageId)
  assert.equal(input.delivery.recoveryAttempts, 0)
  assert.equal(input.delivery.completedAt, undefined)
  await engine.effects.resume()
  const [after] = (await engine.getTicketDirection(input.ticketId)).inputs
  assert.equal(after.delivery.outcome, 'ready')
  assert.equal(after.delivery.recoveryAttempts, 1)
  const { events } = await engine.getSessionHistory(after.delivery.sessionId)
  const messages = events.filter(event => event.type === 'user/message').slice(1)
  assert.deepEqual(messages.map(event => event.data.id), [input.delivery.messageId, after.delivery.recoveryMessageId])
  assert.deepEqual(messages.map(event => event.seq), [input.delivery.persistedSeq, after.delivery.persistedSeq])
  assert.equal(messageText(messages[0]), input.text)
  assert.match(messageText(messages[1]), /persisted follow-up/)
})

test('a recovered question defers later inputs until the authorized answer arrives', { timeout: 40000 }, async t => {
  const answer = 'Use the blue option.'
  const responder = options => {
    if (options.model === 'worker' && !completedToolCount(options)) {
      if (lastUserText(options) === 'Follow-up change.') return toolResponse('ask_human', { question: 'Which color?', options: 'Blue\nGreen' })
      if (lastUserText(options) === answer) return toolResponse('report_ready', { result: 'Used blue.', evidence: 'Applied the answer.' })
      if (lastUserText(options).startsWith('Independent ')) return toolResponse('report_ready', { result: 'Completed separately.', evidence: 'Verified independently.' })
    }
    return respond(options)
  }
  const { engine, before } = await crashAndReopen(t, 'after-claim', 22, { takeover: true, scenario: 'parallel', responder })
  const { ticketId } = before.inputs.find(input => input.threadId === 'room')
  await engine.effects.resume()
  const waiting = await engine.conversation(ticketId)
  assert.equal(waiting.status, 'waiting-human')
  await engine.effects.drain()
  const [question, later] = (await engine.getTicketDirection(ticketId)).inputs
  assert.equal(question.delivery.outcome, 'attention')
  assert.equal(later.delivery, undefined)
  const pending = (await engine.effects.list()).items.find(effect => effect.payload.inputId === later.id)
  assert.equal(pending?.state, 'pending')
  assert.equal(pending.attempts, 0)
  engine.effects.setPaused(true)
  for (const index of [4, 5]) {
    await engine.receiveSource({ commandId: `other-${index}`, threadId: 'other', objectId: `other-${index}`, type: 'created', version: '1',
      text: `Independent ${index}.`, authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  }
  await engine.effects.resume()
  const other = await engine.getTicketDirection(before.other.ticketId)
  assert.deepEqual(other.inputs.slice(-2).map(input => [input.text, input.delivery?.outcome]), [['Independent 4.', 'ready'], ['Independent 5.', 'ready']])
  assert.equal((await engine.conversation(ticketId)).status, 'waiting-human')
  const event = await engine.receiveSource({ commandId: 'answer', threadId: 'room', objectId: 'answer-1', type: 'created', version: '1',
    text: answer, authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  await engine.answerAttention({ commandId: 'answer-question', attentionId: waiting.attention.id, sourceEventId: event.eventId, text: answer })
  await engine.effects.resume()
  const { inputs } = await engine.getTicketDirection(ticketId)
  assert.deepEqual(inputs.map(input => input.delivery?.outcome), ['attention', 'ready', 'ready'])
  const { events } = await engine.getSessionHistory(question.delivery.sessionId, { limit: 100 })
  assert.deepEqual(events.filter(event => event.type === 'user/message').map(messageText), ['Initial request.', question.text, later.text, answer])
  assert.deepEqual((await engine.getTicketDirection(before.other.ticketId)).inputs, other.inputs)
})

for (const [phase, code] of [['after-claim', 22], ['after-append', 23], ['after-receipt', 25], ['after-idle', 28]]) {
  test(`Host takeover at ${phase} resumes in order and leaves independent work intact`, { timeout: 40000 }, async t => {
    const { engine, before } = await crashAndReopen(t, phase, code, { takeover: true, scenario: 'parallel' })
    const [first, later] = before.inputs.filter(input => input.threadId === 'room').sort((left, right) => left.directionVersion - right.directionVersion)
    const { ticketId } = first
    const takeover = await engine.getHostTakeover()
    assert.deepEqual(takeover.tickets.map(ticket => [ticket.ticketId, ticket.outcome]), [[ticketId, 'input-pending']])
    assert.equal(later.delivery, undefined)
    await engine.effects.resume()
    const direction = await engine.getTicketDirection(ticketId)
    const [recovered, next] = direction.inputs
    assert.deepEqual(direction.inputs.map(input => input.id), [first.id, later.id])
    assert.deepEqual(direction.inputs.map(input => input.delivery?.outcome), ['ready', 'ready'])
    assert.equal(recovered.delivery.messageId, first.delivery.messageId)
    assert.notEqual(recovered.delivery.assignmentId, first.delivery.assignmentId)
    assert.equal(recovered.delivery.sessionId, first.delivery.sessionId)
    assert.equal(recovered.delivery.recoveryAttempts, phase === 'after-claim' ? 0 : 1)
    assert.ok(recovered.delivery.persistedSeq < next.delivery.persistedSeq)
    const events = []
    let cursor
    do {
      const page = await engine.getSessionHistory(first.delivery.sessionId, { after: cursor })
      events.push(...page.events)
      cursor = page.cursor
    } while (cursor !== undefined)
    const messages = events.filter(event => event.type === 'user/message')
    assert.equal(messages.filter(event => messageText(event) === first.text).length, 1)
    assert.equal(messages.filter(event => messageText(event) === later.text).length, 1)
    for (const { delivery } of direction.inputs) {
      assert.equal(messages.find(event => event.seq === delivery.persistedSeq).data.id, delivery.persistedMessageId)
    }
    const work = await engine.conversation(ticketId)
    assert.equal(work.request, 'Initial request.')
    assert.equal(work.reports[0].inputId, later.id)
    assert.equal(work.reports[0].directionVersion, direction.directionVersion)
    assert.equal(work.reportHistory[0].evidence, 'Completed the initial request.')
    const independent = await engine.conversation(before.other.ticketId)
    assert.deepEqual(independent.assignments, [before.other])
    const untouched = await engine.getTicketDirection(before.other.ticketId)
    assert.deepEqual(untouched.inputs, before.inputs.filter(input => input.threadId === 'other').sort((left, right) => left.directionVersion - right.directionVersion))
    assert.deepEqual(untouched.inputs.map(input => input.text), ['Independent 2.', 'Independent 3.'])
  })
}

for (const [phase, code] of phases) {
  test(`a real process exit at ${phase} reopens to the right unread boundary without re-appending the user message`, { timeout: 40000 }, async t => {
    const { engine, native } = await crashAndReopen(t, phase, code)
    const ticketId = (await engine.listTickets()).items[0].ticket.id
    const before = (await engine.getTicketDirection(ticketId)).inputs[0]
    if (phase === 'before-claim') assert.equal(before.delivery, undefined)
    else if (phase === 'after-receipt') assert.ok(before.delivery.persistedAt, JSON.stringify(before))
    else if (phase === 'after-append' || phase === 'flush-failure') {
      assert.ok(before.delivery?.sentAt, JSON.stringify(before))
      const preHandle = await native.get('sessionPersistence').open(before.delivery.sessionId, 'read')
      const preEvents = (await preHandle.read()).events
      await preHandle.close()
      assert.ok(preEvents.some(event => event.type === 'user/message' && event.data.id === before.delivery.messageId))
    }
    else if (phase === 'after-claim') {
      assert.ok(before.delivery?.claimedAt, JSON.stringify(before))
      assert.equal(before.delivery.persistedAt, undefined, `${phase} must not confirm history before the flush barrier`)
    }
    assert.equal(before.state, 'pending')
    const beforeOwnership = (await engine.getTicketDirection(ticketId)).ownerships.find(ownership => ownership.inputId === before.id)
    assert.equal(beforeOwnership?.state, 'owned')

    engine.effects.start()
    let after = (await engine.getTicketDirection(ticketId)).inputs[0]
    for (let attempt = 0; attempt < 750; attempt++) {
      const delivery = after.delivery
      const expected = phase === 'before-claim' || phase === 'after-claim' ? delivery?.messageId : delivery?.recoveryMessageId
      if (after.state === 'delivered' && delivery?.persistedAt && delivery.completedAt && delivery.persistedMessageId === expected) break
      await engine.effects.drain()
      await new Promise(resolve => setTimeout(resolve, 20))
      after = (await engine.getTicketDirection(ticketId)).inputs[0]
    }
    assert.equal(after.state, 'delivered', JSON.stringify(after))
    assert.ok(after.delivery.claimedAt)
    assert.ok(after.delivery.sentAt)
    assert.ok(after.delivery.persistedAt)
    assert.ok(after.delivery.persistedSeq >= 0)
    assert.ok(after.delivery.completedAt)
    assert.equal(after.delivery.outcome, 'ready')
    const afterOwnership = (await engine.getTicketDirection(ticketId)).ownerships.find(ownership => ownership.inputId === after.id)
    assert.equal(afterOwnership?.state, 'owned')
    const persistence = native.get('sessionPersistence')
    const handle = await persistence.open(after.delivery.sessionId, 'read')
    const events = (await handle.read()).events
    await handle.close()
    const originals = events.filter(event => event.type === 'user/message' && messageText(event) === 'Follow-up change.')
    assert.equal(originals.length, 1, `the original user message must appear exactly once for ${phase}`)
    assert.equal(originals[0].data.id, after.delivery.messageId)
    const recoveries = events.filter(event => event.type === 'user/message' && messageText(event).includes('persisted follow-up'))
    if (phase === 'before-claim' || phase === 'after-claim') {
      assert.equal(recoveries.length, 0)
      assert.equal(after.delivery.persistedMessageId, after.delivery.messageId)
    } else {
      assert.equal(recoveries.length, 1, `the persisted boundary must continue with one recovery note for ${phase}`)
      assert.equal(after.delivery.persistedMessageId, after.delivery.recoveryMessageId)
    }
  })
}

test('an idle turn keeps the Input unworked and a restart continues with a recovery note', { timeout: 40000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-input-idle-'))
  const databasePath = join(directory, 'state.sqlite')
  const sessionDatabasePath = join(directory, 'sessions.sqlite')
  const storage = await SqliteStorage.open(databasePath)
  const native = await nativeContext(directory, options => {
    if (options.model === 'router') return routerResponse(options)
    const text = lastUserText(options)
    if (completedToolCount(options)) return textResponse('Recorded.')
    if (text === 'Initial request.') return toolResponse('report_ready', { result: 'Initial complete.', evidence: 'Completed the initial request.' })
    return textResponse('Only an idle response, not a result.')
  }, { persistence: SqlitePersistence, persistenceConfig: { databasePath: sessionDatabasePath } })
  const sessions = new core.NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(storage, 'private', sourceConfig(), {}, sessions)
  let firstClosed = false
  t.after(async () => {
    if (firstClosed) return
    await engine.effects.stop().catch(() => {}); await sessions.close(); await native.fiber.dispose(); await storage.close()
  })
  const initial = await engine.receiveSource({ commandId: 'initial-idle', threadId: 'room', objectId: 'idle-1', type: 'created', version: '1',
    text: 'Initial request.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  const accepted = await engine.assessSourceBatch({ commandId: 'eval-idle', threadId: 'room', eventIds: [initial.eventId] })
  const ticketId = accepted.receipts[0].ticketId
  for (let attempt = 0; attempt < 300 && !await initialWorkReady(engine, ticketId); attempt++) {
    await engine.effects.drain()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.ok(await initialWorkReady(engine, ticketId), 'the first Assignment must finish before the follow-up')
  await engine.receiveSource({ commandId: 'followup-idle', threadId: 'room', objectId: 'idle-2', type: 'created', version: '1',
    text: 'Follow-up change.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  let input
  for (let attempt = 0; attempt < 300; attempt++) {
    await engine.effects.drain()
    input = (await engine.getTicketDirection(ticketId)).inputs[0]
    if (input?.delivery?.persistedAt !== undefined) break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  await engine.effects.drain()
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(input.delivery.persistedAt)
  assert.equal(input.delivery.completedAt, undefined)
  assert.equal(input.state, 'pending')

  await engine.effects.stop()
  await sessions.close()
  await native.fiber.dispose()
  await storage.close()
  firstClosed = true

  const reopened = await reopen(directory, databasePath, sessionDatabasePath, t)
  reopened.engine.effects.start()
  let after = (await reopened.engine.getTicketDirection(ticketId)).inputs[0]
  for (let attempt = 0; attempt < 300; attempt++) {
    if (after.state === 'delivered' && after.delivery?.persistedAt && after.delivery.completedAt
      && after.delivery.persistedMessageId === after.delivery.recoveryMessageId) break
    await reopened.engine.effects.drain()
    await new Promise(resolve => setTimeout(resolve, 20))
    after = (await reopened.engine.getTicketDirection(ticketId)).inputs[0]
  }
  assert.equal(after.state, 'delivered')
  assert.equal(after.delivery.outcome, 'ready')
  assert.ok(after.delivery.persistedSeq >= 0)
  const handle = await reopened.native.get('sessionPersistence').open(after.delivery.sessionId, 'read')
  const events = (await handle.read()).events
  await handle.close()
  assert.equal(after.delivery.persistedMessageId, after.delivery.recoveryMessageId, JSON.stringify(after.delivery))
  assert.equal(events.filter(event => event.type === 'user/message' && messageText(event) === 'Follow-up change.').length, 1)
  assert.equal(events.filter(event => event.type === 'user/message' && messageText(event).includes('persisted follow-up')).length, 1)
})

test('a handed-back Input stays unowned across a restart and is never re-attached to the same Ticket', { timeout: 40000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-input-handback-'))
  const databasePath = join(directory, 'state.sqlite')
  const sessionDatabasePath = join(directory, 'sessions.sqlite')
  const storage = await SqliteStorage.open(databasePath)
  const native = await nativeContext(directory, options => {
    if (options.model === 'router') return routerResponse(options)
    const text = lastUserText(options)
    if (completedToolCount(options)) return textResponse('Recorded.')
    if (text === 'Initial request.') return toolResponse('report_ready', { result: 'Initial complete.', evidence: 'Completed the initial request.' })
    return toolResponse('handback_input', { reason: 'This follow-up is outside the original Ticket scope.' })
  }, { persistence: SqlitePersistence, persistenceConfig: { databasePath: sessionDatabasePath } })
  const sessions = new core.NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(storage, 'private', sourceConfig(), {}, sessions)
  let firstClosed = false
  t.after(async () => {
    if (firstClosed) return
    await engine.effects.stop().catch(() => {}); await sessions.close(); await native.fiber.dispose(); await storage.close()
  })
  const initial = await engine.receiveSource({ commandId: 'initial-handback', threadId: 'room', objectId: 'handback-1', type: 'created', version: '1',
    text: 'Initial request.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  const accepted = await engine.assessSourceBatch({ commandId: 'eval-handback', threadId: 'room', eventIds: [initial.eventId] })
  const ticketId = accepted.receipts[0].ticketId
  for (let attempt = 0; attempt < 300 && !await initialWorkReady(engine, ticketId); attempt++) {
    await engine.effects.drain()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.ok(await initialWorkReady(engine, ticketId), 'the first Assignment must finish before the follow-up')
  await engine.receiveSource({ commandId: 'followup-handback', threadId: 'room', objectId: 'handback-2', type: 'created', version: '1',
    text: 'Follow-up change.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  let input
  for (let attempt = 0; attempt < 300; attempt++) {
    await engine.effects.drain()
    input = (await engine.getTicketDirection(ticketId)).inputs[0]
    if (input?.delivery?.completedAt !== undefined) break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(input.delivery.outcome, 'handback')
  assert.equal(input.state, 'delivered')
  assert.equal((await engine.getTicketDirection(ticketId)).ownerships.find(ownership => ownership.inputId === input.id)?.state, 'handed-back')
  await engine.effects.stop()
  await sessions.close()
  await native.fiber.dispose()
  await storage.close()
  firstClosed = true

  const reopened = await reopen(directory, databasePath, sessionDatabasePath, t)
  reopened.engine.effects.start()
  for (let attempt = 0; attempt < 20; attempt++) {
    await reopened.engine.effects.drain()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal((await reopened.engine.effects.list()).items.some(effect => effect.key === `followup:${input.id}`), false)
  assert.equal((await reopened.engine.getTicketDirection(ticketId)).ownerships.find(ownership => ownership.inputId === input.id)?.state, 'handed-back')
  const handle = await reopened.native.get('sessionPersistence').open(input.delivery.sessionId, 'read')
  const events = (await handle.read()).events
  await handle.close()
  assert.equal(events.filter(event => event.type === 'user/message' && messageText(event) === 'Follow-up change.').length, 1)
  assert.equal(events.filter(event => event.type === 'user/message' && messageText(event).includes('persisted follow-up')).length, 0)
})
