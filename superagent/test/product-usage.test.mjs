import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { createProductHost, NativeSessions } from '../dist/index.js'
import { priceCall, ProductUsage, productUsageRate } from '../dist/product-usage.js'
import { SqliteStorage } from '../dist/storage.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'

const usage = totalTokens => ({ calls: Number(totalTokens > 0), reportedCalls: Number(totalTokens > 0), inputTokens: totalTokens, outputTokens: 0,
  cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens })

function storage(records) {
  return {
    async transaction(instanceId, operation) {
      return operation({
        instanceId,
        async get(kind, id) { return records.get(`${instanceId}:${kind}:${id}`) },
        async scan(kind, { limit, after } = {}) {
          const items = [...records]
            .filter(([key]) => key.startsWith(`${instanceId}:${kind}:`))
            .map(([key, value]) => ({ id: key.slice(`${instanceId}:${kind}:`.length), value }))
            .filter(item => after === undefined || item.id > after)
            .sort((left, right) => left.id.localeCompare(right.id))
          const page = items.slice(0, limit)
          return { items: page, ...(items.length > limit ? { cursor: page.at(-1).id } : {}) }
        },
      })
    },
  }
}

test('usage is grouped by role and the exact Router and Worker Session ranges for each work item', async () => {
  const records = new Map()
  const put = (kind, id, value) => records.set(`private:${kind}:${id}`, { instanceId: 'private', ...value })
  put('role-config-use-meta', JSON.stringify(['role-config-use-meta']), { sequence: 3 })
  const useKey = sequence => `${JSON.stringify(['role-config-use-recent'])}:${String(sequence).padStart(16, '0')}`
  put('role-config-use-recent', useKey(1), { sessionId: 'main-session', role: 'main', createdAt: 1 })
  put('role-config-use-recent', useKey(2), { sessionId: 'router-session', role: 'router', createdAt: 2 })
  put('role-config-use-recent', useKey(3), { sessionId: 'worker-session', role: 'worker', createdAt: 3 })
  put('work-brief', 'brief-1', { id: 'brief-1', mainId: 'main-1',
    routerSessionId: 'router-session', goal: 'Fix the parser.' })
  put('work-router-turn', 'turn-1', { id: 'turn-1', workBriefId: 'brief-1', sessionId: 'router-session',
    startSeq: 10, endSeq: 12, phase: 'route', status: 'completed', createdAt: 2 })
  put('work-item', 'item-1', { id: 'item-1', workBriefId: 'brief-1', goal: 'Fix the parser.' })
  put('work-ticket', 'ticket-1', { ticketId: 'ticket-1', workBriefId: 'brief-1', workItemId: 'item-1' })
  put('assignment', 'ticket-1', { id: 'assignment-1', ticketId: 'ticket-1', sessionId: 'worker-session',
    state: 'ended', generation: 'generation-1', sessionStartSeq: 5, sessionEndSeq: 8, createdAt: 3 })
  const sessions = {
    async readUsageSnapshot(sessionId, { ranges }) {
      const points = sessionId === 'main-session' ? [[1, 5]]
        : sessionId === 'router-session' ? [[9, 2], [10, 3], [12, 4], [13, 7]]
          : [[4, 1], [5, 2], [8, 4], [9, 8]]
      const inRange = new Map(ranges.map(range => [range.id, usage(0)]))
      const total = usage(0)
      for (const [seq, tokens] of points) {
        for (const key of ['calls', 'reportedCalls']) total[key]++
        for (const key of ['inputTokens', 'totalTokens']) total[key] += tokens
        const matching = ranges.filter(range => seq >= range.startSeq && seq <= range.endSeq)
        if (matching.length === 1) {
          const target = inRange.get(matching[0].id)
          for (const key of ['calls', 'reportedCalls']) target[key]++
          for (const key of ['inputTokens', 'totalTokens']) target[key] += tokens
        }
      }
      return { status: 'available', eventCount: points.length, usage: total,
        ranges: [...inRange].map(([id, value]) => ({ id, usage: value })) }
    },
  }

  const report = await new ProductUsage(storage(records), 'private', sessions).read()
  assert.deepEqual(Object.fromEntries(Object.entries(report.roles).map(([role, value]) => [role, value.totalTokens])),
    { main: 5, router: 16, worker: 15 })
  assert.equal(report.works.find(item => item.id === 'item:item-1').total.totalTokens, 6)
  assert.equal(report.planning.find(item => item.id === 'brief:brief-1').total.totalTokens, 7)
  assert.equal(report.unattributed.totalTokens, 23)
  assert.equal(report.coverage.status, 'available')
})

