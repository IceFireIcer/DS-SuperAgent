import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ healthWorkIn }, { Jobs }, { readOperationIn, remoteOperationId }] = await reviewSources('runtime-health', 'jobs', 'operation-receipts')

async function fixture() {
  const instanceId = 'isolated'
  const ticketId = 'ticket'
  const link = { workBriefId: 'brief', workItemId: 'item', ticketId }
  const environment = { id: 'device-work', kind: 'remote', root: 'private-root', deviceId: 'private-device', deviceIncarnation: 'private-boot' }
  const assignment = { id: 'assignment', ticketId, generation: 'generation', sessionId: 'native-worker', state: 'running', environment, createdAt: 10 }
  const card = { brief: { id: 'brief', workItemId: 'item', goal: 'Check the remote build' }, status: 'running',
    receipt: { ...link, status: 'accepted' }, control: { ticketId, workItemId: 'item', ticketVersion: 1, assignment: { ...assignment, revision: 1 } } }
  const remote = { deviceId: environment.deviceId, deviceIncarnation: environment.deviceIncarnation,
    actorId: 'owner', ownerId: 'owner', deadlineAt: 1200, deviceState: 'starting', rangeSettled: false }
  const storage = memoryStorage()
  let now = 100
  const jobs = new Jobs(storage, instanceId, 'host-runtime', {}, () => now)
  const transaction = run => storage.transaction(instanceId, run)
  await transaction(async tx => {
    await tx.insert('work-brief', 'brief', { id: 'brief', instanceId, mainId: 'main', createdAt: 5 })
    await tx.insert('work-receipt', 'item', card.receipt)
    await tx.insert('work-split', 'brief', { workBriefId: 'brief', itemIds: ['item'], sourceEventId: 'input' })
    await tx.insert('work-item', 'item', { id: 'item', workBriefId: 'brief', sourceEventId: 'input' })
    await tx.insert('work-ticket', ticketId, link)
    await tx.insert('work-item-ticket', 'item', link)
    await tx.insert('ticket', ticketId, { id: ticketId, instanceId, state: 'open', directionVersion: 1 })
    await tx.insert('assignment', ticketId, assignment)
    await jobs.beginRemote(tx, { ticketId, assignmentId: assignment.id, generation: assignment.generation,
      environmentId: environment.id, command: 'private command', remote, jobId: 'original-range' })
  })
  return { card, remote, jobs, transaction, setNow(value) { now = value },
    project: () => transaction(tx => healthWorkIn(tx, card, jobs, { list: async () => [] })) }
}

test('runtime health names the native owner and remote deadline while a lost start remains unverified', async () => {
  const { project, transaction, jobs, setNow } = await fixture()
  const started = await project()
  assert.equal(started.sessionId, 'native-worker')
  assert.equal(started.ticketState, 'open')
  assert.equal(started.assignmentState, 'running')
  assert.equal(started.ranges[0].deadlineAt, 1200)
  assert.equal(started.ranges[0].evidence.kind, 'dispatch-intent')
  assert.equal(started.ranges[0].verifiedAt, undefined)
  setNow(200)
  await transaction(tx => jobs.failRemoteStart(tx, { ticketId: 'ticket', jobId: 'original-range', reason: 'Connection lost' }))
  const uncertain = await project()
  assert.equal(uncertain.ranges[0].state, 'unknown')
  assert.equal(uncertain.ranges[0].verifiedAt, undefined)
  assert.equal(uncertain.ranges[0].deadlineAt, 1200)
  assert.equal(uncertain.ranges[0].evidence.kind, 'dispatch-intent')
  assert.equal(uncertain.ranges[0].attempts, 1)
  assert.doesNotMatch(JSON.stringify(uncertain.ranges), /private command|private-root|private-device|private-boot/u)
})

test('remote inspection and terminal receipts retain their proof without incrementing dispatch attempts', async () => {
  const { project, transaction, jobs, remote, setNow } = await fixture()
  setNow(300)
  await transaction(tx => jobs.markRemoteUnknown(tx, { ticketId: 'ticket', jobId: 'original-range', reason: 'private detail',
    remote: { ...remote, deviceState: 'unknown', recovery: { observedAt: 250, kind: 'unverifiable', processAlive: 'unknown',
      rangeAlive: 'unknown', rangeEvidence: 'none', reason: 'private detail' } } }))
  const uncertain = (await project()).ranges[0]
  assert.equal(uncertain.evidence.kind, 'unverifiable')
  assert.equal(uncertain.evidence.observedAt, 250)
  assert.equal(uncertain.evidence.rangeEvidence, 'none')
  assert.equal(uncertain.verifiedAt, undefined)
  setNow(400)
  await transaction(tx => jobs.applyRemoteTerminal(tx, { ticketId: 'ticket', jobId: 'original-range', state: 'exited',
    remote: { ...remote, deviceState: 'exited', rangeSettled: true }, exitCode: 0 }))
  const completed = (await project()).ranges[0]
  const receipt = await transaction(tx => readOperationIn(tx, remoteOperationId('ticket', 'original-range')))
  assert.equal(completed.state, 'exited')
  assert.equal(completed.evidence.kind, 'receipt')
  assert.equal(completed.verifiedAt, receipt.updatedAt)
  assert.equal(completed.deadlineAt, 1200)
  assert.equal(completed.attempts, 1)
  assert.doesNotMatch(JSON.stringify(completed), /private detail|private-root|private-device|private-boot/u)
})

test('a changed device identity cannot lend its deadline or proof to the original job', async () => {
  const { project, transaction, jobs } = await fixture()
  await transaction(async tx => {
    const job = await jobs.getRaw(tx, 'ticket', 'original-range')
    await tx.replace('job', JSON.stringify(['job', 'ticket']) + ':original-range', {
      ...job, remote: { ...job.remote, deviceIncarnation: 'different-boot', deadlineAt: 9999,
        recovery: { observedAt: 700, kind: 'live-process', rangeEvidence: 'pid' } },
    })
  })
  const range = (await project()).ranges[0]
  assert.equal(range.state, 'unknown')
  assert.equal(range.deadlineAt, undefined)
  assert.equal(range.verifiedAt, undefined)
  assert.equal(range.evidence.kind, 'identity-mismatch')
})
