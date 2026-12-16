import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

test('a delegated child inherits the Worker directory and returns evidence only to that Worker', { timeout: integrationBudget(40_000) }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'r5-product-subagent-'))
  const root = join(base, 'work')
  await mkdir(root)
  const workerEvents = []
  const environment = await LocalEnvironment.open({ id: 'subtask-world', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write', 'search', 'command'], commands: {
      verify: { argv: [process.execPath, '-e',
        "require('node:assert/strict').equal(require('node:fs').readFileSync('child.txt', 'utf8'), 'delegated child\\n')"], timeoutMs: 10000 },
    } })
  const native = await nativeContext(join(base, 'sessions'), function* (options) {
    const text = lastUserText(options)
    const count = completedToolCount(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) { yield* textResponse('Worker outcome received.'); return }
      if (count === 0) yield* toolResponse('delegate_work', { goal: 'Create child.txt through a child Agent.',
        constraints: 'Use the selected work directory and no second Ticket.', acceptanceCriteria: 'Verify the child file before reporting.' })
      else yield* textResponse('Worker started.')
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (options.sessionId.startsWith('subagent-')) {
      if (count === 0) yield* toolResponse('write_file', { path: 'child.txt', text: 'delegated child\n' }, 'child-write')
      else if (count === 1) yield* toolResponse('read_file', { path: 'child.txt' }, 'child-read')
      else yield* textResponse('The child wrote and read back child.txt.')
      return
    }
    if (count === 0) workerEvents.push(text)
    if (text.startsWith('Subagent ')) {
      if (count === 0) yield* toolResponse('read_file', { path: 'child.txt' }, 'parent-read')
      else if (count === 1) yield* toolResponse('run_command', { name: 'verify' }, 'parent-verify')
      else if (count === 2) yield* toolResponse('report_ready', {
        result: 'The child file is ready.', evidence: 'The parent verified the contents of child.txt.', artifacts: 'child.txt',
      }, 'parent-report')
      else yield* textResponse('No further actions.')
      return
    }
    if (count === 0) yield* toolResponse('delegate_subagent', { task: 'Write child.txt and read it back.' })
    else yield* textResponse('Child is working independently.')
  })
  const storage = await SqliteStorage.open(join(base, 'state.sqlite'))
  const sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' } })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close(); await native.fiber.dispose()
    await environment.close(); await storage.close(); await rm(base, { recursive: true, force: true })
  })
  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'child-work', text: 'Create and verify a delegated child file.' })
  const deadline = Date.now() + integrationBudget(20_000)
  let work
  while (Date.now() <= deadline) {
    work = (await engine.getMainConversation({ instanceId: 'personal' })).works[0]
    if (work?.outcome?.status === 'success') break
    await sleep(20)
  }
  if (work?.outcome?.status !== 'success') {
    const ticket = work?.receipt?.ticketId && await engine.conversation(work.receipt.ticketId)
    assert.fail(`Delegated work did not complete: ${JSON.stringify({ receipt: work?.receipt?.status, outcome: work?.outcome?.status,
      stage: ticket?.stage, reason: ticket?.reason, children: ticket?.subagents.map(child => child.state),
      childReturned: workerEvents.some(text => text.startsWith('Subagent ')) })}`)
  }
  const [child] = await engine.listSubagents(work.receipt.ticketId)
  assert.equal(child.state, 'completed')
  assert.match(workerEvents.find(text => text.startsWith('Subagent ')), new RegExp(child.id, 'u'))
  const ticket = await engine.conversation(work.receipt.ticketId)
  assert.equal(ticket.assignments[0].environment.root, root)
  assert.equal(ticket.reports[0].toolFacts.find(fact => fact.tool === 'run_command').output.exitCode, 0)
  assert.equal(await readFile(join(root, 'child.txt'), 'utf8'), 'delegated child\n')
  assert.equal((await engine.listTickets()).items.length, 1)
})
