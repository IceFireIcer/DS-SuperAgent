import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { createProductHost } from '../dist/index.js'
import { integrationBudget } from './integration-budget.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { roleSettingsActivity } from '../src/role-settings.ts'

const instanceId = 'personal'
const account = { provider: 'deepseek-account', model: 'shared' }
const other = { provider: 'other', model: 'shared' }

async function roleHost(t, respond = () => textResponse('Ready.')) {
  const root = await mkdtemp(join(tmpdir(), '.dsh-test-role-settings-'))
  const native = await nativeContext(join(root, 'sessions'), respond)
  let host
  t.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  native.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek-official', model: 'shared' }) })
  native.llm.listProviders = () => [{ id: 'deepseek-account', name: 'Account' }, { id: 'other', name: 'Other' }]
  native.llm.listModels = async () => [{ id: 'shared' }]
  const open = async (routes = {}) => {
    await host?.close()
    host = await createProductHost(native, { instanceId, databasePath: join(root, 'state.sqlite'), ...routes })
    await host.dispatch('open')
  }
  await open()
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId, ...payload })
  const save = (base, roles) => call('settings-save', { commandId: crypto.randomUUID(), expectedRevision: base.revision, roles })
  return { call, save, open, native }
}

test('picking Main once replaces unavailable instance defaults and saves effective routes with their sources', async t => {
  const { call, save, open } = await roleHost(t)
  const initial = await call('settings')
  assert.equal(initial.roles.router.modelSource, 'main')
  assert.equal(initial.roles.worker.modelSource, 'main')
  const first = await save(initial, { ...initial.roles, main: { ...initial.roles.main, model: account } })
  assert.deepEqual(first.roles.router.model, account)
  assert.deepEqual(first.roles.worker.model, account)
  const second = await save(first, { ...first.roles, main: { ...first.roles.main, model: other } })
  assert.deepEqual(second.roles.router.model, other)
  assert.deepEqual(second.roles.worker.model, other)
  await open()
  const latest = await call('settings')
  assert.deepEqual(latest.roles, second.roles)
  assert.deepEqual(latest.history.map(entry => [entry.revision, entry.roles.worker.modelSource, entry.roles.worker.model.provider]),
    [[3, 'main', 'other'], [2, 'main', 'deepseek-account'], [1, 'main', 'deepseek-official']])
})

test('Host resolves followers before validating their obsolete route and preserves explicit startup routes', async t => {
  const { call, open, save, native } = await roleHost(t)
  native.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'high' }] } })
  const pinned = { ...account, effort: 'high' }
  await open({ main: account, router: pinned })
  const initial = await call('settings')
  assert.deepEqual(initial.roles.router.model, pinned)
  assert.equal(initial.roles.router.modelSource, 'custom')
  assert.equal(initial.roles.worker.modelSource, 'main')
  const changed = await save(initial, { ...initial.roles, main: { ...initial.roles.main, model: other },
    worker: { ...initial.roles.worker, model: { provider: '', model: '' } } })
  assert.deepEqual(changed.roles.worker.model, other)
  assert.deepEqual(changed.roles.router.model, pinned)
  await assert.rejects(save(changed, { ...changed.roles, router: { ...changed.roles.router, modelSource: 'worker' } }),
    { code: 'INVALID_CONFIG' })
  await assert.rejects(save(changed, { ...changed.roles, worker: { ...changed.roles.worker, modelSource: null } }),
    { code: 'INVALID_CONFIG' })
  await assert.rejects(save(changed, { ...changed.roles, main: { ...changed.roles.main, modelSource: 'main' } }),
    { code: 'INVALID_CONFIG' })
  assert.equal((await call('settings')).revision, changed.revision)
})

