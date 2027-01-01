import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { join } from 'node:path'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { reviewSources } from './preparation-review-sources.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'

const [{ Subagents }, { mountSessionPersistence }, { Engine }, { NativeSessions }] =
  await reviewSources('subagents', 'session-persistence', 'engine', 'native-sessions')

const key = record => JSON.stringify(['subagent', record.ticketId]) + ':' + record.id
const transaction = (store, operation) => store.transaction('test', operation)
const reservations = (store, runtime, ticket = 'room', assignment) =>
  transaction(store, tx => runtime.reservations(tx, ticket, assignment))

async function until(check) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await check()) return
    await sleep(10)
  }
  assert.fail('The child did not reach its expected state.')
}

async function fixture(t, options = {}) {
  const store = memoryStorage()
  const sessionStore = memoryStorage()
  const native = await nativeContext(undefined, options.respond ?? function* () {
    yield* textResponse('evidence', { inputTokens: 12, outputTokens: 3 })
  }, { persistence: { name: 'child-session-memory', apply: ctx => mountSessionPersistence(ctx, sessionStore, 'child-memory') } })
  const parents = []
  const relays = []
  const runtimes = []
  const runtime = (token, context = native) => {
    const children = new Subagents(context, store, 'test', token, { cleanupMs: 100, ...options.limits }, options.now)
    children.setHandlers({
      settled() { assert.fail('Expected a transactional relay') },
      deadline() { assert.fail('Expected a transactional relay') },
      async settledIn(tx, record) {
        await tx.insert('effect-key', record.id, { ticketId: record.ticketId, generation: record.generation })
        relays.push(record.id)
      },
    })
    runtimes.push(children)
    return children
  }
  const owner = runtime('original', {
    get: name => native.get(name), sessions: native.sessions,
    agents: {
      get: id => native.agents.get(id),
      withInitiator: (parent, create) => native.agents.withInitiator(parent, create),
      create: async request => {
        const handle = await native.agents.create(request)
        return options.wrap ? options.wrap(handle) : handle
      },
    },
  })
  t.after(async () => {
    options.release?.()
    for (const children of runtimes) await children.shutdown()
    for (const parent of parents) await parent.dispose()
    await native.fiber.dispose()
  })
  const worker = async (ticketId = 'room', cwd = process.cwd()) => {
    const parent = await native.agents.create({ sessionId: 'worker-' + ticketId, meta: { cwd },
      agentOptions: { provider: 'mock', model: 'worker' } })
    parents.push(parent)
    const assignmentId = 'assignment-' + ticketId
    const environmentId = 'env-' + ticketId
    const generation = 'generation-' + ticketId
    const mandateId = 'mandate-' + ticketId
    await transaction(store, async tx => {
      await tx.insert('ticket', ticketId, { id: ticketId, state: 'open', mandateId })
      await tx.insert('assignment', ticketId, { id: assignmentId, generation, state: 'running',
        sessionId: parent.agent.id, environment: { id: environmentId } })
    })
    const scope = { parent: parent.agent, cwd, environmentId, mandateId, configurationRevision: 7,
      model: { provider: 'mock', model: 'worker' }, tools: options.tools ?? [], recordUse: options.recordUse ?? (async () => {}),
      async authorize(tx) {
        const assignment = await tx.get('assignment', ticketId)
        if (assignment.state !== 'running' || assignment.generation !== generation) throw new Error('Old Worker')
      },
      async guard() { await options.guard?.() },
    }
    const start = (id, children = owner) => transaction(store, tx => children.start(tx, {
      id, ticketId, assignmentId, generation, mandateId, task: 'inspect ' + id, scope,
    }))
    return { start, scope }
  }
  return { store, native, runtime, owner, worker, relays }
}

async function restore(store, record, changes = {}) {
  const interrupted = { ...record, phase: 'running', ...changes }
  await transaction(store, async tx => {
    await tx.replace('subagent', key(record), interrupted)
    await tx.remove('effect-key', record.id)
    await tx.remove('background', JSON.stringify(['subagent-history', record.ticketId]))
  })
}

