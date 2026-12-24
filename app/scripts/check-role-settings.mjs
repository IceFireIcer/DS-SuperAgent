import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { setTimeout as sleep } from 'node:timers/promises'
import { release } from 'node:os'
import { SETTINGS_GROUPS, SETTINGS_SECTIONS } from '../../superagent/dsh/src/client/settings-navigation.js'
import { roleSettingsZh } from '../../superagent/dsh/src/client/role-settings-locales.js'
import { openChoiceMenu, openRoleInstructions, openSettingsPart } from './packed-settings.mjs'
import { checkCards, checkModelMenu, selectChoice } from './check-ux28-layout.mjs'

const samples = [
  [1440, 'zh', 'deepseek', 'light', '#fafbfd'],
  [1000, 'en', 'paper', 'dark', '#1f1e1b'],
  [1120, 'zh', 'mono', 'light', '#ffffff'],
  [1440, 'en', 'mono', 'dark', '#0f0f0f'],
  [1000, 'zh', 'deepseek', 'dark', '#181b21'],
  [1120, 'en', 'paper', 'light', '#faf9f5'],
  [1440, 'zh', 'moonlight', 'light', '#f7f9fc'],
  [1120, 'en', 'moonlight', 'dark', '#0b1020'],
]

const open = (page, part, selector) => openSettingsPart(code => page.evaluate(code), part, selector)
const card = (page, role) => page.locator('.bt-role-editor[data-role=' + role + ']')
const model = (page, role) => card(page, role).locator('.bt-choice-trigger').first()
const effort = (page, role) => card(page, role).locator('.bt-choice-trigger').nth(1)
const focus = locator => locator.evaluate(node => document.activeElement === node)

async function closeSettings(page) {
  await page.locator('.bt-superagent-settings .bt-settings-close').press('Enter')
  await page.locator('.bt-superagent-settings').waitFor({ state: 'hidden' })
}

async function appearance(page, [width, language, theme, mode, color]) {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 800 })
  await open(page, 'appearance', '[data-choice=language]')
  const panel = page.locator('.bt-superagent-settings .bt-appearance')
  await selectChoice(panel.locator('[data-choice=language]'), language)
  await selectChoice(panel.locator('[data-choice=theme]'), theme)
  await panel.locator('[data-choice=' + mode + ']').press('Enter')
  await page.waitForFunction(expected => getComputedStyle(document.documentElement).getPropertyValue('--bt-main').trim() === expected, color)
  assert.equal(await page.evaluate(() => innerWidth), width)
  await closeSettings(page)
}

async function surfaces(page, color, log) {
  const result = await page.evaluate(expected => {
    const rgb = 'rgb(' + expected.slice(1).match(/../gu).map(pair => parseInt(pair, 16)).join(', ') + ')'
    const selectors = ['div[class*="_sidebarCol"]', '.bt-workbench-nav', '.bt-superagent-settings', '.bt-settings-nav',
      '.bt-settings-rail', '.bt-settings-head', '.bt-settings-anchors', '.bt-settings-scroll']
    const errors = []
    for (const selector of selectors) {
      let node = document.querySelector(selector)
      if (!node || !node.getClientRects().length) continue
      while (node && getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)') node = node.parentElement
      const actual = node && getComputedStyle(node).backgroundColor
      if (actual !== rgb) errors.push([selector, actual, rgb])
    }
    const scroll = document.querySelector('.bt-settings-scroll')
    if (scroll) scroll.scrollTop = scroll.scrollHeight
    return { errors, scrolled: !!scroll?.scrollTop }
  }, color)
  if (result.errors.length) log('Surface mismatch', result.errors)
  assert.deepEqual(result.errors, [])
  return result.scrolled
}

