import assert from 'node:assert/strict'
import { act } from 'react'

const clickButton = button => act(async () => { button.focus(); button.click() })

export async function openMenu(trigger, click = clickButton) {
  assert.ok(trigger?.matches('button[aria-haspopup="menu"]:not(:disabled)'), 'Expected an enabled menu trigger')
  if (trigger.getAttribute('aria-expanded') !== 'true') await click(trigger)
  const menu = trigger.ownerDocument.getElementById(trigger.getAttribute('aria-controls'))
  assert.ok(menu?.matches('[role="menu"]:not([inert])'), 'Expected the active menu for this trigger')
  return menu
}

export async function chooseMenu(trigger, value, click = clickButton) {
  const menu = await openMenu(trigger, click)
  const options = menu.querySelectorAll('[role="menuitemradio"], [role="menuitemcheckbox"]')
  const option = [...options].find(item => item.dataset.value === String(value))
  assert.ok(option?.matches(':enabled'), 'Expected an enabled choice in the active menu')
  await click(option)
}
