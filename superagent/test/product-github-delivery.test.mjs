import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { CoreError, GitHubDeliveryChannel, createProductHost } from '../dist/index.js'
import { OperationPolicy } from '../dist/operation-policy.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'

test('the product sends a Main result only with a current GitHub outbound grant and reconciles a lost receipt', { timeout: integrationBudget(45_000, 240_000) }, async t => {
  const temp = resolve(tmpdir())
  const directory = await mkdtemp(join(temp, 'r5-github-delivery-'))
  const workspaceRoot = join(directory, 'workspace')
  const databasePath = join(directory, 'data', 'state.sqlite')
  let native, host
  t.after(async () => {
    try { await host?.close() }
    finally {
      await native?.fiber.dispose()
      assert.equal(dirname(directory), temp)
      await rm(directory, { recursive: true, force: true })
    }
  })
  await mkdir(workspaceRoot)
  await mkdir(dirname(databasePath))
  native = await nativeContext(join(directory, 'sessions'), function* (request) {
    const calls = completedToolCount(request)
    if (request.model === 'router') { yield* routerResponse(request); return }
    if (request.model === 'main') {
      const text = lastUserText(request)
      if (text.includes('[GitHub request]') && calls === 0) {
        yield* toolResponse('delegate_work', { goal: 'Verify the note.', constraints: 'Use the isolated workspace only.', acceptanceCriteria: 'Read the note and report the result.' })
      } else if (text.startsWith('[Work update]')) yield* textResponse('The note was verified.')
      else yield* textResponse('Checking the note.')
      return
    }
    if (calls === 0) yield* toolResponse('write_file', { path: 'note.txt', text: 'Valid note' })
    else if (calls === 1) yield* toolResponse('read_file', { path: 'note.txt' })
    else if (calls === 2 && request.tools?.some(tool => tool.name === 'run_shell')) {
      yield* toolResponse('run_shell', { command: 'node -e "if (require(\'node:fs\').readFileSync(\'note.txt\',\'utf8\') !== \'Valid note\') process.exit(1)"' })
    } else if (calls === 2 || calls === 3) yield* toolResponse('report_ready', { result: 'The note was verified.', evidence: 'Checked note.txt.', artifacts: 'note.txt' })
    else yield* textResponse('Recorded.')
  })
  await native.plugin(LocalCredentials, { path: join(directory, 'credentials.yaml'), watch: false })

  const repo = 'repos/acme/repo'
  const sourceInstanceId = 'github:acme/repo'
  const issues = []
  const comments = new Map()
  const posts = []
  let outboundQueries = 0
  let acknowledgementActivity
  let beforeOutboundScan
  let tick = Date.parse('2026-01-03T00:00:00Z')
  const timestamp = () => new Date(tick += 1000).toISOString()
  const runner = async (path, request = {}) => {
    request.signal?.throwIfAborted()
    if (path.startsWith(`${repo}/issues?`)) return issues
    if (path === 'user') { outboundQueries++; return { login: 'maintainer' } }
    if (path.includes('/timeline?')) return []
    const [, number, isComment] = new RegExp(`^${repo}/issues/(\\d+)(/comments)?`, 'u').exec(path) ?? []
    if (!number) throw new Error('Unexpected GitHub fixture route.')
    if (!isComment) return { number: Number(number), html_url: `https://github.com/acme/repo/issues/${number}` }
    const existing = comments.get(number) ?? []
    if (request.method !== 'POST') {
      if (request.host === 'github.com') await beforeOutboundScan?.(number)
      return existing
    }
    const id = 9001 + posts.length
    const at = timestamp()
    const item = { id, body: request.body.body, user: { login: 'maintainer', type: 'User' },
      html_url: `https://github.com/acme/repo/issues/${number}#issuecomment-${id}`,
      created_at: at, updated_at: at }
    posts.push({ number, item })
    comments.set(number, [...existing, item])
    if (item.body.startsWith('The note was verified.')) throw new Error('The fixture lost the POST response after storing the result.')
    issues.find(issue => issue.number === Number(number)).updated_at = at
    acknowledgementActivity = item
    const cursor = `${at}#issue#${number.padStart(12, '0')}`
    for (let attempt = 0; attempt < integrationBudget(80); attempt++) {
      const health = await host.dispatch('github-status', { instanceId })
      if (health.cursor >= cursor) return item
      await sleep(25)
    }
    assert.fail('The receiver did not observe comment activity before the result was sent.')
  }
  const routes = Object.fromEntries(['main', 'router', 'worker'].map(role => [role, { provider: 'mock', model: role }]))
  const instanceId = 'private'
  host = await createProductHost(native, { ...routes, instanceId, actorId: 'alice', databasePath, workspaceRoot,
    github: { owner: 'acme', repo: 'repo', actorId: 'receiver', allowedActorIds: ['receiver'], postingActorId: 'maintainer',
      intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000, allowedRequesterIds: ['alice', 'maintainer'], allowedBotActorIds: [], rules: [] },
      cli: { runner }, intervalMs: 100 } })
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId, ...payload })
  await host.dispatch('open')
  const resource = await call('resource-create', { commandId: 'create', label: 'GitHub', value: 'fixture-github-credential' })
  let revision = resource.revision
  const grant = async (id, role, purpose, scope) => {
    const changed = await call('resource-grant', { commandId: id, resourceId: resource.id, expectedRevision: revision,
      scope: { role, sourceInstanceId: scope }, purposes: [purpose] })
    revision = changed.revision
    return changed.grants.find(item => item.scope.role === role && item.scope.sourceInstanceId === scope).id
  }
  await grant('source', 'main', 'source', sourceInstanceId)
  await grant('other-repo', 'router', 'outbound', 'github:acme/other')
  await call('resource-select-github', { commandId: 'select', resourceId: resource.id })

  async function resultFor(number) {
    const at = timestamp()
    issues.push({ id: number, number, state: 'open', title: 'Verify the note.', body: 'Verify this fixture note.',
      user: { login: 'alice', type: 'User' }, created_at: at, updated_at: at })
    for (let attempt = 0; attempt < integrationBudget(140); attempt++) {
      const history = await call('history')
      const source = history.sources.find(item => item.objectId === `issue:${number}`)
      const delivery = source?.deliveries.find(item => item.purpose === 'result' && ['sent', 'dropped'].includes(item.state))
      if (delivery) return delivery
      await sleep(100)
    }
    assert.fail(`No final result delivery for GitHub issue ${number}.`)
  }

  const ungranted = await resultFor(12)
  assert.equal(ungranted.state, 'dropped')
  assert.equal(ungranted.reason, 'GRANT_DENIED')
  assert.equal(outboundQueries, 0, 'source and other-repo grants cannot authorize outbound API calls')
  const outboundGrant = await grant('outbound', 'router', 'outbound', sourceInstanceId)
  const granted = await resultFor(13)
  assert.equal(granted.state, 'sent')
  const results = posts.filter(post => post.item.body.startsWith('The note was verified.'))
  assert.equal(results.length, 1)
  assert.equal(results[0].number, '13')
  assert.match(results[0].item.body, /<!-- ds-superagent:[a-f0-9]{64} -->$/u)
  assert.ok(acknowledgementActivity, 'the parent timestamp advanced between acknowledgement and result')
  assert.deepEqual(granted.platformReceipt, { messageId: String(results[0].item.id), url: results[0].item.html_url })
  const journal = await call('operation-receipt-list')
  const confirmed = journal.receipts.find(item => item.externalReceipt?.messageId === granted.platformReceipt.messageId)
  assert.equal(confirmed.source, 'github')
  assert.equal(confirmed.state, 'applied')
  assert.equal(confirmed.attempts, 1)
  assert.equal(confirmed.actorId, 'maintainer')
  assert.equal(confirmed.targetId, `${sourceInstanceId}#13`)
  assert.equal(confirmed.deliveryId, granted.id)
  assert.ok(confirmed.effectId && confirmed.generation)
  assert.match(confirmed.parameterDigest, /^[a-f0-9]{64}$/u)
  assert.doesNotMatch(JSON.stringify(journal), /fixture-github-credential|The note was verified|ds-superagent:/u)
  let interruptedCalls = 0
  beforeOutboundScan = async number => {
    if (number !== '14') return
    interruptedCalls++
    if (interruptedCalls === 1) {
      const rotated = await call('resource-rotate', { commandId: 'rotate-before-post', resourceId: resource.id,
        expectedRevision: revision, value: 'different-fixture-credential' })
      assert.equal(rotated.status, 'committed')
      revision = rotated.resource.revision
    } else if (interruptedCalls === 2) {
      const revoked = await call('resource-revoke', { commandId: 'revoke-before-post', resourceId: resource.id,
        grantId: outboundGrant, expectedRevision: revision })
      revision = revoked.revision
    }
  }
  const revoked = await resultFor(14)
  assert.equal(revoked.state, 'dropped')
  assert.equal(revoked.reason, 'GRANT_DENIED')
  const finalHistory = await call('history')
  const rotated = finalHistory.sources.find(item => item.objectId === 'issue:14').deliveries.find(item => item.purpose === 'acknowledgement')
  assert.deepEqual([rotated.state, rotated.reason], ['dropped', 'RESOURCE_STALE'])
  assert.equal(interruptedCalls, 2)
  assert.ok(posts.every(post => post.number === '13'))
  assert.equal(finalHistory.sources.length, 3, 'outbound receipts from the posting actor do not create new requests')
  const refused = (await call('operation-receipt-list')).receipts.filter(item => item.targetId === `${sourceInstanceId}#14`)
  assert.equal(refused.length, 2)
  assert.ok(refused.every(item => item.state === 'not-applied' && item.lastVerifiedAttempt === item.attempts))
})

