import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { ContextUsage, CONTEXT_USAGE_CSS } from '../src/client/context-usage.js'
import { contextUsageZh, contextUsageZhTW } from '../src/client/context-usage-i18n.js'
import { DICTIONARY, installLocale } from '../src/client/i18n.js'
import { chooseMenu } from './helpers/menu-select.js'

const address = { instanceId: 'fixture', conversationId: 'work' }
const actual = tokens => ({ kind: 'actual', tokens })
const missing = { kind: 'unavailable' }
const cost = { kind: 'estimated', currency: 'USD', basis: 'recorded', amount: 0.00016, calls: 1 }
const latest = { id: 'latest', role: 'main', generation: '1', current: true, observedAt: 10000, startSeq: 10, endSeq: 16,
  provider: 'mock', model: 'wide', windowTokens: 10000, reserveTokens: 1500, input: actual(6310), output: missing,
  remaining: { kind: 'estimated', tokens: 2190 }, estimates: { system: 300, history: 2200, task: 500, memory: 250,
    tools: 110, results: 2400, output: 1500 }, tools: ['read_file', 'read_memory'], called: ['read_file'],
  loaded: [{ kind: 'skill', name: 'review', uses: 1, tokens: 44 }],
  usage: { calls: 3, reportedCalls: 2, totalTokens: 12000, projectedTokens: 10800, projectedUsage: 1.08,
    budgets: { system: 1000, history: 3500, task: 1500, memory: 1500, tools: 500, results: 500, output: 1500 }, costs: [cost] } }
const previous = { ...latest, id: 'previous', current: false, generation: '0', model: 'small', windowTokens: 4000,
  observedAt: 9000, startSeq: 120, endSeq: 135, input: actual(2040), output: actual(60), remaining: actual(1900),
  reserveTokens: 600, estimates: { results: 40, task: 0 }, tools: [], called: [], loaded: [],
  usage: { calls: 1, reportedCalls: 1, totalTokens: 2100, costs: [cost] } }
const legacy = { id: 'legacy', role: 'main', generation: '0', current: false, startSeq: 1, endSeq: 12,
  observedAt: 5000, remaining: missing, input: missing, output: missing, estimates: {} }
const page = { role: 'main', items: [latest, previous, legacy], currentCapabilities: [{ kind: 'mcp', name: 'search' }] }

function mount(context) {
  const { window } = new JSDOM('<button id="opener">Main</button><main></main>')
  const { document } = window
  window.innerWidth = 1000
  const style = document.createElement('style')
  style.textContent = CONTEXT_USAGE_CSS
  document.head.append(style)
  const globals = { window, document, navigator: window.navigator, IS_REACT_ACT_ENVIRONMENT: true }
  const originals = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  const find = selector => document.querySelector(selector)
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  const render = (props = {}) => act(async () => root.render(h(ContextUsage, { role: 'main', address, page,
    onClose: () => { root.render(null); find('#opener').focus() },
    renderTurn: (turn, selectedPage) => h('div', { id: 'evidence' }, `${turn.id} ${selectedPage.role}`), ...props })))
  const click = node => act(async () => node.click())
  const key = (node, value) => act(async () => {
    node.focus()
    node.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
  })
  const choose = (node, value) => chooseMenu(node, value)
  return { document, find, button, render, click, key, choose }
}

test('seven categories show a tool spike, separate allocation, reported turn consumption, reserve and partial costs', async context => {
  const { document, find, render } = mount(context)
  await render()
  assert.equal(document.querySelectorAll('[data-category]').length, 7)
  assert.deepEqual([...find('[data-category=results]').children].map(node => node.textContent),
    ['Tool results', '≈2,400 · Estimated', '≈40 · Estimated', '+2,360', '5% · 500'])
  assert.deepEqual([...find('[data-category=output]').children].map(node => node.textContent),
    ['Output', 'Unavailable', '60 · Actual', 'Unavailable', '15% · 1,500'])
  const text = find('.bt-usage-details').textContent
  assert.match(text, /Output tokensUnavailable.*Output reserve1,500 tokens.*Remaining tokens≈2,190 · Estimated · 21.9%/u)
  assert.match(text, /Turn tokens across all calls12,000 · Actual · Partial coverage.*2 of 3 calls reported usage/u)
  assert.match(text, /Projected window usage108% · 10,800 tokens/u)
  assert.match(text, /Turn costUSD · 0.00016 · Estimated · recorded.*Total cost for 3 loaded turnsUSD · 0.00032 · Estimated · recordedPartial coverage/u)
  assert.match(text, /mock \/ small → mock \/ wide.*Window changed from 4,000 tokens to 10,000 tokens/u)
  assert.match(text, /Tools exposedread_file · read_memory.*Loaded this turnSkill review ×1 44 tokens.*Tools calledread_fileAvailable nowMCP tool search/u)
})

