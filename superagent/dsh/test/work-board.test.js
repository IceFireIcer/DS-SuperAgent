import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h, useContext } from 'react'
import { BoardPosition, createBoardPosition, WorkBoard } from '../src/client/work-board.js'
import { chooseMenu } from './helpers/menu-select.js'

const context = call => ({ instanceId: 'personal', conversationId: 'here', call, publish() {} })
const work = (id, state = 'running', status = 'running') => ({ id, state, status, ticketId: `ticket-${id}`,
  goal: `Verify ${id}`, directionVersion: 3, mainId: 'other-main', conversationId: 'other', conversationTitle: 'Builds',
  projectId: 'desktop', projectName: 'Desktop', source: 'main', deviceId: 'lab', createdAt: 1 })
const page = items => ({ total: items.length, start: 0, items, anchor: 'same-page', filters: {
  workspaces: [['east', 'Builds'], ['west', 'Builds']],
  projects: [['desktop', 'Desktop']], conversations: [['other', 'Builds']], sources: ['main'], devices: [['lab', 'remote']],
} })

async function mount(t, position, props = {}) {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true })
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const scrolled = []
  window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this) }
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
  await act(async () => root.render(h(WorkBoard, { position, ...props })))
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  const click = label => act(async () => button(label).click())
  const change = (label, value) => chooseMenu(document.querySelector(`[aria-label^="${label}:"]`), value)
  return { window, document, click, change, scrolled }
}

test('the same authorized page, selection and originating conversation are shared by list and board', async t => {
  const position = createBoardPosition()
  const rows = [work('A', 'unassigned', 'routing'), work('B'), { ...work('C', 'waiting', 'blocked'),
    reason: 'environment-waiting', evidence: `D:\\${'directory\\'.repeat(40)}file`, observedAt: 4000 },
  work('D', 'review', 'reported'), work('E', 'ended', 'stopped')]
  const calls = []
  position.change({ scope: 'all', projectId: 'desktop', query: 'Verify', sort: 'oldest' })
  await position.refresh(context(async (_, request) => { calls.push(request); return page(rows) }))
  function Details({ item }) {
    assert.equal(useContext(BoardPosition), position)
    return h('button', { 'data-open-work': item.id, 'aria-current': item.id === 'E' ? 'true' : undefined }, item.conversationId)
  }
  const { document, click, scrolled } = await mount(t, position, { renderDetails: item => h(Details, { item }) })
  const visible = () => [...document.querySelectorAll('article')].map(node => node.dataset.workItemId)
  assert.equal(document.activeElement, document.querySelector('.bt-work-filter'))
  assert.equal(document.querySelector('#main-message,.bt-work-members,.bt-work-actions'), null)
  assert.deepEqual(visible(), ['A', 'B', 'C', 'D', 'E'])
  await click('Board')
  assert.deepEqual([...document.querySelectorAll('[data-work-group]')].map(node => node.dataset.workGroup),
    ['unassigned', 'running', 'waiting', 'review', 'ended'])
  assert.deepEqual(visible(), ['A', 'B', 'C', 'D', 'E'])
  assert.equal(scrolled.at(-1).dataset.openWork, 'E')
  assert.equal(scrolled.at(-1).textContent, 'other')
  assert.equal(document.querySelector('.bt-board-scope').dataset.value, 'all')
  assert.equal(document.querySelector('.bt-work-sort').dataset.value, 'oldest')
  assert.equal(document.querySelector('.bt-work-search').value, 'Verify')
  assert.equal(document.querySelector('[aria-label^="Project:"]').dataset.value, 'desktop')
  const waiting = document.querySelector('[data-work-group=waiting]')
  assert.ok(waiting.textContent.includes(rows[2].evidence))
  assert.match(waiting.textContent, /Direction v3.*Execution device.*Check the blocker/su)
  assert.ok(waiting.querySelector('time'))
  assert.equal(document.querySelector('[draggable=true]'), null)
  await click('List')
  assert.equal(scrolled.at(-1).dataset.openWork, 'E')
  assert.equal(calls.length, 1)
  assert.equal(position.criteria.getSnapshot().after, 'same-page')
})

test('filter, page, insert notice and empty actions request the proper scope and retain a visible focus target', async t => {
  const position = createBoardPosition()
  const calls = []
  let openedMain = 0
  await position.refresh(context(async (endpoint, request) => {
    assert.equal(endpoint, 'work-board')
    calls.push(request)
    if (request.scope === 'conversation') return page([])
    if (request.status === 'failed') return page([])
    if (request.after === 'next') return { ...page([work('B')]), total: 2, start: 1, previous: 'prev', newer: 1 }
    return { ...page([work('A')]), total: 2, cursor: 'next' }
  }))
  const { document, click, change } = await mount(t, position, { onOpenMain: () => { openedMain++ } })
  await click('Go to Main')
  assert.equal(openedMain, 1)
  await click('View all projects')
  assert.equal(calls.at(-1).scope, 'all')
  await click('Board')
  assert.equal(document.querySelectorAll('.bt-work-group').length, 1)
  await click('Filters')
  await change('Workspace filter', 'east')
  assert.match(document.querySelector('[aria-label^="Workspace filter:"]').textContent, /Builds.*east/u)
  await change('Source', 'main')
  await change('Device', 'lab')
  await change('Project', 'desktop')
  await change('Conversation', 'other')
  await click('Next page')
  assert.deepEqual(calls.at(-1), { instanceId: 'personal', conversationId: 'here', scope: 'all', sort: 'recent', limit: 25,
    source: 'main', deviceId: 'lab', workspaceId: 'east', projectId: 'desktop', originConversationId: 'other', after: 'next' })
  assert.match(document.querySelector('.bt-board-footer').textContent, /2–2 of 2 work items/u)
  assert.equal(document.querySelector('article').dataset.workItemId, 'B')
  await click('Show 1 new work item')
  assert.equal(calls.at(-1).after, undefined)
  assert.equal(calls.at(-1).originConversationId, 'other')
  await change('Filter work', 'failed')
  assert.equal(document.querySelectorAll('.bt-work-group').length, 0)
  assert.match(document.querySelector('.bt-work-empty').textContent, /No work matches/u)
  await click('Clear filter')
  assert.equal(calls.at(-1).scope, 'all')
  assert.equal(calls.at(-1).status, undefined)
  assert.equal(calls.at(-1).deviceId, undefined)
  assert.equal(calls.at(-1).workspaceId, undefined)
  assert.equal(document.activeElement, document.querySelector('.bt-work-filter'))
})

