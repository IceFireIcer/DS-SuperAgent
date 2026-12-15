import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as core from '../dist/index.js'
import { ContextCompaction } from '../dist/context-compaction.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText, sourceConfig } from './input-support.mjs'

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

async function until(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`)
    await sleep(20)
  }
}

function* maxTokensResponse(text, inputTokens = 29900) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens, outputTokens: 20, totalTokens: inputTokens + 20 } }
  yield { type: 'finish', reason: { kind: 'max-tokens' } }
}

function configureWindows(native, storage, SessionClass = core.NativeSessions) {
  native.llm.resolveModelInfo = async (provider, model) => ({ provider, id: model,
    context: { contextWindow: 32768 }, reasoning: { efforts: [] } })
  const sessions = new SessionClass(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  sessions.configureCompaction(new ContextCompaction(storage, 'private'))
  return sessions
}

test('a small input and capped output retain the same physical Session for the next turn', async t => {
  const directory = await mkdtemp(join(tmpdir(), '.dsh-test-output-cap-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const native = await nativeContext(join(directory, 'sessions'), options => lastUserText(options) === 'Draft.'
    ? maxTokensResponse('Partial draft.', 10) : textResponse('Finished.'))
  const sessions = configureWindows(native, storage)
  t.after(async () => {
    await sessions.close()
    await native.fiber.dispose()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  for (const role of ['main', 'router', 'worker']) {
    const request = { sessionId: `cap-${role}`, role, tools: [] }
    const first = await sessions.run({ ...request, text: 'Draft.' })
    assert.equal(first.events.findLast(event => event.type === 'turn/end').data.reason.kind, 'max-tokens')
    assert.equal(first.forkedSessionId, undefined)
    const next = await sessions.run({ ...request, text: 'Continue.' })
    assert.equal(next.sessionId, first.sessionId)
    assert.equal(next.events.filter(event => event.type === 'user/message').length, 2)
  }
})

test('a context-full Worker forks a new Session, hands off its constraints and completes the request', { timeout: 25000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-context-rollover-'))
  let native, storage, sessions, engine
  t.after(async () => {
    await engine?.effects.stop(); await sessions?.close(); await native?.fiber.dispose(); await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const workerSessions = []
  const workerPrompts = []
  native = await nativeContext(directory, async function* (options) {
    const user = options.messages.filter(message => message.role === 'user').at(-1)
    const text = user.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const completed = options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
    if (options.model === 'worker') {
      workerSessions.push(options.sessionId)
      workerPrompts.push(text)
      if (!completed && text === 'Complete this long-running task.') { yield* maxTokensResponse('I have filled the context.'); return }
      if (!completed && text.startsWith('Continue in a new Session after a context handoff.')) {
        yield* toolResponse('report_ready', { result: 'Completed after handoff.', evidence: 'Used the original request and handoff constraints in the new Session.' })
        return
      }
      yield* textResponse('Recorded.')
      return
    }
    const tool = options.tools[completed]
    if (!tool) { yield* textResponse('Router complete.'); return }
    if (tool.name.startsWith('deliver_result')) {
      const ready = JSON.parse(text.slice('Ready report:'.length))
      yield* toolResponse(tool.name, { reportId: ready.id }, `router-${completed}`)
    } else yield* toolResponse(tool.name, {}, `router-${completed}`)
  })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = configureWindows(native, storage)
  engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] }, {}, sessions)
  const receipt = await engine.submit({ commandId: 'rollover', eventId: 'rollover-message', text: 'Complete this long-running task.' })
  for (let index = 0; index < 30; index++) {
    await engine.effects.drain()
    if ((await engine.conversation(receipt.ticketId)).status === 'ready') break
  }
  const conversation = await engine.conversation(receipt.ticketId)
  assert.equal(conversation.status, 'ready', JSON.stringify({ conversation, workerPrompts, effects: await engine.effects.list() }))
  assert.equal(conversation.reports[0].result, 'Completed after handoff.')
  assert.equal(conversation.assignmentHistory.length, 2)
  assert.notEqual(conversation.assignmentHistory[0].sessionId, conversation.assignmentHistory[1].sessionId)
  assert.equal(conversation.handoff.previousSessionId, conversation.assignmentHistory[0].sessionId)
  assert.equal(conversation.handoff.sessionId, conversation.assignmentHistory[1].sessionId)
  assert.equal(conversation.handoff.forked, true)
  assert.equal(conversation.handoff.goal, 'Complete this long-running task.')
  assert.equal(conversation.handoff.reason, 'CONTEXT_WINDOW')
  assert.equal(new Set(workerSessions).size, 2, JSON.stringify({ workerSessions, workerPrompts }))
  assert.notEqual(workerSessions[0], workerSessions[1])
  assert.match(workerPrompts[1], /Continue in a new Session after a context handoff/u)
  assert.match(workerPrompts[1], /Complete this long-running task/u)

  const oldHistory = await engine.getSessionHistory(conversation.handoff.previousSessionId)
  assert.ok(oldHistory.events.some(event => event.type === 'user/message'))
  const newHistory = await engine.getSessionHistory(conversation.handoff.sessionId)
  assert.ok(newHistory.events.length > 0, 'the forked Session retains an inherited prefix')
  const active = await sessions.readSessionEvents(conversation.handoff.sessionId)
  assert.ok(active.some(event => event.type === 'user/message' && event.data.source.kind === 'superagent-checkpoint'
    && event.surfaceOp.op === 'replace'), 'the active Session must compact the inherited history')
})

test('a follow-up keeps its direction, evidence and delivery across rollover and rejects the old report tool', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-followup-rollover-'))
  const prompts = []
  const native = await nativeContext(directory, options => {
    if (options.model === 'router') return routerResponse(options)
    if (completedToolCount(options)) return textResponse('Recorded.')
    const text = lastUserText(options)
    prompts.push(text)
    if (text === 'Revise the title.') return maxTokensResponse('Continue this change.')
    return toolResponse('report_ready', { result: `Completed turn ${prompts.length}.`, evidence: 'Verified the requested title.' })
  })
  let previousReportTool
  class RolloverSessions extends core.NativeSessions {
    run(request) {
      if (request.text === 'Revise the title.') previousReportTool = request.tools.find(tool => tool.name === 'report_ready')
      return super.run(request)
    }
  }
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = configureWindows(native, storage, RolloverSessions)
  const engine = new core.Engine(storage, 'private', sourceConfig(), {}, sessions)
  t.after(async () => {
    await engine.effects.stop(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const send = (objectId, text) => engine.receiveSource({ objectId, commandId: objectId, threadId: 'room', type: 'created', version: '1',
    text, authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  const initial = await send('initial', 'Draft a title.')
  const accepted = await engine.assessSourceBatch({ commandId: 'eval', threadId: 'room', eventIds: [initial.eventId] })
  const ticketId = accepted.receipts[0].ticketId
  await until(async () => { await engine.effects.drain(); return (await engine.conversation(ticketId)).stage === 'ready' }, 'original report')
  const original = await engine.conversation(ticketId)
  await send('followup', 'Revise the title.')
  await until(async () => {
    await engine.effects.drain()
    const current = await engine.conversation(ticketId)
    return current.handoff && current.stage === 'ready'
  }, 'report in the next Session')
  const current = await engine.conversation(ticketId)
  const [input] = (await engine.getTicketDirection(ticketId)).inputs
  assert.equal(current.handoff.goal, original.request)
  assert.equal(current.handoff.evidence.reportId, original.reports[0].id)
  assert.deepEqual(current.handoff.pendingInputs, [{ id: input.id, text: input.text, directionVersion: 2 }])
  assert.equal(current.reports[0].inputId, input.id)
  assert.equal(current.reports[0].directionVersion, input.directionVersion)
  assert.equal(input.delivery.outcome, 'ready')
  assert.equal(input.delivery.assignmentId, current.assignments[0].id)
  assert.equal(input.delivery.sessionId, current.handoff.sessionId)
  const history = await sessions.readSessionEvents(input.delivery.sessionId)
  const compacted = history.find(event => event.type === 'user/message' && event.data.source.kind === 'superagent-checkpoint')
  assert.equal(compacted.surfaceOp.op, 'replace')
  assert.ok(compacted.surfaceOp.startSeq > history.find(event => event.type === 'system/message').seq)
  assert.match(prompts[2], /context handoff/u)
  assert.match(prompts[2], /Revise the title/u)
  await assert.rejects(previousReportTool.execute({ result: 'Late result.', evidence: 'From the old Session.' }), { code: 'STALE_ASSIGNMENT' })
  assert.deepEqual((await engine.conversation(ticketId)).reportHistory, current.reportHistory)
  engine.effects.start()
  await engine.effects.drain()
  assert.equal(prompts.length, 3)
})

test('a follow-up keeps its direction, evidence and delivery across rollover and rejects the old report tool', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-followup-rollover-'))
  const prompts = []
  const native = await nativeContext(directory, options => {
    if (options.model === 'router') return routerResponse(options)
    if (completedToolCount(options)) return textResponse('Recorded.')
    const text = lastUserText(options)
    prompts.push(text)
    if (text === 'Revise the title.') return maxTokensResponse('Continue this change.')
    return toolResponse('report_ready', { result: `Completed turn ${prompts.length}.`, evidence: 'Verified the requested title.' })
  })
  let previousReportTool
  class RolloverSessions extends core.NativeSessions {
    run(request) {
      if (request.text === 'Revise the title.') previousReportTool = request.tools.find(tool => tool.name === 'report_ready')
      return super.run(request)
    }
  }
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new RolloverSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const engine = new core.Engine(storage, 'private', sourceConfig(), {}, sessions)
  t.after(async () => {
    await engine.effects.stop(); await sessions.close(); await native.fiber.dispose(); await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const send = (objectId, text) => engine.receiveSource({ objectId, commandId: objectId, threadId: 'room', type: 'created', version: '1',
    text, authorId: 'alice', authorKind: 'human', addressing: 'direct' })
  const initial = await send('initial', 'Draft a title.')
  const accepted = await engine.assessSourceBatch({ commandId: 'eval', threadId: 'room', eventIds: [initial.eventId] })
  const ticketId = accepted.receipts[0].ticketId
  await until(async () => { await engine.effects.drain(); return (await engine.conversation(ticketId)).stage === 'ready' }, 'original report')
  const original = await engine.conversation(ticketId)
  await send('followup', 'Revise the title.')
  await until(async () => {
    await engine.effects.drain()
    const current = await engine.conversation(ticketId)
    return current.handoff && current.stage === 'ready'
  }, 'report in the next Session')
  const current = await engine.conversation(ticketId)
  const [input] = (await engine.getTicketDirection(ticketId)).inputs
  assert.equal(current.handoff.goal, original.request)
  assert.equal(current.handoff.evidence.reportId, original.reports[0].id)
  assert.deepEqual(current.handoff.pendingInputs, [{ id: input.id, text: input.text, directionVersion: 2 }])
  assert.equal(current.reports[0].inputId, input.id)
  assert.equal(current.reports[0].directionVersion, input.directionVersion)
  assert.equal(input.delivery.outcome, 'ready')
  assert.equal(input.delivery.assignmentId, current.assignments[0].id)
  assert.equal(input.delivery.sessionId, current.handoff.sessionId)
  assert.match(prompts[2], /context handoff/u)
  assert.match(prompts[2], /Revise the title/u)
  await assert.rejects(previousReportTool.execute({ result: 'Late result.', evidence: 'From the old Session.' }), { code: 'STALE_ASSIGNMENT' })
  assert.deepEqual((await engine.conversation(ticketId)).reportHistory, current.reportHistory)
  engine.effects.start()
  await engine.effects.drain()
  assert.equal(prompts.length, 3)
})

test('a context rollover cancels the previous generation background work', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-context-rollover-job-'))
  const root = join(directory, 'work')
  await mkdir(root)
  await writeFile(join(root, 'existing.txt'), 'verified\n')
  let native, storage, sessions, engine, environment
  t.after(async () => {
    await engine?.effects.stop(); await engine?.shutdown(); await sessions?.close(); await native?.fiber.dispose(); await environment?.close(); await storage?.close()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), async function* (options) {
    const user = options.messages.filter(message => message.role === 'user').at(-1)
    const text = user.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const completed = options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
    if (options.model === 'worker') {
      if (text.startsWith('Continue in a new Session after a context handoff.')) {
        if (completed === 0) yield* toolResponse('read_file', { path: 'existing.txt' }, 'handoff-read')
        else if (completed === 1) yield* toolResponse('run_command', { name: 'verify' }, 'handoff-verify')
        else if (completed === 2) yield* toolResponse('report_ready', { result: 'Completed after handoff.',
          evidence: 'Read and verified existing.txt after the handoff.', artifacts: 'existing.txt' }, 'handoff-ready')
        else yield* textResponse('Recorded.')
        return
      }
      if (!completed) {
        yield* toolResponse('start_command', { name: 'build' })
        return
      }
      yield* maxTokensResponse('I have filled the context.')
      return
    }
    const tool = options.tools[completed]
    if (!tool) { yield* textResponse('Router complete.'); return }
    if (tool.name.startsWith('deliver_result')) {
      const ready = JSON.parse(text.slice('Ready report:'.length))
      yield* toolResponse(tool.name, { reportId: ready.id }, `router-${completed}`)
    } else yield* toolResponse(tool.name, {}, `router-${completed}`)
  })
  environment = await core.LocalEnvironment.open({ id: 'project', instanceId: 'private', root, allowedActorIds: ['user'],
    permissions: ['read', 'write', 'search', 'command'],
    commands: {
      build: { argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'], timeoutMs: 5000, backgroundTimeoutMs: 120000 },
      verify: { argv: [process.execPath, '-e', 'if (require("node:fs").readFileSync("existing.txt", "utf8") !== "verified\\n") process.exit(1)'], timeoutMs: 5000 },
    } })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = configureWindows(native, storage)
  engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'] },
    { retryDelayMs: 10, scanIntervalMs: 20 }, sessions, [environment])
  engine.effects.start()
  const receipt = await engine.submit({ commandId: 'rollover-job', eventId: 'rollover-job-message',
    text: 'Start a long build then hand off.', environmentId: 'project' })
  await until(async () => {
    const current = await engine.conversation(receipt.ticketId)
    return current.assignmentHistory.length === 2 && current.jobs[0]?.state === 'cancelled'
  }, 'the rollover to cancel the previous generation job')
  const conversation = await engine.conversation(receipt.ticketId)
  assert.equal(conversation.assignmentHistory.length, 2)
  assert.equal(conversation.jobs.length, 1)
  assert.equal(conversation.jobs[0].state, 'cancelled')
  assert.equal(conversation.jobs[0].cancelReason, 'assignment-ended')
  assert.equal(conversation.jobs[0].assignmentId, conversation.assignmentHistory[0].id)
  assert.equal(conversation.handoff.reason, 'CONTEXT_WINDOW')
})
