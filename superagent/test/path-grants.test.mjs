import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { test } from 'node:test'
import { assertPathGrantIn, bindPathGrantsIn, mergePathGrants, normalizePathGrants, retainedPathGrants } from '../dist/path-grants.js'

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
  assert.throws(() => normalizePathGrants(new Array(1)), { code: 'INVALID_INPUT' })
  assert.throws(() => normalizePathGrants([grant(path, new Array(1))]), { code: 'INVALID_INPUT' })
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
    assignment: structuredClone(assignment), trigger: structuredClone(trigger) }
  const tx = {
    instanceId: trigger.instanceId,
    async get(kind, id) {
      assert.equal(id, kind === 'trigger' ? trigger.id : assignment.ticketId)
      return structuredClone(records[kind])
    },
    async replace(kind, id, record) {
      assert.equal(kind, 'trigger')
      assert.equal(id, trigger.id)
      records.trigger = structuredClone(record)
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
  assert.deepEqual(await bindPathGrantsIn(tx, assignment, records.trigger), [grant(outside, ['search'])])
  await assertPathGrantIn(tx, assignment, records.trigger, 'search', outside)
  await assert.rejects(assertPathGrantIn(tx, assignment, trigger, 'search', outside), { code: 'PATH_DENIED' })
})
