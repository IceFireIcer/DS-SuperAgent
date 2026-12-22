import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'
import { routerHandoffZh, routerHandoffZhTW } from '../src/client/router-handoff-i18n.js'
import { routerObservationZh, routerObservationZhTw } from '../src/client/router-observation-locales.js'

const tasks = [
  { workBriefId: 'build', title: 'Compile package', status: 'pending', assigned: 0 },
  { workBriefId: 'review', title: 'Review release', status: 'waiting', assigned: 1 },
  { workBriefId: 'export', title: 'Export tables', status: 'coordinating', assigned: 1 },
].map((item, index) => ({ ...item, observationId: `router-${item.workBriefId}`, createdAt: index + 1,
  total: 1, accepted: 1, rejected: 0, nextStep: `Next ${item.workBriefId}` }))

function overview({ conversationId = 'main', workBriefId }) {
  const items = conversationId === 'main' ? tasks.slice(0, 2) : tasks.slice(2)
  const counts = conversationId === 'main' ? { pending: 1, coordinating: 0, waiting: 1 } : { pending: 0, coordinating: 1, waiting: 0 }
  const page = { instanceId: 'fixture', conversationId, mainId: conversationId, counts, items }
  if (!workBriefId) return page
  const task = items.find(item => item.workBriefId === workBriefId)
  assert.ok(task, 'requested a delegation outside the active conversation')
  const requirements = { goal: `Goal ${workBriefId}`, constraints: `Only ${workBriefId}`, acceptanceCriteria: 'Verify the output' }
  const assignment = task.assigned ? { id: `assignment-${workBriefId}`, generation: 'retry-2', sessionId: 'physical-worker', state: 'running' } : undefined
  const item = { ...requirements, workItemId: `item-${workBriefId}`, ticketId: `ticket-${workBriefId}`, directionVersion: 2,
    intake: 'accepted', assignment, status: assignment ? 'running' : 'accepted', plan: `Plan ${workBriefId}`, nextStep: task.nextStep,
    dependencies: task.status === 'waiting' ? [{ goal: 'Compile package', ticketId: 'ticket-build', status: 'changed',
      requiredVersion: 1, currentVersion: 2 }] : [],
    subscriptions: [{ threadId: `thread-${workBriefId}`, mode: 'context', required: true }] }
  const turns = [1, 0].map(generation => ({ generation, current: generation === 1, hasContext: true,
    status: 'completed', phase: generation ? 'update' : 'route', createdAt: 100 + generation }))
  return { ...page, selected: { ...task, ...requirements, items: [item], requestedItems: [], turns } }
}

function observation(item) {
  return { id: item.observationId, workBriefId: item.workBriefId, role: 'router', current: true, title: item.title,
    status: 'accepted', sessionId: 'logical-router', createdAt: item.createdAt, updatedAt: 11 }
}

function history({ observationId }) {
  const item = tasks.find(task => task.observationId === observationId)
  return { ...observation(item), historyStatus: 'available', facts: [], generations: [], messages: [], hasMore: false,
    events: [{ seq: 1, kind: 'user-message', text: 'Private input echo' },
      { seq: 2, kind: 'assistant-message', thinking: `Reasoning for ${item.workBriefId}` },
      { seq: 3, kind: 'tool-result', detail: `Output for ${item.workBriefId}` }] }
}

function responses() {
  return {
    'main-conversations': () => ({ items: [{ conversationId: 'main', mainId: 'main', title: 'First Main' },
      { conversationId: 'other', mainId: 'other', title: 'Second Main' }] }),
    'work-members': ({ conversationId = 'main' }) => ({ workers: [], navigation: { mainId: conversationId, conversationId,
      mainSessionId: 'main-fixture', observationPages: ['router', 'worker'], remaining: { kind: 'unavailable' },
      routerRemaining: { kind: 'unavailable' }, active: [], history: [] } }),
    'observe-list': payload => ({ items: overview(payload).items.map(observation) }),
    'observe-read': history,
    'observe-context': () => ({ role: 'router', items: [] }),
    'router-observation': overview,
  }
}

const router = document => document.querySelector('[data-role-card="router"]')
const brief = (document, id) => document.querySelector(`[data-router-brief="${id}"]`)
const counts = document => [...document.querySelectorAll('[data-router-count]')].map(node => Number(node.textContent))
const selected = document => document.querySelector('[data-router-selected]')
const settle = act => act(async () => { await delay(60) })

