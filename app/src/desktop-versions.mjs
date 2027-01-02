import { createHash } from 'node:crypto'
import { ARTIFACT_PREFIX, PRODUCT_SLUG, REPOSITORY } from './product.mjs'
import { RELEASES_URL, isNewer } from './updates.mjs'
import { validDataCompatibility } from './desktop-compatibility.mjs'

const releaseRoot = `https://github.com/${REPOSITORY}/releases`
const verificationFailure = () => new Error('Desktop release verification failed.')

function releaseChannel(version) {
  if (typeof version !== 'string' || version.length > 64) return null
  const match = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([a-zA-Z][a-zA-Z0-9-]*)(?:\.[a-zA-Z0-9-]+)*)?$/u.exec(version)
  return match ? match[1] ?? 'stable' : null
}

export function distribution(platform, arch, appImage) {
  if (platform === 'win32' && arch === 'x64') return { format: 'NSIS', suffix: 'win-x64.exe', manual: false }
  if (platform === 'darwin' && ['x64', 'arm64'].includes(arch)) return { format: 'ZIP', suffix: `mac-${arch}.zip`, manual: true }
  if (platform === 'linux' && arch === 'x64') return appImage
    ? { format: 'AppImage', suffix: 'linux-x86_64.AppImage', manual: false }
    : { format: 'deb', suffix: 'linux-amd64.deb', manual: true }
  return null
}

function historicalRelease(release, { current, channel, suffix }) {
  if (release?.draft !== false || !Number.isFinite(Date.parse(release.published_at))
    || !Array.isArray(release.assets) || typeof release.tag_name !== 'string') return null
  if (!release.tag_name.startsWith('v')) return null
  const version = release.tag_name.slice(1)
  if (releaseChannel(version) !== channel || release.prerelease !== version.includes('-')
    || !isNewer(current, version) || release.html_url !== `${releaseRoot}/tag/${release.tag_name}`) return null
  const filename = `${ARTIFACT_PREFIX}-${version}-${suffix}`
  const matches = release.assets.filter(asset => asset?.name === filename)
  const [asset] = matches
  if (matches.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size <= 0
    || asset.browser_download_url !== `${releaseRoot}/download/${release.tag_name}/${filename}`) return null
  return { version, filename }
}

async function readRelease(url, current, signal, fetch) {
  const response = await fetch(url, { signal, redirect: 'error',
    headers: { accept: 'application/vnd.github+json', 'user-agent': `${PRODUCT_SLUG}/${current}` } })
  if (!response.ok) throw new Error('Desktop release history unavailable.')
  return response
}

// Resolve again from the official release on every preflight. The renderer supplies no URL or hash.
export async function readDesktopTarget({ current, platform, arch, appImage, version, fetch = globalThis.fetch }) {
  const channel = releaseChannel(current)
  const target = distribution(platform, arch, appImage)
  if (!channel || !target || releaseChannel(version) !== channel || !isNewer(current, version)) throw new Error('Invalid desktop target.')
  const signal = AbortSignal.timeout(30_000)
  const url = `https://api.github.com/repos/${REPOSITORY}/releases/tags/v${version}`
  const release = await (await readRelease(url, current, signal, fetch)).json()
  const candidate = historicalRelease(release, { current, channel, suffix: target.suffix })
  if (!candidate || release.tag_name !== `v${version}`) throw verificationFailure()
  const installer = release.assets.find(item => item?.name === candidate.filename)
  const records = release.assets.filter(item => typeof item?.name === 'string' && item.name.endsWith('-build-record.json'))
  if (!records.length) return { ...candidate, page: release.html_url, format: target.format, manual: target.manual }
  if (!/^sha256:[a-f0-9]{64}$/u.test(installer.digest)) throw verificationFailure()
  const [asset] = records
  const commit = /-([a-f0-9]{40})-build-record\.json$/u.exec(asset.name)?.[1]
  if (records.length !== 1 || !commit || asset.name !== `${ARTIFACT_PREFIX}-${version}-${commit}-build-record.json`
    || asset.state !== 'uploaded' || asset.browser_download_url !== `${releaseRoot}/download/v${version}/${asset.name}`
    || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 128 * 1024) throw verificationFailure()
  if (!/^sha256:[a-f0-9]{64}$/u.test(asset.digest)) throw verificationFailure()
  const response = await fetch(asset.browser_download_url, { signal })
  if (!response.ok) throw new Error('Desktop build record unavailable.')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length !== asset.size || asset.digest !== `sha256:${createHash('sha256').update(bytes).digest('hex')}`) throw verificationFailure()
  const record = JSON.parse(bytes.toString('utf8'))
  const artifacts = record?.artifacts?.filter(item => item?.filename === candidate.filename)
  const file = artifacts?.[0]
  const expectedPlatform = { win32: 'windows', darwin: 'macos', linux: 'linux' }[platform]
  const expectedForm = { NSIS: 'nsis-installer', ZIP: 'zip', deb: 'deb', AppImage: 'appimage' }[target.format]
  if (record?.schemaVersion !== 1 || record.recordType !== 'desktop-release-candidate-build' || record.status !== 'complete'
    || record.candidate?.commitSha !== commit || record.candidate.version !== version || artifacts?.length !== 1
    || file.commitSha !== commit || file.version !== version || file.sizeBytes !== installer.size
    || file.platform !== expectedPlatform || file.architecture !== arch || file.distributionForm !== expectedForm
    || `sha256:${file.sha256}` !== installer.digest || file.dataCompatibility !== undefined && !validDataCompatibility(file.dataCompatibility)) throw verificationFailure()
  return { ...candidate, ...(validDataCompatibility(file.dataCompatibility) ? { dataCompatibility: file.dataCompatibility } : {}),
    sha256: file.sha256, sizeBytes: file.sizeBytes,
    commit, download: installer.browser_download_url, page: release.html_url, format: target.format, manual: target.manual }
}

export async function listDesktopVersions({ current, platform, arch, appImage, fetch = globalThis.fetch }) {
  const channel = releaseChannel(current)
  const target = distribution(platform, arch, appImage)
  if (!channel || !target) return { current, platform, arch, channel, unsupported: true, versions: [] }
  const versions = new Map()
  const signal = AbortSignal.timeout(30_000)
  for (let page = 1; ; page++) {
    // Use Link only as a continuation flag. A response cannot redirect us to another feed.
    const url = page === 1 ? RELEASES_URL : `${RELEASES_URL}&page=${page}`
    const response = await readRelease(url, current, signal, fetch)
    const releases = await response.json()
    if (!Array.isArray(releases)) throw new Error('Invalid desktop release feed.')
    for (const release of releases) {
      const candidate = historicalRelease(release, { current, channel, suffix: target.suffix })
      if (candidate) versions.set(candidate.version, candidate)
    }
    if (!releases.length || !/\brel="next"/u.test(response.headers.get('link'))) break
  }
  return { current, platform, arch, channel, format: target.format, manual: target.manual,
    versions: [...versions.values()].sort((a, b) => isNewer(a.version, b.version) ? -1 : 1) }
}