test('model changes keep compatible per-role effort, skills and instructions and reset only unsupported levels', async t => {
  const { call, save, native } = await roleHost(t)
  native.llm.resolveModelInfo = async provider => ({ reasoning: {
    efforts: (provider === 'other' ? ['high'] : ['high', 'low']).map(id => ({ id })),
  } })
  const initial = await call('settings')
  const before = await save(initial, {
    main: { ...initial.roles.main, model: { ...account, effort: 'low' } },
    router: { ...initial.roles.router, model: { ...account, effort: 'high' }, instructions: 'Plan {{goal}}.' },
    worker: { ...initial.roles.worker, model: { ...account, effort: 'low' }, skills: ['report'] },
  })
  const after = await save(before, { ...before.roles, main: { ...before.roles.main, model: { ...other, effort: 'low' } } })
  assert.deepEqual(after.roles.main.model, other)
  assert.deepEqual(after.roles.router.model, { ...other, effort: 'high' })
  assert.deepEqual(after.roles.worker.model, other)
  assert.equal(after.roles.router.instructions, 'Plan {{goal}}.')
  assert.deepEqual(after.roles.worker.skills, ['report'])
  assert.deepEqual((await call('settings')).history[1].roles, before.roles)
  native.llm.resolveModelInfo = async () => undefined
  const pending = await save(after, after.roles)
  assert.equal(pending.roles.router.model.effort, 'high')
  native.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [] } })
  const refreshed = await save(pending, pending.roles)
  assert.deepEqual(refreshed.roles.router.model, other)
})

test('explicit same-model choices survive switching Main, preset application and restoring follow mode', async t => {
  const { call, save, open, native } = await roleHost(t)
  const initial = await call('settings')
  const first = await save(initial, { ...initial.roles, main: { ...initial.roles.main, model: account } })
  const pinned = await save(first, { ...first.roles, router: { ...first.roles.router, modelSource: 'custom' } })
  await open()
  assert.deepEqual((await call('settings')).roles, pinned.roles)
  const apply = async (base, targetRole, model) => {
    const id = 'preset-' + targetRole
    await call('preset-create', { commandId: 'create-' + id, preset: { id, name: 'Writer', model, instructions: '', skills: [] } })
    await call('preset-apply', { commandId: 'apply-' + id, presetId: id, targetRole, expectedRevision: base.revision })
    return call('settings')
  }
  const changed = await apply(pinned, 'main', other)
  assert.deepEqual(changed.roles.router.model, account)
  assert.deepEqual(changed.roles.worker.model, other)
  const custom = await apply(changed, 'worker', other)
  assert.equal(custom.roles.worker.modelSource, 'custom')
  const reset = await save(custom, { ...custom.roles, router: { ...custom.roles.router, modelSource: 'main' },
    main: { ...custom.roles.main, model: account } })
  assert.deepEqual(reset.roles.router.model, account)
  assert.deepEqual(reset.roles.worker.model, other)
  native.llm.listProviders = () => [{ id: 'deepseek-account', name: 'Account' }]
  await assert.rejects(save(reset, reset.roles), { code: 'INVALID_CONFIG', message: /^Worker /u })
  assert.equal((await call('settings')).revision, reset.revision)
  const repaired = await save(reset, { ...reset.roles, worker: { ...reset.roles.worker, modelSource: 'main' } })
  assert.deepEqual(repaired.roles.worker.model, account)
})

