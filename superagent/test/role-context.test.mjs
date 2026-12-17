import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Use the current sources even when a parallel integration build has not run yet.
const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { ContextObservations, contextObservationFields, remainingContextIn } from './context-observations.ts'
  export { planContextWindow } from './context-window.ts'
  export { roleNavigation } from './role-navigation.ts'
  export { WorkObservations } from './work-observations.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?role-context', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { ContextObservations, contextObservationFields, remainingContextIn, planContextWindow,
  roleNavigation, WorkObservations } = await import(entry).finally(() => loader.deregister())

const instanceId = 'fixture'
const request = { instanceId, conversationId: 'main' }
const binding = { ...request, mainId: 'owner', mainSessionId: 'main-current', generation: 0, routerSessionId: 'router' }
const main = { role: 'main', sessionId: binding.mainSessionId, generation: 0 }
const router = { role: 'router', sessionId: 'router-session', generation: 2 }
const noRuntime = new Proxy({}, { get() { assert.fail('Reading context must not open a Session or run inference') } })

function fixture() {
  const tables = {
    'main-state': { main: binding, 'main-conversation:other:main': { ...binding, mainId: 'other', conversationId: 'other', mainSessionId: 'other-session' } },
    'work-router-state': { router: { routerSessionId: 'router', sessionId: router.sessionId, generation: router.generation } },
    'work-brief': { brief: { id: 'brief', instanceId, mainId: binding.mainId, routerSessionId: 'router', goal: 'Verify report', createdAt: 1 } },
  }
  const scans = []
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(tables[kind]?.[id]) },
    async insert(kind, id, value) {
      tables[kind] ??= {}
      assert.equal(tables[kind][id], undefined)
      tables[kind][id] = structuredClone(value)
    },
    async scan(kind, { after = '', limit }) {
      scans.push({ kind, limit })
      const keys = Object.keys(tables[kind] ?? {}).filter(key => key > after).sort()
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(tables[kind][id]) }))
      return { items, ...(keys.length > limit ? { cursor: items.at(-1).id } : {}) }
    },
  }
  const storage = { transaction(id, run) { assert.equal(id, instanceId); return run(tx) } }
  const log = new ContextObservations(storage, instanceId)
  const view = new WorkObservations(storage, instanceId, noRuntime, noRuntime)
  const record = (scope, startSeq, windowTokens, usage, extra = {}) => log.record({
    scope, startSeq, endSeq: startSeq + 2, observedAt: startSeq * 100, provider: 'mock', model: `model-${windowTokens}`,
    plan: windowTokens ? planContextWindow({ role: scope.role, windowTokens, nextInputTokens: 720 }) : undefined,
    events: [{ type: 'assistant/message', seq: startSeq, data: { usage: { inputTokens: 400, outputTokens: 15 } } },
      { type: 'assistant/message', seq: startSeq + 1, data: { usage } }], ...extra,
  })
  const navigation = async () => (await roleNavigation(tx, binding, trigger => !trigger.hidden)).navigation
  return { tx, tables, scans, record, navigation, view }
}

async function worker(tx, index, hidden = false) {
  const ticketId = `ticket-${index}`
  const workItemId = `item-${index}`
  const workBriefId = `brief-${index}`
  const link = { workBriefId, workItemId, ticketId }
  const assignment = { id: `assignment-${index}`, ticketId, sessionId: `worker-${index}`, generation: 'current',
    sessionStartSeq: 10, state: 'running', createdAt: 2 }
  await tx.insert('work-brief', workBriefId, { id: workBriefId, instanceId, mainId: binding.mainId, goal: 'Review', createdAt: 1 })
  await tx.insert('work-item', workItemId, { id: workItemId, workBriefId, goal: `Check ${index}`, position: 0 })
  await tx.insert('work-split', workBriefId, { itemIds: [workItemId] })
  await tx.insert('work-receipt', workItemId, { ...link, status: 'accepted' })
  await tx.insert('work-ticket', ticketId, link)
  await tx.insert('work-item-ticket', workItemId, link)
  await tx.insert('ticket', ticketId, { id: ticketId, instanceId, triggerId: ticketId, state: 'open', directionVersion: 1 })
  await tx.insert('trigger', ticketId, { id: ticketId, instanceId, hidden })
  await tx.insert('assignment', ticketId, assignment)
  await tx.insert('assignment-history', `${JSON.stringify(['assignment-history', ticketId])}:${assignment.id}`, assignment)
  return { role: 'worker', sessionId: assignment.sessionId, generation: assignment.generation, ticketId }
}

