import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { ExecutionPauseSettings } from '../src/client/execution-pauses.js'

async function mount(t, call) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost/' })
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
  const render = instanceId => act(async () => root.render(createElement(ExecutionPauseSettings, { binding: { instanceId }, call })))
  await render('local')
  const button = label => [...document.querySelectorAll('button')].find(element => (element.getAttribute('aria-label') ?? element.textContent) === label)
  const click = label => act(async () => button(label).click())
  const select = (label, value) => act(async () => {
    const element = document.querySelector(`select[aria-label="${label}"]`)
    element.value = value
    element.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  return { document, button, click, select, render }
}

const item = { targetId: 'work-a', ticketId: 'ticket-a', title: 'Check the build', pausedBy: [] }
const snapshot = { at: 1000, layers: [], projects: [{ id: 'project-a', name: 'Example' }], work: [item], schedules: [], inFlight: [] }

test('pause settings select all four scopes, keep revisions and reuse the same command on retry', async t => {
  const writes = []
  const layers = [{ scope: 'work', targetId: 'work-a', paused: false, revision: 2, updatedAt: 100 }]
  const { document, button, click, select } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'execution-pause-list') return { ...snapshot, layers: [...layers] }
    assert.equal(endpoint, 'execution-pause-set')
    writes.push(input)
    if (writes.length === 1) throw new Error('Retry this change.')
    const { scope, targetId, paused, expectedRevision } = input
    layers.unshift({ scope, targetId, paused, revision: expectedRevision + 1, updatedAt: 500 })
  })
  assert.match(document.body.textContent, /Stop generating ends only the current reply/u)
  assert.equal(button('Pause').disabled, true)
  await select('Work', 'work-a')
  await click('Pause')
  assert.match(document.querySelector('[role=alert]').textContent, /Retry this change/u)
  await click('Pause')
  assert.equal(button('Paused').disabled, true)
  assert.deepEqual(writes[0], writes[1])
  assert.ok(writes[0].commandId)
  assert.deepEqual(writes[0], { commandId: writes[0].commandId, instanceId: 'local', scope: 'work', targetId: 'work-a',
    expectedRevision: 2, paused: true })
  await select('Pause scope', 'project')
  assert.equal(button('Pause').disabled, true)
  await select('Project', 'project-a')
  await click('Pause')
  assert.equal(writes[2].targetId, 'project-a')
  for (const scope of ['background', 'all']) {
    await select('Pause scope', scope)
    await click('Pause')
    assert.equal(writes.at(-1).scope, scope)
    assert.equal(writes.at(-1).expectedRevision, 0)
    assert.equal(Object.hasOwn(writes.at(-1), 'targetId'), false)
  }
  assert.equal(new Set(writes.map(write => write.commandId)).size, 4)
})

test('a successful pause keeps stale controls disabled until the updated revision arrives', async t => {
  const refresh = Promise.withResolvers()
  const writes = []
  const { button, click, select } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'execution-pause-list') return writes.length ? refresh.promise : snapshot
    writes.push(input)
  })
  await select('Pause scope', 'background')
  await click('Pause')
  assert.equal(button('Pause').disabled, true)
  assert.equal(button('Reload').disabled, true)
  await click('Pause')
  assert.equal(writes.length, 1)
  await act(async () => {
    refresh.resolve({ ...snapshot, layers: [{ scope: 'background', paused: true, revision: 1, updatedAt: 100 }] })
  })
  assert.equal(button('Paused').disabled, true)
  assert.equal(button('Resume · Background automation').disabled, false)
})

test('resume removes only its layer and keeps manual stops and unconfirmed operations visible', async t => {
  const writes = []
  const project = { scope: 'project', targetId: 'project-a', paused: true, revision: 3, updatedAt: 100 }
  const all = { scope: 'all', paused: true, revision: 5, updatedAt: 200 }
  const { document, click, button } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'execution-pause-list') {
      const layers = writes.length ? [project] : [all, project]
      return { ...snapshot, layers, work: [{ ...item, pausedBy: layers, manualStop: { cancellationConfirmed: false } },
        { targetId: 'work-b', title: 'Check results', pausedBy: [], scheduledPause: true }],
        schedules: [{ ruleId: 'daily-main', title: 'Daily report', targetId: 'daily-main', pausedBy: layers }],
        inFlight: [{ kind: 'remote-job', id: 'remote-a', ticketId: 'ticket-a', state: 'running' },
          { kind: 'job', id: 'cancel-a', ticketId: 'ticket-a', state: 'cancelling' }, { kind: 'mcp', id: 'call-a', state: 'unknown' }] }
    }
    writes.push({ endpoint, input })
  })
  await click('Resume · All execution')
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0], { endpoint: 'execution-pause-set', input: { commandId: writes[0].input.commandId,
    instanceId: 'local', scope: 'all', expectedRevision: 5, paused: false } })
  assert.equal(button('Resume · All execution'), undefined)
  assert.ok(button('Resume · Project · Example'))
  const text = document.body.textContent
  assert.match(text, /Other pauses, permissions and budgets still apply/u)
  assert.match(text, /Manual stop/u)
  assert.match(text, /Scheduled tasks · Paused/u)
  assert.match(text, /Daily report/u)
  assert.match(text, /Daily reportScheduled tasks · daily-main · Project · ExamplePaused/u)
  assert.match(text, /Remote job · Check the buildremote-aRunning/u)
  assert.match(text, /cancel-aCancellation unconfirmed/u)
  assert.match(text, /call-aUnknown/u)
  assert.doesNotMatch(text, /Cancelled|Terminated/u)
})

test('switching Instances discards delayed observations and reports incomplete history after a reload', async t => {
  const pending = Promise.withResolvers()
  let retry = false
  const { document, render, click } = await mount(t, async (endpoint, input) => {
    assert.equal(endpoint, 'execution-pause-list')
    if (input.instanceId === 'local') return pending.promise
    if (!retry) throw new Error('Temporarily unavailable.')
    return { ...snapshot, work: [], truncated: true }
  })
  await render('other')
  await act(async () => { pending.resolve(snapshot) })
  assert.match(document.querySelector('[role=alert]').textContent, /Temporarily unavailable/u)
  assert.doesNotMatch(document.body.textContent, /Check the build/u)
  retry = true
  await click('Reload')
  assert.match(document.body.textContent, /Only part of the work and operation history/u)
  assert.doesNotMatch(document.body.textContent, /No operations reported in flight|Check the build/u)
})
