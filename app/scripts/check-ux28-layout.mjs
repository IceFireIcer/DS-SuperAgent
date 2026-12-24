import assert from 'node:assert/strict'
import { checkMainWhale } from './check-superagent-ui.mjs'
import { openChoiceMenu, openSettingsPart } from './packed-settings.mjs'

// Each entry runs on both Desktop and Web, including both languages at each width.
const samples = [
  ['deepseek', 'light', 1440, 'en', '#fafbfd'],
  ['deepseek', 'dark', 1000, 'zh', '#181b21'],
  ['mono', 'light', 1120, 'zh', '#ffffff'],
  ['mono', 'dark', 1440, 'en', '#0f0f0f'],
  ['paper', 'light', 1000, 'en', '#faf9f5'],
  ['paper', 'dark', 1120, 'zh', '#1f1e1b'],
  ['moonlight', 'light', 1440, 'zh', '#f7f9fc'],
  ['moonlight', 'dark', 1120, 'en', '#0b1020'],
]

export async function selectChoice(trigger, value) {
  if (await trigger.getAttribute('data-value') === value) return
  const menu = await openChoiceMenu(trigger)
  await menu.locator('[role=menuitemradio][data-value="' + value + '"]').press('Enter')
  await menu.waitFor({ state: 'hidden' })
  await trigger.and(trigger.page().locator('[data-value="' + value + '"]')).waitFor()
}

export async function checkSetupLayout(page, action) {
  const original = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const composer = page.locator('.bt-main-composer-form')
  const dock = page.locator('.bt-superagent-model-dock')
  assert.equal(await dock.getByRole('button').count(), 1)
  for (const width of [1000, 1120, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 800 })
    await page.waitForFunction(expected => innerWidth === expected, width)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const form = await composer.boundingBox()
    const guide = await dock.boundingBox()
    const button = await action.boundingBox()
    assert.ok(Math.abs(form.x - button.x) < 2 && Math.abs(form.width - guide.width) < 2,
      JSON.stringify({ width, form: form && [form.x, form.width], guide: guide && [guide.x, guide.width], button: button && [button.x, button.width] }))
    assert.ok(button.y + button.height <= form.y && form.x >= 0 && form.x + form.width <= width)
  }
  await page.setViewportSize(original)
}

async function checkGroups(settings, locale) {
  const groups = settings.locator('.bt-settings-nav button[data-group]')
  const ids = await groups.evaluateAll(nodes => nodes.map(node => node.dataset.group))
  assert.deepEqual(ids, ['account', 'models', 'roles', 'tools', 'workspaces', 'connect', 'work', 'memory', 'privacy', 'usage', 'advanced'])
  const keyboard = settings.page().keyboard
  await groups.last().press('Home')
  for (const [index, id] of ids.entries()) {
    if (index) await keyboard.press('ArrowDown')
    const button = groups.nth(index)
    assert.ok(await button.evaluate(node => node === document.activeElement), id)
    await keyboard.press('Enter')
    assert.equal(await button.getAttribute('aria-current'), 'page', id)
    const part = settings.locator('.bt-settings-scroll [data-part] > .bt-set-part-body').first()
    await part.waitFor()
    assert.ok(await part.evaluate(el => el.scrollWidth <= el.clientWidth + 1), id + ' overflows horizontally')
  }
  await settings.locator('.bt-set-search').press('Enter')
  const search = settings.getByRole('combobox')
  await search.fill(locale === 'zh' ? '角色模型' : 'role models')
  await settings.locator('[role=option][id$="-hit-roles"][aria-selected=true]').waitFor()
  await search.press('Enter')
  await settings.locator('[data-part=roles]:focus').waitFor()
}

async function showSectionStart(settings) {
  await settings.locator('.bt-settings-scroll > [data-part]').evaluate(async section => {
    section.parentElement.scrollTop = 0
    await Promise.allSettled(section.getAnimations().map(animation => animation.finished))
  })
}

