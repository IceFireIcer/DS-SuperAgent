import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ CoreError }, { Proactive }, { dispatchPreparationReview, preparationReviewNotices }, { preparationUsage }] =
  await reviewSources('model', 'proactive', 'preparation-review', 'preparation-review-usage')

function memoryStorage() {
  let records = new Map()
  let tail = Promise.resolve()
  const key = (instance, kind, id) => JSON.stringify([instance, kind, id])
  const store = {
    transaction(instanceId, operation) {
      const result = tail.then(async () => {
        const draft = structuredClone(records)
        const tx = {
          instanceId,
          async get(kind, id) { return structuredClone(draft.get(key(instanceId, kind, id))) },
          async insert(kind, id, value) {
            assert.equal(draft.has(key(instanceId, kind, id)), false)
            draft.set(key(instanceId, kind, id), structuredClone(value))
          },
          async replace(kind, id, value) {
            const exists = draft.has(key(instanceId, kind, id))
            if (exists) draft.set(key(instanceId, kind, id), structuredClone(value))
            return exists
          },
          async remove(kind, id) { return draft.delete(key(instanceId, kind, id)) },
          async scan(kind, { after, limit }) {
            const rows = [...draft].map(([id, value]) => ({ key: JSON.parse(id), value }))
              .filter(row => row.key[0] === instanceId && row.key[1] === kind && (after === undefined || row.key[2] > after))
              .map(row => ({ id: row.key[2], value: structuredClone(row.value) }))
              .sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id))
            const items = rows.slice(0, limit)
            return { items, ...(rows.length > limit && { cursor: items.at(-1).id }) }
          },
          async list(kind, limit) { return (await this.scan(kind, { limit })).items.map(row => row.value) },
        }
        const value = await operation(tx)
        records = draft
        return value
      })
      tail = result.catch(() => {})
      return result
    },
    async reconnect() { return store },
    async close() {},
  }
  return store
}

