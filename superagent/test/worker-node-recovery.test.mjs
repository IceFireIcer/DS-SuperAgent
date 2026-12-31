import assert from 'node:assert/strict'
import { execFile, fork } from 'node:child_process'
import { once } from 'node:events'
import { access, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { promisify } from 'node:util'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { createProductHost } from '../dist/index.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { breakableProxy } from './fixtures/breakable-proxy.mjs'
import { openWorkerDevice } from './fixtures/worker-node-device.mjs'
import { completedToolCount } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'

const instanceId = 'personal'
const actorId = 'alice'
const goal = 'Read input.txt then write output.txt on the approved device and report the result.'
const worker = { provider: 'mock', model: 'worker' }
const router = { provider: 'mock', model: 'router' }
const main = { provider: 'mock', model: 'main' }

async function until(check, label) {
  const deadline = Date.now() + integrationBudget(20_000)
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await sleep(50)
  }
  assert.fail('The original node run did not reach ' + label)
}

async function openHost(directory, hostId) {
  const native = await nativeContext(join(directory, 'sessions'), function* (request) {
    if (request.model === 'router') return yield* routerResponse(request)
    assert.equal(request.model, 'main', 'the owning Host must not run a local Worker')
    if (!completedToolCount(request)) {
      yield* toolResponse('delegate_work', { items: [{ goal, constraints: 'Use the paired node.',
        acceptanceCriteria: 'Verify the exact output file before reporting.' }] })
    } else yield* textResponse('Delegated.')
  })
  await native.plugin(LocalCredentials, { path: join(directory, 'credentials.yaml'), watch: false })
  const host = await createProductHost(native, { databasePath: join(directory, 'data', 'state.sqlite'),
    workspaceRoot: join(directory, 'workspace'), instanceId, actorId, hostId, leaseMs: 1200, worker, router, main })
  return { call: (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId, ...payload }),
    async close() { await host.close(); await native.fiber.dispose() } }
}

async function register(call, peer) {
  const paired = await call('remote-environment-pair', { commandId: 'pair-' + peer.environmentId, label: 'Linux', environmentId: peer.environmentId,
    endpoint: peer.endpoint, pairingCode: peer.pairingCode, expectedDeviceKey: peer.expectedDeviceKey,
    expectedDeviceId: peer.deviceId, permissions: peer.permissions })
  await peer.enable()
  const endpoint = (await call('worker-node-list')).devices.find(row => row.environmentId === peer.environmentId).worker.endpoint
  const { nodeId } = await call('worker-node-register', { environmentId: peer.environmentId,
    expectedRevision: 0, endpoint, commandId: 'register-' + peer.environmentId, expectedPairedAt: paired.pairedAt })
  return { nodeId, endpoint }
}

function submit(call, workerNode) {
  return call('send', { commandId: 'one-delegation', text: goal, target: 'remote-only', workerNode })
}

async function fixture(t, gate) {
  const directory = await mkdtemp(join(tmpdir(), 'node-reconnect-'))
  await mkdir(join(directory, 'workspace'))
  await mkdir(join(directory, 'data'))
  const peer = await openWorkerDevice(t, { directory, instanceId, actorId, environmentId: 'node', observe: true, gate })
  const proxy = await breakableProxy(peer.endpoint)
  t.after(async () => { await proxy.close(); await rm(directory, { recursive: true, force: true }) })
  return { directory, peer, proxy }
}

const card = async call => (await call('history', { limit: 100 })).works.find(row => row.brief.goal === goal)
const node = async call => (await call('worker-node-list')).nodes[0]