async function layout(page, width, log) {
  await effort(page, 'worker').waitFor()
  const fields = page.locator('.bt-role-editor .bt-choice-trigger[aria-describedby$="-route"]')
  const arrangement = await checkCards(fields, width)
  const size = await page.locator('.bt-role-editors').evaluate(el => el.getBoundingClientRect().width)
  const rows = await page.locator('.bt-role-editor').evaluateAll(cards => cards.map(item => {
    const [model, effort] = item.querySelectorAll('.bt-choice-trigger')
    return [item.getBoundingClientRect().width, model.getBoundingClientRect().top, effort.getBoundingClientRect().top]
  }))
  log('Cards', width, size, arrangement, JSON.stringify(rows))
  assert.equal(arrangement, size >= 744 ? 'columns' : 'stacked')
  if (size >= 744) assert.ok(rows.every(row => row.every((value, i) => Math.abs(value - rows[0][i]) < 1)))
  assert.equal(await page.locator('.bt-role-editor details').count(), 3)
  assert.equal(await page.locator('.bt-role-editor details:not(.bt-role-expand)').count(), 0)
  return arrangement
}

async function effortMenu(page, language, efforts, screenshot) {
  const trigger = effort(page, 'main')
  const menu = await openChoiceMenu(trigger)
  const options = await menu.getByRole('menuitemradio').evaluateAll(nodes => nodes.map(node => [node.dataset.value,
    node.getAttribute('aria-label'), node.getAttribute('aria-description'), node.querySelector('.bt-choice-detail')?.textContent ?? null]))
  await screenshot()
  const zh = language === 'zh'
  assert.deepEqual(options[0], ['', zh ? '服务商默认' : 'Provider default', null, null])
  assert.deepEqual(options.slice(1), efforts.map(({ id, name, description }, i) => {
    const detail = zh ? roleSettingsZh[description] : description
    return [id, zh ? ['关闭', '低', '高', '最高'][i] : name, detail, detail]
  }))
  assert.ok(await menu.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
      && node.scrollWidth <= node.clientWidth + 1
  }))
  await page.keyboard.press('End')
  assert.ok(await focus(menu.getByRole('menuitemradio').last()))
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await focus(trigger))
}

async function systemPreferences(page, capture, log) {
  await open(page, 'roles', '.bt-role-editor')
  await openRoleInstructions(page.locator('.bt-superagent-settings'), 'main')
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Emulation.setEmulatedMedia', { features: [
      { name: 'forced-colors', value: 'active' },
      { name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-reduced-transparency', value: 'reduce' },
    ] })
    const matches = await page.evaluate(() => ({ forcedColors: matchMedia('(forced-colors: active)').matches,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      reducedTransparency: matchMedia('(prefers-reduced-transparency: reduce)').matches,
      settings: Boolean(document.querySelector('.bt-superagent-settings')),
      overflow: [...document.querySelectorAll('.bt-role-editor')].some(card => card.scrollWidth > card.clientWidth + 1) }))
    const contrast = await page.evaluate(() => {
      const card = document.querySelector('.bt-role-editor .bt-ps-card')
      const field = card?.querySelector('textarea')
      const rgb = value => value.match(/[\d.]+/gu)?.slice(0, 3).map(Number)
      const luminance = value => {
        const channels = rgb(value)
        if (!channels || channels.length < 3) return NaN
        const linear = channels.map(channel => {
          const normalized = channel / 255
          return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
        })
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
      }
      const foreground = field && getComputedStyle(field).color
      const background = field && getComputedStyle(field).backgroundColor
      const surface = card && getComputedStyle(card).backgroundColor
      const actualBackground = background === 'rgba(0, 0, 0, 0)' ? surface : background
      const values = foreground && actualBackground ? [luminance(foreground), luminance(actualBackground)] : []
      const ratio = values.length === 2 ? (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05) : NaN
      return { foreground, background: actualBackground, ratio }
    })
    assert.equal(matches.forcedColors, true)
    assert.equal(matches.reducedMotion, true)
    assert.equal(matches.reducedTransparency, true)
    assert.equal(matches.settings, true)
    assert.equal(matches.overflow, false)
    assert.ok(contrast.ratio >= 4.5, JSON.stringify(contrast))
    await capture('roles-after-accessibility', page)
    log('System accessibility modes', matches, contrast)
  } finally {
    await cdp.send('Emulation.setEmulatedMedia', { features: [] })
    await cdp.detach()
  }
}

