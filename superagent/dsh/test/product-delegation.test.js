import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nativeWorkReply, groupDelegations, linkedMessages, mergeWorkHistory, workPhase } from '../src/client/delegation-state.js'
import { refreshInputWindow } from '../src/client/main-inputs.js'
import { projectRoleCards } from '../src/client/product-state.js'
import { mountProduct } from './helpers/mount-product.js'

const request = { id: 'request', role: 'user', sequence: 1, status: 'completed',
  text: 'Check **three files**.\n\n```js\nconst n = 3\n```\n[File](docs/spec.md)',
  attachments: [{ id: 'spec', name: 'spec.md', kind: 'file', bytes: 42 }] }
const reply = { id: 'reply:request', role: 'main', sequence: 2, status: 'completed', text: 'I will check all three files.',
  details: [{ kind: 'tool', text: 'Three files found.' }, { kind: 'reasoning', text: 'Mock reasoning from the visible turn.' }] }
const update = { id: 'reply:main-update:update-id:0', role: 'main', sequence: 3, status: 'completed',
  workUpdate: { workBriefId: 'delegation', workItemId: 'item-0', updateId: 'update-id' }, text: 'First file checked.' }
const intents = ['API', 'UI', 'Docs'].map(name => ({ goal: `Check ${name}`, constraints: 'Read only', acceptanceCriteria: `Verify ${name}` }))

function item(position, revision = 1, ticketVersion = 1) {
  const workItemId = `item-${position}`
  const ticketId = `ticket-${position}`
  const assignment = { id: `assignment-${position}-${revision}`, generation: `generation-${revision}`, revision,
    state: 'running', sessionId: `session-${position}-${revision}` }
  return { brief: { id: 'delegation', workItemId, position, mainMessageId: request.id, planned: true,
    ...intents[position], ...(position ? {} : { requestedItems: intents }) },
  receipt: { status: 'accepted', ticketId }, status: 'running',
  control: { workItemId, ticketId, ticketVersion, assignment, permissions: {} },
  progress: { reason: 'worker-running', running: true, verification: 'missing', deliveries: [] } }
}

function reported(position, revision = 1) {
  const work = item(position, revision)
  work.status = 'success'
  work.control.assignment.state = 'ended'
  work.progress = { reason: 'ready-report', running: false, verification: 'evidence',
    report: { id: `report-${revision}`, assignmentId: work.control.assignment.id, directionVersion: 1 },
    deliveries: [{ id: 'delivery', state: 'unknown', sequence: 1 }] }
  return work
}

function planning() {
  return { brief: { ...item(0).brief, workItemId: 'delegation', planned: false }, receipt: { status: 'routing' }, status: 'routing' }
}

function history(works, messages = [request, reply, update]) {
  return { mainSessionId: 'main-fixture', generation: 1, messages, works, health: { state: 'ready' } }
}

test('a profile selected on the second item is restored from the catalog and sent once with the Main request', async context => {
  let saved
  const { click, key, document, fill, findButton, requests, act, window } = await mountProduct(context, { responses: {
    'worker-profile-list': () => saved ? [saved] : [],
    'worker-profile-create': ({ profile }) => {
      saved = { id: profile.id, profile, revision: 1, status: 'active' }
      return saved
    },
    'capability-list': () => ({ items: [{ id: 'skill-A', approved: true, name: 'Auditing', definition: { kind: 'skill' } }] }),
    'capability-request-list': () => ({ requests: [] }),
    send: ({ commandId }) => ({ commandId, status: 'queued', messageId: 'm1' }),
  } })
  const button = findButton('Worker profiles')
  await click(button)
  const dialog = () => document.querySelector('.bt-worker-profiles')
  const item = dialog().querySelector('select')
  await act(async () => { item.value = '1'; item.dispatchEvent(new window.Event('change', { bubbles: true })) })
  await click(findButton('New profile'))
  await fill(dialog().querySelector('input[required]'), 'Review')
  await fill(dialog().querySelector('textarea'), 'Check totals')
  await click([...dialog().querySelectorAll('label')].find(label => label.textContent === 'Auditing').querySelector('input'))
  await click(findButton('Save and select'))
  assert.deepEqual(saved.profile.skills, ['skill-A'])
  await key(dialog(), 'Escape')
  assert.equal(document.activeElement, button)
  await click(button)
  assert.match(dialog().textContent, /2 · Review/u)
  await click(findButton('Close', dialog()))
  await fill(document.querySelector('.bt-main-composer-form>textarea'), 'Prepare and review.')
  await click(findButton('Send'))
  assert.deepEqual(requests.find(item => item.endpoint === 'send').payload.workerProfiles,
    [null, { profileId: saved.id, revision: 1 }])
  assert.equal(button.textContent, 'Worker')
})

