import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { DICTIONARY } from '../src/client/i18n.js'
import { productMemoryZh, productMemoryZhTW } from '../src/client/product-memory-i18n.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

const retrievalDescription = 'Search runs locally on authorized memories and project information. The current agent decides what to use during its normal request. Retrieval needs no vector model or extra model call. Selected text uses part of the current context window.'

const plugin = dirname(dirname(fileURLToPath(import.meta.url)))
const harness = process.env.DSH_HARNESS ?? join(plugin, 'dev', 'harness')
const requireHarness = createRequire(join(harness, 'package.json'))
const { JSDOM } = requireHarness('jsdom')

async function withMemorySettings(call, scenario, initialProps = {}) {
  const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  try {
    const React = requireHarness('react')
    const { createRoot } = requireHarness('react-dom/client')
    const { outputFiles } = await build({ stdin: { contents: "export * from './product-memory.js'; export { SettingsEdits } from './settings-edits.js'",
      resolveDir: join(plugin, 'src/client'), sourcefile: 'memory-test-entry.js' },
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
      external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'] })
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, { module, exports: module.exports,
      require: id => id === 'react' ? React : id === '@deepseek-ai/dsh-client-ui-primitives' ? {} : requireHarness(id),
      window: dom.window, document: dom.window.document, crypto: globalThis.crypto,
      Intl, Date, AbortController, setTimeout, clearTimeout, console })
    const root = createRoot(dom.window.document.querySelector('#root'))
    const doc = dom.window.document
    const workspace = { edits: new Set(), drafts: new Map(), target: 'fictional-instance', setSaveFailed() {} }
    const trigger = (label, parent = doc) => parent.querySelector(`button[aria-label^="${label}: "]`)
    const press = node => React.act(async () => { node.focus(); node.click() })
    const select = (label, value, parent) => chooseMenu(trigger(label, parent), value, press)
    const change = async (label, value) => React.act(async () => {
      const field = doc.querySelector(`[aria-label="${label}"]`)
      assert.ok(field, `Missing field: ${label}`)
      const proto = Object.getPrototypeOf(field)
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, value)
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    const click = async label => React.act(async () => {
      const button = [...doc.querySelectorAll('button')].find(item => item.textContent === label && !item.disabled)
      assert.ok(button, `Missing button: ${label}`)
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
    const render = props => React.act(async () => root.render(React.createElement(module.exports.SettingsEdits.Provider,
      { value: workspace }, React.createElement(module.exports.ProductMemorySettings,
      { binding: { instanceId: 'fictional-instance' }, works: [{ brief: { workItemId: 'item-a', goal: 'Fictional work' },
        receipt: { status: 'accepted' } }], call, ...initialProps, ...props }))))
    try {
      await render()
      await scenario({ doc, dom, React, click, change, render, select, press, trigger, edits: workspace.edits, css: module.exports.PRODUCT_MEMORY_CSS })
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

test('memory side query selects a role, searches, and reads bounded pages through product calls', async () => {
  const calls = []
  let resolvePendingSideQuery
  const call = async (endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'memory-list') return { items: [] }
    if (endpoint === 'memory-proposals') return []
    if (endpoint === 'memory-import-list') return { items: [] }
    if (endpoint === 'memory-access-read') return { revision: 0, enabled: true }
    if (endpoint === 'memory-side-query') {
      if (payload.query === 'stale') return new Promise(resolve => { resolvePendingSideQuery = resolve })
      return [{ id: 'fictional-memory', scope: { kind: 'work', workItemId: 'item-a' }, snippet: 'fictional note token=sample-private' }]
    }
    if (endpoint === 'memory-side-read') return payload.after
      ? { id: payload.id, text: ' end', pagination: { truncated: false } }
      : { id: payload.id, text: 'fictional note', pagination: { truncated: true, cursor: 'next' } }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withMemorySettings(call, async ({ doc, dom, React, click, change, render, select, trigger }) => {
    assert.equal(doc.querySelector('dialog[open]'), null)
    await click('Open memory dialog')
    const dialog = doc.querySelector('dialog[open]')
    const reader = trigger('Reader', dialog)
    const key = key => React.act(async () => {
      doc.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
    reader.focus()
    await key('Enter')
    assert.equal(doc.activeElement.dataset.value, 'main')
    await key('ArrowDown')
    await key('Enter')
    assert.equal(doc.activeElement, reader)
    assert.equal(reader.dataset.value, 'work')
    await select('Work', 'item-a', dialog)
    await change('Side query', 'fictional')
    await click('Search')
    assert.equal(dialog.querySelector('.bt-mem-entry-text').textContent, 'fictional note token=[redacted]')
    assert.deepEqual(JSON.parse(JSON.stringify(calls.find(([endpoint]) => endpoint === 'memory-side-query')?.[1])),
      { instanceId: 'fictional-instance', target: { kind: 'work', workItemId: 'item-a' }, query: 'fictional' })
    await click('View full detail')
    await click('Load more detail')
    assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(([endpoint]) => endpoint === 'memory-side-read').map(([, payload]) => payload))), [
      { instanceId: 'fictional-instance', target: { kind: 'work', workItemId: 'item-a' }, id: 'fictional-memory', maxBytes: 4096 },
      { instanceId: 'fictional-instance', target: { kind: 'work', workItemId: 'item-a' }, id: 'fictional-memory', after: 'next', maxBytes: 4096 },
    ])
    assert.equal(doc.querySelector('.bt-product-memory-detail pre')?.textContent, 'fictional note end')
    await select('Reader', 'main', dialog)
    assert.equal(doc.querySelector('.bt-product-memory-detail'), null)
    await React.act(async () => {
      doc.querySelector('dialog[open]').dispatchEvent(new dom.window.Event('cancel', { bubbles: true, cancelable: true }))
    })
    assert.equal(doc.querySelector('dialog')?.hasAttribute('data-leaving'), true)
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 170)) })
    assert.equal(doc.querySelector('dialog[open]'), null)
    await click('Open memory dialog')
    await change('Side query', 'stale')
    await click('Search')
    assert.ok(resolvePendingSideQuery)
    await render({ binding: { instanceId: 'other-instance' }, works: [] })
    assert.equal(doc.querySelector('.bt-mem-entry-text')?.textContent, undefined)
    await React.act(async () => resolvePendingSideQuery([
      { id: 'old-instance-entry', scope: { kind: 'main' }, snippet: 'old instance data' },
    ]))
    assert.equal(doc.body.textContent.includes('old instance data'), false)
  })
})

test('memory settings show source evidence, review proposals and edit only the current revision', async () => {
  const original = { id: 'entry', text: 'Project fact', revision: 1, createdAt: 1, updatedAt: 2,
    scope: { kind: 'shared', main: false, conversationIds: ['other'], workItemIds: ['item-a'] },
    confirmation: { status: 'verified', confirmedAt: 1, reason: 'Checked report', proposalId: 'approved-learning',
      source: { role: 'router', workBriefId: 'brief-release' } },
    fact: { id: 'fact-route', scope: { kind: 'project', projectId: 'project-api' }, workspaceId: 'workspace-team', revision: 4 },
    validity: 'current', pagination: { truncated: false } }
  let entry = original
  const proposal = { id: 'review', scope: { kind: 'main', conversationId: 'other' }, reason: 'Check the source',
    text: 'A possible preference', source: { role: 'main', conversationId: 'other' }, conflict: true,
    createdAt: 1, expiresAt: Date.now() + 60000 }
  let proposals = [proposal, { ...proposal, id: 'reject', text: 'Another possible preference' }]
  const calls = []
  const call = async (endpoint, payload) => {
    calls.push([endpoint, JSON.parse(JSON.stringify(payload))])
    if (endpoint === 'memory-list') return { items: entry ? [entry] : [] }
    if (endpoint === 'memory-import-list') return { items: [] }
    if (endpoint === 'memory-proposals') return proposals
    if (endpoint === 'memory-decide') {
      proposals = proposals.filter(item => item.id !== payload.proposalId)
      return { status: payload.approve ? 'approved' : 'declined' }
    }
    if (endpoint === 'memory-read') return entry
    if (endpoint === 'project-index-read') return { id: 'fact-route', revision: 4, text: 'Verified project evidence',
      evidence: { summary: 'Release summary', evidence: 'Route tests passed' } }
    if (endpoint === 'memory-share') {
      const scope = payload.conversationIds.length ? original.scope : { kind: 'main', conversationId: 'other' }
      entry = { ...entry, scope, revision: entry.revision + 1 }
      return { ...entry, status: 'shared' }
    }
    if (endpoint === 'memory-correct') {
      entry = { ...entry, text: payload.text, revision: entry.revision + 1, canUndo: true, fact: undefined,
        confirmation: { status: 'corrected', confirmedAt: 3, source: { role: 'user' }, reason: payload.reason } }
      return { ...entry, status: 'corrected' }
    }
    if (endpoint === 'memory-undo') {
      entry = { ...original, scope: entry.scope, revision: entry.revision + 1 }
      return { ...entry, status: 'undone' }
    }
    if (endpoint === 'memory-forget') { entry = null; return { status: 'forgotten' } }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withMemorySettings(call, async ({ doc, click, change, render, React: { act } }) => {
    const retrieval = [...doc.querySelectorAll('details')].find(item => item.textContent.includes(retrievalDescription))
    assert.ok(retrieval, 'review retrieval scope and context cost on demand')
    assert.equal(retrieval.open, false)
    assert.match(doc.body.textContent, /This proposal differs from its source/u)
    await click('Approve')
    await click('Decline')
    assert.deepEqual(calls.filter(([name]) => name === 'memory-decide').map(([, value]) => [value.proposalId, value.approve]),
      [['review', true], ['reject', false]])
    await click('View full detail')
    const detail = () => doc.querySelector('.bt-product-memory-detail')
    assert.equal(doc.activeElement, detail())
    let outerKeys = 0
    doc.body.addEventListener('keydown', () => { outerKeys++ })
    const escape = () => doc.activeElement.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await act(async () => escape())
    assert.equal(detail(), null)
    assert.equal(doc.activeElement.textContent, 'View full detail')
    assert.equal(outerKeys, 0)
    await click('View full detail')
    for (const label of ['Verified', 'Checked report', 'approved-learning', 'brief-release', 'other', 'fact-route']) {
      assert.ok(detail().textContent.includes(label), label)
    }
    const mainReader = [...detail().querySelectorAll('input[type=checkbox]')]
      .find(input => input.parentElement.textContent === 'Main')
    assert.equal(mainReader.checked, false)
    await act(async () => { mainReader.focus(); mainReader.click() })
    assert.equal(mainReader.checked, true)
    await act(async () => escape())
    assert.equal(mainReader.checked, false)
    assert.equal(doc.activeElement, mainReader)
    assert.ok(detail())
    assert.equal(outerKeys, 0)
    const savedReader = [...detail().querySelectorAll('input[type=checkbox]')]
      .find(input => input.parentElement.textContent.includes('other'))
    await act(async () => { savedReader.focus(); savedReader.click() })
    assert.equal(savedReader.checked, false)
    await act(async () => escape())
    assert.equal(savedReader.checked, true)
    assert.equal(doc.activeElement, savedReader)
    await click('View evidence')
    assert.match(detail().textContent, /Route tests passed/u)
    assert.deepEqual(calls.find(([name]) => name === 'project-index-read')[1], { instanceId: 'fictional-instance',
      id: 'fact-route', maxBytes: 4096, workspaceId: 'workspace-team', projectId: 'project-api' })
    await click('Update sharing')
    await click('Revoke sharing')
    const shares = calls.filter(([name]) => name === 'memory-share').map(([, value]) => value)
    assert.deepEqual(shares.map(value => [value.expectedRevision, value.main, value.conversationIds, value.workItemIds]),
      [[1, false, ['other'], ['item-a']], [2, false, [], []]])
    assert.doesNotMatch(detail().textContent, /Route tests passed/u)
    await click('Correct memory')
    assert.equal(doc.activeElement.getAttribute('aria-label'), 'Corrected memory')
    await act(async () => escape())
    assert.ok(detail())
    assert.equal(doc.querySelector('[aria-label="Corrected memory"]'), null)
    assert.equal(doc.activeElement.textContent, 'Correct memory')
    assert.equal(outerKeys, 0)
    await click('Correct memory')
    await change('Corrected memory', 'Replacement fact')
    await change('Correction reason', 'Manual review')
    await click('Save changes')
    const correct = calls.find(([name]) => name === 'memory-correct')[1]
    assert.ok(correct.commandId)
    assert.deepEqual(correct, { commandId: correct.commandId, id: 'entry', expectedRevision: 3,
      instanceId: 'fictional-instance', text: 'Replacement fact', reason: 'Manual review' })
    assert.match(detail().textContent, /Replacement fact/u)
    assert.doesNotMatch(detail().textContent, /Project fact|fact-route/u)
    await click('Correct memory')
    await act(async () => escape())
    assert.equal(doc.activeElement.textContent, 'Correct memory')
    await act(async () => escape())
    assert.equal(detail(), null)
    assert.equal(doc.activeElement, doc.querySelector('.bt-product-memory-entry [aria-expanded=false]'))
    await click('View full detail')
    await click('Undo correction')
    assert.equal(calls.find(([name]) => name === 'memory-undo')[1].expectedRevision, 4)
    assert.match(detail().textContent, /Project fact/u)
    await click('Remove from memory')
    await click('Click again to remove')
    assert.equal(calls.find(([name]) => name === 'memory-forget')[1].expectedRevision, 5)
    assert.equal(detail(), null)
    assert.doesNotMatch(doc.body.textContent, /Project fact|Replacement fact/u)
    const count = calls.length
    await render({ readOnly: true })
    assert.equal(doc.querySelector('button'), null)
    assert.equal(calls.length, count)
    assert.ok(doc.body.textContent.includes(retrievalDescription))
    assert.match(DICTIONARY.zh[retrievalDescription], /无需向量模型.*不会单独发起模型请求.*上下文额度/u)
  })
})

test('a changed source is never shown as the reviewed evidence and refresh drops the old detail', async () => {
  const item = { id: 'entry', text: 'Historical fact', revision: 2, scope: { kind: 'main' }, createdAt: 1, updatedAt: 1,
    fact: { id: 'fact-example', revision: 1, scope: { kind: 'global' } }, validity: 'current', pagination: { truncated: false } }
  let current = item
  const call = async endpoint => {
    if (endpoint === 'memory-list') return { items: [current] }
    if (endpoint === 'memory-proposals') return []
    if (endpoint === 'memory-import-list') return { items: [] }
    if (endpoint === 'memory-read') return current
    if (endpoint === 'project-index-read') return { id: item.fact.id, revision: 2, text: 'Unreviewed replacement' }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withMemorySettings(call, async ({ doc, click }) => {
    await click('View full detail')
    await click('View evidence')
    assert.match(doc.body.textContent, /Evidence changed or expired/u)
    assert.doesNotMatch(doc.body.textContent, /Unreviewed replacement/u)
    current = { ...item, validity: 'conflict' }
    await click('Search')
    assert.equal(doc.querySelector('.bt-product-memory-detail'), null)
    await click('View full detail')
    assert.match(doc.body.textContent, /Conflict/u)
    assert.doesNotMatch(doc.body.textContent, /Update sharing|View evidence|Undo correction/u)
  })
})

test('read-only context uses the exact Main generation and shows policy sources separately from recorded actions', async () => {
  const calls = []
  let page = { role: 'main', items: [{ id: 'turn-zero', role: 'main', generation: '0', current: true,
    observedAt: 1, provider: 'fixture-provider', model: 'fixture-model', windowTokens: 10000,
    reserveTokens: 1000, remaining: { kind: 'actual', tokens: 0 }, pressure: 'compact',
    checkpoint: true, compacted: false }],
  contextPolicy: { thresholds: { reduce: 0.45, externalize: 0.7, checkpoint: 0.8, compact: 0.9 },
    overrides: ['reduce'], routerHandoff: 0.85 } }
  const call = async (endpoint, payload) => {
    calls.push([endpoint, JSON.parse(JSON.stringify(payload))])
    assert.equal(endpoint, 'observe-context')
    return page
  }
  await withMemorySettings(call, async ({ doc, render, click }) => {
    assert.deepEqual(calls, [['observe-context', { instanceId: 'fictional-instance', conversationId: 'conversation-b', limit: 1, generation: '0' }]])
    assert.match(doc.body.textContent, /0 · Actual/u)
    const policy = [...doc.querySelectorAll('details')].find(item => item.querySelector('summary')?.textContent.includes('Effective thresholds'))
    assert.ok(policy, 'inspect Host thresholds on demand')
    assert.equal(policy.open, false)
    policy.querySelector('summary').click()
    assert.equal(policy.open, true)
    assert.match(policy.textContent, /45% · Host configuration/u)
    assert.match(doc.body.textContent, /90% · Host default/u)
    assert.match(doc.body.textContent, /85%/u)
    assert.match(doc.body.textContent, /Projected pressureCompress history/u)
    assert.match(doc.body.textContent, /Recorded actionsCheckpoint saved/u)
    assert.doesNotMatch(doc.body.textContent, /History compressed/u)
    assert.equal(doc.querySelectorAll('textarea,input,button[aria-haspopup="menu"]').length, 0)
    page = { role: 'main', items: [{ ...page.items[0], generation: '0', current: false, model: 'old-model' }] }
    await render({ binding: { instanceId: 'fictional-instance', generation: 1 } })
    assert.equal(calls.at(-1)[1].generation, '1')
    assert.match(doc.body.textContent, /No turn context recorded/u)
    assert.match(doc.body.textContent, /This Host has not reported its effective context policy/u)
    assert.doesNotMatch(doc.body.textContent, /old-model|fixture-model|45%/u)
    page = { role: 'worker', items: [] }
    await click('Refresh')
    assert.match(doc.body.textContent, /Turn context is unavailable/u)
  }, { readOnly: true, conversationId: 'conversation-b', binding: { instanceId: 'fictional-instance', generation: 0 } })
})

test('same-instance identity changes abort old queries and revoked access clears memory and import previews', async () => {
  const pendingQuery = Promise.withResolvers()
  const pendingImport = Promise.withResolvers()
  const denied = Object.assign(new Error('Fixture permission changed'), { code: 'INSTANCE_NOT_AUTHORIZED' })
  const revocations = []
  const calls = []
  const preview = { id: 'batch-a', sourceName: 'fictional.json', sourceHash: 'fixture-hash',
    status: 'ready', targetInstanceId: 'fictional-instance', origin: { owner: 'Fixture' },
    items: [{ sourceId: 'source-a', status: 'ready', originalScope: { kind: 'main' }, text: 'Visible import preview' }] }
  let importReads = 0
  let revoke = false
  const call = async (endpoint, payload, signal) => {
    calls.push({ endpoint, payload, signal })
    if (revoke) throw denied
    if (endpoint === 'memory-list') return { items: [{ id: 'fixture-entry', text: 'Fixture saved note', revision: 1,
      scope: { kind: 'main' }, createdAt: 1, updatedAt: 1 }] }
    if (endpoint === 'memory-proposals') return []
    if (endpoint === 'observe-context') return { role: 'main', items: [] }
    if (endpoint === 'memory-import-list') return { items: [{ id: 'batch-a', sourceName: 'fictional.json', status: 'ready' }] }
    if (endpoint === 'memory-import-read') return ++importReads === 1 ? pendingImport.promise : preview
    if (endpoint === 'memory-side-query') return pendingQuery.promise
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  const onRevoked = error => revocations.push(error.code)
  await withMemorySettings(call, async ({ doc, React, click, change, render, select }) => {
    await select('Saved memory imports', 'batch-a')
    await click('Open import')
    const reads = calls.filter(item => item.endpoint === 'memory-import-read')
    assert.equal(reads.length, 1)
    await render({ scope: 'identity-b', onRevoked })
    assert.ok(reads.every(item => item.signal.aborted))
    await React.act(async () => {
      pendingImport.resolve({ id: 'batch-a', sourceName: 'fictional.json', sourceHash: 'fixture-hash',
        status: 'ready', targetInstanceId: 'fictional-instance', origin: { owner: 'Fixture' },
        items: [{ sourceId: 'source-a', status: 'ready', originalScope: { kind: 'main' }, text: 'Old identity import text' }] })
    })
    assert.doesNotMatch(doc.body.textContent, /Old identity|fixture-hash/u)
    await select('Saved memory imports', 'batch-a')
    await click('Open import')
    assert.match(doc.body.textContent, /Visible import preview/u)
    await click('Open memory dialog')
    await change('Side query', 'fictional')
    await click('Search')
    const query = calls.find(item => item.endpoint === 'memory-side-query')
    assert.ok(query)
    assert.equal(query.signal.aborted, false)
    await render({ scope: 'identity-c', onRevoked })
    assert.ok(query.signal.aborted)
    await React.act(async () => pendingQuery.resolve([
      { id: 'old-match', scope: { kind: 'main' }, snippet: 'Old identity query result' },
    ]))
    assert.doesNotMatch(doc.body.textContent, /Old identity|Visible import preview|fixture-hash/u)
    await select('Saved memory imports', 'batch-a')
    await click('Open import')
    assert.match(doc.body.textContent, /Visible import preview/u)
    await click('Open memory dialog')
    await change('Side query', 'fictional')
    revoke = true
    await click('Search')
    assert.match(doc.body.textContent, /Memory access changed/u)
    assert.doesNotMatch(doc.body.textContent, /Fixture saved note|Visible import preview|fixture-hash/u)
    assert.equal(doc.querySelector('input,textarea,dialog'), null)
    assert.deepEqual(revocations, ['INSTANCE_NOT_AUTHORIZED'])
  }, { scope: 'identity-a', onRevoked })
})

test('memory readers preserve same-title Main identities and cancelled previews never enable a write', async () => {
  const calls = []
  const conversations = [{ conversationId: 'conversation-a', title: 'Same title' }, { conversationId: 'conversation-b', title: 'Same title' }]
  const call = async (endpoint, payload) => {
    calls.push([endpoint, JSON.parse(JSON.stringify(payload))])
    if (endpoint === 'memory-list') return { items: [] }
    if (endpoint === 'memory-proposals') return []
    if (endpoint === 'memory-import-list') return { items: [] }
    if (endpoint === 'observe-context') return { role: 'main', items: [] }
    if (endpoint === 'memory-side-query') return [{ id: 'fixture-match', scope: payload.target, snippet: 'Selected reader result' }]
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withMemorySettings(call, async ({ doc, click, change, trigger, press, select }) => {
    await click('Open memory dialog')
    const field = trigger('Main conversation')
    assert.equal(field.dataset.value, 'conversation-b')
    const menu = await openMenu(field, press)
    assert.deepEqual([...menu.querySelectorAll('[role=menuitemradio]')].slice(1).map(option => option.textContent),
      ['Same title · conversation-a', 'Same title · conversation-b'])
    await press(field)
    await change('Side query', 'fictional')
    await click('Search')
    assert.deepEqual(calls.find(([endpoint]) => endpoint === 'memory-side-query')[1].target,
      { kind: 'main', conversationId: 'conversation-b' })
    await select('Main conversation', 'conversation-a')
    assert.doesNotMatch(doc.body.textContent, /Selected reader result/u)
    await click('Search')
    assert.deepEqual(calls.filter(([endpoint]) => endpoint === 'memory-side-query').at(-1)[1].target,
      { kind: 'main', conversationId: 'conversation-a' })
  }, { conversations, conversationId: 'conversation-b' })
})

test('correction conflicts keep the user draft and require a new explicit save against the current revision', async () => {
  let entry = { id: 'entry', text: 'Original fixture fact', revision: 1, scope: { kind: 'main' },
    createdAt: 1, updatedAt: 1, pagination: { truncated: false } }
  const writes = []
  const call = async (endpoint, payload) => {
    if (endpoint === 'memory-list') return { items: [entry] }
    if (endpoint === 'memory-proposals') return []
    if (endpoint === 'memory-import-list') return { items: [] }
    if (endpoint === 'observe-context') return { role: 'main', items: [] }
    if (endpoint === 'memory-read') return entry
    if (endpoint === 'memory-correct') {
      writes.push(JSON.parse(JSON.stringify(payload)))
      if (writes.length === 1) {
        entry = { ...entry, text: 'Latest saved fixture fact', revision: 2 }
        throw Object.assign(new Error('Fixture revision changed'), { code: 'MEMORY_STALE' })
      }
      entry = { ...entry, text: payload.text, revision: 3 }
      return { id: entry.id, revision: 3, status: 'corrected' }
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withMemorySettings(call, async ({ doc, click, change, edits }) => {
    await click('View full detail')
    await click('Correct memory')
    await change('Corrected memory', 'User correction draft')
    await change('Correction reason', 'Fixture review')
    assert.equal(edits.size, 1)
    await click('Save changes')
    assert.equal(writes.length, 1)
    assert.match(doc.body.textContent, /Latest saved fixture fact/u)
    assert.match(doc.body.textContent, /Compare the latest text above/u)
    assert.equal(doc.querySelector('[aria-label="Corrected memory"]').value, 'User correction draft')
    await click('Save changes')
    assert.deepEqual(writes.map(item => item.expectedRevision), [1, 2])
    assert.notEqual(writes[0].commandId, writes[1].commandId)
    assert.match(doc.querySelector('.bt-product-memory-detail').textContent, /User correction draft/u)
    assert.equal(edits.size, 0)
  })
})

test('saving private memory keeps the owner separate from the access target', async () => {
  const works = ['item-a', 'item-b'].map(workItemId => ({ brief: { workItemId }, receipt: { status: 'accepted' } }))
  const calls = []
  await withMemorySettings(async (endpoint, input) => {
    calls.push([endpoint, input])
    if (endpoint === 'memory-access-read') return { revision: 1, enabled: false }
    if (endpoint === 'memory-save') return { status: 'saved' }
    if (endpoint === 'memory-proposals') return []
    return { items: [] }
  }, async ({ click, change, edits, select, trigger, render }) => {
    await select('Work', 'item-b')
    assert.equal(calls.find(([name]) => name === 'memory-access-read')[1].workItemId, 'item-b')
    assert.equal(edits.size, 0)
    await select('Owner', 'work')
    assert.equal(edits.size, 1)
    const form = trigger('Owner').form
    await select('Work', 'item-a', form)
    await change('Memory text', 'Fixture fact')
    await render({ works: works.slice(1) })
    assert.equal(trigger('Work', form).dataset.value, '')
    assert.ok(form.querySelector('[type=submit]').disabled)
    await render({ works })
    await select('Work', 'item-a', form)
    await click('Save')
    const saved = calls.find(([name]) => name === 'memory-save')[1]
    assert.deepEqual({ ...saved.scope }, { kind: 'work', workItemId: 'item-a' })
    assert.equal(edits.size, 0)
  }, { works })
})

test('a lost save reply retains its command identity and the current conversation outside the loaded list', async () => {
  const writes = []
  let saved = null
  const call = async (endpoint, payload) => {
    if (endpoint === 'memory-list') return { items: saved ? [saved] : [] }
    if (endpoint === 'memory-proposals') return []
    if (endpoint === 'memory-import-list') return { items: [] }
    if (endpoint === 'observe-context') return { role: 'main', items: [] }
    if (endpoint === 'memory-save') {
      writes.push(JSON.parse(JSON.stringify(payload)))
      saved ??= { id: 'saved-once', scope: payload.scope, text: payload.text, revision: 1, createdAt: 1, updatedAt: 1 }
      if (writes.length === 1) throw Object.assign(new Error('Fixture reply lost · Bearer sample-private'), { code: 'NETWORK' })
      return { id: saved.id, status: 'saved', revision: 1 }
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withMemorySettings(call, async ({ doc, click, change, edits, trigger }) => {
    assert.equal(trigger('Main').dataset.value, 'not-in-loaded-page')
    await change('Memory text', 'Fixture lasting note')
    assert.equal(edits.size, 1)
    await click('Save')
    assert.match(doc.body.textContent, /Fixture reply lost/u)
    assert.doesNotMatch(doc.body.textContent, /sample-private/u)
    assert.equal(doc.querySelector('[aria-label="Memory text"]').value, 'Fixture lasting note')
    await click('Save')
    assert.equal(writes.length, 2)
    assert.equal(writes[0].commandId, writes[1].commandId)
    assert.deepEqual(writes[1].scope, { kind: 'main', conversationId: 'not-in-loaded-page' })
    assert.equal(doc.querySelectorAll('.bt-product-memory-entry').length, 1)
    assert.equal(doc.querySelector('[aria-label="Memory text"]').value, '')
    assert.equal(edits.size, 0)
  }, { conversationId: 'not-in-loaded-page' })
})

test('memory translations preserve interpolation and styles wrap the actual preview elements', async () => {
  assert.deepEqual(Object.keys(productMemoryZh), Object.keys(productMemoryZhTW))
  const placeholders = value => [...value.matchAll(/\{[a-zA-Z]+\}/gu)].map(match => match[0]).sort()
  for (const [key, value] of Object.entries(productMemoryZh)) {
    assert.ok(value.trim(), key)
    assert.ok(productMemoryZhTW[key].trim(), key)
    assert.deepEqual(placeholders(value), placeholders(key), key)
    assert.deepEqual(placeholders(productMemoryZhTW[key]), placeholders(key), key)
  }
  const call = async endpoint => endpoint === 'memory-proposals' ? [] : { items: [] }
  await withMemorySettings(call, async ({ css }) => {
    assert.match(css, /\.bt-product-memory pre\{[^}]*white-space:pre-wrap;overflow-wrap:anywhere/u)
    assert.match(css, /\.bt-product-memory textarea\{[^}]*width:100%[^}]*overflow-wrap:anywhere/u)
    assert.match(css, /@container bt-memory \(width < 640px\)/u)
    assert.match(css, /grid-template-columns:minmax\(0,1fr\)/u)
    assert.match(css, /:focus-visible/u)
  })
})
