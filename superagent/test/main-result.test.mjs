import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { Engine, GitHubSource, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

async function until(check) {
  const deadline = Date.now() + 10_000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error('The delegated result did not reach its expected boundary.')
    await sleep(20)
  }
}

const home = { instanceId: 'personal' }
const desktop = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }

function resultModel(reports, onMainResult) {
  return async function* respond(options) {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (options.model === 'router') return yield* routerResponse(options)
    if (options.model === 'main') {
      if (text === 'Roll over after replying.') {
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
        return
      }
      if (text.startsWith('[Work update]')) {
        const { outcome } = JSON.parse(text.split('\n').at(-1))
        if (outcome?.status !== 'success') return yield* textResponse('Work accepted.')
        if (await onMainResult?.(outcome)) {
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
          return
        }
        return yield* textResponse(`Main checked ${outcome.summary}`)
      }
      if (calls) return yield* textResponse('Delegated.')
      const file = text.includes('[GitHub request]') ? 'issue.txt' : 'local.txt'
      return yield* toolResponse('delegate_work', { goal: `Read ${file}`, constraints: 'Read only.', acceptanceCriteria: 'Verify its contents.' })
    }
    const file = text.includes('issue.txt') ? 'issue.txt' : 'local.txt'
    if (!calls) return yield* toolResponse('read_file', { path: file })
    if (calls <= 2) return yield* toolResponse('report_ready', { result: file, evidence: `Read ${file}.` }, `report-${calls}`)
    reports.push(options.messages.filter(message => message.role === 'tool').slice(-2).map(message => message.content))
    yield* textResponse('Finished.')
  }
}

