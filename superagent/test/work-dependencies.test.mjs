import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }, { NativeSessions }, { mountSessionPersistence }, { fileAssetId, environmentFingerprint }] =
  await reviewSources('engine', 'native-sessions', 'session-persistence', 'environment-assets')
const address = { instanceId: 'personal', conversationId: 'main' }
const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }
const artifact = 'api.json'
const contract = '{"id":42}'
const task = (goal, fields) => ({ goal, constraints: 'Check the login contract.', acceptanceCriteria: 'Read the evidence.', ...fields })

async function until(check, reason) {
  for (let i = 0; i < 350; i++) {
    const result = await check()
    if (result) return result
    await sleep(20)
  }
  assert.fail(reason)
}

async function fixture(t, plans, options = {}) {
  const files = new Map([[artifact, contract]])
  const starts = [], updates = [], prompts = [], proposals = []
  const reports = Promise.withResolvers()
  const store = memoryStorage()
  const sessionStore = memoryStorage()
  const held = Promise.withResolvers(), release = Promise.withResolvers()
  const tasks = new Map()
  let rotated = false
  const environment = {
    kind: 'local', config: { id: 'project', instanceId: address.instanceId, root: process.cwd(),
      allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} },
    authorize() {},
    async probe() { return { online: true, root: process.cwd(), version: '1', fingerprint: 'contract', capabilities: ['read', 'write'] } },
    async inspectArtifact(identity, path) {
      assert.equal(identity.actorId, source.actorId)
      const value = files.get(path)
      return { path, bytes: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') }
    },
    async prepare() {
      return { cwd: process.cwd(), sanitize: text => text,
        async invoke(name, args) {
          if (name === 'write_file' && options.writer) {
            held.resolve()
            await release.promise
            files.set(args.path, args.text)
            return { path: args.path }
          }
          assert.equal(name, 'read_file')
          return { text: files.get(args.path) }
        },
        async artifact(path) {
          const value = files.get(path)
          const sha256 = createHash('sha256').update(value).digest('hex')
          const bytes = Buffer.byteLength(value)
          return { path, bytes, sha256, reference: { kind: 'artifact', id: fileAssetId(sha256), path, bytes, sha256,
            environmentId: 'project', environmentKind: 'local', environmentFingerprint: environmentFingerprint('local', { local: 'contract' }) } }
        },
      }
    },
  }
  async function* respond(request) {
    const text = lastUserText(request)
    const step = completedToolCount(request)
    if (request.model === 'router') {
      if (options.rotate && !rotated && step === 1 && request.tools.some(tool => tool.name === 'establish_work_plan')) {
        rotated = true
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
        return
      }
      if (!step && request.tools.some(tool => tool.name === 'submit_plan_revision')) proposals.push(request.sessionId)
      return yield* routerResponse(request)
    }
    if (request.model === 'main') {
      if (!step && text.startsWith('[Work update]')) updates.push(JSON.parse(text.split('\n').at(-1)))
      if (!step && plans[text]) return yield* toolResponse('delegate_work', { items: plans[text] })
      return yield* textResponse('Recorded.')
    }
    const name = text.match(/Goal:\n([^\n]+)/u)?.[1] ?? tasks.get(request.sessionId)
    tasks.set(request.sessionId, name)
    prompts.push({ name, step, text })
    if (!step) {
      starts.push(name)
      if (name === 'writer' && options.writer && text.includes('Goal:')) {
        return yield* toolResponse('write_file', { path: artifact, text: contract })
      }
      return yield* toolResponse('read_file', { path: artifact })
    }
    if (name === 'writer' && options.writer && step === 1 && text.includes('Goal:')) return yield* toolResponse('read_file', { path: artifact })
    if (name === 'subscriber' && step === 1 && text.includes('Goal:')) {
      held.resolve()
      await release.promise
      return yield* toolResponse('read_file', { path: artifact })
    }
    if (step === 1) {
      if (name === 'producer') await reports.promise
      return yield* toolResponse('report_ready', { result: 'Read the contract.', evidence: 'Read api.json.',
        ...(name === 'producer' && !options.omitArtifact || options.measured?.includes(name) ? { artifacts: artifact } : {}) })
    }
    yield* textResponse('Finished.')
  }
  const native = await nativeContext(undefined, respond, {
    persistence: ctx => mountSessionPersistence(ctx, sessionStore, 'work-dependencies'),
  })
  let sessions, engine
  async function open() {
    sessions = new NativeSessions(native, { mainCwd: process.cwd(), main: { provider: 'mock', model: 'main' },
      router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
    engine = new Engine(store, address.instanceId, source, { scanIntervalMs: 25, retryDelayMs: 15 }, sessions, [environment])
    const { mainId } = await engine.openMain(address)
    engine.effects.start()
    return mainId
  }
  async function close() {
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
  }
  t.after(async () => {
    reports.resolve()
    release.resolve()
    await close()
    await native.fiber.dispose()
  })
  const mainId = await open()
  const restart = async () => {
    await close()
    assert.equal(await open(), mainId)
    return engine
  }
  const submit = async (text, conversationId = 'main') => {
    const target = { ...address, conversationId }
    await engine.sendMainMessage({ ...target, commandId: text, text, environmentId: 'project' })
    const card = await until(async () => (await engine.getMainConversation(target)).works?.find(item =>
      plans[text].some(row => row.goal === item.brief.goal) && item.receipt.status === 'accepted'), 'Plan was not accepted')
    return until(async () => {
      const plan = await engine.getMainWorkPlan({ ...target, workBriefId: card.brief.id })
      return plan.status === 'accepted' && plan
    }, 'Wait for the persisted plan and all Ticket links.')
  }
  return { engine, submit, starts, reports, files, mainId, held, release, updates, prompts, proposals, restart, environment }
}

for (const check of ['measured', 'unverified', 'failed']) {
  test('the Router holds a dependent Worker for the exact artifact and verification policy: ' + check, { timeout: 20000 }, async t => {
    const acceptanceCriteria = check === 'unverified' ? 'Review the contract.' : check === 'failed' ? 'bytes(api.json) = 7' : 'bytes(api.json) = 9'
    const required = condition => ({ dependsOn: [{ ref: 'api', artifact, condition }] })
    const plan = [task('client', required('verified')), task('producer', { ref: 'api', acceptanceCriteria }),
      task('docs', required('available')), task('independent')]
    const { submit, engine, starts, reports, files, environment, mainId } = await fixture(t, { integrate: plan })
    const saved = await submit('integrate')
    await until(() => starts.includes('producer') && starts.includes('independent'), 'Independent work did not start')
    assert.deepEqual(starts.toSorted(), ['independent', 'producer'])
    const client = saved.items.find(row => row.ref !== 'api' && row.goal === 'client')
    const producer = saved.items.find(row => row.ref === 'api')
    const graph = async () => (await engine.workBoard({ ...address, scope: 'all', query: client.id, limit: 1 })).graph.branches[0]
    assert.equal((await engine.conversation(client.ticketId)).assignments.length, 0)
    assert.equal((await graph()).plan.links[0].status, 'pending')
    reports.resolve()
    await until(async () => (await engine.getMainConversation(address)).works.some(row => row.brief.goal === 'producer'
      && row.outcome?.status === 'success'), 'No producer report')
    if (check !== 'failed') await until(() => starts.includes('docs'), 'Available artifact was not released')
    if (check === 'measured') await until(() => starts.includes('client'), 'Verified artifact was not released')
    await engine.effects.drain()
    await engine.effects.drain()
    assert.equal(starts.filter(name => name === 'client').length, check === 'measured' ? 1 : 0)
    assert.equal(starts.filter(name => name === 'docs').length, check === 'failed' ? 0 : 1)
    const branch = await graph()
    const [link] = branch.plan.links
    assert.equal(link.workItemId, producer.id)
    assert.equal(link.reported, true)
    assert.equal(link.available, check !== 'failed')
    assert.equal(link.passed, check === 'measured')
    assert.equal(link.condition, 'verified')
    assert.equal(link.status, check === 'measured' ? 'satisfied' : check === 'failed' ? 'failed' : 'unverified')
    assert.equal(Boolean(branch.worker), check === 'measured')
    const beforeRead = starts.length
    const items = [{ conversationId: address.conversationId, mainId, workBriefId: saved.workBriefId,
      workItemId: producer.id, ticketId: producer.ticketId }]
    const timeline = await engine.workTimeline({ instanceId: address.instanceId, items, limit: 100 })
    const measurements = timeline.items.filter(row => row.kind === 'validation')
    assert.equal(measurements.length, check === 'unverified' ? 0 : 1)
    if (measurements[0]) {
      assert.equal(measurements[0].outcome, check === 'failed' ? 'failed' : 'passed')
      assert.equal(measurements[0].directionVersion, 1)
      assert.ok(measurements[0].checkpoint.id)
      const snapshot = await engine.workHistory({ instanceId: address.instanceId, items, at: measurements[0].at })
      const event = snapshot.timeline.items.find(row => row.kind === 'validation')
      assert.equal(event.outcome, measurements[0].outcome)
      assert.equal(event.evidenceId, measurements[0].checkpoint.id)
      if (check === 'failed') assert.equal(snapshot.items[0].history.needsRevalidation, true)
    }
    assert.equal(starts.length, beforeRead)
    if (check === 'failed') {
      const control = await engine.workControl('work-control-read', { ...address, mainId,
        workBriefId: saved.workBriefId, workItemId: client.id, ticketId: client.ticketId })
      const condition = control.diagnostics.conditions.find(row => row.kind === 'dependency')
      assert.equal(condition.code, 'verification-failed')
      assert.equal(condition.upstreamWorkItemId, producer.id)
      assert.ok(condition.checkedAt > 0)
      assert.equal(condition.scope.workItemId, client.id)
      assert.equal(control.permissions.retry, false)
      assert.equal(control.diagnostics.diagnosis.finding, 'normal-wait')
      assert.match(condition.reason, /recheck/iu)
    }
    if (check === 'measured') {
      const attempts = starts.length
      const page = await engine.workBoard({ ...address, scope: 'all', limit: 1, focusItem: link.workItemId })
      assert.equal(page.items[0].ticketId, producer.ticketId)
      files.set(artifact, 'changed')
      assert.equal((await graph()).plan.links[0].available, false)
      files.set(artifact, contract)
      environment.config.permissions = ['write']
      const restricted = await graph()
      assert.equal(restricted.plan.blocked, 'artifact-unavailable')
      assert.deepEqual(restricted.plan.links, [])
      assert.ok(!JSON.stringify(restricted).includes(producer.id))
      assert.equal(starts.length, attempts)
    }
  })
}

test('cross-Main plan revisions reject a concurrent cycle and retain the previous valid revision', { timeout: 20000 }, async t => {
  const { engine, submit, mainId, restart } = await fixture(t, { first: [task('first')], second: [task('second')] })
  const other = (await engine.createMainConversation({ instanceId: address.instanceId })).binding
  const left = await submit('first')
  const right = await submit('second', other.conversationId)
  const owner = plan => ({ ...address, mainId, ...(plan === left ? {} : { mainId: other.mainId, conversationId: other.conversationId }) })
  const revise = (plan, target, commandId) => engine.reviseMainWorkPlan({ ...owner(plan), commandId,
    workBriefId: plan.workBriefId, expectedRevision: 1,
    reason: 'Use the contract before continuing.',
    items: plan.items.map(row => ({ workItemId: row.id, dependencies: [{ workItemId: target.items[0].id,
      artifact, condition: 'verified' }] })) })
  const changes = await Promise.allSettled([revise(left, right, 'left'), revise(right, left, 'right')])
  assert.equal(changes.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(changes.find(result => result.status === 'rejected').reason.code, 'DEPENDENCY_CYCLE')
  const accepted = changes[0].status === 'fulfilled' ? left : right
  const target = accepted === left ? right : left
  const receipt = changes.find(result => result.status === 'fulfilled').value
  assert.equal(receipt.revision, 2)
  assert.deepEqual(await revise(accepted, target, accepted === left ? 'left' : 'right'), receipt)
  await assert.rejects(revise(accepted, target, 'stale'), { code: 'PLAN_REVISION_CONFLICT' })
  const current = await engine.getMainWorkPlan({ ...owner(accepted), workBriefId: accepted.workBriefId })
  assert.equal(current.revision, 2)
  assert.deepEqual(current.items[0].dependencies, [{ workItemId: target.items[0].id, artifact, condition: 'verified' }])
  await assert.rejects(engine.reviseMainWorkPlan({ ...address, mainId: 'other', commandId: 'other',
    workBriefId: accepted.workBriefId, expectedRevision: 2, reason: 'Read private work.',
    items: [{ workItemId: accepted.items[0].id, dependencies: [] }] }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const restored = await restart()
  const state = await restored.planAction('work-plan-status', { ...owner(accepted), workBriefId: accepted.workBriefId })
  assert.equal(state.revision, 2)
  assert.equal(state.last.id, receipt.id)
  assert.ok(state.items[0].blocked)
  assert.equal((await restored.getMainWorkPlan({ ...owner(target), workBriefId: target.workBriefId })).revision, 1)
})

test('a Router rollover and repeated sends do not release a missing artifact or dispatch the same item twice', { timeout: 20000 }, async t => {
  const plans = { wait: [task('consumer', { dependsOn: [{ ref: 'api', artifact, condition: 'available' }] }),
    task('producer', { ref: 'api' })] }
  const { engine, mainId, submit, starts, reports, restart } = await fixture(t, plans, { rotate: true, omitArtifact: true })
  const plan = await submit('wait')
  const origin = { ...address, mainId, workBriefId: plan.workBriefId }
  reports.resolve()
  await until(async () => (await engine.getMainConversation(address)).works.some(row => row.brief.goal === 'producer'
    && row.status === 'success'), 'The producer did not provide its report.')
  await engine.effects.drain()
  const replay = await submit('wait')
  assert.deepEqual(replay.items.map(row => [row.id, row.ticketId]), plan.items.map(row => [row.id, row.ticketId]))
  const state = await engine.planAction('work-plan-status', origin)
  assert.equal(state.router.generation, 1)
  const consumer = plan.items.find(row => row.goal === 'consumer')
  assert.equal(state.items.find(row => row.workItemId === consumer.id).blocked, 'artifact-missing')
  const next = await restart()
  await next.effects.drain()
  assert.equal((await next.conversation(consumer.ticketId)).assignments.length, 0)
  assert.deepEqual(starts, ['producer'])
})

test('Router proposes one revision over a whole dependent chain and preserves unrelated delivery and identities', { timeout: 30000 }, async t => {
  const uses = ref => ({ dependsOn: [{ ref, artifact, condition: 'available' }] })
  const steps = [task('producer', { ref: 'api' }), task('client', { ref: 'client', ...uses('api') }),
    task('test', uses('client')), task('copy')]
  const { engine, mainId, submit, reports, starts, proposals, files, environment, restart } = await fixture(t,
    { stack: steps }, { measured: ['client'] })
  const plan = await submit('stack')
  const origin = { ...address, mainId, workBriefId: plan.workBriefId }
  const find = name => plan.items.find(row => row.goal === name)
  const producer = find('producer'), copy = find('copy')
  const sent = async item => (await engine.getTicketDeliveries(item.ticketId)).filter(row => row.purpose === 'result' && row.state === 'sent')
  reports.resolve()
  await until(async () => (await sent(find('test'))).length && (await sent(copy)).length, 'The first chain did not finish.')
  const beforeCopy = await sent(copy)
  const versions = await engine.planAction('work-plan-status', origin)
  assert.equal(versions.items.find(row => row.workItemId === find('test').id).requirements.length, 1)
  files.set(artifact, 'stale')
  const stale = await engine.planAction('work-plan-status', origin)
  assert.equal(stale.items.find(row => row.workItemId === find('test').id).blocked, 'artifact-unavailable')
  files.set(artifact, contract)
  environment.config.permissions = ['write']
  assert.equal((await engine.planAction('work-plan-status', origin)).items.find(row => row.workItemId === find('client').id).blocked,
    'artifact-unavailable')
  environment.config.permissions = ['read', 'write']
  const request = { ...origin, commandId: 'restore-id', expectedRevision: 1, reason: 'Restore the id field.',
    items: [{ workItemId: producer.id, dependencies: [], recheck: true }] }
  for (const [id, code] of [[producer.id, 'DEPENDENCY_CYCLE'], [find('test').id, 'DEPENDENCY_CYCLE'], ['unavailable', 'SOURCE_NOT_AUTHORIZED']]) {
    await assert.rejects(engine.planAction('work-plan-propose', { ...request, commandId: 'blocked-' + id,
      items: [{ workItemId: producer.id, dependencies: [{ workItemId: id, artifact, condition: 'available' }] }] }), { code })
  }
  assert.equal(proposals.length, 0)
  assert.equal((await engine.planAction('work-plan-status', origin)).revision, 1)
  await assert.rejects(engine.reviseMainWorkPlan({ ...request, commandId: 'expired-router',
    router: { ...versions.router, generation: versions.router.generation + 1 } }), { code: 'STALE_ROUTER' })
  const result = await engine.planAction('work-plan-propose', request)
  assert.equal(result.revision, 2)
  assert.deepEqual(await engine.planAction('work-plan-propose', request), result)
  assert.equal(proposals.length, 1)
  const affected = name => result.impact.find(row => row.workItemId === find(name).id)
  assert.equal(affected('producer').scope, 'edited')
  assert.equal(affected('client').scope, 'direct')
  assert.equal(affected('test').scope, 'transitive')
  assert.equal(affected('copy').action, 'retain')
  assert.equal(affected('copy').directionVersion, 1)
  assert.equal(affected('client').directionVersion, 2)
  await until(async () => (await engine.conversation(find('test').ticketId)).reports.some(row => row.directionVersion === 2),
    'The revised chain did not reach the second direction.')
  assert.deepEqual(await sent(copy), beforeCopy)
  assert.equal(starts.filter(name => name === 'copy').length, 1)
  assert.equal(starts.filter(name => name === 'client').length, 2)
  const current = await engine.planAction('work-plan-status', origin)
  assert.equal(current.items.find(row => row.workItemId === find('client').id).dataVersion, 1)
  const client = find('client')
  const checkpoints = (await engine.getWorkCheckpoints(client.ticketId)).items
  assert.ok(checkpoints.some(point => point.planRevision === 2 && point.directionVersion === 2))
  assert.ok(checkpoints.some(point => point.planRevision === 1 && point.directionVersion === 1 && point.invalidated))
  const branch = (await engine.workBoard({ ...address, scope: 'all', query: client.id })).graph.branches[0]
  assert.equal(branch.plan.revision, 2)
  assert.equal(branch.plan.impact.scope, 'direct')
  const selection = { conversationId: address.conversationId, mainId, workBriefId: plan.workBriefId, workItemId: client.id, ticketId: client.ticketId }
  const timeline = await engine.workTimeline({ instanceId: address.instanceId, items: [selection], limit: 100 })
  const versionsOnTimeline = timeline.items.filter(row => row.kind === 'report')
  assert.deepEqual(versionsOnTimeline.map(row => row.directionVersion), [1, 2])
  assert.ok(versionsOnTimeline[0].checkpoint.invalidatedBy)
  assert.equal(versionsOnTimeline[1].checkpoint.invalidatedBy, undefined)
  assert.notEqual(versionsOnTimeline[0].checkpoint.id, versionsOnTimeline[1].checkpoint.id)
  const revised = timeline.items.find(row => row.kind === 'plan-revision')
  assert.equal(revised.decision.revision, 2)
  assert.equal(revised.decision.reason, request.reason)
  assert.equal(checkpoints.find(point => point.id === revised.checkpoint.id).planRevision, 2)
  const history = await engine.workHistory({ instanceId: address.instanceId, items: [selection], at: revised.checkpoint.at })
  assert.ok(history.items[0].history.evidence.some(row => row.kind === 'work-checkpoint' && row.id === revised.checkpoint.id))
  const restored = await restart()
  const original = timeline.items.filter(row => row.checkpoint).map(row => [row.id, row.checkpoint.id])
  const reopened = []
  const startsBeforeRead = [...starts]
  let after
  do {
    const page = await restored.workTimeline({ instanceId: address.instanceId, items: [selection], limit: 2, ...(after ? { after } : {}) })
    reopened.push(...page.items.filter(row => row.checkpoint).map(row => [row.id, row.checkpoint.id]))
    after = page.cursor
  } while (after)
  assert.deepEqual(reopened, original)
  assert.equal(new Set(reopened.map(([id]) => id)).size, reopened.length)
  assert.deepEqual(starts, startsBeforeRead)
})

test('opening a filtered leaf checks every upstream artifact beyond the visible page', { timeout: 20000 }, async t => {
  const dependsOn = ref => [{ ref, artifact, condition: 'available' }]
  const chain = [task('producer', { ref: 'api' }), task('client', { ref: 'client', dependsOn: dependsOn('api') }),
    task('docs', { ref: 'docs', dependsOn: dependsOn('client') }), task('test', { dependsOn: dependsOn('docs') })]
  const { engine, submit, reports } = await fixture(t, { chain }, { measured: ['client', 'docs'] })
  const plan = await submit('chain')
  const leaf = plan.items.find(item => item.goal === 'test')
  reports.resolve()
  await until(async () => (await engine.conversation(leaf.ticketId)).reports.length, 'The fourth Worker did not run.')
  const page = await engine.workBoard({ ...address, scope: 'all', query: leaf.id, limit: 1 })
  assert.equal(page.total, 1)
  assert.equal(page.graph.branches[0].plan.links[0].status, 'satisfied')
  assert.equal(page.graph.branches[0].plan.blocked, undefined)
})

test('interface subscriptions reach the next Worker step, references stay silent, and revocation blocks old evidence', { timeout: 20000 }, async t => {
  const { engine, mainId, submit, held, release, prompts } = await fixture(t, { memory: [task('subscriber'), task('copy')] })
  const plan = await submit('memory')
  const origin = { ...address, mainId, workBriefId: plan.workBriefId }
  const item = plan.items.find(row => row.goal === 'subscriber')
  const base = { instanceId: address.instanceId, workItemId: item.id }
  await held.promise
  const save = (commandId, text) => engine.saveProductMemory({ instanceId: address.instanceId, commandId,
    scope: { kind: 'work', workItemId: item.id }, text })
  const api = await save('interface', 'Use field user_id.')
  const source = await save('reference', 'A reference only.')
  const subscriptions = [{ kind: 'memory', id: api.id, mode: 'interface' }, { kind: 'memory', id: source.id, mode: 'reference' }]
  const request = { ...origin, expectedRevision: 1, commandId: 'subscribe', workItemId: item.id, subscriptions }
  await assert.rejects(engine.planAction('work-plan-subscribe', request), { code: 'SOURCE_NOT_AUTHORIZED' })
  await engine.grantProductWorkMemory({ ...base, commandId: 'allow', expectedRevision: 0, enabled: true })
  await engine.planAction('work-plan-subscribe', request)
  for (const row of [api, source]) {
    await engine.correctProductMemory({ instanceId: address.instanceId, commandId: 'correct-' + row.id,
      id: row.id, expectedRevision: 1, text: row === api ? 'Use field id.' : 'Another reference.' })
  }
  const status = async () => (await engine.planAction('work-plan-status', origin)).items.find(row => row.workItemId === item.id)
  assert.equal((await status()).changes.length, 2)
  release.resolve()
  await until(async () => (await status()).subscriptions.some(row => row.received), 'The changed interface was not acknowledged.')
  const notices = prompts.filter(row => row.step === 0 && row.text.startsWith('The subscribed interface changed.'))
  assert.equal(notices.length, 1)
  assert.ok(notices[0].text.includes(api.id))
  assert.equal(notices[0].text.includes(source.id), false)
  assert.deepEqual((await status()).changes.map(row => row.id), [source.id])
  await engine.grantProductWorkMemory({ ...base, commandId: 'revoke', expectedRevision: 1, enabled: false })
  assert.equal((await status()).blocked, 'subscription-revoked')
  assert.equal((await status()).subscriptions, undefined)
})

test('two active Mains create one conflict question and only the original Main can authorize a new direction', { timeout: 20000 }, async t => {
  const { engine, mainId, submit, updates, held, release } = await fixture(t, {
    first: [task('writer'), task('copy')], second: [task('second')],
  }, { writer: true })
  const other = (await engine.createMainConversation({ instanceId: address.instanceId })).binding
  const left = await submit('first')
  const right = await submit('second', other.conversationId)
  const writer = left.items.find(row => row.goal === 'writer')
  const peer = right.items[0]
  await held.promise
  const first = { ...address, mainId, workBriefId: left.workBriefId }
  const second = { ...address, mainId: other.mainId, conversationId: other.conversationId, workBriefId: right.workBriefId }
  const conflict = (owner, a, b) => engine.planAction('work-plan-conflict', { ...owner, commandId: 'conflict-' + a.id,
    workItemId: a.id, peerWorkItemId: b.id, expectedRevision: 1, peerRevision: 1, target: artifact })
  const [a, b] = await Promise.all([conflict(first, writer, peer), conflict(second, peer, writer)])
  assert.equal(a.id, b.id)
  const owner = a.mainId === mainId ? first : second
  const outside = owner === first ? second : first
  await until(() => updates.find(row => row.update.id.startsWith('plan-question:')), 'No Main received the conflict question.')
  const questions = updates.filter(row => row.update.id.startsWith('plan-question:'))
  assert.deepEqual(questions.map(row => row.mainId), [owner.mainId])
  assert.equal(questions[0].update.summary.includes('login contract'), false)
  const request = { ...owner, conflictId: a.id, commandId: 'choose', expectedRevision: 1, expectedVersion: 1,
    selectedWorkItemId: writer.id }
  await assert.rejects(engine.planAction('work-plan-decide', { ...request, ...outside }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(engine.planAction('work-plan-decide', request), { code: 'RESOURCE_CONFLICT' })
  release.resolve()
  await until(async () => !(await engine.conversation(writer.ticketId)).resources?.length, 'The previous writer retained the target.')
  const answer = await engine.planAction('work-plan-decide', request)
  assert.equal(answer.version, 2)
  assert.deepEqual(await engine.planAction('work-plan-decide', request), answer)
  await assert.rejects(engine.planAction('work-plan-decide', { ...request, commandId: 'late', selectedWorkItemId: peer.id }),
    { code: 'PLAN_REVISION_CONFLICT' })
  assert.equal((await engine.planAction('work-plan-status', owner)).questions[0].version, 2)
  assert.equal((await engine.planAction('work-plan-status', outside)).questions.length, 0)
})
