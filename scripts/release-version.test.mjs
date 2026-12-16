import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  INITIAL_VERSION, SCALE, bumpVersion, classifyScale, nextVersion, parseVersion,
  resolveCurrentVersion,
} from './release-version.mjs'

test('semantic versions bump without carrying prerelease text', () => {
  assert.deepEqual(parseVersion('1.0.0'), { major: 1, minor: 0, patch: 0 })
  assert.equal(bumpVersion('1.0.0', 'patch'), '1.0.1')
  assert.equal(bumpVersion('1.0.9', 'minor'), '1.1.0')
  assert.equal(bumpVersion('1.9.9', 'major'), '2.0.0')
  assert.throws(() => bumpVersion('1.0', 'patch'), /Invalid semantic version/u)
})

test('the version being bumped follows the higher package or published version', () => {
  assert.equal(resolveCurrentVersion('v1.2.3', '1.0.0'), '1.2.3')
  assert.equal(resolveCurrentVersion('v1.3.6', '1.4.0'), '1.4.0')
  assert.equal(resolveCurrentVersion('v1.9.12', '1.10.0'), '1.10.0')
  assert.equal(resolveCurrentVersion('v1.10.10', '1.10.9'), '1.10.10')
  assert.equal(resolveCurrentVersion(undefined, '1.0.0'), '1.0.0')
})

test('preparation counts changes since a merged manual bump even if dev retained the old package version', t => {
  const root = mkdtempSync(join(tmpdir(), 'release-baseline-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture User', '-c', 'user.email=fixture@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'pipe' })
  const decide = bump => JSON.parse(execFileSync(process.execPath, ['scripts/release-version.mjs',
    '--from', 'v1.3.6', '--bump', bump], { cwd: root, encoding: 'utf8' }))
  mkdirSync(join(root, 'scripts'))
  copyFileSync(new URL('./release-version.mjs', import.meta.url), join(root, 'scripts/release-version.mjs'))
  mkdirSync(join(root, 'superagent'))
  const manifest = join(root, 'superagent/package.json')
  git('init', '--initial-branch=main')
  writeFileSync(manifest, '{"version":"1.3.6"}\n')
  git('add', 'superagent')
  git('commit', '-m', 'Published version')
  git('tag', 'v1.3.6')
  writeFileSync(manifest, '{"version":"1.4.0"}\n')
  git('commit', '-am', 'feat!: included in the manual minor release')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  assert.equal(decide('auto').release, false)
  writeFileSync(manifest, '{"version":"1.3.6"}\n')
  git('commit', '-am', 'Small fix on the merged checkout')
  assert.equal(decide('auto').version, '1.4.1')
  assert.equal(decide('patch').version, '1.4.1')
  assert.equal(decide('minor').version, '1.5.0')
  git('commit', '--allow-empty', '-m', 'feat: next feature')
  assert.equal(decide('auto').version, '1.5.0')
})

test('the first release starts at 1.0.0', () => {
  assert.deepEqual(nextVersion({ current: '1.0.0', hasTag: false, commits: 12 }), {
    release: true, version: INITIAL_VERSION, bump: 'initial', files: 0, lines: 0,
  })
})

test('an unchanged tree does not release', () => {
  assert.deepEqual(nextVersion({ current: '1.2.3', hasTag: true, commits: 0 }), {
    release: false, version: '1.2.3', bump: 'none', files: 0, lines: 0,
  })
})

test('automatic bumps follow breaking, feature and changed-size scope', () => {
  assert.equal(classifyScale({ breaking: true }), 'major')
  assert.equal(classifyScale({ files: SCALE.majorFiles }), 'major')
  assert.equal(classifyScale({ lines: SCALE.majorLines }), 'major')
  assert.equal(classifyScale({ feature: true }), 'minor')
  assert.equal(classifyScale({ files: SCALE.minorFiles }), 'minor')
  assert.equal(classifyScale({ lines: SCALE.minorLines }), 'minor')
  assert.equal(classifyScale({ files: SCALE.minorFiles - 1, lines: SCALE.minorLines - 1 }), 'patch')
  assert.deepEqual(nextVersion({ current: '1.0.0', hasTag: true, commits: 2, files: SCALE.minorFiles }), {
    release: true, version: '1.1.0', bump: 'minor', files: SCALE.minorFiles, lines: 0,
  })
})

test('the manual bump overrides the automatic scope', () => {
  assert.equal(nextVersion({ current: '1.0.0', hasTag: true, commits: 1, bump: 'major' }).version, '2.0.0')
  assert.equal(nextVersion({ current: '1.0.0', hasTag: true, commits: 1, bump: 'patch', files: SCALE.majorFiles }).version, '1.0.1')
})
