import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foldSurface } from '@deepseek-ai/dsh-session-store'
import { nativeContext } from '../dev/native-mock.mjs'
import { ContextCompaction } from '../dist/context-compaction.js'
import { ContextEvidence } from '../dist/context-evidence.js'
import { ContextObservations } from '../dist/context-observations.js'
import { compareContextHistory, effectiveContextPolicy } from '../dist/context-pressure.js'
import { bindRecall, prepareContextRecall } from '../dist/context-recall.js'
import { estimateContextTokens, planContextWindow, prepareNativeContext } from '../dist/context-window.js'
import { NativeSessions } from '../dist/native-sessions.js'

const instanceId = 'pressure-test'
const address = { instanceId, conversationId: 'main-a' }
const scope = { role: 'main', sessionId: 'session-a', generation: 1 }
const base = { scope, startSeq: 4, endSeq: 7, observedAt: 101, events: [] }
const plan = (usedTokens, policy = {}, role = scope.role) => planContextWindow({ role, windowTokens: 10000, usedTokens, policy })

function fixture() {
  const tables = new Map()
  function rows(kind) {
    if (!tables.has(kind)) tables.set(kind, new Map())
    return tables.get(kind)
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(rows(kind).get(id)) },
    async insert(kind, id, value) {
      assert.equal(rows(kind).has(id), false)
      rows(kind).set(id, structuredClone(value))
    },
    async replace(kind, id, value) {
      if (!rows(kind).has(id)) return false
      rows(kind).set(id, structuredClone(value))
      return true
    },
    async scan(kind, { after = '', limit }) {
      const ids = [...rows(kind).keys()].sort().filter(id => id > after)
      const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(rows(kind).get(id)) }))
      return { items, ...(ids.length > limit ? { cursor: items.at(-1).id } : {}) }
    },
  }
  const storage = { transaction(id, run) { assert.equal(id, instanceId); return run(tx) } }
  const observations = new ContextObservations(storage, instanceId)
  const resolve = async () => ({ role: scope.role, mainId: 'owner', ranges: [{ sessionId: scope.sessionId,
    generation: scope.generation, current: true }] })
  const page = (access = {}, extra = {}) => observations.page({ ...address, ...extra }, access, resolve)
  return { storage, observations, rows, resolve, page }
}

test('context pressure snapshots use the planner at each threshold and separate current settings from old forecasts', async () => {
  const { observations, page } = fixture()
  const defaults = { reduce: 0.5, externalize: 0.7, checkpoint: 0.8, compact: 0.9 }
  assert.deepEqual(effectiveContextPolicy({}), { thresholds: defaults, overrides: [], routerHandoff: 0.85 })
  for (const role of ['main', 'router', 'worker']) {
    for (const [stage, value] of Object.entries(defaults)) {
      assert.equal(plan(value * 10000 - 1, {}, role)[stage], false)
      assert.equal(plan(value * 10000, {}, role).pressure, stage)
    }
  }
  const policy = { thresholds: { reduce: 0.42, compact: 0.95 }, lowFrequencyTools: ['hidden_tool'] }
  const forecast = plan(4200, policy)
  await observations.record({ ...base, plan: forecast, pressureTrace: { policy, forecast, initial: forecast } })
  policy.thresholds.reduce = 0.46
  const live = await page({ contextWindowPolicy: policy })
  assert.equal(live.contextPolicy.thresholds.reduce, 0.46)
  assert.deepEqual(live.contextPolicy.overrides, ['reduce', 'compact'])
  const [report] = live.items[0].pressureHistory
  assert.equal(report.policy.thresholds.reduce, 0.42)
  assert.equal(report.forecast.pressure, 'reduce')
  assert.deepEqual(report.actions, [])
  assert.doesNotMatch(JSON.stringify(live), /hidden_tool/u)
  assert.equal((await page()).contextPolicy, undefined)
  assert.equal((await page({ contextWindowPolicy: {} }, { turnId: live.items[0].id })).contextPolicy, undefined)
  const remote = await page({ remote: true, contextWindowPolicy: policy })
  assert.equal(remote.contextPolicy, undefined)
  assert.equal(remote.items[0].pressureHistory, undefined)
  await assert.rejects(page({}, { contextWindowPolicy: policy }), { code: 'INVALID_INPUT' })
  assert.throws(() => effectiveContextPolicy({ thresholds: { reduce: 0.7 } }), { code: 'INVALID_CONFIG' })
})

