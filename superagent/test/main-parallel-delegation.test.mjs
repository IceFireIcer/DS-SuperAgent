import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { CoreError, Engine, LocalEnvironment, NativeSessions, WorkDelegation } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

async function until(check, label) {
  const deadline = Date.now() + 20_000
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error(`Parallel Main delegation did not reach ${label}.`)
    await sleep(20)
  }
}

function goalFromWorkerPrompt(text) {
  return text.match(/(?:^|\n)Goal:\n(.+?)(?:\n\n|$)/u)?.[1] ?? ''
}

test('one Main request creates two independent work items and lets the fast one finish without the slow one', { timeout: 45000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-parallel-'))
  const root = join(directory, 'workspace')
  await mkdir(root)
  const updates = []
  const roles = []
  const dispatches = []
  let releaseBeta
  const betaReady = new Promise(resolve => { releaseBeta = resolve })
  const bothStarted = Promise.withResolvers()
  const startedWorkers = new Set()

  async function* respond(options) {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    roles.push(options.model)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) {
        updates.push(JSON.parse(text.split('\n').at(-1)))
        yield* textResponse('Both independent work items will report separately.')
        return
      }
      if (calls === 0) {
        yield* toolResponse('delegate_work', {
          items: [
            { goal: 'Prepare the alpha note.', constraints: 'Write only alpha.txt.', acceptanceCriteria: 'Read alpha.txt back and report its exact contents.' },
            { goal: 'Independently investigate the beta note.', constraints: 'Write only beta.txt.', acceptanceCriteria: 'Read beta.txt back and report its exact contents.' },
          ],
          constraints: 'Use only the authorized workspace.',
          acceptanceCriteria: 'Both items must carry their own verified evidence.',
        })
        return
      }
      yield* textResponse('The Router will report both items separately.')
      return
    }
    if (options.model === 'router') {
      if (!calls && text.includes('Accepted original request:')) dispatches.push(text)
      yield* routerResponse(options)
      return
    }
    const goal = goalFromWorkerPrompt(text)
    const file = goal.includes('alpha') ? 'alpha.txt' : 'beta.txt'
    const value = goal.includes('alpha') ? 'alpha complete\n' : 'beta complete\n'
    if (calls === 0) {
      startedWorkers.add(file)
      if (startedWorkers.size === 2) bothStarted.resolve()
      await bothStarted.promise
      yield* toolResponse('write_file', { path: file, text: value })
    }
    else if (calls === 1) yield* toolResponse('read_file', { path: file })
    else if (calls === 2) {
      if (file === 'beta.txt') await betaReady
      yield* toolResponse('report_ready', {
        result: `${file} is complete.`, evidence: `Read ${file} back after writing it.`, artifacts: file,
      })
    } else yield* textResponse('No result was recorded.')
  }

  const environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    releaseBeta()
    await engine.effects.stop(); await engine.shutdown(); await sessions.close()
    await native.fiber.dispose(); await environment.close(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'parallel-note', text: 'Prepare A and independently investigate B.' })
  await Promise.race([bothStarted.promise, sleep(10_000).then(() => { throw new Error('Both Workers did not start together.') })])
  const liveHistory = await Promise.race([
    engine.getMainConversation({ instanceId: 'personal' }),
    sleep(5000).then(() => { throw new Error('Main history stopped responding while both Workers were active.') }),
  ])
  assert.equal(liveHistory.works.length, 2)
  try {
    await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works.some(work => work.outcome?.status === 'success'), 'the first verified item')
  } catch (error) {
    console.error(JSON.stringify({ roles, history: await engine.getMainConversation({ instanceId: 'personal' }),
      tickets: await engine.listTickets(), effects: await engine.effects.list() }, null, 2))
    throw error
  }

  const early = await engine.getMainConversation({ instanceId: 'personal' })
  assert.equal(early.works.length, 2)
  const fast = early.works.find(work => work.brief.goal.includes('alpha'))
  const slow = early.works.find(work => work.brief.goal.includes('beta'))
  assert.equal(fast?.outcome?.status, 'success')
  assert.notEqual(slow?.outcome?.status, 'success')
  assert.equal(fast.progress.running, false)
  assert.equal(slow.progress.running, true)
  assert.equal(slow.progress.reason, 'worker-running')
  assert.equal(slow.control.assignment.state, 'running')
  assert.equal(slow.progress.report, undefined)
  assert.equal(early.messages.filter(message => message.role === 'user').length, 1)

  releaseBeta()
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works.every(work => work.outcome?.status === 'success'), 'both verified items')
  const final = await engine.getMainConversation({ instanceId: 'personal' })
  assert.equal(final.works.length, 2)
  assert.deepEqual(final.works.map(work => work.brief.goal), ['Prepare the alpha note.', 'Independently investigate the beta note.'])
  assert.equal(new Set(final.works.map(work => work.brief.sourceEventId)).size, 1)
  assert.equal(new Set(final.works.map(work => work.brief.workItemId)).size, 2)
  assert.equal(new Set(final.works.map(work => work.receipt.ticketId)).size, 2)
  assert.equal(new Set(final.works.map(work => work.brief.id)).size, 1)
  assert.equal(await readFile(join(root, 'alpha.txt'), 'utf8'), 'alpha complete\n')
  assert.equal(await readFile(join(root, 'beta.txt'), 'utf8'), 'beta complete\n')

  const plan = await engine.getMainWorkPlan({ instanceId: 'personal', workBriefId: final.works[0].brief.id })
  assert.equal(plan.items.length, 2)
  assert.equal(plan.items.every(item => item.ticketId && item.receipt.status === 'accepted'), true)
  const tickets = (await engine.listTickets()).items
  assert.equal(tickets.length, 2)
  assert.equal(new Set(tickets.map(work => work.mandate.id)).size, 2)
  assert.equal(new Set(tickets.map(work => work.decision.id)).size, 2)
  assert.equal(new Set(tickets.map(work => work.trigger.id)).size, 2)
  assert.equal(new Set(tickets.map(work => work.trigger.eventId)).size, 1)
  assert.equal(tickets.every(work => work.trigger.text.includes('Prepare A and independently investigate B.')), true)
  const assignments = await Promise.all(tickets.map(work => engine.conversation(work.ticket.id))).then(items => items.map(item => item.assignments[0]))
  assert.equal(new Set(assignments.map(assignment => assignment.sessionId)).size, 2)
  assert.deepEqual(new Set(tickets.map(work => work.mandate.scope)), new Set([
    'Prepare the alpha note.', 'Independently investigate the beta note.',
  ]))
  assert.deepEqual(dispatches.map(text => tickets.filter(work => text.includes(work.ticket.id)).length), [1, 1])
  await until(async () => updates.filter(update => update.outcome?.status === 'success').length >= 2, 'two bounded Main result updates')
})

