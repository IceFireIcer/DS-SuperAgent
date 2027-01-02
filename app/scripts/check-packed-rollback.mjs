import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile, rename } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { integrationBudget } from '../../superagent/test/integration-budget.mjs'
import metadata from '../package.json' with { type: 'json' }
import { distribution } from '../src/desktop-versions.mjs'
import { ARTIFACT_PREFIX, PRODUCT_NAME, REPOSITORY } from '../src/product.mjs'
import { rollbackJournal } from '../src/rollback-install.mjs'
import { checkRollbackRecovery } from './check-rollback-recovery.mjs'
import { launchPacked } from './packed-debug.mjs'
import { rollbackFixture } from './rollback-fixture.mjs'

// The test drives only the two native confirmations. The installed shell selects, downloads,
// verifies and stages the package itself, using the candidate's real release artifact.
function answerDialogs({ current, version, file, page, manual }) {
  const fixture = globalThis.workbenchRollbackFixture
  const { app, dialog, shell } = process.getBuiltinModule('module').createRequire(process.execPath)('electron')
  const fs = process.getBuiltinModule('fs')
  const { join } = process.getBuiltinModule('path')
  fixture.answers = []
  fixture.choice = 'cancel'
  dialog.showMessageBox = async (_window, options) => {
    if (options?.type !== 'warning' || options.cancelId !== 0 || options.defaultId !== 0 || options.buttons.length !== 2) {
      throw new Error('Unexpected native confirmation.')
    }
    if (options.message === 'Create a recovery point for ' + version + '?' || options.message === '为 ' + version + ' 创建回退前备份？') {
      fixture.answers.push('backup')
      return { response: fixture.choice === 'cancel' ? 0 : 1 }
    }
    const root = app.getPath('userData')
    const operation = JSON.parse(fs.readFileSync(join(root, 'desktop-rollback.json'), 'utf8'))
    if (operation.state !== 'prepared' || options.message !== current + ' → ' + version
      || !options.detail.includes(operation.backupId) || !options.detail.includes(file + ' · ' + process.arch)) {
      throw new Error('The install confirmation must name the package, architecture, versions and recovery point.')
    }
    fixture.answers.push('install')
    if (fixture.choice === 'fail-install') {
      const staged = join(process.env.APPIMAGE ? process.getBuiltinModule('path').dirname(process.env.APPIMAGE) : root,
        '.rollback-' + operation.id + '-' + file)
      fs.unlinkSync(staged)
    }
    return { response: 1 }
  }
  shell.openExternal = async url => {
    if (!manual || page !== url || fixture.answers.join() !== 'backup,install') throw new Error('The version page or confirmation is incorrect.')
    fs.writeFileSync(join(app.getPath('userData'), 'rollback-page'), url, { flag: 'wx' })
  }
  if (process.env.APPIMAGE) {
    // The test driver needs fresh debugging ports for startup fault injection and the two restarts.
    app.relaunch = options => {
      if (options.execPath !== process.env.APPIMAGE || options.args.length) throw new Error('Wrong AppImage relaunch target.')
      fs.writeFileSync(join(app.getPath('userData'), 'appimage-relaunch'), options.execPath, { flag: 'wx' })
    }
  }
  return true
}

async function evaluate(cdp, expression) {
  const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, 120_000)
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

async function quitRecovery(instance, devtools) {
  const deadline = Date.now() + integrationBudget(15_000)
  while (Date.now() < deadline) {
    const targets = await (await fetch('http://127.0.0.1:' + instance.port + '/json/list')).json()
    const failure = targets.find(item => item.url.startsWith('data:text/html;')
      && item.url.includes(encodeURIComponent('data-status="failure"')))
    if (failure) {
      const screen = devtools(failure.webSocketDebuggerUrl, [])
      await screen.opened
      try {
        await screen.call('Emulation.setFocusEmulationEnabled', { enabled: true })
        const ready = await evaluate(screen, `(() => {
          const button = document.querySelector('button[data-startup-action=quit]')
          button?.focus()
          return Boolean(button && document.activeElement === button)
        })()`)
        if (ready) {
          const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }
          // Quit can close this renderer before CDP acknowledges the key. stop() still checks exit code 0.
          const dispatched = screen.call('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r' })
          await Promise.race([dispatched, instance.exited])
          return
        }
      } finally { screen.close() }
    }
    await sleep(200)
  }
  throw new Error('The recovery screen did not provide a Quit action.')
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { timeout: integrationBudget(300_000), windowsHide: true, ...options })
  assert.ifError(result.error)
  assert.equal(result.status, 0, command + ' failed with exit code ' + result.status)
}

