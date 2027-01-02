// Check a packaged app: process an image with its sharp, then start Main on throwaway folders with the mock model,
// send a message, wait for the reply, then close the window the way a user does: the window hides
// and the app goes on. The window comes back when the app is started again, and the app ends the
// way the tray's Quit ends it. Fails on a page error or a non-zero exit.
// Usage: node scripts/check-packed.mjs [app executable or AppImage] [screenshot.png | --coexistence | --controls | --classic | --first-model | --upgrade-to next executable | --upgrade-with NSIS installer | --update-feed folder next-app.asar]
// The executable defaults to the one that `npm run pack` or `npm run dist` writes into dist-pack/.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { connect } from 'node:net'
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { hostExecutable } from '../src/host-process.mjs'
import { PRODUCT_NAME, PRODUCT_SLUG } from '../src/product.mjs'
import { isNewer } from '../src/updates.mjs'
import {
  previewAlphaGoal, previewAlphaQuestion, previewBetaGoal, previewMainOnly, previewParallel,
  previewPath, previewPathApproval, previewPathDenial, previewPathGoal, previewPathQuestion, previewPathRetryQuestion,
} from '../../superagent/dsh/dev/preview-acceptance-model.mjs'
import { t55Question, t55Request, t55SlowReply } from '../../superagent/dsh/dev/t55-controls-model.mjs'
import { integrationBudget } from '../../superagent/test/integration-budget.mjs'
import { checkPackedP0, checkPackedModelSetup } from './check-packed-p0.mjs'
import { checkPackedWorkbench } from './check-packed-workbench.mjs'
import { captureApplicationScreenshots, captureInitialMainScreenshot, checkPackedVisuals } from './check-packed-visuals.mjs'
import { launchPacked } from './packed-debug.mjs'
import { openSettingsPart } from './packed-settings.mjs'
import { fileUpdateFeed } from './update-fixture-feed.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const [given, option, nextExecutable, nextPayload] = process.argv.slice(2)
const installUpgrade = option === '--upgrade-with'
const updateFeed = option === '--update-feed'
const rollback = option === '--rollback'
const verifyWindowsUpdate = updateFeed || (rollback && process.platform === 'win32')
const upgrade = option === '--upgrade-to' || installUpgrade || updateFeed
const workbench = !option && process.env.DESKTOP_WORKBENCH_DIR
const controls = option === '--controls' || Boolean(workbench) || rollback
const classic = option === '--classic'
const coexistence = option === '--coexistence'
const firstModel = option === '--first-model'
const preview = option === '--preview'
const shotFile = upgrade || controls || classic || coexistence || firstModel || preview ? undefined : option
const executable = given || packedExecutable()
const appImage = process.platform === 'linux' && executable.endsWith('.AppImage')
const mainPrompt = 'packaged app check'
const mainReply = `收到：${mainPrompt}`
const rollbackPrompt = 'Check the desktop after both deliveries'
const writableMainInput = '.bt-main-composer[data-main-input-ready] #main-message:enabled:not([readonly])'
const candidateSha = process.env.RELEASE_CANDIDATE_SHA || process.env.GITHUB_SHA

if (coexistence && process.platform !== 'win32') throw new Error('The coexistence check targets the Windows unpacked app.')
if (upgrade && (!nextExecutable || !existsSync(nextExecutable))) {
  console.error('check-packed: the next build is missing')
  process.exit(2)
}
if (installUpgrade) {
  const installed = realpathSync.native(dirname(resolve(executable)))
  const root = dirname(installed)
  if (process.platform !== 'win32' || basename(installed) !== 'program' || !basename(root).startsWith('ds-superagent-t55-install-')
    || dirname(root) !== realpathSync.native(tmpdir())) {
    throw new Error('Run --upgrade-with only on the temporary Windows installation prepared for T55.')
  }
}
if (rollback && (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
  || !candidateSha || !process.env.NEXT_VERSION)) throw new Error('Rollback checks require the hosted workbench installation.')
if (verifyWindowsUpdate && (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || !nextPayload || !existsSync(nextPayload))) {
  throw new Error('Run --update-feed with the installed Windows fixture, update feed and next app.asar on a GitHub Actions runner.')
}

function packedExecutable() {
  const out = join(root, 'dist-pack')
  if (process.platform === 'win32') return join(out, 'win-unpacked', `${PRODUCT_NAME}.exe`)
  // executableName in electron-builder.yml.
  if (process.platform === 'linux') return join(out, 'linux-unpacked', PRODUCT_SLUG)
  const dir = ['mac-arm64', 'mac'].find(name => existsSync(join(out, name))) ?? 'mac'
  return join(out, dir, `${PRODUCT_NAME}.app`, 'Contents', 'MacOS', PRODUCT_NAME)
}

if (!existsSync(executable)) {
  console.error(`check-packed: no app at ${executable}. Run npm run pack first.`)
  process.exit(2)
}

// The Office payload sits next to the asar as extraResources, and the LibreOffice Kit CLI is a
// plain file in the unpacked tree; without them the app's Office skills and tools cannot run.
function checkResources(executable) {
  const resources = process.platform === 'darwin' ? join(dirname(executable), '..', 'Resources') : join(dirname(executable), 'resources')
  const windows = process.platform === 'win32'
  const unpacked = process.platform === 'linux' ? 'app' : 'app.asar.unpacked'
  const cuaPlatform = windows ? `win32-${process.arch}-msvc` : process.platform === 'linux' ? `linux-${process.arch}-gnu` : `darwin-${process.arch}`
  const required = [
    'primary-runtime/runtime.json',
    join('primary-runtime', 'dependencies', 'python', ...(windows ? ['python.exe'] : ['bin', 'python3'])),
    join('primary-runtime', 'dependencies', 'node', 'bin', windows ? 'node.exe' : 'node'),
    join('office-skills', 'office', 'SKILL.md'),
    join(unpacked, 'node_modules', '@deepseek-ai', 'libreoffice-kit', 'lib', 'cli.js'),
    join(unpacked, 'node_modules', 'ds-superagent', 'dsh', 'office.js'),
    join('node_modules', '@trycua', 'cua-driver', 'dist', 'index.js'),
    join('node_modules', '@trycua', `cua-driver-${cuaPlatform}`, 'package.json'),
    join('node_modules', '@ubjs', 'node', 'package.json'),
  ]
  const missing = required.filter((entry) => !existsSync(join(resources, entry)))
  if (missing.length > 0) throw new Error(`missing from ${resources}:\n  ${missing.join('\n  ')}`)
}

const work = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), 'ds-superagent-packed-')))
const mockLog = join(work, 'mock.log')
const previewWorkspace = join(work, 'workspace')
const previewExternalDir = join(work, 'external')
const previewExternalFile = join(previewExternalDir, 'preview-note.txt')
mkdirSync(join(work, 'home'))
mkdirSync(join(work, 'shell'))
// CDP cannot answer the native first-close dialog. The notice has its own tests; this check
// exercises hiding and reopening a window after the user has acknowledged it.
writeFileSync(join(work, 'shell', 'tray-close-acknowledged'), '')
const children = []

function stopChildren() {
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    // On Windows a plain kill ends only the main process; /T takes the Host and Electron's helpers along.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    else child.kill()
  }
}

function cleanup() {
  stopChildren()
  feed?.close()
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
}

function operationCodes() {
  const log = join(work, 'shell', 'logs', 'operations.jsonl')
  let lines
  try { lines = readFileSync(log, 'utf8').split(/\r?\n/u) } catch { return [] }
  return lines.filter(Boolean).slice(-12).flatMap(line => {
    try {
      const { code } = JSON.parse(line)
      return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/u.test(code) ? [code] : []
    } catch { return [] }
  })
}

// An app that hangs, for example behind its error box, must not hold up CI.
const watchdogMinutes = integrationBudget(8, upgrade || rollback ? 45 : 24)
const watchdog = setTimeout(() => {
  console.error(`check-packed: FAILED: gave up after ${watchdogMinutes} minutes`)
  try { cleanup() } finally { process.exit(1) }
}, watchdogMinutes * 60_000).unref()

// Run from inside this checkout, the app would find a module that the build left out in the
// checkout's own node_modules, so the check runs a copy of the app from the throwaway folder.
function outsideCheckout(file) {
  const fromCheckout = relative(resolve(root, '..'), file)
  if (fromCheckout.startsWith('..') || isAbsolute(fromCheckout)) return file
  if (appImage) {
    const installed = join(mkdtempSync(join(work, 'program-')), basename(file))
    cpSync(file, installed)
    return installed
  }
  const appDir = process.platform === 'darwin' ? resolve(file, '..', '..', '..') : dirname(file)
  const copy = mkdtempSync(join(work, 'program-'))
  const installed = join(copy, basename(appDir))
  cpSync(appDir, installed, { recursive: true, verbatimSymlinks: true })
  console.log('check-packed: copied the package outside the checkout')
  return join(installed, relative(appDir, file))
}

function appImageContents(app) {
  const result = spawnSync(app, ['--appimage-extract'], { cwd: work, stdio: ['ignore', 'ignore', 'inherit'], timeout: integrationBudget(60_000) })
  if (result.error || result.status !== 0) throw new Error('The AppImage could not extract its packaged payload.', { cause: result.error })
  return join(work, 'squashfs-root', PRODUCT_SLUG)
}