function priorTurn(totalTokens = 7500) {
  return [
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 1, time: 2, surfaceOp: 'append', data: { id: 'original', role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: 'Original private request.' }] } },
    { type: 'assistant/message', seq: 2, time: 3, surfaceOp: 'append', data: { turn: 1, step: 1, usage: { totalTokens },
      message: { role: 'assistant', content: [{ type: 'text', text: 'Unretained draft. '.repeat(300) }] } } },
    { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'stop' } } },
  ]
}

async function compact(storage, includeNotes = true) {
  const history = priorTurn()
  const pressureTrace = { policy: {}, history }
  let authorizationChecks = 0
  const compaction = new ContextCompaction(storage, instanceId, {
    async send() { return { text: '[1]', revision: 1, route: 'local' } },
    async authorize() {
      authorizationChecks++
      if (!includeNotes && authorizationChecks === 2) throw new Error('Changed access')
    },
  })
  const prepared = await prepareNativeContext({ ...scope, tools: [], text: 'Use revised plan.', compaction,
    windowTokens: 10000, usedTokens: 7500, nextOutputTokens: 1500, pressureTrace,
    checkpoint: { events: history, generation: scope.generation, directionVersion: 3, allowForward: true,
      process: ['Unselected note.', 'Count verified.'], canForward: () => true, facts: { decisions: ['Blue'] } } })
  const events = []
  const agent = { session: { id: scope.sessionId, surface: foldSurface(history),
    append(type, data, options) { events.push({ type, data, ...options, time: 95, seq: base.startSeq }) } },
    status: 'idle', runMaintenance: run => run(new AbortController().signal), ctx: { sessions: { flush: async () => true } } }
  const compacted = await prepared.applyCompaction(agent)
  assert.equal(compacted, true)
  return { ...base, events, plan: prepared.plan, checkpointId: prepared.checkpoint.id, compacted, pressureTrace }
}

test('context pressure records one flushed replacement, actual retained notes and comparable history readings on replay', async () => {
  const { storage, observations, rows, page } = fixture()
  const input = await compact(storage)
  await observations.record(input)
  await observations.record(input)
  const grants = { authorizeCheckpoint: (_tx, owner, id) => owner.sessionId === scope.sessionId && id === input.checkpointId }
  const result = await page(grants)
  assert.equal(result.items.length, 1)
  const turn = result.items[0]
  assert.equal(turn.compacted, true)
  assert.equal(turn.checkpoint, true)
  assert.equal(turn.pressureHistory.length, 1)
  const { actions, forecast } = turn.pressureHistory[0]
  assert.equal(forecast.pressure, 'compact')
  assert.deepEqual(actions.map(item => [item.kind, item.status]), [['checkpoint', 'applied'], ['compact', 'applied']])
  const [saved, replacement] = actions
  assert.equal(saved.throughSeq, 3)
  assert.equal(saved.summaryStatus, 'summarized')
  assert.equal(replacement.checkpointId, input.checkpointId)
  assert.equal(replacement.at, 95)
  assert.equal(replacement.trigger, 'threshold')
  assert.deepEqual(replacement.range, { startSeq: 1, endSeq: 2 })
  assert.deepEqual(replacement.notes, ['Count verified.'])
  assert.equal(replacement.summarySource, 'selected-notes')
  assert.deepEqual(replacement.retained, ['originalGoal', 'latestRequirement', 'decisions'])
  const cost = event => estimateContextTokens(JSON.stringify(event.data))
  const beforeTokens = cost(input.pressureTrace.history[1]) + cost(input.pressureTrace.history[2])
  const afterTokens = cost(input.events[0])
  assert.deepEqual(replacement.history, { beforeTokens, afterTokens, savedTokens: beforeTokens - afterTokens, method: 'event-json-utf8-v1' })
  assert.ok(replacement.history.savedTokens > 0)
  assert.doesNotMatch(JSON.stringify([...rows('context-observation').values()]), /private request|Unretained|Unselected|revised plan/u)
  for (const access of [{}, { authorizeCheckpoint: () => false }, { ...grants, readOnly: true }]) {
    const limited = (await page(access)).items[0].pressureHistory[0].actions[1]
    assert.equal(limited.history.savedTokens, beforeTokens - afterTokens)
    assert.equal(limited.checkpointId, undefined)
    assert.equal(limited.notes, undefined)
    assert.equal(limited.retained, undefined)
  }
})

