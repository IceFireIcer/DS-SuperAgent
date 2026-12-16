import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { test } from 'node:test'
import { assertPathGrantIn, bindPathGrantsIn, mergePathGrants, normalizePathGrants, retainedPathGrants } from '../dist/path-grants.js'
import { WorkInputs } from '../dist/work-inputs.js'

const grant = (path, operations = ['read']) => ({ path, operations })

test('path grants normalize paths and reject duplicate, protected or malformed requests', () => {
  const path = resolve('workspace', 'docs')
  assert.deepEqual(normalizePathGrants([grant(`${path}${sep}.`, ['write', 'read'])]),
    [grant(path, ['read', 'write'])])

  assert.throws(() => normalizePathGrants([
    grant(path), grant(`${path}${sep}`, ['write']),
  ]), { code: 'INVALID_INPUT' })
  assert.throws(() => normalizePathGrants([grant(resolve('workspace', '.env'))]), { code: 'INVALID_INPUT' })
  assert.throws(() => normalizePathGrants([grant('relative/path')]), { code: 'INVALID_INPUT' })
  assert.throws(() => normalizePathGrants([grant(path, ['read', 'read'])]), { code: 'INVALID_INPUT' })
  assert.throws(() => normalizePathGrants([grant(`${path}${sep}..${sep}other`)]), { code: 'INVALID_INPUT' })
  assert.throws(() => normalizePathGrants([grant(`${path}\nwrite: other`)]), { code: 'INVALID_INPUT' })
  const sparse = []
  sparse.length = 1
  assert.throws(() => normalizePathGrants(sparse), { code: 'INVALID_INPUT' })
  assert.throws(() => normalizePathGrants([grant(path, sparse)]), { code: 'INVALID_INPUT' })
})

test('path-grant merges validate inputs, union operations and enforce the grant limit', () => {
  const path = resolve('workspace', 'docs')
  assert.deepEqual(mergePathGrants([grant(path)], [grant(path, ['write'])]), [grant(path, ['read', 'write'])])

  const eightGrants = Array.from({ length: 8 }, (_, index) => grant(resolve('workspace', `folder-${index}`)))
  const merged = mergePathGrants(eightGrants, [grant(eightGrants[0].path, ['command', 'search'])])
  assert.deepEqual(merged[0].operations, ['read', 'search', 'command'])
  assert.deepEqual(eightGrants[0].operations, ['read'])
  assert.throws(() => mergePathGrants(eightGrants, [grant(resolve('workspace', 'extra'))]), { code: 'INVALID_INPUT' })
  assert.throws(() => mergePathGrants([grant('relative/path')], []), { code: 'INVALID_INPUT' })
  assert.deepEqual(mergePathGrants(undefined, []), [])
})

function fixture() {
  const root = resolve('workspace')
  const outside = resolve('workspace-extra')
  const environment = { kind: 'local', id: 'local-a', root, fingerprint: 'first' }
  const assignment = { ticketId: 'ticket-a', id: 'assignment-a', generation: 'generation-a', state: 'running', environment }
  const trigger = { id: 'trigger-a', instanceId: 'personal', environmentId: environment.id, pathGrantVersion: 1,
    pathGrants: [grant(outside, ['read', 'write', 'search', 'command'])] }
  const records = { ticket: { id: assignment.ticketId, instanceId: trigger.instanceId, state: 'open', triggerId: trigger.id },
    assignment: structuredClone(assignment), trigger: structuredClone(trigger),
    'work-ticket': { workBriefId: 'brief-a' }, 'work-brief': { pathGrants: structuredClone(trigger.pathGrants) } }
  const recordId = kind => {
    if (kind === 'work-brief') return records['work-ticket'].workBriefId
    return kind === 'trigger' ? trigger.id : assignment.ticketId
  }
  const tx = {
    instanceId: trigger.instanceId,
    async get(kind, id) {
      assert.equal(id, recordId(kind))
      return structuredClone(records[kind])
    },
    async replace(kind, id, record) {
      assert.ok(kind === 'trigger' || kind === 'work-brief')
      assert.equal(id, recordId(kind))
      records[kind] = structuredClone(record)
      return true
    },
  }
  return { assignment, trigger, records, tx, root, outside }
}

