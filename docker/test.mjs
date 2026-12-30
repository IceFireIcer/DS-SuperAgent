import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, request as forward } from 'node:http'
import { connect } from 'node:net'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { t55Question, t55Request } from '../superagent/dsh/dev/t55-controls-model.mjs'

const product = JSON.parse(readFileSync(new URL('../superagent/package.json', import.meta.url), 'utf8'))
const client = readFileSync(new URL('../superagent/dsh/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
let networkCreated = false
const image = process.argv[2] ?? 'ds-superagent:local'
const previousImage = process.argv[3]
const name = `ds-superagent-test-${randomUUID()}`
const data = `${name}-data`
const workspace = `${name}-workspace`
const containers = new Set()
const volumes = []

function docker(args, { allowFailure = false, input } = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8', input,
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  })
  if (!allowFailure && (result.error || result.status !== 0)) {
    throw new Error('docker ' + args[0] + ' failed (' + result.status + '): ' + (result.error?.message ?? profileDiagnostics(result.stderr)))
  }
  return result
}

function mounts(dataVolume = data) {
  return [
    '--mount', `type=volume,src=${dataVolume},dst=/data`,
    '--mount', `type=volume,src=${workspace},dst=/workspace`,
  ]
}

function run(args) {
  const container = `${name}-${containers.size}`
  containers.add(container)
  return docker(['run', '--rm', '--name', container, '--network', 'none', ...mounts(), ...args])
}

function shell(script) {
  return run(['--entrypoint', '/bin/sh', image, '-eu', '-c', script])
}

function stopWeb(server) {
  docker(['stop', '--time', '15', server])
  const exit = docker(['inspect', '--format', '{{.State.ExitCode}}', server]).stdout.trim()
  docker(['rm', server])
  containers.delete(server)
  return exit
}

async function until(label, read) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await setTimeout(250)
  }
  throw new Error('Timed out waiting for ' + label)
}

async function startWeb(uid, gid, { network = 'none', dataVolume = data, trustedHost, release = image } = {}) {
  const server = name + '-web'
  containers.add(server)
  const model = network === 'none' ? [] : ['-e', 'DEEPSEEK_BASE_URL=http://127.0.0.1:8765', '-e', 'DEEPSEEK_API_KEY=mock-key']
  docker([
    'run', '--detach', '--name', server, '--network', network, ...mounts(dataVolume), ...model,
    ...(trustedHost ? ['-e', 'DSH_TRUSTED_HOST=' + trustedHost] : []),
    '-e', 'PUID=' + uid, '-e', 'PGID=' + gid, '-e', 'DSH_TELEMETRY_DISABLED=1', release,
  ])
  const logs = await until('the Web launch URL', () => {
    const result = docker(['logs', server])
    const output = result.stdout + result.stderr
    if (launchPath(output)) return output
    if (docker(['inspect', '--format', '{{.State.Running}}', server]).stdout.trim() === 'false') {
      throw new Error('Web exited before publishing the launch URL. ' + profileDiagnostics(output))
    }
  })
  if (release !== image) {
    const installed = docker(['exec', server, 'node', '-p', 'require("/data/profiles/web/node_modules/ds-superagent/package.json").version'])
    assert.equal('v' + installed.stdout.trim(), release.split(':').at(-1))
    return server
  }
  const version = JSON.parse(logs.match(/^entrypoint: Web profile (.+)$/mu)?.[1] ?? 'null')
  assert.equal(version?.version, product.version)
  assert.equal(version.dsh, product.peerDependencies['@deepseek-ai/dsh-agent'])
  assert.equal(version.client, createHash('sha256').update(client).digest('hex'))
  assert.match(version.host, /^[0-9a-f]{64}$/u)
  console.log('Web installation', version)
  return server
}

// The Web launcher publishes a process-scoped login link. Never include it in
// command arguments, driver diagnostics or the Actions log.
function launchPath(logs) {
  const match = logs.replace(/\x1b\[[0-9;]*m/gu, '').match(/dsh web:\s+https?:\/\/[^\s/]+(\/\?token=[^\s)]+)/u)
  return match?.[1]
}

function profileDiagnostics(output = '') {
  return (output ?? '').split('\n').filter(line => line.startsWith('entrypoint: ')).join('\n')
}

