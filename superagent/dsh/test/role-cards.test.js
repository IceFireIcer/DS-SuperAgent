import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { installProductShell } from '../src/client/product-shell.js'
import { mainMarkState, projectRoleCards } from '../src/client/product-state.js'
import { remainingCopy } from '../src/client/role-cards.js'
import { mountProduct } from './helpers/mount-product.js'

function assignment(index) {
  const group = Math.floor(index / 5)
  return { workBriefId: `brief-${group}`, briefTitle: `Delegation ${group}`, workItemId: `item-${index}`,
    ticketId: `ticket-${index}`, assignmentId: `assignment-${index}`, generation: `generation-${index}`,
    sessionId: `session-${index}`, observationId: `observation-${index}`, title: `Check ${index}`,
    createdAt: group, position: index % 5, status: 'running', remaining: { kind: 'unavailable' } }
}

test('only an attributable assignment can promote a plan or an accepted Ticket into the role list', () => {
  const works = [
    { brief: { id: 'planning', planned: false, goal: 'Plan only' }, receipt: { status: 'routing' } },
    { brief: { id: 'accepted', workItemId: 'item-0', goal: 'No assignment' },
      receipt: { status: 'accepted', ticketId: 'ticket-0' }, status: 'pending' },
  ]
  assert.deepEqual(projectRoleCards({ works }).active.map(card => card.id), ['router'])
  const observations = [{ role: 'worker', id: 'old', ticketId: 'ticket-0', status: 'running', updatedAt: 999 }]
  const workerMembers = [{ sessionId: 'old', item: { ticketId: 'ticket-0' }, state: 'stopping' }]
  const invalid = ['ticketId', 'assignmentId', 'generation', 'sessionId', 'workBriefId', 'workItemId', 'observationId']
    .map((field, index) => ({ ...assignment(index), [field]: '' }))
  const cards = projectRoleCards({ works, observations, workerMembers, navigation: { active: invalid, history: [] } })
  assert.deepEqual(cards.active.map(card => card.id), ['router'])
  assert.deepEqual(cards.history, [])
})

test('the Host snapshot keeps one entry per Ticket in branch order despite delayed observations and retries', () => {
  for (const count of [0, 1, 10, 50]) {
    const rows = Array.from({ length: count }, (_, index) => assignment(index))
    const navigation = { active: [...rows].reverse().concat(rows), history: [] }
    const { active } = projectRoleCards({ navigation })
    assert.deepEqual(active.map(card => card.id), ['router', ...rows.map(row => `worker:${row.ticketId}`)])
  }
  const old = assignment(0)
  const retry = { ...old, status: 'assigned', assignmentId: 'replacement', generation: 'new' }
  const { active, history } = projectRoleCards({
    navigation: { active: [retry], history: [{ ...old, status: 'failed', endedAt: 900 }] },
    observations: [{ ...old, id: 'old', role: 'worker', status: 'failed', updatedAt: 999 }],
  })
  assert.equal(active[1].id, 'worker:ticket-0')
  assert.equal(active[1].status, 'assigned')
  assert.equal(active[1].observation.id, retry.observationId)
  assert.equal(active[1].observation.generation, 'new')
  assert.equal(active[1].observation.sessionId, old.sessionId)
  assert.deepEqual(history, [])
})

test('only confirmed stops leave active work and history uses end time rather than Activity timestamps', () => {
  const rows = Array.from({ length: 24 }, (_, index) => ({ ...assignment(index),
    status: ['stopped', 'failed', 'reported', 'ended'][index % 4], endedAt: 100 - index, updatedAt: 100 + index }))
  const { active, history } = projectRoleCards({ navigation: {
    active: [{ ...assignment(24), status: 'stopping' }], history: rows.toReversed(),
  } })
  assert.deepEqual(active.map(card => card.id), ['router', 'worker:ticket-24'])
  assert.deepEqual(history.map(card => card.ticketId), rows.slice(0, 20).map(row => row.ticketId))
})

test('context readings distinguish actual zero, estimates and missing measurements', () => {
  assert.equal(remainingCopy({ kind: 'actual', tokens: 0 }), '0 tokens left · Actual')
  assert.equal(remainingCopy({ kind: 'estimated', tokens: 1 }), '1 token left · Estimated')
  assert.equal(remainingCopy({ kind: 'estimated', tokens: 12000 }), '12,000 tokens left · Estimated')
  for (const reading of [undefined, { kind: 'unavailable' }, { kind: 'estimated', tokens: -1 }, { kind: 'actual' }]) {
    assert.equal(remainingCopy(reading), 'Context unavailable')
  }
})

