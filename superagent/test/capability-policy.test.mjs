import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planCapabilities, policyOf } from '../dist/capability-policy.js'

const scope = { role: 'worker', workItemId: 'work-1', environmentId: 'env-1' }
const skill = (id, name, extra = {}) => ({ id, name, revision: 1, definition: { kind: 'skill', instructions: `${name} instructions` },
  approved: true, bindings: [scope], policies: [], ...extra })
const context = (extra = {}) => ({ ...scope, environmentKind: 'local', workspaceIds: ['workspace-1'], projectIds: ['project-1'], ...extra })

test('capability policies validate all five levels and reject ambiguous targets', () => {
  assert.deepEqual(policyOf({ level: 'global', mode: 'auto' }), { level: 'global', mode: 'auto' })
  assert.deepEqual(policyOf({ level: 'workspace', targetId: 'workspace-1', mode: 'always' }),
    { level: 'workspace', targetId: 'workspace-1', mode: 'always' })
  assert.deepEqual(policyOf({ level: 'project', targetId: 'project-1', mode: 'manual' }),
    { level: 'project', targetId: 'project-1', mode: 'manual' })
  assert.deepEqual(policyOf({ level: 'role', targetId: 'worker', mode: 'auto' }),
    { level: 'role', targetId: 'worker', mode: 'auto' })
  assert.deepEqual(policyOf({ level: 'work', targetId: 'work-1', workItemId: 'work-1', mode: 'task' }),
    { level: 'work', targetId: 'work-1', workItemId: 'work-1', mode: 'task' })
  assert.throws(() => policyOf({ level: 'global', targetId: 'workspace-1', mode: 'auto' }), { code: 'INVALID_INPUT' })
  assert.throws(() => policyOf({ level: 'role', targetId: 'worker', mode: 'task' }), { code: 'INVALID_INPUT' })
  assert.throws(() => policyOf({ level: 'work', targetId: 'work-1', mode: 'task', workItemId: 'work-2' }), { code: 'INVALID_INPUT' })
  assert.throws(() => policyOf({ level: 'global', mode: 'manual', workItemId: 'work-1' }), { code: 'INVALID_INPUT' })
})

test('a pre-policy binding still loads on its original scope until an explicit policy is set', () => {
  const legacy = skill('legacy', 'Legacy')
  delete legacy.policies
  assert.deepEqual(planCapabilities([legacy], context()).loaded, [legacy])
  assert.deepEqual(planCapabilities([legacy], context({ environmentId: 'env-2' })).loaded, [])
  legacy.policies = [{ level: 'global', mode: 'auto' }]
  assert.deepEqual(planCapabilities([legacy], context()).loaded, [])
})

test('automatic mode loads on demand by name or by requested ID', () => {
  const item = skill('skill-review', 'Review receipts')
  const idle = planCapabilities([item], context())
  assert.deepEqual(idle.loaded, [])
  assert.equal(idle.statuses[0].installed, true)
  assert.equal(idle.statuses[0].enabled, true)
  assert.equal(idle.statuses[0].authorized, true)
  assert.equal(idle.statuses[0].discoverable, true)
  assert.equal(idle.statuses[0].loaded, false)
  assert.equal(idle.statuses[0].reason, 'on-demand')

  const selected = planCapabilities([item], context({ requestedIds: ['skill-review'] }))
  assert.deepEqual(selected.loaded.map(entry => entry.id), ['skill-review'])
  assert.equal(selected.statuses[0].loaded, true)
  assert.equal(selected.statuses[0].demand, 'requested')
  assert.deepEqual(planCapabilities([item], context({ query: 'Please review receipts' })).loaded, [item])
})

test('disabled, always, manual and task policies compose as restrictions', () => {
  const always = skill('always', 'Always', { policies: [{ level: 'global', mode: 'always' }] })
  const disabled = skill('disabled', 'Disabled', { policies: [{ level: 'global', mode: 'disabled' }] })
  const manual = skill('manual', 'Manual', { policies: [{ level: 'role', targetId: 'worker', mode: 'manual' }] })
  const task = skill('task', 'Task', { policies: [{ level: 'work', targetId: 'work-1', workItemId: 'work-1', mode: 'task' }] })
  const result = planCapabilities([always, disabled, manual, task], context())
  assert.deepEqual(result.loaded.map(entry => entry.id), ['always', 'task'])
  assert.equal(result.statuses.find(item => item.id === 'disabled').enabled, false)
  assert.equal(result.statuses.find(item => item.id === 'disabled').reason, 'disabled')
  assert.equal(result.statuses.find(item => item.id === 'disabled').discoverable, false)
  assert.equal(result.statuses.find(item => item.id === 'manual').reason, 'manual')
  assert.equal(result.statuses.find(item => item.id === 'manual').discoverable, false)
  assert.equal(result.statuses.find(item => item.id === 'task').demand, 'task')

  assert.deepEqual(planCapabilities([manual], context({ requestedIds: ['manual'], query: 'Manual' })).loaded, [])
  const explicit = planCapabilities([manual], context({ userSelectedIds: ['manual'] }))
  assert.deepEqual(explicit.loaded.map(entry => entry.id), ['manual'])
  const otherWork = planCapabilities([task], context({ workItemId: 'work-2' }))
  assert.equal(otherWork.statuses[0].discoverable, false)
  assert.equal(otherWork.statuses[0].reason, 'different-work')
})

