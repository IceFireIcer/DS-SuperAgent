import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { Engine } from './engine.ts'
  export { LocalEnvironment } from './local-environment.ts'
  export { OperationPolicy } from './operation-policy.ts'
  export { dispatchWorkControl, workControlFields } from './work-control.ts'
  export { ExecutionPauses } from './execution-pauses.ts'
  export { decideOperationIn, observeOperationIn, readOperationIn, remoteOperationId, operationBlockedIn } from './operation-receipts.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?work-control', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Engine, LocalEnvironment, OperationPolicy, dispatchWorkControl, workControlFields, ExecutionPauses, decideOperationIn, observeOperationIn,
  readOperationIn, remoteOperationId, operationBlockedIn } = await import(entry).finally(() => loader.deregister())

const instanceId = 'personal'
const actorId = 'owner'
const link = { workBriefId: 'brief', workItemId: 'check', ticketId: 'ticket' }
const target = { instanceId, conversationId: 'main', mainId: 'main-review', ...link }
const source = { sourceInstanceId: 'product-desktop', actorId, allowedActorIds: [actorId] }
const location = { id: 'lab', kind: 'remote', root: 'D:\\work', deviceId: 'physical-id', deviceIncarnation: 'incarnation-1' }
const command = (view, action, commandId = action) => ({ ...target, commandId, action, expectedRevision: view.revision,
  expectedTicketVersion: view.ticketVersion, expectedGeneration: view.generation })

function fixture() {
  const { ticketId } = link
  const records = {
    'main-state': { main: { ...target, generation: 1, mainSessionId: 'user-session', routerSessionId: 'router' } },
    'main-conversation': { main: { instanceId, conversationId: 'main', mainId: target.mainId } },
    'work-brief': { brief: { id: 'brief', instanceId, mainId: target.mainId, goal: 'Review', workspace: { instanceId, projectId: 'project-a' } } },
    'work-split': { brief: { workBriefId: 'brief', itemIds: ['check'], sourceEventId: 'origin' } },
    'work-item': { check: { id: 'check', workBriefId: 'brief', sourceEventId: 'origin', goal: 'Check build' } },
    'work-receipt': { check: { ...link, status: 'accepted' } },
    'work-ticket': { ticket: { ...link } }, 'work-item-ticket': { check: { ...link } },
    ticket: { ticket: { id: ticketId, instanceId, triggerId: 'source', directionVersion: 2, state: 'open' } },
    trigger: { source: { id: 'source', instanceId, eventId: 'origin', source: { kind: 'desktop', sourceInstanceId: source.sourceInstanceId, actorId }, text: 'Review' } },
    intent: { ticket: { instanceId, ticketId, state: 'running', reason: 'worker-idle' } },
    assignment: { ticket: { id: 'assignment', ticketId, sessionId: 'worker', generation: 'g1', state: 'running', createdAt: 5, environment: location } },
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(records[kind]?.[id]) },
    async insert(kind, id, value) {
      records[kind] ??= {}
      assert.equal(records[kind][id], undefined, `Duplicate ${kind}`)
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
    async list(kind, limit) { return (await this.scan(kind, { limit })).items.map(row => row.value) },
  }
  // Serialize contenders under one Instance lock and roll the receipt back with a rejected execution.
  let tail = Promise.resolve()
  const storage = { transaction(id, run) {
    assert.equal(id, instanceId)
    const result = tail.then(async () => {
      const before = structuredClone(records)
      try { return await run(tx) } catch (error) {
        for (const key of Object.keys(records)) delete records[key]
        Object.assign(records, before)
        throw error
      }
    })
    tail = result.catch(() => {})
    return result
  } }
  const environment = { ...location, config: { id: location.id, instanceId, root: location.root, allowedActorIds: [actorId], permissions: ['command'] },
    authorize(identity) { assert.deepEqual(identity, { instanceId, actorId }) }, probe: async () => ({ online: true }),
    prepare: async () => { throw new Error('Device offline') } }
  const sessions = { mainRoute: { provider: 'mock', model: 'ready' }, run: () => assert.fail('Unexpected model call') }
  const restart = () => new Engine(storage, instanceId, source, {}, sessions, [environment])
  const engine = restart()
  const options = { instanceId, actorId, storage, remote: false, canCommand: true, execution: engine.execution,
    bindingIn: transaction => transaction.get('main-state', 'main'), canRead: trigger => trigger.source.sourceInstanceId === source.sourceInstanceId }
  const read = (input = {}) => dispatchWorkControl('work-control-read', { ...target, ...input }, options)
  const write = input => dispatchWorkControl('work-control-command', input, options)
  return { storage, records, tx, engine, restart, options, read, write }
}

