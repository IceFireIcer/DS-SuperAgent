import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ WriteResources, writeIntent, writeTarget }, { CoreError }, { Engine }, { NativeSessions }, { mountSessionPersistence }] =
  await reviewSources('resource-coordination', 'model', 'engine', 'native-sessions', 'session-persistence')
const root = fileURLToPath(new URL('../', import.meta.url))
const local = { id: 'project', kind: 'local', root }
const remote = { id: 'paired', kind: 'remote', root: 'D:\\Work', deviceId: 'device' }
const trigger = { source: { sourceInstanceId: 'desktop', kind: 'desktop', actorId: 'owner' } }

// Keep the same transaction ordering and rollback boundary as the Instance store, without creating a database file.
function memoryStorage() {
  let rows = new Map()
  let tail = Promise.resolve()
  return {
    transaction(instanceId, operation) {
      const result = tail.then(async () => {
        const draft = structuredClone(rows)
        const records = kind => {
          if (!draft.has(kind)) draft.set(kind, new Map())
          return draft.get(kind)
        }
        const value = await operation({ instanceId,
          async get(kind, id) { return structuredClone(records(kind).get(id)) },
          async insert(kind, id, item) {
            assert.ok(!records(kind).has(id))
            records(kind).set(id, structuredClone(item))
          },
          async replace(kind, id, item) {
            if (!records(kind).has(id)) return false
            records(kind).set(id, structuredClone(item))
            return true
          },
          async remove(kind, id) { return records(kind).delete(id) },
          async list(kind, limit) { return (await this.scan(kind, { limit })).items.map(entry => entry.value) },
          async scan(kind, { after, limit }) {
            const ids = [...records(kind).keys()].sort().filter(id => after === undefined || id > after)
            const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(records(kind).get(id)) }))
            return { items, cursor: ids.length > limit ? items.at(-1).id : undefined }
          },
        })
        rows = draft
        return value
      })
      tail = result.catch(() => {})
      return result
    },
  }
}

function fixture(t) {
  const storage = memoryStorage()
  const tx = fn => storage.transaction('personal', fn)
  const start = runtimeToken => {
    const jobs = { runtimeToken, getRaw: (transaction, ticket, id) => transaction.get('job', ticket + '/' + id),
      hasLiveRange: id => id === 'preview' }
    const manager = new WriteResources(storage, 'personal', 'desktop', runtimeToken, jobs)
    t.after(() => manager.close())
    return manager
  }
  const manager = start('host-a')
  const view = (ticket, source = trigger, host = manager) => tx(transaction => host.viewIn(transaction, ticket, source))
  async function waiting(ticket, host = manager) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const entry = (await view(ticket, trigger, host)).find(row => row.state === 'waiting')
      if (entry) return entry
      await sleep(10)
    }
    assert.fail('Expected a queued writer for ' + ticket)
  }
  return { start, manager, tx, view, waiting }
}

function request(ticketId, path, environment = local) {
  return { assignment: { ticketId, id: ticketId + '-assignment', generation: 'one', environment }, turnId: ticketId,
    intent: writeIntent('write_file', { path }), signal: AbortSignal.timeout(5000), async validate() {}, async recheck() {} }
}

test('file writers keep their output through verification and queue by physical target across directory aliases', async t => {
  const { manager, tx, view, waiting } = fixture(t)
  const alias = { ...local, id: 'alias', root: join(root, 'src') }
  const path = process.platform === 'win32' ? '.\\MODEL.TS' : './model.ts'
  await tx(async transaction => {
    await transaction.insert('ticket', 'first', { triggerId: 'original' })
    await transaction.insert('trigger', 'original', trigger)
  })
  const order = []
  await manager.run(request('first', 'src/model.ts'), async () => order.push('first'))
  const second = manager.run(request('second', path, alias), async () => order.push('second'))
  assert.equal((await waiting('second')).blockingTicketId, 'first')
  const hidden = await view('second', { ...trigger, workspace: { projectId: 'other' } })
  assert.equal(hidden[0].blockingTicketId, undefined)
  assert.ok(!JSON.stringify(hidden).includes('model.ts'))
  const third = manager.run(request('third', 'src/./model.ts'), async () => order.push('third'))
  await waiting('third')
  await manager.run(request('other', 'src/model.ts.new'), async () => order.push('other'))
  assert.deepEqual(order, ['first', 'other'])
  await manager.finishTurn('first')
  await second
  assert.deepEqual(order, ['first', 'other', 'second'])
  await manager.finishTurn('second')
  await third
  assert.deepEqual(order, ['first', 'other', 'second', 'third'])
})