async function outboundFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-outbound-recovery-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const connections = [storage]
  t.after(async () => {
    for (const connection of connections.toReversed()) await connection.close()
    await rm(directory, { recursive: true, force: true })
  })
  const instanceId = 'private'
  const source = { sourceInstanceId: 'github:acme/repo', host: 'github.com', owner: 'acme', repo: 'repo', actorId: 'maintainer' }
  const delivery = { id: 'ticket:result', instanceId, ticketId: 'ticket', purpose: 'result', text: 'Private Main result.',
    destination: { sourceInstanceId: source.sourceInstanceId, actorId: 'alice', threadId: `${source.sourceInstanceId}#42`, eventId: 'issue:42' },
    effectId: 'effect', effectGeneration: 'g1', basis: { kind: 'ready-report', reportId: 'report', directionVersion: 1 },
    state: 'pending', sequence: 1, createdAt: 10 }
  const context = { idempotencyKey: JSON.stringify([delivery.effectId, delivery.effectGeneration]), signal: new AbortController().signal }
  const posts = []
  const transport = {
    getActor: async () => source.actorId,
    getTarget: async () => ({ number: 42, url: 'https://github.com/acme/repo/issues/42' }),
    listComments: async () => ({ items: posts, hasMore: false }),
    createComment: async ({ body }) => {
      const id = String(100 + posts.length)
      const comment = { id, authorId: source.actorId, body, url: `https://github.com/acme/repo/issues/42#issuecomment-${id}` }
      posts.push(comment)
      return comment
    },
  }
  const connect = connection => {
    const policy = new OperationPolicy(connection, instanceId)
    const call = (endpoint, payload = {}) => policy.dispatch(endpoint, { instanceId, ...payload })
    const channel = new GitHubDeliveryChannel(transport, { instanceId, storage: connection, sources: [source], operations: () => policy })
    return { call, channel, receipts: async () => (await call('operation-receipt-list')).receipts }
  }
  const reopen = async () => {
    const connection = await storage.reconnect()
    connections.push(connection)
    return connect(connection)
  }
  return { ...connect(storage), reopen, delivery, context, posts, transport }
}

