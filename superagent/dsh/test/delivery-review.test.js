import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { DeliveryReview, DELIVERY_REVIEW_CSS } from '../src/client/delivery-review.js'
import { deliveryReviewZh, deliveryReviewZhTW } from '../src/client/delivery-review-i18n.js'

const target = { instanceId: 'personal', conversationId: 'main', mainId: 'owner', workBriefId: 'release', workItemId: 'item', ticketId: 'ticket' }
const detail = { ...target, directionVersion: 3 }
const attempt = (id, extra = {}) => ({ attemptKey: `attempt-${id}`, deliveryId: `delivery-${id}`, sequence: id,
  platform: 'github', actorId: `viewer-${id}`, threadId: `github:demo/project#${id}`, eventId: `pr:${id}`, purpose: 'result',
  createdAt: 100, attempts: 1, state: 'unknown', inspectable: true, canCheck: true, ...extra })
const delivered = id => attempt(id, { state: 'sent', canCheck: false, receipt: { messageId: `receipt-${id}`, recordedAt: 4800 } })
const page = (items, extra = {}) => ({ ...detail, revision: 'revision', items, workerReport: { createdAt: 10 }, mainSummary: true, conditions: [], ...extra })
const error = code => Object.assign(new Error('private transport detail'), { code })

async function mount(context, respond, overrides = {}) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/', pretendToBeVisual: true })
  const { window } = dom
  window.innerWidth = 1000
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const original = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, value] of original) {
      if (value) Object.defineProperty(globalThis, key, value)
      else delete globalThis[key]
    }
  })
  const calls = [], revoked = []
  const call = (endpoint, payload, signal) => {
    calls.push({ endpoint, payload, signal })
    return respond(endpoint, payload)
  }
  const render = patch => act(async () => root.render(h(DeliveryReview, { detail, scope: 'account', canCommand: true, call,
    onRevoked: fault => revoked.push(fault.code), ...overrides, ...patch })))
  const find = selector => document.querySelector(selector)
  const button = text => [...document.querySelectorAll('button')].find(node => node.textContent === text)
  const click = text => act(async () => button(text).click())
  await render()
  return { calls, revoked, render, click, button, find, text: () => document.body.textContent,
    focus: () => act(async () => { window.dispatchEvent(new window.Event('focus')) }),
    online: () => act(async () => { window.dispatchEvent(new window.Event('online')) }) }
}

test('one detail panel keeps report, Main summary, PR conditions and independent recipients through a lost reply and reconnect', async context => {
  const commands = []
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'delivery-review-check') {
      commands.push(payload)
      if (commands.length === 1) throw error('NETWORK')
      return { state: 'sent', attemptKey: payload.attemptKey }
    }
    return page([delivered(1), commands.length > 1 ? delivered(2) : attempt(2)], {
      conditions: ['draft', 'open'].map((state, index) => ({ conditionKey: `pr-${index}`, number: index + 1, repo: 'demo/project', state, updatedAt: 12 })),
    })
  })
  assert.deepEqual(ui.calls[0].payload, target)
  assert.match(ui.text(), /Worker report.*Main summary.*Draft · awaiting merge.*Open · awaiting merge/u)
  assert.match(ui.text(), /Platform receipt receipt-1.*Outcome unknown.*Awaiting receipt for github:demo\/project#2/u)
  const original = ui.find('[data-delivery-attempt="attempt-2"]')
  assert.match(ui.button('Check receipt').getAttribute('aria-label'), /project#2/u)
  await ui.click('Check receipt')
  assert.deepEqual(ui.calls.map(row => row.endpoint), ['delivery-review', 'delivery-review-check', 'delivery-review'])
  await ui.online()
  assert.equal(commands.length, 1)
  await ui.click('Retry receipt check')
  assert.deepEqual(commands[0], { ...target, commandId: commands[0].commandId, deliveryId: 'delivery-2', sequence: 2,
    attemptKey: 'attempt-2', expectedDirectionVersion: 3 })
  assert.ok(commands[0].commandId)
  assert.deepEqual(commands[0], commands[1])
  await ui.online()
  assert.equal(ui.find('[data-delivery-attempt="attempt-2"]'), original)
  assert.equal(ui.text().match(/Platform receipt receipt-2/gu).length, 1)
  assert.equal(ui.button('Check receipt'), undefined)
  assert.equal(commands.length, 2)
})

test('a disconnected check and failed read retain their command through reconnect without an automatic retry', async context => {
  const commands = []
  let online = true
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'delivery-review-check') {
      commands.push(payload)
      if (commands.length === 1) {
        online = false
        throw error('COMMIT_UNKNOWN')
      }
      return { state: 'sent', attemptKey: payload.attemptKey }
    }
    if (!online) throw new TypeError('connection interrupted')
    return page([commands.length > 1 ? delivered(1) : attempt(1)])
  })
  assert.match(ui.text(), /Queued .*This check only reads the original GitHub discussion/u)
  await ui.click('Check receipt')
  assert.deepEqual(ui.revoked, [])
  assert.doesNotMatch(ui.text(), /viewer-1|connection interrupted/u)
  online = true
  await ui.online()
  await ui.focus()
  assert.equal(commands.length, 1)
  await ui.click('Retry receipt check')
  assert.deepEqual(commands[0], commands[1])
  assert.equal(ui.find('[data-delivery-state="sent"]').dataset.deliveryAttempt, 'attempt-1')
  assert.equal(ui.button('Check receipt'), undefined)
})

