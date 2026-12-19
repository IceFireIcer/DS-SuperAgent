import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'
import { createMainInput, mainInputKey, refreshInputWindow } from '../src/client/main-inputs.js'
import { uploadWithRetry } from '../src/client/product-attachments.js'

const conversations = ['main', 'second'].map(conversationId => ({ conversationId, title: 'Release notes' }))
const list = () => ({ items: conversations })
const desk = { id: 'desk', kind: 'local', root: 'D:/Fixture', permissions: ['read', 'write'] }
const localPolicy = { defaultTarget: 'local', requiredPermissions: ['read'] }
const fileHost = {
  'main-conversations': list,
  'directory-options': () => ({ default: { environmentId: desk.id, root: desk.root }, directories: [desk] }),
  'execution-options': () => ({ policy: localPolicy, environments: [desk] }),
}
const history = (conversationId, messages = []) => ({ conversationId, mainId: `logical-${conversationId}`,
  mainSessionId: `session-${conversationId}`, messages, works: [], health: { state: 'ready' } })
const draft = document => document.querySelector('#main-message')
const modelInput = (text, sequence, status) => ({ id: `main-input-${sequence}`, sequence, role: 'user', text, status })

test('Main waits for IME composition to finish before treating Enter as send', async context => {
  const { act, document, fill, key, requests, window } = await mountProduct(context, { responses: {
    'main-conversations': list,
    history: query => history(query.conversationId),
    send: request => ({ ...request, messageId: 'main-input-ime', status: 'queued' }),
  } })
  const field = draft(document)
  const composition = name => act(async () => field.dispatchEvent(new window.CompositionEvent(name, { bubbles: true })))
  const enter = options => act(async () => field.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true, ...options,
  })))
  await composition('compositionstart')
  await fill(field, '输入')
  await key(field, 'Enter')
  await composition('compositionend')
  await enter({ isComposing: true })
  await enter({ keyCode: 229 })
  await enter({ shiftKey: true })
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 0)
  await key(field, 'Enter')
  assert.deepEqual(requests.filter(item => item.endpoint === 'send').map(item => item.payload.text), ['输入'])
})