async function startDelegationHost(t, directory, respond, { channel, configureEnvironment } = {}) {
  const root = join(directory, 'workspace')
  const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }
  let close
  t.after(async () => { await close?.(); await rm(directory, { recursive: true, force: true }) })
  async function restart() {
    await close?.()
    const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
    const environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId: 'personal', root,
      allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
    configureEnvironment?.(environment)
    const native = await nativeContext(join(directory, 'sessions'), respond)
    const sessions = new NativeSessions(native, { mainCwd: root, main: { provider: 'mock', model: 'main' },
      router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
    const engine = new Engine(storage, 'personal', source, { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment],
      {}, {}, {}, { channel })
    close = async () => {
      await engine.effects.stop(); await engine.shutdown(); await sessions.close()
      await native.fiber.dispose(); await environment.close(); await storage.close()
    }
    await engine.acquireHost({ initializeMain: true })
    return { engine, restart }
  }
  return restart()
}

test('B reaches the original Main before A is answered and each result is sent once across restart', { timeout: 45_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-parallel-attention-'))
  const root = join(directory, 'workspace')
  await mkdir(root)
  const workerStarts = []
  const bothStarted = Promise.withResolvers()
  const started = new Set()
  const bAtReportGate = Promise.withResolvers()
  const releaseBReport = Promise.withResolvers()

  async function* respond(options) {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) {
        const { outcome } = JSON.parse(text.split('\n').at(-1))
        yield* textResponse(outcome?.status === 'success' ? 'Main verified ' + outcome.summary : 'The independent update was recorded.')
        return
      }
      if (text.includes('Status check')) {
        yield* textResponse('A is waiting and B is still working.')
        return
      }
      if (calls === 0) {
        yield* toolResponse('delegate_work', {
          items: [
            { goal: 'Wait for human approval for A.', constraints: 'Ask one question and stop until it is answered.',
              acceptanceCriteria: 'Resume only after the exact answer and write a.txt.' },
            { goal: 'Finish B independently.', constraints: 'Write only b.txt.',
              acceptanceCriteria: 'Read b.txt back and report it.' },
          ],
        })
        return
      }
      yield* textResponse('Both work items were accepted.')
      return
    }
    if (options.model === 'router') {
      yield* routerResponse(options)
      return
    }
    if (text.includes('Wait for human approval for A.')) {
      if (calls === 0) {
        workerStarts.push('A')
        if (started.add('A').size === 2) bothStarted.resolve()
        await bothStarted.promise
        yield* toolResponse('ask_human', { question: 'Approve the A completion now?', options: 'Wait' }, 'parallel-a-question')
      } else yield* textResponse('A is waiting for the answer.')
      return
    }
    if (text === 'Approve the A completion') {
      if (calls === 0) workerStarts.push('A')
      const approved = [
        ['write_file', { path: 'a.txt', text: 'A approved\n' }],
        ['read_file', { path: 'a.txt' }],
        ['report_ready', { result: 'A completed after its own answer.', evidence: 'Wrote and read back a.txt after the answer.',
          artifacts: 'a.txt' }],
      ][calls]
      yield* approved ? toolResponse(approved[0], approved[1], `parallel-a-${calls}`) : textResponse('A is complete.')
      return
    }
    if (text.includes('Finish B independently.')) {
      if (calls === 0) {
        workerStarts.push('B')
        if (started.add('B').size === 2) bothStarted.resolve()
        await bothStarted.promise
        yield* toolResponse('write_file', { path: 'b.txt', text: 'B complete\n' }, 'parallel-b-write')
      } else if (calls === 1) yield* toolResponse('read_file', { path: 'b.txt' }, 'parallel-b-read')
      else if (calls === 2) {
        bAtReportGate.resolve()
        await releaseBReport.promise
        yield* toolResponse('report_ready', { result: 'B completed independently.',
          evidence: 'Wrote and read back b.txt while A waited for its question.', artifacts: 'b.txt' }, 'parallel-b-report')
      }
      else yield* textResponse('B is complete.')
      return
    }
    yield* textResponse('No result was recorded.')
  }

  const sent = []
  const channel = { async deliver(delivery, { idempotencyKey }) {
    if (delivery.purpose === 'result') sent.push({ ...delivery, idempotencyKey })
    return { type: 'success' }
  } }
  t.after(() => { bothStarted.resolve(); releaseBReport.resolve() })
  const { engine, restart } = await startDelegationHost(t, directory, respond, { channel })
  const home = { instanceId: 'personal' }
  const { conversationId, binding } = await engine.createMainConversation(home)
  const address = { ...home, conversationId }
  const command = { ...address, commandId: 'parallel-waiting', text: 'Run A and B independently.' }
  engine.effects.start()
  const request = await engine.sendMainMessage(command)
  await Promise.race([bothStarted.promise, sleep(10_000).then(() => { throw new Error('Both Workers did not start.') })])
  await Promise.race([
    engine.getMainConversation(address),
    sleep(5000).then(() => { throw new Error('Main history stopped responding while A waited.') }),
  ])
  await until(async () => (await engine.getMainConversation(address)).works
    .some(work => work.control?.attention?.status === 'waiting'), 'A waiting for its answer')
  await bAtReportGate.promise
  const before = await engine.getMainConversation(address)
  const waiting = before.works.find(work => work.brief.goal.includes('approval for A'))
  const running = before.works.find(work => work.brief.goal.includes('Finish B'))
  assert.equal(before.works.length, 2)
  assert.equal(waiting.control.attention.status, 'waiting')
  assert.equal(running.control.assignment.state, 'running')
  assert.equal(waiting.brief.id, running.brief.id)
  assert.equal(waiting.brief.sourceEventId, running.brief.sourceEventId)
  assert.notEqual(waiting.brief.workItemId, running.brief.workItemId)
  assert.notEqual(waiting.receipt.ticketId, running.receipt.ticketId)
  await engine.sendMainMessage({ ...address, commandId: 'parallel-status', text: 'Status check while A waits.' })
  await until(async () => (await engine.getMainConversation(address)).messages
    .some(message => message.role === 'main' && message.text.includes('B is still working')), 'the Main status reply')
  const status = await engine.getMainConversation(address)
  assert.equal(status.works.find(work => work.receipt.ticketId === running.receipt.ticketId).outcome, undefined)
  assert.deepEqual(sent, [])

  async function results(host, ticketId) {
    return (await host.getTicketDeliveries(ticketId)).filter(entry => entry.purpose === 'result')
  }
  async function checkDelivery(host, history, original, summary) {
    const { ticketId } = original.receipt
    const work = history.works.find(row => row.brief.workItemId === original.brief.workItemId)
    assert.equal(work.brief.mainMessageId, request.messageId)
    assert.equal(work.brief.id, original.brief.id)
    assert.equal(work.receipt.ticketId, ticketId)
    assert.equal(work.control.assignment.generation, original.control.assignment.generation)
    assert.equal(work.progress.report.assignmentId, original.control.assignment.id)
    assert.equal(work.progress.report.directionVersion, work.control.ticketVersion)
    assert.equal(work.progress.report.id, work.outcome.reportId)
    assert.equal(work.outcome.summary, summary)
    assert.deepEqual(work.reviewTarget, { ...address, mainId: binding.mainId })
    const deliveries = await results(host, ticketId)
    assert.equal(deliveries.length, 1)
    const [delivery] = deliveries
    assert.equal(delivery.state, 'sent')
    assert.equal(delivery.reportId, work.progress.report.id)
    assert.equal(delivery.directionVersion, work.control.ticketVersion)
    assert.deepEqual(work.progress.deliveries.map(item => [item.id, item.state]), [[delivery.id, 'sent']])
    const text = 'Main verified ' + summary
    assert.deepEqual(sent.filter(item => item.ticketId === ticketId).map(item => [item.id, item.reportId, item.text, item.destination.eventId]),
      [[delivery.id, delivery.reportId, text, work.brief.sourceEventId]])
    assert.deepEqual(history.messages.filter(message => message.role === 'main' && message.text === text)
      .map(message => message.workUpdate), [{ workBriefId: work.brief.id, workItemId: work.brief.workItemId, updateId: work.update.id }])
    return [work.update.id, delivery.id, delivery.reportId]
  }

  releaseBReport.resolve()
  await until(async () => (await results(engine, running.receipt.ticketId)).some(item => item.state === 'sent'), 'B sent while A waits')
  const interim = await engine.getMainConversation(address)
  const a = interim.works.find(work => work.brief.workItemId === waiting.brief.workItemId)
  assert.equal(a.control.attention.status, 'waiting')
  assert.deepEqual(await results(engine, a.receipt.ticketId), [])
  assert.deepEqual(a.progress.deliveries, [])
  assert.equal(sent.length, 1)
  const bSummary = 'B completed independently.'
  const aSummary = 'A completed after its own answer.'
  const bDelivery = await checkDelivery(engine, interim, running, bSummary)
  assert.equal(await readFile(join(root, 'b.txt'), 'utf8'), 'B complete\n')
  await engine.answerMainAttention({ ...address, commandId: 'parallel-answer-a',
    workItemId: a.brief.workItemId, ticketId: a.receipt.ticketId, expectedGeneration: a.control.assignment.generation,
    expectedDirectionVersion: a.control.ticketVersion, attentionId: a.control.attention.id,
    attentionVersion: a.control.attention.version, text: 'Approve the A completion' })
  await until(async () => (await results(engine, a.receipt.ticketId)).some(item => item.state === 'sent'), 'A sent after its answer')
  assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'A approved\n')
  const aDelivery = await checkDelivery(engine, await engine.getMainConversation(address), waiting, aSummary)

  const { engine: reopened } = await restart()
  await reopened.sendMainMessage(command)
  await reopened.effects.resume()
  await reopened.effects.resume()
  const restored = await reopened.getMainConversation(address)
  assert.equal(restored.mainId, binding.mainId)
  assert.equal(restored.works.length, 2)
  assert.equal(restored.messages.filter(message => message.id === request.messageId).length, 1)
  assert.deepEqual(restored.messages.filter(message => message.text.startsWith('Main verified ')).map(message => message.workUpdate.updateId),
    [bDelivery[0], aDelivery[0]])
  assert.deepEqual(await checkDelivery(reopened, restored, running, bSummary), bDelivery)
  assert.deepEqual(await checkDelivery(reopened, restored, waiting, aSummary), aDelivery)
  assert.deepEqual((await reopened.getMainConversation(home)).works, [])
  assert.deepEqual(sent.map(item => item.ticketId), [running.receipt.ticketId, waiting.receipt.ticketId])
  assert.equal(new Set(sent.map(item => item.idempotencyKey)).size, 2)
  assert.deepEqual(workerStarts.sort(), ['A', 'A', 'B'])
})

