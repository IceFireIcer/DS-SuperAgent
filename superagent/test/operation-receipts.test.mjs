import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SqliteStorage } from '../dist/storage.js'
import { operationFingerprint } from '../dist/operation-policy.js'
import { claimOperationIn, decideOperationIn, linkOperationQuestionIn, observeOperationIn, operationBlockedIn,
  operationForQuestionIn, prepareOperationIn, readOperationIn, recordRemoteOperationIn, remoteOperationId } from '../dist/operation-receipts.js'

const instanceId = 'operation-receipts-test'

async function fixture(context) {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-operation-receipts-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const connections = [storage]
  context.after(async () => {
    for (const connection of connections.toReversed()) await connection.close()
    await rm(directory, { recursive: true, force: true })
  })
  const reconnect = async () => {
    const connection = await storage.reconnect()
    connections.push(connection)
    return connection
  }
  return { storage, reconnect, transaction: (connection, operation) => connection.transaction(instanceId, operation) }
}

function request(overrides = {}) {
  return {
    operationId: 'comment:ticket-a:issue-42', capability: 'github', resource: 'owner/repo', action: 'comment',
    ticketId: 'ticket-a', assignmentId: 'worker-a', generation: 'generation-a', params: { issue: 42, body: 'Private reply text.' },
    ...overrides,
  }
}

function authorization(input, policyRevision = 'policy-revision-1') {
  return { fingerprint: operationFingerprint(input), configured: true, policyRevision, decision: 'allow',
    reason: 'allowed-by-policy', requiresApproval: false, canReuse: false, rules: [] }
}

function remoteJob(overrides = {}) {
  return {
    id: 'remote-job-a', ticketId: 'ticket-a', assignmentId: 'worker-a', generation: 'generation-a',
    environmentId: 'remote-workspace', environmentKind: 'remote', command: 'run-acceptance-check',
    state: 'starting', startedAt: 10, runtimeToken: 'host-a',
    remote: { deviceId: 'device-a', deviceIncarnation: 'device-version-1', actorId: 'actor-a', ownerId: 'actor-a' },
    ...overrides,
  }
}

