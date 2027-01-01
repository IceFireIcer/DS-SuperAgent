import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export * from './result-review.ts'
  export * from './result-adjustment.ts'
  export { Execution } from './execution.ts'
  export { recordWorkCheckpoint } from './work-checkpoints.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?result-review', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { Execution, readResultReview, readResultReviewSummary, recordResultCheck, resultCheckEvidence, resultCriteria,
  recordWorkCheckpoint, personalReviews, confirmResultIn, reviewWithAdjustments, prepareAdjustment,
  recordAdjustment, adjustmentReceipt, linkAdjustment, adjustmentOrigin } =
  await import(entry).finally(() => loader.deregister())

const instanceId = 'product'
const main = { instanceId, conversationId: 'main', mainId: 'owner' }
const link = { workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' }
const address = { ...main, ...link, intake: 'accepted' }
const source = { kind: 'desktop', sourceInstanceId: 'desktop', actorId: 'user' }
const key = (kind, id) => `${JSON.stringify([kind, link.ticketId])}:${id}`

function artifact(path = 'archive.zip', bytes = 42, sha256 = 'a'.repeat(64)) {
  return { path, bytes, sha256, reference: { kind: 'artifact', id: `file:sha256:${sha256}`, path, bytes, sha256,
    environmentKind: 'local', environmentId: 'lab', environmentFingerprint: 'private-reference' } }
}

function officeCheck(file, overrides = {}) {
  return { before: structuredClone(file), current: structuredClone(file), check: { operation: 'check', input: file.path,
    cancelled: false, truncated: false, exitCode: 0, stdout: JSON.stringify({ ok: true, data: { findings: [] } }), ...overrides } }
}

function fixture() {
  const assignment = { id: 'run', generation: 'g1', sessionId: 'session', ticketId: 'ticket', state: 'ended',
    environment: { id: 'lab', kind: 'local', root: 'C:\\lab' } }
  const report = { id: 'r1', ticketId: 'ticket', kind: 'ready', assignmentId: assignment.id, sessionId: assignment.sessionId,
    directionVersion: 1, createdAt: 10, result: 'Export ready', evidence: 'Worker statement',
    artifacts: [artifact()],
    toolFacts: [{ tool: 'run_command', outcome: 'success', output: { text: 'private-output' } }] }
  const tables = {
    'main-state': { main },
    'work-brief': { brief: { instanceId, id: 'brief', mainId: main.mainId, mainSessionId: 'original', sourceEventId: 'event',
      authorization: { ...source, kind: 'authorized-main-actor' } } },
    'work-split': { brief: { workBriefId: 'brief', itemIds: ['item'], sourceEventId: 'event', fingerprint: 'split' } },
    'work-item': { item: { id: 'item', workBriefId: 'brief', sourceEventId: 'event', goal: 'Export',
      acceptanceCriteria: '- [x] Opens\n- [ ] Matches the manifest' } },
    'work-receipt': { item: { ...link, status: 'accepted' } },
    'work-ticket': { ticket: link }, 'work-item-ticket': { item: link },
    ticket: { ticket: { instanceId, id: 'ticket', triggerId: 'trigger', mandateId: 'mandate', state: 'open', directionVersion: 1 } },
    trigger: { trigger: { instanceId, id: 'trigger', source, eventId: 'event', text: 'Export' } },
    mandate: { mandate: { instanceId, id: 'mandate', decisionId: 'decision' } },
    decision: { decision: { instanceId, id: 'decision', triggerId: 'trigger', outcome: 'accept' } },
    intent: { ticket: { instanceId, ticketId: 'ticket', state: 'ready', reason: 'ready-report' } },
    assignment: { ticket: assignment }, report: { ticket: report },
    'report-history': { [key('report-history', report.id)]: structuredClone(report) }, job: {}, preview: {},
  }
  const reads = []
  const tx = {
    instanceId,
    async get(kind, id) {
      reads.push(kind)
      return structuredClone(tables[kind]?.[id])
    },
    async insert(kind, id, value) {
      tables[kind] ??= {}
      assert.equal(tables[kind][id], undefined)
      tables[kind][id] = structuredClone(value)
    },
    async replace(kind, id, value) {
      if (tables[kind]?.[id] === undefined) return false
      tables[kind][id] = structuredClone(value)
      return true
    },
    async remove(kind, id) {
      if (tables[kind]?.[id] === undefined) return false
      return delete tables[kind][id]
    },
    async scan(kind, { limit, after = '' }) {
      reads.push(kind)
      const ids = Object.keys(tables[kind] ?? {}).filter(id => id > after).sort()
      const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(tables[kind][id]) }))
      return { items, ...(ids.length > limit ? { cursor: items.at(-1).id } : {}) }
    },
  }
  const deliveries = []
  const access = { remote: false, canReadTicket: row => !row.hidden, deliveries: { list: async () => deliveries } }
  const read = (patch = {}) => readResultReview(tx, { ...address, ...patch }, access)
  const summary = () => readResultReviewSummary(tx, address, access)
  function job(id, extra = {}) {
    const record = { id, ticketId: 'ticket', assignmentId: assignment.id, generation: assignment.generation,
      environmentId: 'lab', command: `check ${id}`, state: 'running', startedAt: 11, ...extra }
    tables.job[key('job', id)] = record
    return record
  }
  function check(review, index, jobId, patch = {}) {
    return recordResultCheck(tx, { ...main, ...review.version, criterionId: review.criteria[index].id,
      assignmentId: assignment.id, generation: assignment.generation, jobId, decision: 'Run the check', reason: 'Verify export', ...patch }, access)
  }
  async function record(officeChecks = []) {
    const current = tables.report.ticket
    tables['report-history'][key('report-history', current.id)] = structuredClone(current)
    const checkpoint = await recordWorkCheckpoint(tx, { ticketId: 'ticket', stage: 'completed', eventId: current.id,
      assignmentId: current.assignmentId, decision: current.result, evidence: [current.evidence] })
    await recordResultCheck(tx, { report: current, checkpoint, officeChecks })
    return checkpoint
  }
  return { tables, tx, access, deliveries, read, reads, summary, check, job, report, record }
}

