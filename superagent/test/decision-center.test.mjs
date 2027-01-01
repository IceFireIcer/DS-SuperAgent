import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { readDecisionCenter } from './decision-center.ts'
  export { readCollaborationOverview } from './collaboration-overview.ts'
  export { readWorkBoard } from './work-board.ts'
  export { markQuestionReadIn, checkQuestionIn } from './main-questions.ts'
  export { navigationScope } from './main-navigation.ts'
  export { Attentions } from './attention.ts'
  export { WorkInputs } from './work-inputs.ts'
  export { OperationPolicy } from './operation-policy.ts'
  export { Supervisor } from './supervisor.ts'
  export { Engine } from './engine.ts'
  export { CoreError } from './model.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?decision-center', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { readDecisionCenter, readCollaborationOverview, readWorkBoard, markQuestionReadIn, checkQuestionIn,
  navigationScope, Attentions, WorkInputs, OperationPolicy, Supervisor, Engine, CoreError } = await import(entry).finally(() => loader.deregister())

const instanceId = 'example'
const source = { actorId: 'member', sourceInstanceId: 'desktop' }
const head = ticketId => JSON.stringify(['attention-head', ticketId])
const proposalKey = id => JSON.stringify(['supervisor-proposal', id])

function fixture() {
  const tables = new Map()
  function table(kind) {
    if (!tables.has(kind)) tables.set(kind, new Map())
    return tables.get(kind)
  }
  function put(kind, id, value) { table(kind).set(id, value); return value }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(table(kind).get(id)) },
    async scan(kind, { after, limit }) {
      assert.ok(limit <= 100)
      assert.ok(!['session', 'assignment-history', 'report-history', 'attention'].includes(kind))
      const ids = [...table(kind).keys()].filter(id => !after || id > after).sort()
      const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(table(kind).get(id)) }))
      return { items, cursor: ids.length > limit ? items.at(-1).id : undefined }
    },
    async insert(kind, id, value) { assert.equal(table(kind).has(id), false); put(kind, id, structuredClone(value)) },
    async replace(kind, id, value) {
      if (!table(kind).has(id)) return false
      put(kind, id, structuredClone(value))
      return true
    },
  }
  let tail = Promise.resolve()
  const storage = { transaction(id, operation) {
    assert.equal(id, instanceId)
    const result = tail.then(() => operation(tx))
    tail = result.catch(() => {})
    return result
  } }
  const options = { ...source, storage, deliveries: { list: async () => [] },
    canReadTicket: trigger => trigger.source.actorId === source.actorId,
    async conversationIn(tx, id) {
      const index = await tx.get('main-conversation', id)
      const binding = await tx.get('main-state', id === 'main' ? 'main' : `main-conversation:${id}:main`)
      return { index, binding }
    } }
  const client = put('client', 'second', { id: 'second', grants: [{ instanceId, capabilities: ['read', 'command'] }] })
  const remote = { clientId: client.id, client: structuredClone(client) }
  put('client-journal', 'head', { seq: 44 })
  function work(id, conversationId = 'main') {
    const mainId = `main-${conversationId}`
    const workBriefId = `brief-${id}`
    const sourceEventId = `event-${id}`
    const ticketId = `ticket-${id}`
    const link = { workBriefId, workItemId: id, ticketId }
    put('main-conversation', conversationId, { mainId, conversationId, title: 'Same name', updatedAt: 1 })
    put('main-state', conversationId === 'main' ? 'main' : `main-conversation:${conversationId}:main`, { instanceId, mainId, conversationId })
    const brief = put('work-brief', workBriefId, { id: workBriefId, instanceId, mainId, sourceEventId,
      authorization: { kind: 'authorized-main-actor', ...source }, goal: `Check ${id}`, createdAt: 1 })
    put('work-split', workBriefId, { workBriefId, sourceEventId, itemIds: [id] })
    put('work-item', id, { id, workBriefId, sourceEventId, goal: brief.goal, createdAt: 1 })
    put('work-receipt', id, { ...link, status: 'accepted', createdAt: 1 })
    put('work-item-ticket', id, link)
    put('work-ticket', ticketId, link)
    const ticket = put('ticket', ticketId, { instanceId, id: ticketId, triggerId: id, mandateId: id, state: 'open', directionVersion: 2 })
    const trigger = put('trigger', id, { instanceId, id, source: { ...source }, eventId: sourceEventId, text: 'Request' })
    put('mandate', id, { instanceId, id, decisionId: id, scope: 'Request' })
    put('decision', id, { instanceId, id, triggerId: id, outcome: 'accept' })
    const assignment = put('assignment', ticketId, { id: `a-${id}`, generation: `g-${id}`, sessionId: `s-${id}`,
      ticketId, state: 'running', environment: { id: 'device', kind: 'local', root: 'private-root' } })
    const intent = put('intent', ticketId, { instanceId, ticketId, state: 'running', reason: 'worker-running' })
    function ask(at = 1, sequence = 1) {
      const attentionId = `${id}-${sequence}`
      ticket.constraint = { kind: 'waiting-human', attentionId, reason: `Question ${id}` }
      put('attention-head', head(ticketId), { attentionId })
      return put('attention', attentionId, { id: attentionId, instanceId, ticketId, directionVersion: ticket.directionVersion,
        assignmentId: assignment.id, sessionId: assignment.sessionId, status: 'waiting', createdAt: at, sequence,
        question: `Question ${id}`, options: ['First', 'Second'], freeText: false, destination: { ...source, eventId: sourceEventId },
        reason: 'Select an edition', impact: 'One file', evidence: 'Two editions' })
    }
    function report() {
      Object.assign(intent, { state: 'ready', reason: 'ready-report' })
      return put('report', ticketId, { id: `r-${id}`, ticketId, directionVersion: 2, kind: 'ready', createdAt: 9,
        assignmentId: assignment.id, sessionId: assignment.sessionId, result: 'Draft', artifacts: [{ path: 'private-file' }] })
    }
    function propose() {
      const snapshot = { ticketId, assignmentId: assignment.id, generation: assignment.generation, directionVersion: 2,
        stage: 'running', intentReason: 'worker-running', waiting: false, paused: false, unknownEffects: 0, unknownJobs: 0,
        lastReport: { evidence: 'Progress stalled', toolFacts: [{ output: 'private-output' }] } }
      return put('supervisor-proposal', proposalKey(id), { instanceId, ticketId, id, status: 'proposed', kind: 'correct',
        evidence: { snapshot, assessment: { reason: 'Off track' } }, impact: { summary: 'New direction' },
        fingerprint: `fp-${id}`, version: 'v1', recommendation: 'Review inputs', createdAt: 7 })
    }
    return { ticketId, ticket, trigger, brief, assignment, ask, report, propose }
  }
  const read = (request = {}, overrides = {}) => readDecisionCenter({ instanceId, ...request }, { ...options, ...overrides })
  return { read, work, tx, put, table, storage, options, client, remote }
}

