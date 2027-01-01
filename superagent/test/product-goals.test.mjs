import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }, { ProductWorkspaces }, { OperationPolicy }, { UsageBudgets }, { recordWorkCheckpoint }, { recordResultCheck }, { isExecutionPaused }] =
  await reviewSources('engine', 'product-workspaces', 'operation-policy', 'usage-budgets', 'work-checkpoints', 'result-review', 'execution-pauses')
const instanceId = 'personal'
const actor = { kind: 'desktop', sourceInstanceId: 'product-desktop', actorId: 'owner' }
const minute = 60_000
const target = { workspaceId: 'workspace-one', projectId: 'project-one', environmentId: 'local' }
const step = id => ({ id, goal: 'Verify ' + id, constraints: 'Read only.', acceptanceCriteria: 'bytes(' + id + '.txt) = 42',
  value: id === 'b' ? 2 : 1, estimatedCost: 1 })
const input = { target, title: 'Compatibility checks', commandId: 'create', criteria: ['a', 'b', 'c'].map(step),
  when: { kind: 'every', minutes: 1 }, timezone: 'UTC', budget: { period: 'day', maxCalls: 100, foregroundReserve: 10 },
  authority: 'execute', pauseOnFailure: true }

async function fixture(t, channel) {
  const start = Date.UTC(2026, 2, 7, 12)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const storage = memoryStorage()
  const tx = operation => storage.transaction(instanceId, operation)
  const environment = { kind: 'local', config: { id: target.environmentId, root: 'memory-only', instanceId,
    allowedActorIds: [actor.actorId], permissions: ['read', 'write'] }, probe: async () => ({ online: true, root: 'memory-only' }) }
  const workspaces = new ProductWorkspaces(storage, instanceId, { environments: [environment] })
  await tx(async store => {
    await store.insert('product-directory', 'local', { id: 'local', root: 'memory-only' })
    await store.insert('workspace-registry', target.workspaceId, { id: target.workspaceId, name: 'One', revision: 1, projectIds: [target.projectId] })
    await store.insert('workspace-registry', target.projectId, { id: target.projectId, name: 'Project', revision: 1, environmentIds: ['local'] })
  })
  const budgets = new UsageBudgets(storage, instanceId)
  const sessions = { mainRoute: { provider: 'mock', model: 'main' }, createMainSession: async (_root, id) => id,
    configureBudgets() {}, setMainProfile() {}, setRoutes() {}, setRoleInstructions() {},
    run: () => assert.fail('Reading a goal must not run a model') }
  const open = () => {
    const engine = new Engine(storage, instanceId, { ...actor, allowedActorIds: [actor.actorId] }, {}, sessions, [], {}, {}, {}, { channel })
    engine.configureWorkScopes(workspaces, new OperationPolicy(storage, instanceId))
    engine.configureUsageBudgets(budgets)
    return engine
  }
  let engine = open()
  const call = (endpoint, payload = {}) => engine.dispatchGoal(endpoint, { instanceId, ...payload })
  const tick = async now => {
    t.mock.timers.setTime(now)
    await Promise.all([engine.tickSchedules(now), engine.tickSchedules(now)])
  }
  const create = (patch = {}) => call('goal-create', { ...input, stopAt: start + 10 * 86_400_000, ...patch })
  return { start, tx, create, call, budgets, tick, restart() { engine = open() },
    read: goalId => call('goal-read', { goalId }), get engine() { return engine } }
}