async function resultHost(context, { channel, onMainResult } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ds-main-result-'))
  const root = join(directory, 'workspace')
  await mkdir(root)
  for (const name of ['issue', 'local']) await writeFile(join(root, `${name}.txt`), name)
  const reports = []
  const respond = resultModel(reports, onMainResult)
  let close
  context.after(async () => { await close?.(); await rm(directory, { recursive: true, force: true }) })
  async function start(hostId) {
    await close?.()
    const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
    const environment = await LocalEnvironment.open({ ...home, id: 'workspace', root,
      allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
    const native = await nativeContext(join(directory, 'sessions'), respond)
    const sessions = new NativeSessions(native, { mainCwd: root, main: { provider: 'mock', model: 'main' },
      router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
    const engine = new Engine(storage, home.instanceId, desktop, { retryDelayMs: 1 }, sessions, [environment], {}, {}, {}, { channel }, { hostId })
    const github = new Engine(storage, home.instanceId, { kind: 'github', sourceInstanceId: 'github:acme/repo', actorId: 'receiver',
      allowedActorIds: ['receiver'], allowedThreadPrefixes: ['github:acme/repo#'], versionOrder: 'sequence',
      intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000, allowedRequesterIds: ['bob'], allowedBotActorIds: [], rules: [] } },
    { claimUnowned: false, streamOwners: { notice: desktop.sourceInstanceId, relay: desktop.sourceInstanceId } }, sessions, [], {}, {}, {}, {}, { hostId })
    close = async () => {
      await engine.effects.stop(); await github.effects.stop(); await github.shutdown(); await engine.shutdown()
      await sessions.close(); await native.fiber.dispose(); await environment.close(); await storage.close()
    }
    const lease = await engine.acquireHost({ initializeMain: true })
    const source = new GitHubSource(storage, home.instanceId, github, { owner: 'acme', repo: 'repo', mainIntake: true })
    return { engine, storage, github, lease, reports, restart: start, receiveIssue: () => source.receive({ deliveryId: 'created', cursor: '1',
      repo: 'acme/repo', kind: 'issue', action: 'created', number: 7, id: 'issue-7', authorId: 'bob', title: 'Read issue.txt',
      body: 'Check the contents.', updatedAt: '2026-11-15T00:00:00Z' }) }
  }
  return start('first')
}

async function drainToResult(engine, address, state) {
  for (let pass = 0; pass < 15; pass++) {
    await engine.effects.drain()
    const [work] = (await engine.getMainConversation(address)).works
    if (!work?.receipt.ticketId) continue
    const history = await engine.getTicketDeliveries(work.receipt.ticketId)
    const result = history.find(item => item.purpose === 'result')
    if (result?.state === state) return result
  }
  assert.fail(`No ${state} result for ${address.conversationId ?? 'main'}.`)
}

test('a delayed Main rollover and Host restart deliver only the original GitHub and desktop replies once', { timeout: 30000 }, async context => {
  const sent = []
  const reconciled = []
  const channel = {
    async deliver(delivery, { idempotencyKey }) {
      if (delivery.purpose !== 'result') return { type: 'success' }
      sent.push({ ...delivery, idempotencyKey })
      return delivery.destination.actorId === 'alice' ? { type: 'unknown', reason: 'Receipt delayed.' } : { type: 'success' }
    },
    async reconcile(delivery, { idempotencyKey }) {
      reconciled.push([delivery.id, idempotencyKey])
      return { type: 'success' }
    },
  }
  let attempts = 0
  const release = Promise.withResolvers()
  const first = await resultHost(context, { channel, async onMainResult(outcome) {
    if (outcome.summary !== 'local.txt') return false
    if (++attempts === 1) return true
    await release.promise
    return false
  } })
  const { engine } = first
  const issue = await first.receiveIssue()
  await engine.effects.resume()
  const [remote] = (await engine.getMainConversation(home)).works
  assert.equal((await first.receiveIssue()).eventId, issue.eventId)
  assert.deepEqual(sent.map(item => [item.ticketId, item.reportId, item.directionVersion, item.text, item.destination]),
    [[remote.receipt.ticketId, remote.outcome.reportId, 1, 'Main checked issue.txt', { sourceInstanceId: 'github:acme/repo',
      kind: 'github', eventId: 'issue:7', threadId: 'github:acme/repo#7', actorId: 'bob' }]])
  const { binding } = await engine.createMainConversation(home)
  const address = { ...home, conversationId: binding.conversationId }
  await engine.sendMainMessage({ ...address, commandId: 'local', text: 'Read local.txt' })
  const running = (async () => {
    for (let pass = 0; pass < 15 && attempts < 2; pass++) { await engine.effects.drain(); await sleep(5) }
  })()
  try {
    await until(() => attempts === 2)
    const page = await engine.getMainConversation(address)
    assert.equal(page.mainId, binding.mainId)
    assert.equal(page.generation, binding.generation + 1)
    assert.notEqual(page.mainSessionId, binding.mainSessionId)
    assert.equal((await engine.getMainConversation(home)).mainRollover, undefined)
    await Promise.all([engine.effects.drain(), engine.effects.drain()])
    assert.equal(sent.length, 1)
    assert.equal((await engine.getTicketDeliveries(page.works[0].receipt.ticketId)).some(item => item.purpose === 'result'), false)
  } finally { release.resolve(); await running }
  const completed = await engine.getMainConversation(address)
  assert.equal(completed.messages.at(-1).text, 'Main checked local.txt')
  const rolled = await engine.sendMainMessage({ ...address, commandId: 'roll-again', text: 'Roll over after replying.' })
  assert.equal(rolled.status, 'interrupted')
  const current = await engine.openMain(address)
  assert.equal(current.generation, binding.generation + 2)
  assert.equal(current.mainId, completed.mainId)
  assert.notEqual(current.mainSessionId, completed.mainSessionId)
  const [local] = completed.works
  assert.equal(first.reports.length, 2)
  for (const [index, [original, replay]] of first.reports.entries()) {
    assert.ok(JSON.stringify(original).includes([remote, local][index].outcome.reportId))
    assert.deepEqual(replay, original)
  }
  const second = await first.restart('second')
  assert.ok(second.lease.epoch > first.lease.epoch)
  const unknown = await drainToResult(second.engine, address, 'unknown')
  assert.equal(unknown.reconcileRequired, true)
  assert.deepEqual(reconciled, [])
  assert.equal(sent.length, 2)
  assert.deepEqual([sent[1].ticketId, sent[1].reportId, sent[1].directionVersion, sent[1].text, sent[1].destination],
    [local.receipt.ticketId, local.outcome.reportId, 1, 'Main checked local.txt', { sourceInstanceId: 'product-desktop',
      kind: 'desktop', eventId: local.brief.sourceEventId, actorId: 'alice' }])
  const third = await second.restart('third')
  const check = { commandId: 'reconcile', ticketId: unknown.ticketId, deliveryId: unknown.id }
  assert.equal((await third.engine.reconcileDelivery(check)).state, 'sent')
  assert.equal((await third.engine.reconcileDelivery(check)).state, 'sent')
  await third.engine.effects.resume()
  await third.engine.effects.resume()
  assert.deepEqual(reconciled, [[sent[1].id, sent[1].idempotencyKey]])
  assert.equal(sent.length, 2)
  for (const item of sent) {
    const history = await third.engine.getTicketDeliveries(item.ticketId)
    assert.deepEqual(history.filter(entry => entry.purpose === 'result').map(entry => [entry.id, entry.state]), [[item.id, 'sent']])
  }
})

test('an expired report claim survives repeated wakes while the next Host waits for Main', { timeout: 20000 }, async context => {
  const release = Promise.withResolvers()
  let waiting = false
  const first = await resultHost(context, { async onMainResult() {
    waiting = true
    await release.promise
  } })
  const address = { ...home, conversationId: (await first.engine.createMainConversation(home)).conversationId }
  await first.engine.sendMainMessage({ ...address, commandId: 'local', text: 'Read local.txt' })
  let report
  for (let pass = 0; pass < 10 && !report; pass++) {
    await first.engine.effects.drain()
    report = (await first.engine.effects.list()).items.find(effect => effect.payload.type === 'report-ready')
  }
  assert.equal(report?.state, 'pending')
  await first.storage.transaction(home.instanceId, tx => tx.replace('effect', report.queueKey,
    { ...report, state: 'running', attempts: 1, token: 'expired-claim', leaseUntil: 0, availableAt: 0 }))
  const { engine } = await first.restart('second')
  const active = engine.effects.drain()
  try {
    await until(() => waiting)
    await until(async () => (await engine.effects.receipt(report.id, report.generation))?.state === 'unknown')
    for (let pass = 0; pass < 5; pass++) await engine.effects.drain()
    assert.equal((await engine.getTicketDeliveries(report.payload.ticketId)).some(item => item.purpose === 'result'), false)
  } finally { release.resolve(); await active }
  const sent = await drainToResult(engine, address, 'sent')
  assert.equal(sent.reportId, report.payload.reportId)
  assert.equal(sent.text, 'Main checked local.txt')
})

async function setRequesters(github, allowedRequesterIds) {
  const { policy, revision } = await github.getIntakePolicy()
  await github.updateIntakePolicy({ commandId: `policy-${revision}`, expectedRevision: revision, policy: { ...policy, allowedRequesterIds } })
}

test('unknown Main results cannot call a channel reconciler after requester revocation', { timeout: 20000 }, async context => {
  const calls = []
  const channel = {
    async deliver(delivery, { idempotencyKey }) {
      if (delivery.purpose !== 'result') return { type: 'success' }
      calls.push(['send', idempotencyKey])
      return { type: 'unknown', reason: 'Receipt delayed.' }
    },
    async reconcile(delivery, { idempotencyKey }) {
      calls.push(['reconcile', idempotencyKey])
      return { type: 'success' }
    },
  }
  const { engine, github, receiveIssue } = await resultHost(context, { channel })
  await receiveIssue()
  const unknown = await drainToResult(engine, home, 'unknown')
  const check = { commandId: 'check', ticketId: unknown.ticketId, deliveryId: unknown.id }
  await setRequesters(github, ['carol'])
  assert.equal((await engine.reconcileDelivery(check)).state, 'unknown')
  assert.equal(calls.length, 1)
  await setRequesters(github, ['bob'])
  assert.equal((await engine.reconcileDelivery(check)).state, 'sent')
  assert.deepEqual(calls, [['send', calls[0][1]], ['reconcile', calls[0][1]]])
})

async function changeDirection({ storage, ticketId }) {
  await storage.transaction(home.instanceId, async tx => {
    const ticket = await tx.get('ticket', ticketId)
    await tx.replace('ticket', ticketId, { ...ticket, directionVersion: ticket.directionVersion + 1 })
  })
}

test('a direction change during a named Main turn discards its late result', { timeout: 20000 }, async context => {
  let changed = false
  const { engine, storage } = await resultHost(context, { async onMainResult({ ticketId }) {
    await changeDirection({ storage, ticketId })
    changed = true
  } })
  const address = { ...home, conversationId: (await engine.createMainConversation(home)).conversationId }
  await engine.sendMainMessage({ ...address, commandId: 'local', text: 'Read local.txt' })
  await engine.effects.resume()
  const { messages, works } = await engine.getMainConversation(address)
  assert.equal(changed, true)
  assert.equal(messages.some(item => item.text === 'Main checked local.txt'), false)
  assert.equal((await engine.getTicketDeliveries(works[0].receipt.ticketId)).some(item => item.purpose === 'result'), false)
})

const invalidResults = [
  { name: 'old direction', invalidate: changeDirection },
  { name: 'old Assignment', async invalidate({ storage, ticketId }) {
    await storage.transaction(home.instanceId, async tx => {
      const assignment = await tx.get('assignment', ticketId)
      await tx.replace('assignment', ticketId, { ...assignment, id: 'replacement' })
    })
  } },
  { name: 'reassigned rollover Session', rollover: true, async invalidate({ engine, storage, address }) {
    const other = await engine.openMain(home)
    const current = await engine.openMain(address)
    assert.equal(current.generation, 1)
    await storage.transaction(home.instanceId, async tx => {
      const link = await tx.get('main-session-link', current.mainSessionId)
      await tx.replace('main-session-link', current.mainSessionId, { ...link, mainId: other.mainId })
    })
  } },
  { name: 'foreign Main reply', async invalidate({ engine, storage }) {
    const other = await engine.openMain(home)
    await storage.transaction(home.instanceId, async tx => {
      const { items } = await tx.scan('main-message', { limit: 50 })
      const reply = items.findLast(item => item.value.id.startsWith('reply:main-update:'))
      assert.notEqual(reply.value.replyFrom.sessionId, other.mainSessionId)
      await tx.replace('main-message', reply.id, { ...reply.value, replyFrom: { ...reply.value.replyFrom, sessionId: other.mainSessionId } })
    })
  } },
  { name: 'revoked requester', external: true, invalidate: ({ github }) => setRequesters(github, ['carol']) },
  { name: 'missing source policy', external: true, async invalidate({ storage, queued }) {
    await storage.transaction(home.instanceId, async tx => {
      assert.equal(await tx.remove('policy-state', JSON.stringify(['policy-state', queued.destination.sourceInstanceId])), true)
    })
  } },
  { name: 'replaced handoff', external: true, async invalidate({ storage }) {
    await storage.transaction(home.instanceId, async tx => {
      const [record] = (await tx.scan('main-source-handoff', { limit: 1 })).items
      await tx.replace('main-source-handoff', record.id, { ...record.value, workBriefId: 'another-request' })
    })
  } },
  { name: 'changed request version', external: true, async invalidate({ storage }) {
    await storage.transaction(home.instanceId, async tx => {
      const [record] = (await tx.scan('main-source-handoff', { limit: 1 })).items
      const nativeVersion = { ...record.value.nativeVersion, value: 'another-version' }
      await tx.replace('main-source-handoff', record.id, { ...record.value, nativeVersion })
    })
  } },
]

for (const { name, rollover, external, invalidate } of invalidResults) {
  test(`an already queued Main result cannot be sent with ${name}`, { timeout: 20000 }, async context => {
    const sent = []
    const channel = { async deliver(item) {
      if (item.purpose === 'result') sent.push(item)
      return { type: 'success' }
    } }
    let attempts = 0
    const host = await resultHost(context, { channel, onMainResult: () => rollover && ++attempts === 1 })
    const { engine } = host
    const address = external ? home : { ...home, conversationId: (await engine.createMainConversation(home)).conversationId }
    if (external) await host.receiveIssue()
    else await engine.sendMainMessage({ ...address, commandId: 'local', text: 'Read local.txt' })
    const queued = await drainToResult(engine, address, 'pending')
    const { ticketId } = queued
    await invalidate({ ...host, address, queued, ticketId })
    await engine.effects.resume()
    assert.deepEqual(sent, [])
    const history = await engine.getTicketDeliveries(ticketId)
    assert.equal(history.find(item => item.id === queued.id).state, 'dropped')
  })
}

test('a busy Main cannot release the Worker result and a superseded report discards its late reply', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'main-result-boundary-'))
  const root = join(directory, 'workspace')
  await mkdir(root)
  await writeFile(join(root, 'note.txt'), 'checked')
  let releaseMain
  const gate = new Promise(resolve => { releaseMain = resolve })
  let mainStarted = false
  let notificationToolResult
  const respond = options => {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (options.model === 'router') return routerResponse(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) return (async function* () {
        const notification = JSON.parse(text.split('\n').at(-1))
        if (notification.outcome?.status === 'success') {
          if (calls === 0) {
            yield* toolResponse('delegate_work', { goal: 'Accidental duplicate' }, 'notification-delegation')
            return
          }
          notificationToolResult = options.messages.findLast(message => message.role === 'tool')?.content
          mainStarted = true
          await gate
        }
        yield* textResponse('Main reviewed the result.')
      })()
      return calls === 0 ? toolResponse('delegate_work', {
        goal: 'Inspect note.txt.', constraints: 'Read only.', acceptanceCriteria: 'Report the observed text.',
      }) : textResponse('Work accepted.')
    }
    const next = [
      ['read_file', { path: 'note.txt' }],
      ['report_ready', { result: 'The note contains checked.', evidence: 'Read note.txt and observed checked.' }],
    ][calls]
    return next ? toolResponse(next[0], next[1], `worker-${calls}`) : textResponse('Finished.')
  }
  const environment = await LocalEnvironment.open({ id: 'workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    releaseMain()
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
    await environment.close()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'work', text: 'Read the note and tell me what it contains.' })
  await until(() => mainStarted)
  assert.match(JSON.stringify(notificationToolResult), /createdNewWork/u)
  assert.equal((await engine.getMainConversation({ instanceId: 'personal' })).works.length, 1)
  const work = (await engine.getMainConversation({ instanceId: 'personal' })).works[0]
  const ticketId = work.receipt.ticketId
  assert.equal((await engine.conversation(ticketId)).messages.some(message => message.purpose === 'result'), false)
  await storage.transaction('personal', async tx => {
    const report = await tx.get('report', ticketId)
    assert.deepEqual(report.artifacts, [])
    assert.deepEqual(report.toolFacts.map(fact => [fact.tool, fact.outcome]), [['read_file', 'success']])
    await tx.replace('report', ticketId, { ...report, id: `${report.id}:superseded` })
  })
  releaseMain()
  await until(() => storage.transaction('personal', async tx => {
    const update = await tx.get('work-update-head', work.brief.workItemId)
    return (await tx.get('main-update-command', update.id))?.state === 'discarded'
  }))
  assert.equal((await engine.conversation(ticketId)).messages.some(message => message.purpose === 'result'), false)
})
