// Exercise the public sign-in slot, product commands and real model transports on a throwaway profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { format } from 'node:util'
import { chromium } from 'playwright'
import { captureProductWindow } from './capture-window.mjs'
import { stringify } from 'yaml'
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { appProfileLaunch, desktopEntryUrl, INSTALL_ANCHOR, loadAppProfile, profileHome, SUPERAGENT_PROFILE } from '../src/profile.mjs'
import { mainModelTrigger, openChoiceMenu, openSettingsPart } from './packed-settings.mjs'
import { previewAcceptanceReply } from '../../superagent/dsh/dev/preview-acceptance-model.mjs'
import { sendMockReply } from '../../superagent/dsh/dev/mock-llm.mjs'
import { checkSetupLayout, checkUxLayout, selectChoice } from './check-ux28-layout.mjs'
import { checkRoleSettings, verifyRoleRestart } from './check-role-settings.mjs'

const desktop = process.argv.includes('--desktop')
const roleCheck = process.argv.includes('--roles')
const surface = desktop ? 'desktop' : 'web'
const root = await mkdtemp(join(tmpdir(), 'superagent-account-check-'))
const data = join(root, 'data')
const workspace = join(root, 'workspace')
const home = profileHome(data)
const evidence = process.env.SUPERAGENT_UI_EVIDENCE_DIR
const account = 'deepseek-account'
const official = 'deepseek-official'
const models = ['deepseek-flash', 'deepseek-v4-pro']
const custom = 'fixture-local'
const grant = randomUUID()
const officialFixture = randomUUID()
const localFixture = randomUUID()
const fixtures = [grant, officialFixture, localFixture]
let leaked = false
const inspect = value => {
  if (fixtures.some(fixture => value.includes(fixture))) leaked = true
}
const calls = []
const pendingReply = roleCheck ? Promise.withResolvers() : null
const first = 'Check the original Main draft.'
const answer = 'Main received the original draft.'
const task = 'Delegate a check of the sum in total.txt.'
const log = console.log
for (const level of ['log', 'info', 'warn', 'error', 'debug']) console[level] = (...values) => {
  inspect(format(...values))
}
for (const key of Object.keys(process.env)) {
  if (/^(DS_SUPERAGENT_|DSH_|DEEPSEEK_|ELECTRON_RUN_AS_NODE|DS_BOT_)/iu.test(key)) delete process.env[key]
}
Object.assign(process.env, { DSH_HOME: desktop ? join(root, 'personal') : home, DSH_TELEMETRY_DISABLED: '1',
  DS_SUPERAGENT_HOME: data, DS_SUPERAGENT_SHELL_DATA: join(root, 'shell'), DS_SUPERAGENT_WORKSPACE: workspace })
const capture = async (name, page) => {
  if (!evidence) return
  const include = desktop ? /^(setup|choice|draft|delegation|account|destination|1440-en-deepseek-light-(roles|providers)|1000-zh-deepseek-dark-menu|ux26-.*)$/u
    : /^(reply|1000-en-paper-light-roles|1120-zh-mono-light-providers|1440-zh-moonlight-light-roles|appearance|routes)$/u
  if (roleCheck ? !name.startsWith('roles-') : !include.test(name)) return
  if (!name.startsWith('ux26-')) await sleep(350)
  inspect(await page.locator('body').innerText())
  inspect(await page.locator('input:visible, textarea:visible').evaluateAll(fields => fields.map(field => field.value).join('\n')))
  assert.ok(!leaked, 'Credential found before screenshot')
  const prefix = roleCheck ? 'ux414-' : 'ux28-'
  await page.screenshot({ path: join(evidence, prefix + surface + '-' + name + '.png'), caret: 'hide',
    scale: 'css', mask: [page.locator('.bt-sidebar-directory .bt-model-provider')], maskColor: '#9298A4' })
}

