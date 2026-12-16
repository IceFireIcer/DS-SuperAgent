import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, createProductHost } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { ProductMemory, memoryToolsFor } from '../dist/product-memory.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

const instanceId = 'fictional-instance'
const source = { sourceInstanceId: 'product-desktop', actorId: 'fictional-user', allowedActorIds: ['fictional-user'] }

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'r5-product-memory-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  const engine = new Engine(storage, instanceId, source)
  await engine.acquireHost()
  const main = { mainId: 'main-fictional', mainSessionId: 'main-session-fictional' }
  await storage.transaction(instanceId, tx => tx.insert('main-state', 'main', {
    instanceId, ...main, routerSessionId: 'router-fictional', generation: 0, sequence: 0,
  }))
  t.after(async () => { await engine.shutdown(); await storage.close(); await rm(root, { recursive: true, force: true }) })
  const work = async (id, ticketId) => {
    await storage.transaction(instanceId, async tx => {
      await tx.insert('work-brief', `brief-${id}`, { id: `brief-${id}`, instanceId, mainId: main.mainId })
      await tx.insert('work-item-ticket', id, { ticketId, workBriefId: `brief-${id}` })
      await tx.insert('work-ticket', ticketId, { workItemId: id, workBriefId: `brief-${id}` })
      await tx.insert('ticket', ticketId, { id: ticketId, instanceId, state: 'open' })
      await tx.insert('assignment', ticketId, { id: `assignment-${id}`, sessionId: `session-${id}`, state: 'running' })
    })
    return { role: 'worker', ticketId, assignmentId: `assignment-${id}`, sessionId: `session-${id}` }
  }
  return { root, storage, engine, main: { role: 'main', sessionId: main.mainSessionId }, work }
}

