import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h, Fragment } from 'react'
import { ConversationNav } from '../src/client/conversation-nav.js'
import { ConversationSearch, createConversationSearch } from '../src/client/conversation-search.js'
import { createSource } from '../src/client/sources.js'
import { chooseMenu } from './helpers/menu-select.js'

const access = { instanceId: 'personal', scope: 'viewer', remote: true }
const organization = { revision: 6, view: 'flat', groups: [{ id: 'docs', name: 'Docs' }, { id: 'ungrouped', name: '' }] }
const conversations = ['main', 'second'].map(id => ({ conversationId: id, mainId: `owner-${id}`, title: 'Same name' }))
const hit = (index, extra) => ({ ...conversations[index], key: `match-${index}`, kind: 'message', role: 'user',
  messageId: 'shared-message', sequence: 3, createdAt: 120, groupId: 'docs', collection: 'active', summary: `Decision ${index}`, ...extra })
const message = { id: 'shared-message', sequence: 3, text: 'Decision before rollover', role: 'user', createdAt: 120 }
const page = (items, extra = {}) => ({ instanceId: access.instanceId, scope: access.scope, revision: 6, snapshot: 'visible', items, ...extra })

async function mount(context, respond) {
  const dom = new JSDOM('<main></main><div class="bt-main-history"><div data-main-message-id="shared-message"></div></div>',
    { url: 'http://localhost/', pretendToBeVisual: true })
  const { window } = dom
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  Object.assign(globalThis, globals)
  document.body.dataset.btMotion = 'quiet'
  window.matchMedia = () => ({ matches: true })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  const requests = [], actions = []
  const search = createConversationSearch({ call: (endpoint, payload, signal) => {
    requests.push({ endpoint, payload, signal })
    return respond(payload, endpoint)
  } })
  const view = createSource({ conversationScope: access.scope, conversationId: 'main', conversations, conversationsLoaded: true,
    connection: { connected: true, instanceId: access.instanceId, capabilities: ['read'], client: { id: 'reader' } },
    binding: { instanceId: access.instanceId, mainId: 'owner-main' }, route: 'main', messages: [] })
  const onSelect = id => {
    actions.push(['select', id])
    view.set(state => ({ ...state, conversationId: id, binding: { ...state.binding, mainId: `owner-${id}` },
      mainInput: {}, messageBefore: 40, messages: [{ id: 'latest', sequence: 40 }] }))
  }
  const earlier = async () => {
    actions.push(['earlier', view.getSnapshot().conversationId])
    view.set(state => ({ ...state, messages: [message, ...state.messages], messageBefore: null }))
  }
  const props = { search, access, organization, view, onSelect, earlier,
    onWork: row => actions.push(['work', row.conversationId, row.workBriefId, row.workItemId]) }
  const render = patch => act(async () => root.render(h(Fragment, null,
    h(ConversationNav, { wide: true, items: conversations, selected: 'main', access, search, onSelect }),
    h(ConversationSearch, { ...props, ...patch }))))
  const find = selector => document.querySelector(selector)
  const click = node => act(async () => node.click())
  const key = (node, name, extra) => act(async () => {
    node.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }))
  })
  const edit = async (name, value) => {
    const node = find(`[name="${name}"]`)
    if (node.matches('[aria-haspopup="menu"]')) return chooseMenu(node, value)
    return act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, value)
      node.dispatchEvent(new window.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    })
  }
  await render()
  const trigger = find('[data-nav-key="search"]')
  await click(trigger)
  const input = () => find('input[type=search]')
  assert.equal(document.activeElement, input())
  return { search, requests, actions, document, window, view, trigger, find, click, key, edit, input, render,
    submit: () => key(input(), 'Enter'), back: () => click(find('.bt-search-return button, .bt-search-back')) }
}

test('keyboard search from the conversation bar restores filters, page, selected row and scroll after a cross-generation jump', async context => {
  const ui = await mount(context, query => {
    if (query.locate) return page([hit(1)], { messages: [message] })
    return query.after ? page([hit(1)]) : page([hit(0)], { cursor: 'next' })
  })
  await ui.edit('query', 'Decision')
  await ui.edit('field', 'message')
  await ui.edit('groupId', 'docs')
  await ui.edit('from', '2026-05-01')
  await ui.edit('to', '2026-05-01')
  await ui.key(ui.input(), 'Enter', { isComposing: true })
  assert.equal(ui.requests.length, 0)
  await ui.submit()
  assert.deepEqual(ui.requests[0].payload, { instanceId: 'personal', scope: 'viewer', collection: 'active', field: 'message',
    query: 'Decision', groupId: 'docs', from: new Date(2026, 4, 1).getTime(), to: new Date(2026, 4, 2).getTime() })
  await ui.click(ui.find('.bt-search-more'))
  await ui.key(ui.input(), 'ArrowDown')
  await ui.key(ui.document.activeElement, 'End')
  assert.equal(ui.document.activeElement.dataset.searchHit, 'match-1')
  ui.find('.bt-search-results').scrollTop = 173
  await ui.key(ui.document.activeElement, 'Enter')
  await act(async () => new Promise(resolve => ui.window.requestAnimationFrame(resolve)))
  assert.deepEqual(ui.actions, [['select', 'second'], ['earlier', 'second']])
  assert.equal(ui.document.activeElement, ui.find('[data-main-message-id]'))
  await ui.back()
  assert.equal(ui.input().value, 'Decision')
  assert.equal(ui.find('[name=groupId]').dataset.value, 'docs')
  assert.equal(ui.find('[name=field]').dataset.value, 'message')
  assert.equal(ui.find('[name=to]').value, '2026-05-01')
  assert.equal(ui.find('.bt-search-results').scrollTop, 173)
  assert.equal(ui.document.activeElement, ui.find('[data-search-hit][aria-current=true]'))
  assert.equal(ui.document.activeElement.dataset.searchHit, 'match-1')
  assert.deepEqual(ui.requests.map(({ payload }) => payload.locate ?? payload.after ?? 'first'), ['first', 'next', 'match-1', 'first', 'next'])
  await ui.key(ui.document.activeElement, 'Escape')
  assert.equal(ui.document.activeElement, ui.trigger)
})