async function respond(body, response, provider) {
  const tools = body.tools?.map(tool => tool.name) ?? []
  const role = tools.includes('delegate_work') ? 'main' : tools.includes('report_ready') ? 'worker'
    : tools.some(name => /^(establish_work_plan|deliver_result|assign_worker|record_work_update)/u.test(name)) ? 'router' : 'auxiliary'
  const parts = body.messages.flatMap(message => typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content)
  const prompts = body.messages.filter(message => message.role === 'user').map(message => typeof message.content === 'string'
    ? message.content.trim() : message.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim())
  const text = prompts.findLast(prompt => prompt.includes(task) || prompt.includes('Check ') || prompt.includes('[Work update]')) ?? ''
  const routeCheck = text.match(/Check [a-z-]+\/[a-z0-9-]+/u)?.[0]
  const id = randomUUID()
  const invoke = (name, input) => ({ type: 'tool_use', id, name, input })
  let block
  if (role === 'worker' && !parts.some(part => part.type === 'tool_use' && part.name === 'report_ready')) {
    const verified = parts.some(part => part.type === 'tool_result' && JSON.stringify(part.content).includes('6 + 7 = 13'))
    block = verified ? invoke('report_ready', { result: 'The sum is correct.', evidence: 'Read 6 + 7 = 13 from total.txt.' })
      : invoke('read_file', { path: 'total.txt' })
  } else if (role === 'router') {
    const prompt = prompts.findLast(value => /Ready report:|Notification |Accepted original request:|requestedItems|Call record_work_update/u.test(value))
    block = await previewAcceptanceReply(body, prompt ?? text, id)
  } else if (role === 'main' && text.includes(task) && !parts.some(part => part.type === 'tool_use' && part.name === 'delegate_work')) {
    block = invoke('delegate_work', { goal: 'Check the sum in total.txt.', constraints: 'Only read the local test file.',
      acceptanceCriteria: 'Confirm whether 6 + 7 equals the sum in the file.' })
  }
  block ??= { type: 'text', text: routeCheck ? 'Received ' + routeCheck : text.includes(first) ? answer : 'Recorded.' }
  calls.push({ role, provider, model: body.model, action: block.name ?? block.type, effort: body.output_config?.effort,
    edited: roleCheck && JSON.stringify(body).includes('Check the revised goal') })
  if (roleCheck && role === 'main') {
    log('Main request', body.model, body.output_config?.effort, body.thinking?.type, calls.at(-1).edited)
    await pendingReply.promise
  }
  sendMockReply(response, body, id, block)
}

let callback
let origin
async function handle(request, response) {
  const path = new URL(request.url, origin).pathname
  const json = data => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
  const platform = value => json({ code: 0, data: { biz_code: 0, biz_data: value } })
  let raw = ''
  for await (const chunk of request) raw += chunk.toString()
  const body = raw ? JSON.parse(raw) : {}
  if (path.endsWith('/auth_init')) {
    callback = new URL(body.redirect_uri)
    assert.ok(['127.0.0.1', 'localhost'].includes(callback.hostname))
    assert.equal(callback.pathname, '/oauth/callback')
    callback.searchParams.set('code', randomUUID())
    callback.searchParams.set('state', body.state)
    return platform({ authorize_id: randomUUID(), authorize_url: origin + '/dsh/authorize', expires_in: 120 })
  }
  if (path.endsWith('/auth_exchange')) return platform({ token: grant, authorized_url: origin + '/dsh/authorized' })
  if (path.endsWith('/current')) return platform({ id: 'fixture', email: '', id_profile: { name: 'Test account' } })
  if (path.endsWith('/get_user_summary')) return platform({ normal_wallets: [], bonus_wallets: [] })
  if (path.endsWith('/notifications/list')) return platform({ next_poll_after: 300, notifications: [] })
  if (path.startsWith('/dsh/')) return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Test account</title>')
  if (path.endsWith('/models') || path.endsWith('/messages')) {
    const provider = path.startsWith('/official/') ? official : path.startsWith('/custom/') ? custom : account
    assert.ok(provider !== account || path.startsWith('/anthropic/') || path.endsWith('/models'), 'Unexpected model route')
    assert.ok(!request.headers.authorization, 'Unexpected additional authorization')
    const authorization = request.headers['x-dsh-auth-token']
    const key = request.headers['x-api-key']
    if (provider === account) assert.ok(authorization === grant && !key, 'Expected only the fixture account authorization')
    else assert.ok(!authorization && key === (provider === official ? officialFixture : localFixture), 'Incorrect provider authorization')
    if (path.endsWith('/models')) return json({ data: models.map(id => ({ id, object: 'model', name: id === models[1] ? 'DeepSeek V4 Pro · Long model label for the account catalog and keyboard selection check' : id, api_capabilities: { anthropic_messages: {} } })) })
    return respond(body, response, provider)
  }
  return platform({})
}

