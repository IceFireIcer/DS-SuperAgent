import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openSettingsPart } from '../app/scripts/packed-settings.mjs'
import { selectChoice } from '../app/scripts/check-ux28-layout.mjs'
import { sendMockReply } from '../superagent/dsh/dev/mock-llm.mjs'
import { previewAcceptanceReply } from '../superagent/dsh/dev/preview-acceptance-model.mjs'

assert.equal(process.env.GITHUB_ACTIONS, 'true')
const { chromium } = createRequire(resolve('superagent/package.json'))('playwright')
const appRoot = resolve('app')
const requireApp = createRequire(join(appRoot, 'package.json'))
const folder = await mkdtemp(join(tmpdir(), 'cc-main-'))
const requestText = 'Examine the four invoice samples.'
const instructions = 'Use invoice check J17 for this item.'
const items = ['A', 'B', 'C', 'D'].map(letter => ({ goal: 'Audit invoice ' + letter + '.',
  constraints: 'Read local evidence.', acceptanceCriteria: 'Explain the result.' }))
let delegated = false
let customRequests = 0
let ordinaryRequests = 0
let instanceId, child, browser, main, page, stage, lastHistory
let sequence = 0
const record = name => { stage = name; console.log('CC step', name) }
const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET') return res.end(JSON.stringify({ data: [{ id: 'deepseek-flash', object: 'model' }] }))
    let source = ''
    for await (const chunk of req) source += chunk
    const body = JSON.parse(source)
    const tools = (body.tools ?? []).map(tool => tool.name)
    const messages = (body.messages ?? []).filter(message => message.role === 'user').map(message =>
      typeof message.content === 'string' ? message.content : message.content.filter(b => b.type === 'text').map(b => b.text).join('\n'))
    const user = messages.findLast(text => text.trim())?.trim() ?? ''
    const id = randomUUID()
    let reply = { type: 'text', text: 'Review recorded.' }
    if (tools.includes('delegate_work') && user.includes(requestText) && !delegated) {
      delegated = true
      reply = { type: 'tool_use', id, name: 'delegate_work', input: { items } }
    } else if (tools.some(name => /^(establish_work_plan|deliver_result|record_work_update|assign_worker)/u.test(name))) {
      reply = await previewAcceptanceReply(body, user, id)
    } else if (tools.includes('report_ready')) {
      if (source.includes(instructions)) customRequests++
      else ordinaryRequests++
    }
    console.log('CC model', reply.name ?? reply.type, { ordinaryRequests, customRequests })
    sendMockReply(res, body, id, reply)
  } catch (error) {
    console.log('CC model error', error.name)
    res.writeHead(500).end()
  }
})
async function waitFor(check, timeout = 20000) {
  const deadline = Date.now() + timeout
  do {
    const value = await check()
    if (value) return value
    await delay(150)
  } while (Date.now() < deadline)
  throw new Error('No transition at ' + stage)
}
async function start() {
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const profile = join(folder, 'home', 'superagent', 'profiles', 'ds-superagent')
  await mkdir(profile, { recursive: true })
  await mkdir(join(folder, 'workspace'))
  await mkdir(join(folder, 'shell'))
  await writeFile(join(folder, 'shell', 'tray-close-acknowledged'), '1')
  await writeFile(join(profile, 'cordis.patch.yml'), [
    '- id: superagent', '  config:',
    '    main: { provider: deepseek-official, model: deepseek-flash }',
    '    router: { provider: deepseek-official, model: deepseek-flash }',
    '    worker: { provider: deepseek-official, model: deepseek-flash }',
    '    clientGateway: { host: 127.0.0.1, port: 0 }', '',
  ].join('\n'))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|HOME|DISPLAY|XAUTHORITY|XDG_\w+|LANG|LC_\w+|USER|SHELL|TMPDIR|DBUS_SESSION_BUS_ADDRESS)$/u.test(key)))
  Object.assign(env, {
    DS_SUPERAGENT_HOME: join(folder, 'home'), DS_SUPERAGENT_SHELL_DATA: join(folder, 'shell'),
    ELECTRON_ENABLE_LOGGING: '1',
    DSH_HOME: join(folder, 'isolated'), DSH_TELEMETRY_DISABLED: '1', DS_SUPERAGENT_WORKSPACE: join(folder, 'workspace'),
    DS_SUPERAGENT_MOCK_MODEL: '1', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1', DEEPSEEK_API_KEY: randomUUID(),
  })
  record('launch Electron')
  const ports = Promise.withResolvers()
  child = spawn(requireApp('electron'), [appRoot, '--remote-debugging-port=0', '--inspect=127.0.0.1:0'], {
    env, cwd: appRoot, stdio: ['ignore', 'ignore', 'pipe'],
  })
  let devtoolsPort, mainSocket
  let diagnostics = 0
  child.once('error', ports.reject)
  child.once('exit', (code, signal) => {
    console.log('CC desktop exit', code, signal)
    ports.reject(new Error('Desktop exited before showing the product'))
  })
  createInterface({ input: child.stderr }).on('line', line => {
    const match = /^(DevTools|Debugger) listening on (ws:\/\/127\.0\.0\.1:(\d+)\/\S+)/u.exec(line)
    if (match) {
      if (match[1] === 'DevTools') devtoolsPort = Number(match[3])
      else mainSocket = match[2]
      if (devtoolsPort && mainSocket) ports.resolve()
    } else {
      const code = line.match(/ERR_[A-Z_]+|MODULE_NOT_FOUND|(?:Syntax|Reference|Type)Error|FATAL|No usable sandbox|Permission denied|cannot open shared object file|ENOENT|EACCES|Uncaught Exception|Cannot find (?:module|package) '[a-zA-Z@.0-9_/-]+'|failed to load|sandbox_linux|Failed to connect to the bus|[Aa]pp threw|[A-Za-z0-9_-]+\.mjs:\d+:\d+|Error in main|ERR_FAILED|[a-zA-Z_-]+\.cc:\d+/gu)
      if (code && diagnostics++ < 24) console.log('CC desktop diagnostic', code.slice(0, 4).join(' '))
    }
  })
  const timer = setTimeout(() => ports.reject(new Error('Desktop ports timed out')), 30000)
  await ports.promise.finally(() => clearTimeout(timer))
  record('wait for the product window')
  let previous
  await waitFor(async () => {
    if (child.exitCode !== null || child.signalCode) throw new Error('Desktop exited early')
    const response = await fetch('http://127.0.0.1:' + devtoolsPort + '/json/list', { signal: AbortSignal.timeout(2500) }).catch(() => null)
    const targets = response ? await response.json() : []
    const state = targets.map(target => target.type + ':' + target.url.split(':')[0]).join(',')
    if (previous !== state) console.log('CC targets', state || 'pending')
    previous = state
    return targets.some(target => target.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//u.test(target.url))
  }, 75000)
  main = new WebSocket(mainSocket)
  await once(main, 'open')
  console.log('CC runtime', await windowState('process.versions.electron'), process.platform,
    'Node', process.version, 'DSH', requireApp('./package.json').dependencies['@deepseek-ai/dsh'])
  record('attach to the product window')
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + devtoolsPort, { timeout: 30000 })
  page = await waitFor(() => browser.contexts()[0].pages().find(tab => /^http:\/\/(127\.0\.0\.1|localhost):/u.test(tab.url())))
  page.setDefaultTimeout(15000)
  page.on('pageerror', e => console.log('CC renderer exception', e.name))
  await page.bringToFront()
  await page.locator('.bt-main-composer[data-main-input-ready] #main-message:enabled').waitFor({ timeout: 60000 })
}
async function local(endpoint, data = {}) {
  const payload = endpoint === 'open' ? {} : { instanceId, ...data }
  return page.evaluate(async request => {
    const response = await fetch('api/product', { method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
    const json = await response.json()
    if (!response.ok || !json.ok) throw new Error(request.endpoint + ' failed ' + response.status + ' ' + json.error?.code)
    return json.value
  }, { endpoint, payload })
}
const command = (name, fields) => local(name, { commandId: randomUUID(), ...fields })
const worker = () => page.getByRole('button', { name: /^(Worker profiles|Worker 配置)$/u })
const focused = target => target.and(page.locator(':focus')).waitFor()
async function windowState(expression) {
  const setup = "const { BrowserWindow } = process.getBuiltinModule('module').createRequire(process.execPath)('electron'); "
    + "const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http://')); "
  const result = Promise.withResolvers()
  const id = ++sequence
  function receive(event) {
    const message = JSON.parse(event.data)
    if (message.id !== id) return
    if (message.error || message.result.exceptionDetails) result.reject(new Error('Main window evaluation failed'))
    else result.resolve(message.result.result.value)
  }
  const timer = setTimeout(() => result.reject(new Error('Main window evaluation timeout')), 10000)
  main.addEventListener('message', receive)
  main.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
    expression: '(() => { ' + setup + 'return ' + expression + ' })()', returnByValue: true, awaitPromise: true,
  } }))
  return result.promise.finally(() => { clearTimeout(timer); main.removeEventListener('message', receive) })
}
async function resize(width, zoom) {
  const minimum = await windowState('(win.setContentSize(' + width * zoom + ',' + 840 * zoom + '), '
    + 'win.webContents.setZoomFactor(' + zoom + '), win.getMinimumSize()[0])')
  assert.equal(minimum, 1000)
  await page.waitForFunction(({ width, zoom }) => innerWidth === width && Math.abs(devicePixelRatio - zoom) < 0.03, { width, zoom })
  console.log('CC window', { minimum, width, zoom })
}
async function language(locale, zoom) {
  record('appearance ' + locale)
  await resize(1320, 1)
  const selector = await openSettingsPart(code => page.evaluate(code), 'appearance', '[data-choice=language]')
  await selectChoice(page.locator(selector), locale)
  await page.locator('.bt-superagent-settings .bt-settings-close').press('Enter')
  await page.locator('.bt-superagent-settings').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: locale === 'en' ? 'Worker profiles' : 'Worker 配置', exact: true }).waitFor()
  await resize(1000, zoom)
}
async function capture(label, target) {
  await target.scrollIntoViewIfNeeded()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
  const bounds = await target.boundingBox()
  assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= 1001)
  await target.screenshot({ path: 'cc-main-' + label + '.png' })
}
async function profiles(locale, create) {
  record('profile ' + locale)
  const dialog = page.locator('.bt-worker-profiles')
  await worker().press('Enter')
  await dialog.locator('select').first().selectOption('1')
  if (create) {
    await dialog.getByRole('button', { name: 'New profile' }).press('Enter')
    await dialog.locator('input[required]').fill('Invoice review')
    await dialog.locator('textarea').fill(instructions)
    await dialog.locator('label').filter({ hasText: 'Invoice audit 2.1.0' }).locator('input').check()
    await dialog.locator('button[type=submit]').press('Enter')
    await dialog.locator('form').waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
    await focused(worker())
    await worker().press('Enter')
    await dialog.locator('select').first().selectOption('1')
    assert.ok((await dialog.textContent()).includes('2 · Invoice review'))
  } else {
    await dialog.locator('select').nth(1).selectOption({ label: 'Invoice review · v1' })
  }
  await dialog.getByRole('button', { name: /^(View and edit|查看并编辑|查看与编辑)$/u }).press('Enter')
  assert.equal(await dialog.locator('textarea').inputValue(), instructions)
  assert.ok(await dialog.locator('label').filter({ hasText: 'Invoice audit 2.1.0' }).locator('input').isChecked())
  assert.ok((await dialog.textContent()).includes('DSH'))
  await capture('profile-' + locale, dialog)
  await page.keyboard.press('Escape')
  await focused(worker())
  console.log('CC PASS #499 profile, second slot, instructions, Skill, DSH, Escape focus', locale)
}