test('keyboard comparison preserves original windows, old tool snapshots, missing values and return to the initiating role', async context => {
  const { document, find, button, render, click, key } = mount(context)
  await render()
  const back = button('Previous turn')
  await key(back, 'ArrowLeft')
  assert.equal(document.activeElement, back)
  assert.equal(find('#evidence').textContent, 'previous main')
  assert.match(find('.bt-usage-details').textContent, /mock \/ small.*4,000 tokens.*Remaining tokens1,900 · Actual · 47.5%/u)
  assert.doesNotMatch(find('main').textContent, /wide|read_file|Skill review/u)
  assert.match(find('[data-category=task]').textContent, /≈0 · Estimated/u)
  assert.match(find('main').textContent, /Loaded this turnNoneTools calledNoneAvailable nowMCP tool search/u)
  await key(back, 'ArrowLeft')
  assert.equal(find('#evidence').textContent, 'legacy main')
  assert.match(find('main').textContent, /Loaded this turnUnavailableTools calledUnavailableAvailable nowMCP tool search/u)
  assert.match(find('main').textContent, /Turn tokens across all callsUnavailable.*Projected window usageUnavailable/u)
  assert.doesNotMatch(find('[data-category=results]').textContent, /0/u)
  await key(back, 'ArrowRight')
  assert.equal(find('#evidence').textContent, 'previous main')
  await click(button('Back to Main'))
  assert.equal(document.activeElement, find('#opener'))
  assert.equal(find('.bt-context-usage'), null)
})