const server = createServer((request, response) => {
  handle(request, response).catch(error => {
    log('Fixture failed', error.name, error.stack?.match(/(?:check-account-models|preview-acceptance-model)\.mjs:\d+/u)?.[0])
    process.exitCode = 1
    if (!response.headersSent) response.writeHead(500)
    response.end()
  })
})

async function launchDesktop() {
  const electron = createRequire(import.meta.url)('electron')
  const child = spawn(electron, [fileURLToPath(new URL('..', import.meta.url)), '--remote-debugging-port=0'], {
    env: process.env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  })
  const exit = once(child, 'exit')
  const ready = Promise.withResolvers()
  child.stderr.setEncoding('utf8').on('data', data => {
    const port = data.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//u)?.[1]
    if (port) ready.resolve(port)
    inspect(data)
    const code = data.match(/(?:ERR_[A-Z_]+|MODULE_NOT_FOUND|(?:Syntax|Reference|Type)Error)/u)?.[0]
    if (code) log('Desktop diagnostic', code)
  })
  let browser
  const close = async () => {
    if (browser?.isConnected()) {
      const session = await browser.newBrowserCDPSession()
      void session.send('Browser.close').catch(() => {})
      await Promise.race([exit, sleep(15000, null, { ref: false })])
      await Promise.race([browser.close().catch(() => {}), sleep(2000, null, { ref: false })])
    }
    if (child.exitCode === null && !child.signalCode) child.kill()
    const [code] = await exit
    log('Desktop exit', code)
    assert.equal(code, 0)
  }
  try {
    const port = await Promise.race([ready.promise, exit.then(() => null), sleep(25000, null, { ref: false })])
    assert.ok(port, 'Desktop failed to initialize')
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
    const [context] = browser.contexts()
    for (let attempt = 0; attempt < 200 && child.exitCode === null; attempt++) {
      const page = context.pages().find(item => /^http:\/\/127\.0\.0\.1:\d+\//u.test(item.url()))
      if (page) {
        const cdp = await browser.newBrowserCDPSession()
        const windowBounds = async () => {
          const { targetInfos } = await cdp.send('Target.getTargets')
          const target = targetInfos.find(item => item.type === 'page' && item.url === page.url())
          assert.ok(target, 'Desktop target was not found')
          return cdp.send('Browser.getWindowForTarget', { targetId: target.targetId })
        }
        windowBounds.set = async bounds => {
          const current = await windowBounds()
          await cdp.send('Browser.setWindowBounds', { windowId: current.windowId, bounds })
        }
        return { page, close, windowBounds, windowProcessId: child.pid }
      }
      await sleep(300)
    }
    throw new Error('Desktop did not reach the product Host')
  } catch (error) {
    await close()
    throw error
  }
}

async function launch() {
  if (desktop) return launchDesktop()
  const profile = loadAppProfile()
  const { environment, patchFiles } = appProfileLaunch(profile, { environment: loadLayeredEnv('dsh', workspace) })
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
  let host
  const close = async () => {
    try { await browser.close() } finally { await host?.ctx.fiber.dispose() }
  }
  try {
    host = await runProfile({ environment, profile: SUPERAGENT_PROFILE, resolvedProfile: { profile, installAnchor: INSTALL_ANCHOR },
      patchFiles, args: ['--no-open', '--host', '127.0.0.1', '--port', '0'] })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.goto(desktopEntryUrl(host.ctx))
    return { page, close }
  } catch (error) {
    await close()
    throw error
  }
}

async function product(page, endpoint, payload = {}) {
  const result = await page.evaluate(async params => {
    const response = await fetch('/api/product', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) })
    return response.json()
  }, { endpoint, payload })
  if (!result.ok) throw new Error(endpoint + ' failed ' + result.error?.code)
  return result.value
}

async function checkHealth(page, instanceId) {
  const health = await product(page, 'runtime-health', { instanceId })
  assert.deepEqual(health.models.map(item => item.state), ['configured', 'configured', 'configured'])
}

async function checkRoute(page, instanceId, provider, model) {
  const input = 'Check ' + provider + '/' + model
  const composer = page.locator('#main-message')
  const start = calls.length
  await composer.fill(input)
  await composer.press('Enter')
  for (let attempt = 0; attempt < 80; attempt++) {
    const { messages } = await product(page, 'history', { instanceId, limit: 50 })
    if (messages.some(item => item.text === input) && messages.some(item => item.text === 'Received ' + input)) {
      assert.equal(messages.filter(item => item.text === input).length, 1)
      const observed = calls.slice(start).filter(call => call.role === 'main')
      assert.ok(observed.length > 0 && observed.every(call => call.provider === provider && call.model === model))
      log('Confirmed Main route', provider, model)
      return
    }
    await sleep(200)
  }
  assert.fail('Missing reply for ' + input)
}