async function fixture() {
  const instanceId = 'review-fixture'
  const actorId = 'reviewer'
  const storage = memoryStorage()
  const counters = { approved: 0, stopped: 0, reconciled: 0, previews: 0, usage: 0 }
  const event = { id: 'event-1', instanceId, source: { kind: 'github', sourceInstanceId: 'github:fixture', actorId: 'poller' },
    threadId: 'fixture/project#1', objectId: 'comment-1', type: 'created', version: { order: 'opaque', value: 'v1' },
    authorId: 'author', authorKind: 'human', addressing: 'mention', text: 'Please prepare a draft.' }
  const rule = { id: 'rule-1', name: 'Prepare a draft', mode: 'prepare', enabled: true, communication: 'notify',
    match: { sourceInstanceIds: [event.source.sourceInstanceId], actorKinds: ['human'], addressing: ['mention'] },
    scope: 'fixture/project', budget: { maxRuns: 5, windowMs: 60_000 } }
  const run = { id: 'run-1', instanceId, ruleId: rule.id, ruleRevision: 1, controlRevision: 1, processingRevision: 0,
    eventId: event.id, sourceInstanceId: event.source.sourceInstanceId, threadId: event.threadId, objectId: event.objectId,
    mode: 'prepare', state: 'prepared', text: event.text, authorId: event.authorId, authorKind: event.authorKind,
    addressing: event.addressing, communication: 'notify', isolatedDirectory: 'E:/memory-fixture', directoryIdentity: '1:2:3',
    summary: 'Draft ready', evidence: 'Validated the fixture.', modelSteps: 2, writtenBytes: 12, createdAt: 100, expiresAt: 10_000,
    artifacts: [{ path: 'draft.txt', bytes: 9000, sha256: 'a'.repeat(64) }],
    budgetSnapshot: { maxRuns: 5, windowMs: 60_000, usedRuns: 1, remainingRuns: 4 } }
  const put = (kind, id, value) => storage.transaction(instanceId, async tx => {
    if (!await tx.replace(kind, id, value)) await tx.insert(kind, id, value)
  })
  const get = (kind, id) => storage.transaction(instanceId, tx => tx.get(kind, id))
  const changeRun = async patch => put('proactive-run', run.id, { ...await get('proactive-run', run.id), ...patch })
  await put('source-event', event.id, event)
  await put('source-object', JSON.stringify([instanceId, event.source.kind, run.sourceInstanceId, event.threadId, event.objectId]),
    { state: 'current', eventId: event.id })
  await put('proactive-run', run.id, run)
  await put('proactive-rule', 'proactive-rules', { revision: 1, rules: [rule] })
  await put('proactive-notice', 'recent', [run.id, run.id])
  const hooks = {}
  const owner = {
    async readProactiveArtifact(runId, path, offset, maxBytes) {
      counters.previews++
      assert.equal(maxBytes, 8192)
      await hooks.preview?.()
      return { runId, path, text: offset ? 'last page' : '<script>fixture</script>', bytes: 9000, sha256: 'a'.repeat(64),
        nextOffset: offset + Math.min(maxBytes, 9000 - offset), hasMore: offset + maxBytes < 9000 }
    },
  }
  const commands = {
    async approve(sourceId, command, approvingActor, guard) {
      assert.equal(sourceId, run.sourceInstanceId)
      assert.equal(approvingActor, actorId)
      await hooks.beforeMutation?.()
      return storage.transaction(instanceId, async tx => {
        await guard(tx)
        const current = await tx.get('proactive-run', command.runId)
        assert.equal(command.expectedRevision, current.ruleRevision)
        current.authorization = { kind: 'approval', action: 'establish-ticket', actorId, commandId: command.commandId,
          fingerprint: 'sealed-by-the-existing-proactive-service', authorizedAt: 1000 }
        await tx.replace('proactive-run', run.id, current)
        await tx.insert('proactive-work', run.id, { runId: run.id, ruleId: run.ruleId, ruleRevision: 1,
          sourceInstanceId: run.sourceInstanceId, eventId: run.eventId, status: 'routing', updatedAt: 1000 })
        counters.approved++
        return current
      })
    },
    async stop(sourceId, command, guard) {
      assert.equal(sourceId, run.sourceInstanceId)
      await hooks.beforeMutation?.()
      const result = await storage.transaction(instanceId, async tx => {
        await guard(tx)
        const current = await tx.get('proactive-run', command.runId)
        if (await tx.get('work-command', `proactive-stop:${command.commandId}`)) return current
        const stopped = { ...current, state: 'stopped', reason: command.reason }
        await tx.replace('proactive-run', run.id, stopped)
        await tx.insert('work-command', `proactive-stop:${command.commandId}`, { runId: command.runId })
        counters.stopped++
        return stopped
      })
      if (hooks.lostStopReply) throw new CoreError('COMMIT_UNKNOWN', 'Fixture acknowledgement lost.')
      return result
    },
  }
  const options = { instanceId, actorId, storage, commands, sourceOwner: sourceId => sourceId === run.sourceInstanceId ? owner : undefined,
    workRouter: { async stopInvalid() { counters.reconciled++ } },
    proactive: { rootDirectory: run.isolatedDirectory, now: () => 1000, pauseSourceInstanceId: 'product-desktop',
      sourceAvailable: () => true, async authorizeWork() {}, async authorizeAction() {}, async onPrepared() {} },
    sessions: { async readUsageSnapshot() { counters.usage++; return { status: 'missing' } } } }
  const call = (endpoint = 'preparation-review', payload = {}, extra = {}) => dispatchPreparationReview(endpoint,
    { instanceId, ...(endpoint === 'preparation-review-list' ? {} : { runId: run.id }), ...payload }, { ...options, ...extra })
  const decide = (page, action, commandId, extra) => call('preparation-review-command',
    { action, commandId, expectedRevision: page.revision }, extra)
  return { instanceId, actorId, run, event, rule, storage, options, counters, hooks, put, get, changeRun, call, decide }
}

