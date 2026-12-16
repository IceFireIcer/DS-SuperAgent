import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { ContextObservations } from '../dist/context-observations.js'
import { WorkObservations } from '../dist/work-observations.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

async function until(check, label) {
  const deadline = Date.now() + 45_000
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error(`Work observation did not reach ${label}.`)
    await sleep(50)
  }
}

function goalFromWorkerPrompt(text) {
  return text.match(/(?:^|\n)Goal:\n(.+?)(?:\n\n|$)/u)?.[1] ?? ''
}

function* reasoningResponse(reasoning, text) {
  yield { type: 'block-start', index: 0, blockType: 'reasoning' }
  yield { type: 'reasoning-delta', index: 0, text: reasoning }
  yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: reasoning } }
  yield { type: 'block-start', index: 1, blockType: 'text' }
  yield { type: 'text-delta', index: 1, text }
  yield { type: 'block-end', index: 1, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

test('work observations auto-discover bounded Router and Worker history with stable generations', { timeout: 90000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'r5-work-observations-'))
  const root = join(directory, 'workspace')
  await mkdir(root)

  function* respond(options) {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) {
        yield* textResponse('The observation activity was recorded.')
        return
      }
      if (calls === 0) {
        yield* toolResponse('delegate_work', text.includes('budget failure')
          ? { items: [{ goal: 'Exercise Router budget failure.', constraints: 'Keep the failure visible.', acceptanceCriteria: 'Record the failed Router attempt.' }] }
          : text.includes('gamma')
            ? { items: [{ goal: 'Investigate observation gamma.', constraints: 'Write only observed-gamma.txt.', acceptanceCriteria: 'Read observed-gamma.txt back.' }] }
          : {
            items: [
              { goal: 'Prepare observation alpha.', constraints: 'Write only observed-alpha.txt.', acceptanceCriteria: 'Read observed-alpha.txt back.' },
              { goal: 'Investigate observation beta.', constraints: 'Write only observed-beta.txt.', acceptanceCriteria: 'Read observed-beta.txt back.' },
            ],
          })
        return
      }
      yield* textResponse('Both observation workers were established.')
      return
    }
    if (options.model === 'router') {
      if (text.includes('budget failure')) {
        const tool = options.tools?.[0]
        const brief = JSON.parse(text.slice(text.indexOf('{')).trim())
        if (tool) yield* toolResponse(tool.name, { items: brief.requestedItems }, 'router-budget')
        else yield* textResponse('No Router tool was available.')
        return
      }
      yield* routerResponse(options)
      return
    }
    if (text.startsWith('Continue after resume.')) {
      yield* textResponse('The resumed Worker reviewed its retained Session.')
      return
    }
    const goal = goalFromWorkerPrompt(text)
    const file = goal.includes('alpha') ? 'observed-alpha.txt' : goal.includes('gamma') ? 'observed-gamma.txt' : 'observed-beta.txt'
    if (calls === 0) yield* toolResponse('write_file', { path: file,
      text: file.includes('alpha') ? `${file}\n${'observed alpha output '.repeat(600)}` : `${file}\n` })
    else if (calls === 1) yield* toolResponse('read_file', { path: file })
    else if (calls === 2) yield* toolResponse('report_ready', {
      result: `${file} was observed.`,
      evidence: `Read ${file} after writing it. ${'Verified output line.\n'.repeat(600)}`,
      artifacts: file,
    })
    else yield* reasoningResponse('Checking the saved result against the report. '.repeat(50), 'The report is recorded.')
  }

  const environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 25, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop()
    await engine.shutdown()
    await sessions.close()
    await native.fiber.dispose()
    await environment.close()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'observation-work', text: 'Prepare A and investigate B independently.' })
  await until(async () => {
    const history = await engine.getMainConversation({ instanceId: 'personal' })
    return history.works.length === 2 && history.works.every(work => work.status === 'success')
  }, 'both verified results')

  const first = await engine.getWorkObservations({ instanceId: 'personal', limit: 2 })
  assert.equal(first.items.length, 2)
  assert.ok(first.cursor)
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'gamma-observation', text: 'Investigate gamma separately.' })
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works.some(work => work.brief.goal.includes('gamma') && work.status === 'success'),
    'the independent gamma result')
  const insertedContinuation = await engine.getWorkObservations({ instanceId: 'personal', limit: 100, after: first.cursor })
  assert.equal(insertedContinuation.items.some(item => item.title.includes('gamma')), false,
    'a stable cursor continues the original snapshot rather than folding newer items into an older page')
  const freshFirst = await engine.getWorkObservations({ instanceId: 'personal', limit: 2 })
  const freshSecond = await engine.getWorkObservations({ instanceId: 'personal', limit: 2, after: freshFirst.cursor })
  const freshThird = freshSecond.cursor
    ? await engine.getWorkObservations({ instanceId: 'personal', limit: 2, after: freshSecond.cursor }) : { items: [] }
  const discovered = [...freshFirst.items, ...freshSecond.items, ...freshThird.items]
  assert.equal(discovered.length, 5, JSON.stringify(discovered.map(item => [item.role, item.workBriefId, item.workItemId, item.title])))
  assert.equal(new Set(discovered.map(item => item.id)).size, 5)
  assert.deepEqual(new Set(discovered.map(item => item.role)), new Set(['router', 'worker']))
  assert.equal(discovered.filter(item => item.role === 'worker').every(item => item.ticketId && item.generation && item.sessionId), true)

  const alpha = (await engine.getWorkObservations({ instanceId: 'personal', query: 'alpha' })).items.find(item => item.role === 'worker')
  assert.ok(alpha?.generation)
  assert.ok(alpha?.ticketId)
  const detail = await engine.readWorkObservation({ instanceId: 'personal', observationId: alpha.id,
    generation: alpha.generation, limit: 100 })
  assert.equal(detail.current, true)
  assert.equal(detail.historyStatus, 'available')
  assert.equal(detail.ticketId, alpha.ticketId)
  assert.equal(detail.messages[0].from, 'router')
  assert.equal(detail.messages[0].to, 'worker')
  assert.equal(detail.messages[0].text, alpha.title)
  assert.ok(detail.messages.some(message => message.from === 'worker' && message.to === 'router'))
  assert.equal(detail.events.some(event => event.kind === 'tool-call'), true)
  assert.equal(detail.events.some(event => event.kind === 'tool-result'), true)
  assert.equal(detail.events.some(event => event.kind === 'assistant-message'), true)
  const thinkingEvent = detail.events.find(event => event.thinking)
  assert.ok(thinkingEvent)
  assert.ok(thinkingEvent.thinking.startsWith('Checking the saved result against the report.'))
  assert.ok(thinkingEvent.thinkingDetailId)
  assert.equal(detail.facts.some(fact => fact.label === 'Directory' && fact.value === root), true)
  assert.equal(JSON.stringify(detail.events).includes(root), false, 'injected runtime context stays out of the transcript page')
  assert.equal(JSON.stringify(detail).includes('runtimeToken'), false, 'the projection does not expose assignment leases')
  assert.equal(detail.facts.some(fact => fact.label === 'Environment' && fact.value === 'product-workspace'), true)
  assert.equal(detail.facts.some(fact => fact.label === 'Evidence' && fact.value.includes('observed-alpha.txt')), true)
  assert.equal(detail.facts.some(fact => fact.label === 'Artifacts' && fact.value.includes('observed-alpha.txt')), true)
  assert.equal(detail.facts.some(fact => fact.label === 'Configuration revision' && fact.value === '1'), true)
  const oversizedEvent = detail.events.find(event => event.kind === 'tool-result' && event.detailId)
  assert.ok(oversizedEvent?.detailId)
  const eventDetail = await engine.readWorkObservationDetail({ instanceId: 'personal', observationId: alpha.id,
    generation: alpha.generation, detailId: oversizedEvent.detailId, limit: 700 })
  assert.equal(eventDetail.label, 'Tool output')
  assert.equal(eventDetail.text.length, 700)
  assert.ok(eventDetail.bytes > 700)
  assert.equal(eventDetail.hasMore, true)
  assert.equal(typeof eventDetail.next, 'number')
  const eventDetailNext = await engine.readWorkObservationDetail({ instanceId: 'personal', observationId: alpha.id,
    generation: alpha.generation, detailId: oversizedEvent.detailId, offset: eventDetail.next, limit: 700 })
  assert.notEqual(eventDetailNext.text, eventDetail.text)
  const thinkingDetail = detail.events.find(event => event.thinkingDetailId)
  assert.ok(thinkingDetail?.thinkingDetailId)
  const loadedThinking = await engine.readWorkObservationDetail({ instanceId: 'personal', observationId: alpha.id,
    generation: alpha.generation, detailId: thinkingDetail.thinkingDetailId, limit: 1200 })
  assert.equal(loadedThinking.label, 'Thinking process')
  assert.ok(loadedThinking.text.startsWith('Checking the saved result'))
  const evidenceFact = detail.facts.find(fact => fact.label === 'Evidence' && fact.detailId)
  assert.ok(evidenceFact?.detailId)
  const evidenceDetail = await engine.readWorkObservationDetail({ instanceId: 'personal', observationId: alpha.id,
    generation: alpha.generation, detailId: evidenceFact.detailId, limit: 1200 })
  assert.equal(evidenceDetail.label, 'Evidence')
  assert.equal(evidenceDetail.text.includes('Verified output line.'), true)
  assert.equal(evidenceDetail.bytes > evidenceDetail.text.length, true)
  const eventLocator = JSON.parse(Buffer.from(oversizedEvent.detailId, 'base64url').toString('utf8'))
  const guessedEventDetail = Buffer.from(JSON.stringify({ ...eventLocator, seq: eventLocator.seq + 100000 })).toString('base64url')
  await assert.rejects(engine.readWorkObservationDetail({ instanceId: 'personal', observationId: alpha.id,
    generation: alpha.generation, detailId: guessedEventDetail }), { code: 'NOT_FOUND' })

  const firstGeneration = alpha.generation
  const config = await engine.getRoleConfig()
  await engine.updateRoleConfig({ commandId: 'observe-config-v2', expectedRevision: config.revision,
    roles: { ...config.roles, worker: { ...config.roles.worker,
      instructions: '{{goal}} {{constraints}} Use the replacement configuration.' } } })
  await engine.stopTicket({ commandId: 'observe-stop', ticketId: alpha.ticketId, reason: 'Create a retained generation.' })
  await engine.resumeTicket({ commandId: 'observe-resume', ticketId: alpha.ticketId })
  await until(async () => {
    const conversation = await engine.conversation(alpha.ticketId)
    return conversation.assignments[0]?.generation !== firstGeneration
  }, 'the replacement Assignment generation')
  const refreshed = (await engine.getWorkObservations({ instanceId: 'personal', query: 'alpha' })).items.find(item => item.role === 'worker')
  assert.notEqual(refreshed.generation, firstGeneration)
  assert.equal(refreshed.current, true)
  assert.notEqual(refreshed.status, 'success', 'a replacement generation does not inherit the old verified outcome')
  const old = await engine.readWorkObservation({ instanceId: 'personal', observationId: alpha.id, generation: firstGeneration })
  assert.equal(old.current, false)
  assert.equal(old.events.some(event => event.text.includes('Continue after resume.')), false)
  assert.match(old.nextStep, /current generation/u)
  assert.equal(old.generations.some(generation => generation.generation === firstGeneration && !generation.current), true)
  assert.equal(old.generations.some(generation => generation.generation === refreshed.generation && generation.current), true)
  const current = await engine.readWorkObservation({ instanceId: 'personal', observationId: alpha.id, generation: refreshed.generation })
  assert.equal(current.current, true)
  await assert.rejects(engine.readWorkObservationDetail({ instanceId: 'personal', observationId: alpha.id,
    generation: refreshed.generation, detailId: evidenceFact.detailId }), { code: 'NOT_FOUND' })
  assert.equal(current.facts.some(fact => fact.label === 'Configuration revision' && fact.value === '2'), true)
  const alphaWork = (await engine.getMainConversation({ instanceId: 'personal' })).works.find(work => work.brief.goal.includes('alpha'))
  assert.equal(alphaWork.brief.configurationRevision, 1, 'the Worker projection does not reuse the earlier Main revision')
  assert.equal(current.events.some(event => event.text.includes('Prepare observation alpha.')), false,
    'the replacement generation does not expose the earlier generation transcript')

  const routerObservations = (await engine.getWorkObservations({ instanceId: 'personal', limit: 100 })).items
    .filter(item => item.role === 'router')
  assert.equal(routerObservations.length, 2)
  const firstRouter = routerObservations.find(item => {
    const decoded = JSON.parse(Buffer.from(item.id, 'base64url').toString('utf8'))
    return decoded.workBriefId === alpha.workBriefId
  })
  const gammaRouter = routerObservations.find(item => item.id !== firstRouter.id)
  const firstRouterHistory = await engine.readWorkObservation({ instanceId: 'personal', observationId: firstRouter.id, limit: 100 })
  const gammaRouterHistory = await engine.readWorkObservation({ instanceId: 'personal', observationId: gammaRouter.id, limit: 100 })
  assert.equal(JSON.stringify(firstRouterHistory.events).includes('observation gamma'), false,
    'a Router observation excludes another WorkBrief from the shared Router Session')
  const routerTurns = firstRouterHistory.facts.find(fact => fact.label === 'Router turns')?.value ?? ''
  assert.match(routerTurns, /route@v1:/u)
  const latestRouterRevision = [...routerTurns.matchAll(/(?:route|update)@v(\d+):/gu)].at(-1)?.[1]
  assert.equal(firstRouterHistory.facts.find(fact => fact.label === 'Configuration revision')?.value, latestRouterRevision)
  assert.equal(JSON.stringify(gammaRouterHistory.events).includes('observation gamma'), true)
  assert.equal(JSON.stringify(gammaRouterHistory.events).includes('observation alpha'), false)

  const routerCount = routerObservations.length
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'router-budget-failure', text: 'Trigger Router budget failure.' })
  await until(async () => (await engine.getWorkObservations({ instanceId: 'personal', limit: 100 })).items
    .filter(item => item.role === 'router').length > routerCount, 'the failed Router attempt record')
  const failedRouter = (await engine.getWorkObservations({ instanceId: 'personal', limit: 100 })).items
    .filter(item => item.role === 'router').sort((left, right) => right.createdAt - left.createdAt)[0]
  await until(async () => (await engine.readWorkObservation({ instanceId: 'personal', observationId: failedRouter.id, limit: 100 }))
    .facts.some(fact => fact.label === 'Router turns' && fact.value.includes('failed') && fact.value.includes('STEP_BUDGET')),
  'the failed Router turn audit')
  const failedRouterUses = await engine.getRoleConfigUses(failedRouter.sessionId)
  assert.equal(failedRouterUses.some(use => use.role === 'router' && use.revision === 2), true,
    'a failed Router attempt records the revision it actually used')

  const sessionRoot = join(directory, 'sessions')
  const sessionFiles = (await readdir(sessionRoot, { recursive: true }))
    .filter(file => file.includes(firstRouterHistory.sessionId) && !file.endsWith(firstRouterHistory.sessionId))
  assert.ok(sessionFiles.length > 0)
  await Promise.all(sessionFiles.map(file => rm(join(sessionRoot, file), { force: true })))
  const missing = await engine.readWorkObservation({ instanceId: 'personal', observationId: firstRouter.id, limit: 100 })
  assert.equal(missing.historyStatus, 'missing')
  assert.deepEqual(missing.events, [])

  await assert.rejects(engine.readWorkObservation({ instanceId: 'personal', observationId: alpha.id, generation: 'guessed-generation' }), { code: 'NOT_FOUND' })
  await assert.rejects(engine.getWorkObservations({ instanceId: 'team' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(engine.getWorkObservations({ instanceId: 'personal', limit: 2, query: 'different', after: first.cursor }), { code: 'INVALID_INPUT' })
})

test('context follows physical Router handoffs, isolates shared Sessions and checks Worker generation and work grants', async t => {
  const root = await mkdtemp(join(tmpdir(), 'work-observer-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  t.after(async () => { await storage.close(); await rm(root, { recursive: true, force: true }) })
  const instanceId = 'personal'
  const log = new ContextObservations(storage, instanceId)
  const history = [
    { type: 'tool/call', seq: 10, data: { id: 'memory-call', name: 'read_memory' } },
    { type: 'tool/result', seq: 11, data: { message: { toolCallId: 'memory-call', content: [{ type: 'text', text: 'Private note' }] } } },
    { type: 'tool/call', seq: 12, data: { id: 'file-call', name: 'read_file' } },
    { type: 'tool/result', seq: 13, data: { message: { toolCallId: 'file-call', content: [{ type: 'text', text: '{"password":"fictional value"}' }] } } },
  ]
  const view = new WorkObservations(storage, instanceId, { readSessionEvents: async () => history }, { history: async () => [] })
  const brief = { id: 'brief', instanceId, mainId: 'main-id', routerSessionId: 'router', createdAt: 1,
    goal: 'Review', constraints: 'Read only', acceptanceCriteria: 'Verify' }
  const link = { ticketId: 'ticket', workBriefId: brief.id, workItemId: 'item' }
  const address = fields => Buffer.from(JSON.stringify({ version: 1, workBriefId: brief.id, ...fields })).toString('base64url')
  const router = { instanceId, observationId: address({ role: 'router' }) }
  const worker = { instanceId, observationId: address({ role: 'worker', ...link }), generation: 'current' }
  const current = { id: 'second', ticketId: 'ticket', generation: 'current', sessionId: 'worker-b', state: 'running',
    sessionStartSeq: 10, sessionEndSeq: 15, createdAt: 20 }
  const previous = { ...current, id: 'first', sessionId: 'worker-a', state: 'ended', generation: 'old', createdAt: 10 }
  await storage.transaction(instanceId, async tx => {
    await tx.insert('main-state', 'main', { instanceId, mainId: brief.mainId, mainSessionId: 'main-session', generation: 0, routerSessionId: 'router' })
    await tx.insert('main-state', 'main-conversation:other:main', { instanceId, mainId: 'other', conversationId: 'other', mainSessionId: 'other-session' })
    await tx.insert('work-brief', brief.id, brief)
    await tx.insert('work-router-state', 'router', { routerSessionId: 'router', sessionId: 'router-b', generation: 1 })
    for (const [generation, sessionId] of [[0, 'router-a'], [1, 'router-b']]) {
      const id = `${JSON.stringify(['work-router-turn', brief.id])}:${generation}`
      await tx.insert('work-router-turn', id, { id, workBriefId: brief.id, routerSessionId: 'router', sessionId, generation,
        status: 'completed', createdAt: generation + 10, updatedAt: generation + 15, startSeq: 10, endSeq: 15,
        ...(generation ? {} : { handoffReason: 'CONTEXT_WINDOW' }) })
    }
    await tx.insert('work-item', 'item', { ...brief, id: 'item', workBriefId: brief.id })
    await tx.insert('work-receipt', 'item', { status: 'accepted', ...link })
    await tx.insert('work-item-ticket', 'item', link)
    await tx.insert('work-ticket', 'ticket', link)
    await tx.insert('ticket', 'ticket', { id: 'ticket', instanceId, triggerId: 'trigger', mandateId: 'mandate', state: 'open' })
    await tx.insert('trigger', 'trigger', { id: 'trigger', instanceId })
    await tx.insert('assignment', 'ticket', current)
    for (const item of [previous, current]) await tx.insert('assignment-history', `${JSON.stringify(['assignment-history', 'ticket'])}:${item.id}`, item)
    await tx.insert('product-memory-access', 'item', { revision: 1, enabled: true })
    await tx.insert('product-memory', 'note', { id: 'note', status: 'active', revision: 1, scope: { kind: 'work', workItemId: 'item' }, text: 'Private note' })
  })
  const record = (scope, fields) => log.record({ scope, startSeq: 10, endSeq: 15, events: [], ...fields })
  await record({ role: 'router', sessionId: 'router-a', generation: 0 })
  await record({ role: 'router', sessionId: 'router-b', generation: 1 })
  await record({ role: 'router', sessionId: 'router-b', generation: 1 }, { startSeq: 16, endSeq: 20, model: 'other-brief' })
  const page = await view.context({ ...router, limit: 1 })
  assert.deepEqual(page.items.map(row => row.generation), ['1'])
  const older = await view.context({ ...router, after: page.cursor })
  assert.deepEqual(older.items.map(row => row.generation), ['0'])
  assert.deepEqual(older.items[0].handoff, { reason: 'CONTEXT_WINDOW', generation: '1' })
  await assert.rejects(view.context({ ...router, conversationId: 'other' }), { code: 'NOT_FOUND' })
  await assert.rejects(view.context({ ...worker, generation: 'unknown' }), { code: 'NOT_FOUND' })
  await record({ role: 'worker', ticketId: 'ticket', sessionId: 'worker-b', generation: 'current' }, {
    recall: JSON.stringify({ tool: 'read_memory', scope: 'work', id: 'note', summary: 'Private note' }) })
  await record({ role: 'worker', ticketId: 'ticket', sessionId: 'worker-a', generation: 'old' }, { forkedSessionId: 'worker-b' })
  const archived = (await view.context({ ...worker, generation: 'old' })).items
  assert.equal(archived[0].current, false)
  assert.equal(archived[0].handoff.generation, 'current')
  assert.equal((await view.context(worker, {})).items[0].origins[0].id, 'note')
  await storage.transaction(instanceId, tx => tx.replace('product-memory-access', 'item', { revision: 2, enabled: false }))
  assert.equal((await view.context(worker, {})).items[0].origins[0].id, undefined)
  const detail = await view.read(brief.mainId, { ...worker, after: 10 })
  assert.doesNotMatch(JSON.stringify(detail), /Private note|fictional value/u)
  assert.match(detail.events.at(-1).detail, /redacted/u)
  const detailId = Buffer.from(JSON.stringify({ version: 1, kind: 'event', sessionId: current.sessionId, seq: 11 })).toString('base64url')
  await assert.rejects(view.detail(brief.mainId, { ...worker, detailId }), { code: 'NOT_FOUND' })
})