async function checkSharp(app, launched) {
  const resources = process.platform === 'darwin' ? resolve(app, '..', '..', 'Resources') : join(dirname(app), 'resources')
  const linux = process.platform === 'linux'
  const script = `
    const assert = require('node:assert/strict')
    const { createHash } = require('node:crypto')
    const { createRequire } = require('node:module')
    const { readFileSync } = require('node:fs')
    const { join } = require('node:path')
    ${linux ? "assert.equal(process.versions.electron, undefined, 'Linux image processing must not run in Electron')" : ''}
    const appPath = ${JSON.stringify(join(resources, linux ? 'app' : 'app.asar'))}
    const appRequire = createRequire(join(appPath, 'package.json'))
    const { dependencies } = appRequire('./package.json')
    const { OPTIONAL_BUNDLES, ON_DEMAND_BUNDLES, HIDDEN_BUNDLES, DESKTOP_ONLY_BUNDLES } = appRequire('@deepseek-ai/dsh-official-bundles')
    const exclusions = {}
    for (const name of OPTIONAL_BUNDLES) {
      assert.equal(dependencies[name], dependencies['@deepseek-ai/dsh'], name)
      const { version, dsh } = appRequire(name + '/package.json')
      assert.equal(version, dependencies[name], name)
      assert.ok(readFileSync(appRequire.resolve(name + dsh.bundle.patch.slice(1))).length, name)
      if (HIDDEN_BUNDLES.has(name)) exclusions[name] = 'internal'
      else if (dsh.bundle.listedByDefault === false) exclusions[name] = 'hidden until selected'
      else if (dsh.bundle.platforms && !dsh.bundle.platforms.includes(process.platform)) exclusions[name] = 'unsupported on ' + process.platform
    }
    for (const name of ON_DEMAND_BUNDLES) assert.ok(!Object.hasOwn(dependencies, name), name)
    console.log('check-packed: ' + JSON.stringify({ optionalBundles: OPTIONAL_BUNDLES.length, exclusions,
      desktopOnly: [...DESKTOP_ONLY_BUNDLES], onDemand: ON_DEMAND_BUNDLES }))
    for (const asset of ['status-window.css', 'mica.css', 'fonts.css', 'preload.cjs']) {
      assert.ok(readFileSync(join(appPath, 'src', asset)).length > 0, 'packaged desktop asset: ' + asset)
    }
    const sharp = appRequire('sharp')
    ;(async () => {
      const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#ff0000' } }).png().toBuffer()
      const { data, info } = await sharp(image).resize(2, 2).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      assert.equal(info.width, 2)
      assert.equal(info.height, 2)
      assert.deepEqual([...data], Array.from({ length: 4 }, () => [255, 0, 0]).flat())
      const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
      console.log('check-packed: ' + JSON.stringify({ package: {
        version: appRequire('./package.json').version, platform: process.platform, arch: process.arch,
        dshVersion: appRequire('@deepseek-ai/dsh/package.json').version, pluginVersion: appRequire('ds-superagent/package.json').version,
        clientSha256: sha256(readFileSync(appRequire.resolve('ds-superagent/client'))),
      }}))
      console.log('check-packed: sharp image processing passed (libvips ' + sharp.versions.vips + ')')
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `
  // Use the Host's runtime and dependencies outside the checkout, not the CI runner's Node.
  const result = spawnSync(linux ? hostExecutable(resources) : app, ['-e', script], {
    cwd: work, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: '' },
    encoding: 'utf8', timeout: integrationBudget(30_000),
  })
  if (result.error || result.status !== 0) throw new Error(`packaged sharp failed (exit ${String(result.status)}, signal ${String(result.signal)}): ${result.error?.message ?? ''}\n${result.stderr ?? ''}`)
  if (candidateSha) {
    const candidate = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
    assert.equal(candidate.stdout?.trim(), candidateSha, 'the package probe must run from the candidate checkout')
    const client = spawnSync('git', ['show', 'HEAD:superagent/dsh/client.js'], { cwd: root, maxBuffer: 8 * 1024 * 1024 })
    assert.ifError(client.error)
    assert.equal(client.status, 0, 'read the candidate client bundle from Git')
    const expectedClient = createHash('sha256').update(client.stdout).digest('hex')
    const identity = result.stdout.split(/\r?\n/u).find(line => line.startsWith('check-packed: {"package":'))
    assert.equal(JSON.parse(identity?.slice('check-packed: '.length) ?? '{}').package?.clientSha256, expectedClient,
      'the package must contain the candidate client bundle')
  }
  console.log(result.stdout.trim())
  const payload = appImage ? launched : linux ? app : join(resources, 'app.asar')
  console.log(`check-packed: ${JSON.stringify({ candidate: candidateSha, payload: basename(payload), sha256: await fingerprint(payload) })}`)
}

async function fingerprint(payload) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(payload)) hash.update(chunk)
  return hash.digest('hex')
}

function startMock() {
  const mock = spawn(process.execPath, [join(root, '..', 'superagent', 'dsh', 'dev', 'mock-llm.mjs')], {
    env: { ...process.env, MOCK_PORT: '0', MOCK_LOG: mockLog, MOCK_T55_CONTROLS: controls || classic ? '1' : '0',
      MOCK_CLASSIC_ROUND_TRIP: classic ? '1' : '0', MOCK_PREVIEW_ACCEPTANCE: preview ? '1' : '0',
      PREVIEW_EXTERNAL_FILE: previewExternalFile },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  children.push(mock)
  return new Promise((done, reject) => {
    let text = ''
    mock.stdout.setEncoding('utf8')
    mock.stdout.on('data', (chunk) => {
      text += chunk
      const url = /http:\/\/127\.0\.0\.1:\d+\/v1/u.exec(text)?.[0]
      if (url) done(url)
    })
    mock.once('exit', (code) => { reject(new Error(`check-packed: the mock model stopped (exit ${String(code)})`)) })
  })
}

async function appPage(port, deadline, main = false, child) {
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error('The app exited before its window appeared.')
    try {
      const targets = await (await fetch(`http://127.0.0.1:${String(port)}/json/list`, { signal: AbortSignal.timeout(integrationBudget(1000)) })).json()
      const page = targets.find(target => main ? target.type === 'node' : target.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//u.test(target.url))
      if (page) return page
    } catch {
      // The debugging port is not listening yet.
    }
    await sleep(500)
  }
  throw new Error('the app window did not appear')
}

// The Host goes on while the window is hidden: its port answers.
async function hostAlive() {
  const { port } = JSON.parse(readFileSync(join(work, 'shell', 'host-port.json'), 'utf8'))
  await new Promise((done, reject) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => { socket.destroy(); done() })
    socket.once('error', reject)
  })
}

// The tray's Quit ends the app. The check cannot click the tray icon, so it asks the browser
// target of the debugging port to close, which ends the app gracefully.
async function browserClose(port) {
  const version = await (await fetch(`http://127.0.0.1:${String(port)}/json/version`)).json()
  const socket = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise((done, reject) => {
    socket.addEventListener('open', done, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
  socket.close()
}

async function waitForDownloadedUpdate(cdp, version, feed) {
  const deadline = Date.now() + integrationBudget(5 * 60_000)
  while (Date.now() < deadline) {
    const result = await cdp.call('Runtime.evaluate', { expression: 'window.dsSuperagentApp.updates.state()',
      returnByValue: true, awaitPromise: true })
    const update = result.result?.value
    if (update?.phase === 'failed') throw new Error('The app reported a failed update download.')
    if (update?.phase === 'downloaded' && update.version === version) {
      assert.ok(feed.served.includes('latest.yml'), 'the update must come from the isolated feed')
      assert.ok(feed.served.includes(`DS-SuperAgent-${version}-win-x64.exe`), 'the installed app must download the fixture installer')
      console.log(`check-packed: ${JSON.stringify({ downloadedUpdate: version, files: feed.served })}`)
      return
    }
    await sleep(250)
  }
  throw new Error('The app did not download the update from the isolated feed.')
}

function devtools(url, problems) {
  const socket = new WebSocket(url)
  const pending = new Map()
  let next = 1
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.method === 'Runtime.exceptionThrown') problems.push(`exception: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      const text = message.params.args.map(arg => arg.value ?? arg.description).join(' ')
      if (!text.includes('active Service "sessionController" is unavailable')) problems.push(`console.error: ${text}`)
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      const entry = message.params.entry
      const optionalFileManagerIcon = process.platform === 'linux' && entry.source === 'network'
        && entry.text === 'Failed to load resource: the server responded with a status of 404 (Not Found)'
        && /^http:\/\/127\.0\.0\.1:\d+\/open-in-app\/icon\/filemanager$/u.test(entry.url ?? '')
      if (optionalFileManagerIcon) console.log('check-packed: DSH uses the generic Linux file manager icon')
      else if (!(entry.url?.includes('/api/session/') && entry.text.includes('403'))) problems.push(`log: ${entry.text} ${entry.url ?? ''}`)
    }
    const entry = pending.get(message.id)
    if (entry === undefined) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(message.error.message))
    else entry.resolve(message.result)
  })
  const opened = new Promise((done, reject) => {
    socket.addEventListener('open', done, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  const call = (method, params = {}, timeout = 30_000) => new Promise((done, reject) => {
    const id = next++
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`the window did not answer ${method}`))
    }, integrationBudget(timeout))
    const settle = action => (value) => { clearTimeout(timer); action(value) }
    pending.set(id, { resolve: settle(done), reject: settle(reject) })
    socket.send(JSON.stringify({ id, method, params }))
  })
  return { opened, call, close: () => { socket.close() } }
}

// mica.css styles DSH's own page, which can change with a DSH upgrade; every rule must still
// find an element, on every platform, so the change shows here and not as a broken window.
const micaCss = readFileSync(join(root, 'src', 'mica.css'), 'utf8')

async function checkCoexistence(cdp) {
  const evaluate = async expression => {
    const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error('The isolated product page did not complete its coexistence check.')
    return result.result.value
  }
  const waitFor = async (expression, label) => {
    const end = Date.now() + integrationBudget(30_000)
    while (Date.now() < end) {
      if (await evaluate(`Boolean(${expression})`)) return
      await sleep(200)
    }
    throw new Error(`The product page did not show ${label}.`)
  }
  await cdp.call('Runtime.enable')
  await cdp.call('Log.enable')
  await waitFor("document.querySelector('#main-message')", 'the Main conversation')
  assert.equal(await evaluate(`(() => {
    if (window !== window.top || !location.origin.startsWith('http://127.0.0.1:')) return false;
    const keys = ['ds-bot:theme', 'ds-bot:appearance', 'ds-bot:prefs', 'ds-bot:notify'];
    const get = Storage.prototype.getItem;
    let accesses = 0;
    for (const area of [localStorage, sessionStorage]) for (const key of keys) area.setItem(key, 'coexistence-sentinel');
    for (const method of ['getItem', 'setItem', 'removeItem', 'clear']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (key, ...args) {
        if (method === 'clear' || typeof key === 'string' && key.startsWith('ds-bot:')) accesses++;
        return Reflect.apply(original, this, method === 'clear' ? [] : [key, ...args]);
      };
    }
    window.__coexistenceProbe = () => ({ accesses, unchanged: [localStorage, sessionStorage]
      .every(area => keys.every(key => get.call(area, key) === 'coexistence-sentinel')) });
    return true;
  })()`), true)
  await evaluate("[...document.querySelectorAll('[role=dialog] button')].find(node => /^(Continue|继续)$/u.test(node.textContent.trim()))?.click()")
  await openSettingsPart(evaluate, 'memory', '.bt-product-memory')
  await openSettingsPart(evaluate, 'presets', '.bt-product-presets')
  await openSettingsPart(evaluate, 'preparations', '.bt-product-preparations')
  await openSettingsPart(evaluate, 'supervision', '.bt-product-supervision')
  await openSettingsPart(evaluate, 'feedback', 'a[href$="/issues/new"]')
  const about = await openSettingsPart(evaluate, 'about')
  await waitFor(`document.querySelector(${JSON.stringify(about)})?.innerText.includes('DS SuperAgent')`, 'product branding in About')
  assert.deepEqual(await evaluate('window.__coexistenceProbe()'), { accesses: 0, unchanged: true })
  assert.equal(await evaluate(`typeof window.dsSuperagentApp?.dataLocation === 'function'
    && ['dsBotApp', 'dshDesktop', 'dshBot', 'dshBotQueue'].every(name => window[name] === undefined)`), true)
  await evaluate("document.querySelector('.bt-settings-close')?.click()")
  await waitFor("!document.querySelector('.bt-superagent-settings')", 'Settings to close')
  console.log('check-packed: product Settings, desktop bridge and legacy renderer storage isolation passed')
}

async function chat(cdp) {
  const evaluate = async expression => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value
  const until = async (expression, label, ms = 120_000) => {
    const end = Date.now() + integrationBudget(ms)
    while (Date.now() < end) {
      if (await evaluate(`Boolean(${expression})`)) return
      await sleep(250)
    }
    throw new Error(`timed out waiting for ${label}`)
  }
  // DSH shows a preview notice once per profile; it would keep the focus away from the composer.
  const dismissNotice = () => evaluate("[...document.querySelectorAll('[role=dialog] button')].find(node => /^(Continue|继续)$/u.test(node.textContent.trim()))?.click()")
  const text = needle => `document.body.innerText.includes(${JSON.stringify(needle)})`
  await cdp.call('Runtime.enable')
  await cdp.call('Log.enable')
  await until("document.querySelector('#main-message')", 'the Main conversation')
  const instanceId = await waitForLocalEnvironment(cdp)
  const stale = await evaluate(`(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(${JSON.stringify(micaCss)})
    const selectors = rules => Array.from(rules).flatMap(rule => rule.selectorText ? [rule.selectorText] : selectors(rule.cssRules ?? []))
    return selectors(sheet.cssRules).filter(rule => !rule.split(',').some(selector =>
      document.querySelector(selector.trim().replace(/::(?:before|after)$/, '')) !== null))
  })()`)
  if (stale.length > 0) throw new Error(`src/mica.css no longer matches DSH's page: ${stale.join(' | ')}`)
  await dismissNotice()
  // Click the composer through the input pipeline. A bare focus() is not enough where no window
  // manager gives the window focus (xvfb in CI): the text and the Enter would go nowhere.
  const writableInput = JSON.stringify(writableMainInput)
  const box = `document.querySelector(${writableInput})`
  const focusCheck = `document.activeElement?.matches(${writableInput})`
  // Notices and renders can cover the field between round trips; click only where it is on top.
  const probe = `(() => {
    const el = ${box}
    if (el === null) return null
    const rect = el.getBoundingClientRect()
    for (const part of [0.5, 0.25, 0.75, 0.1, 0.9]) {
      const point = { x: rect.x + rect.width * part, y: rect.y + rect.height / 2 }
      const hit = document.elementFromPoint(point.x, point.y)
      if (hit === el || (hit !== null && el.contains(hit))) return { x: point.x, y: point.y }
    }
    return null
  })()`
  try {
    const deadline = Date.now() + integrationBudget(30_000)
    while (Date.now() < deadline && !(await evaluate(`Boolean(${focusCheck})`))) {
      await dismissNotice()
      const point = await evaluate(probe)
      if (point) {
        await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 })
        await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 })
        await sleep(300)
      } else await sleep(250)
    }
    if (!(await evaluate(`Boolean(${focusCheck})`))) throw new Error('timed out waiting for the writable, focused Main composer')
    await cdp.call('Input.insertText', { text: mainPrompt })
    await until(`${focusCheck} && ${box}?.value === ${JSON.stringify(mainPrompt)} &&
      document.querySelector('.bt-main-composer[data-main-input-ready] button[type="submit"]:enabled')`, 'a focused, sendable Main draft', 10_000)
    for (const type of ['keyDown', 'keyUp']) await cdp.call('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await until(text(mainReply), 'the visible Main reply')
    await sleep(1000)
  } finally {
    console.log(`check-packed: ${JSON.stringify({ mainSend: await mainSendEvidence(cdp, instanceId) })}`)
  }
}

