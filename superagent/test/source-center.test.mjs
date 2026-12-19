import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export { SourceEvents } from './source-events.ts'
  export { WorkInputs } from './work-inputs.ts'
  export { ignoredSourceIntake } from './source-intake.ts'
  export { readSourceCenter, readSourceWorkIndex } from './source-center.ts'
  export { sourceCenterReceptionPrefix } from './source-center-reception.ts'
  export { createSourceCenterAccess } from './source-center-access.ts'
  export { routerObservation } from './router-observation.ts'
  export { mainSourceHandoffID } from './main-source.ts'
  export { scheduledOccurrenceKey } from './product-schedules.ts'
  export { CoreError } from './model.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?source-center', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { SourceEvents, WorkInputs, ignoredSourceIntake, readSourceCenter, readSourceWorkIndex, createSourceCenterAccess,
  routerObservation, sourceCenterReceptionPrefix, mainSourceHandoffID, scheduledOccurrenceKey, CoreError } =
  await import(entry).finally(() => loader.deregister())

const instanceId = 'fixture'
const source = { sourceInstanceId: 'product-desktop', actorId: 'owner', allowedActorIds: ['owner'] }
const main = { instanceId, mainId: 'm', conversationId: 'main', mainSessionId: 'session', routerSessionId: 'router' }
const threadId = 'topic:review'
const sourceInstanceId = 'github:acme/demo'

function fixture() {
  const records = {}
  const put = (kind, id, value) => {
    records[kind] ??= {}
    records[kind][id] = structuredClone(value)
  }
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(records[kind]?.[id]) },
    async insert(kind, id, value) {
      assert.equal(records[kind]?.[id], undefined)
      put(kind, id, value)
    },
    async replace(kind, id, value) {
      if (records[kind]?.[id] === undefined) return false
      put(kind, id, value)
      return true
    },
    async scan(kind, { after, limit }) {
      const keys = Object.keys(records[kind] ?? {}).sort().filter(id => !after || id > after)
      const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(records[kind][id]) }))
      return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
    },
  }
  const storage = { transaction: async (id, run) => {
    assert.equal(id, instanceId)
    return run(tx)
  } }
  put('main-state', 'main', main)
  const binding = { kind: 'github', sourceInstanceId, actorId: 'adapter', allowedActorIds: ['adapter'],
    allowedThreadPrefixes: ['topic:'], versionOrder: 'sequence', intake: { allowedRequesterIds: ['reader'] } }
  const channels = { github: { binding, owner: 'acme', repo: 'demo', trusted: true, available: () => true } }
  const host = { storage, source, deliveries: { list: async () => [] }, conversationIn: async () => ({ binding: main }),
    canReadTicket: trigger => trigger.source.actorId === source.actorId }
  const access = () => createSourceCenterAccess(host, channels)
  const read = (request = {}) => readSourceCenter({ instanceId, ...request }, access())
  const receiver = new SourceEvents(storage, instanceId, binding)
  const inputs = new WorkInputs(storage, instanceId, binding, receiver, async () => {})
  async function receive(commandId, changes = {}, fanout = false) {
    const receipt = await receiver.receive({ commandId, threadId, objectId: 'comment', version: '1', authorId: 'reader',
      type: 'created', addressing: 'direct', authorKind: 'human', ...(changes.type === 'deleted' ? {} : { text: 'Original request' }),
      ...changes }, async (transaction, event) => {
      const intake = ignoredSourceIntake(event, event.type === 'deleted' ? 'DELETED' : 'OBSERVE_ONLY')
      if (!fanout) return intake
      const result = await inputs.recordFanout(transaction, event)
      if (!result.owned) return intake
      intake.evidence.matchedRules = ['follow-up']
      return { ...intake, decision: 'explicit', reason: 'ADDRESSED_HUMAN', route: 'existing-work', routeReason: 'WORKER_SUBSCRIPTION' }
    })
    assert.equal(receipt.status, 'recorded', receipt.reason)
    return records['source-event'][receipt.eventId]
  }
  return { records, tx, put, storage, host, binding, channels, access, read, inputs, receive }
}

