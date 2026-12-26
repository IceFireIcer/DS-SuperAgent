import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { CollaborationOverview } from '../src/client/collaboration-overview.js'
import { Dashboard } from '../src/client/dashboard.js'
import { prepareRecentWork, useDashboardWork } from '../src/client/dashboard-work.js'
import { createBoardPosition, WorkBoard } from '../src/client/work-board.js'

const binding = { instanceId: 'personal', conversationId: 'here', mainId: 'main-here' }
const address = { instanceId: binding.instanceId, conversationId: binding.conversationId, scope: 'conversation' }
const monitor = { read() {} }
const task = (id, extra = {}) => ({ ...binding, id, goal: 'Check ' + id, status: 'running', ...extra })
const empty = { ...address, sections: [] }

async function mount(context, call, initial = {}) {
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
  const position = {}
  const opened = []
  const revoked = []
  const requests = []
  const options = { ...binding, allowed: true, scopeKey: 'reader',
    openRecent: node => opened.push(node), openProgress: node => opened.push(node),
    onRevoked: error => revoked.push(error.code),
    call(endpoint, payload, signal) {
      requests.push({ endpoint, payload, signal })
      return call(endpoint, payload)
    }, ...initial }
  function Page(props) {
    const { cards, loading } = useDashboardWork(props)
    return h(Dashboard, { position, monitor, remote: true, allowed: props.allowed, conversationId: props.conversationId,
      runtimeLoading: loading, cards })
  }
  const show = element => act(async () => root.render(element))
  const render = changes => show(h(Page, Object.assign(options, changes)))
  const card = id => document.querySelector('[data-health-card=' + id + ']')
  const click = node => act(async () => { node.focus(); node.click() })
  await render()
  return { document, card, click, show, render, opened, revoked, requests }
}

test('recent tasks match the newest board page, clear previous filters and return to the originating button', async context => {
  const items = [task('Z', { createdAt: 30, detail: 'stopping' }), task('A', { createdAt: 30, status: 'paused' }),
    ...Array.from({ length: 25 }, (_, index) => task(String(index), { createdAt: 29 - index }))]
  const board = createBoardPosition()
  board.showInList('past')
  board.change({ scope: 'project', sort: 'oldest', projectId: 'old', originConversationId: 'other', after: 'cursor',
    filter: 'failed', source: 'github', deviceId: 'device', query: 'obsolete' })
  board.mode.set('timeline')
  board.history.set({ snapshot: {} })
  board.drafts.set({ A: { text: 'Unsent feedback' } })
  const read = (endpoint, payload) => endpoint === 'work-board'
    ? { items: items.slice(0, payload.limit), total: items.length, start: 0, cursor: 'more' } : empty
  const { document, card, click, show, render, requests } = await mount(context, read, { openRecent: () => prepareRecentWork(board) })
  assert.deepEqual(requests.find(item => item.endpoint === 'work-board').payload, { ...address, sort: 'recent', limit: 3 })
  const recent = card('recent')
  assert.ok(recent.matches('button:enabled'))
  assert.equal(recent.querySelector('button,a,input,[tabindex]'), null)
  const rows = [...recent.querySelectorAll('[title]')].map(title => [title.textContent, title.nextElementSibling.textContent])
  assert.equal(rows.length, 3)
  document.querySelector('.bt-runtime-health').scrollTop = 144
  await click(recent)
  assert.equal(board.history.getSnapshot(), null)
  assert.equal(board.drafts.getSnapshot().A.text, 'Unsent feedback')
  let request
  await board.refresh({ ...binding, publish() {}, call(endpoint, payload) { request = payload; return read(endpoint, payload) } })
  assert.deepEqual(request, { ...address, sort: 'recent', limit: 25 })
  await show(h(WorkBoard, { position: board }))
  const details = [...document.querySelectorAll('.bt-board-list article')]
  assert.equal(details.length, 25)
  assert.deepEqual(rows, details.slice(0, 3).map(item => [item.querySelector('h3').textContent, item.querySelector('[role=status]').textContent]))
  assert.equal(document.querySelector('.bt-work-actions'), null)
  await render()
  assert.equal(document.activeElement, card('recent'))
  assert.equal(document.querySelector('.bt-runtime-health').scrollTop, 144)
})

test('progress matches all four overview sections across pages regardless of question and Worker counts', async context => {
  const totals = { decisions: 1, review: 2, blocked: 3, active: 6 }
  const questions = ['first', 'second'].map(id => ({ kind: 'question', title: id, id, attentionId: id }))
  function read(endpoint, { scope, section, after, limit = 4 }) {
    if (endpoint === 'work-board') return { items: [] }
    const sections = Object.entries(totals).filter(([id]) => !section || id === section).map(([id, total]) => {
      const start = Number(after ?? 0)
      const items = Array.from({ length: total }, (_, index) => ({ id: id + index, title: id + index,
        work: { ...binding, workItemId: id + index }, decisions: id === 'decisions' ? questions : [] }))
      return { id, total, items: items.slice(start, start + limit), cursor: total > start + limit ? String(start + limit) : null }
    })
    return { ...address, scope, sections, counts: { workItems: 12, questions: 2, runningWorkers: 11, resultVersions: 2 } }
  }
  const { document, card, click, opened, show, render, requests } = await mount(context, read)
  assert.deepEqual(requests.find(item => item.endpoint === 'collaboration-summary').payload, { ...address, limit: 1 })
  const progress = card('progress')
  assert.ok(progress.matches('button:enabled'))
  assert.equal(progress.querySelector('button,a,input,[tabindex]'), null)
  const labels = [...progress.querySelectorAll('.bt-health-note')]
  assert.deepEqual(labels.map(node => node.textContent), ['In progress', 'Needs a decision', 'Ready for acceptance', 'Blocked work'])
  const values = labels.map(node => Number(node.nextElementSibling.textContent))
  document.querySelector('.bt-runtime-health').scrollTop = 89
  await click(progress)
  assert.deepEqual(opened, [progress])
  await show(h(CollaborationOverview, { binding, initialScope: 'conversation', call: read }))
  assert.equal(document.querySelector('.bt-collab-head [aria-haspopup=menu]').dataset.value, 'conversation')
  await click(document.querySelector('[data-collab-more=active]'))
  assert.equal(document.querySelectorAll('[data-collab-action=question]').length, 2)
  assert.deepEqual(values, ['active', 'decisions', 'review', 'blocked'].map(id =>
    document.querySelectorAll('[data-collab-section=' + id + '] article').length))
  await render()
  assert.equal(document.activeElement, card('progress'))
  assert.equal(document.querySelector('.bt-runtime-health').scrollTop, 89)
})

