import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }, { NativeSessions }, { mountSessionPersistence }, { digest }, { resultReviewVersion }] =
  await reviewSources('engine', 'native-sessions', 'session-persistence', 'operation-approval', 'result-review')
const home = { instanceId: 'personal', conversationId: 'main' }
const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }
const root = fileURLToPath(new URL('../', import.meta.url))
const correction = 'Keep the old field name.'
const goal = 'Inspect the login contract.'

test('a Main correction joins the exact reply before the ordinary queue and carries its own step receipt',
  { timeout: 20_000 }, async t => {
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const requests = []
    const revise = 'Lead with the conclusion.'
    const { engine, sessions, native } = await fixture(t, function* (options) {
      const text = lastUserText(options)
      requests.push(text)
      if (requests.length === 1) {
        yield* [...textResponse('Opening. ')].slice(0, -1)
        yield* [...toolResponse('read_work_evidence', { workItemId: 'unknown', kind: 'report' })]
          .map(chunk => 'index' in chunk ? { ...chunk, index: 1 } : chunk)
      } else yield* textResponse(text === revise ? 'Conclusion first.' : 'New answer.')
    })
    native.on('tools/execute', async (request, next) => {
      entered.resolve()
      await release.promise
      return next()
    })
    const original = await engine.queueMainMessage({ ...home, commandId: 'first', text: 'Explain the results.' })
    const correction = { ...home, mode: 'correct', replyTo: original.messageId, commandId: 'revise', text: revise }
    try {
      await entered.promise
      await engine.queueMainMessage({ ...home, commandId: 'queued', text: 'Ordinary message.' })
      const receipt = await engine.queueMainMessage(correction)
      assert.equal(receipt.status, 'queued')
      assert.deepEqual(await engine.queueMainMessage(correction), receipt)
      await assert.rejects(engine.queueMainMessage({ ...correction, text: 'Other' }), { code: 'IDENTITY_CONFLICT' })
      const second = await engine.createMainConversation(home)
      await assert.rejects(engine.queueMainMessage({ ...correction, conversationId: second.conversationId }), { code: 'MAIN_TURN_STALE' })
    } finally { release.resolve() }
    await until(async () => (await engine.getMainInputReceipt({ ...home, commandId: 'queued' })).status === 'completed')
    assert.deepEqual(requests, ['Explain the results.', revise, 'Ordinary message.'])
    const receipt = await engine.getMainInputReceipt(correction)
    assert.equal(receipt.status, 'completed')
    assert.equal(receipt.correction.replyTo, original.messageId)
    assert.equal(receipt.correction.mode, 'same-turn')
    assert.equal(receipt.correction.firstRequest.step, 2)
    const page = await engine.getMainConversation(home)
    const replies = page.messages.filter(message => message.role === 'main')
    assert.equal(replies.length, 2)
    assert.match(replies[0].text, /Opening.*Conclusion first/su)
    assert.equal(page.works?.length ?? 0, 0)
    const events = await sessions.readSessionEvents(page.mainSessionId)
    assert.equal(events.filter(row => row.type === 'turn/start').length, 2)
    const late = { ...correction, commandId: 'late', text: 'Explain in more detail.' }
    await engine.sendMainMessage(late)
    const resumed = await engine.getMainInputReceipt(late)
    assert.equal(resumed.correction.mode, 'followup')
    assert.equal(resumed.correction.firstRequest.step, 1)
    assert.equal(requests.length, 4)
  })

