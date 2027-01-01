import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'

async function activityButton(document, act) {
  await act(async () => document.querySelector('.bt-island [data-page=main]').focus())
  return document.querySelector('.bt-island [data-page=activity]')
}

const mainConversations = () => ({ items: [{ conversationId: 'main', mainId: 'main', title: 'First' }] })
const router = {
  id: 'router-one', role: 'router', workBriefId: 'brief-one', title: 'Prepare the report',
  status: 'routing', summary: 'Router is deciding the work plan.',
  nextStep: 'Wait for Router to establish the durable work plan.', sessionId: 'router-session',
  current: true, createdAt: 10, updatedAt: 20,
}
const routerOlder = {
  id: 'router-two', role: 'router', workBriefId: 'brief-two', title: 'Check the export',
  status: 'accepted', summary: 'Router accepted the work plan.',
  nextStep: 'Review the independent Worker activity.', sessionId: 'router-session',
  current: true, createdAt: 5, updatedAt: 8,
}
const worker = {
  id: 'worker-current', role: 'worker', workBriefId: 'brief-one', workItemId: 'item-one',
  ticketId: 'ticket-one', title: 'Prepare the report', status: 'running',
  summary: 'The Worker is executing this Ticket.', nextStep: 'Inspect the execution history.',
  sessionId: 'worker-session', generation: 'generation-two', current: true, createdAt: 11, updatedAt: 30,
}
const workerOlder = {
  ...worker, id: 'worker-older', generation: 'generation-one', status: 'pending', updatedAt: 12,
}
const member = { sessionId: 'worker-session', state: 'running',
  item: { id: 'item-one', ticketId: 'ticket-one', goal: 'Prepare the report' } }
const readObservation = payload => {
  const item = [router, routerOlder, worker, workerOlder].find(candidate => candidate.id === payload.observationId) ?? worker
  return { ...item, historyStatus: 'available', facts: [], generations: [], events: [], hasMore: false }
}
const settle = (act, ms = 80) => act(async () => { await delay(ms) })
const roleCard = (document, role, id) => document.querySelector(`[data-role-card="${role}"]${id ? `[data-card-id="${id}"]` : ''}`)

async function waitForRolePoll(act, ready) {
  const deadline = Date.now() + 4000
  while (!ready() && Date.now() < deadline) await settle(act, 50)
  assert.ok(ready())
}

function navigationRow(index, changes = {}) {
  const branch = Math.floor(index / 10)
  return { ticketId: `ticket-${index}`, ticketVersion: 1, workBriefId: `brief-${branch}`, workItemId: `item-${index}`,
    observationId: `observation-${index}`, title: `Check file ${index}`, briefTitle: `Review folder ${branch}`,
    createdAt: 100 + branch, position: index % 10, generation: 'first', sessionId: `session-${index}`,
    assignmentId: `assignment-${index}`, status: 'running', reason: 'worker-running',
    remaining: { kind: 'estimated', tokens: 312 }, ...changes }
}

function members(active, history = [], conversationId = 'main') {
  return { workers: [], navigation: { mainId: conversationId, conversationId, mainSessionId: 'main-fixture',
    remaining: { kind: 'actual', tokens: 0 }, routerRemaining: { kind: 'unavailable' }, active, history } }
}

test('the blue Main whale and idle Router stay available before the first delegation', async context => {
  const { click, document, requests } = await mountProduct(context, { responses: {
    'work-members': () => members([]),
    history: () => ({ messages: [], works: [], activeTurn: { messageId: 'replying', status: 'running' }, health: { state: 'ready' } }),
  } })
  const main = roleCard(document, 'main')
  const idle = roleCard(document, 'router')
  assert.deepEqual([...document.querySelectorAll('[data-role-card]')].map(node => node.dataset.roleCard), ['main', 'router'])
  assert.ok(main.querySelector('.bt-mark[data-shape=whale][data-state=working]'))
  assert.ok(main.querySelector('.bt-mark linearGradient[id$="-body"]'))
  assert.match(main.textContent, /Replying.*0 tokens left · Actual/u)
  assert.ok(idle.querySelector('.bt-mark [fill="var(--bt-ink-cyan)"]'))
  assert.match(idle.textContent, /Waiting for delegation.*Context unavailable/u)
  assert.equal(document.querySelector('.bt-role-cards-head').textContent, 'Worker · No active work')
  const start = requests.length
  await click(idle)
  assert.equal(document.querySelector('.bt-router-overview .bt-observation-status').textContent, 'Waiting for delegation')
  assert.equal(document.querySelector('#main-message, .bt-role-row, .bt-work-stop'), null)
  assert.deepEqual(requests.slice(start).filter(({ endpoint }) => !['history', 'observe-list', 'work-members'].includes(endpoint)), [])
  assert.equal(requests.some(({ endpoint, payload }) => endpoint === 'observe-list' && payload.query), false)
})

