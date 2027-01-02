import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout } from 'node:timers/promises'
import { api, downloadArtifact, git, isAncestor, output, pages } from './ci-github.mjs'
import { artifactName, candidateKind, checkArtifactList, checkNpmIntegrity, checkReleaseAssets, checkTreeIdentity, hashFile,
  releaseFiles, verifyValidationRecord } from './ci-release.mjs'
import { findValidation } from './ci-validation.mjs'
import { buildRecordFromFiles } from './desktop-build-record.mjs'
import { newerVersion } from './release-version.mjs'
import { latestStable, promotionNotes } from './release-notes.mjs'

export { newerVersion }

const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const save = async (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
const gh = args => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

async function candidateFromPr(repository, pr, get, ancestor) {
  if (!pr.merged || !pr.merged_at || candidateKind(pr, repository) !== 'candidate') throw new Error('Promotion requires a merged formal release candidate')
  const commitSha = pr.head.sha
  const targetCommit = pr.merge_commit_sha
  if (!ancestor(targetCommit, 'origin/main')) throw new Error('Candidate merge is outside main history')
  const candidateCommit = get(`repos/${repository}/git/commits/${commitSha}`)
  const target = get(`repos/${repository}/git/commits/${targetCommit}`)
  checkTreeIdentity(candidateCommit.tree.sha, target.tree.sha)
  const content = get(`repos/${repository}/contents/app/package.json?ref=${commitSha}`)
  const version = JSON.parse(Buffer.from(content.content, 'base64').toString('utf8')).version
  const core = get(`repos/${repository}/contents/superagent/package.json?ref=${commitSha}`)
  if (pr.head.ref !== `release/v${version}`) throw new Error('Candidate branch and package version differ')
  if (JSON.parse(Buffer.from(core.content, 'base64').toString('utf8')).version !== version) throw new Error('Release package versions differ')
  return { repository, prNumber: pr.number, commitSha, treeSha: target.tree.sha, version, targetCommit }
}

export async function resolvePromotion({ repository, scheduled, prNumber, get = api, list = pages,
  ancestor = isAncestor, find = findValidation }) {
  // Listing public releases also handles a repository that has never published.
  const releases = list(`repos/${repository}/releases`)
  const latest = latestStable(releases)
  let prs
  if (scheduled) {
    prs = list(`repos/${repository}/pulls?state=closed&base=main&sort=updated&direction=desc`)
      .filter(pr => pr.merged_at && /^release\/v\d+\.\d+\.\d+$/u.test(pr.head.ref) &&
        (!latest || newerVersion(pr.head.ref.slice('release/'.length), latest.tag_name)))
      .sort((a, b) => b.merged_at.localeCompare(a.merged_at))
  } else {
    const number = Number(prNumber)
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Enter a merged formal release PR number')
    prs = [get(`repos/${repository}/pulls/${number}`)]
  }
  for (let pr of prs) {
    // The list endpoint omits the merged boolean.
    if (scheduled) pr = get(`repos/${repository}/pulls/${pr.number}`)
    const candidate = await candidateFromPr(repository, pr, get, ancestor)
    if (scheduled && latest && !newerVersion(candidate.version, latest.tag_name)) continue
    const published = releases.find(release => release.tag_name === `v${candidate.version}` && !release.draft)
    if (scheduled && published) continue
    const validation = await find(repository, candidate)
    if (!validation) throw new Error(`No complete successful validation exists for ${candidate.commitSha}. Recover candidate validation with its preparation run ID.`)
    checkArtifactList(validation.record, candidate, validation.artifacts)
    const tag = `v${candidate.version}`
    return { candidate: validation.candidate ?? candidate, targetCommit: candidate.targetCommit,
      validationRunId: validation.run.id, record: validation.record, tag, previousTag: latest?.tag_name,
      releaseId: releases.find(release => release.tag_name === tag)?.id, prBody: pr.body }
  }
  return undefined
}

async function resolve() {
  const selection = await resolvePromotion({ repository: process.env.GITHUB_REPOSITORY,
    scheduled: process.env.GITHUB_EVENT_NAME === 'schedule', prNumber: process.env.PR_NUMBER })
  if (selection) {
    await save('release-selection.json', selection)
    output({ release: true, version: selection.candidate.version, tag: selection.tag, commit: selection.candidate.commitSha })
  } else {
    output({ release: false })
    console.log('No merged formal candidate is ready for scheduled publication.')
  }
}

export async function stageCandidate(selection, directory, download = downloadArtifact) {
  const { candidate, record, validationRunId } = selection
  const bundle = join(directory, 'release-bundle')
  const assets = join(directory, 'release-assets')
  for (const group of Object.keys(releaseFiles(candidate.version))) {
    const name = record.artifactGroups?.[group]?.name ?? artifactName(group, candidate.commitSha, record.runAttempt)
    await download(candidate.repository, validationRunId, name, join(bundle, group))
  }
  const { files } = await verifyValidationRecord(record, { candidate, directory: bundle, runId: validationRunId })
  await mkdir(assets, { recursive: true })
  for (const file of files) await rename(join(bundle, file.group, file.filename), join(assets, file.filename))
  const buildRecord = buildRecordFromFiles({ ...candidate, files: files.map(file => {
    const evidence = record.schemaVersion === 2 && record.files.find(item => item.group === file.group
      && item.filename === file.filename && item.sha256 === file.sha256 && item.sizeBytes === file.sizeBytes)
    return evidence?.dataCompatibility ? { ...file, dataCompatibility: evidence.dataCompatibility } : file
  }) })
  const recordName = `DS-SuperAgent-${candidate.version}-${candidate.commitSha}-build-record.json`
  await save(join(assets, recordName), buildRecord)
  const npm = files.find(file => file.group === 'npm-package')
  await writeFile(join(assets, 'npm-SHA256SUMS'), `${npm.sha256}  ${npm.filename}\n`)
  for (const filename of [recordName, 'npm-SHA256SUMS']) {
    const path = join(assets, filename)
    files.push({ filename, sha256: await hashFile(path), sizeBytes: (await stat(path)).size })
  }
  await save(join(directory, 'release-files.json'), files)
  return files
}

async function registryPackage(version) {
  const response = await fetch(`https://registry.npmjs.org/ds-superagent/${encodeURIComponent(version)}`, { signal: AbortSignal.timeout(30000) })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`npm registry lookup failed with HTTP ${response.status}`)
  return response.json()
}

