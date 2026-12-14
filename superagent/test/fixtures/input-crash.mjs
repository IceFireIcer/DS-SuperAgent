import { dirname } from 'node:path'
import { appendFileSync } from 'node:fs'
import * as core from '../../dist/index.js'
import { Engine } from '../../dist/index.js'
import { SqliteStorage } from '../../dist/storage.js'
import * as SqlitePersistence from '../../dist/session-persistence.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../../dev/native-mock.mjs'
import { completedToolCount, initialWorkReady, lastUserText, sourceConfig } from '../input-support.mjs'

const [databasePath, sessionDatabasePath, phase, markerPath, scenario] = process.argv.slice(2)
const directory = dirname(databasePath)
let engine
let native
let ticketId
let flushFailed = false
let failingFlush = false
const log = message => {
  try { appendFileSync(markerPath, `${message}\n`) } catch { /* diagnostics are best effort */ }
}
process.on('exit', code => log(`exit ${code}`))
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { log(`signal ${signal}`); process.exit(92) })
process.on('beforeExit', () => {
  console.error(`T16 unexpected beforeExit in ${phase}`)
  process.exit(90)
})
const watchdog = setTimeout(() => {
  console.error(`T16 watchdog in ${phase}`)
  process.exit(91)
}, 25000)
watchdog.unref()

class FailingPersistence extends SqlitePersistence.SqliteSessionPersistence {
  failFlush(handle, access) {
    if (!failingFlush || access !== 'write') return handle
    handle.flush = async () => {
      flushFailed = true
      throw new Error('injected flush failure')
    }
    return handle
  }

  async create(header, options) { return this.failFlush(await super.create(header, options), 'write') }
  async open(id, access, options) { return this.failFlush(await super.open(id, access, options), access) }
}

const failingPlugin = {
  name: 'session-persistence-sqlite-failing',
  async apply(ctx, config) {
    const storage = await SqliteStorage.open(config.databasePath)
    let provider
    let fiber
    try {
      ctx.effect(function* () {
        yield async () => { try { await provider?.close() } finally { await storage.close() } }
        fiber = ctx.plugin({
          name: 'session-persistence-sqlite-failing-service',
          apply(serviceCtx) { provider = new FailingPersistence(serviceCtx, storage) },
        })
        yield ctx.on('session/event', (session, event) => provider?.enqueueLive(session.id, event))
        yield ctx.on('session/flush', session => provider?.flushSession(session.id))
        yield ctx.on('session/disposed', session => provider?.disposeSession(session.id))
        yield fiber.dispose
      }, 'failing session persistence resources')
      if (!fiber) throw new Error('the failing Session persistence service did not start')
      await fiber.await()
    } catch (error) {
      await storage.close().catch(() => {})
      throw error
    }
  },
}

async function waitForMessage() {
  const current = (await engine.getTicketDirection(ticketId))?.inputs[0]?.delivery
  if (!current) throw new Error('the follow-up delivery claim is missing')
  const persistence = native.get('sessionPersistence')
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await persistence.stat(current.sessionId)) {
      const handle = await persistence.open(current.sessionId, 'read')
      try {
        const events = (await handle.read()).events
        if (events.some(event => event.type === 'user/message' && event.data.id === current.messageId)) return
      } finally { await handle.close() }
    }
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('the user message never reached durable history')
}

