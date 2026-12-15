import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { prepareContextRecall } from '../dist/context-recall.js'
import { NativeSessions } from '../dist/index.js'
import { ProductMemory, memoryToolsFor } from '../dist/product-memory.js'
import { ProjectIndex } from '../dist/project-index.js'
import { SqliteStorage } from '../dist/storage.js'

const instanceId = 'index-instance'
const team = { kind: 'workspace', workspaceId: 'workspace-team' }
const api = { kind: 'project', projectId: 'project-api' }
const web = { kind: 'project', projectId: 'project-web' }
const snapshot = project => ({ instanceId, workspaceId: team.workspaceId, projectId: project.projectId,
  environmentId: `env-${project.projectId}` })
const main = { role: 'main', sessionId: 'session-main', conversationId: 'main', generation: 0, workspace: snapshot(api) }
const other = { role: 'main', sessionId: 'session-other', conversationId: 'other', generation: 0, workspace: snapshot(web) }
const router = { role: 'router', routerSessionId: 'router-main', sessionId: 'router-physical', generation: 2, workBriefId: 'brief' }
const worker = { role: 'worker', ticketId: 'ticket-edit', assignmentId: 'assignment-edit', sessionId: 'worker-edit' }
const ids = page => page.items.map(item => item.id).sort()
const signal = new AbortController().signal

