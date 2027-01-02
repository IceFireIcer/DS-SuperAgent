import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { requireServerReceipts } from './superagent-ci-tests.mjs'
import { validDataCompatibility } from '../app/src/desktop-compatibility.mjs'

const sha = /^[a-f0-9]{40}$/u
const versionPattern = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u
export const validationJobs = ['changes', 'scan', 'superagent-check', 'superagent-tests', 'superagent-pty',
  'app', 'mobile', 'app-package', 'app-package-macos', 'app-package-linux']

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

export function candidateKind(pr, repository) {
  requireValue(pr.base?.ref === 'main' && pr.head?.repo?.full_name === repository, 'Candidate must target main in the same repository')
  if (pr.head.ref === 'dev') return 'sync'
  requireValue(/^release\/v\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(pr.head.ref), 'Expected a formal release/v<version> candidate')
  return 'candidate'
}

export function checkTreeIdentity(candidateTree, targetTree) {
  requireValue(sha.test(candidateTree) && candidateTree === targetTree, 'Candidate tree differs from the target merge tree')
}

export function checkHandoff(candidate, run, pr, treeSha, version) {
  requireValue(run.path === '.github/workflows/release-prepare.yml' && run.event === 'workflow_dispatch' &&
    run.conclusion === 'success', 'Handoff must come from a successful preparation workflow')
  requireValue(candidate.repository === run.repository?.full_name && candidate.prepareRunId === run.id &&
    candidate.prepareRunAttempt === run.run_attempt, 'Preparation run identity mismatch')
  requireValue(Number.isSafeInteger(candidate.prNumber) && candidate.prNumber === pr.number &&
    candidateKind(pr, candidate.repository) === 'candidate', 'Preparation PR identity mismatch')
  requireValue(sha.test(candidate.commitSha) && candidate.commitSha === pr.head.sha, 'Candidate commit no longer matches the PR head')
  requireValue(versionPattern.test(candidate.version) && candidate.version === version &&
    pr.head.ref === `release/v${version}`, 'Candidate version mismatch')
  checkTreeIdentity(candidate.treeSha, treeSha)
  return candidate
}

export function releaseFiles(version) {
  requireValue(versionPattern.test(version), 'Invalid release version')
  return {
    'win-x64': [`DS-SuperAgent-${version}-win-x64.exe`, `DS-SuperAgent-${version}-win-x64.exe.blockmap`, 'latest.yml'],
    'mac-arm64': [`DS-SuperAgent-${version}-mac-arm64.zip`],
    'linux-x64': [`DS-SuperAgent-${version}-linux-x86_64.AppImage`, `DS-SuperAgent-${version}-linux-amd64.deb`, 'latest-linux.yml'],
    'npm-package': [`ds-superagent-${version}.tgz`],
  }
}

export function artifactName(group, commitSha, attempt) {
  return `DS-SuperAgent-${group}-${commitSha}${attempt ? `-attempt-${attempt}` : ''}`
}

export function requiredArtifacts(record, candidate) {
  const groups = Object.keys(releaseFiles(candidate.version)).map(group =>
    record.artifactGroups?.[group]?.name ?? artifactName(group, candidate.commitSha, record.schemaVersion === 2 ? record.runAttempt : undefined))
  return [...groups, artifactName('test-evidence', candidate.commitSha, record.schemaVersion === 2 ? record.runAttempt : undefined)]
}

export function checkArtifactList(record, candidate, list) {
  for (const name of requiredArtifacts(record, candidate)) {
    requireValue(list.filter(item => item.name === name && !item.expired).length === 1, `Missing or expired validation artifact ${name}`)
  }
}

export async function hashFile(filename) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filename)) hash.update(chunk)
  return hash.digest('hex')
}

export async function collectFiles(directory, version) {
  const files = []
  for (const [group, names] of Object.entries(releaseFiles(version))) {
    const actual = (await readdir(join(directory, group), { withFileTypes: true }))
    requireValue(actual.length === names.length && actual.every(entry => entry.isFile() && names.includes(entry.name)), `Unexpected file set in ${group}`)
    for (const filename of names) {
      const path = join(directory, group, filename)
      const info = await stat(path)
      requireValue(info.size > 0, `Empty release file ${filename}`)
      files.push({ group, filename, sha256: await hashFile(path), sizeBytes: info.size })
    }
  }
  return files
}

