import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createProductHost, Engine } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

test('work-scoped revocation retires only that work and a reconstructed runtime uses current grants', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ds-capability-generation-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  const instanceId = 'personal'
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] })
  t.after(async () => { await engine.shutdown(); await storage.close(); await rm(root, { recursive: true, force: true }) })
  const library = engine.configureCapabilityLibrary()
  const tx = fn => storage.transaction(instanceId, fn)
  const assignment = { id: 'assigned', generation: 'first', sessionId: 'session-a', environment: { kind: 'local', id: 'desk' } }
  const scope = { role: 'worker', phase: 'research', generation: assignment.generation, sessionId: assignment.sessionId,
    environmentKind: 'local', environmentId: 'desk', budgetTokens: 1000 }
  await tx(async transaction => {
    for (const id of ['a', 'b']) {
      await transaction.insert('work-item', id, { id, workBriefId: `brief-${id}` })
      await transaction.insert('work-item-ticket', id, { ticketId: `ticket-${id}` })
      await transaction.insert('assignment', `ticket-${id}`, { ...assignment, sessionId: `session-${id}` })
    }
    for (const id of ['guide', 'other']) await transaction.insert('capability-definition', id, { id, name: id, revision: 1,
      approved: true, bindings: [{ role: 'worker' }], policies: [{ level: 'global', mode: 'always' }],
      definition: { kind: 'skill', instructions: `Use ${id}.` } })
  })
  const first = await library.runtime({ ...scope, workItemId: 'a' })
  const second = await library.runtime({ ...scope, workItemId: 'b', sessionId: 'session-b' })
  for (const phase of ['status', 'preparation']) {
    const restricted = await library.runtime({ ...scope, workItemId: 'a', phase, userSelectedIds: ['guide'] })
    assert.deepEqual(restricted.instructions, [])
    assert.deepEqual(restricted.lifecycle.instructions(), [])
    assert.equal(restricted.skills, undefined)
    assert.ok(restricted.statuses.every(status => status.reason === 'phase' && !status.discoverable))
  }
  const [guide] = await first.skills.list()
  assert.equal(guide.name, 'guide')
  const edit = (enabled, expectedRevision) => library.dispatch('capability-policy', { instanceId, id: 'guide',
    commandId: `policy-${expectedRevision}`, expectedRevision, policy: { level: 'work', targetId: 'a', mode: 'disabled' }, enabled })
  await edit(true, 1)
  await first.lifecycle.beforeStep()
  assert.deepEqual(first.lifecycle.instructions(), ['Use other.'])
  await assert.rejects(first.skills.read(guide.id, guide.version), { code: 'GRANT_DENIED' })
  assert.equal((await second.skills.read(guide.id, guide.version)).instructions, 'Use guide.')
  await tx(transaction => transaction.replace('assignment', 'ticket-a', { ...assignment, generation: 'next', sessionId: 'session-next' }))
  await assert.rejects(first.revalidate(), { code: 'STALE_ASSIGNMENT' })
  const next = { ...scope, workItemId: 'a', phase: 'verification', generation: 'next', sessionId: 'session-next' }
  const rebuilt = await library.runtime(next)
  assert.deepEqual(rebuilt.lifecycle.instructions(), ['Use other.'])
  assert.deepEqual((await rebuilt.skills.list()).map(entry => entry.name), ['other'])
  await edit(false, 2)
  assert.deepEqual((await rebuilt.skills.list()).map(entry => entry.name), ['other'])
  const fresh = await library.runtime(next)
  await assert.rejects(fresh.skills.read(guide.id, guide.version), { code: 'GRANT_DENIED' })
  assert.equal((await second.skills.read(guide.id, guide.version)).instructions, 'Use guide.')
  assert.deepEqual((await library.runtime({ ...next, budgetTokens: 1 })).lifecycle.instructions(), [])
})

