import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SETTINGS_SECTIONS } from '../../superagent/dsh/src/client/settings-navigation.js'
import { packedPage } from './check-packed-p0.mjs'
import { openRoleInstructions, showSettingsLauncher } from './packed-settings.mjs'

async function checkCapability(trigger, endpoint) {
  const response = trigger.page().waitForResponse(item => item.url().endsWith('/api/product')
    && item.request().method() === 'POST' && item.request().postDataJSON()?.endpoint === endpoint)
  await trigger.press('Enter')
  const receipt = await (await response).json()
  assert.equal(receipt.ok, true, endpoint + ' returned ' + (receipt.error?.code ?? 'no status'))
  return receipt.value
}

async function inspectRoleCapabilities(part, capture) {
  const control = name => part.locator('[data-settings-target=' + name + ']')
  const engines = await checkCapability(control('engine-claude-code'), 'worker-engine-status')
  assert.equal(engines.assessment.launches, 0)
  const external = []
  for (const engine of ['claude-code', 'codex']) {
    if (engine === 'codex') await control('engine-codex').press('Enter')
    const detail = part.locator('[data-engine-detail=' + engine + ']')
    await detail.waitFor()
    const row = engines.engines.find(item => item.engine === engine)
    const delegation = row.delegation.blockers.map(item => item.code)
    const worker = row.worker.blockers.map(item => item.code)
    assert.equal(row.delegation.status, 'blocked')
    assert.equal(row.worker.status, 'blocked')
    assert.ok(['TOOL_SCOPE_UNAVAILABLE', 'PATH_SCOPE_UNAVAILABLE', 'USAGE_UNAVAILABLE'].every(code => delegation.includes(code)))
    assert.ok(worker.includes('WORKER_RESUME_UNAVAILABLE'))
    assert.equal(await detail.locator('button').last().isDisabled(), true)
    external.push({ engine, version: row.version, registered: row.registered, delegation, worker })
    await capture(engine)
  }
  const code = await checkCapability(control('code-mode'), 'code-mode-status')
  assert.equal(code.assessment.launches, 0)
  const mode = part.locator('.bt-code-mode-status')
  await mode.waitFor()
  assert.equal(await mode.locator('tbody tr').count(), code.roles.length)
  assert.ok(code.roles.length >= 3 && code.roles.every(item => item.status === 'blocked'
    && item.blockers.some(reason => reason.code === 'CODE_MODE_TASK_ISOLATION_UNAVAILABLE')))
  await capture('code-mode')
  await control('code-mode').press('Enter')
  return { apiVersion: engines.apiVersion, external, runtime: code.runtime, roles: code.roles.map(({ role, status }) => ({ role, status })) }
}

async function checkGrid(container) {
  const grid = container.locator('.bt-us-heat-grid')
  await grid.waitFor()
  const cells = await grid.evaluate(node => Array.from(node.children, cell => {
    const { width, height } = cell.getBoundingClientRect()
    return width > 0 && Math.abs(width - height) < 1
  }))
  assert.equal(cells.length, 53 * 7)
  assert.ok(cells.every(Boolean), 'each UTC day occupies one square')
}

