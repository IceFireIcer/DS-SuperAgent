import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { api, downloadArtifact, git, output, pages } from './ci-github.mjs'
import { artifactName, candidateKind, checkHandoff, createValidationRecord, reusableValidation } from './ci-release.mjs'

const context = 'Release validation record'
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))

function validationRunId(status) {
  return /\/actions\/runs\/(\d+)(?:\/|$)/u.exec(status.target_url ?? '')?.[1]
}

export function validationRunIds(statuses) {
  return [...new Set(statuses.filter(status => status.context === context && status.state === 'success')
    .map(validationRunId).filter(Boolean))]
}

export async function findValidation(repository, candidate, { get = api, list = pages, download = downloadArtifact,
  read = readJson, directory = join(process.env.RUNNER_TEMP ?? '.', 'validation-records'),
  statuses = list(`repos/${repository}/commits/${candidate.commitSha}/statuses`) } = {}) {
  const runIds = validationRunIds(statuses)
  if (!candidate.prepareRunId) {
    const legacy = list(`repos/${repository}/actions/workflows/release-validation.yml/runs?head_sha=${candidate.commitSha}&status=success`, 'workflow_runs')
    runIds.push(...legacy.map(run => String(run.id)).filter(id => !runIds.includes(id)))
  }
  for (const runId of runIds) {
    const run = get(`repos/${repository}/actions/runs/${runId}`)
    if (run.repository?.full_name !== repository || run.conclusion !== 'success') continue
    const releasePr = run.path === '.github/workflows/release-pr.yml' && run.event === 'pull_request' && run.head_sha === candidate.commitSha
    if (run.path !== '.github/workflows/release-validation.yml' && !releasePr) continue
    const artifacts = list(`repos/${repository}/actions/runs/${runId}/artifacts`, 'artifacts')
    const evidence = artifacts.find(item => !item.expired && item.name === artifactName('test-evidence', candidate.commitSha, run.run_attempt)) ??
      artifacts.find(item => !item.expired && item.name === artifactName('test-evidence', candidate.commitSha))
    if (!evidence) continue
    const folder = join(directory, String(runId))
    let record
    try {
      await download(repository, runId, evidence.name, folder)
      record = await read(join(folder, 'validation.json'))
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error
      console.warn(`Validation evidence from run ${runId} is unavailable: ${error.message}`)
      continue
    }
    const expected = candidate.prepareRunId ? candidate : { ...candidate, prepareRunId: record.prepareRunId, prepareRunAttempt: record.prepareRunAttempt }
    if (reusableValidation(record, expected, run, artifacts)) return { run, record, artifacts, candidate: expected }
    // Legacy records are checked against their complete downloaded asset set at promotion.
    if (!releasePr && !candidate.prepareRunId && !record.schemaVersion && record.validated === true && record.commitSha === candidate.commitSha &&
        record.runId === run.id && run.head_sha === candidate.commitSha && ['pull_request', 'workflow_dispatch'].includes(run.event)) {
      return { run, record, artifacts }
    }
  }
  return undefined
}

function setStatus(repository, commit, state, description, runId = process.env.GITHUB_RUN_ID) {
  api(`repos/${repository}/statuses/${commit}`, { state, context, description,
    target_url: `https://github.com/${repository}/actions/runs/${runId}` })
}

async function prepare() {
  const candidate = { schemaVersion: 1, repository: process.env.GITHUB_REPOSITORY,
    prNumber: Number(process.env.CANDIDATE_PR), commitSha: process.env.CANDIDATE_SHA,
    treeSha: git('rev-parse', `${process.env.CANDIDATE_SHA}^{tree}`), version: process.env.CANDIDATE_VERSION,
    prepareRunId: Number(process.env.GITHUB_RUN_ID), prepareRunAttempt: Number(process.env.GITHUB_RUN_ATTEMPT) }
  const pr = api(`repos/${candidate.repository}/pulls/${candidate.prNumber}`)
  if (pr.head.sha !== candidate.commitSha || pr.head.ref !== `release/v${candidate.version}`) throw new Error('Release PR head changed')
  await writeFile('candidate-handoff.json', `${JSON.stringify(candidate, null, 2)}\n`)
}