async function showDetails(target) {
  const closedParent = target.locator('xpath=ancestor::details[not(@open)]').first()
  await target.waitFor({ state: 'attached' })
  for (let depth = 0; depth < 5 && await closedParent.count(); depth++) {
    await closedParent.locator(':scope > summary').press('Enter')
  }
  await target.waitFor()
}
async function inspectPlan(works, locale) {
  record('four work items ' + locale)
  const phases = []
  for (const work of works) {
    const row = page.locator('.bt-brief-item[data-work-item-id=' + JSON.stringify(work.brief.workItemId) + ']').first()
    const summary = row.locator(':scope > summary')
    await showDetails(summary)
    assert.equal(await row.getAttribute('data-ticket-id'), work.receipt.ticketId)
    assert.ok((await summary.textContent()).includes(work.brief.goal))
    const phase = await summary.locator('[data-phase]').getAttribute('data-phase')
    assert.ok(phase)
    phases.push(phase)
    if (work.brief.position !== 1) continue
    const facts = row.locator('.bt-brief-facts')
    await facts.waitFor()
    assert.equal(phase, 'waiting')
    const text = await facts.textContent()
    for (const word of [locale === 'en' ? 'Planned' : '已规划', locale === 'en' ? 'Waiting reason' : '等待原因',
      work.brief.workerProfile.profileId, work.control.assignment.environment.id]) assert.ok(text.includes(word), 'Missing work fact')
    await capture('work-' + locale, facts)
    await summary.press('Enter')
    await focused(summary)
  }
  console.log('CC PASS #494 one original plan, four item/ticket pairs, keyboard expansion, phases', locale, phases)
}
const questionFor = control => page.locator('.bt-main-questions [data-main-question=' + JSON.stringify(control.attention.id) + ']').first()
async function inspectQuestion(control, locale, environment) {
  record('capability request ' + locale)
  const question = questionFor(control)
  const header = question.locator('.bt-question-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.press('Enter')
  const words = locale === 'en' ? ['Not installed', 'Dependencies · node', 'Environment · ' + environment,
    'Permissions · Read files', 'Restart required · Yes', 'Decline for this work']
    : ['尚未安装', '依赖 · node', '执行环境 · ' + environment, '权限 · 读取文件', '需要重启 · 是', '仅本项工作拒绝']
  const decline = question.locator('.bt-question-option').filter({ hasText: words.at(-1) })
  await decline.waitFor()
  const text = await question.textContent()
  for (const word of ['Invoice audit', 'configured-catalog', '2.1.0', ...words]) assert.ok(text.includes(word), 'Missing ' + word)
  await capture('question-' + locale, question)
  await decline.press('Escape')
  await focused(header)
  assert.equal(await header.getAttribute('aria-expanded'), 'false')
  console.log('CC PASS #503 original question, missing Skill, catalog, version, dependency, environment, permission, restart, Escape focus', locale)
}
const status = () => page.evaluate(() => window.dsSuperagentApp.productClient.status())
const wake = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
async function hostMenu(label) {
  const trigger = page.locator('.bt-sidebar-tools .bt-host-connection').first()
  if (!await trigger.isVisible() || await trigger.evaluate(node => Boolean(node.closest('[inert]')) || node.getBoundingClientRect().right < 1)) {
    await page.locator('button[data-sidebar-toggle]:visible, [data-slot="shell.leading"] button:visible').first().click()
  }
  await trigger.press('ArrowDown')
  const menu = page.locator('.bt-host-menu:not([inert])')
  const details = menu.getByRole('menuitem', { name: /^(Connection details|连接详情)$/u })
  await focused(details)
  const text = await menu.getByRole('status').textContent()
  assert.ok(text.includes(instanceId) && text.includes(label), 'Wrong Host or grant')
  return { trigger, details, menu }
}
async function hostSession(locale, gateway, control) {
  record('Host menu keyboard and return focus ' + locale)
  const localLabel = locale === 'en' ? 'Local Host' : '本地 Host'
  const { trigger, details } = await hostMenu(localLabel)
  await details.press('ArrowDown')
  await page.keyboard.press('Escape')
  await focused(trigger)
  const dialog = page.locator('.bt-main-connect-dialog')
  async function openForm() {
    const localHost = await hostMenu(localLabel)
    await localHost.details.press('Enter')
    await focused(dialog.locator('.bt-settings-close'))
    await dialog.getByRole('button', { name: /^(Connect to Host|连接 Host)$/u }).press('Enter')
    await focused(page.locator('#product-host-address'))
  }
  await openForm()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await focused(trigger)
  const writer = await command('client-enroll', { label: 'Invoice editor ' + locale, capabilities: ['read', 'command'] })
  const reader = await command('client-enroll', { label: 'Invoice reader ' + locale, capabilities: ['read'] })
  const current = questionFor(control)
  const row = page.locator('.bt-brief-item[data-work-item-id=' + JSON.stringify(control.workItemId) + ']').first()
  async function connect(enrollment, allow) {
    record('desktop ' + (allow ? 'command' : 'read-only') + ' ' + locale)
    await openForm()
    await page.locator('#product-host-address').fill(gateway.url)
    await page.locator('#product-host-instance').fill(instanceId)
    await page.locator('#product-host-credential').fill(enrollment.token)
    record('submit Host connection')
    await dialog.locator('form button[type=submit]').press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    const remote = await status()
    assert.ok(remote.connected && remote.instanceId === instanceId)
    assert.equal(remote.capabilities.includes('command'), allow)
    await page.locator(allow ? '#main-message:enabled' : '#main-message:disabled').waitFor()
    await current.waitFor()
    await row.waitFor({ state: 'attached' })
    assert.equal(await row.getAttribute('data-ticket-id'), control.ticketId)
    record('verify connected Host question')
    const header = current.locator('.bt-question-header')
    if (await header.getAttribute('aria-expanded') !== 'true') await header.press('Enter')
    assert.equal(await current.locator('.bt-question-send').count(), allow ? 1 : 0)
    assert.equal(await worker().count(), 0)
    const label = allow ? (locale === 'en' ? 'Read and command' : '可读取和操作') : (locale === 'en' ? 'Read-only' : '只读')
    const host = await hostMenu(label)
    await capture((allow ? 'command-' : 'read-') + locale, host.menu)
    await host.details.press('Escape')
    return remote.client.id
  }
  async function disconnect() {
    const host = await hostMenu(locale === 'en' ? 'Read and command' : '可读取和操作')
    await host.details.press('Enter')
    await dialog.getByRole('button', { name: /^(Disconnect|断开)$/u }).press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    await worker().waitFor()
    assert.equal((await status()).connected, false)
  }
  const clientId = await connect(writer, true)
  await disconnect()
  assert.equal(await connect(writer, true), clientId)
  await disconnect()
  const readerId = await connect(reader, false)
  assert.notEqual(readerId, clientId)
  record('revoke read access ' + locale)
  await command('client-revoke', { clientId: readerId, reason: 'End of review.' })
  await wake()
  await current.waitFor({ state: 'detached' })
  await row.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.bt-brief-item, .bt-question, #main-message:enabled').count(), 0)
  const refused = await page.evaluate(async id => {
    try { await window.dsSuperagentApp.productClient.call('history', { instanceId: id }); return false }
    catch (error) { return /revoked/iu.test(error.message) }
  }, instanceId)
  assert.ok(refused)
  await page.evaluate(() => window.dsSuperagentApp.productClient.disconnect())
  await wake()
  await worker().waitFor()
  await current.waitFor()
  await command('client-revoke', { clientId, reason: 'End of review.' })
  console.log('CC PASS #500 #494 #499 #503 Electron loopback identity, command reconnect, original ticket and question, read-only, revocation clears cards and actions, keyboard focus', locale)
}

async function run() {
  await start()
  record('local Host setup')
  const binding = await local('open')
  instanceId = binding.instanceId
  const gateway = await local('client-gateway-status')
  assert.ok(gateway.enabled && gateway.instanceId === instanceId && gateway.addressType === 'loopback')
  const environment = (await local('directory-options')).default.environmentId
  const candidate = { kind: 'skill', name: 'Invoice audit', source: 'configured-catalog', version: '2.1.0', dependencies: ['node'] }
  const draft = await command('capability-request', { candidate, environment, purpose: 'Check totals.', permissions: ['read'], requiresRestart: true })
  await command('capability-request-review', { id: draft.id, expectedRevision: draft.revision, approved: true })
  const before = (await local('capability-list')).items.length
  await language('en', 1)
  await profiles('en', true)
  const [entry] = await local('worker-profile-list')
  assert.equal(entry.revision, 1)
  assert.equal(entry.profile.instructions, instructions)
  assert.deepEqual(entry.profile.skills, [draft.id])
  assert.equal((await local('history')).works.length, 0)
  record('submit to Main')
  await page.locator('#main-message').fill(requestText)
  await page.locator('.bt-main-submit:enabled').press('Enter')
  const works = await waitFor(async () => {
    lastHistory = await local('history')
    const list = lastHistory.works.slice().sort((a, b) => a.brief.position - b.brief.position)
    return list.length === 4 && list.every(work => work.receipt.ticketId) && list[1].control?.attention?.profileReview && list
  }, 60000)
  assert.equal(new Set(works.map(w => w.brief.id)).size, 1)
  assert.equal(new Set(works.map(w => w.brief.workItemId)).size, 4)
  assert.equal(new Set(works.map(w => w.receipt.ticketId)).size, 4)
  assert.deepEqual(works.map(w => w.brief.workerProfile?.profileId), [undefined, entry.id, undefined, undefined])
  const control = works[1].control
  assert.equal(control.attention.reason, 'missing')
  assert.equal(control.attention.profileReview.environment, environment)
  record('locate original Main question by its stored ID')
  await questionFor(control).waitFor()
  for (const locale of ['en', 'zh']) {
    if (locale === 'zh') {
      await language(locale, 1.25)
      await profiles(locale, false)
    }
    await inspectQuestion(control, locale, environment)
    await inspectPlan(works, locale)
    await hostSession(locale, gateway, control)
  }
  record('decline for one work')
  const question = questionFor(control)
  const header = question.locator('.bt-question-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.press('Enter')
  await question.locator('.bt-question-option').filter({ hasText: '仅本项工作拒绝' }).press('Enter')
  await question.locator('.bt-question-send:enabled').press('Enter')
  const rejected = await waitFor(async () => (await local('capability-request-list')).requests.find(row =>
    row.work?.attentionId === control.attention.id && row.decision === 'rejected'))
  assert.equal(rejected.work.workItemId, control.workItemId)
  assert.equal(rejected.work.ticketId, control.ticketId)
  assert.equal(rejected.stages.installation, 'blocked')
  assert.equal((await local('capability-list')).items.length, before)
  await waitFor(() => customRequests > 0 && ordinaryRequests > 0)
  console.log('CC PASS #503 #499 one refusal linked to the original item, installation blocked, inventory unchanged, model received J17', { ordinaryRequests, customRequests })
}
try {
  await run()
} catch (error) {
  process.exitCode = 1
  console.log('CC FAIL', stage, error.name, error.code, error.stack?.match(/cc-electron-once\.mjs:\d+:\d+/gu))
  const summary = error.message.split('\n')[0]
  if (!/token|credential|secret|cookie|password|https?:|authorization|key|DSH_HOME/iu.test(summary) && summary.length < 170) console.log('CC reason', summary)
  if (browser) console.log('CC windows', browser.contexts()[0]?.pages().map(tab => tab.url().split(':')[0]))
  if (page) console.log('CC DOM', await page.evaluate(() => ({ width: innerWidth, zoom: devicePixelRatio,
    active: document.activeElement?.className, input: Boolean(document.querySelector('#main-message:enabled')),
    dialogs: [...document.querySelectorAll('dialog[open], [role=dialog]')].map(node => node.className),
    question: document.querySelector('.bt-question')?.dataset.state, menu: Boolean(document.querySelector('.bt-host-menu')),
    rows: [...document.querySelectorAll('.bt-brief-phase')].map(node => node.dataset.phase),
    settings: Boolean(document.querySelector('.bt-superagent-settings')),
    errors: document.querySelectorAll('.bt-main-error').length })).catch(() => null))
  if (lastHistory) console.log('CC state', lastHistory.works.map(work => [work.status, work.control?.attention?.profileReview?.type]),
    lastHistory.messages.map(message => [message.role, message.status]))
} finally {
  const shutdown = setTimeout(() => process.exit(1), 20000)
  shutdown.unref()
  main?.close()
  if (browser?.isConnected()) {
    const session = await browser.newBrowserCDPSession()
    void session.send('Browser.close').catch(() => {})
    await Promise.race([browser.close().catch(() => {}), delay(2000, null, { ref: false })])
  }
  if (child && child.exitCode === null && !child.signalCode) {
    const exited = once(child, 'exit')
    await Promise.race([exited, delay(4000, null, { ref: false })])
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    await exited
  }
  server.closeAllConnections()
  server.close()
  await rm(folder, { recursive: true, force: true })
}
