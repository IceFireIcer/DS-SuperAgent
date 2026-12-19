import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createSource } from '../src/client/sources.js'
import { createBoardPosition, WorkBoard, WORK_BOARD_CSS } from '../src/client/work-board.js'
import { workHistoryZh, workHistoryZhTw } from '../src/client/work-history-locales.js'
import { workTimelineZh, workTimelineZhTW } from '../src/client/work-timeline-i18n.js'
import { WORK_TIMELINE_CSS } from '../src/client/work-timeline-styles.js'

const instanceId = 'personal'
const address = { conversationId: 'main', mainId: 'home', workBriefId: 'brief', workItemId: 'one', ticketId: 'ticket' }
const current = { ...address, id: 'one', createdAt: 1, goal: 'Current goal', directionVersion: 3, state: 'running', status: 'running',
  notes: [{ id: 'later', text: 'Current note' }], question: { id: 'open' } }
function board(position, row = current) {
  return { position, total: 1, start: 0, items: [row], cursor: 'next', graph: { instanceId, branches: [{ ...row, workItemId: row.id }] } }
}
function frozen({ at, items }, version = 'frozen') {
  const facts = { state: 'waiting', status: 'blocked', directionVersion: 2, generation: 'g2' }
  const source = { kind: 'work-follow-up', id: 'note', at: 6, text: 'Use the updated format' }
  const row = { ...address, ...facts, id: 'one', createdAt: 1, goal: 'Earlier goal', history: { at, direction: source.text,
    reason: 'The format changed', missing: ['validation'], reports: [], evidence: [source], resultStatus: 'superseded',
    needsRevalidation: true, upstream: [], affected: [] } }
  const event = { id: 'event', type: 'point', workItemId: 'one', role: 'main', kind: 'direction', at: 6,
    directionVersion: 2, historical: true, evidenceKind: source.kind, evidenceId: source.id }
  return { instanceId, version, readOnly: true, at, selection: items, position: 7, items: [row], start: 0, total: 1,
    graph: { instanceId, version, dependenciesAvailable: true, branches: [{ ...address, ...facts, dependencies: [],
      worker: { id: 'assignment', generation: 'g2' } }] },
    timeline: { version, readOnly: true, position: 7, observedAt: at, items: [event], start: 0, total: 1, work: [{ ...facts, id: 'one' }] } }
}

