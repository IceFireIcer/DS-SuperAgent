import assert from 'node:assert/strict'
import { createElement as h, act } from 'react'
import { JSDOM } from 'jsdom'
import { test } from 'node:test'
import { ConversationNav, conversationTitle } from '../src/client/conversation-nav.js'
import { DICTIONARY, installLocale } from '../src/client/i18n.js'
import { mountProduct } from './helpers/mount-product.js'

const scope = 'window-owner'
const conversations = () => [
  { conversationId: 'main', mainId: 'one', title: 'Same name', titleSource: 'manual', revision: 3 },
  { conversationId: 'second', mainId: 'two', title: 'Same name', titleSource: 'automatic', revision: 1 },
]
const contextMenu = (ui, node, clientX, clientY) => ui.act(async () => {
  const event = new ui.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY })
  node.dispatchEvent(event)
  assert.equal(event.defaultPrevented, true)
})
const rows = ui => [...ui.document.querySelectorAll('.bt-conversation-row')]
const more = ui => [...ui.document.querySelectorAll('.bt-conversation-more')]
const menu = ui => ui.document.querySelector('[role="menu"]:not([inert])')
const editor = ui => ui.document.querySelector('.bt-conversation-edit input')
const selection = ui => ui.document.querySelector('.bt-conversation-row[aria-current="page"]')
async function mounts(context, overrides, options) {
  const ui = await mountProduct(context, { ...options, responses: {
    'main-conversations': () => ({ scope, items: conversations() }), ...overrides,
  } })
  await ui.click(ui.findButton('Conversations'))
  return ui
}

async function mountConversationNav(context, props) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/', pretendToBeVisual: true })
  const { window } = dom
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  Object.assign(globalThis, globals)
  window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' })
  document.body.dataset.btMotion = 'quiet'
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  await act(async () => root.render(h(ConversationNav, props)))
  return { document, window, root }
}

for (const language of ['zh', 'zh-TW']) {
  test(`${language} localizes only default titles, including legacy placeholders`, t => {
    const dispose = installLocale({ register() {}, bind: () => key => DICTIONARY[language][key] ?? key })
    t.after(dispose)
    const localized = DICTIONARY[language]['New conversation']
    for (const title of ['Main conversation', 'New conversation', '']) {
      assert.equal(conversationTitle({ title }), localized)
      assert.equal(conversationTitle({ title, titleSource: 'placeholder' }), localized)
    }
    for (const title of ['Main conversation', 'New conversation', 'Rename', ' 用户原文 ']) {
      assert.equal(conversationTitle({ titleSource: 'manual', title }), title)
      assert.equal(conversationTitle({ titleSource: 'automatic', title }), title)
    }
  })
}

test('right click, More, and keyboard show one action set at the trigger and restore focus', async context => {
  const ui = await mounts(context)
  const [first, second] = rows(ui)
  const trigger = more(ui)[1]
  assert.equal(selection(ui), first)
  assert.equal(ui.findButton('New conversation', ui.document.querySelector('.bt-conversation-nav')), undefined)
  const verify = async target => {
    assert.deepEqual([...menu(ui).querySelectorAll('[role="menuitem"]')].map(button => button.textContent),
      ['Rename', 'Branch from last complete turn', 'Export as Markdown', 'Export as JSON', 'Copy conversation ID'])
    const action = ui.findButton('Rename')
    assert.equal(ui.document.activeElement, action)
    await ui.key(action, 'ArrowDown')
    assert.equal(ui.document.activeElement, ui.findButton('Branch from last complete turn'))
    await ui.key(ui.document.activeElement, 'ArrowDown')
    assert.equal(ui.document.activeElement, ui.findButton('Export as Markdown'))
    await ui.key(ui.document.activeElement, 'Escape')
    assert.equal(menu(ui), null)
    assert.equal(ui.document.activeElement, target)
    assert.equal(selection(ui), first)
  }
  const { innerWidth: w, innerHeight: h } = ui.window
  for (const [x, y] of [[1, 1], [w - 1, 1], [1, h - 1], [w - 1, h - 1]]) {
    await contextMenu(ui, second, x, y)
    const { left, width, top, bottom } = menu(ui).style
    assert.ok(parseFloat(left) >= 8 && parseFloat(left) + parseFloat(width) <= w - 8)
    assert.ok(y > h / 2 ? bottom && !top : top && !bottom)
    await verify(second)
  }
  await ui.click(trigger)
  await verify(trigger)
  await ui.key(second, 'ContextMenu')
  await verify(second)
  await ui.act(async () => second.dispatchEvent(new ui.window.KeyboardEvent('keydown', {
    key: 'F10', shiftKey: true, bubbles: true, cancelable: true,
  })))
  await verify(second)
  await ui.setWide(false)
  assert.equal(rows(ui).length, 0)
})

