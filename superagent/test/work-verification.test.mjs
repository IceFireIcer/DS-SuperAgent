import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }, { NativeSessions }, { mountSessionPersistence }, { fileAssetId, environmentFingerprint },
  { undoImpact, undoVersion, undoEffects, mergeFiles }, { content }, { OperationPolicy }] = await reviewSources('engine', 'native-sessions', 'session-persistence',
  'environment-assets', 'work-writeback', 'worktree-files', 'operation-policy')
const address = { instanceId: 'personal', conversationId: 'main' }
const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }

async function until(check) {
  for (let i = 0; i < 400; i++) {
    const value = await check()
    if (value) return value
    await delay(15)
  }
  assert.fail('Expected a completed, measured Worker artifact.')
}

test('writeback merges independent edits and keeps user and binary conflicts visible', () => {
  const file = text => content(Buffer.from(text), false)
  const base = file('one\ntwo\nthree')
  const first = file('ONE\ntwo\nthree')
  const last = file('one\ntwo\nTHREE')
  assert.deepEqual(mergeFiles(base, first, last), file('ONE\ntwo\nTHREE'))
  assert.equal(mergeFiles(base, first, file('different\ntwo\nthree')), undefined)
  assert.equal(mergeFiles(base, null, first), undefined)
  assert.equal(mergeFiles(file('x\0'), file('x\0a'), file('x\0b')), undefined)
  assert.deepEqual(mergeFiles(base, first, first), first)
  assert.deepEqual(mergeFiles(base, base, null), null)
  const shared = { inherited: base, before: base, after: file('ONE\ntwo\nTHREE'),
    contributions: [{ itemId: 'api', after: first }, { itemId: 'docs', after: last }] }
  const edited = file('ONE\nUSER\nTHREE')
  assert.deepEqual(undoVersion(shared, edited, new Set(['api'])), { after: file('one\nUSER\nTHREE') })
  assert.deepEqual(undoVersion(shared, shared.after, new Set(['api', 'docs'])), { after: base })
  assert.equal(undoVersion(shared, file('MINE\ntwo\nTHREE'), new Set(['api'])).conflict, 'user')
})

test('undo preview distinguishes direct and transitive work without including adjacent independent work', () => {
  const rows = [{ id: 'api', dependencies: [{ workItemId: 'schema' }] }, { id: 'docs' },
    { id: 'ui', dependencies: [{ workItemId: 'api' }] }, { id: 'schema' }]
  assert.deepEqual(undoImpact(rows, ['schema']), { direct: ['api'], transitive: ['ui'] })
  assert.deepEqual(undoImpact(rows, ['docs']), { direct: [], transitive: [] })
})

test('file undo lists separately approved deployment, publication and compensation receipts without repeating an external call', async () => {
  const { instanceId } = address
  const storage = memoryStorage()
  const policy = new OperationPolicy(storage, instanceId)
  const effects = []
  const call = (endpoint, input) => policy.dispatch(endpoint, { ...input, instanceId })
  await call('operation-policy-save', { id: 'external', commandId: 'allow', expectedRevision: 0, level: 'global',
    capability: 'release', resource: '*', action: '*', decision: 'allow' })
  await storage.transaction(instanceId, tx => tx.insert('work-item-ticket', 'schema', { ticketId: 'schema-ticket' }))
  const request = (action, resource) => ({ operationId: action + '-1', capability: 'release', action, resource, risk: 'high',
    workItemId: 'schema', ticketId: 'schema-ticket' })
  const checked = async operation => {
    const invoke = () => policy.execute(operation, async () => {
      effects.push(operation.operationId)
      return { receipt: operation.operationId }
    })
    const before = effects.length
    await assert.rejects(invoke(), { code: 'OPERATION_APPROVAL_REQUIRED' })
    assert.equal(effects.length, before)
    const pending = (await call('operation-approval-list')).approvals.find(row => row.status === 'pending' && row.operationId === operation.operationId)
    await call('operation-approval-decide', { commandId: 'approve-' + pending.id, approvalId: pending.id, approved: true })
    await invoke()
    await assert.rejects(invoke(), { code: 'OPERATION_ALREADY_EXECUTED' })
    assert.equal(effects.length, before + 1)
  }
  const audit = () => storage.transaction(instanceId, tx => undoEffects(tx, { deliveries: { list: async () => [] } }, new Set(['schema'])))
  await checked(request('deploy', 'test-target'))
  await checked(request('publish', 'test-target'))
  const preview = await audit()
  assert.equal(preview.length, 2)
  assert.ok(preview.every(row => row.compensation === 'separate-approval' && row.requiredApproval === 'high-risk'
    && row.approvalId && row.receipt && !row.compensationReceipt))
  await checked(request('compensate', 'deploy-1'))
  const after = await audit()
  assert.equal(after.find(row => row.action === 'deploy').compensation, 'compensated')
  assert.ok(after.find(row => row.action === 'deploy').compensationReceipt)
  assert.equal(after.find(row => row.action === 'publish').compensation, 'separate-approval')
  assert.deepEqual(effects, ['deploy-1', 'publish-1', 'compensate-1'])
})

