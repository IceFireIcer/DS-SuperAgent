import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { chooseMenu, openMenu } from './helpers/menu-select.js'
import { mountProduct } from './helpers/mount-product.js'
import { capabilitySettingsZh, capabilitySettingsZhTW } from '../src/client/capability-settings-i18n.js'

const plugin = dirname(dirname(fileURLToPath(import.meta.url)))
const harness = process.env.DSH_HARNESS ?? join(plugin, 'dev', 'harness')
const requireHarness = createRequire(join(harness, 'package.json'))
const { JSDOM } = requireHarness('jsdom')

test('capability translations preserve names and scope placeholders in both Chinese locales', () => {
  const placeholders = text => text.match(/\{\w+\}/gu)?.sort() ?? []
  for (const dictionary of [capabilitySettingsZh, capabilitySettingsZhTW]) {
    for (const key of ['No capabilities yet.', 'Access for {name}', 'Approval · {approval} / Scope · {scope}',
      'Save as new capability', 'New mode', 'Review on this computer']) assert.ok(dictionary[key], key)
    for (const [key, value] of Object.entries(dictionary)) {
      assert.deepEqual(placeholders(value), placeholders(key), key)
    }
  }
})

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
      document: dom.window.document, crypto: globalThis.crypto, console, setTimeout, clearTimeout })
    const { CapabilitySettings } = module.exports
    const item = { id: 'cap-review', name: 'Review receipts', revision: 2,
      definition: { kind: 'skill', instructions: 'Check the receipt.' }, approved: true,
      bindings: [{ role: 'worker', workItemId: 'work-1', environmentId: 'env-1' }], policies: [] }
    const calls = []
    let current = structuredClone(item)
    let staleBinding = false
    let conflictOnSave = false
    const extension = { id: 'ext', revision: 2, purpose: 'Inspect the report', permissions: ['read'], requiresRestart: false,
      candidate: { kind: 'agent-plugin', source: 'npm', name: 'test-extension', version: '1.0.0', dependencies: [] },
      decision: 'pending', environment: 'workspace', stages: { installation: 'blocked', enablement: 'pending',
        resourceGrant: 'pending', actionGrant: 'pending' } }
    let savedPayload
    const call = async (endpoint, payload) => {
      calls.push({ endpoint, payload: structuredClone(payload) })
      if (endpoint === 'capability-list') return { items: current ? [structuredClone(current)] : [] }
      if (endpoint === 'capability-preview') {
        const change = payload.change
        if (change.endpoint === 'capability-request-review') return { id: extension.id, revision: extension.revision,
          reviewKey: 'request-review', request: extension, rows: [] }
        const scope = change.scope ?? { role: 'worker' }
        return { id: change.id, revision: change.expectedRevision, reviewKey: 'preview-' + change.expectedRevision,
          rows: [{ scope, id: change.id, name: item.name, effect: 'removed',
            before: { approved: true, bound: true, discoverable: true }, after: { approved: true, bound: false, reason: 'binding' } }] }
      }
      if (endpoint === 'capability-bind') {
        assert.equal(payload.reviewKey, 'preview-' + payload.expectedRevision)
        if (staleBinding) {
          staleBinding = false
          current.revision++
          throw Object.assign(new Error('Access changed.'), { code: 'CAPABILITY_REVISION_CONFLICT' })
        }
        current = { ...current, revision: current.revision + 1, bindings: payload.enabled ? [payload.scope] : [] }
        return structuredClone(current)
      }
      if (endpoint === 'capability-request-list') return { requests: payload.instanceId === 'install' ? [extension] : [] }
      if (endpoint === 'capability-request-review') {
        assert.equal(payload.id, extension.id)
        assert.equal(payload.expectedRevision, 2)
        assert.equal(payload.reviewKey, 'request-review')
        Object.assign(extension, { revision: 3, decision: payload.approved ? 'approved' : 'rejected' })
        return extension
      }
      if (endpoint === 'capability-request-install') {
        assert.equal(payload.expectedRevision, 3)
        return { request: { ...extension, decision: 'approved', revision: 4,
          stages: { ...extension.stages, installation: 'complete' } } }
      }
      if (endpoint === 'mcp-status') return payload.instanceId === 'host-only'
        ? { configured: true, serverName: 'Local', toolName: 'Inspect', resourceId: 'r1', revision: 1, state: 'off', approved: true }
        : { configured: false }
      if (endpoint === 'resource-list') return { items: [], cursor: undefined }
      if (endpoint === 'workspace-list') return { projects: [{ id: 'project-1', name: 'Finance' }], workspaces: [] }
      if (endpoint === 'capability-save') {
        if (payload.id && !current) throw Object.assign(new Error('This capability was deleted.'), { code: 'NOT_FOUND' })
        if (conflictOnSave) {
          conflictOnSave = false
          throw Object.assign(new Error('The capability changed.'), { code: 'CAPABILITY_REVISION_CONFLICT' })
        }
        savedPayload = structuredClone(payload)
        current = { ...current, id: payload.id ?? 'new-capability', name: payload.name, definition: payload.definition,
          revision: payload.expectedRevision + 1, approved: false }
        return structuredClone(current)
      }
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
    const menuField = label => dom.window.document.querySelector(`button[aria-label^="${label}: "]`)
    const changeText = async (selector, value) => React.act(async () => {
      const input = dom.window.document.querySelector(selector)
      assert.ok(input, `Missing ${selector}`)
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value)
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    try {
      await React.act(async () => root.render(React.createElement(CapabilitySettings,
        { binding: { instanceId: 'personal' }, call, works: [{ id: 'work-1', goal: 'Review' }],
          environments: [{ id: 'env-1', label: 'Local' }] })))
      const document = dom.window.document
      assert.equal(document.querySelector('input, select, textarea'), null)
      assert.match(document.body.textContent, /Worker · Work item work-1 · Execution environment env-1/u)
      await click('Access')
      assert.equal(document.activeElement.textContent, 'Back to library')
      await click('Unbind')
      assert.match(document.querySelector('[data-capability-impact=preview]').textContent, /No matching binding/u)
      assert.equal(calls.filter(entry => entry.endpoint === 'capability-bind').length, 0)
      await click('Cancel')
      assert.equal(document.activeElement.textContent, 'Unbind')
      assert.equal(calls.filter(entry => entry.endpoint === 'capability-bind').length, 0)
      const modes = menuField('Loading mode')
      const menu = await openMenu(modes)
      assert.deepEqual([...menu.querySelectorAll('[role=menuitemradio]')].map(option => option.textContent),
        ['Automatic', 'Disabled', 'Always load', 'Manual only', 'Task only'])
      assert.equal(modes.dataset.value, 'auto')
      await chooseMenu(modes, 'auto')
      await chooseMenu(menuField('Policy scope'), 'project')
      await chooseMenu(menuField('Policy target'), 'project-1')
      await chooseMenu(modes, 'manual')
      await click('Save policy')
      assert.equal(calls.some(entry => entry.endpoint === 'capability-policy'), false)
      assert.match(document.querySelector('[data-capability-impact=summary]').textContent, /Finance/u)
      await click('Confirm change')
      const request = calls.find(entry => entry.endpoint === 'capability-policy')
      assert.deepEqual(request.payload.policy, { level: 'project', targetId: 'project-1', mode: 'manual' })
      assert.equal(request.payload.enabled, true)
      assert.equal(request.payload.id, item.id)
      assert.equal(request.payload.expectedRevision, 2)
      assert.match(document.body.textContent, /Project · Finance · Manual only/u)
      assert.match(document.body.textContent, /No matching turn/u)
      await chooseMenu(menuField('Execution environment'), 'env-1')
      await chooseMenu(menuField('Role'), 'main')
      assert.equal(menuField('Execution environment'), null)
      assert.deepEqual(calls.findLast(entry => entry.endpoint === 'capability-resolve').payload.scope, { role: 'main' })
      await chooseMenu(menuField('Role'), 'worker')
      assert.equal(menuField('Execution environment').dataset.value, '')
      await chooseMenu(menuField('Work item'), 'work-1')
      await click('Select for this work')
      await click('Confirm change')
      const selection = calls.find(entry => entry.endpoint === 'capability-select').payload
      assert.deepEqual(selection, { instanceId: 'personal', commandId: selection.commandId, id: item.id,
        expectedRevision: 3, workItemId: 'work-1', enabled: true, reviewKey: 'preview-3' })
      assert.deepEqual(calls.findLast(entry => entry.endpoint === 'capability-resolve').payload.scope,
        { role: 'worker', workItemId: 'work-1' })
      assert.match(document.body.textContent, /turn-3/u)
      assert.match(document.body.textContent, /Context budget exceeded/u)
      await click('Clear selection')
      await click('Confirm change')
      assert.equal(calls.findLast(entry => entry.endpoint === 'capability-select').payload.enabled, false)
      await click('Remove policy')
      await click('Confirm change')
      assert.equal(calls.findLast(entry => entry.endpoint === 'capability-policy').payload.enabled, false)
      staleBinding = true
      await click('Unbind')
      await click('Confirm change')
      assert.match(document.body.textContent, /Access changed/u)
      assert.equal(document.querySelector('[data-capability-impact=confirm]'), null)
      await click('Unbind')
      await click('Confirm change')
      assert.equal(calls.filter(entry => entry.endpoint === 'capability-bind').length, 2)
      assert.equal(current.bindings.length, 0)
      await click('Back to library')
      assert.equal(document.activeElement.getAttribute('aria-label'), 'Access for Review receipts')
      assert.equal(document.querySelector('select'), null)
      await click('Add capability')
      assert.equal(document.activeElement.getAttribute('aria-label'), 'Name')
      await changeText('input[aria-label="Name"]', ' review receipts ')
      await changeText('textarea[aria-label="Instructions"]', 'A new instruction.')
      assert.match(document.body.textContent, /already exists/u)
      assert.equal([...document.querySelectorAll('button')].find(button => button.textContent === 'Save capability').disabled, true)
      await click('Cancel')
      assert.equal(document.activeElement.textContent, 'Add capability')
      assert.equal(document.querySelector('input, textarea'), null)

      await click('Edit')
      assert.equal(document.activeElement.getAttribute('aria-label'), 'Name')
      await changeText('textarea[aria-label="Instructions"]', 'Keep my local revision.')
      current = { ...current, revision: current.revision + 1,
        definition: { ...current.definition, instructions: 'The saved revision.', description: 'Latest metadata.' } }
      conflictOnSave = true
      await click('Save capability')
      assert.match(document.body.textContent, /Latest configuration/u)
      assert.equal(document.querySelector('textarea[aria-label="Instructions"]').value, 'Keep my local revision.')
      await click('Keep my changes')
      assert.equal(document.querySelector('textarea[aria-label="Instructions"]').value, 'Keep my local revision.')
      await click('Save capability')
      assert.equal(savedPayload.expectedRevision, current.revision - 1)
      assert.doesNotMatch(document.body.textContent, /Capability saved/u)
      assert.deepEqual(savedPayload.definition, { kind: 'skill', instructions: 'Keep my local revision.',
        description: 'Latest metadata.' })
      assert.equal(document.querySelector('textarea'), null)
      assert.equal(document.activeElement.getAttribute('aria-label'), 'Edit Review receipts')

      await click('Edit')
      await changeText('textarea[aria-label="Instructions"]', 'Recover this draft.')
      current = null
      await click('Save capability')
      assert.equal(document.querySelector('textarea').value, 'Recover this draft.')
      assert.match(document.body.textContent, /This capability was deleted/u)
      await click('Save as new capability')
      assert.equal(savedPayload.expectedRevision, 0)
      assert.equal(Object.hasOwn(savedPayload, 'id'), false)
      assert.equal(savedPayload.definition.instructions, 'Recover this draft.')
      assert.equal(document.querySelector('form'), null)

      const openLibrary = (instanceId, readOnly = false) => React.act(async () => root.render(
        React.createElement(CapabilitySettings, { binding: { instanceId }, call, readOnly })))
      current = null
      await openLibrary('empty')
      assert.equal(document.querySelectorAll('.bt-ps-empty').length, 1)
      assert.equal(document.querySelector('input, select, textarea, h3'), null)
      assert.equal(document.querySelectorAll('button').length, 1)
      await click('Add capability')
      assert.equal(document.activeElement.getAttribute('aria-label'), 'Name')
      await React.act(async () => document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown',
        { key: 'Escape', bubbles: true, cancelable: true })))
      assert.equal(document.activeElement.textContent, 'Add capability')
      assert.equal(document.querySelector('form'), null)

      await openLibrary('host-only')
      assert.equal(document.querySelector('.bt-ps-empty'), null)
      assert.match(document.body.textContent, /Local \/ Inspect/u)
      assert.equal(calls.filter(entry => entry.endpoint === 'mcp-status' && entry.payload.instanceId === 'host-only').length, 1)
      await click('Edit')
      assert.doesNotMatch(document.body.textContent, /Add capability/u)
      await click('Cancel')
      assert.equal(document.activeElement.getAttribute('aria-label'), 'Edit Local / Inspect')
      await openLibrary('install')
      const detail = document.querySelector('.bt-extension-request')
      assert.match(detail.textContent, /test-extension @ 1.0.0/u)
      detail.open = true
      assert.equal(detail.querySelector('[data-extension-action="install"]'), null)
      await click('Approve')
      assert.equal(calls.some(entry => entry.endpoint === 'capability-request-review'), false)
      assert.match(detail.textContent, /Binding and credential grants require separate confirmation/u)
      await click('Confirm change')
      assert.equal(document.activeElement.tagName, 'SUMMARY')
      await click('Revoke approval')
      assert.match(detail.textContent, /Approved → Rejected/u)
      await click('Cancel')
      assert.equal(calls.filter(row => row.endpoint === 'capability-request-review').length, 1)
      await click('Install extension')
      assert.equal(document.activeElement.tagName, 'SUMMARY')
      assert.ok(detail.querySelector('[data-extension-action="enable"]'))
      assert.equal(calls.filter(row => row.endpoint === 'capability-request-install').length, 1)
      assert.equal(calls.filter(row => row.endpoint === 'capability-request-enable').length, 0)
      await openLibrary('remote-empty', true)
      assert.equal(document.querySelector('button, select, input, textarea'), null)
      assert.deepEqual(calls.filter(entry => entry.payload.instanceId === 'remote-empty').map(entry => entry.endpoint), ['capability-list'])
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

test('the library distinguishes approval and binding, prioritizes pending decisions and filters locally', async context => {
  const items = Array.from({ length: 7 }, (_, index) => ({ id: 'skill-' + index, name: 'Review ' + index,
    revision: 1, definition: { kind: 'skill', instructions: 'Review.' }, approved: index !== 6,
    bindings: index === 6 ? [{ role: 'worker' }] : [] }))
  const request = { candidate: { kind: 'agent-plugin', name: 'Export', version: '1', source: 'npm', dependencies: [] },
    stages: { installation: 'pending', enablement: 'pending', resourceGrant: 'pending', actionGrant: 'pending' },
    permissions: [], purpose: 'Export', environment: 'host', requiresRestart: false }
  const { document, click, fill, findButton, requests } = await mountProduct(context, { responses: {
    'capability-list': () => ({ items }),
    'capability-request-list': () => ({ requests: [
      { ...request, id: 'old', decision: 'rejected' }, { ...request, id: 'new', decision: 'pending' },
    ] }),
    'mcp-status': () => ({ configured: false }),
  } })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=tools]'))
  assert.deepEqual([...document.querySelectorAll('[data-extension-id]')].map(node => node.dataset.extensionId), ['new', 'old'])
  const rows = () => [...document.querySelectorAll('[data-cap-trigger^="access:"]')].map(control => control.closest('.bt-set-row').textContent)
  assert.match(rows()[0], /Review 6.*Binding · Worker.*Needs approval/u)
  assert.match(rows()[1], /Review 0.*No execution bindings.*Approved/u)
  const search = document.querySelector('input[aria-label="Search capabilities"]')
  await fill(search, 'REVIEW 0')
  assert.equal(rows().length, 1)
  assert.ok(rows()[0].startsWith('Review 0'))
  await fill(search, 'unavailable')
  assert.equal(rows().length, 0)
  assert.ok(document.querySelector('.bt-capabilities').textContent.includes('No results'))
  assert.equal(requests.filter(row => row.endpoint === 'capability-list').length, 1)
})

