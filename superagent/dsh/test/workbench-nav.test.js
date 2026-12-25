import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkbenchNav, WORKBENCH_CSS } from '../src/client/workbench-nav.js'

async function mount(context, initial) {
  const { window } = new JSDOM('<main></main>', { url: 'https://workbench-nav.test/', pretendToBeVisual: true })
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

test('WorkbenchNav keeps the three primary pages stable and places one more trigger on the right', async context => {
  const calls = []
  const { document, entries, page } = await mount(context, { actions: baseActions(calls), current: 'main', title: 'A conversation title that remains available in the tooltip' })
  assert.deepEqual(entries(), ['main', 'work', 'health'])
  assert.equal(document.querySelector('.bt-island').dataset.expanded, 'false')
  assert.equal(page('main').getAttribute('aria-current'), 'page')
  assert.equal(page('main').getAttribute('aria-keyshortcuts'), 'Control+l Meta+l')
  assert.equal(page('health').getAttribute('aria-label'), 'Dashboard')
  assert.equal(document.querySelectorAll('.bt-pages [aria-haspopup=menu]').length, 1)
  assert.equal(document.querySelector('.bt-workbench-more').parentElement.className, 'bt-pages')
  assert.equal(document.querySelector('.bt-page-title').title, 'A conversation title that remains available in the tooltip')
  assert.match(WORKBENCH_CSS, /\.bt-pages\{[^}]*flex:1/u)
  assert.match(WORKBENCH_CSS, /@media\(max-width:1279px\)/u)
  assert.match(WORKBENCH_CSS, /\.bt-pages button:focus-visible[^}]*outline:2px solid var\(--bt-focus\)/u)
})

test('expanding on a compact icon keeps its button and hit position through the first click', async context => {
  const calls = []
  const actions = baseActions(calls)
  const { document, click, focus, move, page, entries, render } = await mount(context, { actions, current: 'main' })
  const island = document.querySelector('.bt-island')
  const more = document.querySelector('.bt-workbench-more')
  for (const allowed of [true, false]) {
    await render({ actions: allowed ? actions : { ...actions, createConversation: undefined } })
    for (const id of ['main', 'work', 'health']) {
      const button = page(id)
      const original = entries().indexOf(id) - (entries().length - 1) / 2
      await move(document.body, button.querySelector('svg'))
      assert.equal(island.dataset.expanded, 'true')
      assert.deepEqual(entries(), ['main', 'collaboration', 'work', 'health', ...(allowed ? ['new'] : [])])
      const offset = Number(island.style.getPropertyValue('--bt-island-shift'))
      assert.equal(entries().indexOf(id) - (entries().length - 1) / 2 + offset, original)
      assert.equal(page(id), button)
      assert.equal(document.querySelector('[role=tooltip]').textContent, button.getAttribute('aria-label'))
      await click(button)
      assert.deepEqual(calls.splice(0), [id])
      await move(button, document.body)
      assert.equal(island.dataset.expanded, 'true', 'focus remains in the island')
      await focus(more)
      assert.equal(island.dataset.expanded, 'false')
      assert.equal(document.querySelector('[role=tooltip]'), null)
    }
  }
})

test('focus and pointer share one hint and keep the island open until both leave', async context => {
  const calls = []
  const { document, click, focus, move, page, entries } = await mount(context, { actions: baseActions(calls), current: 'collaboration' })
  assert.equal(document.querySelector('.bt-page-location').textContent, 'Collaboration overview')
  assert.equal(document.querySelector('.bt-pages [aria-current]'), null)
  await focus(page('main'))
  assert.deepEqual(entries().map(id => page(id).getAttribute('aria-label')),
    ['Conversation', 'Collaboration overview', 'Work', 'Dashboard', 'New conversation'])
  assert.equal(page('collaboration').getAttribute('aria-current'), 'page')
  assert.equal(document.querySelector('[role=tooltip]').textContent, 'Conversation')
  await move(document.body, page('work'))
  assert.equal(document.querySelectorAll('[role=tooltip]').length, 1)
  assert.equal(document.querySelector('[role=tooltip]').textContent, 'Work')
  await focus(document.querySelector('.bt-workbench-more'))
  assert.equal(entries().length, 5)
  await move(page('work'), page('collaboration'))
  await click(page('collaboration'))
  await move(page('collaboration'), page('new'))
  await click(page('new'))
  assert.deepEqual(calls, ['collaboration', 'new'])
  await focus(document.querySelector('.bt-workbench-more'))
  await move(page('new'), document.body)
  assert.deepEqual(entries(), ['main', 'work', 'health'])
})

