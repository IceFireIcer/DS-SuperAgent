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

async function mount(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'cc-worker-nodes-'))
  const workspaceRoot = join(directory, 'workspace')
  await mkdir(workspaceRoot)
  await mkdir(join(directory, 'data'))
  const hostWorkerCalls = []
  const mainResults = []
  const notices = []
  const native = await nativeContext(join(directory, 'host-sessions'), function* (request) {
    if (request.model === 'router') return yield* routerResponse(request)
    if (request.model === 'main') {
      const input = lastUserText(request)
      if (input.startsWith('[Work update]')) {
        if (input.includes('"status":"success"')) notices.push(input)
        yield* textResponse('The original Main received the update.')
        return
      }
      if (!completedToolCount(request)) {
        if (options.items) {
          yield* toolResponse('delegate_work', { items: options.items })
          return
        }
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
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, endpoint === 'open' ? {} : { instanceId, ...payload })
  const restart = async () => { await host.close(); host = await createProductHost(native, config) }
  const devices = []
  const pair = async (environmentId, capacity, settings = {}) => {
    const peer = await openWorkerDevice(t, { directory, environmentId, instanceId, actorId, capacity, ...settings })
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
    const device = Object.assign(peer, { proxy, endpoint, ...registration })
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
    assert.fail(JSON.stringify({ goal, status: work?.status, selection: work?.executionSelection?.reason, target: work?.brief.target,
      assignment: work?.control?.assignment?.state, report: work?.progress?.report?.directionVersion, delivery: work?.followUps?.at(-1)?.status,
      requests: devices.map(device => device.toolRequests.map(row => row.name)),
      problems: devices.flatMap(device => device.modelRequests.flatMap(row => row.errors ?? [])),
      reason: work?.control?.intent?.reason, result: work?.outcome?.reason, registration: nodes.map(row => [row.status, row.reason,
        row.work.map(run => run.state)]), calls: devices.map(device => device.modelRequests.length), hostWorkerCalls,
      mainResults: mainResults.map(result => JSON.stringify(result)?.match(/[A-Z_]{5,}/gu)) }))
  }
  const done = () => t.after(async () => {
    await host.close()
    await native.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return { call, pair, waitFor, restart, hostWorkerCalls, workspaceRoot, done, notices }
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


async function waitUntil(check, label) {
  const deadline = Date.now() + integrationBudget(30_000)
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await sleep(45)
  }
  assert.fail(label)
}

const item = goal => ({ goal, constraints: 'Keep only the selected device and original Main.',
  acceptanceCriteria: 'Read the written file and report its current value.' })

function workAddress(work) {
  return { workItemId: work.brief.workItemId, ticketId: work.receipt.ticketId,
    expectedTicketVersion: work.control.ticketVersion, expectedGeneration: work.control.assignment.generation }
}

test('the original Main appends to the running node and receives the revised report once',
  { skip: process.platform !== 'linux', timeout: integrationBudget(150_000) }, async t => {
    const goal = 'CC correct this node work'
    const { call, pair, waitFor, notices, hostWorkerCalls, done } = await mount(t, { items: [item(goal)] })
    const peer = await pair('interactive-node', 2, { scenario: 'interaction', gate: 'first-model', observe: true })
    done()
    await call('send', { commandId: 'corrected-work', text: goal, target: 'remote-only',
      workerNode: { endpoint: peer.endpoint, nodeId: peer.nodeId } })
    await waitUntil(() => peer.gates.length, 'The node did not reach its first model request.')
    const before = await waitFor(goal, work => work.control?.assignment?.state === 'running')
    assert.equal(peer.modelRequests[0].texts.some(text => text.includes('CC corrected input')), false)
    const follow = { ...workAddress(before), conversationId: 'main', commandId: 'correct-this', text: 'CC corrected input' }
    const received = await call('work-follow-up', follow)
    assert.deepEqual(await call('work-follow-up', follow), received)
    assert.equal(received.directionVersion, 2)
    peer.release()
    const result = await waitFor(goal, work => work.status === 'success' && work.progress?.report?.directionVersion === 2
      && work.followUps?.some(row => row.inputId === received.inputId && row.delivery?.outcome === 'ready'))
    assert.equal(await readFile(join(peer.root, 'correction.txt'), 'utf8'), 'corrected result')
    assert.equal(result.control.assignment.generation, before.control.assignment.generation)
    assert.equal(result.progress.report.directionVersion, 2)
    assert.equal(peer.modelRequests[1].texts.includes('CC corrected input'), true)
    const consumed = result.followUps.find(row => row.inputId === received.inputId)
    assert.equal(consumed.delivery.reportId, result.progress.report.id)
    assert.equal(consumed.delivery.firstRequest.mode, 'same-turn')
    assert.equal(consumed.delivery.firstRequest.generation, before.control.assignment.generation)
    assert.equal(consumed.delivery.outcome, 'ready')
    assert.equal(peer.toolRequests.filter(row => row.name === 'report_ready').length, 2)
    await waitUntil(() => notices.length === 1, 'The correction did not reach its original Main exactly once.')
    const { mainId } = await call('open')
    const other = await call('main-conversation-create')
    const otherHistory = await call('history', { conversationId: other.conversationId })
    assert.equal(otherHistory.works.length, 0)
    await assert.rejects(call('work-follow-up', { ...follow, commandId: 'wrong-main', conversationId: other.conversationId }), { code: 'TICKET_VERSION_CONFLICT' })

    t.diagnostic(JSON.stringify({ mainId, corrected: result.receipt.ticketId, node: peer.pid,
      report: consumed.delivery.reportId, generation: consumed.delivery.firstRequest.generation, delivered: notices.length }))
    assert.deepEqual(hostWorkerCalls, [])
  })

test('the original Main answers the precise question and the node reports only that answer',
  { skip: process.platform !== 'linux', timeout: integrationBudget(95_000) }, async t => {
    const questionGoal = 'CC ask edition'
    // A separately isolated Main proves that no previous work enters the answered node.
    const question = await mount(t, { items: [item(questionGoal)] })
    const questionPeer = await question.pair('question-node', 1, { scenario: 'interaction', observe: true })
    question.done()
    await question.call('send', { commandId: 'question-work', text: questionGoal, target: 'remote-only',
      workerNode: { endpoint: questionPeer.endpoint, nodeId: questionPeer.nodeId } })
    const waiting = await question.waitFor(questionGoal, work => work.control?.permissions.canAnswer && work.control.assignment.state === 'ended')
    const target = { ...workAddress(waiting), conversationId: 'main', attentionId: waiting.control.attention.id,
      attentionVersion: waiting.control.attention.version, expectedDirectionVersion: waiting.control.ticketVersion,
      commandId: 'answer-edition', text: 'Short' }
    delete target.expectedTicketVersion
    const answer = await question.call('work-answer', target)
    assert.equal((await question.call('work-answer', target)).input.id, answer.input.id)
    const answered = await question.waitFor(questionGoal, work => work.status === 'success')
    assert.equal(answered.receipt.ticketId, waiting.receipt.ticketId)
    assert.equal(await readFile(join(questionPeer.root, 'question.txt'), 'utf8'), 'approved Short')
    assert.ok(questionPeer.modelRequests.some(row => row.texts.includes('Short')))
    assert.ok(questionPeer.modelRequests.every(row => !row.texts.some(text => text.includes('CC corrected input'))))
    await waitUntil(() => question.notices.length === 1, 'The answered work did not return to its Main once.')

    t.diagnostic(JSON.stringify({ answered: answered.receipt.ticketId, input: answer.input.id,
      node: questionPeer.pid, delivered: question.notices.length }))
    assert.deepEqual(question.hostWorkerCalls, [])
  })

test('the original Main stops the selected active generation before its first write',
  { skip: process.platform !== 'linux', timeout: integrationBudget(95_000) }, async t => {
    const stopGoal = 'CC stopped work'
    const stopping = await mount(t, { items: [item(stopGoal)] })
    const stopPeer = await stopping.pair('stop-node', 1, { gate: 'first-model', scenario: 'interaction', observe: true })
    stopping.done()
    await stopping.call('send', { commandId: 'stop-work', text: stopGoal, target: 'remote-only',
      workerNode: { endpoint: stopPeer.endpoint, nodeId: stopPeer.nodeId } })
    await waitUntil(() => stopPeer.gates.length, 'The node did not reach the cancellable request.')
    const active = await stopping.waitFor(stopGoal, work => work.control?.assignment?.state === 'running')
    const stop = { ...workAddress(active), commandId: 'stop-current', reason: 'Stop this original work.' }
    await stopping.call('work-stop', stop)
    await stopping.call('work-stop', stop)
    const stopped = await stopping.waitFor(stopGoal, work => work.control?.stop?.cancellationConfirmedAt)
    assert.equal(stopped.control.stop.pendingDeviceConfirmation, false)
    assert.equal(stopped.control.assignment.state, 'ended')
    assert.ok(stopPeer.snapshots.some(row => row.state === 'stopped'))
    stopPeer.release()
    await sleep(100)
    assert.equal(stopPeer.toolRequests.length, 0)
    await assert.rejects(access(join(stopPeer.root, 'stopped.txt')))
    assert.equal(stopping.notices.length, 0)
    assert.deepEqual(stopping.hostWorkerCalls, [])
    t.diagnostic(JSON.stringify({ stopped: stopped.receipt.ticketId, node: stopPeer.pid,
      generation: active.control.assignment.generation, confirmed: stopped.control.stop.cancellationConfirmedAt }))
  })

test('the center delivers each independent node result once and releases one verified joint combination',
  { skip: process.platform !== 'linux', timeout: integrationBudget(180_000) }, async t => {
    const independentGoals = ['CC independent alpha', 'CC independent beta']
    const independent = await mount(t, { items: independentGoals.map(item) })
    const peer = await independent.pair('independent-node', 2, { scenario: 'interaction', observe: true })
    independent.done()
    const send = () => independent.call('send', { commandId: 'independent', text: 'CC independent branches', target: 'remote-only',
      workerNode: { endpoint: peer.endpoint, nodeId: peer.nodeId } })
    await send()
    await send()
    const results = await Promise.all(independentGoals.map(goal => independent.waitFor(goal, work => work.status === 'success')))
    await waitUntil(() => independent.notices.length === 2, 'Each independent node result must reach Main once.')
    assert.notEqual(results[0].receipt.ticketId, results[1].receipt.ticketId)
    assert.notEqual(results[0].control.assignment.id, results[1].control.assignment.id)
    assert.equal(await readFile(join(peer.root, 'alpha.txt'), 'utf8'), 'A1')
    assert.equal(await readFile(join(peer.root, 'beta.txt'), 'utf8'), 'B1')
    assert.equal(peer.toolRequests.filter(row => row.name === 'report_ready').length, 4)
    await independent.restart()
    await send()
    assert.equal(independent.notices.length, 2)

    const goals = ['CC joint alpha', 'CC joint beta', 'CC joint join']
    const items = goals.map((goal, position) => ({ ...item(goal), ref: ['alpha', 'beta', 'join'][position] }))
    const joint = await mount(t, { items })
    const worker = await joint.pair('joint-node', 3, { scenario: 'joint', observe: true })
    joint.done()
    const submit = () => joint.call('send', { commandId: 'joint', text: 'CC joint branches', target: 'remote-only',
      workerNode: { endpoint: worker.endpoint, nodeId: worker.nodeId },
      delivery: { kind: 'joint', memberRefs: ['alpha', 'beta'], joinRef: 'join' } })
    await submit()
    const cards = await Promise.all(goals.map(goal => joint.waitFor(goal, work => work.progress?.report && work.status === 'waiting')))
    assert.equal(joint.notices.length, 0)
    const { mainId } = await joint.call('open')
    const address = { conversationId: 'main', mainId, workBriefId: cards[0].brief.id }
    const { items: plan } = await joint.call('work-plan-read', { conversationId: 'main', workBriefId: address.workBriefId })
    const id = ref => plan.find(row => row.ref === ref).id
    const verify = commandId => joint.call('work-verify', { ...address, commandId, phase: 'written', kind: 'joint',
      itemIds: [id('alpha'), id('beta')], checks: [{ itemId: id('alpha'), kind: 'integration', command: 'integration' }] })
    const failed = await verify('first-combination')
    assert.equal(failed.passed, false)
    const release = record => joint.call('work-joint-release', { ...address, commandId: 'release-combination',
      verificationId: record.id, expectedVersion: record.evidenceVersion })
    await assert.rejects(release(failed), { code: 'VERIFICATION_REQUIRED' })
    assert.equal(joint.notices.length, 0)
    await joint.call('work-plan-propose', { ...address, commandId: 'change-alpha', expectedRevision: 1,
      reason: 'CC use A2', items: [{ workItemId: id('alpha'), dependencies: [], recheck: true }] })
    await waitUntil(async () => await readFile(join(worker.root, 'alpha.txt'), 'utf8') === 'A2', 'The revised node did not write A2.')
    await joint.waitFor(goals[0], work => work.progress?.report && work.control.ticketVersion === 2 && work.control.assignment.state === 'ended')
    const checked = await verify('current-combination')
    assert.equal(checked.passed, true)
    assert.equal(checked.replaced, failed.id)
    assert.notEqual(checked.evidenceVersion, failed.evidenceVersion)
    await assert.rejects(release(failed), { code: 'VERIFICATION_REQUIRED' })
    await release(checked)
    await release(checked)
    await waitUntil(() => joint.notices.length === 1, 'One approved combination must reach the original Main once.')
    const delivered = await joint.waitFor(goals[2], work => work.status === 'success'
      && work.progress?.deliveries?.some(receipt => receipt.state === 'sent'))
    assert.equal(delivered.receipt.ticketId, plan.find(row => row.ref === 'join').ticketId)
    assert.ok(joint.notices[0].includes(plan.find(row => row.ref === 'join').ticketId))
    assert.equal(joint.notices.some(text => text.includes(plan.find(row => row.ref === 'alpha').ticketId)), false)
    await joint.restart()
    await submit()
    assert.equal(joint.notices.length, 1)
    assert.equal(await readFile(join(worker.root, 'alpha.txt'), 'utf8'), 'A2')
    assert.equal(await readFile(join(worker.root, 'beta.txt'), 'utf8'), 'B1')
    assert.deepEqual([...independent.hostWorkerCalls, ...joint.hostWorkerCalls], [])
    t.diagnostic(JSON.stringify({ independent: results.map(work => work.receipt.ticketId),
      join: delivered.receipt.ticketId, node: worker.pid, delivered: joint.notices.length }))
  })