test('a running assignment rechecks individual operations without blocking its original directory', async () => {
  const { assignment, trigger, records, tx, root, outside } = fixture()
  const check = (operation, path) => assertPathGrantIn(tx, assignment, trigger, operation, path)
  const grants = await bindPathGrantsIn(tx, assignment, trigger)
  assert.deepEqual(grants, trigger.pathGrants)
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, trigger), grants)
  for (const operation of ['read', 'write', 'search', 'command']) await check(operation, outside)
  await assert.rejects(check('read', `${outside}-sibling`), { code: 'PATH_DENIED' })
  records.trigger.pathGrants = [grant(outside)]
  await check('read', join(outside, 'kept.txt'))
  for (const operation of ['write', 'search', 'command']) {
    await assert.rejects(check(operation, outside), { code: 'PERMISSION_DENIED' })
  }
  delete records.trigger.pathGrants
  await assert.rejects(check('read', outside), { code: 'PATH_DENIED' })
  await check('write', join(root, 'inside.txt'))
  await check('write', 'inside.txt')
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, trigger), [])
})

test('preparation never widens the original turn when durable grants change', async () => {
  const { assignment, trigger, records, tx, outside } = fixture()
  trigger.pathGrants = [grant(outside, ['read', 'search'])]
  records.trigger.pathGrants = [grant(outside, ['read', 'write']), grant(resolve('another-folder'))]
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, trigger), [grant(outside)])
  await assert.rejects(assertPathGrantIn(tx, assignment, trigger, 'write', outside), { code: 'PERMISSION_DENIED' })
  await assert.rejects(assertPathGrantIn(tx, assignment, trigger, 'search', outside), { code: 'PERMISSION_DENIED' })
  await assertPathGrantIn(tx, assignment, trigger, 'read', outside)
})

test('nested grants authorize each operation independently of order and recheck the same grant on revocation', async () => {
  for (const childFirst of [false, true]) {
    const { assignment, trigger, records, tx, outside } = fixture()
    const file = join(outside, 'note.txt')
    const parent = grant(outside, ['read', 'search'])
    const child = grant(file, ['write'])
    trigger.pathGrants = childFirst ? [child, parent] : [parent, child]
    records.trigger.pathGrants = structuredClone(trigger.pathGrants)
    assert.deepEqual(await bindPathGrantsIn(tx, assignment, trigger), trigger.pathGrants)
    const check = (operation, path) => assertPathGrantIn(tx, assignment, trigger, operation, path)
    for (const operation of ['read', 'write', 'search']) await check(operation, file)
    await assert.rejects(check('write', join(outside, 'sibling.txt')), { code: 'PERMISSION_DENIED' })
    await assert.rejects(check('command', file), { code: 'PERMISSION_DENIED' })

    // Moving write access to the parent must not let this turn reuse the revoked child grant.
    records.trigger.pathGrants = [grant(outside, ['read', 'write']), grant(file, ['search'])]
    await assert.rejects(check('write', file), { code: 'PERMISSION_DENIED' })
    await assert.rejects(check('search', file), { code: 'PERMISSION_DENIED' })
    await check('read', file)
  }
})

test('a saved path authorization cannot be rebound after a direction, assignment or local environment change', async () => {
  for (const change of [
    state => { state.ticket.state = 'ended' },
    state => { state.ticket.constraint = { kind: 'stopped' } },
    state => { state.ticket.directionVersion = 2 },
    state => { state.trigger.instanceId = 'another-instance' },
    state => { state.assignment.state = 'ended' },
    state => { state.assignment.id = 'assignment-b' },
    state => { state.assignment.generation = 'generation-b' },
    state => { state.assignment.environment.kind = 'remote' },
    state => { state.assignment.environment.id = 'local-b' },
    state => { state.assignment.environment.root = resolve('another-root') },
    state => { state.assignment.environment.fingerprint = 'replacement' },
  ]) {
    const { assignment, trigger, records, tx, outside } = fixture()
    assert.equal((await bindPathGrantsIn(tx, assignment, trigger)).length, 1)
    change(records)
    await assert.rejects(assertPathGrantIn(tx, assignment, trigger, 'read', outside), { code: 'PATH_DENIED' })
    assert.deepEqual(await bindPathGrantsIn(tx, records.assignment, records.trigger), [])
  }
})

