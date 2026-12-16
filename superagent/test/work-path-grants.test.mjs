import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { createProductHost, Engine, LocalEnvironment, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

const timeout = integrationBudget(60_000)

async function until(check, label) {
  const deadline = Date.now() + integrationBudget(20_000)
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error(`Path-grant test did not reach ${label}.`)
    await sleep(20)
  }
}

async function localGrantFixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'ds-superagent-nested-grants-')))
  const root = join(directory, 'workspace')
  const external = join(directory, 'external')
  const note = join(external, 'note.txt')
  const sibling = join(external, 'other.txt')
  const identity = { instanceId: 'personal', actorId: 'alice' }
  let environment
  t.after(async () => {
    await environment?.close()
    await rm(directory, { recursive: true, force: true })
  })
  await Promise.all([mkdir(root), mkdir(external)])
  await Promise.all([writeFile(note, 'original'), writeFile(sibling, 'other')])
  environment = await LocalEnvironment.open({ id: 'workspace', instanceId: identity.instanceId, root,
    allowedActorIds: [identity.actorId], permissions: ['read', 'write', 'search'], commands: {} })
  const prepare = pathGrants => environment.prepare(identity, undefined, { pathGrants })
  return { root, external, note, sibling, prepare }
}

test('a nested file write and parent reads and searches work in either grant order without granting sibling writes', async t => {
  const { external, note, sibling, prepare } = await localGrantFixture(t)
  const parent = { path: external, operations: ['read', 'search'] }
  const child = { path: note, operations: ['write'] }
  for (const pathGrants of [[parent, child], [child, parent]]) {
    const bound = await prepare(pathGrants)
    const text = pathGrants[0] === parent ? 'parent first' : 'child first'
    await bound.invoke('write_file', { path: note, text })
    assert.equal(await readFile(note, 'utf8'), text)
    assert.equal((await bound.invoke('read_file', { path: note })).text, text)
    assert.deepEqual((await bound.invoke('glob', { path: external, pattern: 'note.txt' })).paths, [await realpath(note)])
    await assert.rejects(bound.invoke('write_file', { path: sibling, text: 'unexpected' }), { code: 'PERMISSION_DENIED' })
    assert.equal(await readFile(sibling, 'utf8'), 'other')
  }
})

test('a deleted file grant cannot recreate the file or block the original directory and other valid grants', async t => {
  const { root, note, sibling, prepare } = await localGrantFixture(t)
  const grants = [{ path: note, operations: ['read', 'write'] }, { path: sibling, operations: ['read'] }]
  const original = await prepare(grants)
  await original.invoke('write_file', { path: note, text: 'approved' })
  assert.equal((await original.invoke('read_file', { path: note })).text, 'approved')
  await rm(note)
  const resumed = await prepare(grants)
  assert.deepEqual(resumed.pathGrants, [{ path: await realpath(sibling), operations: ['read'] }])
  for (const bound of [original, resumed]) {
    await assert.rejects(bound.invoke('write_file', { path: note, text: 'unexpected' }), { code: 'PATH_DENIED' })
    await assert.rejects(readFile(note), { code: 'ENOENT' })
    assert.equal((await bound.invoke('read_file', { path: sibling })).text, 'other')
    await bound.invoke('write_file', { path: 'inside.txt', text: 'still authorized' })
    assert.equal(await readFile(join(root, 'inside.txt'), 'utf8'), 'still authorized')
  }
  await writeFile(note, 'replacement')
  await assert.rejects(resumed.invoke('read_file', { path: note }), { code: 'PATH_DENIED' })
  await rename(sibling, `${sibling}.original`)
  await writeFile(sibling, 'different file')
  await assert.rejects(original.invoke('read_file', { path: sibling }), { code: 'PATH_DENIED' })
  await assert.rejects(resumed.invoke('read_file', { path: sibling }), { code: 'PATH_DENIED' })
  assert.equal(await readFile(note, 'utf8'), 'replacement')
})

test('a missing or replaced extra directory stays unavailable while the original working root is rechecked', async t => {
  const { root, external, note, prepare } = await localGrantFixture(t)
  const grants = [{ path: external, operations: ['read', 'write', 'search'] }]
  const original = await prepare(grants)
  await rename(external, `${external}-old`)
  const resumed = await prepare(grants)
  assert.deepEqual(resumed.pathGrants, [])
  await mkdir(external)
  await writeFile(note, 'replacement')
  for (const bound of [original, resumed]) {
    await assert.rejects(bound.invoke('glob', { path: external, pattern: '*.txt' }), { code: 'PATH_DENIED' })
    await assert.rejects(bound.invoke('write_file', { path: note, text: 'unexpected' }), { code: 'PATH_DENIED' })
    await bound.invoke('write_file', { path: 'inside.txt', text: 'ok' })
  }
  assert.equal(await readFile(note, 'utf8'), 'replacement')
  assert.equal(await readFile(join(root, 'inside.txt'), 'utf8'), 'ok')
  await rename(root, `${root}-old`)
  await mkdir(root)
  await assert.rejects(resumed.invoke('write_file', { path: 'inside.txt', text: 'unexpected' }), { code: 'ENVIRONMENT_CHANGED' })
  await assert.rejects(readFile(join(root, 'inside.txt')), { code: 'ENOENT' })
})