test('receipts distinguish idempotent retry from native replay and retain the visible version history through withdrawal', async () => {
  const { read, receive, records, binding } = fixture()
  const first = await receive('start')
  const time = (await read()).items[0].reception.receivedAt
  assert.ok(Number.isSafeInteger(time))
  await receive('start')
  await receive('alias')
  const edit = await receive('edit', { type: 'edited', version: '2', text: 'Revised request' })
  const deleted = await receive('delete', { type: 'deleted', version: '3', deletionEvidence: 'private recall evidence' })
  await receive('elsewhere', { threadId: 'topic:other', text: 'Other thread' })
  await receive('outsider', { objectId: 'hidden', authorId: 'outsider', text: 'Restricted message' })
  binding.allowedThreadPrefixes = ['topic:review']
  const snapshot = structuredClone(records)
  const page = await read({ sourceInstanceId, limit: 1, eventId: first.id })
  assert.equal(page.total, 3)
  assert.equal(page.items.length, 1)
  assert.equal(page.selected.current, false)
  assert.equal(page.selected.projection, 'deleted')
  assert.deepEqual(page.selected.reception, { receivedAt: time, recordedCommands: 2, duplicateCommands: 1, incomplete: false })
  assert.deepEqual(page.selected.versions.map(row => row.eventId).sort(), [first.id, edit.id, deleted.id].sort())
  const next = await read({ sourceInstanceId, after: page.cursor, eventId: deleted.id })
  assert.equal(next.items.length, 2)
  assert.equal(new Set([...page.items, ...next.items].map(item => item.eventId)).size, 3)
  assert.equal(next.selected.text, undefined)
  assert.equal(next.selected.processing.reason, 'DELETED')
  assert.doesNotMatch(JSON.stringify([page, next]), /Restricted message|Other thread|private recall evidence/u)
  await assert.rejects(read({ after: page.cursor }), { code: 'INVALID_INPUT' })
  await assert.rejects(read({ limit: 51 }), { code: 'INVALID_INPUT' })
  assert.deepEqual(records, snapshot)
})

test('current connector, resource, vault and human grants are rechecked without granting old events a new receipt date', async () => {
  const { records, put, read, receive, channels, host } = fixture()
  const original = await receive('original')
  const firstKey = sourceCenterReceptionPrefix(original.id) + 'first'
  records['source-command'][firstKey].receivedAt = 50
  await receive('new-transport')
  const recent = await receive('recent', { objectId: 'recent' })
  channels.github.trusted = false
  assert.equal((await read()).total, 0)
  channels.connectors = { async assertAuthorizationIn(_tx, request) {
    assert.deepEqual(request, { provider: 'github', owner: 'acme', repo: 'demo', purpose: 'source' })
  } }
  put('product-connectors-state', 'main', { connectors: { github: { grant: { authorizedAt: 60 } } } })
  assert.deepEqual((await read()).items.map(row => row.eventId), [recent.id])
  await assert.rejects(read({ eventId: original.id }), { code: 'NOT_FOUND' })
  put('product-github-credential', sourceInstanceId, { resourceId: 'resource', updatedAt: 40 })
  put('resource-credential', 'resource', { id: 'resource', instanceId, status: 'active', vaultReference: 'fixture-ref',
    grants: [{ scope: { role: 'main', sourceInstanceId }, purposes: ['source'], grantedAt: 60 }] })
  assert.equal((await read()).total, 0)
  let checks = 0
  channels.vault = { async assertReference(id, reference) {
    assert.equal(id, instanceId)
    assert.equal(reference, 'fixture-ref')
    checks++
  } }
  assert.equal((await read()).total, 1)
  assert.equal(checks, 2)
  channels.vault.assertReference = async () => { throw new CoreError('CREDENTIAL_UNAVAILABLE', 'Unavailable') }
  await assert.rejects(read({ sourceInstanceId }), { code: 'SOURCE_NOT_AUTHORIZED' })
  channels.vault.assertReference = async () => {}
  records['resource-credential'].resource.grants[0].scope.role = 'worker'
  assert.equal((await read()).total, 0)
  channels.github.trusted = true
  let available = true
  channels.github.available = () => {
    const current = available
    available = false
    return current
  }
  await assert.rejects(read({ eventId: recent.id }), { code: 'SOURCE_NOT_AUTHORIZED' })
  channels.github.available = () => true
  host.clientId = 'browser'
  put('client', 'browser', { grants: [{ instanceId, capabilities: ['read'] }] })
  assert.equal((await read()).total, 2)
  put('policy-state', JSON.stringify(['policy-state', sourceInstanceId]), { configuration: { allowedRequesterIds: [] } })
  assert.equal((await read()).total, 0)
  records.client.browser.revokedAt = 90
  await assert.rejects(read(), { code: 'CLIENT_REVOKED' })
})