async function checkWebBoot(uid, gid, { dataVolume = data, firstStart = false, release = image, upgrade = false } = {}) {
  const server = await startWeb(uid, gid, { dataVolume, release })
  const logs = docker(['logs', server])
  const input = launchPath(logs.stdout + logs.stderr)
  const preparations = profileDiagnostics(logs.stdout).match(/preparing Web profile/gu) ?? []
  assert.equal(preparations.length, firstStart || upgrade ? 1 : 0, 'Initialize or replace the installation exactly once')
  if (upgrade) assert.match(profileDiagnostics(logs.stdout), /previous Web profile retained/u)
  const probe = async () => {
    const origin = 'http://127.0.0.1:3080'
    const login = await fetch(origin + require('node:fs').readFileSync(0, 'utf8'), { redirect: 'manual' })
    if (login.status !== 303) throw new Error('Web login failed')
    const headers = { cookie: login.headers.get('set-cookie').split(';')[0], 'content-type': 'application/json' }
    const response = await fetch(origin + '/api/product', { method: 'POST', headers, body: JSON.stringify({ endpoint: 'open' }) })
    const result = await response.json()
    if (!response.ok || !result.ok || !result.value.mainSessionId) throw new Error('Product Main failed to open')
    const { instanceId, conversationId, mainId, mainSessionId, routerSessionId } = result.value
    process.stdout.write(JSON.stringify({ instanceId, conversationId, mainId, mainSessionId, routerSessionId }))
  }
  const result = docker(['exec', '-i', server, 'node', '-e', '(' + probe + ')().catch(() => process.exit(1))'], { input, allowFailure: true })
  assert.equal(result.status, 0, 'Authenticated Web product must open under the migrated identity')
  stopWeb(server)
  return JSON.parse(result.stdout)
}

// A stable network namespace keeps both browser authorities and the mock model
// alive while the product container is replaced. Only the runner can reach it.
function startFixture() {
  const fixture = name + '-fixture'
  docker(['network', 'create', '--internal', name])
  networkCreated = true
  containers.add(fixture)
  docker(['run', '--detach', '--name', fixture, '--network', name, '--entrypoint', 'node', image,
    '-e', 'setInterval(() => {}, 60000)'])
  for (const file of ['mock-llm.mjs', 't55-controls-model.mjs', 'preview-acceptance-model.mjs']) {
    docker(['cp', fileURLToPath(new URL('../superagent/dsh/dev/' + file, import.meta.url)), fixture + ':/tmp/'])
  }
  docker(['exec', '--detach', '-e', 'MOCK_T55_CONTROLS=1', '-e', 'MOCK_LOG=/tmp/mock.jsonl', fixture, 'node', '/tmp/mock-llm.mjs'])
  const host = docker(['inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', fixture]).stdout.trim()
  assert.ok(host, 'The internal test bridge needs an IPv4 address')
  return { fixture, host }
}