test('a replacement Host settles only the exact Pi attempt and retains the interrupted write without launching it again', async t => {
  const [{ UsageBudgets }] = await reviewSources('usage-budgets')
  const { owner, worker, runtime, store, relays } = await fixture(t)
  const { start } = await worker()
  const entry = await start('usage-case')
  const now = () => entry.startedAt + 1
  const budgets = new UsageBudgets(store, 'test', [], now)
  await budgets.dispatch('usage-budget-save', { instanceId: 'test', commandId: 'execution-cost', expectedRevision: 0,
    level: 'purpose', targetId: 'delegation', period: 'lifetime', limits: { calls: 4 } })
  const { ticketId, sessionId, messageId, provider, model } = entry
  const request = { ticketId, sessionId, messageId, provider, model, piChildId: entry.id,
    role: 'subagent', purpose: 'delegation', lane: 'foreground', inputTokens: 40, outputTokens: 100, durationMs: 5000 }
  for (const requestId of ['first', 'second', 'unobserved']) await budgets.reserve({ ...request, requestId })
  const usage = { calls: 1, reportedCalls: 1, inputTokens: 7, outputTokens: 3, totalTokens: 10,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
  const call = { callId: 'first', seq: 1, at: now(), elapsedMs: 12, messageId, provider, model, usage }
  const operations = [{ id: 'request-1', tool: 'write_file', state: 'pending', startedAt: now(), parameterDigest: 'retained' }]
  await restore(store, entry, { engine: 'pi', operations, usage, usageCalls: [call,
    { ...call, callId: 'second', seq: 2, provider: 'changed' }] })
  const restarted = runtime('replacement')
  const after = new UsageBudgets(store, 'test', [], now)
  assert.deepEqual(await after.reconcile(), { settled: 1, unresolved: 2 })
  assert.deepEqual(await after.reconcile(), { settled: 0, unresolved: 2 })
  const balance = (await after.list()).budgets[0]
  assert.equal(balance.used.tokens, 10)
  assert.equal(balance.used.calls, 1)
  assert.equal(balance.reserved.calls, 2)
  await restarted.recover()
  const view = await restarted.view(ticketId, entry.id)
  assert.equal(view.state, 'unknown')
  assert.deepEqual(view.operations, [{ id: 'request-1', tool: 'write_file', state: 'pending', startedAt: now() }])
  assert.equal((await reservations(store, restarted)).length, 1)
  assert.deepEqual(relays, [])
  owner.abandon(entry.id)
})

test('native Session events identify a single child turn, its usage and its original Worker after restart', async t => {
  const { owner, worker, native, store, runtime, relays } = await fixture(t)
  const { scope, start } = await worker()
  const record = await start('read')
  const budgets = []
  owner.configureBudgets({ async reserve(request) { budgets.push(request); return 'usage' },
    async settle(id, usage) { assert.equal(id, 'usage'); assert.equal(usage.totalTokens, 15) } })
  owner.attach(record, scope)
  owner.attach(record, scope)
  await until(async () => (await owner.view('room', 'read')).settled)
  const child = await owner.view('room', 'read')
  assert.equal(child.state, 'completed', JSON.stringify(child))
  assert.equal(child.parentSessionId, scope.parent.id)
  assert.equal(child.cwd, scope.cwd)
  assert.equal(child.configurationRevision, 7)
  assert.equal(child.provider, 'mock')
  assert.equal(child.model, 'worker')
  assert.equal(child.messageId, record.messageId)
  assert.equal(child.usage.totalTokens, 15)
  assert.equal(child.deadlineAt - child.startedAt, 600000)
  assert.equal(budgets.length, 1)
  assert.equal(budgets[0].messageId, record.messageId)
  assert.equal(native.agents.get(record.sessionId), undefined)
  const writer = await native.sessionPersistence.open(record.sessionId, 'write')
  const { events } = await writer.read()
  assert.deepEqual(events.filter(event => ['turn/start', 'user/message', 'assistant/message', 'turn/end'].includes(event.type))
    .map(event => event.type), ['turn/start', 'user/message', 'assistant/message', 'turn/end'])
  assert.equal(events.find(event => event.type === 'user/message').data.id, record.messageId)
  assert.deepEqual(relays, ['read'])
  await restore(store, record)
  relays.length = 0
  const restarted = runtime('replacement')
  try {
    await restarted.recover()
    assert.equal((await restarted.view('room', 'read')).state, 'unknown')
    assert.equal((await reservations(store, restarted)).length, 1)
    assert.deepEqual(relays, [])
  } finally { await writer.close() }
  await Promise.all([restarted.list('room'), restarted.recover(), restarted.view('room', 'read')])
  const restored = await restarted.view('room', 'read')
  assert.equal(restored.state, 'completed')
  assert.equal(restored.result.text, 'evidence')
  assert.deepEqual(restored.usage, child.usage)
  assert.ok(restored.cleanupConfirmedAt >= restored.startedAt)
  assert.deepEqual(relays, ['read'])
  assert.deepEqual(await reservations(store, restarted), [])
})

test('registration survives a concurrent read, the third start and nested delegation are rejected before creation', async t => {
  const { owner, worker, store, native, runtime } = await fixture(t)
  const { start, scope } = await worker()
  const first = await start('first')
  const attempts = await Promise.allSettled([start('second'), start('third')])
  assert.deepEqual(attempts.map(result => result.status), ['fulfilled', 'rejected'])
  assert.equal(attempts[1].reason.code, 'SUBAGENT_BUDGET')
  scope.tools.push({ name: 'delegate_subagent' })
  await assert.rejects(start('nested'), { code: 'SUBAGENT_DEPTH' })
  assert.equal((await reservations(store, owner)).length, 2)
  assert.equal((await owner.view('room', first.id)).phase, 'registered')
  await transaction(store, tx => owner.requestCancel(tx, { ...first, reason: 'stop' }))
  const restarted = runtime('next')
  await restarted.recover()
  assert.equal((await restarted.view('room', first.id)).state, 'cancelled')
  assert.equal((await restarted.view('room', 'second')).state, 'failed')
  assert.deepEqual(await reservations(store, restarted), [])
  assert.equal(await native.sessionPersistence.stat(first.sessionId), undefined)
})

test('cleanup timeout retains the previous Assignment and its result while another Worker progresses', async t => {
  const gate = Promise.withResolvers()
  const disposing = Promise.withResolvers()
  let disposals = 0
  const { owner, worker, runtime, store, relays } = await fixture(t, {
    limits: { maxPerTicket: 1 }, release: gate.resolve,
    wrap(handle) {
      if (handle.agent.session.header.parentSession !== 'worker-room') return handle
      return { agent: handle.agent, async dispose() {
        disposals++
        disposing.resolve()
        await gate.promise
        await handle.dispose()
      } }
    },
  })
  const room = await worker()
  const lab = await worker('lab', join(process.cwd(), 'test'))
  const first = await room.start('held')
  owner.attach(first, room.scope)
  await disposing.promise
  const pending = await owner.view('room', first.id)
  assert.equal(pending.phase, 'cleanup')
  assert.equal(pending.outcome.result.text, 'evidence')
  assert.equal(pending.result, undefined)
  assert.equal(pending.settled, false)
  const restarted = runtime('after-result')
  assert.equal((await restarted.view('room', first.id)).settled, false)
  await transaction(store, tx => owner.requestCancelAssignment(tx, { ticketId: 'room', assignmentId: first.assignmentId, reason: 'assignment-ended' }))
  const keepAlive = sleep(125)
  assert.deepEqual(await owner.stopChildren([first.id]), [])
  await transaction(store, tx => owner.markUnconfirmed(tx, first))
  await owner.finishStopped([first.id])
  await keepAlive
  await transaction(store, tx => owner.confirmCancelled(tx, first))
  assert.equal((await owner.view('room', first.id)).state, 'unknown')
  assert.equal((await reservations(store, owner, 'room', first.assignmentId))[0].generation, first.generation)
  assert.deepEqual(await reservations(store, owner, 'room', 'replacement'), [])
  await assert.rejects(room.start('too-early'), { code: 'SUBAGENT_BUDGET' })
  const other = await lab.start('independent')
  owner.attach(other, lab.scope)
  await until(async () => (await owner.view('lab', other.id)).succeeded)
  assert.deepEqual(relays, ['independent'])
  assert.equal((await reservations(store, owner)).length, 1)
  gate.resolve()
  await until(async () => (await owner.view('room', first.id)).settled)
  const late = await restarted.view('room', first.id)
  assert.equal(late.state, 'cancelled')
  assert.equal(late.cancelReason, 'assignment-ended')
  assert.equal(late.outcome.result.text, 'evidence')
  assert.equal(late.result, undefined)
  assert.deepEqual(await reservations(store, restarted), [])
  assert.equal(disposals, 1)
  assert.deepEqual(relays, ['independent'])
})

test('cancellation while creating or recording the route never sends the queued task', async t => {
  for (const step of ['create', 'recordUse']) await t.test(step, async t => {
    const gate = Promise.withResolvers()
    const reached = Promise.withResolvers()
    let requests = 0
    let disposed = 0
    const pause = async () => { reached.resolve(); await gate.promise }
    const { owner, worker, store, relays } = await fixture(t, {
      release: gate.resolve,
      respond: function* () { requests++; yield* textResponse('must not run') },
      recordUse: step === 'recordUse' ? pause : undefined,
      async wrap(handle) {
        if (step === 'create') await pause()
        return { agent: handle.agent, async dispose() { disposed++; await handle.dispose() } }
      },
    })
    const { scope, start } = await worker()
    const child = await start('pending')
    owner.attach(child, scope)
    await reached.promise
    const cancel = reason => transaction(store, tx => owner.requestCancel(tx, { ...child, reason }))
    await cancel('human')
    assert.equal((await cancel('worker')).cancelReason, 'human')
    assert.equal((await owner.view('room', child.id)).state, 'cancelling')
    const stop = owner.stopChildren([child.id, child.id])
    gate.resolve()
    assert.deepEqual(await stop, [child.id])
    await transaction(store, tx => owner.confirmCancelled(tx, child))
    await owner.finishStopped([child.id])
    assert.equal((await owner.view('room', child.id)).state, 'cancelled')
    assert.deepEqual(await reservations(store, owner), [])
    assert.equal(requests, 0)
    assert.equal(disposed, 1)
    assert.deepEqual(relays, [])
  })
})

for (const revoked of ['generation', 'mandate', 'assignment', 'stop']) {
  test('late work loses tool and model authority after a parent change to ' + revoked, async t => {
    const gate = Promise.withResolvers()
    const entered = Promise.withResolvers()
    let writes = 0
    let calls = 0
    const { owner, worker, store, relays } = await fixture(t, {
      release: gate.resolve,
      tools: [{ name: 'write_file', description: 'Write a file.', parameters: {}, async execute() { writes++; return 'wrote' } }],
      respond: async function* () {
        calls++
        entered.resolve()
        await gate.promise
        if (calls === 1) yield* toolResponse('write_file', {})
        else yield* textResponse('late')
      },
    })
    const { start, scope } = await worker()
    const record = await start('revoked')
    owner.attach(record, scope)
    await entered.promise
    await transaction(store, async tx => {
      const current = await tx.get('assignment', 'room')
      const ticket = await tx.get('ticket', 'room')
      if (revoked === 'generation') await tx.replace('assignment', 'room', { ...current, generation: 'successor' })
      if (revoked === 'assignment') await tx.replace('assignment', 'room', { ...current, state: 'ended' })
      if (revoked === 'mandate') await tx.replace('ticket', 'room', { ...ticket, mandateId: 'revoked' })
      if (revoked === 'stop') await tx.replace('ticket', 'room', { ...ticket, constraint: { kind: 'stopped' } })
    })
    await assert.rejects(start('second'), /Old Worker|delegating Worker/u)
    gate.resolve()
    await until(async () => (await owner.view('room', record.id)).settled)
    assert.equal(writes, 0)
    assert.equal(calls, 1)
    assert.deepEqual(relays, [])
    assert.deepEqual((await owner.view('room', record.id)).tools, ['write_file'])
  })
}

test('a failed native turn and a legacy child recover only from matching input and parent evidence', async t => {
  const { owner, worker, store, relays, runtime } = await fixture(t, {
    respond: function* (options) {
      const text = options.messages.find(message => message.role === 'user').content[0].text
      if (text === 'inspect failure') throw new Error('failed child')
      yield* textResponse('confirmed legacy result')
    },
  })
  const { start, scope } = await worker()
  const failed = await start('failure')
  const legacy = await start('legacy')
  owner.attach(failed, scope)
  owner.attach(legacy, scope)
  await until(async () => (await owner.list('room')).every(child => child.settled))
  const restarted = runtime('new')
  await restore(store, failed)
  await restore(store, legacy, { messageId: 'wrong-id' })
  relays.length = 0
  await restarted.recover()
  assert.equal((await restarted.view('room', 'failure')).state, 'failed')
  assert.equal((await restarted.view('room', 'legacy')).state, 'unknown')
  assert.deepEqual(relays, ['failure'])
  await restore(store, legacy, { parentSessionId: 'wrong-parent' })
  assert.equal((await restarted.view('room', 'legacy')).state, 'unknown')
  const old = { phase: undefined, messageId: undefined, parentSessionId: undefined, cwd: undefined, state: 'unknown', finishedAt: 42 }
  await restore(store, legacy, { ...old, task: 'other task' })
  const unverified = await restarted.view('room', 'legacy')
  assert.equal(unverified.finishedAt, undefined)
  assert.equal(unverified.state, 'unknown')
  await restore(store, legacy, old)
  const confirmed = await restarted.view('room', 'legacy')
  assert.equal(confirmed.state, 'completed')
  assert.equal(confirmed.result.text, 'confirmed legacy result')
  assert.deepEqual(relays, ['failure', 'legacy'])
})

test('native failed attempts retain reported usage without publishing their partial text as a completed answer', async t => {
  const { owner, worker, native } = await fixture(t, {
    respond: function* () {
      for (const chunk of textResponse('Incomplete response', { inputTokens: 6, outputTokens: 2 })) {
        if (chunk.type === 'finish') throw new Error('The controlled provider stream stopped.')
        yield chunk
      }
    },
  })
  const sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  t.after(() => sessions.close())
  const { start, scope } = await worker()
  const charges = []
  owner.configureBudgets({ async reserve(request) { return request.requestId }, async settle(id, usage) { charges.push({ id, usage }) } })
  const record = await start('failed-stream')
  owner.attach(record, scope)
  await until(async () => (await owner.view('room', record.id)).settled)
  const failed = await owner.view('room', record.id)
  assert.equal(failed.state, 'failed')
  assert.equal(failed.result.text, '')
  assert.equal(failed.usage.totalTokens, 8)
  assert.equal(failed.usage.calls, 1)
  assert.equal(charges.length, 1)
  assert.deepEqual(charges[0].usage, failed.usage)
  const snapshot = await sessions.readUsageSnapshot(failed.sessionId, { calls: true, hourly: true })
  assert.equal(snapshot.calls.length, 1)
  assert.equal(snapshot.calls[0].messageId, record.messageId)
  assert.deepEqual(snapshot.calls[0].usage, failed.usage)
  assert.deepEqual(snapshot.buckets[0].usage, failed.usage)
  assert.deepEqual(snapshot.usage, failed.usage)
})

test('a native output limit keeps bounded partial evidence and a refused budget sends no additional request', async t => {
  let calls = 0
  const { owner, worker, relays, runtime } = await fixture(t, {
    limits: { maxResultBytes: 256 },
    respond: function* () {
      calls++
      for (const event of textResponse('证'.repeat(100), { inputTokens: 5, outputTokens: 100 })) {
        yield event.type === 'finish' ? { type: 'finish', reason: { kind: 'max-tokens' } } : event
      }
    },
  })
  const { start, scope } = await worker()
  const charges = []
  owner.configureBudgets({
    async reserve(request) {
      if (charges.length) throw new Error('No model calls remain in this Ticket.')
      return request.requestId
    },
    async settle(id, usage) { charges.push({ id, usage }) },
  })
  const partial = await start('partial')
  owner.attach(partial, scope)
  await until(async () => (await owner.view('room', partial.id)).settled)
  const result = await owner.view('room', partial.id)
  assert.equal(result.state, 'failed')
  assert.match(result.reason, /output-token limit/u)
  assert.deepEqual(result.result, { text: '证'.repeat(85), truncated: true })
  assert.equal(result.usage.totalTokens, 105)
  assert.equal(result.succeeded, false)
  const refused = await start('refused')
  owner.attach(refused, scope)
  await until(async () => (await owner.view('room', refused.id)).settled)
  const blocked = await owner.view('room', refused.id)
  assert.equal(blocked.state, 'failed')
  assert.equal(blocked.usage.calls, 0)
  assert.ok(result.cleanupConfirmedAt && blocked.cleanupConfirmedAt)
  const restarted = runtime('new-host')
  await restarted.recover()
  assert.deepEqual(await restarted.view('room', result.id), result)
  assert.deepEqual(await restarted.view('room', blocked.id), blocked)
  assert.deepEqual(relays, ['partial', 'refused'])
  assert.equal(calls, 1)
  assert.equal(charges.length, 1)
  assert.equal(charges[0].usage.totalTokens, 105)
})

test('a lost legacy cancellation stays reserved outside the 100-row display window and across an index rebuild', async t => {
  const { store, worker, runtime } = await fixture(t, { limits: { maxPerTicket: 1 } })
  const { start } = await worker()
  const first = await start('oldest')
  const archived = Array.from({ length: 110 }, (_, i) => ({ ...first, id: 'done-' + i, startedAt: first.startedAt + i + 1, state: 'completed' }))
  await transaction(store, async tx => {
    await tx.replace('subagent', key(first), { ...first, phase: undefined, messageId: undefined,
      state: 'unknown', cancelReason: 'stop', finishedAt: first.startedAt + 1 })
    for (const row of archived) await tx.insert('subagent', key(row), row)
    await tx.remove('background', JSON.stringify(['background', 'room']))
    await tx.replace('background', JSON.stringify(['subagent-history', 'room']), { ticketId: 'room', ids: archived.slice(-100).map(row => row.id) })
  })
  const restarted = runtime('new')
  assert.equal(await transaction(store, tx => restarted.hasActive(tx, 'room', first.assignmentId)), true)
  const rows = await restarted.list('room')
  assert.equal(rows.length, 100)
  assert.equal(rows[0].id, first.id)
  assert.equal(rows[0].finishedAt, undefined)
  assert.equal(rows.at(-1).id, archived.at(-1).id)
  assert.deepEqual(await transaction(store, tx => restarted.requestCancelTicket(tx, { ticketId: 'room', reason: 'stop' })), [first.id])
  assert.deepEqual(await restarted.stopChildren([first.id]), [])
  await restarted.finishStopped([first.id])
  await assert.rejects(start('replacement', restarted), { code: 'SUBAGENT_BUDGET' })
  assert.equal((await reservations(store, restarted)).length, 1)
})

test('a registration already past deadline never creates an Agent or dispatches twice', async t => {
  let now = 100
  const { owner, worker, native, relays } = await fixture(t, { now: () => now })
  const { start, scope } = await worker()
  const record = await start('expired')
  now = record.deadlineAt
  owner.attach(record, scope)
  await until(async () => (await owner.view('room', record.id)).settled)
  assert.equal((await owner.view('room', record.id)).cancelReason, 'deadline')
  assert.equal(await native.sessionPersistence.stat(record.sessionId), undefined)
  assert.deepEqual(relays, ['expired'])
})

test('an explicitly enabled second level inherits the deadline and returns only to its direct parent', async t => {
  let now = 5000
  const requests = []
  const charged = []
  const { worker, native, owner, store, relays } = await fixture(t, {
    limits: { maxDepth: 2 }, now: () => now,
    respond: function* (options) {
      const input = options.messages.find(message => message.role === 'user').content[0].text
      requests.push({ input, tools: options.tools?.map(tool => tool.name) ?? [], sessionId: options.sessionId })
      if (input === 'inspect parent' && !options.messages.some(message => message.role === 'tool')) {
        now += 125
        yield* toolResponse('delegate_subagent', { task: 'inspect leaf' }, 'branch')
      } else if (input === 'inspect leaf') yield* textResponse('leaf conclusion', { inputTokens: 8, outputTokens: 3 })
      else {
        assert.ok(JSON.stringify(options.messages.at(-1)).includes('leaf conclusion'))
        yield* textResponse('parent conclusion', { inputTokens: 18, outputTokens: 4 })
      }
    },
  })
  owner.configureBudgets({ async reserve(request) { return request.requestId }, async settle(id) { charged.push(id) } })
  const { scope, start } = await worker()
  const parent = await start('parent')
  owner.attach(parent, scope)
  await until(async () => (await owner.view('room', parent.id)).settled)
  const rows = await owner.list('room')
  assert.equal(rows.length, 2, JSON.stringify(requests))
  const [root, leaf] = rows
  assert.equal(root.depth, 1)
  assert.equal(leaf.depth, 2)
  assert.equal(leaf.parentId, parent.id)
  assert.equal(leaf.parentSessionId, root.sessionId)
  assert.equal(leaf.deadlineAt, root.deadlineAt)
  assert.equal(leaf.deadlineAt - leaf.startedAt, 600000 - 125)
  assert.equal(leaf.environmentId, root.environmentId)
  assert.equal(leaf.generation, root.generation)
  assert.equal(leaf.mandateId, root.mandateId)
  assert.equal(leaf.cwd, root.cwd)
  assert.equal((await native.sessionPersistence.stat(leaf.sessionId)).header.delegationDepth, 2)
  assert.ok(requests[0].tools.includes('delegate_subagent'))
  assert.equal(requests[1].tools.includes('delegate_subagent'), false)
  assert.equal(leaf.usage.totalTokens, 11)
  assert.equal(root.result.text, 'parent conclusion')
  assert.equal(charged.length, 3)
  assert.equal(new Set(charged).size, 3)
  assert.deepEqual(relays, [root.id])
  assert.deepEqual(await reservations(store, owner), [])
  assert.equal(await transaction(store, async tx => owner.getForWorker(tx, { ...await tx.get('assignment', 'room'), ticketId: 'room' }, leaf.id, true)), undefined)
})

test('a missing descendant cleanup holds both slots until the child and then its parent reconcile', async t => {
  const blocked = Promise.withResolvers()
  const inCleanup = Promise.withResolvers()
  const { owner, worker, runtime, store, relays } = await fixture(t, {
    limits: { maxDepth: 2 }, release: blocked.resolve,
    respond: function* (options) {
      if (options.messages[0]?.role !== 'tool' && !options.messages.some(message => message.role === 'tool')
        && options.messages.some(message => message.role === 'user' && message.content[0].text === 'inspect top')) {
        yield* toolResponse('delegate_subagent', { task: 'leaf' }, 'branch')
      } else yield* textResponse('conclusion')
    },
    wrap(handle) {
      if (handle.agent.session.header.delegationDepth !== 2) return handle
      return { agent: handle.agent, async dispose() { inCleanup.resolve(); await blocked.promise; await handle.dispose() } }
    },
  })
  const { scope, start } = await worker()
  const parent = await start('top')
  owner.attach(parent, scope)
  await inCleanup.promise
  const restarted = runtime('replacement')
  await transaction(store, tx => owner.requestCancel(tx, { ...parent, reason: 'human' }))
  const keepAlive = sleep(150)
  assert.deepEqual(await owner.stopChildren([parent.id]), [])
  await keepAlive
  assert.equal((await reservations(store, restarted)).length, 2)
  await assert.rejects(start('too-early'), { code: 'SUBAGENT_BUDGET' })
  blocked.resolve()
  await until(async () => (await reservations(store, restarted)).length === 0)
  assert.deepEqual((await restarted.list('room')).map(child => child.state), ['cancelled', 'cancelled'])
  assert.deepEqual(relays, [])
})

test('Engine delegates to two native Sessions and only the original Workers receive their evidence', { timeout: 15000 }, async t => {
  const store = memoryStorage()
  const sessionStore = memoryStorage()
  const received = []
  const requests = new Map()
  const native = await nativeContext(undefined, function* (options) {
    if (options.model === 'router') { yield* routerResponse(options); return }
    const user = options.messages.findLast(message => message.role === 'user')
    const text = user.content.find(part => part.type === 'text').text
    if (options.sessionId.startsWith('subagent-')) {
      requests.set(options.sessionId, options.tools.map(tool => tool.name).sort())
      yield* textResponse('Checked ' + text, { inputTokens: 11, outputTokens: 4 })
    } else if (text.startsWith('Subagent ')) {
      received.push({ text, sessionId: options.sessionId })
      yield* textResponse('Inspecting the evidence.')
    } else if (options.messages.slice(options.messages.lastIndexOf(user) + 1).some(message => message.role === 'tool')) {
      yield* textResponse('Delegated.')
    } else yield* toolResponse('delegate_subagent', { task: text })
  }, { persistence: { name: 'engine-child-memory', apply: ctx => mountSessionPersistence(ctx, sessionStore, 'engine-child') } })
  const sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const environments = ['src', 'test'].map(id => ({
    kind: 'local', config: { id, instanceId: 'test', root: join(process.cwd(), id), allowedActorIds: ['user'], permissions: ['read'], commands: {} },
    authorize() {},
    async probe() { return { online: true, root: this.config.root, version: '1', fingerprint: id, capabilities: ['read'], capacity: { active: 0, max: 2 } } },
    async prepare() { return { cwd: this.config.root, sanitize: text => text, invoke: async () => 'ok' } },
  }))
  const engine = new Engine(store, 'test', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'],
    allowedThreadIds: ['src', 'test'], versionOrder: 'sequence' }, { retryDelayMs: 10, scanIntervalMs: 20 }, sessions, environments)
  t.after(async () => {
    await engine.shutdown()
    await engine.effects.stop()
    await sessions.close()
    await native.fiber.dispose()
  })
  engine.effects.start()
  const tickets = await Promise.all(environments.map(async ({ config: { id } }) => {
    const source = { threadId: id, objectId: 'message-' + id }
    const event = await engine.receiveSource({ ...source, commandId: 'receive-' + id, version: '1', type: 'created', text: 'Inspect ' + id })
    const receipt = await engine.acceptSource({ ...source, commandId: 'accept-' + id, expectedEventId: event.eventId, environmentId: id })
    return receipt.ticketId
  }))
  await until(() => received.length >= 2).catch(async error => {
    const states = await Promise.all(tickets.map(ticket => engine.conversation(ticket)))
    assert.fail(JSON.stringify({ error: error.message, states: states.map(({ reason, subagents, failure }) => ({ reason, subagents, failure })) }))
  })
  await engine.effects.drain()
  for (const ticketId of tickets) {
    const [child] = await engine.listSubagents(ticketId)
    const { assignments, reports } = await engine.conversation(ticketId)
    assert.equal(child.state, 'completed')
    assert.equal(child.generation, assignments[0].generation)
    assert.equal(child.parentSessionId, assignments[0].sessionId)
    assert.equal(child.cwd, join(process.cwd(), child.environmentId))
    assert.equal(child.configurationRevision, assignments[0].configurationRevision)
    assert.equal(child.usage.totalTokens, 15)
    assert.deepEqual(child.tools.toSorted(), requests.get(child.sessionId))
    assert.ok(child.tools.includes('read_file'))
    assert.ok(!child.tools.includes('delegate_subagent') && !child.tools.includes('report_ready'))
    assert.equal(received.filter(event => event.sessionId === child.parentSessionId && event.text.includes(child.id)).length, 1)
    assert.deepEqual(reports, [])
  }
  assert.equal(received.length, 2)
})

