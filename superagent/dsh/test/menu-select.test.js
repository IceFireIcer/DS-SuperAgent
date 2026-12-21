import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h, createRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { MenuSelect, MENU_SELECT_CSS } from '../src/client/menu-select.js'
import { FieldRow } from '../src/client/product-settings-components.js'
import { CONVERSATION_CSS, SHELL_CSS } from '../src/client/styles.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

function mount(context) {
  const dom = new JSDOM('<!doctype html><main></main><button id="outside">Outside</button>')
  const { window } = dom
  const { document } = window
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    Object.assign(globalThis, previous)
    window.close()
  })
  const key = (key, init = {}) => act(async () => document.activeElement.dispatchEvent(
    new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })))
  return { document, window, key, render: element => act(async () => root.render(element)) }
}

test('a closed field can render without a browser viewport', () => {
  const html = renderToStaticMarkup(h(MenuSelect, { label: 'Provider', value: 'local', disabled: true,
    options: [{ value: 'local', label: 'Local' }], onChange: assert.fail }))
  const trigger = JSDOM.fragment(html).querySelector('button:disabled')
  assert.equal(trigger.getAttribute('aria-label'), 'Provider: Local')
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
})

test('a menu select opens from the keyboard and applies one checked choice', async context => {
  const { document, render, key } = mount(context)
  const changes = []
  const options = [{ value: 'local', label: 'Local' }, { value: 'remote', label: 'Remote only' },
    { value: 'auto', label: 'Auto' }]
  const ref = createRef()
  function Harness() {
    const [value, setValue] = useState('remote')
    return h(FieldRow, { label: 'Execution target', hint: 'Where to run', control: h(MenuSelect, {
      value, options, ref, autoFocus: true, onChange: next => { changes.push(next); setValue(next) },
    }) })
  }
  await render(h(Harness))
  const trigger = document.querySelector('button[aria-label="Execution target: Remote only"]')
  assert.equal(ref.current, trigger)
  assert.equal(document.activeElement, trigger)
  assert.equal(document.getElementById(trigger.getAttribute('aria-describedby')).textContent, 'Where to run')
  await key('ArrowDown')
  const menu = document.querySelector('[role="menu"][aria-label="Execution target"]')
  assert.ok(menu.querySelector('[aria-checked="true"] .bt-model-tick svg'))
  assert.equal(document.activeElement.textContent, 'Remote only')
  await key('a')
  assert.equal(document.activeElement.textContent, 'Auto')
  await key('l')
  assert.equal(document.activeElement.textContent, 'Local')
  await key('Enter')
  assert.deepEqual(changes, ['local'])
  assert.equal(trigger.getAttribute('aria-label'), 'Execution target: Local')
  assert.equal(document.activeElement, trigger)
  assert.equal(menu.getAttribute('aria-hidden'), 'true')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)) })
  assert.equal(document.querySelector('[role="menu"]'), null)
})

test('grouped choices flip at the viewport edge, skip disabled values and dismiss above the dialog', async context => {
  const { document, window, render, key } = mount(context)
  document.body.dataset.btMotion = 'quiet'
  const style = document.createElement('style')
  style.textContent = SHELL_CSS + CONVERSATION_CSS + MENU_SELECT_CSS
  document.head.append(style)
  const longLabel = 'Long'.repeat(40)
  const options = [{ value: 'off', label: 'Disabled', disabled: true, group: 'Unavailable' },
    ...Array.from({ length: 40 }, (_, value) => ({ value, label: value ? String(value) : longLabel, group: 'Available' }))]
  let escaped = 0
  await render(h('div', { role: 'dialog', 'aria-modal': true, onKeyDown: event => { if (event.key === 'Escape') escaped++ } },
    h(MenuSelect, { label: 'Model', value: 'off', options, onChange: assert.fail })))
  const trigger = document.querySelector('.bt-choice-trigger')
  trigger.getBoundingClientRect = () => ({ top: window.innerHeight - 40, bottom: window.innerHeight - 4,
    left: window.innerWidth - 100, right: window.innerWidth, width: 100 })
  const menu = await openMenu(trigger)
  assert.ok(menu.closest('[role=dialog]'))
  assert.equal(menu.style.bottom, '44px')
  assert.equal(Number.parseFloat(menu.style.left) + Number.parseFloat(menu.style.width), window.innerWidth - 8)
  assert.equal(menu.style.maxHeight, (window.innerHeight - 52) + 'px')
  assert.equal(window.getComputedStyle(menu).overflow, 'auto')
  assert.match(style.textContent, /[.]bt-menu[{][^}]*border-radius:var[(]--bt-radius-card[)]/)
  assert.equal(window.getComputedStyle(menu.querySelector('.bt-choice-label')).whiteSpace, 'normal')
  assert.ok(menu.classList.contains('bt-menu'))
  assert.ok(menu.querySelector('[role=group][aria-label="Available"]'))
  assert.ok(menu.querySelector('[role=separator]'))
  assert.ok(menu.querySelector('[aria-checked=true]:disabled'))
  assert.equal(document.activeElement.textContent, longLabel)
  await key('ArrowUp')
  assert.equal(document.activeElement.textContent, '39')
  await key('ArrowDown')
  assert.equal(document.activeElement.textContent, longLabel)
  await key('Escape')
  assert.equal(escaped, 0)
  assert.equal(document.activeElement, trigger)
  await key('Enter')
  await key('Tab')
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(document.activeElement, trigger)
  await openMenu(trigger)
  const outside = document.getElementById('outside')
  await act(async () => { outside.focus(); outside.click() })
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(document.activeElement, outside)
})

test('multiple choices keep the menu open, announce selections and preserve disabled members', async context => {
  const { document, render, key } = mount(context)
  const changes = []
  const options = [{ value: 'a', label: 'Locked', disabled: true }, { value: 'b', label: 'Files', detail: 'Read files' },
    { value: 'c', label: 'Search' }]
  function Harness() {
    const [value, setValue] = useState(['a'])
    return h(MenuSelect, { label: 'Members', value, options, multiple: true,
      onChange: next => {
        changes.push(next)
        if (changes.length > 1) setValue(next)
      } })
  }
  await render(h(Harness))
  const trigger = document.querySelector('[aria-label="Members: Locked"]')
  const menu = await openMenu(trigger)
  assert.equal(menu.getAttribute('aria-label'), 'Members')
  assert.equal(menu.querySelectorAll('[role=menuitemcheckbox]').length, 3)
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Files')
  assert.equal(document.activeElement.getAttribute('aria-description'), 'Read files')
  await key(' ')
  assert.equal(document.activeElement.getAttribute('aria-checked'), 'false')
  await key(' ')
  assert.equal(document.activeElement.getAttribute('aria-checked'), 'true')
  await chooseMenu(trigger, 'c')
  await chooseMenu(trigger, 'b')
  assert.deepEqual(changes, [['a', 'b'], ['a', 'b'], ['a', 'b', 'c'], ['a', 'c']])
  assert.equal(trigger.getAttribute('aria-label'), 'Members: Locked, Search')
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  assert.equal(menu.querySelectorAll('[aria-checked=true]').length, 2)
  await key('Escape')
  assert.equal(document.activeElement, trigger)
})