const openNotice = notice => ({ focusId: notice.focusId, notice })

test('work information, failures and completion reconcile current revisions without creating decisions or replaying delivery', async () => {
  const { read, work, put, table, remote } = fixture()
  const failed = work('failed')
  const ended = work('ended')
  const running = work('running')
  const failure = { reason: 'worker-failed', state: 'pending', instanceId, ticketId: failed.ticketId,
    failure: { assignmentId: failed.assignment.id, failedAt: 20, message: 'private-failure' } }
  put('intent', failed.ticketId, failure)
  ended.ticket.state = 'ended'
  put('intent', ended.ticketId, { instanceId, ticketId: ended.ticketId, state: 'pending', reason: 'router-pending' })
  put('work-update-head', 'running', { id: 'changed', workBriefId: running.brief.id, workItemId: 'running',
    ticketId: running.ticketId, status: 'running', summary: 'private-details', createdAt: 21 })
  const poll = async () => (await read({ notices: true })).notices.items
  const notices = await poll()
  assert.equal((await read()).counts.total, 0)
  assert.deepEqual(notices.map(row => row.kind).sort(), ['completion', 'failure', 'information'])
  assert.deepEqual(await poll(), notices)
  assert.doesNotMatch(JSON.stringify(notices), /private-|ticket-/u)
  const old = notices.find(row => row.kind === 'failure')
  const current = await read(openNotice(old))
  assert.equal(current.noticeStatus, 'current')
  assert.equal(current.noticeWork.ticketId, failed.ticketId)
  assert.equal(current.noticeWork.workItemId, 'failed')
  assert.equal((await read(openNotice(old), remote)).noticeStatus, 'unavailable')
  failure.failure.failedAt++
  assert.equal((await read(openNotice(old))).noticeStatus, 'expired')
  assert.notEqual((await poll()).find(row => row.kind === 'failure').key, old.key)
  failed.trigger.source.actorId = 'other'
  assert.equal((await read(openNotice(old))).noticeStatus, 'unavailable')
  running.ticket.constraint = { kind: 'stopped' }
  assert.deepEqual((await poll()).map(row => row.kind), ['completion'])
  assert.equal(table('delivery').size, 0)
  assert.equal(table('effect').size, 0)
})

test('notification polling spans every page, keeps distinct facts and only sends opaque references in notices', async () => {
  const { read, work, remote, put } = fixture()
  for (let index = 0; index < 101; index++) work('item-' + index).ask(index + 1)
  const stalled = work('stalled').propose()
  stalled.evidence.finding = 'no-progress'
  stalled.evidence.assessment.kind = 'no-progress'
  stalled.kind = 'pause'
  work('result').report()
  const hidden = work('invisible')
  hidden.ask()
  hidden.trigger.source.actorId = 'other'
  const approval = put('operation-policy', 'approval:single', { id: 'single', operationId: 'publish',
    request: { operationId: 'publish', resource: 'private-repository', action: 'publish-pr', risk: 'high' },
    status: 'pending', fingerprint: 'fp', policyRevision: 'policy', parameterDigest: 'params', createdAt: 3 })
  put('operation-policy', 'exact:publish', approval.id)
  const local = { proposals: [stalled], approvals: [{ ...approval, stale: false }] }
  const first = await read({ kind: 'question', limit: 1, notices: true }, local)
  const { items, audience } = first.notices
  assert.deepEqual(Object.keys(first).sort(), ['instanceId', 'items', 'notices', 'position'])
  assert.deepEqual(first.items, [])
  assert.equal(items.length, 104)
  assert.equal(new Set(items.map(item => item.key)).size, items.length)
  assert.deepEqual(new Set(items.map(item => item.kind)), new Set(['question', 'approval', 'supervision', 'review']))
  for (const notice of items) {
    assert.deepEqual(Object.keys(notice).sort(), ['audience', 'focusId', 'instanceId', 'key', 'kind', 'revision'])
    assert.ok(Object.values(notice).every(value => typeof value === 'string' && value.trim()))
    assert.equal(notice.audience, audience)
    assert.equal(notice.instanceId, instanceId)
  }
  assert.doesNotMatch(JSON.stringify(first), /Question |Same name|private-|Draft|Progress stalled|Off track|Select an edition/u)
  const { cursor } = await read({ kind: 'question', limit: 1 }, local)
  assert.ok(cursor)
  const second = await read({ kind: 'question', after: cursor, limit: 1, notices: true }, local)
  assert.deepEqual(second.notices, first.notices)
  const other = await read({ notices: true }, { ...local, ...remote })
  assert.notEqual(other.notices.audience, audience)
  assert.equal(other.notices.items.length, 102)
  assert.deepEqual(new Set(other.notices.items.map(item => item.kind)), new Set(['question', 'review']))
  const proposal = items.find(item => item.kind === 'supervision')
  const standalone = items.find(item => item.kind === 'approval')
  for (const notice of [standalone, proposal]) {
    const page = await read(openNotice(notice), local)
    assert.equal(page.noticeStatus, 'current')
    assert.deepEqual(page.items.map(item => item.id), [notice.focusId])
    assert.equal((await read(openNotice(notice), { ...local, ...remote })).noticeStatus, 'unavailable')
  }
  stalled.status = 'rejected'
  approval.status = 'denied'
  assert.equal((await read(openNotice(proposal), local)).resolved.status, 'rejected')
  assert.equal((await read(openNotice(standalone), local)).resolved.status, 'denied')
})

