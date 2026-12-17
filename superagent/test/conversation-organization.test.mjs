import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createProductHost } from '../dist/index.js'
import { organizeIn } from '../dist/conversation-organization.js'
import { conversationObligations } from '../dist/conversation-obligations.js'
import { mainPrefix, messageKey } from '../dist/main-conversation.js'
import { CoreError } from '../dist/model.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

const instanceId = 'personal'
const identity = ({ mainId, conversationId }) => ({ mainId, conversationId })
const position = (item, groupId, anchor, side) => ({ action: 'position', ...identity(item), groupId,
  anchorId: anchor.mainId, anchorConversationId: anchor.conversationId, side })
const ids = page => page.items.map(item => item.mainId)
async function fixture(t, respond = function* () { yield* textResponse('Recorded.') }) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'conversation-organization-'))
  const workspaceRoot = join(root, 'project')
  await mkdir(workspaceRoot)
  await mkdir(join(root, 'state'))
  const native = await nativeContext(join(root, 'sessions'), respond)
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

test('archive and trash survive Host restart and native discovery, including the last and default Main', async t => {
  const { main, call, create, group, list, organize, restart, send } = await fixture(t)
  const other = await create()
  await send(main, 'Original text')
  await send(other, 'Original text')
  const history = await call('history', { conversationId: 'main' })
  const { groupId } = await group({ action: 'create', name: 'Notes' })
  for (const item of [main, other]) await organize({ action: 'move', groupId, ...identity(item) })
  await organize({ action: 'pin', ...identity(main) })
  await organize({ action: 'archive', ...identity(main) })
  assert.deepEqual(ids(await list()), [other.mainId])
  assert.equal((await list()).organization.groups[0].count, 1)
  await organize({ action: 'trash', ...identity(other) })
  await restart()
  assert.deepEqual(ids(await call('main-sessions')), [])
  assert.deepEqual(ids(await list()), [])
  assert.deepEqual((await list()).organization.collections, { archived: 1, trash: 1 })
  assert.deepEqual(ids(await list({ collection: 'archived' })), [main.mainId])
  assert.deepEqual(ids(await list({ collection: 'trash' })), [other.mainId])
  await assert.rejects(list({ collection: 'all' }), { code: 'INVALID_INPUT' })
  await assert.rejects(organize({ action: 'move', groupId: 'ungrouped', ...identity(main) }), { code: 'NOT_FOUND' })
  await organize({ action: 'restore', ...identity(main) })
  const [placement] = (await list()).organization.placements
  assert.equal(placement.groupId, groupId)
  assert.equal(placement.pinned, true)
  await group({ action: 'delete', groupId, count: 1 })
  await organize({ action: 'restore', ...identity(other) })
  await restart()
  assert.deepEqual(ids(await list()), [main.mainId, other.mainId])
  assert.ok((await list()).organization.placements.every(entry => entry.groupId === 'ungrouped'))
  assert.deepEqual((await call('history', { conversationId: 'main' })).messages, history.messages)
  assert.deepEqual(ids(await list({ collection: 'trash' })), [])
})

test('a turn accepted after the list read blocks the move, including an input queued behind it', async t => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { main, create, call, list, scope, send } = await fixture(t, async function* () {
    started.resolve()
    await gate.promise
    yield* textResponse('Saved.')
  })
  const other = await create()
  const request = { action: 'trash', ...identity(main), scope, commandId: 'after-check', expectedRevision: 0 }
  const first = send(main, 'Before move')
  try {
    await started.promise
    const second = await send(main, 'Second', { waitFor: 'accepted' })
    assert.ok(second.commandId)
    const blocked = await call('conversation-organize', request)
    assert.equal(blocked.status, 'blocked')
    assert.deepEqual(blocked.reasons.map(entry => entry.kind).sort(), ['input', 'turn'])
    const current = await list()
    assert.equal(current.organization.revision, 0)
    assert.deepEqual(new Set(ids(current)), new Set([main.mainId, other.mainId]))
  } finally { gate.resolve(); await first }
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await call('conversation-organize', request)
    if (result.status === 'saved') {
      assert.deepEqual(await call('conversation-organize', request), result)
      assert.deepEqual(ids(await list()), [other.mainId])
      return
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail('Queued input did not finish')
})