test('usage reports omitted Sessions and source scan budgets instead of treating partial totals as complete', async () => {
  const records = new Map()
  records.set(`private:role-config-use-meta:${JSON.stringify(['role-config-use-meta'])}`, { sequence: 3 })
  for (let index = 1; index <= 3; index++) records.set(`private:role-config-use-recent:${JSON.stringify(['role-config-use-recent'])}:${String(index).padStart(16, '0')}`, {
    instanceId: 'private', sessionId: `session-${index - 1}`, role: index === 1 ? 'main' : 'worker', createdAt: index,
  })
  let readCount = 0
  const sessions = { async readUsageSnapshot(sessionId) {
    readCount++
    return sessionId === 'session-2' ? { status: 'over-budget', eventCount: 50001 }
      : { status: 'available', eventCount: 1, usage: usage(2), ranges: [] }
  } }
  const report = await new ProductUsage(storage(records), 'private', sessions,
    { maxSessions: 1, maxRoleUses: 2 }).read()
  assert.equal(readCount, 1)
  assert.equal(report.coverage.status, 'unavailable')
  assert.equal(report.coverage.includedSessions, 0)
  assert.equal(report.coverage.omittedSessions, 2)
  assert.equal(report.coverage.omittedRoleUses, 1)
  assert.equal(report.coverage.overBudgetSessions, 1)
  assert.equal(report.roles.worker.status, 'unavailable')
})

function usageFixture() {
  const records = new Map()
  const put = (kind, id, value) => records.set(`private:${kind}:${id}`, { instanceId: 'private', ...value })
  let sequence = 0
  const use = (sessionId, role) => {
    sequence++
    put('role-config-use-meta', JSON.stringify(['role-config-use-meta']), { sequence })
    put('role-config-use-recent', `${JSON.stringify(['role-config-use-recent'])}:${String(sequence).padStart(16, '0')}`,
      { sessionId, role, createdAt: sequence })
  }
  return { put, use, store: storage(records) }
}

const price = { provider: 'mock', model: 'priced', currency: 'USD', basis: 'Mock rates v1', inputPerMillion: 2, outputPerMillion: 6 }
const time = Date.UTC(2026, 11, 1)
const call = (seq, tokens, extra = {}) => ({ seq, at: time + seq, provider: 'mock', model: 'priced', usage: usage(tokens), ...extra })