test('a child result committed before its parent turn ends keeps its original continuation pending', { timeout: 15000 }, async t => {
  const store = memoryStorage()
  const sessionStore = memoryStorage()
  let ticketId
  let childId
  let held = false
  const childDone = Promise.withResolvers()
  const relayEntered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const parentReturned = Promise.withResolvers()
  const native = await nativeContext(undefined, async function* (options) {
    if (options.model === 'router') { yield* routerResponse(options); return }
    const user = options.messages.findLast(message => message.role === 'user')
    const text = user.content.find(part => part.type === 'text').text
    const count = options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
    if (options.sessionId.startsWith('subagent-')) { yield* textResponse('Verified child result.'); return }
    if (text.startsWith('Subagent ')) {
      relayEntered.resolve()
      await release.promise
      if (!count) yield* toolResponse('read_file', { path: 'result.txt' }, 'parent-read')
      else if (count === 1) yield* toolResponse('report_ready', { result: 'Verified child and parent result.',
        evidence: 'The parent checked its one child record.' }, 'parent-report')
      else yield* textResponse('Ready.')
      return
    }
    if (!count) yield* toolResponse('delegate_subagent', { task: 'Check the fixture.' })
    else {
      await childDone.promise
      held = true
      yield* textResponse('The child result is already committed.')
      parentReturned.resolve()
    }
  }, { persistence: { name: 'fast-child-memory', apply: ctx => mountSessionPersistence(ctx, sessionStore, 'fast-child') } })
  const environment = { kind: 'local', config: { id: 'project', instanceId: 'test', root: process.cwd(),
    allowedActorIds: ['user'], permissions: ['read'], commands: {} }, authorize() {},
    async probe() { return { online: true, root: this.config.root, version: '1', fingerprint: 'stable', capabilities: ['read'] } },
    async prepare() { return { cwd: this.config.root, sanitize: text => text, invoke: async () => 'ok' } } }
  const sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(store, 'test', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'],
    allowedThreadIds: ['room'], versionOrder: 'sequence' }, { retryDelayMs: 5 }, sessions, [environment])
  const deliver = (async () => {
    await until(async () => {
      if (!ticketId) return false
      const children = await engine.listSubagents(ticketId)
      const child = children.find(entry => entry.state === 'completed')
      if (child) childId = child.id
      return !!child
    })
    childDone.resolve()
  })()
  t.after(async () => {
    release.resolve()
    childDone.resolve()
    await deliver.catch(() => {})
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
  })
  const event = await engine.receiveSource({ threadId: 'room', objectId: 'request', commandId: 'receive', version: '1', type: 'created', text: 'Check the original result.' })
  const receipt = await engine.acceptSource({ threadId: 'room', objectId: 'request', commandId: 'accept',
    expectedEventId: event.eventId, environmentId: 'project' })
  ticketId = receipt.ticketId
  for (let index = 0; index < 3 && !held; index++) await engine.effects.drain()
  await parentReturned.promise
  assert.ok(childId)
  const pending = await engine.conversation(ticketId)
  assert.equal(pending.reason, 'followup-pending')
  assert.equal(pending.assignments[0].state, 'running')
  const continuation = engine.effects.drain()
  await relayEntered.promise
  release.resolve()
  await continuation
  for (let index = 0; index < 4; index++) await engine.effects.drain()
  const done = await engine.conversation(ticketId)
  assert.equal(done.reports.length, 1)
  assert.equal(done.reports[0].assignmentId, pending.assignments[0].id)
  assert.equal(done.subagents.length, 1)
})