test('read-only tools bypass writers and unscoped commands cover the checkout, including sibling working directories', async t => {
  for (const name of ['read_file', 'glob', 'grep', 'read_asset', 'list_skills', 'run_office']) {
    assert.equal(writeIntent(name, { operation: 'docx-read' }), undefined)
  }
  for (const name of ['run_shell', 'start_shell', 'start_terminal']) {
    assert.deepEqual(writeIntent(name, { name: 'verify' }), { operation: 'command', path: '.' })
  }
  for (const name of ['run_command', 'start_command']) {
    assert.deepEqual(writeIntent(name, { name: 'verify' }), { operation: 'command', path: '.', configured: true })
  }
  assert.deepEqual(writeIntent('run_office', { operation: 'docx-edit', output: 'draft.docx' }), { operation: 'write', path: 'draft.docx' })
  assert.deepEqual(writeIntent('stage_attachment', { path: 'file.docx' }), { operation: 'write', path: 'file.docx' })
  const { manager, waiting } = fixture(t)
  const hold = Promise.withResolvers()
  const started = Promise.withResolvers()
  const command = manager.run({ ...request('command', '.', { ...local, root: join(root, 'src') }), intent: writeIntent('run_command', {}) }, async () => {
    started.resolve()
    await hold.promise
  })
  await started.promise
  const write = manager.run(request('writer', 'test/result.txt'), async () => true)
  await waiting('writer')
  assert.equal(await manager.run(request('other', 'test/result.txt', remote), async () => true), true)
  hold.resolve()
  await command
  assert.equal(await write, true)
})

test('device roots use device path rules and separate checkouts, then coordinate writes to the common target', async t => {
  const { manager, waiting } = fixture(t)
  const other = { ...remote, root: 'D:\\Work-next' }
  await manager.run(request('first', 'output.txt', remote), async () => true)
  await manager.run(request('other', 'output.txt', other), async () => true)
  const controller = new AbortController()
  const blocked = manager.run({ ...request('other', '.\\OUTPUT.txt', { ...remote, id: 'alias' }), signal: controller.signal }, assert.fail)
  await waiting('other')
  controller.abort()
  await assert.rejects(blocked, { name: 'AbortError' })
  await assert.rejects(writeTarget(local, { operation: 'write', path: '../denied.txt' }), { code: 'PATH_DENIED' })
})

test('cancelled waiters leave the next writer eligible only after its baseline and authorization are checked again', async t => {
  const { manager, view, waiting } = fixture(t)
  await manager.run(request('owner', 'a'), async () => true)
  const controller = new AbortController()
  const cancelled = manager.run({ ...request('cancel', 'a'), signal: controller.signal }, assert.fail)
  await waiting('cancel')
  const calls = []
  let permitted = true
  const denied = manager.run({ ...request('next', 'a'),
    async recheck() { calls.push('recheck'); permitted = false },
    async validate(tx, waited) {
      calls.push(waited ? 'resume' : 'initial')
      if (!permitted) throw new CoreError('EXECUTION_PAUSED', 'Paused.')
    },
  }, assert.fail)
  await waiting('next')
  controller.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.deepEqual(await view('cancel'), [])
  assert.deepEqual(calls, ['initial'])
  await manager.finishTurn('owner')
  await assert.rejects(denied, { code: 'EXECUTION_PAUSED' })
  assert.ok(calls.includes('recheck'))
  assert.equal(calls.at(-1), 'resume')
  assert.deepEqual(await view('next'), [])
})