test('a failed upload follows its Main and keyboard retry leaves successful rows and the newer draft intact', async context => {
  const pending = Promise.withResolvers()
  let failed = false
  const { act, click, document, fill, findButton, requests, window } = await mountProduct(context, { responses: {
    ...fileHost,
    'attachment-upload': async ({ name, environmentId }) => {
      if (name === 'slow.txt') await pending.promise
      if (name === 'retry.txt' && !failed) { failed = true; throw new Error('Lost upload response') }
      return { name, id: `file-${name}`, environmentId, bytes: 1 }
    },
    history: query => history(query.conversationId),
    send: request => ({ ...request, messageId: 'main-input-files', status: 'queued' }),
  } })
  const choose = index => click(document.querySelectorAll('.bt-conversation-row')[index])
  const rows = () => [...document.querySelectorAll('.bt-main-attachments [data-phase]')].map(node => node.dataset.phase)
  const waitFor = async phases => {
    const deadline = Date.now() + 3000
    while (rows().join() !== phases.join() && Date.now() < deadline) await act(async () => delay(15))
    assert.deepEqual(rows(), phases)
  }
  await fill(draft(document), 'With files')
  const picker = document.querySelector('.bt-main-composer input[type=file]')
  const files = ['slow.txt', 'retry.txt', 'ready.txt'].map(name => new window.File(['1'], name))
  await act(async () => {
    Object.defineProperty(picker, 'files', { value: files })
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await waitFor(['uploading', 'failed', 'ready'])
  assert.equal(document.querySelectorAll('.bt-main-attachment progress').length, 1)
  assert.match(findButton('Retry retry.txt').parentElement.textContent, /Lost upload response/u)
  await choose(1)
  await fill(draft(document), 'Another Main')
  await act(async () => pending.resolve())
  assert.deepEqual(rows(), [])
  await choose(0)
  await waitFor(['ready', 'failed', 'ready'])
  assert.equal(findButton('Send').disabled, true)
  const retry = findButton('Retry retry.txt')
  assert.equal(retry.type, 'button')
  assert.equal(retry.tabIndex, 0)
  await act(async () => {
    retry.focus()
    const enter = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    // jsdom leaves the default keyboard activation of native buttons to the fixture.
    if (retry.dispatchEvent(enter)) retry.click()
  })
  await waitFor(['ready', 'ready', 'ready'])
  assert.equal(document.activeElement, draft(document))
  assert.equal(draft(document).value, 'With files')
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
  await click(findButton('Send'))
  const uploads = requests.filter(item => item.endpoint === 'attachment-upload').map(item => item.payload)
  assert.equal(uploads.length, 4)
  assert.deepEqual(uploads.at(-1), uploads.find(item => item.name === 'retry.txt'))
  assert.deepEqual(requests.filter(item => item.endpoint === 'send').map(item => item.payload.attachments),
    [['file-slow.txt', 'file-retry.txt', 'file-ready.txt']])
  await choose(1)
  assert.equal(draft(document).value, 'Another Main')
})

test('changing the next location identifies the incompatible file and lets the Main reuse it at its original location', async context => {
  const other = { ...desk, id: 'other', root: 'D:/Other' }
  const { act, click, document, fill, findButton, requests, window } = await mountProduct(context, { responses: {
    ...fileHost,
    'execution-options': () => ({ policy: localPolicy, environments: [desk, other] }),
    'workspace-list': () => ({ workspaces: [], projects: [], targets: [] }),
    'attachment-upload': request => ({ id: 'uploaded', name: request.name, environmentId: request.environmentId, bytes: 1 }),
    send: request => ({ ...request, messageId: 'main-input-env', status: 'queued' }),
  } })
  const select = async environment => {
    await click(document.querySelector('button.bt-location'))
    const choices = document.querySelectorAll('[role="menu"]:not([inert]) button[role="menuitemradio"]')
    await click([...choices].find(choice => choice.title === environment.root))
  }
  await fill(draft(document), 'Only use this file here')
  const picker = document.querySelector('.bt-main-composer input[type=file]')
  await act(async () => {
    Object.defineProperty(picker, 'files', { value: [new window.File(['1'], 'original.txt')] })
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  const deadline = Date.now() + 3000
  while (!findButton('Remove original.txt') && Date.now() < deadline) await act(async () => delay(15))
  assert.ok(findButton('Remove original.txt'))
  await select(other)
  assert.match(document.querySelector('.bt-main-attachment [role=status]').textContent, /Choose original\.txt again/u)
  assert.equal(findButton('Send').disabled, true)
  assert.equal(draft(document).value, 'Only use this file here')
  await select(desk)
  await click(findButton('Send'))
  assert.equal(requests.filter(item => item.endpoint === 'attachment-upload').length, 1)
  assert.deepEqual(requests.filter(item => item.endpoint === 'send').map(item => [item.payload.environmentId, item.payload.attachments]),
    [['desk', ['uploaded']]])
})

test('returning from Classic restores a later draft and its backward selection despite a late acceptance', async context => {
  const accepted = Promise.withResolvers()
  const { act, click, document, fill, findButton, key, requests } = await mountProduct(context, { native: true, responses: {
    ...fileHost,
    'classic-open': () => ({ sessionId: 'main-fixture', workspaceId: 'workspace-fixture' }),
    'classic-close': () => ({ closed: true }),
    send: () => accepted.promise,
  } })
  const field = draft(document)
  await fill(field, 'Same words')
  await click(findButton('Send'))
  await fill(field, '')
  await fill(field, 'Same words')
  await act(async () => {
    field.focus()
    field.setSelectionRange(2, 7, 'backward')
  })
  await key(findButton('Settings', document.querySelector('.bt-product-footer')), 'ContextMenu')
  await click(findButton('Classic Agent mode'))
  assert.equal(draft(document), null)
  await act(async () => accepted.resolve({ messageId: 'original', status: 'completed' }))
  await click(findButton('Back to DS SuperAgent'))
  const restored = draft(document)
  assert.equal(restored.value, 'Same words')
  assert.deepEqual([restored.selectionStart, restored.selectionEnd, restored.selectionDirection], [2, 7, 'backward'])
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 1)
  assert.equal(findButton('Send again'), undefined)
})

test('Main keeps sending while replying, exposes FIFO progress and targets stop at the current conversation and reply', async context => {
  const messages = [modelInput('Original request', 1, 'running')]
  let activeTurn = { messageId: messages[0].id, status: 'running' }
  const { click, document, fill, findButton, key, requests } = await mountProduct(context, { responses: {
    'main-conversations': list,
    history: ({ conversationId }) => conversationId === 'second' ? { ...history(conversationId, messages), activeTurn } : history(conversationId),
    send: ({ text, commandId, conversationId }) => {
      const input = modelInput(text, messages.length + 1, 'queued')
      messages.push(input)
      return { commandId, conversationId, messageId: input.id, status: input.status }
    },
    'stop-main': ({ messageId }) => {
      activeTurn = { messageId, status: 'stopping' }
      messages[0].status = 'stopping'
      return activeTurn
    },
  } })
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  const input = draft(document)
  await fill(input, 'First follow-up')
  assert.match(document.querySelector('.bt-main-progress').textContent, /Draft/u)
  await key(input, 'Enter')
  assert.equal(input.value, '')
  await fill(input, 'Second follow-up')
  assert.equal(findButton('Send').disabled, false)
  await click(findButton('Send'))
  const sent = requests.filter(({ endpoint }) => endpoint === 'send').map(({ payload }) => payload)
  assert.deepEqual(sent.map(item => [item.conversationId, item.waitFor, item.text]), [
    ['second', 'accepted', 'First follow-up'], ['second', 'accepted', 'Second follow-up'],
  ])
  assert.notEqual(sent[0].commandId, sent[1].commandId)
  const queue = document.querySelector('.bt-main-queue')
  assert.match(queue.querySelector('summary').textContent, /2 inputs queued/u)
  await click(queue.querySelector('summary'))
  assert.deepEqual([...queue.querySelectorAll('li')].map(item => item.textContent), ['First follow-up', 'Second follow-up'])
  assert.match(document.getElementById(findButton('Stop reply').getAttribute('aria-describedby')).textContent, /Original request/u)
  await click(findButton('Stop reply'))
  assert.equal(findButton('Stopping…').disabled, true)
  assert.deepEqual(requests.filter(({ endpoint }) => endpoint === 'stop-main').map(({ payload }) => [payload.conversationId, payload.messageId]),
    [['second', 'main-input-1']])
  assert.equal(requests.some(item => item.endpoint === 'work-stop'), false)
  await fill(input, 'After stop')
  await key(input, 'Enter')
  assert.equal(queue.querySelectorAll('li').length, 3)
})

test('late acceptance and an upload follow their own identically named Main, including a replacement draft and cursor', async context => {
  const received = Promise.withResolvers()
  const uploaded = Promise.withResolvers()
  const { act, click, document, fill, findButton, key, requests, window } = await mountProduct(context, { responses: {
    ...fileHost,
    'attachment-upload': () => uploaded.promise,
    history: ({ conversationId }) => history(conversationId),
    send: ({ conversationId }) => conversationId === 'main' ? received.promise : { messageId: 'main-input-b', status: 'queued' },
  } })
  const choose = index => click(document.querySelectorAll('.bt-conversation-row')[index])
  await fill(draft(document), 'Same words')
  await key(draft(document), 'Enter')
  assert.ok(findButton('Sending…').disabled)
  await fill(draft(document), 'Editing')
  await fill(draft(document), 'Same words')
  await act(async () => {
    const field = draft(document)
    field.focus()
    field.setSelectionRange(2, 6)
    field.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }))
  })
  await choose(1)
  assert.equal(draft(document).value, '')
  await fill(draft(document), 'B has a file')
  const picker = document.querySelector('.bt-main-composer input[type="file"]')
  const file = new window.File(['note'], 'note.txt', { type: 'text/plain' })
  file.arrayBuffer = async () => new TextEncoder().encode('note').buffer
  await act(async () => {
    Object.defineProperty(picker, 'files', { value: [file] })
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await act(async () => received.resolve({ messageId: 'main-input-a', status: 'queued' }))
  assert.equal(draft(document).value, 'B has a file')
  await choose(0)
  await act(async () => uploaded.resolve({ id: 'file-b', name: 'note.txt', environmentId: 'desk', bytes: 4 }))
  assert.equal(draft(document).value, 'Same words')
  assert.deepEqual([draft(document).selectionStart, draft(document).selectionEnd], [2, 6])
  assert.equal(findButton('Remove note.txt'), undefined)
  await choose(1)
  assert.ok(findButton('Remove note.txt'))
  await click(findButton('Send'))
  assert.deepEqual(requests.filter(item => item.endpoint === 'send').map(({ payload }) => [payload.conversationId, payload.attachments]),
    [['main', undefined], ['second', ['file-b']]])
})

test('reconnect checks the original command before writing and keeps an edited draft when the lost receipt is found', async context => {
  let submitted
  const { act, click, document, fill, findButton, requests, window } = await mountProduct(context, { responses: {
    'main-conversations': list,
    history: query => query.commandId ? { ...query, receipt: { messageId: 'main-input-1', status: 'completed' } }
      : history(query.conversationId, submitted ? [modelInput('Already accepted', 1, 'completed')] : []),
    send: input => {
      submitted = input
      throw Object.assign(new Error('Receipt lost'), { code: 'COMMIT_UNKNOWN' })
    },
  } })
  await fill(draft(document), 'Already accepted')
  await click(findButton('Send'))
  assert.equal(draft(document).value, 'Already accepted')
  assert.match(document.querySelector('.bt-main-progress').textContent, /Awaiting confirmation/u)
  await fill(draft(document), 'My next draft')
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.deepEqual(requests.filter(item => item.endpoint === 'history' && item.payload.commandId).map(item => item.payload),
    [{ instanceId: 'fixture', conversationId: 'main', commandId: submitted.commandId }])
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 1)
  assert.equal(draft(document).value, 'My next draft')
  assert.equal(findButton('Send again'), undefined)
  assert.equal(document.querySelector('.bt-main-input-status').textContent, 'Replied')
})

test('reload removes legacy plaintext and checks the original command before requesting missing input', async context => {
  const address = { instanceId: 'fixture', conversationId: 'second', commandId: 'after-reload' }
  const pending = { request: { text: 'Saved input', commandId: address.commandId, target: 'auto' }, attachments: [], savedAt: Date.now() }
  const storageKey = mainInputKey(null, address.instanceId, address.conversationId, history('second'))
  let connected = false
  const { act, click, document, fill, findButton, requests, window } = await mountProduct(context, {
    extensions: target => target.sessionStorage.setItem(storageKey, JSON.stringify({ ...pending, nextDraft: 'Private revision' })),
    responses: {
      'main-conversations': list,
      history: query => {
        if (!query.commandId) return history(query.conversationId)
        if (!connected) throw Object.assign(new Error('Client offline'), { code: 'NETWORK' })
        return { ...query, receipt: null }
      },
      send: input => ({ commandId: input.commandId, messageId: 'main-input-2', status: 'queued' }),
    },
  })
  assert.equal(draft(document).value, '')
  assert.equal(requests.some(item => item.payload.commandId === address.commandId), false)
  assert.equal(window.sessionStorage.getItem(storageKey), null)
  const name = `${storageKey}:${address.commandId}`
  assert.deepEqual(JSON.parse(window.localStorage.getItem(name)), { commandId: address.commandId, savedAt: pending.savedAt })
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  assert.equal(draft(document).value, '')
  assert.match(document.querySelector('.bt-main-composer [role="alert"]').textContent, /Client offline/u)
  assert.equal(findButton('Send again'), undefined)
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
  connected = true
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.deepEqual(requests.filter(item => item.payload.commandId).map(item => item.payload), [address, address])
  assert.match(document.querySelector('.bt-main-composer [role="alert"]').textContent, /enter it again/u)
  assert.equal(draft(document).value, '')
  await fill(draft(document), pending.request.text)
  await click(findButton('Send'))
  assert.deepEqual(requests.filter(item => item.payload.commandId).slice(-2).map(item => item.endpoint), ['history', 'send'])
  assert.deepEqual(requests.filter(item => item.endpoint === 'send').map(item => item.payload),
    [{ ...pending.request, ...address, waitFor: 'accepted' }])
  assert.equal(window.localStorage.getItem(name), null)
  assert.equal(draft(document).value, '')
})

test('a replacement draft cannot supersede an uncertain send or reuse its command, even when both were edited offline', async context => {
  const attempts = []
  const { click, document, fill, findButton, key, requests, window } = await mountProduct(context, { responses: {
    'main-conversations': list,
    history: query => query.commandId ? { ...query, receipt: null } : history(query.conversationId),
    send: input => {
      attempts.push(input)
      if (attempts.length === 1) throw Object.assign(new Error('Receipt lost'), { code: 'NETWORK' })
      return { commandId: input.commandId, messageId: `main-input-${attempts.length}`, status: 'queued' }
    },
  } })
  const field = draft(document)
  await fill(field, 'Original')
  await key(field, 'Enter')
  assert.match(document.querySelector('.bt-main-composer [role="alert"]').textContent, /Client offline/u)
  await fill(field, 'Follow-up')
  const storageKey = `${mainInputKey(null, 'fixture', 'main', history('main'))}:${attempts[0].commandId}`
  const saved = JSON.parse(window.localStorage.getItem(storageKey))
  assert.deepEqual(Object.keys(saved).sort(), ['commandId', 'savedAt'])
  assert.equal(saved.commandId, attempts[0].commandId)
  assert.equal(Number.isSafeInteger(saved.savedAt), true)
  const originalSavedAt = saved.savedAt
  await fill(field, 'Follow-up edited')
  assert.equal(JSON.parse(window.localStorage.getItem(storageKey)).savedAt, originalSavedAt)
  await fill(field, 'Follow-up')
  await key(field, 'Enter')
  assert.equal(findButton('Send').disabled, true)
  assert.equal(attempts.length, 1)
  await click(findButton('Send again'))
  assert.deepEqual(attempts[1], attempts[0])
  assert.ok(requests.some(item => item.endpoint === 'history' && item.payload.commandId === saved.commandId))
  assert.equal(field.value, 'Follow-up')
  assert.equal(window.localStorage.getItem(storageKey), null)
  await key(field, 'Enter')
  assert.equal(attempts[2].text, 'Follow-up')
  assert.notEqual(attempts[2].commandId, saved.commandId)
  assert.equal(field.value, '')
})

test('a mismatched receipt stays unconfirmed and the next Host identity cannot inherit its draft or a late lookup', async context => {
  let inputScope = 'original'
  const read = Promise.withResolvers()
  const { act, click, document, fill, findButton, requests, window } = await mountProduct(context, { responses: {
    'main-conversations': list,
    history: query => query.commandId ? read.promise : { ...history(query.conversationId), inputScope },
    send: input => ({ ...input, commandId: 'other', messageId: 'main-input-1', status: 'queued' }),
  } })
  await fill(draft(document), 'Only here')
  await click(findButton('Send'))
  assert.equal(draft(document).value, 'Only here')
  assert.ok(findButton('Send again'))
  await act(async () => window.dispatchEvent(new window.Event('online')))
  const lookup = requests.find(item => item.endpoint === 'history' && item.payload.commandId)
  assert.ok(lookup)
  inputScope = 'replacement'
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.equal(draft(document).value, '')
  await fill(draft(document), 'Current draft')
  await act(async () => read.resolve({ ...lookup.payload, receipt: { messageId: 'main-input-1', status: 'queued' } }))
  assert.equal(draft(document).value, 'Current draft')
  assert.equal(document.querySelector('.bt-main-queue'), null)
  assert.equal(findButton('Send again'), undefined)
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 1)
})