// Pre-handoff preparation runs printed the fixed SHA and the URL returned by gh pr create.
export function legacyPreparation(repository, run, log) {
  const commitSha = /\bCANDIDATE_SHA: ([a-f0-9]{40})\s*$/mu.exec(log)?.[1]
  const prefix = `https://github.com/${repository}/pull/`
  const prNumber = Number(log.split(/\r?\n/u).find(line => line.includes(prefix) && /\/pull\/\d+\s*$/u.test(line))?.split(prefix).pop())
  if (!commitSha || !prNumber) throw new Error('Preparation has no recoverable candidate SHA and PR')
  return { repository, prNumber, commitSha, prepareRunId: run.id, prepareRunAttempt: run.run_attempt }
}

function preparationForPr(repository, pr, list) {
  if (candidateKind(pr, repository) === 'sync') return ''
  const marker = /<!-- release-prepare-run: ([1-9]\d*) -->/u.exec(pr.body ?? '')
  if (marker) return marker[1]

  // Older PRs have no marker. Preparation is serialized, and the handoff must still match the PR and SHA.
  const runs = list(`repos/${repository}/actions/workflows/release-prepare.yml/runs?event=workflow_dispatch`, 'workflow_runs')
  const matches = runs.filter(run => run.run_started_at <= pr.created_at &&
    (run.status === 'in_progress' || run.updated_at >= pr.created_at))
  if (matches.length !== 1) throw new Error(`Cannot identify a unique preparation run for PR #${pr.number}. Run release validation with its preparation run ID.`)
  return String(matches[0].id)
}

