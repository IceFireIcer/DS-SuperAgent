import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createProductHost } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { lastUserText } from './input-support.mjs'
import { RemoteProductClient } from '../../app/src/remote-product-client.mjs'
import { conversationDirectory, resolveConversationDirectory } from '../../app/src/conversation-directory.mjs'

const instanceId = 'personal'
const endpoint = 'main-conversation-export'
const targetFor = ({ items, scope }, conversationId) => {
  const { mainId } = items.find(item => item.conversationId === conversationId)
  return { instanceId, scope, conversationId, mainId }
}

async function fixture(t) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'conversation-export-'))
  const first = join(base, 'first')
  const second = join(base, 'second')
  await Promise.all([mkdir(first), mkdir(second), mkdir(join(base, 'state'))])
  const native = await nativeContext(join(base, 'sessions'), function* (request) {
    if (lastUserText(request) === 'Roll over') {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'Full' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Full' } }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    } else yield* textResponse('Answer')
  })
  const config = { databasePath: join(base, 'state', 'state.sqlite'), instanceId, actorId: 'owner', workspaceRoot: first,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' }, clientGateway: { port: 0 } }
  let product
  t.after(async () => {
    await product?.close()
    await native.fiber.dispose()
    await rm(base, { recursive: true, force: true })
  })
  product = await createProductHost(native, config)
  const call = (name, payload = {}) => product.dispatch(name, { instanceId, ...payload })
  const original = await product.dispatch('open')
  await call('send', { commandId: 'first', text: 'Same title' })
  const modify = async operation => {
    await product.close()
    product = null
    const storage = await SqliteStorage.open(config.databasePath)
    try { await storage.transaction(instanceId, operation) } finally { await storage.close() }
    product = await createProductHost(native, config)
  }
  return { first, second, call, original, modify, get product() { return product } }
}

test('same-name conversations export the clicked logical history across generations and open their own registered directories', async t => {
  const { call, first, second, original, product } = await fixture(t)
  assert.equal((await call('send', { commandId: 'fill', text: 'Roll over' })).status, 'interrupted')
  await call('send', { commandId: 'next', text: 'After rollover' })
  const history = await call('history')
  assert.notEqual(history.mainSessionId, original.mainSessionId)
  const chosen = await call('directory-register', { commandId: 'register', path: second })
  await call('directory-default-save', { commandId: 'switch', environmentId: chosen.id, expectedRevision: 0 })
  const other = await call('main-conversation-create')
  await call('send', { commandId: 'other', conversationId: other.conversationId, text: 'Same title' })
  await call('send', { commandId: 'other-2', conversationId: other.conversationId, text: 'Only second' })
  const list = await call('main-conversations')
  assert.deepEqual(list.items.map(item => item.title), ['Same title', 'Same title'])
  const a = targetFor(list, 'main')
  const b = targetFor(list, other.conversationId)
  const messages = []
  let after = 0
  do {
    const page = await call(endpoint, { ...a, part: 'messages', after, limit: 1 })
    assert.equal(page.through, history.messages.length)
    assert.equal(page.mainId, original.mainId)
    assert.equal(page.messages.length, 1)
    assert.ok(!JSON.stringify(page).includes(original.mainSessionId))
    messages.push(...page.messages)
    after = page.cursor
  } while (after !== undefined)
  assert.deepEqual(messages.map(item => item.text), history.messages.map(item => item.text))
  assert.equal(messages.at(-2).text, 'After rollover')
  assert.deepEqual((await call(endpoint, { ...b, part: 'messages' })).messages.map(item => item.text),
    ['Same title', 'Answer', 'Only second', 'Answer'])
  for (const part of ['identity', 'work', 'messages']) {
    await assert.rejects(call(endpoint, { ...b, mainId: a.mainId, part }), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(call(endpoint, { ...a, scope: 'old', part }), { code: 'SOURCE_NOT_AUTHORIZED' })
  }
  const opened = []
  const listeners = new Set()
  const host = {
    onMessage(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    send(message) { assert.ok(resolveConversationDirectory(message, product, result => listeners.forEach(fn => fn(result)))) },
  }
  const open = target => conversationDirectory({ host, target, open: true, current: () => true,
    shell: { openPath(path) { opened.push(path); return '' } } })
  assert.equal(await open(a), true)
  assert.equal(await open(b), true)
  assert.equal(await open({ ...a, mainId: b.mainId }), false)
  await rmdir(second)
  assert.equal(await open(b), false)
  assert.deepEqual(opened, [first, second])
  assert.equal(listeners.size, 0)
})

test('read-only export rejects the local scope and stops immediately when the viewer loses read access', async t => {
  const { product, call } = await fixture(t)
  const local = targetFor(await call('main-conversations'), 'main')
  const viewer = await product.clients.enroll({ commandId: 'enroll', label: 'Viewer', grants: [{ instanceId, capabilities: ['read'] }] })
  const client = new RemoteProductClient()
  await client.connect({ address: product.clientGateway.url, instanceId, credential: viewer.token })
  const target = targetFor(await client.call('main-conversations', { instanceId }), 'main')
  await assert.rejects(client.call('main-conversation-directory', target), /not authorized/u)
  await assert.rejects(client.call(endpoint, { ...local, part: 'identity' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const page = await client.call(endpoint, { ...target, part: 'messages', limit: 1 })
  assert.equal(page.messages[0].text, 'Same title')
  assert.equal(page.cursor, 1)
  assert.deepEqual((await client.call(endpoint, { ...target, part: 'work' })).work, [])
  await product.clients.revoke({ commandId: 'revoke', clientId: viewer.client.id, reason: 'Finished.' })
  await assert.rejects(client.call(endpoint, { ...target, part: 'messages', after: page.cursor }), { code: 'CLIENT_REVOKED' })
  await assert.rejects(client.call(endpoint, { ...target, part: 'identity' }), { code: 'CLIENT_REVOKED' })
})

test('work pages cross the history card limit and omit mismatched owners, broken links and foreign transcripts', async t => {
  const { original, modify, call } = await fixture(t)
  const target = targetFor(await call('main-conversations'), 'main')
  const { messages } = await call(endpoint, { ...target, part: 'messages' })
  await modify(async tx => {
    const authorization = { kind: 'authorized-main-actor', sourceInstanceId: 'product-desktop', actorId: 'owner' }
    for (let i = 0; i < 27; i++) {
      const id = `brief-${String(i).padStart(2, '0')}`
      const itemId = `${id}-item`
      const ticketId = `${id}-ticket`
      await tx.insert('work-brief', id, { id, instanceId, ...(i === 23 ? {} : { authorization:
        i === 24 ? { ...authorization, actorId: 'other' } : authorization }),
        mainId: i === 25 ? 'other' : original.mainId, mainSessionId: original.mainSessionId,
        mainMessageId: messages[0].id, createdAt: i, goal: id })
      await tx.insert('work-split', id, { workBriefId: id, itemIds: [itemId] })
      await tx.insert('work-item', itemId, { id: itemId, workBriefId: id, goal: `Task ${i}` })
      await tx.insert('work-receipt', itemId, { workBriefId: id, workItemId: itemId, status: 'accepted', ticketId })
      await tx.insert('work-item-ticket', itemId, { workBriefId: i === 26 ? 'foreign' : id, workItemId: itemId, ticketId })
    }
    const key = String(2).padStart(16, '0')
    const reply = await tx.get('main-message', key)
    await tx.replace('main-message', key, { ...reply, replyFrom: { ...reply.replyFrom, sessionId: 'foreign' } })
  })
  let after
  const items = []
  let missing = false
  do {
    const page = await call(endpoint, { ...target, part: 'work', limit: 5, after })
    assert.ok(page.work.length <= 5)
    items.push(...page.work)
    after = page.cursor
    missing ||= page.missingWork
  } while (after)
  assert.deepEqual(items.map(item => item.goal), Array.from({ length: 24 }, (_, i) => `Task ${i}`))
  assert.ok(items.every(item => item.ticketId === `${item.workBriefId}-ticket` && item.messageId === messages[0].id))
  assert.equal(missing, true)
  const page = await call(endpoint, { ...target, part: 'messages' })
  assert.equal(page.through, 2)
  assert.deepEqual(page.messages, messages.slice(0, 1))
  for (const part of ['messages', 'work']) await assert.rejects(call(endpoint, { ...target, part, limit: 101 }), { code: 'INVALID_INPUT' })
})
