import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h, Fragment } from 'react'
import { NOTIFY_CHANGE, NOTIFY_KEY } from '../src/client/notification-preferences.js'
import { installProductShell } from '../src/client/product-shell.js'
import { NOTIFICATION_CSS, ShellNotificationWatcher } from '../src/client/shell-notifications.js'
import { shellNotificationZh, shellNotificationZhTw } from '../src/client/shell-notification-i18n.js'

const notice = (key, kind = 'question', extra = {}) => ({
  instanceId: 'local', audience: 'account', focusId: 'fact-' + key, revision: 'r1', key, kind, ...extra,
})
const page = (...items) => ({ audience: 'account', items })
const first = notice('one')
const second = notice('two')
const approval = notice('approve', 'approval')
const review = notice('review', 'review')

async function mount(context, { web, legacy, cold } = {}) {
  const { window } = new JSDOM('<input value="Unsent draft"><main></main>', { url: 'http://localhost/', pretendToBeVisual: true })
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window) }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const state = { notificationScope: 'local', notificationIdentity: 'connection', notificationPosition: 0, header: true }
  const fixture = { calls: [], sent: [], opened: [], badges: [], cleared: 0, toasts: [], result: page() }
  window.setInterval = callback => { fixture.tick = callback; return 1 }
  window.clearInterval = () => { fixture.tick = undefined }
  if (!web) window.dsSuperagentApp = {
    notify: value => fixture.sent.push(value),
    setBadge: count => fixture.badges.push(count),
    clearNotifications() { fixture.cleared += 1; cold = undefined },
    onOpenSession(callback) {
      fixture.listener = callback
      if (cold) {
        void callback(cold)
        cold = undefined
      }
      return () => { fixture.listener = undefined }
    },
  }
  const props = {
    useShell: () => state,
    onOpenNotice: target => fixture.opened.push(target),
    onOpenMain: () => fixture.opened.push('main'),
    showNotice: body => fixture.toasts.push(body),
  }
  if (!legacy) props.readNotices = (instanceId, signal) => {
    fixture.calls.push({ instanceId, signal })
    if (fixture.result instanceof Error) throw fixture.result
    return Promise.resolve(fixture.result)
  }
  const slots = new Map()
  const ctx = { effect() {}, slots: {
    inject: (_name, install) => install(),
    register: ({ name }, component) => slots.set(name, component),
  } }
  const { Header } = installProductShell(ctx, { useShell: props.useShell,
    actions: { readNotices: props.readNotices, openNotice: target => props.onOpenNotice(target), openMain: props.onOpenMain } })
  const Overlays = slots.get('shell.overlay')
  const find = selector => document.querySelector(selector)
  return Object.assign(fixture, { props, find,
    toggle: () => find('[data-notice-toggle]'),
    keys: () => [...document.querySelectorAll('[data-notice-key]')].map(button => button.dataset.noticeKey),
    render: changes => act(async () => {
      Object.assign(state, changes)
      root.render(legacy ? h(ShellNotificationWatcher, props) : h(Fragment, null,
        state.header && h(Header), state.overlay !== false && h(Overlays)))
    }),
    click: selector => act(async () => { find(selector).click() }),
    key: key => act(async () => { document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })) }),
    event: type => act(async () => {
      const target = type === 'visibilitychange' ? document : window
      target.dispatchEvent(new window.Event(type))
    }),
    preferences: (value, type = NOTIFY_CHANGE) => act(async () => {
      window.localStorage.setItem(NOTIFY_KEY, JSON.stringify(value))
      window.dispatchEvent(new window.Event(type))
    }),
  })
}

