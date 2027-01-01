import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const plugin = fileURLToPath(new URL('../', import.meta.url))
const requireHarness = createRequire(join(plugin, 'dev/harness/package.json'))
const { JSDOM } = requireHarness('jsdom')

test('product shell keeps work navigation and settings in separate slots with shared commands and notifications', async () => {
  const dom = new JSDOM('<!doctype html><html><body data-bt-motion="quiet"><main id="root"></main></body></html>', {
    url: 'http://localhost/', pretendToBeVisual: true,
  })
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const actDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  const { window } = dom
  const { document } = window
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  window.HTMLDialogElement.prototype.close = function () { this.open = false }
  document.hasFocus = () => false
  window.localStorage.setItem('ds-bot:notify', JSON.stringify({ enabled: false }))
  const posted = []
  const badges = []
  let onOpenSession
  window.dsSuperagentApp = {
    notify: value => posted.push(value),
    setBadge: value => badges.push(value),
    onOpenSession: callback => { onOpenSession = callback; return () => { onOpenSession = undefined } },
  }

  const React = requireHarness('react')
  const { act, createElement: render, useSyncExternalStore } = React
  const { createRoot } = requireHarness('react-dom/client')
  const root = createRoot(document.getElementById('root'))
  const cleanups = []
  try {
    const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/product-shell.js')],
      bundle: true, format: 'cjs', platform: 'browser', write: false, external: ['react', 'react-dom'] })
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, {
      module, require: requireHarness, window, document, setTimeout, clearTimeout, MutationObserver: window.MutationObserver,
      requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame,
    })
    const { installProductShell } = module.exports
    const slots = new Map()
    const ctx = {
      effect(effect) { cleanups.push(effect()) },
      slots: {
        inject(_name, callback) { cleanups.push(callback()) },
        register({ name }, component) { slots.set(name, component); return () => slots.delete(name) },
      },
    }
    let state = { notificationScope: 'local', unread: 'cached-reply', conversationUnread: false }
    const opened = []
    const listeners = new Set()
    const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
    const snapshot = () => state
    const update = change => { state = { ...state, ...change }; listeners.forEach(listener => listener()) }
    const creation = Promise.withResolvers()
    let creates = 0
    let connections = 0
    const actions = {
      createConversation: () => { creates += 1; return creation.promise },
      openConnection: () => { connections += 1 },
      openMain: () => update({ activity: false }),
      openActivity: () => update({ activity: true }),
      openSettings: (page, options) => { opened.push({ page, trigger: options?.trigger }); if (page === 'overview' && !options) throw new Error('Settings unavailable') },
    }
    installProductShell(ctx, { actions, useShell: () => useSyncExternalStore(subscribe, snapshot), nativeHeader: true,
      WorkDirectory: () => render('button', null, 'Work directory'),
      RoleCards: () => render('button', null, 'Worker'),
      ConversationNav: () => render('button', { className: 'bt-conversation-row' }, 'Last conversation'),
    })
    assert.deepEqual([...slots.keys()], ['sidebar.workspaces', 'sidebar.settings', 'sidebar.brand.mark', 'sidebar.brand.name', 'conversation.session.header', 'shell.overlay'])
    const show = (wide = true, drawer = true) => act(async () => root.render(render(React.Fragment, null,
      [...slots].map(([name, Component]) => drawer || !name.startsWith('sidebar.') ? render(Component, { key: name, wide }) : null))))
    await show()

    const nav = document.querySelector('.bt-product-side')
    const button = name => [...document.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === name)
    assert.equal(document.querySelector('.bt-product-brand-name').textContent, 'DS SuperAgent')
    assert.match(document.querySelector('.bt-product-side [aria-current=page]').textContent, /Main/u)
    const historyToggle = button('Conversations')
    const history = nav.querySelector('.bt-sidebar-conversations')
    assert.equal(historyToggle.getAttribute('aria-expanded'), 'false')
    assert.equal(history.hidden, true)
    assert.equal(nav.querySelector('.bt-sidebar-split'), null)
    assert.ok(historyToggle.querySelector('.bt-sidebar-conversation-unread'))
    assert.equal(posted.length, 0, 'cached history must not announce on startup')
    const settlePalette = () => new Promise(resolve => setTimeout(resolve, 20))
    const choose = async name => {
      await act(async () => button('Search').click())
      await act(async () => {
        [...document.querySelectorAll('[role=option]')].find(node => node.textContent === name).click()
        await settlePalette()
      })
    }
    await choose('Activity')
    assert.equal(document.querySelector('.bt-product-side [aria-current=page]'), null)
    assert.equal(nav.querySelector('[aria-label=Activity]'), null)

    button('Search').focus()
    await act(async () => button('Search').click())
    const search = document.querySelector('[role=combobox]')
    assert.equal(document.activeElement, search)
    assert.deepEqual([...document.querySelectorAll('[role=option]')].map(node => node.textContent), ['Main', 'Activity', 'Settings'])
    assert.equal(document.getElementById(search.getAttribute('aria-activedescendant')).textContent, 'Main')
    const key = (target, value, modifiers = {}) => target.dispatchEvent(new window.KeyboardEvent('keydown', {
      key: value, bubbles: true, cancelable: true, ...modifiers,
    }))
    await act(async () => { key(document.body, 'h', { ctrlKey: true, shiftKey: true }) })
    assert.equal(historyToggle.getAttribute('aria-expanded'), 'false', 'the shortcut waits until the search dialog closes')
    await act(async () => { key(search, 'Enter'); await settlePalette() })
    assert.equal(document.querySelector('dialog'), null)
    assert.match(document.querySelector('.bt-product-side [aria-current=page]').textContent, /Main/u)
    await act(async () => { key(document.body, 'h', { ctrlKey: true, shiftKey: true }) })
    assert.equal(historyToggle.getAttribute('aria-expanded'), 'true')
    assert.equal(history.hidden, false)
    assert.equal(document.activeElement, history.querySelector('.bt-conversation-row'))
    await act(async () => history.querySelector('.bt-conversation-row').click())
    assert.equal(historyToggle.getAttribute('aria-expanded'), 'true', 'selecting a conversation keeps the drawer open')
    await act(async () => historyToggle.click())
    assert.equal(historyToggle.getAttribute('aria-expanded'), 'false')
    assert.equal(history.hidden, true)

    await act(async () => { key(document.body, 'k', { ctrlKey: true }) })
    const dialog = document.querySelector('dialog')
    assert.ok(dialog.open)
    await act(async () => {
      dialog.dispatchEvent(new window.Event('cancel', { cancelable: true }))
      await settlePalette()
    })
    assert.equal(document.querySelector('dialog'), null)

    await act(async () => { update({ modalOpen: true }); key(document.body, 'k', { ctrlKey: true }) })
    assert.equal(document.querySelector('dialog'), null)
    await act(async () => update({ modalOpen: false }))
    await choose('Settings')
    assert.match(document.querySelector('[role=alert]').textContent, /Settings unavailable/u)
    await act(async () => button('Dismiss').click())
    assert.equal(document.querySelector('[role=alert]'), null)

    const footer = document.querySelector('.bt-product-footer')
    assert.ok(!nav.contains(footer))
    assert.deepEqual([...footer.querySelectorAll('button')].map(item => item.getAttribute('aria-label')), ['Settings', 'Connectors', 'IM', 'Providers'])
    assert.deepEqual([...nav.querySelectorAll('.bt-sidebar-tools button')].map(item => item.getAttribute('aria-label') ?? item.textContent),
      ['Work directory', 'New conversation', 'Search'])
    const sidebarNew = nav.querySelector('.bt-sidebar-new')
    const islandNew = () => document.querySelector('.bt-island [data-page=new]')
    await act(async () => document.querySelector('.bt-island [data-page=main]').focus())
    assert.equal(islandNew().getAttribute('aria-label'), 'New conversation')
    await act(async () => { islandNew().click(); sidebarNew.click() })
    for (const button of [sidebarNew, islandNew()]) {
      assert.ok(button.disabled)
      assert.equal(button.getAttribute('aria-busy'), 'true')
    }
    await act(async () => sidebarNew.click())
    assert.equal(creates, 1)
    await act(async () => creation.reject(new Error('Cannot create conversation')))
    assert.equal(sidebarNew.disabled, false)
    assert.equal(islandNew().disabled, false)
    assert.equal(islandNew().hasAttribute('aria-busy'), false)
    assert.match(document.querySelector('[role=alert]').textContent, /Cannot create conversation/u)
    await act(async () => button('Dismiss').click())
    await act(async () => update({ canCreateConversation: false, work: true, connectLabel: 'Connect to Host' }))
    await act(async () => document.querySelector('.bt-island [data-page=main]').focus())
    assert.equal(document.querySelector('.bt-island').dataset.expanded, 'true')
    assert.equal(button('New conversation'), undefined)
    assert.equal(islandNew(), null)
    assert.equal(nav.querySelector('[aria-label="Connect to Host"]'), null)
    await choose('Connect to Host')
    assert.equal(connections, 1)
    assert.equal(nav.querySelector('[data-role-card=main]').getAttribute('aria-current'), null)
    await act(async () => update({ canCreateConversation: true, work: false }))

    await act(async () => historyToggle.click())
    const split = nav.querySelector('[role=separator]')
    const roles = document.getElementById(split.getAttribute('aria-controls'))
    const chats = nav.querySelector('.bt-sidebar-conversations')
    assert.match(roles.textContent, /MainWorker/u)
    assert.equal(chats.textContent, 'Last conversation')
    assert.equal(split.tabIndex, 0)
    const initial = split.getAttribute('aria-valuenow')
    for (const [command, value] of [['Home', '20'], ['ArrowUp', '20'], ['ArrowDown', '25'], ['End', '80'],
      ['ArrowDown', '80'], ['Enter', initial], ['ArrowUp', String(Number(initial) - 5)]]) {
      await act(async () => key(split, command))
      assert.equal(split.getAttribute('aria-valuenow'), value)
    }
    roles.scrollTop = 137
    chats.scrollTop = 505
    await act(async () => historyToggle.click())
    assert.equal(chats.hidden, true)
    assert.equal(chats.scrollTop, 505)
    await act(async () => historyToggle.click())
    assert.equal(chats.hidden, false)
    assert.equal(chats.scrollTop, 505)
    await show(false)
    assert.equal(nav.querySelector('[role=separator]'), null)
    assert.equal(document.querySelector('.bt-sidebar-roles').scrollTop, 0)
    for (const [label, page] of [['Settings', 'overview'], ['Connectors', 'connectors'], ['IM', 'im'], ['Providers', 'providers']]) {
      const target = button(label)
      assert.ok(target.title.includes(label))
      await act(async () => target.click())
      assert.deepEqual(opened.at(-1), { page, trigger: target })
      assert.equal(document.querySelector('[role=menu]'), null)
    }
    await show(true)
    assert.equal(document.querySelector('.bt-sidebar-roles').scrollTop, 137)
    assert.equal(document.querySelector('.bt-sidebar-conversations').scrollTop, 505)
    await show(true, false)
    await show()
    assert.equal(document.querySelector('.bt-sidebar-roles').scrollTop, 137)
    assert.equal(document.querySelector('.bt-sidebar-conversations').scrollTop, 505)
    assert.equal(document.querySelector('.bt-sidebar-split').getAttribute('aria-valuenow'), String(Number(initial) - 5))
    const account = button('Settings')
    await act(async () => key(account, 'F10', { shiftKey: true }))
    assert.equal(account.getAttribute('aria-expanded'), 'true')
    const menu = document.getElementById(account.getAttribute('aria-controls'))
    const menuItems = [...menu.querySelectorAll('[role=menuitem]')]
    assert.deepEqual(menuItems.map(item => item.textContent), ['Usage', 'Models and API keys', 'Connectors', 'IM', 'Automation tasks', 'Settings'])
    assert.equal(document.activeElement, menuItems[0])
    await act(async () => key(menuItems[0], 'ArrowDown'))
    assert.equal(document.activeElement, menuItems[1])
    await act(async () => key(menuItems[1], 'Escape'))
    assert.equal(account.getAttribute('aria-expanded'), 'false')
    assert.equal(document.activeElement, account)
    await act(async () => account.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    await act(async () => document.getElementById(account.getAttribute('aria-controls')).querySelectorAll('[role=menuitem]')[4].click())
    assert.deepEqual(opened.at(-1), { page: 'scheduled-tasks', trigger: account })
    await act(async () => button('Connectors').click())
    assert.deepEqual(opened.at(-1), { page: 'connectors', trigger: button('Connectors') })
    await act(async () => update({ settingsAvailable: false }))
    assert.equal(button('Settings'), undefined)
    assert.equal(button('Connectors'), undefined)

    await act(async () => update({ unread: 'private reply identifier', pending: 'private question identifier' }))
    await act(async () => document.querySelector('.bt-island [data-page=main]').focus())
    assert.equal(button('Conversation').getAttribute('aria-description'), 'Unread activity')
    assert.equal(button('Collaboration overview').getAttribute('aria-description'), 'Needs your decision')
    assert.doesNotMatch(document.querySelector('.bt-island').outerHTML, /private (reply|question) identifier/u)
    assert.equal(JSON.stringify(posted), JSON.stringify([{ sessionId: 'main', title: 'DS SuperAgent', body: 'Waiting for your answer' }]))
    assert.equal(badges.at(-1), 1)
    await act(async () => update({ unread: undefined, conversationUnread: true }))
    assert.ok(button('Conversations').querySelector('.bt-sidebar-conversation-unread'))
    assert.ok(button('Conversation').querySelector('.bt-island-dot'))
    window.localStorage.setItem('ds-superagent:notify', JSON.stringify({ enabled: false }))
    await act(async () => update({ pending: 'another question' }))
    assert.equal(posted.length, 1)
    window.localStorage.removeItem('ds-superagent:notify')
    await act(async () => update({ notificationScope: 'remote', unread: 'different history' }))
    assert.equal(posted.length, 1)
    assert.equal(document.querySelector('.bt-sidebar-roles').scrollTop, 0)
    assert.equal(document.querySelector('.bt-sidebar-conversations').scrollTop, 0)
    await act(async () => onOpenSession('main'))
    assert.match(document.querySelector('.bt-product-side [aria-current=page]').textContent, /Main/u)
    delete window.dsSuperagentApp.notify
    await act(async () => update({ pending: undefined, unread: 'new reply' }))
    assert.match(document.querySelector('.bt-toast[role=status]').textContent, /A new reply is waiting/u)
  } finally {
    await act(async () => root.unmount())
    for (const cleanup of cleanups.reverse()) cleanup?.()
    dom.window.close()
    for (const [name, descriptor] of [['window', windowDescriptor], ['document', documentDescriptor], ['IS_REACT_ACT_ENVIRONMENT', actDescriptor]]) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
  assert.equal(onOpenSession, undefined)
  assert.equal(badges.at(-1), 0)
})
