import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AuxiliaryModelSettings } from '../src/client/auxiliary-models.js'
import { DICTIONARY } from '../src/client/i18n.js'
import { searchSettings } from '../src/client/settings-navigation.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'
import { mountProduct } from './helpers/mount-product.js'

const main = { provider: 'main-route', model: 'main-model' }
const providers = [
  { id: main.provider, name: 'Main provider', models: [{ id: main.model }] },
  { id: 'fixture-route', name: 'Custom provider', models: [{ id: 'fixture-classifier', name: 'Classifier' }] },
]
const purposes = ['classification', 'summary']

function defaultItem(purpose) {
  return { purpose, revision: 1, source: 'main', enabled: false, provider: main.provider, model: main.model,
    scopes: [], availableScopes: purpose === 'classification' ? ['desktop', 'feishu', 'github', 'schedule', 'im'] : ['main', 'router', 'worker'],
    supported: true, checked: false, status: 'off' }
}

async function openAuxiliarySettings(context, responses) {
  const mounted = await mountProduct(context, { responses })
  await mounted.key(mounted.findButton('Settings', mounted.document.querySelector('.bt-product-footer')), 'ContextMenu')
  await mounted.click(mounted.findButton('Models and API keys', mounted.document.querySelector('[role=menu]')))
  await mounted.click(mounted.findButton('Auxiliary models', mounted.document.querySelector('.bt-settings-anchors')))
  return { ...mounted, page: mounted.document.querySelector('.bt-auxiliary-model-settings') }
}

const choose = (act, field, value) => chooseMenu(field, value, node => act(async () => { node.focus(); node.click() }))

test('a pending auxiliary read lets the user move to Roles without stealing focus on completion', async context => {
  const load = Promise.withResolvers()
  const { document, click, act } = await openAuxiliarySettings(context, { 'auxiliary-models': () => load.promise })
  const roles = document.querySelector('button[data-group=roles]')
  await click(roles)
  assert.ok(document.querySelector('[data-part=roles]'))
  await act(async () => load.resolve({ items: purposes.map(defaultItem), providers, main }))
  assert.equal(document.activeElement, roles)
  assert.equal(document.querySelector('[data-part=auxiliary-models]'), null)
})

test('auxiliary settings expose no editing controls in read-only mode', () => {
  const markup = renderToStaticMarkup(h(AuxiliaryModelSettings, {
    binding: { instanceId: 'fixture' }, call: () => {}, readOnly: true,
  }))
  assert.match(markup, /Read-only/u)
  assert.doesNotMatch(markup, /<select|role="switch"|Save settings|Check with a safe sample/u)
})

test('a missing Main model opens role selection when a live model exists without sending an auxiliary request', async context => {
  const { page, document, click, findButton, requests } = await openAuxiliarySettings(context, {
    'auxiliary-models': () => ({ items: [
      { ...defaultItem('classification'), enabled: true, scopes: ['desktop'] },
      defaultItem('summary'),
    ], providers, main: null }),
  })
  await click(page.querySelector('button[aria-label="Event classification"]'))
  assert.equal(page.textContent.match(/Main model is not configured/gu)?.length, 1, 'show one missing Main message')
  assert.match(page.textContent, /may incur charges/u)
  await click(findButton('Choose a model for Main', page))
  assert.ok(document.querySelector('[data-part="roles"] button[aria-label^="Main model:"]'))
  assert.equal(requests.some(({ endpoint }) => ['auxiliary-model-check', 'auxiliary-model-save'].includes(endpoint)), false)
})

test('classification and summary follow Main by default with empty scopes and no Embedding settings', async context => {
  const { page, requests } = await openAuxiliarySettings(context, {
    'auxiliary-models': () => ({ items: purposes.map(defaultItem), providers, main }),
  })

  assert.ok(page && !page.closest('[hidden]'))
  const sections = [...page.querySelectorAll('section')]
  assert.equal(sections.length, 2)
  assert.deepEqual(sections.map(section => section.dataset.purpose), ['classification', 'summary'])
  for (const purpose of ['Event classification', 'Summary and compression']) {
    const section = sections.find(item => item.querySelector(`button[aria-label="${purpose}"]`))
    const row = section.querySelector(`button[aria-label="${purpose}"]`)
    assert.equal(row.getAttribute('aria-expanded'), 'false')
    assert.equal(section.querySelector('[role=switch]').getAttribute('aria-checked'), 'false')
    assert.equal(section.querySelector('[role=region]'), null)
  }
  assert.equal(page.textContent.includes('Embedding'), false)
  assert.deepEqual(requests.filter(request => request.endpoint === 'auxiliary-model-save' || request.endpoint === 'auxiliary-model-check'), [])
  for (const query of ['embedding', '向量模型', '向量嵌入']) {
    assert.equal(searchSettings(query).some(result => result.id === 'auxiliary-models'), false, query)
  }
  assert.equal(DICTIONARY.zh.Embedding, '向量嵌入', 'historical report translation remains available')
})