async function mainSendEvidence(cdp, instanceId) {
  const result = await cdp.call('Runtime.evaluate', {
    expression: `(${inspectMainSend.toString()})(${JSON.stringify(instanceId)}, ${JSON.stringify(mainPrompt)}, ${JSON.stringify(mainReply)}, ${integrationBudget(2500)})`,
    returnByValue: true, awaitPromise: true,
  }, 4000).catch(() => undefined)
  let mockPrompt = 'unavailable'
  try {
    const records = readFileSync(mockLog, 'utf8').split(/\r?\n/u)
    mockPrompt = records.some(line => {
      try { return JSON.parse(line)?.reply?.startsWith(mainReply) === true } catch { return false }
    }) ? 'seen' : 'not-seen'
  } catch (error) {
    if (error.code === 'ENOENT') mockPrompt = 'not-seen'
  }
  return { mockPrompt, renderer: result?.result?.value?.renderer ?? 'unavailable', history: result?.result?.value?.history ?? 'unavailable' }
}

async function inspectMainSend(instanceId, prompt, reply, timeout) {
  const form = document.querySelector('.bt-main-composer')
  const field = form?.querySelector('#main-message')
  const flow = document.querySelector('[data-chat-flow]')
  const flowText = flow?.innerText ?? ''
  const renderer = {
    visibility: document.visibilityState, windowFocused: document.hasFocus(), composerFocused: Boolean(field && document.activeElement === field),
    composerReady: Boolean(form?.hasAttribute('data-main-input-ready')),
    composerWritable: Boolean(field && !field.disabled && !field.readOnly), fixtureDraft: field?.value === prompt,
    composerError: Boolean(form?.querySelector('[role="alert"]')), sendEnabled: Boolean(form?.querySelector('button[type="submit"]:enabled')),
    nativeHistoryPresent: Boolean(flow), nativeHistoryLoading: /^(?:Loading history…|载入历史…)$/mu.test(flowText),
    nativeHistoryError: /^(?:Failed to load history:|载入历史失败)/mu.test(flowText),
    fixtureInputInNativeHistory: flowText.split('\n').some(line => line.trim() === prompt),
    replyVisible: document.body.innerText.includes(reply),
  }
  let history = 'unavailable'
  try {
    if (!instanceId) return { renderer, history }
    const result = await fetch('/api/product', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({ endpoint: 'history', payload: { instanceId, limit: 20 } }),
    }).then(response => response.json())
    if (result.ok && Array.isArray(result.value?.messages)) {
      const page = result.value
      const statuses = ['queued', 'running', 'stopping', 'stopped', 'completed', 'interrupted', 'failed']
      const status = record => record ? (statuses.includes(record.status) ? record.status : 'unknown') : 'missing'
      const input = page.messages.find(record => record.role === 'user' && record.text === prompt)
      const answer = input && page.messages.find(record => record.role === 'main' && record.id === `reply:${input.id}`)
      const mode = ['native', 'product-history'].includes(page.mainSessionMode) ? page.mainSessionMode : 'unknown'
      history = { mode, input: status(input), reply: status(answer),
        active: Boolean(input && page.activeTurn?.messageId === input.id), expectedReply: Boolean(answer?.text.includes(reply)) }
    }
  } catch {}
  return { renderer, history }
}

async function waitForLocalEnvironment(cdp) {
  const expression = `(async () => {
    const call = async (endpoint, payload = {}) => {
      const request = await fetch('/api/product', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({endpoint,payload})});
      const result = await request.json();
      return result.ok ? result.value : null;
    };
    const binding = await call('open');
    if (!binding) return null;
    const payload = {instanceId:binding.instanceId};
    const [directories, execution] = await Promise.all([call('directory-options', payload), call('execution-options', payload)]);
    const selected = directories?.default;
    const environment = execution?.environments?.find(item => item.id === selected?.environmentId);
    const location = document.querySelector('.bt-main-composer[data-main-input-ready] button.bt-location');
    return {
      instanceId: binding.instanceId,
      selected: selected?.environmentId, environment: environment?.id,
      matchesFixture: selected?.root === ${JSON.stringify(realpathSync.native(join(work, 'workspace')))},
      eligible: environment?.eligible === true && environment.kind === 'local',
      target: location?.dataset.executionTarget,
      displayedEnvironment: location?.dataset.environmentId,
      visible: Boolean(location?.getClientRects().length),
      warning: document.querySelector('.bt-main-composer .bt-main-directory-warning')?.textContent.trim() ?? null,
    };
  })()`
  let last
  const end = Date.now() + integrationBudget(30_000)
  while (Date.now() < end) {
    const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    last = result.result?.value
    if (last?.eligible && last.matchesFixture && last.visible && last.target === 'local-only'
      && last.displayedEnvironment === last.environment && !last.warning) {
      console.log(`check-packed: ${JSON.stringify({ executionEnvironment: 'authorized fixture ready', environmentId: last.environment })}`)
      return last.instanceId
    }
    await sleep(250)
  }
  throw new Error(`the authorized local fixture Environment did not become ready: ${JSON.stringify(last ?? null)}`)
}

