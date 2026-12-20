import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { finishProductReset, inspectProductReset, queueProductReset } from '../src/product-reset.mjs'
import { uninstallProductData } from '../src/uninstall-data.mjs'

const staged = dataDir => join(dataDir, readdirSync(dataDir).find(name => name.startsWith('.ds-superagent-reset-')))
const snapshot = '1900000000000-49c1f086-c9b4-432b-b2b0-3c6d2443e135'

function fixture(t, name = 'moved data') {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ds-superagent-reset-')))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const dataDir = join(root, name)
  const home = join(dataDir, 'superagent')
  const desktop = join(root, 'DS SuperAgent')
  const workspace = join(dataDir, 'project')
  const write = (file, value = '') => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
  const locations = write(join(desktop, 'locations.json'), { dataDir, workspace })
  write(join(desktop, 'host-port.json'), { port: 31234 })
  write(join(home, 'host.lock'), { pid: process.pid, port: 31234 })
  const manifest = write(join(home, 'profiles', 'ds-superagent', 'package.json'), { dsh: { profile: { bundles: ['ds-superagent'] } } })
  const database = join(home, 'core', 'state.sqlite')
  mkdirSync(dirname(database))
  using db = new DatabaseSync(database)
  db.exec('CREATE TABLE records (instance_id TEXT, kind TEXT, id TEXT, body TEXT, PRIMARY KEY(instance_id,kind,id)); PRAGMA user_version=2')
  const options = { desktop, dataDir, port: 31234, protectedPaths: [workspace] }
  return { root, dataDir, home, desktop, workspace, locations, manifest, database, options, write }
}

for (const name of ['.ds-superagent', '另一个位置', 'moved data']) {
  test(`reset clears the current profile and desktop storage only in ${name}`, t => {
    const { root, dataDir, home, desktop, workspace, locations, options, write } = fixture(t, name)
    const keep = [join(dataDir, 'personal.txt'), join(workspace, 'README'), join(root, '.dsh', 'personal'),
      join(root, 'old copy', 'superagent', 'sessions', 'history'), join(desktop, 'unrelated.txt'),
      join(desktop, 'Partitions', 'other-app', 'Cookies')].map(file => write(file))
    for (const file of ['sessions/history', 'storages/state', 'profiles/credentials', 'media/attachment', '.credentials.yaml']) write(join(home, file))
    symlinkSync(workspace, join(home, 'sessions', 'linked-project'), 'junction')
    const remove = [`backups/${snapshot}/manifest.json`, 'logs/operations.jsonl', 'Local Storage/leveldb/prefs', 'Network/Cookies',
      'Cache/data', 'GPUPersistentCache/index', 'Dictionaries/spelling', 'declarative_performance_observer.db',
      'Preferences', 'bot-views.json', 'tray-close-acknowledged',
      'Partitions/ds-superagent-browser-0123456789abcdef0123456789abcdef/Network/Cookies'].map(file => write(join(desktop, file)))
    const plan = inspectProductReset(options)
    queueProductReset(plan, options)
    assert.equal(existsSync(locations), true, 'the running desktop still owns its files')
    assert.equal(finishProductReset(options), true)
    assert.equal(finishProductReset(options), false)
    for (const file of [home, locations, ...remove]) assert.equal(existsSync(file), false, file)
    for (const file of keep) assert.equal(existsSync(file), true, file)
  })
}

test('offline uninstall follows the saved location after a move and leaves the previous copy alone', t => {
  const { root, home, desktop, locations, workspace, write } = fixture(t)
  const old = write(join(root, '.ds-superagent', 'superagent', 'core', 'state.sqlite'))
  const project = write(join(workspace, 'README'))
  const backup = write(join(desktop, 'backups', snapshot, 'manifest.json'))
  const browser = write(join(desktop, 'Network', 'Cookies'))
  write(join(home, 'sessions', 'history'))
  rmSync(join(home, 'host.lock'))

  uninstallProductData(root)
  for (const file of [home, locations, backup, browser]) assert.equal(existsSync(file), false)
  for (const file of [old, project]) assert.equal(existsSync(file), true)
})

