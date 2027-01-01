import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { canonicalJson } from './commands.js'
import { CoreError } from './model.js'
import { maxWorkCopyChangeBytes, maxWorkCopyChanges, runGit } from './work-copy.js'

export type Content = { data: string; sha256: string; executable: boolean } | null
export interface Selection { path: string; stage: 'index' | 'working'; previousPath?: string }
export interface SelectedFile {
  path: string
  commit: Content
  index?: Content
  working?: Content
  indexEntry?: string
}

export const digest = (data: unknown) => createHash('sha256').update(canonicalJson(data)).digest('hex')
export function content(bytes: Buffer, executable: boolean): Content {
  return { data: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'), executable }
}
export function same(left: Content, right: Content) {
  return left?.sha256 === right?.sha256 && left?.executable === right?.executable
}
export const version = (value: Content) => value ? { sha256: value.sha256, executable: value.executable } : null
export const inherited = (entry: SelectedFile) => entry.working === undefined ? entry.index! : entry.working

export function safeRelative(path: unknown): asserts path is string {
  if (typeof path !== 'string' || !path || Buffer.byteLength(path) > 1024 || /[\\:]/u.test(path)
    || Array.from(path).some(character => character.charCodeAt(0) < 32)
    || path.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/u.test(part) || part.toLowerCase() === '.git')
    || /^\.agents\/worktrees(?:\/|$)/iu.test(path)) {
    throw new CoreError('PATH_DENIED', 'Select an exact relative file path outside worktree and Git administration directories.')
  }
}

export function selection(input: unknown): Selection[] {
  if (!Array.isArray(input) || input.length > maxWorkCopyChanges) throw new CoreError('INVALID_INPUT', 'Choose a bounded file selection.')
  const paths = new Set<string>()
  return input.map(row => {
    if (!row || typeof row !== 'object' || Object.keys(row).some(key => !['path', 'stage', 'previousPath'].includes(key))
      || !['index', 'working'].includes(row.stage)) throw new CoreError('INVALID_INPUT', 'Select the index or working version for each file.')
    safeRelative(row.path)
    if (row.previousPath !== undefined) safeRelative(row.previousPath)
    for (const path of [row.path, ...(row.previousPath ? [row.previousPath] : [])]) {
      const id = canonicalJson([process.platform === 'win32' ? path.toLowerCase() : path, row.stage])
      if (paths.has(id)) throw new CoreError('INVALID_INPUT', 'Select each file version once.')
      paths.add(id)
    }
    return { path: row.path, stage: row.stage, ...(row.previousPath ? { previousPath: row.previousPath } : {}) }
  })
}

export function git(root: string, args: string[]) {
  return runGit(root, ['--no-optional-locks', '--literal-pathspecs', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], maxWorkCopyChangeBytes)
}

export async function physicalIdentity(path: string) {
  const info = await lstat(path, { bigint: true })
  if (!info.isDirectory() || !info.ino || relative(path, await realpath(path)) !== '') {
    throw new CoreError('WORKTREE_CHANGED', 'The checkout needs a stable physical directory without symlinks.')
  }
  return [info.dev, info.ino, info.birthtimeNs].join(':')
}

export async function repository(root: string) {
  const identity = await physicalIdentity(root)
  const [top, common, admin, commit, branch] = (await git(root, ['rev-parse', '--path-format=absolute', '--show-toplevel',
    '--git-common-dir', '--git-dir', 'HEAD', '--abbrev-ref', 'HEAD'])).toString('utf8').trimEnd().split(/\r?\n/u)
  if (!top || relative(root, top) || !common || !isAbsolute(common) || !admin || !commit || !/^[0-9a-f]{40,64}$/u.test(commit) || !branch) {
    throw new CoreError('WORKTREE_UNAVAILABLE', 'Select an authorized Git repository root with a commit or queue writes in this directory.')
  }
  return { root, identity, repositoryId: await physicalIdentity(common), adminId: await physicalIdentity(admin), commit, branch }
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

async function fileTarget(root: string, path: string, create = false) {
  safeRelative(path)
  const target = resolve(root, path)
  let current = root
  const parts = path.split('/')
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    if (create) await mkdir(current).catch(error => { if (error.code !== 'EEXIST') throw error })
    const info = await lstat(current).catch(error => { if (!missing(error)) throw error })
    if (info && !info.isDirectory()) throw new CoreError('PATH_DENIED', 'The selected path has an unsafe ancestor.')
    if (!info) break
  }
  return target
}