async function uncertainJob({ engine, tx }) {
  const { ticketId } = target
  const jobId = 'remote'
  const remote = { actorId, ownerId: actorId, deviceId: location.deviceId, deviceIncarnation: location.deviceIncarnation,
    deviceState: 'unknown', rangeSettled: false }
  await engine.jobs.beginRemote(tx, { ticketId, assignmentId: 'assignment', generation: 'g1', environmentId: location.id,
    command: 'private command', remote, jobId })
  await engine.jobs.failRemoteStart(tx, { ticketId, jobId, reason: 'Lost start response' })
  const operation = remoteOperationId(ticketId, jobId)
  return { jobId, operation, original: await readOperationIn(tx, operation) }
}

test('only an authorized Main and both accepted work indexes can address an exact Ticket', async () => {
  const { read, write, records, options } = fixture()
  const view = await read()
  assert.deepEqual(view.permissions, { stop: true, retry: true, resume: false, reconcile: false })
  assert.deepEqual(workControlFields['work-control-read'], [...Object.keys(target), 'pendingCommandId'])
  assert.deepEqual(workControlFields['work-control-command'], Object.keys(command(view, 'stop')))
  await assert.rejects(read({ command: 'force' }), { code: 'INVALID_INPUT' })
  await assert.rejects(write({ ...command(view, 'stop'), actorId }), { code: 'INVALID_INPUT' })
  for (const field of Object.keys(target)) await assert.rejects(read({ [field]: 'foreign' }), { code: 'NOT_FOUND' })
  options.canCommand = false
  assert.ok(Object.values((await read()).permissions).every(value => value === false))
  await assert.rejects(write(command(view, 'stop')), { code: 'SOURCE_NOT_AUTHORIZED' })
  records['work-item-ticket'].check.ticketId = 'sibling'
  await assert.rejects(read(), { code: 'NOT_FOUND' })
  records['work-item-ticket'].check.ticketId = 'ticket'
  records['work-ticket'].ticket.workItemId = 'sibling'
  await assert.rejects(read(), { code: 'NOT_FOUND' })
  records['work-ticket'].ticket.workItemId = 'check'
  records.trigger.source.eventId = 'unrelated'
  await assert.rejects(read(), { code: 'NOT_FOUND' })
  records.trigger.source.eventId = 'origin'
  records['work-brief'].brief.authorization = { actorId, sourceInstanceId: 'different' }
  await assert.rejects(read(), { code: 'NOT_FOUND' })
  delete records['work-brief'].brief.authorization
  records.trigger.source.source.actorId = 'stranger'
  await assert.rejects(read(), { code: 'NOT_FOUND' })
})

test('old single-item briefs without split indexes still expose controls only for their own receipt', async () => {
  const { read, records } = fixture()
  delete records['work-split']
  delete records['work-item-ticket']
  records['work-ticket'].ticket = { workBriefId: 'brief' }
  records['work-receipt'].brief = { workBriefId: 'brief', ticketId: 'ticket', status: 'accepted' }
  assert.equal((await read({ workItemId: 'brief' })).permissions.stop, true)
  await assert.rejects(read(), { code: 'NOT_FOUND' })
})