test('a stop between the last request and disposal retains proof and keeps the late text out of the relay', async t => {
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const { owner, worker, store, runtime, relays } = await fixture(t, {
    release: gate.resolve,
    respond: async function* () { entered.resolve(); await gate.promise; yield* textResponse('original evidence') },
  })
  const { start, scope } = await worker()
  const child = await start('old')
  owner.attach(child, scope)
  await entered.promise
  const restarted = runtime('observer')
  assert.equal((await restarted.view('room', child.id)).state, 'running')
  await transaction(store, tx => owner.requestCancel(tx, { ...child, reason: 'human' }))
  assert.equal((await restarted.view('room', child.id)).state, 'cancelling')
  gate.resolve()
  await until(async () => (await owner.view('room', child.id)).settled)
  assert.deepEqual(await owner.stopChildren([child.id]), [child.id])
  await owner.finishStopped([child.id])
  const stopped = await owner.view('room', child.id)
  assert.equal(stopped.state, 'cancelled')
  assert.equal(stopped.result, undefined)
  assert.equal(stopped.outcome.result.text, 'original evidence')
  assert.deepEqual(relays, [])
  await restore(store, child, { state: 'cancelling', cancelReason: 'stop' })
  await restarted.recover()
  assert.equal((await restarted.view('room', child.id)).state, 'cancelled')
  assert.equal((await restarted.view('room', child.id)).result, undefined)
  assert.deepEqual(relays, [])
})