test('a scheduled source requires a current occurrence, its original audience and the matching Main handoff', async () => {
  const { storage, put, read, records } = fixture()
  const ruleId = 'task-review'
  const id = 'schedule:' + ruleId
  const rule = { instanceId, ruleId, authorizedBy: 'owner', status: 'completed', target: { kind: 'main' }, title: 'Review', text: 'Review the notes' }
  put('product-schedule', JSON.stringify(['product-schedule', ruleId]), rule)
  const receiver = new SourceEvents(storage, instanceId, { kind: 'schedule', sourceInstanceId: id, actorId: 'schedule',
    allowedActorIds: ['schedule'], allowedThreadIds: [id], versionOrder: 'sequence' })
  const { eventId } = await receiver.receive({ commandId: 'due', threadId: id, objectId: 'occurrence:42', version: '42',
    type: 'created', authorKind: 'system', authorId: 'schedule', addressing: 'direct', text: rule.text })
  const occurrence = scheduledOccurrenceKey(ruleId, 42)
  put('product-schedule-occurrence', occurrence, { ruleId, dueAt: 42, status: 'delivered', eventId })
  const handoff = mainSourceHandoffID(eventId)
  put('main-source-handoff', handoff, { instanceId, version: 1, id: handoff, mainId: main.mainId, sourceEventId: eventId,
    sourceInstanceId: id, threadId: id, objectId: 'occurrence:42', authorKind: 'system', authorId: 'schedule', addressing: 'direct',
    nativeVersion: { order: 'sequence', value: '42' }, state: 'presented', createdAt: 42, updatedAt: 45 })
  const result = await read({ sourceInstanceId: id, eventId })
  assert.equal(result.selected.main.id, handoff)
  assert.equal(result.items[0].targetCount, 1)
  records['main-source-handoff'][handoff].mainId = 'foreign'
  assert.equal((await read({ eventId })).selected.main, undefined)
  records['product-schedule-occurrence'][occurrence].status = 'cancelled'
  assert.equal((await read()).total, 0)
})

