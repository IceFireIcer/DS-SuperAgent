import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Exercise the Host and its recovery timer together, including when dist has not been built yet.
const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { Engine } from './engine.ts'
  export { CoreError } from './model.ts'
  export { createRuntimeHealth, healthWorkIn } from './runtime-health.ts'
  export { decideOperationIn, observeOperationIn, readOperationIn, remoteOperationId, operationBlockedIn } from './operation-receipts.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?runtime-health', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Engine, CoreError, createRuntimeHealth, healthWorkIn, decideOperationIn, observeOperationIn,
  readOperationIn, remoteOperationId, operationBlockedIn } = await import(entry).finally(() => loader.deregister())

const request = { instanceId: 'personal', conversationId: 'review' }
const target = { ...request, mainId: 'main-review' }
const actorId = 'owner'
const location = { id: 'lab', kind: 'remote', root: 'D:\\work', deviceId: 'physical-id', deviceIncarnation: 'incarnation-1' }
const remote = { actorId, ownerId: actorId, deviceId: location.deviceId, deviceIncarnation: location.deviceIncarnation }
const link = { workBriefId: 'brief', workItemId: 'check', ticketId: 'ticket' }

function fixture() {
  const { instanceId } = request
  const { ticketId, workItemId } = link
  const assignment = { id: 'assignment', ticketId, sessionId: 'worker', generation: 'g1', state: 'running', environment: location, createdAt: 5 }
  const receipt = { ...link, status: 'accepted' }
  const source = { sourceInstanceId: 'product-desktop', actorId, allowedActorIds: [actorId] }
  const card = { brief: { id: 'brief', workItemId, planned: true, goal: 'Check build' }, status: 'running', receipt,
    control: { ticketId, workItemId, ticketVersion: 2, assignment: { ...assignment, revision: 1 } } }
  const records = {
    'client-journal': { head: { seq: 4 } },
    'main-state': { 'main-conversation:review:main': { ...target, generation: 1, mainSessionId: 'main-session', routerSessionId: 'router' } },
    'main-conversation': { review: { ...target } },
    'work-brief': { brief: { id: 'brief', instanceId, mainId: target.mainId, sourceHandoffId: 'handoff', createdAt: 5 } },
    'work-split': { brief: { workBriefId: 'brief', itemIds: ['check'], sourceEventId: 'origin' } },
    'work-item': { check: { id: 'check', workBriefId: 'brief', sourceEventId: 'origin', position: 0, goal: 'Check build' } },
    'work-receipt': { check: { ...receipt } }, 'work-ticket': { ticket: { ...link } }, 'work-item-ticket': { check: { ...link } },
    'main-source-handoff': { handoff: { ...target, id: 'handoff', sourceInstanceId: 'github-source' } },
    ticket: { ticket: { instanceId, id: ticketId, state: 'open', directionVersion: 2, triggerId: 'source' } },
    trigger: { source: { id: 'source', instanceId, eventId: 'origin',
      source: { kind: 'desktop', sourceInstanceId: source.sourceInstanceId, actorId }, text: 'Check the build' } },
    intent: { ticket: { ticketId, state: 'running', reason: 'worker-running' } },
    assignment: { ticket: assignment },
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(records[kind]?.[id]) },
    async insert(kind, id, value) {
      records[kind] ??= {}
      assert.equal(records[kind][id], undefined, `${kind} already exists`)
      records[kind][id] = structuredClone(value)
    },
    async replace(kind, id, value) {
      if (records[kind]?.[id] === undefined) return false
      records[kind][id] = structuredClone(value)
      return true
    },
    async remove(kind, id) { return records[kind]?.[id] !== undefined && delete records[kind][id] },
    async scan(kind, { after, limit }) {
      const ids = Object.keys(records[kind] ?? {}).sort().filter(id => !after || id > after)
      const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(records[kind][id]) }))
      return { items, cursor: ids.length > limit ? items.at(-1).id : undefined }
    },
    async list(kind, limit) { return (await this.scan(kind, { limit })).items.map(item => item.value) },
  }
  const storage = { transaction: async (id, run) => {
    assert.equal(id, instanceId)
    return run(tx)
  } }
  const environment = { ...location, config: { id: location.id, instanceId, root: location.root, allowedActorIds: [actorId], permissions: ['command'] },
    authorize(identity) { assert.deepEqual(identity, { instanceId, actorId }) }, probe: async () => ({ online: true }) }
  const sessions = { mainRoute: { provider: 'mock', model: 'ready' }, run: () => assert.fail('unexpected model call') }
  const engine = new Engine(storage, instanceId, source, {}, sessions, [environment])
  const jobs = engine.jobs
  const deliveries = []
  const project = () => healthWorkIn(tx, card, jobs, { list: async () => deliveries })
  const start = async (jobId, overrides) => {
    await jobs.beginRemote(tx, { ticketId, assignmentId: assignment.id, generation: assignment.generation, environmentId: location.id,
      command: 'private command', remote, jobId, ...overrides })
    return remoteOperationId(ticketId, jobId)
  }
  const lost = jobId => jobs.failRemoteStart(tx, { ticketId, jobId, reason: 'Lost start response' })
  return { tx, records, card, storage, environment, engine, jobs, deliveries, project, start, lost }
}

