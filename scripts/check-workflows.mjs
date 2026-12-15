import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { git, output } from './ci-github.mjs'

const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/u
const action = /^\.github\/actions\/.+\/action\.ya?ml$/u

export function workflowTargets(paths, tracked) {
  const all = tracked.filter(path => workflow.test(path))
  if (paths === undefined || paths.some(path => action.test(path))) return all
  return all.filter(path => paths.includes(path))
}

async function main() {
  const filename = join(process.env.RUNNER_TEMP ?? '.', 'workflow-lint-targets.json')
  if (process.argv[2] === 'run') {
    const targets = JSON.parse(await readFile(filename, 'utf8'))
    if (targets.length) execFileSync(process.env.ACTIONLINT_BINARY ?? 'actionlint', ['-shellcheck=', '-pyflakes=', ...targets], { stdio: 'inherit' })
    return
  }
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const base = event.pull_request?.base.sha ?? process.env.WORKFLOW_BASE
  let paths
  if (base && !/^0+$/u.test(base)) {
    try {
      const start = event.pull_request ? git('merge-base', base, 'HEAD') : base
      paths = git('diff', '--no-renames', '--name-only', '-z', start, 'HEAD').split('\0').filter(Boolean)
    }
    catch { /* A shallow checkout validates every workflow. */ }
  }
  const tracked = git('ls-files', '-z', '.github').split('\0').filter(Boolean)
  const targets = workflowTargets(paths, tracked)
  await writeFile(filename, JSON.stringify(targets))
  output({ lint: targets.length > 0 })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
