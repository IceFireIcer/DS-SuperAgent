import { setTimeout as sleep } from 'node:timers/promises'
import { settingsTarget } from '../../superagent/dsh/src/client/settings-navigation.js'
import { integrationBudget } from '../../superagent/test/integration-budget.mjs'

export function mainModelTrigger(page) {
  return page.getByRole('button', { name: /^(Main model|Main 模型)(?:[:：]|$)/u })
}

export async function showSettingsLauncher(page) {
  const launcher = page.locator('[data-superagent-settings-trigger]:not([inert] *):visible').first()
  const toggle = page.locator('button[data-sidebar-toggle]:visible:not([inert] *), [data-slot="shell.leading"] button:visible:not([inert] *)').first()
  const ready = async () => {
    const bounds = await launcher.boundingBox({ timeout: 1000 }).catch(() => null)
    return bounds && bounds.x >= 0 && bounds.width > 0
  }
  const deadline = Date.now() + integrationBudget(5000, 30_000)
  while (!await ready()) {
    if (Date.now() > deadline) throw new Error('The native sidebar did not reveal the settings launcher.')
    if (await toggle.isVisible()) await toggle.click({ timeout: integrationBudget(3000) })
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-superagent-settings-trigger]:not([inert] *)')
      return button?.getClientRects().length && button.getBoundingClientRect().left >= 0
    }, null, { timeout: 1500 }).catch(() => {})
  }
  return launcher
}

export async function openRoleInstructions(settings, role) {
  const card = settings.locator(`[data-part=roles] [role=group][data-role="${role}"]`)
  const label = role[0].toUpperCase() + role.slice(1)
  await card.locator('summary').filter({ hasText: /^(Instructions|指令)$/u }).press('Enter')
  const field = card.getByRole('textbox', { name: new RegExp(`^${label} (instructions|指令)$`, 'u') })
  await field.waitFor()
  return field
}

export async function openChoiceMenu(trigger) {
  await trigger.press('ArrowDown')
  const menu = trigger.page().getByRole('menu').and(trigger.page().locator('.bt-choice-menu'))
  await menu.waitFor()
  return menu
}

// Re-read the DOM after each click because the workspace mounts only the active section.
function navigate(groupId, partId, selector) {
  const workspace = document.querySelector('.bt-superagent-settings')
  if (!workspace) {
    const launcher = document.querySelector('[data-superagent-settings-trigger]:enabled')
    if (launcher?.getClientRects().length && !launcher.closest('[inert]')) {
      if (launcher.getBoundingClientRect().left >= 0) launcher.click()
    } else {
      const toggles = document.querySelectorAll('button[data-sidebar-toggle], [data-slot="shell.leading"] button')
      Array.from(toggles).find(button => button.getClientRects().length && !button.closest('[inert]'))?.click()
    }
    return false
  }
  const group = workspace.querySelector(`button.bt-settings-item[data-group="${groupId}"]`)
  if (group?.getAttribute('aria-current') !== 'page') {
    group?.click()
    return false
  }
  const anchor = workspace.querySelector(`.bt-anchor[data-target="${partId}"]`)
  if (anchor && anchor.getAttribute('aria-current') !== 'location') {
    anchor.click()
    return false
  }
  return Boolean(document.querySelector(selector)?.getClientRects().length)
}

export async function openSettingsPart(evaluate, partId, content = '') {
  const target = settingsTarget(partId)
  if (target?.section.id !== partId) throw new Error(`Unknown settings section: ${partId}`)
  const body = `.bt-superagent-settings section.bt-set-part[data-part="${partId}"] > .bt-set-part-body:not([hidden])`
  const selector = content ? `${body} ${content}` : body
  const args = [target.group.id, partId, selector].map(value => JSON.stringify(value))
  const expression = `(${navigate.toString()})(${args.join(', ')})`
  const deadline = Date.now() + integrationBudget(30_000)
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return selector
    await sleep(100)
  }
  throw new Error(`Settings did not show ${target.group.id}/${partId} (${selector}).`)
}
