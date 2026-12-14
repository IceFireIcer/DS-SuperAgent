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

test('capability settings save scoped rules, select work and display the recorded turn', async () => {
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
    const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/capability-settings.js')],
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
      external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'] })
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, { module, exports: module.exports,
      require: id => id === 'react' ? React : requireHarness(id), window: dom.window,
      document: dom.window.document, crypto: globalThis.crypto, console })
    const { CapabilitySettings } = module.exports
    const item = { id: 'cap-review', name: 'Review receipts', revision: 2,
      definition: { kind: 'skill', instructions: 'Check the receipt.' }, approved: true,
      bindings: [{ role: 'worker', workItemId: 'work-1', environmentId: 'env-1' }], policies: [] }
    const calls = []
    let current = structuredClone(item)
    const call = async (endpoint, payload) => {
      calls.push({ endpoint, payload: structuredClone(payload) })
      if (endpoint === 'capability-list') return { items: [structuredClone(current)] }
      if (endpoint === 'resource-list') return { items: [], cursor: undefined }
      if (endpoint === 'workspace-list') return { projects: [{ id: 'project-1', name: 'Finance' }], workspaces: [] }
      if (endpoint === 'capability-resolve') {
        const selected = current.selectedWorkItemIds?.includes(payload.scope.workItemId)
        return { statuses: [{ id: item.id, installed: true, enabled: true, authorized: true, loaded: false,
          policies: current.policies, ...(selected ? { turnId: 'turn-3', reason: 'budget', demand: 'user' } : { reason: 'manual' }) }] }
      }
      if (endpoint === 'capability-select') {
        current = { ...current, revision: current.revision + 1, selectedWorkItemIds: payload.enabled ? [payload.workItemId] : [] }
        return structuredClone(current)
      }
      if (endpoint === 'capability-policy') {
        current = { ...current, revision: current.revision + 1,
          policies: payload.enabled ? [...current.policies, payload.policy] : current.policies.filter(policy => JSON.stringify(policy) !== JSON.stringify(payload.policy)) }
        return structuredClone(current)
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`)
    }
    const root = createRoot(dom.window.document.querySelector('#root'))
    const click = async label => React.act(async () => {
      const button = [...dom.window.document.querySelectorAll('button')].find(entry => entry.textContent === label)
      assert.ok(button, `Missing ${label}`)
      assert.equal(button.disabled, false)
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
    const change = async (selector, value) => React.act(async () => {
      const input = dom.window.document.querySelector(selector)
      assert.ok(input, `Missing ${selector}`)
      input.value = value
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    try {
      await React.act(async () => root.render(React.createElement(CapabilitySettings,
        { binding: { instanceId: 'personal' }, call, works: [{ id: 'work-1', goal: 'Review' }],
          environments: [{ id: 'env-1', label: 'Local' }] })))
      const document = dom.window.document
      await change('select[aria-label="Capability"]', item.id)
      const modes = document.querySelector('select[aria-label="Loading mode"]')
      assert.deepEqual([...modes.options].map(option => option.textContent),
        ['Automatic', 'Disabled', 'Always load', 'Manual only', 'Task only'])
      assert.equal(modes.value, 'auto')
      await change('select[aria-label="Policy scope"]', 'project')
      await change('select[aria-label="Policy target"]', 'project-1')
      await change('select[aria-label="Loading mode"]', 'manual')
      await click('Save policy')
      const request = calls.find(entry => entry.endpoint === 'capability-policy')
      assert.deepEqual(request.payload.policy, { level: 'project', targetId: 'project-1', mode: 'manual' })
      assert.equal(request.payload.enabled, true)
      assert.equal(request.payload.id, item.id)
      assert.equal(request.payload.expectedRevision, 2)
      assert.match(document.body.textContent, /Project · Finance · Manual only/u)
      assert.match(document.body.textContent, /No matching turn/u)
      await change('select[aria-label="Work item"]', 'work-1')
      await click('Select for this work')
      const selection = calls.find(entry => entry.endpoint === 'capability-select').payload
      assert.deepEqual(selection, { instanceId: 'personal', commandId: selection.commandId, id: item.id,
        expectedRevision: 3, workItemId: 'work-1', enabled: true })
      assert.deepEqual(calls.findLast(entry => entry.endpoint === 'capability-resolve').payload.scope,
        { role: 'worker', workItemId: 'work-1' })
      assert.match(document.body.textContent, /turn-3/u)
      assert.match(document.body.textContent, /Context budget exceeded/u)
      await click('Clear selection')
      assert.equal(calls.findLast(entry => entry.endpoint === 'capability-select').payload.enabled, false)
      await click('Remove policy')
      assert.equal(calls.findLast(entry => entry.endpoint === 'capability-policy').payload.enabled, false)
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