test('pause, handoff and external uncertainty block retry, while a stop remains available', async () => {
  const { records, storage, read, write } = fixture()
  const initial = await read()
  const pauses = new ExecutionPauses(storage, instanceId)
  const set = paused => pauses.dispatch('execution-pause-set', { instanceId, scope: 'work', targetId: 'check', paused,
    expectedRevision: paused ? 0 : 1, commandId: `pause-${paused}` })
  await set(true)
  const paused = await read()
  assert.equal(paused.status, 'paused')
  assert.equal(paused.permissions.retry, false)
  assert.equal(paused.permissions.stop, true)
  assert.notEqual(paused.revision, initial.revision)
  await set(false)
  await assert.rejects(write(command(initial, 'retry')), { code: 'WORK_VERSION_STALE' })
  records['handoff-state'] = { '["handoff-state","ticket"]': { id: 'moving', ticketId: 'ticket', state: 'switching' } }
  assert.equal((await read()).permissions.retry, false)
  delete records['handoff-state']
  records['browser-operation'] = { other: { id: 'foreign', ticketId: 'elsewhere', state: 'unknown' } }
  assert.equal((await read()).permissions.retry, true)
  records['browser-operation'].mine = { id: 'private-id', ticketId: 'ticket', state: 'unknown' }
  const unknown = await read()
  assert.equal(unknown.status, 'unverified')
  assert.equal(unknown.permissions.stop, true)
  assert.equal(unknown.permissions.retry, false)
  assert.deepEqual(unknown.inFlight, [{ kind: 'browser', id: 'private-id', state: 'unknown' }])
})

test('a revoked command grant, changed direction or failed execution cannot commit a receipt', async () => {
  const { records, storage, read, write, options } = fixture()
  const clientId = 'reader'
  records.client = { reader: { id: clientId, grants: [{ instanceId, capabilities: ['read', 'command'] }] } }
  records['browser-operation'] = { item: { ticketId: 'ticket', id: 'hidden', state: 'pending' } }
  options.clientId = clientId
  options.remote = true
  options.execution = { stopTicket: (input, guard) => storage.transaction(instanceId, async tx => {
    await guard(tx)
    throw new Error('Rejected by execution')
  }) }
  const view = await read()
  assert.deepEqual(view.inFlight, [{ kind: 'browser', state: 'pending' }])
  const stop = command(view, 'stop')
  records.client.reader.grants[0].capabilities = ['read']
  assert.ok(Object.values((await read()).permissions).every(value => value === false))
  await assert.rejects(write(stop), { code: 'INSTANCE_NOT_AUTHORIZED' })
  records.client.reader.grants[0].capabilities.push('command')
  records.ticket.ticket.directionVersion++
  await assert.rejects(write(stop), { code: 'WORK_VERSION_STALE' })
  const latest = await read()
  await assert.rejects(write(command(latest, 'stop')), /Rejected by execution/u)
  assert.equal((await read({ pendingCommandId: 'stop' })).appliedCommandId, undefined)
  records.client.reader.revokedAt = Date.now()
  await assert.rejects(read(), { code: 'CLIENT_REVOKED' })
})