test('an old notice cannot open another audience, a different question or an actionable replacement revision', async () => {
  const { work, read, remote, client, tx } = fixture()
  const first = work('alpha')
  const question = first.ask()
  work('beta', 'other').ask()
  const personal = { userId: 'one', async read() {} }
  const [a, b] = (await read({ notices: true }, { personal })).notices.items
  for (const notice of [b, a]) {
    const page = await read(openNotice(notice), { personal })
    assert.equal(page.noticeStatus, 'current')
    assert.deepEqual(page.items.map(row => row.id), [notice.focusId])
    assert.equal(page.items[0].revision, notice.revision)
  }
  const scan = tx.scan
  tx.scan = () => assert.fail('Mismatched audience or target should be rejected before discovery')
  for (const change of [{ instanceId: 'other' }, { audience: 'wrong' }, { focusId: b.focusId }]) {
    const page = await read({ focusId: a.focusId, notice: { ...a, ...change } }, { personal })
    assert.equal(page.noticeStatus, 'unavailable')
    assert.deepEqual(page.items, [])
  }
  assert.equal((await read(openNotice(a), { personal: { ...personal, userId: 'two' } })).noticeStatus, 'unavailable')
  assert.equal((await read(openNotice(a), { ...remote, personal })).noticeStatus, 'unavailable')
  tx.scan = scan
  for (const change of [{ key: b.key }, { revision: 'tampered' }, { kind: 'review' }]) {
    const page = await read(openNotice({ ...a, ...change }), { personal })
    assert.equal(page.noticeStatus, 'unavailable')
    assert.doesNotMatch(JSON.stringify(page), /Question alpha|Question beta/u)
  }
  for (const invalid of [{ notices: false }, { notice: a }, { notices: true, ...openNotice(a) },
    openNotice({ ...a, kind: 'tool' }), openNotice({ ...a, key: ' ' }), openNotice({ ...a, title: 'injected' })]) {
    await assert.rejects(read(invalid), { code: 'INVALID_INPUT' })
  }
  question.sequence++
  const changed = await read(openNotice(a), { personal })
  assert.equal(changed.noticeStatus, 'expired')
  assert.deepEqual(changed.items, [])
  const replacement = (await read({ notices: true }, { personal })).notices.items.find(row => row.focusId === a.focusId)
  assert.notEqual(replacement.key, a.key)
  question.status = 'superseded'
  first.ask(2, 3)
  const expired = await read(openNotice(replacement), { personal })
  assert.equal(expired.noticeStatus, 'expired')
  assert.equal(expired.items.length, 0)
  const remoteNotice = (await read({ notices: true }, remote)).notices.items[0]
  client.grants[0].capabilities = ['read']
  assert.equal((await read(openNotice(remoteNotice), remote)).items[0].question.permissions.canAnswer, false)
  client.revokedAt = 80
  await assert.rejects(read(openNotice(remoteNotice), remote), { code: 'CLIENT_REVOKED' })
  first.trigger.source.actorId = 'foreign'
  assert.equal((await read(openNotice(a), { personal })).noticeStatus, 'unavailable')
  assert.deepEqual((await read({ notices: true }, { personal })).notices.items, [b])
})

