import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkerObservation, WORKER_OBSERVATION_CSS } from '../src/client/worker-observation.js'
import { workerHandoffZh, workerHandoffZhTW } from '../src/client/worker-handoff-i18n.js'
import { workerObservationZh, workerObservationZhTW } from '../src/client/worker-observation-i18n.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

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
  Object.defineProperty(window, 'innerWidth', { value: 1000 })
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
      call(endpoint, payload, signal) { requests.push({ endpoint, payload, signal }); return call(payload, endpoint, signal) },
      onWork: item => actions.push(item), onMain: () => actions.push('main'),
      revoke(error) { if (error.code === 'CLIENT_REVOKED') { actions.push('revoked'); return true } return false } }))
  })
  const click = label => act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === label).click())
  const choose = (index, value) => chooseMenu(document.querySelectorAll('.bt-worker-picker [aria-haspopup="menu"]')[index], value)
  return { render, document, actions, requests, click, choose, window }
}

test('Worker keeps the selected run, section and scroll through a device retry and offers only read and navigation actions', async context => {
  let runs = initial
  const { render, document, actions, requests, click, choose, window } = mount(context, query => response(query, runs))
  await render('build')
  assert.match(document.body.textContent, /Manifest opened/u)
  const pickers = document.querySelectorAll('.bt-worker-picker [aria-haspopup="menu"]')
  assert.equal((await openMenu(pickers[0])).querySelectorAll('[role="menuitemradio"]').length, 2)
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal((await openMenu(pickers[1])).querySelectorAll('[role="menuitemradio"]').length, 1)
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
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
  assert.equal(document.querySelectorAll('.bt-worker-picker [aria-haspopup="menu"]')[1].dataset.value, 's1')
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

const chain = [
  { ...makeRun(1, 1), arrangementId: 'a1', arrangementNumber: 1, sessionGeneration: 1 },
  { ...makeRun(2, 1), arrangementId: 'a2', arrangementNumber: 2, sessionGeneration: 1, change: 'retry', previousAssignmentId: 'a1' },
  { ...makeRun(3, 2), arrangementId: 'a2', arrangementNumber: 2, sessionGeneration: 2, change: 'rollover', previousAssignmentId: 'a2' },
  { ...makeRun(4, 3, true), arrangementId: 'a4', arrangementNumber: 3, sessionGeneration: 1, change: 'migration', previousAssignmentId: 'a3' },
]

function handoffResponse(query) {
  const page = response(query, chain)
  const automatic = { previousAssignmentId: 'a2', assignmentId: 'a3', stage: 'confirmed', directionVersion: 4,
    timing: { preparedAt: 1, checkpointAt: 2, successorAt: 3 }, throughSeq: 120, switchedAt: 4,
    successorSessionId: 's2', progress: { at: 5, endSeq: 134 } }
  return { ...page, handoff: { authority: 'inactive', currentDirection: 5, currentStatus: 'stopped', constraint: 'stopped',
    ...(['g2', 'g3'].includes(page.generation) ? { automatic } : {}), materials: [
      { field: 'goal', state: 'included', text: 'Verify archive' },
      { field: 'constraints', state: 'reference', text: 'Keep source copy', ref: 'retained-work-id' },
      { field: 'latest', state: 'queued', directionVersion: 5, text: 'Check signature' },
      { field: 'checkpoint', state: 'stale', stage: 'progress', revision: 7, assignmentId: 'a2' },
      { field: 'report', state: 'missing' },
    ] } }
}

test('one Worker entry selects the execution and then the exact context generation without replaying a turn', async context => {
  const { render, document, requests, click, choose, window } = mount(context, handoffResponse)
  await render('archive')
  assert.equal(window.innerWidth, 1000)
  assert.match(WORKER_OBSERVATION_CSS, /bt-worker-materials/u)
  const assignment = document.querySelector('.bt-worker-picker [aria-haspopup="menu"]')
  assert.equal((await openMenu(assignment)).querySelectorAll('[role="menuitemradio"]').length, 3)
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.match(document.body.textContent, /No active execution authority.*Human stop in force/u)
  await choose(0, 'a2')
  const selects = document.querySelectorAll('.bt-worker-picker [aria-haspopup="menu"]')
  assert.equal(selects[0].dataset.value, 'a2')
  const sessions = await openMenu(selects[1])
  assert.deepEqual([...sessions.querySelectorAll('[role="menuitemradio"]')].map(option => option.dataset.value), ['s1', 's2'])
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(selects[1].dataset.value, 's2')
  assert.equal(requests.at(-1).payload.generation, 'g3')
  await click('Context window handoff · First successor progress')
  assert.equal(requests.length, 2)
  const content = document.querySelector('.bt-worker-continuity')
  assert.match(content.textContent, /Run 3 · Session 1 · Direction 5 · Human stop in force/u)
  assert.match(content.textContent, /Run 2 · Session 1→Run 2 · Session 2Direction 4/u)
  assert.match(content.textContent, /Session checkpoint saved.*Binding switched.*#120.*#134/su)
  assert.match(content.textContent, /InheritedVerify archive.*Reference onlyKeep source copy.*Queued.*Check signature.*Out of date.*Record unavailable/su)
  assert.match(document.querySelector('.bt-worker-runs').textContent, /Device migration.*Context window handoff.*Execution retry/u)
  assert.equal(content.querySelector('.bt-worker-materials').open, false)
  await act(async () => content.querySelector('.bt-worker-materials>summary').click())
  assert.equal(content.querySelector('.bt-worker-materials').open, true)
  assert.equal(content.querySelector('dd details').open, false)
  assert.equal(content.querySelector('dd details pre').textContent, 'retained-work-id')
  assert.equal(requests.length, 2)
  await choose(1, 's1')
  assert.deepEqual(requests.at(-1).payload, { instanceId: 'product', conversationId: 'main', workBriefId: 'brief',
    workItemId: 'item-archive', ticketId: 'archive', assignmentId: 'a2', sessionId: 's1', generation: 'g2' })
  assert.equal(document.querySelector('.bt-worker-materials').open, false)
  await click('View current run')
  assert.equal(requests.at(-1).payload.assignmentId, 'a4')
  assert.equal(document.querySelector('.bt-worker-handoff'), null)
  assert.ok(requests.every(row => row.endpoint === 'worker-observation' && !row.payload.process))
  assert.equal(document.querySelector('textarea,input,[contenteditable]'), null)
  for (const key of ['First successor progress', 'Human stop in force', 'Context window handoff', 'Reference only',
    'No active execution authority', 'Completed stages', 'Record unavailable', 'Host recovery', 'Device migration', 'Execution retry']) {
    assert.ok(workerHandoffZh[key] && workerHandoffZhTW[key])
  }
})

test('a late generation read loses its data on Host change and remote history exposes only the binding summary', async context => {
  const pending = Promise.withResolvers()
  let remote = false
  const { render, document, requests, click, choose } = mount(context, query => {
    if (remote) return { ...handoffResponse(query), visibility: 'summary' }
    return query.generation === 'g3' ? pending.promise : handoffResponse(query)
  })
  await render('archive', { connectionGeneration: 1 })
  await click('Run history')
  await choose(0, 'a2')
  const late = requests.at(-1)
  assert.equal(document.querySelector('.bt-worker-materials'), null)
  remote = true
  await render('archive', { connectionGeneration: 2 })
  assert.equal(late.signal.aborted, true)
  await act(async () => pending.resolve(handoffResponse(late.payload)))
  await choose(0, 'a2')
  await click('Run history')
  assert.match(document.body.textContent, /First successor progress/u)
  assert.doesNotMatch(document.body.textContent, /Keep source copy|Check signature|retained-work-id|#120|#134/u)
})

test('closing turn context cancels its request while keeping the Worker observation active', async context => {
  const pending = Promise.withResolvers()
  const { render, document, requests, click } = mount(context, (query, endpoint) =>
    endpoint === 'observe-context' ? pending.promise : response(query))
  await render('archive')
  await click('Context')
  await click('Turn context')
  const observation = requests.find(row => row.endpoint === 'worker-observation')
  const contextRequest = requests.find(row => row.endpoint === 'observe-context')
  assert.ok(contextRequest)
  assert.equal(contextRequest.signal.aborted, false)
  await click('Close')
  assert.equal(contextRequest.signal.aborted, true)
  assert.equal(observation.signal.aborted, false)
  await act(async () => pending.resolve({ role: 'worker', items: [] }))
  assert.equal(document.querySelector('dialog'), null)
  assert.match(document.body.textContent, /model-2/u)
})
