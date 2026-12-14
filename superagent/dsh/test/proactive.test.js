import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { ProactiveApproval, ProactiveRuleFields, proactiveMatch, proactiveModeLabel } from '../src/client/proactive.js'

function mount(t) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const { window } = dom
  const { document } = window
  window.matchMedia = () => ({ matches: true })
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  return { document, render: element => act(async () => root.render(element)), click: node => act(async () => node.click()) }
}

test('rules distinguish preparing from executing and restrict scheduled events to the selected source', async t => {
  const { render, document, click } = mount(t)
  const changes = []
  const fields = mode => h(ProactiveRuleFields, { draft: { mode, budget: {} }, update: (...args) => changes.push(args) })
  await render(fields('observe'))
  assert.equal(document.querySelector('[aria-pressed=true]').textContent, 'Observe')
  assert.equal(document.querySelectorAll('input').length, 0)
  await render(fields('auto'))
  assert.equal(document.querySelector('[aria-pressed=true]').textContent, proactiveModeLabel('prepare'))
  assert.deepEqual([...document.querySelectorAll('input')].map(node => node.value), ['1', '0', '168'])
  await click([...document.querySelectorAll('button')].find(node => node.textContent === 'Execute'))
  assert.deepEqual(changes, [[['mode'], 'execute']])
  await render(fields('execute'))
  assert.match(document.querySelector('[role=status]').textContent, /confirmation/u)
  assert.deepEqual(proactiveMatch({ kind: 'schedule', sourceInstanceId: 'schedule:test' }), {
    sourceInstanceIds: ['schedule:test'], actorKinds: ['system'], addressing: ['direct'] })
  assert.deepEqual(proactiveMatch({ kind: 'github', sourceInstanceId: 'github:a/b' }).actorKinds, ['bot', 'ci'])
})

test('only a local review can submit one exact approval and retry after an unavailable response', async t => {
  const { render, document, click } = mount(t)
  const run = { id: 'result', mode: 'prepare', ruleRevision: 4, isolatedDirectory: 'review', state: 'prepared' }
  const requests = []
  let accepted
  const call = async (endpoint, payload) => {
    requests.push({ endpoint, payload })
    if (requests.length === 1) throw new Error('Try again.')
    return { ...run, authorization: { kind: 'approval' } }
  }
  const approval = props => h(ProactiveApproval, { run, instanceId: 'fixture', call, onApproved: result => { accepted = result }, ...props })
  await render(approval({ remote: true }))
  assert.equal(document.querySelector('button'), null)
  await render(approval({ run: { ...run, state: 'stopped' } }))
  assert.equal(document.querySelector('button'), null)
  await render(approval())
  await click(document.querySelector('button'))
  assert.equal(document.querySelector('[role=alert]').textContent, 'Try again.')
  await click(document.querySelector('button'))
  assert.deepEqual(requests[0], requests[1])
  assert.deepEqual(requests[0], { endpoint: 'proactive-approve', payload: { instanceId: 'fixture', runId: run.id,
    expectedRevision: run.ruleRevision, commandId: 'approve-preparation:result:4' } })
  await render(approval({ run: accepted }))
  assert.equal(document.querySelector('button'), null)
  assert.match(document.querySelector('[role=status]').textContent, /Approved/u)
})
