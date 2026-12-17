import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RoleContextMeter, RoleContextPage } from '../src/client/role-context.js'

const main = { kind: 'actual', tokens: 300, windowTokens: 1000, previousWindowTokens: 2000,
  input: { kind: 'actual', tokens: 640 }, output: { kind: 'actual', tokens: 60 }, reserveTokens: 150,
  generation: '0', provider: 'mock', model: 'small', observedAt: 0, turnId: 'main-turn', startSeq: 10, endSeq: 16 }
const router = { ...main, windowTokens: 4000, previousWindowTokens: undefined, generation: '2',
  kind: 'estimated', tokens: 2680, model: 'wide', observationId: 'route', workBriefId: 'brief', briefTitle: 'Review',
  input: { kind: 'estimated', tokens: 720 }, output: { kind: 'unavailable' }, reserveTokens: 600, turnId: 'router-turn' }

function worker(index) {
  return { ticketId: `ticket-${index}`, title: `Check ${index}`, assignmentId: `job-${index}`, sessionId: `session-${index}`,
    observationId: `observe-${index}`, workBriefId: 'brief', briefTitle: 'Review', workItemId: `item-${index}`, generation: 'g1',
    remaining: { ...main, generation: 'g1', tokens: index, input: { kind: 'actual', tokens: 940 - index },
      previousWindowTokens: undefined, turnId: `worker-turn-${index}` } }
}

function snapshot(active) {
  return { conversationId: 'review', mainId: 'owner', mainSessionId: 'main-session', generation: 0, remaining: main,
    routerGeneration: 2, routerRemaining: router, active, history: [worker(80)] }
}

async function mount(context, call) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/', pretendToBeVisual: true })
  const { document } = dom.window
  const globals = { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const opened = []
  const render = navigation => act(async () => root.render(h(RoleContextPage, {
    navigation, instanceId: 'fixture', conversationId: 'review', call, onOpenRole: target => opened.push(target),
  })))
  const click = element => act(async () => element.click())
  const row = role => document.querySelector(`[data-context-row="${role}"]`)
  return { document, render, click, row, opened }
}

test('the sidebar and the comparison use the same remaining scale, including zero, tiny balances and unknown windows', () => {
  const meter = remaining => JSDOM.fragment(renderToStaticMarkup(h(RoleContextMeter, { remaining }))).firstChild
  for (const [tokens, windowTokens, label] of [[0, 2000, '0%'], [1, 100000, '<0.1%'], [110, 4000, '2.8%'],
    [300, 1000, '30%'], [2680, 4000, '67%'], [99999, 100000, '>99.9%'], [500, 500, '100%']]) {
    const value = meter({ kind: 'actual', tokens, windowTokens })
    assert.equal(value.querySelector('b').textContent, label)
    const scale = value.querySelector('[role=meter]')
    assert.equal(scale.getAttribute('aria-valuenow'), String(tokens))
    assert.equal(scale.getAttribute('aria-valuemax'), String(windowTokens))
    assert.equal(scale.firstChild.style.width, `${100 * tokens / windowTokens}%`)
  }
  for (const remaining of [undefined, { kind: 'unavailable' }, { ...main, windowTokens: 0 }, { ...main, tokens: -1 },
    { ...main, tokens: 1001 }]) {
    const value = meter(remaining)
    assert.equal(value.textContent, 'Context unavailable')
    assert.equal(value.querySelector('[role=meter]'), null)
  }
  assert.equal(meter({ kind: 'actual', tokens: 0 }).textContent, '0 tokens left · Actual')
})