test('archived questions, operations and proposals only return their visible read-only summaries', async () => {
  const { read, work, put, tx } = fixture()
  work('choice', 'earlier').ask()
  const publish = work('publish', 'earlier')
  const proposal = work('stalled', 'earlier').propose()
  const approval = put('operation-policy', 'approval:send', { id: 'send', operationId: 'send-review',
    request: { operationId: 'send-review', resource: 'review-team', action: 'send', risk: 'high',
      ticketId: publish.ticketId, workItemId: 'publish' }, status: 'pending', fingerprint: 'private-fingerprint',
    policyRevision: 'policy', parameterDigest: 'private-params', createdAt: 3 })
  put('operation-policy', 'exact:send-review', approval.id)
  const options = { proposals: [proposal], approvals: [{ ...approval, stale: false }] }
  const { notices } = await read({ notices: true }, options)
  const titles = { question: 'Question choice', approval: 'send · review-team', supervision: 'Review inputs' }
  assert.equal(notices.items.length, 3)
  put('conversation-organization', await navigationScope(tx, source.actorId), {
    removed: [{ mainId: 'main-earlier', collection: 'archived' }],
  })
  async function checkArchived(notice, status) {
    const page = await read(openNotice(notice), options)
    assert.equal(page.noticeStatus, 'archived')
    assert.deepEqual(page.resolved, { status, title: titles[notice.kind] })
    assert.deepEqual(page.items, [])
    assert.equal(page.counts.total, 0)
    assert.equal(page.noticeWork, undefined)
    assert.doesNotMatch(JSON.stringify(page), /private-|ticket-|permissions|Select an edition|Off track|Progress stalled/u)
  }
  for (const notice of notices.items) await checkArchived(notice, 'archived')
  approval.status = 'approved'
  proposal.status = 'rejected'
  await checkArchived(notices.items.find(item => item.kind === 'approval'), 'approved')
  await checkArchived(notices.items.find(item => item.kind === 'supervision'), 'rejected')
})

test('archived answers and report goals remain readable until trash or loss of access clears them', async () => {
  const { work, read, put, tx } = fixture()
  const first = work('ask', 'earlier')
  const old = first.ask()
  const result = work('file', 'earlier')
  const report = result.report()
  let confirmed
  const personal = { userId: 'reader', async read() { return confirmed } }
  const poll = async () => (await read({ notices: true }, { personal })).notices.items
  const [question, review] = await poll()
  const open = notice => read(openNotice(notice), { personal })
  const current = await open(review)
  assert.equal(current.noticeStatus, 'current')
  assert.deepEqual(current.items.map(row => row.id), [review.focusId])
  const [item] = current.items
  const scope = await navigationScope(tx, source.actorId)
  const location = { mainId: 'main-earlier', collection: 'archived' }
  Object.assign(old, { status: 'answered', answerText: 'First', answeredAt: 12 })
  delete first.ticket.constraint
  const layout = put('conversation-organization', scope, { removed: [location] })
  const archived = await open(question)
  assert.equal(archived.noticeStatus, 'archived')
  assert.deepEqual(archived.items, [])
  assert.equal(archived.noticeWork, undefined)
  assert.deepEqual(archived.resolved, { status: 'answered', title: 'Question ask', answerText: 'First', answeredAt: 12 })
  assert.equal((await read()).counts.total, 0)
  assert.deepEqual(await poll(), [review])
  const pending = await open(review)
  assert.equal(pending.noticeStatus, 'archived')
  assert.deepEqual(pending.resolved, { status: 'archived', title: 'Check file' })
  assert.equal(pending.noticeWork, undefined)
  assert.deepEqual(pending.items, [])
  assert.doesNotMatch(JSON.stringify(pending), /Draft|private-file/u)
  confirmed = { ...item.work, reportId: item.reportId, resultVersion: item.resultVersion, userId: personal.userId, confirmedAt: 20 }
  assert.deepEqual(await poll(), [])
  const accepted = await open(review)
  assert.equal(accepted.noticeStatus, 'archived')
  assert.deepEqual(accepted.resolved, { status: 'confirmed', title: 'Check file' })
  assert.deepEqual(accepted.items, [])
  assert.equal(accepted.noticeWork, undefined)
  location.collection = 'trash'
  for (const notice of [question, review]) {
    const unavailable = await open(notice)
    assert.equal(unavailable.noticeStatus, 'unavailable')
    assert.deepEqual(unavailable.items, [])
    assert.equal(unavailable.noticeWork, undefined)
    assert.doesNotMatch(JSON.stringify(unavailable), /earlier|Question ask|First|ticket-file/u)
  }
  layout.removed = []
  put('report-history', JSON.stringify(['report-history', result.ticketId]) + ':' + report.id, structuredClone(report))
  report.id = 'new-report'
  report.result = 'Replacement'
  assert.equal((await open(review)).noticeStatus, 'resolved')
  assert.equal((await open(review)).resolved.status, 'confirmed')
  assert.notEqual((await poll())[0].key, review.key)
  confirmed = undefined
  assert.equal((await open(review)).noticeStatus, 'expired')
  result.brief.authorization.actorId = 'other'
  assert.equal((await open(review)).noticeStatus, 'unavailable')
})

