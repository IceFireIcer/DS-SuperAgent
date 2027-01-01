import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { reviewSources } from './preparation-review-sources.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { seedConnectionUpgrade } from './fixtures/connection-upgrade.mjs'

const [{ ProductConnectors }] = await reviewSources('product-connectors/index')

test('mail tools and approval cards follow the active product grant and the original account', async t => {
  const instanceId = 'work-mail'
  const storage = memoryStorage()
  const { records, mailbox } = await seedConnectionUpgrade(storage, instanceId)
  const deliveries = []
  const connectors = new ProductConnectors({ instanceId, storage, records,
    mailbox: { verify: async () => {}, use: (account, _secret, _signal, consume) => consume({
      send: async message => { deliveries.push({ account: account.id, to: message.to, subject: message.subject }) },
    }) } })
  t.after(() => connectors.close())
  const call = (endpoint, body) => connectors.dispatch(endpoint, { instanceId, scope: { role: 'main' }, ...body })
  const second = await call('mailbox-account', { action: 'save', commandId: 'add', expectedRevision: 0,
    account: { email: randomUUID() + '@icloud.com' }, password: randomUUID() })
  assert.equal(second.outgoing.security, 'starttls')
  assert.equal(second.outgoing.port, 587)
  await call('mailbox-account', { action: 'disable', accountId: second.id, expectedRevision: second.revision, commandId: 'disable' })
  const work = { instanceId, ticketId: 'ticket', workItemId: 'work', assignmentId: 'assignment', generation: 'first', environmentId: 'notes' }
  const workspace = { instanceId, workspaceId: 'project', environmentId: work.environmentId, directory: import.meta.dirname,
    environment: { id: work.environmentId, kind: 'local', root: import.meta.dirname } }
  await storage.transaction(instanceId, async tx => {
    await tx.insert('ticket', work.ticketId, { state: 'open', triggerId: 'source' })
    await tx.insert('trigger', 'source', { source: { kind: 'desktop' }, workspace })
    await tx.insert('assignment', work.ticketId, { id: work.assignmentId, generation: work.generation, state: 'running', environment: workspace.environment })
    await tx.insert('work-ticket', work.ticketId, { workItemId: work.workItemId })
  })
  connectors.services.configureWorkspaces({ resolveIn: async () => workspace })
  const grant = async access => {
    const { catalog } = await call('connector-registry', {})
    const current = catalog.find(row => row.id === 'mail')
    await call('connector-service', { action: 'grant', id: 'mail', commandId: randomUUID(), expectedRevision: current.revision,
      grants: [{ workspaceId: workspace.workspaceId, access }] })
  }
  const scope = async () => work
  const tools = async () => (await connectors.services.workerTools(scope)).tools.filter(tool => tool.name.startsWith('mail_'))
  assert.deepEqual(await tools(), [])
  await grant('read')
  assert.deepEqual((await tools()).map(tool => tool.name), ['mail_search', 'mail_read'])
  await grant('write')
  const send = (await tools()).find(tool => tool.name === 'mail_send')
  const draft = { to: 'recipient@fixture.invalid', subject: 'Proposal', body: 'Review this message.' }
  const signal = AbortSignal.timeout(3000)
  const result = send.execute(draft, signal)
  await nextTurn()
  const { items: [card] } = await call('mailbox-reply', { action: 'requests', workItemIds: [work.workItemId] })
  assert.equal(card.from, mailbox.email)
  assert.deepEqual(deliveries, [])
  const decision = { action: 'confirm', requestId: card.id, rule: 'allow-recipient',
    fields: { ...draft, from: card.from, to: 'reviewed@fixture.invalid', subject: 'Reviewed', attachments: [] } }
  await call('mailbox-reply', decision)
  assert.match(await result, /Sent/u)
  await assert.rejects(call('mailbox-reply', decision), { code: 'MAILBOX_MESSAGE_STALE' })
  assert.deepEqual(deliveries, [{ account: mailbox.id, to: 'reviewed@fixture.invalid', subject: 'Reviewed' }])
  const { sending: [rule] } = await call('mailbox-rule', { action: 'list', accountId: mailbox.id })
  assert.deepEqual(rule.allowedRecipients, ['reviewed@fixture.invalid'])
  await grant('read')
  await assert.rejects(send.execute(draft, signal), { code: 'GRANT_DENIED' })
  assert.equal(deliveries.length, 1)
})