test('project, background and all pauses retain independent revisions, scope and local receipts', async () => {
  const { records, storage, read, options } = fixture()
  records['workspace-registry'] = { 'project-a': { id: 'project-a', name: 'Review', environmentIds: ['lab'] } }
  records['product-schedule'] = { nightly: { ruleId: 'nightly', title: 'Check build', status: 'active', target: { kind: 'work', ...link } } }
  const pauses = new ExecutionPauses(storage, instanceId)
  const set = (scope, paused, commandId, expectedRevision = 0) => pauses.dispatch('execution-pause-set', { instanceId,
    scope, ...(scope === 'project' ? { targetId: 'project-a' } : {}), paused, commandId, expectedRevision })
  const before = await read()
  await set('background', true, 'night')
  assert.equal((await read()).revision, before.revision)
  const automation = await pauses.list()
  assert.equal(automation.work[0].scheduledPause, true)
  assert.deepEqual(automation.work[0].pausedBy, [])
  assert.deepEqual(automation.schedules[0].pausedBy.map(layer => layer.scope), ['background'])
  const project = await set('project', true, 'project')
  await assert.rejects(set('project', true, 'loser'), { code: 'CONFIG_REVISION_CONFLICT' })
  assert.deepEqual(await set('project', true, 'project'), project)
  await set('all', true, 'all')
  assert.deepEqual((await pauses.list()).work[0].pausedBy.map(row => row.scope), ['all', 'project'])
  await set('project', false, 'release', 1)
  const current = await read({ pendingCommandId: 'project' })
  assert.deepEqual(current.pauseReceipt, { commandId: 'project', scope: 'project', targetId: 'project-a', paused: true, revision: 1 })
  assert.equal(current.paused, true)
  assert.equal(current.permissions.retry, false)
  assert.equal((await read({ pendingCommandId: 'loser' })).pauseReceipt, undefined)
  await set('all', false, 'clear-all', 1)
  assert.equal((await read()).paused, false)
  records.trigger.source.source.kind = 'schedule'
  assert.equal((await read()).paused, true)
  options.canCommand = false
  assert.equal((await read({ pendingCommandId: 'night' })).pauseReceipt, undefined)
})

test('a changed operation decision invalidates the same visible status and stale Host admission rolls back the stop', async () => {
  const context = fixture()
  const { read, write, tx, options } = context
  const { operation } = await uncertainJob(context)
  const before = await read()
  await decideOperationIn(tx, operation, 'hold')
  const after = await read()
  assert.deepEqual(before.inFlight, after.inFlight)
  assert.equal(before.permissions.reconcile, true)
  assert.equal(after.permissions.reconcile, false)
  await assert.rejects(write(command(before, 'stop')), { code: 'WORK_VERSION_STALE' })
  options.assertAdmissionIn = async transaction => {
    assert.equal(transaction, tx)
    throw Object.assign(new Error('Takeover'), { code: 'HOST_TAKEOVER_PENDING' })
  }
  await assert.rejects(write(command(after, 'stop')), { code: 'HOST_TAKEOVER_PENDING' })
  assert.equal((await read({ pendingCommandId: 'stop' })).appliedCommandId, undefined)
})

test('one device check claims a displayed revision before I/O, with no confirmation while it is still pending', async () => {
  const context = fixture()
  const { read, write, options } = context
  await uncertainJob(context)
  const checked = Promise.withResolvers()
  const started = Promise.withResolvers()
  let checks = 0
  options.execution = { async reconcileRemoteWork(id) {
    assert.equal(id, target.ticketId)
    checks++
    started.resolve()
    await checked.promise
  } }
  const before = await read()
  const request = command(before, 'reconcile', 'device-check')
  const first = write(request)
  await Promise.race([started.promise, first])
  await assert.rejects(write(command(before, 'reconcile', 'concurrent')), { code: 'WORK_VERSION_STALE' })
  assert.equal((await write(request)).appliedCommandId, undefined)
  checked.resolve()
  assert.equal((await first).appliedCommandId, request.commandId)
  assert.equal((await write(request)).appliedCommandId, request.commandId)
  assert.equal(checks, 1)
})

