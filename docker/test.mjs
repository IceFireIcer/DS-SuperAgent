import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'

const image = process.argv[2] ?? 'ds-superagent:local'
const previousImage = process.argv[3]
const name = `ds-superagent-test-${randomUUID()}`
const data = `${name}-data`
const workspace = `${name}-workspace`
const containers = new Set()
const volumes = []

function docker(args, { allowFailure = false, input } = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input,
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  })
  if (!allowFailure && (result.error || result.status !== 0)) {
    const detail = args[0] === 'logs' ? profileDiagnostics(result.stderr) : result.stderr
    throw new Error(`docker ${args[0]} failed (${result.status}): ${result.error?.message ?? detail}`)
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

async function startWeb(uid, gid, { dataVolume = data, release = image } = {}) {
  const server = `${name}-web`
  containers.add(server)
  docker([
    'run', '--detach', '--name', server, '--network', 'none', ...mounts(dataVolume),
    '-e', `PUID=${uid}`, '-e', `PGID=${gid}`, '-e', 'DSH_TELEMETRY_DISABLED=1', release,
  ])
  const probe = `
    const response = await fetch('http://127.0.0.1:3080/', { signal: AbortSignal.timeout(2000) });
    if (![200, 401].includes(response.status)) throw new Error('Unexpected HTTP status: ' + response.status);
  `
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    if (docker(['exec', server, 'node', '--input-type=module', '-e', probe], { allowFailure: true }).status === 0) return server
    await setTimeout(300)
  }
  const logs = docker(['logs', server], { allowFailure: true })
  const state = docker(['inspect', '--format', '{{json .State}}', server], { allowFailure: true })
  console.error(`web container state:\n${state.stdout}${state.stderr}`)
  console.error(profileDiagnostics(logs.stdout + logs.stderr))
  throw new Error(`Web server did not answer HTTP after startup as ${uid}:${gid}.`)
}

function stopWeb(server) {
  docker(['stop', '--time', '10', server])
  docker(['rm', server])
  containers.delete(server)
}

async function checkWebBoot(uid, gid) {
  stopWeb(await startWeb(uid, gid))
}

function profileDiagnostics(output = '') {
  return (output ?? '').split('\n').filter(line => line.startsWith('entrypoint: ')).join('\n')
}

// The Web launcher publishes a process-scoped login link. Never include it in
// command arguments, diagnostics or logs.
function launchPath(logs) {
  const match = logs.replace(/\x1b\[[0-9;]*m/gu, '').match(/dsh web:\s+https?:\/\/[^\s/]+(\/\?token=[^\s)]+)/u)
  return match?.[1]
}

function checkInstallation(output, phase) {
  const product = JSON.parse(readFileSync(new URL('../superagent/package.json', import.meta.url), 'utf8'))
  const client = readFileSync(new URL('../superagent/dsh/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const logs = profileDiagnostics(output)
  const preparations = logs.match(/preparing Web profile/gu) ?? []
  assert.equal(preparations.length, phase === 'restart' ? 0 : 1, 'Initialize or replace the installation exactly once')
  if (phase === 'upgrade') assert.match(logs, /previous Web profile retained/u)
  const version = JSON.parse(logs.match(/^entrypoint: Web profile (.+)$/mu)?.[1] ?? 'null')
  assert.equal(version?.version, product.version)
  assert.equal(version.dsh, product.peerDependencies['@deepseek-ai/dsh-agent'])
  assert.equal(version.client, createHash('sha256').update(client).digest('hex'))
  assert.match(version.host, /^[0-9a-f]{64}$/u)
  console.log('Web installation', version)
}

async function inspectWeb(dataVolume, release, phase) {
  const server = await startWeb(1000, 1000, { dataVolume, release })
  // HTTP can be listening before the launcher has printed this process's login link.
  const deadline = Date.now() + 30_000
  let output, input
  do {
    const logs = docker(['logs', server])
    output = logs.stdout + logs.stderr
    input = launchPath(output)
    if (input) break
    await setTimeout(250)
  } while (Date.now() < deadline)
  assert.ok(input, 'Web must supply a login URL')
  if (phase === 'previous') {
    const installed = docker(['exec', server, 'node', '-p', 'require("/data/profiles/web/node_modules/ds-superagent/package.json").version'])
    assert.equal('v' + installed.stdout.trim(), release.split(':').at(-1))
  } else {
    checkInstallation(output, phase)
    const owners = docker(['exec', server, 'stat', '-c', '%u:%g', '/data', '/data/profiles/web', '/workspace'])
    assert.deepEqual(owners.stdout.trim().split(/\s+/u), ['1000:1000', '1000:1000', '1000:1000'])
  }
  const probe = async () => {
    const origin = 'http://127.0.0.1:3080'
    const login = await fetch(origin + require('node:fs').readFileSync(0, 'utf8'), { redirect: 'manual' })
    if (login.status !== 303) throw new Error('Web login failed')
    const headers = { cookie: login.headers.get('set-cookie').split(';')[0], 'content-type': 'application/json' }
    // The Web listener can become ready before the Host registers the product route.
    const deadline = Date.now() + 30_000
    let response
    do {
      response = await fetch(origin + '/api/product', { method: 'POST', headers, body: JSON.stringify({ endpoint: 'open' }) })
      if (response.status !== 404) break
      await response.body.cancel()
      await new Promise(resolve => setTimeout(resolve, 250))
    } while (Date.now() < deadline)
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

async function checkUpgrade() {
  const empty = name + '-empty'
  const released = name + '-released'
  for (const volume of [empty, released]) {
    docker(['volume', 'create', volume])
    volumes.push(volume)
  }
  const fresh = await inspectWeb(empty, image, 'initialize')
  assert.deepEqual(await inspectWeb(empty, image, 'restart'), fresh)
  console.log('PASS: empty volume initialized exactly once across two authenticated Main opens')
  const original = await inspectWeb(released, previousImage, 'previous')
  assert.ok(original.mainId && original.routerSessionId)
  assert.deepEqual(await inspectWeb(released, image, 'upgrade'), original)
  assert.deepEqual(await inspectWeb(released, image, 'restart'), original)
  console.log('PASS: published profile, original conversation and both native Sessions survived upgrade and restart', previousImage)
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
  for (const volume of [data, workspace]) {
    docker(['volume', 'create', volume])
    volumes.push(volume)
  }

  shell(`
    test "$(stat -c %a /usr/local/bin/entrypoint.sh)" = 755
    /bin/sh -n /usr/local/bin/entrypoint.sh
  `)
  if (previousImage) await checkUpgrade()
  await checkWebBoot(1000, 1000)
  shell(`
    test "$(stat -c %u:%g /data/profiles/web/package.json)" = 1000:1000
    printf preserved > /data/review-state.txt
    chmod 600 /data/review-state.txt
    chown 1000:1000 /data/review-state.txt
    printf untouched > /workspace/keep.txt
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
  const legacy = docker([
    'run', '--rm', '--network', 'none',
    '--mount', `type=volume,src=${legacyData},dst=/data`, image, '--help',
  ], { allowFailure: true })
  assert.notEqual(legacy.status, 0, 'a pre-R5 profile must fail closed')
  assert.match(legacy.stderr, /predates the R5 product/u)
  console.log('PASS: pre-R5 data fails closed without importing the old team')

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
  for (const volume of volumes) {
    docker(['volume', 'rm', volume])
  }
}