async function inspectSections(dialog, capture) {
  const groups = dialog.locator('.bt-settings-nav button[data-group]')
  await groups.last().waitFor()
  const sections = []
  let capabilities
  for (const group of await groups.all()) {
    await group.press('Enter')
    const groupId = await group.getAttribute('data-group')
    await group.and(dialog.page().locator('[aria-current=page]')).waitFor()
    const anchors = await dialog.locator('.bt-settings-anchors .bt-anchor').all()
    for (const anchor of anchors.length ? anchors : [null]) {
      if (anchor) await anchor.press('Enter')
      const part = dialog.locator('section.bt-set-part')
      if (anchor) await anchor.and(dialog.page().locator('[aria-current=location]')).waitFor()
      const target = await part.getAttribute('data-part')
      if (anchor) assert.equal(target, await anchor.getAttribute('data-target'))
      console.log('Installed settings', groupId, target)
      await part.locator('.bt-set-part-body').waitFor()
      if (target === 'built-in-plugins') {
        const entry = part.locator('[data-plugin-name]').first()
        await entry.press('Enter')
        await part.locator('[data-plugin-name][aria-pressed=true]').waitFor()
      }
      if (target === 'extensions') {
        const search = part.locator('[data-extension-search]')
        await search.fill('GitHub')
        await part.locator('[data-extension-id]').first().waitFor()
      }
      if (target === 'usage-overview') {
        await checkGrid(part)
        await part.locator('[data-settings-target=usage-grid]').press('ArrowLeft')
        await part.locator('.bt-us-heat-grid [data-selected]').waitFor()
      }
      if (target === 'about') await part.locator('[data-release-notes]').waitFor()
      if (target === 'roles') {
        for (const role of ['main', 'router', 'worker']) await part.locator('.bt-role-editor[data-role=' + role + ']').waitFor()
        capabilities = await inspectRoleCapabilities(part, capture)
      }
      if (target === 'providers') await part.locator('.bt-provider-settings').waitFor()
      if (target === 'auxiliary-models') await part.locator('.bt-auxiliary-model-settings').waitFor()
      await part.evaluate(async node => {
        await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {})))
        await document.fonts.ready
      })
      const layout = await part.evaluate(node => {
        const scroll = node.closest('.bt-settings-scroll')
        const controls = [...node.querySelectorAll('button,input,select,textarea,a,summary')].filter(item => item.getClientRects().length)
        return { width: scroll.clientWidth, scrollWidth: scroll.scrollWidth, controls: controls.length,
          disabled: controls.filter(item => item.disabled).length, alerts: node.querySelectorAll('[role=alert]').length,
          visible: Boolean(node.innerText.trim()), focusInDialog: Boolean(document.activeElement.closest('.bt-superagent-settings')) }
      })
      assert.ok(layout.width > 0 && layout.scrollWidth <= layout.width + 2, target + ' has horizontal overflow')
      assert.ok(layout.visible && layout.focusInDialog, target + ' needs content and a reachable keyboard target')
      await capture(target)
      sections.push({ group: groupId, target, ...layout })
    }
  }
  const hidden = SETTINGS_SECTIONS.filter(section => !sections.some(entry => entry.target === section.id))
    .map(({ id }) => ({ id, reason: 'not exposed by the installed Host to this profile' }))
  assert.equal(new Set(sections.map(section => section.target)).size, sections.length)
  assert.deepEqual(hidden, [], 'the installed owner must be able to reach the full settings catalogue')
  const trySearch = dialog.locator('[data-settings-target=release-search] button')
  await trySearch.press('Enter')
  await dialog.locator('.bt-set-palette .bt-set-search-input:focus').waitFor()
  await dialog.page().keyboard.press('Escape')
  await trySearch.and(dialog.page().locator(':focus')).waitFor()
  await dialog.locator('[data-settings-target=release-usage] button').press('Enter')
  await dialog.locator('[data-settings-target=usage-grid]:focus').waitFor()
  return { sections, hidden, capabilities }
}