async function startProxy(host) {
  const proxy = createServer((request, response) => {
    const upstream = forward({ host, port: 3080, path: request.url, method: request.method, headers: request.headers }, reply => {
      response.writeHead(reply.statusCode, reply.headers)
      reply.pipe(response)
    })
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502)
      response.end()
    })
    response.on('close', () => upstream.destroy())
    request.pipe(upstream)
  })
  proxy.on('upgrade', (request, socket, head) => {
    const upstream = connect(3080, host, () => {
      upstream.write('GET ' + request.url + ' HTTP/1.1\r\n')
      for (const [key, value] of Object.entries(request.headers)) upstream.write(key + ': ' + value + '\r\n')
      upstream.write('\r\n')
      upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
    socket.on('close', () => upstream.destroy())
    upstream.on('close', () => socket.destroy())
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  return proxy
}

// Use the Linux runner's ChromeDriver. No package installation or browser
// binary is needed in the product image.
async function startBrowser() {
  const driver = spawn('chromedriver', ['--port=0'], { stdio: ['ignore', 'pipe', 'ignore'] })
  let startup = ''
  driver.stdout.on('data', bytes => { startup += bytes })
  driver.on('error', () => { startup = 'unavailable' })
  try {
    const port = await until('ChromeDriver', () => {
      if (driver.exitCode !== null || startup === 'unavailable') throw new Error('ChromeDriver is required on the Linux runner')
      return startup.match(/started successfully on port (\d+)/iu)?.[1]
    })
    const post = async (path, body) => {
      const response = await fetch('http://127.0.0.1:' + port + '/session' + path, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(45_000) })
      if (!response.ok) throw new Error('ChromeDriver request failed (' + response.status + ')')
      return (await response.json()).value
    }
    const session = await post('', { capabilities: { alwaysMatch: { browserName: 'chrome',
      'goog:chromeOptions': { args: ['--headless', '--incognito', '--no-proxy-server', '--window-size=1280,900'] } } } })
    const path = '/' + session.sessionId
    const evaluate = async (callback, ...args) => {
      const result = await post(path + '/execute/async', {
        script: 'const done = arguments[arguments.length - 1]; (' + callback + ')(...arguments).then(value => done({value}), () => done({failed:true}))', args,
      })
      assert.equal(result.failed, undefined, 'Web page request failed')
      return result.value
    }
    return {
      async navigate(url) {
        await post(path + '/url', { url })
        await until('the product composer', () => evaluate(async () => Boolean(document.querySelector('.bt-main-composer #main-message'))))
      },
      async verifyClient() {
        const served = await evaluate(async (source, version) => {
          const html = document.documentElement.innerHTML
          const urls = performance.getEntriesByType('resource').map(entry => entry.name)
            .filter(url => url.includes('/plugins/??') && url.includes('ds-superagent'))
          const diagnostics = { urls: urls.length, release: html.includes(version), candidate: false }
          for (const url of new Set(urls)) {
            const response = await fetch(url)
            if (!response.ok) continue
            const combo = await response.text()
            // DSH wraps the module in the combo response. Match the complete installed file,
            // including its trailing newline. startWeb compares its exact digest independently.
            if (combo.includes(source)) {
              diagnostics.candidate = true
              break
            }
          }
          return diagnostics
        }, client, product.peerDependencies['@deepseek-ai/dsh-agent'])
        assert.ok(served.candidate && served.release, 'Expected the complete client and pinned release: ' + JSON.stringify(served))
      },
      async nativeInput(sessionId, text) {
        return evaluate(async (sessionId, text, rpcId) => {
          const response = await fetch('/api/session/events', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/events',
              payload: { args: { request: { address: { kind: 'session', sessionId } } } } }) })
          const { result } = await response.json()
          if (!response.ok || !result?.ok) throw new Error('Native history unavailable')
          return result.value.records.filter(({ event }) => event.type === 'user/message' &&
            event.data.content.some(part => part.type === 'text' && part.text === text)).map(({ event }) => event.data.id)
        }, sessionId, text, randomUUID())
      },
      async call(endpoint, payload = {}, expectedError) {
        const result = await evaluate(async (endpoint, payload) => {
          const response = await fetch('/api/product', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ endpoint, payload }) })
          const body = await response.json().catch(() => undefined)
          if (body && typeof body.ok === 'boolean') return body
          return { invalidJson: !body, httpStatus: response.status }
        }, endpoint, payload)
        if (result.httpStatus) throw Object.assign(new Error(endpoint + ' returned HTTP ' + result.httpStatus
          + (result.invalidJson ? ' without a product response' : '')), { status: result.httpStatus })
        if (expectedError) {
          assert.equal(result.ok, false, endpoint)
          assert.equal(result.error.code, expectedError, endpoint)
          return
        }
        assert.equal(result.ok, true, endpoint + ' failed: ' + result.error?.code)
        return result.value
      },
      async close() {
        try { await fetch('http://127.0.0.1:' + port + '/session' + path, { method: 'DELETE', signal: AbortSignal.timeout(5000) }) }
        finally { driver.kill() }
      },
    }
  } catch (error) {
    driver.kill()
    throw error
  }
}

function failedBoot(reason) {
  const result = docker(['run', '--rm', '--network', 'none', ...mounts(), image, '--help'], { allowFailure: true })
  assert.equal(result.status, 1, 'The entrypoint must refuse this volume')
  assert.match(profileDiagnostics(result.stderr), reason)
  assert.match(profileDiagnostics(result.stderr), /DATA_DIR/u)
}

