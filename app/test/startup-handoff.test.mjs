import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { handoffMain, waitForMainView } from '../src/startup-handoff.mjs'

test('a cold overview becomes ready without a composer and takes focus only after handoff', async () => {
  const body = { dataset: {} }
  let observer
  let visible = false
  let loaded = false
  const overview = { getClientRects: () => visible ? [{}] : [] }
  const action = { ...overview, focus() { document.activeElement = action } }
  const document = {
    body, activeElement: body,
    querySelectorAll(selector) {
      if (selector === '[data-workbench-ready]' && loaded) return [overview]
      if (selector.includes('[data-collab-action]') && loaded) return [action]
      return []
    },
  }
  const context = {
    document, setTimeout, clearTimeout, getComputedStyle: () => ({ visibility: 'visible' }),
    matchMedia: () => ({ matches: true }),
    MutationObserver: class {
      constructor(callback) { this.changed = callback }
      observe(_node, { attributeFilter }) {
        assert.ok(attributeFilter.includes('data-workbench-ready'))
        observer = this
      }
      disconnect() { observer = undefined }
    },
  }
  const webContents = { executeJavaScript: async script => runInNewContext(script, context) }
  const pending = waitForMainView(webContents)
  assert.ok(observer)
  loaded = true
  observer.changed()
  assert.ok(observer, 'a hidden, mounted overview must not dismiss the launcher')
  visible = true
  observer.changed()
  const state = await pending
  assert.equal(observer, undefined)
  assert.equal(document.activeElement, body)
  const main = { webContents, isVisible: () => true, isMinimized: () => false }
  const start = { isFocused: () => false, isVisible: () => true, isMinimized: () => false }
  await handoffMain(main, start, state.reducedMotion, () => true)
  assert.equal(document.activeElement, action)
  const existing = {}
  document.activeElement = existing
  await handoffMain(main, start, state.reducedMotion, () => true)
  assert.equal(document.activeElement, existing)
})
