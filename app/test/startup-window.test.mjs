import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { measureBrandAnchor } from '../src/startup-handoff.mjs'
import { createStartupScreen, startupColors, startupPage, startupText } from '../src/status-window.mjs'

const decode = url => decodeURIComponent(url.slice(url.indexOf(',') + 1))
const page = (...args) => decode(startupPage(...args))
const whaleContents = value => value.match(/<svg[^>]*viewBox="0 0 1600 945"[^>]*>(.*?)<\/svg>/su)[1].replace(/\r\n/gu, '\n').trim()

test('four packaged films play once at 30 fps within the combined media budget', () => {
  const media = file => readFileSync(new URL('../assets/startup/wait-for-me' + file, import.meta.url))
  const sound = media('.ogg')
  assert.ok(sound.includes('OpusHead'))
  let bytes = sound.length
  for (const theme of ['', '-light']) {
    const poster = media('-poster' + theme + '.webp')
    assert.equal(poster.toString('ascii', 8, 12), 'WEBP')
    bytes += poster.length
    for (const [clip, ticks] of [['intro', 180], ['daily', 60]]) {
      const movie = media('-' + clip + theme + '.webp')
      assert.ok(movie.length <= 1_400_000)
      assert.equal(movie.readUInt32LE(4), movie.length - 8)
      assert.equal(movie[20] & 0x12, 0x12, 'animation with alpha')
      assert.equal(movie.readUIntLE(24, 3) + 1, 1280)
      assert.equal(movie.readUIntLE(27, 3) + 1, 720)
      let frames = 0
      let elapsed = 0
      let loops
      for (let offset = 12; offset < movie.length;) {
        const chunk = movie.toString('ascii', offset, offset + 4)
        const size = movie.readUInt32LE(offset + 4)
        if (chunk === 'ANIM') loops = movie.readUInt16LE(offset + 12)
        if (chunk === 'ANMF') {
          elapsed += movie.readUIntLE(offset + 20, 3)
          frames++
          assert.equal(elapsed, Math.round(frames * 1000 / 30))
        }
        offset += 8 + size + (size & 1)
      }
      assert.deepEqual([frames, elapsed, loops], [ticks, ticks * 1000 / 30, 1])
      bytes += movie.length
    }
  }
  assert.ok(bytes <= 2_600_000)
})

