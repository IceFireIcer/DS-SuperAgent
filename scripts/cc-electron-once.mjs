import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { openChoiceMenu, openSettingsPart } from '../app/scripts/packed-settings.mjs'
import { hostExecutable } from '../app/src/host-process.mjs'
import { RemoteProductClient } from '../app/src/remote-product-client.mjs'
import { sendMockReply } from '../superagent/dsh/dev/mock-llm.mjs'
import { previewAcceptanceReply, previewAlphaGoal, previewBetaGoal, previewParallel } from '../superagent/dsh/dev/preview-acceptance-model.mjs'
import { verifyPresets } from './cc-presets-once.mjs'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'Linux' || process.platform !== 'linux') {
  throw new Error('Use the Linux GitHub Actions Electron job.')
}
const appPath = fileURLToPath(new URL('../app', import.meta.url))
const executablePath = createRequire(new URL('../app/package.json', import.meta.url))('electron')
const { chromium } = createRequire(new URL('../superagent/package.json', import.meta.url))('playwright')
const root = await mkdtemp(join(tmpdir(), 'cc-board-'))
const presetsOnly = process.argv.includes('--presets')
const workspace = join(root, 'workspace')
const profile = join(root, 'home', 'superagent', 'profiles', 'ds-superagent')
const shellData = join(root, 'shell')
const stats = { requests: { main: 0, router: 0, worker: 0, auxiliary: 0 }, tools: {}, errors: 0 }
const producer = 'Create contract for Electron'
const consumer = 'Check dependent contract'
const readContract = 'Read the verified contract in this directory.'
const fixture = createServer(async (request, response) => {
  if (request.url.endsWith('/models')) return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [] }))
  if (!request.url.endsWith('/messages')) return response.writeHead(404).end()
  try {
    let raw = ''
    for await (const part of request) raw += part
    const body = JSON.parse(raw)
    const names = body.tools?.map(tool => tool.name) ?? []
    const role = names.includes('delegate_work') ? 'main' : names.includes('report_ready') ? 'worker'
      : names.some(name => /^(establish_work_plan|deliver_result|assign_worker|record_work_update|submit_plan_revision|acknowledge_attention_answer)/u.test(name)) ? 'router' : 'auxiliary'
    stats.requests[role]++
    const blocks = message => typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
    const prompts = body.messages.map(message => message.role === 'user'
      ? blocks(message).filter(part => part.type === 'text').map(part => part.text).join('\n').trim() : '')
    const index = prompts.findLastIndex((prompt, i) => prompt && !/^(You are repeating the exact same tool call|Repeated tool call detected:)/u.test(prompt)
      && !blocks(body.messages[i]).some(part => part.type === 'tool_result'))
    const text = prompts[index] ?? ''
    const step = body.messages.slice(index + 1).flatMap(blocks).filter(part => part.type === 'tool_result').length
    const id = randomUUID()
    const invoke = (name, input) => ({ type: 'tool_use', id, name, input })
    let block
    if (role === 'router' && names.includes('acknowledge_attention_answer')) {
      if (!step) block = invoke('acknowledge_attention_answer', {})
    } else if (role === 'router' && names.includes('submit_plan_revision')) {
      if (!step) block = invoke('submit_plan_revision', {})
    } else if (role === 'router') {
      const prompt = prompts.findLast(value => /Ready report:|Notification |Accepted original request:|requestedItems|Call record_work_update/u.test(value))
      block = await previewAcceptanceReply(body, prompt ?? text, id)
    } else if (role === 'main' && text.includes('Check the interface') && !step && !text.includes('[Work update]')) {
      block = invoke('delegate_work', { items: [
        { goal: consumer, constraints: readContract, acceptanceCriteria: 'Read contract.txt after it is available.',
          dependsOn: [{ ref: 'api', artifact: 'contract.txt', condition: 'available' }] },
        { goal: producer, ref: 'api', constraints: 'Write only contract.txt', acceptanceCriteria: 'bytes(contract.txt) = 8' },
      ] })
    } else if (role === 'worker' && prompts.some(text => text.includes('Goal:\n' + producer))) {
      const path = 'contract.txt'
      const revision = prompts.some(prompt => prompt.includes('third edition')) ? 3
        : prompts.some(prompt => prompt.includes('second edition')) ? 2 : 1
      const content = { 1: 'original', 2: 'temporary', 3: 'third!!!' }[revision]
      block = [invoke('write_file', { path, text: content }), invoke('read_file', { path }),
        invoke('run_shell', { command: 'node -e "if(require(\'node:fs\').statSync(\'contract.txt\').size !== ' + content.length + ') process.exit(1)"' }),
        invoke('report_ready', { result: 'Edition ' + revision + '.',
          evidence: 'Read the current file and measured ' + content.length + ' bytes.', artifacts: path })][step]
    } else if (role === 'worker' && prompts.some(text => text.includes('Goal:\n' + consumer))) {
      block = [invoke('read_file', { path: 'contract.txt' }), invoke('report_ready', { result: 'Contract checked.', evidence: readContract })][step]
    } else if (role === 'worker') block = await previewAcceptanceReply(body, text, id)
    else if (role === 'main' && stats.requests.main === 1 && prompts.some(prompt => prompt.includes(previewParallel))) {
      block = await previewAcceptanceReply(body, previewParallel, id)
    }
    if (block?.name) stats.tools[block.name] = (stats.tools[block.name] ?? 0) + 1
    sendMockReply(response, body, id, block ?? { type: 'text', text: 'Recorded.' })
  } catch {
    stats.errors++
    if (!response.headersSent) response.writeHead(500)
    response.end()
  }
})

