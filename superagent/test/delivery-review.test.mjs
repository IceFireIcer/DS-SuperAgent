import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { Engine } from './engine.ts'
  export { Effects } from './effects.ts'
  export { Deliveries } from './deliveries.ts'
  export { Outbox } from './outbox.ts'
  export { GitHubDeliveryChannel } from './github-delivery.ts'
  export { FeishuDeliveryChannel } from './feishu-delivery.ts'
  export { ProductConnectors } from './product-connectors/index.ts'
  export { ProductCredentialVault } from './product-credential-vault.ts'
  export { deliverySourceGrant, readDeliveryReview, checkDeliveryReceipt } from './delivery-review.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?delivery-review', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Engine, Effects, Deliveries, Outbox, GitHubDeliveryChannel, FeishuDeliveryChannel, ProductConnectors,
  ProductCredentialVault, deliverySourceGrant, readDeliveryReview, checkDeliveryReceipt } = await import(entry).finally(() => loader.deregister())

const target = { instanceId: 'review', conversationId: 'main', mainId: 'main-id', workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' }
const { instanceId, ticketId, mainId, workItemId, workBriefId } = target
const link = { ticketId, workItemId, workBriefId }
const source = { sourceInstanceId: 'product-desktop', actorId: 'owner', allowedActorIds: ['owner'] }
const sourceInstanceId = 'github:demo/project'
const github = { kind: 'github', sourceInstanceId, actorId: 'receiver', allowedActorIds: ['receiver'],
  allowedThreadPrefixes: [`${sourceInstanceId}#`], intake: { allowedRequesterIds: ['alice', 'bob'] } }
const policyKey = JSON.stringify(['policy-state', sourceInstanceId])
const destination = (number, actorId) => ({ sourceInstanceId, actorId, threadId: `${sourceInstanceId}#${number}`, eventId: `pr:${number}` })
const command = ({ deliveryId, sequence, attemptKey }, commandId = 'check-1') => ({ ...target, commandId, deliveryId,
  sequence, attemptKey, expectedDirectionVersion: 2 })

function fixture() {
  const assignment = { id: 'worker', generation: 'g1', sessionId: 'session', ticketId, state: 'running' }
  const records = {
    'main-state': { main: { instanceId, mainId, conversationId: 'main', mainSessionId: 'main-session', generation: 1 } },
    'main-conversation': { main: { mainId, conversationId: 'main', title: 'Delivery' } },
    'work-brief': { brief: { id: workBriefId, instanceId, mainId, mainSessionId: 'main-session', mainMessageId: 'request',
      goal: 'Release', sourceEventId: 'event', target: 'auto', authorization: { ...source, kind: 'authorized-main-actor' } } },
    'work-split': { brief: { workBriefId, sourceEventId: 'event', itemIds: [workItemId] } },
    'work-item': { item: { id: workItemId, workBriefId, sourceEventId: 'event', position: 0, goal: 'Check delivery' } },
    'work-receipt': { item: { ...link, status: 'accepted', nextStep: 'Review' } },
    'work-ticket': { ticket: { ...link } }, 'work-item-ticket': { item: { ...link } },
    ticket: { ticket: { id: ticketId, instanceId, directionVersion: 2, state: 'open', triggerId: 'trigger' } },
    trigger: { trigger: { id: 'trigger', instanceId, source: { ...source, kind: 'desktop' }, eventId: 'event' } },
    intent: { ticket: { id: ticketId, instanceId, ticketId, state: 'running', reason: 'worker-running' } },
    assignment: { ticket: assignment }, 'assignment-history': { '["assignment-history","ticket"]:1': assignment },
    'policy-state': { [policyKey]: { configuration: { allowedRequesterIds: ['alice', 'bob'] } } },
    client: { viewer: { id: 'viewer', grants: [{ instanceId, capabilities: ['read', 'command'] }] } },
  }
  const put = (kind, id, value) => {
    records[kind] ??= {}
    records[kind][id] = structuredClone(value)
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(records[kind]?.[id]) },
    async insert(kind, id, value) { assert.equal(records[kind]?.[id], undefined); put(kind, id, value) },
    async replace(kind, id, value) {
      if (records[kind]?.[id] === undefined) return false
      put(kind, id, value)
      return true
    },
    async remove(kind, id) {
      if (records[kind]?.[id] === undefined) return false
      return delete records[kind][id]
    },
    async scan(kind, { after, limit }) {
      const ids = Object.keys(records[kind] ?? {}).sort().filter(id => !after || id > after)
      const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(records[kind][id]) }))
      return { items, cursor: ids.length > limit ? items.at(-1).id : undefined }
    },
    async list(kind, limit) { return (await tx.scan(kind, { limit })).items.map(row => row.value) },
  }
  const storage = { async transaction(id, run) { assert.equal(id, instanceId); return run(tx) } }
  const sessions = { mainRoute: { provider: 'mock', model: 'main' }, setMainProfile() {}, setRoutes() {}, setRoleInstructions() {},
    run: () => assert.fail('Review must not run a model') }
  const platform = { writes: [], reads: [], available: false }
  const channel = new GitHubDeliveryChannel({
    async getActor() { return 'bot' },
    async getTarget({ objectId }) { return { number: Number(objectId.split(':')[1]) } },
    async listComments({ number }) {
      platform.reads.push(number)
      await platform.onRead?.()
      return { items: platform.writes.filter(post => post.number === number && (number === 1 || platform.available)), hasMore: false }
    },
    async createComment({ number, body }) {
      const id = String(number + 100)
      const post = { number, body, authorId: 'bot', id, url: `https://github.com/demo/project/pull/${number}#issuecomment-${id}` }
      platform.writes.push(post)
      if (number === 2) throw new Error('Lost response')
      return post
    },
  }, { storage, instanceId, sources: [{ sourceInstanceId, host: 'github.com', owner: 'demo', repo: 'project', actorId: 'bot' }] })
  const engine = new Engine(storage, instanceId, source, {}, sessions, [], {}, {}, {}, { channel })
  const effects = new Effects(storage, instanceId)
  const deliveries = new Deliveries(storage, instanceId, effects)
  const outbox = new Outbox(storage, instanceId, deliveries, undefined, undefined, undefined, channel).handler()
  effects.configure({ outbox: {
    async execute(effect, context) {
      const delivery = await deliveries.get(tx, effect.payload.deliveryId)
      return channel.deliver(await deliveries.view(tx, delivery), context)
    },
    reconcile: outbox.reconcile,
  } })
  const options = { engine: { effects, runtimeHealthTarget: engine.runtimeHealthTarget.bind(engine) }, storage, actorId: 'owner',
    client: structuredClone(records.client.viewer), sources: [github, undefined], authorizeSource: async () => ({ authorizedAt: 0 }) }
  async function add(id, to, purpose = 'answer', generation = 1, fields = {}) {
    const effect = await effects.enqueue(tx, { stream: 'outbox', key: id, scope: ticketId, payload: { ticketId, deliveryId: id, purpose, generation } })
    const row = await deliveries.record(tx, { id, ticketId, purpose, text: 'internal content', destination: to,
      basis: { kind: 'ready-report', reportId: 'report', directionVersion: 2 }, ...fields, effectId: effect.id, effectGeneration: effect.generation }, effect)
    return { row, effect }
  }
  const read = request => readDeliveryReview(options, { ...target, ...request })
  const check = request => checkDeliveryReceipt(options, request)
  return { tx, records, options, put, add, engine, effects, deliveries, platform, read, check }
}

