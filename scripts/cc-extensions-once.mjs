import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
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
  return { service, host, instanceId, command: (action, request) => host.dispatch('capability-' + action, { instanceId, ...request }) }
}

async function reviewImage() {
  const pkg = createRequire(new URL('../superagent/package.json', import.meta.url))
  const { default: LocalAttachmentStore } = await import(pathToFileURL(pkg.resolve('@deepseek-ai/dsh-attachment-local')).href)
  const sharp = pkg('sharp')
  const { nativeContext, textResponse, toolResponse, routerResponse } = await import('../superagent/dev/native-mock.mjs')
  const { completedToolCount, lastUserText } = await import('../superagent/test/input-support.mjs')
  const { createProductHost } = await import('../superagent/dist/index.js')
  const instanceId = 'model-pool'
  const work = join(root, 'pool-work')
  const core = join(root, 'pool-core')
  await Promise.all([mkdir(work), mkdir(core)])
  let upload, host
  const observed = []
  const models = ['main', 'router', 'worker', 'vision', 'fast', 'expensive']
  const model = model => ({ provider: 'mock', model })
  const native = await nativeContext(join(root, 'pool-sessions'), function* (options) {
    if (options.model === 'router') return yield* routerResponse(options)
    if (options.model === 'main') {
      if (completedToolCount(options) || lastUserText(options).startsWith('[Work update]')) return yield* textResponse('Delegated.')
      return yield* toolResponse('delegate_work', { items: [
        { goal: 'Inspect the picture.', constraints: 'Only the image.', acceptanceCriteria: 'Read pixels.', attachmentIds: [upload.id] },
        { goal: 'Check the text.', constraints: 'Text only.', acceptanceCriteria: 'Check the query.', attachmentIds: [] },
      ] })
    }
    const images = options.messages.flatMap(message => message.content.filter(block => block.type === 'image'))
    observed.push({ model: options.model, images: images.length, read: options.tools.some(tool => tool.name === 'read_file') })
    yield* textResponse('Reviewed the assigned input.', { inputTokens: 7, outputTokens: 4, totalTokens: 11 })
  })
  try {
    await native.plugin(LocalAttachmentStore, { dshHome: join(root, 'pool-home') })
    native.llm.listProviders = () => [{ id: 'mock' }]
    native.llm.listConfigurableProviders = () => []
    native.llm.listModels = async () => models.map(id => ({ id, name: id }))
    native.llm.resolveModelInfo = async (provider, id) => ({ provider, id, name: id, context: { contextWindow: 65536 },
      defaultMaxTokens: 1024, inputModalities: ['main', 'vision'].includes(id) ? ['text', 'image'] : ['text'] })
    host = await createProductHost(native, { instanceId, actorId: 'owner', workspaceRoot: work, databasePath: join(core, 'state.sqlite'),
      main: model('main'), router: model('router'), worker: model('worker'),
      usagePrices: [['expensive', 10], ['fast', 2]].map(([id, price]) => ({ ...model(id), basis: 'fixture', currency: 'USD',
        inputPerMillion: price, outputPerMillion: price })) })
    const api = (endpoint, payload = {}) => host.dispatch(endpoint, { instanceId, ...payload })
    stage = 'pool-upload'
    const environmentId = (await api('directory-options')).default.environmentId
    const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 0, g: 160, b: 235, alpha: 1 } } }).png().toBuffer()
    upload = await api('attachment-upload', { commandId: 'upload', environmentId, kind: 'image', name: 'review.png',
      mediaType: 'image/png', data: png.toString('base64') })
    stage = 'pool-profiles'
    const candidates = (await api('worker-profile-models')).filter(item => ['vision', 'fast', 'expensive'].includes(item.model))
      .map(item => ({ ...item, id: item.model, purposes: ['vision', 'general'], priority: 1, tools: true }))
    assert.equal(candidates.length, 3)
    const workerProfiles = []
    for (const purpose of ['vision', 'general']) {
      const saved = await api('worker-profile-create', { commandId: purpose, profile: { id: purpose, name: purpose,
        instructions: 'Check only the assigned input.', skills: [], mcp: [], engine: 'dsh', model: { mode: 'pool', purpose, currency: 'USD', candidates } } })
      workerProfiles.push({ profileId: saved.id, revision: saved.revision })
    }
    stage = 'pool-dispatch'
    await api('send', { commandId: 'image-and-query', text: 'Review the picture and check the query independently.',
      attachments: [upload.id], environmentId, workerProfiles })
    let works = []
    for (let attempt = 0; attempt < 150; attempt++) {
      works = (await api('history')).works
      if (works.length === 2 && works.every(work => work.control?.assignment?.state === 'ended')) break
      await delay(100)
    }
    stage = 'pool-observe'
    const records = []
    for (const work of works) {
      const { modelRouting } = await api('worker-observation', { conversationId: 'main', ticketId: work.receipt.ticketId })
      records.push({ purpose: modelRouting?.purpose, target: modelRouting?.attempts[0]?.target,
        estimate: modelRouting?.attempts[0]?.expectedCost ?? null, tokens: modelRouting?.attempts[0]?.usage?.totalTokens,
        exclusions: modelRouting?.choices.filter(item => item.excluded).map(item => [item.id, item.excluded]) })
    }
    output(JSON.stringify({ stage, observed, records }))
    assert.deepEqual(observed.sort((a, b) => a.model.localeCompare(b.model)), [
      { model: 'fast', images: 0, read: true }, { model: 'vision', images: 1, read: true },
    ])
    const visual = records.find(item => item.purpose === 'vision')
    const text = records.find(item => item.purpose === 'general')
    assert.equal(visual.target, 'vision')
    assert.equal(visual.estimate, null)
    assert.equal(visual.exclusions.filter(([, reason]) => reason === 'modality').length, 2)
    assert.equal(text.target, 'fast')
    assert.ok(text.estimate > 0)
    assert.deepEqual(records.map(item => item.tokens), [11, 11])
  } finally {
    await host?.close()
    await native.fiber.dispose()
  }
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
  const enableInput = update(installed.request, 'enable')
  const enabled = await command('request-enable', enableInput)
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
  stage = 'replay-enable-after-disable'
  const replayEnable = await restarted.command('request-enable', enableInput)
  report(replayEnable)
  assert.equal(replayEnable.request.stages.enablement, 'pending')
  assert.equal((await restarted.service.listBundles({ names: [name] }))[0].enabled, false)
  output(JSON.stringify({ check: 'profile-extension', restart: true, replay: true, implicitGrants: 0, disabled: true, enableReplaySuppressed: true }))
  stage = 'public-model-catalog'
  const { host, instanceId } = restarted
  const models = await host.dispatch('worker-profile-models', { instanceId })
  assert.ok(Array.isArray(models))
  const preview = await host.dispatch('preset-run-preview', { instanceId, draft: { mode: 'balanced' } })
  assert.equal(preview.targets.length, 3)
  output(JSON.stringify({ stage, models: models.length, targets: preview.targets.length }))
  await application.ctx.fiber.dispose()
  application = undefined
  stage = 'pool-boot'
  await reviewImage()
} catch (error) {
  process.exitCode = 1
  output(JSON.stringify({ stage, failure: diagnostic(error?.code ?? error?.name),
    line: /cc-extensions-once[.]mjs:(\d+)/u.exec(error?.stack ?? '')?.[1] }))
} finally {
  await application?.ctx.fiber.dispose()
}
