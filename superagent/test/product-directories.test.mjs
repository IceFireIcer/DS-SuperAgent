import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { createProductHost } from '../dist/index.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'

test('the product directory picker saves a default and a work override across Host restart', { timeout: integrationBudget(45_000) }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'r5-product-directories-'))
  const first = join(base, 'first')
  const second = join(base, 'second')
  const core = join(base, 'core')
  const userDsh = join(base, 'user-dsh')
  const formerShell = join(base, 'DS Bot')
  const formerAlias = join(base, 'former-shell-alias')
  await Promise.all([mkdir(first), mkdir(second), mkdir(core), mkdir(userDsh), mkdir(formerShell)])
  const locations = join(formerShell, 'locations.json')
  await writeFile(locations, 'former settings fixture')
  await symlink(formerShell, formerAlias, process.platform === 'win32' ? 'junction' : 'dir')
  const [firstRoot, secondRoot, userDshRoot] = await Promise.all([realpath(first), realpath(second), realpath(userDsh)])
  const previousUserDsh = process.env.DS_SUPERAGENT_USER_DSH_HOME
  const previousProtected = process.env.DS_SUPERAGENT_PROTECTED_PATHS
  process.env.DS_SUPERAGENT_USER_DSH_HOME = userDsh
  process.env.DS_SUPERAGENT_PROTECTED_PATHS = JSON.stringify([formerShell])
  const native = await nativeContext(join(base, 'sessions'), function* () { yield* textResponse('Main is ready.') })
  native.provide('directoryPicker', { capability: () => ({ kind: 'native', pick: async () => second }) })
  let host
  t.after(async () => {
    await host?.close(); await native.fiber.dispose(); await rm(base, { recursive: true, force: true })
    if (previousUserDsh === undefined) delete process.env.DS_SUPERAGENT_USER_DSH_HOME
    else process.env.DS_SUPERAGENT_USER_DSH_HOME = previousUserDsh
    if (previousProtected === undefined) delete process.env.DS_SUPERAGENT_PROTECTED_PATHS
    else process.env.DS_SUPERAGENT_PROTECTED_PATHS = previousProtected
  })
  const config = { databasePath: join(core, 'state.sqlite'), workspaceRoot: first, instanceId: 'personal', actorId: 'alice',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  host = await createProductHost(native, config)
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId: 'personal', ...payload })
  const initial = await call('directory-options')
  assert.equal(initial.default.root, firstRoot)
  assert.equal(initial.picker, 'native')
  assert.equal(await call('directory-pick'), second)
  const chosen = await call('directory-register', { commandId: 'register-second', path: second })
  assert.equal(chosen.root, secondRoot)
  assert.equal((await call('directory-register', { commandId: 'register-second', path: second })).id, chosen.id)
  await assert.rejects(call('directory-register', { commandId: 'register-second', path: core }), { code: 'PATH_DENIED' })
  await assert.rejects(call('directory-register', { commandId: 'personal-dsh', path: userDshRoot }), { code: 'PATH_DENIED' })
  await assert.rejects(call('directory-register', { commandId: 'former-shell', path: formerAlias }), { code: 'PATH_DENIED' })
  assert.equal(await readFile(locations, 'utf8'), 'former settings fixture')
  await assert.rejects(call('send', { commandId: 'untrusted', text: 'Hello.', environmentId: 'another-instance' }), { code: 'ENVIRONMENT_DENIED' })
  const saved = await call('directory-default-save', { commandId: 'default-second', expectedRevision: 0, environmentId: chosen.id })
  assert.equal(saved.root, secondRoot)
  assert.equal(saved.revision, 1)
  await assert.rejects(call('directory-default-save', { commandId: 'stale', expectedRevision: 0, environmentId: chosen.id }), { code: 'DIRECTORY_REVISION_CONFLICT' })
  await call('send', { commandId: 'first-override', text: 'Hello in first.', environmentId: initial.default.environmentId })
  await host.close()
  host = await createProductHost(native, config)
  const reopened = await call('directory-options')
  assert.equal(reopened.default.root, secondRoot)
  assert.equal(reopened.directories.some(entry => entry.id === initial.default.environmentId && entry.root === firstRoot), true)
  assert.equal(reopened.directories.some(entry => entry.id === chosen.id && entry.root === secondRoot), true)
  assert.equal((await call('history')).messages.filter(message => message.role === 'user').length, 1)
  await host.close()
  await rmdir(second)
  host = await createProductHost(native, config)
  const unavailable = await call('directory-options')
  assert.equal(unavailable.default.environmentId, chosen.id)
  assert.equal(unavailable.default.root, null)
  assert.equal(unavailable.default.unavailable, true)
  assert.equal(unavailable.directories.some(entry => entry.id === chosen.id), false)
  assert.equal((await host.dispatch('open')).instanceId, 'personal')
  const recovered = await call('directory-default-save', { commandId: 'restore-default', expectedRevision: unavailable.default.revision,
    environmentId: initial.default.environmentId })
  assert.equal(recovered.root, firstRoot)
})