test('two recipients, a lost response and a late GitHub marker update the same attempt without another post', async () => {
  const { add, effects, read, check, platform } = fixture()
  await add('first', destination(1, 'alice'), 'result')
  await add('second', destination(2, 'bob'))
  assert.equal(await effects.drain(), 2)
  assert.equal(platform.writes.length, 2)
  const initial = await read()
  const [unknown, sent] = initial.items
  assert.equal(unknown.actorId, 'bob')
  assert.equal(unknown.state, 'unknown')
  assert.equal(unknown.canCheck, true)
  assert.equal(sent.actorId, 'alice')
  assert.equal(sent.state, 'sent')
  assert.equal(sent.receipt.messageId, '101')
  assert.doesNotMatch(JSON.stringify(initial), /internal content|fingerprint|effectGeneration|GITHUB_OUTCOME|idempotencyKey/u)
  const firstCheck = command(unknown)
  assert.equal((await check(firstCheck)).state, 'unknown')
  const lookups = platform.reads.length
  assert.equal((await check(firstCheck)).state, 'unknown')
  assert.equal(platform.reads.length, lookups)
  await assert.rejects(check(command(sent)), { code: 'IDENTITY_CONFLICT' })
  const waiting = (await read()).items[0]
  assert.ok(waiting.checkedAt)
  assert.equal(waiting.attempts, 1)
  platform.available = true
  const late = command(waiting, 'check-2')
  assert.equal((await check(late)).state, 'sent')
  assert.equal((await check(late)).state, 'sent')
  assert.equal((await check(firstCheck)).state, 'sent')
  const latest = await read()
  assert.equal(latest.items.length, 2)
  assert.deepEqual(latest.items[1], sent)
  assert.equal(latest.items[0].attemptKey, unknown.attemptKey)
  assert.equal(latest.items[0].attempts, 1)
  assert.equal(latest.items[0].receipt.messageId, '102')
  assert.equal(latest.items[0].canCheck, false)
  assert.deepEqual(platform.reads, [1, 2, 2, 2])
  assert.equal(platform.writes.length, 2)
})

