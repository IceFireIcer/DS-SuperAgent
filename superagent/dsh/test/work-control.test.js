import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { WorkControl } from '../src/client/work-control.js'
import { workControlZh, workControlZhTw } from '../src/client/work-control-locales.js'

const target = { instanceId: 'personal', conversationId: 'main', mainId: 'review', workBriefId: 'brief', workItemId: 'check', ticketId: 'ticket' }
const detail = { ...target, goal: 'Check build', directionVersion: 2, assignment: { generation: 'g1' } }
const view = { ...target, revision: 'revision', ticketVersion: 2, generation: 'g1', permissions: { stop: true, retry: true }, status: 'clear', inFlight: [] }

async function mount(t, call, props = {}) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost/' })
  window.innerWidth = 1000
  const { document } = window
  const globals = { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const render = overrides => act(async () => root.render(createElement(WorkControl, { call, detail, canCommand: true, ...props, ...overrides })))
  const button = label => [...document.querySelectorAll('button')].find(element => element.textContent === label)
  const click = label => act(async () => button(label).click())
  const scope = value => act(async () => {
    const select = document.querySelector('select')
    select.value = value
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await render()
  return { document, window, render, button, click, scope }
}

test('a work stop previews its target and restores keyboard focus, then reuses the exact intent after disconnect', async t => {
  const writes = [], reads = []
  const { document, window, button, click } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'work-control-read') { reads.push(input); return view }
    assert.equal(endpoint, 'work-control-command')
    writes.push(input)
    if (writes.length === 1) throw Object.assign(new Error('Offline'), { code: 'NETWORK' })
    return { ...view, appliedCommandId: input.commandId }
  })
  assert.match(document.body.textContent, /Stop generating ends only the current Main reply/u)
  await click('Stop work')
  assert.match(document.activeElement.textContent, /Check build · Direction v2/u)
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(document.activeElement, button('Stop work'))
  assert.equal(writes.length, 0)
  await click('Stop work')
  await click('Confirm stop')
  assert.match(document.querySelector('[role=alert]').textContent, /unverified/u)
  assert.deepEqual(reads.at(-1), { ...target, pendingCommandId: writes[0].commandId })
  assert.deepEqual(writes[0], { ...target, action: 'stop', expectedRevision: 'revision', expectedTicketVersion: 2,
    expectedGeneration: 'g1', commandId: writes[0].commandId })
  await click('Stop work')
  await click('Confirm stop')
  assert.deepEqual(writes[0], writes[1])
  assert.equal(window.sessionStorage.length, 0)
})

test('receipt readback completes a disconnected retry without resubmission, and conflicts refresh the current authority', async t => {
  const commands = []
  let changed = 0
  const { document, click, button } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'work-control-read') {
      if (commands.length === 2) return { ...view, permissions: {}, status: 'unverified', unknown: true }
      return { ...view, appliedCommandId: input.pendingCommandId }
    }
    commands.push(input)
    throw Object.assign(new Error('Lost'), { code: commands.length === 1 ? 'NETWORK' : 'WORK_VERSION_STALE' })
  }, { onChanged: () => { changed++ } })
  await click('Retry work')
  await click('Confirm retry')
  assert.match(document.body.textContent, /Command confirmed/u)
  assert.equal(commands.length, 1)
  assert.equal(changed, 1)
  await click('Retry work')
  await click('Confirm retry')
  assert.match(document.body.textContent, /Work changed/u)
  assert.equal(button('Retry work'), undefined)
  assert.equal(changed, 2)
})