test('usage exposes only the accepted proactive Ticket with a matching source and current reader', async () => {
  const { put, store } = usageFixture()
  const run = { id: 'run-a', mode: 'auto', ruleId: 'rule', ruleRevision: 3, sourceInstanceId: 'calendar',
    eventId: 'event', createdAt: time, isolatedDirectory: 'isolation' }
  const link = { runId: run.id, ruleId: run.ruleId, ruleRevision: run.ruleRevision, sourceInstanceId: run.sourceInstanceId,
    eventId: run.eventId, ticketId: 'ticket-proactive', status: 'accepted', routerSessionId: 'router', updatedAt: time }
  const origin = { runId: run.id, ticketId: link.ticketId }
  const trigger = { id: 'trigger', source: { actorId: 'owner' }, eventId: run.eventId,
    proactive: { runId: run.id, sourceInstanceId: run.sourceInstanceId, sourceEventId: run.eventId, ruleRevision: 3 } }
  put('proactive-run', run.id, run)
  put('proactive-work', run.id, link)
  put('proactive-work-source', run.eventId, origin)
  put('ticket', link.ticketId, { id: link.ticketId, triggerId: trigger.id })
  put('trigger', trigger.id, trigger)
  const sessions = { async readUsageSnapshot() { return { status: 'available', calls: [call(1, 8)] } } }
  const options = { canObserveProactive: () => true, canReadTicket: entry => entry.source.actorId === 'owner' }
  const read = (overrides = {}) => new ProductUsage(store, 'private', sessions, { ...options, ...overrides }).read(true)
  const report = await read()
  assert.equal(report.byWork[0].ticketId, link.ticketId)
  assert.equal(report.planning[0].ticketId, link.ticketId)
  assert.equal(report.total.totalTokens, 16)
  assert.doesNotMatch(JSON.stringify(report.hourly), /ticket-proactive|run-a/u)
  const withheld = async options => assert.doesNotMatch(JSON.stringify(await read(options)), /ticket-proactive/u)
  await withheld({ canReadTicket: undefined })
  await withheld({ canObserveProactive: () => false })
  put('proactive-work-source', run.eventId, { ...origin, runId: 'other' })
  await withheld()
  put('proactive-work-source', run.eventId, origin)
  put('trigger', trigger.id, { ...trigger, source: { actorId: 'changed' } })
  await withheld()
  put('trigger', trigger.id, { ...trigger, proactive: { ...trigger.proactive, runId: 'other' } })
  await withheld()
  put('trigger', trigger.id, { ...trigger, proactive: { ...trigger.proactive, sourceEventId: 'other' } })
  await withheld()
  put('trigger', trigger.id, trigger)
  put('proactive-work', run.id, { ...link, status: 'routing' })
  await withheld()
})

test('work usage keeps a split total at the brief and checks both directions of the selected Ticket link', async () => {
  const { put, store } = usageFixture()
  const brief = { id: 'b', mainId: 'owner', sourceEventId: 'event', goal: 'Shared title' }
  const link = { workBriefId: 'b', workItemId: 'i', ticketId: 'ticket-item' }
  put('work-brief', 'b', brief)
  const item = { id: 'i', workBriefId: 'b', sourceEventId: brief.sourceEventId, goal: 'Shared title' }
  put('work-item', 'i', item)
  put('work-ticket', link.ticketId, link)
  put('work-item-ticket', 'i', link)
  const split = { workBriefId: 'b', sourceEventId: brief.sourceEventId, itemIds: ['i', 'j'] }
  put('work-split', 'b', split)
  put('work-receipt', 'i', { ...link, status: 'accepted' })
  put('ticket', link.ticketId, { id: link.ticketId, triggerId: 'origin' })
  put('trigger', 'origin', { id: 'origin', source: { actorId: 'owner' }, eventId: 'event' })
  put('auxiliary-usage', 'entry', { id: 'entry', purpose: 'summary', lane: 'background', ...link, ...call(1, 9) })
  const service = new ProductUsage(store, 'private', undefined, { canObserve: () => true, canReadTicket: () => true })
  const report = await service.read(true)
  assert.equal(report.byWork[0].ticketId, undefined)
  assert.equal(report.works[0].ticketId, link.ticketId)
  put('work-split', 'b', { ...split, itemIds: ['i'] })
  assert.equal((await service.read()).byWork[0].ticketId, link.ticketId)
  put('work-item', 'i', { ...item, sourceEventId: 'different' })
  assert.doesNotMatch(JSON.stringify(await service.read()), /ticket-item/u)
  put('work-item', 'i', item)
  put('work-item-ticket', 'i', { ...link, ticketId: 'other' })
  assert.doesNotMatch(JSON.stringify(await service.read()), /ticket-item|other/u)
  put('work-item-ticket', 'i', link)
  put('work-receipt', 'i', { ...link, status: 'routing' })
  assert.doesNotMatch(JSON.stringify(await service.read()), /ticket-item/u)
})