test('a missing outbox receipt and a late native receipt keep their original generation and send count', async () => {
  const { add, effects, read, check, platform, records, put } = fixture()
  const { row } = await add('second', destination(2, 'bob'))
  await effects.drain()
  const [initial] = (await read()).items
  const key = JSON.stringify([row.effectId, row.effectGeneration])
  const lost = records['effect-receipt'][key]
  put('effect-receipt', key, { ...lost, generation: 'other', state: 'done', delivery: 'sent' })
  const [other] = (await read()).items
  assert.equal(other.state, 'unknown')
  assert.equal(other.canCheck, false)
  await assert.rejects(check(command(other)), { code: 'WORK_VERSION_CHANGED' })
  delete records['effect-receipt'][key]
  const [missing] = (await read()).items
  assert.equal(missing.state, 'unknown')
  assert.equal(missing.attemptKey, initial.attemptKey)
  platform.available = true
  assert.equal((await check(command(missing))).state, 'sent')
  // Simulate a timeout after the native acknowledgement committed, before the outbox settled.
  put('effect-receipt', key, lost)
  const [confirmed] = (await read()).items
  assert.equal(confirmed.state, 'sent')
  assert.equal(confirmed.receipt.messageId, '102')
  assert.equal(confirmed.attemptKey, initial.attemptKey)
  assert.equal(confirmed.attempts, 1)
  assert.equal(confirmed.canCheck, false)
  assert.equal((await check(command(missing, 'late-check'))).state, 'sent')
  assert.deepEqual(platform.reads, [2, 2])
  assert.equal(platform.writes.length, 1)
})

test('review reads preserve pending outbox records and require a current conversation, split and source event', async () => {
  const { add, read, records, platform } = fixture()
  await add('queued', destination(1, 'alice'))
  const outbox = () => ['effect', 'effect-key', 'effect-meta', 'effect-receipt', 'delivery', 'delivery-history',
    'work-command', 'operation-receipt'].map(kind => structuredClone(records[kind]))
  const before = outbox()
  assert.equal((await read()).items[0].state, 'pending')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(outbox(), before)
  assert.deepEqual(platform.writes, [])
  records['work-item'].item.sourceEventId = 'unrelated'
  await assert.rejects(read(), { code: 'NOT_FOUND' })
  records['work-item'].item.sourceEventId = 'event'
  records['work-split'].brief.itemIds = []
  await assert.rejects(read(), { code: 'NOT_FOUND' })
  records['work-split'].brief.itemIds = [workItemId]
  delete records['main-conversation'].main
  await assert.rejects(read(), { code: 'NOT_FOUND' })
})

test('simultaneous checks share the original marker lookup and each caller rechecks its current grant', async () => {
  const { add, effects, read, check, platform, options, records } = fixture()
  await add('second', destination(2, 'bob'))
  await effects.drain()
  const [item] = (await read()).items
  const started = Promise.withResolvers(), resume = Promise.withResolvers()
  platform.onRead = () => { started.resolve(); return resume.promise }
  platform.available = true
  const owner = checkDeliveryReceipt({ ...options, client: undefined }, command(item, 'owner'))
  await started.promise
  const viewer = check(command(item, 'viewer'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await read()).items[0].checkedAt, null)
  records.client.viewer.revokedAt = Date.now()
  resume.resolve()
  await assert.rejects(viewer, { code: 'CLIENT_REVOKED' })
  assert.equal((await owner).state, 'sent')
  assert.deepEqual(platform.reads, [2, 2])
  assert.equal(platform.writes.length, 1)
})

test('source withdrawal covers checks, old grants and PR conditions without hiding unrelated local delivery', async () => {
  const { options, add, effects, read, check, platform, put } = fixture()
  const { row } = await add('second', destination(2, 'bob'))
  await effects.drain()
  const id = `${JSON.stringify(['delivery-condition', ticketId])}:1`
  put('delivery-condition', id, { id, instanceId, ticketId, kind: 'pr', sourceInstanceId, repo: 'demo/project',
    number: 2, state: 'draft', createdAt: row.createdAt, updatedAt: row.createdAt })
  let since = 0
  options.authorizeSource = async (tx, provider, sourceId) => {
    assert.equal(tx.instanceId, instanceId)
    assert.equal(provider, 'github')
    assert.equal(sourceId, sourceInstanceId)
    if (since !== undefined) return { authorizedAt: since }
  }
  const initial = await read()
  assert.equal(initial.conditions.length, 1)
  const request = command(initial.items[0])
  platform.onRead = () => { since = undefined }
  await assert.rejects(check(request), { code: 'NOT_FOUND' })
  await add('local', { sourceInstanceId: 'product-desktop', actorId: 'owner', eventId: 'request' })
  assert.deepEqual((await read()).items.map(item => item.platform), ['local'])
  since = row.createdAt + 1
  const reconnected = await read()
  assert.deepEqual(reconnected.conditions, [])
  assert.deepEqual(reconnected.items.map(item => item.platform), ['local'])
  await assert.rejects(check(request), { code: 'NOT_FOUND' })
  assert.deepEqual(platform.reads, [2, 2])
  assert.equal(platform.writes.length, 1)
})

