import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { createProductHost } from '../dist/index.js'
import { ProductUsage } from '../dist/product-usage.js'
import { SqliteStorage } from '../dist/storage.js'
import { UsageBudgets, usageBudgetFields } from '../dist/usage-budgets.js'

const instanceId = 'private'
const route = { provider: 'mock', model: 'budgeted' }
const price = { ...route, currency: 'USD', basis: 'Fixture rates', inputPerMillion: 1000, outputPerMillion: 2000 }
const exceeded = { code: 'USAGE_BUDGET_EXCEEDED' }
const unpriced = { code: 'USAGE_PRICE_UNKNOWN' }
const invalid = { code: 'INVALID_INPUT' }
const request = (overrides = {}) => ({ ...route, requestId: randomUUID(), lane: 'foreground', purpose: 'conversation',
  inputTokens: 60, outputTokens: 20, durationMs: 1000, ...overrides })
const usage = (inputTokens = 20, outputTokens = 10) => ({ calls: 1, reportedCalls: 1, inputTokens, outputTokens,
  cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: inputTokens + outputTokens })

async function fixture(t, prices = [price]) {
  const root = await mkdtemp(join(tmpdir(), '.dsh-test-usage-budgets-'))
  const databasePath = join(root, 'state.sqlite')
  const storage = await SqliteStorage.open(databasePath, { busyTimeoutMs: 2000 })
  const clock = { at: Date.UTC(2026, 0, 30, 12) }
  const now = () => clock.at
  const budgets = new UsageBudgets(storage, instanceId, prices, now)
  const call = (endpoint, payload = {}) => budgets.dispatch(endpoint, { instanceId, ...payload })
  const save = options => call('usage-budget-save', { commandId: randomUUID(), expectedRevision: 0, level: 'global', period: 'day', ...options })
  const rows = async () => (await call('usage-budget-list')).budgets
  const row = async id => (await rows()).find(item => item.id === id)
  t.after(async () => {
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  return { budgets, storage, databasePath, root, clock, now, save, call, row, rows }
}

test('no matching scope leaves no ledger entries and settings mutations use exact commands and revisions', async t => {
  const { budgets, storage, save, call, rows } = await fixture(t)
  assert.deepEqual(usageBudgetFields['usage-budget-list'], ['instanceId'])
  const records = () => storage.transaction(instanceId, tx => tx.scan('usage-budget', { limit: 100 }))
  assert.equal(await budgets.reserve(request()), undefined)
  await budgets.settle(undefined, usage(), 20)
  await budgets.cancel(undefined)
  assert.deepEqual((await records()).items, [])
  const rule = { id: 'project-budget', level: 'project', targetId: 'alpha', commandId: 'save-project', limits: { calls: 1 } }
  const saved = await save(rule)
  assert.deepEqual(await save(rule), saved)
  await assert.rejects(save({ ...rule, limits: { calls: 2 } }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(save({ ...rule, commandId: 'stale' }), { code: 'CONFIG_REVISION_CONFLICT' })
  await assert.rejects(call('usage-budget-list', { instanceId: 'another' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const before = await records()
  assert.equal(await budgets.reserve(request({ projectId: 'beta' })), undefined)
  assert.deepEqual(await records(), before)
  for (const fields of [{ limits: {} }, { limits: { tokens: -1 } }, { limits: { unknown: 1 } }, { limits: { calls: 0.1 } },
    { limits: { amount: 10 } }, { limits: { amount: 10 }, currency: 'usd' }, { limits: { calls: 1 }, foregroundReserve: { calls: 2 } },
    { level: 'background', limits: { tokens: 5 }, foregroundReserve: { tokens: 1 } }, { level: 'work', limits: { calls: 1 } },
    { level: 'purpose', targetId: 'invented', limits: { calls: 1 } }]) await assert.rejects(save(fields), invalid)
  const remove = { id: saved.id, expectedRevision: 1, commandId: 'remove' }
  assert.deepEqual(await call('usage-budget-delete', remove), { id: saved.id, deleted: true })
  assert.deepEqual(await call('usage-budget-delete', remove), { id: saved.id, deleted: true })
  assert.deepEqual(await rows(), [])
})

test('embedding is rejected for budget saves, reservations and background checks', async t => {
  const { budgets, save } = await fixture(t)
  const fields = { level: 'purpose', targetId: 'embedding', limits: { calls: 1 } }
  await assert.rejects(save(fields), invalid)
  const shared = await save({ limits: { calls: 1 } })
  await assert.rejects(save({ ...fields, id: shared.id, expectedRevision: shared.revision }), invalid)
  await assert.rejects(budgets.reserve(request({ purpose: 'embedding' })), invalid)
  const task = { id: 'batch', stage: 'execution', purpose: 'embedding', evidence: [], nextStep: 'Process the batch.' }
  await assert.rejects(budgets.background.check(task), invalid)
  await assert.rejects(budgets.background.run(task, () => budgets.reserve(request())), invalid)
  const state = await budgets.list()
  assert.equal(state.budgets[0].level, 'global')
  assert.equal(state.pending, 0)
  assert.deepEqual(state.background, [])
})

test('historical embedding reservations reconcile and remain visible in budgets and usage reports', async t => {
  const { budgets, storage, clock, row, call } = await fixture(t)
  const attempt = request({ purpose: 'embedding', lane: 'background' })
  const { requestId, purpose, lane } = attempt
  await storage.transaction(instanceId, async tx => {
    await tx.insert('usage-budget', 'rule:legacy', { id: 'legacy', revision: 1, level: 'purpose', targetId: purpose,
      period: 'day', limits: { calls: 2 }, foregroundReserve: {} })
    await tx.insert('usage-budget', `reservation:${requestId}`, { request: attempt, fingerprint: 'legacy', at: clock.at,
      rate: price, accounts: [] })
    await tx.insert('auxiliary-usage', requestId, { id: requestId, instanceId, ...route, purpose, lane,
      at: clock.at, elapsedMs: 15, usage: usage() })
  })
  assert.equal((await row('legacy')).reserved.calls, 1)
  assert.deepEqual(await budgets.reconcile(), { settled: 1, unresolved: 0 })
  const current = await row('legacy')
  assert.equal(current.targetId, 'embedding')
  assert.equal(current.used.tokens, 30)
  assert.equal(current.remaining.calls, 1)
  await call('usage-budget-delete', { id: 'legacy', expectedRevision: 1, commandId: 'remove' })
  const report = await new ProductUsage(storage, instanceId, undefined).read()
  assert.equal(report.purposes.embedding.totalTokens, 30)
})

test('independent connections race for background slots while a foreground call can still reserve every resource', async t => {
  const { budgets, storage, now, save, row } = await fixture(t)
  const second = await storage.reconnect()
  const other = new UsageBudgets(second, instanceId, [price], now)
  const limits = { calls: 3, tokens: 240, amount: 0.3, durationMs: 3000, concurrency: 3 }
  const foregroundReserve = { calls: 1, tokens: 80, amount: 0.1, durationMs: 1000, concurrency: 1 }
  await save({ id: 'day', currency: 'USD', limits, foregroundReserve })
  try {
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => (index % 2 ? other : budgets)
      .reserve(request({ lane: 'background', purpose: 'classification' }))))
    const accepted = attempts.filter(entry => entry.status === 'fulfilled').map(entry => entry.value)
    assert.equal(accepted.length, 2)
    for (const attempt of attempts.filter(entry => entry.status === 'rejected')) assert.equal(attempt.reason.code, exceeded.code)
    const before = await row('day')
    assert.deepEqual(before.backgroundRemaining, { amount: 0, tokens: 0, calls: 0, durationMs: 0, concurrency: 0 })
    assert.equal(before.reserved.amount, 0.2)
    const main = await budgets.reserve(request())
    assert.equal((await row('day')).reserved.concurrency, 3)
    await assert.rejects(other.reserve(request()), exceeded)
    await other.cancel(accepted[0])
    await other.cancel(accepted[0])
    await budgets.settle(main, usage(), 250)
    await other.settle(main, usage(), 250)
    await budgets.cancel(main)
    await budgets.settle(accepted[1], usage(), 300)
    const after = await row('day')
    assert.deepEqual(after.used, { calls: 2, tokens: 60, amount: 0.08, durationMs: 550, concurrency: 0 })
    assert.equal(after.reserved.calls, 0)
    assert.equal(after.backgroundRemaining.calls, 1)
    const last = await other.reserve(request({ lane: 'background', purpose: 'summary' }))
    assert.ok(last)
    await budgets.cancel(last)
  } finally { await second.close() }
})

test('each metric independently protects foreground headroom and rejects excess before a model call', async t => {
  const { budgets, save, row } = await fixture(t)
  let revision = 0
  for (const [key, value] of Object.entries({ amount: 0.1, tokens: 80, durationMs: 1000, calls: 1, concurrency: 1 })) {
    const limits = { [key]: value }
    const rule = await save({ id: 'protected', expectedRevision: revision, limits, foregroundReserve: limits,
      ...(key === 'amount' ? { currency: 'USD' } : {}) })
    revision = rule.revision
    await assert.rejects(budgets.reserve(request({ lane: 'background' })), exceeded)
    const id = await budgets.reserve(request())
    await assert.rejects(budgets.reserve(request()), exceeded)
    assert.equal((await row('protected')).reserved[key], value)
    await budgets.cancel(id)
  }
})

test('scoped background calls retain their lane across awaits and never borrow another project or purpose', async t => {
  const { budgets, save, row } = await fixture(t)
  const task = { id: 'batch-a', stage: 'classification', projectId: 'alpha',
    evidence: ['Bounded candidate batch'], nextStep: 'Assess the remaining candidates.' }
  await save({ id: 'classifier', level: 'purpose', targetId: 'classification', limits: { calls: 1 } })
  await save({ id: 'alpha', level: 'project', targetId: 'alpha', limits: { calls: 2 }, foregroundReserve: { calls: 1 } })
  await save({ id: 'other', level: 'project', targetId: 'other', limits: { calls: 1 } })
  const call = request()
  const [classification, explicit] = await Promise.all([
    budgets.background.run(task, async () => {
      await Promise.resolve()
      return budgets.reserve(call)
    }),
    budgets.reserve(request({ projectId: 'alpha' })),
  ])
  assert.equal(await budgets.background.run(task, () => budgets.reserve(call)), classification)
  await assert.rejects(budgets.background.run(task, () => budgets.reserve(request({ projectId: 'other' }))), { code: 'IDENTITY_CONFLICT' })
  assert.equal((await row('classifier')).backgroundReserved.calls, 1)
  assert.equal((await row('alpha')).reserved.calls, 2)
  assert.equal((await row('alpha')).backgroundReserved.calls, 1)
  await assert.rejects(budgets.background.run({ ...task, id: 'batch-b' }, () => budgets.reserve(request())), exceeded)
  await budgets.settle(classification, usage(), 100)
  await budgets.settle(classification, usage(), 100)
  await budgets.cancel(explicit)
  assert.equal((await row('classifier')).used.calls, 1)
  assert.equal((await row('alpha')).used.calls, 1)
  assert.equal((await row('other')).used.calls, 0)
  assert.equal((await budgets.list()).background[0].id, 'batch-b')
  assert.ok(await budgets.reserve(request({ projectId: 'other' })))
})

test('unknown model prices preserve the blocked route until it has a valid estimate in the budget currency', async t => {
  const { budgets, storage, now, save } = await fixture(t, [])
  const task = { id: 'scheduled', stage: 'preparation', evidence: ['Scheduled report'], nextStep: 'Prepare the report.' }
  await save({ id: 'money', level: 'background', limits: { amount: 0.1 }, currency: 'USD' })
  await assert.rejects(budgets.background.run(task, () => budgets.reserve(request())), unpriced)
  const blocked = await budgets.list()
  assert.equal(blocked.background[0].reason, 'price')
  assert.equal(blocked.budgets[0].lastPriceFailureAt, now())
  assert.equal(blocked.pending, 0)
  const validate = async () => true
  const enqueue = async (tx, checkpoint) => tx.insert('eval-command', checkpoint.id, checkpoint.estimate)
  for (const rates of [[], [{ ...price, model: 'another' }], [{ ...price, currency: 'EUR' }], [{ ...price, inputPerMillion: 2000 }]]) {
    const restored = new UsageBudgets(storage, instanceId, rates, now)
    assert.equal(await restored.background.resume(validate, enqueue), 0)
  }
  const restored = new UsageBudgets(storage, instanceId, [price], now)
  assert.equal(await restored.background.resume(validate, enqueue), 1)
  assert.deepEqual(await storage.transaction(instanceId, tx => tx.get('eval-command', task.id)), {
    ...route, inputTokens: 60, outputTokens: 20, durationMs: 1000,
  })
  assert.deepEqual((await restored.list()).background, [])
})

test('subagents inherit the accepted ticket, work, workspace and project while goals, purposes and lanes stay separate', async t => {
  const { budgets, save, storage, row, rows } = await fixture(t)
  await storage.transaction(instanceId, async tx => {
    await tx.insert('work-ticket', 'ticket', { workBriefId: 'parent', workItemId: 'item', ticketId: 'ticket' })
    await tx.insert('work-item', 'item', { id: 'item', workBriefId: 'parent' })
    await tx.insert('work-brief', 'parent', { id: 'parent', instanceId, workspace: { workspaceId: 'ws', projectId: 'repo' } })
  })
  for (const [level, targetId] of [['workspace', 'ws'], ['project', 'repo'], ['work', 'parent'], ['work', 'item'], ['goal', 'release'],
    ['purpose', 'classification'], ['purpose', 'delegation'], ['foreground'], ['background']]) {
    await save({ id: targetId ?? level, level, ...(targetId ? { targetId } : {}), limits: { calls: targetId === 'parent' ? 1 : 5 } })
  }
  const child = request({ role: 'subagent', ticketId: 'ticket', purpose: 'delegation', lane: 'background', goalId: 'release' })
  const id = await budgets.reserve(child)
  assert.equal(await budgets.reserve(child), id)
  await assert.rejects(budgets.reserve({ ...child, model: 'other' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(budgets.reserve(request({ ticketId: 'ticket', projectId: 'other' })), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(budgets.reserve(request({ workBriefId: 'parent', purpose: 'planning' })), exceeded)
  await budgets.settle(id, usage(), 35)
  await assert.rejects(budgets.reserve(child), { code: 'USAGE_BUDGET_CLOSED' })
  await assert.rejects(budgets.reserve(request({ workItemId: 'item' })), exceeded)
  for (const budget of await rows()) {
    assert.equal(budget.used.calls, ['foreground', 'classification'].includes(budget.id) ? 0 : 1, budget.id)
    assert.equal(budget.reserved.calls, 0)
  }
  const classifier = await budgets.reserve(request({ purpose: 'classification', lane: 'background', projectId: 'other' }))
  await budgets.settle(classifier, usage(), 10)
  assert.equal((await row('classification')).used.calls, 1)
  assert.equal((await row('repo')).used.calls, 1)
  assert.equal((await row('background')).used.calls, 2)
})

test('UTC resets keep live slots and charge the start period while other levels continue to apply', async t => {
  const { budgets, save, row, clock } = await fixture(t)
  await save({ id: 'daily', limits: { calls: 1, concurrency: 1 } })
  await save({ id: 'monthly', period: 'month', limits: { calls: 2 } })
  await save({ id: 'project', level: 'project', targetId: 'p', period: 'lifetime', limits: { calls: 2 } })
  const attempt = () => budgets.reserve(request({ projectId: 'p' }))
  clock.at = Date.UTC(2026, 0, 30, 23, 59, 59, 900)
  const id = await attempt()
  clock.at += 200
  const nextDay = await row('daily')
  assert.equal(nextDay.reserved.calls, 0)
  assert.equal(nextDay.reserved.concurrency, 1)
  await assert.rejects(attempt(), exceeded)
  await budgets.settle(id, usage(), 200)
  assert.equal((await row('daily')).used.calls, 0)
  assert.equal((await row('monthly')).used.calls, 1)
  await budgets.settle(await attempt(), usage(), 10)
  await assert.rejects(attempt(), exceeded)
  assert.equal((await row('monthly')).remaining.calls, 0)
  clock.at = Date.UTC(2026, 1, 1)
  assert.equal((await row('daily')).remaining.calls, 1)
  assert.equal((await row('monthly')).remaining.calls, 2)
  await assert.rejects(attempt(), exceeded)
  assert.equal((await row('project')).remaining.calls, 0)
  assert.ok(await budgets.reserve(request({ projectId: 'q' })))
})

test('unknown and conflicting rates block spending and unpriced actuals cannot free the monetary balance', async t => {
  const { budgets, row, save, clock } = await fixture(t, [price, { ...price, model: 'euro', currency: 'EUR' },
    { ...price, model: 'overlap' }, { ...price, model: 'overlap', outputPerMillion: 6000 }])
  await save({ id: 'day', limits: { amount: 0.15 }, currency: 'USD' })
  for (const model of ['unknown', 'euro', 'overlap']) await assert.rejects(budgets.reserve(request({ model })), unpriced)
  assert.equal((await row('day')).lastPriceFailureAt, clock.at)
  assert.equal((await budgets.list()).pending, 0)
  const first = await budgets.reserve(request())
  await budgets.settle(first, usage(), 50, { kind: 'actual', currency: 'USD', basis: 'Provider receipt', amount: 0.05 })
  const second = await budgets.reserve(request())
  await budgets.settle(second, { ...usage(), cacheWriteTokens: 4, totalTokens: 34 }, 80)
  const state = await row('day')
  assert.equal(state.priceUnknown, true)
  assert.equal(state.used.calls, 2)
  assert.equal(state.used.amount, 0.05)
  assert.equal(state.remaining.amount, 0)
  await assert.rejects(budgets.reserve(request()), unpriced)
})

test('missing usage retains the attempt estimate, real overruns are charged, and editing or recreating limits preserves spend', async t => {
  const { budgets, row, save, call } = await fixture(t)
  const rule = { id: 'day', currency: 'USD', limits: { amount: 1, tokens: 160 } }
  await save(rule)
  const interrupted = await budgets.reserve(request())
  await budgets.settle(interrupted, { ...usage(0, 0), reportedCalls: 0 }, 200)
  const second = await budgets.reserve(request())
  await save({ ...rule, expectedRevision: 1, limits: { amount: 1, tokens: 120 } })
  await budgets.settle(second, usage(100, 10), 1200)
  await call('usage-budget-delete', { commandId: 'remove', id: 'day', expectedRevision: 2 })
  await save({ ...rule, id: 'again' })
  const current = await row('again')
  assert.equal(current.used.tokens, 190)
  assert.equal(current.used.durationMs, 1400)
  assert.equal(current.missingUsageCalls, 1)
  assert.equal(current.remaining.tokens, 0)
  await assert.rejects(budgets.reserve(request()), exceeded)
})

test('reopening SQLite reconciles exact receipts once, freezes prices and preserves an unknown attempt until a late receipt', async t => {
  const { budgets, storage, clock, now, save } = await fixture(t)
  await save({ id: 'day', currency: 'USD', limits: { calls: 4, concurrency: 3, amount: 1 } })
  const native = await budgets.reserve(request({ sessionId: 'session', messageId: 'input' }))
  const auxiliary = await budgets.reserve(request({ purpose: 'classification', lane: 'background' }))
  const unresolved = await budgets.reserve(request({ sessionId: 'session', messageId: 'input' }))
  await storage.transaction(instanceId, tx => tx.insert('auxiliary-usage', auxiliary, { id: auxiliary, instanceId, callId: auxiliary,
    ...route, purpose: 'classification', lane: 'background', at: clock.at, elapsedMs: 15, usage: usage() }))
  await storage.close()
  const reopened = await storage.reconnect()
  try {
    const recovered = new UsageBudgets(reopened, instanceId, [{ ...price, inputPerMillion: 1 }], now)
    const calls = [{ ...route, seq: 1, at: clock.at + 55, messageId: 'input', callId: native, usage: usage() },
      { ...route, seq: 2, at: clock.at + 60, messageId: 'input', callId: 'another', usage: usage(500) }]
    const sessions = { async readUsageSnapshot(id, options) {
      assert.equal(id, 'session')
      assert.equal(options.calls, true)
      return { status: 'available', calls }
    } }
    assert.deepEqual(await recovered.reconcile(sessions), { settled: 2, unresolved: 1 })
    assert.deepEqual(await recovered.reconcile(sessions), { settled: 0, unresolved: 1 })
    const read = async () => (await recovered.list()).budgets[0]
    const state = await read()
    assert.equal(state.unreconciledCalls, 1)
    assert.deepEqual(state.used, { amount: 0.08, tokens: 60, calls: 2, durationMs: 70, concurrency: 0 })
    assert.equal(state.reserved.amount, 0.1)
    assert.equal(state.reserved.concurrency, 1)
    clock.at += 1001
    assert.equal((await read()).reserved.concurrency, 0)
    assert.equal((await read()).reserved.tokens, 80)
    calls.push({ ...route, seq: 3, at: clock.at, messageId: 'input', callId: unresolved, usage: usage(40, 10) })
    assert.deepEqual(await recovered.reconcile(sessions), { settled: 1, unresolved: 0 })
    await recovered.settle(unresolved, usage(40, 10), 1001)
    assert.equal((await read()).reserved.tokens, 0)
    assert.equal((await read()).used.tokens, 110)
    assert.equal((await read()).used.calls, 3)
  } finally { await reopened.close() }
})

test('a native attempt without a persisted local ID needs one unambiguous response after its input boundary', async t => {
  const { budgets, clock, save, row } = await fixture(t)
  await save({ id: 'session', limits: { tokens: 500 } })
  const scope = { sessionId: 'main-session', messageId: 'input-1', afterSeq: 9 }
  await budgets.reserve(request(scope))
  const result = { ...route, at: clock.at + 30, messageId: scope.messageId, usage: usage() }
  const calls = [{ ...result, seq: 5 }, { ...result, seq: 11, messageId: 'another' }, { ...result, seq: 12 }, { ...result, seq: 14 }]
  const sessions = { async readUsageSnapshot() { return { status: 'available', calls } } }
  assert.deepEqual(await budgets.reconcile(sessions), { settled: 0, unresolved: 1 })
  assert.equal((await row('session')).reserved.tokens, 80)
  calls.pop()
  assert.deepEqual(await budgets.reconcile(sessions), { settled: 1, unresolved: 0 })
  assert.deepEqual(await budgets.reconcile(sessions), { settled: 0, unresolved: 0 })
  assert.equal((await row('session')).used.tokens, 30)
  assert.equal((await row('session')).used.durationMs, 30)
  await budgets.reserve(request(scope))
  assert.deepEqual(await budgets.reconcile(sessions), { settled: 0, unresolved: 1 })
  assert.equal((await row('session')).used.tokens, 30)
  assert.equal((await row('session')).reserved.tokens, 80)
})

test('the local Host enforces classifier budgets on real auxiliary streams and denies remote settings access', async t => {
  const { root, databasePath } = await fixture(t)
  const attempts = []
  const native = await nativeContext(join(root, 'sessions'), function* (options) {
    attempts.push(options.model)
    yield* textResponse('{"kind":"request"}', { inputTokens: 7, outputTokens: 3, totalTokens: 10 })
  })
  const host = await createProductHost(native, { databasePath, instanceId, main: route, worker: route, router: route, usagePrices: [price] })
  try {
    const call = (endpoint, payload = {}, client) => host.dispatch(endpoint, { instanceId, ...payload }, client)
    const budget = { commandId: 'limit', expectedRevision: 0, level: 'purpose', targetId: 'classification', period: 'day', limits: { calls: 1 } }
    const remote = { id: 'remote', grants: [{ instanceId, capabilities: ['read', 'command'] }] }
    for (const endpoint of Object.keys(usageBudgetFields)) {
      await assert.rejects(call(endpoint, endpoint === 'usage-budget-save' ? budget : {}, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
    }
    await assert.rejects(call('usage-budget-list', { instanceId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(call('usage-budget-save', { ...budget, used: { calls: 0 } }), invalid)
    await call('usage-budget-save', budget)
    await call('auxiliary-model-save', { commandId: 'classifier', expectedRevision: 0, enabled: true, purpose: 'classification', ...route, scopes: ['github'] })
    const check = () => call('auxiliary-model-check', { purpose: 'classification', expectedRevision: 1 })
    assert.equal((await check()).status, 'ready')
    await assert.rejects(check(), exceeded)
    assert.deepEqual(attempts, [route.model])
    const [row] = (await call('usage-budget-list')).budgets
    assert.equal(row.used.calls, 1)
    assert.equal(row.used.tokens, 10)
    assert.equal(row.reserved.calls, 0)
    assert.equal((await call('product-usage')).purposes.classification.calls, 1)
  } finally {
    await host.close()
    await native.fiber.dispose()
  }
})