function pendingStop(records, id = 'stop') {
  const stop = { id, instanceId: request.instanceId, ticketId: 'ticket', assignmentId: 'assignment', state: 'stopping',
    requestedBy: actorId, requestedAt: Date.now(), reason: 'Stop the build', pendingDeviceConfirmation: true, runtimeToken: 'prior' }
  records['stop-head'] = { '["stop-head","ticket"]': { stopId: id } }
  records['stop-state'] = { ...records['stop-state'], [id]: stop }
  records.ticket.ticket.constraint = { kind: 'stopped', stopId: id }
  records.assignment.ticket.state = 'stopping'
  records.intent.ticket = { ...records.intent.ticket, state: 'pending', reason: 'stopping' }
  return stop
}

const running = { jobId: 'remote', ownerId: actorId, state: 'running', cancelled: false, settled: false, deadlineAt: null }

async function pendingRecovery(otherStarts = []) {
  const state = fixture()
  const operation = await state.start('remote')
  for (const [jobId, options] of otherStarts) await state.start(jobId, options)
  await state.lost('remote')
  const recover = () => state.engine.recoverRuntimeDevices(async () => true)
  const job = () => state.jobs.getRaw(state.tx, 'ticket', 'remote')
  return { ...state, operation, recover, job }
}

function host(context, fixture, overrides = {}) {
  const { storage, engine, environment, project } = fixture
  const devices = new Map([['lab', { environment, label: 'Build machine', pairedAt: 10 }]])
  const model = { model: { provider: 'mock', model: 'ready' } }
  const options = { ...request, actorId, storage, database: 'sqlite', remote: devices, unavailable: new Map(),
    engine: { runtimeHealthTarget: async () => target, getHostLease: async () => ({ epoch: 1, renewedAt: 12 }),
      runtimeHealthRoles: async () => ({ roles: { main: model, router: model } }),
      runtimeWorkPage: async () => ({ position: '4', main: { state: 'ready', updatedAt: 11 }, work: [await project()] }),
      recoverRuntimeDevices: engine.recoverRuntimeDevices.bind(engine) },
    providers: async () => [{ id: 'mock', models: [{ model: 'ready' }] }], channelErrors: {},
    channels: () => ({ github: { id: 'github-source', health: { state: 'polling' } } }), ...overrides }
  let tick
  const timer = context.mock.method(globalThis, 'setInterval', (callback, ms) => {
    assert.equal(ms, 10_000)
    tick = callback
    return { unref() {} }
  })
  const runtime = createRuntimeHealth(options)
  timer.mock.restore()
  context.after(() => runtime.close())
  return { ...runtime, tick, devices, options }
}