async function complete(tx, goal, id, verified = true) {
  const round = goal.rounds.at(-1)
  assert.equal(round.criterionId, id)
  const handoff = await tx.get('main-source-handoff', round.handoffId)
  const link = { workBriefId: 'brief-' + id, workItemId: 'item-' + id, ticketId: 'ticket-' + id }
  const { workBriefId, workItemId, ticketId } = link
  const sourceEventId = 'input-' + id
  const owner = goal.owner
  const state = await tx.get('main-state', 'main-conversation:' + owner.conversationId + ':main')
  const assignment = { id: 'run-' + id, generation: 'generation-' + id, sessionId: 'worker-' + id,
    ticketId, state: 'ended', environment: { id: 'local', kind: 'local', root: 'memory-only' } }
  await tx.replace('main-source-handoff', handoff.id, { ...handoff, state: 'delegated', workBriefId })
  await tx.insert('work-brief', workBriefId, { instanceId, id: workBriefId, mainId: owner.mainId, mainSessionId: state.mainSessionId,
    sourceHandoffId: handoff.id, workspace: state.automation.workspace, sourceEventId, authorization: { ...actor, kind: 'authorized-main-actor' },
    createdAt: Date.now(), goal: round.intent.goal })
  await tx.insert('work-split', workBriefId, { workBriefId, itemIds: [workItemId], sourceEventId, fingerprint: 'split' })
  await tx.insert('work-item', workItemId, { id: workItemId, workBriefId, sourceEventId, ...round.intent })
  await tx.insert('work-receipt', workItemId, { ...link, status: 'accepted' })
  await tx.insert('work-ticket', ticketId, link)
  await tx.insert('work-item-ticket', workItemId, link)
  await tx.insert('ticket', ticketId, { instanceId, id: ticketId, triggerId: id, mandateId: id, state: 'open', directionVersion: 1 })
  await tx.insert('trigger', id, { instanceId, id, source: actor, eventId: sourceEventId, text: round.intent.goal })
  await tx.insert('mandate', id, { instanceId, id, decisionId: id })
  await tx.insert('decision', id, { instanceId, id, triggerId: id, outcome: 'accept' })
  await tx.insert('intent', ticketId, { instanceId, ticketId, state: 'ready', reason: 'ready-report' })
  await tx.insert('assignment', ticketId, assignment)
  const sha256 = 'a'.repeat(64)
  const path = id + '.txt'
  const file = { path, bytes: 42, sha256, reference: { kind: 'artifact', id: 'file:sha256:' + sha256, path, bytes: 42,
    sha256, environmentKind: 'local', environmentId: 'local', environmentFingerprint: 'memory-only' } }
  const report = { id: 'report-' + id, ticketId, kind: 'ready', assignmentId: assignment.id, sessionId: assignment.sessionId,
    directionVersion: 1, createdAt: Date.now(), result: 'Checked.', evidence: 'Measured ' + path, artifacts: verified ? [file] : [] }
  await tx.insert('report', ticketId, report)
  await tx.insert('report-history', JSON.stringify(['report-history', ticketId]) + ':' + report.id, report)
  const checkpoint = await recordWorkCheckpoint(tx, { ticketId, stage: 'completed', eventId: report.id,
    assignmentId: assignment.id, decision: report.result, evidence: [report.evidence] })
  await recordResultCheck(tx, { report, checkpoint, officeChecks: [] })
  await tx.insert('job', JSON.stringify(['job', ticketId]) + ':job', { id: 'job', ticketId, assignmentId: assignment.id,
    generation: assignment.generation, state: 'exited', exitCode: 0, finishedAt: Date.now(), resultDelivery: {
      resultVersion: 'job-' + id, notifiedAt: Date.now(), consumed: { assignmentId: assignment.id, generation: assignment.generation,
        sessionId: assignment.sessionId, turnId: 'turn-' + id, at: Date.now() } } })
}

