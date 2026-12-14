import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as core from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

test('Feishu evaluates authorized group context only in auto and keeps addressed requests on Main', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-feishu-classification-'))
  const calls = []
  let storage, engine, native
  t.after(async () => {
    await engine?.shutdown()
    await storage?.close()
    await native?.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* (options) {
    const text = options.messages[0].content[0].text
    if (text.startsWith('Classify "Please close')) { yield* textResponse('{"kind":"request"}'); return }
    const candidates = JSON.parse(text.split('\n').at(-1))
    calls.push({ candidates, model: options.model })
    yield* textResponse(JSON.stringify(candidates.map(({ eventId }) => ({ eventId, outcome: 'accept',
      reason: 'A group member needs a follow-up.', evidence: 'Unresolved group incident.' }))))
  })
  const instanceId = 'private'
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const auxiliary = new core.AuxiliaryModels(storage, instanceId, native)
  await auxiliary.configure({ instanceId, commandId: 'enable', expectedRevision: 0, purpose: 'classification',
    enabled: true, provider: 'mock', model: 'group-classifier', scopes: ['feishu'] })
  await auxiliary.dispatch('auxiliary-model-check', { instanceId, purpose: 'classification', expectedRevision: 1 })
  engine = new core.Engine(storage, instanceId, { kind: 'feishu', sourceInstanceId: 'feishu:tenant:group', actorId: 'bot',
    allowedActorIds: ['bot'], allowedThreadPrefixes: ['feishu:tenant:group:message:'], versionOrder: 'sequence',
    intake: { mode: 'off', maxBatchSize: 4, maxAttempts: 1, timeoutMs: 3000, allowedRequesterIds: ['alice'],
      allowedBotActorIds: [], rules: [{ id: 'discussion', mode: 'inferred', actorKinds: ['human'], addressing: ['ambient'] }] } })
  await engine.configureSourceClassification(auxiliary)
  const source = new core.FeishuSource(storage, instanceId, engine, { tenantKey: 'tenant', chatIds: ['group'], selfActorIds: ['bot'], mainIntake: true })
  const event = (id, overrides = {}) => ({ eventId: `event-${id}`, cursor: String(id), tenantKey: 'tenant', chatId: 'group', chatType: 'group',
    messageId: `message-${id}`, rootId: 'incident', senderId: 'alice', senderKind: 'human', mentionIds: [], text: `Incident ${id}`,
    createTime: String(1700000000000 + id), updateTime: String(1700000000000 + id), ...overrides })
  const mode = async value => {
    const { policy, revision } = await engine.getIntakePolicy()
    await engine.updateIntakePolicy({ commandId: value, expectedRevision: revision, policy: { ...policy, mode: value } })
  }
  assert.equal((await source.receive(event(1))).intake.reason, 'INFERENCE_OFF')
  await mode('observe')
  assert.equal((await source.receive(event(2))).intake.routeReason, 'OBSERVE_ONLY')
  await mode('auto')
  assert.equal((await source.receive(event(3, { senderId: 'guest' }))).intake.reason, 'ACTOR_NOT_ALLOWED')
  const direct = await source.receive(event(4, { rootId: 'direct', mentionIds: ['bot'] }))
  assert.equal(direct.intake.route, 'main')
  assert.deepEqual(calls, [])
  const candidate = await source.receive(event(5))
  await engine.drainClassifications()
  const { items } = await engine.listEvaluations(candidate.intake.evidence.threadId)
  assert.deepEqual(items.map(batch => [batch.classification.mode, batch.classification.calls]), [['observe', 0], ['auto', 1]])
  assert.equal(items[1].items[0].outcome, 'accepted')
  assert.equal(items[1].items[0].eventId, candidate.eventId)
  assert.equal((await engine.listTickets()).items.length, 1)
  assert.equal((await source.receive(event(5))).reason, 'SOURCE_REPLAY')
  await engine.drainClassifications()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'group-classifier')
  assert.deepEqual(calls[0].candidates.map(item => item.text), ['Incident 5'])
  assert.equal((await engine.getSourceReceipt('feishu:event-5')).intake.evidence.ticketIds[0], items[1].receipts[0].ticketId)
})

