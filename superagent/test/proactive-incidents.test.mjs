import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, FeishuSource, GitHubCliTransport, GitHubSource, LocalEnvironment, NativeSessions, Proactive } from '../dist/index.js'
import { ExecutionPauses } from '../dist/execution-pauses.js'
import { CoreError } from '../dist/model.js'
import { incidentText } from '../dist/proactive-incidents.js'
import { SourceEvents } from '../dist/source-events.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

const sources = {
  github: { sourceInstanceId: 'github:owner/repo', actorId: 'github-adapter', threadId: 'github:owner/repo#17', authorKind: 'ci' },
  feishu: { sourceInstanceId: 'feishu:team:room', actorId: 'feishu-adapter', threadId: 'feishu:team:room', authorKind: 'bot' },
  schedule: { authorKind: 'system' },
}

function facts(overrides = {}) {
  return { repository: 'owner/repo', commit: 'a'.repeat(40), check: 'Build / Windows',
    failure: 'database connection timed out after retries', visibility: 'private:engineering',
    target: 'router:main', authority: 'team:engineering', executionScope: 'project:payments', ...overrides }
}

function rule(kind, overrides = {}) {
  const source = sources[kind]
  return { id: kind, name: `Review ${kind} checks`, mode: 'execute', enabled: true,
    match: { ...(source.sourceInstanceId ? { sourceInstanceIds: [source.sourceInstanceId] } : {}),
      actorKinds: [source.authorKind], addressing: ['direct'], textPattern: 'failure' },
    communication: 'silent', scope: 'Review the verified repository result.',
    budget: { maxRuns: 20, windowMs: 3600000, maxArtifactBytes: 4096 }, ...overrides }
}

function receiver(storage, kind) {
  const source = sources[kind]
  return new SourceEvents(storage, 'workspace', { kind, sourceInstanceId: source.sourceInstanceId, actorId: source.actorId,
    allowedActorIds: [source.actorId], allowedThreadIds: [source.threadId], versionOrder: 'sequence' })
}

function input(kind, number, incident = facts()) {
  const source = sources[kind]
  const objectId = kind === 'github' ? `pr:17:ci:${number}` : `message:om_${number}`
  return { commandId: `${kind}-${number}`, threadId: source.threadId, objectId, type: 'created',
    version: String(number), text: `Private ${kind} failure details`, authorKind: source.authorKind,
    authorId: `${kind}-reporter`, addressing: 'direct', incident }
}

function candidate(event) {
  return { sourceInstanceId: event.source.sourceInstanceId, eventId: event.id, threadId: event.threadId,
    objectId: event.objectId, text: event.text, authorId: event.authorId, authorKind: event.authorKind, addressing: event.addressing }
}