async function actualPreparation(context) {
  const f = await fixture()
  const rootDirectory = await mkdtemp(join(process.cwd(), '.dsh-test-preparation-review-'))
  context.after(() => rm(rootDirectory, { force: true, recursive: true }))
  const bytes = Buffer.from('Verified draft')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const counts = { prepared: 0, routed: 0 }
  const proactive = { ...f.options.proactive, rootDirectory,
    async prepare({ isolatedDirectory }) {
      counts.prepared++
      await writeFile(join(isolatedDirectory, 'draft.txt'), bytes)
      return { summary: 'Draft', evidence: 'Validated', modelSteps: 1, artifacts: [{ path: 'draft.txt', bytes: bytes.length, sha256 }] }
    },
    async onPrepared(tx, run) {
      await tx.insert('proactive-work', run.id, { runId: run.id, ruleId: run.ruleId, ruleRevision: run.ruleRevision,
        eventId: run.eventId, sourceInstanceId: run.sourceInstanceId, status: 'routing', updatedAt: 1000 })
      if (f.hooks.failRouting) throw new CoreError('ROUTING_FAILED', 'Routing failed')
      counts.routed++
    },
  }
  const service = new Proactive(f.storage, f.instanceId, proactive)
  const candidate = { ...f.event, eventId: f.event.id, sourceInstanceId: f.run.sourceInstanceId }
  const [run] = await service.evaluate(candidate)
  assert.equal(run.state, 'prepared', run.reason)
  assert.equal((await service.evaluate(candidate))[0].id, run.id)
  const options = { proactive, sourceOwner: () => ({ readProactiveArtifact: service.readArtifact.bind(service) }), commands: {
    async approve(sourceId, command, actorId, guard) {
      await f.hooks.beforeApprove?.()
      return service.approve(command, actorId, guard)
    },
    async stop(sourceId, command, guard) {
      await f.hooks.beforeStop?.()
      return service.stop(command, guard)
    },
  } }
  const call = (endpoint = 'preparation-review', payload = {}, extra = {}) => f.call(endpoint, { ...payload, runId: run.id }, { ...options, ...extra })
  const decide = (page, action, commandId, extra) => call('preparation-review-command', { action, commandId, expectedRevision: page.revision }, extra)
  const records = kind => f.storage.transaction(f.instanceId, async tx => (await tx.scan(kind, { limit: 20 })).items)
  return { ...f, counts, call, decide, records, run }
}

test('Proactive approves a repeated trigger exactly once and rolls its guard receipt back with failed routing', async context => {
  const f = await actualPreparation(context)
  const page = await f.call()
  const file = await f.call('preparation-review-preview', { fileId: page.files[0].fileId, expectedRevision: page.revision })
  assert.equal(file.text, 'Verified draft')
  f.hooks.failRouting = true
  await assert.rejects(f.decide(page, 'continue', 'approve'), { code: 'ROUTING_FAILED' })
  assert.equal((await f.call()).state, 'reviewable')
  assert.equal((await f.records('work-command')).length, 0)
  assert.equal((await f.records('proactive-work')).length, 0)
  f.hooks.failRouting = false
  f.hooks.beforeStop = () => f.decide(page, 'continue', 'approve')
  await assert.rejects(f.decide(page, 'stop', 'other-client'), { code: 'WORK_VERSION_CHANGED' })
  await f.decide(page, 'continue', 'approve')
  assert.equal((await f.call()).state, 'authorized')
  assert.deepEqual(f.counts, { prepared: 1, routed: 1 })
  assert.equal((await f.records('delivery')).length, 0)
})

test('Proactive honors a remote stop between the local read and approval transaction and replays its receipt', async context => {
  const f = await actualPreparation(context)
  const client = { id: 'remote', grants: [{ instanceId: f.instanceId, capabilities: ['read', 'command'] }] }
  await f.put('client', client.id, client)
  const local = await f.call()
  const remote = await f.call('preparation-review', {}, { client })
  f.hooks.beforeApprove = () => f.decide(remote, 'stop', 'remote-stop', { client })
  await assert.rejects(f.decide(local, 'continue', 'stale-approval'), { code: 'WORK_VERSION_CHANGED' })
  await f.decide(remote, 'stop', 'remote-stop', { client })
  const current = await f.call('preparation-review', { pendingCommandId: 'remote-stop' }, { client })
  assert.equal(current.state, 'stopped')
  assert.equal(current.receipt.complete, true)
  assert.equal(f.counters.reconciled, 1)
  assert.deepEqual(f.counts, { prepared: 1, routed: 0 })
  assert.equal((await f.records('delivery')).length, 0)
})

test('preparation review projects live facts, deduplicates notices and keeps observations in bounded history', async () => {
  const f = await fixture()
  const page = await f.call()
  assert.equal(page.state, 'reviewable')
  assert.equal(page.canContinue, true)
  assert.equal(page.canStop, true)
  assert.equal(page.usage.status, 'missing')
  assert.deepEqual(page.source, { sourceInstanceId: f.run.sourceInstanceId, eventId: f.event.id,
    threadId: f.event.threadId, objectId: f.event.objectId })
  assert.doesNotMatch(JSON.stringify(page), /memory-fixture|directoryIdentity|fingerprint|sourceGrant/u)
  const notices = () => f.storage.transaction(f.instanceId, tx => preparationReviewNotices(tx, f.options))
  assert.equal((await notices()).length, 1)
  await f.put('proactive-run', 'run-2', { ...f.run, id: 'run-2', state: 'observed', linkedRunId: f.run.id, modelSteps: 0 })
  const first = await f.call('preparation-review-list', { limit: 1 })
  assert.equal(first.items.length, 1)
  assert.ok(first.cursor)
  assert.notEqual(first.cursor, f.run.id)
  const next = await f.call('preparation-review-list', { limit: 1, after: first.cursor })
  assert.equal(next.items[0].state, 'observed')
  assert.equal(next.items[0].linked, true)
  await f.changeRun({ state: 'observed' })
  assert.equal((await notices()).length, 0)
})