test('the product opens Router without a session read, switches delegations mid-read and isolates the next conversation', async context => {
  const late = Promise.withResolvers()
  const lateHistory = Promise.withResolvers()
  const { act, click, document, findButton, requests } = await mountProduct(context, { responses: {
    ...responses(),
    'router-observation': payload => payload.workBriefId === 'build' ? late.promise : overview(payload),
    'observe-read': payload => payload.observationId === 'router-build' ? lateHistory.promise : history(payload),
  } })
  await settle(act)
  await click(router(document))
  assert.deepEqual(counts(document), [1, 0, 1])
  assert.equal(requests.some(request => request.endpoint === 'observe-read'), false)
  assert.deepEqual(requests.find(request => request.endpoint === 'router-observation').payload, { instanceId: 'fixture', conversationId: 'main' })
  assert.equal(document.querySelectorAll('[data-router-brief]').length, 2)
  const first = brief(document, 'build')
  assert.equal(first.tagName, 'BUTTON')
  assert.match(first.textContent, /1 accepted · 0 assigned/u)
  await click(first)
  assert.ok(requests.some(request => request.endpoint === 'router-observation' && request.payload.workBriefId === 'build'))
  assert.equal(selected(document), null)
  await click(document.querySelector('.bt-router-switch summary'))
  await click(brief(document, 'review'))
  assert.equal(selected(document).dataset.routerSelected, 'review')
  await act(async () => {
    late.resolve(overview({ workBriefId: 'build' }))
    lateHistory.resolve(history({ observationId: 'router-build' }))
  })
  const detail = selected(document)
  assert.match(detail.textContent, /Only review.*Verify the output.*Plan review.*Running work|Running work.*Only review.*Verify the output.*Plan review/u)
  assert.match(detail.textContent, /Prerequisite changed.*Required v1.*Current v2/u)
  assert.match(detail.querySelector('[data-router-item] .bt-router-technical').textContent, /ticket-review.*assignment-review.*retry-2/su)
  assert.doesNotMatch(detail.textContent, /Only build|Private input echo/u)
  assert.equal(document.querySelector('#main-message, .bt-work-stop, .bt-work-retry, .bt-work-answer'), null)
  await click(findButton('Events and subscriptions', detail))
  assert.match(detail.textContent, /Current generation · 2.*Historical generation · 1/u)
  assert.match(detail.textContent, /Context only.*Required subscription.*thread-review/su)
  assert.doesNotMatch(detail.textContent, /Reasoning for|Output for|Private input echo/u)
  await click(findButton('Turn context', detail))
  await click(detail.querySelectorAll('[data-context-role="router"]')[1])
  const request = requests.findLast(item => item.endpoint === 'observe-context').payload
  assert.deepEqual([request.conversationId, request.observationId, request.generation], ['main', 'router-review', '0'])
  assert.equal(request.sessionId, undefined)
  await click(findButton('Close', document.querySelector('.bt-context-dialog')))
  await click(findButton('Back to Router'))
  assert.equal(selected(document), null)
  assert.equal(document.activeElement, brief(document, 'review'))
  await click(findButton('Conversations'))
  await click(findButton('Second Main'))
  await settle(act)
  await click(router(document))
  assert.deepEqual(counts(document), [0, 1, 0])
  assert.equal(brief(document, 'review'), null)
  await click(brief(document, 'export'))
  assert.equal(selected(document).dataset.routerSelected, 'export')
  assert.doesNotMatch(selected(document).textContent, /Only review|Only build/u)
  assert.equal(requests.some(({ endpoint }) => ['send', 'delegate-work', 'work-retry', 'work-answer', 'work-stop', 'work-resume',
    'work-follow-up', 'work-handoff', 'answer-question'].includes(endpoint)), false)
})