test('the startup page uses the formal whale mark and a full-window loading surface', () => {
  const html = page('Starting…', { lang: 'en' })
  const source = readFileSync(new URL('../../logo/whale.svg', import.meta.url), 'utf8')
  assert.equal(whaleContents(html), whaleContents(source))
  assert.match(page('启动中', { lang: 'zh', clip: 'daily' }), /data-clip="daily"[\s\S]*播放完整版/u)
  assert.match(html, /data-status="loading"/u)
  assert.match(html, /data-startup-page="\d+"/u)
  assert.match(html, /class="whale-svg"/u)
  assert.match(html, /viewBox="0 0 1600 945"/u)
  assert.match(html, /DS-SuperAgent/u)
  assert.match(html, /class="startup-status" role="status"/u)
  assert.match(html, /default-src 'none'; img-src blob:/u)
  assert.match(page('啟動中', { lang: 'zh-Hant' }), /仍在啟動/u)
  assert.match(page('启动中', { lang: 'zh' }), /仍在启动/u)
  assert.match(page('Starting…', { coldStart: false }), /data-motion="static"/u)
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
  assert.match(html, /data-status=failure.*saturate\(/su)
  assert.deepEqual(startupColors(false), { color: '#dceaff', symbolColor: '#142343' })
  assert.deepEqual(startupColors(true), { color: '#101c34', symbolColor: '#f2f6ff' })
  assert.equal(startupText('zh-CN').lang, 'zh')
  assert.equal(startupText('zh-TW').lang, 'zh-Hant')
})

test('loading, failure and retry stay in one trusted WebContentsView', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'startup-viewing-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const marker = join(profile, 'startup-v4')
  const ipc = new EventEmitter()
  ipc.handle = (name, callback) => { ipc[name] = callback }
  let muted = false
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
      this.webContents.setBackgroundThrottling = value => { this.webContents.throttled = value }
      this.webContents.executeJavaScript = async () => true
      this.webContents.setWindowOpenHandler = handler => { this.open = handler }
      this.webContents.loadURL = async url => { this.url = url; this.webContents.mainFrame.url = url }
    }
    setBounds(bounds) { this.bounds = bounds }
    setBackgroundColor(value) { this.background = value }
  }
  const failures = []
  let quitting = false
  const screen = createStartupScreen({ WebContentsView: View, ipcMain: ipc, nativeTheme: theme, viewingFile: () => marker,
    getSoundMuted: () => muted, setSoundMuted: value => { muted = value },
    quitting: () => quitting, onFailure: error => failures.push(error.message) })

  win.visible = false
  await screen.show(win, 'Starting…', { lang: 'en' })
  const view = win.contentView.children[0]
  assert.ok(view)
  assert.equal(view.webContents.throttled, false)
  assert.equal(await screen.waitForIntro(), false)
  await screen.rememberViewing()
  assert.equal(existsSync(marker), false)
  win.visible = true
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
  assert.match(decode(firstUrl), /data-theme="light"/u)
  const assets = ipc['ds-superagent:startup-assets']
  const event = { sender: view.webContents, senderFrame: view.webContents.mainFrame }
  for (const kind of ['poster', 'intro', 'daily', 'sound']) {
    assert.equal(await assets({ ...event, sender: win.webContents }, kind), null)
    assert.equal(await assets({ ...event, senderFrame: { url: firstUrl } }, kind), null)
  }
  assert.equal(await assets(event, '../logo.svg'), null)
  assert.equal(await assets(event, 'constructor'), null)
  const media = file => readFileSync(new URL('../assets/startup/wait-for-me' + file, import.meta.url))
  assert.deepEqual(await assets(event, 'intro'), media('-intro-light.webp'))
  assert.deepEqual(await assets(event, 'poster'), media('-poster-light.webp'))
  assert.deepEqual(await assets(event, 'sound'), media('.ogg'))
  ipc.emit('ds-superagent:startup-sound', event, 'true')
  assert.equal(muted, false)
  ipc.emit('ds-superagent:startup-sound', event, true)
  assert.equal(muted, true)

  assert.match(decode(view.url), /data-clip="intro"/u)
  const pending = Promise.withResolvers()
  view.webContents.executeJavaScript = () => pending.promise
  const intro = screen.waitForIntro()
  await Promise.resolve()
  const answer = screen.show(win, 'The Host stopped.', { lang: 'en', detail: 'diagnostic', actions: [
    { action: 'retry', label: 'Try again' }, { action: 'quit', label: 'Quit' },
  ] })
  assert.equal(await intro, false, 'a superseded intro cannot uncover the failure page')
  pending.resolve(true)
  await screen.rememberViewing()
  assert.equal(existsSync(marker), false, 'a failed boot cannot consume the first viewing')
  assert.equal(win.contentView.children[0], view)
  assert.notEqual(view.url, firstUrl)
  assert.equal(await assets(event, 'sound'), null)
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
  await screen.show(win, 'Starting…', { coldStart: false })
  assert.equal(await assets(event, 'intro'), null)
  assert.doesNotMatch(decode(view.url), /data-startup-action="play"/u)
  theme.shouldUseDarkColors = true
  await screen.show(win, 'Starting…')
  assert.match(decode(view.url), /data-sound="muted"/u)
  assert.match(decode(view.url), /data-theme="dark"/u)
  assert.deepEqual(await assets(event, 'intro'), media('-intro.webp'))
  assert.deepEqual(await assets(event, 'poster'), media('-poster.webp'))
  assert.equal(win.contentView.children[0], view)
  view.webContents.executeJavaScript = async () => false
  await screen.rememberViewing()
  assert.equal(existsSync(marker), false)
  view.webContents.executeJavaScript = async () => true
  screen.cancelAnimation()
  await screen.rememberViewing()
  assert.equal(existsSync(marker), false, 'hide followed by restore cancels the viewing')
  await screen.show(win, 'Starting…')
  assert.match(decode(view.url), /data-clip="intro"/u)
  await screen.rememberViewing()
  assert.equal(readFileSync(marker, 'utf8'), 'seen')
  await screen.show(win, 'Starting…')
  assert.match(decode(view.url), /data-clip="daily"/u)
  assert.deepEqual(await assets(event, 'daily'), media('-daily.webp'))
  await screen.show(win, 'Starting…', { replay: true })
  assert.equal(screen.replaying(), true)
  assert.match(decode(view.url), /data-motion="manual".*data-clip="intro"/u)
  assert.equal(win.contentView.children.length, 1)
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