async function productFacts(cdp, prepare = false) {
  const result = await cdp.call('Runtime.evaluate', { expression: `(async () => {
    const call = async (endpoint, payload = {}) => {
      const response = await fetch('/api/product', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint, payload }) });
      const result = await response.json();
      if (!result.ok) throw new Error('Product request failed: ' + endpoint + ' (' + response.status + ')');
      return result.value;
    };
    const binding = await call('open');
    const { instanceId } = binding;
    if (${prepare}) await call('schedule-source-set', { instanceId, commandId: 't55-disable-schedule', enabled: false });
    const [history, source, usage, diagnostics, backups] = await Promise.all([
      call('history', { instanceId }), call('schedule-source-read', { instanceId }), call('product-usage', { instanceId }),
      window.dsSuperagentApp.diagnostics(), window.dsSuperagentApp.backups.list(),
    ]);
    const roles = ${rollback} ? (await call('settings', { instanceId, limit: 1 })).roles : undefined;
    const works = history.works?.map(({ control, status, receipt, outcome, update, progress }) => ({ status, ticket: receipt?.ticketId,
      session: control?.assignment?.sessionId, generation: control?.assignment?.generation, report: outcome?.reportId,
      update: update?.id, deliveries: progress?.deliveries }));
    return { binding, roles, works, messages: history.messages.map(({ id, role, status, text }) => ({ id, role, status, text })), enabled: source.enabled,
      mainTokens: usage.roles.main.totalTokens, version: diagnostics.appVersion,
      upgradeBackups: backups.filter(backup => backup.purpose === 'upgrade'), events: diagnostics.events.map(event => event.code) };
  })()`, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

async function checkWorkControls(cdp) {
  const evaluate = async expression => {
    const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result.value
  }
  const wait = async (check, label) => {
    const end = Date.now() + integrationBudget(30_000)
    while (Date.now() < end) {
      const result = await check()
      if (result) return result
      await sleep(150)
    }
    const history = await read().catch(() => null)
    const works = history?.works.map(work => ({ status: work.status, assignment: work.control?.assignment?.state,
      question: Boolean(work.control?.attention?.question), stop: work.control?.stop?.state }))
    let replies
    try {
      replies = readFileSync(mockLog, 'utf8').trim().split(/\r?\n/u).slice(-12).map(line => {
        const { block } = JSON.parse(line)
        return block?.name ?? block?.type
      })
    } catch {}
    throw new Error(`timed out waiting for ${label}: ${JSON.stringify({ works, replies })}`)
  }
  const read = () => evaluate(`(async () => {
    const call = async (endpoint, payload = {}) => (await (await fetch('/api/product', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint, payload })
    })).json()).value;
    const { instanceId } = await call('open');
    return call('history', { instanceId });
  })()`)
  const card = (history, name) => history.works.find(work => work.brief.goal === `T55 ${name} note`)
  const click = (selector, label) => evaluate(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(item => !item.disabled && ${label}.test((item.getAttribute('aria-label') ?? item.textContent).trim()));
    button?.click();
    return Boolean(button);
  })()`)
  const activate = async (selector, label) => {
    await wait(() => evaluate(`(() => {
      const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(item =>
        !item.disabled && item.getClientRects().length && ${label}.test(item.textContent.trim()));
      button?.focus();
      return Boolean(button && document.activeElement === button);
    })()`), `keyboard focus on ${selector}`)
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const send = async text => {
    await evaluate("document.querySelector('#main-message').focus()")
    await cdp.call('Input.insertText', { text })
    await wait(() => evaluate(`document.querySelector('#main-message').value === ${JSON.stringify(text)}`), 'the typed Main request')
    await wait(() => click('.bt-main-composer button[type=submit]', '/^(Send|发送|發送)$/u'), 'the Main Send button')
  }

  await send(t55Request)
  const working = await wait(async () => {
    const history = await read()
    const alpha = card(history, 'alpha'), beta = card(history, 'beta')
    return alpha?.control?.attention?.question === t55Question && beta?.control?.assignment?.state === 'running' && history
  }, 'one question while the other work executes')
  const firstAlpha = card(working, 'alpha').control.assignment
  const firstBeta = card(working, 'beta').control.assignment
  const visualDir = process.env.DESKTOP_CONTROLS_VISUAL_DIR
  if (visualDir) {
    mkdirSync(visualDir, { recursive: true })
    await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: true })
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1000, height: 780, deviceScaleFactor: 1, mobile: false })
    await cdp.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    try {
      await wait(() => evaluate(`(() => {
        const choice = [...document.querySelectorAll('[data-main-question] .bt-question-option:enabled')].find(button => button.textContent.trim() === 'Yes');
        choice?.closest('[data-main-question]')?.scrollIntoView({ block: 'center' });
        choice?.focus({ focusVisible: true });
        const bounds = choice?.closest('[data-main-question]')?.getBoundingClientRect();
        return bounds && document.activeElement === choice && document.querySelector('#main-message:enabled') &&
          bounds.x >= 0 && bounds.right <= innerWidth && bounds.y >= 0 && bounds.bottom <= innerHeight;
      })()`), 'the focused question card at the minimum supported width')
      await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
      assert.equal(await evaluate("document.activeElement.matches('.bt-question-option:focus-visible') && document.activeElement.textContent.trim() === 'No'"), true)
      const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(visualDir, '1000-question-reduced-motion.png'), Buffer.from(data, 'base64'))
      console.log('check-packed: the question card fits at 1000px and supports Tab with visible focus')
    } finally {
      await cdp.call('Emulation.setEmulatedMedia', { features: [] })
      await cdp.call('Emulation.clearDeviceMetricsOverride')
      await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: false })
    }
  }
  // The beta shell reserves the shared workspace until cancellation. Alpha needs it to write and verify its note.
  await send(t55SlowReply)
  await wait(() => click('button', '/^(Stop reply|停止本轮回复)$/u'), 'the Main stop control')
  const stoppedReply = await wait(async () => {
    const history = await read()
    return history.messages.some(message => message.text === t55SlowReply && message.status === 'stopped') && history
  }, 'only the Main turn to stop')
  assert.equal(card(stoppedReply, 'beta').control.assignment.generation, firstBeta.generation)
  assert.equal(card(stoppedReply, 'beta').control.stop, undefined)
  assert.equal(card(stoppedReply, 'alpha').control.attention.question, t55Question)
  console.log('check-packed: stopping the Main reply preserved the other Work')
  const betaId = card(stoppedReply, 'beta').control.ticketId
  const betaItem = `.bt-brief-item[data-ticket-id="${betaId}"]`
  await wait(() => evaluate(`(() => {
    const item = document.querySelector(${JSON.stringify(betaItem)})
    if (!item) return false
    if (!item.open) item.querySelector('summary').click()
    return item.open
  })()`), 'the beta work item to expand')
  const betaButtons = `${betaItem} .bt-main-work-controls button`
  await wait(() => click(betaButtons, '/^(Stop work|停止工作)$/u'), 'the beta work stop control')
  await wait(async () => {
    const beta = card(await read(), 'beta')
    return beta?.control?.stop?.state === 'stopped' && beta.control.stop.cancellationConfirmedAt !== undefined
  }, 'the original beta range to stop')
  console.log('check-packed: stopping Work confirmed cancellation of the selected range')
  await activate('[data-main-question] .bt-question-option', '/^Yes$/u')
  await activate('[data-main-question] .bt-question-send', '/^(Send answer|提交回答)$/u')
  const answered = await wait(async () => {
    const alpha = card(await read(), 'alpha')
    return alpha?.status === 'success' && alpha
  }, 'the answered work result')
  assert.equal(answered.control.attention.sessionId, firstAlpha.sessionId)
  console.log('check-packed: the work question was answered by keyboard in its original Assignment')
  await wait(() => click(betaButtons, '/^(Resume work|恢复工作)$/u'), 'the beta resume control')
  const resumed = await wait(async () => {
    const beta = card(await read(), 'beta')
    return beta?.status === 'success' && beta
  }, 'the resumed beta work result')
  assert.equal(resumed.control.ticketId, betaId)
  assert.notEqual(resumed.control.assignment.generation, firstBeta.generation)
  assert.equal(resumed.control.assignment.sessionId, firstBeta.sessionId)
  if (rollback) {
    // A Worker can finish before Main has committed its last Router notification.
    await wait(async () => {
      const history = await read()
      return [answered, resumed].every(work => {
        const current = history.works.find(item => item.receipt?.ticketId === work.control.ticketId)
        if (current?.update?.status !== 'success' || !current.outcome?.reportId) return false
        const replies = history.messages.filter(message => message.workUpdate?.updateId === current.update.id)
        return replies.length === 1 && replies[0].status === 'completed'
          && replies[0].workUpdate.workItemId === current.brief.workItemId
      })
    }, 'one completed Main reply for each current work result before taking the rollback baseline')
    // Leave a normal user turn at the end of the native transcript, after the folded Router notices.
    await send(rollbackPrompt)
    await wait(async () => {
      const { messages, activeTurn } = await read()
      const input = messages.find(item => item.role === 'user' && item.text === rollbackPrompt)
      return !activeTurn && input?.status === 'completed' && messages.some(message => message.id === 'reply:' + input.id
        && message.status === 'completed' && message.text.includes('收到：' + rollbackPrompt))
    }, 'the final user turn to finish after the two delivery replies')
  }
  console.log(`check-packed: ${JSON.stringify({ controls: 'passed', alphaTicketId: answered.control.ticketId, betaTicketId: betaId,
    alphaSessionId: firstAlpha.sessionId, betaSessionId: firstBeta.sessionId })}`)
}

async function checkPreviewAcceptance(cdp, executable) {
  const evaluate = async expression => {
    const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  const call = async (endpoint, payload = {}) => {
    const value = await evaluate(`(async () => {
      const response = await fetch('/api/product', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: ${JSON.stringify(endpoint)}, payload: ${JSON.stringify(payload)} }) });
      const result = await response.json();
      if (!result.ok) throw new Error('Product request failed: ' + ${JSON.stringify(endpoint)} + ' (' + response.status + ')');
      return result.value;
    })()`)
    return value
  }
  const read = async () => {
    const binding = await call('open')
    const history = await call('history', { instanceId: binding.instanceId })
    return { binding, history }
  }
  const waitFor = async (check, label, timeout = 45_000) => {
    const deadline = Date.now() + integrationBudget(timeout)
    let last
    while (Date.now() < deadline) {
      try {
        const value = await check()
        last = value
        if (value) return value
      } catch (error) {
        last = error.message
      }
      await sleep(250)
    }
    throw new Error(`timed out waiting for ${label}${last ? ` (${typeof last === 'string' ? last : JSON.stringify(last)})` : ''}`)
  }
  const previewDiagnostics = async state => {
    let mock = []
    try {
      mock = readFileSync(mockLog, 'utf8').trim().split(/\r?\n/u).slice(-40).map(line => {
        try {
          const record = JSON.parse(line)
          return { at: record.at, user: String(record.user).slice(0, 500), reply: record.reply,
            block: record.block, previewMessages: record.previewMessages }
        } catch { return line.slice(0, 500) }
      })
    } catch {}
    return {
      messages: state?.history.messages?.slice(-8).map(({ role, status, text }) => ({ role, status, text })),
      works: state?.history.works?.map(work => ({ goal: work.brief?.goal, status: work.status,
        attention: work.control?.attention, assignment: work.control?.assignment, update: work.update,
        outcome: work.outcome, error: work.error })),
      files: {
        alpha: existsSync(join(previewWorkspace, 'preview-alpha.txt'))
          ? readFileSync(join(previewWorkspace, 'preview-alpha.txt'), 'utf8') : null,
        beta: existsSync(join(previewWorkspace, 'preview-beta.txt'))
          ? readFileSync(join(previewWorkspace, 'preview-beta.txt'), 'utf8') : null,
        external: existsSync(previewExternalFile) ? readFileSync(previewExternalFile, 'utf8') : null,
      },
      mock,
    }
  }
  const send = async text => {
    await waitFor(() => evaluate(`Boolean(document.querySelector('#main-message'))`), 'the Main composer')
    await evaluate(`document.querySelector('#main-message').focus()`)
    await cdp.call('Input.insertText', { text })
    await waitFor(() => evaluate(`document.querySelector('#main-message')?.value === ${JSON.stringify(text)}
      && Boolean(document.querySelector('.bt-main-composer button[type="submit"]:enabled'))`), `the typed Main request ${text}`)
    await evaluate(`document.querySelector('.bt-main-composer button[type="submit"]').click()`)
  }
  const clickOption = async label => {
    const questionId = await waitFor(() => evaluate(`(() => {
      const button = [...document.querySelectorAll('[data-main-question] .bt-question-option')]
        .find(item => !item.disabled && item.textContent.trim() === ${JSON.stringify(label)});
      button?.click();
      return button?.closest('[data-main-question]')?.dataset.mainQuestion;
    })()`), `the ${label} answer choice`)
    await waitFor(() => evaluate(`(() => {
      const card = [...document.querySelectorAll('[data-main-question]')]
        .find(item => item.dataset.mainQuestion === ${JSON.stringify(questionId)});
      const button = card?.querySelector('.bt-question-send:enabled');
      button?.click();
      return Boolean(button);
    })()`), `the answer submission for ${label}`)
  }
  const card = (history, goal) => (history.works ?? []).find(work => work.brief?.goal === goal)
  const evidence = {
    candidate: candidateSha ?? null,
    model: 'mock (deterministic orchestration evidence, not real-model acceptance)',
    package: {
      version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
      executable: basename(executable),
      executableSha256: await fingerprint(executable),
      asarSha256: await fingerprint(join(dirname(executable), 'resources', 'app.asar')),
    },
    startedAt: new Date().toISOString(),
    scenarios: {},
  }
  mkdirSync(join(work, 'workspace'), { recursive: true })
  mkdirSync(previewExternalDir, { recursive: true })
  writeFileSync(previewExternalFile, 'preview external note\n')
  await waitFor(() => evaluate(`Boolean(document.querySelector('.bt-main-composer[data-main-input-ready] #main-message'))`),
    'the Main composer without a project')
  const noProject = await read()
  const options = await call('directory-options', { instanceId: noProject.binding.instanceId })
  assert.equal(options.default, null, 'a fresh isolated profile has no default project')
  assert.equal((noProject.history.works ?? []).length, 0)
  await send(previewMainOnly)
  const mainOnly = await (async () => {
    const deadline = Date.now() + integrationBudget(45_000)
    let state = await read()
    let surface
    while (Date.now() < deadline) {
      state = await read()
      const reply = state.history.messages?.find(message => message.role === 'main'
        && message.text.includes('Main replied without a project.'))
      if (reply) return state
      surface = await evaluate(`({
        alert: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent.trim()).filter(Boolean),
        target: document.querySelector('.bt-main-composer .bt-location')?.dataset.executionTarget,
        composer: document.querySelector('.bt-main-composer')?.innerText ?? null,
      })`)
      await sleep(250)
    }
    throw new Error(`the no-project Main reply did not arrive: ${JSON.stringify({
      messages: state.history.messages?.map(({ role, status, text }) => ({ role, status, text })),
      surface,
    })}`)
  })()
  assert.equal((mainOnly.history.works ?? []).length, 0, 'Main-only startup must create no work')
  const usage = await call('product-usage', { instanceId: mainOnly.binding.instanceId })
  assert.equal((usage.roles?.router?.totalTokens ?? 0), 0, 'Main-only startup must not start Router')
  assert.equal((usage.roles?.worker?.totalTokens ?? 0), 0, 'Main-only startup must not start a Worker')
  evidence.scenarios.mainOnly = {
    defaultDirectory: null,
    mainReply: true,
    works: 0,
    routerTokens: 0,
    workerTokens: 0,
  }
  console.log('check-packed: preview main-only startup passed')

  const directory = await call('directory-register', {
    instanceId: mainOnly.binding.instanceId, commandId: 'preview-register-project', path: previewWorkspace,
  })
  await call('directory-default-save', {
    instanceId: mainOnly.binding.instanceId, commandId: 'preview-save-project',
    expectedRevision: 0, environmentId: directory.id,
  })
  await evaluate('location.reload()')
  assert.equal(await waitForLocalEnvironment(cdp), mainOnly.binding.instanceId)
  await send(previewParallel)
  const parallelWaiting = await (async () => {
    const deadline = Date.now() + integrationBudget(45_000)
    let state
    while (Date.now() < deadline) {
      state = await read()
      const alpha = card(state.history, previewAlphaGoal)
      const beta = card(state.history, previewBetaGoal)
      if (alpha?.control?.attention?.question === previewAlphaQuestion && beta?.control?.assignment?.state === 'running') {
        return { ...state, alpha, beta }
      }
      await sleep(250)
    }
    throw new Error(`the two preview Workers did not overlap: ${JSON.stringify({
      messages: state?.history.messages?.map(({ role, status, text }) => ({ role, status, text })),
      works: state?.history.works?.map(work => ({ goal: work.brief?.goal, status: work.status,
        attention: work.control?.attention?.question, assignment: work.control?.assignment?.state, error: work.error })),
      surface: await evaluate(`({
        target: document.querySelector('.bt-main-composer .bt-location')?.dataset.executionTarget,
        alerts: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent.trim()).filter(Boolean),
      })`),
      execution: await call('execution-options', { instanceId: mainOnly.binding.instanceId }).catch(error => error.message),
    })}`)
  })()
  const firstAlpha = parallelWaiting.alpha.control.assignment
  const firstBeta = parallelWaiting.beta.control.assignment
  assert.notEqual(firstAlpha.sessionId, firstBeta.sessionId)
  assert.notEqual(parallelWaiting.alpha.control.ticketId, parallelWaiting.beta.control.ticketId)
  console.log('check-packed: preview Workers overlapped')
  const betaFirst = await (async () => {
    const deadline = Date.now() + integrationBudget(90_000)
    let state
    while (Date.now() < deadline) {
      state = await read()
      const alpha = card(state.history, previewAlphaGoal)
      const beta = card(state.history, previewBetaGoal)
      if (beta?.outcome?.status === 'success' && alpha?.control?.attention?.status === 'waiting') {
        return { ...state, alpha, beta }
      }
      await sleep(250)
    }
    throw new Error(`B did not deliver while A waits: ${JSON.stringify(await previewDiagnostics(state))}`)
  })()
  const betaOutcome = betaFirst.beta.outcome.summary
  assert.match(betaOutcome, /Preview B delivered while A waited/u)
  const clickRole = async selector => waitFor(() => evaluate(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.getClientRects().length && !node.disabled);
    button?.click(); return Boolean(button);
  })()`), `the role switch ${selector}`)
  const routerView = '.bt-router-observation'
  const workerView = '.bt-worker'
  const readOnlyRole = (view, role) => `document.querySelector('${view} .bt-observation-role')?.textContent === '${role}' &&
    !document.querySelector('${view} :is(textarea, [contenteditable=true], .bt-work-stop, .bt-q-submit, .bt-question-send)') &&
    ![...document.querySelectorAll('#main-message, .bt-q-submit, .bt-question-send')].some(node => node.getClientRects().length)`
  await clickRole('[data-role-card="router"]')
  const briefId = betaFirst.alpha.brief.id
  assert.equal(briefId, betaFirst.beta.brief.id)
  await clickRole(`${routerView} [data-router-brief="${briefId}"]`)
  await waitFor(() => evaluate(`Boolean(${readOnlyRole(routerView, 'Router')} &&
    document.querySelector('[data-role-card="router"][aria-current=page]') &&
    document.querySelector('${routerView} [data-router-selected="${briefId}"] [data-router-item="${betaFirst.alpha.brief.workItemId}"]') &&
    document.querySelector('${routerView} [data-router-selected="${briefId}"] [data-router-item="${betaFirst.beta.brief.workItemId}"]'))`),
    'the read-only Router breakdown with both preview work items')
  const captureRole = async role => {
    if (!process.env.DESKTOP_PREVIEW_EVIDENCE_DIR) return
    const output = resolve(process.env.DESKTOP_PREVIEW_EVIDENCE_DIR)
    mkdirSync(output, { recursive: true })
    const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(output, `preview-${role}-conversation.png`), Buffer.from(data, 'base64'))
  }
  await captureRole('router')
  const workerCard = `[data-card-id="worker:${betaFirst.alpha.control.ticketId}"]`
  await clickRole(workerCard)
  await waitFor(() => evaluate(`Boolean(${readOnlyRole(workerView, 'Worker')} &&
    document.querySelector('${workerCard}[aria-current=page]') &&
    document.querySelector('${workerView} .bt-worker-progress')?.textContent === ${JSON.stringify(previewAlphaQuestion)})`),
    'the selected Worker question in its read-only overview')
  assert.equal(await evaluate(`document.querySelector('${workerView} .bt-worker-content h2').textContent`), previewAlphaGoal)
  assert.equal(await evaluate(`document.querySelector('${workerView}').innerText.includes(${JSON.stringify(previewBetaGoal)})`), false)
  await captureRole('worker')
  await clickRole(`.bt-pages [data-page="main"]`)
  await waitFor(() => evaluate(`!document.querySelector('${routerView}, ${workerView}') && Boolean(document.querySelector('[data-main-question] .bt-question-option') && document.querySelector('#main-message:enabled'))`), 'the original question back in Main')
  assert.equal(await evaluate(`document.body.innerText.includes('[Work update]')`), false, 'internal relay inputs stay out of Main chat')
  await clickOption('Approve A')
  const bothDelivered = await waitFor(async () => {
    const state = await read()
    const alpha = card(state.history, previewAlphaGoal)
    const beta = card(state.history, previewBetaGoal)
    if (alpha?.outcome?.status === 'success' && beta?.outcome?.status === 'success') return { ...state, alpha, beta }
    return undefined
  }, 'both preview Workers to deliver')
  assert.match(bothDelivered.alpha.outcome.summary, /Preview A completed/u)
  assert.equal(bothDelivered.alpha.control.assignment.sessionId, firstAlpha.sessionId)
  assert.equal(bothDelivered.beta.control.assignment.sessionId, firstBeta.sessionId)
  evidence.scenarios.parallel = {
    alpha: { ticketId: bothDelivered.alpha.control.ticketId, sessionId: firstAlpha.sessionId, assignmentId: firstAlpha.id },
    beta: { ticketId: bothDelivered.beta.control.ticketId, sessionId: firstBeta.sessionId, assignmentId: firstBeta.id },
    distinctTickets: true,
    distinctSessions: true,
    betaDeliveredWhileAlphaWaited: true,
    alphaResumedInOriginalAssignment: bothDelivered.alpha.control.assignment.id === firstAlpha.id,
    betaOutcome,
    alphaOutcome: bothDelivered.alpha.outcome.summary,
  }
  console.log('check-packed: preview parallel delivery passed')

  await send(previewPath)
  const pathBefore = await (async () => {
    const deadline = Date.now() + integrationBudget(90_000)
    let state
    while (Date.now() < deadline) {
      state = await read()
      const path = card(state.history, previewPathGoal)
      if (path?.control?.attention?.question?.startsWith(previewPathQuestion)) return { ...state, path }
      await sleep(250)
    }
    throw new Error(`the preview path write question did not appear: ${JSON.stringify(await previewDiagnostics(state))}`)
  })()
  assert.deepEqual(pathBefore.path.brief.pathGrants, [{ path: previewExternalFile, operations: ['read'] }])
  assert.equal(readFileSync(previewExternalFile, 'utf8'), 'preview external note\n')
  await clickOption(previewPathDenial)
  const pathDenied = await waitFor(async () => {
    const state = await read()
    const path = card(state.history, 'PREVIEW read the granted external note.')
    const local = join(previewWorkspace, 'preview-after-refusal.txt')
    return path?.control?.attention?.question?.startsWith(previewPathRetryQuestion) && existsSync(local) ? { ...state, path } : undefined
  }, 'the refused write and unrelated local work')
  assert.equal(pathDenied.path.control.ticketId, pathBefore.path.control.ticketId)
  assert.notEqual(pathDenied.path.control.attention.id, pathBefore.path.control.attention.id)
  assert.ok(pathDenied.path.control.attention.version > pathBefore.path.control.attention.version)
  assert.equal(readFileSync(previewExternalFile, 'utf8'), 'preview external note\n')
  assert.equal(readFileSync(join(previewWorkspace, 'preview-after-refusal.txt'), 'utf8'), 'unrelated preview work continued\n')
  await clickOption(previewPathApproval)
  const pathApproved = await waitFor(async () => {
    const state = await read()
    const path = card(state.history, 'PREVIEW read the granted external note.')
    return path?.outcome?.status === 'success' && readFileSync(previewExternalFile, 'utf8').includes('approved write')
      ? { ...state, path } : undefined
  }, 'the approved external write')
  assert.match(pathApproved.path.outcome.summary, /Preview external write completed/u)
  assert.deepEqual(pathApproved.path.brief.pathGrants, [{ path: previewExternalFile, operations: ['read', 'write'] }])
  evidence.scenarios.pathGrants = {
    initialOperations: ['read'],
    refusedOperation: 'write',
    externalUnchangedAfterRefusal: true,
    unrelatedLocalFile: 'preview-after-refusal.txt',
    approvedOperations: ['read', 'write'],
    finalExternalContent: readFileSync(previewExternalFile, 'utf8'),
  }
  console.log('check-packed: preview path grants passed')

  if (process.env.DESKTOP_PREVIEW_EVIDENCE_DIR) {
    const output = resolve(process.env.DESKTOP_PREVIEW_EVIDENCE_DIR)
    mkdirSync(output, { recursive: true })
    writeFileSync(join(output, 'preview-acceptance.json'), `${JSON.stringify(evidence, null, 2)}\n`)
    const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(output, 'preview-path-approved.png'), Buffer.from(data, 'base64'))
  }
  console.log(`check-packed: ${JSON.stringify({ previewAcceptance: evidence.scenarios })}`)
}