async function installManual({ file, executable, format, env }) {
  if (format === 'deb') {
    assert.equal(executable, '/opt/DS SuperAgent/ds-superagent')
    run('sudo', ['apt-get', 'install', '-y', '--allow-downgrades', file], { stdio: 'inherit' })
    return
  }
  const bundle = '/Applications/DS SuperAgent.app'
  assert.equal(executable, join(bundle, 'Contents', 'MacOS', PRODUCT_NAME))
  await rename(bundle, join(env.RUNNER_TEMP, 'workbench-before-rollback.app'))
  run('ditto', ['-x', '-k', file, '/Applications'])
  run('codesign', ['--verify', '--deep', '--strict', bundle])
}

async function waitForInstaller({ executable, version, windowsInstallation, fingerprint }) {
  assert.equal(executable, join(process.env.LOCALAPPDATA, 'Programs', PRODUCT_NAME, PRODUCT_NAME + '.exe'))
  const payload = join(dirname(executable), 'resources', 'app.asar')
  const expected = await fingerprint(resolve('dist-pack/win-unpacked/resources/app.asar'))
  const deadline = Date.now() + integrationBudget(300_000)
  while (Date.now() < deadline) {
    const status = windowsInstallation(version)
    if (status.version === version && !status.installerRunning && await fingerprint(payload).catch(() => null) === expected) {
      // NSIS --force-run starts the default shell through Explorer. Only close this runner's
      // registered installation so the driver can select the original offline profile and CDP ports.
      run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
        "$ErrorActionPreference = 'Stop'",
        "$exe = Join-Path $env:LOCALAPPDATA 'Programs\\DS SuperAgent\\DS SuperAgent.exe'",
        "$launched = Get-Process -Name 'DS SuperAgent' -ErrorAction SilentlyContinue | Where-Object Path -EQ $exe",
        'foreach ($p in $launched) { if (!$p.HasExited) { $p.Kill() } }',
        'foreach ($p in $launched) { if (!$p.WaitForExit(15000)) { throw "The relaunched fixture app did not exit." } }',
      ].join('\n')])
      console.log('check-packed: NSIS registration and installed app.asar match', version, expected)
      return
    }
    await sleep(1000)
  }
  throw new Error('NSIS did not finish installing the selected version.')
}

function verifyFacts(after, before, version) {
  assert.equal(after.version, version)
  for (const key of ['binding', 'roles', 'messages', 'works', 'enabled', 'mainTokens']) {
    assert.ok(isDeepStrictEqual(before[key], after[key]), 'Rollback changed ' + key)
  }
  assert.ok(after.events.includes('HOST_READY'))
}