export async function readContent(root: string, path: string): Promise<Content> {
  const target = await fileTarget(root, path)
  const info = await lstat(target).catch(error => { if (!missing(error)) throw error })
  if (!info) return null
  if (!info.isFile() || info.size > maxWorkCopyChangeBytes || info.nlink !== 1) {
    throw new CoreError('WORKTREE_UNSUPPORTED', 'Choose a bounded regular file without links.')
  }
  const bytes = await readFile(target)
  const after = await lstat(target)
  if (!after.isFile() || after.ino !== info.ino || after.ctimeMs !== info.ctimeMs || bytes.length !== info.size) throw changed()
  return content(bytes, Boolean(info.mode & 0o111))
}

export const changed = () => new CoreError('WORKTREE_CHANGED', 'Files, checkout, or index changed. Review a fresh preview before continuing.')

export async function replaceContent(root: string, path: string, before: Content, next: Content) {
  if (!same(await readContent(root, path), before)) throw changed()
  if (same(before, next)) return
  const target = await fileTarget(root, path, next !== null)
  if (!next) return unlink(target)
  const options = { flag: 'wx', mode: next.executable ? 0o755 : 0o644 }
  const data = Buffer.from(next.data, 'base64')
  if (!before) return writeFile(target, data, options)
  const temporary = join(dirname(target), '.ds-change-' + randomUUID())
  await writeFile(temporary, data, options)
  try {
    if (!same(await readContent(root, path), before)) throw changed()
    await rename(temporary, target)
  } finally { await unlink(temporary).catch(error => { if (!missing(error)) throw error }) }
}

export async function gitVersion(root: string, path: string, commit?: string) {
  safeRelative(path)
  const args = commit ? ['ls-tree', '-z', commit, '--', path] : ['ls-files', '--stage', '-z', '--', path]
  const entry = (await git(root, args)).toString('utf8')
  if (!entry) return { entry: '', file: null }
  const match = /^(100644|100755) (?:blob )?([a-f0-9]{40,64})(?: 0)?\t(.+)$/u.exec(entry.slice(0, -1))
  if (!match || match[3] !== path) throw new CoreError('WORKTREE_UNSUPPORTED', 'Resolve unmerged, linked, or non-file entries before selecting them.')
  const data = await git(root, ['cat-file', 'blob', match[2]!])
  return { entry: match[1] + ',' + match[2] + ',' + path, file: content(data, process.platform !== 'win32' && match[1] === '100755') }
}

export function checkBudget(files: Content[]) {
  if (files.length > maxWorkCopyChanges * 4 || files.reduce((size, file) => size + (file ? Buffer.byteLength(file.data, 'base64') : 0), 0) > maxWorkCopyChangeBytes) {
    throw new CoreError('WORKTREE_UNSUPPORTED', 'The selection exceeds the snapshot budget. Choose fewer files.')
  }
}

export async function capture(root: string, commit: string, selected: Selection[]) {
  const entries = new Map<string, SelectedFile>()
  const copied: Content[] = []
  for (const row of selected) {
    for (const path of [row.path, ...(row.previousPath ? [row.previousPath] : [])]) {
      const existing = entries.get(path)
      const file = existing ?? { path, commit: (await gitVersion(root, path, commit)).file }
      if (!existing) copied.push(file.commit)
      if (row.stage === 'index') {
        const index = await gitVersion(root, path)
        file.index = index.file
        file.indexEntry = index.entry
      } else file.working = await readContent(root, path)
      if (row.previousPath && (path === row.previousPath ? file[row.stage] !== null || !file.commit : !file[row.stage])) {
        throw new CoreError('WORKTREE_UNSUPPORTED', 'Select both the deleted source and the new regular file of a rename.')
      }
      if (!file.commit && !file[row.stage]) throw new CoreError('WORKTREE_INPUT_MISSING', 'Select the missing input and explain its intended use before starting work.')
      copied.push(file[row.stage]!)
      checkBudget(copied)
      entries.set(path, file)
    }
  }
  return [...entries.values()]
}

export async function applySnapshot(root: string, files: SelectedFile[]) {
  for (const file of files) {
    const current = await readContent(root, file.path)
    const next = inherited(file)
    if (!same(current, next)) await replaceContent(root, file.path, file.commit, next)
    if (file.index !== undefined) {
      const index = await gitVersion(root, file.path)
      if (!same(index.file, file.index)) {
        if (!same(index.file, file.commit)) throw changed()
        await git(root, file.indexEntry ? ['update-index', '--add', '--cacheinfo', file.indexEntry]
          : ['update-index', '--force-remove', '--', file.path])
      }
    }
    if (!same(await readContent(root, file.path), next) || file.index !== undefined && !same((await gitVersion(root, file.path)).file, file.index)) throw changed()
  }
}
