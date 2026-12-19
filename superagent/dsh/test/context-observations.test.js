import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CONTEXT_PRESSURE_CSS } from '../src/client/context-pressure.js'
import { CONTEXT_USAGE_CSS } from '../src/client/context-usage.js'
import { ROLE_CARDS_CSS } from '../src/client/role-cards.js'
import { mountProduct } from './helpers/mount-product.js'

const turn = { id: 'new', role: 'main', current: true, generation: '1', startSeq: 12, endSeq: 17, observedAt: 500,
  model: 'mock-model', windowTokens: 4096, reserveTokens: 512, input: { kind: 'actual', tokens: 631 },
  output: { kind: 'unavailable' }, remaining: { kind: 'estimated', tokens: 2953 }, estimates: { task: 250 },
  origins: [{ kind: 'memory', id: 'allowed-memory', mode: 'reference' }], tools: ['read_file', 'read_memory'], called: ['read_file'],
  loaded: [{ kind: 'skill', name: 'review', uses: 1 }], evidence: [{ id: 'file', totalBytes: 6400, source: 'read_file', available: true }] }
const previous = { ...turn, id: 'old', current: false, generation: '0', model: 'old-model', compacted: true,
  handoff: { reason: 'CONTEXT_WINDOW', generation: '1' }, evidence: [{ totalBytes: 5000, available: false }] }
const policy = { thresholds: { reduce: 0.5, externalize: 0.7, checkpoint: 0.8, compact: 0.9 } }
const spike = { ...turn, estimates: { results: 2200 }, usage: { calls: 1, reportedCalls: 1, totalTokens: 3200, costs: [] },
  pressureHistory: [{ id: 'report', policy, forecast: { projectedTokens: 3100, windowTokens: 4096, pressure: 'externalize' },
    actions: [{ id: 'spill', kind: 'externalize', status: 'applied', trigger: 'inline-limit', at: 400,
      totalBytes: 6400, evidenceId: 'file' }] }] }

test('Main opens one shared usage and pressure page from the role comparison and reads an external result only on demand', async t => {
  assert.ok(ROLE_CARDS_CSS.includes(CONTEXT_USAGE_CSS))
  assert.ok(ROLE_CARDS_CSS.includes(CONTEXT_PRESSURE_CSS))
  const { document, click, findButton, key, requests } = await mountProduct(t, { extensions: window => { window.innerWidth = 1000 },
    responses: {
      'work-members': () => ({ workers: [], navigation: { mainId: 'main', conversationId: 'main', mainSessionId: 'main-fixture',
        generation: 1, remaining: { ...turn.remaining, generation: '1', turnId: turn.id, startSeq: 12, endSeq: 17 },
        routerRemaining: { kind: 'unavailable' }, active: [], history: [] } }),
      'observe-context': () => ({ role: 'main', items: [spike, previous], contextPolicy: policy }),
      'observe-context-evidence': () => ({ turnId: turn.id, evidenceId: 'file', text: 'Scoped tool result' }),
    } })
  const reads = () => requests.filter(item => item.endpoint.startsWith('observe-context'))
  await click(findButton('Context by role'))
  assert.equal(reads().length, 0)
  const trigger = document.querySelector('[data-context-row="main"] [data-context-role="main"]')
  await click(trigger)
  const dialog = document.querySelector('.bt-context-dialog')
  assert.deepEqual(JSON.parse(JSON.stringify(reads())), [
    { endpoint: 'observe-context', payload: { instanceId: 'fixture', conversationId: 'main', limit: 20 } },
  ])
  assert.equal(dialog.querySelectorAll('.bt-usage-trend li').length, 2)
  assert.equal(dialog.querySelectorAll('[data-category]').length, 7)
  assert.match(dialog.querySelector('.bt-usage-details').textContent, /3,200 · Actual.*≈2,200 · Estimated/u)
  assert.match(dialog.querySelector('.bt-pressure').textContent, /Next request thresholds/u)
  assert.match(dialog.querySelector('.bt-pressure-count').textContent, /External results 1/u)
  await click(dialog.querySelector('.bt-pressure-action summary'))
  assert.equal(reads().length, 1)
  assert.equal([...dialog.querySelectorAll('button')].filter(node => node.textContent === 'View evidence').length, 1)
  await click(findButton('View evidence', dialog))
  assert.equal(reads()[1].endpoint, 'observe-context-evidence')
  assert.equal(reads()[1].payload.turnId, turn.id)
  assert.equal(dialog.querySelector('.bt-pressure pre').textContent, 'Scoped tool result')
  await key(findButton('Previous turn', dialog), 'ArrowLeft')
  assert.match(dialog.querySelector('.bt-usage-details').textContent, /old-model/u)
  assert.match(dialog.querySelector('.bt-pressure').textContent, /Historical generation 0/u)
  assert.doesNotMatch(dialog.textContent, /Next request thresholds|Scoped tool result/u)
  assert.equal(reads().length, 2)
  await key(findButton('Next turn', dialog), 'Escape')
  assert.equal(document.querySelector('.bt-context-dialog'), null)
  assert.equal(document.activeElement, trigger)
})

test('the sidebar keeps the current policy when paging back and forth without applying it to older turns', async t => {
  const { document, click, findButton, requests } = await mountProduct(t, { responses: {
    'observe-context': request => request.after ? { role: 'main', items: [{ ...previous, current: true, generation: '1' }] }
      : { role: 'main', items: [spike], contextPolicy: policy, cursor: 'earlier' },
  } })
  const trigger = document.querySelector('[data-context-role="main"]')
  await click(trigger)
  const dialog = document.querySelector('.bt-context-dialog')
  const pressure = () => dialog.querySelector('.bt-pressure').textContent
  assert.match(pressure(), /Next request thresholds/u)
  await click(findButton('Earlier turns', dialog))
  assert.doesNotMatch(pressure(), /Next request thresholds/u)
  await click(findButton('Next turn', dialog))
  assert.match(pressure(), /Next request thresholds/u)
  assert.equal(requests.filter(item => item.endpoint === 'observe-context').length, 2)
  await click(findButton('Back to Main', dialog))
  assert.equal(document.activeElement, trigger)
})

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
