import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { SourceCenter } from '../src/client/source-center.js'
import { sourceCenterZh, sourceCenterZhTW } from '../src/client/source-center-i18n.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

const binding = { instanceId: 'fixture' }
const source = { kind: 'github', id: 'github:acme/demo', name: 'GitHub · acme/demo' }
const first = { eventId: '["native"]:1', type: 'created', version: { order: 'sequence', value: '2' }, text: 'Original message',
  sourceInstanceId: source.id, verified: true, current: false, projection: 'current', targetCount: 2,
  reception: { receivedAt: 123, recordedCommands: 2, duplicateCommands: 1 },
  processing: { route: 'existing-work', routeReason: 'WORKER_SUBSCRIPTION', matchedRules: ['review-label'] } }
const edit = { ...first, eventId: '["native"]:2', type: 'edited', version: { order: 'sequence', value: '10' }, current: true,
  text: 'Revised message', targetCount: 0 }
const target = { ticketId: 'ticket', workItemId: 'item', workBriefId: 'brief', conversationId: 'main', mainId: 'm',
  directionVersion: 4, goal: 'Review changes', state: 'owned', subscription: 'worker',
  input: { directionVersion: 3, receivedAt: 123, delivery: { state: 'processed', completedAt: 456, outcome: 'ready' } },
  receipts: [{ id: 'delivery', state: 'sent', createdAt: 460, purpose: 'answer', platformReceipt: { messageId: 'platform' } }] }

function response(request) {
  const page = { ...binding, sourceInstanceId: request.sourceInstanceId ?? null, ticketId: request.ticketId ?? null,
    sources: [source], items: request.after ? [edit] : [first], total: 2, cursor: request.after ? undefined : 'older',
    discussions: request.ticketId ? [{ sourceInstanceId: source.id, threadId: 'topic:review', mode: 'worker' }] : [] }
  if (!request.eventId) return page
  const original = request.eventId === first.eventId
  const selected = { ...(original ? first : edit), versions: [edit, first], relatedVersion: !original,
    targets: original ? [target, { ...target, ticketId: 'other', workItemId: 'other', goal: 'Check report', state: 'handed-back',
      subscription: 'inactive', input: undefined, receipts: [] }] : [],
    main: !original ? { mainId: 'm', conversationId: 'main', state: 'presented', updatedAt: 555 } : undefined,
    evaluations: [{ id: 'review', merged: true, semanticCalled: true, classifier: 'accept', routerReviewed: true,
      ruleResults: [{ ruleId: 'review-label', matched: true }], outcome: 'accepted', completedAt: 450 }] }
  return { ...page, selected }
}

async function mount(t, props) {
  const { window } = new JSDOM('<main></main>', { url: 'https://product.invalid/', pretendToBeVisual: true })
  window.innerWidth = 1000
  const { document } = window
  const keys = ['window', 'document', 'HTMLElement', 'IS_REACT_ACT_ENVIRONMENT']
  const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key))
  Object.assign(globalThis, { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    keys.forEach((key, index) => {
      if (previous[index]) Object.defineProperty(globalThis, key, previous[index])
      else delete globalThis[key]
    })
  })
  const render = async changes => act(async () => root.render(h(SourceCenter, { binding, ...props, ...changes })))
  const by = selector => document.querySelector(selector)
  const click = async label => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
    assert.ok(button && !button.disabled, label)
    await act(async () => button.click())
  }
  const select = (selector, value) => chooseMenu(by(selector), value)
  await render()
  return { document, render, by, click, select, text: () => by('main').textContent }
}

