import { pathToFileURL } from 'node:url'
import { batches, git, isAncestor, output } from './ci-github.mjs'
import { requireServerReceipts } from './superagent-ci-tests.mjs'

export async function chooseDailyBaseline(runs, ancestor) {
  for (const run of [...runs].sort((a, b) => b.id - a.id)) {
    if (run.event === 'push' && run.head_branch === 'dev' && run.conclusion === 'success' && await ancestor(run.head_sha)) {
      return run.head_sha
    }
  }
  return ''
}

export async function dailyBaseline(repository, runId, history = batches, ancestor = isAncestor) {
  const path = `repos/${repository}/actions/workflows/ci.yml/runs?branch=dev&event=push&status=success`
  try {
    for (const runs of history(path, 'workflow_runs', 20)) {
      const base = await chooseDailyBaseline(runs.filter(run => run.id !== Number(runId)), ancestor)
      if (base) return base
    }
  } catch (error) {
    console.warn(`Daily history unavailable, selecting all daily checks. ${error.message}`)
  }
  return ''
}

export function dailyScope(event, paths, base) {
  const full = event === 'workflow_dispatch' || (event === 'push' && !base)
  const quick = event === 'pull_request'
  const shared = paths.some(path => path === '.github/workflows/ci.yml' || path.startsWith('.github/actions/npm-ci/') ||
    /^scripts\/(?:ci-daily|npm-ci|ci-github)\.mjs$/u.test(path))
  const server = !quick && (full || shared || paths.includes('scripts/superagent-ci-tests.mjs') || paths.some(path => path.startsWith('superagent/') &&
    !path.startsWith('superagent/dsh/src/client/') && path !== 'superagent/dsh/client.js' &&
    !path.startsWith('superagent/dsh/test/')))
  const client = !quick && (full || shared || paths.some(path => path.startsWith('superagent/dsh/') ||
    /^superagent\/(?:package(?:-lock)?\.json|scripts\/build\.mjs)$/u.test(path)))
  const app = !quick && (full || shared || paths.some(path => path.startsWith('app/') ||
    path.startsWith('superagent/src/') || (path.startsWith('superagent/dsh/') && !path.startsWith('superagent/dsh/test/')) ||
    /^superagent\/(?:package(?:-lock)?\.json|scripts\/build\.mjs|tsconfig\.json)$/u.test(path)))
  const mobile = !quick && (full || shared || paths.some(path => path.startsWith('mobile/') ||
    path.startsWith('superagent/src/phone-link/') || /^superagent\/package(?:-lock)?\.json$/u.test(path)))
  return { superagent: server || client, server, client, app, mobile }
}

export function checkDailyResults(needs) {
  const scope = needs.changes?.outputs ?? {}
  for (const key of ['superagent', 'server', 'client', 'app', 'mobile']) {
    if (!['true', 'false'].includes(scope[key])) throw new Error(`Invalid daily scope ${key}`)
  }
  const server = scope.server === 'true'
  const client = scope.client === 'true'
  if ((server || client) !== (scope.superagent === 'true')) throw new Error('Inconsistent Super-agent scope')
  const selected = { changes: true, scan: true, 'superagent-check': server || client, 'superagent-tests': server,
    app: scope.app === 'true', mobile: scope.mobile === 'true' }
  for (const [job, required] of Object.entries(selected)) {
    const expected = required ? 'success' : 'skipped'
    if (needs[job]?.result !== expected) throw new Error(`Expected ${job} ${expected}, got ${needs[job]?.result ?? 'no result'}`)
  }
  if ((server || client) && needs['superagent-check'].outputs?.client !== (client ? 'success' : 'skipped')) {
    throw new Error('Client test result differs from the selected scope')
  }
  const plan = JSON.parse(scope.shards)
  if (server) requireServerReceipts(plan, needs['superagent-tests'].outputs)
  else if (!Array.isArray(plan) || plan.length) throw new Error('Unexpected Server plan')
}

async function main() {
  if (process.argv[2] === 'status') return checkDailyResults(JSON.parse(process.env.CI_NEEDS))
  const eventName = process.env.GITHUB_EVENT_NAME
  const base = eventName === 'push' ? await dailyBaseline(process.env.GITHUB_REPOSITORY, process.env.GITHUB_RUN_ID) : ''
  const paths = base ? git('diff', '--no-renames', '--name-only', '-z', base, 'HEAD').split('\0').filter(Boolean) : []
  output({ ...dailyScope(eventName, paths, base), base, full: eventName !== 'pull_request' && !base })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
