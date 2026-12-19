import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { dispatchWorkControl } from './work-control.ts'
  export { Supervisor } from './supervisor.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?supervision-diagnostics', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { dispatchWorkControl, Supervisor } = await import(entry).finally(() => loader.deregister())

const instanceId = 'isolated'
const ticketId = 'ticket'
const link = { workBriefId: 'review', workItemId: 'review', ticketId }
const target = { instanceId, conversationId: 'main', mainId: 'main-1', ...link }
const key = (kind, id = ticketId) => JSON.stringify([kind, id])

function fixture() {
  const tables = new Map()
  function table(kind) {
    if (!tables.has(kind)) tables.set(kind, new Map())
    return tables.get(kind)
  }
  function put(kind, id, value) {
    table(kind).set(id, value)
    return value
  }
  const tx = { instanceId,
    async get(kind, id) { return structuredClone(table(kind).get(id)) },
    async insert(kind, id, value) { assert.equal(table(kind).has(id), false); put(kind, id, structuredClone(value)) },
    async replace(kind, id, value) {
      if (!table(kind).has(id)) return false
      put(kind, id, structuredClone(value))
      return true
    },
    async scan(kind, { after, limit }) {
      const ids = [...table(kind).keys()].sort().filter(id => !after || id > after)
      const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(table(kind).get(id)) }))
      return { items, cursor: ids.length > limit ? items.at(-1).id : undefined }
    } }
  const storage = { transaction(id, run) { assert.equal(id, instanceId); return run(tx) } }
  const binding = put('main-state', 'main', { instanceId, conversationId: 'main', mainId: 'main-1' })
  put('work-brief', 'review', { instanceId, id: 'review', mainId: binding.mainId, goal: 'Review work' })
  put('work-receipt', 'review', { ...link, status: 'accepted' })
  put('work-ticket', ticketId, link)
  put('work-item-ticket', 'review', link)
  put('trigger', 'source', { instanceId, id: 'source', source: { actorId: 'owner', kind: 'desktop', sourceInstanceId: 'local' } })
  const ticket = put('ticket', ticketId, { id: ticketId, instanceId, triggerId: 'source', state: 'open', directionVersion: 2 })
  const intent = put('intent', ticketId, { instanceId, ticketId, state: 'running', reason: 'worker-running' })
  const assignment = put('assignment', ticketId, { id: 'a', sessionId: 'worker', ticketId, generation: 'g1', state: 'running',
    environment: { id: 'local', kind: 'local' }, createdAt: 1 })
  const config = put('role-config', 'role-config', { revision: 3 })
  const client = put('client', 'web', { id: 'web', grants: [{ instanceId, capabilities: ['read'] }] })
  const options = { storage, instanceId, actorId: 'owner', bindingIn: async () => binding, canRead: () => true,
    remote: false, canCommand: true, execution: {} }
  const read = overrides => dispatchWorkControl('work-control-read', target, { ...options, ...overrides })
  const snapshot = { ticketId, assignmentId: 'a', generation: 'g1', stage: 'running', directionVersion: 2,
    intentReason: 'worker-running', waiting: false, paused: false, unknownEffects: 0, unknownJobs: 0, progressFingerprint: 'original',
    lastReport: { id: 'report', createdAt: 30, evidence: 'Worker checked both drafts', toolFacts: [{ output: 'private-output' }] } }
  const observation = put('supervisor-observation', key('supervisor-observation'), { instanceId, ticketId, history: [], version: 'supervisor-r3' })
  function observe(finding, changes = {}, at = 100) {
    const row = { ticketId, finding, at, snapshot: { ...snapshot, ...changes }, assessment: { reason: 'Recorded reason' } }
    observation.last = row
    observation.history.unshift(row)
    return row
  }
  function propose() {
    const row = observe('deviation')
    row.proposalId = 'direction'
    return put('supervisor-proposal', key('supervisor-proposal', row.proposalId), { id: row.proposalId, ticketId, instanceId,
      kind: 'correct', status: 'proposed', version: observation.version, fingerprint: 'proof', createdAt: row.at,
      evidence: { snapshot: structuredClone(row.snapshot), finding: row.finding, assessment: row.assessment },
      recommendation: 'Check the goal', impact: { summary: 'One new direction' } })
  }
  function job(id, changes = {}) {
    return put('job', key('job') + ':' + id, { id, ticketId, assignmentId: 'a', generation: 'g1', environmentId: 'local',
      command: 'private-command', state: 'exited', startedAt: 50, finishedAt: 90, exitCode: 1, output: 'private-output', ...changes })
  }
  return { put, read, propose, observe, job, ticket, assignment, intent, storage, config, client, options, observation }
}

