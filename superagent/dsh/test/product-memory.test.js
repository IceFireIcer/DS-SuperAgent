import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { DICTIONARY } from '../src/client/i18n.js'

const retrievalDescription = 'Search runs locally on authorized memories and project information. The current agent decides what to use during its normal request. Retrieval needs no vector model or extra model call. Selected text uses part of the current context window.'

const plugin = dirname(dirname(fileURLToPath(import.meta.url)))
const harness = process.env.DSH_HARNESS ?? join(plugin, 'dev', 'harness')
const requireHarness = createRequire(join(harness, 'package.json'))
const { JSDOM } = requireHarness('jsdom')

async function withMemorySettings(call, scenario) {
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
    const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/product-memory.js')],
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
      external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'] })
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, { module, exports: module.exports,
      require: id => id === 'react' ? React : id === '@deepseek-ai/dsh-client-ui-primitives' ? {} : requireHarness(id),
      window: dom.window, document: dom.window.document, crypto: globalThis.crypto,
      Intl, Date, AbortController, setTimeout, clearTimeout, console })
    const root = createRoot(dom.window.document.querySelector('#root'))
    const doc = dom.window.document
    const change = async (label, value) => React.act(async () => {
      const field = doc.querySelector(`[aria-label="${label}"]`)
      assert.ok(field, `Missing field: ${label}`)
      const proto = Object.getPrototypeOf(field)
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, value)
      field.dispatchEvent(new dom.window.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    })
    const click = async label => React.act(async () => {
      const button = [...doc.querySelectorAll('button')].find(item => item.textContent === label && !item.disabled)
      assert.ok(button, `Missing button: ${label}`)
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
    const render = props => React.act(async () => root.render(React.createElement(module.exports.ProductMemorySettings,
      { binding: { instanceId: 'fictional-instance' }, works: [{ brief: { workItemId: 'item-a', goal: 'Fictional work' },
        receipt: { status: 'accepted' } }], call, ...props })))
    try {
      await render()
      await scenario({ doc, dom, React, click, change, render })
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
      return [{ id: 'fictional-memory', scope: { kind: 'work', workItemId: 'item-a' }, snippet: 'fictional note' }]
    }
    if (endpoint === 'memory-side-read') return payload.after
      ? { id: payload.id, text: ' end', pagination: { truncated: false } }
      : { id: payload.id, text: 'fictional note', pagination: { truncated: true, cursor: 'next' } }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  await withMemorySettings(call, async ({ doc, dom, React, click, change, render }) => {
    assert.equal(doc.querySelector('dialog[open]'), null)
    await click('Open memory dialog')
    assert.ok(doc.querySelector('dialog[open]'))
    await change('Reader', 'work')
    await change('Work', 'item-a')
    await change('Side query', 'fictional')
    await click('Search')
    assert.deepEqual(JSON.parse(JSON.stringify(calls.find(([endpoint]) => endpoint === 'memory-side-query')?.[1])),
      { instanceId: 'fictional-instance', target: { kind: 'work', workItemId: 'item-a' }, query: 'fictional' })
    await click('View full detail')
    await click('Load more detail')
    assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(([endpoint]) => endpoint === 'memory-side-read').map(([, payload]) => payload))), [
      { instanceId: 'fictional-instance', target: { kind: 'work', workItemId: 'item-a' }, id: 'fictional-memory', maxBytes: 4096 },
      { instanceId: 'fictional-instance', target: { kind: 'work', workItemId: 'item-a' }, id: 'fictional-memory', after: 'next', maxBytes: 4096 },
    ])
    assert.equal(doc.querySelector('.bt-product-memory-detail pre')?.textContent, 'fictional note end')
    await change('Reader', 'main')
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
  await withMemorySettings(call, async ({ doc, click, change, render }) => {
    assert.ok(doc.body.textContent.includes(retrievalDescription))
    assert.match(doc.body.textContent, /This proposal differs from its source/u)
    await click('Approve')
    await click('Decline')
    assert.deepEqual(calls.filter(([name]) => name === 'memory-decide').map(([, value]) => [value.proposalId, value.approve]),
      [['review', true], ['reject', false]])
    await click('View full detail')
    const detail = () => doc.querySelector('.bt-product-memory-detail')
    for (const label of ['Verified', 'Checked report', 'approved-learning', 'brief-release', 'other', 'fact-route']) {
      assert.ok(detail().textContent.includes(label), label)
    }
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
    await change('Corrected memory', 'Replacement fact')
    await change('Correction reason', 'Manual review')
    await click('Save changes')
    const correct = calls.find(([name]) => name === 'memory-correct')[1]
    assert.ok(correct.commandId)
    assert.deepEqual(correct, { commandId: correct.commandId, id: 'entry', expectedRevision: 3,
      instanceId: 'fictional-instance', text: 'Replacement fact', reason: 'Manual review' })
    assert.match(detail().textContent, /Replacement fact/u)
    assert.doesNotMatch(detail().textContent, /Project fact|fact-route/u)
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