test('losing the active index, a failed native close and a rolled-back relay all retain the original claim', async t => {
  let releaseHandle
  const failedClose = Promise.withResolvers()
  const { owner, worker, store, runtime, relays } = await fixture(t, {
    wrap(handle) {
      releaseHandle = () => handle.dispose()
      return { agent: handle.agent, async dispose() { failedClose.resolve(); throw new Error('close failed') } }
    },
  })
  const { start, scope } = await worker()
  const child = await start('unconfirmed')
  owner.attach(child, scope)
  await failedClose.promise
  await transaction(store, tx => tx.remove('background', JSON.stringify(['background', 'room'])))
  const restarted = runtime('new')
  assert.equal((await reservations(store, restarted))[0].id, child.id)
  assert.equal((await restarted.view('room', child.id)).state, 'unknown')
  assert.deepEqual(relays, [])
  await releaseHandle()
  restarted.setHandlers({ async settledIn() { throw new Error('queue unavailable') } })
  await assert.rejects(restarted.recover(), /queue unavailable/u)
  const pending = await transaction(store, tx => tx.get('subagent', key(child)))
  assert.equal(pending.state, 'unknown')
  assert.equal(pending.finishedAt, undefined)
  const retry = runtime('next')
  await retry.recover()
  await retry.recover()
  assert.deepEqual(relays, [child.id])
  assert.deepEqual(await reservations(store, retry), [])
  await transaction(store, async tx => {
    const assignment = await tx.get('assignment', 'room')
    const next = { ...assignment, ticketId: 'room', generation: 'replacement' }
    await tx.replace('assignment', 'room', next)
    assert.equal(await retry.getForWorker(tx, next, child.id), undefined)
  })
})

