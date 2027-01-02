import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewSources } from './preparation-review-sources.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'

const [{ executionEngineStatus, requireNativeDelegation, assessExternalDelegation, inspectExecutionEngines },
  { WorkerProfileStore, applyWorkerProfile, selectedWorkerIn, validateWorkerSelections }] =
  await reviewSources('external-delegation', 'worker-profiles')

test('public inspection reports exact API versions and refuses external runtimes without launching them', () => {
  let launches = 0
  const provider = { capabilities: { depthLimit: false, agentOptions: false, agentPreset: false, outputSchema: false },
    start() { launches++ } }
  const context = { get: name => name === 'agents' ? {} : name === 'subagents' ? { getProvider: () => provider } : undefined }
  const status = executionEngineStatus(context, () => '0.3.0-rc.1')
  assert.deepEqual(status.assessment, { method: 'public-api-inspection', launches: 0 })
  assert.equal(status.apiVersion, '0.3.0-rc.1')
  assert.equal(status.engines[0].delegation.status, 'available')
  assert.equal(status.engines[0].worker.status, 'available')
  for (const row of status.engines.filter(row => ['dsh-sdk', 'claude-code', 'codex'].includes(row.engine))) {
    assert.equal(row.version, '0.3.0-rc.1')
    assert.equal(row.registered, true)
    assert.equal(row.delegation.status, 'blocked')
    assert.equal(row.worker.status, 'blocked')
    assert.ok(row.delegation.blockers.some(item => item.code === 'TOOL_SCOPE_UNAVAILABLE'))
    assert.throws(() => requireNativeDelegation(row.engine), { code: 'UNAVAILABLE' })
  }
  const pi = status.engines.find(row => row.engine === 'pi')
  assert.equal(pi.registered, false)
  assert.equal(pi.delegation.status, 'blocked')
  assert.ok(pi.delegation.blockers.some(item => item.code === 'DELEGATION_DISABLED'))
  assert.equal(pi.worker.status, 'blocked')
  assert.throws(() => requireNativeDelegation('pi'), { code: 'UNAVAILABLE' })
  assert.equal(launches, 0)
})

test('a model provider alone cannot register a Pi Agent or an independent Worker', () => {
  let modelCalls = 0
  const context = { get: () => undefined, llm: { listProviders() { modelCalls++; return [{ id: 'pi-ai' }] } } }
  const status = executionEngineStatus(context, () => undefined)
  const pi = status.engines.find(row => row.engine === 'pi')
  assert.equal(pi.registered, false)
  assert.equal(pi.version, null)
  assert.ok(pi.delegation.blockers.some(item => item.code === 'AGENT_RUNTIME_UNAVAILABLE'))
  assert.equal(modelCalls, 0)
  assert.throws(() => requireNativeDelegation('host-cli'), { code: 'INVALID_INPUT' })
  requireNativeDelegation()
  requireNativeDelegation('dsh')
})

test('saving an external Worker Profile is refused before recording a selection', async () => {
  const store = memoryStorage()
  const profiles = new WorkerProfileStore(store, 'test', async () => {})
  for (const engine of ['pi', 'dsh-sdk', 'codex', 'claude-code']) {
    await assert.rejects(profiles.save('choose-' + engine, { id: 'candidate', name: 'Candidate', engine,
      model: { mode: 'follow-worker' }, instructions: '', skills: [], mcp: [] }, 0), { code: 'UNAVAILABLE' })
  }
  assert.deepEqual(await profiles.list(), [])
})

test('a new provider API version remains visible for review before admission', () => {
  const result = executionEngineStatus({ get: () => undefined }, () => '0.4.1-alpha.1')
  assert.ok(result.engines.filter(row => row.engine !== 'dsh').every(row =>
    row.delegation.blockers.some(item => item.code === 'UNVERIFIED_API_VERSION')))
})

test('a restricted activation needs the whole audited contract and current work authority', () => {
  const supported = { apiVersion: '0.3.0-rc.1', version: '0.3.0-rc.1', registered: true,
    toolScope: true, pathGrant: true, depthLimit: true, usage: true, cancellation: true, resultOwner: true }
  const work = { authorized: true, remainingDepth: 1, withinBudget: true, settlement: 'complete' }
  assert.equal(assessExternalDelegation(supported, work).status, 'available')
  for (const [condition, code] of [
    ['toolScope', 'TOOL_SCOPE_UNAVAILABLE'], ['pathGrant', 'PATH_SCOPE_UNAVAILABLE'], ['depthLimit', 'DEPTH_SCOPE_UNAVAILABLE'],
    ['usage', 'USAGE_UNAVAILABLE'], ['cancellation', 'CANCELLATION_UNAVAILABLE'], ['resultOwner', 'RESULT_OWNER_UNAVAILABLE'],
    ['registered', 'PROVIDER_UNAVAILABLE'], ['apiVersion', 'UNVERIFIED_API_VERSION'],
  ]) {
    const result = assessExternalDelegation({ ...supported, [condition]: undefined }, work)
    assert.equal(result.status, 'blocked', condition)
    assert.deepEqual(result.blockers.map(item => item.code), [code])
  }
  for (const [change, code] of [
    [{ authorized: false }, 'AUTHORITY_REVOKED'], [{ remainingDepth: 0 }, 'DEPTH_EXHAUSTED'],
    [{ withinBudget: false }, 'BUDGET_EXCEEDED'], [{ settlement: 'pending' }, 'SETTLEMENT_PENDING'],
  ]) {
    const result = assessExternalDelegation(supported, { ...work, ...change })
    assert.equal(result.status, 'blocked')
    assert.deepEqual(result.blockers.map(item => item.code), [code])
  }
})

