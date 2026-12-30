import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { SqliteStorage } from '../dist/storage.js'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { CapabilityLibrary } from './capability-library.ts'
  export { builtinPlugins } from './builtin-plugin-settings.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?capability-settings', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { CapabilityLibrary, builtinPlugins } = await import(entry).finally(() => loader.deregister())

const instanceId = 'personal'
const skill = { kind: 'skill', instructions: 'Read the selected report.' }
const save = (name, input = {}) => ({ instanceId, name, expectedRevision: 0, commandId: randomUUID(), definition: skill, ...input })
const duplicate = { code: 'INVALID_INPUT', message: 'A capability with this name already exists.' }

test('independent writers serialize normalized capability names, retain command receipts and support old duplicates', async t => {
  const path = join(tmpdir(), `ds-capability-${randomUUID()}.sqlite`)
  const connections = []
  t.after(async () => {
    await Promise.all(connections.map(storage => storage.close()))
    for (const suffix of ['', '-shm', '-wal']) await rm(path + suffix, { force: true })
  })
  const storage = await SqliteStorage.open(path, { busyTimeoutMs: 5000 })
  connections.push(storage)
  connections.push(await storage.reconnect())
  const libraries = connections.map(db => new CapabilityLibrary(db, instanceId, async () => {}))
  const requests = [save('  RＥＰORT  '), save('report')]
  const writes = await Promise.allSettled(libraries.map((library, index) => library.dispatch('capability-save', requests[index])))
  const winner = writes.findIndex(write => write.status === 'fulfilled')
  assert.notEqual(winner, -1)
  assert.equal(writes[1 - winner].status, 'rejected')
  assert.throws(() => { throw writes[1 - winner].reason }, duplicate)
  const current = writes[winner].value
  const library = libraries[1 - winner]
  assert.equal(current.name, requests[winner].name.trim())
  assert.deepEqual(await library.dispatch('capability-save', requests[winner]), current)
  const other = new CapabilityLibrary(storage, 'other', async () => {})
  await other.dispatch('capability-save', save('report', { instanceId: 'other' }))
  const changed = await library.dispatch('capability-save', save('other'))
  const rename = save('Report', { id: changed.id, expectedRevision: 1 })
  await assert.rejects(library.dispatch('capability-save', { ...rename, expectedRevision: 0 }), { code: 'CAPABILITY_REVISION_CONFLICT' })
  await assert.rejects(library.dispatch('capability-save', rename), duplicate)
  await assert.rejects(library.dispatch('capability-save', save('REPORT', { definition: { kind: 'bundle', members: [current.id] } })), duplicate)
  await storage.transaction(instanceId, async tx => {
    assert.equal(await tx.get('capability-command', rename.commandId), undefined)
    assert.deepEqual(await tx.get('capability-definition', changed.id), changed)
    await tx.insert('capability-definition', 'old', { ...current, id: 'old', name: 'Report' })
  })
  const edit = await library.dispatch('capability-save', save('REPORT', { id: 'old', expectedRevision: 1 }))
  assert.equal(edit.revision, 2)
  await library.dispatch('capability-delete', { instanceId, commandId: randomUUID(), id: current.id, expectedRevision: 1 })
  await assert.rejects(library.dispatch('capability-save', rename), duplicate)
  await library.dispatch('capability-delete', { instanceId, commandId: randomUUID(), id: 'old', expectedRevision: 2 })
  assert.equal((await library.dispatch('capability-save', rename)).name, 'Report')
})

