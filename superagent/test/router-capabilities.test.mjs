import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine } from '../dist/index.js'
import { resolveRouterCapabilities } from '../dist/router-capabilities.js'
import { SqliteStorage } from '../dist/storage.js'

const instanceId = 'personal'
const source = { kind: 'desktop', sourceInstanceId: 'desktop', actorId: 'owner' }
const binding = { routerSessionId: 'logical', sessionId: 'physical', generation: 3, workBriefId: 'brief' }
const environment = { id: 'desk', kind: 'local', root: 'workspace' }
const workspace = { instanceId, workspaceId: 'workspace-1', projectId: 'project-1', environmentId: 'desk', environment }
const brief = { instanceId, id: 'brief', mainId: 'main', routerSessionId: binding.routerSessionId, configurationRevision: 1,
  workspace, target: 'local-only', environmentId: 'desk', capabilities: ['mcp'], authorization: source }

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ds-router-capabilities-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const engine = new Engine(storage, instanceId, { ...source, allowedActorIds: [source.actorId] })
  t.after(async () => { await engine.shutdown(); await storage.close(); await rm(directory, { recursive: true, force: true }) })
  const library = engine.configureCapabilityLibrary()
  const config = await engine.getRoleConfig()
  config.roles.router = { ...config.roles.router, instructions: 'Original route {{goal}}.', skills: ['route-hint'] }
  const transaction = operation => storage.transaction(instanceId, operation)
  await transaction(async tx => {
    await tx.insert('work-router-state', binding.routerSessionId, binding)
    await tx.insert('work-brief', brief.id, brief)
    for (const id of ['a', 'b']) {
      const ticketId = `ticket-${id}`
      const link = { ticketId, workBriefId: brief.id, workItemId: id }
      await tx.insert('work-item', id, { id, workBriefId: brief.id })
      await tx.insert('work-ticket', ticketId, link)
      await tx.insert('work-item-ticket', id, link)
      await tx.insert('ticket', ticketId, { id: ticketId, instanceId, triggerId: id, directionVersion: 1 })
      await tx.insert('trigger', id, { id, instanceId, source, workspace, capabilities: brief.capabilities,
        environmentId: environment.id, target: brief.target, text: 'Use MCP.' })
    }
    for (const [id, policies] of [
      ['project', [{ level: 'project', targetId: workspace.projectId, mode: 'always' }]],
      ['limited', [{ level: 'global', mode: 'always' }, { level: 'work', targetId: 'b', mode: 'disabled' }]],
      ['denied', [{ level: 'global', mode: 'always' }, { level: 'workspace', targetId: workspace.workspaceId, mode: 'disabled' }]],
      ['manual', [{ level: 'global', mode: 'manual' }]],
    ]) {
      await tx.insert('capability-definition', id, { id, revision: 1, name: id, approved: true,
        bindings: [{ role: 'router' }], policies, definition: { kind: 'skill', instructions: `Rule ${id}.` } })
    }
  })
  const workspaces = { async assertCurrentIn(tx, snapshot) {
    assert.equal(tx.instanceId, instanceId)
    assert.deepEqual(snapshot, workspace)
  } }
  const resolve = options => resolveRouterCapabilities({ storage, instanceId, config, library, workspaces,
    binding, phase: 'dispatch', ticketId: 'ticket-a', routerScope: 'same mandate', ...options })
  return { resolve, config, library, transaction, workspaces }
}

