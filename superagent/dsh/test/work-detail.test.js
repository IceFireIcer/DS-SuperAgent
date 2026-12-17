import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { createSource } from '../src/client/sources.js'
import { mountProduct } from './helpers/mount-product.js'

const message = { id: 'request', sequence: 7, role: 'user', text: 'Check both builds', status: 'completed' }
const reader = { connected: true, address: 'host', instanceId: 'fixture', client: { id: 'reader', label: 'Reader' }, capabilities: ['read'] }

function card(id, version = 2, revision = 1) {
  const ticketId = `ticket-${id}`
  return { brief: { id: 'brief', workItemId: id, mainMessageId: message.id, goal: `Verify ${id}`, planned: true },
    receipt: { status: 'accepted', ticketId }, status: 'running',
    control: { workItemId: id, ticketId, ticketVersion: version, permissions: {},
      assignment: { id: `assignment-${revision}`, state: 'running', generation: `generation-${revision}`, sessionId: 'worker', revision } },
    progress: { running: true, verification: 'missing', deliveries: [] } }
}

function detail(payload, version = 2, revision = 1) {
  const work = card(payload.workItemId, version, revision)
  return { ...payload, goal: work.brief.goal, briefGoal: 'Release', constraints: 'Windows', acceptanceCriteria: 'Start the app',
    directionVersion: version, direction: { text: `Check version ${version}` }, assignment: work.control.assignment,
    environment: { kind: 'remote', id: 'lab' }, project: { workspaceName: 'Apps', projectName: 'Desktop' },
    status: 'running', nextStep: 'Record results', messageId: message.id, messageSequence: message.sequence }
}

function history(works = [card('A'), card('B')], messages = [message]) {
  return { mainSessionId: 'main-fixture', mainId: 'main', generation: 1, works, messages, health: { state: 'ready' } }
}

const board = () => ({ items: ['A', 'B'].map((id, index) => ({ id, workBriefId: 'brief', ticketId: `ticket-${id}`,
  goal: `Verify ${id}`, directionVersion: 2, status: 'running', state: 'running', createdAt: index })) })

async function setup(context, { responses, ...options } = {}) {
  const app = await mountProduct(context, { ...options, responses: {
    'main-conversations': () => ({ items: [{ conversationId: 'main', title: 'Review' }] }), history: () => history(), 'work-board': board,
    'work-detail': payload => detail(payload), ...responses } })
  const { document, act, window, click, requests } = app
  const open = async id => {
    const button = document.querySelector(`[data-open-work="${id}"]`)
    const disclosure = button.closest('details')
    if (disclosure && !disclosure.open) await click(disclosure.querySelector('summary'))
    await click(button)
    return button
  }
  const frame = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(resolve)) })
  const refresh = () => act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
  const reads = () => requests.filter(item => item.endpoint === 'work-detail')
  const panel = () => document.querySelector('[data-work-detail]')
  return { ...app, open, frame, refresh, reads, panel }
}

test('delegation opens on demand, follows the last pinned choice, and restores the trigger on Escape', async context => {
  const { document, requests, open, click, findButton, reads, panel, key, frame } = await setup(context)
  assert.equal(reads().length, 0)
  const start = requests.length
  const first = await open('A')
  assert.deepEqual(reads()[0].payload, { instanceId: 'fixture', conversationId: 'main', mainId: 'main', workBriefId: 'brief',
    workItemId: 'A', ticketId: 'ticket-A' })
  assert.equal(panel().dataset.directionVersion, first.closest('[data-work-item-id]').dataset.directionVersion)
  for (const text of ['Release', 'Verify A', 'Check version 2', 'Windows', 'Start the app', 'Worker', 'Remote', 'Apps / Desktop', 'Record results']) {
    assert.ok(panel().textContent.includes(text), text)
  }
  await click(findButton('Pin work details'))
  const second = await open('B')
  assert.equal(reads().length, 1)
  assert.equal(panel().dataset.workDetail, 'A')
  assert.equal(second.getAttribute('aria-current'), 'true')
  assert.match(panel().textContent, /Unpin to follow/u)
  await open('A')
  assert.doesNotMatch(panel().textContent, /Unpin to follow/u)
  await open('B')
  await click(findButton('Unpin work details'))
  assert.equal(panel().dataset.workDetail, 'B')
  assert.equal(reads().length, 2)
  await key(findButton('Close details'), 'Escape')
  await frame()
  assert.equal(panel(), null)
  assert.equal(document.activeElement, second)
  assert.equal(second.getAttribute('aria-expanded'), 'false')
  assert.equal(second.getAttribute('aria-current'), 'true')
  assert.deepEqual(requests.slice(start).map(request => request.endpoint), ['work-detail', 'work-detail'])
})

