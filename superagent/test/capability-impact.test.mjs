import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }] = await reviewSources('engine')
const instanceId = 'personal'
const actorId = 'owner'
const sourceInstanceId = 'desktop'
const scope = { role: 'worker', environmentId: 'desk' }

async function fixture(t, definition = { kind: 'skill', instructions: 'Check.' }) {
  const storage = memoryStorage()
  const engine = new Engine(storage, instanceId, { sourceInstanceId, actorId, allowedActorIds: [actorId] })
  t.after(() => engine.shutdown())
  const library = engine.configureCapabilityLibrary({ use: (_request, consume) => consume('') })
  const call = (endpoint, args, remote) => library.dispatch(endpoint, { instanceId, ...args }, remote)
  const tx = operation => storage.transaction(instanceId, operation)
  await tx(async db => {
    const mainId = 'main-owner'
    await db.insert('main-conversation', 'main', { conversationId: 'main', mainId, title: 'Orders' })
    await db.insert('main-state', 'main', { instanceId, conversationId: 'main', mainId, mainSessionId: 'session', generation: 1 })
    for (const id of ['a', 'b', 'foreign']) {
      const ticketId = 'ticket-' + id
      const sourceEventId = 'event-' + id
      const workBriefId = 'brief-' + id
      const link = { workBriefId, ticketId, workItemId: id }
      await db.insert('work-brief', workBriefId, { id: workBriefId, instanceId, mainId, goal: 'Review ' + id, sourceEventId,
        environmentId: 'desk', authorization: { kind: 'authorized-main-actor', actorId, sourceInstanceId } })
      await db.insert('work-split', workBriefId, { workBriefId, sourceEventId, itemIds: [id] })
      await db.insert('work-item', id, { id, workBriefId, sourceEventId, goal: 'Review ' + id })
      await db.insert('work-item-ticket', id, link)
      await db.insert('work-ticket', ticketId, link)
      await db.insert('work-receipt', id, { ...link, status: 'accepted' })
      await db.insert('trigger', id, { id, instanceId, source: { actorId: id === 'foreign' ? 'other' : actorId, sourceInstanceId, kind: 'desktop' } })
      await db.insert('ticket', ticketId, { id: ticketId, instanceId, triggerId: id, state: 'open' })
      await db.insert('intent', ticketId, { state: 'running', reason: 'worker-running' })
      await db.insert('assignment', ticketId, { id: 'exec-' + id, ticketId, state: 'running', generation: 'first', sessionId: 'session-' + id,
        environment: { id: 'desk', kind: 'local' } })
    }
    await db.insert('capability-definition', 'check', { id: 'check', name: 'Check', definition, revision: 1,
      approved: true, bindings: [{ role: 'worker', workItemId: 'a' }], policies: [] })
  })
  const preview = change => call('capability-preview', { change })
  const commit = ({ endpoint, ...payload }, reviewKey, commandId = 'confirm') => call(endpoint, { ...payload, reviewKey, commandId })
  return { call, preview, commit, tx, library, storage }
}

const bind = { endpoint: 'capability-bind', id: 'check', expectedRevision: 1, enabled: true, scope }

