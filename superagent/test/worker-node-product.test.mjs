import assert from 'node:assert/strict'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createProductHost } from '../dist/index.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'
import { openWorkerDevice } from './fixtures/worker-node-device.mjs'
import { breakableProxy } from './fixtures/breakable-proxy.mjs'

const instanceId = 'private'
const actorId = 'owner'

async function mount(t) {
  const directory = await mkdtemp(join(tmpdir(), 'cc-worker-nodes-'))
  const workspaceRoot = join(directory, 'workspace')
  await mkdir(workspaceRoot)
  await mkdir(join(directory, 'data'))
  const hostWorkerCalls = []
  const mainResults = []
  const native = await nativeContext(join(directory, 'host-sessions'), function* (request) {
    if (request.model === 'router') return yield* routerResponse(request)
    if (request.model === 'main') {
      if (!completedToolCount(request)) {
        const goal = lastUserText(request).includes('Require an unavailable Worker endpoint.')
          ? 'Require an unavailable Worker endpoint.' : 'Read input.txt, save worker result in output.txt and check it.'
        yield* toolResponse('delegate_work', { items: [{ goal, constraints: 'Use the registered Worker only.',
          acceptanceCriteria: 'Check the exact text of the saved file on that device.' }] })
      } else {
        mainResults.push(request.messages.filter(message => message.role === 'tool').at(-1)?.content)
        yield* textResponse('Delegated the device work.')
      }
      return
    }
    hostWorkerCalls.push(request.model)
    yield* textResponse('Unexpected local execution.')
  })
  await native.plugin(LocalCredentials, { path: join(directory, 'credentials.yaml'), watch: false })
  const config = { instanceId, actorId, databasePath: join(directory, 'data', 'host.sqlite'), workspaceRoot,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  let host = await createProductHost(native, config)
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId, ...payload })
  const restart = async () => { await host.close(); host = await createProductHost(native, config) }
  const devices = []
  const pair = async (environmentId, capacity) => {
    const peer = await openWorkerDevice(t, { directory, environmentId, instanceId, actorId, capacity })
    const proxy = await breakableProxy(peer.endpoint)
    t.after(() => proxy.close())
    const paired = await call('remote-environment-pair', { commandId: 'pair-' + environmentId, environmentId, label: 'Worker',
      endpoint: proxy.endpoint, pairingCode: peer.pairingCode, expectedDeviceId: peer.deviceId,
      expectedDeviceKey: peer.expectedDeviceKey, permissions: peer.permissions })
    const describe = async () => (await call('worker-node-list')).devices.find(row => row.environmentId === environmentId)
    assert.equal((await describe()).kind, 'tools-only')
    await peer.enable()
    const endpoint = (await describe()).worker.endpoint
    const register = () => call('worker-node-register', { commandId: 'register-' + environmentId, environmentId,
      expectedPairedAt: paired.pairedAt, endpoint, expectedRevision: 0 })
    const registration = await register()
    assert.deepEqual(await register(), registration)
    const device = { ...peer, proxy, endpoint, ...registration }
    devices.push(device)
    return device
  }
  const waitFor = async (goal, predicate) => {
    const deadline = Date.now() + integrationBudget(25_000)
    let work
    while (Date.now() < deadline) {
      work = (await call('history', { limit: 100 })).works?.find(row => row.brief.goal === goal)
      if (work && predicate(work)) return work
      if (work?.status === 'failed') break
      await sleep(60)
    }
    const nodes = (await call('worker-node-list')).nodes
    assert.fail(JSON.stringify({ status: work?.status, selection: work?.executionSelection?.reason, target: work?.brief.target,
      reason: work?.control?.intent?.reason, result: work?.outcome?.reason, registration: nodes.map(row => [row.status, row.reason,
        row.work.map(run => run.state)]), calls: devices.map(device => device.modelRequests.length), hostWorkerCalls,
      mainResults: mainResults.map(result => JSON.stringify(result)?.match(/[A-Z_]{5,}/gu)) }))
  }
  const done = () => t.after(async () => {
    await host.close()
    await native.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return { call, pair, waitFor, restart, hostWorkerCalls, workspaceRoot, done }
}

test('original Main delegates to a registered Linux Worker, accounts for its own requests and retains one report',
  { skip: process.platform !== 'linux', timeout: integrationBudget(95_000) }, async t => {
    const { call, pair, waitFor, restart, hostWorkerCalls, workspaceRoot, done } = await mount(t)
    const alpha = await pair('node-alpha', 1)
    const beta = await pair('node-beta', 2)
    done()
    const nodes = (await call('worker-node-list')).nodes
    assert.equal(nodes.length, 2)
    assert.ok(nodes.every(row => row.selectable && row.online))
    const control = (action, expectedRevision) => call('worker-node-control', { commandId: action + '-alpha',
      action, expectedRevision, nodeId: alpha.nodeId })
    await control('pause', 1)
    const text = 'Read input.txt, save worker result in output.txt and check it.'
    const workerNode = { candidates: [alpha.nodeId, beta.nodeId], endpoint: beta.endpoint }
    const submit = () => call('send', { commandId: 'device-work', text, target: 'remote-only', workerNode })
    await submit()
    await submit()
    const work = await waitFor(text, item => item.status === 'success')
    assert.equal(work.executionLocation.deviceId, beta.deviceId)
    assert.equal(work.executionLocation.root, beta.root)
    assert.equal(work.executionSelection.status, 'selected')
    assert.deepEqual(hostWorkerCalls, [])
    assert.equal(alpha.modelRequests.length, 0)
    assert.equal(beta.modelRequests.length, 5)
    assert.ok(beta.modelRequests.every(item => item.pid === beta.pid && item.model === 'worker'
      && !item.tools.includes('delegate_subagent') && !item.tools.includes('run_shell')))
    assert.equal(await readFile(join(beta.root, 'output.txt'), 'utf8'), 'worker result')
    await assert.rejects(access(join(workspaceRoot, 'output.txt')))
    await assert.rejects(access(join(alpha.root, 'output.txt')))
    const artifact = await call('artifact-read', { workItemId: work.brief.workItemId, path: 'output.txt' })
    assert.equal(artifact.text, 'worker result')
    assert.equal((await call('usage-breakdown')).roles.worker.totalTokens, 90)
    await restart()
    await submit()
    const restored = await waitFor(text, item => item.status === 'success')
    assert.equal(restored.receipt.ticketId, work.receipt.ticketId)
    assert.equal((await call('product-usage')).roles.worker.totalTokens, 90)
    assert.equal(beta.modelRequests.length, 5)
    assert.deepEqual(hostWorkerCalls, [])
    await control('resume', 2)
    const blocked = 'Require an unavailable Worker endpoint.'
    await call('send', { commandId: 'missing-route', text: blocked, target: 'remote-only', workerNode: { ...workerNode, endpoint: '0'.repeat(64) } })
    await waitFor(blocked, item => item.executionSelection?.status === 'waiting')
    assert.equal(alpha.modelRequests.length, 0)
    assert.equal(beta.modelRequests.length, 5)
    assert.deepEqual(hostWorkerCalls, [])
    t.diagnostic(JSON.stringify({ ticket: work.receipt.ticketId, node: beta.nodeId, pid: beta.pid, calls: 5, tokens: 90 }))
  })
