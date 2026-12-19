// The installed-app check runs on a fresh Windows runner. Unlike the mock Host
// probe, this fixture uses the current user's registered desktop location.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { PRODUCT_NAME, PRODUCT_SLUG, profileHome } from '../src/product.mjs'

const [, , mode, root, probe] = process.argv
if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
  || resolve(root) !== join(process.env.RUNNER_TEMP, 'ds-uninstall-check')) throw new Error('Expected an isolated Windows installer runner.')
assert.ok(['seed', 'activate', 'kept', 'cleared'].includes(mode))
const desktop = join(process.env.APPDATA, PRODUCT_NAME)
const partition = join(desktop, 'Partitions', 'ds-superagent-browser-0123456789abcdef0123456789abcdef')
const dataDir = join(root, 'moved data 数据')
const workspace = join(root, 'project')
const home = profileHome(dataDir)
const database = join(home, 'core', 'state.sqlite')
const protectedFiles = [join(workspace, 'README'), join(dataDir, 'personal.txt'), join(root, 'previous', 'superagent', 'sessions', 'history'),
  join(root, 'imports', 'source'), join(desktop, 'unrelated.txt')]
// The updater can relaunch via Explorer with a fresh environment. Keep this
// profile offline until the update probe has finished. Chromium owns the live
// Preferences and Cookies files, so use an unopened product browser partition.
const managed = new Map([
  [join(desktop, 'host-port.json'), JSON.stringify({ port: 31234 })],
  [join(desktop, 'Local Storage', 'uninstall-settings-fixture'), 'fixture'],
  [join(desktop, 'Network', 'uninstall-network-fixture'), 'fixture'],
  [join(partition, 'Network', 'Cookies'), 'fixture'],
  [join(partition, 'Preferences'), '{}'],
  [join(desktop, 'backups', '1900000000000-49c1f086-c9b4-432b-b2b0-3c6d2443e135', 'manifest.json'), '{}'],
  [join(home, 'profiles', PRODUCT_SLUG, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [PRODUCT_SLUG] } } })],
  [join(home, '.credentials.yaml'), ''],
  [join(home, 'sessions', 'history'), 'fixture'],
])

if (mode !== 'seed') {
  const locations = join(desktop, 'locations.json')
  const saved = JSON.stringify({ dataDir, workspace })
  if (mode === 'activate') writeFileSync(locations, saved, { flag: 'wx' })
  managed.set(locations, saved)
}

if (mode === 'seed') {
  mkdirSync(root)
  for (const [file, value] of [...managed, ...protectedFiles.map(path => [path, 'kept'])]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, value, { flag: 'wx' })
  }
  mkdirSync(dirname(database))
  using db = new DatabaseSync(database)
  db.exec(`
    CREATE TABLE records (instance_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(instance_id,kind,id));
    PRAGMA user_version=2;
    INSERT INTO records VALUES ('fixture', 'task', 'task-1', '{}'), ('fixture', 'memory', 'memory-1', '{}');
  `)
}

for (const file of protectedFiles) assert.ok(readFileSync(file, 'utf8') === 'kept', 'An unrelated file changed')
assert.ok(!readdirSync(dataDir).some(name => name.startsWith('.ds-superagent-reset-')), 'An incomplete profile was left behind')
assert.ok(!readdirSync(desktop).some(name => name.startsWith('.ds-superagent-')), 'A pending deletion was left behind')
if (mode === 'cleared') {
  for (const file of [home, ...managed.keys()]) assert.equal(existsSync(file), false, `Managed fixture survived cleanup: ${basename(file)}`)
} else {
  for (const [file, value] of managed) assert.ok(readFileSync(file, 'utf8') === value, `Managed fixture changed: ${basename(file)}`)
  using db = new DatabaseSync(database, { readOnly: true })
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
  const records = db.prepare('SELECT kind FROM records ORDER BY kind').all()
  assert.ok(records.length === 2 && records[0].kind === 'memory' && records[1].kind === 'task', 'Missing fixture records')
}

async function verifyLocations() {
  assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1', 'Expected installed Electron in Node mode')
  delete process.env.DS_SUPERAGENT_HOME
  const electron = 'data:text/javascript,export const app = {}, dialog = {}'
  const { app, dialog } = await import(electron)
  const paths = { userData: desktop, appData: process.env.APPDATA, exe: process.execPath }
  app.getPath = name => paths[name]
  app.isPackaged = true
  app.getLocale = () => 'en-US'
  let welcomed = false
  dialog.showMessageBox = async options => {
    assert.ok(mode === 'cleared' && !welcomed, 'Unexpected setup prompt after reinstall')
    assert.ok(options.type === 'info' && options.message === 'Welcome to ' + PRODUCT_NAME && options.cancelId === 2,
      'Expected the first-run welcome prompt')
    welcomed = true
    return { response: options.cancelId }
  }
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'electron') return { url: electron, shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
  const entry = join(dirname(process.execPath), 'resources', 'app.asar', 'src', 'first-run.mjs')
  const { chooseLocations } = await import(pathToFileURL(entry).href)
  const selected = await chooseLocations(new AbortController().signal)
  if (mode === 'kept') {
    assert.ok(!welcomed && !selected.quit && selected.dataDir === dataDir && selected.workspace === workspace,
      'Reinstall did not resume the saved data and workspace locations')
  } else {
    assert.ok(welcomed && selected.quit === true && !existsSync(join(desktop, 'locations.json')),
      'Expected cancellation of first-run setup without saving locations')
  }
}

if (probe === '--check-locations') await verifyLocations()
console.log(`Uninstall fixture ${mode}: profile, desktop, database, backups and protected files verified.`)
