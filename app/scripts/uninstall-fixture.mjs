// The installed-app check runs on a fresh Windows runner. Unlike the mock Host
// probe, this fixture uses the current user's registered desktop location.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PRODUCT_NAME, PRODUCT_SLUG, profileHome } from '../src/product.mjs'

const [, , mode, root] = process.argv
if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
  || resolve(root) !== join(process.env.RUNNER_TEMP, 'ds-uninstall-check')) throw new Error('Expected an isolated Windows installer runner.')
assert.ok(['seed', 'kept', 'cleared'].includes(mode))
const desktop = join(process.env.APPDATA, PRODUCT_NAME)
const dataDir = join(root, 'moved data 数据')
const workspace = join(root, 'project')
const home = profileHome(dataDir)
const database = join(home, 'core', 'state.sqlite')
const protectedFiles = [join(workspace, 'README'), join(dataDir, 'personal.txt'), join(root, 'previous', 'superagent', 'sessions', 'history'),
  join(root, 'imports', 'source'), join(desktop, 'unrelated.txt')]
const managed = new Map([
  [join(desktop, 'locations.json'), JSON.stringify({ dataDir, workspace })],
  [join(desktop, 'host-port.json'), JSON.stringify({ port: 31234 })],
  [join(desktop, 'Network', 'Cookies'), 'fixture'],
  [join(desktop, 'Preferences'), '{}'],
  [join(desktop, 'backups', '1900000000000-49c1f086-c9b4-432b-b2b0-3c6d2443e135', 'manifest.json'), '{}'],
  [join(home, 'profiles', PRODUCT_SLUG, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [PRODUCT_SLUG] } } })],
  [join(home, '.credentials.yaml'), ''],
  [join(home, 'sessions', 'history'), 'fixture'],
])

if (mode === 'seed') {
  mkdirSync(root)
  for (const [file, value] of [...managed, ...protectedFiles.map(path => [path, 'kept'])]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, value, { flag: 'wx' })
  }
  mkdirSync(dirname(database))
  using db = new DatabaseSync(database)
  db.exec("CREATE TABLE records (kind TEXT); INSERT INTO records VALUES ('task'), ('memory')")
}

for (const file of protectedFiles) assert.ok(readFileSync(file, 'utf8') === 'kept', 'An unrelated file changed')
assert.ok(!readdirSync(dataDir).some(name => name.startsWith('.ds-superagent-reset-')), 'An incomplete profile was left behind')
assert.ok(!readdirSync(desktop).some(name => name.startsWith('.ds-superagent-')), 'A pending deletion was left behind')
if (mode === 'cleared') {
  for (const file of [home, ...managed.keys()]) assert.equal(existsSync(file), false, 'A managed item survived cleanup')
} else {
  for (const [file, value] of managed) assert.ok(readFileSync(file, 'utf8') === value, 'A managed item changed')
  using db = new DatabaseSync(database, { readOnly: true })
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM records').get().total, 2)
}
console.log(`Uninstall fixture ${mode}: profile, desktop, database, backups and protected files verified.`)