test('Main follows the current Host turn and only its own stop request ahead of queued inputs', () => {
  const activeTurn = { messageId: 'current', status: 'running' }
  const health = { state: 'running', queuedInputs: 2 }
  const input = { stopping: 'earlier', receipts: [] }
  const state = { activeTurn, health, mainInput: { getSnapshot: () => input } }
  assert.equal(mainMarkState(state), 'run')
  input.stopping = 'current'
  assert.equal(mainMarkState(state), 'stopping')
  input.stopping = null
  activeTurn.status = 'stopping'
  assert.equal(mainMarkState(state), 'stopping')
  activeTurn.status = 'stopped'
  assert.equal(mainMarkState(state), 'queued')
  health.queuedInputs = 0
  assert.equal(mainMarkState(state), 'idle')
})

test('Main distinguishes accepted receipts from drafts and lets persisted history supersede stale receipts', () => {
  const message = { id: 'first', role: 'user', sequence: 1, status: 'queued' }
  const input = { sending: true, receipts: [] }
  const state = { mainInput: { getSnapshot: () => input }, messages: [] }
  assert.equal(mainMarkState(state), 'idle')
  input.receipts.push({ id: message.id, status: 'queued' })
  assert.equal(mainMarkState(state), 'queued')
  input.receipts[0].status = 'running'
  assert.equal(mainMarkState(state), 'run')
  state.messages.push(message)
  assert.equal(mainMarkState(state), 'queued')
  message.status = 'running'
  assert.equal(mainMarkState(state), 'run')
  message.status = 'stopping'
  assert.equal(mainMarkState(state), 'stopping')
  message.status = 'completed'
  assert.equal(mainMarkState(state), 'idle')
})

test('a later Main generation, Worker handoff and health alone cannot assert a live Main turn', () => {
  const state = { binding: { generation: 2 }, activeTurn: null, health: { state: 'running', queuedInputs: 0 },
    works: [{ control: { handoff: { status: 'pending' } } }],
    messages: [{ id: 'previous', role: 'user', sequence: 1, status: 'stopped' }] }
  assert.equal(mainMarkState(state), 'idle')
  assert.equal(mainMarkState({ ...state, health: { state: 'running', queuedInputs: 1 } }), 'queued')
})

test('Main shows the action supplied by the shell and shows its generation after rollover', () => {
  const slots = new Map()
  const ctx = { effect() {}, slots: {
    inject: (_name, install) => install(),
    register: ({ name }, component) => slots.set(name, component),
  } }
  let state
  installProductShell(ctx, { actions: {}, useShell: () => state })
  for (const [markState, label, mark] of [
    ['idle', 'Idle', 'idle'], ['queued', 'Queued', 'waiting'], ['stopping', 'Stopping…', 'waiting'],
    ['run', 'Replying', 'working'], ['handoff', 'Handing off…', 'orbit'],
  ]) {
    state = { markState, mainGeneration: 0 }
    const render = () => renderToStaticMarkup(h(slots.get('sidebar.workspaces')))
    const initial = render()
    assert.ok(initial.includes(`aria-label="Main, ${label}"`))
    assert.ok(initial.includes(`data-state="${mark}"`))
    state = { markState, mainGeneration: 1 }
    assert.ok(render().includes(`aria-label="Main, ${label} · Generation 1"`))
  }
})

test('Main context is a lazy read from the existing sidebar even without delegated work', async t => {
  const { document, requests, findButton, click, fill, setWide, navigations } = await mountProduct(t, { responses: {
    'observe-context': () => ({ role: 'main', items: [] }),
  } })
  const input = document.querySelector('#main-message')
  await fill(input, 'Preserve this draft')
  assert.equal(requests.some(item => item.endpoint === 'observe-context'), false)
  const trigger = document.querySelector('[data-context-role="main"]')
  assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog')
  await click(trigger)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  const dialog = document.querySelector('.bt-context-dialog[open]')
  assert.match(dialog.textContent, /No turn context recorded/u)
  const request = requests.find(item => item.endpoint === 'observe-context')
  assert.deepEqual(JSON.parse(JSON.stringify(request.payload)), { instanceId: 'fixture', conversationId: 'main', limit: 20 })
  await click(findButton('Close', dialog))
  assert.equal(document.querySelector('.bt-context-dialog'), null)
  assert.equal(document.querySelector('#main-message'), input)
  assert.equal(input.value, 'Preserve this draft')
  await setWide(false)
  assert.match(document.querySelector('[data-context-role="main"]').getAttribute('aria-label'), /Main.*Turn context/u)
  assert.deepEqual(navigations, [])
  assert.equal(requests.some(item => ['send', 'delegate-work', 'work-answer', 'work-stop', 'work-retry'].includes(item.endpoint)), false)
})
