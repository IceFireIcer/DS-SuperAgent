import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewSources } from './preparation-review-sources.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'

const [{ executionEngineStatus, requireNativeDelegation }, { WorkerProfileStore }] =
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