test('Router uses the accepted project, task restrictions and current authorization at every stage', async t => {
  const { resolve, library, transaction, workspaces } = await fixture(t)
  const planning = await resolve({ phase: 'planning', ticketId: undefined, brief })
  const dispatch = await resolve({})
  await dispatch.revalidate()
  await transaction(tx => tx.insert('assignment', 'ticket-a', { id: 'assignment-a', ticketId: 'ticket-a', environment,
    generation: 'worker-gen', sessionId: 'worker', state: 'running', createdAt: 1 }))
  await dispatch.revalidate()
  const answer = await resolve({ phase: 'answer', brief, workItemId: 'a' })
  const delivery = await resolve({ phase: 'delivery' })
  for (const turn of [planning, dispatch, answer, delivery]) {
    await turn.revalidate()
    assert.match(turn.roles.router.instructions, /Rule project\./u)
    assert.match(turn.roles.router.instructions, /Rule limited\./u)
    assert.doesNotMatch(turn.roles.router.instructions, /Rule (denied|manual)\./u)
    assert.equal('tools' in turn.roles.router, false)
  }
  const other = await resolve({ ticketId: 'ticket-b' })
  assert.doesNotMatch(other.roles.router.instructions, /Rule limited\./u)
  assert.notEqual(other.routerScope, dispatch.routerScope)
  assert.equal((await resolve({})).routerScope, dispatch.routerScope)
  assert.equal((await resolve({ routerScope: undefined })).routerScope, undefined)
  await assert.rejects(resolve({ workItemId: 'b' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(resolve({ brief: { ...brief, id: 'other' } }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const view = await library.dispatch('capability-resolve', { instanceId, scope: { role: 'router', workItemId: 'a' } })
  assert.equal(view.statuses.find(entry => entry.id === 'project').loaded, true)
  await library.dispatch('capability-policy', { instanceId, id: 'limited', commandId: 'revoke', expectedRevision: 1,
    policy: { level: 'work', targetId: 'a', mode: 'disabled' }, enabled: true })
  await assert.rejects(transaction(dispatch.revalidateIn), { code: 'GRANT_DENIED' })
  await assert.rejects(answer.revalidate(), { code: 'GRANT_DENIED' })
  await assert.rejects(delivery.revalidate(), { code: 'GRANT_DENIED' })
  await planning.revalidate()
  await other.revalidate()
  const next = await resolve({})
  assert.doesNotMatch(next.roles.router.instructions, /Rule limited\./u)
  assert.notEqual(next.routerScope, dispatch.routerScope)
  workspaces.assertCurrentIn = async () => { throw Object.assign(new Error('Workspace removed.'), { code: 'ENVIRONMENT_DENIED' }) }
  await assert.rejects(next.revalidate(), { code: 'ENVIRONMENT_DENIED' })
})

test('Router pins a role version for one turn and drops stale generations, including queued notices', async t => {
  const { resolve, config, transaction, library } = await fixture(t)
  const first = await resolve({})
  await first.revalidate()
  config.revision++
  config.roles.router.instructions = 'Updated route {{goal}}.'
  config.roles.router.skills.push('new-hint')
  await first.revalidate()
  assert.equal(first.revision, config.revision - 1)
  assert.match(first.roles.router.instructions, /Original route/u)
  assert.deepEqual(first.roles.router.skills, ['route-hint'])
  const next = await resolve({})
  assert.match(next.roles.router.instructions, /Updated route/u)
  assert.notEqual(first.routerScope, next.routerScope)
  await transaction(tx => tx.replace('work-router-state', binding.routerSessionId, { ...binding, generation: 4, sessionId: 'new' }))
  await assert.rejects(first.revalidate(), { code: 'STALE_ROUTER' })
  await assert.rejects(transaction(next.revalidateIn), { code: 'STALE_ROUTER' })
  const view = await library.dispatch('capability-resolve', { instanceId, scope: { role: 'router', workItemId: 'a' } })
  assert.equal(view.statuses.some(status => status.loaded), false)
})

test('Router rejects an Assignment that conflicts with the accepted target or Ticket', async t => {
  const { resolve, transaction } = await fixture(t)
  const unscopedBrief = structuredClone(brief)
  delete unscopedBrief.workspace
  await transaction(async tx => {
    const trigger = await tx.get('trigger', 'a')
    delete trigger.workspace
    await tx.replace('work-brief', brief.id, unscopedBrief)
    await tx.replace('trigger', 'a', trigger)
    await tx.insert('assignment', 'ticket-a', { id: 'assignment-a', ticketId: 'ticket-a', sessionId: 'worker', state: 'running',
      generation: 'worker-generation', createdAt: 1, environment: { id: 'remote', kind: 'remote', root: '/remote' } })
  })
  await assert.rejects(resolve({ phase: 'answer' }), { code: 'ENVIRONMENT_DENIED' })
  await transaction(tx => tx.replace('assignment', 'ticket-a', { id: 'assignment-a', ticketId: 'ticket-b', sessionId: 'worker',
    state: 'running', generation: 'worker-generation', createdAt: 1,
    environment: { id: 'local', kind: 'local', root: 'workspace' } }))
  await assert.rejects(resolve({ phase: 'answer' }), { code: 'INCOMPLETE_STATE' })
})

test('status, assessment and preparation receive only their built-in role and declared action', async t => {
  const { resolve, config } = await fixture(t)
  for (const phase of ['status', 'assessment', 'classification', 'preparation']) {
    const turn = await resolve({ phase, ticketId: undefined, binding: undefined })
    assert.equal(turn.routerScope, undefined)
    assert.deepEqual(turn.roles.router, { ...config.roles.router, instructions: '', skills: [] })
  }
  const small = await resolve({ budgetTokens: 0 })
  assert.doesNotMatch(small.roles.router.instructions, /Rule /u)
  assert.match(small.roles.router.instructions, /Original route/u)
})