test('work status uses a matching assignment and running fact, including legacy, rejected and unlinked work', () => {
  assert.equal(workPhase(planning()), 'planning')
  const before = item(0)
  delete before.control.assignment
  assert.equal(workPhase(before), 'accepted')
  assert.deepEqual(projectRoleCards({ works: [before] }).active.map(card => card.id), ['router'])
  assert.equal(workPhase({ ...before, receipt: { status: 'accepted' } }), 'unlinked')
  assert.equal(workPhase({ ...before, receipt: { status: 'rejected' } }), 'rejected')
  assert.equal(workPhase({ ...before, receipt: { status: 'routing' } }), 'routing')
  assert.equal(workPhase({ ...before, receipt: { status: 'missing' } }), 'missing')
  const assigned = item(0)
  assigned.control.assignment.state = 'pending'
  assert.equal(workPhase(assigned), 'assigned')
  assert.equal(workPhase(item(0)), 'running')
  assert.equal(workPhase({ ...item(0), progress: undefined }), 'unconfirmed')
  assert.equal(workPhase({ ...reported(0), progress: undefined }), 'unconfirmed')
  assert.equal(workPhase({ ...item(0), progress: { running: false } }), 'unconfirmed')
  const stale = reported(1)
  stale.control.ticketVersion++
  assert.notEqual(workPhase(stale), 'reported')
  assert.equal(workPhase(reported(2)), 'reported')
})

test('one split survives duplicate, out-of-order and old-generation reports, paging and reconnect gaps', async () => {
  const first = mergeWorkHistory([planning()], [item(2), item(0, 2), item(1, 1, 2), item(2)])
  const late = mergeWorkHistory(first, [reported(0), reported(1), planning(), reported(2)])
  assert.equal(groupDelegations(late).length, 1)
  assert.deepEqual(late.map(row => row.brief.position), [0, 1, 2])
  assert.deepEqual(late.map(workPhase), ['running', 'running', 'reported'])
  const roles = projectRoleCards({ works: late, observations: [
    { role: 'worker', ticketId: 'ticket-0', status: 'success', generation: 'generation-1' },
    { role: 'worker', ticketId: 'ticket-2', status: 'running', generation: 'generation-1' },
  ] })
  assert.deepEqual(roles.active.map(card => card.id), ['router', 'worker:ticket-0', 'worker:ticket-1'])
  assert.deepEqual(roles.history.map(card => card.id), ['worker:ticket-2'])
  assert.equal(roles.active[1].observation, null)
  const calls = []
  const read = async before => {
    calls.push(before)
    const cursor = (before ?? 305) - 100
    const messages = Array.from({ length: 100 }, (_, index) => ({ id: `message-${cursor + index}`, sequence: cursor + index }))
    return { cursor, messages, works: before ? [reported(0)] : late }
  }
  const page = await refreshInputWindow(await read(), [{ sequence: 4 }], read)
  assert.deepEqual(calls, [undefined, 205, 105])
  assert.deepEqual(page.messages.map(message => message.sequence), Array.from({ length: 300 }, (_, index) => 5 + index))
  assert.deepEqual(page.works.map(workPhase), ['running', 'running', 'reported'])
  const unlinked = { ...item(0), receipt: { status: 'accepted' }, control: undefined, progress: undefined }
  assert.deepEqual(mergeWorkHistory(late, [unlinked, item(2)]).map(workPhase), ['running', 'running', 'reported'])
  const stale = { messages: [], cursor: 20 }
  await assert.rejects(refreshInputWindow(stale, [{ sequence: 1 }], async () => stale), /did not advance/u)
  assert.deepEqual(mergeWorkHistory(late, []), [])
})

test('only exact handoff, follow-up and delegate tool records are associated with the original work', () => {
  const work = item(0)
  work.brief.sourceHandoffId = 'source-id'
  work.followUps = [{ source: { kind: 'main-message', id: 'follow-up' } }]
  const receipt = { kind: 'tool', text: 'Stored work receipt', workBriefId: 'delegation' }
  const unrelated = { ...receipt, workBriefId: 'other' }
  const messages = [request, { ...reply, details: [...reply.details, receipt, unrelated] }, update]
  const links = linkedMessages(messages, [work])
  for (const id of ['source-reply:source-id', 'follow-up', 'reply:follow-up', 'request', 'reply:request']) {
    assert.deepEqual([...links.byMessage.get(id)], ['delegation'])
  }
  assert.deepEqual(links.receipts.get('delegation'), [receipt])
  assert.deepEqual(links.visible[1].details, [...reply.details, unrelated])
  assert.deepEqual(links.updates.get('delegation'), [update])
  assert.deepEqual(linkedMessages(messages, []).visible, messages)
})

