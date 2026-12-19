import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { RemoteProductClient } from '../../app/src/remote-product-client.mjs'
import { createProductHost, localDeliveryChannel, NativeSessions } from '../dist/index.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'

const instanceId = 'personal'
const plain = page => page.messages.filter(message => message.role !== 'system').map(message => message.text)

async function fixture(t, respond = function* (request) { yield* textResponse(`Reply to ${lastUserText(request)}`) }) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'main-fork-'))
  const workspaceRoot = join(root, 'workspace')
  await mkdir(workspaceRoot)
  await mkdir(join(root, 'core'))
  const native = await nativeContext(join(root, 'sessions'), respond)
  const config = { databasePath: join(root, 'core', 'state.sqlite'), instanceId, workspaceRoot, actorId: 'alice',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' }, clientGateway: { port: 0 } }
  let host = await createProductHost(native, config)
  t.after(async () => {
    await host.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const list = () => host.dispatch('main-conversations', { instanceId })
  const history = (conversationId = 'main') => host.dispatch('history', { instanceId, conversationId })
  const send = (text, conversationId = 'main') => host.dispatch('send', { instanceId, commandId: text, text, conversationId })
  const binding = await host.dispatch('open')
  const { scope } = await list()
  const command = { instanceId, conversationId: binding.conversationId, mainId: binding.mainId, scope, commandId: 'branch' }
  const fork = (overrides = {}) => host.dispatch('main-conversation-fork', { ...command, ...overrides })
  const restart = async () => {
    await host.close()
    host = await createProductHost(native, config)
  }
  return { host, native, list, history, send, binding, command, fork, restart, workspaceRoot }
}

test('a cross-generation branch selects only complete turns and resumes independently on both sides', async t => {
  const requests = []
  const { history, send, binding, native, list, fork, restart } = await fixture(t, function* (request) {
    requests.push(request.messages)
    const input = lastUserText(request)
    for (const event of textResponse(`Reply to ${input}`)) {
      yield input === 'Rollover' && event.type === 'finish' ? { type: 'finish', reason: { kind: 'max-tokens' } } : event
    }
  })
  assert.deepEqual(await fork(), { status: 'unavailable' })
  const first = await send('First')
  const interrupted = await send('Rollover')
  assert.equal(interrupted.status, 'interrupted')
  const second = await send('Second')
  await send('Later')
  const source = await history()
  assert.equal(source.generation, 1)
  assert.deepEqual(await fork({ messageId: interrupted.messageId }), { status: 'unavailable',
    boundary: { messageId: first.messageId, sequence: 2 } })
  const size = requests.length
  const replyId = `reply:${second.messageId}`
  const { status, conversation } = await fork({ messageId: replyId })
  assert.equal(status, 'created')
  assert.equal(conversation.fork.replyId, replyId)
  assert.equal(conversation.fork.messageId, second.messageId)
  assert.equal(conversation.fork.mainId, binding.mainId)
  const id = conversation.conversationId
  const branch = await history(id)
  assert.notEqual(branch.mainId, binding.mainId)
  assert.notEqual(branch.routerSessionId, binding.routerSessionId)
  assert.notEqual(branch.mainSessionId, source.mainSessionId)
  assert.equal(branch.generation, 0)
  assert.deepEqual(plain(branch), ['First', 'Reply to First', 'Second', 'Reply to Second'])
  assert.deepEqual(branch.works, [])
  assert.equal(requests.length, size)
  const handle = await native.sessionPersistence.open(branch.mainSessionId, 'read')
  try {
    assert.equal(handle.header.parentSession, source.mainSessionId)
    const { events } = await handle.read()
    assert.equal(events.at(-1).type, 'session/end-seed')
    assert.doesNotMatch(JSON.stringify(events), /Rollover|Later|rpcId|tool-call|delegate_work|main-update|main-continue/u)
  } finally { await handle.close() }
  assert.equal((await send('Branch input', id)).status, 'completed')
  assert.deepEqual(requests.at(-1).filter(message => message.role === 'user')
    .map(message => message.content[0].text), ['First', 'Second', 'Branch input'])
  assert.equal((await send('Original input')).status, 'completed')
  assert.ok(!plain(await history()).includes('Branch input'))
  await restart()
  assert.equal((await send('Branch next', id)).status, 'completed')
  assert.deepEqual(plain(await history(id)), [...plain(branch), 'Branch input', 'Reply to Branch input', 'Branch next', 'Reply to Branch next'])
  const older = await fork({ commandId: 'old', messageId: first.messageId })
  assert.deepEqual(plain(await history(older.conversation.conversationId)), ['First', 'Reply to First'])
  assert.equal((await list()).items.length, 3)
})

test('interrupted native creation stays invisible and retries the frozen last turn across restart and lost receipts', async t => {
  const { fork, list, send, history, restart, host } = await fixture(t)
  await send('Original')
  const create = NativeSessions.prototype.createConversationFork
  const failure = t.mock.method(NativeSessions.prototype, 'createConversationFork', async function (...args) {
    await create.apply(this, args)
    throw new Error('Interrupted before binding')
  })
  await assert.rejects(fork(), /Interrupted before binding/u)
  failure.mock.restore()
  assert.equal((await list()).items.length, 1)
  assert.equal((await host.dispatch('main-sessions', { instanceId })).items.length, 1)
  await send('Newer')
  await restart()
  const [one, two] = await Promise.all([fork(), fork()])
  assert.deepEqual(one, two)
  assert.equal((await list()).items.length, 2)
  assert.deepEqual(plain(await history(one.conversation.conversationId)), ['Original', 'Reply to Original'])
  assert.deepEqual(plain(await history()), ['Original', 'Reply to Original', 'Newer', 'Reply to Newer'])
  await assert.rejects(fork({ messageId: one.conversation.fork.messageId }), { code: 'IDENTITY_CONFLICT' })
  await restart()
  assert.deepEqual(await fork(), one)
  assert.equal((await list()).items.length, 2)
})

test('the conversation menu stops before a live turn and the message action reports the previous reply', { timeout: 15000 }, async t => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { history, send, fork } = await fixture(t, async function* (request) {
    if (lastUserText(request) === 'Live') {
      entered.resolve()
      await release.promise
    }
    yield* textResponse('Visible response')
  })
  const first = await send('Done')
  const running = send('Live')
  try {
    await entered.promise
    const active = (await history()).activeTurn
    assert.deepEqual(await fork({ commandId: 'active', messageId: active.messageId }), {
      status: 'unavailable', boundary: { messageId: first.messageId, sequence: 2 },
    })
    const { conversation } = await fork()
    assert.deepEqual(plain(await history(conversation.conversationId)), ['Done', 'Visible response'])
  } finally { release.resolve() }
  assert.equal((await running).status, 'completed')
})

test('adopted Sessions exclude post-adoption native traffic, private prompts and out-of-directory access', async t => {
  const { host, native, workspaceRoot, list, history, fork } = await fixture(t)
  const sessionId = 'original-native'
  const handle = await native.agents.create({ sessionId, meta: { cwd: workspaceRoot }, agentOptions: { provider: 'mock', model: 'main' } })
  const submit = async (id, text) => {
    handle.agent.followup({ id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
    await handle.agent.whenIdle()
    await native.sessions.flush(handle.agent.session)
  }
  try {
    await submit('ordinary', 'Ordinary message')
    await submit('main-update:private', 'Private prompt')
    const { items } = await list()
    const source = items.find(row => row.conversationId === `session:${sessionId}`)
    await submit('late', 'After adoption')
    const target = { conversationId: source.conversationId, mainId: source.mainId }
    const { conversation } = await fork(target)
    assert.equal(conversation.fork.messageId, 'ordinary')
    assert.deepEqual(plain(await history(conversation.conversationId)), ['Ordinary message', 'Reply to Ordinary message'])
    assert.equal((await fork({ ...target, commandId: 'too-late', messageId: 'late' })).status, 'unavailable')
    const other = join(workspaceRoot, '..', 'other')
    await mkdir(other)
    const directory = await host.dispatch('directory-register', { instanceId, commandId: 'register', path: other })
    await host.dispatch('directory-default-save', { instanceId, commandId: 'switch', environmentId: directory.id, expectedRevision: 0 })
    await assert.rejects(fork(target), { code: 'SOURCE_NOT_AUTHORIZED' })
    assert.equal((await list()).items.find(row => row.conversationId === conversation.conversationId).fork, undefined)
    assert.equal((await history(conversation.conversationId)).conversation.fork, undefined)
  } finally { await handle.dispose() }
})

test('only a currently authorized client may branch a bound Main or replay its receipt', async t => {
  const { host, send, fork, command, list } = await fixture(t)
  await send('Visible')
  await assert.rejects(fork({ scope: 'different' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(fork({ conversationId: 'missing' }), { code: 'NOT_FOUND' })
  await assert.rejects(fork({ mainId: 'different' }), { code: 'IDENTITY_CONFLICT' })
  const connect = async (label, capabilities) => {
    const enrolled = await host.clients.enroll({ commandId: `enroll-${label}`, label, grants: [{ instanceId, capabilities }] })
    const client = new RemoteProductClient()
    await client.connect({ address: host.clientGateway.url, instanceId, credential: enrolled.token })
    const { scope } = await client.call('main-conversations', { instanceId })
    return { owner: enrolled.client, client, payload: { ...command, scope } }
  }
  const reader = await connect('reader', ['read'])
  await assert.rejects(host.dispatch('main-conversation-fork', reader.payload, reader.owner), { code: 'INSTANCE_NOT_AUTHORIZED' })
  const writer = await connect('writer', ['read', 'command'])
  const branch = await writer.client.call('main-conversation-fork', writer.payload)
  assert.equal(branch.status, 'created')
  assert.deepEqual(await writer.client.call('main-conversation-fork', writer.payload), branch)
  await host.clients.revoke({ commandId: 'end', clientId: writer.owner.id, reason: 'Session ended' })
  await assert.rejects(host.dispatch('main-conversation-fork', writer.payload, writer.owner), { code: 'CLIENT_REVOKED' })
  assert.equal((await list()).items.length, 2)
})

test('a waiting question and a delivered result stay with the original work without replaying tools or deliveries', { timeout: integrationBudget(45_000) }, async t => {
  const deliveries = t.mock.method(localDeliveryChannel, 'deliver')
  let delegated = 0
  const { send, history, fork, native } = await fixture(t, function* (request) {
    const input = lastUserText(request)
    const calls = completedToolCount(request)
    if (request.model === 'main') {
      if (input === 'Start both' && !calls) {
        delegated++
        yield* toolResponse('delegate_work', { items: [
          { goal: 'Wait for approval.', constraints: 'Ask before proceeding.', acceptanceCriteria: 'Wait for an answer.' },
          { goal: 'Finish the note.', constraints: 'Write only note.txt.', acceptanceCriteria: 'Read note.txt back.' },
        ] })
      } else yield* textResponse(input.startsWith('[Work update]') ? 'Background result' : 'Acknowledged')
    } else if (request.model === 'router') yield* routerResponse(request)
    else if (input.includes('Goal:\nWait for approval.')) {
      if (!calls) yield* toolResponse('ask_human', { question: 'Proceed with the work?', options: 'Yes\nNo' })
      else yield* textResponse('Waiting')
    } else if (!calls) yield* toolResponse('write_file', { path: 'note.txt', text: 'done' }, 'note-write')
    else if (calls === 1) yield* toolResponse('read_file', { path: 'note.txt' }, 'note-read')
    else if (calls === 2) yield* toolResponse('run_shell', {
      command: `node -e "if(require('fs').readFileSync('note.txt','utf8')!=='done')process.exit(1)"`,
    }, 'note-check')
    else if (calls === 3) yield* toolResponse('report_ready', { result: 'Complete', evidence: 'Verified the saved note.', artifacts: 'note.txt' }, 'note-ready')
    else yield* textResponse('Reported')
  })
  const sent = await send('Start both')
  const count = () => deliveries.mock.calls.filter(call => call.arguments[0].purpose === 'result').length
  const deadline = Date.now() + integrationBudget(12_000)
  const waiting = page => page.works.filter(work => work.status === 'waiting' && work.control?.attention)
  while (waiting(await history()).length !== 1 || count() !== 1) {
    if (Date.now() >= deadline) assert.fail(JSON.stringify({ work: (await history()).works.map(item =>
      [item.brief.goal, item.status, item.control?.attention?.status, item.outcome?.status]), results: count() }))
    await delay(30)
  }
  const before = await history()
  const { conversation } = await fork({ messageId: sent.messageId })
  const branch = await history(conversation.conversationId)
  assert.deepEqual(branch.works, [])
  assert.deepEqual(plain(branch), ['Start both', 'Acknowledged'])
  const handle = await native.sessionPersistence.open(branch.mainSessionId, 'read')
  try {
    assert.doesNotMatch(JSON.stringify((await handle.read()).events), /delegate_work|note.txt|Wait for approval|ask_human|tool|Background result/u)
  } finally { await handle.close() }
  await send('A separate plan', conversation.conversationId)
  await send('Original plan')
  const after = await history()
  assert.deepEqual(after.works.map(work => work.receipt.ticketId), before.works.map(work => work.receipt.ticketId))
  assert.equal(waiting(after)[0].control.attention.id, waiting(before)[0].control.attention.id)
  assert.equal(delegated, 1)
  assert.equal(count(), 1)
})