let app
let browser
let mainInspector
let page
let step = 'initialize'
const check = (ok, message) => { if (!ok) throw new Error(message) }
const mark = label => { step = label; console.log('Electron ' + label, JSON.stringify(stats)) }
async function until(label, read, ms = 45_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const result = await read()
    if (result) return result
    await sleep(250)
  }
  throw new Error('Timeout ' + label)
}
const api = (endpoint, payload = {}) => page.evaluate(async ({ endpoint, payload }) => {
  const result = await (await fetch('/api/product', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, payload }) })).json()
  if (!result.ok) throw new Error('Product ' + endpoint + ' ' + result.error?.code)
  return result.value
}, { endpoint, payload })
const focus = locator => locator.evaluate(node => document.activeElement === node)
const press = selector => page.locator(selector).press('Enter')
async function choose(trigger, value) {
  if (await trigger.getAttribute('data-value') === value) return
  const menu = await openChoiceMenu(trigger)
  await menu.locator('[role=menuitemradio][data-value="' + value + '"]').press('Enter')
  await menu.waitFor({ state: 'hidden' })
  await until('choice', async () => await trigger.getAttribute('data-value') === value)
}
async function windowState(operation, value) {
  const socket = new WebSocket(mainInspector)
  const signal = AbortSignal.timeout(15_000)
  try {
    await once(socket, 'open', { signal })
    const expression = '(() => { const { BrowserWindow } = process.getBuiltinModule("module").createRequire(process.execPath)("electron");'
      + 'const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("http://127.0.0.1:"));'
      + 'return (' + operation + ')(win,' + JSON.stringify(value) + ') })()'
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
    for (;;) {
      const [response] = await once(socket, 'message', { signal })
      const packet = JSON.parse(response.data)
      if (packet.id !== 1) continue
      check(!packet.error && !packet.result.exceptionDetails, 'Electron main window evaluation')
      return packet.result.result.value
    }
  } finally {
    socket.close()
  }
}
async function presentation(language, zoom) {
  await windowState((window, factor) => {
    window.unmaximize()
    window.setContentSize(Math.round(1000 * factor), Math.round(800 * factor))
    window.webContents.setZoomFactor(factor)
    window.focus()
  }, zoom)
  await page.waitForFunction(() => innerWidth === 1000)
  await openSettingsPart(code => page.evaluate(code), 'appearance', '[data-choice=language]')
  const field = page.locator('.bt-superagent-settings [data-choice=language]')
  await choose(field, language)
  await press('.bt-superagent-settings .bt-settings-close')
  await page.locator('.bt-superagent-settings').waitFor({ state: 'hidden' })
  // Closing Settings returns focus to its opener on the next animation frame.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const actual = await windowState(window => window.webContents.getZoomFactor())
  check(Math.abs(actual - zoom) < 0.001, 'real zoom')
  console.log('Electron CSS 1000 language ' + language + ' zoom ' + actual)
}
async function start() {
  await access(hostExecutable(join(appPath, 'build', 'runtime')))
  await mkdir(profile, { recursive: true })
  await mkdir(workspace)
  await mkdir(shellData)
  await writeFile(join(shellData, 'tray-close-acknowledged'), '')
  const model = { provider: 'deepseek-official', model: 'deepseek-flash' }
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([{ id: 'superagent',
    config: { main: model, router: model, worker: model, clientGateway: { host: '127.0.0.1', port: 0 } } }]))
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:ELECTRON_RUN_AS_NODE$|DS_SUPERAGENT_|DS_BOT_|DSH_|DEEPSEEK_|NODE_OPTIONS$|NODE_PATH$)/iu.test(key)))
  Object.assign(env, { DS_SUPERAGENT_HOME: join(root, 'home'), DS_SUPERAGENT_SHELL_DATA: shellData,
    DSH_HOME: join(root, 'personal-dsh'), DS_SUPERAGENT_WORKSPACE: workspace, DSH_TELEMETRY_DISABLED: '1',
    DS_SUPERAGENT_MOCK_MODEL: '1', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + fixture.address().port + '/v1', DEEPSEEK_API_KEY: 'mock-key' })
  app = spawn(executablePath, [appPath, '--remote-debugging-port=0', '--inspect=127.0.0.1:0'], {
    cwd: appPath, env, stdio: ['ignore', 'ignore', 'pipe'],
  })
  let port
  createInterface({ input: app.stderr, crlfDelay: Infinity }).on('line', line => {
    const endpoint = /^(DevTools|Debugger) listening on (ws:\/\/127\.0\.0\.1:(\d+)\/\S+)/u.exec(line)
    if (endpoint?.[1] === 'DevTools') port = endpoint[3]
    if (endpoint?.[1] === 'Debugger') mainInspector = endpoint[2]
    const issue = /ERR_[A-Z_]+|MODULE_NOT_FOUND|(?:Syntax|Reference|Type)Error|No usable sandbox|lib[\w.-]+\.so[\d.]*: cannot open/iu.exec(line)
    if (issue) console.log('Electron startup diagnostic', issue[0])
  })
  const desktopRunning = () => check(app.exitCode === null && !app.signalCode, 'Desktop exited ' + (app.exitCode ?? app.signalCode))
  await until('Electron debugging ports', () => { desktopRunning(); return port && mainInspector }, 40_000)
  mark('waiting for desktop Host')
  await until('Electron product navigation', async () => {
    desktopRunning()
    const targets = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) })
      .then(response => response.json()).catch(() => [])
    return targets.some(target => target.type === 'page' && target.url.startsWith('http://127.0.0.1:'))
  }, 90_000)
  mark('connecting to original window')
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true })
  page = await until('original desktop window', () => {
    desktopRunning()
    return browser.contexts()[0]?.pages().find(item => item.url().startsWith('http://127.0.0.1:'))
  }, 100_000)
  page.setDefaultTimeout(25_000)
  await page.locator('.bt-main-composer[data-main-input-ready] #main-message').waitFor({ timeout: 65_000 })
  check(await page.evaluate(() => Boolean(window.dsSuperagentApp?.productClient)), 'desktop bridge')
  console.log('Electron ' + await windowState(() => process.versions.electron))
}

