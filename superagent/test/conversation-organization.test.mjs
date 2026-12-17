import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createProductHost } from '../dist/index.js'
import { organizeIn } from '../dist/conversation-organization.js'
import { CoreError } from '../dist/model.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

const instanceId = 'personal'
const identity = ({ mainId, conversationId }) => ({ mainId, conversationId })
const position = (item, groupId, anchor, side) => ({ action: 'position', ...identity(item), groupId,
  anchorId: anchor.mainId, anchorConversationId: anchor.conversationId, side })
const ids = page => page.items.map(item => item.mainId)
async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'conversation-organization-'))
  const workspaceRoot = join(root, 'project')
  await mkdir(workspaceRoot)
  await mkdir(join(root, 'state'))
  const native = await nativeContext(join(root, 'sessions'), function* () { yield* textResponse('Recorded.') })
  const config = { databasePath: join(root, 'state', 'navigation.sqlite'), workspaceRoot, instanceId,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } }
  let host
  t.after(async () => {
    await host?.close()
    await native.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const restart = async (actorId = 'alice') => {
    await host?.close()
    host = await createProductHost(native, { ...config, actorId })
    return host.dispatch('open')
  }
  const main = await restart()
  const call = (endpoint, payload) => host.dispatch(endpoint, { instanceId, ...payload })
  const list = options => call('main-conversations', options)
  const { scope } = await list()
  let revision = 0
  const write = async (endpoint, payload) => {
    const saved = await call(endpoint, { scope, commandId: randomUUID(), expectedRevision: revision, ...payload })
    assert.equal(saved.status, 'saved')
    revision = saved.savedRevision
    return saved
  }
  const group = payload => write('conversation-group', payload)
  const organize = payload => write('conversation-organize', payload)
  const send = (item, text, options) => call('send', { conversationId: item.conversationId, commandId: randomUUID(), text, ...options })
  return { main, call, list, scope, group, organize, restart, send, create: () => call('main-conversation-create') }
}

test('group ownership, independent pins, collapse, delete count and order survive restart and activity', async t => {
  const { main, call, create, group, list, organize, restart, send, scope } = await fixture(t)
  const two = await create()
  const three = await create()
  const initial = await list()
  assert.equal(initial.organization.view, 'grouped')
  assert.equal(initial.organization.groups[0].count, 3)
  const { groupId: first } = await group({ action: 'create', name: 'First' })
  const { groupId: second } = await group({ action: 'create', name: 'Second' })
  await group({ action: 'rename', groupId: second, name: 'Release' })
  await group({ action: 'reorder', groupId: second, anchorId: first, side: 'before' })
  for (const item of [main, two]) await organize({ action: 'move', groupId: second, ...identity(item) })
  await send(main, 'Newest main')
  assert.deepEqual(ids(await list()), [main.mainId, two.mainId, three.mainId])
  await organize(position(two, second, main, 'before'))
  await send(main, 'Keep manual order')
  await organize(position(three, second, main, 'after'))
  assert.deepEqual(ids(await list()), [two.mainId, main.mainId, three.mainId])
  for (const item of [two, three]) await organize({ action: 'pin', ...identity(item) })
  await organize(position(three, 'pinned', two, 'before'))
  await group({ action: 'collapse', groupId: second, collapsed: true })
  const page = await list({ limit: 1 })
  assert.deepEqual(ids(page), [three.mainId])
  assert.deepEqual(ids(await list({ after: page.cursor })), [two.mainId, main.mainId])
  assert.deepEqual(page.organization.groups[0], { id: second, name: 'Release', collapsed: true, manual: true, count: 3, visibleCount: 1 })
  const before = await list()
  await restart()
  assert.deepEqual(await list(), before)
  await organize({ action: 'unpin', ...identity(two) })
  assert.deepEqual(ids(await list()), [three.mainId, two.mainId, main.mainId])
  await group({ action: 'automatic', groupId: second })
  assert.deepEqual(ids(await list()), [three.mainId, main.mainId, two.mainId])
  const remove = { action: 'delete', groupId: second, count: 3 }
  await assert.rejects(call('conversation-group', { ...remove, scope, count: 2, commandId: 'wrong-count',
    expectedRevision: (await list()).organization.revision }), { code: 'NOT_FOUND' })
  const history = await call('history', { conversationId: main.conversationId })
  await group(remove)
  await restart()
  const after = await list()
  assert.deepEqual(after.organization.groups.map(item => item.id), [first, 'ungrouped'])
  assert.equal(after.organization.groups[1].count, 3)
  assert.ok(after.organization.placements.every(item => item.groupId === 'ungrouped'))
  assert.deepEqual(ids(after), [three.mainId, main.mainId, two.mainId])
  await organize({ action: 'unpin', ...identity(three) })
  assert.equal((await list()).organization.groups[1].visibleCount, 3)
  const recovered = await call('history', { conversationId: main.conversationId })
  assert.deepEqual(recovered.messages, history.messages)
  assert.deepEqual(recovered.works, history.works)
  assert.equal(recovered.mainId, history.mainId)
})

test('atomic competing moves, stable command receipts and scoped pagination protect the newest order', async t => {
  const { main, call, list, create, scope, restart, send } = await fixture(t)
  const second = await create()
  const third = await create()
  const cursor = (await list({ limit: 1 })).cursor
  const submit = payload => call('conversation-organize', payload)
  const requests = [main, second].map(item => ({ scope, commandId: randomUUID(), expectedRevision: 0,
    ...position(item, 'ungrouped', third, 'before') }))
  const results = await Promise.all(requests.map(submit))
  assert.deepEqual(results.map(result => result.status).sort(), ['conflict', 'saved'])
  const winner = results.findIndex(result => result.status === 'saved')
  const intent = requests[1 - winner]
  assert.equal(results[1 - winner].revision, 1)
  await assert.rejects(list({ after: cursor }), { code: 'INVALID_INPUT' })
  const retry = { ...intent, expectedRevision: 1, commandId: 'confirmed' }
  assert.equal((await submit(retry)).savedRevision, 2)
  const order = ids(await list())
  assert.equal(order.indexOf(intent.mainId) + 1, order.indexOf(third.mainId))
  await send(third, 'Newest activity')
  const added = await create()
  await restart()
  assert.deepEqual(ids(await list()), [...order, added.mainId])
  assert.deepEqual(await submit(requests[winner]), results[winner])
  await assert.rejects(submit({ ...retry, side: 'after' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(submit({ ...retry, commandId: 'fake', mainId: third.mainId }), { code: 'NOT_FOUND' })
  await assert.rejects(submit({ ...retry, commandId: 'fake', anchorConversationId: main.conversationId }), { code: 'NOT_FOUND' })
  await assert.rejects(submit({ ...retry, actorId: 'other' }), { code: 'INVALID_INPUT' })
  await assert.rejects(submit({ ...retry, instanceId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await restart('bob')
  assert.equal((await list()).organization.revision, 0)
  await assert.rejects(submit(retry), { code: 'SOURCE_NOT_AUTHORIZED' })
})

test('personal read markers guard the observed reply and stay independent of navigation and project selection', async t => {
  const { main, call, list, scope, restart, send, organize } = await fixture(t)
  const { workspaces, projects } = await call('workspace-list')
  const project = projects[0]
  await send(main, 'First', { workspaceId: workspaces[0].id, projectId: project.id, environmentId: project.environmentIds[0] })
  const placement = async () => (await list()).organization.placements[0]
  const row = await placement()
  assert.equal(row.projectId, project.id)
  assert.equal(row.projectName, project.name)
  assert.equal(row.unread, true)
  const read = { ...identity(main), scope, action: 'read', through: row.through, expectedRevision: 0, commandId: 'read' }
  const mark = payload => call('conversation-reading', payload)
  const saved = await mark(read)
  assert.equal(saved.status, 'saved')
  assert.equal((await placement()).unread, false)
  for (const view of ['project', 'recent', 'flat', 'grouped']) {
    await organize({ action: 'view', view })
    assert.equal((await list()).organization.view, view)
  }
  await restart()
  assert.equal((await placement()).unread, false)
  await send(main, 'Next')
  assert.deepEqual(await mark(read), saved)
  assert.equal((await placement()).unread, true)
  assert.equal((await mark({ ...read, expectedRevision: 1, commandId: 'stale' })).status, 'conflict')
  const current = { ...read, through: (await placement()).through, expectedRevision: 1, commandId: 'fresh' }
  await mark(current)
  await mark({ ...current, expectedRevision: 2, commandId: 'later', action: 'unread' })
  await call('history', { conversationId: main.conversationId })
  await restart()
  assert.equal((await placement()).unread, true)
  assert.equal((await placement()).readingRevision, 3)
  assert.equal((await list()).organization.revision, 4)
  await assert.rejects(mark({ ...current, action: 'pin' }), { code: 'INVALID_INPUT' })
  await assert.rejects(mark({ ...current, through: -1 }), { code: 'INVALID_INPUT' })
})

test('group deletion accounts for members hidden by a revoked directory', async () => {
  const scope = 'personal-navigation'
  const layout = { revision: 0, view: 'grouped', pinned: [], groups: [
    { id: 'restricted', name: 'Restricted', members: ['visible-main', 'hidden-main'], manual: true, collapsed: false },
    { id: 'ungrouped', name: '', members: [], manual: true, collapsed: false },
  ] }
  const records = new Map()
  const tx = {
    instanceId: 'personal',
    async get(kind, id) { return kind === 'conversation-organization' && id === scope ? layout : records.get(`${kind}:${id}`) },
    async replace(kind, id, value) { records.set(`${kind}:${id}`, value) },
    async insert(kind, id, value) { records.set(`${kind}:${id}`, value) },
    async scan(kind, { after } = {}) {
      assert.equal(kind, 'main-conversation')
      assert.equal(after, undefined)
      return { items: [
        { id: 'visible-conversation', value: { mainId: 'visible-main' } },
        { id: 'hidden-conversation', value: { mainId: 'hidden-main' } },
      ] }
    },
  }
  const result = await organizeIn(tx, scope, 'conversation-group', { instanceId, scope, commandId: 'delete-restricted',
    expectedRevision: 0, action: 'delete', groupId: 'restricted', count: 1 }, async conversationId => {
    if (conversationId === 'hidden-conversation') throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Directory access changed.')
    return { mainId: 'visible-main' }
  })
  assert.equal(result.status, 'saved')
  assert.deepEqual(layout.groups.map(group => group.id), ['ungrouped'])
  assert.deepEqual(layout.groups[0].members, ['visible-main', 'hidden-main'])
})