test('Web keeps independent question references, supports keyboard dismissal and opens answered items out of order', async context => {
  const ui = await mount(context, { web: true })
  const draft = ui.find('input')
  draft.focus()
  ui.result = page(first, first, second, approval, review, notice('tool', 'tool'), notice('bad', 'question', { revision: '' }),
    notice('other', 'question', { audience: 'guest' }), notice('foreign', 'question', { instanceId: 'remote' }))
  await ui.render()
  assert.equal(document.activeElement, draft)
  assert.equal(ui.toggle().getAttribute('aria-label'), 'Notifications (3)')
  assert.equal(ui.toggle().getAttribute('aria-expanded'), 'false')
  assert.equal(ui.toggle().parentElement, ui.find('[data-page=main]').parentElement)
  assert.equal(ui.toggle().textContent, '3')
  await act(async () => ui.toggle().focus())
  await ui.key('ArrowDown')
  assert.equal(ui.find('.bt-notifications').parentElement, document.body)
  assert.equal(ui.find('.bt-island').dataset.expanded, 'true')
  assert.deepEqual(ui.keys(), ['one', 'two', 'approve'])
  assert.equal(document.activeElement.dataset.noticeKey, 'one')
  await ui.key('End')
  assert.equal(document.activeElement.dataset.noticeKey, 'approve')
  await ui.key('Escape')
  assert.equal(document.activeElement, ui.toggle())
  await ui.click('[data-notice-toggle]')
  await ui.click('[data-notice-dismiss="approve"]')
  assert.equal(document.activeElement.dataset.noticeDismiss, 'two')
  ui.result = page(approval)
  await ui.render({ notificationPosition: 1 })
  assert.deepEqual(ui.keys(), ['one', 'two'])
  await ui.click('[data-notice-key="two"]')
  assert.equal(ui.toggle().getAttribute('aria-expanded'), 'false')
  await ui.click('[data-notice-toggle]')
  await ui.click('[data-notice-key="one"]')
  assert.deepEqual(ui.opened, [second, first])
  assert.equal(ui.toggle(), null)
  ui.result = page(first, second, approval)
  await ui.event('online')
  assert.equal(ui.toggle(), null)
  assert.equal(draft.value, 'Unsent draft')
})

test('ordinary work notices refresh in place and retire on revocation without stealing draft focus', async context => {
  const ui = await mount(context)
  const draft = ui.find('input')
  draft.focus()
  const failure = notice('f', 'failure')
  const info = notice('i', 'information')
  const completion = notice('c', 'completion')
  ui.result = page(first, failure, failure, info, completion)
  await ui.render()
  assert.equal(ui.toggle().textContent, '3')
  await ui.event('online')
  assert.equal(document.activeElement, draft)
  await ui.preferences({ importantResults: true })
  assert.equal(ui.toggle().textContent, '4')
  ui.result = page(first, info, completion)
  await ui.event('online')
  assert.equal(ui.toggle().textContent, '3')
  assert.equal(document.activeElement, draft)
  assert.deepEqual(ui.sent, [])
  await ui.click('[data-notice-toggle]')
  await ui.click('[data-notice-key="i"]')
  assert.deepEqual(ui.opened, [info])
  assert.equal(draft.value, 'Unsent draft')
})

test('one shell feed survives header changes and clears an open badge on overlay teardown', async context => {
  const ui = await mount(context)
  ui.result = page(first)
  await ui.render({ header: false })
  const listener = ui.listener
  assert.equal(ui.toggle(), null)
  assert.equal(ui.badges.at(-1), 1)
  ui.result = page(second)
  await ui.event('online')
  await ui.render({ header: true, unread: 'new' })
  assert.equal(ui.toggle().textContent, '2')
  assert.equal(ui.find('[data-page=main] .bt-island-dot'), null)
  await ui.click('[data-notice-toggle]')
  assert.deepEqual(ui.keys(), ['one', 'two'])
  await ui.render({ header: false })
  assert.equal(ui.find('.bt-notifications'), null)
  await ui.render({ header: true })
  assert.equal(ui.toggle().getAttribute('aria-expanded'), 'false')
  assert.equal(ui.listener, listener)
  assert.equal(ui.calls.length, 2)
  await ui.click('[data-notice-toggle]')
  await ui.render({ overlay: false })
  assert.equal(ui.toggle(), null)
  assert.equal(ui.find('.bt-notifications'), null)
  assert.equal(ui.find('.bt-island').dataset.expanded, 'false')
  assert.equal(ui.listener, undefined)
  assert.equal(ui.badges.at(-1), 0)
})

test('the badge caps its visible count and keeps a portaled list within the viewport', async context => {
  const ui = await mount(context, { web: true })
  ui.result = page(...Array.from({ length: 100 }, (_, index) => notice(String(index))))
  await ui.render()
  assert.equal(ui.toggle().textContent, '99+')
  assert.equal(ui.toggle().getAttribute('aria-label'), 'Notifications (100)')
  ui.toggle().parentElement.getBoundingClientRect = () => ({ left: 260, width: 48, bottom: 52 })
  await ui.click('[data-notice-toggle]')
  const panel = ui.find('.bt-notifications')
  window.innerWidth = 300
  await ui.event('resize')
  assert.equal(panel.style.left, '8px')
  assert.equal(panel.style.width, '284px')
  assert.equal(panel.style.top, '60px')
  await ui.click('[data-notice-dismiss="0"]')
  assert.equal(ui.toggle().textContent, '99')
  assert.equal(document.activeElement.dataset.noticeDismiss, '1')
  await act(async () => ui.find('input').focus())
  assert.equal(ui.find('.bt-notifications'), null)
  assert.deepEqual(ui.opened, [])
})