test('Router keeps local details folded and returning to Main restores the selection, attachment and reading position', async context => {
  const { act, click, document, fill, findButton, window } = await mountProduct(context, { responses: {
    ...responses(),
    'directory-options': () => ({ default: { root: '/work', environmentId: 'local' }, directories: [] }),
    'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [{ id: 'local', kind: 'local' }] }),
    'attachment-upload': payload => ({ id: 'note', name: payload.name, bytes: 5, mediaType: payload.mediaType, environmentId: payload.environmentId }),
  } })
  window.localStorage.setItem('ds-superagent:prefs', JSON.stringify({ thinking: true }))
  await settle(act)
  const upload = document.querySelector('input[type="file"]')
  Object.defineProperty(upload, 'files', { configurable: true, value: [new window.File(['hello'], 'note.txt', { type: 'text/plain' })] })
  await act(async () => upload.dispatchEvent(new window.Event('change', { bubbles: true })))
  await settle(act)
  const input = document.querySelector('#main-message')
  await fill(input, 'Keep this draft')
  input.focus()
  input.setSelectionRange(2, 7, 'backward')
  const scroll = document.querySelector('.bt-main-history')
  Object.defineProperties(scroll, { scrollHeight: { configurable: true, value: 600 }, clientHeight: { configurable: true, value: 200 } })
  scroll.scrollTop = 123
  await act(async () => scroll.dispatchEvent(new window.Event('scroll')))
  await click(router(document))
  await click(brief(document, 'build'))
  assert.match(selected(document).textContent, /Accepted by Router.*No assignment recorded/u)
  assert.doesNotMatch(selected(document).textContent, /Running work|assignment-build/u)
  await click(findButton('Events and subscriptions', selected(document)))
  const details = [...selected(document).querySelectorAll('details')].filter(node => /Reasoning for build|Output for build/u.test(node.textContent))
  assert.equal(details.length, 2)
  assert.equal(details.some(node => node.open), false)
  assert.doesNotMatch(selected(document).textContent, /Private input echo/u)
  await click(findButton('Back to Main', document.querySelector('.bt-router-observation')))
  const restored = document.querySelector('#main-message')
  assert.equal(restored.value, 'Keep this draft')
  assert.deepEqual([restored.selectionStart, restored.selectionEnd, restored.selectionDirection], [2, 7, 'backward'])
  assert.equal(document.activeElement, restored)
  assert.match(document.querySelector('.bt-main-attachments').textContent, /note\.txt/u)
  assert.equal(document.querySelector('.bt-main-history').scrollTop, 123)
})

test('an out-of-scope Router response is discarded and refresh uses the same delegation', async context => {
  let mismatch = true
  const { act, click, document, findButton, requests } = await mountProduct(context, { responses: {
    ...responses(), 'router-observation': payload => mismatch && payload.workBriefId
      ? overview({ conversationId: 'other', workBriefId: 'export' }) : overview(payload),
  } })
  await settle(act)
  await click(router(document))
  await click(brief(document, 'review'))
  const page = document.querySelector('.bt-router-observation')
  assert.ok(page.querySelector('[role="alert"]'))
  assert.doesNotMatch(page.textContent, /Export tables|Only export|thread-export/u)
  mismatch = false
  await click(findButton('Refresh', page))
  assert.equal(selected(document).dataset.routerSelected, 'review')
  assert.deepEqual(requests.filter(item => item.endpoint === 'router-observation' && item.payload.workBriefId)
    .map(item => item.payload.workBriefId), ['review', 'review'])
})

function handoffs(request) {
  const page = overview(request)
  const { selected: detail } = page
  if (!detail) return page
  const workBriefId = detail.workBriefId
  const [item] = detail.items
  detail.turns.push({ generation: 0, current: false, late: true, status: 'failed', phase: 'update', createdAt: 109 })
  detail.handoff = { routerSessionId: 'logical-router', workBriefId, currentGeneration: 2, entries: [
    { generation: 2, fromGeneration: 1, reason: 'MAX_TOKENS', status: 'confirming', checkpointAt: 110,
      switchedAt: 111, fromSessionId: 'first-successor', sessionId: 'second-successor', throughSeq: 22,
      saved: { planning: false, items: [{ workItemId: item.workItemId, ticketId: item.ticketId, status: 'accepted',
        directionVersion: 1, assigned: false, dependencies: [] }] } },
    { generation: 1, fromGeneration: 0, reason: 'CONTEXT_WINDOW', status: 'resumed', checkpointAt: 100,
      switchedAt: 101, fromSessionId: 'logical-router', sessionId: 'first-successor', throughSeq: 18,
      successorSeen: true, progress: { phase: 'route', at: 103, throughSeq: 5 }, saved: { planning: true, items: [] } },
  ] }
  return page
}

