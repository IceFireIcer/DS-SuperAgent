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

for (const invalidBundle of [
  { name: '@fixtures/other', version: candidate.version, availability: 'profile', installed: true },
  { name: candidate.name, version: candidate.version, availability: 'profile', installed: false },
]) {
  test('a same-version bundle must keep the exact reviewed name and declared Profile installation: ' + invalidBundle.name + '/' + invalidBundle.installed, async () => {
    const { library, manager, review, calls } = fixture()
    manager.listBundles = async () => [{ ...invalidBundle, enabled: true, rows: [{ entryId: 'installed' }] }]
    const result = await library.dispatch('capability-request-install', command(await review(), 'install'))
    assert.equal(result.installation.phase, 'blocked')
    assert.equal(result.installation.errorCode, 'CANDIDATE_NOT_VERIFIED')
    assert.equal(result.request.stages.installation, 'blocked')
    assert.equal(result.request.stages.enablement, 'pending')
    assert.equal(calls.length, 0)
  })
}

test('post-enable version drift preserves the completed install operation and blocks the replaced candidate', async () => {
  const { library, manager, review } = fixture()
  const installed = await library.dispatch('capability-request-install', command(await review(), 'install'))
  const enable = manager.setBundleEnabled
  const list = manager.listBundles
  let changed = false
  manager.setBundleEnabled = async (...args) => { const result = await enable(...args); changed = true; return result }
  manager.listBundles = async options => (await list(options)).map(bundle => ({ ...bundle,
    ...(changed ? { version: '1.2.4' } : {}) }))
  const result = await library.dispatch('capability-request-enable', command(installed.request, 'enable'))
  assert.equal(result.installation.id, installed.installation.id)
  assert.equal(result.installation.phase, 'blocked')
  assert.equal(result.installation.errorCode, 'CANDIDATE_NOT_VERIFIED')
  assert.equal(result.request.stages.enablement, 'pending')
})

test('discovery alone names missing installation entry points and cannot be recorded as completed', async () => {
  const { library, manager, review, calls } = fixture()
  delete manager.installBundle
  delete manager.waitForInstall
  const result = await library.dispatch('capability-request-install', command(await review(), 'install'))
  assert.equal(result.installation.errorCode, 'INSTALL_API_UNAVAILABLE')
  assert.equal(result.installation.blockedOperation, 'install')
  assert.deepEqual(result.installation.missingMethods, ['installBundle', 'waitForInstall'])
  assert.match(result.request.blocker, /installBundle.*waitForInstall/u)
  assert.equal(result.request.stages.installation, 'blocked')
  assert.equal(calls.length, 0)
})

test('losing only the enable API retains the verified installation across restart', async () => {
  const { library, manager, review, reopen, calls } = fixture()
  const installed = await library.dispatch('capability-request-install', command(await review(), 'install'))
  delete manager.setBundleEnabled
  const input = command(installed.request, 'enable')
  const blocked = await library.dispatch('capability-request-enable', input)
  assert.equal(blocked.installation.errorCode, 'INSTALL_API_UNAVAILABLE')
  assert.deepEqual(blocked.installation.missingMethods, ['setBundleEnabled'])
  assert.equal(blocked.request.stages.installation, 'complete')
  assert.equal(blocked.request.stages.enablement, 'pending')
  const checked = await reopen().dispatch('capability-request-verify', command(blocked.request, 'verify'))
  assert.equal(checked.installation.id, installed.installation.id)
  assert.equal(checked.request.stages.installation, 'complete')
  assert.equal(checked.request.stages.enablement, 'pending')
  assert.equal(calls.filter(row => row.action === 'install').length, 1)
  assert.equal(calls.filter(row => row.action === 'enable').length, 0)
})

test('replaying an old enable after external disable only checks the installation and live rows', async () => {
  const { library, manager, review, reopen, calls } = fixture()
  const installed = await library.dispatch('capability-request-install', command(await review(), 'install'))
  const input = command(installed.request, 'enable')
  await library.dispatch('capability-request-enable', input)
  await manager.setBundleEnabled(candidate.name, false)
  const current = reopen()
  const checked = await current.dispatch('capability-request-enable', input)
  assert.equal(checked.installation.id, installed.installation.id)
  assert.equal(checked.request.stages.enablement, 'pending')
  assert.equal((await manager.listBundles())[0].enabled, false)
  assert.deepEqual(calls.filter(call => call.action === 'enable').map(call => call.enabled), [true, false])
  await assert.rejects(current.dispatch('capability-request-enable', { ...input, commandId: 'stale' }),
    { code: 'CAPABILITY_REVISION_CONFLICT' })
  await current.dispatch('capability-request-enable', command(checked.request, 'fresh'))
  assert.equal((await manager.listBundles())[0].enabled, true)
  assert.deepEqual(calls.filter(call => call.action === 'enable').map(call => call.enabled), [true, false, true])
})

test('a changed review during provider discovery prevents an earlier enable even after reapproval', async () => {
  const { library, manager, review, calls } = fixture()
  const installed = await library.dispatch('capability-request-install', command(await review(), 'install'))
  const list = manager.listBundles
  manager.listBundles = async () => {
    manager.listBundles = list
    const withdrawn = await library.dispatch('capability-request-review', { ...command(installed.request, 'withdraw'), approved: false })
    await library.dispatch('capability-request-review', { ...command(withdrawn, 'restore'), approved: true })
    return list()
  }
  await assert.rejects(library.dispatch('capability-request-enable', command(installed.request, 'enable')),
    { code: 'CAPABILITY_REVISION_CONFLICT' })
  assert.equal((await manager.listBundles())[0].enabled, false)
  assert.equal(calls.filter(call => call.action === 'enable').length, 0)
})
