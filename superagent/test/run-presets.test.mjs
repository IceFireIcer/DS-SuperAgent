import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewSources } from './preparation-review-sources.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

const [{ Engine }, { NativeSessions }, { UsageBudgets }, { mountSessionPersistence }] =
  await reviewSources('engine', 'native-sessions', 'usage-budgets', 'session-persistence')
const instanceId = 'run-presets'
const role = (name, provider, model, modelSource = 'custom') => ({ name, model: { provider, model }, modelSource, instructions: '', skills: [] })
const base = { main: { name: 'Main', model: { provider: 'mock', model: 'main' }, instructions: '', skills: [] }, router: role('Router', 'mock', 'main', 'main'),
  worker: role('Worker', 'mock', 'worker') }

async function fixture(t) {
  const storage = memoryStorage()
  const budgets = new UsageBudgets(storage, instanceId, [
    { provider: 'mock', model: 'main', currency: 'USD', basis: 'fixture', inputPerMillion: 10, outputPerMillion: 20 },
    { provider: 'mock', model: 'router', currency: 'USD', basis: 'fixture', inputPerMillion: 5, outputPerMillion: 10 },
    { provider: 'mock', model: 'worker', currency: 'USD', basis: 'fixture', inputPerMillion: 4, outputPerMillion: 8 },
  ])
  const observed = []
  const native = await nativeContext(undefined, function* (options) {
    observed.push({ provider: options.provider, model: options.model })
    yield* textResponse('Checked.')
  }, { persistence: ctx => mountSessionPersistence(ctx, memoryStorage(), 'preset-sessions') })
  native.llm.listProviders = () => [{ id: 'mock' }]
  native.llm.listConfigurableProviders = () => []
  native.llm.listModels = async () => ['main', 'router', 'worker', 'unpriced'].map(id => ({ id, name: id }))
  const sessions = new NativeSessions(native, { main: base.main.model, router: base.router.model, worker: base.worker.model,
    mainCwd: process.cwd(), followMain: { router: true, worker: false } })
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'product-desktop', actorId: 'owner', allowedActorIds: ['owner'] }, {}, sessions)
  engine.configureUsageBudgets(budgets)
  await engine.openMain({ instanceId })
  await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'upper', expectedRevision: 0, id: 'upper',
    level: 'global', period: 'day', limits: { calls: 6, concurrency: 3 } })
  await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'review', expectedRevision: 0, id: 'review',
    level: 'project', targetId: 'project-a', period: 'day', limits: { calls: 30, concurrency: 4 } })
  t.after(async () => { await engine.shutdown(); await sessions.close(); await native.fiber.dispose(); await storage.close() })
  return { budgets, engine, observed, apply: (input, verify) => engine.applyRunPreset(instanceId, input, { verify }),
    preview: draft => engine.previewRunPreset(instanceId, draft) }
}

test('four modes preview current roles, prices, actual limits and default automation authority', async t => {
  const { preview, engine, observed } = await fixture(t)
  const assertions = [
    { mode: 'low-cost', calls: 20, concurrency: 1 },
    { mode: 'balanced', calls: 80, concurrency: 2 },
    { mode: 'high-performance', calls: 200, concurrency: 4 },
    { mode: 'autonomous', calls: 100, concurrency: 2 },
  ]
  for (const draft of assertions) {
    const result = await preview(draft)
    assert.equal(result.revision, 1)
    assert.deepEqual(result.roles, base)
    assert.deepEqual(result.budget.effective, { calls: 6, concurrency: Math.min(draft.concurrency, 2) })
    assert.equal(result.targets.length, 3)
    assert.ok(result.targets.every(target => target.available && target.estimated.currency === 'USD'))
    assert.deepEqual(result.automation.requiresAuthorization, ['enable-rule', 'grant-resources', 'high-risk-action'])
    if (draft.mode === 'autonomous') assert.equal(result.automation.scope, 'enabled-rules-only')
  }
  assert.equal((await engine.getRoleConfig()).revision, 1)
  assert.deepEqual(observed, [])
})

test('saved drafts apply one role revision and budget revision together; repeat is idempotent', async t => {
  const { preview, apply, engine, budgets, observed } = await fixture(t)
  const draft = { mode: 'high-performance', targets: { main: { provider: 'mock', model: 'worker' },
    router: { provider: 'mock', model: 'main', modelSource: 'custom' } }, calls: 200, concurrency: 8 }
  const first = await preview(draft)
  assert.equal(first.roles.router.modelSource, 'custom')
  assert.deepEqual(first.budget.effective, { calls: 6, concurrency: 2 })
  const input = { commandId: 'apply', expectedRevision: 1, expectedBudgetRevision: 0, draft }
  const saved = await apply(input)
  assert.deepEqual(await apply(input), saved)
  assert.equal((await engine.getRoleConfig()).revision, 2)
  assert.equal((await budgets.list()).budgets.find(rule => rule.id === 'upper').revision, 1)
  assert.deepEqual((await budgets.list()).budgets.find(rule => rule.id === saved.budget.id).limits, { calls: 6, concurrency: 2 })
  const stale = await preview(draft)
  assert.equal(stale.budget.effective.calls, 6)
  await assert.rejects(apply({ ...input, commandId: 'stale-budget' }), { code: 'CONFIG_REVISION_CONFLICT' })
  await assert.rejects(apply({ ...input, commandId: 'unknown-model', expectedRevision: 2, expectedBudgetRevision: 1,
    draft: { ...draft, targets: { main: { provider: 'mock', model: 'gone' } } } }),
    { code: 'PRESET_UNAVAILABLE' })
  assert.equal((await engine.getRoleConfig()).revision, 2)
  await engine.sendMainMessage({ instanceId, commandId: 'next', text: 'Which model is active?' })
  assert.deepEqual(observed, [{ provider: 'mock', model: 'worker' }])
})

test('configuration verification failure leaves both roles and budget unchanged', async t => {
  const { apply, engine, budgets } = await fixture(t)
  const before = await budgets.list()
  await assert.rejects(apply({ commandId: 'invalid-config', expectedRevision: 1, expectedBudgetRevision: 1,
    draft: { mode: 'balanced' } }, () => { throw new Error('Provider check failed.') }), /Provider check failed/u)
  assert.equal((await engine.getRoleConfig()).revision, 1)
  const unchanged = await budgets.list()
  assert.deepEqual(unchanged.budgets, before.budgets)
})

test('obsolete run preset fields use the current role sources and authorization ceilings', async t => {
  const { preview, engine } = await fixture(t)
  const migrated = await preview({ mode: 'autonomous' })
  assert.equal(migrated.roles.router.modelSource, 'main')
  assert.deepEqual(migrated.budget.effective, { calls: 6, concurrency: 2 })
  assert.deepEqual((await engine.getRoleConfig()).roles, base)
  await assert.rejects(preview({ mode: 'autonomous', automation: true }), { code: 'INVALID_PRESET' })
})