test('operation identity and receipt survive reconnect without storing operation parameters', async context => {
  const { storage, reconnect, transaction } = await fixture(context)
  const input = request()
  const first = await transaction(storage, tx => prepareOperationIn(tx, input, {
    source: 'github', actorId: 'actor-a', targetId: 'owner/repo#42', effectId: 'effect-a' }))
  const replay = await transaction(storage, tx => prepareOperationIn(tx, input, {
    source: 'github', actorId: 'actor-a', targetId: 'owner/repo#42', effectId: 'effect-a' }))
  assert.deepEqual(replay, first)
  assert.equal(first.state, 'not-applied')
  assert.equal(first.attempts, 0)
  assert.equal(JSON.stringify(first).includes('Private reply text.'), false)
  assert.equal(first.parameterDigest.length, 64)

  const reopened = await reconnect()
  assert.deepEqual(await transaction(reopened, tx => readOperationIn(tx, input.operationId)), first)
  await assert.rejects(transaction(reopened, tx => prepareOperationIn(tx, request({ params: { issue: 42, body: 'Changed reply.' } }),
    { source: 'github', actorId: 'actor-a', targetId: 'owner/repo#42', effectId: 'effect-a' })), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(transaction(reopened, tx => prepareOperationIn(tx, input,
    { source: 'github', actorId: 'actor-b', targetId: 'owner/repo#42', effectId: 'effect-a' })), { code: 'IDENTITY_CONFLICT' })
})

test('an unknown outcome requires a fresh negative verification before a bounded retry', async context => {
  const { storage, reconnect, transaction } = await fixture(context)
  const input = request({ operationId: 'policy-op-a' })
  const authorize = authorization(input)
  let operation = await transaction(storage, tx => prepareOperationIn(tx, input, { source: 'policy' }))
  operation = await transaction(storage, tx => claimOperationIn(tx, operation, authorize))
  assert.equal(operation.attempts, 1)
  await assert.rejects(transaction(storage, tx => claimOperationIn(tx, operation, authorize)), { code: 'OPERATION_IN_PROGRESS' })

  operation = await transaction(storage, tx => observeOperationIn(tx, operation, { state: 'unknown' }))
  assert.equal(await transaction(storage, tx => operationBlockedIn(tx, 'ticket-a')), true)
  await assert.rejects(transaction(storage, tx => claimOperationIn(tx, operation, authorize)), { code: 'OPERATION_OUTCOME_UNKNOWN' })

  const reopened = await reconnect()
  const persistedUnknown = await transaction(reopened, tx => readOperationIn(tx, input.operationId))
  assert.equal(persistedUnknown.state, 'unknown')
  assert.equal(await transaction(reopened, tx => operationBlockedIn(tx, 'ticket-a')), true)

  const linked = await transaction(reopened, tx => linkOperationQuestionIn(tx, input.operationId, 'question-1'))
  const recheck = await transaction(reopened, tx => decideOperationIn(tx, input.operationId, 'recheck', linked.revision))
  const staleNegative = await transaction(reopened, tx => observeOperationIn(tx, linked, { state: 'not-applied' }))
  assert.equal(staleNegative.state, 'unknown', 'a stale negative check cannot clear a newer recovery decision')
  operation = await transaction(reopened, tx => observeOperationIn(tx, recheck, { state: 'not-applied' }))
  assert.equal(operation.state, 'not-applied')
  assert.equal(operation.lastVerifiedAttempt, 1)
  assert.equal(typeof operation.lastVerifiedAt, 'number')
  assert.equal(await transaction(reopened, tx => operationBlockedIn(tx, 'ticket-a')), false)

  await assert.rejects(transaction(reopened, tx => claimOperationIn(tx, operation, { ...authorize, decision: 'deny' })),
    { code: 'OPERATION_NOT_AUTHORIZED' })
  operation = await transaction(reopened, tx => claimOperationIn(tx, operation, authorize))
  assert.equal(operation.attempts, 2)
  assert.equal(operation.decision, undefined)
  assert.equal(await transaction(reopened, tx => operationForQuestionIn(tx, 'question-1')), undefined)
  assert.deepEqual(await transaction(reopened, tx => observeOperationIn(tx, recheck, { state: 'not-applied' })), operation)
  operation = await transaction(reopened, tx => observeOperationIn(tx, operation, { state: 'unknown' }))
  operation = await transaction(reopened, tx => linkOperationQuestionIn(tx, input.operationId, 'question-2'))
  assert.deepEqual(await transaction(reopened, tx => operationForQuestionIn(tx, 'question-2')), operation)
  operation = await transaction(reopened, tx => observeOperationIn(tx, operation, { state: 'not-applied' }))
  assert.equal(operation.lastVerifiedAttempt, 2)
  operation = await transaction(reopened, tx => claimOperationIn(tx, operation, authorize))
  assert.equal(operation.attempts, 3)
  operation = await transaction(reopened, tx => observeOperationIn(tx, operation, { state: 'not-applied' }))
  await assert.rejects(transaction(reopened, tx => claimOperationIn(tx, operation, authorize)), { code: 'OPERATION_RETRY_EXHAUSTED' })
  assert.equal(operation.operationId, input.operationId, 'every verified retry retains the original idempotency identity')
})

test('trusted receipts are durable, idempotent and reject private or conflicting data', async context => {
  const { storage, transaction } = await fixture(context)
  const input = request({ operationId: 'receipt-op-a' })
  const authorize = authorization(input)
  let operation = await transaction(storage, tx => prepareOperationIn(tx, input, { source: 'github' }))
  operation = await transaction(storage, tx => claimOperationIn(tx, operation, authorize))

  await assert.rejects(transaction(storage, tx => observeOperationIn(tx, operation, {
    state: 'applied', externalReceipt: { kind: 'github', messageId: '42', body: 'Private reply text.' },
  })), { code: 'INVALID_INPUT' })
  await assert.rejects(transaction(storage, tx => observeOperationIn(tx, operation, {
    state: 'applied', externalReceipt: { kind: 'remote', jobId: 'foreign', outcome: 'exited' },
  })), { code: 'IDENTITY_CONFLICT' })
  const receipt = { kind: 'github', messageId: '42' }
  operation = await transaction(storage, tx => observeOperationIn(tx, operation, { state: 'applied', externalReceipt: receipt }))
  assert.equal(operation.state, 'applied')
  assert.deepEqual(operation.externalReceipt, receipt)
  assert.equal(await transaction(storage, tx => operationBlockedIn(tx, 'ticket-a')), false)
  assert.deepEqual(await transaction(storage, tx => observeOperationIn(tx, operation, { state: 'applied', externalReceipt: receipt })), operation)
  await assert.rejects(transaction(storage, tx => observeOperationIn(tx, operation, {
    state: 'applied', externalReceipt: { kind: 'github', messageId: '43' },
  })), { code: 'IDENTITY_CONFLICT' })
  assert.equal(JSON.stringify(await transaction(storage, tx => readOperationIn(tx, input.operationId))).includes('Private reply text.'), false)
})

test('a late success receipt records the fact without clearing a manual stop', async context => {
  const { storage, transaction } = await fixture(context)
  const input = request({ operationId: 'stopped-op-a' })
  const authorize = authorization(input)
  let operation = await transaction(storage, tx => prepareOperationIn(tx, input, { source: 'github' }))
  operation = await transaction(storage, tx => claimOperationIn(tx, operation, authorize))
  const uncertain = await transaction(storage, tx => observeOperationIn(tx, operation, { state: 'unknown' }))
  const stopped = await transaction(storage, tx => decideOperationIn(tx, input.operationId, 'stop', uncertain.revision))
  assert.equal(await transaction(storage, tx => operationBlockedIn(tx, 'ticket-a')), true)

  const applied = await transaction(storage, tx => observeOperationIn(tx, uncertain, {
    state: 'applied', externalReceipt: { kind: 'github', messageId: '42' },
  }))
  assert.equal(applied.state, 'applied')
  assert.equal(applied.decision, 'stop')
  assert.ok(applied.revision > stopped.revision)
  assert.equal(await transaction(storage, tx => operationBlockedIn(tx, 'ticket-a')), true)
  assert.deepEqual(await transaction(storage, tx => observeOperationIn(tx, uncertain, {
    state: 'applied', externalReceipt: { kind: 'github', messageId: '42' },
  })), applied)
  const stop = { id: 'stop-a', ticketId: 'ticket-a', state: 'stopped', cancellationConfirmedAt: stopped.decidedAt }
  await transaction(storage, async tx => {
    await tx.insert('stop-head', JSON.stringify(['stop-head', stop.ticketId]), { stopId: stop.id })
    await tx.insert('stop-state', stop.id, stop)
  })
  assert.equal(await transaction(storage, tx => operationBlockedIn(tx, stop.ticketId)), true)
  await transaction(storage, tx => tx.replace('stop-state', stop.id, {
    ...stop, resumedAt: stopped.decidedAt + 1, resumeCommandId: 'explicit-resume',
  }))
  assert.equal(await transaction(storage, tx => operationBlockedIn(tx, stop.ticketId)), false)
  assert.equal((await transaction(storage, tx => readOperationIn(tx, input.operationId))).decision, 'stop')
})

test('remote job reconciliation records a terminal receipt once and detects contradictory outcomes', async context => {
  const { storage, transaction } = await fixture(context)
  const starting = remoteJob()
  await transaction(storage, tx => recordRemoteOperationIn(tx, starting))
  const operationId = remoteOperationId(starting.ticketId, starting.id)
  let operation = await transaction(storage, tx => readOperationIn(tx, operationId))
  assert.equal(operation.state, 'running')
  assert.equal(operation.attempts, 1)

  await transaction(storage, tx => recordRemoteOperationIn(tx, { ...starting, state: 'unknown' }))
  operation = await transaction(storage, tx => readOperationIn(tx, operationId))
  assert.equal(operation.state, 'unknown')
  assert.equal(await transaction(storage, tx => operationBlockedIn(tx, starting.ticketId)), true)

  const foreign = { ...starting, state: 'exited', remote: { ...starting.remote, ownerId: 'other-actor' } }
  assert.equal((await transaction(storage, tx => recordRemoteOperationIn(tx, foreign))).state, 'unknown')
  await assert.rejects(transaction(storage, tx => observeOperationIn(tx, operation, {
    state: 'applied', externalReceipt: { kind: 'remote', jobId: 'different-job', outcome: 'exited' },
  })), { code: 'IDENTITY_CONFLICT' })
  const exited = { ...starting, state: 'exited' }
  await transaction(storage, tx => recordRemoteOperationIn(tx, exited))
  operation = await transaction(storage, tx => readOperationIn(tx, operationId))
  assert.equal(operation.state, 'applied')
  assert.deepEqual(operation.externalReceipt, { kind: 'remote', jobId: starting.id, outcome: 'exited' })
  assert.equal(await transaction(storage, tx => operationBlockedIn(tx, starting.ticketId)), false)
  await transaction(storage, tx => recordRemoteOperationIn(tx, exited))
  await assert.rejects(transaction(storage, tx => recordRemoteOperationIn(tx, { ...starting, state: 'cancelled' })),
    { code: 'IDENTITY_CONFLICT' })
})

test('each uncertain job blocks its own Ticket until all of its original receipts are accounted for', async t => {
  const { storage, transaction } = await fixture(t)
  const record = job => transaction(storage, tx => recordRemoteOperationIn(tx, job))
  const blocked = ticketId => transaction(storage, tx => operationBlockedIn(tx, ticketId))
  const jobs = [remoteJob(), remoteJob({ id: 'remote-job-b' })]
  for (const job of jobs) await record(job)
  for (const job of jobs) await record({ ...job, state: 'unknown' })
  assert.equal(await blocked('ticket-a'), true)
  assert.equal(await blocked('ticket-b'), false)
  await assert.rejects(record(remoteJob({ id: 'blocked-job' })), { code: 'OPERATION_BLOCKED' })
  assert.equal((await record(remoteJob({ ticketId: 'ticket-b' }))).state, 'running')
  await record({ ...jobs[0], state: 'cancelled' })
  assert.equal(await blocked('ticket-a'), true)
  const adopted = await record({ ...jobs[1], state: 'exited', assignmentId: 'successor', generation: 'generation-b' })
  assert.equal(adopted.request.assignmentId, jobs[1].assignmentId)
  assert.equal(adopted.generation, jobs[1].generation)
  assert.equal(await blocked('ticket-a'), false)
})
