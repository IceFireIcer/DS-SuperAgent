import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

test('Models saves independent data scopes and checks only the saved configuration', async context => {
  const providers = [{ id: 'fixture-route', name: 'Loopback fixture', models: [{ id: 'fixture-classifier', name: 'Classifier' }] }]
  const items = [
    { purpose: 'classification', revision: 1, enabled: true, provider: 'fixture-route', model: 'fixture-classifier', scopes: ['feishu'],
      availableScopes: ['feishu', 'github', 'im'], supported: true, checked: false },
    { purpose: 'summary', revision: 1, enabled: false, provider: 'fixture-route', model: 'fixture-classifier', scopes: ['main'],
      availableScopes: ['main', 'router', 'worker'], supported: false, checked: false, status: 'unavailable' },
    { purpose: 'embedding', revision: 1, enabled: true, provider: 'fixture-route', model: 'fixture-classifier', scopes: ['memory'],
      availableScopes: ['memory', 'project'], supported: false, checked: false, status: 'unavailable' },
  ]
  let fail = false
  const { click, findButton, document, requests } = await mountProduct(context, { responses: {
    'auxiliary-models': () => ({ items, providers }),
    'auxiliary-model-save': payload => {
      const current = items.find(item => item.purpose === payload.purpose)
      Object.assign(current, payload, { revision: current.revision + 1, checked: false })
      return current
    },
    'auxiliary-model-check': payload => {
      if (fail) throw Object.assign(new Error('private fixture detail'), { code: 'AUXILIARY_INCOMPATIBLE' })
      return { ...items.find(item => item.purpose === payload.purpose), checked: true, status: 'ready' }
    },
  } })
  await click(findButton('Account'))
  await click(findButton('Models and API keys', document.querySelector('[role=menu]')))
  assert.equal(requests.some(request => request.endpoint === 'auxiliary-models'), false)
  await click(findButton('Auxiliary models', document.querySelector('.bt-settings-anchors')))
  const page = document.querySelector('.bt-auxiliary-model-settings')
  assert.ok(page && !page.closest('[hidden]'), 'the auxiliary settings are visible after opening their section')
  const [classification, summary, embedding] = page.querySelectorAll('section')
  assert.match(page.textContent, /Each purpose has its own model and data scope/u)
  assert.match(classification.textContent, /may incur a charge/u)
  assert.equal(summary.querySelector('.bt-ps-chip').textContent, 'Unavailable')
  assert.match(embedding.textContent, /Embedding unavailable in this DSH/u)
  assert.equal(embedding.querySelector('[role=switch]').disabled, true)
  assert.equal(embedding.querySelector('[role=switch]').getAttribute('aria-checked'), 'false')
  assert.equal(findButton('Check with a safe sample', embedding).disabled, true)

  const check = findButton('Check with a safe sample', classification)
  await click(classification.querySelectorAll('input[type=checkbox]')[1])
  assert.equal(check.disabled, true)
  await click(findButton('Save settings', classification))
  const saved = requests.find(item => item.endpoint === 'auxiliary-model-save')
  assert.deepEqual(saved.payload, { instanceId: 'fixture', commandId: saved.payload.commandId,
    purpose: 'classification', expectedRevision: 1, enabled: true, provider: 'fixture-route', model: 'fixture-classifier', scopes: ['feishu', 'github'] })
  assert.equal(check.disabled, false)
  await click(check)
  assert.deepEqual(requests.filter(item => item.endpoint === 'auxiliary-model-check').map(item => item.payload),
    [{ instanceId: 'fixture', purpose: 'classification', expectedRevision: 2 }])
  assert.match(classification.textContent, /Ready for authorized data/u)
  fail = true
  await click(check)
  assert.match(page.querySelector('[role=alert]').textContent, /compatible model/u)
  assert.doesNotMatch(page.textContent, /private fixture detail|Ready for authorized data/u)
  await click(embedding.querySelectorAll('input[type=checkbox]')[1])
  await click(findButton('Save settings', embedding))
  assert.equal(requests.at(-1).payload.enabled, false)
  assert.deepEqual(requests.at(-1).payload.scopes, ['memory', 'project'])
  assert.equal(findButton('Check with a safe sample', embedding).disabled, true)
})
