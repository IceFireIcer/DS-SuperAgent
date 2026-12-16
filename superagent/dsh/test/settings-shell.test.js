import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { createElement as h, act } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { DICTIONARY, installLocale } from '../src/client/i18n.js'
import { installSettingsSections, SETTINGS_CHILDREN, SettingsShell } from '../src/client/settings-shell.js'
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, searchSettings, settingsTarget } from '../src/client/settings-navigation.js'
import { openSettingsPart } from '../../../app/scripts/packed-settings.mjs'

const readySections = () => Object.fromEntries(SETTINGS_SECTIONS.map(({ id }) => [id, {
  render: () => h('p', { 'data-section': id }, `Section ${id}`),
}]))

async function withShell(run) {
  const dom = new JSDOM('<button id="launcher">Settings</button><main id="root"></main>')
  const { window } = dom
  const { document } = window
  const restore = Object.fromEntries(['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
  window.matchMedia = () => ({ matches: true })
  window.HTMLElement.prototype.attachEvent = () => {}
  window.HTMLElement.prototype.detachEvent = () => {}
  const errors = []
  const root = createRoot(document.querySelector('#root'), { onCaughtError: error => errors.push(error) })
  const clickLabel = async (label, within = '[role=dialog]') => {
    const button = [...document.querySelectorAll(`${within} button`)].find(item => (item.getAttribute('aria-label') ?? item.textContent) === label)
    assert.ok(button, `Missing button: ${label}`)
    await act(async () => { button.focus(); button.click() })
    return button
  }
  const clickNav = async label => {
    const button = [...document.querySelectorAll('.bt-settings-nav .bt-settings-item')]
      .find(item => item.querySelector('.bt-settings-label')?.textContent === label)
    assert.ok(button, `Missing settings group: ${label}`)
    await act(async () => { button.focus(); button.click() })
    return button
  }
  const clickAnchor = async label => clickLabel(label, '.bt-settings-anchors')
  const keyDown = (element, key, init = {}) => act(async () =>
    element.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })))
  const search = value => act(async () => {
    const input = document.querySelector('.bt-set-palette .bt-set-search-input')
    assert.ok(input, 'settings search is open')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  try {
    await run({ document, window, errors, clickLabel, clickNav, clickAnchor, keyDown, search,
      render: props => act(async () => root.render(h(SettingsShell, { onClose: () => {}, ...props }))),
      resize: width => act(async () => { window.innerWidth = width; window.dispatchEvent(new window.Event('resize')) }),
    })
  } finally {
    await act(async () => root.unmount())
    for (const [key, descriptor] of Object.entries(restore)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    window.close()
  }
}

test('search matches the task in either language and prioritizes exact matches over group names', () => {
  const ids = SETTINGS_SECTIONS.map(section => section.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const [query, id] of [
    ['default_work-folder', 'general'], ['默认目录', 'general'], ['角色 模型', 'roles'], ['role model', 'roles'],
    ['工具授权', 'capabilities'], ['ＭＣＰ', 'capabilities'], ['reverse proxy', 'providers'], ['分类模型', 'auxiliary-models'],
    ['记忆检索', 'memory'], ['memory retrieval', 'memory'],
    ['项目', 'workspaces'], ['设备配对', 'execution'], ['飞书', 'connectors'], ['自动化', 'scheduled-tasks'],
    ['遗忘', 'memory'], ['操作授权', 'operation-policy'], ['预算', 'usage-budgets'], ['backup', 'status'],
  ]) assert.equal(searchSettings(query)[0]?.id, id, query)
  assert.deepEqual(searchSettings('  --__ '), [])
  assert.deepEqual(searchSettings('工具授权', entry => entry.id !== 'capabilities'), [])
  const only = id => entry => entry.id === id
  assert.equal(settingsTarget('browser', only('browser-plugin')).section.id, 'browser-plugin')
  assert.equal(settingsTarget('models', only('auxiliary-models')).section.id, 'auxiliary-models')
  assert.equal(settingsTarget('browser-resources', only('browser-plugin')), null)
  assert.equal(settingsTarget('providers', only('auxiliary-models')), null)
  assert.equal(settingsTarget('unknown'), null)
})

test('the Chinese rail and results use the translated path even for an English query', async () => {
  const dispose = installLocale({
    register: () => {}, getLocale: () => ({ active: 'zh' }), bind: () => key => DICTIONARY.zh[key] ?? key,
  })
  try {
    await withShell(async ({ document, render, keyDown, search }) => {
      await render({ sections: readySections() })
      for (const { id, label } of SETTINGS_GROUPS) {
        const button = document.querySelector(`[data-group="${id}"]`)
        assert.equal(button.textContent, DICTIONARY.zh[label], label)
      }
      await keyDown(document.activeElement, 'k', { ctrlKey: true })
      await search('tool permissions')
      const hit = document.querySelector('[role=option][aria-selected=true]')
      assert.equal(hit.textContent, `${DICTIONARY.zh['Skills and tools']} › ${DICTIONARY.zh['Capability library']}`)
      await keyDown(document.activeElement, 'Enter')
      assert.equal(document.activeElement.dataset.part, 'capabilities')
      assert.equal(document.activeElement.getAttribute('aria-label'), DICTIONARY.zh['Capability library'])
    })
  } finally { dispose() }
})

test('the overview links to available settings and advanced sections open on demand', async () => withShell(async ({ document, clickNav, clickAnchor, render }) => {
  await render({ sections: readySections() })
  const dialog = document.querySelector('.bt-superagent-settings')
  assert.equal(dialog.querySelector('h2').textContent, 'Overview')
  assert.deepEqual([...dialog.querySelectorAll('.bt-settings-nav .bt-settings-item')].map(node => node.title),
    ['Overview', 'General', 'Models and providers', 'Roles', 'Skills and tools', 'Workspaces', 'Remote environments',
      'Message channels', 'Automation', 'Memory and context', 'Permissions and privacy', 'Usage and budgets', 'Advanced settings'])
  assert.equal(dialog.querySelector('[aria-current=page] .bt-settings-label').textContent, 'Overview')
  assert.ok(dialog.querySelector('.bt-ov-page'))

  await clickNav('Models')
  assert.equal(dialog.querySelector('h2').textContent, 'Models and providers')
  assert.deepEqual([...dialog.querySelectorAll('.bt-anchor')].map(node => node.textContent), ['Providers', 'Auxiliary models'])
  assert.ok(dialog.querySelector('[data-section=providers]'))
  assert.equal(dialog.querySelector('[data-section=auxiliary-models]'), null)
  await clickAnchor('Auxiliary models')
  assert.equal(dialog.querySelector('.bt-anchor[aria-current=location]').textContent, 'Auxiliary models')
  const disclosure = dialog.querySelector('[data-part=auxiliary-models] .bt-set-disclosure')
  assert.equal(disclosure.getAttribute('aria-expanded'), 'true')
  const content = dialog.querySelector('[data-section=auxiliary-models]')
  assert.ok(content)
  await act(async () => disclosure.click())
  assert.equal(disclosure.getAttribute('aria-expanded'), 'false')
  assert.ok(content.closest('[hidden]'), 'an opened form stays mounted when collapsed')
  await clickAnchor('Auxiliary models')
  assert.equal(dialog.querySelector('[data-section=auxiliary-models]'), content)
  assert.equal(content.closest('[hidden]'), null)
}))

test('overview distinguishes saved, unset and unavailable folders and keeps saved values out of search', async () => withShell(async ({ document, render, clickLabel, clickNav, search, keyDown }) => {
  const sections = readySections()
  const roles = [{ id: 'worker', model: 'fixture/saved-model' }]
  const show = defaultDirectory => render({ sections, overview: { roles, defaultDirectory, modelCount: 1 } })
  await show(null)
  const folder = () => document.querySelector('.bt-ov-tile .bt-ov-value').textContent
  assert.equal(folder(), 'No folder')
  await show({ unavailable: true, root: '/fixture/offline' })
  assert.equal(folder(), 'Unavailable work directory')
  assert.doesNotMatch(document.body.textContent, /offline/u)
  await show({ root: '/fixture/selected' })
  assert.equal(folder(), '/fixture/selected')
  await clickLabel('Search', '.bt-settings-rail')
  for (const value of ['/fixture/selected', 'fixture/saved-model']) {
    await search(value)
    assert.equal(document.querySelector('[role=option]'), null)
  }
  await keyDown(document.activeElement, 'Escape')
  await clickNav('Roles')
  const details = document.querySelector('.bt-set-effective details')
  assert.equal(details.open, false)
  assert.equal(details.querySelector('dd').textContent, roles[0].model)
  assert.match(document.querySelector('.bt-set-effective').textContent, /next turn.*provider default/u)
}))

test('deep links select their group and part', async () => withShell(async ({ document, render }) => {
  await render({ initialPage: 'roles', sections: readySections() })
  const dialog = document.querySelector('.bt-superagent-settings')
  assert.equal(dialog.querySelector('h2').textContent, 'Roles')
  assert.equal(dialog.querySelector('[aria-current=page] .bt-settings-label').textContent, 'Roles')
  assert.equal(dialog.querySelector('.bt-anchor[aria-current=location]').textContent, 'Roles')
  assert.match(dialog.querySelector('[data-part=roles]').textContent, /Section roles/u)
  assert.ok(dialog.querySelector('[data-part=presets]'))
  assert.equal(dialog.querySelector('[data-part=memory]'), null)
}))

test('packed checks reach visible settings sections through the rail and compact chooser', async () => withShell(async ({ document, window, render, resize }) => {
  // JSDOM has no layout. Model visibility while keeping the real SettingsShell click handlers.
  window.HTMLElement.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [{}] }
  await render({ sections: readySections() })
  const clicks = []
  document.addEventListener('click', event => clicks.push(event.target))
  const visit = async part => {
    let attempts = 0
    const selector = await openSettingsPart(async expression => {
      assert.ok(++attempts <= 6, `Navigation stalled at ${part}`)
      let result
      await act(async () => { result = runInNewContext(expression, { document }) })
      return result
    }, part, `[data-section="${part}"]`)
    assert.equal(document.querySelector(selector).closest('[hidden]'), null)
  }
  for (const part of ['memory', 'presets', 'preparations', 'supervision', 'feedback', 'about']) await visit(part)
  await resize(580)
  for (const part of ['status', 'usage-overview', 'appearance']) await visit(part)
  assert.ok(clicks.some(button => button.matches('.bt-settings-chooser')))
  assert.equal(document.querySelector('.bt-settings-nav').hidden, true)
  await act(async () => document.querySelector('[data-part="appearance"] .bt-set-disclosure').click())
  assert.ok(document.querySelector('[data-section="appearance"]').closest('[hidden]'))
  await visit('appearance')
}))

test('search is a command palette and opens a group part directly', async () => withShell(async ({ document, clickLabel, keyDown, render, search }) => {
  await render({ sections: readySections() })
  const dialog = document.querySelector('.bt-superagent-settings')
  await clickLabel('Search', '.bt-settings-rail')
  await search('OAuth')
  assert.ok(document.querySelector('.bt-set-palette'))
  const hit = [...document.querySelectorAll('.bt-set-search-hit')]
    .find(item => /Connectors|连接器/u.test(item.textContent))
  assert.ok(hit, 'connector search result is present')
  await act(async () => hit.click())
  assert.equal(dialog.querySelector('h2').textContent, 'Message channels')
  assert.equal(dialog.querySelector('.bt-anchor[aria-current=location]').textContent, 'Connectors')
  assert.equal(document.activeElement, dialog.querySelector('[data-part=connectors]'))
  assert.equal(document.querySelector('.bt-set-palette'), null)

  await keyDown(dialog, 'k', { ctrlKey: true })
  assert.ok(document.activeElement.matches('.bt-set-search-input'))
  await search('nothing matches this')
  assert.equal(document.querySelector('.bt-set-search-empty').textContent, 'No matching settings')
  await clickLabel('Clear search', '.bt-set-palette')
  assert.equal(document.activeElement.value, '')
  await keyDown(dialog, 'Escape')
  assert.equal(document.querySelector('.bt-set-palette'), null)
  assert.equal(document.activeElement, dialog.querySelector('[data-part=connectors]'))
  assert.ok(dialog.isConnected, 'Escape closes search before Settings')
}))

test('search keeps focus inside the palette, ignores IME confirmation and opens an advanced result', async () => withShell(async ({ document, clickLabel, keyDown, render, search }) => {
  await render({ sections: readySections() })
  const trigger = await clickLabel('Search', '.bt-settings-rail')
  const input = document.querySelector('[role=combobox]')
  const close = document.querySelector('.bt-set-palette [aria-label="Close search"]')
  await keyDown(input, 'Tab', { shiftKey: true })
  assert.equal(document.activeElement, close)
  await keyDown(close, 'Tab')
  assert.equal(document.activeElement, input)
  await search('models')
  const results = document.getElementById(input.getAttribute('aria-controls'))
  const options = results.querySelectorAll('[role=option]')
  assert.ok(options.length > 1)
  const active = () => document.getElementById(input.getAttribute('aria-activedescendant'))
  assert.equal(active(), options[0])
  await keyDown(input, 'ArrowUp')
  assert.equal(active(), options[options.length - 1])
  await keyDown(input, 'ArrowDown')
  assert.equal(active(), options[0])
  await keyDown(input, 'Escape', { isComposing: true })
  await keyDown(input, 'Enter', { isComposing: true })
  assert.equal(document.activeElement, input)
  await keyDown(input, 'Escape')
  assert.equal(document.activeElement, trigger)
  await keyDown(trigger, 'k', { ctrlKey: true })
  await search('摘要模型')
  await keyDown(document.activeElement, 'Enter')
  assert.equal(document.activeElement.dataset.part, 'auxiliary-models')
  assert.equal(document.activeElement.querySelector('.bt-set-disclosure').getAttribute('aria-expanded'), 'true')
  assert.ok(document.activeElement.querySelector('[data-section=auxiliary-models]'))
}))

test('rail and anchor keys move focus and the narrow chooser returns it on Escape or resize', async () => withShell(async ({ document, keyDown, render, resize }) => {
  await render({ sections: readySections(), initialPage: 'providers' })
  const models = document.querySelector('[data-group=models]')
  assert.equal(document.activeElement, models)
  await keyDown(models, 'ArrowDown')
  assert.equal(document.activeElement.dataset.group, 'roles')
  assert.equal(models.getAttribute('aria-current'), 'page')
  await keyDown(document.activeElement, 'Home')
  assert.equal(document.activeElement.dataset.group, 'overview')
  await keyDown(document.activeElement, 'ArrowUp')
  assert.equal(document.activeElement.dataset.group, 'advanced')
  const anchors = document.querySelectorAll('.bt-anchor')
  anchors[0].focus()
  await keyDown(anchors[0], 'ArrowRight')
  assert.equal(document.activeElement, anchors[1])
  await keyDown(anchors[1], 'ArrowLeft')
  assert.equal(document.activeElement, anchors[0])
  models.focus()
  await resize(360)
  const chooser = document.querySelector('.bt-settings-chooser')
  assert.equal(document.activeElement, chooser)
  await keyDown(chooser, 'ArrowDown')
  assert.equal(document.activeElement, models)
  assert.equal(chooser.getAttribute('aria-expanded'), 'true')
  await keyDown(models, 'Escape')
  assert.equal(document.activeElement, chooser)
  assert.equal(chooser.getAttribute('aria-expanded'), 'false')
  await resize(960)
  assert.equal(document.activeElement, models)
}))

test('a failing part reports its own state without taking down the group', async () => withShell(async ({ document, clickAnchor, render }) => {
  await render({ initialPage: 'browser-resources', sections: {
    ...readySections(),
    'browser-resources': { status: 'error' },
  } })
  const dialog = document.querySelector('.bt-superagent-settings')
  assert.equal(dialog.querySelector('[role=alert]').textContent, 'Could not load this setting.')
  await clickAnchor('Browser plugin')
  assert.equal(dialog.querySelector('.bt-anchor[aria-current=location]').textContent, 'Browser plugin')
  assert.match(dialog.querySelector('[data-part=browser-plugin]').textContent, /Section browser-plugin/u)
}))

test('compact settings use the chooser and keep focus on it after a group change', async () => withShell(async ({ document, clickLabel, clickNav, render, resize }) => {
  await resize(508)
  let closes = 0
  await render({ onClose: () => { closes++ }, sections: readySections() })
  const chooser = () => document.querySelector('[aria-label="Choose a page"]')
  assert.equal(chooser()?.getAttribute('aria-expanded'), 'false')
  assert.equal(document.querySelector('.bt-settings-nav').hidden, true)
  await act(async () => chooser().click())
  assert.equal(document.querySelector('.bt-settings-nav').hidden, false)
  await clickNav('Usage and budgets')
  assert.equal(document.querySelector('.bt-superagent-settings h2').textContent, 'Usage and budgets')
  assert.equal(chooser().getAttribute('aria-expanded'), 'false')
  assert.equal(document.activeElement, chooser())
  await clickLabel('Close settings')
  assert.equal(closes, 1)
}))

test('leaving Roles preserves or discards an edited role draft', async () => withShell(async ({ document, clickLabel, clickNav, render }) => {
  let discarded = 0
  await render({ initialPage: 'roles', sections: readySections(),
    roleDraft: { dirty: true, saving: () => false, discard: () => { discarded++ } } })
  await clickNav('General')
  assert.ok(document.querySelector('[role=alertdialog]'))
  await clickLabel('Keep editing')
  assert.equal(document.querySelector('.bt-superagent-settings h2').textContent, 'Roles')
  assert.equal(discarded, 0)
  await clickNav('General')
  await clickLabel('Discard changes')
  assert.equal(discarded, 1)
  assert.equal(document.querySelector('.bt-superagent-settings h2').textContent, 'General')
}))

test('opening a preset from search protects pending role changes and restores the result on cancel', async () => withShell(async ({ document, render, clickLabel, search, keyDown }) => {
  const roleDraft = { dirty: true, saving: () => false, discard: () => { roleDraft.dirty = false } }
  await render({ sections: readySections(), initialPage: 'roles', roleDraft })
  await clickLabel('Search', '.bt-settings-rail')
  await search('role preset')
  const hit = document.querySelector('[role=option][aria-selected=true]')
  await act(async () => { hit.focus(); hit.click() })
  assert.equal(document.activeElement.textContent, 'Keep editing')
  assert.equal(document.querySelector('[data-section=presets]'), null)
  await keyDown(document.activeElement, 'Escape')
  assert.equal(document.activeElement, hit)
  assert.equal(document.querySelector('[role=combobox]').value, 'role preset')
  await act(async () => hit.click())
  await clickLabel('Discard changes', '[role=alertdialog]')
  assert.equal(roleDraft.dirty, false)
  assert.equal(document.activeElement.dataset.part, 'presets')
  assert.equal(document.querySelector('[data-section=presets]').closest('[hidden]'), null)
}))

test('unavailable destinations are absent from the rail, overview, search and deep links', async () => withShell(async ({ document, render, clickLabel, search }) => {
  let calls = 0
  const unavailable = { status: 'unavailable', render: () => { calls++ } }
  const sections = { providers: unavailable, roles: unavailable, capabilities: unavailable, general: { readOnly: true, render: unavailable.render } }
  await render({ sections, initialPage: 'providers', overview: { needsModel: true, roles: [{ id: 'main', model: 'unavailable-model' }] } })
  assert.equal(document.querySelector('.bt-settings-head h2').textContent, 'Overview')
  assert.equal(document.querySelector('.bt-settings-scroll [role=status]').textContent, 'This setting is unavailable here.')
  assert.equal(document.querySelector('[data-group=models], [data-group=roles], [data-group=tools], [data-group=general]'), null)
  assert.equal(document.querySelector('.bt-ov-tiles, .bt-ov-attention, .bt-ov-roles'), null)
  assert.doesNotMatch(document.body.textContent, /unavailable-model/u)
  await clickLabel('Search', '.bt-settings-rail')
  await search('tool permissions')
  assert.equal(document.querySelector('[role=option]'), null)
  assert.equal(calls, 0)
}))

test('revoking access during a visit removes the form, its summary and the active search result', async () => withShell(async ({ document, render, clickLabel, search, keyDown }) => {
  const overview = { defaultDirectory: { root: '/fixture/private-folder' }, roles: [{ id: 'main', model: 'private-model' }] }
  const general = { render: () => h('button', null, 'Change folder'), renderReadOnly: () => h('p', null, 'Shared folder summary') }
  const sections = { general, roles: { render: () => h('button', null, 'Change model') } }
  await render({ sections, initialPage: 'roles', overview })
  await clickLabel('Change model')
  await render({ sections, initialPage: 'roles', overview, readOnly: true })
  assert.equal(document.activeElement.dataset.group, 'overview')
  assert.equal(document.querySelector('[data-part=roles]'), null)
  assert.doesNotMatch(document.body.textContent, /private-folder|private-model|Change folder/u)
  assert.equal(document.querySelector('.bt-settings-head .bt-ps-chip').textContent, 'Read-only')
  await clickLabel('Search', '.bt-settings-rail')
  await search('default folder')
  const input = document.querySelector('[role=combobox]')
  assert.ok(input.hasAttribute('aria-activedescendant'))
  await render({ sections: {}, overview, readOnly: true })
  assert.equal(input.hasAttribute('aria-activedescendant'), false)
  assert.equal(input.getAttribute('aria-expanded'), 'false')
  await keyDown(input, 'Enter')
  assert.equal(document.activeElement, input)
  await keyDown(input, 'Escape')
  assert.equal(document.activeElement, document.querySelector('.bt-set-search'))
}))

test('losing access during draft confirmation cancels navigation and restores search focus', async () => withShell(async ({ document, render, clickLabel, search, keyDown }) => {
  let discarded = 0
  const roleDraft = { dirty: true, saving: () => false, discard: () => { discarded++ } }
  const all = readySections()
  const sections = { general: all.general, roles: all.roles }
  await render({ sections, initialPage: 'roles', roleDraft })
  await clickLabel('Search', '.bt-settings-rail')
  await search('default folder')
  const input = document.querySelector('[role=combobox]')
  await keyDown(input, 'Enter')
  assert.equal(document.activeElement.textContent, 'Keep editing')
  await render({ sections: { roles: all.roles }, roleDraft })
  assert.equal(document.querySelector('[role=alertdialog]'), null)
  assert.equal(document.activeElement, input)
  assert.equal(input.hasAttribute('aria-activedescendant'), false)
  assert.equal(document.querySelector('[data-group=roles]').getAttribute('aria-current'), 'page')
  assert.equal(discarded, 0)
}))

test('the public section slot renders only the authorized read-only view', async () => withShell(async ({ document, render, clickNav }) => {
  const registered = new Map()
  const slots = {
    inject: (name, install) => {
      assert.deepEqual(SETTINGS_CHILDREN[name], { kind: 'list', scope: 'root' })
      return install()
    },
    register: ({ name, id }, Section) => {
      assert.equal(name, 'settings.section')
      registered.set(id, Section)
      return () => registered.delete(id)
    },
  }
  const dispose = installSettingsSections(slots)
  assert.ok(registered.has('superagent-providers'))
  assert.ok(registered.has('superagent-appearance'))
  const renderSlot = (name, props, { only }) => {
    assert.equal(name, 'settings.section')
    return h('div', { 'data-slot': name }, h('div', { 'data-slot-item': '' }, h(registered.get(only), props)))
  }
  let edits = 0
  const general = { render: () => { edits++; return h('button', null, 'Edit folder') },
    renderReadOnly: () => h('p', null, 'Shared folder summary') }
  const overview = { defaultDirectory: { root: '/fixture/private-folder' } }
  await render({ sections: { general: { ...general, readOnly: true } }, renderSlot, overview })
  assert.doesNotMatch(document.body.textContent, /private-folder/u)
  await clickNav('General')
  const pane = document.querySelector('[data-part=general]')
  assert.match(pane.textContent, /Read-only.*Shared folder summary/u)
  assert.equal(pane.querySelector('button, .bt-ps-description'), null)
  await render({ sections: { general }, renderSlot, readOnly: true, overview })
  assert.equal(pane.textContent, 'Shared folder summary')
  assert.equal(edits, 0)
  dispose()
  assert.equal(registered.size, 0)
}))

test('a directory dialog opened from a settings section owns its keyboard shortcuts', async () => withShell(async ({ document, render, keyDown }) => {
  let closed = false
  const picker = createPortal(h('div', { role: 'dialog', 'aria-label': 'Choose a folder', 'aria-modal': true },
    h('button', null, 'Cancel'), h('button', null, 'Open')), document.body)
  await render({ initialPage: 'general', onClose: () => { closed = true }, sections: { general: { render: () => picker } } })
  const [cancel, open] = document.querySelectorAll('[role=dialog][aria-label="Choose a folder"] button')
  open.focus()
  await keyDown(open, 'Tab')
  assert.equal(document.activeElement, cancel)
  await keyDown(cancel, 'k', { ctrlKey: true })
  assert.equal(document.querySelector('.bt-set-palette'), null)
  await keyDown(cancel, 'Escape')
  assert.equal(closed, false)
  await keyDown(document.querySelector('.bt-settings-close'), 'Escape')
  assert.equal(closed, true)
}))

test('browser primitives register one dynamic module for the root and /client spellings', async () => withShell(({ window }) => {
  const require = createRequire(import.meta.url)
  const id = '@deepseek-ai/dsh-client-ui-primitives'
  const registrations = []
  window.__ModuleLoader__ = { load: entry => registrations.push(entry) }
  require(id)
  const entries = () => registrations.filter(entry => entry.id === id && !entry.chunk)
  assert.equal(entries().length, 1)
  assert.equal(typeof entries()[0].factory, 'function')
  require(`${id}/client`)
  assert.equal(entries().length, 1)
}))