test('pause preview follows work, project, background and all scopes, including schedules and in-flight jobs', async t => {
  const work = [
    { targetId: 'check', ticketId: 'ticket', title: 'Build', projectId: 'project-a' },
    { targetId: 'docs', ticketId: 'docs', title: 'Documents', projectId: 'project-a' },
    { targetId: 'scan', ticketId: 'scan', title: 'Scan', projectId: 'project-b', background: true },
  ]
  const snapshot = { at: 100, layers: [{ scope: 'project', targetId: 'project-a', paused: true, revision: 3 }], work,
    projects: [{ id: 'project-a', name: 'Local' }], schedules: [{ ruleId: 'rule', title: 'Nightly', targetId: 'docs' }],
    inFlight: [{ kind: 'job', id: 'local-id', ticketId: 'ticket', state: 'running' }, { kind: 'proactive', id: 'auto', state: 'running' }] }
  const writes = []
  const { document, button, click, scope } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'work-control-read') return view
    if (endpoint === 'execution-pause-list') return snapshot
    writes.push({ endpoint, input })
    return { ...input, revision: 4 }
  })
  const review = () => document.querySelector('.bt-control-review').textContent
  await click('Execution pauses')
  assert.match(review(), /Build · Local command/u)
  assert.doesNotMatch(review(), /Documents|Nightly|Scan/u)
  await scope('project')
  assert.match(review(), /Documents.*Nightly/u)
  assert.ok(button('Clear this pause'))
  await scope('background')
  assert.match(review(), /Scan.*Nightly.*Proactive preparation/u)
  assert.doesNotMatch(review(), /Build|Documents/u)
  await scope('all')
  assert.match(review(), /Build.*Documents.*Scan.*Nightly/u)
  assert.equal(writes.length, 0)
  await scope('project')
  await click('Clear this pause')
  assert.deepEqual(writes, [{ endpoint: 'execution-pause-set', input: { instanceId: target.instanceId, scope: 'project',
    targetId: 'project-a', paused: false, expectedRevision: 3, commandId: writes[0].input.commandId } }])
  snapshot.truncated = true
  await click('Execution pauses')
  assert.equal(button('Confirm pause').disabled, true)
})

test('remote reads isolate late replies and never expose local pause controls or unauthorized actions', async t => {
  const first = Promise.withResolvers()
  const next = { ...detail, ticketId: 'next', workItemId: 'second', goal: 'Second' }
  let signal
  const { button, render, document } = await mount(t, async (endpoint, input, abort) => {
    assert.equal(endpoint, 'work-control-read')
    if (input.ticketId === 'ticket') { signal = abort; return first.promise }
    return { ...view, ...next, status: 'waiting-device', manualStop: true, unknown: true, permissions: { reconcile: true },
      inFlight: [{ kind: 'remote-job', state: 'unknown' }] }
  }, { remote: true })
  await render({ detail: next })
  assert.equal(signal.aborted, true)
  await act(async () => first.resolve(view))
  assert.match(document.body.textContent, /waiting for device.*No device confirmation yet.*Remote job/u)
  assert.ok(button('Check original jobs'))
  assert.equal(button('Execution pauses'), undefined)
  assert.equal(button('Stop work'), undefined)
  await render({ detail: next, canCommand: false })
  assert.equal(button('Check original jobs'), undefined)
  assert.equal(document.querySelector('details'), null)
})

test('pause review rechecks affected work, remaining layers and in-flight operations before writing', async t => {
  const project = { scope: 'project', targetId: 'project-a', paused: true, revision: 1 }
  const all = { scope: 'all', paused: true, revision: 3 }
  const row = { ...target, targetId: 'check', projectId: 'project-a', title: 'Build', pausedBy: [project, all],
    scheduledPause: true, manualStop: { cancellationConfirmed: false } }
  const data = { layers: [project, all], projects: [{ id: 'project-a', name: 'Local' }], at: 1, work: [row],
    schedules: [{ title: 'Daily', ruleId: 'rule', targetId: 'check', pausedBy: [all, project] }],
    inFlight: [{ ticketId: 'ticket', id: 'job', kind: 'remote-job', state: 'cancelling' }] }
  const commands = []
  const { document, click, scope } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'work-control-read') return { ...view, inFlight: [
      { kind: 'remote-job', id: 'job', state: 'unknown' }, { kind: 'turn', id: 'worker', state: 'running' }] }
    if (endpoint === 'execution-pause-list') return structuredClone(data)
    commands.push(input)
    return { ...input, revision: input.expectedRevision + 1 }
  })
  const preview = () => document.querySelector('.bt-control-review').textContent
  await click('Execution pauses')
  await scope('project')
  assert.match(preview(), /Manual stop · Cancellation unconfirmed.*Also paused by All execution/u)
  assert.match(preview(), /2 operations in flight.*Build · Remote job · Unknown.*Build · Worker turn/u)
  assert.equal(preview().match(/Remote job · Unknown/gu).length, 1)
  await scope('background')
  assert.match(preview(), /Scheduled follow-ups paused/u)
  assert.doesNotMatch(preview(), /Worker turn|Remote job/u)
  await scope('project')
  data.work.push({ ...row, targetId: 'other', workItemId: 'other', ticketId: 'another', manualStop: { cancellationConfirmed: true } })
  await click('Clear this pause')
  assert.equal(commands.length, 0)
  assert.match(document.body.textContent, /Work changed/u)
  assert.match(preview(), /Build · check.*Build · other.*Stop confirmed/u)
  await click('Clear this pause')
  assert.equal(commands.length, 1)
  assert.equal(commands[0].scope, 'project')
  assert.equal(commands[0].paused, false)
})