function checkManifest(files, version) {
  const expected = Object.entries(releaseFiles(version)).flatMap(([group, names]) => names.map(name => `${group}/${name}`))
  requireValue(files?.length === expected.length && expected.every(path => files.some(file =>
    `${file.group}/${file.filename}` === path && /^[a-f0-9]{64}$/u.test(file.sha256) && file.sizeBytes > 0)), 'Incomplete file manifest')
}

function checkDataCompatibility(files) {
  const desktop = files.filter(file => /-win-x64\.exe$|-mac-arm64\.zip$|-linux-x86_64\.AppImage$|-linux-amd64\.deb$/u.test(file.filename))
  const declarations = desktop.map(file => file.dataCompatibility)
  if (declarations.every(value => value === undefined)) return
  requireValue(desktop.length === 4 && declarations.every(validDataCompatibility), 'Incomplete desktop data compatibility matrix')
  // The engine bundle can differ by OS. Compare each installation with its own artifact digest.
  const metadata = ({ version, dshVersion, sessionVersion, storage, businessSchemas }) =>
    JSON.stringify([version, dshVersion, sessionVersion, storage, businessSchemas])
  requireValue(declarations.every(value => metadata(value) === metadata(declarations[0])),
    'Desktop platform data compatibility differs')
}

function checkRecordIdentity(record, candidate, runId) {
  requireValue(record.validated === true && record.commitSha === candidate.commitSha && record.runId === Number(runId), 'Validation source identity mismatch')
  requireValue(Array.isArray(record.jobs) && record.jobs.length > 0 && record.jobs.every(job => job.conclusion === 'success'), 'Validation has incomplete required jobs')
  if (record.schemaVersion === 2) {
    for (const key of ['repository', 'prNumber', 'treeSha', 'version', 'prepareRunId', 'prepareRunAttempt']) {
      requireValue(record[key] === candidate[key], `Validation ${key} mismatch`)
    }
    requireValue(Number.isSafeInteger(record.runAttempt) && record.runAttempt > 0, 'Invalid validation run attempt')
    for (const name of validationJobs) requireValue(record.jobs.some(job => job.name === name), `Validation is missing ${name}`)
  } else {
    // Historical records used workflow display names.
    for (const name of ['Release validation scope', 'Leak scan', 'Super-agent CI', 'Desktop app profile', 'Mobile app typecheck',
      'Desktop app package (Windows)', 'Desktop app package (macOS arm64)', 'Desktop app package (Linux x64)']) {
      requireValue(record.jobs.some(job => job.name === name), `Legacy validation is missing ${name}`)
    }
  }
}

export function selectArtifactGroups(candidate, list, runAttempt) {
  return Object.fromEntries(Object.keys(releaseFiles(candidate.version)).map(group => {
    const prefix = `${artifactName(group, candidate.commitSha)}-attempt-`
    const available = list.filter(item => !item.expired && item.name.startsWith(prefix)).map(item => ({
      ...item, attempt: Number(item.name.slice(prefix.length)),
    })).filter(item => Number.isSafeInteger(item.attempt) && item.attempt > 0 && item.attempt <= Number(runAttempt))
      .sort((a, b) => b.attempt - a.attempt)
    requireValue(available.length > 0 && available.filter(item => item.attempt === available[0].attempt).length === 1,
      `Missing or ambiguous validation artifact ${group}`)
    const selected = available[0]
    return [group, { name: selected.name, id: selected.id, runAttempt: selected.attempt }]
  }))
}

export function createValidationRecord({ candidate, runId, runAttempt, needs, artifacts }) {
  for (const name of validationJobs) requireValue(needs[name]?.result === 'success', `Required validation job ${name} ended with ${needs[name]?.result}`)
  requireServerReceipts(JSON.parse(needs.changes.outputs.shards), needs['superagent-tests'].outputs)
  const outputs = { ...needs['app-package'].outputs, ...needs['app-package-macos'].outputs,
    ...needs['app-package-linux'].outputs, ...needs['superagent-check'].outputs }
  const artifactGroups = selectArtifactGroups(candidate, artifacts, runAttempt)
  const files = Object.keys(artifactGroups).flatMap(group => JSON.parse(outputs[group] || '[]'))
  checkManifest(files, candidate.version)
  checkDataCompatibility(files)
  return { ...candidate, schemaVersion: 2, validated: true, runId: Number(runId), runAttempt: Number(runAttempt),
    runUrl: `https://github.com/${candidate.repository}/actions/runs/${runId}`,
    jobs: validationJobs.map(name => ({ name, conclusion: needs[name].result })), artifactGroups, files,
    artifacts: { sha256: files.map(file => `${file.sha256}  ${file.group}/${file.filename}`).join('\n') + '\n' } }
}

