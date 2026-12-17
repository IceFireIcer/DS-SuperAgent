import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts',
  contents: `export * from './src/work-migration.ts'
    export { Engine } from './src/engine.ts'
    export { Execution } from './src/execution.ts'
    export { mainPrefix } from './src/main-conversation.ts'
    export { ProductWorkspaces } from './src/product-workspaces.ts'
    export { recordRemoteOperationIn } from './src/operation-receipts.ts'
    export { saveEnvironmentHandoffIn } from './src/environment-handoff.ts'` },
platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?work-migration', import.meta.url).href
const hooks = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Engine, Execution, mainPrefix, ProductWorkspaces, saveEnvironmentHandoffIn, readWorkMigration, assertWorkMigration, recordRemoteOperationIn } =
  await import(entry).finally(() => hooks.deregister())

const instanceId = 'personal'
const ticketId = 'ticket'
const actorId = 'owner'
const sourceInstanceId = 'main'
const identity = { instanceId, conversationId: 'project', workItemId: 'item', ticketId }
const source = { kind: 'local', id: 'source', root: 'D:\\source' }
const target = { kind: 'remote', id: 'target', root: 'D:\\target', deviceId: 'device', deviceIncarnation: 'first' }
const copyKey = JSON.stringify(['handoff-copy', ticketId])
const hash = input => createHash('sha256').update(input).digest('hex')
const commandKey = (id, client) => hash(JSON.stringify([sourceInstanceId, actorId, client ? `client:${client}:${hash(id)}` : id]))
const environment = location => ({ ...location, online: true, authorize() {},
  config: { ...location, instanceId, permissions: ['read', 'write'], commands: {}, allowedActorIds: [actorId] },
  async probe() { return { online: this.online, root: location.root, version: 'v', fingerprint: 'f',
    capabilities: [...this.config.permissions], capacity: 'available' } },
  async prepare() { return { cwd: location.root, sanitize: text => text } },
})