async function saveRoles(page, instanceId, revision) {
  const panel = page.locator('.bt-superagent-settings')
  const save = panel.getByRole('button', { name: /^(Save configuration|保存配置)$/u })
  const written = page.waitForResponse(response => response.url().endsWith('/api/product') && response.request().postDataJSON()?.endpoint === 'settings-save')
  await save.press('Enter')
  assert.ok((await (await written).json()).ok, 'Role configuration was rejected')
  await panel.locator('.bt-settings-save button.bt-send:enabled').waitFor()
  await panel.locator('.bt-settings-close').press('Enter')
  await panel.waitFor({ state: 'hidden' })
  const saved = await product(page, 'settings', { instanceId })
  assert.equal(saved.revision, revision + 1)
  await checkHealth(page, instanceId)
  return saved
}

async function selectAccountModel(page, instanceId, saved) {
  await openSettingsPart(code => page.evaluate(code), 'providers', '.bt-provider-summary')
  const rows = page.locator('[data-part=providers] .bt-provider-summary')
  await rows.filter({ hasText: /DeepSeek\s*API/iu }).press('Enter')
  await page.locator('.bt-provider-destination').waitFor()
  await capture('destination', page)
  await rows.first().press('Enter')
  const pro = page.locator('[data-part=providers] .bt-provider-model-choice').nth(1)
  await pro.waitFor()
  await capture('account', page)
  await pro.press('Enter')
  const roles = page.locator('[data-part=roles]')
  const main = mainModelTrigger(roles)
  await main.waitFor()
  assert.equal(await main.getAttribute('data-value'), account + '/' + models[1])
  const router = roles.getByRole('button', { name: /^Router (model|模型)/u })
  await selectChoice(router, account + '/' + models[0])
  const switched = await saveRoles(page, instanceId, saved.revision)
  assert.equal(switched.roles.router.modelSource, 'custom')
  assert.equal(switched.roles.router.model.model, models[0])
  assert.equal(switched.roles.worker.modelSource, 'main')
  assert.equal(switched.roles.worker.model.model, models[1])
  await checkRoute(page, instanceId, account, models[1])
  return { instanceId, roles: switched.roles, revision: switched.revision }
}

async function checkRestart(page, previous) {
  const { instanceId } = previous
  page.setDefaultTimeout(12000)
  await page.locator('[data-role-card=main]').waitFor({ timeout: 20000 })
  await page.locator('[data-role-card=main]').click()
  await page.locator('#main-message').waitFor()
  await page.locator('.bt-superagent-model-dock').waitFor({ state: 'hidden' })
  const settings = () => product(page, 'settings', { instanceId })
  let state = await settings()
  assert.equal(state.revision, previous.revision)
  assert.deepEqual(state.roles, previous.roles)
  log('Restart restored role sources and effective models', state.revision)
  assert.ok(state.providers.find(item => item.id === official)?.endpoint?.startsWith(origin + '/'), 'Mock official endpoint unavailable')
  await product(page, 'provider-add', { instanceId, provider: custom, custom: true, name: 'Local fixture', baseURL: origin + '/custom',
    api: 'anthropic-messages', key: localFixture, models: [{ id: models[0] }] })
  state = await settings()
  const routes = [account, official, custom]
  log('Shared model routes', state.providers.map(row => [row.id, row.models.length, row.key?.configured, row.errorCode]))
  for (const provider of routes) {
    const row = state.providers.find(item => item.id === provider)
    assert.ok(row?.models.some(model => model.model === models[0]), provider)
  }
  for (const provider of [official, custom]) {
    await openSettingsPart(code => page.evaluate(code), 'roles', '.bt-choice-trigger')
    const roles = page.locator('[data-part=roles]')
    const main = mainModelTrigger(roles)
    const menu = await openChoiceMenu(main)
    for (const id of routes) await menu.locator('[role=menuitemradio][data-value="' + id + '/' + models[0] + '"]:enabled').waitFor()
    if (provider === official) await capture('routes', page)
    await menu.locator('[data-value="' + provider + '/' + models[0] + '"]').press('Enter')
    await menu.waitFor({ state: 'hidden' })
    if (provider === custom) await selectChoice(roles.getByRole('button', { name: /^Router (model|模型)/u }), 'main')
    state = await saveRoles(page, instanceId, state.revision)
    assert.equal(state.roles.main.model.provider, provider)
    assert.equal(state.roles.worker.model.provider, provider)
    assert.equal(state.roles.router.model.provider, provider === official ? account : custom)
    await checkRoute(page, instanceId, provider, models[0])
  }
}

