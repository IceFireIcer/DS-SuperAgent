import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'
import { nativeContext, routerResponse, textResponse } from '../dev/native-mock.mjs'

const [{ HostLease }, { Engine }, { NativeSessions }, { mountSessionPersistence }, { ExecutionPauses }] =
  await reviewSources('host', 'engine', 'native-sessions', 'session-persistence', 'execution-pauses')

test('a released Host and its old handles cannot write into a replacement with the same name', async () => {
  const storage = memoryStorage()
  const open = () => new HostLease(storage, 'personal', { hostId: 'desktop' })
  const original = open()
  const peer = open()
  const first = await original.acquire()
  assert.equal((await peer.acquire()).epoch, first.epoch)
  const write = (lease, id) => lease.guard(storage).transaction('personal', tx => tx.insert('event', id, { id }))
  await write(original, 'accepted')
  await original.release()
  await assert.rejects(write(peer, 'peer-late'), { code: 'HOST_LEASED' })
  await assert.rejects(write(original, 'late'), { code: 'HOST_LEASED' })

  const replacement = open()
  await write(replacement, 'resumed')
  assert.equal((await replacement.currentLease()).epoch, first.epoch + 1)
  await assert.rejects(write(original, 'after-restart'), { code: 'HOST_LEASED' })
  await assert.rejects(write(peer, 'peer-after-restart'), { code: 'HOST_LEASED' })
  assert.deepEqual(await storage.transaction('personal', tx => tx.list('event', 10)), [{ id: 'accepted' }, { id: 'resumed' }])
})

test('concurrent Host acquisitions fence foreign instances and allow exactly one effective writer per epoch', async () => {
  const storage = memoryStorage()
  let now = 100
  const open = hostId => new HostLease(storage, 'personal', { hostId, leaseMs: 20, now: () => now })
  const first = open('a')
  const second = open('b')
  const third = open('c')
  await first.acquire()
  const write = (host, instance = 'personal') => host.guard(storage).transaction(instance, tx => tx.insert('event', host.hostId, true))
  await assert.rejects(write(first, 'other'), { code: 'SOURCE_NOT_AUTHORIZED' })
  await write(first)
  const race = async (a, b) => {
    now += 21
    const attempts = await Promise.allSettled([a.acquire(), b.acquire()])
    assert.equal(attempts.filter(row => row.status === 'fulfilled').length, 1)
    assert.equal(attempts.find(row => row.status === 'rejected').reason.code, 'HOST_LEASED')
    return attempts[0].status === 'fulfilled' ? [a, b] : [b, a]
  }
  const [owner, standby] = await race(second, third)
  await assert.rejects(write(first), { code: 'HOST_LEASED' })
  await write(owner)
  // Another replacement before reconciliation of the previous epoch commits.
  const [successor] = await race(standby, open('d'))
  await assert.rejects(write(owner), { code: 'HOST_LEASED' })
  await write(successor)
  assert.equal((await first.currentLease()).epoch, 3)
})

async function takeover(t) {
  const storage = memoryStorage()
  const sessionStore = memoryStorage()
  const instanceId = 'personal'
  const source = { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] }
  let now = 100
  const open = async hostId => {
    const native = await nativeContext(undefined, options => options.model === 'router'
      ? routerResponse(options) : textResponse('Working.'), {
      persistence: { name: 'host-lease-memory', apply: ctx => mountSessionPersistence(ctx, sessionStore, 'sessions') },
    })
    const sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
    const engine = new Engine(storage, instanceId, source, {}, sessions, [], {}, {}, {}, {}, { hostId, leaseMs: 20, now: () => now })
    t.after(async () => {
      await engine.effects.stop()
      await engine.shutdown()
      await sessions.close()
      await native.fiber.dispose()
    })
    return engine
  }
  const first = await open('first')
  const { ticketId } = await first.submit({ commandId: 'work', eventId: 'work', text: 'Keep this task.' })
  for (let i = 0; i < 8; i++) await first.effects.drain()
  const [previous] = (await first.conversation(ticketId)).assignments
  assert.ok(previous)
  await storage.transaction(instanceId, async tx => {
    const intent = await tx.get('intent', ticketId)
    await tx.replace('intent', ticketId, { ...intent, state: 'running', reason: 'worker-running' })
    await tx.replace('assignment', ticketId, { ...await tx.get('assignment', ticketId), state: 'running' })
  })
  const pauses = new ExecutionPauses(first.productExtensionStorage(), instanceId)
  const pause = () => pauses.dispatch('execution-pause-set', { instanceId, commandId: 'pause', scope: 'work', targetId: ticketId,
    expectedRevision: 0, paused: true })
  const replace = async () => {
    now += 30
    const next = await open('next')
    await Promise.all([next.acquireHost(), next.acquireHost()])
    return next
  }
  return { previous, ticketId, pause, replace }
}

test('a work pause survives competing takeover requests without creating a runnable assignment', async t => {
  const { previous, ticketId, pause, replace } = await takeover(t)
  await pause()
  const next = await replace()
  const [decision] = (await next.getHostTakeover()).tickets
  assert.equal(decision.outcome, 'blocked')
  assert.equal(decision.blockers[0].code, 'execution-paused')
  assert.equal(decision.assignmentId, undefined)
  const state = await next.conversation(ticketId)
  assert.equal(state.assignments[0].id, previous.id)
  assert.equal(state.assignments[0].state, 'ended')
})

test('concurrent reconciliation records a single successor with the original Worker Session', async t => {
  const { previous, ticketId, replace } = await takeover(t)
  const next = await replace()
  const [decision] = (await next.getHostTakeover()).tickets
  assert.equal(decision.outcome, 'resumed')
  const state = await next.conversation(ticketId)
  assert.equal(state.assignments[0].id, decision.assignmentId)
  assert.notEqual(state.assignments[0].generation, previous.generation)
  assert.equal(state.assignments[0].sessionId, previous.sessionId)
  assert.equal(state.reason, 'recovery-pending')
})
