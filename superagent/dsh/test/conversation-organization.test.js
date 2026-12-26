import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'
import { conversationSections, withPlacements } from '../src/client/conversation-organization.js'

const scope = 'my-navigation'
const row = (id, title) => ({ conversationId: id, mainId: `main-${id}`, title, titleSource: 'manual', revision: 1 })
const group = (id, name, count) => ({ id, name, count, visibleCount: count, manual: false, collapsed: false })
function list() {
  const items = [row('main', 'Release notes'), row('second', 'Spec'), row('third', 'Plans')]
  const placements = items.map(({ mainId }, index) => ({ mainId, groupId: index ? 'ungrouped' : 'alpha',
    pinned: false, through: 4, unread: index === 1, readingRevision: 2 }))
  return { scope, items, organization: { revision: 5, view: 'grouped', placements,
    groups: [group('alpha', 'Alpha', 1), group('beta', 'Beta', 0), group('ungrouped', '', 2)] } }
}
const nav = ui => ui.document.querySelector('.bt-conversation-nav')
const key = (ui, id) => nav(ui).querySelector(`[data-nav-key="${id}"]`)
const findNavButton = (ui, text) => [...nav(ui).querySelectorAll('button')].find(button =>
  (button.getAttribute('aria-label') ?? button.textContent) === text)
const menu = ui => ui.document.querySelector('.bt-conversation-menu:not([inert])')
const open = (ui, id) => ui.key(key(ui, id), 'ContextMenu')
const act = (ui, text) => ui.click(ui.findButton(text, menu(ui)))
const focused = (ui, node) => assert.ok(node && ui.document.activeElement === node, `Expected focus on ${node?.textContent}`)
const mount = (t, data, responses, options) => mountProduct(t, { ...options, responses: {
  'main-conversations': () => data, ...responses,
} })

test('one menu for keyboard, pointer and More moves the intended row and restores focus in the new group', async t => {
  const data = list()
  const writes = []
  const ui = await mount(t, data, { 'conversation-organize': command => {
    writes.push(command)
    data.organization.placements[1].groupId = command.groupId
    data.organization.groups[1].visibleCount++
    data.organization.groups[2].visibleCount--
    return { status: 'saved', savedRevision: ++data.organization.revision }
  } })
  const trigger = key(ui, 'main-second')
  const more = findNavButton(ui, 'More actions for Spec')
  const expected = ['Rename', 'Pin', 'Move to group', 'Mark as read', 'Move down',
    'Branch from last complete turn', 'Export as Markdown', 'Export as JSON', 'Copy conversation ID', 'Archive', 'Move to Trash']
  for (const show of [() => ui.click(more), () => ui.act(async () => trigger.dispatchEvent(
    new ui.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 15, clientY: 125 }))),
  () => ui.act(async () => trigger.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })))]) {
    await show()
    assert.deepEqual([...menu(ui).querySelectorAll('button')].map(button => button.textContent), expected)
    await ui.key(ui.document.activeElement, 'Escape')
  }
  await open(ui, 'main-second')
  await act(ui, 'Move to group')
  await act(ui, 'Beta')
  assert.deepEqual(writes, [{ instanceId: 'fixture', scope, expectedRevision: 5, commandId: writes[0]?.commandId,
    conversationId: 'second', mainId: 'main-second', action: 'move', groupId: 'beta' }])
  focused(ui, key(ui, 'main-second'))
  assert.ok(key(ui, 'beta').closest('.bt-conversation-section').contains(key(ui, 'main-second')))
  assert.equal(key(ui, 'main-main').getAttribute('aria-current'), 'page')
})

