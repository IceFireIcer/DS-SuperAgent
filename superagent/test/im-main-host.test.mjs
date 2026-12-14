import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { AuxiliaryModels, createProductHost, Engine, NativeSessions } from '../dist/index.js'
import { ImMainRelay, imMainBinding } from '../dist/im-main-relay.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { lastUserText } from './input-support.mjs'

async function waitFor(read) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await sleep(25)
  }
  throw new Error('The messaging contract did not settle.')
}

test('a paired messaging account delivers an isolated Main turn and replies to the same chat', { timeout: 30000 }, async context => {
  const root = await mkdtemp(join(tmpdir(), 'ds-im-host-'))
  const state = join(root, 'state')
  const workspaceRoot = join(root, 'work')
  await Promise.all([mkdir(state), mkdir(workspaceRoot)])
  const privateText = 'Use the local conversation to discuss my private draft.'
  const messageText = 'Is the IM connection ready?'
  const reply = 'The paired connection is ready.'
  const observed = []
  const classified = []
  let assessments = 0
  const native = await nativeContext(join(state, 'sessions'), options => {
    if (options.model === 'im-classifier') {
      const prompt = options.messages[0].content[0].text
      if (prompt.startsWith('Classify "Please close')) return textResponse('{"kind":"request"}')
      const events = JSON.parse(prompt.split('\n').at(-1))
      classified.push(events)
      return textResponse(JSON.stringify(events.map(event => ({ eventId: event.eventId, outcome: 'reject',
        reason: 'For context only.', evidence: 'Forwarded update.' }))))
    }
    if (options.tools?.some(tool => tool.name === 'record_batch_assessment')) assessments++
    const messages = JSON.stringify(options.messages)
    if (!messages.includes(messageText)) return textResponse('Private Main reply.')
    observed.push(messages.includes(privateText))
    return textResponse(reply)
  })
  await native.plugin(LocalCredentials, { path: join(state, 'credentials.yaml'), watch: false })
  const received = []
  const sent = []
  let nextOffset = 0
  let host
  context.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host = await createProductHost(native, { databasePath: join(state, 'business.sqlite'), workspaceRoot, instanceId: 'personal', actorId: 'owner',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
    im: { fetch: async (url, request) => {
      const verb = new URL(url).pathname.split('/').at(-1)
      const input = JSON.parse(request.body)
      if (verb === 'getMe') return Response.json({ ok: true, result: { id: 17, is_bot: true } })
      if (verb === 'getUpdates') {
        nextOffset = input.offset
        return Response.json({ ok: true, result: received.filter(update => update.update_id >= input.offset) })
      }
      assert.equal(verb, 'sendMessage')
      sent.push(input)
      return Response.json({ ok: true, result: { message_id: 123 } })
    } },
  })
  const active = { instanceId: 'personal' }
  const call = (operation, data = {}) => host.dispatch('im-accounts', { ...active, operation, platform: 'telegram', ...data })
  const status = async () => (await host.dispatch('im-accounts', { ...active, operation: 'list' })).accounts.find(item => item.platform === 'telegram')
  function inbound(sender, text, messageId = received.length + 1, forwarded = false) {
    received.push({ update_id: received.length + 1, message: { message_id: messageId, from: { id: sender, is_bot: false },
      chat: { id: sender, type: 'private' }, text, ...(forwarded ? { forward_origin: { type: 'hidden_user', date: 1700000000,
        sender_user_name: 'Original sender' } } : {}) } })
    return received.length
  }
  await host.dispatch('send', { ...active, commandId: 'private-note', text: privateText })
  await assert.rejects(host.dispatch('im-accounts', { ...active, operation: 'list' }, { id: 'remote', grants: [] }),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  const reader = { id: 'remote', grants: [{ instanceId: 'personal', capabilities: ['read'] }] }
  const remote = await host.dispatch('im-accounts', { ...active, operation: 'list' }, reader)
  assert.equal(remote.accounts.length, 8)
  assert.deepEqual(Object.keys(remote.accounts[0]).sort(), ['configured', 'paired', 'platform', 'state'])
  await assert.rejects(host.dispatch('im-accounts', { ...active, operation: 'pair-start', platform: 'telegram' }, reader),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  await call('connect', { credentials: { botToken: ['4242', 'fixture'.repeat(5)].join(':') } })
  await waitFor(async () => (await status()).state === 'connected')
  const pairing = await call('pair-start')
  const challenge = pairing.pairing ?? pairing
  inbound(42, `pair ${challenge.code}`)
  const candidate = await waitFor(async () => {
    const { pairing: current } = await status()
    return current?.senderId === '42' && current
  })
  await call('pair-approve', { proposalId: candidate.proposalId })
  inbound(77, 'Message from another chat.')
  inbound(42, messageText, 301)
  inbound(42, messageText, 301)
  await waitFor(() => sent.length).catch(async error => {
    const timeline = await host.dispatch('history', active)
    const effects = timeline.sources?.map(source => ({ state: source.state, error: source.lastError,
      deliveries: source.deliveries.map(delivery => ({ state: delivery.state, reason: delivery.reason })) }))
    throw new Error(`The paired reply did not settle. ${JSON.stringify(effects)}`, { cause: error })
  })
  assert.deepEqual(observed, [false])
  assert.equal(sent.length, 1)
  assert.equal(String(sent[0].chat_id), '42')
  assert.equal(sent[0].text, reply)
  assert.equal(sent[0].reply_parameters.message_id, 301)
  const history = await host.dispatch('history', active)
  const sources = history.sources.filter(source => source.sourceInstanceId === 'im:paired')
  assert.equal(sources.length, 1)
  const [{ intake, id, mainId, threadId, objectId }] = sources
  assert.deepEqual([intake.decision, intake.reason, intake.route, intake.routeReason], ['explicit', 'ADDRESSED_HUMAN', 'main', 'NEW_REQUEST'])
  assert.deepEqual([intake.evidence.mainId, intake.evidence.handoffId, intake.evidence.threadId, intake.evidence.objectId],
    [mainId, id, threadId, objectId])
  assert.match(threadId, /^im-thread:[a-f0-9]{64}$/u)
  assert.deepEqual([intake.evidence.mode, intake.evidence.matchedRules, intake.classificationCalls, assessments], ['off', [], 0, 0])
  assert.equal(history.messages.filter(message => message.source?.kind === 'im' && message.text === messageText).length, 1)
  assert.ok(history.messages.some(message => message.text === reply))
  assert.equal(history.messages.some(message => message.text === 'Message from another chat.'), false)

  const sourceInstanceId = 'im:paired'
  const decisions = async () => (await host.dispatch('source-classification-history', { ...active, sourceInstanceId })).items
  const rules = async () => (await host.dispatch('source-classification', active)).items.find(item => item.sourceInstanceId === sourceInstanceId)
  const configure = async mode => {
    const current = await rules()
    const saved = await host.dispatch('source-classification-save', { ...active, sourceInstanceId, mode, commandId: `im-mode-${mode}`,
      expectedRevision: current.revision, classificationPrompt: 'Look for blocked tasks.', classificationMaxTokens: 600, maxBatchSize: 4 })
    assert.deepEqual([saved.mode, saved.ruleIds], [mode, ['im-context']])
  }
  await assert.rejects(host.dispatch('source-classification', active, reader), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal((await rules()).mode, 'off')
  await host.dispatch('auxiliary-model-save', { ...active, purpose: 'classification', commandId: 'im-classifier',
    enabled: true, provider: 'mock', model: 'im-classifier', scopes: ['im'], expectedRevision: 0 })
  await host.dispatch('auxiliary-model-check', { ...active, purpose: 'classification', expectedRevision: 1 })
  inbound(42, 'Forward while inference is off.', 302, true)
  inbound(42, 'Direct checkpoint.', 303)
  await waitFor(() => sent.some(message => message.reply_parameters.message_id === 303))
  assert.deepEqual(sent.map(message => message.reply_parameters.message_id), [301, 303], 'A Telegram forward must not start a Main turn.')
  assert.deepEqual(await decisions(), [])
  assert.deepEqual(classified, [])
  await configure('observe')
  const updateId = inbound(42, 'Forward for observation.', 304, true)
  // Telegram advances the cursor only after the receive transaction has committed the observation.
  await waitFor(() => nextOffset > updateId)
  const [observedBatch] = await decisions()
  assert.ok(observedBatch, 'Telegram forward_origin must reach the IM intake as an ambient event.')
  assert.deepEqual([observedBatch.classification.mode, observedBatch.items[0].matchedRules], ['observe', ['im-context']])
  assert.deepEqual([observedBatch.classification.calls, observedBatch.items[0].reason], [0, 'WOULD_ACCEPT'])
  assert.deepEqual(classified, [])
  await configure('auto')
  inbound(77, 'Unpaired forward.', 305, true)
  inbound(42, 'Forward for assessment.', 306, true)
  inbound(42, 'Forward for assessment.', 306, true)
  inbound(42, 'Another direct question.', 307)
  await waitFor(() => sent.some(message => message.reply_parameters.message_id === 307))
  const reviewed = await waitFor(async () => {
    const batch = (await decisions()).find(item => item.classification.mode === 'auto')
    assert.ok(batch, 'The paired forward must be queued before the following direct reply.')
    return ['completed', 'unavailable'].includes(batch.state) && batch
  })
  assert.equal(reviewed.state, 'completed', reviewed.items[0].reason)
  assert.equal(reviewed.items[0].reason, 'For context only.')
  assert.equal(reviewed.threadId, threadId)
  assert.deepEqual(classified.map(events => events.map(event => [event.addressing, event.text])), [[['ambient', 'Forward for assessment.']]])
  assert.deepEqual(sent.map(message => message.reply_parameters.message_id), [301, 303, 307])
  assert.equal(assessments, 0)
})

test('a paired IM forward loses authority if the pairing changes during classification', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ds-im-classification-'))
  const instanceId = 'personal'
  const actorId = 'owner'
  const address = { platform: 'telegram', pairId: 'original', conversationId: '42', senderId: '42', accountId: 'account' }
  let storage, native, sessions, engine, pairId = address.pairId
  let calls = 0
  let receipt
  t.after(async () => {
    await engine?.shutdown()
    await sessions?.close()
    await storage?.close()
    await native?.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  native = await nativeContext(join(root, 'sessions'), function* (options) {
    const text = options.messages[0].content[0].text
    if (text.startsWith('Classify "Please close')) { yield* textResponse('{"kind":"request"}'); return }
    const events = JSON.parse(text.split('\n').at(-1))
    calls++
    pairId = 'replacement'
    yield* textResponse(JSON.stringify(events.map(event => ({ eventId: event.eventId, outcome: 'accept', reason: 'Actionable.', evidence: 'Incident.' }))))
  })
  storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  const auxiliary = new AuxiliaryModels(storage, instanceId, native)
  await auxiliary.configure({ instanceId, purpose: 'classification', provider: 'mock', model: 'im-classifier', enabled: true,
    expectedRevision: 0, commandId: 'configure', scopes: ['im'] })
  await auxiliary.dispatch('auxiliary-model-check', { instanceId, purpose: 'classification', expectedRevision: 1 })
  const binding = imMainBinding(actorId)
  binding.intake.mode = 'auto'
  binding.intake.rules = [{ id: 'forward', mode: 'inferred', actorKinds: ['human'], addressing: ['ambient'] }]
  sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  engine = new Engine(storage, instanceId, binding, {}, sessions)
  const relay = new ImMainRelay(storage, instanceId, actorId, async input => { receipt = await engine.receiveSourceForMain(input) },
    { isPaired: route => route.pairId === pairId, send: async () => assert.fail('Revoked recipients cannot be contacted.') })
  engine.configureImSourceAuthority((tx, event) => relay.authorizedIn(tx, event.threadId, event.objectId))
  await engine.configureSourceClassification(auxiliary)
  await relay.receive({ ...address, messageId: '1', text: 'Incident.', addressing: 'ambient' })
  assert.deepEqual([receipt.intake.decision, receipt.intake.route, receipt.intake.evidence.matchedRules], ['candidate', 'candidate', ['forward']])
  await engine.drainClassifications()
  assert.equal(calls, 1)
  const [batch] = (await engine.listEvaluations(receipt.intake.evidence.threadId)).items
  assert.deepEqual([batch.state, batch.items[0].reason], ['unavailable', 'SOURCE_NOT_AUTHORIZED'])
  const final = await engine.getSourceReceipt(receipt.intake.evidence.objectId)
  assert.deepEqual([final.intake.evidence.evaluationId, final.intake.evidence.evaluationReason], [batch.id, 'SOURCE_NOT_AUTHORIZED'])
  assert.deepEqual((await engine.listTickets()).items, [])
  assert.deepEqual((await engine.getMainSources({ instanceId })).items, [])
})

test('IM preserves the original Main queue through an unavailable route and drops a revoked pairing', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ds-im-queued-'))
  const turns = []
  const sent = []
  const receipts = []
  const instanceId = 'personal'
  const actorId = 'owner'
  const desktop = { sourceInstanceId: 'product-desktop', actorId, allowedActorIds: [actorId] }
  const roles = { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  let native, storage, sessions, offlineSessions, online, offline, receiver
  t.after(async () => {
    for (const engine of [receiver, offline, online]) {
      await engine?.effects.stop()
      await engine?.shutdown()
    }
    await offlineSessions?.close()
    await sessions?.close()
    await native?.fiber.dispose()
    await storage?.close()
    await rm(root, { recursive: true, force: true })
  })
  native = await nativeContext(join(root, 'sessions'), function* (options) {
    turns.push(lastUserText(options))
    yield* textResponse(`Reply ${turns.length}`)
  })
  storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  sessions = new NativeSessions(native, { ...roles, main: { provider: 'mock', model: 'main' } })
  offlineSessions = new NativeSessions(native, roles)
  const address = { platform: 'telegram', accountId: 'account', conversationId: '42', senderId: '42' }
  let pairId = 'original'
  const relay = new ImMainRelay(storage, instanceId, actorId, async input => {
    receipts.push(await receiver.receiveSourceForMain(input))
  }, {
    isPaired: route => route.pairId === pairId && route.accountId === address.accountId && route.conversationId === address.conversationId
      && route.senderId === address.senderId && route.platform === address.platform,
    send: async (route, text) => { sent.push({ route, text }); return route.messageId },
  })
  const channel = { deliverSourceReply: (reply, context) => relay.deliver(reply.destination, reply.text, context) }
  online = new Engine(storage, instanceId, desktop, {}, sessions, [], {}, {}, {}, { channel })
  const binding = await online.openMain({ instanceId })
  await online.getRoleConfig()
  offline = new Engine(storage, instanceId, desktop, {}, offlineSessions)
  receiver = new Engine(storage, instanceId, imMainBinding(actorId),
    { claimUnowned: false, streamOwners: { notice: 'product-desktop', relay: 'product-desktop' } }, offlineSessions)
  for (const engine of [online, offline, receiver]) {
    engine.configureImSourceAuthority((tx, event) => relay.authorizedIn(tx, event.threadId, event.objectId))
  }
  const receive = (messageId, text) => relay.receive({ ...address, pairId, messageId, text })
  await receive('31', 'Previous pairing.')
  pairId = 'replacement'
  await receive('31', 'First queued request.')
  await receive('31', 'First queued request.')
  await receive('32', 'Second queued request.')
  assert.notEqual(receipts[0].intake.evidence.threadId, receipts[1].intake.evidence.threadId)
  assert.equal(receipts[1].eventId, receipts[2].eventId)
  assert.equal(receipts[1].intake.evidence.threadId, receipts[3].intake.evidence.threadId)
  for (const receipt of receipts) assert.equal(receipt.intake.evidence.mainId, binding.mainId)
  for (let pass = 0; pass < 5; pass++) await offline.effects.drain()
  const queue = (await offline.effects.list()).items.filter(effect => effect.payload.type === 'main-source-handoff')
  assert.deepEqual(queue.map(effect => effect.payload.handoffId), [receipts[0], receipts[1], receipts[3]].map(item => item.intake.evidence.handoffId))
  assert.ok(queue.every(effect => effect.scope === `main:${binding.mainId}` && effect.state === 'pending' && effect.attempts === 0))
  assert.deepEqual(turns, [])
  assert.deepEqual(sent, [])
  await offline.effects.stop()
  for (let pass = 0; pass < 6; pass++) await online.effects.drain()
  assert.equal(turns.length, 2)
  assert.match(turns[0], /First queued request/u)
  assert.match(turns[1], /Second queued request/u)
  assert.deepEqual(sent, ['31', '32'].map((messageId, index) => ({
    route: { ...address, pairId, messageId }, text: `Reply ${index + 1}`,
  })))
  const sources = (await online.getMainSources({ instanceId })).items
  assert.equal(sources.length, 3)
  assert.equal(sources.find(item => item.sourceEventId === receipts[0].eventId).lastError, 'IM_PAIR_REVOKED')
  assert.equal((await online.openMain({ instanceId })).mainId, binding.mainId)
})