test('a work opens its visible discussions, processing decisions, separate targets and receipts, then returns focus to the original row', async t => {
  const calls = []
  const opened = []
  const call = async (name, request) => {
    assert.equal(name, 'source-center')
    calls.push(request)
    return response(request)
  }
  const open = (item, anchor) => opened.push([item, anchor.textContent])
  const { document, by, click, select, text } = await mount(t, { call, ticketId: 'ticket', onOpenWork: open, onOpenMain: open })
  assert.match(text(), /topic:review/u)
  await click('Next')
  assert.equal(calls.at(-1).after, 'older')
  assert.equal(by('[data-source-event]').dataset.sourceEvent, edit.eventId)
  await select('[aria-label^="Source:"]', source.id)
  assert.deepEqual(calls.at(-1), { ...binding, sourceInstanceId: source.id, ticketId: 'ticket', limit: 25 })
  await act(async () => by('[data-source-event]').click())
  assert.equal(calls.at(-1).eventId, first.eventId)
  assert.equal(document.activeElement, by('.bt-source-detail h2'))
  assert.equal(document.querySelectorAll('.bt-source-chain > li').length, 4)
  assert.equal(document.querySelectorAll('[data-source-target]').length, 2)
  for (const label of ['Repeated native events', 'Reviewed together', 'Router review recorded', 'Processed by Worker', 'Direction v3',
    'Direction v4', 'Handed back', 'Subscription inactive', 'Platform message ID']) assert.ok(text().includes(label), label)
  await click('Open work')
  assert.deepEqual(opened[0], [{ id: 'item', workItemId: 'item', workBriefId: 'brief', ticketId: 'ticket', conversationId: 'main',
    mainId: 'm', directionVersion: 4 }, 'Open work'])
  const versionMenu = await openMenu(by('[aria-label^="Event version:"]'))
  assert.deepEqual([...versionMenu.querySelectorAll('[role="menuitemradio"]')].map(row => row.dataset.value), [first.eventId, edit.eventId])
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await select('[aria-label^="Event version:"]', edit.eventId)
  assert.match(text(), /linked through another version/u)
  assert.doesNotMatch(text(), /Platform message ID/u)
  await click('Open Main')
  assert.deepEqual(opened[1], [{ conversationId: 'main', mainId: 'm' }, 'Open Main'])
  await click('Back to events')
  assert.equal(by('.bt-source-detail'), null)
  assert.equal(document.activeElement, by('[data-source-event]'))
})

test('refresh drops the previous scope immediately and a late success cannot restore revoked event content', async t => {
  const late = Promise.withResolvers()
  let count = 0
  const revoked = []
  const call = async (_name, request) => {
    count++
    if (count === 2) return late.promise
    if (count === 3) throw Object.assign(new Error('private error'), { code: 'CLIENT_REVOKED' })
    return response(request)
  }
  const { by, text, render } = await mount(t, { eventId: first.eventId, call, onRevoked: error => revoked.push(error.code) })
  assert.match(text(), /Original message/u)
  await render({ refreshKey: 1 })
  assert.doesNotMatch(text(), /Original message/u)
  await render({ refreshKey: 2 })
  assert.deepEqual(revoked, ['CLIENT_REVOKED'])
  await act(async () => late.resolve(response({ eventId: first.eventId })))
  assert.match(by('[role=alert]').textContent, /Source access changed/u)
  assert.doesNotMatch(text(), /private error|Original message|Review changes/u)
  assert.equal(by('[aria-label^="Source:"]').disabled, true)
  await render({ scopeKey: 'other-reader' })
  assert.match(text(), /Original message/u)
})

test('a stale filter result and mismatched response are discarded, and retry reads a clean list', async t => {
  const stale = Promise.withResolvers()
  let count = 0
  const call = async (_name, request) => {
    count++
    if (count === 2) return stale.promise
    if (count === 3) return { ...response(request), ticketId: 'foreign' }
    return response(request)
  }
  const { click, by, select, text } = await mount(t, { call })
  await click('Refresh')
  await select('[aria-label^="Source:"]', source.id)
  await act(async () => stale.resolve(response({})))
  assert.ok(by('[role=alert]'))
  assert.doesNotMatch(text(), /Original message/u)
  await click('Retry')
  assert.match(text(), /Original message/u)
})

test('source event dictionaries have matching keys and placeholders for both written Chinese locales', () => {
  assert.deepEqual(Object.keys(sourceCenterZh), Object.keys(sourceCenterZhTW))
  const fields = value => value.match(/[{][a-z]+[}]/gu) ?? []
  for (const label of ['Reception and deduplication', 'Rule checks', 'Semantic judgment', 'Dispatch', 'Version {version}', 'Open work']) {
    assert.ok(sourceCenterZh[label], label)
  }
  for (const [key, value] of Object.entries(sourceCenterZh)) {
    for (const translation of [value, sourceCenterZhTW[key]]) {
      assert.ok(translation?.trim(), key)
      assert.deepEqual(fields(translation), fields(key), key)
    }
  }
})