test('live source or chat access removed during the read invalidates the entire stale snapshot', async () => {
  const { options, add, read } = fixture()
  await add('second', destination(2, 'bob'))
  let calls = 0
  options.authorizeSource = async () => ++calls === 1 ? { authorizedAt: 0 } : undefined
  await assert.rejects(read(), { code: 'WORK_VERSION_CHANGED' })
  delete options.authorizeSource
  assert.deepEqual((await read()).items, [])
  await add('chat', { sourceInstanceId: 'im:paired', actorId: 'owner', threadId: 'paired', eventId: 'message' })
  let paired = true
  options.authorizeIm = async () => { const result = paired; paired = false; return result }
  await assert.rejects(read(), { code: 'WORK_VERSION_CHANGED' })
  assert.deepEqual((await read()).items, [])
})

test('a late lookup cannot attach its receipt or last-check time to a replacement delivery', async () => {
  const { add, effects, read, check, platform } = fixture()
  await add('second', destination(2, 'bob'))
  await effects.drain()
  const [original] = (await read()).items
  platform.available = true
  platform.onRead = () => add('second', destination(1, 'alice'), 'answer', 2)
  await assert.rejects(check(command(original)), { code: 'NOT_FOUND' })
  const [current, historical] = (await read()).items
  assert.equal(current.state, 'pending')
  assert.equal(current.checkedAt, null)
  assert.equal(current.receipt, undefined)
  assert.notEqual(current.attemptKey, original.attemptKey)
  assert.equal(historical.attemptKey, original.attemptKey)
  assert.equal(historical.receipt.messageId, '102')
  assert.equal(platform.writes.length, 1)
})