function simulateOldInstall(change) {
  const alter = mode => {
    const fs = require('node:fs')
    const profile = '/data/profiles/web'
    const dir = profile + '/node_modules/ds-superagent'
    if (mode === 'missing-install') {
      fs.renameSync(dir, dir + '.missing')
    } else if (mode === 'old-version') {
      const pkg = require(dir + '/package.json')
      pkg.version = '0.0.1'
      fs.writeFileSync(dir + '/package.json', JSON.stringify(pkg))
      fs.unlinkSync(profile + '/.ds-superagent-image.json')
      fs.appendFileSync(profile + '/cordis.patch.yml', '\n# retained profile settings\n')
    } else {
      const file = mode === 'same-version-client' ? 'dsh/client.js' : 'dist/index.js'
      fs.appendFileSync(dir + '/' + file, '\n// previous image\n')
    }
  }
  run(['--entrypoint', 'node', image, '-e', '(' + alter + ')(process.argv[1])', change])
}

function checkFailedUpgrade() {
  // With no write permission on the parent the service user can stage a
  // replacement, but cannot move the original out of the way.
  const digest = () => shell(`
    cd /data/profiles/web
    sha256sum package.json cordis.patch.yml node_modules/ds-superagent/dist/index.js /data/core/state.sqlite /workspace/keep.txt
  `).stdout
  const before = digest()
  shell('chmod 500 /data/profiles')
  try {
    failedBoot(/Web profile preparation failed \(EACCES\)/u)
    assert.equal(digest(), before, 'Failed activation must leave the original files in place')
    shell(`
      test -s /data/.ds-superagent-upgrade-*/versions.json
      jq -e '.previous.version == "0.0.1" and (.target.host | length == 64)' /data/.ds-superagent-upgrade-*/versions.json > /dev/null
      test -z "$(find /data -name next -path '/data/.ds-superagent-upgrade-*/next' -print -quit)"
    `)
  } finally {
    shell('chmod 700 /data/profiles')
  }
}