async function finished(t, call, peer, original) {
  const result = await until(async () => {
    const work = await card(call)
    return work?.status === 'success' && work
  }, 'delivery to Main')
  const inventory = await node(call)
  assert.equal(inventory.work.length, 0)
  const receipt = inventory.history.find(entry => entry.runId === original.runId)
  assert.equal(receipt.state, 'completed')
  assert.equal(receipt.ticketId, result.receipt.ticketId)
  assert.equal(receipt.assignmentId, result.control.assignment.id)
  assert.equal(receipt.generation, result.control.assignment.generation)
  assert.equal(receipt.physicalSessionId, original.physicalSessionId)
  assert.equal(receipt.pid, peer.pid)
  assert.equal(receipt.endedAt, peer.snapshots.find(entry => entry.state === 'completed').endedAt)
  assert.ok(receipt.lastContact >= receipt.endedAt)
  assert.equal(peer.snapshots.filter(entry => entry.operation === 'start').length, 1)
  assert.ok(peer.snapshots.every(entry => entry.runId === original.runId && entry.generation === original.generation))
  assert.equal(peer.modelRequests.length, 5)
  assert.equal(peer.toolRequests.filter(entry => entry.name === 'write_file').length, 1)
  assert.equal(peer.toolRequests.filter(entry => entry.name === 'report_ready').length, 1)
  assert.equal((await call('usage-breakdown')).roles.worker.totalTokens, 90)
  assert.equal(await readFile(join(peer.root, 'output.txt'), 'utf8'), 'worker result')
  t.diagnostic(JSON.stringify({ runId: receipt.runId, ticketId: receipt.ticketId, generation: receipt.generation,
    pid: receipt.pid, session: receipt.physicalSessionId, start: receipt.startedAt, end: receipt.endedAt, calls: 5, tokens: 90 }))
}

async function outages(t) {
  const { directory, peer, proxy } = await fixture(t, 'after-write')
  const host = await openHost(directory, 'original')
  t.after(() => host.close())
  const { call } = host
  const cuts = new Set()
  peer.onSnapshot = entry => {
    const boundary = entry.operation === 'start' ? 'start' : entry.tool === 'read_file' ? 'read' : entry.state === 'completed' ? 'completed' : undefined
    if (!boundary || cuts.has(boundary)) return
    cuts.add(boundary)
    proxy.state.dropNextResponse = true
  }
  await submit(call, await register(call, { ...peer, endpoint: proxy.endpoint }))
  await until(() => peer.gates.length, 'the model request after the write')
  const file = join(peer.root, 'output.txt')
  const before = await stat(file, { bigint: true })
  const started = peer.snapshots[0]
  proxy.state.blocked = true
  peer.release()
  try {
    const interrupted = await until(async () => {
      const work = (await node(call)).work[0]
      return work?.state === 'unknown' && work
    }, 'an unconfirmed run while offline')
    assert.equal(interrupted.runId, started.runId)
    assert.equal(interrupted.pid, peer.pid)
    assert.ok(interrupted.lastContact > 0)
    assert.equal(interrupted.physicalSessionId, started.physicalSessionId)
    assert.ok(interrupted.failure)
    assert.equal((await card(call)).control.permissions.canRetry, false)
    await sleep(1400)
    assert.equal(peer.modelRequests.length, 3)
  } finally { proxy.state.blocked = false }
  await finished(t, call, peer, started)
  assert.deepEqual([...cuts], ['start', 'read', 'completed'])
  assert.equal((await stat(file, { bigint: true })).mtimeNs, before.mtimeNs)
}