test('both clients see two questions, reading preserves both, one valid answer updates board, overview and the old link', async () => {
  const { work, read, storage, tx, options, remote, table } = fixture()
  const first = work('alpha', 'other')
  first.ask()
  work('beta').ask(2)
  const [a, b] = (await read()).items
  const [noticeA, noticeB] = (await read({ notices: true })).notices.items
  assert.equal(a.work.conversationId, 'other')
  assert.equal(b.work.conversationId, 'main')
  assert.equal(a.question.attention.read, false)
  const { attention, assignment } = a.question
  const target = { ...a.work, attentionId: attention.id, attentionVersion: attention.version }
  await markQuestionReadIn(tx, target, source.actorId)
  const local = await read()
  assert.equal(local.items[0].question.attention.read, true)
  assert.equal(local.counts.question, 2)
  const other = await read({}, remote)
  assert.equal(other.items[0].question.attention.read, false)
  assert.equal(other.items[0].question.permissions.canAnswer, true)
  const inputs = new WorkInputs(storage, instanceId, { ...source, allowedActorIds: [source.actorId] }, {}, async () => {})
  const attentions = new Attentions(storage, instanceId, {}, inputs, {}, {}, () => 42)
  const answer = (text, client) => storage.transaction(instanceId, async tx => {
    await checkQuestionIn(tx, target, client, 'command')
    return attentions.answer(tx, { ticketId: first.ticketId, attentionId: attention.id, expectedGeneration: assignment.generation,
      expectedVersion: attention.version, actorId: source.actorId, commandId: `decision-${text}`, text })
  })
  await assert.rejects(answer('Invalid'), { code: 'INVALID_INPUT' })
  const race = await Promise.allSettled([answer('First', remote.client), answer('Second')])
  assert.equal(race[0].status, 'fulfilled', race[0].reason?.stack)
  assert.equal(race[1].reason.code, 'ATTENTION_STALE')
  assert.equal(table('work-input').size, 1)
  const after = await read({ focusId: a.id })
  assert.deepEqual(after.resolved, { status: 'answered', title: 'Question alpha', answerText: 'First', answeredAt: 42 })
  const fromNotification = await read(openNotice(noticeA))
  assert.equal(fromNotification.noticeStatus, 'resolved')
  assert.deepEqual(fromNotification.resolved, after.resolved)
  assert.deepEqual(fromNotification.items, [])
  const refreshed = await read({ notices: true, focusId: a.id })
  assert.deepEqual(refreshed.items, [])
  assert.equal(refreshed.resolved, undefined)
  assert.doesNotMatch(JSON.stringify(refreshed), /Question alpha|Question beta|First|Select an edition/u)
  assert.deepEqual((await read({ notices: true })).notices.items, [noticeB])
  assert.deepEqual(after.items.map(row => row.id), [b.id])
  assert.equal((await read({}, remote)).counts.question, 1)
  const overview = await readCollaborationOverview({ instanceId, scope: 'all' }, options)
  assert.equal(overview.counts.questions, 1)
  const board = await readWorkBoard({ instanceId, scope: 'all' }, options)
  assert.deepEqual(board.items.filter(row => row.question).map(row => row.id), ['beta'])
})

test('older questions close on revision, direction, stop and loss of ownership, incomplete records retain known text', async () => {
  const { work, read, put, table, tx } = fixture()
  const alpha = work('alpha')
  const old = alpha.ask()
  const focusId = `question:${old.id}`
  old.status = 'superseded'
  const current = alpha.ask(2, 2)
  const revised = await read({ focusId })
  assert.equal(revised.resolved.status, 'expired')
  assert.equal(revised.items[0].question.attention.version, 2)
  assert.equal(revised.items[0].question.attention.read, false)
  alpha.ticket.directionVersion++
  assert.equal((await read()).counts.total, 0)
  alpha.ticket.directionVersion--
  table('attention-head').delete(head(alpha.ticketId))
  const incomplete = (await read()).items[0]
  assert.equal(incomplete.incomplete, true)
  assert.equal(incomplete.question, undefined)
  table('attention').delete(current.id)
  assert.equal((await read()).items[0].title, 'Question alpha')
  put('stop-head', JSON.stringify(['stop-head', alpha.ticketId]), { stopId: 'pending' })
  assert.equal((await read()).counts.total, 0)
  alpha.trigger.source.actorId = 'foreign'
  assert.deepEqual((await read({ focusId })).resolved, { status: 'unavailable' })
  work('hidden', 'archive').ask()
  put('conversation-organization', await navigationScope(tx, source.actorId), { removed: [{ mainId: 'main-archive', collection: 'archived' }] })
  const wrong = work('wrong')
  wrong.ask()
  put('work-item-ticket', 'wrong', { ticketId: alpha.ticketId })
  assert.equal((await read()).counts.total, 0)
})

test('native operation policy retains the exact resource and permits a single decision across clients', async () => {
  const { read, work, storage, remote } = fixture()
  const target = work('write')
  const policy = new OperationPolicy(storage, instanceId, () => 12)
  const scope = { action: 'publish-pr', capability: 'github', resource: 'example/project' }
  await policy.dispatch('operation-policy-save', { ...scope, instanceId, commandId: 'rule', expectedRevision: 0,
    level: 'global', decision: 'confirm' })
  await storage.transaction(instanceId, tx => policy.requestIn(tx, { ...scope, operationId: 'publish',
    ticketId: target.ticketId, workItemId: 'write', generation: target.assignment.generation,
    assignmentId: target.assignment.id, deviceId: 'device', params: { draft: 'private-draft' } }))
  const list = await policy.dispatch('operation-approval-list', { instanceId })
  const page = await read({ kind: 'approval' }, list)
  const [notice] = (await read({ notices: true }, list)).notices.items
  assert.equal((await read(openNotice(notice), list)).noticeStatus, 'current')
  assert.equal(page.counts.approval, 1)
  const item = page.items[0]
  assert.equal(item.operation.resource, scope.resource)
  assert.equal(item.operation.risk, 'high')
  assert.doesNotMatch(JSON.stringify(page), /private-/u)
  assert.equal((await read({}, { ...list, ...remote })).counts.total, 0)
  const command = { instanceId, approvalId: item.approvalId, fingerprint: item.fingerprint,
    policyRevision: item.policyRevision, approved: true, reusable: false, commandId: 'approve' }
  const decide = request => policy.dispatch('operation-approval-decide', request)
  await assert.rejects(decide({ ...command, fingerprint: 'old' }), { code: 'OPERATION_APPROVAL_STALE' })
  const results = await Promise.allSettled([decide(command), decide({ ...command, approved: false, commandId: 'decline' })])
  assert.equal(results[0].value.approval.status, 'approved')
  assert.equal(results[1].reason.code, 'OPERATION_APPROVAL_STALE')
  assert.deepEqual(await decide(command), results[0].value)
  const settled = await read({ focusId: item.id }, list)
  assert.equal(settled.counts.total, 0)
  assert.equal(settled.resolved.status, 'approved')
  assert.equal((await read(openNotice(notice), list)).resolved.status, 'approved')
})

