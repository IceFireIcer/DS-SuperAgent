import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ExecutionPauses, isExecutionPaused } from '../dist/execution-pauses.js'
import { Engine } from '../dist/index.js'
import { OperationPolicy } from '../dist/operation-policy.js'
import { scheduledOccurrenceKey } from '../dist/product-schedules.js'
import { SqliteStorage } from '../dist/storage.js'
import { UsageBudgets } from '../dist/usage-budgets.js'

const instanceId = 'local'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'wo13-pauses-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => {
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const pauses = new ExecutionPauses(storage, instanceId)
  const set = (commandId, scope, paused, expectedRevision, targetId) => pauses.dispatch('execution-pause-set', {
    instanceId, commandId, scope, paused, expectedRevision, ...(targetId ? { targetId } : {}),
  })
  const held = scope => storage.transaction(instanceId, tx => isExecutionPaused(tx, scope))
  return { storage, pauses, set, held }
}

async function seed(tx) {
  await tx.insert('workspace-registry', 'project-x', { id: 'project-x', name: 'Example', environmentIds: ['local'], root: 'private-path' })
  await tx.insert('work-brief', 'brief', { id: 'brief', instanceId, workspace: { projectId: 'project-x' }, goal: 'Check both packages.' })
  for (const id of ['one', 'two']) {
    const link = { workBriefId: 'brief', workItemId: `item-${id}`, ticketId: id }
    await tx.insert('work-item', link.workItemId, { id: link.workItemId, workBriefId: 'brief', goal: `Check ${id}` })
    await tx.insert('work-ticket', id, link)
    await tx.insert('work-item-ticket', link.workItemId, link)
    await tx.insert('ticket', id, { id, instanceId, state: 'open', triggerId: `trigger-${id}` })
    await tx.insert('trigger', `trigger-${id}`, { source: { kind: 'desktop' }, text: 'private-trigger',
      ...(id === 'one' ? { proactive: { runId: 'run' } } : {}) })
  }
}

test('work, project, automation and all persist and resume independently with accepted work identity', async t => {
  const { storage, set, held } = await fixture(t)
  await storage.transaction(instanceId, seed)
  await set('item', 'work', true, 0, 'item-one')
  assert.equal(await held({ ticketId: 'one' }), true)
  assert.equal(await held({ ticketId: 'two' }), false)
  assert.equal(await held({ workBriefId: 'brief' }), false)
  await set('project', 'project', true, 0, 'project-x')
  assert.equal(await held({ ticketId: 'two', projectId: 'project-y' }), true)
  assert.equal(await held({ workBriefId: 'brief' }), true)
  assert.equal(await held({ projectId: 'project-y' }), false)
  await set('automation', 'background', true, 0)
  assert.equal(await held({ background: true }), true)
  assert.equal(await held({}), false)
  await set('all', 'all', true, 0)
  assert.equal(await held({}), true)
  assert.equal(await storage.transaction('other', tx => isExecutionPaused(tx, { ticketId: 'one', background: true })), false)

  const reopened = await storage.reconnect()
  try {
    const service = new ExecutionPauses(reopened, instanceId)
    const { work, projects } = await service.dispatch('execution-pause-list', { instanceId })
    assert.deepEqual(projects, [{ id: 'project-x', name: 'Example' }])
    assert.deepEqual(work.find(item => item.ticketId === 'one').pausedBy.map(layer => layer.scope), ['all', 'background', 'project', 'work'])
    assert.deepEqual(work.find(item => item.ticketId === 'two').pausedBy.map(layer => layer.scope), ['all', 'project'])
    await service.dispatch('execution-pause-set', { instanceId, commandId: 'lift-all', scope: 'all', paused: false, expectedRevision: 1 })
  } finally { await reopened.close() }
  assert.equal(await held({}), false)
  assert.equal(await held({ workItemId: 'item-two' }), true)
  await set('lift-project', 'project', false, 1, 'project-x')
  assert.equal(await held({ ticketId: 'two' }), false)
  await set('lift-item', 'work', false, 1, 'item-one')
  assert.equal(await held({ ticketId: 'one', background: false }), true)
  await storage.transaction(instanceId, async tx => {
    await tx.insert('work-input', 'scheduled', { ticketId: 'two', association: { source: { kind: 'schedule' } } })
    await tx.insert('pending-input', 'pending', { ticketId: 'two', inputId: 'scheduled' })
  })
  assert.equal(await held({ ticketId: 'two', inputId: 'scheduled' }), true)
  assert.equal(await held({ ticketId: 'two' }), false)
  const mixed = (await new ExecutionPauses(storage, instanceId).list()).work.find(item => item.ticketId === 'two')
  assert.equal(mixed.scheduledPause, true)
  assert.deepEqual(mixed.pausedBy, [])
  await set('lift-automation', 'background', false, 1)
  assert.equal(await held({ ticketId: 'one' }), false)
  await set('ticket', 'work', true, 0, 'one')
  assert.equal(await held({ workItemId: 'item-one' }), true)
  assert.equal(await held({ workItemId: 'item-two' }), false)
  await set('brief', 'work', true, 0, 'brief')
  assert.equal(await held({ ticketId: 'two' }), true)
})