async function approveComment({ channel, call, delivery, context }) {
  await call('operation-policy-save', { commandId: 'require-review', expectedRevision: 0, id: 'comment-rule',
    level: 'global', capability: 'github', resource: 'acme/repo', action: 'comment', decision: 'confirm' })
  const pending = await channel.deliver(delivery, context)
  assert.equal(pending.reason, 'OPERATION_APPROVAL_REQUIRED')
  const [approval] = (await call('operation-approval-list')).approvals
  await call('operation-approval-decide', { commandId: 'approve', approvalId: approval.id, approved: true })
  return approval
}

test('read-only GitHub inspection through either entry point never creates a dispatch for an untracked or unsent delivery', async t => {
  const { channel, delivery, context, posts, transport, receipts } = await outboundFixture(t)
  const inspection = { ...context, inspectOnly: true }
  for (const method of ['deliver', 'reconcile']) {
    assert.deepEqual(await channel[method](delivery, inspection), { type: 'unknown', reason: 'GITHUB_RECEIPT_UNAVAILABLE' })
  }
  assert.deepEqual(await receipts(), [])
  const actor = transport.getActor
  transport.getActor = async () => { throw new Error('Interrupted before dispatch.') }
  assert.equal((await channel.deliver(delivery, context)).type, 'transient')
  transport.getActor = actor
  assert.deepEqual(await channel.deliver(delivery, inspection), { type: 'not-applied', reason: 'GITHUB_POST_NOT_STARTED' })
  const [record] = await receipts()
  assert.deepEqual([record.state, record.attempts, posts.length], ['not-applied', 0, 0])
})

