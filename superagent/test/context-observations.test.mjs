import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ContextEvidence } from '../dist/context-evidence.js'
import { ContextObservations } from '../dist/context-observations.js'
import { planContextWindow } from '../dist/context-window.js'
import { ProductMemory } from '../dist/product-memory.js'
import { SqliteStorage } from '../dist/storage.js'
import { WorkObservations } from '../dist/work-observations.js'

const instanceId = 'observer-fixture'
const request = { instanceId, conversationId: 'main' }
const scope = { role: 'main', sessionId: 'main-live', generation: 1 }
const turn = { scope, startSeq: 10, endSeq: 15, observedAt: 1234, events: [] }
const noRuntime = new Proxy({}, { get() { assert.fail('Context observation must not open a native Session or invoke the runtime') } })

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'context-observation-'))
  const storage = await SqliteStorage.open(join(directory, 'fixture.sqlite'))
  t.after(async () => { await storage.close(); await rm(directory, { recursive: true, force: true }) })
  await storage.transaction(instanceId, async tx => {
    for (const [conversationId, mainSessionId, generation] of [['main', 'main-live', 1], ['other', 'main-other', 0]]) {
      const key = conversationId === 'main' ? 'main' : `main-conversation:${conversationId}:main`
      const mainId = `owner-${conversationId}`
      await tx.insert('main-state', key, { instanceId, conversationId, mainId, mainSessionId, generation, routerSessionId: `router-${conversationId}` })
      await tx.insert('main-session-link', mainSessionId, { mainId, conversationId, sessionId: mainSessionId, createdAt: 100 })
    }
    await tx.insert('main-session-link', 'main-old', { mainId: 'owner-main', conversationId: 'main', sessionId: 'main-old',
      readableThroughSeq: 20, createdAt: 10 })
  })
  return { storage, log: new ContextObservations(storage, instanceId),
    view: new WorkObservations(storage, instanceId, noRuntime, noRuntime) }
}

test('a retained turn measures the last provider request, distinguishes estimates and records only projected origins', async t => {
  const { storage, log, view } = await fixture(t)
  const memory = new ProductMemory(storage, instanceId)
  const own = await memory.save({ commandId: 'own', scope: { kind: 'main' }, text: 'Internal text' })
  const other = await memory.save({ commandId: 'other', scope: { kind: 'main', conversationId: 'other' }, text: 'Other private text' })
  const plan = planContextWindow({ role: 'main', windowTokens: 1000, nextInputTokens: 712 })
  await log.record({ ...turn, plan, estimates: { history: 320, task: 30, memory: 22 }, provider: 'mock', model: 'chat',
    active: [{ kind: 'skill', name: 'review', uses: 1, tokens: 10, instructions: 'Private prompt' },
      { kind: 'mcp', name: 'lookup', uses: 2, handle: 'Opaque handle' }],
    tools: ['read_memory', 'read_file', 'mcp_call'],
    recall: [own, other].map(({ id }) => JSON.stringify({ tool: 'read_memory', scope: 'main', id, summary: 'Never save this preview' })),
    events: [{ seq: 10, type: 'assistant/message', data: { usage: { inputTokens: 500, outputTokens: 40 } } },
      { seq: 11, type: 'tool/call', data: { name: 'read_file', arguments: { path: 'Hidden argument' } } },
      { seq: 12, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'Private result' }] } } },
      { seq: 14, type: 'assistant/message', data: { usage: { inputTokens: 640, cacheReadTokens: 100, outputTokens: 20 } } },
      { seq: 18, type: 'assistant/message', data: { usage: { inputTokens: 999 } } }],
  })
  await log.record({ ...turn, provider: 'replay' })
  const snapshot = () => storage.transaction(instanceId, tx => tx.list('context-observation', 10))
  const saved = await snapshot()
  assert.equal(saved.length, 1)
  assert.doesNotMatch(JSON.stringify(saved), /Internal text|Private|Opaque handle|Never save|Hidden argument/u)
  const access = { currentCapabilities: [{ kind: 'skill', name: 'new-skill' }] }
  const page = await view.context(request, access)
  const [item] = page.items
  assert.equal(item.provider, 'mock')
  assert.equal(item.windowTokens, 1000)
  assert.equal(item.reserveTokens, plan.outputTokens)
  assert.deepEqual(item.input, { kind: 'actual', tokens: 740 })
  assert.deepEqual(item.output, { kind: 'actual', tokens: 20 })
  assert.deepEqual(item.remaining, { kind: 'actual', tokens: 240 })
  assert.deepEqual(item.estimates, { history: 320, task: 30, memory: 22 })
  assert.equal(item.pressure, 'externalize')
  assert.equal(item.usage.calls, 2)
  assert.equal(item.usage.totalTokens, 1300)
  assert.deepEqual(item.usage.budgets, plan.budgets)
  assert.deepEqual(item.called, ['read_file'])
  assert.deepEqual(item.loaded.map(entry => entry.name), ['review', 'lookup'])
  assert.deepEqual(page.currentCapabilities, access.currentCapabilities)
  assert.equal(item.origins[0].id, own.id)
  assert.equal(JSON.stringify(page).includes(other.id), false)
  assert.deepEqual(await snapshot(), saved)
  await memory.forget({ commandId: 'remove', id: own.id, expectedRevision: own.revision })
  assert.equal(JSON.stringify(await view.context(request, access)).includes(own.id), false)
  for (const mode of [{ readOnly: true }, { remote: true }]) {
    const limited = await view.context(request, { ...access, ...mode })
    assert.doesNotMatch(JSON.stringify(limited), /review|new-skill|lookup|read_file|Internal text/u)
    assert.equal(limited.items[0].input.tokens, 740)
    assert.equal(Object.hasOwn(limited.items[0], 'usage'), false)
  }
})