test('work uses its exact owner, and archived or trashed hits open authorized originals without restoring a conversation', async context => {
  const ui = await mount(context, (query, endpoint) => {
    if (endpoint === 'work-detail') return { ...query, goal: 'Decision on budget', messageId: message.id }
    const collection = query.collection === 'include-archived' ? 'archived' : query.collection
    const row = hit(1, { collection, kind: 'work', workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' })
    return page([row], query.locate ? { messages: [message] } : {})
  })
  await ui.edit('query', 'Decision')
  await ui.edit('field', 'work')
  await ui.submit()
  await ui.click(ui.find('[data-search-hit]'))
  assert.deepEqual(ui.actions, [['work', 'second', 'brief', 'item']])
  await ui.back()
  await ui.edit('collection', 'include-archived')
  await ui.submit()
  await ui.click(ui.find('.bt-search-hit + button'))
  assert.match(ui.find('.bt-search-original').textContent, /Archived.*Decision before rollover/u)
  await ui.key(ui.document.activeElement, 'Escape')
  await ui.edit('collection', 'trash')
  await ui.submit()
  await ui.click(ui.find('[data-search-hit]'))
  assert.match(ui.find('.bt-search-original').textContent, /Trash.*Decision on budget/u)
  assert.deepEqual(ui.requests.at(-1).payload, { instanceId: 'personal', conversationId: 'second', mainId: 'owner-second',
    workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' })
  assert.deepEqual(ui.actions, [['work', 'second', 'brief', 'item']])
})

test('retry, empty state, changed target and old Host leave the search controls usable', async context => {
  let attempt = 0
  const ui = await mount(context, query => {
    if (attempt++ === 0) throw new Error('offline')
    if (query.query === 'absent') return page([])
    if (query.query === 'legacy') throw Object.assign(new Error(), { code: 'UNAVAILABLE' })
    if (query.locate) return page([hit(0)], { messages: [message] })
    return page([hit(attempt > 4 ? 0 : 1)])
  })
  await ui.edit('query', 'absent')
  await ui.submit()
  assert.equal(ui.find('[role=alert] button').textContent, 'Retry')
  await ui.click(ui.find('[role=alert] button'))
  assert.equal(ui.find('.bt-search-count').textContent, 'No results')
  await ui.edit('query', 'Decision')
  await ui.submit()
  await ui.click(ui.find('[data-search-hit]'))
  assert.deepEqual(ui.actions, [])
  assert.match(ui.find('.bt-search-notice').textContent, /no longer available/u)
  assert.equal(ui.find('[data-search-hit]').dataset.searchHit, 'match-0')
  await ui.edit('query', 'legacy')
  await ui.submit()
  assert.match(ui.find('[role=alert]').textContent, /unavailable on this Host/u)
  assert.equal(ui.find('[data-search-hit]'), null)
})

test('an instance switch, loss of read access or a removed target discards results and outstanding responses', async context => {
  const pending = Promise.withResolvers()
  const ui = await mount(context, query => {
    if (query.query === 'pending') return pending.promise
    if (query.locate) throw Object.assign(new Error(), { code: 'CLIENT_REVOKED' })
    return page([hit(0)])
  })
  await ui.edit('query', 'pending')
  await ui.submit()
  await ui.render({ access: { ...access, instanceId: 'other' } })
  assert.equal(ui.requests[0].signal.aborted, true)
  await ui.render({ access })
  await ui.click(ui.trigger)
  await act(async () => pending.resolve(page([hit(1)])))
  assert.equal(ui.find('[data-search-hit]'), null)
  assert.equal(ui.input().value, '')
  await ui.edit('query', 'Decision')
  await ui.submit()
  await act(async () => ui.view.set(state => ({ ...state, conversations: [conversations[1]] })))
  assert.equal(ui.find('[data-search-hit]'), null)
  assert.equal(ui.find('.bt-search-count'), null)
  await act(async () => ui.view.set(state => ({ ...state, conversations })))
  await ui.submit()
  await ui.click(ui.find('[data-search-hit]'))
  assert.equal(ui.search.getSnapshot(), null)
  assert.equal(ui.find('.bt-conversation-search'), null)
  assert.deepEqual(ui.actions, [])
})