function supervisionDecision(conversationId = 'main') {
  const data = fixture()
  const active = data.work('active', conversationId)
  active.trigger.source.kind = 'desktop'
  const proposal = active.propose()
  const sessions = { mainRoute: { provider: 'mock', model: 'ready' }, run: () => assert.fail('Unexpected model call') }
  const engine = new Engine(data.storage, instanceId, { ...source, allowedActorIds: [source.actorId] }, {}, sessions)
  const command = { instanceId, commandId: 'decide-active', proposalId: proposal.id, fingerprint: proposal.fingerprint,
    decision: 'approve', reason: 'Review the inputs' }
  const decide = changes => engine.decideSupervisorProposal({ ...command, ...changes })
  const current = () => data.table('supervisor-proposal').get(proposalKey(proposal.id))
  const receipt = () => data.table('work-command').get(JSON.stringify(['supervisor-decision', command.commandId]))
  const stop = () => data.put('stop-head', JSON.stringify(['stop-head', active.ticketId]), { stopId: 'manual' })
  const revoke = () => data.put('policy-state', JSON.stringify(['policy-state', source.sourceInstanceId]),
    { configuration: { allowedRequesterIds: [] } })
  return { ...data, active, engine, proposal, command, decide, current, receipt, stop, revoke }
}

test('a proposal in a second Main survives session rollover and stays bound to the original card and notification', async () => {
  const { read, active, put, table, remote, proposal, decide } = supervisionDecision('second')
  const { mainId } = active.brief
  active.brief.mainSessionId = 'previous'
  table('main-state').get('main-conversation:second:main').mainSessionId = 'current'
  const session = put('main-session-link', 'previous', { sessionId: 'previous', mainId, conversationId: 'second', current: false })
  const local = { proposals: [] }
  const focusId = 'supervision:active'
  const center = () => read({ focusId }, local)
  assert.equal((await center()).items[0].work.conversationId, 'second')
  assert.equal((await read({}, { ...local, ...remote })).counts.supervision, 0)
  assert.equal((await read()).counts.supervision, 0)
  assert.equal((await read({}, { proposals: [{ ...proposal, fingerprint: 'changed' }] })).counts.supervision, 0)
  const [notice] = (await read({ notices: true }, local)).notices.items
  assert.equal((await read(openNotice(notice), local)).noticeStatus, 'current')
  session.mainId = 'another'
  assert.equal((await center()).resolved.status, 'unavailable')
  assert.equal((await read(openNotice(notice), local)).noticeStatus, 'unavailable')
  session.mainId = mainId
  active.trigger.source.actorId = 'another'
  assert.equal((await center()).counts.supervision, 0)
  active.trigger.source.actorId = source.actorId
  assert.equal((await decide({ decision: 'reject' })).status, 'rejected')
  assert.equal((await center()).resolved.status, 'rejected')
  assert.equal((await read(openNotice(notice), local)).resolved.status, 'rejected')
})

test('revocation removes a pending proposal and its old notice while decided receipts remain readable', async () => {
  const { read, proposal, revoke, table, decide, current } = supervisionDecision()
  const local = { proposals: [structuredClone(proposal)] }
  const [notice] = (await read({ notices: true }, local)).notices.items
  const center = () => read({ focusId: notice.focusId }, local)
  revoke()
  assert.equal((await center()).resolved.status, 'unavailable')
  assert.deepEqual((await read({ notices: true }, local)).notices.items, [])
  assert.equal((await read(openNotice(notice), local)).noticeStatus, 'unavailable')
  assert.equal(current().status, 'proposed')
  table('policy-state').clear()
  assert.equal((await center()).counts.supervision, 1)
  await decide({ decision: 'reject' })
  revoke()
  assert.equal((await center()).resolved.status, 'rejected')
})

test('Engine supervision denies both first decisions when the work, authority or live execution state changed', async () => {
  const { active, proposal, decide, current, receipt, put, table, stop, revoke } = supervisionDecision()
  const { ticketId, assignment, ticket } = active
  async function blocked(code = 'PROPOSAL_STALE') {
    for (const decision of ['approve', 'reject']) {
      await assert.rejects(decide({ decision }), { code })
      assert.equal(current().status, 'proposed')
      assert.equal(receipt(), undefined)
    }
  }
  revoke()
  await blocked('SOURCE_NOT_AUTHORIZED')
  table('policy-state').clear()
  active.trigger.source.actorId = 'another'
  await blocked('NOT_FOUND')
  active.trigger.source.actorId = source.actorId
  table('work-receipt').get('active').status = 'routing'
  await blocked('NOT_FOUND')
  table('work-receipt').get('active').status = 'accepted'
  put('processing-state', JSON.stringify(['processing-state', source.sourceInstanceId]), { paused: true })
  await blocked()
  table('processing-state').clear()
  put('execution-pause', 'active', { work: 1 })
  put('execution-pause', 'layer:work:active', { paused: true })
  await blocked()
  table('execution-pause').clear()
  put('job', JSON.stringify(['job', ticketId]) + ':external', { id: 'external', ticketId, state: 'unknown',
    generation: assignment.generation, assignmentId: assignment.id })
  await blocked()
  table('job').clear()
  put('effect', 'send', { id: 'send', scope: ticketId, state: 'unknown', stream: 'outbox', payload: {} })
  await blocked()
  table('effect').clear()
  assignment.generation = 'replaced'
  await blocked()
  assignment.generation = proposal.evidence.snapshot.generation
  ticket.directionVersion++
  await blocked()
  ticket.directionVersion--
  proposal.version = 'supervisor-r2'
  put('role-config', 'role-config', { revision: 3 })
  await blocked()
  proposal.version = 'supervisor-r3'
  stop()
  await blocked()
  const manual = put('stop-state', 'manual', { id: 'manual', instanceId, ticketId, state: 'stopped' })
  await blocked()
  manual.resumedAt = 12
  const rejected = await decide({ decision: 'reject' })
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.action, undefined)
  assert.deepEqual(receipt().proposal, rejected)
  assert.deepEqual(await decide({ decision: 'reject' }), rejected)
})