export async function verifyValidationRecord(record, { candidate, directory, runId }) {
  checkRecordIdentity(record, candidate, runId)
  const actual = await collectFiles(directory, candidate.version)
  let recorded = record.files
  if (record.schemaVersion !== 2) {
    const checksums = (record.artifacts?.sha256 ?? '').trim().split('\n').map(line => {
      const match = /^([a-f0-9]{64})\s+\*?(.+)$/u.exec(line)
      requireValue(match, 'Malformed legacy checksum')
      return { sha256: match[1], filename: basename(match[2]) }
    })
    recorded = actual.map(file => {
      const matches = checksums.filter(item => item.filename === file.filename)
      requireValue(matches.length === 1, `Missing or ambiguous legacy checksum for ${file.filename}`)
      return { ...file, sha256: matches[0].sha256 }
    })
  }
  requireValue(Array.isArray(recorded) && recorded.length === actual.length, 'Incomplete validation file manifest')
  for (const file of actual) {
    const entries = recorded.filter(item => item.group === file.group && item.filename === file.filename)
    requireValue(entries.length === 1 && entries[0].sha256 === file.sha256 && entries[0].sizeBytes === file.sizeBytes,
      `Validation checksum or size mismatch for ${file.group}/${file.filename}`)
  }
  return { ...record, files: actual }
}

export function reusableValidation(record, candidate, run, list) {
  try {
    requireValue(run.conclusion === 'success', 'Validation run failed')
    checkRecordIdentity(record, candidate, run.id)
    requireValue(record.schemaVersion === 2 && record.runAttempt === run.run_attempt, 'Validation attempt mismatch')
    for (const [group, artifact] of Object.entries(record.artifactGroups ?? {})) {
      requireValue(Object.hasOwn(releaseFiles(candidate.version), group) && Number.isSafeInteger(artifact.runAttempt) &&
        artifact.runAttempt > 0 && artifact.runAttempt <= record.runAttempt &&
        artifact.name === artifactName(group, candidate.commitSha, artifact.runAttempt), 'Validation artifact identity mismatch')
      requireValue(list.some(item => item.id === artifact.id && item.name === artifact.name && !item.expired), 'Validation artifact was replaced')
    }
    checkArtifactList(record, candidate, list)
    checkManifest(record.files, candidate.version)
    return true
  } catch { return false }
}

export function checkNpmIntegrity(contents, integrity) {
  requireValue(typeof integrity === 'string', 'npm registry has no package integrity')
  const matches = integrity.trim().split(/\s+/u).some(value => {
    const match = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/=]+)$/u.exec(value)
    return match && createHash(match[1]).update(contents).digest('base64') === match[2]
  })
  requireValue(matches, 'npm registry integrity differs from the tested candidate tarball')
}

export function checkReleaseAssets(release, files) {
  if (!files?.length || release.assets.length !== files.length) throw new Error('Incomplete release asset set')
  for (const { filename, sizeBytes, sha256 } of files) {
    const asset = release.assets.find(item => item.name === filename)
    if (!asset || asset.size !== sizeBytes || asset.digest !== `sha256:${sha256}`) {
      throw new Error(`Release asset changed ${filename}`)
    }
  }
}

export function checkPublicRelease(handoff, release, targetCommit, repository) {
  requireValue(handoff.repository === repository && versionPattern.test(handoff.version) &&
    handoff.tag === `v${handoff.version}` && handoff.tag === release.tag_name && handoff.releaseId === release.id &&
    !release.draft && !release.prerelease && sha.test(handoff.targetCommit) && handoff.targetCommit === targetCommit,
  'Public release identity mismatch')
  return handoff
}