test('revocation clears unopened commands for that client and makes delayed receipts inert', async context => {
  const connection = { connected: true, client: { id: 'laptop', label: 'Laptop' }, capabilities: ['read', 'command'],
    instanceId: 'fixture', address: 'https://fixture.invalid' }
  const scope = mainInputKey(connection, 'fixture', 'second', history('second'))
  const other = mainInputKey({ ...connection, client: { id: 'other' } }, 'fixture', 'second', history('second'))
  const value = JSON.stringify({ commandId: 'unopened', savedAt: Date.now() })
  const receipt = Promise.withResolvers()
  const { act, click, document, fill, findButton, requests, window } = await mountProduct(context, {
    connection, extensions: target => {
      target.localStorage.setItem(`${scope}:unopened`, value)
      target.localStorage.setItem(`${other}:unopened`, value)
    }, responses: {
      'main-conversations': list,
      'execution-options': () => ({ policy: localPolicy, environments: [{ id: 'desk', kind: 'local' }] }),
      history: query => query.commandId ? receipt.promise : history(query.conversationId),
      send: () => { throw Object.assign(new Error('Connection lost'), { code: 'NETWORK' }) },
    },
  })
  await fill(draft(document), 'Only for this device')
  await click(findButton('Send'))
  const current = mainInputKey(connection, 'fixture', 'main', history('main'))
  const send = requests.find(item => item.endpoint === 'send').payload
  assert.ok(window.localStorage.getItem(`${current}:${send.commandId}`))
  const wake = () => act(async () => window.dispatchEvent(new window.Event('online')))
  await wake()
  const query = requests.find(item => item.endpoint === 'history' && item.payload.commandId).payload
  window.dsSuperagentApp.productClient.events = async () => { throw new Error('Error: This client credential was revoked.') }
  await wake()
  await act(async () => receipt.resolve({ ...query, receipt: { messageId: 'main-input-delayed', status: 'queued' } }))
  assert.equal(window.localStorage.getItem(`${current}:${send.commandId}`), null)
  assert.equal(window.localStorage.getItem(`${scope}:unopened`), null)
  assert.equal(window.localStorage.getItem(`${other}:unopened`), value)
  assert.equal(draft(document)?.value || '', '')
  assert.equal(document.querySelector('.bt-main-queue'), null)
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 1)
})