test('an addressed Feishu request enters Main while discussion and bot messages do not', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-main-feishu-'))
  const turns = []
  let storage, native, sessions, engine, environment
  t.after(async () => {
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await environment?.close()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* (options) {
    turns.push(lastUserText(options))
    yield* textResponse('Main read the Feishu request.')
  })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  environment = await core.LocalEnvironment.open({ id: 'workspace', instanceId: 'private', root: workspace,
    allowedActorIds: ['bot'], permissions: ['read', 'write'], commands: {} })
  sessions = new core.NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  engine = new core.Engine(storage, 'private', { kind: 'feishu', sourceInstanceId: 'feishu:tenant:group', actorId: 'bot',
    allowedActorIds: ['bot'], allowedThreadPrefixes: ['feishu:tenant:'], versionOrder: 'sequence',
    intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000,
      allowedRequesterIds: ['alice'], allowedBotActorIds: [], rules: [] } }, {}, sessions, [environment])
  await engine.openMain({ instanceId: 'private' })
  const source = new core.FeishuSource(storage, 'private', engine, { tenantKey: 'tenant', chatIds: ['group'],
    selfActorIds: ['bot'], mainIntake: true })
  const event = (eventId, messageId, overrides = {}) => ({ eventId, cursor: eventId, tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', messageId, senderId: 'alice', senderKind: 'human', text: 'Please handle this request.',
    createTime: '1700000000000', updateTime: '1700000000000', mentionIds: ['bot'], ...overrides })
  const receipt = await source.receive(event('1', 'om_request'))
  assert.equal(receipt.status, 'recorded')
  assert.deepEqual([receipt.intake.decision, receipt.intake.route, receipt.intake.evidence.addressing], ['explicit', 'main', 'mention'])
  assert.equal((await engine.listTickets()).items.length, 0)
  assert.equal((await engine.getMainSources({ instanceId: 'private' })).items.length, 1)
  assert.equal((await engine.getMainSources({ instanceId: 'private' })).items[0].threadId,
    'feishu:tenant:group:message:om_request')
  assert.equal((await source.receive(event('1', 'om_request'))).reason, 'SOURCE_REPLAY')
  const ambient = await source.receive(event('2', 'om_ambient', { mentionIds: [] }))
  assert.deepEqual([ambient.intake.decision, ambient.intake.reason, ambient.intake.route], ['background', 'AMBIENT', 'background'])
  await source.receive(event('3', 'om_bot', { senderId: 'bot', senderKind: 'bot' }))
  const denied = await source.receive(event('4', 'om_other', { senderId: 'bob' }))
  assert.deepEqual([denied.intake.decision, denied.intake.reason, denied.intake.route], ['ignore', 'ACTOR_NOT_ALLOWED', 'none'])
  await source.receive(event('5', 'om_unrelated_reply', { rootId: 'om_unrelated_root', mentionIds: [] }))
  assert.equal((await engine.getMainSources({ instanceId: 'private' })).items.length, 1)
  for (let index = 0; index < 8; index++) await engine.effects.drain()
  const page = await engine.getRecentMainConversation({ instanceId: 'private', limit: 20 })
  assert.equal(page.sources.length, 1)
  assert.equal(page.messages.find(message => message.source?.eventId === receipt.eventId)?.source.kind, 'feishu',
    JSON.stringify({ messages: page.messages, sources: page.sources, turns }))
  assert.match(turns[0], /^\[Feishu request\]/u)
  assert.equal(turns.length, 1)
  assert.equal((await engine.listTickets()).items.length, 0, 'Main text must not create a Router Ticket')
})

