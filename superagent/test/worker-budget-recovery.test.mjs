import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { ExecutionPauses } from '../dist/execution-pauses.js'
import { SqliteStorage } from '../dist/storage.js'
import { UsageBudgets } from '../dist/usage-budgets.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

const instanceId = 'personal'
const original = 'Create the original work.'
const followUp = 'Check the original work.'
const steps = [
  { name: 'write_file', args: { path: 'scheduled.txt', text: 'checked\n' } },
  { name: 'read_file', args: { path: 'scheduled.txt' } },
  { name: 'report_ready', args: { result: 'Scheduled work checked.', evidence: 'Read back scheduled.txt.', artifacts: 'scheduled.txt' } },
]

async function fixture(t, scope = { level: 'background' }) {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-worker-budget-'))
  const root = join(directory, 'workspace')
  await mkdir(root)
  const workerCalls = []
  const native = await nativeContext(join(directory, 'sessions'), function* (options) {
    const text = lastUserText(options)
    if (options.model === 'main') {
      if ((text === original || text.includes('[Scheduled occurrence]')) && !completedToolCount(options)) {
        yield* toolResponse('delegate_work', { goal: 'Check the scheduled work.',
          constraints: 'Use only the authorized workspace.', acceptanceCriteria: 'Report a checked result.' })
      } else yield* textResponse(text === 'Are you available?' ? 'Yes, I am available.' : 'Noted.')
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (text.includes(original)) {
      workerCalls.push('idle')
      yield* textResponse('Waiting for the scheduled check.')
      return
    }
    // Only persisted tool results tell the Worker how far this occurrence got before the interruption.
    const start = options.messages.findLastIndex(message => message.role === 'user'
      && message.content.some(block => block.type === 'text' && block.text === followUp))
    const completed = options.messages.slice(start + 1).filter(message => message.role === 'tool').length
    const step = steps[completed]
    workerCalls.push(step?.name ?? 'finish')
    if (step) yield* toolResponse(step.name, step.args, `scheduled-${workerCalls.length}`)
    else yield* textResponse('Recorded.')
  })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const environment = await LocalEnvironment.open({ id: 'workspace', instanceId, root,
    allowedActorIds: ['owner'], permissions: ['read', 'write'], commands: {} })
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'product-desktop', actorId: 'owner', allowedActorIds: ['owner'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
    await environment.close()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const clock = { at: Date.UTC(2026, 0, 31, 23, 59, 59) }
  const extensions = engine.productExtensionStorage()
  const budgets = new UsageBudgets(extensions, instanceId, [], () => clock.at)
  engine.configureUsageBudgets(budgets)
  await engine.openMain({ instanceId })
  const save = (calls, expectedRevision = 0) => budgets.dispatch('usage-budget-save', { instanceId,
    commandId: `budget-${expectedRevision}`, id: 'worker-calls', ...scope, period: 'day', limits: { calls }, expectedRevision })
  const wake = () => budgets.background.resume((tx, checkpoint) => engine.revalidateBudgetIn(tx, checkpoint),
    (tx, checkpoint) => engine.resumeBudgetIn(tx, checkpoint))
  return { engine, root, workerCalls, budgets, clock, save, wake }
}

async function drain(engine) {
  for (let index = 0; index < 12; index++) await engine.effects.drain()
}

async function schedule(engine, target) {
  const rule = await engine.createSchedule({ instanceId, commandId: 'schedule', title: 'Scheduled check',
    text: followUp, timezone: 'UTC', when: { kind: 'every', minutes: 1 }, target })
  await engine.tickSchedules(rule.nextAt)
  await drain(engine)
  const { occurrences } = await engine.getSchedule({ instanceId, ruleId: rule.ruleId })
  assert.equal(occurrences.length, 1)
  return { rule, occurrence: occurrences[0] }
}

async function scheduledWork(t, calls) {
  const setup = await fixture(t)
  const { engine, save, workerCalls } = setup
  await engine.sendMainMessage({ instanceId, commandId: 'original', text: original })
  await drain(engine)
  const [work] = (await engine.getMainConversation({ instanceId })).works
  assert.equal(work.receipt.status, 'accepted')
  const { ticketId } = work.receipt
  const [assignment] = (await engine.conversation(ticketId)).assignments
  assert.deepEqual(workerCalls, ['idle'])
  await save(calls)
  const { rule, occurrence } = await schedule(engine, { kind: 'work', workItemId: work.brief.workItemId, ticketId })
  assert.deepEqual(occurrence.ticketIds, [ticketId])
  assert.ok(occurrence.inputId)
  const input = async () => (await engine.getTicketDirection(ticketId)).inputs.find(item => item.id === occurrence.inputId)
  return { ...setup, assignment, ticketId, rule, input, inputId: occurrence.inputId }
}

async function scheduledThroughMain(t) {
  const setup = await fixture(t, { level: 'purpose', targetId: 'execution' })
  await setup.save(0)
  const { rule, occurrence } = await schedule(setup.engine, { kind: 'main' })
  assert.equal(occurrence.status, 'delegated')
  assert.equal(occurrence.ticketIds.length, 1)
  assert.deepEqual(setup.workerCalls, [])
  return { ...setup, rule, ticketId: occurrence.ticketIds[0] }
}

async function waiting({ engine, budgets, ticketId, inputId }) {
  const { background, pending } = await budgets.list()
  assert.equal(pending, 0)
  assert.equal(background.length, 1)
  const [checkpoint] = background
  assert.equal(checkpoint.ticketId, ticketId)
  assert.equal(checkpoint.stage, 'execution')
  assert.equal(checkpoint.state, 'waiting')
  assert.equal(checkpoint.reason, 'limit')
  assert.equal(checkpoint.budgetId, 'worker-calls')
  assert.equal(checkpoint.metric, 'calls')
  assert.ok(checkpoint.nextStep.trim())
  const [assignment] = (await engine.conversation(ticketId)).assignments
  assert.ok(checkpoint.evidence.includes(assignment.id))
  if (inputId) assert.ok(checkpoint.evidence.includes(inputId))
  assert.deepEqual((await engine.listSlots()).holding, [])
  const relays = (await engine.effects.list()).items.filter(effect => effect.stream === 'relay' && effect.payload.ticketId === ticketId)
  assert.equal(relays.length, 1)
  const [relay] = relays
  assert.equal(relay.payload.inputId, inputId)
  assert.equal(relay.state, 'pending')
  assert.equal(relay.attempts, 0)
  return { checkpoint, relay }
}

async function checkCompletion({ engine, budgets, wake, input, ticketId, assignment, workerCalls }, relay) {
  await drain(engine)
  assert.equal(await wake(), 0)
  await drain(engine)
  assert.deepEqual(workerCalls, ['idle', 'write_file', 'read_file', 'report_ready', 'finish'])
  const work = await engine.conversation(ticketId)
  assert.equal(work.assignments[0].generation, assignment.generation)
  assert.equal(work.assignments[0].state, 'ended')
  const delivered = await input()
  assert.equal(delivered.state, 'delivered')
  const { delivery } = delivered
  assert.equal(delivery.outcome, 'ready')
  assert.equal(delivery.assignmentId, assignment.id)
  assert.equal(delivery.sessionId, assignment.sessionId)
  assert.equal(delivery.attempts, 1)
  assert.equal(delivery.recoveryAttempts, 0)
  assert.equal(delivery.persistedMessageId, delivery.messageId)
  const { events } = await engine.getSessionHistory(delivery.sessionId, { limit: 100 })
  const requests = events.filter(event => event.type === 'user/message'
    && event.data.content.some(block => block.type === 'text' && block.text.includes(followUp)))
  assert.deepEqual(requests.map(event => event.data.id), [delivery.messageId])
  assert.equal(requests[0].seq, delivery.persistedSeq)
  assert.deepEqual(work.reportHistory.map(report => report.inputId), [delivered.id])
  assert.equal((await engine.effects.receipt(relay.id, relay.generation)).state, 'done')
  const usage = await budgets.list()
  assert.deepEqual(usage.background, [])
  assert.equal(usage.pending, 0)
  assert.deepEqual((await engine.listSlots()).holding, [])
  return usage.budgets[0]
}

test('a scheduled Worker waits without claiming input, keeps Main available and rechecks pause before one wake', { timeout: 45000 }, async t => {
  const setup = await scheduledWork(t, 0)
  const { engine, budgets, save, wake, input, workerCalls } = setup
  const { checkpoint, relay } = await waiting(setup)
  assert.equal((await input()).delivery, undefined)
  assert.equal(await wake(), 0)
  await engine.sendMainMessage({ instanceId, commandId: 'foreground', text: 'Are you available?' })
  const history = await engine.getMainConversation({ instanceId })
  assert.ok(history.messages.some(message => message.role === 'main' && message.text === 'Yes, I am available.'))
  await save(8, 1)
  await drain(engine)
  assert.deepEqual((await waiting(setup)).checkpoint, checkpoint)
  const pauses = new ExecutionPauses(engine.productExtensionStorage(), instanceId)
  const pause = paused => pauses.dispatch('execution-pause-set', { instanceId, commandId: `pause-${paused}`,
    scope: 'background', paused, expectedRevision: paused ? 0 : 1 })
  await pause(true)
  assert.equal(await wake(), 0)
  await drain(engine)
  assert.equal((await budgets.list()).background[0].reason, 'paused')
  assert.equal((await input()).delivery, undefined)
  assert.deepEqual(workerCalls, ['idle'])
  await pause(false)
  assert.deepEqual((await Promise.all([wake(), wake()])).sort(), [0, 1])
  const rule = await checkCompletion(setup, relay)
  assert.equal(rule.backgroundUsed.calls, 4)
})

test('a daily reset continues the same Worker after a committed write without replaying its input or tool', { timeout: 45000 }, async t => {
  const setup = await scheduledWork(t, 1)
  const { engine, root, workerCalls, input, budgets, clock, wake, save } = setup
  const { checkpoint, relay } = await waiting(setup)
  const claimed = await input()
  assert.equal(claimed.state, 'pending')
  assert.equal(claimed.delivery.attempts, 1)
  assert.equal(claimed.delivery.completedAt, undefined)
  assert.equal(await readFile(join(root, 'scheduled.txt'), 'utf8'), 'checked\n')
  assert.equal(await wake(), 0)
  await drain(engine)
  assert.deepEqual(workerCalls, ['idle', 'write_file'])
  assert.equal((await budgets.list()).budgets[0].backgroundUsed.calls, 1)
  assert.equal(checkpoint.resetAt, Date.UTC(2026, 1, 1))
  clock.at = checkpoint.resetAt
  assert.deepEqual((await Promise.all([wake(), wake()])).sort(), [0, 1])
  // The reset alone released the checkpoint. Give the remaining verification and report steps room to finish.
  await save(4, 1)
  const rule = await checkCompletion(setup, relay)
  assert.equal(rule.backgroundUsed.calls, 3)
  assert.equal((await input()).delivery.messageId, claimed.delivery.messageId)
})

test('a limit after report_ready still finalizes the committed report once in the same runtime', { timeout: 45000 }, async t => {
  const { engine, ticketId, inputId, budgets, save, wake, workerCalls } = await scheduledWork(t, 3)
  const [committed] = (await engine.conversation(ticketId)).reportHistory
  assert.equal(committed.inputId, inputId)
  assert.deepEqual(workerCalls, ['idle', 'write_file', 'read_file', 'report_ready'])
  await save(8, 1)
  await wake()
  await drain(engine)
  assert.equal(await wake(), 0)
  const work = await engine.conversation(ticketId)
  assert.equal(work.assignments[0].state, 'ended')
  assert.deepEqual(work.reportHistory, [committed])
  assert.deepEqual(workerCalls.filter(call => call !== 'finish'), ['idle', 'write_file', 'read_file', 'report_ready'])
  assert.deepEqual((await budgets.list()).background, [])
  assert.deepEqual((await engine.listSlots()).holding, [])
})

test('the next authorized occurrence can wait and resume after the previous Assignment ended', { timeout: 45000 }, async t => {
  const { engine, ticketId, inputId, rule, budgets, save, wake } = await scheduledWork(t, 4)
  const first = await engine.conversation(ticketId)
  const [originalAssignment] = first.assignments
  assert.equal(originalAssignment.state, 'ended')
  assert.deepEqual(first.reportHistory.map(report => report.inputId), [inputId])
  const next = await engine.getSchedule({ instanceId, ruleId: rule.ruleId })
  await engine.tickSchedules(next.nextAt)
  await drain(engine)
  const { occurrences } = await engine.getSchedule({ instanceId, ruleId: rule.ruleId })
  assert.equal(occurrences.length, 2)
  const second = occurrences.find(item => item.dueAt === next.nextAt)
  assert.ok(second.inputId)
  assert.notEqual(second.inputId, inputId)
  await waiting({ engine, budgets, ticketId, inputId: second.inputId })
  await save(10, 1)
  assert.equal(await wake(), 1)
  await drain(engine)
  assert.equal(await wake(), 0)
  const work = await engine.conversation(ticketId)
  const [current] = work.assignments
  assert.equal(current.id, originalAssignment.id)
  assert.equal(current.sessionId, originalAssignment.sessionId)
  assert.equal(current.generation, originalAssignment.generation)
  assert.equal(current.state, 'ended')
  assert.equal(work.assignmentHistory.length, 1)
  const delivered = (await engine.getTicketDirection(ticketId)).inputs.find(item => item.id === second.inputId)
  assert.equal(delivered.state, 'delivered')
  assert.equal(delivered.delivery.assignmentId, originalAssignment.id)
  assert.equal(delivered.delivery.sessionId, originalAssignment.sessionId)
  assert.equal(delivered.delivery.attempts, 1)
  assert.equal(work.reports[0].inputId, second.inputId)
  assert.deepEqual(work.reportHistory.map(report => report.inputId), [inputId, second.inputId])
  assert.deepEqual((await budgets.list()).background, [])
})

for (const timing of ['before replenishment', 'after the wake but before dispatch']) {
  test(`a manual stop ${timing} prevents further Worker calls`, { timeout: 45000 }, async t => {
    const setup = await scheduledWork(t, 1)
    const { engine, ticketId, budgets, workerCalls, wake, save } = setup
    const { relay } = await waiting(setup)
    const stopFirst = timing === 'before replenishment'
    if (!stopFirst) {
      await save(8, 1)
      assert.equal(await wake(), 1)
    }
    const stopped = await engine.stopTicket({ ticketId, commandId: 'stop', reason: 'Stop the scheduled check.' })
    if (stopFirst) await save(8, 1)
    assert.deepEqual(await Promise.all([wake(), wake()]), [0, 0])
    await drain(engine)
    const work = await engine.conversation(ticketId)
    assert.equal(work.status, 'stopped')
    assert.equal(work.stop.id, stopped.stop.id)
    assert.ok(work.stop.cancellationConfirmedAt)
    assert.equal((await engine.effects.receipt(relay.id, relay.generation)).state, 'superseded')
    assert.deepEqual(work.resumeHistory, [])
    assert.deepEqual(work.reportHistory, [])
    assert.deepEqual(workerCalls, ['idle', 'write_file'])
    const usage = await budgets.list()
    assert.equal(usage.budgets[0].backgroundUsed.calls, 1)
    assert.ok(usage.background.every(checkpoint => checkpoint.reason === 'stopped'))
    assert.deepEqual((await engine.listSlots()).holding, [])
  })
}

for (const { revoked, throughMain } of [
  { revoked: 'schedule rule' },
  { revoked: 'schedule source' },
  { revoked: 'schedule rule', throughMain: true },
]) {
  const route = throughMain ? ' delegated through Main' : ''
  for (const afterWake of [false, true]) {
    const title = afterWake
      ? `revoking the ${revoked}${route} after wake prevents Worker dispatch`
      : `replenishment cannot wake a Worker after revocation of its ${revoked}${route}`
    test(title, { timeout: 45000 }, async t => {
      const setup = throughMain ? await scheduledThroughMain(t) : await scheduledWork(t, 0)
      const { engine, rule, wake, save, input, workerCalls, ticketId, budgets } = setup
      await waiting(setup)
      if (afterWake) {
        await save(8, 1)
        assert.equal(await wake(), 1)
      }
      if (revoked === 'schedule rule') await engine.cancelSchedule({ instanceId, commandId: 'cancel', ruleId: rule.ruleId })
      else await engine.setScheduleSource({ instanceId, commandId: 'disable', enabled: false })
      if (!afterWake) {
        await save(8, 1)
        assert.equal(await wake(), 0)
      }
      await drain(engine)
      assert.equal(await wake(), 0)
      assert.deepEqual(workerCalls, throughMain ? [] : ['idle'])
      if (input) assert.equal((await input()).delivery, undefined)
      assert.deepEqual((await engine.conversation(ticketId)).reportHistory, [])
      const usage = await budgets.list()
      assert.equal(usage.budgets[0].backgroundUsed.calls, 0)
      assert.equal(usage.pending, 0)
      assert.deepEqual((await engine.listSlots()).holding, [])
    })
  }
}

test('a schedule delegated through Main retains its background Worker checkpoint and original Ticket', { timeout: 45000 }, async t => {
  const setup = await scheduledThroughMain(t)
  const { engine, budgets, workerCalls, save, wake, rule, ticketId } = setup
  const { relay } = await waiting(setup)
  await save(8, 1)
  assert.equal(await wake(), 1)
  await engine.tickSchedules(rule.nextAt)
  await drain(engine)
  assert.equal(await wake(), 0)
  assert.deepEqual(workerCalls, ['write_file', 'read_file', 'report_ready', 'finish'])
  assert.equal((await engine.conversation(ticketId)).reportHistory.length, 1)
  assert.equal((await engine.listTickets()).items.length, 1)
  assert.equal((await engine.effects.receipt(relay.id, relay.generation)).state, 'done')
  const usage = await budgets.list()
  assert.equal(usage.budgets[0].backgroundUsed.calls, 4)
  assert.deepEqual(usage.background, [])
})
