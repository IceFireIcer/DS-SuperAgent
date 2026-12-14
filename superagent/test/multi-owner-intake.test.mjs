import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine } from '../dist/index.js'
import { SourceEvents } from '../dist/source-events.js'
import { SqliteStorage } from '../dist/storage.js'
import { WorkInputs } from '../dist/work-inputs.js'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-multi-owner-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const binding = { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'],
    allowedThreadIds: ['alpha', 'beta'], versionOrder: 'sequence',
    intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 500,
      allowedRequesterIds: ['alice'], allowedBotActorIds: [],
      rules: [{ id: 'human-direct', actorKinds: ['human'], addressing: ['direct'], mode: 'explicit' }] } }
  const engine = new Engine(storage, 'private', binding)
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  return { engine, storage, binding }
}

async function accept(engine, threadId, objectId) {
  const received = await engine.receiveSource({ commandId: `receive-${objectId}`, threadId, objectId,
    type: 'created', version: '1', text: `Create ${objectId}.`, authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  const evaluation = await engine.assessSourceBatch({ commandId: `evaluate-${objectId}`, threadId, eventIds: [received.eventId] })
  return { eventId: received.eventId, ticketId: evaluation.receipts[0].ticketId }
}

test('one Thread fans out once to every worker owner while context and revoked senders stay background', async t => {
  const { engine, storage } = await fixture(t)
  const alphaWork = await accept(engine, 'alpha', 'alpha-root')
  const betaWork = await accept(engine, 'beta', 'beta-root')
  await engine.addThreadSubscription({ commandId: 'alpha-follows-beta', ticketId: alphaWork.ticketId,
    threadId: 'beta', reason: 'The first work follows the beta discussion.' })
  await engine.addThreadSubscription({ commandId: 'beta-reads-alpha', ticketId: betaWork.ticketId,
    threadId: 'alpha', mode: 'context', reason: 'The beta work reads alpha as background.' })

  const shared = await engine.receiveSource({ commandId: 'shared-first', threadId: 'beta', objectId: 'shared',
    type: 'created', version: '1', text: 'Apply the shared correction.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  const duplicate = await engine.receiveSource({ commandId: 'shared-retry', threadId: 'beta', objectId: 'shared',
    type: 'created', version: '1', text: 'Apply the shared correction.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  assert.equal(duplicate.eventId, shared.eventId)

  let alphaDirection = await engine.getTicketDirection(alphaWork.ticketId)
  let betaDirection = await engine.getTicketDirection(betaWork.ticketId)
  assert.equal(alphaDirection.inputs.filter(input => input.sourceEventId === shared.eventId).length, 1)
  assert.equal(betaDirection.inputs.filter(input => input.sourceEventId === shared.eventId).length, 1)
  assert.equal(alphaDirection.fanouts.find(target => target.eventId === shared.eventId)?.ownership, 'worker')
  assert.equal(betaDirection.fanouts.find(target => target.eventId === shared.eventId)?.ownership, 'worker')
  assert.deepEqual(await storage.transaction('private', tx => tx.list('work-fanout', 100).then(items => items.find(item => item.eventId === shared.eventId))),
    { eventId: shared.eventId, targetCount: 2, owned: true })

  const context = await engine.receiveSource({ commandId: 'alpha-context', threadId: 'alpha', objectId: 'alpha-context',
    type: 'created', version: '1', text: 'A context-only update.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  betaDirection = await engine.getTicketDirection(betaWork.ticketId)
  assert.equal(betaDirection.inputs.some(input => input.sourceEventId === context.eventId), false)
  assert.equal(betaDirection.fanouts.find(target => target.eventId === context.eventId)?.reason, 'CONTEXT_ONLY')
  alphaDirection = await engine.getTicketDirection(alphaWork.ticketId)
  assert.equal(alphaDirection.inputs.filter(input => input.sourceEventId === context.eventId).length, 1)

  const current = await engine.getIntakePolicy()
  await engine.updateIntakePolicy({ commandId: 'revoke-alice-for-source', expectedRevision: current.revision,
    policy: { ...current.policy, allowedRequesterIds: [] } })
  const revoked = await engine.receiveSource({ commandId: 'revoked-followup', threadId: 'beta', objectId: 'revoked',
    type: 'created', version: '1', text: 'This sender no longer has control.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  for (const ticketId of [alphaWork.ticketId, betaWork.ticketId]) {
    const direction = await engine.getTicketDirection(ticketId)
    assert.equal(direction.inputs.some(input => input.sourceEventId === revoked.eventId), false)
    assert.equal(direction.fanouts.find(target => target.eventId === revoked.eventId)?.reason, 'ACTOR_NOT_ALLOWED')
  }
})

test('a matching Thread name on a different receiving account leaves no local fan-out target', async t => {
  const { engine, storage, binding } = await fixture(t)
  const work = await accept(engine, 'alpha', 'local-root')
  const other = new SourceEvents(storage, 'private', { ...binding, sourceInstanceId: 'other' })
  const inputs = new WorkInputs(storage, 'private', binding, new SourceEvents(storage, 'private', binding),
    async () => assert.fail('A foreign event dispatched a local Worker.'))
  const received = await other.receive({ commandId: 'other-alpha', threadId: 'alpha', objectId: 'foreign', type: 'created',
    version: '1', text: 'For the other account.', authorId: 'alice' })
  const fanout = await storage.transaction('private', async tx => {
    const event = await tx.get('source-event', received.eventId)
    assert.equal(await inputs.threadHasWorkerSubscriptions(tx, event.threadId, event.source.sourceInstanceId), false)
    return inputs.recordFanout(tx, event)
  })
  assert.deepEqual(fanout, { eventId: received.eventId, targetCount: 0, owned: false })
  const direction = await engine.getTicketDirection(work.ticketId)
  assert.deepEqual(direction.fanouts, [])
  assert.deepEqual(direction.inputs, [])
})

test('a late native version cannot advance either owner or become its pending input', async t => {
  const { engine } = await fixture(t)
  const first = await accept(engine, 'alpha', 'first')
  const second = await accept(engine, 'beta', 'second')
  await engine.addThreadSubscription({ commandId: 'also-beta', ticketId: first.ticketId, threadId: 'beta', reason: 'Share corrections.' })
  const message = { threadId: 'beta', objectId: 'correction', authorId: 'alice', authorKind: 'human', addressing: 'direct' }
  const current = await engine.receiveSource({ ...message, commandId: 'new', type: 'edited', version: '2', text: 'Current scope.' })
  const late = await engine.receiveSource({ ...message, commandId: 'old', type: 'created', version: '1', text: 'Obsolete scope.' })
  for (const { ticketId } of [first, second]) {
    const direction = await engine.getTicketDirection(ticketId)
    assert.equal(direction.directionVersion, 2)
    assert.deepEqual(direction.inputs.map(input => input.sourceEventId), [current.eventId])
    assert.deepEqual(direction.ownerships.map(owner => owner.sourceEventId), [current.eventId])
    const target = direction.fanouts.find(item => item.eventId === late.eventId)
    assert.deepEqual([target.ownership, target.reason], ['context', 'SOURCE_NOT_CURRENT'])
  }
})