test('a no-work Main reply is delivered through a durable Feishu source reply', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-main-feishu-no-work-'))
  const turns = []
  const replies = []
  let storage, native, sessions, engine
  t.after(async () => {
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* (options) {
    turns.push(lastUserText(options))
    yield* textResponse('I cannot identify a justified task from this request.')
  })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = new core.NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const channel = new core.FeishuDeliveryChannel({ replyMessage: async request => {
    replies.push(request)
    return { messageId: `reply-${replies.length}` }
  } }, { sourceInstanceId: 'feishu:tenant:group' })
  const binding = { kind: 'feishu', sourceInstanceId: 'feishu:tenant:group', actorId: 'bot',
    allowedActorIds: ['bot'], allowedThreadPrefixes: ['feishu:tenant:'], versionOrder: 'sequence',
    intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000,
      allowedRequesterIds: ['alice'], allowedBotActorIds: [], rules: [] } }
  engine = new core.Engine(storage, 'private', binding, {}, sessions, [], {}, {}, {}, { channel })
  const source = new core.FeishuSource(storage, 'private', engine, { tenantKey: 'tenant', chatIds: ['group'],
    selfActorIds: ['bot'], mainIntake: true })
  const receipt = await source.receive({ eventId: 'no-work-1', cursor: '1', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', messageId: 'om_question', senderId: 'alice', senderKind: 'human',
    text: 'Could you clarify what this team does?', mentionIds: ['bot'], createTime: '1700000000000', updateTime: '1700000000000' })
  assert.equal(receipt.status, 'recorded')
  for (let index = 0; index < 8; index++) await engine.effects.drain()
  assert.equal((await engine.listTickets()).items.length, 0)
  assert.equal(replies.length, 1)
  assert.equal(replies[0].messageId, 'om_question')
  assert.equal(replies[0].text, 'I cannot identify a justified task from this request.')
  const sourceId = (await engine.getMainSources({ instanceId: 'private' })).items[0].id
  const delivery = await engine.getMainSourceDeliveries({ instanceId: 'private', sourceId })
  assert.deepEqual(delivery.items.map(item => [item.purpose, item.state, item.destination.actorId]), [['result', 'sent', 'alice']])
  assert.match(replies[0].uuid, /^[a-f0-9]{32}$/u)
  assert.match(turns[0], /If no work is justified, give a brief answer to this requester only/u)
  const effects = await engine.effects.list()
  assert.equal(effects.items.length, 0, 'the durable source reply effect is settled')
  assert.equal((await source.receive({ eventId: 'no-work-1', cursor: '1', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', messageId: 'om_question', senderId: 'alice', senderKind: 'human',
    text: 'Could you clarify what this team does?', mentionIds: ['bot'], createTime: '1700000000000', updateTime: '1700000000000' })).reason,
  'SOURCE_REPLAY')
  await engine.effects.drain()
  assert.equal(replies.length, 1, 'source replay does not enqueue a second outbound reply')
})

test('an edited Feishu question cannot receive a queued Main reply', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-main-feishu-stale-'))
  let storage, native, sessions, engine
  const replies = []
  t.after(async () => {
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* () { yield* textResponse('Original answer.') })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = new core.NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const channel = new core.FeishuDeliveryChannel({ replyMessage: async request => {
    replies.push(request)
    return { messageId: 'om_reply' }
  } }, { sourceInstanceId: 'feishu:tenant:group' })
  engine = new core.Engine(storage, 'private', { kind: 'feishu', sourceInstanceId: 'feishu:tenant:group', actorId: 'bot',
    allowedActorIds: ['bot'], allowedThreadPrefixes: ['feishu:tenant:'], versionOrder: 'sequence',
    intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000,
      allowedRequesterIds: ['alice'], allowedBotActorIds: [], rules: [] } }, {}, sessions, [], {}, {}, {}, { channel })
  const source = new core.FeishuSource(storage, 'private', engine, { tenantKey: 'tenant', chatIds: ['group'],
    selfActorIds: ['bot'], mainIntake: true })
  const event = (id, version, text, extra = {}) => ({ eventId: id, cursor: id, tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', messageId: 'om_question', senderId: 'alice', senderKind: 'human', text,
    mentionIds: ['bot'], createTime: '1700000000000', updateTime: version, ...extra })
  await source.receive(event('1', '1700000000000', 'Original question.'))
  await engine.effects.drain()
  const pending = (await engine.effects.list()).items.find(item => item.payload.type === 'main-source-reply')
  assert.ok(pending)
  await source.receive(event('2', '1700000001000', 'Changed question.', { edited: true }))
  await engine.effects.drain()
  assert.equal(replies.length, 0)
  assert.match((await engine.effects.receipt(pending.id, pending.generation)).reason, /SOURCE_NOT_CURRENT/u)
})