test('delegated path grants are Ticket-scoped, operation-specific and expire on follow-up', { timeout }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-path-grants-'))
  const root = join(directory, 'workspace')
  const external = join(directory, 'external')
  await mkdir(root)
  await mkdir(external)
  const externalFile = join(external, 'shared.txt')
  await writeFile(externalFile, 'outside the project\n')
  const canonicalExternalFile = await realpath(externalFile)
  let firstGrantRead = false
  let grantedWorkItemId
  function* respond(options) {
    if (options.model === 'main') {
      const text = lastUserText(options)
      if (text.startsWith('[Work update]')) {
        yield* textResponse('Work update received.')
        return
      }
      if (text.includes('Renew read only')) {
        if (completedToolCount(options) === 0) {
          yield* toolResponse('follow_up_work', { workItemId: grantedWorkItemId,
            text: 'Verify the newly renewed read permission alone.', reason: 'The user authorized only reading the note.',
            pathGrants: [{ path: externalFile, operations: ['read'] }] })
        } else yield* textResponse('The read request was sent to the original work item.')
        return
      }
      if (text.includes('Authorize external write')) {
        if (completedToolCount(options) === 0) {
          yield* toolResponse('follow_up_work', {
            workItemId: grantedWorkItemId,
            text: 'Append the authorized line to the external note and report it.',
            reason: 'The user explicitly authorized the external path for this task.',
            pathGrants: [{ path: externalFile, operations: ['read', 'write'] }],
          })
        } else yield* textResponse('The authorized write was directed to the original work item.')
        return
      }
      if (completedToolCount(options) === 0) {
        yield* toolResponse('delegate_work', {
          goal: text.includes('without path grant')
            ? 'Complete unrelated project work while refusing ungranted external access.'
            : 'Read the explicitly granted external note.',
          constraints: text.includes('without path grant')
            ? 'The previous task grant must not be reused.'
            : 'Read only; do not modify the external note.',
          acceptanceCriteria: 'Report the observed access behavior with durable result evidence.',
          ...(text.includes('without path grant') ? {} : {
            pathGrants: [{ path: externalFile, operations: ['read'] }],
          }),
        })
        return
      }
      yield* textResponse('Work accepted.')
      return
    }
    if (options.model === 'router') {
      yield* routerResponse(options)
      return
    }
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (text.startsWith('Read the granted external file for the parent')) {
      const child = [
        ['read_file', { path: externalFile }],
      ][calls]
      yield* child ? toolResponse(child[0], child[1], `child-${calls}`)
        : textResponse('The child read the parent-granted external file: outside the project')
      return
    }
    if (text.startsWith('Subagent ')) {
      if (calls === 1) firstGrantRead = true
      const resumed = [
        ['read_file', { path: externalFile }],
        ['report_ready', { result: 'Read the explicitly granted external note through a shared child.',
          evidence: 'The child read under the same Ticket grant, then the parent read the file back before reporting.',
          artifacts: externalFile }],
      ][calls]
      yield* resumed ? toolResponse(resumed[0], resumed[1], `resumed-${calls}`) : textResponse('Parent finished after its child.')
      return
    }
    if (text.includes('Append the authorized line')) {
      const expanded = [
        ['read_file', { path: externalFile }],
        ['write_file', { path: externalFile, text: 'outside the project\nauthorized write\n' }],
        ['read_file', { path: externalFile }],
        ['report_ready', { result: 'The authorized external file was updated.',
          evidence: 'Read the newly granted path, wrote it, and read the result back.',
          artifacts: externalFile }],
      ][calls]
      yield* expanded ? toolResponse(expanded[0], expanded[1], `expanded-${calls}`) : textResponse('Expanded work done.')
      return
    }
    if (text.includes('without path grant')) {
      const second = [
        ['read_file', { path: externalFile }],
        ['write_file', { path: 'second-note.txt', text: 'second task\n' }],
        ['read_file', { path: 'second-note.txt' }],
        ['report_ready', { result: 'Unrelated project work completed.',
          evidence: 'The external read was refused before execution; the project file was written and read back.',
          artifacts: 'second-note.txt' }],
      ][calls]
      yield* second ? toolResponse(second[0], second[1], `second-${calls}`) : textResponse('Second task done.')
      return
    }
    if (text.includes('newly renewed read permission')) {
      const renewed = [
        ['write_file', { path: externalFile, text: 'expired write reused\n' }],
        ['read_file', { path: externalFile }],
        ['report_ready', { result: 'Read access was renewed.', evidence: 'The previous write access stayed expired.',
          artifacts: externalFile }],
      ][calls]
      yield* renewed ? toolResponse(renewed[0], renewed[1], `renewed-${calls}`) : textResponse('Read check complete.')
      return
    }
    if (firstGrantRead) {
      const followUp = [
        ['read_file', { path: externalFile }],
        ['read_file', { path: 'second-note.txt' }],
        ['report_ready', { result: 'Follow-up completed without external access.',
          evidence: 'The expired path grant refused the external read; unrelated project work remained readable.',
          artifacts: 'second-note.txt' }],
      ][calls]
      yield* followUp ? toolResponse(followUp[0], followUp[1], `follow-${calls}`) : textResponse('Follow-up done.')
      return
    }
    const first = calls === 0 ? ['delegate_subagent', { task: 'Read the granted external file for the parent and return its text.' }] : undefined
    yield* first ? toolResponse(first[0], first[1], `first-${calls}`) : textResponse('The child is working under the shared Task grant.')
  }

  const environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write', 'search'], commands: {} })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close(); await native.fiber.dispose()
    await environment.close(); await storage.close(); await rm(directory, { recursive: true, force: true })
  })

  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'granted-read',
    text: 'Read the granted external note.' })
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works?.[0]?.outcome?.status === 'success',
    'the first Ticket result')

  let history = await engine.getMainConversation({ instanceId: 'personal' })
  const granted = history.works[0]
  grantedWorkItemId = granted.brief.workItemId
  assert.deepEqual(granted.brief.pathGrants, [{ path: externalFile, operations: ['read'] }])
  assert.equal(granted.outcome.artifacts[0].path, canonicalExternalFile)
  const firstTicket = await storage.transaction('personal', tx => tx.get('ticket', granted.receipt.ticketId))
  const firstTrigger = await storage.transaction('personal', tx => tx.get('trigger', firstTicket.triggerId))
  assert.equal(firstTrigger.pathGrantVersion, 1)
  assert.deepEqual(firstTrigger.pathGrants, [{ path: externalFile, operations: ['read'] }])
  const [child] = await engine.listSubagents(granted.receipt.ticketId)
  assert.equal(child.state, 'completed')
  assert.match(child.result.text, /outside the project/u)
  await until(async () => (await storage.transaction('personal', tx => tx.get('ticket', granted.receipt.ticketId)))?.state === 'ended',
    'the first Ticket to end')

  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'authorize-external-write',
    text: 'Authorize external write for this work item and append a line.' })
  await until(async () => await readFile(externalFile, 'utf8') === 'outside the project\nauthorized write\n',
    'the authorized external write')
  const expandedTicket = await storage.transaction('personal', tx => tx.get('ticket', granted.receipt.ticketId))
  const expandedTrigger = await storage.transaction('personal', tx => tx.get('trigger', firstTicket.triggerId))
  assert.equal(expandedTicket.directionVersion, 2)
  assert.equal(expandedTrigger.pathGrantVersion, 2)
  assert.deepEqual(expandedTrigger.pathGrants, [{ path: externalFile, operations: ['read', 'write'] }])
  history = await engine.getMainConversation({ instanceId: 'personal' })
  const expandedCard = history.works.find(work => work.brief.workItemId === granted.brief.workItemId)
  assert.deepEqual(expandedCard.brief.pathGrants, [{ path: externalFile, operations: ['read', 'write'] }])
  assert.deepEqual(expandedCard.followUps.at(-1).pathGrants, [{ path: externalFile, operations: ['read', 'write'] }])

  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'ungranted-read',
    text: 'Read the external note without path grant and finish unrelated project work.' })
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works?.some(work =>
    work.brief.goal.startsWith('Complete unrelated') && work.outcome?.status === 'success'), 'the second Ticket result')
  history = await engine.getMainConversation({ instanceId: 'personal' })
  const second = history.works.find(work => work.brief.goal.startsWith('Complete unrelated'))
  assert.equal(second.brief.pathGrants, undefined)
  const secondConversation = await engine.conversation(second.receipt.ticketId)
  assert.equal(secondConversation.reports[0].toolFacts[0].tool, 'read_file')
  assert.equal(secondConversation.reports[0].toolFacts[0].outcome, 'failed')
  assert.equal(secondConversation.reports[0].toolFacts[0].output.code, 'PATH_DENIED')
  assert.equal(await readFile(join(root, 'second-note.txt'), 'utf8'), 'second task\n')
  assert.equal(await readFile(externalFile, 'utf8'), 'outside the project\nauthorized write\n')

  await engine.directMainWork({ instanceId: 'personal', commandId: 'follow-up-path-check',
    workItemId: granted.brief.workItemId, ticketId: granted.receipt.ticketId,
    text: 'follow-up path check: read the external note again and stay within this task.' })
  await until(async () => (await engine.conversation(granted.receipt.ticketId)).reports[0]?.directionVersion === 3,
    'the follow-up report')
  const followed = await engine.conversation(granted.receipt.ticketId)
  assert.ok(followed.reports[0].toolFacts.some(fact => fact.tool === 'read_file'
    && fact.outcome === 'failed' && fact.output.code === 'PATH_DENIED'))
  const afterFollowUpTicket = await storage.transaction('personal', tx => tx.get('ticket', granted.receipt.ticketId))
  const afterFollowUpTrigger = await storage.transaction('personal', tx => tx.get('trigger', firstTicket.triggerId))
  assert.equal(afterFollowUpTicket.directionVersion, 3)
  assert.equal(afterFollowUpTrigger.pathGrantVersion, 2)
  assert.deepEqual(afterFollowUpTrigger.pathGrants, [{ path: externalFile, operations: ['read', 'write'] }])
  assert.equal(await readFile(externalFile, 'utf8'), 'outside the project\nauthorized write\n')

  await until(async () => (await engine.conversation(granted.receipt.ticketId)).lifecycle === 'ended', 'the expired direction to finish')
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'renew-read-only', text: 'Renew read only for the original note.' })
  await until(async () => (await engine.conversation(granted.receipt.ticketId)).reports[0]?.directionVersion === 4,
    'the renewed read-only direction')
  const renewed = await engine.conversation(granted.receipt.ticketId)
  const [write, read] = renewed.reports[0].toolFacts
  assert.equal(write.tool, 'write_file')
  assert.equal(write.output.code, 'PERMISSION_DENIED')
  assert.equal(read.output.text, 'outside the project\nauthorized write\n')
  assert.equal(await readFile(externalFile, 'utf8'), read.output.text)
  const renewedTrigger = await storage.transaction('personal', tx => tx.get('trigger', firstTicket.triggerId))
  assert.deepEqual(renewedTrigger.pathGrants, [{ path: externalFile, operations: ['read'] }])
})

