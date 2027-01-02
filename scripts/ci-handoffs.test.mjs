import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { artifactName, checkReleaseAssets, releaseFiles, selectArtifactGroups, validationJobs } from './ci-release.mjs'
import { findValidation, legacyPreparation, resolveCandidateHandoff } from './ci-validation.mjs'
import { publishNpmPackage, resolvePromotion, stageCandidate } from './ci-promotion.mjs'
import { resolveDockerRelease } from './ci-docker.mjs'

const repository = 'owner/repo'
const candidate = { repository, prNumber: 12, commitSha: 'a'.repeat(40), treeSha: 'b'.repeat(40),
  version: '1.2.3', prepareRunId: 50, prepareRunAttempt: 1 }
const pr = { number: 12, base: { ref: 'main' }, head: { ref: 'release/v1.2.3', sha: candidate.commitSha, repo: { full_name: repository } },
  merged: true, merged_at: '2026-12-15T01:00:00Z', merge_commit_sha: 'c'.repeat(40) }
const prepareRun = { id: 50, run_attempt: 1, conclusion: 'success', path: '.github/workflows/release-prepare.yml',
  repository: { full_name: repository }, event: 'workflow_dispatch' }
const validationRun = { id: 60, run_attempt: 2, conclusion: 'success', path: '.github/workflows/release-validation.yml',
  repository: { full_name: repository }, event: 'workflow_run' }

function manifest() {
  return { ...candidate, schemaVersion: 2, validated: true, runId: 60, runAttempt: 2,
    jobs: validationJobs.map(name => ({ name, conclusion: 'success' })),
    files: Object.entries(releaseFiles(candidate.version)).flatMap(([group, filenames]) => filenames.map(filename =>
      ({ group, filename, sha256: 'd'.repeat(64), sizeBytes: 100 }))) }
}

function validationArtifacts() {
  return [...Object.keys(releaseFiles(candidate.version)), 'test-evidence'].map((group, index) =>
    ({ id: index + 1, name: artifactName(group, candidate.commitSha, 2), expired: false }))
}

function candidateMocks(overrides = {}) {
  return { repository, event: { workflow_run: { id: 50 } },
    get: path => {
      if (path.endsWith('/actions/runs/50')) return prepareRun
      if (path.endsWith('/pulls/12')) return pr
      if (path.includes('/git/commits/')) return { tree: { sha: candidate.treeSha } }
      if (path.includes('/contents/')) return { content: Buffer.from(JSON.stringify({ version: candidate.version })).toString('base64') }
      throw new Error(`Unexpected API route ${path}`)
    },
    list: () => [{ name: 'release-candidate-handoff-attempt-1', expired: false }],
    read: async () => candidate, download: async () => {}, status: () => {}, find: async () => undefined,
    ...overrides }
}

test('automatic and manual candidate entries resolve the same fixed handoff and reuse a successful matrix', async () => {
  let validated
  let matrices = 0
  const statuses = []
  const options = candidateMocks({ find: async () => validated, status: (...args) => statuses.push(args) })
  for (const event of [{ workflow_run: { id: 50 } }, {}]) {
    const resolved = await resolveCandidateHandoff({ ...options, event, prepareRunId: '50' })
    if (resolved.run) { matrices++; validated = { run: validationRun } }
    else assert.equal(resolved.validation_run, 60)
    assert.deepEqual(JSON.parse(resolved.candidate), candidate)
  }
  assert.equal(matrices, 1)
  assert.deepEqual(statuses.map(args => args[2]), ['pending', 'success'])
})

test('ordinary PR and sync completion only identify eligibility', async () => {
  const syncPr = { ...pr, head: { ...pr.head, ref: 'dev' } }
  const direct = await resolveCandidateHandoff(candidateMocks({ event: { pull_request: { number: 12 } }, get: () => syncPr }))
  assert.equal(direct.kind, 'sync')
  assert.equal(direct.run, false)
  const sync = await resolveCandidateHandoff(candidateMocks({
    get: () => ({ ...prepareRun, path: '.github/workflows/sync-dev-main.yml' }), list: () => [syncPr],
  }))
  assert.equal(sync.kind, 'sync')
  assert.equal(sync.run, false)
})