export async function publishNpmPackage({ version, filename, lookup = registryPackage,
  publish = path => execFileSync('npm', ['publish', path, '--provenance', '--access', 'public', '--tag', 'latest'], { stdio: 'inherit' }),
  wait = setTimeout }) {
  const contents = await readFile(filename)
  let existing = await lookup(version)
  if (existing) { checkNpmIntegrity(contents, existing.dist?.integrity); return }
  try { await publish(filename) }
  catch (error) {
    existing = await lookup(version)
    if (!existing) throw error
    checkNpmIntegrity(contents, existing.dist?.integrity)
    return
  }
  for (let attempt = 0; attempt < 60; attempt++) {
    existing = await lookup(version)
    if (existing) { checkNpmIntegrity(contents, existing.dist?.integrity); return }
    if (attempt < 59) await wait(10000)
  }
  throw new Error('Published npm package did not become visible within 10 minutes')
}

async function publishNpm() {
  const { candidate } = await readJson('release-selection.json')
  const filename = `./release-assets/ds-superagent-${candidate.version}.tgz`
  const packageJson = JSON.parse(execFileSync('tar', ['-xOf', filename, 'package/package.json'], { encoding: 'utf8' }))
  if (packageJson.name !== 'ds-superagent' || packageJson.version !== candidate.version) throw new Error('Tested npm package name or version mismatch')
  await publishNpmPackage({ version: candidate.version, filename })
}

function checkReleaseTarget(release, tag, targetCommit) {
  if (release.tag_name !== tag || release.prerelease) throw new Error('Unexpected release tag or prerelease')
  // A new GitHub draft can exist before its tag is created on publication.
  const ref = `refs/tags/${tag}`
  const remote = git('ls-remote', 'origin', ref, `${ref}^{}`)
  const target = remote ? remote.split('\n').at(-1).split('\t')[0] : release.draft && release.target_commitish
  if (target !== targetCommit) throw new Error('Release tag targets a different commit')
}

export function resolveDraft(selection, request = api) {
  const { candidate, tag, targetCommit } = selection
  const path = `repos/${candidate.repository}/releases`
  if (selection.releaseId) return request(`${path}/${selection.releaseId}`)
  return request(path, { tag_name: tag, target_commitish: targetCommit, name: tag, draft: true, body: promotionNotes(selection) })
}

async function draftRelease() {
  const selection = await readJson('release-selection.json')
  const { candidate, tag, targetCommit } = selection
  let release = resolveDraft(selection)
  checkReleaseTarget(release, tag, targetCommit)
  if (!selection.releaseId) await save('release-selection.json', { ...selection, releaseId: release.id })
  const uploads = await readJson('release-files.json')
  if (release.draft) {
    const pending = uploads.filter(file => !release.assets.some(asset => asset.name === file.filename && asset.digest === `sha256:${file.sha256}`))
    if (pending.length) gh(['release', 'upload', tag, '--repo', candidate.repository, ...pending.map(file => join('release-assets', file.filename)), '--clobber'])
    release = api(`repos/${candidate.repository}/releases/${release.id}`)
  }
  checkReleaseAssets(release, uploads)
}

async function publishRelease() {
  const { candidate, tag, targetCommit, releaseId, validationRunId } = await readJson('release-selection.json')
  let release = api(`repos/${candidate.repository}/releases/${releaseId}`)
  const uploads = await readJson('release-files.json')
  checkReleaseAssets(release, uploads)
  checkReleaseTarget(release, tag, targetCommit)
  if (release.draft) gh(['release', 'edit', tag, '--repo', candidate.repository, '--draft=false', '--latest'])
  release = api(`repos/${candidate.repository}/releases/tags/${tag}`)
  if (release.id !== releaseId || release.draft || release.prerelease) throw new Error('Release did not become public')
  const handoff = { schemaVersion: 1, repository: candidate.repository, version: candidate.version, tag,
    targetCommit, candidateSha: candidate.commitSha, treeSha: candidate.treeSha, releaseId, validationRunId,
    releaseUrl: release.html_url, publishRunId: Number(process.env.GITHUB_RUN_ID), publishRunAttempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    assets: uploads }
  await save('public-release-handoff.json', handoff)
  output({ release_id: release.id, target_commit: targetCommit, release_url: release.html_url })
}

async function main() {
  const stage = async () => stageCandidate(await readJson('release-selection.json'), '.')
  const commands = { resolve, stage, draft: draftRelease, 'publish-npm': publishNpm, 'publish-release': publishRelease }
  const command = commands[process.argv[2]]
  if (!command) throw new Error('Unknown promotion command')
  await command()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
