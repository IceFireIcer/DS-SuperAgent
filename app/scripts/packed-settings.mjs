import { setTimeout as sleep } from 'node:timers/promises'
import { settingsTarget } from '../../superagent/dsh/src/client/settings-navigation.js'
import { integrationBudget } from '../../superagent/test/integration-budget.mjs'

// Runs in the packaged renderer. Re-read the DOM after each click so React can
// mount the next control, including the compact chooser and lazy sections.
function navigate(groupId, partId, selector) {
  const dialog = document.querySelector('.bt-superagent-settings[role="dialog"]')
  if (!dialog) {
    const launcher = document.querySelector('[data-superagent-settings-trigger]:enabled')
    if (launcher?.getClientRects().length && !launcher.closest('[inert]')) {
      if (launcher.getBoundingClientRect().left >= 0) launcher.click()
    } else document.querySelector('[data-slot="shell.leading"] button')?.click()
    return false
  }
  const group = dialog.querySelector(`button.bt-settings-item[data-group="${groupId}"]`)
  if (group?.getAttribute('aria-current') !== 'page') {
    const chooser = dialog.querySelector('button.bt-settings-chooser[aria-expanded="false"]')
    if (chooser) chooser.click()
    else group?.click()
    return false
  }
  const part = dialog.querySelector(`section.bt-set-part[data-part="${partId}"]`)
  const body = part?.querySelector('.bt-set-part-body')
  if (!body) return false
  if (body.hidden) {
    part.querySelector('button.bt-set-disclosure[aria-expanded="false"]')?.click()
    return false
  }
  const anchor = Array.from(dialog.querySelectorAll('.bt-anchor')).find(button => button.getAttribute('aria-controls') === body.id)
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