test('an older history response cannot restore a stopped reply over the current queue', async context => {
  let deferred
  const held = Promise.withResolvers()
  const original = modelInput('Earlier request', 1, 'running')
  const early = { ...history('main', [original]), activeTurn: { messageId: original.id, status: 'running' } }
  let current = early
  const { act, document, findButton, window } = await mountProduct(context, { responses: {
    'main-conversations': list,
    history: () => deferred ? held.promise : current,
  } })
  assert.ok(findButton('Stop reply'))
  deferred = true
  await act(async () => window.dispatchEvent(new window.Event('online')))
  deferred = false
  current = history('main', [{ ...original, status: 'stopped' }, modelInput('Next request', 2, 'queued')])
  await act(async () => window.dispatchEvent(new window.Event('online')))
  await act(async () => held.resolve(early))
  assert.equal(findButton('Stop reply'), undefined)
  assert.equal(document.querySelector('.bt-main-input-status').textContent, 'Reply stopped')
  assert.equal(document.querySelector('.bt-main-queue li').textContent, 'Next request')
})

test('the queue spans history pages and refreshes the original active row only when it advances', async context => {
  const rows = [modelInput('Earlier', 1, 'running'), modelInput('Second', 2, 'queued'), modelInput('Third', 3, 'queued')]
  let active = rows[0]
  const { act, document, findButton, requests, window } = await mountProduct(context, { responses: {
    'main-conversations': list,
    history: ({ before }) => ({ ...history('main', before ? rows.slice(0, 2) : rows.slice(2)),
      ...(before ? {} : { cursor: 3 }), activeTurn: { messageId: active.id, status: active.status },
      health: { state: 'running', queuedInputs: rows.filter(row => row.status === 'queued').length } }),
  } })
  const earlier = () => requests.filter(request => request.payload.before === 3).length
  const queue = () => [...document.querySelectorAll('.bt-main-queue li')].map(item => item.textContent)
  const wake = () => act(async () => window.dispatchEvent(new window.Event('online')))
  assert.equal(earlier(), 1)
  assert.deepEqual(queue(), ['Second', 'Third'])
  await wake()
  assert.equal(earlier(), 1)
  rows[0].status = 'stopped'
  active = rows[1]
  active.status = 'running'
  await wake()
  assert.equal(earlier(), 2)
  assert.deepEqual(queue(), ['Third'])
  assert.equal(document.querySelector('.bt-main-input-status').textContent, 'Reply stopped')
  assert.match(document.getElementById(findButton('Stop reply').getAttribute('aria-describedby')).textContent, /Second/u)
})

