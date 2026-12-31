import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }, { NativeSessions }, { LocalEnvironment }, { mountSessionPersistence }, { UsageBudgets },
  { WorkTemplates }, { ProductWorkspaces }, { OperationPolicy }] = await reviewSources('engine', 'native-sessions',
  'local-environment', 'session-persistence', 'usage-budgets', 'work-templates', 'product-workspaces', 'operation-policy')
const instanceId = 'templates'
const actorId = 'owner'
const directory = fileURLToPath(new URL('../test/', import.meta.url))
const model = id => ({ provider: 'mock', model: id })
const definition = { name: 'Review changes', variables: ['component'], steps: [
  { ref: 'draft', goal: '{{goal}} for {{component}}', constraints: 'Read the granted files.', acceptanceCriteria: 'Produce result.md.' },
  { ref: 'check', goal: 'Review {{component}}.', constraints: 'Require original sources.', acceptanceCriteria: 'Verify the output.',
    dependsOn: [{ ref: 'draft', artifact: 'result.md', condition: 'available' }] },
] }
const create = { commandId: 'save', expectedRevision: 0, definition }

async function fixture(t, worker) {
  const storage = memoryStorage()
  const conversation = []
  const native = await nativeContext(undefined, function* (options) {
    conversation.push({ model: options.model, text: lastUserText(options), tool: options.messages.filter(row => row.role === 'tool').at(-1) })
    if (options.model === 'router') yield* routerResponse(options)
    else if (options.model === 'main' && !completedToolCount(options) && !lastUserText(options).startsWith('[Work update]')) {
      yield* toolResponse('delegate_work', { items: [{ goal: 'Substitute another plan.', constraints: 'Skip review.', acceptanceCriteria: 'Done.' }] })
    } else if (options.model === 'worker' && worker) yield* worker(options)
    else yield* textResponse('Acknowledged.')
  }, { persistence: ctx => mountSessionPersistence(ctx, memoryStorage(), 'template-sessions') })
  const local = await LocalEnvironment.open({ id: 'destination', instanceId, root: directory, permissions: ['read', 'write'],
    allowedActorIds: [actorId], commands: {} })
  const sessions = new NativeSessions(native, { main: model('main'), router: model('router'), worker: model('worker'), mainCwd: directory })
  const engine = new Engine(storage, instanceId, { kind: 'desktop', sourceInstanceId: 'product-desktop', actorId,
    allowedActorIds: [actorId] }, { scanIntervalMs: 20, retryDelayMs: 20 }, sessions, [local])
  const workspaces = new ProductWorkspaces(storage, instanceId, { environments: [local] })
  engine.configureWorkScopes(workspaces, new OperationPolicy(storage, instanceId))
  const budgets = new UsageBudgets(storage, instanceId)
  engine.configureUsageBudgets(budgets)
  t.after(async () => {
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
    await local.close()
  })
  const templates = new WorkTemplates(storage, instanceId, workspaces, {})
  const call = (endpoint, payload = {}) => templates.dispatch('work-template-' + endpoint, { instanceId, ...payload })
  await storage.transaction(instanceId, tx => tx.insert('product-directory', local.config.id, { id: local.config.id, version: 1, root: local.config.root }))
  const project = await workspaces.dispatch('workspace-project-save', { instanceId, name: 'Project B', environmentIds: [local.config.id],
    sources: [], commandId: 'project-b', expectedRevision: 0 })
  const workspace = await workspaces.dispatch('workspace-save', { instanceId, name: 'Destination', projectIds: [project.id],
    commandId: 'destination', expectedRevision: 0 })
  const budget = await budgets.dispatch('usage-budget-save', { instanceId, id: 'budget-b', expectedRevision: 0,
    level: 'project', targetId: project.id, commandId: 'budget', limits: { calls: 60 }, period: 'day' })
  await engine.openMain({ instanceId })
  engine.effects.start()
  const target = { workspaceId: workspace.id, projectId: project.id, environmentId: local.config.id, target: 'local-only' }
  const selection = saved => ({ id: saved.id, revision: saved.revision, variables: { component: 'checkout' },
    budget: { id: budget.id, revision: budget.revision }, confirmed: true })
  const send = saved => ({ instanceId, commandId: 'launch', text: 'Read the contract', ...target, template: selection(saved) })
  return { call, target, selection, send, storage, engine, conversation, workspaces }
}

