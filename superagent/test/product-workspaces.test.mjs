import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createProductHost } from '../dist/index.js'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from './input-support.mjs'

async function fixture(t, { initial = false, respond = () => assert.fail('Settings should not call a model.') } = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'product-workspaces-'))
  const repository = join(root, 'repository')
  const selected = join(repository, 'packages', 'web')
  const plain = join(root, 'notes')
  const state = join(root, 'state')
  let host, native
  t.after(async () => {
    await host?.close()
    await native?.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(selected, { recursive: true })
  await Promise.all([mkdir(join(repository, '.git')), mkdir(plain), mkdir(state)])
  native = await nativeContext(join(root, 'sessions'), respond)
  const config = { instanceId: 'personal', actorId: 'alice', databasePath: join(state, 'state.sqlite'),
    ...(initial ? { workspaceRoot: selected } : {}), main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  const restart = async () => {
    await host?.close()
    host = await createProductHost(native, config)
  }
  await restart()
  const call = (endpoint, payload = {}, client) => host.dispatch(endpoint, { instanceId: config.instanceId, ...payload }, client)
  const register = (commandId, path) => call('directory-register', { commandId, path })
  return { root, repository, selected, plain, native, call, register, restart, open: () => host.dispatch('open') }
}

test('workspace discovery groups registered siblings and aliases without granting the repository root', async t => {
  const { root, repository, selected, plain, call, register, restart } = await fixture(t, { initial: true })
  const first = (await call('directory-options')).default
  assert.equal(first.root, selected)
  const sibling = join(repository, 'api')
  const alias = join(root, 'web-link')
  await mkdir(sibling)
  await symlink(selected, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const second = await register('sibling', sibling)
  const notes = await register('plain', plain)
  const before = await call('directory-options')
  const [registry, concurrent] = await Promise.all([call('workspace-list'), call('workspace-list')])
  assert.deepEqual(concurrent, registry)
  assert.equal(registry.projects.length, 2)
  assert.equal(registry.workspaces.length, 2)
  const repo = registry.projects.find(item => item.kind === 'repository')
  assert.equal(repo.root, repository)
  assert.equal(repo.name, 'repository')
  assert.deepEqual(repo.environmentIds.toSorted(), [first.environmentId, second.id].toSorted())
  const folder = registry.projects.find(item => item.kind === 'directory')
  assert.equal(folder.root, plain)
  assert.deepEqual(folder.environmentIds, [notes.id])
  const workspace = registry.workspaces.find(item => item.projectIds.includes(repo.id))
  const edited = await call('workspace-project-save', { commandId: 'edit', projectId: repo.id,
    expectedRevision: repo.revision, name: 'Client', environmentIds: [first.environmentId] })
  const group = await call('workspace-save', { commandId: 'group', workspaceId: workspace.id,
    expectedRevision: workspace.revision, name: 'Release', projectIds: [repo.id, folder.id] })
  assert.deepEqual(await call('directory-options'), before)
  assert.equal(before.directories.some(directory => directory.root === repository), false)
  await assert.rejects(call('directory-default-save', { commandId: 'root', expectedRevision: 0,
    environmentId: repo.id }), { code: 'ENVIRONMENT_DENIED' })
  await restart()
  assert.equal((await register('alias', alias)).id, first.environmentId)
  const reopened = await call('workspace-list')
  assert.equal(reopened.projects.length, 2)
  assert.equal(reopened.workspaces.length, 2)
  assert.deepEqual(reopened.projects.find(item => item.id === repo.id), edited)
  assert.deepEqual(reopened.workspaces.find(item => item.id === workspace.id), group)
  assert.deepEqual((await call('directory-options')).default, first)
})

test('a folderless workspace survives retries and restart while a new native Main requires a real default directory', async t => {
  const { native, plain, call, register, restart } = await fixture(t)
  const create = { commandId: 'research', expectedRevision: 0, name: 'Research', projectIds: [] }
  const workspace = await call('workspace-save', create)
  assert.deepEqual(workspace.projectIds, [])
  assert.deepEqual(await call('workspace-save', create), workspace)
  await assert.rejects(call('workspace-save', { ...create, name: 'Other' }), { code: 'IDENTITY_CONFLICT' })
  await restart()
  assert.deepEqual(await call('workspace-list'), { projects: [], workspaces: [workspace] })
  assert.deepEqual((await call('directory-options')).directories, [])
  const directory = await register('notes', plain)
  const project = await call('workspace-project-save', { commandId: 'manual', name: 'Sources',
    expectedRevision: 0, environmentIds: [directory.id] })
  assert.equal(project.kind, 'manual')
  assert.equal(project.root, null)
  const update = { workspaceId: workspace.id, commandId: 'link', expectedRevision: workspace.revision,
    name: 'References', projectIds: [project.id] }
  const linked = await call('workspace-save', update)
  assert.deepEqual(linked.projectIds, [project.id])
  await assert.rejects(call('workspace-save', { ...update, commandId: 'stale' }), { code: 'CONFIG_REVISION_CONFLICT' })
  assert.equal((await call('directory-options')).default, null)
  const conversations = await call('main-conversations')
  await assert.rejects(call('main-conversation-create'), { code: 'MAIN_SESSION_UNAVAILABLE', message: /authorized work directory/u })
  assert.deepEqual(await call('main-conversations'), conversations)
  await call('directory-default-save', { commandId: 'default', environmentId: directory.id, expectedRevision: 0 })
  const { binding } = await call('main-conversation-create')
  assert.equal((await native.sessionPersistence.stat(SessionId(binding.mainSessionId))).header.cwd, plain)
})

test('workspace commands accept only local settings and registered links in this Instance', async t => {
  const { repository, call } = await fixture(t)
  const command = { commandId: 'manual', expectedRevision: 0, name: 'Project', environmentIds: [] }
  await assert.rejects(call('workspace-list', { instanceId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  const reader = { id: 'reader', grants: [{ instanceId: 'personal', capabilities: ['read'] }] }
  await assert.rejects(call('workspace-list', {}, reader), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(call('workspace-project-save', command, reader), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(call('workspace-project-save', { ...command, path: repository }), { code: 'INVALID_INPUT' })
  await assert.rejects(call('workspace-project-save', { ...command, environmentIds: [repository] }), { code: 'ENVIRONMENT_DENIED' })
  await assert.rejects(call('workspace-project-save', { ...command, environmentIds: ['unregistered'] }), { code: 'ENVIRONMENT_DENIED' })
  await assert.rejects(call('workspace-save', { commandId: 'invalid', name: 'Team', expectedRevision: 0,
    projectIds: ['project-missing'] }), { code: 'INVALID_INPUT' })
  assert.deepEqual(await call('workspace-list'), { projects: [], workspaces: [] })
})

test('reorganizing a nested Git checkout keeps existing work and its Main in the selected directory', { timeout: 30_000 }, async t => {
  function* respond(options) {
    if (options.model === 'router') { yield* routerResponse(options); return }
    if (options.model === 'main' && !completedToolCount(options) && !lastUserText(options).startsWith('[Work update]')) {
      yield* toolResponse('delegate_work', { goal: 'Check the selected folder.', constraints: 'Stay in the selected folder.',
        acceptanceCriteria: 'Report the result.' })
    } else if (options.model === 'worker' && !completedToolCount(options)) {
      yield* toolResponse('report_ready', { result: 'Checked the folder.', evidence: 'The selected folder is available.' })
    } else yield* textResponse('Recorded.')
  }
  const { selected, plain, open, call, register, native } = await fixture(t, { initial: true, respond })
  const nested = join(selected, 'module')
  const src = join(nested, 'src')
  await mkdir(src, { recursive: true })
  await writeFile(join(nested, '.git'), 'gitdir: ../metadata\n')
  const directory = await register('nested', src)
  const other = await register('other', plain)
  const binding = await open()
  await call('send', { commandId: 'check', environmentId: directory.id, text: 'Check the selected folder.' })
  const deadline = Date.now() + 10_000
  let original
  do {
    original = (await call('history')).works.find(work => work.control?.assignment)
    if (!original) await delay(25)
  } while (!original && Date.now() < deadline)
  assert.equal(original?.control.assignment.environment.id, directory.id)
  const registry = await call('workspace-list')
  const project = registry.projects.find(entry => entry.root === nested)
  assert.equal(project.kind, 'repository')
  await call('workspace-project-save', { commandId: 'adjust', name: 'New grouping', projectId: project.id,
    expectedRevision: project.revision, environmentIds: [other.id] })
  const after = (await call('history')).works.find(work => work.brief.workItemId === original.brief.workItemId)
  assert.equal(after.receipt.ticketId, original.receipt.ticketId)
  assert.equal(after.control.assignment.id, original.control.assignment.id)
  assert.equal(after.control.assignment.environment.id, directory.id)
  assert.equal((await open()).mainSessionId, binding.mainSessionId)
  assert.equal((await native.sessionPersistence.stat(SessionId(binding.mainSessionId))).header.cwd, selected)
})
