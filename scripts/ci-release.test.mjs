import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { releaseMergeTree } from './release-merge.mjs'
import { artifactName, candidateKind, checkHandoff, collectFiles, releaseFiles, createValidationRecord, verifyValidationRecord, validationJobs,
  checkNpmIntegrity, reusableValidation, checkPublicRelease, checkTreeIdentity } from './ci-release.mjs'

const candidate = { repository: 'owner/repo', prNumber: 12, commitSha: 'a'.repeat(40), treeSha: 'b'.repeat(40),
  version: '1.2.3', prepareRunId: 50, prepareRunAttempt: 1 }

test('release preparation keeps dev deletions after a squash and includes later main fixes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'release-merge-'))
  const cwd = process.cwd()
  t.after(async () => {
    process.chdir(cwd)
    await rm(root, { recursive: true, force: true })
  })
  process.chdir(root)
  const run = (...args) => execFileSync('git', ['-c', 'user.name=Fixture User', '-c', 'user.email=fixture@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
  const commit = async (file, text) => {
    await writeFile(file, text)
    run('add', file)
    run('commit', '-m', file)
    return run('rev-parse', 'HEAD')
  }
  run('init', '--initial-branch=main')
  await commit('product.js', 'export function mount() {}\n')
  run('switch', '-c', 'dev')
  await commit('product.js', 'function oldScene() {}\nexport function mount() {}\n')
  run('switch', '-c', 'release/v1.0.0')
  const head = await commit('version', '1.0.0')
  run('switch', 'main')
  run('merge', '--squash', head)
  run('commit', '-m', 'Release v1.0.0 (#12)')
  const squash = run('rev-parse', 'HEAD')
  await commit('hotfix.js', 'export const fixed = true\n')
  run('switch', 'dev')
  await commit('product.js', 'export function mount() {}\n')

  const pr = { number: 12, merged_at: '2026-12-01', merge_commit_sha: squash, base: { ref: 'main' },
    head: { sha: head, ref: 'release/v1.0.0', repo: { full_name: candidate.repository } } }
  const tree = releaseMergeTree('main', candidate.repository, path => path.endsWith(`/${squash}/pulls`) ? [pr] : [])
  assert.equal(run('rev-parse', `${tree}:product.js`), run('rev-parse', 'HEAD:product.js'))
  assert.equal(run('rev-parse', `${tree}:hotfix.js`), run('rev-parse', 'main:hotfix.js'))
  assert.equal(run('rev-parse', `${tree}:version`), run('rev-parse', 'main:version'))
})

test('only a same-repository main release branch is a formal candidate', () => {
  const pr = head => ({ base: { ref: 'main' }, head: { ref: head, repo: { full_name: 'owner/repo' } } })
  assert.equal(candidateKind(pr('dev'), 'owner/repo'), 'sync')
  assert.equal(candidateKind(pr('release/v1.2.3'), 'owner/repo'), 'candidate')
  assert.throws(() => candidateKind(pr('fix/hot-a'), 'owner/repo'), /formal/u)
  assert.throws(() => candidateKind({ ...pr('dev'), head: { ref: 'dev', repo: { full_name: 'fork/repo' } } }, 'owner/repo'), /repository/u)
})

test('preparation handoff binds the workflow, PR, version, commit and file tree', () => {
  const run = { id: 50, run_attempt: 1, conclusion: 'success', path: '.github/workflows/release-prepare.yml',
    repository: { full_name: 'owner/repo' }, event: 'workflow_dispatch' }
  const pr = { number: 12, state: 'open', base: { ref: 'main' }, head: { ref: 'release/v1.2.3', sha: candidate.commitSha,
    repo: { full_name: 'owner/repo' } } }
  assert.deepEqual(checkHandoff(candidate, run, pr, candidate.treeSha, '1.2.3'), candidate)
  for (const changed of [{ commitSha: 'c'.repeat(40) }, { prepareRunId: 51 }, { repository: 'fork/repo' }]) {
    assert.throws(() => checkHandoff({ ...candidate, ...changed }, run, pr, candidate.treeSha, '1.2.3'))
  }
  assert.throws(() => checkHandoff(candidate, { ...run, conclusion: 'failure' }, pr, candidate.treeSha, '1.2.3'))
  assert.throws(() => checkHandoff(candidate, run, pr, 'c'.repeat(40), '1.2.3'))
})

async function artifacts(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ci-release-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [group, files] of Object.entries(releaseFiles(candidate.version))) {
    await mkdir(join(directory, group))
    for (const filename of files) await writeFile(join(directory, group, filename), `candidate ${filename}`)
  }
  return directory
}

async function producers(directory) {
  const files = await collectFiles(directory, candidate.version)
  return producerOutputs(files)
}

function producerOutputs(files) {
  const needs = Object.fromEntries(validationJobs.map(name => [name, { result: 'success', outputs: {} }]))
  needs.changes.outputs.shards = '[{"id":"win1"},{"id":"win2"}]'
  needs['superagent-tests'].outputs = { win1: 'passed', win2: 'passed' }
  const jobs = { 'win-x64': 'app-package', 'mac-arm64': 'app-package-macos',
    'linux-x64': 'app-package-linux', 'npm-package': 'superagent-check' }
  const artifacts = Object.entries(jobs).map(([group, job], index) => {
    needs[job].outputs[group] = JSON.stringify(files.filter(file => file.group === group))
    return { name: artifactName(group, candidate.commitSha, 2), id: index + 1 }
  })
  return { candidate, runId: 60, runAttempt: 2, needs, artifacts }
}

