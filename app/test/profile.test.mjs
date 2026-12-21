import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { composeEntries, loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'
import { Context } from '@deepseek-ai/cordis'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import Llm from '@deepseek-ai/dsh-llm'
import * as DeepSeek from '@deepseek-ai/dsh-llm-deepseek-api-key'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import * as Provider from '@deepseek-ai/dsh-llm-pi-ai/provider'
import { desktopProviderSources, desktopProviderRoutes } from '../src/provider-routes.mjs'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import { BUNDLES, SUPERAGENT_PROFILE, appProfileLaunch, appProfilePatches, assertLocalBackupProfile, claimBundles,
  desktopEntryUrl, loadAppProfile, profileHome } from '../src/profile.mjs'

const DSH_WEB_FRONT_END = /^@deepseek-ai\/dsh-(client-ui-|web-app|web-frontend|client-modules|host-frontend-static|cordis-client-runner|client-hmr)/u

function environment(values = {}) {
  const get = name => values[name] === undefined ? undefined : { value: values[name], source: 'process' }
  return { get, getFrom: (name, sources) => sources.includes('process') ? get(name) : undefined }
}

function rows(entries) {
  return entries.flatMap(entry => [
    entry,
    ...rows(Array.isArray(entry.config) ? entry.config : []),
    ...rows(Array.isArray(entry.config?.plugins) ? entry.config.plugins : []),
  ])
}

describe('the app profile', () => {
  let home
  let profile
  let entries
  before(() => {
    home = mkdtempSync(join(tmpdir(), 'ds-superagent-app-profile-'))
    process.env.DSH_HOME = home
    process.env.DS_SUPERAGENT_RUNTIME_DIR = join(home, 'runtime')
    profile = loadAppProfile()
    assert.deepEqual(profile.layers.map(layer => layer.packageName), BUNDLES)
    assert.deepEqual(profile.skippedBundles, [])
    delete process.env.DS_SUPERAGENT_MOCK_MODEL
    const overlays = appProfilePatches(profile, { desktop: true, environment: environment() }).map(path => loadOptionalPatches('dsh', path))
    entries = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches, ...overlays])
  })
  after(() => { rmSync(home, { recursive: true, force: true }) })

  for (const gateway of [false, true]) test('the first desktop catalog and inference use isolated destinations, gateway=' + gateway, async t => {
    const values = gateway ? { DEEPSEEK_BASE_URL: 'https://gateway.invalid/v1', DEEPSEEK_API_KEY: 'fixture-gateway',
      DS_SUPERAGENT_OFFICIAL_API_KEY: 'fixture-official' } : { DEEPSEEK_API_KEY: 'fixture-official' }
    const launch = appProfileLaunch(profile, { desktop: true, environment: environment(values) })
    const overlays = launch.patchFiles.map(path => loadOptionalPatches('dsh', path))
    const configured = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches, ...overlays])
    const ctx = new Context()
    t.after(() => ctx.fiber.dispose())
    const calls = []
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const request = new Request(input, init)
      const value = request.headers.get('x-api-key') ?? request.headers.get('authorization') ?? ''
      const owner = value.includes('fixture-official') ? 'official' : value.includes('fixture-gateway') ? 'gateway' : 'unknown'
      const url = new URL(request.url)
      calls.push([url.origin + url.pathname, owner])
      if (request.method === 'GET') return Response.json({ data: [{ id: 'deepseek-flash', api_capabilities: { anthropic_messages: {} } }] })
      return Response.json({ error: { type: 'invalid_request_error' } }, { status: 400 })
    })
    ctx.provide('launchEnvironment', launch.environment)
    ctx.provide('credentials', {
      resolve: async ref => launch.environment.getFrom(ref, ['process']),
      describe: async ref => ({ configured: !!launch.environment.get(ref), writable: false }),
      readRecord: async () => undefined,
    })
    await ctx.plugin(Llm)
    await ctx.plugin(DeepSeekAuth)
    await ctx.plugin(DeepSeek, configured.find(entry => entry.id === 'llm-deepseek').config)
    const dictionary = ctx.plugin(PiAi, { providers: {} })
    await dictionary
    for (const entry of configured.filter(row => row.name === '@deepseek-ai/dsh-llm-pi-ai/provider')) await ctx.plugin(Provider, entry.config)
    const send = async provider => {
      for await (const event of ctx.llm.stream({ provider, model: 'deepseek-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'fixture' }] }] })) {
        if (event.type === 'finish') break
      }
    }
    await ctx.llm.listModels('deepseek-official')
    await send('deepseek-official')
    assert.deepEqual(calls, [['https://api.deepseek.com/models', 'official'], ['https://api.deepseek.com/anthropic/v1/messages', 'official']])
    if (gateway) {
      await dictionary.update({ providers: { pokexiao: { api: 'openai-completions', baseURL: 'https://third.invalid/v1', models: [{ id: 'chat' }] } } }, true)
      await send('deepseek-environment')
      assert.deepEqual(calls.slice(2), [['https://gateway.invalid/v1/messages', 'gateway']])
    }
  })

  test('the desktop keeps recoverable gateway evidence, roles and unrelated settings, isolating ambiguous references', () => {
    const role = { provider: 'pokexiao', model: 'chat' }
    const roles = { main: role, worker: role, router: role }
    const providers = { pokexiao: { baseURL: 'https://third.invalid/v1', apiKeyEnv: 'THIRD_REFERENCE', models: [{ id: 'chat' }] },
      shared: { baseURL: 'https://shared.invalid', apiKeyEnv: 'DEEPSEEK_API_KEY', models: [{ id: 'chat' }] } }
    const legacy = { baseURL: 'https://legacy.invalid/v1', apiKeyEnv: 'DEEPSEEK_API_KEY', maxTokens: 900, models: [{ id: 'old' }] }
    const homeLayer = [{ id: 'superagent', config: roles }, { id: 'llm-deepseek', config: legacy }, { id: 'llm-pi-ai', config: { providers } }]
    const original = structuredClone(homeLayer)
    const routes = desktopProviderRoutes(profile, homeLayer, environment({ DEEPSEEK_API_KEY: 'fixture-ambiguous' }))
    const selected = composeEntries([...profile.layers.map(layer => layer.patches), homeLayer, routes.patches])
    const config = id => selected.find(entry => entry.id === id).config
    assert.deepEqual(config('superagent'), roles)
    assert.deepEqual(config('llm-pi-ai').providers.pokexiao, providers.pokexiao)
    assert.equal(config('llm-deepseek').maxTokens, 900)
    assert.equal(config('llm-deepseek').baseURL, 'https://api.deepseek.com/anthropic')
    for (const id of ['llm-deepseek', 'desktop-gateway-shared']) {
      assert.equal(routes.environment.get(config(id).apiKeyEnv), undefined)
      assert.notEqual(config(id).apiKeyEnv, legacy.apiKeyEnv)
    }
    assert.deepEqual(homeLayer, original)
    assert.deepEqual(desktopProviderSources(profile, homeLayer), { deepseek: legacy, roles, providers, legacy: true })
  })

  test('restart pins a single matching gateway by protocol, destination and model and isolates uncertain keys', () => {
    const gateway = { api: 'anthropic-messages', baseURL: 'https://example.invalid/edge', models: [{ id: 'saved' }], apiKeyEnv: 'SAVED_REFERENCE' }
    const source = { id: 'llm-deepseek', config: { baseURL: gateway.baseURL + '/v1', models: gateway.models } }
    const third = { ...gateway, api: 'openai-completions', apiKeyEnv: 'THIRD_REFERENCE' }
    const providers = { pokexiao: third, other: { ...gateway, models: [{ id: 'different' }], apiKeyEnv: 'OTHER_REFERENCE' },
      elsewhere: { ...gateway, baseURL: 'https://example.invalid/elsewhere', apiKeyEnv: 'ELSEWHERE_REFERENCE' } }
    const env = environment({ DEEPSEEK_API_KEY: 'fixture-ambiguous' })
    const launch = (entries, journal) => desktopProviderRoutes(profile, [source, { id: 'llm-pi-ai', config: { providers: entries } }], env, journal)
    const plan = routes => JSON.parse(routes.environment.get('DS_SUPERAGENT_GATEWAY_RECOVERY').value)
    const match = launch({ ...providers, saved: gateway })
    assert.equal(plan(match).provider, 'saved')
    const journal = { save(record) { this.prior = record } }
    const first = launch(providers, journal)
    const restarted = launch(providers, journal)
    assert.deepEqual(plan(first), plan(restarted))
    const row = restarted.patches.flatMap(patch => patch.insert ?? []).find(row => row.config.provider === plan(first).provider)
    assert.equal(row.config.api, gateway.api)
    assert.equal(row.config.baseURL, gateway.baseURL)
    assert.equal(restarted.environment.get(row.config.apiKeyEnv), undefined)
    assert.match(restarted.patches[0].config.apiKeyEnv, /^DS_SUPERAGENT_PENDING_/u)
    restarted.completeGatewayRecovery()
    const again = launch(providers, journal)
    assert.equal(again.environment.get('DS_SUPERAGENT_GATEWAY_RECOVERY'), undefined)
    assert.equal(again.patches[0].config.apiKeyEnv, 'DS_SUPERAGENT_OFFICIAL_API_KEY')
    assert.deepEqual(again.patches.flatMap(patch => patch.insert ?? []).map(entry => entry.config.provider), [row.config.provider])
  })

  test('a model known only to the product database prevents reuse of an incomplete provider on restart', () => {
    const source = { id: 'llm-deepseek', config: { baseURL: 'https://gateway.invalid/v1', models: [{ id: 'standard' }] } }
    const matched = { baseURL: 'https://gateway.invalid', api: 'anthropic-messages', models: source.config.models, apiKeyEnv: 'MATCHED_REFERENCE' }
    const journal = { save(record) { this.prior = record } }
    const launch = () => desktopProviderRoutes(profile, [source, { id: 'llm-pi-ai', config: { providers: { matched } } }], environment(), journal)
    const first = launch()
    assert.equal(journal.prior.provider, 'matched')
    first.completeGatewayRecovery(['standard', 'auxiliary'])
    const next = launch()
    const row = next.patches.flatMap(patch => patch.insert ?? []).find(row => row.config.provider === journal.prior.provider)
    assert.notEqual(row.config.provider, 'matched')
    assert.deepEqual(row.config.models.map(model => model.id), ['standard', 'auxiliary'])
    assert.deepEqual(launch().patches[1], next.patches[1])
  })

  test('the first verification and later inference reach the original gateway with only its dedicated credential', async t => {
    const source = { id: 'llm-deepseek', config: { baseURL: 'https://gateway.invalid/edge/v1', apiKeyEnv: 'GATEWAY_REFERENCE', models: [{ id: 'saved' }] } }
    const routes = desktopProviderRoutes(profile, [source], environment({ GATEWAY_REFERENCE: 'fixture-dedicated', DEEPSEEK_API_KEY: 'fixture-other' }))
    const { provider } = JSON.parse(routes.environment.get('DS_SUPERAGENT_GATEWAY_RECOVERY').value)
    const ctx = new Context()
    t.after(() => ctx.fiber.dispose())
    const calls = []
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const body = await request.json()
      const dedicated = request.headers.get('x-api-key') === 'fixture-dedicated'
      calls.push([url.origin + url.pathname, body.model, dedicated])
      const events = [
        { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', model: 'saved', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]
      return new Response(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } })
    })
    ctx.provide('launchEnvironment', routes.environment)
    ctx.provide('credentials', {
      resolve: async ref => routes.environment.get(ref), describe: async ref => ({ configured: !!routes.environment.get(ref) }),
      readRecord: async () => undefined,
    })
    await ctx.plugin(Llm)
    await ctx.plugin(DeepSeekAuth)
    await ctx.plugin(DeepSeek, routes.patches[0].config)
    await ctx.plugin(PiAi, { providers: {} })
    for (const row of routes.patches.flatMap(patch => patch.insert ?? [])) await ctx.plugin(Provider, row.config)
    await ctx.llm.listModels('deepseek-official')
    assert.deepEqual(calls, [])
    for (const text of ['Reply with OK.', 'test follow-up']) {
      let answered = false
      for await (const chunk of ctx.llm.stream({ provider, model: 'saved', messages: [{ role: 'user', content: [{ type: 'text', text }] }] })) {
        if (chunk.type === 'block-end' && chunk.block.text === 'OK') answered = true
      }
      assert.equal(answered, true)
    }
    assert.deepEqual(calls, Array(2).fill(['https://gateway.invalid/edge/v1/messages', 'saved', true]))
  })

  test('an interrupted environment upgrade never fills an absent or changed gateway from the official route', () => {
    const journal = { installed: true, save(record) { this.prior = record } }
    const launch = baseURL => desktopProviderRoutes(profile, [], environment({ DEEPSEEK_BASE_URL: baseURL, DEEPSEEK_API_KEY: 'fixture' }), journal)
    const first = launch('https://example.invalid/v1')
    const plan = JSON.parse(first.environment.get('DS_SUPERAGENT_GATEWAY_RECOVERY').value)
    assert.equal(plan.provider, 'deepseek-environment')
    for (const address of [undefined, 'https://changed.invalid']) {
      const interrupted = launch(address)
      assert.match(interrupted.patches[0].config.apiKeyEnv, /^DS_SUPERAGENT_PENDING_/u)
      assert.ok(JSON.parse(interrupted.environment.get('DS_SUPERAGENT_GATEWAY_RECOVERY').value).reason)
    }
    assert.deepEqual(JSON.parse(launch('https://example.invalid/v1').environment.get('DS_SUPERAGENT_GATEWAY_RECOVERY').value), plan)
  })

  test('mock mode requires a loopback destination and non-desktop launches keep their explicit address', () => {
    const env = environment({ DEEPSEEK_BASE_URL: 'http://127.0.0.1:4444/v1', DEEPSEEK_API_KEY: 'fixture-only' })
    assert.equal(appProfileLaunch(profile, { desktop: false, environment: env }).environment, env)
    process.env.DS_SUPERAGENT_MOCK_MODEL = '1'
    try {
      const routes = desktopProviderRoutes(profile, [], env)
      assert.equal(routes.patches[0].config.baseURL, env.get('DEEPSEEK_BASE_URL').value)
      assert.ok(routes.environment.get(routes.patches[0].config.apiKeyEnv))
      assert.throws(() => desktopProviderRoutes(profile, [], environment()), /loopback/u)
      assert.throws(() => desktopProviderRoutes(profile, [], environment({ DEEPSEEK_BASE_URL: 'https://remote.invalid',
        DEEPSEEK_API_KEY: 'fixture-only' })), /loopback/u)
    } finally { delete process.env.DS_SUPERAGENT_MOCK_MODEL }
  })

  test('mounts the one DS-SuperAgent product profile over DSH Web', () => {
    assert.equal(profile.name, SUPERAGENT_PROFILE)
    assert.deepEqual(BUNDLES.slice(0, PROFILE_TEMPLATES.web.bundles.length), PROFILE_TEMPLATES.web.bundles)
    assert.equal(BUNDLES.at(-1), 'ds-superagent')
    const on = new Set(entries.filter(entry => entry.disabled !== true).map(entry => entry.id))
    for (const id of ['superagent', 'webserver', 'connection', 'authentication-token', 'session-data-persisted', 'office-kit']) assert.ok(on.has(id), `${id} is mounted`)
    assert.ok(rows(entries).some(entry => DSH_WEB_FRONT_END.test(entry.name ?? '')), 'the DSH Web front end is mounted')
  })

  test('the Web bundle supplies one copy of the Office and Session services', () => {
    for (const [id, name] of [['session', 'session-store'], ['session-data-persisted', 'session-data-persisted'],
      ['workspace-dependencies', 'tool-workspace-dependencies'], ['skill-office', 'skill-office'], ['office-kit', 'office-kit']]) {
      assert.deepEqual(entries.filter(entry => entry.id === id).map(entry => entry.name), ['@deepseek-ai/dsh-' + name])
    }
    assert.equal(entries.find(entry => entry.id === 'web-runtime').config.printUrl, false)
  })

  test('keeps native Session routes and the desktop event carrier behind the product boundary', () => {
    const row = id => entries.find(entry => entry.id === id)
    for (const id of ['session-log-download', 'session-reference', 'ui-reference', 'deepseek-chat-import', 'tool-session-control']) {
      assert.equal(row(id)?.disabled, true, id)
    }
    assert.equal(row('session-controller').isolate.sessionController, row('superagent-session-reader').isolate.sessionController)
    assert.equal(row('session-controller').isolate.typert, row('superagent-session-typert').isolate.typert)
    assert.equal(row('typert-gateway').isolate.webServer, row('superagent-desktop-session-gate').isolate.webServer)
    assert.equal(row('api-remotes').isolate.typertGateway, row('superagent-desktop-session-gate').isolate.typertGateway)
  })

  test('offline verification detects a different provider or root in either user layer', () => {
    assertLocalBackupProfile(home)
    const mismatch = { code: 'BACKUP_SESSION_STORE_MISMATCH' }
    for (const path of [profile.patchPath, join(home, 'cordis.patch.yml')]) {
      try {
        writeFileSync(path, JSON.stringify([{ id: 'session-persistence-jsonl', config: { root: join(home, 'elsewhere') } }]))
        assert.throws(() => assertLocalBackupProfile(home), mismatch)
        writeFileSync(path, JSON.stringify([{ id: 'session-persistence-postgres', disabled: false }]))
        assert.throws(() => assertLocalBackupProfile(home), mismatch)
        writeFileSync(path, JSON.stringify([{ id: 'session-persistence-jsonl', isolate: { sessionPersistence: 'other' } }]))
        assert.throws(() => assertLocalBackupProfile(home), mismatch)
        writeFileSync(path, JSON.stringify([{ insert: [{ id: 'other', name: '@deepseek-ai/dsh-session-persistence-sqlite',
          config: { root: join(home, 'sessions') } }] }]))
        assert.throws(() => assertLocalBackupProfile(home), mismatch)
      } finally { rmSync(path, { force: true }) }
    }
  })
})