test('empty states stay navigable, missing conversations and read permissions prevent requests', async context => {
  const { card, click, opened, requests, render } = await mount(context, endpoint => endpoint === 'work-board'
    ? { items: [] } : { ...empty, sections: [{ id: 'preparations', total: 9 }] }, { conversationId: null })
  for (const id of ['recent', 'progress']) {
    assert.match(card(id).textContent, /Select a conversation first/u)
    assert.equal(card(id).disabled, true)
  }
  await render({ ...binding, allowed: false })
  assert.equal(requests.length, 0)
  assert.match(card('progress').textContent, /Access denied/u)
  await render({ allowed: true })
  assert.match(card('recent').textContent, /No tasks yet/u)
  assert.match(card('progress').textContent, /No tasks in progress/u)
  for (const id of ['recent', 'progress']) await click(card(id))
  assert.deepEqual(opened, [card('recent'), card('progress')])
})

test('refresh isolates transient failures, unavailable capabilities, offline and revoked reads', async context => {
  let failure
  const { card, render, revoked, requests, document } = await mount(context, endpoint => {
    if (endpoint === 'work-board') {
      if (failure) throw Object.assign(new Error('Private details'), { code: failure })
      return { items: [task('saved')] }
    }
    return { ...empty, sections: [{ id: 'active', total: failure ? 9 : 1 }] }
  })
  await render({ offline: true })
  assert.equal(requests.length, 2)
  assert.match(card('recent').textContent, /saved.*Out of date.*Offline/u)
  assert.equal(card('progress').disabled, true)
  failure = 'NETWORK'
  await render({ offline: false, refreshKey: 1 })
  assert.match(card('recent').textContent, /saved.*Could not refresh Work.*Out of date/u)
  assert.match(card('progress').textContent, /In progress9/u)
  failure = 'UNSUPPORTED_CAPABILITY'
  await render({ refreshKey: 2 })
  assert.equal(card('recent').disabled, true)
  assert.match(card('recent').textContent, /Unavailable/u)
  assert.equal(card('progress').disabled, false)
  failure = undefined
  await render({ refreshKey: 3 })
  assert.match(card('recent').textContent, /saved/u)
  assert.doesNotMatch(card('recent').textContent, /Out of date/u)
  failure = 'CLIENT_REVOKED'
  await render({ refreshKey: 4 })
  assert.deepEqual(revoked, ['CLIENT_REVOKED'])
  assert.doesNotMatch(document.body.textContent, /saved|Private details|In progress/u)
  for (const id of ['recent', 'progress']) assert.equal(card(id).disabled, true)
  await render({ refreshKey: 5, call: async () => { throw new Error('Electron IPC: This client credential was revoked.') } })
  assert.deepEqual(revoked, ['CLIENT_REVOKED', 'ACCESS_DENIED'])
  for (const id of ['recent', 'progress']) assert.equal(card(id).disabled, true)
})

test('switching conversation and reader drops late responses, denials and mismatched scopes', async context => {
  const pending = Promise.withResolvers()
  const late = Promise.withResolvers()
  const { card, render, requests, revoked, document } = await mount(context, (endpoint, payload) => {
    if (payload.conversationId === 'here') return endpoint === 'work-board' ? pending.promise : late.promise
    return endpoint === 'work-board' ? { items: [task('current', { conversationId: 'next' })] }
      : { ...empty, conversationId: 'next', sections: [{ id: 'active', total: 7 }] }
  })
  assert.equal(document.querySelector('.bt-health-header button').disabled, true)
  await render({ conversationId: 'next' })
  assert.ok(requests.slice(0, 2).every(request => request.signal.aborted))
  await act(async () => {
    pending.resolve({ items: [task('hidden')] })
    late.reject(Object.assign(new Error(), { code: 'CLIENT_REVOKED' }))
  })
  assert.deepEqual(revoked, [])
  assert.match(card('recent').textContent, /current/u)
  assert.match(card('progress').textContent, /In progress7/u)
  assert.equal(document.querySelector('.bt-health-header button').disabled, false)
  await render({ scopeKey: 'other-reader', call: endpoint => endpoint === 'work-board'
    ? { items: [task('hidden')] } : { ...empty, conversationId: 'next', scope: 'project' } })
  for (const id of ['recent', 'progress']) assert.match(card(id).textContent, /Access denied/u)
  assert.doesNotMatch(document.body.textContent, /current|hidden|In progress7/u)
})
