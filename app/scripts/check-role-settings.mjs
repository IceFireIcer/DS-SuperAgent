import assert from 'node:assert/strict'
import { release } from 'node:os'
import { openChoiceMenu, openRoleInstructions, openSettingsPart } from './packed-settings.mjs'
import { selectChoice } from './check-ux28-layout.mjs'

export async function checkRoleSettings({ page, instanceId, saved, capture, product, log, desktop }) {
  const settings = page.locator('.bt-superagent-settings')
  const open = (part, selector) => openSettingsPart(code => page.evaluate(code), part, selector)
  const appearance = settings.locator('.bt-appearance')
  const diagnostics = []
  const track = request => {
    if (!request.url().endsWith('/api/product')) return
    const endpoint = request.postDataJSON()?.endpoint
    if (['preset-applications', 'capability-list', 'capability-resolve'].includes(endpoint)) diagnostics.push(endpoint)
  }
  const { provider, model } = saved.roles.main.model
  const { efforts } = await product(page, 'settings-efforts', { instanceId, provider, model })
  log('Role acceptance', release(), desktop, efforts.map(({ id, name, description }) => [id, name, description]))
  for (const [width, language, theme, mode] of [[1440, 'zh', 'deepseek', 'light'], [1000, 'en', 'paper', 'dark']]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 800 })
    await open('appearance', '[data-choice=language]')
    await selectChoice(appearance.locator('[data-choice=language]'), language)
    await selectChoice(appearance.locator('[data-choice=theme]'), theme)
    await appearance.locator('[data-choice=' + mode + ']').press('Enter')
    await settings.locator('.bt-settings-close').press('Enter')
    await settings.waitFor({ state: 'hidden' })
    const name = 'roles-before-' + width
    if (width === 1440) await capture(name + '-workbench', page)
    page.on('request', track)
    await open('roles', '.bt-role-editor')
    await capture(name, page)
    const surfaces = await page.evaluate(() => {
      const selectors = ['.bt-leftcol', 'div[class*="_sidebarCol"]', 'div[class*="_centerCol"]', '.bt-settings-nav',
        '.bt-settings-head', '.bt-settings-scroll', '.bt-superagent-settings']
      return Object.fromEntries(selectors.map(selector => {
        const element = document.querySelector(selector)
        return [selector, element ? getComputedStyle(element).backgroundColor : null]
      }))
    })
    assert.equal(await page.evaluate(() => innerWidth), width)
    page.off('request', track)
    log('Surfaces', width, language, theme, mode, surfaces, diagnostics.splice(0))
    if (width === 1440) {
      const main = settings.locator('.bt-role-editor[data-role=main]')
      if (efforts.length) {
        const menu = await openChoiceMenu(main.locator('.bt-choice-trigger').nth(1))
        await capture(name + '-effort', page)
        await page.keyboard.press('Escape')
        await menu.waitFor({ state: 'hidden' })
      }
      await openRoleInstructions(settings, 'worker')
      await capture(name + '-instructions', page)
    }
  }
}