test('Engine supervision checks the live grant, pause, jobs and stop inside the native claim transaction', async () => {
  const { storage, engine, active, decide, current, receipt, revoke } = supervisionDecision()
  const transact = storage.transaction
  storage.transaction = (id, operation) => transact(id, tx => {
    const reads = new Set()
    return operation({ ...tx,
      async get(kind, key) { reads.add(kind); return tx.get(kind, key) },
      async scan(kind, options) { reads.add(kind); return tx.scan(kind, options) },
      async replace(kind, key, value) {
        if (kind === 'supervisor-proposal' && value.status === 'deciding') {
          for (const record of ['policy-state', 'work-receipt', 'processing-state', 'execution-pause', 'stop-head', 'job', 'effect']) {
            assert.ok(reads.has(record), record)
          }
        }
        return tx.replace(kind, key, value)
      },
    })
  })
  const commands = []
  engine.correctTicket = async command => {
    assert.equal(current().status, 'deciding')
    assert.equal(receipt().proposal.status, 'deciding')
    commands.push(command)
    active.ticket.directionVersion++
    revoke()
    return { id: 'direction', directionVersion: active.ticket.directionVersion }
  }
  const [first, other] = await Promise.allSettled([decide(), decide({ commandId: 'other', decision: 'reject' })])
  assert.equal(first.status, 'fulfilled', first.reason?.stack)
  assert.equal(other.reason.code, 'PROPOSAL_CLOSED')
  assert.equal(first.value.action.status, 'done')
  assert.deepEqual(receipt().proposal, first.value)
  assert.deepEqual(await decide(), first.value)
  await assert.rejects(decide({ fingerprint: 'changed' }), { code: 'PROPOSAL_STALE' })
  await assert.rejects(decide({ decision: 'reject' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(decide({ reason: 'changed' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(decide({ proposalId: 'other' }), { code: 'IDENTITY_CONFLICT' })
  assert.deepEqual(commands.map(row => row.commandId), ['decide-active:direction'])
})

test('Engine supervision rechecks a fresh connection and recovers an uncertain claim before stopping once', async () => {
  const { storage, active, proposal, engine, put, table, stop, decide, receipt, current } = supervisionDecision()
  proposal.kind = 'pause'
  const transact = storage.transaction
  let closed = 0
  storage.reconnect = async () => ({ transaction: transact, async close() { closed++ } })
  storage.transaction = async () => {
    put('execution-pause', 'active', { all: 1 })
    throw new CoreError('COMMIT_UNKNOWN', 'Connection lost before the claim.')
  }
  await assert.rejects(decide(), { code: 'PROPOSAL_STALE' })
  assert.equal(receipt(), undefined)
  assert.equal(current().status, 'proposed')
  table('execution-pause').clear()
  storage.transaction = async (id, operation) => {
    await transact(id, operation)
    storage.transaction = transact
    assert.equal(receipt().proposal.status, 'deciding')
    throw new CoreError('COMMIT_UNKNOWN', 'Connection lost after the claim.')
  }
  const commands = []
  engine.stopTicket = async command => {
    commands.push(command)
    stop()
    put('stop-state', 'manual', { id: 'manual', instanceId, ticketId: active.ticketId, state: 'stopped' })
    put('execution-pause', 'active', { all: 1 })
    return { state: 'stopped' }
  }
  const approved = await decide()
  assert.equal(closed, 2)
  assert.equal(approved.status, 'approved')
  assert.equal(approved.action.status, 'done')
  assert.deepEqual(await decide(), approved)
  assert.deepEqual(commands.map(row => row.commandId), ['decide-active:stop'])
})

test('supervision rechecks assignment, direction and fingerprint, confirmation applies to one report version', async () => {
  const { work, storage, read, remote } = fixture()
  const active = work('active')
  const proposal = active.propose()
  const report = work('result').report()
  const options = { proposals: [structuredClone(proposal)] }
  const page = await read({}, options)
  assert.deepEqual(page.counts, { total: 2, question: 0, approval: 0, supervision: 1, review: 1 })
  assert.doesNotMatch(JSON.stringify(page), /private-/u)
  assert.equal((await read({}, { ...options, ...remote })).counts.supervision, 0)
  active.ticket.directionVersion++
  assert.equal((await read({}, options)).counts.supervision, 0)
  active.ticket.directionVersion--
  active.assignment.generation = 'later'
  assert.equal((await read({}, options)).counts.supervision, 0)
  active.assignment.generation = 'g-active'
  assert.equal((await read({}, { proposals: [{ ...proposal, fingerprint: 'old' }] })).counts.supervision, 0)
  const commands = []
  const supervisor = new Supervisor({ instanceId, actorId: source.actorId, storage,
    engine: { async correctTicket(command) { commands.push(command); return { id: 'correction' } } } })
  const approve = { commandId: 'correct', proposalId: proposal.id, decision: 'approve' }
  const race = await Promise.allSettled([supervisor.decide(approve), supervisor.decide({ ...approve, commandId: 'duplicate' })])
  assert.equal(race[0].value.status, 'approved')
  assert.equal(race[1].reason.code, 'PROPOSAL_CLOSED')
  assert.equal(commands.length, 1)
  assert.equal(commands[0].expectedGeneration, active.assignment.generation)
  assert.equal((await read({ focusId: page.items[0].id }, options)).resolved.status, 'approved')
  const result = page.items[1]
  const personal = { userId: 'one', async read(_tx, version) { return { ...version, userId: 'one', confirmedAt: 10,
    reportId: result.reportId, resultVersion: result.resultVersion } } }
  assert.equal((await read({ focusId: result.id }, { personal })).resolved.status, 'confirmed')
  assert.equal((await read({}, { personal: { ...personal, userId: 'two' } })).counts.review, 1)
  report.result = 'Edited'
  assert.notEqual((await read({}, { personal })).items[0].resultVersion, result.resultVersion)
})

test('the current proposal version, execution pause and a newly uncertain job invalidate older decisions', async () => {
  const { work, read, put, table } = fixture()
  const active = work('check')
  const proposal = active.propose()
  proposal.version = 'supervisor-r2'
  const config = put('role-config', 'role-config', { revision: 2 })
  const request = { focusId: 'supervision:check' }
  const center = () => read(request, { proposals: [structuredClone(proposal)] })
  const original = (await center()).items[0]
  assert.equal(original.version, proposal.version)
  assert.equal(original.assignmentId, active.assignment.id)
  config.revision = 3
  assert.equal((await center()).resolved.status, 'expired')
  proposal.version = 'supervisor-r3'
  assert.notEqual((await center()).items[0].revision, original.revision)
  const processing = put('processing-state', JSON.stringify(['processing-state', source.sourceInstanceId]), { paused: true })
  assert.equal((await center()).resolved.status, 'expired')
  processing.paused = false
  assert.equal((await center()).counts.supervision, 1)
  put('execution-pause', 'active', { all: 1 })
  assert.equal((await center()).counts.supervision, 0)
  table('execution-pause').clear()
  put('job', JSON.stringify(['job', active.ticketId]) + ':external', { id: 'external', ticketId: active.ticketId,
    state: 'unknown', generation: active.assignment.generation, assignmentId: active.assignment.id })
  assert.equal((await center()).resolved.status, 'expired')
})

test('incomplete question facts keep the original wording and valid grants show the exact requested scope', async () => {
  const { work, read } = fixture()
  const question = work('scope').ask()
  question.requestedPathGrants = [{ path: 'notes/report.txt', operations: ['read', 'write'] }]
  assert.ok((await read()).items[0].question.attention.impact.includes('notes/report.txt · read, write'))
  question.options = ['First', null]
  const incomplete = (await read()).items[0]
  assert.equal(incomplete.title, question.question)
  assert.equal(incomplete.incomplete, true)
  assert.equal(incomplete.question, undefined)
  const earlier = work('earlier').report()
  const later = work('later').report()
  later.createdAt = earlier.createdAt + 1
  assert.deepEqual((await read({ kind: 'review' })).items.map(item => item.reportId), [later.id, earlier.id])
})

test('filters, anchors and cursors bind the authorized version and both live and authenticated grants', async () => {
  const { read, work, remote, client } = fixture()
  const alpha = work('alpha')
  alpha.ask(1)
  work('beta').ask(1)
  work('gamma').report()
  const request = { kind: 'question', limit: 1 }
  const first = await read(request)
  assert.equal(first.position, 44)
  assert.equal(first.counts.total, 3)
  assert.equal(first.items.length, 1)
  const next = await read({ ...request, after: first.cursor })
  assert.equal(next.offset, 1)
  assert.equal((await read({ ...request, focusId: next.items[0].id })).items[0].id, next.items[0].id)
  assert.equal((await read({ ...request, after: next.previous })).items[0].id, first.items[0].id)
  await assert.rejects(read({ ...request, after: first.cursor }, remote), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(read({ ...request, after: first.cursor, focusId: 'question:beta-1' }), { code: 'INVALID_INPUT' })
  await assert.rejects(read({ limit: 26 }), { code: 'INVALID_INPUT' })
  alpha.ticket.directionVersion++
  await assert.rejects(read({ ...request, after: first.cursor }), { code: 'WORK_VERSION_CHANGED' })
  client.grants[0].capabilities = ['read']
  const readonly = (await read(request, remote)).items[0].question
  assert.equal(readonly.permissions.canAnswer, false)
  assert.equal(readonly.attention.unavailable, 'permission')
  await assert.rejects(read({}, { clientId: client.id }), { code: 'INSTANCE_NOT_AUTHORIZED' })
  await assert.rejects(read({}, { ...remote, client: { ...client, grants: [] } }), { code: 'INSTANCE_NOT_AUTHORIZED' })
  client.revokedAt = 99
  await assert.rejects(read({}, remote), { code: 'CLIENT_REVOKED' })
})