function interruptibleHost(t, directory) {
  const original = fork(new URL(import.meta.url), ['node-host', directory], {
    execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const exit = once(original, 'exit')
  t.after(async () => {
    if (original.connected) original.kill('SIGKILL')
    await exit
  })
  return { original, exit }
}

async function takeover(t, stop) {
  const { directory, peer, proxy } = await fixture(t, stop ? 'before-write' : 'after-write')
  const setup = await openHost(directory, 'setup')
  const selection = await register(setup.call, { ...peer, endpoint: proxy.endpoint })
  await setup.close()
  // The old and replacement Hosts use the same isolated profile and stable node identities.
  const { original, exit } = interruptibleHost(t, directory)
  original.send({ selection })
  await until(() => peer.gates.length, 'an in-flight Worker in the first Host')
  const first = peer.snapshots[0]
  const file = join(peer.root, 'output.txt')
  proxy.state.blocked = true
  original.kill('SIGKILL')
  await exit
  const originalWrite = await stat(file, { bigint: true }).catch(() => undefined)
  assert.equal(!!originalWrite, !stop)
  await sleep(1400)
  const replacement = await openHost(directory, 'replacement')
  t.after(() => replacement.close())
  const { call } = replacement
  const old = await card(call)
  assert.equal(old.control.assignment.generation, first.generation)
  const target = { ticketId: old.receipt.ticketId, workItemId: old.brief.workItemId }
  const resume = commandId => call('work-resume', { ...target, commandId, expectedGeneration: first.generation })
  if (!stop) {
    peer.release()
    proxy.state.blocked = false
    await finished(t, call, peer, first)
    assert.ok(peer.snapshots.some(entry => entry.operation === 'poll' && BigInt(entry.hostEpoch) > BigInt(first.hostEpoch)))
    assert.equal((await stat(file, { bigint: true })).mtimeNs, originalWrite.mtimeNs)
    return
  }
  const stopRequest = { ...target, commandId: 'offline-stop', reason: 'Stop the disconnected Worker.',
    expectedGeneration: first.generation, expectedTicketVersion: old.control.ticketVersion }
  await call('work-stop', stopRequest)
  const pending = await card(call)
  assert.equal(pending.control.stop.pendingDeviceConfirmation, true)
  assert.equal(pending.control.permissions.canResume, false)
  await assert.rejects(resume('resume-early'), { code: 'STOPPING' })
  assert.equal(peer.snapshots.filter(entry => entry.operation === 'start').length, 1)
  proxy.state.blocked = false
  await until(async () => {
    await call('work-reconcile-stop', { ...target, commandId: 'check-' + Date.now() })
    return (await card(call)).control.stop.cancellationConfirmedAt
  }, 'the old device cancellation receipt')
  peer.release()
  await assert.rejects(access(file), { code: 'ENOENT' })
  const previous = (await node(call)).history.find(entry => entry.runId === first.runId)
  assert.equal(previous.state, 'stopped')
  assert.equal(previous.generation, first.generation)
  assert.equal(previous.physicalSessionId, first.physicalSessionId)
  const attempts = await Promise.allSettled([resume('resume-current'), resume('resume-other')])
  assert.equal(attempts.filter(row => row.status === 'fulfilled').length, 1)
  const result = await until(async () => {
    const work = await card(call)
    return work?.status === 'success' && work
  }, 'a successful successor')
  assert.equal(result.receipt.ticketId, target.ticketId)
  const history = (await node(call)).history
  assert.equal(history.length, 2)
  const next = history.find(row => row.state === 'completed')
  assert.equal(next.assignmentId, result.control.assignment.id)
  assert.notEqual(next.generation, previous.generation)
  assert.notEqual(next.physicalSessionId, previous.physicalSessionId)
  assert.ok(next.startedAt >= previous.endedAt)
  assert.equal(peer.toolRequests.filter(entry => entry.name === 'write_file').length, 1)
  assert.equal(peer.snapshots.filter(entry => entry.operation === 'start').length, 2)
  assert.equal(await readFile(file, 'utf8'), 'worker result')
  const usage = (await call('product-usage')).roles.worker
  assert.equal(usage.totalTokens, 108)
  t.diagnostic(JSON.stringify({ ticket: target.ticketId, pid: peer.pid, original: previous.runId, stopped: previous.endedAt,
    successor: next.runId, started: next.startedAt, measured: usage.totalTokens, calls: usage.calls }))
}

async function retire(t, revoke) {
  const { directory, peer, proxy } = await fixture(t, 'before-write')
  const host = await openHost(directory, 'retiring')
  t.after(() => host.close())
  const { call } = host
  const selection = await register(call, { ...peer, endpoint: proxy.endpoint })
  await submit(call, selection)
  await until(() => peer.gates.length, 'the first read before removing the Worker')
  const first = peer.snapshots[0]
  const endpoint = revoke ? 'remote-environment-revoke' : 'worker-node-control'
  const payload = revoke ? { commandId: 'revoke', environmentId: peer.environmentId }
    : { commandId: 'remove', nodeId: selection.nodeId, action: 'remove', expectedRevision: 1 }
  proxy.state.blocked = true
  const response = await call(endpoint, payload)
  const pending = await until(async () => {
    const work = await card(call)
    return work?.control.stop?.pendingDeviceConfirmation && work
  }, 'the unconfirmed stop for a retired node')
  assert.equal(pending.control.permissions.canResume, false)
  const inventory = await node(call)
  assert.equal(inventory.status, revoke ? 'revoked' : 'removed')
  assert.equal(inventory.selectable, false)
  assert.equal(inventory.work[0].runId, first.runId)
  assert.equal(inventory.work[0].generation, first.generation)
  proxy.state.blocked = false
  assert.deepEqual(await call(endpoint, payload), response)
  const target = { ticketId: pending.control.ticketId, workItemId: pending.control.workItemId }
  if (revoke) {
    assert.equal(response.deviceConfirmed, false)
    const after = await node(call)
    assert.equal(after.selectable, false)
    assert.equal(after.work[0].runId, first.runId)
    assert.equal(after.work[0].endedAt, undefined)
  } else {
    await until(async () => {
      await call('work-reconcile-stop', { ...target, commandId: 'retirement-' + Date.now() })
      return (await card(call)).control.stop.cancellationConfirmedAt
    }, 'a stopped receipt using only the original pairing')
    const after = await node(call)
    assert.equal(after.work.length, 0)
    assert.equal(after.history[0].runId, first.runId)
    assert.equal(after.history[0].state, 'stopped')
    assert.equal(after.history[0].physicalSessionId, first.physicalSessionId)
    assert.equal(after.selectable, false)
    assert.equal((await card(call)).control.permissions.canResume, false)
    assert.equal((await call('product-usage')).roles.worker.totalTokens, 18)
  }
  assert.equal(peer.snapshots.filter(entry => entry.operation === 'start').length, 1)
  assert.equal(peer.modelRequests.length, 2)
  assert.equal(peer.toolRequests.filter(entry => entry.name === 'write_file').length, 0)
  await assert.rejects(access(join(peer.root, 'output.txt')), { code: 'ENOENT' })
}

async function baseline(root) {
  const when = '2025-01-01T00:00:00Z'
  const git = (...args) => promisify(execFile)('git', args, { cwd: root,
    env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } })
  await writeFile(join(root, 'input.txt'), 'same baseline on both devices')
  await git('init', '-q')
  await git('add', 'input.txt')
  await git('-c', 'user.name=Worker', '-c', 'user.email=worker@example.invalid', 'commit', '-qm', 'Common baseline')
  return (await git('rev-parse', 'HEAD')).stdout.trim()
}

async function moveWork(call, directory, { from, to, commit }) {
  const control = (action, expectedRevision) => call('worker-node-control', { commandId: action + '-target',
    action, nodeId: to.nodeId, expectedRevision })
  await control('pause', 1)
  await submit(call, { candidates: [from.nodeId, to.nodeId], endpoint: from.endpoint })
  const work = await until(async () => {
    const current = await card(call)
    return current?.status === 'failed' && current.control.assignment && current
  }, 'a completed source turn before handoff')
  const original = work.control.assignment
  assert.equal(work.executionLocation.id, 'source')
  const sourceFile = join(directory, 'source', 'output.txt')
  assert.equal(await readFile(sourceFile, 'utf8'), 'worker result')
  const before = await stat(sourceFile, { bigint: true })
  const address = { workItemId: work.control.workItemId, ticketId: work.control.ticketId, expectedGeneration: original.generation }
  const move = { ...address, targetEnvironmentId: 'target' }
  const prepared = await call('work-handoff-prepare', { ...move, commandId: 'prepare' })
  assert.equal(prepared.status, 'prepared', JSON.stringify(prepared.blockers))
  assert.equal(prepared.baseCommit, commit)
  assert.deepEqual(prepared.files.map(file => file.path), ['output.txt'])
  await copyFile(sourceFile, join(directory, 'target', 'output.txt'))
  const verified = await call('work-handoff-verify', { ...address, commandId: 'verify' })
  assert.equal(verified.status, 'verified', JSON.stringify(verified.blockers))
  const request = { ...move, commandId: 'migrate', reason: 'Continue from the verified work copy.' }
  const paused = await call('work-handoff', { ...request, commandId: 'paused-target' })
  assert.equal(paused.state, 'blocked')
  assert.ok(paused.blockers.some(item => item.code === 'target-ineligible'))
  const pausedNode = (await call('worker-node-list')).nodes.find(entry => entry.nodeId === to.nodeId)
  assert.equal(pausedNode.work.length + pausedNode.history.length, 0)
  await control('resume', 2)
  const moved = await call('work-handoff', request)
  assert.equal(moved.state, 'completed', JSON.stringify(moved.blockers))
  return { request, original, moved, modifiedAt: before.mtimeNs.toString() }
}

async function handoff(t) {
  const directory = await mkdtemp(join(tmpdir(), 'node-handoff-'))
  await mkdir(join(directory, 'workspace'))
  await mkdir(join(directory, 'data'))
  const device = environmentId => openWorkerDevice(t, { directory, instanceId, actorId, environmentId,
    observe: true, scenario: 'handoff-' + environmentId, gate: environmentId === 'target' ? 'after-write' : undefined })
  const source = await device('source')
  const target = await device('target')
  const commit = await baseline(source.root)
  assert.equal(await baseline(target.root), commit)
  const setup = await openHost(directory, 'setup')
  const from = await register(setup.call, source)
  const to = await register(setup.call, target)
  await setup.close()
  assert.equal(from.endpoint, to.endpoint)
  const { original: child, exit } = interruptibleHost(t, directory)
  const ready = once(child, 'message')
  child.send({ migration: { from, to, commit } })
  const progress = await Promise.race([ready, exit])
  assert.ok(progress[0]?.moved, 'The original Host must confirm the switch before interruption.')
  const { request, original, moved, modifiedAt } = progress[0]
  const first = source.snapshots.find(entry => entry.state === 'completed')
  assert.equal(original.generation, first.generation)
  await until(() => target.gates.length, 'the first write on the successor')
  const destination = join(target.root, 'final.txt')
  const written = await stat(destination, { bigint: true })
  child.kill('SIGKILL')
  await exit
  await sleep(1400)
  const replacement = await openHost(directory, 'adopting')
  t.after(async () => { await replacement.close(); await rm(directory, { recursive: true, force: true }) })
  const { call } = replacement
  assert.equal((await call('work-handoff', request)).id, moved.id)
  target.release()
  const result = await until(async () => {
    const current = await card(call)
    return current?.status === 'success' && current
  }, 'delivery on the original Main work card')
  assert.equal(result.receipt.ticketId, request.ticketId)
  assert.equal(result.executionLocation.id, target.environmentId)
  assert.equal(result.control.assignment.generation, moved.targetGeneration)
  assert.equal(result.control.assignment.sessionId, original.sessionId)
  assert.notEqual(moved.targetGeneration, original.generation)
  assert.equal(target.snapshots.filter(entry => entry.operation === 'start').length, 1)
  const successor = target.snapshots[0]
  assert.notEqual(successor.pid, first.pid)
  assert.notEqual(successor.physicalSessionId, first.physicalSessionId)
  assert.equal(successor.generation, moved.targetGeneration)
  assert.ok(successor.startedAt >= first.endedAt)
  assert.ok(source.snapshots.some(entry => entry.operation === 'poll' && entry.state === 'completed'))
  assert.equal(source.toolRequests.filter(entry => entry.name === 'write_file').length, 1)
  assert.equal(target.toolRequests.filter(entry => entry.name === 'write_file').length, 1)
  assert.equal(target.toolRequests.filter(entry => entry.name === 'report_ready').length, 1)
  assert.equal((await stat(join(source.root, 'output.txt'), { bigint: true })).mtimeNs, BigInt(modifiedAt))
  assert.equal((await stat(destination, { bigint: true })).mtimeNs, written.mtimeNs)
  assert.equal(await readFile(destination, 'utf8'), 'handoff result')
  assert.ok(target.snapshots.some(entry => entry.operation === 'poll' && BigInt(entry.hostEpoch) > BigInt(successor.hostEpoch)))
  await assert.rejects(access(join(source.root, 'final.txt')), { code: 'ENOENT' })
  const totalTokens = (await call('product-usage')).roles.worker.totalTokens
  assert.equal(totalTokens, 162)
  t.diagnostic(JSON.stringify({ ticket: request.ticketId, sourcePid: first.pid, sourceSession: first.physicalSessionId,
    ended: first.endedAt, targetPid: successor.pid, targetSession: successor.physicalSessionId, started: successor.startedAt,
    handoffId: moved.id, totalTokens }))
}

if (process.argv[2] === 'node-host' && process.send) {
  const command = once(process, 'message')
  const host = await openHost(process.argv[3], 'interrupted')
  const [{ selection, migration }] = await command
  if (migration) process.send(await moveWork(host.call, process.argv[3], migration))
  else await submit(host.call, selection)
} else {
  const options = { skip: process.platform !== 'linux', timeout: integrationBudget(80_000) }
  test('Main recovers four lost node responses using one physical Worker and the original write', options, outages)
  test('a replacement Host reclaims the original node relay during an outage and adopts its one write', options, t => takeover(t, false))
  test('an offline stop during Host takeover fences the old generation before one confirmed successor', options, t => takeover(t, true))
  test('removing a disconnected node only permits cancellation and accounting for the old run', options, t => retire(t, false))
  test('revoking an offline pairing keeps its run unresolved and blocks resumption', options, t => retire(t, true))
  test('a verified copy authorizes one physical successor through another Host takeover on the target node', options, handoff)
}