test('official engine inspection separates installed bundles, provider registration and active limits without activation', async () => {
  const version = '0.3.0-rc.1'
  const claude = '@deepseek-ai/dsh-subagent-claude-code'
  const codex = '@deepseek-ai/dsh-subagent-codex'
  const services = {
    pluginManager: { async listBundles({ names }) {
      assert.deepEqual(names, [claude, codex])
      return [
        { name: claude, version, enabled: true, official: true, availability: 'profile', source: 'private-location' },
        { name: codex, enabled: false, official: true, availability: 'missing' },
      ]
    } },
    subagents: { getProvider: id => id === 'claude-code'
      ? { capabilities: { depthLimit: false, toolScope: true, usage: true, raw: 'private-data' }, start: assert.fail } : undefined,
    startActivation: assert.fail },
  }
  const read = () => inspectExecutionEngines({ get: key => services[key] }, undefined, () => version)
  const status = await read()
  assert.doesNotMatch(JSON.stringify(status), /private-/u)
  const first = status.engines.find(row => row.engine === 'claude-code')
  assert.equal(first.installation, 'profile')
  assert.equal(first.configuration.editable, true)
  assert.equal(first.configuration.account, 'unknown')
  assert.equal(first.contract.cancellation, true)
  assert.equal(first.contract.resultOwner, true)
  assert.deepEqual(first.delegation.blockers.map(item => item.code), [
    'TOOL_SCOPE_UNAVAILABLE', 'PATH_SCOPE_UNAVAILABLE', 'DEPTH_SCOPE_UNAVAILABLE', 'USAGE_UNAVAILABLE',
  ])
  const second = status.engines.find(row => row.engine === 'codex')
  assert.equal(second.installation, 'missing')
  assert.equal(second.version, null)
  assert.equal(second.configuration.editable, false)
  services.pluginManager.listBundles = () => [{ name: codex, version, enabled: true, availability: 'profile',
    error: { message: 'private-data' } }]
  const failed = (await read()).engines.find(row => row.engine === 'codex')
  assert.equal(failed.configuration.invalid, true)
  assert.doesNotMatch(JSON.stringify(failed), /private-data/u)
  services.pluginManager.listBundles = () => { throw new Error('private-error') }
  assert.equal((await read()).engines.find(row => row.engine === 'codex').configuration.enabled, null)
})

test('both one-shot providers preserve activation cancellation while refusing Worker continuation', () => {
  const context = { get: name => name === 'subagents' ? {
    getProvider: () => ({ capabilities: { depthLimit: false } }), startActivation: assert.fail,
  } : undefined }
  const status = executionEngineStatus(context, () => '0.3.0-rc.1')
  for (const engine of ['claude-code', 'codex']) {
    const row = status.engines.find(item => item.engine === engine)
    assert.equal(row.workerEvidence.engine, engine)
    assert.equal(row.workerEvidence.backend, 'one-shot')
    assert.equal(row.workerEvidence.activationStop, true)
    assert.deepEqual(row.worker.blockers.filter(item => item.code.startsWith('WORKER_')).map(item => item.code), [
      'WORKER_OWNER_UNAVAILABLE', 'WORKER_INPUT_UNAVAILABLE', 'WORKER_QUESTION_UNAVAILABLE', 'WORKER_REPORT_UNAVAILABLE',
      'WORKER_STOP_UNAVAILABLE', 'WORKER_RESUME_UNAVAILABLE', 'WORKER_GENERATION_UNAVAILABLE',
    ])
    assert.equal(row.worker.status, 'blocked')
  }
  const unknown = executionEngineStatus(context, () => undefined)
  const codex = unknown.engines.find(item => item.engine === 'codex')
  assert.equal(codex.workerEvidence.activationStop, false)
  assert.equal(codex.workerEvidence.backend, 'unverified')
})

test('an external engine never silently runs as DSH after reading a stored Worker selection', async () => {
  const store = memoryStorage()
  for (const engine of ['claude-code', 'codex']) {
    const profile = { id: engine, engine, name: engine, model: { mode: 'follow-worker' }, instructions: '', skills: [], mcp: [] }
    assert.throws(() => applyWorkerProfile({}, profile), { code: 'UNAVAILABLE' })
    const ref = { profileId: engine, revision: 1 }
    await store.transaction('test', async tx => {
      const entry = { instanceId: 'test', id: engine, revision: 1, profile, status: 'active' }
      await tx.insert('worker-profile', engine, entry)
      await tx.insert('worker-profile-version', JSON.stringify([engine, 1]), entry)
      await tx.insert('worker-profile-selection', engine, ref)
      await assert.rejects(validateWorkerSelections(tx, [ref]), { code: 'UNAVAILABLE' })
      await assert.rejects(selectedWorkerIn(tx, engine), { code: 'UNAVAILABLE' })
    })
  }
})