test('goal checks use evidence, retain one handoff across wake and restart, pause business consumption and end permanently', async t => {
  const f = await fixture(t)
  const goal = await f.create()
  assert.deepEqual(await f.create(), goal)
  const subscription = await f.call('report-create', { commandId: 'settlement', title: 'Compatibility review',
    target: goal.target, timezone: 'UTC', when: { kind: 'weekly', weekdays: [1], time: '09:00' } })
  const read = () => f.read(goal.id)
  await f.tick(goal.nextAt)
  let current = await read()
  assert.equal(current.rounds.length, 1, JSON.stringify(current))
  assert.equal(current.rounds[0].criterionId, 'b')
  assert.ok(current.rounds[0].handoffId, JSON.stringify(await f.engine.getSchedule({ instanceId, ruleId: current.rounds[0].ruleId })))
  await f.tick(goal.nextAt + minute)
  assert.equal((await read()).reason, 'WORK_IN_FLIGHT')
  assert.equal((await read()).rounds.length, 1)
  await f.call('goal-control', { goalId: goal.id, action: 'pause', commandId: 'pause', expectedRevision: 1 })
  await f.tx(tx => complete(tx, current, 'b'))
  assert.equal(await f.tx(tx => isExecutionPaused(tx, { ticketId: 'ticket-b' })), true)
  f.restart()
  await f.tick(goal.nextAt + minute * 2)
  assert.equal((await read()).status, 'paused')
  assert.equal((await read()).rounds[0].receipts, undefined)
  await f.call('goal-control', { goalId: goal.id, action: 'resume', commandId: 'resume', expectedRevision: 2 })
  await f.tick(goal.nextAt + minute * 3)
  current = await read()
  assert.equal(current.progress[1].state, 'passed', JSON.stringify(current))
  assert.equal(current.rounds[0].receipts.length, 1)
  assert.ok(current.rounds[0].receipts[0].businessConsumedAt)
  await f.tx(tx => complete(tx, current, 'a'))
  await f.tick(goal.nextAt + minute * 4)
  current = await read()
  await f.tx(tx => complete(tx, current, 'c'))
  await f.tick(goal.nextAt + minute * 5)
  const completed = await read()
  assert.equal(completed.status, 'completed', JSON.stringify(completed))
  assert.equal(completed.rounds.length, 3)
  assert.ok(completed.progress.every(row => row.state === 'passed' && row.reportId && row.resultVersion))
  f.restart()
  await f.tick(goal.nextAt + 86_400_000)
  assert.deepEqual((await read()).rounds, completed.rounds)
  const report = await f.call('report-read', { reportId: subscription.id })
  assert.equal(report.status, 'settled', JSON.stringify(report))
  assert.equal(report.receipts.length, 1)
  assert.equal(report.receipts[0].owner.mainId, current.owner.mainId)
  assert.deepEqual(report.receipts[0].facts.map(fact => fact.status), Array(3).fill('completed'))
  assert.ok(report.receipts[0].facts.every(fact => fact.reportId && fact.resultVersion && fact.workItemId))
  assert.equal(report.receipts[0].cost.status, 'missing')
  await assert.rejects(f.call('goal-control', { goalId: goal.id, action: 'resume', commandId: 'late', expectedRevision: 3 }), { code: 'GOAL_TERMINAL' })
})

test('the last authorized background call can settle its verified result once after resume', async t => {
  const f = await fixture(t)
  const goal = await f.create({ criteria: [step('a')], budget: { period: 'lifetime', maxCalls: 2, foregroundReserve: 1 } })
  await f.tick(goal.nextAt)
  const current = await f.read(goal.id)
  const reservation = await f.budgets.reserve({ provider: 'mock', model: 'main', inputTokens: 10, outputTokens: 10,
    durationMs: 1, lane: 'background', purpose: 'conversation', goalId: goal.id, requestId: 'last-call' })
  await f.call('goal-control', { goalId: goal.id, action: 'pause', commandId: 'pause', expectedRevision: 1 })
  await f.budgets.settle(reservation, undefined, 1)
  await f.tx(tx => complete(tx, current, 'a'))
  await f.tick(current.nextAt)
  assert.equal((await f.read(goal.id)).rounds[0].receipts, undefined)
  f.restart()
  await f.call('goal-control', { goalId: goal.id, action: 'resume', commandId: 'resume', expectedRevision: 2 })
  await f.tick(current.nextAt + minute)
  const settled = await f.read(goal.id)
  assert.equal(settled.status, 'completed')
  assert.equal(settled.budgetState.backgroundRemaining.calls, 0)
  assert.equal(settled.budgetState.remaining.calls, 1)
  assert.equal(settled.rounds[0].status, 'consumed')
  assert.deepEqual(settled.rounds[0].receipts, [{ jobId: 'job', resultVersion: 'job-a', notifiedAt: goal.nextAt,
    workConsumedAt: goal.nextAt, businessConsumedAt: current.nextAt + minute }])
  await f.tick(current.nextAt + 2 * minute)
  assert.deepEqual((await f.read(goal.id)).rounds, settled.rounds)
})