test('Main results require fresh source-backed checks and explicit independent review on a refactor', async t => {
  const store = memoryStorage(), logs = memoryStorage()
  let contents = '# Contract\nversion=1'
  let fingerprint = 'one'
  const calls = []
  let reads = 0
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const config = { id: 'project', instanceId: address.instanceId, root: process.cwd(), allowedActorIds: ['alice'],
    permissions: ['read', 'write', 'command'], commands: Object.fromEntries(['build', 'test', 'lint'].map(name =>
      [name, { argv: ['in-memory', name], timeoutMs: 1000 }])) }
  const artifact = async path => {
    const bytes = Buffer.byteLength(contents), sha256 = createHash('sha256').update(contents).digest('hex')
    return { path, bytes, sha256, reference: { kind: 'artifact', id: fileAssetId(sha256), path, bytes, sha256,
      environmentId: 'project', environmentKind: 'local', environmentFingerprint: environmentFingerprint('local', { local: fingerprint }) } }
  }
  const environment = { kind: 'local', config, authorize() {},
    async probe() { return { online: true, root: process.cwd(), version: '1', fingerprint, capabilities: config.permissions } },
    async inspectArtifact(_who, path) { return artifact(path) },
    async prepare() {
      return { cwd: process.cwd(), sanitize: value => value, artifact,
        async invoke(tool, args) {
          if (tool === 'read_file') {
            reads++
            return { text: contents }
          }
          assert.equal(tool, 'run_command')
          calls.push(args.name)
          if (args.name === 'interrupted') throw new Error('Dispatch acknowledgement lost')
          if (args.name === 'build' && calls.length === 2) {
            started.resolve()
            await resume.promise
          }
          return { exitCode: 0, stdout: 'ok', stderr: '', cancelled: false }
        } }
    } }
  const native = await nativeContext(undefined, function* (request) {
    const text = lastUserText(request), step = completedToolCount(request)
    if (request.model === 'router') return yield* routerResponse(request)
    if (request.model === 'main') {
      if (!step && text === 'Prepare') return yield* toolResponse('delegate_work', {
        items: [{ goal: 'Check contract', constraints: 'Read the file.', acceptanceCriteria: 'Confirm the schema version.' }] })
      return yield* textResponse('Recorded.')
    }
    if (request.tools.some(tool => tool.name === 'review_file')) {
      const { scope } = JSON.parse(text.slice(text.indexOf('{')))
      if (!step) return yield* toolResponse('review_file', { itemId: scope[0].itemId, path: 'contract.md' })
      if (step === 1) return yield* toolResponse('conclude_review', { accepted: true, reason: 'Reproduced all three checks.' })
      return yield* textResponse('Reviewed.')
    }
    if (!step) return yield* toolResponse('run_command', { name: 'test' })
    if (step === 1) return yield* toolResponse('report_ready', { result: 'Contract prepared.', evidence: 'Test passed.', artifacts: 'contract.md' })
    yield* textResponse('Done.')
  }, { persistence: ctx => mountSessionPersistence(ctx, logs, 'verify') })
  const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(store, address.instanceId, source, { scanIntervalMs: 20, retryDelayMs: 15 }, sessions, [environment])
  t.after(async () => { await engine.shutdown(); await engine.effects.stop(); await sessions.close(); await native.fiber.dispose() })
  const { mainId } = await engine.openMain(address)
  engine.effects.start()
  await engine.sendMainMessage({ ...address, commandId: 'start', text: 'Prepare' })
  const card = await until(async () => (await engine.getMainConversation(address)).works?.find(row => row.status === 'success'))
  const itemId = card.brief.workItemId
  const base = { ...address, mainId, workBriefId: card.brief.id, itemIds: [itemId], phase: 'candidate' }
  const run = (commandId, kind, checks) => engine.integrationCommand('work-verify', { ...base, commandId, kind,
    checks: checks.map(row => ({ itemId, ...row })) })
  const checks = [{ kind: 'build', command: 'build' }, { kind: 'test', command: 'test' }, { kind: 'static', command: 'lint' }]
  await assert.rejects(run('partial', 'refactor', checks.slice(0, 1)), { code: 'VERIFICATION_REQUIRED' })
  const initial = run('first', 'refactor', checks)
  await Promise.race([started.promise, initial])
  try {
    await assert.rejects(run('first', 'refactor', checks), { code: 'OPERATION_IN_PROGRESS' })
    await assert.rejects(run('first', 'code', checks), { code: 'IDENTITY_CONFLICT' })
  } finally { resume.resolve() }
  const first = await initial
  assert.deepEqual(await run('first', 'refactor', checks), first)
  assert.equal(first.passed, true)
  assert.ok(first.reviewer.sessionId && first.reviewer.sessionId !== first.reviewer.routerSessionId)
  assert.deepEqual(calls, ['test', 'build', 'test', 'lint'])
  assert.equal((await run('second', 'refactor', checks)).reusedFrom, first.id)
  assert.equal(calls.length, 4)
  fingerprint = 'two'
  assert.equal((await run('third', 'refactor', checks)).reason, 'environment-or-grant-changed')
  assert.equal(calls.length, 7)
  const document = await run('document', 'document', [{ kind: 'structure', path: 'contract.md', expected: '# Contract' },
    { kind: 'content', path: 'contract.md', expected: 'version=1' }])
  assert.equal(document.passed, true)
  assert.equal((await run('query', 'query', [{ kind: 'source', path: 'contract.md', expected: 'version=2' }])).passed, false)
  const policy = new OperationPolicy(store, address.instanceId)
  await policy.dispatch('operation-policy-save', { instanceId: address.instanceId, commandId: 'ask-before-read',
    id: 'review-access', expectedRevision: 0, level: 'work', targetId: itemId, capability: 'work-verification',
    resource: config.id, action: 'source', decision: 'confirm' })
  const inspect = commandId => run(commandId, 'query', [{ kind: 'source', path: 'contract.md', expected: 'version=1' }])
  const before = reads
  await assert.rejects(inspect('review-source'), { code: 'OPERATION_APPROVAL_REQUIRED' })
  assert.equal(reads, before)
  const { approvals } = await policy.dispatch('operation-approval-list', { instanceId: address.instanceId })
  const pending = approvals.find(row => row.request.action === 'source' && row.status === 'pending')
  assert.equal(pending.request.workItemId, itemId)
  assert.equal(pending.request.resource, config.id)
  await policy.dispatch('operation-approval-decide', { instanceId: address.instanceId, commandId: 'approve-read',
    approvalId: pending.id, approved: true })
  const approved = await inspect('review-source')
  assert.equal(approved.passed, true)
  assert.deepEqual(await inspect('review-source'), approved)
  await assert.rejects(inspect('another-request'), { code: 'OPERATION_APPROVAL_REQUIRED' })
  assert.equal(reads, before + 1)
  await policy.dispatch('operation-policy-delete', { instanceId: address.instanceId, commandId: 'clear-review',
    id: 'review-access', expectedRevision: 1 })
  const sourceCheck = expected => [{ kind: 'source', path: 'contract.md', expected }]
  const changed = await run('new-criterion', 'query', sourceCheck('# Contract'))
  assert.equal(changed.reason, 'criteria-changed')
  assert.equal(changed.replaced, approved.id)
  assert.equal((await run('reuse-criterion', 'query', sourceCheck('# Contract'))).reusedFrom, changed.id)
  config.commands.build.argv = ['in-memory', 'other-build']
  const rebuilt = await run('new-build', 'refactor', checks)
  assert.equal(rebuilt.reason, 'environment-or-grant-changed')
  assert.equal(calls.length, 10)
  config.commands.interrupted = { argv: ['in-memory', 'interrupted'], timeoutMs: 1000 }
  const interrupted = () => run('lost-receipt', 'code', [{ kind: 'build', command: 'interrupted' }, ...checks.slice(1)])
  await assert.rejects(interrupted(), /Dispatch acknowledgement lost/u)
  await assert.rejects(interrupted(), { code: 'OPERATION_OUTCOME_UNKNOWN' })
  assert.equal(calls.filter(command => command === 'interrupted').length, 1)
  config.permissions = ['command']
  await assert.rejects(run('lost', 'refactor', checks), { code: 'SOURCE_NOT_AUTHORIZED' })
  config.permissions = ['read', 'write', 'command']
  contents = 'later edits'
  await assert.rejects(run('stale', 'refactor', checks), { code: 'VERIFICATION_STALE' })
  assert.equal(calls.length, 11)
})
