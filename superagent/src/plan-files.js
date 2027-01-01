// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.
import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from 'node:fs'

function assertFilePath(filePath, fnName) {
  if (typeof filePath !== 'string' && !(filePath instanceof URL) && !Buffer.isBuffer(filePath)) {
    throw new TypeError(`${fnName} requires a path string, Buffer, or URL`)
  }
}

function normalizeFlushOptions(options) {
  if (options === undefined || options === null) return { flush: true }
  if (typeof options === 'string') return { encoding: options, flush: true }
  if (typeof options === 'object') return { ...options, flush: true }
  if (typeof options === 'function') {
    throw new TypeError('The "options" argument must be of type object or string. Received function')
  }
  // Preserve Node's native ERR_INVALID_ARG_TYPE for invalid primitive options.
  return options
}

export function writeFileFlushedSync(path, data, options) {
  assertFilePath(path, 'writeFileFlushedSync')
  const opts = normalizeFlushOptions(options)
  if (typeof opts !== 'object' || opts === null) return writeFileSync(path, data, opts)
  const encoding = opts.encoding ?? 'utf8'
  const payload = typeof data === 'string' ? Buffer.from(data, encoding) : data
  return writeFileSync(path, payload, opts)
}

const DIR_SYNC_UNSUPPORTED = new Set(['EINVAL', 'EISDIR', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])

export function syncDirSync(dirPath) {
  assertFilePath(dirPath, 'syncDirSync')
  if (process.platform === 'win32') return false
  let fd
  try {
    fd = openSync(dirPath, 'r')
  } catch (error) {
    if (DIR_SYNC_UNSUPPORTED.has(error?.code)) return false
    throw error
  }
  try {
    fsyncSync(fd)
  } catch (error) {
    if (DIR_SYNC_UNSUPPORTED.has(error?.code)) return false
    throw error
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch {}
  }
  return true
}

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
const SYNC_WAIT = new Int32Array(new SharedArrayBuffer(4))

// Keep synchronous waits short: the host cannot handle other work until they finish.
export function replaceFileSync(temp, path, check = () => {}) {
  for (let attempt = 1; ; attempt += 1) {
    check()
    try {
      return renameSync(temp, path)
    } catch (error) {
      if (process.platform !== 'win32' || attempt >= 5 || !BUSY.has(error?.code)) throw error
      Atomics.wait(SYNC_WAIT, 0, 0, 20 * attempt)
    }
  }
}