test('the product capability library requires local approval and an exact execution scope', async context => {
  const root = await mkdtemp(join(tmpdir(), 'ds-capability-contract-'))
  const native = await nativeContext(join(root, 'sessions'), () => textResponse('Ready.'))
  const workspaceRoot = join(root, 'work')
  await mkdir(workspaceRoot)
  await mkdir(join(root, 'state'))
  let host
  const config = { databasePath: join(root, 'state', 'product.sqlite'), workspaceRoot, instanceId: 'personal', actorId: 'owner',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  context.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host = await createProductHost(native, config)
  const dispatch = (endpoint, data = {}, client) => host.dispatch(endpoint, { instanceId: 'personal', ...data }, client)
  const mainScope = { role: 'main' }
  const workerScope = { role: 'worker', workItemId: 'a-work-item' }
  const readOnlyClient = { id: 'remote-reader', grants: [{ instanceId: 'personal', capabilities: ['read'] }] }
  const draft = { commandId: 'create', expectedRevision: 0, name: 'Review receipts',
    definition: { kind: 'skill', instructions: 'Check the receipt before reporting completion.' } }
  await assert.rejects(dispatch('capability-save', draft, readOnlyClient), { code: 'SOURCE_NOT_AUTHORIZED' })
  const saved = await dispatch('capability-save', draft)
  assert.deepEqual(await dispatch('capability-save', draft), saved)
  assert.equal(saved.approved, false)
  assert.deepEqual((await dispatch('capability-list', {}, readOnlyClient)).items,
    [{ id: saved.id, name: saved.name, kind: 'skill', revision: saved.revision, approved: false }])
  const bound = await dispatch('capability-bind', { commandId: 'bind', id: saved.id, expectedRevision: saved.revision,
    scope: workerScope, enabled: true })
  assert.deepEqual((await dispatch('capability-resolve', { scope: workerScope })).items, [])
  const approved = await dispatch('capability-approve', { commandId: 'approve', id: saved.id,
    expectedRevision: bound.revision, approved: true })
  assert.equal((await dispatch('capability-resolve', { scope: workerScope })).items[0].id, saved.id)
  const preview = await dispatch('capability-resolve', { scope: { ...workerScope, requestedIds: [saved.id], budgetTokens: 200,
    turnId: 'preview', query: saved.name, workspaceIds: [], projectIds: [], environmentKind: 'local' } })
  assert.equal(preview.statuses[0].wouldLoad, true)
  assert.equal(preview.statuses[0].loaded, false)
  await assert.rejects(dispatch('capability-resolve', { scope: { ...workerScope, userSelectedIds: [saved.id] } }), { code: 'INVALID_INPUT' })
  await assert.rejects(dispatch('capability-resolve', { scope: { ...workerScope, budgetTokens: null } }), { code: 'INVALID_INPUT' })
  assert.deepEqual((await dispatch('capability-resolve', { scope: mainScope })).items, [])
  assert.deepEqual((await dispatch('capability-resolve', { scope: { ...workerScope, workItemId: 'other' } })).items, [])
  await assert.rejects(dispatch('capability-delete', { id: approved.id, expectedRevision: bound.revision, commandId: 'stale' }),
    { code: 'CAPABILITY_REVISION_CONFLICT' })
  await assert.rejects(dispatch('capability-resolve', { scope: { role: 'main', botId: 'legacy' } }), { code: 'INVALID_INPUT' })
  await host.close()
  host = await createProductHost(native, config)
  assert.equal((await dispatch('capability-list')).items[0].revision, approved.revision)
  const disable = { id: approved.id, commandId: 'disable', expectedRevision: approved.revision,
    enabled: true, policy: { level: 'global', mode: 'disabled' } }
  await assert.rejects(dispatch('capability-policy', disable, readOnlyClient), { code: 'SOURCE_NOT_AUTHORIZED' })
  const disabled = await dispatch('capability-policy', disable)
  assert.deepEqual(await dispatch('capability-resolve', { scope: workerScope }, readOnlyClient), { items: [] })
  const changed = await dispatch('capability-policy', { ...disable, commandId: 'enable', expectedRevision: disabled.revision,
    policy: { level: 'global', mode: 'always' } })
  assert.deepEqual(changed.policies, [{ level: 'global', mode: 'always' }])
  assert.deepEqual(await dispatch('capability-policy', disable), disabled)
  assert.equal((await dispatch('capability-list')).items[0].revision, changed.revision)
  await dispatch('capability-delete', { id: approved.id, expectedRevision: changed.revision, commandId: 'delete' })
  assert.deepEqual((await dispatch('capability-list')).items, [])
})

test('a manual skill reaches only the selected work on a real Worker follow-up', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ds-capability-follow-up-'))
  const workspaceRoot = join(root, 'work')
  await Promise.all([mkdir(workspaceRoot), mkdir(join(root, 'state'))])
  const requests = []
  const goal = 'Review receipts for this order.'
  const marker = 'Check the unique receipt checksum.'
  const native = await nativeContext(join(root, 'sessions'), function* (options) {
    const system = options.system ?? options.messages.filter(message => message.role === 'system')
      .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
    requests.push({ model: options.model, loaded: system.includes(marker) })
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (options.model === 'main' && !completedToolCount(options) && !lastUserText(options).startsWith('[Work update]')) {
      yield* toolResponse('delegate_work', { goal, constraints: 'Use the selected folder.', acceptanceCriteria: 'Report the result.' })
    } else if (options.model === 'worker' && !completedToolCount(options)) {
      yield* toolResponse('glob', { pattern: '*.receipt' })
    } else if (options.model === 'worker' && completedToolCount(options) === 1) {
      yield* toolResponse('report_ready', { result: 'Checked the receipt.', evidence: 'No receipt files were present.' })
    } else yield* textResponse('Recorded.')
  })
  let host
  t.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host = await createProductHost(native, { databasePath: join(root, 'state', 'product.sqlite'), workspaceRoot,
    instanceId: 'personal', actorId: 'owner', main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const call = (endpoint, data = {}, client) => host.dispatch(endpoint, { instanceId: 'personal', ...data }, client)
  async function waitForWork(predicate) {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const work = (await call('history')).works.find(item => item.brief.goal === goal)
      if (work && predicate(work)) return work
      await delay(25)
    }
    assert.fail('The receipt review did not finish.')
  }
  const saved = await call('capability-save', { commandId: 'save', expectedRevision: 0, name: 'Review receipts',
    definition: { kind: 'skill', instructions: marker } })
  const id = saved.id
  const bound = await call('capability-bind', { commandId: 'bind', id, expectedRevision: saved.revision, enabled: true, scope: { role: 'worker' } })
  const approved = await call('capability-approve', { commandId: 'approve', id, expectedRevision: bound.revision, approved: true })
  const manual = await call('capability-policy', { commandId: 'manual', id, expectedRevision: approved.revision,
    enabled: true, policy: { level: 'global', mode: 'manual' } })
  await call('send', { commandId: 'send', text: goal })
  const work = await waitForWork(item => item.outcome?.status === 'success')
  const workItemId = work.brief.workItemId
  const scope = { role: 'worker', workItemId }
  assert.ok(requests.some(request => request.model === 'worker'))
  assert.equal(requests.some(request => request.loaded), false)
  const before = await call('capability-resolve', { scope: { ...scope, requestedIds: [id] } })
  assert.equal(before.statuses[0].reason, 'manual')
  const selection = { commandId: 'select', id, expectedRevision: manual.revision, enabled: true, workItemId }
  await assert.rejects(call('capability-select', selection, { id: 'reader', grants: [{ instanceId: 'personal', capabilities: ['read'] }] }),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(call('capability-select', { ...selection, workItemId: 'missing', commandId: 'missing' }), { code: 'NOT_FOUND' })
  const selected = await call('capability-select', selection)
  assert.equal((await call('capability-resolve', { scope })).statuses[0].loaded, false)
  await call('work-follow-up', { commandId: 'follow', workItemId, ticketId: work.receipt.ticketId, text: 'Check the revised receipt.' })
  await waitForWork(item => item.followUps?.some(update => update.status === 'ready'))
  assert.ok(requests.some(request => request.model === 'worker' && request.loaded))
  assert.equal(requests.some(request => request.model !== 'worker' && request.loaded), false)
  const after = await call('capability-resolve', { scope })
  assert.ok(after.statuses[0].turnId)
  assert.equal(after.statuses[0].loaded, true)
  assert.equal(after.statuses[0].demand, 'user')
  await call('capability-select', { ...selection, enabled: false, commandId: 'clear', expectedRevision: selected.revision })
  assert.deepEqual(await call('capability-select', selection), selected)
  const cleared = await call('capability-resolve', { scope })
  assert.deepEqual(cleared.items, [])
  assert.equal(cleared.statuses[0].loaded, false)
})

test('stored bindings survive migration and revoked bundle and credential versions stay unusable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ds-capability-versions-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(root, { recursive: true, force: true }) })
  const instanceId = 'personal'
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] })
  const library = engine.configureCapabilityLibrary({ use: (_request, consume) => consume('') })
  const scope = { role: 'worker', workItemId: 'order', environmentId: 'office' }
  const request = { ...scope, environmentKind: 'local', budgetTokens: 1000, query: 'Check the order.' }
  const resource = { id: 'resource', instanceId, revision: 1, status: 'active', grants: [{ id: 'grant', scope, purposes: ['tool'] }] }
  const use = { instanceId, resourceId: resource.id, ...scope, purpose: 'tool' }
  await storage.transaction(instanceId, async tx => {
    await tx.insert('resource-credential', resource.id, resource)
    await tx.insert('capability-definition', 'legacy', { id: 'legacy', revision: 1, name: 'Old skill', approved: true,
      bindings: [scope], definition: { kind: 'skill', instructions: 'Original instructions.' } })
    await tx.insert('capability-definition', 'member', { id: 'member', revision: 1, name: 'Check', approved: true,
      bindings: [], policies: [], definition: { kind: 'mcp', tool: { serverName: 'receipts', toolName: 'check',
        url: 'https://example.test/mcp', resourceId: resource.id } } })
    await tx.insert('capability-definition', 'pack', { id: 'pack', revision: 1, name: 'Receipt tools', approved: true,
      bindings: [scope], policies: [{ level: 'global', mode: 'always' }], definition: { kind: 'bundle', members: ['member'] } })
  })
  const original = await library.runtime(request)
  assert.deepEqual(original.instructions, ['Original instructions.'])
  assert.equal(original.bindings.length, 1)
  for (const phase of ['status', 'assessment', 'preparation']) {
    const constrained = await library.runtime({ ...request, phase, requestedIds: ['pack', 'member'] })
    assert.deepEqual(constrained.available, [])
    assert.deepEqual(constrained.bindings, [])
    assert.deepEqual(constrained.loaded, [])
  }
  await original.recordLoaded()
  const authorize = (expectedRevision, approved) => library.dispatch('capability-approve', {
    instanceId, id: 'pack', expectedRevision, commandId: `approve-${expectedRevision}`, approved })
  await authorize(1, false)
  await assert.rejects(original.revalidate(), { code: 'GRANT_DENIED' })
  await authorize(2, true)
  await assert.rejects(original.bindings[0].credentials.use(use, () => assert.fail('Stale bundle reached the tool.')), { code: 'GRANT_DENIED' })
  const restored = await library.runtime(request)
  assert.equal(await restored.bindings[0].credentials.use(use, async () => 'available'), 'available')
  await storage.transaction(instanceId, tx => tx.replace('resource-credential', resource.id, { ...resource, revision: 2 }))
  await assert.rejects(restored.revalidate(), { code: 'GRANT_DENIED' })
  await assert.rejects(restored.bindings[0].credentials.use(use, () => assert.fail('Stale grant reached the tool.')), { code: 'GRANT_DENIED' })
})