test('an interrupted or mismatched turn cannot borrow a later completion, even with an available writer', async t => {
  const { worker, store, runtime } = await fixture(t)
  const { start } = await worker()
  const child = await start('interrupted')
  await restore(store, child)
  const header = { id: child.sessionId, origin: 'subagent', parentSession: child.parentSessionId, cwd: child.cwd, delegationDepth: 1 }
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { id: child.messageId, source: { kind: 'user' } } },
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'partial' }] } } },
  ]
  const provider = {
    async stat() { return { header } },
    async open() { return { header, access: 'write', async read() { return { events } }, async [Symbol.asyncDispose]() {} } },
  }
  const restarted = runtime('observer', { get: () => provider })
  const verifyPending = async () => {
    const view = await restarted.view('room', child.id)
    assert.equal(view.state, 'unknown')
    assert.equal(view.result, undefined)
    assert.equal(view.finishedAt, undefined)
    assert.equal((await reservations(store, restarted)).length, 1)
  }
  await verifyPending()
  events.push({ type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await verifyPending()
  events.splice(-1, 0, { type: 'turn/start', data: { turn: 2 } })
  await verifyPending()
  provider.stat = async () => { throw new Error('offline') }
  await verifyPending()
})

test('recovery respects the owning source and refuses a second generation access to a live child', async t => {
  const { worker, store, runtime, relays } = await fixture(t)
  const { start } = await worker()
  const child = await start('accepted')
  const replacement = runtime('new-host')
  await transaction(store, async tx => {
    const ticket = await tx.get('ticket', 'room')
    await tx.replace('ticket', 'room', { ...ticket, triggerId: 'trigger' })
    await tx.insert('trigger', 'trigger', { source: { sourceInstanceId: 'desktop' } })
  })
  await replacement.recover('elsewhere')
  assert.equal((await transaction(store, tx => tx.get('subagent', key(child)))).state, 'running')
  await replacement.recover('desktop')
  assert.deepEqual(relays, [child.id])
  await transaction(store, async tx => {
    const assignment = { ...await tx.get('assignment', 'room'), ticketId: 'room' }
    assert.equal((await replacement.getForWorker(tx, assignment, child.id, true)).state, 'failed')
    const successor = { ...assignment, generation: 'other' }
    await assert.rejects(replacement.requestCancel(tx, { ...child, assignment: successor, reason: 'worker' }), { code: 'NOT_FOUND' })
  })
})

