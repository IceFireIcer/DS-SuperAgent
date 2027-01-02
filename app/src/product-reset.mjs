// Keep this module usable by an offline desktop uninstaller. Only the confirmed,
// stopped profile can be renamed for removal. Startup never deletes a live profile.
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { real, within } from './copy-tree.mjs'
import { assertHostLockFree, hostLockPath } from './host-lock.mjs'
import { directoryIdentity, sameDirectory } from './move-data.mjs'
import { PRODUCT_SLUG, profileHome } from './product.mjs'

// Only the uninstall wizard may resume its own cleanup. Choosing to keep the
// remainder after a failure must not queue another deletion on the next launch.
const settingsJournal = '.ds-superagent-reset.json'
const journal = options => options.uninstall ? '.ds-superagent-uninstall.json' : settingsJournal
const locations = 'locations.json'
const portFile = 'host-port.json'
const profileEntries = new Set([
  'profiles', 'sessions', 'storages', 'media', 'attachments', 'logs', 'cache', 'host.lock', 'host.lock.tmp',
  'cordis.patch.yml', '.env', '.credentials.yaml', '.providers.yaml', '.models.yaml',
])
const desktopStorage = new Set([
  'bot-views.json', 'tray-close-acknowledged', 'locations.json.tmp', 'desktop-rollback.json',
  'Preferences', 'Secure Preferences', 'Local State', 'Network', 'Network Persistent State',
  'Local Storage', 'Session Storage', 'IndexedDB', 'WebStorage', 'Service Worker', 'File System',
  'Cookies', 'Cookies-journal', 'Trust Tokens', 'Trust Tokens-journal', 'TransportSecurity',
  'Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'DawnCache',
  'Dictionaries', 'declarative_performance_observer.db', 'declarative_performance_observer.db-journal',
  'ShaderCache', 'GrShaderCache', 'GraphiteDawnCache', 'Shared Dictionary', 'SharedStorage',
  'SharedStorage-wal', 'blob_storage', 'databases', 'Storage', 'WebRTC Logs', 'Crashpad',
  'VideoDecodeStats', 'VideoEncoderMetrics', 'Web Data', 'Web Data-journal', 'DIPS', 'DIPS-wal',
])
const info = path => lstatSync(path, { throwIfNoEntry: false })
const invalid = () => new Error('Cannot verify the current product and desktop data locations.')

function readRecord(file) {
  const entry = info(file)
  if (!entry?.isFile() || entry.size > 1024 * 1024) throw invalid()
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { throw invalid() }
}

function identity(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || dirname(path) === path) throw invalid()
  const id = directoryIdentity(path)
  if (!sameDirectory(path, id)) throw invalid()
  return id
}

// Windows often supplies an 8.3 spelling for the same directory. Accept that alias,
// but never a junction redirecting a selected folder or one of its parents.
function selectedDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw invalid()
  const selected = resolve(path)
  const actual = real(selected)
  if (actual !== selected) {
    for (let at = selected; dirname(at) !== at; at = dirname(at)) {
      if (info(at)?.isSymbolicLink()) throw invalid()
    }
  }
  return actual
}

function checkRoots(roots, protectedPaths) {
  for (const path of protectedPaths) {
    if (typeof path !== 'string' || !isAbsolute(path)) throw invalid()
    const other = real(path)
    if (roots.some(root => within(root, other) || within(other, root))) throw invalid()
  }
}

function location({ desktop, fixedDir, dataDir }) {
  const file = join(desktop, locations)
  const saved = fixedDir && !info(file) ? { dataDir: fixedDir } : readRecord(file)
  if (typeof saved?.dataDir !== 'string' || !isAbsolute(saved.dataDir)) throw invalid()
  let current
  try { current = selectedDirectory(saved.dataDir) }
  catch (error) {
    error.remaining = resetTargets(saved.dataDir, desktop)
    throw error
  }
  if ((dataDir && selectedDirectory(dataDir) !== current) || (fixedDir && selectedDirectory(fixedDir) !== current)) throw invalid()
  return { dataDir: current, workspace: saved.workspace }
}

export const resetTargets = (dataDir, desktop) => `${profileHome(dataDir)}\n${desktop}`

