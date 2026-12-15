import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

test('Main context is a lazy read from the existing sidebar even without delegated work', async t => {
  const { document, requests, findButton, click, fill, setWide, navigations } = await mountProduct(t, { responses: {
    'observe-context': () => ({ role: 'main', items: [] }),
  } })
  const input = document.querySelector('#main-message')
  await fill(input, 'Preserve this draft')
  assert.equal(requests.some(item => item.endpoint === 'observe-context'), false)
  const trigger = document.querySelector('[data-context-role="main"]')
  assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog')
  await click(trigger)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  const dialog = document.querySelector('.bt-context-dialog[open]')
  assert.match(dialog.textContent, /No turn context recorded/u)
  const request = requests.find(item => item.endpoint === 'observe-context')
  assert.deepEqual(JSON.parse(JSON.stringify(request.payload)), { instanceId: 'fixture', conversationId: 'main', limit: 20 })
  await click(findButton('Close', dialog))
  assert.equal(document.querySelector('.bt-context-dialog'), null)
  assert.equal(document.querySelector('#main-message'), input)
  assert.equal(input.value, 'Preserve this draft')
  await setWide(false)
  assert.match(document.querySelector('[data-context-role="main"]').getAttribute('aria-label'), /Main.*Turn context/u)
  assert.deepEqual(navigations, [])
  assert.equal(requests.some(item => ['send', 'delegate-work', 'work-answer', 'work-stop', 'work-retry'].includes(item.endpoint)), false)
})