async function queuedGrants(t, firstOutcome) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'ds-superagent-queued-grants-')))
  const root = join(directory, 'workspace')
  const note = join(directory, 'outside.txt')
  await mkdir(root)
  await writeFile(note, 'original')
  await writeFile(join(root, 'inside.txt'), 'local')
  const first = 'Update the local note and hand back any external edit that needs permission.'
  const second = 'Allow reading and writing the external note and update it.'
  let workItemId
  let deniedWrite
  const native = await nativeContext(join(directory, 'sessions'), function* (options) {
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (options.model === 'main') {
      if (calls || text.startsWith('[Work update]')) yield* textResponse('Received.')
      else if (text === second) yield* toolResponse('follow_up_work', { workItemId, text,
        pathGrants: [{ path: note, operations: ['read', 'write'] }] })
      else yield* toolResponse('delegate_work', { goal: text, constraints: 'Stay in the workspace.',
        acceptanceCriteria: 'Read the local note.' })
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (text === first) {
      if (!calls) yield* toolResponse('write_file', { path: note, text: 'earlier input' }, 'earlier-external')
      else if (calls === 1) {
        deniedWrite = options.messages.findLast(message => message.role === 'tool')?.content
        yield* toolResponse('write_file', { path: 'inside.txt', text: 'local update' }, 'earlier-local')
      } else if (calls === 2 && firstOutcome === 'handback') {
        engine.effects.setPaused(true)
        yield* toolResponse('handback_input', { reason: 'The external edit requires a separate grant.' }, 'earlier-return')
      } else if (calls === 2) {
        yield* toolResponse('read_file', { path: 'inside.txt' }, 'verify-local')
      } else if (calls === 3 && firstOutcome === 'ready') {
        engine.effects.setPaused(true)
        yield* toolResponse('report_ready', { result: 'Updated the local note.', evidence: 'Read inside.txt.', artifacts: 'inside.txt' }, 'earlier-report')
      } else yield* textResponse('Finished the local edit.')
      return
    }
    const initial = [
      ['read_file', { path: 'inside.txt' }],
      ['report_ready', { result: 'Read the local note.', evidence: 'Read inside.txt.' }],
    ]
    const later = [
      ['read_file', { path: note }],
      ['write_file', { path: note, text: 'later input' }],
      ['read_file', { path: note }],
      ['report_ready', { result: 'Updated the external note.', evidence: 'Read the update back.', artifacts: note }],
    ]
    const step = (text === second ? later : initial)[calls]
    if (step) yield* toolResponse(step[0], step[1], `queued-${text === second ? 'later' : 'initial'}-${calls}`)
    else yield* textResponse('Done.')
  })
  const environment = await LocalEnvironment.open({ id: 'workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write'], commands: {} })
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close(); await native.fiber.dispose()
    await environment.close(); await storage.close(); await rm(directory, { recursive: true, force: true })
  })
  const address = { instanceId: 'personal' }
  await engine.openMain(address)
  engine.effects.start()
  await engine.sendMainMessage({ ...address, commandId: 'read-local', text: 'Read the local note.' })
  const work = async () => (await engine.getMainConversation(address)).works?.[0]
  await until(async () => (await work())?.outcome?.status === 'success', 'the initial local result')
  const { brief, receipt } = await work()
  workItemId = brief.workItemId
  const ticketId = receipt.ticketId
  await until(async () => (await engine.conversation(ticketId)).lifecycle === 'ended', 'the original Ticket to end')
  engine.effects.setPaused(true)
  await engine.directMainWork({ ...address, workItemId, ticketId, commandId: 'earlier', text: first })
  await engine.sendMainMessage({ ...address, commandId: 'later', text: second })
  const { inputs } = await engine.getTicketDirection(ticketId)
  assert.deepEqual(inputs.map(input => [input.directionVersion, input.text, input.delivery]), [[2, first, undefined], [3, second, undefined]])
  engine.effects.setPaused(false)
  await until(async () => (await engine.getTicketDirection(ticketId)).inputs[0].delivery?.outcome === firstOutcome,
    `the earlier input to reach ${firstOutcome}`)
  const [earlier, queued] = (await engine.getTicketDirection(ticketId)).inputs
  assert.equal(earlier.delivery.outcome, firstOutcome)
  assert.equal(queued.delivery, undefined)
  assert.match(JSON.stringify(deniedWrite), /outside this task's grants/u)
  assert.equal(await readFile(join(root, 'inside.txt'), 'utf8'), 'local update')
  assert.equal(await readFile(note, 'utf8'), 'original')

  engine.effects.setPaused(false)
  await until(async () => (await engine.getTicketDirection(ticketId)).inputs[1].delivery?.outcome === 'ready',
    'the later input to complete the approved edit')
  const { reportHistory } = await engine.conversation(ticketId)
  if (firstOutcome === 'ready') assert.equal(reportHistory.find(report => report.inputId === earlier.id)?.directionVersion, 2)
  const later = reportHistory.find(report => report.inputId === inputs[1].id)
  assert.equal(later.directionVersion, 3)
  assert.equal(later.toolFacts[0].output.text, 'original')
  assert.equal(later.toolFacts[1].tool, 'write_file')
  assert.equal(later.toolFacts[1].outcome, 'success')
  assert.equal(later.toolFacts[2].output.text, 'later input')
  assert.equal(await readFile(note, 'utf8'), 'later input')
  assert.equal(await readFile(join(root, 'inside.txt'), 'utf8'), 'local update')
}

