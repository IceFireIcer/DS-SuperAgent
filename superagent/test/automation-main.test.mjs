import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createProductHost } from '../dist/index.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

async function until(label, read) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const result = await read()
    if (result) return result
    await delay(50)
  }
  assert.fail(`Timed out waiting for ${label}`)
}

async function fixture(t) {
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const root = await mkdtemp(join(await realpath(tmpdir()), '.dsh-test-automation-'))
  const workspaceRoot = join(root, 'personal')
  const selected = join(root, 'selected')
  const state = join(root, 'state')
  let host, native
  t.after(async () => {
    await host?.close()
    await native?.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await Promise.all([mkdir(workspaceRoot), mkdir(selected), mkdir(state)])
  const calls = []
  const progress = []
  native = await nativeContext(join(root, 'sessions'), function* (request) {
    const text = lastUserText(request)
    const completed = completedToolCount(request)
    const tools = request.tools.map(tool => tool.name)
    calls.push(request.model)
    if (request.model === 'main') {
      if (text.startsWith('Progress ')) {
        if (!completed) yield* toolResponse('query_referenced_progress', { workItemId: text.slice('Progress '.length) })
        else {
          progress.push(JSON.stringify(request.messages.filter(message => message.role === 'tool').at(-1)))
          yield* textResponse('Progress checked.')
        }
      } else if (!completed && (text.includes('[Scheduled occurrence]') && text.includes('Verify work') || text === 'Create personal work.')) {
        yield* toolResponse('delegate_work', { goal: 'Check the requested file.', constraints: 'Use the assigned directory.',
          acceptanceCriteria: 'Read back the file and report the result.' })
      } else yield* textResponse(text.includes('[Work update]') ? 'Received the work update.' : 'Request noted.')
    } else if (request.model === 'router') {
      if (!tools.includes('establish_proactive_ticket')) yield* routerResponse(request)
      else if (!completed) yield* toolResponse('establish_proactive_ticket', {})
      else yield* textResponse('Ticket recorded.')
    } else if (tools.includes('submit_preparation')) {
      if (!completed) yield* toolResponse('write_file', { path: 'review.md', text: 'Prepared evidence.' })
      else if (completed === 1) yield* toolResponse('submit_preparation', { summary: 'Review prepared.',
        evidence: 'See review.md.', paths: '["review.md"]' })
      else yield* textResponse('Preparation submitted.')
    } else if (!completed) yield* toolResponse('write_file', { path: 'verified.txt', text: 'verified' })
    else if (completed === 1) yield* toolResponse('read_file', { path: 'verified.txt' })
    else if (completed === 2 && tools.includes('run_shell')) {
      yield* toolResponse('run_shell', { command: `node -e "if (require('node:fs').readFileSync('verified.txt', 'utf8') !== 'verified') process.exit(1)"` })
    } else if (completed === (tools.includes('run_shell') ? 3 : 2)) yield* toolResponse('report_ready', {
      result: 'Checked the file.', evidence: 'Read back verified.txt.', artifacts: 'verified.txt' })
    else yield* textResponse('Report recorded.')
  })
  const config = { instanceId: 'personal', actorId: 'alice', databasePath: join(state, 'state.sqlite'), workspaceRoot,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  const restart = async () => {
    await host?.close()
    host = await createProductHost(native, config)
  }
  await restart()
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId: config.instanceId, ...payload })
  const personal = await call('history')
  const other = (await call('workspace-list')).workspaces[0]
  const empty = await call('workspace-save', { commandId: 'empty', expectedRevision: 0, name: 'Research', projectIds: [] })
  const authorize = async () => {
    const directory = await call('directory-register', { commandId: 'register', path: selected })
    const project = await call('workspace-project-save', { commandId: 'project', name: 'Notes', expectedRevision: 0,
      environmentIds: [directory.id] })
    await call('workspace-save', { workspaceId: empty.id, commandId: 'link', expectedRevision: empty.revision,
      name: 'Research', projectIds: [project.id] })
    return { workspaceId: empty.id, projectId: project.id, environmentId: directory.id }
  }
  let revision = 0
  const pause = paused => call('execution-pause-set', { commandId: `background-${revision}`, scope: 'background',
    paused, expectedRevision: revision++ })
  const wake = async at => {
    await pause(true)
    t.mock.timers.setTime(at)
    await pause(false)
  }
  const schedule = async (commandId, target, at, text = 'Check progress.') => {
    const rule = await call('schedule-create', { commandId, title: commandId, text, timezone: 'UTC', when: { kind: 'at', at }, target })
    return rule.ruleId
  }
  const read = async ruleId => (await call('schedule-read', { ruleId })).occurrences[0]
  const automation = async () => (await call('main-conversations')).items.filter(row => row.conversationId.startsWith('automation:'))
  return { start, native, selected, personal, other, workspaceId: empty.id, call, calls, progress, read, schedule, authorize, restart, wake, automation }
}

function review(ruleId, mode, budget = {}) {
  return { id: `review-${mode}`, name: 'Review', enabled: true, mode, communication: 'notify',
    scope: 'Investigate the evidence in the isolated directory only.',
    match: { sourceInstanceIds: [`schedule:${ruleId}`], actorKinds: ['system'], addressing: ['direct'] },
    budget: { maxRuns: 2, windowMs: 3600000, maxArtifactBytes: 4096, ...budget } }
}

test('two due sources wait for their own directory and recover one Main, one Router and two separate results',
  { timeout: 90000 }, async t => {
    const { start, native, selected, personal, workspaceId, call, calls, read, schedule, authorize, restart, wake, automation } = await fixture(t)
    const at = start + 1000
    const [calendar, proactive, observation] = await Promise.all([
      schedule('calendar', { kind: 'main', workspaceId }, at, 'Verify work in this project.'),
      schedule('proactive', { kind: 'proactive', workspaceId }, at),
      schedule('observe', { kind: 'proactive', workspaceId }, at),
    ])
    await call('proactive-save', { commandId: 'reviews', expectedRevision: 1,
      rules: [review(proactive, 'execute'), review(observation, 'observe')] })
    await wake(at)
    for (const id of [calendar, proactive, observation]) {
      await until('waiting for local directory', async () => (await read(id))?.status === 'waiting')
      assert.equal((await read(id)).reason, 'AUTOMATION_DIRECTORY_REQUIRED')
    }
    assert.equal((await read(observation)).proactiveStates[0].state, 'observed')
    assert.deepEqual(calls, [])
    assert.deepEqual(await automation(), [])
    const selection = await authorize()
    await restart()
    const first = await until('delegated calendar occurrence', async () => {
      const occurrence = await read(calendar)
      return occurrence?.ticketIds.length === 1 && occurrence
    })
    const second = await until('isolated Ticket', async () => {
      const occurrence = await read(proactive)
      return occurrence?.ticketIds.length === 1 && occurrence
    })
    assert.deepEqual(first.automation, second.automation)
    assert.notEqual(first.mainId, personal.mainId)
    assert.notEqual(first.ticketIds[0], second.ticketIds[0])
    assert.equal(first.automation.environmentId, selection.environmentId)
    assert.ok(first.automation.routerSessionId)
    const address = { conversationId: first.conversationId }
    const history = () => call('history', address)
    const completed = await until('both Router updates and reports in the same Main', async () => {
      const page = await history()
      return page.works.length === 2 && page.works.every(item => item.outcome?.status === 'success'
        && item.update?.status === 'success' && page.messages.some(message => message.workUpdate?.updateId === item.update.id)) && page
    })
    assert.equal((await native.sessionPersistence.stat(SessionId(completed.mainSessionId))).header.cwd, selected)
    assert.equal(completed.routerSessionId, first.automation.routerSessionId)
    assert.equal((await read(observation)).mainId, first.mainId)
    assert.deepEqual((await read(observation)).ticketIds, [])
    assert.ok(completed.messages.some(message => message.text.includes('Observation recorded.')))
    assert.ok(completed.messages.some(message => message.text.includes('Isolated preparation recorded.')))
    const isolated = completed.works.find(item => item.receipt.ticketId === second.ticketIds[0])
    assert.match(isolated.brief.environmentId, /^proactive-/u)
    assert.equal((await call('history')).works.length, 0)
    const navigation = await call('main-conversations')
    const row = navigation.items.find(item => item.mainId === first.mainId)
    await call('main-conversation-rename', { ...address, scope: navigation.scope, mainId: row.mainId,
      commandId: 'rename', title: 'Daily reviews', expectedRevision: row.revision })
    await restart()
    await wake(at + 1000)
    await call('send', { ...address, commandId: 'question', text: 'What did you check?' })
    const reopened = await history()
    assert.equal(reopened.mainSessionId, completed.mainSessionId)
    assert.equal(reopened.conversation.title, 'Daily reviews')
    assert.equal((await automation()).length, 1)
    assert.deepEqual(reopened.works.map(item => item.receipt.ticketId).sort(), [...first.ticketIds, ...second.ticketIds].sort())
    const original = reopened.works.find(item => item.receipt.ticketId === first.ticketIds[0])
    const target = { workItemId: original.brief.workItemId, ticketId: original.receipt.ticketId }
    const pause = (paused, expectedRevision) => call('execution-pause-set', { commandId: `item-${paused}`,
      scope: 'work', targetId: target.workItemId, paused, expectedRevision })
    await pause(true, 0)
    const next = Date.now() + 1000
    const follow = await schedule('explicit', { kind: 'work', ...address, ...target }, next)
    const marker = await schedule('marker', { kind: 'main' }, next)
    await wake(next)
    await until('personal rule processed while work paused', async () => (await read(marker))?.handoffId)
    assert.equal(await read(follow), undefined)
    await pause(false, 1)
    await until('original work input', async () => (await read(follow))?.inputId)
    assert.deepEqual((await read(follow)).ticketIds, [target.ticketId])
    const direction = { ...address, commandId: 'revise', ...target, text: 'Check the revised note.' }
    const receipt = await call('work-follow-up', direction)
    assert.equal(receipt.ticketId, target.ticketId)
    assert.deepEqual(await call('work-follow-up', direction), receipt)
    assert.equal((await history()).works.length, 2)
  })

test('a goal runs one exact measurable check through the product Main, Router and Worker and settles in that same Main',
  { timeout: 90000 }, async t => {
    const { start, call, authorize, wake, restart, calls } = await fixture(t)
    const target = await authorize()
    const goal = await call('goal-create', { commandId: 'compatibility', title: 'Verify the product output', target,
      timezone: 'UTC', when: { kind: 'every', minutes: 1 }, stopAt: start + 86_400_000,
      budget: { period: 'day', maxCalls: 100, foregroundReserve: 5 }, authority: 'execute', pauseOnFailure: true,
      criteria: [{ id: 'file', goal: 'Verify work in this project.', constraints: 'Use the assigned directory.',
        acceptanceCriteria: 'bytes(verified.txt) = 8', value: 1, estimatedCost: 1 }] })
    const report = await call('report-create', { commandId: 'compatibility-result', title: 'Compatibility report',
      target: goal.target, timezone: 'UTC', when: { kind: 'weekly', weekdays: [1], time: '10:00' } })
    const read = () => call('goal-read', { goalId: goal.id })
    await wake(goal.nextAt)
    const active = await until('a goal handoff', async () => {
      const view = await read()
      return view.rounds[0]?.handoffId && view
    })
    const address = { conversationId: active.owner.conversationId }
    await until('the Worker result and its delivery in the goal Main', async () => {
      const page = await call('history', address)
      return page.works.some(item => item.outcome?.status === 'success'
        && page.messages.some(message => message.workUpdate?.updateId === item.update?.id && item.update?.status === 'success')
        && item.progress?.report?.id === item.outcome.reportId && item.progress.deliveries.some(receipt => receipt.state === 'sent'))
    })
    const board = await call('work-board', { ...address, scope: 'all', workspaceId: target.workspaceId })
    assert.equal(board.items.length, 1)
    assert.equal(board.items[0].resultReview.verification, 'passed')
    await wake(goal.nextAt + 60_000)
    const completed = await until('a verified goal', async () => {
      const view = await read()
      return view.status === 'completed' && view
    })
    assert.equal(completed.rounds.length, 1)
    assert.ok(completed.budgetState.used.calls > 0)
    assert.equal(completed.progress[0].workItemId, board.items[0].id)
    const final = await until('the final report receipt', async () => (await call('report-read', { reportId: report.id })).receipts[0])
    assert.equal(final.owner.mainId, active.owner.mainId)
    assert.equal(final.facts[0].reportId, completed.progress[0].reportId)
    const count = calls.length
    await restart()
    await wake(goal.nextAt + 2 * 86_400_000)
    assert.equal((await read()).rounds.length, 1)
    assert.equal((await call('report-read', { reportId: report.id })).receipts.length, 1)
    assert.equal(calls.length, count)
  })

test('workspace and goal identities survive navigation while only local, explicitly cited project progress is visible',
  { timeout: 70000 }, async t => {
    const { call, start, other, personal, workspaceId, schedule, read, authorize, wake, progress, automation } = await fixture(t)
    const selection = await authorize()
    const at = start + 1000
    const [primary, sibling, goal, legacy] = await Promise.all([
      schedule('primary', { kind: 'main', workspaceId }, at),
      schedule('sibling', { kind: 'main', workspaceId: other.id }, at),
      schedule('goal', { kind: 'main', workspaceId, goalId: 'release' }, at),
      schedule('legacy', { kind: 'main' }, at),
    ])
    await wake(at)
    for (const id of [primary, sibling, goal, legacy]) await until('Main handoff', async () => (await read(id))?.handoffId)
    const owners = await Promise.all([primary, sibling, goal].map(async id => (await read(id)).automation))
    assert.equal(new Set([...owners, personal].map(owner => owner.mainId)).size, 4)
    assert.equal(new Set([...owners, personal].map(owner => owner.routerSessionId)).size, 4)
    assert.equal((await automation()).length, 3)
    assert.equal((await read(legacy)).automation, undefined)
    const legacyHandoff = (await read(legacy)).handoffId
    await until('legacy personal destination', async () => (await call('history')).sources.some(source => source.id === legacyHandoff))
    await call('send', { ...selection, commandId: 'personal', text: 'Create personal work.' })
    const work = await until('personal work report', async () => (await call('history')).works.find(item => item.outcome?.status === 'success'))
    const workItemId = work.brief.workItemId
    for (const owner of owners.slice(0, 2)) {
      await call('send', { conversationId: owner.conversationId, commandId: `check-${owner.workspaceId}`, text: `Progress ${workItemId}` })
      assert.deepEqual((await call('history', { conversationId: owner.conversationId })).works, [])
    }
    assert.match(progress[0], /directionVersion/u)
    assert.doesNotMatch(progress[0], /Check the requested file|Read back verified|Create personal work/u)
    assert.doesNotMatch(progress[1], /directionVersion|Check the requested file/u)
    await assert.rejects(call('schedule-create', { commandId: 'foreign', title: 'Wrong Main', text: 'Change owner.', timezone: 'UTC',
      when: { kind: 'at', at: Date.now() + 1000 }, target: { kind: 'work', conversationId: owners[0].conversationId,
        ticketId: work.receipt.ticketId, workItemId } }), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(call('send', { conversationId: owners[1].conversationId, ...selection,
      commandId: 'switch', text: 'Use another project.' }), { code: 'ENVIRONMENT_DENIED' })
    assert.equal((await call('history')).works[0].receipt.ticketId, work.receipt.ticketId)
  })

test('cancelled, stale and revised rules cannot claim a directory granted after the original events',
  { timeout: 45000 }, async t => {
    const { start, call, calls, read, schedule, workspaceId, authorize, restart, wake, automation } = await fixture(t)
    const at = start + 1000
    const [cancelled, expired, revised, short] = await Promise.all([
      schedule('cancelled', { kind: 'main', workspaceId }, at), schedule('expired', { kind: 'main', workspaceId }, at),
      schedule('revised', { kind: 'proactive', workspaceId }, at), schedule('short', { kind: 'proactive', workspaceId }, at),
    ])
    const rules = [review(revised, 'execute'), review(short, 'prepare', { retentionMs: 100 })]
    await call('proactive-save', { commandId: 'rules', expectedRevision: 1, rules })
    await wake(at)
    for (const id of [cancelled, expired, revised, short]) await until('waiting', async () => (await read(id))?.status === 'waiting')
    await call('schedule-cancel', { commandId: 'cancel', ruleId: cancelled })
    await wake(at + 101)
    await until('expired proactive preparation', async () => (await read(short))?.reason === 'AUTOMATION_EXPIRED')
    await call('proactive-save', { commandId: 'disable', expectedRevision: 2, rules: [] })
    assert.equal((await read(revised)).reason, 'RULE_CHANGED')
    await wake(at + 86400001)
    await until('missed calendar occurrence', async () => (await read(expired))?.status === 'missed')
    await authorize()
    await restart()
    assert.equal((await read(cancelled)).status, 'cancelled')
    assert.equal((await read(expired)).reason, 'SCHEDULE_EXPIRED')
    assert.deepEqual(await automation(), [])
    assert.deepEqual(calls, [])
  })
