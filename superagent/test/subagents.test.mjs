import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as core from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

async function until(check, label, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`)
    await sleep(20)
  }
}

function promptOf(options) {
  const user = options.messages.filter(message => message.role === 'user').at(-1)
  return user.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

function toolCount(options) {
  const user = options.messages.filter(message => message.role === 'user').at(-1)
  return options.messages.slice(options.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
}

/**
 * The scripted responder serves the Router, the Worker and any child Agent from one place, so a test can assert
 * exactly which tools each Agent was given and what each one wrote.
 */
function scripted(plan) {
  return function* (options) {
    if (options.model === 'router') { yield* routerResponse(options); return }
    const text = promptOf(options)
    const script = plan(text, options)
    if (script === undefined) { yield* textResponse('No plan for this prompt.'); return }
    const steps = Array.isArray(script) ? script : script.steps
    const done = toolCount(options)
    const next = steps[done]
    if (!next) { yield* textResponse(Array.isArray(script) ? 'Turn complete.' : script.text); return }
    yield* toolResponse(next[0], next[1], `call-${done}`)
  }
}

async function fixture(t, { commands, plan, respond, source = {}, jobs = {}, subagents = {}, extraEnvironments = [], environmentByThread = {} }) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'ds-superagent-subagents-')))
  const root = join(directory, 'work')
  await mkdir(root)
  const environments = []
  let native, storage, sessions, engine
  const closeAll = async () => { for (const environment of environments) await environment?.close() }
  t.after(async () => {
    await engine?.shutdown()
    await engine?.effects.stop(); await sessions?.close(); await native?.fiber.dispose(); await storage?.close(); await closeAll()
    await rm(directory, { recursive: true, force: true })
  })
  environments.push(await core.LocalEnvironment.open({ id: 'project', instanceId: 'private', root, allowedActorIds: ['user'],
    permissions: ['read', 'write', 'search', 'command'], commands }))
  for (const spec of extraEnvironments) {
    const extraRoot = join(directory, spec.directory)
    await mkdir(extraRoot)
    environments.push(await core.LocalEnvironment.open({ id: spec.id, instanceId: 'private', root: extraRoot, allowedActorIds: ['user'],
      permissions: ['read', 'write', 'search', 'command'], commands }))
  }
  native = await nativeContext(join(directory, 'sessions'), respond ?? scripted(plan))
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  sessions = new core.NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  engine = new core.Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'user', allowedActorIds: ['user'], ...source },
    { retryDelayMs: 10, scanIntervalMs: 20 }, sessions, environments, {}, jobs, subagents)
  engine.effects.start()
  const accept = async (threadId, objectId, text) => {
    const received = await engine.receiveSource({ commandId: `receive-${objectId}`, threadId, objectId, type: 'created', version: '1', text })
    return (await engine.acceptSource({ commandId: `accept-${objectId}`, threadId, objectId, expectedEventId: received.eventId,
      environmentId: environmentByThread[threadId] ?? 'project' })).ticketId
  }
  return { engine, accept, root, directory, storage, sessions, native }
}

const verifyCommand = { verify: { argv: [process.execPath, '-e', "console.log('ok')"], timeoutMs: 2000 } }

test('a child turn that ends in error is recorded as failed, not as a successful subtask', { timeout: 60000 }, async t => {
  const { engine, accept } = await fixture(t, {
    commands: {},
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    plan: (text, options) => {
      if (options.sessionId.startsWith('subagent-')) throw new Error('Deliberate child model failure.')
      if (text.includes('Delegate a failing subtask.')) return [['delegate_subagent', { task: 'Inspect the project.' }]]
      return []
    },
  })
  const ticketId = await accept('room', 'child-error-1', 'Delegate a failing subtask.')
  await until(async () => (await engine.listSubagents(ticketId)).some(child => child.settled), 'the child outcome')
  const [child] = await engine.listSubagents(ticketId)
  assert.equal(child.state, 'failed')
  assert.equal(child.succeeded, false)
  assert.deepEqual((await engine.conversation(ticketId)).reports, [])
})

test('a Worker and its child keep the role snapshot captured when the parent request starts', { timeout: 60000 }, async t => {
  let releaseParent, parentEntered
  const parentGate = new Promise(resolve => { releaseParent = resolve })
  const parentStarted = new Promise(resolve => { parentEntered = resolve })
  let releaseChild, childEntered
  const childGate = new Promise(resolve => { releaseChild = resolve })
  const childStarted = new Promise(resolve => { childEntered = resolve })
  t.after(() => { releaseParent(); releaseChild() })
  const parentModels = []
  const childModels = []
  const { engine, accept } = await fixture(t, {
    commands: {},
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    respond: async function* (options) {
      if (options.model === 'router') { yield* routerResponse(options); return }
      const text = promptOf(options)
      if (options.sessionId.startsWith('subagent-')) {
        childModels.push(options.model)
        childEntered()
        await childGate
        yield* textResponse('Child used its captured route.')
        return
      }
      parentModels.push(options.model)
      if (toolCount(options) === 0 && text.includes('Capture the child route.')) {
        parentEntered()
        await parentGate
        yield* toolResponse('delegate_subagent', { task: 'Inspect with the captured child route.' })
      } else if (text.startsWith('Subagent ')) {
        yield* textResponse('The child result returned.')
      } else yield* textResponse('Delegated.')
    },
  })
  const initial = await engine.getRoleConfig()
  await engine.updateRoleConfig({ commandId: 'capture-worker-v2', expectedRevision: initial.revision,
    roles: { ...initial.roles, worker: { ...initial.roles.worker, model: { provider: 'mock', model: 'worker-captured' } } } })
  const ticketId = await accept('room', 'capture-child-route', 'Capture the child route.')
  await parentStarted
  const newer = await engine.getRoleConfig()
  await engine.updateRoleConfig({ commandId: 'replace-worker-v3', expectedRevision: newer.revision,
    roles: { ...newer.roles, worker: { ...newer.roles.worker, model: { provider: 'mock', model: 'worker-next' } } } })
  releaseParent()
  await childStarted
  assert.deepEqual(parentModels.slice(0, 2), ['worker-captured', 'worker-captured'])
  assert.deepEqual(childModels, ['worker-captured'])
  await until(async () => (await engine.conversation(ticketId)).reason === 'worker-background', 'the captured Worker request to settle')
  const conversation = await engine.conversation(ticketId)
  assert.equal(conversation.assignments[0].configurationRevision, 2)
  const uses = await engine.getRoleConfigUses(conversation.assignments[0].sessionId)
  assert.equal(uses.some(use => use.role === 'worker' && use.revision === 2 && use.worker.model === 'worker-captured'), true)
  const [subagent] = await engine.listSubagents(ticketId)
  assert.equal(subagent.configurationRevision, 2)
  const childUses = await engine.getRoleConfigUses(subagent.sessionId)
  assert.equal(childUses.some(use => use.role === 'worker' && use.revision === 2 && use.worker.model === 'worker-captured'), true)
  releaseChild()
  await sleep(100)
})

test('cancelling a child by command records cancelled and does not wake the Worker', { timeout: 60000 }, async t => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const turns = []
  const { engine, accept } = await fixture(t, {
    commands: {},
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    respond: async function* (options) {
      if (options.model === 'router') { yield* routerResponse(options); return }
      const text = promptOf(options)
      if (options.sessionId.startsWith('subagent-')) {
        entered()
        await Promise.race([gate, new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('child cancelled')), { once: true }))])
        yield* textResponse('Child finished late.')
        return
      }
      turns.push(text)
      if (text.includes('Delegate a long subtask.')) yield* (toolCount(options) ? textResponse('Delegated.') : toolResponse('delegate_subagent', { task: 'Inspect the project.' }))
      else yield* textResponse('Turn complete.')
    },
  })
  try {
    const ticketId = await accept('room', 'child-cancel-1', 'Delegate a long subtask.')
    await started
    await until(async () => (await engine.conversation(ticketId)).reason === 'worker-background', 'the running child')
    const [child] = await engine.listSubagents(ticketId)
    await engine.cancelSubagent({ commandId: 'cancel-child', ticketId, subagentId: child.id, reason: 'No longer needed.' })
    await until(async () => (await engine.getSubagent(ticketId, child.id)).state === 'cancelled', 'the cancelled child')
    const cancelled = await engine.getSubagent(ticketId, child.id)
    assert.equal(cancelled.succeeded, false)
    assert.equal(cancelled.cancelReason, 'human')
    await sleep(300)
    assert.equal(turns.filter(text => text.startsWith('Subagent ')).length, 0, 'a cancelled child did not wake a Worker turn')
  } finally { release() }
})

test('a child that aborts its own turn records the Session outcome without waking the Worker', { timeout: 60000 }, async t => {
  const turns = []
  const { engine, accept, native } = await fixture(t, {
    commands: {},
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    respond: async function* (options) {
      if (options.model === 'router') { yield* routerResponse(options); return }
      const text = promptOf(options)
      if (options.sessionId.startsWith('subagent-')) {
        native.agents.get(options.sessionId)?.cancel({ kind: 'user' })
        yield* textResponse('Child stopped.')
        return
      }
      turns.push(text)
      if (text.includes('Delegate a self-cancelling subtask.')) yield* (toolCount(options) ? textResponse('Delegated.') : toolResponse('delegate_subagent', { task: 'Inspect the project.' }))
      else yield* textResponse('Turn complete.')
    },
  })
  const ticketId = await accept('room', 'child-self-cancel-1', 'Delegate a self-cancelling subtask.')
  await until(async () => (await engine.listSubagents(ticketId)).some(child => child.settled), 'the child outcome')
  const [child] = await engine.listSubagents(ticketId)
  assert.equal(child.state, 'cancelled')
  assert.equal(child.succeeded, false)
  assert.equal(child.cancelReason, 'human')
  await sleep(300)
  assert.equal(turns.filter(text => text.startsWith('Subagent ')).length, 0, 'a cancelled child did not wake a Worker turn')
})

test('a delegated child inherits the parent Working directory and tools, and its result returns to that Worker', { timeout: 60000 }, async t => {
  const turns = []
  const childTools = []
  const { engine, accept, root } = await fixture(t, {
    commands: verifyCommand,
    source: { allowedThreadIds: ['room', 'other'], versionOrder: 'sequence' },
    plan: (text, options) => {
      if (options.sessionId.startsWith('subagent-')) {
        childTools.push(options.tools.map(tool => tool.name).sort())
        turns.push(['child', text])
        return { steps: [['write_file', { path: 'child.txt', text: 'from the child\n' }], ['read_file', { path: 'child.txt' }]], text: 'Wrote child.txt from the child.' }
      }
      if (text.startsWith('Run the parent task.')) {
        turns.push(['parent', text])
        return { steps: [['delegate_subagent', { task: 'Write child.txt with the child text.' }]], text: 'Delegated the subtask.' }
      }
      if (text.startsWith('Subagent ')) turns.push(['parent-event', text])
      return [['write_file', { path: 'parent.txt', text: 'from the parent\n' }], ['run_command', { name: 'verify' }],
        ['report_ready', { result: 'Both files exist.', evidence: 'Read the subtask result and verified parent.txt.', artifacts: 'parent.txt' }]]
    },
  })
  const ticketId = await accept('room', 'room-1', 'Run the parent task.')
  await until(async () => (await engine.listSubagents(ticketId)).length === 1, 'the subtask start fact')
  const [subtask] = await engine.listSubagents(ticketId)
  // The child acts under the Ticket's own Mandate, never a new or wider one.
  const ticket = await engine.getTicket(ticketId)
  assert.equal(subtask.mandateId, ticket.mandate.id)
  assert.equal(subtask.generation, (await engine.conversation(ticketId)).assignments[0].generation, 'the child records the delegating generation')
  assert.equal(subtask.state !== 'cancelled', true)
  // The child ran in the same bound directory and wrote a real file there.
  await until(async () => (await engine.getSubagent(ticketId, subtask.id)).state === 'completed', 'the subtask result')
  const completed = await engine.getSubagent(ticketId, subtask.id)
  assert.equal(completed.succeeded, true)
  assert.match(completed.result.text, /child/u)
  assert.equal(await readFile(join(root, 'child.txt'), 'utf8'), 'from the child\n')
  // The child's whole tool list is a subset of the parent's work tools: no Router, delivery or delegation tools.
  assert.equal(childTools.length >= 1, true, JSON.stringify(childTools))
  for (const tools of childTools) {
    assert.equal(tools.includes('report_ready'), false, JSON.stringify(tools))
    assert.equal(tools.includes('ask_human'), false, JSON.stringify(tools))
    assert.equal(tools.includes('delegate_subagent'), false, JSON.stringify(tools))
    assert.equal(tools.includes('start_command'), false, JSON.stringify(tools))
    assert.equal(tools.includes('cancel_job'), false, JSON.stringify(tools))
    assert.equal(tools.includes('deliver_result'), false, JSON.stringify(tools))
    assert.equal(tools.includes('assign_worker'), false, JSON.stringify(tools))
    assert.equal(tools.includes('write_file'), true, JSON.stringify(tools))
  }
  // The completion arrives at the parent Worker as evidence, and never as a ready report by itself.
  await until(async () => turns.some(([kind]) => kind === 'parent-event'), 'the subtask completion event')
  const event = turns.find(([kind]) => kind === 'parent-event')[1]
  assert.match(event, new RegExp(subtask.id, 'u'))
  assert.match(event, new RegExp(subtask.generation, 'u'), 'the completion names the delegating generation')
  await until(async () => (await engine.conversation(ticketId)).status === 'ready', 'the parent result')
  const conversation = await engine.conversation(ticketId)
  assert.equal(await readFile(join(root, 'parent.txt'), 'utf8'), 'from the parent\n')
  assert.equal(conversation.subagents[0].state, 'completed')
})

test('two Workers with their own child Agents never share a directory or a tool scope', { timeout: 60000 }, async t => {
  const seen = []
  const { engine, accept, directory, storage, native } = await fixture(t, {
    commands: verifyCommand,
    source: { allowedThreadIds: ['room', 'lab'], versionOrder: 'sequence' },
    extraEnvironments: [{ id: 'lab-project', directory: 'lab-work' }],
    environmentByThread: { lab: 'lab-project' },
    plan: (text, options) => {
      const isChild = options.sessionId.startsWith('subagent-')
      if (isChild) {
        if (!seen.some(([, , sessionId]) => sessionId === options.sessionId)) {
          seen.push(['child', text, options.sessionId, options.tools.map(tool => tool.name).sort()])
        }
        return { steps: [['write_file', { path: `${options.sessionId}.txt`, text }]], text: `Wrote ${options.sessionId}.txt.` }
      }
      if (text.includes('Room task.')) return { steps: [['delegate_subagent', { task: 'write room-child' }]], text: 'Delegated room.' }
      if (text.includes('Lab task.')) return { steps: [['delegate_subagent', { task: 'write lab-child' }]], text: 'Delegated lab.' }
      if (text.startsWith('Subagent ')) return []
      return [['write_file', { path: 'done.txt', text: 'done\n' }], ['run_command', { name: 'verify' }],
        ['report_ready', { result: 'Done.', evidence: 'Wrote and verified done.txt.', artifacts: 'done.txt' }]]
    },
  })
  const room = await accept('room', 'room-1', 'Room task.')
  const lab = await accept('lab', 'lab-1', 'Lab task.')
  await until(async () => (await engine.listSubagents(room)).length === 1 && (await engine.listSubagents(lab)).length === 1, 'both subtask start facts')
  await until(async () => seen.filter(([kind]) => kind === 'child').length >= 2, 'both children to run')
  await until(async () => (await engine.listSubagents(room)).every(subagent => subagent.settled)
    && (await engine.listSubagents(lab)).every(subagent => subagent.settled), 'both children to finish')
  const [roomChild] = await engine.listSubagents(room)
  const [labChild] = await engine.listSubagents(lab)
  // Each Ticket sees exactly one subtask, owned by its own Assignment and Session — never the other's.
  assert.equal((await engine.listSubagents(room)).length, 1)
  assert.equal((await engine.listSubagents(lab)).length, 1)
  assert.notEqual(roomChild.assignmentId, labChild.assignmentId)
  await engine.effects.drain()
  const restarted = new core.Subagents(native, storage, 'private', 'replacement')
  for (const [child, folder] of [[roomChild, 'work'], [labChild, 'lab-work']]) {
    const writer = await native.sessionPersistence.open(child.sessionId, 'write')
    try {
      const { events } = await writer.read()
      const input = events.findIndex(event => event.type === 'user/message' && event.data.source.kind === 'user')
      const start = events.findIndex(event => event.type === 'turn/start')
      assert.ok(start >= 0 && input > start)
      assert.equal(writer.header.parentSession, child.parentSessionId)
      assert.equal(writer.header.delegationDepth, 1)
      assert.equal(writer.header.cwd, join(directory, folder))
      assert.equal(child.cwd, writer.header.cwd)
      assert.equal(child.usage.calls, events.filter(event => event.type === 'assistant/message').length)
      await storage.transaction('private', async tx => {
        const key = JSON.stringify(['subagent', child.ticketId]) + ':' + child.id
        const row = await tx.get('subagent', key)
        assert.equal(events[input].data.id, row.messageId)
        const pending = { ...row, state: 'unknown', phase: 'cleanup' }
        delete pending.finishedAt
        delete pending.cleanupConfirmedAt
        delete pending.result
        await tx.replace('subagent', key, pending)
      })
      assert.equal((await restarted.view(child.ticketId, child.id)).settled, false)
    } finally { await writer.close() }
    const recovered = await restarted.view(child.ticketId, child.id)
    assert.equal(recovered.state, 'completed')
    assert.deepEqual(recovered.result, child.result)
    assert.ok(recovered.cleanupConfirmedAt >= child.startedAt)
  }
  await assert.rejects(engine.getSubagent(room, labChild.id), { code: 'NOT_FOUND' })
  await assert.rejects(engine.getSubagent(lab, roomChild.id), { code: 'NOT_FOUND' })
  // Each child wrote only into its own parent's bound directory, and the two directories never share files.
  const sessionIds = seen.map(([, , sessionId]) => sessionId)
  assert.equal(new Set(sessionIds).size, sessionIds.length, 'every child had its own Session')
  const roomSession = seen.find(([, text]) => text === 'write room-child')[2]
  const labSession = seen.find(([, text]) => text === 'write lab-child')[2]
  const roomTools = seen.find(([, text]) => text === 'write room-child')[3]
  const labTools = seen.find(([, text]) => text === 'write lab-child')[3]
  for (const tools of [roomTools, labTools]) assert.equal(tools.includes('deliver_result'), false, JSON.stringify(tools))
  assert.equal((await readFile(join(directory, 'work', `${roomSession}.txt`), 'utf8')).startsWith('write '), true)
  assert.equal((await readFile(join(directory, 'lab-work', `${labSession}.txt`), 'utf8')).startsWith('write '), true)
  await assert.rejects(readFile(join(directory, 'work', `${labSession}.txt`)), { code: 'ENOENT' })
  await assert.rejects(readFile(join(directory, 'lab-work', `${roomSession}.txt`)), { code: 'ENOENT' })
  await assert.rejects(readFile(join(directory, 'child.txt')), { code: 'ENOENT' }, 'no child wrote outside its own named file')
})

test('a child Agent keeps running past the parent turn, holds the slot, and a stop disposes it without waking work', { timeout: 60000 }, async t => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  let childCancelled = false
  const { engine, accept, root } = await fixture(t, {
    commands: verifyCommand,
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    respond: async function* (options) {
      if (options.model === 'router') { yield* routerResponse(options); return }
      const text = promptOf(options)
      if (options.sessionId.startsWith('subagent-')) {
        entered()
        await Promise.race([
          gate,
          new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => { childCancelled = true; reject(new Error('child cancelled')) }, { once: true })),
        ])
        yield* textResponse('Child finished late.')
        return
      }
      if (text.startsWith('Run a long subtask.')) yield* (toolCount(options) ? textResponse('Delegated.') : toolResponse('delegate_subagent', { task: 'long child' }))
      else yield* textResponse('Turn complete.')
    },
  })
  const ticketId = await accept('room', 'room-1', 'Run a long subtask.')
  await started
  await until(async () => (await engine.conversation(ticketId)).reason === 'worker-background', 'the turn to end with a running subagent')
  // The running child keeps the Ticket's slot and keeps it out of the idle state.
  assert.deepEqual((await engine.listSlots()).holding.map(slot => slot.ticketId), [ticketId])
  assert.deepEqual((await engine.listSubagents(ticketId)).map(subagent => subagent.state), ['running'])
  const [subtask] = await engine.listSubagents(ticketId)
  // A human stop cancels the child by ownership and never lets its late result wake the Ticket.
  const stopped = await engine.stopTicket({ commandId: 'stop-child', ticketId, reason: 'The subtask is no longer needed.' })
  assert.equal(stopped.status, 'stopped')
  await until(async () => childCancelled, 'the child Agent to be cancelled')
  const afterStop = await engine.getSubagent(ticketId, subtask.id)
  assert.equal(afterStop.state, 'cancelled')
  assert.equal(afterStop.cancelReason, 'stop')
  assert.equal((await engine.listSlots()).holding.length, 0)
  release()
  await sleep(400)
  const afterResume = await engine.getSubagent(ticketId, subtask.id)
  assert.equal(afterResume.state, 'cancelled')
  assert.deepEqual((await engine.conversation(ticketId)).reports, [])
  assert.equal((await engine.conversation(ticketId)).status, 'stopped')
  void root
})

test('a subagent budget refuses an over-budget start before any child Agent exists', { timeout: 60000 }, async t => {
  const { engine, accept } = await fixture(t, {
    commands: verifyCommand,
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    subagents: { maxPerTicket: 1 },
    plan: (text, options) => {
      if (options.sessionId.startsWith('subagent-')) return { steps: [], text: 'Child finished.' }
      if (text.startsWith('Delegate twice.')) return { steps: [['delegate_subagent', { task: 'first child' }], ['delegate_subagent', { task: 'second child' }]], text: 'Done delegating.' }
      return []
    },
  })
  const ticketId = await accept('room', 'room-1', 'Delegate twice.')
  // The second delegation exceeds the declared budget and is refused before any child Agent exists.
  await until(async () => (await engine.listSubagents(ticketId)).length >= 1, 'the first subtask start fact')
  await sleep(400)
  assert.equal((await engine.listSubagents(ticketId)).length, 1)
})

test('the declared subagent deadline ends the child and reports a deadline fact, never a success', { timeout: 60000 }, async t => {
  const events = []
  const { engine, accept } = await fixture(t, {
    commands: verifyCommand,
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    subagents: { deadlineMs: 1000 },
    respond: async function* (options) {
      if (options.model === 'router') { yield* routerResponse(options); return }
      const text = promptOf(options)
      if (options.sessionId.startsWith('subagent-')) {
        await Promise.race([
          new Promise(resolve => setTimeout(resolve, 30000)),
          new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('child deadline')), { once: true })),
        ])
        yield* textResponse('Child finished too late.')
        return
      }
      events.push(text)
      if (text.startsWith('Run a long subtask.')) yield* (toolCount(options) ? textResponse('Delegated.') : toolResponse('delegate_subagent', { task: 'long child' }))
      else yield* textResponse('Turn complete.')
    },
  })
  const ticketId = await accept('room', 'room-1', 'Run a long subtask.')
  await until(async () => (await engine.listSubagents(ticketId)).length === 1, 'the subtask start fact')
  const [subtask] = await engine.listSubagents(ticketId)
  await until(async () => (await engine.getSubagent(ticketId, subtask.id)).state === 'cancelled', 'the declared deadline to end the child')
  const expired = await engine.getSubagent(ticketId, subtask.id)
  assert.equal(expired.cancelReason, 'deadline')
  assert.equal(expired.succeeded, false)
  // The deadline wakes the Worker with the fact so it can report or retry, and it is never a ready report itself.
  await until(async () => events.some(text => text.startsWith('Subagent ')), 'the deadline event')
  assert.deepEqual((await engine.conversation(ticketId)).reports, [])
})

test('a late child result after a resume is audit-only and never wakes the new generation', { timeout: 60000 }, async t => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const generations = []
  const { engine, accept, storage } = await fixture(t, {
    commands: verifyCommand,
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    respond: async function* (options) {
      if (options.model === 'router') { yield* routerResponse(options); return }
      const text = promptOf(options)
      if (options.sessionId.startsWith('subagent-')) {
        entered()
        await Promise.race([gate, new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('child cancelled')), { once: true }))])
        yield* textResponse('Child finished after the resume.')
        return
      }
      generations.push([options.sessionId, text])
      if (text.startsWith('Run a long subtask.')) yield* (toolCount(options) ? textResponse('Delegated.') : toolResponse('delegate_subagent', { task: 'long child' }))
      else yield* textResponse('Turn complete.')
    },
  })
  const ticketId = await accept('room', 'room-1', 'Run a long subtask.')
  await started
  await until(async () => (await engine.conversation(ticketId)).reason === 'worker-background', 'the turn to end with a running subagent')
  const [subtask] = await engine.listSubagents(ticketId)
  await engine.stopTicket({ commandId: 'stop-then-resume', ticketId, reason: 'Restart the work.' })
  await engine.resumeTicket({ commandId: 'resume-work', ticketId })
  const resumed = await engine.conversation(ticketId)
  assert.notEqual(resumed.assignments[0].id, subtask.assignmentId)
  await until(async () => (await engine.conversation(ticketId)).reason === 'worker-idle', 'the resumed turn to finish')
  // The old child is disposed at the stop, so its late text cannot wake the replacement Assignment.
  const before = generations.length
  release()
  await sleep(500)
  assert.equal(generations.length, before, 'no new Worker turn was started by the late result')
  const afterResume = await engine.getSubagent(ticketId, subtask.id)
  assert.equal(afterResume.state, 'cancelled')
  assert.deepEqual((await engine.conversation(ticketId)).reports, [])
  void storage
})

test('a stop that cannot confirm the child stays stopping instead of claiming the range is gone', { timeout: 60000 }, async t => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const { engine, accept } = await fixture(t, {
    commands: verifyCommand,
    source: { allowedThreadIds: ['room'], versionOrder: 'sequence' },
    subagents: { cleanupMs: 300 },
    respond: async function* (options) {
      if (options.model === 'router') { yield* routerResponse(options); return }
      const text = promptOf(options)
      if (options.sessionId.startsWith('subagent-')) {
        entered()
        await gate
        yield* textResponse('Child finished eventually.')
        return
      }
      if (text.startsWith('Run a long subtask.')) yield* (toolCount(options) ? textResponse('Delegated.') : toolResponse('delegate_subagent', { task: 'long child' }))
      else yield* textResponse('Turn complete.')
    },
  })
  try {
    const ticketId = await accept('room', 'room-1', 'Run a long subtask.')
    await started
    await until(async () => (await engine.conversation(ticketId)).reason === 'worker-background', 'the turn to end with a running subagent')
    const [subtask] = await engine.listSubagents(ticketId)
    // The child ignores cancellation, so the declared cleanup budget expires without quiescence evidence.
    const stopped = await engine.stopTicket({ commandId: 'stop-unconfirmed', ticketId, reason: 'Stop the work.' })
    assert.equal(stopped.status, 'stopping', JSON.stringify(stopped.stop))
    assert.equal(stopped.stop.cancellationConfirmedAt, undefined)
    const child = await engine.getSubagent(ticketId, subtask.id)
    assert.equal(child.state, 'unknown')
    assert.equal(child.succeeded, false)
    await assert.rejects(engine.resumeTicket({ commandId: 'resume-too-early', ticketId }), { code: 'STOPPING' })
    assert.equal((await engine.conversation(ticketId)).status, 'stopping')
  } finally {
    // Let the unresponsive child finish so its Agent can be disposed at teardown.
    release()
    await sleep(300)
  }
})

test('a cancellation before attach keeps the reservation until the cancellation fact commits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-subagents-stop-claim-'))
  let storage
  t.after(async () => { await storage?.close(); await rm(directory, { recursive: true, force: true }) })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const subagents = new core.Subagents({}, storage, 'private', 'this-runtime')
  const tx = operation => storage.transaction('private', operation)
  await tx(async transaction => {
    await transaction.insert('ticket', 'ticket', { state: 'open', mandateId: 'mandate' })
    await transaction.insert('assignment', 'ticket', { id: 'assignment', generation: 'generation', state: 'running',
      sessionId: 'parent', environment: { id: 'project' } })
  })
  const scope = { parent: { id: 'parent', session: { header: {} } }, cwd: directory, tools: [],
    environmentId: 'project', mandateId: 'mandate', configurationRevision: 2,
    model: { provider: 'mock', model: 'worker' }, async authorize() {} }
  const record = await tx(transaction => subagents.start(transaction, { id: 'child', ticketId: 'ticket',
    assignmentId: 'assignment', generation: 'generation', mandateId: 'mandate', task: 'inspect', scope }))
  await tx(transaction => subagents.requestCancel(transaction, { ticketId: 'ticket', id: record.id, reason: 'stop' }))
  assert.deepEqual(await subagents.stopChildren([record.id]), [record.id])
  subagents.attach(record, scope)
  assert.equal(await tx(transaction => subagents.hasActive(transaction, 'ticket', 'assignment')), true)
  assert.equal((await subagents.view('ticket', record.id)).state, 'cancelling')
  await tx(transaction => subagents.confirmCancelled(transaction, record))
  await subagents.finishStopped([record.id])
  assert.equal((await subagents.view('ticket', record.id)).state, 'cancelled')
  assert.deepEqual(await tx(transaction => subagents.reservations(transaction, 'ticket')), [])
})

test('subagent history returns the actual newest records after the thousandth key', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-subagents-history-'))
  let storage
  t.after(async () => { await storage?.close(); await rm(directory, { recursive: true, force: true }) })
  storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const subagents = new core.Subagents({}, storage, 'private', 'this-runtime')
  const ticketId = 'ticket'
  const prefix = JSON.stringify(['subagent', ticketId])
  await storage.transaction('private', async transaction => {
    for (let index = 0; index <= 1000; index++) {
      const id = `history-${String(index).padStart(4, '0')}`
      await transaction.insert('subagent', `${prefix}:${id}`, { id, ticketId, assignmentId: 'assignment', generation: 'generation',
        mandateId: 'mandate', environmentId: 'project', sessionId: `session-${id}`, task: 'work', state: 'completed',
        startedAt: index, runtimeToken: 'earlier-runtime' })
    }
  })
  const listed = await storage.transaction('private', transaction => subagents.listIn(transaction, ticketId))
  assert.equal(listed.length, 100)
  assert.equal(listed.at(-1).id, 'history-1000')
  assert.equal(listed[0].id, 'history-0901')
})
