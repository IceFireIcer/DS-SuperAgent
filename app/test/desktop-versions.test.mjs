import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { listDesktopVersions, readDesktopTarget } from '../src/desktop-versions.mjs'

const releases = 'https://github.com/IceFireIcer/DS-SuperAgent/releases'
const source = 'https://api.github.com/repos/IceFireIcer/DS-SuperAgent/releases?per_page=20'
const windows = { current: '1.10.0', platform: 'win32', arch: 'x64' }
const response = (items, more) => Response.json(items, more ? { headers: { link: '<https://example.invalid>; rel="next"' } } : {})

function release(version, file = 'win-x64.exe') {
  const name = `DS-SuperAgent-${version}-${file}`
  return { tag_name: `v${version}`, html_url: `${releases}/tag/v${version}`, draft: false, prerelease: version.includes('-'),
    published_at: '2026-12-01T10:00:00Z', assets: [{ id: 42, name, size: 500, state: 'uploaded',
      browser_download_url: `${releases}/download/v${version}/${name}` }] }
}

test('desktop history follows only the product feed and compares releases across pages', async () => {
  const requested = []
  const fetch = async (url, options) => {
    requested.push(url)
    assert.equal(options.redirect, 'error')
    if (requested.length === 1) return response([
      release('1.10.1'), release('1.10.0'), release('1.10.0-rc.1'), release('1.8.0'),
      { ...release('1.7.0'), draft: true }, { ...release('1.6.0'), assets: [] },
      { ...release('1.5.0'), prerelease: true }, release('1.4.0', 'win-arm64.exe'),
    ], true)
    return response([release('1.8.0'), release('1.9.0'), release('1.2.0')])
  }
  const history = await listDesktopVersions({ ...windows, fetch })
  assert.deepEqual(requested, [source, source + '&page=2'])
  assert.equal(history.current, '1.10.0')
  assert.equal(history.channel, 'stable')
  assert.equal(history.format, 'NSIS')
  assert.equal(history.manual, false)
  assert.deepEqual(history.versions.map(item => item.version), ['1.9.0', '1.8.0', '1.2.0'])
  assert.equal(history.versions[0].filename, 'DS-SuperAgent-1.9.0-win-x64.exe')
})

test('manual packages and AppImages must match the local architecture and install format', async () => {
  for (const [platform, arch, appImage, suffix, format, manual] of [
    ['darwin', 'arm64', false, 'mac-arm64.zip', 'ZIP', true],
    ['darwin', 'x64', false, 'mac-x64.zip', 'ZIP', true],
    ['linux', 'x64', false, 'linux-amd64.deb', 'deb', true],
    ['linux', 'x64', true, 'linux-x86_64.AppImage', 'AppImage', false],
  ]) {
    const history = await listDesktopVersions({ current: '1.8.1', platform, arch, appImage,
      fetch: async () => response([release('1.8.0', suffix), release('1.7.0')]) })
    assert.equal(history.format, format)
    assert.equal(history.manual, manual)
    assert.deepEqual(history.versions, [{ version: '1.8.0', filename: `DS-SuperAgent-1.8.0-${suffix}` }])
  }
  const unknown = await listDesktopVersions({ ...windows, arch: 'ia32', fetch: assert.fail })
  assert.equal(unknown.unsupported, true)
})

test('prerelease history stays on the current channel and rejects substituted assets and pages', async () => {
  const swapped = release('1.10.0-rc.4')
  swapped.assets[0].browser_download_url = 'https://example.invalid/DS-SuperAgent-1.10.0-rc.4-win-x64.exe'
  const result = await listDesktopVersions({ ...windows, current: '1.10.0-rc.10', fetch: async () => response([
    release('1.10.0-rc.2'), release('1.10.0-rc.11'), release('1.10.0-beta.1'), release('1.9.0'),
    swapped, { ...release('1.10.0-rc.3'), html_url: 'https://example.invalid/' }, release('1.10.0-rc.9'),
  ]) })
  assert.equal(result.channel, 'rc')
  assert.deepEqual(result.versions.map(item => item.version), ['1.10.0-rc.9', '1.10.0-rc.2'])
})

test('a failed continuation can be retried without showing a partial or stale candidate', async () => {
  const pages = [response([release('1.9.0')], true), new Response(null, { status: 503 }), response([release(windows.current)])]
  const fetch = async () => pages.shift()
  await assert.rejects(listDesktopVersions({ ...windows, fetch }), /unavailable/u)
  assert.deepEqual((await listDesktopVersions({ ...windows, fetch })).versions, [])
})

test('a rollback reads only the declaration bound to the selected GitHub asset and commit', async () => {
  const version = '1.9.0'
  const tag = release(version)
  const commitSha = 'a'.repeat(40)
  const sha256 = 'b'.repeat(64)
  const contract = { version: 1, dshVersion: '0.3.0-rc.1', runtimeSha256: 'c'.repeat(64), sessionVersion: 4,
    businessSchemas: [1, 2], storage: 'jsonl' }
  const [installer] = tag.assets
  installer.digest = 'sha256:' + sha256
  const record = { schemaVersion: 1, status: 'complete', recordType: 'desktop-release-candidate-build', candidate: { version, commitSha },
    artifacts: [{ filename: installer.name, sizeBytes: installer.size, version, commitSha, sha256, dataCompatibility: contract,
      platform: 'windows', architecture: 'x64', distributionForm: 'nsis-installer' }] }
  const name = `DS-SuperAgent-${version}-${commitSha}-build-record.json`
  const body = JSON.stringify(record)
  const declaration = { name, state: 'uploaded', browser_download_url: `${releases}/download/v${version}/${name}`,
    size: Buffer.byteLength(body), digest: 'sha256:' + createHash('sha256').update(body).digest('hex') }
  tag.assets.push(declaration)
  let content = body
  const fetch = async url => {
    if (url === declaration.browser_download_url) return new Response(content)
    assert.equal(url, source.replace('?per_page=20', '/tags/v1.9.0'))
    return Response.json(tag)
  }
  const target = () => readDesktopTarget({ ...windows, version, fetch })
  assert.deepEqual((await target()).dataCompatibility, contract)
  content = body.replace('0.3.0', '0.4.0')
  await assert.rejects(target(), /verification/u)
  content = body.replace('"architecture":"x64"', '"architecture":"x86"')
  declaration.digest = 'sha256:' + createHash('sha256').update(content).digest('hex')
  await assert.rejects(target(), /verification/u)
  content = body
  declaration.digest = 'sha256:' + createHash('sha256').update(body).digest('hex')
  installer.digest = 'sha256:' + 'd'.repeat(64)
  await assert.rejects(target(), /verification/u)
  tag.assets.pop()
  assert.equal((await target()).dataCompatibility, undefined)
  await assert.rejects(readDesktopTarget({ ...windows, version: '../1.9.0', fetch: assert.fail }), /target/u)
})