test('directory overrides bind new work without changing an original Ticket or its follow-up', { timeout: integrationBudget(30_000, 180_000) }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'r5-first-directory-'))
  const first = join(base, 'first')
  const second = join(base, 'second')
  const core = join(base, 'core')
  await Promise.all([mkdir(first), mkdir(second), mkdir(core)])
  const firstWorker = Promise.withResolvers()
  const releaseFirstWorker = Promise.withResolvers()
  const native = await nativeContext(join(base, 'sessions'), async function* (options) {
    const count = completedToolCount(options)
    const text = lastUserText(options)
    if (options.model === 'main') {
      if (text.startsWith('[Work update]')) { yield* textResponse('Work delivered.'); return }
      if (count === 0) yield* toolResponse('delegate_work', { goal: text, constraints: 'Use the selected work directory.',
        acceptanceCriteria: 'Write note.txt, verify the file and report it.' })
      else yield* textResponse('Delegated.')
      return
    }
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (count === 0) {
      if (text.includes('Write the first note.')) {
        firstWorker.resolve()
        await releaseFirstWorker.promise
      }
      const note = text.includes('Write the second note.') ? 'second work\n'
        : text.includes('Use the revised first note.') ? 'revised first work\n' : 'first work\n'
      yield* toolResponse('write_file', { path: 'note.txt', text: note })
    }
    else if (count === 1) yield* toolResponse('run_shell', { command: process.platform === 'win32' ? 'Write-Output verified' : 'printf verified' })
    else if (count === 2) yield* toolResponse('report_ready', { result: 'Work complete.', evidence: 'Shell verification passed.', artifacts: 'note.txt' })
    else yield* textResponse('No further actions.')
  })
  const host = await createProductHost(native, { databasePath: join(core, 'state.sqlite'), instanceId: 'personal', actorId: 'alice',
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  t.after(async () => {
    releaseFirstWorker.resolve()
    await host.close(); await native.fiber.dispose(); await rm(base, { recursive: true, force: true })
  })
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId: 'personal', ...payload })
  const findWork = async goal => (await call('history')).works.find(work => work.brief.goal === goal)
  const waitMs = integrationBudget(10_000, 45_000)
  const until = async check => {
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
      if (await check()) return
      await sleep(20)
    }
    assert.fail('Work did not reach its expected state.')
  }
  assert.equal((await call('directory-options')).default, null)
  const directoryA = await call('directory-register', { commandId: 'register-a', path: first })
  const firstGoal = 'Write the first note.'
  const secondGoal = 'Write the second note.'
  await call('send', { commandId: 'first-work', text: firstGoal, environmentId: directoryA.id })
  await Promise.race([firstWorker.promise, sleep(waitMs, undefined, { ref: false }).then(() => assert.fail('First Worker did not start.'))])
  const original = await findWork(firstGoal)
  assert.equal(original.control.assignment.environment.id, directoryA.id)

  const directoryB = await call('directory-register', { commandId: 'register-b', path: second })
  await call('send', { commandId: 'second-work', text: secondGoal, environmentId: directoryB.id })
  const stillRunning = await findWork(firstGoal)
  assert.equal(stillRunning.control.assignment.id, original.control.assignment.id)
  assert.equal(stillRunning.control.assignment.environment.id, directoryA.id)
  releaseFirstWorker.resolve()

  await until(async () => (await findWork(firstGoal))?.outcome?.status === 'success'
    && (await findWork(secondGoal))?.outcome?.status === 'success')
  assert.equal(await readFile(join(first, 'note.txt'), 'utf8'), 'first work\n')
  assert.equal(await readFile(join(second, 'note.txt'), 'utf8'), 'second work\n')
  await call('work-follow-up', { commandId: 'first-follow-up', workItemId: original.brief.workItemId,
    ticketId: original.receipt.ticketId, text: 'Use the revised first note.' })
  await until(async () => (await findWork(firstGoal))?.followUps?.some(followUp => followUp.status === 'ready'))
  const followedUp = await findWork(firstGoal)
  assert.equal(followedUp.receipt.ticketId, original.receipt.ticketId)
  assert.equal(followedUp.control.assignment.environment.id, directoryA.id)
  assert.equal(await readFile(join(first, 'note.txt'), 'utf8'), 'revised first work\n')
  assert.equal(await readFile(join(second, 'note.txt'), 'utf8'), 'second work\n')
  assert.equal((await call('directory-options')).default, null)
})
