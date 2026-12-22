import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { Engine, GitHubSource, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'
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
      if (text === 'Main checked local.txt') return yield* textResponse(text)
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
      if (text === 'Check local.txt in three ways.') {
        return yield* toolResponse('delegate_work', { items: ['contents', 'format', 'length'].map(aspect => ({
          goal: `Check local.txt ${aspect}.`, constraints: 'Read only.', acceptanceCriteria: `Report its ${aspect}.`,
        })) })
      }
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

test('Main history follows one three-item delegation through routing, reports, paging, missing links and restart', { timeout: 30000 }, async context => {
  const first = await resultHost(context)
  const { engine, storage } = first
  const { conversationId } = await engine.createMainConversation(home)
  const address = { ...home, conversationId }
  const command = { ...address, commandId: 'three-checks', text: 'Check local.txt in three ways.' }
  const sent = await engine.sendMainMessage(command)
  await engine.sendMainMessage(command)
  const pending = await engine.getRecentMainConversation(address, true)
  assert.equal(pending.works.length, 1)
  const [initial] = pending.works
  assert.equal(initial.brief.mainMessageId, sent.messageId)
  assert.equal(initial.brief.planned, false)
  assert.equal(initial.receipt.status, 'routing')
  assert.equal(initial.receipt.ticketId, undefined)
  assert.equal(initial.brief.requestedItems.length, 3)
  assert.ok(pending.messages.some(message => message.details?.some(detail => detail.kind === 'tool' && detail.workBriefId === initial.brief.id)))
  assert.ok((await engine.getRecentMainConversation(address)).messages.every(message => !message.details))
  await engine.effects.resume()
  const page = await engine.getRecentMainConversation(address)
  assert.deepEqual(page.works.map(work => work.brief.position), [0, 1, 2])
  assert.deepEqual(page.works.map(work => work.brief.goal), initial.brief.requestedItems.map(item => item.goal))
  assert.equal(new Set(page.works.map(work => work.receipt.ticketId)).size, 3)
  for (const work of page.works) {
    assert.equal(work.brief.id, initial.brief.id)
    assert.equal(work.brief.mainMessageId, sent.messageId)
    assert.equal(work.brief.planned, true)
    assert.equal(work.progress.running, false)
    assert.equal(work.progress.verification, 'evidence')
    assert.equal(work.progress.report.id, work.outcome.reportId)
    assert.equal(work.progress.report.assignmentId, work.control.assignment.id)
    assert.equal(work.progress.report.directionVersion, work.control.ticketVersion)
    assert.deepEqual(work.progress.deliveries.map(item => item.state), ['sent'])
    const reply = page.messages.find(message => message.workUpdate?.updateId === work.update.id)
    assert.equal(reply?.workUpdate.workBriefId, work.brief.id)
    assert.equal(reply.workUpdate.workItemId, work.brief.workItemId)
    assert.equal(reply.text, 'Main checked local.txt')
  }
  assert.deepEqual((await engine.getRecentMainConversation(home)).works, [])
  const [firstItem] = page.works
  const evidence = { workItemId: firstItem.brief.workItemId, ref: { kind: 'trigger' } }
  await assert.rejects(engine.readMainEvidence({ ...home, ...evidence }), { code: 'NOT_FOUND' })
  assert.match((await engine.readMainEvidence({ ...address, ...evidence })).text, /Check local.txt/u)
  await storage.transaction(home.instanceId, async tx => {
    const stored = await tx.get('work-brief', initial.brief.id)
    for (let index = 1; index <= 21; index++) {
      const id = `later-${index}`
      await tx.insert('work-brief', id, { ...stored, id, createdAt: stored.createdAt + index, mainMessageId: `later-message-${index}` })
      await tx.insert('work-receipt', id, { ...initial.receipt, workBriefId: id, status: 'rejected', reason: 'Rejected test plan' })
    }
    const { ticketId: _ticket, ...receipt } = firstItem.receipt
    await tx.replace('work-receipt', firstItem.brief.workItemId, receipt)
  })
  const { engine: resumed, storage: reopened } = await first.restart('second')
  for (const read of [() => resumed.getMainConversation({ ...address, limit: 1 }),
    () => resumed.getRecentMainConversation({ ...address, limit: 1 })]) {
    const history = await read()
    assert.equal(history.works.length, 23)
    assert.deepEqual(history.works.slice(0, 3).map(work => work.progress.report.id), page.works.map(work => work.progress.report.id))
    assert.ok(history.works.slice(3).every(work => work.status === 'rejected' && !work.control))
  }
  assert.match((await resumed.readMainEvidence({ ...address, ...evidence })).text, /Check local.txt/u)
  await reopened.transaction(home.instanceId, async tx => {
    await tx.remove('work-ticket', firstItem.receipt.ticketId)
    await tx.remove('work-receipt', page.works[1].brief.workItemId)
  })
  const incomplete = (await resumed.getMainConversation(address)).works.slice(0, 3)
  assert.deepEqual(incomplete.map(work => work.brief.position), [0, 1, 2])
  assert.equal(incomplete[0].receipt.ticketId, undefined)
  assert.equal(incomplete[1].receipt.status, 'missing')
  assert.equal(incomplete[1].control, undefined)
  assert.equal(incomplete[2].progress.report.id, page.works[2].progress.report.id)
  await assert.rejects(resumed.readMainEvidence({ ...address, ...evidence }), { code: 'WORK_NOT_ACCEPTED' })
})

test('named Main history links only trusted work updates, even when ordinary turns have identical text', { timeout: integrationBudget(30_000) }, async t => {
  const { engine, storage } = await resultHost(t)
  const { binding } = await engine.createMainConversation(home)
  const address = { ...home, conversationId: binding.conversationId }
  const ordinary = { commandId: 'ordinary', text: 'Main checked local.txt' }
  await engine.sendMainMessage({ ...home, ...ordinary })
  const sent = await engine.sendMainMessage({ ...address, ...ordinary })
  await engine.sendMainMessage({ ...address, commandId: 'split', text: 'Check local.txt in three ways.' })
  await engine.effects.resume()

  const other = await engine.getMainConversation(home)
  assert.notEqual(other.mainId, binding.mainId)
  assert.deepEqual(other.messages.map(message => [message.text, message.workUpdate]), [[ordinary.text, undefined], [ordinary.text, undefined]])
  const page = await engine.getMainConversation(address)
  const [work, sibling] = page.works
  const link = { workBriefId: work.brief.id, workItemId: work.brief.workItemId, updateId: work.update.id }
  const reply = page.messages.find(message => message.id.startsWith(`reply:main-update:${link.updateId}:`))
  assert.deepEqual(reply.workUpdate, link)
  assert.equal(reply.text, ordinary.text)
  assert.deepEqual(page.messages.filter(message => message.text === ordinary.text && !message.workUpdate).map(message => message.id),
    [sent.messageId, `reply:${sent.messageId}`])
  const accepted = page.messages.find(message => message.text === 'Work accepted.' && message.workUpdate?.workItemId === link.workItemId)
  assert.equal(accepted?.workUpdate.workBriefId, link.workBriefId)
  assert.notEqual(accepted.workUpdate.updateId, link.updateId)

  const prefix = `main-conversation:${binding.conversationId}:`
  const commandKey = prefix + link.updateId
  const replyKey = prefix + String(reply.sequence).padStart(16, '0')
  const siblingNotice = await storage.transaction(home.instanceId, tx => tx.get('work-update', sibling.update.id))
  assert.notEqual(siblingNotice.update.id, link.updateId)
  const { ticketId } = work.receipt
  const read = async () => {
    const forward = await engine.getMainConversation({ ...address, after: reply.sequence - 1, limit: 1 })
    const recent = await engine.getRecentMainConversation({ ...address, before: reply.sequence + 1, limit: 1 })
    for (const history of [forward, recent]) {
      assert.deepEqual(history.messages.map(message => [message.id, message.text]), [[reply.id, ordinary.text]])
    }
    return [forward.messages[0].workUpdate, recent.messages[0].workUpdate]
  }
  assert.deepEqual(await read(), [link, link])
  await storage.transaction(home.instanceId, async tx => {
    // An unscoped command with the same key must never fill a named conversation's gap.
    await tx.insert('main-update-command', link.updateId, await tx.get('main-update-command', commandKey))
  })
  for (const [name, kind, key, change] of [
    ['missing scoped command', 'main-update-command', commandKey],
    ['discarded command', 'main-update-command', commandKey, command => ({ ...command, state: 'discarded' })],
    ['wrong sequence', 'main-update-command', commandKey, command => ({ ...command, sequence: command.sequence + 1 })],
    ['wrong attempt', 'main-update-command', commandKey, command => ({ ...command, attempt: command.attempt + 1 })],
    ['wrong reply digest', 'main-update-command', commandKey, command => ({ ...command, replyDigest: '0'.repeat(64) })],
    ['incomplete reply', 'main-message', replyKey, message => ({ ...message, status: 'interrupted' })],
    ['missing notification', 'work-update', link.updateId],
    ['foreign Main', 'work-update', link.updateId, notice => ({ ...notice, mainId: other.mainId })],
    ['foreign brief owner', 'work-brief', link.workBriefId, brief => ({ ...brief, mainId: other.mainId })],
    ['substituted sibling notification', 'work-update', link.updateId, () => ({
      ...siblingNotice, update: { ...siblingNotice.update, id: link.updateId },
    })],
    ['sibling receipt', 'work-update', link.updateId, notice => ({ ...notice, receipt: sibling.receipt })],
    ['sibling outcome', 'work-update', link.updateId, notice => ({ ...notice, outcome: sibling.outcome })],
    ['wrong item', 'work-update', link.updateId, notice => ({ ...notice, update: { ...notice.update, workItemId: sibling.brief.workItemId } })],
    ['missing item receipt', 'work-receipt', link.workItemId],
    ['wrong ticket for item', 'work-item-ticket', link.workItemId, index => ({ ...index, ticketId: sibling.receipt.ticketId })],
    ['missing reverse link', 'work-ticket', ticketId],
    ['incomplete reverse link', 'work-ticket', ticketId, index => ({ workBriefId: index.workBriefId, workItemId: index.workItemId })],
    ['superseded report', 'report', ticketId, report => ({ ...report, id: 'replacement-report' })],
    ['wrong item for ticket', 'work-ticket', ticketId, index => ({ ...index, workItemId: sibling.brief.workItemId })],
  ]) {
    await t.test(name, async () => {
      const original = await storage.transaction(home.instanceId, async tx => {
        const value = await tx.get(kind, key)
        assert.ok(value)
        if (change) await tx.replace(kind, key, change(value))
        else await tx.remove(kind, key)
        return value
      })
      try {
        assert.deepEqual(await read(), [undefined, undefined])
      } finally {
        await storage.transaction(home.instanceId, tx => change ? tx.replace(kind, key, original) : tx.insert(kind, key, original))
      }
    })
  }
  assert.deepEqual(await read(), [link, link])
})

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
    assert.equal(page.works[0].progress.verification, 'evidence')
    assert.deepEqual(page.works[0].progress.deliveries, [])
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
  const resultLink = { workBriefId: local.brief.id, workItemId: local.brief.workItemId, updateId: local.update.id }
  assert.equal(completed.messages.at(-1).id, `reply:main-update:${local.update.id}:1`)
  assert.deepEqual(completed.messages.at(-1).workUpdate, resultLink)
  const afterRollover = await engine.getRecentMainConversation(address)
  assert.deepEqual(afterRollover.messages.find(message => message.id === completed.messages.at(-1).id)?.workUpdate, resultLink)
  assert.equal(first.reports.length, 2)
  for (const [index, [original, replay]] of first.reports.entries()) {
    assert.ok(JSON.stringify(original).includes([remote, local][index].outcome.reportId))
    assert.deepEqual(replay, original)
  }
  const second = await first.restart('second')
  assert.ok(second.lease.epoch > first.lease.epoch)
  const unknown = await drainToResult(second.engine, address, 'unknown')
  assert.equal(unknown.reconcileRequired, true)
  assert.deepEqual((await second.engine.getRecentMainConversation(address)).works[0].progress.deliveries.map(item => item.state), ['unknown'])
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
  { name: 'old Worker Session', async invalidate({ storage, ticketId }) {
    await storage.transaction(home.instanceId, async tx => {
      const assignment = await tx.get('assignment', ticketId)
      await tx.replace('assignment', ticketId, { ...assignment, sessionId: 'replacement-session' })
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
    const before = await engine.getMainConversation(address)
    const reply = before.messages.find(message => message.workUpdate?.updateId === before.works[0].update.id)
    assert.ok(reply)
    await invalidate({ ...host, address, queued, ticketId })
    const after = await engine.getRecentMainConversation(address)
    if (!external) {
      const original = after.messages.find(message => message.id === reply.id)
      assert.ok(original)
      assert.equal(original.workUpdate, undefined)
    }
    if (name === 'old direction' || name === 'old Assignment' || name === 'old Worker Session') {
      const [work] = after.works
      assert.equal(work.progress.verification, 'stale')
      assert.equal(work.progress.report, undefined)
      assert.equal(work.update?.status === 'success', false)
      assert.equal(work.outcome?.status === 'success', false)
      assert.deepEqual(work.progress.deliveries, [])
    }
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