test('reservation and reporting share the exact route, price interval and cache accounting', () => {
  const rates = [{ ...price, to: time }, { ...price, from: time, inputPerMillion: 4, cacheReadPerMillion: 1 }]
  const attempt = call(0, 12, { usage: { ...usage(12), inputTokens: 6, outputTokens: 4, reasoningTokens: 2, cacheReadTokens: 2 } })
  assert.equal(productUsageRate(attempt, rates), rates[1])
  assert.equal(productUsageRate({ ...attempt, at: time - 1 }, rates), rates[0])
  assert.equal(productUsageRate({ ...attempt, provider: 'unconfigured' }, rates), undefined)
  assert.equal(productUsageRate(attempt, [...rates, price]), undefined)
  assert.equal(priceCall(attempt, rates).amount, 0.00005)
  assert.equal(priceCall({ ...attempt, usage: { ...attempt.usage, reportedCalls: 0 }, estimated: true }, rates).amount, 0.00005)
  assert.equal(priceCall({ ...attempt, usage: { ...attempt.usage, reportedCalls: 0 } }, rates), undefined)
})

test('work totals combine generations, subagents and auxiliary charges once and keep unpriced calls visible', async () => {
  const { put, use, store } = usageFixture()
  put('work-brief', 'b', { id: 'b', mainId: 'main', mainSessionId: 'start', mainMessageId: 'input', goal: 'Verify one change.' })
  put('work-item', 'i', { id: 'i', workBriefId: 'b', goal: 'Check the patch.' })
  put('work-ticket', 't', { workBriefId: 'b', workItemId: 'i', ticketId: 't' })
  put('work-router-turn', 'turn', { id: 'turn', workBriefId: 'b', sessionId: 'route', startSeq: 1, endSeq: 3 })
  put('work-update', 'notice', { mainId: 'main', update: { id: 'notice', workBriefId: 'b', workItemId: 'i' } })
  put('main-session-link', 'next', { mainId: 'main', sessionId: 'next' })
  const first = { id: 'a1', ticketId: 't', sessionId: 'worker1', generation: 'g1', sessionStartSeq: 1, sessionEndSeq: 4 }
  const second = { ...first, id: 'a2', sessionId: 'worker2', generation: 'g2' }
  put('assignment-history', 'a1', first)
  put('assignment-history', 'a2', second)
  put('assignment', 't', second)
  put('subagent', 'child', { ticketId: 't', assignmentId: 'a1', generation: 'g1', sessionId: 'child', startedAt: time })
  put('subagent', 'stale', { ticketId: 't', assignmentId: 'a1', generation: 'g2', sessionId: 'wrong-child', startedAt: time })
  use('start', 'main'); use('next', 'main'); use('route', 'router')
  use('worker1', 'worker'); use('worker2', 'worker'); use('worker2', 'worker'); use('child', 'worker')
  const helper = { id: 'summary-1', workBriefId: 'b', lane: 'background', purpose: 'summary', ...call(1, 8),
    cost: { kind: 'actual', amount: 0.03, currency: 'EUR', basis: 'Provider invoice' } }
  put('auxiliary-usage', 'receipt', helper)
  put('auxiliary-usage', 'same-receipt', helper)
  put('auxiliary-usage', 'retry', { ...helper, id: 'summary-2', at: time + 3_600_000 })
  put('auxiliary-usage', 'background', { id: 'classify', at: time, purpose: 'classification', lane: 'background', sessionId: 'classifier' })
  const bySession = {
    start: [call(1, 10, { messageId: 'input' }), call(2, 1, { messageId: 'unrelated', model: 'unknown' })],
    next: [call(1, 10, { messageId: 'main-continue:input:2' }), call(2, 5, { messageId: 'main-update:notice:0' })],
    route: [call(1, 3, { rangeId: 'router:turn' })],
    worker1: [call(1, 4, { rangeId: 'worker:a1', callId: 'request-1' }), call(2, 4, { rangeId: 'worker:a1', callId: 'request-1' })],
    worker2: [call(1, 4, { rangeId: 'worker:a2', callId: 'request-2' }), call(1, 4, { rangeId: 'worker:a2' })],
    child: [call(1, 9, { model: 'unknown' })],
    classifier: [call(1, 0, { usage: { ...usage(0), calls: 1 } })],
  }
  const reads = []
  const sessions = { async readUsageSnapshot(id, options) {
    reads.push([id, options.calls])
    return { status: 'available', calls: bySession[id] }
  } }
  const product = new ProductUsage(store, 'private', sessions, { prices: [price] })
  const report = await product.read(true)
  assert.deepEqual(reads.map(([id]) => id).sort(), Object.keys(bySession).sort())
  assert.ok(reads.every(([, calls]) => calls))
  assert.equal(report.total.totalTokens, 62)
  assert.equal(report.total.calls, 11)
  assert.equal(report.unattributed.totalTokens, 1)
  assert.equal(report.coverage.unattributedCalls, 2)
  assert.equal(report.coverage.duplicateReports, 3)
  assert.equal(report.coverage.missingPriceCalls, 2)
  assert.equal(report.coverage.missingUsageCalls, 1)
  assert.equal(report.coverage.pricedCalls, 8)
  assert.equal(report.cost.status, 'partial')
  assert.equal(report.cost.unknownCalls, 3)
  assert.equal(report.cost.actualCalls, 2)
  assert.equal(report.cost.estimatedCalls, 6)
  assert.equal(report.cost.amounts.find(entry => entry.kind === 'actual').amount, 0.06)
  assert.equal(report.cost.amounts.find(entry => entry.kind === 'actual').currency, 'EUR')
  assert.equal(report.cost.amounts.find(entry => entry.kind === 'estimated').basis, 'Mock rates v1')
  assert.equal(report.cost.amounts.find(entry => entry.kind === 'estimated').amount.toFixed(6), '0.000072')
  assert.equal(report.roles.worker.totalTokens, 8)
  assert.equal(report.roles.subagent.totalTokens, 9)
  assert.equal(report.roles.subagent.cost.status, 'unavailable')
  assert.deepEqual(report.roles.subagent.cost.amounts, [])
  assert.equal(report.byWork[0].total.totalTokens, 61)
  assert.equal(report.byWork[0].roles.main.totalTokens, 25)
  assert.equal(report.byWork[0].purposes.summary.calls, 2)
  assert.equal(report.works[0].total.totalTokens, 22)
  assert.equal(report.lanes.background.calls, 3)
  assert.equal(report.lanes.foreground.calls, 8)
  assert.equal(report.hourly.reduce((sum, row) => sum + row.usage.calls, 0), report.total.calls)
  assert.equal((await product.read(true, { from: time, to: time + 3_600_000 })).total.calls, 10)
  assert.equal((await product.read(true, { from: time + 3_600_000 })).total.calls, 1)
  assert.deepEqual((await product.read()).total, report.total)
  await assert.rejects(product.read(false, { from: time, to: time }), { code: 'INVALID_INPUT' })
})