async function checkProductRestarts(browser, origins, fixture) {
  const { call } = browser
  const connection = { network: 'container:' + fixture, trustedHost: new URL(origins[0]).hostname }
  let server = await startWeb(1000, 1000, connection)
  const logs = docker(['logs', server])
  const login = launchPath(logs.stdout + logs.stderr)
  const mounts = JSON.parse(docker(['inspect', '--format', '{{json .Mounts}}', server]).stdout)
  assert.deepEqual(mounts.filter(mount => mount.RW).map(mount => mount.Destination).sort(), ['/data', '/workspace'])
  assert.equal(docker(['exec', '--user', '1000:1000', server, 'readlink', '/proc/1/cwd']).stdout.trim(), '/workspace')
  console.log('Writable volumes: /data and /workspace, Host cwd: /workspace')
  await browser.navigate(origins[0] + login)
  await browser.verifyClient()
  const openMain = async () => {
    const { instanceId, conversationId, mainId, mainSessionId, routerSessionId } = await call('open')
    return { instanceId, conversationId, mainId, mainSessionId, routerSessionId }
  }
  const binding = await openMain()
  const { instanceId, conversationId, mainId, mainSessionId, routerSessionId } = binding
  assert.ok(instanceId && conversationId && mainId && mainSessionId && routerSessionId)
  const address = { instanceId, conversationId }
  const history = () => call('history', address)
  const first = await history()
  assert.ok(first.inputScope)
  const options = await call('directory-options', { instanceId })
  assert.equal(options.default.root, '/workspace')
  const { environmentId } = options.default
  const execution = await call('execution-options', { instanceId })
  assert.ok(execution.environments.some(item => item.id === environmentId && item.kind === 'local' && item.eligible))
  shell('ln -s /data /workspace/outside')
  for (const path of ['/data/profiles', '/tmp', '/workspace/outside', '/workspace/../opt']) {
    await call('directory-register', { instanceId, commandId: randomUUID(), path }, 'PATH_DENIED')
  }
  assert.equal((await call('directory-register', { instanceId, commandId: randomUUID(), path: '/workspace' })).id, environmentId)
  await call('browser-list', { instanceId }, 'UNAVAILABLE')
  await call('classic-open', { instanceId }, 'CLASSIC_DENIED')
  console.log('PASS: authorized local workspace, protected paths and unavailable desktop bridges')

  // Each authority has its own browser login. Keep that browser profile across replacements.
  await browser.navigate(origins[1] + login)
  await browser.verifyClient()
  assert.deepEqual(await openMain(), binding)
  const command = { ...address, commandId: 'docker-parallel', text: t55Request, environmentId, waitFor: 'accepted' }
  const sent = await call('send', command)
  const alpha = page => page.works.find(item => item.brief.goal === 'T55 alpha note')
  const beta = page => page.works.find(item => item.brief.goal === 'T55 beta note')
  const initial = await until('the waiting question and running Worker', async () => {
    const page = await history()
    return alpha(page)?.control?.attention?.question === t55Question && alpha(page).control.permissions.canAnswer &&
      beta(page)?.control?.assignment?.state === 'running' && page
  }).catch(async error => {
    const page = await history()
    const tools = docker(['exec', fixture, 'jq', '-c',
      '{reply: (.block.name // .block.type), prompt: (.user | contains("T55:")), delegate: (.tools | index("delegate_work") != null)}',
      '/tmp/mock.jsonl'], { allowFailure: true })
    console.log('Worker setup', { responses: tools.stdout.trim().split('\n').slice(-20),
      phases: page.works.map(item => [item.receipt?.status, item.control?.assignment?.state, item.control?.attention?.status]) })
    throw error
  })
  const originalInput = await browser.nativeInput(mainSessionId, t55Request)
  assert.ok(originalInput.length === 1 && originalInput[0], 'The Main Session must contain exactly one original input')
  const waiting = alpha(initial).control
  const executing = beta(initial).control
  assert.equal(new Set([mainSessionId, routerSessionId, waiting.assignment.sessionId, executing.assignment.sessionId]).size, 4)
  const workTarget = { ...address, mainId, workBriefId: alpha(initial).brief.id,
    workItemId: waiting.workItemId, ticketId: waiting.ticketId }
  const deliveries = async (target = workTarget) => {
    const review = await call('delivery-review', target)
    assert.ok(!review.cursor)
    return review.items.filter(item => item.purpose === 'result')
  }
  const runningTarget = { ...workTarget, workBriefId: beta(initial).brief.id,
    workItemId: executing.workItemId, ticketId: executing.ticketId }
  const observations = await call('observe-list', { ...address, limit: 100 })
  const worker = observations.items.find(item => item.role === 'worker' && item.ticketId === executing.ticketId)
  assert.ok(worker, 'The running Worker must be observable in the original Main')
  const originalWorker = () => call('observe-read', { ...address, observationId: worker.id,
    generation: executing.assignment.generation, limit: 100 })
  await until('the running Worker Session', async () => {
    const detail = await originalWorker()
    return detail.historyStatus === 'available' && detail.events.length > 0
  })
  assert.deepEqual(await deliveries(runningTarget), [])
  let betaReceipt
  const checkWorker = async () => {
    const detail = await originalWorker()
    assert.equal(detail.sessionId, executing.assignment.sessionId)
    assert.equal(detail.historyStatus, 'available')
    assert.ok(detail.events.length > 0, 'The original Worker history must remain readable')
    assert.ok(detail.generations.some(row => row.generation === executing.assignment.generation &&
      row.assignmentId === executing.assignment.id && row.sessionId === executing.assignment.sessionId))
    const active = detail.generations.filter(row => row.current)
    assert.ok(active.length <= 1, 'Recovery must not create multiple current generations')
    const results = await deliveries(runningTarget)
    assert.ok(results.length <= 1 && results.every(item => item.attempts <= 1), 'A restart duplicated a Worker result')
    if (betaReceipt) assert.deepEqual(results, [betaReceipt])
    if (results[0]?.state === 'sent') betaReceipt = results[0]
    return active[0]?.generation
  }
  let restartAfter = 0
  const stopForReplacement = () => {
    const exit = stopWeb(server)
    // A killed process cannot release the default 30-second Host lease.
    restartAfter = exit === '0' ? 0 : Date.now() + 30_000
    console.log('Web stopped for replacement', { exit })
  }
  const checkRebuilt = async (phase, receipt) => {
    if (restartAfter > Date.now()) await setTimeout(restartAfter - Date.now())
    server = await startWeb(1000, 1000, connection)
    const restartLogs = docker(['logs', server])
    const output = profileDiagnostics(restartLogs.stdout)
    assert.match(output, /previous Web profile retained/u)
    shell(`
      grep -q 'retained profile settings' /data/profiles/web/cordis.patch.yml
      grep -q 'retained home settings' /data/cordis.patch.yml
      test -s /data/core/state.sqlite
      test "$(cat /workspace/keep.txt)" = untouched
      cd /data/profiles/web
      node -e 'const spec = require("./package.json").dependencies["ds-superagent"]; require("node:fs").accessSync(spec.replace(/^file:/, ""))'
    `)
    let currentGeneration
    for (const origin of origins) {
      await browser.navigate(origin + '/')
      let reopened
      try {
        reopened = await openMain()
      } catch (error) {
        if (![401, 403, 404].includes(error.status)) throw error
        console.log('Reopening with the replacement Web login', { phase, status: error.status, proxy: origin === origins[1] })
        const path = launchPath(restartLogs.stdout + restartLogs.stderr)
        assert.ok(path, 'The replacement must publish its own Web login')
        await browser.navigate(origin + path)
        // The Web shell can load before Host recovery registers the product route.
        reopened = await until('the authenticated product route after ' + phase, async () => {
          try { return await openMain() }
          catch (retry) { if (retry.status !== 404) throw retry }
        }).catch(failure => {
          const logs = docker(['logs', server])
          const output = logs.stdout + logs.stderr
          const signals = ['HOST_NOT_ACTIVE', 'HOST_LEASE', 'HOST_CONFLICT', 'already active', 'database is locked',
            'SQLITE_', 'EACCES', 'ENOENT', 'STALE_ASSIGNMENT', 'recovery', 'failed to apply', 'TypeError', 'ReferenceError']
          console.log('Worker setup after replacement', { phase, signals: signals.filter(signal => output.includes(signal)) })
          throw failure
        })
      }
      await browser.verifyClient()
      assert.deepEqual(reopened, binding)
      assert.equal((await call('directory-options', { instanceId })).default.environmentId, environmentId)
      const page = await history()
      assert.equal(page.inputScope, first.inputScope)
      assert.deepEqual(await browser.nativeInput(mainSessionId, t55Request), originalInput)
      assert.deepEqual(page.messages.filter(message => message.role === 'user' && message.text === t55Request)
        .map(message => message.id), [sent.messageId])
      assert.equal(page.works.length, 2)
      assert.equal(beta(page).control.ticketId, executing.ticketId)
      currentGeneration = await checkWorker()
      const current = alpha(page).control
      assert.equal(current.ticketId, waiting.ticketId)
      assert.equal(current.assignment.sessionId, waiting.assignment.sessionId)
      const board = await call('work-board', address)
      const pending = board.items.filter(item => item.ticketId === waiting.ticketId && item.question?.permissions.canAnswer)
      if (receipt) {
        assert.equal(alpha(page).outcome.status, 'success')
        assert.equal(pending.length, 0)
        assert.deepEqual(await deliveries(), [receipt])
      } else {
        assert.equal(current.assignment.id, waiting.assignment.id)
        assert.equal(current.attention.id, waiting.attention.id)
        assert.equal(current.attention.status, 'waiting')
        assert.equal(current.permissions.canAnswer, true)
        assert.ok(pending.some(item => item.question.attention.id === waiting.attention.id))
        assert.deepEqual(await deliveries(), [])
      }
    }
    console.log('PASS: direct and proxied reconnect', { phase, mainSessionId, routerSessionId,
      workerSessionId: waiting.assignment.sessionId, ticketId: waiting.ticketId, attempts: receipt?.attempts ?? 0,
      runningTicket: executing.ticketId, originalGeneration: executing.assignment.generation, currentGeneration })
  }

  assert.equal(beta(await history()).control.assignment.state, 'running')
  stopForReplacement()
  simulateOldInstall('old-version')
  checkFailedUpgrade()
  await checkRebuilt('executing')
  shell('grep -q "0.0.1" /data/.ds-superagent-upgrade-*/previous/node_modules/ds-superagent/package.json')
  stopForReplacement()
  simulateOldInstall('same-version-host')
  await checkRebuilt('waiting')
  shell('cmp /data/profiles/web/node_modules/ds-superagent/dist/index.js /opt/dsh-template/profiles/web/node_modules/ds-superagent/dist/index.js')
  const { attention, assignment, ticketVersion } = alpha(await history()).control
  const answer = { ...address, commandId: 'docker-answer', text: 'Yes', workItemId: waiting.workItemId,
    ticketId: waiting.ticketId, expectedGeneration: assignment.generation, expectedDirectionVersion: ticketVersion,
    attentionId: attention.id, attentionVersion: attention.version }
  const accepted = await call('work-answer', answer)
  const receipt = await until('the local result receipt', async () => {
    if (alpha(await history()).outcome?.status !== 'success') return
    const results = await deliveries()
    if (results.some(item => item.state === 'sent')) {
      assert.equal(results.length, 1)
      assert.equal(results[0].attempts, 1)
      return results[0]
    }
  })
  const artifact = '/workspace/alpha.txt'
  assert.equal(docker(['exec', server, 'cat', artifact]).stdout, 'T55 verified text\n')
  stopForReplacement()
  simulateOldInstall('same-version-client')
  await checkRebuilt('delivered', receipt)
  assert.equal((await call('send', command)).messageId, sent.messageId)
  assert.equal((await call('work-answer', answer)).input.id, accepted.input.id)
  assert.deepEqual(await deliveries(), [receipt])
  assert.deepEqual(await browser.nativeInput(mainSessionId, t55Request), originalInput)
  assert.equal(docker(['exec', server, 'cat', artifact]).stdout, 'T55 verified text\n')
  stopForReplacement()
  simulateOldInstall('missing-install')
  await checkRebuilt('repaired', receipt)
  stopWeb(server)
}