async function planFixture(t, { decide, createTicket, inMemory } = {}) {
  const directory = inMemory ? undefined : await mkdtemp(join(tmpdir(), 'main-plan-'))
  const storage = inMemory ? memoryStorage() : await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); if (directory) await rm(directory, { recursive: true, force: true }) })
  const created = []
  const options = { storage, instanceId: 'personal', environmentId: 'product-workspace',
    source: { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    sessions: {
      resolveContextWindow: async () => undefined,
      async run(request) {
        const brief = JSON.parse(request.text.split('\n').at(-1))
        const establish = async items => JSON.parse(await request.tools[0].execute({ items }, request.signal))
        if (decide) await decide(establish, brief.requestedItems)
        else await establish(brief.requestedItems)
        return { sessionId: request.sessionId, events: [], stepCount: 1 }
      },
    },
    effects: { enqueue: async () => {} },
    routerProfile: async () => ({ revision: 1, roles: { router: { model: { provider: 'mock', model: 'router' } } } }),
    createTicket: async (brief, item) => {
      created.push(item.id)
      return createTicket ? createTicket(storage, brief, item) : { ticketId: 'ticket-' + item.id }
    },
    readTicket: async ticketId => ({ ticketId, status: 'pending', reason: 'setup-pending', lifecycle: 'open' }),
  }
  const request = { commandId: 'delegate', mainId: 'main', mainMessageId: 'request', mainSessionId: 'main-session',
    routerSessionId: 'router-session', originalUserText: 'Check the notes.', configurationRevision: 1 }
  const items = ['A', 'B', 'C', 'D'].map(name => ({ goal: 'Check ' + name, constraints: 'Read only.', acceptanceCriteria: 'Verify ' + name }))
  const Delegation = inMemory ? (await reviewSources('work-delegation'))[0].WorkDelegation : WorkDelegation
  return { storage, request, items, created, delegation: new Delegation(options), restart: () => new Delegation(options) }
}