test('MCP activity navigates from the exact authorized capability to work and back without invoking the service', async context => {
  const tool = { id: 'orders', name: 'Order tools', revision: 2, approved: true, bindings: [], policies: [], definition: { kind: 'mcp',
    tool: { serverName: 'orders', resourceId: 'orders', toolName: '*', url: 'https://example.org' } } }
  const work = { workItemId: 'item', ticketId: 'ticket', conversationId: 'main', mainId: 'main', workBriefId: 'brief' }
  const item = { id: 'event', event: 'activated', capabilityId: tool.id, role: 'worker', mode: 'discovery', at: 1780000000000,
    serverName: 'orders', toolName: 'verify', toolVersion: 'abc123', generation: 'first', bytes: 120, tokens: 30, work }
  const { document, click, findButton, requests } = await mountProduct(context, { responses: {
    'capability-list': () => ({ items: [tool] }),
    'capability-request-list': () => ({ requests: [] }),
    'capability-resolve': () => ({ statuses: [] }),
    'workspace-list': () => ({ projects: [], workspaces: [] }),
    'mcp-status': () => ({ configured: false }),
    'capability-mcp-history': () => ({ items: [item], summary: { calls: 2, successes: 2, schemaTokens: 30, cost: 'unknown' } }),
    'work-detail': payload => ({ ...payload, intake: 'accepted', directionVersion: 1, goal: 'Review orders', status: 'running' }),
  } })
  await click(findButton('Settings'))
  await click(document.querySelector('[data-group=tools]'))
  await click(document.querySelector('[data-cap-trigger="access:orders"]'))
  await click(findButton('MCP activity'))
  const history = () => document.querySelector('[data-mcp-history]')
  assert.match(history().textContent, /30.*tokens/u)
  assert.match(history().textContent, /abc123/u)
  assert.match(history().textContent, /Unknown/u)
  await click(history().querySelector('[data-mcp-work]'))
  assert.deepEqual(requests.findLast(row => row.endpoint === 'work-detail').payload, { instanceId: 'fixture', ...work })
  const panel = document.querySelector('[data-work-detail=item]')
  assert.ok(panel.querySelector('[data-mcp-capability=orders]'))
  await click(panel.querySelector('[data-mcp-capability=orders]'))
  assert.match(document.querySelector('.bt-capabilities').textContent, /Order tools/u)
  assert.ok(document.querySelector('[data-capability-impact=scope]'))
  assert.equal(requests.some(row => row.endpoint === 'mcp-connect' || row.endpoint === 'mcp-save'), false)
})

