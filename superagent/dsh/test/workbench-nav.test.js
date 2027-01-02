import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkbenchNav, WORKBENCH_CSS } from '../src/client/workbench-nav.js'

async function mount(context, initial) {
  const { window } = new JSDOM('<main></main><button id="outside"></button>', { url: 'https://workbench-nav.test/', pretendToBeVisual: true })
  const { document } = window
  const globals = {
    window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  }
  const previous = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  Object.assign(globalThis, globals)
  window.HTMLElement.prototype.attachEvent = () => {}
  window.HTMLElement.prototype.detachEvent = () => {}
  window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' })
  const root = createRoot(document.querySelector('main'))
  const render = changes => act(async () => root.render(h(WorkbenchNav, { ...initial, ...changes })))
  const click = target => act(async () => { target.focus(); target.click() })
  const focus = target => act(async () => target.focus())
  const move = (from, to) => act(async () => {
    from.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true, relatedTarget: to }))
    to.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true, relatedTarget: from }))
  })
  const key = (target, value) => act(async () => target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: value, bubbles: true, cancelable: true,
  })))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  await render()
  const page = id => document.querySelector('.bt-pages [data-page="' + id + '"]')
  const entries = () => [...document.querySelectorAll('.bt-island [data-page]')].map(node => node.dataset.page)
  return { document, click, focus, key, move, render, page, entries }
}

function baseActions(calls) {
  return {
    openMain: () => calls.push('main'),
    openCollaboration: () => calls.push('collaboration'),
    openWork: () => calls.push('work'),
    openActivity: () => calls.push('activity'),
    openHealth: () => calls.push('health'),
    createConversation: () => calls.push('new'),
  }
}

test('WorkbenchNav keeps the three primary pages stable with no outside actions', async context => {
  const calls = []
  const { document, entries, page } = await mount(context, { actions: baseActions(calls), current: 'main', title: 'A conversation title that remains available in the tooltip' })
  assert.deepEqual(entries(), ['main', 'work', 'health'])
  assert.equal(document.querySelector('.bt-island').dataset.expanded, 'false')
  assert.equal(page('main').getAttribute('aria-current'), 'page')
  assert.equal(page('main').getAttribute('aria-keyshortcuts'), 'Control+l Meta+l')
  assert.equal(page('health').getAttribute('aria-label'), 'Dashboard')
  assert.equal(document.querySelector('.bt-pages [aria-haspopup=menu],.bt-workbench-more,.bt-page-extra'), null)
  assert.equal(document.querySelector('.bt-page-title').title, 'A conversation title that remains available in the tooltip')
  assert.match(WORKBENCH_CSS, /\.bt-pages\{[^}]*flex:1/u)
  assert.match(WORKBENCH_CSS, /mask-image:linear-gradient/u)
  assert.match(WORKBENCH_CSS, /-webkit-app-region:drag/u)
  assert.match(WORKBENCH_CSS, /-webkit-app-region:no-drag/u)
  assert.match(WORKBENCH_CSS, /\.bt-pages button:focus-visible[^}]*outline:2px solid var\(--bt-focus\)/u)
})

test('expanding around the three compact buttons keeps their order on every page', async context => {
  const { document, entries, page, focus, render } = await mount(context, {
    actions: baseActions([]), current: 'main', conversation: conversation('a'),
  })
  for (const current of ['main', 'work', 'health', 'collaboration', 'activity']) {
    await render({ current })
    const compact = entries().map(page)
    await focus(page('work'))
    assert.deepEqual(entries(), ['collaboration', 'main', 'work', 'health', 'new', 'actions', 'activity'])
    entries().slice(1, 4).forEach((id, index) => assert.equal(page(id), compact[index]))
    assert.equal(page(current).getAttribute('aria-current'), 'page')
    assert.equal(document.querySelector('.bt-island-track').scrollLeft, 0)
    await focus(document.querySelector('#outside'))
  }
})