function playStartup({
  clip = 'intro', replay = false, quiet = false, reduced = false, muted = false, fail = '', pending, failure = false, paint,
} = {}) {
  const events = new Map()
  const listen = (name, callback) => events.set(name, callback)
  const style = { setProperty(name, value) { this[name] = value } }
  const state = { clip, status: failure ? 'failure' : 'loading', motion: replay ? 'manual' : quiet ? 'reduced' : 'normal',
    sound: muted ? 'muted' : 'on' }
  const skip = { hidden: true }
  const manual = { hidden: true }
  const button = { dataset: { on: 'on', off: 'off' }, setAttribute() {} }
  const status = { textContent: 'Starting', dataset: { delayed: 'Waiting' } }
  const whale = { style, getBoundingClientRect: () => ({ left: 88, top: 100, width: 88, height: 51.975 }) }
  const image = kind => ({
    set src(url) {
      this.url = url
      if (kind === fail) this.onerror()
      else this.onload()
    },
    get src() { return this.url },
    removeAttribute() { delete this.url },
  })
  const nodes = new Map([['.whale', whale], ['[data-startup-action="skip"]', skip], ['.startup-status', status],
    ['.startup-controls', {}], ['[data-startup-action="play"]', manual], ['[data-startup-action="sound"]', button],
    ['.cinema-film', image('animation')], ['.cinema-poster', image('poster')]])
  const document = { body: { dataset: state, style }, querySelector: selector => nodes.get(selector), addEventListener: listen }
  const audio = []
  class AudioContext {
    currentTime = 0
    state = 'running'
    async decodeAudioData() {
      if (fail === 'sound') throw new Error('unsupported audio')
      return { duration: 6 }
    }
    async resume() {}
    async close() { audio.push('closed') }
    createBufferSource() {
      return { connect() {}, disconnect() {}, start: () => audio.push('started'), stop: () => audio.push('stopped') }
    }
    createGain() {
      return { connect() {}, disconnect() {}, gain: {
        cancelScheduledValues() {}, setValueAtTime() {}, setTargetAtTime: value => audio.push(value),
        linearRampToValueAtTime: (value, time) => audio.push([value, time]),
      } }
    }
  }
  const window = { addEventListener: listen, AudioContext }
  const contextBridge = { exposeInMainWorld(name, api) { window[name] = api } }
  const sent = []
  const requested = []
  const ipcRenderer = {
    async invoke(name, kind) {
      assert.equal(name, 'ds-superagent:startup-assets')
      requested.push(kind)
      if (pending && kind === clip) await pending
      return fail === 'ipc' ? null : new Uint8Array([1])
    },
    send: (...args) => sent.push(args),
  }
  const urls = new Set()
  const blobUrls = {
    createObjectURL() { const url = 'blob:' + urls.size; urls.add(url); return url },
    revokeObjectURL(url) { urls.delete(url) },
  }
  runInNewContext(readFileSync(new URL('../src/startup-preload.cjs', import.meta.url), 'utf8'), {
    require: () => ({ contextBridge, ipcRenderer }), window, document, setTimeout, clearTimeout, Blob, URL: blobUrls,
    requestAnimationFrame: callback => paint ? paint.frames.push(callback) : callback(),
    performance: {
      now: () => Date.now(), mark: () => ({ startTime: Date.now() }),
      getEntriesByName: () => paint && !paint.ready ? [] : [{}],
    },
    getComputedStyle: () => ({ transform: 'matrix(0.6, 0, 0, 0.6, -60, -75)', opacity: '0.7' }),
    process: { isMainFrame: true }, location: { protocol: 'data:' }, innerWidth: 2000, innerHeight: 1000,
    matchMedia: () => ({ matches: reduced, addEventListener: listen }),
  })
  events.get('DOMContentLoaded')()
  const click = action => events.get('click')({ isTrusted: true,
    target: { closest: () => ({ dataset: { startupAction: action } }) } })
  return { animation: window.startupAnimation, state, style, skip, events, status, manual, requested,
    click, sent, audio, button, urls, document }
}