async function verifyInstructionsHeight(page, capture) {
  await openRoleInstructions(page.locator('.bt-superagent-settings'), 'worker')
  const compact = await page.locator('.bt-role-editor:not([data-role=worker]) .bt-ps-card').evaluateAll(cards =>
    cards.map(node => {
      const card = node.getBoundingClientRect()
      const summary = node.querySelector('.bt-role-expand summary').getBoundingClientRect()
      return card.bottom - summary.bottom
    }))
  assert.ok(compact.every(gap => gap >= 0 && gap <= 16), JSON.stringify(compact))
  await capture('roles-after-1440-instructions', page)
}

async function verifySettingsDestinations(page, sample, log) {
  const [, , theme, mode, color] = sample
  let scrolled = 0
  assert.equal(await page.locator('.bt-settings-nav button[data-group]').count(), 11)
  for (const { id } of SETTINGS_SECTIONS) {
    try {
      if (id === 'built-in-plugins') {
        await page.locator('.bt-anchor[data-target=built-in-plugins]').press('Enter')
        await page.locator('.bt-superagent-settings').waitFor({ state: 'hidden' })
        await page.getByText(/^(Experimental plugins|实验性插件)$/u).first().waitFor()
        await surfaces(page, color, log)
        await page.locator('.bt-sidebar-roles [data-role-card=main]').click()
        await open(page, 'capabilities')
        continue
      }
      await open(page, id)
      if (await surfaces(page, color, log)) {
        scrolled++
        await surfaces(page, color, log)
      }
    } catch (error) { log('Navigation failure', id); throw error }
  }
  log('Verified destinations', SETTINGS_SECTIONS.length, theme, mode, scrolled)
  await closeSettings(page)
  return scrolled
}

async function checkThemeSample({ page, sample, efforts, capture, log }) {
  const [width, language, theme, mode] = sample
  const name = 'roles-after-' + [width, language, theme, mode].join('-')
  log('Appearance', width, language, theme, mode, sample[4])
  await appearance(page, sample)
  if (sample === samples[0]) await capture('roles-after-1440-workbench', page)
  await surfaces(page, sample[4], log)
  await open(page, 'roles', '.bt-role-editor')
  await capture(name, page)
  const arrangement = await layout(page, width, log)
  await checkModelMenu(page, model(page, 'router'))
  if (sample === samples[0] || sample === samples[1]) {
    await effortMenu(page, language, efforts, () => capture(name + '-effort', page))
  }
  if (sample === samples[0]) await verifyInstructionsHeight(page, capture)
  return arrangement
}

async function verifyRoleEditorBreakpoint(page, log) {
  await appearance(page, samples[3])
  await open(page, 'roles', '.bt-role-editor')
  const editor = page.locator('.bt-role-editors')
  try {
    for (const [contentWidth, expected] of [[743, 'stacked'], [744, 'columns']]) {
      await editor.evaluate((node, width) => { node.style.width = width + 'px' }, contentWidth)
      await page.waitForFunction(width => document.querySelector('.bt-role-editors')
        ?.getBoundingClientRect().width === width, contentWidth)
      assert.equal(await layout(page, 1439, log), expected)
      log('Role editor content width', contentWidth, expected)
    }
  } finally { await editor.evaluate(node => { node.style.width = '' }) }
  log('Responsive threshold', 743, 744)
}

async function verifySidebarToggle(page, capture, log) {
  await page.setViewportSize({ width: 1440, height: 900 })
  const frame = page.locator('div[class*="_frame"]').first()
  const toggle = page.locator('button[data-sidebar-toggle]:visible, [data-slot="shell.leading"] button:visible').first()
  const initialSide = await frame.getAttribute('data-sidebar-collapsed') !== null
  const initialLabel = await toggle.getAttribute('aria-label')
  await toggle.click()
  await page.waitForFunction(previous => (document.querySelector('div[class*="_frame"]')
    ?.hasAttribute('data-sidebar-collapsed')) !== previous, initialSide)
  const railSide = await frame.getAttribute('data-sidebar-collapsed') !== null
  const railWidth = await page.locator('div[class*="_sidebarCol"]').evaluate(node => node.getBoundingClientRect().width)
  assert.notEqual(railSide, initialSide)
  assert.notEqual(await toggle.getAttribute('aria-label'), initialLabel)
  assert.ok(railWidth > 0)
  await capture('roles-after-sidebar-collapsed', page)
  await toggle.click()
  await page.waitForFunction(expected => (document.querySelector('div[class*="_frame"]')
    ?.hasAttribute('data-sidebar-collapsed')) === expected, initialSide)
  log('Sidebar fold and restore', initialSide, railSide, railWidth)
}

