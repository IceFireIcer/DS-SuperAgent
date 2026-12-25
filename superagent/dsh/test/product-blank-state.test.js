import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { sendMockReply } from '../dev/mock-llm.mjs'
import { welcomeProjects } from '../src/client/main-welcome.js'
import { createSource } from '../src/client/sources.js'
import { mountProduct } from './helpers/mount-product.js'

const history = messages => ({ mainSessionId: 'main-fixture', mainId: 'main', messages, works: [], health: { state: 'ready' } })

function enableMotion(window) {
  window.AnimationEvent ??= window.Event
  window.matchMedia = () => ({ matches: false })
}

function nativeBinding(initial = {}) {
  return {
    session: createSource({ sessionId: 'main-fixture', openState: 'open', historyLoadStatus: 'idle',
      pendingSubmissions: [], hasMore: false, blank: true, ...initial }),
    eventSource: createSource({ entries: [], hasMore: false }),
  }
}

function assertStatic(document) {
  const blank = document.querySelector('.bt-main-blank')
  assert.ok(blank?.querySelector('.bt-main-welcome > .bt-main-blank-mark > .bt-brand-whale > svg'))
  assert.equal(blank.dataset.entering, undefined)
  assert.equal(blank.dataset.fading, undefined)
  assert.match(blank.querySelector('h1.bt-main-greeting').textContent, /^Good (morning|afternoon|evening)$/u)
  assert.equal(blank.querySelector('p.bt-main-prompt').textContent, 'What shall we create today?')
  assert.equal(blank.querySelector('.bt-main-recent-project'), null)
}

test('the empty product Main keeps the official mark and greeting after a single entrance', async context => {
  const { document, window, act, click, findButton } = await mountProduct(context, { extensions: enableMotion })
  const blank = document.querySelector('.bt-main-history > .bt-main-messages > .bt-main-blank')
  assert.equal(document.querySelectorAll('.bt-main-blank svg').length, 1)
  assert.equal(document.querySelectorAll('.bt-main-composer #main-message').length, 1)
  assert.equal(blank.dataset.entering, '')
  assert.equal(blank.getAttribute('aria-hidden'), null)
  assert.equal(blank.querySelector('.bt-main-blank-mark').getAttribute('aria-hidden'), 'true')
  assert.equal(blank.querySelector('[tabindex],button,a'), null)
  await act(async () => blank.querySelector('.bt-main-blank-mark').dispatchEvent(new window.Event('animationend', { bubbles: true })))
  assertStatic(document)
  await click(findButton('Work'))
  await click(document.querySelector('.bt-pages [data-page=main]'))
  assert.ok(document.getElementById('main-message'))
  assertStatic(document)
})

function projectRow(conversationId, projectId, projectName, updatedAt) {
  return { conversationId, mainId: conversationId, updatedAt,
    placement: { mainId: conversationId, projectId, projectName } }
}

test('welcome projects use authorized identities and activity, independent of pins, groups and duplicate names', () => {
  const conversations = [projectRow('old', 'first', 'Pinned', 10), projectRow('main', 'current', 'Notes', 60),
    projectRow('other', 'second', 'Notes', 30), projectRow('copy', 'current', 'Notes', 90),
    projectRow('older', 'second', 'Notes', 20), projectRow('missing', 'unknown', '  ', 100),
    projectRow('invalid', 'invalid', 'Invalid', NaN), projectRow('stale', 'hidden', 'Hidden', 200)]
  conversations[0].placement.pinned = true
  conversations[1].placement.groupId = 'manual'
  conversations.at(-1).placement.mainId = 'previous'
  const state = { conversationId: 'main', conversations }
  const expected = { current: 'Notes', recent: 'Notes' }
  assert.deepEqual(welcomeProjects(state), expected)
  assert.deepEqual(welcomeProjects({ ...state, conversations: conversations.toReversed() }), expected)
  assert.deepEqual(welcomeProjects(state, { projectId: 'removed', project: 'Removed', blocked: true }), expected)
  assert.deepEqual(welcomeProjects({ ...state, conversations: [conversations[1], conversations[3]] }),
    { current: 'Notes', recent: undefined })
  assert.deepEqual(welcomeProjects({ ...state, connection: { connected: true } }, { projectId: 'old', project: 'Old' }), {})
})