test('a restart and a successor generation cannot consume an unconfirmed foreground write', async t => {
  const { manager, start, view, waiting } = fixture(t)
  const started = Promise.withResolvers()
  const quiet = Promise.withResolvers()
  const original = manager.run(request('ticket', 'note.txt'), async () => {
    started.resolve()
    await quiet.promise
  })
  await started.promise
  const next = start('host-b')
  await next.recover()
  const successor = request('ticket', 'note.txt')
  successor.assignment.generation = 'two'
  successor.turnId = 'successor'
  const write = next.run(successor, async () => 'done')
  assert.match((await waiting('ticket', next)).nextStep, /stopped/u)
  assert.equal((await view('ticket', trigger, next))[0].state, 'unknown')
  quiet.resolve()
  await original
  await manager.finishTurn('ticket')
  assert.equal(await write, 'done')
  assert.equal((await view('ticket', trigger, next))[0].generation, 'two')
})

test('a Worker can run configured checks alongside its own live preview without releasing the checkout', async t => {
  const { manager, tx, view, waiting } = fixture(t)
  const command = tool => ({ ...request('ticket', '.'), intent: writeIntent(tool, { name: 'verify' }) })
  const job = { id: 'preview', ticketId: 'ticket', state: 'running', runtimeToken: 'host-a', background: true, environmentKind: 'local',
    assignmentId: 'ticket-assignment', generation: 'one' }
  async function start(tool, id) {
    await manager.run(command(tool), () => tx(async transaction => {
      await manager.bindJobIn(transaction, id)
      await transaction.insert('job', 'ticket/' + id, { ...job, id })
    }))
  }
  await start('start_command', 'preview')
  const verify = command('run_command')
  assert.equal(await manager.run(verify, async () => 'verified'), 'verified')
  for (const blocked of [request('ticket', 'review.txt'), command('run_shell'), { ...verify, turnId: 'next' }]) {
    await assert.rejects(manager.run(blocked, assert.fail), { code: 'RESOURCE_CONFLICT' })
  }
  for (const state of ['starting', 'cancelling', 'unknown']) {
    await tx(transaction => transaction.replace('job', 'ticket/preview', { ...job, state }))
    await assert.rejects(manager.run(verify, assert.fail), { code: 'RESOURCE_CONFLICT' })
  }
  await tx(transaction => transaction.replace('job', 'ticket/preview', job))
  await manager.finishTurn('ticket')
  const other = manager.run(request('other', 'review.txt'), async () => 'edited')
  await waiting('other')
  assert.equal((await view('other'))[0].state, 'waiting')
  await tx(transaction => transaction.replace('job', 'ticket/preview', { ...job, state: 'cancelled' }))
  assert.equal(await other, 'edited')
  await manager.finishTurn('other')
  await start('start_command', 'missing-handle')
  await assert.rejects(manager.run(verify, assert.fail), { code: 'RESOURCE_CONFLICT' })
})

test('a job survives its turn and Host, and only confirmed range termination releases the next writer', async t => {
  const { manager, start, tx, waiting, view } = fixture(t)
  const command = { ...request('ticket', '.'), intent: writeIntent('start_shell', {}) }
  await manager.run(command, async () => tx(async transaction => {
    await manager.bindJobIn(transaction, 'process')
    await transaction.insert('job', 'ticket/process', { state: 'running', runtimeToken: 'host-a' })
  }))
  await manager.finishTurn('ticket')
  const next = start('host-b')
  await next.recover()
  const write = next.run(request('other', 'file.txt'), async () => 'done')
  assert.match((await waiting('other', next)).nextStep, /stopped/u)
  assert.equal((await view('ticket', trigger, next))[0].state, 'unknown')
  for (const state of ['cancelling', 'unknown']) {
    await tx(transaction => transaction.replace('job', 'ticket/process', { state, runtimeToken: 'host-a' }))
    await sleep(120)
    assert.equal((await view('other', trigger, next))[0].state, 'waiting')
  }
  assert.equal((await view('ticket', trigger, next))[0].state, 'unknown')
  await tx(transaction => transaction.replace('job', 'ticket/process', {
    state: 'running', runtimeToken: 'host-b', assignmentId: 'adopted', generation: 'two',
  }))
  const [adopted] = await view('ticket', trigger, next)
  assert.equal(adopted.state, 'writing')
  assert.equal(adopted.assignmentId, 'adopted')
  assert.equal(adopted.generation, 'two')
  assert.equal((await view('other', trigger, next))[0].state, 'waiting')
  await tx(transaction => transaction.replace('job', 'ticket/process', { state: 'cancelled' }))
  assert.equal(await write, 'done')
  assert.deepEqual(await view('ticket', trigger, next), [])
})