test('context pressure reads the applied local fallback and withholds estimates for incomplete or unrelated history', async () => {
  const { storage, observations, page } = fixture()
  const input = await compact(storage, false)
  input.pressureTrace.history = input.pressureTrace.history.slice(0, 2)
  await observations.record(input)
  const [saved, replacement] = (await page({ authorizeCheckpoint: () => true })).items[0].pressureHistory[0].actions
  assert.equal(saved.summaryStatus, 'summarized')
  assert.equal(replacement.summarySource, 'checkpoint')
  assert.equal(replacement.notes, undefined)
  assert.equal(replacement.history.gap, 'before')
  assert.equal(replacement.history.savedTokens, undefined)
  const before = { tokens: 25, method: 'event-json-utf8-v1', operation: 'one' }
  for (const [first, second, reason] of [[undefined, undefined, 'both'], [before, undefined, 'after'], [undefined, before, 'before'],
    [before, { ...before, operation: 'two' }, 'operation'], [before, { ...before, method: 'provider' }, 'method']]) {
    const estimate = compareContextHistory(first, second)
    assert.equal(estimate.gap, reason)
    assert.equal(estimate.savedTokens, undefined)
  }
  const other = fixture()
  await other.observations.record({ ...input, pressureTrace: { ...input.pressureTrace,
    checkpoint: { ...input.pressureTrace.checkpoint, generation: 2 } } })
  assert.deepEqual((await other.page()).items[0].pressureHistory[0].actions, [])
})

test('context pressure distinguishes threshold skips, follow-up checkpoints and preflight failures by owner and attempt', async () => {
  const { storage, observations, page } = fixture()
  const { checkpoint } = await new ContextCompaction(storage, instanceId).prepare({ ...scope, plan: plan(9000), text: 'Test' })
  const initial = planContextWindow({ role: scope.role, windowTokens: 10000, usedTokens: 7500, nextOutputTokens: 1500 })
  const trace = { policy: {}, forecast: initial, initial, checkpoint, skipReason: 'unsettled' }
  await observations.record({ ...base, checkpointId: checkpoint.id, pressureTrace: trace, compacted: false })
  const failure = { kind: 'compact', error: { code: 'PERSISTENCE_REQUIRED', message: 'Do not retain this.' }, at: 111, attemptId: 'a' }
  const input = { scope, previousEndSeq: 7, trace: { ...trace, skipReason: undefined, failure } }
  assert.equal(await observations.recordPressureFailure({ ...input, previousEndSeq: 9 }), false)
  assert.equal(await observations.recordPressureFailure({ ...input, workBriefId: 'wrong' }), false)
  assert.equal(await observations.recordPressureFailure({ ...input, scope: { ...scope, generation: 2 } }), false)
  assert.equal(await observations.recordPressureFailure(input), true)
  failure.at++
  assert.equal(await observations.recordPressureFailure(input), true)
  failure.attemptId = 'b'
  assert.equal(await observations.recordPressureFailure(input), true)
  const first = (await page()).items[0]
  assert.equal(first.compacted, false)
  assert.equal(first.pressureHistory.length, 3)
  const [original, retry, nextAttempt] = first.pressureHistory
  assert.equal(original.actions[1].status, 'skipped')
  assert.equal(original.actions[1].reason, 'unsettled')
  assert.equal(retry.beforeNext, true)
  assert.equal(retry.actions.at(-1).reason, 'persistence')
  assert.equal(retry.actions.at(-1).at, 111)
  assert.equal(nextAttempt.actions.at(-1).status, 'failed')
  assert.doesNotMatch(JSON.stringify(first), /Do not retain/u)
  await observations.record({ ...base, startSeq: 8, endSeq: 9, compacted: false, pressureTrace: { initial: plan(3000),
    checkpointPlan: plan(8100), checkpoint } })
  const followup = (await page()).items[0].pressureHistory[0].actions
  assert.deepEqual(followup.map(item => [item.kind, item.trigger]), [['checkpoint', 'threshold']])
})

