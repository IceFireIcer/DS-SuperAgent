import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ HostLease }, { WorkerNodes, revokeWorkerNodesIn }, { CoreError }] = await reviewSources('host', 'worker-nodes', 'model')
const instanceId = 'private'
const actorId = 'owner'
const model = { provider: 'mock', model: 'worker' }
const endpoint = 'a'.repeat(64)
const projectId = 'project-one'
const pairedAt = 100

async function fixture(t) {
  let now = 100
  const raw = memoryStorage()
  const host = name => new HostLease(raw, instanceId, { hostId: name, leaseMs: 100, now: () => now })
  const original = host('one')
  await original.acquire()
  const storage = original.guard(raw)
  const tx = operation => raw.transaction(instanceId, operation)
  const peers = ['a', 'b', 'tools'].map(id => {
    const deviceId = 'device-' + id
    const deviceIncarnation = 'boot-' + id
    const pairingId = 'pairing-' + id
    const root = '/projects/' + id
    const permissions = ['read', 'write']
    const identity = { environmentId: id, instanceId, actorId, deviceId, deviceIncarnation, pairingId, root, rootFingerprint: 'f'.repeat(64) }
    const runtime = { version: 1, engine: 'dsh', platform: 'linux', model, endpoint, capacity: { active: id === 'b' ? 1 : 0, max: 2 } }
    const probe = { online: true, root, version: 'remote-v3', fingerprint: [deviceId, deviceIncarnation, 'pin-' + id].join(':'),
      capabilities: permissions, capacity: { active: 3, max: 64 } }
    return { kind: 'remote', deviceId, deviceIncarnation, identity, runtime, status: probe,
      config: { id, instanceId, allowedActorIds: [actorId], permissions, root },
      authorize(scope) { assert.deepEqual(scope, { instanceId, actorId }) },
      workerPairingMatches: key => key === pairingId,
      probe: async () => structuredClone(probe),
      describeWorker: async () => {
        if (id === 'tools') throw new CoreError('UNSUPPORTED_CAPABILITY', 'Tools only.')
        return { identity: structuredClone(identity), status: structuredClone(runtime) }
      },
      requestWorker: t.mock.fn(async (_operation, args) => ({ ...args, state: 'running' })),
    }
  })
  await tx(async store => {
    for (const peer of peers) {
      const { id, allowedActorIds, permissions, root } = peer.config
      const { deviceId, deviceIncarnation } = peer
      await store.insert('product-remote-environment', id, { label: 'Build', pairedAt, state: { version: 3, id, instanceId,
        allowedActorIds, permissions, root, deviceId, deviceIncarnation, pairingId: peer.identity.pairingId,
        deviceKeyFingerprint: 'pin-' + id, hostExchangePrivateReference: 'must-not-be-projected' } })
    }
    const [a] = peers
    await store.insert('workspace-registry', projectId, { id: projectId, environmentIds: ['a'], remoteLinks: [
      { id: 'a', root: a.config.root, deviceId: a.deviceId, deviceIncarnation: a.deviceIncarnation, pairedAt, kind: 'remote' },
    ] })
  })
  const nodes = new WorkerNodes(storage, instanceId, actorId, peers)
  const command = (name, args = {}) => nodes.dispatch('worker-node-' + name, { instanceId, ...args })
  const register = (environmentId, extra = {}) => command('register', { commandId: 'admit-' + environmentId,
    environmentId, expectedPairedAt: pairedAt, endpoint, expectedRevision: 0, ...extra })
  const control = (nodeId, action, expectedRevision) => command('control', { nodeId, commandId: action + '-' + nodeId, action, expectedRevision })
  const select = (extra = {}) => nodes.select({ actorId, endpoint, model, ...extra })
  return { peers, command, register, control, select, tx, nodes,
    async replaceHost() { now += 200; await host('two').acquire() } }
}

test('only explicit verified Worker runtimes are registered; co-named devices, load, grants and locks are independent', async t => {
  const f = await fixture(t)
  const [a, b] = f.peers
  const before = await f.command('list')
  assert.deepEqual(before.devices.map(device => [device.label, device.kind]), [['Build', 'worker'], ['Build', 'worker'], ['Build', 'tools-only']])
  assert.equal((await f.select()).status, 'waiting')
  await assert.rejects(f.register('tools'), { code: 'UNSUPPORTED_CAPABILITY' })
  const [first, duplicate] = await Promise.all([f.register('a'), f.register('a')])
  assert.deepEqual(first, duplicate)
  const second = await f.register('b')
  assert.notEqual(first.nodeId, second.nodeId)
  await assert.rejects(f.register('b', { commandId: 'admit-a' }), { code: 'IDENTITY_CONFLICT' })
  const { nodes } = await f.command('list')
  assert.equal(nodes.length, 2)
  assert.doesNotMatch(JSON.stringify({ nodes, before }), /must-not-be-projected|pairingId|pairing-a|pairing-b/u)
  assert.equal((await f.select()).node.nodeId, first.nodeId)
  assert.equal((await f.select({ nodeId: second.nodeId })).node.nodeId, second.nodeId)
  assert.equal((await f.select({ candidates: [second.nodeId] })).node.environmentId, 'b')
  assert.equal((await f.select({ endpoint: 'wrong' })).status, 'waiting')
  assert.equal((await f.select({ requiredPermissions: ['command'] })).status, 'waiting')
  assert.equal((await f.select({ model: { ...model, model: 'another' } })).status, 'waiting')
  b.runtime.capacity.active = 2
  assert.equal((await f.select({ nodeId: second.nodeId })).status, 'waiting')
  a.status.capabilities = ['read']
  assert.equal((await f.select()).status, 'waiting')
  a.status.capabilities = ['read', 'write']
  a.runtime.version = 2
  assert.equal((await f.select()).status, 'waiting')
  a.runtime.version = 1
  a.runtime.endpoint = 'b'.repeat(64)
  assert.equal((await f.select()).status, 'waiting')
  a.runtime.endpoint = endpoint
  a.identity.rootFingerprint = '0'.repeat(64)
  assert.equal((await f.select()).status, 'waiting')
})