async function checkProviders(settings) {
  const rows = settings.locator('[data-part=providers] .bt-provider-summary')
  await rows.nth(1).waitFor()
  await showSectionStart(settings)
  assert.match(await rows.first().innerText(), /DeepSeek\s*(Account|账号|账户)/iu)
  assert.equal(await rows.filter({ hasText: /DeepSeek\s*API/iu }).count(), 1)
  const problems = await rows.evaluateAll(nodes => nodes.flatMap((row, index) => {
    const { left, right, width } = row.getBoundingClientRect()
    return row.getAttribute('aria-expanded') !== 'false' || !width || left < 0 || right > innerWidth
      || row.scrollWidth > row.clientWidth + 1 ? [index] : []
  }))
  assert.deepEqual(problems, [], 'Provider rows should be collapsed and fit the settings page')
  const account = rows.first()
  await account.press('Enter')
  assert.equal(await account.getAttribute('aria-expanded'), 'true')
  const models = settings.locator('[data-part=providers] .bt-provider-model-choice')
  await models.nth(1).waitFor()
  assert.equal(await models.count(), 2)
  assert.equal(await models.and(settings.locator('[aria-pressed=true]')).count(), 1)
  assert.ok(await models.evaluateAll(nodes => nodes.every(node => !node.disabled && node.scrollWidth <= node.clientWidth + 1)))
  await account.press('Enter')
  assert.equal(await account.getAttribute('aria-expanded'), 'false')
}

export async function checkCards(triggers, width) {
  await triggers.nth(2).waitFor()
  const layout = await triggers.evaluateAll(nodes => nodes.map(node => {
    const card = node.closest('[role=group][data-role]')
    const bounds = card.getBoundingClientRect()
    const button = node.getBoundingClientRect()
    const scroll = card.closest('.bt-settings-scroll').getBoundingClientRect()
    return {
      role: card.getAttribute('aria-label'), x: bounds.left, y: bounds.top,
      right: bounds.right, bottom: bounds.bottom,
      visible: button.top >= scroll.top - 1 && button.bottom <= Math.min(innerHeight, scroll.bottom) + 1,
      fits: !node.disabled && card.querySelector('.bt-mark')?.getBoundingClientRect().width > 0 && button.width > 0
        && button.left >= bounds.left - 1 && button.right <= bounds.right + 1
        && bounds.left >= scroll.left - 1 && bounds.right <= Math.min(innerWidth, scroll.right) + 1
        && card.scrollWidth <= card.clientWidth + 1,
    }
  }))
  assert.deepEqual(layout.map(card => card.role), ['Main', 'Router', 'Worker'])
  assert.ok(layout.every(card => card.fits), JSON.stringify(layout))
  const across = layout.every((card, index) => !index || Math.abs(card.y - layout[0].y) < 2 && card.x >= layout[index - 1].right - 1)
  const stacked = layout.every((card, index) => !index || card.y >= layout[index - 1].bottom - 1)
  assert.ok(across || width < 1440 && stacked, JSON.stringify(layout))
  if (width === 1440) assert.ok(layout.every(card => card.visible), JSON.stringify(layout))
  return across ? 'columns' : 'stacked'
}

export async function checkModelMenu(page, trigger, captureMenu) {
  await trigger.scrollIntoViewIfNeeded()
  const menu = await openChoiceMenu(trigger)
  const selected = menu.locator('[role=menuitemradio][aria-checked=true]')
  await selected.waitFor()
  assert.equal(await selected.count(), 1)
  assert.ok(await selected.evaluate(item => document.activeElement === item))
  const options = menu.locator('[role=menuitemradio]:enabled')
  assert.equal(await menu.locator('[role=menuitemradio]:enabled[data-value^="deepseek-account/"]').count(), 2)
  const role = await trigger.evaluate(node => node.closest('[role=group][data-role]').dataset.role)
  if (role !== 'main') assert.equal(await options.first().getAttribute('data-value'), 'main')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  assert.ok(await options.nth(1).evaluate(item => item === document.activeElement))
  await page.keyboard.press('ArrowUp')
  assert.ok(await options.first().evaluate(item => item === document.activeElement))
  await page.keyboard.press('End')
  assert.ok(await options.last().evaluate(item => item === document.activeElement))
  const result = await menu.evaluate(async element => {
    await Promise.allSettled(element.getAnimations().filter(animation => animation.effect.getTiming().iterations !== Infinity)
      .map(animation => animation.finished))
    const rect = element.getBoundingClientRect()
    const labels = Array.from(element.querySelectorAll('[role=menuitemradio]:enabled[data-value^="deepseek-account/"] .bt-choice-label'))
    const longest = labels.reduce((a, b) => a.textContent.length >= b.textContent.length ? a : b)
    longest.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    const label = longest.getBoundingClientRect()
    return {
      length: longest.textContent.length,
      wrapped: label.height > parseFloat(getComputedStyle(longest).lineHeight) * 1.5,
      fits: rect.left >= -1 && rect.top >= -1 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1
        && longest.closest('button').getAttribute('aria-label') === longest.textContent
        && longest.scrollWidth <= longest.clientWidth + 1 && longest.scrollHeight <= longest.clientHeight + 1
        && element.scrollWidth <= element.clientWidth + 1 && label.left >= rect.left - 1 && label.right <= rect.right + 1
        && label.top >= rect.top - 1 && label.bottom <= rect.bottom + 1,
    }
  })
  assert.ok(result.fits, JSON.stringify(result))
  if (captureMenu) await captureMenu()
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate(node => node === document.activeElement))
  await page.keyboard.press('Tab')
  assert.ok(await trigger.evaluate(node => document.activeElement !== node && node.closest('.bt-superagent-settings').contains(document.activeElement)))
  return result
}