async function checkDraftAndPreferences(page, dialog, capture, theme, devtools) {
  await dialog.locator('button[data-group=roles]').press('Enter')
  const drafts = []
  for (const role of ['main', 'router', 'worker']) {
    const field = await openRoleInstructions(dialog, role)
    const text = ('Preserve this unsaved ' + role + ' edit. ').repeat(14)
    await field.fill(text)
    drafts.push({ field, text })
  }
  const main = drafts[0].field
  await capture('role-drafts')
  const tour = dialog.locator('[data-part=roles] .bt-tour-start')
  await tour.press('Enter')
  await page.locator('.bt-product-tour[open] .bt-tour-ring:not([hidden])').waitFor()
  await page.keyboard.press('ArrowRight')
  await capture('model-tour')
  await page.keyboard.press('Escape')
  await tour.and(page.locator(':focus')).waitFor()
  await page.keyboard.press('Control+k')
  const palette = dialog.locator('.bt-set-palette')
  const input = palette.locator('.bt-set-search-input')
  await input.focus()
  await devtools.send('Input.imeSetComposition', { text: 'donghua', selectionStart: 7, selectionEnd: 7 })
  await input.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
  await devtools.send('Input.insertText', { text: '动画' })
  assert.equal(await input.inputValue(), '动画')
  await palette.locator('[data-choice=quiet]').press('Enter')
  await page.locator('body[data-bt-motion=quiet]').waitFor()
  await palette.locator('[data-display-action=undo]').click()
  await page.locator('body[data-bt-motion=normal]').waitFor()
  await input.fill('color mode')
  const next = theme === 'light' ? 'dark' : 'light'
  await palette.locator('[data-display-action=batch]').click()
  await palette.locator('[data-choice=' + next + ']').click()
  await input.fill('motion')
  await palette.locator('[data-choice=quiet]').click()
  assert.equal(await palette.locator('[data-preference]').count(), 2)
  assert.equal(await page.locator('body').getAttribute('data-bt-motion'), 'normal')
  await capture('batch')
  await palette.locator('[data-display-action=apply]').click()
  await page.locator('body[data-bt-motion=quiet]').waitFor()
  await palette.locator('[data-display-action=undo]:enabled').click()
  await page.locator('body[data-bt-motion=normal]').waitFor()
  await input.fill('color mode')
  await palette.locator('[data-choice=' + theme + '][aria-pressed=true]').waitFor()
  await palette.locator('[data-display-action=propose]').click()
  const proposal = palette.locator('.bt-appearance-proposal')
  await proposal.locator('textarea').fill('Use quiet motion and dark mode')
  await proposal.locator('.bt-appearance-proposal-consent input').check()
  await proposal.locator('button.bt-send').click()
  await capture('proposal-consent')
  const request = page.waitForResponse(response => response.url().endsWith('/api/product') && response.request().method() === 'POST'
    && response.request().postDataJSON()?.endpoint === 'appearance-propose')
  await proposal.locator('button.bt-send').click()
  const receipt = await (await request).json()
  assert.equal(receipt.ok, true, 'proposal request ' + (receipt.error?.code ?? 'missing receipt'))
  await palette.locator('[data-preference=motion]').waitFor()
  assert.equal(await page.locator('body').getAttribute('data-bt-motion'), 'normal')
  await capture('proposal-review')
  await palette.locator('[data-display-action=apply]').click()
  await page.locator('body[data-bt-motion=quiet]').waitFor()
  await palette.locator('[data-display-action=undo]:enabled').click()
  await page.locator('body[data-bt-motion=normal]').waitFor()
  await input.and(page.locator(':focus')).waitFor()
  await page.keyboard.press('Escape')
  await palette.waitFor({ state: 'hidden' })
  for (const { field, text } of drafts) assert.equal(await field.inputValue(), text)
  await main.press('Escape')
  const confirm = dialog.locator('[role=alertdialog]')
  await confirm.waitFor()
  await page.keyboard.press('Escape')
  for (const { field, text } of drafts) assert.equal(await field.inputValue(), text)
  await dialog.locator('.bt-settings-close').click()
  await confirm.locator('.bt-danger').click()
  await dialog.waitFor({ state: 'hidden' })
}

async function checkWork(page, openSettings, capture) {
  await page.locator('.bt-pages [data-page=work]').press('Enter')
  await page.locator('.bt-board-modes button').first().waitFor()
  const modes = await page.locator('.bt-board-modes button').all()
  assert.equal(modes.length, 4)
  for (const mode of modes) {
    await mode.press('Enter')
    await mode.and(page.locator('[aria-pressed=true]')).waitFor()
    await capture('board-' + modes.indexOf(mode))
  }
  await modes[0].click()
  const cards = page.locator('.bt-work-board-item [data-open-work]')
  await cards.nth(1).waitFor()
  const ids = await cards.evaluateAll(items => [...new Set(items.map(item => item.dataset.openWork))].slice(0, 2))
  assert.equal(ids.length, 2)
  for (const id of ids) {
    await page.locator('.bt-work-board-item [data-open-work="' + id + '"]').first().press('Enter')
    await page.locator('[data-work-detail="' + id + '"]').waitFor()
  }
  const tabs = page.locator('.bt-detail-tabs [role=tab]')
  assert.ok(await tabs.count() >= 2)
  await tabs.last().press('Shift+Home')
  await tabs.first().and(page.locator('[aria-selected=true]')).waitFor()
  await page.keyboard.press('Shift+End')
  await tabs.last().and(page.locator('[aria-selected=true]')).waitFor()
  await capture('two-works')
  const checkReturn = await openSettings()
  await page.keyboard.press('Escape')
  await checkReturn()
  await page.locator('[data-work-detail="' + ids[1] + '"]').waitFor()
  await tabs.last().press('Escape')
  await page.locator('[data-work-detail]').waitFor({ state: 'hidden' })
}

