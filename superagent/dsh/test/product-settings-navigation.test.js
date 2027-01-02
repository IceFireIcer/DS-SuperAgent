import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'

const theme = { preference: 'system', fontSizes: { text: 14 } }
const remotes = { theme: { getTheme: () => theme, overrideTokens: () => () => {} } }

function assertFocused(document, expected) {
  const active = document.activeElement
  assert.ok(active === expected,
    `Expected ${expected?.tagName} ${expected?.className}, got ${active?.tagName} ${active?.className}`)
}

test('settings shortcuts overlay the original conversation and return focus to their launcher', async context => {
  const { act, click, document, fill, findButton, key, layout } = await mountProduct(context, { remotes,
    responses: { 'im-accounts': () => ({ accounts: [] }) } })
  const composer = document.querySelector('#main-message')
  await fill(composer, 'Draft before opening settings')
  const openAndClose = async (open, launcher, group, id) => {
    await click(open)
    const dialog = document.querySelector('.bt-superagent-settings')
    assert.ok(dialog.matches('[role=dialog][aria-modal=true]'))
    assert.ok(!dialog.closest('[inert]'))
    assert.equal(layout.panelInfo.getSnapshot().activePanelId, null)
    assert.ok(composer.isConnected && composer.closest('[inert]'))
    const selected = dialog.querySelector('[aria-current=page]')
    assert.equal(selected.querySelector('.bt-settings-label').textContent, group)
    if (id === 'providers') assert.ok(dialog.querySelector('.bt-provider-settings'), 'Models renders provider settings')
    if (id) {
      const pane = dialog.querySelector(`[data-part="${id}"]`)
      assert.ok(pane, id)
      const anchor = dialog.querySelector('.bt-anchor[aria-current=location]')
      if (anchor) assert.ok(pane.contains(document.getElementById(anchor.getAttribute('aria-controls'))))
    }
    assert.ok(document.activeElement === selected, 'the selected destination receives focus')
    await key(selected, 'Escape')
    await act(async () => delay(30))
    assert.ok(document.querySelector('.bt-superagent-settings') === null)
    const restored = launcher.isConnected ? launcher : findButton(launcher.textContent)
    assertFocused(document, restored)
    assert.ok(composer === document.querySelector('#main-message') && !composer.closest('[inert]'))
    assert.equal(composer.value, 'Draft before opening settings')
  }
  const settings = findButton('Settings')
  await openAndClose(settings, settings, 'General and account', 'overview')
  const footer = document.querySelector('.bt-product-footer')
  const account = findButton('Settings', footer)
  for (const [label, group, part] of [['Providers', 'Models', 'providers'], ['Connectors', 'Connect', 'connectors'], ['IM', 'Connect', 'im']]) {
    const launcher = findButton(label, footer)
    await openAndClose(launcher, launcher, group, part)
  }
  for (const [label, group, part] of [
    ['Automation tasks', 'Automation and supervision', 'scheduled-tasks'], ['Usage', 'Usage and budgets', 'usage-overview'],
    ['Models and API keys', 'Models', 'providers'], ['Connectors', 'Connect', 'connectors'], ['IM', 'Connect', 'im'],
  ]) {
    await key(account, 'ContextMenu')
    const menu = document.querySelector('[role=menu]')
    await openAndClose(findButton(label, menu), account, group, part)
  }
  await click(findButton('Set up a model'))
  const guide = findButton('Open Models settings')
  await openAndClose(guide, guide, 'Models', 'providers')
})