test('extension requests retain review and stage state while reporting the missing provider installer', async t => {
  const path = join(tmpdir(), `ds-extension-request-${randomUUID()}.sqlite`)
  const storage = await SqliteStorage.open(path)
  t.after(async () => {
    await storage.close()
    for (const suffix of ['', '-shm', '-wal']) await rm(path + suffix, { force: true })
  })
  const library = new CapabilityLibrary(storage, instanceId, async () => {})
  const request = { instanceId, commandId: randomUUID(), candidate: { kind: 'skill', source: 'configured-catalog', name: 'Invoice audit',
    version: '2.1.0', dependencies: ['node'] }, purpose: 'Reconcile invoice totals.', environment: 'local Worker',
    permissions: ['read'], requiresRestart: true }
  const created = await library.dispatch('capability-request', request)
  assert.deepEqual(await library.dispatch('capability-request', request), created)
  assert.deepEqual(created.stages, { installation: 'blocked', enablement: 'pending', resourceGrant: 'pending', actionGrant: 'pending' })
  assert.match(created.blocker, /provider install/u)
  await assert.rejects(library.dispatch('capability-request-stage', { instanceId, id: created.id, commandId: randomUUID(),
    expectedRevision: created.revision, stage: 'enablement', completed: true }), { code: 'GRANT_DENIED' })
  const rejected = await library.dispatch('capability-request-review', { instanceId, id: created.id, commandId: randomUUID(),
    expectedRevision: created.revision, approved: false })
  assert.equal(rejected.decision, 'rejected')
  assert.equal((await library.dispatch('capability-request-list', { instanceId })).requests[0].id, created.id)
  const approved = await library.dispatch('capability-request-review', { instanceId, id: created.id, commandId: randomUUID(),
    expectedRevision: rejected.revision, approved: true })
  assert.equal(approved.decision, 'approved')
  await assert.rejects(library.dispatch('capability-request-stage', { instanceId, id: created.id, commandId: randomUUID(),
    expectedRevision: approved.revision, stage: 'actionGrant', completed: true }), { code: 'UNAVAILABLE' })
})

function inventory(invoke, browserPeer = {}) {
  const context = { connection: { browserPeer }, typertGateway: { invoke } }
  return builtinPlugins({ get: name => context[name] })
}

test('built-in inventory keeps legacy fields and separates preset scope, activation and explicit approval', async () => {
  const peer = {}
  const host = { entryId: 'one', moduleName: '@deepseek-ai/example', enabled: true, fiberPhase: 'active', diagnostic: 'private' }
  const legacy = { id: 'one', name: host.moduleName, enabled: true, phase: 'active' }
  const entries = [host, { ...host, moduleName: '/private' }, { ...host, moduleName: '@deepseek-ai/example/private' }]
  const snapshot = await inventory(async request => {
    assert.deepEqual(request, { namespace: 'pluginInventory', method: 'list', args: {}, peer })
    return { entries }
  }, peer)
  assert.deepEqual(snapshot, { entries: [legacy] })
  const updated = await inventory(async () => ({ managementAvailable: true, entries: [...entries,
    { ...host, entryId: 'two', moduleName: 'ds-superagent', approved: false, scope: 'Workspace' }],
    agentPresets: [{ id: 'profile', rows: [
      { ...host, approved: true, enabled: false, fiberPhase: null, meta: { private: true } },
      { ...host, entryId: null, enabled: 'conditional', approved: 'true', condition: 'private', fiberPhase: null },
    ] }] }))
  assert.deepEqual(updated.entries, [{ ...legacy, scope: 'Host' },
    { ...legacy, id: 'two', name: 'ds-superagent', approved: false, scope: 'Workspace' },
    { ...legacy, id: 'profile/one', enabled: false, phase: null, approved: true, scope: 'Agent preset · profile' },
    { ...legacy, id: 'profile/@deepseek-ai/example', enabled: 'conditional', phase: null, scope: 'Agent preset · profile (conditional)' }])
})

test('missing, failed and disconnected inventory sources return only the public error', async () => {
  const unavailable = { code: 'UNAVAILABLE', message: 'The Host does not expose its plugin inventory.' }
  await assert.rejects(builtinPlugins({ get: () => undefined }), unavailable)
  await assert.rejects(inventory(async () => { throw new Error('private') }), unavailable)
  const controller = new AbortController()
  await assert.rejects(inventory(async () => {
    controller.abort()
    return { entries: [] }
  }, { signal: controller.signal }), unavailable)
})
