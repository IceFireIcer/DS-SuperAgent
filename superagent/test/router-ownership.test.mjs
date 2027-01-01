import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

const instanceId = 'personal'
const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }

function respond(options) {
  const text = lastUserText(options)
  const calls = completedToolCount(options)
  if (options.model === 'router') return routerResponse(options)
  if (options.model === 'main') {
    if (text.startsWith('[Work update]')) {
      const update = JSON.parse(text.split('\n').at(-1))
      return textResponse(update.outcome ? `Main confirmed: ${update.outcome.summary}` : 'Work accepted.')
    }
    return calls ? textResponse('Delegated.') : toolResponse('delegate_work', {
      goal: text, constraints: 'Write only the requested note.', acceptanceCriteria: 'Read it back before reporting.',
    })
  }
  const [file] = text.match(/note-\w+\.txt/u)
  if (!calls) return toolResponse('write_file', { path: file, text: `Verified ${file}` })
  if (calls === 1) return toolResponse('read_file', { path: file })
  if (calls === 2) return toolResponse('report_ready', { result: `Verified ${file}`, evidence: `Read back ${file}.`, artifacts: file })
  return textResponse('Done.')
}

async function openEngine(directory, binding = source, model = respond) {
  const root = join(directory, 'workspace')
  const environment = await LocalEnvironment.open({ instanceId, id: 'product-workspace', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const native = await nativeContext(join(directory, 'sessions'), model)
  const sessions = new NativeSessions(native, { mainCwd: root, main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(storage, instanceId, binding, { retryDelayMs: 1 }, sessions, [environment])
  return { engine, storage, standaloneRouter: sessions.routerSessionId, async close() {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close()
    await native.fiber.dispose(); await storage.close(); await environment.close()
  } }
}

async function routerInputs(engine, sessionId) {
  return (await routerEvents(engine, sessionId)).map(event => event.data.content.filter(block => block.type === 'text').map(block => block.text).join(''))
}

async function routerEvents(engine, sessionId) {
  const { events } = await engine.getSessionHistory(sessionId, { limit: 100 })
  return events.filter(event => event.type === 'user/message')
}

function successfulWorkUpdate(event) {
  if (event.type !== 'user/message' || !Array.isArray(event.data.content)) return false
  const text = event.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
  return text.startsWith('[Work update]') && JSON.parse(text.split('\n').at(-1)).outcome?.status === 'success'
}

async function restartableHost(context, model = respond, beforeAcquire) {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-router-recovery-'))
  await mkdir(join(directory, 'workspace'))
  let runtime
  context.after(async () => { await runtime?.close(); await rm(directory, { recursive: true, force: true }) })
  async function restart() {
    await runtime?.close()
    runtime = await openEngine(directory, source, model)
    await beforeAcquire?.(runtime)
    await runtime.engine.acquireHost({ initializeMain: true })
    return { ...runtime, restart }
  }
  return restart()
}

test('one Main delegation carries Router instructions and scope through dispatch, an answer and both delivery actions',
  { timeout: 30000 }, async context => {
    const requests = []
    const marker = 'Confirm the approved routing boundary.'
    const revisionMarker = 'Check the revised routing policy.'
    const model = async function* (options) {
      const system = options.system ?? options.messages.filter(message => message.role === 'system')
        .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
      const tools = options.tools.map(tool => tool.name)
      const calls = completedToolCount(options)
      requests.push({ model: options.model, system, tools })
      if (tools.includes('establish_work_plan') && !calls) {
        await engine.updateRoleConfig({ commandId: 'revise-during-planning', expectedRevision: config.revision, roles: {
          ...config.roles, router: { ...config.roles.router, instructions: `${revisionMarker} {{goal}}` },
        } })
      }
      if (options.model !== 'worker') {
        yield* respond(options)
      } else if (lastUserText(options) === 'Yes') {
        if (!calls) yield* toolResponse('write_file', { path: 'note-checked.txt', text: 'Yes' })
        else if (calls === 1) yield* toolResponse('read_file', { path: 'note-checked.txt' })
        else if (calls === 2) yield* toolResponse('report_ready', { result: 'Approved.',
          evidence: 'Read back the approved note.', artifacts: 'note-checked.txt' })
        else yield* textResponse('Done.')
      } else if (!calls) {
        yield* toolResponse('ask_human', { question: 'Continue the check?', options: 'Yes\nNo' })
      } else yield* textResponse('Recorded.')
    }
    const { engine } = await restartableHost(context, model)
    const library = engine.configureCapabilityLibrary()
    const skill = await library.dispatch('capability-save', { instanceId, commandId: 'save', expectedRevision: 0,
      name: 'Routing rule', definition: { kind: 'skill', instructions: marker } })
    const edit = (action, expectedRevision, extra) => library.dispatch(action, { instanceId, commandId: action,
      id: skill.id, expectedRevision, ...extra })
    const approved = await edit('capability-approve', skill.revision, { approved: true })
    const bound = await edit('capability-bind', approved.revision, { enabled: true, scope: { role: 'router' } })
    await edit('capability-policy', bound.revision, { enabled: true, policy: { level: 'role', targetId: 'router', mode: 'always' } })
    const config = await engine.getRoleConfig()
    async function waitFor(predicate) {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        await engine.effects.drain()
        if (await predicate()) return
        await delay(20)
      }
      assert.fail(`Router actions received: ${requests.filter(request => request.model === 'router').map(request => request.tools[0])}`)
    }
    await engine.openMain({ instanceId })
    await engine.sendMainMessage({ instanceId, commandId: 'ask', text: 'Ask before finishing the check.' })
    await waitFor(async () => {
      const control = (await engine.getMainConversation({ instanceId })).works[0]?.control
      return control?.assignment?.state === 'ended' && control.attention?.status === 'waiting'
    })
    const [work] = (await engine.getMainConversation({ instanceId })).works
    const { assignment, attention } = work.control
    assert.equal(attention.status, 'waiting')
    await engine.answerMainAttention({ instanceId, commandId: 'answer', workItemId: work.brief.workItemId,
      ticketId: work.receipt.ticketId, expectedGeneration: assignment.generation, attentionId: attention.id,
      attentionVersion: attention.version, text: 'Yes' })
    await waitFor(async () => requests.some(request => request.tools.includes('acknowledge_attention_answer'))
      && (await engine.getTicketDeliveries(work.receipt.ticketId)).some(item => item.purpose === 'result' && item.state === 'sent'))
    const phases = new Map([['establish_work_plan', 'planning'], ['assign_worker', 'dispatch'],
      ['acknowledge_attention_answer', 'answer'], ['record_work_update', 'delivery'], ['deliver_result', 'delivery']])
    const versions = new Set()
    const seen = new Set()
    for (const request of requests) {
      if (request.model !== 'worker') {
        assert.ok(!request.tools.some(name => /^(?:write_file|run_command|mcp_call|read_skill|browser_navigate)$/u.test(name)))
      }
      if (request.model !== 'router') {
        assert.equal(request.system.includes(marker), false)
        continue
      }
      const tool = request.tools.find(name => phases.has(name))
      assert.ok(tool)
      seen.add(tool)
      const scope = JSON.parse(request.system.match(/Router scope (\{[^\n]+\})/u)[1])
      assert.equal(scope.role, 'router')
      assert.equal(scope.phase, phases.get(tool))
      assert.equal(scope.configurationRevision, scope.phase === 'planning' ? config.revision : config.revision + 1)
      assert.equal(request.system.includes(revisionMarker), scope.phase !== 'planning')
      assert.equal(scope.workBriefId, work.brief.id)
      assert.equal(scope.environmentId, work.brief.environmentId)
      assert.equal(scope.environmentKind, 'local')
      if (scope.phase !== 'planning') {
        assert.equal(scope.workItemId, work.brief.workItemId)
        assert.equal(scope.ticketId, work.receipt.ticketId)
      }
      assert.ok(request.system.includes(marker))
      assert.match(scope.capabilityVersion, /^[a-f0-9]{64}$/u)
      versions.add(scope.capabilityVersion)
    }
    assert.deepEqual(seen, new Set(phases.keys()))
    assert.ok(requests.filter(request => request.tools.includes('establish_work_plan')).length >= 2)
    assert.equal(versions.size, 1)
  })

async function interruptSettlement({ engine, storage }, isTarget) {
  const transaction = storage.transaction.bind(storage)
  let interrupted
  storage.transaction = (instance, operation) => transaction(instance, tx => operation({ ...tx,
    async remove(kind, key) {
      const current = kind === 'effect' ? await tx.get(kind, key) : undefined
      if (current && isTarget(current)) {
        interrupted = current
        throw new Error('Interrupted before settlement')
      }
      return tx.remove(kind, key)
    },
  }))
  try { await assert.rejects(engine.effects.resume(), /Interrupted before settlement/u) }
  finally { storage.transaction = transaction }
  assert.ok(interrupted, 'the target effect reached its external side effect before settlement')
  await storage.transaction(instanceId, async tx => {
    const claim = await tx.get('effect', interrupted.queueKey)
    assert.equal(claim.state, 'running')
    await tx.replace('effect', interrupted.queueKey, { ...claim, leaseUntil: 0, availableAt: 0 })
  })
  return interrupted
}

function watchReportReady({ storage }, ticketId, onReport) {
  const transaction = storage.transaction.bind(storage)
  storage.transaction = (instance, operation) => transaction(instance, currentTransaction => operation({ ...currentTransaction,
    async insert(kind, key, value) {
      const delayed = kind === 'effect' && value.payload.type === 'report-ready' && value.payload.ticketId === ticketId
        ? { ...value, availableAt: Date.now() + 60_000 } : value
      const inserted = await currentTransaction.insert(kind, key, delayed)
      if (delayed !== value) onReport(delayed)
      return inserted
    },
  }))
  return () => { storage.transaction = transaction }
}

test('restart reconciles committed dispatch and delivery before consuming the next Main input', { timeout: 30000 }, async context => {
  let captureReport = false
  let pauseNextAcquire = false
  let ticketId
  let reportEffect
  let restoreFourthTransaction = () => {}
  let resolveReport
  const reportQueued = new Promise(resolve => { resolveReport = resolve })
  const first = await restartableHost(context, respond, runtime => {
    if (pauseNextAcquire) {
      pauseNextAcquire = false
      runtime.engine.effects.setPaused(true)
    }
    if (!captureReport) return
    if (reportEffect) return
    restoreFourthTransaction = watchReportReady(runtime, ticketId, effect => {
      reportEffect = effect
      resolveReport(effect)
    })
  })
  const address = { instanceId }
  const command = { ...address, commandId: 'original', text: 'Create note-original.txt' }
  const { routerSessionId } = await first.engine.openMain(address)
  await first.engine.sendMainMessage(command)
  const brief = (await first.engine.effects.list()).items.find(effect => effect.payload.type === 'main-work-brief')
  const second = await first.restart()
  await second.engine.effects.drain()
  const { works } = await second.engine.getMainConversation(address)
  assert.equal(works[0].receipt.status, 'accepted')
  assert.equal(works[0].outcome, undefined)
  ticketId = works[0].receipt.ticketId
  const dispatch = (await second.engine.effects.list()).items.find(effect => effect.payload.type === 'request-accepted')
  assert.ok(brief.queueKey < dispatch.queueKey)
  assert.equal((await second.engine.effects.receipt(brief.id, brief.generation)).state, 'done')
  pauseNextAcquire = true
  const third = await second.restart()
  assert.equal((await third.engine.effects.receipt(dispatch.id, dispatch.generation)).state, 'pending')
  assert.equal((await routerInputs(third.engine, routerSessionId)).some(text => text.includes('Accepted original request:')), false)
  captureReport = true
  const restoreThirdTransaction = watchReportReady(third, ticketId, effect => {
    reportEffect = effect
    resolveReport(effect)
  })
  const interruptedDispatch = await interruptSettlement(third, current => current.id === dispatch.id)
  assert.equal(interruptedDispatch.attempts, 1)
  const fourth = await third.restart()
  await reportQueued
  await fourth.engine.effects.drain()
  restoreThirdTransaction()
  restoreFourthTransaction()
  assert.equal((await fourth.engine.effects.receipt(dispatch.id, dispatch.generation)).state, 'done')
  const dispatchEvents = (await routerEvents(fourth.engine, routerSessionId)).filter(event =>
    event.data.content.some(block => block.type === 'text' && block.text.includes('Accepted original request:')))
  assert.equal(dispatchEvents.length, 1)
  assert.equal(dispatchEvents[0].data.id, `router-notice:${dispatch.id}:${dispatch.generation}`)
  fourth.engine.effects.setPaused(true)
  await fourth.storage.transaction(instanceId, async transaction => {
    const current = await transaction.get('effect', reportEffect.queueKey)
    assert.ok(current)
    await transaction.replace('effect', reportEffect.queueKey, { ...current, availableAt: 0 })
  })
  const report = await interruptSettlement(fourth, current => current.id === reportEffect.id)
  assert.ok(dispatch.queueKey < report.queueKey)
  const { engine } = await fourth.restart()
  await engine.effects.resume()
  assert.equal((await engine.effects.receipt(report.id, report.generation)).state, 'done')
  const reportEvents = (await routerEvents(engine, routerSessionId)).filter(event =>
    event.data.content.some(block => block.type === 'text' && block.text.includes('Ready report:')))
  assert.equal(reportEvents.length, 1)
  assert.equal(reportEvents[0].data.id, `router-notice:${report.id}:${report.generation}`)
  assert.deepEqual((await engine.getTicketDeliveries(ticketId)).filter(item => item.purpose === 'result').map(item => item.reportId),
    [report.payload.reportId])
  await engine.sendMainMessage(command)
  await engine.sendMainMessage({ ...address, commandId: 'later', text: 'Create note-later.txt' })
  await engine.effects.resume()
  const history = await engine.getMainConversation(address)
  assert.equal(history.works.length, 2)
  assert.deepEqual(history.messages.filter(message => message.role === 'user').map(message => message.text),
    [command.text, 'Create note-later.txt'])
  assert.equal(new Set(history.works.map(work => work.receipt.ticketId)).size, 2)
  assert.deepEqual(history.works.map(work => work.outcome?.summary).sort(), ['Verified note-later.txt', 'Verified note-original.txt'])
})

test('restart reconciles a persisted Router notice before appending or dispatching again', { timeout: 30000 }, async context => {
  let skipFirstDispatch = true
  let dispatchTurns = 0
  const model = async function* (options) {
    if (options.model === 'router' && options.tools.some(tool => tool.name.includes('assign_worker'))) {
      dispatchTurns++
      if (skipFirstDispatch) {
        skipFirstDispatch = false
        yield* textResponse('The dispatch decision was interrupted.')
        return
      }
    }
    yield* respond(options)
  }
  const first = await restartableHost(context, model)
  const address = { instanceId }
  const { routerSessionId } = await first.engine.openMain(address)
  await first.engine.sendMainMessage({ ...address, commandId: 'recover-notice', text: 'Create note-recovered.txt' })
  let dispatch
  for (let attempt = 0; attempt < 100 && !dispatch; attempt++) {
    dispatch = (await first.engine.effects.list()).items.find(effect => effect.payload.type === 'request-accepted')
    if (!dispatch) { await first.engine.effects.drain(); await delay(10) }
  }
  assert.ok(dispatch)
  await first.engine.effects.drain()
  assert.equal((await first.engine.effects.receipt(dispatch.id, dispatch.generation)).state, 'pending')
  const firstInputs = (await routerInputs(first.engine, routerSessionId)).filter(text => text.includes('Accepted original request:'))
  assert.equal(firstInputs.length, 1, JSON.stringify({ inputs: await routerInputs(first.engine, routerSessionId), dispatchTurns,
    effect: await first.engine.effects.receipt(dispatch.id, dispatch.generation) }))
  const second = await first.restart()
  await second.engine.effects.drain()
  assert.equal((await second.engine.effects.receipt(dispatch.id, dispatch.generation)).state, 'done')
  const recoveredInputs = (await routerInputs(second.engine, routerSessionId)).filter(text => text.includes('Accepted original request:'))
  assert.equal(recoveredInputs.length, 1)
  assert.equal(dispatchTurns, 1)
  const work = await second.engine.conversation((await second.engine.getMainConversation(address)).works[0].receipt.ticketId)
  assert.equal(work.assignments.length, 1)
})

test('restart keeps an unlinked ordinary Ticket on its persisted Router Session', { timeout: 30000 }, async context => {
  let interruptDispatch = true
  let dispatchTurns = 0
  const model = async function* (options) {
    if (options.model === 'router' && options.tools.some(tool => tool.name.includes('assign_worker'))) {
      dispatchTurns++
      if (interruptDispatch) {
        interruptDispatch = false
        yield* textResponse('The dispatch was interrupted before its Engine action.')
        return
      }
    }
    yield* respond(options)
  }
  const first = await restartableHost(context, model)
  const originalRouterSessionId = first.standaloneRouter
  const accepted = await first.engine.submit({ commandId: 'direct-recovery', eventId: 'direct-recovery', text: 'Create note-direct.txt' })
  await first.engine.effects.drain()
  const dispatch = (await first.engine.effects.list()).items.find(effect => effect.payload.type === 'request-accepted')
  assert.equal((await first.engine.effects.receipt(dispatch.id, dispatch.generation)).state, 'pending')
  assert.equal((await routerInputs(first.engine, originalRouterSessionId)).filter(text => text.includes('Accepted original request:')).length, 1)

  const second = await first.restart()
  assert.notEqual(second.standaloneRouter, originalRouterSessionId)
  await second.engine.effects.drain()
  assert.equal((await second.engine.effects.receipt(dispatch.id, dispatch.generation)).state, 'done')
  assert.equal((await routerInputs(second.engine, originalRouterSessionId)).filter(text => text.includes('Accepted original request:')).length, 1)
  await assert.rejects(second.engine.getSessionHistory(second.standaloneRouter), { code: 'NOT_FOUND' })
  assert.equal(dispatchTurns, 1)
  assert.equal((await second.engine.conversation(accepted.ticketId)).assignments.length, 1)
})

test('restart reconciles every notice consumed by one coalesced Router message', { timeout: 30000 }, async context => {
  let releaseRouter = () => {}
  let signalRouterStarted = () => {}
  const routerGate = new Promise(resolve => { releaseRouter = resolve })
  const routerStarted = new Promise(resolve => { signalRouterStarted = resolve })
  let releaseBatch = () => {}
  let signalBatchStarted = () => {}
  const batchGate = new Promise(resolve => { releaseBatch = resolve })
  const batchStarted = new Promise(resolve => { signalBatchStarted = resolve })
  let signalNoticesQueued = () => {}
  const noticesQueued = new Promise(resolve => { signalNoticesQueued = resolve })
  context.after(() => { releaseRouter(); releaseBatch() })
  let interruptBatch = true
  let routerTurns = 0
  const model = async function* (options) {
    if (options.model === 'router' && lastUserText(options).includes('Block Router')) {
      signalRouterStarted()
      await routerGate
      yield* textResponse('Router is unblocked.')
      return
    }
    if (options.model === 'router' && options.tools.some(tool => tool.name.includes('assign_worker'))) {
      routerTurns++
      if (interruptBatch) {
        interruptBatch = false
        signalBatchStarted()
        await batchGate
        throw new Error('Simulated interruption after the coalesced Router message was persisted.')
      }
    }
    yield* respond(options)
  }
  const first = await restartableHost(context, model)
  first.engine.effects.setPaused(true)
  const blocked = first.engine.sessions.run({ sessionId: first.standaloneRouter, role: 'router', text: 'Block Router until both notices are queued.', tools: [] })
  await routerStarted
  const accepted = await Promise.all(['batch-one', 'batch-two'].map(eventId => first.engine.submit({
    commandId: eventId, eventId, text: 'Create note-batched.txt',
  })))
  const notices = (await first.engine.effects.list()).items.filter(effect => effect.payload.type === 'request-accepted')
  assert.equal(notices.length, 2)
  const sessions = first.engine.sessions
  const originalRun = sessions.run
  let queuedNotices = 0
  sessions.run = request => {
    const result = originalRun.call(sessions, request)
    if (request.role === 'router' && request.text.startsWith('Accepted original request:')) {
      queuedNotices++
      if (queuedNotices === 2) signalNoticesQueued()
    }
    return result
  }
  first.engine.effects.setPaused(false)
  await noticesQueued
  sessions.run = originalRun
  releaseRouter()
  await blocked
  await batchStarted
  first.engine.effects.setPaused(true)
  releaseBatch()
  let firstInputs = []
  let pendingReceipts = false
  for (let attempt = 0; attempt < 100; attempt++) {
    await delay(10)
    firstInputs = (await routerInputs(first.engine, first.standaloneRouter)).filter(text => text.includes('Process these queued Router notifications together.'))
    const receipts = await Promise.all(notices.map(effect => first.engine.effects.receipt(effect.id, effect.generation)))
    if (firstInputs.length === 1 && receipts.every(receipt => receipt?.state === 'pending')) {
      pendingReceipts = true
      break
    }
  }
  assert.equal(pendingReceipts, true)
  const routerSessionId = first.standaloneRouter
  assert.equal(firstInputs.length, 1)
  for (const receipt of accepted) assert.ok(firstInputs[0].includes(receipt.ticketId))

  const second = await first.restart()
  await second.engine.effects.drain()
  for (const effect of notices) assert.equal((await second.engine.effects.receipt(effect.id, effect.generation)).state, 'done')
  assert.equal((await routerInputs(second.engine, routerSessionId)).filter(text => text.includes('Process these queued Router notifications together.')).length, 1)
  assert.equal(routerTurns, 1)
  for (const receipt of accepted) assert.equal((await second.engine.conversation(receipt.ticketId)).assignments.length, 1)
})

test('restart continues a persisted planning turn without repeating its initial instruction', { timeout: 30000 }, async context => {
  let interruptPlan = true
  const model = async function* (options) {
    if (options.model === 'router' && options.tools.some(tool => tool.name === 'establish_work_plan')) {
      if (interruptPlan) {
        interruptPlan = false
        yield* textResponse('The Router turn ended before persisting its plan.')
        return
      }
    }
    yield* respond(options)
  }
  const first = await restartableHost(context, model)
  const address = { instanceId }
  const { routerSessionId } = await first.engine.openMain(address)
  await first.engine.sendMainMessage({ ...address, commandId: 'recover-plan', text: 'Create note-plan.txt' })
  let planEffect
  for (let attempt = 0; attempt < 100 && !planEffect; attempt++) {
    planEffect = (await first.engine.effects.list()).items.find(effect => effect.payload.type === 'main-work-brief')
    if (!planEffect) { await first.engine.effects.drain(); await delay(10) }
  }
  assert.ok(planEffect)
  await first.engine.effects.drain()
  assert.equal((await first.engine.effects.receipt(planEffect.id, planEffect.generation)).state, 'pending')
  const initialInstruction = 'Decide the work items for this versioned Main WorkBrief.'
  const interruptedPlan = (await routerEvents(first.engine, routerSessionId)).find(event =>
    event.data.content.some(block => block.type === 'text' && block.text.includes(initialInstruction)))
  assert.ok(interruptedPlan)

  const second = await first.restart()
  await second.engine.effects.drain()
  assert.equal((await second.engine.effects.receipt(planEffect.id, planEffect.generation)).state, 'done')
  const planEvents = (await routerEvents(second.engine, routerSessionId)).filter(event =>
    event.data.content.some(block => block.type === 'text' && block.text.includes('Create note-plan.txt')))
  assert.equal(planEvents.length, 2)
  assert.equal(planEvents[0].data.id, interruptedPlan.data.id)
  assert.notEqual(planEvents[1].data.id, interruptedPlan.data.id)
  const continuation = planEvents[1].data.content.find(block => block.type === 'text').text
  assert.match(continuation, /previous Router turn has no durable plan receipt/u)
  assert.equal(continuation.includes(initialInstruction), false)
  assert.equal((await second.engine.listTickets()).items.length, 1)
})

test('a queued Main result update resumes after restart while another Main completes', { timeout: 45000 }, async context => {
  const first = await restartableHost(context)
  const address = await first.engine.openMain({ instanceId })
  const other = (await first.engine.createMainConversation({ instanceId })).binding
  const transaction = first.storage.transaction.bind(first.storage)
  let deferredUpdate
  first.storage.transaction = (instance, operation) => transaction(instance, tx => operation({ ...tx,
    insert: async (kind, key, value) => {
      if (kind === 'effect' && value.scope === `main:${address.mainId}` && value.payload.type === 'main-work-update') {
        const notification = await tx.get('work-update', value.payload.updateId)
        if (notification?.outcome?.status === 'success') {
          deferredUpdate = { id: value.id, generation: value.generation, queueKey: key }
          return tx.insert(kind, key, { ...value, availableAt: Date.now() + 60_000 })
        }
      }
      return tx.insert(kind, key, value)
    },
  }))
  await first.engine.sendMainMessage({ instanceId, conversationId: address.conversationId, commandId: 'deferred', text: 'Create note-deferred.txt' })
  await first.engine.sendMainMessage({ instanceId, conversationId: other.conversationId, commandId: 'independent', text: 'Create note-independent.txt' })
  await first.engine.effects.resume()
  assert.ok(deferredUpdate)
  assert.equal((await first.engine.effects.receipt(deferredUpdate.id, deferredUpdate.generation)).state, 'pending')
  const firstHistory = await first.engine.getMainConversation({ instanceId, conversationId: address.conversationId })
  const otherHistory = await first.engine.getMainConversation({ instanceId, conversationId: other.conversationId })
  assert.equal(firstHistory.works[0].outcome?.summary, 'Verified note-deferred.txt')
  assert.equal(otherHistory.works[0].outcome?.summary, 'Verified note-independent.txt')
  assert.equal((await first.engine.getSessionHistory(address.mainSessionId, { limit: 100 })).events.filter(successfulWorkUpdate).length, 0)
  first.storage.transaction = transaction

  const { engine, storage } = await first.restart()
  await storage.transaction(instanceId, async tx => {
    const effect = await tx.get('effect', deferredUpdate.queueKey)
    assert.equal(effect.state, 'pending')
    await tx.replace('effect', deferredUpdate.queueKey, { ...effect, availableAt: 0 })
  })
  await engine.effects.resume()
  assert.equal((await engine.effects.receipt(deferredUpdate.id, deferredUpdate.generation)).state, 'done',
    JSON.stringify({ effects: await engine.effects.list(), status: await engine.effects.status() }))
  const resumed = await engine.getMainConversation({ instanceId, conversationId: address.conversationId })
  assert.deepEqual(resumed.messages.filter(message => message.text === 'Main confirmed: Verified note-deferred.txt').map(message => message.text),
    ['Main confirmed: Verified note-deferred.txt'])
  assert.equal((await engine.getSessionHistory(address.mainSessionId, { limit: 100 })).events.filter(successfulWorkUpdate).length, 1)
  assert.equal((await engine.getMainConversation({ instanceId, conversationId: other.conversationId })).works[0].outcome?.summary,
    'Verified note-independent.txt')
})

test('source requests from different authors stay outside the open Main and in separate turns', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-source-router-'))
  await mkdir(join(directory, 'workspace'))
  const runtime = await openEngine(directory, { ...source, allowedActorIds: ['alice', 'bob'], allowedThreadIds: ['room'], versionOrder: 'sequence' })
  context.after(async () => { await runtime.close(); await rm(directory, { recursive: true, force: true }) })
  const { engine, standaloneRouter } = runtime
  const { conversationId } = await engine.createMainConversation({ instanceId })
  const selected = await engine.openMain({ instanceId, conversationId })
  const unapproved = { objectId: 'object-carol', threadId: 'room' }
  const candidate = await engine.receiveSource({ ...unapproved, commandId: 'receive-carol', type: 'created', version: '1',
    authorId: 'carol', text: 'Create note-room.txt' })
  await assert.rejects(engine.acceptSource({ ...unapproved, commandId: 'accept-carol', expectedEventId: candidate.eventId }),
    { code: 'ACTOR_NOT_ALLOWED' })
  // Both are new requests received before either Ticket subscribes to the thread.
  const requests = []
  for (const authorId of ['alice', 'bob']) {
    const address = { objectId: `object-${authorId}`, threadId: 'room' }
    const received = await engine.receiveSource({ ...address, commandId: `receive-${authorId}`, type: 'created', version: '1',
      authorId, text: 'Create note-room.txt' })
    requests.push({ ...address, commandId: `accept-${authorId}`, expectedEventId: received.eventId })
  }
  const tickets = []
  for (const request of requests) tickets.push((await engine.acceptSource(request)).ticketId)
  await engine.effects.drain()
  const inputs = await routerInputs(engine, standaloneRouter)
  assert.deepEqual(inputs.map(text => tickets.filter(id => text.includes(id))).sort(), tickets.map(id => [id]).sort())
  assert.deepEqual((await engine.getMainConversation({ instanceId, conversationId })).works, [])
  await assert.rejects(engine.getSessionHistory(selected.routerSessionId), { code: 'NOT_FOUND' })
})

test('a delayed dispatch cannot hold another Main’s completed receipt', { timeout: 20000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-router-receipt-'))
  await mkdir(join(directory, 'workspace'))
  const delayed = Promise.withResolvers()
  const release = Promise.withResolvers()
  const runtime = await openEngine(directory, source, async function* (options) {
    if (options.model === 'router' && !completedToolCount(options) && lastUserText(options).includes('Accepted original request:')
      && lastUserText(options).includes('note-slow.txt')) {
      delayed.resolve()
      await release.promise
    }
    yield* respond(options)
  })
  const { engine } = runtime
  context.after(async () => { release.resolve(); await runtime.close(); await rm(directory, { recursive: true, force: true }) })
  const first = await engine.openMain({ instanceId })
  const second = (await engine.createMainConversation({ instanceId })).binding
  for (const [owner, name] of [[first, 'fast'], [second, 'slow']]) {
    await engine.sendMainMessage({ instanceId, conversationId: owner.conversationId, commandId: name, text: `Create note-${name}.txt` })
  }
  await engine.effects.drain()
  const { works } = await engine.getMainConversation({ instanceId })
  const notice = (await engine.effects.list()).items.find(effect => effect.payload.type === 'request-accepted'
    && effect.payload.ticketId === works[0].receipt.ticketId)
  const running = engine.effects.drain()
  try {
    await delayed.promise
    const receipt = () => engine.effects.receipt(notice.id, notice.generation)
    const deadline = Date.now() + 3000
    while ((await receipt()).state !== 'done' && Date.now() < deadline) await delay(20)
    const settled = await receipt()
    assert.equal(settled.state, 'done', settled.reason)
  } finally { release.resolve(); await running }
})

test('accepted work keeps its Router when another Main is open at restart and dispatch', { timeout: 45000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-router-owner-'))
  await mkdir(join(directory, 'workspace'))
  const first = await openEngine(directory)
  let restarted
  context.after(async () => {
    await (restarted ?? first).close()
    await rm(directory, { recursive: true, force: true })
  })
  const bindings = [await first.engine.openMain({ instanceId }), (await first.engine.createMainConversation({ instanceId })).binding,
    (await first.engine.createMainConversation({ instanceId })).binding]
  const owners = bindings.map(({ conversationId, routerSessionId }, index) => ({ address: { instanceId, conversationId },
    routerSessionId, file: `note-${index}.txt` }))
  for (const { address, file } of owners) {
    await first.engine.openMain(address)
    await first.engine.sendMainMessage({ ...address, commandId: file, text: `Create ${file}` })
  }
  await first.engine.effects.drain()
  const tickets = await Promise.all(owners.map(async ({ address }) => {
    const { works } = await first.engine.getMainConversation(address)
    assert.equal(works.length, 1)
    assert.equal(works[0].receipt.status, 'accepted')
    return works[0].receipt.ticketId
  }))
  assert.equal(new Set(tickets).size, 3)
  await first.close()
  restarted = await openEngine(directory)
  const { engine } = restarted
  await engine.openMain(owners[2].address)
  await engine.effects.drain()
  const dispatches = await Promise.all(owners.map(async ({ address, routerSessionId }) => {
    const history = await engine.getMainConversation(address)
    assert.equal(history.routerSessionId, routerSessionId)
    const inputs = await routerInputs(engine, routerSessionId)
    const dispatches = inputs.filter(text => text.includes('Accepted original request:'))
    return dispatches.map(text => text.match(/note-\w+\.txt/u)?.[0])
  }))
  assert.deepEqual(dispatches, [['note-0.txt'], ['note-1.txt'], ['note-2.txt']])
  await engine.openMain(owners[1].address)
  await engine.effects.resume()
  for (const [index, { address, routerSessionId, file }] of owners.entries()) {
    const { works, messages, cursor } = await engine.getMainConversation(address)
    assert.equal(cursor, undefined)
    assert.deepEqual(works.map(work => work.receipt.ticketId), [tickets[index]])
    assert.equal(works[0].outcome?.status, 'success')
    assert.equal(works[0].outcome.summary, `Verified ${file}`)
    assert.equal(await readFile(join(directory, 'workspace', file), 'utf8'), `Verified ${file}`)
    const inputs = await routerInputs(engine, routerSessionId)
    const log = inputs.join('\n')
    assert.ok(inputs.some(text => text.includes(works[0].outcome.reportId) && text.includes(tickets[index])))
    assert.deepEqual([...new Set(log.match(/note-\w+\.txt/gu))], [file])
    const reply = `Main confirmed: Verified ${file}`
    assert.deepEqual(messages.filter(message => message.text.startsWith('Main confirmed:')).map(message => message.text), [reply])
    assert.ok(inputs.some(text => text.includes('Ready report:') && text.includes(works[0].outcome.reportId)))
    const deliveries = await engine.getTicketDeliveries(tickets[index])
    assert.deepEqual(deliveries.filter(item => item.purpose === 'result').map(item => [item.state, item.reportId, item.text]),
      [['sent', works[0].outcome.reportId, reply]])
  }
})
