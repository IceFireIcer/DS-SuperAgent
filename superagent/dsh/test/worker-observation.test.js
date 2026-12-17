import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkerObservation } from '../src/client/worker-observation.js'
import { workerObservationZh, workerObservationZhTW } from '../src/client/worker-observation-i18n.js'

const binding = { instanceId: 'product', mainId: 'owner', conversationId: 'main', mainSessionId: 'main-1', generation: 1 }
const card = ticketId => ({ role: 'worker', ticketId, workBriefId: 'brief', workItemId: `item-${ticketId}` })
const makeRun = (number, sessionNumber, current = false) => ({ assignmentId: `a${number}`, sessionId: `s${sessionNumber}`,
  generation: `g${number}`, number, sessionNumber, current, state: current ? 'running' : 'ended', createdAt: number * 100,
  environment: { kind: 'remote', deviceId: `device-${sessionNumber}`, root: 'D:\\archive' } })
const initial = [makeRun(1, 1), makeRun(2, 1, true)]
const retried = [makeRun(1, 1), makeRun(2, 1), makeRun(3, 2, true)]

function response(query, runs = initial) {
  const run = runs.find(row => query.generation ? row.generation === query.generation : row.current)
  return { ...binding, ...card(query.ticketId), ...run, runs, observationId: `observation-${query.ticketId}`,
    visibility: 'local', status: 'running', goal: `Verify ${query.ticketId}`, contextAvailable: true,
    context: { model: `model-${run.number}`, called: ['read_file'], loaded: ['archive'], available: ['check'] },
    lastStatus: { text: 'Manifest opened', createdAt: 210 },
    report: { result: `result-${run.number}`, evidence: 'Checksum verified', artifacts: [], directionVersion: 1 },
    ...(query.process ? { process: { events: [{ seq: 1, kind: 'assistant-message', text: 'Checked files',
      thinking: 'optional detail' }], hasMore: false } } : {}) }
}

function mount(context, call) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const { window } = dom
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const root = createRoot(document.querySelector('main'))
  const actions = []
  const requests = []
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const render = (ticketId, state = {}) => act(async () => {
    root.render(h(WorkerObservation, { card: card(ticketId), state: { binding, ...state },
      call(endpoint, payload, signal) { requests.push({ endpoint, payload, signal }); return call(payload) },
      onWork: item => actions.push(item), onMain: () => actions.push('main'),
      revoke(error) { if (error.code === 'CLIENT_REVOKED') { actions.push('revoked'); return true } return false } }))
  })
  const click = label => act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === label).click())
  const choose = (index, value) => act(async () => {
    const select = document.querySelectorAll('select')[index]
    select.value = value
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  return { render, document, actions, requests, click, choose, window }
}

test('Worker keeps the selected run, section and scroll through a device retry and offers only read and navigation actions', async context => {
  let runs = initial
  const { render, document, actions, requests, click, choose, window } = mount(context, query => response(query, runs))
  await render('build')
  assert.match(document.body.textContent, /Manifest opened/u)
  assert.equal(document.querySelectorAll('select')[0].options.length, 2)
  assert.equal(document.querySelectorAll('select')[1].options.length, 1)
  await click('Files and results')
  const scroll = document.querySelector('.bt-worker-scroll')
  scroll.scrollTop = 72
  runs = retried
  await render('build', { roleNavigation: { active: [{ ticketId: 'build', generation: 'g3' }] } })
  assert.equal(requests.at(-1).payload.generation, 'g2')
  assert.equal(scroll.scrollTop, 72)
  assert.match(document.body.textContent, /Historical report.*result-2/u)
  await choose(1, 's2')
  assert.match(document.body.textContent, /result-3/u)
  await choose(0, 'a1')
  assert.equal(document.querySelectorAll('select')[1].value, 's1')
  await click('Run history')
  assert.equal(document.querySelectorAll('.bt-worker-runs li').length, 3)
  await click('Context')
  assert.match(document.body.textContent, /model-1.*Loaded this turnarchive.*Tools calledread_file.*Available nowcheck/u)
  await click('Execution log')
  assert.equal(requests.at(-1).payload.thinking, false)
  assert.doesNotMatch(document.body.textContent, /optional detail/u)
  await click('Overview')
  window.localStorage.setItem('ds-superagent:prefs', JSON.stringify({ thinking: true }))
  await click('Execution log')
  assert.equal(requests.at(-1).payload.thinking, true)
  assert.equal(document.querySelector('.bt-worker-events details').open, false)
  assert.equal(document.querySelector('textarea,input,[contenteditable]'), null)
  await click('Manage work')
  await click('Back to Main')
  assert.deepEqual(actions, [{ ticketId: 'build', workItemId: 'item-build' }, 'main'])
  assert.ok(requests.every(item => item.endpoint === 'worker-observation' && item.payload.ticketId === 'build'))
  for (const button of document.querySelectorAll('[data-worker-section]')) {
    assert.ok(workerObservationZh[button.textContent] && workerObservationZhTW[button.textContent])
  }
})

test('late parallel responses cannot replace a new Worker and revocation clears the open view', async context => {
  const first = Promise.withResolvers()
  const { render, requests, actions, document, click } = mount(context, query => {
    if (query.ticketId === 'first') return first.promise
    if (query.process) throw Object.assign(new Error('revoked'), { code: 'CLIENT_REVOKED' })
    return response(query)
  })
  await render('first')
  await render('second')
  assert.equal(requests[0].signal.aborted, true)
  await act(async () => first.resolve(response(requests[0].payload)))
  assert.match(document.body.textContent, /Verify second/u)
  assert.doesNotMatch(document.body.textContent, /Verify first/u)
  const count = requests.length
  await render('second', { roleNavigation: { active: [{ ticketId: 'first', generation: 'g3' }] } })
  assert.equal(requests.length, count)
  await click('Execution log')
  assert.deepEqual(actions, ['revoked'])
  assert.doesNotMatch(document.body.textContent, /Verify second|Manifest opened|Manage work/u)
  await render('first', { connection: { connected: true, capabilities: [] } })
  assert.equal(requests.length, count + 1)
  assert.ok(document.querySelector('[role=alert]'))
})