test('archiving the selected Main selects its neighbor, supports undo and restores the last row from Trash', async t => {
  const data = list()
  data.items = data.items.slice(0, 2)
  const collections = { archived: [], trash: [] }
  const changes = []
  const ui = await mount(t, data, {
    'main-conversations': ({ collection }) => ({ ...data, items: collection ? collections[collection] : data.items }),
    'conversation-organize': ({ action, mainId }) => {
      changes.push(action)
      const source = action === 'restore' ? Object.values(collections).find(rows => rows.some(item => item.mainId === mainId)) : data.items
      const index = source.findIndex(item => item.mainId === mainId)
      assert.ok(index >= 0)
      const [item] = source.splice(index, 1)
      if (action === 'restore') data.items.push(item)
      else collections[action === 'archive' ? 'archived' : 'trash'].push(item)
      data.organization.collections = { archived: collections.archived.length, trash: collections.trash.length }
      return { status: 'saved', savedRevision: ++data.organization.revision }
    },
  })
  await open(ui, 'main-main')
  await act(ui, 'Archive')
  assert.equal(key(ui, 'main-main'), null)
  assert.equal(key(ui, 'main-second').getAttribute('aria-current'), 'page')
  await ui.click(findNavButton(ui, 'Undo'))
  assert.equal(key(ui, 'main-main').getAttribute('aria-current'), 'page')
  await open(ui, 'main-second')
  await act(ui, 'Archive')
  await open(ui, 'main-main')
  await act(ui, 'Move to Trash')
  const dialog = ui.document.querySelector('.bt-conversation-confirm')
  assert.match(dialog.textContent, /Release notes/u)
  assert.deepEqual(changes, ['archive', 'restore', 'archive'])
  await ui.click(ui.findButton('Move to Trash', dialog))
  assert.equal(ui.document.querySelector('.bt-empty-conversations')?.textContent, 'No active conversationsNew conversation')
  const trash = [...nav(ui).querySelectorAll('.bt-removed-section button')].find(node => node.textContent.includes('Trash'))
  await ui.click(trash)
  await ui.click(findNavButton(ui, 'Restore “Release notes”'))
  assert.equal(key(ui, 'main-main').getAttribute('aria-current'), 'page')
  assert.deepEqual(changes, ['archive', 'restore', 'archive', 'trash', 'restore'])
})

test('a blocked archive links to the intended conversation and work without showing an undo receipt', async t => {
  const ui = await mount(t, list(), { 'conversation-organize': () => ({ status: 'blocked',
    reasons: [{ kind: 'question', title: 'Release date', workItemId: 'review' }] }) })
  await open(ui, 'main-second')
  await act(ui, 'Archive')
  assert.equal(nav(ui).querySelector('.bt-archive-notice'), null)
  const link = nav(ui).querySelector('.bt-obligation-link')
  assert.match(link.textContent, /Release date/u)
  await ui.click(link)
  assert.equal(key(ui, 'main-second').getAttribute('aria-current'), 'page')
  assert.ok(ui.requests.some(item => item.endpoint === 'work-board' && item.payload.conversationId === 'second'))
})

test('a stale reorder refreshes the list and retains its anchor through review and a lost receipt', async t => {
  const data = list()
  const writes = []
  const ui = await mount(t, data, { 'conversation-organize': command => {
    writes.push(command)
    if (writes.length === 1) {
      data.organization.revision = 8
      data.organization.groups[0].name = 'Updated'
      return { status: 'conflict', revision: 8 }
    }
    if (writes.length === 2) throw new Error('Offline')
    data.items = [data.items[0], data.items[2], data.items[1]]
    return { status: 'saved', savedRevision: ++data.organization.revision }
  } })
  await open(ui, 'main-third')
  await act(ui, 'Move up')
  assert.match(key(ui, 'alpha').textContent, /Updated/u)
  assert.match(nav(ui).querySelector('[role=alert]').textContent, /Move up/u)
  assert.equal(writes.length, 1)
  focused(ui, findNavButton(ui, 'Review and apply'))
  await ui.click(findNavButton(ui, 'Review and apply'))
  assert.notEqual(writes[0].commandId, writes[1].commandId)
  assert.deepEqual(writes[1], { ...writes[0], expectedRevision: 8, commandId: writes[1].commandId })
  assert.equal(writes[1].anchorId, 'main-second')
  await ui.click(findNavButton(ui, 'Retry'))
  assert.deepEqual(writes[1], writes[2])
  assert.deepEqual([...nav(ui).querySelectorAll('.bt-conversation-row')].map(node => node.textContent), ['Release notes', 'Plans', 'Spec'])
  focused(ui, key(ui, 'main-third'))
})

