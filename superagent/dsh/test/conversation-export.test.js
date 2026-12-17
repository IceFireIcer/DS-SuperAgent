import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportConversation } from '../src/client/conversation-export.js'
import { DICTIONARY } from '../src/client/i18n.js'
import { mountProduct } from './helpers/mount-product.js'

const target = { instanceId: 'fixture', scope: 'viewer', conversationId: 'other', mainId: 'two' }
const messages = [1, 2, 3].map(sequence => ({ id: `m${sequence}`, sequence, createdAt: sequence,
  role: sequence === 2 ? 'main' : 'user', text: sequence === 2 ? '```\n<img src="test">' : 'Repeated', status: 'completed' }))
const work = i => ({ messageId: 'm1', workBriefId: 'brief', workItemId: `work-${i}`, ticketId: `ticket-${i}`, goal: 'Task', createdAt: i })
function respond({ part, after }) {
  const common = { ...target, part, title: 'Same' }
  if (part === 'identity') return common
  if (part === 'work') return after ? { ...common, work: [work(1), work(2)] } : { ...common, work: [work(1)], cursor: 'next' }
  return after ? { ...common, messages: messages.slice(1), through: 3, prefixLength: 0 }
    : { ...common, messages: messages.slice(0, 2), through: 3, prefixLength: 0, cursor: 2 }
}

function runExport(format, change = () => {}, controller = new AbortController()) {
  const files = []
  const requests = []
  const call = async (endpoint, query) => {
    assert.equal(endpoint, 'main-conversation-export')
    const { part, after, ...identity } = query
    assert.deepEqual(identity, target)
    requests.push([part, after])
    const response = respond(query)
    change(response, query)
    return response
  }
  const result = exportConversation({ call, target, format, signal: controller.signal,
    offerDownload: (text, name, type) => files.push({ text, name, type }) })
  return { files, requests, result }
}

