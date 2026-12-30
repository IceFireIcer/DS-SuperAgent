import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { SqliteStorage } from '../dist/storage.js'
import * as persistence from '../dist/session-persistence.js'
import { reviewSources } from './preparation-review-sources.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

const [{ Engine }, { NativeSessions }, { LocalEnvironment }] = await reviewSources('engine', 'native-sessions', 'local-environment')
const instanceId = 'profiles'
const actorId = 'owner'
const directory = fileURLToPath(new URL('../dist/', import.meta.url))
const model = name => ({ provider: 'mock', model: name })
const profile = { id: 'review', name: 'Review', engine: 'dsh', instructions: 'Check the schema against contract J17.',
  model: { mode: 'fixed', route: model('review-model') }, skills: [], mcp: [] }
const request = { instanceId, environmentId: 'project', commandId: 'delegate', text: 'Review the contract.' }
const ref = { profileId: profile.id, revision: 1 }

async function setup(t, { withDirectory = true } = {}) {
  const statePath = fileURLToPath(new URL('../dist/' + randomUUID() + '.sqlite', import.meta.url))
  const sessionPath = fileURLToPath(new URL('../dist/' + randomUUID() + '.sqlite', import.meta.url))
  const storage = await SqliteStorage.open(statePath)
  const observed = []
  async function* respond(options) {
    if (options.model === 'main' && options.tools.some(tool => tool.name === 'delegate_work')) {
      if (!completedToolCount(options) && !lastUserText(options).startsWith('[Work update]')) {
        const items = ['Review the contract.', 'Audit the examples.'].map(goal => ({ goal,
          constraints: 'Read local evidence.', acceptanceCriteria: 'Explain the result.' }))
        yield* toolResponse('delegate_work', { items })
      } else yield* textResponse('Planned.')
    } else if (options.model === 'router') yield* routerResponse(options)
    else {
      observed.push({ model: options.model, goal: lastUserText(options), tools: options.tools.map(tool => tool.name),
        prompt: JSON.stringify(options.system ?? options.messages.filter(message => message.role === 'system')) })
      yield* textResponse('Review in progress.')
    }
  }
  const local = await LocalEnvironment.open({ id: 'project', instanceId, root: directory, permissions: ['read', 'write'],
    allowedActorIds: [actorId], commands: {} })
  const context = await nativeContext(directory, respond, { persistence, persistenceConfig: { databasePath: sessionPath } })
  const sessions = new NativeSessions(context, { main: model('main'), router: model('router'), worker: model('worker'), mainCwd: directory })
  const engine = new Engine(storage, instanceId, { kind: 'desktop', sourceInstanceId: 'product-desktop', actorId,
    allowedActorIds: [actorId] }, { scanIntervalMs: 20, retryDelayMs: 20 }, sessions, withDirectory ? [local] : [])
  const capabilities = engine.configureCapabilityLibrary()
  t.after(async () => {
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await context.fiber.dispose()
    await local.close()
    await storage.close()
    for (const path of [statePath, sessionPath]) await rm(path, { force: true })
  })
  await engine.openMain({ instanceId })
  engine.effects.start()
  const wait = async check => {
    for (let count = 0; count < 200; count++) {
      const value = await check()
      if (value) return value
      await delay(50)
    }
    assert.fail('Expected the selected work to reach its next observable state.')
  }
  return { engine, storage, observed, capabilities, wait }
}

test('a Main selection pins one saved profile to its own work item and leaves the other Worker on its usual model', async t => {
  const { engine, storage, observed, wait } = await setup(t)
  const create = { instanceId, commandId: 'create', profile }
  const saved = await engine.createWorkerProfile(create)
  assert.deepEqual((await engine.listWorkerProfiles(instanceId))[0], saved)
  assert.deepEqual(saved.profile, profile)
  assert.equal((await storage.transaction(instanceId, tx => tx.list('assignment', 10))).length, 0)
  await assert.rejects(engine.sendMainMessage({ ...request, workerProfiles: [{ ...ref, revision: 2 }] }), { code: 'PRESET_REVISION_CONFLICT' })
  const selected = { ...request, workerProfiles: [ref] }
  await engine.sendMainMessage(selected)
  await engine.updateWorkerProfile({ instanceId, commandId: 'edit', expectedRevision: 1, profile: { ...profile, instructions: 'New instructions.' } })
  await wait(() => observed.length === 2)
  const review = observed.find(entry => entry.goal.includes('Goal:\nReview the contract.'))
  assert.equal(review.model, 'review-model')
  assert.match(review.prompt, /contract J17/u)
  assert.ok(review.tools.includes('read_file'))
  const other = observed.find(entry => entry !== review)
  assert.equal(other.model, 'worker')
  assert.doesNotMatch(other.prompt, /contract J17/u)
  assert.deepEqual((await engine.getMainConversation({ instanceId })).works.map(item => item.brief.workerProfile), [ref, undefined])
  await assert.rejects(engine.sendMainMessage(request), { code: 'IDENTITY_CONFLICT' })
  assert.deepEqual(await engine.createWorkerProfile(create), saved)
})


