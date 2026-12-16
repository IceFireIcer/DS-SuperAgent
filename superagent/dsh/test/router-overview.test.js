import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'

test('role conversation scopes the viewer to the selected Router brief or retained Worker generation', async t => {
  const router = { id: 'route', role: 'router', workBriefId: 'brief', title: 'Prepare summary', status: 'routing',
    sessionId: 'physical-router', current: true, createdAt: 1, updatedAt: 2 }
  const worker = { ...router, id: 'worker', role: 'worker', workItemId: 'item', ticketId: 'ticket',
    status: 'running', generation: 'current', sessionId: 'physical-worker' }
  const generations = ['current', 'earlier'].map(generation => ({ assignmentId: `a-${generation}`, generation, current: generation === 'current' }))
  const { act, document, click, findButton, requests } = await mountProduct(t, { responses: {
    'observe-list': () => ({ items: [router, worker] }),
    'observe-read': payload => ({ ...(payload.observationId === router.id ? router : { ...worker, generation: payload.generation,
      current: payload.generation === 'current', generations }), historyStatus: 'available', events: [], facts: [], hasMore: false }),
    'observe-context': payload => ({ role: payload.observationId === router.id ? 'router' : 'worker', items: [] }),
  } })
  const settle = () => act(async () => { await delay(60) })
  await settle()
  for (const role of ['router', 'worker']) {
    await click(document.querySelector(`[data-role-card="${role}"]`))
    await settle()
    if (role === 'worker') {
      await click([...document.querySelectorAll('.bt-observation-generation')].find(node => node.textContent === 'earlier'))
      await settle()
    }
    const trigger = document.querySelector(`.bt-role-conversation [data-context-role="${role}"]`)
    await click(trigger)
    const payload = requests.findLast(item => item.endpoint === 'observe-context').payload
    assert.equal(payload.observationId, role === 'router' ? router.id : worker.id)
    assert.equal(payload.generation, role === 'router' ? undefined : 'earlier')
    assert.equal(payload.conversationId, 'main')
    assert.equal(payload.sessionId, undefined)
    const dialog = document.querySelector('.bt-context-dialog')
    await click(findButton('Close', dialog))
    assert.ok(document.querySelector(`.bt-role-conversation [data-context-role="${role}"]`))
  }
  assert.equal(requests.some(item => ['send', 'work-answer', 'work-handoff', 'work-resume'].includes(item.endpoint)), false)
})
