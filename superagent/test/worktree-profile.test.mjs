import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { apply as applyProfile } from '../dist/profile.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
const text = (cwd, path) => readFile(join(cwd, path), 'utf8')

async function until(check) {
  for (let i = 0; i < 600; i++) {
    const result = await check()
    if (result) return result
    await delay(50)
  }
  assert.fail('Timed out waiting for both worktrees and their real Worker sessions.')
}

test('the mounted product profile creates from one immutable selected baseline through real DSH sessions', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), '.dsh-test-joined-'))
  const repo = join(root, 'source')
  const previous = process.env.DSH_HOME
  let native, host
  t.after(async () => {
    await host?.close()
    await native?.fiber.dispose()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(root, { recursive: true, force: true })
  })
  process.env.DSH_HOME = join(root, 'profile')
  await mkdir(repo)
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.name', 'Worktree test')
  git(repo, 'config', 'user.email', 'tree@example.invalid')
  git(repo, 'config', 'core.autocrlf', 'false')
  for (const name of ['both.txt', 'removed', 'old-name', 'base.txt']) await writeFile(join(repo, name), 'committed')
  git(repo, 'add', '--all')
  git(repo, 'commit', '-qm', 'Fixture baseline')
  const commit = git(repo, 'rev-parse', 'HEAD')
  await writeFile(join(repo, 'both.txt'), 'staged')
  git(repo, 'add', 'both.txt')
  await writeFile(join(repo, 'both.txt'), 'working')
  await unlink(join(repo, 'removed'))
  await rename(join(repo, 'old-name'), join(repo, 'new-name'))
  await writeFile(join(repo, 'included'), 'new')
  await writeFile(join(repo, 'omitted'), 'private')
  const requests = []
  const items = ['left', 'right'].map(ref => ({ ref, goal: ref, constraints: 'Use the selected checkout only.',
    acceptanceCriteria: 'Read the selected working version.' }))
  native = await nativeContext(join(root, 'sessions'), function* (request) {
    const step = completedToolCount(request)
    if (request.model === 'router') return yield* routerResponse(request)
    if (request.model === 'main') {
      if (!step && lastUserText(request) === 'Start both') return yield* toolResponse('delegate_work', { items })
      return yield* textResponse('Recorded.')
    }
    if (!step) {
      requests.push(request.sessionId)
      return yield* toolResponse('read_file', { path: 'both.txt' })
    }
    if (step === 1) return yield* toolResponse('report_ready', { result: 'Inspected both.txt.', evidence: 'Read both.txt.' })
    yield* textResponse('Done.')
  })
  await native.plugin(LocalFileSystem, { cwd: repo })
  await native.plugin(LocalSubprocessRuntime)
  await native.plugin(WorkingDirectory, {})
  await native.plugin(LocalSandbox, {})
  await native.plugin(SandboxPolicy, { mode: 'workspace-write' })
  await applyProfile(native, { workspaceRoot: repo,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  host = native.get('superagentProduct')
  const service = await until(() => native.get('worktrees'))
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId: 'personal', ...payload })
  const environmentId = (await call('directory-options')).directories.find(item => item.root === repo).id
  const selected = [{ path: 'both.txt', stage: 'index' }, { path: 'both.txt', stage: 'working' },
    { path: 'removed', stage: 'working' }, { path: 'new-name', previousPath: 'old-name', stage: 'working' },
    { path: 'included', stage: 'working' }]
  const preview = await call('worktree-preview', { commandId: 'preview', environmentId, selected })
  const baseline = await call('worktree-baseline', { commandId: 'accept', environmentId, selected,
    previewId: preview.id, expectedVersion: preview.version })
  const create = service.create.bind(service)
  const starts = []
  t.mock.method(service, 'create', async (...args) => {
    const created = await create(...args)
    starts.push({ from: args[1].from, path: created.path, cwd: native.workingDirectory.get(args[0].session) })
    if (starts.length === 1) {
      await writeFile(join(repo, 'base.txt'), 'later')
      git(repo, 'commit', '-qm', 'Advance only source branch', '--only', 'base.txt')
    }
    return created
  })
  await call('send', { commandId: 'begin', text: 'Start both', environmentId, isolation: { kind: 'worktree', baselineId: baseline.id } })
  const checkouts = await until(async () => {
    const { checkouts } = await call('worktree-read', { baselineId: baseline.id })
    return checkouts.length === 2 && checkouts.every(entry => entry.state === 'ready') && requests.length === 2 && checkouts
  })
  assert.deepEqual(starts.map(row => row.from), [commit, commit])
  assert.equal(starts.every(row => row.path === row.cwd), true)
  assert.equal(new Set(starts.map(row => row.path)).size, 2)
  const paths = []
  for (const checkout of checkouts) {
    const cwd = checkout.creation.path
    paths.push(cwd)
    assert.equal(git(cwd, 'rev-parse', 'HEAD'), commit)
    assert.equal(git(cwd, 'show', ':both.txt'), 'staged')
    assert.equal(await text(cwd, 'both.txt'), 'working')
    assert.equal(await text(cwd, 'new-name'), 'committed')
    assert.equal(await text(cwd, 'included'), 'new')
    assert.equal(await text(cwd, 'base.txt'), 'committed')
    for (const name of ['old-name', 'removed', 'omitted']) await assert.rejects(text(cwd, name), { code: 'ENOENT' })
  }
  const actualSessions = await native.sessionPersistence.list()
  assert.deepEqual(actualSessions.filter(snapshot => requests.includes(snapshot.header.id)).map(snapshot => snapshot.header.cwd).sort(), paths.sort())
  assert.equal(git(repo, 'rev-list', '--count', '--all'), '2')
  assert.equal(git(repo, 'show', ':both.txt'), 'staged')
  assert.equal(await text(repo, 'both.txt'), 'working')
  assert.equal(await text(repo, 'omitted'), 'private')
  assert.equal(git(repo, 'remote'), '')
  await call('worktree-revoke', { commandId: 'revoke', baselineId: baseline.id })
  await assert.rejects(call('worktree-read', { baselineId: baseline.id }), { code: 'WORKTREE_DENIED' })
})