test('bundle edits use consecutive checks, preserve disabled members and save on leave', async context => {
  const member = id => ({ id, name: id, revision: 1, definition: { kind: 'skill', instructions: 'Review.' }, bindings: [] })
  const members = [member('first'), { ...member('locked'), disabled: true }, member('last')]
  let bundle = { id: 'pack', name: 'Review', revision: 3, bindings: [], definition: { kind: 'bundle', members: ['first', 'locked'] } }
  const { document, click, fill, findButton, key, requests } = await mountProduct(context, { responses: {
    'capability-list': () => ({ items: [...members, bundle] }),
    'capability-request-list': () => ({ requests: [] }),
    'mcp-status': () => ({ configured: false }),
    'capability-save': ({ definition }) => { bundle = { ...bundle, definition, revision: 4 }; return bundle },
  } })
  await click(findButton('Settings'))
  const edit = async () => {
    await click(document.querySelector('[data-group=tools]'))
    await click(findButton('Edit Review'))
    return document.querySelector('button[aria-label^="Bundle members:"]')
  }
  const trigger = await edit()
  const menu = await openMenu(trigger, click)
  assert.equal(menu.querySelectorAll('[role=menuitemcheckbox]').length, 3)
  assert.ok(menu.querySelector('[data-value=locked]:disabled[aria-checked=true]'))
  assert.equal(document.activeElement.dataset.value, 'first')
  await key(document.activeElement, 'ArrowDown')
  assert.equal(document.activeElement.dataset.value, 'last')
  await key(document.activeElement, 'Enter')
  await chooseMenu(trigger, 'first', click)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, trigger)
  await click(document.querySelector('[data-group=privacy]'))
  await click(findButton('Keep editing'))
  const reopened = await openMenu(trigger, click)
  assert.deepEqual([...reopened.querySelectorAll('[aria-checked=true]')].map(item => item.dataset.value), ['locked', 'last'])
  await key(document.activeElement, 'Escape')
  await click(document.querySelector('[data-group=account]'))
  await click(findButton('Save and continue'))
  const writes = requests.filter(entry => entry.endpoint === 'capability-save')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].payload.expectedRevision, 3)
  assert.deepEqual(writes[0].payload.definition.members, ['locked', 'last'])
  const saved = await edit()
  assert.deepEqual(JSON.parse(saved.dataset.value), ['locked', 'last'])
  await click(findButton('Cancel'))
  await click(findButton('Add capability'))
  await fill(document.querySelector('input[aria-label="Name"]'), 'New bundle')
  await chooseMenu(document.querySelector('button[aria-label^="Kind:"]'), 'bundle', click)
  const empty = document.querySelector('button[aria-label^="Bundle members:"]')
  await chooseMenu(empty, 'first', click)
  assert.equal(findButton('Save capability').disabled, false)
  await chooseMenu(empty, 'first', click)
  assert.equal(empty.dataset.value, '[]')
  assert.equal(findButton('Save capability').disabled, true)
  await chooseMenu(empty, 'last', click)
  await chooseMenu(empty, 'first', click)
  assert.deepEqual(JSON.parse(empty.dataset.value), ['first', 'last'])
})
