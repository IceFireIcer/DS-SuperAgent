import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { handoffMain, waitForMainView } from '../src/startup-handoff.mjs'

function fixture(t) {
  const body = { dataset: {} }
  const selectors = new Map()
  const events = new Map()
  const frames = new Map()
  let observer
  let sequence = 0
  const document = {
    body, documentElement: {}, activeElement: body, hidden: false, hasFocus: () => true,
    querySelector: selector => selectors.get(selector)?.[0],
    querySelectorAll: selector => selectors.get(selector) ?? [],
  }
  function mount(selector) {
    const element = {
      visible: true, getClientRects: () => [{}], checkVisibility: () => element.visible,
      focus() { document.activeElement = element },
    }
    selectors.set(selector, [element])
    observer?.changed()
    return element
  }
  const context = {
    document, Date, setTimeout, clearTimeout, matchMedia: () => ({ matches: true }),
    window: {
      addEventListener(name, listener) { events.set(name, listener) },
      removeEventListener(name) { events.delete(name) },
    },
    requestAnimationFrame(callback) { frames.set(++sequence, callback); return sequence },
    cancelAnimationFrame(id) { frames.delete(id) },
    MutationObserver: class {
      constructor(callback) { this.changed = callback }
      observe(target, { attributeFilter }) {
        assert.equal(target, document.documentElement)
        for (const attribute of ['data-workbench-ready', 'data-main-input-ready', 'data-state', 'data-startup-pending']) {
          assert.ok(attributeFilter.includes(attribute))
        }
        observer = this
      }
      disconnect() { observer = undefined }
    },
  }
  const webContents = {
    focus: t.mock.fn(),
    executeJavaScript: async script => runInNewContext(script, context),
  }
  const main = { webContents, isVisible: () => true, isMinimized: () => false, isFocused: () => true, isEnabled: () => true }
  const screen = { close: t.mock.fn() }
  return {
    main, screen, document, mount, events,
    wait: signal => waitForMainView(webContents, signal),
    handoff: (current = () => true, foreground = () => true) => handoffMain(main, screen, current, foreground),
    unmount(selector) { selectors.delete(selector); observer?.changed() },
    frame() {
      for (const [id, callback] of Array.from(frames)) {
        frames.delete(id)
        callback()
      }
    },
    observing: () => Boolean(observer),
  }
}

const composer = '.bt-main-composer[data-main-input-ready] #main-message'
const questions = ':is(.bt-q-dock, [data-main-question][data-state="waiting"], [data-native-main-question])'
const controls = ':is(textarea, input, select, button):enabled:not([aria-disabled="true"])'
const landing = '[data-workbench-ready]'

for (const [name, marker, action] of [
  ['Main', composer, composer],
  ['waiting question', questions, `${questions} .bt-question-fields ${controls}`],
  ['prompt button', questions, `${questions} ${controls}`],
  ['collaboration', landing, '[data-workbench-ready="collaboration"] [data-collab-action]:enabled'],
  ['empty conversations', landing, `${landing} ${controls}`],
  ['the selected work', landing, '[data-workbench-ready="work"] [data-open-work][aria-current="true"]:enabled'],
]) {
  test(`${name} takes focus only after the ready page has painted`, async t => {
    const view = fixture(t)
    const pending = view.wait()
    const page = view.mount(marker)
    const expected = action === marker ? page : view.mount(action)
    if (marker === landing && !action.includes(controls)) view.mount(`${landing} ${controls}`)
    page.visible = false
    view.frame()
    assert.ok(view.observing())
    page.visible = true
    view.events.get('resize')()
    view.frame()
    assert.ok(view.observing())
    view.frame()
    const state = await pending
    assert.equal(state.ready, true)
    assert.equal(state.reducedMotion, true)
    assert.equal(view.events.size, 0)
    assert.equal(view.observing(), false)
    assert.equal(view.document.activeElement, view.document.body)
    if (marker === questions) view.mount(composer)
    await view.handoff()
    assert.equal(view.screen.close.mock.callCount(), 1)
    assert.equal(view.document.activeElement, expected)
  })
}

test('waiting longer than twenty seconds preserves the cover until the actual landing page paints', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const view = fixture(t)
  const pending = view.wait()
  let settled = false
  pending.then(() => { settled = true })
  view.frame()
  t.mock.timers.tick(20_001)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.ok(view.observing())
  view.mount('[data-startup-pending]')
  view.mount(composer)
  view.frame()
  view.frame()
  assert.ok(view.observing())
  view.unmount('[data-startup-pending]')
  view.frame()
  view.unmount(composer)
  view.frame()
  assert.ok(view.observing(), 'the provisional composer disappeared before the next frame')
  view.mount(landing)
  view.frame()
  view.frame()
  assert.equal((await pending).ready, true)
})

test('a native prompt alone can replace the composer and a hidden page needs no animation frame', async t => {
  const view = fixture(t)
  const pending = view.wait()
  view.document.hidden = true
  view.mount(questions)
  assert.equal((await pending).ready, true)
  assert.equal(view.events.size, 0)
  assert.equal(view.observing(), false)
})

test('user focus, a modal dialog and a disabled input take precedence over default focus', async t => {
  const view = fixture(t)
  const input = view.mount(composer)
  const chosen = {}
  view.document.activeElement = chosen
  await view.handoff()
  assert.equal(view.document.activeElement, chosen)
  view.document.activeElement = view.document.body
  const dialog = view.mount('[aria-modal="true"], dialog[open], [role="dialog"]')
  await view.handoff()
  assert.equal(view.document.activeElement, view.document.body)
  dialog.visible = false
  input.disabled = true
  await view.handoff()
  assert.equal(view.document.activeElement, view.document.body)
  input.disabled = false
  view.document.hasFocus = () => false
  await view.handoff()
  assert.equal(view.document.activeElement, view.document.body)
})

test('a background handoff releases the cover without raising, restoring, or focusing a window', async t => {
  for (const [flag, value] of [['isVisible', false], ['isMinimized', true], ['isFocused', false], ['isEnabled', false]]) {
    const view = fixture(t)
    view.main[flag] = () => value
    await view.handoff()
    assert.equal(view.screen.close.mock.callCount(), 1)
    assert.equal(view.main.webContents.focus.mock.callCount(), 0)
  }
  const view = fixture(t)
  await view.handoff(() => false)
  assert.equal(view.screen.close.mock.callCount(), 0, 'an obsolete or quitting attempt cannot uncover another page')
  await view.handoff(() => true, () => false)
  assert.equal(view.screen.close.mock.callCount(), 1)
  assert.equal(view.main.webContents.focus.mock.callCount(), 0)
})

test('page loss and abort settle the right attempt even when an old page responds late', async t => {
  const previous = fixture(t)
  const controller = new AbortController()
  const old = previous.wait(controller.signal)
  controller.abort()
  assert.equal(await old, undefined)
  const next = fixture(t)
  const pending = next.wait()
  previous.mount(composer)
  previous.frame()
  previous.frame()
  assert.ok(next.observing())
  next.events.get('pagehide')()
  assert.equal((await pending).ready, false)
  assert.equal(next.observing(), false)
  assert.equal(await next.wait(controller.signal), undefined)
  assert.equal(next.observing(), false)
  await assert.rejects(waitForMainView({ executeJavaScript: async () => { throw new Error('renderer stopped') } }), /renderer stopped/u)
})