test('an approved GitHub POST is journaled before sending and verified by exact platform evidence across restart', async t => {
  const fixture = await outboundFixture(t)
  const { channel, delivery, context, posts, transport, receipts, reopen } = fixture
  const approval = await approveComment(fixture)
  const create = transport.createComment
  let beforePost
  transport.createComment = async request => {
    beforePost = (await receipts())[0]
    await create(request)
    throw new Error('Lost response with private details.')
  }
  const failed = await channel.deliver(delivery, context)
  assert.equal(failed.type, 'unknown')
  assert.doesNotMatch(failed.reason, /private details/u)
  assert.equal(beforePost.state, 'running')
  assert.equal(beforePost.approvalId, approval.id)
  assert.deepEqual(beforePost.ruleIds, ['comment-rule'])
  assert.equal(beforePost.policyRevision, approval.policyRevision)
  assert.doesNotMatch(JSON.stringify(beforePost), /Private Main result|ds-superagent:/u)
  const restarted = await reopen()
  const [unknown] = await restarted.receipts()
  assert.equal(unknown.state, 'unknown')
  const inspect = () => restarted.channel.reconcile(delivery, context)
  const [accepted] = posts
  for (const items of [[], [accepted, accepted], [{ ...accepted, authorId: 'someone-else' }],
    [{ ...accepted, body: `edited ${accepted.body}` }], [{ ...accepted, url: 'https://github.com/acme/repo/issues/43#issuecomment-100' }]]) {
    transport.listComments = async () => ({ items, hasMore: false })
    assert.equal((await inspect()).type, 'unknown')
    assert.equal(await restarted.channel.getReceipt(context.idempotencyKey), undefined)
  }
  transport.listComments = async ({ page }) => ({ items: page === 1 ? [] : posts, hasMore: page === 1 })
  assert.deepEqual(await inspect(), { type: 'success' })
  assert.deepEqual(await restarted.channel.deliver(delivery, context), { type: 'success' })
  assert.equal(posts.length, 1)
  const [applied] = await restarted.receipts()
  assert.equal(applied.operationId, unknown.operationId)
  assert.equal(applied.attempts, 1)
  assert.equal(applied.state, 'applied')
  assert.deepEqual(applied.externalReceipt, { kind: 'github', messageId: accepted.id })
  assert.equal((await restarted.call('operation-approval-list')).approvals[0].status, 'used')
})

test('removing a policy during the GitHub preflight cannot turn its approved dispatch into an unrestricted send', async t => {
  const fixture = await outboundFixture(t)
  const { channel, call, delivery, context, posts, transport, receipts } = fixture
  await approveComment(fixture)
  transport.listComments = async () => {
    await call('operation-policy-delete', { commandId: 'remove-rule', id: 'comment-rule', expectedRevision: 1 })
    return { items: [], hasMore: false }
  }
  const refused = { type: 'permanent', reason: 'OPERATION_NOT_AUTHORIZED' }
  assert.deepEqual(await channel.deliver(delivery, context), refused)
  assert.deepEqual(await channel.deliver(delivery, context), refused)
  assert.equal(posts.length, 0)
  const [unclaimed] = await receipts()
  assert.equal(unclaimed.state, 'not-applied')
  assert.equal(unclaimed.attempts, 0)
})

