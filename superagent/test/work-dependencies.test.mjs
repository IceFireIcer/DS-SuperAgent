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

async function fixture(t, plans) {
  const files = new Map([[artifact, contract]])
  const starts = []
  const reports = Promise.withResolvers()
  const store = memoryStorage()
  const sessionStore = memoryStorage()
  const environment = {
    kind: 'local', config: { id: 'project', instanceId: address.instanceId, root: process.cwd(),
      allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} },
    authorize() {},
    async probe() { return { online: true, root: process.cwd(), version: '1', fingerprint: 'contract', capabilities: ['read', 'write'] } },
    async prepare() {
      return { cwd: process.cwd(), sanitize: text => text,
        async invoke(name, args) {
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
  async function* respond(options) {
    const text = lastUserText(options)
    const step = completedToolCount(options)
    if (options.model === 'router') return yield* routerResponse(options)
    if (options.model === 'main') {
      if (!step && plans[text]) return yield* toolResponse('delegate_work', { items: plans[text] })
      return yield* textResponse('Recorded.')
    }
    const name = text.match(/Goal:\n([^\n]+)/u)?.[1]
    if (!step) {
      starts.push(name)
      return yield* toolResponse('read_file', { path: artifact })
    }
    if (step === 1) {
      if (name === 'producer') await reports.promise
      return yield* toolResponse('report_ready', { result: 'Read the contract.', evidence: 'Read api.json.',
        ...(name === 'producer' ? { artifacts: artifact } : {}) })
    }
    yield* textResponse('Finished.')
  }
  const native = await nativeContext(undefined, respond, {
    persistence: ctx => mountSessionPersistence(ctx, sessionStore, 'work-dependencies'),
  })
  const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(store, address.instanceId, source, { scanIntervalMs: 25, retryDelayMs: 15 }, sessions, [environment])
  t.after(async () => {
    reports.resolve()
    await engine.shutdown()
    await engine.effects.stop()
    await sessions.close()
    await native.fiber.dispose()
  })
  const { mainId } = await engine.openMain(address)
  engine.effects.start()
  const submit = async text => {
    await engine.sendMainMessage({ ...address, commandId: text, text })
    const card = await until(async () => (await engine.getMainConversation(address)).works?.find(item =>
      plans[text].some(row => row.goal === item.brief.goal) && item.receipt.status === 'accepted'), 'Plan was not accepted')
    return engine.getMainWorkPlan({ ...address, workBriefId: card.brief.id })
  }
  return { engine, submit, starts, reports, files, mainId }
}

for (const check of ['measured', 'unverified', 'failed']) {
  test('the Router holds a dependent Worker for the exact artifact and verification policy: ' + check, { timeout: 20000 }, async t => {
    const acceptanceCriteria = check === 'unverified' ? 'Review the contract.' : check === 'failed' ? 'bytes(api.json) = 7' : 'bytes(api.json) = 9'
    const required = condition => ({ dependsOn: [{ ref: 'api', artifact, condition }] })
    const plan = [task('client', required('verified')), task('producer', { ref: 'api', acceptanceCriteria }),
      task('docs', required('available')), task('independent')]
    const { submit, engine, starts, reports } = await fixture(t, { integrate: plan })
    const saved = await submit('integrate')
    await until(() => starts.includes('producer') && starts.includes('independent'), 'Independent work did not start')
    assert.deepEqual(starts.toSorted(), ['independent', 'producer'])
    const client = saved.items.find(row => row.ref !== 'api' && row.goal === 'client')
    assert.equal((await engine.conversation(client.ticketId)).assignments.length, 0)
    reports.resolve()
    await until(async () => (await engine.getMainConversation(address)).works.some(row => row.brief.goal === 'producer'
      && row.outcome?.status === 'success'), 'No producer report')
    if (check !== 'failed') await until(() => starts.includes('docs'), 'Available artifact was not released')
    if (check === 'measured') await until(() => starts.includes('client'), 'Verified artifact was not released')
    await engine.effects.drain()
    await engine.effects.drain()
    assert.equal(starts.filter(name => name === 'client').length, check === 'measured' ? 1 : 0)
    assert.equal(starts.filter(name => name === 'docs').length, check === 'failed' ? 0 : 1)
  })
}

test('cross-Main plan revisions reject a concurrent cycle and retain the previous valid revision', { timeout: 20000 }, async t => {
  const { engine, submit, mainId } = await fixture(t, { first: [task('first')], second: [task('second')] })
  const left = await submit('first')
  const right = await submit('second')
  const revise = (plan, target, commandId) => engine.reviseMainWorkPlan({ ...address, mainId, commandId,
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
  const current = await engine.getMainWorkPlan({ ...address, workBriefId: accepted.workBriefId })
  assert.equal(current.revision, 2)
  assert.deepEqual(current.items[0].dependencies, [{ workItemId: target.items[0].id, artifact, condition: 'verified' }])
  await assert.rejects(engine.reviseMainWorkPlan({ ...address, mainId: 'other', commandId: 'other',
    workBriefId: accepted.workBriefId, expectedRevision: 2, reason: 'Read private work.',
    items: [{ workItemId: accepted.items[0].id, dependencies: [] }] }), { code: 'SOURCE_NOT_AUTHORIZED' })
})
