import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { ContextPressureHistory, CONTEXT_PRESSURE_CSS } from '../src/client/context-pressure.js'
import { contextPressureZh, contextPressureZhTW } from '../src/client/context-pressure-i18n.js'
import { DICTIONARY, installLocale } from '../src/client/i18n.js'

const address = { instanceId: 'pressure-test', conversationId: 'main-a', observationId: 'worker-observation', generation: '1' }
const policy = { thresholds: { reduce: 0.5, externalize: 0.7, checkpoint: 0.8, compact: 0.9 } }
const forecast = { projectedTokens: 9000, windowTokens: 10000, pressure: 'compact' }
const original = { id: 'original', available: true, totalBytes: 100, source: 'list_files' }
const external = { id: 'spill', kind: 'externalize', status: 'applied', trigger: 'inline-limit', at: 100, evidenceId: original.id,
  totalBytes: original.totalBytes }
const compression = { id: 'replacement', kind: 'compact', status: 'applied', at: 120, trigger: 'threshold',
  checkpointId: 'private-reference', range: { startSeq: 1, endSeq: 7 }, retained: ['originalGoal', 'decisions'],
  summarySource: 'selected-notes', notes: ['Verified count.'],
  history: { method: 'event-json-utf8-v1', beforeTokens: 2500, afterTokens: 375, savedTokens: 2125 } }
const report = { id: 'report', policy, forecast, actions: [external, compression] }
const turn = { id: 'turn-1', role: 'worker', generation: '1', current: true, startSeq: 8, endSeq: 13,
  remaining: { kind: 'actual', tokens: 3000 }, windowTokens: 10000, pressureHistory: [report], evidence: [original] }
const page = { role: turn.role, items: [turn], contextPolicy: { thresholds: { ...policy.thresholds, compact: 0.96 } } }

async function mount(t) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost/' })
  window.innerWidth = 1000
  const { document } = window
  const globals = { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const show = props => act(async () => root.render(h(ContextPressureHistory, { page, address, ...props })))
  const text = () => document.body.textContent
  const click = async name => {
    const node = [...document.querySelectorAll('button')].find(button => button.textContent === name)
    assert.ok(node, `Missing button ${name}`)
    await act(async () => node.click())
  }
  return { show, text, click, document }
}

test('context pressure at 1000 CSS px separates next thresholds from history, deduplicates successes and expands without calls', async t => {
  const { show, text, document } = await mount(t)
  const failure = { id: 'failure', kind: 'compact', status: 'failed', at: 130, trigger: 'input-limit', reason: 'persistence' }
  const skipped = { ...failure, id: 'skip', status: 'skipped', reason: 'unsettled' }
  const attempt = { id: 'attempt', beforeNext: true, actions: [failure, skipped] }
  const current = { ...turn, pressureHistory: [report, report, attempt] }
  const calls = []
  await show({ page: { ...page, items: [current] }, call: (...args) => calls.push(args) })
  assert.match(text(), /Projected pressure at 70% occupancy · Externalize results · Actual/u)
  assert.match(text(), /96%From 9,600 tokens/u)
  assert.match(text(), /9,000 of 10,000 tokens · 90% · Attempt compression/u)
  assert.match(text(), /90%From 9,000 tokens/u)
  assert.match(text(), /Confirmed on this page · Compressions 1 · External results 1/u)
  const summaries = document.querySelectorAll('summary')
  assert.equal(summaries.length, 4)
  await act(async () => { for (const summary of summaries) summary.click() })
  assert.deepEqual(calls, [])
  assert.match(text(), /Before the following request/u)
  assert.match(text(), /Storage could not confirm the change/u)
  assert.match(text(), /No settled history range/u)
  assert.match(text(), /Replaced events 1–7/u)
  assert.match(text(), /Estimated savings · 2,125 tokens/u)
  assert.match(text(), /UTF-8 JSON bytes divided by three/u)
  assert.match(text(), /Original goal · Decisions/u)
  assert.match(text(), /Verified count/u)
  assert.match(CONTEXT_PRESSURE_CSS, /@container pressure/u)
  assert.match(CONTEXT_PRESSURE_CSS, /:focus-visible/u)
})