test('the current input queue is recovered across more than ten history pages', async () => {
  const rows = Array.from({ length: 1300 }, (_, index) => modelInput(`Input ${index + 1}`, index + 1,
    index === 0 ? 'running' : 'queued'))
  const page = { instanceId: 'fixture', conversationId: 'main', mainId: 'logical-main', mainSessionId: 'session-main', inputScope: 'scope',
    messages: rows.slice(-100), cursor: 1201, activeTurn: { messageId: rows[0].id, status: 'running' },
    health: { queuedInputs: 1299 } }
  const cursors = []
  const complete = await refreshInputWindow(page, [], async before => {
    cursors.push(before)
    const start = Math.max(1, before - 100)
    return { instanceId: 'fixture', conversationId: 'main', mainId: 'logical-main', mainSessionId: 'session-main', inputScope: 'scope',
      messages: rows.slice(start - 1, before - 1), ...(start > 1 ? { cursor: start } : {}) }
  })
  assert.equal(cursors.length, 12)
  assert.equal(complete.messages.length, 1300)
  assert.equal(complete.cursor, undefined)
  assert.equal(complete.messages.filter(item => item.status === 'queued').length, 1299)
})

test('a settled receipt outside the newest page loads through the matching row and rejects a stale cursor', async () => {
  const rows = Array.from({ length: 1300 }, (_, index) => modelInput(`Input ${index + 1}`, index + 1, 'completed'))
  const latest = { ...history('main', rows.slice(-100)), cursor: 1201, inputScope: 'authorized' }
  const requests = []
  const page = await refreshInputWindow(latest, [], async before => {
    requests.push(before)
    return { ...latest, messages: rows.slice(before - 101, before - 1), cursor: before - 100 }
  }, [rows[100]])
  assert.equal(requests.length, 11)
  assert.equal(page.messages[0].id, rows[100].id)
  assert.equal(page.cursor, 101)
  for (const older of [{ ...page, inputScope: 'replacement' }, { ...page, cursor: 1201 }, { ...page, cursor: -1 }]) {
    assert.equal(await refreshInputWindow(latest, [], async () => older, [rows[100]]), latest)
  }
})