test('50 Workers render without detail calls, then one click selects the exact assignment, generation and turn', async context => {
  const calls = []
  const { document, render, click, row, opened } = await mount(context, async (method, payload) => {
    calls.push({ method, payload })
    return { role: 'worker', items: [{ ...main, id: payload.turnId, role: 'worker', generation: 'g1',
      current: true, model: 'selected-request', remaining: { kind: 'actual', tokens: 0 } }] }
  })
  const active = Array.from({ length: 50 }, (_, index) => worker(index))
  await render(snapshot(active))
  assert.equal(document.querySelectorAll('[data-context-row]').length, 52)
  assert.equal(row('main').querySelector('time').dateTime, new Date(0).toISOString())
  const sidebar = JSDOM.fragment(renderToStaticMarkup(h(RoleContextMeter, { remaining: main })))
  assert.equal(row('main').querySelector('.bt-role-meter').textContent, sidebar.textContent)
  assert.equal(row('main').querySelector('[role=meter] span').style.width, sidebar.querySelector('[role=meter] span').style.width)
  assert.match(row('main').textContent, /Generation 0.*300 tokens left · Actual30%.*mock \/ small.*2,000 to 1,000.*640Actual60Actual150/u)
  assert.match(row('router').textContent, /Review.*2,680 tokens left · Estimated67%.*wide.*4,000.*720Estimated—600/u)
  assert.equal((document.body.textContent.match(/Input includes cached tokens/gu) ?? []).length, 1)
  assert.equal(row('worker').querySelector('[role=meter]').getAttribute('aria-valuenow'), '0')
  assert.equal(document.querySelector('[data-assignment="job-80"]'), null)
  await click(document.querySelector('header button'))
  assert.ok(document.querySelector('[data-assignment="job-80"]'))
  assert.equal(calls.length, 0)
  await click(row('worker').querySelector('th button'))
  assert.deepEqual(opened, [{ instanceId: 'fixture', conversationId: 'review', mainId: 'owner', role: 'worker',
    observationId: 'observe-0', workBriefId: 'brief', workItemId: 'item-0', ticketId: 'ticket-0', assignmentId: 'job-0',
    generation: 'g1', sessionId: 'session-0', turnId: 'worker-turn-0', startSeq: 10, endSeq: 16 }])
  await click(row('worker').querySelector('[aria-haspopup="dialog"]'))
  assert.deepEqual(calls, [{ method: 'observe-context', payload: { instanceId: 'fixture', conversationId: 'review',
    observationId: 'observe-0', generation: 'g1', turnId: 'worker-turn-0', limit: 1 } }])
  const dialog = document.querySelector('dialog')
  assert.match(dialog.textContent, /Worker.*Check 0.*Assignment job-0.*Current generation g1.*#10–16.*selected-request/u)
  assert.equal(dialog.querySelector('select'), null)
  await click(dialog.querySelector('header button'))
  assert.equal(document.querySelector('dialog'), null)
})

test('a new generation drops outstanding detail, suppresses stale metrics and preserves unrelated rows', async context => {
  const pending = Promise.withResolvers()
  const calls = []
  const { render, click, row, document } = await mount(context, (method, payload) => {
    calls.push({ method, payload })
    return pending.promise
  })
  const first = worker(1)
  await render(snapshot([first, worker(2)]))
  const stable = document.querySelector('[data-assignment="job-2"]')
  await click(row('worker').querySelector('[aria-haspopup="dialog"]'))
  const next = { ...first, generation: 'g2', assignmentId: 'next' }
  await render(snapshot([next, worker(2)]))
  await act(async () => pending.resolve({ role: 'worker', items: [{ ...main, role: 'worker', generation: 'g1',
    id: first.remaining.turnId, model: 'late-model' }] }))
  assert.equal(document.querySelector('dialog'), null)
  assert.doesNotMatch(document.body.textContent, /late-model/u)
  assert.match(row('worker').textContent, /Generation g2Context unavailable/u)
  assert.equal(row('worker').querySelector('[aria-haspopup="dialog"]'), null)
  assert.equal(document.querySelector('[data-assignment="job-2"]'), stable)
  await render(snapshot([{ ...next, remaining: { ...main, generation: 'g2', model: 'new-model' } }, worker(2)]))
  assert.match(row('worker').textContent, /new-model/u)
  await render({ ...snapshot([next]), conversationId: 'other' })
  assert.equal(document.querySelector('table'), null)
  assert.equal(calls.length, 1)
})

test('a pinned Main turn keeps generation zero and rejects a mismatched response', async context => {
  let payload
  const { render, click, row, document } = await mount(context, async (_method, request) => {
    payload = request
    return { role: 'main', items: [{ ...main, role: 'main', id: 'different-turn', model: 'mismatched' }] }
  })
  await render(snapshot([]))
  await click(row('main').querySelector('[aria-haspopup="dialog"]'))
  assert.deepEqual(payload, { instanceId: 'fixture', conversationId: 'review', generation: '0', turnId: main.turnId, limit: 1 })
  assert.equal(document.querySelector('dialog [role=alert]').textContent, 'Turn context is unavailable.')
  assert.doesNotMatch(document.body.textContent, /mismatched/u)
  await render(null)
  assert.equal(document.querySelector('dialog'), null)
})