test('Router resolves explicit plan references before creating any Tickets and preserves them across a partial replay', async t => {
  let interrupted = false
  const { delegation, restart, request, items, created } = await planFixture(t, {
    inMemory: true,
    async createTicket(_storage, _brief, item) {
      if (!interrupted && created.length === 2) {
        interrupted = true
        throw new CoreError('STORAGE_UNAVAILABLE', 'Interrupted after one Ticket')
      }
      return { ticketId: 'ticket-' + item.id }
    },
  })
  const producer = { ...items[1], ref: 'api' }
  const consumer = { ...items[0], ref: 'client', dependsOn: [{ ref: 'api', artifact: 'api.json', condition: 'verified' }] }
  const brief = await delegation.create({ ...request, items: [consumer, producer] })
  const signal = new AbortController().signal
  await assert.rejects(delegation.route(brief.id, signal), { code: 'STORAGE_UNAVAILABLE' })
  const before = await delegation.plan(request.mainId, brief.id)
  assert.equal(before.revision, 1)
  assert.equal(before.status, 'partial')
  const upstream = before.items.find(item => item.ref === 'api')
  assert.deepEqual(before.items.find(item => item.ref === 'client').dependencies,
    [{ workItemId: upstream.id, artifact: 'api.json', condition: 'verified' }])
  const next = restart()
  assert.equal((await next.create({ ...request, items: [producer, consumer] })).id, brief.id)
  await next.route(brief.id, signal)
  const after = await next.plan(request.mainId, brief.id)
  assert.equal(after.status, 'accepted')
  assert.deepEqual(after.items.map(item => [item.id, item.dependencies]), before.items.map(item => [item.id, item.dependencies]))
  assert.equal(created.length, 3)
  for (const invalid of [[consumer], [producer, { ...consumer, ref: 'api' }], [consumer, { ...producer,
    dependsOn: [{ ref: 'client', artifact: 'output.js', condition: 'available' }] }]]) {
    await assert.rejects(next.create({ ...request, commandId: 'invalid', items: invalid }), { code: 'INVALID_INPUT' })
  }
})

