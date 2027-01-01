import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ dispatchWorkControl }] = await reviewSources('work-control')
const instanceId = 'isolated'
const link = { workBriefId: 'review', workItemId: 'review', ticketId: 'ticket' }
const target = { instanceId, conversationId: 'main', mainId: 'main', ...link }

async function fixture() {
  const storage = memoryStorage()
  const transaction = run => storage.transaction(instanceId, run)
  const assignment = { id: 'assignment', ticketId: 'ticket', sessionId: 'native-worker', generation: 'generation', state: 'running',
    environment: { id: 'local', kind: 'local', root: 'private-root' }, createdAt: 10 }
  await transaction(async tx => {
    await tx.insert('work-brief', 'review', { id: 'review', instanceId, mainId: 'main', createdAt: 5 })
    await tx.insert('work-receipt', 'review', { ...link, status: 'accepted' })
    await tx.insert('work-ticket', 'ticket', link)
    await tx.insert('work-item-ticket', 'review', link)
    await tx.insert('ticket', 'ticket', { id: 'ticket', instanceId, state: 'open', directionVersion: 1, triggerId: 'source' })
    await tx.insert('intent', 'ticket', { id: 'intent', instanceId, ticketId: 'ticket', state: 'running', reason: 'worker-idle' })
    await tx.insert('trigger', 'source', { id: 'source', instanceId, text: 'Review', source: { kind: 'desktop', sourceInstanceId: 'desktop', actorId: 'owner' } })
    await tx.insert('assignment', 'ticket', assignment)
  })
  const options = { storage, instanceId, actorId: 'owner', remote: false, canCommand: true, execution: {},
    async bindingIn() { return target }, canRead() { return true } }
  const read = () => dispatchWorkControl('work-control-read', target, options)
  return { transaction, read, assignment, options, write: payload => dispatchWorkControl('work-control-command', payload, options) }
}

test('a durable budget wait exposes its scope and recovery condition and invalidates an earlier retry', async () => {
  const { transaction, read, write, options } = await fixture()
  const first = await read()
  assert.equal(first.permissions.retry, true)
  await transaction(tx => tx.insert('background-budget', 'active:task', { id: 'task', instanceId, ticketId: 'ticket',
    stage: 'execution', generation: 'generation', directionVersion: 1, state: 'waiting', reason: 'limit',
    budgetId: 'private-budget', updatedAt: 200, resetAt: 500, revision: 1, evidence: ['private evidence'], nextStep: 'private instructions' }))
  const held = await read()
  assert.equal(held.permissions.retry, false)
  assert.equal(held.permissions.stop, true)
  assert.notEqual(held.revision, first.revision)
  assert.equal(held.diagnostics.conditions[0].kind, 'budget')
  assert.equal(held.diagnostics.conditions[0].checkedAt, 200)
  assert.equal(held.diagnostics.conditions[0].retryAt, 500)
  assert.deepEqual(held.diagnostics.conditions[0].scope, { ticketId: 'ticket', workItemId: 'review' })
  assert.match(held.diagnostics.diagnosis.reason, /budget/iu)
  options.execution = { retryTicket: (_command, guard) => transaction(guard) }
  await assert.rejects(write({ ...target, commandId: 'stale', action: 'retry', expectedRevision: first.revision,
    expectedTicketVersion: 1, expectedGeneration: 'generation' }), { code: 'WORK_VERSION_STALE' })
  assert.doesNotMatch(JSON.stringify(held.diagnostics), /private-budget|private evidence|private instructions|private-root/u)
  await transaction(tx => tx.remove('background-budget', 'active:task'))
  assert.equal((await read()).permissions.retry, true)
})

test('diagnostics distinguish a missing environment, provider rate limit and normal human waiting', async () => {
  const { transaction, read } = await fixture()
  await transaction(async tx => {
    const intent = await tx.get('intent', 'ticket')
    await tx.replace('intent', 'ticket', { ...intent, reason: 'environment-waiting' })
  })
  assert.equal((await read()).diagnostics.conditions[0].kind, 'environment')
  await transaction(async tx => {
    const intent = await tx.get('intent', 'ticket')
    await tx.replace('intent', 'ticket', { ...intent, reason: 'worker-idle' })
    await tx.insert('worker-model-routing', 'latest:assignment', 'request')
    await tx.insert('worker-model-routing', 'request', { profileId: 'profile', profileRevision: 1, purpose: 'coding',
      attempts: [{ id: 'attempt', at: 300, result: 'rate-limit', provider: 'private-provider', model: 'private-model' }], choices: [], remaining: 0 })
  })
  const limited = await read()
  assert.equal(limited.diagnostics.conditions[0].kind, 'model')
  assert.equal(limited.diagnostics.conditions[0].code, 'rate-limit')
  assert.equal(limited.diagnostics.conditions[0].checkedAt, 300)
  assert.equal(limited.permissions.retry, true)
  await transaction(async tx => {
    const ticket = await tx.get('ticket', 'ticket')
    await tx.replace('ticket', 'ticket', { ...ticket, constraint: { kind: 'waiting-human', attentionId: 'question' } })
  })
  const waiting = await read()
  assert.ok(waiting.diagnostics.conditions.some(item => item.kind === 'human'))
  assert.equal(waiting.diagnostics.diagnosis.finding, 'normal-wait')
  assert.equal(waiting.diagnostics.next, 'answer')
})