test('budget pressure, stale revisions, unverified reports and manual stop do not authorize duplicate work', async t => {
  const f = await fixture(t)
  const goal = await f.create({ budget: { period: 'day', maxCalls: 2, foregroundReserve: 1 } })
  const request = { provider: 'mock', model: 'main', inputTokens: 10, outputTokens: 10, durationMs: 1,
    lane: 'background', purpose: 'conversation', goalId: goal.id, requestId: 'one' }
  assert.equal((await f.budgets.list()).budgets.find(row => row.id === goal.budgetId).backgroundRemaining.calls, 1)
  const reservation = await f.budgets.reserve(request)
  await f.budgets.settle(reservation, undefined, 1)
  const spent = await f.budgets.list()
  assert.equal(spent.budgets.find(row => row.id === goal.budgetId).backgroundRemaining.calls, 0)
  await assert.rejects(f.budgets.reserve({ ...request, requestId: 'background-blocked' }), { code: 'USAGE_BUDGET_EXCEEDED' })
  assert.equal(await f.budgets.reserve({ ...request, requestId: 'foreground-protected', lane: 'foreground' }), 'foreground-protected')
  await f.budgets.cancel('foreground-protected')
  await f.tick(goal.nextAt)
  assert.equal((await f.read(goal.id)).reason, 'BUDGET_EXHAUSTED')
  assert.equal((await f.read(goal.id)).rounds.length, 0)
  await f.tick(goal.nextAt + 86_400_000)
  const active = await f.read(goal.id)
  await f.tx(tx => complete(tx, active, 'b', false))
  await f.tick(goal.nextAt + 86_400_000 + minute)
  const waiting = await f.read(goal.id)
  assert.equal(waiting.progress[1].state, 'unverified')
  assert.equal(waiting.rounds.length, 1)
  const edited = await f.call('goal-update', { goalId: goal.id, commandId: 'update', expectedRevision: 1, criteria: [step('x')] })
  assert.equal(edited.revision, 2)
  assert.equal(await f.tx(tx => isExecutionPaused(tx, { ticketId: 'ticket-b' })), true)
  await f.call('goal-control', { goalId: goal.id, action: 'stop', commandId: 'stop', expectedRevision: 1 })
  f.restart()
  await f.tick(goal.nextAt + 2 * 86_400_000)
  const stopped = await f.read(goal.id)
  assert.equal(stopped.status, 'stopped')
  assert.equal(stopped.rounds.length, 1)
})

test('manual stop and expiry during a pause settle goal reports at the original cutoff after downtime', async t => {
  const f = await fixture(t)
  const day = 86_400_000
  const stopped = await f.create()
  const expiring = await f.create({ commandId: 'expiring', stopAt: f.start + day + 2 * minute })
  const subscribe = goal => f.call('report-create', { commandId: 'daily-' + goal.id, target: goal.target,
    title: 'Compatibility review', timezone: 'UTC', when: { kind: 'daily', time: '13:00' } })
  const stoppedReport = await subscribe(stopped)
  const expiredReport = await subscribe(expiring)
  await f.tick(stopped.nextAt)
  await f.call('goal-control', { goalId: stopped.id, action: 'stop', commandId: 'stop', expectedRevision: 1 })
  await f.call('goal-control', { goalId: expiring.id, action: 'pause', commandId: 'pause', expectedRevision: 1 })
  f.restart()
  await f.tick(expiring.stopAt + minute)
  const read = report => f.call('report-read', { reportId: report.id })
  const stoppedReceipt = await read(stoppedReport)
  const expiredReceipts = await read(expiredReport)
  assert.equal(stoppedReceipt.status, 'settled')
  assert.deepEqual(stoppedReceipt.receipts.map(row => [row.to, row.final]), [[stopped.nextAt, true]])
  assert.equal(expiredReceipts.status, 'settled')
  assert.deepEqual(expiredReceipts.receipts.map(row => [row.to, row.final]), [[expiredReport.nextAt, false], [expiring.stopAt, true]])
  f.restart()
  await f.tick(f.start + 5 * day)
  for (const goal of [stopped, expiring]) {
    const current = await f.read(goal.id)
    assert.equal(current.status, 'stopped')
    assert.equal(current.nextAt, undefined)
    assert.equal(current.rounds.length, 1)
  }
  assert.deepEqual(await read(stoppedReport), stoppedReceipt)
  assert.deepEqual(await read(expiredReport), expiredReceipts)
})