async function mount(context) {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true })
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const position = createBoardPosition()
  const locks = []
  const targets = []
  const revoked = []
  const requests = []
  const handlers = { 'work-board': () => board(7), 'work-history': frozen }
  const details = { selected: createSource('live'), selection: createSource({ pinned: true }),
    close(focus) { assert.equal(focus, false); details.selection.set(null) }, open: () => assert.fail('Live details opened') }
  const call = async (endpoint, payload, signal) => {
    requests.push({ endpoint, payload: structuredClone(payload), signal })
    return handlers[endpoint](payload)
  }
  const props = { instanceId, scopeKey: 'owner', historyEnabled: true, position, call, details,
    onHistoryChange: value => locks.push(value), onOpenHistoryEvidence: (target, node) => targets.push({ target, node }),
    onRevoked(failure) {
      if (failure.code !== 'ACCESS_DENIED') return false
      revoked.push(failure.code)
      return true
    },
    onOpenRole: () => assert.fail('Live role opened'),
    renderDetails: () => h('button', null, 'Live detail'), renderQuestion: () => h('button', null, 'Live question') }
  const render = updates => act(async () => root.render(h(WorkBoard, Object.assign(props, updates))))
  const leave = () => act(async () => root.render(null))
  await position.refresh({ instanceId, conversationId: 'main', call, publish() {}, revoke: props.onRevoked })
  await render({})
  const find = selector => document.querySelector(selector)
  const click = target => act(async () => {
    const node = typeof target === 'string' ? [...document.querySelectorAll('button')].find(el => el.textContent === target) : target
    assert.ok(node && !node.disabled, String(target))
    node.focus()
    node.click()
  })
  const load = () => act(async () => {
    find('.bt-work-history-controls form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  })
  return { find, click, load, render, leave, position, document, details, locks, handlers, requests, targets, revoked }
}

test('loading closes pinned details and a single immutable page drives every history view and source jump', async context => {
  const ui = await mount(context)
  const { find, load, click, document, position, details, handlers, requests, targets, locks } = ui
  const first = Promise.withResolvers()
  handlers['work-history'] = () => first.promise
  await load()
  assert.deepEqual(locks, [true])
  assert.equal(details.selection.getSnapshot(), null)
  assert.equal(find('.bt-board-filters,.bt-board-pager,.bt-board-row-actions'), null)
  await act(async () => first.resolve(frozen(requests.at(-1).payload)))
  const check = () => {
    assert.equal(find('.bt-work-board').dataset.historyVersion, 'frozen')
    assert.equal(find('.bt-board-row-actions,.bt-board-filters,.bt-board-pager'), null)
    assert.doesNotMatch(document.body.textContent, /Current goal|Current note|Live detail|Live question|New live goal/)
    assert.equal(details.selected.getSnapshot(), 'live')
  }
  check()
  assert.match(document.body.textContent, /The format changed/)
  assert.match(document.body.textContent, /Requires revalidation/)
  await click('Recorded evidence')
  await click(find('[data-record-kind]'))
  assert.equal(document.activeElement.dataset.historySource, 'work-follow-up')
  assert.deepEqual(targets[0].target, { kind: 'work-history-evidence', instanceId, ...address, at: requests.at(-1).payload.at,
    version: 'frozen', recordKind: 'work-follow-up', recordId: 'note', observedAt: 6, readOnly: true })
  await click('Board')
  assert.ok(find('[data-work-group="waiting"] [data-selected="true"]'))
  check()
  await click('Graph')
  assert.equal(find('.bt-graph-work').getAttribute('aria-current'), 'true')
  assert.equal(find('.bt-graph-role').disabled, true)
  await click(find('.bt-graph-work'))
  check()
  await click('Parallel timeline')
  await click('Event list')
  await click(find('[data-timeline-event]'))
  assert.equal(document.activeElement.dataset.historySource, 'work-follow-up')
  assert.match(document.body.textContent, /Historical status/)
  assert.deepEqual(requests.map(request => request.endpoint), ['work-board', 'work-history'])
  check()
  await click('Graph')
  await click('Show in work list')
  assert.equal(document.activeElement.dataset.workItemId, 'one')
  await act(async () => {
    details.selection.set({ pinned: true })
    position.page.set(board(8, { ...current, id: 'two', ticketId: 'other', goal: 'New live goal' }))
  })
  assert.equal(details.selection.getSnapshot(), null)
  assert.match(document.body.textContent, /Current work has changed/)
  check()
  handlers['work-history'] = payload => frozen(payload, 'revised')
  await load()
  assert.deepEqual(requests.at(-1).payload.items, [address])
  assert.equal(find('.bt-work-board').dataset.historyVersion, 'revised')
  assert.deepEqual(locks, [true])
})

test('returning from Collaboration keeps the frozen page locked through refresh, failure and newer live data', async context => {
  const { load, click, leave, render, find, document, position, handlers, locks } = await mount(context)
  await load()
  const time = find('.bt-work-history-controls input').value
  const checkLocked = () => {
    assert.equal(find('.bt-work-board').dataset.historyVersion, 'frozen')
    assert.equal(find('.bt-work-history-controls input').value, time)
    assert.equal(find('.bt-board-row-actions,.bt-board-filters,.bt-board-pager'), null)
    assert.doesNotMatch(document.body.textContent, /Current goal|Live question/)
    assert.deepEqual(locks, [true])
  }
  await leave()
  await render({})
  checkLocked()
  assert.equal(document.activeElement, find('.bt-board-modes [aria-pressed=true]'))
  const poll = Promise.withResolvers()
  handlers['work-board'] = () => poll.promise
  await act(async () => { void position.refresh() })
  checkLocked()
  await act(async () => poll.reject(new Error('Offline')))
  checkLocked()
  handlers['work-board'] = () => { throw new Error('Offline') }
  await act(async () => { position.focusItem = 'one' })
  assert.equal(position.page.getSnapshot().items, null)
  await click('Return to now')
  assert.match(find('[role="alert"]').textContent, /remains read-only/)
  checkLocked()
  handlers['work-board'] = () => board(9)
  await act(async () => { await position.refresh() })
  assert.match(document.body.textContent, /Current work has changed/)
  checkLocked()
  await click('Return to now')
  assert.deepEqual(locks, [true, false])
  await leave()
  await render({})
  assert.equal(find('[data-history-locked]'), null)
  assert.ok(find('.bt-board-row-actions'))
  assert.match(document.body.textContent, /Live question/)
})

test('a late return cannot unlock a remounted board and a reset discards history while away', async context => {
  const { load, click, leave, render, find, position, locks } = await mount(context)
  const confirmation = Promise.withResolvers()
  await render({ onReturnToPresent: () => confirmation.promise })
  await load()
  await click('Return to now')
  await leave()
  await render({ onReturnToPresent: undefined })
  await act(async () => confirmation.resolve(true))
  assert.deepEqual(locks, [true])
  assert.ok(find('[data-history-locked]'))
  assert.equal(find('.bt-board-row-actions'), null)
  await leave()
  position.reset()
  await render({})
  assert.equal(find('[data-history-locked],.bt-work-board-item'), null)
})

test('expanded historical evidence scrolls within a bounded pane below both timeline modes', async context => {
  const { document, load, click, find } = await mount(context)
  const style = document.createElement('style')
  style.textContent = WORK_TIMELINE_CSS
  document.head.append(style)
  await load()
  await click('Parallel timeline')
  for (const mode of ['Event list', 'Time chart']) {
    await click(mode)
    await click(find('[data-timeline-event]'))
    const timeline = find('.bt-timeline')
    const facts = find('.bt-work-history-facts')
    assert.equal(timeline.nextElementSibling, facts)
    assert.equal(document.activeElement, facts.querySelector('.bt-history-source'))
    const pane = document.defaultView.getComputedStyle(facts)
    assert.equal(pane.overflow, 'auto')
    assert.equal(pane.maxHeight, '45%')
    assert.equal(document.defaultView.getComputedStyle(timeline).overflow, 'auto')
  }
})

test('return starts a fresh authorized read, rejects stale or mismatched versions and waits for host confirmation', async context => {
  const { load, click, find, position, handlers, requests, render, locks, revoked } = await mount(context)
  await load()
  const poll = Promise.withResolvers()
  handlers['work-board'] = () => poll.promise
  await act(async () => { void position.refresh() })
  const signal = requests.at(-1).signal
  handlers['work-board'] = () => board(6)
  await click('Return to now')
  assert.equal(signal.aborted, true)
  await act(async () => poll.resolve(board(8)))
  assert.match(find('[role="alert"]').textContent, /remains read-only/)
  handlers['work-board'] = () => { throw new Error('Offline') }
  await click('Return to now')
  assert.deepEqual(revoked, [])
  assert.ok(find('[data-history-version]'))
  handlers['work-board'] = () => ({ ...board(9), graph: board(9, { ...current, directionVersion: 1 }).graph })
  await click('Return to now')
  assert.equal(find('.bt-board-row-actions'), null)
  handlers['work-board'] = () => board(10)
  await render({ onReturnToPresent: () => false })
  await click('Return to now')
  assert.deepEqual(locks, [true])
  const check = Promise.withResolvers()
  await render({ onReturnToPresent: ({ snapshot, page }) => { assert.equal(snapshot.version, 'frozen'); assert.equal(page.position, 10); return check.promise } })
  await click('Return to now')
  assert.equal(find('.bt-board-row-actions'), null)
  await act(async () => check.resolve(true))
  assert.deepEqual(locks, [true, false])
  assert.equal(find('[data-history-version]'), null)
  assert.ok(find('.bt-board-row-actions'))
})

test('unsupported hosts, mismatched views, an identity switch and an IPC revocation cannot retain stale evidence', async context => {
  const { load, handlers, render, find, locks, requests, revoked, document } = await mount(context)
  handlers['work-history'] = () => { throw Object.assign(new Error(), { code: 'UNSUPPORTED' }) }
  await load()
  assert.match(find('[role="alert"]').textContent, /does not provide work history/)
  handlers['work-history'] = payload => {
    const snapshot = frozen(payload)
    snapshot.timeline.work[0].generation = 'other'
    return snapshot
  }
  await load()
  assert.equal(find('[data-history-version]'), null)
  handlers['work-history'] = frozen
  await load()
  const late = Promise.withResolvers()
  handlers['work-history'] = () => late.promise
  await load()
  await render({ scopeKey: 'other' })
  await act(async () => late.resolve(frozen(requests.at(-1).payload)))
  assert.equal(locks.at(-1), false)
  assert.doesNotMatch(document.body.textContent, /Earlier goal/)
  await render({ scopeKey: 'owner' })
  assert.equal(find('[data-history-version]'), null)
  handlers['work-history'] = frozen
  await load()
  handlers['work-history'] = () => { throw new Error('IPC: This client credential was revoked.') }
  await load()
  assert.deepEqual(revoked, ['ACCESS_DENIED'])
  assert.equal(find('[data-history-version],.bt-work-board-item'), null)
  assert.equal(locks.at(-1), false)
})

test('history styles and Chinese dictionaries include focus, source and time labels', () => {
  assert.match(WORK_BOARD_CSS, /bt-history-source:focus/)
  assert.match(WORK_BOARD_CSS, /bt-work-history-controls/)
  assert.deepEqual(Object.keys(workHistoryZh), Object.keys(workHistoryZhTw))
  for (const dictionary of [workHistoryZh, workHistoryZhTw]) {
    assert.ok(dictionary['Evidence source'] && dictionary['Return to now'])
    for (const [key, value] of Object.entries(dictionary)) {
      assert.deepEqual(value.match(/\{\w+\}/gu), key.match(/\{\w+\}/gu))
    }
  }
  for (const dictionary of [workTimelineZh, workTimelineZhTW]) assert.match(dictionary['Historical status · {status}'], /\{status\}/u)
})