test('two clients racing to retry commit one generation, and a lost reply is recoverable by identity', async () => {
  const { storage, options, read, write } = fixture()
  let attempts = 0
  options.execution = { retryTicket: (input, guard) => storage.transaction(instanceId, async tx => {
    await guard(tx)
    if (await tx.get('retry-decision', input.commandId)) return
    const previous = await tx.get('assignment', input.ticketId)
    assert.equal(previous.generation, input.expectedGeneration)
    await tx.replace('assignment', input.ticketId, { ...previous, generation: 'g2' })
    await tx.insert('retry-decision', input.commandId, { actorId: input.actorId })
    attempts++
  }) }
  const view = await read()
  const retry = command(view, 'retry', 'one')
  const [winner, loser] = await Promise.allSettled([write(retry), write(command(view, 'retry', 'two'))])
  assert.equal(winner.status, 'fulfilled')
  assert.equal(loser.reason.code, 'WORK_VERSION_STALE')
  assert.equal((await read({ pendingCommandId: 'one' })).appliedCommandId, 'one')
  assert.equal((await read({ pendingCommandId: 'two' })).appliedCommandId, undefined)
  assert.equal((await write(retry)).generation, 'g2')
  await assert.rejects(write({ ...retry, expectedGeneration: 'g2' }), { code: 'IDENTITY_CONFLICT' })
  assert.equal(attempts, 1)
})

test('diagnostics repeat only the interrupted local test, consume each result once and survive a restart', { timeout: 20_000 }, async t => {
  const { storage, records, tx } = fixture()
  const root = process.cwd()
  const invocations = []
  const config = { instanceId, id: 'validation', root, allowedActorIds: [actorId], permissions: ['command'],
    commands: { test: { argv: [process.execPath, '-e', 'setTimeout(() => console.log(42), 650)'], timeoutMs: 5000 } } }
  const environment = await LocalEnvironment.open(config, async argv => {
    invocations.push(argv)
    return argv
  })
  t.after(() => environment.close())
  const received = []
  const sessions = { hasMessage: async () => ({ found: false }), setRoutes() {}, setRoleInstructions() {},
    async run(request) {
      if (request.phase === 'launch') {
        const start = request.tools.find(tool => tool.name === 'start_command')
        await start.execute({ name: 'test' }, request.signal)
      } else {
        assert.equal(request.phase, 'background')
        received.push(request.messageId)
      }
      return { sessionId: request.sessionId, events: [], status: 'completed' }
    } }
  const open = (env, waitMs = 5000) => {
    const host = new Engine(storage, instanceId, source, {}, sessions, [env], {}, { waitMs })
    host.configureWorkScopes({}, new OperationPolicy(storage, instanceId))
    return host
  }
  const engine = open(environment, 200)
  const probe = await environment.probe({ instanceId, actorId })
  records.assignment.ticket.environment = { id: config.id, kind: 'local', root, version: probe.version, fingerprint: probe.fingerprint }
  records.ticket.ticket.mandateId = 'mandate'
  records.mandate = { mandate: { id: 'mandate', instanceId, decisionId: 'accept' } }
  records.decision = { accept: { id: 'accept', instanceId, triggerId: 'source', outcome: 'accept' } }
  const { ticketId } = target
  await engine.effects.enqueue(tx, { key: 'launch-test', stream: 'relay', scope: ticketId, payload: { ticketId, assignmentId: 'assignment' } })
  const read = host => host.workControl('work-control-read', target)
  const waitForResult = async (host, count) => {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      await host.effects.drain()
      if (received.length === count) return read(host)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail(JSON.stringify({ invocations, received, intent: records.intent.ticket, effects: records.effect }))
  }
  const before = await waitForResult(engine, 1)
  const validation = view => view.diagnostics.conditions.find(row => row.kind === 'validation')
  assert.equal(validation(before)?.code, 'validation-interrupted')
  assert.equal(validation(before).attempts, 1)
  assert.ok(validation(before).consumedAt)
  assert.equal(before.permissions.retry, true)
  const retry = command(before, 'retry', 'repeat-test')
  const changed = await LocalEnvironment.open({ ...config, commands: { test: { ...config.commands.test, argv: [process.execPath, '-v'] } } })
  t.after(() => changed.close())
  const edited = open(changed)
  assert.equal((await read(edited)).permissions.retry, false)
  await assert.rejects(edited.workControl('work-control-command', retry), { code: 'WORK_VERSION_STALE' })
  const policies = new OperationPolicy(storage, instanceId)
  await policies.dispatch('operation-policy-save', { instanceId, commandId: 'deny-test', id: 'deny-test', expectedRevision: 0,
    level: 'global', capability: 'environment', resource: config.id, action: 'test', decision: 'deny' })
  assert.equal((await read(engine)).permissions.retry, false)
  await assert.rejects(engine.workControl('work-control-command', retry), { code: 'WORK_VERSION_STALE' })
  await policies.dispatch('operation-policy-delete', { instanceId, commandId: 'allow-test', id: 'deny-test', expectedRevision: 1 })
  records.ticket.ticket.directionVersion++
  await assert.rejects(engine.workControl('work-control-command', retry), { code: 'WORK_VERSION_STALE' })
  records.ticket.ticket.directionVersion--
  const resumed = open(environment)
  const takeover = await resumed.execution.takeOverHost({ epoch: 1 })
  assert.equal(takeover.tickets[0].outcome, 'idle')
  const reviewed = await read(resumed)
  const submissions = await Promise.allSettled(['repeat-test', 'duplicate']
    .map(id => resumed.workControl('work-control-command', command(reviewed, 'retry', id))))
  assert.equal(submissions.filter(row => row.status === 'fulfilled').length, 1, JSON.stringify(submissions))
  assert.equal(submissions.find(row => row.status === 'rejected').reason.code, 'WORK_VERSION_STALE')
  const after = await waitForResult(resumed, 2)
  assert.equal(validation(after).code, 'exited')
  assert.equal(validation(after).attempts, 2)
  assert.ok(validation(after).consumedAt)
  assert.notEqual(validation(after).jobId, validation(before).jobId)
  const result = await resumed.getJob(ticketId, validation(after).jobId)
  assert.equal(result.succeeded, true)
  assert.equal(result.output.stdout.text.trim(), '42')
  assert.equal(result.resultDelivery.consumed.sessionId, 'worker')
  const restarted = open(environment)
  const settled = await restarted.execution.takeOverHost({ epoch: 2, previousEpoch: 1 })
  assert.equal(settled.tickets[0].outcome, 'idle')
  const id = submissions.find(row => row.status === 'fulfilled').value.appliedCommandId
  assert.equal((await restarted.workControl('work-control-command', command(reviewed, 'retry', id))).appliedCommandId, id)
  await restarted.effects.drain()
  assert.equal(invocations.length, 2)
  assert.deepEqual(invocations[1], invocations[0])
  assert.equal(received.length, 2)
  assert.equal(new Set(received).size, 2)
  assert.deepEqual(validation(await read(restarted)), validation(after))
})