test('price estimates require matching units and time, keep estimated tokens distinct and never double charge reasoning', async () => {
  const { put, store } = usageFixture()
  const write = (id, extra) => put('auxiliary-usage', id, { id, lane: 'foreground', purpose: 'embedding', ...call(1, 5), ...extra })
  write('split', { usage: { ...usage(10), inputTokens: 4, outputTokens: 3, reasoningTokens: 2, cacheReadTokens: 2, cacheWriteTokens: 1 } })
  write('estimate', { estimated: true })
  write('total-only', { usage: { ...usage(12), inputTokens: 0 } })
  write('no-time', { at: undefined })
  write('expired', { at: time + 100 })
  write('free', { cost: { kind: 'actual', amount: 0, currency: 'USD', basis: 'Invoice' } })
  const rate = { ...price, from: time, to: time + 100, cacheReadPerMillion: 1, cacheWritePerMillion: 4 }
  const product = new ProductUsage(store, 'private', undefined, { prices: [rate] })
  const report = await product.read(true)
  assert.equal(report.total.estimatedCalls, 1)
  assert.equal(report.total.reportedCalls, 5)
  assert.equal(report.cost.unknownCalls, 3)
  assert.equal(report.cost.amounts.find(value => value.kind === 'estimated').amount.toFixed(6), '0.000042')
  assert.equal(report.cost.amounts.find(value => value.kind === 'actual').amount, 0)
  assert.equal(report.coverage.missingTimeCalls, 1)
  assert.equal(report.coverage.status, 'partial')
  assert.equal((await product.read(true, { from: time, to: time + 100 })).total.calls, 4)
  const noCachePrice = await new ProductUsage(store, 'private', undefined, { prices: [{ ...rate, cacheReadPerMillion: undefined }] }).read()
  assert.equal(noCachePrice.cost.unknownCalls, 4)
  const ambiguous = await new ProductUsage(store, 'private', undefined, { prices: [rate, rate] }).read()
  assert.equal(ambiguous.cost.estimatedCalls, 0)
})

