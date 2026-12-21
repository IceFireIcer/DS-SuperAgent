import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { DESKTOP_ONLY_BUNDLES, HIDDEN_BUNDLES, ON_DEMAND_BUNDLES, OPTIONAL_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { mainModelTrigger, openChoiceMenu, openSettingsPart } from './packed-settings.mjs'
import { BUNDLES, desktopEntryUrl } from '../src/profile.mjs'

async function checkRoleDraft(page, ctx, instanceId) {
  const launcher = page.locator('[data-superagent-settings-trigger]:not([inert] *)')
  const settings = page.locator('.bt-superagent-settings')
  await launcher.press('Enter')
  await settings.locator('button[data-group=roles]').press('Enter')
  const main = settings.getByRole('textbox', { name: /^(Main instructions|Main 指令)$/u })
  const worker = settings.getByRole('textbox', { name: /^(Worker instructions|Worker 指令)$/u })
  const edited = 'Keep the local Main edit.'
  await main.fill(edited)
  await main.press('Escape')
  const confirmation = page.getByRole('alertdialog')
  const keep = confirmation.getByRole('button', { name: /^(Keep editing|继续编辑)$/u })
  const saveAndContinue = confirmation.getByRole('button', { name: /^(Save and continue|保存并继续)$/u })
  await keep.waitFor()
  assert.ok(await keep.evaluate(element => document.activeElement === element))
  await page.keyboard.press('Shift+Tab')
  assert.ok(await saveAndContinue.evaluate(element => document.activeElement === element))
  await page.keyboard.press('Tab')
  assert.ok(await keep.evaluate(element => document.activeElement === element))
  await page.keyboard.press('Escape')
  await confirmation.waitFor({ state: 'hidden' })
  assert.ok(await main.evaluate(element => document.activeElement === element))
  await settings.locator('.bt-set-search').press('Enter')
  const search = settings.getByRole('combobox', { name: /^(Search settings|搜索设置)$/u })
  await search.fill('backup')
  await settings.getByRole('option', { name: /^(Advanced and about › Status|高级与关于 › 状态)$/u, selected: true }).waitFor()
  await search.press('Enter')
  await keep.press('Enter')
  await confirmation.waitFor({ state: 'hidden' })
  assert.ok(await search.evaluate(element => document.activeElement === element))
  assert.equal(await main.inputValue(), edited)
  await search.press('Escape')

  const call = (endpoint, payload = {}) => ctx.superagentProduct.dispatch(endpoint, { instanceId, ...payload })
  const original = await call('settings', { limit: 1 })
  const externalInstructions = 'Check {{goal}} and obey {{constraints}}.'
  const external = await call('settings-save', { commandId: randomUUID(), expectedRevision: original.revision,
    roles: { ...original.roles, worker: { ...original.roles.worker, instructions: externalInstructions } } })
  const save = settings.getByRole('button', { name: /^(Save configuration|保存配置)$/u })
  await save.press('Enter')
  const rebase = settings.getByRole('button', { name: /^(Merge my edits|合并我的修改)$/u })
  await rebase.waitFor({ timeout: 8000 })
  assert.equal(await main.inputValue(), edited)
  assert.equal((await call('settings', { limit: 1 })).revision, external.revision)
  await rebase.press('Enter')
  await rebase.waitFor({ state: 'hidden' })
  assert.equal(await main.inputValue(), edited)
  assert.equal(await worker.inputValue(), externalInstructions)
  assert.ok(await mainModelTrigger(settings).evaluate(element => document.activeElement === element))
  assert.equal((await call('settings', { limit: 1 })).revision, external.revision)

  const write = page.waitForResponse(response => response.url().endsWith('/api/product') && response.request().method() === 'POST'
    && response.request().postDataJSON().endpoint === 'settings-save')
  await save.press('Enter')
  const receipt = await (await write).json()
  assert.equal(receipt.ok, true)
  await settings.getByText(/^(Configuration v\d+ is active for new turns\.|配置 v\d+ 已对新回合生效。)$/u).waitFor()
  const persisted = await call('settings', { limit: 1 })
  assert.equal(persisted.revision, receipt.value.revision)
  assert.deepEqual(persisted.roles, receipt.value.roles)
  assert.equal(persisted.roles.main.instructions, edited)
  assert.equal(persisted.roles.worker.instructions, externalInstructions)
  await settings.getByRole('button', { name: /^(Back to workbench|返回工作台)$/u }).press('Enter')
  await settings.waitFor({ state: 'hidden' })
}

export async function checkSettingsSearch(page, resize) {
  const settings = page.locator('.bt-superagent-settings')
  const launcher = page.locator('[data-superagent-settings-trigger]:not([inert] *)')
  const chooser = settings.getByRole('button', { name: /^(Choose a page|选择设置页面)$/u })
  const search = settings.getByRole('combobox', { name: /^(Search settings|搜索设置)$/u })
  const clear = settings.getByRole('button', { name: /^(Clear search|清除搜索)$/u })
  const status = settings.locator('section[data-part=status]:focus')
  const result = settings.getByRole('option', { name: /^(Advanced and about › Status|高级与关于 › 状态)$/u, selected: true })
  for (const [width, height, zoom] of [[1120, 760, 1], [1000, 760, 1], [1320, 860, 1.25],
    [1600, 1000, 1.5], [2100, 1400, 2]]) {
    await resize(width, height, zoom)
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-superagent-settings-trigger]')
      const leading = document.querySelector('[data-slot="shell.leading"] button')
      return button?.getClientRects().length && !button.closest('[inert]') && button.getBoundingClientRect().left >= 0
        || leading?.getClientRects().length && (!button || button.closest('[inert]'))
    })
    if (!await launcher.isVisible()) await page.locator('[data-slot="shell.leading"] button').first().click()
    await launcher.press('Enter')
    await settings.waitFor()
    assert.equal(await chooser.isVisible(), false)
    await settings.locator('.bt-set-search').press('Enter')
    assert.ok(await search.evaluate(element => document.activeElement === element))
    await search.fill('no-such-destination')
    await settings.getByText(/^(No matching settings|没有匹配的设置)$/u).waitFor()
    await clear.press('Enter')
    assert.equal(await search.inputValue(), '')
    await search.fill(zoom === 1 ? 'backup' : '备份')
    await result.waitFor()
    assert.equal(await search.getAttribute('aria-activedescendant'), await result.getAttribute('id'))
    await search.press('Tab')
    assert.ok(await clear.evaluate(element => document.activeElement === element))
    await page.keyboard.press('Shift+Tab')
    assert.ok(await search.evaluate(element => document.activeElement === element))
    await search.press('Enter')
    await status.waitFor()
    const layout = await settings.evaluate(dialog => {
      const bounds = dialog.getBoundingClientRect()
      const body = dialog.querySelector('.bt-settings-scroll')
      const close = dialog.querySelector('.bt-settings-close').getBoundingClientRect()
      return { width: innerWidth, height: innerHeight, dialogRight: bounds.right, dialogBottom: bounds.bottom,
        closeRight: close.right, contentWidth: body.clientWidth, contentScrollWidth: body.scrollWidth, contentHeight: body.clientHeight }
    })
    assert.ok(layout.width >= 1000 && layout.dialogRight <= layout.width + 1 && layout.dialogBottom <= layout.height + 1
      && layout.closeRight <= layout.width && layout.contentHeight > 0 && layout.contentScrollWidth <= layout.contentWidth + 1,
    `Settings fits ${layout.width}×${layout.height}: ${JSON.stringify(layout)}`)
    if (zoom > 1) {
      await openSettingsPart(expression => page.evaluate(expression), 'usage-overview')
      const chart = settings.locator('.bt-us-heat-scroll')
      await chart.waitFor()
      assert.ok(await chart.evaluate(area => {
        const body = area.closest('.bt-settings-scroll')
        const plot = area.querySelector('.bt-us-heat-plot')
        return plot.clientWidth > 0 && plot.clientWidth <= area.scrollWidth + 1
          && (area.scrollWidth <= area.clientWidth + 1 || getComputedStyle(area).overflowX === 'auto')
          && body.scrollLeft === 0 && body.scrollWidth <= body.clientWidth + 1
      }), 'the usage chart fits or scrolls inside its own region')
      await chart.press('End')
      assert.ok(await chart.evaluate(area => document.activeElement === area), 'the chart scroll region accepts keyboard focus')
    }
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'hidden' })
    await launcher.and(page.locator(':focus')).waitFor()
  }
}