async function verify() {
  await presentation('en', 1)
  const binding = await api('open')
  const { instanceId, mainId } = binding
  const conversationId = binding.conversationId ?? 'main'
  const call = (endpoint, payload = {}) => api(endpoint, { instanceId, ...payload })
  const history = () => call('history', { conversationId, limit: 100 })
  const work = (page, goal) => page.works?.find(row => row.brief.goal === goal)
  const sent = (page, goal) => work(page, goal)?.progress?.deliveries.filter(row => row.state === 'sent').length === 1
  const board = (extra = {}) => call('work-board', { conversationId, scope: 'all', ...extra })
  const ready = () => page.locator('.bt-work-board[data-workbench-ready=work]').waitFor()
  const view = async index => { await page.locator('.bt-board-modes button').nth(index).press('Enter'); await ready() }
  const first = (await call('directory-options')).directories[0]
  check(first?.id, 'authorized directory')
  const branch = async label => {
    const project = await call('workspace-project-save', { commandId: 'project-' + label, expectedRevision: 0,
      name: 'Notes ' + label, environmentIds: [first.id] })
    const space = await call('workspace-save', { commandId: 'workspace-' + label, expectedRevision: 0, name: 'Research', projectIds: [project.id] })
    return { workspaceId: space.id, projectId: project.id, environmentId: first.id }
  }
  const selected = await branch('first')
  const secondary = await branch('second')
  const gateway = await call('client-gateway-status')
  check(gateway.enabled && gateway.addressType === 'loopback', 'isolated client gateway')
  const reader = await call('client-enroll', { commandId: 'viewer', label: 'Reader', capabilities: ['read'] })
  const connection = { instanceId, address: gateway.url, credential: reader.token }
  const readOnly = new RemoteProductClient()
  await readOnly.connect(connection)
  if (presetsOnly) {
    await presentation('zh', 1.25)
    try {
      await verifyPresets({ page, call, check, mark, presentation, readOnly, instanceId })
    } finally {
      readOnly.disconnect()
    }
    return
  }
  const draft = page.locator('#main-message')
  await draft.fill('Preserve my draft')
  check(await focus(draft), 'initial focus before ordinary notification')
  mark('parallel delegation through original Main')
  const admit = { ...selected, conversationId, commandId: 'parallel', text: previewParallel, waitFor: 'accepted' }
  const accepted = await call('send', admit)
  check((await call('send', admit)).messageId === accepted.messageId, 'same Main input')
  const waiting = await until('question and independent delivery', async () => {
    const state = await history()
    return work(state, previewAlphaGoal)?.control?.attention?.status === 'waiting' && sent(state, previewBetaGoal) && state
  }, 90_000)
  const a = work(waiting, previewAlphaGoal)
  const question = a.control.attention
  const questionId = 'question:' + question.id
  const notices = async () => (await call('decision-center', { notices: true })).notices.items.filter(row => row.kind === 'question')
  const notice = (await notices()).find(row => row.focusId === questionId)
  check(notice && (await notices()).filter(row => row.key === notice.key).length === 1, 'one question key')
  const readAddress = { instanceId, conversationId, workItemId: a.brief.workItemId, ticketId: a.receipt.ticketId,
    attentionId: question.id, attentionVersion: question.version }
  await readOnly.call('work-question-read', readAddress)
  check(work(await history(), previewAlphaGoal).control.attention.read === false, 'per-client unread owner')
  readOnly.disconnect()
  await page.locator('[data-notice-toggle]').waitFor({ timeout: 45_000 })
  check(await focus(draft) && await draft.inputValue() === 'Preserve my draft', 'ordinary notification kept draft and focus')
  await press('[data-notice-toggle]')
  const specific = page.locator('[data-notice-key="' + notice.key + '"]')
  await specific.waitFor()
  check(await specific.count() === 1, 'one live reminder')
  await page.keyboard.press('Escape')
  mark('same audience one notice, independent read and preserved focus')
  await call('send', { ...secondary, conversationId, commandId: 'dependencies', text: 'Check the interface', waitFor: 'accepted' })
  const done = await until('real dependencies and delivery', async () => {
    const state = await history()
    return sent(state, producer) && sent(state, consumer) && state
  }, 90_000)
  const source = work(done, producer)
  const target = work(done, consumer)
  const plan = { conversationId, mainId, workBriefId: target.brief.id }
  const all = await board({ limit: 1 })
  check(all.total === 4 && all.cursor && all.filters.workspaces.filter(([, name]) => name === 'Research').length === 2, 'two independent workspace IDs')
  const scoped = await board({ workspaceId: selected.workspaceId, projectId: selected.projectId, originConversationId: conversationId,
    status: 'waiting', source: 'main', deviceId: first.id, limit: 1 })
  check(scoped.total === 1 && scoped.items[0].id === a.brief.workItemId, 'six filters on correct question')
  const before = await board({ query: consumer, limit: 1 })
  const link = before.graph.branches[0].plan.links[0]
  check(link.available && link.workItemId === source.brief.workItemId && link.status === 'satisfied', 'dispatch proof outside filter')
  const peer = await board({ limit: 1, focusItem: link.workItemId })
  check(peer.items[0].ticketId === source.receipt.ticketId, 'cross-page location')
  mark('original contract available and delivered to its dependent')
  const revisionEvents = await reviseAndCheck()
  await presentBoard()

  async function reviseAndCheck() {
    const revise = (expectedRevision, reason) => call('work-plan-propose', { ...plan, commandId: 'revision-' + expectedRevision,
      expectedRevision, reason, items: [{ workItemId: source.brief.workItemId, dependencies: [], recheck: true }] })
    const second = await revise(1, 'Measure the second edition of the contract and keep every dependent branch on that version.')
    check(second.revision === 2 && second.impact.some(row => row.workItemId === target.brief.workItemId && row.scope === 'direct'),
      'revision records the direct consumer')
    mark('Router admitted second edition')
    await until('failed second edition holds downstream', async () => {
      const state = await board({ query: consumer, limit: 1 })
      const dependency = state.graph.branches[0]?.plan?.links[0]
      return dependency?.reported && !dependency.available && !dependency.passed && dependency.status === 'failed'
    }, 90_000)
    check(await readFile(join(workspace, 'contract.txt'), 'utf8') === 'temporary', 'second edition actual failed bytes')
    mark('second edition held downstream on a failed check')
    const firstConsumerCount = stats.tools.read_file
    const third = await revise(2, 'Repair the third edition to the original eight-byte contract and recheck downstream evidence.')
    check(third.revision === 3 && third.previousRevision === 2, 'replacement decision links its predecessor')
    mark('Router admitted third edition')
    await until('third edition releases consumer', async () => {
      const state = await history()
      return work(state, consumer)?.control?.ticketVersion === 3 && sent(state, consumer)
        && work(state, producer)?.control?.ticketVersion === 3 && sent(state, producer)
    }, 90_000)
    check(await readFile(join(workspace, 'contract.txt'), 'utf8') === 'third!!!', 'third edition actual file')
    check(stats.tools.read_file > firstConsumerCount, 'repair performs new authorized reads')
    const items = [{ ...plan, workItemId: source.brief.workItemId, ticketId: source.receipt.ticketId }]
    const timeline = await call('work-timeline', { items, limit: 100 })
    const reports = timeline.items.filter(row => row.kind === 'report')
    check([1, 2, 3].every(version => reports.some(row => row.directionVersion === version)), 'three report versions retained')
    check(timeline.items.some(row => row.kind === 'validation' && row.directionVersion === 2 && row.outcome === 'failed'),
      'second edition failed verification retained')
    const plans = timeline.items.filter(row => row.kind === 'plan-revision')
    check(plans.some(row => row.decision.revision === 2 && row.decision.reason.includes('second edition'))
      && plans.some(row => row.decision.revision === 3 && row.decision.reason.includes('third edition')), 'both plan decisions explain their reason')
    const ids = []
    let after
    do {
      const page = await call('work-timeline', { items, limit: 2, ...(after ? { after } : {}) })
      ids.push(...page.items.map(row => row.id))
      after = page.cursor
    } while (after)
    check(new Set(ids).size === ids.length && JSON.stringify(ids) === JSON.stringify(timeline.items.map(row => row.id)), 'stable timeline pages')
    const beforeReading = JSON.stringify(stats)
    for (const version of [1, 2, 3]) {
      const event = reports.find(row => row.directionVersion === version)
      check(event.checkpoint?.id, 'report has original checkpoint')
      const snapshot = await call('work-history', { items, at: event.checkpoint.at })
      check(snapshot.items[0].history.evidence.some(row => row.kind === 'work-checkpoint' && row.id === event.checkpoint.id),
        'report resolves its exact original source')
      const measurement = snapshot.timeline.items.find(row => row.kind === 'validation' && row.evidenceId === event.checkpoint.id)
      check(measurement?.outcome === (version === 2 ? 'failed' : 'passed'), 'historical verification uses original bytes')
    }
    check(JSON.stringify(stats) === beforeReading, 'reading old reports and decisions has no execution side effect')
    mark('three actual report versions, failed verification, replacement decisions and stable historical pages')
    return { items, reports, plans }
  }

  async function presentBoard() {
    await press('[data-page=work]')
    await ready()
    await choose(page.locator('[data-field=scope] button'), 'all')
    await ready()
    await press('.bt-board-filters button.bt-soft[aria-expanded]')
    await choose(page.locator('[data-field=workspaceId] button'), selected.workspaceId)
    await ready()
    await until('workspace filter', async () => await page.locator('.bt-work-board-item').count() === 2)
    const row = page.locator('[data-work-item-id="' + a.brief.workItemId + '"]')
    const current = row.locator('.bt-work-open')
    await current.press('Enter')
    await page.getByRole('button', { name: 'Open original message' }).press('Enter')
    await page.locator('[data-work-original], .bt-work-return button').first().press('Enter')
    await ready()
    if (await page.locator('.bt-work-detail').isVisible()) await page.getByRole('button', { name: 'Close details' }).press('Enter')
    check(await page.locator('[data-field=workspaceId] button').getAttribute('data-value') === selected.workspaceId, 'scope restored')
    await press('.bt-board-clear')
    await ready()
    await view(2)
    await page.locator('.bt-work-search').fill(consumer)
    await until('filtered dependent graph', async () => await page.locator('.bt-graph-branch').count() === 1)
    await press('[data-prerequisite]')
    await ready()
    const sourceButton = page.locator('.bt-graph-work[data-open-work="' + source.brief.workItemId + '"]')
    await sourceButton.waitFor()
    check(await focus(sourceButton), 'cross-filter jump focused original producer')
    await sourceButton.press('ArrowDown')
    const consumerButton = page.locator('.bt-graph-work[data-open-work="' + target.brief.workItemId + '"]')
    check(await focus(consumerButton), 'keyboard prerequisite order')
    await press('.bt-return-to-branch')
    await ready()
    check(await page.locator('.bt-work-search').inputValue() === consumer && await focus(consumerButton), 'filter and focus restored')
    await press('.bt-board-clear')
    await ready()
    mark('board jump, filter restoration, dependency order and focus')
    const baseline = JSON.stringify(stats)
    await page.locator('.bt-work-search').fill(source.brief.workItemId)
    await until('one producer branch', async () => await page.locator('.bt-graph-branch').count() === 1 && await sourceButton.isVisible())
    await view(3)
    await page.locator('.bt-timeline-tools button').nth(1).press('Enter')
    const versions = [revisionEvents.reports.find(event => event.directionVersion === 1),
      revisionEvents.reports.find(event => event.directionVersion === 2),
      revisionEvents.reports.find(event => event.directionVersion === 3),
      revisionEvents.plans.find(event => event.decision.revision === 3)]
    for (const expected of versions.toSorted((left, right) => left.at - right.at)) {
      await page.locator('.bt-timeline-tools').waitFor()
      const selector = '[data-timeline-event="' + expected.id + '"]'
      for (let index = 0; !await page.locator(selector).count() && index < 10; index++) {
        const next = page.getByRole('button', { name: 'Later events', exact: true })
        check(await next.isEnabled(), 'requested historical event appears on a timeline page')
        await next.press('Enter')
        await sleep(100)
      }
      await page.locator(selector).focus()
      await page.locator('[data-open-checkpoint="' + expected.checkpoint.id + '"]').press('Enter')
      const record = page.locator('[data-history-source=work-checkpoint]')
      await record.waitFor()
      check((await record.innerText()).includes(expected.checkpoint.id), 'opened exact version checkpoint')
      check(!await page.locator('.bt-work-board :is(.bt-question-send,.bt-work-stop)').count(), 'read-only evidence')
      await press('.bt-history-return')
      await until('current work revalidated', async () => await page.locator('.bt-work-board').getAttribute('data-history-locked') === null)
      await record.waitFor({ state: 'hidden' })
      await ready()
    }
    check(JSON.stringify(stats) === baseline, 'timeline did not request a model or tool call')
    await view(0)
    await page.locator('.bt-work-search').fill('')
    await until('all work after timeline', async () => await page.locator('.bt-work-board-item').count() === 4)
    await ready()
    await presentation('zh', 1.25)
    if (!await page.locator('.bt-work-board').isVisible()) await press('[data-page=work]')
    await ready()
    await view(2)
    await page.getByRole('button', { name: '顺序列表' }).waitFor()
    const link = page.locator('[data-condition=available]').first()
    check((await link.innerText()).includes('文件须可读取'), 'localized dependency condition')
    check(await link.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'wrapped dependency text')
    await view(0)
    mark('read-only historical checkpoint and localized relationship')
  }
  const aControl = page.locator('.bt-work-board-item[data-work-item-id="' + a.brief.workItemId + '"] [data-main-question]')
  await aControl.locator('.bt-question-option').filter({ hasText: 'Approve A' }).press('Enter')
  await aControl.locator('.bt-question-send').press('Enter')
  await until('A answered and sent', async () => sent(await history(), previewAlphaGoal), 90_000)
  check(await readFile(join(workspace, 'preview-alpha.txt'), 'utf8') === 'A approved and verified\n', 'original answer effect')
  const second = await readOnly.connect(connection)
  check(second.binding.mainId === mainId && work(second.history, previewAlphaGoal).control.attention.answerText === 'Approve A', 'answer across reconnect')
  const stale = await call('decision-center', { focusId: questionId, notice })
  check(stale.noticeStatus === 'resolved' && stale.resolved.answerText === 'Approve A' && !stale.items.length, 'old reminder retired')
  const replay = await api('work-answer', { ...readAddress, commandId: 'late', expectedGeneration: a.control.assignment.generation,
    expectedDirectionVersion: a.control.ticketVersion, text: 'Deny A' }).then(() => false, error => error.message.includes('ATTENTION_STALE'))
  check(replay, 'answered question rejects stale controls')
  const readPage = await readOnly.call('work-board', { instanceId, conversationId, scope: 'all', limit: 1 })
  check(readPage.items.length && !readPage.items[0].canChange && !readPage.graph.dependenciesAvailable, 'read-only client scope')
  const scope = { ...plan, instanceId, workItemId: target.brief.workItemId, ticketId: target.receipt.ticketId }
  await readOnly.call('work-detail', scope)
  mark('question answered once, second client read-only and replay rejected')
  const requestsBeforeRevocation = JSON.stringify(stats)
  await page.evaluate(value => window.dsSuperagentApp.productClient.connect(value).then(() => true), connection)
  await page.reload()
  await press('[data-page=work]')
  await ready()
  check(!await page.locator('[data-run-presets]').count(), 'read-only window has no editable presets')
  check(!await page.locator('.bt-work-board-item .bt-work-actions').count(), 'read-only window has no controls')
  await call('client-revoke', { commandId: 'remove-viewer', clientId: reader.client.id, reason: 'End read-only session.' })
  for (const [endpoint, payload] of [['work-detail', scope], ['work-board', { instanceId, conversationId, scope: 'all', limit: 1, after: readPage.cursor }],
    ['work-timeline', { instanceId, items: revisionEvents.items }],
    ['work-history', { instanceId, items: revisionEvents.items, at: revisionEvents.reports[0].checkpoint.at }]]) {
    check(await readOnly.call(endpoint, payload).then(() => false, error => error.code === 'CLIENT_REVOKED'), 'revoked ' + endpoint)
  }
  await until('client view cleared', async () => await page.locator('.bt-work-board-item').count() === 0)
  check(JSON.stringify(stats) === requestsBeforeRevocation, 'access changes do not dispatch')
  readOnly.disconnect()
  mark('revoked cursor and details inaccessible with zero added model or tool calls')
  check(!stats.errors, 'model protocol')
}