test('project-scoped registration and every request recheck the paired identity, current scope and Host epoch', async t => {
  const f = await fixture(t)
  const [a, b] = f.peers
  const unlinked = t.mock.method(b, 'probe')
  await assert.rejects(f.register('b', { projectId }), { code: 'ENVIRONMENT_CHANGED' })
  await f.register('a', { projectId })
  const list = await f.command('list', { projectId })
  assert.deepEqual(list.devices.map(device => device.environmentId), ['a'])
  assert.equal(unlinked.mock.callCount(), 0)
  const { node } = await f.select({ projectId })
  const run = { ...node, runId: 'turn', sessionId: 'worker', ticketId: 't', assignmentId: 'a', generation: 'g', hostEpoch: '1' }
  await f.nodes.request(node, 'poll', run)
  assert.equal(a.requestWorker.mock.callCount(), 1)
  assert.equal(a.requestWorker.mock.calls[0].arguments[1].nodeId, undefined)
  await assert.rejects(f.nodes.request(node, 'poll', { ...run, generation: 'stale', actorId: 'other' }), { code: 'ENVIRONMENT_CHANGED' })
  await f.tx(async tx => {
    const project = await tx.get('workspace-registry', projectId)
    await tx.replace('workspace-registry', projectId, { ...project, environmentIds: [] })
  })
  assert.equal((await f.command('list', { projectId })).nodes.length, 0)
  await assert.rejects(f.nodes.request(node, 'poll', run), { code: 'ENVIRONMENT_CHANGED' })
  assert.equal(a.requestWorker.mock.callCount(), 1)
  a.probe = async () => { await f.replaceHost(); return a.status }
  await assert.rejects(f.command('list'), { code: 'HOST_LEASED' })
  await assert.rejects(f.control(node.nodeId, 'pause', 1), { code: 'HOST_LEASED' })
})

test('pause admits only existing work; removal and device revocation preserve unsettled runs without reauthorizing', async t => {
  const f = await fixture(t)
  const { nodeId } = await f.register('a')
  const { node } = await f.select()
  await f.tx(async tx => {
    await tx.insert('worker-node-run', 'run', { nodeId, runId: 'run', state: 'unknown', ticketId: 'ticket',
      sessionId: 'worker', assignmentId: 'a', generation: 'g', startedAt: 10 })
    await tx.insert('ticket', 'ticket', { triggerId: 'origin' })
    await tx.insert('trigger', 'origin', { instanceId, source: { sourceInstanceId: 'product-desktop', actorId } })
  })
  await f.control(nodeId, 'pause', 1)
  await f.tx(tx => f.nodes.assertCurrentIn(tx, node, true))
  assert.equal((await f.select()).status, 'waiting')
  await assert.rejects(f.control(nodeId, 'resume', 1), { code: 'CONFIG_REVISION_CONFLICT' })
  await f.control(nodeId, 'resume', 2)
  assert.equal((await f.select()).node.nodeId, nodeId)
  await f.control(nodeId, 'remove', 3)
  await assert.rejects(f.tx(tx => f.nodes.assertCurrentIn(tx, node, true)), { code: 'ENVIRONMENT_DENIED' })
  assert.equal((await f.register('a')).revision, 1)
  assert.equal((await f.select()).status, 'waiting')
  await f.tx(async tx => {
    await revokeWorkerNodesIn(tx, 'a', pairedAt)
    await tx.remove('product-remote-environment', 'a')
  })
  const [record] = (await f.command('list')).nodes
  assert.equal(record.status, 'revoked')
  assert.equal(record.work[0].state, 'unknown')
  assert.equal(record.selectable, false)
})

test('an obsolete connection cannot finish an in-flight registration after the saved pairing changes', async t => {
  const f = await fixture(t)
  const [a] = f.peers
  const describe = a.describeWorker
  a.describeWorker = async () => {
    await f.tx(async tx => {
      const current = await tx.get('product-remote-environment', 'a')
      await tx.replace('product-remote-environment', 'a', { ...current, pairedAt: pairedAt + 1,
        state: { ...current.state, pairingId: 'replacement' } })
    })
    return describe()
  }
  await assert.rejects(f.register('a'), { code: 'ENVIRONMENT_CHANGED' })
  assert.equal((await f.command('list')).nodes.length, 0)
})
