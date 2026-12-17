import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DICTIONARY } from '../src/client/i18n.js'
import { mainHandoffZh, mainHandoffZhTW } from '../src/client/main-handoff-i18n.js'
import { handoffAnchor, isMainHandoff, MainHandoff } from '../src/client/main-handoff.js'
import { mergeMessages } from '../src/client/product-state.js'
import { mountProduct } from './helpers/mount-product.js'

const switchedAt = Date.UTC(2026, 11, 17, 12)
const marker = { id: 'main-session-rollover:child', role: 'system', status: 'completed', sequence: 7,
  text: 'Main context rolled over.', createdAt: switchedAt }

function render(t, handoff, current) {
  const html = renderToStaticMarkup(createElement(MainHandoff, { message: { ...marker, handoff }, current }))
  const { window } = new JSDOM(html)
  window.innerWidth = 1000
  t.after(() => window.close())
  return window.document.body.firstElementChild
}

test('Main handoff shows the recorded stages, first recovery and all nine inheritance checks', t => {
  const times = [switchedAt - 300, switchedAt - 200, switchedAt - 100, switchedAt, switchedAt + 100, switchedAt + 200]
  const details = render(t, {
    generation: 2, reason: 'source', throughMessage: 6, throughSeq: 33,
    preparedAt: times[0], checkpointAt: times[1], successorAt: times[2], switchedAt,
    failure: { code: 'MAIN_TURN_FAILED', createdAt: times[4] }, firstReply: { sequence: 9, createdAt: times[5] },
    goals: 3, requirements: 1, workCount: 3, queue: 2, queuedSequences: [5, 6], evidenceCount: 4,
    checks: [
      { workItemId: 'internal-one', directionCurrent: true, mandateCurrent: true, answerCurrent: true },
      { workItemId: 'internal-two', directionCurrent: false, requirementCurrent: false, mandateCurrent: false, questionCurrent: false },
      { workItemId: 'internal-three', directionCurrent: true, requirementCurrent: true, questionCurrent: true },
    ],
  }, 4)
  assert.equal(details.dataset.mainHandoff, '2')
  assert.match(details.querySelector('summary').textContent, /Main handoff · generation 2.*Recovery confirmed/u)
  assert.match(details.querySelector('p').textContent, /Context limit during source processing · Current generation · 4 · Through message 6/u)
  assert.deepEqual([...details.querySelectorAll('li')].map(item => item.firstElementChild.textContent), [
    'Preparing handoff', 'Checkpoint saved', 'Successor created', 'Binding switched',
    'Recovery failed · MAIN_TURN_FAILED', 'Recovery confirmed',
  ])
  assert.deepEqual([...details.querySelectorAll('time')].map(item => Date.parse(item.dateTime)), times)
  assert.match(details.textContent, /Saved through event 33/u)
  assert.match(details.textContent, /First reply · message 9/u)
  assert.doesNotMatch(details.textContent, /internal-|main-session-rollover:/u)
  const rows = [...details.querySelectorAll('dt')].map(label => [label.textContent, label.nextElementSibling.textContent])
  assert.deepEqual(Object.fromEntries(rows), {
    'Work goals': 'Inherited · 3',
    'Latest requirements': 'Inherited · 1 / Reference only · 1 / No longer current · 1',
    'Work directions': 'Reference only · 2 / No longer current · 1',
    'Execution authority': 'Reference only · 1 / No longer current · 1',
    'User decisions': 'Reference only · 1',
    'Unanswered questions': 'Reference only · 1 / No longer current · 1',
    'Queued inputs': 'Reference only · 2 · #5, #6',
    'Work index': 'Inherited · 3',
    'Evidence references': 'Reference only · 4',
  })
})

test('Main handoff distinguishes missing, approximate, pending and failed recovery without inventing dates', t => {
  const absent = render(t, undefined, 2)
  assert.equal(absent.textContent, 'Handoff details unavailable')
  const legacy = render(t, { generation: 1, throughSeq: 0, preparedAt: 0, checkpointAt: -1,
    successorAt: Number.MAX_SAFE_INTEGER, switchedAt, checks: [{ directionCurrent: null }] })
  assert.match(legacy.querySelector('summary').textContent, /Older handoff · approximate boundary/u)
  assert.match(legacy.textContent, /Saved through event 0/u)
  assert.doesNotMatch(legacy.textContent, /Current generation|Through message|Recovery confirmed|Invalid Date|undefined/u)
  assert.equal(legacy.querySelectorAll('time').length, 1)
  assert.deepEqual([...legacy.querySelectorAll('dd')].map(item => item.textContent), Array(9).fill('No record'))
  const pending = render(t, { generation: 2, reason: 'context', throughMessage: 0 }, 2)
  assert.match(pending.querySelector('summary').textContent, /Awaiting the first reply/u)
  assert.match(pending.textContent, /Through message 0/u)
  const failed = render(t, { generation: 3, reason: 'update', failure: { code: 'TURN_TIMEOUT', createdAt: switchedAt } }, 3)
  assert.match(failed.querySelector('summary').textContent, /Recovery failed · TURN_TIMEOUT/u)
  assert.match(failed.textContent, /Context limit during a work update/u)
  assert.doesNotMatch(failed.textContent, /Recovery confirmed|First reply · message/u)
})

