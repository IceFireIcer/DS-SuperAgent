import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createUpstreamAdapter } from '../src/client/product-api-upstream.js'
import { installMainCells } from '../src/client/main-cells.js'
import { mountProduct } from './helpers/mount-product.js'

const first = { id: 'fixture-directory-a', root: '/fixture/directory-a', title: 'directory-a' }
const second = { id: 'fixture-directory-b', root: '/fixture/directory-b', title: 'directory-b' }
const failure = message => Promise.reject(new Error(message))

test('Main and both sidebar widths share the directory for the next accepted input', async context => {
  let pickerResult = second.root
  let sendRejected = true
  const directoryRequests = []
  const sendRequests = []
  const directoryOptions = () => ({ default: { environmentId: first.id, root: first.root }, directories: [first, second], picker: 'native' })
  const { act, click, document, fill, findButton, key, setWide, window } = await mountProduct(context, {
    responses: {
      'directory-options': directoryOptions,
      history: query => query.commandId ? { ...query, receipt: null } : { mainSessionId: 'main-fixture', messages: [] },
      'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [first, second]
        .map(entry => ({ ...entry, kind: 'local', eligible: true })) }),
      'directory-register': input => {
        directoryRequests.push(input.path)
        return input.path === second.root ? second : failure('This folder was not authorized.')
      },
      'directory-pick': () => pickerResult,
      'attachment-upload': () => ({ id: 'attachment-id', name: 'note.txt', environmentId: second.id, bytes: 4 }),
      'attachment-revoke': () => ({ revoked: true }),
      send: input => {
        sendRequests.push(input)
        if (sendRejected) throw Object.assign(new Error('Could not send this message.'), { code: 'NETWORK' })
        return { messageId: 'accepted-work', status: 'completed' }
      },
    },
  })
  const nav = document.querySelector('nav[aria-label="Work navigation"]')
  const sidebar = () => nav.querySelector('button[aria-haspopup="menu"][aria-label^="Work directory:"]')
  const composer = () => document.querySelector('.bt-main-composer button[aria-haspopup="menu"][aria-label^="Work directory:"]')
  const menu = () => document.querySelector('[role="menu"][aria-label="Work directory"]:not([inert])')
  const draft = document.querySelector('textarea')
  const send = () => document.querySelector('.bt-main-composer button[type="submit"]')
  const shows = root => {
    assert.equal(sidebar().getAttribute('aria-label'), `Work directory: ${root}`)
    const location = document.querySelector('.bt-location')
    assert.equal(location.title, root)
    assert.equal(sidebar().title, root === second.root ? root + ' · Next message only' : root)
    for (const trigger of [sidebar(), location]) {
      assert.equal(trigger.getAttribute('aria-description'), root === second.root ? 'Next message only' : null)
    }
  }

  shows(first.root)
  await click(sidebar())
  assert.equal(menu().querySelector('.bt-model-group').textContent, 'Next message only')
  assert.equal(document.activeElement.getAttribute('aria-checked'), 'true')
  await key(document.activeElement, 'ArrowDown')
  assert.equal(document.activeElement.title, second.root)
  await click(document.activeElement)
  shows(second.root)
  assert.equal(document.activeElement, sidebar())

  await setWide(false)
  shows(second.root)
  await click(sidebar())
  await key(document.activeElement, 'ArrowUp')
  assert.equal(document.activeElement.title, first.root)
  await key(document.activeElement, 'Escape')
  assert.equal(menu(), null)
  assert.equal(document.activeElement, sidebar())
  await setWide(true)
  shows(second.root)

  await click(sidebar())
  await key(document.activeElement, 'Tab')
  assert.equal(menu(), null)
  assert.equal(document.activeElement, sidebar())

  pickerResult = null
  await click(sidebar())
  await click(findButton('Choose a folder…', menu()))
  shows(second.root)
  assert.deepEqual(directoryRequests, [second.root])
  pickerResult = '/fixture/denied'
  await click(sidebar())
  await click(findButton('Choose a folder…', menu()))
  assert.match(nav.querySelector('[role="alert"]').textContent, /not authorized/u)
  shows(second.root)
  pickerResult = first.root
  await click(sidebar())
  await click(findButton('Choose a folder…', menu()))
  shows(first.root)
  assert.deepEqual(directoryRequests, [second.root, '/fixture/denied'])
  await click(document.querySelector('.bt-location'))
  await click(composer())
  await click(menu().querySelector(`button[title="${second.root}"]`))
  shows(second.root)

  const filePicker = document.querySelector('.bt-main-composer input[type="file"]')
  const file = new window.File(['note'], 'note.txt', { type: 'text/plain' })
  file.arrayBuffer = async () => new TextEncoder().encode('note').buffer
  await act(async () => {
    Object.defineProperty(filePicker, 'files', { value: [file] })
    filePicker.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  const uploadDeadline = Date.now() + 2_000
  while (!findButton('Remove note.txt') && Date.now() < uploadDeadline) await act(async () => wait(20))
  assert.ok(findButton('Remove note.txt'), document.querySelector('.bt-main-composer [role="alert"]')?.textContent)
  await click(sidebar())
  await key(document.activeElement, 'ArrowUp')
  await click(document.activeElement)
  assert.match(nav.querySelector('[role="alert"]').textContent, /Remove attached files/u)
  shows(second.root)
  await click(findButton('Remove note.txt'))

  await click(document.querySelector('.bt-location'))
  await click(composer())
  await act(async () => document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
  assert.equal(menu(), null)
  assert.equal(document.activeElement, composer())
  await fill(draft, 'Write the next note.')
  await click(send())
  assert.match(document.querySelector('.bt-main-composer [role="alert"]').textContent, /Could not send/u)
  shows(second.root)
  assert.equal(draft.value, 'Write the next note.')
  sendRejected = false
  await click(send())
  shows(first.root)
  assert.equal(draft.value, '')
  assert.equal(sendRequests.length, 2)
  assert.deepEqual(sendRequests.map(({ environmentId, target }) => ({ environmentId, target })), [
    { environmentId: second.id, target: 'local-only' }, { environmentId: second.id, target: 'local-only' },
  ])
  assert.equal(sendRequests[0].commandId, sendRequests[1].commandId)
})

test('the next-message folder can be reset by typing the default even after a late browse response', async context => {
  const listing = Promise.withResolvers()
  const { act, click, document, fill, findButton, key, requests } = await mountProduct(context, { responses: {
    'directory-options': () => ({ default: { environmentId: first.id, root: first.root }, directories: [first, second], picker: 'browse' }),
    'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [first, second]
      .map(entry => ({ ...entry, kind: 'local', eligible: true })) }),
    'directory-list': () => listing.promise,
    'directory-register': input => input.path === second.root ? second : failure('Unexpected folder registration.'),
    send: input => ({ messageId: input.commandId, status: 'completed' }),
  } })
  const trigger = () => document.querySelector('.bt-main-composer .bt-folder-trigger')
  const menu = () => document.querySelector('[role="menu"][aria-label="Work directory"]:not([inert])')
  const send = async text => {
    await fill(document.querySelector('#main-message'), text)
    await click(document.querySelector('.bt-main-composer button[type="submit"]'))
  }
  const chooseSecond = async () => {
    await click(document.querySelector('.bt-location'))
    await click(trigger())
    await click(menu().querySelector(`button[title="${second.root}"]`))
    assert.match(trigger().textContent, /Next message only/u)
  }

  await send('Work in the default folder.')
  await chooseSecond()
  await send('Use the second folder once.')
  assert.equal(document.querySelector('.bt-location').title, first.root)
  await chooseSecond()
  await click(trigger())
  await click(findButton('Browse folders…', menu()))
  await click(findButton('Enter a path…', menu()))
  const field = menu().querySelector('input')
  await fill(field, first.root)
  await act(async () => listing.resolve({ path: second.root, entries: [], crumbs: [] }))
  assert.equal(menu().querySelector('input'), field)
  await key(field, 'Enter')
  assert.equal(trigger().title, first.root)
  await send('Continue in the default folder.')
  assert.deepEqual(requests.filter(item => item.endpoint === 'send').map(item => item.payload.environmentId),
    [first.id, second.id, first.id])
  assert.deepEqual(requests.filter(item => item.endpoint === 'directory-register').map(item => item.payload.path),
    [second.root, second.root])
  assert.equal(requests.some(item => item.endpoint === 'directory-default-save'), false)
})