test('two real Engine commands racing to stop one version commit exactly one stop', async () => {
  const { engine, records } = fixture()
  const before = await engine.workControl('work-control-read', target)
  const submit = id => engine.workControl('work-control-command', command(before, 'stop', id))
  const results = await Promise.allSettled([submit('first'), submit('second')])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'WORK_VERSION_STALE')
  const winner = results.find(result => result.status === 'fulfilled').value
  assert.equal(winner.status, 'confirmed')
  assert.equal((await submit(winner.appliedCommandId)).confirmedAt, winner.confirmedAt)
  assert.equal(Object.keys(records['stop-state']).length, 1)
})

test('a disconnected stop survives Engine restart and a late receipt until the original job is reconciled and explicitly resumed', async () => {
  const context = fixture()
  const { records, tx, engine, restart } = context
  const { ticketId } = target
  const { jobId, operation, original } = await uncertainJob(context)
  await decideOperationIn(tx, operation, 'stop')
  const initial = await engine.workControl('work-control-read', target)
  assert.equal(initial.lastVerifiedAt, undefined)
  assert.equal(initial.permissions.retry, false)
  assert.deepEqual(initial.inFlight, [{ kind: 'remote-job', id: jobId, state: 'unknown' }])
  assert.doesNotMatch(JSON.stringify(initial), /private command|physical-id|incarnation-1/u)
  const stop = command(initial, 'stop')
  const stopped = await engine.workControl('work-control-command', stop)
  assert.equal(stopped.appliedCommandId, 'stop')
  assert.equal(stopped.status, 'waiting-device')
  const restarted = restart()
  const read = (input = {}) => restarted.workControl('work-control-read', { ...target, ...input })
  const write = input => restarted.workControl('work-control-command', input)
  assert.equal((await read({ pendingCommandId: 'stop' })).appliedCommandId, 'stop')
  assert.equal((await write(stop)).requestedAt, stopped.requestedAt)
  const waiting = await write(command(await read(), 'reconcile', 'offline'))
  assert.equal(waiting.status, 'waiting-device')
  assert.equal(waiting.permissions.resume, false)
  assert.equal(waiting.lastVerifiedAt, undefined)
  await assert.rejects(write(command(waiting, 'retry')), { code: 'WORK_UNCONFIRMED' })
  await assert.rejects(write(command(waiting, 'resume')), { code: 'WORK_UNCONFIRMED' })
  const sibling = { ...target, workItemId: 'second', ticketId: 'other' }
  records['work-split'].brief.itemIds.push('second')
  records['work-item'].second = { ...records['work-item'].check, id: 'second' }
  records['work-receipt'].second = { ...sibling, status: 'accepted' }
  records['work-ticket'].other = records['work-item-ticket'].second = sibling
  records.ticket.other = { id: 'other', instanceId, state: 'open', triggerId: 'second-source', directionVersion: 1 }
  records.trigger['second-source'] = { ...records.trigger.source, id: 'second-source' }
  records.intent.other = { ticketId: 'other', instanceId, state: 'running', reason: 'worker-idle' }
  records.assignment.other = { ...records.assignment.ticket, ticketId: 'other', id: 'independent', sessionId: 'other-worker', state: 'running' }
  const other = await read(sibling)
  const retried = await write({ ...command(other, 'retry', 'retry-other'), ...sibling })
  assert.notEqual(retried.generation, other.generation)
  assert.equal((await read()).status, 'waiting-device')
  await observeOperationIn(tx, original, { state: 'applied', externalReceipt: { kind: 'remote', jobId, outcome: 'exited' } })
  const late = await read()
  assert.ok(late.lastReceiptAt)
  assert.equal(late.lastVerifiedAt, undefined)
  await assert.rejects(write(command(waiting, 'reconcile', 'before-receipt')), { code: 'WORK_VERSION_STALE' })
  assert.equal(late.permissions.resume, false)
  assert.equal(late.manualStop, true)
  assert.equal(records.assignment.ticket.generation, 'g1')
  const settled = await write(command(late, 'reconcile', 'verify'))
  assert.equal(settled.status, 'confirmed')
  assert.ok(settled.confirmedAt && settled.lastVerifiedAt)
  assert.equal(settled.permissions.resume, true)
  assert.equal(settled.permissions.retry, false)
  assert.equal(await operationBlockedIn(tx, ticketId), true)
  assert.equal((await write(command(late, 'reconcile', 'verify'))).appliedCommandId, 'verify')
  assert.equal(records.assignment.ticket.generation, 'g1')
  const resume = command(settled, 'resume')
  const resumed = await write(resume)
  assert.equal(resumed.appliedCommandId, 'resume')
  assert.ok(resumed.resumedAt >= settled.confirmedAt)
  assert.equal(resumed.confirmedAt, settled.confirmedAt)
  assert.equal((await write(resume)).generation, resumed.generation)
  assert.equal(await operationBlockedIn(tx, ticketId), false)
  assert.equal((await read()).manualStop, false)
  assert.notEqual(records.assignment.ticket.generation, 'g1')
})
