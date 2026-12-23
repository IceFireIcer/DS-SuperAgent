import { execFileSync } from 'node:child_process'
import { api, batches, isAncestor } from './ci-github.mjs'

// A large release can exceed the default child_process buffer just listing paths.
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 30000,
    stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function baseCommit(tag) {
  if (!tag) return ''
  if (!/^v?\d+\.\d+\.\d+$/u.test(tag)) throw new Error('Invalid release baseline')
  return git('rev-parse', '--verify', `refs/tags/${tag}^{commit}`)
}

export function pullHead(number, sha, merge) {
  if (!/^[a-f0-9]{40}$/u.test(sha) || !Number.isSafeInteger(number)) throw new Error('Invalid pull request')
  // A squash merge and deletion of the release branch leave the original head outside checkout.
  try { git('cat-file', '-e', `${sha}^{commit}`) }
  catch { git('fetch', '--no-tags', 'origin', `refs/pull/${number}/head`) }
  if (merge && git('rev-parse', `${sha}^{tree}`) !== git('rev-parse', `${merge}^{tree}`)) {
    throw new Error('Release tree mismatch')
  }
  return sha
}

function sourceRange(repository, base, source, history) {
  if (!base) return [source]
  const included = [source]
  const excluded = [base]
  const published = new Set(git('rev-list', '--first-parent', base).split('\n'))
  const pending = new Set(git('rev-list', source, `^${base}`).split('\n'))
  const path = `repos/${repository}/pulls?state=closed&base=main&sort=created&direction=desc`
  for (const page of history(path)) {
    for (const pr of page) {
      if (!pr.merged_at || pr.head.repo?.full_name !== repository) continue
      const sync = pr.head.ref === 'dev'
      if (!sync && !/^release\/v\d+\.\d+\.\d+$/u.test(pr.head.ref)) continue
      const merge = pr.merge_commit_sha
      if (!pending.has(merge) && !published.has(merge)) continue
      const head = pullHead(pr.number, pr.head.sha, sync ? undefined : merge)
      if (pending.has(merge)) {
        // An unpublished release or sync can itself be a squash in a main-based hotfix.
        included.push(head)
      } else {
        excluded.push(head)
        // A main-only hotfix has no dev boundary. Keep looking back to the last dev release.
        if (sync || !isAncestor(`${head}^`, base)) return [...included, '--not', ...excluded]
      }
    }
  }
  return [...included, '--not', ...excluded]
}

function productPath(path) {
  if (/(^|\/)(?:test|tests|__tests__|fixtures|dev|scripts)\/|\.(?:test|spec)\.|\.md$|package-lock\.json$/iu.test(path)) return false
  if (/^superagent\/dsh\/(?:client|office)\.js$/u.test(path)) return false
  return /^(?:(?:superagent|app|mobile|docker)\/|docker-compose\.yml$|start\.ps1$)/u.test(path) &&
    !/(?:^|\/)(?:\.|tsconfig)|(?:\.pem|\.key|\.env)$/iu.test(path)
}

function internalChange(title) {
  return /^(?:chore\(release\)|release v\d|(?:chore:\s*)?sync dev (?:to|into) main|(?:ci|test|docs)(?:\(.*?\))?:)/iu.test(title) ||
    /^(?:check|exercise|verify)\b.*\b(?:packaged desktop runs|browser fixtures|integration tests|GitHub Actions)\b/iu.test(title)
}