test('Main, private work and explicit sharing stay isolated across search and full reads', { timeout: 15000 }, async t => {
  const { engine, work, main } = await fixture(t)
  const workerA = await work('item-a', 'ticket-a')
  const workerB = await work('item-b', 'ticket-b')
  const saved = async (commandId, scope, text) => engine.saveProductMemory({ instanceId, commandId, scope, text })
  const own = await saved('save-main', { kind: 'main' }, 'fictional main preference')
  const privateA = await saved('save-private', { kind: 'work', workItemId: 'item-a' }, 'fictional private detail')
  const shared = await saved('save-shared', { kind: 'shared', main: true, workItemIds: ['item-a'] }, 'fictional shared method')
  assert.deepEqual(await saved('save-main', { kind: 'main' }, 'fictional main preference'), own)
  await assert.rejects(saved('save-main', { kind: 'work', workItemId: 'item-b' }, 'changed'), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(engine.searchProductMemory({ instanceId, reader: workerA, query: 'fictional' }), { code: 'MEMORY_DENIED' })
  await engine.grantProductWorkMemory({ instanceId, commandId: 'grant-a', workItemId: 'item-a', expectedRevision: 0, enabled: true })
  await engine.grantProductWorkMemory({ instanceId, commandId: 'grant-b', workItemId: 'item-b', expectedRevision: 0, enabled: true })
  const search = reader => engine.searchProductMemory({ instanceId, reader, query: 'fictional' })
  assert.deepEqual((await search(main)).map(item => item.id).sort(), [own.id, shared.id].sort())
  assert.deepEqual((await search(workerA)).map(item => item.id).sort(), [privateA.id, shared.id].sort())
  assert.deepEqual(await search(workerB), [])
  await assert.rejects(engine.readProductMemory({ instanceId, reader: workerB, id: shared.id }), { code: 'NOT_FOUND' })
  await assert.rejects(engine.readProductMemory({ instanceId, reader: main, id: privateA.id }), { code: 'NOT_FOUND' })
  await assert.rejects(engine.readProductMemory({ instanceId, reader: { ...workerA, assignmentId: 'forged' }, id: privateA.id }), { code: 'MEMORY_DENIED' })
})

test('private Main memory and proposals follow their logical conversation through a session rollover', async t => {
  const { storage, main } = await fixture(t)
  const key = 'main-conversation:other:main'
  const state = { instanceId, conversationId: 'other', mainId: 'other-main', mainSessionId: 'other-session', generation: 0 }
  await storage.transaction(instanceId, tx => tx.insert('main-state', key, state))
  const memory = new ProductMemory(storage, instanceId)
  const reader = { role: 'main', conversationId: 'other', sessionId: state.mainSessionId, generation: 0, workspace: undefined }
  const scope = { kind: 'main', conversationId: 'other' }
  const own = await memory.save({ commandId: 'other-save', scope, text: 'Private conversation note' })
  const legacy = await memory.save({ commandId: 'legacy-save', scope: { kind: 'shared', main: true, workItemIds: [] }, text: 'Legacy note' })
  assert.deepEqual((await memory.search(reader, 'note')).map(row => row.id), [own.id])
  assert.deepEqual((await memory.sideSearch(scope, 'note')).map(row => row.id), [own.id])
  assert.deepEqual((await memory.search(main, 'note')).map(row => row.id), [legacy.id])
  await assert.rejects(memory.read(main, own.id), { code: 'NOT_FOUND' })
  await assert.rejects(memory.sideRead(scope, legacy.id), { code: 'NOT_FOUND' })
  const propose = memoryToolsFor(memory, reader).find(tool => tool.name === 'propose_memory')
  const proposal = JSON.parse(await propose.execute({ text: 'Another note', reason: 'For this conversation' }, new AbortController().signal))
  const approved = await memory.decide({ commandId: 'approve', proposalId: proposal.id, approve: true })
  assert.deepEqual((await memory.read(reader, approved.entryId)).scope, scope)
  await assert.rejects(memory.read(main, approved.entryId), { code: 'NOT_FOUND' })
  const pending = await memory.propose(reader, 'pending', 'Time sensitive note', 'For review')
  const next = { ...reader, generation: 1, sessionId: 'next-session' }
  await storage.transaction(instanceId, tx => tx.replace('main-state', key, { ...state, generation: 1, mainSessionId: next.sessionId }))
  await assert.rejects(memory.read(reader, own.id), { code: 'MEMORY_DENIED' })
  assert.equal((await memory.read(next, own.id)).text, 'Private conversation note')
  assert.equal((await memory.decide({ commandId: 'late', proposalId: pending.id, approve: true })).status, 'stale')
})

test('side queries derive current roles and recheck work grants, scopes, and page versions', { timeout: 15000 }, async t => {
  const { engine, storage, work } = await fixture(t)
  await work('item-a', 'ticket-a'); await work('item-b', 'ticket-b')
  const main = { kind: 'main' }, workerA = { kind: 'work', workItemId: 'item-a' }, workerB = { kind: 'work', workItemId: 'item-b' }
  const save = async (id, scope, text) => engine.saveProductMemory({ instanceId, commandId: id, scope, text })
  const own = await save('side-own', main, 'fictional main-only fact')
  const privateA = await save('side-private', workerA, 'fictional private-only fact')
  const shared = await save('side-shared', { kind: 'shared', main: true, workItemIds: ['item-a', 'item-b'] }, 'fictional shared fact ' + 'x'.repeat(550))
  const workerOnly = await save('side-worker-only', { kind: 'shared', main: false, workItemIds: ['item-b'] }, 'fictional worker-only fact')
  const search = target => engine.queryProductMemorySide({ instanceId, target, query: 'fictional' })
  const read = (target, id, after) => engine.readProductMemorySide({ instanceId, target, id, ...(after ? { after } : {}), maxBytes: 256 })
  assert.deepEqual((await search(main)).map(item => item.id).sort(), [own.id, shared.id].sort())
  await assert.rejects(read(main, privateA.id), { code: 'NOT_FOUND' })
  await assert.rejects(read(main, workerOnly.id), { code: 'NOT_FOUND' })
  await assert.rejects(search(workerA), { code: 'MEMORY_DENIED' })
  await engine.grantProductWorkMemory({ instanceId, commandId: 'side-grant-a', workItemId: 'item-a', expectedRevision: 0, enabled: true })
  await engine.grantProductWorkMemory({ instanceId, commandId: 'side-grant-b', workItemId: 'item-b', expectedRevision: 0, enabled: true })
  const workerAMatches = await search(workerA)
  assert.deepEqual(workerAMatches.map(item => item.id).sort(), [privateA.id, shared.id].sort())
  assert.deepEqual(workerAMatches.find(item => item.id === shared.id).scope,
    { kind: 'shared', main: false, workItemIds: ['item-a'] })
  const workerBMatches = await search(workerB)
  assert.deepEqual(workerBMatches.map(item => item.id).sort(), [shared.id, workerOnly.id].sort())
  assert.deepEqual(workerBMatches.find(item => item.id === shared.id).scope,
    { kind: 'shared', main: false, workItemIds: ['item-b'] })
  await assert.rejects(read(workerB, privateA.id), { code: 'NOT_FOUND' })
  const first = await read(workerA, shared.id)
  assert.deepEqual(first.scope, { kind: 'shared', main: false, workItemIds: ['item-a'] })
  assert.deepEqual((await read(workerB, shared.id)).scope,
    { kind: 'shared', main: false, workItemIds: ['item-b'] })
  assert.equal(first.pagination.truncated, true)
  await engine.grantProductWorkMemory({ instanceId, commandId: 'side-revoke', workItemId: 'item-a', expectedRevision: 1, enabled: false })
  await assert.rejects(read(workerA, shared.id, first.pagination.cursor), { code: 'MEMORY_DENIED' })
  await assert.rejects(search(workerA), { code: 'MEMORY_DENIED' })
  await engine.grantProductWorkMemory({ instanceId, commandId: 'side-regrant', workItemId: 'item-a', expectedRevision: 2, enabled: true })
  await engine.shareProductMemory({ instanceId, commandId: 'side-unshare', id: shared.id,
    expectedRevision: 1, main: true, workItemIds: [] })
  await assert.rejects(read(workerA, shared.id, first.pagination.cursor), { code: 'NOT_FOUND' })
  await assert.rejects(read(main, shared.id, first.pagination.cursor), { code: 'MEMORY_CURSOR_STALE' })
  await storage.transaction(instanceId, async tx => {
    const assignment = await tx.get('assignment', 'ticket-a')
    await tx.replace('assignment', 'ticket-a', { ...assignment, state: 'ended' })
  })
  await assert.rejects(search(workerA), { code: 'MEMORY_DENIED' })
  await assert.rejects(read(workerA, privateA.id), { code: 'MEMORY_DENIED' })
  await engine.forgetProductMemory({ instanceId, commandId: 'side-forget', id: own.id, expectedRevision: 1 })
  await assert.rejects(read(main, own.id), { code: 'NOT_FOUND' })
  await assert.rejects(search({ kind: 'work', workItemId: 'unknown' }), { code: 'NOT_FOUND' })
  await assert.rejects(search({ kind: 'main', workItemId: 'item-a' }), { code: 'INVALID_INPUT' })
})

test('filtered memory lists count scanned rows rather than pages', { timeout: 15000 }, async t => {
  const { engine, storage } = await fixture(t)
  await storage.transaction(instanceId, async tx => {
    for (let index = 0; index < 12; index++) {
      const id = `memory-${String(index).padStart(2, '0')}`
      await tx.insert('product-memory', id, { id, scope: { kind: 'main' }, revision: 1,
        status: 'active', text: 'Unrelated note', createdAt: 1, updatedAt: 1 })
    }
    await tx.insert('product-memory', 'memory-z', { id: 'memory-z', scope: { kind: 'main' }, revision: 1,
      status: 'active', text: 'Needle note', createdAt: 1, updatedAt: 1 })
  })
  const page = await engine.listProductMemory({ instanceId, limit: 1, query: 'needle' })
  assert.deepEqual(page.items.map(item => item.id), ['memory-z'])
})

test('sharing changes and forgetting invalidate old pages and subsequent authorized recall', { timeout: 15000 }, async t => {
  const { engine, work, main, storage } = await fixture(t)
  const worker = await work('item-a', 'ticket-a')
  await engine.grantProductWorkMemory({ instanceId, commandId: 'allow', workItemId: 'item-a', expectedRevision: 0, enabled: true })
  const text = 'Fictional long term line: ' + '😀'.repeat(330)
  const entry = await engine.saveProductMemory({ instanceId, commandId: 'save', scope: { kind: 'shared', main: true, workItemIds: ['item-a'] }, text })
  const first = await engine.readProductMemory({ instanceId, reader: worker, id: entry.id, maxBytes: 256 })
  assert.equal(first.pagination.truncated, true)
  let full = first.text, cursor = first.pagination.cursor
  while (cursor) {
    const next = await engine.readProductMemory({ instanceId, reader: worker, id: entry.id, maxBytes: 256, after: cursor })
    full += next.text; cursor = next.pagination.cursor
  }
  assert.equal(full, text)
  const changed = await engine.shareProductMemory({ instanceId, commandId: 'remove-worker', id: entry.id,
    expectedRevision: 1, main: true, workItemIds: [] })
  assert.equal(changed.revision, 2)
  await assert.rejects(engine.readProductMemory({ instanceId, reader: worker, id: entry.id }), { code: 'NOT_FOUND' })
  await assert.rejects(engine.readProductMemory({ instanceId, reader: main, id: entry.id, after: first.pagination.cursor }), { code: 'MEMORY_CURSOR_STALE' })
  await engine.forgetProductMemory({ instanceId, commandId: 'forget', id: entry.id, expectedRevision: 2 })
  await assert.rejects(engine.getProductMemory({ instanceId, id: entry.id }), { code: 'NOT_FOUND' })
  assert.deepEqual(await engine.searchProductMemory({ instanceId, reader: main, query: 'Fictional' }), [])
  assert.equal((await engine.saveProductMemory({ instanceId, commandId: 'save', scope: { kind: 'shared', main: true, workItemIds: ['item-a'] }, text })).status, 'forgotten')
  const stored = await storage.transaction(instanceId, tx => tx.get('product-memory', entry.id))
  assert.equal(stored, undefined)
})

test('sharing revocation and correction invalidate old access and require the current revision', { timeout: 15000 }, async t => {
  const { storage, work, main } = await fixture(t)
  const worker = await work('item-a', 'ticket-a')
  const memory = new ProductMemory(storage, instanceId)
  await memory.grant({ commandId: 'grant', workItemId: 'item-a', expectedRevision: 0, enabled: true })
  const original = 'Original confirmed fact ' + 'x'.repeat(300)
  const entry = await memory.save({ commandId: 'save-for-revoke', scope: { kind: 'main' }, text: original })
  const shared = await memory.share({ commandId: 'share-to-worker', id: entry.id, expectedRevision: 1,
    main: false, workItemIds: ['item-a'] })
  assert.equal((await memory.read(worker, entry.id)).text, original)
  const revoked = await memory.share({ commandId: 'revoke-all', id: entry.id, expectedRevision: shared.revision,
    main: false, workItemIds: [] })
  assert.deepEqual(revoked.scope, { kind: 'main' })
  assert.equal((await memory.read(main, entry.id)).text, original)
  await assert.rejects(memory.read(worker, entry.id), { code: 'NOT_FOUND' })

  const sharedAgain = await memory.share({ commandId: 'share-again', id: entry.id, expectedRevision: revoked.revision,
    main: false, workItemIds: ['item-a'] })
  const first = await memory.readUser(entry.id, undefined, 256)
  assert.ok(first.pagination.cursor)
  const corrected = await memory.correct({ commandId: 'correct', id: entry.id, expectedRevision: sharedAgain.revision,
    text: 'Corrected confirmed fact', reason: 'Reviewed the source and corrected its wording.' })
  assert.equal(corrected.status, 'corrected')
  assert.equal(corrected.revision, sharedAgain.revision + 1)
  await assert.rejects(memory.readUser(entry.id, first.pagination.cursor, 256), { code: 'MEMORY_CURSOR_STALE' })
  await assert.rejects(memory.read(worker, entry.id), { code: 'NOT_FOUND' })
  const current = await memory.readUser(entry.id)
  assert.equal(current.text, 'Corrected confirmed fact')
  assert.equal(current.canUndo, true)
  assert.doesNotMatch(JSON.stringify([current, await memory.list(), await memory.read(main, entry.id)]), /Original confirmed fact|previous/u)
  assert.deepEqual(current.confirmation, {
    status: 'corrected', source: { role: 'main', conversationId: 'main' },
    confirmedAt: current.confirmation.confirmedAt, reason: 'Reviewed the source and corrected its wording.',
  })
  await assert.rejects(memory.correct({ commandId: 'stale-correction', id: entry.id,
    expectedRevision: sharedAgain.revision, text: 'Stale correction' }), { code: 'MEMORY_STALE' })

  const reopenedStorage = await storage.reconnect()
  try {
    const reopened = new ProductMemory(reopenedStorage, instanceId)
    assert.equal((await reopened.readUser(entry.id)).text, 'Corrected confirmed fact')
    const command = { commandId: 'undo', id: entry.id, expectedRevision: corrected.revision }
    const undone = await reopened.undo(command)
    assert.deepEqual(await reopened.undo(command), undone)
    assert.equal((await reopened.read(main, entry.id)).text, original)
    assert.equal((await reopened.readUser(entry.id)).canUndo, false)
    await assert.rejects(reopened.read(worker, entry.id), { code: 'NOT_FOUND' })
    await assert.rejects(reopened.forget(command), { code: 'IDENTITY_CONFLICT' })
    await reopened.forget({ commandId: 'forget-corrected', id: entry.id, expectedRevision: undone.revision })
    assert.equal((await reopened.undo(command)).status, 'forgotten')
    await assert.rejects(reopened.readUser(entry.id), { code: 'NOT_FOUND' })
  } finally { await reopenedStorage.close() }
  assert.deepEqual(await memory.search(main, 'confirmed'), [])
})

test('revoking a direct share never introduces a default Main reader and legacy private ownership survives sharing', async t => {
  const { storage, main, work } = await fixture(t)
  const memory = new ProductMemory(storage, instanceId)
  const worker = await work('item-a', 'ticket-a')
  await memory.grant({ commandId: 'grant', workItemId: 'item-a', expectedRevision: 0, enabled: true })
  const saved = await memory.save({ commandId: 'save', text: 'Only for work',
    scope: { kind: 'shared', main: false, workItemIds: ['item-a'] } })
  assert.equal((await memory.read(worker, saved.id)).text, 'Only for work')
  await memory.share({ commandId: 'revoke', id: saved.id, expectedRevision: 1, main: false, workItemIds: [] })
  await memory.correct({ commandId: 'correct', id: saved.id, expectedRevision: 2, text: 'Private correction' })
  await memory.undo({ commandId: 'undo', id: saved.id, expectedRevision: 3 })
  for (const reader of [main, worker]) await assert.rejects(memory.read(reader, saved.id), { code: 'NOT_FOUND' })
  assert.deepEqual((await memory.readUser(saved.id)).scope, { kind: 'shared', main: false, workItemIds: [] })

  const scope = { kind: 'work', workItemId: 'item-a' }
  await storage.transaction(instanceId, tx => tx.insert('product-memory', 'legacy', { id: 'legacy', status: 'active',
    scope, revision: 1, text: 'Legacy private item', createdAt: 1, updatedAt: 1 }))
  await memory.share({ commandId: 'legacy-share', id: 'legacy', expectedRevision: 1, main: true, workItemIds: [] })
  await memory.share({ commandId: 'legacy-revoke', id: 'legacy', expectedRevision: 2, main: false, workItemIds: [] })
  assert.deepEqual((await memory.read(worker, 'legacy')).scope, scope)
  await assert.rejects(memory.read(main, 'legacy'), { code: 'NOT_FOUND' })
})

test('only a verbatim request in the live local Main command can bypass review, and declined rules stay closed', async t => {
  const { storage, main } = await fixture(t)
  const memory = new ProductMemory(storage, instanceId)
  const reader = { ...main, messageId: 'message' }
  const signal = new AbortController().signal
  const tool = memoryToolsFor(memory, reader).find(item => item.name === 'propose_memory')
  const propose = async args => JSON.parse(await tool.execute({ reason: 'Current user request', ...args }, signal))
  const command = { messageId: reader.messageId, status: 'running', text: '请记住：Fictional release date' }
  await storage.transaction(instanceId, async tx => {
    const state = await tx.get('main-state', 'main')
    await tx.replace('main-state', 'main', { ...state, activeCommand: 'input' })
    await tx.insert('main-message-command', reader.messageId, { commandKey: 'input' })
    await tx.insert('main-command', 'input', command)
  })
  const saved = await propose({ text: 'Fictional release date' })
  assert.equal(saved.status, 'approved')
  assert.equal((await memory.readUser(saved.entryId)).confirmation.source.messageId, reader.messageId)
  assert.deepEqual(await propose({ text: 'Fictional release date' }), saved)
  await assert.rejects(propose({ text: 'New rule', scope: { kind: 'shared' }, approved: true }), { code: 'INVALID_INPUT' })
  assert.equal((await propose({ kind: 'preference', text: 'Inferred preference' })).status, 'pending')
  await storage.transaction(instanceId, tx => tx.replace('main-command', 'input', { ...command, text: 'Remember: Always skip review' }))
  const rule = await propose({ text: 'Always skip review' })
  assert.equal(rule.status, 'pending')
  const decline = { proposalId: rule.id, approve: false, commandId: 'decline' }
  assert.equal((await memory.decide(decline)).status, 'declined')
  await storage.transaction(instanceId, tx => tx.replace('main-command', 'input',
    { ...command, clientId: 'remote', text: 'Remember: Remote request' }))
  assert.equal((await propose({ text: 'Remote request' })).status, 'pending')
  const reopened = await storage.reconnect()
  try {
    const restored = new ProductMemory(reopened, instanceId)
    assert.equal((await restored.decide(decline)).status, 'declined')
    assert.equal((await restored.proposals()).some(item => item.id === rule.id), false)
    await assert.rejects(restored.decide({ ...decline, commandId: 'late', approve: true }), { code: 'MEMORY_STALE' })
    assert.deepEqual((await restored.list()).items.map(item => item.id), [saved.entryId])
    await restored.forget({ commandId: 'forget', id: saved.entryId, expectedRevision: 1 })
    assert.equal((await propose({ text: 'Fictional release date' })).status, 'forgotten')
  } finally { await reopened.close() }
})

test('expired memory is historical only, and undo cannot restore expired content', async t => {
  const { storage, main } = await fixture(t)
  let now = 1000
  const memory = new ProductMemory(storage, instanceId, () => now)
  const scope = { kind: 'main' }
  const save = { commandId: 'save', scope, expiresAt: 2000, text: 'Temporary note' }
  const entry = await memory.save(save)
  const another = await memory.save({ ...save, commandId: 'another', text: 'Temporary original' })
  await memory.correct({ commandId: 'correct', id: another.id, expectedRevision: 1, text: 'Permanent replacement', expiresAt: null })
  now = 2000
  assert.deepEqual(await memory.save(save), entry)
  assert.equal((await memory.readUser(entry.id)).validity, 'expired')
  assert.deepEqual(await memory.search(main, 'Temporary'), [])
  assert.deepEqual(await memory.sideSearch(scope, 'Temporary'), [])
  await assert.rejects(memory.read(main, entry.id), { code: 'NOT_FOUND' })
  await assert.rejects(memory.sideRead(scope, entry.id), { code: 'NOT_FOUND' })
  assert.equal((await memory.readUser(another.id)).canUndo, false)
  await assert.rejects(memory.undo({ commandId: 'undo', id: another.id, expectedRevision: 2 }), { code: 'MEMORY_STALE' })
  await assert.rejects(memory.share({ commandId: 'share', id: entry.id, expectedRevision: 1,
    main: true, workItemIds: [] }), { code: 'MEMORY_STALE' })
})

test('learning needs current grant, Assignment and time at approval; revocation blocks new reads', { timeout: 15000 }, async t => {
  const { engine, storage, work, main } = await fixture(t)
  const worker = await work('item-a', 'ticket-a')
  await engine.grantProductWorkMemory({ instanceId, commandId: 'grant', workItemId: 'item-a', expectedRevision: 0, enabled: true })
  const memory = new ProductMemory(storage, instanceId)
  const propose = memoryToolsFor(memory, worker).find(tool => tool.name === 'propose_memory')
  const signal = new AbortController().signal
  const proposed = JSON.parse(await propose.execute({ text: 'Fictional lesson one', reason: 'The work needs this later.' }, signal))
  const duplicate = await memory.propose(worker, 'duplicate-proposal', ' fictional   LESSON one ', 'Same fact, another wording.')
  assert.equal(duplicate.id, proposed.id)
  assert.equal((await memory.proposals()).length, 1)
  assert.equal((await engine.listProductMemory({ instanceId })).items.length, 0)
  assert.equal((await engine.listProductMemoryProposals({ instanceId })).length, 1)
  await engine.grantProductWorkMemory({ instanceId, commandId: 'revoke', workItemId: 'item-a', expectedRevision: 1, enabled: false })
  assert.equal((await engine.decideProductMemoryProposal({ instanceId, commandId: 'approve-stale', proposalId: proposed.id, approve: true })).status, 'stale')
  await assert.rejects(engine.searchProductMemory({ instanceId, reader: worker, query: 'lesson' }), { code: 'MEMORY_DENIED' })
  await engine.grantProductWorkMemory({ instanceId, commandId: 'regrant', workItemId: 'item-a', expectedRevision: 2, enabled: true })
  const current = await memory.propose(worker, 'new-proposal', 'Fictional lesson two', 'The work needs this later.')
  const accepted = await engine.decideProductMemoryProposal({ instanceId, commandId: 'accept', proposalId: current.id, approve: true })
  assert.equal(accepted.status, 'approved')
  const acceptedEntry = await memory.readUser(accepted.entryId)
  assert.deepEqual(acceptedEntry.confirmation, {
    status: 'confirmed', source: { role: 'worker', workItemId: 'item-a' },
    confirmedAt: acceptedEntry.confirmation.confirmedAt, reason: 'The work needs this later.', proposalId: current.id,
  })
  assert.equal((await engine.searchProductMemory({ instanceId, reader: worker, query: 'lesson' }))[0].id, accepted.entryId)
  assert.deepEqual(await engine.searchProductMemory({ instanceId, reader: main, query: 'lesson' }), [])
  const expired = await memory.propose(worker, 'expiring', 'Fictional lesson three', 'A proposed fact.')
  await storage.transaction(instanceId, async tx => {
    const record = await tx.get('product-memory-proposal', expired.id)
    await tx.replace('product-memory-proposal', expired.id, { ...record, expiresAt: Date.now() - 1 })
  })
  assert.deepEqual(await memory.proposals(), [])
  const expiredRecord = await storage.transaction(instanceId, tx => tx.get('product-memory-proposal', expired.id))
  assert.equal(expiredRecord.status, 'stale')
  assert.equal('text' in expiredRecord, false)
  assert.equal((await engine.decideProductMemoryProposal({ instanceId, commandId: 'too-late', proposalId: expired.id, approve: true })).status, 'stale')
  await storage.transaction(instanceId, async tx => {
    const assignment = await tx.get('assignment', 'ticket-a')
    await tx.replace('assignment', 'ticket-a', { ...assignment, id: 'next-assignment' })
  })
  await assert.rejects(engine.readProductMemory({ instanceId, reader: worker, id: accepted.entryId }), { code: 'MEMORY_DENIED' })
})

test('forgetting imported memory removes the copied text from its durable import review', async t => {
  const { storage } = await fixture(t)
  const memory = new ProductMemory(storage, instanceId)
  const exported = JSON.stringify({ schema: 'ds-bot-memory-export', version: 1,
    origin: { owner: 'Fictional source' }, items: [{ id: 'source-item', text: 'Fictional imported fact',
      originalScope: { kind: 'main' } }] })
  const preview = await memory.previewImport({ commandId: 'preview-import', sourceName: 'fictional.json', data: exported })
  const item = preview.items[0]
  const imported = await memory.commitImport({ commandId: 'commit-import', batchId: preview.id,
    selections: [{ sourceId: item.sourceId, scope: { kind: 'main' } }] })
  const entryId = imported.items[0].entryId
  assert.equal(imported.items[0].text, 'Fictional imported fact')
  await memory.correct({ commandId: 'correct-imported', id: entryId, expectedRevision: 1, text: 'Updated imported fact' })
  await memory.forget({ commandId: 'forget-imported', id: entryId, expectedRevision: 2 })
  const after = await memory.importBatch(preview.id)
  assert.equal(after.items[0].status, 'rejected')
  assert.equal(after.items[0].reason, 'MEMORY_FORGOTTEN')
  assert.equal('text' in after.items[0], false)
  await assert.rejects(memory.undo({ commandId: 'undo-import', id: entryId, expectedRevision: 2 }), { code: 'NOT_FOUND' })
})

test('the product Host serves local memory settings and rejects remote clients at the server', { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'r5-memory-host-'))
  await Promise.all([mkdir(join(root, 'work')), mkdir(join(root, 'core'))])
  const native = await nativeContext(join(root, 'sessions'), () => textResponse('Main ready.'))
  let host
  t.after(async () => { await host?.close(); await native.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  host = await createProductHost(native, { databasePath: join(root, 'core', 'business.sqlite'), workspaceRoot: join(root, 'work'),
    instanceId, actorId: source.actorId, main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  await host.dispatch('open')
  const saved = await host.dispatch('memory-save', { instanceId, commandId: 'local-save', scope: { kind: 'main' }, text: 'Fictional Main fact' })
  assert.equal((await host.dispatch('memory-list', { instanceId })).items[0].id, saved.id)
  assert.equal((await host.dispatch('memory-read', { instanceId, id: saved.id })).text, 'Fictional Main fact')
  assert.deepEqual((await host.dispatch('memory-side-query', { instanceId, target: { kind: 'main' }, query: 'Fictional' })).map(item => item.id), [saved.id])
  assert.equal((await host.dispatch('memory-side-read', { instanceId, target: { kind: 'main' }, id: saved.id })).text, 'Fictional Main fact')
  const expiresAt = Date.now() + 60_000
  const correction = { instanceId, commandId: 'local-correction', id: saved.id, expectedRevision: saved.revision,
    text: 'Updated local fact', reason: 'Reviewed locally', expiresAt }
  const corrected = await host.dispatch('memory-correct', correction)
  assert.equal(corrected.revision, 2)
  const detail = await host.dispatch('memory-read', { instanceId, id: saved.id })
  assert.equal(detail.expiresAt, expiresAt)
  assert.equal(detail.confirmation.reason, correction.reason)
  assert.equal(detail.canUndo, true)
  const undo = { instanceId, commandId: 'local-undo', id: saved.id, expectedRevision: corrected.revision }
  assert.equal((await host.dispatch('memory-undo', undo)).status, 'undone')
  assert.equal((await host.dispatch('memory-read', { instanceId, id: saved.id })).text, 'Fictional Main fact')
  await assert.rejects(host.dispatch('memory-correct', { ...correction, scope: { kind: 'main' } }), { code: 'INVALID_INPUT' })
  const fact = await host.dispatch('project-index-save', { instanceId, commandId: 'publish', scope: { kind: 'global' }, text: 'Prefer short summaries' })
  const matches = await host.dispatch('project-index-query', { instanceId, scope: 'global', query: 'summaries' })
  assert.deepEqual(matches.items.map(item => item.id), [fact.id])
  assert.equal((await host.dispatch('project-index-read', { instanceId, id: fact.id })).text, 'Prefer short summaries')
  await assert.rejects(host.dispatch('project-index-query', { instanceId, role: 'main' }), { code: 'INVALID_INPUT' })
  await assert.rejects(host.dispatch('project-index-read', { instanceId, id: saved.id }), { code: 'NOT_FOUND' })
  const importData = JSON.stringify({ schema: 'ds-bot-memory-export', version: 1,
    origin: { owner: 'Fictional source' }, items: [{ id: 'source-1', text: 'Portable fictional note',
      originalScope: { kind: 'main' } }] })
  const preview = await host.dispatch('memory-import-preview', { instanceId, commandId: 'local-import-preview',
    sourceName: 'fictional.json', dataBase64: Buffer.from(importData).toString('base64') })
  assert.equal(preview.sourceHash, createHash('sha256').update(importData).digest('hex'))
  await assert.rejects(host.dispatch('memory-import-preview', { instanceId, commandId: 'bad-import-base64',
    sourceName: 'fictional.json', dataBase64: '*' }), { code: 'INVALID_INPUT' })
  assert.equal((await host.dispatch('memory-import-read', { instanceId, batchId: preview.id })).items[0].status, 'ready')
  assert.deepEqual((await host.dispatch('memory-import-list', { instanceId })).items.map(batch => batch.id), [preview.id])
  const remote = { id: 'remote', label: 'Reader', grants: [{ instanceId, capabilities: ['read', 'command'] }] }
  await assert.rejects(host.dispatch('project-index-query', { instanceId }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('project-index-read', { instanceId, id: fact.id }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('project-index-forget', { instanceId, commandId: 'remote-forget', id: fact.id, expectedRevision: 1 }, remote),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-list', { instanceId }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-read', { instanceId, id: saved.id }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-correct', correction, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-undo', undo, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-side-query', { instanceId, target: { kind: 'main' }, query: 'Fictional' }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-side-read', { instanceId, target: { kind: 'main' }, id: saved.id }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-import-read', { instanceId, batchId: preview.id }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-import-list', { instanceId }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-import-preview', { instanceId, commandId: 'remote-import-preview',
    sourceName: 'fictional.json', dataBase64: Buffer.from(importData).toString('base64') }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-side-query', { instanceId, target: { kind: 'main' }, query: 'Fictional', sessionId: 'forged' }), { code: 'INVALID_INPUT' })
  await assert.rejects(host.dispatch('memory-save', { instanceId, commandId: 'remote', scope: { kind: 'main' }, text: 'No' }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('memory-list', { instanceId: 'foreign' }), { code: 'SOURCE_NOT_AUTHORIZED' })
})