async function checkWebProduct() {
  const { fixture, host } = startFixture()
  const proxy = await startProxy(host)
  try {
    const browser = await startBrowser()
    try {
      await checkProductRestarts(browser, ['http://' + host + ':3080', 'http://127.0.0.1:' + proxy.address().port], fixture)
    } finally { await browser.close() }
  } finally {
    proxy.close()
    proxy.closeAllConnections()
  }
}

function checkDataOwner(uid, gid) {
  shell(`
    test -z "$(find -P /data -xdev \\( ! -uid ${uid} -o ! -gid ${gid} \\) -print -quit)"
    test "$(stat -c %a /data/profiles/web/package.json)" = 600
    test "$(cat /data/review-state.txt)" = preserved
    test "$(stat -c %u:%g /workspace)" = 2345:2346
    test "$(stat -c %u:%g /workspace/keep.txt)" = 2345:2346
    test "$(cat /workspace/keep.txt)" = untouched
  `)
}

try {
  const empty = name + '-empty'
  for (const volume of [data, workspace, empty]) {
    docker(['volume', 'create', volume])
    volumes.push(volume)
  }

  shell(`
    test "$(stat -c %a /usr/local/bin/entrypoint.sh)" = 755
    /bin/sh -n /usr/local/bin/entrypoint.sh
  `)
  await checkWebBoot(1000, 1000, { dataVolume: empty, firstStart: true })
  await checkWebBoot(1000, 1000, { dataVolume: empty })
  console.log('PASS: empty volume initialized exactly once across two authenticated Main opens')
  if (previousImage) {
    const released = name + '-released'
    docker(['volume', 'create', released])
    volumes.push(released)
    const original = await checkWebBoot(1000, 1000, { dataVolume: released, release: previousImage })
    assert.ok(original.mainId && original.routerSessionId)
    assert.deepEqual(await checkWebBoot(1000, 1000, { dataVolume: released, upgrade: true }), original)
    assert.deepEqual(await checkWebBoot(1000, 1000, { dataVolume: released }), original)
    console.log('PASS: published profile, original conversation and both native Sessions survived upgrade and restart', previousImage)
  }
  shell(`
    cat > /data/cordis.patch.yml <<'PATCH'
# retained home settings
- id: superagent
  config:
    main: { provider: deepseek-official, model: deepseek-flash }
    router: { provider: deepseek-official, model: deepseek-flash }
    worker: { provider: deepseek-official, model: deepseek-flash }
PATCH
    printf untouched > /workspace/keep.txt
    chown 1000:1000 /workspace
  `)
  await checkWebProduct()
  shell(`
    test "$(stat -c %u:%g /data/profiles/web/package.json)" = 1000:1000
    printf preserved > /data/review-state.txt
    chmod 600 /data/review-state.txt
    chown 1000:1000 /data/review-state.txt
    test "$(cat /workspace/keep.txt)" = untouched
    chown 2345:2346 /workspace /workspace/keep.txt
    ln -s /workspace /data/workspace-link
    ln -s /workspace/keep.txt /data/file-link
    ln -s /missing-target /data/dangling-link
  `)
  console.log('PASS: executable entrypoint and first start')

  const legacyData = `${name}-legacy-data`
  docker(['volume', 'create', legacyData])
  volumes.push(legacyData)
  docker([
    'run', '--rm', '--network', 'none',
    '--mount', `type=volume,src=${legacyData},dst=/data`,
    '--entrypoint', '/bin/sh', image, '-eu', '-c',
    'mkdir -p /data/profiles/web && printf "{\\"name\\":\\"web\\",\\"dependencies\\":{\\"removed-plugin\\":\\"0.2.5\\"}}" > /data/profiles/web/package.json',
  ])
  const legacyMount = ['--mount', 'type=volume,src=' + legacyData + ',dst=/data']
  const oldManifest = () => docker(['run', '--rm', '--network', 'none', ...legacyMount,
    '--entrypoint', 'stat', image, '-c', '%u:%g:%a:%s', '/data/profiles/web/package.json']).stdout
  const original = oldManifest()
  const legacy = docker([
    'run', '--rm', '--network', 'none',
    '--mount', `type=volume,src=${legacyData},dst=/data`, image, '--help',
  ], { allowFailure: true })
  assert.equal(legacy.status, 1, 'a pre-R5 profile must fail closed')
  assert.equal(oldManifest(), original, 'Rejected legacy data must retain its original owner and mode')
  assert.match(profileDiagnostics(legacy.stderr), /predates the R5 product/u)
  console.log('PASS: pre-R5 data fails closed without importing the old team')

  // Simulate a stopped upgrade between the two renames on a populated volume.
  shell('mv /data/profiles/web /data/held-web')
  try {
    failedBoot(/Existing data has no Web profile/u)
    shell('test ! -e /data/profiles/web && test -s /data/held-web/package.json && test -s /data/core/state.sqlite')
  } finally {
    shell('mv /data/held-web /data/profiles/web')
  }
  shell('mv /data/profiles/web/package.json /data/profiles/web/held.json')
  try {
    failedBoot(/Missing or linked Web profile manifest/u)
    shell('test ! -e /data/profiles/web/package.json && test -s /data/profiles/web/held.json')
  } finally {
    shell('mv /data/profiles/web/held.json /data/profiles/web/package.json')
  }
  console.log('PASS: interrupted switch and incomplete Web profile retain existing data')

  await checkWebBoot(1234, 1234)
  checkDataOwner(1234, 1234)
  console.log('PASS: UID/GID migration preserves data and workspace link targets')

  await checkWebBoot(1234, 1235)
  checkDataOwner(1234, 1235)
  shell(`
    mkdir -p /data/restored
    printf restored > /data/restored/private.txt
    chmod 700 /data/restored
    chmod 600 /data/restored/private.txt
    chown -R 3456:3457 /data/restored
  `)
  await checkWebBoot(1234, 1235)
  checkDataOwner(1234, 1235)
  console.log('PASS: group-only migration and restored files with mixed ownership')

  const server = await startWeb(1234, 1235)
  const processOwner = docker(['exec', server, 'stat', '-c', '%u:%g', '/proc/1']).stdout.trim()
  assert.equal(processOwner, '1234:1235', 'web process must run under the new identity')
  const identity = docker(['exec', server, 'gosu', 'node', 'id']).stdout
  assert.match(identity, /uid=1234\(node\) gid=1235\(node\)/)
  docker(['exec', server, 'gosu', 'node', '/bin/sh', '-eu', '-c', `
    test "$(cat /data/review-state.txt)" = preserved
    test "$(cat /data/restored/private.txt)" = restored
    test -w /data/profiles/web/package.json
  `])
  console.log('PASS: web startup and private data access under the new identity')
} finally {
  for (const container of containers) {
    docker(['rm', '--force', container], { allowFailure: true })
  }
  if (networkCreated) docker(['network', 'rm', name])
  for (const volume of volumes) {
    docker(['volume', 'rm', volume])
  }
}
