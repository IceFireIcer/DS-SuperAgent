import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { AppearanceSettings, installAppearance, normalizeAppearance, setAppearance } from '../src/client/appearance.js'
import { ACCENT_INKS, INKS, luminance } from '../src/client/inks.js'
import { CONVERSATION_CSS, SHELL_CSS } from '../src/client/styles.js'
import { allThemes, themeCss } from '../src/client/themes.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

function browser(context, body = '') {
  const { window } = new JSDOM(`<!doctype html>${body}`, { url: 'https://appearance.test', pretendToBeVisual: true })
  const globals = {
    window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  }
  const previous = Object.fromEntries(Object.keys(globals).map(name => [name, globalThis[name]]))
  Object.assign(globalThis, globals)
  context.after(() => {
    Object.assign(globalThis, previous)
    window.close()
  })
  return window
}

test('every theme and preset declares both palettes on the document root', () => {
  const themes = allThemes()
  assert.deepEqual(Object.keys(themes), ['deepseek', 'mono', 'paper', 'moonlight'])
  assert.equal(ACCENT_INKS.length, 7)
  for (const theme of Object.values(themes)) {
    for (const ink of ACCENT_INKS) {
      const [light, dark] = themeCss(theme, INKS[ink][0]).split('\n')
      assert.ok(light.startsWith(':root{'))
      assert.ok(dark.startsWith(':root:has(> body[data-ds-dark-theme]){'))
      assert.ok(light.includes(`--bt-main:${theme.light.bg};`))
      assert.ok(dark.includes(`--bt-main:${theme.dark.bg};`))
      assert.ok(light.includes(`--bt-accent:${INKS[ink][0]};`))
      assert.ok(dark.includes(`--bt-accent:${INKS[ink][1]};`))
      assert.match(dark, /--bt-glass-bg:color-mix\(in srgb,var\(--bt-main\) 74%/)
    }
  }
  assert.doesNotMatch(themeCss(themes.deepseek, '#fff;}'), /#fff;}/)
})

test('text, focus and necessary control edges stay legible on workbench surfaces', () => {
  const accents = [undefined, ...ACCENT_INKS.map(id => INKS[id][0]), '#000000', '#ffffff', '#777777', '#ffff00']
  for (const theme of Object.values(allThemes())) {
    for (const accent of accents) {
      for (const palette of themeCss(theme, accent).split('\n').slice(0, 2)) {
        const colors = Object.fromEntries([...palette.matchAll(/--bt-([a-z0-9-]+):(#[a-f0-9]{6})/giu)].map(([, name, hex]) => [name, hex]))
        const check = (ink, surface, minimum) => {
          const values = [ink, surface].map(name => luminance(colors[name]) + 0.05)
          assert.ok(Math.max(...values) / Math.min(...values) >= minimum,
            [theme.label, accent, ink, colors[ink], surface, colors[surface]].join(' '))
        }
        for (const surface of ['main', 'sidebar', 'card', 'active', 'surface-soft', 'surface-hover', 'surface-pressed']) {
          for (const text of ['ink', 'ink-2', 'ink-3', 'accent-text', 'warn', 'danger', 'green']) check(text, surface, 4.5)
          for (const boundary of ['focus', 'control-edge']) check(boundary, surface, 3)
        }
        for (const surface of ['accent', 'accent-hover', 'accent-pressed']) check('accent-ink', surface, 4.5)
        check('user-ink', 'user', 4.5)
      }
    }
  }
})

test('the shared component styles consume font, radius and color tokens', () => {
  const css = `${SHELL_CSS.slice(SHELL_CSS.indexOf('body{-webkit'))}${CONVERSATION_CSS}`
  assert.doesNotMatch(css, /(?:font-size|border(?:-[\w-]+)?-radius):\s*\d/)
  assert.doesNotMatch(css, /#[\da-f]{3,8}\b|\brgba?\(/i)
  assert.match(css, /\.bt-bubble\{[^}]*font-size:var\(--dsh-content-font-size,var\(--bt-font-control\)\)/)
})

test('appearance restores saved settings, updates root colors, and cleans up', (context) => {
  const window = browser(context, '<body data-bt-motion="normal"></body>')
  const storage = window.localStorage
  storage.setItem('ds-superagent:appearance', JSON.stringify({ theme: 'paper', accent: INKS.charcoal[0], motion: 'quiet' }))
  const calls = []
  const cleanup = installAppearance({ overrideTokens(id, tokens) {
    calls.push({ id, tokens })
    return () => calls.push('released')
  } })
  let cleaned = false
  context.after(() => { if (!cleaned) cleanup() })
  const { document } = window
  const rootInk = () => window.getComputedStyle(document.documentElement).getPropertyValue('--bt-accent').trim()
  assert.equal(rootInk(), INKS.charcoal[0])
  document.body.setAttribute('data-ds-dark-theme', '')
  assert.equal(rootInk(), INKS.charcoal[1])
  assert.equal(document.body.dataset.btMotion, 'quiet')
  setAppearance({ theme: 'moonlight', accent: null, motion: 'lively' })
  assert.equal(rootInk(), allThemes().moonlight.dark.accent)
  assert.equal(document.body.dataset.btMotion, 'lively')
  assert.deepEqual(JSON.parse(storage.getItem('ds-superagent:appearance')), { theme: 'moonlight', accent: null, motion: 'lively' })
  assert.deepEqual(normalizeAppearance({ theme: 'constructor', accent: 'red', motion: 'off' }), { theme: 'deepseek', accent: null, motion: 'normal' })
  assert.equal(calls[1].id, 'ds-superagent')
  assert.equal(calls[2], 'released')
  cleanup()
  cleaned = true
  assert.equal(document.body.dataset.btMotion, 'normal')
  assert.equal(document.head.querySelector('style'), null)
  assert.equal(calls[3], 'released')
})

test('the settings selectors write through the DSH theme service and follow its events', async (context) => {
  const window = browser(context, '<div id="settings"></div>')
  const root = createRoot(window.document.getElementById('settings'))
  const cleanup = installAppearance()
  const listeners = new Set()
  let snapshot = { preference: 'system', fontSizes: { text: 14 } }
  const publish = next => { snapshot = { ...snapshot, ...next }; for (const listener of listeners) listener(snapshot) }
  const service = {
    getTheme: () => snapshot,
    setTheme: preference => publish({ preference }),
    setFontSize: (role, size) => publish({ fontSizes: { ...snapshot.fontSizes, [role]: size } }),
  }
  const localeListeners = new Set()
  const locale = {
    getLocale: () => ({ active: locale.active, locales: [{ id: 'en', label: 'English' }, { id: 'zh-TW', label: '繁體中文' }] }),
    active: 'en',
    setLocale(id) {
      locale.active = id
      for (const listener of localeListeners) listener()
    },
  }
  const ctx = {
    get: id => ({ theme: service, locale })[id],
    on: (event, listener) => {
      assert.ok(['theme/change', 'locale/change'].includes(event))
      const subscribers = event === 'locale/change' ? localeListeners : listeners
      subscribers.add(listener)
      return () => subscribers.delete(listener)
    },
  }
  try {
    await act(() => root.render(createElement(AppearanceSettings, { ctx })))
    const { document } = window
    const language = document.querySelector('.bt-appearance button[data-choice="language"]')
    const languages = await openMenu(language)
    assert.equal(languages.getAttribute('aria-label'), 'Language')
    assert.deepEqual([...languages.querySelectorAll('[role=menuitemradio]')].map(item => [item.textContent, item.lang]),
      [['English', 'en'], ['繁體中文', 'zh-TW']])
    await chooseMenu(language, 'zh-TW')
    assert.equal(locale.active, 'zh-TW')
    assert.equal(language.dataset.value, 'zh-TW')
    assert.equal(language.getAttribute('aria-label'), 'Language: 繁體中文')
    await act(() => locale.setLocale('en'))
    assert.equal(language.dataset.value, 'en')
    const theme = document.querySelector('.bt-appearance button[data-choice="theme"]')
    const themes = await openMenu(theme)
    assert.equal(themes.getAttribute('aria-label'), 'Theme')
    assert.equal(themes.querySelector('[aria-checked=true]').dataset.value, 'deepseek')
    await chooseMenu(theme, 'paper')
    assert.equal(theme.getAttribute('aria-label'), 'Theme: ' + allThemes().paper.label)
    assert.equal(theme.dataset.value, 'paper')
    assert.equal(JSON.parse(window.localStorage.getItem('ds-superagent:appearance')).theme, 'paper')
    assert.equal(window.getComputedStyle(document.documentElement).getPropertyValue('--bt-main').trim(), allThemes().paper.light.bg)
    const modeButton = label => [...document.querySelectorAll('button')].find(button => button.textContent === label)
    assert.equal(modeButton('Follow system').getAttribute('aria-pressed'), 'true')
    await act(() => modeButton('Dark mode').click())
    assert.equal(snapshot.preference, 'dark')
    assert.equal(modeButton('Dark mode').getAttribute('aria-pressed'), 'true')
    await act(() => service.setTheme('light'))
    assert.equal(modeButton('Light mode').getAttribute('aria-pressed'), 'true')
    const range = document.querySelector('input[type=range]')
    assert.deepEqual([range.min, range.max, range.value], ['12', '18', '14'])
    await act(() => service.setFontSize('text', 18))
    assert.equal(range.value, '18')
    assert.equal(range.getAttribute('aria-valuetext'), '18px')
    const [notifications, results] = document.querySelectorAll('input[role=switch]')
    assert.equal(notifications.checked, true)
    assert.equal(results.checked, false)
    await act(() => results.click())
    await act(() => notifications.click())
    assert.equal(results.disabled, true)
    assert.deepEqual(JSON.parse(window.localStorage.getItem('ds-superagent:notify')), { enabled: false, importantResults: true })
    await act(() => notifications.click())
    assert.equal(results.checked, true)
    assert.equal(results.disabled, false)
  } finally {
    await act(() => root.unmount())
    cleanup()
    assert.equal(listeners.size, 0)
    assert.equal(localeListeners.size, 0)
  }
})