test('an unknown Main reply keeps its UUID after restart and does not resend under revoked policy', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-main-feishu-reconcile-'))
  let storage, native, sessions, engine
  const replies = []
  let ambiguous = true
  t.after(async () => {
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* () { yield* textResponse('No work is needed for this question.') })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = new core.NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const channel = new core.FeishuDeliveryChannel({ replyMessage: async request => {
    replies.push(request)
    if (ambiguous) throw new core.CoreError('SOURCE_TIMEOUT', 'The reply outcome is unknown.')
    return { messageId: 'om_reply' }
  } }, { sourceInstanceId: 'feishu:tenant:group' })
  const binding = { kind: 'feishu', sourceInstanceId: 'feishu:tenant:group', actorId: 'bot',
    allowedActorIds: ['bot'], allowedThreadPrefixes: ['feishu:tenant:'], versionOrder: 'sequence',
    intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000,
      allowedRequesterIds: ['alice'], allowedBotActorIds: [], rules: [] } }
  engine = new core.Engine(storage, 'private', binding, {}, sessions, [], {}, {}, {}, { channel })
  const source = new core.FeishuSource(storage, 'private', engine, { tenantKey: 'tenant', chatIds: ['group'],
    selfActorIds: ['bot'], mainIntake: true })
  await source.receive({ eventId: 'reconcile-1', cursor: '1', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', messageId: 'om_question', senderId: 'alice', senderKind: 'human',
    text: 'Is this request actionable?', mentionIds: ['bot'], createTime: '1700000000000', updateTime: '1700000000000' })
  await engine.effects.drain()
  const pending = (await engine.effects.list()).items.find(item => item.payload.type === 'main-source-reply')
  assert.ok(pending)
  await engine.effects.drain()
  assert.equal((await engine.effects.receipt(pending.id, pending.generation)).state, 'unknown')
  const uuid = replies[0].uuid
  await engine.effects.stop()
  await engine.shutdown()
  engine = new core.Engine(storage, 'private', binding, {}, sessions, [], {}, {}, {}, { channel })
  await storage.transaction('private', async tx => {
    const key = JSON.stringify(['policy-state', 'feishu:tenant:group'])
    const policy = await tx.get('policy-state', key)
    await tx.replace('policy-state', key, { ...policy, configuration: { ...policy.configuration, allowedRequesterIds: [] } })
  })
  assert.equal(await engine.effects.reconcile(pending.id, pending.generation), false)
  assert.equal(replies.length, 1, 'revoked policy prevents a second uncertain send')
  assert.equal((await engine.effects.receipt(pending.id, pending.generation)).state, 'unknown')
  await storage.transaction('private', async tx => {
    const key = JSON.stringify(['policy-state', 'feishu:tenant:group'])
    const policy = await tx.get('policy-state', key)
    await tx.replace('policy-state', key, { ...policy, configuration: { ...policy.configuration, allowedRequesterIds: ['alice'] } })
  })
  ambiguous = false
  assert.equal(await engine.effects.reconcile(pending.id, pending.generation), true)
  assert.equal(replies.length, 2)
  assert.equal(replies[1].uuid, uuid, 'restart reconciliation reuses the original Feishu UUID')
})