test('adjustments use the live Ticket, recheck references on commit and recover the original receipt after a direction change', async () => {
  const { tx, access, tables } = fixture()
  access.personal = personalReviews('desktop', 'user')
  const review = await reviewWithAdjustments(tx, address, access)
  assert.equal(review.adjustment.route, 'direction')
  const criterion = review.adjustment.references.find(row => row.kind === 'criterion')
  const lookup = { ...main, ...link, commandId: 'adjust' }
  const request = { ...lookup, ...review.version, request: 'Correct the title', route: 'direction', referenceIds: [criterion.id] }
  const prepared = await prepareAdjustment(tx, request, access)
  assert.equal(prepared.direction.expectedGeneration, 'g1')
  assert.ok(prepared.direction.text.includes(criterion.label))
  tables['work-item'].item.acceptanceCriteria = 'Different criteria'
  await assert.rejects(recordAdjustment(tx, prepared, request, access, 'message', 2), { code: 'WORK_VERSION_CHANGED' })
  assert.equal((await adjustmentReceipt(tx, lookup, access)).status, 'missing')
  tables['work-item'].item.acceptanceCriteria = '- [x] Opens\n- [ ] Matches the manifest'
  await recordAdjustment(tx, prepared, request, access, 'message', 2)
  tables.ticket.ticket.directionVersion++
  const saved = await adjustmentReceipt(tx, lookup, access)
  assert.equal(saved.receipt.messageId, 'message')
  assert.equal(saved.receipt.workBriefId, undefined)
  assert.deepEqual((await reviewWithAdjustments(tx, address, access)).adjustment.history, [saved.receipt])
  await assert.rejects(adjustmentReceipt(tx, { ...request, request: 'Other' }, access), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(adjustmentReceipt(tx, lookup, { ...access, remote: true }), { code: 'SOURCE_NOT_AUTHORIZED' })
  tables.trigger.trigger.hidden = true
  await assert.rejects(adjustmentReceipt(tx, lookup, access), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('completed work links in both directions only after Main creates the actual follow-up brief', async () => {
  const { tx, tables, access } = fixture()
  access.personal = personalReviews('desktop', 'user')
  tables.ticket.ticket.state = 'ended'
  const review = await reviewWithAdjustments(tx, address, access)
  assert.equal(review.adjustment.route, 'main')
  const evidence = review.adjustment.references.find(row => row.kind === 'evidence')
  const request = { ...main, ...review.version, commandId: 'redo', request: 'Change the title', route: 'main', referenceIds: [evidence.id] }
  await assert.rejects(prepareAdjustment(tx, { ...request, route: 'direction' }, access), { code: 'WORK_VERSION_CHANGED' })
  const question = await prepareAdjustment(tx, { ...request, route: 'question' }, access)
  assert.match(question.input.text, /without starting work/)
  const prepared = await prepareAdjustment(tx, request, access)
  assert.ok(prepared.input.text.includes(evidence.label))
  await recordAdjustment(tx, prepared, request, access, 'msg', 7)
  assert.equal((await adjustmentReceipt(tx, request, access)).receipt.workBriefId, undefined)
  const brief = { ...tables['work-brief'].brief, id: 'next', mainMessageId: 'msg' }
  tables['work-brief'].next = brief
  await linkAdjustment(tx, brief)
  assert.equal((await adjustmentReceipt(tx, request, access)).receipt.workBriefId, 'next')
  const detail = { ...main, messageId: 'msg', workBriefId: 'next', workItemId: 'next' }
  const origin = await adjustmentOrigin(tx, detail, access)
  assert.equal(origin.workItemId, 'item')
  assert.equal(origin.resultVersion, review.version.resultVersion)
  tables.trigger.trigger.hidden = true
  assert.equal(await adjustmentOrigin(tx, detail, access), undefined)
})

async function runReportTurn({ tables, tx }, prepared, submit) {
  delete tables.report.ticket
  tables['report-history'] = {}
  tables.assignment.ticket.state = 'running'
  Object.assign(tables.intent.ticket, { state: 'running', reason: 'worker-running' })
  const storage = { transaction: async (id, operation) => { assert.equal(id, instanceId); return operation(tx) } }
  const root = process.cwd()
  tables.assignment.ticket.environment.root = root
  const environment = { kind: 'local', authorize() {}, config: { id: 'lab', root, permissions: ['read', 'command'],
    commands: { verify: {}, office: {} }, skillsPath: 'skills' },
    prepare: async () => ({ cwd: root, sanitize: text => text, ...prepared }) }
  let turnError
  const sessions = { run: async ({ tools, signal, sessionId }) => {
    const invoke = (name, args) => tools.find(tool => tool.name === name).execute(args, signal)
    try { await submit(invoke) } catch (error) { turnError = error }
    return { sessionId, events: [], status: 'idle' }
  } }
  const execution = new Execution(storage, instanceId, { enqueue: async () => {} }, sessions, {}, {}, {},
    [source.actorId], [environment], undefined, undefined, undefined, undefined, {}, { bindWorkerTool: tool => tool }, {})
  await execution.runTurn({ ticketId: link.ticketId, assignment: tables.assignment.ticket, trigger: tables.trigger.trigger,
    environment, turnId: 'turn', directionVersion: tables.ticket.ticket.directionVersion, mandateId: tables.ticket.ticket.mandateId,
    cause: 'launch', profile: { skills: [] }, configuration: {}, bindings: [], workItemId: link.workItemId })
  if (turnError) throw turnError
  assert.equal(tables.intent.ticket.reason, 'ready-report')
}

test('report_ready records file values before the Worker turn commits and projects them only after it commits', async () => {
  const work = fixture()
  const { tables, read, summary } = work
  tables['work-item'].item.acceptanceCriteria = '- bytes(archive.zip) = 42\n- bytes(archive.zip) = 40\n- All tests pass'
  await runReportTurn(work, {
    invoke: async () => ({ exitCode: 0, cancelled: false, truncated: false, stdout: 'All tests pass' }),
    artifact: async path => artifact(path),
  }, async invoke => {
    await invoke('run_command', { name: 'verify' })
    const id = await invoke('report_ready', { result: 'All tests pass', evidence: 'The archive is 40 bytes', artifacts: 'archive.zip' })
    const proof = Object.values(tables['work-checkpoint']).find(row => row.measurements)
    assert.equal(proof.reportId, id)
    assert.deepEqual(proof.measurements.map(row => [row.expected, row.observed]), [[42, 42], [40, 42]])
    assert.equal((await summary()).passed, 0)
  })
  const review = await read()
  assert.deepEqual(review.summary, await summary())
  assert.equal(review.summary.passed, 1)
  assert.deepEqual(review.criteria.map(row => row.status), ['passed', 'failed', 'unverified'])
  assert.equal(review.criteria[1].latest.measurement.observed, 42)
  assert.equal(review.criteria[1].latest.reportId, tables.report.ticket.id)
})

test('report_ready binds only the final structured Office check per file and replay cannot replace its evidence', async () => {
  const work = fixture()
  const { tables, read, summary } = work
  const files = ['notes.docx', 'other.docx']
  tables['work-item'].item.acceptanceCriteria = files.map(path => `- Office check(${path})`).join('\n')
  const calls = []
  let phase = 'worker'
  await runReportTurn(work, {
    artifact: async path => { calls.push(`read ${path}`); return artifact(path) },
    invoke: async (name, { input }) => {
      assert.equal(name, 'run_office')
      calls.push(`check ${input}`)
      const valid = phase === 'worker' || (phase === 'final' ? input === files[0] : input === files[1])
      return officeCheck(artifact(input), valid ? { stderr: 'private-diagnostics' } : { stdout: 'success' }).check
    },
  }, async invoke => {
    for (const input of files) await invoke('run_office', { operation: 'check', input })
    const args = { result: 'Both passed', evidence: 'Both passed', artifacts: files.join('\n') }
    phase = 'final'
    const id = await invoke('report_ready', args)
    assert.deepEqual(calls.slice(2), files.flatMap(path => [`read ${path}`, `check ${path}`, `read ${path}`]))
    const records = structuredClone(tables['work-checkpoint'])
    const proofs = Object.values(records).filter(row => row.measurements)
    assert.equal(proofs.length, 1)
    assert.equal(proofs[0].reportId, id)
    assert.deepEqual(proofs[0].measurements.map(row => [row.kind, row.path, row.observed]), [['office', files[0], 0]])
    assert.doesNotMatch(JSON.stringify(records), /stdout|private-diagnostics|private-reference/u)
    assert.equal((await read()).criteria.every(row => row.history.length === 0), true)
    phase = 'replay'
    assert.equal(await invoke('report_ready', args), id)
    assert.deepEqual(tables['work-checkpoint'], records)
  })
  const review = await read()
  assert.deepEqual(review.summary, await summary())
  assert.deepEqual(review.criteria.map(row => row.status), ['passed', 'unverified'])
  const { latest } = review.criteria[0]
  assert.equal(latest.decisionId, 'decision')
  assert.equal(latest.resultVersion, review.version.resultVersion)
  assert.equal(latest.reportId, tables.report.ticket.id)
  assert.equal(tables['work-checkpoint'][latest.checkpointId].stage, 'completed')
  assert.doesNotMatch(JSON.stringify(review), /private-diagnostics|private-reference/u)
})

test('a changed Word file aborts the report and an in-turn retry gets fresh Office evidence', async () => {
  const work = fixture()
  const { tables, read } = work
  tables['work-item'].item.acceptanceCriteria = '- Office check(notes.docx)'
  let reads = 0
  await runReportTurn(work, {
    invoke: async (_, { input }) => officeCheck(artifact(input)).check,
    artifact: async path => {
      if (path === 'changing.docx' && ++reads === 2) return artifact(path, 42, 'b'.repeat(64))
      return artifact(path)
    },
  }, async invoke => {
    for (const input of ['notes.docx', 'changing.docx']) await invoke('run_office', { operation: 'check', input })
    const args = { result: 'Ready', evidence: 'Checked', artifacts: 'notes.docx\nchanging.docx' }
    await assert.rejects(invoke('report_ready', args), { code: 'REFERENCE_STALE' })
    assert.equal(tables.report.ticket, undefined)
    assert.deepEqual(tables['report-history'], {})
    assert.equal(tables['work-checkpoint'], undefined)
    await invoke('report_ready', { ...args, artifacts: 'notes.docx' })
  })
  const review = await read()
  assert.equal(review.summary.verification, 'passed')
  assert.equal(review.criteria[0].history.length, 1)
  assert.deepEqual(review.report.artifacts.map(file => file.path), ['notes.docx'])
})

test('pre-existing report checkpoints can prove a file value but cannot recover a final Office check from tool logs', async () => {
  const { tx, tables, report, read, summary } = fixture()
  tables['work-item'].item.acceptanceCriteria = `- ${'a'.repeat(64)}  archive.zip\n- Office check(notes.docx)`
  const word = artifact('notes.docx')
  report.artifacts.push(word)
  report.toolFacts.push({ tool: 'run_office', outcome: 'success', output: officeCheck(word).check })
  tables['report-history'][key('report-history', report.id)] = structuredClone(report)
  await recordWorkCheckpoint(tx, { ticketId: report.ticketId, stage: 'completed', eventId: report.id,
    assignmentId: report.assignmentId, decision: report.result, evidence: [report.evidence] })
  const snapshot = structuredClone(tables)
  const review = await read()
  assert.deepEqual(review.summary, await summary())
  assert.deepEqual(review.criteria.map(row => row.status), ['passed', 'unverified'])
  assert.deepEqual(review.tests, [])
  assert.deepEqual(tables, snapshot)
  Object.values(tables['work-checkpoint']).find(row => row.fingerprint).fingerprint = 'changed'
  assert.equal((await summary()).passed, 0)
  assert.equal((await read()).history, 'partial')
})

test('received report, tool success, pending test, receipts and private confirmation remain independent', async () => {
  const { read, summary, deliveries, access, tx, tables, job, check } = fixture()
  const receipt = { instanceId, ticketId: 'ticket', directionVersion: 1, reportId: 'r1', purpose: 'result', destination: source }
  deliveries.push({ ...receipt, id: 'sent', state: 'sent', sequence: 1 }, { ...receipt, id: 'unknown', state: 'unknown', sequence: 2 },
    { ...receipt, id: 'earlier', state: 'sent', sequence: 3, reportId: 'r0' },
    { ...receipt, id: 'redirect', state: 'sent', sequence: 4 },
    { ...receipt, id: 'redirect', state: 'sent', sequence: 5, destination: { ...source, actorId: 'other' } })
  const initial = await read()
  assert.deepEqual(initial.criteria.map(row => row.text), ['Opens', 'Matches the manifest'])
  assert.equal(initial.summary.passed, 0)
  assert.equal(initial.summary.total, 2)
  assert.equal(initial.personal.status, 'unavailable')
  job('ordinary', { state: 'exited', exitCode: 0, finishedAt: 12 })
  await recordWorkCheckpoint(tx, { ticketId: 'ticket', stage: 'progress', pending: ['ordinary'], evidence: ['ordinary'] })
  job('pending')
  await check(initial, 0, 'pending')
  access.personal = { userId: 'user', read: async () => ({ ...initial.version, userId: 'user', confirmedAt: 23 }) }
  const before = structuredClone(tables)
  const current = await read()
  assert.deepEqual(current.summary, await summary())
  assert.deepEqual(current.deliveries.map(row => row.state), ['sent', 'unknown'])
  assert.equal(current.personal.status, 'confirmed')
  assert.equal(current.report.tools[0].outcome, 'success')
  assert.equal(current.tests[0].status, 'unverified')
  assert.equal(current.tests[0].exitCode, 0)
  assert.equal(current.criteria[0].latest.state, 'running')
  assert.equal(current.summary.verification, 'unverified')
  assert.doesNotMatch(JSON.stringify(current), /private-reference|private-output|redirect/u)
  assert.deepEqual(tables, before)
  access.personal.userId = 'other'
  access.canReadDelivery = async row => row.id === 'unknown'
  const other = await read()
  assert.equal(other.personal.status, 'pending')
  assert.deepEqual(other.deliveries.map(row => row.state), ['unknown'])
})

test('Host observations join the accepted work, decision and exact report once the ready intent commits', async () => {
  const { tables, read, report, record, summary, access } = fixture()
  const word = artifact('notes.docx', 512, 'b'.repeat(64))
  report.artifacts.push(word)
  tables['work-item'].item.acceptanceCriteria = [
    `- SHA-256 (archive.zip) = ${'a'.repeat(64)}`, '- bytes(archive.zip) = 43', '- Office check(notes.docx)',
    '- [x] All charts are accurate', '- bytes(other.zip) = 42', '- bytes(archive.zip) = 42 and opens',
  ].join('\n')
  Object.assign(tables.intent.ticket, { state: 'running', reason: 'worker-running' })
  tables.assignment.ticket.state = 'running'
  const checks = [officeCheck(word, { stderr: 'private-stderr' })]
  const saved = await record(checks)
  const before = structuredClone(tables['work-checkpoint'])
  assert.equal((await record(checks)).id, saved.id)
  assert.deepEqual(tables['work-checkpoint'], before)
  assert.doesNotMatch(JSON.stringify(before), /private-stderr|private-reference|private-output|stdout/u)
  const pending = await read()
  assert.equal(pending.summary.passed, 0)
  assert.equal(pending.criteria.every(row => row.history.length === 0), true)
  Object.assign(tables.intent.ticket, { state: 'ready', reason: 'ready-report' })
  tables.assignment.ticket.state = 'ended'
  const snapshot = structuredClone(tables)
  const review = await read()
  assert.deepEqual(review.summary, await summary())
  assert.deepEqual(review.criteria.map(row => row.status), ['passed', 'failed', 'passed', 'unverified', 'unverified', 'unverified'])
  assert.equal(review.summary.total, 6)
  assert.equal(review.summary.passed, 2)
  assert.equal(review.summary.verification, 'failed')
  const latest = review.criteria[1].latest
  assert.equal(latest.checkpointId, saved.id)
  assert.equal(latest.decisionId, 'decision')
  assert.equal(latest.mandateId, 'mandate')
  assert.equal(latest.reportId, report.id)
  assert.equal(latest.resultVersion, review.version.resultVersion)
  assert.equal(latest.directionVersion, 1)
  assert.equal(latest.generation, 'g1')
  assert.equal(latest.at, saved.createdAt)
  assert.deepEqual(latest.measurement, { kind: 'bytes', path: 'archive.zip', sha256: 'a'.repeat(64), expected: 43, observed: 42 })
  assert.equal(review.criteria[2].latest.measurement.observed, 0)
  assert.doesNotMatch(JSON.stringify(review), /private-stderr|private-reference|private-output|stdout/u)
  assert.deepEqual(tables, snapshot)
  access.remote = true
  assert.doesNotMatch(JSON.stringify(await read()), /"measurement"|"decisionId"|"checkpointId"|"resultVersion"/u)
  access.remote = false
  tables.trigger.trigger.hidden = true
  await assert.rejects(read(), { code: 'NOT_FOUND' })
})

test('the last Office package check needs structured findings and the same file on both reads', async () => {
  const file = artifact('notes.docx')
  const invalid = [undefined, officeCheck(file, { stdout: 'passed' }), officeCheck(file, { stdout: '{"ok":true}' }),
    officeCheck(file, { input: 'other.docx' }), officeCheck(file, { truncated: true }), officeCheck(file, { cancelled: true }),
    officeCheck(file, { exitCode: 1 }), { ...officeCheck(file), before: artifact('notes.docx', 1) },
    { ...officeCheck(file), before: artifact('notes.docx', 42, 'b'.repeat(64)) }]
  for (const check of invalid) {
    const { tables, report, record, read } = fixture()
    tables['work-item'].item.acceptanceCriteria = '- Office check(notes.docx)'
    report.artifacts = [file]
    report.toolFacts.push({ tool: 'run_office', outcome: 'success', output: officeCheck(file).check })
    report.evidence = 'Office check(notes.docx) passed'
    await record(check ? [check] : [])
    assert.equal((await read()).criteria[0].status, 'unverified')
  }
})

test('a final Office check without an exact declaration stays outside the acceptance count', async () => {
  const { report, record, read, summary } = fixture()
  const file = artifact('notes.docx')
  report.artifacts = [file]
  const saved = await record([officeCheck(file)])
  const review = await read()
  assert.deepEqual(review.summary, await summary())
  assert.equal(review.summary.passed, 0)
  assert.equal(review.summary.verification, 'unverified')
  assert.equal(review.tests.length, 1)
  assert.equal(review.tests[0].measurement.kind, 'office')
  assert.equal(review.tests[0].checkpointId, saved.id)
  assert.equal(review.tests[0].reportId, report.id)
  assert.equal(review.tests[0].status, 'passed')
})

test('a foreign or ambiguous file, an edited receipt and a missing source cannot certify a condition', async () => {
  const { tables, report, record, read, summary } = fixture()
  tables['work-item'].item.acceptanceCriteria = '- bytes(archive.zip) = 42'
  const foreign = artifact()
  foreign.reference.environmentId = 'other'
  for (const files of [[foreign], [artifact(), artifact()], [{ ...artifact(), reference: undefined }]]) {
    report.artifacts = files
    await record()
    assert.equal((await summary()).verification, 'unverified')
  }
  report.artifacts = [artifact()]
  await record()
  assert.equal((await summary()).verification, 'passed')
  const proof = Object.values(tables['work-checkpoint']).find(row => row.measurements)
  proof.measurements[0].observed = 5
  assert.equal((await read()).history, 'partial')
  assert.equal((await summary()).verification, 'unverified')
  proof.measurements[0].observed = 42
  tables.decision.decision.triggerId = 'other'
  assert.equal((await read()).summary.passed, 0)
  tables.decision.decision.triggerId = 'trigger'
  delete tables['report-history'][key('report-history', 'r1')]
  assert.equal((await summary()).verification, 'unverified')
  assert.equal((await read()).history, 'partial')
})

test('a retained root and a paired device bind the observation to the original execution environment', async () => {
  const cases = [
    [{ fingerprint: 'folder' }, { environmentFingerprint: 'local:folder' }, true],
    [{ fingerprint: 'folder' }, { environmentFingerprint: 'local:other' }, false],
    [{ kind: 'remote', deviceId: 'pc', deviceIncarnation: 'v1' }, { environmentKind: 'remote', deviceId: 'pc',
      deviceIncarnation: 'v1', environmentFingerprint: 'device:pc:v1' }, true],
    [{ kind: 'remote', deviceId: 'pc', deviceIncarnation: 'v1' }, { environmentKind: 'remote', deviceId: 'pc',
      deviceIncarnation: 'v2', environmentFingerprint: 'device:pc:v2' }, false],
  ]
  for (const [world, reference, verified] of cases) {
    const { tables, report, record, read } = fixture()
    tables['work-item'].item.acceptanceCriteria = 'bytes(archive.zip) = 42'
    Object.assign(tables.assignment.ticket.environment, world)
    Object.assign(report.artifacts[0].reference, reference)
    await record()
    const review = await read()
    assert.equal(review.criteria[0].status, verified ? 'passed' : 'unverified')
    assert.equal(review.summary.total, undefined)
  }
})

test('an attempt supersedes earlier measurements without treating job exits or copied checkpoint text as proof', async () => {
  const { read, job, check, summary, tables, record, tx } = fixture()
  tables['work-item'].item.acceptanceCriteria = `- bytes(archive.zip) = 42\n- SHA256(archive.zip) = ${'a'.repeat(64)}`
  await record()
  const initial = await read()
  assert.equal(initial.summary.verification, 'passed')
  job('suite', { state: 'exited', exitCode: 0, finishedAt: 90 })
  const saved = await check(initial, 0, 'suite', { decision: 'Passed' })
  assert.equal((await check(initial, 0, 'suite', { decision: 'Passed' })).id, saved.id)
  await recordWorkCheckpoint(tx, { ticketId: 'ticket', stage: 'completed', validationJobId: 'suite',
    evidence: resultCheckEvidence(initial.version, initial.criteria[1].id), decision: 'Passed' })
  const finished = await read()
  assert.deepEqual(finished.criteria.map(row => row.status), ['unverified', 'passed'])
  assert.equal(finished.criteria[1].history.length, 1)
  assert.equal(finished.criteria[0].latest.exitCode, 0)
  assert.equal(finished.tests[0].status, 'unverified')
  const retry = job('retry')
  await check(initial, 0, 'retry')
  assert.equal((await summary()).passed, 1)
  Object.assign(retry, { state: 'exited', exitCode: 1, finishedAt: 14 })
  const failed = await read()
  assert.equal(failed.summary.verification, 'unverified')
  assert.deepEqual(failed.summary, await summary())
  assert.deepEqual(failed.criteria[0].history.map(row => row.status), ['unverified', 'unverified', 'passed'])
  assert.equal(failed.criteria[0].latest.exitCode, 1)
  assert.equal(failed.criteria[0].latest.decision, 'Run the check')
  assert.equal(failed.criteria[0].latest.assignmentId, 'run')
  delete tables.job[key('job', 'retry')]
  const missing = await read()
  assert.equal(missing.history, 'partial')
  assert.equal(missing.criteria[0].status, 'unverified')
})

test('personal review converges after a lost reply and rechecks the actor and the live report on each write', async () => {
  const { read, summary, access, tables, tx, deliveries, report } = fixture()
  access.personal = personalReviews('desktop', 'user')
  const first = await read()
  const request = { ...main, ...first.version, commandId: first.confirmationId }
  const saved = await confirmResultIn(tx, request, access)
  assert.equal(saved.status, 'confirmed')
  assert.deepEqual(await confirmResultIn(tx, request, access), saved)
  assert.equal(Object.keys(tables['work-review']).length, 1)
  assert.deepEqual((await read()).personal, saved)
  assert.equal((await summary()).confirmedAt, saved.confirmedAt)
  assert.equal((await summary()).verification, first.summary.verification)
  access.personal = personalReviews('desktop', 'another')
  assert.equal((await read()).personal.status, 'pending')
  await assert.rejects(confirmResultIn(tx, request, access), { code: 'WORK_VERSION_CHANGED' })
  access.personal = personalReviews('desktop', 'user')
  await assert.rejects(confirmResultIn(tx, request, { ...access, remote: true }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(confirmResultIn(tx, request, { ...access, canReadTicket: () => false }))
  tables.ticket.ticket.directionVersion = 2
  tables.report.ticket = { ...report, id: 'r2', result: 'Replacement', directionVersion: 2 }
  tables['report-history'][key('report-history', 'r1')].createdAt = 500
  await assert.rejects(confirmResultIn(tx, request, access), { code: 'WORK_VERSION_CHANGED' })
  const latest = await read()
  assert.equal(latest.personal.status, 'pending')
  assert.equal(latest.previousReports[0].confirmedAt, saved.confirmedAt)
  assert.equal((await summary()).confirmedAt, undefined)
  assert.equal(Object.keys(tables['work-review']).length, 1)
  assert.equal(deliveries.length, 0)
})

test('result changes and new directions expire old proof, even if a late report has a newer timestamp', async () => {
  const { read, job, check, tables, report, access, summary, record } = fixture()
  tables['work-item'].item.acceptanceCriteria = '- bytes(archive.zip) = 42\n- Matches the manifest'
  await record()
  const first = await read()
  assert.equal(first.criteria[0].status, 'passed')
  job('proof', { state: 'exited', exitCode: 0, finishedAt: 12 })
  await check(first, 1, 'proof')
  access.personal = { userId: 'user', read: async () => ({ ...first.version, userId: 'user', confirmedAt: 14 }) }
  report.artifacts[0].reference.id = 'renewed'
  assert.equal((await read()).personal.status, 'confirmed')
  report.artifacts[0].sha256 = 'b'.repeat(64)
  const revised = await read()
  assert.notEqual(revised.version.resultVersion, first.version.resultVersion)
  assert.equal(revised.personal.status, 'pending')
  assert.equal(revised.criteria[0].status, 'expired')
  assert.equal(revised.criteria[0].history[0].status, 'passed')
  assert.equal(revised.criteria[0].history[0].current, false)
  await assert.rejects(check(first, 0, 'proof'), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(check(revised, 0, 'proof'), { code: 'WORK_VERSION_CHANGED' })
  tables.ticket.ticket.directionVersion = 2
  tables.report.ticket = { ...report, id: 'r2', directionVersion: 2, createdAt: 20 }
  tables['report-history'][key('report-history', 'r1')].createdAt = 100
  const latest = await read()
  assert.deepEqual(latest.summary, await summary())
  assert.equal(latest.report.reportId, 'r2')
  assert.equal(latest.previousReports[0].reportId, 'r1')
  assert.equal(latest.criteria[0].history[0].directionVersion, 1)
  assert.equal(latest.summary.verification, 'expired')
  await assert.rejects(read({ reportId: 'r1' }), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(read({ generation: 'g2' }), { code: 'WORK_VERSION_CHANGED' })
  tables.report.ticket = report
  assert.equal((await read()).report, undefined)
})

test('restricted reviews avoid local evidence reads, reject stale authority, previews and foreign jobs', async () => {
  const { read, check, job, access, reads, tables } = fixture()
  const local = await read()
  job('foreign', { generation: 'other' })
  job('preview')
  tables.preview[key('preview', 'preview')] = { id: 'preview' }
  for (const id of ['foreign', 'preview']) await assert.rejects(check(local, 0, id), { code: 'NOT_FOUND' })
  access.remote = true
  reads.length = 0
  const remote = await read()
  assert.equal(remote.history, 'restricted')
  assert.equal(remote.summary.total, undefined)
  assert.equal(reads.some(name => ['work-checkpoint', 'job', 'report-history', 'assignment-history'].includes(name)), false)
  assert.doesNotMatch(JSON.stringify(remote), /archive\.zip|Worker statement|Export ready|private-|resultVersion/u)
  await assert.rejects(check(local, 0, 'preview'), { code: 'SOURCE_NOT_AUTHORIZED' })
  access.remote = false
  Object.assign(tables.intent.ticket, { state: 'running', reason: 'worker-running' })
  assert.doesNotMatch(JSON.stringify(await read()), /Worker statement|Export ready/u)
  tables.trigger.trigger.hidden = true
  await assert.rejects(read(), { code: 'NOT_FOUND' })
  delete tables.trigger.trigger.hidden
  await assert.rejects(read({ mainId: 'other' }), { code: 'NOT_FOUND' })
  tables['work-item-ticket'].item = { ...link, ticketId: 'other' }
  await assert.rejects(read(), { code: 'NOT_FOUND' })
})

test('legacy unsplit prose has no progress denominator and ambiguous lists stay intact', async () => {
  const { tables, read } = fixture()
  delete tables['work-split'].brief
  tables['work-brief'].brief.acceptanceCriteria = 'Open the export and check the manifest.'
  tables['work-ticket'].ticket = { workBriefId: 'brief' }
  tables['work-receipt'].brief = { workBriefId: 'brief', ticketId: 'ticket', status: 'accepted' }
  const page = await read({ workItemId: 'brief' })
  assert.equal(page.criteria.length, 1)
  assert.equal(page.summary.total, undefined)
  assert.equal(resultCriteria('item', '1. Open\n2. Read').counted, true)
  assert.equal(resultCriteria('item', '1. Open\n3. Read').counted, false)
  assert.equal(resultCriteria('item', '- Open\nNotes').counted, false)
  assert.equal(resultCriteria('item', '').items.length, 0)
})

test('a prerequisite tracks the required report and direction within the same authorized conversation', async () => {
  const { tables, tx, read, report } = fixture()
  const prior = { workBriefId: 'brief', workItemId: 'source-data', ticketId: 'prior' }
  tables['work-split'].brief.itemIds.push(prior.workItemId)
  tables['work-item'][prior.workItemId] = { ...tables['work-item'].item, id: prior.workItemId, goal: 'Collect source data' }
  tables['work-ticket'].prior = prior
  tables['work-item-ticket'][prior.workItemId] = prior
  tables['work-receipt'][prior.workItemId] = { ...prior, status: 'accepted' }
  tables.ticket.prior = { ...tables.ticket.ticket, id: 'prior', triggerId: 'earlier', mandateId: 'previous' }
  tables.trigger.earlier = { ...tables.trigger.trigger, id: 'earlier' }
  tables.mandate.previous = { instanceId, id: 'previous', decisionId: 'accept' }
  tables.decision.accept = { instanceId, id: 'accept', triggerId: 'earlier', outcome: 'accept' }
  tables.intent.prior = { ...tables.intent.ticket, ticketId: 'prior' }
  tables.assignment.prior = { ...tables.assignment.ticket, id: 'producer', ticketId: 'prior' }
  tables.report.prior = { ...report, id: 'source-report', ticketId: 'prior', assignmentId: 'producer' }
  await recordWorkCheckpoint(tx, { ticketId: 'ticket', stage: 'plan', dependencies: ['prior'] })
  const ready = await read()
  assert.equal(ready.dependencies[0].state, 'available')
  assert.equal(ready.dependencies[0].requiredReportId, 'source-report')
  tables.ticket.prior.directionVersion++
  const changed = await read()
  assert.equal(changed.dependencies[0].state, 'changed')
  assert.equal(changed.dependencies[0].requiredVersion, 1)
  assert.equal(changed.dependencies[0].currentVersion, 2)
  tables.trigger.earlier.hidden = true
  const restricted = await read()
  assert.deepEqual(restricted.dependencies, [])
  assert.equal(restricted.history, 'partial')
  assert.doesNotMatch(JSON.stringify(restricted), /Collect source data|source-report/u)
})