function addWork(put, event, itemIds) {
  const brief = { instanceId, id: 'brief', mainId: main.mainId, routerSessionId: main.routerSessionId, sourceEventId: 'request',
    goal: 'Deliver changes', constraints: 'Local', acceptanceCriteria: 'Verify', createdAt: 1 }
  put('work-brief', brief.id, brief)
  put('work-split', brief.id, { workBriefId: brief.id, itemIds, sourceEventId: brief.sourceEventId, fingerprint: 'plan' })
  for (const workItemId of itemIds) {
    const ticketId = 'ticket-' + workItemId
    const link = { workBriefId: brief.id, workItemId, ticketId }
    put('work-item', workItemId, { ...brief, id: workItemId, workBriefId: brief.id, goal: 'Goal ' + workItemId })
    put('work-receipt', workItemId, { ...link, status: 'accepted', nextStep: 'Verify' })
    put('work-ticket', ticketId, link)
    put('work-item-ticket', workItemId, link)
    put('ticket', ticketId, { instanceId, id: ticketId, triggerId: workItemId, mandateId: workItemId, state: 'open', directionVersion: 1 })
    put('mandate', workItemId, { instanceId, id: workItemId, decisionId: workItemId })
    put('decision', workItemId, { instanceId, id: workItemId, triggerId: workItemId, outcome: 'accept' })
    put('trigger', workItemId, { instanceId, id: workItemId, eventId: brief.sourceEventId, text: 'Task ' + workItemId,
      source: { kind: 'desktop', actorId: source.actorId, sourceInstanceId: source.sourceInstanceId }, deliveryOrigin: {
        sourceEventId: event.id, source: event.source, authorId: event.authorId, eventId: event.objectId,
        threadId: event.threadId, nativeVersion: event.version, reference: 'original' } })
    put('intent', ticketId, { instanceId, ticketId, state: 'pending', reason: 'router-pending' })
  }
}

test('an owner-authorized cross-channel question exposes only the matching version and recipient receipt', async () => {
  const { tx, storage, read, records, put, receive, host } = fixture()
  const question = await receive('question')
  addWork(put, question, ['answer'])
  delete records.trigger.answer.deliveryOrigin
  const ticketId = 'ticket-answer'
  const desktop = new WorkInputs(storage, instanceId, source, new SourceEvents(storage, instanceId, source), async () => {})
  const input = await desktop.attachAssociated(tx, ticketId, question, { source: question.source, sourceActorId: question.authorId,
    authorizedBy: source.actorId, ownerSourceInstanceId: source.sourceInstanceId, reference: 'review', reason: 'Check this question', checkedAt: 80 })
  const destination = { sourceInstanceId, actorId: question.authorId, eventId: question.objectId, threadId }
  const receipt = { id: 'answer', instanceId, ticketId, purpose: 'answer', state: 'sent', destination, sequence: 4, createdAt: 100,
    basis: { kind: 'human-question', questionEventId: question.id, fact: 'private fact' },
    platformReceipt: { messageId: 'outbound', url: 'private address' }, text: 'private reply' }
  host.deliveries.list = async () => [receipt, { ...receipt, destination: { ...destination, actorId: 'another' } },
    { ...receipt, basis: { ...receipt.basis, questionEventId: 'another-version' } }]
  const view = await read({ ticketId, eventId: question.id })
  const target = view.selected.targets[0]
  assert.equal(target.input.associated, true)
  assert.equal(target.receipts.length, 1)
  assert.deepEqual(target.receipts[0].platformReceipt, { messageId: 'outbound' })
  assert.doesNotMatch(JSON.stringify(view), /private fact|private reply|private address/u)
  records['work-input'][input.id].association.authorizedBy = 'another'
  assert.equal((await read({ ticketId })).total, 0)
  assert.equal((await read({ eventId: question.id })).selected.targets.length, 0)
})

