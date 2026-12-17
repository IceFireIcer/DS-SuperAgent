import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

const item = { id: 'work-one', ticketId: 'ticket-one', goal: 'Read the report', state: 'running', detail: 'running', createdAt: 2 }
const page = (document, id) => document.querySelector(`.bt-pages [data-page="${id}"]`)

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
    await act(async () => {
      filter.value = 'delivered'
      filter.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.equal(document.querySelector('.bt-work-group'), null)
    await click(findButton('Clear filter'))
    await click(findButton('Add note'))
    await fill(document.querySelector('.bt-work-board textarea'), 'Unsent feedback')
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

test('More pages retains the chosen pin and closes just the keyboard menu', async context => {
  const { click, document, key, act, window } = await mountProduct(context)
  const more = () => document.querySelector('.bt-pages [aria-haspopup=menu]')
  await key(more(), 'ArrowDown')
  assert.equal(document.activeElement.getAttribute('role'), 'menuitem')
  await key(document.activeElement, 'ArrowDown')
  assert.equal(document.activeElement.getAttribute('role'), 'menuitemcheckbox')
  await click(document.activeElement)
  assert.equal(document.activeElement.getAttribute('aria-checked'), 'true')
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', isComposing: true, bubbles: true, cancelable: true,
  })))
  assert.equal(more().getAttribute('aria-expanded'), 'true')
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, more())
  await click(page(document, 'work'))
  assert.ok(page(document, 'activity'))
  await click(more())
  await click(document.querySelector('.bt-pages-menu [role=menuitemcheckbox]'))
  await key(document.activeElement, 'Escape')
  assert.equal(page(document, 'activity'), null)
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