async function verifyNativeCaption({ page, capture, log, windowBounds, nativeCapture }) {
  await appearance(page, samples[0])
  await open(page, 'roles', '.bt-role-editor')
  assert.ok(Number(release().split('.')[2]) >= 22621, 'Mica requires Windows 11 22H2 or later')
  const nativeFrame = await page.evaluate(() => ({
    captionHeight: getComputedStyle(document.documentElement).getPropertyValue('--dsh-windows-titlebar-height').trim(),
    rail: getComputedStyle(document.querySelector('.bt-superagent-settings .bt-settings-rail')).backgroundColor,
    sidebar: getComputedStyle(document.querySelector('div[class*="_sidebarCol"]')).backgroundColor,
    content: getComputedStyle(document.querySelector('div[class*="_centerCol"]')).backgroundColor,
  }))
  assert.equal(nativeFrame.captionHeight, '40px')
  assert.deepEqual([nativeFrame.sidebar, nativeFrame.content], [nativeFrame.rail, nativeFrame.rail])
  await capture('roles-after-mica', page)
  await page.bringToFront()
  await page.evaluate(() => window.focus())
  const nativeShot = await nativeCapture(await page.evaluate(() => devicePixelRatio))
  if (nativeShot) {
    const expectedRgb = nativeFrame.rail.match(/[\d.]+/gu)?.slice(0, 3).map(value => Number(value).toString(16).padStart(2, '0')).join('')
    assert.ok(expectedRgb, JSON.stringify(nativeFrame))
    const expectedPixel = '#' + expectedRgb.toUpperCase()
    assert.equal(nativeShot.captionSamples.length, 5)
    assert.deepEqual(nativeShot.captionSamples, Array(5).fill(expectedPixel), JSON.stringify({ nativeFrame, nativeShot }))
    log('Composited Mica caption pixels', nativeShot.width, nativeShot.height, expectedPixel)
  }
  log('Windows Mica surfaces', nativeFrame)
  await verifyCaptionDrag(page, windowBounds, log)
}

async function verifyCaptionDrag(page, windowBounds, log) {
  const dragRegion = await page.evaluate(() => [...document.querySelectorAll('html[data-windows-titlebar] :is(.bt-pane,.bt-panel)')]
    .map(node => {
      const style = getComputedStyle(node, '::before')
      const rect = node.getBoundingClientRect()
      return { region: style.getPropertyValue('-webkit-app-region'), width: rect.width, height: style.height }
    })
    .find(item => item.region === 'drag' && item.width > 0 && item.height !== '0px'))
  assert.ok(dragRegion, 'The Windows caption drag region is missing')
  const before = await windowBounds()
  assert.equal(before.bounds.windowState, 'normal')
  let after
  try {
    if (typeof windowBounds.drag === 'function') await windowBounds.drag(70, 35)
    else {
      const x = Math.round((await page.evaluate(() => innerWidth)) / 2)
      await page.mouse.move(x, 20)
      await page.mouse.down()
      await page.mouse.move(x + 70, 55, { steps: 5 })
      await page.mouse.up()
    }
    after = await windowBounds()
    const moved = after.bounds.left !== before.bounds.left || after.bounds.top !== before.bounds.top
    log('Caption drag region', dragRegion, 'native movement', moved)
  } finally {
    await page.mouse.up().catch(() => {})
    const after = await windowBounds()
    await windowBounds.set(before.bounds)
    assert.equal((await windowBounds()).bounds.left, before.bounds.left)
    assert.equal((await windowBounds()).bounds.top, before.bounds.top)
    log('Restored native window position', after.bounds.left, after.bounds.top)
  }
}

