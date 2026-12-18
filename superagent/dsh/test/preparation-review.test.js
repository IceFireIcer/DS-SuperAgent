import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { PreparationReview, PREPARATION_REVIEW_CSS } from '../src/client/preparation-review.js'
import { reviewSession } from '../src/client/preparation-review-session.js'
import { preparationReviewZh, preparationReviewZhTW } from '../src/client/preparation-review-i18n.js'

const identity = { instanceId: 'fixture', runId: 'run-1' }
const fault = code => Object.assign(new Error('private credential and transport detail'), { code })
const page = (extra = {}) => ({ ...identity, revision: 'v1', state: 'reviewable', mode: 'prepare', createdAt: 100,
  ruleId: 'rule-1', ruleName: 'Draft rule', ruleRevision: 3, authorKind: 'human', addressing: 'mention', communication: 'notify',
  text: 'Prepare an isolated draft', summary: 'Draft prepared', evidence: 'Fixture checks passed',
  modelSteps: 2, writtenBytes: 9000, canContinue: true, canStop: true, canPreview: true, commandsAvailable: true,
  source: { sourceInstanceId: 'github:fixture', eventId: 'event-1', threadId: 'fixture/project#1', objectId: 'comment-1' },
  usage: { status: 'available', calls: 2, reported: 1, tokens: 12, unpriced: 1,
    charges: [{ kind: 'actual', amount: 0.2, currency: 'USD', basis: 'Invoice' }] },
  files: [{ fileId: 'file-1', name: 'draft.txt', bytes: 9000 }], ...extra })
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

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
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const calls = [], revoked = [], changes = [], work = [], sources = []
  const call = (endpoint, payload, signal) => {
    calls.push({ endpoint, payload, signal })
    return respond(endpoint, payload, signal)
  }
  const render = patch => act(async () => root.render(h(PreparationReview, { ...identity, scopeKey: 'account-1', call,
    onRevoked: error => revoked.push(error?.code), onChanged: value => changes.push(value),
    onViewWork: value => work.push(value), onViewSource: value => sources.push(value), ...overrides, ...patch })))
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  const click = label => act(async () => {
    assert.ok(button(label), `Missing button ${label}`)
    button(label).click()
  })
  const event = name => act(async () => { window.dispatchEvent(new window.Event(name)) })
  await render()
  return { window, document, calls, revoked, changes, work, sources, render, button, click, event, text: () => document.body.textContent }
}

test('preparation review shows actual reasons, evidence, scoped usage and work/source links at a 1000 CSS px viewport', async context => {
  const ui = await mount(context, () => page({ ticketId: 'ticket-1' }))
  assert.equal(ui.window.innerWidth, 1000)
  assert.deepEqual(ui.calls[0].payload, identity)
  assert.match(ui.text(), /Ready for review.*What triggered it.*Draft rule.*Work performed.*Fixture checks passed/su)
  assert.match(ui.text(), /Usage reported for 1 of 2 calls.*12 tokens.*Reported cost.*0.2.*USD.*Price unavailable for 1 calls/su)
  assert.match(ui.text(), /Continuation lets Router consider one Ticket/u)
  await ui.click('View work')
  await ui.click('View source')
  assert.deepEqual(ui.work, [{ ticketIds: ['ticket-1'] }])
  assert.deepEqual(ui.sources, [page().source])
  assert.equal(ui.calls.length, 1)
})

test('preparation review previews text safely, pages with Host offsets and returns keyboard focus without issuing a command', async context => {
  const ui = await mount(context, (endpoint, payload) => endpoint === 'preparation-review-preview'
    ? { ...identity, fileId: payload.fileId, revision: 'v1', offset: payload.offset,
      text: payload.offset ? 'Last page' : '<img src=x onerror=alert(1)>', hasMore: !payload.offset, nextOffset: payload.offset ? 9000 : 8192 } : page())
  const opener = ui.button('Preview')
  await ui.click('Preview')
  assert.equal(ui.document.querySelector('pre').textContent, '<img src=x onerror=alert(1)>')
  assert.equal(ui.document.querySelector('img'), null)
  assert.equal(ui.document.activeElement.tagName, 'PRE')
  await ui.click('Next file page')
  assert.equal(ui.document.querySelector('pre').textContent, 'Last page')
  assert.deepEqual(ui.calls.filter(row => row.endpoint === 'preparation-review-preview').map(row => row.payload.offset), [0, 8192])
  await act(async () => ui.document.querySelector('pre').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(ui.document.querySelector('pre'), null)
  assert.equal(ui.document.activeElement, opener)
  assert.equal(ui.calls.some(row => row.endpoint === 'preparation-review-command'), false)
})

test('preparation review retries an uncertain decision with the same identity and reconciles its durable receipt', async context => {
  const commands = []
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'preparation-review-command') {
      commands.push(payload)
      if (commands.length === 1) throw fault('NETWORK')
      return { applied: true }
    }
    return commands.length < 2 ? page() : page({ revision: 'v2', state: 'authorized', canContinue: false, routing: 'routing',
      receipt: { commandId: commands[0].commandId, action: 'continue' } })
  })
  await ui.click('Authorize continuation')
  assert.ok(ui.button('Retry approval'))
  await ui.event('online')
  assert.equal(commands.length, 1)
  assert.equal(ui.calls.at(-1).payload.pendingCommandId, commands[0].commandId)
  await ui.click('Retry approval')
  assert.deepEqual(commands[0], commands[1])
  assert.deepEqual(Object.keys(commands[0]).sort(), ['action', 'commandId', 'expectedRevision', 'instanceId', 'runId'])
  assert.equal(commands[0].expectedRevision, 'v1')
  assert.match(ui.text(), /Continuation authorized.*Router is reviewing the draft/su)
  assert.equal(ui.button('Authorize continuation'), undefined)
  assert.equal(ui.button('Retry approval'), undefined)
  assert.deepEqual(ui.changes, [{ runId: identity.runId, state: 'authorized' }])
})

