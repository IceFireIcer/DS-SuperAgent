import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { ResultAdjustment, RESULT_ADJUSTMENT_CSS } from '../src/client/result-adjustment.js'
import { resultAdjustmentZh, resultAdjustmentZhTW } from '../src/client/result-adjustment-i18n.js'

const work = { instanceId: 'product', workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' }
const main = { mainId: 'owner', conversationId: 'main' }
const target = { ...work, ...main }
const version = { ...work, directionVersion: 2, reportId: 'report', resultVersion: 'a'.repeat(64) }
const references = [
  { kind: 'criterion', id: 'condition', label: 'Check the headings' },
  { kind: 'file', id: 'file', label: 'report.txt' },
  { kind: 'evidence', id: 'proof', label: 'Worker check failed' },
]
const request = 'Revise the first heading.'
const review = { ...target, version, goal: 'Publish the guide', directionVersion: 2, summary: { restricted: false },
  adjustment: { route: 'direction', references, history: [] } }
const fault = code => Object.assign(new Error('Internal Host details'), { code })
function accepted(command, extra = {}) {
  const { commandId, request, route, directionVersion, reportId, resultVersion, referenceIds } = command
  return { status: 'accepted', receipt: { commandId, request, route, reportId, resultVersion, directionVersion, at: 100,
    references: references.filter(row => referenceIds.includes(row.id)), messageId: 'original', ...extra } }
}

async function mount(context, respond, initial = {}) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost/', pretendToBeVisual: true })
  window.innerWidth = 1000
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const old = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  const calls = [], revoked = [], refreshed = [], messages = [], works = []
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const call = (endpoint, payload, signal) => {
    calls.push({ endpoint, payload, signal })
    return respond(endpoint, payload)
  }
  const render = patch => act(async () => root.render(h(ResultAdjustment, { review, call, scope: 'one',
    onRefresh: () => refreshed.push(true), onRevoked: error => revoked.push(error.code),
    onOpenMain: (...args) => messages.push(args), onOpenWork: (...args) => works.push(args), ...initial, ...patch })))
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  const find = selector => document.querySelector(selector)
  const click = label => act(async () => {
    const node = typeof label === 'string' ? button(label) : label
    assert.ok(node, 'Missing ' + label)
    node.click()
  })
  const type = text => act(async () => {
    const input = find('textarea')
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input, text)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const prepare = async () => {
    await click('Request adjustment')
    await click(find('[data-reference-kind=criterion]'))
    await type(request)
    await click('Review request')
  }
  await render()
  return { click, type, prepare, button, render, calls, revoked, refreshed, messages, works, find, text: () => document.body.textContent }
}

test('direction requests show the exact work, version, affected references and requirement before issuing one command', async context => {
  const ui = await mount(context, (endpoint, command) => accepted(command))
  await ui.click('Request adjustment')
  assert.equal(ui.button('Review request').disabled, true)
  await ui.type('   ')
  await ui.click(ui.find('[data-reference-kind=criterion]'))
  assert.equal(ui.button('Review request').disabled, true)
  await ui.click(ui.find('[data-reference-kind=file]'))
  await ui.click(ui.find('[data-reference-kind=evidence]'))
  await ui.type(request)
  await ui.click('Review request')
  const contents = ui.find('.bt-adjustment-confirm').textContent
  for (const value of [review.goal, 'Work item item', 'Ticket ticket', 'Direction v2', 'Worker report report', version.resultVersion,
    'Add a requirement to this work item', request, ...references.map(row => row.label)]) assert.ok(contents.includes(value), value)
  assert.equal(ui.calls.length, 0)
  const send = ui.button('Send adjustment')
  await act(async () => {
    send.click()
    send.click()
  })
  assert.equal(ui.calls.length, 1)
  assert.equal(ui.calls[0].endpoint, 'work-adjustment')
  const { commandId } = ui.calls[0].payload
  assert.ok(commandId)
  assert.deepEqual(ui.calls[0].payload, { ...version, ...main, commandId, route: 'direction', request,
    referenceIds: ['condition', 'file', 'proof'] })
  assert.match(ui.text(), /Requirement accepted/u)
  assert.equal(ui.refreshed.length, 1)
})

test('ended work goes to Main and receipt navigation carries the original trigger and the linked work identity', async context => {
  const next = { workBriefId: 'new-brief', workItemId: 'new-item', ticketId: 'new-ticket' }
  const ui = await mount(context, (endpoint, command) => accepted(command, next),
    { review: { ...review, adjustment: { ...review.adjustment, route: 'main' } } })
  await ui.prepare()
  assert.match(ui.text(), /Ask Main to start linked work/u)
  await ui.click('Send adjustment')
  assert.equal(ui.calls[0].payload.route, 'main')
  const message = ui.button('Open Main message')
  const follow = ui.button('Open follow-up work')
  await ui.click(message)
  await ui.click(follow)
  assert.deepEqual(ui.messages[0], [{ ...main, messageId: 'original' }, message])
  assert.deepEqual(ui.works[0], [{ ...main, instanceId: work.instanceId, ...next, ticketIds: ['new-ticket'] }, follow])
  const history = [{ ...accepted(ui.calls[0].payload, next).receipt, request: 'Stored request' }]
  await ui.render({ review: { ...review, version: undefined, adjustment: { history, references: [] } },
    onOpenWork: undefined, onOpenMain: undefined })
  assert.match(ui.text(), /Stored request/u)
  assert.equal(ui.button('Open follow-up work'), undefined)
  assert.equal(ui.button('Open Main message'), undefined)
  assert.equal(ui.button('Request adjustment'), undefined)
})

test('switching to a Main question reuses the selected evidence and reconciles a lost reply without resending', async context => {
  let saved
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'work-adjustment') {
      saved = accepted(payload)
      throw fault('COMMIT_UNKNOWN')
    }
    return saved
  })
  await ui.prepare()
  await ui.click('Edit request')
  assert.equal(ui.find('textarea').value, request)
  await ui.click(ui.find('input[value=question]'))
  await ui.click('Review request')
  await ui.click('Send question')
  assert.deepEqual(ui.calls.map(row => row.endpoint), ['work-adjustment', 'work-adjustment-receipt'])
  assert.equal(ui.calls[0].payload.route, 'question')
  assert.deepEqual(ui.calls[0].payload.referenceIds, ['condition'])
  assert.deepEqual(ui.calls[1].payload, { ...target, commandId: saved.receipt.commandId })
  assert.match(ui.text(), /Main received your question/u)
  assert.equal(ui.button('Retry request'), undefined)
  assert.equal(ui.button('Open follow-up work'), undefined)
})