for (const outcome of ['handback', 'ready']) {
  test(`queued Main follow-ups use only their own path grants across ${outcome}`, { timeout }, t => queuedGrants(t, outcome))
}

test('a waiting Worker can obtain and use a path grant from the exact approval answer', { timeout }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-attention-path-grant-'))
  const root = join(directory, 'workspace')
  const external = join(directory, 'external')
  await mkdir(root)
  await mkdir(external)
  const externalFile = join(external, 'note.txt')
  await writeFile(externalFile, 'readable\n')
  function* respond(options) {
    if (options.model === 'main') {
      const text = lastUserText(options)
      if (text.startsWith('[Work update]')) {
        yield* textResponse('Work update received.')
        return
      }
      if (completedToolCount(options) === 0) {
        yield* toolResponse('delegate_work', {
          goal: 'Request write access after reading the granted note.',
          constraints: 'Ask for the exact missing write operation while the original Ticket waits; do not create another Ticket.',
          acceptanceCriteria: 'Only the exact approval grants write access; the original Ticket waits for the answer.',
          pathGrants: [{ path: externalFile, operations: ['read'] }],
        })
      } else yield* textResponse('Work accepted.')
      return
    }
    if (options.model === 'router') {
      yield* routerResponse(options)
      return
    }
    const text = lastUserText(options)
    const calls = completedToolCount(options)
    if (text.includes('Request write access after reading the granted note.')) {
      if (calls === 0) yield* toolResponse('read_file', { path: externalFile }, 'ask-path-read')
      else if (calls === 1) yield* toolResponse('ask_human', {
        question: 'The external note is readable. Allow write access for this same task?',
        options: 'Not now',
        pathGrants: JSON.stringify([{ path: externalFile, operations: ['write'] }]),
      }, 'ask-path-write')
      else yield* textResponse('Waiting for the exact path decision.')
      return
    }
    if (text === 'Not now') {
      if (calls === 0) yield* toolResponse('write_file', { path: externalFile, text: 'refused write\n' }, 'refused-path-write')
      else if (calls === 1) yield* toolResponse('read_file', { path: externalFile }, 'refused-path-read-authorized')
      else if (calls === 2) yield* toolResponse('write_file', { path: 'after-refusal.txt', text: 'unrelated work continued\n' },
        'refused-path-local-write')
      else if (calls === 3) yield* toolResponse('read_file', { path: 'after-refusal.txt' }, 'refused-path-local-read')
      else if (calls === 4) yield* toolResponse('ask_human', {
        question: 'The refused write is still blocked. Allow the exact write operation now?',
        options: 'Keep blocked',
        pathGrants: JSON.stringify([{ path: externalFile, operations: ['write'] }]),
      }, 'ask-path-write-after-refusal')
      else yield* textResponse('Waiting for the exact path decision.')
      return
    }
    if (text === 'Allow this path access') {
      const approved = [
        ['write_file', { path: externalFile, text: 'readable\napproved write\n' }],
        ['read_file', { path: externalFile }],
        ['report_ready', { result: 'The approved external write completed in the original Ticket.',
          evidence: 'The exact approval answer added write access, then the write and read-back succeeded.',
          artifacts: externalFile }],
      ][calls]
      yield* approved ? toolResponse(approved[0], approved[1], `approved-path-${calls}`) : textResponse('Approved path work done.')
      return
    }
    yield* textResponse('Waiting or complete.')
  }

  const environment = await LocalEnvironment.open({ id: 'product-workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write', 'search'], commands: {} })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close(); await native.fiber.dispose()
    await environment.close(); await storage.close(); await rm(directory, { recursive: true, force: true })
  })

  await engine.openMain({ instanceId: 'personal' })
  engine.effects.start()
  await engine.sendMainMessage({ instanceId: 'personal', commandId: 'waiting-path-grant',
    text: 'Read the external note, then ask me before writing to it.' })
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works?.[0]?.control?.attention?.status === 'waiting',
    'the first path approval question')
  let history = await engine.getMainConversation({ instanceId: 'personal' })
  const work = history.works[0]
  const ticketId = work.receipt.ticketId
  let conversation = await engine.conversation(ticketId)
  assert.equal(conversation.attention.options.at(-1), 'Allow this path access')
  assert.equal(conversation.attention.pathGrantApproval, 'Allow this path access')
  assert.match(conversation.attention.question, /write:/u)
  assert.match(conversation.attention.question, /note\.txt/u)
  const firstQuestion = conversation.attention.question

  await engine.answerMainAttention({ instanceId: 'personal', commandId: 'deny-path-write',
    workItemId: work.brief.workItemId, ticketId, expectedGeneration: conversation.assignments[0].generation,
    attentionId: conversation.attention.id, attentionVersion: conversation.attention.sequence, text: 'Not now' })
  await until(async () => (await engine.conversation(ticketId)).attention?.sequence === 2,
    'the second path approval question')
  let storedTicket = await storage.transaction('personal', tx => tx.get('ticket', ticketId))
  let storedTrigger = await storage.transaction('personal', tx => tx.get('trigger', storedTicket.triggerId))
  assert.equal(storedTicket.directionVersion, 2)
  assert.equal(storedTrigger.pathGrantVersion, 2)
  assert.deepEqual(storedTrigger.pathGrants, [{ path: externalFile, operations: ['read'] }])
  assert.equal(await readFile(externalFile, 'utf8'), 'readable\n')
  assert.equal(await readFile(join(root, 'after-refusal.txt'), 'utf8'), 'unrelated work continued\n')
  conversation = await engine.conversation(ticketId)
  const secondQuestion = conversation.attention.question

  await engine.answerMainAttention({ instanceId: 'personal', commandId: 'approve-path-write',
    workItemId: work.brief.workItemId, ticketId, expectedGeneration: conversation.assignments[0].generation,
    attentionId: conversation.attention.id, attentionVersion: conversation.attention.sequence, text: 'Allow this path access' })
  await until(async () => await readFile(externalFile, 'utf8') === 'readable\napproved write\n',
    'the approved external write')
  await until(async () => (await engine.getMainConversation({ instanceId: 'personal' })).works?.[0]?.outcome?.status === 'success',
    'the approved path result')
  storedTicket = await storage.transaction('personal', tx => tx.get('ticket', ticketId))
  storedTrigger = await storage.transaction('personal', tx => tx.get('trigger', storedTicket.triggerId))
  assert.equal(storedTicket.directionVersion, 3)
  assert.equal(storedTrigger.pathGrantVersion, 3)
  assert.deepEqual(storedTrigger.pathGrants, [{ path: externalFile, operations: ['read', 'write'] }])
  conversation = await engine.conversation(ticketId)
  assert.deepEqual(conversation.attention.approvedPathGrants, [{ path: externalFile, operations: ['read', 'write'] }])
  history = await engine.getMainConversation({ instanceId: 'personal' })
  assert.deepEqual(history.works[0].brief.pathGrants, [{ path: externalFile, operations: ['read', 'write'] }])
  const worker = (await engine.getWorkObservations({ instanceId: 'personal', query: ticketId })).items.find(item => item.role === 'worker')
  const chat = await engine.readWorkObservation({ instanceId: 'personal', observationId: worker.id, generation: worker.generation })
  assert.deepEqual(chat.messages.map(({ from, to, text }) => [from, to, text]), [
    ['router', 'worker', work.brief.goal],
    ['worker', 'main', firstQuestion], ['main', 'worker', 'Not now'],
    ['worker', 'main', secondQuestion], ['main', 'worker', 'Allow this path access'],
    ['worker', 'router', 'The approved external write completed in the original Ticket.'],
  ])
})