for (const workerFirst of [false, true]) {
  test('one correction reaches both clocks, ' + (workerFirst ? 'work card first' : 'Main first'),
    { timeout: 20_000 }, async t => {
      const release = Promise.withResolvers()
      const entered = Promise.withResolvers()
      const requests = { main: [], worker: [] }
      const paths = []
      let work
      function* respond(options) {
        if (options.model === 'router') return yield* routerResponse(options)
        const text = lastUserText(options)
        if (text.startsWith('[Work update]')) return yield* textResponse('Received.')
        const calls = requests[options.model]
        calls.push(text)
        if (options.model === 'main') {
          if (calls.length === 1) return yield* toolResponse('delegate_work', { goal, constraints: 'Inspect only.', acceptanceCriteria: 'Read the contract.' })
          if (calls.length === 3) return yield* toolResponse('query_work', { workItemId: work.workItemId }, 'query')
          if (calls.length === 4) return yield* toolResponse('follow_up_work', { workItemId: work.workItemId, text }, 'redundant')
          return yield* textResponse('Reviewing.')
        }
        if (calls.length === 1) return yield* toolResponse('read_file', { path: 'contract.txt' }, 'before')
        if (calls.length === 2) return yield* toolResponse('read_file', { path: text === correction ? 'old.txt' : 'new.txt' }, 'choice')
        if (calls.length === 3) return yield* toolResponse('report_ready', { result: 'Checked.', evidence: 'Read old.txt.' }, 'reported')
        return yield* textResponse('Done.')
      }
      const { engine, native } = await fixture(t, respond, async (name, { path }) => {
        paths.push(path)
        if (paths.length === 1) await release.promise
        return { text: path }
      })
      const lookup = async () => (await engine.getMainConversation(home)).works[0]
      await engine.sendMainMessage({ ...home, commandId: 'start', environmentId: 'original', text: goal })
      await until(() => paths.length === 1)
      const card = await lookup()
      work = { workItemId: card.brief.workItemId, ticketId: card.receipt.ticketId, expectedTicketVersion: 1,
        expectedGeneration: card.control.assignment.generation }
      native.on('tools/execute', async (request, next) => {
        entered.resolve()
        await release.promise
        return next()
      })
      const inspect = await engine.queueMainMessage({ ...home, commandId: 'status', text: 'Inspect status.' })
      const direction = { ...home, commandId: 'original-correction', text: correction }
      const main = () => engine.queueMainMessage({ ...direction, mode: 'correct', replyTo: inspect.messageId, work })
      const worker = () => engine.directMainWork({ ...direction, ...work })
      try {
        await entered.promise
        if (workerFirst) await worker()
        await main()
        const receipt = await worker()
        const committed = await engine.getMainInputReceipt(direction)
        assert.equal(committed.correction.inputId, receipt.inputId)
        assert.equal(committed.messageId, receipt.source.id)
        assert.equal((await engine.getTicketDirection(work.ticketId)).inputs.length, 1)
      } finally { release.resolve() }
      await until(async () => (await lookup()).outcome?.status === 'success')
      await engine.effects.drain()
      const receipt = await engine.getMainInputReceipt(direction)
      assert.equal(receipt.correction.firstRequest.step, 2)
      assert.equal(requests.main[3], correction)
      assert.equal(requests.worker[1], correction)
      assert.deepEqual(paths, ['contract.txt', 'old.txt'])
      const page = await engine.getMainConversation(home)
      assert.equal(page.messages.filter(message => message.text === correction).length, 1)
      assert.equal(page.works.length, 1)
      assert.equal(page.works[0].followUps.length, 1)
      assert.equal(page.works[0].followUps[0].delivery.firstRequest.step, 2)
      assert.equal(page.works[0].followUps[0].inputId, receipt.correction.inputId)
    })
}

async function until(check) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const result = await check()
    if (result) return result
    await sleep(15)
  }
  assert.fail('Expected the original work to progress.')
}

async function fixture(t, respond, invoke, configure = () => {}) {
  const native = await nativeContext(undefined, respond, {
    persistence: ctx => mountSessionPersistence(ctx, memoryStorage(), 'turn-inputs'),
  })
  const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const environment = {
    kind: 'local', config: { id: 'original', instanceId: home.instanceId, root, allowedActorIds: ['alice'],
      permissions: ['read', 'write'], commands: {} },
    authorize() {},
    async probe() { return { online: true, root, version: '1', fingerprint: 'login', capabilities: ['read', 'write'] } },
    async prepare() { return { cwd: root, sanitize: text => text, invoke } },
  }
  configure(environment)
  const storage = memoryStorage()
  const engine = new Engine(storage, home.instanceId, source, { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.shutdown()
    await engine.effects.stop()
    await sessions.close()
    await native.fiber.dispose()
  })
  await engine.openMain(home)
  engine.effects.start()
  return { engine, sessions, native, storage }
}