test('a paged original stays linked on refresh and a late response cannot restore a revoked history', async context => {
  const late = Promise.withResolvers()
  const recent = () => ({ ...history([], [{ ...reply, id: 'unrelated', sequence: 101 }]), cursor: 101, activeTurn: { status: 'running' } })
  let response = payload => payload.before ? history([item(0), item(1), item(2)], [request, reply]) : recent()
  const { document, window, act, click, findButton, requests } = await mountProduct(context, {
    connection: { connected: true, client: { id: 'reader', label: 'Reader' }, capabilities: ['read'] },
    responses: { history: payload => response(payload) },
  })
  const refresh = () => act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
  await click(findButton('Load earlier messages'))
  const card = document.querySelector('.bt-delegation')
  assert.equal(card.querySelectorAll('.bt-brief-item').length, 3)
  await refresh()
  assert.ok(document.querySelector('.bt-delegation') === card)
  response = () => late.promise
  const polls = () => requests.filter(request => request.endpoint === 'history').length
  const started = polls()
  await refresh()
  assert.equal(polls(), started + 1)
  response = () => { throw Object.assign(new Error('Read revoked'), { code: 'CLIENT_REVOKED' }) }
  await refresh()
  assert.equal(polls(), started + 2)
  assert.equal(document.querySelectorAll('.bt-delegation').length, 0)
  await act(async () => late.resolve(history([item(0)])))
  assert.equal(document.querySelectorAll('.bt-delegation').length, 0)
  assert.equal(document.querySelectorAll('[data-main-message-id]').length, 0)
  assert.equal(document.body.textContent.includes(request.text), false)
})

test('Main keeps one delegation at its input, preserves reading position and draft, and ignores a late poll', async context => {
  const pending = Promise.withResolvers()
  const newer = Promise.withResolvers()
  const clipboard = []
  let response = () => ({ ...history([planning()], [request]), activeTurn: { status: 'running' } })
  const { document, window, act, click, fill, findButton, requests } = await mountProduct(context, {
    extensions(window) { window.navigator.clipboard = { writeText: async text => clipboard.push(text) } },
    responses: { history: () => response() },
  })
  const refresh = () => act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
  const cards = () => document.querySelectorAll('.bt-delegation')
  const card = cards()[0]
  assert.match(card.textContent, /Router is planning/u)
  assert.equal(card.querySelectorAll('.bt-brief-item').length, 0)
  assert.ok(card.closest('[data-main-message-id="request"]'))
  const reader = document.querySelector('.bt-main-history')
  Object.defineProperties(reader, { scrollHeight: { value: 1600 }, clientHeight: { value: 500 } })
  let scrolls = 0
  window.HTMLElement.prototype.scrollIntoView = () => { scrolls++ }
  await act(async () => { reader.scrollTop = 320; reader.dispatchEvent(new window.Event('scroll')) })
  response = () => pending.promise
  await refresh()
  response = () => newer.promise
  await refresh()
  const current = history([item(2), reported(0, 2), item(1), item(2), reported(0)])
  await act(async () => newer.resolve(current))
  assert.equal(cards().length, 1)
  assert.equal(cards()[0], card)
  assert.equal(card.querySelectorAll('.bt-brief-item').length, 3)
  const first = card.querySelector('[data-ticket-id="ticket-0"]')
  await click(first.querySelector('summary'))
  await act(async () => pending.resolve(history([item(0)], [request])))
  assert.equal(card.querySelector('[data-ticket-id="ticket-0"]'), first)
  assert.equal(first.open, true)
  assert.equal(document.activeElement, first.querySelector('summary'))
  assert.equal(reader.scrollTop, 320)
  assert.equal(scrolls, 0)
  assert.match(first.textContent, /Report received/u)
  assert.match(first.textContent, /Delivery needs reconciliation/u)
  assert.equal(first.textContent.includes('Delivery sent'), false)
  assert.ok(card.querySelector('.bt-brief-updates').textContent.includes(update.text))
  assert.equal(document.querySelectorAll('[data-main-message-id]').length, 2)
  const original = document.querySelector('[data-main-message-id="request"]')
  assert.equal(original.querySelector('.bt-bubble').textContent, request.text)
  assert.ok(original.textContent.includes('spec.md'))
  assert.ok(document.body.textContent.includes(reply.text))
  assert.ok(document.body.textContent.includes('Three files found.'))
  assert.equal(document.body.textContent.includes('Mock reasoning'), false)
  await click(findButton('Copy', original))
  assert.deepEqual(clipboard, [request.text])
  const composer = document.getElementById('main-message')
  await fill(composer, 'Keep my draft')
  await click(findButton('Quote message', original))
  assert.equal(composer.value, `Keep my draft\n\n${request.text.split('\n').map(line => `> ${line}`).join('\n')}\n\n`)
  assert.equal(document.activeElement, composer)
  assert.equal(document.querySelectorAll('#main-message').length, 1)
  assert.equal(requests.some(entry => entry.endpoint === 'send'), false)
  await click(findButton('Locate work', original))
  assert.equal(document.activeElement, card)
  await click(findButton('View in Worker', first))
  assert.equal(requests.filter(entry => entry.endpoint === 'observe-list').at(-1).payload.query, 'ticket-0')
})