export function inspectProductReset(options, expected) {
  const desktop = selectedDirectory(options.desktop)
  const desktopId = identity(desktop)
  const { dataDir, workspace } = location(options)
  const protectedPaths = options.protectedPaths ?? []
  try {
    const plan = inspectProfile({ desktop, desktopId, dataDir, port: options.port },
      workspace === undefined ? protectedPaths : [...protectedPaths, workspace])
    if (expected && !isDeepStrictEqual(plan, expected)) throw invalid()
    return plan
  } catch (error) {
    error.remaining = resetTargets(dataDir, desktop)
    throw error
  }
}

function inspectProfile({ desktop, desktopId, dataDir, port: expectedPort }, protectedPaths) {
  const parentId = identity(dataDir)
  const home = profileHome(dataDir)
  const homeId = identity(home)
  checkRoots([home], [desktop])
  checkRoots([desktop, home], protectedPaths)
  const port = readRecord(join(desktop, portFile))?.port
  if (!Number.isInteger(port) || port < 1 || port > 65535 || (expectedPort !== undefined && port !== expectedPort)) throw invalid()
  const profiles = join(home, 'profiles')
  const profile = join(profiles, PRODUCT_SLUG)
  identity(profiles)
  identity(profile)
  const bundles = readRecord(join(profile, 'package.json'))?.dsh?.profile?.bundles
  if (!Array.isArray(bundles) || !bundles.includes(PRODUCT_SLUG)) throw invalid()
  return { desktop, desktopId, dataDir, parentId, homeId, port }
}

function lockOfflineProfile(home, plan, options, partial = false) {
  const lock = hostLockPath(home)
  if (info(lock)) {
    if (!info(lock).isFile() || assertHostLockFree(lock)?.port !== plan.port) throw invalid()
  }
  const core = join(home, 'core')
  if (partial && !info(core)) return
  identity(core)
  const file = join(core, 'state.sqlite')
  if (partial && !info(file)) return
  if (!info(file)?.isFile()) throw invalid()
  for (const suffix of ['-shm', '-wal', '-journal']) {
    if (info(file + suffix)?.isSymbolicLink()) throw invalid()
  }
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; ROLLBACK')
    if (options.uninstall) {
      // Settings can query the live Host. The offline wizard must check every
      // registered project, including ones other than the last selected workspace.
      const directories = db.prepare("SELECT body FROM records WHERE kind = 'product-directory'")
      const roots = [plan.desktop, profileHome(plan.dataDir), home]
      for (const { body } of directories.iterate()) checkRoots(roots, [JSON.parse(body).root])
    }
    return db
  } catch (error) { db.close(); throw error }
}

const stagedProfile = plan => join(plan.dataDir, `.ds-superagent-reset-${plan.id}`)