test('live status dots describe their meaning and clear, including a pinned Dashboard', async context => {
  const calls = []
  const { document, click, focus, page, render, key } = await mount(context, { actions: baseActions(calls), current: 'health' })
  const more = document.querySelector('.bt-workbench-more')
  await click(more)
  const row = document.querySelector('.bt-pages-menu [data-menu-action=health]')
  assert.equal(row.textContent, 'Dashboard')
  await click(row.nextElementSibling)
  assert.equal(row.nextElementSibling.getAttribute('aria-checked'), 'true')
  await key(row, 'Escape')
  assert.equal(document.activeElement, more)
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
  await click(more)
  await click(document.querySelector('[data-menu-action=health]'))
  assert.deepEqual(calls, ['health'])
})

const conversation = id => ({ key: id, item: { title: id, conversationId: id, mainId: 'main-' + id },
  access: { scope: 'local', instanceId: 'fixture' }, onRename: async () => {} })

test('the unified menu groups pages, extension views and authorized conversation actions', async context => {
  const calls = []
  const { document, click, key } = await mount(context, {
    actions: baseActions(calls), current: 'main', conversation: conversation('session-a'),
    views: {
      entries: [{ id: 'outline-view', label: 'Outline', pinned: false, active: true }],
      onOpen: id => calls.push('view:' + id), onPinnedChange: (id, pinned) => calls.push('pin:' + id + ':' + pinned),
    },
  })
  const more = document.querySelector('.bt-workbench-more')
  assert.equal(document.querySelector('.bt-pages [aria-current=page]').dataset.page, 'view:outline-view')
  assert.equal(document.querySelector('.bt-island [aria-current]'), null)
  await click(more)
  const menu = document.querySelector('.bt-pages-menu')
  assert.deepEqual([...menu.querySelectorAll('[role=group]')].map(node => node.getAttribute('aria-label')),
    ['Workspace pages', 'Views', 'Conversation actions'])
  assert.match(menu.textContent, /Export as Markdown.*Export as JSON/u)
  await click(menu.querySelector('[aria-label="Pin Outline"]'))
  await click(menu.querySelector('[data-menu-action="view:outline-view"]'))
  assert.deepEqual(calls, ['pin:outline-view:true', 'view:outline-view'])
  await click(more)
  await click(document.querySelector('[data-menu-action="rename"]'))
  assert.equal(document.activeElement.value, 'session-a')
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, more)
})

test('a menu action cannot run after its session binding changes', async context => {
  const { document, click, render } = await mount(context, {
    actions: baseActions([]), current: 'main', conversation: conversation('session-a'),
  })
  await click(document.querySelector('.bt-workbench-more'))
  const stale = document.querySelector('[data-menu-action="rename"]')
  assert.ok(stale)
  await render({ conversation: conversation('session-b') })
  assert.equal(document.querySelector('.bt-workbench-more').getAttribute('aria-expanded'), 'false')
  stale.click()
  assert.equal(document.querySelector('.bt-conversation-edit'), null)
})

test('Escape restores focus to the single more trigger and pinning stays in the menu', async context => {
  const calls = []
  const { document, click, key } = await mount(context, { actions: baseActions(calls), current: 'work' })
  const more = document.querySelector('.bt-workbench-more')
  await click(more)
  const checkbox = document.querySelector('.bt-pages-menu [role=menuitemcheckbox]')
  assert.ok(checkbox)
  await click(checkbox)
  assert.equal(checkbox.getAttribute('aria-checked'), 'true')
  await key(document.querySelector('.bt-pages-menu'), 'Escape')
  assert.equal(document.activeElement, more)
})
