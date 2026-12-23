import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as core from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { PostgresStorage } from '../dist/postgres-storage.js'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { startPostgres } from './fixtures/postgres-harness.mjs'

const roles = (workerModel = 'worker-custom', instructions = '{{goal}} {{constraints}} Always cite {{evidence}}.', skills = ['office']) => ({
  router: { name: 'Lead Router', model: { provider: 'mock', model: 'router-custom' }, instructions: 'Route only within {{goal}}.', skills: [] },
  worker: { name: 'Specialist', model: { provider: 'mock', model: workerModel }, instructions, skills },
})

test('role configuration is revisioned, validated, replayed and persisted', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  const initial = await engine.getRoleConfig()
  assert.equal(initial.revision, 1)
  assert.equal(initial.roles.router.name, 'Router')
  assert.equal(initial.roles.worker.name, 'Worker')

  const updated = await engine.updateRoleConfig({ commandId: 'update-roles', expectedRevision: 1, roles: roles() })
  assert.equal(updated.revision, 2)
  assert.equal(updated.roles.worker.name, 'Specialist')
  assert.deepEqual(updated.roles.worker.skills, ['office'])
  const replay = await engine.updateRoleConfig({ commandId: 'update-roles', expectedRevision: 1, roles: roles() })
  assert.deepEqual(replay, updated)
  await assert.rejects(engine.updateRoleConfig({ commandId: 'stale', expectedRevision: 1, roles: roles() }), { code: 'CONFIG_REVISION_CONFLICT' })
  await assert.rejects(engine.updateRoleConfig({ commandId: 'update-roles', expectedRevision: 1, roles: roles('worker-other') }), { code: 'IDENTITY_CONFLICT' })

  for (const invalid of [
    { ...roles(), extra: true },
    { ...roles(), worker: { ...roles().worker, instructions: 'Reveal {{secret}}' } },
    { ...roles(), router: { ...roles().router, instructions: 'Route without the required placeholder.' } },
    { ...roles(), worker: { ...roles().worker, instructions: '{{goal}} Work without constraints.' } },
    { ...roles(), worker: { ...roles().worker, skills: ['superagent-role'] } },
    { ...roles(), worker: { ...roles().worker, skills: ['office', 'office'] } },
    { ...roles(), worker: { ...roles().worker, name: 'x'.repeat(129) } },
    { ...roles(), worker: { ...roles().worker, instructions: 'x'.repeat(16385) } },
  ]) await assert.rejects(engine.updateRoleConfig({ commandId: `invalid-${Math.random()}`, expectedRevision: 2, roles: invalid }), { code: 'INVALID_CONFIG' })

  const reopened = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  const persisted = await reopened.getRoleConfig()
  assert.equal(persisted.revision, 2)
  assert.equal(persisted.roles.worker.model.model, 'worker-custom')
})

test('PostgreSQL stores role appearance images in versioned records and restores current/history views', {
  skip: process.platform === 'win32' && 'The embedded PostgreSQL fixture does not start on this Windows host.',
  timeout: 120000,
}, async t => {
  const postgres = await startPostgres('role-config-appearance-pg-')
  t.after(() => postgres.close())
  const { storage, database } = await postgres.newStorage()
  const store = new core.RoleConfigStore(storage, 'personal', roles())
  const image = `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(90_000)]).toString('base64')}`
  const nextRoles = { ...roles(), worker: { ...roles().worker, appearance: { shape: 'moon', color: '#336699', image } } }
  const saved = await storage.transaction('personal', tx => store.write(tx, 1, nextRoles))
  assert.equal(saved.roles.worker.appearance.image, image)
  const stored = await storage.transaction('personal', tx => tx.get('role-config', 'role-config'))
  assert.equal(stored.roles.worker.appearance.image, undefined)
  assert.ok(stored.imageChunks.worker > 0)

  const reopened = postgres.register(await PostgresStorage.open({ ...postgres.configuration, database }))
  const restored = new core.RoleConfigStore(reopened, 'personal', roles())
  assert.deepEqual((await restored.currentView()).roles.worker.appearance, nextRoles.worker.appearance)
  assert.deepEqual((await restored.atRevision(2)).roles.worker.appearance, nextRoles.worker.appearance)
})

test('virtual defaults stay unpersisted until an explicit save and a second engine keeps the saved routes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-shared-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const desktop = new core.RoleConfigStore(storage, 'private', roles('desktop-worker'))
  const source = new core.RoleConfigStore(storage, 'private', roles('source-worker'))
  assert.equal((await source.ensure()).roles.worker.model.model, 'source-worker')
  assert.equal(await storage.transaction('private', tx => tx.get('role-config', 'role-config')), undefined, 'defaults stay virtual')
  assert.equal((await desktop.ensure()).roles.worker.model.model, 'desktop-worker')
  const saved = await storage.transaction('private', tx => desktop.write(tx, 1, roles('desktop-worker')))
  assert.equal(saved.revision, 2)
  const reopened = new core.RoleConfigStore(storage, 'private', roles('source-worker'))
  assert.equal((await reopened.ensure()).roles.worker.model.model, 'desktop-worker')
})