test('one to four items keep their identities across normalized retries and expose conflicting Main and Router requests', async t => {
  let routerConflict
  const { request, items, created, delegation } = await planFixture(t, { async decide(establish, requested) {
    const original = await establish(requested)
    if (requested.length === 1) return
    const retry = await establish(requested.toReversed().map(item => ({ ...item, goal: ' ' + item.goal, attachmentIds: [] })))
    assert.deepEqual(retry, original)
    const changed = await establish([{ ...requested[0], goal: 'Replace A' }])
    routerConflict = changed.conflict
    assert.equal(routerConflict.attemptedItems[0].goal, 'Replace A')
    assert.notEqual(routerConflict.plannedFingerprint, routerConflict.attemptedFingerprint)
    assert.deepEqual(changed.items, original.items)
  } })
  const signal = new AbortController().signal
  for (const invalid of [[], [items[0], { ...items[0], goal: ' Check A ', attachmentIds: [] }], [...items, { ...items[0], goal: 'E' }]]) {
    await assert.rejects(delegation.create({ ...request, items: invalid }), { code: 'INVALID_INPUT' })
  }
  assert.deepEqual(await delegation.list(request.mainId), [])
  const single = { ...request, commandId: 'single', mainMessageId: 'single-request' }
  const first = await delegation.create({ ...single, ...items[0] })
  assert.equal((await delegation.create({ ...single, items: [items[0]] })).id, first.id)
  await delegation.route(first.id, signal)
  assert.equal((await delegation.plan(request.mainId, first.id)).items.length, 1)
  const brief = await delegation.create({ ...request, items })
  await delegation.route(brief.id, signal)
  const plan = await delegation.plan(request.mainId, brief.id)
  assert.equal(plan.status, 'accepted')
  assert.deepEqual(plan.conflict, routerConflict)
  assert.equal(new Set(plan.items.map(item => item.ticketId)).size, 4)
  const retry = await delegation.create({ ...request, items: items.toReversed().map(item => ({ ...item,
    goal: ' ' + item.goal, constraints: item.constraints + ' ', acceptanceCriteria: item.acceptanceCriteria + ' ', attachmentIds: [] })) })
  assert.deepEqual(retry, brief)
  await delegation.route(retry.id, signal)
  assert.deepEqual(await delegation.plan(request.mainId, brief.id), plan)
  let conflict
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(delegation.create({ ...request, items: [{ ...items[0], constraints: 'Allow edits.' }] }), error => {
      assert.equal(error.code, 'IDENTITY_CONFLICT')
      assert.equal(error.conflict.workBriefId, brief.id)
      assert.equal(error.conflict.sourceEventId, brief.sourceEventId)
      assert.notEqual(error.conflict.plannedFingerprint, error.conflict.attemptedFingerprint)
      assert.ok(error.message.includes(error.conflict.id))
      conflict ??= error.conflict
      assert.deepEqual(error.conflict, conflict)
      return true
    })
  }
  assert.deepEqual(await delegation.plan(request.mainId, brief.id), { ...plan, conflict })
  const cards = (await delegation.list(request.mainId)).filter(card => card.brief.id === brief.id)
  assert.deepEqual(cards.filter(card => card.planConflict).map(card => card.planConflict), [{ id: conflict.id,
    plannedFingerprint: conflict.plannedFingerprint, attemptedFingerprint: conflict.attemptedFingerprint }])
  assert.equal(created.length, 5)
  assert.equal(new Set(created).size, 5)
})

test('recovery fills an empty saved plan and accepts an already linked Ticket without creating it again', async t => {
  let attempt = 0
  const { request, items, created, delegation, restart, storage } = await planFixture(t, {
    async createTicket(db, brief, item) {
      if (++attempt === 1) throw new CoreError('STORAGE_UNAVAILABLE', 'Interrupted after saving the plan.')
      if (attempt === 2) {
        const link = { workBriefId: brief.id, workItemId: item.id, ticketId: 'original-ticket' }
        await db.transaction('personal', async tx => {
          await tx.insert('work-ticket', link.ticketId, link)
          await tx.insert('work-item-ticket', item.id, link)
        })
        throw new CoreError('COMMIT_UNKNOWN', 'Interrupted before accepting the receipt.')
      }
      return { ticketId: 'second-ticket' }
    },
  })
  const brief = await delegation.create({ ...request, items: items.slice(0, 2) })
  const signal = new AbortController().signal
  await assert.rejects(delegation.route(brief.id, signal), { code: 'STORAGE_UNAVAILABLE' })
  const planned = await delegation.plan(request.mainId, brief.id)
  assert.equal(planned.status, 'routing')
  assert.deepEqual(planned.items.map(item => item.ticketId), [undefined, undefined])
  assert.ok((await delegation.list(request.mainId)).every(card => card.brief.planned && !card.control))
  const next = restart()
  await assert.rejects(next.route(brief.id, signal), { code: 'COMMIT_UNKNOWN' })
  const [linked] = await next.list(request.mainId)
  assert.equal(linked.receipt.status, 'routing')
  assert.equal(linked.receipt.ticketId, 'original-ticket')
  assert.equal(linked.control, undefined)
  const recovered = restart()
  await recovered.route(brief.id, signal)
  await recovered.route(brief.id, signal)
  const final = await recovered.plan(request.mainId, brief.id)
  assert.equal(final.status, 'accepted')
  assert.deepEqual(final.items.map(item => item.id), planned.items.map(item => item.id))
  assert.deepEqual(final.items.map(item => item.ticketId), ['original-ticket', 'second-ticket'])
  assert.deepEqual(created, [planned.items[0].id, planned.items[0].id, planned.items[1].id])
  await storage.transaction('personal', async tx => {
    const original = await tx.get('work-ticket', 'original-ticket')
    await tx.replace('work-ticket', 'original-ticket', { ...original, workItemId: planned.items[1].id })
  })
  const cards = await recovered.list(request.mainId)
  assert.equal(cards[0].receipt.status, 'missing')
  assert.equal(cards[1].receipt.ticketId, 'second-ticket')
  await assert.rejects(recovered.route(brief.id, signal), { code: 'INCOMPLETE_STATE' })
  assert.equal(created.length, 3)
})