async function fixture(t, rules, prepare) {
  const root = await mkdtemp(join(tmpdir(), 'ds-incident-'))
  const database = join(root, 'state.sqlite')
  let storage = await SqliteStorage.open(database)
  let desktop, check
  t.after(async () => {
    await closeDesktop()
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  const unavailable = new Set()
  const denied = new Map()
  const deniedActions = new Set()
  const preparations = []
  const routed = []
  const actions = []
  const options = {
    rootDirectory: join(root, 'preparations'), now: () => 1000,
    sourceAvailable: (sourceId, actor) => !unavailable.has(sourceId) && (actor === 'schedule'
      ? check && sourceId === `schedule:${check.ruleId}`
      : Object.values(sources).some(source => source.sourceInstanceId === sourceId && source.actorId === actor)),
    authorizeWork: async (_tx, run, event) => {
      assert.equal(run.sourceInstanceId, event.source.sourceInstanceId)
      assert.equal(run.eventId, event.id)
      const reason = denied.get(run.sourceInstanceId)
      if (reason) throw new CoreError(reason, 'Revoked source.')
    },
    authorizeAction: async (_tx, request) => {
      actions.push(request)
      if (deniedActions.has(request.resource)) throw new CoreError('OPERATION_NOT_AUTHORIZED', 'Denied operation.')
    },
    prepare: async (request, signal) => {
      preparations.push(request)
      await prepare?.(request, signal)
      return { summary: 'Inspect the check.', evidence: 'Verified failure signature.' }
    },
    onPrepared: async (tx, run) => {
      routed.push(run.id)
      await tx.insert('proactive-work', run.id, { runId: run.id, sourceInstanceId: run.sourceInstanceId,
        eventId: run.eventId, ruleId: run.ruleId, ruleRevision: run.ruleRevision,
        routerSessionId: `router-${run.ruleId}`, status: 'routing', updatedAt: run.createdAt })
    },
  }
  let proactive = new Proactive(storage, 'workspace', options)
  const transaction = operation => storage.transaction('workspace', operation)
  async function getDesktop() {
    if (desktop) return desktop.engine
    const native = await nativeContext(join(root, 'sessions'), function* () { yield* textResponse('Recorded.') })
    const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
      router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
    const engine = new Engine(storage, 'workspace', { sourceInstanceId: 'product-desktop', actorId: 'owner',
      allowedActorIds: ['owner'] }, {}, sessions, [], {}, {}, {}, {}, {}, options)
    desktop = { native, sessions, engine }
    return engine
  }
  async function closeDesktop() {
    if (!desktop) return
    await desktop.engine.shutdown()
    await desktop.environment?.close()
    await desktop.sessions.close()
    await desktop.native.fiber.dispose()
    desktop = undefined
  }
  const scheduleRule = rules.find(item => item.id === 'schedule')
  if (scheduleRule) {
    const engine = await getDesktop()
    check = await engine.createSchedule({ instanceId: 'workspace', commandId: 'daily', title: 'Check CI',
      text: 'Private scheduled failure details', timezone: 'UTC', when: { kind: 'every', minutes: 1 },
      target: { kind: 'proactive', incident: facts({ repository: 'OWNER/Repo' }) } })
    assert.deepEqual(check.target.incident, facts())
    scheduleRule.match.sourceInstanceIds = [`schedule:${check.ruleId}`]
  }
  await transaction(tx => proactive.setRules(tx, 1, rules))
  async function receive(kind, number, incident = facts()) {
    const receipt = await receiver(storage, kind).receive(input(kind, number, incident))
    assert.equal(receipt.status, 'recorded')
    return transaction(tx => tx.get('source-event', receipt.eventId))
  }
  async function schedule() {
    const engine = await getDesktop()
    await Promise.all([engine.tickSchedules(check.nextAt), engine.tickSchedules(check.nextAt)])
    const { occurrences } = await engine.getSchedule({ instanceId: 'workspace', ruleId: check.ruleId })
    assert.equal(occurrences.length, 1)
    const [occurrence] = occurrences
    assert.equal(occurrence.attempts, 1)
    assert.equal(occurrence.proactiveRunIds.length, 1)
    const run = await engine.getProactiveRun(occurrence.proactiveRunIds[0])
    const event = await transaction(tx => tx.get('source-event', occurrence.eventId))
    assert.equal(run.eventId, event.id)
    assert.deepEqual(event.incident, facts())
    return { run, event }
  }
  async function setScheduleEnabled(enabled) {
    const engine = await getDesktop()
    await engine.setScheduleSource({ instanceId: 'workspace', commandId: `schedule-${enabled}`, enabled })
  }
  async function admit(runId) {
    const engine = await getDesktop()
    const run = await engine.getProactiveRun(runId)
    desktop.environment ??= await LocalEnvironment.open({ id: 'proactive-incident', instanceId: 'workspace',
      root: run.isolatedDirectory, allowedActorIds: ['owner'], permissions: ['read', 'write', 'search'], commands: {} })
    const { environment } = desktop
    await engine.registerProactiveEnvironment(runId, environment)
    const [first, replay] = await Promise.all([engine.admitProactiveWork(runId, environment), engine.admitProactiveWork(runId, environment)])
    assert.deepEqual(first, replay)
    assert.equal((await engine.getProactiveIncident(runId)).ticketId, first.ticketId)
    const tickets = await transaction(tx => tx.scan('ticket', { limit: 2 }))
    assert.deepEqual(tickets.items.map(item => item.id), [first.ticketId])
    return first.ticketId
  }
  async function restart() {
    await closeDesktop()
    await storage.close()
    storage = await SqliteStorage.open(database)
    proactive = new Proactive(storage, 'workspace', options)
    await proactive.recoverInterrupted()
  }
  return { get storage() { return storage }, get proactive() { return proactive }, transaction, receive, schedule, setScheduleEnabled, admit, restart,
    unavailable, denied, deniedActions, preparations, routed, actions }
}

test('concurrent deliveries share a preparation and Ticket across restart, late evidence and independent revocation', async t => {
  const context = await fixture(t, [rule('github'), rule('feishu'), rule('schedule')])
  const { receive, transaction, actions, preparations, routed } = context
  const github = await receive('github', 41)
  const feishu = await receive('feishu', 42, facts({ repository: 'OWNER/Repo', commit: 'A'.repeat(40) }))
  const runs = (await Promise.all([github, feishu, github].map(event => context.proactive.evaluate(candidate(event))))).flat()
  const primary = runs.find(run => run.state === 'prepared')
  assert.ok(primary)
  const linked = runs.find(run => run.linkedRunId === primary.id)
  assert.equal(linked.state, 'observed')
  assert.equal(linked.reason, 'INCIDENT_LINKED')
  assert.equal(linked.budgetSnapshot, undefined)
  assert.equal(linked.isolatedDirectory, undefined)
  assert.equal(linked.incidentId, primary.incidentId)
  assert.deepEqual(routed, [primary.id])
  assert.equal(preparations.length, 1)
  assert.equal(preparations[0].candidate.text, incidentText(facts()))
  assert.equal(primary.authorization.kind, 'rule')
  assert.equal(primary.budgetSnapshot.usedRuns, 1)
  const ticketId = await context.admit(primary.id)
  const retry = await receiver(context.storage, 'github').receive({ ...input('github', 41), commandId: 'other-delivery' })
  assert.equal(retry.eventId, github.id)
  assert.equal(retry.intake.reason, 'SOURCE_REPLAY')
  await context.restart()
  const proactive = context.proactive
  for (const event of [feishu, github]) await proactive.evaluate(candidate(event))
  const scheduled = await context.schedule()
  assert.equal(scheduled.run.linkedRunId, primary.id)
  const detail = await proactive.readIncident(linked.id)
  assert.equal(detail.runId, primary.id)
  assert.equal(detail.ticketId, ticketId)
  assert.equal(detail.evidence.length, 3)
  assert.equal(detail.evidence.find(item => item.eventId === scheduled.event.id).destination, undefined)
  for (const event of [github, feishu, scheduled.event]) {
    assert.deepEqual(await transaction(tx => tx.get('proactive-work-source', event.id)), { runId: primary.id, ticketId })
  }
  assert.equal(preparations.length, 1)
  assert.deepEqual(routed, [primary.id])
  assert.deepEqual(await proactive.incidentReply(primary.id, github.id), { sourceInstanceId: sources.github.sourceInstanceId,
    actorId: github.authorId, threadId: github.threadId, eventId: 'pr:17' })
  assert.deepEqual(await proactive.incidentReply(primary.id, feishu.id), { sourceInstanceId: sources.feishu.sourceInstanceId,
    actorId: feishu.authorId, threadId: feishu.threadId, eventId: feishu.objectId })
  await assert.rejects(proactive.incidentReply(primary.id, scheduled.event.id), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(proactive.incidentReply(primary.id, 'other-event'), { code: 'SOURCE_NOT_AUTHORIZED' })
  const pauses = new ExecutionPauses(context.storage, 'workspace')
  const pauseWork = paused => pauses.dispatch('execution-pause-set', { instanceId: 'workspace', commandId: `pause-${paused}`,
    scope: 'work', targetId: ticketId, paused, expectedRevision: paused ? 0 : 1 })
  await pauseWork(true)
  await assert.rejects(transaction(tx => proactive.incidentReplyIn(tx, primary.id, feishu.id)), { code: 'SOURCE_NOT_AUTHORIZED' })
  await pauseWork(false)
  await context.setScheduleEnabled(false)
  assert.equal(await proactive.readIncident(scheduled.run.id), undefined)
  assert.equal((await proactive.readIncident(primary.id)).evidence.length, 2)
  const original = primary.eventId === github.id ? github : feishu
  const alternate = primary.eventId === github.id ? feishu : github
  context.denied.set(original.source.sourceInstanceId, 'GRANT_DENIED')
  const current = await transaction(tx => proactive.assertPreparedIn(tx, primary.id))
  assert.equal(current.event.id, alternate.id)
  assert.equal(current.rule.id, alternate.source.kind)
  assert.equal(current.reservation.eventId, original.id)
  assert.equal(actions.at(-1).resource, alternate.source.sourceInstanceId)
  assert.equal(actions.at(-1).params.ruleId, alternate.source.kind)
  assert.equal((await proactive.getRun(primary.id)).isolatedDirectory, primary.isolatedDirectory)
  assert.equal(await context.admit(primary.id), ticketId)
  const view = await proactive.readIncident(primary.id)
  assert.deepEqual(view.evidence.map(item => item.text), [alternate.text])
  assert.ok(!JSON.stringify(view).includes(original.text))
  await assert.rejects(proactive.incidentReply(primary.id, original.id), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal((await proactive.incidentReply(primary.id, alternate.id)).threadId, alternate.threadId)
  context.unavailable.add(alternate.source.sourceInstanceId)
  assert.equal(await proactive.readIncident(primary.id), undefined)
  assert.equal((await proactive.getRun(primary.id)).text, '')
  assert.ok((await proactive.listRuns()).every(run => !run.text && !run.threadId && !run.summary))
  await assert.rejects(transaction(tx => proactive.assertPreparedIn(tx, primary.id)), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('one native check on two PRs and a verified bot message retain independent reply destinations', async t => {
  const context = await fixture(t, [rule('github'), rule('feishu')])
  const { storage, proactive } = context
  const github = new Engine(storage, 'workspace', { kind: 'github', sourceInstanceId: sources.github.sourceInstanceId,
    actorId: sources.github.actorId, allowedActorIds: [sources.github.actorId], allowedThreadPrefixes: ['github:owner/repo#'], versionOrder: 'sequence' })
  const feishu = new Engine(storage, 'workspace', { kind: 'feishu', sourceInstanceId: sources.feishu.sourceInstanceId,
    actorId: sources.feishu.actorId, allowedActorIds: [sources.feishu.actorId], allowedThreadIds: [sources.feishu.threadId], versionOrder: 'sequence' })
  const checks = new GitHubSource(storage, 'workspace', github, { owner: 'owner', repo: 'repo' })
  const chat = new FeishuSource(storage, 'workspace', feishu, { tenantKey: 'team', chatIds: ['room'] })
  const commit = 'a'.repeat(40)
  const pull = number => ({ id: number, number, pull_request: {}, user: { login: 'alice' }, updated_at: '2026-01-01T00:00:00Z',
    head: { sha: commit }, base: { repo: { id: 42, full_name: 'owner/repo', visibility: 'private' } } })
  const transport = new GitHubCliTransport({ runner: async path => {
    if (path.includes('/issues?')) return [pull(17), pull(18)]
    if (path.endsWith('/pulls/17')) return pull(17)
    if (path.endsWith('/pulls/18')) return pull(18)
    if (path.includes('/comments?') || path.includes('/reviews?')) return []
    if (path.includes('/check-runs?')) return { check_runs: [{ id: 91, name: 'Production build', status: 'completed',
      conclusion: 'failure', completed_at: '2026-01-01T00:01:00Z', head_sha: commit, app: { slug: 'ci' } }] }
    throw new Error(`Unexpected GitHub fixture path ${path}`)
  } })
  const { events } = await transport.listEvents({ owner: 'owner', repo: 'repo', signal: new AbortController().signal })
  const native = events.filter(event => event.kind === 'ci')
  assert.equal(native.length, 2)
  assert.ok(native[0].incident)
  assert.deepEqual(native[0].incident, native[1].incident)
  const resume = cursor => transport.listEvents({ owner: 'owner', repo: 'repo', cursor, signal: new AbortController().signal })
  assert.deepEqual((await resume(native[0].cursor)).events, [native[1]])
  assert.deepEqual((await resume(native[0].cursor.split('#pr#')[0])).events, [])
  const message = { tenantKey: 'team', chatId: 'room', chatType: 'p2p', messageId: 'om_report', eventId: 'report',
    senderKind: 'bot', senderId: 'ci_app', cursor: '1', createTime: '1', updateTime: '1',
    text: 'Private failure report', incident: native[0].incident }
  const results = await Promise.all([checks.poll(native), chat.receive(message)])
  assert.equal(results[0].processed, 2)
  assert.equal(results[1].status, 'recorded')
  assert.equal((await checks.poll(native)).processed, 0)
  const observations = await Promise.all([17, 18].map(number => github.getSourceCandidate({
    threadId: `github:owner/repo#${number}`, objectId: `pr:${number}:ci:91` })))
  const report = await feishu.getSourceCandidate({ threadId: sources.feishu.threadId, objectId: 'message:om_report' })
  const runs = (await Promise.all([...observations, report].map(event => proactive.evaluate(candidate(event))))).flat()
  const primary = runs.find(run => run.state === 'prepared')
  assert.equal(context.preparations.length, 1)
  assert.equal(context.preparations[0].candidate.text, incidentText(native[0].incident))
  assert.equal(runs.filter(run => run.linkedRunId === primary.id).length, 2)
  const ticketId = await context.admit(primary.id)
  assert.equal((await proactive.readIncident(primary.id)).evidence.length, 3)
  for (const event of [...observations, report]) {
    const destination = await proactive.incidentReply(primary.id, event.id)
    assert.equal(destination.threadId, event.threadId)
    assert.equal(destination.eventId, event.objectId.replace(/:ci:91$/u, ''))
  }
  await chat.receive({ ...message, eventId: 'recall', cursor: '2', updateTime: '2', deleted: true })
  await assert.rejects(proactive.incidentReply(primary.id, report.id), { code: 'SOURCE_NOT_AUTHORIZED' })
  const remaining = await proactive.readIncident(primary.id)
  assert.equal(remaining.ticketId, ticketId)
  assert.deepEqual(remaining.evidence.map(item => item.eventId).sort(), observations.map(event => event.id).sort())
  await github.shutdown()
  await feishu.shutdown()
})

test('a compatible live source can sustain an in-flight preparation after its first source is revoked', async t => {
  let alternate
  const context = await fixture(t, [rule('github'), rule('feishu')], async (request, signal) => {
    if (request.candidate.sourceInstanceId !== sources.github.sourceInstanceId) throw new Error('Duplicate preparation')
    alternate = await context.receive('feishu', 45)
    const [observation] = await context.proactive.evaluate(candidate(alternate))
    assert.equal(observation.linkedRunId, request.runId)
    await context.proactive.abortSource(sources.github.sourceInstanceId)
    assert.equal(signal.aborted, false)
    context.unavailable.add(sources.github.sourceInstanceId)
    await context.proactive.assertCurrent(request.candidate, request.ruleRevision, request.runId)
  })
  const original = await context.receive('github', 44)
  const [run] = await context.proactive.evaluate(candidate(original))
  assert.equal(run.state, 'prepared')
  assert.equal(run.eventId, alternate.id)
  assert.equal(context.actions.at(-1).resource, alternate.source.sourceInstanceId)
  assert.deepEqual(context.routed, [run.id])
  await context.admit(run.id)
  const detail = await context.proactive.readIncident(run.id)
  assert.deepEqual(detail.evidence.map(item => item.eventId), [alternate.id])
  assert.equal(context.preparations.length, 1)
})

test('stopping the last eligible source aborts the preparation even if an observation remains visible', async t => {
  let preparationSignal
  const context = await fixture(t, [rule('github'), rule('feishu', { mode: 'observe' })], async (_request, signal) => {
    preparationSignal = signal
    const other = await context.receive('feishu', 47)
    await context.proactive.evaluate(candidate(other))
    await context.proactive.abortSource(sources.github.sourceInstanceId)
    context.unavailable.add(sources.github.sourceInstanceId)
  })
  const [run] = await context.proactive.evaluate(candidate(await context.receive('github', 46)))
  assert.equal(preparationSignal.aborted, true)
  assert.equal(run.state, 'suppressed')
  assert.equal(run.reason, 'SOURCE_STOPPED')
  await assert.rejects(context.proactive.assertCurrent(context.preparations[0].candidate, run.ruleRevision, run.id),
    { code: 'PREPARATION_STOPPED' })
  assert.equal(run.text, '')
  assert.equal(run.sourceInstanceId, '')
  assert.deepEqual(context.routed, [])
  const detail = await context.proactive.readIncident(run.id)
  assert.deepEqual(detail.evidence.map(item => item.sourceInstanceId), [sources.feishu.sourceInstanceId])
  assert.equal(detail.evidence[0].destination, undefined)
})

test('connector loss and a replaced source grant hide private evidence and recheck the fallback operation', async t => {
  const context = await fixture(t, [rule('feishu', { communication: 'notify' }), rule('github')])
  const { proactive, receive, transaction, denied, deniedActions } = context
  const feishu = await receive('feishu', 48)
  const [run] = await proactive.evaluate(candidate(feishu))
  const github = await receive('github', 49)
  const sourceId = sources.github.sourceInstanceId
  const grant = { id: 'source-grant', scope: { role: 'main', sourceInstanceId: sourceId }, purposes: ['source'] }
  await transaction(async tx => {
    await tx.insert('product-github-credential', sourceId, { resourceId: 'source-resource', updatedAt: 1 })
    await tx.insert('resource-credential', 'source-resource', { status: 'active', grants: [grant] })
    await proactive.enqueue(tx, candidate(github))
  })
  const [pending] = await proactive.pending(sourceId)
  const [linked] = await proactive.evaluate(pending.candidate, pending.ruleRevision, pending.controlRevision)
  assert.equal(linked.linkedRunId, run.id)
  await proactive.completePending(pending.id)
  await context.admit(run.id)
  assert.equal((await proactive.recentNotices()).length, 1)
  for (const reason of ['RESOURCE_UNAVAILABLE', 'CONNECTOR_VAULT_UNAVAILABLE', 'RESOURCE_STALE']) {
    denied.set(sources.feishu.sourceInstanceId, reason)
    const view = await proactive.readIncident(run.id)
    assert.deepEqual(view.evidence.map(item => item.eventId), [github.id])
    assert.equal((await proactive.getRun(run.id)).eventId, github.id)
    assert.deepEqual(await proactive.recentNotices(), [])
    await assert.rejects(proactive.incidentReply(run.id, feishu.id), { code: 'SOURCE_NOT_AUTHORIZED' })
    assert.equal((await proactive.incidentReply(run.id, github.id)).eventId, 'pr:17')
  }
  deniedActions.add(sourceId)
  await assert.rejects(transaction(tx => proactive.assertPreparedIn(tx, run.id)), { code: 'OPERATION_NOT_AUTHORIZED' })
  await assert.rejects(proactive.incidentReply(run.id, github.id), { code: 'OPERATION_NOT_AUTHORIZED' })
  deniedActions.clear()
  await transaction(tx => tx.replace('resource-credential', 'source-resource', { status: 'active', grants: [{ ...grant, id: 'replacement' }] }))
  assert.equal(await proactive.readIncident(run.id), undefined)
  await assert.rejects(proactive.incidentReply(run.id, github.id), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(proactive.readArtifact(run.id, 'review.txt'), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal((await proactive.getRun(linked.id)).eventId, '')
  assert.ok((await proactive.listRuns()).every(item => !item.sourceInstanceId && !item.text && !item.summary))
  assert.equal(context.preparations.length, 1)
})

test('the first eligible rule reserves an observed incident and preserves local approval and stop controls', async t => {
  const context = await fixture(t, [rule('github', { mode: 'observe' }), rule('schedule', { mode: 'prepare' }), rule('feishu', { mode: 'prepare' })])
  const { proactive, receive, transaction } = context
  const github = await receive('github', 51)
  const [observation] = await proactive.evaluate(candidate(github))
  assert.equal(observation.state, 'observed')
  assert.equal(context.preparations.length, 0)
  const { run, event } = await context.schedule()
  assert.equal(run.incidentId, observation.incidentId)
  assert.equal(run.state, 'prepared')
  assert.equal(run.authorization, undefined)
  assert.equal((await proactive.readIncident(observation.id)).runId, run.id)
  const feishu = await receive('feishu', 53)
  const [linked] = await proactive.evaluate(candidate(feishu))
  assert.equal(linked.linkedRunId, run.id)
  assert.equal(context.preparations.length, 1)
  assert.deepEqual(context.routed, [])
  const approval = { runId: run.id, expectedRevision: run.ruleRevision, commandId: 'review' }
  await assert.rejects(proactive.approve(approval, 'other'), { code: 'SOURCE_NOT_AUTHORIZED' })
  await proactive.approve(approval, 'owner')
  await proactive.approve(approval, 'owner')
  assert.deepEqual(context.routed, [run.id])
  await context.setScheduleEnabled(false)
  await context.setScheduleEnabled(true)
  await context.admit(run.id)
  const authorized = await transaction(tx => proactive.assertPreparedIn(tx, run.id))
  assert.equal(authorized.event.id, feishu.id)
  assert.equal(authorized.reservation.eventId, event.id)
  await assert.rejects(proactive.incidentReply(run.id, github.id), { code: 'SOURCE_NOT_AUTHORIZED' })
  await proactive.stop({ runId: run.id, commandId: 'stop', reason: 'Stopped by the owner.' })
  await assert.rejects(proactive.incidentReply(run.id, feishu.id), { code: 'PROACTIVE_REVOKED' })
  const [late] = await proactive.evaluate(candidate(await receive('feishu', 54)))
  assert.equal(late.linkedRunId, run.id)
  assert.equal(context.preparations.length, 1)
})

test('similar failures remain independent and related evidence respects every scope boundary', async t => {
  const context = await fixture(t, [rule('github'), rule('feishu', { scope: 'Review only the deployment environment.' })])
  const { proactive, receive } = context
  const primary = await receive('github', 60)
  const [run] = await proactive.evaluate(candidate(primary))
  const variants = [
    { commit: 'b'.repeat(40) },
    { failure: 'database connection timeout after retries' },
    { check: 'Build Windows' },
    { target: 'router:other' },
    { visibility: 'private:other' },
    { authority: 'team:other' },
    { executionScope: 'project:other' },
  ]
  const related = []
  for (const [index, variant] of variants.entries()) {
    const [other] = await proactive.evaluate(candidate(await receive('github', 61 + index, facts(variant))))
    assert.equal(other.state, 'prepared')
    assert.notEqual(other.incidentId, run.incidentId)
    if (index < 3) related.push(other.id)
  }
  const [differentScope] = await proactive.evaluate(candidate(await receive('feishu', 70)))
  assert.notEqual(differentScope.incidentId, run.incidentId)
  const view = await proactive.readIncident(run.id)
  assert.deepEqual(view.related.map(item => item.runId).sort(), related.sort())
  assert.deepEqual(view.evidence.map(item => item.eventId), [primary.id])
  assert.equal(context.preparations.length, variants.length + 2)
})

test('only verified native observations can provide incident metadata and a conflicting version invalidates the evidence', async t => {
  const { storage, proactive } = await fixture(t, [rule('github')])
  const github = receiver(storage, 'github')
  const event = input('github', 71)
  for (const [index, invalid] of [
    { authorKind: 'human' }, { incident: facts({ repository: 'other/repo' }) },
    { incident: facts({ commit: 'short' }) }, { incident: facts({ arbitrary: true }) },
    { type: 'deleted', deletionEvidence: 'deleted' },
  ].entries()) {
    assert.equal((await github.receive({ ...event, ...invalid, commandId: `invalid-${index}` })).status, 'filtered')
  }
  assert.equal((await github.receiveUnverified({ ...event, commandId: 'unverified' })).status, 'filtered')
  const receipt = await github.receive(event)
  const source = await storage.transaction('workspace', tx => tx.get('source-event', receipt.eventId))
  const [run] = await proactive.evaluate(candidate(source))
  assert.equal((await proactive.readIncident(run.id)).evidence.length, 1)
  await assert.rejects(github.receive({ ...event, incident: facts({ check: 'other' }) }), { code: 'IDENTITY_CONFLICT' })
  await github.receive({ ...event, incident: facts({ check: 'other' }), commandId: 'same-version-conflict' })
  assert.equal((await github.get(event)).state, 'conflict')
  assert.equal(await proactive.readIncident(run.id), undefined)
})