test('Main handoff anchors only to the last completed native turn at or before the durable boundary', () => {
  const entries = [
    { event: { type: 'turn/end', seq: 0 } },
    { event: { type: 'turn/end', seq: 8 } },
    { event: { type: 'assistant/message', seq: 10 } },
    { event: { type: 'turn/end', seq: 11 } },
  ]
  const anchor = throughSeq => handoffAnchor({ ...marker, handoff: { throughSeq } }, entries)
  assert.equal(anchor(0), 0)
  assert.equal(anchor(8), 8)
  assert.equal(anchor(10), 8)
  assert.equal(anchor(11), 11)
  for (const value of [undefined, null, '8', -1, 9.5, Number.MAX_SAFE_INTEGER + 1]) assert.equal(anchor(value), undefined)
  assert.equal(handoffAnchor(marker, entries), undefined)
  assert.equal(handoffAnchor({ ...marker, handoff: { throughSeq: 8 } }, entries.slice(2)), undefined)
})

test('Main handoff merges overlapping history by identity and keeps other system events separate', () => {
  const parent = { ...marker, id: 'main-session-rollover:parent', sequence: 3, handoff: { generation: 1 } }
  const waiting = { ...marker, handoff: { generation: 2, reason: 'context' } }
  const recovered = { ...marker, handoff: { ...waiting.handoff, firstReply: { sequence: 8, createdAt: switchedAt } } }
  const earlier = { id: 'input-first', sequence: 2, role: 'user', text: 'Same text.' }
  const later = { ...earlier, id: 'input-later', sequence: 6 }
  const recent = mergeMessages([parent, later, waiting], [later, recovered])
  const history = mergeMessages([earlier, parent, later, waiting], recent)
  assert.deepEqual(history, [earlier, parent, later, recovered])
  assert.deepEqual(history.filter(isMainHandoff), [parent, recovered])
  for (const id of ['conversation-fork:child', 'work-migration:child', 'main-source-recovery:child', 'main-continue:child']) {
    assert.equal(isMainHandoff({ ...marker, id }), false)
  }
  assert.equal(isMainHandoff({ ...marker, role: 'user' }), false)
})

test('Main handoff appears once in its native turn or the composer fallback and expands locally at 1000 CSS px', async t => {
  const parent = { ...marker, id: 'main-session-rollover:parent', sequence: 3, handoff: { generation: 1, throughSeq: 4 } }
  const waiting = { ...marker, handoff: { generation: 2, throughSeq: 13, reason: 'context' } }
  const recovered = { ...marker, handoff: { ...waiting.handoff, firstReply: { sequence: 8, createdAt: switchedAt + 1 } } }
  const { document, requests, click } = await mountProduct(t, {
    native: true,
    extensions: window => { window.innerWidth = 1000 },
    nativeTurn: { turn: { status: 'closed', start: { seq: 7 }, end: { seq: 12 } }, seq: 12, events: { entries: [
      { event: { type: 'turn/end', seq: 12, data: { reason: { kind: 'max-tokens' } } } },
      { event: { type: 'session/title', seq: 13, data: {} } },
      { event: { type: 'turn/end', seq: 18, data: { reason: { kind: 'completed' } } } },
    ] } },
    responses: { history: () => ({ mainSessionId: 'main-fixture', generation: 2, health: { state: 'ready' },
      messages: [parent, waiting, recovered], works: [] }) },
  })
  const details = document.querySelector('.bt-native-turn-cards [data-main-handoff="2"]')
  assert.ok(details)
  assert.equal(document.querySelectorAll('[data-main-handoff]').length, 2)
  assert.ok(document.querySelector('.bt-native-main-input [data-main-handoff="1"]'))
  assert.match(details.querySelector('summary').textContent, /Recovery confirmed/u)
  assert.equal(details.open, false)
  const before = requests.length
  await click(details.querySelector('summary'))
  assert.equal(details.open, true)
  assert.equal(document.activeElement, details.querySelector('summary'))
  await click(details.querySelector('summary'))
  assert.equal(details.open, false)
  assert.equal(requests.length, before)
})

test('Main handoff translations retain the same interpolation fields in both Chinese dictionaries', () => {
  const fields = text => (text.match(/\{\w+\}/gu) ?? []).sort()
  assert.deepEqual(Object.keys(mainHandoffZhTW).sort(), Object.keys(mainHandoffZh).sort())
  for (const [language, messages] of [['zh', mainHandoffZh], ['zh-TW', mainHandoffZhTW]]) {
    for (const [key, copy] of Object.entries(messages)) {
      assert.ok(copy.trim(), key)
      assert.deepEqual(fields(copy), fields(key), key)
      assert.ok(DICTIONARY[language][key], key)
    }
  }
})