test('a release PR starts validation even when the default branch never received the completion event', async () => {
  const event = { pull_request: { ...pr, body: `Release candidate\n<!-- release-prepare-run: 50 -->` } }
  let preparing = true
  const options = candidateMocks({ event,
    get: path => path.endsWith('/actions/runs/50') && preparing
      ? { ...prepareRun, status: 'in_progress', conclusion: null } : candidateMocks().get(path),
    wait: async () => { preparing = false },
  })
  const formal = await resolveCandidateHandoff(options)
  assert.equal(formal.run, true)
  assert.deepEqual(JSON.parse(formal.candidate), candidate)
  const duplicate = await resolveCandidateHandoff({ ...options, prepareRunId: '50', find: async () => ({ run: validationRun }) })
  assert.equal(duplicate.run, false)
  assert.equal(duplicate.reused, true)
  assert.equal(duplicate.validation_run, 60)
})

test('a queued automatic trigger cannot restart a cancelled or failed matrix in either order', async () => {
  const prEvent = { pull_request: pr }
  const completion = { workflow_run: { id: 50 } }
  for (const [first, queued] of [[completion, prEvent], [prEvent, completion]]) {
    const statuses = []
    const options = candidateMocks({ prepareRunId: '50', runId: '60', event: first,
      list: path => path.endsWith('/statuses') ? statuses : candidateMocks().list(path),
      status: (repo, sha, state, description, id) => {
        assert.equal(sha, candidate.commitSha)
        statuses.unshift({ context: 'Release validation record', state, description, target_url: `https://github.com/${repo}/actions/runs/${id}` })
      },
    })
    assert.equal((await resolveCandidateHandoff(options)).run, true)
    const duplicate = { ...options, event: queued, runId: '61' }
    await assert.rejects(resolveCandidateHandoff(duplicate), /runs\/60.*prepare_run_id=50/u)
    statuses.unshift({ ...statuses[0], state: 'failure', description: 'Candidate validation failed or was cancelled' })
    await assert.rejects(resolveCandidateHandoff(duplicate), /runs\/60/u)
    assert.equal(statuses.length, 2)
    assert.equal((await resolveCandidateHandoff(options)).run, true)
    assert.equal((await resolveCandidateHandoff({ ...duplicate, event: {} })).run, true)
  }
})

test('a PR from an older preparation can recover its exact handoff and cannot silently skip', async () => {
  const event = { pull_request: { ...pr, created_at: '2026-12-16T00:51:43Z' } }
  const preparation = { ...prepareRun, run_started_at: '2026-12-16T00:50:46Z', updated_at: '2026-12-16T00:51:49Z' }
  const options = candidateMocks({ event, list: (path, field) => field === 'workflow_runs'
    ? [{ ...preparation, id: 49, updated_at: '2026-12-16T00:51:42Z' }, preparation] : candidateMocks().list(path, field) })
  assert.equal((await resolveCandidateHandoff(options)).run, true)
  await assert.rejects(resolveCandidateHandoff({ ...options, list: () => [] }), /preparation run/u)
  await assert.rejects(resolveCandidateHandoff({ ...options, list: () => [preparation, { ...preparation, id: 51 }] }), /unique/u)
  await assert.rejects(resolveCandidateHandoff({ ...options, prepareRunId: 50, list: () => [] }), /handoff/u)
  await assert.rejects(resolveCandidateHandoff({ ...options, event: { pull_request: { ...pr, number: 13 } }, prepareRunId: 50 }), /PR/u)
  await assert.rejects(resolveCandidateHandoff({ ...options, event: { pull_request: { ...pr,
    head: { ...pr.head, sha: 'e'.repeat(40) } } }, prepareRunId: 50 }), /head/u)
})

test('manual recovery can locate a fixed candidate from preparation output predating handoff files', () => {
  const log = `step  https://github.com/${repository}/pull/\nstep  CANDIDATE_SHA: ${candidate.commitSha}\nstep  https://github.com/${repository}/pull/12\n`
  const identity = legacyPreparation(repository, prepareRun, log)
  assert.equal(identity.commitSha, candidate.commitSha)
  assert.equal(identity.prNumber, 12)
  assert.throws(() => legacyPreparation(repository, prepareRun, ''), /no recoverable/u)
})

test('changed PR heads, expired handoffs and failed preparation cannot start a matrix', async () => {
  await assert.rejects(resolveCandidateHandoff(candidateMocks({ get: path => path.includes('/pulls/')
    ? { ...pr, head: { ...pr.head, sha: 'e'.repeat(40) } } : candidateMocks().get(path) })), /head/u)
  await assert.rejects(resolveCandidateHandoff(candidateMocks({ list: () => [{ name: 'release-candidate-handoff-attempt-1', expired: true }] })), /expired/u)
  await assert.rejects(resolveCandidateHandoff(candidateMocks({ get: () => ({ ...prepareRun, conclusion: 'failure' }) })), /Invalid/u)
  assert.equal((await resolveCandidateHandoff(candidateMocks({ list: () => [] }))).kind, 'empty')
})