test('Main reflects a pending stop immediately, then shows the next queued input after confirmation', async context => {
  const stopped = Promise.withResolvers()
  const first = { id: 'first', sequence: 1, role: 'user', status: 'running', text: 'Original request' }
  const next = { id: 'next', sequence: 2, role: 'user', status: 'queued', text: 'Follow-up' }
  const { act, click, document, findButton, requests } = await mountProduct(context, { responses: {
    history: () => ({ messages: [first, next], works: [],
      activeTurn: first.status === 'running' ? { messageId: first.id, status: 'running' } : null,
      health: { state: next.status === 'queued' ? 'running' : 'ready', queuedInputs: Number(next.status === 'queued') } }),
    'stop-main': () => stopped.promise,
  } })
  const main = roleCard(document, 'main')
  assert.equal(main.getAttribute('aria-label'), 'Main, Replying')
  await click(findButton('Stop reply'))
  assert.equal(main.getAttribute('aria-label'), 'Main, Stopping…')
  assert.equal(main.querySelector('.bt-mark').dataset.state, 'waiting')
  first.status = 'stopped'
  await act(async () => stopped.resolve({ messageId: first.id, status: 'stopped' }))
  assert.equal(main.getAttribute('aria-label'), 'Main, Queued')
  next.status = 'completed'
  await click(main)
  assert.equal(main.getAttribute('aria-label'), 'Main, Idle')
  assert.deepEqual(requests.filter(item => item.endpoint === 'stop-main').map(item => item.payload.messageId), ['first'])
  assert.equal(requests.some(item => item.endpoint === 'work-stop'), false)
})

test('an open idle Router follows language changes in place without querying activity', async context => {
  const dictionaries = new Map()
  let active = 'en'
  const locale = {
    register(_namespace, id, dictionary) { dictionaries.set(id, dictionary) },
    getLocale: () => ({ active, locales: [] }),
    bind: () => key => dictionaries.get(active)?.[key] ?? key,
  }
  const { click, document, requests, setWide } = await mountProduct(context, {
    remotes: { locale }, responses: { 'work-members': () => members([]) },
  })
  const router = roleCard(document, 'router')
  await click(router)
  const header = document.querySelector('.bt-router-overview .bt-observation-status')
  assert.equal(header.textContent, 'Waiting for delegation')
  for (const [language, status, empty] of [
    ['zh', '等待委托', '暂无进行中的工作'], ['zh-TW', '等待委託', '目前沒有進行中的工作'],
    ['en', 'Waiting for delegation', 'No active work'],
  ]) {
    active = language
    await setWide(true)
    assert.equal(header, document.querySelector('.bt-router-overview .bt-observation-status'))
    assert.equal(header.textContent, status)
    assert.equal(router.querySelector('.bt-role-card-status').textContent, status)
    assert.equal(document.querySelector('.bt-role-cards-head').textContent, 'Worker · ' + empty)
  }
  assert.equal(requests.some(({ endpoint, payload }) => ['send', 'observe-read'].includes(endpoint)
    || endpoint === 'observe-list' && payload.query), false)
})

test('50 assigned Workers are keyboard reachable and recent history opens scoped reads and full Activity', async context => {
  const active = Array.from({ length: 50 }, (_, index) => navigationRow(index))
  active[0] = navigationRow(0, { status: 'assigned', reason: 'router-pending' })
  active[1] = navigationRow(1, { reason: 'worker-background' })
  active[2] = navigationRow(2, { status: 'waiting', attentionId: 'decision-one' })
  active[3] = navigationRow(3, { status: 'waiting', attentionId: 'decision-two' })
  active[4] = navigationRow(4, { status: 'stopping' })
  const waits = [
    ['slot-queued', 'Queued'], ['slot-priority-waiting', 'Queued'], ['environment-waiting', 'Waiting for an execution environment'],
    ['setup-pending', 'Preparing'], ['setup-failed', 'Environment setup failed'], ['handoff-pending', 'Handoff requested'],
    ['context-rollover', 'Handing off…'], ['recovery-pending', 'Waiting for recovery'], ['recovery-blocked', 'Recovery blocked'],
    ['recovery-exhausted', 'Recovery attempts exhausted'], [undefined, 'Status unconfirmed'],
  ]
  for (const [index, [reason]] of waits.entries()) active[index + 5] = navigationRow(index + 5, { status: 'unconfirmed', reason })
  const ended = Array.from({ length: 24 }, (_, index) => navigationRow(index + 50, { status: 'failed', endedAt: 500 + index }))
  const { click, document, key, requests, findButton, setWide } = await mountProduct(context, { responses: {
    'work-members': () => members(active.toReversed(), ended),
    history: () => ({ messages: [{ id: 'unread', sequence: 1, role: 'main', status: 'completed', text: 'New reply' }], works: [] }),
    'observe-list': ({ after }) => after ? { items: [worker] } : { items: [router], cursor: 'older' },
    'observe-read': payload => ({ ...readObservation(payload), id: payload.observationId, generation: payload.generation }),
  } })
  const main = roleCard(document, 'main')
  assert.ok(main.querySelector('.bt-dot'))
  assert.equal(document.querySelector('.bt-main-decisions').textContent, 'Pending decisions · 2')
  const workSeat = document.querySelector('.bt-island [data-page=work]')
  assert.equal(workSeat.querySelector('.bt-island-dot').textContent, '2')
  assert.equal(workSeat.getAttribute('aria-description'), 'Pending decisions · 2')
  assert.doesNotMatch(workSeat.outerHTML, /decision-one|decision-two/u)
  const branches = [...document.querySelectorAll('[data-role-brief]')]
  assert.equal(document.querySelector('.bt-role-cards-head').textContent, 'Worker · 50')
  assert.equal(branches.length, 5)
  assert.equal(branches[0].getAttribute('aria-label'), 'Review folder 0')
  const rows = branches.flatMap(branch => [...branch.querySelectorAll('[data-role-card=worker]')])
  assert.deepEqual(rows.map(row => row.dataset.cardId), active.map(row => `worker:${row.ticketId}`))
  assert.deepEqual(rows.slice(0, 5).map(button => button.querySelector('.bt-role-card-status').textContent),
    ['Assigned', 'Waiting for background work', 'Waiting for your answer', 'Waiting for your answer', 'Stopping…'])
  assert.deepEqual(rows.slice(5, 5 + waits.length).map(button => button.querySelector('.bt-role-card-status').textContent),
    waits.map(([, label]) => label))
  assert.equal(rows[49].querySelector('.bt-role-remaining').textContent, '312 tokens left · Estimated')
  const history = document.querySelector('.bt-role-card-history')
  const summary = history.querySelector('summary')
  const recent = [...history.querySelectorAll('[data-role-card]')]
  assert.equal(history.open, false)
  assert.equal(recent.length, 20)
  assert.equal(recent[0].dataset.cardId, 'worker:ticket-73')
  main.focus()
  await key(main, 'ArrowDown')
  assert.equal(document.activeElement, roleCard(document, 'router'))
  await key(document.activeElement, 'ArrowDown')
  assert.equal(document.activeElement, rows[0])
  await key(rows[0], 'End')
  assert.equal(document.activeElement, summary)
  await key(summary, 'ArrowUp')
  assert.equal(document.activeElement, rows[49])
  await key(rows[49], 'ArrowDown')
  await key(summary, 'ArrowRight')
  await key(summary, 'ArrowDown')
  assert.equal(document.activeElement, recent[0])
  await key(recent[0], 'ArrowLeft')
  assert.equal(document.activeElement, summary)
  assert.equal(history.open, false)
  await key(summary, 'Home')
  assert.equal(document.activeElement, main)
  assert.equal(requests.some(item => item.endpoint === 'observe-read'), false)
  await click(summary)
  await click(recent[0])
  const read = requests.find(item => item.endpoint === 'observe-read').payload
  assert.deepEqual([read.observationId, read.generation], ['observation-73', 'first'])
  assert.equal(document.querySelector('#main-message'), null)
  await click(document.querySelector('.bt-role-activity'))
  await click(findButton('Load more activity'))
  assert.ok(requests.some(({ endpoint, payload }) => endpoint === 'observe-list' && payload.after === 'older'))
  assert.equal(document.querySelectorAll('.bt-role-branch [data-role-card=worker]').length, 50)
  await setWide(false)
  assert.match(roleCard(document, 'worker', 'worker:ticket-49').getAttribute('aria-label'), /Check file 49.*312 tokens left · Estimated/u)
  assert.equal(requests.some(({ endpoint }) => ['send', 'delegate-work', 'work-answer', 'work-stop', 'work-retry'].includes(endpoint)), false)
})