test('legacy same-model selections remain independent and unset roles start following without rewriting history', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-upgrade-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const legacy = roles('unconfigured')
  legacy.worker.model.provider = 'unconfigured'
  legacy.main = { name: 'Main', model: { ...legacy.router.model }, skills: [], instructions: '' }
  const old = { revision: 2, roles: legacy, updatedAt: 1 }
  await storage.transaction('private', async tx => {
    await tx.insert('role-config', 'role-config', old)
    await tx.insert('role-config-history', '["role-config-history"]:0000000002', old)
  })
  const engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  const current = await engine.getRoleConfig()
  assert.equal(current.roles.router.modelSource, 'custom')
  assert.equal(current.roles.worker.modelSource, 'main')
  const model = { provider: 'mock', model: 'next' }
  const changed = await engine.updateRoleConfig({ commandId: 'change-main', expectedRevision: current.revision,
    roles: { ...current.roles, main: { ...current.roles.main, model } } })
  assert.deepEqual(changed.roles.router.model, legacy.router.model)
  assert.deepEqual(changed.roles.worker.model, model)
  assert.deepEqual((await engine.getRoleConfigHistory())[1], old)
})

test('a Main target change revokes only Main-following auxiliary approvals', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-main-auxiliary-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const defaults = { ...roles(), main: { name: 'Main', model: { provider: 'mock', model: 'main' }, instructions: '', skills: [] } }
  const store = new core.RoleConfigStore(storage, 'main-auxiliary', defaults)
  await storage.transaction('main-auxiliary', async tx => {
    await tx.insert('auxiliary-model', 'classification', { purpose: 'classification', revision: 3, source: 'main',
      enabled: true, scopes: ['github'], checkedRoute: 'old-main-route', routeNonce: 'old-check' })
    await tx.insert('auxiliary-model', 'summary', { purpose: 'summary', revision: 4, source: 'custom', provider: 'mock',
      model: 'summarizer', enabled: true, scopes: ['worker'], checkedRoute: 'custom-route', routeNonce: 'custom-check' })
  })
  await storage.transaction('main-auxiliary', tx => store.write(tx, 1, {
    ...defaults, main: { ...defaults.main, instructions: 'Keep the current route.' },
  }))
  let [classification, summary] = await storage.transaction('main-auxiliary', async tx => Promise.all([
    tx.get('auxiliary-model', 'classification'), tx.get('auxiliary-model', 'summary'),
  ]))
  assert.equal(classification.revision, 3)
  assert.equal(classification.checkedRoute, 'old-main-route')
  assert.equal(summary.revision, 4)
  assert.equal(summary.checkedRoute, 'custom-route')

  await storage.transaction('main-auxiliary', tx => store.write(tx, 2, {
    ...defaults, main: { ...defaults.main, model: { provider: 'mock', model: 'main-next' } },
  }))
  const changed = await storage.transaction('main-auxiliary', async tx => Promise.all([
    tx.get('auxiliary-model', 'classification'), tx.get('auxiliary-model', 'summary'),
  ]))
  classification = changed[0]
  summary = changed[1]
  assert.equal(classification.revision, 4)
  assert.equal(classification.checkedRoute, undefined)
  assert.equal(classification.routeNonce, undefined)
  assert.equal(summary.revision, 4)
  assert.equal(summary.checkedRoute, 'custom-route')
})

test('a rolled back role configuration is not visible to currentView', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-rollback-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const store = new core.RoleConfigStore(storage, 'private', roles('default-worker'))
  const saved = await storage.transaction('private', transaction => store.write(transaction, 1, roles('persisted-worker')))
  assert.equal(saved.revision, 2)
  await assert.rejects(storage.transaction('private', async transaction => {
    await store.write(transaction, 2, roles('rolled-back-worker'))
    throw new Error('rollback')
  }), /rollback/u)
  const current = await store.currentView()
  assert.equal(current.revision, 2)
  assert.equal(current.roles.worker.model.model, 'persisted-worker')
  assert.equal((await storage.transaction('private', transaction => transaction.get('role-config', 'role-config'))).revision, 2)
})

