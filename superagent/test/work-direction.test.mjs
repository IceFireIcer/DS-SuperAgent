import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const compiled = await build({ stdin: { resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), contents: `
  export * from './work-direction.ts'
  export { WorkInputs } from './work-inputs.ts'
  export { WorkDelegation } from './work-delegation.ts'
  export { MainConversation } from './main-conversation.ts'
  export { recordWorkCheckpoint } from './work-checkpoints.ts'
` }, platform: 'node', target: 'node24', bundle: true, format: 'esm', packages: 'external', write: false })
const entry = new URL('?work-direction', import.meta.url).href
const loader = registerHooks({ load(url, context, next) {
  if (url === entry) return { format: 'module', shortCircuit: true, source: compiled.outputFiles[0].contents }
  return next(url, context)
} })
const { WorkInputs, WorkDelegation, MainConversation, recordWorkCheckpoint, assertWorkDirectionIn,
  workDirectionFingerprint, workDirectionIn } = await import(entry).finally(() => loader.deregister())

const instanceId = 'fixture'
const mainId = 'main-owner'
const source = { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] }
const request = { instanceId, conversationId: 'main', workItemId: 'installer', ticketId: 'install',
  commandId: 'request-1', text: '保留 Windows 10 支持', expectedTicketVersion: 1, expectedGeneration: 'g1' }

async function fixture() {
  const tables = {}
  const effects = []
  const tx = {
    instanceId,
    async get(kind, id) { return structuredClone(tables[kind]?.[id]) },
    async insert(kind, id, value) {
      const rows = tables[kind] ??= {}
      assert.equal(rows[id], undefined, `duplicate ${kind}`)
      rows[id] = structuredClone(value)
      return true
    },
    async replace(kind, id, value) {
      if (!tables[kind]?.[id]) return false
      tables[kind][id] = structuredClone(value)
      return true
    },
    async remove(kind, id) { return delete tables[kind]?.[id] },
    async scan(kind, { after = '', limit }) {
      const ids = Object.keys(tables[kind] ?? {}).sort().filter(id => id > after)
      const items = ids.slice(0, limit).map(id => ({ id, value: structuredClone(tables[kind][id]) }))
      return { items, cursor: ids.length > limit ? items.at(-1).id : undefined }
    },
  }
  const storage = { transaction: async (id, run) => {
    assert.equal(id, instanceId)
    return run(tx)
  } }
  const inputs = new WorkInputs(storage, instanceId, source, {}, async (_tx, effect) => effects.push(effect))
  const work = new WorkDelegation({ storage, instanceId, source,
    applyFollowUp: (transaction, command) => inputs.attachMainFollowUp(transaction, command) })
  const main = new MainConversation(storage, instanceId, source, { mainRoute: true }, undefined, () => work)
  const workBriefId = 'release'
  const sourceEventId = 'source'
  await tx.insert('main-state', 'main', { instanceId, conversationId: 'main', mainId, mainSessionId: 'session',
    routerSessionId: 'router', generation: 0, sequence: 0, activeCommand: 'independent' })
  await tx.insert('work-brief', workBriefId, { instanceId, mainId, id: workBriefId, sourceEventId, goal: 'Release',
    authorization: { kind: 'authorized-main-actor', actorId: source.actorId, sourceInstanceId: source.sourceInstanceId } })
  await tx.insert('work-split', workBriefId, { workBriefId, sourceEventId, itemIds: ['installer', 'docs'], fingerprint: 'plan' })
  for (const [workItemId, ticketId, goal] of [['installer', 'install', 'Test installation'], ['docs', 'guide', 'Review docs']]) {
    const link = { workBriefId, workItemId, ticketId }
    await tx.insert('work-item', workItemId, { id: workItemId, workBriefId, sourceEventId, goal })
    await tx.insert('work-ticket', ticketId, link)
    await tx.insert('work-item-ticket', workItemId, link)
    await tx.insert('work-receipt', workItemId, { ...link, status: 'accepted' })
    const triggerId = `trigger-${ticketId}`
    const mandateId = `mandate-${ticketId}`
    const decisionId = `decision-${ticketId}`
    await tx.insert('ticket', ticketId, { instanceId, id: ticketId, state: 'open', triggerId, mandateId, directionVersion: 1 })
    await tx.insert('trigger', triggerId, { instanceId, id: triggerId, text: goal, eventId: sourceEventId,
      source: { kind: 'desktop', actorId: source.actorId, sourceInstanceId: source.sourceInstanceId } })
    await tx.insert('mandate', mandateId, { instanceId, id: mandateId, decisionId })
    await tx.insert('decision', decisionId, { instanceId, id: decisionId, triggerId, outcome: 'accept' })
    await tx.insert('intent', ticketId, { instanceId, ticketId, state: 'ready', reason: 'ready-report' })
    const assignmentId = `worker-${ticketId}`
    const sessionId = `session-${ticketId}`
    await tx.insert('assignment', ticketId, { ticketId, id: assignmentId, generation: 'g1', sessionId, state: 'running' })
    await tx.insert('report', ticketId, { kind: 'ready', id: `report-${ticketId}`, ticketId, assignmentId, sessionId,
      directionVersion: 1, result: `${goal} passed`, evidence: 'fixture', createdAt: 1 })
    await recordWorkCheckpoint(tx, { ticketId, stage: 'plan', decision: 'Test a clean install', excluded: ['Upgrade only'] })
  }
  function read(extra = {}, clientId) {
    const detail = { instanceId, conversationId: 'main', mainId, workBriefId, workItemId: 'installer', ticketId: 'install',
      intake: 'accepted', assignment: tables.assignment.install, directionVersion: tables.ticket.install.directionVersion }
    return workDirectionIn(tx, detail, { ...detail, directionHistory: true, ...extra }, source, clientId)
  }
  return { tx, main, inputs, tables, read, effects }
}

