import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { ContextCompaction } from '../dist/context-compaction.js'
import { ContextEvidence } from '../dist/context-evidence.js'
import { estimateContextTokens, planContextWindow, prepareContextRequest, prepareNativeContext, shouldRolloverContext } from '../dist/context-window.js'
import { NativeSessions } from '../dist/native-sessions.js'
import { SqliteStorage } from '../dist/storage.js'
import { lastUserText } from './input-support.mjs'

const roles = ['main', 'router', 'worker']
const policy = {
  roles: { main: { history: 40, output: 10 }, router: { task: 25, output: 20 }, worker: { memory: 3, output: 22 } },
  phases: { review: { output: 30 } },
}

test('checkpoint and compaction follow the forecast, leaving room for a complete output', async t => {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-context-checkpoint-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const compaction = new ContextCompaction(storage, 'private')
  const text = 'Use the replacement criteria.'
  const tokens = estimateContextTokens(text)
  const events = [
    { seq: 0, type: 'turn/start', time: 0, data: { turn: 1 } },
    { seq: 1, type: 'user/message', time: 1, surfaceOp: 'append',
      data: { role: 'user', id: 'original', source: { kind: 'user' }, content: [{ type: 'text', text: 'Initial goal.' }] } },
    { seq: 2, type: 'turn/end', time: 2, data: { turn: 1, reason: { kind: 'stop' } } },
  ]
  for (const role of roles) {
    for (const target of [7999, 8000, 8001, 8999, 9000, 9001]) {
      const prepared = await prepareNativeContext({ role, windowTokens: 10000, text, tools: [], sessionId: `${role}-${target}`,
        usedTokens: target - 1500 - tokens, nextOutputTokens: 1500, checkpoint: { events }, compaction })
      assert.equal(prepared.forecast.projectedTokens, target)
      assert.equal(!!prepared.checkpoint, target >= 8000)
      assert.equal(!!prepared.applyCompaction, target >= 9000)
      assert.equal(prepared.text, text)
      assert.ok(prepared.plan.inputTokens + prepared.plan.outputTokens <= 10000)
      if (prepared.checkpoint) {
        assert.equal(prepared.checkpoint.facts.originalGoal, 'Initial goal.')
        assert.equal(prepared.checkpoint.facts.latestRequirement, text)
      }
    }
  }
  const huge = { role: 'worker', sessionId: 'cannot-fit', text: 'x'.repeat(9000), tools: [],
    windowTokens: 2048, usedTokens: 1900, checkpoint: { events }, compaction }
  let checkpointId
  await assert.rejects(prepareNativeContext(huge), error => {
    checkpointId = error.checkpointId
    return error.code === 'CONTEXT_WINDOW_EXHAUSTED' && !!checkpointId && error.plan.remainingTokens === 0
  })
  const saved = await storage.transaction('private', tx => tx.list('context-checkpoint', 50))
  assert.equal(saved.find(record => record.id === checkpointId).facts.latestRequirement, huge.text)
  const interrupted = { ...huge, sessionId: 'in-flight', text, checkpoint: { events: events.slice(0, -1) } }
  await assert.rejects(prepareNativeContext(interrupted), { code: 'CONTEXT_WINDOW_EXHAUSTED' })
})

test('a short max-tokens response cannot inherit pressure from an older turn', () => {
  for (const role of roles) {
    const plan = planContextWindow({ role, windowTokens: 10000, usedTokens: 1000 })
    const turn = (number, inputTokens) => [
      { type: 'turn/start', data: { turn: number } },
      { type: 'assistant/message', data: { turn: number, usage: { inputTokens, outputTokens: 10 } } },
      { type: 'turn/end', data: { turn: number, reason: { kind: 'max-tokens' } } },
    ]
    assert.equal(shouldRolloverContext([...turn(1, 9500), ...turn(2, 10)], plan), false)
    assert.equal(shouldRolloverContext(turn(1, 8989), plan), false)
    assert.equal(shouldRolloverContext(turn(1, 8990), plan), true)
    assert.equal(shouldRolloverContext(turn(1, 9000), plan, { thresholds: { compact: 0.95 } }), false)
    assert.equal(shouldRolloverContext(turn(1, 9990).slice(0, -1), plan), false)
  }
})