test('the native navigation drawer keeps all three menus and focus inside the dialog, including rapid reopen', async context => {
  const ui = await mounts(context, {}, { native: true, extensions(window) {
    window.matchMedia = () => ({ matches: false })
    const { document } = window
    const drawer = document.createElement('div')
    drawer.setAttribute('role', 'dialog')
    drawer.setAttribute('aria-modal', 'true')
    drawer.tabIndex = -1
    document.body.append(drawer)
    drawer.append(document.querySelector('main'))
    document.addEventListener('focusin', event => {
      if (!drawer.contains(event.target) || event.target.closest('[inert]')) drawer.focus()
    })
  } })
  const drawer = ui.document.querySelector('[role="dialog"]')
  const [selected, row] = rows(ui)
  const trigger = more(ui)[1]
  const keyboard = () => ui.act(async () => {
    row.focus()
    row.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
  })
  for (const [button, open] of [[row, keyboard], [trigger, () => ui.click(trigger)], [row, () => contextMenu(ui, row, 165, 300)]]) {
    await open()
    assert.ok(drawer.contains(menu(ui)))
    assert.ok(ui.document.activeElement === ui.findButton('Rename'))
    await ui.key(ui.document.activeElement, 'Escape')
    assert.ok(ui.document.activeElement === button)
    await open()
    assert.ok(ui.document.activeElement === ui.findButton('Rename'))
    await ui.click(ui.document.activeElement)
    assert.ok(ui.document.activeElement === editor(ui))
    await ui.key(editor(ui), 'Escape')
    assert.ok(ui.document.activeElement === button)
    assert.ok(selection(ui) === selected)
  }
  assert.equal(ui.requests.some(request => request.endpoint === 'main-conversation-rename'), false)
})

test('context menu gestures stay suppressed while a navigation write is pending', async context => {
  let finishWrite
  const write = new Promise(resolve => { finishWrite = resolve })
  const item = { conversationId: 'pending', mainId: 'main-pending', title: 'Pending', titleSource: 'manual', revision: 1,
    placement: { groupId: 'ungrouped', pinned: false, unread: false, through: 0, readingRevision: 0 } }
  const ui = await mountConversationNav(context, { wide: true, items: [item], selected: item.conversationId,
    organization: { revision: 0, view: 'grouped', groups: [
      { id: 'ungrouped', name: '', count: 1, visibleCount: 1, manual: false, collapsed: false },
    ] }, onSelect() {}, onRename: async () => ({ status: 'saved' }), onOrganize: () => write })
  const row = ui.document.querySelector('.bt-conversation-row')
  await act(async () => {
    row.focus()
    row.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
  })
  const pin = [...ui.document.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === 'Pin')
  assert.ok(pin)
  await act(async () => pin.click())
  const contextMenu = new ui.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
  row.dispatchEvent(contextMenu)
  assert.equal(contextMenu.defaultPrevented, true)
  assert.equal(ui.document.querySelector('.bt-conversation-menu:not([inert])'), null)
  finishWrite({ status: 'saved', savedRevision: 1 })
  await act(async () => { await write })
})

test('additional row actions keep their insertion order and receive the exact row from every menu trigger', async context => {
  const selected = []
  const items = [
    { conversationId: 'first', mainId: 'main-first', title: 'First', titleSource: 'manual', revision: 1,
      placement: { groupId: 'ungrouped', pinned: false, unread: false, through: 0, readingRevision: 0 } },
    { conversationId: 'target', mainId: 'main-target', title: 'Target', titleSource: 'manual', revision: 2,
      placement: { groupId: 'ungrouped', pinned: false, unread: false, through: 3, readingRevision: 1 } },
  ]
  const organization = { revision: 5, view: 'grouped', groups: [
    { id: 'ungrouped', name: '', count: 2, visibleCount: 2, manual: false, collapsed: false },
  ] }
  const ui = await mountConversationNav(context, { wide: true, items, selected: 'first', organization,
    onSelect() {}, onRename: async () => ({ status: 'saved' }), onOrganize: async () => ({ status: 'saved', savedRevision: 6 }),
    extraActions: () => [
      { id: 'branch', label: 'Create branch', onSelect: item => selected.push({ action: 'branch', item }) },
      { id: 'copy-id', label: 'Copy conversation ID', onSelect: item => selected.push({ action: 'copy', item }) },
    ] })
  const row = ui.document.querySelectorAll('.bt-conversation-row')[1]
  const moreButton = row.closest('.bt-conversation-tools').querySelector('.bt-conversation-more')
  const expected = ['Rename', 'Pin', 'Move to group', 'Mark as unread', 'Move up', 'Create branch', 'Copy conversation ID',
    'Archive', 'Move to Trash']
  const open = async method => act(async () => {
    if (method === 'more') moreButton.click()
    else if (method === 'pointer') row.dispatchEvent(new ui.window.MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 32, clientY: 64,
    }))
    else {
      row.focus()
      row.dispatchEvent(new ui.window.KeyboardEvent('keydown', {
        key: 'F10', shiftKey: true, bubbles: true, cancelable: true,
      }))
    }
  })
  for (const method of ['more', 'keyboard', 'pointer']) {
    await open(method)
    const popup = ui.document.querySelector('.bt-conversation-menu:not([inert])')
    assert.deepEqual([...popup.querySelectorAll('[role="menuitem"]')].map(item => item.textContent), expected)
    const target = method === 'more' ? moreButton : row
    await act(async () => ui.document.activeElement.dispatchEvent(new ui.window.KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    })))
    assert.equal(ui.document.querySelector('.bt-conversation-menu:not([inert])'), null)
    assert.equal(ui.document.activeElement, target)
  }
  await open('keyboard')
  const branch = [...ui.document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === 'Create branch')
  await act(async () => branch.click())
  assert.deepEqual(selected, [{ action: 'branch', item: items[1] }])
  assert.equal(ui.document.activeElement, row)
})