test('an uncertain command blocks the write even after turn cleanup and a restart', async t => {
  const { manager, start, waiting } = fixture(t)
  await assert.rejects(manager.run({ ...request('first', '.'), intent: writeIntent('run_shell', {}) }, async () => {
    throw new CoreError('COMMAND_UNKNOWN', 'The range is unconfirmed.')
  }), { code: 'COMMAND_UNKNOWN' })
  await manager.finishTurn('first')
  const next = start('host-b')
  await next.recover()
  const blocked = next.run(request('second', 'other.txt'), assert.fail)
  assert.match((await waiting('second', next)).nextStep, /stopped/u)
  next.close()
  await assert.rejects(blocked, { name: 'AbortError' })
})

test('a queued writer needs the exact delegated child cleanup even after a Host restart', async t => {
  const { manager, start, tx, view, waiting } = fixture(t)
  const owner = { ...request('first', 'src/model.ts'), subagentId: 'child' }
  const child = { id: 'child', ticketId: 'first', assignmentId: owner.assignment.id, generation: owner.assignment.generation,
    sessionId: 'child-session', environmentId: local.id, state: 'running', phase: 'running', startedAt: 10 }
  const childKey = JSON.stringify(['subagent', child.ticketId]) + ':' + child.id
  await tx(transaction => transaction.insert('subagent', childKey, child))
  await manager.run(owner, async () => 'written')
  await manager.finishTurn(owner.turnId)
  const next = start('host-b')
  await next.recover()
  const changes = []
  const write = next.run({ ...request('second', 'src/model.ts'),
    async recheck() { changes.push('baseline') },
    async validate(_tx, waited) { if (waited) changes.push('authorized') },
  }, async () => changes.push('second'))
  await waiting('second', next)
  await next.run(request('independent', 'test/other.mjs'), async () => changes.push('independent'))
  const settled = { ...child, phase: 'settled', state: 'completed', cleanupConfirmedAt: 20, finishedAt: 20 }
  const update = value => tx(transaction => transaction.replace('subagent', childKey, value))
  for (const fields of [{ state: 'unknown' }, { assignmentId: 'another' }, { generation: 'later' }, { sessionId: 'another' },
    { environmentId: 'other' }, { phase: 'cleanup' }, { cleanupConfirmedAt: undefined }, { cleanupConfirmedAt: 5 }]) {
    await update({ ...settled, ...fields })
    assert.equal((await view('first', trigger, next))[0]?.state, 'unknown')
  }
  assert.deepEqual(changes, ['independent'])
  await update(settled)
  await write
  assert.deepEqual(changes, ['independent', 'authorized', 'baseline', 'authorized', 'second'])
  assert.deepEqual(await view('first', trigger, next), [])
})

test('independent outputs can both upgrade to serial checkout verification', async t => {
  const { manager, waiting } = fixture(t)
  for (const name of ['alpha', 'beta']) await manager.run(request(name, name), async () => true)
  const order = []
  async function verify(name) {
    await manager.run({ ...request(name, '.'), intent: writeIntent('run_shell', {}) }, async () => {
      order.push(name)
      await sleep(30)
      order.push(name + ' done')
    })
    await manager.finishTurn(name)
  }
  const first = verify('alpha')
  await waiting('alpha')
  await Promise.all([first, verify('beta')])
  assert.deepEqual(order, ['alpha', 'alpha done', 'beta', 'beta done'])
})

