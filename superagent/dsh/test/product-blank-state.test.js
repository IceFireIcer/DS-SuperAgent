import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

const history = messages => ({ mainSessionId: 'main-fixture', mainId: 'main', messages, works: [], health: { state: 'ready' } })

test('the empty Main uses one animated whale scene and pauses it while composing', async context => {
  let messages = []
  const ui = await mountProduct(context, { responses: {
    history: () => history(messages),
    send: request => {
      messages = [{ id: 'user-1', role: 'user', sequence: 1, text: request.text, status: 'completed' }]
      return { ...request, messageId: 'user-1', status: 'completed' }
    },
  } })
  const blank = () => ui.document.querySelector('.bt-main-blank')
  assert.ok(blank())
  assert.equal(ui.document.querySelectorAll('.bt-main-blank').length, 1)
  assert.equal(blank().getAttribute('aria-hidden'), 'true')
  assert.equal(blank().querySelector('.bt-main-blank-waves').getAttribute('viewBox'), '0 0 360 120')
  assert.equal(blank().dataset.paused, undefined)
  await ui.fill(ui.document.getElementById('main-message'), 'Draft')
  assert.equal(blank().dataset.paused, '')
  await ui.fill(ui.document.getElementById('main-message'), '')
  assert.equal(blank().dataset.paused, undefined)
  await ui.fill(ui.document.getElementById('main-message'), 'First message')
  await ui.key(ui.document.getElementById('main-message'), 'Enter')
  assert.equal(blank().dataset.visible, 'false')
})