test('a live cancellation after the cleanup timeout still drains exactly once without waking the parent', async t => {
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  let cancels = 0
  const { owner, worker, store, relays } = await fixture(t, {
    release: gate.resolve,
    respond: async function* (options) {
      options.signal.addEventListener('abort', () => { cancels++ }, { once: true })
      entered.resolve()
      await gate.promise
      yield* textResponse('late evidence')
    },
  })
  const { start, scope } = await worker()
  const child = await start('slow')
  owner.attach(child, scope)
  await entered.promise
  const ids = await transaction(store, tx => owner.requestCancelTicket(tx, { ticketId: 'room', reason: 'stop' }))
  const keepAlive = sleep(125)
  assert.deepEqual(await Promise.all([owner.stopChildren(ids), owner.stopChildren(ids)]), [[], []])
  await transaction(store, tx => owner.markUnconfirmed(tx, child))
  await owner.finishStopped(ids)
  await keepAlive
  assert.equal((await reservations(store, owner))[0].state, 'unknown')
  assert.equal(cancels, 1)
  gate.resolve()
  await until(async () => (await owner.view('room', child.id)).settled)
  assert.equal((await owner.view('room', child.id)).state, 'cancelled')
  assert.deepEqual(await reservations(store, owner), [])
  assert.deepEqual(relays, [])
})