test('offline and repeated Host recovery recheck one original range, attach once, and accept one late terminal receipt', async context => {
  const state = fixture()
  const { environment, start, jobs, tx } = state
  const first = await start('done')
  const second = await start('live')
  await state.lost('done')
  await state.lost('live')
  const inspected = [], attached = [], started = []
  const live = Promise.withResolvers()
  const output = { stdout: { text: 'private output', lossy: false }, stderr: { text: '', lossy: false } }
  environment.prepare = async () => ({
    async inspectRange(jobId) {
      inspected.push(jobId)
      return { jobId, ownerId: actorId, deadlineAt: null, state: jobId === 'done' ? 'exited' : 'running', settled: jobId === 'done', exitCode: 0 }
    },
    async attachCommand(jobId) {
      attached.push(jobId)
      return { read: () => output, done: live.promise, terminate() {} }
    },
    startCommand: jobId => started.push(jobId),
  })
  const { tick, read } = host(context, state)
  environment.probe = async () => ({ online: false })
  await tick()
  assert.deepEqual(inspected, [])
  const gate = Promise.withResolvers()
  let probes = 0
  environment.probe = () => { probes++; return gate.promise }
  const recovery = tick()
  assert.equal(tick(), recovery)
  gate.resolve({ online: true })
  await recovery
  await tick()
  assert.deepEqual(inspected, ['done', 'live'])
  assert.deepEqual(attached, inspected)
  assert.deepEqual(started, [])
  assert.equal(probes, 1)
  assert.equal(jobs.hasLiveRange('live'), true)
  const snapshot = await read(request)
  assert.equal(snapshot.work[0].ranges.find(job => job.id === 'live').attached, true)
  const receipt = await readOperationIn(tx, first)
  assert.deepEqual(receipt.externalReceipt, { kind: 'remote', jobId: 'done', outcome: 'exited' })
  await jobs.applyRemoteTerminal(tx, { ticketId: 'ticket', jobId: 'done', state: 'exited', remote })
  assert.deepEqual(await readOperationIn(tx, first), receipt)
  assert.equal(receipt.attempts, 1)
  assert.equal((await readOperationIn(tx, second)).attempts, 1)
  assert.doesNotMatch(JSON.stringify(snapshot), /physical-id|incarnation-1|private output|private command|ownerMainId/u)
  live.resolve({ exitCode: 0, settled: true, cancelled: false, truncated: false })
  await new Promise(resolve => setImmediate(resolve))
  await tick()
  assert.equal((await readOperationIn(tx, second)).state, 'applied')
  assert.equal((await readOperationIn(tx, second)).attempts, 1)
  assert.deepEqual(inspected, ['done', 'live'])
})

test('hold and stop survive reconnect and a late original receipt until an explicit confirmed resume', async context => {
  const state = fixture()
  const { start, tx, records, project, environment } = state
  const operation = await start('remote')
  await state.lost('remote')
  const prior = await readOperationIn(tx, operation)
  let prepares = 0
  environment.prepare = () => { prepares++; throw new Error('unexpected recovery') }
  const { tick } = host(context, state)
  await decideOperationIn(tx, operation, 'hold')
  await tick()
  assert.equal((await project()).ranges[0].decision, 'hold')
  const decision = await decideOperationIn(tx, operation, 'stop')
  await tick()
  assert.equal(prepares, 0)
  const stop = { ...request, id: 'stop', ticketId: 'ticket', state: 'stopped', pendingDeviceConfirmation: true, requestedAt: decision.decidedAt }
  records['stop-head'] = { '["stop-head","ticket"]': { stopId: stop.id } }
  records['stop-state'] = { stop }
  records.ticket.ticket.constraint = { kind: 'stopped', stopId: stop.id }
  await observeOperationIn(tx, prior, { state: 'applied', externalReceipt: { kind: 'remote', jobId: 'remote', outcome: 'exited' } })
  const stopped = await project()
  assert.equal(stopped.stop.pending, true)
  assert.equal(stopped.ranges[0].state, 'exited')
  assert.equal(stopped.ranges[0].decision, 'stop')
  assert.equal(await operationBlockedIn(tx, 'ticket'), true)
  stop.pendingDeviceConfirmation = false
  stop.cancellationConfirmedAt = Date.now()
  assert.equal((await project()).stop.confirmed, true)
  delete records.ticket.ticket.constraint
  stop.resumedAt = Date.now()
  await assert.rejects(project(), { code: 'WORK_VERSION_CHANGED' })
  stop.resumeCommandId = 'resume'
  assert.equal(await operationBlockedIn(tx, 'ticket'), false)
  assert.equal((await project()).ranges[0].decision, undefined)
})