async function matrix({ page, capture, log, efforts, desktop, windowBounds, nativeCapture }) {
  assert.equal(SETTINGS_GROUPS.length, 11)
  assert.equal(SETTINGS_SECTIONS.length, 33)
  const layouts = new Set()
  let scrolled = 0
  for (const sample of samples) {
    layouts.add(await checkThemeSample({ page, sample, efforts, capture, log }))
    scrolled += await verifySettingsDestinations(page, sample, log)
  }
  assert.equal(layouts.size, 2)
  assert.ok(scrolled > 0)
  await verifyRoleEditorBreakpoint(page, log)
  await verifySidebarToggle(page, capture, log)
  await systemPreferences(page, capture, log)
  if (desktop) await verifyNativeCaption({ page, capture, log, windowBounds, nativeCapture })
}

async function draftChecks(page, capture, log) {
  const settings = page.locator('.bt-superagent-settings')
  const main = await openRoleInstructions(settings, 'main')
  await main.fill('Discard this draft.')
  await settings.locator('button[data-group=tools]').press('Enter')
  const confirm = settings.getByRole('alertdialog')
  await confirm.getByRole('button', { name: 'Keep editing' }).press('Enter')
  assert.equal(await main.inputValue(), 'Discard this draft.')
  await settings.locator('.bt-settings-save').getByRole('button', { name: 'Cancel' }).press('Enter')
  await confirm.getByRole('button', { name: 'Discard changes' }).press('Enter')
  await settings.waitFor({ state: 'hidden' })
  await open(page, 'roles', '.bt-role-editor')
  assert.notEqual(await card(page, 'main').locator('textarea').inputValue(), 'Discard this draft.')
  log('Draft cancellation and leave protection verified')
  await selectChoice(model(page, 'worker'), 'fixture-local/deepseek-flash')
  const chip = card(page, 'worker').locator('.bt-role-route .bt-ps-chip')
  await chip.waitFor()
  const chipMetrics = await chip.evaluate(node => {
    const rect = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    return [node.textContent, rect.height, parseFloat(style.lineHeight), style.textAlign, style.alignItems,
      node.scrollWidth <= node.clientWidth + 1 && rect.right <= node.parentElement.getBoundingClientRect().right]
  })
  log('Provider label', chipMetrics)
  assert.equal(chipMetrics[0], providerName)
  assert.ok(chipMetrics[1] >= 2 * chipMetrics[2])
  assert.deepEqual(chipMetrics.slice(3), ['center', 'center', true])
  await capture('roles-after-provider', page)
  await selectChoice(model(page, 'worker'), 'main')
  await selectChoice(model(page, 'router'), 'main')
  await selectChoice(model(page, 'main'), pro)
  await card(page, 'router').locator('.bt-role-route').filter({ hasText: 'DeepSeek V4 Pro' }).waitFor()
  await selectChoice(model(page, 'worker'), flash)
  await page.waitForFunction(() => [...document.querySelectorAll('.bt-role-editor')]
    .every(editor => editor.querySelectorAll('.bt-choice-trigger').length >= 2))
  await selectChoice(effort(page, 'main'), 'low')
  await selectChoice(effort(page, 'router'), 'high')
  await selectChoice(effort(page, 'worker'), 'max')
  await layout(page, 1440, log)
  await capture('roles-after-linked', page)
  await openRoleInstructions(settings, 'main')
  await main.fill('Check the revised goal')
  const router = await openRoleInstructions(settings, 'router')
  await router.fill('Plan ')
  await card(page, 'router').locator('summary').press('Enter')
  await settings.locator('.bt-settings-save .bt-send').press('Enter')
  await router.waitFor()
  assert.ok(await focus(router))
  assert.equal(await router.getAttribute('aria-invalid'), 'true')
  await router.press('End')
  await card(page, 'router').getByRole('button', { name: 'Insert {{goal}} (required)' }).press('Enter')
  assert.equal(await router.inputValue(), 'Plan {{goal}}')
  const worker = await openRoleInstructions(settings, 'worker')
  await worker.fill('检查旧目标。')
  await worker.evaluate(node => node.setSelectionRange(2, 5))
  const insert = variable => card(page, 'worker').getByRole('button', { name: 'Insert {{' + variable + '}}' })
  await insert('goal').click()
  assert.ok(await focus(worker))
  assert.equal(await worker.inputValue(), '检查{{goal}}。')
  await insert('constraints').press('Space')
  await insert('evidence').press('Enter')
  assert.ok(await focus(worker))
  assert.equal(await worker.inputValue(), workerText)
  assert.deepEqual(await worker.evaluate(node => [node.selectionStart, node.selectionEnd]), [workerText.length - 1, workerText.length - 1])
  await card(page, 'worker').getByRole('button', { name: 'Preview' }).press('Enter')
  await card(page, 'worker').locator('pre').filter({ hasText: 'current Ticket constraints' }).waitFor()
  await card(page, 'worker').getByRole('button', { name: 'Preview' }).press('Enter')
  await capture('roles-after-variables', page)
  log('Linked routes, keyboard and pointer insertion, focus and preview verified')
}