test('desktop waits for a valid audience before taking cold clicks, then merges hidden polls, events and reconnects', async context => {
  const historical = notice('archived')
  const ui = await mount(context, { cold: historical })
  await ui.render({ notificationIdentity: ' ' })
  assert.equal(ui.calls.length, 0)
  const coldStart = Promise.withResolvers()
  ui.result = coldStart.promise
  await ui.render({ notificationIdentity: 'local-owner' })
  assert.equal(ui.calls[0].instanceId, 'local')
  assert.equal(ui.listener, undefined)
  await act(async () => coldStart.resolve(page(first, first)))
  assert.equal(ui.cleared, 0)
  assert.deepEqual(ui.opened, [historical])
  assert.deepEqual(ui.sent, [])
  const revised = notice('new', 'question', { focusId: first.focusId, revision: 'r2' })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  ui.result = page(first, { ...second, text: 'private content' }, second, review)
  await ui.event('visibilitychange')
  ui.result = page(second, revised, approval, notice('alert', 'supervision'))
  await act(async () => ui.tick())
  await ui.event('online')
  await ui.event('focus')
  assert.deepEqual(ui.sent.map(value => value.target.key), ['two', 'new', 'approve', 'alert'])
  assert.deepEqual(ui.sent[0], { sessionId: 'main', target: second, body: 'Waiting for your answer' })
  assert.equal(ui.badges.at(-1), 5)
  await act(async () => {
    await ui.listener({ ...first, audience: 'guest' })
    await ui.listener({ ...first, instanceId: 'remote' })
    await ui.listener(revised)
    await ui.listener(first)
    await ui.listener('main')
  })
  assert.deepEqual(ui.opened, [historical, revised, first, 'main'])
  assert.equal(ui.badges.at(-1), 3)
  assert.equal(ui.calls.length, 5)
})

test('an identity switch before authorization discards the previous connection’s queued cold click', async context => {
  const ui = await mount(context, { cold: first })
  const pending = Promise.withResolvers()
  ui.result = pending.promise
  await ui.render()
  ui.result = page(second)
  await ui.render({ notificationIdentity: 'different-connection' })
  await act(async () => pending.resolve(page(first)))
  assert.equal(ui.calls[0].signal.aborted, true)
  assert.deepEqual(ui.opened, [])
  assert.equal(ui.cleared, 1)
  await ui.click('[data-notice-toggle]')
  assert.deepEqual(ui.keys(), ['two'])
})

test('identity and audience changes retire callbacks, cancel late reads and clear desktop and Web on revocation', async context => {
  const ui = await mount(context)
  ui.result = page(first)
  await ui.render()
  const original = ui.listener
  const slow = Promise.withResolvers()
  ui.result = slow.promise
  await ui.render({ notificationPosition: 1 })
  const oldRead = ui.calls.at(-1)
  ui.result = page(second)
  await ui.render({ notificationIdentity: 'another-connection' })
  assert.equal(oldRead.signal.aborted, true)
  await act(async () => {
    slow.resolve(page(first, approval))
    await original(first)
  })
  await ui.click('[data-notice-toggle]')
  assert.deepEqual(ui.keys(), ['two'])
  const previous = ui.listener
  const guest = notice('guest', 'question', { audience: 'guest' })
  ui.result = { audience: 'guest', items: [guest, first] }
  await ui.event('online')
  await act(async () => previous('main'))
  assert.deepEqual(ui.opened, [])
  assert.equal(ui.cleared, 2)
  assert.deepEqual(ui.sent, [])
  await ui.click('[data-notice-toggle]')
  assert.deepEqual(ui.keys(), ['guest'])
  ui.result = new Error('Temporary disconnection')
  await ui.event('focus')
  assert.deepEqual(ui.keys(), ['guest'])
  ui.result = Object.assign(new Error('Revoked'), { code: 'CLIENT_REVOKED' })
  await ui.event('online')
  assert.equal(ui.listener, undefined)
  assert.equal(ui.cleared, 3)
  assert.equal(ui.badges.at(-1), 0)
  assert.equal(ui.toggle(), null)
  await ui.render({ notificationIdentity: undefined })
  assert.equal(ui.tick, undefined)
})