test('preparation review reads a committed stop after offline reconnect without resending it', async context => {
  let command
  let disconnected = false
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'preparation-review-command') { command = payload; disconnected = true; throw fault('COMMIT_UNKNOWN') }
    if (disconnected) throw fault('NETWORK')
    return command ? page({ revision: 'v2', state: 'stopped', canContinue: false, canStop: false,
      receipt: { commandId: command.commandId, action: 'stop' } }) : page()
  })
  await ui.click('Stop preparation')
  assert.match(ui.text(), /Reconnect to check whether your decision was recorded/u)
  assert.equal(ui.text().includes('Draft prepared'), false)
  disconnected = false
  await ui.event('online')
  assert.match(ui.text(), /Stopped/u)
  assert.equal(ui.button('Stop preparation'), undefined)
  assert.equal(ui.calls.filter(row => row.endpoint === 'preparation-review-command').length, 1)
})

test('preparation review withdraws stale actions and previews after another client changes the version', async context => {
  let current = page()
  const ui = await mount(context, endpoint => endpoint === 'preparation-review-preview'
    ? { ...identity, revision: 'v1', fileId: 'file-1', offset: 0, text: 'Old preview', hasMore: true, nextOffset: 8192 } : current)
  await ui.click('Preview')
  assert.equal(ui.document.querySelector('pre').textContent, 'Old preview')
  current = page({ revision: 'v2', state: 'stopped', canContinue: false, canStop: false })
  await ui.event('focus')
  assert.equal(ui.document.querySelector('pre'), null)
  assert.equal(ui.button('Authorize continuation'), undefined)
  assert.equal(ui.button('Stop preparation'), undefined)
  assert.match(ui.text(), /This preparation changed/u)
})

test('preparation review retains a recorded stop for retry until related work reconciliation has a receipt', async context => {
  let command
  let attempts = 0
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'preparation-review-command') {
      attempts++
      if (command) assert.deepEqual(payload, command)
      command = payload
      if (attempts === 1) throw fault('COMMIT_UNKNOWN')
      return { applied: true }
    }
    return command ? page({ revision: 'v2', state: 'stopped', canContinue: false, canStop: false, canRetryDecision: true,
      receipt: { commandId: command.commandId, action: 'stop', complete: attempts > 1 } }) : page()
  })
  await ui.click('Stop preparation')
  assert.ok(ui.button('Retry stop'))
  await ui.click('Retry stop')
  assert.equal(attempts, 2)
  assert.equal(ui.button('Retry stop'), undefined)
  assert.equal(ui.button('Stop preparation'), undefined)
})

test('preparation review clears revoked details and ignores delayed responses when its identity or scope changes', async context => {
  const delayed = deferred()
  let reads = 0
  let denied = false
  const ui = await mount(context, (endpoint, payload) => {
    if (denied) throw fault('SOURCE_NOT_AUTHORIZED')
    if (++reads === 1) return delayed.promise
    return page({ runId: payload.runId, summary: 'New account draft' })
  })
  const staleSignal = ui.calls[0].signal
  await ui.render({ runId: 'run-2', scopeKey: 'account-2' })
  assert.equal(staleSignal.aborted, true)
  await act(async () => delayed.resolve(page({ summary: 'Private old draft' })))
  assert.match(ui.text(), /New account draft/u)
  assert.doesNotMatch(ui.text(), /Private old draft/u)
  denied = true
  await ui.event('focus')
  assert.deepEqual(ui.revoked, ['SOURCE_NOT_AUTHORIZED'])
  assert.equal(ui.button('Authorize continuation'), undefined)
  assert.doesNotMatch(ui.text(), /New account draft|Draft rule|private credential/u)
  assert.equal(ui.button('Refresh').disabled, true)
})