test('health reads the actual board without rewriting an old Main, a missing handle, a slot or an interrupted stop', async () => {
  const { engine, records, start, tx } = fixture()
  await start('remote')
  const [job] = Object.values(records.job)
  Object.assign(job, { state: 'running', runtimeToken: 'earlier-host' })
  records.intent.ticket.reason = 'worker-background'
  records['execution-slot'] = { '["execution-slot","ticket"]': { ticketId: 'ticket', state: 'running' } }
  delete records['main-state']['main-conversation:review:main'].generation
  delete records['main-conversation']
  records['main-health'] = { 'main-conversation:review:main': { lastStatus: 'failed', errorCode: 'MODEL_UNAVAILABLE', updatedAt: 24 } }
  const writes = []
  for (const method of ['insert', 'replace', 'remove']) {
    const write = tx[method].bind(tx)
    tx[method] = (kind, ...args) => {
      if (kind !== 'host-lease') writes.push([method, kind])
      return write(kind, ...args)
    }
  }
  assert.deepEqual(await engine.runtimeHealthTarget(request), { mainId: target.mainId, conversationId: request.conversationId })
  const page = await engine.runtimeWorkPage(target.mainId, request)
  assert.equal(page.position, '4')
  assert.equal(page.main.state, 'degraded')
  assert.equal(page.main.updatedAt, 24)
  assert.equal(page.work.length, 1)
  assert.equal(page.work[0].ranges[0].state, 'running')
  assert.equal(page.work[0].ranges[0].attached, false)
  pendingStop(records)
  const stopped = await engine.runtimeWorkPage(target.mainId, request)
  assert.equal(stopped.work[0].stop.state, 'stopping')
  assert.equal(stopped.work[0].stop.pending, true)
  await assert.rejects(engine.runtimeHealthTarget(request, 'revoked-client'), { code: 'CLIENT_REVOKED' })
  await assert.rejects(engine.runtimeWorkPage('other-main', request), { code: 'NOT_FOUND' })
  records['main-conversation'] = { review: { ...target, mainId: 'other-main' } }
  await assert.rejects(engine.runtimeHealthTarget(request), { code: 'NOT_FOUND' })
  delete records['main-conversation']
  records.trigger.source.source.actorId = 'someone-else'
  await assert.rejects(engine.runtimeWorkPage(target.mainId, request), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.deepEqual(writes, [])
})

test('automatic and explicit recovery share one inspection and return read-only snapshots of unrelated background work', async () => {
  const { engine, environment, lost, recover, job, tx, jobs, operation, records } = await pendingRecovery([
    ['in-flight'], ['previous', { generation: 'g0' }], ['replacement', { remote: { ...remote, deviceIncarnation: 'other-device' } }],
  ])
  await lost('previous')
  await lost('replacement')
  const existing = { ticketId: 'ticket', assignmentId: 'assignment', generation: 'g1', environmentId: 'lab',
    state: 'running', runtimeToken: 'previous-host' }
  records.subagent = { '["subagent","ticket"]:child': { ...existing, id: 'child', task: 'review', startedAt: 10 } }
  records.preview = { '["preview","ticket"]:demo': { ...existing, id: 'demo', jobId: 'demo', createdAt: 12 } }
  const backgroundWrites = []
  for (const method of ['insert', 'replace', 'remove']) {
    const write = tx[method].bind(tx)
    tx[method] = (kind, id, ...args) => {
      if (kind === 'subagent' || kind === 'preview' || kind === 'background' && id.includes('history')) {
        backgroundWrites.push([method, kind, id])
      }
      return write(kind, id, ...args)
    }
  }
  const inspected = [], attached = []
  const gate = Promise.withResolvers()
  const output = { stdout: { text: 'complete', lossy: false }, stderr: { text: '', lossy: false } }
  environment.prepare = async () => ({
    inspectRange(jobId) { inspected.push(jobId); return gate.promise },
    async attachCommand(jobId) { attached.push(jobId); return { jobId, read: () => output } },
  })
  const automatic = recover()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(inspected, ['remote'])
  const manual = engine.execution.reconcileRemoteWork('ticket')
  const repeated = engine.execution.reconcileRemoteWork('ticket')
  await new Promise(resolve => setImmediate(resolve))
  gate.resolve({ ...running, state: 'exited', settled: true, exitCode: 0 })
  const [, first, second] = await Promise.all([automatic, manual, repeated])
  assert.deepEqual(first, second)
  assert.equal(first.jobs.find(item => item.id === 'remote').state, 'exited')
  assert.equal(first.subagents[0].state, 'running')
  assert.equal(first.previews[0].state, 'running')
  await recover()
  assert.deepEqual(backgroundWrites, [])
  assert.deepEqual(inspected, ['remote'])
  assert.deepEqual(attached, ['remote'])
  assert.equal((await job()).output.stdout.text, 'complete')
  assert.equal((await readOperationIn(tx, operation)).attempts, 1)
  assert.equal((await jobs.getRaw(tx, 'ticket', 'in-flight')).state, 'starting')
})

test('a device with an unknown outcome and no recovery details raises one durable question', async () => {
  const { environment, job, records, recover, tx, operation } = await pendingRecovery()
  let inspections = 0, attachments = 0
  environment.prepare = async () => ({
    async inspectRange() { inspections++; return { ...running, state: 'unknown', settled: true } },
    async attachCommand() { attachments++ },
  })
  await recover()
  await recover()
  const unknown = await job()
  assert.equal(unknown.state, 'unknown')
  assert.equal(unknown.remote.recovery.kind, 'unverifiable')
  assert.equal(inspections, 1)
  assert.equal(attachments, 0)
  assert.equal(Object.keys(records.attention).length, 1)
  assert.equal(unknown.remote.recoveryQuestionId, records.ticket.ticket.constraint.attentionId)
  assert.equal((await readOperationIn(tx, operation)).attentionId, unknown.remote.recoveryQuestionId)
})

test('a decision, revoked authority or replacement during inspection fences both successful and failed answers', async () => {
  for (const change of ['hold', 'stop', 'ticket-stop', 'generation', 'device', 'authorization', 'lease', 'receipt']) {
    const { tx, records, operation, job, environment, engine, recover } = await pendingRecovery()
    const before = await job()
    let inspected = 0, attached = 0
    environment.prepare = async () => ({
      async inspectRange() {
        inspected++
        if (change === 'stop' || change === 'hold') await decideOperationIn(tx, operation, change)
        if (change === 'ticket-stop') pendingStop(records)
        if (change === 'device') environment.deviceIncarnation = 'replacement'
        if (change === 'authorization') engine.execution.setAllowedRequesterIds([])
        if (change === 'lease') Object.values(records['host-lease'])[0].releasedAt = Date.now()
        if (change === 'receipt') await observeOperationIn(tx, await readOperationIn(tx, operation), {
          state: 'applied', externalReceipt: { kind: 'remote', jobId: 'remote', outcome: 'exited' } })
        if (change === 'generation') {
          records.assignment.ticket.generation = 'successor'
          throw new CoreError('DEVICE_UNAVAILABLE', 'stale response')
        }
        return running
      },
      async attachCommand() { attached++; throw new Error('unexpected attach') },
    })
    await recover()
    assert.equal(inspected, 1, change)
    assert.equal(attached, 0, change)
    assert.deepEqual(await job(), before, change)
    assert.equal(records.attention, undefined, change)
    assert.equal(records.effect, undefined, change)
    if (change === 'receipt') {
      await recover()
      assert.equal((await job()).state, 'exited')
      assert.equal(inspected, 1)
    }
  }
})

test('a late attach cannot install a handle, cancel it, wake work or rewrite a newer terminal receipt', async () => {
  for (const change of ['hold', 'stop', 'terminal']) {
    const { tx, operation, job, environment, jobs, recover, records } = await pendingRecovery()
    let attached = 0, terminated = 0
    environment.prepare = async () => ({
      inspectRange: async () => ({ ...running, cancelled: true }),
      async attachCommand(jobId) {
        attached++
        if (change === 'terminal') await jobs.applyRemoteTerminal(tx, { ticketId: 'ticket', jobId, state: 'exited', remote, exitCode: 0 })
        else await decideOperationIn(tx, operation, change)
        return { jobId, done: new Promise(() => {}), terminate() { terminated++ } }
      },
    })
    await recover()
    assert.equal(attached, 1)
    assert.equal(terminated, 0)
    assert.equal(jobs.hasLiveRange('remote'), false)
    assert.equal((await job()).state, change === 'terminal' ? 'exited' : 'unknown')
    assert.equal((await readOperationIn(tx, operation)).decision, change === 'terminal' ? undefined : change)
    assert.equal(records.effect, undefined)
  }
})

test('remote stops reject an unverified range and stale answers for a replaced stop, assignment or device', async () => {
  for (const change of ['wrong-id', 'wrong-owner', 'no-owner', 'unverifiable', 'changed-stop', 'changed-stop-quiet', 'generation', 'device']) {
    const { records, engine, environment, job } = await pendingRecovery()
    pendingStop(records)
    let inspections = 0, cancellations = 0
    environment.prepare = async () => ({
      async inspectRange() {
        inspections++
        if (change === 'wrong-id') return { ...running, jobId: 'wrong' }
        if (change === 'wrong-owner') return { ...running, ownerId: 'someone-else' }
        if (change === 'no-owner') return { ...running, ownerId: null, settled: true, state: 'cancelled' }
        if (change === 'unverifiable') return { ...running, recovery: { kind: 'unverifiable', rangeAlive: 'alive' } }
        if (change.startsWith('changed-stop')) pendingStop(records, 'replacement')
        if (change === 'generation') records.assignment.ticket.generation = 'new-generation'
        if (change === 'device') environment.deviceIncarnation = 'replacement'
        return change === 'changed-stop-quiet' ? { ...running, settled: true, state: 'cancelled' } : running
      },
      async cancelRange() { cancellations++ },
    })
    const page = await engine.execution.reconcileRemoteStop('ticket')
    assert.equal(inspections, 1, change)
    assert.equal(cancellations, 0, change)
    assert.equal(page.stop.pendingDeviceConfirmation, true, change)
    assert.equal(page.stop.cancellationConfirmedAt, undefined, change)
    assert.equal((await job()).state, 'unknown', change)
  }
})

test('a device exit committed during stop inspection confirms only the original stop with proof of an empty range', async () => {
  for (const change of ['same', 'replacement', 'unsettled']) {
    const { records, engine, environment, job, tx, jobs, operation } = await pendingRecovery()
    pendingStop(records)
    let cancellations = 0
    environment.prepare = async () => ({
      async inspectRange(jobId) {
        await jobs.applyRemoteTerminal(tx, { ticketId: 'ticket', jobId, state: 'exited', exitCode: 0,
          remote: { ...remote, deviceState: 'exited', rangeSettled: change !== 'unsettled' } })
        if (change === 'replacement') pendingStop(records, 'replacement')
        return running
      },
      async cancelRange() { cancellations++ },
    })
    const page = await engine.execution.reconcileRemoteStop('ticket')
    assert.equal(page.stop.pendingDeviceConfirmation, change !== 'same', change)
    assert.equal(page.stop.cancellationConfirmedAt !== undefined, change === 'same', change)
    assert.equal(cancellations, 0)
    assert.equal((await job()).state, 'exited')
    assert.equal((await readOperationIn(tx, operation)).externalReceipt.outcome, 'exited')
    assert.equal(records.effect, undefined)
  }
})

test('a stop shares a single cancellation and waits for every original range, preserving an earlier exit receipt', async () => {
  const { tx, records, lost, operation, environment, engine, recover, job, jobs } = await pendingRecovery([['other']])
  const original = await readOperationIn(tx, operation)
  await decideOperationIn(tx, operation, 'stop')
  await lost('other')
  pendingStop(records)
  await observeOperationIn(tx, original, { state: 'applied', externalReceipt: { kind: 'remote', jobId: 'remote', outcome: 'exited' } })
  const receipt = await readOperationIn(tx, operation)
  const gate = Promise.withResolvers()
  const inspected = [], cancelled = []
  let quiet = false
  environment.prepare = async () => ({
    async inspectRange(jobId) {
      inspected.push(jobId)
      if (!quiet) await gate.promise
      return quiet ? { ...running, jobId, state: 'unknown', settled: true, recovery: { kind: 'log-only', rangeAlive: 'gone' } }
        : { ...running, jobId }
    },
    async cancelRange(jobId) { cancelled.push(jobId) },
  })
  const first = recover()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(inspected, ['other'])
  const manual = engine.execution.reconcileRemoteStop('ticket')
  gate.resolve()
  await Promise.all([first, manual])
  assert.deepEqual(cancelled, ['other'])
  assert.equal((await job()).state, 'exited')
  assert.equal(records['stop-state'].stop.pendingDeviceConfirmation, true)
  quiet = true
  await recover()
  const confirmed = structuredClone(records['stop-state'].stop)
  assert.equal(confirmed.pendingDeviceConfirmation, false)
  assert.equal(confirmed.state, 'stopped')
  assert.equal(typeof confirmed.cancellationConfirmedAt, 'number')
  const other = await jobs.getRaw(tx, 'ticket', 'other')
  assert.equal(other.state, 'cancelled')
  assert.equal(other.remote.rangeSettled, true)
  await engine.execution.reconcileRemoteStop('ticket')
  await recover()
  assert.deepEqual(records['stop-state'].stop, confirmed)
  assert.deepEqual(await readOperationIn(tx, operation), receipt)
  assert.equal(await operationBlockedIn(tx, 'ticket'), true)
  assert.equal(records.effect, undefined)
  assert.deepEqual(inspected, ['other', 'other'])
  assert.deepEqual(cancelled, ['other'])
})

test('projection reads only the original assignment, report, inspection, source and device without mutating job facts', async () => {
  const { records, project, start, lost, deliveries, card, tx } = fixture()
  await start('old', { generation: 'g0' })
  await start('other', { ticketId: 'other' })
  await start('wrong', { remote: { ...remote, deviceIncarnation: 'replaced' } })
  await start('current')
  await lost('current')
  const raw = Object.values(records.job).find(job => job.id === 'current')
  raw.state = 'running'
  raw.runtimeToken = 'earlier-runtime'
  const before = structuredClone(records)
  const projected = await project()
  assert.deepEqual(records, before)
  assert.deepEqual(projected.ranges.map(range => range.id).sort(), ['current', 'wrong'])
  assert.equal(projected.ranges.find(range => range.id === 'wrong').revision, 0)
  assert.equal(projected.ranges.find(range => range.id === 'current').state, 'unknown')
  assert.equal(projected.sourceId, 'github-source')
  records['main-source-handoff'].handoff.mainId = 'elsewhere'
  const snapshot = { ticketId: 'ticket', directionVersion: 2, assignmentId: 'assignment', generation: 'g1' }
  const last = { ticketId: 'ticket', at: 9, finding: 'loop', snapshot }
  await tx.insert('supervisor-observation', '["supervisor-observation","ticket"]', { ...request, ticketId: 'ticket', last })
  card.status = 'success'
  card.outcome = { ...link, reportId: 'result' }
  records.report = { ticket: { ...snapshot, sessionId: 'worker', id: 'result', kind: 'ready' } }
  const result = { ...request, ...link, purpose: 'result', reportId: 'result', directionVersion: 2, sequence: 2, state: 'unknown' }
  deliveries.push(result, { ...result, state: 'sent', directionVersion: 1 }, { ...result, state: 'sent', reportId: 'old' },
    { ...result, state: 'sent', purpose: 'acknowledgement' }, { ...result, state: 'sent', instanceId: 'other' })
  const current = await project()
  assert.equal(current.sourceId, undefined)
  assert.deepEqual(current.inspection, { finding: 'loop', at: 9 })
  assert.deepEqual(current.delivery, { state: 'unknown', sequence: 2, reportId: 'result' })
  records.report.ticket.sessionId = 'old'
  records['supervisor-observation']['["supervisor-observation","ticket"]'].last.snapshot.generation = 'old'
  assert.equal((await project()).delivery, undefined)
  assert.equal((await project()).inspection, undefined)
  records['work-item-ticket'].check.ticketId = 'other'
  await assert.rejects(project(), { code: 'WORK_VERSION_CHANGED' })
  records['work-item-ticket'].check.ticketId = 'ticket'
  records.assignment.ticket.environment = { ...location, deviceIncarnation: 'other' }
  await assert.rejects(project(), { code: 'WORK_VERSION_CHANGED' })
  records.assignment.ticket.environment = location
  records.assignment.ticket.generation = 'g2'
  await assert.rejects(project(), { code: 'WORK_VERSION_CHANGED' })
})

test('device failures preserve the last confirmation and stay distinct from unavailable models, channels and Host leases', async context => {
  const state = fixture()
  const { read, options } = host(context, state)
  const online = await read(request)
  assert.equal(online.devices[0].state, 'online')
  assert.ok(online.devices[0].confirmedAt > 10)
  assert.equal(online.channels.find(channel => channel.kind === 'github').confirmedAt, undefined)
  assert.equal(online.work[0].channel, 'github')
  assert.deepEqual(online.models.map(model => model.state), ['configured', 'configured', 'unconfigured'])
  state.environment.probe = async () => { throw new CoreError('DEVICE_UNAVAILABLE', 'device lost') }
  options.engine.runtimeWorkPage = async () => ({ position: '5', work: [], main: { state: 'degraded', errorCode: 'MODEL_UNAVAILABLE', updatedAt: 14 } })
  state.records['client-journal'].head.seq = 5
  const lost = await read(request)
  assert.equal(lost.devices[0].state, 'offline')
  assert.equal(lost.devices[0].confirmedAt, online.devices[0].confirmedAt)
  assert.equal(lost.models[0].state, 'unavailable')
  assert.equal(lost.models[0].confirmedAt, 14)
  state.environment.probe = async () => { throw new Error('unsupported') }
  options.providers = async () => { throw new Error('catalog unavailable') }
  const unobservable = await read(request)
  assert.equal(unobservable.devices[0].state, 'unobservable')
  assert.equal(unobservable.models[1].state, 'unobservable')
  await assert.rejects(read({ ...request, instanceId: 'unrelated' }), { code: 'INSTANCE_NOT_AUTHORIZED' })
  state.records['client-journal'].head.seq++
  await assert.rejects(read(request), { code: 'WORK_VERSION_CHANGED' })
  let epoch = 1
  options.engine.getHostLease = async () => ({ epoch: epoch++ })
  await assert.rejects(read(request), { code: 'HOST_LEASED' })
})

test('late probes cannot confirm a replacement device or a revoked conversation and shutdown releases pending probes', async context => {
  const state = fixture()
  const { read, devices, options, close } = host(context, state)
  const wait = Promise.withResolvers(), started = Promise.withResolvers()
  state.environment.probe = () => { started.resolve(); return wait.promise }
  const reading = read(request)
  await started.promise
  devices.set('lab', { label: 'Replacement', pairedAt: 20,
    environment: { ...state.environment, deviceIncarnation: 'replacement', probe: async () => ({ online: false }) } })
  wait.resolve({ online: true })
  const page = await reading
  assert.deepEqual(page.devices, [])
  assert.equal(page.work[0].deviceChanged, true)
  assert.equal((await read(request)).devices[0].confirmedAt, 20)
  let checks = 0
  options.engine.runtimeHealthTarget = async () => ++checks === 1 ? target : { ...target, mainId: 'another' }
  await assert.rejects(read(request), { code: 'SOURCE_NOT_AUTHORIZED' })
  options.engine.runtimeHealthTarget = async () => target
  const blocked = Promise.withResolvers()
  devices.get('lab').environment.probe = () => { blocked.resolve(); return new Promise(() => {}) }
  const closing = read(request)
  await blocked.promise
  await Promise.all([close(), assert.rejects(closing, { code: 'RUNTIME_CLOSED' })])
})