test('preparation review rejects stale actions before and inside the mutation transaction', async () => {
  const f = await fixture()
  const page = await f.call()
  f.hooks.beforeMutation = () => f.changeRun({ summary: 'Changed by another client' })
  await assert.rejects(f.decide(page, 'stop', 'old-stop'), { code: 'WORK_VERSION_CHANGED' })
  assert.equal(f.counters.stopped, 0)
  assert.equal((await f.get('proactive-run', f.run.id)).state, 'prepared')
  assert.equal((await f.storage.transaction(f.instanceId, tx => tx.scan('work-command', { limit: 10 }))).items.length, 0)
  delete f.hooks.beforeMutation
  await assert.rejects(f.decide(page, 'continue', 'old-approve'), { code: 'WORK_VERSION_CHANGED' })
  const current = await f.call()
  await f.decide(current, 'continue', 'approved')
  assert.equal(f.counters.approved, 1)
  await assert.rejects(f.decide(current, 'stop', 'another-client-stop'), { code: 'WORK_VERSION_CHANGED' })
  assert.equal(f.counters.stopped, 0)
})

test('preparation review reconciles a lost stop acknowledgement with one durable mutation and the original command ID', async () => {
  const f = await fixture()
  const page = await f.call()
  f.hooks.lostStopReply = true
  await assert.rejects(f.decide(page, 'stop', 'same-stop'), { code: 'COMMIT_UNKNOWN' })
  assert.equal(f.counters.stopped, 1)
  const readback = await f.call('preparation-review', { pendingCommandId: 'same-stop' })
  assert.equal(readback.state, 'stopped')
  assert.deepEqual(readback.receipt, { commandId: 'same-stop', action: 'stop', complete: false })
  f.hooks.lostStopReply = false
  await f.decide(page, 'stop', 'same-stop')
  assert.equal(f.counters.stopped, 1)
  assert.equal(f.counters.reconciled, 1)
  assert.equal((await f.call('preparation-review', { pendingCommandId: 'same-stop' })).receipt.complete, true)
  await assert.rejects(f.decide(page, 'continue', 'same-stop'), { code: 'IDENTITY_CONFLICT' })
})

test('preparation review approves once, returns an explicit receipt and does not publish external results', async () => {
  const f = await fixture()
  const page = await f.call()
  await f.decide(page, 'continue', 'one-approval')
  await f.decide(page, 'continue', 'one-approval')
  const current = await f.call('preparation-review', { pendingCommandId: 'one-approval' })
  assert.equal(current.state, 'authorized')
  assert.equal(current.routing, 'routing')
  assert.equal(current.canContinue, false)
  assert.equal(f.counters.approved, 1)
  assert.equal((await f.storage.transaction(f.instanceId, tx => tx.scan('delivery', { limit: 10 }))).items.length, 0)
  assert.equal((await f.storage.transaction(f.instanceId, tx => preparationReviewNotices(tx, f.options))).length, 0)
})