test('settings search reaches the saved folder, role model and tool approval in the product', async context => {
  const folders = [{ id: 'one', root: '/fixture/one', title: 'One' }, { id: 'two', root: '/fixture/two', title: 'Two' }]
  const alternateModel = 'deepseek-official/alternate'
  let folder = { environmentId: folders[0].id, root: folders[0].root, revision: 4 }
  let saved
  const { act, click, document, fill, findButton, key, requests } = await mountProduct(context, { remotes,
    settings(initial) {
      if (saved) return saved
      const provider = initial.providers[0]
      const extra = { name: 'Alternate', model: 'alternate', ref: alternateModel }
      saved = { ...initial, providers: [{ ...provider, key: { ...provider.key, configured: true }, models: [...provider.models, extra] }] }
      return saved
    },
    responses: {
      'directory-options': () => ({ default: folder, directories: folders }),
      'directory-register': ({ path }) => folders.find(entry => entry.root === path),
      'directory-default-save': ({ environmentId }) => {
        folder = { environmentId, root: folders.find(entry => entry.id === environmentId).root, revision: folder.revision + 1 }
        return folder
      },
      'workspace-list': () => ({ workspaces: [], projects: [] }),
      'settings-efforts': ({ model }) => ({ efforts: model === 'alternate' ? [{ id: 'high', name: 'High' }] : [] }),
      'settings-save': ({ roles }) => {
        saved = { ...saved, roles, revision: saved.revision + 1 }
        return saved
      },
      'capability-list': () => ({ items: [{ id: 'notes', name: 'Notes', revision: 1, approved: false,
        definition: { kind: 'skill', instructions: 'Summarize a note.' }, bindings: [] }] }),
      'capability-resolve': () => ({ statuses: [{ id: 'notes', installed: true, authorized: false, policies: [] }] }),
      'resource-list': () => ({ items: [] }),
      'mcp-status': () => ({ configured: false }),
    },
  })
  const launcher = findButton('Settings')
  await click(launcher)
  const dialog = document.querySelector('.bt-superagent-settings')
  const openResult = async (query, section) => {
    await click(findButton('Search', dialog.querySelector('.bt-settings-rail')))
    const input = dialog.querySelector('[role=combobox]')
    await fill(input, query)
    await key(input, 'Enter')
    const pane = dialog.querySelector(`[data-part="${section}"]`)
    assert.ok(pane, query)
    assertFocused(document, pane)
    return pane
  }
  const general = await openResult('默认工作文件夹', 'general')
  assert.ok(general.textContent.includes(folders[0].root))
  const picker = general.querySelector('.bt-folder-trigger')
  assert.equal(picker.getAttribute('aria-label'), `Default work folder: ${folders[0].root}`)
  assert.equal(picker.title, folders[0].root)
  await click(picker)
  await click(document.getElementById(picker.getAttribute('aria-controls')).querySelector('[title="/fixture/two"]'))
  assert.equal(picker.title, folders[1].root)
  assert.ok(general.textContent.includes(folders[1].root))
  const change = requests.find(request => request.endpoint === 'directory-default-save').payload
  assert.equal(change.environmentId, folders[1].id)
  assert.equal(change.expectedRevision, 4)
  const workspaces = await openResult('工作空间', 'workspaces')
  assert.equal(workspaces.querySelector('.bt-folder-trigger').title, folders[1].root)
  assert.ok(findButton('New workspace', workspaces))

  const roles = await openResult('role model', 'roles')
  const model = roles.querySelector('button[aria-label^="Main model:"]')
  await chooseMenu(model, alternateModel, click)
  assertFocused(document, model)
  await key(model, 'Escape')
  assert.equal(document.activeElement.textContent, 'Keep editing')
  await click(findButton('Keep editing'))
  assert.equal(model.dataset.value, alternateModel)
  const effort = roles.querySelector('button[aria-label^="Main thinking effort:"]')
  await chooseMenu(effort, 'high', click)
  assertFocused(document, effort)
  assert.equal(roles.querySelector('button[aria-label^="Router thinking effort:"]'), null)
  assert.equal(saved.roles.main.model.model, 'chat')
  await click(findButton('Save configuration', roles))
  assert.equal(model.dataset.value, alternateModel)
  assert.deepEqual(saved.roles.main.model, { provider: 'deepseek-official', model: 'alternate', effort: 'high' })
  assert.equal(saved.roles.router.model.model, 'chat')
  assert.equal(requests.filter(request => request.endpoint === 'settings-save').length, 1)

  const tools = await openResult('工具授权', 'capabilities')
  await click(tools.querySelector('[data-cap-trigger="access:notes"]'))
  assert.ok(findButton('Approve', tools))
  assert.match(tools.textContent, /Needs approval/u)
  assert.equal(requests.some(request => request.endpoint === 'capability-approve'), false)
  await click(dialog.querySelector('[data-group=account]'))
  assert.equal(dialog.querySelector('.bt-ov-tile .bt-ov-value').textContent, folders[1].root)
  const overview = dialog.querySelector('[data-part=overview]')
  assert.ok(overview.textContent.includes('Main model' + alternateModel))
  assert.equal(overview.querySelector('details').open, false)
  await key(document.activeElement, 'Escape')
  await act(async () => delay(30))
  assertFocused(document, launcher)
})