test('pressure includes the lower boundary and forecasts the next input, result and output', () => {
  const input = { role: 'main', windowTokens: 10000 }
  for (const [boundary, below, at] of [[5000, 'normal', 'reduce'], [7000, 'reduce', 'externalize'],
    [8000, 'externalize', 'checkpoint'], [9000, 'checkpoint', 'compact']]) {
    assert.equal(planContextWindow({ ...input, usedTokens: boundary - 1 }).pressure, below)
    assert.equal(planContextWindow({ ...input, usedTokens: boundary }).pressure, at)
    assert.equal(planContextWindow({ ...input, usedTokens: boundary + 1 }).pressure, at)
    const forecast = planContextWindow({ ...input, usedTokens: boundary - 601, nextInputTokens: 200, nextToolTokens: 300, nextOutputTokens: 101 })
    assert.equal(forecast.projectedTokens, boundary)
    assert.equal(forecast.pressure, at)
    assert.equal(forecast.checkpoint, boundary >= 8000)
    assert.equal(forecast.compact, boundary >= 9000)
  }
  assert.equal(planContextWindow({ ...input, policy: { thresholds: { reduce: 0.4 } }, usedTokens: 4100 }).pressure, 'reduce')
  const reserve = planContextWindow({ ...input, usedTokens: 7400, nextInputTokens: 101, nextToolTokens: 500, nextOutputTokens: 2000 })
  assert.equal(reserve.outputTokens, 2000)
  assert.equal(reserve.inputLimit, 8000)
  assert.equal(reserve.remainingTokens, 0)
  assert.equal(reserve.exhausted, true)
  assert.equal(reserve.compact, true)
})

