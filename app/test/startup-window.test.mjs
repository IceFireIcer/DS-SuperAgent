import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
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
  assert.doesNotMatch(html, /data-startup-action="open-data"/u)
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

  const answer = screen.show(win, 'The Host stopped.', { lang: 'en', detail: 'diagnostic', actions: [
    { action: 'retry', label: 'Try again' }, { action: 'quit', label: 'Quit' },
  ] })
  await Promise.resolve()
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
