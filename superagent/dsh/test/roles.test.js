import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { DICTIONARY, NAMESPACE, installLocale, t } from '../src/client/i18n.js'
import { ROLE_IDS, ROLE_NAMES, roleName } from '../src/client/roles.js'
import { mountProduct } from './helpers/mount-product.js'
import { SettingsOverview } from '../src/client/settings-overview.js'
import { RoleCards } from '../src/client/role-cards.js'

function fakeLocale(active = 'zh') {
  const dictionaries = new Map()
  const catalog = new Map([['en', { id: 'en' }], ['zh', { id: 'zh', fallback: 'en' }]])
  const lookup = (namespace, key) => {
    for (let id = active.toLowerCase(); id !== undefined; id = catalog.get(id)?.fallback) {
      const dictionary = dictionaries.get(`${namespace}:${id}`)
      if (dictionary && Object.hasOwn(dictionary, key)) return dictionary[key]
    }
    return key
  }
  return {
    register(namespace, id, dictionary) {
      dictionaries.set(`${namespace}:${id.toLowerCase()}`, dictionary)
      return () => dictionaries.delete(`${namespace}:${id.toLowerCase()}`)
    },
    addLanguage(definition) {
      catalog.set(definition.id.toLowerCase(), definition)
      return () => catalog.delete(definition.id.toLowerCase())
    },
    bind: namespace => (key, params) => {
      const text = lookup(namespace, key)
      return params ? text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match)) : text
    },
    getLocale: () => ({ active, locales: [...catalog.values()] }),
  }
}

const mount = component => new JSDOM(renderToStaticMarkup(component)).window.document

test('role names are product names in every interface language', () => {
  const off = installLocale(fakeLocale())
  try {
    assert.deepEqual(ROLE_IDS.map(roleName), ['Main', 'Router', 'Worker'])
    assert.equal(roleName('main'), 'Main')
    assert.equal(roleName({ id: 'router', label: '路由角色' }), 'Router')
    assert.equal(t('Main'), 'Main')
    assert.equal(t('Router'), 'Router')
    assert.equal(t('Worker'), 'Worker')
    assert.equal(t('Model'), '模型')
    const names = Object.values(ROLE_NAMES)
    for (const [language, dictionary] of Object.entries(DICTIONARY)) {
      for (const name of names) assert.equal(Object.hasOwn(dictionary, name), false, `${language}: ${name}`)
    }

    const sidebar = mount(h(RoleCards, { active: [
      { id: 'router', role: 'router', status: 'routing', title: 'Plan the export' },
      { id: 'worker-1', role: 'worker', status: 'running', title: 'Check the export' },
    ] }))
    assert.deepEqual([...sidebar.querySelectorAll('.bt-role-card-role')].map(node => node.textContent), ['Router', 'Worker'])

    const overview = mount(h(SettingsOverview, { overview: { roles: [
      { id: 'main', label: '主角色' },
      { id: 'router', label: '路由角色' },
      { id: 'worker', label: '执行角色' },
    ] } }))
    assert.equal(overview.querySelector('.bt-ov-section h3').textContent, '角色')
    assert.deepEqual([...overview.querySelectorAll('.bt-ov-bot-name')].map(node => node.textContent),
      ['Main', 'Router', 'Worker', '配置模型'])

  } finally {
    off()
  }
  assert.equal(NAMESPACE, 'ds-superagent')
})

test('the Chinese role conversation keeps its sender and recipient names', async context => {
  const brief = { id: 'router-one', role: 'router', workBriefId: 'brief-one', title: 'Prepare the report', status: 'routing' }
  const { click, document } = await mountProduct(context, { remotes: { locale: fakeLocale() }, responses: {
    'observe-list': () => ({ items: [brief] }),
    'observe-read': () => ({ ...brief, historyStatus: 'available', facts: [], events: [], generations: [], messages: [
      { id: 'brief-one', from: 'main', to: 'router', text: brief.title, time: 1 },
    ] }),
  } })
  await click(document.querySelector('[data-role-card="router"]'))
  const chat = document.querySelector('.bt-role-conversation')
  assert.equal(chat.querySelector('.bt-observation-role').textContent, 'Router')
  assert.equal(chat.querySelector('.bt-role-address').textContent, 'Main → Router')
  assert.equal(chat.querySelector('.bt-product-message').textContent, brief.title)
  assert.equal(chat.querySelector('.bt-observation-readonly').textContent, DICTIONARY.zh['Read-only'])
})