test('denied work cannot be recovered from hourly buckets, subtotals, auxiliary receipts or child sessions', async () => {
  const { put, use, store } = usageFixture()
  use('main', 'main'); use('worker', 'worker'); use('child', 'worker')
  put('work-brief', 'private-work', { id: 'private-work', goal: 'Hidden title', mainId: 'hidden', mainSessionId: 'main', mainMessageId: 'hidden-in' })
  put('work-item', 'private-item', { id: 'private-item', workBriefId: 'private-work', goal: 'Hidden item' })
  put('work-ticket', 't', { ticketId: 't', workBriefId: 'private-work', workItemId: 'private-item' })
  put('assignment', 't', { id: 'a', sessionId: 'worker', generation: 'g', ticketId: 't', sessionStartSeq: 1, sessionEndSeq: 2 })
  put('subagent', 'c', { assignmentId: 'a', generation: 'g', ticketId: 't', sessionId: 'child', startedAt: time })
  put('auxiliary-usage', 'helper', { id: 'helper', purpose: 'summary', lane: 'background', workBriefId: 'private-work', ...call(1, 8) })
  put('proactive-run', 'denied', { id: 'denied', mode: 'auto', ruleId: 'hidden-rule', createdAt: time, isolatedDirectory: 'isolated' })
  const reads = []
  const sessions = { async readUsageSnapshot(id) {
    reads.push(id)
    return { status: 'available', calls: [call(1, 500, { messageId: 'hidden-in', rangeId: 'worker:a', model: 'hidden-model' })] }
  } }
  const report = await new ProductUsage(store, 'private', sessions, { canObserve: () => false, canObserveProactive: () => false }).read(true)
  assert.equal(report.total.calls, 0)
  assert.deepEqual(report.byWork, [])
  assert.deepEqual(report.hourly, [])
  assert.doesNotMatch(JSON.stringify(report), /hidden|private-work|private-item/iu)
  assert.equal(reads.includes('child'), false)
  assert.equal(reads.some(id => id.startsWith('proactive-')), false)
})

