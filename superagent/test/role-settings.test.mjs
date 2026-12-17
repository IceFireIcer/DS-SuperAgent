import assert from 'node:assert/strict'
import { test } from 'node:test'
import { roleSettingsActivity } from '../src/role-settings.ts'

test('only the newest recorded use of each running session is marked active', () => {
  const queried = []
  const agents = { get(id) {
    queried.push(id)
    if (id === 'closed') return undefined
    return { status: id === 'idle' ? 'idle' : 'running' }
  } }
  const context = { get: name => name === 'agents' ? agents : undefined }
  const uses = ['main', 'idle', 'worker', 'main', 'closed', 'worker'].map((sessionId, index) => ({ id: `use-${index}`, sessionId }))
  const before = Date.now()
  const result = roleSettingsActivity(context, uses)
  assert.deepEqual(queried, ['main', 'idle', 'worker', 'closed'])
  assert.deepEqual(result.runningUseIds, ['use-0', 'use-2'])
  assert.ok(result.activityObservedAt >= before && result.activityObservedAt <= Date.now())
})

test('missing public session registry leaves activity unknown', () => {
  assert.deepEqual(roleSettingsActivity({ get: () => undefined }, [{ sessionId: 'main', id: 'use' }]), {})
})