test('a partial work-plan commit survives restart and fills only the missing item', { timeout: 45000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-partial-'))
  const root = join(directory, 'workspace')
  await mkdir(root)
  const dispatches = []
  const workerStarts = []
  let planningTurns = 0

  async function* respond(options) {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) {
        yield* textResponse('The independent work update was recorded.')
        return
      }
      if (calls === 0) {
        yield* toolResponse('delegate_work', {
          items: [
            { goal: 'Write the recovery alpha note.', constraints: 'Write only recovery-alpha.txt.', acceptanceCriteria: 'Read recovery-alpha.txt back.' },
            { goal: 'Write the recovery beta note.', constraints: 'Write only recovery-beta.txt.', acceptanceCriteria: 'Read recovery-beta.txt back.' },
          ],
        })
        return
      }
      yield* textResponse('The Router accepted both items.')
      return
    }
    if (options.model === 'router') {
      if (!calls && options.tools.some(tool => tool.name === 'establish_work_plan')) planningTurns++
      if (!calls && text.includes('Accepted original request:')) dispatches.push(text)
      yield* routerResponse(options)
      return
    }
    const goal = goalFromWorkerPrompt(text)
    const file = goal.includes('alpha') ? 'recovery-alpha.txt' : 'recovery-beta.txt'
    if (!calls) workerStarts.push(file)
    if (calls === 0) yield* toolResponse('write_file', { path: file, text: `${file}\n` })
    else if (calls === 1) yield* toolResponse('read_file', { path: file })
    else if (calls === 2) yield* toolResponse('report_ready', {
      result: `${file} is complete.`, evidence: `Read ${file} back.`, artifacts: file,
    })
    else yield* textResponse('No result was recorded.')
  }

  const environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  let ticketInserts = 0
  const interrupted = {
    transaction(instanceId, operation) {
      return storage.transaction(instanceId, tx => operation({
        ...tx,
        insert: async (kind, key, value) => {
          if (kind === 'ticket' && ++ticketInserts >= 2) {
            throw new CoreError('STORAGE_UNAVAILABLE', 'Simulated outage after the first item committed.')
          }
          return tx.insert(kind, key, value)
        },
      }))
    },
    reconnect: () => storage.reconnect(), close: () => storage.close(),
  }
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }
  let engine = new Engine(interrupted, 'personal', source, { scanIntervalMs: 10, retryDelayMs: 1000 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close()
    await native.fiber.dispose(); await environment.close(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  const command = { instanceId: 'personal', commandId: 'partial-parallel', text: 'Write the recovery alpha and beta notes independently.' }
  await engine.sendMainMessage(command)
  await until(async () => {
    const history = await engine.getMainConversation({ instanceId: 'personal' })
    if (history.works.length !== 2) return false
    const plan = await engine.getMainWorkPlan({ instanceId: 'personal', workBriefId: history.works[0].brief.id })
    return ticketInserts >= 2 && plan.items.filter(item => item.receipt.status === 'accepted').length === 1
  }, 'one durable item before the second commit')
  const partialHistory = await engine.getMainConversation({ instanceId: 'personal' })
  const briefId = partialHistory.works[0].brief.id
  const partial = await engine.getMainWorkPlan({ instanceId: 'personal', workBriefId: briefId })
  const accepted = partial.items.find(item => item.receipt.status === 'accepted')
  const missing = partial.items.find(item => item.receipt.status === 'routing')
  assert.equal(partial.status, 'partial')
  assert.equal(partial.items.length, 2)
  assert.ok(accepted?.ticketId)
  assert.ok(missing && !missing.ticketId)
  assert.deepEqual((await engine.listTickets()).items.map(work => work.ticket.id), [accepted.ticketId])

  await engine.effects.stop()
  await engine.shutdown()
  engine = new Engine(storage, 'personal', source, { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()

  await until(async () => {
    const plan = await engine.getMainWorkPlan({ instanceId: 'personal', workBriefId: briefId })
    return plan.items.length === 2 && plan.items.every(item => item.receipt.status === 'accepted')
      && (await engine.listTickets()).items.length === 2
  }, 'the missing Ticket after restart')
  const recovered = await engine.getMainWorkPlan({ instanceId: 'personal', workBriefId: briefId })
  assert.equal(recovered.status, 'accepted')
  assert.equal(planningTurns, 1)
  assert.equal(recovered.sourceEventId, partial.sourceEventId)
  assert.deepEqual(recovered.items.map(item => item.id), partial.items.map(item => item.id))
  assert.deepEqual(recovered.items.find(item => item.id === accepted.id).receipt, accepted.receipt)
  assert.equal(recovered.conflict, undefined)
  assert.deepEqual(recovered.items.map(item => item.goal), partial.items.map(item => item.goal))
  assert.ok(recovered.items.find(item => item.id === missing.id)?.ticketId)
  assert.equal((await engine.getMainConversation({ instanceId: 'personal' })).messages.filter(message => message.role === 'user').length, 1)

  const ticketIds = (await engine.listTickets()).items.map(work => work.ticket.id).sort()
  await engine.sendMainMessage(command)
  await assert.rejects(engine.sendMainMessage({ ...command, text: 'Turn the same identity into a different plan.' }), { code: 'IDENTITY_CONFLICT' })
  assert.deepEqual((await engine.listTickets()).items.map(work => work.ticket.id).sort(), ticketIds)
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works
    .every(work => work.progress?.deliveries.some(item => item.state === 'sent')), 'two recovered deliveries')
  for (const ticketId of ticketIds) {
    assert.equal(dispatches.filter(text => text.includes(ticketId)).length, 1)
    assert.equal((await engine.conversation(ticketId)).assignmentHistory.length, 1)
  }
  assert.deepEqual(workerStarts.sort(), ['recovery-alpha.txt', 'recovery-beta.txt'])
})

test('a legacy single receipt stays addressable without a split or an invented execution', async t => {
  const { request, items, delegation, storage } = await planFixture(t)
  const brief = await delegation.create({ ...request, ...items[0] })
  await storage.transaction('personal', async tx => {
    const { requestedItems: _items, sourceEventId: _source, ...legacy } = brief
    await tx.replace('work-brief', brief.id, legacy)
    await tx.replace('work-receipt', brief.id, { version: 1, workBriefId: brief.id, status: 'accepted',
      ticketId: 'legacy-ticket', nextStep: 'Continue.', createdAt: brief.createdAt })
  })
  const [card] = await delegation.list(request.mainId)
  assert.equal(card.receipt.ticketId, 'legacy-ticket')
  assert.equal(card.brief.workItemId, brief.id)
  assert.equal(card.brief.planned, false)
  assert.equal(card.status, 'pending')
  assert.equal(card.progress, undefined)
  assert.deepEqual(await delegation.query(request.mainId, { workItemId: brief.id }), card)
  assert.deepEqual(await delegation.query(request.mainId, { workBriefId: brief.id }), card)
  await assert.rejects(delegation.query('another-main', { workItemId: brief.id }), { code: 'NOT_FOUND' })
})

test('a saved dispatch, an unavailable target and a pending assignment survive separate restarts', { timeout: 45000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'main-delegated-target-'))
  await mkdir(join(directory, 'workspace'))
  let online = false
  let workerStarts = 0
  let dispatches = 0
  const address = { instanceId: 'personal' }
  async function* respond(options) {
    const calls = completedToolCount(options)
    if (options.model === 'main') {
      if (calls || lastUserText(options).startsWith('[Work update]')) return yield* textResponse('Acknowledged.')
      return yield* toolResponse('delegate_work', { goal: 'Create check.txt.', constraints: 'Use the selected workplace only.',
        acceptanceCriteria: 'Read check.txt back.' })
    }
    if (options.model === 'router') {
      if (!calls && lastUserText(options).includes('Accepted original request:')) dispatches++
      return yield* routerResponse(options)
    }
    if (!calls) {
      workerStarts++
      return yield* toolResponse('write_file', { path: 'check.txt', text: 'done' })
    }
    if (calls === 1) return yield* toolResponse('read_file', { path: 'check.txt' })
    if (calls === 2) return yield* toolResponse('report_ready', { result: 'Created check.txt.', evidence: 'Read done from check.txt.', artifacts: 'check.txt' })
    yield* textResponse('Finished.')
  }
  const { engine, restart } = await startDelegationHost(t, directory, respond, { configureEnvironment(environment) {
    const probe = environment.probe.bind(environment)
    environment.probe = async (...args) => {
      const facts = await probe(...args)
      return online ? facts : { ...facts, online: false, reason: 'Workspace offline for maintenance' }
    }
  } })
  await engine.sendMainMessage({ ...address, commandId: 'one-delegation', text: 'Create and verify check.txt.' })
  let dispatch
  await until(async () => {
    dispatch = (await engine.effects.list()).items.find(effect => effect.payload.type === 'request-accepted')
    if (!dispatch) await engine.effects.drain()
    return !!dispatch
  }, 'dispatch queued')
  const [accepted] = (await engine.getMainConversation(address)).works
  const { ticketId } = accepted.receipt
  assert.equal(dispatch.payload.ticketId, ticketId)
  assert.equal(dispatches, 0)
  assert.equal(accepted.control.assignment, undefined)
  const { engine: offline } = await restart()
  await offline.effects.resume()
  assert.equal((await offline.effects.receipt(dispatch.id, dispatch.generation)).state, 'done')
  const [waiting] = (await offline.getMainConversation(address)).works
  assert.equal(waiting.brief.workItemId, accepted.brief.workItemId)
  assert.equal(waiting.receipt.ticketId, ticketId)
  assert.equal(waiting.progress.reason, 'environment-waiting')
  assert.equal(waiting.control.assignment, undefined)
  assert.equal(waiting.outcome.summary, 'Waiting for an execution environment')
  assert.equal(waiting.outcome.evidence, waiting.executionSelection.reason)
  assert.match(waiting.outcome.evidence, /offline/u)
  const { engine: retrying } = await restart()
  await retrying.effects.resume()
  assert.equal((await retrying.conversation(ticketId)).assignmentHistory.length, 0)
  assert.equal(workerStarts, 0)
  online = true
  const retry = { ticketId, commandId: 'retry-environment' }
  await retrying.retryExecutionTarget(retry)
  const [pending] = (await retrying.getMainConversation(address)).works
  assert.equal(pending.control.assignment.state, 'pending')
  assert.equal(pending.status, 'pending')
  assert.equal(pending.outcome, undefined)
  assert.equal(pending.progress.running, false)
  const { engine: assigned } = await restart()
  await assigned.retryExecutionTarget(retry)
  await until(async () => {
    await assigned.effects.drain()
    return (await assigned.getMainConversation(address)).works[0].progress.deliveries.some(item => item.state === 'sent')
  }, 'the original assignment to finish')
  const [finished] = (await assigned.getMainConversation(address)).works
  assert.equal(finished.brief.workItemId, accepted.brief.workItemId)
  assert.equal(finished.receipt.ticketId, ticketId)
  assert.equal(finished.progress.report.assignmentId, pending.control.assignment.id)
  assert.deepEqual((await assigned.conversation(ticketId)).assignmentHistory.map(item => item.id), [pending.control.assignment.id])
  assert.equal(dispatches, 1)
  assert.equal(workerStarts, 1)
})