test('folder approvals stay operation-specific and command revocation takes effect during a turn', { timeout }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-path-questions-'))
  const root = join(directory, 'workspace')
  const external = join(directory, 'external')
  const note = join(external, 'note.txt')
  await Promise.all([mkdir(root), mkdir(external)])
  await writeFile(note, 'original note\n')
  const approvals = ['search', 'read', 'command']
  const ask = operation => ['ask_human', { question: `Allow ${operation} on the external folder?`, options: 'Decline',
    pathGrants: JSON.stringify([{ path: external, operations: [operation] }]) }]
  const steps = [
    [ask('search')],
    [ask('read')],
    [ask('command')],
    [
      ['write_file', { path: note, text: 'unapproved write\n' }],
      ['glob', { path: external, pattern: '*.txt' }],
      ['read_file', { path: note }],
      ['run_command', { name: 'where', path: external }],
      ['run_command', { name: 'replace', path: external }],
      ['read_file', { path: note }],
      ['report_ready', { result: 'Inspected the external folder.', evidence: 'Checked the file and the command directory.', artifacts: note }],
    ],
  ]
  let approved = 0
  async function* respond(options) {
    const calls = completedToolCount(options)
    if (options.model === 'main') {
      if (calls || lastUserText(options).startsWith('[Work update]')) yield* textResponse('Received.')
      else yield* toolResponse('delegate_work', { goal: 'Inspect the external note and confirm the command directory.',
        constraints: 'Ask separately for each operation.', acceptanceCriteria: 'Verify the note remains unchanged.' })
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    const step = steps[approved][calls]
    if (step?.[1].name === 'replace') {
      // The Environment already holds its prepared grant. Revoke just command access before the next call.
      await storage.transaction('personal', async tx => {
        const ticket = await tx.get('ticket', ticketId)
        const trigger = await tx.get('trigger', ticket.triggerId)
        await tx.replace('trigger', trigger.id, { ...trigger, pathGrants: [{ path: external, operations: ['read', 'search'] }] })
      })
    }
    if (step) yield* toolResponse(step[0], step[1], `folder-${approved}-${calls}`)
    else yield* textResponse('Waiting or done.')
  }
  const environment = await LocalEnvironment.open({ id: 'workspace', instanceId: 'personal', root,
    allowedActorIds: ['alice'], permissions: ['read', 'write', 'search', 'command'], commands: {
      where: { argv: [process.execPath, '-e', "console.log(require('node:path').basename(process.cwd()))"], timeoutMs: 5000 },
      replace: { argv: [process.execPath, '-e', "require('node:fs').writeFileSync('note.txt', 'revoked command')"], timeoutMs: 5000 },
    } })
  const native = await nativeContext(join(directory, 'sessions'), respond)
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const sessions = new NativeSessions(native, {
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' },
  })
  const engine = new Engine(storage, 'personal', { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] },
    { scanIntervalMs: 10, retryDelayMs: 10 }, sessions, [environment])
  t.after(async () => {
    await engine.effects.stop(); await engine.shutdown(); await sessions.close(); await native.fiber.dispose()
    await environment.close(); await storage.close(); await rm(directory, { recursive: true, force: true })
  })
  const address = { instanceId: 'personal' }
  await engine.openMain(address)
  engine.effects.start()
  await engine.sendMainMessage({ ...address, commandId: 'request-folder', text: 'Inspect the note after asking me.' })
  const work = async () => (await engine.getMainConversation(address)).works?.[0]
  await until(async () => (await work())?.control?.attention?.status === 'waiting', 'the first folder question')
  const { receipt, brief } = await work()
  const ticketId = receipt.ticketId
  for (const operation of approvals) {
    await until(async () => {
      const { attention, assignments } = await engine.conversation(ticketId)
      return attention?.status === 'waiting' && attention.sequence === approved + 1 && assignments[0]?.state === 'ended'
    }, `the ${operation} question`)
    const { attention, assignments } = await engine.conversation(ticketId)
    assert.deepEqual(attention.requestedPathGrants, [{ path: external, operations: [operation] }])
    assert.ok(attention.question.includes(`${operation}: ${external}`))
    assert.deepEqual(attention.options, ['Decline', 'Allow this path access'])
    approved++
    await engine.answerMainAttention({ ...address, commandId: `approve-${operation}`, workItemId: brief.workItemId,
      ticketId, expectedGeneration: assignments[0].generation, attentionId: attention.id,
      attentionVersion: attention.sequence, text: attention.pathGrantApproval })
    const current = (await work()).brief.pathGrants
    assert.deepEqual(current, [{ path: external, operations: ['read', 'search', 'command'].filter(op => approvals.slice(0, approved).includes(op)) }])
  }
  await until(async () => (await work())?.outcome?.status === 'success', 'the verified folder result')
  const [write, search, read, command, revoked, retained] = (await engine.conversation(ticketId)).reports[0].toolFacts
  assert.equal(write.output.code, 'PERMISSION_DENIED')
  assert.deepEqual(search.output.paths, [await realpath(note)])
  assert.equal(read.output.text, 'original note\n')
  assert.equal(command.output.stdout.trim(), 'external')
  assert.equal(revoked.tool, 'run_command')
  assert.equal(revoked.output.code, 'PERMISSION_DENIED')
  assert.equal(retained.output.text, 'original note\n')
  assert.equal(await readFile(note, 'utf8'), 'original note\n')
  await assert.rejects(readFile(join(root, 'note.txt')), { code: 'ENOENT' })
})