test('validation hashes every named release file and rejects replaced update metadata', async t => {
  const directory = await artifacts(t)
  const record = createValidationRecord(await producers(directory))
  assert.equal(record.files.length, 8)
  await verifyValidationRecord(record, { candidate, directory, runId: 60 })
  await writeFile(join(directory, 'win-x64', 'latest.yml'), 'replaced update feed')
  await assert.rejects(verifyValidationRecord(record, { candidate, directory, runId: 60 }), /latest.yml/u)
})

test('desktop compatibility declarations cover the whole platform matrix or stay absent', () => {
  const files = Object.entries(releaseFiles(candidate.version)).flatMap(([group, names]) => names.map(filename => ({
    group, filename, sha256: 'c'.repeat(64), sizeBytes: 100,
  })))
  const declaration = { version: 1, runtimeSha256: 'a'.repeat(64), dshVersion: '0.3.0-rc.1',
    sessionVersion: 4, storage: 'jsonl', businessSchemas: [1, 2] }
  const validate = () => createValidationRecord(producerOutputs(files))
  assert.equal(validate().files.length, 8)
  const desktop = files.filter(file => /\.(?:exe|zip|AppImage|deb)$/u.test(file.filename))
  for (const file of desktop) file.dataCompatibility = declaration
  assert.equal(validate().files.filter(file => file.dataCompatibility).length, 4)
  delete desktop[1].dataCompatibility
  assert.throws(validate, /Incomplete desktop data compatibility/u)
  desktop[1].dataCompatibility = { ...declaration, sessionVersion: 5 }
  assert.throws(validate, /differs/u)
})

test('job failure, missing shard receipts or missing platform outputs prevent a validation record', async t => {
  const input = await producers(await artifacts(t))
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.throws(() => createValidationRecord({ ...input, needs: { ...input.needs, app: { result } } }), /app/u)
  }
  delete input.needs['app-package-macos'].outputs['mac-arm64']
  assert.throws(() => createValidationRecord(input), /manifest/u)
  delete input.needs['superagent-tests'].outputs.win2
  assert.throws(() => createValidationRecord(input), /receipt.*win2/u)
})

test('legacy records require exact filenames and hashes for every current publishing asset', async t => {
  const directory = await artifacts(t)
  const record = createValidationRecord(await producers(directory))
  const jobs = ['Release validation scope', 'Leak scan', 'Super-agent CI', 'Desktop app profile', 'Mobile app typecheck',
    'Desktop app package (Windows)', 'Desktop app package (macOS arm64)', 'Desktop app package (Linux x64)']
    .map(name => ({ name, conclusion: 'success' }))
  const legacy = { validated: true, commitSha: candidate.commitSha, runId: 60, jobs,
    artifacts: { sha256: record.files.map(file => `${file.sha256}  ./${file.filename}`).join('\n') } }
  assert.equal((await verifyValidationRecord(legacy, { candidate, directory, runId: 60 })).files.length, 8)
  await assert.rejects(verifyValidationRecord({ ...legacy, artifacts: { sha256: legacy.artifacts.sha256.replace('latest.yml', 'fake.yml') } },
    { candidate, directory, runId: 60 }), /latest.yml/u)
})

test('successful recovery requires an exact candidate and complete unexpired artifact set', () => {
  const run = { id: 60, conclusion: 'success', run_attempt: 2 }
  const record = { ...candidate, schemaVersion: 2, validated: true, runId: 60, runAttempt: 2,
    files: Object.entries(releaseFiles(candidate.version)).flatMap(([group, files]) => files.map(filename => ({ group, filename, sha256: 'f'.repeat(64), sizeBytes: 1 }))),
    jobs: validationJobs.map(name => ({ name, conclusion: 'success' })) }
  const list = [...Object.keys(releaseFiles(candidate.version)), 'test-evidence'].map(group =>
    ({ name: `DS-SuperAgent-${group}-${candidate.commitSha}-attempt-2`, expired: false }))
  assert.equal(reusableValidation(record, candidate, run, list), true)
  assert.equal(reusableValidation(record, candidate, { ...run, conclusion: 'failure' }, list), false)
  assert.equal(reusableValidation(record, candidate, run, list.slice(1)), false)
  assert.equal(reusableValidation(record, candidate, run, list.map(item => ({ ...item, expired: true }))), false)
})

test('npm recovery requires matching registry content integrity', () => {
  const contents = Buffer.from('tested npm archive')
  const integrity = `sha512-${createHash('sha512').update(contents).digest('base64')}`
  checkNpmIntegrity(contents, integrity)
  assert.throws(() => checkNpmIntegrity(Buffer.from('different archive'), integrity), /integrity/u)
})

test('promotion checks the merge tree and Docker requires a public release for the same target', () => {
  checkTreeIdentity(candidate.treeSha, candidate.treeSha)
  assert.throws(() => checkTreeIdentity(candidate.treeSha, 'c'.repeat(40)), /tree/u)
  const handoff = { repository: candidate.repository, version: '1.2.3', tag: 'v1.2.3', targetCommit: 'd'.repeat(40), releaseId: 70 }
  const release = { id: 70, draft: false, prerelease: false, tag_name: 'v1.2.3' }
  checkPublicRelease(handoff, release, 'd'.repeat(40), candidate.repository)
  assert.throws(() => checkPublicRelease(handoff, { ...release, draft: true }, 'd'.repeat(40), candidate.repository))
  assert.throws(() => checkPublicRelease(handoff, release, 'e'.repeat(40), candidate.repository))
})
