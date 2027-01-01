import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { recoverWorkCheckpoint } from '../dist/checkpoint-recovery.js'
import { Engine, Jobs } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { readWorkCheckpoints, recordWorkCheckpoint } from '../dist/work-checkpoints.js'

const instanceId = 'checkpoint-test'
const source = { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] }

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-work-checkpoints-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const engine = new Engine(storage, instanceId, source)
  const jobs = new Jobs(storage, instanceId, 'new-host')
  const submit = eventId => engine.submit({ commandId: eventId, eventId, text: `Verify ${eventId}.` })
  const transaction = operation => storage.transaction(instanceId, operation)
  const record = input => transaction(tx => recordWorkCheckpoint(tx, input))
  const read = (ticketId, page) => transaction(tx => readWorkCheckpoints(tx, ticketId, page))
  const recover = (ticketId, options) => transaction(tx => recoverWorkCheckpoint(tx, ticketId,
    { authorize: (_tx, _ticketId, trigger) => trigger.source.actorId === source.actorId, jobs, ...options }))
  t.after(async () => {
    await engine.shutdown()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  return { engine, storage, submit, transaction, record, read, recover }
}

function assignment(ticketId, kind = 'local') {
  const device = kind === 'remote' ? { deviceId: 'device', deviceIncarnation: 'device-v1' } : {}
  return { ticketId, id: `worker-${ticketId}`, generation: 'generation-1', sessionId: `session-${ticketId}`,
    state: 'running', createdAt: 1, environment: { id: kind, kind, root: 'C:\\test', version: 'v1', ...device } }
}

function jobFor(worker, id) {
  return { id, ticketId: worker.ticketId, assignmentId: worker.id, generation: worker.generation,
    environmentId: worker.environment.id, environmentKind: worker.environment.kind, command: 'verify-fixture',
    state: 'unknown', startedAt: 1, runtimeToken: 'previous-host' }
}

const jobKey = job => `${JSON.stringify(['job', job.ticketId])}:${job.id}`

test('Engine admission records one plan for a replayed composite Trigger ID', async t => {
  const { engine, submit } = await fixture(t)
  const eventId = 'v'.repeat(512)
  const { ticketId } = await submit(eventId)
  assert.equal((await submit(eventId)).ticketId, ticketId)
  const history = await engine.getWorkCheckpoints(ticketId)
  assert.equal(history.items.length, 1)
  assert.equal(history.items[0].stage, 'plan')
  assert.equal(history.items[0].directionVersion, 1)
})

test('plan, choices, failure and outstanding evidence survive restart and read-only pagination', async t => {
  const { submit, transaction, storage, record, read } = await fixture(t)
  const { ticketId } = await submit('review')
  const other = await submit('other')
  await transaction(async tx => {
    await tx.insert('work-ticket', ticketId, { ticketId, workBriefId: 'brief', workItemId: 'review' })
    await tx.insert('work-item', 'review', { id: 'review', workBriefId: 'brief', goal: 'Verify the draft.' })
    await tx.insert('work-split', 'brief', { workBriefId: 'brief', itemIds: ['edit', 'review'], fingerprint: 'split' })
  })
  const input = { ticketId, stage: 'plan', eventId: 'plan-v1', plan: 'Review local draft.', decision: 'Check the draft offline.',
    reason: 'Only a local copy is authorized.', excluded: ['Upload would widen access.'], evidence: ['draft-1'],
    pending: ['Quality check'], nextStep: 'Run validation.' }
  const plan = await record(input)
  assert.deepEqual(plan.planItemIds, ['edit', 'review'])
  assert.deepEqual(plan.dependencies, [])
  await record({ ticketId, stage: 'failure', attempts: ['Check interrupted.'], pending: ['Confirm file digest.'], evidence: ['log-id'] })
  assert.deepEqual(await record(input), plan)
  await assert.rejects(record({ ...input, reason: 'Altered decision.' }), { code: 'IDENTITY_CONFLICT' })
  const reopened = await storage.reconnect()
  try {
    const page = await reopened.transaction(instanceId, tx => readWorkCheckpoints(tx, ticketId, { limit: 1 }))
    assert.equal(page.items[0].stage, 'failure')
    assert.deepEqual(page.items[0].attempts, ['Check interrupted.'])
    assert.deepEqual(page.items[0].pending, ['Confirm file digest.'])
    assert.ok(page.items[0].evidence.includes('log-id'))
    assert.equal(page.items[0].plan, input.plan)
    const before = await transaction(tx => tx.scan('work-checkpoint', { limit: 100 }))
    const history = await read(ticketId, { cursor: page.cursor })
    assert.equal(history.items[0].id, plan.id)
    assert.equal(history.items[0].reason, input.reason)
    assert.deepEqual(history.items[0].excluded, input.excluded)
    assert.equal(history.items[0].nextStep, input.nextStep)
    await assert.rejects(read(other.ticketId, { cursor: page.cursor }), { code: 'INVALID_INPUT' })
    assert.deepEqual(await transaction(tx => tx.scan('work-checkpoint', { limit: 100 })), before)
  } finally { await reopened.close() }
})

test('direction and execution target changes invalidate old decisions and request Router review', async t => {
  const { submit, transaction, record, read, recover } = await fixture(t)
  const { ticketId } = await submit('target')
  const worker = assignment(ticketId)
  await transaction(tx => tx.insert('assignment', ticketId, worker))
  const original = await record({ ticketId, stage: 'plan', plan: 'Draft A.' })
  await transaction(async tx => {
    const ticket = await tx.get('ticket', ticketId)
    await tx.replace('ticket', ticketId, { ...ticket, directionVersion: 2 })
    await recordWorkCheckpoint(tx, { ticketId, stage: 'direction', decision: 'Discard draft A.', plan: 'Draft B only.' })
  })
  await assert.rejects(record({ ticketId, stage: 'progress', expectedDirectionVersion: 1 }), { code: 'STALE_ASSIGNMENT' })
  await assert.rejects(record({ ticketId, stage: 'progress', generation: 'previous' }), { code: 'STALE_ASSIGNMENT' })
  assert.equal((await recover(ticketId)).action, 'replan')
  const { items } = await read(ticketId)
  assert.equal(items[0].invalidated, false)
  const previous = items.find(item => item.id === original.id)
  assert.equal(previous.invalidatedBy, 'direction-changed')
  await record({ ticketId, stage: 'plan', plan: 'Review B.', expectedDirectionVersion: 2 })
  assert.equal((await recover(ticketId)).action, 'continue')
  await transaction(tx => tx.replace('assignment', ticketId, { ...worker, environment: { ...worker.environment, version: 'v2' } }))
  assert.equal((await recover(ticketId)).reason, 'environment-changed')
  assert.equal((await read(ticketId)).items[0].recovery.action, 'replan')
  await transaction(tx => tx.replace('assignment', ticketId, worker))
  assert.equal((await recover(ticketId)).action, 'replan')
})

test('only a current dependency report releases the affected plan and later edits invalidate it', async t => {
  const { submit, transaction, record, recover } = await fixture(t)
  const { ticketId } = await submit('dependent')
  const prerequisite = (await submit('prerequisite')).ticketId
  const other = (await submit('independent')).ticketId
  await record({ ticketId, stage: 'plan', dependencies: [prerequisite] })
  await record({ ticketId, stage: 'progress' })
  await record({ ticketId: other, stage: 'plan' })
  assert.equal((await recover(ticketId)).reason, 'dependency-pending')
  assert.equal((await recover(other)).action, 'continue')
  const worker = assignment(prerequisite)
  const report = { id: 'result', kind: 'ready', ticketId: prerequisite, assignmentId: worker.id,
    sessionId: worker.sessionId, directionVersion: 1 }
  await transaction(async tx => {
    await tx.insert('assignment', prerequisite, worker)
    await tx.insert('report', prerequisite, { ...report, assignmentId: 'stale' })
    const intent = await tx.get('intent', prerequisite)
    await tx.replace('intent', prerequisite, { ...intent, state: 'ready', reason: 'ready-report' })
    await recordWorkCheckpoint(tx, { ticketId: prerequisite, stage: 'completed' })
  })
  assert.equal((await recover(ticketId)).action, 'wait')
  await transaction(tx => tx.replace('report', prerequisite, report))
  assert.equal((await recover(prerequisite)).action, 'completed')
  assert.equal((await recover(ticketId)).action, 'continue')
  await transaction(async tx => {
    const ticket = await tx.get('ticket', prerequisite)
    await tx.replace('ticket', prerequisite, { ...ticket, directionVersion: 2 })
  })
  assert.equal((await recover(ticketId)).action, 'replan')
  assert.equal((await recover(other)).action, 'continue')
})

test('a running remote job is recovered by its original device range and is never relaunched', async t => {
  const { submit, transaction, record, recover } = await fixture(t)
  const { ticketId } = await submit('remote')
  const worker = assignment(ticketId, 'remote')
  const job = { ...jobFor(worker, 'remote-job'), state: 'running', remote: { actorId: source.actorId,
    deviceId: 'device', deviceIncarnation: 'device-v1', deviceState: 'running', rangeSettled: false } }
  await transaction(async tx => {
    await tx.insert('assignment', ticketId, worker)
    await tx.insert('job', jobKey(job), job)
  })
  await record({ ticketId, stage: 'progress' })
  const decision = await recover(ticketId)
  assert.equal(decision.action, 'reconnect')
  assert.equal(decision.jobId, job.id)
  assert.deepEqual(await transaction(tx => tx.get('job', jobKey(job))), job)
  assert.equal((await recover(ticketId, { jobs: { hasLiveRange: () => true } })).reason, 'job-active')
  await transaction(tx => tx.replace('job', jobKey(job), { ...job, remote: { ...job.remote, deviceIncarnation: 'other' } }))
  assert.equal((await recover(ticketId)).reason, 'remote-unverified')
  await transaction(tx => tx.replace('job', jobKey(job), { ...job, state: 'unknown' }))
  assert.equal((await recover(ticketId, { canRetryValidation: () => true })).action, 'wait')
})

test('a local interruption requires a fresh validation grant and one durable retry reservation', async t => {
  const { submit, transaction, record, recover } = await fixture(t)
  const { ticketId } = await submit('local')
  const worker = assignment(ticketId)
  const job = jobFor(worker, 'local-job')
  await transaction(async tx => {
    await tx.insert('assignment', ticketId, worker)
    await tx.insert('job', jobKey(job), job)
  })
  const options = { canRetryValidation: (_tx, candidate) => candidate.id === job.id && candidate.command === 'verify-fixture' }
  await record({ ticketId, stage: 'failure', reason: 'Interrupted.' })
  assert.equal((await recover(ticketId, options)).action, 'wait')
  await record({ ticketId, stage: 'failure', validationJobId: job.id })
  assert.equal((await recover(ticketId)).action, 'wait')
  assert.equal((await recover(ticketId, options)).action, 'wait')
  const stopped = { ...job, state: 'cancelled', cancelled: true, cancelReason: 'deadline', finishedAt: 2 }
  await transaction(tx => tx.replace('job', jobKey(job), stopped))
  assert.equal((await recover(ticketId, { ...options, jobs: { hasLiveRange: () => true } })).action, 'wait')
  assert.equal((await recover(ticketId, { ...options, authorize: () => false })).reason, 'not-authorized')
  await assert.rejects(transaction(async tx => {
    const decision = await recoverWorkCheckpoint(tx, ticketId, { ...options, authorize: () => true,
      jobs: { runtimeToken: 'new-host', hasLiveRange: () => false } })
    assert.equal(decision.action, 'retry-validation')
    throw new Error('Queue unavailable')
  }), /Queue unavailable/u)
  const results = await Promise.all([recover(ticketId, options), recover(ticketId, options)])
  assert.deepEqual(results.map(result => result.action).sort(), ['retry-validation', 'wait'])
  assert.equal((await recover(ticketId, options)).reason, 'validation-already-requested')
  assert.deepEqual(await transaction(tx => tx.list('job', 10)), [stopped])
})