export async function resolveCandidateHandoff({ repository, event, prepareRunId, get = api, list = pages,
  download = downloadArtifact, read = readJson, find = findValidation, status = setStatus,
  wait = sleep, directory = process.env.RUNNER_TEMP ?? '.', runId = process.env.GITHUB_RUN_ID }) {
  let trigger = event.pull_request
  if (trigger) {
    if (!trigger.head) trigger = get(`repos/${repository}/pulls/${trigger.number}`)
    const kind = candidateKind(trigger, repository)
    if (kind === 'sync') {
      status(repository, trigger.head.sha, 'success', 'Ordinary dev synchronization is eligible')
      return { kind, commit: trigger.head.sha, pr: trigger.number, run: false, reused: false }
    }
    prepareRunId ||= preparationForPr(repository, trigger, list)
  }
  prepareRunId = Number(event.workflow_run?.id ?? prepareRunId)
  if (!Number.isSafeInteger(prepareRunId) || prepareRunId <= 0) throw new Error('A preparation run ID is required')
  const runPath = `repos/${repository}/actions/runs/${prepareRunId}`
  let run = get(runPath)
  // Opening the PR precedes uploading its handoff and completing the preparation run.
  for (let attempt = 0; trigger && run.status === 'in_progress' && attempt < 20; attempt++) {
    await wait(3000)
    run = get(runPath)
  }
  if (run.repository?.full_name === repository && run.path === '.github/workflows/sync-dev-main.yml' &&
    run.event === 'workflow_dispatch' && run.conclusion === 'success' && event.workflow_run) {
    const prs = list(`repos/${repository}/pulls?state=open&base=main&head=${repository.split('/')[0]}:dev`)
    if (prs.length === 0) return { kind: 'empty', run: false, reused: false }
    if (prs.length !== 1 || candidateKind(prs[0], repository) !== 'sync') throw new Error('Ambiguous ordinary synchronization PR')
    status(repository, prs[0].head.sha, 'success', 'Ordinary dev synchronization is eligible')
    return { kind: 'sync', commit: prs[0].head.sha, pr: prs[0].number, run: false, reused: false }
  }
  if (run.repository?.full_name !== repository || run.path !== '.github/workflows/release-prepare.yml' ||
    run.event !== 'workflow_dispatch' || run.conclusion !== 'success') throw new Error('Invalid preparation run')
  const artifacts = list(`repos/${repository}/actions/runs/${prepareRunId}/artifacts`, 'artifacts')
  const name = `release-candidate-handoff-attempt-${run.run_attempt}`
  let candidate
  if (!artifacts.length) {
    if (trigger) throw new Error('Preparation handoff is missing for this release PR')
    if (event.workflow_run) return { kind: 'empty', run: false, reused: false }
    const log = execFileSync('gh', ['run', 'view', String(run.id), '--repo', repository, '--attempt', String(run.run_attempt), '--log'],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    candidate = legacyPreparation(repository, run, log)
  } else {
    if (!artifacts.some(item => item.name === name && !item.expired)) throw new Error('Preparation handoff is missing or expired')
    const folder = join(directory, 'preparation-handoff')
    await download(repository, prepareRunId, name, folder)
    candidate = await read(join(folder, 'candidate-handoff.json'))
  }
  if (trigger && (candidate.prNumber !== trigger.number || candidate.commitSha !== trigger.head.sha)) {
    throw new Error('Preparation handoff does not match the triggering PR head')
  }
  const pr = get(`repos/${repository}/pulls/${candidate.prNumber}`)
  const commit = get(`repos/${repository}/git/commits/${candidate.commitSha}`)
  const packageFile = get(`repos/${repository}/contents/app/package.json?ref=${candidate.commitSha}`)
  const version = JSON.parse(Buffer.from(packageFile.content, 'base64').toString('utf8')).version
  if (!artifacts.length) Object.assign(candidate, { treeSha: commit.tree.sha, version })
  checkHandoff(candidate, run, pr, commit.tree.sha, version)
  const resolved = { kind: 'candidate', commit: candidate.commitSha, candidate: JSON.stringify(candidate), pr: candidate.prNumber }
  const statuses = list(`repos/${repository}/commits/${candidate.commitSha}/statuses`)
  const existing = await find(repository, candidate, { get, list, download, read, statuses, directory: join(directory, 'validation-records') })
  if (existing) {
    status(repository, candidate.commitSha, 'success', 'Reused complete candidate validation', existing.run.id)
    return { ...resolved, run: false, reused: true, validation_run: existing.run.id }
  }
  // The two automatic entries share a queue. The pending record survives cancellation even if finalize never ran.
  const claim = `Validating preparation ${candidate.prepareRunId} attempt ${candidate.prepareRunAttempt}`
  if (trigger || event.workflow_run) {
    const started = statuses.find(item => item.context === context && item.state === 'pending' && item.description === claim)
    const previous = started && validationRunId(started)
    if (previous && previous !== String(runId)) {
      throw new Error(`This candidate already started validation at https://github.com/${repository}/actions/runs/${previous}. ` +
        `Retry that run or dispatch release validation with prepare_run_id=${candidate.prepareRunId}.`)
    }
  }
  status(repository, candidate.commitSha, 'pending', claim, runId)
  return { ...resolved, run: true, reused: false }
}

async function finalize() {
  const needs = JSON.parse(process.env.CI_NEEDS)
  const candidate = JSON.parse(needs.changes.outputs.candidate)
  const runId = process.env.GITHUB_RUN_ID
  const artifacts = pages(`repos/${candidate.repository}/actions/runs/${runId}/artifacts`, 'artifacts')
  const record = createValidationRecord({ candidate, runId, runAttempt: process.env.GITHUB_RUN_ATTEMPT, needs, artifacts })
  await mkdir('test-evidence', { recursive: true })
  await writeFile('test-evidence/validation.json', `${JSON.stringify(record, null, 2)}\n`)
  await writeFile('test-evidence/SHA256SUMS', record.artifacts.sha256)
}

async function main() {
  const command = process.argv[2]
  if (command === 'prepare') return prepare()
  if (command === 'identify') {
    const event = await readJson(process.env.GITHUB_EVENT_PATH)
    output({ prepare_run_id: preparationForPr(process.env.GITHUB_REPOSITORY, event.pull_request, pages) })
    return
  }
  if (command === 'resolve') {
    output(await resolveCandidateHandoff({ repository: process.env.GITHUB_REPOSITORY,
      event: await readJson(process.env.GITHUB_EVENT_PATH), prepareRunId: process.env.PREPARE_RUN_ID }))
    return
  }
  if (command === 'finalize') return finalize()
  if (command === 'status') {
    setStatus(process.env.GITHUB_REPOSITORY, process.env.CANDIDATE_SHA, process.env.VALIDATION_RESULT === 'success' ? 'success' : 'failure',
      process.env.VALIDATION_RESULT === 'success' ? 'Candidate artifacts and required jobs verified' : 'Candidate validation failed or was cancelled')
    return
  }
  throw new Error(`Unknown candidate validation command ${command}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
