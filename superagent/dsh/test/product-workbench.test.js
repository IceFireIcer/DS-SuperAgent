import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'

const item = { id: 'work-one', ticketId: 'ticket-one', goal: 'Read the report', state: 'running', detail: 'running', createdAt: 2 }
const page = (document, id) => document.querySelector(`.bt-island [data-page="${id}"]`)

for (const native of [true, false]) {
  test(`Work owns the full panel and Main retains its draft and focus (${native ? 'native' : 'product history'})`, async context => {
    const { click, document, fill, findButton, layout, act, window } = await mountProduct(context, { native, responses: {
      'work-board': () => ({ items: [item] }),
    } })
    const input = document.querySelector('#main-message')
    await fill(input, 'Keep this draft')
    input.focus()
    await click(page(document, 'work'))
    assert.equal(layout.panelInfo.getSnapshot().activePanelId, 'superagent-work')
    assert.equal(document.querySelectorAll('#main-message,.bt-main-composer,.bt-work-members').length, 0)
    assert.equal(document.querySelectorAll('.bt-work-group').length, 1)
    const filter = document.querySelector('.bt-work-filter')
    assert.equal(document.activeElement, filter)
    await chooseMenu(filter, 'delivered')
    assert.equal(document.querySelector('.bt-work-group'), null)
    await click(findButton('Clear filter'))
    await click(findButton('Add note'))
    const note = document.querySelector('.bt-work-board textarea')
    await fill(note, 'Unsent feedback')
    await click(findButton('Settings'))
    assert.equal(layout.panelInfo.getSnapshot().activePanelId, 'superagent-work')
    assert.ok(note.isConnected && note.closest('[inert]'))
    await click(document.querySelector('.bt-superagent-settings-layer > .bt-scrim'))
    assert.ok(note === document.querySelector('.bt-work-board textarea') && !note.closest('[inert]'))
    assert.equal(note.value, 'Unsent feedback')
    await click(page(document, 'main'))
    assert.equal(layout.panelInfo.getSnapshot().activePanelId, null)
    assert.equal(document.querySelectorAll('#main-message').length, 1)
    assert.equal(document.activeElement, document.querySelector('#main-message'))
    assert.equal(document.activeElement.value, 'Keep this draft')
    await click(page(document, 'work'))
    assert.equal(document.querySelector('.bt-work-board textarea').value, 'Unsent feedback')
    const shortcut = isComposing => act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', {
      bubbles: true, cancelable: true, key: 'l', ctrlKey: true, isComposing,
    })))
    await shortcut(true)
    assert.ok(document.querySelector('.bt-work-board'))
    await shortcut(false)
    assert.equal(document.querySelector('#main-message').value, 'Keep this draft')
  })
}

test('the island opens Dashboard and clears pending work and health indicators on return to Main', async context => {
  const work = { brief: { id: 'brief', workItemId: 'item', goal: 'Read the report' }, status: 'waiting',
    receipt: { status: 'accepted', ticketId: 'ticket' }, control: { ticketId: 'ticket', workItemId: 'item',
      ticketVersion: 1, permissions: { canAnswer: true },
      assignment: { id: 'assignment', generation: 'one', sessionId: 'worker', state: 'ended' },
      attention: { id: 'question', version: 1, status: 'waiting', question: 'Keep this file?', read: false } } }
  let waiting = true
  const { act, click, document, layout } = await mountProduct(context, { responses: {
    history: () => ({ mainSessionId: 'main-fixture', messages: [], works: waiting ? [work] : [],
      health: { state: waiting ? 'degraded' : 'ready' } }),
    'runtime-health': () => ({ instanceId: 'fixture', conversationId: 'main', mainId: 'main', checkedAt: Date.now(),
      hostAt: 90, epoch: 1, position: '1', storage: 'sqlite', main: { state: 'ready' },
      work: [], devices: [], models: [], channels: [], supervision: { state: 'completed' }, watchdog: { state: 'healthy' } }),
  } })
  const expand = () => act(async () => page(document, 'main').focus())
  await expand()
  assert.equal(page(document, 'collaboration').getAttribute('aria-description'), 'Needs your decision')
  assert.equal(page(document, 'work').getAttribute('aria-description'), 'Needs attention')
  assert.equal(page(document, 'health').getAttribute('aria-description'), 'Main needs attention')
  await click(page(document, 'health'))
  assert.equal(layout.panelInfo.getSnapshot().activePanelId, 'superagent-health')
  assert.equal(page(document, 'health').getAttribute('aria-current'), 'page')
  waiting = false
  await click(page(document, 'main'))
  await expand()
  assert.equal(page(document, 'main').getAttribute('aria-current'), 'page')
  for (const id of ['collaboration', 'work', 'health']) {
    assert.equal(page(document, id).getAttribute('aria-description'), null)
    assert.equal(page(document, id).querySelector('.bt-island-dot'), null)
  }
})