test('equal durations distinguish a real wait, repeated job failures and a suppressed supervision proposal', async () => {
  const waiting = fixture()
  waiting.ticket.constraint = { kind: 'waiting-human', attentionId: 'question' }
  waiting.observe('normal-wait', { waiting: true })
  const failed = fixture()
  failed.observe('loop')
  failed.job('one')
  failed.job('two', { finishedAt: 99 })
  failed.job('old', { generation: 'g0' })
  failed.job('elsewhere', { environmentId: 'other' })
  failed.job('different', { command: 'different' })
  failed.job('cancelled', { state: 'cancelled' })
  const wait = (await waiting.read()).diagnostics
  const loop = (await failed.read()).diagnostics
  assert.equal(wait.diagnosis.at, loop.diagnosis.at)
  assert.equal(wait.diagnosis.finding, 'normal-wait')
  assert.equal(wait.next, 'answer')
  assert.equal(loop.diagnosis.finding, 'loop')
  assert.equal(loop.repeatedExecution.kind, 'repeated-failure')
  assert.equal(loop.repeatedExecution.failures, 2)
  assert.deepEqual(loop.repeatedExecution.jobs.map(job => job.id), ['two', 'one'])
  assert.doesNotMatch(JSON.stringify(loop), /private-/u)
  failed.job('success', { finishedAt: 102, exitCode: 0 })
  assert.equal((await failed.read()).diagnostics.repeatedExecution.kind, 'repeated')
  const suppressed = fixture()
  suppressed.observe('duplicate')
  assert.equal((await suppressed.read()).diagnostics.repeatedExecution.kind, 'unavailable')
})

test('the most recent valid progress survives sparse observations, while direction changes retire previous evidence', async () => {
  const { observe, read, ticket, put, assignment } = fixture()
  assert.equal((await read()).diagnostics.diagnosis.finding, 'unknown')
  observe('no-progress')
  assert.equal((await read()).diagnostics.diagnosis.finding, 'no-progress')
  observe('budget-exhausted', { lastReport: undefined }, 110)
  const prior = (await read()).diagnostics
  assert.equal(prior.diagnosis.finding, 'budget-exhausted')
  assert.equal(prior.history.length, 2)
  assert.equal(prior.diagnosis.progress.reportId, 'report')
  assert.equal(prior.diagnosis.progress.evidence, 'Worker checked both drafts')
  ticket.directionVersion++
  const revised = (await read()).diagnostics
  assert.equal(revised.diagnosis.finding, 'unknown')
  assert.equal(revised.diagnosis.progress, undefined)
  assert.equal(revised.history[0].current, false)
  put('report', ticketId, { ticketId, id: 'new', assignmentId: assignment.id, sessionId: assignment.sessionId,
    directionVersion: ticket.directionVersion, createdAt: 150, evidence: 'New report' })
  assert.equal((await read()).diagnostics.diagnosis.progress.reportId, 'new')
})

test('supervision is scoped to a live proposal, current policy, version, execution and authority', async () => {
  const { propose, read, config, observe, assignment, intent } = fixture()
  const proposal = propose()
  const view = await read()
  const { diagnostics } = view
  assert.equal(diagnostics.controlRevision, view.revision)
  assert.equal(diagnostics.diagnosis.finding, 'deviation')
  assert.equal(diagnostics.next, 'decision')
  assert.equal(diagnostics.proposals[0].canDecide, true)
  assert.deepEqual(diagnostics.proposals[0].target, { ...target, generation: 'g1', assignmentId: 'a', directionVersion: 2 })
  assert.equal((await read({ canCommand: false })).diagnostics.proposals[0].unavailable, 'permission')
  config.revision++
  assert.equal((await read()).diagnostics.proposals[0].unavailable, 'stale')
  config.revision--
  assignment.generation = 'g2'
  assert.equal((await read()).diagnostics.proposals[0].canDecide, false)
  assignment.generation = 'g1'
  intent.reason = 'worker-idle'
  assert.equal((await read()).diagnostics.proposals[0].canDecide, false)
  intent.reason = 'worker-running'
  proposal.evidence.snapshot.unknownEffects = 1
  assert.equal((await read()).diagnostics.proposals[0].canDecide, false)
  proposal.evidence.snapshot.unknownEffects = 0
  observe('normal', { progressFingerprint: 'new evidence' }, 120)
  assert.equal((await read()).diagnostics.proposals[0].unavailable, 'stale')
})