test('review and check enforce the work link, current requester, thread, client grant, version and original generation', async () => {
  const { add, effects, records, options, read, check, platform } = fixture()
  await add('second', destination(2, 'bob'))
  await effects.drain()
  const request = command((await read()).items[0])
  await assert.rejects(check({ ...request, expectedDirectionVersion: 1 }), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(check({ ...request, sequence: 4 }), { code: 'NOT_FOUND' })
  await assert.rejects(check({ ...request, attemptKey: 'other' }), { code: 'NOT_FOUND' })
  await assert.rejects(read({ mainId: 'sibling' }), { code: 'NOT_FOUND' })
  await assert.rejects(read({ ticketId: 'other' }), { code: 'NOT_FOUND' })
  records.client.viewer.grants[0].capabilities = ['read']
  assert.equal((await read()).items[0].canCheck, false)
  await assert.rejects(check(request), { code: 'INSTANCE_NOT_AUTHORIZED' })
  records.client.viewer.grants[0].capabilities.push('command')
  options.sources = [{ ...github, allowedThreadPrefixes: [], allowedThreadIds: [`${sourceInstanceId}#1`] }]
  assert.deepEqual((await read()).items, [])
  options.sources = [github]
  records['policy-state'][policyKey].configuration.allowedRequesterIds = ['alice']
  assert.deepEqual((await read()).items, [])
  await assert.rejects(check(request), { code: 'NOT_FOUND' })
  records['policy-state'][policyKey].configuration.allowedRequesterIds.push('bob')
  await add('second', destination(1, 'alice'), 'answer', 2)
  const next = (await read()).items
  assert.deepEqual(next.map(item => item.state), ['pending', 'dropped'])
  assert.notEqual(next[0].attemptKey, next[1].attemptKey)
  await assert.rejects(check(request), { code: 'NOT_FOUND' })
  records.client.viewer.revokedAt = 4
  await assert.rejects(read(), { code: 'CLIENT_REVOKED' })
  assert.deepEqual(platform.reads, [2])
  assert.equal(platform.writes.length, 1)
})

test('a pre-dispatch redirect supersedes the previous audience and pagination rejects a changed visibility snapshot', async () => {
  const { add, deliveries, tx, records, read } = fixture()
  const { row, effect } = await add('redirect', destination(1, 'alice'), 'result')
  await deliveries.record(tx, { ...row, destination: destination(2, 'bob') }, { ...effect, state: 'running', token: 'lease' })
  await add('local', { sourceInstanceId: 'product-desktop', actorId: 'owner', eventId: 'request' })
  await add('foreign', { sourceInstanceId: 'product-desktop', actorId: 'other', eventId: 'hidden' })
  const first = await read({ limit: 1 })
  const second = await read({ limit: 1, after: first.cursor })
  assert.equal(first.items[0].platform, 'local')
  assert.equal(second.items[0].actorId, 'bob')
  assert.equal(second.cursor, undefined)
  records['policy-state'][policyKey].configuration.allowedRequesterIds = ['alice']
  await assert.rejects(read({ after: first.cursor }), { code: 'WORK_VERSION_CHANGED' })
  assert.deepEqual((await read()).items.map(item => item.deliveryId), ['local'])
  await assert.rejects(read({ limit: 101 }), { code: 'INVALID_INPUT' })
})

test('Worker report, completed Main reply, external receipt and open PR conditions remain independent', async () => {
  const { read, records, put } = fixture()
  for (const [index, state] of ['open', 'draft', 'merged', 'closed'].entries()) {
    const id = `${JSON.stringify(['delivery-condition', ticketId])}:${index}`
    put('delivery-condition', id, { id, instanceId, ticketId, kind: 'pr', sourceInstanceId, repo: 'demo/project',
      number: index + 1, state, createdAt: 3, updatedAt: 4, basis: 'private basis' })
  }
  records.intent.ticket = { ...records.intent.ticket, state: 'ready', reason: 'ready-report' }
  records.assignment.ticket.state = 'ended'
  put('report', ticketId, { id: 'report', ticketId, assignmentId: 'worker', sessionId: 'session', kind: 'ready',
    directionVersion: 2, createdAt: 5, artifacts: [], evidence: 'Verified', result: 'Done' })
  const report = await read()
  assert.deepEqual(report.workerReport, { createdAt: 5 })
  assert.equal(report.mainSummary, false)
  const update = { ...link, id: 'update', status: 'success', createdAt: 6 }
  put('work-update-head', workItemId, update)
  put('work-update', 'update', { mainId, update, receipt: records['work-receipt'].item,
    outcome: { ...link, status: 'success', reportId: 'report' } })
  put('main-update-command', 'update', { state: 'completed', sequence: 2, attempt: 1, messageId: 'main-update:update:1' })
  put('main-message', '0000000000000002', { id: 'reply:main-update:update:1', sequence: 2, role: 'main', status: 'completed', text: 'Summary' })
  const final = await read()
  assert.equal(final.mainSummary, true)
  assert.deepEqual(final.items, [])
  assert.deepEqual(final.conditions.map(item => item.state), ['open', 'draft', 'merged', 'closed'])
  assert.doesNotMatch(JSON.stringify(final.conditions), /private basis/u)
  records.report.ticket.directionVersion = 1
  assert.equal((await read()).workerReport, null)
})

test('Feishu and paired chat require the current target grant and never use a sending reconciliation adapter', async () => {
  const { options, add, read, check, put, effects } = fixture()
  const feishu = { kind: 'feishu', sourceInstanceId: 'feishu:tenant:chat,other:app:demo', actorId: 'receiver',
    allowedActorIds: ['receiver'], allowedThreadIds: ['feishu:tenant:chat'], intake: { allowedRequesterIds: ['author'] } }
  options.sources = [feishu]
  options.authorizeIm = async (_tx, thread, event) => thread === 'paired' && event === 'message'
  await add('chat', { sourceInstanceId: 'im:paired', actorId: 'owner', threadId: 'paired', eventId: 'message' })
  const { row } = await add('reply', { sourceInstanceId: feishu.sourceInstanceId, actorId: 'author', threadId: 'feishu:tenant:chat', eventId: 'message:3' },
    'attention', 1, { text: 'private'.repeat(80), basis: { kind: 'waiting-attention', attentionId: 'question' } })
  const key = JSON.stringify([row.effectId, row.effectGeneration])
  put('effect-receipt', key, { id: row.effectId, generation: row.effectGeneration, state: 'unknown', delivery: 'unknown', attempts: 1 })
  const [reply, chat] = (await read()).items
  assert.equal(chat.platform, 'im')
  assert.equal(reply.canCheck, false)
  effects.reconcile = () => assert.fail('Feishu reconciliation can issue a write')
  await assert.rejects(check(command(reply)), { code: 'NOT_FOUND' })
  const receiptKey = JSON.stringify(['feishu-delivery-receipt', feishu.sourceInstanceId, row.id, key])
  let receipt
  let sends = 0
  options.feishuMaxTextChars = 200
  const channel = new FeishuDeliveryChannel({ async replyMessage() { sends++; return { messageId: 'im-3' } } },
    { maxTextChars: options.feishuMaxTextChars, recordReceipt: async value => { receipt = value } })
  await channel.deliver(row, { signal: new AbortController().signal, idempotencyKey: key })
  for (const invalid of [{ idempotencyKey: 'wrong-generation' }, { recordedAt: row.createdAt - 1 }, { fingerprint: 'different-target' }]) {
    put('channel-cursor', receiptKey, { ...receipt, ...invalid })
    const unverified = (await read()).items[0]
    assert.equal(unverified.receipt, undefined)
    assert.equal(unverified.state, 'unknown')
    assert.equal(unverified.canCheck, false)
  }
  put('channel-cursor', receiptKey, receipt)
  options.authorizeIm = async () => false
  const refreshed = await read()
  assert.equal(refreshed.items.length, 1)
  assert.equal(refreshed.items[0].attemptKey, reply.attemptKey)
  assert.equal(refreshed.items[0].state, 'sent')
  assert.equal(refreshed.items[0].receipt.messageId, 'im-3')
  assert.deepEqual(await read(), refreshed)
  assert.equal(sends, 1)
  assert.doesNotMatch(JSON.stringify(refreshed), /other:app:demo|fingerprint|private/u)
})

test('receipt access respects connector scope, the selected outbound resource and the newest authorization boundary', async t => {
  const { add, options, put, records, read, check, effects, platform } = fixture()
  const sources = { github: { owner: 'demo', repo: 'project' }, feishu: { appId: 'demo', tenantKey: 'tenant' } }
  const available = new Set()
  const store = {
    async readRecord(id) { if (available.has(id)) return { kind: 'api-key', key: 'fixture' } },
    async modifyRecord() { assert.fail('Receipt inspection cannot change credentials') },
    async deleteRecord() { assert.fail('Receipt inspection cannot remove credentials') },
  }
  const vault = new ProductCredentialVault(store)
  const connectors = new ProductConnectors({ storage: options.storage, instanceId, records: store, sources })
  t.after(() => connectors.close())
  const reference = vault.referenceFor(instanceId, 'connector')
  const vaultReference = vault.referenceFor(instanceId, 'selected')
  available.add(reference)
  available.add(vaultReference)
  const githubBinding = { provider: 'github', ...sources.github, access: 'public' }
  const feishuBinding = { provider: 'feishu', ...sources.feishu }
  const grant = { reference, authorizedAt: 10, expiresAt: null, method: 'oauth' }
  put('product-connectors-state', 'main', { connectors: {
    github: { revision: 1, grant: { ...grant, binding: githubBinding } },
    feishu: { revision: 1, clientId: 'demo', clientSecretReference: reference, grant: { ...grant, binding: feishuBinding } },
  } })
  options.authorizeSource = (tx, provider, id) => deliverySourceGrant(tx, id, { provider, ...sources[provider], purpose: 'outbound' }, connectors, vault)
  const { row } = await add('reply', destination(2, 'bob'))
  await effects.drain()
  const initial = (await read()).items[0]
  assert.equal(initial.canCheck, true)
  const connector = records['product-connectors-state'].main.connectors.github
  connector.grant.binding.repo = 'other'
  assert.deepEqual((await read()).items, [])
  connector.grant.binding.repo = 'project'
  connector.grant.expiresAt = 1
  assert.deepEqual((await read()).items, [])
  connector.grant.expiresAt = null
  const scope = { role: 'router', sourceInstanceId }
  const outbound = { scope, purposes: ['outbound'], grantedAt: row.createdAt }
  put('product-github-credential', sourceInstanceId, { resourceId: 'selected', updatedAt: row.createdAt })
  put('resource-credential', 'selected', { id: 'selected', instanceId, status: 'active', vaultReference, grants: [outbound] })
  const resource = records['resource-credential'].selected
  assert.equal((await read()).items[0].attemptKey, initial.attemptKey)
  for (const invalid of [{ role: 'main' }, { sourceInstanceId: 'github:demo/other' }, { sourceInstanceId: undefined },
    { workItemId }, { environmentId: 'local' }]) {
    resource.grants = [{ ...outbound, scope: { ...scope, ...invalid } }]
    assert.deepEqual((await read()).items, [])
  }
  resource.grants = [{ ...outbound, purposes: ['source'] }]
  await assert.rejects(check(command(initial)), { code: 'NOT_FOUND' })
  resource.grants = [{ ...outbound, grantedAt: row.createdAt + 1 }]
  assert.deepEqual((await read()).items, [])
  resource.grants = [outbound]
  available.delete(vaultReference)
  assert.deepEqual((await read()).items, [])
  available.add(vaultReference)
  resource.status = 'deleted'
  assert.deepEqual((await read()).items, [])
  put('product-github-credential', sourceInstanceId, { resourceId: null, updatedAt: row.createdAt + 1 })
  assert.deepEqual((await read()).items, [])
  assert.deepEqual(platform.reads, [2])
  assert.equal(platform.writes.length, 1)

  const id = 'feishu:tenant:chat:app:demo'
  const access = binding => options.storage.transaction(instanceId, tx => deliverySourceGrant(tx, id, binding, connectors, vault))
  assert.deepEqual(await access({ ...feishuBinding, purpose: 'outbound' }), { authorizedAt: 10 })
  await assert.rejects(access({ ...feishuBinding, tenantKey: 'other', purpose: 'outbound' }), { code: 'GRANT_DENIED' })
  assert.deepEqual(await access('legacy-feishu'), { authorizedAt: 0 })
  put('product-feishu-credential', id, { resourceId: 'selected', updatedAt: 20 })
  assert.equal(await access('legacy-feishu'), undefined)
  resource.status = 'active'
  resource.grants = [{ ...outbound, scope: { role: 'router', sourceInstanceId: id }, grantedAt: 12 }]
  assert.deepEqual(await access({ ...feishuBinding, purpose: 'outbound' }), { authorizedAt: 20 })
})

const legacyCommand = (row, commandId = `reconcile:${row.ticketId}:${row.id}:${row.sequence}`) => ({ commandId, ticketId: row.ticketId, deliveryId: row.id })
const hash = value => createHash('sha256').update(value).digest('hex')

test('legacy GitHub reconciliation reads the original marker, retries a missing receipt and replays without sending', async () => {
  const { engine, add, effects, records, platform } = fixture()
  const { row } = await add('second', destination(2, 'bob'))
  await effects.drain()
  const request = legacyCommand(row)
  engine.effects.wake = () => assert.fail('Receipt checking must not wake the outbox')
  await assert.rejects(engine.reconcileDelivery({ ...request, sequence: row.sequence }), { code: 'INVALID_INPUT' })
  await assert.rejects(engine.reconcileDelivery({ ...request, ticketId: 'missing' }), { code: 'NOT_FOUND' })
  await assert.rejects(engine.reconcileDelivery(legacyCommand(row, `${request.commandId}0`)), { code: 'WORK_VERSION_CHANGED' })
  const pending = await engine.reconcileDelivery(request)
  assert.deepEqual([pending.state, pending.attempts, pending.reconcileRequired], ['unknown', 1, true])
  platform.available = true
  const sent = await engine.reconcileDelivery(request)
  assert.deepEqual([sent.state, sent.attempts, sent.platformReceipt.messageId], ['sent', 1, '102'])
  assert.deepEqual(await engine.reconcileDelivery(request), sent)
  const other = await add('other', destination(1, 'alice'))
  await assert.rejects(engine.reconcileDelivery(legacyCommand(other.row, request.commandId)), { code: 'IDENTITY_CONFLICT' })
  records['policy-state'][policyKey].configuration.allowedRequesterIds = ['alice']
  await assert.rejects(engine.reconcileDelivery(request), { code: 'SOURCE_NOT_AUTHORIZED' })
  records['policy-state'][policyKey].configuration.allowedRequesterIds.push('bob')
  records.trigger.trigger.source.actorId = 'another-owner'
  await assert.rejects(engine.reconcileDelivery(request), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.deepEqual(platform.reads, [2, 2, 2])
  assert.equal(platform.writes.length, 1)
})

test('legacy checks retain requester authorization on redirected results and recheck it after inspection', async () => {
  const { add, effects, engine, records, platform } = fixture()
  records.trigger.trigger.deliveryOrigin = { source: github, sourceEventId: 'native', authorId: 'alice', threadId: `${sourceInstanceId}#1`, eventId: 'pr:1' }
  const { row } = await add('second', destination(2, 'bob'), 'result')
  await effects.drain()
  const request = legacyCommand(row, 'opaque-v1')
  const policy = records['policy-state'][policyKey].configuration
  for (const allowed of [['alice'], ['bob']]) {
    policy.allowedRequesterIds = allowed
    assert.equal((await engine.reconcileDelivery(request)).state, 'unknown')
  }
  assert.deepEqual(platform.reads, [2])
  policy.allowedRequesterIds = ['alice', 'bob']
  platform.onRead = () => { policy.allowedRequesterIds = ['bob'] }
  await assert.rejects(engine.reconcileDelivery(request), { code: 'SOURCE_NOT_AUTHORIZED' })
  platform.onRead = undefined
  policy.allowedRequesterIds.push('alice')
  platform.available = true
  assert.equal((await engine.reconcileDelivery(request)).state, 'sent')
  assert.equal(platform.writes.length, 1)
  assert.deepEqual(platform.reads, [2, 2, 2])
})

test('legacy and namespaced commands cannot return a replacement attempt or an answer after client revocation', async () => {
  const { add, effects, engine, records, platform, put } = fixture()
  const { row } = await add('second', destination(2, 'bob'))
  await effects.drain()
  const client = legacyCommand(row, `client:viewer:${hash(legacyCommand(row).commandId)}`)
  platform.onRead = () => { records.client.viewer.revokedAt = 20 }
  await assert.rejects(engine.reconcileDelivery(client), { code: 'CLIENT_REVOKED' })
  await assert.rejects(engine.reconcileDelivery(client), { code: 'CLIENT_REVOKED' })
  const old = legacyCommand(row, 'opaque')
  const key = hash(JSON.stringify([source.sourceInstanceId, source.actorId, old.commandId]))
  const receipt = { fingerprint: hash(JSON.stringify(['delivery-reconcile-v1', ticketId, row.id])), ticketId, deliveryId: row.id,
    state: 'failed', attempt: 1 }
  put('work-command', key, receipt)
  platform.available = true
  platform.onRead = () => add(row.id, destination(1, 'alice'), 'answer', 2)
  await assert.rejects(engine.reconcileDelivery(old), { code: 'WORK_VERSION_CHANGED' })
  assert.equal(records['work-command'][key].attempt, 2)
  assert.equal(records['work-command'][key].state, 'failed')
  await assert.rejects(engine.reconcileDelivery(old), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(engine.reconcileDelivery(legacyCommand(row)), { code: 'WORK_VERSION_CHANGED' })
  put('work-command', key, { ...receipt, state: 'completed' })
  await assert.rejects(engine.reconcileDelivery(old), { code: 'WORK_VERSION_CHANGED' })
  assert.equal(records.delivery.second.sequence, row.sequence + 1)
  assert.equal(platform.writes.length, 1)
  assert.deepEqual(platform.reads, [2, 2, 2])
})

test('legacy inspection never dispatches pending or uncertain Feishu, paired chat or pending GitHub deliveries', async () => {
  const { add, engine, put, records } = fixture()
  const feishu = { sourceInstanceId: 'feishu:tenant:chat:app:demo', threadId: 'feishu:tenant:chat', actorId: 'owner', eventId: 'message:1' }
  const chat = { sourceInstanceId: 'im:paired', actorId: 'owner', threadId: 'paired', eventId: 'message' }
  put('source-event', 'trigger', { instanceId, source: { ...source, kind: 'im', sourceInstanceId: chat.sourceInstanceId },
    authorId: 'owner', objectId: chat.eventId, threadId: chat.threadId })
  let paired = true
  engine.configureImSourceAuthority(async () => paired)
  engine.effects.wake = () => assert.fail('No background dispatch')
  engine.effects.reconcile = () => assert.fail('This adapter can resend messages')
  for (const [id, recipient] of [['github', destination(1, 'alice')], ['feishu', feishu], ['chat', chat]]) {
    put('policy-state', JSON.stringify(['policy-state', recipient.sourceInstanceId]), { configuration: { allowedRequesterIds: [recipient.actorId] } })
    const { row } = await add(id, recipient)
    const request = legacyCommand(row)
    const effect = JSON.stringify([row.effectId, row.effectGeneration])
    records['effect-receipt'][effect].attempts = 1
    assert.equal((await engine.reconcileDelivery(request)).state, 'pending')
    if (id === 'github') continue
    Object.assign(records['effect-receipt'][effect], { state: 'unknown', delivery: 'unknown' })
    assert.equal((await engine.reconcileDelivery(request)).state, 'unknown')
    delete records['effect-receipt'][effect]
    assert.equal((await engine.reconcileDelivery(request)).state, 'unknown')
  }
  paired = false
  await assert.rejects(engine.reconcileDelivery(legacyCommand(records.delivery.chat)), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('standalone delivery adapters retain the v1 retry after an explicit not-applied response', async () => {
  const { options, add, records } = fixture()
  const local = { ...source, sourceInstanceId: 'desktop' }
  records.trigger.trigger.source = { ...local, kind: 'desktop' }
  const attempts = []
  const engine = new Engine(options.storage, instanceId, local, {})
  engine.effects.configure({ outbox: {
    async execute(_effect, context) {
      attempts.push(['send', context.idempotencyKey])
      return attempts.length === 1 ? { type: 'unknown', reason: 'LOST_RESPONSE' } : { type: 'success' }
    },
    async reconcile(_effect, context) {
      attempts.push(['check', context.idempotencyKey])
      return { type: 'not-applied', reason: 'CONFIRMED_NOT_APPLIED' }
    },
  } })
  const { row } = await add('standalone', { sourceInstanceId: 'desktop', actorId: 'owner', eventId: 'local' })
  await engine.effects.drain()
  const request = legacyCommand(row, 'retry')
  assert.equal((await engine.reconcileDelivery(request)).state, 'pending')
  assert.equal((await engine.reconcileDelivery(request)).state, 'sent')
  assert.equal((await engine.reconcileDelivery(request)).state, 'sent')
  const key = JSON.stringify([row.effectId, row.effectGeneration])
  assert.deepEqual(attempts, [['send', key], ['check', key], ['send', key]])
})