function fixture() {
  const rows = new Map()
  function put(kind, id, value) {
    if (!rows.has(kind)) rows.set(kind, new Map())
    rows.get(kind).set(id, structuredClone(value))
  }
  const tx = { instanceId,
    async get(kind, id) { return structuredClone(rows.get(kind)?.get(id)) },
    async replace(kind, id, value) {
      if (!rows.get(kind)?.has(id)) return false
      put(kind, id, value)
      return true
    },
    async insert(kind, id, value) { assert.ok(!rows.get(kind)?.has(id)); put(kind, id, value) },
    async remove(kind, id) { return rows.get(kind)?.delete(id) ?? false },
    async scan(kind, { after, limit }) {
      const keys = [...(rows.get(kind)?.keys() ?? [])].filter(key => !after || key > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(rows.get(kind).get(id)) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  const storage = { transaction: async (id, execute) => { assert.equal(id, instanceId); return execute(tx) } }
  const assignment = { ticketId, id: 'before', generation: 'v1', sessionId: 'worker', state: 'running', environment: source }
  const ticket = { id: ticketId, instanceId, state: 'open', triggerId: 'trigger', directionVersion: 2 }
  const trigger = { id: 'trigger', instanceId, source: { kind: 'desktop', actorId, sourceInstanceId }, target: 'auto', text: 'Review changes' }
  const intent = { instanceId, ticketId, state: 'running', reason: 'worker-idle' }
  const pairing = { state: { ...target, instanceId }, label: 'Studio', pairedAt: 1 }
  const copy = { id: 'copy', instanceId, ticketId, assignmentId: assignment.id, source, target,
    files: [{ path: 'draft.md', state: 'added', bytes: 4, sha256: 'file' }], patch: { sha256: 'patch' },
    baseCommit: 'base', totalBytes: 4, status: 'verified', preparedAt: 2, verifiedAt: 3, blockers: [] }
  put('ticket', ticketId, ticket)
  put('trigger', trigger.id, trigger)
  put('intent', ticketId, intent)
  put('assignment', ticketId, assignment)
  put('product-remote-environment', target.id, pairing)
  put('handoff-copy', copyKey, copy)
  const queue = []
  const turns = []
  const effects = { hasUnknownScopeInTransaction: async () => false, enqueue: async (_, effect) => queue.push(effect), wake() {} }
  const sessions = { flush: async id => id === assignment.sessionId, run: async request => {
    turns.push(request)
    return { sessionId: request.sessionId, events: [], status: 'idle' }
  } }
  const access = { environments: [environment(source), environment(target)], actorId, sourceInstanceId, effects,
    jobs: { listIn: async () => [] }, subagents: { listIn: async () => [] }, previews: { list: async () => [] }, processingPaused: false }
  const runtime = () => new Execution(storage, instanceId, effects, sessions, { latestPendingInput: async () => undefined }, { current: async () => undefined }, {},
    [actorId], access.environments, undefined, undefined, undefined, undefined, {}, { bindWorkerTool: tool => tool },
    { currentView: async () => ({ revision: 1, roles: { worker: { skills: [] }, router: {} } }) })
  const request = { ticketId, source, target, copy, expectedGeneration: 'v1', actorId, reason: 'Review',
    command: { key: 'request', fingerprint: 'same' } }
  const read = async (overrides = {}) => readWorkMigration(tx, { ...identity, ticketVersion: 2,
    assignment: await tx.get('assignment', ticketId), permissions: { actorId, canHandoff: true },
    handoff: { blockers: [] }, ...overrides }, access)
  return { tx, put, read, access, ticket, trigger, assignment, intent, copy, pairing, runtime, request, queue, turns, storage, sessions }
}

function engineFixture() {
  const setup = fixture()
  const { storage, put, tx, access, copy, ticket, runtime } = setup
  const { conversationId, workItemId } = identity
  const mainId = 'main-owner'
  const brief = { id: workItemId, workItemId, instanceId, mainId, goal: 'Move work', target: 'auto' }
  const receipt = { workBriefId: brief.id, workItemId, ticketId, status: 'accepted' }
  put('main-state', `${mainPrefix(conversationId)}main`, { instanceId, mainId, conversationId })
  put('main-conversation', conversationId, { mainId, conversationId })
  put('work-brief', brief.id, brief)
  put('work-receipt', workItemId, receipt)
  put('work-ticket', ticketId, receipt)
  put('product-directory', source.id, source)
  for (const location of access.environments) {
    location.prepare = async () => ({ cwd: location.root, sanitize: text => text,
      inspectWorkCopy: async () => ({ root: location.root, git: { commit: copy.baseCommit },
        files: copy.files, changes: copy.files, patch: copy.patch, totalBytes: copy.totalBytes }) })
  }
  const engine = new Engine(storage, instanceId, { sourceInstanceId, actorId, allowedActorIds: [actorId] }, {}, undefined, access.environments)
  engine.execution = runtime()
  engine.configureWorkScopes(new ProductWorkspaces(storage, instanceId, { environments: access.environments }))
  engine.workDelegation = { async detail() {
    const control = { ticketId, workItemId, ticketVersion: ticket.directionVersion, assignment: await tx.get('assignment', ticketId),
      permissions: { actorId, canHandoff: true }, handoff: { blockers: [] } }
    return { card: { brief, receipt, control }, briefGoal: brief.goal }
  } }
  const detail = (migrationCommandId, clientId) => engine.getMainWorkDetail({ ...identity, migration: true, migrationCommandId }, clientId)
  const command = async (commandId, clientId) => {
    const { assignment, migration } = await detail(undefined, clientId)
    return { ...identity, commandId, expectedGeneration: assignment.generation, expectedMigration: migration.targets[0].expectedMigration }
  }
  return { ...setup, engine, detail, command }
}

test('Main reviews each copy revision, reconciles lost receipts after switching and keeps the original Session on return', async () => {
  const { engine, tx, detail, command, queue, turns, pairing, assignment } = engineFixture()
  assert.equal(engine.listEnvironments().find(item => item.id === target.id).deviceIncarnation, target.deviceIncarnation)
  await assert.rejects(engine.getMainWorkDetail({ ...identity, migrationCommandId: 'missing' }), { code: 'INVALID_INPUT' })
  const prepare = { ...await command('prepare'), targetEnvironmentId: target.id }
  const prepared = await engine.prepareMainHandoff(prepare)
  assert.equal(prepared.status, 'prepared')
  assert.equal(prepared.targetPairedAt, pairing.pairedAt)
  assert.equal((await detail('prepare')).migration.appliedCommandId, 'prepare')
  const verify = await command('verify')
  assert.notEqual(verify.expectedMigration, prepare.expectedMigration)
  await assert.rejects(engine.verifyMainHandoff({ ...verify, expectedMigration: prepare.expectedMigration }), { code: 'HANDOFF_STALE' })
  const verified = await engine.verifyMainHandoff(verify)
  assert.equal(verified.status, 'verified')
  assert.equal((await detail('verify')).migration.appliedCommandId, 'verify')
  const switchWork = { ...await command('switch'), targetEnvironmentId: target.id, reason: 'Review' }
  const switched = await engine.requestMainHandoff(switchWork)
  assert.equal(switched.state, 'completed', JSON.stringify(switched.blockers))
  assert.equal(Object.hasOwn(switched, 'command'), false)
  const confirmed = await detail('switch')
  assert.equal(confirmed.migration.appliedCommandId, 'switch')
  assert.equal(confirmed.migration.current.deviceIncarnation, target.deviceIncarnation)
  assert.equal(confirmed.migration.phase, 'switched')
  assert.deepEqual(await engine.prepareMainHandoff(prepare), prepared)
  assert.deepEqual(await engine.verifyMainHandoff(verify), verified)
  assert.deepEqual(await engine.requestMainHandoff(switchWork), switched)
  await assert.rejects(engine.requestMainHandoff({ ...switchWork, reason: 'Changed' }), { code: 'IDENTITY_CONFLICT' })
  assert.equal(queue.length, 1)
  const relay = engine.execution.handlers().relay
  await relay.execute(queue[0])
  assert.equal((await detail()).migration.phase, 'started')
  assert.equal((await tx.get('intent', ticketId)).environment, 'remote')
  const back = await engine.prepareMainHandoff({ ...await command('prepare-back'), targetEnvironmentId: source.id })
  assert.equal(back.sourcePairedAt, pairing.pairedAt)
  await engine.verifyMainHandoff(await command('verify-back'))
  const returned = await engine.requestMainHandoff({ ...await command('switch-back'), targetEnvironmentId: source.id, reason: 'Return' })
  assert.equal(returned.state, 'completed')
  assert.equal((await tx.get('assignment', ticketId)).expectedPairedAt, undefined)
  assert.equal((await tx.get('intent', ticketId)).environment, 'local')
  await relay.reconcile(queue[0])
  await relay.execute(queue[1])
  assert.deepEqual(turns.map(turn => [turn.cwd, turn.sessionId]), [[target.root, assignment.sessionId], [source.root, assignment.sessionId]])
})

test('a revoked client or original directory during final inspection blocks the switch and preserves the previous copy', async () => {
  for (const change of ['revoke', 'directory', 'pairing']) {
    const { engine, tx, put, command, access, queue, assignment, pairing, copy } = engineFixture()
    const client = { id: 'reviewer', grants: [{ instanceId, capabilities: ['read', 'command'] }] }
    put('client', client.id, client)
    const request = await command('switch', client.id)
    const prepare = access.environments[1].prepare
    access.environments[1].prepare = async () => {
      if (change === 'revoke') put('client', client.id, { ...client, revokedAt: 7 })
      if (change === 'directory') put('product-directory', source.id, { ...source, root: 'D:\\replaced' })
      if (change === 'pairing') put('product-remote-environment', target.id, { ...pairing, pairedAt: 2 })
      return prepare()
    }
    const result = await engine.requestMainHandoff({ ...request, targetEnvironmentId: target.id, reason: 'Move' }, client.id)
    assert.equal(result.state, 'blocked', change)
    assert.deepEqual(await tx.get('assignment', ticketId), assignment)
    assert.deepEqual(await tx.get('handoff-copy', copyKey), copy)
    assert.equal(queue.length, 0)
  }
})

test('a copy stays bound to the reviewed directory, device pairing, direction and original conversation', async () => {
  const { read, put, copy, assignment, access, pairing, ticket } = fixture()
  const migration = await read()
  const [destination] = migration.targets
  assert.equal(destination.label, 'Studio')
  assert.equal(destination.deviceIncarnation, target.deviceIncarnation)
  assert.equal(destination.pairedAt, pairing.pairedAt)
  assert.equal(destination.locationKey, migration.copy.target.locationKey)
  assert.equal(destination.canHandoff, true)
  assert.equal(migration.copy.files[0].path, 'draft.md')
  const command = { ...identity, expectedGeneration: 'v1', expectedMigration: destination.expectedMigration, targetEnvironmentId: target.id }
  const detail = { ...identity, assignment, migration }
  for (const step of ['prepare', 'verify', 'handoff']) assertWorkMigration(detail, command, step)
  assert.throws(() => assertWorkMigration(detail, { ...command, targetEnvironmentId: 'other' }, 'verify'), { code: 'HANDOFF_STALE' })
  for (const change of [{ conversationId: 'other' }, { ticketId: 'wrong' }, { workItemId: 'other' },
    { expectedGeneration: 'other' }, { targetEnvironmentId: 'other' }, { expectedMigration: '' }]) {
    assert.throws(() => assertWorkMigration(detail, { ...command, ...change }, 'handoff'), { code: 'HANDOFF_STALE' })
  }
  access.environments[1].config.permissions = ['read']
  const latest = await read()
  assert.throws(() => assertWorkMigration({ ...detail, migration: latest }, command, 'verify'), { code: 'HANDOFF_STALE' })
  put('product-remote-environment', target.id, { ...pairing, pairedAt: 4 })
  const paired = await read()
  assert.equal(paired.copy.current, false)
  assert.equal(paired.targets[0].canVerify, false)
  assert.notEqual(paired.targets[0].expectedMigration, latest.targets[0].expectedMigration)
  put('handoff-copy', copyKey, { ...copy, preparedAt: 5, status: 'handoff-blocked', blockers: [{ code: 'source-changed' }] })
  assert.equal((await read()).targets[0].canHandoff, false)
  put('ticket', ticketId, { ...ticket, directionVersion: 3 })
  assert.equal(await read(), undefined)
  assert.notEqual((await read({ ticketVersion: 3 })).targets[0].expectedMigration, destination.expectedMigration)
})

test('two authorized directories on one device retain separate grants and an explicit policy excludes only the missing permission', async () => {
  const { read, access, pairing, put } = fixture()
  const second = { ...target, id: 'review', root: 'D:\\review' }
  const other = { ...target, id: 'other', deviceId: 'other-device' }
  for (const location of [second, other]) {
    access.environments.push(environment(location))
    put('product-remote-environment', location.id, { ...pairing, state: { ...location, instanceId } })
  }
  access.environments[2].config.permissions = ['read']
  const { targets } = await read()
  assert.deepEqual(targets.map(item => item.root), [target.root, second.root, other.root])
  assert.equal(new Set(targets.map(item => item.locationKey)).size, 3)
  assert.deepEqual(targets.map(item => item.canVerify), [true, false, false])
  assert.equal(targets[1].canPrepare, true)
  put('execution-policy', JSON.stringify(['execution-policy']), { requiredPermissions: ['read', 'write'] })
  const restricted = await read()
  assert.deepEqual(restricted.targets.map(item => item.canPrepare), [true, false, true])
  assert.deepEqual(restricted.targets[1].missingPermissions, ['write'])
  assert.notEqual(restricted.targets[0].expectedMigration, targets[0].expectedMigration)
  put('execution-policy', JSON.stringify(['execution-policy']), { requiredPermissions: ['read', 'write'], preferredEnvironmentId: second.id })
  assert.equal((await read()).targets[0].expectedMigration, restricted.targets[0].expectedMigration)
})

test('a missing, revoked or mismatched pairing cannot authorize an old work copy or expose its files', async () => {
  const { read, put, access, pairing } = fixture()
  const original = (await read()).targets[0]
  for (const replacement of [undefined, { ...pairing, pairedAt: -1 }, ...[
    { deviceIncarnation: 'replacement' }, { deviceId: 'other' }, { root: 'D:\\elsewhere' }, { instanceId: 'other' },
    { allowedActorIds: ['someone-else'] }, { permissions: ['read'] },
  ].map(change => ({ ...pairing, state: { ...pairing.state, ...change } }))]) {
    put('product-remote-environment', target.id, replacement)
    const result = await read()
    assert.deepEqual(result.targets, [])
    assert.equal(result.copy.current, false)
    assert.equal(result.copy.target, undefined)
    assert.equal(result.copy.files, undefined)
  }
  const replacement = { ...target, deviceIncarnation: 'replacement' }
  access.environments[1] = environment(replacement)
  put('product-remote-environment', target.id, { ...pairing, state: { ...replacement, instanceId } })
  const paired = await read()
  assert.notEqual(paired.targets[0].locationKey, original.locationKey)
  assert.equal(paired.targets[0].canPrepare, true)
  assert.equal(paired.targets[0].canVerify, false)
  access.environments[1].revoked = true
  assert.deepEqual((await read()).targets, [])
})

test('copy receipt lookup uses the real Host client namespace and never returns another client or Ticket receipt', async () => {
  const { read, put, access, copy } = fixture()
  access.migrationCommandId = 'verify'
  put('work-command', commandKey('verify'), { record: copy })
  assert.equal((await read()).appliedCommandId, 'verify')
  access.clientId = 'remote-client'
  const client = { id: access.clientId, grants: [{ instanceId, capabilities: ['read', 'command'] }] }
  put('client', client.id, client)
  assert.equal((await read()).appliedCommandId, undefined)
  const key = commandKey('verify', client.id)
  put('work-command', key, { record: { ...copy, ticketId: 'another-ticket' } })
  assert.equal((await read()).appliedCommandId, undefined)
  put('work-command', key, { record: copy })
  const result = await read()
  assert.equal(result.appliedCommandId, 'verify')
  assert.equal(result.targets[0].locationKey, result.copy.target.locationKey)
  assert.doesNotMatch(JSON.stringify(result), /draft.md|deviceId|root|sha256|Studio|deviceIncarnation|pairedAt/u)
  put('client', client.id, { ...client, grants: [{ instanceId, capabilities: ['read'] }] })
  assert.equal((await read()).appliedCommandId, undefined)
})

test('remote readers see a summary and cannot select targets or retain access after revocation', async () => {
  const { access, put, read } = fixture()
  access.clientId = 'viewer'
  const client = { id: 'viewer', grants: [{ instanceId, capabilities: ['read'] }] }
  put('client', client.id, client)
  const summary = await read()
  assert.equal(summary.writable, false)
  assert.equal(summary.copy.fileCount, 1)
  assert.deepEqual(summary.targets, [])
  assert.doesNotMatch(JSON.stringify(summary), /draft.md|deviceId|root|sha256|Studio|deviceIncarnation/u)
  put('client', client.id, { ...client, revokedAt: 6 })
  await assert.rejects(read(), { code: 'INSTANCE_NOT_AUTHORIZED' })
})

test('a disconnected device, unsettled ranges, child work and pauses block commands without replacing the copy', async () => {
  const { read, access, put, trigger, intent, queue } = fixture()
  access.environments[1].online = false
  const offline = await read()
  assert.equal(offline.targets[0].canPrepare, false)
  assert.equal(offline.copy.target.id, target.id)
  access.environments[1].online = true
  put('workspace-registry', 'default', { environmentId: 'new-default' })
  assert.equal((await read()).targets[0].expectedMigration, offline.targets[0].expectedMigration)
  assert.equal(queue.length, 0)
  access.jobs.listIn = async () => [{ id: 'job', ticketId, state: 'exited', environmentKind: 'remote', remote: { rangeSettled: false } }]
  access.subagents.listIn = async () => [{ id: 'child', ticketId, state: 'running' }]
  access.previews.list = async () => [{ id: 'preview', ticketId, state: 'cancelling' }]
  access.effects.hasUnknownScopeInTransaction = async () => true
  put('intent', ticketId, { ...intent, reason: 'worker-running' })
  const busy = await read()
  assert.deepEqual(busy.operations.map(item => item.kind), ['turn', 'remote-job', 'subagent', 'preview', 'effect'])
  assert.equal(busy.operations[1].state, 'unknown')
  assert.equal(busy.targets[0].canHandoff, false)
  access.processingPaused = true
  put('trigger', trigger.id, { ...trigger, target: 'local-only' })
  const restricted = await read()
  assert.equal(restricted.targets[0].eligible, false)
  assert.ok(restricted.blockers.includes('processing-paused'))
  access.environments[1].authorize = () => { throw new Error('revoked') }
  assert.equal((await read()).targets.length, 0)
})

test('a lost switch receipt and relay replay run the target Worker once and fence old assignments', async () => {
  const { tx, put, read, runtime, request, queue, turns, assignment, access, pairing } = fixture()
  access.migrationCommandId = 'handoff'
  request.command.key = commandKey(access.migrationCommandId)
  const first = runtime()
  const record = await first.requestEnvironmentHandoff(request)
  const switched = await read()
  assert.equal(switched.appliedCommandId, 'handoff')
  assert.equal(switched.phase, 'switched')
  assert.equal(switched.current.id, target.id)
  assert.equal(switched.targets[0].canPrepare, false)
  assert.equal(switched.record.source.id, source.id)
  assert.equal(switched.record.target.id, target.id)
  assert.equal(switched.record.copyId, request.copy.id)
  const next = await tx.get('assignment', ticketId)
  assert.equal(next.expectedPairedAt, pairing.pairedAt)
  assert.equal(record.targetPairedAt, pairing.pairedAt)
  assert.equal(next.sessionId, assignment.sessionId)
  assert.notEqual(next.generation, assignment.generation)
  assert.equal((await runtime().requestEnvironmentHandoff(request)).id, record.id)
  await assert.rejects(first.requestEnvironmentHandoff({ ...request, command: { key: 'other', fingerprint: 'old' } }), { code: 'HANDOFF_STALE' })
  assert.equal(queue.length, 1)
  const replacement = runtime()
  const takeover = await replacement.takeOverHost({ epoch: 2, previousEpoch: 1 })
  assert.equal(takeover.tickets[0].outcome, 'handoff-pending')
  assert.deepEqual(await tx.get('assignment', ticketId), next)
  assert.equal(queue.length, 1)
  const relay = replacement.handlers().relay
  await relay.execute({ payload: { ticketId, assignmentId: assignment.id } })
  assert.equal(turns.length, 0)
  await relay.execute(queue[0])
  await runtime().handlers().relay.reconcile(queue[0])
  assert.equal(turns.length, 1)
  assert.equal(turns[0].phase, 'environment-handoff')
  assert.equal(turns[0].cwd, target.root)
  assert.equal(turns[0].sessionId, assignment.sessionId)
  assert.equal((await read()).phase, 'started')
  put('product-remote-environment', target.id, { ...pairing, pairedAt: record.requestedAt + 1 })
  const repaired = await read()
  assert.equal(repaired.authority, 'unconfirmed')
  assert.equal(repaired.phase, 'unconfirmed')
  assert.equal(repaired.current, undefined)
  assert.equal(repaired.record.target, undefined)
  assert.equal(repaired.appliedCommandId, 'handoff')
  put('product-remote-environment', target.id, pairing)
  const historyId = `${JSON.stringify(['assignment-history', ticketId])}:${assignment.id}`
  assert.equal((await tx.get('assignment-history', historyId)).state, 'ended')
  put('assignment-history', historyId, assignment)
  assert.equal((await read()).phase, 'unconfirmed')
})

test('switch transaction refuses late changes before retiring the original Worker or scheduling a relay', async () => {
  for (const change of ['copy', 'intent', 'pause', 'direction', 'pairing', 'device', 'authorization', 'stop']) {
    const { tx, put, runtime, request, ticket, copy, pairing, queue, assignment } = fixture()
    const execution = runtime()
    const record = await execution.requestEnvironmentHandoff({ ...request, targetPairedAt: pairing.pairedAt,
      async revalidate(active) {
        assert.equal(active.copyId, copy.id)
        if (change === 'copy') put('handoff-copy', copyKey, { ...copy, id: 'other' })
        if (change === 'intent') await tx.remove('intent', ticketId)
        if (change === 'pause') put('execution-pause', 'active', { all: 1 })
        if (change === 'direction') put('ticket', ticketId, { ...ticket, directionVersion: 3 })
        if (change === 'stop') put('ticket', ticketId, { ...ticket, constraint: { kind: 'stopped' } })
        if (change === 'pairing') put('product-remote-environment', target.id, { ...pairing, pairedAt: 2 })
        if (change === 'device') return { copy, target: { ...target, deviceIncarnation: 'replacement' }, blockers: [] }
        return { copy, target, blockers: [] }
      },
      async authorize(transaction, active) {
        assert.equal(transaction, tx)
        assert.equal(active.state, 'switching')
        if (change === 'authorization') throw new Error('revoked')
      } })
    assert.equal(record.state, 'blocked', change)
    assert.deepEqual(await tx.get('assignment', ticketId), assignment, change)
    assert.equal(queue.length, 0, change)
    assert.deepEqual(await execution.requestEnvironmentHandoff(request), record)
  }
})

test('a delayed handoff relay must match its generation, project grant, directory, actor and exact pairing', async () => {
  const { tx, put, engine, command, trigger, pairing, queue, turns, detail } = engineFixture()
  const workspace = { instanceId, workspaceId: 'workspace-one', projectId: 'project-one', environmentId: source.id,
    directory: source.root, environment: source, target: 'local-only' }
  put('trigger', trigger.id, { ...trigger, workspace })
  const request = { ...await command('handoff'), targetEnvironmentId: target.id, reason: 'Move' }
  const record = await engine.requestMainHandoff(request)
  assert.equal(record.state, 'completed')
  const next = await tx.get('assignment', ticketId)
  const relay = engine.execution.handlers().relay
  for (const change of [{ generation: 'other' }, { environmentHandoffId: 'other' }, { expectedPairedAt: 3 },
    { environment: { ...target, root: 'D:\\other' } }]) {
    put('assignment', ticketId, { ...next, ...change })
    await relay.execute(queue[0])
  }
  put('assignment', ticketId, next)
  await tx.remove('product-directory', source.id)
  await assert.rejects(relay.execute(queue[0]), { code: 'ENVIRONMENT_DENIED' })
  assert.equal((await detail()).migration.record.source, undefined)
  put('product-directory', source.id, source)
  for (const change of [{ allowedActorIds: ['other'] }, { deviceIncarnation: 'replacement' }, { root: 'D:\\other' }]) {
    put('product-remote-environment', target.id, { ...pairing, state: { ...pairing.state, ...change } })
    await assert.rejects(relay.execute(queue[0]), { code: 'ENVIRONMENT_DENIED' })
  }
  put('product-remote-environment', target.id, { ...pairing, pairedAt: 2 })
  await assert.rejects(relay.execute(queue[0]), { code: 'ENVIRONMENT_CHANGED' })
  assert.equal(turns.length, 0)
  assert.equal((await engine.getEnvironmentHandoff(ticketId)).promptStartedAt, undefined)
  put('product-remote-environment', target.id, pairing)
  await relay.reconcile(queue[0])
  assert.equal(turns.length, 1)
  assert.equal(turns[0].cwd, target.root)
  put('product-remote-environment', target.id, { ...pairing, pairedAt: 2 })
  await assert.rejects(turns[0].revalidate(), { code: 'ENVIRONMENT_CHANGED' })
})

test('an existing command receipt cannot be replaced by a late handoff result', async () => {
  const { tx, put, request } = fixture()
  const prior = { fingerprint: 'different', record: { id: 'prior' } }
  put('work-command', request.command.key, prior)
  await assert.rejects(saveEnvironmentHandoffIn(tx, { ticketId, id: 'late', state: 'blocked', blockers: [], requestedAt: 7 },
    request.command), { code: 'IDENTITY_CONFLICT' })
  assert.deepEqual(await tx.get('work-command', request.command.key), prior)
  assert.equal(await tx.get('handoff-state', JSON.stringify(['handoff-state', ticketId])), undefined)
})

test('remote job settlement requires the original device identity and a matching operation receipt', async () => {
  const { read, access, tx, assignment } = fixture()
  const job = { id: 'job', ticketId, state: 'exited', environmentKind: 'remote', environmentId: target.id,
    assignmentId: 'earlier', generation: 'previous', command: 'review', remote: { rangeSettled: true } }
  access.jobs.listIn = async () => [job]
  const unsettled = await read()
  assert.equal(unsettled.operations[0].state, 'unknown')
  assert.equal(unsettled.targets[0].canHandoff, false)
  job.remote = { ...job.remote, deviceId: 'device', deviceIncarnation: 'first', actorId }
  assert.equal((await read()).targets[0].canHandoff, true)
  job.remote.actorId = 'other'
  assert.equal((await read()).targets[0].canHandoff, false)
  job.remote.actorId = actorId
  await recordRemoteOperationIn(tx, job)
  assert.equal((await read()).targets[0].canHandoff, true)
  job.state = 'cancelled'
  assert.equal((await read()).targets[0].canHandoff, false)
  job.state = 'exited'
  job.remote.deviceIncarnation = 'replacement'
  assert.equal((await read()).targets[0].canHandoff, false)
  job.remote.deviceIncarnation = 'first'
  job.remote.ownerId = 'different-owner'
  assert.equal((await read()).targets[0].canHandoff, false)
  job.remote.ownerId = actorId
  job.assignmentId = assignment.id
  job.generation = assignment.generation
  assert.equal((await read()).targets[0].canHandoff, false)
})

test('an interrupted flush is reconciled against the original target and honors a later human stop', async () => {
  for (const scenario of ['offline', 'stop', 'reconnect']) {
    const { tx, read, runtime, request, put, ticket, queue, assignment, copy } = fixture()
    const record = { ...request, instanceId, id: 'interrupted', state: 'flushing', requestedAt: 5, blockers: [],
      sourceAssignmentId: assignment.id, sourceGeneration: assignment.generation, copyId: copy.id,
      steps: [{ name: 'requested', state: 'completed', at: 5 }] }
    await saveEnvironmentHandoffIn(tx, record)
    assert.equal((await read()).phase, 'flushing')
    if (scenario === 'stop') put('ticket', ticketId, { ...ticket, constraint: { kind: 'stopped' } })
    const execution = runtime()
    const [active] = await execution.activeEnvironmentHandoffs()
    await execution.recoverEnvironmentHandoff(active, async () => ({ target, copy,
      blockers: scenario === 'offline' ? [{ code: 'DEVICE_OFFLINE', message: 'Offline' }] : [] }), () => {})
    const result = await read()
    assert.equal(result.record.id, record.id)
    assert.equal(result.record.target.id, target.id)
    assert.ok(result.record.steps.some(step => step.name === 'recovered'))
    assert.equal(result.current.id, scenario === 'reconnect' ? target.id : source.id)
    assert.equal(result.phase, scenario === 'reconnect' ? 'switched' : 'blocked')
    assert.equal(result.authority, scenario === 'stop' ? 'stopped' : 'assigned')
    assert.equal(queue.length, scenario === 'reconnect' ? 1 : 0)
  }
})