test('native turn tail and composer share a delegation and preserve exact message associations', async context => {
  const { document, click, findButton } = await mountProduct(context, {
    native: true,
    nativeTurn: { turn: { start: { seq: 2 } }, seq: 8, events: { entries: [
      { event: { type: 'user/message', seq: 3, data: { id: request.id } } },
    ] } },
    responses: { history: () => history([item(0), item(1), item(1), item(2)]) },
  })
  const card = document.querySelector('.bt-delegation')
  assert.equal(document.querySelectorAll('.bt-delegation').length, 1)
  assert.equal(card.querySelectorAll('.bt-brief-item').length, 3)
  assert.equal(document.querySelector('.bt-native-main-input .bt-delegation'), null)
  assert.equal(document.querySelectorAll('#main-message').length, 1)
  await click(findButton('Quote message', document.querySelector('.bt-native-turn-cards')))
  assert.match(document.getElementById('main-message').value, /^> Check \*\*three files/u)
})

test('legacy history keeps attachments and unmatched replies, honors thinking preference and disables quoting on read-only clients', async context => {
  const legacy = { ...item(0), progress: undefined, brief: { id: 'legacy', goal: 'Earlier requirement' } }
  const { document, findButton } = await mountProduct(context, {
    extensions: window => window.localStorage.setItem('ds-superagent:prefs', JSON.stringify({ thinking: true })),
    connection: { connected: true, client: { id: 'reader', label: 'Reader' }, capabilities: ['read'] },
    responses: { history: () => history([legacy], [{ ...request, text: '', attachments: [],
      nativeAttachments: [{ type: 'file', attachment: { name: 'old.txt' } }] }, reply, update]) },
  })
  assert.ok(document.body.textContent.includes('old.txt'))
  assert.ok(document.body.textContent.includes('Mock reasoning'))
  assert.ok(document.body.textContent.includes(update.text))
  assert.ok(document.body.textContent.includes('Original message link unavailable.'))
  assert.ok(document.body.textContent.includes('This record lacks execution and delivery details.'))
  assert.equal(findButton('Quote message'), undefined)
  assert.equal(document.querySelector('.bt-brief-phase').textContent, 'Status unconfirmed')
})

test('native progress needs one verified internal input, a complete matching answer and a successful end', () => {
  const turn = { start: { seq: 1 }, end: { seq: 4 }, status: 'closed' }
  const rows = [
    { event: { type: 'superagent/internal-input', seq: 2, data: { workReplyId: update.id } } },
    { event: { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: update.text }] } } } },
    { event: { type: 'turn/end', seq: 4, data: { reason: { kind: 'completed' } } } },
  ]
  assert.equal(nativeWorkReply(turn, rows, [reply, update]), update)
  for (const changes of [{ id: 'other' }, { workUpdate: null }, { role: 'user' }, { status: 'failed' }, { text: 'Incomplete' }]) {
    assert.equal(nativeWorkReply(turn, rows, [{ ...update, ...changes }]), undefined)
  }
  assert.equal(nativeWorkReply(turn, [...rows, { event: { type: 'user/message', data: { id: request.id } } }], [update]), undefined)
  assert.equal(nativeWorkReply(turn, rows.slice(0, 2), [update]), undefined)
  assert.equal(nativeWorkReply(turn, rows.slice(1), [update]), undefined)
  assert.equal(nativeWorkReply({ ...turn, status: 'running' }, rows, [update]), undefined)
  rows[2].event.data.reason.kind = 'failed'
  assert.equal(nativeWorkReply(turn, rows, [update]), undefined)
})