test('the desktop only hands off a local browser entry contributed for its WebServer', () => {
  const server = { port: 45123 }
  const ctx = {
    get: name => name === 'webServer' ? server : undefined,
    emit(subject, event, origin, entries) {
      assert.equal(subject, server)
      assert.equal(event, 'webserver/entry-url')
      assert.equal(origin, 'http://127.0.0.1:45123')
      entries.push({ label: 'dsh web', url: origin + '/', open: true },
        { label: 'dsh web', url: 'http://127.0.0.1:45124/?token=fixture', open: true },
        { label: 'dsh web', url: origin + '/?token=fixture', open: false })
    },
  }
  assert.throws(() => desktopEntryUrl(ctx), /authenticated loopback entry/u)
})

describe('product selection', () => {
  test('has no environment or legacy profile switch', () => {
    assert.equal(profileHome('/data'), join('/data', 'superagent'))
  })
})

describe('claimBundles', () => {
  let dir
  before(() => { dir = mkdtempSync(join(tmpdir(), 'ds-superagent-app-bundles-')) })
  after(() => { rmSync(dir, { recursive: true, force: true }) })

  const write = (bundles, retiredDependency = false) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'dsh-profile-ds-superagent', private: true,
      dependencies: { 'a-plugin': '1.0.0', ...(retiredDependency ? { 'ds-bot': 'file:../ds-bot' } : {}) },
      dsh: { profile: { bundles } } }, undefined, 2)}\n`)
  }
  const read = () => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))

  test('puts product bundles first, keeps user bundles and drops every retired runtime', () => {
    const legacyBundles = ['@deepseek-ai/dsh-base', 'deepseek-bot-engine', 'dsbot-engine',
      'ds-superagent-host', 'ds-superagent-ui', 'ds-bot', '@deepseek-ai/dsh-experimental-voice-input-bundle', 'a-plugin']
    write(legacyBundles, true)
    claimBundles(dir)
    assert.deepEqual(read().dsh.profile.bundles, [...BUNDLES, 'a-plugin'])
    assert.deepEqual(read().dependencies, { 'a-plugin': '1.0.0' })
  })

  test('keeps a manually disabled optional bundle disabled', () => {
    const voiceBundle = '@deepseek-ai/dsh-experimental-voice-input-bundle'
    write(BUNDLES.filter(name => name !== voiceBundle))
    claimBundles(dir)
    assert.deepEqual(read().dsh.profile.bundles, BUNDLES.filter(name => name !== voiceBundle))
  })

  test('leaves the single product profile unchanged when already claimed', () => {
    write([...BUNDLES, 'a-plugin'])
    const before = readFileSync(join(dir, 'package.json'), 'utf8')
    claimBundles(dir)
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), before)
  })
})