function toolsFor(memory, reader) {
  const tools = memoryToolsFor(memory, reader)
  return async (name, input = {}) => JSON.parse(await tools.find(tool => tool.name === name).execute(input, signal))
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'project-index-'))
  const path = join(root, 'state.sqlite')
  const storage = await SqliteStorage.open(path)
  t.after(async () => {
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  await storage.transaction(instanceId, async tx => {
    for (const { conversationId, sessionId } of [main, other]) {
      const key = conversationId === 'main' ? 'main' : `main-conversation:${conversationId}:main`
      const mainId = `main-${conversationId}`
      await tx.insert('main-state', key, { instanceId, conversationId, mainId, mainSessionId: sessionId,
        routerSessionId: `router-${conversationId}`, generation: 0, sequence: 1, activeCommand: 'current' })
      await tx.insert('main-session-link', sessionId, { sessionId, conversationId, mainId })
    }
    await tx.insert('main-message-command', 'main-conversation:other:message', { commandKey: 'current' })
    await tx.insert('main-command', 'main-conversation:other:current', { messageId: 'message', status: 'running', workspace: snapshot(api) })
    await tx.insert('workspace-registry', team.workspaceId, { id: team.workspaceId, revision: 1, projectIds: [api.projectId, web.projectId] })
    for (const project of [api, web]) {
      await tx.insert('workspace-registry', project.projectId, { id: project.projectId, revision: 1,
        environmentIds: [snapshot(project).environmentId] })
    }
    await tx.insert('work-router-state', router.routerSessionId, { routerSessionId: router.routerSessionId,
      sessionId: router.sessionId, generation: router.generation })
    await tx.insert('work-brief', 'brief', { id: 'brief', instanceId, mainId: 'main-main', mainSessionId: main.sessionId,
      routerSessionId: router.routerSessionId, workspace: snapshot(api), originalUserText: 'unpublished conversation' })
    for (const workItemId of ['edit', 'release']) {
      const ticketId = `ticket-${workItemId}`
      const link = { ticketId, workItemId, workBriefId: 'brief' }
      await tx.insert('work-ticket', ticketId, link)
      await tx.insert('work-item-ticket', workItemId, link)
      await tx.insert('ticket', ticketId, { id: ticketId, instanceId, state: 'open', directionVersion: 1 })
      await tx.insert('assignment', ticketId, { id: `assignment-${workItemId}`, ticketId, sessionId: `worker-${workItemId}`,
        state: workItemId === 'edit' ? 'running' : 'ended', createdAt: 123 })
    }
    await tx.insert('report', 'ticket-release', { id: 'report', ticketId: 'ticket-release', assignmentId: 'assignment-release',
      directionVersion: 1, kind: 'ready', toolFacts: [{ output: 'internal tool log' }] })
    await tx.insert('intent', 'ticket-release', { ticketId: 'ticket-release', state: 'ready', reason: 'ready-report' })
    await tx.insert('work-outcome', 'release', { workBriefId: 'brief', workItemId: 'release', ticketId: 'ticket-release',
      status: 'success', reportId: 'report', summary: 'Published schema', evidence: 'Contract checks passed',
      artifacts: [{ path: 'schema.json', bytes: 17, sha256: 'a'.repeat(64), reference: { id: 'asset handle' } }] })
  })
  const memory = new ProductMemory(storage, instanceId)
  const index = memory.projectIndex
  const save = (commandId, scope, text, options = {}) => index.dispatch('project-index-save', { instanceId, commandId, scope, text, ...options })
  return { root, storage, memory, index, save }
}

test('two Main conversations search persisted preferences, conventions and only their current project facts', async t => {
  const { storage, memory, index, save } = await fixture(t)
  await memory.save({ commandId: 'private', scope: { kind: 'main' }, text: 'unpublished memory' })
  const preference = await save('language', { kind: 'global' }, 'Prefer English')
  const convention = await save('format', team, 'Format with spaces')
  const change = await save('change', api, '接口'.repeat(160) + ' Route Ｖ２', { kind: 'decision', workItemId: 'edit' })
  const layout = await save('layout', web, 'Desktop layout', { conversationId: 'other' })
  const persisted = await storage.reconnect()
  try {
    const reopened = new ProjectIndex(persisted, instanceId)
    assert.deepEqual(ids(await reopened.query(other)), [preference.id, convention.id, layout.id].sort())
    assert.deepEqual(ids(await reopened.query(main, { scope: 'project' })), [change.id])
    assert.deepEqual(ids(await reopened.query({ ...other, workspace: undefined })), [preference.id])
    await assert.rejects(reopened.read(other, { id: change.id }), { code: 'NOT_FOUND' })
  } finally { await persisted.close() }

  const fromCommand = toolsFor(memory, { ...other, messageId: 'message' })
  const matches = await fromCommand('query_project_index', { query: 'v2 ROUTE', scope: 'project', kind: 'decision', workItemId: 'edit' })
  assert.deepEqual(ids(matches), [change.id])
  assert.equal(matches.items[0].revision, 1)
  assert.deepEqual(matches.items[0].source, { kind: 'work', workItemId: 'edit', directionVersion: 1 })
  assert.equal((await fromCommand('read_project_index', { id: change.id })).text.endsWith('Route Ｖ２'), true)
  assert.deepEqual(ids(await fromCommand('query_project_index', { query: 'unpublished' })), [])
  await assert.rejects(fromCommand('query_project_index', { projectId: web.projectId }), { code: 'INVALID_INPUT' })
  await assert.rejects(fromCommand('read_project_index', { id: layout.id, role: 'main' }), { code: 'INVALID_INPUT' })
  await assert.rejects(index.query({ ...other, sessionId: main.sessionId }), { code: 'MEMORY_DENIED' })
  await storage.transaction(instanceId, tx => tx.replace('main-command', 'main-conversation:other:current',
    { messageId: 'message', status: 'completed', workspace: snapshot(api) }))
  await assert.rejects(fromCommand('read_project_index', { id: change.id }), { code: 'MEMORY_DENIED' })
})

test('one cross-project share cannot expand work evidence or survive revocation, replay, revision or forgetting', async t => {
  const { index, save, storage } = await fixture(t)
  const text = 'Route change ' + '😀'.repeat(100)
  const { id } = await save('release', api, text, { kind: 'outcome', workItemId: 'release' })
  const hidden = await save('hidden', api, 'Route implementation')
  const own = await save('own', web, 'Route rendering')
  const share = (commandId, expectedRevision, projectIds) => index.dispatch('project-index-share',
    { instanceId, commandId, id, expectedRevision, projectIds })
  const firstShare = await share('share', 1, [web.projectId])
  assert.deepEqual(ids(await index.query(other, { query: 'Route' })), [id, own.id].sort())
  assert.deepEqual(ids(await index.query(main, { query: 'Contract checks' })), [id])
  assert.deepEqual(ids(await index.query(other, { query: 'Contract checks' })), [])
  await assert.rejects(index.read(other, { id: hidden.id }), { code: 'NOT_FOUND' })
  const first = await index.read(other, { id, maxBytes: 18 })
  assert.equal(first.text, 'Route change 😀')
  assert.equal(first.shared, true)
  assert.equal(first.source.workItemId, 'release')
  assert.doesNotMatch(JSON.stringify(first), /Published schema|Contract checks|schema.json|reportId|asset handle|projectIds/)
  const after = first.pagination.cursor
  const query = { query: 'Route', limit: 1 }
  const page = await index.query(other, query)
  assert.ok(page.cursor)
  assert.ok(after)
  assert.equal(first.text + (await index.read(other, { id, after })).text, text)
  await assert.rejects(index.read(main, { id, after }), { code: 'CONTEXT_CURSOR_STALE' })
  await share('revoke', 2, [])
  assert.deepEqual(await share('share', 1, [web.projectId]), firstShare)
  await assert.rejects(share('share', 1, []), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(share('conflict', 2, [web.projectId]), { code: 'MEMORY_STALE' })
  await assert.rejects(index.read(other, { id, after }), { code: 'NOT_FOUND' })
  await assert.rejects(index.query(other, { ...query, after: page.cursor }), { code: 'CONTEXT_CURSOR_STALE' })
  assert.deepEqual(ids(await index.query(other, query)), [own.id])
  await share('reshare', 3, [web.projectId])
  await assert.rejects(index.read(other, { id, after }), { code: 'CONTEXT_CURSOR_STALE' })
  await save('correct', api, 'Corrected path', { id, expectedRevision: 4 })
  await assert.rejects(index.read(other, { id }), { code: 'NOT_FOUND' })
  assert.equal((await index.read(main, { id })).revision, 5)
  const reopenedStorage = await storage.reconnect()
  try {
    const reopened = new ProjectIndex(reopenedStorage, instanceId)
    assert.deepEqual(ids(await reopened.query(main, { query: 'Corrected path' })), [id])
    await assert.rejects(reopened.read(other, { id }), { code: 'NOT_FOUND' })
  } finally { await reopenedStorage.close() }
  await index.dispatch('project-index-forget', { instanceId, id, expectedRevision: 5, commandId: 'forget' })
  await assert.rejects(index.read(main, { id }), { code: 'NOT_FOUND' })
  assert.equal(await storage.transaction(instanceId, tx => tx.get('project-index', id)), undefined)
  const forgottenStorage = await storage.reconnect()
  try {
    assert.deepEqual(ids(await new ProjectIndex(forgottenStorage, instanceId).query(main, { query: 'Corrected path' })), [])
  } finally { await forgottenStorage.close() }
})

test('Router and Worker tools recheck the live work, grant and generation for every page', async t => {
  const { storage, memory, save } = await fixture(t)
  await save('personal', { kind: 'global' }, 'Private language preference')
  const common = await save('convention', team, 'One line per change')
  const fact = await save('decision', api, 'New endpoint path', { kind: 'decision', workItemId: 'edit' })
  await save('other-project', web, 'Private layout')
  const runRouter = toolsFor(memory, router)
  const runWorker = toolsFor(memory, worker)
  assert.deepEqual(memoryToolsFor(memory, router).map(tool => tool.name), ['query_project_index', 'read_project_index', 'propose_memory'])
  assert.deepEqual(ids(await runRouter('query_project_index')), [common.id, fact.id].sort())
  await assert.rejects(memory.search(router, 'language'), { code: 'MEMORY_DENIED' })
  await assert.rejects(runWorker('query_project_index'), { code: 'MEMORY_DENIED' })
  const grant = (expectedRevision, enabled) => memory.grant({ workItemId: 'edit', commandId: `grant-${expectedRevision}`, expectedRevision, enabled })
  await grant(0, true)
  assert.deepEqual(ids(await runWorker('query_project_index')), [common.id, fact.id].sort())
  await assert.rejects(runWorker('query_project_index', { workBriefId: 'brief' }), { code: 'INVALID_INPUT' })
  const first = await runWorker('read_project_index', { id: fact.id, maxBytes: 4 })
  const next = () => runWorker('read_project_index', { id: fact.id, after: first.pagination.cursor })
  await grant(1, false)
  await assert.rejects(next(), { code: 'MEMORY_DENIED' })
  await assert.rejects(runWorker('query_project_index'), { code: 'MEMORY_DENIED' })
  await grant(2, true)
  await assert.rejects(next(), { code: 'CONTEXT_CURSOR_STALE' })
  await storage.transaction(instanceId, async tx => {
    const assignment = await tx.get('assignment', worker.ticketId)
    await tx.replace('assignment', worker.ticketId, { ...assignment, id: 'replacement' })
    const state = await tx.get('work-router-state', router.routerSessionId)
    await tx.replace('work-router-state', router.routerSessionId, { ...state, generation: state.generation + 1 })
  })
  await assert.rejects(runWorker('read_project_index', { id: fact.id }), { code: 'MEMORY_DENIED' })
  await assert.rejects(runRouter('read_project_index', { id: fact.id }), { code: 'MEMORY_DENIED' })
})

test('grounded Worker facts and Router lessons revalidate the evidence on every recall, decision and undo', async t => {
  const { storage, memory, index, save } = await fixture(t)
  await memory.grant({ commandId: 'grant-edit', workItemId: 'edit', expectedRevision: 0, enabled: true })
  const fact = await save('route', api, 'Blue route ' + 'x'.repeat(300), { workItemId: 'edit' })
  const outcome = await save('release', api, 'Published schema', { kind: 'outcome', workItemId: 'release' })
  const asWorker = toolsFor(memory, worker)
  const asRouter = toolsFor(memory, router)
  const source = await asWorker('read_project_index', { id: fact.id })
  const input = { kind: 'fact', text: source.text, reason: 'Verified route', factId: fact.id, factRevision: source.revision }
  const saved = await asWorker('propose_memory', input)
  assert.equal(saved.status, 'approved')
  assert.equal((await asWorker('propose_memory', { ...input, reason: 'Verified again' })).id, saved.id)
  const detail = await memory.readUser(saved.entryId)
  assert.equal(detail.confirmation.status, 'verified')
  assert.deepEqual(detail.scope, { kind: 'work', workItemId: 'edit' })
  assert.equal(detail.fact.revision, source.revision)
  const page = await memory.read(worker, saved.entryId, undefined, 256)
  assert.ok(page.pagination.cursor)
  assert.doesNotMatch(JSON.stringify(page), /Verified route|proposalId|workVersion/u)
  await assert.rejects(memory.read(main, saved.entryId), { code: 'NOT_FOUND' })
  const own = { kind: 'work', workItemId: 'edit' }
  assert.equal((await memory.sideSearch(own, 'Blue route')).length, 1)
  const claim = await asWorker('propose_memory', { ...input, text: 'Green route' })
  assert.equal(claim.status, 'pending')
  assert.equal((await memory.proposals()).find(item => item.id === claim.id).conflict, true)

  const lesson = { kind: 'lesson', text: 'Contract checks passed', reason: 'Verified release evidence',
    factId: outcome.id, factRevision: outcome.revision }
  const learned = await asRouter('propose_memory', lesson)
  assert.equal(learned.status, 'approved')
  const learnedEntry = await memory.readUser(learned.entryId)
  assert.deepEqual(learnedEntry.confirmation.source, { role: 'router', workBriefId: router.workBriefId })
  assert.deepEqual(learnedEntry.scope, { kind: 'main' })
  assert.equal((await memory.read(main, learned.entryId)).text, lesson.text)
  await assert.rejects(memory.read({ ...main, workspace: snapshot(web) }, learned.entryId), { code: 'NOT_FOUND' })
  await assert.rejects(memory.read(router, learned.entryId), { code: 'MEMORY_DENIED' })
  await assert.rejects(asRouter('propose_memory', { text: 'Unsupported', reason: 'No source' }), { code: 'INVALID_INPUT' })
  const pending = await asRouter('propose_memory', { ...lesson, text: 'Always use checks', kind: 'rule' })
  assert.equal(pending.status, 'pending')
  await memory.correct({ id: learned.entryId, commandId: 'correct', expectedRevision: 1, text: 'Reviewed release guidance' })
  assert.equal((await memory.readUser(learned.entryId)).canUndo, true)
  await assert.rejects(memory.read({ ...main, workspace: snapshot(web) }, learned.entryId), { code: 'NOT_FOUND' })
  assert.equal((await asRouter('propose_memory', { ...lesson, reason: 'Repeat the old evidence' })).status, 'superseded')
  await storage.transaction(instanceId, async tx => {
    const report = await tx.get('report', 'ticket-release')
    await tx.replace('report', 'ticket-release', { ...report, directionVersion: 2 })
  })
  assert.equal((await memory.readUser(learned.entryId)).canUndo, false)
  await assert.rejects(memory.undo({ id: learned.entryId, commandId: 'undo', expectedRevision: 2 }), { code: 'MEMORY_STALE' })
  assert.equal((await memory.decide({ commandId: 'late-rule', proposalId: pending.id, approve: true })).status, 'stale')

  await save('replace', api, 'Corrected route', { id: fact.id, expectedRevision: 1, workItemId: 'edit' })
  assert.equal((await memory.readUser(saved.entryId)).validity, 'conflict')
  assert.deepEqual(await memory.recall(worker, () => 1), [])
  assert.deepEqual(await memory.sideSearch(own, 'Blue route'), [])
  await assert.rejects(memory.sideRead(own, saved.entryId, page.pagination.cursor), { code: 'NOT_FOUND' })
  await assert.rejects(memory.read(worker, saved.entryId, page.pagination.cursor), { code: 'NOT_FOUND' })
  await assert.rejects(asWorker('propose_memory', { ...input, reason: 'Replayed old version' }), { code: 'MEMORY_STALE' })
  assert.equal((await memory.decide({ commandId: 'late-claim', proposalId: claim.id, approve: true })).status, 'stale')
  await index.dispatch('project-index-share', { instanceId, commandId: 'preview', id: fact.id, expectedRevision: 2, projectIds: [web.projectId] })
  await assert.rejects(toolsFor(memory, other)('propose_memory', { ...input, factRevision: 3, text: 'Corrected route' }), { code: 'MEMORY_DENIED' })
  const updated = { ...input, factRevision: 3, text: 'Corrected route' }
  const replacement = await asWorker('propose_memory', updated)
  await memory.forget({ commandId: 'forget-current', id: replacement.entryId, expectedRevision: 1 })
  assert.equal((await asWorker('propose_memory', { ...updated, reason: 'Repeat a forgotten fact' })).status, 'forgotten')
  assert.deepEqual(await memory.search(worker, 'Corrected route'), [])
})

test('Worker proposals lose eligibility across direction changes and an old grant cannot be restored by undo', async t => {
  const { storage, memory } = await fixture(t)
  const grant = (expectedRevision, enabled) => memory.grant({ commandId: `grant-${expectedRevision}`, workItemId: 'edit', expectedRevision, enabled })
  await grant(0, true)
  const pending = await memory.propose(worker, 'before-direction', 'Route once', 'Check the direction')
  await storage.transaction(instanceId, async tx => {
    const ticket = await tx.get('ticket', worker.ticketId)
    await tx.replace('ticket', worker.ticketId, { ...ticket, directionVersion: 2 })
  })
  assert.equal((await memory.decide({ commandId: 'late', proposalId: pending.id, approve: true })).status, 'stale')
  const proposal = await memory.propose(worker, 'after-direction', 'Route twice', 'Now verified')
  const decision = { commandId: 'accept', proposalId: proposal.id, approve: true }
  const { entryId } = await memory.decide(decision)
  await memory.correct({ commandId: 'replace', id: entryId, expectedRevision: 1, text: 'Updated route' })
  assert.equal((await memory.decide(decision)).status, 'superseded')
  await grant(1, false)
  await grant(2, true)
  await assert.rejects(memory.undo({ commandId: 'restore', id: entryId, expectedRevision: 2 }), { code: 'MEMORY_STALE' })
  assert.equal((await memory.read(worker, entryId)).text, 'Updated route')
  await memory.forget({ commandId: 'forget', id: entryId, expectedRevision: 2 })
  assert.equal((await memory.decide(decision)).status, 'forgotten')
})

test('reused tools recheck both project sharing and Worker grants before sending a new model request', { timeout: 20000 }, async t => {
  const { root, storage, memory, index, save } = await fixture(t)
  const calls = []
  const native = await nativeContext(join(root, 'sessions'), function* (options) {
    calls.push(JSON.stringify([options.system, options.messages]))
    yield* textResponse('Received.')
  })
  native.llm.resolveModelInfo = async (provider, model) => ({ provider, id: model, context: { contextWindow: 32768 }, reasoning: { efforts: [] } })
  const sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  try {
    await save('personal', { kind: 'global' }, 'Blue contract personal details')
    await save('common', team, 'Blue contract team convention')
    const { id } = await save('web', web, 'Blue contract shared change')
    await save('hidden', web, 'Blue contract hidden change')
    const note = await memory.save({ commandId: 'worker-note', scope: { kind: 'work', workItemId: 'edit' },
      text: 'Blue contract work detail ' + 'a'.repeat(600) })
    const share = (commandId, expectedRevision, projectIds) => index.dispatch('project-index-share',
      { instanceId, commandId, id, expectedRevision, projectIds })
    const grant = (expectedRevision, enabled) => memory.grant({ commandId: `permission-${expectedRevision}`, workItemId: 'edit', expectedRevision, enabled })
    const request = reader => ({ role: reader.role, sessionId: reader.sessionId, text: 'Review the blue contract', tools: memoryToolsFor(memory, reader) })
    const routing = request(router)
    const editing = request(worker)
    assert.doesNotMatch(await prepareContextRecall(routing), /shared change/u)
    assert.equal(await prepareContextRecall(editing), '')
    await share('grant-project', 1, [api.projectId])
    await grant(0, true)
    await sessions.run(routing)
    assert.match(calls.at(-1), /team convention/u)
    assert.match(calls.at(-1), /shared change/u)
    assert.doesNotMatch(calls.at(-1), /personal details|hidden change|work detail/u)
    await sessions.run(editing)
    assert.match(calls.at(-1), /work detail/u)
    assert.match(calls.at(-1), /shared change/u)
    assert.doesNotMatch(calls.at(-1), /personal details|hidden change/u)
    const first = await memory.read(worker, note.id, undefined, 256)
    await share('remove-project', 2, [])
    await sessions.run(routing)
    assert.match(calls.at(-1), /team convention/u)
    assert.doesNotMatch(calls.at(-1), /shared change/u)
    await grant(1, false)
    await sessions.run(editing)
    assert.doesNotMatch(calls.at(-1), /work detail|team convention|shared change/u)
    await grant(2, true)
    await assert.rejects(memory.read(worker, note.id, first.pagination.cursor), { code: 'MEMORY_CURSOR_STALE' })
    await storage.transaction(instanceId, async tx => {
      const state = await tx.get('work-router-state', router.routerSessionId)
      await tx.replace('work-router-state', router.routerSessionId, { ...state, pendingHandoffId: 'rotate' })
    })
    assert.equal(await prepareContextRecall(routing), '')
  } finally {
    await sessions.close()
    await native.fiber.dispose()
  }
})

test('published occupancy and result references follow the current assignment, report and project association', async t => {
  const { storage, index, save } = await fixture(t)
  const reader = { ...other, workspace: snapshot(api) }
  await assert.rejects(save('wrong-project', web, 'Wrong scope', { workItemId: 'edit' }), { code: 'NOT_FOUND' })
  await assert.rejects(save('wrong-origin', api, 'Wrong author', { workItemId: 'edit', conversationId: 'other' }), { code: 'NOT_FOUND' })
  const editing = await save('edit', api, 'Editing routes.ts', { kind: 'occupancy', workItemId: 'edit' })
  const released = await save('release', api, 'Schema v2 released', { kind: 'outcome', workItemId: 'release' })
  const results = await index.query(reader, { workItemId: 'release', kind: 'outcome' })
  assert.deepEqual(ids(results), [released.id])
  assert.doesNotMatch(JSON.stringify(results), /Contract checks|schema.json/)
  assert.deepEqual((await index.read(reader, { id: editing.id })).occupancy, { state: 'running', since: 123 })
  const detail = await index.read(reader, { id: released.id })
  assert.equal(detail.evidence.evidence, 'Contract checks passed')
  assert.equal(detail.evidence.artifacts[0].path, 'schema.json')
  assert.doesNotMatch(JSON.stringify(detail), /unpublished conversation|internal tool log|asset handle|session-main/)
  await storage.transaction(instanceId, async tx => {
    const assignment = await tx.get('assignment', worker.ticketId)
    await tx.replace('assignment', worker.ticketId, { ...assignment, state: 'ended' })
    const report = await tx.get('report', 'ticket-release')
    await tx.replace('report', 'ticket-release', { ...report, directionVersion: 2 })
  })
  assert.deepEqual(ids(await index.query(reader)), [])
  await assert.rejects(index.read(reader, { id: released.id }), { code: 'NOT_FOUND' })
  await assert.rejects(index.read(reader, { id: editing.id }), { code: 'NOT_FOUND' })
  await storage.transaction(instanceId, tx => tx.replace('workspace-registry', team.workspaceId,
    { id: team.workspaceId, revision: 2, projectIds: [web.projectId] }))
  await assert.rejects(index.query(reader), { code: 'MEMORY_DENIED' })
})
