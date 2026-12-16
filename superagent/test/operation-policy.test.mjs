import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nativeContext } from '../dev/native-mock.mjs'
import { createProductHost, CoreError } from '../dist/index.js'
import { OperationPolicy, operationFields, operationFingerprint, operationRequestOf } from '../dist/operation-policy.js'
import { SqliteStorage } from '../dist/storage.js'

const instanceId = 'private'
const request = (overrides = {}) => ({ operationId: 'comment-1', capability: 'github', resource: 'owner/repo', action: 'comment',
  workspaceId: 'workspace-1', projectId: 'project-1', workItemId: 'work-1', ticketId: 'ticket-1', assignmentId: 'assignment-1',
  generation: 'generation-1', deviceId: 'desktop-1', params: { body: 'Reviewed.' }, ...overrides })
const required = { code: 'OPERATION_APPROVAL_REQUIRED' }
const denied = { code: 'OPERATION_NOT_AUTHORIZED' }
const stale = { code: 'OPERATION_APPROVAL_STALE' }
const project = { level: 'project', targetId: 'project-1' }
const github = { capability: 'github', resource: 'owner/repo', action: 'comment' }
const environment = { capability: 'environment', resource: 'env-local' }

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'operation-policy-'))
  const databasePath = join(root, 'state.sqlite')
  const storage = await SqliteStorage.open(databasePath)
  t.after(async () => {
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  const policy = new OperationPolicy(storage, instanceId)
  const call = (endpoint, payload = {}) => policy.dispatch(endpoint, { instanceId, ...payload })
  const save = fields => call('operation-policy-save', { commandId: randomUUID(), expectedRevision: 0,
    level: 'global', decision: 'allow', ...github, ...fields })
  const decide = (approvalId, approved, reusable = false) => call('operation-approval-decide', {
    commandId: randomUUID(), approvalId, approved, reusable,
  })
  const approvals = async () => (await call('operation-approval-list')).approvals
  const stored = () => storage.transaction(instanceId, tx => tx.scan('operation-policy', { limit: 100 }))
  return { policy, call, save, decide, approvals, stored, databasePath, root }
}

test('five scopes intersect capability, resource and action and report the limiting rule', async t => {
  const { policy, save, call, decide, approvals } = await fixture(t)
  assert.deepEqual(operationFields['operation-policy-list'], ['instanceId'])
  await save({ id: 'global', resource: '*' })
  await save({ id: 'workspace', level: 'workspace', targetId: 'workspace-1' })
  await save({ id: 'repository', ...project })
  await save({ id: 'work', level: 'work', targetId: 'work-1' })
  await save({ id: 'one', level: 'operation', targetId: 'comment-1', decision: 'confirm' })
  const pending = await call('operation-authorization', { request: request() })
  assert.equal(pending.decision, 'confirm')
  assert.equal(pending.requiresApproval, true)
  assert.deepEqual(pending.rules.map(rule => rule.level), ['global', 'workspace', 'project', 'work', 'operation'])
  const calls = []
  const perform = checked => calls.push(checked)
  await assert.rejects(policy.execute(request(), perform), required)
  await assert.rejects(policy.execute(request(), perform), required)
  const [first] = await approvals()
  assert.equal((await approvals()).length, 1)
  assert.equal(first.status, 'pending')
  await decide(first.id, true)
  assert.equal((await policy.authorize(request())).decision, 'allow')
  assert.equal((await policy.authorize(request({ params: { body: 'Changed.' } }))).decision, 'confirm')
  await call('operation-approval-revoke', { commandId: 'revoke', approvalId: first.id })
  await assert.rejects(policy.execute(request(), perform), required)
  const next = (await approvals()).find(item => item.status === 'pending')
  const change = { id: 'repository', ...project, expectedRevision: 1, decision: 'deny', commandId: 'tighten' }
  const saved = await save(change)
  assert.equal(saved.decision, 'deny')
  assert.deepEqual(await save(change), saved)
  await assert.rejects(save({ ...change, decision: 'allow' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(save({ ...change, commandId: 'late' }), { code: 'CONFIG_REVISION_CONFLICT' })
  await assert.rejects(decide(next.id, true), stale)
  const redirected = request({ mode: 'autonomous', deviceId: 'remote', role: 'owner', memory: 'allow' })
  await assert.rejects(policy.execute(redirected, perform), error => error.code === denied.code && /project policy repository/u.test(error.message))
  assert.equal((await policy.authorize(redirected)).decision, 'deny')
  await assert.rejects(call('operation-approval-decide', { commandId: 'forbidden', request: redirected, approved: true }), denied)
  assert.deepEqual(calls, [])
  await assert.rejects(call('operation-policy-list', { instanceId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('trusted native calls preserve existing checks without policy writes and respect scoped allow lists', async t => {
  const { policy, save, stored } = await fixture(t)
  const events = []
  const perform = checked => { events.push(checked.action); return 'native' }
  const read = request({ ...environment, operationId: 'read', action: 'read' })
  assert.deepEqual(operationRequestOf({ operationId: 'a', ...github }), { operationId: 'a', ...github, params: {}, risk: 'low' })
  assert.equal(await policy.enforceConfigured(read, perform, () => { events.push('checked') }), 'native')
  assert.deepEqual((await stored()).items, [])
  await assert.rejects(policy.execute(read, perform), denied)
  await save({ ...project, targetId: 'other' })
  await save({ ...project, enabled: false, decision: 'deny' })
  const before = await stored()
  await policy.enforceConfigured(read, perform)
  assert.deepEqual(await stored(), before)
  for (const action of ['read', 'test', 'write']) await save({ ...environment, action })
  await save({ ...environment, ...project, action: '*' })
  await save({ ...environment, ...project, action: 'commit' })
  for (const action of ['read', 'read', 'test', 'write']) await policy.enforceConfigured({ ...read, action, operationId: action }, perform)
  for (const fields of [{ action: 'commit' }, { action: 'shell' }, { resource: 'env-other' }, { capability: 'github' }]) {
    const outside = { ...read, ...fields, operationId: randomUUID() }
    await assert.rejects(policy.enforceConfigured(outside, perform), denied)
    const auth = await policy.authorize(outside)
    assert.equal(auth.reason, 'outside-scope')
    assert.ok(auth.rules.some(rule => rule.level === 'global' && !rule.matched))
  }
  await assert.rejects(policy.enforceConfigured({ ...read, mode: 'review' }, perform), required)
  assert.deepEqual(events, ['checked', 'read', 'read', 'read', 'read', 'test', 'write'])
})

test('full long and sensitive parameters are bound to a single decision and excluded from stored records', async t => {
  const { policy, save, approvals, decide, stored, call } = await fixture(t)
  await save({ ...project, reusable: true })
  const prefix = 'a'.repeat(18000)
  const params = { body: `${prefix}b`, credential: { reference: 'synthetic-A' } }
  const input = request({ params })
  const calls = []
  const perform = checked => calls.push(checked.params)
  await assert.rejects(policy.enforceConfigured(input, perform), required)
  const [pending] = await approvals()
  assert.equal(pending.fingerprint, operationFingerprint(input))
  assert.equal(pending.canReuse, true)
  assert.equal(pending.request.params, undefined)
  const command = { commandId: 'approve', approvalId: pending.id, approved: true, reusable: true }
  const accepted = await call('operation-approval-decide', command)
  assert.equal(accepted.approval.reusable, true)
  assert.deepEqual(await call('operation-approval-decide', command), accepted)
  await assert.rejects(decide(pending.id, false), stale)
  await policy.enforceConfigured(input, perform)
  assert.deepEqual(calls, [params])
  for (const replacement of [{ ...params, body: `${prefix}c` }, { ...params, credential: { reference: 'synthetic-B' } }]) {
    const changed = request({ params: replacement, operationId: randomUUID() })
    assert.notEqual(operationFingerprint(request({ params: replacement })), pending.fingerprint)
    await assert.rejects(policy.enforceConfigured(changed, perform), required)
  }
  await assert.rejects(policy.enforceConfigured({ ...input, params: { ...params, body: `${prefix}d` } }, perform), required)
  await assert.rejects(policy.enforceConfigured({ ...input, operationId: 'repeat-old' }, perform), required)
  assert.equal((await approvals()).find(item => item.id === pending.id).stale, true)
  assert.equal(calls.length, 1)
  assert.doesNotMatch(JSON.stringify(await stored()), /synthetic-|a{100}/u)
})

for (const operation of [github, { ...environment, action: 'push' }]) {
  test(`${operation.action} requires first confirmation and an explicit project rule for identical repeats`, async t => {
    const { policy, save, call, approvals, decide } = await fixture(t)
    await save(operation)
    await assert.rejects(save({ ...operation, reusable: true }), { code: 'INVALID_INPUT' })
    const initial = request(operation)
    const calls = []
    const perform = checked => calls.push(checked.operationId)
    await assert.rejects(policy.enforceConfigured(initial, perform), required)
    const [single] = await approvals()
    assert.equal(single.canReuse, false)
    await decide(single.id, true)
    await policy.enforceConfigured(initial, perform)
    await assert.rejects(policy.enforceConfigured(initial, perform), required)
    const rule = await save({ ...operation, ...project, reusable: true })
    await assert.rejects(policy.enforceConfigured(initial, perform), required)
    const pending = (await approvals()).find(item => item.status === 'pending' && !item.stale)
    const { approval } = await decide(pending.id, true, true)
    assert.equal(approval.reusable, true)
    await policy.enforceConfigured(initial, perform)
    const repeat = { ...initial, operationId: 'repeat' }
    await policy.enforceConfigured(repeat, perform)
    for (const mismatch of [{ projectId: 'other' }, { assignmentId: 'new' }, { generation: 'new' }, { deviceId: 'new' }, { workItemId: 'other' }]) {
      await assert.rejects(policy.enforceConfigured({ ...repeat, ...mismatch, operationId: randomUUID() }, perform), required)
    }
    await call('operation-approval-revoke', { commandId: 'withdraw', approvalId: approval.id })
    await assert.rejects(policy.enforceConfigured(repeat, perform), required)
    const later = (await approvals()).find(item => item.operationId === 'repeat')
    await decide(later.id, true, true)
    await call('operation-policy-delete', { commandId: 'remove', id: rule.id, expectedRevision: 1 })
    await save({ ...project, ...operation, reusable: true, id: rule.id })
    await assert.rejects(policy.enforceConfigured(repeat, perform), required)
    assert.deepEqual(calls, [initial.operationId, initial.operationId, 'repeat'])
  })
}

test('a controlled adapter only runs after revalidation and never replays a rejected, used or uncertain operation', async t => {
  const { policy, save, call, approvals, decide } = await fixture(t)
  await save({ action: '*' })
  const high = request({ action: 'deploy', risk: 'low', mode: 'autonomous', operationId: 'production' })
  const other = request({ action: 'delete-data', operationId: 'delete' })
  let calls = 0
  const perform = () => ++calls
  for (const item of [high, other]) await assert.rejects(policy.execute(item, perform), required)
  const pending = await approvals()
  const production = pending.find(item => item.operationId === 'production')
  assert.equal(production.reason, 'high-risk-confirmation')
  const deletion = pending.find(item => item.operationId === 'delete')
  await decide(deletion.id, false)
  await decide(production.id, true)
  await assert.rejects(policy.execute(other, perform), denied)
  await assert.rejects(policy.execute(high, perform, async (tx, checked, authorization) => {
    assert.equal(tx.instanceId, instanceId)
    assert.equal(authorization.approval.id, production.id)
    assert.equal(checked.generation, 'generation-1')
    throw new CoreError('STALE_ASSIGNMENT', 'Worker generation changed.')
  }), { code: 'STALE_ASSIGNMENT' })
  assert.equal(calls, 0)
  assert.equal(await policy.execute(high, perform), 1)
  await assert.rejects(policy.execute(high, perform), { code: 'OPERATION_ALREADY_EXECUTED' })
  const again = { ...high, operationId: 'next' }
  await assert.rejects(policy.execute(again, perform), required)
  await call('operation-approval-decide', { commandId: 'next', request: again, approved: true })
  await assert.rejects(policy.execute(again, () => {
    calls++
    throw new CoreError('EXTERNAL_OUTCOME_UNKNOWN', 'The substitute lost its receipt.')
  }), { code: 'EXTERNAL_OUTCOME_UNKNOWN' })
  await assert.rejects(policy.execute(again, perform), { code: 'OPERATION_OUTCOME_UNKNOWN' })
  assert.equal(calls, 2)
})

test('local Host settings decide a blocked adapter request by ID across connections and reject remote clients', async t => {
  const { root, databasePath, policy } = await fixture(t)
  const native = await nativeContext(join(root, 'sessions'), () => assert.fail('Policy settings invoked a model.'))
  const host = await createProductHost(native, { instanceId, databasePath, actorId: 'alice',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  try {
    const call = (endpoint, data = {}, client) => host.dispatch(endpoint, { instanceId, ...data }, client)
    await call('operation-policy-save', { commandId: 'project', expectedRevision: 0, ...project, ...github, decision: 'allow' })
    let calls = 0
    const perform = () => ++calls
    await assert.rejects(policy.enforceConfigured(request(), perform), required)
    const [pending] = (await call('operation-policy-list')).approvals
    const decision = { commandId: 'local', approvalId: pending.id, approved: true, reusable: false }
    const client = { id: 'remote', grants: [{ instanceId, capabilities: ['read', 'command'] }] }
    await assert.rejects(call('operation-approval-list', {}, client), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(call('operation-approval-decide', decision, client), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(call('operation-receipt-list', {}, client), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(call('operation-receipt-decide', { commandId: 'remote-decision', operationId: 'comment-1',
      decision: 'stop', expectedRevision: 1 }, client), { code: 'SOURCE_NOT_AUTHORIZED' })
    assert.equal(calls, 0)
    await call('operation-approval-decide', decision)
    assert.equal(await policy.enforceConfigured(request(), perform), 1)
    assert.equal((await call('operation-approval-list')).approvals[0].status, 'used')
  } finally {
    await host.close()
    await native.fiber.dispose()
  }
})

test('a lost adapter receipt is verified by its original identity across restart with one dispatch and one approval', async t => {
  const { policy, save, call, approvals, decide, databasePath } = await fixture(t)
  await save({ id: 'deployment-rule', action: 'deploy' })
  const input = request({ operationId: 'deploy-42', action: 'deploy', params: { body: 'private-deployment-input' } })
  const sent = []
  const send = async checked => {
    sent.push(checked.operationId)
    throw new Error('The platform accepted the operation but the response was lost.')
  }
  await assert.rejects(policy.execute(input, send), required)
  const [approval] = await approvals()
  await decide(approval.id, true)
  await assert.rejects(policy.execute(input, send), /response was lost/u)
  const [uncertain] = (await call('operation-receipt-list', { ticketId: input.ticketId })).receipts
  assert.equal(uncertain.state, 'unknown')
  assert.equal(uncertain.approvalId, approval.id)
  assert.deepEqual(uncertain.ruleIds, ['deployment-rule'])
  assert.equal(uncertain.attempts, 1)
  assert.equal(uncertain.fingerprint, operationFingerprint(input))
  assert.deepEqual((await call('operation-receipt-list', { ticketId: 'other' })).receipts, [])
  const hold = { commandId: 'hold-42', operationId: input.operationId, expectedRevision: uncertain.revision, decision: 'hold' }
  const held = await call('operation-receipt-decide', hold)
  assert.deepEqual(await call('operation-receipt-decide', hold), held)
  await assert.rejects(call('operation-receipt-decide', { ...hold, decision: 'stop' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(call('operation-receipt-decide', { ...hold, commandId: 'stale-42', decision: 'recheck' }),
    { code: 'CONFIG_REVISION_CONFLICT' })
  await assert.rejects(call('operation-receipt-decide', { ...hold, commandId: 'invent-proof', expectedRevision: held.revision,
    decision: 'applied' }), { code: 'INVALID_INPUT' })
  const reopened = await SqliteStorage.open(databasePath)
  try {
    const recovered = new OperationPolicy(reopened, instanceId)
    let queries = 0
    const inspect = checked => {
      queries++
      assert.equal(checked.operationId, input.operationId)
      return { type: 'success', receipt: { id: 'remote-42', response: 'private-receipt-text' } }
    }
    await assert.rejects(recovered.reconcile(input, inspect), { code: 'OPERATION_BLOCKED' })
    await assert.rejects(recovered.reconcile({ ...input, deviceId: 'other' }, inspect), { code: 'IDENTITY_CONFLICT' })
    await assert.rejects(recovered.execute(input, send), { code: 'OPERATION_OUTCOME_UNKNOWN' })
    assert.equal(queries, 0)
    await call('operation-receipt-decide', { ...hold, commandId: 'check-42', expectedRevision: held.revision, decision: 'recheck' })
    const unavailable = await recovered.reconcile(input, () => { throw new Error('private-provider-error') })
    assert.equal(unavailable.state, 'unknown')
    const completed = await recovered.reconcile(input, inspect)
    assert.equal(completed.state, 'applied')
    assert.equal(completed.externalReceipt.kind, 'adapter')
    assert.match(completed.externalReceipt.digest, /^[a-f0-9]{64}$/u)
    assert.deepEqual(await recovered.reconcile(input, inspect), completed)
    await assert.rejects(recovered.execute(input, send), { code: 'OPERATION_ALREADY_EXECUTED' })
    assert.equal(queries, 1)
    assert.deepEqual(sent, [input.operationId])
    const settings = await call('operation-policy-list')
    assert.deepEqual(settings.receipts, [completed])
    assert.doesNotMatch(JSON.stringify(settings), /private-deployment-input|private-provider-error|private-receipt-text/u)
  } finally { await reopened.close() }
})

test('only verified non-execution releases a retry and every attempt rechecks the current authorization', async t => {
  const { policy, save, call } = await fixture(t)
  const input = request({ ...environment, operationId: 'verify-build', action: 'test' })
  const rule = { id: 'test-rule', ...environment, action: 'test' }
  await save(rule)
  const calls = []
  const perform = checked => {
    calls.push(checked.operationId)
    return { type: 'transient' }
  }
  await policy.execute(input, perform)
  await assert.rejects(policy.execute(input, perform), { code: 'OPERATION_OUTCOME_UNKNOWN' })
  const unknown = await policy.reconcile(input, () => ({ type: 'unknown' }))
  assert.equal(unknown.state, 'unknown')
  const verified = await policy.reconcile(input, () => ({ type: 'not-applied' }))
  assert.equal(verified.lastVerifiedAttempt, 1)
  await save({ ...rule, expectedRevision: 1, decision: 'deny' })
  await assert.rejects(policy.execute(input, perform), denied)
  await save({ ...rule, expectedRevision: 2 })
  for (const attempt of [2, 3]) {
    await policy.execute(input, perform)
    const checked = await policy.reconcile(input, () => ({ type: 'not-applied' }))
    assert.equal(checked.lastVerifiedAttempt, attempt)
  }
  await assert.rejects(policy.execute(input, perform), { code: 'OPERATION_RETRY_EXHAUSTED' })
  const [final] = (await call('operation-receipt-list')).receipts
  assert.equal(final.attempts, 3)
  assert.deepEqual(calls, [input.operationId, input.operationId, input.operationId])
})

test('a verified high-risk retry requires a fresh single-use decision and a revoked policy prevents further queries', async t => {
  const { policy, save, approvals, decide } = await fixture(t)
  const rule = { id: 'publish', action: 'publish-pr' }
  const input = request({ action: 'publish-pr' })
  await save(rule)
  let attempts = 0
  const perform = () => { attempts++; return { type: 'unknown' } }
  for (const attempt of [1, 2]) {
    await assert.rejects(policy.execute(input, perform), required)
    const pending = (await approvals()).find(item => item.status === 'pending')
    await decide(pending.id, true)
    await policy.execute(input, perform)
    assert.equal(attempts, attempt)
    if (attempt === 1) await policy.reconcile(input, () => ({ type: 'not-applied' }))
  }
  await save({ ...rule, expectedRevision: 1, decision: 'deny' })
  let queries = 0
  await assert.rejects(policy.reconcile(input, () => { queries++; return { type: 'not-applied' } }), denied)
  assert.equal(queries, 0)
  assert.equal((await approvals()).filter(item => item.status === 'used').length, 2)
})