test('context pressure reads authorized evidence one page at a time and clears old content on revocation', async t => {
  const { show, text, click, document } = await mount(t)
  const requests = []
  const call = async (endpoint, request, signal) => {
    requests.push({ endpoint, request, signal })
    if (request.after) throw new Error('Access changed')
    return { evidenceId: original.id, turnId: turn.id, text: 'First evidence page', pagination: { cursor: 'second' } }
  }
  const prior = { ...address, after: 'turn-cursor', limit: 2 }
  await show({ call, address: prior })
  assert.doesNotMatch(text(), /Next request thresholds/u)
  await click('View evidence')
  assert.equal(requests[0].endpoint, 'observe-context-evidence')
  assert.deepEqual(requests[0].request, { ...address, turnId: turn.id, evidenceId: original.id, maxBytes: 4096 })
  assert.match(text(), /First evidence page/u)
  await click('Next evidence page')
  assert.equal(requests[1].request.after, 'second')
  assert.doesNotMatch(text(), /First evidence page/u)
  assert.match(text(), /Evidence is no longer available/u)
  await click('Retry')
  assert.match(text(), /First evidence page/u)
  const limited = { ...turn, evidence: [{ available: false, totalBytes: 100 }], pressureHistory: [{ ...report, actions: [] }] }
  await show({ call, turn, page: { ...page, items: [limited] } })
  assert.doesNotMatch(text(), /Verified count|First evidence|private-reference/u)
  assert.equal(document.querySelector('button'), null)
  await show({ call, readOnly: true })
  assert.doesNotMatch(text(), /Verified count|private-reference|list_files|View evidence/u)
  assert.match(text(), /Estimated savings/u)
  assert.equal(requests.length, 3)
})

test('context pressure aborts pending reads on a reader switch and rejects a different generation or evidence reply', async t => {
  const { show, text, click } = await mount(t)
  const pending = Promise.withResolvers()
  let signal
  const call = (_endpoint, _request, active) => {
    signal = active
    return pending.promise
  }
  await show({ call, scope: 'owner-a' })
  await click('View evidence')
  assert.equal(signal.aborted, false)
  await show({ call, scope: 'owner-b' })
  assert.equal(signal.aborted, true)
  await act(async () => pending.resolve({ evidenceId: original.id, turnId: turn.id, text: 'Late reply' }))
  assert.doesNotMatch(text(), /Late reply/u)
  await show({ call: async () => ({ evidenceId: 'other', turnId: turn.id, text: 'Wrong evidence' }) })
  await click('View evidence')
  assert.doesNotMatch(text(), /Wrong evidence/u)
  assert.match(text(), /Evidence is no longer available/u)
  await show({ address: { ...address, generation: '2' } })
  assert.equal(text(), 'Turn context is unavailable.')
})

test('context pressure shows unknowns for old turns and missing or incompatible readings', async t => {
  const { show, text } = await mount(t)
  const old = { ...turn, current: false, pressureHistory: undefined }
  await show({ page: { ...page, items: [old] } })
  assert.match(text(), /This turn has no detailed pressure record/u)
  assert.doesNotMatch(text(), /Confirmed on this page|Next request thresholds|Estimated savings/u)
  const gaps = ['before', 'after', 'both', 'method', 'operation']
  const actions = gaps.map(gap => ({ ...compression, id: gap, history: { gap } }))
  await show({ page: { ...page, items: [{ ...old, pressureHistory: [{ id: 'incomplete', actions }] }] } })
  for (const message of ['Missing history before', 'Missing history after', 'Both history readings', 'Estimation methods differ',
    'Readings belong to different replacements', 'No policy snapshot available']) assert.ok(text().includes(message), message)
  assert.doesNotMatch(text(), /Estimated savings|Next request thresholds/u)
})

test('context pressure in Simplified and Traditional Chinese preserves substitutions and translates the action history', async t => {
  const { show, text } = await mount(t)
  const params = key => (key.match(/\{\w+\}/gu) ?? []).sort()
  for (const [language, values] of [['zh', contextPressureZh], ['zh-TW', contextPressureZhTW]]) {
    for (const [key, value] of Object.entries(values)) assert.deepEqual(params(value), params(key), key)
    const dictionary = { ...DICTIONARY[language], ...values }
    const dispose = installLocale({ getLocale: () => ({ active: language }), register() {},
      bind: () => (key, data) => (dictionary[key] ?? key).replace(/\{(\w+)\}/gu, (_, name) => data[name]) })
    try {
      await show({ scope: language })
      assert.match(text(), /压缩记录|壓縮記錄/u)
      assert.match(text(), /估算节省|估算節省/u)
      assert.doesNotMatch(text(), /\{\w+\}|History compression|Next request thresholds|Recorded actions/u)
    } finally { dispose() }
  }
})