test('delegation uses the selected Main route for each new turn and retains the running Worker revision', { timeout: integrationBudget(45_000) }, async t => {
  const requests = []
  const workerStarted = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const { call, save, native } = await roleHost(t, async function* (request) {
    const tools = request.tools?.map(tool => tool.name) ?? []
    const role = tools.includes('delegate_work') ? 'main' : tools.includes('report_ready') ? 'worker' : 'router'
    requests.push([role, request.provider, request.model])
    const count = completedToolCount(request)
    if (role === 'router') { yield* routerResponse(request); return }
    if (count > 0 && role === 'main' || count > 1 || lastUserText(request).startsWith('[Work update]')) {
      yield* textResponse('Recorded.')
      return
    }
    if (role === 'main') {
      yield* toolResponse('delegate_work', { goal: lastUserText(request), constraints: 'Read sum.txt.', acceptanceCriteria: 'Report the sum.' })
      return
    }
    if (!count) {
      workerStarted.resolve()
      await resume.promise
      yield* toolResponse('read_file', { path: 'sum.txt' }, 'read-sum')
    } else yield* toolResponse('report_ready', { result: 'The answer is 3.', evidence: 'Read 1 + 2 in sum.txt and checked that 3 - 1 = 2.' })
  })
  native.llm.listProviders = () => [{ id: 'mock', name: 'Mock' }]
  native.llm.listModels = async () => [{ id: 'first' }, { id: 'next' }]
  const initial = await call('settings')
  const choose = (base, model) => save(base, { ...base.roles, main: { ...base.roles.main, model: { provider: 'mock', model } } })
  const first = await choose(initial, 'first')
  const workspace = await mkdtemp(join(tmpdir(), '.dsh-test-role-work-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  await writeFile(join(workspace, 'sum.txt'), '1 + 2')
  const directory = await call('directory-register', { commandId: 'register', path: workspace })
  const send = commandId => call('send', { commandId, text: 'Check a sum ' + commandId, environmentId: directory.id })
  try {
    await send('one')
    await Promise.race([workerStarted.promise, delay(integrationBudget(15_000), null, { ref: false }).then(() => assert.fail('Worker did not start.'))])
    const next = await choose(first, 'next')
    const running = await call('settings')
    assert.equal(running.revision, next.revision)
    const use = running.uses.find(entry => entry.role === 'worker')
    assert.equal(use.revision, first.revision)
    assert.equal(use.worker.model, 'first')
    assert.ok(running.runningUseIds.includes(use.id))
  } finally { resume.resolve() }
  const waitForResults = async count => {
    const deadline = Date.now() + integrationBudget(12_000)
    while (Date.now() < deadline) {
      const works = (await call('history')).works
      const failed = works.find(work => work.outcome?.status === 'failed')
      if (failed) assert.fail('Delegation failed: ' + (failed.outcome.errorCode ?? 'unknown'))
      if (works.filter(work => work.outcome?.status === 'success').length === count) return
      await delay(40)
    }
    assert.fail('Timed out waiting for completed delegations: ' + count)
  }
  await waitForResults(1)
  const firstWorker = requests.filter(([role]) => role === 'worker')
  assert.ok(firstWorker.length > 1 && firstWorker.every(([, provider, model]) => provider === 'mock' && model === 'first'))
  await send('two')
  await waitForResults(2)
  for (const role of ['main', 'router', 'worker']) {
    const routes = requests.filter(([requestRole]) => requestRole === role).map(([, provider, model]) => provider + '/' + model)
    const observed = [...new Set(routes)]
    assert.deepEqual(observed, ['mock/first', 'mock/next'], role)
    t.diagnostic(role + ' · ' + observed.join(' → '))
  }
  const health = await call('runtime-health')
  assert.deepEqual(health.models.map(item => item.state), ['configured', 'configured', 'configured'])
})

test('only the newest recorded use of each running session is marked active', () => {
  const queried = []
  const agents = { get(id) {
    queried.push(id)
    if (id === 'closed') return undefined
    return { status: id === 'idle' ? 'idle' : 'running' }
  } }
  const context = { get: name => name === 'agents' ? agents : undefined }
  const uses = ['main', 'idle', 'worker', 'main', 'closed', 'worker'].map((sessionId, index) => ({ id: `use-${index}`, sessionId }))
  const before = Date.now()
  const result = roleSettingsActivity(context, uses)
  assert.deepEqual(queried, ['main', 'idle', 'worker', 'closed'])
  assert.deepEqual(result.runningUseIds, ['use-0', 'use-2'])
  assert.ok(result.activityObservedAt >= before && result.activityObservedAt <= Date.now())
})

test('missing public session registry leaves activity unknown', () => {
  assert.deepEqual(roleSettingsActivity({ get: () => undefined }, [{ sessionId: 'main', id: 'use' }]), {})
})