test('one Main direction survives replay, keeps the parallel result and labels a late report as historical', async () => {
  const { tx, main, tables, read, effects, inputs } = await fixture()
  const peer = structuredClone(tables.report.guide)
  assert.equal((await read()).current, 'Test installation')
  await assertWorkDirectionIn(tx, request, mainId)
  const receipt = await main.directWork(request)
  assert.deepEqual(await main.directWork(request), receipt)
  assert.equal(tables['main-state'].main.activeCommand, 'independent')
  assert.equal(tables['main-state'].main.sequence, 1)
  assert.equal(effects.length, 1)
  assert.equal(tables.ticket.install.directionVersion, 2)
  assert.equal(tables.intent.install.reason, 'followup-pending')
  assert.equal(tables.ticket.guide.directionVersion, 1)
  assert.deepEqual(tables.report.guide, peer)
  const late = { ...tables.report.install, id: 'late', result: 'Verified Windows 11 only' }
  await tx.insert('report-history', `${JSON.stringify(['report-history', 'install'])}:late`, late)
  const check = () => read({ directionCommandId: request.commandId })
  const history = await check()
  assert.equal(history.checkedCommandId, request.commandId)
  assert.equal(history.receipt.id, receipt.id)
  assert.equal(history.receipt.status, 'queued')
  assert.equal(history.current, request.text)
  assert.equal(history.peers[0].result, peer.result)
  assert.equal(history.entries.find(row => row.id === late.id).current, false)
  const old = history.entries.find(row => row.stage === 'plan')
  assert.equal(old.state, 'superseded')
  assert.deepEqual(old.excluded, ['Upgrade only'])
  const { inputId } = receipt
  const { id: assignmentId, sessionId } = tables.assignment.install
  const input = await inputs.claimDelivery(tx, tables['work-input'][inputId], { assignmentId, sessionId })
  await inputs.recordSent(tx, inputId)
  assert.equal((await check()).receipt.status, 'delivering')
  await inputs.recordPersisted(tx, inputId, assignmentId, input.delivery.messageId, 9)
  assert.equal((await check()).receipt.status, 'persisted')
  Object.assign(tables.intent.install, { state: 'running', reason: 'worker-running' })
  assert.equal((await check()).receipt.status, 'processing')
  await inputs.completeDelivery(tx, inputId, 'ready')
  assert.equal((await check()).receipt.status, 'ready')
})

test('handback and exhaustion are separate from adoption', async () => {
  for (const outcome of ['handed-back', 'expired']) {
    const { tx, main, inputs, tables, read } = await fixture()
    const { inputId } = await main.directWork(request)
    const { id: assignmentId, sessionId } = tables.assignment.install
    await inputs.claimDelivery(tx, tables['work-input'][inputId], { assignmentId, sessionId })
    if (outcome === 'expired') await inputs.exhaustDelivery(tx, inputId)
    else await inputs.handback(tx, request.ticketId, inputId, 'Confirm edition')
    const { receipt } = await read({ directionCommandId: request.commandId })
    assert.equal(receipt.status, outcome)
  }
})