test('the Feishu runtime polls a native discussion into the same Main and stops cleanly', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-main-feishu-runtime-'))
  let storage, native, sessions, runtime, engine, environment
  let assessments = 0
  t.after(async () => {
    await runtime?.stop()
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await environment?.close()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* () { yield* textResponse('Main received the group request.') })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  environment = await core.LocalEnvironment.open({ id: 'workspace', instanceId: 'private', root: workspace,
    allowedActorIds: ['receiver'], permissions: ['read', 'write'], commands: {} })
  sessions = new core.NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const json = data => ({ ok: true, status: 200, json: async () => ({ code: 0, data }) })
  const fetch = async url => {
    const path = new URL(url).pathname
    if (path === '/open-apis/auth/v3/tenant_access_token/internal') {
      return { ok: true, status: 200, json: async () => ({ code: 0, tenant_access_token: 'fictional-token', expire: 7200 }) }
    }
    if (path === '/open-apis/tenant/v2/tenant/query') return json({ tenant: { tenant_key: 'tenant' } })
    if (path === '/open-apis/im/v1/chats/group') return json({ chat_mode: 'group' })
    if (path === '/open-apis/im/v1/chats/group/members') return json({ items: [{ member_id: 'alice', member_id_type: 'open_id' }], has_more: false })
    if (path === '/open-apis/im/v1/messages') {
      const request = { message_id: 'om_request', chat_id: 'group', msg_type: 'text',
      create_time: '1700000000000', update_time: '1700000000000', sender: { id: 'alice', id_type: 'open_id', sender_type: 'user' },
        mentions: [{ id: 'ou_bot' }], body: { content: '{"text":"Please investigate this."}' } }
      return json({ items: [request,
        { ...request, message_id: 'om_context', mentions: [], body: { content: '{"text":"Discuss this later."}' } },
        { ...request, message_id: 'om_denied', sender: { ...request.sender, id: 'bob' } },
        { ...request, message_id: 'om_unknown', update_time: undefined },
        { ...request, message_id: 'om_echo', sender: { id: 'ou_bot', sender_type: 'app' } },
      ], has_more: false })
    }
    throw new Error(`Unexpected Feishu fixture request: ${path}`)
  }
  runtime = new core.FeishuRuntime({ storage, instanceId: 'private', tenantKey: 'tenant', chatIds: ['group'],
    actorId: 'receiver', selfActorIds: ['ou_bot'], allowedActorIds: ['receiver'], mainIntake: true,
    intake: { mode: 'observe', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000,
      allowedRequesterIds: ['alice'], allowedBotActorIds: [],
      rules: [{ id: 'group-context', actorKinds: ['human'], addressing: ['ambient'], mode: 'inferred' }],
      assess: async () => { assessments++; return [] } },
    api: { appId: 'cli_test', appSecret: 'fictional-secret', fetch }, intervalMs: 1000 })
  engine = new core.Engine(storage, 'private', runtime.sourceBinding, {}, sessions, [environment], {}, {}, {}, { channel: runtime.channel })
  runtime.bind(engine)
  await engine.openMain({ instanceId: 'private' })
  engine.effects.start()
  await runtime.start()
  for (let attempt = 0; attempt < 80 && runtime.health().passes === 0; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const page = await engine.getMainSources({ instanceId: 'private' })
  assert.equal(page.items.length, 1)
  assert.equal(page.items[0].threadId, 'feishu:tenant:group:message:om_request')
  assert.equal(page.items[0].authorId, 'alice')
  assert.deepEqual([page.items[0].intake.route, page.items[0].intake.evidence.mode], ['main', 'observe'])
  const history = async id => (await engine.getSourceHistory({ threadId: `feishu:tenant:group:message:${id}`, objectId: `message:${id}` })).items
  const candidate = (await history('om_context'))[0].intake
  assert.deepEqual([candidate.decision, candidate.route, candidate.routeReason], ['candidate', 'background', 'OBSERVE_ONLY'])
  assert.deepEqual(candidate.evidence.matchedRules, ['group-context'])
  assert.equal((await history('om_denied'))[0].intake.reason, 'ACTOR_NOT_ALLOWED')
  assert.equal((await history('om_unknown'))[0].intake.reason, 'SOURCE_VERSION_UNVERIFIED')
  assert.deepEqual(await history('om_echo'), [])
  assert.equal(assessments, 0)
  assert.equal((await engine.listTickets()).items.length, 0)
  assert.ok(runtime.health().passes >= 1)
  await runtime.stop()
  assert.equal(runtime.health().state, 'stopped')
  await runtime.start()
  for (let attempt = 0; attempt < 40 && runtime.health().passes === 0; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.ok(runtime.health().passes >= 1)
  assert.equal((await engine.getMainSources({ instanceId: 'private' })).items.length, 1,
    'reconnecting the same native source does not duplicate its Main handoff')
  await runtime.stop()
})

test('Main delegates a Feishu discussion and the original thread receives the bounded result', { timeout: 25000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-main-feishu-delivery-'))
  let storage, native, sessions, desktop, feishu, environment
  const replies = []
  t.after(async () => {
    await desktop?.effects.stop()
    await feishu?.effects.stop()
    await desktop?.shutdown()
    await feishu?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await environment?.close()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* (options) {
    const completed = completedToolCount(options)
    if (options.model === 'main') {
      if (lastUserText(options).includes('[Feishu request]') && completed === 0) {
        yield* toolResponse('delegate_work', { items: [{ goal: 'Verify the requested result.',
          constraints: 'Use only the source discussion.', acceptanceCriteria: 'Read back the result.' }] })
      } else yield* textResponse('Main recorded the request privately.')
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (completed === 0 && lastUserText(options).includes('Need approval')) {
      yield* toolResponse('ask_human', { question: 'May this work continue?', options: 'Yes\nNo' })
    } else if (completed === 0) yield* toolResponse('write_file', { path: 'result.txt', text: 'Verified in the authorized workspace.' })
    else if (completed === 1) yield* toolResponse('read_file', { path: 'result.txt' })
    else if (completed === 2) yield* toolResponse('report_ready', { result: 'Verified result.', evidence: 'Read back result.txt.', artifacts: 'result.txt' })
    else yield* textResponse('Work finished.')
  })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  environment = await core.LocalEnvironment.open({ id: 'workspace', instanceId: 'private', root: workspace,
    allowedActorIds: ['desktop-owner'], permissions: ['read', 'write'], commands: {} })
  sessions = new core.NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const channel = new core.FeishuDeliveryChannel({ replyMessage: async request => {
    replies.push(request)
    return { messageId: `reply-${replies.length}` }
  } })
  desktop = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'desktop-owner',
    allowedActorIds: ['desktop-owner'] }, {}, sessions, [environment], {}, {}, {}, { channel })
  feishu = new core.Engine(storage, 'private', { kind: 'feishu', sourceInstanceId: 'feishu:tenant:group', actorId: 'receiver',
    allowedActorIds: ['receiver'], allowedThreadPrefixes: ['feishu:tenant:'], versionOrder: 'sequence',
    intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000,
      allowedRequesterIds: ['alice'], allowedBotActorIds: [], rules: [] } },
    { claimUnowned: false, streamOwners: { notice: 'desktop', relay: 'desktop' } }, sessions)
  await desktop.openMain({ instanceId: 'private' })
  const source = new core.FeishuSource(storage, 'private', feishu, { tenantKey: 'tenant', chatIds: ['group'],
    selfActorIds: ['ou_bot'], mainIntake: true })
  const request = await source.receive({ eventId: 'feishu-work', cursor: '1', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', messageId: 'om_work', senderId: 'alice', senderKind: 'human', text: 'Please do this one job.',
    mentionIds: ['ou_bot'], createTime: '1700000000000', updateTime: '1700000000000' })
  assert.equal(request.status, 'recorded')
  for (let index = 0; index < 14; index++) { await feishu.effects.drain(); await desktop.effects.drain() }
  const sources = await desktop.getMainSources({ instanceId: 'private' })
  assert.equal(sources.items.length, 1)
  assert.equal(sources.items[0].state, 'delegated', JSON.stringify({ sources, effects: await desktop.effects.list(),
    messages: (await desktop.getRecentMainConversation({ instanceId: 'private' })).messages }))
  assert.equal((await desktop.listTickets()).items.length, 1,
    JSON.stringify({ sources, effects: await desktop.effects.list(), page: await desktop.getRecentMainConversation({ instanceId: 'private' }) }))
  assert.deepEqual(replies.map(reply => reply.messageId), ['om_work', 'om_work'])
  const ticketless = await storage.transaction('private', tx => tx.scan('main-source-reply', { limit: 20 }))
  assert.equal(ticketless.items.length, 0, JSON.stringify(ticketless.items))
  assert.deepEqual(sources.items[0].deliveries.map(delivery => [delivery.purpose, delivery.state, delivery.destination.eventId]),
    [['result', 'sent', 'message:om_work'], ['acknowledgement', 'sent', 'message:om_work']])
  const follow = await source.receive({ eventId: 'feishu-follow', cursor: '2', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', rootId: 'om_work', messageId: 'om_follow', senderId: 'alice', senderKind: 'human',
    mentionIds: ['ou_bot'], text: 'Need approval before continuing.', createTime: '1700000001000', updateTime: '1700000001000' })
  assert.equal((await desktop.getMainSources({ instanceId: 'private' })).items.length, 1,
    'an authorized follow-up in the owned discussion does not create a second Main request')
  assert.equal((await desktop.listTickets()).items.length, 1)
  for (let index = 0; index < 8; index++) { await feishu.effects.drain(); await desktop.effects.drain() }
  const ticketId = (await desktop.listTickets()).items[0].ticket.id
  assert.deepEqual([follow.intake.route, follow.intake.evidence.ticketIds], ['existing-work', [ticketId]])
  const waiting = await desktop.conversation(ticketId)
  assert.equal(waiting.status, 'waiting-human')
  assert.equal(waiting.attention.destination.actorId, 'alice')
  await source.receive({ eventId: 'feishu-other-answer', cursor: '3', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', rootId: 'om_work', messageId: 'om_other_answer', senderId: 'bob', senderKind: 'human',
    text: 'Yes', createTime: '1700000002000', updateTime: '1700000002000' })
  assert.equal((await desktop.conversation(ticketId)).attention.status, 'waiting')
  const unrelated = await source.receive({ eventId: 'feishu-unrelated-answer', cursor: '4', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', rootId: 'om_work', messageId: 'om_unrelated_answer', senderId: 'alice', senderKind: 'human',
    mentionIds: ['ou_bot'], text: 'This reply is not for the question.', createTime: '1700000003000', updateTime: '1700000003000' })
  assert.deepEqual([unrelated.intake.decision, unrelated.intake.route, unrelated.intake.routeReason],
    ['explicit', 'background', 'WAITING_ATTENTION'])
  assert.equal((await desktop.conversation(ticketId)).attention.status, 'waiting',
    'a same-sender group reply cannot answer a question without its exact question code')
  assert.equal((await desktop.getMainSources({ instanceId: 'private' })).items.length, 1,
    'discussion while a question waits must not become another Main request')
  const questionReply = replies.find(reply => reply.text.includes('May this work continue?'))
  const code = questionReply?.text.match(/Q-([a-f0-9]{16})/u)?.[1]
  assert.ok(code, 'the delivered Feishu question must include a stable answer code')
  await source.receive({ eventId: 'feishu-wrong-code', cursor: '5', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', rootId: 'om_work', messageId: 'om_wrong_code', senderId: 'alice', senderKind: 'human',
    text: 'Q-0000000000000000: Yes', createTime: '1700000004000', updateTime: '1700000004000' })
  assert.equal((await desktop.conversation(ticketId)).attention.status, 'waiting')
  const answer = await source.receive({ eventId: 'feishu-owner-answer', cursor: '6', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', rootId: 'om_work', messageId: 'om_owner_answer', senderId: 'alice', senderKind: 'human',
    text: `Q-${code}: Yes`, createTime: '1700000005000', updateTime: '1700000005000' })
  assert.deepEqual([answer.intake.reason, answer.intake.route, answer.intake.evidence.ticketIds],
    ['ATTENTION_ANSWER', 'existing-work', [ticketId]])
  for (let index = 0; index < 8; index++) { await feishu.effects.drain(); await desktop.effects.drain() }
  const answered = await desktop.conversation(ticketId)
  assert.equal(answered.attention.answeredBy, 'alice')
  assert.equal(answered.attention.answerText, 'Yes')
  assert.equal((await desktop.getMainSources({ instanceId: 'private' })).items.length, 1)
  const stop = await source.receive({ eventId: 'feishu-stop', cursor: '7', tenantKey: 'tenant', chatId: 'group',
    chatType: 'group', rootId: 'om_work', messageId: 'om_stop', senderId: 'alice', senderKind: 'human',
    mentionIds: ['ou_bot'], text: '@_user_1 /stop', createTime: '1700000006000', updateTime: '1700000006000' })
  assert.deepEqual([stop.intake.reason, stop.intake.route, stop.intake.evidence.ticketIds], ['STOP_REQUEST', 'existing-work', [ticketId]])
  await desktop.effects.drain()
  const stopped = await desktop.getTicketDirection(ticketId)
  assert.equal(stopped.constraint?.kind, 'stopped')
  assert.equal(stopped.inputs.some(input => input.sourceEventId === stop.eventId), false)
  assert.equal((await desktop.getMainSources({ instanceId: 'private' })).items.length, 1)
})

test('Feishu routes a coded answer and an explicit stop only to the named work in a shared chat', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-feishu-controls-'))
  const replies = []
  let storage, native, sessions, engine
  t.after(async () => {
    await engine?.effects.stop()
    await engine?.shutdown()
    await sessions?.close()
    await native?.fiber.dispose()
    await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* (options) {
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (options.model === 'worker' && !completedToolCount(options) && lastUserText(options).includes('Ask for a color')) {
      yield* toolResponse('ask_human', { question: 'Which color?', options: 'Blue\nGreen' })
    } else yield* textResponse('Recorded.')
  })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = new core.NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const channel = new core.FeishuDeliveryChannel({ replyMessage: async request => {
    replies.push(request)
    return { messageId: `reply-${replies.length}` }
  } })
  const threadId = 'feishu:tenant:chat'
  engine = new core.Engine(storage, 'private', { kind: 'feishu', sourceInstanceId: threadId, actorId: 'bot',
    allowedActorIds: ['bot'], allowedThreadIds: [threadId], versionOrder: 'sequence',
    intake: { mode: 'auto', maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000, allowedRequesterIds: ['alice', 'bob'],
      allowedBotActorIds: [], rules: [{ id: 'direct', actorKinds: ['human'], addressing: ['direct'], mode: 'explicit' }] } },
  {}, sessions, [], {}, {}, {}, { channel })
  const scope = { tenantKey: 'tenant', chatIds: ['chat'] }
  const source = new core.FeishuSource(storage, 'private', engine, scope)
  const mainSource = new core.FeishuSource(storage, 'private', engine, { ...scope, mainIntake: true })
  const event = (number, text, senderId = 'alice') => ({ eventId: `event-${number}`, cursor: String(number),
    tenantKey: 'tenant', chatId: 'chat', chatType: 'p2p', messageId: `om_${number}`, senderId, senderKind: 'human',
    text, createTime: String(1700000000000 + number), updateTime: String(1700000000000 + number) })
  // Both requests arrive before either work item subscribes to the chat.
  const first = await source.receive(event(1, 'Ask for a color.'))
  const second = await source.receive(event(2, 'Wait for a separate instruction.'))
  const batch = await engine.assessSourceBatch({ commandId: 'start-two', threadId, eventIds: [first.eventId, second.eventId] })
  const [questionTicket, peer] = batch.receipts.map(receipt => receipt.ticketId)
  for (let index = 0; index < 8; index++) await engine.effects.drain()
  const code = replies.find(reply => reply.text.includes('Which color?'))?.text.match(/Q-[a-f0-9]{16}/u)?.[0]
  assert.ok(code)
  const wrongRecipient = await mainSource.receive(event(3, `${code}: Green`, 'bob'))
  const wrongCode = await mainSource.receive(event(4, 'Q-0000000000000000: Green'))
  for (const reply of [wrongRecipient, wrongCode]) assert.equal(reply.intake.routeReason, 'ATTENTION_NOT_CURRENT')
  assert.equal((await engine.conversation(questionTicket)).attention.status, 'waiting')
  const answer = await mainSource.receive(event(5, `${code}: Blue`))
  assert.deepEqual([answer.intake.reason, answer.intake.evidence.ticketIds], ['ATTENTION_ANSWER', [questionTicket]])
  assert.equal((await mainSource.receive(event(5, `${code}: Blue`))).reason, 'SOURCE_REPLAY')
  const expired = await mainSource.receive(event(6, `${code}: Green`))
  assert.equal(expired.intake.routeReason, 'ATTENTION_NOT_CURRENT')
  const direction = await engine.getTicketDirection(questionTicket)
  assert.deepEqual(direction.inputs.map(input => [input.sourceEventId, input.text]), [[answer.eventId, 'Blue']])
  assert.deepEqual(direction.ownerships.map(owner => owner.basis), ['attention-answer'])
  const ambiguous = await mainSource.receive(event(7, '/stop'))
  assert.equal(ambiguous.intake.routeReason, 'STOP_TARGET_AMBIGUOUS')
  const unrelated = await mainSource.receive(event(8, `/stop ${peer}`, 'bob'))
  assert.equal(unrelated.intake.route, 'background')
  const withdrawn = await mainSource.receive(event(9, `/stop ${peer}`))
  await mainSource.receive({ ...event(10, ''), messageId: 'om_9', deleted: true })
  await engine.effects.drain()
  const stale = (await engine.effects.list()).items.find(effect => effect.payload.sourceEventId === withdrawn.eventId)
  assert.deepEqual([stale.state, stale.reason], ['failed', 'SOURCE_STOP_STALE'])
  assert.equal((await engine.getTicketDirection(peer)).constraint, undefined)
  const stop = await mainSource.receive(event(11, `/stop ${peer}`))
  assert.deepEqual([stop.intake.routeReason, stop.intake.evidence.ticketIds], ['STOP_QUEUED', [peer]])
  assert.equal((await mainSource.receive(event(11, `/stop ${peer}`))).reason, 'SOURCE_REPLAY')
  await engine.effects.drain()
  const stopped = await engine.getTicketDirection(peer)
  assert.equal(stopped.constraint?.kind, 'stopped')
  assert.deepEqual(stopped.inputs, [])
  assert.deepEqual(stopped.ownerships, [])
  assert.equal(stopped.fanouts.find(target => target.eventId === answer.eventId).reason, 'ATTENTION_ANSWER')
  assert.equal((await engine.getTicketDirection(questionTicket)).constraint, undefined)
  assert.equal((await engine.listTickets()).items.length, 2)
  assert.deepEqual((await engine.getMainSources({ instanceId: 'private' })).items, [])
})
