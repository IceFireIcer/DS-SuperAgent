import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeMessages, mergeObservationItems, projectRoleCards, rebaseRoleDraft } from '../src/client/product-state.js'

test('role cards keep one Router and one Worker per Ticket with the current generation', () => {
  const cards = projectRoleCards({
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
  assert.deepEqual(cards.map(card => card.id), ['router', 'worker:ticket-1'])
  assert.equal(cards[0].status, 'routing')
  assert.equal(cards[0].title, 'Current brief')
  assert.equal(cards[1].observation.id, 'worker-new')
  assert.equal(cards[1].observation.generation, 'generation-2')
})

test('an active Worker assignment still has a card before its observation page arrives', () => {
  const cards = projectRoleCards({
    workerMembers: [{ sessionId: 'worker-live', state: 'running',
      item: { id: 'item-live', ticketId: 'ticket-live', goal: 'Live work' } }],
  })
  assert.deepEqual(cards.map(card => [card.id, card.title, card.status, card.observation]),
    [['worker:ticket-live', 'Live work', 'running', null]])
})

test('a waiting Worker outside the current observation page still has a card', () => {
  const cards = projectRoleCards({ works: [{
    brief: { goal: 'Waiting work', createdAt: 5 },
    control: { ticketId: 'ticket-waiting', attention: { status: 'waiting' },
      assignment: { state: 'ended' } },
  }] })
  const worker = cards.find(card => card.id === 'worker:ticket-waiting')
  assert.deepEqual([worker.title, worker.status], ['Waiting work', 'waiting'])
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