test('the first click opens the hovered button and the edge controls scroll one seat at a time', async context => {
  const calls = []
  const { document, move, page, render, focus, click } = await mount(context, {
    actions: baseActions(calls), current: 'main', conversation: conversation('a'),
  })
  const track = document.querySelector('.bt-island-track')
  const work = page('work')
  await move(document.body, work)
  assert.equal(page('work'), work)
  await act(async () => work.dispatchEvent(new document.defaultView.MouseEvent('click', { bubbles: true, detail: 1 })))
  assert.deepEqual(calls, ['work'])
  const left = document.querySelector('[aria-label="Scroll left"]')
  const right = document.querySelector('[aria-label="Scroll right"]')
  await click(right)
  assert.equal(track.scrollLeft, 48)
  await render({ current: 'work' })
  assert.equal(track.scrollLeft, 48)
  await click(left)
  assert.equal(track.scrollLeft, 0)
  await click(left)
  assert.equal(track.scrollLeft, 96)
  assert.deepEqual(calls, ['work'])
  await focus(document.querySelector('#outside'))
  await move(left, document.body)
  await move(document.body, work)
  assert.equal(track.scrollLeft, 0)
  await render({ actions: { ...baseActions(calls), openActivity: undefined }, conversation: null })
  assert.equal(document.querySelector('.bt-island-scroll'), null)
})

test('three seats stay aligned when space or permissions limit the expanded row', async context => {
  const actions = baseActions([])
  const { document, focus, entries, page, render } = await mount(context, { current: 'health', actions })
  await resize(document, 400)
  await focus(page('health'))
  const track = document.querySelector('.bt-island-track')
  assert.equal(track.style.width, '144px')
  assert.deepEqual(entries().slice(0, 3), ['main', 'work', 'health'])
  await render({ actions: { ...actions, createConversation: undefined, openActivity: undefined } })
  await resize(document, 850)
  assert.equal(track.style.width, '144px')
  assert.deepEqual(entries(), ['main', 'work', 'health', 'collaboration'])
})

test('focus and pointer share one hint and keep the island open until both leave', async context => {
  const calls = []
  const { document, click, focus, move, page, entries } = await mount(context, { actions: baseActions(calls), current: 'collaboration' })
  assert.equal(document.querySelector('.bt-page-location').textContent, 'Collaboration overview')
  assert.equal(document.querySelector('.bt-pages [aria-current]'), null)
  await focus(page('main'))
  assert.deepEqual(entries().map(id => page(id).getAttribute('aria-label')),
    ['Collaboration overview', 'Conversation', 'Work', 'Dashboard', 'New conversation', 'Activity'])
  assert.equal(page('collaboration').getAttribute('aria-current'), 'page')
  assert.equal(document.querySelector('[role=tooltip]').textContent, 'Conversation')
  await move(document.body, page('work'))
  assert.equal(document.querySelectorAll('[role=tooltip]').length, 1)
  assert.equal(document.querySelector('[role=tooltip]').textContent, 'Work')
  await focus(document.querySelector('#outside'))
  assert.equal(entries().length, 6)
  await move(page('work'), page('collaboration'))
  await click(page('collaboration'))
  await move(page('collaboration'), page('new'))
  await click(page('new'))
  assert.deepEqual(calls, ['collaboration', 'new'])
  await focus(document.querySelector('#outside'))
  await move(page('new'), document.body)
  assert.deepEqual(entries(), ['main', 'work', 'health'])
})

async function resize(document, width) {
  const bar = document.querySelector('.bt-pages')
  Object.defineProperty(bar, 'clientWidth', { configurable: true, value: width })
  const view = document.defaultView
  await act(async () => view.dispatchEvent(new view.Event('resize')))
}