test('downloads ordered paged history and work once, preserving repeated content and escaping Markdown fences', async () => {
  const json = runExport('json')
  assert.equal(await json.result, true)
  assert.deepEqual(json.requests, [['messages', 0], ['messages', 2], ['work', undefined], ['work', 'next'], ['identity', undefined]])
  assert.equal(json.files.length, 1)
  const data = JSON.parse(json.files[0].text)
  assert.deepEqual(data.messages, messages)
  assert.deepEqual(data.work, [work(1), work(2)])
  assert.equal(data.complete, true)
  assert.ok(Date.parse(data.exportedAt))
  assert.deepEqual(data.scope, { kind: 'visible-history-and-linked-work', from: 1, through: 3 })
  assert.equal(data.conversationId, target.conversationId)
  assert.equal(data.mainId, target.mainId)
  assert.doesNotMatch(json.files[0].text, /viewer/u)
  const md = runExport('md')
  assert.equal(await md.result, true)
  assert.equal(md.files[0].name, 'conversation-other.md')
  assert.match(md.files[0].text, /Visible history through message 3/u)
  assert.match(md.files[0].text, /````\nm2\n```\n<img src="test">\n````/u)
  assert.match(md.files[0].text, /workItemId = work-2\nticketId = ticket-2/u)
})

test('missing generations, interior and trailing rows, empty bodies and orphaned work are explicitly partial', async () => {
  const missing = (page, query) => {
    if (page.part === 'messages') Object.assign(page, { through: 5, missingPrefix: true, unavailable: true,
      messages: query.after ? [{ ...messages[2], text: '' }] : [messages[0]] })
    if (page.part === 'work') page.work.push({ ...work(3), messageId: 'private' })
  }
  const json = runExport('json', missing)
  assert.equal(await json.result, false)
  assert.equal(json.files[0].name, 'conversation-other-partial.json')
  const data = JSON.parse(json.files[0].text)
  assert.equal(data.complete, false)
  assert.deepEqual(data.missing, [{ kind: 'earlier-history' }, { kind: 'session-unavailable' },
    { kind: 'messages', from: 2, through: 2 }, { kind: 'content', sequence: 3 }, { kind: 'messages', from: 4, through: 5 }, { kind: 'work' }])
  assert.doesNotMatch(json.files[0].text, /private/u)
  const md = runExport('md', missing)
  assert.equal(await md.result, false)
  assert.match(md.files[0].text, /Missing messages 4–5/u)
})

test('revocation, failure, cancellation, stale identity and stuck cursors discard every page', async () => {
  for (const change of [
    page => { if (page.part === 'identity') throw Object.assign(new Error('Revoked'), { code: 'CLIENT_REVOKED' }) },
    (page, query) => { if (query.after === 2) throw new Error('Offline') },
    (page, query, controller) => { if (query.after === 'next') controller.abort() },
    page => { if (page.part === 'work') page.mainId = 'other-main' },
    (page, query) => { if (query.after === 2) page.conversationId = 'main' },
    (page, query) => { if (query.after === 'next') page.instanceId = 'another-host' },
    page => { if (page.part === 'identity') page.scope = 'other-user' },
    page => { if (page.part === 'messages') page.cursor = 0 },
    page => { if (page.part === 'work') page.cursor = 'next' },
  ]) {
    const controller = new AbortController()
    const run = runExport('json', (page, query) => change(page, query, controller), controller)
    await assert.rejects(run.result)
    assert.deepEqual(run.files, [])
  }
})

const mount = (context, read = respond, connection) => mountProduct(context, { connection, responses: {
  'main-conversations': () => ({ scope: target.scope, items: [
    { mainId: 'one', conversationId: 'main', revision: 1, title: 'Same' },
    { mainId: target.mainId, conversationId: target.conversationId, revision: 1, title: 'Same' },
  ] }), 'main-conversation-export': read,
} })
const menu = ui => ui.document.querySelector('[role="menu"]:not([inert])')
const more = ui => ui.document.querySelectorAll('.bt-conversation-more')[1]

test('copy and desktop probe/open use the unselected same-title row, and a lost directory withdraws the command', async context => {
  const ui = await mount(context)
  const probes = []
  let copied
  ui.window.navigator.clipboard = { async writeText(text) { copied = text } }
  ui.window.dsSuperagentApp.conversationDirectory = async (identity, open) => {
    probes.push([structuredClone(identity), open])
    return !open
  }
  await ui.click(more(ui))
  await ui.click(ui.findButton('Copy conversation ID'))
  assert.equal(copied, 'other')
  assert.match(menu(ui).textContent, /Copied/u)
  await ui.click(ui.findButton('Open work directory'))
  assert.deepEqual(probes, [[target, false], [target, true]])
  assert.equal(ui.findButton('Open work directory'), undefined)
  assert.equal(ui.document.activeElement, ui.findButton('Export as Markdown'))
  assert.match(menu(ui).textContent, /Unavailable work directory/u)
  assert.equal(ui.document.querySelector('.bt-conversation-row[aria-current=page]'), ui.document.querySelector('.bt-conversation-row'))
})

test('late directory probes and open results cannot change another same-title menu', async context => {
  const ui = await mount(context, query => ({ ...query, title: 'Same' }))
  const first = { ...target, mainId: 'one', conversationId: 'main' }
  const delayed = Promise.withResolvers()
  const opening = Promise.withResolvers()
  const calls = []
  ui.window.dsSuperagentApp.conversationDirectory = async (identity, open) => {
    calls.push([structuredClone(identity), open])
    if (calls.length === 1) return delayed.promise
    if (open) return opening.promise
    return identity.mainId === 'two'
  }
  const rows = ui.document.querySelectorAll('.bt-conversation-row')
  const rightClickFirst = () => ui.act(async () => rows[0].dispatchEvent(new ui.window.MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2, clientX: 125, clientY: 180,
  })))
  await ui.key(rows[1], 'ContextMenu')
  await rightClickFirst()
  await ui.act(async () => delayed.resolve(true))
  assert.equal(ui.findButton('Open work directory'), undefined)
  assert.match(menu(ui).textContent, /Unavailable work directory/u)
  await ui.click(more(ui))
  await ui.click(ui.findButton('Open work directory'))
  await rightClickFirst()
  await ui.act(async () => opening.resolve(true))
  assert.match(menu(ui).textContent, /Unavailable work directory/u)
  assert.deepEqual(calls, [[target, false], [first, false], [target, false], [target, true], [first, false]])
})

test('a denied directory open rechecks visibility and clears revoked rows immediately', async context => {
  const ui = await mount(context, () => {
    throw Object.assign(new Error('Access revoked'), { code: 'SOURCE_NOT_AUTHORIZED' })
  })
  ui.window.dsSuperagentApp.conversationDirectory = async (_identity, open) => !open
  await ui.click(more(ui))
  await ui.click(ui.findButton('Open work directory'))
  assert.deepEqual(ui.requests.filter(request => request.endpoint === 'main-conversation-export').map(request => request.payload),
    [{ ...target, part: 'identity' }])
  assert.equal(menu(ui), null)
  assert.equal(ui.document.querySelectorAll('.bt-conversation-row').length, 0)
})

test('a revoked probe clears the menu before a directory action can be offered', async context => {
  const ui = await mount(context, () => {
    throw Object.assign(new Error('Access revoked'), { code: 'SOURCE_NOT_AUTHORIZED' })
  })
  ui.window.dsSuperagentApp.conversationDirectory = async () => false
  await ui.click(more(ui))
  assert.equal(menu(ui), null)
  assert.equal(ui.document.querySelectorAll('.bt-conversation-row').length, 0)
})

test('a connection switch during a probe keeps the old identity off the remote Host', async context => {
  const ui = await mount(context)
  const desktop = ui.window.dsSuperagentApp
  const delayed = Promise.withResolvers()
  desktop.conversationDirectory = () => delayed.promise
  await ui.click(more(ui))
  desktop.productClient.status = async () => ({ connected: true, capabilities: ['read'] })
  await ui.act(async () => delayed.resolve(false))
  assert.equal(ui.findButton('Open work directory'), undefined)
  assert.equal(ui.requests.some(request => request.endpoint === 'main-conversation-export'), false)
})

test('Web users get the desktop hint and no directory command', async context => {
  const ui = await mount(context)
  delete ui.window.dsSuperagentApp
  await ui.click(more(ui))
  assert.equal(ui.findButton('Open work directory'), undefined)
  assert.match(menu(ui).textContent, /Open directories in the desktop app/u)
})

test('a read-only remote viewer can copy the logical ID without probing the local desktop', async context => {
  const ui = await mount(context, respond, { connected: true, capabilities: ['read'], address: 'remote', client: { id: 'viewer' } })
  const probe = context.mock.fn(async () => true)
  ui.window.dsSuperagentApp.conversationDirectory = probe
  const write = context.mock.fn(async () => {})
  ui.window.navigator.clipboard = { writeText: write }
  await ui.click(more(ui))
  assert.equal(ui.findButton('Open work directory'), undefined)
  assert.match(menu(ui).textContent, /This directory is on the remote Host/u)
  await ui.click(ui.findButton('Copy conversation ID'))
  assert.equal(write.mock.callCount(), 1)
  assert.equal(write.mock.calls[0].arguments[0], target.conversationId)
  assert.equal(probe.mock.callCount(), 0)
})

test('cancelling ignores a late page and restores keyboard focus, revocation clears old rows', async context => {
  const delayed = Promise.withResolvers()
  let revoked = false
  const ui = await mount(context, async query => {
    if (revoked) throw Object.assign(new Error('Access revoked'), { code: 'CLIENT_REVOKED' })
    return delayed.promise.then(() => respond(query))
  })
  await ui.click(more(ui))
  await ui.click(ui.findButton('Export as JSON'))
  const cancel = ui.findButton('Cancel export')
  assert.equal(ui.document.activeElement, cancel)
  await ui.click(cancel)
  await ui.act(async () => delayed.resolve())
  assert.match(menu(ui).textContent, /Export cancelled/u)
  assert.equal(ui.document.activeElement, ui.findButton('Export as JSON'))
  assert.equal(ui.requests.filter(request => request.endpoint === 'main-conversation-export').length, 1)
  revoked = true
  await ui.click(ui.findButton('Export as Markdown'))
  assert.equal(menu(ui), null)
  assert.equal(ui.document.querySelectorAll('.bt-conversation-row').length, 0)
})

test('both Chinese locales translate the action set and partial result', () => {
  for (const language of ['zh', 'zh-TW']) {
    for (const key of ['Export as Markdown', 'Export as JSON', 'Copy conversation ID', 'Open work directory',
      'Unavailable work directory', 'This directory is on the remote Host.', 'Open directories in the desktop app.',
      'Partial download requested. See missing records in the file.', 'Cancel export']) assert.ok(DICTIONARY[language][key])
  }
})