test('GitHub serializes simultaneous sends and keeps receipts independent when a later report reuses the result slot', { timeout: 10000 }, async t => {
  const { channel, delivery, context, posts, transport, receipts } = await outboundFixture(t)
  const scanned = Promise.withResolvers()
  let scans = 0
  const list = transport.listComments
  transport.listComments = async () => {
    if (++scans === 2) scanned.resolve()
    await scanned.promise
    return { items: [], hasMore: false }
  }
  const results = await Promise.all([channel.deliver(delivery, context), channel.deliver(delivery, context)])
  assert.ok(results.some(result => result.type === 'success'))
  assert.equal(posts.length, 1)
  transport.listComments = list
  const next = { ...delivery, text: 'A different report.', effectGeneration: 'g2', sequence: 2,
    basis: { kind: 'ready-report', reportId: 'next', directionVersion: 2 } }
  const second = { ...context, idempotencyKey: JSON.stringify([next.effectId, next.effectGeneration]) }
  assert.deepEqual(await channel.deliver(next, second), { type: 'success' })
  assert.deepEqual(await channel.deliver(delivery, context), { type: 'success' })
  assert.equal(posts.length, 2)
  const records = await receipts()
  assert.equal(new Set(records.map(item => item.operationId)).size, 2)
  assert.ok(records.every(item => item.deliveryId === delivery.id && item.state === 'applied'))
  assert.deepEqual(records.map(item => [item.generation, item.externalReceipt.messageId]).sort(), [['g1', '100'], ['g2', '101']])
})

test('only explicit GitHub refusals release the dispatch intent and the attempt limit survives restart', async t => {
  const { channel, delivery, context, transport, receipts, reopen } = await outboundFixture(t)
  let calls = 0
  transport.createComment = async () => { calls++; throw new CoreError('GITHUB_HTTP_422', 'Rejected.') }
  for (const attempt of [1, 2, 3]) {
    assert.deepEqual(await channel.deliver(delivery, context), { type: 'permanent', reason: 'GITHUB_HTTP_422' })
    const [record] = await receipts()
    assert.equal(record.state, 'not-applied')
    assert.equal(record.lastVerifiedAttempt, attempt)
  }
  const restarted = await reopen()
  assert.equal((await restarted.channel.deliver(delivery, context)).reason, 'OPERATION_RETRY_EXHAUSTED')
  assert.equal(calls, 3)
})

test('a preflight interruption is verifiably unsent while a missing platform marker after POST stays uncertain', async t => {
  const { channel, delivery, context, posts, transport, receipts, reopen } = await outboundFixture(t)
  const getActor = transport.getActor
  transport.getActor = async () => { throw new Error('Network unavailable before dispatch.') }
  assert.equal((await channel.deliver(delivery, context)).type, 'transient')
  const restarted = await reopen()
  assert.equal((await restarted.channel.reconcile(delivery, context)).type, 'not-applied')
  assert.equal((await receipts())[0].attempts, 0)
  transport.getActor = getActor
  const create = transport.createComment
  transport.createComment = async request => {
    await create(request)
    throw new Error('Connection lost after POST.')
  }
  assert.equal((await restarted.channel.deliver(delivery, context)).type, 'unknown')
  transport.listComments = async () => ({ items: [], hasMore: false })
  assert.equal((await channel.reconcile(delivery, context)).type, 'unknown')
  assert.equal((await channel.deliver(delivery, context)).type, 'unknown')
  assert.equal(posts.length, 1)
  assert.equal((await receipts())[0].state, 'unknown')
})

test('a late GitHub lookup records the real receipt while preserving a concurrent manual stop', async t => {
  const { channel, delivery, context, posts, transport, receipts, call } = await outboundFixture(t)
  const create = transport.createComment
  transport.createComment = async request => {
    await create(request)
    throw new Error('Connection lost after POST.')
  }
  assert.equal((await channel.deliver(delivery, context)).type, 'unknown')
  const [uncertain] = await receipts()
  transport.listComments = async () => {
    await call('operation-receipt-decide', { commandId: 'manual-stop', operationId: uncertain.operationId,
      expectedRevision: uncertain.revision, decision: 'stop' })
    return { items: posts, hasMore: false }
  }
  assert.deepEqual(await channel.reconcile(delivery, context), { type: 'success' })
  const [stopped] = await receipts()
  assert.deepEqual([stopped.state, stopped.decision, stopped.externalReceipt.messageId], ['applied', 'stop', '100'])
  assert.equal(posts.length, 1)
})
