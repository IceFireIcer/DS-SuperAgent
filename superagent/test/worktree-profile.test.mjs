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

async function until(check, explain = () => 'The DSH worktree service did not mount.') {
  for (let i = 0; i < 600; i++) {
    const result = await check()
    if (result) return result
    await delay(50)
  }
  assert.fail('Timed out waiting for both worktrees and their real Worker sessions. ' + await explain())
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
  const requests = [], models = [], prompts = [], failures = []
  const items = ['left', 'right'].map(ref => ({ ref, goal: ref, constraints: 'Use the selected checkout only.',
    acceptanceCriteria: 'Read the selected working version.' }))
  const task = ref => ({ ref, goal: ref, constraints: 'Preserve unrelated edits.', acceptanceCriteria: 'Verify the published interface.' })
  const depends = ref => [{ ref, artifact: ref + '.txt', condition: 'available' }]
  const chain = [task('schema'), { ...task('api'), dependsOn: depends('schema') },
    { ...task('tests'), dependsOn: depends('api') }, task('copy')]
  const resolvers = [], repairs = []
  const integration = 'node -e "const fs=require(\'node:fs\');process.exit(!fs.existsSync(\'schema.txt\')'
    + '&&fs.readFileSync(\'api.txt\',\'utf8\')===\'repaired api\'&&[\'tests\',\'copy\',\'repair\']'
    + '.every(s=>fs.readFileSync(s+\'.txt\',\'utf8\')===s+\' output\')?0:1)"'
  native = await nativeContext(join(root, 'sessions'), function* (input) {
    // The mounted sandbox adds a user-context reminder after the original task on every model step.
    const request = { ...input, messages: input.messages.filter(message => message.role !== 'user'
      || !message.content.some(block => block.type === 'text' && block.text.startsWith('<system-reminder>'))) }
    models.push(request.model)
    const text = lastUserText(request)
    prompts.push({ model: request.model, tools: request.tools?.map(tool => tool.name), text: text.slice(0, 180) })
    const tool = request.messages.filter(message => message.role === 'tool').at(-1)
    if (tool?.isError) failures.push(JSON.stringify(tool.content).slice(0, 200))
    const step = completedToolCount(request)
    if (request.model === 'router') return yield* routerResponse(request)
    if (request.model === 'main') {
      if (!step && text === 'Start both') return yield* toolResponse('delegate_work', { items })
      if (!step && text === 'Build the interface') return yield* toolResponse('delegate_work', { items: chain })
      if (!step && text.startsWith('Repair retained work items')) {
        repairs.push(text)
        return yield* toolResponse('delegate_work', { items: [task('repair')] })
      }
      return yield* textResponse('Recorded.')
    }
    if (request.tools?.some(tool => tool.name === 'resolve_file')) {
      if (!step) {
        resolvers.push(request.sessionId)
        return yield* toolResponse('resolve_file', { text: 'api + tests' })
      }
      return yield* textResponse('Submitted the merge for verification.')
    }
    const name = text.match(/Goal:\n(schema|api|tests|copy|repair)/u)?.[1]
    if (name) {
      const shared = name === 'api' || name === 'tests'
      const repair = name === 'repair'
      if (!step) return yield* toolResponse('write_file', { path: name + '.txt', text: name + ' output' })
      if (shared && step === 1) return yield* toolResponse('write_file', { path: 'base.txt', text: name })
      if (repair && step === 1) return yield* toolResponse('write_file', { path: 'api.txt', text: 'repaired api' })
      if (step === (shared || repair ? 2 : 1)) {
        return yield* toolResponse('run_shell', { command: repair ? integration : 'node -e "process.exit(0)"' })
      }
      if (step === (shared || repair ? 3 : 2)) return yield* toolResponse('report_ready', { result: name + ' tested.',
        evidence: 'Verified the actual files.', artifacts: name + '.txt' + (shared ? '\nbase.txt' : repair ? '\napi.txt' : '') })
      return yield* textResponse('Done.')
    }
    const ref = text.match(/Goal:\n(left|right)/u)?.[1]
    if (!step) {
      requests.push(request.sessionId)
      return yield* toolResponse('read_file', { path: 'both.txt' })
    }
    if (step === 1) return yield* toolResponse('write_file', { path: ref + '.txt', text: ref + ' output' })
    if (step === 2) return yield* toolResponse('run_shell', { command: 'node -e "process.exit(0)"' })
    if (step === 3) return yield* toolResponse('report_ready', { result: 'Inspected both.txt.', evidence: 'Read both.txt.', artifacts: ref + '.txt' })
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
  const directory = await call('directory-register', { commandId: 'source-directory', path: repo })
  const environmentId = directory.id
  const selected = [{ path: 'both.txt', stage: 'index' }, { path: 'both.txt', stage: 'working' },
    { path: 'removed', stage: 'working' }, { path: 'new-name', previousPath: 'old-name', stage: 'working' },
    { path: 'included', stage: 'working' }]
  const preview = await call('worktree-preview', { commandId: 'preview', environmentId, selected })
  await writeFile(join(repo, 'included'), 'changed while reviewing')
  await assert.rejects(call('worktree-baseline', { commandId: 'stale-source', environmentId, selected,
    previewId: preview.id, expectedVersion: preview.version }), { code: 'WORKTREE_CHANGED' })
  await writeFile(join(repo, 'included'), 'new')
  await assert.rejects(call('worktree-preview', { commandId: 'missing', environmentId,
    selected: [{ path: 'missing', stage: 'working' }] }), { code: 'WORKTREE_INPUT_MISSING' })
  const baseline = await call('worktree-baseline', { commandId: 'accept', environmentId, selected,
    previewId: preview.id, expectedVersion: preview.version })
  const create = service.create.bind(service)
  const starts = []
  t.mock.method(service, 'create', async (...args) => {
    const created = await create(...args).catch(error => {
      failures.push(error.code ?? error.name, String(error.message).slice(0, 180))
      throw error
    })
    starts.push({ from: args[1].from, path: created.path, cwd: native.workingDirectory.get(args[0].session) })
    if (starts.length === 1) {
      await writeFile(join(repo, 'base.txt'), 'later')
      git(repo, 'commit', '-qm', 'Advance only source branch', '--only', 'base.txt')
      assert.ok(await native.sessions.flush(args[0].session))
      throw new Error('Simulated interruption after the first durable DSH checkout receipt.')
    }
    return created
  })
  await call('send', { commandId: 'begin', text: 'Start both', environmentId, isolation: { kind: 'worktree', baselineId: baseline.id } })
  const checkouts = await until(async () => {
    const { checkouts } = await call('worktree-read', { baselineId: baseline.id })
    return checkouts.length === 2 && checkouts.every(entry => entry.state === 'ready') && requests.length === 2 && checkouts
  }, async () => {
    const checkouts = (await call('worktree-read', { baselineId: baseline.id })).checkouts.map(row => [row.state, row.reason])
    const history = await call('history')
    const work = history.works.map(row => [row.receipt?.status, row.receipt?.reason, row.status, row.progress?.reason])
    return JSON.stringify({ checkouts, work, models: models.slice(-15), prompts: prompts.slice(-12), failures: failures.slice(-5), starts: starts.length, workers: requests.length })
  })
  assert.deepEqual(starts.map(row => row.from), [commit, commit])
  assert.deepEqual(checkouts.map(row => row.creation.path).sort(), starts.map(row => row.path).sort())
  assert.equal(checkouts.every(row => row.reason === undefined), true)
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
  const works = await until(async () => {
    const { works } = await call('history')
    return works?.length === 2 && works.every(row => row.status === 'success') && works
  }, () => JSON.stringify({ failures, models: models.slice(-20) }))
  const { mainId } = await host.dispatch('open')
  const address = { conversationId: 'main', mainId, workBriefId: works[0].brief.id }
  const initial = await call('work-integration-preview', { ...address, commandId: 'compare' })
  assert.deepEqual(initial.changes.map(row => row.path).sort(), ['left.txt', 'right.txt'])
  assert.ok(initial.changes.every(row => row.contributors.length === 1 && !row.conflict))
  await writeFile(join(repo, 'omitted'), 'private stage')
  git(repo, 'add', 'omitted')
  const write = (preview, commandId, selection = preview.changes.map(change => change.id)) => call('work-integration-apply', {
    ...address, previewId: preview.id, expectedVersion: preview.version, mode: 'review', commandId, selection })
  await assert.rejects(write(initial, 'stale'), { code: 'WORKTREE_CHANGED' })
  await assert.rejects(text(repo, 'left.txt'), { code: 'ENOENT' })
  const comparison = await call('work-integration-preview', { ...address, commandId: 'compare-fresh' })
  const first = await write(comparison, 'part', [comparison.changes[0].id])
  assert.equal(first.receipts.length, 1)
  const final = await write(comparison, 'all')
  assert.deepEqual(final.receipts[0], first.receipts[0])
  assert.deepEqual((await write(comparison, 'all')).receipts, final.receipts)
  assert.equal(await text(repo, 'left.txt'), 'left output')
  assert.equal(await text(repo, 'right.txt'), 'right output')
  assert.equal(git(repo, 'show', ':omitted'), 'private stage')
  assert.equal(git(repo, 'show', ':both.txt'), 'staged')
  assert.equal(await text(repo, 'both.txt'), 'working')
  const undo = await call('work-integration-undo-preview', { ...address, commandId: 'undo-preview', previewId: comparison.id })
  assert.ok(undo.undo.effects.some(row => row.action === 'message' && row.receipt && row.compensation === 'unavailable'))
  const decision = { ...address, previewId: undo.id, expectedVersion: undo.version, selection: undo.changes.map(row => row.id) }
  await call('work-integration-undo', { ...decision, commandId: 'cancel', choice: 'cancel' })
  assert.equal(await text(repo, 'right.txt'), 'right output')
  await writeFile(join(repo, 'right.txt'), 'personal edit since preview')
  await assert.rejects(call('work-integration-undo', { ...decision, commandId: 'stale-undo', choice: 'cascade' }), { code: 'WORKTREE_CHANGED' })
  assert.equal(await text(repo, 'left.txt'), 'left output')
  await writeFile(join(repo, 'right.txt'), 'right output')
  const rollback = () => call('work-integration-undo', { ...decision, commandId: 'undo', choice: 'cascade' })
  const rolledBack = await rollback()
  assert.deepEqual((await rollback()).receipts, rolledBack.receipts)
  await assert.rejects(text(repo, 'right.txt'), { code: 'ENOENT' })
  assert.equal(git(repo, 'show', ':omitted'), 'private stage')
  assert.equal(git(repo, 'rev-list', '--count', '--all'), '2')
  const pinned = await call('worktree-baseline', { environmentId, commandId: 'chain-base' })
  await call('send', { commandId: 'chain', text: 'Build the interface', environmentId, isolation: { kind: 'worktree', baselineId: pinned.id } })
  const completed = await until(async () => {
    const { works } = await call('history')
    const rows = works.filter(row => chain.some(item => item.goal === row.brief.goal))
    return rows.length === 4 && rows.every(row => row.status === 'success') && rows
  }, () => JSON.stringify({ prompts: prompts.slice(-12), failures: failures.slice(-4) }))
  const branch = { ...address, workBriefId: completed[0].brief.id }
  const member = goal => completed.find(row => row.brief.goal === goal).brief.workItemId
  const compare = commandId => call('work-integration-preview', { ...branch, commandId })
  const apply = (row, commandId, mode, selection) => call('work-integration-apply', { ...branch, commandId, mode,
    previewId: row.id, expectedVersion: row.version, ...(selection ? { selection } : {}) })
  await writeFile(join(repo, 'base.txt'), 'personal conflict')
  const userConflict = await compare('personal')
  assert.equal(userConflict.changes.find(row => row.path === 'base.txt').conflict, 'user')
  await writeFile(join(repo, 'base.txt'), 'later')
  const initialChain = await compare('workers')
  const common = initialChain.changes.find(row => row.path === 'base.txt')
  assert.equal(common.conflict, 'workers')
  assert.equal(common.overlap, true)
  await assert.rejects(apply(initialChain, 'no-grant', 'autonomous'), { code: 'OPERATION_NOT_AUTHORIZED' })
  assert.equal(resolvers.length, 0)
  for (const capability of ['work-integration', 'work-verification']) {
    await call('operation-policy-save', { commandId: capability, id: capability, expectedRevision: 0, level: 'global',
      capability, resource: '*', action: '*', decision: 'allow' })
  }
  const check = (row, commandId, refs, checks) => call('work-verify', { ...branch, commandId, kind: 'query', phase: 'candidate',
    itemIds: refs.map(member), checks, previewId: row.id, expectedVersion: row.version })
  const refs = chain.map(item => item.ref)
  const checks = refs.map(ref => ({ itemId: member(ref), kind: 'source', path: ref + '.txt', expected: ref + ' output' }))
  assert.equal((await check(initialChain, 'checked-files', refs, checks)).passed, true)
  const automatic = await apply(initialChain, 'automatically-write', 'collaborative')
  assert.equal(automatic.receipts.length, 4)
  assert.ok(automatic.receipts.every(row => row.mode === 'collaborative' && row.approval && !row.approval.startsWith('main:')))
  assert.deepEqual(automatic.waiting, [{ path: 'base.txt', reason: 'workers' }])
  assert.equal(await text(repo, 'base.txt'), 'later')
  const conflict = await compare('after-independent')
  const proposal = await apply(conflict, 'resolve', 'autonomous')
  assert.equal(proposal.status, 'awaiting-verification')
  assert.deepEqual(resolvers, [proposal.sessionId])
  assert.equal((await apply(conflict, 'resolve', 'autonomous')).id, proposal.id)
  assert.equal(resolvers.length, 1)
  const authors = ['api', 'tests']
  const merged = expected => authors.map(name => ({ kind: 'source', itemId: member(name), path: 'base.txt', expected }))
  assert.equal((await check(proposal, 'wrong', authors, merged('wrong'))).passed, false)
  await assert.rejects(apply(proposal, 'failed-review', 'autonomous', [common.id]), { code: 'VERIFICATION_REQUIRED' })
  assert.equal(await text(repo, 'base.txt'), 'later')
  assert.equal((await check(proposal, 'verified', authors, merged('api + tests'))).passed, true)
  const integrated = await apply(proposal, 'verified-write', 'autonomous', [common.id])
  assert.equal(integrated.receipts[0].mode, 'autonomous')
  assert.equal(await text(repo, 'base.txt'), 'api + tests')
  for (const id of ['work-integration', 'work-verification']) {
    await call('operation-policy-delete', { commandId: 'done-' + id, id, expectedRevision: 1 })
  }
  const impact = await call('work-integration-undo-preview', { ...branch, commandId: 'remove-schema', previewId: initialChain.id,
    itemIds: [member('schema')] })
  assert.deepEqual(impact.undo.direct, [member('api')])
  assert.deepEqual(impact.undo.transitive, [member('tests')])
  assert.deepEqual(impact.changes.map(row => row.path).sort(), ['api.txt', 'schema.txt', 'tests.txt'])
  const keep = () => call('work-integration-undo', { ...branch, commandId: 'keep-and-repair', previewId: impact.id,
    expectedVersion: impact.version, choice: 'retain-repair', selection: [impact.changes.find(row => row.path === 'schema.txt').id] })
  const retained = await keep()
  assert.equal(retained.receipts.length, 1)
  assert.deepEqual((await keep()).receipts, retained.receipts)
  const repaired = await until(async () => (await call('history')).works.find(row => row.brief.goal === 'repair' && row.status === 'success'),
    () => JSON.stringify({ prompts: prompts.slice(-12), failures: failures.slice(-4) }))
  assert.equal(retained.repair.workBriefId, repaired.brief.id)
  assert.deepEqual((await keep()).repair, retained.repair)
  assert.equal(repairs.length, 1)
  await assert.rejects(text(repo, 'schema.txt'), { code: 'ENOENT' })
  assert.equal(await text(repo, 'api.txt'), 'repaired api')
  for (const name of ['tests', 'copy', 'repair']) assert.equal(await text(repo, name + '.txt'), name + ' output')
  const verifyRepair = commandId => call('work-verify', { ...branch, commandId, previewId: impact.id, expectedVersion: impact.version,
    kind: 'repair', phase: 'written', itemIds: [member('api'), member('tests')],
    checks: [{ kind: 'integration', itemId: member('api'), command: integration }] })
  await writeFile(join(repo, 'copy.txt'), 'incompatible copy')
  const failed = await verifyRepair('repair-broken')
  assert.equal(failed.passed, false)
  assert.equal(failed.observations[0].exitCode, 1)
  await writeFile(join(repo, 'copy.txt'), 'copy output')
  const verified = await verifyRepair('repair-fixed')
  assert.equal(verified.passed, true)
  assert.equal(verified.observations[0].exitCode, 0)
  assert.equal(verified.replaced, failed.id)
  assert.equal(verified.repair.workBriefId, repaired.brief.id)
  assert.equal(verified.repair.items[0].itemId, repaired.brief.workItemId)
  assert.deepEqual(verified.roots.map(row => row.baselineId), [pinned.id])
  assert.deepEqual(verified.roots[0].paths, ['api.txt', 'copy.txt', 'repair.txt', 'schema.txt', 'tests.txt'])
  assert.notEqual(verified.roots[0].version, failed.roots[0].version)
  assert.deepEqual(await verifyRepair('repair-fixed'), verified)
  const latest = await call('work-integration-read', { ...branch, previewId: impact.id })
  assert.equal(latest.repair.verificationId, verified.id)
  await writeFile(join(repo, 'api.txt'), 'later user version')
  await assert.rejects(verifyRepair('repair-fixed'), { code: 'VERIFICATION_STALE' })
  assert.deepEqual((await keep()).receipts, retained.receipts)
  assert.equal(await text(repo, 'api.txt'), 'later user version')
  assert.equal(git(repo, 'show', ':omitted'), 'private stage')
  assert.equal(git(repo, 'rev-list', '--count', '--all'), '2')
  await call('worktree-revoke', { commandId: 'revoke', baselineId: baseline.id })
  await assert.rejects(call('worktree-read', { baselineId: baseline.id }), { code: 'WORKTREE_DENIED' })
})