export async function checkUxLayout(page, capture) {
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const settings = page.locator('.bt-superagent-settings')
  const open = (part, content) => openSettingsPart(code => page.evaluate(code), part, content)
  const appearance = settings.locator('.bt-appearance')
  const theme = appearance.locator('[data-choice=theme]')
  const language = appearance.locator('[data-choice=language]')
  const modeButton = mode => appearance.locator('[data-choice=' + mode + ']')
  await open('appearance', '[data-choice=language]')
  const originalTheme = await theme.getAttribute('data-value')
  const originalLanguage = await language.getAttribute('data-value')
  const originalMode = await appearance.locator(':is([data-choice=light],[data-choice=dark],[data-choice=system])[aria-pressed=true]').getAttribute('data-choice')
  const matrix = []
  for (const [palette, mode, width, locale, background] of samples) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 800 })
    assert.equal(await page.evaluate(() => innerWidth), width)
    await open('appearance', '[data-choice=language]')
    await selectChoice(language, locale)
    await selectChoice(theme, palette)
    await modeButton(mode).press('Enter')
    await page.waitForFunction(color => getComputedStyle(document.documentElement).getPropertyValue('--bt-main').trim() === color, background)
    const rolesLabel = settings.locator('button[data-group=roles] .bt-settings-label')
    await rolesLabel.filter({ hasText: locale === 'zh' ? /^角色$/u : /^Roles$/u }).waitFor()
    if (!matrix.length) {
      await open('appearance', '[data-choice=theme]')
      await showSectionStart(settings)
      await capture('appearance', page)
    }
    if (width === 1000) await checkGroups(settings, locale)
    const name = [width, locale, palette, mode].join('-')
    await open('providers', '.bt-provider-summary')
    await checkProviders(settings)
    await capture(name + '-providers', page)
    await open('roles', '.bt-choice-trigger')
    await showSectionStart(settings)
    const triggers = settings.locator('[data-part=roles]').getByRole('button', { name: /^(Main|Router|Worker) (model|模型)(?:[:：]|$)/u })
    const layout = await checkCards(triggers, width)
    await capture(name + '-roles', page)
    const role = (matrix.length + Number(mode === 'dark')) % 3
    const trigger = triggers.nth(role)
    const menu = await checkModelMenu(page, trigger, width === 1000 ? () => capture(name + '-menu', page) : null)
    matrix.push({ palette, mode, width, locale, layout, menuRole: ['Main', 'Router', 'Worker'][role],
      longestLabel: menu.length, wrapped: menu.wrapped })
  }
  assert.ok(matrix.some(sample => sample.wrapped), 'The account catalog should exercise a multi-line model name')
  await open('appearance', '[data-choice=theme]')
  await selectChoice(theme, originalTheme)
  await modeButton(originalMode).press('Enter')
  await selectChoice(language, originalLanguage)
  await settings.locator('.bt-settings-close').press('Enter')
  await settings.waitFor({ state: 'hidden' })
  await page.setViewportSize(viewport)
  await checkMainWhale(page, capture)
  return matrix
}