// Use short prose from public metadata only. Drop credentials, paths, log lines and code blocks.
export function publicText(value, limit) {
  return value.replace(/<!--[\s\S]*?(?:-->|$)|```[\s\S]*?(?:```|$)/gu, '')
    .split(/\r?\n/u)
    .filter(line => !/(?:https?:\/\/|@|[A-Z]:\\|\/(?:Users|home)\/|\b(?:api[_-]?key|password|token|secret|cookie|authorization)["']?\s*[:=]|\bBearer\s|\b(?:sk-|gh[pousr]_|github_pat_)\S+|[a-z0-9_+=-]{48}|^\s*(?:at |\[|\{|\$ ))/iu.test(line))
    .join(' ').replace(/[\p{Cc}<>]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, limit)
}

export function collectChanges({ candidate, previousTag, targetCommit }, history = batches) {
  const base = baseCommit(previousTag)
  const { commitSha, repository, prNumber } = candidate
  const head = targetCommit ? pullHead(prNumber, commitSha, targetCommit) : commitSha
  const source = `${head}^`
  const range = sourceRange(repository, base, source, history)
  const paths = base ? git('diff', '--no-renames', '--name-only', '-z', base, head) : git('ls-tree', '-rz', '--name-only', head)
  const changed = new Set(paths.split('\0').filter(productPath))
  // Ignore version churn, including unpublished bumps already merged into main.
  for (const path of ['app/package.json', 'superagent/package.json']) {
    if (!base || !changed.has(path)) continue
    const diff = git('diff', '-U0', base, head, '--', path)
    const edits = diff.split('\n').filter(line => /^[+-](?![+-])/u.test(line))
    if (edits.every(line => /^[+-]\s*"version":/u.test(line))) changed.delete(path)
  }
  const log = git('log', '--no-merges', '--no-renames', '--name-only', '-z', '--format=%x1e%H%x00%s%x00%b', ...range)
  const commits = []
  const changes = []
  for (const entry of log.split('\x1e').slice(1)) {
    const [sha, subject, body, ...paths] = entry.split('\0')
    if (!/^[a-f0-9]{40}$/u.test(sha)) continue
    const title = publicText(subject, 180)
    const id = sha.slice(0, 12)
    commits.push({ id, title })
    const files = paths.map(path => path.trim()).filter(path => changed.has(path))
    if (!title || !files.length || internalChange(title)) continue
    const summary = publicText(body, 480)
    const refs = [...new Set(Array.from(`${title} ${summary}`.matchAll(/(?:^|[\s(,])#([1-9]\d{0,8})\b/gu), match => match[1]))]
    changes.push({ id, sha, title, summary, refs, files: files.slice(0, 8).map(file => publicText(file, 100)) })
  }
  return { commits, changes, hasProductChanges: changed.size > 0 }
}

function changelog(body) {
  const lines = body.split(/\r?\n/u)
  const heading = lines.findIndex(line => /^##\s+Changelog\s*$/iu.test(line))
  if (heading < 0) return ''
  const section = lines.slice(heading + 1).join('\n').split(/^##\s/mu)[0]
  const text = publicText(section, 300)
  return /^(?:none|无)[.。]?$/iu.test(text) ? '' : text
}

function productPull(item) {
  return item.merged && item.headRefName !== 'dev' && !item.headRefName.startsWith('release/')
}

// A merge commit may be the only place the PR number appears. Ask GitHub for the
// original PR as well as explicit references in commits pushed directly to dev.
export function linkedContext(repository, changes, request = api) {
  const ids = [...new Set(changes.flatMap(change => change.refs))].slice(0, 200)
  const [owner, name] = repository.split('/')
  const context = {}
  const queries = ids.map(id => `ref${id}: issueOrPullRequest(number: ${id}) {
    ... on Issue { title } ... on PullRequest { title body headRefName merged }
  }`)
  for (const { sha, id } of changes.slice(0, 200)) {
    queries.push(`ref${id}: object(oid: "${sha}") { ... on Commit {
      associatedPullRequests(first: 3) { nodes { body headRefName merged } }
    } }`)
  }
  for (let start = 0; start < queries.length; start += 30) {
    const fields = queries.slice(start, start + 30).join('\n')
    const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`
    const response = request('graphql', { query, variables: { owner, name } })
    for (const [key, item] of Object.entries(response.data.repository)) {
      if (!item) continue
      const id = key.slice(3)
      if (item.associatedPullRequests) {
        const pr = item.associatedPullRequests.nodes.find(productPull)
        if (pr) context[id] = changelog(pr.body)
      } else if (item.headRefName) {
        if (productPull(item)) context[id] = changelog(item.body)
      } else context[id] = publicText(item.title, 160)
    }
  }
  return context
}