test('an old work-members response cannot reinsert roles after switching conversations', async context => {
  const late = Promise.withResolvers()
  const { act, click, document, findButton } = await mountProduct(context, { responses: {
    'main-conversations': () => ({ items: [{ conversationId: 'main', title: 'First' }, { conversationId: 'other', title: 'Second' }] }),
    'work-members': ({ conversationId }) => conversationId === 'main' ? late.promise : members([navigationRow(1)], [], 'other'),
  } })
  await click(findButton('Conversations'))
  await click(findButton('Second'))
  const current = roleCard(document, 'worker', 'worker:ticket-1')
  assert.ok(current)
  current.focus()
  await act(async () => late.resolve(members([navigationRow(9)], [navigationRow(8, { status: 'ended' })])))
  assert.equal(document.activeElement, current)
  assert.deepEqual([...document.querySelectorAll('[data-role-card=worker]')], [current])
  assert.equal(document.querySelector('.bt-role-card-history'), null)
})

test('an open observation survives completion and the same Ticket reopens on its replacement generation', async context => {
  const initial = navigationRow(0)
  const finishing = Promise.withResolvers()
  const { act, click, document, requests, responses } = await mountProduct(context, { responses: {
    'main-conversations': mainConversations,
    'work-members': () => members([initial]),
    'observe-list': () => ({ items: [{ ...worker, ticketId: initial.ticketId, generation: 'stale' }] }),
    'observe-read': payload => ({ ...worker, ...initial, id: payload.observationId, generation: payload.generation,
      historyStatus: 'available', facts: [], events: [], generations: [], hasMore: false }),
  } })
  const main = roleCard(document, 'main')
  const getWorker = () => roleCard(document, 'worker', 'worker:ticket-0')
  const shape = getWorker().querySelector('.bt-mark').dataset.shape
  responses['work-members'] = () => finishing.promise
  await click(main)
  assert.equal(requests.filter(item => item.endpoint === 'work-members').length, 2)
  await click(getWorker())
  const detail = document.querySelector('.bt-role-conversation')
  assert.ok(detail)
  getWorker().focus()
  await act(async () => finishing.resolve(members([], [{ ...initial, status: 'reported', endedAt: 202 }])))
  assert.equal(document.querySelector('.bt-role-conversation'), detail)
  assert.ok(getWorker().closest('.bt-role-card-history[open]'))
  assert.equal(document.activeElement.dataset.cardId, 'worker:ticket-0')
  assert.equal(getWorker().getAttribute('aria-current'), 'page')
  assert.equal(getWorker().querySelector('.bt-role-card-status').textContent, 'Report received')
  assert.equal(document.querySelector('.bt-role-cards-head').textContent, 'Worker · No active work')
  const retrying = Promise.withResolvers()
  responses['work-members'] = () => retrying.promise
  await click(main)
  assert.equal(requests.filter(item => item.endpoint === 'work-members').length, 3)
  getWorker().focus()
  await act(async () => retrying.resolve(members([{ ...initial, generation: 'retry', assignmentId: 'next-assignment' }])))
  assert.equal(document.activeElement.dataset.cardId, 'worker:ticket-0')
  assert.equal(document.querySelectorAll('[data-role-card=worker]').length, 1)
  assert.equal(getWorker().querySelector('.bt-mark').dataset.shape, shape)
  assert.ok(getWorker().closest('[data-role-brief="brief-0"]'))
  await click(getWorker())
  assert.deepEqual(requests.filter(item => item.endpoint === 'observe-read').map(({ payload }) => [payload.observationId, payload.generation]),
    [['observation-0', 'first'], ['observation-0', 'retry']])
  assert.equal(requests.some(item => item.endpoint === 'work-retry'), false)
})