test('a mismatched pause response keeps its identity and only its own matching receipt clears the pending request', async t => {
  const snapshot = { at: 10, work: [{ ...target, targetId: 'check', title: 'Build' }], projects: [], layers: [], schedules: [], inFlight: [] }
  const requests = []
  let reply
  const { document, window, click, scope, render } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'work-control-read') {
      if (reply) assert.equal(input.pendingCommandId, requests[0].commandId)
      return { ...view, pauseReceipt: reply }
    }
    if (endpoint === 'execution-pause-list') return snapshot
    requests.push(input)
    return { ...input, scope: 'all', revision: 1 }
  }, { scope: 'profile-one' })
  await click('Execution pauses')
  await scope('background')
  await click('Confirm pause')
  assert.match(document.querySelector('[role=alert]').textContent, /unverified/u)
  assert.equal(window.sessionStorage.length, 1)
  await render({ scope: 'profile-two' })
  assert.doesNotMatch(document.body.textContent, /unverified/u)
  await render({ scope: 'profile-one' })
  await click('Execution pauses')
  assert.equal(document.querySelector('select').value, 'background')
  await click('Confirm pause')
  assert.deepEqual(requests[0], requests[1])
  reply = { ...requests[0], revision: 2 }
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.equal(window.sessionStorage.length, 1)
  reply.revision = 1
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.match(document.body.textContent, /Command confirmed/u)
  assert.equal(window.sessionStorage.length, 0)
  assert.equal(requests.length, 2)
})

test('late device receipts, stop confirmation and manual resume keep distinct evidence and revoked access clears it', async t => {
  let current = { ...view, manualStop: true, status: 'waiting-device', requestedAt: 10, lastReceiptAt: 20,
    unknown: true, permissions: { reconcile: true }, inFlight: [{ kind: 'remote-job', id: 'private-job', state: 'unknown' }] }
  const { document, click, button } = await mount(t, async endpoint => {
    assert.equal(endpoint, 'work-control-read')
    if (!current) throw Object.assign(new Error('Revoked'), { code: 'CLIENT_REVOKED' })
    return current
  })
  assert.match(document.body.textContent, /Stop requested.*Device receipt received.*awaiting job verification/u)
  assert.doesNotMatch(document.body.textContent, /Last device confirmation|Stop confirmed/u)
  assert.equal(button('Resume work'), undefined)
  current = { ...current, status: 'confirmed', lastVerifiedAt: 20, confirmedAt: 30, unknown: false, inFlight: [], permissions: { resume: true } }
  await click('Reload')
  assert.ok(button('Resume work'))
  assert.match(document.body.textContent, /Last device confirmation.*Stop confirmed/u)
  current = { ...current, status: 'clear', resumedAt: 40, manualStop: false, permissions: {}, canPause: false }
  await click('Reload')
  assert.match(document.body.textContent, /Stop confirmed.*Work resumed manually/u)
  assert.equal(button('Execution pauses'), undefined)
  current = null
  await click('Reload')
  assert.doesNotMatch(document.body.textContent, /private-job|Stop confirmed|Work resumed manually/u)
  assert.equal(button('Execution pauses'), undefined)
})

test('a routing item can pause before a Ticket exists and a different brief with the same item cannot be controlled', async t => {
  const routing = { ...detail, ticketId: undefined, intake: 'routing' }
  const item = { targetId: 'check', workItemId: 'check', workBriefId: 'other', title: 'Similar' }
  const { click, button, document } = await mount(t, async endpoint => {
    assert.equal(endpoint, 'execution-pause-list')
    return { work: [item], at: 10, projects: [], layers: [], schedules: [], inFlight: [] }
  }, { detail: routing })
  await click('Execution pauses')
  assert.equal(button('Confirm pause'), undefined)
  assert.doesNotMatch(document.body.textContent, /Similar/u)
  await click('Cancel')
  item.workBriefId = 'brief'
  await click('Execution pauses')
  assert.ok(button('Confirm pause'))
  assert.equal(button('Stop work'), undefined)
})

test('the two work control dictionaries cover the same messages and parameters', () => {
  assert.deepEqual(Object.keys(workControlZh), Object.keys(workControlZhTw))
  for (const [key, text] of Object.entries(workControlZh)) {
    for (const value of [text, workControlZhTw[key]]) assert.deepEqual(value.match(/\{\w+\}/gu), key.match(/\{\w+\}/gu))
  }
})