test('context pressure binds external references to the real turn, filters restricted tools and authorizes each page', async () => {
  const { storage, observations, page, resolve } = fixture()
  const reader = new ContextEvidence(storage, instanceId).bind(scope, () => true)
  const ref = await reader.store('Page one\nPage two', 'list_files')
  const spill = { id: ref.id, totalBytes: ref.totalBytes, source: 'list_files', at: 100, trigger: 'inline-limit' }
  await observations.record({ ...base, pressureTrace: { forecast: plan(7000), omittedInjections: 2 },
    evidence: [spill, spill, { ...spill, id: 'b'.repeat(64), source: 'read_memory' }] })
  const access = { authorizeEvidence: (_tx, owner, source) => source === 'list_files' && owner.generation === scope.generation }
  const turn = (await page(access)).items[0]
  const { actions } = turn.pressureHistory[0]
  assert.deepEqual(actions.map(item => item.kind), ['reduce', 'externalize'])
  assert.equal(actions[0].omittedInjections, 2)
  assert.equal(actions[1].evidenceId, ref.id)
  assert.equal(actions[1].trigger, 'inline-limit')
  assert.equal(actions[1].at, 100)
  const request = { ...address, turnId: turn.id, evidenceId: ref.id, maxBytes: 8 }
  const original = await observations.evidence(request, access, resolve)
  assert.equal(original.text, 'Page one')
  const more = { ...request, after: original.pagination.cursor, maxBytes: 100 }
  assert.equal((await observations.evidence(more, access, resolve)).text, '\nPage two')
  for (const denied of [{ ...access, readOnly: true }, { authorizeEvidence: () => false }, { ...access, remote: true }]) {
    await assert.rejects(observations.evidence(more, denied, resolve), { code: 'SOURCE_NOT_AUTHORIZED' })
    assert.ok(!JSON.stringify(await page(denied)).includes(ref.id))
  }
  await assert.rejects(observations.evidence(request, access, async () => ({ ...await resolve(), ranges: [] })),
    { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('context pressure collects only actual recall reductions, stored results and attempted failures', async () => {
  const { storage, observations, page } = fixture()
  const evidence = new ContextEvidence(storage, instanceId).bind(scope, (_tx, _owner, name) => name !== 'revoked')
  const pressureTrace = { policy: { maxInlineBytes: 12 } }
  const output = 'Result awaiting review. '.repeat(30)
  const tools = ['list_files', 'revoked'].map(name => ({ name, parameters: {}, description: name, execute: async () => output }))
  const prepared = await prepareNativeContext({ ...scope, evidence, tools, text: 'Review files', injections: ['Optional one', 'Optional two'],
    windowTokens: 10000, usedTokens: 7000, policy: pressureTrace.policy, pressureTrace })
  assert.equal(prepared.text, 'Review files')
  assert.equal(prepared.spills.length, 0)
  const lookup = bindRecall({ name: 'read_memory' }, scope, async () => [
    { id: 'selected', score: 3, snippet: 'Review the list.' }, { id: 'reference', score: 1, snippet: 'Low relevance.' },
  ])
  const recall = await prepareContextRecall({ ...scope, plan: prepared.plan, tools: [lookup], text: 'Review files',
    onReduced: summaries => { pressureTrace.recallReductions = [{ summaries, at: 100 }] } })
  assert.match(recall, /selected/u)
  assert.doesNotMatch(recall, /Review the list|Low relevance/u)
  const signal = new AbortController().signal
  const ref = JSON.parse(await prepared.tools[0].execute({}, signal))
  await assert.rejects(prepared.tools[1].execute({}, signal), { code: 'SOURCE_NOT_AUTHORIZED' })
  await observations.record({ ...base, pressureTrace, evidence: prepared.spills })
  const [report] = (await page({ authorizeEvidence: () => true })).items[0].pressureHistory
  assert.equal(report.forecast.pressure, 'externalize')
  const [injections, summaries, spill, denied] = report.actions
  assert.equal(injections.omittedInjections, 2)
  assert.equal(summaries.omittedSummaries, 1)
  assert.equal(spill.trigger, 'inline-limit')
  assert.equal(spill.evidenceId, ref.id)
  assert.equal(spill.totalBytes, Buffer.byteLength(output))
  assert.equal(spill.observedTime, undefined)
  assert.equal(denied.kind, 'externalize')
  assert.equal(denied.status, 'failed')
  assert.equal(denied.reason, 'denied')
  assert.doesNotMatch(JSON.stringify(report), /Result awaiting review|Optional one|Review the list/u)
})

test('context pressure attributes a tool follow-up checkpoint and keeps the live exchange intact', async () => {
  const { storage, page, observations } = fixture()
  const pressureTrace = { policy: {}, history: [] }
  const compaction = new ContextCompaction(storage, instanceId)
  const tool = { name: 'read_memory', description: 'Reader', parameters: {}, execute: async () => 'x'.repeat(4400) }
  const prepared = await prepareNativeContext({ ...scope, tools: [tool], text: 'Continue', windowTokens: 10000,
    usedTokens: 6300, pressureTrace, compaction, checkpoint: { generation: 1 } })
  assert.equal(prepared.checkpoint, undefined)
  await prepared.tools[0].execute({}, new AbortController().signal)
  assert.ok(prepared.currentPlan().compact)
  assert.ok(prepared.checkpoint)
  await observations.record({ ...base, compacted: false, checkpointId: prepared.checkpoint.id, pressureTrace })
  const [checkpoint, skip] = (await page()).items[0].pressureHistory[0].actions
  assert.equal(checkpoint.trigger, 'threshold')
  assert.equal(skip.status, 'skipped')
  assert.equal(skip.reason, 'live-exchange')
})

async function nativeFixture(t, { settled = true, flush = true, allowed = true, failModel = false } = {}) {
  const { storage, observations, page } = fixture()
  const events = priorTurn(9000)
  if (!settled) events.pop()
  let durable = structuredClone(events)
  const sessionPersistence = {
    stat: async () => ({ header: {} }),
    open: async () => ({ read: async () => ({ events: structuredClone(durable) }), async [Symbol.asyncDispose]() {} }),
  }
  const sessions = { async flush() {
    if (flush) durable = structuredClone(events)
    return flush
  } }
  const session = { id: scope.sessionId, surface: foldSurface(events), snapshotEvents: () => [...events],
    append(type, data, options) { events.push({ type, data, ...options, time: 104, seq: events.length }) } }
  const agent = { session, status: 'idle', model: { select() {} },
    runMaintenance: run => run(new AbortController().signal),
    followup(message) { session.append('user/message', message, { surfaceOp: 'append' }) },
    async whenIdle() {
      if (failModel) throw new Error('Model interrupted')
      session.append('turn/end', { turn: 2, reason: { kind: 'stop' } })
    } }
  const model = { model: 'mock', provider: 'mock' }
  const native = await nativeContext(undefined, () => assert.fail('Unexpected model request'), { persistence: false })
  t.after(() => native.fiber.dispose())
  // Resumed Main turns install their tools in an Agent scope. Keep flush controlled by this fixture.
  const agents = { async resume({ resumeSessionId, setup }) {
    const handle = await native.agents.create({ sessionId: resumeSessionId, agentOptions: model, setup })
    const ctx = { sessions, plugin: apply => handle.agent.ctx.plugin(apply) }
    return { agent: { ...agent, ctx }, dispose: () => handle.dispose() }
  } }
  const context = { sessions, sessionPersistence, agents,
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 10000 } }) }, get(name) { return this[name] } }
  const adapter = new NativeSessions(context, { main: model, router: model, worker: model, contextWindowPolicy: { thresholds: { compact: 0.89 } } })
  adapter.configureCompaction(new ContextCompaction(storage, instanceId))
  adapter.configureObservations(observations)
  const evidence = new ContextEvidence(storage, instanceId).bind(scope, () => allowed)
  await observations.record({ scope, startSeq: 0, endSeq: events.length - 1, events: durable })
  const run = () => adapter.run({ role: scope.role, sessionId: scope.sessionId, text: 'Continue', tools: [], evidence })
  return { adapter, run, page, persisted: () => durable }
}

