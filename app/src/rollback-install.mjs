import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, chmod, link, lstat, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { validDataCompatibility } from './desktop-compatibility.mjs'
import { isNewer } from './updates.mjs'

const failedVerification = () => Object.assign(new Error('Desktop package verification failed.'), { code: 'ROLLBACK_VERIFICATION' })
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const backupId = value => typeof value === 'string' && /^\d{13}-/u.test(value) && uuid.test(value.slice(14))
const validVersion = value => typeof value === 'string' && value.length <= 64 && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(value)
const pending = new Set(['installing', 'awaiting-installation', 'wrong-version', 'host-failed', 'data-unverified'])

export function readRollbackOperation(value) {
  if (!uuid.test(value?.id) || !backupId(value.backupId) || value.safetyBackupId !== undefined && !backupId(value.safetyBackupId)
    || !validVersion(value.version) || !validVersion(value.sourceVersion) || !isNewer(value.sourceVersion, value.version)
    || ![value.sha256, value.baseline].every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash))
    || !['AppImage', 'ZIP', 'NSIS', 'deb'].includes(value.format) || !['x64', 'arm64'].includes(value.arch)
    || !validDataCompatibility(value.dataCompatibility)
    || !pending.has(value.state) && !['prepared', 'installed', 'interrupted', 'install-failed', 'superseded'].includes(value.state)) throw failedVerification()
  return value
}

export function rollbackJournal(userData) {
  const path = join(userData, 'desktop-rollback.json')
  return {
    async read() {
      const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error })
      if (!info) return undefined
      if (!info.isFile() || info.size > 4096) throw failedVerification()
      return readRollbackOperation(JSON.parse(await readFile(path, 'utf8')))
    },
    async write(value) {
      readRollbackOperation(value)
      const temp = `${path}.${randomUUID()}.tmp`
      const file = await open(temp, 'wx', 0o600)
      try {
        await file.writeFile(JSON.stringify(value))
        await file.sync()
        await file.close()
        await rename(temp, path)
      } finally {
        await file.close()
        await rm(temp, { force: true })
      }
    },
  }
}

export async function receiveRollbackPackage(target, source, save) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of source) {
    size += chunk.length
    if (size > target.sizeBytes) throw failedVerification()
    hash.update(chunk)
    if (save) await save(chunk)
  }
  if (size !== target.sizeBytes || hash.digest('hex') !== target.sha256) throw failedVerification()
}

// The daily updater owns its cache and feed. Use a unique file for this one approved version.
export async function downloadRollbackPackage({ target, userData, executable, signal, id }) {
  if (target.manual) return undefined
  const appImage = target.format === 'AppImage'
  const program = appImage ? process.env.APPIMAGE : executable
  if (!program || !isAbsolute(program) || !(await lstat(program)).isFile()) throw failedVerification()
  await access(dirname(program), constants.W_OK)
  const path = join(appImage ? dirname(program) : userData, `.rollback-${id}-${target.filename}`)
  const file = await open(path, 'wx', 0o600)
  try {
    const response = await fetch(target.download, { signal })
    if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:') throw failedVerification()
    await receiveRollbackPackage(target, response.body, chunk => file.writeFile(chunk))
    await file.sync()
    await file.close()
    if (appImage) await chmod(path, 0o700)
    return { path, program }
  } catch (error) {
    await file.close().catch(() => {})
    await rm(path, { force: true })
    throw error
  }
}

export async function launchRollbackPackage({ target, staged, operation, relaunch, verifyOwner }) {
  const { path, program } = staged
  if (!(await lstat(path)).isFile() || !(await lstat(program)).isFile()) throw failedVerification()
  await access(dirname(program), constants.W_OK)
  await receiveRollbackPackage(target, createReadStream(path))
  verifyOwner()
  if (target.format === 'AppImage' && process.platform === 'linux' && program === process.env.APPIMAGE) {
    const previous = `${program}.before-${operation.id}`
    await link(program, previous)
    try {
      verifyOwner()
      await rename(path, program)
      relaunch(program)
    } catch (error) {
      await rename(previous, program)
      throw error
    }
    return
  }
  if (target.format !== 'NSIS' || process.platform !== 'win32') throw failedVerification()
  const installer = spawn(path, ['/S', '--updated', '--force-run', '/KEEP_APP_DATA', `/D=${dirname(program)}`], {
    detached: true, windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore', shell: false,
  })
  await new Promise((resolve, reject) => {
    installer.once('error', reject)
    installer.once('spawn', resolve)
  })
  installer.unref()
}

export async function installRollback({ id, baseline, target, backup, confirm, verify, record, launch, open }) {
  if (!backup?.restorable || backup.targetVersion !== target.version || backup.sourceVersion === target.version) throw failedVerification()
  const operation = { id, baseline, version: target.version, sourceVersion: backup.sourceVersion,
    arch: process.arch, dataCompatibility: target.dataCompatibility,
    backupId: backup.id, sha256: target.sha256, format: target.format, state: 'prepared' }
  await record(readRollbackOperation({ ...operation }))
  if (!await confirm(operation)) return operation
  await verify()
  operation.state = target.manual ? 'awaiting-installation' : 'installing'
  await record({ ...operation })
  try {
    if (target.manual) await open(target.page)
    else await launch(operation)
  } catch (error) {
    await record({ ...operation, state: 'install-failed' })
    throw error
  }
  return operation
}

export function reconcileRollback(operation, { version, healthy, compatible }) {
  if (!pending.has(operation.state)) return operation
  if (operation.state === 'awaiting-installation' && operation.sourceVersion === version) return operation
  let state
  if (version === operation.sourceVersion) state = 'interrupted'
  else if (isNewer(version, operation.sourceVersion)) state = 'superseded'
  else if (version !== operation.version) state = 'wrong-version'
  else if (!compatible) state = 'data-unverified'
  else state = healthy ? 'installed' : 'host-failed'
  if (operation.state === state && operation.actualVersion === version) return operation
  return { ...operation, actualVersion: version, state }
}

// A restart only inspects the installed program. Launch authority belongs to the original confirmation.
export function rollbackStart(operation, version) {
  if (!pending.has(operation?.state)) return 'ordinary'
  if (version === operation.version) return 'verify'
  if (version === operation.sourceVersion || isNewer(version, operation.sourceVersion)) return 'ordinary'
  return 'wrong-version'
}

export function verifyRollbackProgram(operation, { version, arch, format, contract }) {
  if (rollbackStart(operation, version) !== 'verify' || operation.arch !== arch || operation.format !== format
    || !isDeepStrictEqual(operation.dataCompatibility, contract)) throw failedVerification()
}

export async function restoreRollbackSnapshot({ operation, requestedId, inspect, confirm, preserve, record, restore }) {
  if (requestedId !== operation.id || !['host-failed', 'data-unverified'].includes(operation.state)
    || operation.safetyBackupId) throw failedVerification()
  const snapshot = await inspect()
  if (!snapshot.restorable || snapshot.id !== operation.backupId || snapshot.sourceVersion !== operation.sourceVersion
    || snapshot.targetVersion !== operation.version) throw failedVerification()
  if (!await confirm(snapshot)) return false
  const safety = await preserve()
  if (!safety.restorable || safety.id === operation.backupId || !isDeepStrictEqual(snapshot, await inspect())) throw failedVerification()
  // Persist the new recovery point before either live store moves. Startup never replays the restore.
  await record({ ...operation, safetyBackupId: safety.id })
  await restore(snapshot.id)
  return true
}
