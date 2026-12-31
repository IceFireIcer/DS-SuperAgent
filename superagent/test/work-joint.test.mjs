import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import Worktrees from '@deepseek-ai/dsh-experimental-worktree'
import { createProductHost } from '../dist/index.js'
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
  git(cwd, 'init', '-q')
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
    const ref = text.match(/Goal:\n(backend|frontend|join)/u)?.[1]
    if (!step) return yield* toolResponse('write_file', { path: 'version', text: ref === 'frontend' ? 'B1' : 'A1' })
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
  const selected = { ...address, previewId: preview.id, expectedVersion: preview.version }
  const apply = (commandId, selection) => call('work-integration-apply', { ...selected, commandId, mode: 'review', selection })
  await apply('backend-only', [preview.changes.find(row => row.baselineId === baseA.id).id])
  const firstWrite = await stat(join(backend, 'version'), { bigint: true })
  await restart()
  const resumed = await apply('resume-both', preview.changes.map(row => row.id))
  assert.equal(resumed.receipts.length, 2)
  assert.equal((await stat(join(backend, 'version'), { bigint: true })).mtimeNs, firstWrite.mtimeNs)
  assert.equal(await readFile(join(backend, 'version'), 'utf8'), 'A1')
  assert.equal(await readFile(join(frontend, 'version'), 'utf8'), 'B1')
  assert.equal(notifications.length, 0)
  const checkCommand = `node -e "const fs=require('node:fs');process.exit(fs.readFileSync('version','utf8')==='A1'&&fs.readFileSync('../frontend/version','utf8')==='B2'?0:1)"`
  const verify = commandId => call('work-verify', { ...selected, commandId, phase: 'written', kind: 'joint', itemIds: members,
    checks: [{ itemId: plan.find(row => row.ref === 'backend').id, kind: 'integration', command: checkCommand }] })
  const failed = await verify('joint-failure')
  assert.equal(failed.passed, false)
  const approve = result => call('work-joint-release', { ...address, commandId: 'release', verificationId: result.id, expectedVersion: result.evidenceVersion })
  await assert.rejects(approve(failed), { code: 'VERIFICATION_REQUIRED' })
  assert.equal(notifications.length, 0)
  await writeFile(join(frontend, 'version'), 'B2')
  const checked = await verify('joint-fixed')
  assert.equal(checked.passed, true)
  assert.notEqual(checked.evidenceVersion, failed.evidenceVersion)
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
  for (const cwd of [backend, frontend]) {
    assert.equal(git(cwd, 'show', ':unrelated'), 'personal index')
    assert.equal(await readFile(join(cwd, 'unrelated'), 'utf8'), 'personal work')
    assert.equal(git(cwd, 'rev-list', '--count', '--all'), '1')
  }
})
