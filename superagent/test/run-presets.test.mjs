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
    yield* textResponse('Checked.', { inputTokens: 3, outputTokens: 2, totalTokens: 5 })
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
  return { budgets, engine, observed, sessions, storage, native, apply: (input, verify) => engine.applyRunPreset(instanceId, input, { verify }),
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

test('the next Main, following Router and independent and locked Workers use the saved routes and execution allowance', async t => {
  const { apply, engine, observed, sessions, budgets, preview, native, storage } = await fixture(t)
  native.llm.resolveModelInfo = async (provider, id) => ({ provider, id, name: id, defaultMaxTokens: 1024,
    context: { contextWindow: 65536 }, inputModalities: ['text'] })
  const candidates = (await engine.workerModelCatalog(instanceId)).map(item => ({ ...item, id: item.model,
    purposes: ['general'], priority: item.model === 'worker' ? 0 : 1, tools: true }))
  const fixed = await engine.createWorkerProfile({ instanceId, commandId: 'lock', profile: { id: 'review', name: 'Review',
    instructions: 'Check only the assigned input.', skills: [], mcp: [], engine: 'dsh',
    model: { mode: 'pool', purpose: 'general', currency: 'USD', locked: 'main', candidates } } })
  const draft = { mode: 'low-cost', calls: 2, concurrency: 1, targets: { main: { provider: 'mock', model: 'router' } } }
  const prepared = await preview(draft)
  assert.deepEqual(prepared.targets.map(row => [row.role, row.model, row.source]), [
    ['main', 'router', 'custom'], ['router', 'router', 'main'], ['worker', 'worker', 'custom'],
  ])
  const saved = await apply({ commandId: 'route-next', draft, expectedRevision: prepared.revision,
    expectedBudgetRevision: prepared.budget.expectedRevision })
  await engine.sendMainMessage({ instanceId, commandId: 'next-main', text: 'Check the saved model.' })
  await sessions.run({ role: 'router', sessionId: 'preset-router', text: 'Route the next accepted request.', tools: [] })
  const worker = sequence => sessions.run({ role: 'worker', sessionId: 'preset-worker-' + sequence, text: 'Check the file.', tools: [] })
  await worker(1)
  const retained = (await engine.listWorkerProfiles(instanceId)).find(row => row.id === fixed.id)
  assert.deepEqual(retained, fixed)
  await sessions.run({ role: 'worker', sessionId: 'preset-worker-2', text: 'Check the file.', tools: [], profile: prepared.roles.worker,
    modelPool: { storage, instanceId, pool: retained.profile.model, profileId: retained.id, profileRevision: retained.revision,
      operation: 'launch', assignmentId: 'locked-review', current: async () => {} } })
  await assert.rejects(worker(3), { code: 'USAGE_BUDGET_EXCEEDED' })
  assert.deepEqual(observed.map(row => row.model), ['router', 'router', 'worker', 'main'])
  const rule = (await budgets.list()).budgets.find(row => row.id === saved.budget.id)
  assert.deepEqual(rule.limits, { calls: 2, concurrency: 1 })
  assert.equal(rule.used.calls, 2)
  assert.equal(rule.reserved.concurrency, 0)
  assert.equal(rule.remaining.calls, 0)
})

test('two edited preset drafts commit one configuration and keep the rejected draft available for preview', async t => {
  const { apply, preview, engine, budgets } = await fixture(t)
  const drafts = [
    { mode: 'low-cost', calls: 3, concurrency: 1, targets: { main: { provider: 'mock', model: 'router' } } },
    { mode: 'autonomous', calls: 4, concurrency: 2, targets: { main: { provider: 'mock', model: 'worker' } } },
  ]
  const original = structuredClone(drafts)
  const results = await Promise.allSettled(drafts.map((draft, index) => apply({ draft, commandId: 'race-' + index,
    expectedRevision: 1, expectedBudgetRevision: 0 })))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'CONFIG_REVISION_CONFLICT').length, 1)
  assert.deepEqual(drafts, original)
  const chosen = results.findIndex(result => result.status === 'fulfilled')
  const config = await engine.getRoleConfig()
  assert.equal(config.revision, 2)
  assert.equal(config.roles.main.model.model, drafts[chosen].targets.main.model)
  assert.equal((await budgets.list()).budgets.filter(row => row.targetId === 'execution').length, 1)
  const reconsidered = await preview(drafts[1 - chosen])
  assert.equal(reconsidered.revision, 2)
  assert.deepEqual(reconsidered.draft, original[1 - chosen])
  assert.equal(reconsidered.budget.expectedRevision, 1)
})

test('a cancelled preview preserves current configuration while missing prices and targets stay visible', async t => {
  const { preview, engine, budgets, observed } = await fixture(t)
  const before = await budgets.list()
  const draft = { mode: 'autonomous', targets: { main: { provider: 'mock', model: 'unpriced' },
    worker: { provider: 'mock', model: 'unavailable' } } }
  const result = await preview(draft)
  assert.equal(result.targets.find(row => row.role === 'main').missingPrice, true)
  assert.equal(result.targets.find(row => row.role === 'main').available, true)
  assert.equal(result.targets.find(row => row.role === 'worker').available, false)
  assert.deepEqual((await engine.getRoleConfig()).roles, base)
  assert.deepEqual((await budgets.list()).budgets, before.budgets)
  assert.deepEqual(observed, [])
})
