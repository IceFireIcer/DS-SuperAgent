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
  const item = [router, worker, workerOlder].find(candidate => candidate.id === payload.observationId) ?? worker
  return { ...item, historyStatus: 'available', facts: [], generations: [], events: [], hasMore: false }
}
const settle = (act, ms = 80) => act(async () => { await delay(ms) })
const roleCard = (document, role, id) => document.querySelector(`[data-role-card="${role}"]${id ? `[data-card-id="${id}"]` : ''}`)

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
  await settle(act, 950)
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
  const narrowWorker = roleCard(document, 'worker')
  narrowWorker.focus()
  assert.equal(document.activeElement, narrowWorker)
  await click(narrowWorker)
  assert.ok(document.querySelector('.bt-observation'))
  assert.equal(document.querySelector('#main-message'), null)
})

test('an active Worker assignment resolves its observation when opened', async context => {
  const { act, click, document } = await mountProduct(context, {
    responses: {
      'work-members': () => ({ workers: [member] }),
      'observe-list': payload => ({ items: payload.query ? [worker] : [] }),
      'observe-read': readObservation,
    },
  })
  await settle(act)
  const card = roleCard(document, 'worker')
  assert.equal(card.getAttribute('aria-label'), 'Worker, Prepare the report, Running work')
  await click(card)
  await settle(act)
  assert.equal(document.querySelector('.bt-observation-role').textContent, 'Worker')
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
  await settle(act, 950)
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

test('a Router card can resolve its observation from the durable brief', async context => {
  const work = {
    brief: { id: 'brief-one', workItemId: 'item-one', goal: 'Prepare the report', createdAt: 10,
      constraints: '', acceptanceCriteria: '', target: 'local-only' },
    receipt: { status: 'accepted', ticketId: 'ticket-one' },
    status: 'routing',
    control: { workItemId: 'item-one', ticketId: 'ticket-one', ticketVersion: 1,
      permissions: { actorId: 'alice', canStop: true, canResume: false, canRetry: false, canAnswer: false },
      assignment: { id: 'assignment-one', generation: 'generation-one', sessionId: 'worker-session', state: 'running' } },
  }
  const { act, click, document } = await mountProduct(context, {
    responses: {
      history: () => ({ mainSessionId: 'main-fixture', messages: [], works: [work], health: { state: 'ready' } }),
      'observe-list': payload => ({ items: payload.query ? [router] : [] }),
      'observe-read': readObservation,
    },
  })
  await settle(act)
  const card = roleCard(document, 'router')
  assert.ok(card)
  await click(card)
  await settle(act)
  assert.equal(document.querySelector('.bt-observation-role').textContent, 'Router')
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
