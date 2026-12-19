import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createSource } from '../src/client/sources.js'
import { createBoardPosition } from '../src/client/work-board-state.js'
import { timelineLayout, WorkTimeline, WORK_TIMELINE_CSS } from '../src/client/work-timeline.js'
import { workTimelineZh, workTimelineZhTW } from '../src/client/work-timeline-i18n.js'

const rows = ['alpha', 'beta', 'gamma'].map(id => ({ id, workBriefId: `brief-${id}`, ticketId: `ticket-${id}`,
  mainId: 'home', conversationId: 'original', goal: `Verify ${id}`, status: 'running', directionVersion: 2, evidence: 'private' }))
const events = [
  { id: 'one', type: 'interval', kind: 'main-turn', role: 'main', workItemId: 'alpha', start: 100, end: 200 },
  { id: 'two', type: 'interval', kind: 'routing', role: 'router', workItemId: 'beta', start: 120, end: 180 },
  { id: 'three', type: 'interval', kind: 'assignment', role: 'worker', workItemId: 'gamma', start: 140, end: null, ongoing: true },
  { id: 'four', type: 'point', kind: 'direction', role: 'main', workItemId: 'alpha', at: 150, directionVersion: 2, evidenceId: 'note' },
  { id: 'five', type: 'interval', kind: 'external', role: 'worker', workItemId: 'gamma', start: null, end: 170, historical: true },
  { id: 'six', type: 'point', kind: 'delivered', role: 'main', workItemId: 'beta', at: null },
]
const page = (items = events, extra = {}) => ({ items, work: rows.map(({ id }) => ({ id, status: 'running' })),
  start: 0, total: items.length, anchor: 'window', observedAt: 200, ...extra })

async function mount(t, props) {
  const { window } = new JSDOM('<main class="bt-work-results"></main>', { pretendToBeVisual: true })
  Object.defineProperty(window, 'innerWidth', { value: 1000 })
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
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
  const position = createBoardPosition()
  position.change({ scope: 'all', query: 'Verify' })
  const render = extra => act(async () => root.render(extra === null ? null : h(WorkTimeline,
    { instanceId: 'personal', scopeKey: 'reader', items: rows, position, ...props, ...extra })))
  await render({})
  const event = id => document.querySelector(`[data-timeline-event="${id}"]`)
  const click = name => act(async () => [...document.querySelectorAll('button')].find(node => node.textContent === name).click())
  const press = key => act(async () => { document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })) })
  return { document, window, event, click, press, position, render }
}