test('a restarted browser checks the persisted command receipt before considering another send', async context => {
  const address = { instanceId: 'fixture', conversationId: 'second', commandId: 'restart-lost-receipt' }
  const storageKey = mainInputKey(null, address.instanceId, address.conversationId, history('second'))
  const saved = { request: { text: 'Already accepted before restart', commandId: address.commandId }, attachments: [],
    savedAt: Date.now() }
  const message = modelInput(saved.request.text, 1, 'queued')
  const { act, click, document, requests, window } = await mountProduct(context, {
    extensions: target => target.localStorage.setItem(storageKey, JSON.stringify(saved)),
    responses: {
      'main-conversations': list,
      history: query => query.commandId ? { ...query, receipt: { messageId: message.id, userSequence: 1, status: 'queued' } }
        : history(query.conversationId, query.conversationId === 'second' ? [message] : []),
      send: () => assert.fail('The restored command must be checked before any retry.'),
    },
  })
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  await act(async () => {})
  assert.deepEqual(requests.filter(item => item.endpoint === 'history' && item.payload.commandId).map(item => item.payload), [address])
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
  assert.equal(window.localStorage.getItem(storageKey), null)
  assert.equal(document.querySelector('.bt-main-input-status').textContent, 'Queued')
})

test('an unconfirmed browser journal expires after one day without resubmitting private text', async context => {
  const address = { instanceId: 'fixture', conversationId: 'second', commandId: 'expired-private-input' }
  const storageKey = mainInputKey(null, address.instanceId, address.conversationId, history('second'))
  const oldScopeKey = mainInputKey(null, 'old-fixture', 'main', history('main'))
  const saved = { request: { text: 'Private draft from an old browser session', commandId: address.commandId }, attachments: [],
    savedAt: Date.now() - 25 * 60 * 60 * 1000 }
  const { click, document, requests, window } = await mountProduct(context, {
    extensions: target => {
      target.localStorage.setItem(storageKey, JSON.stringify(saved))
      target.localStorage.setItem(oldScopeKey, JSON.stringify(saved))
    },
    responses: { 'main-conversations': list, history: query => history(query.conversationId) },
  })
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  assert.equal(draft(document).value, '')
  assert.equal(document.body.textContent.includes(saved.request.text), false)
  assert.equal(window.localStorage.getItem(storageKey), null)
  assert.equal(window.localStorage.getItem(oldScopeKey), null)
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
})