test('the last trusted request carries its own window, cache, output, model and exact address across refreshes', async () => {
  const { record, navigation, view, tables } = fixture()
  await record(main, 10, 2000)
  await record(main, 20, 1000, { inputTokens: 500, cacheReadTokens: 100, cacheWriteTokens: 40, outputTokens: 60, totalTokens: 700 },
    { tools: ['read_file'], active: [{ name: 'private-skill', kind: 'skill' }] })
  await record(main, 20, 4000, { totalTokens: 1 })
  await record(main, 30, undefined)
  await record({ ...main, generation: 1 }, 40, 8000, { totalTokens: 1 })
  await record(main, 50, 4000, undefined, { phase: 'delivery', workBriefId: 'unowned' })
  const snapshot = structuredClone(tables)
  const { remaining } = await navigation()
  assert.equal(remaining.kind, 'actual')
  assert.equal(remaining.tokens, 300)
  assert.equal(remaining.model, 'model-1000')
  assert.equal(remaining.windowTokens, 1000)
  assert.equal(remaining.previousWindowTokens, 2000)
  assert.equal(remaining.reserveTokens, 150)
  assert.deepEqual(remaining.input, { kind: 'actual', tokens: 640 })
  assert.deepEqual(remaining.output, { kind: 'actual', tokens: 60 })
  assert.equal(remaining.observedAt, 2000)
  assert.equal(remaining.generation, '0')
  assert.doesNotMatch(JSON.stringify(remaining), /private-skill|read_file|scope|origins|evidence/u)
  const exact = { ...request, generation: '0', turnId: remaining.turnId }
  assert.ok(contextObservationFields['observe-context'].includes('turnId'))
  const page = await view.context(exact)
  assert.equal(page.items.length, 1)
  assert.equal(page.items[0].startSeq, 20)
  assert.equal(page.items[0].remaining.tokens, remaining.tokens)
  assert.equal(page.cursor, undefined)
  await assert.rejects(view.context({ ...exact, after: 'forged' }), { code: 'INVALID_INPUT' })
  await assert.rejects(view.context({ ...exact, turnId: 'other' }), { code: 'INVALID_INPUT' })
  await assert.rejects(view.context({ ...exact, conversationId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.deepEqual(tables, snapshot)
})

test('unknown, estimated, partially reported, exhausted and overfull windows have distinct readings', async () => {
  const { record, navigation } = fixture()
  assert.equal((await navigation()).remaining.kind, 'unavailable')
  await record(main, 0, undefined, { totalTokens: 300 })
  assert.equal((await navigation()).remaining.kind, 'unavailable')
  await record(main, 5, 2000)
  const estimate = (await navigation()).remaining
  assert.deepEqual(estimate.input, { kind: 'estimated', tokens: 720 })
  assert.equal(estimate.output.kind, 'unavailable')
  assert.equal(estimate.kind, 'estimated')
  assert.equal(estimate.tokens, 980)
  await record(main, 10, 2000, { inputTokens: 200, cacheReadTokens: 50 })
  assert.equal((await navigation()).remaining.tokens, 1450)
  await record(main, 15, 2000, { outputTokens: 50 })
  assert.equal((await navigation()).remaining.tokens, 1230)
  await record(main, 20, 2000, { inputTokens: 1900, outputTokens: 100 })
  const zero = (await navigation()).remaining
  assert.equal(zero.kind, 'actual')
  assert.equal(zero.tokens, 0)
  await record(main, 25, 2000, { totalTokens: 2200 })
  assert.equal((await navigation()).remaining.tokens, 0)
})

test('shared Router ranges select one owned brief and recover an older notice without a brief on the observation', async () => {
  const { record, navigation, tx, view, tables } = fixture()
  const owner = tables['work-brief'].brief
  await tx.insert('work-brief', 'foreign', { ...owner, id: 'foreign', mainId: 'other' })
  async function route(startSeq, workBriefId, status = 'completed', legacy = false) {
    const id = `${JSON.stringify(['work-router-turn', workBriefId])}:${startSeq}`
    await tx.insert('work-router-turn', id, { id, workBriefId, sessionId: router.sessionId, generation: router.generation,
      routerSessionId: 'router', startSeq, endSeq: startSeq + 2, createdAt: startSeq, updatedAt: startSeq + 1, status })
    await record(router, startSeq, 4000, { totalTokens: 400 + startSeq }, legacy ? {} : { workBriefId })
  }
  await route(10, 'brief')
  assert.equal((await navigation()).routerRemaining.tokens, 3590)
  await route(20, 'brief', 'completed', true)
  await route(30, 'foreign')
  await route(40, 'brief', 'pending')
  const { routerRemaining } = await navigation()
  assert.equal(routerRemaining.workBriefId, 'brief')
  assert.equal(routerRemaining.tokens, 3580)
  assert.equal(routerRemaining.generation, '2')
  const address = { ...request, generation: '2', observationId: routerRemaining.observationId, turnId: routerRemaining.turnId }
  assert.equal((await view.context(address)).items[0].startSeq, 20)
  await assert.rejects(view.context({ ...address, conversationId: 'other' }), { code: 'NOT_FOUND' })
  owner.routerSessionId = 'replaced'
  assert.equal((await navigation()).routerRemaining.kind, 'unavailable')
  await assert.rejects(view.context(address), { code: 'NOT_FOUND' })
})

test('a late Worker generation or another ticket on the same Session cannot replace a reading or reveal another turn', async () => {
  const { record, navigation, tx, view, tables } = fixture()
  const scope = await worker(tx, 7)
  const old = { ...scope, generation: 'old' }
  const last = { ...tables.assignment[scope.ticketId], id: 'old-assignment', generation: old.generation,
    sessionStartSeq: 0, sessionEndSeq: 9, createdAt: 1, state: 'ended' }
  await tx.insert('assignment-history', `${JSON.stringify(['assignment-history', scope.ticketId])}:old`, last)
  await record(scope, 10, 32000, { totalTokens: 800 })
  await record(old, 2, 8000, { totalTokens: 1500 }, { observedAt: 99999 })
  await record(old, 20, 8000, { totalTokens: 50 })
  await record({ ...scope, ticketId: 'foreign' }, 30, 16000, { totalTokens: 5 })
  const [row] = (await navigation()).active
  assert.equal(row.remaining.tokens, 31200)
  assert.equal(row.remaining.previousWindowTokens, undefined)
  const address = { ...request, observationId: row.observationId, generation: row.generation, turnId: row.remaining.turnId }
  assert.equal((await view.context(address)).items[0].current, true)
  await assert.rejects(view.context({ ...address, generation: old.generation }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const history = await view.context({ ...request, observationId: row.observationId, generation: old.generation })
  assert.deepEqual(history.items.map(turn => [turn.startSeq, turn.current]), [[2, false]])
  const bounded = await remainingContextIn(tx, { role: 'worker', mainId: binding.mainId, ticketId: scope.ticketId,
    ranges: [{ ...scope, current: true, startSeq: 11, endSeq: 19 }] })
  assert.equal(bounded.kind, 'unavailable')
  tables['work-receipt'][row.workItemId].status = 'revoked'
  await assert.rejects(view.context(address), { code: 'NOT_FOUND' })
  assert.equal((await navigation()).active.length, 0)
})

test('50 visible Workers use compact summaries and a single selected turn has a point lookup', async () => {
  const { tx, record, navigation, view, scans } = fixture()
  for (let index = 0; index <= 50; index++) {
    const scope = await worker(tx, index, index === 50)
    await record(scope, 10, 4000, { totalTokens: index }, { tools: ['read_file'] })
  }
  const { active } = await navigation()
  assert.equal(active.length, 50)
  assert.equal(active.some(row => row.ticketId === 'ticket-50'), false)
  for (const row of active) {
    assert.equal(row.remaining.tokens, 4000 - Number(row.ticketId.slice(7)))
    assert.equal(row.remaining.tools, undefined)
  }
  const summaries = scans.filter(scan => scan.kind === 'context-observation')
  assert.equal(summaries.length, 52)
  assert.ok(summaries.every(scan => scan.limit <= 2))
  scans.length = 0
  const selected = active[27]
  const page = await view.context({ ...request, observationId: selected.observationId, generation: selected.generation,
    turnId: selected.remaining.turnId }, {})
  assert.deepEqual(page.items[0].tools, ['read_file'])
  assert.equal(scans.some(scan => scan.kind === 'context-observation'), false)
})
