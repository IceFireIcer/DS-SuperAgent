import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as core from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { ExecutionPauses } from '../dist/execution-pauses.js'
import { OperationPolicy } from '../dist/operation-policy.js'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'

async function disposeAll(disposers, message) {
  const errors = []
  for (const dispose of disposers) {
    try { await dispose() } catch (error) { errors.push(error) }
  }
  if (errors.length) throw new AggregateError(errors, message)
}

async function runtimeFixture(t, source, versioned = false, deliveryOptions = {}, workerGate) {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-delivery-condition-'))
  let native, storage, sessions, engine
  t.after(() => disposeAll([
    () => engine?.effects.stop(),
    () => sessions?.close(),
    () => native?.fiber.dispose(),
    () => storage?.close(),
    async () => {
      assert.ok(directory.startsWith(join(tmpdir(), 'ds-superagent-delivery-condition-')))
      await rm(directory, { recursive: true, force: true })
    },
  ], 'Delivery-condition fixture cleanup failed.'))
  native = await nativeContext(directory, async function* (options) {
    const user = options.messages.filter(message => message.role === 'user').at(-1)
    const text = user.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const completed = options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
    if (options.model === 'worker') {
      if (!completed && workerGate?.beforeReport) await workerGate.beforeReport(text)
      if (!completed) yield* toolResponse('report_ready', { result: `Handled: ${text}`, evidence: `Verified ${text}` })
      else yield* textResponse('Recorded.')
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
  engine = new core.Engine(storage, 'private', source, {}, sessions, [], {}, {}, {}, deliveryOptions)
  const drain = async (count = 8) => { for (let index = 0; index < count; index++) await engine.effects.drain() }
  return { engine, storage, drain, versioned }
}

async function githubOutbox(t, beforeDispatch, effectsOptions = {}) {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-outbox-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const instanceId = 'private'
  const sourceInstanceId = 'github:acme/repo'
  const posts = []
  const transport = {
    getActor: async () => 'maintainer',
    getTarget: async ({ objectId }) => {
      const number = Number(objectId.split(':')[1])
      return { number, url: `https://github.com/acme/repo/issues/${number}` }
    },
    listComments: async ({ number }) => {
      await beforeDispatch(number, storage)
      return { items: [], hasMore: false }
    },
    createComment: async ({ number, body }) => {
      posts.push(number)
      const id = String(posts.length)
      return { id, body, authorId: 'maintainer', url: `https://github.com/acme/repo/issues/${number}#issuecomment-${id}` }
    },
  }
  const channel = new core.GitHubDeliveryChannel(transport, { storage, instanceId,
    sources: [{ sourceInstanceId, host: 'github.com', owner: 'acme', repo: 'repo', actorId: 'maintainer' }] })
  const engine = new core.Engine(storage, instanceId, { kind: 'github', sourceInstanceId, actorId: 'alice', allowedActorIds: ['alice'],
    allowedThreadPrefixes: [`${sourceInstanceId}#`], versionOrder: 'sequence' }, effectsOptions, undefined, [], {}, {}, {}, { channel })
  t.after(() => disposeAll([() => engine.effects.stop(), () => engine.shutdown(), () => storage.close(),
    () => rm(directory, { recursive: true, force: true })], 'Outbox fixture cleanup failed.'))
  const accept = async number => {
    const threadId = `${sourceInstanceId}#${number}`
    const objectId = `issue:${number}`
    const event = await engine.receiveSource({ commandId: `receive-${number}`, threadId, objectId, type: 'created',
      version: '1', text: 'Verify this report.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
    const accepted = await engine.acceptSource({ commandId: `accept-${number}`, objectId, threadId, expectedEventId: event.eventId })
    return accepted.ticketId
  }
  const policy = new OperationPolicy(storage, instanceId)
  const receipts = async ticketId => (await policy.dispatch('operation-receipt-list', { instanceId, ticketId })).receipts
  return { engine, accept, posts, receipts, storage, transport }
}

test('manual GitHub inspection can recover a lost receipt after automatic checks run out without another POST', async t => {
  let now = 100
  let scans = 0
  const { engine, accept, posts, receipts, transport } = await githubOutbox(t, () => { scans++ },
    { now: () => now, maxAttempts: 1, retryDelayMs: 1 })
  const create = transport.createComment
  let posted
  transport.createComment = async request => {
    posted = await create(request)
    throw new Error('Lost the response after GitHub accepted the comment.')
  }
  const ticketId = await accept(47)
  const { effects } = engine
  await effects.drain()
  now += 10
  await effects.drain()
  now += 10
  await effects.drain()
  const [delivery] = await engine.getTicketDeliveries(ticketId)
  const { effectId, effectGeneration } = delivery
  const queued = async () => (await effects.listByScope(ticketId)).find(effect => effect.id === effectId)
  const exhausted = await queued()
  assert.deepEqual([delivery.state, exhausted.attempts, exhausted.reconcileAttempts, scans], ['unknown', 2, 1, 2])
  assert.equal(await effects.reconcile(effectId, effectGeneration), false)
  assert.equal(await effects.reconcile(effectId, 'stale', { inspectOnly: true }), false)
  assert.equal(scans, 2)
  const inspect = () => effects.reconcile(effectId, effectGeneration, { inspectOnly: true })
  assert.equal(await inspect(), false)
  assert.equal(scans, 3)
  const unresolved = await queued()
  assert.deepEqual([unresolved.state, unresolved.attempts, unresolved.reconcileAttempts, unresolved.availableAt],
    ['unknown', 2, 1, exhausted.availableAt])
  assert.equal((await receipts(ticketId))[0].state, 'unknown')
  let concurrent
  transport.listComments = async () => {
    if (++scans === 4) concurrent = await inspect()
    return { items: [posted], hasMore: false }
  }
  assert.equal(await inspect(), true)
  assert.equal(concurrent, false)
  assert.equal(await inspect(), false)
  assert.equal(scans, 4)
  const [sent] = await engine.getTicketDeliveries(ticketId)
  assert.deepEqual([sent.state, sent.attempts, sent.platformReceipt], ['sent', 2, { messageId: posted.id, url: posted.url }])
  const [record] = await receipts(ticketId)
  assert.deepEqual([record.state, record.attempts, record.externalReceipt.messageId], ['applied', 1, posted.id])
  assert.deepEqual(posts, [47])
})

test('inspection cannot run a pending send or schedule one from a negative lookup', async t => {
  const { engine, accept } = await githubOutbox(t, () => {}, { now: () => 100 })
  const { effects } = engine
  let sends = 0
  const lookups = []
  effects.configure({ outbox: {
    execute: async () => ++sends === 1 ? { type: 'transient', reason: 'Preflight failed.' } : { type: 'unknown', reason: 'Response lost.' },
    reconcile: async (_effect, context) => {
      lookups.push([context.inspectOnly, context.idempotencyKey])
      return { type: 'not-applied', reason: 'Not found.' }
    },
  } })
  const ticketId = await accept(48)
  await effects.drain()
  const [{ effectId, effectGeneration }] = await engine.getTicketDeliveries(ticketId)
  const check = options => effects.reconcile(effectId, effectGeneration, options)
  assert.equal(await check({ inspectOnly: true, allowPending: true }), false)
  assert.equal(sends, 1)
  assert.equal(await check({ allowPending: true }), false)
  assert.equal(sends, 2)
  assert.equal(await check({ inspectOnly: true }), false)
  assert.deepEqual(lookups, [[true, JSON.stringify([effectId, effectGeneration])]])
  const [delivery] = await engine.getTicketDeliveries(ticketId)
  assert.deepEqual([delivery.state, delivery.attempts, sends], ['unknown', 2, 2])
})

test('outbox revalidates the immutable delivery after GitHub preflight and lets an independent Ticket send', async t => {
  let original
  const { engine, accept, posts, receipts } = await githubOutbox(t, async (number, storage) => {
    if (number !== 42) return
    await storage.transaction('private', async tx => {
      const current = await tx.get('delivery', original.id)
      await tx.replace('delivery', original.id, { ...current, text: 'Replaced after validation.' })
    })
  })
  const changed = await accept(42)
  original = (await engine.getTicketDeliveries(changed))[0]
  const independent = await accept(43)
  await engine.effects.drain()
  const [stale] = await engine.getTicketDeliveries(changed)
  assert.deepEqual([stale.state, stale.reason], ['dropped', 'DELIVERY_STALE'])
  assert.equal((await receipts(changed))[0].attempts, 0)
  assert.equal((await engine.getTicketDeliveries(independent))[0].state, 'sent')
  assert.deepEqual(posts, [43])
})

test('a work pause during GitHub preflight defers the send without consuming a dispatch attempt', async t => {
  let ticketId
  let paused = false
  const pause = (storage, value, revision) => new ExecutionPauses(storage, 'private').dispatch('execution-pause-set', {
    instanceId: 'private', commandId: `pause-${revision}`, scope: 'work', targetId: ticketId, expectedRevision: revision, paused: value,
  })
  const { engine, accept, posts, storage, receipts } = await githubOutbox(t, async (_number, database) => {
    if (!paused) {
      await pause(database, true, 0)
      paused = true
    }
  })
  ticketId = await accept(44)
  await engine.effects.drain()
  const [held] = await engine.getTicketDeliveries(ticketId)
  assert.deepEqual([held.state, held.attempts], ['pending', 0])
  assert.equal((await receipts(ticketId))[0].attempts, 0)
  assert.deepEqual(posts, [])
  await pause(storage, false, 1)
  await engine.effects.drain()
  assert.deepEqual(posts, [44])
  assert.equal((await receipts(ticketId))[0].attempts, 1)
  assert.equal((await engine.getTicketDeliveries(ticketId))[0].state, 'sent')
})

test('a persisted stop during GitHub preflight prevents dispatch and survives later outbox drains', async t => {
  let ticketId
  const constraint = { kind: 'stopped', stopId: 'stop-before-post', reason: 'Stop this work.' }
  const { engine, accept, posts, storage, receipts } = await githubOutbox(t, async (_number, database) => {
    await database.transaction('private', async tx => {
      const ticket = await tx.get('ticket', ticketId)
      await tx.replace('ticket', ticketId, { ...ticket, constraint })
    })
  })
  ticketId = await accept(45)
  await engine.effects.drain()
  await engine.effects.drain()
  const [delivery] = await engine.getTicketDeliveries(ticketId)
  assert.deepEqual([delivery.state, delivery.reason], ['dropped', 'TICKET_STOPPED'])
  const [receipt] = await receipts(ticketId)
  assert.deepEqual([receipt.state, receipt.attempts], ['not-applied', 0])
  assert.deepEqual(posts, [])
  const stopped = await storage.transaction('private', tx => tx.get('ticket', ticketId))
  assert.deepEqual(stopped.constraint, constraint)
})

test('a second answer cannot reuse a sent GitHub receipt for different content', async t => {
  const { engine, accept, posts } = await githubOutbox(t, async () => {})
  const ticketId = await accept(46)
  const question = await engine.receiveSource({ commandId: 'follow-up', threadId: 'github:acme/repo#46',
    objectId: 'issue:46:comment:47', type: 'created', version: '1', text: 'What changed?',
    authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  const answer = { ticketId, questionEventId: question.eventId, text: 'The report is ready.', fact: 'Verified the report.' }
  await engine.queueAnswer({ ...answer, commandId: 'original-answer' })
  await engine.effects.drain()
  await assert.rejects(engine.queueAnswer({ ...answer, commandId: 'changed-answer', text: 'A different answer.' }),
    { code: 'IDENTITY_CONFLICT' })
  const answers = (await engine.getTicketDeliveries(ticketId)).filter(item => item.purpose === 'answer')
  assert.deepEqual(answers.map(item => [item.state, item.text, item.platformReceipt?.messageId]), [['sent', answer.text, '2']])
  assert.deepEqual(posts, [46, 46])
})

test('an outstanding P/R condition keeps an unowned ready Ticket open without sending Worker text', { timeout: 20000 }, async t => {
  const { engine, drain } = await runtimeFixture(t, { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  const receipt = await engine.submit({ commandId: 'condition', eventId: 'condition-message', text: 'Prepare a change.' })
  const condition = await engine.bindDeliveryCondition({ commandId: 'bind-pr', ticketId: receipt.ticketId, kind: 'pr', sourceInstanceId: 'github:acme/repo',
    repo: 'acme/repo', number: 12, basis: 'Worker created pull request 12 after explicit authorization.' })
  assert.equal(condition.state, 'open')
  await drain()
  let conversation = await engine.conversation(receipt.ticketId)
  assert.equal(conversation.status, 'ready')
  assert.equal(conversation.lifecycle, 'open')
  assert.equal(conversation.deliveryPending, true)
  assert.equal(conversation.deliveryConditions[0].state, 'open')
  assert.equal(conversation.messages.some(message => message.purpose === 'result'), false,
    'a direct Ticket without Main ownership keeps its report but sends no result')
  const reconciled = await engine.reconcileDeliveryCondition({ commandId: 'merge-pr', ticketId: receipt.ticketId,
    sourceInstanceId: 'github:acme/repo', text: 'Pull request #12 created (merged).\n\nMerged after review.' })
  assert.equal(reconciled[0].state, 'merged')
  assert.equal(reconciled[0].result, 'merged')
  conversation = await engine.conversation(receipt.ticketId)
  assert.equal(conversation.lifecycle, 'open')
  assert.equal(conversation.deliveryPending, false)
  assert.equal(conversation.messages.some(message => message.purpose === 'result'), false)
})

test('only an authoritative P/R header changes a condition, not merged text in its details or reviews', { timeout: 20000 }, async t => {
  const { engine } = await runtimeFixture(t, { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  const receipt = await engine.submit({ commandId: 'authoritative-condition', eventId: 'authoritative-condition-message', text: 'Prepare a change.' })
  await engine.bindDeliveryCondition({ commandId: 'authoritative-bind', ticketId: receipt.ticketId, kind: 'pr', sourceInstanceId: 'github:acme/repo',
    repo: 'acme/repo', number: 12, basis: 'Worker created pull request 12.' })
  const bodyMention = await engine.reconcileDeliveryCondition({ commandId: 'authoritative-body', ticketId: receipt.ticketId,
    sourceInstanceId: 'github:acme/repo', text: 'Pull request #12 created (open).\n\nThis must be merged after CI.' })
  assert.equal(bodyMention[0].state, 'open')
  const reviewMention = await engine.reconcileDeliveryCondition({ commandId: 'authoritative-review', ticketId: receipt.ticketId,
    sourceInstanceId: 'github:acme/repo', text: 'Pull request #12 review.\n\nLooks merged to me.' })
  assert.equal(reviewMention, undefined)
  assert.equal((await engine.getDeliveryConditions(receipt.ticketId))[0].state, 'open')
  const merged = await engine.reconcileDeliveryCondition({ commandId: 'authoritative-merge', ticketId: receipt.ticketId,
    sourceInstanceId: 'github:acme/repo', text: 'Pull request #12 created (merged).\n\nMerged after CI.' })
  assert.equal(merged[0].state, 'merged')
  assert.equal(merged[0].result, 'merged')
})

test('reopening a P/R condition clears its old merged or dropped conclusion', { timeout: 20000 }, async t => {
  const { engine } = await runtimeFixture(t, { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  const receipt = await engine.submit({ commandId: 'reopen-condition', eventId: 'reopen-condition-message', text: 'Prepare a change.' })
  await engine.bindDeliveryCondition({ commandId: 'reopen-bind', ticketId: receipt.ticketId, kind: 'pr', sourceInstanceId: 'github:acme/repo',
    repo: 'acme/repo', number: 13, basis: 'Worker created pull request 13.' })
  const merged = await engine.reconcileDeliveryCondition({ commandId: 'reopen-merge', ticketId: receipt.ticketId,
    sourceInstanceId: 'github:acme/repo', text: 'Pull request #13 created (merged).' })
  assert.equal(merged[0].result, 'merged')
  const reopened = await engine.reconcileDeliveryCondition({ commandId: 'reopen-open', ticketId: receipt.ticketId,
    sourceInstanceId: 'github:acme/repo', text: 'Pull request #13 created (open).' })
  assert.equal(reopened[0].state, 'open')
  assert.equal('result' in reopened[0], false)
  assert.equal('reason' in reopened[0], false)
})

test('a draft P/R condition is tracked and keeps the Ticket open', { timeout: 20000 }, async t => {
  const { engine } = await runtimeFixture(t, { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  const receipt = await engine.submit({ commandId: 'draft-condition', eventId: 'draft-condition-message', text: 'Prepare a draft change.' })
  await engine.bindDeliveryCondition({ commandId: 'draft-condition-bind', ticketId: receipt.ticketId, kind: 'pr', sourceInstanceId: 'github:acme/repo',
    repo: 'acme/repo', number: 41, basis: 'Draft pull request 41.' })
  const conditions = await engine.reconcileDeliveryCondition({ commandId: 'draft-condition-observe', ticketId: receipt.ticketId,
    sourceInstanceId: 'github:acme/repo', text: 'Pull request #41 created (draft).' })
  assert.equal(conditions[0].state, 'draft')
  const conversation = await engine.conversation(receipt.ticketId)
  assert.equal(conversation.deliveryPending, true)
  assert.equal(conversation.lifecycle, 'open')
})

test('a resolved condition never turns an unowned Worker report into a user result', { timeout: 20000 }, async t => {
  const { engine, drain } = await runtimeFixture(t, { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] }, false,
    { channel: { deliver: async () => ({ type: 'permanent', reason: 'The test channel refuses the result.' }) } })
  const receipt = await engine.submit({ commandId: 'dropped-result', eventId: 'dropped-result-message', text: 'Prepare a change.' })
  await engine.bindDeliveryCondition({ commandId: 'dropped-bind', ticketId: receipt.ticketId, kind: 'pr', sourceInstanceId: 'github:acme/repo',
    repo: 'acme/repo', number: 31, basis: 'Worker created pull request 31.' })
  await drain()
  const before = await engine.conversation(receipt.ticketId)
  assert.equal(before.status, 'ready')
  assert.equal(before.messages.some(message => message.purpose === 'result'), false, 'the refused result is not reported as sent')
  await engine.reconcileDeliveryCondition({ commandId: 'dropped-merge', ticketId: receipt.ticketId,
    sourceInstanceId: 'github:acme/repo', text: 'Pull request #31 created (merged).' })
  const after = await engine.conversation(receipt.ticketId)
  assert.equal(after.lifecycle, 'open', 'an undelivered result must not count as delivered')
  assert.equal(after.deliveryPending, false)
})

test('two P/R conditions are checked separately while a pending follow-up keeps ownership open', { timeout: 25000 }, async t => {
  const source = { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'], allowedThreadIds: ['room'], versionOrder: 'sequence' }
  const { engine, drain } = await runtimeFixture(t, source, true)
  const received = await engine.receiveSource({ commandId: 'multi-initial', threadId: 'room', objectId: 'multi-1', type: 'created', version: '1',
    text: 'Prepare two pull requests.', authorId: 'user', authorKind: 'human', addressing: 'direct' })
  const accepted = await engine.acceptSource({ commandId: 'multi-accept', threadId: 'room', objectId: 'multi-1', expectedEventId: received.eventId })
  const ticketId = accepted.ticketId
  for (const number of [12, 13]) await engine.bindDeliveryCondition({ commandId: `bind-${number}`, ticketId, kind: 'pr', sourceInstanceId: 'github:acme/repo',
    repo: 'acme/repo', number, basis: `Worker created pull request ${number}.` })
  await drain()
  let conversation = await engine.conversation(ticketId)
  assert.equal(conversation.lifecycle, 'open')
  assert.equal(conversation.deliveryConditions.length, 2)
  await engine.reconcileDeliveryCondition({ commandId: 'merge-12', ticketId, sourceInstanceId: 'github:acme/repo', text: 'Pull request #12 created (merged).' })
  conversation = await engine.conversation(ticketId)
  assert.equal(conversation.lifecycle, 'open')
  assert.equal(conversation.deliveryConditions.find(condition => condition.number === 13).state, 'open')
  await engine.receiveSource({ commandId: 'multi-followup', threadId: 'room', objectId: 'multi-2', type: 'created', version: '1',
    text: 'Follow up before closing.', authorId: 'user', authorKind: 'human', addressing: 'direct' })
  const followupEvent = await engine.getSourceObject({ threadId: 'room', objectId: 'multi-2' })
  const target = await engine.setDeliveryTarget({ commandId: 'multi-target', ticketId, purpose: 'result', sourceInstanceId: 'desktop', actorId: 'user',
    threadId: 'room', objectId: 'multi-2', evidence: 'The target is the verified follow-up event.', evidenceEventId: followupEvent.eventId })
  assert.equal(target.evidenceEventId, followupEvent.eventId)
  const pendingDirection = await engine.getTicketDirection(ticketId)
  assert.equal(pendingDirection.inputs.filter(input => input.state === 'pending').length, 1, JSON.stringify(pendingDirection))
  await engine.reconcileDeliveryCondition({ commandId: 'close-13', ticketId, sourceInstanceId: 'github:acme/repo', text: 'Pull request #13 closed (closed).' })
  conversation = await engine.conversation(ticketId)
  assert.equal(conversation.lifecycle, 'open', 'a pending follow-up delays final completion')
  await drain(10)
  conversation = await engine.conversation(ticketId)
  assert.equal(conversation.lifecycle, 'open')
  assert.equal(conversation.messages.some(message => message.purpose === 'result'), false)
})

test('a pending follow-up keeps the earlier report from ending its Ticket', { timeout: 20000 }, async t => {
  let releaseInitial
  let releaseFollowup
  let enteredInitialWorker
  let enteredFollowupWorker
  const enteredInitial = new Promise(resolve => { enteredInitialWorker = resolve })
  const enteredFollowup = new Promise(resolve => { enteredFollowupWorker = resolve })
  const workerGate = {
    beforeReport: async text => {
      if (text === 'Prepare the first result.') {
        enteredInitialWorker()
        await new Promise(resolve => { releaseInitial = resolve })
      }
      if (text === 'Follow up before closing.') {
        enteredFollowupWorker()
        await new Promise(resolve => { releaseFollowup = resolve })
      }
    },
  }
  t.after(() => { releaseInitial?.(); releaseFollowup?.() })
  const { engine, drain } = await runtimeFixture(t,
    { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'], allowedThreadIds: ['room'], versionOrder: 'sequence',
      intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 500, allowedRequesterIds: ['user'], allowedBotActorIds: [],
        rules: [{ id: 'human-direct', actorKinds: ['human'], addressing: ['direct'], mode: 'explicit' }] } },
    false, {}, workerGate)
  engine.effects.setPaused(true)
  const initial = await engine.receiveSource({ commandId: 'race-initial', threadId: 'room', objectId: 'race-1', type: 'created', version: '1',
    text: 'Prepare the first result.', authorId: 'user', authorKind: 'human', addressing: 'direct' })
  const accepted = await engine.assessSourceBatch({ commandId: 'race-accept', threadId: 'room', eventIds: [initial.eventId] })
  const ticketId = accepted.receipts[0].ticketId
  engine.effects.start()
  engine.effects.setPaused(false)
  await enteredInitial
  await engine.receiveSource({ commandId: 'race-followup', threadId: 'room', objectId: 'race-2', type: 'created', version: '1',
    text: 'Follow up before closing.', authorId: 'user', authorKind: 'human', addressing: 'direct' })
  const queued = await engine.getTicketDirection(ticketId)
  assert.equal(queued.inputs.filter(input => input.state === 'pending').length, 1)
  releaseInitial()
  await enteredFollowup
  engine.effects.wake()
  let conversation
  for (let attempt = 0; attempt < 500; attempt++) {
    conversation = await engine.conversation(ticketId)
    if (conversation.reportHistory.length > 0) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(conversation.reportHistory.length, 1, 'the first report remains queryable without a direct user result')
  assert.equal(conversation.messages.some(message => message.purpose === 'result'), false)
  const during = await engine.getTicketDirection(ticketId)
  assert.equal(during.state, 'open', 'the queued follow-up still owns the next direction')
  assert.equal(during.inputs.filter(input => input.state === 'pending').length, 1)
  releaseFollowup()
  await drain(20)
  const final = await engine.conversation(ticketId)
  assert.equal(final.lifecycle, 'open')
  assert.equal(final.messages.some(message => message.purpose === 'result'), false)
  assert.deepEqual(final.reportHistory.map(report => report.result), ['Handled: Prepare the first result.', 'Handled: Follow up before closing.'])
})

test('an authorized delivery-target change persists without sending an unowned Worker result', { timeout: 20000 }, async t => {
  const { engine, storage, drain } = await runtimeFixture(t, { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  const receipt = await engine.submit({ commandId: 'retarget', eventId: 'retarget-message', text: 'Deliver this to GitHub.' })
  const other = new core.Engine(storage, 'private', { kind: 'github', sourceInstanceId: 'github:acme/repo', actorId: 'user', allowedActorIds: ['user'],
    allowedThreadPrefixes: ['github:acme/repo#'], versionOrder: 'sequence' })
  const bobReceiver = new core.Engine(storage, 'private', { kind: 'github', sourceInstanceId: 'github:acme/repo', actorId: 'bob',
    allowedActorIds: ['user', 'bob'], allowedThreadPrefixes: ['github:acme/repo#'], versionOrder: 'sequence' })
  t.after(() => disposeAll([() => other.effects.stop(), () => other.shutdown(), () => bobReceiver.effects.stop(), () => bobReceiver.shutdown()],
    'Retarget Engine cleanup failed.'))
  const reference = await engine.getTicketReference(receipt.ticketId)
  const event = await other.receiveSource({ commandId: 'retarget-pr', threadId: 'github:acme/repo#12', objectId: 'pr:12', type: 'created', version: '1',
    text: `${reference}\nDeliver the prepared result here.`, authorId: 'user', authorKind: 'human', addressing: 'direct' })
  await assert.rejects(engine.setDeliveryTarget({ commandId: 'unassociated-target', ticketId: receipt.ticketId, purpose: 'result', sourceInstanceId: 'github:acme/repo', actorId: 'user',
    threadId: 'github:acme/repo#12', objectId: 'pr:12', evidence: 'A reference alone cannot authorize a destination.', evidenceEventId: event.eventId }), { code: 'ASSOCIATION_REQUIRED' })
  await assert.rejects(engine.setDeliveryTarget({ commandId: 'unverified-target', ticketId: receipt.ticketId, purpose: 'result', sourceInstanceId: 'github:acme/repo', actorId: 'user',
    threadId: 'github:acme/repo#12', objectId: 'pr:12', evidence: 'An unverified destination is not enough.' }), { code: 'ASSOCIATION_REQUIRED' })
  await engine.associateSourceEvent({ commandId: 'link-target', ticketId: receipt.ticketId, eventId: event.eventId, reference, reason: 'Owner-approved native follow-up.' }, other)
  const target = await engine.setDeliveryTarget({ commandId: 'set-target', ticketId: receipt.ticketId, purpose: 'result', sourceInstanceId: 'github:acme/repo', actorId: 'user',
    threadId: 'github:acme/repo#12', objectId: 'pr:12', evidence: 'Authorized follow-up in the linked pull request.', evidenceEventId: event.eventId })
  assert.equal(target.destination.objectId, 'pr:12')
  await drain()
  const conversation = await engine.conversation(receipt.ticketId)
  assert.equal(conversation.messages.some(message => message.purpose === 'result'), false)
  assert.deepEqual({ sourceInstanceId: target.destination.sourceInstanceId, actorId: target.destination.actorId,
    objectId: target.destination.objectId, threadId: target.destination.threadId },
  { sourceInstanceId: 'github:acme/repo', actorId: 'user', objectId: 'pr:12', threadId: 'github:acme/repo#12' })
  await assert.rejects(other.setDeliveryTarget({ commandId: 'foreign-target', ticketId: receipt.ticketId, purpose: 'result', sourceInstanceId: 'github:acme/repo', actorId: 'user',
    threadId: 'github:acme/repo#12', objectId: 'foreign', evidence: 'No right to retarget.' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const bobEvent = await bobReceiver.receiveSource({ commandId: 'bob-retarget', threadId: 'github:acme/repo#12', objectId: 'pr:12:comment:bob',
    type: 'created', version: '1', text: `${reference}\nUse the follow-up from Bob.`, authorId: 'bob', authorKind: 'human', addressing: 'direct' })
  await engine.associateSourceEvent({ commandId: 'link-bob', ticketId: receipt.ticketId, eventId: bobEvent.eventId, reference,
    reason: 'Owner-approved Bob follow-up.' }, bobReceiver)
  await assert.rejects(engine.setDeliveryTarget({ commandId: 'wrong-target-actor', ticketId: receipt.ticketId, purpose: 'result',
    sourceInstanceId: 'github:acme/repo', actorId: 'user', threadId: 'github:acme/repo#12', objectId: 'pr:12:comment:bob',
    evidence: 'The target actor must match the evidence author.', evidenceEventId: bobEvent.eventId }), { code: 'ACTOR_MISMATCH' })
  await assert.rejects(engine.setDeliveryTarget({ commandId: 'bad-evidence', ticketId: receipt.ticketId, purpose: 'result', actorId: 'user',
    sourceInstanceId: 'github:acme/repo', threadId: 'github:acme/repo#12', objectId: 'pull-request-12', evidence: 'Missing evidence.',
    evidenceEventId: 'missing-event' }), { code: 'INVALID_INPUT' })
})