test('validation lookup rejects failed runs, missing assets and expired evidence so recovery can retry', async () => {
  const options = {
    get: () => validationRun, download: async () => {}, read: async () => manifest(),
    list: (path, field) => field === 'artifacts' ? validationArtifacts()
      : [{ context: 'Release validation record', state: 'success', target_url: `https://github.com/${repository}/actions/runs/60` }],
  }
  assert.equal((await findValidation(repository, candidate, options)).run.id, 60)
  const prRun = { ...validationRun, path: '.github/workflows/release-pr.yml', event: 'pull_request', head_sha: candidate.commitSha }
  assert.equal((await findValidation(repository, candidate, { ...options, get: () => prRun })).run.id, 60)
  assert.equal(await findValidation(repository, candidate, { ...options, get: () => ({ ...prRun, head_sha: 'e'.repeat(40) }) }), undefined)
  assert.equal(await findValidation(repository, candidate, { ...options, get: () => ({ ...validationRun, conclusion: 'failure' }) }), undefined)
  for (const assets of [validationArtifacts().slice(1), validationArtifacts().map(item => ({ ...item, expired: true }))]) {
    assert.equal(await findValidation(repository, candidate, { ...options, list: (path, field) => field === 'artifacts' ? assets : options.list(path, field) }), undefined)
  }
  assert.equal(await findValidation(repository, candidate, { ...options, read: async () => { throw new SyntaxError('Invalid JSON') } }), undefined)
})

test('failed-jobs-only reruns keep earlier successful packages and replace only the recovered group', () => {
  const first = ['win-x64', 'mac-arm64', 'linux-x64', 'npm-package'].map((group, index) =>
    ({ id: index + 1, name: artifactName(group, candidate.commitSha, 1), expired: false }))
  const second = { id: 9, name: artifactName('linux-x64', candidate.commitSha, 2), expired: false }
  const groups = selectArtifactGroups(candidate, [...first, second], 2)
  assert.equal(groups['win-x64'].runAttempt, 1)
  assert.equal(groups['mac-arm64'].runAttempt, 1)
  assert.equal(groups['linux-x64'].runAttempt, 2)
  assert.throws(() => selectArtifactGroups(candidate, [second], 2), /Missing/u)
})

test('scheduled promotion ignores ordinary sync and already published historical candidates', async () => {
  const common = { repository, scheduled: true, get: () => { throw new Error('No heavy candidate resolution expected') } }
  assert.equal(await resolvePromotion({ ...common, list: path => path.endsWith('/releases') ? [] : [{ ...pr, head: { ...pr.head, ref: 'dev' } }] }), undefined)
  assert.equal(await resolvePromotion({ ...common, list: path => path.endsWith('/releases')
    ? [{ tag_name: 'v1.2.3', draft: false, prerelease: false }] : [pr] }), undefined)
})

test('promotion requires a matching merged tree and complete reusable evidence', async () => {
  const options = { repository, prNumber: 12, list: () => [], ancestor: () => true,
    get: path => path.includes('/pulls/') ? pr : candidateMocks().get(path),
    find: async () => ({ run: validationRun, record: manifest(), artifacts: validationArtifacts(), candidate }) }
  assert.equal((await resolvePromotion(options)).validationRunId, 60)
  const release = { ...pr, body: 'Reviewed PR text' }
  for (const scheduled of [false, true]) {
    const resolved = await resolvePromotion({ ...options, scheduled,
      list: path => path.endsWith('/releases') ? [{ tag_name: 'v1.2.2' }] : [release],
      get: path => path.includes('/pulls/') ? release : options.get(path) })
    assert.equal(resolved.prBody, release.body)
    assert.equal(resolved.previousTag, 'v1.2.2')
  }
  await assert.rejects(resolvePromotion({ ...options, get: path => path.endsWith(pr.merge_commit_sha)
    ? { tree: { sha: 'f'.repeat(40) } } : options.get(path) }), /tree/u)
  await assert.rejects(resolvePromotion({ ...options, find: async () => undefined }), /No complete/u)
  await assert.rejects(resolvePromotion({ ...options, find: async () => ({ run: validationRun, record: manifest(), artifacts: [] }) }), /artifact/u)
})