test('an uncertain write must be looked up before retry and only the same command can be replayed', async context => {
  let sent = 0, reads = 0
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'work-adjustment') {
      if (++sent === 1) throw fault('NETWORK')
      return accepted(payload)
    }
    if (++reads === 1) throw fault('NETWORK')
    return { status: 'missing' }
  })
  await ui.prepare()
  await ui.click('Send adjustment')
  assert.equal(ui.button('Retry request'), undefined)
  assert.equal(ui.button('Edit request'), undefined)
  assert.doesNotMatch(ui.text(), /Internal Host details/u)
  await ui.click('Check receipt')
  assert.equal(sent, 1)
  assert.equal(reads, 2)
  assert.deepEqual(ui.calls[1].payload, ui.calls[2].payload)
  await ui.click('Retry request')
  assert.deepEqual(ui.calls[0].payload, ui.calls[3].payload)
  assert.equal(ui.refreshed.length, 1)
})

test('refreshes keep text across directions and require a fresh selection after an evidence grant changes', async context => {
  const ui = await mount(context)
  await ui.prepare()
  const next = { ...review, directionVersion: 3, version: { ...version, directionVersion: 3, reportId: 'v3' } }
  await ui.render({ review: next })
  assert.equal(ui.find('textarea').value, request)
  assert.equal(ui.find('input:checked[type=checkbox]'), null)
  assert.match(ui.text(), /Select the references again/u)
  assert.equal(ui.button('Review request').disabled, true)
  await ui.click(ui.find('[data-reference-kind=file]'))
  await ui.click('Review request')
  assert.match(ui.text(), /Direction v3/u)
  await ui.render({ review: { ...next, adjustment: { ...next.adjustment, references: [references[0]] } } })
  assert.equal(ui.button('Send adjustment'), undefined)
  assert.equal(ui.find('textarea').value, request)
  assert.doesNotMatch(ui.text(), /report\.txt/u)
  assert.equal(ui.calls.length, 0)
})

