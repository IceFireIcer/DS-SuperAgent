import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { SuperagentAccountFooter } from '../src/client/product-account.js'

test('account shortcuts stay inside the active modal drawer and use the gear as the settings launcher', async context => {
  const { window } = new JSDOM('<body data-bt-motion="quiet"><div role="dialog" aria-modal="true"><footer></footer></div></body>')
  const { document } = window
  const drawer = document.querySelector('[role=dialog]')
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.querySelector('footer'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    Object.assign(globalThis, previous)
  })
  const visits = []
  const openSettings = (page, { trigger }) => visits.push({ page, trigger })
  await act(async () => root.render(h(SuperagentAccountFooter, { wide: true, openSettings })))
  const gear = drawer.querySelector('[aria-label="Settings"]')
  const key = (key, shiftKey = false) => act(async () => {
    document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
  })
  gear.focus()
  await key('F10', true)
  const menu = document.getElementById(gear.getAttribute('aria-controls'))
  assert.ok(drawer.contains(menu), 'the drawer must contain the menu for hit testing and focus containment')
  assert.equal(document.activeElement.textContent, 'Usage')
  await key('ArrowDown')
  assert.equal(document.activeElement.textContent, 'Models and API keys')
  await act(async () => document.activeElement.click())
  assert.deepEqual(visits, [{ page: 'models', trigger: gear }])
  assert.ok(document.activeElement === gear)
  assert.equal(document.querySelector('[role=menu]'), null)

  await act(async () => gear.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  assert.ok(drawer.contains(document.activeElement))
  await key('Escape')
  assert.ok(document.activeElement === gear)
  assert.equal(gear.getAttribute('aria-expanded'), 'false')
  assert.equal(visits.length, 1)

  drawer.removeAttribute('aria-modal')
  drawer.removeAttribute('role')
  await key('F10', true)
  assert.ok(document.querySelector('body > [role=menu]'))
  await key('Tab')
  assert.equal(document.querySelector('[role=menu]'), null)
})