test('periodic Main reports reconcile missing local days and weeks across DST without another execution', async t => {
  const f = await fixture(t)
  const daily = await f.call('report-create', { commandId: 'days', title: 'Project changes', target,
    timezone: 'America/New_York', when: { kind: 'daily', time: '09:00' } })
  const weekly = await f.call('report-create', { commandId: 'weeks', title: 'Review status', target,
    timezone: 'America/New_York', when: { kind: 'weekly', weekdays: [1], time: '09:00' } })
  const wake = Date.UTC(2026, 2, 17, 16)
  await f.tick(wake)
  f.restart()
  await f.tick(wake)
  const days = (await f.call('report-read', { reportId: daily.id })).receipts
  const weeks = (await f.call('report-read', { reportId: weekly.id })).receipts
  assert.equal(days.length, 11)
  assert.equal(weeks.length, 2)
  assert.equal(new Set([...days, ...weeks].map(row => row.messageId)).size, 13)
  assert.equal(new Set([...days, ...weeks].map(row => row.owner.mainId)).size, 1)
  assert.equal(days[1].to - days[1].from, 23 * 3_600_000)
  assert.equal(days.every(day => day.facts.length === 0 && day.cost.status === 'missing'), true)
  const messages = await f.tx(tx => tx.list('main-message', 100))
  assert.equal(messages.length, 13)
  assert.ok(messages.every(message => /No verified changes/u.test(message.text)))
  assert.equal((await f.engine.listSchedules({ instanceId })).items.length, 0)
  assert.equal((await f.tx(tx => tx.list('main-source-handoff', 100))).length, 0)
  await assert.rejects(f.call('report-create', { commandId: 'send', title: 'Unapproved', target,
    timezone: 'UTC', when: { kind: 'daily', time: '09:00' }, external: { sourceEventId: 'old', approved: true } }),
  { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('periodic external reports reconcile an uncertain receipt and recheck the exact source before the next send', async t => {
  const sent = []
  const reconciled = []
  const channel = {
    deliverSourceReply: async (reply, context) => {
      sent.push({ reply, key: context.idempotencyKey })
      return { type: 'unknown', reason: 'RECEIPT_PENDING' }
    },
    reconcileSourceReply: async (reply, context) => {
      reconciled.push({ reply, key: context.idempotencyKey })
      return { type: 'success' }
    },
  }
  const f = await fixture(t, channel)
  const sourceInstanceId = 'feishu:team:room'
  const event = { id: 'native-event', instanceId, source: { kind: 'feishu', sourceInstanceId, actorId: 'adapter' },
    threadId: 'thread', objectId: 'message:om_42', type: 'created', authorId: 'recipient', authorKind: 'human', addressing: 'direct',
    version: { order: 'sequence', value: '1' } }
  const projection = JSON.stringify([instanceId, 'feishu', sourceInstanceId, event.threadId, event.objectId])
  await f.tx(async tx => {
    const workspace = await tx.get('workspace-registry', target.workspaceId)
    await tx.replace('workspace-registry', workspace.id, { ...workspace,
      sources: [{ id: 'channel', kind: 'feishu', sourceInstanceId, threadId: event.threadId }] })
    await tx.insert('source-event', event.id, event)
    await tx.insert('source-object', projection, { state: 'current', eventId: event.id })
    await tx.insert('policy-state', JSON.stringify(['policy-state', sourceInstanceId]), { configuration: { allowedRequesterIds: ['recipient'] } })
  })
  const report = await f.call('report-create', { commandId: 'authorized', title: 'Changes', target, timezone: 'UTC',
    when: { kind: 'daily', time: '13:00' }, external: { sourceEventId: event.id, approved: true } })
  const read = () => f.call('report-read', { reportId: report.id })
  await f.tick(report.nextAt)
  await f.engine.effects.drain()
  assert.equal(sent.length, 1)
  const first = (await read()).receipts[0].external
  assert.equal(first.state, 'unknown')
  await f.engine.effects.reconcile(first.effectId, first.generation)
  assert.equal(sent.length, 1)
  assert.equal(reconciled[0].key, sent[0].key)
  assert.deepEqual(sent[0].reply.destination, { sourceInstanceId, actorId: 'recipient', threadId: event.threadId, eventId: event.objectId })
  assert.equal((await read()).receipts[0].external.state, 'sent')
  await f.tick(report.nextAt + 86_400_000)
  await f.tx(tx => tx.replace('source-object', projection, { state: 'deleted', eventId: event.id }))
  await f.engine.effects.drain()
  assert.equal(sent.length, 1)
  assert.equal((await read()).receipts[1].external.state, 'dropped')
})
