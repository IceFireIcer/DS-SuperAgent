import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

const turn = { id: 'new', role: 'main', current: true, generation: '1', startSeq: 12, endSeq: 17, observedAt: 500,
  model: 'mock-model', windowTokens: 4096, reserveTokens: 512, input: { kind: 'actual', tokens: 631 },
  output: { kind: 'unavailable' }, remaining: { kind: 'estimated', tokens: 2953 }, estimates: { task: 250 },
  origins: [{ kind: 'memory', id: 'allowed-memory', mode: 'reference' }], tools: ['read_file', 'read_memory'], called: ['read_file'],
  loaded: [{ kind: 'skill', name: 'review', uses: 1 }], evidence: [{ id: 'file', totalBytes: 6400, source: 'read_file', available: true }] }
const previous = { ...turn, id: 'old', current: false, generation: '0', model: 'old-model', compacted: true,
  handoff: { reason: 'CONTEXT_WINDOW', generation: '1' }, evidence: [{ totalBytes: 5000, available: false }] }

test('turn selection separates measured and estimated usage, historical loading and live capabilities', async t => {
  const { document, click, findButton, requests } = await mountProduct(t, { responses: {
    'observe-context': payload => payload.after ? { role: 'main', items: [previous] }
      : { role: 'main', items: [turn], cursor: 'older', currentCapabilities: [{ kind: 'mcp', name: 'search' }] },
    'observe-context-evidence': payload => {
      if (payload.after) throw new Error('Private diagnostic data')
      return { turnId: turn.id, evidenceId: 'file', text: 'Authorized original', pagination: { cursor: 'page-two' } }
    },
  } })
  await click(document.querySelector('[data-context-role="main"]'))
  const dialog = document.querySelector('.bt-context-dialog')
  const action = label => click(findButton(label, dialog))
  assert.match(dialog.textContent, /631 · Actual/u)
  assert.match(dialog.textContent, /Estimated/u)
  assert.match(dialog.textContent, /Output tokensUnavailable/u)
  assert.match(dialog.textContent, /allowed-memory/u)
  assert.match(dialog.textContent, /Loaded this turnSkill review/u)
  assert.match(dialog.textContent, /Available nowMCP tool search/u)
  await action('View evidence')
  assert.equal(dialog.querySelector('pre').textContent, 'Authorized original')
  await action('Next evidence page')
  const payload = requests.findLast(item => item.endpoint === 'observe-context-evidence').payload
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), { instanceId: 'fixture', conversationId: 'main', turnId: turn.id,
    evidenceId: 'file', after: 'page-two', maxBytes: 4096 })
  assert.doesNotMatch(dialog.textContent, /Authorized original|Private diagnostic data/u)
  assert.match(dialog.querySelector('[role=alert]').textContent, /no longer available/u)
  await action('Earlier turns')
  assert.match(dialog.textContent, /Historical generation/u)
  assert.match(dialog.textContent, /History compressed/u)
  assert.match(dialog.textContent, /Context window reached/u)
  assert.equal(findButton('View evidence', dialog), undefined)
  await action('Latest turns')
  assert.match(dialog.textContent, /mock-model/u)
})

test('late evidence and turn responses are discarded after changing turn or closing the observer', async t => {
  const spill = Promise.withResolvers()
  const refresh = Promise.withResolvers()
  let opened = 0
  const { act, document, click, findButton, window } = await mountProduct(t, { responses: {
    'observe-context': () => ++opened === 1 ? { role: 'main', items: [turn, previous] } : refresh.promise,
    'observe-context-evidence': () => spill.promise,
  } })
  await click(document.querySelector('[data-context-role="main"]'))
  const dialog = document.querySelector('.bt-context-dialog')
  await click(findButton('View evidence', dialog))
  await act(async () => {
    const selector = dialog.querySelector('select')
    selector.value = previous.id
    selector.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await act(async () => spill.resolve({ turnId: turn.id, evidenceId: 'file', text: 'Late evidence' }))
  assert.doesNotMatch(dialog.textContent, /Late evidence|mock-model/u)
  assert.match(dialog.textContent, /old-model/u)
  await click(findButton('Latest turns', dialog))
  await click(findButton('Close', dialog))
  await act(async () => refresh.resolve({ role: 'main', items: [turn] }))
  assert.equal(document.querySelector('.bt-context-dialog'), null)
  assert.doesNotMatch(document.body.textContent, /mock-model/u)
})
