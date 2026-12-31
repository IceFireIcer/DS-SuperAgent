import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewSources } from './preparation-review-sources.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'

const [{ CapabilityLibrary }] = await reviewSources('capability-library')
const instanceId = 'reviewed'
const registry = 'https://registry.example.org/'
const candidate = { kind: 'agent-plugin', name: '@fixtures/audit', version: '1.2.3', source: registry, dependencies: [] }
const request = { instanceId, commandId: 'catalog', candidate, purpose: 'Inspect a local report.', permissions: ['read'],
  environment: 'current-profile', requiresRestart: true }
const command = (review, commandId) => ({ instanceId, id: review.id, expectedRevision: review.revision, commandId })

function fixture() {
  const storage = memoryStorage()
  const calls = []
  let bundle
  let active = false
  const manager = {
    async registries() { return { registry: null, resolved: registry, fallbackRegistries: [] } },
    async inspect(spec, options) {
      calls.push({ action: 'inspect', spec, options })
      return { status: 'accepted', kind: 'registry', name: candidate.name, version: candidate.version, bundle: true, registry }
    },
    async listBundles() { return bundle ? [structuredClone(bundle)] : [] },
    async listPlugins() { return active ? [{ entryId: 'installed', enabled: true, fiberPhase: 'active' }] : [] },
    async installBundle(spec, options) {
      calls.push({ action: 'install', spec, options })
      bundle = { name: candidate.name, version: candidate.version, availability: 'profile', installed: true, enabled: false,
        rows: [{ entryId: 'installed' }] }
      return { application: 'applied' }
    },
    async waitForInstall(id) { calls.push({ action: 'wait', id }); return null },
    async setBundleEnabled(name, enabled) {
      calls.push({ action: 'enable', name, enabled })
      bundle.enabled = enabled
      return { application: 'restart-required' }
    },
  }
  const reopen = () => new CapabilityLibrary(storage, instanceId, async () => {}, undefined, undefined, () => manager)
  const library = reopen()
  const review = async (input = request, approved = true) => {
    const draft = await library.dispatch('capability-request', input)
    return library.dispatch('capability-request-review', { ...command(draft, 'review'), approved })
  }
  return { storage, calls, manager, library, reopen, review, restart() { active = true } }
}

test('an approved exact bundle installs disabled once, and restart verification requires active loader rows', async () => {
  const { calls, library, reopen, review, restart } = fixture()
  const approved = await review()
  const install = command(approved, 'install')
  const results = await Promise.all([library.dispatch('capability-request-install', install), library.dispatch('capability-request-install', install)])
  assert.equal(results[0].installation.id, results[1].installation.id)
  const installed = results[0].request
  assert.deepEqual(installed.stages, { installation: 'complete', enablement: 'pending', resourceGrant: 'pending', actionGrant: 'pending' })
  const installs = calls.filter(item => item.action === 'install')
  assert.deepEqual(installs, [{ action: 'install', spec: candidate.name + '@' + candidate.version, options: {
    enabled: false, saveExact: true, requestId: results[0].installation.id, registry,
    expected: { name: candidate.name, version: candidate.version },
  } }])
  const enabled = await library.dispatch('capability-request-enable', command(installed, 'enable'))
  assert.equal(enabled.request.stages.enablement, 'pending')
  assert.equal(enabled.installation.application, 'restart-required')
  restart()
  const next = reopen()
  const checked = await next.dispatch('capability-request-verify', command(enabled.request, 'verify'))
  assert.deepEqual(checked.request.stages, { installation: 'complete', enablement: 'complete', resourceGrant: 'pending', actionGrant: 'pending' })
  await assert.rejects(next.dispatch('capability-request-stage', { ...command(checked.request, 'fake'), stage: 'resourceGrant', completed: true }), { code: 'GRANT_DENIED' })
  assert.equal(calls.filter(item => item.action === 'install').length, 1)
  assert.equal(calls.filter(item => item.action === 'enable').length, 1)
})

test('the same rejected, remote, stale or changed extension cannot launch a package manager', async () => {
  const { calls, library, manager, review } = fixture()
  const rejected = await review(request, false)
  await assert.rejects(library.dispatch('capability-request-install', command(rejected, 'install')), { code: 'GRANT_DENIED' })
  const approved = await library.dispatch('capability-request-review', { ...command(rejected, 'allow'), approved: true })
  await assert.rejects(library.dispatch('capability-request-install', command(approved, 'remote'), true), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(library.dispatch('capability-request-install', command(rejected, 'stale')), { code: 'CAPABILITY_REVISION_CONFLICT' })
  manager.inspect = async () => ({ status: 'accepted', kind: 'registry', name: candidate.name, version: '1.2.4', registry, bundle: true })
  const refused = await library.dispatch('capability-request-install', command(approved, 'changed'))
  assert.equal(refused.installation.errorCode, 'CANDIDATE_NOT_VERIFIED')
  assert.equal(refused.request.stages.installation, 'blocked')
  assert.equal(calls.length, 0)
})

test('a lost install response uses the original request and the installed package, without a second install', async () => {
  const { library, manager, reopen, calls, review } = fixture()
  const install = manager.installBundle
  manager.installBundle = async (...args) => { await install(...args); throw new Error('private provider diagnostic') }
  const input = command(await review(), 'install')
  const interrupted = await library.dispatch('capability-request-install', input)
  assert.equal(interrupted.installation.phase, 'unknown')
  assert.doesNotMatch(JSON.stringify(interrupted), /private provider diagnostic/u)
  const recovered = await reopen().dispatch('capability-request-install', input)
  assert.equal(recovered.installation.id, interrupted.installation.id)
  assert.equal(recovered.request.stages.installation, 'complete')
  assert.deepEqual(calls.filter(item => item.action === 'wait'), [{ action: 'wait', id: interrupted.installation.id }])
  assert.equal(calls.filter(item => item.action === 'install').length, 1)
})

test('an unavailable install reply and an absent bundle remain unknown after a restart', async () => {
  const { library, manager, review, reopen } = fixture()
  let starts = 0
  manager.installBundle = async () => { starts++; throw new Error('late outcome') }
  const input = command(await review(), 'install')
  const interrupted = await library.dispatch('capability-request-install', input)
  const recovered = await reopen().dispatch('capability-request-install', input)
  assert.equal(interrupted.installation.phase, 'unknown')
  assert.equal(recovered.installation.phase, 'unknown')
  assert.equal(starts, 1)
})

test('the approved registry may not silently fall through to another registry', async () => {
  const { library, manager, review, calls } = fixture()
  manager.registries = async () => ({ registry, resolved: registry, fallbackRegistries: ['https://other.example.org/'] })
  const result = await library.dispatch('capability-request-install', command(await review(), 'install'))
  assert.equal(result.installation.errorCode, 'REGISTRY_SCOPE_UNAVAILABLE')
  assert.equal(calls.length, 0)
})