test('a narrow header anchors the current page or New and keeps the pinned views in the track', async context => {
  const calls = []
  const actions = baseActions(calls)
  const views = { entries: [{ id: 'outline', label: 'Long extension name', pinned: true }] }
  const { document, click, entries, focus, move, page, render } = await mount(context, {
    current: 'collaboration', title: 'A long conversation title', actions, views,
  })
  const title = document.querySelector('.bt-page-title')
  Object.defineProperty(title, 'scrollWidth', { value: 600 })
  await resize(document, 500)
  assert.deepEqual(entries(), ['main', 'work', 'health'])
  await resize(document, 475)
  const island = document.querySelector('.bt-island')
  const track = island.querySelector('.bt-island-track')
  const outside = document.querySelector('#outside')
  assert.equal(island.dataset.narrow, 'true')
  assert.deepEqual(entries(), ['collaboration', 'new'])
  assert.equal(page('view:outline'), null)
  for (const id of ['collaboration', 'new']) {
    const button = page(id)
    await move(document.body, button)
    assert.equal(island.dataset.overflow, 'true')
    assert.equal(track.scrollLeft, 0)
    assert.equal(page(id), button)
    await click(button)
    await focus(outside)
    await move(button, document.body)
    assert.equal(track.scrollLeft, 0)
  }
  assert.deepEqual(calls, ['collaboration', 'new'])
  await render({ actions: { ...actions, createConversation: undefined } })
  assert.deepEqual(entries(), ['collaboration'])
  await focus(page('collaboration'))
  assert.deepEqual(entries().slice(0, 2), ['collaboration', 'main'])
  await focus(outside)
  await resize(document, 840)
  assert.deepEqual(entries(), ['main', 'work', 'health'])
  await focus(page('main'))
  assert.equal(page('view:outline').getAttribute('aria-label'), 'Long extension name')
})

test('keyboard and wheel wrap a single set of buttons and keep the focused target in view', async context => {
  const calls = []
  const { document, entries, focus, key, page, render } = await mount(context, { current: 'work', actions: baseActions(calls) })
  await resize(document, 270)
  const track = document.querySelector('.bt-island-track')
  const view = document.defaultView
  const wheel = async (deltaX, deltaY = 0) => {
    const event = new view.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX, deltaY })
    await act(async () => track.dispatchEvent(event))
    assert.ok(event.defaultPrevented)
  }
  const check = id => {
    assert.equal(document.activeElement, page(id))
    const left = entries().indexOf(id) * 48 - track.scrollLeft
    assert.ok(left >= 0 && left + 48 <= Number.parseFloat(track.style.width))
    assert.equal(document.querySelector('[role=tooltip]').firstChild.textContent, page(id).getAttribute('aria-label'))
  }
  await focus(page('work'))
  assert.deepEqual(entries(), ['work', 'new', 'collaboration', 'main', 'health', 'activity'])
  check('work')
  for (const [value, id] of [['End', 'activity'], ['ArrowRight', 'work'], ['ArrowLeft', 'activity'], ['Home', 'work']]) {
    await key(document.activeElement, value)
    check(id)
  }
  await wheel(-80)
  assert.equal(track.scrollLeft, 192)
  check('activity')
  await wheel(0, 80)
  assert.equal(track.scrollLeft, 0)
  check('work')
  await focus(page('main'))
  for (const value of ['Enter', ' ', 'ArrowRight']) {
    await act(async () => page('main').dispatchEvent(new view.KeyboardEvent('keydown', {
      key: value, bubbles: true, cancelable: true, isComposing: true,
    })))
  }
  check('main')
  assert.deepEqual(calls, [])
  await key(page('main'), 'Enter')
  await key(page('main'), ' ')
  assert.deepEqual(calls, ['main', 'main'])
  await render({ conversationCreating: true })
  await key(page('main'), 'Home')
  await key(page('work'), 'ArrowRight')
  check('collaboration')
  await focus(document.querySelector('#outside'))
  assert.deepEqual(entries(), ['work', 'new'])
  assert.equal(document.querySelector('[role=tooltip]'), null)
})

