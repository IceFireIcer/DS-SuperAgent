import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { ContextEvidenceChain } from '../src/client/context-evidence-chain.js'
import { contextUsageZh, contextUsageZhTW } from '../src/client/context-usage-i18n.js'
import { ContextUsage, CONTEXT_USAGE_CSS } from '../src/client/context-usage.js'

const address = { instanceId: 'product', conversationId: 'main', observationId: 'worker', generation: 'a', reportId: 'ready' }
const nodes = [
  { id: 'report', kind: 'report', relation: 'direct', state: 'available' },
  { id: 'message', kind: 'message', relation: 'reference', state: 'available' },
  { id: 'old', kind: 'memory', relation: 'summary', state: 'stale' },
  { id: 'spill', kind: 'external', relation: 'read', state: 'restricted', complete: false },
]
const chain = { ...address, role: 'worker', exactTurn: true, turnId: 't', nodes,
  links: [{ from: 'report', to: 'message' }], capabilities: { configured: [{ name: 'review', kind: 'skill' }],
    loaded: [], called: ['read_context_evidence'], available: [{ name: 'inspect', kind: 'mcp' }] } }
const response = (text, cursor) => ({ ...chain, selectedRef: 'message', content: { ref: 'message', text, pagination: { cursor } } })

function mount(context) {
  const { window } = new JSDOM('<main></main>')
  window.innerWidth = 1000
  const { document } = window
  const globals = { window, document, navigator: window.navigator, IS_REACT_ACT_ENVIRONMENT: true }
  const originals = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const render = (call, props = {}) => act(async () => root.render(h(ContextEvidenceChain, { address, call, role: 'worker', ...props })))
  const button = label => [...document.querySelectorAll('button')].find(item => item.textContent === label)
  const click = label => act(async () => button(label).click())
  const invalidate = () => act(async () => window.dispatchEvent(new window.Event('bt-context-evidence-invalidated')))
  return { document, render, button, click, invalidate, root }
}

test('evidence is opt-in, paged in both directions and restores its keyboard anchor without another request', async context => {
  const { document, render, click, button, invalidate } = mount(context)
  const calls = []
  const call = async (endpoint, params) => {
    assert.equal(endpoint, 'context-evidence-chain')
    calls.push(params)
    return params.ref ? params.after ? response('second') : response('first', 'more') : chain
  }
  await render(call, { readOnly: true })
  assert.equal(button('Evidence chain'), undefined)
  await render(call)
  assert.equal(calls.length, 0)
  await click('Evidence chain')
  assert.deepEqual(calls, [address])
  assert.match(document.body.textContent, /Out of date/u)
  assert.match(document.body.textContent, /Partial read/u)
  assert.equal(document.querySelectorAll('.bt-chain-capabilities dt').length, 4)
  await click('Original message')
  assert.equal(document.querySelector('pre').textContent, 'first')
  await click('Next evidence page')
  assert.equal(document.querySelector('pre').textContent, 'second')
  assert.equal(calls[2].after, 'more')
  await click('Previous evidence page')
  assert.equal(calls[3].after, undefined)
  await click('Back to evidence chain')
  assert.equal(document.activeElement, button('Original message'))
  assert.equal(calls.length, 4)
  await click('Original message')
  await invalidate()
  assert.equal(document.querySelector('pre'), null)
  assert.equal(button('Evidence chain').getAttribute('aria-expanded'), 'false')
  assert.equal(calls.length, 5)
})

test('revocation, generation switches and mismatched responses never restore a previous preview', async context => {
  const { document, render, click, invalidate } = mount(context)
  let finish, signal, calls = 0
  const call = async (_endpoint, params, abort) => {
    calls++
    if (!params.ref) return chain
    signal = abort
    return new Promise(resolve => { finish = resolve })
  }
  await render(call)
  await click('Evidence chain')
  await click('Original message')
  await invalidate()
  assert.equal(signal.aborted, true)
  await act(async () => finish(response('late preview')))
  assert.doesNotMatch(document.body.textContent, /late preview/u)
  await click('Evidence chain')
  await click('Original message')
  await render(call, { address: { ...address, generation: 'b' } })
  assert.equal(signal.aborted, true)
  await act(async () => finish(response('late preview')))
  await click('Evidence chain')
  assert.equal(calls, 5)
  assert.ok(document.querySelector('[role=alert]'))
  assert.equal(document.querySelector('pre'), null)
})

test('turn browser keeps a restricted turn read-only and clears earlier evidence on a sharing change', async context => {
  const { root, document, button, invalidate } = mount(context)
  const turn = { role: 'main', id: 'record', startSeq: 1, endSeq: 2, observedAt: 500, estimates: {},
    input: { kind: 'unavailable' }, output: { kind: 'unavailable' }, remaining: { kind: 'unavailable' } }
  const page = { role: 'main', items: [turn] }
  const render = readOnly => act(async () => root.render(h(ContextUsage, { role: 'main', scopeKey: 'one', page, readOnly,
    address: { instanceId: 'product' }, call: assert.fail, renderTurn: () => h('pre', null, 'retained material') })))
  await render(true)
  assert.equal(button('Evidence chain'), undefined)
  await render(false)
  assert.ok(button('Evidence chain'))
  await invalidate()
  assert.equal(document.querySelector('pre'), null)
  assert.match(CONTEXT_USAGE_CSS, /bt-chain-preview/u)
  for (const dictionary of [contextUsageZh, contextUsageZhTW]) {
    for (const label of ['Evidence chain', 'Original message', 'Read this turn', 'Configured this turn', 'Back to evidence chain']) {
      assert.ok(dictionary[label])
    }
  }
})
