import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { createElement as h, act } from 'react'
import { createPortal } from 'react-dom'
import { DICTIONARY, installLocale } from '../src/client/i18n.js'
import { MenuSelect } from '../src/client/menu-select.js'
import { useSettingsDraft, useSettingsEdit, useSettingsForm } from '../src/client/settings-edits.js'
import { FeedbackSettings } from '../src/client/settings-feedback.js'
import { installSettingsSections, SETTINGS_CHILDREN, SettingsShell } from '../src/client/settings-shell.js'
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, searchSettings, settingsTarget } from '../src/client/settings-navigation.js'
import { openSettingsPart } from '../../../app/scripts/packed-settings.mjs'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'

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
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('#root'), { onCaughtError: error => errors.push(error) })
  const clickLabel = async (label, within = '.bt-superagent-settings') => {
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
  const fill = (input, value) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const search = value => fill(document.querySelector('.bt-set-palette .bt-set-search-input'), value)
  try {
    await run({ document, window, errors, clickLabel, clickNav, clickAnchor, keyDown, search, fill,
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

test('all destinations resolve and rank first by ID and by their English and Chinese titles', () => {
  const groups = {
    account: ['overview', 'general', 'appearance'], models: ['providers', 'auxiliary-models'], roles: ['roles', 'presets'],
    tools: ['capabilities', 'extensions', 'built-in-plugins', 'browser-resources', 'browser-plugin', 'computer'],
    workspaces: ['workspaces', 'execution', 'remote-clients'], connect: ['connectors', 'im', 'phone'],
    work: ['calendar', 'scheduled-tasks', 'execution-pauses', 'source-classification', 'preparations', 'supervision'],
    memory: ['memory'], privacy: ['operation-policy', 'chat-secrets', 'credential-resources'],
    usage: ['usage-overview', 'usage-budgets'], advanced: ['status', 'feedback', 'about'],
  }
  assert.deepEqual(SETTINGS_GROUPS.map(group => group.id), Object.keys(groups))
  assert.deepEqual(SETTINGS_SECTIONS.map(section => section.id), Object.values(groups).flat())
  for (const [group, ids] of Object.entries(groups)) {
    for (const id of ids) {
      const target = settingsTarget(id)
      assert.equal(target.group.id, group)
      assert.equal(target.section.id, id)
      const { label } = target.section
      for (const query of [id, label, DICTIONARY.zh[label], DICTIONARY['zh-TW'][label]]) {
        assert.ok(query, `Missing translation for ${label}`)
        assert.equal(searchSettings(query)[0]?.id, id, query)
      }
    }
  }
})

test('legacy group and tab links keep their original landing pages and permitted fallbacks', () => {
  for (const [link, id] of Object.entries({ models: 'providers', tools: 'capabilities', remote: 'execution',
    connect: 'connectors', work: 'calendar', privacy: 'operation-policy', usage: 'usage-overview', advanced: 'status',
    browser: 'browser-resources', schedules: 'calendar', secrets: 'chat-secrets' })) {
    assert.equal(settingsTarget(link).section.id, id, link)
    assert.equal(searchSettings(link)[0]?.id, id, link)
  }
  const only = id => entry => entry.id === id
  assert.equal(settingsTarget('remote', only('remote-clients')).section.id, 'remote-clients')
  assert.equal(searchSettings('remote', only('remote-clients'))[0]?.id, 'remote-clients')
  assert.equal(settingsTarget('remote', only('workspaces')), null)
  assert.equal(settingsTarget('schedules', only('scheduled-tasks')).section.id, 'scheduled-tasks')
  assert.equal(settingsTarget('secrets', only('credential-resources')).section.id, 'credential-resources')
  assert.equal(settingsTarget('chat-secrets', only('credential-resources')), null)
})

test('search matches the task in either language and prioritizes exact matches over group names', () => {
  const ids = SETTINGS_SECTIONS.map(section => section.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const [query, id] of [
    ['default_work-folder', 'general'], ['默认目录', 'general'], ['角色 模型', 'roles'], ['role model', 'roles'],
    ['工具授权', 'capabilities'], ['ＭＣＰ', 'capabilities'], ['reverse proxy', 'providers'], ['分类模型', 'auxiliary-models'],
    ['记忆检索', 'memory'], ['memory retrieval', 'memory'],
    ['项目', 'workspaces'], ['设备配对', 'execution'], ['飞书', 'connectors'], ['自动化', 'scheduled-tasks'],
    ['遗忘', 'memory'], ['操作授权', 'operation-policy'], ['预算', 'usage-budgets'], ['backup', 'status'],
    ['Reset app', 'status'], ['重置应用并清除数据', 'status'], ['重設應用程式', 'status'],
    ['設定', 'overview'], ['預設工作目錄', 'general'], ['工具授權', 'capabilities'], ['裝置配對', 'execution'],
    ['進階設定', 'status'], ['遠端用戶端', 'remote-clients'], ['瀏覽器擴充功能', 'browser-plugin'],
    ['模型與 API 金鑰', 'providers'], ['模型与 API Key', 'providers'], ['自動化任務', 'scheduled-tasks'],
    ['打开角色设置', 'roles'], ['選擇模型', 'roles'], ['Choose a model', 'roles'], ['連接 Host', 'remote-clients'],
    ['配置模型', 'providers'], ['開啟模型設定', 'providers'], ['Open Models settings', 'providers'],
    ['ChatGPT Plan', 'providers'], ['SpaceXSI', 'providers'], ['模型与供应商', 'providers'], ['连接与消息', 'connectors'],
    ['Notion', 'connectors'], ['高德地图', 'connectors'], ['Telegram', 'im'], ['飞书 IM', 'im'], ['企业微信', 'im'],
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

test('targeted queries rank the authorized control without changing its section ID', () => {
  for (const [query, section, control] of [
    ['邮箱', 'connectors', 'mailbox'], ['信箱', 'connectors', 'mailbox'], ['mailbox', 'connectors', 'mailbox'],
    ['动画', 'appearance', 'animation'], ['動效', 'appearance', 'animation'], ['Animation', 'appearance', 'animation'],
    ['Worker 模型', 'roles', 'worker-model'], ['worker_model', 'roles', 'worker-model'], ['Worker', 'roles', 'worker-model'],
    ['Claude Code', 'roles', 'engine-claude-code'], ['codex', 'roles', 'engine-codex'], ['引擎状态', 'roles', 'agent-engines'],
    ['Code Mode', 'roles', 'code-mode'], ['代码模式', 'roles', 'code-mode'],
  ]) {
    const found = searchSettings(query)
    assert.equal(found[0]?.id, section, query)
    assert.equal(found[0]?.control, control, query)
    assert.equal(found.filter(hit => hit.id === section).length, 1, query)
    assert.ok(searchSettings(query, entry => entry.id !== section).every(hit => hit.id !== section))
  }
})

test('search edits live display preferences while keeping the source page and its draft', async context => {
  let theme = { preference: 'system', fontSizes: { text: 14 } }
  const { click, document, emit, fill, findButton, key, window } = await mountProduct(context, {
    remotes: { theme: {
      overrideTokens: () => () => {},
      getTheme: () => theme,
      setTheme: preference => { theme = { ...theme, preference } },
      setFontSize: (role, size) => { theme = { ...theme, fontSizes: { [role]: size } } },
    } },
  })
  await click(findButton('Settings'))
  const dialog = document.querySelector('.bt-superagent-settings')
  await click(dialog.querySelector('[data-group=roles]'))
  const draft = dialog.querySelector('[aria-label="Main instructions"]')
  await click(draft.closest('details').querySelector('summary'))
  await fill(draft, 'Keep my instructions')
  const input = dialog.querySelector('.bt-set-search-input')
  await click(input)
  const search = dialog.querySelector('.bt-set-palette')
  await fill(input, '动画')
  await click(findButton('Quiet', search))
  assert.equal(input.value, '动画')
  assert.equal(document.body.dataset.btMotion, 'quiet')
  assert.equal(JSON.parse(window.localStorage.getItem('ds-superagent:appearance')).motion, 'quiet')
  await fill(input, '深色')
  await click(findButton('Dark mode', search))
  assert.equal(theme.preference, 'dark')
  assert.equal(findButton('Dark mode', search).getAttribute('aria-pressed'), 'true')
  theme = { ...theme, preference: 'light' }
  await emit('theme/change')
  assert.equal(findButton('Light mode', search).getAttribute('aria-pressed'), 'true')
  await fill(input, '字号')
  await fill(search.querySelector('input[type=range]'), '16')
  assert.equal(theme.fontSizes.text, 16)
  await fill(input, 'API key')
  assert.equal(search.querySelector('input[type=range], [data-choice]'), null)
  await key(input, 'Escape')
  assert.equal(draft.value, 'Keep my instructions')
  assert.ok(draft.isConnected)
  await click(input)
  await fill(input, 'font size')
  await key(input, 'Enter')
  assert.ok(document.querySelector('[role=alertdialog]'))
  await click(findButton('Discard changes'))
  assert.equal(document.activeElement.type, 'range')
  assert.equal(document.activeElement.value, '16')
  assert.equal(findButton('Quiet', dialog).getAttribute('aria-pressed'), 'true')
})

test('display search reads back failed writes, retries and follows later host and storage changes', async context => {
  let theme = { preference: 'system', fontSizes: { text: 14 } }
  let failed = true
  const calls = []
  let release
  const { act, click, document, emit, fill, findButton, window } = await mountProduct(context, {
    remotes: { theme: {
      getTheme: () => theme,
      setTheme(preference) {
        calls.push(preference)
        if (failed) throw new Error('Host preference failed')
        if (release === null) return new Promise(resolve => { release = () => { theme = { ...theme, preference }; resolve() } })
        theme = { ...theme, preference }
      },
    } },
  })
  await click(findButton('Settings'))
  const input = document.querySelector('.bt-set-search-input')
  await click(input)
  const palette = document.querySelector('.bt-set-palette')
  await fill(input, 'dark')
  await click(findButton('Dark mode', palette))
  assert.equal(findButton('Follow system', palette).getAttribute('aria-pressed'), 'true')
  assert.match(palette.querySelector('[role=alert]').textContent, /Could not save Color mode/u)
  failed = false
  await click(findButton('Retry', palette))
  assert.equal(findButton('Dark mode', palette).getAttribute('aria-pressed'), 'true')
  assert.equal(palette.querySelector('[role=alert]'), null)
  release = null
  await click(findButton('Light mode', palette))
  await click(findButton('Follow system', palette))
  assert.equal(findButton('Follow system', palette).getAttribute('aria-pressed'), 'true')
  await act(async () => release())
  assert.equal(theme.preference, 'system')
  assert.deepEqual(calls, ['dark', 'dark', 'light', 'system'])
  theme = { ...theme, preference: 'light' }
  await emit('theme/change')
  assert.equal(findButton('Light mode', palette).getAttribute('aria-pressed'), 'true')
  await fill(input, '动画')
  await click(findButton('Quiet', palette))
  await act(async () => {
    window.localStorage.setItem('ds-superagent:appearance', JSON.stringify({ motion: 'lively' }))
    window.dispatchEvent(new window.StorageEvent('storage', { key: 'ds-superagent:appearance' }))
  })
  assert.equal(findButton('Lively', palette).getAttribute('aria-pressed'), 'true')
  const original = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = () => { throw new Error('Storage write failed') }
  try {
    await click(findButton('Normal', palette))
    assert.equal(findButton('Lively', palette).getAttribute('aria-pressed'), 'true')
    assert.match(palette.querySelector('[role=alert]').textContent, /Could not save Animation/u)
  } finally { window.Storage.prototype.setItem = original }
  await click(findButton('Retry', palette))
  assert.equal(JSON.parse(window.localStorage.getItem('ds-superagent:appearance')).motion, 'normal')
  await fill(input, 'font size')
  assert.equal(palette.querySelector('input[type=range]'), null)
  assert.match(palette.textContent, /This setting is unavailable here/u)
})

test('a display review merges edits, excludes unchecked items and retries only failed writes', async context => {
  let theme = { preference: 'system', fontSizes: { text: 14 } }
  const calls = []
  let failed = true
  const { act, click, document, fill, findButton } = await mountProduct(context, { remotes: { theme: {
    getTheme: () => theme,
    setTheme(preference) {
      calls.push(preference)
      if (failed) throw new Error('Cannot save mode')
      theme = { ...theme, preference }
    },
    setFontSize(role, size) { calls.push(size); theme = { ...theme, fontSizes: { [role]: size } } },
  } } })
  await click(findButton('Settings'))
  const input = document.querySelector('.bt-set-search-input')
  await click(input)
  const palette = document.querySelector('.bt-set-palette')
  await fill(input, 'dark mode')
  await click(findButton('Edit together', palette))
  await click(findButton('Light mode', palette))
  await click(findButton('Dark mode', palette))
  const rows = () => palette.querySelectorAll('[data-preference]')
  assert.equal(rows().length, 1)
  assert.match(rows()[0].textContent, /Follow system/u)
  assert.match(rows()[0].textContent, /Host theme/u)
  await fill(input, 'animation')
  await click(findButton('Quiet', palette))
  await click(findButton('Normal', palette))
  assert.equal(rows().length, 1)
  await click(findButton('Quiet', palette))
  await fill(input, 'font size')
  await fill(palette.querySelector('input[type=range]'), '16')
  await click(rows()[2].querySelector('input[type=checkbox]'))
  assert.equal(rows().length, 3)
  assert.equal(document.body.dataset.btMotion, 'normal')
  assert.deepEqual(calls, [])
  const apply = findButton('Apply selected', palette)
  await act(async () => { apply.click(); apply.click() })
  assert.equal(document.body.dataset.btMotion, 'quiet')
  assert.deepEqual(calls, ['dark'])
  assert.match(rows()[0].textContent, /Failed/u)
  assert.match(rows()[1].textContent, /Saved/u)
  assert.match(rows()[2].textContent, /Not selected/u)
  failed = false
  await click(findButton('Retry failed', palette))
  assert.deepEqual(calls, ['dark', 'dark'])
  assert.equal(theme.preference, 'dark')
  await click(findButton('Done', palette))
  assert.equal(rows().length, 0)
  await click(findButton('Edit together', palette))
  await fill(palette.querySelector('input[type=range]'), '18')
  theme = { ...theme, fontSizes: { text: 15 } }
  await click(findButton('Apply selected', palette))
  assert.equal(theme.fontSizes.text, 15)
  assert.match(rows()[0].textContent, /Conflict/u)
  await click(findButton('Discard changes', palette))
  assert.equal(rows().length, 0)
})

test('undo only restores successful display writes within this visit and protects newer edits', async context => {
  let theme = { preference: 'system', fontSizes: { text: 14 } }
  const calls = []
  const { act, click, document, fill, findButton, key, window } = await mountProduct(context, { remotes: { theme: {
    getTheme: () => theme,
    setTheme(preference) { calls.push(preference); theme = { ...theme, preference } },
    setFontSize(role, size) { calls.push(size); throw new Error('Unavailable') },
  } } })
  await click(findButton('Settings'))
  const input = document.querySelector('.bt-set-search-input')
  await click(input)
  const palette = document.querySelector('.bt-set-palette')
  await fill(input, 'dark')
  await click(findButton('Edit together', palette))
  await click(findButton('Dark mode', palette))
  await fill(input, 'motion')
  await click(findButton('Quiet', palette))
  await fill(input, 'font')
  await fill(palette.querySelector('input[type=range]'), '16')
  await act(async () => findButton('Apply selected', palette).click())
  assert.equal(theme.preference, 'dark')
  assert.equal(document.body.dataset.btMotion, 'quiet')
  theme = { ...theme, preference: 'light' }
  const undo = findButton('Undo', palette)
  await act(async () => { undo.click(); undo.click() })
  assert.equal(theme.preference, 'light')
  assert.deepEqual(calls, ['dark', 16])
  assert.equal(document.body.dataset.btMotion, 'normal')
  assert.equal(findButton('Undo', palette), undefined)
  assert.match(palette.textContent, /Color mode changed elsewhere/u)
  await fill(input, 'motion')
  await click(findButton('Lively', palette))
  const original = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = () => { throw new Error('Cannot undo') }
  try { await click(findButton('Undo', palette)) } finally { window.Storage.prototype.setItem = original }
  assert.equal(document.body.dataset.btMotion, 'lively')
  await click(findButton('Retry undo', palette))
  assert.equal(document.body.dataset.btMotion, 'normal')
  assert.ok(document.activeElement === input, 'undo returns focus to search')
  await key(document.activeElement, 'Escape')
  assert.equal(document.querySelector('.bt-set-palette'), null)
  await click(input)
  await fill(input, 'motion')
  await click(findButton('Quiet', palette))
  await key(input, 'Escape')
  await key(document.querySelector('.bt-superagent-settings'), 'Escape')
  await click(findButton('Settings'))
  const nextSearch = document.querySelector('.bt-set-search-input')
  await click(nextSearch)
  await fill(nextSearch, 'motion')
  assert.equal(findButton('Undo', document.querySelector('.bt-set-palette')), undefined)
  assert.equal(findButton('Quiet').getAttribute('aria-pressed'), 'true')
})

test('a model proposal requires a saved source and turns only valid display suggestions into editable changes', async context => {
  let theme = { preference: 'system', fontSizes: { text: 14 } }
  const { click, document, fill, findButton, requests, window } = await mountProduct(context, {
    remotes: { theme: {
      getTheme: () => theme,
      setTheme(preference) { theme = { ...theme, preference } },
      setFontSize(role, size) { theme = { ...theme, fontSizes: { [role]: size } } },
    } },
    responses: { 'appearance-propose': () => ({ suggestions: [
      { key: 'motion', value: 'quiet' }, { key: 'colorMode', value: 'dark' }, { key: 'fontSize', value: 32 },
      { key: 'permissions', value: true }, { key: 'other', value: 'Injected content' },
    ], issues: ['sensitive', 'ambiguous'] }) },
  })
  await click(findButton('Settings'))
  const input = document.querySelector('.bt-set-search-input')
  await click(input)
  await fill(input, 'motion')
  const palette = document.querySelector('.bt-set-palette')
  await click(findButton('Suggest changes', palette))
  const instruction = palette.querySelector('textarea')
  assert.equal(instruction.maxLength, 500)
  await fill(instruction, '切深色，use quiet motion')
  const proposals = () => requests.filter(row => row.endpoint === 'appearance-propose')
  assert.equal(proposals().length, 0)
  assert.equal(findButton('Review and continue', palette).disabled, true)
  const consent = palette.querySelector('input[type=checkbox]')
  assert.match(consent.closest('label').textContent, /deepseek-official.*chat/u)
  await click(consent)
  await click(findButton('Review and continue', palette))
  await click(findButton('Confirm and generate', palette))
  assert.equal(proposals().length, 1)
  const payload = proposals()[0].payload
  assert.deepEqual(payload, { instanceId: 'fixture', requestId: payload.requestId, instruction: '切深色，use quiet motion',
    provider: 'deepseek-official', model: 'chat', current: { motion: 'normal', colorMode: 'system', fontSize: 14 } })
  assert.match(payload.requestId, /^[a-f0-9-]{36}$/u)
  assert.equal(document.body.dataset.btMotion, 'normal')
  assert.equal(theme.preference, 'system')
  assert.equal(palette.querySelectorAll('[data-preference]').length, 2)
  assert.equal(palette.textContent.includes('Injected content'), false)
  assert.match(palette.textContent, /Unrecognized preference/iu)
  assert.match(palette.textContent, /sensitive/iu)
  assert.match(palette.textContent, /ambiguous/iu)
  const mode = palette.querySelector('[data-preference=colorMode] select')
  await act(async () => { mode.value = 'light'; mode.dispatchEvent(new window.Event('change', { bubbles: true })) })
  await click(findButton('Apply selected', palette))
  assert.equal(theme.preference, 'light')
  assert.equal(document.body.dataset.btMotion, 'quiet')
})

test('cancelling a proposal retains the instruction and ignores the old model response', async context => {
  let finish
  const { act, click, document, fill, findButton, requests } = await mountProduct(context, { responses: {
    'appearance-propose': () => new Promise(resolve => { finish = resolve }),
    'appearance-proposal-cancel': () => ({ cancelled: true }),
  } })
  await click(findButton('Settings'))
  const input = document.querySelector('.bt-set-search-input')
  await click(input)
  await fill(input, 'motion')
  const palette = document.querySelector('.bt-set-palette')
  await click(findButton('Suggest changes', palette))
  const instruction = palette.querySelector('textarea')
  await fill(instruction, 'quiet')
  await click(palette.querySelector('input[type=checkbox]'))
  await click(findButton('Review and continue', palette))
  await click(findButton('Confirm and generate', palette))
  await click(findButton('Cancel', palette))
  const [sent, cancelled] = requests.filter(row => row.endpoint.startsWith('appearance-propos'))
  assert.equal(cancelled.endpoint, 'appearance-proposal-cancel')
  assert.deepEqual(cancelled.payload, { instanceId: 'fixture', requestId: sent.payload.requestId })
  await act(async () => finish({ suggestions: [{ key: 'motion', value: 'quiet' }], issues: [] }))
  assert.equal(instruction.value, 'quiet')
  assert.equal(palette.querySelector('[data-preference]'), null)
  assert.equal(document.body.dataset.btMotion, 'normal')
})

test('a proposal rechecks the selected Main model and keeps changes made during generation', async () => withShell(async ({ clickLabel, document, fill, render }) => {
  let model = { provider: 'configured', model: 'first', effort: 'high' }
  let theme = { preference: 'system', fontSizes: { text: 14 } }
  const service = {
    getTheme: () => theme,
    setTheme: preference => { theme = { ...theme, preference } },
  }
  const ctx = { get: () => service, on: () => () => {} }
  let finish
  let received
  const props = { sections: readySections(), appearanceContext: ctx, appearanceInstanceId: 'fixture',
    appearanceCall(endpoint, payload, signal) {
      received = { endpoint, payload, signal }
      return new Promise(resolve => { finish = resolve })
    },
  }
  await render({ ...props, appearanceMainModel: model })
  await clickLabel('Search', '.bt-settings-rail')
  await fill(document.querySelector('.bt-set-search-input'), 'font size')
  await clickLabel('Suggest changes')
  const palette = document.querySelector('.bt-set-palette')
  const consent = () => palette.querySelector('input[type=checkbox]')
  await fill(palette.querySelector('textarea'), 'Dark mode')
  await act(async () => consent().click())
  await clickLabel('Review and continue')
  model = { provider: 'configured', model: 'second', effort: 'high' }
  await render({ ...props, appearanceMainModel: model })
  assert.equal([...palette.querySelectorAll('button')].some(button => button.textContent === 'Confirm and generate'), false)
  assert.equal(received, undefined)
  assert.equal(consent().checked, false)
  assert.equal(palette.querySelector('textarea').value, 'Dark mode')
  assert.match(palette.textContent, /configured\/second/u)
  await act(async () => consent().click())
  await clickLabel('Review and continue')
  await clickLabel('Confirm and generate')
  assert.equal(received.payload.model, 'second')
  assert.equal(Object.hasOwn(received.payload, 'effort'), false)
  assert.equal(received.signal.aborted, false)
  theme = { ...theme, preference: 'light' }
  await act(async () => finish({ suggestions: [{ key: 'colorMode', value: 'dark' }], issues: [] }))
  await clickLabel('Apply selected')
  assert.match(palette.querySelector('[data-preference=colorMode]').textContent, /Conflict/u)
  assert.equal(theme.preference, 'light')
}))

test('an empty proposal can be dismissed and does not start an empty review', async () => withShell(async ({ clickLabel, document, fill, render }) => {
  const ctx = { get: () => ({ getTheme: () => ({ preference: 'system', fontSizes: { text: 14 } }) }), on: () => () => {} }
  await render({ sections: readySections(), appearanceContext: ctx, appearanceInstanceId: 'fixture',
    appearanceMainModel: { provider: 'provider', model: 'model' }, appearanceCall: async () => ({
      suggestions: [{ key: 'fontSize', value: 32 }, { key: 'permission', value: 'write' }], issues: ['sensitive'],
    }) })
  await clickLabel('Search', '.bt-settings-rail')
  await fill(document.querySelector('.bt-set-search-input'), 'font size')
  await clickLabel('Suggest changes')
  const palette = document.querySelector('.bt-set-palette')
  await fill(palette.querySelector('textarea'), 'Increase the font size')
  await act(async () => palette.querySelector('input[type=checkbox]').click())
  await clickLabel('Review and continue')
  await clickLabel('Confirm and generate')
  assert.match(palette.textContent, /No valid display changes were suggested/u)
  assert.ok(palette.querySelector('[role=alert]'))
  await clickLabel('Keep searching')
  assert.equal(palette.querySelector('textarea'), null)
  await fill(document.querySelector('.bt-set-search-input'), 'deepseek')
  assert.ok(palette.querySelector('[role=option]'))
}))

test('the visible settings search opens the mailbox and focuses the live animation and Worker model controls', async context => {
  const theme = { preference: 'light', fontSizes: { text: 14 } }
  const { click, document, fill, findButton, key, requests } = await mountProduct(context, {
    remotes: { theme: { getTheme: () => theme, overrideTokens: () => () => {} } },
    responses: {
      'mailbox-account': () => ({ items: [], canStoreCredentials: true }),
      'worker-engine-status': () => ({ engines: [{ engine: 'claude-code' }, { engine: 'codex' }] }),
    },
  })
  await click(findButton('Settings'))
  const input = document.querySelector('.bt-superagent-settings [role=combobox]')
  assert.ok(input && !input.closest('[hidden], [inert]'))
  const navigate = async (query, control) => {
    await click(input)
    await fill(input, query)
    await key(input, 'Enter')
    assert.equal(document.activeElement.dataset.settingsTarget, control)
    assert.equal(input.value, '')
    return document.activeElement
  }
  const mailbox = await navigate('邮箱', 'mailbox')
  assert.equal(mailbox.getAttribute('aria-pressed'), 'true')
  assert.ok(requests.some(row => row.endpoint === 'mailbox-account' && row.payload.action === 'list'))
  const animation = await navigate('动画', 'animation')
  assert.equal(animation.getAttribute('aria-pressed'), 'true')
  const worker = await navigate('Worker 模型', 'worker-model')
  assert.equal(worker.getAttribute('aria-expanded'), 'false')
  assert.equal(worker.closest('[data-role]').dataset.role, 'worker')
  const claude = await navigate('Claude Code', 'engine-claude-code')
  assert.equal(claude.getAttribute('aria-expanded'), 'true')
  assert.ok(document.querySelector('[data-engine-detail=claude-code]'))
  await navigate('Codex', 'engine-codex')
  assert.ok(document.querySelector('[data-engine-detail=codex]'))
  assert.equal(document.querySelector('[data-engine-detail=claude-code]'), null)
  assert.equal(requests.filter(row => row.endpoint === 'worker-engine-status').length, 1)
  assert.ok(requests.every(row => row.endpoint !== 'settings-save'))
})

test('mailbox search and direct switching both protect an unsaved connector editor', async context => {
  const { click, document, fill, findButton, key, requests } = await mountProduct(context, { responses: {
    'connector-registry': () => ({ canStoreCredentials: true, canImport: false,
      items: [{ provider: 'github', revision: 1, state: 'configured', clientId: 'original' }] }),
    'mailbox-account': () => ({ items: [], canStoreCredentials: true }),
  } })
  await click(findButton('Connectors', document.querySelector('.bt-product-footer')))
  await click(findButton('Configure OAuth'))
  const client = document.querySelector('[data-part=connectors] form input[type=text]')
  await fill(client, 'pending')
  const search = document.querySelector('.bt-set-search-input')
  await click(search)
  await fill(search, '邮箱')
  await key(search, 'Enter')
  await click(findButton('Keep editing'))
  assert.equal(client.isConnected, true)
  assert.equal(client.value, 'pending')
  assert.ok(!requests.some(row => row.endpoint === 'mailbox-account'))
  const mailbox = document.querySelector('[data-settings-target=mailbox]')
  await click(mailbox)
  await click(findButton('Discard changes'))
  assert.equal(mailbox.getAttribute('aria-pressed'), 'true')
  assert.ok(!requests.some(row => row.endpoint === 'connector-save'))
})

test('a delayed search destination receives focus only while the user is still waiting for it', async () => withShell(async ({ document, render, fill, keyDown }) => {
  const sections = readySections()
  const delayed = control => ({ render: () => h('button', { 'data-settings-target': control }, control) })
  await render({ sections })
  const input = document.querySelector('.bt-set-search-input')
  const visit = async query => {
    await keyDown(document.activeElement, 'k', { ctrlKey: true })
    await fill(input, query)
    await keyDown(input, 'Enter')
  }
  await visit('Worker model')
  assert.equal(document.activeElement.dataset.part, 'roles')
  await render({ sections: { ...sections, roles: delayed('worker-model') } })
  assert.equal(document.activeElement.dataset.settingsTarget, 'worker-model')
  await visit('Animation')
  const group = document.querySelector('[data-group=account]')
  group.focus()
  await render({ sections: { ...sections, appearance: delayed('animation') } })
  assert.equal(document.activeElement, group)
}))

test('the modal wraps focus and the backdrop shares the close button draft guard', async () => withShell(async ({ document, render, keyDown, clickLabel }) => {
  let closed = 0
  const roleDraft = { dirty: true, discard: () => { roleDraft.dirty = false } }
  await render({ initialPage: 'roles', sections: readySections(), roleDraft, onClose: () => { closed++ } })
  const dialog = document.querySelector('.bt-superagent-settings[role=dialog][aria-modal=true]')
  const first = dialog.querySelector('.bt-set-search-input')
  const last = dialog.querySelector('[data-target=presets]')
  last.focus()
  await keyDown(last, 'Tab')
  assert.equal(document.activeElement, first)
  await keyDown(first, 'Tab', { shiftKey: true })
  assert.equal(document.activeElement, last)
  const backdrop = document.querySelector('.bt-superagent-settings-layer > .bt-scrim')
  await act(async () => backdrop.click())
  assert.equal(document.activeElement.textContent, 'Keep editing')
  await keyDown(document.activeElement, 'Escape')
  assert.equal(document.activeElement, last)
  assert.equal(closed, 0)
  await clickLabel('Back to workbench')
  await clickLabel('Discard changes')
  assert.equal(closed, 1)
  assert.equal(roleDraft.dirty, false)
}))

test('settings keeps the workbench blocked until exit and ignores a cancelled close', async () => withShell(async ({ document, window, render, clickLabel, keyDown }) => {
  window.matchMedia = () => ({ matches: false })
  const animations = []
  window.HTMLElement.prototype.animate = () => {
    const animation = { cancel() { this.cancelled = true } }
    animations.push(animation)
    return animation
  }
  const leaveRequest = { current: null }
  let closed = 0
  const props = { sections: readySections(), leaveRequest, onClose: () => { closed++ } }
  await render(props)
  await clickLabel('Back to workbench')
  const first = animations[0]
  assert.ok(first, 'Closing uses a browser exit animation')
  const finish = first.onfinish
  assert.equal(closed, 0)
  assert.ok(document.querySelector('.bt-superagent-settings[inert]'))
  await keyDown(document.querySelector('.bt-settings-close'), 'Escape')
  assert.equal(animations.length, 1)
  await act(async () => leaveRequest.current('appearance'))
  assert.ok(document.querySelector('.bt-superagent-settings:not([inert]) [data-section=appearance]'))
  assert.equal(first.cancelled, true)
  await act(async () => finish())
  assert.equal(closed, 0)
  await clickLabel('Back to workbench')
  const complete = animations.at(-1).onfinish
  await act(async () => complete())
  await act(async () => complete())
  assert.equal(closed, 1)
}))

test('unmounting settings cancels an exit without running its old close action', async () => withShell(async ({ window, render, clickLabel }) => {
  window.matchMedia = () => ({ matches: false })
  let animation
  window.HTMLElement.prototype.animate = () => (animation = { cancel() { this.cancelled = true } })
  let closed = 0
  await render({ sections: readySections(), onClose: () => { closed++ } })
  await clickLabel('Back to workbench')
  assert.ok(animation)
  const finish = animation.onfinish
  await render({ open: false })
  assert.equal(animation.cancelled, true)
  await act(async () => finish())
  assert.equal(closed, 0)
}))

test('a Traditional Chinese shortcut opens the translated entry and Back restores the launcher', async () => {
  const tw = DICTIONARY['zh-TW']
  const dispose = installLocale({ register: () => {}, getLocale: () => ({ active: 'zh-TW' }), bind: () => key => tw[key] ?? key })
  try {
    await withShell(async ({ document, render, search, clickLabel, keyDown, resize }) => {
      const launcher = document.getElementById('launcher')
      launcher.focus()
      let closed = 0
      await resize(1000)
      await render({ sections: readySections(), onClose: () => { closed++ } })
      for (const { id, label } of SETTINGS_GROUPS) assert.equal(document.querySelector(`[data-group="${id}"]`).title, tw[label])
      await clickLabel(tw.Search, '.bt-settings-rail')
      await search(tw['Models and API keys'])
      assert.equal(document.querySelector('[aria-selected=true]').textContent, `${tw['Models']} › ${tw.Providers}`)
      await keyDown(document.activeElement, 'Enter')
      assert.equal(document.activeElement.dataset.part, 'providers')
      await clickLabel(tw['Back to workbench'])
      assert.equal(closed, 1)
      await render({ open: false })
      assert.equal(document.activeElement, launcher)
    })
  } finally { dispose() }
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

test('the workspace exposes eleven groups and restores scroll for each active section', async () => withShell(async ({ document, clickNav, clickAnchor, render }) => {
  await render({ sections: readySections() })
  const dialog = document.querySelector('.bt-superagent-settings')
  assert.equal(dialog.querySelector('h2').textContent, 'General and account')
  assert.deepEqual([...dialog.querySelectorAll('.bt-settings-nav .bt-settings-item')].map(node => node.title),
    ['General and account', 'Models', 'Roles', 'Skills and tools', 'Workspaces and devices',
      'Connect', 'Automation and supervision', 'Memory and context', 'Permissions and privacy',
      'Usage and budgets', 'Advanced and about'])
  assert.equal(dialog.querySelector('[aria-current=page] .bt-settings-label').textContent, 'General and account')
  assert.ok(dialog.querySelector('.bt-ov-page'))

  await clickNav('Models')
  assert.equal(dialog.querySelector('h2').textContent, 'Models')
  assert.deepEqual([...dialog.querySelectorAll('.bt-anchor')].map(node => node.textContent), ['Providers', 'Auxiliary models'])
  assert.ok(dialog.querySelector('[data-section=providers]'))
  assert.equal(dialog.querySelector('[data-section=auxiliary-models]'), null)
  await clickAnchor('Auxiliary models')
  assert.equal(dialog.querySelector('.bt-anchor[aria-current=location]').textContent, 'Auxiliary models')
  const scroll = dialog.querySelector('.bt-settings-scroll')
  assert.ok(dialog.querySelector('[data-section=auxiliary-models]'))
  scroll.scrollTop = 205
  await clickAnchor('Providers')
  assert.equal(scroll.scrollTop, 0)
  assert.equal(dialog.querySelector('[data-section=auxiliary-models]'), null)
  await clickAnchor('Auxiliary models')
  assert.equal(scroll.scrollTop, 205)
  assert.equal(dialog.querySelector('[data-section=auxiliary-models]').closest('[hidden]'), null)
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
  const editor = document.querySelector('[data-part=roles]')
  assert.match(editor.textContent, /Section roles/u)
  assert.doesNotMatch(editor.textContent, /Saved role models|Saved models and instructions|fixture\/saved-model/u)
}))

test('deep links select their group and part', async () => withShell(async ({ document, render }) => {
  await render({ initialPage: 'roles', sections: readySections() })
  const dialog = document.querySelector('.bt-superagent-settings')
  assert.equal(dialog.querySelector('h2').textContent, 'Roles')
  assert.equal(dialog.querySelector('[aria-current=page] .bt-settings-label').textContent, 'Roles')
  assert.equal(dialog.querySelector('.bt-anchor[aria-current=location]').textContent, 'Roles')
  assert.match(dialog.querySelector('[data-part=roles]').textContent, /Section roles/u)
  assert.ok(dialog.querySelector('[data-target=presets]'))
  assert.equal(dialog.querySelector('[data-part=presets]'), null)
  assert.equal(dialog.querySelector('[data-part=memory]'), null)
}))

test('packed checks reach visible settings sections through the rail', async () => withShell(async ({ document, window, render }) => {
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
    }, part, part === 'overview' ? '.bt-ov-page' : `[data-section="${part}"]`)
    assert.equal(document.querySelector(selector).closest('[hidden]'), null)
  }
  assert.equal(SETTINGS_SECTIONS.length, 34)
  for (const { id } of SETTINGS_SECTIONS) await visit(id)
  assert.ok(clicks.some(button => button.matches('[data-group="advanced"]')))
  assert.equal(document.querySelector('.bt-settings-nav').hidden, false)
  assert.equal(document.querySelector('[data-part="appearance"]'), null)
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
  assert.equal(dialog.querySelector('h2').textContent, 'Connect')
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
  assert.equal(document.querySelector('[data-target=auxiliary-models]').getAttribute('aria-current'), 'location')
  assert.ok(document.activeElement.querySelector('[data-section=auxiliary-models]'))
}))

test('rail and anchor keys move focus across groups and settings sections', async () => withShell(async ({ document, keyDown, render }) => {
  await render({ sections: readySections(), initialPage: 'providers' })
  const models = document.querySelector('[data-group=models]')
  assert.equal(document.activeElement, models)
  await keyDown(models, 'ArrowDown')
  assert.equal(document.activeElement.dataset.group, 'roles')
  assert.equal(models.getAttribute('aria-current'), 'page')
  await keyDown(document.activeElement, 'Home')
  assert.equal(document.activeElement.dataset.group, 'account')
  await keyDown(document.activeElement, 'ArrowUp')
  assert.equal(document.activeElement.dataset.group, 'advanced')
  const anchors = document.querySelectorAll('.bt-anchor')
  anchors[0].focus()
  await keyDown(anchors[0], 'ArrowRight')
  assert.equal(document.activeElement, anchors[1])
  await keyDown(anchors[1], 'ArrowLeft')
  assert.equal(document.activeElement, anchors[0])
  models.focus()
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

test('leaving Roles preserves or discards an edited role draft', async () => withShell(async ({ document, clickLabel, clickNav, render }) => {
  let discarded = 0
  await render({ initialPage: 'roles', sections: readySections(),
    roleDraft: { dirty: true, saving: () => false, discard: () => { discarded++ } } })
  await clickNav('General and account')
  assert.ok(document.querySelector('[role=alertdialog]'))
  await clickLabel('Keep editing')
  assert.equal(document.querySelector('.bt-superagent-settings h2').textContent, 'Roles')
  assert.equal(discarded, 0)
  await clickNav('General and account')
  await clickLabel('Discard changes')
  assert.equal(discarded, 1)
  assert.equal(document.querySelector('.bt-superagent-settings h2').textContent, 'General and account')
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

test('a fallback tab keeps its editor when the preferred target appears, and discard clears its draft', async () => withShell(async ({ document, render, clickLabel, clickAnchor, fill, search, keyDown }) => {
  const submitted = []
  function Editor() {
    const [value, setValue] = useSettingsDraft('name', '')
    const form = useSettingsForm({ submit: () => { submitted.push(value); return true } })
    return h('form', form, h('input', { required: true, value, onChange: event => setValue(event.target.value) }),
      h('button', { type: 'submit' }, 'Apply'))
  }
  const sections = { 'auxiliary-models': { render: () => h(Editor) } }
  const field = () => document.querySelector('form input')
  await render({ sections, initialPage: 'models' })
  await fill(field(), 'pending')
  await render({ sections: { ...sections, providers: readySections().providers }, initialPage: 'models' })
  assert.equal(field()?.value, 'pending')
  await clickAnchor('Providers')
  await clickLabel('Keep editing')
  assert.equal(field().value, 'pending')
  await fill(field(), '')
  await clickAnchor('Providers')
  await clickLabel('Save and continue')
  assert.deepEqual(submitted, [])
  assert.equal(document.activeElement, field())
  await fill(field(), 'discard me')
  await clickAnchor('Providers')
  await clickLabel('Discard changes')
  await clickLabel('Search', '.bt-settings-rail')
  await search('Auxiliary models')
  await keyDown(document.activeElement, 'Enter')
  assert.equal(document.activeElement.dataset.part, 'auxiliary-models')
  assert.equal(field().value, '')
  await fill(field(), 'saved')
  await clickLabel('Apply')
  await clickAnchor('Providers')
  assert.deepEqual(submitted, ['saved'])
  assert.ok(document.querySelector('[data-part=providers]'))
}))

test('menu-only edits support keeping, discarding and retrying a failed save on leave', async () => withShell(async ({ document, render, clickLabel, clickNav, clickAnchor }) => {
  const submitted = []
  function Editor() {
    const [value, setValue] = useSettingsDraft('target', 'local')
    const form = useSettingsForm({ submit: () => { submitted.push(value); return submitted.length > 1 } })
    return h('form', form, h(MenuSelect, { label: 'Target', value, onChange: setValue,
      options: [{ value: 'local', label: 'Local' }, { value: 'remote', label: 'Remote' }] }))
  }
  await render({ sections: { general: { render: () => h(Editor) } }, initialPage: 'general' })
  const trigger = () => document.querySelector('form .bt-choice-trigger')
  const leave = () => clickNav('Advanced and about')
  await chooseMenu(trigger(), 'local')
  await leave()
  assert.ok(document.querySelector('[data-part=about]'))
  const back = async () => {
    await clickNav('General and account')
    await clickAnchor('Default work folder')
  }
  await back()
  await chooseMenu(trigger(), 'remote')
  await leave()
  await clickLabel('Keep editing')
  assert.equal(trigger().dataset.value, 'remote')
  await leave()
  await clickLabel('Discard changes')
  await back()
  assert.equal(trigger().dataset.value, 'local')
  await chooseMenu(trigger(), 'remote')
  await leave()
  await clickLabel('Save and continue')
  assert.equal(trigger().dataset.value, 'remote')
  await leave()
  await clickLabel('Save and continue')
  assert.deepEqual(submitted, ['remote', 'remote'])
  assert.ok(document.querySelector('[data-part=about]'))
}))

test('removing a linked knowledge base alone is guarded and saves the removal once', async context => {
  const workspace = { id: 'team', name: 'Team', revision: 1, projectIds: [],
    sources: [{ id: 'guide', kind: 'knowledge', name: 'Runbook', reference: 'guide' }] }
  const { click, document, findButton, requests } = await mountProduct(context, { responses: {
    'workspace-list': () => ({ projects: [], workspaces: [workspace] }),
    'workspace-save': ({ sources }) => ({ ...workspace, sources, revision: 2 }),
  } })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=workspaces]'))
  await click(findButton('Edit workspace Team'))
  await click(findButton('Remove knowledge base'))
  await click(document.querySelector('[data-target=execution]'))
  await click(findButton('Keep editing'))
  assert.equal(findButton('Remove knowledge base'), undefined)
  await click(document.querySelector('[data-target=execution]'))
  await click(findButton('Save and continue'))
  assert.ok(document.querySelector('[data-part=execution]'))
  const writes = requests.filter(request => request.endpoint === 'workspace-save')
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].payload.sources, [])
  assert.equal(writes[0].payload.expectedRevision, 1)
})

test('a direct form save can retry after rejection and cannot clear edits made during the retry', async () => withShell(async ({ document, render, fill, clickLabel, clickNav }) => {
  const retry = Promise.withResolvers()
  const submitted = []
  function Editor() {
    const [value, setValue] = useSettingsDraft('name', '')
    const form = useSettingsForm({ submit: async () => {
      submitted.push(value)
      if (submitted.length === 1) throw new Error('private failure detail')
      return retry.promise
    } })
    return h('form', form, h('input', { value, onChange: event => setValue(event.target.value) }),
      h('button', { type: 'submit' }, 'Apply'))
  }
  await render({ sections: { general: { render: () => h(Editor) } }, initialPage: 'general' })
  const field = document.querySelector('form input')
  await fill(field, 'first')
  await clickLabel('Apply')
  assert.equal(document.querySelector('[role=alert]').textContent, 'Request failed')
  assert.equal(field.value, 'first')
  await clickLabel('Apply')
  await clickLabel('Apply')
  await clickNav('Advanced and about')
  assert.equal(document.querySelector('[role=alert], [role=alertdialog]'), null)
  await fill(field, 'later')
  await act(async () => retry.resolve(true))
  await clickNav('Advanced and about')
  await clickLabel('Save and continue')
  assert.deepEqual(submitted, ['first', 'first', 'later'])
  assert.ok(document.querySelector('[data-part=about]'))
}))

test('save and continue uses the live editor, handles failure and blocks duplicate navigation', async () => withShell(async ({ document, render, clickLabel, clickNav, keyDown, search }) => {
  const saves = []
  const leaveRequest = { current: null }
  const deferred = Promise.withResolvers()
  let closed = 0
  const show = save => render({ sections: readySections(), initialPage: 'roles', leaveRequest,
    roleDraft: { dirty: true, save }, onClose: () => { closed++ } })
  await show(() => { saves.push('obsolete'); return true })
  await clickLabel('Search', '.bt-settings-rail')
  await search('backup')
  await keyDown(document.activeElement, 'Enter')
  await keyDown(document.activeElement, 'Escape', { isComposing: true })
  await show(() => { saves.push('current'); return deferred.promise })
  await clickLabel('Save and continue')
  assert.deepEqual(saves, ['current'])
  const confirm = document.querySelector('[role=alertdialog]')
  assert.equal(document.activeElement, confirm)
  await keyDown(confirm, 'Escape')
  await act(async () => { leaveRequest.current(() => { closed++ }) })
  assert.equal(closed, 0)
  await act(async () => deferred.reject(new Error('private failure detail')))
  assert.equal(document.querySelector('[role=alertdialog], .bt-set-palette'), null)
  assert.equal(document.activeElement.dataset.part, 'roles')
  assert.doesNotMatch(document.body.textContent, /private failure detail/u)
  assert.ok(document.querySelector('[role=alert]'))
  await show(async () => { saves.push('refused'); return false })
  await clickNav('Advanced and about')
  await clickLabel('Save and continue')
  assert.equal(document.activeElement.dataset.part, 'roles')
  await show(async () => { saves.push('saved'); return true })
  await clickLabel('Back to workbench')
  await clickLabel('Save and continue')
  assert.equal(closed, 1)
  assert.deepEqual(saves, ['current', 'refused', 'saved'])
}))

test('revoking the destination during a save releases the workspace and ignores late completion', async () => withShell(async ({ document, render, clickNav, clickLabel, keyDown, search }) => {
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const calls = []
  function Editor({ name }) {
    useSettingsEdit({ dirty: true, save: () => {
      calls.push(name)
      return name === 'first' ? first.promise : second.promise
    } })
    return null
  }
  const sections = { ...readySections(), roles: { render: () => h('div', null, h(Editor, { name: 'first' }), h(Editor, { name: 'second' })) } }
  await render({ sections, initialPage: 'roles' })
  await clickLabel('Search', '.bt-settings-rail')
  await search('backup')
  await keyDown(document.activeElement, 'Enter')
  await clickLabel('Save and continue')
  await render({ sections: { ...sections, status: { status: 'unavailable' } } })
  assert.equal(document.querySelector('[role=alertdialog]'), null)
  assert.ok(document.activeElement.matches('[role=combobox]'))
  await keyDown(document.activeElement, 'Escape')
  await clickNav('General and account')
  assert.equal(document.activeElement.textContent, 'Keep editing')
  await act(async () => first.resolve(true))
  assert.deepEqual(calls, ['first'])
  assert.equal(document.activeElement.textContent, 'Keep editing')
  await clickLabel('Discard changes')
  assert.ok(document.querySelector('[data-part=overview]'))
}))

test('revoking a source during save cannot run the old action or take focus from a new search', async () => withShell(async ({ document, render, clickLabel, search }) => {
  const deferred = Promise.withResolvers()
  let closed = 0
  const props = { sections: readySections(), initialPage: 'roles', onClose: () => { closed++ },
    roleDraft: { dirty: true, save: () => deferred.promise } }
  await render(props)
  await clickLabel('Back to workbench')
  await clickLabel('Save and continue')
  await render({ ...props, readOnly: true })
  await clickLabel('Search', '.bt-settings-rail')
  await search('roles')
  const input = document.activeElement
  await act(async () => deferred.resolve(true))
  assert.equal(closed, 0)
  assert.equal(document.activeElement, input)
  assert.equal(input.value, 'roles')
  assert.equal(document.querySelector('[role=option]'), null)
}))

test('a sidebar shortcut checks access again before continuing, including a downgrade to read-only', async () => withShell(async ({ document, render, clickLabel }) => {
  const leaveRequest = { current: null }
  const deferred = Promise.withResolvers()
  const roles = readySections().roles
  const show = readOnly => render({ initialPage: 'roles', leaveRequest, roleDraft: { dirty: true, save: () => deferred.promise },
    sections: { roles, providers: { ...readySections().providers, readOnly, renderReadOnly: () => h('p', null, 'Summary') } } })
  const shortcut = () => act(async () => leaveRequest.current('models', document.getElementById('launcher')))
  await show(false)
  await shortcut()
  await clickLabel('Save and continue')
  await show(true)
  assert.equal(document.querySelector('[role=alertdialog]'), null)
  await act(async () => deferred.resolve(true))
  assert.ok(document.querySelector('[data-part=roles]'))
  await shortcut()
  await clickLabel('Discard changes')
  assert.match(document.querySelector('[data-part=providers]').textContent, /Read-only.*Summary/u)
}))

test('feedback notes survive tab changes and are cleared when access is lost or the visit ends', async () => withShell(async ({ document, render, clickLabel, clickAnchor, fill }) => {
  const call = async () => ({ processingPaused: false })
  const leaveRequest = { current: null }
  const feedback = { render: ({ navigate }) => h(FeedbackSettings, { binding: { instanceId: 'fixture' }, call, onNavigate: navigate }) }
  const sections = { ...readySections(), feedback }
  const field = () => document.querySelector('[data-part=feedback] textarea:not([readonly])')
  await render({ sections, initialPage: 'feedback', leaveRequest })
  await fill(field(), 'ordinary draft')
  await act(async () => leaveRequest.current('connectors', document.getElementById('launcher')))
  assert.ok(document.querySelector('[data-part=connectors]'))
  await act(async () => leaveRequest.current('feedback'))
  assert.equal(field().value, 'ordinary draft')
  await clickLabel('Open product status')
  assert.equal(field(), null)
  await clickAnchor('Feedback')
  assert.equal(field().value, 'ordinary draft')
  await clickAnchor('Status')
  await render({ sections: { ...sections, feedback: { status: 'unavailable' } } })
  await render({ sections })
  await clickAnchor('Feedback')
  assert.equal(field().value, '')
  await fill(field(), 'second note')
  await render({ open: false })
  await render({ sections, initialPage: 'feedback' })
  assert.equal(field().value, '')
}))

test('first-use role save stays on failed refresh and Retry only reads before restoring Main', async context => {
  const { act, click, document, fill, findButton, requests, responses, snapshot, window } = await mountProduct(context)
  await fill(document.querySelector('#main-message'), 'Keep this Main draft')
  await click(findButton('Set up a model'))
  await click(findButton('Open Models settings'))
  await click(document.querySelector('[data-group=roles]'))
  await fill(document.querySelector('[aria-label="Main instructions"]'), 'Save this role edit')
  responses['settings-save'] = ({ roles }) => {
    Object.assign(snapshot, { roles, revision: snapshot.revision + 1 })
    responses.settings = () => { throw new Error('Temporary refresh failure') }
    return snapshot
  }
  await click(findButton('Back to workbench'))
  await click(findButton('Save and continue'))
  const roles = document.querySelector('[data-part=roles]')
  assert.match(roles.textContent, /Configuration saved. Could not refresh model settings/u)
  assert.equal(findButton('Save configuration', roles).disabled, true)
  responses.settings = () => snapshot
  await click(findButton('Retry', roles))
  await click(findButton('Back to workbench'))
  await act(async () => new Promise(resolve => window.requestAnimationFrame(resolve)))
  assert.equal(document.querySelector('#main-message').value, 'Keep this Main draft')
  assert.equal(requests.filter(request => request.endpoint === 'settings-save').length, 1)
  assert.equal(snapshot.roles.main.instructions, 'Save this role edit')
})

test('unavailable destinations are absent from the rail, overview, search and deep links', async () => withShell(async ({ document, render, clickLabel, search }) => {
  let calls = 0
  const unavailable = { status: 'unavailable', render: () => { calls++ } }
  const sections = { providers: unavailable, roles: unavailable, capabilities: unavailable, general: { readOnly: true, render: unavailable.render } }
  await render({ sections, initialPage: 'providers', overview: { needsModel: true, roles: [{ id: 'main', model: 'unavailable-model' }] } })
  assert.equal(document.querySelector('.bt-settings-head h2').textContent, 'General and account')
  assert.equal(document.querySelector('.bt-settings-scroll [role=status]').textContent, 'This setting is unavailable here.')
  assert.equal(document.querySelector('[data-group=models], [data-group=roles], [data-group=tools], [data-target=general]'), null)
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
  assert.equal(document.activeElement.dataset.group, 'account')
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

test('the public section slot renders only the authorized read-only view', async () => withShell(async ({ document, render, clickAnchor }) => {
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
  await clickAnchor('Default work folder')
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

test('native child dialogs keep their shortcuts and the backdrop dismisses search first', async () => withShell(async ({ document, render, keyDown }) => {
  let closed = false
  const child = h('dialog', { open: true }, h('button', null, 'Close memory'))
  await render({ initialPage: 'general', onClose: () => { closed = true }, sections: { general: { render: () => child } } })
  const control = document.querySelector('dialog button')
  await keyDown(control, 'k', { ctrlKey: true })
  await keyDown(control, 'Escape')
  assert.equal(document.querySelector('.bt-set-palette'), null)
  await keyDown(document.querySelector('.bt-settings-close'), 'k', { ctrlKey: true })
  assert.ok(document.querySelector('.bt-set-palette'))
  await act(async () => document.querySelector('.bt-superagent-settings-layer > .bt-scrim').click())
  assert.equal(document.querySelector('.bt-set-palette'), null)
  assert.equal(closed, false)
}))

test('modal Tab and return focus skip collapsed, inert and visually hidden controls', async () => withShell(async ({ document, render, keyDown }) => {
  const sections = { general: { render: () => h('div', null,
    h('details', { open: true }, h('summary', null, 'Details'), h('button', { id: 'inside' }, 'Edit')),
    h('div', { role: 'dialog', 'aria-modal': true },
      h('div', { style: { display: 'none' } }, h('button', null, 'Hidden')),
      h('button', { id: 'visible' }, 'Visible'),
      h('div', { inert: true }, h('button', null, 'Inactive')),
      h('div', { 'aria-hidden': true }, h('button', null, 'Unavailable')),
      h('button', { id: 'other' }, 'Other'),
      h('button', { style: { visibility: 'hidden' } }, 'Invisible'))) } }
  await render({ initialPage: 'general', sections })
  const button = document.getElementById('visible')
  const other = document.getElementById('other')
  button.focus()
  for (const shiftKey of [false, true]) {
    assert.equal(await keyDown(button, 'Tab', { shiftKey }), false)
    assert.equal(document.activeElement, other)
    assert.equal(await keyDown(other, 'Tab', { shiftKey }), false)
    assert.equal(document.activeElement, button)
  }
  const trigger = document.getElementById('inside')
  trigger.focus()
  await keyDown(trigger, 'k', { ctrlKey: true })
  trigger.closest('details').open = false
  await keyDown(document.activeElement, 'Escape')
  assert.equal(document.activeElement, document.querySelector('.bt-set-search'))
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