test('the Work page restores criteria, selected row and scroll across a paged original and return', async context => {
  const recent = { ...history([], [{ ...message, id: 'recent', sequence: 108 }]), cursor: 108 }
  const { document, window, act, findButton, click, open, reads, panel, frame, requests } = await setup(context, {
    connection: reader, responses: { history: payload => payload.before ? history() : recent },
  })
  await click(findButton('Work'))
  const change = (selector, value) => act(async () => {
    const field = document.querySelector(selector)
    field.value = value
    field.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await change('.bt-work-filter', 'running')
  await change('.bt-work-sort', 'oldest')
  const list = document.querySelector('.bt-work-results')
  list.scrollTop = 235
  await act(async () => list.dispatchEvent(new window.Event('scroll')))
  await open('B')
  assert.equal(panel().dataset.directionVersion, document.querySelector('[data-work-item-id="B"]').dataset.directionVersion)
  await change('.bt-work-filter', 'stopped')
  await change('.bt-work-sort', 'recent')
  await click(findButton('Open original message'))
  await frame()
  assert.equal(document.activeElement.dataset.mainMessageId, 'request')
  assert.ok(requests.some(({ endpoint, payload }) => endpoint === 'history' && payload.before === 108))
  await click(findButton('Back to work list'))
  await frame()
  assert.equal(reads().length, 3)
  assert.equal(document.querySelector('.bt-work-filter').value, 'running')
  assert.equal(document.querySelector('.bt-work-sort').value, 'oldest')
  assert.equal(document.querySelector('.bt-work-results').scrollTop, 235)
  assert.equal(document.activeElement.dataset.openWork, 'B')
  assert.equal(document.activeElement.getAttribute('aria-current'), 'true')
  assert.equal(panel(), null)
})

test('no navigation to an unverified original or an unrelated DOM row with the same id', async context => {
  const { document, open, click, frame, findButton, responses } = await setup(context, {
    responses: { history: () => history([card('A')], [{ ...message, role: 'main', text: 'Another turn' }]) },
  })
  await open('A')
  await click(findButton('Open original message'))
  await frame()
  assert.equal(document.querySelector('.bt-work-return blockquote').textContent, 'Original message link unavailable.')
  assert.equal(document.activeElement, findButton('Back to delegation'))
  await click(findButton('Back to delegation'))
  await frame()
  assert.equal(document.activeElement.dataset.openWork, 'A')
  await open('A')
  responses['work-detail'] = payload => ({ ...detail(payload), messageId: undefined })
  await click(findButton('Open original message'))
  assert.equal(findButton('Open original message'), undefined)
  assert.equal(document.querySelector('.bt-work-return'), null)
})

test('superseded reads, old assignments, version drift and revoked results cannot replace current facts', async context => {
  let works = [card('A'), card('B')]
  const delayed = Promise.withResolvers()
  const { document, open, act, click, findButton, panel, refresh, responses } = await setup(context, { connection: reader,
    responses: { history: () => history(works), 'work-detail': payload => payload.workItemId === 'A' ? delayed.promise : detail(payload) } })
  await open('A')
  await open('B')
  await act(async () => delayed.resolve(detail({ workItemId: 'A' })))
  assert.equal(panel().dataset.workDetail, 'B')
  works = [card('B', 3, 2)]
  await refresh()
  assert.match(panel().textContent, /Work changed/u)
  assert.doesNotMatch(panel().textContent, /Check version 2/u)
  responses['work-detail'] = payload => detail(payload, 3, 1)
  await click(findButton('Retry', panel()))
  assert.match(panel().textContent, /Work changed/u)
  responses['work-detail'] = payload => ({ ...detail(payload, 3, 2), assignment: { ...card('B', 3, 2).control.assignment, generation: 'old' } })
  await click(findButton('Retry', panel()))
  assert.match(panel().textContent, /Work changed/u)
  responses['work-detail'] = payload => detail(payload, 4, 2)
  await click(findButton('Retry', panel()))
  assert.match(panel().textContent, /Work changed/u)
  responses['work-detail'] = payload => detail(payload, 3, 2)
  await click(findButton('Retry', panel()))
  assert.match(panel().textContent, /Work changed/u)
  responses['work-detail'] = payload => detail(payload, 4, 2)
  works = [card('B', 4, 2)]
  await refresh()
  assert.equal(panel().dataset.directionVersion, '4')
  const late = Promise.withResolvers()
  responses['work-detail'] = () => late.promise
  await click(findButton('Open original message'))
  responses.history = () => { throw Object.assign(new Error('Revoked'), { code: 'CLIENT_REVOKED' }) }
  await refresh()
  await act(async () => late.resolve(detail({ workItemId: 'B' }, 4, 2)))
  assert.equal(panel(), null)
  assert.equal(document.querySelector('.bt-work-return'), null)
  assert.doesNotMatch(document.body.textContent, /Check version 4|Verify B/u)
})

test('a removed work item clears its pinned details and pending read', async context => {
  let works = [card('A')]
  const pending = Promise.withResolvers()
  const { open, click, panel, findButton, refresh, act, reads } = await setup(context, {
    responses: { history: () => history(works), 'work-detail': () => pending.promise } })
  await open('A')
  await click(findButton('Pin work details'))
  works = []
  await refresh()
  await act(async () => pending.resolve(detail(reads()[0].payload)))
  assert.equal(panel(), null)
})

test('returning to the same conversation isolates the prior visit even if the work id matches', async context => {
  const pending = Promise.withResolvers()
  const conversations = ['main', 'second'].map(conversationId => ({ conversationId, title: 'Review' }))
  const { document, act, open, panel, click, reads, responses } = await setup(context, { responses: {
    'main-conversations': () => ({ items: conversations }),
    history: ({ conversationId }) => ({ ...history(), conversationId, mainId: conversationId }),
    'work-detail': () => pending.promise,
  } })
  await open('A')
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  assert.equal(panel(), null)
  await click(document.querySelectorAll('.bt-conversation-row')[0])
  responses['work-detail'] = payload => detail(payload)
  await open('A')
  await act(async () => pending.resolve({ ...detail(reads()[0].payload), goal: 'Superseded title' }))
  assert.equal(panel().querySelector('h2').textContent, 'Verify A')
})

test('a new Main session or generation invalidates a pending original and a pinned selection', async context => {
  const { document, act, open, panel, click, findButton, refresh, responses, frame } = await setup(context, { connection: reader })
  await open('A')
  await click(findButton('Pin work details'))
  const pending = Promise.withResolvers()
  responses['work-detail'] = async payload => { await pending.promise; return detail(payload) }
  await click(findButton('Open original message'))
  responses.history = () => ({ ...history(), mainSessionId: 'replaced' })
  await refresh()
  assert.equal(panel(), null)
  responses['work-detail'] = payload => detail(payload)
  await open('B')
  await click(findButton('Pin work details'))
  await act(async () => pending.resolve())
  await frame()
  assert.equal(document.querySelector('.bt-work-return'), null)
  assert.equal(panel().dataset.workDetail, 'B')
  responses.history = () => ({ ...history(), mainSessionId: 'replaced', generation: 2 })
  await refresh()
  assert.equal(panel(), null)
  assert.equal(document.querySelector('[data-open-work][aria-current]'), null)
})

test('a deferred original cannot take over the page after a pinned route change or unpin', async context => {
  const { document, act, open, panel, click, findButton, responses, frame } = await setup(context, { connection: reader })
  await open('A')
  await click(findButton('Pin work details'))
  const pending = Promise.withResolvers()
  responses['work-detail'] = async payload => { await pending.promise; return detail(payload) }
  await click(findButton('Open original message'))
  await click(findButton('Work'))
  await act(async () => pending.resolve())
  await frame()
  assert.ok(document.querySelector('.bt-work-board'))
  assert.equal(panel().dataset.workDetail, 'A')
  await open('B')
  const late = Promise.withResolvers()
  responses['work-detail'] = async payload => { await late.promise; return detail(payload) }
  await click(findButton('Open original message'))
  responses['work-detail'] = payload => detail(payload)
  await click(findButton('Unpin work details'))
  await act(async () => late.resolve())
  await frame()
  assert.equal(document.querySelector('.bt-work-return'), null)
  assert.equal(panel().dataset.workDetail, 'B')
})

test('a failed return keeps its anchor until permission is rechecked and handles a missing target', async context => {
  const { document, frame, click, findButton, responses, open } = await setup(context, { connection: reader })
  await click(findButton('Work'))
  await open('A')
  await click(findButton('Open original message'))
  await frame()
  responses['work-detail'] = () => { throw Object.assign(new Error('Offline'), { code: 'NETWORK' }) }
  await click(findButton('Back to work list'))
  responses['work-detail'] = () => { throw Object.assign(new Error('Removed'), { code: 'NOT_FOUND' }) }
  await click(findButton('Back to work list'))
  await frame()
  assert.equal(document.activeElement, document.querySelector('.bt-work-filter'))
  assert.equal(document.querySelector('[data-open-work][aria-current]'), null)
})

test('the column clamps against the measured center and keyboard resize persists only an explicit choice', async context => {
  const { document, window, open, key, act, frame } = await setup(context)
  const container = document.querySelector('.bt-detail-frame')
  let available = 1152
  Object.defineProperty(container, 'clientWidth', { get: () => available })
  window.innerWidth = 1440
  await open('A')
  const handle = document.querySelector('.bt-detail-resize')
  assert.equal(handle.getAttribute('aria-valuenow'), '336')
  await key(handle, 'End')
  assert.equal(handle.getAttribute('aria-valuenow'), '480')
  for (const [width, left, expected] of [[1280, 288, 392], [1280, 420, 480], [1279, 288, 480], [1024, 288, 480], [1000, 288, 480]]) {
    window.innerWidth = width
    available = width - left
    await act(async () => window.dispatchEvent(new window.Event('resize')))
    assert.equal(Number(handle.getAttribute('aria-valuemax')), expected)
    assert.equal(Number(handle.getAttribute('aria-valuenow')), expected)
  }
  await key(handle, 'Home')
  await key(handle, 'ArrowLeft')
  await key(handle, 'Escape')
  await frame()
  assert.equal(document.querySelector('.bt-detail-column'), null)
  await open('B')
  assert.equal(document.querySelector('.bt-detail-resize').getAttribute('aria-valuenow'), '316')
})

const nativeTurn = { turn: { start: { seq: 2 } }, seq: 8, events: { entries: [
  { event: { type: 'user/message', seq: 3, data: { id: message.id } } },
] } }

test('the native dock returns space on float, respects user-opened panes and handles close before mounting', async context => {
  const mounted = createSource('main-fixture')
  const moves = []
  let expanded = false
  let current
  let closed = 0
  const sidebarRight = {
    mounted, isExpanded: () => expanded, active: () => current,
    openContent(kind, params, { destination }) {
      if (destination === 'sidebar') expanded = true
      current = { kind, id: 'detail', params }
    },
    close(id) { assert.equal(id, current.id); current = undefined; closed++ },
    toggleExpanded() { expanded = !expanded },
    float(id, rect) { moves.push({ id, rect: { ...rect }, expanded }) },
  }
  const { window, document, open, frame, act, click, findButton, reads } = await setup(context, {
    native: true, nativeTurn, remotes: { sidebarRight, sidebarRightTabs: { register: () => () => {} } },
    extensions: window => { window.innerWidth = 1440; window.innerHeight = 900 },
  })
  const center = document.createElement('div')
  center.dataset.conversationScroll = ''
  Object.defineProperty(center, 'clientWidth', { get: () => window.innerWidth - 282 - (expanded ? 648 : 0) })
  document.body.appendChild(center)
  const resize = async width => {
    window.innerWidth = width
    window.dispatchEvent(new window.Event('resize'))
    await frame()
  }
  await open('A')
  assert.equal(expanded, true)
  await resize(1440)
  assert.deepEqual(moves[0], { id: 'detail', rect: { x: 1104, y: 20, width: 336, height: 860 }, expanded: false })
  await resize(1440)
  assert.equal(moves.length, 1)
  assert.equal(expanded, false)
  assert.equal(reads().length, 1)
  await act(async () => mounted.set('another-session'))
  assert.equal(closed, 0)
  await act(async () => mounted.set('main-fixture'))
  expanded = true
  await resize(1000)
  await open('B')
  assert.equal(moves.at(-1).rect.x, 664)
  assert.equal(moves.at(-1).expanded, true)
  await click(findButton('Work'))
  assert.equal(closed, 1)
  assert.equal(expanded, true)
})

test('the public DSH slots reuse a keyed tab, reject stale owners and navigate to the native user action', async context => {
  const mounted = createSource('main-fixture')
  const opens = []
  const types = new Map()
  const sidebarRight = { mounted, openContent: (kind, params, options) => opens.push({ kind, params, options }) }
  const sidebarRightTabs = { register(type) { types.set(type.id, type); return () => types.delete(type.id) } }
  const { document, window, open, click, act, slots, findButton, frame, panel, reads } = await setup(context, {
    native: true, remotes: { sidebarRight, sidebarRightTabs }, extensions: window => { window.innerWidth = 1440 },
    nativeTurn,
  })
  const body = slots.entries('sidebar.right.pane.tab')[0]
  const action = slots.entries('conversation.chat.user-actions')[0]
  const type = types.get(body.options.key)
  assert.equal(type.title(), 'Work details')
  const host = document.createElement('div')
  host.dataset.conversationScroll = ''
  host.getBoundingClientRect = () => ({ top: 48, bottom: 800 })
  let positioned = 0
  window.HTMLElement.prototype.scrollIntoView = function () {
    if (this.dataset.workOriginal) { host.scrollTop = 0; positioned++ }
  }
  document.body.appendChild(host)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(host)
  const other = document.createElement('button')
  other.dataset.workOriginal = 'unrelated'
  document.body.prepend(other)
  let commands
  const bind = async (index, lifetime, visible = true) => {
    const tab = { visible, signal: lifetime.signal, navigation: { params: opens[index].params },
      actions: { close: () => lifetime.abort(), bindCommands(value) { commands = value; return () => { commands = null } } } }
    await act(async () => root.render(h('section', null, h(body.component, { useTabInfo: () => ({ tab }) }),
      h(action.component, { messageId: message.id }))))
  }
  const first = new AbortController()
  const second = new AbortController()
  await open('A')
  assert.equal(opens[0].kind, type.kind)
  assert.equal(opens[0].options.destination, 'sidebar')
  await bind(0, first)
  assert.equal(panel().dataset.workDetail, 'A')
  await open('B')
  assert.equal(opens[1].options.key, opens[0].options.key)
  assert.equal(panel(), null)
  await act(async () => first.abort())
  await bind(1, second)
  assert.equal(panel().dataset.workDetail, 'B')
  await bind(1, second, false)
  window.innerWidth = 1024
  window.dispatchEvent(new window.Event('resize'))
  await frame()
  assert.equal(opens.length, 2)
  await bind(1, second)
  for (const [width, destination] of [[1279, 'float'], [1280, 'sidebar']]) {
    window.innerWidth = width
    window.dispatchEvent(new window.Event('resize'))
    await frame()
    assert.equal(opens.at(-1).options.destination, destination)
    await bind(opens.length - 1, second)
  }
  assert.equal(reads().length, 2)
  await click(findButton('Open original message'))
  await frame()
  assert.equal(second.signal.aborted, true)
  assert.equal(document.activeElement.dataset.workOriginal, 'request')
  document.activeElement.getBoundingClientRect = () => ({ top: 109 - host.scrollTop, bottom: 143 - host.scrollTop })
  host.scrollTop = 152
  await frame()
  await frame()
  assert.equal(positioned, 2)
  assert.equal(host.scrollTop, 0)
  await click(document.activeElement)
  await frame()
  assert.equal(document.activeElement.dataset.openWork, 'B')
  const last = new AbortController()
  await open('A')
  await bind(opens.length - 1, last)
  const count = reads().length
  await act(async () => commands.refresh())
  assert.equal(reads().length, count + 1)
  await click(findButton('Open original message'))
  await frame()
  host.scrollTop = 152
  document.activeElement.getBoundingClientRect = () => ({ top: -43, bottom: -9 })
  document.dispatchEvent(new window.WheelEvent('wheel'))
  await frame()
  await frame()
  assert.equal(positioned, 3)
  assert.equal(host.scrollTop, 152)
  await click(document.activeElement)
  await frame()
  const closing = new AbortController()
  await open('A')
  await bind(opens.length - 1, closing)
  await act(async () => closing.abort())
  await frame()
  assert.equal(commands, null)
  assert.equal(panel(), null)
  assert.equal(document.activeElement.dataset.openWork, 'A')
  await act(async () => root.unmount())
})