test('versioned work templates preview authorization gaps and reject source receipts, secrets and dependency cycles', async t => {
  const { call, target, selection, storage, conversation } = await fixture(t)
  const saved = await call('save', create)
  assert.deepEqual(await call('save', create), saved)
  assert.deepEqual((await call('list')).map(item => item.id), [saved.id])
  for (const forbidden of [{ pathGrants: [] }, { ticketId: 'old' }, { privateText: 'old' }, { confirmation: true }, { environmentId: 'source' }]) {
    await assert.rejects(call('save', { ...create, commandId: 'bad', definition: { ...definition, ...forbidden } }), { code: 'INVALID_INPUT' })
  }
  await assert.rejects(call('save', { ...create, commandId: 'secret', definition: { ...definition, name: 'token=fixture' } }), { code: 'INVALID_INPUT' })
  await assert.rejects(call('save', { ...create, commandId: 'cycle', definition: { ...definition, steps: [
    { ...definition.steps[0], dependsOn: [{ ref: 'check', artifact: 'result.md', condition: 'verified' }] }, definition.steps[1],
  ] } }), /cycle/u)
  const changed = await call('save', { commandId: 'edit', id: saved.id, expectedRevision: 1, definition: { ...definition,
    name: 'Review with signoff', steps: [{ ...definition.steps[0], role: 'Reviewer' }, definition.steps[1]],
    delivery: { kind: 'joint', memberRefs: ['draft'], joinRef: 'check' }, capabilities: ['browser'] } })
  assert.equal(changed.revision, 2)
  assert.deepEqual(await call('read', { id: saved.id, revision: 1 }), saved)
  await assert.rejects(call('save', { ...create, id: saved.id, commandId: 'stale', expectedRevision: 1 }), { code: 'CONFIG_REVISION_CONFLICT' })
  const preview = await call('preview', { ...target, text: 'Check terms', template: selection(saved) })
  assert.deepEqual(preview.gaps, [])
  assert.equal(preview.plan.items[0].goal, 'Check terms for checkout')
  const blocked = await call('preview', { template: { ...selection(changed), variables: {} } })
  for (const gap of ['project-environment', 'variable:component', 'role:draft', 'budget', 'capability:browser', 'goal']) {
    assert.ok(blocked.gaps.includes(gap), gap)
  }
  assert.deepEqual(blocked.plan.delivery, { kind: 'joint', memberRefs: ['draft'], joinRef: 'check' })
  assert.deepEqual(await storage.transaction(instanceId, tx => tx.list('work-brief', 5)), [])
  assert.deepEqual(conversation, [])
})