test('rename targets the unselected same-name row and preserves the draft through conflict review', async context => {
  const commands = []
  const ui = await mounts(context, { 'main-conversation-rename': command => {
    commands.push(command)
    const saved = commands.length > 1
    return { status: saved ? 'saved' : 'conflict', conversation: { ...conversations()[1], titleSource: 'manual',
      title: saved ? command.title : 'Renamed in Classic window', revision: saved ? 3 : 2 } }
  } })
  const [first, second] = rows(ui)
  await contextMenu(ui, second, 20, 60)
  await ui.click(ui.findButton('Rename'))
  assert.equal(ui.document.activeElement, editor(ui))
  assert.equal(editor(ui).value, 'Same name')
  await ui.fill(editor(ui), 'Draft')
  await ui.act(async () => editor(ui).dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
  assert.equal(commands.length, 0)
  await ui.key(editor(ui), 'Enter')
  assert.deepEqual(commands[0], { commandId: commands[0].commandId, instanceId: 'fixture', scope, conversationId: 'second',
    mainId: 'two', expectedRevision: 1, title: 'Draft' })
  assert.match(ui.document.querySelector('.bt-conversation-edit [role="alert"]').textContent, /Renamed in Classic window/u)
  assert.equal(editor(ui).value, 'Draft')
  assert.equal(selection(ui), first)
  await ui.click(ui.findButton('Save', ui.document.querySelector('.bt-conversation-edit')))
  assert.equal(commands[1].expectedRevision, 2)
  assert.notEqual(commands[1].commandId, commands[0].commandId)
  assert.equal(editor(ui), null)
  assert.equal(second.textContent, 'Draft')
  assert.equal(first.textContent, 'Same name')
  assert.equal(selection(ui), first)
  assert.equal(ui.document.activeElement, second)
  assert.equal(ui.requests.some(request => request.endpoint === 'send'), false)
})

test('cancel discards an edit, while a lost rename receipt retries its original command', async context => {
  const commands = []
  const ui = await mounts(context, { 'main-conversation-rename': command => {
    commands.push(command)
    if (commands.length === 1) throw Object.assign(new Error('Offline'), { code: 'NETWORK' })
    return { status: 'saved', savedRevision: 4, conversation: { ...conversations()[0], revision: 4, title: command.title } }
  } })
  const trigger = more(ui)[0]
  await ui.click(trigger)
  await ui.click(ui.findButton('Rename'))
  await ui.fill(editor(ui), 'Not saved')
  await ui.key(editor(ui), 'Escape')
  assert.equal(ui.document.activeElement, trigger)
  assert.equal(commands.length, 0)
  await ui.click(trigger)
  await ui.click(ui.findButton('Rename'))
  assert.equal(editor(ui).value, 'Same name')
  await ui.fill(editor(ui), '   ')
  assert.equal(ui.findButton('Save', ui.document.querySelector('.bt-conversation-edit')).disabled, true)
  await ui.fill(editor(ui), 'New name')
  await ui.key(editor(ui), 'Enter')
  assert.equal(editor(ui).value, 'New name')
  assert.equal(ui.document.querySelector('.bt-conversation-edit [role="alert"]').textContent, 'Offline')
  await ui.key(editor(ui), 'Enter')
  assert.equal(commands.length, 2)
  assert.deepEqual(commands[0], commands[1])
  assert.equal(rows(ui)[0].textContent, 'New name')
  assert.equal(ui.document.activeElement, trigger)
})

test('navigation isolates the selected logical Main from other users, stale history and read-only clients', async context => {
  const ui = await mounts(context, { history: ({ conversationId }) => ({ conversationId,
    messages: conversationId === 'main' ? [{ id: 'foreign', text: 'Mismatched history', role: 'user', sequence: 1 }] : [], works: [],
    conversation: { ...conversations()[1], revision: 0, title: 'Stale' } }) }, {
    connection: { connected: true, address: 'remote', capabilities: ['read'], client: { id: 'guest' } },
    extensions(window) {
      window.localStorage.setItem('ds-superagent-main-conversation:fixture', 'second')
      window.localStorage.setItem('ds-superagent-main-conversation:fixture:someone-else', 'second')
    },
  })
  assert.equal(selection(ui), rows(ui)[0])
  assert.equal(more(ui).length, 2)
  await ui.click(more(ui)[1])
  assert.equal(ui.findButton('Rename'), undefined)
  assert.equal(ui.document.activeElement, ui.findButton('Export as Markdown'))
  assert.match(menu(ui).textContent, /remote Host/u)
  await ui.key(ui.document.activeElement, 'Escape')
  assert.doesNotMatch(ui.document.body.textContent, /Mismatched history/u)
  await ui.click(rows(ui)[1])
  assert.equal(selection(ui).textContent, 'Same name')
  assert.equal(ui.window.localStorage.getItem(`ds-superagent-main-conversation:fixture:${scope}`), 'second')
  assert.equal(ui.requests.filter(request => request.endpoint === 'history').at(-1).payload.conversationId, 'second')
})

test('a delayed rename cannot replace the current title after visiting another conversation and returning', async context => {
  const pending = Promise.withResolvers()
  const ui = await mounts(context, { 'main-conversation-rename': () => pending.promise })
  await ui.click(more(ui)[0])
  await ui.click(ui.findButton('Rename'))
  await ui.fill(editor(ui), 'Old request')
  await ui.key(editor(ui), 'Enter')
  assert.equal(editor(ui).readOnly, true)
  await ui.click(rows(ui)[1])
  await ui.click(rows(ui)[0])
  await ui.act(async () => pending.resolve({ status: 'saved', savedRevision: 4,
    conversation: { ...conversations()[0], title: 'Old request', revision: 4 } }))
  assert.equal(selection(ui), rows(ui)[0])
  assert.equal(selection(ui).textContent, 'Same name')
  assert.equal(editor(ui), null)
  assert.equal(ui.requests.filter(request => request.endpoint === 'main-conversation-rename').length, 1)
})

test('loading another page merges logical identities and ignores stale row revisions', async context => {
  const ui = await mounts(context, { 'main-conversations': ({ after }) => after
    ? { scope, items: [{ ...conversations()[0], revision: 0, title: 'Old name' }, conversations()[1]] }
    : { scope, items: [conversations()[0]], cursor: 'next' } })
  assert.equal(rows(ui).length, 1)
  const nav = ui.document.querySelector('.bt-conversation-nav')
  await ui.click(ui.findButton('Load more', nav))
  assert.deepEqual(rows(ui).map(row => row.textContent), ['Same name', 'Same name'])
  assert.equal(ui.findButton('Load more', nav), undefined)
  assert.equal(ui.requests.filter(request => request.endpoint === 'main-conversations').at(-1).payload.after, 'next')
})

test('Classic returns to the selected logical Main on a later page despite another window changing selection', async context => {
  const key = `ds-superagent-main-conversation:fixture:${scope}`
  const ui = await mounts(context, {
    'main-conversations': ({ after }) => after ? { scope, items: [conversations()[1]] }
      : { scope, items: [conversations()[0]], cursor: 'next' },
    'classic-open': () => ({ sessionId: 'second-main', workspaceId: 'classic-workspace-fixture' }),
    'classic-close': () => ({ closed: true }),
  }, { native: true, extensions: window => window.localStorage.setItem(key, 'second') })
  assert.equal(selection(ui), rows(ui)[1])
  await ui.key(ui.findButton('Settings', ui.document.querySelector('.bt-product-footer')), 'ContextMenu')
  await ui.click(ui.findButton('Classic Agent mode'))
  ui.window.localStorage.setItem(key, 'main')
  await ui.click(ui.findButton('Back to DS SuperAgent'))
  assert.equal(selection(ui), rows(ui)[1])
  assert.equal(ui.requests.filter(request => request.endpoint === 'history').at(-1).payload.conversationId, 'second')
  assert.equal(ui.requests.some(request => request.endpoint === 'send'), false)
})
