import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

const scope = 'test-fork-owner'
const original = { conversationId: 'main', mainId: 'one', title: 'Same name', titleSource: 'manual', revision: 1 }
const other = { ...original, conversationId: 'second', mainId: 'two' }
const branch = { ...original, conversationId: 'branch', mainId: 'three', title: 'Draft',
  fork: { conversationId: 'main', mainId: 'one', messageId: 'a', replyId: 'reply:a', sequence: 2 } }
const messages = [
  { id: 'a', role: 'user', sequence: 1, status: 'completed', text: 'Draft' },
  { id: 'reply:a', role: 'main', sequence: 2, status: 'completed', text: 'Review the first draft' },
  { id: 'b', role: 'user', sequence: 3, status: 'running', text: 'Continue' },
]
const created = { status: 'created', conversation: branch }
const actions = ui => [...ui.document.querySelectorAll('.bt-fork-trigger')]
const selection = ui => ui.document.querySelector('.bt-conversation-row[aria-current="page"]')?.textContent
const mount = (t, fork, options = {}) => {
  const { listConversations, ...mountOptions } = options
  return mountProduct(t, {
    ...mountOptions,
    responses: {
      'main-conversations': payload => listConversations?.(payload) ?? { scope, items: [original, other] },
      'main-conversation-fork': fork,
      history: ({ conversationId }) => {
        const row = [original, other, branch].find(item => item.conversationId === conversationId)
        return { mainSessionId: `session-${row.mainId}`, mainId: row.mainId, conversation: row,
          messages: row === original ? messages : messages.slice(0, 2), works: [], health: { state: 'ready' } }
      },
    },
  })
}

async function branchOrigin(ui) {
  const { act, click, document, findButton } = ui
  await act(async () => document.querySelector('.bt-island [data-page=main]').focus())
  await click(document.querySelector('.bt-island [data-page=actions]'))
  const menu = document.querySelector('.bt-pages-menu:not([inert])')
  const origin = findButton('Branched after message 2', menu)
  assert.ok(origin)
  return origin
}

test('message menu targets the exact reply and keeps a navigable origin on both sides', async t => {
  const commands = []
  const ui = await mount(t, command => { commands.push(command); return created })
  const reply = actions(ui)[1]
  await ui.key(reply, 'ContextMenu')
  const action = ui.findButton('Branch after this reply')
  assert.equal(ui.document.activeElement, action)
  assert.match(ui.document.querySelector('.bt-fork-menu').textContent, /Message 2 · Review the first draft/u)
  await ui.key(action, 'Escape')
  assert.equal(ui.document.activeElement, reply)
  await ui.click(reply)
  await ui.click(ui.findButton('Branch after this reply'))
  assert.deepEqual(commands, [{ commandId: commands[0].commandId, scope, instanceId: 'fixture',
    conversationId: 'main', mainId: 'one', messageId: 'reply:a' }])
  assert.equal(selection(ui), 'Draft')
  await ui.click(await branchOrigin(ui))
  assert.equal(selection(ui), 'Same name')
  await ui.click(actions(ui)[0])
  await ui.click(ui.findButton('Open branch “Draft”'))
  assert.equal(selection(ui), 'Draft')
  assert.equal(commands.length, 1)
  assert.equal(ui.requests.some(request => request.endpoint === 'send'), false)
})

test('incomplete turns offer a confirmed earlier boundary and lost receipts reuse the same request', async t => {
  const commands = []
  const ui = await mount(t, command => {
    commands.push(command)
    if (command.messageId === 'b') return { status: 'unavailable', boundary: { messageId: 'a', sequence: 2 } }
    if (commands.length === 2) throw new Error('Missing receipt')
    return created
  })
  await ui.click(actions(ui)[2])
  await ui.click(ui.findButton('Branch after the reply to this message'))
  assert.match(ui.document.querySelector('.bt-fork-menu').textContent, /incomplete or unavailable/u)
  assert.equal(commands.length, 1)
  await ui.click(ui.findButton('Branch after message 2'))
  assert.equal(selection(ui), 'Same name')
  await ui.click(ui.findButton('Retry branch'))
  assert.deepEqual(commands.map(command => command.messageId), ['b', 'a', 'a'])
  assert.deepEqual(commands[1], commands[2])
  assert.notEqual(commands[0].commandId, commands[1].commandId)
  assert.equal(selection(ui), 'Draft')
})

test('the conversation action selects the unselected same-name Main and a late receipt cannot steal focus', async t => {
  const deferred = Promise.withResolvers()
  const commands = []
  const ui = await mount(t, command => { commands.push(command); return deferred.promise })
  await ui.click(ui.document.querySelectorAll('.bt-conversation-more')[1])
  await ui.click(ui.findButton('Branch from last complete turn'))
  assert.deepEqual(commands, [{ commandId: commands[0].commandId, scope, instanceId: 'fixture', conversationId: 'second', mainId: 'two' }])
  await ui.click(ui.document.querySelectorAll('.bt-conversation-row')[1])
  await ui.act(async () => deferred.resolve(created))
  assert.equal(selection(ui), 'Same name')
  assert.equal(ui.document.querySelectorAll('.bt-conversation-row').length, 2)
  assert.equal(ui.requests.filter(request => request.endpoint === 'history').at(-1).payload.conversationId, 'second')
})

test('a branch opens its origin even when that conversation is outside the current navigation page', async t => {
  const ui = await mount(t, () => assert.fail('no branch command'), {
    extensions: window => window.localStorage.setItem('ds-superagent-main-conversation:fixture:' + scope, 'branch'),
    listConversations: ({ after }) => after ? { scope, items: [original] }
      : { scope, items: [branch], cursor: 'next-page' },
  })
  assert.equal(selection(ui), 'Draft')
  const origin = await branchOrigin(ui)
  await ui.act(async () => {
    origin.click()
    for (let attempt = 0; attempt < 20 && selection(ui) !== 'Same name'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  })
  assert.equal(selection(ui), 'Same name')
  assert.equal(ui.requests.filter(request => request.endpoint === 'history').at(-1).payload.conversationId, 'main')
})

test('the read-only remote surface keeps branch commands out of both menus', async t => {
  const ui = await mount(t, () => assert.fail('read-only command'), {
    connection: { connected: true, capabilities: ['read'], address: 'fixture', client: { id: 'reader', label: 'Reader' } },
  })
  assert.match(ui.document.body.textContent, /Review the first draft/u)
  assert.equal(actions(ui).length, 0)
  await ui.click(ui.document.querySelector('.bt-conversation-more'))
  assert.ok(ui.findButton('Copy conversation ID'))
  assert.equal(ui.document.querySelectorAll('.bt-fork-action').length, 0)
  assert.equal(ui.requests.some(({ endpoint }) => endpoint === 'main-conversation-fork'), false)
})