test('Main cursor follows historical handoffs across reconnect and rejects another conversation, forged fields and out-of-range turns', async t => {
  const { storage, log, view } = await fixture(t)
  const old = { ...scope, sessionId: 'main-old', generation: 0 }
  await log.record({ ...turn, scope: old, compacted: true, checkpointId: 'checkpoint-one', forkedSessionId: scope.sessionId,
    plan: planContextWindow({ role: 'main', windowTokens: 2000, nextInputTokens: 720 }) })
  await log.record({ ...turn, scope: old, startSeq: 21, endSeq: 22, model: 'beyond-handoff' })
  await log.record({ ...turn, scope: { ...old, sessionId: 'main-other' }, model: 'other-conversation' })
  await log.record(turn)
  const first = await view.context({ ...request, limit: 1 })
  assert.equal(first.items[0].input.kind, 'unavailable')
  assert.equal(first.items[0].current, true)
  assert.ok(first.cursor)
  await log.record({ ...turn, startSeq: 18, endSeq: 19 })
  const reopened = await storage.reconnect()
  try {
    const reader = new WorkObservations(reopened, instanceId, noRuntime, noRuntime)
    const next = await reader.context({ ...request, after: first.cursor })
    assert.equal(next.items.length, 1)
    assert.equal(next.items[0].generation, '0')
    assert.equal(next.items[0].current, false)
    assert.equal(next.items[0].checkpoint, true)
    assert.equal(next.items[0].compacted, true)
    assert.equal(next.items[0].handoff.generation, '1')
    assert.deepEqual(next.items[0].input, { kind: 'estimated', tokens: 720 })
    assert.equal(next.items[0].output.kind, 'unavailable')
    assert.equal(next.cursor, undefined)
  } finally { await reopened.close() }
  await assert.rejects(view.context({ ...request, conversationId: 'other', after: first.cursor }), { code: 'INVALID_INPUT' })
  await assert.rejects(view.context({ ...request, instanceId: 'foreign' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(view.context({ ...request, readOnly: false }), { code: 'INVALID_INPUT' })
  await assert.rejects(view.context({ ...request, limit: 101 }), { code: 'INVALID_INPUT' })
  await assert.rejects(view.context({ ...request, conversationId: 'missing' }))
  assert.equal(await storage.transaction(instanceId, tx => tx.get('main-state', 'main-conversation:missing:main')), undefined)
})

test('Main delivery turns follow the logical owner and recheck the brief for cursors and evidence', async t => {
  const { storage, log, view } = await fixture(t)
  const brief = { id: 'my-brief', instanceId, mainId: 'owner-main', mainSessionId: 'main-old', routerSessionId: 'router-main' }
  await storage.transaction(instanceId, async tx => {
    await tx.insert('work-brief', brief.id, brief)
    await tx.insert('work-brief', 'foreign', { ...brief, id: 'foreign', mainId: 'owner-other' })
  })
  const source = 'read_file'
  const ref = await new ContextEvidence(storage, instanceId).bind(scope, () => true).store('Delivered evidence', source)
  await log.record(turn)
  await log.record({ ...turn, startSeq: 16, endSeq: 20, phase: 'delivery', workBriefId: brief.id, evidence: [{ ...ref, source }] })
  await log.record({ ...turn, startSeq: 21, endSeq: 23, phase: 'delivery', workBriefId: 'foreign' })
  await log.record({ ...turn, startSeq: 24, endSeq: 26, phase: 'delivery', workBriefId: 'missing' })
  const access = { authorizeEvidence: () => true }
  const page = await view.context({ ...request, limit: 1 }, access)
  const [delivery] = page.items
  assert.equal(delivery.phase, 'delivery')
  assert.equal(delivery.startSeq, 16)
  assert.ok(page.cursor)
  assert.deepEqual((await view.context({ ...request, after: page.cursor })).items.map(item => item.startSeq), [10])
  assert.deepEqual((await view.context({ ...request, conversationId: 'other' })).items, [])
  assert.doesNotMatch(JSON.stringify(page), /my-brief|owner-main|main-old/u)
  const input = { ...request, turnId: delivery.id, evidenceId: ref.id }
  assert.equal((await view.contextEvidence(input, access)).text, 'Delivered evidence')
  await storage.transaction(instanceId, tx => tx.replace('work-brief', brief.id, { ...brief, mainId: 'owner-other' }))
  await assert.rejects(view.context({ ...request, after: page.cursor }), { code: 'INVALID_INPUT' })
  await assert.rejects(view.contextEvidence(input, access), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('Main history binds evidence and cutoffs to exact generations across source and conversation handoffs', async t => {
  const { storage, log, view } = await fixture(t)
  const old = { ...scope, sessionId: 'main-old', generation: 0 }
  const middle = { ...scope, sessionId: 'main-middle' }
  const live = { ...scope, generation: 2 }
  await storage.transaction(instanceId, async tx => {
    const state = await tx.get('main-state', 'main')
    await tx.replace('main-state', 'main', { ...state, generation: 2 })
    const owner = { mainId: state.mainId, conversationId: 'main', createdAt: 10 }
    await tx.insert('main-session-link', middle.sessionId, { ...owner, sessionId: middle.sessionId, readableThroughSeq: 15 })
    await tx.insert('main-session-link', 'unrelated', { ...owner, sessionId: 'unrelated' })
    const id = `main-session-rollover:${live.sessionId}`
    await tx.insert('main-session-rollover', id, { id, ...owner, sessionId: live.sessionId,
      generation: 2, previousSessionId: middle.sessionId })
    const sourceId = `${JSON.stringify(['main-source-rollover', 'handoff'])}:${middle.sessionId}`
    await tx.insert('main-source-rollover', sourceId, { id: sourceId, ...owner, instanceId, sessionId: middle.sessionId,
      sessionGeneration: 1, previousSessionId: old.sessionId, previousGeneration: 0 })
  })
  const source = 'read_file'
  const ref = await new ContextEvidence(storage, instanceId).bind(old, () => true).store('Original report', source)
  await log.record({ ...turn, scope: old, forkedSessionId: middle.sessionId, evidence: [{ ...ref, source }] })
  await log.record({ ...turn, scope: middle, forkedSessionId: live.sessionId })
  await log.record({ ...turn, scope: live })
  await log.record({ ...turn, scope: { ...old, generation: 1 }, startSeq: 16, endSeq: 18 })
  await log.record({ ...turn, scope: middle, startSeq: 16, endSeq: 17 })
  await log.record({ ...turn, scope: { ...old, sessionId: 'unrelated' } })
  const access = { authorizeEvidence: async (tx, owner) => (await view.contextTarget(tx, request)).ranges.some(range =>
    range.sessionId === owner.sessionId && range.generation === owner.generation) }
  const { items } = await view.context(request, access)
  assert.deepEqual(items.map(item => [item.generation, item.current, item.handoff?.generation]),
    [['2', true, undefined], ['1', false, '2'], ['0', false, '1']])
  assert.equal(items[2].evidence[0].available, true)
  for (const owner of [old, middle, live]) {
    const address = { ...request, generation: String(owner.generation) }
    const { ranges } = await storage.transaction(instanceId, tx => view.contextTarget(tx, address))
    assert.deepEqual(ranges.map(range => [range.sessionId, range.generation]), [[owner.sessionId, owner.generation]])
    assert.deepEqual((await view.context(address, access)).items, [items[2 - owner.generation]])
  }
  const input = { ...request, turnId: items[2].id, evidenceId: ref.id }
  assert.equal((await view.contextEvidence(input, access)).text, 'Original report')
  await assert.rejects(view.contextEvidence({ ...input, generation: '1' }, access), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(view.context({ ...request, generation: '3' }), { code: 'NOT_FOUND' })
})

test('Main capability scope follows the active or last submitted user command in that conversation only', async t => {
  const { storage, view } = await fixture(t)
  const prefix = 'main-conversation:other:'
  const address = { ...request, conversationId: 'other' }
  const target = () => storage.transaction(instanceId, tx => view.contextTarget(tx, address))
  const workspace = { instanceId, workspaceId: 'space', projectId: 'project', environmentId: 'project-environment' }
  await storage.transaction(instanceId, async tx => {
    const state = await tx.get('main-state', prefix + 'main')
    await tx.replace('main-state', prefix + 'main', { ...state, sequence: 3 })
    await tx.insert('main-message', prefix + '0000000000000001', { id: 'input', sequence: 1, role: 'user', status: 'completed' })
    await tx.insert('main-message', prefix + '0000000000000002', { id: 'answer', sequence: 2, role: 'main', status: 'completed' })
    await tx.insert('main-message', prefix + '0000000000000003', { id: 'next', sequence: 3, role: 'user', status: 'queued' })
    await tx.insert('main-message-command', prefix + 'input', { commandKey: 'first' })
    await tx.insert('main-command', prefix + 'first', { messageId: 'input', userSequence: 1, status: 'completed', workspace })
    await tx.insert('main-message-command', prefix + 'next', { commandKey: 'second' })
    await tx.insert('main-command', prefix + 'second', { messageId: 'next', userSequence: 3, status: 'queued' })
  })
  const settled = await target()
  assert.deepEqual(settled.workspace, workspace)
  assert.equal(settled.environmentId, workspace.environmentId)
  assert.equal((await storage.transaction(instanceId, tx => view.contextTarget(tx, request))).workspace, undefined)
  await storage.transaction(instanceId, async tx => {
    const state = await tx.get('main-state', prefix + 'main')
    await tx.replace('main-state', prefix + 'main', { ...state, activeCommand: 'second' })
    await tx.replace('main-command', prefix + 'second', { messageId: 'next', userSequence: 3, status: 'running', environmentId: 'other-env' })
  })
  const active = await target()
  assert.equal(active.workspace, undefined)
  assert.equal(active.environmentId, 'other-env')
})

test('Router and Worker targets resolve current capability scope separately from the historical evidence owner', async t => {
  const { storage, log, view } = await fixture(t)
  const workspace = { instanceId, workspaceId: 'space', projectId: 'project', environmentId: 'live-env', directory: 'private-path' }
  const brief = { id: 'brief', instanceId, mainId: 'owner-main', routerSessionId: 'router-main', workspace }
  const link = { ticketId: 'ticket', workBriefId: brief.id, workItemId: 'item' }
  const address = fields => ({ ...request, observationId: Buffer.from(JSON.stringify({ version: 1, workBriefId: brief.id, ...fields })).toString('base64url') })
  const router = address({ role: 'router' })
  const worker = { ...address({ role: 'worker', ...link }), generation: 'old' }
  const target = input => storage.transaction(instanceId, tx => view.contextTarget(tx, input))
  const head = { id: 'second', ticketId: link.ticketId, generation: 'current', sessionId: 'worker-b', createdAt: 20,
    environment: { id: 'live-env', root: 'private-path' } }
  const previous = { ...head, id: 'first', sessionId: 'worker-a', generation: 'old', createdAt: 10,
    environment: { id: 'old-env', root: 'historical-path' } }
  await storage.transaction(instanceId, async tx => {
    await tx.insert('work-brief', brief.id, brief)
    await tx.insert('work-split', brief.id, { workBriefId: brief.id, itemIds: [link.workItemId] })
    await tx.insert('work-item', link.workItemId, { id: link.workItemId, workBriefId: brief.id })
    await tx.insert('work-receipt', link.workItemId, { ...link, status: 'accepted' })
    await tx.insert('work-item-ticket', link.workItemId, link)
    await tx.insert('work-ticket', link.ticketId, link)
    await tx.insert('ticket', link.ticketId, { id: link.ticketId, instanceId, triggerId: 'trigger' })
    await tx.insert('trigger', 'trigger', { id: 'trigger', instanceId })
    await tx.insert('assignment', link.ticketId, head)
    for (const item of [previous, head]) await tx.insert('assignment-history', `${JSON.stringify(['assignment-history', link.ticketId])}:${item.id}`, item)
  })
  const archived = await target(worker)
  assert.deepEqual(archived.assignment, previous)
  assert.equal(archived.environmentId, head.environment.id)
  assert.equal(archived.workItemId, link.workItemId)
  assert.deepEqual(archived.workspace, workspace)
  const single = await target(router)
  assert.equal(single.workItemId, link.workItemId)
  assert.equal(single.ticketId, undefined)
  assert.deepEqual(single.workspace, workspace)
  await log.record({ ...turn, scope: { role: 'worker', sessionId: previous.sessionId, generation: previous.generation, ticketId: link.ticketId },
    workBriefId: brief.id })
  const page = await view.context(worker, {})
  assert.equal(page.items.length, 1)
  assert.doesNotMatch(JSON.stringify(page), /assignment|historical-path|private-path|old-env|live-env|workItemId/u)
  await storage.transaction(instanceId, tx => tx.replace('work-split', brief.id, { workBriefId: brief.id, itemIds: ['item', 'another'] }))
  const multiple = await target(router)
  assert.equal(multiple.workItemId, undefined)
  assert.equal(multiple.environmentId, workspace.environmentId)
})

test('evidence binds the exact spill to one authorized turn and redacts before UTF-8 pagination, including after revocation', async t => {
  const { storage, log, view } = await fixture(t)
  const source = 'read_file'
  const writer = new ContextEvidence(storage, instanceId).bind(scope, () => true)
  const ref = await writer.store('文'.repeat(5458) + '\n{"api_key":"fictional split value"}\nend', source)
  const unrelated = await writer.store('Other evidence', source)
  await log.record({ ...turn, evidence: [{ ...ref, source }, { ...unrelated, source: 'read_memory' }] })
  let allowed = true
  const access = { authorizeEvidence: (tx, owner, tool) => allowed && tx.instanceId === instanceId
    && owner.sessionId === scope.sessionId && tool === source }
  const [item] = (await view.context(request, access)).items
  assert.deepEqual(item.evidence, [{ id: ref.id, totalBytes: ref.totalBytes, source, available: true }])
  const input = { ...request, turnId: item.id, evidenceId: ref.id, maxBytes: 16384 }
  const first = await view.contextEvidence(input, access)
  assert.ok(first.pagination.cursor)
  const more = { ...input, after: first.pagination.cursor }
  const second = await view.contextEvidence(more, access)
  assert.doesNotMatch(first.text + second.text, /fictional|split value|�/u)
  assert.match(first.text + second.text, /\[redacted\].*\nend$/u)
  await assert.rejects(view.contextEvidence({ ...input, evidenceId: unrelated.id }, access), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(view.contextEvidence({ ...input, conversationId: 'other' }, access), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(view.contextEvidence(input, { ...access, readOnly: true }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(view.contextEvidence(input, { ...access, remote: true }), { code: 'SOURCE_NOT_AUTHORIZED' })
  allowed = false
  await assert.rejects(view.contextEvidence(more, access), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.deepEqual((await view.context(request, access)).items[0].evidence, [{ totalBytes: ref.totalBytes, available: false }])
})
