import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { createProductHost, Engine, NativeSessions } from '../dist/index.js'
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
  let assessments = 0
  const native = await nativeContext(join(state, 'sessions'), options => {
    if (options.tools?.some(tool => tool.name === 'record_batch_assessment')) assessments++
    const messages = JSON.stringify(options.messages)
    if (!messages.includes(messageText)) return textResponse('Private Main reply.')
    observed.push(messages.includes(privateText))
    return textResponse(reply)
  })
  await native.plugin(LocalCredentials, { path: join(state, 'credentials.yaml'), watch: false })
  const received = []
  const sent = []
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
      if (verb === 'getUpdates') return Response.json({ ok: true, result: received.filter(update => update.update_id >= input.offset) })
      assert.equal(verb, 'sendMessage')
      sent.push(input)
      return Response.json({ ok: true, result: { message_id: 123 } })
    } },
  })
  const active = { instanceId: 'personal' }
  const call = (operation, data = {}) => host.dispatch('im-accounts', { ...active, operation, platform: 'telegram', ...data })
  const status = async () => (await host.dispatch('im-accounts', { ...active, operation: 'list' })).accounts.find(item => item.platform === 'telegram')
  function inbound(sender, text, messageId = received.length + 1) {
    received.push({ update_id: received.length + 1, message: { message_id: messageId, from: { id: sender, is_bot: false },
      chat: { id: sender, type: 'private' }, text } })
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