test('Tab and Shift+Tab move through the default folder path controls and return to the picker at each edge', async context => {
  const { act, click, document, fill, findButton, window } = await mountProduct(context, { responses: {
    'workspace-list': () => ({ projects: [], workspaces: [] }),
  } })
  const pressTab = async (expected, shiftKey = false) => {
    const event = new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
    await act(async () => { document.activeElement.dispatchEvent(event) })
    assertFocused(document, expected)
    assert.equal(event.defaultPrevented, true, 'the browser must not move focus a second time')
  }
  await click(findButton('Settings'))
  await click(document.querySelector('[data-target="general"]'))
  const picker = document.querySelector('[data-part="general"] .bt-folder-trigger')
  const openPathMenu = async () => {
    await click(picker)
    const menu = document.getElementById(picker.getAttribute('aria-controls'))
    await click(findButton('Enter a path…', menu))
    const input = menu.querySelector('input')
    assertFocused(document, input)
    return { input, back: findButton('Back', menu), useFolder: findButton('Use this folder', menu) }
  }

  for (const shiftKey of [false, true]) {
    const { input, back, useFolder } = await openPathMenu()
    await fill(input, '/fixture/typed')
    assert.equal(useFolder.disabled, false)
    const edge = shiftKey ? back : useFolder
    await pressTab(edge, shiftKey)
    await pressTab(input, !shiftKey)
    await pressTab(edge, shiftKey)
    assert.equal(picker.getAttribute('aria-expanded'), 'true')
    await pressTab(picker, shiftKey)
    assert.equal(picker.getAttribute('aria-expanded'), 'false')
  }

  const { useFolder } = await openPathMenu()
  assert.equal(useFolder.disabled, true)
  await pressTab(picker)
  assert.equal(picker.getAttribute('aria-expanded'), 'false')
})

test('retrying Workspaces reloads directories and execution options after a directory error', async context => {
  let available = false
  const { click, document, findButton, requests } = await mountProduct(context, { responses: {
    'directory-options': () => {
      if (!available) throw new Error('Folders are unavailable.')
      return { default: null, directories: [] }
    },
    'workspace-list': () => ({ projects: [], workspaces: [] }),
  } })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group="workspaces"]'))
  const pane = document.querySelector('[data-part="workspaces"]')
  assert.equal(pane.querySelector('[role="alert"]').textContent, 'Folders are unavailable.')
  assert.ok(pane.querySelector('.bt-folder-trigger') === null)
  const before = requests.length
  available = true
  await click(findButton('Retry', pane))
  const retried = requests.slice(before).map(request => request.endpoint)
  assert.ok(retried.includes('directory-options'))
  assert.ok(retried.includes('execution-options'))
  assert.equal(retried.includes('settings'), false)
  assert.ok(pane.querySelector('[role="alert"]') === null)
  assert.ok(pane.querySelector('button[aria-label^="Default work folder:"]'))
  assert.ok(findButton('New workspace', pane))
})

test('credential settings offer manual entry when the desktop file picker is unavailable', async context => {
  const { click, document, findButton, requests } = await mountProduct(context, { responses: {
    'operation-policy-list': () => ({ policies: [] }),
    'resource-list': () => ({ items: [] }),
    'resource-request-list': () => ({ items: [] }),
    'credential-import-list': () => ({ items: [] }),
    'github-status': () => ({ state: 'unavailable' }),
  } })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group="privacy"]'))
  await click(findButton('Credential resources', document.querySelector('.bt-settings-anchors')))
  const pane = document.querySelector('[data-part="credential-resources"]')
  assert.match(pane.textContent, /Add credentials manually here or import a file in the desktop app\./u)
  assert.ok(findButton('Choose credential export', pane) === undefined)
  assert.ok(findButton('Save resource', pane).disabled)
  assert.equal(requests.some(({ endpoint }) => ['credential-import-preview', 'credential-import-commit', 'resource-grant'].includes(endpoint)), false)
})

