import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createProductHost } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { RemoteProductClient } from '../../app/src/remote-product-client.mjs'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { lastUserText } from './input-support.mjs'

const instanceId = 'async-fixture'
const send = (conversationId, commandId, text) => ({ instanceId, conversationId, commandId, text, waitFor: 'accepted' })
const lookup = async (host, { conversationId, commandId }, client) => {
  const result = await host.dispatch('history', { instanceId, conversationId, commandId }, client)
  assert.deepEqual([result.instanceId, result.conversationId, result.commandId], [instanceId, conversationId, commandId])
  return result.receipt
}

async function until(done) {
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    if (await done()) return
    await wait(20)
  }
  assert.fail('Timed out waiting for the durable Main input state')
}

async function fixture(t, { gateway = false } = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'superagent-async-main-'))
  const workspaceRoot = join(root, 'workspace')
  const databasePath = join(root, 'state', 'state.sqlite')
  await Promise.all([mkdir(workspaceRoot), mkdir(join(root, 'state'))])
  const calls = []
  const release = Promise.withResolvers()
  const native = await nativeContext(join(root, 'sessions'), async function* (request) {
    const text = lastUserText(request)
    calls.push(text)
    if (text.startsWith('Hold')) {
      await Promise.race([release.promise, new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true }))])
    }
    if (text === 'Unavailable') throw new Error('The model is temporarily unavailable.')
    yield* textResponse(`Reply to ${text}`)
  })
  const open = () => createProductHost(native, { instanceId, actorId: 'alice', workspaceRoot,
    ...(gateway ? { clientGateway: { port: 0 } } : {}),
    databasePath, main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  let host, old
  t.after(async () => {
    release.resolve()
    await host?.close()
    await old?.dispose()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host = await open()
  return { host, databasePath, calls, release, async adopt() {
    const sessionId = SessionId('existing-turn')
    old = await native.agents.create({ sessionId, meta: { cwd: workspaceRoot }, agentOptions: { provider: 'mock', model: 'previous' } })
    old.agent.followup({ id: 'existing', role: 'user', content: [{ type: 'text', text: 'Hold Classic' }], source: { kind: 'user' } })
    await until(() => calls.includes('Hold Classic'))
    return host.dispatch('main-session-adopt', { instanceId, sessionId })
  }, async restart(prepare) {
    await host.close()
    await prepare?.(databasePath)
    host = await open()
    return host
  } }
}

test('Main returns durable receipts before the model replies, isolates the same command in two conversations and stops just one reply',
  { timeout: 25_000 }, async t => {
    const { host, calls, release } = await fixture(t)
    const first = (await host.dispatch('main-conversation-create', { instanceId })).binding
    const second = (await host.dispatch('main-conversation-create', { instanceId })).binding
    const active = send(first.conversationId, 'same', 'Hold A')
    const other = send(second.conversationId, 'same', 'Hold B')
    const receipt = await host.dispatch('send', active)
    assert.equal(receipt.status, 'queued')
    await until(() => calls.includes('Hold A'))
    assert.equal(await lookup(host, other), null)
    const b = await host.dispatch('send', other)
    await until(() => calls.includes('Hold B'))
    assert.notEqual(b.messageId, receipt.messageId)
    assert.equal((await host.dispatch('send', active)).status, 'running')
    const next = send(first.conversationId, 'next', 'Second A')
    const tail = send(first.conversationId, 'last', 'Third A')
    const duplicates = await Promise.all([host.dispatch('send', next), host.dispatch('send', next)])
    assert.deepEqual(duplicates[0], duplicates[1])
    const last = await host.dispatch('send', tail)
    assert.deepEqual((await lookup(host, next)), { messageId: duplicates[0].messageId, userSequence: 2, status: 'queued' })
    assert.equal(last.userSequence, 3)
    await assert.rejects(host.dispatch('send', { ...next, text: 'Changed' }), { code: 'IDENTITY_CONFLICT' })
    await assert.rejects(host.dispatch('send', { ...next, waitFor: 'anything' }), { code: 'INVALID_INPUT' })
    const stop = { instanceId, conversationId: first.conversationId, commandId: 'stop-a', messageId: receipt.messageId }
    await assert.rejects(host.dispatch('stop-main', { ...stop, messageId: b.messageId }), { code: 'MAIN_NOT_RUNNING' })
    await assert.rejects(host.dispatch('stop-main', { ...stop, messageId: last.messageId }), { code: 'MAIN_NOT_RUNNING' })
    await host.dispatch('stop-main', stop)
    await until(async () => (await lookup(host, tail)).status === 'completed')
    assert.equal((await lookup(host, other)).status, 'running')
    assert.equal((await host.dispatch('send', active)).status, 'stopped')
    assert.equal((await host.dispatch('stop-main', stop)).status, 'stopped')
    release.resolve()
    const { waitFor: _waitFor, ...legacy } = other
    assert.equal((await host.dispatch('send', legacy)).status, 'completed')
    assert.equal((await host.dispatch('send', next)).status, 'completed')
    assert.deepEqual(calls, ['Hold A', 'Hold B', 'Second A', 'Third A'])
    const history = await host.dispatch('history', { instanceId, conversationId: first.conversationId })
    assert.deepEqual(history.messages.map(message => message.text), ['Hold A', 'Second A', 'Third A', 'Reply to Second A', 'Reply to Third A'])
    assert.equal(history.health.queuedInputs, 0)
    assert.deepEqual((await host.dispatch('history', { instanceId, conversationId: second.conversationId })).messages.map(message => message.text),
      ['Hold B', 'Reply to Hold B'])
  })

test('a lost acceptance is found after Host restart and the adopted Classic turn drains before both inputs exactly once',
  { timeout: 25_000 }, async t => {
    const fixtureState = await fixture(t)
    const { calls, release, adopt, restart } = fixtureState
    let { host } = fixtureState
    const { conversationId } = await adopt()
    const one = send(conversationId, 'one', 'First')
    const two = send(conversationId, 'two', 'Second')
    await host.dispatch('send', one)
    await host.dispatch('send', two)
    const saved = await lookup(host, one)
    assert.equal(saved.status, 'queued')
    host = await restart()
    assert.deepEqual(await lookup(host, one), saved)
    assert.equal((await host.dispatch('send', one)).messageId, saved.messageId)
    assert.deepEqual(calls, ['Hold Classic'])
    release.resolve()
    await until(async () => (await lookup(host, two)).status === 'completed')
    assert.equal((await host.dispatch('send', two)).status, 'completed')
    assert.deepEqual(calls, ['Hold Classic', 'First', 'Second'])
    const history = await host.dispatch('history', { instanceId, conversationId })
    assert.deepEqual(history.messages.filter(message => message.role === 'user').map(message => message.text), ['Hold Classic', 'First', 'Second'])
  })

test('an accepted provider failure is not replayed by a duplicate and receipt reads are scoped and revocable', async t => {
  const { host, calls } = await fixture(t)
  const input = send('main', 'failed', 'Unavailable')
  const { client } = await host.clients.enroll({ commandId: 'enroll', label: 'Fixture', grants: [{ instanceId, capabilities: ['read', 'command'] }] })
  const accepted = await host.dispatch('send', input, client)
  assert.equal(await lookup(host, input), null)
  await until(async () => (await lookup(host, input, client)).status === 'failed')
  const replay = await host.dispatch('send', input, client)
  assert.equal(replay.messageId, accepted.messageId)
  assert.equal(replay.status, 'failed')
  assert.equal((await host.dispatch('send', { ...input, waitFor: 'reply' }, client)).status, 'failed')
  assert.deepEqual(calls, ['Unavailable'])
  await host.clients.revoke({ clientId: client.id, commandId: 'revoke', reason: 'End fixture' })
  await assert.rejects(lookup(host, input, client), { code: 'CLIENT_UNAUTHORIZED' })
  await assert.rejects(host.dispatch('send', input, client), { code: 'CLIENT_UNAUTHORIZED' })
})

test('a read-only client cannot write or stop and unrelated receipts stay outside its scope', async t => {
  const { host, calls, release } = await fixture(t)
  const input = send('main', 'active', 'Hold active')
  const { client } = await host.clients.enroll({ commandId: 'enroll-viewer', label: 'Viewer', grants: [{ instanceId, capabilities: ['read'] }] })
  const accepted = await host.dispatch('send', input)
  await until(() => calls.includes('Hold active'))
  assert.equal(await lookup(host, input, client), null)
  await assert.rejects(host.dispatch('send', input, client), { code: 'CLIENT_UNAUTHORIZED' })
  await assert.rejects(host.dispatch('stop-main', { instanceId, conversationId: 'main', commandId: 'stop',
    messageId: accepted.messageId }, client), { code: 'CLIENT_UNAUTHORIZED' })
  await assert.rejects(host.dispatch('history', { instanceId, commandId: input.commandId, limit: 10 }), { code: 'INVALID_INPUT' })
  await assert.rejects(host.dispatch('send', { ...input, text: null }), { code: 'INVALID_INPUT' })
  assert.equal((await lookup(host, input)).status, 'running')
  release.resolve()
  await until(async () => (await lookup(host, input)).status === 'completed')
  assert.deepEqual(calls, ['Hold active'])
})

test('an accepted client input receipt remains scoped and unique across a Host restart',
  { timeout: 25_000 }, async t => {
    const scenario = await fixture(t)
    let { host } = scenario
    const { client } = await host.clients.enroll({ commandId: 'restart-browser', label: 'Browser',
      grants: [{ instanceId, capabilities: ['read', 'command'] }] })
    const { conversationId } = await host.dispatch('main-conversation-create', { instanceId })
    const input = send(conversationId, 'restart-input', 'Hold across browser restart')
    const accepted = await host.dispatch('send', input, client)
    await until(() => scenario.calls.includes('Hold across browser restart'))
    host = await scenario.restart()
    const query = { instanceId, conversationId, commandId: input.commandId }
    assert.equal((await host.dispatch('history', query, client)).receipt.messageId, accepted.messageId)
    await assert.rejects(host.dispatch('send', { ...input, text: 'Changed after restart' }, client), { code: 'IDENTITY_CONFLICT' })
    assert.deepEqual(scenario.calls.filter(text => text.includes('restart')), ['Hold across browser restart'])
    scenario.release.resolve()
    await until(async () => (await host.dispatch('history', query, client)).receipt.status === 'completed')
  })

test('reading default Main history preserves a named Main recovery receipt until its owner checks it', async t => {
  const scenario = await fixture(t)
  const { conversationId } = await scenario.host.dispatch('main-conversation-create', { instanceId })
  const input = send(conversationId, 'named-failure', 'Unavailable')
  const receipt = await scenario.host.dispatch('send', input)
  await until(async () => (await lookup(scenario.host, input)).status === 'failed')
  await scenario.host.dispatch('history', { instanceId, conversationId: 'main' })
  const host = await scenario.restart(async databasePath => {
    const store = await SqliteStorage.open(databasePath)
    try {
      const page = await store.transaction(instanceId, tx => tx.scan('main-reconcile-command', { limit: 10 }))
      assert.equal(page.items.length, 1)
      assert.ok(page.items[0].id.startsWith(`main-conversation:${conversationId}:`))
      assert.equal(page.items[0].value.userSequence, receipt.userSequence)
    } finally { await store.close() }
  })
  const history = await host.dispatch('history', { instanceId, conversationId })
  assert.equal(history.messages.find(item => item.id === receipt.messageId).status, 'failed')
  assert.equal((await host.dispatch('send', input)).messageId, receipt.messageId)
  assert.deepEqual(scenario.calls, ['Unavailable'])
})

test('recovery resumes commands beyond the former 1000-command index limit',
  { timeout: 25_000 }, async t => {
    const scenario = await fixture(t)
    let { host } = scenario
    await host.dispatch('send', send('main', 'budget-hold', 'Hold recovery budget'))
    await until(() => scenario.calls.includes('Hold recovery budget'))
    const queued = send('main', 'recovery-check', 'Recovered beyond 1000')
    const accepted = await host.dispatch('send', queued)
    assert.equal(accepted.status, 'queued')
    host = await scenario.restart(async databasePath => {
      const store = await SqliteStorage.open(databasePath)
      try {
        await store.transaction(instanceId, async tx => {
          for (let i = 0; i < 1025; i++) {
            // Put the real commands on a page beyond the first thousand entries.
            const sequence = 1
            const staleKey = `!missing-${String(i).padStart(4, '0')}`
            const stale = JSON.stringify(['main-active-command', String(sequence).padStart(16, '0'), staleKey])
            await tx.insert('main-active-command', stale, { key: staleKey, userSequence: sequence, status: 'queued' })
          }
        })
      } finally { await store.close() }
    })
    scenario.release.resolve()
    const query = { instanceId, conversationId: 'main', commandId: 'recovery-check' }
    await until(async () => (await host.dispatch('history', query)).receipt?.status === 'completed')
    assert.equal((await host.dispatch('history', query)).receipt.messageId, accepted.messageId)
    await host.dispatch('send', queued)
    assert.equal(scenario.calls.filter(text => text === 'Recovered beyond 1000').length, 1)
    const page = await host.dispatch('history', { instanceId, conversationId: 'main' })
    assert.deepEqual(page.messages.filter(message => message.role === 'user').map(message => message.text),
      ['Hold recovery budget', 'Recovered beyond 1000'])
  })

test('paired clients sharing a command ID recover their own receipts and the accepted order across a Host restart',
  { timeout: 30_000 }, async t => {
    const scenario = await fixture(t, { gateway: true })
    let { host } = scenario
    const { conversationId } = await scenario.adopt()
    const enroll = async label => {
      const enrollment = await host.clients.enroll({ commandId: `pair-${label}`, label,
        grants: [{ instanceId, capabilities: ['read', 'command'] }] })
      const client = new RemoteProductClient()
      const connect = () => client.connect({ address: host.clientGateway.url, instanceId, credential: enrollment.token })
      await connect()
      t.after(() => client.disconnect())
      return { client, connect, id: enrollment.client.id }
    }
    const desktop = await enroll('desktop')
    const laptop = await enroll('laptop')
    const commandId = 'shared'
    const other = send('main', commandId, 'Default')
    const first = await desktop.client.call('send', other)
    await desktop.client.call('send', { ...other, waitFor: 'reply' })
    const query = { instanceId, conversationId, commandId }
    const inputs = [[desktop, 'From desktop'], [laptop, 'From laptop']]
    const ordered = await Promise.all(inputs.map(async ([peer, text]) => {
      const request = send(conversationId, commandId, text)
      const receipt = await peer.client.call('send', request)
      assert.equal((await peer.client.call('send', request)).messageId, receipt.messageId)
      return { peer, text, receipt }
    }))
    ordered.sort((left, right) => left.receipt.userSequence - right.receipt.userSequence)
    assert.deepEqual(ordered.map(entry => entry.receipt.userSequence), [1, 2])
    assert.equal(new Set(ordered.map(entry => entry.receipt.messageId)).size, 2)
    assert.equal((await laptop.client.call('history', { ...query, conversationId: 'main' })).receipt, null)
    const events = (await desktop.client.events()).filter(event => event.kind === 'product-receipt')
    assert.deepEqual(events.map(event => event.data.receipt.messageId),
      [first.messageId, ordered.find(entry => entry.peer === desktop).receipt.messageId])
    assert.deepEqual(await desktop.client.events(), [])
    host = await scenario.restart()
    for (const { peer, receipt } of ordered.toReversed()) {
      await peer.connect()
      const found = await peer.client.call('history', query)
      assert.equal(found.receipt.messageId, receipt.messageId)
      assert.equal(found.receipt.status, 'queued')
    }
    scenario.release.resolve()
    await until(async () => (await ordered[1].peer.client.call('history', query)).receipt.status === 'completed')
    assert.deepEqual(scenario.calls, ['Hold Classic', 'Default', ...ordered.map(entry => entry.text)])
    const history = await desktop.client.call('history', { instanceId, conversationId })
    assert.deepEqual(history.messages.filter(message => message.source?.kind === 'client').map(message => [message.text, message.source.clientId]),
      ordered.map(({ text, peer }) => [text, peer.id]))
  })