async function checkAccountOnboarding(page, settings, composer) {
  const account = page.locator('[data-superagent-settings-trigger]')
  const menu = page.getByRole('menu', { name: /^(Account|账户|账号)$/u })
  const connectors = page.locator('.bt-product-footer').getByRole('button', { name: /^(Connectors|连接器)$/u })
  await account.press('Shift+F10', { timeout: 5000 }).catch(async () => {
    const available = await page.locator('aside, nav').evaluateAll(elements => elements.map(element => ({
      label: element.getAttribute('aria-label'),
      buttons: [...element.querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? button.textContent),
    })))
    throw new Error(`Account trigger did not mount. ${JSON.stringify(available)}`)
  })
  await menu.getByRole('menuitem').first().waitFor()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await settings.locator('[data-part="scheduled-tasks"] .bt-set-part-body').waitFor()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await account.evaluate(element => { if (document.activeElement !== element) throw new Error('Account focus was not restored.') })
  await connectors.click()
  await settings.locator('[data-group="connect"][aria-current="page"]').waitFor()
  await settings.locator('[data-part="connectors"] .bt-set-part-body').waitFor()
  await settings.locator('.bt-settings-back').click()
  await settings.waitFor({ state: 'hidden' })

  let keyWrites = 0
  let roleWrites = 0
  let selected = false
  let failRead = false
  const sampleKey = 'fixture-provider-value'
  const draft = 'Keep the draft across model setup.'
  const setupRoute = async route => {
    const { endpoint, payload } = route.request().postDataJSON()
    if (endpoint === 'provider-key') {
      assert.ok(payload.provider === 'deepseek-official' && payload.value === sampleKey)
      keyWrites++
      failRead = true
      return route.fulfill({ json: { ok: true, value: { provider: payload.provider, configured: true } } })
    }
    if (endpoint === 'settings-save') {
      roleWrites++
      const response = await route.fetch()
      selected = (await response.json()).ok
      if (selected) failRead = true
      return route.fulfill({ response })
    }
    if (endpoint !== 'settings') return route.continue()
    if (failRead) {
      failRead = false
      return route.fulfill({ json: { ok: false, error: { message: 'Synthetic catalog read failure' } } })
    }
    const response = await route.fetch()
    const body = await response.json()
    if (body.ok && !selected) {
      const provider = 'deepseek-official'
      body.value.roles.main.model = { provider, model: 'not-configured' }
      if (!keyWrites) body.value.providers = [{ id: provider, name: 'DeepSeek', key: { configured: false, writable: true }, models: [] }]
    }
    return route.fulfill({ response, json: body })
  }
  await page.route('**/api/product', setupRoute)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await page.reload()
    await page.getByRole('button', { name: /^(Set up a model|配置模型)$/u }).press('Enter')
    const keyAction = page.getByRole('button', { name: /^(Enter a DeepSeek API key|填入 DeepSeek API key)$/u })
    await keyAction.waitFor()
    const login = page.locator('.bt-superagent-model-dock').getByRole('button', { name: /^(Sign in to DeepSeek|登录 DeepSeek 账号)$/u })
    await login.waitFor({ timeout: 5000 })
    await login.press('Enter')
    const signInDialog = page.getByRole('dialog')
    await signInDialog.waitFor({ timeout: 5000 })
    await page.keyboard.press('Escape')
    await signInDialog.waitFor({ state: 'hidden' })
    assert.equal(await login.evaluate(element => document.activeElement === element), true)
    await composer.fill(draft)
    await keyAction.press('Enter')
    const keyField = page.locator('.bt-main-model-key input')
    assert.equal(await keyField.evaluate(element => getComputedStyle(element.form).animationName), 'none')
    await keyField.press('Escape')
    await keyField.waitFor({ state: 'hidden' })
    assert.equal(await keyAction.evaluate(element => document.activeElement === element), true)
    await keyAction.press('Enter')
    assert.equal(await keyField.getAttribute('type'), 'password')
    await keyField.fill(sampleKey)
    const masked = await keyField.screenshot({ animations: 'disabled', caret: 'hide' })
    await keyField.fill('x'.repeat(sampleKey.length))
    assert.ok(masked.equals(await keyField.screenshot({ animations: 'disabled', caret: 'hide' })), 'the screenshot masks the key value')
    await keyField.fill(sampleKey)
    await keyField.press('Enter')
    const dock = page.locator('.bt-superagent-model-dock')
    await dock.getByText(/Provider key saved\. Could not refresh|密钥已保存，但无法刷新/u).waitFor()
    await dock.getByRole('button', { name: /^(Retry|重试)$/u }).press('Enter')
    const choose = dock.getByRole('button', { name: /^(Choose a model|选择模型)$/u })
    await choose.waitFor({ timeout: 5000 }).catch(async () => {
      throw new Error(`Model selection was not offered after the catalog refresh: ${await dock.innerText({ timeout: 1000 })}`)
    })
    await choose.press('Enter')
    const picker = mainModelTrigger(settings)
    await picker.waitFor()
    assert.ok(await picker.evaluate(element => document.activeElement === element), 'the guide focuses the Main model control')
    const models = await openChoiceMenu(picker)
    await models.locator('[role="menuitemradio"][data-value="mock/main"]').click()
    await settings.getByRole('button', { name: /^(Save configuration|保存配置)$/u }).press('Enter')
    await settings.getByText(/Configuration saved\. Could not refresh|配置已保存，但无法刷新/u).waitFor()
    await settings.getByRole('button', { name: /^(Retry|重试)$/u }).press('Enter')
    await settings.waitFor({ state: 'hidden' })
    await dock.waitFor({ state: 'hidden' })
    assert.equal(keyWrites, 1)
    assert.equal(roleWrites, 1)
    assert.equal(await composer.inputValue(), draft)
    assert.equal(await composer.evaluate(element => document.activeElement === element), true)
    assert.ok(await page.evaluate(value => !JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]).includes(value), sampleKey))
  } finally {
    await page.unroute('**/api/product', setupRoute)
  }
  return { draft, sampleKey }
}