test('reconnect supersedes an in-flight lookup and a late response cannot repopulate revoked rows', async context => {
  const late = Promise.withResolvers()
  let authorized = true
  const ui = await mount(context, endpoint => {
    if (endpoint === 'delivery-review-check') return late.promise
    if (!authorized) throw error('CLIENT_REVOKED')
    return page([attempt(1)])
  })
  await ui.click('Check receipt')
  authorized = false
  await ui.online()
  assert.equal(ui.calls[1].signal.aborted, true)
  assert.deepEqual(ui.revoked, ['CLIENT_REVOKED'])
  authorized = true
  await act(async () => late.resolve({ state: 'sent', attemptKey: 'attempt-1' }))
  await ui.focus()
  assert.equal(ui.calls.length, 3)
  assert.doesNotMatch(ui.text(), /viewer-|receipt-1/u)
  await ui.render({ scope: 'new grant' })
  assert.match(ui.text(), /viewer-1/u)
})

test('only original GitHub attempts allow inspection and a revoked destination is removed separately', async context => {
  const available = [attempt(1, { platform: 'feishu' }), attempt(2, { platform: 'im' }),
    attempt(3, { inspectable: false }), attempt(4, { receipt: { messageId: 'native', recordedAt: 4800 } })]
  let rows = [...available, attempt(5)]
  const ui = await mount(context, endpoint => {
    if (endpoint === 'delivery-review-check') {
      rows = available
      throw error('NOT_FOUND')
    }
    return page(rows)
  })
  assert.match(ui.button('Check receipt').getAttribute('aria-label'), /project#5/u)
  await ui.click('Check receipt')
  assert.equal(ui.button('Check receipt'), undefined)
  assert.doesNotMatch(ui.text(), /viewer-5/u)
  assert.match(ui.text(), /viewer-1.*viewer-2.*viewer-3.*viewer-4/u)
  assert.deepEqual(ui.revoked, [])
  assert.deepEqual(ui.calls.map(row => row.endpoint), ['delivery-review', 'delivery-review-check', 'delivery-review'])
})

test('a changed account, revoked grant or mismatched target clears rows and discards late responses', async context => {
  const late = Promise.withResolvers()
  let count = 0
  const ui = await mount(context, () => {
    count++
    if (count === 1) return late.promise
    if (count === 2) return page([attempt(2)])
    if (count === 3) return page([attempt(3)], { ticketId: 'sibling' })
    throw error('CLIENT_REVOKED')
  })
  await ui.render({ scope: 'changed', canCommand: false })
  assert.equal(ui.calls[0].signal.aborted, true)
  await act(async () => late.resolve(page([attempt(1)])))
  assert.doesNotMatch(ui.text(), /viewer-1/u)
  assert.match(ui.text(), /viewer-2/u)
  assert.equal(ui.button('Check receipt'), undefined)
  await ui.click('Refresh')
  assert.doesNotMatch(ui.text(), /viewer-/u)
  await ui.click('Refresh')
  assert.deepEqual(ui.revoked, ['CLIENT_REVOKED'])
  assert.doesNotMatch(ui.text(), /private transport detail|viewer-/u)
  await ui.render({ detail: { ...detail, ticketId: undefined } })
  assert.equal(ui.text(), '')
  assert.equal(ui.calls.length, 4)
})

test('pagination deduplicates a repeated receipt and refresh replaces the authorized set across loaded pages', async context => {
  let restricted = false
  const ui = await mount(context, (endpoint, payload) => {
    assert.equal(endpoint, 'delivery-review')
    if (restricted) return page([delivered(1)], { revision: 'restricted' })
    return payload.after ? page([delivered(1), attempt(2, { canCheck: false, inspectable: false, platform: 'feishu' })])
      : page([delivered(1)], { cursor: 'next' })
  })
  await ui.click('More delivery records')
  assert.equal(ui.calls[1].payload.after, 'next')
  assert.equal(ui.text().match(/receipt-1/gu).length, 1)
  assert.match(ui.text(), /Only saved receipts/u)
  assert.equal(ui.button('Check receipt'), undefined)
  restricted = true
  await ui.online()
  assert.doesNotMatch(ui.text(), /viewer-2/u)
  assert.match(ui.text(), /viewer-1/u)
})

test('an older Host has an explicit fallback and both dictionaries preserve the UI placeholders', async context => {
  const ui = await mount(context, () => { throw error('UNAVAILABLE') })
  assert.equal(ui.find('[role=alert]').textContent, 'This Host does not provide delivery review.')
  assert.match(DELIVERY_REVIEW_CSS, /:focus-visible/u)
  assert.match(DELIVERY_REVIEW_CSS, /var\(--bt-accent-text\)/u)
  assert.deepEqual(Object.keys(deliveryReviewZh), Object.keys(deliveryReviewZhTW))
  const tokens = value => [...value.matchAll(/\{\w+\}/gu)].map(match => match[0]).sort()
  for (const [key, zh] of Object.entries(deliveryReviewZh)) {
    assert.deepEqual(tokens(zh), tokens(key))
    assert.deepEqual(tokens(deliveryReviewZhTW[key]), tokens(key))
  }
})