test('group editor, collapse, keyboard order and confirmed deletion keep focus and full membership count', async t => {
  const data = list()
  const writes = []
  const ui = await mount(t, data, { 'conversation-group': command => {
    writes.push(command)
    const groups = data.organization.groups
    if (command.action === 'create') groups.splice(2, 0, group('new', command.name, 0))
    if (command.action === 'collapse') groups[0].collapsed = command.collapsed
    if (command.action === 'rename') groups[0].name = command.name
    if (command.action === 'reorder') groups.unshift(groups.splice(1, 1)[0])
    if (command.action === 'delete') {
      groups.splice(1, 1)
      data.organization.placements[0].groupId = 'ungrouped'
    }
    return { status: 'saved', savedRevision: ++data.organization.revision,
      ...(command.action === 'create' ? { groupId: 'new' } : {}) }
  } })
  const edit = async name => {
    const input = nav(ui).querySelector('input')
    focused(ui, input)
    await ui.fill(input, name)
    await ui.key(input, 'Enter')
  }
  await ui.click(key(ui, 'create'))
  await edit('New folder')
  focused(ui, key(ui, 'new'))
  await open(ui, 'alpha')
  await act(ui, 'Rename conversation group')
  await edit('Archive notes')
  focused(ui, key(ui, 'alpha'))
  await ui.click(key(ui, 'alpha'))
  assert.equal(key(ui, 'main-main'), null)
  await ui.click(key(ui, 'alpha'))
  assert.ok(key(ui, 'main-main'))
  data.organization.groups[0].count = 12
  await open(ui, 'alpha')
  await act(ui, 'Move down')
  focused(ui, key(ui, 'alpha'))
  await open(ui, 'alpha')
  await act(ui, 'Delete conversation group')
  const dialog = () => ui.document.querySelector('dialog')
  assert.match(dialog().textContent, /12 conversations will move to Ungrouped/u)
  focused(ui, ui.findButton('Cancel', dialog()))
  await ui.key(ui.document.activeElement, 'Escape')
  assert.equal(writes.length, 5)
  focused(ui, key(ui, 'alpha'))
  await open(ui, 'alpha')
  await act(ui, 'Delete conversation group')
  await ui.click(ui.findButton('Delete conversation group', dialog()))
  assert.equal(writes[5].count, 12)
  focused(ui, key(ui, 'ungrouped'))
  assert.ok(key(ui, 'main-main'))
})

test('read-only navigation writes only a personal marker for the observed reply', async t => {
  const data = list()
  const writes = []
  const ui = await mount(t, data, { 'conversation-reading': command => {
    writes.push(command)
    const entry = data.organization.placements[1]
    entry.unread = command.action === 'unread'
    return { status: 'saved', savedRevision: ++entry.readingRevision }
  } }, { connection: { connected: true, address: 'fixture', instanceId: 'fixture', client: { id: 'reader' }, capabilities: ['read'] } })
  assert.equal(key(ui, 'create'), null)
  await open(ui, 'main-second')
  assert.deepEqual([...menu(ui).querySelectorAll('button')].map(button => button.textContent),
    ['Mark as read', 'Export as Markdown', 'Export as JSON', 'Copy conversation ID'])
  await act(ui, 'Mark as read')
  assert.equal(key(ui, 'main-second').querySelector('.bt-conversation-unread'), null)
  await open(ui, 'main-second')
  await act(ui, 'Mark as unread')
  assert.ok(key(ui, 'main-second').querySelector('.bt-conversation-unread'))
  assert.deepEqual(writes.map(item => [item.action, item.expectedRevision, item.through]), [['read', 2, 4], ['unread', 3, 4]])
  assert.ok(ui.requests.every(({ endpoint }) => !['work-answer', 'conversation-group', 'conversation-organize'].includes(endpoint)))
})

test('project buckets use project IDs, omit pinned duplicates and keep equal labels distinct', () => {
  const { items, organization } = list()
  organization.placements[0].pinned = true
  for (const entry of organization.placements) Object.assign(entry, { projectId: `p-${entry.mainId}`, projectName: 'Same' })
  const rows = withPlacements(items, organization)
  const sections = conversationSections(rows, { ...organization, view: 'project' })
  assert.deepEqual(sections.map(section => section.id), ['pinned', 'p-main-second', 'p-main-third'])
  assert.deepEqual(sections.flatMap(section => section.items), rows)
})

async function islandNew(ui) {
  await ui.act(async () => ui.document.querySelector('.bt-island [data-page=main]').focus())
  return ui.document.querySelector('.bt-island [data-page=new]')
}

test('new conversation reuses a fully loaded empty placeholder and focuses Main', async t => {
  const data = { scope, items: [{ conversationId: 'main', mainId: 'main-main', title: 'Main conversation' }] }
  let creates = 0
  const ui = await mount(t, data, { 'main-conversation-create': () => { creates += 1 } })
  await ui.click(ui.findButton('New conversation'))
  assert.equal(ui.document.activeElement, ui.document.getElementById('main-message'))
  await ui.click(await islandNew(ui))
  assert.equal(creates, 0)
  assert.equal(ui.document.activeElement, ui.document.getElementById('main-message'))
})