const decoded = () => new Promise(resolve => setImmediate(resolve))

test('first frame starts one 5680 ms story and a 320 ms flight to the actual zoomed sidebar', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers()
  const { state, style, animation, skip, urls, audio } = playStartup({ pending: pending.promise })
  const ready = animation.wait()
  await decoded()
  assert.equal(state.ocean, 'ready')
  assert.deepEqual(audio, [])
  pending.resolve()
  await decoded()
  assert.deepEqual(audio, ['started'])
  assert.equal(state.film, 'playing')
  assert.equal(state.ocean, 'ready')
  t.mock.timers.tick(5499)
  assert.equal(state.phase, 'story')
  t.mock.timers.tick(1)
  assert.equal(state.phase, 'signature')
  await animation.waitForSignature()
  t.mock.timers.tick(180)
  assert.equal(await ready, true)
  assert.equal(state.phase, 'wait')
  assert.equal(state.ocean, 'ready')
  assert.equal(urls.size, 0)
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
  t.mock.timers.tick(319)
  assert.equal(state.phase, 'handoff')
  assert.equal(animation.handoff(null), finished)
  t.mock.timers.tick(1)
  await finished
  assert.equal(state.phase, 'done')
  assert.equal(animation.watched(), true)
  mark.checkVisibility = () => false
  assert.equal(await measureBrandAnchor(product), null)
})

test('daily plays the compressed swim silently, signs at 1500 ms and docks once at 2000 ms', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const paint = { ready: false, frames: [] }
  function tickFrame() {
    for (const callback of paint.frames.splice(0)) callback()
  }
  const view = playStartup({ clip: 'daily', paint })
  await decoded()
  tickFrame()
  t.mock.timers.tick(265)
  assert.equal(view.state.ocean, 'ready')
  assert.equal(view.state.phase, 'loading-media', 'cold window paints do not consume the swim')
  paint.ready = true
  tickFrame()
  assert.equal(view.state.film, 'playing')
  assert.deepEqual(view.requested, ['poster', 'daily'])
  assert.equal(view.manual.hidden, false)
  assert.equal(view.button.hidden, true)
  view.animation.toggleSound()
  t.mock.timers.tick(1499)
  assert.equal(view.state.phase, 'story')
  t.mock.timers.tick(1)
  await view.animation.waitForSignature()
  assert.equal(view.state.phase, 'signature')
  t.mock.timers.tick(179)
  assert.equal(view.state.film, 'playing', 'the whale keeps swimming during the title fade')
  t.mock.timers.tick(1)
  assert.equal(await view.animation.wait(), true)
  assert.equal(view.state.film, 'static')
  const dock = view.animation.handoff(null)
  assert.equal(view.animation.handoff(null), dock)
  t.mock.timers.tick(320)
  await dock
  assert.equal(view.state.phase, 'done')
  assert.deepEqual(view.audio, [])
  assert.deepEqual(view.sent, [])
  assert.equal(view.animation.watched(), false)
})