test('the selected extension retains one target and caption buttons keep their own space', async context => {
  const { document, entries, page, focus } = await mount(context, { current: 'main', actions: baseActions([]),
    views: { entries: [{ id: 'outline', label: 'Outline', pinned: true, active: true }] } })
  const frame = document.querySelector('[data-window-drag]')
  frame.getBoundingClientRect = () => ({ top: 0, bottom: 54, right: 1000 })
  Object.defineProperty(document.defaultView.navigator, 'windowControlsOverlay', { configurable: true, value: {
    visible: true, getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 862, height: 40 }),
  } })
  await resize(document, 270)
  assert.equal(frame.style.getPropertyValue('--bt-caption-inset'), '138px')
  assert.deepEqual(entries(), ['view:outline', 'new'])
  await focus(page('view:outline'))
  assert.equal(document.querySelectorAll('[data-page="view:outline"]').length, 1)
  assert.equal(page('view:outline').getAttribute('aria-current'), 'page')
  frame.getBoundingClientRect = () => ({ top: 40, bottom: 94, right: 1000 })
  await resize(document, 850)
  assert.equal(frame.style.getPropertyValue('--bt-caption-inset'), '0px')
  assert.equal(document.querySelector('.bt-page-extra'), null)
  assert.deepEqual(entries().slice(0, 5), ['collaboration', 'main', 'work', 'health', 'new'])
  assert.equal(entries()[5], 'view:outline')
  assert.equal(document.activeElement, page('view:outline'))
})

test('the Work seat previews pending objects in place and rechecks their exact version before navigation', async context => {
  const calls = []
  let items = [
    { key: 'question:1', kind: 'question', title: 'Build', source: 'Desktop', description: 'Which folder?' },
    { key: 'review:2:v1', kind: 'result', title: 'Build', source: 'Lab', description: 'Report A' },
  ]
  const workInbox = { identity: 'one', position: 1, read: async () => items, open: item => calls.push(item.key) }
  const { document, focus, page, key, move, click, render, entries } = await mount(context,
    { current: 'main', actions: baseActions(calls), workInbox })
  const work = page('work')
  const trigger = () => document.querySelector('[data-pending-work]')
  const rows = () => [...document.querySelectorAll('[data-work-inbox] button')]
  assert.deepEqual(entries(), ['main', 'work', 'health'])
  assert.equal(trigger().textContent, '2')
  await move(document.body, work)
  assert.match(rows()[0].textContent, /Desktop.*Which folder/u)
  await focus(work)
  await key(work, 'ArrowDown')
  assert.equal(document.activeElement, rows()[0])
  await key(rows()[0], 'Escape')
  assert.equal(document.activeElement, work)
  assert.equal(rows().length, 0)
  await key(work, 'ArrowRight')
  assert.equal(document.activeElement, page('health'))
  await key(page('health'), 'ArrowLeft')
  assert.equal(document.activeElement, work)
  await click(trigger())
  items = [{ ...items[1], key: 'review:2:v2', description: 'Report B' }]
  await click(rows()[1])
  assert.deepEqual(calls, [])
  assert.equal(trigger().textContent, '1')
  assert.match(rows()[0].textContent, /Report B/u)
  await click(rows()[0])
  await click(work)
  assert.deepEqual(calls, ['review:2:v2', 'work'])
  await render({ workInbox: { ...workInbox, identity: 'two', read: async () => [] } })
  assert.equal(trigger(), null)
  assert.equal(rows().length, 0)
})

test('Work shows the decision count in place, then returns to a general alert or clears', async context => {
  const { document, focus, page, render } = await mount(context, { actions: baseActions([]), current: 'work' })
  const work = page('work')
  const track = document.querySelector('.bt-island-track')
  const offset = () => track.style.getPropertyValue('--bt-current-offset')
  assert.equal(offset(), '0px')
  await focus(work)
  await render({ workPending: true, decisionCount: 105 })
  assert.equal(document.activeElement, work)
  assert.equal(offset(), '0px')
  assert.equal(work.querySelector('.bt-island-dot').textContent, '99+')
  assert.equal(work.getAttribute('aria-description'), 'Pending decisions · 105')
  assert.match(document.querySelector('[role=tooltip]').textContent, /Pending decisions · 105/u)
  await render({ workPending: true })
  assert.equal(work.querySelector('.bt-island-dot').textContent, '')
  assert.equal(work.getAttribute('aria-description'), 'Needs attention')
  await render({})
  assert.equal(work.querySelector('.bt-island-dot'), null)
  assert.equal(work.getAttribute('aria-description'), null)
  assert.equal(document.querySelector('[role=tooltip]').textContent, 'Work')
})

