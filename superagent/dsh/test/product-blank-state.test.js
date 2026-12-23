import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

const history = messages => ({ mainSessionId: 'main-fixture', mainId: 'main', messages, works: [], health: { state: 'ready' } })

function enableMotion(window) {
  window.AnimationEvent ??= window.Event
  window.matchMedia = () => ({ matches: false })
}

test('the empty Main shows one decorative whale and stays clear once the leap ends', async context => {
  const { document, window, act, click, findButton } = await mountProduct(context, { extensions: enableMotion })
  const blank = document.querySelector('.bt-main-blank')
  assert.equal(document.querySelectorAll('.bt-main-blank svg').length, 1)
  assert.equal(blank.getAttribute('aria-hidden'), 'true')
  assert.equal(blank.querySelector('[tabindex],button,a'), null)
  await act(async () => blank.querySelector('.bt-main-blank-mark').dispatchEvent(new window.Event('animationend', { bubbles: true })))
  assert.ok(!document.querySelector('.bt-main-blank'))
  await click(findButton('Work'))
  await click(document.querySelector('.bt-pages [data-page=main]'))
  assert.ok(document.getElementById('main-message'))
  assert.ok(!document.querySelector('.bt-main-blank'))
})

test('composing dismisses the whale even if the draft is cleared before sending', async context => {
  let messages = []
  const ui = await mountProduct(context, { extensions: enableMotion, responses: {
    history: () => history(messages),
    send: request => {
      messages = [{ id: 'user-1', role: 'user', sequence: 1, text: request.text, status: 'completed' }]
      return { ...request, messageId: 'user-1', status: 'completed' }
    },
  } })
  const blank = () => ui.document.querySelector('.bt-main-blank')
  assert.ok(blank())
  await ui.fill(ui.document.getElementById('main-message'), 'Draft')
  assert.equal(blank().dataset.fading, '')
  await ui.fill(ui.document.getElementById('main-message'), '')
  await ui.act(async () => blank().dispatchEvent(new ui.window.Event('animationend', { bubbles: true })))
  assert.ok(!blank())
  await ui.fill(ui.document.getElementById('main-message'), 'First message')
  await ui.key(ui.document.getElementById('main-message'), 'Enter')
  assert.equal(ui.requests.filter(request => request.endpoint === 'send').length, 1)
  assert.ok(!blank())
})

test('adding a file fades the whale without waiting for upload or losing the attachment', async context => {
  const desk = { id: 'desk', kind: 'local', root: 'D:/Fixture', permissions: ['read', 'write'] }
  const upload = Promise.withResolvers()
  const { document, window, act } = await mountProduct(context, { extensions: enableMotion, responses: {
    'directory-options': () => ({ default: { environmentId: desk.id, root: desk.root }, directories: [desk] }),
    'execution-options': () => ({ policy: { defaultTarget: 'local', requiredPermissions: ['read'] }, environments: [desk] }),
    'attachment-upload': () => upload.promise,
  } })
  const picker = document.querySelector('.bt-main-composer input[type=file]')
  const file = new window.File(['note'], 'note.txt')
  file.arrayBuffer = async () => new TextEncoder().encode('note').buffer
  await act(async () => {
    Object.defineProperty(picker, 'files', { value: [file] })
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  const blank = document.querySelector('.bt-main-blank')
  assert.equal(blank.dataset.fading, '')
  await act(async () => blank.dispatchEvent(new window.Event('animationend', { bubbles: true })))
  await act(async () => upload.resolve({ name: file.name, environmentId: desk.id, id: 'file', bytes: 4 }))
  assert.match(document.querySelector('.bt-main-attachments').textContent, /note\.txt/u)
  assert.ok(!document.querySelector('.bt-main-blank'))
})

test('native Main pauses in the background and only a different empty conversation gets a new leap', async context => {
  const { act, window, document, click, findButton, requests } = await mountProduct(context, {
    native: true, extensions: enableMotion,
    responses: {
      'main-conversations': () => ({ items: ['main', 'second'].map(conversationId => ({
        conversationId, mainId: conversationId, titleSource: 'placeholder',
      })) }),
      history: ({ conversationId }) => ({ ...history([]), conversationId, mainId: conversationId }),
    },
  })
  const whale = () => document.querySelector('.bt-native-main-input .bt-main-blank')
  const first = whale()
  assert.ok(first)
  const visibility = hidden => act(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new window.Event('visibilitychange'))
  })
  await visibility(true)
  assert.equal(first.dataset.paused, '')
  await visibility(false)
  assert.equal(first.dataset.paused, undefined)
  await click(findButton('New conversation'))
  assert.equal(whale(), first)
  assert.ok(!requests.some(request => request.endpoint === 'main-conversation-create'))
  await act(async () => first.dispatchEvent(new window.Event('animationend', { bubbles: true })))
  assert.ok(!whale())
  const choose = index => click(document.querySelectorAll('.bt-conversation-row')[index])
  await choose(1)
  assert.ok(whale())
  await choose(0)
  assert.ok(!whale())
})

