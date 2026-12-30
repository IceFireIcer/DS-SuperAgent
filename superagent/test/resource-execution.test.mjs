import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { ExecutionPauses } from '../dist/execution-pauses.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

const home = { instanceId: 'personal' }
const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }
const aliasPath = process.platform === 'win32' ? '.\\SHARED.txt' : './shared.txt'

async function until(check, label) {
  const deadline = Date.now() + 20_000
  do {
    const result = await check()
    if (result) return result
    await sleep(20)
  } while (Date.now() < deadline)
  assert.fail('Timed out waiting for ' + label)
}

async function fixture(t, { main = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'superagent-resource-coordination-'))
  const root = join(directory, 'project')
  const notes = join(root, 'notes')
  const other = join(directory, 'independent')
  await mkdir(notes, { recursive: true })
  await mkdir(other)
  const file = join(notes, 'shared.txt')
  const release = Promise.withResolvers()
  const observed = []
  const outcomes = new Map()
  const environments = []
  let storage, native, sessions, engine
  async function close() {
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
    await storage.close()
  }
  t.after(async () => {
    release.resolve()
    if (engine) await close()
    for (const environment of environments) await environment.close()
    await rm(directory, { recursive: true, force: true })
  })
  for (const [id, cwd] of [['original', root], ['alias', notes], ['independent', other], ['command', root]]) {
    const commands = id === 'command' ? { hold: { argv: [process.execPath, '-e',
      "require('node:fs').writeFileSync('started', 'yes'); setInterval(() => {}, 1000)"], timeoutMs: 5000, backgroundTimeoutMs: 120000 } } : {}
    environments.push(await LocalEnvironment.open({ id, root: cwd, ...home, allowedActorIds: ['alice'],
      permissions: id === 'command' ? ['read', 'write', 'command'] : ['read', 'write'], commands }))
  }
  async function* respond(options) {
    const text = lastUserText(options)
    const step = completedToolCount(options)
    if (options.model === 'main') {
      if (step || text.startsWith('[Work update]')) yield* textResponse('Recorded.')
      else yield* toolResponse('delegate_work', { goal: text, constraints: 'Use the selected directory.',
        acceptanceCriteria: 'Read the requested file and report its contents.' })
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    const task = text.match(/\b(first|second|reader|parallel|background|queued) task\b/u)?.[1]
    if (!task) { yield* textResponse('Finished.'); return }
    if (task === 'background') {
      if (!step) yield* toolResponse('start_command', { name: 'hold' })
      else yield* textResponse('Started the command.')
      return
    }
    const path = task === 'first' ? 'notes/shared.txt' : task === 'parallel' ? 'shared.txt' : aliasPath
    if (!step && task !== 'reader') {
      yield* toolResponse('write_file', { path, text: task }, 'write-' + task)
      return
    }
    if (step === 1 && task !== 'reader') {
      outcomes.set(task, options.messages.findLast(message => message.role === 'tool')?.content)
      if (task === 'queued') { yield* textResponse('Write attempted.'); return }
      if (task !== 'parallel') observed.push(await readFile(file, 'utf8'))
      if (task === 'first') await release.promise
    }
    const readStep = task === 'reader' ? 0 : 1
    if (step === readStep) yield* toolResponse('read_file', { path }, 'read-' + task)
    else if (step === readStep + 1) yield* toolResponse('report_ready', { result: task + ' done', evidence: 'Read the file.',
      ...(task === 'reader' ? {} : { artifacts: path }) }, 'ready-' + task)
    else yield* textResponse('Recorded.')
  }
  async function boot() {
    storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
    native = await nativeContext(join(directory, 'sessions'), respond)
    sessions = new NativeSessions(native, { ...(main ? { main: { provider: 'mock', model: 'main' } } : {}),
      router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
    engine = new Engine(storage, home.instanceId, source, { scanIntervalMs: 20, retryDelayMs: 20, operationTimeoutMs: 50000 },
      sessions, environments, { maxSlots: 4 })
    if (main) await engine.openMain(home)
    engine.effects.start()
  }
  await boot()
  async function submit(task, environmentId = 'alias') {
    const text = task + ' task'
    if (!main) return (await engine.submit({ commandId: task, eventId: task, text, environmentId })).ticketId
    const { conversationId } = await engine.createMainConversation(home)
    const address = { ...home, conversationId }
    await engine.openMain(address)
    await engine.sendMainMessage({ ...address, commandId: task, text, environmentId })
    return until(async () => (await engine.getMainConversation(address)).works[0]?.receipt?.ticketId, task + ' Ticket')
  }
  const waiting = ticketId => until(async () => (await engine.conversation(ticketId)).resources?.find(row => row.state === 'waiting'), 'queued writer')
  const ready = ticketId => until(async () => (await engine.conversation(ticketId)).reports[0], 'verified report')
  async function background() {
    const ticketId = await submit('background', 'command')
    await until(async () => (await engine.conversation(ticketId)).reason === 'worker-background', 'background range')
    await until(async () => (await readFile(join(root, 'started'), 'utf8').catch(() => '')) === 'yes', 'command start')
    const [job] = await engine.listJobs(ticketId)
    return { ticketId, jobId: job.id }
  }
  return { get engine() { return engine }, get storage() { return storage }, submit, release, observed, file, other, outcomes,
    waiting, ready, background, async restart() { await close(); engine = undefined; await boot() } }
}

test('two Main conversations serialize real alias writes through verification while reads and another checkout finish', { timeout: 90000 }, async t => {
  const f = await fixture(t, { main: true })
  const first = await f.submit('first', 'original')
  await until(() => f.observed.length === 1, 'first write')
  const second = await f.submit('second')
  const queued = await f.waiting(second)
  assert.equal(queued.blockingTicketId, first)
  assert.match(queued.nextStep, /baseline/u)
  assert.equal((await f.engine.conversation(first)).resources[0].state, 'writing')
  const reader = await f.submit('reader')
  const parallel = await f.submit('parallel', 'independent')
  assert.equal((await f.ready(reader)).toolFacts[0].output.text, 'first')
  await f.ready(parallel)
  assert.equal(await readFile(join(f.other, 'shared.txt'), 'utf8'), 'parallel')
  assert.deepEqual(f.observed, ['first'])
  f.release.resolve()
  assert.equal((await f.ready(first)).toolFacts[1].output.text, 'first')
  assert.equal((await f.ready(second)).toolFacts[1].output.text, 'second')
  assert.equal(await readFile(f.file, 'utf8'), 'second')
  assert.deepEqual(f.observed, ['first', 'second'])
  await until(async () => !(await f.engine.conversation(second)).resources, 'released write')
})

test('a background command reserves the directory until its actual range is confirmed stopped', { timeout: 60000 }, async t => {
  const f = await fixture(t)
  const job = await f.background()
  const waiter = await f.submit('queued')
  assert.equal((await f.waiting(waiter)).blockingTicketId, job.ticketId)
  assert.equal((await f.engine.conversation(job.ticketId)).resources[0].jobId, job.jobId)
  await assert.rejects(readFile(f.file), { code: 'ENOENT' })
  await f.engine.cancelJob({ ...job, commandId: 'end-build', reason: 'Confirmed cancellation.' })
  assert.equal((await f.engine.getJob(job.ticketId, job.jobId)).state, 'cancelled')
  await until(() => f.outcomes.has('queued'), 'write after cancellation')
  assert.equal(await readFile(f.file, 'utf8'), 'queued')
})

for (const change of ['baseline', 'permission', 'pause', 'stop']) {
  test('a queued writer rechecks ' + change + ' before admission', { timeout: 60000 }, async t => {
    const f = await fixture(t)
    const first = await f.submit('first', 'original')
    await until(() => f.observed.length === 1, 'first write')
    const ticketId = await f.submit('queued')
    await f.waiting(ticketId)
    if (change === 'baseline') await writeFile(f.file, 'external update')
    if (change === 'permission') f.engine.unregisterExecutionEnvironment('alias')
    if (change === 'pause') await new ExecutionPauses(f.storage, home.instanceId).dispatch('execution-pause-set', {
      ...home, commandId: 'pause', scope: 'work', targetId: ticketId, paused: true, expectedRevision: 0,
    })
    if (change === 'stop') await f.engine.stopTicket({ ticketId, commandId: 'cancel-wait', reason: 'Withdraw the queued edit.' })
    f.release.resolve()
    await f.ready(first)
    await until(async () => !(await f.engine.conversation(ticketId)).resources, 'withdrawn write')
    if (change === 'stop') await until(async () => (await f.engine.conversation(ticketId)).stop?.cancellationConfirmedAt, 'stop confirmation')
    else await until(() => f.outcomes.has('queued'), 'denied write')
    assert.equal(await readFile(f.file, 'utf8'), change === 'baseline' ? 'external update' : 'first')
  })
}

test('SQLite restart retains an unconfirmed job against a new Ticket through its directory alias', { timeout: 60000 }, async t => {
  const f = await fixture(t)
  const job = await f.background()
  await f.restart()
  await until(async () => (await f.engine.conversation(job.ticketId)).resources?.[0].state === 'unknown', 'unconfirmed range')
  const ticketId = await f.submit('queued')
  const waiting = await f.waiting(ticketId)
  assert.equal(waiting.blockingTicketId, job.ticketId)
  assert.match(waiting.nextStep, /stopped/u)
  await f.engine.stopTicket({ ticketId, commandId: 'withdraw', reason: 'Withdraw the queued edit.' })
  await until(async () => !(await f.engine.conversation(ticketId)).resources, 'removed waiter')
  assert.equal((await f.engine.conversation(job.ticketId)).resources[0].state, 'unknown')
  await assert.rejects(readFile(f.file), { code: 'ENOENT' })
})
