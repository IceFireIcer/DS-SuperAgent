import { createHash } from 'node:crypto'
import { lstat, open, realpath } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { CoreError } from './model.js'
import { protectedPath } from './path-safety.js'
import { completeUtf8Length } from './remote-output.js'
import { sanitizeSecrets } from './sanitize.js'

const maxResourceBytes = 1_048_576
const maxPageBytes = 8192

export function skillResourcePath(value: unknown) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 512 || /[\\:\p{Cc}<>"|?*]/u.test(value)) {
    throw new CoreError('PATH_DENIED', 'Choose a relative resource path inside this skill bundle.')
  }
  const parts = value.split('/')
  if (protectedPath(value) || parts.length > 16 || parts.some(part => !part || part === '.' || /[. ]$/u.test(part)
    || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)) || value.toLowerCase() === 'skill.md') {
    throw new CoreError('PATH_DENIED', 'Choose a relative resource path inside this skill bundle.')
  }
  return value
}

function fileVersion(info: BigIntStats) {
  return [info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs, info.size].join(':')
}

function stale() {
  return new CoreError('REFERENCE_STALE', 'The skill or its resource changed. Search again.')
}

async function checkedFile(root: string, file: string) {
  const path = relative(root, file)
  if (!path || isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) {
    throw new CoreError('PATH_DENIED', 'The requested file is outside this skill bundle.')
  }
  let current = root
  for (const part of path.split(sep)) {
    const directory = await lstat(current, { bigint: true })
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new CoreError('PATH_DENIED', 'Skill directories must not be links.')
    current = join(current, part)
  }
  const info = await lstat(file, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n || relative(file, await realpath(file))) {
    throw new CoreError('PATH_DENIED', 'Choose a regular file inside this skill bundle.')
  }
  return fileVersion(info)
}

/** The public provider returns the resolved instruction path. Pin it without reading the body at discovery. */
export async function localSkillVersion(skillsPath: string, file: string) {
  try {
    const root = await realpath(skillsPath)
    const path = relative(root, file).split(sep)
    if (!isAbsolute(file) || !(path.length === 1 && file.endsWith('.md') || path.length === 2 && basename(file) === 'SKILL.md')) {
      throw new CoreError('PATH_DENIED', 'The skill is outside its configured provider root.')
    }
    return await checkedFile(root, file)
  } catch (error) {
    if (error instanceof CoreError) throw error
    throw stale()
  }
}

export async function localSkillResource(skillsPath: string, file: string, version: string, path: string, signal: AbortSignal) {
  const resource = skillResourcePath(path)
  try {
    if (await localSkillVersion(skillsPath, file) !== version) throw stale()
    const root = dirname(file)
    if (basename(file) !== 'SKILL.md' || !relative(await realpath(skillsPath), root)) {
      throw new CoreError('PATH_DENIED', 'A flat skill has no bundle resources.')
    }
    const target = join(root, resource)
    const before = await checkedFile(root, target)
    signal.throwIfAborted()
    const handle = await open(target, 'r')
    try {
      const info = await handle.stat({ bigint: true })
      if (fileVersion(info) !== before || !info.isFile() || info.nlink !== 1n) throw stale()
      if (info.size > BigInt(maxResourceBytes)) throw new CoreError('CAPABILITY_BUDGET', 'This skill resource exceeds 1 MiB.')
      const data = Buffer.alloc(Number(info.size))
      let offset = 0
      while (offset < data.length) {
        signal.throwIfAborted()
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
        if (!bytesRead) throw stale()
        offset += bytesRead
      }
      if (fileVersion(await handle.stat({ bigint: true })) !== before || await checkedFile(root, target) !== before) throw stale()
      return data
    } finally { await handle.close() }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof CoreError) throw error
    throw new CoreError('NOT_FOUND', 'This skill resource is unavailable.')
  }
}

function integer(value: unknown, fallback: number) {
  if (value === undefined || value === '') return fallback
  if (typeof value !== 'string' || !/^\d{1,8}$/u.test(value)) throw new CoreError('INVALID_INPUT', 'Use a byte offset and page size.')
  return Number(value)
}

export function skillPage(value: string | Buffer, args: Record<string, unknown>, sanitize: (text: string) => string) {
  const offset = integer(args.offset, 0)
  const maxBytes = integer(args.maxBytes, 4096)
  if (maxBytes < 4 || maxBytes > maxPageBytes) throw new CoreError('INVALID_INPUT', 'Choose a page size of 4 to 8192 bytes.')
  const raw = typeof value === 'string' ? Buffer.from(value) : value
  if (raw.length > maxResourceBytes) throw new CoreError('CAPABILITY_BUDGET', 'This skill resource exceeds 1 MiB.')
  const digest = createHash('sha256').update(raw).digest('hex')
  let text: string | undefined
  if (!raw.includes(0)) {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw) }
    catch { /* Binary assets are returned in bounded base64 pages. */ }
  }
  // Sanitize before pagination so a page starting in the middle of a value cannot reveal it.
  const data = text === undefined ? raw : Buffer.from(sanitize(sanitizeSecrets(text)))
  if (offset > data.length || text !== undefined && offset < data.length && (data[offset]! & 0xc0) === 0x80) {
    throw new CoreError('INVALID_INPUT', 'Continue at nextOffset from the previous page.')
  }
  const window = data.subarray(offset, offset + maxBytes)
  const bytes = text === undefined ? window.length : completeUtf8Length(window)
  const nextOffset = offset + bytes
  const encoding = text === undefined ? 'base64' : 'utf8'
  return { digest, page: { text: window.subarray(0, bytes).toString(encoding), encoding, offset, nextOffset,
    totalBytes: data.length, truncated: nextOffset < data.length } }
}
