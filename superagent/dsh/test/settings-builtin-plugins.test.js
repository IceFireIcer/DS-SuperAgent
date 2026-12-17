import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const plugin = dirname(dirname(fileURLToPath(import.meta.url)))
const harness = process.env.DSH_HARNESS ?? join(plugin, 'dev', 'harness')
const requireHarness = createRequire(join(harness, 'package.json'))
const { JSDOM } = requireHarness('jsdom')

test('built-in plugin inventory reports only supplied approval and scope facts', async () => {
  const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  try {
    const React = requireHarness('react')
    const { createRoot } = requireHarness('react-dom/client')
    const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/settings-builtin-plugins.js')],
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
      external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'] })
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, { module, exports: module.exports,
      require: id => id === 'react' ? React : requireHarness(id), window: dom.window,
      document: dom.window.document, AbortController: globalThis.AbortController, console })
    const { BuiltinPluginSettings } = module.exports
    let inventoryCalls = 0
    const call = async (endpoint, payload) => {
      assert.equal(endpoint, 'builtin-plugins')
      assert.equal(payload.instanceId, 'personal')
      inventoryCalls++
      return { entries: [
        { id: '@deepseek-ai/search', name: 'Search', enabled: true, phase: 'active', approved: true, scope: 'Main' },
        { id: 'ds-superagent', name: 'SuperAgent', enabled: false, phase: 'failed' },
      ] }
    }
    const root = createRoot(dom.window.document.querySelector('#root'))
    try {
      await React.act(async () => root.render(React.createElement(BuiltinPluginSettings,
        { binding: { instanceId: 'personal' }, call })))
      const document = dom.window.document
      assert.equal(inventoryCalls, 1)
      assert.match(document.body.textContent, /Approval · Approved \/ Scope · Main/u)
      assert.match(document.body.textContent, /Approval · Not reported \/ Scope · Not reported/u)
      assert.equal(document.querySelectorAll('h3').length, 0, 'the inventory has no repeated page title')
      assert.equal(document.querySelectorAll('details').length, 2)
      assert.equal(document.querySelector('code').textContent, '@deepseek-ai/search')

      await React.act(async () => root.render(React.createElement(BuiltinPluginSettings,
        { binding: { instanceId: 'personal' }, call, readOnly: true })))
      assert.equal(inventoryCalls, 1, 'read-only navigation does not query local plugin inventory')
      assert.equal(document.querySelector('details'), null)
      assert.equal(document.querySelector('input, select, textarea'), null)
    } finally { await React.act(async () => root.unmount()) }
  } finally {
    dom.window.close()
    for (const [key, value] of Object.entries(previous)) {
      if (key === 'navigator') Object.defineProperty(globalThis, key, { configurable: true, value })
      else if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})