test('auxiliary rows expand one at a time and restore focus after a menu closes', async context => {
  const { act, click, key, page, document } = await openAuxiliarySettings(context, {
    'auxiliary-models': () => ({ items: [
      { ...defaultItem('classification'), enabled: true, scopes: ['desktop'], checked: true },
      defaultItem('summary'),
    ], providers, main }),
  })
  const classification = page.querySelector('button[aria-label="Event classification"]')
  const summary = page.querySelector('button[aria-label="Summary and compression"]')
  assert.ok(classification.textContent.includes('Follow Main · main-route/main-model'))
  assert.match(classification.textContent, /Ready for authorized data/u)
  await click(classification)
  assert.equal(classification.getAttribute('aria-expanded'), 'true')
  assert.equal(page.querySelectorAll('[role=region]').length, 1)
  const source = page.querySelector('button[aria-label^="Event classification · Model source: "]')
  assert.equal(source.dataset.value, 'main')
  const menu = await openMenu(source, node => act(async () => { node.focus(); node.click() }))
  assert.deepEqual([...menu.querySelectorAll('[role=menuitemradio]')].map(item => item.dataset.value), ['main', 'custom'])
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, source)
  await click(summary)
  assert.equal(classification.getAttribute('aria-expanded'), 'false')
  assert.equal(summary.getAttribute('aria-expanded'), 'true')
})

test('legacy custom configurations remain selected without a saved source field', async context => {
  const classification = { ...defaultItem('classification'), provider: 'fixture-route', model: 'fixture-classifier' }
  classification.enabled = true
  classification.scopes = ['desktop']
  classification.checked = true
  delete classification.source
  const { page, click } = await openAuxiliarySettings(context, {
    'auxiliary-models': () => ({ items: [classification, defaultItem('summary')], providers, main: null }),
  })

  const section = page.querySelector('section')
  assert.ok(section.textContent.includes('Custom model · fixture-route/fixture-classifier'))
  await click(section.querySelector('button[aria-label="Event classification"]'))
  assert.equal(section.querySelector('button[aria-label^="Event classification · Model source: "]').dataset.value, 'custom')
  assert.equal(section.querySelector('button[aria-label^="Event classification · Provider: "]').dataset.value, 'fixture-route')
  assert.equal(section.querySelector('button[aria-label^="Event classification · Model: "]').dataset.value, 'fixture-classifier')
})

test('switching sources saves custom routes and Main routes through the existing endpoints', async context => {
  const items = purposes.map(defaultItem)
  let activeMain = main
  const { act, click, findButton, page, requests } = await openAuxiliarySettings(context, {
    'auxiliary-models': () => ({ items, providers, main: activeMain }),
    'auxiliary-model-save': payload => {
      const current = items.find(item => item.purpose === payload.purpose)
      Object.assign(current, payload, { revision: current.revision + 1, checked: false, status: 'unchecked',
        ...(payload.source === 'main' ? { provider: activeMain?.provider ?? '', model: activeMain?.model ?? '', status: activeMain ? 'unchecked' : 'missing-main' }
          : { provider: payload.provider, model: payload.model }) })
      return current
    },
    'auxiliary-model-check': payload => {
      if (!activeMain) throw Object.assign(new Error('Main model is not configured.'), { code: 'AUXILIARY_MAIN_MISSING' })
      const current = items.find(item => item.purpose === payload.purpose)
      Object.assign(current, { checked: true, status: 'ready' })
      return current
    },
  })

  const section = page.querySelector('section')
  await click(section.querySelector('button[aria-label="Event classification"]'))
  await click(section.querySelector('[role=switch]'))
  const source = section.querySelector('button[aria-label^="Event classification · Model source: "]')
  await choose(act, source, 'custom')
  const provider = section.querySelector('button[aria-label^="Event classification · Provider: "]')
  await choose(act, provider, 'fixture-route')
  await choose(act, section.querySelector('button[aria-label^="Event classification · Model: "]'), 'fixture-classifier')
  await click(section.querySelector('input[type=checkbox]'))
  await click(findButton('Save settings', section))

  const customSave = requests.find(request => request.endpoint === 'auxiliary-model-save')
  assert.deepEqual({ ...customSave.payload, commandId: undefined }, { instanceId: 'fixture', commandId: undefined,
    purpose: 'classification', expectedRevision: 1, enabled: true, source: 'custom', provider: 'fixture-route',
    model: 'fixture-classifier', scopes: ['desktop'] })
  const check = findButton('Check with a safe sample', section)
  assert.equal(check.disabled, false)
  await click(check)
  assert.deepEqual(requests.filter(request => request.endpoint === 'auxiliary-model-check').map(request => request.payload),
    [{ instanceId: 'fixture', purpose: 'classification', expectedRevision: 2 }])
  assert.match(section.textContent, /Ready for authorized data/u)

  await choose(act, source, 'main')
  activeMain = null
  await click(findButton('Save settings', section))
  const mainSave = requests.filter(request => request.endpoint === 'auxiliary-model-save').at(-1).payload
  assert.equal(mainSave.source, 'main')
  assert.equal(Object.hasOwn(mainSave, 'provider'), false)
  assert.equal(Object.hasOwn(mainSave, 'model'), false)
  assert.match(section.textContent, /Main model missing/u)

  await click(findButton('Check with a safe sample', section))
  assert.match(page.querySelector('[role=alert]').textContent, /Set a model for Main/u)
  assert.match(section.textContent, /Main model missing/u)
})
