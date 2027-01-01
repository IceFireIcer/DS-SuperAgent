import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import Worktrees from '@deepseek-ai/dsh-experimental-worktree'
import { createProductHost } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

async function until(check, reason) {
  for (let i = 0; i < 500; i++) {
    const result = await check()
    if (result) return result
    await delay(50)
  }
  assert.fail(typeof reason === 'function' ? await reason() : reason)
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
async function repository(root, name) {
  const cwd = join(root, name)
  await mkdir(cwd)
  git(cwd, 'init', '-q', '--initial-branch=dev')
  git(cwd, 'config', 'user.name', 'Review fixture')
  git(cwd, 'config', 'user.email', 'review@example.invalid')
  await writeFile(join(cwd, 'version'), 'initial')
  await writeFile(join(cwd, 'unrelated'), 'personal')
  git(cwd, 'add', '--all')
  git(cwd, 'commit', '-qm', 'Set up reviewed files')
  await writeFile(join(cwd, 'unrelated'), 'personal index')
  git(cwd, 'add', 'unrelated')
  await writeFile(join(cwd, 'unrelated'), 'personal work')
  return cwd
}

test('joint release waits for the real two-repository check, recovers partial writes and delivers once', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), '.dsh-test-work-cross-repo-'))
  const backend = await repository(root, 'backend')
  const frontend = await repository(root, 'frontend')
  const state = join(root, 'state')
  await mkdir(state)
  let context, host
  t.after(async () => {
    await host?.close()
    await context?.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const items = ['backend', 'frontend', 'join'].map(ref => ({ ref, goal: ref, constraints: 'Use only the assigned checkout.',
    acceptanceCriteria: 'Read the written version.' }))
  const notifications = []
  const prompts = []
  const assignments = new Map()
  let backendVersion = 'A1'
  context = await nativeContext(join(root, 'sessions'), function* (input) {
    // Sandbox policy appends a context-only user message even when the real task is a Router notice.
    const options = { ...input, messages: input.messages.filter(message => message.role !== 'user'
      || !message.content.some(block => block.type === 'text' && block.text.startsWith('<system-reminder>'))) }
    const step = completedToolCount(options)
    const text = lastUserText(options)
    const result = options.messages.filter(message => message.role === 'tool').at(-1)
    prompts.push({ model: options.model, tools: options.tools?.map(tool => tool.name), text: text.slice(0, 180),
      error: result?.isError ? JSON.stringify(result.content).slice(0, 180) : undefined })
    if (options.model === 'router') return yield* routerResponse(options)
    if (options.model === 'main') {
      if (!step && text === 'Join both') return yield* toolResponse('delegate_work', { items })
      if (text.includes('[Work update]') && text.includes('"status":"success"')) notifications.push(text)
      return yield* textResponse('Checked the result.')
    }
    const ref = text.match(/Goal:\n(backend|frontend|join)/u)?.[1] ?? assignments.get(options.sessionId)
    assignments.set(options.sessionId, ref)
    if (!step) return yield* toolResponse('write_file', { path: 'version', text: ref === 'frontend' ? 'B1' : backendVersion })
    if (step === 1) return yield* toolResponse('run_shell', { command: 'node -e "process.exit(0)"' })
    if (step === 2) return yield* toolResponse('report_ready', { result: ref + ' ready', evidence: 'Measured the file.', artifacts: 'version' })
    yield* textResponse('Done.')
  })
  await context.plugin(LocalFileSystem, { cwd: backend })
  await context.plugin(LocalSubprocessRuntime)
  await context.plugin(WorkingDirectory, {})
  await context.plugin(LocalSandbox, {})
  await context.plugin(SandboxPolicy, { mode: 'workspace-write' })
  await context.plugin(Worktrees, { retainOnArchive: true })
  const restart = async () => {
    await host?.close()
    host = await createProductHost(context, { databasePath: join(state, 'work.sqlite'), workspaceRoot: backend,
      main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  }
  await restart()
  const call = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId: 'personal', ...payload })
  const a = await call('directory-register', { commandId: 'register-a', path: backend })
  const b = await call('directory-register', { commandId: 'register-b', path: frontend })
  const baseA = await call('worktree-baseline', { commandId: 'base-a', environmentId: a.id })
  const baseB = await call('worktree-baseline', { commandId: 'base-b', environmentId: b.id })
  await call('send', { commandId: 'join-both', environmentId: a.id, text: 'Join both',
    isolation: { kind: 'worktree', baselineId: baseA.id, byRef: { frontend: baseB.id } },
    delivery: { kind: 'joint', memberRefs: ['backend', 'frontend'], joinRef: 'join' } })
  const cards = await until(async () => {
    const { works } = await call('history')
    return works?.length === 3 && works.every(row => row.progress?.report && row.status === 'waiting') && works
  }, async () => {
    const { works } = await call('history')
    return 'Joint verification did not receive the three reports. ' + JSON.stringify({ prompts: prompts.slice(-16),
      works: works.map(row => [row.status, row.receipt?.reason, row.progress?.reason]), notifications: notifications.length })
  })
  const { mainId } = await host.dispatch('open')
  const address = { conversationId: 'main', mainId, workBriefId: cards[0].brief.id }
  const { items: plan } = await call('work-plan-read', { conversationId: 'main', workBriefId: address.workBriefId })
  const members = plan.filter(row => row.ref !== 'join').map(row => row.id)
  const preview = await call('work-integration-preview', { ...address, commandId: 'compare' })
  assert.equal(preview.targets.length, 2)
  assert.equal(preview.changes.length, 2)
  let selected = { ...address, previewId: preview.id, expectedVersion: preview.version }
  const item = ref => plan.find(row => row.ref === ref).id
  const independent = (commandId, ref, expected) => call('work-verify', { ...address, commandId,
    phase: 'candidate', kind: 'query', itemIds: [item(ref)], checks: [{ itemId: item(ref), kind: 'source', path: 'version', expected }] })
  const a1 = await independent('first-backend', 'backend', 'A1')
  const b1 = await independent('first-frontend', 'frontend', 'B1')
  assert.deepEqual([a1.passed, b1.passed], [true, true])
  const apply = (commandId, selection) => call('work-integration-apply', { ...selected, commandId, mode: 'review', selection })
  await apply('backend-only', [preview.changes.find(row => row.baselineId === baseA.id).id])
  const firstWrite = await stat(join(backend, 'version'), { bigint: true })
  await restart()
  await writeFile(join(frontend, 'version'), 'new user version')
  await assert.rejects(apply('stale-front', preview.changes.map(row => row.id)), { code: 'WORKTREE_CHANGED' })
  assert.equal(await readFile(join(frontend, 'version'), 'utf8'), 'new user version')
  await writeFile(join(frontend, 'version'), 'initial')
  const resumed = await apply('resume-both', preview.changes.map(row => row.id))
  assert.equal(resumed.receipts.length, 2)
  assert.equal((await stat(join(backend, 'version'), { bigint: true })).mtimeNs, firstWrite.mtimeNs)
  assert.equal(await readFile(join(backend, 'version'), 'utf8'), 'A1')
  assert.equal(await readFile(join(frontend, 'version'), 'utf8'), 'B1')
  assert.equal(notifications.length, 0)
  const checkCommand = `node -e "const fs=require('node:fs');process.exit(fs.readFileSync('version','utf8')==='A2'&&fs.readFileSync('../frontend/version','utf8')==='B2'?0:1)"`
  const verify = commandId => call('work-verify', { ...selected, commandId, phase: 'written', kind: 'joint', itemIds: members,
    checks: [{ itemId: plan.find(row => row.ref === 'backend').id, kind: 'integration', command: checkCommand }] })
  const failed = await verify('joint-failure')
  assert.equal(failed.passed, false)
  const approve = result => call('work-joint-release', { ...address, commandId: 'release', verificationId: result.id, expectedVersion: result.evidenceVersion })
  await assert.rejects(approve(failed), { code: 'VERIFICATION_REQUIRED' })
  assert.equal(notifications.length, 0)
  backendVersion = 'A2'
  const revision = await call('work-plan-propose', { ...address, commandId: 'change-backend', expectedRevision: 1,
    reason: 'Update backend version to A2.', items: [{ workItemId: item('backend'), dependencies: [], recheck: true }] })
  assert.equal(revision.revision, 2)
  assert.equal(revision.impact.find(row => row.workItemId === item('frontend')).action, 'retain')
  const next = await until(async () => {
    try { return await call('work-integration-preview', { ...address, commandId: 'compare-next' }) }
    catch (error) { if (error.code !== 'WORKTREE_RESULT_PENDING') throw error }
  }, () => 'The revised Worker did not provide A2. ' + JSON.stringify(prompts.slice(-8)))
  assert.equal(next.planRevision, 2)
  assert.equal(next.changes.some(row => row.conflict), false)
  await assert.rejects(apply('late-v1', preview.changes.map(row => row.id)), { code: 'WORKTREE_CHANGED' })
  selected = { ...address, previewId: next.id, expectedVersion: next.version }
  assert.equal((await independent('recheck-frontend', 'frontend', 'B1')).reusedFrom, b1.id)
  const a2 = await independent('recheck-backend', 'backend', 'A2')
  assert.equal(a2.replaced, a1.id)
  assert.equal(a2.passed, true)
  const frontBefore = await stat(join(frontend, 'version'), { bigint: true })
  await apply('write-revision', next.changes.map(row => row.id))
  assert.equal(await readFile(join(backend, 'version'), 'utf8'), 'A2')
  assert.equal((await stat(join(frontend, 'version'), { bigint: true })).mtimeNs, frontBefore.mtimeNs)
  const failedAgain = await verify('second-failure')
  assert.equal(failedAgain.passed, false)
  assert.equal(failedAgain.replaced, failed.id)
  assert.notEqual(failedAgain.evidenceVersion, failed.evidenceVersion)
  assert.equal(notifications.length, 0)
  const publication = { ...selected, baselineId: baseA.id }
  await assert.rejects(call('work-integration-publish', { ...publication, commandId: 'unapproved-commit', action: 'commit',
    message: 'Do not commit without separate approval' }), { code: 'OPERATION_NOT_AUTHORIZED' })
  await assert.rejects(call('work-integration-publish', { ...publication, commandId: 'unapproved-push', action: 'push',
    remote: 'origin', branch: 'dev' }), { code: 'OPERATION_NOT_AUTHORIZED' })
  await writeFile(join(frontend, 'version'), 'B2')
  const checked = await verify('joint-fixed')
  assert.equal(checked.passed, true)
  assert.equal(checked.replaced, failedAgain.id)
  assert.notEqual(checked.evidenceVersion, failed.evidenceVersion)
  await writeFile(join(frontend, 'version'), 'pending user edit')
  await assert.rejects(approve(checked), { code: 'WORKTREE_CHANGED' })
  assert.equal(notifications.length, 0)
  await writeFile(join(frontend, 'version'), 'B2')
  const release = await approve(checked)
  assert.equal(release.ticketId, plan.find(row => row.ref === 'join').ticketId)
  await approve(checked)
  await until(async () => {
    const { works } = await call('history')
    return works.some(row => row.progress?.deliveries?.some(receipt => receipt.state === 'sent'))
  }, 'The verified combination was not delivered.')
  assert.equal(notifications.length, 1)
  await restart()
  assert.equal(notifications.length, 1)
  const checkout = async (baselineId, itemId) => (await call('worktree-read', { baselineId })).checkouts.find(row => row.itemId === itemId)
  const removed = await checkout(baseA.id, item('join'))
  const retained = await checkout(baseB.id, item('frontend'))
  const retainedFile = join(retained.creation.path, 'keep.txt')
  await writeFile(retainedFile, 'personal change')
  assert.ok(removed.creation.path.startsWith(backend + sep))
  assert.equal(git(removed.creation.path, 'branch', '--show-current'), removed.name)
  await host.close()
  host = undefined
  await rm(removed.creation.path, { recursive: true })
  await restart()
  assert.equal((await checkout(baseA.id, item('join'))).reason, 'WORKTREE_RESTORE_REVIEW')
  const restore = { baselineId: baseA.id, itemId: item('join'), commandId: 'restore-lost' }
  await assert.rejects(call('worktree-restore', restore), { code: 'WORKTREE_RESTORE_REVIEW' })
  await mkdir(removed.creation.path)
  await writeFile(join(removed.creation.path, 'kept'), 'different owner')
  const recover = () => call('worktree-restore', { ...restore, acknowledgeLoss: true })
  await assert.rejects(recover(), { code: 'WORKTREE_CHANGED' })
  assert.equal(await readFile(join(removed.creation.path, 'kept'), 'utf8'), 'different owner')
  await rm(removed.creation.path, { recursive: true })
  const recovered = await recover()
  assert.deepEqual(await recover(), recovered)
  const current = await checkout(baseA.id, item('join'))
  assert.equal(current.state, 'ready')
  assert.equal(current.reason, undefined)
  assert.equal(current.sessionId, removed.sessionId)
  assert.equal(current.name, removed.name)
  assert.equal(git(current.creation.path, 'rev-parse', 'HEAD'), baseA.source.commit)
  assert.equal(await readFile(retainedFile, 'utf8'), 'personal change')
  assert.equal(await readFile(join(retained.creation.path, 'version'), 'utf8'), 'B1')
  for (const cwd of [backend, frontend]) {
    assert.equal(git(cwd, 'remote'), '')
    assert.equal(git(cwd, 'show', ':unrelated'), 'personal index')
    assert.equal(await readFile(join(cwd, 'unrelated'), 'utf8'), 'personal work')
    assert.equal(git(cwd, 'rev-list', '--count', '--all'), '1')
  }
  const destination = join(root, 'reviewed.git')
  git(root, 'init', '-q', '--bare', '--initial-branch=dev', destination)
  git(backend, 'remote', 'add', 'reviewed', destination)
  await call('operation-policy-save', { commandId: 'allow-review', id: 'review', expectedRevision: 0, level: 'global',
    capability: 'git', resource: a.id, action: '*', decision: 'allow' })
  const commit = () => call('work-integration-publish', { ...publication, commandId: 'commit-a2', action: 'commit', message: 'Review A2 only' })
  const push = () => call('work-integration-publish', { ...publication, commandId: 'push-a2', action: 'push', remote: 'reviewed', branch: 'dev' })
  const confirm = async action => {
    const { approvals } = await call('operation-approval-list')
    const pending = approvals.filter(row => row.status === 'pending' && !row.stale && row.request.action === action)
    assert.equal(pending.length, 1)
    assert.equal(pending[0].request.risk, 'high')
    return call('operation-approval-decide', { commandId: 'approve-' + pending[0].id, approvalId: pending[0].id, approved: true })
  }
  await assert.rejects(commit(), { code: 'OPERATION_APPROVAL_REQUIRED' })
  assert.equal(git(backend, 'rev-list', '--count', '--all'), '1')
  await confirm('commit')
  const committed = await commit()
  assert.deepEqual(await commit(), committed)
  assert.equal(git(backend, 'rev-parse', 'HEAD'), committed.commit)
  assert.equal(git(backend, 'show', 'HEAD:version'), 'A2')
  assert.equal(git(backend, 'show', 'HEAD:unrelated'), 'personal')
  assert.equal(git(backend, 'show', ':unrelated'), 'personal index')
  await assert.rejects(push(), { code: 'OPERATION_APPROVAL_REQUIRED' })
  assert.equal(git(destination, 'rev-list', '--count', '--all'), '0')
  await confirm('push')
  const other = join(root, 'other.git')
  git(root, 'init', '-q', '--bare', '--initial-branch=dev', other)
  git(backend, 'remote', 'set-url', '--push', 'reviewed', other)
  await assert.rejects(push(), { code: 'OPERATION_APPROVAL_REQUIRED' })
  git(backend, 'remote', 'set-url', '--add', '--push', 'reviewed', destination)
  await assert.rejects(push(), { code: 'OPERATION_NOT_AUTHORIZED' })
  assert.equal(git(other, 'rev-list', '--count', '--all'), '0')
  assert.equal(git(destination, 'rev-list', '--count', '--all'), '0')
  git(backend, 'config', '--unset-all', 'remote.reviewed.pushurl')
  await assert.rejects(push(), { code: 'OPERATION_APPROVAL_REQUIRED' })
  await confirm('push')
  const pushed = await push()
  // Simulate an interrupted older host between recording the Git result and settling the policy operation.
  await host.close()
  host = undefined
  const storage = await SqliteStorage.open(join(state, 'work.sqlite'))
  try {
    await storage.transaction('personal', async tx => {
      const { items } = await tx.scan('operation-receipt', { after: 'receipt:', limit: 100 })
      const { id, value } = items.find(row => row.value.operationId === pushed.operationId)
      const { externalReceipt, ...operation } = value
      assert.equal(externalReceipt.kind, 'adapter')
      await tx.replace('operation-receipt', id, { ...operation, state: 'unknown' })
    })
  } finally { await storage.close() }
  git(backend, 'remote', 'remove', 'reviewed')
  await restart()
  assert.deepEqual(await push(), pushed)
  assert.notEqual(pushed.operationId, committed.operationId)
  assert.equal(git(destination, 'rev-parse', 'refs/heads/dev'), committed.commit)
  assert.equal(git(destination, 'rev-list', '--count', '--all'), '2')
  const { receipts } = await call('operation-policy-list')
  assert.deepEqual(receipts.filter(row => [committed.operationId, pushed.operationId].includes(row.operationId))
    .map(row => [row.request.action, row.state, row.attempts, Boolean(row.externalReceipt?.digest)]).sort(),
  [['commit', 'applied', 1, true], ['push', 'applied', 1, true]])
})
