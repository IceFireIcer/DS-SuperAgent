import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.platform, 'linux')
assert.ok(process.getuid() > 0)
const root = await mkdtemp(join(process.env.RUNNER_TEMP, 'cc-extension-'))
for (const key of Object.keys(process.env)) if (/^(?:DS_SUPERAGENT_|DSH_|DEEPSEEK_)/iu.test(key)) delete process.env[key]
process.env.DSH_HOME = join(root, 'profile')
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.DS_SUPERAGENT_WORKSPACE = join(root, 'workspace')
await mkdir(process.env.DS_SUPERAGENT_WORKSPACE)
const app = createRequire(new URL('../app/package.json', import.meta.url))
const imported = name => import(pathToFileURL(app.resolve(name)).href)
const { runProfile } = await imported('@deepseek-ai/dsh/profile-boot')
const { composeEntries, loadLayeredEnv } = await imported('@deepseek-ai/dsh-app-boot')
const { INSTALL_ANCHOR, SUPERAGENT_PROFILE, appProfileLaunch, loadAppProfile } = await import('../app/src/profile.mjs')
const pnpm = fileURLToPath(new URL('../app/node_modules/pnpm/bin/pnpm.mjs', import.meta.url))
const name = '@deepseek-ai/dsh-subagent-codex'
const version = '0.3.0-rc.1'
const registry = 'https://registry.npmjs.org/'
const output = console.log.bind(console)
console.log = () => {}
const diagnostic = value => /^[a-zA-Z0-9_-]{1,72}$/u.test(value ?? '') ? value : undefined
let stage = 'boot'
let application
async function boot() {
  const profile = loadAppProfile()
  const { patchFiles, environment } = appProfileLaunch(profile, { environment: loadLayeredEnv('dsh', process.env.DS_SUPERAGENT_WORKSPACE) })
  const entries = composeEntries(profile.layers.map(layer => layer.patches))
  const manager = entries.find(entry => entry.name === '@deepseek-ai/dsh-plugin-manager')
  assert.ok(manager?.id)
  const config = join(root, 'extension.patch.yml')
  await writeFile(config, JSON.stringify([
    { id: manager.id, config: { registry, fallbackRegistries: [] } },
    { id: 'superagent', config: { main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
      worker: { provider: 'mock', model: 'worker' } } },
  ]))
  application = await runProfile({ environment, profile: SUPERAGENT_PROFILE,
    resolvedProfile: { profile, installAnchor: INSTALL_ANCHOR }, patchFiles: [...patchFiles, config],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    packageManager: { command: process.execPath, args: ['--expose-internals', pnpm] } })
  const host = application.ctx.get('superagentProduct')
  const service = application.ctx.get('pluginManager')
  assert.ok(host && service)
  const { instanceId } = await host.dispatch('open')
  return { service, command: (action, request) => host.dispatch('capability-' + action, { instanceId, ...request }) }
}
const update = (request, commandId) => ({ id: request.id, expectedRevision: request.revision, commandId })
function report(result) {
  output(JSON.stringify({ stage, name, version, phase: result.installation.phase, application: diagnostic(result.installation.application),
    error: diagnostic(result.installation.errorCode), stages: result.request.stages }))
}
try {
  const { command, service } = await boot()
  stage = 'initial-discovery'
  const [initial] = await service.listBundles({ names: [name] })
  assert.equal(initial.availability, 'missing')
  assert.equal(initial.installed, false)
  assert.deepEqual((await service.registries()).fallbackRegistries, [])
  stage = 'approval'
  const draft = await command('request', { commandId: 'review-plugin', candidate: { kind: 'agent-plugin', source: registry,
    name, version, dependencies: [] }, permissions: [], requiresRestart: true, environment: 'current-profile',
    purpose: 'Check the official optional plugin without launching a child.' })
  const rejected = await command('request-review', { ...update(draft, 'reject'), approved: false })
  await assert.rejects(command('request-install', update(rejected, 'reject-install')), { code: 'GRANT_DENIED' })
  const approved = await command('request-review', { ...update(rejected, 'allow'), approved: true })
  stage = 'install-disabled'
  const input = update(approved, 'install')
  const installed = await command('request-install', input)
  report(installed)
  assert.equal(installed.request.stages.installation, 'complete')
  const [bundle] = await service.listBundles({ names: [name] })
  assert.equal(bundle.availability, 'profile')
  assert.equal(bundle.version, version)
  assert.equal(bundle.installed, true)
  assert.equal(bundle.enabled, false)
  stage = 'enable'
  const enabled = await command('request-enable', update(installed.request, 'enable'))
  report(enabled)
  assert.equal((await service.listBundles({ names: [name] }))[0].enabled, true)
  stage = 'restart'
  await application.ctx.fiber.dispose()
  application = undefined
  const restarted = await boot()
  stage = 'verify-after-restart'
  const [restored] = await restarted.service.listBundles({ names: [name] })
  const plugins = await restarted.service.listPlugins()
  output(JSON.stringify({ stage, enabled: restored.enabled, readable: !restored.error,
    rows: restored.rows.map(row => {
      const plugin = plugins.find(item => item.entryId === row.entryId)
      return { present: !!plugin, enabled: plugin?.enabled, phase: diagnostic(plugin?.fiberPhase) }
    }) }))
  const verified = await restarted.command('request-verify', update(enabled.request, 'verify'))
  report(verified)
  assert.deepEqual(verified.request.stages, { installation: 'complete', enablement: 'complete', resourceGrant: 'pending', actionGrant: 'pending' })
  const replay = await restarted.command('request-install', input)
  assert.equal(replay.installation.id, installed.installation.id)
  for (const role of ['main', 'router', 'worker']) {
    assert.deepEqual((await restarted.command('resolve', { scope: { role } })).items, [])
  }
  stage = 'disable'
  await restarted.service.setBundleEnabled(name, false)
  const disabled = await restarted.command('request-verify', update(replay.request, 'check-disable'))
  report(disabled)
  assert.equal(disabled.request.stages.installation, 'complete')
  assert.equal(disabled.request.stages.enablement, 'pending')
  output(JSON.stringify({ check: 'profile-extension', restart: true, replay: true, implicitGrants: 0, disabled: true }))
} catch (error) {
  process.exitCode = 1
  output(JSON.stringify({ stage, failure: diagnostic(error?.code ?? error?.name),
    line: /cc-extensions-once[.]mjs:(\d+)/u.exec(error?.stack ?? '')?.[1] }))
} finally {
  await application?.ctx.fiber.dispose()
}
