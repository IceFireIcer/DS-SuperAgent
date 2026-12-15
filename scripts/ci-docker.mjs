import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { api, downloadArtifact, output, pages } from './ci-github.mjs'
import { checkPublicRelease, checkReleaseAssets } from './ci-release.mjs'

const readJson = async path => JSON.parse(await readFile(path, 'utf8'))

export async function resolveDockerRelease({ repository, event, tag, get = api, list = pages,
  download = downloadArtifact, read = readJson, directory = process.env.RUNNER_TEMP ?? '.' }) {
  let handoff
  if (event.workflow_run) {
    const run = get(`repos/${repository}/actions/runs/${event.workflow_run.id}`)
    if (run.path !== '.github/workflows/release.yml' || run.repository?.full_name !== repository ||
      !['schedule', 'workflow_dispatch'].includes(run.event) || run.conclusion !== 'success') {
      throw new Error('Docker handoff requires a successful release promotion run')
    }
    const artifacts = list(`repos/${repository}/actions/runs/${run.id}/artifacts`, 'artifacts')
    const name = `public-release-handoff-attempt-${run.run_attempt}`
    const matches = artifacts.filter(item => item.name === name && !item.expired)
    if (matches.length === 0) return undefined
    if (matches.length !== 1) throw new Error('Ambiguous public release handoff')
    const folder = join(directory, 'public-release-handoff')
    await download(repository, run.id, name, folder)
    handoff = await read(join(folder, 'public-release-handoff.json'))
    if (handoff.publishRunId !== run.id || handoff.publishRunAttempt !== run.run_attempt) {
      throw new Error('Public release handoff run identity mismatch')
    }
    tag = handoff.tag
  }
  if (!/^v\d+\.\d+\.\d+$/u.test(tag ?? '')) throw new Error('Enter a stable public release tag such as v1.2.3')
  const release = get(`repos/${repository}/releases/tags/${tag}`)
  const commit = get(`repos/${repository}/commits/${tag}`)
  handoff ??= { repository, tag, version: tag.slice(1), targetCommit: commit.sha, releaseId: release.id }
  checkPublicRelease(handoff, release, commit.sha, repository)
  if (handoff.treeSha && handoff.treeSha !== commit.commit.tree.sha) throw new Error('Public release tree identity mismatch')
  if (event.workflow_run) checkReleaseAssets(release, handoff.assets)
  return { tag, version: handoff.version, commit: commit.sha, release_id: release.id }
}

async function main() {
  const result = await resolveDockerRelease({ repository: process.env.GITHUB_REPOSITORY,
    event: await readJson(process.env.GITHUB_EVENT_PATH), tag: process.env.RELEASE_TAG })
  output({ publish: Boolean(result), ...result })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