test('a Host restart carries only the operation approved on the waiting question', { timeout }, async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ds-superagent-grant-restart-')))
  const root = join(base, 'workspace')
  const core = join(base, 'core')
  const note = join(base, 'outside.txt')
  await Promise.all([mkdir(root), mkdir(core), writeFile(note, 'initial')])
  const native = await nativeContext(join(base, 'sessions'), function* (options) {
    const calls = completedToolCount(options)
    const text = lastUserText(options)
    if (options.model === 'main') {
      if (calls || text.startsWith('[Work update]')) yield* textResponse('Received.')
      else yield* toolResponse('delegate_work', { goal: text, constraints: 'Ask before reading the external note.',
        acceptanceCriteria: 'Confirm the contents after approval.', pathGrants: [{ path: note, operations: ['write'] }] })
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (text === 'Allow this path access') {
      if (!calls) yield* toolResponse('write_file', { path: note, text: 'stale write' }, 'old-write')
      else if (calls === 1) yield* toolResponse('read_file', { path: note }, 'new-read')
      else if (calls === 2) {
        const output = options.messages.findLast(message => message.role === 'tool')
        const read = JSON.parse(output.content.filter(block => block.type === 'text').map(block => block.text).join(''))
        yield* toolResponse('ask_human', { question: `Keep the text "${read.text}"?`, options: 'Keep it' }, 'confirm-text')
      } else yield* textResponse('Waiting for confirmation.')
      return
    }
    if (text === 'Keep it') {
      if (!calls) yield* toolResponse('read_file', { path: note }, 'retained-read')
      else if (calls === 1) yield* toolResponse('report_ready', { result: 'Confirmed the note.', evidence: 'Read the confirmed text.' }, 'report')
      else yield* textResponse('Done.')
      return
    }
    if (!calls) yield* toolResponse('write_file', { path: note, text: 'first assignment' }, 'initial-write')
    else if (calls === 1) yield* toolResponse('ask_human', { question: 'Allow reading the note?', options: 'Decline',
      pathGrants: JSON.stringify([{ path: note, operations: ['read'] }]) }, 'request-read')
    else yield* textResponse('Waiting for read access.')
  })
  const config = { databasePath: join(core, 'state.sqlite'), workspaceRoot: root, instanceId: 'personal', actorId: 'alice',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  let host = await createProductHost(native, config)
  t.after(async () => { await host.close(); await native.fiber.dispose(); await rm(base, { recursive: true, force: true }) })
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId: 'personal', ...payload })
  const work = async () => (await call('history')).works?.[0]
  const waiting = async version => {
    const control = (await work())?.control
    return control?.attention?.status === 'waiting' && control.attention.version === version && control.assignment.state === 'ended'
  }
  const answer = (card, commandId, text) => call('work-answer', { commandId, workItemId: card.brief.workItemId,
    ticketId: card.receipt.ticketId, expectedGeneration: card.control.assignment.generation,
    attentionId: card.control.attention.id, attentionVersion: card.control.attention.version, text })
  await call('send', { commandId: 'start-write', text: 'Write the external note and ask before reading it.' })
  await until(() => waiting(1), 'the read approval question')
  const original = await work()
  assert.equal(await readFile(note, 'utf8'), 'first assignment')
  await host.close()
  host = await createProductHost(native, config)
  const recovered = await work()
  assert.equal(recovered.control.attention.id, original.control.attention.id)
  assert.equal(recovered.control.assignment.generation, original.control.assignment.generation)
  assert.equal(recovered.control.attention.options.at(-1), 'Allow this path access')
  await answer(recovered, 'approve-read', 'Allow this path access')
  await until(() => waiting(2), 'the replacement assignment to read the note')
  const replacement = await work()
  assert.equal(replacement.receipt.ticketId, original.receipt.ticketId)
  assert.notEqual(replacement.control.assignment.id, original.control.assignment.id)
  assert.notEqual(replacement.control.assignment.generation, original.control.assignment.generation)
  assert.equal(replacement.control.attention.question, 'Keep the text "first assignment"?')
  assert.equal(await readFile(note, 'utf8'), 'first assignment')
  assert.deepEqual(replacement.brief.pathGrants, [{ path: note, operations: ['read'] }])
  await answer(replacement, 'confirm-note', 'Keep it')
  await until(async () => (await work())?.outcome?.status === 'success', 'the confirmed read result')
  assert.deepEqual((await work()).brief.pathGrants, [{ path: note, operations: ['read'] }])
})