test('a turn accepted on an archived Main surfaces its identity until the conversation is restored', async t => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { main, list, organize, send } = await fixture(t, async function* () {
    started.resolve()
    await gate.promise
    yield* textResponse('Finished.')
  })
  await organize({ action: 'archive', ...identity(main) })
  assert.deepEqual((await list()).organization.attention, [])
  const turn = send(main, 'Follow up from another client')
  try {
    await started.promise
    const page = await list()
    assert.deepEqual(ids(page), [])
    const [notice] = page.organization.attention
    assert.deepEqual(identity(notice), identity(main))
    assert.equal(notice.collection, 'archived')
    assert.ok(notice.reasons.some(reason => reason.kind === 'turn'))
    await organize({ action: 'restore', ...identity(notice) })
    const active = await list()
    assert.deepEqual(ids(active), [main.mainId])
    assert.deepEqual(active.organization.attention, [])
  } finally { gate.resolve(); await turn }
})

test('a hidden conversation reports new obligations without returning unrelated work or old delivery targets', async () => {
  const mainId = 'owner'
  const conversationId = 'session:one'
  const item = { mainId, conversationId }
  const active = { key: 'queued', userSequence: 1, status: 'queued' }
  const key = JSON.stringify(['main-active-command', messageKey(1), active.key])
  const records = {
    'main-active-command': { [key]: active, [mainPrefix(conversationId) + key]: active },
    'work-brief': { brief: { instanceId, id: 'brief', mainId, goal: 'My task' },
      other: { instanceId, id: 'other', mainId: 'other', goal: 'Private' } },
    'work-split': { brief: { workBriefId: 'brief', itemIds: ['child'] } },
    'work-item': { child: { id: 'child', workBriefId: 'brief', goal: 'My task' } },
    'work-receipt': { child: { status: 'accepted', ticketId: 'ticket', workItemId: 'child', workBriefId: 'brief' } },
    'work-item-ticket': { child: { ticketId: 'ticket', workItemId: 'child', workBriefId: 'brief' } },
    'work-ticket': { ticket: { ticketId: 'ticket', workItemId: 'child', workBriefId: 'brief' } },
    ticket: { ticket: { id: 'ticket', instanceId, state: 'open', directionVersion: 2, constraint: { kind: 'waiting-human' } } },
    'main-source-handoff': { handoff: { id: 'handoff', mainId, instanceId, state: 'pending' } },
  }
  const tx = { instanceId, async get(kind, id) { return records[kind]?.[id] },
    async scan(kind, { after = '' }) {
      const all = Object.entries(records[kind] ?? {}).filter(([id]) => id > after).sort(([a], [b]) => a < b ? -1 : 1)
      const items = all.slice(0, 1).map(([id, value]) => ({ id, value }))
      return { items, cursor: all.length > 1 ? items[0].id : undefined }
    } }
  const old = { instanceId, ticketId: 'ticket', directionVersion: 1, state: 'pending' }
  const delivery = { ...old, directionVersion: 2, reportId: 'ready', purpose: 'result' }
  const reasons = async () => (await conversationObligations(tx, [item], { list: async () => [old, delivery] }, async () => undefined)).get(mainId)
  assert.deepEqual((await reasons()).map(reason => reason.kind), ['input', 'question', 'delivery', 'source'])
  records['main-active-command'] = { [key]: active }
  records['main-source-handoff'].handoff.state = 'discarded'
  delete records.ticket.ticket.constraint
  delivery.state = 'unknown'
  assert.deepEqual((await reasons()).map(reason => reason.kind), ['work', 'external'])
  records.intent = { ticket: { state: 'ready', reason: 'ready-report' } }
  delivery.state = 'sent'
  assert.deepEqual(await reasons(), [])
})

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