try {
  await start()
  await verify()
  console.log(presetsOnly ? 'PASS Electron run presets and settings permissions'
    : 'PASS Electron original Main decision, board, dependency, evidence, read-only and revocation')
} catch (error) {
  const ui = await page?.evaluate(() => ({ width: innerWidth, height: innerHeight, mode: document.querySelector('.bt-work-board')?.dataset.workView,
    locked: document.querySelector('.bt-work-board')?.dataset.historyLocked, history: !!document.querySelector('.bt-history-source'),
    timeline: document.querySelectorAll('[data-timeline-event]').length, conditions: document.querySelectorAll('[data-condition]').length,
    bodies: document.querySelectorAll('.bt-work-board-item').length, detail: !!document.querySelector('.bt-work-detail'),
    graph: document.querySelectorAll('.bt-graph-branch').length, active: document.activeElement?.className,
    questions: document.querySelectorAll('[data-main-question]').length, notifications: document.querySelectorAll('[data-notice-key]').length,
  })).catch(() => undefined)
  const safe = String(error.message).split('\n')[0].replace(/https?:\/\/\S+|sc1\.\S+/gu, '[redacted]').slice(0, 180)
  console.error('FAILED Electron ' + step, safe, error.stack?.match(/cc-electron-once[.]mjs:\d+:\d+/u)?.[0], JSON.stringify({ ui, stats }))
  process.exitCode = 1
} finally {
  if (app && app.exitCode === null && !app.signalCode) {
    const exit = once(app, 'exit')
    if (browser?.isConnected()) {
      void browser.newBrowserCDPSession().then(session => session.send('Browser.close')).catch(() => {})
      await Promise.race([exit, sleep(15_000, null, { ref: false })])
    }
    if (app.exitCode === null && !app.signalCode) app.kill('SIGKILL')
    await exit
  }
  await browser?.close().catch(() => {})
  fixture.closeAllConnections()
  fixture.close()
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