export async function checkPackedRollback({ executable, env, before, candidateSha, children, feed,
  appPage, browserClose, devtools, productFacts, checkRestoredMain, windowsInstallation, fingerprint,
  waitForDownloadedUpdate, checkColdUpgrade }) {
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.GITHUB_ACTIONS, 'true')
  const version = metadata.version
  const current = env.NEXT_VERSION
  const { format, suffix, manual } = distribution(process.platform, process.arch, executable.endsWith('.AppImage'))
  const file = resolve('dist-pack', ARTIFACT_PREFIX + '-' + version + '-' + suffix)
  const page = 'https://github.com/' + REPOSITORY + '/releases/tag/v' + version
  const journal = rollbackJournal(env.DS_SUPERAGENT_SHELL_DATA)
  assert.equal(before.version, current)
  assert.ok(['main', 'router', 'worker'].every(role => before.roles[role]?.model))
  assert.equal(new Set(before.works.map(item => item.ticket)).size, 2)
  assert.ok(before.works.every(item => item.ticket && item.session && item.status === 'success'))
  const launch = async (extra = {}) => {
    const { app, ports } = launchPacked(executable, { ...env, ...extra }, { inspectMain: true })
    children.push(app)
    const exited = new Promise(done => app.once('exit', done))
    return { app, exited, ...await ports }
  }
  const stop = async (instance, automatic = false) => {
    instance.cdp?.close()
    instance.main?.close()
    if (!automatic) await browserClose(instance.port)
    const code = await Promise.race([instance.exited, sleep(integrationBudget(90_000), null, { ref: false })])
    assert.equal(code, 0, 'The fixture needs a clean desktop exit, received ' + (code ?? instance.app.signalCode ?? 'timeout'))
  }
  const connect = async (instance, main = false) => {
    const target = await appPage(main ? instance.mainPort : instance.port, Date.now() + integrationBudget(100_000), main, instance.app)
    const cdp = devtools(target.webSocketDebuggerUrl, [])
    await cdp.opened
    return cdp
  }
  const start = async extra => {
    const instance = await launch(extra)
    instance.cdp = await connect(instance)
    await checkRestoredMain(instance.cdp)
    return instance
  }
  const source = await start()
  source.main = await connect(source, true)
  const main = expression => evaluate(source.main, expression)
  const ipc = expression => evaluate(source.cdp, 'window.dsSuperagentApp.updates.' + expression)
  const fixture = await rollbackFixture({ version, file, commitSha: candidateSha, format })
  assert.equal(await main(fixture), true)
  const inputs = { current, version, file: basename(file), page, manual }
  assert.equal(await main('(' + answerDialogs + ')(' + JSON.stringify(inputs) + ')'), true)
  const history = await ipc('history()')
  assert.deepEqual(history.versions, [{ version, filename: basename(file) }])
  assert.equal(history.manual, manual)
  assert.equal(history.format, format)
  const preflight = async (mode, choice, expected = 'compatible') => {
    await main('Object.assign(globalThis.workbenchRollbackFixture, ' + JSON.stringify({ mode, choice, answers: [] }) + ').mode')
    const deadline = Date.now() + integrationBudget(20_000)
    let report
    do {
      report = await ipc('preflight(' + JSON.stringify(version) + ')')
      if (!['blocked', 'backup-required'].includes(report.state)) break
      await sleep(500)
    } while (Date.now() < deadline)
    assert.equal(report.state, expected, 'Preflight: ' + report.state + ' ' + report.reason)
    assert.equal(report.sourceVersion, current)
    return 'prepareRollback(' + JSON.stringify({ version, id: report.id }) + ')'
  }
  const rejected = async (mode, choice, status) => {
    const request = await preflight(mode, choice, mode === 'incompatible' ? 'incompatible' : 'compatible')
    const result = await ipc(request)
    assert.equal(result.state, status, mode + ' ' + (result.reason ?? result.state))
    assert.equal(await ipc('rollbackState()'), null)
    verifyFacts(await productFacts(source.cdp), before, current)
    console.log('check-packed: rollback', format, mode, choice, status)
  }
  await rejected('incompatible', 'cancel', 'incompatible')
  await rejected('normal', 'cancel', 'canceled')
  if (!manual) {
    await rejected('truncated', 'install', 'blocked')
    await rejected('wrong', 'install', 'blocked')
  }
  const runInstall = async (choice, expected) => {
    const request = await preflight('normal', choice)
    const expression = '(() => { const api = window.dsSuperagentApp.updates; window.rollbackSource = true; '
      + 'void Promise.all([api.' + request + ',api.' + request + ']).then(results => {'
      + 'window.rollbackResults = results.map(({ state, reason }) => ({ state, reason })) }); return true })()'
    assert.equal(await evaluate(source.cdp, expression), true)
    const deadline = Date.now() + integrationBudget(180_000)
    let operation
    while (Date.now() < deadline) {
      operation = await journal.read()
      if (operation?.state === expected) return operation
      const results = await evaluate(source.cdp, 'window.rollbackResults').catch(() => null)
      if (results?.some(result => result.state !== expected)) throw new Error('Rollback: ' + JSON.stringify(results))
      await sleep(250)
    }
    throw new Error('Rollback did not reach ' + expected + ' from ' + (operation?.state ?? 'preflight'))
  }
  const reconnect = async () => {
    const deadline = Date.now() + integrationBudget(90_000)
    source.cdp.close()
    while (Date.now() < deadline) {
      source.cdp = await connect(source)
      const loaded = await evaluate(source.cdp, 'Boolean(!window.rollbackSource && document.querySelector("#main-message, [data-workbench-ready]"))').catch(() => false)
      if (loaded) {
        await checkRestoredMain(source.cdp)
        verifyFacts(await productFacts(source.cdp), before, current)
        return
      }
      source.cdp.close()
      await sleep(500)
    }
    throw new Error('The Host did not restart after creating the recovery point.')
  }
  if (!manual) {
    await runInstall('fail-install', 'install-failed')
    assert.deepEqual(await main('workbenchRollbackFixture.answers'), ['backup', 'install'])
    await reconnect()
    console.log('check-packed: failed installer handoff kept the original application available')
  }
  const operation = await runInstall('install', manual ? 'awaiting-installation' : 'installing')
  assert.equal(operation.version, version)
  assert.equal(operation.sourceVersion, current)
  assert.equal(operation.sha256, await fingerprint(file))
  await stop(source, true)
  assert.equal((await journal.read()).state, operation.state)
  if (manual) {
    assert.equal(await readFile(join(env.DS_SUPERAGENT_SHELL_DATA, 'rollback-page'), 'utf8'), page)
    assert.equal(operation.state, 'awaiting-installation')
    await installManual({ file, executable, format, env })
  } else if (format === 'NSIS') await waitForInstaller({ executable, version, windowsInstallation, fingerprint })
  else {
    const marker = await readFile(join(env.DS_SUPERAGENT_SHELL_DATA, 'appimage-relaunch'), 'utf8')
    assert.equal(marker, executable)
    assert.equal(await fingerprint(executable), operation.sha256)
    assert.ok(await fingerprint(executable + '.before-' + operation.id) !== operation.sha256)
  }
  console.log('check-packed: switched package', { format, current, version, manual, sha256: operation.sha256 })
  await checkRollbackRecovery({ operation, env, executable, launch, stop: async instance => {
    await quitRecovery(instance, devtools)
    await stop(instance, true)
  } })
  for (const attempt of [1, 2]) {
    const upgrade = attempt === 2 && feed
    // electron-updater uses LOCALAPPDATA even with an isolated Electron profile. Require a new
    // download here instead of reusing the installer cached by the ordinary upgrade earlier in CI.
    const reopened = await start(upgrade ? { DS_SUPERAGENT_UPDATE_URL: feed.url, LOCALAPPDATA: env.DS_SUPERAGENT_SHELL_DATA } : {})
    const after = await productFacts(reopened.cdp)
    verifyFacts(after, before, version)
    const state = await evaluate(reopened.cdp, 'window.dsSuperagentApp.updates.rollbackState()')
    assert.equal(state.state, 'installed')
    assert.equal(state.actualVersion, version)
    assert.equal(state.id, operation.id)
    assert.equal(state.backupId, operation.backupId)
    console.log('check-packed: rollback verified', { format, version, attempt, roles: Object.keys(after.roles),
      messages: after.messages.length, completedWorks: after.works.length, mainTokens: after.mainTokens })
    if (upgrade) {
      await waitForDownloadedUpdate(reopened.cdp, current, feed)
      await Promise.race([evaluate(reopened.cdp, 'void window.dsSuperagentApp.updates.install()'), reopened.exited])
      await stop(reopened, true)
      await checkColdUpgrade(after, env)
    } else await stop(reopened)
  }
}
