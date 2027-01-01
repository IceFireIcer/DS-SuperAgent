import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }, { NativeSessions }, { LocalEnvironment }, { mountSessionPersistence }, { ProductWorkspaces },
  { OperationPolicy }, { ConnectorServices }] = await reviewSources('engine', 'native-sessions', 'local-environment',
  'session-persistence', 'product-workspaces', 'operation-policy', 'product-connectors/services')

async function waitFor(check) {
  const deadline = Date.now() + 12_000
  do {
    const value = await check()
    if (value) return value
    await delay(25)
  } while (Date.now() < deadline)
  assert.fail('The original connector request did not reach its next state.')
}

test('a work-scoped connector answer grants only the current Worker and resumes the original Main card once', async t => {
  const instanceId = 'connector-card'
  const actorId = 'owner'
  const storage = memoryStorage()
  const sessionData = memoryStorage()
  const resumes = []
  const context = await nativeContext(undefined, function* (options) {
    const text = lastUserText(options)
    const count = completedToolCount(options)
    if (options.model === 'router') yield* routerResponse(options)
    else if (options.model === 'main') {
      if (!count && !text.startsWith('[Work update]')) yield* toolResponse('delegate_work', {
        goal: text, constraints: 'Use the authorized account.', acceptanceCriteria: 'Review public mentions.',
      })
      else yield* textResponse('Recorded.')
    } else if (text.includes('The user connected')) {
      resumes.push(options.tools.map(tool => tool.name))
      yield* textResponse('Continuing.')
    } else if (!count) yield* toolResponse('request_connector', { id: 'x', purpose: 'Check public mentions.' })
    else yield* textResponse('Waiting for access.')
  }, { persistence: ctx => mountSessionPersistence(ctx, sessionData, 'connector-card') })
  const environment = await LocalEnvironment.open({ id: 'notes', instanceId, root: import.meta.dirname,
    permissions: ['read', 'write'], allowedActorIds: [actorId], commands: {} })
  const route = model => ({ provider: 'mock', model })
  const sessions = new NativeSessions(context, { main: route('main'), router: route('router'), worker: route('worker'), mainCwd: import.meta.dirname })
  const engine = new Engine(storage, instanceId, { kind: 'desktop', sourceInstanceId: 'product-desktop', actorId,
    allowedActorIds: [actorId] }, { scanIntervalMs: 25 }, sessions, [environment])
  const services = new ConnectorServices({ storage, instanceId })
  t.after(async () => {
    await engine.effects.stop()
    services.close()
    await engine.shutdown()
    await sessions.close()
    await context.fiber.dispose()
    await environment.close()
  })
  services.registerTools('x', async () => true, async () => [{ name: 'x_mentions', description: 'Read mentions.', parameters: {}, execute: async () => 'No mentions.' }])
  const workspaces = new ProductWorkspaces(storage, instanceId, { environments: [environment] })
  engine.configureWorkScopes(workspaces, new OperationPolicy(storage, instanceId))
  engine.configureConnectorServices(services)
  await engine.addWorkDirectory({ instanceId, commandId: 'dir', environment })
  const { workspaces: [workspace] } = await workspaces.dispatch('workspace-list', { instanceId })
  const workspaceId = workspace.id
  await services.dispatch({ action: 'grant', id: 'x', expectedRevision: 0, commandId: 'ask', grants: [{ workspaceId, ask: true, access: 'read' }] })
  await engine.openMain({ instanceId })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId, environmentId: 'notes', workspaceId, projectId: workspace.projectIds[0],
    commandId: 'delegate', text: 'Review public mentions.' })
  const card = await waitFor(async () => (await engine.getMainConversation({ instanceId })).works.find(row => row.control?.attention))
  const { ticketId, workItemId, attention, assignment } = card.control
  assert.equal(attention.connectorRequest.purpose, 'Check public mentions.')
  assert.equal(attention.connectorRequest.workspaceId, workspaceId)
  assert.equal(attention.localOnly, true)
  const command = { instanceId, commandId: 'approve', workItemId, ticketId, attentionId: attention.id, attentionVersion: attention.version,
    expectedGeneration: assignment.generation, expectedDirectionVersion: card.control.ticketVersion, text: 'Allow for this work' }
  const { client } = await engine.createClientAccess().enroll({ commandId: 'remote', label: 'Remote',
    grants: [{ instanceId, capabilities: ['read', 'command'] }] })
  const pending = await engine.decisionCenter({ instanceId, kind: 'question' }, client)
  assert.equal(pending.items[0].question.permissions.canAnswer, false)
  assert.equal(pending.items[0].question.attention.connectorRequest, undefined)
  assert.match(pending.items[0].title, /approval on the host/u)
  await assert.rejects(engine.answerMainAttention(command, client), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(engine.answerMainAttention({ ...command, expectedGeneration: 'wrong' }), { code: 'ATTENTION_STALE' })
  const decisions = await Promise.allSettled([engine.answerMainAttention(command), engine.answerMainAttention({ ...command, commandId: 'other-window' })])
  assert.equal(decisions.filter(item => item.status === 'fulfilled').length, 1)
  await engine.answerMainAttention(decisions[0].status === 'fulfilled' ? command : { ...command, commandId: 'other-window' })
  await engine.reconcileConnectorRequests()
  await waitFor(() => resumes.length)
  assert.equal(resumes.length, 1)
  assert.ok(resumes[0].includes('x_mentions'))
  assert.deepEqual((await services.catalog(false)).find(item => item.id === 'x').grants.filter(grant => grant.workItemId),
    [{ workspaceId, workItemId, environmentId: 'notes', access: 'read' }])

  await engine.sendMainMessage({ instanceId, environmentId: 'notes', workspaceId, projectId: workspace.projectIds[0],
    commandId: 'second', text: 'Review other mentions.' })
  const next = await waitFor(async () => (await engine.getMainConversation({ instanceId })).works
    .find(row => row.control?.attention?.status === 'waiting' && row.control.workItemId !== workItemId))
  await services.dispatch({ action: 'grant', id: 'x', expectedRevision: 2, commandId: 'allow', grants: [{ workspaceId, access: 'read' }] })
  await Promise.all([engine.reconcileConnectorRequests(), engine.reconcileConnectorRequests()])
  await waitFor(() => resumes.length === 2)
  const completed = (await engine.getMainConversation({ instanceId })).works.find(row => row.control?.ticketId === next.control.ticketId)
  assert.equal(completed.control.attention.answerText, 'Connection ready')
  assert.ok(resumes[1].includes('x_mentions'))
})
