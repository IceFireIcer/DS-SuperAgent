import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { chooseMenu } from './helpers/menu-select.js'

const plugin = dirname(dirname(fileURLToPath(import.meta.url)))
const harness = process.env.DSH_HARNESS ?? join(plugin, 'dev', 'harness')
const requireHarness = createRequire(join(harness, 'package.json'))
const { JSDOM } = requireHarness('jsdom')

test('computer control mounts dependent controls only while enabled and restores focus when disabled', async () => {
  const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const scheduled = []
  const originalSetTimeout = dom.window.setTimeout
  const originalClearTimeout = dom.window.clearTimeout
  dom.window.setTimeout = callback => { scheduled.push(callback); return scheduled.length }
  dom.window.clearTimeout = () => {}
  try {
    const React = requireHarness('react')
    const { createRoot } = requireHarness('react-dom/client')
    const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/product-computer-settings.js')],
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
      external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'] })
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, { module, exports: module.exports,
      require: id => id === 'react' ? React : requireHarness(id), window: dom.window,
      document: dom.window.document, setTimeout, clearTimeout, console })
    const { ProductComputerSettings } = module.exports
    const off = { available: true, enabled: false, provider: 'off', apps: [] }
    let status = off
    let delayedPoll
    const calls = []
    const call = async (endpoint, payload) => {
      calls.push({ endpoint, payload })
      if (endpoint === 'computer-status') return delayedPoll?.promise ?? structuredClone(status)
      if (endpoint === 'computer-policy' && payload.operation === 'enable') {
        status = payload.enabled ? { available: true, enabled: true, provider: 'ready',
          apps: [{ id: 'editor', name: 'Editor', level: 'view' }],
          lease: { id: 'lease-one', workItemId: 'internal-work-id', state: 'human', level: 'view',
            app: { name: 'Editor' }, screenshot: null } } : off
        return structuredClone(status)
      }
      if (endpoint === 'computer-policy' && payload.operation === 'apps') {
        return { ...status, discovered: [{ id: 'editor', name: 'Editor' },
          { id: 'editor-long', name: 'Editor ' + 'long '.repeat(20).trim() }] }
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`)
    }
    const root = createRoot(dom.window.document.querySelector('#root'))
    const clickNode = async node => React.act(async () => { node.focus(); node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
    const click = async label => React.act(async () => {
      const button = [...dom.window.document.querySelectorAll('button')].find(entry => entry.getAttribute('aria-label') === label
        || entry.textContent === label)
      assert.ok(button, `Missing ${label}`)
      assert.equal(button.disabled, false)
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
    try {
      await React.act(async () => root.render(React.createElement(ProductComputerSettings,
        { binding: { instanceId: 'personal' }, call })))
      const document = dom.window.document
      const toggle = document.querySelector('[role="switch"]')
      assert.ok(toggle)
      assert.equal(document.querySelector('select, input, textarea'), null)
      assert.equal(document.querySelectorAll('button').length, 1)
      await click('Enable computer control')
      assert.equal(toggle.getAttribute('aria-checked'), 'true')
      assert.match(document.body.textContent, /Allowed applications/u)
      assert.match(document.body.textContent, /Current computer session/u)
      assert.match(document.body.textContent, /Human control/u)
      assert.doesNotMatch(document.body.textContent, /internal-work-id|No current computer session/u)
      assert.match(document.body.textContent, /Release control.*Stop/u)
      assert.match(document.body.textContent, /Editor.*View only.*Revoke/u)
      const appSelect = document.querySelector('button[aria-label^="Running application:"]')
      assert.equal(appSelect.disabled, true)
      await click('Refresh applications')
      assert.equal(appSelect.dataset.value, '')
      const access = document.querySelector('button[aria-label^="Access level:"]')
      assert.equal(access.disabled, true)
      await chooseMenu(appSelect, 'editor-long', clickNode)
      assert.match(appSelect.title, /Editor long/u)
      assert.equal(access.dataset.value, 'view')
      status = { ...status, lease: null, pending: [{ appName: 'Editor', appId: 'editor', action: 'click',
        operationId: 'internal-operation-id', recordedAt: 1234 }] }
      await React.act(async () => scheduled.at(-1)())
      assert.match(document.body.textContent, /No current computer session/u)
      assert.match(document.body.textContent, /Pending computer actions.*Editor.*Click.*Review on this computer/u)
      assert.doesNotMatch(document.body.textContent, /internal-operation-id|Release control/u)
      assert.ok(![...document.querySelectorAll('h3')].some(title => title.textContent === 'Current computer session'))
      appSelect.focus()
      status = off
      assert.ok(scheduled.length)
      await React.act(async () => {
        scheduled.at(-1)()
        await new Promise(resolve => setImmediate(resolve))
      })
      assert.equal(document.querySelector('button[aria-label^="Running application:"], input, textarea'), null)
      assert.equal(document.querySelectorAll('button').length, 1)
      assert.equal(document.activeElement, document.querySelector('[role="switch"]'))
      await click('Enable computer control')
      assert.equal(document.querySelector('button[aria-label^="Running application:"]').dataset.value, '')
      delayedPoll = Promise.withResolvers()
      const stale = structuredClone(status)
      scheduled.at(-1)()
      toggle.focus()
      await click('Enable computer control')
      assert.equal(calls.at(-1).payload.enabled, false)
      await React.act(async () => delayedPoll.resolve(stale))
      assert.equal(toggle.getAttribute('aria-checked'), 'false')
      assert.equal(document.activeElement, toggle)
      assert.equal(document.querySelectorAll('button, input, textarea').length, 1)
      assert.doesNotMatch(document.body.textContent, /Editor|Human control|Browser/u)
    } finally { await React.act(async () => root.unmount()) }
  } finally {
    dom.window.setTimeout = originalSetTimeout
    dom.window.clearTimeout = originalClearTimeout
    dom.window.close()
    for (const [key, value] of Object.entries(previous)) {
      if (key === 'navigator') Object.defineProperty(globalThis, key, { configurable: true, value })
      else if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})
