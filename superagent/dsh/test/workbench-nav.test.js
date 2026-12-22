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
  return { document, click, key, render }
}

function baseActions(calls) {
  return {
    openMain: () => calls.push('main'),
    openCollaboration: () => calls.push('collaboration'),
    openWork: () => calls.push('work'),
    openActivity: () => calls.push('activity'),
    openHealth: () => calls.push('health'),
  }
}

test('WorkbenchNav keeps the three primary pages stable and places one more trigger on the right', async context => {
  const calls = []
  const { document } = await mount(context, { actions: baseActions(calls), current: 'main', title: 'A conversation title that remains available in the tooltip' })
  assert.deepEqual([...document.querySelectorAll('.bt-pages [data-page]')].map(node => node.dataset.page),
    ['main', 'collaboration', 'work'])
  assert.equal(document.querySelectorAll('.bt-pages [aria-haspopup=menu]').length, 1)
  assert.equal(document.querySelector('.bt-workbench-more').parentElement.className, 'bt-pages')
  assert.equal(document.querySelector('.bt-page-title').title, 'A conversation title that remains available in the tooltip')
  assert.match(WORKBENCH_CSS, /\.bt-pages\{[^}]*flex:1/u)
  assert.match(WORKBENCH_CSS, /@media\(max-width:1279px\)/u)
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