test('a routing WorkBrief from R5-02 gains one durable source identity before its split', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-legacy-brief-'))
  const root = join(directory, 'workspace')
  await mkdir(root)

  async function* respond(options) {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) {
        yield* textResponse('The migrated work is complete.')
        return
      }
      if (calls === 0) {
        yield* toolResponse('delegate_work', {
          goal: 'Create migrated legacy work.', constraints: 'Write only legacy.txt.',
          acceptanceCriteria: 'Read legacy.txt back before success.',
        })
        return
      }
      yield* textResponse('The work plan is routing.')
      return
    }
    if (options.model === 'router') {
      yield* routerResponse(options)
      return
    }
    if (calls === 0) yield* toolResponse('write_file', { path: 'legacy.txt', text: 'legacy migrated\n' })
    else if (calls === 1) yield* toolResponse('read_file', { path: 'legacy.txt' })
    else if (calls === 2) yield* toolResponse('report_ready', { result: 'Migrated legacy work.', evidence: 'Read legacy.txt back.', artifacts: 'legacy.txt' })
    else yield* textResponse('No result was recorded.')
  }

  const environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close()
    await native.fiber.dispose(); await environment.close(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  await engine.openMain({ instanceId: 'personal' })
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'legacy-brief', text: 'Create the migrated legacy work.' })
  const routing = await engine.getMainConversation({ instanceId: 'personal' })
  const briefId = routing.works[0].brief.id
  await storage.transaction('personal', async tx => {
    const brief = await tx.get('work-brief', briefId)
    delete brief.sourceEventId
    delete brief.requestedItems
    await tx.replace('work-brief', briefId, brief)
  })
  engine.effects.start()

  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works.some(work => work.outcome?.status === 'success'), 'legacy routing migration')
  const plan = await engine.getMainWorkPlan({ instanceId: 'personal', workBriefId: briefId })
  assert.equal(plan.sourceEventId, `main-work-source:${briefId}`)
  assert.equal(plan.items.length, 1)
  assert.equal(plan.items[0].receipt.status, 'accepted')
  assert.equal(await readFile(join(root, 'legacy.txt'), 'utf8'), 'legacy migrated\n')
})