async function exercise(page) {
  page.setDefaultTimeout(12000)
  const composer = page.locator('#main-message')
  await composer.waitFor({ timeout: 30000 })
  const { instanceId } = await product(page, 'open')
  const settings = () => product(page, 'settings', { instanceId, limit: 20 })
  const initial = await settings()
  log('Initial routes', Object.values(initial.roles).map(role => [role.model.provider, role.model.model, role.modelSource]),
    initial.providers.map(row => [row.id, row.models.length, row.key?.configured]))
  const dock = page.locator('.bt-superagent-model-dock')
  const button = (root, name) => root.getByRole('button', { name })
  const setup = button(dock, /^(Set up a model|配置模型)$/u)
  const notice = page.getByRole('dialog').getByRole('button', { name: /^(Continue|继续)$/u })
  await notice.or(setup).first().waitFor()
  if (await notice.isVisible()) await notice.click()
  await setup.waitFor()
  await composer.fill(first)
  await capture('setup', page)
  await checkSetupLayout(page, setup)
  const settingsPanel = page.locator('.bt-superagent-settings')
  if (desktop) await openSettingsPart(code => page.evaluate(code), 'providers', '.bt-provider-summary')
  else await setup.press('Enter')
  await button(desktop ? settingsPanel.locator('[data-part=providers]') : dock, /^(Sign in to DeepSeek|登录 DeepSeek 账号)$/u).press('Enter')
  const dialog = page.getByRole('dialog').filter({ hasNot: page.locator('.bt-settings-nav') })
  if (!callback) await dialog.waitFor()
  const start = dialog.getByRole('button', { name: /^(Sign in.*|Continue.*|登录.*|继续.*)$/iu }).first()
  if (!callback && await start.isVisible()) await start.press('Enter')
  for (let attempt = 0; !callback && attempt < 45; attempt++) await sleep(100)
  assert.ok(callback, 'Expected the local Platform login request')
  const reply = await fetch(callback, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
  log('Fixture login', reply.status)
  await dialog.waitFor({ state: 'hidden' })
  if (desktop) {
    await settingsPanel.locator('.bt-provider-summary').filter({ hasText: /DeepSeek\s*(Account|账号|账户)/iu }).waitFor()
    await settingsPanel.locator('.bt-settings-close').press('Enter')
    await settingsPanel.waitFor({ state: 'hidden' })
  }
  log('Readback', (await settings()).providers.map(row => [row.id, row.signedIn, row.errorCode, row.models.length]))
  const choose = button(dock, /^(Choose a model|选择模型)$/u)
  await choose.waitFor()
  await checkSetupLayout(page, choose)
  await choose.press('Enter')
  const menu = page.getByRole('menu').and(page.locator('.bt-choice-menu'))
  await menu.waitFor()
  const offered = await menu.getByRole('menuitemradio').evaluateAll(items => items.map(item => item.dataset.value))
  log('Offered models', offered)
  assert.deepEqual(offered.sort(), models.map(id => account + '/' + id).sort())
  await capture('choice', page)
  await menu.locator('[data-value="deepseek-account/deepseek-flash"]').press('Enter')
  await dock.waitFor({ state: 'hidden' })
  assert.ok(await composer.evaluate(node => document.activeElement === node))
  assert.equal(await composer.inputValue(), first)
  const saved = await settings()
  for (const role of Object.values(saved.roles)) {
    assert.equal(role.model.provider, account)
    assert.equal(role.model.model, models[0])
  }
  assert.equal(saved.revision, initial.revision + 1)
  if (roleCheck) {
    const addProvider = name => product(page, 'provider-add', { instanceId, provider: custom, custom: true,
      name, baseURL: origin + '/custom', api: 'anthropic-messages', key: localFixture, models: [{ id: models[0] }] })
    return checkRoleSettings({ page, instanceId, saved, capture, product, log, desktop, addProvider, calls,
      pendingReply, answer, checkRoute, windowBounds: application.windowBounds,
      nativeCapture: scale => evidence ? captureProductWindow(join(evidence, 'ux414-desktop-roles-after-mica-window.png'),
        application.windowProcessId, scale) : undefined })
  }
  await capture('draft', page)
  await composer.press('Enter')
  const history = () => product(page, 'history', { instanceId, limit: 50 })
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await history()).messages.some(item => item.text === answer)) break
    await sleep(200)
  }
  const { messages } = await history()
  assert.equal(messages.filter(item => item.text === first).length, 1)
  assert.equal(messages.filter(item => item.text === answer).length, 1)
  await capture('reply', page)
  await composer.fill(task)
  await composer.press('Enter')
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await history()).works.some(work => work.outcome?.status === 'success')) break
    await sleep(250)
  }
  assert.ok((await history()).works.some(work => work.outcome?.status === 'success'), 'Expected a completed delivery')
  assert.ok(calls.some(call => call.role === 'worker' && call.action === 'report_ready'))
  assert.ok(calls.some(call => call.role === 'router' && call.action.startsWith('assign_worker')))
  assert.equal((await history()).works[0].receipt.status, 'accepted')
  assert.ok(/sum is correct|6 \+ 7 = 13/u.test(JSON.stringify((await history()).works[0].outcome)), 'Outcome is missing the verified sum')
  for (let attempt = 0; attempt < 100 && !calls.some(call => call.action.startsWith('deliver_result')); attempt++) await sleep(150)
  assert.ok(calls.some(call => call.action.startsWith('deliver_result')))
  assert.ok(calls.every(call => call.model === models[0] && call.provider === account))
  await checkHealth(page, instanceId)
  log('Verified reply, delegation and account authorization', surface, calls.map(call => call.action).join(', '))
  await capture('delegation', page)
  if (!process.argv.includes('--routes')) log('Layout', await checkUxLayout(page, capture))
  return selectAccountModel(page, instanceId, saved)
}