test('the Router handoff tab compares saved and current coordination and expands history without more requests', async context => {
  const { act, click, document, requests, findButton, window } = await mountProduct(context, {
    extensions: win => Object.defineProperty(win, 'innerWidth', { value: 1000 }),
    responses: { ...responses(), 'router-observation': request => {
      const data = handoffs(request)
      if (data.selected?.workBriefId === 'review') {
        Object.assign(data.selected.items[0], { status: 'reported', dependencies: [], awaitingUpdate: true })
        data.selected.handoff.entries[0].status = 'unconfirmed'
      }
      return data
    } },
  })
  await settle(act)
  assert.equal(window.innerWidth, 1000)
  await click(router(document))
  await click(brief(document, 'review'))
  const detail = selected(document)
  const reads = requests.length
  const tab = findButton('Automatic handoffs', detail)
  await click(tab)
  assert.equal(tab.getAttribute('aria-pressed'), 'true')
  const [latest, first] = detail.querySelectorAll('[data-router-handoff]')
  assert.equal(latest.open, true)
  assert.equal(first.open, false)
  assert.match(latest.textContent, /Generation 2 → 3.*Coordination unconfirmed.*Output limit reached.*durable coordination receipt is still missing.*Saved through event 22/su)
  assert.match(latest.querySelector('[data-router-coordination="checkpoint"]').textContent, /Goal review.*Direction v1/su)
  assert.doesNotMatch(latest.querySelector('summary').textContent, /logical-router|first-successor|second-successor/u)
  const current = detail.querySelector('[data-router-coordination="current"]')
  assert.match(current.textContent, /Still to coordinate.*Direction v2.*Awaiting Router update to Main/su)
  assert.doesNotMatch(current.textContent, /Arrangements recorded/u)
  assert.equal(current.querySelectorAll('[data-coordination-item]').length, 1)
  await click(first.querySelector('summary'))
  assert.equal(first.open, true)
  assert.match(first.textContent, /Generation 1 → 2.*Recovery confirmed.*First successor progress.*Initial routing.*Work breakdown pending.*Late turns/su)
  await click(first.querySelector('.bt-router-technical summary'))
  assert.match(first.querySelector('pre').textContent, /routerSessionId: logical-router.*sessionId: first-successor/su)
  await click(findButton('Events and subscriptions', detail))
  assert.match(detail.textContent, /Historical generation · 1 · Late turn/u)
  await click(tab)
  assert.equal(requests.length, reads)
  await click(document.querySelector('.bt-router-switch summary'))
  await click(brief(document, 'build'))
  assert.equal(findButton('Automatic handoffs', selected(document)).getAttribute('aria-pressed'), 'true')
  assert.doesNotMatch(selected(document).textContent, /Goal review|ticket-review|assignment-review/u)
  assert.equal(document.querySelector('#main-message, .bt-work-stop, .bt-work-retry'), null)
  await click(findButton('Back to Router'))
  assert.equal(document.activeElement, brief(document, 'build'))
})

test('handoff navigation focuses the requested generation and rejects a mismatched delegation', async context => {
  const { act, click, document, findButton } = await mountProduct(context, { responses: {
    ...responses(), 'router-observation': request => {
      const data = handoffs(request)
      data.items = data.items.map(item => ({ ...item, routerHandoffGeneration: 1 }))
      if (request.workBriefId === 'review') data.selected.handoff.workBriefId = 'export'
      return data
    },
  } })
  await settle(act)
  await click(router(document))
  await click(brief(document, 'build'))
  const target = document.querySelector('[data-router-handoff="1"]')
  assert.equal(target.open, true)
  assert.equal(document.activeElement, target.querySelector('summary'))
  assert.equal(document.querySelector('[data-router-handoff="2"]').open, false)
  await click(findButton('Back to Router'))
  await click(brief(document, 'review'))
  assert.ok(document.querySelector('.bt-router-observation [role="alert"]'))
  assert.equal(document.querySelector('[data-router-handoff]'), null)
})

test('Router locale pairs retain each interpolation and the three role names', () => {
  assert.deepEqual(Object.keys(routerObservationZhTw).sort(), Object.keys(routerObservationZh).sort())
  assert.deepEqual(Object.keys(routerHandoffZhTW).sort(), Object.keys(routerHandoffZh).sort())
  const tokens = value => (value.match(/\{\w+\}|\b(?:Main|Worker|Router)\b/gu) ?? []).sort()
  for (const dictionary of [routerObservationZh, routerObservationZhTw, routerHandoffZh, routerHandoffZhTW]) {
    for (const [key, translation] of Object.entries(dictionary)) {
      assert.ok(translation.trim())
      assert.deepEqual(tokens(translation), tokens(key), key)
    }
  }
})