async function checkPluginCatalog(page, ctx, settings) {
  const list = () => ctx.typertGateway.invoke({ namespace: 'pluginManager', method: 'listBundles', args: {},
    peer: ctx.connection.browserPeer })
  const bundles = await list()
  const byName = new Map(bundles.map(bundle => [bundle.name, bundle]))
  for (const name of OPTIONAL_BUNDLES) {
    const bundle = byName.get(name)
    assert.ok(bundle?.official && bundle.optional && !bundle.removable, name)
    assert.equal(bundle.availability, 'installation', name)
    assert.equal(bundle.enabled, BUNDLES.includes(name), name)
  }
  for (const name of ON_DEMAND_BUNDLES) {
    const bundle = byName.get(name)
    assert.ok(bundle?.official && bundle.installTarget && !bundle.installed && !bundle.enabled, name)
    assert.equal(bundle.availability, 'missing', name)
  }
  const desktop = await page.evaluate(() => 'dshDesktop' in globalThis)
  const official = bundles.filter(bundle => bundle.official)
  const visible = official.filter(bundle => !HIDDEN_BUNDLES.has(bundle.name) && (desktop || !DESKTOP_ONLY_BUNDLES.has(bundle.name))
    && (bundle.listedByDefault !== false || bundle.enabled || bundle.installed || bundle.rows.some(row => row.entryId)))
  const expected = visible.map(bundle => bundle.name).sort()
  const main = page.locator('.bt-sidebar-roles [data-role-card="main"]')
  const launcher = page.locator('[data-superagent-settings-trigger]:not([inert] *)')
  const returnToMain = async () => {
    await main.click()
    await page.locator('.bt-native-main-input').waitFor()
  }
  const readCatalog = async () => {
    await page.getByText(/^(Experimental plugins|实验性插件|實驗性外掛)$/u).first().waitFor()
    await page.getByRole('button', { name: /^(More|更多)$/u }).click()
    const entries = page.locator('[data-plugin-group="more"] [data-plugin-package]')
    await entries.first().waitFor()
    return entries.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-plugin-package')).filter(Boolean).sort())
  }
  const openFromSettings = async currentSettings => {
    await currentSettings.locator('button[data-group=tools]').click()
    await currentSettings.locator('[data-target="built-in-plugins"]').press('Enter')
    await currentSettings.waitFor({ state: 'hidden' })
    return readCatalog()
  }
  const fromSettings = await openFromSettings(settings)
  assert.deepEqual(fromSettings, expected)
  await returnToMain()
  await launcher.press('Enter')
  const reopenedSettings = page.locator('.bt-superagent-settings')
  await reopenedSettings.waitFor()
  assert.deepEqual(await openFromSettings(reopenedSettings), fromSettings)
  await returnToMain()
  const moreTools = page.getByRole('button', { name: /^(More tools|更多工具)$/u })
  if (!await moreTools.isVisible()) {
    await page.getByRole('button', { name: /^(Open right sidebar|打开右侧边栏)$/u }).click()
  }
  await moreTools.waitFor()
  await moreTools.click()
  await page.getByRole('menuitem', { name: /^(Browse other plugins|浏览更多插件|瀏覽更多插件)$/u }).click()
  assert.deepEqual(await readCatalog(), fromSettings)
  await returnToMain()
  const selections = items => items.filter(item => item.official).map(({ name, enabled, installed }) => [name, enabled, installed])
  assert.deepEqual(selections(await list()), selections(bundles))
  console.log('Host official plugins visible through both Web entries:', fromSettings)
}