test('a new Main input instance restores its durable command and checks the receipt before resending', async context => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const entries = new Map()
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: key => entries.delete(key),
    key: index => [...entries.keys()][index] ?? null,
    get length() { return entries.size },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })

  const key = 'superagent:main-input:restart-fixture'
  const sends = []
  const first = createMainInput({ key, instanceId: 'fixture', conversationId: 'second',
    call: async (endpoint, payload) => {
      assert.equal(endpoint, 'send')
      sends.push(payload)
      throw Object.assign(new Error('Receipt lost'), { code: 'COMMIT_UNKNOWN' })
    }, onAccepted() {}, onRevoked() { return false } })
  first.update({ draft: { text: 'Private text with an uploaded attachment' }, attachments: [{ id: 'attachment-ref' }] })
  await assert.rejects(first.send({ text: 'Private text with an uploaded attachment', attachments: ['attachment-ref'] }), /Receipt lost/u)
  const name = `${key}:${sends[0].commandId}`
  const saved = JSON.parse(storage.getItem(name))
  assert.equal(saved.commandId, sends[0].commandId)
  assert.deepEqual(Object.keys(saved).sort(), ['commandId', 'savedAt'])
  first.dispose({ forget: false })

  const lookups = []
  const second = createMainInput({ key, instanceId: 'fixture', conversationId: 'second',
    call: async (endpoint, payload) => {
      lookups.push({ endpoint, payload })
      return { instanceId: 'fixture', conversationId: 'second', commandId: saved.commandId,
        receipt: { messageId: 'accepted-before-restart', status: 'queued' } }
    }, onAccepted() {}, onRevoked() { return false } })
  assert.equal(second.getSnapshot().pending.request.commandId, saved.commandId)
  assert.equal(second.getSnapshot().draft.text, '')
  await second.reconcile([])
  assert.deepEqual(lookups, [{ endpoint: 'history', payload: {
    instanceId: 'fixture', conversationId: 'second', commandId: saved.commandId,
  } }])
  assert.equal(second.getSnapshot().pending, null)
  assert.equal(storage.getItem(name), null)
  assert.equal(sends.length, 1)
  second.dispose()
})