test('three overlapping roles share one scale, stack simultaneous labels and reserve a column for missing timestamps', () => {
  const layout = timelineLayout(events, 200)
  const marks = [...layout.lanes.values()].flatMap(lane => lane.marks)
  const mark = id => marks.find(value => value.event.id === id)
  assert.equal(mark('one').width, 100)
  assert.equal(mark('two').left, 20)
  assert.equal(mark('three').width, 60)
  assert.equal(mark('four').track, 1)
  assert.equal(mark('five').width, 0)
  assert.equal(mark('five').left, 70)
  assert.ok(mark('six').left > 100)
  assert.equal(layout.untimed, true)
  assert.match(WORK_TIMELINE_CSS, /\.bt-timeline-scroll\{overflow:auto;overscroll-behavior:contain/u)
  assert.deepEqual(Object.keys(workTimelineZh), Object.keys(workTimelineZhTW))
  assert.equal(workTimelineZh['Parallel timeline'], '并行时间线')
  assert.equal(workTimelineZhTW['Parallel timeline'], '並行時間軸')
})

test('filtered work, chronological keyboard reading, evidence and selection survive switching views and returning from detail', async t => {
  const calls = []
  const opened = []
  const sections = []
  const visits = []
  const selected = createSource('beta')
  const selection = createSource(null)
  const details = { selected, selection, open(node, item, position) {
    opened.push({ node, item, position })
    selected.set(item.workItemId)
    selection.set({ target: item })
  }, showSection: section => sections.push(section) }
  const { document, event, click, press, window, render, position } = await mount(t, {
    details, onEvidence: visit => visits.push(visit), call: async (endpoint, payload) => {
      assert.equal(endpoint, 'work-timeline')
      calls.push(payload)
      return page()
    },
  })
  assert.equal(window.innerWidth, 1000)
  assert.equal(calls[0].items.length, 3)
  assert.deepEqual(calls[0].items[0], { conversationId: 'original', mainId: 'home', workBriefId: 'brief-alpha',
    workItemId: 'alpha', ticketId: 'ticket-alpha' })
  assert.equal(event('two').getAttribute('aria-current'), 'true')
  assert.match(event('three').title, /In progress/u)
  assert.match(event('five').title, /Start unknown.*Historical event/u)
  assert.match(event('six').title, /Time unknown/u)
  const labels = events.map(row => event(row.id).getAttribute('aria-label'))
  await act(async () => event('two').focus())
  await press('ArrowRight')
  assert.equal(document.activeElement, event('three'))
  await click('Event list')
  assert.equal(document.activeElement, event('three'))
  assert.deepEqual([...document.querySelectorAll('ol [data-timeline-event]')].map(node => node.getAttribute('aria-label')), labels)
  await press('End')
  assert.equal(document.activeElement, event('six'))
  await press('Home')
  assert.equal(document.activeElement, event('one'))
  const frame = document.querySelector('.bt-timeline-scroll')
  frame.scrollTop = 221
  frame.scrollLeft = 33
  await act(async () => event('four').click())
  assert.equal(opened[0].node, event('four'))
  assert.equal(opened[0].position, position)
  assert.equal(opened[0].item.workItemId, 'alpha')
  assert.deepEqual(sections, ['direction'])
  assert.equal(visits[0].event.evidenceId, 'note')
  await render(null)
  await render({})
  assert.equal(calls.at(-1).after, 'window')
  assert.equal(document.querySelector('.bt-timeline-scroll').scrollTop, 221)
  assert.equal(document.querySelector('.bt-timeline-scroll').scrollLeft, 33)
  assert.equal(event('four').tabIndex, 0)
  assert.equal(event('four').getAttribute('aria-current'), 'true')
  assert.equal(position.criteria.getSnapshot().query, 'Verify')
})

test('arrow keys cross bounded pages and late termination preserves the selected event', async t => {
  const seen = []
  let ended = false
  const { event, document, press, render } = await mount(t, { call: async (_, payload) => {
    seen.push(payload)
    if (payload.after === 'next' || payload.after === 'second') {
      const job = ended ? { ...events[2], ongoing: false, end: 199 } : events[2]
      return page([job, events[3]], { start: 2, previous: 'prev', anchor: 'second', total: 4 })
    }
    return page(events.slice(0, 2), { cursor: 'next', total: 4 })
  } })
  await act(async () => event('two').focus())
  await press('ArrowDown')
  assert.equal(seen.at(-1).after, 'next')
  assert.equal(document.activeElement, event('three'))
  ended = true
  await render({ items: [...rows] })
  assert.equal(document.activeElement, event('three'))
  assert.doesNotMatch(event('three').title, /In progress/u)
  await press('ArrowUp')
  assert.equal(seen.at(-1).after, 'prev')
  assert.equal(document.activeElement, event('two'))
})

test('a late result cannot cross a new scope, and revocation or an older Host clears the timeline', async t => {
  const old = Promise.withResolvers()
  const revoked = []
  let called = 0
  const { render, document, event } = await mount(t, { revoke: error => { revoked.push(error.code) },
    call: async () => ++called === 1 ? old.promise : page([events[1]]) })
  await render({ scopeKey: 'other-reader' })
  assert.ok(event('two'))
  await act(async () => old.resolve(page([events[0]])))
  assert.equal(event('one'), null)
  assert.ok(event('two'))
  await render({ scopeKey: 'other-reader', items: [...rows], call: async () => { throw Object.assign(new Error(), { code: 'CLIENT_REVOKED' }) } })
  assert.deepEqual(revoked, ['CLIENT_REVOKED'])
  assert.equal(event('two'), null)
  assert.match(document.body.textContent, /Access denied/u)
  await render({ scopeKey: 'legacy', call: async () => { throw Object.assign(new Error(), { code: 'HTTP_404' }) } })
  assert.match(document.body.textContent, /Host does not provide a work timeline/u)
})