function pendingWork(row) {
  return { brief: { id: row.workBriefId, workItemId: row.workItemId, goal: row.title }, status: 'waiting',
    receipt: { status: 'accepted', ticketId: row.ticketId }, control: { ticketId: row.ticketId, workItemId: row.workItemId,
      ticketVersion: 1, permissions: { canAnswer: true },
      assignment: { id: row.assignmentId, generation: row.generation, sessionId: row.sessionId, state: 'ended' },
      attention: { id: row.attentionId, version: 1, status: 'waiting', question: 'Keep this file?', read: false } } }
}

test('opening pending decisions focuses the Main question independently of the unread reply', async context => {
  const row = navigationRow(1, { status: 'waiting', attentionId: 'question', reason: undefined })
  const work = pendingWork(row)
  const { act, click, document, requests } = await mountProduct(context, { responses: {
    history: () => ({ works: [work], messages: [{ id: 'reply', sequence: 1, status: 'completed', role: 'main', text: 'A reply' }] }),
    'work-members': () => members([row, { ...row, attentionId: 'stale' },
      navigationRow(2, { status: 'waiting', attentionId: row.attentionId }),
      { ...row, ticketId: 'missing-assignment', assignmentId: '', attentionId: 'invalid' }]),
    'observe-read': payload => ({ ...readObservation(payload), id: payload.observationId, generation: payload.generation }),
  } })
  await click(roleCard(document, 'worker'))
  const main = roleCard(document, 'main')
  assert.ok(main.querySelector('.bt-dot'))
  assert.match(main.getAttribute('aria-label'), /Waiting for your answer.*Unread activity.*Pending decisions · 1/u)
  assert.equal(document.querySelector('.bt-island [data-page=work]').getAttribute('aria-description'), 'Pending decisions · 1')
  await click(document.querySelector('.bt-main-decisions'))
  await settle(act)
  assert.equal(document.activeElement, document.querySelector('[data-main-question="question"] .bt-question-header'))
  assert.equal(main.querySelector('.bt-dot'), null)
  assert.equal(document.querySelector('.bt-main-decisions').textContent, 'Pending decisions · 1')
  assert.equal(requests.some(({ endpoint }) => ['work-answer', 'work-question-read', 'work-stop', 'work-retry'].includes(endpoint)), false)
})

test('opening pending decisions pages through Main history until the requested question is focused', async context => {
  const row = navigationRow(1, { status: 'waiting', attentionId: 'question', reason: undefined })
  const target = pendingWork(row)
  target.brief.mainMessageId = 'original'
  const other = pendingWork(navigationRow(11, { status: 'waiting', attentionId: 'other', reason: undefined }))
  other.brief.mainMessageId = 'unrelated'
  const pages = new Map([
    [undefined, { cursor: 301, works: [], messages: [
      { id: 'latest', sequence: 301, role: 'main', status: 'completed', text: 'Latest reply' }] }],
    [301, { cursor: 201, works: [other], messages: [
      { id: 'unrelated', sequence: 201, role: 'user', status: 'completed', text: 'Check another folder' }] }],
    [201, { cursor: 101, works: [target], messages: [
      { id: 'original', sequence: 101, role: 'user', status: 'completed', text: 'Review the files' }] }],
  ])
  const { act, click, document, requests } = await mountProduct(context, { responses: {
    history: ({ before }) => pages.get(before),
    'work-members': () => members([row]),
    'observe-read': payload => ({ ...readObservation(payload), id: payload.observationId, generation: payload.generation }),
  } })
  const earlier = () => requests.filter(({ endpoint, payload }) => endpoint === 'history' && payload.before)
    .map(({ payload }) => [payload.conversationId, payload.before])
  assert.equal(document.querySelector('[data-main-question]'), null)
  await click(roleCard(document, 'worker'))
  assert.deepEqual(earlier(), [])
  await click(document.querySelector('.bt-main-decisions'))
  await waitForRolePoll(act, () => document.activeElement.matches('[data-main-question="question"] .bt-question-header'))
  assert.deepEqual(earlier(), [['main', 301], ['main', 201]])
  assert.equal(roleCard(document, 'main').getAttribute('aria-current'), 'page')
  assert.equal(document.querySelector('.bt-main-decisions').textContent, 'Pending decisions · 1')
  assert.equal(requests.some(({ endpoint }) => ['send', 'work-answer', 'work-question-read', 'work-stop', 'work-retry'].includes(endpoint)), false)
})