test('reduced motion skips the leap from the first frame', async context => {
  const { document } = await mountProduct(context)
  assert.ok(!document.querySelector('.bt-main-blank'))
})

test('a native session taking over product history continues the same leap', async context => {
  let mainSessionMode = 'product-history'
  const { document, window, act } = await mountProduct(context, {
    native: true, extensions: enableMotion,
    responses: { history: () => ({ ...history([]), mainSessionMode }) },
  })
  const mark = document.querySelector('.bt-main-history .bt-main-blank-mark')
  mark.getAnimations = () => [{ currentTime: 720 }]
  mainSessionMode = 'native'
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.equal(document.querySelectorAll('.bt-main-blank').length, 1)
  const resumed = document.querySelector('.bt-native-main-input .bt-main-blank-mark')
  assert.equal(resumed.style.animationDelay, '-720ms')
})

test('opening Settings pauses an unfinished leap and a motion preference change ends it for good', async context => {
  const { document, window, findButton, click, key, act } = await mountProduct(context, { extensions: enableMotion })
  const whale = () => document.querySelector('.bt-main-blank')
  // JSDOM has no animation timeline. Simulate an in-flight CSS animation when Main unmounts.
  whale().querySelector('.bt-main-blank-mark').getAnimations = () => [{ currentTime: 720 }]
  await click(findButton('Settings'))
  assert.ok(document.querySelector('.bt-superagent-settings'))
  await key(document.querySelector('.bt-superagent-settings'), 'Escape')
  assert.equal(whale().querySelector('.bt-main-blank-mark').style.animationDelay, '-720ms')
  const setMotion = motion => act(async () => {
    const storageKey = 'ds-superagent:appearance'
    window.localStorage.setItem(storageKey, JSON.stringify({ motion }))
    window.dispatchEvent(new window.StorageEvent('storage', { key: storageKey }))
  })
  await setMotion('quiet')
  assert.ok(!whale())
  await setMotion('normal')
  assert.ok(!whale())
})

test('quiet mode skips the leap even with system animations enabled', async context => {
  const { document } = await mountProduct(context, { extensions(window) {
    enableMotion(window)
    window.localStorage.setItem('ds-superagent:appearance', JSON.stringify({ motion: 'quiet' }))
  } })
  assert.ok(!document.querySelector('.bt-main-blank'))
})

test('an existing Main opens directly to its history', async context => {
  const { document } = await mountProduct(context, { extensions: enableMotion, responses: {
    history: () => history([{ id: 'prior', role: 'user', sequence: 1, status: 'completed', text: 'Earlier' }]),
  } })
  assert.ok(document.querySelector('[data-main-message-id=prior]'))
  assert.ok(!document.querySelector('.bt-main-blank'))
})