test('a Worker result hydrates a missing accepted receipt before notifying Main', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-main-receipt-race-'))
  const root = join(directory, 'workspace')
  await mkdir(root)
  const updates = []

  async function* respond(options) {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) {
        updates.push(JSON.parse(text.split('\n').at(-1)))
        yield* textResponse('The verified receipt was recorded.')
        return
      }
      if (calls === 0) {
        yield* toolResponse('delegate_work', {
          goal: 'Create receipt-race.txt.', constraints: 'Write only receipt-race.txt.',
          acceptanceCriteria: 'Read receipt-race.txt back before success.',
        })
        return
      }
      yield* textResponse('The work plan is routing.')
      return
    }
    if (options.model === 'router') {
      yield* routerResponse(options)
      return
    }
    if (calls === 0) yield* toolResponse('write_file', { path: 'receipt-race.txt', text: 'receipt race complete\n' })
    else if (calls === 1) yield* toolResponse('read_file', { path: 'receipt-race.txt' })
    else if (calls === 2) yield* toolResponse('report_ready', {
      result: 'Completed despite a delayed receipt.', evidence: 'Read receipt-race.txt back.', artifacts: 'receipt-race.txt',
    })
    else yield* textResponse('No result was recorded.')
  }

  const environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  let failAcceptedReceipt = true
  const interrupted = {
    transaction(instanceId, operation) {
      return storage.transaction(instanceId, tx => operation({
        ...tx,
        replace: async (kind, key, value) => {
          if (failAcceptedReceipt && kind === 'work-receipt' && value?.status === 'accepted' && value?.workItemId) {
            failAcceptedReceipt = false
            throw new CoreError('STORAGE_UNAVAILABLE', 'Simulated accepted-receipt outage.')
          }
          return tx.replace(kind, key, value)
        },
      }))
    },
    reconnect: () => storage.reconnect(), close: () => storage.close(),
  }
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(interrupted, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 500 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close()
    await native.fiber.dispose(); await environment.close(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'receipt-race', text: 'Create the receipt race file.' })
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works.some(work => work.outcome?.status === 'success'), 'the Worker result')
  await until(async () => updates.some(update => update.outcome?.status === 'success'), 'the verified Main update')
  const success = updates.find(update => update.outcome?.status === 'success')
  assert.equal(success.receipt.status, 'accepted')
  assert.equal(success.receipt.ticketId, success.outcome.ticketId)
  assert.equal(await readFile(join(root, 'receipt-race.txt'), 'utf8'), 'receipt race complete\n')
})
