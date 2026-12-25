import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { measureBrandAnchor } from '../src/startup-handoff.mjs'
import { createStartupScreen, startupColors, startupPage, startupText } from '../src/status-window.mjs'

const decode = url => decodeURIComponent(url.slice(url.indexOf(',') + 1))
const page = (...args) => decode(startupPage(...args))
const whaleContents = value => value.match(/<svg[^>]*viewBox="0 0 1600 945"[^>]*>(.*?)<\/svg>/su)[1].replace(/\r\n/gu, '\n').trim()

test('the startup page uses the formal whale mark and a full-window loading surface', () => {
  const html = page('Starting…', { lang: 'en' })
  const source = readFileSync(new URL('../../logo/whale.svg', import.meta.url), 'utf8')
  assert.equal(whaleContents(html), whaleContents(source))
  assert.match(html, /data-status="loading"/u)
  assert.match(html, /data-startup-page="\d+"/u)
  assert.match(html, /class="whale-svg"/u)
  assert.match(html, /viewBox="0 0 1600 945"/u)
  assert.match(html, /DS-SuperAgent/u)
  assert.match(html, /class="startup-status" role="status"/u)
  assert.match(html, /data-startup-action="skip" hidden>Skip animation/u)
  assert.match(page('启动中', { lang: 'zh' }), /hidden>跳过动画/u)
  assert.match(page('啟動中', { lang: 'zh-Hant', quiet: true }), /data-motion="reduced".*hidden>跳過動畫/su)
  assert.match(html, /app-region: drag/u)
  assert.doesNotMatch(html, /class="pond"|class="ring"|<progress\b|0 0 1024 1024/u)
})

test('failure pages expose the reason and only the allowed recovery actions', () => {
  const html = page('DS SuperAgent could not start.', { lang: 'en', detail: 'The Host stopped.', actions: [
    { action: 'retry', label: 'Try again' }, { action: 'quit', label: 'Quit' },
  ], page: 4 })
  assert.match(html, /data-status="failure"/u)
  assert.match(html, /<section class="status-panel" role="alert">/u)
  assert.match(html, /The Host stopped\./u)
  assert.match(html, /data-startup-action="retry" autofocus/u)
  assert.match(html, /data-startup-action="quit"/u)
  assert.doesNotMatch(html, /data-startup-action="(?:open-data|skip)"/u)
  assert.deepEqual(startupColors(false), { color: '#dceaff', symbolColor: '#142343' })
  assert.deepEqual(startupColors(true), { color: '#101c34', symbolColor: '#f2f6ff' })
  assert.equal(startupText('zh-CN').lang, 'zh')
  assert.equal(startupText('zh-TW').lang, 'zh-Hant')
})