const providerName = 'Long provider name for the same model in two independent catalogs'
const flash = 'deepseek-account/deepseek-flash'
const pro = 'deepseek-account/deepseek-v4-pro'
const workerText = '检查{{goal}}{{constraints}}{{evidence}}。'

async function saveAndRetry(page, log) {
  const settings = page.locator('.bt-superagent-settings')
  const save = settings.locator('.bt-settings-save .bt-send')
  let writes = 0
  let reads = 0
  const intercept = async route => {
    const { endpoint, payload } = route.request().postDataJSON()
    if (endpoint === 'settings-save') writes++
    if (writes && endpoint === 'settings' && payload.limit === 50 && ++reads === 1) {
      return route.fulfill({ json: { ok: false, error: { code: 'FIXTURE_UNAVAILABLE', message: 'Refresh unavailable' } } })
    }
    return route.continue()
  }
  await page.route('**/api/product', intercept)
  try {
    await save.press('Enter')
    const retry = settings.getByRole('button', { name: 'Retry', exact: true })
    await retry.waitFor()
    assert.ok(await save.isDisabled())
    assert.equal(await card(page, 'worker').locator('textarea').inputValue(), workerText)
    await retry.press('Enter')
    await settings.locator('.bt-settings-save .bt-send:enabled').waitFor()
    assert.equal(writes, 1)
    assert.equal(reads, 2)
  } finally {
    log('Save and retry', writes, reads)
    await page.unroute('**/api/product', intercept)
  }
  await closeSettings(page)
}

async function mergeConflict(page, state, instanceId, product, log) {
  await open(page, 'roles', '.bt-role-editor')
  const settings = page.locator('.bt-superagent-settings')
  const worker = await openRoleInstructions(settings, 'worker')
  const merged = workerText + ' Verify.'
  await worker.fill(merged)
  const roles = structuredClone(state.roles)
  roles.router.instructions = 'Revised plan {{goal}}'
  const change = await product(page, 'settings-save', { instanceId, commandId: crypto.randomUUID(),
    expectedRevision: state.revision, roles })
  assert.equal(change.revision, state.revision + 1)
  await page.bringToFront()
  const save = settings.locator('.bt-settings-save .bt-send')
  await save.press('Enter')
  const merge = settings.getByRole('button', { name: 'Merge my edits' })
  await merge.waitFor()
  assert.equal(await worker.inputValue(), merged)
  await merge.press('Enter')
  await settings.locator('.bt-settings-save .bt-send:enabled').waitFor()
  assert.equal(await card(page, 'router').locator('textarea').inputValue(), 'Revised plan {{goal}}')
  await save.press('Enter')
  await settings.locator('.bt-settings-save .bt-send:enabled').waitFor()
  await closeSettings(page)
  const latest = await product(page, 'settings', { instanceId })
  assert.equal(latest.revision, state.revision + 2)
  assert.equal(latest.roles.worker.instructions, merged)
  assert.equal(latest.roles.router.instructions, 'Revised plan {{goal}}')
  log('Merged concurrent settings change', state.revision, latest.revision)
  return { instanceId, roles: latest.roles, revision: latest.revision }
}