test('the Work inbox checks question and assignment identity and returns to the original Main question', async context => {
  const control = { ticketId: 'ticket', workItemId: 'item', ticketVersion: 1, permissions: { canAnswer: true },
    assignment: { id: 'assignment', generation: 'one', sessionId: 'worker', state: 'ended' },
    attention: { id: 'question', version: 1, status: 'waiting', question: 'Keep this file?', read: false } }
  const item = { id: 'question:question', revision: 'v1', kind: 'question', title: 'Keep this file?', goal: 'Build', question: control,
    work: { instanceId: 'fixture', conversationId: 'main', mainId: 'main', workBriefId: 'brief', workItemId: 'item',
      ticketId: 'ticket', generation: 'one', directionVersion: 1 } }
  const other = { ...item, id: 'question:other', work: { ...item.work, conversationId: 'other' } }
  const approval = { ...item, id: 'approval:publish', kind: 'approval', approvalId: 'publish', operation: { action: 'Publish' } }
  const result = { ...item, id: 'review:report:v1', kind: 'review', reportId: 'report', resultVersion: 'v1' }
  let visible = [item, item, approval, result, other, { ...item, id: 'question:invalid', incomplete: true }]
  const { act, click, document, fill, requests, window } = await mountProduct(context, { responses: {
    history: () => ({ mainSessionId: 'main-fixture', messages: [], works: [{ brief: { id: 'brief', workItemId: 'item', goal: 'Build' },
      receipt: { status: 'accepted', ticketId: 'ticket' }, status: 'waiting', control }], health: { state: 'ready' } }),
    'decision-center': () => ({ instanceId: 'fixture', items: visible }),
  } })
  await fill(document.querySelector('#main-message'), 'unsent')
  const badge = () => document.querySelector('[data-pending-work]')
  const rows = () => [...document.querySelectorAll('[data-work-inbox] button')]
  assert.equal(badge().textContent, '3')
  await click(badge())
  visible = [item]
  await click(rows()[1])
  assert.equal(badge().textContent, '1')
  await click(rows()[0])
  await act(async () => new Promise(resolve => window.requestAnimationFrame(resolve)))
  assert.equal(document.activeElement, document.querySelector('[data-main-question=question] .bt-question-header'))
  assert.equal(document.querySelector('#main-message').value, 'unsent')
  assert.equal(requests.some(({ endpoint }) => ['work-answer', 'operation-approval-decide', 'work-stop', 'work-retry'].includes(endpoint)), false)
})

test('the island retains the Activity pin across pages and closes just the keyboard menu', async context => {
  const { click, document, key, act, window } = await mountProduct(context)
  const activity = () => page(document, 'activity')
  const pin = () => document.querySelector('.bt-pages-menu:not([inert]) [role=menuitemcheckbox]')
  const focusActivity = async () => {
    await act(async () => page(document, 'main').focus())
    await act(async () => activity().focus())
  }
  await focusActivity()
  await key(activity(), 'ContextMenu')
  assert.equal(document.activeElement, pin())
  assert.equal(pin().getAttribute('aria-checked'), 'false')
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', isComposing: true, bubbles: true, cancelable: true,
  })))
  assert.equal(document.activeElement, pin())
  await key(document.activeElement, 'Escape')
  assert.equal(pin(), null)
  assert.equal(document.activeElement, activity())
  await key(activity(), 'ContextMenu')
  await click(pin())
  assert.deepEqual(JSON.parse(window.localStorage.getItem('ds-superagent-pinned-pages')), ['activity'])
  await click(page(document, 'work'))
  assert.equal(page(document, 'work').getAttribute('aria-current'), 'page')
  assert.equal(activity(), null)
  await focusActivity()
  await act(async () => activity().dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'F10', shiftKey: true, bubbles: true, cancelable: true,
  })))
  assert.equal(pin().getAttribute('aria-checked'), 'true')
  await click(pin())
  assert.deepEqual(JSON.parse(window.localStorage.getItem('ds-superagent-pinned-pages')), [])
  await click(page(document, 'main'))
  await focusActivity()
  await key(activity(), 'ContextMenu')
  assert.equal(pin().getAttribute('aria-checked'), 'false')
})

test('a failed Work refresh retries without granting write access or stealing the active page', async context => {
  let reads = 0
  const retry = Promise.withResolvers()
  const { click, document, findButton, act, requests } = await mountProduct(context, {
    connection: { connected: true, instanceId: 'fixture', capabilities: ['read'],
      address: 'https://fixture.invalid', client: { id: 'viewer', label: 'Viewer' } },
    responses: { 'work-board': () => {
      if (++reads === 1) throw new Error('Disconnected')
      return retry.promise
    } },
  })
  await click(page(document, 'work'))
  assert.match(document.querySelector('.bt-work-board [role=alert]').textContent, /Disconnected/u)
  await click(findButton('Retry'))
  await click(page(document, 'main'))
  await act(async () => retry.resolve({ items: [{ ...item, stop: { expectedGeneration: 'one' } }] }))
  assert.equal(document.querySelector('.bt-work-board'), null)
  await click(page(document, 'work'))
  assert.equal(document.querySelector('.bt-work-board-item h3').textContent, item.goal)
  assert.ok(document.querySelector('.bt-work-board-item .bt-work-open'))
  assert.equal(document.querySelector('.bt-work-board-item .bt-work-actions'), null)
  assert.equal(requests.some(({ endpoint }) => ['work-stop', 'work-follow-up'].includes(endpoint)), false)
})