test('a binding preview respects overlapping grants and hidden work and rechecks the assignment on confirmation', async t => {
  const { call, preview, commit, tx } = await fixture(t)
  const first = await preview(bind)
  assert.deepEqual(first.rows.map(row => [row.scope.workItemId, row.effect]), [['a', 'retained'], ['b', 'added']])
  assert.doesNotMatch(JSON.stringify(first), /foreign|instructions|session-b/u)
  assert.equal((await call('capability-list')).items[0].revision, 1)
  const mismatch = await preview({ ...bind, scope: { ...scope, workItemId: 'b', environmentId: 'elsewhere' } })
  assert.equal(mismatch.rows[0].after.reason, 'mismatch')
  await assert.rejects(call('capability-preview', { change: bind }, true), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(call('capability-bind', { id: 'check', expectedRevision: 1, enabled: true, scope, commandId: 'remote', reviewKey: first.reviewKey }, true),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  await tx(async db => db.replace('assignment', 'ticket-b', { ...await db.get('assignment', 'ticket-b'), generation: 'next' }))
  await assert.rejects(commit(bind, first.reviewKey), { code: 'CAPABILITY_REVISION_CONFLICT' })
  const second = await preview(bind)
  assert.notEqual(first.reviewKey, second.reviewKey)
  const saved = await commit(bind, second.reviewKey)
  assert.deepEqual(await commit(bind, second.reviewKey), saved)
  for (const row of second.rows) {
    const actual = await call('capability-resolve', { scope: row.scope })
    assert.equal(actual.statuses[0].discoverable, row.after.discoverable)
  }
  const remove = await preview({ ...bind, enabled: false, expectedRevision: saved.revision })
  assert.deepEqual(remove.rows.map(row => row.effect), ['retained', 'removed'])
})

test('Main and Router access reflect real role scopes and Worker grants stay local to authorized work', async t => {
  const { preview, tx } = await fixture(t)
  for (const role of ['main', 'router']) {
    const change = { ...bind, scope: { role } }
    const result = await preview(change)
    assert.ok(result.rows.every(row => row.scope.role === role && row.effect === 'added'))
    await assert.rejects(preview({ ...change, scope: { role, workItemId: 'a' } }), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(preview({ ...bind, scope: { role: 'worker', workItemId: 'foreign' } }), { code: 'NOT_FOUND' })
  const old = await preview(bind)
  await tx(async db => db.replace('ticket', 'ticket-b', { ...await db.get('ticket', 'ticket-b'), constraint: { kind: 'stopped' } }))
  const revised = await preview(bind)
  assert.notEqual(old.reviewKey, revised.reviewKey)
  assert.equal(revised.rows[1].after.reason, 'work-authorization')
})

test('binding one MCP service keeps the credential boundary of each Worker', async t => {
  const { preview, tx, commit } = await fixture(t, { kind: 'mcp',
    tool: { serverName: 'orders', toolName: '*', resourceId: 'orders', url: 'https://example.org' } })
  const resource = { instanceId, id: 'orders', status: 'active', revision: 1,
    grants: [{ id: 'grant-b', purposes: ['tool'], scope: { ...scope, workItemId: 'b' } }] }
  await tx(db => db.insert('resource-credential', resource.id, resource))
  await assert.rejects(preview({ ...bind, scope: { role: 'main' } }), { code: 'INVALID_INPUT' })
  const draft = await preview(bind)
  assert.equal(draft.rows[0].after.reason, 'credential')
  assert.equal(draft.rows[1].effect, 'added')
  await tx(db => db.replace('resource-credential', resource.id, { ...resource, revision: 2, grants: [] }))
  await assert.rejects(commit(bind, draft.reviewKey), { code: 'CAPABILITY_REVISION_CONFLICT' })
  assert.equal((await preview(bind)).rows[1].effect, 'blocked')
})

test('approval and loading policy reviews honor member approval and invalidate older authorization before use', async t => {
  const { preview, tx, commit, library, call } = await fixture(t)
  await tx(async db => {
    await db.insert('capability-definition', 'locked', { id: 'locked', name: 'Private', approved: false,
      revision: 1, bindings: [], policies: [], definition: { kind: 'skill', instructions: 'Hidden.' } })
    await db.insert('capability-definition', 'both', { id: 'both', name: 'Group', approved: false,
      revision: 1, bindings: [scope], policies: [], definition: { kind: 'bundle', members: ['check', 'locked'] } })
  })
  const approve = { endpoint: 'capability-approve', id: 'both', expectedRevision: 1, approved: true }
  const first = await preview(approve)
  const member = (id, workItemId) => first.rows.find(row => row.id === id && row.scope.role === 'worker' && row.scope.workItemId === workItemId)
  assert.equal(member('both', 'a').after.reason, 'partial')
  assert.equal(member('locked', 'a').after.reason, 'approval')
  assert.equal(member('check', 'b').after.discoverable, false)
  await commit(approve, first.reviewKey, 'allow-group')
  const loading = { endpoint: 'capability-policy', id: 'check', expectedRevision: 1, enabled: true,
    policy: { level: 'work', targetId: 'a', mode: 'always' } }
  const policy = await preview(loading)
  const active = row => row.id === 'check' && row.scope.role === 'worker' && row.scope.workItemId === 'a'
  assert.equal(policy.rows.find(active).after.wouldLoad, true)
  await commit(loading, policy.reviewKey, 'load')
  const runtime = await library.runtime({ ...scope, workItemId: 'a' })
  await runtime.recordLoaded()
  const revoke = { endpoint: 'capability-approve', id: 'check', expectedRevision: 2, approved: false }
  const next = await preview(revoke)
  assert.equal(next.rows.find(active).activated, true)
  assert.equal(next.rows.find(active).effect, 'removed')
  await commit(revoke, next.reviewKey, 'revoke')
  await assert.rejects(runtime.revalidate(), { code: 'GRANT_DENIED' })
  assert.deepEqual((await call('capability-resolve', { scope: { ...scope, workItemId: 'a' } })).items, [])
})

test('reviewing an extension request never supplies its bindings and a changed decision requires a new review', async t => {
  const { call, preview, commit } = await fixture(t)
  const draft = await call('capability-request', { commandId: 'add', candidate: { kind: 'skill', source: 'Local', name: 'Check',
    version: '1', dependencies: [] }, permissions: ['read'], requiresRestart: false, purpose: 'View', environment: 'desk' })
  const change = { endpoint: 'capability-request-review', id: draft.id, expectedRevision: draft.revision, approved: true }
  const current = await preview(change)
  assert.equal(current.request.decision, 'pending')
  assert.deepEqual(current.rows, [])
  await assert.rejects(commit({ ...change, approved: false }, current.reviewKey, 'different'), { code: 'CAPABILITY_REVISION_CONFLICT' })
  const saved = await commit(change, current.reviewKey)
  assert.equal(saved.decision, 'approved')
  assert.deepEqual((await call('capability-list')).items[0].bindings, [{ role: 'worker', workItemId: 'a' }])
  await assert.rejects(preview(change), { code: 'CAPABILITY_REVISION_CONFLICT' })
})