async function checkClassicRoundTrip(cdp) {
  const evaluate = async expression => {
    const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  const wait = async (check, label) => {
    const deadline = Date.now() + integrationBudget(30_000)
    do {
      const result = await check()
      if (result) return result
      await sleep(150)
    } while (Date.now() < deadline)
    const feedback = await evaluate(`JSON.stringify({
      focus: document.activeElement?.id || document.activeElement?.tagName,
      inputs: [...document.querySelectorAll('textarea, [role=textbox], [data-composer-card]')].map(node => ({
        tag: node.tagName, editable: node.getAttribute('contenteditable'), role: node.getAttribute('role'),
        phase: node.getAttribute('data-phase'), disabled: node.getAttribute('aria-disabled'),
      })),
      text: document.body.innerText.slice(-280),
      alerts: [...document.querySelectorAll('[role=alert]')].map(node => node.textContent.slice(0, 160)),
    })`)
    throw new Error(`Classic probe timed out waiting for ${label}${feedback ? `. ${feedback}` : '.'}`)
  }
  const key = async (key, windowsVirtualKeyCode, text) => {
    const fields = { key, code: key, windowsVirtualKeyCode }
    await cdp.call('Input.dispatchKeyEvent', text ? { type: 'keyDown', text, ...fields } : { type: 'rawKeyDown', ...fields })
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...fields })
  }
  const clickByKeyboard = async (selector, label) => {
    await wait(() => evaluate(`(() => {
      const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.getClientRects().length && !node.disabled);
      button?.focus(); return button === document.activeElement;
    })()`), label)
    await key('Enter', 13, '\r')
  }
  const productCall = async (endpoint, payload = {}) => evaluate(`(async () => {
    const call = async (endpoint, payload) => {
      const response = await fetch('/api/product', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint, payload }) });
      const result = await response.json();
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    };
    const result = await call(${JSON.stringify(endpoint)}, ${JSON.stringify(payload)});
    return result;
  })()`)
  const instanceId = (await productCall('open')).instanceId
  const history = async (conversationId = 'main') => productCall('history', { instanceId,
    ...(conversationId === 'main' ? {} : { conversationId }) })
  const nativeSessionIds = async () => evaluate(`(async () => {
    const response = await fetch('/api/session/list', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'session/list', payload: { args: { _request: {} } } }) });
    const result = (await response.json()).result;
    if (!result?.ok) throw new Error(result?.error?.message ?? 'The native Main Session list is unavailable.');
    return result.value.items.map(item => item.sessionId);
  })()`)
  const send = async (selector, text) => {
    await wait(() => evaluate(`(() => { const input = document.querySelector(${JSON.stringify(selector)});
      input?.focus(); return input === document.activeElement })()`), `focus on ${selector}`)
    await cdp.call('Input.insertText', { text })
    await key('Enter', 13)
  }
  const initial = await history()
  await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: true })
  await cdp.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const originalSessions = new Set(await nativeSessionIds())
  await send('#main-message', t55Request)
  const work = await wait(async () => {
    const page = await history()
    const beta = page.works.find(item => item.brief.goal === 'T55 beta note' && item.control?.assignment?.state === 'running')
    const alpha = page.works.find(item => item.brief.goal === 'T55 alpha note')
    return alpha?.control?.attention?.question === t55Question && beta && { alpha, beta }
  }, 'the running Ticket')
  await wait(() => evaluate(`Boolean([...document.querySelectorAll('[data-main-question] .bt-question-option')].find(option => {
    if (option.textContent.trim() !== 'Yes') return false;
    option.click(); return true;
  }))`), 'the approved answer choice')
  await wait(() => evaluate(`Boolean([...document.querySelectorAll('[data-main-question] .bt-question-send:enabled')].find(button => {
    button.click(); return true;
  }))`), 'the question send button')
  await send('#main-message', t55SlowReply)
  const working = await wait(async () => {
    const page = await history()
    return page.messages.find(message => message.text === t55SlowReply && message.status === 'running')
  }, 'the active Main reply')
  const account = '[data-superagent-settings-trigger]'
  const activeMenu = '.bt-account-menu:not([data-leaving])'
  await wait(() => evaluate(`Boolean(document.querySelector('${account}'))`), 'the product settings button')
  await evaluate(`document.querySelector('${account}').focus()`)
  await key('ArrowDown', 40)
  await wait(() => evaluate(`document.activeElement?.matches('${activeMenu} [role=menuitem]')`), 'keyboard focus in the product account menu')
  await key('Escape', 27)
  await wait(() => evaluate(`document.activeElement?.matches('${account}') && !document.querySelector('${activeMenu}')`), 'Escape to restore Settings focus')
  await key('ArrowDown', 40)
  await wait(() => evaluate(`document.activeElement?.matches('${activeMenu} [role=menuitem]')`), 'the reopened product account menu')
  for (let index = 0; index < 7; index += 1) {
    if (await evaluate('/^(Classic Agent mode|经典 Agent 模式)$/u.test(document.activeElement?.textContent.trim())')) break
    await key('ArrowDown', 40)
  }
  assert.equal(await evaluate('/^(Classic Agent mode|经典 Agent 模式)$/u.test(document.activeElement?.textContent.trim())'), true)
  assert.equal(await evaluate("getComputedStyle(document.activeElement).outlineStyle !== 'none'"), true)
  await key('Enter', 13, '\r')
  const back = 'button.bt-return'
  const nativeComposer = '[role=textbox][contenteditable=true]'
  await wait(() => evaluate(`Boolean(document.querySelector('${back}')) && !document.querySelector('#main-message, [role=menu]')
    && document.activeElement?.matches('${back}, ${nativeComposer}')`), 'Classic with focus in the new surface')
  console.log('check-packed: keyboard entered Classic with focus in the native surface')
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('${back}')).transitionDuration`), '0s')
  const during = await history()
  assert.equal(during.messages.find(message => message.id === working.id).status, 'running')
  assert.notEqual(during.works.find(item => item.receipt?.ticketId === work.alpha.receipt.ticketId).status, 'success')
  await clickByKeyboard('button[aria-label="New session"], button[aria-label="新建会话"]', 'the native New session button')
  await sleep(500)
  await wait(() => evaluate(`Boolean(document.querySelector('${nativeComposer}'))
    && !/(New session failed|新建会话失败)/u.test(document.body.innerText)`), 'the new native session')
  const createdSessionId = await wait(async () => (await nativeSessionIds()).find(id => !originalSessions.has(id)),
    'the new Main Session')
  const createdMain = await productCall('main-session-read', { instanceId, sessionId: createdSessionId })
  assert.equal(createdMain.mainSessionMode, 'native')
  assert.notEqual(createdMain.mainId, initial.mainId)
  const nativeText = 'Classic fixture prompt'
  await send(nativeComposer, nativeText)
  await wait(() => evaluate(`document.body.innerText.includes(${JSON.stringify(`收到：${nativeText}`)})`), 'the visible Classic reply')
  await wait(async () => {
    const page = await history(createdMain.conversationId)
    return page.messages.some(message => message.text === nativeText)
      && page.messages.some(message => message.text === `收到：${nativeText}`)
  }, 'the Main command reply from the native composer')
  await wait(async () => {
    const { messages } = await history()
    return messages.some(message => message.id === `reply:${working.id}` && message.status === 'completed'
      && message.text.includes(t55SlowReply))
  }, 'Main to finish in the background')
  const finished = await wait(async () => (await history()).works.find(item => item.receipt?.ticketId === work.alpha.receipt.ticketId
    && item.status === 'success'), 'the original alpha Ticket to finish in the background')
  assert.equal(finished.control.assignment.sessionId, work.alpha.control.assignment.sessionId)
  await clickByKeyboard(back, 'the sidebar return')
  await wait(() => evaluate("document.activeElement?.id === 'main-message'"), 'focus on the original Main')
  const result = await history()
  assert.equal(result.mainSessionId, initial.mainSessionId)
  assert.equal(result.messages.filter(message => message.text === t55SlowReply).length, 1)
  assert.equal(result.messages.find(message => message.text === t55SlowReply).id, working.id)
  assert.equal(result.messages.some(message => message.text.includes(nativeText)), false)
  assert.equal(result.works.find(item => item.receipt?.ticketId === work.beta.receipt.ticketId).control.assignment.sessionId, work.beta.control.assignment.sessionId)
  await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: false })
  console.log('check-packed: Classic Agent round trip kept the original Main reply, receipt, and running Ticket')
}

async function checkOperations(cdp, facts) {
  const evaluate = async expression => {
    const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result.value
  }
  const open = async (section, verify) => {
    const selector = await openSettingsPart(evaluate, section, '.bt-ps-content')
    const deadline = Date.now() + integrationBudget(15_000, 60_000)
    while (Date.now() < deadline) {
      const ready = await evaluate(`(() => {
        const page = document.querySelector(${JSON.stringify(selector)});
        return page && (${verify})(page);
      })()`)
      if (ready) return
      await sleep(150)
    }
    throw new Error(`Settings did not load the preserved data in the ${section} section.`)
  }
  await open('status', `page => page.innerText.includes(${JSON.stringify(facts.version)})
    && [...page.querySelectorAll('button:enabled')].some(button =>
      /^(Download diagnostic summary|下载诊断摘要|下載診斷摘要)$/u.test(button.innerText.trim()))`)
  await open('feedback', `page => {
    const preview = page.querySelector('details textarea[readonly]');
    if (!preview?.value) return false;
    const details = preview.closest('details');
    if (!details.open) details.querySelector('summary')?.click();
    if (!preview.getClientRects().length) return false;
    const report = JSON.parse(preview.value);
    return report.appVersion === ${JSON.stringify(facts.version)} && report.events?.some(event => event.code === 'HOST_READY');
  }`)
  await open('usage-overview', `page => [...page.querySelectorAll('.bt-ps-stat')].some(stat =>
    /^(Main|主角色)$/u.test(stat.querySelector('dt')?.textContent.trim())
      && stat.querySelector('dd')?.textContent.trim() === (${JSON.stringify(facts.mainTokens)}).toLocaleString())`)
  console.log('check-packed: Windows Status, Feedback and Usage show the installed version, diagnostics and Main token count')
}

async function checkColdUpgrade(before, env) {
  let packedApp
  if (verifyWindowsUpdate) {
    packedApp = resolve(executable)
    const installed = join(dirname(packedApp), 'resources', 'app.asar')
    const expected = await fingerprint(nextPayload)
    let actual
    let installation
    const deadline = Date.now() + integrationBudget(240_000)
    while (Date.now() < deadline) {
      installation = windowsInstallation(nextVersion)
      if (!installation.installerRunning && installation.version === nextVersion) {
        actual = await fingerprint(installed).catch(error => {
          if (['ENOENT', 'EPERM', 'EBUSY'].includes(error.code)) return null
          throw error
        })
        if (actual === expected) break
      }
      await sleep(1000)
    }
    assert.deepEqual(installation, { version: nextVersion, installerRunning: false }, 'the current-user installer must finish before relaunch')
    assert.equal(actual, expected, 'the updater must replace app.asar with the next build')
    console.log(`check-packed: ${JSON.stringify({ installedUpdate: nextVersion, payload: 'app.asar', sha256: actual })}`)
  } else if (installUpgrade) {
    packedApp = resolve(executable)
    const setup = spawnSync(resolve(nextExecutable), ['/S', '--updated', '/no-desktop-shortcut', `/D=${dirname(packedApp)}`], {
      env, windowsHide: true, windowsVerbatimArguments: true, timeout: integrationBudget(300_000),
    })
    assert.ifError(setup.error)
    assert.equal(setup.status, 0, 'the native installer must finish replacing the program')
    console.log('check-packed: native installer completed')
  } else packedApp = outsideCheckout(resolve(nextExecutable))
  const reopenedEnv = { ...env }
  delete reopenedEnv.DS_SUPERAGENT_UPDATE_URL
  const { app, ports } = launchPacked(packedApp, reopenedEnv)
  children.push(app)
  const exited = new Promise(done => app.once('exit', done))
  const { port } = await ports
  const cdp = devtools((await appPage(port, Date.now() + integrationBudget(120_000), false, app)).webSocketDebuggerUrl, [])
  await cdp.opened
  try {
    await checkRestoredMain(cdp)
    const after = await productFacts(cdp)
    assert.ok(isNewer(after.version, before.version), 'the next packaged version must be newer')
    if (verifyWindowsUpdate) {
      assert.equal(after.version, nextVersion)
      assert.ok(after.events.includes('UPDATE_INSTALLED'), 'the reopened app confirms the downloaded update')
      assert.ok(after.events.includes('UPDATE_INSTALL_REQUESTED'), 'the old app launched the downloaded installer')
    }
    assert.deepEqual(after.binding, before.binding)
    if (rollback) {
      assert.deepEqual(after.roles, before.roles)
      assert.deepEqual(after.works, before.works)
    }
    assert.deepEqual(after.messages, before.messages)
    assert.equal(after.enabled, false)
    assert.equal(after.mainTokens, before.mainTokens)
    assert.ok(after.events.includes('UPGRADE_BACKUP_CREATED'))
    assert.ok(after.upgradeBackups.some(backup => backup.restorable && backup.business.recordCount > 0 && backup.sessions.sessionCount > 0))
    await checkOperations(cdp, after)
    console.log(`check-packed: ${JSON.stringify({ coldUpgrade: [before.version, after.version],
      mainId: after.binding.mainId, messages: after.messages.length, mainTokens: after.mainTokens, scheduleEnabled: after.enabled,
      businessRecords: after.upgradeBackups[0].business.recordCount, sessions: after.upgradeBackups[0].sessions.sessionCount })}`)
  } finally { cdp.close() }
  await browserClose(port)
  const exit = await Promise.race([exited, sleep(integrationBudget(40_000), null, { ref: false })])
  assert.equal(exit, 0, 'the upgraded app must shut down normally')
  console.log(`check-packed: upgraded app exited (code ${exit})`)
}

async function checkRestoredMain(cdp) {
  const expected = rollback ? '收到：' + rollbackPrompt : mainReply
  const expression = `(() => {
    // Existing work can make the collaboration overview the cold-start landing page.
    if (document.querySelector('[data-workbench-ready=collaboration], [data-workbench-ready=work]')) {
      document.querySelector('.bt-island [data-page=main]')?.click()
      return false
    }
    const input = document.querySelector(${JSON.stringify(writableMainInput)})
    return Boolean(input && document.body.innerText.includes(${JSON.stringify(expected)}))
  })()`
  const deadline = Date.now() + integrationBudget(60_000)
  while (Date.now() < deadline) {
    const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true })
    if (result.result?.value) {
      console.log('check-packed: the upgraded window shows the original Main reply and a ready composer')
      return
    }
    await sleep(250)
  }
  const result = await cdp.call('Runtime.evaluate', { expression: `(() => {
    const scroll = document.querySelector('[data-conversation-scroll]')
    return { landing: document.querySelector('[data-workbench-ready]')?.dataset.workbenchReady,
      ready: Boolean(document.querySelector(${JSON.stringify(writableMainInput)})),
      reply: document.body.innerText.includes(${JSON.stringify(expected)}),
      top: scroll?.scrollTop, height: scroll?.scrollHeight, turns: document.querySelectorAll('[data-chat-turn]').length }
  })()`, returnByValue: true })
  throw new Error('The original Main reply and composer were not visible: ' + JSON.stringify(result.result.value))
}

function windowsInstallation(version) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $entry = Get-ChildItem -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' |
      ForEach-Object { Get-ItemProperty -LiteralPath $_.PSPath } |
      Where-Object { $_.DisplayName -like 'DS SuperAgent*' } |
      Select-Object -First 1
    $installer = Get-Process -Name 'DS-SuperAgent-${version}-win-x64', '.rollback-*-DS-SuperAgent-${version}-win-x64' -ErrorAction SilentlyContinue
    @{ version = $entry.DisplayVersion; installerRunning = [bool]$installer } | ConvertTo-Json -Compress
  `
  const status = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', timeout: integrationBudget(10_000), windowsHide: true,
  })
  assert.ifError(status.error)
  assert.equal(status.status, 0, 'read the current-user installation result')
  return JSON.parse(status.stdout)
}