test('changing Main discards the old activity, cursor, members and pending tool lookup', async context => {
  const delayed = Promise.withResolvers()
  const conversations = [{ conversationId: 'main', title: 'First Main' }, { conversationId: 'other', title: 'Second Main' }]
  const work = { brief: { id: worker.workBriefId, workItemId: worker.workItemId, goal: worker.title,
    constraints: 'Local files', acceptanceCriteria: 'Prepare a report', target: 'local-only' },
    receipt: { status: 'accepted', ticketId: worker.ticketId }, status: 'running' }
  const { act, click, document, findButton, requests } = await mountProduct(context, { responses: {
    'main-conversations': () => ({ items: conversations }),
    history: ({ conversationId }) => ({ messages: [], works: conversationId === 'other' ? [work] : [], health: { state: 'ready' } }),
    'work-members': ({ conversationId }) => ({ workers: conversationId === 'other' ? [member] : [] }),
    'observe-list': ({ conversationId, query }) => {
      if (query) return delayed.promise
      return conversationId === 'other' ? { items: [worker], cursor: 'other-page' } : { items: [] }
    },
    'observe-read': readObservation,
  } })
  await click(findButton('Conversations'))
  await click(findButton('Second Main'))
  await settle(act)
  assert.ok(roleCard(document, 'worker'))
  await click(findButton('View tool facts'))
  assert.equal(requests.find(({ payload }) => payload.query === worker.ticketId)?.payload.conversationId, 'other')
  await click(findButton('First Main'))
  await act(async () => delayed.resolve({ items: [worker] }))
  assert.equal(roleCard(document, 'worker'), null)
  assert.equal(requests.some(({ endpoint }) => endpoint === 'observe-read'), false)
  assert.ok(document.querySelector('#main-message'))
  await click(await activityButton(document, act))
  assert.equal(document.querySelector('.bt-observation-nav-item'), null)
  assert.equal(findButton('Load more activity'), undefined)
})

test('a revoked reader loses the displayed Worker and its context when the next read fails', async context => {
  const { act, click, document, responses } = await mountProduct(context, { responses: {
    'work-members': () => ({ workers: [member] }),
    'observe-list': () => ({ items: [worker] }),
    'observe-read': readObservation,
  } })
  await settle(act)
  await click(roleCard(document, 'worker'))
  assert.ok(document.querySelector('.bt-observation'))
  responses['observe-list'] = () => { throw Object.assign(new Error('Access revoked'), { code: 'CLIENT_REVOKED' }) }
  await click(await activityButton(document, act))
  assert.equal(document.querySelector('.bt-observation, .bt-observation-nav-item, .bt-context-dialog'), null)
  assert.equal(roleCard(document, 'worker'), null)
  assert.doesNotMatch(document.body.textContent, /Prepare the report/u)
})

test('the single sidebar role list switches read-only conversations', async context => {
  const { act, click, document, fill, requests } = await mountProduct(context, { responses: {
    'work-members': () => ({ workers: [member] }),
    'observe-list': () => ({ items: [router, worker] }),
    'observe-read': payload => payload.observationId === router.id ? { ...readObservation(payload), messages: [
      { id: 'brief', from: 'main', to: 'router', text: router.title, time: 10 },
      { id: 'assigned', from: 'router', to: 'worker', text: 'I assigned the report.', time: 11 },
    ] } : { ...readObservation(payload), messages: [
      { id: 'assignment', from: 'router', to: 'worker', text: worker.title, time: 10 },
      { id: 'report', from: 'worker', to: 'router', text: 'The report is ready.', time: 12 },
    ], events: [{ seq: 2, kind: 'assistant-message', text: 'Current runtime context. Internal recovery instructions.' }] },
  } })
  await settle(act)
  await fill(document.querySelector('#main-message'), 'Remember this draft')
  assert.equal(document.querySelector('.bt-work-members'), null)
  for (const [role, sender, reply] of [['router', 'Main', 'I assigned the report.'], ['worker', 'Router', 'The report is ready.']]) {
    assert.equal(document.querySelectorAll(`[data-role-card="${role}"]`).length, 1)
    await click(roleCard(document, role))
    await settle(act)
    const chat = document.querySelector('.bt-role-conversation')
    assert.ok(chat)
    assert.equal(chat.querySelector('[data-speaker]')?.dataset.speaker, sender)
    assert.match(chat.querySelector('.bt-product-message-user').textContent, /Prepare the report/u)
    assert.equal(chat.querySelector('.bt-product-message-bot').textContent, reply)
    assert.deepEqual([...chat.querySelectorAll('.bt-product-message')].map(row => row.textContent), [worker.title, reply])
    assert.equal(roleCard(document, role).getAttribute('aria-current'), 'page')
    assert.equal(document.querySelector('#main-message, .bt-work-stop, .bt-q-submit'), null)
  }
  await click(roleCard(document, 'main'))
  assert.equal(document.querySelector('#main-message').value, 'Remember this draft')
  assert.equal(requests.some(({ endpoint }) => ['send', 'work-stop', 'work-answer', 'work-retry'].includes(endpoint)), false)
})

test('role cards open read-only observations and Main keeps its draft', async context => {
  const { act, click, document, fill, requests, window } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [member] }),
      'observe-list': () => ({ items: [router, workerOlder, worker] }),
      'observe-read': readObservation,
    },
  })
  await settle(act)
  assert.equal(document.querySelectorAll('[data-role-card="router"]').length, 1)
  assert.equal(document.querySelectorAll('[data-role-card="worker"]').length, 1)
  assert.equal(roleCard(document, 'worker').dataset.cardId, 'worker:ticket-one')

  await click(roleCard(document, 'router'))
  await settle(act)
  assert.ok(document.querySelector('.bt-router-overview'))
  assert.equal(document.querySelector('.bt-observation-role').textContent, 'Router')
  assert.equal(document.querySelector('#main-message'), null)
  await click(roleCard(document, 'main'))

  const input = document.querySelector('#main-message')
  await fill(input, 'Keep this draft')
  input.focus()
  const history = document.querySelector('.bt-main-history')
  Object.defineProperties(history, {
    scrollHeight: { configurable: true, value: 200 },
    clientHeight: { configurable: true, value: 100 },
  })
  history.scrollTop = 10
  await act(async () => history.dispatchEvent(new window.Event('scroll')))
  assert.equal(document.activeElement, input)
  let scrollCalls = 0
  window.HTMLElement.prototype.scrollIntoView = () => { scrollCalls++ }
  await click(roleCard(document, 'worker'))
  await settle(act)
  assert.equal(document.querySelector('#main-message'), null)
  assert.ok(document.querySelector('.bt-observation'))
  assert.equal(roleCard(document, 'worker').getAttribute('aria-current'), 'page')
  const activity = await activityButton(document, act)
  assert.equal(activity.getAttribute('aria-current'), 'page')
  assert.equal(requests.some(({ endpoint }) => ['send', 'work-stop', 'work-retry', 'work-answer',
    'answer-question', 'work-follow-up', 'work-resume', 'work-handoff'].includes(endpoint)), false)

  await click(activity)
  await settle(act)
  assert.ok(document.querySelector('#work-observation-search'))
  assert.equal(document.querySelector('#main-message'), null)
  await click(roleCard(document, 'main'))
  const restored = document.querySelector('#main-message')
  assert.equal(restored.value, 'Keep this draft')
  assert.equal(document.activeElement, restored)
  assert.equal(document.querySelector('.bt-main-history').scrollTop, 10)
  assert.equal(scrollCalls, 0)
})