test('Main can send its first input before an instance default exists', async context => {
  const { act, click, document, fill, requests } = await mountProduct(context, {
    responses: {
      'directory-options': () => ({ default: null, directories: [], picker: 'native' }),
      'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [] }),
      send: () => ({ messageId: 'first-input', status: 'completed' }),
    },
  })
  const deadline = Date.now() + 2_000
  while (!document.querySelector('.bt-main-composer[data-main-input-ready]') && Date.now() < deadline) {
    await act(async () => wait(20))
  }
  const sidebar = () => document.querySelector('nav button[aria-label^="Work directory:"]')
  assert.equal(sidebar(), null)
  await fill(document.querySelector('textarea'), 'Start work here.')
  await click(document.querySelector('.bt-main-composer button[type="submit"]'))
  const sent = requests.find(({ endpoint }) => endpoint === 'send').payload
  assert.equal(sent.target, 'auto')
  assert.equal(Object.hasOwn(sent, 'environmentId'), false)
  assert.equal(requests.some(({ endpoint }) => endpoint === 'directory-default-save'), false)
  assert.equal(sidebar(), null)
  assert.equal(document.querySelector('.bt-main-composer button[aria-haspopup="menu"][aria-label^="Work directory:"]'), null)
})

test('the desktop composer is ready when the authorized execution options arrive', async context => {
  const catalog = Promise.withResolvers()
  const { act, click, document, fill, requests } = await mountProduct(context, { responses: {
    'directory-options': () => ({ default: { environmentId: first.id, root: first.root }, directories: [first] }),
    'execution-options': () => catalog.promise,
    send: () => ({ messageId: 'ready-input', status: 'completed' }),
  } })
  const composer = document.querySelector('.bt-main-composer')
  assert.equal(composer.hasAttribute('data-main-input-ready'), false)
  await fill(composer.querySelector('textarea'), 'Keep this draft while initializing.')
  const send = composer.querySelector('button[type="submit"]')
  assert.equal(send.disabled, true)
  assert.equal(requests.some(request => request.endpoint === 'send'), false)
  await act(async () => catalog.resolve({ policy: { defaultTarget: 'local-only' }, environments: [{ ...first, kind: 'local' }] }))
  assert.equal(composer.hasAttribute('data-main-input-ready'), true)
  await click(send)
  assert.equal(requests.find(request => request.endpoint === 'send').payload.environmentId, first.id)
})