test('fanout, input delivery and handback agree with the Router and shared graph index across discussions and scope changes', async () => {
  const { tx, read, records, put, receive, inputs, access, channels, host } = fixture()
  const initial = await receive('initial', { objectId: 'original' })
  addWork(put, initial, ['build', 'check'])
  const ids = ['ticket-build', 'ticket-check']
  const subscribe = (ticket, thread) => inputs.addSubscription(tx, ticket, thread, 'trigger', true, 'worker', 'Review notes', 'owner')
  const sub = await subscribe(ids[0], threadId)
  await subscribe(ids[1], threadId)
  await subscribe(ids[0], 'topic:second')
  const first = await receive('follow', {}, true)
  await receive('replay', {}, true)
  const next = await receive('second', { threadId: 'topic:second', objectId: 'another', text: 'Follow up' }, true)
  const edit = await receive('edit', { type: 'edited', text: 'Updated', version: '2' })
  const input = Object.values(records['work-input']).find(row => row.ticketId === ids[0] && row.sourceEventId === first.id)
  put('assignment', ids[0], { id: 'run', ticketId: ids[0], sessionId: 'physical', generation: 'initial', state: 'running' })
  input.delivery = { assignmentId: 'run', sessionId: 'physical', messageId: 'native', persistedMessageId: 'native',
    persistedSeq: 4, persistedAt: 100, completedAt: 101, outcome: 'ready' }
  for (const kind of ['work-ownership', 'event-work-ownership']) {
    const owner = Object.values(records[kind]).find(row => row.ticketId === ids[1])
    Object.assign(owner, { state: 'handed-back', endedAt: 105 })
  }
  put('eval', 'eval', { id: 'eval', sourceInstanceId, threadId, state: 'completed', createdAt: 90, items: [first, edit].map(event => ({
    eventId: event.id, outcome: 'accepted', semanticCalled: true, classifier: { outcome: 'accept' }, ruleResults: [{ ruleId: 'match', matched: true }],
  })) })
  const result = await read({ eventId: first.id })
  assert.equal(result.selected.targets.length, 2)
  assert.equal(result.selected.reception.duplicateCommands, 1)
  assert.equal(result.selected.evaluations[0].merged, true)
  assert.equal(result.selected.evaluations[0].classifier, 'accept')
  const build = result.selected.targets.find(row => row.ticketId === ids[0])
  assert.equal(build.state, 'owned')
  assert.equal(build.input.directionVersion, 2)
  assert.equal(build.directionVersion, 3)
  assert.equal(build.input.delivery.state, 'processed')
  assert.equal(result.selected.targets.find(row => row.ticketId === ids[1]).state, 'handed-back')
  const linked = await read({ ticketId: ids[0], eventId: edit.id })
  assert.equal(linked.selected.relatedVersion, true)
  assert.equal(linked.selected.targets.length, 0)
  assert.deepEqual(linked.discussions.map(row => row.threadId).sort(), [threadId, next.threadId].sort())
  const index = await readSourceWorkIndex(tx, ids, access())
  const router = async () => (await routerObservation(tx, main, host.canReadTicket, 'brief', source, access())).selected.items
  const items = await router()
  for (const item of items) {
    const page = await read({ ticketId: item.ticketId })
    assert.equal(item.sourceEventCount, page.total)
    assert.deepEqual(item.sourceEvents.map(view => view.eventId), page.items.map(view => view.eventId))
    assert.deepEqual(index.get(item.ticketId).sourceEvents, item.sourceEvents)
  }
  assert.equal(index.get(ids[0]).sourceEventCount, 3)
  assert.ok(index.get(ids[0]).sourceEvents.every(event => !('text' in event) && !('reception' in event)))
  assert.equal(index.get(ids[1]).sourceEventCount, 2)
  delete records['thread-subscription'][sub.id]
  const inactive = (await read({ eventId: first.id })).selected.targets.find(row => row.ticketId === ids[0])
  assert.equal(inactive.subscription, 'inactive')
  assert.equal(inactive.state, 'owned')
  assert.equal((await router()).find(row => row.ticketId === ids[0]).subscriptions.length, 1)
  delete records['work-input'][input.id]
  assert.equal((await read({ eventId: first.id })).selected.targets.find(row => row.ticketId === ids[0]).state, 'unconfirmed')
  records.trigger.check.deliveryOrigin.source.actorId = 'foreign'
  assert.equal((await read({ eventId: first.id })).selected.targets.length, 1)
  channels.github.available = () => false
  assert.equal((await read()).total, 0)
  assert.equal((await readSourceWorkIndex(tx, ids, access())).size, 0)
  assert.doesNotMatch(JSON.stringify(await router()), /topic:review|topic:second|Original request/u)
})