test('welcome projects follow the execution location through a draft and the first send', async context => {
  const folder = { id: 'desk', root: '/fixture/desk', title: 'Desk' }
  const project = { id: 'design', name: 'Design', environmentIds: [folder.id] }
  const workspace = { id: 'team', name: 'Team', projectIds: [project.id] }
  const longName = '<Notes> & ' + '长名称'.repeat(32)
  const items = [projectRow('main', 'notes', longName, 30), projectRow('other', project.id, project.name, 40)]
  const { document, click, fill, key, requests } = await mountProduct(context, { responses: {
    'main-conversations': () => ({ items }),
    'directory-options': () => ({ default: { root: folder.root, environmentId: folder.id }, directories: [folder] }),
    'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [{ ...folder, kind: 'local' }] }),
    'workspace-list': () => ({ projects: [project], workspaces: [workspace] }),
    send: request => ({ messageId: request.commandId, status: 'completed' }),
  } })
  const welcome = () => document.querySelector('.bt-main-welcome')
  const prompt = () => welcome().querySelector('p.bt-main-prompt')
  const recent = () => welcome().querySelector('p.bt-main-prompt + p.bt-main-recent-project')
  const first = welcome()
  assert.equal(prompt().textContent, 'What shall we create in ' + longName + ' today?')
  assert.equal(recent().textContent, 'Recent project　Design')
  await click(document.querySelector('.bt-main-composer button.bt-location'))
  await click([...document.querySelectorAll('.bt-location-choices [role=menuitemradio]')]
    .find(item => item.textContent.includes('Team / Design')))
  assert.equal(welcome(), first)
  assert.equal(prompt().textContent, 'What shall we create in Design today?')
  assert.equal(recent().textContent, 'Recent project　' + longName)
  assert.equal(welcome().querySelector('button, a, notes'), null)
  const field = document.getElementById('main-message')
  await fill(field, 'Start')
  assert.equal(welcome(), null)
  await fill(field, '')
  assert.equal(prompt().textContent, 'What shall we create in Design today?')
  assert.ok(!document.querySelector('.bt-main-blank[data-entering]'))
  await fill(field, 'Start')
  await key(field, 'Enter')
  const sent = requests.find(request => request.endpoint === 'send').payload
  assert.equal(sent.projectId, project.id)
  assert.equal(sent.workspaceId, workspace.id)
  assert.equal(sent.environmentId, folder.id)
  assert.equal(sent.conversationId, 'main')
})

test('welcome projects discard history from a previous Main after switching conversations', async context => {
  const late = Promise.withResolvers()
  const items = [projectRow('main', 'previous', 'Previous', 0), projectRow('second', 'active', 'Active', 40)]
  const { document, click, act } = await mountProduct(context, { responses: {
    'main-conversations': () => ({ items }),
    history: ({ conversationId }) => conversationId === 'main' ? late.promise : { ...history([]), conversationId, mainId: 'second' },
  } })
  assert.equal(document.querySelector('.bt-main-welcome'), null)
  await click(document.querySelector('[data-nav-key="second"]'))
  const welcome = document.querySelector('.bt-main-welcome')
  assert.equal(welcome.querySelector('.bt-main-prompt').textContent, 'What shall we create in Active today?')
  await act(async () => late.resolve({ ...history([]), conversationId: 'main', conversation: { ...items[0], updatedAt: 90 } }))
  assert.equal(document.querySelector('.bt-main-welcome'), welcome)
  assert.doesNotMatch(welcome.textContent, /Previous/u)
})

