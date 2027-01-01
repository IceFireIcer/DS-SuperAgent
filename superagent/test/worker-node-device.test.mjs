import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { RemoteEnvironment, WorkerNodes } from '../dist/index.js'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { openWorkerDevice } from './fixtures/worker-node-device.mjs'
import { breakableProxy } from './fixtures/breakable-proxy.mjs'
import { integrationBudget } from './integration-budget.mjs'

const instanceId = 'paired'
const actorId = 'owner'
const model = { provider: 'mock', model: 'worker' }
const string = { type: 'string', required: true }
const tools = [
  { name: 'read_file', description: 'Read one file.', parameters: { path: string } },
  { name: 'write_file', description: 'Write one file.', parameters: { path: string, text: string } },
  { name: 'report_ready', description: 'Submit a checked artifact.', parameters: { result: string, evidence: string, artifacts: string } },
]

async function pairDevice(t, storage, peer) {
  const proxy = await breakableProxy(peer.endpoint)
  t.after(() => proxy.close())
  const environment = await RemoteEnvironment.pair({ instanceId, id: peer.environmentId, allowedActorIds: [actorId],
    endpoint: proxy.endpoint, expectedDeviceId: peer.deviceId, expectedDeviceKey: peer.expectedDeviceKey,
    pairingCode: peer.pairingCode, permissions: peer.permissions })
  t.after(() => environment.close())
  const pairedAt = Date.now()
  await storage.transaction(instanceId, tx => tx.insert('product-remote-environment', peer.environmentId, {
    label: 'Linux', pairedAt, state: environment.persistedSnapshot('isolated-reference'),
  }))
  return { peer, environment, proxy, pairedAt }
}

async function exercise({ peer, environment, proxy }, cut) {
  const actor = { instanceId, actorId }
  const bound = await environment.prepare(actor)
  const { identity, status } = await environment.describeWorker(actor)
  const run = { ...identity, runId: 'run-' + peer.environmentId, ticketId: 'work-' + peer.environmentId,
    assignmentId: 'assigned-' + peer.environmentId, generation: 'first', hostEpoch: '1', sessionId: 'worker-' + peer.environmentId }
  const start = { ...run, text: 'Read input.txt and save output.txt', endpoint: status.endpoint,
    profile: { name: 'Worker', instructions: '', skills: [], model, modelSource: 'custom' }, tools }
  const send = (operation, payload = run) => environment.requestWorker(operation, payload)
  const reconnect = async () => {
    proxy.state.blocked = true
    try { await assert.rejects(send('poll'), { code: 'DEVICE_UNAVAILABLE' }) }
    finally { proxy.state.blocked = false }
    return send('poll')
  }
  // The device has accepted the request, but the Host loses the response before seeing it.
  if (cut) {
    proxy.state.dropNextResponse = true
    await assert.rejects(send('start', start), { code: 'DEVICE_UNAVAILABLE' })
  }
  const initial = cut ? await send('poll') : await send('start', start)
  assert.equal(initial.pid, peer.pid)
  assert.notEqual(initial.pid, process.pid)
  assert.match(initial.physicalSessionId, /^node-worker-[a-f0-9]{64}$/u)
  const duplicate = await send('start', start)
  assert.equal(duplicate.startedAt, initial.startedAt)
  assert.equal(duplicate.physicalSessionId, initial.physicalSessionId)
  await assert.rejects(send('poll', { ...run, generation: 'older' }))
  let snapshot = duplicate
  const reports = []
  const settled = new Map()
  const admitted = new Set()
  const seen = new Set()
  let writes = 0
  const deadline = Date.now() + integrationBudget(15_000)
  while (snapshot.state === 'running' && Date.now() < deadline) {
    const event = snapshot.event
    if (!event) { await sleep(10); snapshot = await send('poll'); continue }
    assert.equal(seen.has(event.id), false, 'a completed callback must not be requested twice')
    seen.add(event.id)
    let value
    if (event.kind === 'reserve') {
      assert.equal(event.request.model, model.model)
      value = event.request.requestId
      admitted.add(value)
    } else if (event.kind === 'before-model') {
      assert.ok(admitted.has(event.requestId))
    } else if (event.kind === 'settle') {
      assert.ok(admitted.has(event.requestId))
      assert.equal(settled.has(event.requestId), false)
      settled.set(event.requestId, event.usage?.totalTokens)
    } else if (event.kind === 'collect') value = []
    else if (event.kind === 'tool') {
      if (cut && event.name === 'read_file' && !writes) {
        const recovered = await reconnect()
        assert.equal(recovered.state, 'running')
        assert.equal(recovered.pid, peer.pid)
        assert.equal(recovered.event.id, event.id)
        assert.equal(recovered.physicalSessionId, initial.physicalSessionId)
      }
      if (event.name === 'report_ready') {
        assert.equal(event.args.artifacts, 'output.txt')
        const artifact = await bound.artifact(event.args.artifacts)
        assert.equal(artifact.bytes, Buffer.byteLength('worker result'))
        reports.push({ ...event.args, artifact })
        value = 'checked-report'
      } else {
        value = JSON.stringify(await bound.invoke(event.name, event.args))
        if (event.name === 'write_file') {
          writes++
          if (cut) assert.equal((await reconnect()).event.id, event.id)
        }
      }
    }
    snapshot = await send('reply', { ...run, eventId: event.id, ...(value === undefined ? {} : { value }) })
  }
  assert.equal(snapshot.state, 'completed', JSON.stringify(snapshot.error))
  assert.equal(snapshot.pid, peer.pid)
  assert.equal(snapshot.result.stepCount, 5)
  assert.equal(snapshot.physicalSessionId, initial.physicalSessionId)
  assert.equal(admitted.size, 5)
  assert.deepEqual([...settled.values()], [18, 18, 18, 18, 18])
  assert.equal(writes, 1)
  assert.equal(reports.length, 1)
  assert.equal(await readFile(join(peer.root, 'output.txt'), 'utf8'), 'worker result')
  const terminal = cut ? await reconnect() : await send('poll')
  assert.equal(terminal.state, 'completed')
  assert.equal(terminal.endedAt, snapshot.endedAt)
  assert.equal((await send('start', start)).endedAt, snapshot.endedAt)
  assert.equal(peer.modelRequests.length, 5)
  assert.ok(peer.modelRequests.every(call => call.pid === peer.pid && call.model === 'worker'))
  return { run, nodeSession: snapshot.physicalSessionId, pid: peer.pid, startedAt: snapshot.startedAt, endedAt: snapshot.endedAt,
    requests: peer.modelRequests.length, writes, reports: reports.length, usage: [...settled.values()].reduce((a, b) => a + b, 0) }
}