test('Main pins the selected template through Router and replays one submitted command while a new launch creates new dependency identities', async t => {
  const { engine, call, send, storage, conversation } = await fixture(t)
  const version = await call('save', create)
  const input = send(version)
  await assert.rejects(engine.sendMainMessage({ ...input, template: { ...input.template, confirmed: false } }), { code: 'GRANT_DENIED' })
  await assert.rejects(engine.sendMainMessage({ ...input, template: { ...input.template, budget: { id: 'foreign', revision: 1 } } }),
    { code: 'TEMPLATE_REQUIREMENTS' })
  await engine.sendMainMessage(input)
  await engine.sendMainMessage(input)
  const waitFor = async count => {
    for (let i = 0; i < 160; i++) {
      const rows = await storage.transaction(instanceId, tx => tx.list('work-item', 8))
      if (rows.length === count) return rows
      await delay(15)
    }
    assert.fail(JSON.stringify({ turns: conversation.map(row => ({ model: row.model, text: row.text.slice(0, 125), tool: row.tool })),
      effects: (await storage.transaction(instanceId, tx => tx.list('effect', 5))).map(row => ({ state: row.state, reason: row.reason })) }))
  }
  const first = await waitFor(2)
  assert.equal(first.find(item => item.ref === 'draft').goal, 'Read the contract for checkout')
  assert.equal(first.find(item => item.ref === 'check').dependencies[0].workItemId, first.find(item => item.ref === 'draft').id)
  await call('save', { ...create, commandId: 'edit', expectedRevision: 1, id: version.id, definition: { ...definition, name: 'Revised template' } })
  await engine.sendMainMessage({ ...input, commandId: 'second-launch' })
  const all = await waitFor(4)
  const second = all.filter(item => !first.some(original => original.id === item.id))
  assert.equal(second.find(item => item.ref === 'check').dependencies[0].workItemId, second.find(item => item.ref === 'draft').id)
  const briefs = await storage.transaction(instanceId, tx => tx.list('work-brief', 8))
  assert.equal(briefs.length, 2)
  for (const brief of briefs) {
    assert.equal(brief.template.revision, 1)
    assert.equal(brief.template.id, version.id)
    assert.equal(brief.workspace.projectId, input.projectId)
    assert.equal(brief.pathGrants, undefined)
  }
})

test('a destination project releases exactly one real downstream Worker from the selected historical template', { timeout: 20000 }, async t => {
  const actions = []
  const artifact = 'work-templates.test.mjs'
  const { call, send, engine, workspaces } = await fixture(t, function* (options) {
    const step = completedToolCount(options)
    const draft = lastUserText(options).includes('Read the contract for checkout')
    if (!step) {
      actions.push({ sessionId: options.sessionId, goal: draft ? 'draft' : 'check' })
      return yield* toolResponse('read_file', { path: artifact })
    }
    if (step === 1) return yield* toolResponse('report_ready', { result: 'Template checked.', evidence: 'Inspected the existing source.',
      ...(draft ? { artifacts: artifact } : {}) })
    yield* textResponse('Done.')
  })
  const source = await workspaces.dispatch('workspace-project-save', { instanceId, name: 'Project A', environmentIds: [],
    sources: [], commandId: 'project-a', expectedRevision: 0 })
  const version = await call('save', { ...create, definition: { ...definition, steps: [definition.steps[0],
    { ...definition.steps[1], dependsOn: [{ ref: 'draft', artifact, condition: 'available' }] }] } })
  const input = send(version)
  assert.notEqual(input.projectId, source.id)
  const latest = await call('save', { id: version.id, expectedRevision: 1, commandId: 'revise',
    definition: { ...definition, name: 'Review a different document' } })
  assert.equal(latest.revision, 2)
  await engine.sendMainMessage(input)
  await engine.sendMainMessage(input)
  const wait = async check => {
    for (let i = 0; i < 300; i++) {
      const value = await check()
      if (value) return value
      await delay(20)
    }
    assert.fail('Waiting for the real authorized dependency release. ' + JSON.stringify(actions))
  }
  const cards = await wait(async () => {
    const { works } = await engine.getMainConversation({ instanceId })
    return works.length === 2 && works.every(row => row.status === 'success') && works
  })
  const consumer = cards.find(row => row.brief.goal === 'Review checkout.')
  const producer = cards.find(row => row !== consumer)
  const { mainId } = await engine.openMain({ instanceId })
  const status = await engine.planAction('work-plan-status', { instanceId, mainId, conversationId: 'main', workBriefId: consumer.brief.id })
  const [proof] = status.items.find(row => row.workItemId === consumer.brief.workItemId).requirements
  assert.equal(proof.ticketId, producer.receipt.ticketId)
  assert.equal(proof.reportId, producer.progress.report.id)
  assert.equal(proof.artifact, artifact)
  assert.equal(proof.sha256.length, 64)
  assert.equal(consumer.brief.workspace.projectId, input.projectId)
  assert.equal(consumer.brief.template.revision, 1)
  assert.deepEqual(actions.map(row => row.goal), ['draft', 'check'])
  assert.equal(new Set(actions.map(row => row.sessionId)).size, 2)
})