/** Stage the confirmed profile only after the desktop Host has exited. */
export function queueProductReset(plan, options) {
  inspectProductReset(options, plan)
  const home = profileHome(plan.dataDir)
  const job = { ...plan, id: randomUUID() }
  const pending = join(plan.desktop, journal(options))
  const stage = stagedProfile(job)
  if (info(stage)) throw invalid()
  const temporary = `${pending}.${job.id}.tmp`
  if (info(pending)) throw invalid()
  const db = lockOfflineProfile(home, plan, options)
  try {
    writeFileSync(temporary, JSON.stringify(job), { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temporary, pending)
  } finally {
    // Windows requires the database handle to be closed before a directory rename.
    db.close()
    rmSync(temporary, { force: true })
  }
  try {
    if (!sameDirectory(home, plan.homeId)) throw invalid()
    renameSync(home, stage)
  } catch (error) {
    unlinkSync(pending)
    throw error
  }
}

function desktopEntries(desktop) {
  const entries = readdirSync(desktop).filter(name => desktopStorage.has(name) || /^bot-views[.]json[.][0-9]+[.][a-f0-9-]{36}[.]tmp$/u.test(name))
    .map(name => join(desktop, name))
  for (const [folder, pattern] of [
    ['Partitions', /^ds-superagent-browser-[a-f0-9]{32}$/u],
    ['logs', /^operations[.]jsonl(?:[.][a-f0-9-]{36}[.]tmp)?$/u],
    ['backups', /^[.]?[0-9]{13}-[a-f0-9-]{36}(?:[.]pending)?$/u],
  ]) {
    const parent = join(desktop, folder)
    if (!info(parent)) continue
    identity(parent)
    for (const name of readdirSync(parent)) {
      if (pattern.test(name)) entries.push(join(parent, name))
    }
  }
  return entries
}

/** Run with the desktop single-instance lock before Electron opens any browser storage. */
export function finishProductReset(options) {
  const prior = join(options.desktop, settingsJournal)
  if (!info(join(options.desktop, journal(options))) && !(options.uninstall && info(prior))) return false
  const desktop = selectedDirectory(options.desktop)
  const pending = join(desktop, journal(options))
  if (options.uninstall && info(prior)) {
    if (info(pending) || !info(prior).isFile()) throw invalid()
    renameSync(prior, pending)
  }
  const plan = readRecord(pending)
  if (plan?.desktop !== desktop || identity(desktop) !== plan.desktopId || typeof plan.id !== 'string'
    || !/^[a-f0-9-]{36}$/u.test(plan.id) || typeof plan.dataDir !== 'string' || !isAbsolute(plan.dataDir)) throw invalid()
  const stage = stagedProfile(plan)
  let remaining = [desktop, stage]
  try {
    remaining = pendingEntries(options, plan, stage)
    if (remaining.length) {
      const verify = () => {
        if (!sameDirectory(desktop, plan.desktopId) || !sameDirectory(stage, plan.homeId)) throw invalid()
      }
      const partial = !info(join(desktop, locations)) && !info(join(desktop, portFile))
      const core = join(stage, 'core')
      const db = lockOfflineProfile(stage, plan, options, partial)
      try {
        while (remaining[0] !== core) {
          verify()
          const target = remaining[0]
          if (dirname(target) !== desktop && dirname(target) !== stage) identity(dirname(target))
          rmSync(target, { recursive: true, force: true, maxRetries: 3 })
          remaining.shift()
        }
      } finally { db?.close() }
      verify()
      rmSync(core, { recursive: true, force: true, maxRetries: 3 })
      remaining.shift()
      verify()
      // Keep unrelated items which predated the profile in a shared folder.
      if (readdirSync(stage).length) {
        const home = profileHome(plan.dataDir)
        if (info(home)) throw invalid()
        renameSync(stage, home)
      } else rmdirSync(stage)
      remaining.shift()
    }
    remaining.push(pending)
    unlinkSync(pending)
  } catch (error) {
    error.remaining = options.uninstall ? [...new Set(remaining.map(path => within(path, stage) ? stage : desktop))].join('\n')
      : remaining.join('\n')
    throw error
  }
  return true
}

function pendingEntries(options, plan, stage) {
  const { desktop, dataDir } = plan
  if (identity(dataDir) !== plan.parentId) throw invalid()
  const home = profileHome(dataDir)
  const file = join(desktop, locations)
  const port = join(desktop, portFile)
  if (!info(stage)) {
    if (!info(file) && !info(port) && (!info(home) || sameDirectory(home, plan.homeId) && !info(join(home, 'core')))) return []
    // The confirmation was durable, but the shell exited before the rename.
    if (!isDeepStrictEqual({ ...inspectProductReset(options), id: plan.id }, plan)) throw invalid()
    lockOfflineProfile(home, plan, options).close()
    if (!sameDirectory(home, plan.homeId)) throw invalid()
    renameSync(home, stage)
  }
  if (!sameDirectory(stage, plan.homeId) || info(home)) throw invalid()
  checkRoots([desktop], [stage])
  checkRoots([desktop, stage], options.protectedPaths ?? [])
  if (info(file) || options.fixedDir) {
    const current = location(options)
    if (current.dataDir !== dataDir) throw invalid()
    if (current.workspace !== undefined) checkRoots([desktop, stage], [current.workspace])
  } else if (info(port)) throw invalid()
  if (info(port) && readRecord(port)?.port !== plan.port) throw invalid()
  const profile = readdirSync(stage).filter(name => profileEntries.has(name) || /^[.]sessions[.](restore|previous)-[a-f0-9-]{36}$/u.test(name))
  return [...desktopEntries(desktop), ...profile.map(name => join(stage, name)), port, file, join(stage, 'core'), stage]
}