test('preparation review history merges duplicate identities, pages and returns from a detail without making a preparation', async context => {
  const row = { runId: 'run-1', createdAt: 100, ruleId: 'rule-1', state: 'reviewable', summary: 'First draft' }
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'preparation-review') return page()
    return { instanceId: identity.instanceId, items: payload.after ? [row, { ...row, runId: 'run-2', state: 'observed',
      linked: true, summary: 'Duplicate event', createdAt: 200 }] : [row], ...(payload.after ? {} : { cursor: 'next' }) }
  }, { runId: undefined })
  await ui.click('More preparation history')
  assert.equal(ui.document.querySelectorAll('ol li').length, 2)
  assert.match(ui.text(), /Merged observation/u)
  await act(async () => [...ui.document.querySelectorAll('ol button')].find(node => node.textContent.includes('First draft')).click())
  assert.match(ui.text(), /Preparation review/u)
  await ui.click('Back')
  assert.match(ui.text(), /Preparation history/u)
  assert.equal(ui.document.querySelectorAll('ol li').length, 2)
  assert.match(ui.document.activeElement.textContent, /First draft/u)
  assert.equal(ui.calls.some(row => row.endpoint === 'preparation-review-command'), false)
})

test('preparation review closes an in-flight preview, then reconciles the same decision after history navigation', async context => {
  const delayed = deferred()
  let command
  const ui = await mount(context, (endpoint, payload) => {
    if (endpoint === 'preparation-review-preview') return delayed.promise
    if (endpoint === 'preparation-review-list') return { instanceId: identity.instanceId, items: [] }
    if (endpoint === 'preparation-review-command') { command = payload; throw fault('NETWORK') }
    return page()
  })
  await ui.click('Preview')
  const signal = ui.calls.at(-1).signal
  await ui.click('Close preview')
  assert.equal(signal.aborted, true)
  assert.equal(ui.document.activeElement, ui.button('Preview'))
  await act(async () => delayed.resolve({ ...identity, text: 'Old data' }))
  assert.doesNotMatch(ui.text(), /Old data/u)
  await ui.click('Stop preparation')
  await ui.click('Preparation history')
  await ui.click('Back')
  assert.equal(ui.calls.at(-1).payload.pendingCommandId, command.commandId)
  assert.ok(ui.button('Retry stop'))
  assert.equal(ui.calls.filter(row => row.endpoint === 'preparation-review-command').length, 1)
})

test('preparation review restricts remote and read-only actions and degrades explicitly for an old Host', async context => {
  const ui = await mount(context, () => page(), { remote: true, canStop: true })
  assert.equal(ui.button('Preview'), undefined)
  assert.equal(ui.button('Authorize continuation'), undefined)
  assert.equal(ui.button('View source'), undefined)
  assert.ok(ui.button('Stop preparation'))
  await ui.render({ remote: false, readOnly: true })
  assert.equal(ui.button('Stop preparation'), undefined)
  assert.equal(ui.button('Authorize continuation'), undefined)
  assert.ok(ui.button('Preview'))
  await ui.render({ scopeKey: 'old-host', call: () => { throw fault('UNKNOWN_ENDPOINT') } })
  assert.match(ui.text(), /This Host does not provide preparation review/u)
  assert.doesNotMatch(ui.text(), /private credential/u)
})

test('preparation review closing a pending file page aborts it and discards its late body', async () => {
  const delayed = deferred()
  const calls = []
  const session = reviewSession({ ...identity, canStop: true, remote: false, readOnly: false }, { current: {
    call(endpoint, payload, signal) {
      calls.push({ endpoint, payload, signal })
      return endpoint === 'preparation-review-preview' ? delayed.promise : page()
    },
  } })
  await session.load()
  const loading = session.load({ file: session.state.getSnapshot().data.files[0] })
  session.closePreview()
  assert.equal(calls.at(-1).signal.aborted, true)
  delayed.resolve({ ...identity, fileId: 'file-1', revision: 'v1', offset: 0, text: 'Late body' })
  await loading
  assert.equal(session.state.getSnapshot().preview, undefined)
  assert.equal(session.state.getSnapshot().busy, false)
})

test('preparation review dictionaries preserve interpolation and styles use shared tokens with bounded content', () => {
  assert.deepEqual(Object.keys(preparationReviewZh), Object.keys(preparationReviewZhTW))
  const placeholders = text => [...text.matchAll(/[{][a-zA-Z]+[}]/gu)].map(match => match[0]).sort()
  for (const dictionary of [preparationReviewZh, preparationReviewZhTW]) {
    for (const [key, value] of Object.entries(dictionary)) assert.deepEqual(placeholders(value), placeholders(key), key)
  }
  assert.match(PREPARATION_REVIEW_CSS, /max-width:960px/u)
  assert.match(PREPARATION_REVIEW_CSS, /overflow-wrap:anywhere/u)
  assert.ok(PREPARATION_REVIEW_CSS.includes('var(--bt-'))
  assert.match(PREPARATION_REVIEW_CSS, /:focus-visible/u)
})