test('play full takes over a pending or playing daily cut without releasing Main or leaking its timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers()
  const daily = playStartup({ clip: 'daily', pending: pending.promise })
  const playing = playStartup({ clip: 'daily' })
  const early = daily.animation.wait()
  await decoded()
  t.mock.timers.tick(750)
  daily.click('play')
  playing.click('play')
  pending.resolve()
  await decoded()
  t.mock.timers.tick(2999)
  for (const view of [daily, playing]) {
    assert.equal(view.state.phase, 'story')
    assert.equal(view.skip.hidden, true)
    assert.deepEqual(view.requested, ['poster', 'daily', 'intro', 'sound'])
    assert.deepEqual(view.audio, ['started'])
    assert.equal(view.urls.size, 1)
  }
  t.mock.timers.tick(2681)
  assert.equal(await early, true)
  assert.equal(await playing.animation.wait(), true)
  assert.equal(playing.urls.size, 0)
})

test('a slow daily start offers the full film until Main takes over the poster', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slow = playStartup({ clip: 'daily' })
  const ready = playStartup({ clip: 'daily' })
  await decoded()
  t.mock.timers.tick(7000)
  assert.equal(slow.state.delayed, 'true')
  assert.equal(slow.document.querySelector('.startup-controls').hidden, false)
  assert.equal(await ready.animation.wait(), true)
  assert.equal(ready.document.querySelector('.startup-controls').hidden, true)
  await ready.animation.play()
  assert.equal(ready.state.phase, 'wait')
  slow.click('play')
  await decoded()
  assert.equal(slow.state.clip, 'intro')
  assert.equal(slow.state.delayed, undefined)
  const playback = slow.animation.wait()
  t.mock.timers.tick(5680)
  assert.equal(await playback, true)
  assert.equal(slow.animation.watched(), true)
  const flight = slow.animation.handoff(null)
  slow.animation.skip()
  assert.equal(slow.state.phase, 'done')
  t.mock.timers.tick(60)
  await flight
})

test('explicit replay honors mute and can play over the reduced-motion poster', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const view = playStartup({ replay: true, reduced: true, muted: true })
  await decoded()
  assert.deepEqual(view.requested, ['poster', 'intro'])
  assert.equal(view.state.phase, 'story')
  await view.animation.cancel()
  assert.equal(await view.animation.wait(), false)
  assert.equal(view.animation.watched(), false)
})

test('resizing mid-flight fades from the current position for the remaining time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { state, style, animation, events } = playStartup()
  await decoded()
  t.mock.timers.tick(5680)
  const finished = animation.handoff({ x: .012, y: .02, width: .022, height: .0259875 })
  assert.equal(state.handoff, 'anchor')
  t.mock.timers.tick(220)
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

test('skip appears at three seconds and slow starts hold the static mark with localized feedback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slow = playStartup()
  const skipped = playStartup()
  await decoded()
  t.mock.timers.tick(2999)
  assert.equal(skipped.skip.hidden, true)
  t.mock.timers.tick(1)
  assert.equal(skipped.skip.hidden, false)
  skipped.click('skip')
  assert.equal(skipped.state.motion, 'skipped')
  assert.equal(skipped.animation.watched(), true)
  assert.equal(skipped.state.ocean, 'ready')
  assert.equal(skipped.skip.hidden, true)
  assert.ok(skipped.audio.some(entry => Array.isArray(entry) && entry[1] === .06))
  t.mock.timers.tick(60)
  assert.equal(await skipped.animation.wait(), false)
  assert.equal(skipped.audio.at(-1), 'closed')
  t.mock.timers.tick(2620)
  t.mock.timers.tick(319)
  assert.equal(slow.status.textContent, 'Starting')
  t.mock.timers.tick(1)
  assert.equal(slow.status.textContent, 'Waiting')
  assert.equal(slow.audio.at(-1), 'closed')
  t.mock.timers.tick(21_000)
  assert.equal(slow.state.phase, 'wait')
  assert.equal(slow.state.film, 'static')
  assert.equal(await slow.animation.wait(), true)
  const finish = slow.animation.handoff(null)
  assert.equal(slow.state.handoff, 'fade')
  t.mock.timers.tick(320)
  await finish
  assert.equal(slow.state.phase, 'done')
})