test('leaving Main for Activity does not cancel its in-flight reply', async context => {
  const receipt = Promise.withResolvers()
  const messages = []
  const { act, click, document, fill, findButton, requests } = await mountProduct(context, {
    native: false,
    responses: {
      send: () => receipt.promise,
      history: () => ({ mainSessionId: 'main-fixture', messages, works: [], health: { state: 'ready' } }),
      'observe-list': () => ({ items: [] }),
    },
  })
  await fill(document.querySelector('#main-message'), 'Keep replying while I inspect Activity')
  await click(findButton('Send'))
  await click(await activityButton(document, act))
  assert.equal(document.querySelector('#main-message'), null)
  messages.push(
    { id: 'switch-input', sequence: 1, role: 'user', text: 'Keep replying while I inspect Activity', status: 'completed' },
    { id: 'reply:switch-input', sequence: 2, role: 'main', text: 'The reply finished while Activity was open.', status: 'completed' },
  )
  await act(async () => receipt.resolve({ messageId: 'switch-input', status: 'completed' }))
  await click(document.querySelector('[data-role-card="main"]'))
  await settle(act, 400)
  assert.match(document.body.textContent, /The reply finished while Activity was open/u)
  assert.equal(requests.some(request => request.endpoint === 'stop-main'), false)
})

test('a new Worker card appears without navigating or moving focus', async context => {
  let items = []
  const { act, document, window } = await mountProduct(context, {
    responses: {
      'main-conversations': mainConversations,
      'work-members': () => ({ workers: [] }),
      'observe-list': () => ({ items }),
      'observe-read': readObservation,
    },
  })
  await settle(act)
  const input = document.querySelector('#main-message')
  input.focus()
  let scrollCalls = 0
  window.HTMLElement.prototype.scrollIntoView = () => { scrollCalls++ }
  items = [router, worker]
  await waitForRolePoll(act, () => roleCard(document, 'worker'))
  const card = roleCard(document, 'worker')
  assert.ok(card.querySelector('[data-role-card-unread]'))
  assert.equal(document.querySelector('#main-message'), input)
  assert.equal(document.activeElement, input)
  assert.equal(document.querySelector('.bt-observation'), null)
  assert.equal(scrollCalls, 0)
})

test('the narrow sidebar keeps the same role cards and opens a read-only view', async context => {
  const { act, click, document, setWide } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [member] }),
      'observe-list': () => ({ items: [router, worker] }),
      'observe-read': readObservation,
    },
  })
  await settle(act)
  await setWide(false)
  const cards = [...document.querySelectorAll('[data-role-card]')]
  assert.deepEqual(cards.map(card => card.dataset.roleCard), ['main', 'router', 'worker'])
  assert.equal(cards.every(card => card.tagName === 'BUTTON'), true)
  await click(roleCard(document, 'router'))
  assert.ok(document.querySelector('.bt-router-overview'))
  assert.equal(document.querySelector('#main-message'), null)
  const conversation = document.querySelector('.bt-pages [data-page=main]')
  assert.equal(conversation.getAttribute('aria-label'), 'Conversation')
  await click(conversation)
  const narrowWorker = roleCard(document, 'worker')
  narrowWorker.focus()
  assert.equal(document.activeElement, narrowWorker)
  await click(narrowWorker)
  assert.ok(document.querySelector('.bt-observation'))
  assert.equal(document.querySelector('#main-message'), null)
})

test('an active Worker resolves a legacy observation and displays its verified result', async context => {
  const { act, click, document } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [member] }),
      'observe-list': payload => ({ items: payload.query ? [worker] : [] }),
      'observe-read': payload => ({ ...readObservation(payload), facts: [{ label: 'Result', value: 'Report delivered.' }],
        events: [{ seq: 2, kind: 'assistant-message', text: 'Internal runtime echo.' }] }),
    },
  })
  await settle(act)
  const card = roleCard(document, 'worker')
  assert.equal(card.getAttribute('aria-label'), 'Worker, Prepare the report, Running work')
  await click(card)
  await settle(act)
  assert.equal(document.querySelector('.bt-observation-role').textContent, 'Worker')
  assert.deepEqual([...document.querySelectorAll('.bt-role-conversation .bt-product-message')].map(row => row.textContent),
    [worker.title, 'Report delivered.'])
  assert.equal(document.querySelector('#main-message'), null)
})