export async function checkProductUi(ctx) {
  const channel = process.env.PLAYWRIGHT_CHANNEL
  const browser = await chromium.launch(channel ? { channel } : {})
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const evidenceDirectory = process.env.SUPERAGENT_UI_EVIDENCE_DIR
    if (evidenceDirectory) await mkdir(evidenceDirectory, { recursive: true })
    const captureEvidence = file => evidenceDirectory
      ? page.screenshot({ path: join(evidenceDirectory, file), animations: 'disabled' }) : Promise.resolve()
    const errors = []
    const requests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      const text = message.text()
      if (message.type() === 'error' && /superagent|plugin|slot/iu.test(text)) errors.push(text)
    })
    page.on('request', request => requests.push(new URL(request.url()).pathname))
    const url = desktopEntryUrl(ctx)
    await page.goto(url).catch(() => { throw new Error('Could not load the isolated DSH profile in Chromium.') })
    const main = page.locator('.bt-native-main-input')
    const transcript = page.locator('[data-chat-flow]').first()
    if (evidenceDirectory) {
      await page.locator('.bt-workbench-nav').waitFor()
      await page.locator('.bt-pages [data-page="main"]').click()
    }
    await main.locator('.bt-main-composer textarea').waitFor({ timeout: 12000 }).catch(async () => {
      const diagnostic = JSON.stringify({ errors, requests: [...new Set(requests)],
        screen: (await page.locator('body').innerText()).slice(0, 800) }).replace(/([?&]token=)[^\s"]+/gu, '$1[redacted]')
      throw new Error(`Product Main did not mount in Chromium. ${diagnostic}`)
    })
    if (evidenceDirectory) {
      const pageButtons = page.locator('.bt-pages button[data-page]')
      const pagePosition = () => page.locator('.bt-pages').evaluate(nav =>
        [...nav.querySelectorAll('button[data-page="collaboration"],button[data-page="work"],.bt-workbench-more')]
          .map(button => {
            const rect = button.getBoundingClientRect()
            return [rect.x, rect.y, rect.width, rect.height]
          }))
      for (const width of [1000, 1120, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await page.locator('.bt-workbench-nav').waitFor()
        assert.deepEqual(await pageButtons.evaluateAll(buttons => buttons.map(button => button.dataset.page)),
          ['main', 'collaboration', 'work'])
        assert.equal(await page.locator('.bt-workbench-nav .bt-pages [aria-haspopup="menu"]').count(), 1)
        if (width === 1440) await captureEvidence('ux01-main-1440.png')
        await page.locator('.bt-pages [data-page="collaboration"]').click()
        await page.locator('.bt-pages [data-page="collaboration"][aria-current="page"]').waitFor()
        const collaborationPosition = await pagePosition()
        if (width === 1440) await captureEvidence('ux01-collaboration-1440.png')
        await page.locator('.bt-pages [data-page="work"]').click()
        await page.locator('.bt-pages [data-page="work"][aria-current="page"]').waitFor()
        assert.deepEqual(await pagePosition(), collaborationPosition)
        if (width === 1440) await captureEvidence('ux01-work-1440.png')
        const mainLink = page.locator('.bt-pages [data-page="main"]')
        if (await mainLink.isVisible()) await mainLink.click()
        else await page.locator('.bt-sidebar-roles [data-role-card="main"]').click()
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: /^(New conversation|新建对话)$/u }).click()
      await page.locator('.bt-main-blank[data-visible="true"]').waitFor()
      assert.equal(await page.locator('.bt-main-blank').count(), 1)
      await captureEvidence('ux04-main-empty-1440.png')
      await main.locator('.bt-main-composer textarea').fill('Hello from the browser check.')
      await main.locator('.bt-main-composer textarea').press('Enter')
      await page.locator('.bt-main-blank[data-visible="false"]').waitFor()
      await captureEvidence('ux04-main-first-message-1440.png')
      const stop = main.locator('[data-action="stop-main"]')
      await stop.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {})
      if (await stop.isVisible()) {
        await stop.click()
        await stop.waitFor({ state: 'hidden' })
      }
      console.log('Main navigation and blank-state evidence passed in Chromium.')
      return
    }
    await transcript.locator('.bt-native-turn-cards .bt-main-work').first().waitFor()
    await transcript.locator('[data-chat-flow-kind="tool-call"]').first().waitFor()
    const opened = await ctx.superagentProduct.dispatch('open')
    assert.equal(Boolean(ctx.agents.get(opened.mainSessionId)), false, 'Opening Main in the browser does not activate its Agent')
    assert.equal(await page.locator('.bt-main-composer textarea:visible').count(), 1)
    const executionTarget = main.getByRole('button', { name: /^(Execution location|执行位置|執行位置)[:：]/u })
    await executionTarget.press('ArrowDown')
    const executionTargetMenu = page.getByRole('menu', { name: /^(Execution location|执行位置|執行位置)$/u })
    await executionTargetMenu.waitFor()
    const [targetTriggerBox, targetMenuBox, viewportSize] = await Promise.all([
      executionTarget.boundingBox(), executionTargetMenu.boundingBox(), page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    ])
    assert.ok(targetTriggerBox && targetMenuBox && targetMenuBox.y < targetTriggerBox.y,
      'the Main execution target menu opens upward at the composer')
    assert.ok(targetMenuBox.x <= targetTriggerBox.x + targetTriggerBox.width && targetMenuBox.x + targetMenuBox.width >= targetTriggerBox.x,
      'the execution location menu stays anchored to its trigger when clamped at the window edge')
    assert.ok(targetMenuBox.y >= 0 && targetMenuBox.x >= 0
      && targetMenuBox.x + targetMenuBox.width <= viewportSize.width
      && targetMenuBox.y + targetMenuBox.height <= viewportSize.height,
    'the Main execution target menu stays inside the window')
    assert.equal(await executionTargetMenu.getByRole('menuitemradio', { checked: true }).count(), 1)
    await page.keyboard.press('Escape')
    await executionTargetMenu.waitFor({ state: 'hidden' })
    assert.ok(await executionTarget.evaluate(element => document.activeElement === element))
    await page.locator('.bt-sidebar-roles [data-role-card="main"]').waitFor()
    await page.locator('.bt-sidebar-roles [data-role-card="router"]').waitFor()
    assert.equal(await main.locator('.bt-work-members').count(), 0)
    const brief = transcript.locator('.bt-native-turn-cards .bt-delegation').first()
    assert.equal(await transcript.locator('.bt-delegation').count(), 1)
    assert.equal(await brief.locator('.bt-brief-item').count(), 2)
    const updates = brief.locator('.bt-brief-updates')
    await updates.locator('.bt-product-message').nth(3).waitFor({ state: 'attached' })
    const nativeUpdateReply = transcript.locator('[data-chat-flow-kind="assistant-step"]').filter({ hasText: 'Created profile-beta.txt.' })
    await nativeUpdateReply.waitFor({ state: 'attached' })
    await nativeUpdateReply.waitFor({ state: 'hidden' })
    await updates.locator(':scope > summary').press('Enter')
    assert.equal(await updates.locator('.bt-product-message:visible').count(), 4)
    await updates.getByText('Created profile-beta.txt.', { exact: true }).waitFor()
    await updates.locator('button[aria-pressed]').click()
    await nativeUpdateReply.waitFor({ state: 'visible' })
    await updates.locator(':scope > summary').press('Enter')
    await nativeUpdateReply.waitFor({ state: 'hidden' })
    const work = brief.locator('.bt-brief-item').first()
    await work.locator(':scope > summary').click()
    await work.getByRole('button', { name: /View original request|查看原始请求/u }).click()
    await work.locator('.bt-main-evidence pre').getByText('Create and verify two local notes independently.').waitFor()
    await work.getByRole('button', { name: /View tool facts|查看工具事实/u }).click()
    await page.locator('.bt-observation-event').first().waitFor()
    await page.locator('.bt-pages [data-page="main"]').click()
    await transcript.waitFor()
    const message = 'Hello from the browser check.'
    const composer = main.locator('.bt-main-composer textarea')
    await composer.fill(message)
    await composer.press('Enter')
    await transcript.getByText(message, { exact: true }).waitFor({ timeout: 12000 }).catch(async error => {
      const binding = await ctx.superagentProduct.dispatch('open')
      const history = await ctx.superagentProduct.dispatch('history', { instanceId: binding.instanceId, limit: 25 })
      const diagnostic = JSON.stringify({ status: history.messages.find(item => item.text === message)?.status,
        inputErrors: await main.locator('[role="alert"]').allTextContents(), errors, requests: [...new Set(requests)] })
        .replace(/([?&]token=)[^\s"]+/gu, '$1[redacted]')
      throw new Error(`Main input did not render. ${diagnostic}`, { cause: error })
    })
    await transcript.getByText('Main answered the browser check.', { exact: true }).waitFor()
    const reply = transcript.getByText('Main answered the browser check.', { exact: true })
    const turn = reply.locator('xpath=ancestor::*[@data-chat-flow-kind="assistant-step"]/preceding-sibling::*[@data-step-process][1]')
    if (await turn.count()) {
      const group = turn.locator('button[aria-expanded="false"]').first()
      if (await group.isVisible()) await group.click()
    }
    await transcript.locator('[data-variant="think"]').getByRole('button').last().click()
    await transcript.locator('.bt-think-text').getByText('Consider the browser fixture.', { exact: true }).waitFor()
    await page.reload()
    await transcript.getByText(message, { exact: true }).waitFor()
    const slowMessage = 'Wait for the browser to stop this reply.'
    await composer.fill(slowMessage)
    await composer.press('Enter')
    const stop = main.locator('[data-action="stop-main"]')
    await stop.click()
    await transcript.getByText(slowMessage, { exact: true }).waitFor()
    await stop.waitFor({ state: 'hidden' })
    const binding = await ctx.superagentProduct.dispatch('open')
    const history = await ctx.superagentProduct.dispatch('history', { instanceId: binding.instanceId, limit: 25 })
    assert.equal(history.messages.find(item => item.text === slowMessage)?.status, 'stopped')
    const original = history.messages.find(item => item.text === message)
    assert.ok(original)
    await page.route('**/api/product', async route => {
      if (route.request().postDataJSON().endpoint !== 'history') return route.continue()
      const response = await route.fetch()
      const body = await response.json()
      if (!body.ok) return route.fulfill({ response })
      body.value.sources.push({ id: 'fixture-handoff', sourceInstanceId: 'github:fixture', sourceEventId: 'fixture-event',
        mainMessageId: original.id, conditions: [], state: 'presented', text: 'Fixture source evidence', reference: 'fixture',
        objectId: 'fixture-issue', authorId: 'fixture-author' })
      body.value.preparations.push({ id: 'fixture-preparation', sourceInstanceId: 'github:fixture', eventId: 'fixture-event',
        ruleId: 'fixture-rule', summary: 'Fixture preparation evidence' })
      return route.fulfill({ response, json: body })
    })
    const anchored = transcript.locator('.bt-native-turn-cards').filter({ hasText: 'Fixture source evidence' })
    await anchored.getByText('Fixture preparation evidence').waitFor()
    assert.equal(await anchored.count(), 1)
    await page.unroute('**/api/product')
    assert.ok(requests.includes('/api/product'))
    assert.ok(requests.every(path => !path.endsWith('/api/bot')))
    await page.locator('[data-superagent-settings-trigger]').click()
    const settings = page.locator('.bt-superagent-settings')
    const openPart = (part, target) => openSettingsPart(expression => page.evaluate(expression), part, target)
    await openPart('appearance', '.bt-appearance [data-choice="theme"]')
    const theme = settings.locator('.bt-appearance [data-choice="theme"]')
    const palettes = [
      { theme: 'deepseek', light: '#fafbfd', dark: '#181b21' },
      { theme: 'mono', light: '#ffffff', dark: '#0f0f0f' },
      { theme: 'paper', light: '#faf9f5', dark: '#1f1e1b' },
      { theme: 'moonlight', light: '#f7f9fc', dark: '#0b1020' },
    ]
    for (const palette of palettes) {
      const choices = await openChoiceMenu(theme)
      await choices.getByRole('menuitemradio', { checked: true }).waitFor()
      await choices.locator(`[role="menuitemradio"][data-value="${palette.theme}"]`).press('Enter')
      await choices.waitFor({ state: 'hidden' })
      assert.equal(await theme.getAttribute('data-value'), palette.theme)
      assert.ok(await theme.evaluate(element => document.activeElement === element))
      for (const mode of ['light', 'dark']) {
        await settings.locator(`.bt-appearance button[data-choice="${mode}"]`).click()
        await page.waitForFunction(color => getComputedStyle(document.documentElement).getPropertyValue('--bt-main').trim() === color, palette[mode])
      }
    }
    const groups = settings.locator('.bt-settings-nav button[data-group]')
    assert.equal(await groups.count(), 11)
    await checkPluginCatalog(page, ctx, settings)
    await openPart('connectors')
    await settings.locator('[data-part="connectors"]').getByText('GitHub', { exact: true }).waitFor()
    await openPart('im')
    const platforms = await openChoiceMenu(settings.locator('[data-part="im"] .bt-choice-trigger'))
    await platforms.getByRole('menuitemradio', { name: 'Telegram' }).waitFor()
    await page.keyboard.press('Escape')
    await platforms.waitFor({ state: 'hidden' })
    await openPart('capabilities')
    await settings.getByRole('button', { name: /^(Save capability|保存能力)$/u }).waitFor()
    for (const group of await groups.all()) {
      await group.click()
      assert.equal(await group.getAttribute('aria-current'), 'page')
      await settings.locator('.bt-settings-scroll > :is(.bt-set-part, .bt-ov-page)').first().waitFor()
      for (const anchor of await settings.locator('.bt-settings-anchors .bt-anchor:not([data-target="built-in-plugins"])').all()) {
        await anchor.click()
        assert.equal(await anchor.getAttribute('aria-current'), 'location')
      }
    }
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'hidden' })
    const workTab = page.locator('.bt-pages [data-page=work]')
    await workTab.click()
    const board = page.locator('.bt-work-board')
    await board.getByRole('heading', { name: /profile-alpha\.txt/u }).waitFor()
    assert.equal(await page.locator('.bt-main-composer').count(), 0)
    assert.equal(await board.locator('.bt-work-group:not(:has(.bt-work-board-item))').count(), 0)
    const lastAction = board.locator('.bt-work-board-item').last().getByRole('button', { name: /^(Add note|添加备注)$/u })
    await lastAction.scrollIntoViewIfNeeded()
    await lastAction.click()
    await board.locator('textarea').last().fill('Check the last item.')
    await page.reload()
    await workTab.waitFor()
    if (await workTab.getAttribute('aria-current') !== 'page') await workTab.click()
    await board.getByRole('heading', { name: /profile-beta\.txt/u }).waitFor()
    await page.locator('.bt-pages [aria-haspopup=menu]').click()
    await page.locator('.bt-pages-menu').getByRole('menuitem', { name: /^(Activity|活动记录)$/u }).click()
    await page.locator('.bt-observation').waitFor()
    await page.locator('.bt-pages [data-page=main]').click()
    await transcript.waitFor()
    await composer.fill('Preserve this unsent Main draft.')
    await ctx.superagentProduct.dispatch('send', { instanceId: binding.instanceId, commandId: 'browser-question', text: 'Ask a browser fixture question.' })
    const question = main.locator('[data-main-question]').filter({ hasText: 'Which browser label?' })
    const answer = question.locator('textarea')
    await answer.waitFor()
    assert.ok(await composer.isEditable())
    assert.equal(await composer.inputValue(), 'Preserve this unsent Main draft.')
    await answer.fill('Blue')
    await question.locator('button[type="submit"]').click()
    await answer.waitFor({ state: 'detached' })
    assert.equal(await question.getAttribute('data-state'), 'answered')
    assert.equal(await composer.inputValue(), 'Preserve this unsent Main draft.')
    await composer.fill('Fail this browser fixture turn.')
    await composer.press('Enter')
    await transcript.locator('[data-chat-flow-kind="turn-error"] .bt-main-system-fact').first().waitFor()
    const onboarding = await checkAccountOnboarding(page, settings, composer)
    const accepted = page.waitForResponse(response => response.url().endsWith('/api/product') && response.request().method() === 'POST'
      && response.request().postDataJSON().endpoint === 'send' && response.request().postDataJSON().payload.text === onboarding.draft)
    await composer.press('Enter')
    const receipt = await (await accepted).json()
    assert.equal(receipt.ok, true)
    await transcript.getByText('Main received the draft after model setup.', { exact: true }).waitFor()
    const sameMain = await ctx.superagentProduct.dispatch('open')
    assert.equal(sameMain.mainSessionId, binding.mainSessionId)
    const afterSetup = await ctx.superagentProduct.dispatch('history', { instanceId: binding.instanceId, limit: 50 })
    assert.deepEqual(afterSetup.messages.filter(item => item.role === 'user' && item.text === onboarding.draft).map(item => item.id), [receipt.value.messageId])
    assert.equal(afterSetup.messages.find(item => item.id === `reply:${receipt.value.messageId}`)?.text, 'Main received the draft after model setup.')
    const status = await ctx.superagentProduct.dispatch('product-status', { instanceId: binding.instanceId })
    assert.ok(!JSON.stringify([status, errors]).includes(onboarding.sampleKey))
    const viewport = page.viewportSize()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await checkSettingsSearch(page, async (width, height, zoom) => {
      await page.setViewportSize({ width: Math.round(width / zoom), height: Math.round(height / zoom) })
    })
    if (viewport) await page.setViewportSize(viewport)
    await checkRoleDraft(page, ctx, binding.instanceId)
    assert.deepEqual(errors.filter(error => !error.startsWith(
      '[session-controller] control stream failed: RemoteError: typert gateway: session/control: active Service "sessionController" is unavailable')), [])
    console.log('Product UI passed in Chromium.')
  } finally {
    await browser.close()
  }
}