test('a missing approved candidate reaches only the original Main card, and declining never installs it', async t => {
  const { engine, capabilities, observed, wait } = await setup(t)
  const candidate = { kind: 'skill', source: 'configured-catalog', name: 'Invoice audit', version: '2.1.0', dependencies: ['node'] }
  const draft = await capabilities.dispatch('capability-request', { instanceId, commandId: 'catalog', candidate,
    purpose: 'Check totals.', environment: 'project', permissions: ['read'], requiresRestart: true })
  await capabilities.dispatch('capability-request-review', { instanceId, commandId: 'allow-source', id: draft.id,
    expectedRevision: draft.revision, approved: true })
  await engine.createWorkerProfile({ instanceId, commandId: 'create', profile: { ...profile, skills: [draft.id], mcp: ['unverified'] } })
  await engine.sendMainMessage({ ...request, workerProfiles: [ref] })
  const card = await wait(async () => (await engine.getMainConversation({ instanceId })).works.find(item => item.control?.attention))
  const { attention, assignment, ticketId, workItemId } = card.control
  assert.equal(attention.freeText, false)
  assert.match(attention.question, /Invoice audit/u)
  assert.match(attention.evidence, /2.1.0.*node.*read.*yes/isu)
  assert.match(attention.reason, /missing/u)
  assert.deepEqual(attention.profileReview, { type: 'capability', ...candidate, environment: 'project', permissions: ['read'], requiresRestart: true })
  assert.equal(observed.some(entry => entry.model === 'review-model'), false)
  const answer = { instanceId, commandId: 'decline', ticketId, workItemId, expectedGeneration: assignment.generation,
    attentionId: attention.id, attentionVersion: attention.version, text: attention.options.find(option => option.startsWith('Decline')) }
  await assert.rejects(engine.answerMainAttention({ ...answer, workItemId: 'unrelated' }))
  await engine.answerMainAttention(answer)
  await engine.answerMainAttention(answer)
  const next = await wait(async () => (await engine.getMainConversation({ instanceId })).works
    .find(item => item.control?.attention?.profileReview?.type === 'source')?.control)
  assert.equal(next.ticketId, ticketId)
  assert.match(next.attention.evidence, /unverified/u)
  assert.equal(observed.some(entry => entry.model === 'review-model'), false)
  await engine.answerMainAttention({ ...answer, commandId: 'continue', expectedGeneration: next.assignment.generation,
    attentionId: next.attention.id, attentionVersion: next.attention.version, text: next.attention.options[0] })
  const resumed = await wait(() => observed.find(entry => entry.model === 'review-model'))
  assert.match(resumed.goal, /Goal:\nReview the contract\./u)
  assert.match(resumed.goal, /Decline for this work/u)
  assert.match(resumed.goal, /Continue with available permissions only/u)
  const { requests } = await capabilities.dispatch('capability-request-list', { instanceId })
  const [review] = requests.filter(item => item.work)
  assert.deepEqual(review.candidate, candidate)
  assert.equal(review.work.workItemId, workItemId)
  assert.equal(review.work.ticketId, ticketId)
  assert.equal(review.work.actorId, actorId)
  assert.equal(review.decision, 'rejected')
  assert.equal(review.stages.installation, 'blocked')
  assert.equal((await capabilities.dispatch('capability-list', { instanceId })).items.length, 0)
  await assert.rejects(capabilities.dispatch('capability-request-list', { instanceId }, true), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal(requests.find(item => item.id === draft.id).decision, 'approved')
})

test('a saved profile cannot supply a missing working directory', async t => {
  const { engine } = await setup(t, { withDirectory: false })
  await engine.createWorkerProfile({ instanceId, commandId: 'save', profile })
  await assert.rejects(engine.sendMainMessage({ ...request, environmentId: undefined, workerProfiles: [ref] }), { code: 'ENVIRONMENT_DENIED' })
})

test('a saved profile cannot grant a command in a read/write environment', async t => {
  const { engine, observed, wait } = await setup(t)
  await engine.createWorkerProfile({ instanceId, commandId: 'save', profile: { ...profile, requiredActions: ['command'] } })
  await engine.sendMainMessage({ ...request, workerProfiles: [ref] })
  const card = await wait(async () => (await engine.getMainConversation({ instanceId })).works.find(item => item.control?.attention))
  const { attention } = card.control
  assert.equal(attention.profileReview.type, 'permissions')
  assert.equal(attention.evidence, 'command')
  assert.equal(attention.reason, 'project')
  assert.deepEqual(attention.options, ['Continue with available permissions only'])
  assert.ok(!observed.some(entry => entry.model === 'review-model'))
})

test('a fixed route stays independent when Main changes and a manual Skill reaches only the selected Worker', async t => {
  const { engine, capabilities, observed, wait } = await setup(t)
  const changeMain = async name => {
    const { roles, revision } = await engine.getRoleConfig()
    await engine.updateRoleConfig({ commandId: 'switch-' + name, expectedRevision: revision, roles: { ...roles,
      main: { ...roles.main, model: model(name) }, worker: { ...roles.worker, modelSource: 'main' } } })
  }
  const call = (endpoint, args) => capabilities.dispatch('capability-' + endpoint, { instanceId, commandId: endpoint, ...args })
  const marker = 'Load the approved invoice checklist.'
  const { id } = await call('save', { name: 'Invoice audit', expectedRevision: 0, definition: { kind: 'skill', instructions: marker } })
  const bound = await call('bind', { id, expectedRevision: 1, enabled: true, scope: { role: 'worker' } })
  const approved = await call('approve', { id, expectedRevision: bound.revision, approved: true })
  await call('policy', { id, expectedRevision: approved.revision, enabled: true, policy: { level: 'global', mode: 'manual' } })
  await changeMain('initial')
  await engine.createWorkerProfile({ instanceId, commandId: 'pin', profile: { ...profile,
    model: { mode: 'fixed', route: model('initial') }, skills: [id] } })
  await engine.createWorkerProfile({ instanceId, commandId: 'follow', profile: { ...profile,
    id: 'follow', model: { mode: 'follow-worker' }, instructions: 'Check examples.' } })
  await changeMain('main')
  await engine.sendMainMessage({ ...request, workerProfiles: [ref, { profileId: 'follow', revision: 1 }] })
  await wait(() => observed.length >= 2)
  const fixed = observed.find(entry => entry.model === 'initial')
  const inherited = observed.find(entry => entry.model === 'main')
  assert.ok(fixed.prompt.includes(marker))
  assert.ok(!inherited.prompt.includes(marker))
  assert.match(inherited.prompt, /Check examples/u)
})

for (const reason of ['approval', 'disabled', 'environment']) {
  test('a Worker reports its installed Skill blocker: ' + reason, async t => {
    const { engine, capabilities, observed, wait } = await setup(t)
    const call = (endpoint, args) => capabilities.dispatch('capability-' + endpoint, { instanceId, commandId: endpoint, ...args })
    const { id } = await call('save', { name: 'Blocked audit', expectedRevision: 0,
      definition: { kind: 'skill', instructions: 'Unavailable instructions.' } })
    const bound = await call('bind', { id, expectedRevision: 1, enabled: true, scope: { role: 'worker',
      environmentId: reason === 'environment' ? 'another-project' : 'project' } })
    if (reason !== 'approval') {
      const approved = await call('approve', { id, expectedRevision: bound.revision, approved: true })
      if (reason === 'disabled') await call('policy', { id, expectedRevision: approved.revision, enabled: true,
        policy: { level: 'global', mode: 'disabled' } })
    }
    await engine.createWorkerProfile({ instanceId, commandId: 'create', profile: { ...profile, skills: [id] } })
    await engine.sendMainMessage({ ...request, workerProfiles: [ref] })
    const card = await wait(async () => (await engine.getMainConversation({ instanceId })).works.find(item => item.control?.attention))
    assert.equal(card.control.attention.reason, reason)
    assert.ok(!observed.some(entry => entry.model === 'review-model'))
    const { requests } = await capabilities.dispatch('capability-request-list', { instanceId })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].stages.installation, 'complete')
    assert.equal(requests[0].requiresRestart, null)
    if (reason === 'approval') {
      const { ticketId, workItemId, assignment, attention } = card.control
      await call('approve', { id, expectedRevision: bound.revision, approved: true })
      const reply = { instanceId, commandId: 'approve-old', workItemId, ticketId, expectedGeneration: assignment.generation,
        attentionId: attention.id, attentionVersion: attention.version, text: attention.options[0] }
      await assert.rejects(engine.answerMainAttention(reply), { code: 'ATTENTION_STALE' })
      await engine.answerMainAttention({ ...reply, commandId: 'decline-old', text: attention.options[1] })
      await wait(() => observed.some(entry => entry.model === 'review-model'))
    }
  })
}
