import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { SqliteStorage } from '../superagent/dist/storage.js'
import { reviewSources } from '../superagent/test/preparation-review-sources.mjs'

export async function verifyInvoice({ origin, gatewayKey, headers, model, upstreamCalls, call, native, root, setFailure }) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true')
  assert.equal(process.platform, 'linux')
  const [{ NativeSessions }, { OperationPolicy }, { operationBlockedIn }, { ContextCompaction }, { UsageBudgets }, { workerModelRoutingIn }] =
    await reviewSources('native-sessions', 'operation-policy', 'operation-receipts', 'context-compaction', 'usage-budgets', 'worker-model-pool')
  const instanceId = 'invoice'
  const db = join(root, 'data', 'invoice.sqlite')
  const provider = 'magpie-test'
  const standby = 'group/cc-pool'
  const primary = { provider, model }
  const log = (stage, facts) => console.log(JSON.stringify({ check: 'invoice-' + stage, ...facts }))
  const prices = [[model, 10], [standby, 2]].map(([model, rate]) => ({ provider, model, currency: 'USD',
    basis: 'Isolated Magpie test tariff', inputPerMillion: rate, outputPerMillion: rate, cacheReadPerMillion: 0, cacheWritePerMillion: 0 }))
  const candidates = (await call('worker-profile-models')).filter(row => row.provider === provider && [model, standby].includes(row.model))
    .map(row => ({ ...row, id: row.model, purposes: ['coding'], tools: true, priority: 1, standby: row.model === standby }))
  assert.equal(candidates.length, 2)
  const pool = { mode: 'pool', purpose: 'coding', currency: 'USD', candidates,
    fallback: { order: [standby], on: ['unavailable', 'rate-limit', 'interrupted'], maxAttempts: 4 } }
  const profile = await call('worker-profile-create', { commandId: 'invoice-profile', profile: { id: 'review-invoice',
    name: 'Review', instructions: 'Check the prior operation first.', model: pool, skills: [], mcp: [], engine: 'dsh' } })
  const comment = { operationId: 'review:invoice:1', ticketId: 'invoice-ticket', capability: 'github', action: 'comment',
    resource: 'isolated/review', params: { body: 'Checked once.' } }
  const comments = []
  let checks = 0
  const server = createServer(async (request, response) => {
    const id = new URL(request.url, 'http://localhost').searchParams.get('id')
    if (request.method === 'POST') {
      let body = ''
      for await (const chunk of request) body += chunk
      comments.push({ id, body })
      response.destroy()
      return
    }
    if (++checks === 1 || !comments.some(row => row.id === id)) response.writeHead(503).end()
    else response.end(JSON.stringify({ operationId: id, received: 1 }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const commentURL = request => 'http://127.0.0.1:' + server.address().port + '/comments?id=' + encodeURIComponent(request.operationId)
  const read = async cursor => {
    const resource = origin + '/v1/magpie/usage/requests?limit=500&cursor=' + encodeURIComponent(cursor)
    const response = await fetch(resource, { headers: headers(gatewayKey) })
    assert.equal(response.status, 200)
    const page = await response.json()
    assert.ok(page.next_cursor && !page.unread?.length)
    return page
  }
  const offset = upstreamCalls.length
  let storage, sessions, budgets, policy, begin
  const open = async () => {
    storage = await SqliteStorage.open(db)
    sessions = new NativeSessions(native, { main: primary, router: primary, worker: primary })
    budgets = new UsageBudgets(storage, instanceId, prices)
    sessions.configureBudgets(budgets)
    sessions.configureCompaction(new ContextCompaction(storage, instanceId))
    policy = new OperationPolicy(storage, instanceId)
  }
  const close = async () => { await sessions?.close(); await storage?.close() }
  const submit = () => policy.execute(comment, async request => {
    await assert.rejects(fetch(commentURL(request), { method: 'POST', body: request.params.body }), TypeError)
    return { type: 'unknown' }
  })
  const inspect = async request => {
    const response = await fetch(commentURL(request))
    return response.ok ? { type: 'success', receipt: await response.json() } : { type: 'unknown' }
  }
  const run = resume => sessions.run({ sessionId: 'invoice-session', role: 'worker', requireExisting: resume,
    text: resume ? 'Receipt confirmed. Continue the review without posting again.' : 'CC-INVOICE post the review exactly once.',
    profile: { name: 'Review', model: primary, instructions: profile.profile.instructions, skills: [] },
    tools: [{ name: 'post_comment', description: 'Post the reviewed comment once.', parameters: {}, execute: async () => {
      await submit()
      return 'The review needs a receipt check.'
    } }], modelPool: { pool: profile.profile.model, profileId: profile.id, profileRevision: profile.revision,
      storage, instanceId, assignmentId: 'invoice-worker', operation: 'launch', current: async tx => {
        if (await operationBlockedIn(tx, comment.ticketId)) throw new Error('Reconcile the original comment.')
      } } })
  const journal = () => storage.transaction(instanceId, tx => workerModelRoutingIn(tx, 'invoice-worker'))
  const upstream = () => upstreamCalls.slice(offset).map(row => row.side)
  try {
    begin = (await read('now')).next_cursor
    await open()
    await budgets.dispatch('usage-budget-save', { instanceId, commandId: 'cost', id: 'cost', level: 'global', period: 'day',
      limits: { amount: 5, calls: 4 }, currency: 'USD', expectedRevision: 0 })
    await policy.dispatch('operation-policy-save', { instanceId, commandId: 'policy', expectedRevision: 0, level: 'global',
      capability: comment.capability, resource: comment.resource, action: comment.action, decision: 'allow' })
    await policy.dispatch('operation-approval-decide', { instanceId, commandId: 'approve', request: comment, approved: true })
    await assert.rejects(run(false), /Reconcile the original comment/u)
    assert.deepEqual(comments, [{ id: comment.operationId, body: comment.params.body }])
    assert.deepEqual(upstream(), ['first'])
    await close()
    await open()
    await assert.rejects(submit(), { code: 'OPERATION_OUTCOME_UNKNOWN' })
    assert.equal((await policy.reconcile(comment, inspect)).state, 'unknown')
    await assert.rejects(run(true), /Reconcile the original comment/u)
    assert.deepEqual(upstream(), ['first'])
    assert.equal((await policy.reconcile(comment, inspect)).state, 'applied')
    await assert.rejects(submit(), { code: 'OPERATION_ALREADY_EXECUTED' })
    log('recovered', { sqliteReopened: true, comments: comments.length, checks, sendsBeforeRecovery: upstream().length })
    setFailure(true)
    await run(true)
    const routing = await journal()
    const attempts = routing.attempts.map(row => ({ model: row.model, result: row.result, tokens: row.usage?.totalTokens ?? null }))
    log('attempts', { attempts, upstream: upstream() })
    assert.equal(comments.length, 1)
    assert.equal(attempts[0].model, model)
    assert.equal(attempts.at(-1).model, standby)
    assert.equal(upstream().at(-1), 'second')
    assert.ok(attempts.some(row => ['unavailable', 'interrupted', 'rate-limit'].includes(row.result)))
    const ledger = new Map()
    const apply = page => {
      for (const row of page.rows ?? []) if (row.origin === 'gateway') ledger.set(row.id, row)
      for (const row of page.deleted ?? []) ledger.delete(row.id)
    }
    let cursor = begin
    for (let poll = 0; poll < 40; poll++) {
      const page = await read(cursor)
      apply(page)
      cursor = page.next_cursor
      if (!page.has_more && [...ledger.values()].some(row => row.provider === 'cc-second')) break
      await delay(150)
    }
    const snapshot = ledger.size
    apply(await read(begin))
    assert.equal(ledger.size, snapshot)
    const lines = [...ledger.values()].map(row => ({ provider: row.provider, status: row.status,
      input: row.in ?? row.input ?? 0, output: row.out ?? row.output ?? 0, cost: row.cost ?? 0, priced: row.priced }))
    log('gateway', { lines, uniqueRows: ledger.size })
    const charged = lines.filter(row => row.cost > 0).sort((a, b) => a.provider.localeCompare(b.provider))
    assert.deepEqual(charged.map(row => row.provider), ['cc-first', 'cc-second'])
    assert.ok(charged.every(row => row.input === 5 && row.output === 2 && row.priced))
    assert.ok(lines.some(row => row.status >= 400 && row.provider === 'cc-first'))
    const measured = routing.attempts.filter(row => row.result === 'completed')
    assert.deepEqual(measured.map(row => row.usage.totalTokens), [7, 7])
    for (const row of routing.attempts) await budgets.settle(row.id, undefined, 0)
    const receipts = await storage.transaction(instanceId, tx => Promise.all(measured.map(row => tx.get('usage-budget', 'receipt:' + row.id))))
    const amounts = receipts.map(row => row.charge.amounts.USD)
    for (let i = 0; i < amounts.length; i++) assert.ok(Math.abs(amounts[i] - charged[i].cost) < 1e-10)
    const [account] = (await budgets.list()).budgets
    assert.equal(account.used.calls, attempts.length)
    assert.equal(account.reserved.concurrency, 0)
    log('matched', { comments: comments.length, checks, charged: charged.length, measuredTokens: 14,
      controlledUSD: amounts, attempts: account.used.calls, unknownUsage: account.missingUsageCalls, repeatedCharges: 0 })
  } catch (error) {
    const state = storage && await journal().catch(() => undefined)
    const account = budgets && await budgets.list().catch(() => undefined)
    log('diagnostic', { comments: comments.length, checks, upstream: upstream(), results: state?.attempts.map(row => [row.result, row.usage?.totalTokens]),
      missingPrice: account?.budgets[0]?.priceUnknown, unknownUsage: account?.budgets[0]?.missingUsageCalls,
      exclusions: state?.choices.map(row => row.excluded), line: /cc-invoice-once[.]mjs:([0-9]+)/u.exec(error.stack ?? '')?.[1] })
    throw error
  } finally {
    setFailure(false)
    server.closeAllConnections()
    server.close()
    await close()
  }
}