test('workspace, project, role and work policies all contribute to the effective decision', () => {
  const item = skill('layered', 'Layered', { policies: [
    { level: 'workspace', targetId: 'workspace-1', mode: 'always' },
    { level: 'project', targetId: 'project-1', mode: 'auto' },
    { level: 'role', targetId: 'worker', mode: 'auto' },
    { level: 'work', targetId: 'work-1', mode: 'auto' },
  ] })
  const enabled = planCapabilities([item], context())
  assert.equal(enabled.statuses[0].loaded, true)
  assert.equal(enabled.statuses[0].policies.length, 4)
  const unrelated = planCapabilities([item], context({ workspaceIds: [], projectIds: [] }))
  assert.equal(unrelated.statuses[0].loaded, false)
  assert.equal(unrelated.statuses[0].reason, 'on-demand')
  item.policies.push({ level: 'global', mode: 'disabled' })
  const disabled = planCapabilities([item], context({ userSelectedIds: ['layered'] }))
  assert.equal(disabled.statuses[0].reason, 'disabled')
  assert.deepEqual(disabled.loaded, [])
})

test('approval, binding, environment and credential checks stay separate from policy state', () => {
  const unapproved = skill('unapproved', 'Unapproved', { approved: false })
  const unbound = skill('unbound', 'Unbound', { bindings: [] })
  const mcp = skill('mcp', 'MCP', { definition: { kind: 'mcp', tool: {
    serverName: 'review', toolName: 'check', url: 'https://example.test/mcp', resourceId: 'resource-1',
  } } })
  const noCredential = planCapabilities([mcp], context())
  assert.equal(noCredential.statuses[0].authorized, false)
  assert.equal(noCredential.statuses[0].reason, 'credential')
  const remote = planCapabilities([mcp], context({ environmentKind: 'remote' }), new Map([['mcp', { grantId: 'grant-1', resourceRevision: 2 }]]))
  assert.equal(remote.statuses[0].reason, 'environment')
  const active = planCapabilities([mcp], context({ requestedIds: ['mcp'] }), new Map([['mcp', { grantId: 'grant-1', resourceRevision: 2 }]]))
  assert.equal(active.statuses[0].loaded, true)
  assert.equal(active.statuses[0].credential.resourceRevision, 2)
  assert.equal(planCapabilities([unapproved, unbound], context()).statuses.find(item => item.id === 'unapproved').reason, 'approval')
  assert.equal(planCapabilities([unapproved, unbound], context()).statuses.find(item => item.id === 'unbound').reason, 'binding')
})

test('a bundle can carry selection and binding without bypassing member approval or credentials', () => {
  const member = skill('member', 'Member', { bindings: [] })
  const bundle = skill('bundle', 'Bundle', { definition: { kind: 'bundle', members: ['member'] },
    policies: [{ level: 'global', mode: 'always' }] })
  const selected = planCapabilities([member, bundle], context())
  assert.deepEqual(selected.loaded.map(entry => entry.id), ['member'])
  assert.equal(selected.statuses.find(item => item.id === 'member').bundleId, 'bundle')
  assert.equal(selected.statuses.find(item => item.id === 'bundle').loaded, true)

  const blocked = planCapabilities([member, { ...bundle, revision: 2, bindings: [], policies: [{ level: 'global', mode: 'always' }] }], context())
  assert.equal(blocked.statuses.find(item => item.id === 'member').reason, 'binding')
  const unapprovedMember = planCapabilities([{ ...member, approved: false }, bundle], context())
  assert.equal(unapprovedMember.loaded.length, 0)
  assert.equal(unapprovedMember.statuses.find(item => item.id === 'member').reason, 'approval')
  for (const mode of ['manual', 'disabled']) {
    const restricted = { ...member, policies: [{ level: 'global', mode }] }
    assert.deepEqual(planCapabilities([restricted, bundle], context({ userSelectedIds: ['bundle'] })).loaded, [])
  }
  const elsewhere = { ...member, bindings: [{ ...scope, environmentId: 'env-2' }] }
  assert.deepEqual(planCapabilities([elsewhere, bundle], context()).loaded, [])
})

test('a capability exceeding the window is skipped without starving smaller selections', () => {
  const item = skill('large', 'Large', { definition: { kind: 'skill', instructions: 'x'.repeat(1000) }, policies: [{ level: 'global', mode: 'always' }] })
  const result = planCapabilities([item], context({ budgetTokens: 1 }))
  assert.deepEqual(result.loaded, [])
  assert.equal(result.statuses[0].reason, 'budget')
  const small = skill('small', 'Small')
  assert.deepEqual(planCapabilities([item, small], context({ budgetTokens: 30, requestedIds: [small.id] })).loaded, [small])
})
