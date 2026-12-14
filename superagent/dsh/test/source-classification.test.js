import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { SourceClassificationSettings } from '../src/client/source-classification.js'

test('source settings keep modes and limits local to one receiver and show classification evidence', async t => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const { window } = dom
  const { document } = window
  window.matchMedia = () => ({ matches: true })
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const requests = []
  const items = ['github', 'feishu', 'im'].map(kind => ({ kind, sourceInstanceId: `${kind}:fixture`, mode: 'off',
    revision: 3, classificationPrompt: 'Classify.', maxBatchSize: 3, classificationMaxTokens: 768, ruleIds: [], allowedBots: 0 }))
  let conflict = false
  const call = async (endpoint, payload) => {
    requests.push({ endpoint, payload })
    if (endpoint === 'source-classification') return { items }
    if (endpoint === 'source-classification-save') {
      if (conflict) throw Object.assign(new Error('private failure'), { code: 'POLICY_REVISION_CONFLICT' })
      return { ...items.find(item => item.sourceInstanceId === payload.sourceInstanceId), ...payload, revision: 4 }
    }
    assert.equal(endpoint, 'source-classification-history')
    return { items: [{ id: 'e', batchId: 'batch-123', threadId: 'incident', state: 'completed',
      classification: { mode: 'auto', hits: 1, calls: 1, routerCalls: 0, cost: 'unknown', model: 'fast' },
      items: [{ eventId: 'event-7', outcome: 'rejected', reason: 'Already fixed.', evidence: 'Check passed.' }] }] }
  }
  await act(async () => root.render(h(SourceClassificationSettings, { binding: { instanceId: 'fixture' }, call })))
  const [github, feishu, im] = document.querySelectorAll('section')
  const button = (section, label) => [...section.querySelectorAll('button')].find(node => node.textContent === label)
  const click = (section, label) => act(async () => button(section, label).click())
  const edit = (node, value) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, value)
    node.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await click(github, 'Observe')
  assert.match(github.textContent, /No bots or CI accounts/u)
  await click(feishu, 'Auto')
  assert.equal(im.querySelector('[aria-pressed=true]').textContent, 'Off')
  assert.equal(requests.length, 1)
  const [size, tokens] = feishu.querySelectorAll('input')
  await edit(size, '21')
  assert.equal(button(feishu, 'Save classification settings').disabled, true)
  await edit(size, '5')
  await edit(tokens, '1024')
  await edit(feishu.querySelector('textarea'), 'Find failed checks.')
  await click(feishu, 'Save classification settings')
  const saved = requests.at(-1)
  assert.deepEqual(saved, { endpoint: 'source-classification-save', payload: { instanceId: 'fixture', sourceInstanceId: 'feishu:fixture',
    commandId: saved.payload.commandId, expectedRevision: 3, mode: 'auto', maxBatchSize: 5,
    classificationPrompt: 'Find failed checks.', classificationMaxTokens: 1024 } })
  assert.equal(button(feishu, 'Save classification settings').disabled, true)
  await click(feishu, 'Recent decisions')
  assert.deepEqual(requests.at(-1).payload, { instanceId: 'fixture', sourceInstanceId: 'feishu:fixture' })
  assert.match(feishu.querySelector('details').textContent, /Cost unknown.*batch-123.*event-7.*Already fixed.*Check passed/u)
  conflict = true
  await click(im, 'Observe')
  await click(im, 'Save classification settings')
  assert.match(im.querySelector('[role=alert]').textContent, /Reload/u)
  assert.doesNotMatch(im.textContent, /private failure/u)
})
