import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeMessages, mergeObservationItems, projectRoleCards, projectRouterOverview,
  rebaseRoleDraft } from '../src/client/product-state.js'

test('role cards keep one Router and one Worker per Ticket with the current generation', () => {
  const { active, history } = projectRoleCards({
    observations: [
      { id: 'router-old', role: 'router', workBriefId: 'brief-old', title: 'Older brief', status: 'accepted', createdAt: 10, updatedAt: 10 },
      { id: 'router-new', role: 'router', workBriefId: 'brief-new', title: 'Current brief', status: 'routing', createdAt: 20, updatedAt: 20 },
      { id: 'worker-old', role: 'worker', workBriefId: 'brief-new', workItemId: 'item-1', ticketId: 'ticket-1',
        title: 'Prepare the report', status: 'pending', generation: 'generation-1', sessionId: 'worker-1', current: true,
        createdAt: 21, updatedAt: 21 },
      { id: 'worker-new', role: 'worker', workBriefId: 'brief-new', workItemId: 'item-1', ticketId: 'ticket-1',
        title: 'Prepare the report', status: 'running', generation: 'generation-2', sessionId: 'worker-2', current: true,
        createdAt: 21, updatedAt: 30 },
      { id: 'worker-done', role: 'worker', workBriefId: 'brief-old', workItemId: 'item-2', ticketId: 'ticket-2',
        title: 'Finished work', status: 'success', generation: 'generation-3', sessionId: 'worker-3', current: true,
        createdAt: 11, updatedAt: 40 },
    ],
    workerMembers: [{ sessionId: 'worker-2', state: 'running', item: { ticketId: 'ticket-1', goal: 'Prepare the report' } }],
  })
  assert.deepEqual(active.map(card => card.id), ['router', 'worker:ticket-1'])
  assert.equal(active[0].status, 'routing')
  assert.equal(active[0].title, 'Current brief')
  assert.equal(active[1].observation.id, 'worker-new')
  assert.equal(active[1].observation.generation, 'generation-2')
  assert.deepEqual(history.map(card => card.id), ['worker:ticket-2'])
})

test('Router overview groups WorkBriefs and keeps each routing record scoped', () => {
  const overview = projectRouterOverview({
    observations: [
      { id: 'router-current', role: 'router', workBriefId: 'brief-current', title: 'Current brief',
        status: 'routing', summary: 'Router is planning the current brief.', nextStep: 'Wait for the plan.',
        createdAt: 20, updatedAt: 25 },
      { id: 'router-old', role: 'router', workBriefId: 'brief-old', title: 'Older brief',
        status: 'accepted', summary: 'Router accepted the older brief.', nextStep: 'Review the Workers.',
        createdAt: 10, updatedAt: 12 },
    ],
    works: [
      { brief: { id: 'brief-current', goal: 'Current brief', createdAt: 20 },
        receipt: { status: 'routing' }, status: 'routing' },
      { brief: { id: 'brief-old', goal: 'Older brief', createdAt: 10 },
        receipt: { status: 'accepted', ticketId: 'ticket-old' }, status: 'success',
        outcome: { summary: 'The older brief completed.', nextStep: 'Read the result.', updatedAt: 30 } },
      { brief: { id: 'brief-fallback', goal: 'Fallback brief', createdAt: 5 },
        receipt: { status: 'rejected' }, status: 'failed', update: { updatedAt: 8 } },
    ],
  })

  assert.deepEqual(overview.items.map(item => item.workBriefId),
    ['brief-current', 'brief-old', 'brief-fallback'])
  assert.equal(overview.status, 'routing')
  assert.equal(overview.routingCount, 1)
  assert.equal(overview.acceptedCount, 1)
  assert.equal(overview.total, 3)
  assert.equal(overview.items[0].observation.id, 'router-current')
  assert.equal(overview.items[1].observation.id, 'router-old')
  assert.equal(overview.items[1].summary, 'Router accepted the older brief.')
  assert.equal(overview.items[2].observation, null)
  assert.equal(overview.items[2].status, 'rejected')
})

test('Router overview aggregates multiple Work items under one WorkBrief', () => {
  const overview = projectRouterOverview({ works: [
    { brief: { id: 'brief-multi', goal: 'Multi-item brief', createdAt: 5 },
      receipt: { status: 'routing', createdAt: 5, nextStep: 'Wait for the plan.' },
      status: 'running', update: { createdAt: 6, summary: 'The first item is waiting.' } },
    { brief: { id: 'brief-multi', goal: 'Multi-item brief', createdAt: 5 },
      receipt: { status: 'accepted', createdAt: 7, nextStep: 'Review the assigned Worker.' },
      status: 'success', outcome: { summary: 'The second item completed.', updatedAt: 30 } },
  ] })

  assert.equal(overview.total, 1)
  assert.equal(overview.items[0].status, 'routing')
  assert.equal(overview.items[0].summary, 'The second item completed.')
  assert.equal(overview.items[0].nextStep, 'Review the assigned Worker.')
  assert.equal(overview.items[0].updatedAt, 30)
})

