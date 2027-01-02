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

const profile = (name, model, instructions = '') => ({ name, model: { provider: 'mock', model }, instructions, skills: [], appearance: {} })
const settings = revision => ({
  revision,
  roles: { main: profile('Main', 'main-model'), router: profile('Router', 'router-model', '{{goal}}'),
    worker: { ...profile('Worker', 'worker-model', '{{goal}} {{constraints}}'), appearance: { shape: 'moon' } } },
  providers: [{ id: 'mock', models: ['main-model', 'router-model', 'worker-model', 'one', 'legacy', 'mock-model'].map(model => ({ model })) }],
  history: [], uses: [], runningUseIds: [], activityObservedAt: 1,
})

function receipt({ instanceId, commandId, presetId, targetRole, expectedRevision }) {
  return { instanceId, commandId, presetId, targetRole, presetRevision: 1, revision: expectedRevision + 1 }
}

async function withPresets(call, settingsRevision, inspect, onReload) {
  const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 16)
  dom.window.cancelAnimationFrame = clearTimeout
  try {
    const React = requireHarness('react')
    const { createRoot } = requireHarness('react-dom/client')
    const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/product-presets.js')],
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
      external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'] })
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, { module, exports: module.exports,
      require: id => id === 'react' ? React : requireHarness(id), window: dom.window, document: dom.window.document,
      crypto: globalThis.crypto, Intl, Date, TextEncoder, TextDecoder, setTimeout, clearTimeout,
      requestAnimationFrame: dom.window.requestAnimationFrame, cancelAnimationFrame: dom.window.cancelAnimationFrame, console })
    const root = createRoot(dom.window.document.querySelector('#root'))
    const applied = []
    const render = async (value, options = {}) => React.act(async () => {
      const roleSettings = typeof value === 'number' ? settings(value) : value
      root.render(React.createElement(module.exports.ProductPresetSettings, { binding: { instanceId: 'personal' },
        call, settingsRevision: roleSettings.revision, roleSettings,
        onApplied: result => applied.push(result), onReload, ...options }))
    })
    const clickNode = async button => React.act(async () => {
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
    const click = async label => {
      const button = [...dom.window.document.querySelectorAll('button')].find(item => item.textContent === label)
      assert.ok(button, `Missing button: ${label}`)
      assert.equal(button.disabled, false, `${label} should be enabled`)
      await clickNode(button)
    }
    const change = async (label, value) => {
      const trigger = dom.window.document.querySelector(`button[aria-label^="${label}:"]`)
      if (trigger) return chooseMenu(trigger, value, clickNode)
      const field = dom.window.document.querySelector(`:is(input,textarea)[aria-label="${label}"]`)
      assert.ok(field, `Missing field: ${label}`)
      await React.act(async () => {
        const prototype = field.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value)
        field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
    }
    try {
      await render(settingsRevision)
      await inspect({ doc: dom.window.document, click, clickNode, change, render, applied })
    } finally { await React.act(async () => root.unmount()) }
  } finally {
    dom.window.close()
    for (const [key, value] of Object.entries(previous)) {
      if (key === 'navigator') Object.defineProperty(globalThis, key, { configurable: true, value })
      else if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
}

test('new preset focuses the primary field and returns to the launcher after cancelling', async () => {
  await withPresets(async () => ({ items: [] }), 1, async ({ doc, click }) => {
    await click('New preset')
    assert.equal(doc.activeElement.getAttribute('aria-label'), 'Name')
    assert.ok(doc.querySelector('[aria-label="Thinking effort"]').closest('details:not([open])'))
    await click('Cancel')
    assert.equal(doc.activeElement.textContent, 'New preset')
  })
})

test('new presets retain the draft and command ID on failure, then apply only after a revision receipt', async () => {
  const calls = []
  let fail = true
  const call = async (endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'preset-list') return { items: fail ? [] : [{ id: payload.preset?.id ?? 'preset-one',
      revision: 1, status: 'active', preset: { id: 'preset-one', name: 'Reviewer', model: { provider: 'mock', model: 'one' },
        instructions: 'Check {{goal}} under {{constraints}}.', skills: ['review'] } }] }
    if (endpoint === 'preset-create') {
      if (fail) { fail = false; throw new Error('Host unavailable') }
      return { id: payload.preset.id, revision: 1, status: 'active', preset: payload.preset }
    }
    if (endpoint === 'preset-apply') return receipt(payload)
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withPresets(call, 7, async ({ doc, click, change, applied }) => {
    await click('New preset')
    await change('Name', 'Reviewer')
    await change('Model provider', 'mock')
    await change('Model ID', 'one')
    await change('Instructions', 'Check {{goal}} under {{constraints}}.')
    await change('Skills', 'review')
    await click('Create preset')
    assert.match(doc.querySelector('[role="alert"]').textContent, /Host unavailable/u)
    assert.equal(doc.querySelector('[aria-label="Name"]').value, 'Reviewer')
    assert.doesNotMatch(doc.body.textContent, /Preset created/u)
    await click('Create preset')
    const creates = calls.filter(([endpoint]) => endpoint === 'preset-create').map(([, payload]) => payload)
    assert.equal(creates.length, 2)
    assert.equal(creates[0].commandId, creates[1].commandId)
    assert.deepEqual(JSON.parse(JSON.stringify(creates[1].preset)), {
      id: creates[1].preset.id, name: 'Reviewer', model: { provider: 'mock', model: 'one' },
      instructions: 'Check {{goal}} under {{constraints}}.', skills: ['review'],
    })
    assert.match(doc.querySelector('[role="status"]').textContent, /Preset created/u)
    await change('Apply to', 'router')
    await click('Preview changes')
    assert.match(doc.activeElement.textContent, /Reviewer v1 → Router/u)
    assert.equal(calls.some(([endpoint]) => endpoint === 'preset-apply'), false)
    await click('Apply preset')
    const application = calls.find(([endpoint]) => endpoint === 'preset-apply')[1]
    assert.equal(application.instanceId, 'personal')
    assert.equal(application.presetId, 'preset-one')
    assert.equal(application.targetRole, 'router')
    assert.equal(application.expectedRevision, 7)
    assert.equal(applied[0].revision, 8)
    assert.match(doc.body.textContent, /Configuration v8 is active for new turns/u)
  })
})

test('preset activity shows decisions and applications, and an unknown apply result is reconciled', async () => {
  const calls = []
  const call = async (endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'preset-list') return { items: [{ id: 'preset-one', revision: 1, status: 'active',
      preset: { id: 'preset-one', name: 'Reviewer', model: { provider: 'mock', model: 'one' }, instructions: '', skills: [] } }] }
    if (endpoint === 'preset-imports') return { items: [{ id: 'decision-one', status: 'skipped',
      source: { identity: 'copy-one', botId: 'old-bot', digest: 'abc' }, targetRole: 'worker' }] }
    if (endpoint === 'preset-applications') return { items: [{ commandId: 'previous', sourceInstanceId: 'desktop', actorId: 'user',
      presetId: 'preset-one', presetRevision: 1, targetRole: 'router', revision: 3 }] }
    if (endpoint === 'preset-apply') throw Object.assign(new Error('Commit outcome unknown'), { code: 'COMMIT_UNKNOWN' })
    if (endpoint === 'preset-application-read') return receipt({ ...payload, presetId: 'preset-one',
      targetRole: 'worker', expectedRevision: 3 })
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withPresets(call, 3, async ({ doc, click, applied }) => {
    await click('Preset activity')
    assert.match(doc.body.textContent, /copy-one \/ old-bot → Worker: skipped/u)
    assert.match(doc.body.textContent, /preset-one v1 → Router: Configuration v3/u)
    await click('Preview changes')
    await click('Apply preset')
    assert.equal(applied[0].revision, 4)
    assert.match(doc.body.textContent, /Configuration v4 is active for new turns/u)
    assert.equal(calls.filter(([endpoint]) => endpoint === 'preset-apply').length, 1)
    assert.equal(calls.find(([endpoint]) => endpoint === 'preset-application-read')[1].commandId,
      calls.find(([endpoint]) => endpoint === 'preset-apply')[1].commandId)
  })
})

test('old copy review excludes permissions and history, reports conflict, and persists explicit skip', async () => {
  const calls = []
  const digest = 'abcdef0123456789abcdef0123456789'
  const call = async (endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'preset-list') return { items: [] }
    if (endpoint === 'preset-preview') return { id: 'preview-1', preview: {
      source: { identity: 'old-export', botId: 'bot-a', digest }, targetRole: 'worker',
      draft: { name: 'Old reviewer', model: { provider: 'mock', model: 'legacy' },
        instructions: '{{goal}} {{constraints}}', skills: ['review'], appearance: { shape: 'star', color: 'blue' } },
      fields: [{ from: 'bot.name', to: 'preset.name' }], ignored: [], issues: [],
    } }
    if (endpoint === 'preset-select') return { id: payload.decision === 'skip' ? 'skip-1' : 'conflict-1',
      previewId: 'preview-1', status: payload.decision === 'skip' ? 'skipped' : 'conflict',
      ...(payload.decision === 'skip' ? {} : { reason: 'PRESET_CONTENT_CONFLICT' }) }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withPresets(call, 3, async ({ doc, click, clickNode, change }) => {
    await click('Review old configuration')
    assert.equal(doc.querySelector('.bt-product-preset-target .bt-mark')?.getAttribute('data-shape'), 'moon')
    await change('Copy identity', 'old-export')
    await change('Legacy role ID', 'bot-a')
    await change('Legacy role configuration', JSON.stringify({ mainBotIds: ['bot-a'], bots: { 'bot-a': {
      name: 'Old reviewer', model: 'mock/legacy', instructions: '{{goal}} {{constraints}}', skills: ['review'],
      avatar: { shape: 'star', secret: 'private' }, color: 'blue', admin: true,
      permissions: { command: true }, history: ['private'],
    } } }))
    await click('Preview')
    const preview = calls.find(([endpoint]) => endpoint === 'preset-preview')[1]
    assert.equal(preview.copy.targetRole, 'worker')
    assert.deepEqual(JSON.parse(JSON.stringify(preview.copy.state)), { bots: { 'bot-a': {
      name: 'Old reviewer', model: 'mock/legacy', instructions: '{{goal}} {{constraints}}', skills: ['review'],
      avatar: { shape: 'star' }, color: 'blue',
    } } })
    assert.match(doc.body.textContent, /old-export \/ bot-a → Worker/u)
    assert.match(doc.body.textContent, /bot\.admin/u)
    assert.match(doc.body.textContent, /bot\.history/u)
    assert.match(doc.body.textContent, /bot\.avatar\.secret/u)
    await change('Name', 'Reviewed worker')
    await click('Choose character')
    const moon = doc.querySelector('button.bt-shape[aria-label="Moon"]')
    assert.ok(moon)
    await clickNode(moon)
    await click('Select preset')
    const selection = calls.find(([endpoint, payload]) => endpoint === 'preset-select' && payload.decision === 'select')[1]
    assert.equal(selection.previewId, 'preview-1')
    assert.equal(selection.preset.name, 'Reviewed worker')
    assert.equal(selection.preset.appearance.shape, 'moon')
    assert.match(doc.querySelector('[role="alert"]').textContent, /PRESET_CONTENT_CONFLICT/u)
    assert.doesNotMatch(doc.body.textContent, /Preset selected from the reviewed copy/u)
    await click('Skip import')
    const skip = calls.find(([endpoint, payload]) => endpoint === 'preset-select' && payload.decision === 'skip')[1]
    assert.equal(skip.previewId, 'preview-1')
    assert.equal(Object.hasOwn(skip, 'copy'), false)
    assert.equal(Object.hasOwn(skip, 'preset'), false)
    assert.match(doc.body.textContent, /Import skipped/u)
  })
})

test('a source conflict needs an explicit replacement decision and keeps the prior preset', async () => {
  const calls = []
  const entries = [{ id: 'previous', status: 'active', revision: 1,
    preset: { id: 'previous', name: 'Earlier', model: { provider: 'mock', model: 'one' }, instructions: '', skills: [] } }]
  const call = async (endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'preset-list') return { items: [...entries] }
    if (endpoint === 'preset-preview') return { id: 'preview-new', preview: {
      source: { identity: 'old-export', botId: 'bot-a', digest: 'abcdef0123456789abcdef' }, targetRole: 'worker',
      draft: { name: 'Updated', model: { provider: 'mock', model: 'one' }, instructions: '', skills: [] },
      fields: [], ignored: [], issues: [],
    } }
    if (endpoint === 'preset-select' && payload.decision === 'select') return { id: 'conflict-new', previewId: payload.previewId,
      status: 'conflict', reason: 'PRESET_CONTENT_CONFLICT', conflictWith: 'decision-old' }
    if (endpoint === 'preset-select' && payload.decision === 'replace') {
      entries.push({ id: payload.preset.id, status: 'active', revision: 1, preset: payload.preset })
      return { id: 'replacement-new', previewId: payload.previewId, status: 'replaced', presetId: payload.preset.id,
        conflictWith: 'decision-old' }
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withPresets(call, 3, async ({ doc, click, change }) => {
    await click('Review old configuration')
    await change('Copy identity', 'old-export')
    await change('Legacy role ID', 'bot-a')
    await change('Legacy role configuration', JSON.stringify({ bots: { 'bot-a': { name: 'Updated', model: 'mock/one' } } }))
    await click('Preview')
    await click('Select preset')
    assert.match(doc.body.textContent, /Replace only this source binding/u)
    assert.equal(calls.filter(([endpoint, payload]) => endpoint === 'preset-select' && payload.decision === 'replace').length, 0)
    await click('Replace source binding')
    const replacement = calls.find(([endpoint, payload]) => endpoint === 'preset-select' && payload.decision === 'replace')[1]
    assert.equal(replacement.expectedDecisionId, 'decision-old')
    assert.equal(replacement.previewId, 'preview-new')
    assert.equal(entries.length, 2)
    assert.match(doc.body.textContent, /earlier preset remains available/u)
  })
})

test('a confirmed selection creates one preset; repeating the same source reports the recorded duplicate', async () => {
  const calls = []
  const items = []
  let previewCount = 0
  let selectCount = 0
  const call = async (endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'preset-list') return { items: [...items] }
    if (endpoint === 'preset-preview') return { id: `preview-${++previewCount}`, preview: {
      source: { identity: 'old-export', botId: 'bot-a', digest: '1234567890abcdef' }, targetRole: 'main',
      draft: { name: 'Imported', model: { provider: 'mock', model: 'one' }, instructions: '', skills: [] },
      fields: [], ignored: [], issues: [],
    } }
    if (endpoint === 'preset-select') {
      selectCount++
      if (selectCount === 1) return undefined
      if (selectCount === 2) {
        items.push({ id: payload.preset.id, preset: payload.preset, status: 'active', revision: 1 })
        return { id: 'import-one', previewId: payload.previewId, status: 'selected', presetId: payload.preset.id }
      }
      return { id: 'import-two', previewId: payload.previewId, status: 'duplicate', duplicateOf: 'import-one', presetId: items[0].id }
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withPresets(call, 5, async ({ doc, click, change }) => {
    const source = JSON.stringify({ bots: { 'bot-a': { name: 'Imported', model: 'mock/one', instructions: '', skills: [] } } })
    await click('Review old configuration')
    await change('Copy identity', 'old-export')
    await change('Legacy role ID', 'bot-a')
    await change('Target role', 'main')
    await change('Legacy role configuration', source)
    await click('Preview')
    await click('Select preset')
    assert.match(doc.querySelector('[role="alert"]').textContent, /not confirmed/u)
    assert.equal(items.length, 0)
    await click('Select preset')
    const selects = calls.filter(([endpoint]) => endpoint === 'preset-select').map(([, payload]) => payload)
    assert.equal(selects[0].commandId, selects[1].commandId)
    assert.equal(items.length, 1)
    assert.match(doc.body.textContent, /Preset selected from the reviewed copy/u)
    assert.equal(calls.some(([endpoint]) => endpoint === 'preset-apply'), false)
    await click('Review old configuration')
    await change('Legacy role configuration', source)
    await click('Preview')
    await click('Select preset')
    assert.equal(selects[1].preset.id, calls.filter(([endpoint]) => endpoint === 'preset-select')[2][1].preset.id)
    assert.equal(items.length, 1)
    assert.match(doc.body.textContent, /already recorded/u)
  })
})

test('unavailable list and conflicting application stay visible without a success claim', async () => {
  let available = false
  let reloads = 0
  const calls = []
  const preset = { id: 'saved', name: 'Ready', model: { provider: 'mock', model: 'one' },
    instructions: '', skills: [] }
  const call = async (endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'preset-list') {
      if (!available) throw new Error('Endpoint not connected')
      return { items: [{ id: 'saved', preset, revision: 1, status: 'active' }] }
    }
    if (endpoint === 'preset-apply') throw Object.assign(new Error('Configuration changed'), { code: 'CONFIG_REVISION_CONFLICT' })
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withPresets(call, 2, async ({ doc, click, applied, render }) => {
    assert.match(doc.querySelector('[role="alert"]').textContent, /Endpoint not connected/u)
    assert.equal([...doc.querySelectorAll('button')].find(button => button.textContent === 'New preset').disabled, true)
    available = true
    await click('Retry')
    await click('Preview changes')
    await click('Apply preset')
    assert.match(doc.body.textContent, /Configuration changed/u)
    assert.equal([...doc.querySelectorAll('button')].find(button => button.textContent === 'Apply preset').disabled, true)
    assert.equal(applied.length, 0)
    assert.doesNotMatch(doc.body.textContent, /active for new turns/u)
    await click('Reload settings')
    assert.equal(reloads, 1)
    await render(3)
    assert.equal([...doc.querySelectorAll('button')].find(button => button.textContent === 'Apply preset').disabled, true)
    await click('Review latest version')
    assert.equal([...doc.querySelectorAll('button')].find(button => button.textContent === 'Apply preset').disabled, false)
  }, async () => { reloads++ })
})

test('apply three different presets and restore only Router against the latest settings', async () => {
  const presets = ['one', 'legacy', 'mock-model'].map((model, index) => ({ id: `p${index}`, revision: 1, status: 'active',
    preset: { ...profile(`Preset ${index}`, model), id: `p${index}` } }))
  let snapshot = settings(2)
  const original = snapshot.roles
  const writes = []
  const call = async (endpoint, payload) => {
    if (endpoint === 'preset-list') return { items: presets }
    if (endpoint === 'capability-list') return { items: [] }
    if (endpoint === 'capability-resolve') return { statuses: [] }
    if (endpoint === 'preset-applications') return { items: [] }
    writes.push(endpoint)
    assert.equal(payload.expectedRevision, snapshot.revision)
    if (endpoint === 'preset-apply') {
      const { id, ...next } = presets.find(item => item.id === payload.presetId).preset
      snapshot = { ...snapshot, revision: snapshot.revision + 1, roles: { ...snapshot.roles, [payload.targetRole]: next } }
      return receipt(payload)
    }
    assert.equal(endpoint, 'settings-save')
    snapshot = { ...snapshot, revision: snapshot.revision + 1, roles: payload.roles }
    return snapshot
  }
  await withPresets(call, snapshot, async ({ doc, render, clickNode, change, click, applied }) => {
    for (const [index, role] of ['main', 'router', 'worker'].entries()) {
      await change('Apply to', role)
      await clickNode(doc.querySelectorAll('.bt-product-preset-item button')[index])
      if (role === 'main') assert.match(doc.body.textContent, /Auxiliary models following Main/u)
      await click('Apply preset')
      await render(snapshot)
    }
    assert.deepEqual(Object.values(snapshot.roles).map(role => role.model.model), ['one', 'legacy', 'mock-model'])
    await change('Apply to', 'router')
    await click('Review Router from v3')
    await click('Restore role')
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot.roles.router)), { ...original.router, modelSource: 'custom' })
    assert.equal(snapshot.roles.main.model.model, 'one')
    assert.equal(snapshot.roles.worker.model.model, 'mock-model')
    assert.deepEqual(writes, ['preset-apply', 'preset-apply', 'preset-apply', 'settings-save'])
    assert.deepEqual(applied.map(item => item.revision), [3, 4, 5, 6])
  })
})

test('restoring a follower uses current Main and accepts the Host dropping an obsolete thinking level', async () => {
  const snapshot = settings(4)
  const previous = { ...snapshot.roles.worker, modelSource: 'main', model: { ...snapshot.roles.main.model, effort: 'low' } }
  snapshot.history = [{ revision: 2, roles: { ...snapshot.roles, worker: previous } }]
  snapshot.roles.main = profile('Main', 'one')
  let submitted
  const call = async (endpoint, payload) => {
    if (endpoint === 'preset-applications') return { items: [{ revision: 3, targetRole: 'worker', presetId: 'agent', presetRevision: 1 }] }
    if (endpoint !== 'settings-save') return { items: [] }
    submitted = payload
    const worker = { ...payload.roles.worker, model: { provider: 'mock', model: 'one' } }
    return { revision: 5, roles: { ...payload.roles, worker } }
  }
  await withPresets(call, snapshot, async ({ click, doc, applied }) => {
    await click('Preset activity')
    await click('Review Worker from v2')
    const review = doc.querySelector('.bt-role-review')
    assert.match(review.textContent, /Follow Main/u)
    assert.match(review.textContent, /mock\/one/u)
    await click('Restore role')
    assert.equal(submitted.expectedRevision, 4)
    assert.equal(submitted.roles.worker.modelSource, 'main')
    assert.equal(submitted.roles.worker.model.model, 'one')
    assert.deepEqual(applied.map(item => item.revision), [5])
    assert.equal(doc.querySelector('table'), null)
  })
})

test('saved configuration only retries the read, and drafts stay with their authorized instance', async () => {
  let reloads = 0
  let writes = 0
  const entry = { id: 'ready', revision: 1, status: 'active', preset: profile('Ready', 'one') }
  const call = async (endpoint, payload) => {
    if (endpoint === 'preset-list') return { items: [entry] }
    if (endpoint === 'preset-apply') { writes++; return receipt(payload) }
    return { items: [] }
  }
  await withPresets(call, 2, async ({ doc, click, render, change }) => {
    const preview = () => doc.querySelector('.bt-product-preset-item button')
    await render(2, { rolesDirty: true })
    assert.equal(preview().disabled, true)
    await render(2, { onApplied: async () => { throw new Error('Refresh unavailable') } })
    await click('Preview changes')
    await click('Apply preset')
    assert.match(doc.body.textContent, /Refresh unavailable/u)
    assert.equal(preview().disabled, true)
    await click('Reload settings')
    assert.equal(reloads, 1)
    assert.equal(writes, 1)
    await render(3)
    await click('New preset')
    await change('Name', 'Local draft')
    await render(4)
    assert.equal(doc.querySelector('[aria-label="Name"]').value, 'Local draft')
    await render(4, { binding: { instanceId: 'other' } })
    assert.equal(doc.querySelector('[aria-label="Name"]'), null)
    await render(4, { readOnly: true })
    assert.equal(doc.querySelector('button'), null)
  }, async () => { reloads++ })
})

test('invalid templates and absent models block confirmation, and revoked access removes controls', async () => {
  const entry = { id: 'p', revision: 1, status: 'active', preset: profile('Review', 'one', '{{goal}}') }
  let writes = 0
  const call = async endpoint => {
    if (endpoint === 'preset-list') return { items: [entry] }
    if (endpoint === 'preset-apply') { writes++; throw Object.assign(new Error('Denied'), { code: 'CLIENT_REVOKED' }) }
    return { items: [] }
  }
  await withPresets(call, 3, async ({ doc, click, change, render }) => {
    const confirm = () => doc.querySelector('.bt-role-review .bt-send')
    await click('Preview changes')
    assert.equal(confirm().disabled, true)
    assert.match(doc.body.textContent, /\{\{constraints\}\} placeholder is missing/u)
    await change('Apply to', 'router')
    await render({ ...settings(3), providers: [] })
    await click('Preview changes')
    assert.equal(confirm().disabled, true)
    assert.match(doc.body.textContent, /Select an available model for Main/u)
    await render(3)
    await click('Apply preset')
    assert.equal(writes, 1)
    assert.equal(doc.querySelector('button'), null)
    assert.match(doc.body.textContent, /local authorized product settings/u)
  })
})
test('preview reads only the target scope and distinguishes missing skills from failed capability reads', async () => {
  const reads = []
  const preset = { ...profile('Reviewer', 'one', '{{goal}} {{constraints}}'), id: 'review', skills: ['review', 'missing'] }
  const call = async (endpoint, payload) => {
    if (endpoint === 'preset-list') return { items: [{ id: preset.id, preset, revision: 1, status: 'active' }] }
    reads.push([endpoint, payload.scope?.role])
    if (endpoint === 'capability-list') return { items: [{ id: 'skill-1', kind: 'skill', name: 'review' }] }
    if (payload.scope?.role === 'worker') return { statuses: [{ id: 'skill-1', discoverable: true, wouldLoad: true }] }
    throw new Error('Unavailable')
  }
  await withPresets(call, 1, async ({ doc, click, change }) => {
    assert.deepEqual(reads, [])
    await click('Preview changes')
    assert.deepEqual(reads, [['capability-list', undefined], ['capability-resolve', 'worker']])
    assert.match(doc.body.textContent, /review · Loads on the next turn/u)
    assert.match(doc.body.textContent, /No available skill matches missing./u)
    await click('Cancel')
    await change('Apply to', 'router')
    await click('Preview changes')
    assert.match(doc.body.textContent, /Capability status unavailable/u)
    assert.doesNotMatch(doc.body.textContent, /No available skill matches/u)
    assert.equal(reads.at(-1)[1], 'router')
  })
})

test('run presets preserve edited role destinations and budget drafts across conflicts, cancellation and revoked access', async () => {
  const calls = []
  let revision = 7
  let budgetRevision = 0
  let revoked = false
  const modes = ['low-cost', 'balanced', 'high-performance', 'autonomous']
  const call = async (endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'preset-list') return { items: [] }
    if (revoked) throw Object.assign(new Error('revoked'), { code: 'CLIENT_REVOKED' })
    if (endpoint === 'usage-budget-list') return { budgets: [{ id: 'run-preset-execution', level: 'purpose',
      targetId: 'execution', revision: budgetRevision, period: 'day', limits: { calls: 5, concurrency: 1 } }] }
    if (endpoint === 'preset-run-preview') return { draft: payload.draft, revision,
      targets: ['main', 'router', 'worker'].map(role => ({ role, provider: 'mock', model: role + '-model',
        available: true, source: payload.draft.targets?.[role]?.modelSource ?? 'custom', missingPrice: true })),
      budget: { id: 'run-preset-execution', expectedRevision: budgetRevision,
        requested: { calls: payload.draft.calls ?? 80, concurrency: payload.draft.concurrency ?? 2 },
        effective: { calls: 5, concurrency: 1 }, hostWorkerSlots: 2,
        restrictions: [{ id: 'upper', revision: 1, level: 'global', period: 'day', limits: { calls: 5, concurrency: 1 } }] },
      automation: { scope: payload.draft.mode === 'autonomous' ? 'enabled-rules-only' : 'existing-rules',
        requiresAuthorization: ['enable-rule', 'grant-resources', 'high-risk-action'] } }
    if (endpoint === 'preset-run-apply') {
      if (payload.expectedRevision !== revision || payload.expectedBudgetRevision !== budgetRevision) {
        throw Object.assign(new Error('changed'), { code: 'CONFIG_REVISION_CONFLICT' })
      }
      return { mode: payload.draft.mode, revision: ++revision, appliedAt: 1,
        budget: { id: 'run-preset-execution', revision: ++budgetRevision } }
    }
    throw new Error('Unexpected run preset command ' + endpoint)
  }
  await withPresets(call, 7, async ({ doc, click, change, render, applied }) => {
    const saved = () => calls.filter(([endpoint]) => endpoint === 'preset-run-apply')
    const existing = settings(7)
    existing.roles.router.model.effort = 'high'
    existing.roles.worker.model.effort = 'low'
    await render({ ...existing, runPresets: modes })
    await click('Low cost')
    assert.equal(doc.activeElement.matches('[data-run-preset-preview]'), true)
    assert.match(doc.querySelector('[data-run-presets]').textContent, /Missing price/u)
    assert.match(doc.body.textContent, /Host Worker slots2/u)
    await click('Cancel')
    assert.equal(doc.activeElement.dataset.runPresetMode, 'low-cost')
    assert.equal(doc.querySelector('[data-run-preset-draft]'), null)
    assert.equal(saved().length, 0)
    await click('Autonomous')
    assert.match(doc.body.textContent, /Only enabled rules may run/u)
    assert.match(doc.body.textContent, /Approve a high-risk action/u)
    await change('Router model for this preset', 'main')
    await change('Worker model for this preset', 'mock/worker-model')
    await change('Execution calls per day', '5')
    await change('Concurrent execution calls', '1')
    assert.equal(doc.querySelector('[data-run-preset-save]').disabled, true)
    await click('Preview changes')
    revision = 8
    budgetRevision = 2
    await click('Save run preset')
    assert.match(doc.body.textContent, /draft is still here/u)
    assert.equal(doc.querySelector('[data-run-preset-field=calls]').value, '5')
    assert.equal(doc.querySelector('[data-run-preset-model=router]').dataset.value, 'main')
    assert.equal(doc.querySelector('[data-run-preset-save]').disabled, true)
    await click('Refresh preview')
    await click('Save run preset')
    assert.equal(saved().length, 2)
    assert.equal(saved()[0][1].expectedRevision, 7)
    assert.equal(saved()[1][1].expectedRevision, 8)
    assert.equal(saved()[1][1].expectedBudgetRevision, 2)
    assert.deepEqual(JSON.parse(JSON.stringify(saved()[1][1].draft)), { mode: 'autonomous',
      targets: { router: { provider: 'mock', model: 'main-model', modelSource: 'main', effort: 'high' },
        worker: { provider: 'mock', model: 'worker-model', modelSource: 'custom', effort: 'low' } }, calls: 5, concurrency: 1 })
    assert.equal(applied[0].revision, 9)
    await render({ ...settings(9), runPresets: modes })
    assert.equal(doc.querySelector('[data-run-preset-applied]').dataset.runPresetApplied, '9')
    assert.match(doc.querySelector('[data-run-preset-applied]').textContent, /Execution budget v3 · 5 calls per day · 1 concurrent/u)
    revoked = true
    await click('Balanced')
    assert.equal(doc.querySelector('[data-run-presets]'), null)
    assert.equal(doc.querySelector('button'), null)
    assert.equal(saved().length, 2)
  })
})
