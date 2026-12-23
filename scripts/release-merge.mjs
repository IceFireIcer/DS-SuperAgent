import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { api, git, isAncestor } from './ci-github.mjs'
import { pullHead } from './release-changes.mjs'

// A squash on main hides the dev commits it shipped. Merging from the older
// common ancestor would replay even code that dev has since removed.
function releaseBase(main, repository, request) {
  const common = git('merge-base', 'HEAD', main)
  const commits = git('rev-list', '--first-parent', '--no-merges', main, '--not', 'HEAD')
  for (const merge of commits.split('\n').filter(Boolean)) {
    const pulls = request(`repos/${repository}/commits/${merge}/pulls`)
    const pr = pulls.find(item => item.merged_at && item.merge_commit_sha === merge && item.base.ref === 'main' &&
      item.head.repo?.full_name === repository && /^release\/v\d+\.\d+\.\d+$/u.test(item.head.ref))
    if (!pr) continue
    const head = pullHead(pr.number, pr.head.sha, merge)
    const source = git('merge-base', 'HEAD', head)
    // A main-only hotfix may sit on top of the last release from dev.
    if (source !== common && isAncestor(common, source)) return source
  }
}

export function releaseMergeTree(main, repository, request = api) {
  const base = releaseBase(main, repository, request)
  const options = base ? [`--merge-base=${base}`] : []
  return git('merge-tree', '--write-tree', '-X', 'ours', ...options, 'HEAD', main)
}

function checkClient(tree) {
  const changed = git('diff', '--name-only', '--no-renames', '--diff-filter=AM', '-z', 'HEAD', tree, '--',
    'superagent/dsh/src/client', 'superagent/dsh/test')
  for (const file of changed.split('\0').filter(path => path.endsWith('.js'))) {
    const result = spawnSync(process.execPath, ['--input-type=module', '--check'], {
      input: git('show', `${tree}:${file}`), encoding: 'utf8',
    })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`${file} ${result.stderr.trim()}`)
  }
}

function main() {
  const mode = process.argv[2]
  if (!['--check', '--apply'].includes(mode)) throw new Error('Expected --check or --apply')
  const target = git('rev-parse', 'origin/main')
  if (isAncestor(target)) return
  const tree = releaseMergeTree(target, process.env.GITHUB_REPOSITORY)
  console.log(`Release merge tree: ${tree}`)
  checkClient(tree)
  if (mode === '--check') return
  const merge = git('-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', 'HEAD', '-p', target,
    '-m', 'merge: sync main before release candidate')
  git('merge', '--ff-only', merge)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