test('an attention answer can retain only its own assignment and direction, then bind newly approved access', async () => {
  const { assignment, trigger, records, tx, outside } = fixture()
  await bindPathGrantsIn(tx, assignment, trigger)
  const waiting = { ...assignment, state: 'ended' }
  assert.deepEqual(retainedPathGrants(records.trigger, 1, waiting), trigger.pathGrants)
  assert.equal(retainedPathGrants(records.trigger, 2, waiting), undefined)
  assert.equal(retainedPathGrants(records.trigger, 1, { ...waiting, generation: 'other' }), undefined)
  records.ticket.directionVersion = 2
  records.trigger.pathGrantVersion = 2
  records.trigger.pathGrants = [grant(outside, ['search'])]
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, records.trigger, 2), [grant(outside, ['search'])])
  await assertPathGrantIn(tx, assignment, records.trigger, 'search', outside, 2)
  await assert.rejects(assertPathGrantIn(tx, assignment, trigger, 'search', outside), { code: 'PATH_DENIED' })
})

test('a queued input cannot claim or use a later direction even after that direction has bound', async () => {
  const { assignment, records, tx, outside, root } = fixture()
  records.ticket.directionVersion = 3
  records.trigger.pathGrantVersion = 3
  const latest = structuredClone(records.trigger)
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, latest, 2), [])
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, latest), [])
  assert.equal(records.trigger.pathGrantBinding, undefined)
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, latest, 3), latest.pathGrants)
  for (const operation of latest.pathGrants[0].operations) {
    await assert.rejects(assertPathGrantIn(tx, assignment, latest, operation, outside, 2), { code: 'PATH_DENIED' })
    await assertPathGrantIn(tx, assignment, latest, operation, outside, 3)
  }
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, latest, 2), [])
  await assertPathGrantIn(tx, assignment, latest, 'write', join(root, 'local.txt'), 2)
  await assertPathGrantIn(tx, assignment, latest, 'read', outside)
})

test('only the exact new approval can move once when the answering assignment changes before delivery', async () => {
  for (const change of ['same', 'assignment', 'generation', 'declined', 'revoked']) {
    const { assignment, records, tx, outside } = fixture()
    const original = [grant(outside, ['read', 'write'])]
    records.trigger.pathGrants = original
    await bindPathGrantsIn(tx, assignment, records.trigger, 1)
    records.assignment.state = 'ended'
    records.ticket.directionVersion = 2
    const inputs = new WorkInputs(undefined, tx.instanceId, { allowedActorIds: ['alice'] })
    const approved = [grant(outside, ['read', 'search'])]
    await inputs.applyAttentionPathGrants(tx, { ticketId: assignment.ticketId, previousDirectionVersion: 1,
      directionVersion: 2, ...(change === 'declined' ? {} : { grants: approved }) })
    const snapshot = structuredClone(records.trigger)
    if (change === 'generation') records.assignment.generation = 'generation-b'
    else if (change !== 'same') records.assignment.id = 'assignment-b'
    records.assignment.state = 'running'
    if (change === 'revoked') records.trigger.pathGrants = original
    const current = records.assignment
    assert.deepEqual(await bindPathGrantsIn(tx, current, snapshot, 1), [])
    await assert.rejects(assertPathGrantIn(tx, current, snapshot, 'read', outside, 2), { code: 'PATH_DENIED' })
    let expected = approved
    if (change === 'same') expected = [grant(outside, ['read', 'write', 'search'])]
    if (change === 'declined') expected = []
    if (change === 'revoked') expected = [grant(outside)]
    assert.deepEqual(await bindPathGrantsIn(tx, current, snapshot, 2), expected, change)
    assert.deepEqual(records.trigger.pathGrants ?? [], expected, change)
    assert.deepEqual(records['work-brief'].pathGrants ?? [], expected, change)
    assert.equal(records.trigger.pathGrantBinding.pendingApproval, undefined)
    assert.deepEqual(await bindPathGrantsIn(tx, current, snapshot, 2), expected)
    if (change !== 'same') {
      await assert.rejects(assertPathGrantIn(tx, current, snapshot, 'write', outside, 2),
        { code: expected.length ? 'PERMISSION_DENIED' : 'PATH_DENIED' })
    }
    for (const operation of expected[0]?.operations ?? []) await assertPathGrantIn(tx, current, snapshot, operation, outside, 2)
    records.assignment = { ...current, generation: 'generation-c' }
    assert.deepEqual(await bindPathGrantsIn(tx, records.assignment, records.trigger, 2), [])
  }
})