test('Main admits a paired phone and stops its old turn if the same device pairs again', async t => {
  let requests = 0
  const { engine, native, storage } = await fixture(t, function* () {
    if (++requests === 2) yield* toolResponse('query_work', {})
    else yield* textResponse('Done.')
  })
  const device = { deviceId: 'writer', identityKey: 'fixture', pairedAt: 1, command: true }
  const link = { on: true, phones: [device] }
  await storage.transaction(home.instanceId, tx => tx.insert('phone-link-settings', 'link', link))
  native.on('tools/execute', async (_request, next) => {
    await storage.transaction(home.instanceId, tx => tx.replace('phone-link-settings', 'link',
      { ...link, phones: [{ ...device, pairedAt: 2 }] }))
    return next()
  })
  const send = commandId => engine.sendMainMessage({ ...home, commandId, clientId: 'phone:writer', text: 'Check progress.' })
  assert.equal((await send('first')).status, 'completed')
  await assert.rejects(send('interrupted'), /phone is no longer authorized/u)
  await assert.rejects(send('first'), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal(requests, 2)
  assert.equal((await send('new-pairing')).status, 'completed')
  await storage.transaction(home.instanceId, tx => tx.replace('phone-link-settings', 'link', { on: true, phones: [] }))
  await assert.rejects(send('revoked'), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal(requests, 3)
})

test('two parallel cards distinguish receipt, first model step and the subsequent action from background notes and old references',
  { timeout: 30000 }, async t => {
    const release = { A: Promise.withResolvers(), B: Promise.withResolvers() }
    const calls = { A: [], B: [] }, seen = { A: [], B: [] }, rows = new Map()
    const revise = { A: 'Read A-legacy.txt instead.', B: 'Check B-current.txt.' }
    const files = { A: 'A-legacy.txt', B: 'B-current.txt' }
    const items = ['A', 'B'].map(ref => ({ goal: ref, ref, constraints: 'Read only.', acceptanceCriteria: 'Read the requested file.' }))
    const { engine } = await fixture(t, function* (options) {
      if (options.model === 'router') return yield* routerResponse(options)
      const text = lastUserText(options)
      if (options.model === 'main') {
        if (text === 'Start A and B' && !completedToolCount(options)) return yield* toolResponse('delegate_work', { items })
        return yield* textResponse('Recorded.')
      }
      const name = text.match(/Goal:\n(A|B)/u)?.[1] ?? rows.get(options.sessionId)
      rows.set(options.sessionId, name)
      const users = options.messages.filter(row => row.role === 'user').flatMap(row => row.content.map(block => block.text))
      seen[name].push(users)
      if (seen[name].length === 1) return yield* toolResponse('read_file', { path: name + '-initial.txt' })
      if (seen[name].length === 2) return yield* toolResponse('read_file', { path: users.includes(revise[name]) ? files[name] : name + '-wrong.txt' })
      if (seen[name].length === 3) return yield* toolResponse('report_ready', { result: name + ' ready', evidence: 'Read ' + calls[name].at(-1) })
      yield* textResponse('Done.')
    }, async (name, args) => {
      assert.equal(name, 'read_file')
      const branch = args.path[0]
      calls[branch].push(args.path)
      if (calls[branch].length === 1) await release[branch].promise
      return { text: 'Contents of ' + args.path }
    })
    const card = async name => (await engine.getMainConversation(home)).works.find(row => row.brief.goal === name)
    const target = row => ({ ...home, ticketId: row.receipt.ticketId, workItemId: row.brief.workItemId })
    const command = row => ({ ...target(row), commandId: 'revise-' + row.brief.goal, text: revise[row.brief.goal],
      expectedTicketVersion: 1, expectedGeneration: row.control.assignment.generation })
    const history = async row => (await engine.getMainWorkDetail({ ...target(row), directionHistory: true,
      directionCommandId: command(row).commandId })).directionHistory.receipt
    await engine.sendMainMessage({ ...home, commandId: 'pair', environmentId: 'original', text: 'Start A and B' })
    const notes = ['CI succeeded.', 'Quoted old message: read A-wrong.txt.']
    let a, b
    try {
      await until(() => calls.A.length && calls.B.length)
      a = await card('A')
      b = await card('B')
      for (const [index, text] of notes.entries()) await engine.addTicketNote({ ticketId: a.receipt.ticketId,
        commandId: 'background-' + index, text, ...(index ? { sourceTicketId: b.receipt.ticketId } : {}) })
      await assert.rejects(engine.directMainWork({ ...command(a), commandId: 'wrong-ticket', ticketId: b.receipt.ticketId }),
        { code: 'TICKET_VERSION_CONFLICT' })
      await assert.rejects(engine.directMainWork({ ...command(a), commandId: 'stale', expectedGeneration: 'old' }), { code: 'STALE_ASSIGNMENT' })
      await engine.directMainWork(command(b))
      release.B.resolve()
      await until(async () => (await card('B')).status === 'success')
      assert.equal((await engine.getTicketDirection(a.receipt.ticketId)).inputs.length, 0)
      assert.equal((await engine.getTicketDirection(a.receipt.ticketId)).notes.length, 2)
      assert.equal(seen.A.length, 1)
      const accepted = await engine.directMainWork(command(a))
      assert.deepEqual(await engine.directMainWork(command(a)), accepted)
      const before = await history(a)
      assert.ok(before.receivedAt)
      assert.equal(before.firstRequest, undefined)
      assert.equal(before.response, undefined)
    } finally { release.A.resolve(); release.B.resolve() }
    await until(async () => (await card('A')).status === 'success')
    await engine.effects.drain()
    for (const row of [a, b]) {
      const name = row.brief.goal
      const second = seen[name][1]
      const receipt = await history(row)
      const [report] = (await engine.conversation(row.receipt.ticketId)).reportHistory
      assert.equal(receipt.firstRequest.mode, 'same-turn')
      assert.equal(receipt.firstRequest.step, 2)
      assert.equal(receipt.firstRequest.toolOffset, 1)
      assert.equal(receipt.receivedAt <= receipt.firstRequest.at, true)
      assert.equal(receipt.firstRequest.at <= receipt.response.actions[0].at, true)
      assert.equal(receipt.response.actions[0].at <= receipt.completedAt, true)
      assert.equal(receipt.response.directionVersion, 2)
      assert.equal(receipt.response.resultVersion, resultReviewVersion(report))
      assert.equal(receipt.reportId, report.id)
      assert.equal(receipt.response.actions.length, 1)
      assert.equal(receipt.response.actions[0].tool, 'read_file')
      assert.equal(receipt.response.actions[0].parameterDigest, digest({ path: files[name] }))
      assert.equal(receipt.response.audience.length, 64)
      assert.equal(second.filter(text => text === revise[name]).length, 1)
      assert.equal(second.includes(revise[name === 'A' ? 'B' : 'A']), false)
      assert.equal(notes.some(note => second.includes(note)), false)
      assert.deepEqual(calls[name], [name + '-initial.txt', files[name]])
      const deliveries = await until(async () => {
        const sent = (await engine.getTicketDeliveries(row.receipt.ticketId)).filter(delivery => delivery.reportId === report.id
          && delivery.state === 'sent')
        return sent.length && sent
      })
      assert.equal(deliveries.length, 1)
      assert.equal(deliveries[0].destination.actorId, source.actorId)
    }
  })

test('duplicate background completions keep one business consumption while the Worker remains active',
  { timeout: 20_000 }, async t => {
    const finished = Promise.withResolvers()
    let starts = 0
    let resumed = 0
    const { engine, storage } = await fixture(t, function* (options) {
      if (options.model === 'router') return yield* routerResponse(options)
      const text = lastUserText(options)
      const calls = completedToolCount(options)
      if (options.model === 'main') {
        if (calls || text.startsWith('[Work update]')) return yield* textResponse('Recorded.')
        return yield* toolResponse('delegate_work', { goal, constraints: 'Start one build.', acceptanceCriteria: 'Inspect output.' })
      }
      if (text.startsWith('Background job ')) {
        resumed++
        return yield* textResponse('Inspected the build. Continue waiting for the user.')
      }
      if (!calls) return yield* toolResponse('start_command', { name: 'build' })
      return yield* textResponse('Waiting for the build.')
    }, async () => assert.fail('No foreground invocation'), environment => {
      environment.config.commands.build = ['unused']
      environment.config.permissions.push('command')
      const prepare = environment.prepare.bind(environment)
      environment.prepare = async () => ({ ...await prepare(), async startCommand(command, id) {
        starts++
        return { id, command, done: finished.promise, read() { return { stdout: { text: 'built', lossy: false },
          stderr: { text: '', lossy: false } } }, terminate() {}, async waitForExit() { return true } }
      } })
    })
    await engine.sendMainMessage({ ...home, commandId: 'background', environmentId: 'original', text: goal })
    const card = await until(async () => (await engine.getMainConversation(home)).works[0]?.receipt?.ticketId
      && (await engine.getMainConversation(home)).works[0])
    const ticketId = card.receipt.ticketId
    await until(async () => (await engine.conversation(ticketId)).reason === 'worker-background')
    const [job] = await engine.listJobs(ticketId)
    await engine.effects.stop()
    const interrupted = Promise.withResolvers()
    const enqueue = engine.effects.enqueue.bind(engine.effects)
    engine.effects.enqueue = async (tx, request) => {
      if (request.payload.jobId === job.id) {
        interrupted.resolve()
        throw new Error('Notification interrupted after settlement')
      }
      return enqueue(tx, request)
    }
    try {
      finished.resolve({ exitCode: 0, cancelled: false, truncated: false, settled: true })
      await interrupted.promise
      const saved = await engine.getJob(ticketId, job.id)
      assert.equal(saved.state, 'exited')
      assert.equal(saved.resultDelivery.notifiedAt, undefined)
      assert.equal(saved.resultDelivery.consumed, undefined)
    } finally {
      engine.effects.enqueue = enqueue
      engine.effects.start()
    }
    await until(() => resumed === 1)
    await engine.effects.drain()
    const consumed = await engine.getJob(ticketId, job.id)
    assert.equal(consumed.resultDelivery.consumed.assignmentId, job.assignmentId)
    assert.ok(consumed.resultDelivery.notifiedAt <= consumed.resultDelivery.consumed.at)
    assert.equal(consumed.resultDelivery.resultVersion.length, 64)
    await storage.transaction(home.instanceId, tx => engine.effects.enqueue(tx, { key: 'repeated-device-completion',
      stream: 'relay', scope: ticketId, payload: { ticketId, jobId: job.id } }))
    await engine.effects.resume()
    assert.equal(resumed, 1)
    assert.equal(starts, 1)
  })

test('a correction received during report submission gets the next step, with a reason when handed back',
  { timeout: 20_000 }, async t => {
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const requests = []
    const { engine, native } = await fixture(t, function* (options) {
      if (options.model === 'router') return yield* routerResponse(options)
      const text = lastUserText(options)
      if (options.model === 'main') {
        if (completedToolCount(options) || text.startsWith('[Work update]')) return yield* textResponse('Recorded.')
        return yield* toolResponse('delegate_work', { goal, constraints: 'Read only.', acceptanceCriteria: 'Check the contract.' })
      }
      requests.push(text)
      if (requests.length === 1) return yield* toolResponse('read_file', { path: 'original.txt' }, 'read')
      if (requests.length === 2) return yield* toolResponse('report_ready', { result: 'Done.', evidence: 'Read the contract.' }, 'early')
      if (requests.length === 3) return yield* toolResponse('handback_input', { reason: 'Publishing exceeds read access.' }, 'handback')
      yield* textResponse('Returned.')
    }, async () => ({ text: 'Contract.' }))
    native.on('tools/execute', async (request, next) => {
      if (requests.length === 2) {
        entered.resolve()
        await release.promise
      }
      return next()
    })
    const card = async () => (await engine.getMainConversation(home)).works[0]
    await engine.sendMainMessage({ ...home, commandId: 'start', environmentId: 'original', text: goal })
    try {
      await entered.promise
      const { brief, receipt, control } = await card()
      await engine.directMainWork({ ...home, commandId: 'publish', text: 'Publish it.', ticketId: receipt.ticketId,
        workItemId: brief.workItemId, expectedTicketVersion: 1, expectedGeneration: control.assignment.generation })
    } finally { release.resolve() }
    await until(async () => (await card()).followUps?.[0]?.status === 'handed-back')
    await engine.effects.drain()
    const { followUps: [note], receipt } = await card()
    assert.equal(requests[2], 'Publish it.')
    assert.equal(note.adopted, false)
    assert.equal(note.delivery.firstRequest.step, 3)
    assert.equal(note.displayReason, 'Publishing exceeds read access.')
    assert.equal((await engine.conversation(receipt.ticketId)).reportHistory.length, 0)
  })

test('two Worker corrections respect the in-flight request boundary and survive a model retry once per action',
  { timeout: 20_000 }, async t => {
    const gates = [Promise.withResolvers(), Promise.withResolvers()]
    const paths = []
    const requests = []
    const revisions = [correction, 'Check the old field type too.']
    const { engine, native, sessions } = await fixture(t, function* (options) {
      if (options.model === 'router') return yield* routerResponse(options)
      if (options.model === 'main') {
        if (completedToolCount(options) || lastUserText(options).startsWith('[Work update]')) return yield* textResponse('Recorded.')
        return yield* toolResponse('delegate_work', { goal, constraints: 'Read only.', acceptanceCriteria: 'Check the contract.' })
      }
      const seen = options.messages.filter(message => message.role === 'user')
        .flatMap(message => message.content.map(block => block.text)).filter(text => revisions.includes(text))
      requests.push(seen)
      if (requests.length === 1) return yield* toolResponse('read_file', { path: 'original.txt' }, 'original')
      if (requests.length === 2) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'Retry this step.' } } }
        return
      }
      if (requests.length === 3) return yield* toolResponse('read_file', { path: seen[0] === correction ? 'old.txt' : 'new.txt' }, 'name')
      if (requests.length === 4) return yield* toolResponse('read_file', { path: seen.length === 2 ? 'type.txt' : 'other.txt' }, 'type')
      if (requests.length === 5) return yield* toolResponse('report_ready', { result: 'Checked.', evidence: paths.join(', ') }, 'verified')
      yield* textResponse('Done.')
    }, async (name, args) => {
      paths.push(args.path)
      await gates[paths.length - 1]?.promise
      return { text: args.path }
    })
    native.on('agent/request-error', async () => ({ kind: 'retry' }))
    await engine.sendMainMessage({ ...home, commandId: 'start', environmentId: 'original', text: goal })
    const card = async () => (await engine.getMainConversation(home)).works[0]
    try {
      for (const [index, text] of revisions.entries()) {
        await until(() => paths.length === index + 1)
        const { brief, receipt, control } = await card()
        const command = { ...home, commandId: 'revision-' + index, text, ticketId: receipt.ticketId, workItemId: brief.workItemId,
          expectedTicketVersion: index + 1, expectedGeneration: control.assignment.generation }
        const accepted = await engine.directMainWork(command)
        assert.deepEqual(await engine.directMainWork(command), accepted)
        gates[index].resolve()
      }
    } finally { for (const gate of gates) gate.resolve() }
    await until(async () => (await card()).outcome?.status === 'success')
    await engine.effects.drain()
    assert.deepEqual(paths, ['original.txt', 'old.txt', 'type.txt'])
    assert.deepEqual(requests.slice(0, 4), [[], [correction], [correction], revisions])
    const { followUps } = await card()
    assert.deepEqual(followUps.map(note => note.delivery.firstRequest.step), [2, 3])
    assert.deepEqual(followUps.map(note => note.delivery.outcome), ['ready', 'ready'])
    const history = await sessions.readSessionEvents(followUps[0].delivery.firstRequest.sessionId)
    for (const { delivery } of followUps) {
      assert.equal(history.filter(row => row.type === 'user/message' && row.data.id === delivery.messageId).length, 1)
    }
  })