test('old budget generations do not block current work and read-only access retains the scoped diagnosis', async () => {
  const { transaction, read, options } = await fixture()
  await transaction(async tx => {
    await tx.insert('background-budget', 'active:old', { id: 'old', instanceId, ticketId: 'ticket', stage: 'execution',
      generation: 'replaced', directionVersion: 1, state: 'waiting', reason: 'limit', updatedAt: 200, revision: 1 })
    const intent = await tx.get('intent', 'ticket')
    await tx.replace('intent', 'ticket', { ...intent, reason: 'environment-waiting' })
  })
  options.canCommand = false
  const reader = await read()
  assert.equal(reader.permissions.stop, false)
  assert.deepEqual(reader.diagnostics.conditions.map(item => item.kind), ['environment'])
  assert.equal(reader.diagnostics.canDecide, false)
  assert.match(reader.diagnostics.diagnosis.reason, /environment/iu)
})

test('a lost comment response is reconciled through the original diagnostics without dispatching twice', async () => {
  const { options, transaction, read } = await fixture()
  const [{ GitHubDeliveryChannel }, { OperationPolicy }] = await reviewSources('github-delivery', 'operation-policy')
  const { storage } = options
  const source = { sourceInstanceId: 'github:acme/review', host: 'github.com', owner: 'acme', repo: 'review', actorId: 'sender' }
  const delivery = { id: 'ticket:result', instanceId, ticketId: link.ticketId, purpose: 'result', text: 'Review result.',
    effectId: 'original-effect', effectGeneration: 'first', basis: { kind: 'ready-report', reportId: 'report', directionVersion: 1 },
    destination: { sourceInstanceId: source.sourceInstanceId, actorId: 'owner', eventId: 'issue:42', threadId: 'github:acme/review#42' } }
  await transaction(tx => tx.insert('delivery', delivery.id, delivery))
  const context = { signal: new AbortController().signal, idempotencyKey: JSON.stringify([delivery.effectId, delivery.effectGeneration]) }
  const received = []
  const transport = {
    getTarget: async () => ({ number: 42 }), getActor: async () => source.actorId,
    listComments: async () => ({ items: received, hasMore: false }),
    async createComment({ body }) {
      received.push({ body, id: '572', authorId: source.actorId, url: 'https://github.com/acme/review/issues/42#issuecomment-572' })
      throw new Error('Response lost')
    },
  }
  const connect = () => new GitHubDeliveryChannel(transport, { instanceId, storage, sources: [source] })
  assert.equal((await connect().deliver(delivery, context)).type, 'unknown')
  const view = await read()
  assert.equal(view.permissions.retry, false)
  assert.equal(view.diagnostics.next, 'receipts')
  const [condition] = view.diagnostics.conditions
  assert.equal(condition.kind, 'delivery')
  assert.equal(condition.attempts, 1)
  assert.ok(condition.lastEventAt > 0)
  assert.equal(condition.checkedAt, undefined)
  const policy = new OperationPolicy(storage, instanceId)
  const decide = (commandId, expectedRevision) => policy.dispatch('operation-receipt-decide', { instanceId, commandId,
    operationId: condition.operationId, expectedRevision, decision: 'recheck' })
  const pair = await Promise.allSettled(['first', 'second'].map(id => decide(id, condition.operationRevision)))
  assert.equal(pair.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(pair.find(row => row.status === 'rejected').reason.code, 'CONFIG_REVISION_CONFLICT')
  const next = (await read()).diagnostics.conditions[0]
  await transaction(async tx => {
    const ticket = await tx.get('ticket', link.ticketId)
    await tx.replace('ticket', link.ticketId, { ...ticket, directionVersion: 2 })
  })
  await assert.rejects(decide('stale', next.operationRevision), { code: 'REFERENCE_STALE' })
  const restarted = connect()
  assert.equal((await restarted.reconcile(delivery, { ...context, inspectOnly: true })).type, 'success')
  assert.equal((await restarted.getReceipt(context.idempotencyKey)).messageId, '572')
  assert.equal(received.length, 1)
  assert.equal((await read()).diagnostics.conditions.some(item => item.kind === 'delivery'), false)
})
