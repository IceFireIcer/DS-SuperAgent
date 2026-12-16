import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

async function until(check, label) {
  const deadline = Date.now() + integrationBudget(20_000)
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error(`Router context handoff did not reach ${label}.`)
    await sleep(20)
  }
}

function* maxTokensResponse(text, usage) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage }
  yield { type: 'finish', reason: { kind: 'max-tokens' } }
}

test('Router context pressure and output exhaustion change only its physical generation', { timeout: integrationBudget(90_000) }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-router-context-handoff-'))
  const root = join(directory, 'workspace')
  await mkdir(root)
  let native, storage, sessions, environment, engine
  const routerSessionIds = []
  const constraintTailMarker = 'HANDOFF_CONSTRAINT_TAIL_MUST_SURVIVE'
  const longConstraints = `Use only the authorized local workspace. ${'Keep  the active Assignment and authorization unchanged during handoff. '.repeat(9)}${constraintTailMarker}`
  let handoffDispatches = 0
  let pressureTriggered = false
  native = await nativeContext(join(directory, 'sessions'), function* (options) {
    const calls = completedToolCount(options)
    const text = lastUserText(options)
    if (options.model === 'main') {
      if (calls === 0) {
        const goal = text.includes('Start a persistent background build.')
          ? 'Keep the Worker build running while Router coordination changes generation.'
          : text.includes('Measured context pressure')
            ? 'Preserve the original active work while routing a second request.'
            : 'Route a third request after the output cap is reached.'
        yield* toolResponse('delegate_work', { goal, constraints: longConstraints,
          acceptanceCriteria: 'Persist one plan item and preserve its target, constraints, authorization, execution state and evidence references.' }, `delegate-${calls}`)
      } else yield* textResponse('The Router accepted this work.')
      return
    }
    if (options.model === 'router') {
      routerSessionIds.push(options.sessionId)
      if (options.tools.some(tool => tool.name === 'assign_worker')) {
        handoffDispatches++
        if (handoffDispatches === 1) {
          yield* maxTokensResponse('The Router notice reached its output cap before dispatch.', {
            inputTokens: 10, outputTokens: 10, totalTokens: 20,
          })
          return
        }
      }
      if (options.tools.some(tool => tool.name === 'establish_work_plan')) {
        if (text.includes('Measured context pressure') && !pressureTriggered && !text.includes('Router context handoff')) {
          pressureTriggered = true
          yield* textResponse('The logical Router is nearing its context limit.', {
            inputTokens: 90000, outputTokens: 5000, totalTokens: 95000,
          })
          return
        }
        if (text.includes('Output cap request') && !text.includes('Router context handoff')) {
          yield* maxTokensResponse('The Router response reached its output cap.', {
            inputTokens: 10, outputTokens: 10, totalTokens: 20,
          })
          return
        }
        yield* routerResponse(options)
        return
      }
      yield* textResponse('Recorded.')
      return
    }
    if (options.model === 'worker') {
      if (text.includes('Keep the Worker build running') && calls === 0) {
        yield* toolResponse('start_command', { name: 'build' }, 'start-build')
        return
      }
      yield* textResponse('The Worker kept its current Assignment.')
    }
  })
  native.llm.resolveModelInfo = async (provider, model) => ({ provider, id: model,
    context: { contextWindow: 100000 }, reasoning: { efforts: [] } })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  environment = await LocalEnvironment.open({ id: 'workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write', 'command'], commands: {
      build: { argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'], timeoutMs: 5000, backgroundTimeoutMs: 120_000 },
    } })
  engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await environment?.close()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })

  const address = await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'background-worker', text: 'Start a persistent background build.' })
  await until(async () => {
    const work = (await engine.getMainConversation({ instanceId: 'personal' })).works?.[0]
    if (!work?.receipt.ticketId) return false
    const conversation = await engine.conversation(work.receipt.ticketId)
    return conversation.jobs[0]?.state === 'running'
  }, 'a Worker running on its original Assignment')
  const initialHistory = await engine.getMainConversation({ instanceId: 'personal' })
  const firstTicketId = initialHistory.works[0].receipt.ticketId
  const originalWorker = await engine.conversation(firstTicketId)
  const originalAssignment = originalWorker.assignmentHistory.at(-1)
  const originalJob = originalWorker.jobs[0]

  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'context-pressure', text: 'Measured context pressure should hand off the Router.' })
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works?.length === 2,
    'a second plan on the successor Router')

  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'output-cap', text: 'Output cap request should hand off the Router.' })
  await until(async () => {
    const works = (await engine.getMainConversation({ instanceId: 'personal' })).works ?? []
    return works.length === 3 && works.every(work => work.receipt.status !== 'routing')
  }, 'three established plans after output exhaustion')

  const physicalRouterIds = [...new Set(routerSessionIds)]
  assert.equal(physicalRouterIds.length, 4, JSON.stringify({ physicalRouterIds, handoffDispatches }))
  assert.equal(address.routerSessionId, physicalRouterIds[0], 'the Main retains the logical Router identity')
  let logicalHistory
  await until(async () => {
    logicalHistory = await engine.getSessionHistory(address.routerSessionId, { limit: 100 })
    let cursor = logicalHistory.cursor
    while (cursor !== undefined) {
      const page = await engine.getSessionHistory(address.routerSessionId, { limit: 100, after: cursor })
      assert.equal(page.sessionId, address.routerSessionId)
      assert.ok(page.cursor === undefined || page.cursor > cursor)
      logicalHistory.events.push(...page.events)
      cursor = page.cursor
    }
    return physicalRouterIds.every(sessionId => logicalHistory.events.some(event => event.physicalSessionId === sessionId))
  }, 'all physical generations in the logical history')
  assert.equal(logicalHistory.sessionId, address.routerSessionId)
  const observedPhysicalIds = [...new Set(logicalHistory.events.map(event => event.physicalSessionId))].sort()
  assert.deepEqual(observedPhysicalIds, [...physicalRouterIds].sort())
  assert.equal(new Set(logicalHistory.events.map(event => event.seq)).size, logicalHistory.events.length)
  const pressuredBriefId = (await engine.getMainConversation({ instanceId: 'personal' })).works
    .find(work => work.brief.goal.includes('original active work')).brief.id
  const routerObservations = (await engine.getWorkObservations({ instanceId: 'personal', limit: 100 })).items
  const pressuredObservation = routerObservations.find(item => item.role === 'router'
    && JSON.parse(Buffer.from(item.id, 'base64url').toString('utf8')).workBriefId === pressuredBriefId)
  assert.ok(pressuredObservation)
  const pressuredHistory = await engine.readWorkObservation({ instanceId: 'personal', observationId: pressuredObservation.id, limit: 100 })
  assert.match(JSON.stringify(pressuredHistory.events), /Measured context pressure/u)
  assert.match(JSON.stringify(pressuredHistory.events), /Router context handoff/u)
  const successorHistory = await engine.getSessionHistory(physicalRouterIds[1], { limit: 100 })
  const successorText = JSON.stringify(successorHistory)
  assert.match(successorText, /Router context handoff/u)
  assert.match(successorText, /Keep the Worker build running/u)
  assert.match(successorText, /authorized local workspace/u)
  assert.match(successorText, /Keep  the active Assignment/u)
  assert.match(successorText, new RegExp(constraintTailMarker, 'u'))
  assert.match(successorText, /start_command|Assignment/u)

  const currentWorker = await engine.conversation(firstTicketId)
  assert.equal(currentWorker.assignmentHistory.length, originalWorker.assignmentHistory.length)
  assert.equal(currentWorker.assignmentHistory.at(-1).id, originalAssignment.id)
  assert.equal(currentWorker.assignmentHistory.at(-1).sessionId, originalAssignment.sessionId)
  assert.equal(currentWorker.jobs[0].id, originalJob.id)
  assert.equal(currentWorker.jobs[0].assignmentId, originalJob.assignmentId)
  assert.equal(currentWorker.jobs[0].state, 'running')

  const currentRouter = await storage.transaction('personal', transaction =>
    transaction.get('work-router-state', address.routerSessionId))
  const latestTurn = (await storage.transaction('personal', transaction => transaction.scan('work-router-turn', { limit: 100 }))).items
    .map(item => item.value).filter(turn => turn.routerSessionId === address.routerSessionId)
    .sort((left, right) => right.createdAt - left.createdAt)[0]
  const recoveryHandoffId = `${JSON.stringify(['work-router-handoff', address.routerSessionId])}:${String(currentRouter.generation + 1).padStart(10, '0')}`
  const recoveredSessionId = `router-${randomUUID()}`
  const recoveryCheckpoint = 'Router context handoff recovered after the prepared state was persisted.'
  await storage.transaction('personal', async transaction => {
    await transaction.insert('work-router-handoff', recoveryHandoffId, { version: 1, id: recoveryHandoffId,
      routerSessionId: address.routerSessionId, fromSessionId: currentRouter.sessionId, sessionId: recoveredSessionId,
      fromGeneration: currentRouter.generation, generation: currentRouter.generation + 1, reason: 'CONTEXT_WINDOW',
      phase: 'prepared', sourceTurnId: latestTurn.id, context: recoveryCheckpoint, createdAt: Date.now(), updatedAt: Date.now() })
    await transaction.replace('work-router-state', address.routerSessionId, { ...currentRouter, pendingHandoffId: recoveryHandoffId })
  })
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'recover-prepared-handoff',
    text: 'Recover the prepared Router handoff and route the next request.' })
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works?.length === 4,
    'a work brief after prepared handoff recovery')
  await until(async () => handoffDispatches >= 3, 'dispatches through the recovered generation')
  await until(async () => {
    const history = await engine.getSessionHistory(recoveredSessionId, { limit: 100 }).catch(() => undefined)
    if (!history?.events.some(event => JSON.stringify(event).includes(recoveryCheckpoint))) return false
    // The Session flush precedes the transaction acknowledging the handoff.
    const state = await storage.transaction('personal', tx => tx.get('work-router-state', address.routerSessionId))
    return state.sessionId === recoveredSessionId && state.handoffContextId === undefined
  }, 'the successor consuming the recovered checkpoint')
  const recoveredRouter = await storage.transaction('personal', transaction =>
    transaction.get('work-router-state', address.routerSessionId))
  assert.equal(recoveredRouter.sessionId, recoveredSessionId)
  assert.equal(recoveredRouter.generation, currentRouter.generation + 1)
  assert.equal(recoveredRouter.pendingHandoffId, undefined)
  assert.equal(recoveredRouter.handoffContextId, undefined)
  const recoveredHandoff = await storage.transaction('personal', transaction =>
    transaction.get('work-router-handoff', recoveryHandoffId))
  assert.equal(recoveredHandoff.phase, 'active')
  assert.equal((await engine.conversation(firstTicketId)).assignmentHistory.at(-1).id, originalAssignment.id)

  // Simulate a stopped Host. A live dispatch could otherwise write a newer pending turn during recovery.
  await engine.effects.stop()
  const durableTurnId = `${JSON.stringify(['work-router-turn', latestTurn.workBriefId])}:${randomUUID()}`
  const durableHandoffTurn = { ...latestTurn, id: durableTurnId, messageId: `work-router-turn:${durableTurnId}`,
    routerSessionId: address.routerSessionId, sessionId: recoveredRouter.sessionId, generation: recoveredRouter.generation,
    phase: 'update', status: 'completed', handoffReason: 'CONTEXT_WINDOW', createdAt: Date.now(), updatedAt: Date.now() }
  await storage.transaction('personal', transaction => transaction.insert('work-router-turn', durableTurnId, durableHandoffTurn))
  await engine.workDelegation.recoverContextHandoffs()
  const recoveredAfterTurn = await storage.transaction('personal', transaction =>
    transaction.get('work-router-state', address.routerSessionId))
  assert.equal(recoveredAfterTurn.generation, recoveredRouter.generation + 1)
  assert.equal(recoveredAfterTurn.handoffContextId, `${JSON.stringify(['work-router-handoff', address.routerSessionId])}:${String(recoveredAfterTurn.generation).padStart(10, '0')}`)

  const interruptedState = recoveredAfterTurn
  const interruptedMessageId = `router-context-crash-${randomUUID()}`
  const recoveryConfig = await engine.getRoleConfig()
  const interruptedResult = await sessions.run({ sessionId: interruptedState.sessionId, role: 'router',
    signal: new AbortController().signal, profile: structuredClone(recoveryConfig.roles.router), messageId: interruptedMessageId,
    text: 'Output cap request interrupted before its Router turn receipt was persisted.', tools: [
      { name: 'establish_work_plan', description: 'Persist the accepted plan.', parameters: {}, execute: async () => 'Plan persisted.' },
    ] })
  assert.equal(interruptedResult.events.findLast(event => event.type === 'turn/end')?.data?.reason?.kind, 'max-tokens')
  const interruptedTurnId = `${JSON.stringify(['work-router-turn', pressuredBriefId])}:${randomUUID()}`
  const interruptedTurn = { version: 1, id: interruptedTurnId, messageId: interruptedMessageId,
    workBriefId: pressuredBriefId, routerSessionId: address.routerSessionId, sessionId: interruptedState.sessionId,
    generation: interruptedState.generation, phase: 'route', status: 'pending', configurationRevision: recoveryConfig.revision,
    contextWindowTokens: 100000, budget: 8, createdAt: Date.now(), updatedAt: Date.now() }
  await storage.transaction('personal', transaction => transaction.insert('work-router-turn', interruptedTurnId, interruptedTurn))
  await engine.workDelegation.recoverContextHandoffs()
  const recoveredInterruptedState = await storage.transaction('personal', transaction =>
    transaction.get('work-router-state', address.routerSessionId))
  const recoveredInterruptedTurn = await storage.transaction('personal', transaction =>
    transaction.get('work-router-turn', interruptedTurnId))
  assert.equal(recoveredInterruptedState.generation, interruptedState.generation + 1)
  assert.equal(recoveredInterruptedTurn.status, 'completed')
  assert.equal(recoveredInterruptedTurn.endReason, 'max-tokens')
  assert.equal(recoveredInterruptedTurn.handoffReason, 'MAX_TOKENS')
})
