import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'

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
  await click(findButton('Activity'))
  assert.equal(document.querySelector('.bt-observation-nav-item'), null)
  assert.equal(findButton('Load more activity'), undefined)
})

test('a revoked reader loses the displayed Worker and its context when the next read fails', async context => {
  const { act, click, document, responses, findButton } = await mountProduct(context, { responses: {
    'work-members': () => ({ workers: [member] }),
    'observe-list': () => ({ items: [worker] }),
    'observe-read': readObservation,
  } })
  await settle(act)
  await click(roleCard(document, 'worker'))
  assert.ok(document.querySelector('.bt-observation'))
  responses['observe-list'] = () => { throw Object.assign(new Error('Access revoked'), { code: 'CLIENT_REVOKED' }) }
  await click(findButton('Activity'))
  assert.equal(document.querySelector('.bt-observation, .bt-observation-nav-item, .bt-context-dialog'), null)
  assert.equal(roleCard(document, 'worker'), null)
  assert.doesNotMatch(document.body.textContent, /Prepare the report/u)
})

test('the member dock and sidebar switch the same read-only conversation', async context => {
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
  const dock = role => document.querySelector(`.bt-work-members button[data-role-target="${role}"]`)
  for (const [role, sender, reply] of [['router', 'Main', 'I assigned the report.'], ['worker', 'Router', 'The report is ready.']]) {
    assert.ok(dock(role), `the ${role} dock control exists`)
    await click(dock(role))
    await settle(act)
    const chat = document.querySelector('.bt-role-conversation')
    assert.ok(chat)
    assert.equal(chat.querySelector('[data-speaker]')?.dataset.speaker, sender)
    assert.match(chat.querySelector('.bt-product-message-user').textContent, /Prepare the report/u)
    assert.equal(chat.querySelector('.bt-product-message-bot').textContent, reply)
    assert.deepEqual([...chat.querySelectorAll('.bt-product-message')].map(row => row.textContent), [worker.title, reply])
    assert.equal(dock(role).getAttribute('aria-current'), 'page')
    assert.equal(roleCard(document, role).getAttribute('aria-current'), 'page')
    assert.equal(document.querySelector('#main-message, .bt-work-stop, .bt-q-submit'), null)
  }
  await click(dock('main'))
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
  const activity = [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Activity')
  assert.equal(activity.getAttribute('aria-current'), null)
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
  await click(findButton('Activity'))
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
  await settle(act, 1800)
  const card = roleCard(document, 'worker')
  assert.ok(card)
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
  await click([...document.querySelectorAll('button')].find(button => button.textContent === 'Back to Main'))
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
  await click([...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Activity'))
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
  await click([...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Activity'))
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
  await settle(act, 1800)
  assert.equal(document.querySelector('.bt-role-cards > [data-role-card="worker"]'), null)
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
  await click([...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Activity'))
  await settle(act)
  assert.equal(document.querySelectorAll('.bt-observation-nav-item').length, 25)
})
