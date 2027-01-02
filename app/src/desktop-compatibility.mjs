import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

export const businessSchemas = Object.freeze([1, 2])

export function validDataCompatibility(value) {
  return value?.version === 1 && /^[0-9a-f]{64}$/u.test(value.runtimeSha256) && value.storage === 'jsonl'
    && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(value.dshVersion) && Number.isSafeInteger(value.sessionVersion)
    && value.sessionVersion > 0 && Array.isArray(value.businessSchemas) && value.businessSchemas.length > 0
    && value.businessSchemas.every(schema => Number.isSafeInteger(schema) && schema > 0)
}

export function dataCompatibility({ files, manifest, dshVersion, sessionVersion }) {
  const byName = ([left], [right]) => left < right ? -1 : left > right ? 1 : 0
  const runtime = files.filter(([name]) => /^dist\/[\w.-]+\.js$/u.test(name)).sort(byName)
  if (!runtime.some(([name]) => name === 'dist/index.js') || !runtime.some(([name]) => name === 'dist/storage.js')) {
    throw new Error('The product runtime is incomplete.')
  }
  const hash = createHash('sha256')
  for (const [name, contents] of runtime) hash.update(JSON.stringify([name, createHash('sha256').update(contents).digest('hex')]))
  hash.update(JSON.stringify(Object.entries({ ...manifest.peerDependencies, ...manifest.dependencies }).sort(byName)))
  return { version: 1, runtimeSha256: hash.digest('hex'), dshVersion, sessionVersion, storage: 'jsonl', businessSchemas }
}

export async function installedDataCompatibility() {
  const require = createRequire(import.meta.url)
  const root = dirname(require.resolve('ds-superagent/package.json'))
  const dshVersion = require('@deepseek-ai/dsh/package.json').version
  const { sessionFormatCatalog } = await import('@deepseek-ai/dsh-session-format-catalog')
  const names = (await readdir(join(root, 'dist'))).filter(name => /^[\w.-]+\.js$/u.test(name))
  const files = await Promise.all(names.map(async name => [`dist/${name}`, await readFile(join(root, 'dist', name))]))
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  return dataCompatibility({ files, manifest, dshVersion, sessionVersion: sessionFormatCatalog.currentVersion })
}

export function compareDataCompatibility({ current, target, data }) {
  if (!validDataCompatibility(target) || target.runtimeSha256 !== current.runtimeSha256
    || target.dshVersion !== current.dshVersion || target.sessionVersion !== current.sessionVersion) {
    return { state: 'unknown', reason: 'The target has no verified matching data contract.' }
  }
  if (data.storage !== 'jsonl' || !target.businessSchemas.includes(data.schema) || data.sessionsReadable === false) {
    return { state: 'incompatible', reason: 'The target cannot read the current data format.' }
  }
  if (data.sessionsReadable !== true) return { state: 'unknown', reason: 'The Session format could not be verified.' }
  if (data.unresolved) return { state: 'backup-required', reason: 'Current work needs to settle before a restorable snapshot can be created.' }
  return { state: 'compatible', reason: 'The product runtime, DSH and local data formats match.' }
}
