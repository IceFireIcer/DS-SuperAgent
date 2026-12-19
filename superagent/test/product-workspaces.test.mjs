import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createProductHost } from '../dist/index.js'
import { ImMainRelay } from '../dist/im-main-relay.js'
import { ProductWorkspaces } from '../dist/product-workspaces.js'
import { SqliteStorage } from '../dist/storage.js'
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

test('the Host persists source-only spaces, preserves omitted fields and rejects unregistered sources and defaults', async t => {
  const { call, restart } = await fixture(t)
  const manual = { kind: 'knowledge', name: 'Handbook', reference: 'https://docs.example.org/team' }
  const create = { commandId: 'space', name: 'Reference', expectedRevision: 0, projectIds: [], sources: [manual] }
  const workspace = await call('workspace-save', create)
  assert.equal(workspace.sources[0].reference, manual.reference)
  await restart()
  assert.deepEqual((await call('workspace-list')).workspaces, [workspace])
  const renamed = await call('workspace-save', { workspaceId: workspace.id, name: 'Research',
    commandId: 'rename', expectedRevision: workspace.revision, projectIds: [] })
  assert.deepEqual(renamed.sources, workspace.sources)
  const revise = { workspaceId: workspace.id, commandId: 'revise', expectedRevision: renamed.revision,
    name: renamed.name, projectIds: [] }
  await assert.rejects(call('workspace-save', { ...revise, defaultProjectId: 'project-foreign' }), { code: 'INVALID_INPUT' })
  await assert.rejects(call('workspace-save', { ...revise, sources: ['unregistered'] }), { code: 'SOURCE_NOT_AUTHORIZED' })
  for (const sources of [[manual, manual], [{ ...manual, reference: 'https://docs.example.org/?private=true' }],
    [{ ...manual, credentialReference: 'untrusted' }], [{ kind: 'github', sourceInstanceId: 'github:other/repo' }]]) {
    await assert.rejects(call('workspace-save', { ...revise, sources }), { code: 'INVALID_INPUT' })
  }
  const changed = await call('workspace-save', { ...revise, sources: [{ ...manual, name: 'Guide' }] })
  assert.equal(changed.sources[0].id, workspace.sources[0].id)
  const removed = await call('workspace-save', { ...revise, commandId: 'remove', expectedRevision: changed.revision, sources: [] })
  assert.deepEqual(removed.sources ?? [], [])
  assert.deepEqual((await call('directory-options')).directories, [])
})