test('all new-conversation entry points share one creation flight', async t => {
  const created = row('created', 'New conversation')
  const creation = Promise.withResolvers()
  const firstHistory = Promise.withResolvers()
  const data = { scope, items: [], organization: { revision: 1, view: 'flat', placements: [], groups: [], attention: [] } }
  let creates = 0
  const ui = await mount(t, data, {
    'main-conversations': () => ({ ...data, items: data.items }),
    history: () => firstHistory.promise,
    'main-conversation-create': async ({ commandId }) => {
      creates += 1
      created.conversationId = 'new:' + commandId
      await creation.promise
      data.items.unshift(created)
      return created
    },
  })
  const sidebar = ui.document.querySelector('.bt-sidebar-action[aria-label="New conversation"]')
  const empty = ui.document.querySelector('.bt-empty-conversations button')
  await ui.click(sidebar)
  const island = await islandNew(ui)
  assert.equal(island.disabled, true)
  assert.equal(island.getAttribute('aria-busy'), 'true')
  await ui.click(island)
  await ui.click(empty)
  assert.equal(creates, 1)
  await ui.act(async () => creation.resolve())
  assert.equal(sidebar.disabled, true)
  await ui.click(sidebar)
  assert.equal(creates, 1)
  await ui.act(async () => firstHistory.resolve({ mainSessionId: 'new-session', messages: [], works: [] }))
  assert.equal(sidebar.disabled, false)
  assert.equal(ui.document.querySelector('[data-nav-key="main-created"]')?.getAttribute('aria-current'), 'page')
})

for (const reason of ['named', 'branch', 'draft', 'queued', 'active turn']) {
  test('new conversation keeps the previous Main with only a ' + reason, async t => {
    const previous = { ...row('main', 'New conversation'), titleSource: reason === 'named' ? 'manual' : 'placeholder' }
    if (reason === 'branch') previous.fork = { conversationId: 'original', sequence: 2 }
    const history = { mainSessionId: 'main-session', messages: [], works: [] }
    if (reason === 'queued') history.health = { queuedInputs: 1 }
    if (reason === 'active turn') history.activeTurn = { messageId: 'one', status: 'running' }
    const data = { scope, items: [previous] }
    const ui = await mount(t, data, {
      history: ({ conversationId }) => conversationId === 'main' ? history : { mainSessionId: 'next', messages: [], works: [] },
      'main-conversation-create': ({ commandId }) => {
        const next = row('new:' + commandId, 'New conversation')
        data.items.unshift(next)
        return next
      },
    })
    const input = () => ui.document.getElementById('main-message')
    if (reason === 'draft') await ui.fill(input(), 'Saved on the original Main')
    await ui.click(await islandNew(ui))
    assert.equal(data.items.length, 2)
    assert.equal(input().value, '')
    await ui.click(key(ui, 'main-main'))
    assert.equal(input().value, reason === 'draft' ? 'Saved on the original Main' : '')
  })
}

test('a failed history read must succeed before a new conversation can be created', async t => {
  let ready = false
  const ui = await mount(t, { scope, items: [row('main', 'Named')] }, {
    history: () => {
      if (!ready) throw new Error('History unavailable')
      return { mainSessionId: 'main-session', messages: [], works: [] }
    },
    'main-conversation-create': ({ commandId }) => row('new:' + commandId, 'New conversation'),
  })
  const creates = () => ui.requests.filter(request => request.endpoint === 'main-conversation-create').length
  await ui.click(ui.findButton('New conversation'))
  assert.equal(creates(), 0)
  ready = true
  await ui.click(ui.findButton('New conversation'))
  assert.equal(creates(), 1)
})

test('a late creation response leaves the subsequently selected Main and its draft in focus', async t => {
  const creation = Promise.withResolvers()
  const ui = await mount(t, list(), {
    'main-conversation-create': async ({ commandId }) => {
      await creation.promise
      return row('new:' + commandId, 'New conversation')
    },
  })
  await ui.click(ui.findButton('New conversation'))
  await ui.click(key(ui, 'main-second'))
  const input = ui.document.getElementById('main-message')
  await ui.fill(input, 'Continue here')
  await ui.act(async () => creation.resolve())
  focused(ui, input)
  assert.equal(input.value, 'Continue here')
  assert.equal(key(ui, 'main-second').getAttribute('aria-current'), 'page')
})

test('a lost creation receipt is reconciled from the conversation list', async t => {
  const existing = row('main', 'Named conversation')
  const created = { ...row('created', 'New conversation'), titleSource: 'placeholder' }
  const data = { scope, items: [existing] }
  let visible = false
  const ui = await mount(t, data, {
    'main-conversations': ({ after }) => after ? { scope, items: [created] }
      : { ...data, items: visible ? [row('other', 'Another window'), existing] : [existing], cursor: visible ? 'older' : null },
    'main-conversation-create': ({ commandId }) => {
      created.conversationId = 'new:' + commandId
      visible = true
      throw new Error('Lost response')
    },
  })
  await ui.click(ui.findButton('New conversation'))
  assert.equal(ui.requests.filter(request => request.endpoint === 'main-conversation-create').length, 1)
  assert.equal(ui.document.querySelector('[data-nav-key="main-created"]')?.getAttribute('aria-current'), 'page')
})