test('the Router card surfaces routing Work outside the latest observation page', () => {
  const { active } = projectRoleCards({
    observations: [{ id: 'router-accepted', role: 'router', workBriefId: 'brief-accepted', title: 'Accepted brief',
      status: 'accepted', createdAt: 20, updatedAt: 20 }],
    works: [{ brief: { id: 'brief-routing', goal: 'Still routing', createdAt: 5 },
      receipt: { status: 'routing', createdAt: 5, nextStep: 'Wait for the plan.' }, status: 'routing' }],
  })

  assert.equal(active[0].role, 'router')
  assert.equal(active[0].status, 'routing')
  assert.equal(active[0].title, 'Still routing')
})

test('an active Worker assignment still has a card before its observation page arrives', () => {
  const { active, history } = projectRoleCards({
    workerMembers: [{ sessionId: 'worker-live', state: 'running',
      item: { id: 'item-live', ticketId: 'ticket-live', goal: 'Live work' } }],
  })
  assert.deepEqual(active.map(card => [card.id, card.title, card.status, card.observation]),
    [['worker:ticket-live', 'Live work', 'running', null]])
  assert.deepEqual(history, [])
})

test('a waiting Worker outside the current observation page still has a card', () => {
  const { active } = projectRoleCards({ works: [{
    brief: { goal: 'Waiting work', createdAt: 5 },
    control: { ticketId: 'ticket-waiting', attention: { status: 'waiting' },
      assignment: { state: 'ended' } },
  }] })
  const worker = active.find(card => card.id === 'worker:ticket-waiting')
  assert.deepEqual([worker.title, worker.status], ['Waiting work', 'waiting'])
})

test('Worker history is bounded and keeps the most recently ended Ticket first', () => {
  const observations = Array.from({ length: 25 }, (_, index) => ({
    id: `worker-${index}`, role: 'worker', workBriefId: `brief-${index}`, ticketId: `ticket-${index}`,
    title: `Work ${index}`, status: 'success', current: true, createdAt: index, updatedAt: 100 + index,
  })).reverse()
  const { active, history } = projectRoleCards({ observations })
  assert.deepEqual(active, [])
  assert.deepEqual(history.map(card => card.id), Array.from({ length: 20 }, (_, index) => `worker:ticket-${24 - index}`))
})

test('failed and stopped Workers stay in history', () => {
  const { active, history } = projectRoleCards({ observations: [
    { id: 'failed', role: 'worker', workBriefId: 'brief-failed', ticketId: 'ticket-failed', title: 'Failed',
      status: 'failed', createdAt: 1, updatedAt: 30 },
    { id: 'stopped', role: 'worker', workBriefId: 'brief-stopped', ticketId: 'ticket-stopped', title: 'Stopped',
      status: 'stopped', createdAt: 2, updatedAt: 20 },
  ] })
  assert.deepEqual(active, [])
  assert.deepEqual(history.map(card => [card.id, card.status]),
    [['worker:ticket-failed', 'failed'], ['worker:ticket-stopped', 'stopped']])
})

test('ended Work facts restore a Worker history card outside the observation page', () => {
  const { history } = projectRoleCards({ works: [{
    brief: { goal: 'Expired work', createdAt: 5 },
    receipt: { ticketId: 'ticket-expired', status: 'accepted' },
    status: 'failed',
    update: { updatedAt: 50, status: 'failed' },
  }] })
  assert.deepEqual(history.map(card => [card.id, card.title, card.status, card.observation]),
    [['worker:ticket-expired', 'Expired work', 'failed', null]])
})

test('history ordering uses the recorded end time when it is available', () => {
  const work = (ticketId, goal, updatedAt) => ({
    brief: { goal, createdAt: 1 },
    receipt: { ticketId, status: 'accepted' },
    status: 'success',
    outcome: { updatedAt, status: 'success' },
  })
  const observation = (ticketId, title, updatedAt) => ({
    id: ticketId, role: 'worker', workBriefId: `brief-${ticketId}`, ticketId, title,
    status: 'success', createdAt: 1, updatedAt,
  })
  const { history } = projectRoleCards({
    observations: [observation('ticket-b', 'B', 200), observation('ticket-a', 'A', 100)],
    works: [work('ticket-b', 'B', 250), work('ticket-a', 'A', 300)],
  })
  assert.deepEqual(history.map(card => card.id), ['worker:ticket-a', 'worker:ticket-b'])
})

