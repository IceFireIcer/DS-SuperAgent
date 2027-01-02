import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { DESKTOP_ONLY_BUNDLES, HIDDEN_BUNDLES, ON_DEMAND_BUNDLES, OPTIONAL_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { mainModelTrigger, openChoiceMenu, openRoleInstructions, openSettingsPart } from './packed-settings.mjs'
import { BUNDLES, desktopEntryUrl } from '../src/profile.mjs'

async function checkRoleDraft(page, ctx, instanceId) {
  const launcher = page.locator('[data-superagent-settings-trigger]:not([inert] *)')
  const settings = page.locator('.bt-superagent-settings')
  await launcher.press('Enter')
  await settings.locator('button[data-group=roles]').press('Enter')
  const roles = settings.locator('[data-part=roles]')
  await mainModelTrigger(roles).waitFor()
  assert.deepEqual(await roles.locator('[role=group][data-role]').evaluateAll(cards => cards.map(card => card.dataset.role)),
    ['main', 'router', 'worker'])
  assert.equal(await roles.getByRole('textbox').count(), 0)
  assert.equal(await roles.getByRole('table').count(), 0)
  const main = await openRoleInstructions(settings, 'main')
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
  await page.keyboard.press('ControlOrMeta+k')
  const search = settings.getByRole('combobox', { name: /^(Search settings|搜索设置)$/u })
  await search.and(page.locator(':focus')).waitFor()
  await search.fill('backup')
  await settings.getByRole('option', { name: /^(Advanced and about › Status|高级与关于 › 状态)$/u, selected: true }).waitFor()
  await search.press('Enter')
  await keep.press('Enter')
  await confirmation.waitFor({ state: 'hidden' })
  assert.ok(await search.evaluate(element => document.activeElement === element))
  await page.keyboard.press('Escape')
  await settings.locator('.bt-set-palette').waitFor({ state: 'hidden' })
  assert.equal(await search.getAttribute('aria-expanded'), 'false')
  assert.equal(await search.inputValue(), '')
  await main.and(page.locator(':focus')).waitFor()
  assert.equal(await main.inputValue(), edited)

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
  await mainModelTrigger(roles).and(page.locator(':focus')).waitFor()
  const worker = await openRoleInstructions(settings, 'worker')
  assert.equal(await worker.inputValue(), externalInstructions)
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
  await launcher.and(page.locator(':focus')).waitFor()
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
  const shortcuts = menu.getByRole('menuitem')
  const tasks = menu.getByRole('menuitem', { name: /^(Automation tasks|自动化任务)$/u }).and(page.locator(':focus'))
  await shortcuts.first().and(page.locator(':focus')).waitFor()
  await page.keyboard.press('Home')
  const count = await shortcuts.count()
  for (let index = 0; index < count; index++) {
    if (await tasks.isVisible()) break
    await page.keyboard.press('ArrowDown')
  }
  assert.ok(await tasks.isVisible(), 'Arrow keys reach the Automation tasks shortcut')
  await page.keyboard.press('Enter')
  await settings.locator('[data-group="work"][aria-current="page"]:focus').waitFor()
  await settings.locator('[data-target="scheduled-tasks"][aria-current="location"]').waitFor()
  await settings.locator('[data-part="scheduled-tasks"] .bt-set-part-body').waitFor()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await account.and(page.locator(':focus')).waitFor()
  await connectors.click()
  await settings.locator('[data-group="connect"][aria-current="page"]').waitFor()
  await settings.locator('[data-part="connectors"] .bt-set-part-body').waitFor()
  await settings.locator('.bt-settings-back').click()
  await settings.waitFor({ state: 'hidden' })
  await connectors.and(page.locator(':focus')).waitFor()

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
    const models = page.getByRole('menu').and(page.locator('.bt-choice-menu'))
    await models.locator('[role="menuitemradio"][data-value="mock/main"]').click()
    await dock.getByText(/Configuration saved\. Could not refresh|配置已保存，但无法刷新/u).waitFor()
    await dock.getByRole('button', { name: /^(Retry|重试)$/u }).press('Enter')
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
    const inventory = await ctx.typertGateway.invoke({ namespace: 'pluginInventory', method: 'list', args: {},
      peer: ctx.connection.browserPeer })
    const builtIn = entry => entry.moduleName === 'ds-superagent' || /^@deepseek-ai\/[\w.-]+$/u.test(entry.moduleName)
    const hostEntries = inventory.entries.filter(entry => entry.entryId && builtIn(entry))
    assert.ok(hostEntries.length > 0, 'The Host must report its built-in plugins')
    const pane = currentSettings.locator('[data-part="built-in-plugins"]')
    const rows = pane.locator('[data-plugin-name]')
    await rows.first().waitFor()
    const actual = await rows.evaluateAll(nodes => nodes.map(({ dataset }) =>
      [dataset.pluginScope, dataset.pluginId, dataset.pluginName, dataset.pluginEnabled]))
    const presetEntries = (inventory.agentPresets ?? []).flatMap(preset => preset.rows.filter(builtIn).map(entry => {
      const scope = (entry.scope ?? 'Agent preset · ' + preset.id).replace(/ [(]conditional[)]$/u, '')
      return [scope, preset.id + '/' + (entry.entryId ?? entry.moduleName), entry.moduleName, String(entry.enabled)]
    }))
    const expectedRows = [...hostEntries.map(entry => [(entry.scope ?? 'Host').replace(/ [(]conditional[)]$/u, ''),
      entry.entryId, entry.moduleName, String(entry.enabled)]), ...presetEntries]
    assert.deepEqual(actual, [...new Map(expectedRows.map(row => [JSON.stringify(row.slice(0, 2)), row])).values()])
    const search = pane.locator('[data-plugin-search]')
    await search.fill(hostEntries[0].moduleName)
    await rows.first().press('Enter')
    await pane.locator('[data-plugin-name][aria-pressed="true"]').waitFor()
    assert.ok(await currentSettings.isVisible())
    await pane.locator('[data-plugin-manager]').press('Enter')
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

async function checkWindowsTerminals(page, workspace, captureEvidence) {
  const open = page.getByRole('button', { name: /^(Open right sidebar|打开右侧边栏)$/u })
  const collapse = page.getByRole('button', { name: /^(Collapse right sidebar|Close right sidebar|收起右侧边栏)$/u })
  const tabs = page.getByText('cmd.exe', { exact: true })
  const input = page.locator('.xterm-helper-textarea:visible')
  const processes = new Map()
  const probe = async (name, first = false) => {
    await input.waitFor()
    // The previous tab's terminal can still be visible while the native dock swaps sessions.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await input.focus()
    await input.and(page.locator(':focus')).waitFor()
    const file = 'terminal-' + randomUUID() + '.json'
    if (first) {
      await page.keyboard.type('set UX_SLOT=' + name)
      await page.keyboard.press('Enter')
    }
    const command = `node -e "require('fs').writeFileSync('${file}', JSON.stringify([process.ppid,process.env.UX_SLOT]))"`
    await input.pressSequentially(command)
    await input.press('Enter')
    // A relative write to the authorized fixture directory also checks each retained shell's cwd.
    const target = join(workspace, file)
    let result
    for (let attempt = 0; attempt < 80; attempt++) {
      result = await readFile(target, 'utf8').catch(() => null)
      if (result) break
      await page.waitForTimeout(100)
    }
    assert.ok(result, 'The ' + name + ' terminal should accept input in the authorized workspace')
    const [pid, value] = JSON.parse(result)
    assert.equal(value, name)
    assert.ok(Number.isSafeInteger(pid) && pid > 0)
    if (first) processes.set(name, pid)
    else assert.equal(pid, processes.get(name))
  }
  await open.click()
  await page.getByRole('button', { name: /^(新建终端|New terminal)/u }).first().click()
  await tabs.first().waitFor()
  await probe('first', true)
  await page.keyboard.press('Control+Backquote')
  await tabs.nth(1).waitFor()
  await probe('second', true)
  assert.notEqual(processes.get('first'), processes.get('second'))
  await collapse.click()
  console.log('Two Windows terminals accepted independent input before the first message.')
  return async () => {
    const toggle = page.locator('[data-sidebar-conversations-toggle]')
    await toggle.click()
    const selected = await page.locator('.bt-conversation-row[aria-current=page]').getAttribute('data-nav-key')
    await captureEvidence('ux03-drawer-1440.png')
    await page.locator('.bt-conversation-row:not([aria-current])').first().click()
    await page.locator('.bt-conversation-row[aria-current=page]:not([data-nav-key="' + selected + '"])').waitFor()
    await page.locator('.bt-native-main-input textarea').waitFor()
    await page.locator('.bt-conversation-row[data-nav-key="' + selected + '"]').click()
    await page.getByText('Hello from the browser check.', { exact: true }).first().waitFor()
    await toggle.click()
    await open.click()
    await tabs.first().click()
    await probe('first')
    await tabs.nth(1).click()
    await probe('second')
    const closeTabs = page.locator('[data-dockkit-tab-close]')
    await closeTabs.first().press('Enter')
    await tabs.nth(1).waitFor({ state: 'hidden' })
    await probe('second')
    await closeTabs.first().press('Enter')
    await tabs.first().waitFor({ state: 'hidden' })
    if (await collapse.isVisible()) await collapse.click()
    console.log('Windows terminal PIDs, variables, working directories and independent close verified after switching Main.')
  }
}

// The pre-login check and the post-delegation layout matrix can share a Page and evidence names.
const whaleEvidence = new WeakSet()

export async function checkMainWhale(page, capture) {
  if (whaleEvidence.has(page)) return
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  if (viewport.width !== 1440 || viewport.height !== 900) await page.setViewportSize({ width: 1440, height: 900 })
  const create = page.locator('.bt-sidebar-new')
  const settings = page.locator('.bt-superagent-settings')
  const header = page.locator('.bt-pages [data-page=main]')
  const blank = page.locator('.bt-main-blank')
  const empty = page.locator('[data-workbench-ready=empty-conversations] button:enabled')
  const composer = page.locator('#main-message:enabled')
  await empty.or(composer).first().waitFor()
  if (await empty.isVisible()) await empty.click()
  await composer.waitFor()
  const prefix = await page.locator('.bt-native-main-input #main-message').isVisible() ? '.bt-native-main-input ' : ''
  const input = page.locator(prefix + '#main-message')
  const mark = blank.locator('svg').first()
  const drawer = page.locator('[data-sidebar-conversations-toggle]')
  const selected = page.locator('.bt-conversation-row[aria-current=page]')
  const currentMain = () => selected.getAttribute('data-nav-key')
  const originalMain = await currentMain()
  assert.ok(originalMain)
  const wasReduced = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const layout = async () => [await header.boundingBox(), await input.boundingBox()]
  const appearance = () => openSettingsPart(code => page.evaluate(code), 'appearance', '.bt-appearance')
  const closeSettings = async () => {
    await settings.locator('.bt-settings-close').press('Enter')
    await settings.waitFor({ state: 'hidden' })
    await input.waitFor()
  }
  const start = async () => {
    const previous = await currentMain()
    await create.click()
    await mark.waitFor()
    await input.and(page.locator(':focus')).waitFor()
    assert.notEqual(await currentMain(), previous)
    assert.equal(await blank.count(), 1)
    assert.notEqual(await blank.getAttribute('aria-hidden'), 'true')
    assert.match(await blank.innerText(), /Good (morning|afternoon|evening)|上午好|下午好|晚上好/iu)
    assert.equal(await blank.locator('input, textarea, button, a, [tabindex]').count(), 0)
    assert.equal(await composer.count(), 1)
  }
  const assertStatic = async () => {
    await mark.waitFor()
    const result = await blank.evaluate(element => {
      const logo = element.querySelector('svg').getBoundingClientRect()
      const top = document.querySelector('.bt-workbench-nav').getBoundingClientRect().bottom
      const bottom = document.querySelector('.bt-main-composer').getBoundingClientRect().top
      return { moving: element.getAnimations({ subtree: true }).some(a => a.playState === 'running'),
        fits: logo.width > 0 && logo.height > 0 && logo.top >= top && logo.bottom <= bottom && logo.left >= 0 && logo.right <= innerWidth }
    })
    assert.deepEqual(result, { moving: false, fits: true })
  }
  const observeEntrance = () => page.evaluate(() => {
    const record = event => {
      if (!event.target.matches('.bt-main-blank[data-entering] .bt-main-blank-mark') || event.animationName !== 'bt-main-welcome-in') return
      const animation = event.target.getAnimations().find(item => item.animationName === event.animationName)
      if (!animation) return
      const { duration } = animation.effect.getTiming()
      if (duration < 400 || duration > 600) return
      document.removeEventListener('animationstart', record, true)
      window.welcomeEntrance = animation
    }
    delete window.welcomeEntrance
    document.addEventListener('animationstart', record, true)
  })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // A fresh, signed-out profile already has a blank Main. A draft prevents reuse of that Main.
  const originalWelcome = await blank.isVisible()
  const seed = 'Hold the original Main for the welcome check'
  const seeded = await input.inputValue() === ''
  if (seeded) await input.fill(seed)
  await blank.waitFor({ state: 'detached' })
  await appearance()
  const originalMode = await settings.locator('.bt-appearance :is([data-choice=light],[data-choice=dark],[data-choice=system])[aria-pressed=true]').getAttribute('data-choice')
  const quiet = settings.locator('.bt-appearance [data-choice=quiet]')
  const wasQuiet = await quiet.getAttribute('aria-pressed') === 'true'
  if (wasQuiet) await settings.locator('.bt-appearance [data-choice=normal]').click()
  for (const mode of ['light', 'dark']) {
    await settings.locator('.bt-appearance [data-choice=' + mode + ']').click()
    await page.waitForFunction(dark => document.body.hasAttribute('data-ds-dark-theme') === dark, mode === 'dark')
    await closeSettings()
    await observeEntrance()
    await start()
    const reference = await layout()
    await page.waitForFunction(() => Boolean(window.welcomeEntrance))
    const frames = await page.evaluate(async () => {
      const animation = window.welcomeEntrance
      delete window.welcomeEntrance
      await animation.finished
      return animation.effect.getKeyframes().map(frame => ({
        opacity: Number(frame.opacity), y: parseFloat(frame.translate.split(' ')[1] ?? '0'),
      }))
    })
    assert.deepEqual([frames[0], frames.at(-1)], [{ opacity: 0, y: 8 }, { opacity: 1, y: 0 }])
    await assertStatic()
    assert.deepEqual(await layout(), reference)
    await capture('ux26-' + mode + '-welcome', page)
    const current = await currentMain()
    await create.click()
    await input.and(page.locator(':focus')).waitFor()
    assert.equal(await currentMain(), current)
    await assertStatic()
    await capture('ux26-' + mode + '-reused', page)
    await appearance()
    await closeSettings()
    assert.equal(await currentMain(), current)
    await assertStatic()
    await input.fill('Retained welcome check draft')
    await blank.waitFor({ state: 'hidden' })
    await appearance()
  }
  await settings.locator('.bt-appearance [data-choice=' + originalMode + ']').click()
  await closeSettings()
  await start()
  await input.fill('Compose during the welcome')
  await blank.waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), 'Compose during the welcome')
  await input.fill('')
  await assertStatic()
  await input.fill('Hold this conversation')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const previous = await currentMain()
  await create.click()
  await input.and(page.locator(':focus')).waitFor()
  assert.notEqual(await currentMain(), previous)
  assert.equal(await input.inputValue(), '')
  await assertStatic()
  await page.emulateMedia({ reducedMotion: wasReduced ? 'reduce' : 'no-preference' })
  if (wasQuiet) {
    await appearance()
    await quiet.click()
    await closeSettings()
  }
  const collapsed = await drawer.getAttribute('aria-expanded') === 'false'
  if (collapsed) await drawer.click()
  await page.locator('.bt-conversation-row[data-nav-key="' + originalMain + '"]').click()
  await input.and(page.locator(':focus')).waitFor()
  assert.equal(await currentMain(), originalMain)
  if (seeded) {
    assert.equal(await input.inputValue(), seed)
    await input.fill('')
  }
  if (collapsed) await drawer.click()
  if (originalWelcome) await assertStatic()
  else await blank.waitFor({ state: 'hidden' })
  if (viewport.width !== 1440 || viewport.height !== 900) await page.setViewportSize(viewport)
  whaleEvidence.add(page)
  console.log('Main welcome entered once, yielded to drafts and stayed still on reuse in both color modes.')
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
    const navigation = page.locator('.bt-pages')
    const island = navigation.locator('.bt-island')
    const entry = id => island.locator('[data-page="' + id + '"]')
    const focusEntry = async id => {
      await entry('main').focus()
      await entry(id).focus()
      await entry(id).and(page.locator(':focus')).waitFor()
    }
    const go = async id => {
      await focusEntry(id)
      await entry(id).click()
    }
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
      page.setDefaultTimeout(9000)
      await transcript.waitFor()
      const input = main.locator('.bt-main-composer textarea')
      const menu = page.locator('.bt-pages-menu:not([inert])')
      const firstPages = ['collaboration', 'main', 'work', 'health', 'new']
      const buttonBounds = elements => elements.map(el => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return { id: el.dataset.page, x, y, width, height }
      })
      const positions = async (current = 'main') => {
        await page.evaluate(() => document.fonts.ready)
        const header = page.locator('[data-slot="conversation.header"] header:has(.bt-pages),.bt-workbench-panel>.bt-workbench-nav').first()
        await header.waitFor()
        assert.equal(await header.locator('button:is([aria-haspopup=menu],[data-page]):not(.bt-island *):visible').count(), 0)
        await page.mouse.move(0, 0)
        await island.evaluate(node => {
          if (node.contains(document.activeElement)) document.activeElement.blur()
        })
        await navigation.locator('.bt-island[data-expanded=false]').waitFor()
        const entries = island.locator('[data-page]')
        const collapsed = await entries.evaluateAll(buttonBounds)
        assert.deepEqual(collapsed.map(button => button.id), ['main', 'work', 'health'])
        const compact = await island.boundingBox()
        assert.equal(compact.width, 164)
        assert.equal(compact.height, 48)
        await entry('work').hover()
        await entry('activity').waitFor({ state: 'attached' })
        await entry(current).and(page.locator('[aria-current=page]')).waitFor()
        await island.evaluate(node => Promise.allSettled(node.getAnimations({ subtree: true })
          .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
          .map(animation => animation.finished)))
        const expanded = await island.boundingBox()
        assert.equal(expanded.x + expanded.width / 2, compact.x + compact.width / 2)
        const buttons = await entries.evaluateAll(buttonBounds)
        assert.deepEqual(buttons.filter(button => ['main', 'work', 'health'].includes(button.id)), collapsed)
        assert.ok(await entry('work').evaluate(button => button.matches(':hover')))
        assert.equal(await island.locator('.bt-island-scroll:visible').count(), 2)
        const ids = buttons.map(button => button.id)
        assert.equal(new Set(ids).size, ids.length)
        assert.ok(ids.includes('actions') && ids.includes('activity'))
        const visible = buttons.filter(button => button.x >= expanded.x && button.x + button.width <= expanded.x + expanded.width)
        const expected = visible.length === 3 ? firstPages.slice(1, 4) : firstPages
        assert.deepEqual(ids.slice(0, expected.length), expected)
        assert.deepEqual(visible.map(button => button.id), expected)
        assert.equal(expanded.width, expected.length * 48 + 56)
        assert.ok(visible.every(({ x, y, width, height }) => x > 0 && y >= 0 && width === 48 && height === 44))
        return visible.map(({ x, y, width, height }) => [x, y, width, height])
      }
      const measure = async width => {
        await page.setViewportSize({ width, height: 900 })
        await transcript.waitFor()
        const reference = await positions()
        if (width === 1440) {
          assert.equal(reference.length, 5, 'the wide island shows all five primary entries')
          await captureEvidence('ux01-main-1440.png')
        }
        for (const id of ['collaboration', 'work']) {
          await go(id)
          await page.locator('[data-workbench-ready="' + id + '"]').waitFor()
          assert.deepEqual(await positions(id), reference)
          if (width === 1440) await captureEvidence('ux01-' + id + '-1440.png')
        }
        await go('main')
        await transcript.waitFor()
        assert.deepEqual(await positions(), reference)
      }
      for (const width of [1000, 1120, 1440]) await measure(width)
      console.log('Centered island navigation at 1000, 1120 and 1440 CSS pixels.')
      const trajectory = entry('view:trajectory')
      const openTrajectory = async () => {
        await go('view:trajectory')
        await page.locator('[data-slot="conversation.header"] .bt-island [data-page=main]').focus()
        await trajectory.and(page.locator('[aria-current=page]')).waitFor()
      }
      const pin = menu.getByRole('menuitemcheckbox')
      await focusEntry('view:trajectory')
      await trajectory.press('Shift+F10')
      assert.equal(await pin.getAttribute('aria-checked'), 'true')
      await pin.click()
      await menu.waitFor({ state: 'hidden' })
      await focusEntry('view:trajectory')
      await trajectory.click({ button: 'right' })
      assert.equal(await pin.getAttribute('aria-checked'), 'false')
      await pin.click()
      await menu.waitFor({ state: 'hidden' })
      await focusEntry('view:trajectory')
      await trajectory.press('Shift+F10')
      assert.equal(await pin.getAttribute('aria-checked'), 'true')
      await captureEvidence('ux01-menu-1440.png')
      await page.keyboard.press('Escape')
      await trajectory.and(page.locator(':focus')).waitFor()
      await openTrajectory()
      await go('main')
      await input.waitFor()
      await focusEntry('actions')
      await entry('actions').press('ArrowDown')
      await menu.locator('[data-menu-action=rename]').click()
      const rename = navigation.locator('.bt-conversation-edit input')
      const name = 'Workspace navigation and terminal continuity in a conversation with a long title'
      await rename.fill(name)
      await rename.press('Enter')
      await navigation.getByTitle(name).waitFor()
      await page.setViewportSize({ width: 1000, height: 900 })
      await focusEntry('actions')
      assert.ok(await entry('actions').evaluate(button => {
        const track = button.closest('.bt-island-track').getBoundingClientRect()
        const bounds = button.getBoundingClientRect()
        return bounds.left >= track.left && bounds.right <= track.right && track.right <= innerWidth
      }))
      await page.setViewportSize({ width: 1440, height: 900 })
      await go('work')
      await go('actions')
      const [download] = await Promise.all([page.waitForEvent('download'), menu.getByRole('menuitem', { name: /JSON/u }).click()])
      assert.match(download.suggestedFilename(), /\.json$/u)
      await page.keyboard.press('Escape')
      await entry('actions').and(page.locator(':focus')).waitFor()
      await openTrajectory()
      await go('main')
      await transcript.waitFor()
      const outline = page.locator('[data-slot="conversation.session.header.utilities"] button').first()
      await outline.click()
      await outline.click()
      const reference = await positions()
      const create = page.locator('.bt-sidebar-new')
      const [creation] = await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/product')
        && response.request().postDataJSON()?.endpoint === 'main-conversation-create'), create.click()])
      const { conversationId, binding } = (await creation.json()).value
      const history = () => ctx.superagentProduct.dispatch('history', { instanceId: binding.instanceId, conversationId })
      const blank = page.locator('.bt-main-blank')
      await input.and(page.locator(':focus')).waitFor()
      assert.deepEqual(await positions(), reference)
      assert.equal((await history()).messages.length, 0)
      console.log('Native and product menus and Main focus verified.')
      const verifyTerminals = process.platform === 'win32'
        ? await checkWindowsTerminals(page, process.env.DS_SUPERAGENT_WORKSPACE, captureEvidence) : null
      const stop = main.locator('[data-action="stop-main"]')
      const send = async message => {
        await input.fill(message)
        await input.press('Enter')
        await transcript.getByText(message, { exact: true }).waitFor()
      }
      await send('Hello from the browser check.')
      await transcript.getByText('Main answered the browser check.', { exact: true }).waitFor()
      await stop.waitFor({ state: 'hidden' })
      await blank.waitFor({ state: 'hidden' })
      assert.deepEqual(await positions(), reference)
      await page.mouse.move(0, 0)
      await captureEvidence('ux04-main-first-message-1440.png')
      await send('Second browser turn.')
      await transcript.getByText('The independent Main answered through the public DSH loop.', { exact: true }).waitFor()
      await stop.waitFor({ state: 'hidden' })
      await send('Wait for the browser to stop this reply.')
      await stop.click()
      await stop.waitFor({ state: 'hidden' })
      const finished = await history()
      assert.equal(finished.mainSessionId, binding.mainSessionId)
      assert.deepEqual(finished.messages.filter(message => message.role === 'user').map(message => message.status),
        ['completed', 'completed', 'stopped'])
      await verifyTerminals?.()
      await checkMainWhale(page, (name, target) => target.screenshot({ path: join(evidenceDirectory, name + '.png') }))
      await go('health')
      await page.locator('.bt-health-card').nth(4).waitFor()
      await page.locator('.bt-health-header button:enabled').waitFor()
      await captureEvidence('ux05-health-1440.png')
      const settings = page.locator('.bt-superagent-settings')
      await openSettingsPart(code => page.evaluate(code), 'appearance', '.bt-choice-trigger')
      const choice = await openChoiceMenu(settings.locator('[data-part=appearance] .bt-choice-trigger').first())
      await captureEvidence('ux12-settings-menu-1440.png')
      await choice.press('Escape')
      await openSettingsPart(code => page.evaluate(code), 'auxiliary-models', '[data-purpose]')
      assert.equal(await settings.locator('[data-purpose]').count(), 2)
      await captureEvidence('ux20-auxiliary-1440.png')
      await checkPluginCatalog(page, ctx, settings)
      assert.equal(errors.length, 0)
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
      { theme: 'deepseek', light: '#fcfcfc', dark: '#141414' },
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
    const im = settings.locator('[data-part="im"]')
    const telegram = im.locator('[data-platform="telegram"] .bt-app-main')
    await telegram.getByText('Telegram', { exact: true }).waitFor()
    await telegram.press('Enter')
    const setup = im.locator('.bt-im-sub')
    await setup.getByRole('heading', { name: 'Telegram', exact: true }).waitFor()
    await setup.locator('.bt-app-sub-head button:focus').waitFor()
    await page.keyboard.press('Escape')
    await setup.waitFor({ state: 'hidden' })
    await telegram.and(page.locator(':focus')).waitFor()
    await openPart('capabilities')
    const capabilities = settings.locator('[data-part="capabilities"]')
    const add = capabilities.locator('[data-cap-trigger="add"]:enabled')
    await add.press('Enter')
    const saveCapability = capabilities.getByRole('button', { name: /^(Save capability|保存能力)$/u })
    await saveCapability.waitFor()
    assert.ok(await saveCapability.isDisabled())
    await capabilities.locator('form input[required]:focus').waitFor()
    await page.keyboard.press('Escape')
    await saveCapability.waitFor({ state: 'hidden' })
    await add.and(page.locator(':focus')).waitFor()
    for (const group of await groups.all()) {
      await group.click()
      assert.equal(await group.getAttribute('aria-current'), 'page')
      await settings.locator('.bt-settings-scroll > :is(.bt-set-part, .bt-ov-page)').first().waitFor()
      for (const anchor of await settings.locator('.bt-settings-anchors .bt-anchor').all()) {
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
    await focusEntry('activity')
    await island.getByRole('button', { name: /^(Activity|活动记录|活動記錄)$/u }).click()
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