test('retry checks a lost receipt and keeps an accepted provider failure without sending the command twice', async context => {
  const admitted = new Map()
  const submitted = []
  const checked = []
  const { click, document, fill, findButton, key } = await mountProduct(context, { responses: {
    history: query => {
      if (!query.commandId) return { mainSessionId: 'main-fixture', messages: [] }
      checked.push(query.commandId)
      return { ...query, receipt: admitted.get(query.commandId) ?? null }
    },
    'directory-options': () => ({ default: { environmentId: first.id, root: first.root }, directories: [first] }),
    'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [{ ...first, kind: 'local', eligible: true }] }),
    send: input => {
      submitted.push(input)
      if (!admitted.has(input.commandId)) {
        admitted.set(input.commandId, { messageId: 'accepted-input', status: 'failed' })
        throw Object.assign(new Error('The response did not arrive.'), { code: 'NETWORK' })
      }
      return admitted.get(input.commandId)
    },
  } })
  const draft = document.querySelector('#main-message')
  await fill(draft, 'Keep my original message.')
  await key(draft, 'Enter')
  assert.match(document.querySelector('.bt-main-composer [role=alert]').textContent, /did not arrive/u)
  assert.equal(draft.value, 'Keep my original message.')
  await click(findButton('Send again'))
  assert.equal(admitted.size, 1)
  assert.equal(submitted.length, 1)
  assert.deepEqual(checked, [submitted[0].commandId])
  assert.equal(draft.value, '')
  assert.match(document.querySelector('.bt-main-composer [role=alert]').textContent, /Your message is saved/u)
})

test('the folder adapter uses the active Host backend and preserves Host paths on refresh', async () => {
  const folder = { id: 'drive', root: 'D:\\Work dir\\', title: 'Work dir' }
  let picker
  const call = createUpstreamAdapter(async (endpoint, payload) => {
    if (endpoint === 'open') return { instanceId: 'local', mainId: 'main', mainSessionId: 'main-session' }
    assert.equal(endpoint, 'directory-options')
    assert.deepEqual(payload, { instanceId: 'local' })
    return { picker, directories: [folder], default: { ...first, unavailable: true } }
  })
  for (const backend of ['native', 'browse', null, 'unknown']) {
    picker = backend
    const options = await call('folders')
    assert.equal(options.picker, picker === 'unknown' ? null : picker)
    assert.equal(options.team, undefined)
    assert.deepEqual(options.folders, [{ path: folder.root, title: folder.title }])
  }
})

test('the Main turn tail follows the bound Session through the slot hook', () => {
  const entries = new Map()
  const slots = {
    inject: (_name, install) => install(),
    register(options, component) {
      entries.set(options.name, { options, component })
      return () => entries.delete(options.name)
    },
  }
  const start = { type: 'turn/start', seq: 4, time: 1_800_001 }
  const eventSource = { getSnapshot: () => ({ entries: [{ event: start }] }), subscribe: () => () => {} }
  const dispose = installMainCells({ slots, sessions: { binding: id => id === 'main' ? { eventSource } : undefined } })
  const { options, component } = entries.get('conversation.chat.turnTail')
  const render = sessionId => {
    const { hooks } = options.inject(sessionId)
    return component({ turn: { end: { seq: 3, time: 1 } }, useMainEvents: select => select(hooks.mainEvents.getSnapshot()) })
  }
  assert.equal(render('main').props.role, 'separator')
  assert.equal(render('withdrawn'), null)
  start.time -= 1
  assert.equal(render('main'), null)
  const failureCell = entries.get('conversation.chat.node')
  assert.equal(failureCell.options.key, 'turn-error')
  for (const [code, message] of [['CONTENT_REFUSED', 'The model service refused the request'],
    ['INVALID_TOOL_ARGUMENTS', 'The model supplied invalid tool arguments.']]) {
    const row = failureCell.component({ node: { data: { code } }, t: key => key })
    assert.equal(row.props.children[1].props.children, message)
  }
  dispose()
  assert.equal(entries.size, 0)
})