test('the product Host meters a real delegated child once and denies usage outside the local owner', { timeout: integrationBudget(40_000) }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-product-usage-'))
  const workspaceRoot = join(directory, 'workspace')
  let host, native
  t.after(async () => {
    await host?.close()
    await native?.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await mkdir(workspaceRoot)
  await writeFile(join(workspaceRoot, 'expected.txt'), '17 + 11 = 28\n')
  await mkdir(join(directory, 'data'))
  let childCompletion
  function* respond(request) {
    const text = lastUserText(request)
    const count = completedToolCount(request)
    if (request.model === 'main') {
      if (text.startsWith('[Work update]') || count) yield* textResponse('Acknowledged.')
      else yield* toolResponse('delegate_work', { goal: 'Verify a sum.', constraints: 'Use one child.', acceptanceCriteria: 'Check its answer against expected.txt.' })
    } else if (request.model === 'router') yield* routerResponse(request)
    else if (text === 'Compute 17 + 11.') yield* textResponse('28')
    else if (text.startsWith('Subagent ')) {
      childCompletion = text
      if (count === 0) yield* toolResponse('read_file', { path: 'expected.txt' }, 'verify-sum')
      else if (count === 1) yield* toolResponse('report_ready', { result: '28', evidence: 'The child answer matches 17 + 11 = 28 in expected.txt.' }, 'report-sum')
      else yield* textResponse('Recorded.')
    } else if (count) yield* textResponse('Recorded.')
    else yield* toolResponse('delegate_subagent', { task: 'Compute 17 + 11.' })
  }
  const measured = { main: 0, router: 0, worker: 0, subagent: 0 }
  native = await nativeContext(join(directory, 'sessions'), function* (request) {
    const role = lastUserText(request) === 'Compute 17 + 11.' ? 'subagent' : request.model
    const tokens = role === 'subagent' ? 31 : 5
    measured[role] += tokens
    for (const event of respond(request)) {
      if (event.type === 'finish') yield { type: 'usage', usage: { inputTokens: tokens - 2, outputTokens: 2, totalTokens: tokens } }
      yield event
    }
  })
  const route = model => ({ provider: 'mock', model })
  const instanceId = 'private'
  host = await createProductHost(native, { databasePath: join(directory, 'data', 'state.sqlite'), workspaceRoot, instanceId,
    actorId: 'alice', main: route('main'), router: route('router'), worker: route('worker'),
    usagePrices: ['main', 'router', 'worker'].map(model => ({ ...price, model })) })
  const read = endpoint => host.dispatch(endpoint, { instanceId })
  const send = () => host.dispatch('send', { instanceId, commandId: 'usage-command', text: 'Delegate one sum for verification.' })
  await host.dispatch('open')
  await host.dispatch('usage-budget-save', { instanceId, commandId: 'child-budget', expectedRevision: 0,
    level: 'purpose', targetId: 'delegation', period: 'lifetime', limits: { calls: 1, amount: 100 }, currency: 'USD' })
  await send()
  await send()
  const deadline = Date.now() + integrationBudget(20_000)
  let work
  while (Date.now() < deadline) {
    work = (await read('history')).works[0]
    if (work?.outcome?.status === 'success') break
    await sleep(25)
  }
  assert.equal(work?.outcome?.status, 'success', work?.outcome?.summary)
  assert.match(childCompletion, /finished with state completed\..*Result:"28"/u)
  assert.match(work.outcome.evidence, /expected\.txt/u)
  const report = await read('usage-breakdown')
  const parent = report.byWork.find(row => row.id === `brief:${work.receipt.workBriefId}`)
  assert.ok(parent)
  assert.equal(measured.subagent, 31)
  assert.equal(report.roles.subagent.totalTokens, 31)
  assert.equal(report.roles.worker.totalTokens, measured.worker)
  assert.equal(parent.roles.subagent.totalTokens, 31)
  assert.ok(parent.roles.main.totalTokens > 0)
  assert.ok(parent.roles.router.totalTokens > 0)
  assert.equal(parent.roles.worker.totalTokens, measured.worker)
  assert.equal(parent.total.totalTokens, Object.values(parent.roles).reduce((sum, value) => sum + value.totalTokens, 0))
  assert.equal(parent.roles.subagent.cost.amounts[0].kind, 'estimated')
  assert.equal(parent.roles.subagent.cost.amounts[0].amount, 0.00007)
  const [childBudget] = (await read('usage-budget-list')).budgets
  assert.equal(childBudget.used.calls, 1)
  assert.equal(childBudget.used.tokens, measured.subagent)
  assert.equal(childBudget.used.amount, parent.roles.subagent.cost.amounts[0].amount)
  assert.equal(childBudget.reserved.concurrency, 0)
  assert.equal(childBudget.remaining.calls, 0)
  assert.equal(report.hourly.filter(row => row.owner === 'subagent').length, 1)
  assert.equal((await read('product-usage')).roles.subagent.totalTokens, 31)
  assert.equal((await read('usage-breakdown')).roles.worker.totalTokens, measured.worker)
  for (const endpoint of ['usage-breakdown', 'product-usage']) {
    assert.equal((await host.dispatch(endpoint, { instanceId, from: 0, to: 1 })).total.calls, 0)
    await assert.rejects(host.dispatch(endpoint, { instanceId, from: time, to: time }), { code: 'INVALID_INPUT' })
    await assert.rejects(host.dispatch(endpoint, { instanceId: 'another' }), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(host.dispatch(endpoint, { instanceId }, { clientId: 'remote' }), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(host.dispatch(endpoint, { instanceId, usagePrices: [price] }), { code: 'INVALID_INPUT' })
  }
})

test('a persisted auxiliary Session and replayed provider receipts survive a storage reconnect', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-usage-reconnect-'))
  const database = join(directory, 'state.sqlite')
  let store, native, sessions
  t.after(async () => {
    await sessions?.close()
    await native?.fiber.dispose()
    await store?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* () {
    yield* textResponse('Accepted.', { inputTokens: 7, outputTokens: 3, totalTokens: 10 })
  })
  const route = { provider: 'mock', model: 'priced' }
  sessions = new NativeSessions(native, { main: route, router: route, worker: route })
  await sessions.run({ sessionId: 'classifier', role: 'router', text: 'Classify a bounded event.', tools: [] })
  store = await SqliteStorage.open(database)
  await store.transaction('private', async tx => {
    const background = { instanceId: 'private', lane: 'background', at: time }
    await tx.insert('auxiliary-usage', 'first', { ...background, id: 'first', purpose: 'classification', sessionId: 'classifier' })
    await tx.insert('auxiliary-usage', 'second', { ...background, id: 'second', purpose: 'classification', sessionId: 'classifier' })
    const receipt = { ...background, ...route, purpose: 'embedding', id: 'provider-call', usage: usage(4),
      cost: { kind: 'actual', amount: 0.02, currency: 'USD', basis: 'Provider invoice' } }
    await tx.insert('auxiliary-usage', 'receipt', receipt)
    await tx.insert('auxiliary-usage', 'replayed', receipt)
  })
  const read = () => new ProductUsage(store, 'private', sessions, { prices: [price] }).read(true)
  const before = await read()
  await store.close()
  store = await SqliteStorage.open(database)
  const report = await read()
  assert.deepEqual(report.hourly, before.hourly)
  assert.equal(report.lanes.background.totalTokens, 14)
  assert.equal(report.purposes.classification.calls, 1)
  assert.equal(report.purposes.embedding.calls, 1)
  assert.equal(report.cost.actualCalls, 1)
  assert.equal(report.cost.estimatedCalls, 1)
  assert.equal(report.roles.auxiliary.sessions, 1)
  assert.equal(report.coverage.duplicateReports, 1)
  assert.doesNotMatch(JSON.stringify(report), /provider-call|Classify a bounded event/u)
})