test('npm recovery compares contents and handles an interrupted publish without repeating it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ci-npm-publish-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = join(directory, 'package.tgz')
  const contents = Buffer.from('tested tarball')
  await writeFile(filename, contents)
  const published = { dist: { integrity: `sha512-${createHash('sha512').update(contents).digest('base64')}` } }
  const options = { version: '1.2.3', filename, publish: () => { throw new Error('Unexpected publish') } }
  await publishNpmPackage({ ...options, lookup: async () => published })
  await assert.rejects(publishNpmPackage({ ...options, lookup: async () => ({ dist: { integrity: 'sha512-different' } }) }), /integrity/u)
  let visible = false
  await publishNpmPackage({ ...options, lookup: async () => visible ? published : undefined,
    publish: () => { visible = true; throw new Error('Connection interrupted after upload') } })
})

test('promotion downloads each group once, stages every tested file and verifies uploaded metadata', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ci-public-assets-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const record = manifest()
  const declaration = { version: 1, runtimeSha256: 'b'.repeat(64), dshVersion: '0.3.0-rc.1', storage: 'jsonl',
    sessionVersion: 4, businessSchemas: [1, 2] }
  record.files.find(item => item.filename.endsWith('.exe')).dataCompatibility = declaration
  const downloads = []
  const files = await stageCandidate({ candidate, validationRunId: 60, record }, directory, async (repo, run, name, folder) => {
    assert.equal(repo, repository)
    assert.equal(run, 60)
    downloads.push(name)
    await mkdir(folder, { recursive: true })
    for (const file of record.files.filter(item => artifactName(item.group, candidate.commitSha, 2) === name)) {
      file.sha256 = createHash('sha256').update(file.filename).digest('hex')
      file.sizeBytes = file.filename.length
      await writeFile(join(folder, file.filename), file.filename)
    }
  })
  assert.equal(downloads.length, 4)
  assert.equal(new Set(downloads).size, 4)
  assert.equal(files.length, 10)
  const build = files.find(item => item.filename.endsWith('-build-record.json'))
  const { artifacts } = JSON.parse(await readFile(join(directory, 'release-assets', build.filename), 'utf8'))
  assert.deepEqual(artifacts.find(item => item.filename.endsWith('.exe')).dataCompatibility, declaration)
  assert.equal(artifacts.find(item => item.filename.endsWith('.deb')).dataCompatibility, undefined)
  const release = { assets: files.map(file => ({ name: file.filename, size: file.sizeBytes, digest: `sha256:${file.sha256}` })) }
  checkReleaseAssets(release, files)
  release.assets.find(asset => asset.name === 'latest.yml').digest = 'sha256:replaced'
  assert.throws(() => checkReleaseAssets(release, files), /latest.yml/u)
  assert.throws(() => checkReleaseAssets({ assets: [] }, files), /asset/u)
})

test('Docker receives only public release handoffs and permits independent manual recovery', async () => {
  const release = { id: 70, tag_name: 'v1.2.3', draft: false, prerelease: false,
    assets: [{ name: 'latest.yml', size: 1, digest: `sha256:${'d'.repeat(64)}` }] }
  const handoff = { repository, version: '1.2.3', tag: 'v1.2.3', targetCommit: pr.merge_commit_sha, treeSha: candidate.treeSha,
    releaseId: 70, publishRunId: 80, publishRunAttempt: 1,
    assets: [{ filename: 'latest.yml', sizeBytes: 1, sha256: 'd'.repeat(64) }] }
  const options = { repository, event: { workflow_run: { id: 80 } },
    get: path => {
      if (path.includes('/actions/runs/')) return { ...prepareRun, id: 80, path: '.github/workflows/release.yml' }
      if (path.includes('/releases/')) return release
      return { sha: pr.merge_commit_sha, commit: { tree: { sha: candidate.treeSha } } }
    },
    list: () => [{ name: 'public-release-handoff-attempt-1', expired: false }],
    download: async () => {}, read: async () => handoff }
  assert.equal((await resolveDockerRelease(options)).commit, pr.merge_commit_sha)
  assert.equal(await resolveDockerRelease({ ...options, list: () => [] }), undefined)
  assert.equal((await resolveDockerRelease({ ...options, event: {}, tag: 'v1.2.3' })).tag, 'v1.2.3')
  await assert.rejects(resolveDockerRelease({ ...options, read: async () => ({ ...handoff, publishRunId: 81 }) }), /identity/u)
  await assert.rejects(resolveDockerRelease({ ...options, get: path => path.includes('/releases/')
    ? { ...release, draft: true } : options.get(path) }), /identity/u)
  await assert.rejects(resolveDockerRelease({ ...options, get: path => path.includes('/releases/')
    ? { ...release, assets: [{ ...release.assets[0], digest: 'replaced' }] } : options.get(path) }), /changed/u)
})
