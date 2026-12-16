import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { composeEntries, loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import { BUNDLES, SUPERAGENT_PROFILE, appProfilePatches, assertLocalBackupProfile, claimBundles,
  desktopEntryUrl, loadAppProfile, profileHome } from '../src/profile.mjs'

const DSH_WEB_FRONT_END = /^@deepseek-ai\/dsh-(client-ui-|web-app|web-frontend|client-modules|host-frontend-static|cordis-client-runner|client-hmr)/u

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
    const overlays = appProfilePatches(profile, { desktop: true }).map(path => loadOptionalPatches('dsh', path))
    entries = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches, ...overlays])
  })
  after(() => { rmSync(home, { recursive: true, force: true }) })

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
      'ds-superagent-host', 'ds-superagent-ui', 'ds-bot', 'a-plugin']
    write(legacyBundles, true)
    claimBundles(dir)
    assert.deepEqual(read().dsh.profile.bundles, [...BUNDLES, 'a-plugin'])
    assert.deepEqual(read().dependencies, { 'a-plugin': '1.0.0' })
  })

  test('leaves the single product profile unchanged when already claimed', () => {
    write([...BUNDLES, 'a-plugin'])
    const before = readFileSync(join(dir, 'package.json'), 'utf8')
    claimBundles(dir)
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), before)
  })
})