test('a scheduled Main brief is background before the first Ticket, while human handoffs stay foreground', async t => {
  const { storage, pauses, set, held } = await fixture(t)
  await storage.transaction(instanceId, async tx => {
    for (const sourceInstanceId of ['schedule:daily', 'im:human']) {
      const id = `brief-${sourceInstanceId}`
      await tx.insert('main-source-handoff', sourceInstanceId, { sourceInstanceId })
      await tx.insert('work-brief', id, { id, instanceId, sourceHandoffId: sourceInstanceId, goal: id })
      await tx.insert('work-receipt', id, { workBriefId: id, status: 'routing' })
    }
  })
  await set('automation', 'background', true, 0)
  assert.equal(await held({ workBriefId: 'brief-schedule:daily' }), true)
  assert.equal(await held({ workBriefId: 'brief-im:human' }), false)
  const scheduled = (await pauses.list()).work.filter(item => item.pausedBy.length)
  assert.deepEqual(scheduled.map(item => item.targetId), ['brief-schedule:daily'])
  await set('hold-before-split', 'work', true, 0, 'brief-im:human')
  await storage.transaction(instanceId, async tx => {
    await tx.insert('work-split', 'brief-im:human', { itemIds: ['new-item'] })
    await tx.insert('work-item', 'new-item', { id: 'new-item', workBriefId: 'brief-im:human', goal: 'New task' })
    await tx.insert('work-receipt', 'new-item', { workBriefId: 'brief-im:human', workItemId: 'new-item', status: 'routing' })
  })
  assert.equal(await held({ workItemId: 'new-item' }), true)
  assert.equal((await pauses.list()).work.find(item => item.targetId === 'new-item').pausedBy[0].targetId, 'brief-im:human')
})