test('Activity search does not remove the role cards', async context => {
  const { act, click, document, fill } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [member] }),
      'observe-list': payload => ({ items: payload.query ? [worker] : [router, worker] }),
      'observe-read': readObservation,
    },
  })
  await settle(act)
  await click(await activityButton(document, act))
  await settle(act)
  await fill(document.querySelector('#work-observation-search'), 'report')
  await settle(act, 1800)
  assert.ok(roleCard(document, 'router'))
  assert.ok(roleCard(document, 'worker'))
})

test('loading older Activity pages does not replace the role cards', async context => {
  const { act, click, document, findButton } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [member] }),
      'observe-list': payload => payload.after ? { items: [] } : { items: [router, worker], cursor: 'older-page' },
      'observe-read': readObservation,
    },
  })
  await settle(act)
  await click(await activityButton(document, act))
  await settle(act)
  await click(findButton('Load more activity'))
  await settle(act)
  assert.ok(roleCard(document, 'router'))
  assert.ok(roleCard(document, 'worker'))
})

test('the Router card groups WorkBriefs and opens one scoped routing record read-only', async context => {
  const { act, click, document, fill, requests } = await mountProduct(context, {
    responses: {
      'observe-list': () => ({ items: [routerOlder, router] }),
      'observe-read': readObservation,
    },
  })
  await settle(act)
  const input = document.querySelector('#main-message')
  await fill(input, 'Keep this Router draft')
  input.focus()
  await click(roleCard(document, 'router'))
  await settle(act)
  assert.equal(document.querySelectorAll('[data-role-card="router"]').length, 1)
  assert.equal(document.querySelectorAll('[data-router-brief]').length, 2)
  assert.equal(document.querySelector('#main-message'), null)
  assert.equal(roleCard(document, 'router').getAttribute('aria-current'), 'page')
  assert.match(document.querySelector('.bt-observation-summary').textContent, /1 routing · 1 accepted/u)

  await click(document.querySelector('.bt-role-choices summary'))
  const brief = document.querySelector('[data-router-brief="brief-two"]')
  assert.equal(brief.tagName, 'BUTTON')
  assert.equal(brief.getAttribute('type'), 'button')
  brief.focus()
  assert.equal(document.activeElement, brief)
  await click(brief)
  await settle(act)
  assert.equal(document.querySelector('.bt-observation-role').textContent, 'Router')
  assert.equal(document.querySelector('#main-message'), null)
  assert.equal(requests.findLast(({ endpoint }) => endpoint === 'observe-read').payload.observationId, 'router-two')
  await click([...document.querySelectorAll('.bt-role-conversation header button')].find(button => button.textContent === 'Activity'))
  await click([...document.querySelectorAll('button')].find(button => button.textContent === 'Back to Router'))
  assert.ok(document.querySelector('.bt-router-overview'))
  await click(roleCard(document, 'main'))
  assert.equal(document.querySelector('#main-message').value, 'Keep this Router draft')
  assert.equal(document.activeElement, document.querySelector('#main-message'))
  assert.equal(requests.some(({ endpoint }) => ['send', 'work-stop', 'work-retry', 'work-answer',
    'answer-question', 'work-follow-up', 'work-resume', 'work-handoff'].includes(endpoint)), false)
})

test('Main to Router to Worker returns to one writable Main conversation', async context => {
  const { act, click, document, fill, requests } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [member] }),
      'observe-list': () => ({ items: [routerOlder, router, worker] }),
      'observe-read': readObservation,
    },
  })
  await settle(act)
  const input = document.querySelector('#main-message')
  await fill(input, 'Survive the role path')
  input.focus()

  await click(roleCard(document, 'router'))
  await settle(act)
  assert.ok(document.querySelector('.bt-router-overview'))
  assert.equal(document.querySelector('#main-message'), null)
  await click(document.querySelector('[data-router-brief="brief-one"]'))
  await settle(act)
  assert.ok(document.querySelector('.bt-observation'))
  assert.equal(document.querySelector('#main-message'), null)

  await click(roleCard(document, 'worker'))
  await settle(act)
  assert.equal(document.querySelector('.bt-observation-role').textContent, 'Worker')
  assert.equal(document.querySelector('#main-message'), null)

  await click(roleCard(document, 'main'))
  const restored = document.querySelector('#main-message')
  assert.equal(restored.value, 'Survive the role path')
  assert.equal(document.activeElement, restored)
  assert.equal(requests.some(({ endpoint }) => ['send', 'work-stop', 'work-retry', 'work-answer',
    'answer-question', 'work-follow-up', 'work-resume', 'work-handoff'].includes(endpoint)), false)
})

test('Main keeps an uploaded attachment across role-card navigation', async context => {
  const { act, click, document, window } = await mountProduct(context, {
    responses: {
      'directory-options': () => ({ default: { root: '/work', environmentId: 'local' }, directories: [] }),
      'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [{ id: 'local', kind: 'local' }] }),
      'work-members': () => ({ workers: [member] }),
      'observe-list': () => ({ items: [router, worker] }),
      'observe-read': readObservation,
      'attachment-upload': payload => ({ id: 'attachment-one', name: payload.name, bytes: 5,
        mediaType: payload.mediaType, environmentId: payload.environmentId }),
    },
  })
  await settle(act)
  const fileInput = document.querySelector('input[type="file"]')
  Object.defineProperty(fileInput, 'files', { configurable: true,
    value: [new window.File(['hello'], 'note.txt', { type: 'text/plain' })] })
  await act(async () => fileInput.dispatchEvent(new window.Event('change', { bubbles: true })))
  await settle(act, 60)
  assert.match(document.querySelector('.bt-main-attachments').textContent, /note\.txt/u)
  await click(roleCard(document, 'worker'))
  await settle(act)
  await click(roleCard(document, 'main'))
  assert.match(document.querySelector('.bt-main-attachments').textContent, /note\.txt/u)
})