test('context pressure travels through NativeSessions and survives a subsequent model failure at the durable boundary', async t => {
  for (const failModel of [false, true]) {
    const { adapter, run, page, persisted } = await nativeFixture(t, { failModel })
    adapter.getContextWindowPolicy().thresholds.compact = 0.95
    if (failModel) await assert.rejects(run(), /Model interrupted/u)
    else await run()
    assert.equal(adapter.agentOf(scope.sessionId), undefined)
    const result = await page({ contextWindowPolicy: adapter.getContextWindowPolicy(), authorizeCheckpoint: () => true })
    assert.equal(result.contextPolicy.thresholds.compact, 0.89)
    assert.equal(result.items.length, 2)
    const turn = result.items[0]
    assert.equal(turn.startSeq, 4)
    assert.equal(turn.endSeq, persisted().at(-1).seq)
    assert.equal(turn.compacted, true)
    const [report] = turn.pressureHistory
    assert.equal(report.policy.thresholds.compact, 0.89)
    assert.equal(report.forecast.pressure, 'compact')
    assert.equal(report.actions[1].trigger, 'input-limit')
    assert.equal(report.actions[1].status, 'applied')
    assert.equal(report.actions[1].checkpointId, persisted()[4].data.source.checkpointId)
    assert.ok(report.actions[1].history.savedTokens > 0)
  }
})

test('context pressure keeps the original native error and never counts an unconfirmed compression', async t => {
  for (const [options, code, kind, status, reason] of [
    [{ flush: false }, 'PERSISTENCE_REQUIRED', 'compact', 'failed', 'persistence'],
    [{ settled: false }, 'CONTEXT_WINDOW_EXHAUSTED', 'compact', 'skipped', 'unsettled'],
    [{ allowed: false }, 'CONTEXT_CHECKPOINT_STALE', 'checkpoint', 'failed', 'stale'],
  ]) {
    const { adapter, run, page } = await nativeFixture(t, options)
    await assert.rejects(run(), { code })
    assert.equal(adapter.agentOf(scope.sessionId), undefined)
    const result = await page()
    assert.equal(result.items.length, 1)
    const [turn] = result.items
    assert.equal(turn.compacted, false)
    const [attempt] = turn.pressureHistory
    assert.equal(attempt.beforeNext, true)
    const action = attempt.actions.at(-1)
    assert.deepEqual([action.kind, action.status, action.reason], [kind, status, reason])
    assert.equal(action.history, undefined)
  }
})