test('offline uninstall reports a busy Host and refuses a saved location inside a former product', t => {
  const { root, dataDir, home, database, write } = fixture(t)
  write(join(home, 'host.lock'), { pid: process.ppid, port: 31234 })
  assert.throws(() => uninstallProductData(root), error => error.remaining?.includes(dataDir))
  assert.ok(existsSync(database))

  const legacy = fixture(t, 'DS Bot')
  assert.throws(() => uninstallProductData(legacy.root), error => error.remaining?.includes(legacy.dataDir))
  assert.ok(existsSync(legacy.database))
  assert.ok(existsSync(legacy.locations))
})

test('offline uninstall checks all registered project roots before staging a profile', t => {
  const { root, database, home, locations } = fixture(t)
  const db = new DatabaseSync(database)
  db.prepare("INSERT INTO records VALUES ('test', 'product-directory', 'secondary', ?)")
    .run(JSON.stringify({ root: join(home, 'sessions', 'my-project') }))
  db.close()
  assert.throws(() => uninstallProductData(root))
  assert.ok(existsSync(database) && existsSync(locations))
})

for (const interruptedReset of [false, true]) {
  test(`offline uninstall keeps remaining data on reinstall after an interrupted ${interruptedReset ? 'settings reset' : 'uninstall'}`, t => {
    const { root, desktop, dataDir, workspace, write, options } = fixture(t)
    const project = write(join(workspace, 'README'))
    const partitions = join(desktop, 'Partitions')
    if (interruptedReset) queueProductReset(inspectProductReset(options), options)
    symlinkSync(workspace, partitions, 'junction')
    assert.throws(() => uninstallProductData(root), error => error.remaining?.includes(desktop) && error.remaining.includes(dataDir))
    rmSync(partitions, { recursive: true })
    assert.equal(finishProductReset({ desktop }), false, 'keeping the remainder must survive another desktop launch')
    assert.ok(existsSync(join(staged(dataDir), 'core', 'state.sqlite')))
    uninstallProductData(root)
    assert.equal(existsSync(join(desktop, 'locations.json')), false)
    assert.ok(existsSync(project))
  })
}

test('preserve unrelated projects and files in previously shared folders', t => {
  const { options, desktop, home, manifest, write } = fixture(t)
  const keep = [join(home, 'project', 'README'), join(home, 'notes.txt'), join(desktop, 'backups', 'project.zip'),
    join(desktop, 'logs', 'other.log')].map(file => write(file))
  queueProductReset(inspectProductReset(options), options)
  assert.ok(finishProductReset(options))
  assert.equal(existsSync(manifest), false)
  for (const file of keep) assert.ok(existsSync(file))
})

test('resume the confirmed reset after interruption immediately before staging', t => {
  const { options, dataDir, home } = fixture(t)
  queueProductReset(inspectProductReset(options), options)
  renameSync(staged(dataDir), home)
  assert.ok(finishProductReset(options))
  assert.equal(existsSync(home), false)
})

test('a reopened staged database blocks cleanup before removing desktop data', t => {
  const { options, dataDir, desktop, write } = fixture(t)
  const prefs = write(join(desktop, 'Preferences'))
  queueProductReset(inspectProductReset(options), options)
  const db = new DatabaseSync(join(staged(dataDir), 'core', 'state.sqlite'))
  try {
    db.exec('BEGIN IMMEDIATE')
    assert.throws(() => finishProductReset(options))
    assert.equal(existsSync(prefs), true)
  } finally { db.close() }
  assert.ok(finishProductReset(options))
})

test('a fixed development folder is authoritative without a saved location', t => {
  const { options, locations, dataDir, home } = fixture(t)
  rmSync(locations)
  const fixed = { ...options, fixedDir: dataDir }
  queueProductReset(inspectProductReset(fixed), fixed)
  assert.equal(finishProductReset(fixed), true)
  assert.equal(existsSync(home), false)
})