test('two Linux device processes run native Workers once, reconnect across four boundaries and retain their receipts',
  { skip: process.platform !== 'linux', timeout: integrationBudget(60_000) }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'ds-worker-nodes-'))
    const storage = memoryStorage()
    const peers = await Promise.all(['alpha', 'beta'].map((environmentId, i) =>
      openWorkerDevice(t, { directory, instanceId, actorId, environmentId, capacity: 1 + i })))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const connections = await Promise.all(peers.map(peer => pairDevice(t, storage, peer)))
    const nodes = new WorkerNodes(storage, instanceId, actorId, connections.map(item => item.environment))
    const list = () => nodes.dispatch('worker-node-list', { instanceId })
    assert.deepEqual((await list()).devices.map(device => device.kind), ['tools-only', 'tools-only'])
    await Promise.all(peers.map(peer => peer.enable()))
    const { devices } = await list()
    const endpoint = devices[0].worker.endpoint
    const registrations = await Promise.all(devices.map(({ environmentId, pairedAt }) => nodes.dispatch('worker-node-register', {
      instanceId, commandId: 'register-' + environmentId, environmentId, expectedRevision: 0, expectedPairedAt: pairedAt, endpoint,
    })))
    assert.notEqual(registrations[0].nodeId, registrations[1].nodeId)
    const locked = await nodes.select({ actorId, model, endpoint, nodeId: registrations[1].nodeId })
    assert.equal(locked.node.environmentId, peers[1].environmentId)
    assert.equal(locked.node.permissions.includes('command'), false)
    const first = await exercise(connections[0], true)
    await assert.rejects(access(join(peers[1].root, 'output.txt')), { code: 'ENOENT' })
    assert.equal(peers[1].modelRequests.length, 0)
    const second = await exercise(connections[1], false)
    assert.notEqual(first.nodeSession, second.nodeSession)
    assert.notEqual(first.pid, second.pid)
    for (const { run, ...evidence } of [first, second]) t.diagnostic(JSON.stringify({ device: run.deviceId, ...evidence }))
    await connections[0].environment.revoke()
    assert.equal((await nodes.select({ actorId, model, endpoint, nodeId: registrations[0].nodeId })).status, 'waiting')
    assert.equal((await nodes.select({ actorId, model, endpoint })).node.nodeId, registrations[1].nodeId)
  })