let application
async function start() {
  application = await launch()
  application.page.on('console', message => inspect(message.text()))
  application.page.on('pageerror', error => {
    log('Renderer error', error.name, error.stack?.match(/\w+\.js:\d+/u)?.[0])
    process.exitCode = 1
  })
  return application.page
}

async function stop() {
  const current = application
  application = undefined
  if (!current) return
  try {
    inspect(await current.page.evaluate(() => JSON.stringify([localStorage, sessionStorage])))
    assert.ok(!leaked, 'Credential found in diagnostics or browser storage')
  } finally { await current.close() }
}

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  await mkdir(home, { recursive: true })
  await mkdir(workspace)
  await writeFile(join(workspace, 'total.txt'), '6 + 7 = 13\n')
  const role = { provider: official, model: models[0] }
  await writeFile(join(home, 'cordis.patch.yml'), stringify([
    { id: 'deepseek-account', config: { platformOrigin: origin, inferenceOrigin: origin, harnessOrigin: origin, allowLoopbackHttp: true } },
    { id: 'llm-deepseek-account', config: { baseURL: origin + '/anthropic' } },
    ...(desktop ? [] : [{ id: 'llm-deepseek', config: { baseURL: origin + '/official', apiKeyEnv: 'DEEPSEEK_API_KEY' } }]),
    { id: 'superagent', config: { main: role } },
  ]))
  const previous = await exercise(await start())
  await stop()
  if (roleCheck) {
    await verifyRoleRestart(await start(), previous, product, capture, log)
  } else {
    Object.assign(process.env, { DS_SUPERAGENT_MOCK_MODEL: '1', DEEPSEEK_BASE_URL: origin + '/official', DEEPSEEK_API_KEY: officialFixture })
    await checkRestart(await start(), previous)
  }
} catch (error) {
  const detail = [...fixtures].reduce((message, fixture) => message.replaceAll(fixture, '[fixture]'), error.message)
    .replace(/https?:\/\/127\.0\.0\.1:\d+/gu, '[local Host]')
  log('Probe failed', error.name, error.stack?.match(/check-\S+?mjs:\d+/gu)?.slice(0, 4), detail.slice(0, 240))
  log('Requests', calls.slice(-12).map(call => [call.role, call.provider, call.model, call.action].join('/')))
  process.exitCode = 1
} finally {
  pendingReply?.resolve()
  await stop().catch(error => { log('Close failed', error.name); process.exitCode = 1 })
  server.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => { process.exitCode = 1 })
  if (!process.exitCode) log(roleCheck ? 'Verified role settings' : 'Verified account setup, restart and isolated model requests', surface)
  process.exit(process.exitCode ?? 0)
}
