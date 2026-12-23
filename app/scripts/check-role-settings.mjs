import assert from 'node:assert/strict'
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

async function matrix({ page, capture, log, efforts }) {
  assert.equal(SETTINGS_GROUPS.length, 11)
  assert.equal(SETTINGS_SECTIONS.length, 33)
  const layouts = new Set()
  let scrolled = 0
  for (const sample of samples) {
    const [width, language, theme, mode, color] = sample
    const name = 'roles-after-' + width
    log('Appearance', width, language, theme, mode, color)
    await appearance(page, sample)
    const baseline = sample === samples[0] || sample === samples[1]
    if (sample === samples[0]) await capture(name + '-workbench', page)
    await surfaces(page, color, log)
    await open(page, 'roles', '.bt-role-editor')
    if (baseline) await capture(name, page)
    layouts.add(await layout(page, width, log))
    await checkModelMenu(page, model(page, 'router'))
    if (baseline) await effortMenu(page, language, efforts, () => capture(name + '-effort', page))
    if (sample === samples[0]) {
      await openRoleInstructions(page.locator('.bt-superagent-settings'), 'worker')
      await capture(name + '-instructions', page)
    }
    assert.equal(await page.locator('.bt-settings-nav button[data-group]').count(), 11)
    for (const { id } of SETTINGS_SECTIONS) {
      try {
        await open(page, id)
        if (await surfaces(page, color, log)) {
          scrolled++
          await surfaces(page, color, log)
        }
      } catch (error) { log('Navigation failure', id); throw error }
    }
    log('Verified destinations', SETTINGS_SECTIONS.length, theme, mode, scrolled)
    await closeSettings(page)
  }
  assert.equal(layouts.size, 2)
  assert.ok(scrolled > 0)
}

export async function checkRoleSettings({ page, instanceId, saved, capture, product, log, desktop }) {
  const { provider, model } = saved.roles.main.model
  const { efforts } = await product(page, 'settings-efforts', { instanceId, provider, model })
  assert.deepEqual(efforts.map(item => item.id), ['off', 'low', 'high', 'max'])
  log('Role acceptance', release(), desktop, saved.revision)
  await matrix({ page, capture, log, efforts })
}