test('active Worker cards keep their first-seen order across refreshes', () => {
  const base = { role: 'worker', status: 'running', current: true }
  const first = { ...base, id: 'worker-b', workBriefId: 'brief-b', ticketId: 'ticket-b', title: 'B', createdAt: 20, updatedAt: 20 }
  const second = { ...base, id: 'worker-a', workBriefId: 'brief-a', ticketId: 'ticket-a', title: 'A', createdAt: 10, updatedAt: 10 }
  const { active } = projectRoleCards({ observations: [first, second] })
  assert.deepEqual(active.map(card => card.id), ['worker:ticket-a', 'worker:ticket-b'])
  const refreshed = { ...first, status: 'waiting', updatedAt: 200 }
  assert.deepEqual(projectRoleCards({ observations: [refreshed, second] }).active.map(card => card.id),
    ['worker:ticket-a', 'worker:ticket-b'])
})

test('observation polling merges a new first page without discarding older loaded pages', () => {
  const older = Array.from({ length: 31 }, (_, index) => ({
    id: `worker-${String(index).padStart(2, '0')}`,
    role: 'worker',
    createdAt: 1_000 - index,
  }))
  const refreshed = [
    { id: 'worker-new', role: 'worker', createdAt: 1_001 },
    { ...older[0], status: 'success' },
  ]
  const merged = mergeObservationItems(older, refreshed)
  assert.equal(merged.length, 32)
  assert.equal(merged[0].id, 'worker-new')
  assert.equal(merged.find(item => item.id === older[0].id).status, 'success')
  assert.equal(merged.at(-1).id, 'worker-30')
})

test('Main history merging keeps loaded older pages in sequence order and updates existing facts', () => {
  const existing = [
    { id: 'old', sequence: 1, status: 'completed' },
    { id: 'middle', sequence: 2, status: 'running' },
  ]
  const latest = [
    { id: 'middle', sequence: 2, status: 'completed' },
    { id: 'new', sequence: 3, status: 'completed' },
  ]
  assert.deepEqual(mergeMessages(existing, latest), [
    { id: 'old', sequence: 1, status: 'completed' },
    { id: 'middle', sequence: 2, status: 'completed' },
    { id: 'new', sequence: 3, status: 'completed' },
  ])
})

test('a revision conflict rebases only locally changed role fields over the newer settings', () => {
  const profile = (provider, model, instructions) => ({ name: 'Role', model: { provider, model }, instructions, skills: [] })
  const base = { main: profile('p', 'one', 'Base main.'), router: profile('p', 'router', '{{goal}} Base router.'), worker: profile('p', 'worker', '{{goal}} {{constraints}} Base worker.') }
  const draft = structuredClone(base)
  draft.worker.instructions = '{{goal}} {{constraints}} My draft.'
  const latest = structuredClone(base)
  latest.worker.instructions = '{{goal}} {{constraints}} Newer worker.'
  latest.router.model = { provider: 'q', model: 'router-next' }
  const merged = rebaseRoleDraft(base, draft, latest)
  assert.equal(merged.worker.instructions, '{{goal}} {{constraints}} My draft.')
  assert.deepEqual(merged.router.model, { provider: 'q', model: 'router-next' })
  assert.equal(draft.worker.instructions, '{{goal}} {{constraints}} My draft.', 'rebase leaves the saved draft intact')
})

test('changing only the source keeps a newer effort selected for the same model', () => {
  const model = { provider: 'local', model: 'chat', effort: 'low' }
  const base = { main: { model }, worker: { modelSource: 'main', model } }
  const draft = { ...base, worker: { modelSource: 'custom', model } }
  const latest = { ...base, worker: { modelSource: 'main', model: { ...model, effort: 'high' } } }
  assert.deepEqual(rebaseRoleDraft(base, draft, latest).worker, { modelSource: 'custom', model: latest.worker.model })
})

test('an edit made while a save is pending survives the saved server response', () => {
  const profile = (model, instructions) => ({ name: 'Role', model: { provider: 'mock', model }, instructions, skills: [] })
  const submitted = { main: profile('main', 'Main'), router: profile('router', '{{goal}} Router'), worker: profile('worker', '{{goal}} {{constraints}} Worker') }
  const editedWhileSaving = structuredClone(submitted)
  editedWhileSaving.main.instructions = 'Edited after Save was pressed.'
  const saved = structuredClone(submitted)
  saved.worker.instructions = '{{goal}} {{constraints}} Saved newer Worker.'
  const next = rebaseRoleDraft(submitted, editedWhileSaving, saved)
  assert.equal(next.main.instructions, 'Edited after Save was pressed.')
  assert.equal(next.worker.instructions, '{{goal}} {{constraints}} Saved newer Worker.')
})

test('rebasing a model selection keeps its provider and model together', () => {
  const base = { main: { model: { provider: 'local', model: 'old' }, instructions: 'Original' } }
  const draft = { main: { model: { provider: 'local', model: 'chosen' }, instructions: 'Original' } }
  const latest = { main: { model: { provider: 'remote', model: 'latest', effort: 'high' }, instructions: 'Newer instructions' } }
  assert.deepEqual(rebaseRoleDraft(base, draft, latest), {
    main: { model: { provider: 'local', model: 'chosen' }, instructions: 'Newer instructions' },
  })
})