test('a persisted requester revocation immediately removes the decision path even with local stop permission', async () => {
  const { read, put, propose } = fixture()
  propose()
  const before = await read()
  const policy = put('policy-state', key('policy-state', 'local'), { configuration: { allowedRequesterIds: ['someone-else'] } })
  const { diagnostics, permissions } = await read()
  assert.equal(permissions.stop, true)
  assert.equal(diagnostics.canDecide, false)
  assert.equal(diagnostics.blocked, 'permission')
  assert.equal(diagnostics.proposals[0].unavailable, 'permission')
  assert.equal(diagnostics.proposals[0].canDecide, false)
  assert.notEqual(diagnostics.next, 'decision')
  assert.notEqual(diagnostics.revision, before.diagnostics.revision)
  policy.configuration.allowedRequesterIds.push('owner')
  assert.equal((await read()).diagnostics.next, 'decision')
  assert.equal((await read({ canCommand: false })).diagnostics.canDecide, false)
})

test('a superseded proposal stays historical after later observations repeat the original evidence', async () => {
  const { read, propose, observe, observation } = fixture()
  propose()
  observation.lastProposalId = 'replacement'
  observe('duplicate', {}, 120)
  const { diagnostics } = await read()
  assert.equal(diagnostics.proposals[0].unavailable, 'stale')
  assert.equal(diagnostics.proposals[0].canDecide, false)
})

test('a decision from another window closes the original proposal without changing the work control revision', async () => {
  const { read, propose, storage } = fixture()
  const proposal = propose()
  const previous = await read()
  const supervisor = new Supervisor({ storage, instanceId, actorId: 'owner', engine: {} })
  const decision = { commandId: 'decide', proposalId: proposal.id, decision: 'reject' }
  await supervisor.decide(decision)
  assert.equal((await supervisor.decide(decision)).status, 'rejected')
  const latest = await read()
  assert.equal(latest.revision, previous.revision)
  assert.notEqual(latest.diagnostics.revision, previous.diagnostics.revision)
  assert.equal(latest.diagnostics.proposals[0].status, 'rejected')
  assert.equal(latest.diagnostics.proposals[0].unavailable, 'closed')
  assert.equal(latest.diagnostics.proposals[0].canDecide, false)
})

test('an unresolved outcome requires verification and a manual stop remains in effect on every read', async () => {
  const { read, put, propose, ticket, job } = fixture()
  propose()
  job('unconfirmed', { state: 'unknown' })
  const unknown = await read()
  assert.equal(unknown.diagnostics.blocked, 'unknown')
  assert.equal(unknown.diagnostics.next, 'receipts')
  assert.equal(unknown.diagnostics.proposals[0].canDecide, false)
  ticket.constraint = { kind: 'stopped', stopId: 'stop' }
  put('stop-head', key('stop-head'), { stopId: 'stop' })
  put('stop-state', 'stop', { id: 'stop', instanceId, ticketId, assignmentId: 'a', state: 'stopping', requestedAt: 120 })
  for (let count = 0; count < 2; count++) {
    const view = await read()
    assert.equal(view.diagnostics.diagnosis.finding, 'stopped')
    assert.equal(view.diagnostics.proposals[0].unavailable, 'stopped')
    assert.equal(view.diagnostics.next, 'stop-protected')
    assert.equal(view.permissions.resume, false)
    assert.equal(view.permissions.retry, false)
  }
})

test('Host inspection, automatic reconciliation and proposals stay separate and remote reads omit local details', async () => {
  const { propose, read, put, observation, client } = fixture()
  propose()
  observation.last.reconciliation = { kind: 'remote-work', result: { raw: 'private-check' } }
  const budget = { used: 3, max: 3, windowMs: 1000 }
  const last = { id: 'restart', instanceId, at: 90, kind: 'recovered', action: 'restart', result: 'recovered',
    detail: 'Host recovered', observation: { raw: 'private-observation' }, budget }
  put('watchdog-state', key('watchdog-state', instanceId), { instanceId, last, history: [last] })
  put('supervisor-run', 'product-supervisor', { last: { at: 101, status: 'budget-exhausted', budget } })
  const local = (await read()).diagnostics
  assert.equal(local.faults.history.length, 1)
  assert.equal(local.faults.history[0].scope, 'host')
  assert.deepEqual(local.inspection.budget, budget)
  assert.equal(local.recoveries[0].status, 'checked')
  assert.equal(local.proposals.length, 1)
  assert.doesNotMatch(JSON.stringify(local), /private-/u)
  const remote = { remote: true, clientId: client.id }
  const limited = (await read(remote)).diagnostics
  assert.equal(limited.restricted, true)
  assert.equal(limited.canDecide, false)
  assert.deepEqual(limited.proposals, [])
  assert.deepEqual(limited.faults.history, [])
  assert.doesNotMatch(JSON.stringify(limited), /proof|Recorded reason|both drafts|private-|Host recovered/u)
  client.revokedAt = 110
  await assert.rejects(read(remote), { code: 'CLIENT_REVOKED' })
})
