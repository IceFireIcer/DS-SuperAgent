import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

const instanceId = 'personal'
const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }

function respond(options) {
  const text = lastUserText(options)
  const calls = completedToolCount(options)
  if (options.model === 'router') return routerResponse(options)
  if (options.model === 'main') {
    if (text.startsWith('[Work update]')) {
      const update = JSON.parse(text.split('\n').at(-1))
      return textResponse(update.outcome?.summary ?? 'Work accepted.')
    }
    return calls ? textResponse('Delegated.') : toolResponse('delegate_work', {
      goal: text, constraints: 'Write only the requested note.', acceptanceCriteria: 'Read it back before reporting.',
    })
  }
  const [file] = text.match(/note-\w+\.txt/u)
  if (!calls) return toolResponse('write_file', { path: file, text: `Verified ${file}` })
  if (calls === 1) return toolResponse('read_file', { path: file })
  if (calls === 2) return toolResponse('report_ready', { result: `Verified ${file}`, evidence: `Read back ${file}.`, artifacts: file })
  return textResponse('Done.')
}

async function openEngine(directory, binding = source) {
  const root = join(directory, 'workspace')
  const environment = await LocalEnvironment.open({ instanceId, id: 'product-workspace', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const sessions = new NativeSessions(native, { mainCwd: root, main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(storage, instanceId, binding, { retryDelayMs: 1 }, sessions, [environment])
  return { engine, standaloneRouter: sessions.routerSessionId, async close() {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close()
    await native.fiber.dispose(); await storage.close(); await environment.close()
  } }
}

async function routerInputs(engine, sessionId) {
  const { events } = await engine.getSessionHistory(sessionId, { limit: 100 })
  return events.filter(event => event.type === 'user/message')
    .map(event => event.data.content.filter(block => block.type === 'text').map(block => block.text).join(''))
}

test('source requests from different authors stay outside the open Main and in separate turns', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-source-router-'))
  await mkdir(join(directory, 'workspace'))
  const runtime = await openEngine(directory, { ...source, allowedThreadIds: ['room'], versionOrder: 'sequence' })
  context.after(async () => { await runtime.close(); await rm(directory, { recursive: true, force: true }) })
  const { engine, standaloneRouter } = runtime
  const { conversationId } = await engine.createMainConversation({ instanceId })
  const selected = await engine.openMain({ instanceId, conversationId })
  for (const authorId of ['alice', 'bob']) {
    const address = { objectId: `object-${authorId}`, threadId: 'room' }
    const received = await engine.receiveSource({ ...address, commandId: `receive-${authorId}`, type: 'created', version: '1',
      authorId, text: `Create note-${authorId}.txt` })
    await engine.acceptSource({ ...address, commandId: `accept-${authorId}`, expectedEventId: received.eventId })
  }
  await engine.effects.drain()
  const inputs = await routerInputs(engine, standaloneRouter)
  assert.deepEqual(inputs.map(text => text.match(/note-\w+\.txt/gu)).sort(), [['note-alice.txt'], ['note-bob.txt']])
  assert.deepEqual((await engine.getMainConversation({ instanceId, conversationId })).works, [])
  await assert.rejects(engine.getSessionHistory(selected.routerSessionId), { code: 'NOT_FOUND' })
})

test('accepted work keeps its Router when another Main is open at restart and dispatch', { timeout: 45000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-router-owner-'))
  await mkdir(join(directory, 'workspace'))
  const first = await openEngine(directory)
  let restarted
  context.after(async () => {
    await (restarted ?? first).close()
    await rm(directory, { recursive: true, force: true })
  })
  const bindings = [await first.engine.openMain({ instanceId }), (await first.engine.createMainConversation({ instanceId })).binding,
    (await first.engine.createMainConversation({ instanceId })).binding]
  const owners = bindings.map(({ conversationId, routerSessionId }, index) => ({ address: { instanceId, conversationId },
    routerSessionId, file: `note-${index}.txt` }))
  for (const { address, file } of owners) {
    await first.engine.openMain(address)
    await first.engine.sendMainMessage({ ...address, commandId: file, text: `Create ${file}` })
  }
  await first.engine.effects.drain()
  const tickets = await Promise.all(owners.map(async ({ address }) => {
    const { works } = await first.engine.getMainConversation(address)
    assert.equal(works.length, 1)
    assert.equal(works[0].receipt.status, 'accepted')
    return works[0].receipt.ticketId
  }))
  assert.equal(new Set(tickets).size, 3)
  await first.close()
  restarted = await openEngine(directory)
  const { engine } = restarted
  await engine.openMain(owners[2].address)
  await engine.effects.drain()
  const dispatches = await Promise.all(owners.map(async ({ address, routerSessionId }) => {
    const history = await engine.getMainConversation(address)
    assert.equal(history.routerSessionId, routerSessionId)
    const inputs = await routerInputs(engine, routerSessionId)
    const dispatch = inputs.filter(text => text.includes('Accepted original request:')).join('\n')
    return [...new Set(dispatch.match(/note-\w+\.txt/gu))].sort()
  }))
  assert.deepEqual(dispatches, [['note-0.txt'], ['note-1.txt'], ['note-2.txt']])
  await engine.openMain(owners[1].address)
  await engine.effects.resume()
  for (const [index, { address, routerSessionId, file }] of owners.entries()) {
    const { works } = await engine.getMainConversation(address)
    assert.deepEqual(works.map(work => work.receipt.ticketId), [tickets[index]])
    assert.equal(works[0].outcome?.status, 'success')
    assert.equal(works[0].outcome.summary, `Verified ${file}`)
    assert.equal(await readFile(join(directory, 'workspace', file), 'utf8'), `Verified ${file}`)
    const inputs = await routerInputs(engine, routerSessionId)
    const log = inputs.join('\n')
    assert.ok(inputs.some(text => text.includes(works[0].outcome.reportId) && text.includes(tickets[index])))
    assert.deepEqual([...new Set(log.match(/note-\w+\.txt/gu))], [file])
    if (index === 0) assert.ok(inputs.some(text => text.includes('Ready report:') && text.includes(works[0].outcome.reportId)))
  }
})