test('trusted keys and pointer input skip immediately, including in-flight decode', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const name of ['keydown', 'pointerdown']) {
    const pending = Promise.withResolvers()
    const view = playStartup({ pending: pending.promise })
    await decoded()
    view.events.get(name)({ isTrusted: false, target: {} })
    assert.equal(view.state.phase, 'loading-media')
    view.events.get(name)({ isTrusted: true, target: {} })
    pending.resolve()
    await decoded()
    assert.equal(view.urls.size, 0)
    assert.equal(view.state.motion, 'skipped')
    assert.equal(await view.animation.wait(), false)
    assert.ok(!view.audio.includes('started'))
  }
})

test('reduced motion fetches only the poster and manual playback keeps an early workbench covered', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const quiet = playStartup({ quiet: true })
  const system = playStartup({ reduced: true })
  const early = quiet.animation.wait()
  await decoded()
  assert.equal(system.state.ocean, 'ready')
  assert.deepEqual(quiet.requested, ['poster'])
  assert.equal(quiet.manual.hidden, false)
  t.mock.timers.tick(599)
  quiet.click('play')
  await decoded()
  t.mock.timers.tick(1)
  assert.equal(await system.animation.wait(), false)
  assert.equal(quiet.state.phase, 'story')
  assert.equal(quiet.requested.filter(kind => kind === 'poster').length, 1)
  system.animation.play()
  await decoded()
  t.mock.timers.tick(5680)
  assert.equal(await early, true)
  assert.equal(await system.animation.wait(), true)
})

test('switching to reduced motion cancels image decoding and lets a manual replay start cleanly', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const view = playStartup()
  const film = view.document.querySelector('.cinema-film')
  const original = Object.getOwnPropertyDescriptor(film, 'src')
  Object.defineProperty(film, 'src', { set(url) { this.url = url } })
  await decoded()
  assert.equal(view.state.phase, 'loading-media')
  assert.equal(view.urls.size, 1)
  view.animation.reduce()
  assert.equal(film.onload, null)
  assert.equal(view.urls.size, 0)
  Object.defineProperty(film, 'src', original)
  await view.animation.play()
  assert.equal(view.state.phase, 'story')
  await view.animation.cancel()
  assert.equal(view.urls.size, 0)
})

test('sound toggle remembers mute and an audio decode error leaves the film playing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const view = playStartup({ muted: true })
  const silent = playStartup({ fail: 'sound' })
  await decoded()
  assert.ok(!view.requested.includes('sound'))
  view.click('sound')
  await decoded()
  assert.deepEqual(view.audio, ['started'])
  view.animation.toggleSound()
  assert.equal(view.audio.at(-1), 0)
  assert.equal(view.button.textContent, 'off')
  assert.deepEqual(view.sent.at(-1), ['ds-superagent:startup-sound', true])
  assert.equal(silent.state.phase, 'story')
  assert.deepEqual(silent.audio, ['closed'])
})

test('broken imagery, stalled delivery, cancellation and hiding a window always release the workspace', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const views = [playStartup({ fail: 'ipc' }), playStartup({ fail: 'animation' }),
    playStartup({ pending: new Promise(() => {}) }), playStartup(), playStartup(), playStartup(), playStartup(),
    playStartup({ fail: 'poster' })]
  await decoded()
  assert.equal(views[1].state.ocean, 'ready')
  assert.equal(views[1].state.motion, 'fallback')
  assert.equal(views[7].state.motion, 'fallback')
  views[3].animation.reduce()
  views[4].animation.cancel()
  views[5].document.hidden = true
  views[5].events.get('visibilitychange')()
  views[6].events.get('pagehide')()
  t.mock.timers.tick(21_000)
  for (const view of views) {
    assert.equal(await view.animation.wait(), false)
    assert.equal(view.state.phase, 'wait')
    assert.equal(view.animation.watched(), false)
    assert.equal(view.skip.hidden, true)
    assert.equal(view.urls.size, 0)
    assert.ok(!view.audio.includes('started') || view.audio.includes('closed'))
  }
})

test('recovery controls still send actions through the isolated preload', () => {
  const view = playStartup({ failure: true })
  view.click('retry')
  assert.deepEqual(view.sent, [['ds-superagent:startup-action', 'retry']])
  assert.deepEqual(view.requested, [])
})