test('a stale response queries the original operation, preserves the text and invalidates old references', async context => {
  const ui = await mount(context, endpoint => {
    if (endpoint === 'work-adjustment') throw fault('WORK_VERSION_CHANGED')
    return { status: 'missing' }
  })
  await ui.prepare()
  await ui.click('Send adjustment')
  assert.equal(ui.calls[1].endpoint, 'work-adjustment-receipt')
  assert.equal(ui.find('textarea').value, request)
  assert.equal(ui.find('input[type=checkbox]:checked'), null)
  assert.equal(ui.refreshed.length, 1)
  assert.equal(ui.button('Retry request'), undefined)
})

test('a withdrawn reference clears the confirmation even while its receipt cannot be read', async context => {
  let offline = true
  const ui = await mount(context, endpoint => {
    if (endpoint === 'work-adjustment') throw fault('REFERENCE_REVOKED')
    if (offline) throw fault('NETWORK')
    return { status: 'missing' }
  })
  await ui.prepare()
  await ui.click('Send adjustment')
  assert.equal(ui.find('.bt-adjustment-confirm'), null)
  assert.equal(ui.find('textarea').value, request)
  assert.equal(ui.find('input[type=checkbox]:checked'), null)
  assert.equal(ui.button('Retry request'), undefined)
  offline = false
  await ui.click('Check receipt')
  assert.match(ui.text(), /Select the references again/u)
  assert.equal(ui.find('textarea').readOnly, false)
  assert.equal(ui.button('Review request').disabled, true)
  assert.deepEqual(ui.calls.map(row => row.endpoint), ['work-adjustment', 'work-adjustment-receipt', 'work-adjustment-receipt'])
})

test('an in-flight request cannot cross user scope or redisplay withdrawn actions after access is revoked', async context => {
  const delayed = Promise.withResolvers()
  let denied = false
  const ui = await mount(context, () => {
    if (denied) throw fault('CLIENT_REVOKED')
    return delayed.promise
  })
  await ui.prepare()
  await ui.click('Send adjustment')
  await ui.render({ scope: 'two' })
  assert.equal(ui.calls[0].signal.aborted, true)
  await act(async () => { delayed.resolve(accepted(ui.calls[0].payload)) })
  assert.doesNotMatch(ui.text(), /Revise the first heading/u)
  assert.equal(ui.refreshed.length, 0)
  denied = true
  await ui.prepare()
  await ui.click('Send adjustment')
  assert.deepEqual(ui.revoked, ['CLIENT_REVOKED'])
  assert.equal(ui.calls.length, 2)
  assert.match(ui.text(), /Access to this result was revoked/u)
  assert.equal(ui.button('Request adjustment'), undefined)
  await ui.render({ review: { ...review, summary: { restricted: true } } })
  assert.equal(ui.text(), '')
})

test('adjustment copy preserves both Chinese variants, named placeholders and local keyboard and scroll styles', () => {
  assert.match(RESULT_ADJUSTMENT_CSS, /:focus-visible/u)
  assert.match(RESULT_ADJUSTMENT_CSS, /bt-adjustment-references\{overflow:auto/u)
  const fields = text => (text.match(/\{\w+\}/gu) ?? []).sort()
  assert.deepEqual(Object.keys(resultAdjustmentZh), Object.keys(resultAdjustmentZhTW))
  for (const key of Object.keys(resultAdjustmentZh)) {
    for (const table of [resultAdjustmentZh, resultAdjustmentZhTW]) {
      assert.ok(table[key] && table[key] !== key)
      assert.deepEqual(fields(table[key]), fields(key))
    }
  }
})
