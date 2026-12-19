import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { captureContextUsage } from './context-usage.ts'
  export { planContextWindow, prepareNativeContext } from './context-window.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?context-usage', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { captureContextUsage, planContextWindow, prepareNativeContext } = await import(entry).finally(() => loader.deregister())

const turn = { scope: { role: 'main', sessionId: 'private-session' }, startSeq: 10, endSeq: 19, provider: 'mock', model: 'chat' }
const rate = { model: 'chat', provider: 'mock', currency: 'USD', basis: 'standard',
  inputPerMillion: 2, outputPerMillion: 4, cacheReadPerMillion: 1, cacheWritePerMillion: 3 }
const reply = (seq, usage, time = 100) => ({ type: 'assistant/message', seq, time,
  data: { usage, message: { content: 'unrelated message text' } } })

test('one snapshot covers every distinct in-range call, including caches exactly once and reasoning inside output', () => {
  const first = reply(10, { inputTokens: 100, cacheReadTokens: 40, cacheWriteTokens: 5, outputTokens: 30,
    reasoningTokens: 20, totalTokens: 175 })
  const last = reply(19, { inputTokens: 120, outputTokens: 5 })
  const events = [null, reply(9, { totalTokens: 4000 }), first, first, { type: 'tool/call', seq: 11,
    data: { arguments: 'private arguments' } }, last, reply(20, { totalTokens: 8000 })]
  const result = captureContextUsage({ ...turn, events }, [rate])
  assert.deepEqual(result, { calls: 2, reportedCalls: 2, totalTokens: 300,
    costs: [{ kind: 'estimated', currency: 'USD', amount: 375 / 1e6 + 260 / 1e6, calls: 2, basis: 'standard' }] })
  assert.doesNotMatch(JSON.stringify(result), /session|arguments|message text|mock|chat/u)
})

test('missing, total-only, invalid, partial and explicit zero reports stay distinguishable', () => {
  const capture = (...events) => captureContextUsage({ ...turn, events }, [rate])
  assert.deepEqual(capture(), { calls: 0, reportedCalls: 0, costs: [] })
  assert.deepEqual(capture(reply(10), reply(11, {}), reply(12, { inputTokens: 15 }), reply(13, { totalTokens: -1 })),
    { calls: 4, reportedCalls: 0, costs: [] })
  assert.deepEqual(capture(reply(10, { inputTokens: 0, outputTokens: 0 })),
    { calls: 1, reportedCalls: 1, totalTokens: 0, costs: [] })
  assert.deepEqual(capture(reply(10, { totalTokens: 77 }), reply(11), reply(12, { inputTokens: 18, outputTokens: 2, totalTokens: 43 })),
    { calls: 3, reportedCalls: 2, totalTokens: 120, costs: [] })
  assert.deepEqual(capture(reply(10, { inputTokens: 4, cacheReadTokens: -2, outputTokens: 1 })),
    { calls: 1, reportedCalls: 0, costs: [] })
})

test('historical charges follow the event time, with separate currencies, sources, missing prices and ambiguous rates', () => {
  const usage = { inputTokens: 20, outputTokens: 5 }
  const prices = [{ ...rate, to: 100 }, { ...rate, from: 100, to: 200, currency: 'CNY', basis: 'summer' },
    { ...rate, from: 200, to: 300, basis: 'new' }]
  const events = [reply(10, usage, 99), reply(11, usage, 100), reply(12, usage, 200), reply(13, usage, 310), reply(14, usage, 0)]
  const snapshot = captureContextUsage({ ...turn, events }, prices)
  prices[0].inputPerMillion = 900
  assert.equal(snapshot.totalTokens, 125)
  assert.deepEqual(snapshot.costs.map(cost => [cost.currency, cost.basis, cost.amount]),
    [['USD', 'standard', 0.00006], ['CNY', 'summer', 0.00006], ['USD', 'new', 0.00006]])
  assert.deepEqual(captureContextUsage({ ...turn, events }, [rate, rate]).costs, [])
  assert.deepEqual(captureContextUsage({ ...turn, events, model: 'different' }, [rate]).costs, [])
  const cached = reply(10, { ...usage, cacheReadTokens: 55 })
  assert.deepEqual(captureContextUsage({ ...turn, events: [cached] }, [{ ...rate, cacheReadPerMillion: undefined }]).costs, [])
})

test('a tool result spike changes the final forecast while the captured budget stays at the effective turn allocation', async () => {
  const context = await prepareNativeContext({ role: 'main', text: 'Review', windowTokens: 10000,
    tools: [{ name: 'read_file', description: 'Read file', parameters: {}, execute: async () => 'x'.repeat(6000) }] })
  const before = captureContextUsage({ ...turn, events: [], plan: context.currentPlan() })
  await context.tools[0].execute({})
  const plan = context.currentPlan()
  const after = captureContextUsage({ ...turn, events: [], plan, estimates: context.estimates() })
  assert.equal(context.estimates().results, 2000)
  assert.equal(before.budgets.results, 500)
  assert.equal(after.budgets.results, 1250)
  assert.equal(after.projectedTokens, plan.projectedTokens)
  assert.equal(after.projectedUsage, plan.projectedTokens / 10000)
  assert.equal(after.totalTokens, undefined)
  plan.budgets.history = 1
  assert.equal(after.budgets.history, 3500)
  const another = planContextWindow({ role: 'main', windowTokens: 2000, nextInputTokens: 1800, nextOutputTokens: 700 })
  const over = captureContextUsage({ ...turn, plan: another, events: [] })
  assert.equal(over.projectedUsage, 1.25)
  assert.equal(over.budgets.output, 300)
  assert.equal(another.outputTokens, 700)
  assert.equal(after.budgets.output, 1500)
})