async function settle(predicate) {
  for (let attempt = 0; attempt < 750; attempt++) {
    await engine.effects.drain()
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('the expected durable boundary was never reached')
}

async function* respond(options) {
  if (options.model === 'router') { yield* routerResponse(options); return }
  if (phase === 'after-initial-report' && completedToolCount(options)) process.exit(30)
  if (phase === 'after-handback' && lastUserText(options) === 'Follow-up change.') {
    if (completedToolCount(options)) { await waitForMessage(); process.exit(31) }
    yield* toolResponse('handback_input', { reason: 'This change needs a separate decision.' })
    return
  }
  if (phase === 'after-report' && lastUserText(options) === 'Follow-up change.' && completedToolCount(options)) {
    await waitForMessage()
    process.exit(26)
  }
  if (completedToolCount(options)) { yield* textResponse('Recorded.'); return }
  const text = lastUserText(options)
  if (text.startsWith('Independent ')) {
    yield* toolResponse('report_ready', { result: text, evidence: 'Checked the separate request.' })
    return
  }
  if (text.includes('Follow-up change.')) {
    if (phase === 'after-append') { await waitForMessage(); process.exit(23) }
    if (['flush-failure', 'after-receipt', 'after-idle', 'recovery-idle'].includes(phase)) { yield* textResponse('Follow-up not yet worked.'); return }
    yield* toolResponse('report_ready', { result: 'Follow-up complete.', evidence: 'Recovered the follow-up.' })
    return
  }
  if (text === 'Initial request.') {
    yield* toolResponse('report_ready', { result: 'Initial complete.', evidence: 'Completed the initial request.' })
    return
  }
  yield* textResponse('Continue.')
}

const storage = await SqliteStorage.open(databasePath)
native = await nativeContext(directory, respond, { persistence: failingPlugin, persistenceConfig: { databasePath: sessionDatabasePath } })
class CrashSessions extends core.NativeSessions {
  run(request) {
    if (phase === 'recovery-before-append' && request.text.startsWith('Recovery attempt')) process.exit(27)
    if (request.text !== 'Follow-up change.') return super.run(request)
    if (phase === 'after-claim') process.exit(22)
    if (phase !== 'after-receipt') return super.run(request)
    return super.run({ ...request, onMessagePersisted: async sequence => {
      await request.onMessagePersisted(sequence)
      process.exit(25)
    } })
  }
}
const sessions = new CrashSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
const recovering = phase.startsWith('recovery-')
const now = () => Date.now() + (recovering ? 300000 : 0)
engine = new Engine(storage, 'private', sourceConfig(), { now }, sessions, [], {}, {}, {}, {},
  { hostId: recovering ? 'recovery-crash' : 'input-crash', leaseMs: 60000, now })
await engine.acquireHost()
if (recovering) {
  await engine.effects.resume()
  if (phase === 'recovery-idle') process.exit(29)
  throw new Error(`missed the ${phase} interruption`)
}
if (scenario === 'parallel') {
  const send = index => engine.receiveSource({ commandId: `other-${index}`, threadId: 'other', objectId: `other-${index}`, type: 'created', version: '1',
    text: `Independent ${index}.`, authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  const other = await send(1)
  const work = await engine.assessSourceBatch({ commandId: 'eval-other', threadId: 'other', eventIds: [other.eventId] })
  const otherId = work.receipts[0].ticketId
  await settle(() => initialWorkReady(engine, otherId))
  await send(2)
  await send(3)
  await settle(async () => (await engine.getTicketDirection(otherId)).inputs[1]?.delivery?.persistedAt && await initialWorkReady(engine, otherId))
}
const initial = await engine.receiveSource({ commandId: 'initial', threadId: 'room', objectId: 'message-1', type: 'created', version: '1',
  text: 'Initial request.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
const accepted = await engine.assessSourceBatch({ commandId: 'eval-initial', threadId: 'room', eventIds: [initial.eventId] })
ticketId = accepted.receipts[0].ticketId
engine.effects.wake()
await settle(() => initialWorkReady(engine, ticketId))
await log('initial-done')
if (phase === 'before-claim') {
  await engine.effects.stop()
  await engine.receiveSource({ commandId: 'followup', threadId: 'room', objectId: 'message-2', type: 'created', version: '1',
    text: 'Follow-up change.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  process.exit(21)
}
failingFlush = phase === 'flush-failure'
if (scenario === 'parallel') engine.effects.setPaused(true)
await log(`receiving ${phase}`)
await engine.receiveSource({ commandId: 'followup', threadId: 'room', objectId: 'message-2', type: 'created', version: '1',
  text: 'Follow-up change.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
await log('received')
if (scenario === 'parallel') {
  if (phase === 'after-idle') await engine.effects.resume()
  engine.effects.setPaused(true)
  await engine.receiveSource({ commandId: 'later', threadId: 'room', objectId: 'message-3', type: 'created', version: '1',
    text: 'Later change.', authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  if (phase === 'after-idle') process.exit(28)
  await engine.effects.resume()
}
if (phase === 'flush-failure') {
  engine.effects.wake()
  await settle(async () => flushFailed)
  await waitForMessage()
  process.exit(24)
}
if (['after-claim', 'after-append', 'after-receipt', 'after-report', 'after-handback'].includes(phase)) {
  engine.effects.wake()
  await new Promise(() => {})
}
await log('exit-0')
process.exit(0)
