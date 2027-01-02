import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { buildRecordFromFiles, requiredArtifactNames } from '../../scripts/desktop-build-record.mjs'
import { installedDataCompatibility } from '../src/desktop-compatibility.mjs'
import { distribution } from '../src/desktop-versions.mjs'
import { ARTIFACT_PREFIX, REPOSITORY } from '../src/product.mjs'
import { RELEASES_URL } from '../src/updates.mjs'

// Evaluated in the check-packed Electron main process only. Keep the installed app and its checks intact.
function installFixture({ file, history, tag, download, record, normal, incompatible }) {
  const env = process.env
  const fs = process.getBuiltinModule('fs')
  const { basename, dirname, join } = process.getBuiltinModule('path')
  const root = dirname(env.DS_SUPERAGENT_HOME ?? '')
  if (process.type !== 'browser' || env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted'
    || env.DS_SUPERAGENT_MOCK_MODEL !== '1' || !/^ds-superagent-packed-[a-zA-Z0-9]{6}$/u.test(basename(root))
    || dirname(root) !== fs.realpathSync.native(process.getBuiltinModule('os').tmpdir())
    || env.DS_SUPERAGENT_HOME !== join(root, 'home') || env.DS_SUPERAGENT_SHELL_DATA !== join(root, 'shell')
    || env.DSH_HOME !== join(root, 'personal-dsh')) throw new Error('Expected the isolated check-packed desktop profile.')

  const original = globalThis.fetch
  const fixture = globalThis.workbenchRollbackFixture = { mode: 'normal' }
  globalThis.fetch = async (input, options) => {
    const url = typeof input === 'string' ? input : input.url ?? input.href
    if ((options?.method ?? input.method ?? 'GET') !== 'GET' || ![history, tag, download, record].includes(url)) {
      return original(input, options)
    }
    const signal = options?.signal ?? input.signal
    signal?.throwIfAborted()
    const { mode } = fixture
    const { release, body } = mode === 'incompatible' ? incompatible : normal
    if (url === history) return Response.json([release])
    if (url === tag) return Response.json(release)
    if (url === record) return new Response(body)
    async function* packageBytes() {
      let first = true
      for await (const chunk of fs.createReadStream(file, { signal })) {
        if (mode === 'truncated') { yield chunk.subarray(0, Math.floor(chunk.length / 2)); return }
        if (mode === 'wrong' && first) chunk[0] ^= 1
        first = false
        yield chunk
      }
    }
    return Object.defineProperty(new Response(packageBytes()), 'url', { value: download })
  }
  return true
}

export async function rollbackFixture({ file, version, commitSha, format }) {
  const target = distribution(process.platform, process.arch, format === 'AppImage')
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
    || !target || format !== target.format || !isAbsolute(file) || basename(file) !== `${ARTIFACT_PREFIX}-${version}-${target.suffix}`) {
    throw new Error('Expected the matching desktop package on a GitHub-hosted runner.')
  }
  const names = requiredArtifactNames(version)
  const info = await lstat(file)
  if (!info.isFile() || !info.size || !names.includes(basename(file))) throw new Error('Missing desktop fixture package.')
  const hash = createHash('sha256')
  let sizeBytes = 0
  for await (const chunk of createReadStream(file)) { hash.update(chunk); sizeBytes += chunk.length }
  if (sizeBytes !== info.size) throw new Error('Desktop fixture package changed during hashing.')
  const actual = { filename: basename(file), sizeBytes, sha256: hash.digest('hex') }
  const metadata = (filename, body) => ({ filename, sizeBytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') })
  // Other runners build their own packages. Only this platform has a downloadable payload here.
  const files = names.map(name => name === actual.filename ? actual : metadata(name, `metadata only: ${name}`))
  const recordName = `${ARTIFACT_PREFIX}-${version}-${commitSha}-build-record.json`
  const releases = `https://github.com/${REPOSITORY}/releases`
  const url = name => `${releases}/download/v${version}/${name}`
  const asset = ({ filename, sizeBytes, sha256 }) => ({ name: filename, state: 'uploaded', size: sizeBytes,
    digest: `sha256:${sha256}`, browser_download_url: url(filename) })
  const response = dataCompatibility => {
    const body = JSON.stringify(buildRecordFromFiles({ version, commitSha, files: files.map(item => ({ ...item, dataCompatibility })) }))
    const release = { tag_name: `v${version}`, html_url: `${releases}/tag/v${version}`, draft: false,
      prerelease: version.includes('-'), published_at: info.mtime.toISOString(), assets: [...files, metadata(recordName, body)].map(asset) }
    return { release, body }
  }
  const compatibility = await installedDataCompatibility()
  const payload = { file, history: RELEASES_URL, tag: `https://api.github.com/repos/${REPOSITORY}/releases/tags/v${version}`,
    download: url(actual.filename), record: url(recordName), normal: response(compatibility),
    incompatible: response({ ...compatibility, businessSchemas: [99] }) }
  return `(${installFixture})(${JSON.stringify(payload)})`
}