test('a read-only paired client cannot open local workspace or import settings', async context => {
  const connection = { connected: true, address: 'https://fixture.invalid', instanceId: 'fixture',
    client: { id: 'viewer', label: 'Viewer' }, capabilities: ['read'] }
  const { act, click, document, findButton, key, requests, window } = await mountProduct(context, { connection })
  await click(findButton('Settings', document.querySelector('.bt-product-footer')))
  const settings = document.querySelector('.bt-superagent-settings')
  assert.ok(settings)
  assert.ok(!settings.querySelector('[data-part="workspaces"], [data-part="credential-import"]'))
  assert.ok(!findButton('New workspace', settings))
  await key(settings, 'Escape')
  assert.ok(document.querySelector('[aria-label^="Workspace target:"]') === null)
  window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
  await click(findButton('Search', document.querySelector('.bt-product-side')))
  await click(findButton('Connection', document.querySelector('.bt-product-palette')))
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)))
  assert.match(document.querySelector('[role="dialog"]').textContent, /Read-only/u)
  assert.ok(document.querySelector('.bt-superagent-settings') === null)
  const localSettings = ['settings', 'directory-options', 'workspace-list', 'browser-import-list', 'credential-import-list']
  assert.equal(requests.some(({ endpoint }) => localSettings.includes(endpoint)), false)
})

test('closing settings returns to the Main composer when the initiating control becomes disabled', async context => {
  const { act, click, document, findButton, key } = await mountProduct(context)
  await click(findButton('Set up a model'))
  const guide = findButton('Open Models settings')
  await click(guide)
  guide.disabled = true
  await key(document.querySelector('.bt-superagent-settings'), 'Escape')
  await act(async () => delay(30))
  assert.ok(document.activeElement === document.querySelector('#main-message'), 'focus returns to the Main composer')
})

test('the model chooser opens in place and Escape returns to its trigger', async context => {
  const { act, click, document, findButton, key } = await mountProduct(context, { settings: snapshot => ({
    ...snapshot, roles: { ...snapshot.roles, main: { ...snapshot.roles.main,
      model: { ...snapshot.roles.main.model, model: 'not-in-catalog' } } },
    providers: snapshot.providers.map(provider => ({ ...provider, key: { ...provider.key, configured: true } })),
  }) })
  const chooser = findButton('Choose a model')
  await click(chooser)
  assert.equal(document.querySelector('.bt-superagent-settings'), null)
  assertFocused(document, document.querySelector('[role=menuitemradio][data-value="deepseek-official/chat"]'))
  await key(document.activeElement, 'Escape')
  await act(async () => delay(30))
  assertFocused(document, findButton('Choose a model'))
})

test('reopening settings before focus returns starts a new visit and restores the new launcher', async context => {
  const { act, click, document, findButton, key } = await mountProduct(context, {
    remotes, extensions: window => { window.matchMedia = () => ({ matches: false }) },
  })
  const settings = findButton('Connectors', document.querySelector('.bt-product-footer'))
  const account = findButton('Settings', document.querySelector('.bt-product-footer'))
  await click(settings)
  const dialog = () => document.querySelector('.bt-superagent-settings')
  const roles = [...dialog().querySelectorAll('.bt-settings-item')]
    .find(button => button.querySelector('.bt-settings-label')?.textContent === 'Roles')
  await click(roles)
  await key(dialog(), 'Escape')
  assert.equal(dialog(), null)
  await key(account, 'ContextMenu')
  await click(findButton('Settings', document.querySelector('[role=menu]')))
  const selected = dialog().querySelector('[aria-current=page]')
  assert.equal(selected.querySelector('.bt-settings-label').textContent, 'General and account')
  assert.ok(document.activeElement === selected)
  await key(selected, 'Escape')
  await act(async () => delay(175))
  assert.ok(dialog() === null)
  assert.ok(document.activeElement === account)
})

test('switching conversations before the next frame keeps focus in the new Main composer', async context => {
  const items = ['main', 'second'].map(id => ({ conversationId: id, mainId: id, title: id }))
  const { act, click, document, findButton, key, window } = await mountProduct(context, { remotes, responses: {
    'main-conversations': () => ({ items }),
    history: ({ conversationId }) => ({ conversationId, mainId: conversationId, mainSessionId: conversationId,
      messages: [], works: [], health: { state: 'ready' } }),
  } })
  await click(document.querySelector('[data-sidebar-conversations-toggle]'))
  await click(findButton('Settings'))
  const nextFrame = window.requestAnimationFrame
  const frames = []
  window.requestAnimationFrame = callback => frames.push(callback)
  await key(document.activeElement, 'Escape')
  window.requestAnimationFrame = nextFrame
  await click(document.querySelector('.bt-conversation-row[data-nav-key=second]'))
  assert.ok(document.querySelector('.bt-conversation-row[data-nav-key=second][aria-current=page]'))
  const composer = document.getElementById('main-message')
  assertFocused(document, composer)
  await act(async () => { for (const callback of frames) callback(window.performance.now()) })
  assertFocused(document, composer)
})