test('direction counts separate follow-up, cancellation, superseded runs and unconfirmed receipts', async () => {
  const { tx, main, inputs, tables, read } = await fixture()
  const { inputId } = await main.directWork(request)
  const original = tables.assignment.install
  const input = await inputs.claimDelivery(tx, tables['work-input'][inputId], { assignmentId: original.id, sessionId: original.sessionId })
  await inputs.recordFirstRequest(tx, input, original, { sessionId: original.sessionId, turn: 3, step: 1, at: Date.now() }, 'followup', 0)
  assert.equal((await read()).pageCounts.followup, 1)
  await tx.insert('assignment-history', JSON.stringify(['assignment-history', 'install']) + ':' + original.id, original)
  tables.assignment.install = { ...original, id: 'new', generation: 'g2', sessionId: 'next' }
  assert.equal((await read()).pageCounts.superseded, 1)
  tables['work-input'][inputId].delivery.firstRequest.generation = 'unknown'
  assert.equal((await read()).pageCounts.unconfirmed, 1)
  tables.ticket.install.constraint = { kind: 'stopped', reason: 'Cancelled by user' }
  await main.directWork({ ...request, commandId: 'stopped-legacy', expectedTicketVersion: undefined, expectedGeneration: undefined })
  assert.equal((await read()).pageCounts.cancelled, 1)
})

test('a changed link, generation, stop or version blocks admission while legacy command hashes remain readable', async () => {
  const { tx, tables } = await fixture()
  const check = extra => assertWorkDirectionIn(tx, { ...request, ...extra }, mainId)
  const legacy = { ...request, expectedGeneration: undefined, expectedTicketVersion: undefined }
  const fingerprint = createHash('sha256').update(JSON.stringify(['installer', 'install', request.text])).digest('hex')
  assert.equal(workDirectionFingerprint(legacy), fingerprint)
  assert.notEqual(workDirectionFingerprint(request), fingerprint)
  await assert.rejects(check({ expectedTicketVersion: 0 }), { code: 'INVALID_INPUT' })
  await assert.rejects(check({ expectedTicketVersion: 2 }), { code: 'TICKET_VERSION_CONFLICT' })
  await assert.rejects(check({ expectedGeneration: 'g2' }), { code: 'STALE_ASSIGNMENT' })
  await assert.rejects(check({ expectedGeneration: undefined }), { code: 'STALE_ASSIGNMENT' })
  tables.ticket.install.constraint = { kind: 'stopped' }
  await assert.rejects(check({}), { code: 'TICKET_VERSION_CONFLICT' })
  delete tables.ticket.install.constraint
  tables['work-ticket'].install.workItemId = 'docs'
  await assert.rejects(check({}), { code: 'TICKET_VERSION_CONFLICT' })
})

test('a history cursor is bound to its run and principal, remote reads omit local evidence and revoked reads fail', async () => {
  const { tx, read, tables } = await fixture()
  for (let index = 0; index < 18; index++) {
    await recordWorkCheckpoint(tx, { ticketId: 'install', stage: 'progress', decision: `Step ${index}` })
  }
  const first = await read()
  assert.equal(first.entries.length, 16)
  const second = await read({ directionCursor: first.cursor })
  assert.equal(new Set([...first.entries, ...second.entries].map(row => row.id)).size, 20)
  assert.equal(second.cursor, undefined)
  tables.assignment.install.generation = 'g2'
  await assert.rejects(read({ directionCursor: first.cursor }), { code: 'WORK_VERSION_CHANGED' })
  await tx.insert('client', 'remote', { id: 'remote', grants: [{ instanceId, capabilities: ['read'] }] })
  const remote = await read({}, 'remote')
  assert.equal(remote.canFollowUp, false)
  assert.deepEqual(remote.entries, [])
  assert.deepEqual(remote.peers, [])
  await assert.rejects(assertWorkDirectionIn(tx, { ...request, clientId: 'remote' }, mainId), { code: 'INSTANCE_NOT_AUTHORIZED' })
  tables.client.remote.revokedAt = 3
  await assert.rejects(read({}, 'remote'), { code: 'CLIENT_REVOKED' })
})