test('paired targets and authorized threads keep stable identities across restart, unlinking and revocation', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'workspace-links-'))
  const database = join(root, 'state.sqlite')
  let storage = await SqliteStorage.open(database)
  t.after(async () => {
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  const instanceId = 'personal'
  const transaction = operation => storage.transaction(instanceId, operation)
  const remote = { kind: 'remote', deviceId: 'device', deviceIncarnation: 'first', online: false,
    config: { instanceId, id: 'server', root: '/work/release', allowedActorIds: ['alice'], permissions: ['read', 'write'] } }
  const pairing = { label: 'Build host', pairedAt: 10, state: { ...remote.config, deviceId: remote.deviceId,
    deviceIncarnation: remote.deviceIncarnation, endpoint: 'private-transport' } }
  await transaction(tx => tx.insert('product-remote-environment', remote.config.id, pairing))
  const bindings = [{ kind: 'github', sourceInstanceId: 'github:owner/team' },
    { kind: 'feishu', sourceInstanceId: 'feishu:tenant:team:app:app', allowedThreadIds: ['feishu:tenant:team'] }]
  let paired = true
  const relay = () => new ImMainRelay(storage, instanceId, 'alice', async () => {}, { isPaired: () => paired })
  const message = { platform: 'slack', accountId: 'account', pairId: 'pair', conversationId: 'discussion',
    senderId: 'sender', messageId: 'one', text: 'Private message' }
  const im = relay()
  await im.receive(message)
  await im.receive({ ...message, messageId: 'two' })
  const registry = () => new ProductWorkspaces(storage, instanceId, { environments: [remote], sources: () => bindings, im: relay() })
  let service = registry()
  const call = (endpoint, payload = {}) => service.dispatch(endpoint, { instanceId, ...payload })
  const options = await call('workspace-list')
  assert.equal(options.targets[0].status, 'offline')
  assert.deepEqual(options.sourceOptions.map(source => source.kind), ['github', 'feishu', 'im'])
  assert.doesNotMatch(JSON.stringify(options), /private-transport|senderId|accountId|Private message/u)
  const [github, feishu, thread] = options.sourceOptions
  const create = { commandId: 'server', expectedRevision: 0, name: 'Build', environmentIds: [remote.config.id],
    sources: [thread.id, github.id] }
  const project = await call('workspace-project-save', create)
  const workspace = await call('workspace-save', { commandId: 'team', expectedRevision: 0, name: 'Team',
    projectIds: [project.id], defaultProjectId: project.id, sources: [github.id, feishu.id] })
  await storage.close()
  storage = await SqliteStorage.open(database)
  service = registry()
  const reopened = await call('workspace-list')
  assert.deepEqual(reopened.projects, [project])
  assert.deepEqual(reopened.workspaces, [workspace])
  assert.deepEqual(reopened.sourceOptions, options.sourceOptions)
  const selection = { workspaceId: workspace.id, environmentId: remote.config.id }
  const resolve = (extra = {}) => transaction(tx => service.resolveIn(tx, { ...selection, ...extra }))
  const snapshot = await resolve()
  const check = () => transaction(tx => service.assertCurrentIn(tx, snapshot))
  const direct = pairedAt => transaction(tx => service.assertPairingIn(tx, remote.config.id, pairedAt))
  await direct(10)
  await assert.rejects(storage.transaction('other', tx => service.assertPairingIn(tx, remote.config.id, 10)), { code: 'SOURCE_NOT_AUTHORIZED' })
  assert.equal(snapshot.target, 'remote-only')
  assert.equal(snapshot.directory, remote.config.root)
  assert.equal(snapshot.environment.deviceIncarnation, 'first')
  assert.deepEqual(snapshot.sources, [github, feishu, thread])
  await assert.rejects(resolve({ target: 'local-only' }), { code: 'ENVIRONMENT_DENIED' })
  await assert.rejects(storage.transaction('other', tx => service.assertCurrentIn(tx, snapshot)), { code: 'SOURCE_NOT_AUTHORIZED' })
  await check()

  paired = false
  bindings.pop()
  const detached = await call('workspace-list')
  assert.deepEqual(detached.sourceOptions, [github])
  assert.equal(detached.projects[0].sources[0].unavailable, true)
  assert.equal(detached.workspaces[0].sources[1].unavailable, true)
  await assert.rejects(call('workspace-project-save', { ...create, commandId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  remote.config.permissions = ['read']
  assert.equal((await call('workspace-list')).targets[0].status, 'authorization-required')
  await assert.rejects(resolve(), { code: 'ENVIRONMENT_DENIED' })
  await assert.rejects(check(), { code: 'ENVIRONMENT_DENIED' })
  remote.config.permissions = ['read', 'write']
  await transaction(tx => tx.remove('product-remote-environment', remote.config.id))
  await assert.rejects(direct(10), { code: 'ENVIRONMENT_DENIED' })
  assert.equal((await call('workspace-list')).targets[0].status, 'unavailable')
  await assert.rejects(check(), { code: 'ENVIRONMENT_DENIED' })
  await transaction(tx => tx.insert('product-remote-environment', remote.config.id, { ...pairing, pairedAt: 20 }))
  await assert.rejects(direct(10), { code: 'ENVIRONMENT_CHANGED' })
  await direct(20)
  const renamed = await call('workspace-project-save', { ...create, projectId: project.id, commandId: 'rename',
    expectedRevision: project.revision, name: 'Renamed', sources: [] })
  assert.deepEqual(renamed.remoteLinks, project.remoteLinks)
  await assert.rejects(resolve(), { code: 'ENVIRONMENT_CHANGED' })
  await assert.rejects(check(), { code: 'ENVIRONMENT_CHANGED' })
  const unlinked = await call('workspace-project-save', { projectId: project.id, commandId: 'unlink',
    expectedRevision: renamed.revision, name: renamed.name, environmentIds: [] })
  assert.equal(unlinked.remoteLinks, undefined)
  await assert.rejects(resolve(), { code: 'ENVIRONMENT_DENIED' })
  await call('workspace-project-save', { ...create, projectId: project.id, commandId: 'relink',
    expectedRevision: unlinked.revision, sources: [] })
  const current = await resolve()
  assert.equal(current.pairedAt, 20)
  assert.deepEqual(current.sources, [github, { ...feishu, unavailable: true }])
  await assert.rejects(check(), { code: 'ENVIRONMENT_CHANGED' })
  const empty = await call('workspace-save', { workspaceId: workspace.id, commandId: 'detach', expectedRevision: workspace.revision,
    name: 'Research', projectIds: [] })
  assert.equal(empty.defaultProjectId, undefined)
  await assert.rejects(resolve({ projectId: project.id }), { code: 'ENVIRONMENT_DENIED' })
  await transaction(tx => service.assertCurrentIn(tx, current))
  remote.revoked = true
  await assert.rejects(transaction(tx => service.assertCurrentIn(tx, current)), { code: 'ENVIRONMENT_DENIED' })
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
  const registry = await call('workspace-list')
  const project = registry.projects.find(entry => entry.root === nested)
  const second = registry.projects.find(entry => entry.root === plain)
  assert.equal(project.kind, 'repository')
  const team = await call('workspace-save', { commandId: 'team', name: 'Release', expectedRevision: 0,
    projectIds: [project.id, second.id], defaultProjectId: project.id,
    sources: [{ kind: 'knowledge', name: 'Releases', reference: 'release-guide' }] })
  const input = { commandId: 'check', workspaceId: team.id, environmentId: directory.id,
    target: 'local-only', text: 'Check the selected folder.' }
  await assert.rejects(call('send', { ...input, commandId: 'wrong-project', projectId: second.id }), { code: 'ENVIRONMENT_DENIED' })
  await call('send', input)
  const deadline = Date.now() + 10_000
  let original
  do {
    original = (await call('history')).works.find(work => work.control?.assignment)
    if (!original) await delay(25)
  } while (!original && Date.now() < deadline)
  assert.equal(original?.control.assignment.environment.id, directory.id)
  assert.equal(original.brief.workspace.projectId, project.id)
  assert.equal(original.brief.workspace.directory, src)
  assert.deepEqual(original.brief.workspace.sources, team.sources)
  const switched = await call('workspace-save', { commandId: 'switch', name: 'Next', expectedRevision: team.revision,
    workspaceId: team.id, projectIds: [second.id], defaultProjectId: second.id, sources: [] })
  assert.equal(switched.defaultProjectId, second.id)
  await assert.rejects(call('send', { ...input, commandId: 'stale-default' }), { code: 'ENVIRONMENT_DENIED' })
  await assert.rejects(call('send', { ...input, commandId: 'detached', projectId: project.id }), { code: 'ENVIRONMENT_DENIED' })
  await call('workspace-project-save', { commandId: 'adjust', name: 'New grouping', projectId: project.id,
    expectedRevision: project.revision, environmentIds: [other.id] })
  const after = (await call('history')).works.find(work => work.brief.workItemId === original.brief.workItemId)
  assert.equal(after.receipt.ticketId, original.receipt.ticketId)
  assert.equal(after.control.assignment.id, original.control.assignment.id)
  assert.equal(after.control.assignment.environment.id, directory.id)
  assert.deepEqual(after.brief.workspace, original.brief.workspace)
  assert.equal((await open()).mainSessionId, binding.mainSessionId)
  assert.equal((await native.sessionPersistence.stat(SessionId(binding.mainSessionId))).header.cwd, selected)
})
