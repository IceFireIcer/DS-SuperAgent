import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ ImOperations }, { OperationPolicy }, { ImMainRelay }] = await reviewSources('im-operations', 'operation-policy', 'im-main-relay')

test('only the IM initiator can consume a single approval for the current Worker operation', async () => {
  const storage = memoryStorage()
  const instanceId = 'im-approval'
  const source = { kind: 'im', sourceInstanceId: 'im:paired', actorId: 'owner' }
  const origin = { platform: 'telegram', accountId: 'account', pairId: 'pair', conversationId: 'chat',
    chatType: 'group', senderId: 'author', threadId: 'topic' }
  const assignment = { id: 'worker', generation: 'g1', state: 'running', ticketId: 'ticket', environment: { kind: 'local', id: 'here' } }
  let now = 1_000
  let paired = true
  const sent = []
  const accounts = { isPaired: () => paired, async send(address, text, key, signal, options) {
    sent.push({ address, text, key, options })
    return 'receipt'
  } }
  const policy = new OperationPolicy(storage, instanceId, () => now)
  const operations = new ImOperations(policy, accounts, storage, instanceId, () => now)
  let accepted = 0
  const relay = new ImMainRelay(storage, instanceId, 'owner', async event => {
    accepted++
    const trigger = { instanceId, id: 'trigger', deliveryOrigin: { source, sourceEventId: 'event', eventId: event.objectId,
      threadId: event.threadId, authorId: event.authorId } }
    await storage.transaction(instanceId, async tx => {
      await tx.insert('policy-state', JSON.stringify(['policy-state', source.sourceInstanceId]), { configuration: { allowedRequesterIds: ['owner'] } })
      await tx.insert('source-event', 'event', { ...event, id: 'event', instanceId, source })
      await tx.insert('source-object', JSON.stringify([instanceId, 'im', source.sourceInstanceId, event.threadId, event.objectId]),
        { state: 'current', eventId: 'event' })
      await tx.insert('ticket', 'ticket', { instanceId, id: 'ticket', state: 'open', triggerId: trigger.id })
      await tx.insert('trigger', trigger.id, trigger)
      await tx.insert('assignment', 'ticket', assignment)
    })
  }, accounts, { operations, destination: async () => ({}) })
  await relay.receive({ ...origin, messageId: 'request', text: 'Check the document.' })
  await policy.dispatch('operation-policy-save', { instanceId, commandId: 'rule', level: 'global',
    capability: '*', resource: 'here', action: '*', expectedRevision: 0, decision: 'confirm' })
  let executed = 0
  const run = request => policy.enforceConfigured(request, () => ++executed)
  const request = { capability: 'environment', resource: 'here', action: 'read', operationId: 'read',
    ticketId: 'ticket', assignmentId: 'worker', generation: 'g1', params: { path: 'private.txt' } }
  const ask = async (operationId, changes) => {
    await assert.rejects(run({ ...request, operationId, ...changes }), { code: 'OPERATION_APPROVAL_REQUIRED' })
    await operations.flush()
    return sent.at(-1)
  }
  const card = await ask('read')
  const code = card.text.slice(0, 18)
  assert.match(code, /^A-[a-f0-9]{16}$/u)
  assert.doesNotMatch(card.text, /private[.]txt/u)
  const button = card.options.buttons[0].data
  const reply = (text, messageId, changes) => relay.receive({ ...origin, text, messageId, ...changes })
  for (const field of ['senderId', 'threadId', 'accountId', 'conversationId', 'pairId']) {
    await reply(button, field, { [field]: 'other' })
    assert.equal((await policy.authorize(request)).decision, 'confirm')
  }
  await reply(code + ': 1', 'answer')
  await reply(code + ': 1', 'answer')
  await reply(card.options.buttons[1].data, 'later')
  const approval = (await policy.authorize(request)).approval
  assert.equal(approval.status, 'approved')
  assert.equal(approval.reusable, false)
  await assert.rejects(policy.dispatch('operation-approval-decide', { instanceId, commandId: 'late',
    approvalId: approval.id, approved: true }), { code: 'OPERATION_APPROVAL_STALE' })
  assert.equal(await run(request), 1)
  assert.equal((await policy.authorize(request)).decision, 'confirm')
  const privateCard = await ask('sensitive', { capability: 'credentials', action: 'import' })
  assert.equal(privateCard.options.buttons, undefined)
  assert.match(privateCard.text, /on the host/u)
  const stale = await ask('changed')
  await storage.transaction(instanceId, tx => tx.replace('assignment', 'ticket', { ...assignment, generation: 'g2' }))
  await reply(stale.options.buttons[0].data, 'changed')
  assert.equal((await policy.authorize({ ...request, operationId: 'changed' })).decision, 'confirm')
  await storage.transaction(instanceId, tx => tx.replace('assignment', 'ticket', assignment))
  const decline = await ask('decline')
  await reply(decline.options.buttons[1].data, 'deny')
  assert.equal((await policy.authorize({ ...request, operationId: 'decline' })).decision, 'deny')
  const expires = await ask('expire')
  paired = false
  await reply(expires.options.buttons[0].data, 'revoked')
  paired = true
  now += 16 * 60_000
  await reply(expires.options.buttons[0].data, 'expired')
  assert.equal((await policy.authorize({ ...request, operationId: 'expire' })).decision, 'confirm')
  assert.equal(executed, 1)
  assert.equal(accepted, 1)
})