test('background pauses report active scheduled targets and retain independent work pauses', async t => {
  const { storage, pauses, set } = await fixture(t)
  const schedule = (ruleId, target, status = 'active') => ({
    ruleId, instanceId, title: `Schedule ${ruleId}`, text: 'private scheduled content', timezone: 'UTC',
    when: { kind: 'every', minutes: 30 }, target, authorizedBy: 'owner', status, createdAt: 1, updatedAt: 1,
  })
  await storage.transaction(instanceId, async tx => {
    await seed(tx)
    await tx.insert('product-schedule', 'main-rule', schedule('main-rule', { kind: 'main' }))
    await tx.insert('product-schedule', 'proactive-rule', schedule('proactive-rule', { kind: 'proactive' }))
    await tx.insert('product-schedule', 'work-rule', schedule('work-rule', {
      kind: 'work', workItemId: 'item-one', ticketId: 'one',
    }))
    await tx.insert('product-schedule', 'cancelled-rule', schedule('cancelled-rule', { kind: 'main' }, 'cancelled'))
    for (const [ruleId, status, attempts] of [['queued', 'pending', 0], ['retry', 'failed', 2],
      ['exhausted', 'failed', 3], ['delivered', 'accepted', 1]]) {
      const rule = schedule(ruleId, { kind: 'main' }, 'completed')
      await tx.insert('product-schedule', ruleId, { ...rule, when: { kind: 'at', at: 10 } })
      await tx.insert('product-schedule-occurrence', scheduledOccurrenceKey(ruleId, 10), {
        ruleId, dueAt: 10, status, attempts, ticketIds: [], updatedAt: 11,
      })
    }
  })
  await set('background', 'background', true, 0)
  await set('work-one', 'work', true, 0, 'item-one')

  let result = await pauses.list()
  let schedules = new Map(result.schedules.map(item => [item.ruleId, item]))
  assert.deepEqual(schedules.get('main-rule').pausedBy.map(layer => layer.scope), ['background'])
  assert.deepEqual(schedules.get('proactive-rule').pausedBy.map(layer => layer.scope), ['background'])
  assert.deepEqual(schedules.get('work-rule').pausedBy.map(layer => layer.scope), ['background', 'work'])
  assert.deepEqual(schedules.get('queued').pausedBy.map(layer => layer.scope), ['background'])
  assert.deepEqual(schedules.get('retry').pausedBy.map(layer => layer.scope), ['background'])
  assert.equal(schedules.has('exhausted'), false)
  assert.equal(schedules.has('delivered'), false)
  assert.equal(schedules.has('cancelled-rule'), false)
  assert.doesNotMatch(JSON.stringify(result), /private scheduled content/u)

  await set('resume-background', 'background', false, 1)
  result = await pauses.list()
  schedules = new Map(result.schedules.map(item => [item.ruleId, item]))
  assert.deepEqual(schedules.get('main-rule').pausedBy, [])
  assert.deepEqual(schedules.get('work-rule').pausedBy.map(layer => layer.scope), ['work'])
  await set('resume-work', 'work', false, 1, 'item-one')
})