test('trend values follow generation and request order, with selectable categories, a common scale and explicit gaps', async context => {
  const { find, render, button, click, choose } = mount(context)
  await render()
  await click(button('Usage trend'))
  const rows = [...find('.bt-usage-trend').querySelectorAll('li')]
  assert.equal(rows.length, 3)
  assert.equal(rows[0].querySelector('.bt-usage-track>span'), null)
  assert.match(rows[0].textContent, /Historical generation 0.*#1–12.*Unavailable/u)
  assert.match(rows[1].textContent, /small.*4,000 tokens.*≈40 · Estimated/u)
  assert.match(rows[2].textContent, /Current generation 1.*wide.*10,000 tokens.*≈2,400 · Estimated/u)
  assert.equal(rows[2].querySelector('.bt-usage-track>span').style.width, '100%')
  await choose(find('.bt-usage-trend [aria-haspopup="menu"]'), 'output')
  assert.match(rows[1].textContent, /60 · Actual/u)
  assert.equal(rows[2].querySelector('.bt-usage-track>span'), null)
  await click(rows[1].querySelector('button'))
  assert.equal(find('.bt-context-controls [aria-haspopup="menu"]').dataset.value, previous.id)
  assert.equal(find('#evidence').textContent, 'previous main')
  await choose(find('.bt-context-controls [aria-haspopup="menu"]'), latest.id)
  assert.equal(find('#evidence').textContent, 'latest main')
})

test('an exact Worker link loads adjacent pages only by request and preserves its authorized assignment and generation', async context => {
  const { find, render, button, click } = mount(context)
  const worker = turn => ({ ...turn, role: 'worker', generation: 'g1' })
  const scope = { ...address, observationId: 'assignment-2', generation: 'g1' }
  const calls = []
  const call = async (method, payload) => {
    calls.push({ method, payload })
    return payload.after ? { role: 'worker', items: [worker(legacy)] }
      : { role: 'worker', items: [worker(latest), worker(previous)], cursor: 'older' }
  }
  await render({ role: 'worker', address: { ...scope, turnId: previous.id }, call,
    page: { role: 'worker', items: [worker(previous)] } })
  assert.equal(find('select'), null)
  assert.equal(calls.length, 0)
  assert.match(find('main').textContent, /Historical generation g1.*#120–135.*small/u)
  await click(button('Compare turns'))
  assert.deepEqual(calls, [{ method: 'observe-context', payload: { ...scope, limit: 20 } },
    { method: 'observe-context', payload: { ...scope, limit: 20, after: 'older' } }])
  assert.equal(find('.bt-context-controls [aria-haspopup="menu"]').dataset.value, previous.id)
  assert.match(find('.bt-usage-composition').textContent, /#1–12/u)
  await click(button('Previous turn'))
  assert.equal(find('#evidence').textContent, 'legacy worker')
  await click(button('Next turn'))
  assert.equal(find('#evidence').textContent, 'previous worker')
})

test('exact lookup never substitutes a different turn and drops mismatched or revoked pages', async context => {
  const { find, render, button, click } = mount(context)
  const router = { ...previous, role: 'router' }
  const call = async (_method, payload) => {
    if (payload.turnId) throw new Error('private failure')
    if (payload.after) return { role: 'router', items: [{ ...router, generation: 'other', model: 'wrong-generation' }] }
    return { role: 'router', items: [{ ...router, id: 'other', model: 'wrong-turn' }], cursor: 'find-more' }
  }
  await render({ role: 'router', address: { ...address, observationId: 'brief', turnId: router.id, generation: '0' },
    page: { role: 'router', items: [router] }, call })
  await click(button('Compare turns'))
  assert.doesNotMatch(find('main').textContent, /wrong-turn/u)
  assert.equal(find('#evidence').textContent, 'previous router')
  await click(button('Continue finding this turn'))
  assert.equal(find('#evidence'), null)
  assert.equal(find('[role=alert]').textContent, 'Turn context is unavailable.')
  await click(button('Retry'))
  assert.doesNotMatch(find('main').textContent, /private failure|wrong-generation|small/u)
})

test('earlier and latest page requests discard stale results across Host and authorization changes', async context => {
  const { find, render, button, click } = mount(context)
  const delayed = Promise.withResolvers()
  let signal
  const call = async (_method, payload, cancellation) => {
    if (payload.after === 'older') return { role: 'main', items: [previous] }
    signal = cancellation
    return delayed.promise
  }
  await render({ call, scopeKey: 1, page: { role: 'main', items: [latest], cursor: 'older' } })
  await click(button('Earlier turns'))
  assert.equal(find('#evidence').textContent, 'previous main')
  await click(button('Latest turns'))
  assert.equal(find('#evidence'), null)
  await render({ call, scopeKey: 2, page: { role: 'main', items: [legacy] } })
  assert.equal(signal.aborted, true)
  await act(async () => delayed.resolve(page))
  assert.equal(find('#evidence').textContent, 'legacy main')
  assert.doesNotMatch(find('main').textContent, /wide|small|review|recorded|USD/u)
  await render({ scopeKey: 2, page: { role: 'worker', items: [latest] } })
  assert.equal(find('#evidence'), null)
  assert.equal(find('[role=alert]').textContent, 'Turn context is unavailable.')
})

test('both Chinese dictionaries render the composition, costs, tools and trend with the original values', async context => {
  const { find, render, button, click } = mount(context)
  for (const [active, dictionary, category, trend, forecast] of [
    ['zh', contextUsageZh, '工具结果', '用量趋势', '预测窗口占用'],
    ['zh-TW', contextUsageZhTW, '工具結果', '用量趨勢', '預測視窗佔用'],
  ]) {
    const words = { ...DICTIONARY[active], ...dictionary }
    const dispose = installLocale({ register() {}, getLocale: () => ({ active }), bind: () => (key, params) =>
      (words[key] ?? key).replace(/\{(\w+)\}/gu, (_, name) => String(params[name])) })
    try {
      await render({ scopeKey: active })
      assert.equal(find('[data-category=results]').firstChild.textContent, category)
      assert.ok(find('main').textContent.includes(`${forecast}108%`))
      assert.doesNotMatch(find('main').textContent, /Output reserve|Usage reports|Tools exposed|History|Task|\{count\}/u)
      await click(button(trend))
      assert.match(find('.bt-usage-trend').textContent, /≈2,400/u)
    } finally { dispose() }
  }
})