test('role and phase allocations use the actual window, preserve the output reserve and validate overrides', () => {
  for (const role of roles) {
    for (const windowTokens of [4096, 32768, 131071]) {
      const initial = planContextWindow({ role, windowTokens, policy })
      assert.equal(Object.values(initial.budgets).reduce((sum, value) => sum + value, 0), windowTokens)
      assert.ok(initial.outputTokens >= windowTokens * policy.roles[role].output / 100)
      const next = planContextWindow({ role, phase: 'followup', windowTokens })
      assert.ok(next.budgets.results > planContextWindow({ role, windowTokens }).budgets.results)
      const review = planContextWindow({ role, phase: 'review', windowTokens, policy: { ...policy, phases: { review: { results: 60 } } } })
      assert.ok(review.budgets.results > initial.budgets.results)
    }
  }
  for (const invalid of [{ thresholds: { reduce: 0.7 } }, { thresholds: { compact: 1.2 } }, { roles: { main: { output: 0 } } },
    { phases: { review: { tools: -1 } } }, { maxInlineBytes: 0 }]) {
    assert.throws(() => planContextWindow({ role: 'worker', windowTokens: 4096, policy: invalid }), { code: 'INVALID_CONFIG' })
  }
  assert.throws(() => planContextWindow({ role: 'worker', windowTokens: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => planContextWindow({ role: 'main', windowTokens: 4096, nextOutputTokens: -1 }), { code: 'INVALID_INPUT' })
})

test('reduce optional recall first, then infrequent tools, keeping system and user constraints intact', async () => {
  const system = 'Operate only in the approved directory.'
  const text = 'Inspect the red file. Never publish the result.'
  const tools = ['read_file', 'list_skills'].map(name => ({ name, description: name, parameters: {}, execute: async () => 'ok' }))
  const options = { role: 'worker', windowTokens: 10000, system, text, tools, injections: ['Weak match from earlier work.'] }
  const normal = await prepareNativeContext(options)
  assert.match(normal.text, /Weak match/u)
  const reduced = await prepareNativeContext({ ...options, usedTokens: 5000 })
  assert.equal(reduced.text, text)
  assert.equal(reduced.tools.length, 2)
  const pressured = await prepareNativeContext({ ...options, usedTokens: 6200, nextInputTokens: 200, nextToolTokens: 300, nextOutputTokens: 300 })
  assert.equal(pressured.text, text)
  assert.deepEqual(pressured.tools.map(tool => tool.name), ['read_file'])
  assert.ok(pressured.plan.inputTokens >= 6700 + estimateContextTokens(text) + estimateContextTokens(system))
  await assert.rejects(prepareNativeContext({ ...options, usedTokens: 8500 }), error => {
    assert.equal(error.code, 'CONTEXT_WINDOW_EXHAUSTED')
    assert.match(error.message, /reserved for output/u)
    return error.plan.exhausted && error.plan.remainingTokens === 0
  })
  const messages = [{ role: 'system', content: [{ type: 'text', text: system }] },
    { role: 'user', source: { kind: 'history', form: 'recall' }, content: [{ type: 'text', text: 'Weak match' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }]
  const prepared = await prepareContextRequest({ ...options, messages, usedTokens: 5100 })
  assert.deepEqual(prepared.messages, [messages[0], messages[2]])
  assert.equal(messages.length, 3)
})

function resultText(message) {
  return message.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

test('predicted overflow reserves a reader, and accumulated results and escaped pages respect the live budget', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-context-budget-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const scope = { role: 'worker', sessionId: 'worker-budget' }
  const evidence = new ContextEvidence(storage, 'private').bind(scope, (_tx, _scope, name) => name === 'inspect')
  const signal = new AbortController().signal
  const tool = { name: 'inspect', description: 'Inspect rows.', parameters: {}, execute: async args => args.result }
  const options = { ...scope, windowTokens: 2048, text: 'Keep this task.', tools: [tool], evidence,
    policy: { maxInlineBytes: 800 }, nextToolTokens: 50000 }
  await assert.rejects(prepareNativeContext({ ...options, sessionId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const prepared = await prepareNativeContext(options)
  assert.equal(prepared.forecast.compact, true)
  assert.equal(prepared.plan.exhausted, false)
  const [inspect, reader] = prepared.tools
  assert.equal(prepared.when(reader), false)
  const first = 'x'.repeat(500)
  assert.equal(await inspect.execute({ result: first }, signal), first)
  const second = 'y'.repeat(500)
  const ref = JSON.parse(await inspect.execute({ result: second }, signal))
  assert.equal(ref.truncated, true)
  assert.equal((await evidence.read({ id: ref.id })).text, second)
  assert.equal(prepared.when(reader), true)
  const original = '\u0000'.repeat(5000)
  const escaped = JSON.parse(await inspect.execute({ result: original }, signal))
  const available = prepared.currentPlan().remainingTokens
  const encoded = await reader.execute({ id: escaped.id, maxBytes: '16384' }, signal)
  const page = JSON.parse(encoded)
  assert.ok(page.pagination.truncated && page.pagination.cursor)
  assert.ok(estimateContextTokens(encoded) <= available)
  assert.equal(page.text, original.slice(0, page.pagination.returnedBytes))
  assert.equal(prepared.currentPlan().remainingTokens, available - estimateContextTokens(encoded))
  const resumed = await prepareNativeContext(options)
  assert.equal(resumed.when(resumed.tools.at(-1)), true)
})

for (const windowTokens of [4096, 32768]) {
  test(`Main, Router and Worker receive bounded native requests in a ${windowTokens}-token window`, { timeout: 30000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-window-'))
    const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
    let native, sessions
    t.after(async () => {
      await sessions?.close()
      await native?.fiber.dispose()
      await storage.close()
      await rm(directory, { recursive: true, force: true })
    })
    const text = 'Verify ticket 23. Keep all evidence private. Do not modify any files.'
    const original = 'Verified rows. ' + '证据🧭'.repeat(800) + ' END-OF-ORIGINAL'
    const requests = []
    native = await nativeContext(join(directory, 'sessions'), function* (options) {
      requests.push(options)
      if (lastUserText(options).startsWith('Review ticket 23.')) {
        yield* textResponse('Reviewed.')
        return
      }
      const results = options.messages.filter(message => message.role === 'tool').map(resultText)
      if (!results.length) {
        yield* toolResponse('verify_rows', {}, 'verify')
      } else if (results.length < 3 && options.tools.some(tool => tool.name === 'read_context_evidence')) {
        const { id } = JSON.parse(results[0])
        const after = results.length === 1 ? '' : JSON.parse(results[1]).pagination.cursor
        yield* toolResponse('read_context_evidence', { id, after, maxBytes: '259' }, `page-${results.length}`)
      } else yield* textResponse('Verified.', { inputTokens: 800, outputTokens: 10, totalTokens: 810 })
    })
    native.llm.resolveModelInfo = async (provider, model) => ({ provider, id: model, context: { contextWindow: windowTokens }, reasoning: { efforts: [] } })
    sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
      worker: { provider: 'mock', model: 'worker' }, contextWindowPolicy: policy })
    const evidence = new ContextEvidence(storage, 'private')
    for (const role of roles) {
      const sessionId = `window-${role}`
      const bound = evidence.bind({ role, sessionId, ticketId: 'work-23' }, (_tx, scope, source) => scope.sessionId === sessionId && source === 'verify_rows')
      await sessions.run({ sessionId, role, text, evidence: bound, stepBudget: 5,
        tools: [{ name: 'verify_rows', description: 'Verify rows and return evidence.', parameters: {}, execute: async () => original }] })
      const calls = requests.filter(request => request.model === role)
      assert.equal(calls.length, windowTokens === 4096 ? 4 : 2)
      assert.deepEqual(calls[0].tools.map(tool => tool.name), ['verify_rows'])
      const reserve = planContextWindow({ role, windowTokens, policy }).outputTokens
      for (const call of calls) {
        assert.equal(call.maxTokens, reserve)
        assert.equal(lastUserText(call), text)
        assert.ok(estimateContextTokens(JSON.stringify([call.messages, call.tools])) + reserve <= windowTokens)
      }
      const results = calls.at(-1).messages.filter(message => message.role === 'tool').map(resultText)
      if (windowTokens === 32768) {
        assert.equal(results[0], original)
        continue
      }
      assert.ok(calls[1].tools.some(tool => tool.name === 'read_context_evidence'))
      assert.ok(calls.every(call => !JSON.stringify(call.messages).includes('END-OF-ORIGINAL')))
      const [ref, first, second] = results.map(value => JSON.parse(value))
      assert.equal(ref.truncated, true)
      assert.equal(ref.totalBytes, Buffer.byteLength(original))
      assert.ok(Buffer.byteLength(ref.summary) <= 240)
      assert.equal(ref.id, first.id)
      assert.equal(ref.id, second.id)
      assert.ok(first.pagination.cursor && first.pagination.cursor !== second.pagination.cursor)
      assert.ok(first.pagination.returnedBytes <= 259 && second.pagination.returnedBytes <= 259)
      assert.equal(first.text + second.text, original.slice(0, first.text.length + second.text.length))
    }
    const review = 'Review ticket 23. Keep all evidence private.'
    const tools = ['verify_rows', 'list_skills'].map(name => ({ name, description: name, parameters: {}, execute: async () => 'ok' }))
    await sessions.run({ sessionId: 'window-review', role: 'main', phase: 'review', text: review, tools,
      injections: ['weak recall '.repeat(Math.ceil(windowTokens * 0.2))] })
    const call = requests.at(-1)
    assert.equal(call.maxTokens, planContextWindow({ role: 'main', phase: 'review', windowTokens, policy }).outputTokens)
    assert.equal(lastUserText(call), review)
    assert.deepEqual(call.tools.map(tool => tool.name), ['verify_rows'])
    const count = requests.length
    await assert.rejects(sessions.run({ sessionId: 'no-space', role: 'main', text: '🔒'.repeat(windowTokens), tools: [] }),
      { code: 'CONTEXT_WINDOW_EXHAUSTED' })
    assert.equal(requests.length, count)
  })
}