test('live status dots describe their meaning and clear, including a pinned Dashboard', async context => {
  const calls = []
  const { document, click, focus, page, render, key } = await mount(context, { actions: baseActions(calls), current: 'health' })
  await focus(page('health'))
  await key(page('health'), 'ContextMenu')
  await click(document.querySelector('.bt-pages-menu [role=menuitemcheckbox]'))
  await key(page('health'), 'ContextMenu')
  const checkbox = document.querySelector('.bt-pages-menu [role=menuitemcheckbox]')
  assert.equal(checkbox.getAttribute('aria-checked'), 'true')
  await key(checkbox, 'Escape')
  assert.equal(document.activeElement, page('health'))
  await render({ unread: true, pending: true, workPending: true, healthLabel: 'Device offline' })
  assert.equal(document.querySelectorAll('.bt-pages [data-page=health]').length, 1)
  assert.equal(document.querySelector('.bt-health-button'), null)
  assert.equal(page('health').getAttribute('aria-current'), 'page')
  await focus(page('health'))
  assert.match(document.querySelector('[role=tooltip]').textContent, /Device offline/u)
  const statuses = { main: 'Unread activity', collaboration: 'Needs your decision', work: 'Needs attention', health: 'Device offline' }
  for (const [id, description] of Object.entries(statuses)) {
    assert.equal(page(id).getAttribute('aria-description'), description)
    assert.equal(page(id).querySelector('.bt-island-dot').getAttribute('aria-hidden'), 'true')
  }
  await render({})
  assert.equal(document.querySelector('.bt-island-dot,.bt-island [aria-description]'), null)
  assert.equal(document.querySelector('[role=tooltip]').textContent, 'Dashboard')
  await click(page('health'))
  assert.deepEqual(calls, ['health'])
})

const conversation = id => ({ key: id, item: { title: id, conversationId: id, mainId: 'main-' + id },
  access: { scope: 'local', instanceId: 'fixture' }, onRename: async () => {} })

test('extensions have direct buttons and their own pin menu separate from authorized actions', async context => {
  const calls = []
  const { document, click, key, focus, page } = await mount(context, {
    actions: baseActions(calls), current: 'main', conversation: conversation('session-a'),
    views: {
      entries: [{ id: 'outline-view', label: 'Outline', pinned: false, active: true }],
      onOpen: id => calls.push('view:' + id), onPinnedChange: (id, pinned) => calls.push('pin:' + id + ':' + pinned),
    },
  })
  await focus(page('main'))
  const extension = page('view:outline-view')
  assert.equal(extension.getAttribute('aria-current'), 'page')
  await act(async () => extension.dispatchEvent(new document.defaultView.MouseEvent('contextmenu', { bubbles: true })))
  await click(document.querySelector('[aria-label="Pin Outline"][role=menuitemcheckbox]'))
  await click(extension)
  assert.deepEqual(calls, ['pin:outline-view:true', 'view:outline-view'])
  const more = page('actions')
  await click(more)
  const menu = document.querySelector('.bt-pages-menu')
  assert.match(menu.textContent, /Export as Markdown.*Export as JSON/u)
  assert.equal(menu.querySelector('[data-page]'), null)
  await click(document.querySelector('[data-menu-action="rename"]'))
  assert.equal(document.activeElement.value, 'session-a')
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, more)
})

test('a menu action cannot run after its session binding changes', async context => {
  const { document, click, render, focus, page } = await mount(context, {
    actions: baseActions([]), current: 'main', conversation: conversation('session-a'),
  })
  await focus(page('main'))
  await click(page('actions'))
  const stale = document.querySelector('[data-menu-action="rename"]')
  assert.ok(stale)
  await render({ conversation: conversation('session-b') })
  assert.equal(document.querySelector('.bt-pages-menu'), null)
  stale.click()
  assert.equal(document.querySelector('.bt-conversation-edit'), null)
})