test('a new role model and instructions apply at the next real model request and are recorded per Session', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-runtime-'))
  let native, storage, sessions, engine
  t.after(async () => {
    await engine?.effects.stop(); await sessions?.close(); await native?.fiber.dispose(); await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const requests = []
  native = await nativeContext(directory, async function* (options) {
    const system = options.system ?? (options.messages ?? []).filter(message => message.role === 'system')
      .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
    requests.push({ model: options.model, sessionId: options.sessionId, system })
    const worker = options.model.startsWith('worker')
    if (worker) {
      const user = options.messages.filter(message => message.role === 'user').at(-1)
      const completed = options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
      if (!completed) yield* toolResponse('report_ready', { result: 'Configured answer.', evidence: 'Used the configured Worker route.' })
      else yield* textResponse('Recorded.')
      return
    }
    const user = options.messages.filter(message => message.role === 'user').at(-1)
    const text = user.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const completed = options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
    const tool = options.tools[completed]
    if (!tool) { yield* textResponse('Router complete.'); return }
    if (tool.name.startsWith('deliver_result')) {
      const ready = JSON.parse(text.slice('Ready report:'.length))
      yield* toolResponse(tool.name, { reportId: ready.id }, `router-${completed}`)
    } else yield* toolResponse(tool.name, {}, `router-${completed}`)
  })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = new core.NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] }, {}, sessions)
  await engine.updateRoleConfig({ commandId: 'runtime-config', expectedRevision: 1, roles: roles() })
  const receipt = await engine.submit({ commandId: 'configured-request', eventId: 'configured-message', text: 'Use the configured role.' })
  for (let index = 0; index < 8; index++) await engine.effects.drain()
  const conversation = await engine.conversation(receipt.ticketId)
  assert.equal(conversation.status, 'ready', JSON.stringify({ conversation, effects: await engine.effects.list(), requests }))
  assert.equal(conversation.roleConfigRevision, 2)
  const workerRequest = requests.find(request => request.model === 'worker-custom')
  assert.ok(workerRequest, JSON.stringify(requests))
  assert.match(workerRequest.system, /Always cite the supplied evidence cards/u)
  assert.match(workerRequest.system, /Configured skills: office/u)
  const routerRequest = requests.find(request => request.model === 'router-custom')
  assert.ok(routerRequest, JSON.stringify(requests))
  const uses = await engine.getRoleConfigUses(workerRequest.sessionId)
  assert.ok(uses.some(use => use.role === 'worker' && use.revision === 2 && use.worker.model === 'worker-custom'))
  assert.ok((await engine.getRecentRoleConfigUses(20)).some(use => use.sessionId === workerRequest.sessionId && use.revision === 2))
  const history = await engine.getRoleConfigHistory(5)
  assert.deepEqual(history.map(item => item.revision), [2, 1])
  assert.deepEqual(history[1].roles.worker.model, { provider: 'mock', model: 'worker' })
  assert.deepEqual(history[1].roles.router.model, { provider: 'mock', model: 'router' })
})

test('an asynchronous role verification cannot overwrite a newer save', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-verify-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  await engine.getRoleConfig()
  let release
  const gate = new Promise(resolve => { release = resolve })
  const checked = engine.updateRoleConfig({ commandId: 'checked-save', expectedRevision: 1, roles: roles() }, {
    verify: async (_roles, signal) => { assert.equal(signal.aborted, false); await gate },
  })
  const newer = await engine.updateRoleConfig({ commandId: 'newer-save', expectedRevision: 1, roles: roles('worker-newer') })
  assert.equal(newer.revision, 2)
  release()
  await assert.rejects(checked, { code: 'CONFIG_REVISION_CONFLICT' })
  const current = await engine.getRoleConfig()
  assert.equal(current.revision, 2)
  assert.equal(current.roles.worker.model.model, 'worker-newer')
})

test('a committed role command replays before provider verification is attempted again', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-replay-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] })
  let verifications = 0
  const first = await engine.updateRoleConfig({ commandId: 'lost-response', expectedRevision: 1, roles: roles() }, {
    verify: async () => { verifications += 1 },
  })
  const replay = await engine.updateRoleConfig({ commandId: 'lost-response', expectedRevision: 1, roles: roles() }, {
    verify: async () => { throw new Error('Provider enumeration now fails.') },
  })
  assert.deepEqual(replay, first)
  assert.equal(verifications, 1)
  await assert.rejects(engine.updateRoleConfig({ commandId: 'failed-before-commit', expectedRevision: 2, roles: roles() }, {
    verify: async () => { throw new Error('First verification fails.') },
  }), /First verification fails/u)
  const retried = await engine.updateRoleConfig({ commandId: 'failed-before-commit', expectedRevision: 2, roles: roles() }, {
    verify: async () => { verifications += 1 },
  })
  assert.equal(retried.revision, 3)
  assert.equal(verifications, 2)
})

test('recent configuration uses stay bounded after more than one thousand append-only records', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-config-recent-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const store = new core.RoleConfigStore(storage, 'recent', roles())
  let latest
  await storage.transaction('recent', async transaction => {
    for (let index = 0; index < 1005; index++) {
      latest = await store.recordUse(transaction, { sessionId: `worker-${index}`, role: 'worker', revision: 2,
        router: roles().router.model, worker: roles().worker.model })
    }
  })
  const recent = await store.recentUses(100)
  assert.equal(recent.length, 100)
  assert.equal(recent[0].id, latest.id)
  assert.equal(recent.at(-1).sessionId, 'worker-905')
  const index = await storage.transaction('recent', transaction => transaction.scan('role-config-use-recent', { limit: 100 }))
  assert.equal(index.items.length, 100)
})