test('drafts hide the welcome until cleared, then sending the first message shows the mock reply', async context => {
  let messages = []
  const ui = await mountProduct(context, { extensions: enableMotion, responses: {
    history: () => history(messages),
    send: request => {
      let reply
      sendMockReply({ writeHead: status => assert.equal(status, 200), end: body => { reply = JSON.parse(body) } },
        { model: 'mock' }, 'mock-1', { type: 'text', text: 'Received: ' + request.text })
      messages = [{ id: 'user-1', role: 'user', sequence: 1, text: request.text, status: 'completed' },
        { id: 'reply:user-1', role: 'main', sequence: 2, text: reply.content[0].text, status: 'completed' }]
      return { ...request, messageId: 'user-1', status: 'completed' }
    },
  } })
  const blank = () => ui.document.querySelector('.bt-main-blank')
  const field = () => ui.document.getElementById('main-message')
  assert.ok(blank())
  await ui.fill(field(), 'Draft')
  assert.equal(blank().dataset.fading, '')
  await ui.click(ui.findButton('Work'))
  await ui.click(ui.document.querySelector('.bt-pages [data-page=main]'))
  assert.equal(field().value, 'Draft')
  assert.equal(blank(), null)
  await ui.fill(field(), '')
  assertStatic(ui.document)
  await ui.fill(field(), 'First message')
  await ui.key(field(), 'Enter')
  assert.equal(field().value, '')
  assert.match(ui.document.querySelector('.bt-main-history').textContent, /Received: First message/u)
  assert.equal(ui.requests.filter(request => request.endpoint === 'send').length, 1)
  assert.ok(!blank())
})