test('preference changes gate only personal reviews, disabling cancels outstanding reads and re-enabling starts quietly', async context => {
  const ui = await mount(context)
  ui.result = page(first, review)
  await ui.render()
  assert.equal(ui.badges.at(-1), 1)
  await ui.preferences({ importantResults: true })
  assert.equal(ui.badges.at(-1), 2)
  assert.deepEqual(ui.sent, [])
  const later = notice('later', 'review')
  ui.result = page(first, review, later)
  await ui.render({ notificationPosition: 1 })
  assert.deepEqual(ui.sent, [{ sessionId: 'main', target: later, body: 'A result is ready for review' }])
  await ui.preferences({ importantResults: false }, 'storage')
  await act(async () => ui.listener(later))
  assert.deepEqual(ui.opened, [])
  assert.equal(ui.badges.at(-1), 1)
  const slow = Promise.withResolvers()
  ui.result = slow.promise
  await ui.render({ notificationPosition: 2 })
  await ui.preferences({ enabled: false })
  assert.equal(ui.calls.at(-1).signal.aborted, true)
  assert.equal(ui.cleared, 1)
  assert.equal(ui.listener, undefined)
  assert.equal(ui.badges.at(-1), 0)
  await act(async () => slow.resolve(page(approval)))
  assert.equal(ui.toggle(), null)
  ui.result = page(first, approval, review)
  await ui.preferences({ enabled: true })
  assert.equal(ui.badges.at(-1), 2)
  assert.equal(ui.sent.length, 1)
})

test('coalesces events while a read is active and keeps the action when the system denies notifications', async context => {
  const ui = await mount(context)
  const firstRead = Promise.withResolvers()
  ui.result = firstRead.promise
  window.dsSuperagentApp.notify = () => Promise.reject(new Error('Desktop notifications disabled'))
  await ui.render()
  await ui.render({ notificationPosition: 1 })
  await ui.event('online')
  assert.equal(ui.calls.length, 1)
  ui.result = page(second)
  await act(async () => firstRead.resolve(page()))
  assert.equal(ui.calls.length, 2)
  await ui.render({ modalOpen: true })
  assert.equal(ui.toggle(), null)
  await ui.render({ modalOpen: false })
  await ui.click('[data-notice-toggle]')
  assert.deepEqual(ui.keys(), ['two'])
  const reload = Promise.withResolvers()
  ui.result = reload.promise
  await ui.event('focus')
  ui.props.onOpenNotice = () => { throw new Error('Host: This client credential was revoked.') }
  await ui.render()
  await ui.click('[data-notice-key="two"]')
  assert.equal(ui.calls.at(-1).signal.aborted, true)
  await act(async () => reload.resolve(page(second)))
  assert.equal(ui.toggle(), null)
  assert.equal(ui.badges.at(-1), 0)
})

test('legacy shells still send one Main alert and fall back to the original toast', async context => {
  const ui = await mount(context, { legacy: true })
  await ui.render({ unread: 'cached', activity: true })
  assert.deepEqual(ui.sent, [])
  await ui.render({ pending: 'question' })
  assert.deepEqual(ui.sent, [{ sessionId: 'main', title: 'DS SuperAgent', body: 'Waiting for your answer' }])
  await act(async () => ui.listener('main'))
  assert.deepEqual(ui.opened, ['main'])
  delete window.dsSuperagentApp.notify
  await ui.render({ unread: 'new' })
  assert.deepEqual(ui.toasts, ['A new reply is waiting'])
  assert.equal(ui.toggle(), null)
})

test('the shell exposes its styles and both dictionaries preserve notification placeholders', () => {
  assert.match(NOTIFICATION_CSS, /data-notice-toggle/)
  assert.match(NOTIFICATION_CSS, /:focus-visible/)
  for (const dictionary of [shellNotificationZh, shellNotificationZhTw]) {
    assert.match(dictionary['Notifications ({count})'], /[{]count[}]/)
    assert.match(dictionary['Dismiss notification {number}'], /[{]number[}]/)
    for (const key of ['An action needs your approval', 'A task needs your attention', 'A result is ready for review']) {
      assert.ok(dictionary[key])
    }
  }
})