async function waitUntil(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return
    await sleep(200)
  }
  assert.fail('Timed out waiting for the fixture turn')
}

export async function checkRoleSettings(context) {
  const { page, instanceId, saved, capture, product, log, desktop, windowBounds, nativeCapture,
    addProvider, calls, pendingReply, answer, checkRoute } = context
  const { provider, model: initialModel } = saved.roles.main.model
  const { efforts } = await product(page, 'settings-efforts', { instanceId, provider, model: initialModel })
  assert.deepEqual(efforts.map(item => item.id), ['off', 'low', 'high', 'max'])
  log('Role acceptance', release(), desktop, saved.revision)
  await matrix({ page, capture, log, efforts, desktop, windowBounds, nativeCapture })
  await appearance(page, samples[3])
  await addProvider(providerName)
  await page.locator('#main-message').press('Enter')
  await waitUntil(() => calls.some(call => call.role === 'main'))
  const requests = []
  const track = request => {
    if (request.url().endsWith('/api/product')) requests.push(request.postDataJSON().endpoint)
  }
  page.on('request', track)
  try {
    await open(page, 'roles', '.bt-role-editor')
    await draftChecks(page, capture, log)
    await saveAndRetry(page, log)
  } finally {
    pendingReply.resolve()
    page.off('request', track)
  }
  for (const endpoint of ['settings-save', 'settings', 'preset-applications', 'capability-list', 'capability-resolve']) {
    const count = requests.filter(item => item === endpoint).length
    log('Role requests', endpoint, count)
    if (endpoint !== 'settings') assert.equal(count, Number(endpoint === 'settings-save'))
  }
  const state = await product(page, 'settings', { instanceId })
  assert.equal(state.revision, saved.revision + 1)
  const { main, router, worker } = state.roles
  assert.deepEqual([main.model.model, main.model.effort, main.instructions], ['deepseek-v4-pro', 'low', 'Check the revised goal'])
  assert.deepEqual([router.modelSource, router.model.model, router.model.effort, router.instructions], ['main', main.model.model, 'high', 'Plan {{goal}}'])
  assert.deepEqual([worker.modelSource, worker.model.model, worker.model.effort, worker.instructions], ['custom', initialModel, 'max', workerText])
  await waitUntil(async () => (await product(page, 'history', { instanceId, limit: 50 })).messages.some(item => item.text === answer))
  assert.ok(calls.filter(call => call.role === 'main').every(call => call.model === initialModel && !call.edited))
  await checkRoute(page, instanceId, provider, main.model.model)
  const next = calls.findLast(call => call.role === 'main')
  assert.ok(next.edited)
  assert.equal(next.effort, main.model.effort)
  log('In-flight and next turn verified', saved.revision, state.revision)
  return mergeConflict(page, state, instanceId, product, log)
}

export async function verifyRoleRestart(page, previous, product, capture, log) {
  page.setDefaultTimeout(15000)
  await page.locator('[data-role-card=main]').waitFor({ timeout: 30000 })
  const state = await product(page, 'settings', { instanceId: previous.instanceId })
  assert.equal(state.revision, previous.revision)
  assert.deepEqual(state.roles, previous.roles)
  await appearance(page, samples[0])
  await open(page, 'roles', '.bt-role-editor')
  const settings = page.locator('.bt-superagent-settings')
  for (const [role, route] of [['main', pro], ['router', 'main'], ['worker', flash]]) {
    assert.equal(await model(page, role).getAttribute('data-value'), route)
    const trigger = effort(page, role)
    await trigger.waitFor()
    assert.equal(await trigger.getAttribute('data-value'), state.roles[role].model.effort)
    assert.equal(await card(page, role).locator('textarea').inputValue(), state.roles[role].instructions)
  }
  await capture('roles-after-restart', page)
  await openRoleInstructions(settings, 'worker')
  await capture('roles-after-reopened', page)
  log('Restart and readback verified', state.revision)
}