test('a Host restart and a new default keep a follow-up in its original folder', { timeout }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'ds-superagent-folder-restart-'))
  const first = join(base, 'first')
  const second = join(base, 'second')
  const core = join(base, 'core')
  await Promise.all([mkdir(first), mkdir(second), mkdir(core)])
  await writeFile(join(first, 'note.txt'), 'original A')
  await writeFile(join(second, 'note.txt'), 'original B')
  const native = await nativeContext(join(base, 'sessions'), function* (options) {
    const calls = completedToolCount(options)
    const text = lastUserText(options)
    if (options.model === 'main') {
      if (calls || text.startsWith('[Work update]')) yield* textResponse('Received.')
      else yield* toolResponse('delegate_work', { goal: text, constraints: 'Read only the selected directory.',
        acceptanceCriteria: 'Report the contents of note.txt.' })
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (!calls) yield* toolResponse('read_file', { path: 'note.txt' }, 'read-note')
    else if (calls === 1) {
      const output = options.messages.findLast(message => message.role === 'tool')
      const note = JSON.parse(output.content.filter(block => block.type === 'text').map(block => block.text).join(''))
      yield* toolResponse('report_ready', { result: note.text, evidence: 'Read note.txt in the bound directory.' }, 'report-note')
    } else yield* textResponse('Finished reading.')
  })
  const config = { databasePath: join(core, 'state.sqlite'), workspaceRoot: first, instanceId: 'personal', actorId: 'alice',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  let host = await createProductHost(native, config)
  t.after(async () => { await host.close(); await native.fiber.dispose(); await rm(base, { recursive: true, force: true }) })
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId: 'personal', ...payload })
  const work = async goal => (await call('history')).works.find(item => item.brief.goal === goal)
  const initial = (await call('directory-options')).default
  const override = await call('directory-register', { commandId: 'add-b', path: second })
  const goalA = 'Read the default note.'
  const goalB = 'Read the second note.'
  await call('send', { commandId: 'message-a', text: goalA })
  await call('send', { commandId: 'message-b', text: goalB, environmentId: override.id })
  await until(async () => (await work(goalA))?.outcome?.summary === 'original A'
    && (await work(goalB))?.outcome?.summary === 'original B', 'both directory results')
  const original = await work(goalA)
  assert.equal((await call('directory-options')).default.environmentId, initial.environmentId)
  await call('directory-default-save', { commandId: 'default-b', expectedRevision: initial.revision, environmentId: override.id })
  await host.close()
  await writeFile(join(first, 'note.txt'), 'revised A')
  host = await createProductHost(native, config)
  assert.equal((await call('directory-options')).default.environmentId, override.id)
  await call('work-follow-up', { commandId: 'reread-a', workItemId: original.brief.workItemId,
    ticketId: original.receipt.ticketId, text: 'Read the updated note in the original directory.' })
  await until(async () => {
    const current = await work(goalA)
    return current?.followUps?.at(-1)?.status === 'ready' && current.outcome?.summary === 'revised A'
  }, 'the restarted follow-up')
  const followed = await work(goalA)
  assert.equal(followed.receipt.ticketId, original.receipt.ticketId)
  assert.equal(followed.control.assignment.environment.id, initial.environmentId)
  assert.equal(followed.outcome.summary, 'revised A')
  assert.equal((await work(goalB)).outcome.summary, 'original B')
  assert.equal(await readFile(join(second, 'note.txt'), 'utf8'), 'original B')
})