test('a refreshed row above the viewport preserves the reading anchor and direct navigation focuses the last item', async t => {
  const position = createBoardPosition()
  const requests = []
  await position.refresh(context(async (_, request) => {
    requests.push(request)
    return page([work('first'), work('last')])
  }))
  const { document, window, scrolled } = await mount(t, position)
  const list = document.querySelector('.bt-work-results')
  const first = list.querySelector('article')
  const last = list.querySelector('article:last-child')
  const rect = (top, bottom) => ({ top, bottom, left: 0, right: 720 })
  list.getBoundingClientRect = () => rect(100, 700)
  first.getBoundingClientRect = () => rect(-200, 90)
  let height = 250
  last.getBoundingClientRect = () => rect(100 + height - list.scrollTop, 200 + height - list.scrollTop)
  list.scrollTop = 260
  await act(async () => list.dispatchEvent(new window.Event('scroll')))
  assert.deepEqual(position.anchor, { id: 'last', offset: -10 })
  height += 50
  await act(async () => position.refresh())
  assert.equal(requests.at(-1).after, 'same-page')
  assert.equal(list.scrollTop, 310)
  await act(async () => { position.focusItem = 'last' })
  assert.equal(requests.at(-1).focusItem, 'last')
  assert.equal(document.activeElement.dataset.workItemId, 'last')
  assert.equal(scrolled.at(-1), document.activeElement)
  assert.equal(position.focusItem, null)
})

test('only actionable rows submit follow-ups to their own conversation and retry with the same identity', async t => {
  const position = createBoardPosition()
  const calls = []
  const items = [{ ...work('readonly'), canChange: false }, work('writable')]
  await position.refresh(context(async () => page(items)))
  const { document, click } = await mount(t, position, { execute: async (endpoint, payload) => {
    calls.push({ endpoint, payload })
    if (calls.length === 1) throw new Error('Disconnected')
  } })
  assert.equal(document.querySelector('[data-work-item-id=readonly] .bt-work-actions'), null)
  await click('Add note')
  await act(async () => position.drafts.set({ writable: { open: true, text: '  Check the release build  ' } }))
  await click('Board')
  assert.equal(document.querySelector('textarea').value.trim(), 'Check the release build')
  await click('Send follow-up')
  assert.equal(document.querySelector('[role=alert]').textContent, 'Disconnected')
  await click('Send follow-up')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].endpoint, 'work-follow-up')
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls[0].payload.conversationId, 'other')
  assert.equal(calls[0].payload.workItemId, 'writable')
  assert.equal(calls[0].payload.text, 'Check the release build')
  assert.ok(calls[0].payload.commandId)
  assert.equal(document.querySelector('textarea'), null)
})

test('revocation clears rows, drafts, counts and filters even when an older request settles later', async t => {
  const position = createBoardPosition()
  const pending = Promise.withResolvers()
  const first = page([work('private')])
  const published = []
  let reads = 0
  await position.refresh({ ...context(async () => {
    if (++reads === 1) return first
    if (reads === 2) return pending.promise
    throw Object.assign(new Error('Revoked'), { code: 'CLIENT_REVOKED' })
  }), publish: rows => published.push(rows) })
  position.drafts.set({ private: { open: true, text: 'draft' } })
  const { document } = await mount(t, position, { items: first.items })
  let stale
  await act(async () => { stale = position.refresh() })
  await act(async () => position.change({ query: 'private' }))
  await act(async () => {
    pending.resolve(first)
    await stale
  })
  assert.deepEqual(published, [first.items, null])
  assert.equal(position.page.getSnapshot().items, null)
  assert.deepEqual(position.drafts.getSnapshot(), {})
  assert.equal(position.criteria.getSnapshot().query, '')
  assert.equal(document.querySelector('.bt-board-footer,article'), null)
  assert.doesNotMatch(document.body.textContent, /private|Desktop|Builds/u)
})

test('older Hosts retain current-conversation navigation, deduplication and local filters', async t => {
  const position = createBoardPosition()
  const calls = []
  await position.refresh(context(async (_, payload) => {
    calls.push(payload)
    if (payload.scope) throw Object.assign(new Error('The product request contains unsupported fields.'), { code: 'INVALID_INPUT' })
    return payload.after ? { items: [work('A'), work('B', 'stopped', 'stopped')] } : { items: [work('A')], cursor: 'more' }
  }))
  const { document, change } = await mount(t, position)
  assert.equal(document.querySelector('.bt-board-scope'), null)
  assert.equal(document.querySelectorAll('article').length, 2)
  await change('Filter work', 'stopped')
  assert.equal(document.querySelector('article').dataset.workItemId, 'B')
  assert.equal(calls.length, 3)
})