export async function checkPackedWorkbench(port, windowState, directory) {
  const { browser, context, page } = await packedPage(port)
  try {
    const devtools = await context.newCDPSession(page)
    const native = await windowState('({ minimum: win.getMinimumSize(), version: process.versions.electron, title: win.getTitle() })')
    assert.equal(native.minimum[0], 1000)
    assert.ok(native.title)
    const dialog = page.locator('.bt-superagent-settings')
    const openSettings = async () => {
      const trigger = await showSettingsLauncher(page)
      const drawer = await trigger.evaluate(button => Boolean(button.closest('[role=dialog]')))
      await trigger.press('Enter')
      await dialog.waitFor()
      return async () => {
        await dialog.waitFor({ state: 'hidden' })
        await trigger.and(page.locator(':focus')).waitFor()
        if (drawer) await trigger.press('Escape')
      }
    }
    for (const [width, height, theme] of [[1440, 900, 'light'], [1000, 800, 'dark']]) {
      const output = join(directory, String(width))
      await mkdir(output, { recursive: true })
      const capture = async name => {
        await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled',
          mask: [page.locator('input[type=password],input[autocomplete=one-time-code],[data-private],.bt-settings-qr,.bt-account-id,.bt-sidebar-directory')],
        })
      }
      try {
        await devtools.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
        await page.emulateMedia({ reducedMotion: width === 1000 ? 'reduce' : 'no-preference', colorScheme: theme })
        await page.locator('.bt-pages [data-page=main]').press('Enter')
        const composer = page.locator('#main-message')
        const draft = 'Retain the unsent Main draft at ' + width
        await composer.fill(draft)
        const checkFirstClose = await openSettings()
        await dialog.locator('.bt-settings-close').press('Enter')
        await checkFirstClose()
        const checkReturn = await openSettings()
        await dialog.locator('.bt-set-search').press('Enter')
        const input = dialog.locator('.bt-set-search-input')
        await input.fill('color mode')
        await dialog.locator('.bt-set-quick [data-choice=' + theme + ']').click()
        await dialog.locator('.bt-set-quick [data-choice=' + theme + '][aria-pressed=true]').waitFor()
        await input.fill('motion')
        await dialog.locator('.bt-set-quick [data-choice=normal]').click()
        await page.keyboard.press('Escape')
        const catalogue = await inspectSections(dialog, capture)
        await writeFile(join(output, 'catalogue.json'), JSON.stringify({ revision: process.env.GITHUB_SHA,
          width, height, theme, electron: native.version, platform: process.platform, ...catalogue }, null, 2))
        await checkDraftAndPreferences(page, dialog, capture, theme, devtools)
        await checkReturn()
        assert.equal(await composer.inputValue(), draft)
        const devices = page.getByRole('button', { name: /^(Check voice devices|检查语音设备|檢查語音裝置)$/u })
        await devices.click()
        const voice = await checkCapability(page.locator('.bt-voice-readiness button').first(), 'voice-capabilities')
        assert.equal(voice.assessment.calls, 0)
        assert.equal(voice.ready, false)
        const blockers = voice.blockers.map(item => item.code)
        assert.ok(blockers.includes('DUPLEX_CONTRACT_MISSING') && blockers.includes('CALL_METERING_MISSING'))
        await page.locator('.bt-voice-readiness [role=status]').waitFor()
        await capture('voice-devices')
        await page.keyboard.press('Escape')
        await composer.fill('')
        await page.locator('.bt-pages [data-page=health]').press('Enter')
        await checkGrid(page.locator('.bt-dashboard-usage'))
        await capture('dashboard')
        const health = page.locator('[data-health-card=models]')
        await health.press('Enter')
        await dialog.waitFor()
        await page.keyboard.press('Escape')
        await health.and(page.locator(':focus')).waitFor()
        await checkWork(page, openSettings, capture)
        await writeFile(join(output, 'result.json'), JSON.stringify({ width, height, theme, passed: true,
          voice: { versions: voice.versions, contract: voice.contract, blockers, calls: voice.assessment.calls } }))
      } catch (error) {
        await capture('failure').catch(() => {})
        throw error
      }
    }
    await devtools.send('Emulation.clearDeviceMetricsOverride')
  } finally {
    await browser.close()
  }
}
