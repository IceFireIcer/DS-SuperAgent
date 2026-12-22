import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { CollaborationOverview, COLLABORATION_OVERVIEW_CSS } from '../src/client/collaboration-overview.js'
import { returnSummaryZh, returnSummaryZhTw } from '../src/client/return-summary-locales.js'
import { chooseMenu } from './helpers/menu-select.js'

const binding = { instanceId: 'personal', conversationId: 'here', mainId: 'main-here' }
const address = { instanceId: binding.instanceId, conversationId: binding.conversationId, scope: 'all' }
const work = { ...binding, workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' }
const question = { id: 'question:q', title: 'Deploy?', kind: 'question', attentionId: 'q', attentionVersion: 3, assignmentId: 'a' }
const summary = { ...address, position: 5, hasProject: false,
  counts: { questions: 1, workItems: 1, resultVersions: 0, runningWorkers: 0 }, sections: [{ id: 'decisions', total: 1,
    items: [{ id: 'task', title: 'Pending release', work, decisions: [question], createdAt: 1 }] }] }
const item = (id, more = {}) => ({ id, receipt: `read-${id}`, kind: 'question', at: 3, title: `Release ${id}`,
  detail: 'Continue?', conversationTitle: 'Project', work, read: false, ...more })
const page = (more = {}) => ({ ...address, snapshot: 'visit', filter: 'since', startRevision: 2, position: 5, syncedAt: 100,
  items: [item('a')], gap: false, hasNewer: false, ...more })
const failed = code => Object.assign(new Error('Internal detail'), { code })

async function mount(context, handle) {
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
  const requests = []
  const opened = []
  const revoked = []
  const props = { binding, scopeKey: 'local', initialScope: 'all', initialSummary: summary, position: 5, returnSummary: true,
    async call(endpoint, payload) {
      requests.push({ endpoint, payload: structuredClone(payload) })
      return handle(endpoint, payload)
    },
    onOpen(target, node) { opened.push({ target, node }) },
    onRevoked(error) { revoked.push(error.code) },
  }
  const render = updates => act(async () => root.render(h(CollaborationOverview, Object.assign(props, updates))))
  await render({})
  const find = selector => document.querySelector(selector)
  const button = text => [...document.querySelectorAll('button')].find(node => node.textContent === text)
  const click = node => act(async () => { assert.ok(node); node.focus(); node.click() })
  const changes = () => click(find('.bt-return-head button[aria-controls$="-changes"]'))
  const select = (value, selector = '.bt-return-head [aria-label^="Change period:"]') => chooseMenu(find(selector), value)
  const rows = () => [...document.querySelectorAll('[data-change-id]')].map(row => row.dataset.changeId)
  return { document, requests, opened, revoked, render, find, button, click, changes, select, rows }
}

test('the visit starts once, filter changes share a snapshot and late responses cannot replace a newer selection', async context => {
  const today = Promise.withResolvers()
  const ui = await mount(context, async (endpoint, payload) => {
    if (endpoint === 'collaboration-summary') return { ...summary, position: 6 }
    if (payload.filter === 'today') return today.promise
    return page({ filter: payload.filter, items: [item(payload.filter)] })
  })
  assert.equal(ui.requests.length, 1)
  assert.equal(ui.requests[0].endpoint, 'return-summary')
  assert.equal(ui.requests[0].payload.filter, 'since')
  assert.ok(ui.requests[0].payload.timeZone)
  assert.equal(ui.find('.bt-return-head button').getAttribute('aria-pressed'), 'true')
  assert.match(ui.document.body.textContent, /Last synced/u)
  await ui.changes()
  await ui.select('today')
  await ui.select('24h')
  await act(async () => today.resolve(page({ filter: 'today', items: [item('old')] })))
  assert.deepEqual(ui.rows(), ['24h'])
  await ui.select('all')
  assert.deepEqual(ui.requests.slice(1).map(({ payload }) => payload), ['today', '24h', 'all'].map(filter =>
    ({ ...address, snapshot: 'visit', filter })))
  assert.ok(ui.requests.every(request => request.endpoint === 'return-summary'))
  await ui.click(ui.button('Open items'))
  assert.equal(ui.button('Answer question').closest('.bt-collab-list').hidden, false)
  assert.equal(ui.find('.bt-return-head [aria-label^="Change period:"]').dataset.value, 'all')
  await ui.changes()
  await ui.click(ui.button('Refresh'))
  assert.equal(ui.requests.at(-1).payload.snapshot, undefined)
  assert.equal(ui.requests.at(-1).payload.filter, 'all')
})

test('personal reviews and foreground refreshes reload the active scope without restarting a paged visit', async context => {
  let count = 3
  const ui = await mount(context, async (endpoint, payload) => {
    if (endpoint === 'collaboration-summary') return { ...summary, scope: payload.scope, position: 6,
      counts: { ...summary.counts, resultVersions: count } }
    return page({ scope: payload.scope, filter: payload.filter, ...(payload.after ? { items: [item('b')] } : { cursor: 'next' }) })
  })
  await ui.select('conversation', '.bt-collab-head [aria-label^="Collaboration scope:"]')
  await ui.changes()
  await ui.select('all')
  await ui.click(ui.button('Load more changes'))
  const target = ui.button('Release b')
  const list = target.closest('.bt-collab-list')
  list.scrollTop = 54
  const totals = () => ui.document.querySelectorAll('dd')[2].textContent
  const start = ui.requests.length
  count = 2
  await ui.render({ refreshKey: 1 })
  await ui.render({ refreshKey: 1 })
  assert.equal(totals(), '2')
  const win = ui.document.defaultView
  count = 1
  await act(async () => { win.dispatchEvent(new win.Event('focus')) })
  assert.equal(totals(), '1')
  count = 0
  await act(async () => { ui.document.dispatchEvent(new win.Event('visibilitychange')) })
  assert.equal(totals(), '0')
  assert.deepEqual(ui.requests.slice(start), Array(3).fill({ endpoint: 'collaboration-summary', payload: { ...address, scope: 'conversation' } }))
  assert.deepEqual(ui.rows(), ['a', 'b'])
  assert.equal(ui.document.activeElement, target)
  assert.equal(list.scrollTop, 54)
  assert.equal(ui.find('.bt-return-head [aria-label^="Change period:"]').dataset.value, 'all')
})

test('a page retry keeps its cursor, appends once and restores focus at the first new change', async context => {
  let attempts = 0
  const ui = await mount(context, async (_endpoint, payload) => {
    if (!payload.after) return page({ cursor: 'second' })
    if (++attempts === 1) throw failed('OFFLINE')
    return page({ hasNewer: true, items: [item('a'), item('b', { kind: 'result', detail: 'Earlier report' })] })
  })
  await ui.changes()
  await ui.click(ui.button('Load more changes'))
  assert.deepEqual(ui.rows(), ['a'])
  assert.match(ui.document.body.textContent, /Could not sync changes/u)
  await ui.click(ui.button('Retry'))
  assert.deepEqual(ui.requests[1], ui.requests[2])
  assert.equal(ui.requests[2].payload.after, 'second')
  assert.deepEqual(ui.rows(), ['a', 'b'])
  const target = ui.button('Release b')
  assert.equal(ui.document.activeElement, target)
  assert.equal(target.dataset.collabAction, 'activity:b')
  assert.equal(target.dataset.openWork, work.workItemId)
  const list = target.closest('.bt-collab-list')
  list.scrollTop = 127
  await ui.click(target)
  assert.deepEqual(ui.opened, [{ target: { ...work, kind: 'work' }, node: target }])
  await ui.render({ position: 9 })
  assert.equal(ui.document.activeElement, target)
  assert.equal(target.getAttribute('aria-current'), 'true')
  assert.equal(list.scrollTop, 127)
  assert.equal(ui.requests.length, 3)
})

test('only a confirmed row advances reading, retries reuse the command and the question stays actionable', async context => {
  let attempts = 0
  const ui = await mount(context, async (endpoint, payload) => {
    if (endpoint === 'return-summary') return page({ filter: payload.filter })
    attempts++
    if (attempts === 1) throw failed('COMMIT_UNKNOWN')
    if (attempts === 2) return { ...payload, revision: 3, commandId: 'other-command' }
    return { ...payload, revision: 3 }
  })
  await ui.changes()
  await ui.click(ui.button('Mark as read'))
  assert.equal(ui.button('Read'), undefined)
  assert.match(ui.document.body.textContent, /Could not save/u)
  await ui.click(ui.button('Retry marking as read'))
  assert.equal(ui.button('Read'), undefined)
  await ui.click(ui.button('Retry marking as read'))
  const command = ui.requests[1]
  assert.equal(command.endpoint, 'activity-cursor')
  assert.ok(command.payload.commandId)
  assert.deepEqual(command.payload.receipts, ['read-a'])
  assert.deepEqual(ui.requests.slice(2), [command, command])
  assert.equal(ui.document.activeElement, ui.button('Read'))
  await ui.click(ui.button('Read'))
  assert.equal(attempts, 3)
  await ui.select('all')
  assert.equal(ui.button('Read').getAttribute('aria-disabled'), 'true')
  await ui.click(ui.button('Open items'))
  assert.equal(ui.find('dd').textContent, '1')
  await ui.click(ui.button('Answer question'))
  assert.equal(ui.opened[0].target.attentionId, 'q')
  assert.equal(ui.opened[0].target.attentionVersion, 3)
})

test('switching credentials or scope removes cached content and ignores old loads and acknowledgements', async context => {
  const write = Promise.withResolvers()
  const late = Promise.withResolvers()
  let firstUser = true
  const ui = await mount(context, async (endpoint, payload) => {
    if (endpoint === 'activity-cursor') return write.promise
    if (endpoint === 'collaboration-summary') return { ...summary, scope: payload.scope, sections: [] }
    if (payload.filter === 'today') return late.promise
    return page({ scope: payload.scope, items: [item(firstUser ? 'old' : payload.scope)] })
  })
  await ui.changes()
  await ui.click(ui.button('Mark as read'))
  await ui.select('today')
  firstUser = false
  await ui.render({ scopeKey: 'second-user' })
  await ui.changes()
  await act(async () => {
    late.resolve(page({ filter: 'today', items: [item('old')] }))
    write.reject(failed('CLIENT_REVOKED'))
  })
  assert.deepEqual(ui.revoked, [])
  assert.deepEqual(ui.rows(), ['all'])
  assert.doesNotMatch(ui.document.body.textContent, /Release old|Pending release/u)
  await ui.select('conversation', '.bt-collab-head [aria-label^="Collaboration scope:"]')
  assert.equal(ui.requests.at(-1).payload.scope, 'conversation')
  assert.equal(ui.requests.at(-1).payload.snapshot, undefined)
  assert.deepEqual(ui.rows(), ['conversation'])
})

test('revocation from the read command also clears totals and cancels an in-flight overview refresh', async context => {
  const refresh = Promise.withResolvers()
  const ui = await mount(context, async endpoint => {
    if (endpoint === 'collaboration-summary') return refresh.promise
    if (endpoint === 'activity-cursor') throw failed('CLIENT_REVOKED')
    return page()
  })
  await ui.changes()
  await ui.click(ui.button('Refresh'))
  await ui.click(ui.button('Mark as read'))
  await act(async () => refresh.resolve(summary))
  assert.deepEqual(ui.revoked, ['CLIENT_REVOKED'])
  assert.equal(ui.find('dd'), null)
  assert.equal(ui.find('[data-workbench-ready]'), null)
  assert.doesNotMatch(ui.document.body.textContent, /Release a|Pending release|Internal detail/u)
})

test('an old host keeps open items usable, then a repaired journal gap can be read without acknowledging it', async context => {
  let attempts = 0
  const ui = await mount(context, async (_endpoint, payload) => {
    if (++attempts === 1) throw failed('NOT_FOUND')
    return payload.after ? page() : page({ gap: true, items: [], cursor: 'hole' })
  })
  assert.ok(ui.button('Answer question'))
  await ui.changes()
  assert.match(ui.document.body.textContent, /does not provide change history/u)
  await ui.click(ui.button('Retry'))
  assert.match(ui.document.body.textContent, /Some changes are missing/u)
  await ui.click(ui.button('Retry'))
  assert.equal(ui.requests.at(-1).payload.after, 'hole')
  assert.ok(ui.button('Mark as read'))
  assert.deepEqual(ui.revoked, [])
  assert.ok(ui.requests.every(request => request.endpoint === 'return-summary'))
})

test('a late revocation on the same credential clears a newer scope while a replaced credential stays isolated', async context => {
  const refresh = Promise.withResolvers()
  const replaced = Promise.withResolvers()
  const pending = [refresh, replaced]
  const ui = await mount(context, async (endpoint, payload) => {
    if (endpoint === 'collaboration-summary' && payload.scope === 'all' && pending.length) return pending.shift().promise
    if (endpoint === 'collaboration-summary') return { ...summary, scope: payload.scope }
    return page({ scope: payload.scope })
  })
  await ui.click(ui.button('Refresh'))
  await ui.select('conversation', '.bt-collab-head [aria-label^="Collaboration scope:"]')
  assert.ok(ui.find('dd'))
  await act(async () => refresh.reject(failed('CLIENT_REVOKED')))
  assert.deepEqual(ui.revoked, ['CLIENT_REVOKED'])
  assert.equal(ui.find('dd'), null)
  assert.equal(ui.find('.bt-return-head'), null)
  await ui.render({ scopeKey: 'another-credential' })
  await ui.render({ scopeKey: 'current-credential' })
  await act(async () => replaced.reject(failed('CLIENT_REVOKED')))
  assert.deepEqual(ui.revoked, ['CLIENT_REVOKED'])
  assert.ok(ui.find('dd'))
})

test('both dictionaries preserve substitutions and the overview includes the change list styles', () => {
  assert.deepEqual(Object.keys(returnSummaryZhTw).sort(), Object.keys(returnSummaryZh).sort())
  for (const dict of [returnSummaryZh, returnSummaryZhTw]) {
    for (const [key, value] of Object.entries(dict)) {
      assert.ok(value.trim())
      assert.deepEqual(value.match(/\{\w+\}/gu), key.match(/\{\w+\}/gu))
    }
  }
  assert.match(COLLABORATION_OVERVIEW_CSS, /\.bt-return-row/u)
})
