import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ ConnectorServices }, { XConnector }, { OperationPolicy }, { ProductWorkspaces }] = await reviewSources(
  'product-connectors/services', 'product-connectors/x', 'operation-policy', 'product-workspaces')

test('X tools require the current workspace grant, use one operation receipt and expire with the account', async t => {
  const instanceId = 'x-access'
  const storage = memoryStorage()
  const entries = new Map()
  const records = {
    async readRecord(key) { return entries.get(key) },
    async modifyRecord(key, fn) { entries.set(key, await fn(entries.get(key))) },
    async deleteRecord(key) { entries.delete(key) },
  }
  const work = { instanceId, workItemId: 'work', ticketId: 'ticket', assignmentId: 'worker', generation: 'first', environmentId: 'local' }
  const environment = { id: 'local', kind: 'local', root: import.meta.dirname }
  const workspace = { instanceId, workspaceId: 'workspace-test', environmentId: 'local', directory: environment.root, sources: [] }
  await storage.transaction(instanceId, async tx => {
    await tx.insert('product-directory', 'local', environment)
    await tx.insert('workspace-registry', workspace.workspaceId, {
      id: workspace.workspaceId, projectIds: ['project-test'], defaultProjectId: 'project-test',
    })
    await tx.insert('workspace-registry', 'project-test', { id: 'project-test', environmentIds: ['local'] })
    await tx.insert('trigger', 'trigger', { workspace, source: { kind: 'desktop' } })
    await tx.insert('ticket', work.ticketId, { state: 'open', triggerId: 'trigger' })
    await tx.insert('assignment', work.ticketId, { id: work.assignmentId, generation: work.generation, state: 'running', environment })
    await tx.insert('work-ticket', work.ticketId, { workItemId: work.workItemId })
  })
  const services = new ConnectorServices({ storage, instanceId })
  services.configureWorkspaces(new ProductWorkspaces(storage, instanceId, { environments: [
    { kind: 'local', config: { ...environment, instanceId, allowedActorIds: ['owner'], permissions: ['read', 'write'] } },
  ] }))
  const operations = new OperationPolicy(storage, instanceId)
  let sends = 0
  const x = new XConnector({ storage, instanceId, services, operations, records, port: 0,
    fetch: async url => {
      const { pathname } = new URL(url)
      if (pathname === '/2/oauth2/token') return Response.json({ access_token: randomUUID(), scope: 'tweet.read tweet.write users.read' })
      if (pathname === '/2/users/me') return Response.json({ data: { id: '23456', username: 'fixture' } })
      if (pathname === '/2/tweets') { sends++; throw new Error('Response lost') }
      return Response.json({})
    } })
  t.after(async () => { await x.close(); services.close() })
  const dispatch = (action, fields = {}, client) => x.dispatch({ instanceId, scope: { role: 'main' }, action, ...fields }, client)
  const remote = { grants: [{ instanceId, capabilities: ['read'] }] }
  const pending = await dispatch('connect', { expectedRevision: 0, body: { mode: 'oauth', clientId: 'fixture' } })
  assert.equal((await dispatch('status', {}, remote)).connector.pending, undefined)
  await assert.rejects(dispatch('disconnect', { expectedRevision: 0 }, remote), { code: 'SOURCE_NOT_AUTHORIZED' })
  const authorization = new URL(pending.connector.pending.url)
  const callback = new URL(pending.connector.redirectUri)
  callback.searchParams.set('state', authorization.searchParams.get('state'))
  callback.searchParams.set('code', randomUUID())
  const signedIn = await dispatch('complete', { expectedRevision: 0, loginId: pending.connector.loginId, body: callback.href })
  const available = async () => (await services.workerTools(async () => work)).tools
  assert.equal((await available()).length, 0)
  const grant = async access => {
    const item = (await services.catalog(false)).find(row => row.id === 'x')
    await services.dispatch({ action: 'grant', commandId: randomUUID(), id: 'x', expectedRevision: item.revision,
      grants: [{ workspaceId: workspace.workspaceId, access }] })
  }
  await grant('read')
  assert.ok((await available()).some(tool => tool.name === 'x_search_posts'))
  assert.equal((await available()).some(tool => tool.name === 'x_post_tweet'), false)
  await grant('write')
  const post = (await available()).find(tool => tool.name === 'x_post_tweet')
  const send = () => post.execute({ text: 'Reviewed' }, new AbortController().signal)
  await operations.dispatch('operation-policy-save', { instanceId, commandId: randomUUID(), expectedRevision: 0,
    level: 'workspace', targetId: workspace.workspaceId, capability: 'connector', resource: 'x', action: post.name, decision: 'confirm' })
  await assert.rejects(send(), { code: 'OPERATION_APPROVAL_REQUIRED' })
  assert.equal(sends, 0)
  const [approval] = (await operations.dispatch('operation-approval-list', { instanceId })).approvals
  await operations.dispatch('operation-approval-decide', { instanceId, commandId: randomUUID(), approvalId: approval.id, approved: true })
  await assert.rejects(send(), { code: 'X_CONNECTION_FAILED' })
  await assert.rejects(send(), { code: 'OPERATION_OUTCOME_UNKNOWN' })
  const [receipt] = (await operations.dispatch('operation-receipt-list', { instanceId, ticketId: work.ticketId })).receipts
  assert.equal(receipt.state, 'unknown')
  assert.equal(receipt.attempts, 1)
  await dispatch('connect', { expectedRevision: signedIn.revision, body: { mode: 'api', bearerToken: randomUUID() } })
  assert.equal((await services.catalog(false)).find(row => row.id === 'x').readOnly, true)
  await assert.rejects(send(), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal((await available()).length, 0)
  await grant('write')
  assert.deepEqual((await available()).map(tool => tool.name), ['x_search_posts', 'x_get_user', 'x_get_thread'])
  assert.equal(sends, 1)
})