test('skip missing, redirected or damaged records, foreign profiles and overlapping folders', t => {
  const { dataDir, locations, options, workspace, home, desktop, manifest, database, write } = fixture(t)
  const plan = inspectProductReset(options)
  for (const protectedRoot of [home, join(home, 'projects'), desktop, join(desktop, 'logs')]) {
    assert.throws(() => inspectProductReset({ ...options, protectedPaths: [protectedRoot] }))
  }
  rmSync(locations)
  assert.throws(() => inspectProductReset(options))
  for (const value of ['{', { dataDir: '..' }, { dataDir: workspace }, { dataDir, workspace: home }]) {
    write(locations, value)
    assert.throws(() => queueProductReset(plan, options))
  }
  write(locations, { dataDir, workspace })
  write(manifest, { dsh: { profile: { bundles: ['some-other-product'] } } })
  assert.throws(() => inspectProductReset(options))
  assert.equal(existsSync(database), true)
})

test('the Host lock and a busy database both prevent staging any data', t => {
  const { options, home, database, write } = fixture(t)
  const plan = inspectProductReset(options)
  const lock = write(join(home, 'host.lock'), { pid: process.ppid, port: options.port })
  assert.throws(() => queueProductReset(plan, options))
  write(lock, { pid: process.pid, port: options.port })
  using busy = new DatabaseSync(database)
  busy.exec('BEGIN IMMEDIATE')
  assert.throws(() => queueProductReset(plan, options))
  assert.equal(existsSync(home), true)
  assert.equal(finishProductReset(options), false)
})

test('a WAL reader prevents the exclusive reset even without a writer', t => {
  const { options, database, home } = fixture(t)
  const plan = inspectProductReset(options)
  using reader = new DatabaseSync(database)
  reader.exec('PRAGMA journal_mode=WAL; BEGIN; SELECT * FROM records')
  assert.throws(() => queueProductReset(plan, options))
  assert.equal(existsSync(home), true)
})

test('refuse a junction replacing either root, even after confirmation', t => {
  const { options, home, desktop, database } = fixture(t)
  const plan = inspectProductReset(options)
  for (const path of [home, desktop]) {
    const source = `${path}.old`
    renameSync(path, source)
    symlinkSync(source, path, 'junction')
    assert.throws(() => queueProductReset(plan, options))
    assert.equal(existsSync(database), true)
    rmSync(path, { recursive: true })
    renameSync(source, path)
  }
})

test('retry after a partial reset checks both identities and never traverses linked partitions', t => {
  const { options, dataDir, desktop, workspace, write } = fixture(t)
  const project = write(join(workspace, 'ds-superagent-browser-0123456789abcdef0123456789abcdef', 'Cookies'))
  const partitions = join(desktop, 'Partitions')
  queueProductReset(inspectProductReset(options), options)
  const stage = staged(dataDir)
  symlinkSync(workspace, partitions, 'junction')
  assert.throws(() => finishProductReset(options))
  rmSync(partitions, { recursive: true })
  rmSync(join(desktop, 'host-port.json'))
  renameSync(stage, `${stage}.old`)
  symlinkSync(workspace, stage, 'junction')
  assert.throws(() => finishProductReset(options), error => error.remaining?.includes(stage) && error.remaining.includes(desktop))
  rmSync(stage, { recursive: true })
  renameSync(`${stage}.old`, stage)
  assert.equal(finishProductReset(options), true)
  assert.equal(existsSync(project), true)
})

test('a missing staged folder cannot pass as a completed reset or discard the retry record', t => {
  const { options, dataDir, desktop, write } = fixture(t)
  const prefs = write(join(desktop, 'Preferences'))
  queueProductReset(inspectProductReset(options), options)
  const stage = staged(dataDir)
  renameSync(stage, `${stage}.old`)
  assert.throws(() => finishProductReset(options))
  assert.equal(existsSync(prefs), true)
  renameSync(`${stage}.old`, stage)
  assert.equal(finishProductReset(options), true)
})