test('adding a file fades the whale without waiting for upload or losing the attachment', async context => {
  const desk = { id: 'desk', kind: 'local', root: 'D:/Fixture', permissions: ['read', 'write'] }
  const upload = Promise.withResolvers()
  const { document, window, act, click, findButton } = await mountProduct(context, { extensions: enableMotion, responses: {
    'directory-options': () => ({ default: { environmentId: desk.id, root: desk.root }, directories: [desk] }),
    'execution-options': () => ({ policy: { defaultTarget: 'local', requiredPermissions: ['read'] }, environments: [desk] }),
    'attachment-upload': () => upload.promise,
    'attachment-revoke': ({ id }) => ({ id, state: 'revoked' }),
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
  await act(async () => delay(180))
  assert.equal(document.querySelector('.bt-main-blank'), null)
  await act(async () => upload.resolve({ name: file.name, environmentId: desk.id, id: 'file', bytes: 4 }))
  assert.match(document.querySelector('.bt-main-attachments').textContent, /note\.txt/u)
  assert.ok(!document.querySelector('.bt-main-blank'))
  await click(findButton('Remove note.txt'))
  assert.equal(document.querySelector('.bt-main-attachments'), null)
  assertStatic(document)
})

test('native Main pauses in the background and only another empty conversation has a fresh entrance', async context => {
  const { act, window, document, click, findButton, requests } = await mountProduct(context, {
    native: true, nativeBinding: nativeBinding(), extensions: enableMotion,
    responses: {
      'main-conversations': () => ({ items: ['main', 'second'].map(conversationId => ({
        conversationId, mainId: conversationId, titleSource: 'placeholder',
      })) }),
      history: ({ conversationId }) => ({ ...history([]), conversationId, mainId: conversationId }),
    },
  })
  const whale = () => document.querySelector('.bt-native-main-input > .bt-main-blank')
  const first = whale()
  assert.equal(first.dataset.entering, '')
  const visibility = hidden => act(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new window.Event('visibilitychange'))
  })
  await visibility(true)
  assert.equal(first.dataset.paused, '')
  await visibility(false)
  assert.equal(first.dataset.paused, undefined)
  await act(async () => first.querySelector('.bt-main-blank-mark').dispatchEvent(new window.Event('animationend', { bubbles: true })))
  await click(findButton('New conversation'))
  assert.equal(whale(), first)
  assert.ok(!requests.some(request => request.endpoint === 'main-conversation-create'))
  assertStatic(document)
  const choose = index => click(document.querySelectorAll('.bt-conversation-row')[index])
  await choose(1)
  assert.equal(whale().dataset.entering, '')
  await choose(0)
  assertStatic(document)
})

test('reduced motion displays the complete static welcome on the first frame', async context => {
  const { document } = await mountProduct(context)
  assertStatic(document)
})

test('a native session taking over product history waits for both snapshots and stays static', async context => {
  let mainSessionMode = 'product-history'
  const binding = nativeBinding({ openState: 'loading' })
  const { document, window, act } = await mountProduct(context, {
    native: true, nativeBinding: binding, extensions: enableMotion,
    responses: { history: () => ({ ...history([]), mainSessionMode }) },
  })
  assert.ok(document.querySelector('.bt-main-history .bt-main-blank[data-entering]'))
  mainSessionMode = 'native'
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.equal(document.querySelector('.bt-main-blank'), null)
  await act(async () => binding.session.set(current => ({ ...current, openState: 'open' })))
  assert.equal(document.querySelectorAll('.bt-main-blank').length, 1)
  assert.ok(document.querySelector('.bt-native-main-input > .bt-main-blank'))
  assertStatic(document)
})

test('returning from Settings or changing the motion preference leaves the welcome static', async context => {
  const { document, window, findButton, click, key, act } = await mountProduct(context, { extensions: enableMotion })
  const whale = () => document.querySelector('.bt-main-blank')
  assert.equal(whale().dataset.entering, '')
  const setMotion = motion => act(async () => {
    const storageKey = 'ds-superagent:appearance'
    window.localStorage.setItem(storageKey, JSON.stringify({ motion }))
    window.dispatchEvent(new window.StorageEvent('storage', { key: storageKey }))
  })
  await setMotion('quiet')
  assertStatic(document)
  await setMotion('normal')
  assertStatic(document)
  await click(findButton('Settings'))
  assert.ok(document.querySelector('.bt-superagent-settings'))
  await key(document.querySelector('.bt-superagent-settings'), 'Escape')
  assertStatic(document)
})

test('quiet mode skips the entrance even with system animations enabled', async context => {
  const { document } = await mountProduct(context, { extensions(window) {
    enableMotion(window)
    window.localStorage.setItem('ds-superagent:appearance', JSON.stringify({ motion: 'quiet' }))
  } })
  assertStatic(document)
})

test('a late product history opens directly to its prior messages', async context => {
  const page = Promise.withResolvers()
  const { document, act } = await mountProduct(context, { extensions: enableMotion, responses: { history: () => page.promise } })
  assert.equal(document.querySelector('.bt-main-blank'), null)
  await act(async () => page.resolve(history([{ id: 'prior', role: 'user', sequence: 1, status: 'completed', text: 'Earlier' }])))
  assert.ok(document.querySelector('[data-main-message-id=prior]'))
  assert.ok(!document.querySelector('.bt-main-blank'))
})

test('a new blank Main restores the history reading position on return and reuses only the empty Main', async context => {
  const items = [{ conversationId: 'main', mainId: 'main', title: 'Original' }]
  const older = [{ id: 'earlier', sequence: 1, status: 'completed', role: 'user', text: 'Earlier' }]
  const page = Promise.withResolvers()
  let returning = false
  const ui = await mountProduct(context, { extensions: enableMotion, responses: {
    'main-conversations': () => ({ items }),
    'main-conversation-create': ({ commandId }) => {
      const created = { conversationId: 'new:' + commandId, mainId: 'created', titleSource: 'placeholder' }
      items.unshift(created)
      return created
    },
    history: ({ conversationId }) => {
      if (conversationId !== 'main') return { ...history([]), conversationId, mainId: 'created' }
      return returning ? page.promise : history(older)
    },
  } })
  const { document, window, act, click } = ui
  const scroll = document.querySelector('.bt-main-history')
  Object.defineProperties(scroll, { scrollHeight: { value: 1400 }, clientHeight: { value: 400 } })
  scroll.scrollTop = 320
  await act(async () => scroll.dispatchEvent(new window.Event('scroll')))
  const create = () => click(document.querySelector('.bt-sidebar-new'))
  await create()
  assert.ok(document.querySelector('.bt-main-blank[data-entering]'))
  assert.equal(document.activeElement, document.getElementById('main-message'))
  returning = true
  await click(document.querySelector('[data-nav-key="main"]'))
  assert.equal(document.querySelector('.bt-main-blank'), null)
  await act(async () => page.resolve(history(older)))
  assert.ok(document.querySelector('[data-main-message-id=earlier]'))
  assert.equal(document.querySelector('.bt-main-history').scrollTop, 320)
  await click(document.querySelector('[data-nav-key="created"]'))
  assertStatic(document)
  await create()
  assert.equal(ui.requests.filter(item => item.endpoint === 'main-conversation-create').length, 1)
  assertStatic(document)
})

test('native history, pending submissions and activity take precedence even when product history is empty', async context => {
  const binding = nativeBinding({ openState: 'loading' })
  const { document, act } = await mountProduct(context, { native: true, nativeBinding: binding, extensions: enableMotion })
  const blank = () => document.querySelector('.bt-main-blank')
  const change = update => act(async () => binding.session.set(current => ({ ...current, ...update })))
  const events = (...types) => act(async () => binding.eventSource.set({ hasMore: false,
    entries: types.map((type, seq) => ({ event: { type, seq, data: { id: 'native' } } })) }))
  assert.equal(blank(), null)
  await events('user/message')
  await change({ openState: 'open' })
  assert.equal(blank(), null)
  await events('assistant/message')
  assert.equal(blank(), null)
  await change({ historyLoadStatus: 'pendingConsumption' })
  await events()
  assert.equal(blank(), null)
  await change({ historyLoadStatus: 'error' })
  assert.equal(blank(), null)
  await change({ historyLoadStatus: 'idle', hasMore: true })
  assert.equal(blank(), null)
  await change({ hasMore: false, running: true })
  assert.equal(blank(), null)
  await change({ running: false, pendingSubmissions: [{}] })
  assert.equal(blank(), null)
  await change({ pendingSubmissions: [], sessionId: 'other' })
  assert.equal(blank(), null)
  await change({ sessionId: 'main-fixture' })
  assert.equal(blank().dataset.entering, '')
  await events('turn/start')
  assert.equal(blank(), null)
})

test('partial history, an active turn, errors and a handoff each take priority over the welcome', async context => {
  let page = { ...history([]), cursor: 2 }
  const { document, window, act } = await mountProduct(context, { responses: { history: () => page } })
  const refresh = async next => {
    page = next
    await act(async () => window.dispatchEvent(new window.Event('online')))
    assert.equal(document.querySelector('.bt-main-blank'), null)
  }
  assert.equal(document.querySelector('.bt-main-blank'), null)
  assert.ok(document.querySelector('.bt-main-history-more'))
  await refresh({ ...history([]), activeTurn: { messageId: 'active', status: 'running' } })
  assert.ok(document.querySelector('[data-action=stop-main]'))
  await refresh({ ...history([]), health: { state: 'degraded' } })
  assert.ok(document.querySelector('.bt-main-health-warning'))
  await refresh(history([{ id: 'main-session-rollover:child', role: 'system', sequence: 7, status: 'completed',
    text: 'Main context rolled over.', handoff: { generation: 2, throughSeq: 4 } }]))
  assert.ok(document.querySelector('[data-main-handoff]'))
})

test('a workspace without active conversations retains its creation action', async context => {
  const { document } = await mountProduct(context, { responses: {
    'main-conversations': () => ({ scope: 'fixture', items: [],
      organization: { revision: 1, view: 'flat', placements: [], groups: [], attention: [] } }),
  } })
  assert.ok(document.querySelector('.bt-empty-conversations button:enabled'))
  assert.equal(document.querySelector('.bt-main-blank, #main-message'), null)
})

test('a waiting Work question takes priority on an otherwise empty Main', async context => {
  const work = { brief: { id: 'brief', workItemId: 'item', goal: 'Review a note' },
    receipt: { status: 'accepted', ticketId: 'ticket' }, status: 'waiting',
    control: { workItemId: 'item', ticketId: 'ticket', assignment: { generation: 'generation' },
      permissions: { actorId: 'fixture', canAnswer: true },
      attention: { id: 'attention', status: 'waiting', version: 1, question: 'Keep the heading?', options: ['Keep it'] } } }
  const { document } = await mountProduct(context, { extensions: enableMotion, responses: {
    history: () => ({ ...history([]), works: [work] }),
    'work-question-read': () => ({ read: true }),
  } })
  assert.match(document.querySelector('[data-main-question]').textContent, /Keep the heading/u)
  assert.equal(document.querySelector('.bt-main-blank'), null)
  assert.equal(document.querySelectorAll('#main-message').length, 1)
})

test('the accepted first input keeps the welcome hidden while durable history is delayed', async context => {
  const next = Promise.withResolvers()
  let accepted = false
  const ui = await mountProduct(context, { responses: {
    history: () => accepted ? next.promise : history([]),
    send: () => {
      accepted = true
      return { messageId: 'first', status: 'queued' }
    },
  } })
  assertStatic(ui.document)
  const field = ui.document.getElementById('main-message')
  await ui.fill(field, 'First')
  await ui.key(field, 'Enter')
  assert.equal(accepted, true)
  assert.equal(field.value, '')
  assert.equal(ui.document.querySelector('.bt-main-blank'), null)
  await ui.act(async () => next.resolve(history([{ id: 'first', role: 'user', sequence: 1, text: 'First', status: 'completed' }])))
  assert.ok(ui.document.querySelector('[data-main-message-id=first]'))
  assert.equal(ui.document.querySelector('.bt-main-blank'), null)
})

test('local greetings change at six, noon and eighteen, across midnight and after window restoration', async context => {
  let now = new Date(2026, 11, 25, 5, 59)
  let timer
  const { document, window, act } = await mountProduct(context, { extensions(browser) {
    browser.Date = class extends Date {
      constructor(value = now) { super(value) }
    }
    const schedule = browser.setTimeout.bind(browser)
    browser.setTimeout = (callback, ms, ...args) => {
      if (ms < 60_000) return schedule(callback, ms, ...args)
      timer = { callback, ms }
      return 0
    }
  } })
  const greeting = () => document.querySelector('.bt-main-greeting').textContent
  const cross = async expected => {
    now = new Date(now.getTime() + timer.ms)
    await act(async () => timer.callback())
    assert.equal(greeting(), expected)
  }
  assert.equal(greeting(), 'Good evening')
  assert.equal(timer.ms, 60_000)
  await cross('Good morning')
  assert.equal(timer.ms, 6 * 3_600_000)
  await cross('Good afternoon')
  assert.equal(timer.ms, 6 * 3_600_000)
  await cross('Good evening')
  assert.equal(timer.ms, 12 * 3_600_000)
  now = new Date(2026, 11, 26, 0, 1)
  await act(async () => window.dispatchEvent(new window.Event('focus')))
  assert.equal(greeting(), 'Good evening')
  await cross('Good morning')
  now = new Date(2026, 11, 26, 17, 59)
  await act(async () => document.dispatchEvent(new window.Event('visibilitychange')))
  assert.equal(greeting(), 'Good afternoon')
  assert.equal(timer.ms, 60_000)
  await cross('Good evening')
})

for (const [language, prompt] of [['zh', '我们今天要创造什么？'], ['zh-TW', '我們今天要創造什麼？']]) {
  test('the welcome uses the active ' + language + ' dictionary', async context => {
    let dictionary
    const locale = {
      register(_namespace, id, entries) { if (id === language) dictionary = entries },
      bind: () => key => dictionary[key] ?? key,
      getLocale: () => ({ active: language }),
    }
    const { document } = await mountProduct(context, { remotes: { locale } })
    assert.match(document.querySelector('.bt-main-greeting').textContent, /^(上午好|下午好|晚上好)$/u)
    assert.equal(document.querySelector('.bt-main-prompt').textContent, prompt)
  })
}
