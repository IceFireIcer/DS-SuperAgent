import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ codeModeStatus, assessCodeMode, inspectCodeMode }] = await reviewSources('code-mode')
const version = () => '0.3.0-rc.1'
const role = { model: { provider: 'mock', model: 'chat' } }

test('Code Mode discovery reads public descriptors and preserves unverified role boundaries', () => {
  const services = { ptcRuntime: { language: 'typescript', isolation: 'process', sandboxMode: 'workspace-write',
    timeout: { defaultMs: 1000, maxMs: 2000 }, run: assert.fail, resolve: assert.fail },
  tools: { get: name => name === 'run_code' ? { name } : undefined } }
  const result = codeModeStatus({ get: name => services[name] }, { main: role, router: role, worker: role }, version)
  assert.equal(result.runtime.version, '0.3.0-rc.1')
  assert.equal(result.runtime.isolation, 'process')
  assert.equal(result.assessment.launches, 0)
  assert.deepEqual(result.roles.map(item => item.role), ['ordinary', 'main', 'router', 'worker', 'classic', 'external'])
  assert.ok(result.roles.every(item => item.status === 'blocked'))
  const worker = result.roles.find(item => item.role === 'worker')
  assert.deepEqual(worker.configuredModel, { provider: 'mock', model: 'chat' })
  assert.ok(worker.blockers.some(item => item.code === 'PRODUCT_CODE_MODE_UNVERIFIED'))
  assert.ok(result.roles.find(item => item.role === 'main').blockers.some(item => item.code === 'ROLE_CODE_MODE_UNVERIFIED'))
})

test('instance settings never take a model or a session ID from concurrent conversations', async () => {
  const agents = new Map(['first', 'second'].map(id => [id, { model: { current: () => ({ provider: 'other', model: id }) } }]))
  const lookups = []
  const context = { get: name => name === 'agents' ? { get(id) { lookups.push(id); return agents.get(id) } } : undefined }
  const roles = { main: role, router: role, worker: role }
  const budgets = { list: async () => ({ budgets: [] }) }
  const status = await inspectCodeMode(context, roles, budgets, version)
  assert.deepEqual(lookups, [])
  for (const item of status.roles) {
    assert.equal('sessionId' in item, false)
    assert.equal('model' in item, false)
    assert.ok(item.blockers.some(reason => reason.code === 'CODE_MODE_SESSION_UNVERIFIED'))
    if (Object.hasOwn(roles, item.role)) {
      assert.equal(item.source, 'saved-role')
      assert.deepEqual(item.configuredModel, role.model)
    } else assert.equal(item.source, 'unverified-session')
  }
})

test('Code Mode qualifications change with runtime, role, model, explicit registry selection and API version', () => {
  let entry = { name: 'run_code' }
  const selected = { provider: 'mock', model: 'current' }
  const runtime = { language: 'typescript', isolation: 'process', sandboxMode: 'workspace-write',
    timeout: { defaultMs: 1000, maxMs: 2000 } }
  const context = { get: name => name === 'ptcRuntime' ? runtime : name === 'tools' ? { get: () => entry } : undefined }
  const roles = { main: role, router: role, worker: { model: selected } }
  const read = (v = version) => codeModeStatus(context, roles, v).roles.find(item => item.role === 'worker')
  assert.deepEqual(read().configuredModel, selected)
  assert.equal(codeModeStatus(context, roles, version).runtime.entryAvailable, true)
  entry = undefined
  assert.equal(codeModeStatus(context, roles, version).runtime.entryAvailable, false)
  assert.ok(read().blockers.some(item => item.code === 'CODE_MODE_ENTRY_UNAVAILABLE'))
  runtime.sandboxMode = undefined
  assert.ok(read().blockers.some(item => item.code === 'CODE_MODE_ISOLATION_UNVERIFIED'))
  runtime.timeout.maxMs = Infinity
  assert.ok(read().blockers.some(item => item.code === 'CODE_MODE_LIMIT_UNAVAILABLE'))
  selected.model = 'changed'
  assert.equal(read().configuredModel.model, 'changed')
  assert.ok(read(() => 'future').blockers.some(item => item.code === 'UNVERIFIED_API_VERSION'))
})

test('an audited session needs per-model, isolation and budget evidence even with run_code registered', () => {
  const qualified = { hostVersion: version(), version: version(), registryVersion: version(), available: true,
    language: 'typescript', entryAvailable: true, bounded: true, sandboxMode: 'read-only', execution: true,
    cancellation: true, enforcement: 'full', role: 'worker', roleVerified: true, live: true,
    modelVerified: true, taskIsolation: true, productAuthority: true, withinBudget: true }
  assert.equal(assessCodeMode(qualified).status, 'available')
  for (const [condition, code] of [
    [{ preference: false }, 'CODE_MODE_DISABLED'], [{ modelVerified: false }, 'CODE_MODE_MODEL_UNVERIFIED'],
    [{ enforcement: 'partial' }, 'CODE_MODE_ISOLATION_UNVERIFIED'], [{ taskIsolation: false }, 'CODE_MODE_TASK_ISOLATION_UNAVAILABLE'],
    [{ withinBudget: false }, 'CODE_MODE_BUDGET_EXCEEDED'], [{ productAuthority: false }, 'PRODUCT_CODE_MODE_UNVERIFIED'],
    [{ roleVerified: false }, 'ROLE_CODE_MODE_UNVERIFIED'], [{ cancellation: false }, 'CANCELLATION_UNAVAILABLE'],
    [{ execution: false }, 'CODE_MODE_RUNTIME_UNAVAILABLE'], [{ hostVersion: null }, 'UNVERIFIED_API_VERSION'],
  ]) {
    const result = assessCodeMode({ ...qualified, ...condition })
    assert.equal(result.status, 'blocked')
    assert.deepEqual(result.blockers, [{ code }])
  }
})

test('the public Host reports file-only enforcement, disabled PTC and exhausted budgets without running a program', async () => {
  const services = {
    sandbox: { describe: async () => ({ runner: 'windows-acl', enforcement: 'partial' }), confine: assert.fail },
    ptcRuntime: { language: 'typescript', isolation: 'process', sandboxMode: 'read-only', run: assert.fail,
      resolve: assert.fail, timeout: { defaultMs: 1000, maxMs: 2000 } },
    tools: { get: name => ({ name }), execute: assert.fail },
    pluginManager: { listPlugins: async () => [{ moduleName: '@deepseek-ai/dsh-tool-registry-ptc', enabled: false }] },
  }
  const budgets = { list: async () => ({ budgets: [{ level: 'purpose', targetId: 'execution', remaining: { calls: 0 } }] }) }
  const status = await inspectCodeMode({ get: name => services[name] }, { main: role, router: role, worker: role }, budgets, version)
  assert.equal(status.runtime.runner, 'windows-acl')
  assert.equal(status.runtime.enforcement, 'partial')
  assert.equal(status.runtime.execution, true)
  assert.ok(status.roles.every(item => item.blockers.some(reason => reason.code === 'CODE_MODE_DISABLED')))
  const exhausted = status.roles.filter(item => item.blockers.some(reason => reason.code === 'CODE_MODE_BUDGET_EXCEEDED'))
  assert.deepEqual(exhausted.map(item => item.role), ['worker'])
  assert.ok(status.roles.every(item => item.blockers.some(reason => reason.code === 'CODE_MODE_TASK_ISOLATION_UNAVAILABLE')))
})