test('two windows recover independent command identities in one Main without clearing each other', async context => {
  const scope = mainInputKey(null, 'fixture', 'main', history('main'))
  const names = ['from-desktop', 'from-browser']
  const later = Promise.withResolvers()
  const { act, requests, window } = await mountProduct(context, {
    extensions: target => {
      const now = Date.now()
      for (const [index, commandId] of names.entries()) {
        target.localStorage.setItem(`${scope}:${commandId}`, JSON.stringify({ commandId, savedAt: now - 10 + index }))
      }
    },
    responses: {
      'main-conversations': list,
      history: query => {
        if (!query.commandId) return history('main')
        if (query.commandId === names[1]) return later.promise
        return { ...query, receipt: { messageId: 'main-input-1', status: 'completed' } }
      },
    },
  })
  const checks = () => requests.filter(item => item.payload.commandId).map(item => item.payload.commandId)
  assert.deepEqual(checks(), names)
  assert.equal(window.localStorage.getItem(`${scope}:${names[0]}`), null)
  assert.ok(window.localStorage.getItem(`${scope}:${names[1]}`))
  await act(async () => later.resolve({ instanceId: 'fixture', conversationId: 'main', commandId: names[1],
    receipt: { messageId: 'main-input-2', status: 'running' } }))
  assert.deepEqual(checks(), names)
  assert.equal(window.localStorage.getItem(`${scope}:${names[1]}`), null)
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
})

test('native Main keeps individual failure, stop and attachment details available as later inputs complete', async context => {
  const messages = [modelInput('First', 1, 'failed'), modelInput('Second', 2, 'stopped'), modelInput('Third', 3, 'completed')]
  messages[0].attachments = [{ id: 'note', name: 'details.txt', bytes: 3 }]
  const { click, document } = await mountProduct(context, { native: true, responses: {
    history: () => ({ mainSessionId: 'main-fixture', messages, works: [], health: { state: 'ready' } }),
  } })
  await click(document.querySelector('.bt-main-recent summary'))
  assert.deepEqual([...document.querySelectorAll('.bt-main-receipt')].map(item => item.textContent), ['Replied', 'Reply stopped', 'Reply failed'])
  assert.match(document.querySelector('.bt-main-recent button').textContent, /details.txt/u)
})

test('an attachment retry belongs to the original Main even when another conversation uploads the same bytes', async () => {
  const entries = new Map()
  const store = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) }
  const commands = []
  const call = async (_endpoint, { commandId }) => {
    commands.push(commandId)
    if (commands.length === 1) throw new Error('Receipt lost')
    return { id: commandId }
  }
  const upload = conversationId => uploadWithRetry(call, store, 'fixture', 'workspace', { name: 'same.txt', kind: 'file', data: 'YWJj' },
    mainInputKey(null, 'fixture', conversationId, history(conversationId)))
  await assert.rejects(upload('main'), /Receipt lost/u)
  await upload('second')
  await upload('main')
  assert.equal(commands[0], commands[2])
  assert.notEqual(commands[0], commands[1])
  assert.equal(entries.size, 0)
})