test('a third writer cannot complete a circular wait or take another writer’s output', async t => {
  const { manager, waiting } = fixture(t)
  for (const name of ['a', 'b', 'c']) await manager.run(request(name, name), async () => true)
  const first = manager.run(request('a', 'b'), async () => 'first')
  await waiting('a')
  const second = manager.run(request('b', 'c'), async () => 'second')
  await waiting('b')
  await assert.rejects(manager.run(request('c', 'a'), assert.fail), { code: 'RESOURCE_CONFLICT' })
  await manager.finishTurn('c')
  assert.equal(await second, 'second')
  await manager.finishTurn('b')
  assert.equal(await first, 'first')
})

test('Main dispatch reaches the Worker write queue, lets a reader through and cancels only the waiting edit', { timeout: 20000 }, async t => {
  const home = { instanceId: 'personal' }
  const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }
  const release = Promise.withResolvers()
  const invoked = []
  const native = await nativeContext(undefined, async function* (options) {
    const text = lastUserText(options)
    const step = completedToolCount(options)
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (options.model === 'main') {
      if (step || text.startsWith('[Work update]')) yield* textResponse('Recorded.')
      else yield* toolResponse('delegate_work', { goal: text, constraints: 'Use the selected directory.', acceptanceCriteria: 'Read the file.' })
      return
    }
    const task = ['first', 'second', 'reader'].find(name => text.includes(name + ' task'))
    if (step || !task) {
      if (task === 'first') await release.promise
      yield* textResponse('Recorded.')
      return
    }
    const path = task === 'first' ? 'test/queued.txt' : './queued.txt'
    if (task === 'reader') yield* toolResponse('read_file', { path })
    else yield* toolResponse('write_file', { path, text: task })
  }, { persistence: { name: 'resource-session-memory', apply: ctx => mountSessionPersistence(ctx, memoryStorage(), 'resource-session') } })
  const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const environments = ['original', 'alias'].map(id => ({
    kind: 'local', config: { id, ...home, root: id === 'original' ? root : join(root, 'test'),
      allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} },
    authorize() {},
    async probe() { return { online: true, root: this.config.root, version: '1', fingerprint: id, capabilities: ['read', 'write'] } },
    async prepare() {
      return { cwd: this.config.root, sanitize: text => text, async invoke(name, args) {
        invoked.push([name, args.text ?? args.path])
        return { text: 'first' }
      } }
    },
  }))
  const engine = new Engine(memoryStorage(), home.instanceId, source, { scanIntervalMs: 20, retryDelayMs: 20 }, sessions, environments, { maxSlots: 3 })
  t.after(async () => {
    release.resolve()
    await engine.shutdown()
    await engine.effects.stop()
    await sessions.close()
    await native.fiber.dispose()
  })
  async function until(check, label) {
    for (let attempt = 0; attempt < 250; attempt++) {
      const value = await check()
      if (value) return value
      await sleep(20)
    }
    assert.fail(label + ' ' + JSON.stringify(invoked))
  }
  await engine.openMain(home)
  engine.effects.start()
  async function submit(task) {
    const { conversationId } = await engine.createMainConversation(home)
    const address = { ...home, conversationId }
    await engine.openMain(address)
    await engine.sendMainMessage({ ...address, commandId: task, text: task + ' task', environmentId: task === 'first' ? 'original' : 'alias' })
    return until(async () => (await engine.getMainConversation(address)).works[0]?.receipt?.ticketId, task + ' Ticket')
  }
  const first = await submit('first')
  await until(() => invoked.length === 1, 'first write')
  const second = await submit('second')
  const wait = await until(async () => (await engine.conversation(second)).resources?.find(row => row.state === 'waiting'), 'queued edit')
  assert.equal(wait.blockingTicketId, first)
  await submit('reader')
  await until(() => invoked.length === 2, 'concurrent read')
  await engine.stopTicket({ ticketId: second, commandId: 'withdraw', reason: 'Cancel this edit.' })
  await until(async () => !(await engine.conversation(second)).resources, 'removed waiter')
  assert.equal((await engine.conversation(first)).resources[0].state, 'writing')
  release.resolve()
  await until(async () => !(await engine.conversation(first)).resources, 'released writer')
  assert.deepEqual(invoked, [['write_file', 'first'], ['read_file', './queued.txt']])
})