for (const change of [false, true]) {
  test('the same Worker continues after a synchronous tool ' + (change ? 'with an accepted correction' : 'without a correction'),
    { timeout: 20_000 }, async t => {
      const release = Promise.withResolvers()
      const paths = []
      const requests = []
      function* respond(options) {
        if (options.model === 'router') return yield* routerResponse(options)
        if (options.model === 'main') {
          if (completedToolCount(options) || lastUserText(options).startsWith('[Work update]')) return yield* textResponse('Recorded.')
          return yield* toolResponse('delegate_work', { goal, constraints: 'Read only.', acceptanceCriteria: 'Read both files.' })
        }
        const users = options.messages.filter(message => message.role === 'user')
          .map(message => message.content.map(block => block.text).join(''))
        requests.push(users)
        switch (requests.length) {
          case 1: return yield* toolResponse('read_file', { path: 'contract.txt' }, 'contract')
          case 2: return yield* toolResponse('read_file', { path: users.includes(correction) ? 'old.txt' : 'new.txt' }, 'selected')
          case 3: return yield* toolResponse('report_ready', { result: 'Selected ' + paths.at(-1), evidence: 'Read both files.' }, 'report')
          default: return yield* textResponse('Done.')
        }
      }
      const { engine, sessions } = await fixture(t, respond, async (name, args) => {
        assert.equal(name, 'read_file')
        paths.push(args.path)
        if (paths.length === 1) await release.promise
        return { text: args.path }
      })
      await engine.sendMainMessage({ ...home, commandId: 'start', environmentId: 'original', text: goal })
      await until(() => paths.length === 1)
      const card = async () => (await engine.getMainConversation(home)).works[0]
      const { brief, receipt: { ticketId } } = await card()
      const [assignment] = (await engine.conversation(ticketId)).assignments
      let receipt
      try {
        if (change) {
          const command = { ...home, commandId: 'preserve', text: correction, ticketId, workItemId: brief.workItemId,
            expectedTicketVersion: 1, expectedGeneration: assignment.generation }
          receipt = await engine.directMainWork(command)
          assert.deepEqual(await engine.directMainWork(command), receipt)
          assert.equal(receipt.status, 'queued')
          assert.equal(receipt.directionVersion, 2)
        }
      } finally { release.resolve() }
      await until(() => paths.length >= 2)
      assert.deepEqual(paths, ['contract.txt', change ? 'old.txt' : 'new.txt'])
      assert.equal(requests[0].includes(correction), false)
      assert.equal(requests[1].includes(correction), change)
      await until(async () => (await card()).outcome?.status === 'success')
      await engine.effects.drain()
      const events = await sessions.readSessionEvents(assignment.sessionId)
      assert.equal(events.filter(row => row.type === 'turn/start').length, 1)
      const [report] = (await engine.conversation(ticketId)).reportHistory
      assert.equal(report.assignmentId, assignment.id)
      assert.equal(report.directionVersion, change ? 2 : 1)
      if (!change) return
      assert.equal(report.inputId, receipt.inputId)
      const { followUps } = await card()
      assert.equal(followUps.length, 1)
      const { delivery } = followUps[0]
      assert.equal(delivery.outcome, 'ready')
      assert.equal(delivery.assignmentId, assignment.id)
      assert.equal(delivery.firstRequest.generation, assignment.generation)
      assert.equal(delivery.firstRequest.mode, 'same-turn')
      assert.equal(delivery.firstRequest.step, 2)
      assert.equal(delivery.firstRequest.turn, events.find(row => row.type === 'turn/start').data.turn)
      assert.equal(events.filter(row => row.type === 'user/message' && row.data.id === delivery.messageId).length, 1)
      assert.equal(delivery.persistedSeq, events.find(row => row.type === 'user/message' && row.data.id === delivery.messageId).seq)
      assert.equal(delivery.reportId, report.id)
      assert.deepEqual(paths, ['contract.txt', 'old.txt'])
    })
}