test('loading, failure and retry stay in one trusted WebContentsView', async () => {
  const ipc = new EventEmitter()
  const theme = { shouldUseDarkColors: false }
  const win = {
    webContents: { mainFrame: {}, isDestroyed: () => false, setBackgroundThrottling(enabled) { this.throttled = enabled } },
    destroyed: false, visible: true, minimized: false, enabled: true,
    isDestroyed() { return this.destroyed }, isVisible() { return this.visible },
    isMinimized() { return this.minimized }, isFocused() { return true }, isEnabled() { return this.enabled },
    contentView: Object.assign(new EventEmitter(), {
      children: [], getBounds: () => ({ x: 0, y: 0, width: 1320, height: 860 }),
      addChildView(view) { this.removeChildView(view); this.children.push(view) },
      removeChildView(view) { this.children = this.children.filter(child => child !== view) },
    }),
  }
  class View {
    constructor(options) {
      this.options = options
      this.webContents = new EventEmitter()
      this.webContents.mainFrame = { url: '' }
      this.webContents.isDestroyed = () => this.closed === true
      this.webContents.close = () => { this.closed = true }
      this.webContents.focus = () => { this.webContents.focused = true }
      this.webContents.setWindowOpenHandler = handler => { this.open = handler }
      this.webContents.loadURL = async url => { this.url = url; this.webContents.mainFrame.url = url }
    }
    setBounds(bounds) { this.bounds = bounds }
    setBackgroundColor(value) { this.background = value }
  }
  const failures = []
  let quitting = false
  const screen = createStartupScreen({ WebContentsView: View, ipcMain: ipc, nativeTheme: theme,
    quitting: () => quitting, onFailure: error => failures.push(error.message) })

  await screen.show(win, 'Starting…', { lang: 'en' })
  const view = win.contentView.children[0]
  assert.ok(view)
  assert.equal(screen.active(), true)
  assert.deepEqual(view.bounds, { x: 0, y: 0, width: 1320, height: 860 })
  assert.equal(view.background, '#dceaff')
  const preferences = view.options.webPreferences
  assert.equal(preferences.sandbox, true)
  assert.equal(preferences.contextIsolation, true)
  assert.equal(preferences.nodeIntegration, false)
  assert.equal(preferences.webviewTag, false)
  assert.equal(preferences.partition, 'ds-superagent-startup')
  assert.match(preferences.preload, /startup-preload\.cjs$/u)
  assert.equal(view.open().action, 'deny')
  let prevented = false
  view.webContents.emit('will-navigate', { preventDefault() { prevented = true } })
  assert.ok(prevented)
  win.contentView.getBounds = () => ({ x: 20, y: 5, width: 1000, height: 480 })
  win.contentView.emit('bounds-changed')
  assert.deepEqual(view.bounds, { x: 0, y: 0, width: 1000, height: 480 })
  const firstUrl = view.url

  const pending = Promise.withResolvers()
  view.webContents.executeJavaScript = () => pending.promise
  const intro = screen.waitForIntro()
  await Promise.resolve()
  const answer = screen.show(win, 'The Host stopped.', { lang: 'en', detail: 'diagnostic', actions: [
    { action: 'retry', label: 'Try again' }, { action: 'quit', label: 'Quit' },
  ] })
  assert.equal(await intro, false, 'a superseded intro cannot uncover the failure page')
  pending.resolve(true)
  assert.equal(win.contentView.children[0], view)
  assert.notEqual(view.url, firstUrl)
  const action = (value, sender = view.webContents, senderFrame = sender.mainFrame) => {
    ipc.emit('ds-superagent:startup-action', { sender, senderFrame }, value)
  }
  action('quit', win.webContents)
  action('quit', view.webContents, { url: view.url })
  action('rollback')
  view.webContents.mainFrame.url = firstUrl
  action('quit')
  view.webContents.mainFrame.url = view.url
  quitting = true
  action('quit')
  quitting = false
  action('retry')
  action('quit')
  assert.equal(await answer, 'retry')
  await screen.show(win, 'Starting…')
  assert.equal(win.contentView.children[0], view)
  const old = screen.show(win, 'Stopped', { detail: 'one', actions: [{ action: 'quit', label: 'Quit' }] })
  const staleUrl = view.url
  const latest = screen.show(win, 'Stopped', { detail: 'one', actions: [{ action: 'quit', label: 'Quit' }] })
  assert.equal(await old, undefined)
  assert.notEqual(view.url, staleUrl)
  view.webContents.mainFrame.url = staleUrl
  action('quit')
  screen.close()
  assert.equal(await latest, undefined)
  assert.equal(screen.active(), false)
  assert.equal(win.webContents.throttled, true)
  assert.deepEqual(win.contentView.children, [])
  assert.equal(view.closed, true)
  assert.equal(win.contentView.listenerCount('bounds-changed'), 0)
  view.webContents.emit('render-process-gone', {}, { reason: 'killed', exitCode: 1 })
  assert.deepEqual(failures, [])
  await screen.show(win, 'Starting…')
  win.contentView.children[0].webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 9 })
  assert.match(failures[0], /crashed, exit 9/u)
  assert.equal(screen.active(), false)
  quitting = true
  await screen.show(win, 'Starting…')
  assert.deepEqual(win.contentView.children, [])
})

function playStartup({ quiet = false, reduced = false } = {}) {
  const events = new Map()
  const listen = (name, callback) => events.set(name, callback)
  const style = { setProperty(name, value) { this[name] = value } }
  const state = { status: 'loading', motion: quiet ? 'reduced' : 'normal' }
  const skip = { hidden: true, addEventListener: listen }
  const whale = { style, getBoundingClientRect: () => ({ left: 88, top: 100, width: 88, height: 51.975 }) }
  const nodes = new Map([['.whale', whale], ['[data-startup-action="skip"]', skip]])
  const window = { addEventListener: listen }
  const contextBridge = { exposeInMainWorld(name, api) { window[name] = api } }
  runInNewContext(readFileSync(new URL('../src/startup-preload.cjs', import.meta.url), 'utf8'), {
    require: () => ({ contextBridge }), window, setTimeout, clearTimeout, performance: { now: () => Date.now() },
    getComputedStyle: () => ({ transform: 'matrix(0.6, 0, 0, 0.6, -60, -75)', opacity: '0.7' }),
    process: { isMainFrame: true }, location: { protocol: 'data:' }, innerWidth: 2000, innerHeight: 1000,
    matchMedia: () => ({ matches: reduced, addEventListener: listen }),
    document: { body: { dataset: state, style }, querySelector: selector => nodes.get(selector) },
  })
  events.get('DOMContentLoaded')()
  return { animation: window.startupAnimation, state, style, skip, events }
}