test('preparation review preview uses a verified file identity, real byte offsets and post-read authorization', async () => {
  const f = await fixture()
  const page = await f.call()
  const request = { fileId: page.files[0].fileId, expectedRevision: page.revision }
  const first = await f.call('preparation-review-preview', request)
  assert.equal(first.text, '<script>fixture</script>')
  assert.equal(first.hasMore, true)
  assert.equal(first.nextOffset, 8192)
  const last = await f.call('preparation-review-preview', { ...request, offset: first.nextOffset })
  assert.equal(last.hasMore, false)
  assert.equal(last.nextOffset, 9000)
  await assert.rejects(f.call('preparation-review-preview', { ...request, fileId: '../private' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(f.call('preparation-review-preview', { ...request, offset: -1 }), { code: 'INVALID_INPUT' })
  f.hooks.preview = () => f.changeRun({ artifacts: [] })
  await assert.rejects(f.call('preparation-review-preview', request), { code: 'WORK_VERSION_CHANGED' })
  assert.equal(f.counters.approved + f.counters.stopped, 0)
})

test('preparation review rechecks source grants after file or usage reads and hides revoked history and notices', async () => {
  const f = await fixture()
  let allowed = true
  f.options.proactive.authorizeWork = async () => { if (!allowed) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Fixture revoked.') }
  const page = await f.call()
  f.hooks.preview = () => { allowed = false }
  await assert.rejects(f.call('preparation-review-preview', { fileId: page.files[0].fileId, expectedRevision: page.revision }),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.deepEqual((await f.call('preparation-review-list')).items, [])
  assert.equal((await f.storage.transaction(f.instanceId, tx => preparationReviewNotices(tx, f.options))).length, 0)
  allowed = true
  f.options.sessions.readUsageSnapshot = async () => { allowed = false; return { status: 'missing' } }
  await assert.rejects(f.call(), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('preparation review respects live remote grants and restricts local-only actions and file data', async () => {
  const f = await fixture()
  const client = { id: 'remote-1', label: 'Fixture', grants: [{ instanceId: f.instanceId, capabilities: ['read', 'command'] }] }
  await f.put('client', client.id, client)
  const remote = { client }
  const page = await f.call('preparation-review', {}, remote)
  assert.equal(page.canContinue, false)
  assert.equal(page.canStop, true)
  assert.equal(page.canPreview, false)
  for (const field of ['text', 'files', 'evidence', 'source', 'usage', 'scope']) assert.equal(field in page, false)
  await assert.rejects(f.decide(page, 'continue', 'remote-approval', remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(f.call('preparation-review-preview', { fileId: 'file', expectedRevision: page.revision }, remote),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  await f.decide(page, 'stop', 'remote-stop', remote)
  await f.put('client', client.id, { ...client, grants: [{ instanceId: f.instanceId, capabilities: ['read'] }] })
  await assert.rejects(f.decide(page, 'stop', 'remote-stop', remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await f.put('client', client.id, { ...client, revokedAt: 1001 })
  await assert.rejects(f.call('preparation-review', {}, remote), { code: 'CLIENT_REVOKED' })
})

test('preparation review fails closed without a guarded command adapter and keeps actual policy, pause and expiry states', async () => {
  const f = await fixture()
  const readOnly = await f.call('preparation-review', {}, { commands: undefined })
  assert.equal(readOnly.commandsAvailable, false)
  assert.equal(readOnly.canContinue, false)
  assert.equal(readOnly.canStop, false)
  assert.equal(readOnly.canPreview, true)
  await f.put('execution-pause', 'active', { all: 0, background: 1, project: 0, work: 0 })
  assert.equal((await f.call()).blocked, 'paused')
  await f.put('execution-pause', 'active', {})
  f.options.proactive.authorizeAction = async () => { throw new CoreError('OPERATION_NOT_AUTHORIZED', 'Policy changed.') }
  assert.equal((await f.call()).blocked, 'policy')
  f.options.proactive.authorizeAction = async () => {}
  for (const [patch, expected] of [
    [{ state: 'running' }, 'preparing'], [{ state: 'failed' }, 'failed'], [{ state: 'stopped' }, 'stopped'],
    [{ state: 'budget-exhausted', budgetWait: { revision: 2, queued: true } }, 'waiting'],
    [{ state: 'prepared', expiresAt: 500 }, 'expired'],
  ]) {
    await f.changeRun(patch)
    const page = await f.call()
    assert.equal(page.state, expected)
    assert.equal(page.canContinue, false)
  }
})

test('preparation review exposes only a fully linked, actor-authorized Ticket and never continues malformed routing state', async () => {
  const f = await fixture()
  const record = { runId: f.run.id, sourceInstanceId: f.run.sourceInstanceId, eventId: f.event.id, ruleId: f.rule.id, ruleRevision: 1,
    status: 'accepted', ticketId: 'ticket-1' }
  await f.put('proactive-work', f.run.id, { ...record, ruleRevision: 99 })
  assert.equal((await f.call()).canContinue, false)
  await f.put('proactive-work', f.run.id, record)
  await f.put('proactive-work-source', f.event.id, { runId: f.run.id, ticketId: 'ticket-1' })
  await f.put('ticket', 'ticket-1', { id: 'ticket-1', instanceId: f.instanceId, triggerId: 'trigger-1', state: 'open', directionVersion: 1 })
  const trigger = { id: 'trigger-1', instanceId: f.instanceId, eventId: f.event.id,
    source: { kind: 'desktop', sourceInstanceId: 'product-desktop', actorId: f.actorId },
    proactive: { runId: f.run.id, sourceInstanceId: f.run.sourceInstanceId, sourceEventId: f.event.id, ruleRevision: 1 } }
  await f.put('trigger', trigger.id, trigger)
  await f.put('intent', 'ticket-1', { instanceId: f.instanceId, ticketId: 'ticket-1', state: 'running', reason: 'working' })
  assert.equal((await f.call()).ticketId, 'ticket-1')
  await f.put('trigger', trigger.id, { ...trigger, source: { ...trigger.source, actorId: 'someone-else' } })
  const hidden = await f.call()
  assert.equal(hidden.ticketId, undefined)
  assert.equal(hidden.canStop, false)
})

test('preparation review rejects foreign input, altered command identities and cross-client cursors', async () => {
  const f = await fixture()
  await assert.rejects(f.call('preparation-review', { instanceId: 'other' }), { code: 'INVALID_INPUT' })
  await assert.rejects(f.call('preparation-review', { path: '../private' }), { code: 'INVALID_INPUT' })
  await assert.rejects(f.call('preparation-review-list', { limit: 51 }), { code: 'INVALID_INPUT' })
  await f.put('proactive-run', 'run-2', { ...f.run, id: 'run-2' })
  const page = await f.call('preparation-review-list', { limit: 1 })
  await assert.rejects(f.call('preparation-review-list', { after: page.cursor }, { actorId: 'other' }), { code: 'WORK_VERSION_CHANGED' })
  const current = await f.call()
  f.options.commands.stop = async () => f.get('proactive-run', f.run.id)
  await assert.rejects(f.decide(current, 'stop', 'ignored-guard'), { code: 'COMMIT_UNKNOWN' })
})

test('preparation counts separate calls in one turn and ignores replayed events without provider receipts', async () => {
  const f = await fixture()
  const calls = [2, 5, 8, 11].map(seq => ({ seq, messageId: 'one-request', provider: 'fixture', model: 'fixture',
    usage: { calls: 1, reportedCalls: 1, totalTokens: 150 } }))
  const sessions = { async readUsageSnapshot() {
    return { status: 'available', usage: { calls: 4, reportedCalls: 4, totalTokens: 600 }, calls: [...calls, calls[1]] }
  } }
  assert.deepEqual(await preparationUsage({ ...f.run, modelSteps: 4 }, sessions),
    { status: 'available', calls: 4, reported: 4, tokens: 600, unpriced: 4, charges: [] })
})

test('preparation usage counts actual observed calls once, separates currencies and preserves missing prices and observation gaps', async () => {
  const f = await fixture()
  const usage = { calls: 1, reportedCalls: 1, totalTokens: 12, inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const call = (id, cost) => ({ callId: id, provider: 'fixture', model: 'fixture', usage, ...(cost && { cost }) })
  const usd = call('usd', { kind: 'actual', amount: 0.2, currency: 'USD', basis: 'Invoice' })
  const eur = call('eur', { kind: 'actual', amount: 0.3, currency: 'EUR', basis: 'Invoice' })
  const sessions = { async readUsageSnapshot(id, options) {
    assert.equal(id, 'proactive-' + createHash('sha256').update(f.run.id).digest('hex'))
    assert.deepEqual(options, { maxEvents: 20_000, calls: true })
    return { status: 'available', usage: { ...usage, calls: 4, reportedCalls: 3, totalTokens: 36 },
      calls: [usd, usd, eur, call('unknown')] }
  } }
  const report = await preparationUsage(f.run, sessions)
  assert.equal(report.calls, 4)
  assert.equal(report.reported, 3)
  assert.equal(report.tokens, 36)
  assert.equal(report.unpriced, 2)
  assert.deepEqual(report.charges.map(value => [value.currency, value.amount]), [['USD', 0.2], ['EUR', 0.3]])
  assert.equal(await preparationUsage({ ...f.run, state: 'observed' }, sessions), undefined)
  assert.deepEqual(await preparationUsage(f.run), { status: 'missing' })
  assert.deepEqual(await preparationUsage(f.run, { async readUsageSnapshot() { return { status: 'over-budget' } } }),
    { status: 'over-budget' })
})