test('a completed Worker moves to history and the selected observation stays readable', async context => {
  let items = [router, worker]
  const { act, click, document } = await mountProduct(context, {
    responses: {
      'main-conversations': mainConversations,
      'work-members': () => ({ workers: [] }),
      'observe-list': () => ({ items }),
      'observe-read': payload => {
        const item = items.find(candidate => candidate.id === payload.observationId) ?? worker
        return { ...item, historyStatus: 'available', facts: [], generations: [], events: [], hasMore: false }
      },
    },
  })
  await settle(act)
  await click(roleCard(document, 'worker'))
  await settle(act)
  assert.equal(document.querySelector('.bt-observation-status').textContent, 'Running work')

  items = [router, { ...worker, status: 'success', updatedAt: 100 }]
  await waitForRolePoll(act, () => document.querySelector('.bt-role-card-history'))
  assert.equal(document.querySelector('.bt-role-branch [data-role-card="worker"]'), null)
  const history = document.querySelector('.bt-role-card-history')
  assert.ok(history)
  assert.equal(history.open, true)
  assert.match(history.querySelector('summary').textContent, /Ended · 1/u)
  assert.equal(history.querySelector('[data-role-card="worker"]').getAttribute('aria-current'), 'page')
  assert.ok(document.querySelector('.bt-observation'))
  assert.equal(document.querySelector('.bt-observation-status').textContent, 'Work complete')
})

test('a retained Worker generation is marked historical in the detail view', async context => {
  const generations = [
    { assignmentId: 'assignment-one', generation: 'generation-one', sessionId: 'worker-old',
      state: 'ended', current: false, createdAt: 1 },
    { assignmentId: 'assignment-two', generation: 'generation-two', sessionId: 'worker-new',
      state: 'running', current: true, createdAt: 2 },
  ]
  const details = {
    'generation-one': { ...worker, generation: 'generation-one', current: false },
    'generation-two': { ...worker, generation: 'generation-two', current: true },
  }
  const { act, click, document, requests } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [] }),
      'observe-list': () => ({ items: [worker] }),
      'observe-read': payload => ({ ...details[payload.generation], id: payload.observationId, generations,
        historyStatus: 'available', facts: [], events: [], hasMore: false }),
    },
  })
  await settle(act)
  await click(roleCard(document, 'worker'))
  await settle(act)
  assert.equal(document.querySelector('.bt-observation-status').textContent, 'Running work')
  assert.equal(document.querySelectorAll('.bt-observation-generation').length, 2)
  assert.match(document.querySelector('.bt-observation-generation[aria-current="true"]').textContent,
    /generation-two/u)
  const older = [...document.querySelectorAll('.bt-observation-generation')]
    .find(button => button.textContent.includes('generation-one'))
  await click(older)
  await settle(act)
  assert.equal(requests.findLast(({ endpoint }) => endpoint === 'observe-read').payload.generation, 'generation-one')
  assert.match(document.querySelector('.bt-observation-status').textContent, /Historical generation/u)
})

test('completed Workers start in a collapsed history group', async context => {
  const ended = [
    { ...worker, id: 'worker-success', ticketId: 'ticket-success', title: 'Complete work', status: 'success', updatedAt: 100 },
    { ...worker, id: 'worker-failed', ticketId: 'ticket-failed', title: 'Failed work', status: 'failed', updatedAt: 90 },
    { ...worker, id: 'worker-stopped', ticketId: 'ticket-stopped', title: 'Stopped work', status: 'stopped', updatedAt: 80 },
  ]
  const { act, document } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [] }),
      'observe-list': () => ({ items: ended }),
      'observe-read': payload => ({ ...ended.find(item => item.id === payload.observationId),
        historyStatus: 'available', facts: [], generations: [], events: [], hasMore: false }),
    },
  })
  await settle(act)
  const history = document.querySelector('.bt-role-card-history')
  assert.ok(history)
  assert.equal(history.open, false)
  assert.equal(history.querySelector('summary').tagName, 'SUMMARY')
  assert.match(history.querySelector('summary').textContent, /Ended · 3/u)
  assert.deepEqual([...history.querySelectorAll('.bt-role-card .bt-mark')].map(node => node.dataset.state),
    ['done', 'alert', 'idle'])
  assert.deepEqual([...history.querySelectorAll('[data-role-card="worker"]')].map(card => card.getAttribute('aria-label')),
    ['Worker, Complete work, Work complete', 'Worker, Failed work, Work failed', 'Worker, Stopped work, Stopped work'])
})

test('the sidebar history is bounded while Activity keeps the full result', async context => {
  const observations = Array.from({ length: 25 }, (_, index) => ({
    id: `worker-${index}`, role: 'worker', workBriefId: `brief-${index}`, workItemId: `item-${index}`,
    ticketId: `ticket-${index}`, title: `Work ${index}`, status: 'success', current: true,
    createdAt: index, updatedAt: 100 + index,
  }))
  const { act, click, document } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [] }),
      'observe-list': () => ({ items: observations }),
      'observe-read': payload => {
        const item = observations.find(candidate => candidate.id === payload.observationId) ?? observations[0]
        return { ...item, historyStatus: 'available', facts: [], generations: [], events: [], hasMore: false }
      },
    },
  })
  await settle(act)
  assert.match(document.querySelector('.bt-role-card-history summary').textContent, /Ended · 20/u)
  await click(await activityButton(document, act))
  await settle(act)
  assert.equal(document.querySelectorAll('.bt-observation-nav-item').length, 25)
})