const introPhases = [
  ['enter', 800], ['enlarge', 500], ['fly-to-brand', 800], ['reveal-name', 650], ['show-status', 450],
]

test('an early workbench waits for the full intro before a single 600 ms flight from the brand to the zoomed sidebar', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { state, style, animation, skip } = playStartup()
  const ready = animation.wait()
  for (const [name, duration] of introPhases) {
    assert.equal(state.phase, name)
    assert.equal(style['--duration'], String(duration) + 'ms')
    t.mock.timers.tick(duration - 1)
    assert.equal(state.phase, name)
    t.mock.timers.tick(1)
  }
  assert.equal(await ready, true)
  assert.equal(state.phase, 'wait')
  const mark = {
    checkVisibility: () => true, contains: node => node === mark, getAnimations: () => [],
    getBoundingClientRect: () => ({ left: 12, top: 10, width: 22, height: 12.99375, right: 34, bottom: 22.99375 }),
  }
  const document = { querySelector: selector => selector === '[data-slot="sidebar"] .bt-brand-whale' ? mark : null,
    elementFromPoint: () => mark }
  const product = { executeJavaScript: async code => runInNewContext(code, { document, innerWidth: 1000, innerHeight: 500 }) }
  const finished = animation.handoff(await measureBrandAnchor(product))
  assert.equal(state.handoff, 'anchor')
  assert.equal(skip.hidden, true)
  assert.equal(style['--destination'], 'translate(-64px, -80px) scale(0.5)')
  t.mock.timers.tick(599)
  assert.equal(state.phase, 'handoff')
  assert.equal(animation.handoff(null), finished)
  t.mock.timers.tick(1)
  await finished
  assert.equal(state.phase, 'done')
  mark.checkVisibility = () => false
  assert.equal(await measureBrandAnchor(product), null)
})

test('resizing mid-flight fades the whale from its current position over the remaining handoff time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { state, style, animation, events } = playStartup()
  for (const [, duration] of introPhases) t.mock.timers.tick(duration)
  const finished = animation.handoff({ x: .012, y: .02, width: .022, height: .0259875 })
  assert.equal(state.handoff, 'anchor')
  t.mock.timers.tick(500)
  events.get('resize')()
  assert.equal(state.handoff, 'fade')
  assert.equal(style['--brand-left'], '88px')
  assert.equal(style['--brand-top'], '100px')
  assert.equal(style.transform, 'matrix(0.6, 0, 0, 0.6, -60, -75)')
  assert.equal(style.opacity, '0.7')
  assert.equal(style['--fade-time'], '100ms')
  t.mock.timers.tick(100)
  await finished
  assert.equal(state.phase, 'done')
})

test('skip is available only after three seconds and long waits stay covered until the product is ready', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slow = playStartup()
  const skipped = playStartup()
  const ready = skipped.animation.wait()
  for (const duration of [800, 500, 800, 650, 250]) t.mock.timers.tick(duration)
  assert.equal(skipped.state.phase, 'show-status')
  assert.equal(skipped.skip.hidden, true)
  t.mock.timers.tick(1)
  assert.equal(skipped.skip.hidden, false)
  skipped.events.get('click')({ isTrusted: true })
  assert.equal(await ready, false)
  assert.equal(skipped.state.motion, 'skipped')
  assert.equal(skipped.skip.hidden, true)
  t.mock.timers.tick(21_000)
  assert.equal(skipped.state.phase, 'wait')
  assert.equal(await skipped.animation.wait(), false)
  assert.equal(slow.state.phase, 'wait')
  assert.equal(await slow.animation.wait(), true)
  const finish = slow.animation.handoff(null)
  assert.equal(slow.state.handoff, 'fade')
  t.mock.timers.tick(600)
  await finish
  assert.equal(slow.state.phase, 'done')
})

test('system and product quiet settings, cancellation and page loss leave no pending animation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const views = [playStartup({ reduced: true }), playStartup({ quiet: true }), playStartup(), playStartup(), playStartup()]
  t.mock.timers.tick(250)
  views[2].animation.reduce()
  views[3].animation.cancel()
  views[4].events.get('pagehide')()
  t.mock.timers.tick(21_000)
  for (const { state, animation, skip } of views) {
    assert.equal(await animation.wait(), false)
    assert.equal(state.phase, 'wait')
    assert.equal(skip.hidden, true)
  }
})