let failed = false
let feed
let nextVersion
const problems = []
try {
  const packedApp = outsideCheckout(resolve(executable))
  const resourceApp = appImage ? appImageContents(packedApp) : packedApp
  checkResources(resourceApp)
  await checkSharp(resourceApp, packedApp)
  mkdirSync(join(work, 'workspace'))
  const modelUrl = await startMock()
  const profileDir = join(work, 'home', 'superagent', 'profiles', 'ds-superagent')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'cordis.patch.yml'), [
    '- id: superagent',
    '  config:',
    `    main: { provider: deepseek-official, model: ${firstModel ? 'unconfigured' : 'deepseek-flash'} }`,
    '    router: { provider: deepseek-official, model: deepseek-flash }',
    '    worker: { provider: deepseek-official, model: deepseek-flash }',
    '',
  ].join('\n'))
  // A terminal inside an Electron-based editor may set ELECTRON_RUN_AS_NODE, which turns the app into plain Node.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:ELECTRON_RUN_AS_NODE$|DS_SUPERAGENT_|DS_BOT_|DSH_|DEEPSEEK_|NODE_OPTIONS$|NODE_PATH$)/iu.test(key)))
  Object.assign(env, {
    DS_SUPERAGENT_HOME: join(work, 'home'), DS_SUPERAGENT_SHELL_DATA: join(work, 'shell'),
    DSH_HOME: join(work, 'personal-dsh'),
    DS_SUPERAGENT_MOCK_MODEL: '1', DEEPSEEK_BASE_URL: modelUrl, DEEPSEEK_API_KEY: 'mock-key',
  })
  if (!preview) env.DS_SUPERAGENT_WORKSPACE = join(work, 'workspace')
  if (verifyWindowsUpdate) {
    nextVersion = /^version:[ \t]*(\d+\.\d+\.\d+)[ \t]*\r?$/mu.exec(readFileSync(join(nextExecutable, 'latest.yml'), 'utf8'))?.[1]
    assert.ok(nextVersion, 'the fixture feed must have a next version')
    feed = await fileUpdateFeed(nextExecutable)
    if (updateFeed) env.DS_SUPERAGENT_UPDATE_URL = feed.url
  }
  const former = join(work, 'former-product')
  const oldShell = join(former, 'shell')
  const oldSettings = join(oldShell, 'locations.json')
  const sentinel = '{"fixture":"former-product"}\n'
  if (coexistence) {
    mkdirSync(oldShell, { recursive: true })
    writeFileSync(oldSettings, sentinel)
    Object.assign(env, { DS_BOT_HOME: former, DS_BOT_SHELL_DATA: oldShell, DS_BOT_WORKSPACE: join(former, 'workspace') })
  }
  const { app, ports } = launchPacked(packedApp, env, { inspectMain: true })
  children.push(app)
  const exited = new Promise((done) => { app.once('exit', (code, signal) => { done({ code, signal }) }) })
  const { port, mainPort } = await ports
  const cdp = devtools((await appPage(port, Date.now() + integrationBudget(120_000), false, app)).webSocketDebuggerUrl, problems)
  await cdp.opened
  const main = devtools((await appPage(mainPort, Date.now() + integrationBudget(30_000), true, app)).webSocketDebuggerUrl, problems)
  await main.opened
  const windowState = async expression => {
    const answer = await main.call('Runtime.evaluate', {
      expression: `(() => { const { BrowserWindow } = process.getBuiltinModule('module').createRequire(process.execPath)('electron'); const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http://127.0.0.1:')); return ${expression} })()`,
      returnByValue: true, awaitPromise: true,
    })
    if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text)
    return answer.result?.value
  }
  const windowDeadline = Date.now() + integrationBudget(90_000)
  let title
  do {
    title = await windowState('win?.getTitle() ?? null')
    if (title !== null) break
    await sleep(200)
  } while (Date.now() < windowDeadline)
  if (title === null) {
    const windows = await windowState(`JSON.stringify(BrowserWindow.getAllWindows().map(win => ({
      title: win.getTitle(), url: win.webContents.getURL(), visible: win.isVisible(), destroyed: win.isDestroyed(),
    })))`)
    throw new Error(`the product window did not finish navigating to the Host: ${windows}`)
  }
  if (title !== PRODUCT_NAME) throw new Error('the window has the wrong product name')
  if (!existsSync(join(work, 'home', 'superagent', 'core', 'state.sqlite'))) throw new Error('the product database did not open')
  if (existsSync(join(work, 'personal-dsh'))) throw new Error('the app wrote outside its own DSH home')
  let chatError
  if (firstModel) await checkPackedModelSetup(port)
  if (coexistence) {
    assert.equal(await windowState("process.getBuiltinModule('module').createRequire(process.execPath)('electron').app.getPath('sessionData')"), env.DS_SUPERAGENT_SHELL_DATA)
    await checkCoexistence(cdp)
  }
  const screenshotDir = process.env.DESKTOP_APPLICATION_SCREENSHOTS_DIR
    ? resolve(process.env.DESKTOP_APPLICATION_SCREENSHOTS_DIR) : undefined
  const initialCapture = screenshotDir ? await captureInitialMainScreenshot(cdp, screenshotDir) : undefined
  if (preview) await checkPreviewAcceptance(cdp, packedApp)
  else chatError = await chat(cdp).then(() => undefined, error => error)
  if (shotFile) {
    const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(resolve(shotFile), Buffer.from(data, 'base64'))
    console.log(`check-packed: saved ${resolve(shotFile)}`)
  }
  if (chatError) throw chatError
  if (process.env.DESKTOP_P0_EVIDENCE_DIR) await checkPackedP0(port, windowState, process.env.DESKTOP_P0_EVIDENCE_DIR)
  if (screenshotDir) await captureApplicationScreenshots(cdp, screenshotDir, initialCapture)
  if (process.env.DESKTOP_VISUAL_DIR) await checkPackedVisuals(cdp, process.env.DESKTOP_VISUAL_DIR)
  if (controls) await checkWorkControls(cdp)
  if (workbench) await checkPackedWorkbench(port, windowState, workbench)
  if (classic) await checkClassicRoundTrip(cdp)
  const before = upgrade || rollback ? await productFacts(cdp, true) : undefined
  if (before) {
    assert.ok(before.mainTokens > 0 && before.messages.length >= 2)
    assert.equal(before.enabled, false)
  }
  if (updateFeed) await waitForDownloadedUpdate(cdp, nextVersion, feed)
  const waitForVisibility = async visible => {
    const deadline = Date.now() + integrationBudget(4000, 30_000)
    while (Date.now() < deadline) {
      if (app.exitCode !== null || app.signalCode !== null) throw new Error('the app ended during a window visibility change')
      if (await windowState(`win !== undefined && !win.isDestroyed() && win.isVisible() === ${visible}`)) return
      await sleep(200)
    }
    throw new Error(visible ? 'the window did not come back' : 'the window is not hidden')
  }
  // Close the native window: a renderer-initiated close can stop page CDP evaluations even
  // when Electron prevents the close. Read visibility from the main process as well.
  await windowState('win.close()')
  await sleep(4000)
  await waitForVisibility(false)
  await hostAlive()
  console.log('check-packed: the window is hidden and the Host goes on')
  // Starting the app again brings the window back; the second copy ends at once, because the
  // first one holds the lock.
  const second = spawn(packedApp, [], { stdio: 'ignore', env })
  children.push(second)
  const secondExit = await Promise.race([
    new Promise(done => second.once('exit', done)),
    sleep(integrationBudget(30_000), undefined, { ref: false }),
  ])
  if (secondExit === undefined) throw new Error('the second copy of the app did not end')
  await waitForVisibility(true)
  if (before) {
    const reopened = await productFacts(cdp)
    assert.deepEqual(reopened.binding, before.binding)
    assert.deepEqual(reopened.messages, before.messages)
  }
  console.log('check-packed: the window came back when the app was started again')
  // Stopping the Host closes its event stream; that expected shutdown is not a page failure.
  if (problems.length > 0) throw new Error(`page problems:\n  ${problems.join('\n  ')}`)
  if (updateFeed) {
    // Settings requests installation explicitly. Its renderer can exit before the IPC reply arrives.
    const request = await cdp.call('Runtime.evaluate', { expression: 'void window.dsSuperagentApp.updates.install()' })
    if (request.exceptionDetails) throw new Error(request.exceptionDetails.text)
  }
  cdp.close()
  main.close()
  if (!updateFeed) await browserClose(port)
  const outcome = await Promise.race([exited, sleep(integrationBudget(40_000), undefined, { ref: false })])
  if (outcome === undefined) {
    const codes = operationCodes()
    throw new Error(`the app did not exit after the quit (${codes.join(', ') || 'no operations events'})`)
  }
  console.log(`check-packed: app exited (code ${String(outcome.code)}, signal ${String(outcome.signal)})`)
  if (outcome.code !== 0) throw new Error(`the app exited with code ${String(outcome.code)}`)
  if (coexistence) {
    assert.equal(readFileSync(oldSettings, 'utf8'), sentinel)
    assert.equal(existsSync(join(former, 'superagent')), false)
    assert.equal(existsSync(env.DS_BOT_WORKSPACE), false)
    console.log('check-packed: retained former data fixtures and ignored old environment overrides')
  }
  if (rollback) {
    const { checkPackedRollback } = await import('./check-packed-rollback.mjs')
    await checkPackedRollback({ executable: packedApp, env, before, candidateSha, children, feed,
      appPage, browserClose, devtools, productFacts, checkRestoredMain, windowsInstallation, fingerprint,
      waitForDownloadedUpdate, checkColdUpgrade })
  } else if (before) await checkColdUpgrade(before, env)
  console.log('check-packed: passed')
} catch (error) {
  failed = true
  console.error(`check-packed: FAILED: ${error instanceof Error ? error.message : String(error)}`)
  const codes = operationCodes()
  if (codes.length > 0) console.error(`check-packed: app events ${codes.join(', ')}`)
} finally {
  clearTimeout(watchdog)
  cleanup()
}
process.exit(failed ? 1 : 0)