test('a retry returns the original receipt and a stale or malformed command cannot release another layer', async t => {
  const { pauses, set, held } = await fixture(t)
  const initial = await set('pause', 'all', true, 0)
  const changes = await Promise.allSettled([set('lift-a', 'all', false, 1), set('lift-b', 'all', false, 1)])
  assert.equal(changes.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(changes.find(result => result.status === 'rejected').reason.code, 'CONFIG_REVISION_CONFLICT')
  assert.deepEqual(await set('pause', 'all', true, 0), initial)
  assert.equal(await held({}), false)
  await assert.rejects(set('pause', 'background', true, 0), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(set('stale', 'all', true, 0), { code: 'CONFIG_REVISION_CONFLICT' })
  await assert.rejects(set('extra', 'background', true, 0, 'x'), { code: 'INVALID_INPUT' })
  await assert.rejects(set('missing', 'work', true, 0), { code: 'INVALID_INPUT' })
  await assert.rejects(set('unknown', 'project', true, 0, 'project-missing'), { code: 'NOT_FOUND' })
  await assert.rejects(set('invalid', 'all', 'false', 2), { code: 'INVALID_INPUT' })
  await assert.rejects(pauses.dispatch('execution-pause-list', { instanceId: 'another' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(pauses.dispatch('execution-pause-set', { instanceId, commandId: 'force', scope: 'all',
    expectedRevision: 2, paused: false, resumeStopped: true }), { code: 'INVALID_INPUT' })
  assert.equal((await set('again', 'all', true, 2)).revision, 3)
  assert.equal(await held({}), true)
})

test('observations retain unconfirmed external outcomes and project only safe identifiers and states', async t => {
  const { storage, pauses, set } = await fixture(t)
  await storage.transaction(instanceId, async tx => {
    await seed(tx)
    const base = { ticketId: 'one', command: 'private-command', output: 'private-output' }
    await tx.insert('job', 'a', { ...base, id: 'local', state: 'running' })
    await tx.insert('job', 'b', { ...base, id: 'remote', environmentKind: 'remote', state: 'cancelled', remote: { rangeSettled: false } })
    await tx.insert('job', 'c', { ...base, id: 'finished', state: 'exited' })
    await tx.insert('browser-operation', 'step', { ...base, id: 'step', state: 'pending' })
    await tx.insert('worker-mcp-call', 'call', { ...base, id: 'call', state: 'unknown' })
    await tx.insert('subagent', 'child', { ...base, id: 'child', state: 'cancelling' })
    await tx.insert('effect', 'send', { id: 'send', stream: 'outbox', state: 'unknown', payload: base })
    await tx.insert('operation-policy', 'execution:action', { state: 'running', approvalId: 'approval' })
    await tx.insert('operation-policy', 'approval:approval', { request: base })
    await tx.insert('operation-receipt', 'receipt:remote', { source: 'remote', operationId: 'remote-op',
      ticketId: 'one', jobId: 'remote', state: 'running' })
    await tx.insert('operation-receipt', 'receipt:send', { source: 'github', operationId: 'outbound-op',
      ticketId: 'one', effectId: 'send', state: 'unknown' })
    await tx.insert('operation-receipt', 'receipt:policy', { source: 'policy', operationId: 'policy-op',
      ticketId: 'two', state: 'unknown', request: base })
    await tx.insert('proactive-run', 'run', { id: 'run', state: 'running', text: 'private-body' })
  })
  await set('pause', 'all', true, 0)
  const result = await pauses.list()
  assert.equal(result.truncated, false)
  assert.doesNotMatch(JSON.stringify(result), /private-|finished/u)
  assert.equal(result.inFlight.length, 9)
  assert.deepEqual(Object.fromEntries(result.inFlight.filter(item => item.id !== 'policy-op').map(item => [item.kind, item.state])), {
    job: 'running', 'remote-job': 'unknown', browser: 'pending', mcp: 'unknown', subagent: 'cancelling', delivery: 'unknown',
    operation: 'running', proactive: 'running',
  })
  assert.equal(result.inFlight.find(item => item.id === 'action').ticketId, 'one')
  assert.deepEqual(result.inFlight.find(item => item.id === 'policy-op'), { kind: 'operation', id: 'policy-op', ticketId: 'two', state: 'unknown' })
  await storage.transaction(instanceId, async tx => {
    const job = await tx.get('job', 'b')
    assert.equal(job.state, 'cancelled')
    await tx.replace('job', 'b', { ...job, remote: { rangeSettled: true } })
    await tx.replace('operation-receipt', 'receipt:remote', { source: 'remote', jobId: 'remote', state: 'applied' })
  })
  assert.equal((await pauses.list()).inFlight.some(item => item.id === 'remote'), false)
})

test('resuming pause layers does not clear a manual stop or claim unconfirmed cancellation', async t => {
  const { storage, pauses, set } = await fixture(t)
  await storage.transaction(instanceId, async tx => {
    await seed(tx)
    const ticket = await tx.get('ticket', 'one')
    await tx.replace('ticket', 'one', { ...ticket, constraint: { kind: 'stopped', stopId: 'stop-one', reason: 'user-stop' } })
    await tx.insert('stop-head', JSON.stringify(['stop-head', 'one']), { stopId: 'stop-one' })
    await tx.insert('stop-state', 'stop-one', { id: 'stop-one', ticketId: 'one', state: 'stopping',
      pendingDeviceConfirmation: true })
  })
  await set('work', 'work', true, 0, 'item-one')
  await set('all', 'all', true, 0)
  await set('resume-all', 'all', false, 1)
  await set('resume-work', 'work', false, 1, 'item-one')

  const ticket = await storage.transaction(instanceId, tx => tx.get('ticket', 'one'))
  const stop = await storage.transaction(instanceId, tx => tx.get('stop-state', 'stop-one'))
  const work = (await pauses.list()).work.find(item => item.ticketId === 'one')
  assert.deepEqual(ticket.constraint, { kind: 'stopped', stopId: 'stop-one', reason: 'user-stop' })
  assert.equal(stop.resumedAt, undefined)
  assert.deepEqual(work.manualStop, { cancellationConfirmed: false })
  assert.deepEqual(work.pausedBy, [])
})

test('resuming after authorization changes and budget settlement keeps the current limits', async t => {
  const { storage, set, held } = await fixture(t)
  const policy = new OperationPolicy(storage, instanceId)
  const budgets = new UsageBudgets(storage, instanceId, [], () => Date.UTC(2026, 0, 1, 12))
  const operation = { capability: 'github', resource: 'owner/repo', action: 'comment' }
  const request = { provider: 'mock', model: 'local', lane: 'foreground', purpose: 'conversation',
    inputTokens: 10, outputTokens: 20, durationMs: 1000 }
  await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'limit', id: 'day',
    expectedRevision: 0, level: 'global', period: 'day', limits: { calls: 1 } })
  const reservation = await budgets.reserve({ ...request, requestId: 'in-flight' })
  await set('hold', 'all', true, 0)
  await policy.dispatch('operation-policy-save', { instanceId, commandId: 'deny', id: 'comments',
    expectedRevision: 0, level: 'global', decision: 'deny', ...operation })
  await budgets.settle(reservation, undefined, 100)
  await set('resume', 'all', false, 1)

  assert.equal(await held({}), false)
  assert.equal((await policy.authorize({ ...operation, operationId: 'comment-1' })).decision, 'deny')
  await assert.rejects(budgets.reserve({ ...request, requestId: 'after-resume' }), { code: 'USAGE_BUDGET_EXCEEDED' })
})

test('Engine leaves paused dispatch and follow-ups pending without spending attempts or holding a sibling', async t => {
  const { storage, set } = await fixture(t)
  await storage.transaction(instanceId, seed)
  const dispatched = []
  const engine = new Engine(storage, instanceId, { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] })
  const handler = { execute: async effect => {
    dispatched.push(effect.key)
    return { type: 'success' }
  } }
  engine.effects.configure({ notice: handler, relay: handler })
  try {
    await set('hold', 'work', true, 0, 'item-one')
    await set('hold-schedules', 'background', true, 0)
    await storage.transaction(instanceId, async tx => {
      await engine.effects.enqueue(tx, { key: 'dispatch', stream: 'notice', scope: 'router:one',
        payload: { type: 'request-accepted', ticketId: 'one' } })
      await engine.effects.enqueue(tx, { key: 'followup:input', stream: 'relay', scope: 'one',
        payload: { ticketId: 'one', inputId: 'input' } })
      await engine.effects.enqueue(tx, { key: 'sibling', stream: 'notice', scope: 'router:two',
        payload: { type: 'request-accepted', ticketId: 'two' } })
      await tx.insert('work-input', 'scheduled', { ticketId: 'two', association: { source: { kind: 'schedule' } } })
      await engine.effects.enqueue(tx, { key: 'followup:scheduled', stream: 'relay', scope: 'two',
        payload: { ticketId: 'two', inputId: 'scheduled' } })
    })
    await engine.effects.drain()
    assert.deepEqual(dispatched, ['sibling'])
    assert.deepEqual((await engine.effects.list()).items.map(item => [item.key, item.attempts]),
      [['dispatch', 0], ['followup:input', 0], ['followup:scheduled', 0]])
    await set('lift-schedules', 'background', false, 1)
    await engine.effects.drain()
    assert.deepEqual(dispatched, ['sibling', 'followup:scheduled'])
    assert.deepEqual((await engine.effects.list()).items.map(item => [item.key, item.attempts]), [['dispatch', 0], ['followup:input', 0]])
    await set('lift', 'work', false, 1, 'item-one')
    await engine.effects.drain()
    await engine.effects.drain()
    assert.deepEqual(dispatched.toSorted(), ['dispatch', 'followup:input', 'followup:scheduled', 'sibling'])
  } finally { await engine.effects.stop() }
})
