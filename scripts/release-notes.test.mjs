import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { collectChanges, linkedContext, publicText } from './release-changes.mjs'
import { latestStable, prepareNotes, promotionNotes } from './release-notes.mjs'
import { resolveDraft } from './ci-promotion.mjs'

const repository = 'owner/repo'
const candidate = { repository, commitSha: 'a'.repeat(40), version: '1.6.0', prNumber: 366 }
const selection = { candidate, tag: 'v1.6.0' }
const config = { baseUrl: 'https://example.com/api/v1/', model: 'mock', apiKey: 'mock' }
const changes = [
  { id: 'a91c8f81', title: 'Preserve pending remote stops during foreground tool failure', refs: ['364'] },
  { id: '0797ef26', title: 'Confirm a remote stop after the Worker turn unwinds', refs: ['364'] },
]
const collect = () => ({ changes, commits: changes, hasProductChanges: true })
const fix = { category: 'fixes', zh: '修复远程命令停止后状态仍显示未知的问题。',
  en: 'Fixed an unknown status after stopping a remote command.', sources: changes.map(change => change.id) }
const options = { collect, context: () => ({}), log: () => {} }
const response = items => Response.json({ choices: [{ message: { content: JSON.stringify({ items }) } }] })

test('squashed releases, unpromoted candidates, direct dev pushes and hotfixes use the published boundary', async t => {
  const cwd = process.cwd()
  const root = mkdtempSync(join(tmpdir(), 'release-notes-'))
  t.after(() => {
    process.chdir(cwd)
    rmSync(root, { recursive: true, force: true })
  })
  process.chdir(root)
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture User', '-c', 'user.email=fixture@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
  function commit(subject, path, value) {
    if (path) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(path, value ?? subject)
      git('add', path)
    }
    git('commit', '--allow-empty', '-m', subject)
    return git('rev-parse', 'HEAD')
  }
  const prs = []
  function squash(number, tag) {
    const sha = commit(`chore(release): ${tag}`, 'app/package.json', `{\n  "version": "${tag.slice(1)}"\n}\n`)
    git('switch', 'main')
    git('merge', '--squash', sha)
    const merge = commit(`Release ${tag} (#${number})`)
    prs.unshift({ number, head: { sha, ref: `release/${tag}`, repo: { full_name: repository } },
      merged_at: '2026-12-01', merge_commit_sha: merge })
    return merge
  }
  git('init', '--initial-branch=main')
  commit('Initial')
  git('switch', '-c', 'dev')
  commit('Already shipped', 'superagent/src/jobs.ts')
  git('switch', '-c', 'first')
  squash(309, 'v1.5.0')
  git('tag', 'v1.5.0')
  git('switch', 'dev')
  commit(changes[0].title, 'superagent/src/jobs.ts')
  commit('Check Windows upgrade diagnostics in the Feedback preview', 'app/scripts/check-packed.mjs')
  commit('Use the Actions integration budget for conversation fork delivery', 'superagent/test/conversation-fork.test.mjs')
  commit('Refresh generated client', 'superagent/dsh/client.js')
  commit('Try a feature', 'app/src/tmp.mjs')
  git('rm', 'app/src/tmp.mjs')
  commit('Revert a feature')
  git('switch', '-c', 'second')
  git('merge', '--no-ff', '-X', 'ours', 'main', '-m', 'merge: sync main before release candidate')
  const merge = squash(366, 'v1.6.0')
  const release = { ...selection, previousTag: 'v1.5.0', candidate: { ...candidate, commitSha: prs[0].head.sha }, targetCommit: merge }
  const history = () => [prs]
  const facts = collectChanges(release, history)
  assert.equal(facts.commits.length, 6)
  assert.deepEqual(facts.changes.map(change => change.title), [changes[0].title])
  git('switch', '-c', 'patch')
  commit('Fix delivery (#12)', 'superagent/src/delivery.ts')
  const sha = commit('chore(release): v1.6.1')
  const patch = { candidate: { ...candidate, commitSha: sha, version: '1.6.1' }, tag: 'v1.6.1', previousTag: 'v1.5.0' }
  const titles = () => collectChanges(patch, history).changes.map(change => change.title)
  assert.deepEqual(titles().sort(), ['Fix delivery (#12)', changes[0].title].sort())
  const prBody = await prepareNotes(patch, {}, { collect: () => collectChanges(patch, history), log: options.log })
  git('tag', 'v1.6.0', merge)
  patch.previousTag = 'v1.6.0'
  const notes = promotionNotes({ ...patch, prBody }, { collect: () => collectChanges(patch, history), log: options.log })
  assert.match(notes, /Fix delivery/u)
  assert.match(notes, /compare\/v1\.6\.0\.\.\.v1\.6\.1/u)
  assert.doesNotMatch(notes, /Preserve pending|Already shipped|chore\(release\)/u)
})

test('only the latest public stable release and relevant public metadata are used', () => {
  const latest = latestStable([{ draft: true }, { prerelease: true }, { tag_name: 'v1.3.6', published_at: '2026-12-01' },
    { tag_name: 'v1.5.0', published_at: '2026-12-16' }])
  assert.equal(latest.tag_name, 'v1.5.0')
  const linked = linkedContext(repository, [{ id: 'abc', sha: 'a'.repeat(40), refs: ['311', '364'] }], (path, body) => {
    assert.equal(path, 'graphql')
    assert.match(body.query, /issueOrPullRequest\(number: 311\)/u)
    return { data: { repository: { ref311: { title: 'Workbench' }, ref364: { headRefName: 'release/v1.6.0', merged: false },
      refabc: { associatedPullRequests: { nodes: [{ merged: true, headRefName: 'fix/one',
        body: '## Changelog\n<!-- template -->\nFix work history\n## Checks\nPrivate test details' }] } } } } }
  })
  assert.deepEqual(linked, { 311: 'Workbench', abc: 'Fix work history' })
  assert.equal(publicText('Summary\nhttps://example.com/run\npassword=mock\n```js\nsource\n```', 100), 'Summary')
})

test('AI groups the two stop fixes, lists breaking changes first and promotion copies reviewed text once', async () => {
  let call
  const pr = await prepareNotes(selection, config, { ...options, request: async (url, init) => {
    call = { url, init }
    return response([fix, fix, { category: 'breaking', zh: '工作台需要更宽的窗口。', en: 'The workspace needs a wider window.', sources: [changes[0].id] }])
  } })
  assert.equal(call.url.href, 'https://example.com/api/v1/chat/completions')
  assert.equal(JSON.parse(call.init.body).model, 'mock')
  assert.ok(call.init.signal instanceof AbortSignal)
  assert.ok(pr.indexOf('重大变更') < pr.indexOf('问题修复') && pr.indexOf('问题修复') < pr.indexOf('Breaking Changes'))
  assert.equal(pr.split(fix.zh).length, 2)
  assert.doesNotMatch(pr, /新增功能|Improvements/u)
  const prBody = pr.replace(fix.zh, '人工修订。').replaceAll('\n', '\r\n')
  const draft = resolveDraft({ ...selection, prBody, targetCommit: 'b'.repeat(40) }, (path, payload) => payload)
  assert.equal(draft.draft, true)
  assert.equal(draft.body, pr.split('-->\n')[1].split('\n<!--')[0].replace(fix.zh, '人工修订。'))
  assert.doesNotMatch(draft.body, /commits \/|<details>/u)
  assert.equal(resolveDraft({ ...selection, releaseId: 42 }, (path, body) => {
    assert.equal(body, undefined)
    assert.equal(path, 'repos/owner/repo/releases/42')
    return { body: 'edited draft' }
  }).body, 'edited draft')
})

test('large releases use bounded batches and one consolidation pass with validated source IDs', async () => {
  const many = Array.from({ length: 65 }, (_, index) => ({ ...changes[0], id: String(index), summary: 'x'.repeat(400) }))
  let calls = 0
  const pr = await prepareNotes(selection, config, { ...options, collect: () => ({ commits: many, changes: many }),
    request: async (_, init) => {
      calls++
      const inputs = JSON.parse(JSON.parse(init.body).messages[1].content)
      const sources = inputs.flatMap(item => item.sources ?? [item.id])
      return response([{ ...fix, sources }])
    } })
  assert.ok(calls >= 3)
  assert.equal(pr.split(fix.en).length, 2)
})

test('a timeout after the response headers retries the full request and keeps bilingual notes', async () => {
  let calls = 0
  const prBody = await prepareNotes(selection, config, { ...options, request: async () => {
    if (++calls === 1) return { ok: true, async json() { throw new DOMException('timed out', 'TimeoutError') } }
    return response([fix])
  } })
  assert.equal(calls, 2)
  const notes = promotionNotes({ ...selection, prBody }, options)
  assert.ok(notes.includes(fix.zh) && notes.includes(fix.en))
})

test('missing configuration, timeout, quota, bad JSON, invalid sources and malformed PRs fall back without model output', async () => {
  for (const [expected, request] of [[2, () => { throw new Error('private reason') }], [2, () => new Response('', { status: 429 })],
    [1, () => new Response('', { status: 401 })], [1, () => Response.json({ choices: [{ message: { content: 'broken' } }] })],
    [1, () => response([{ ...fix, sources: ['unknown'] }])], [1, () => response([{ ...fix, zh: fix.en }])], [0, () => {}]]) {
    let attempts = 0
    const logs = []
    const prBody = await prepareNotes(selection, expected ? config : {}, { ...options, log: (text, level) => {
      assert.equal(level, 'warning')
      logs.push(text)
    },
      request: () => { attempts++; return request() } })
    assert.equal(attempts, expected)
    assert.ok(logs.length && !logs.join('').includes('private reason'))
    assert.match(promotionNotes({ ...selection, prBody }, options), /Preserve pending/u)
  }
  const pr = await prepareNotes(selection, config, { ...options, request: () => response([fix]) })
  for (const prBody of ['', pr + pr, pr.replace('<!-- /release-notes -->', ''), pr.replace(candidate.commitSha, 'other'),
    pr.replace('v1.6.0', 'v1.5.0'), pr.replace('# DS SuperAgent v1.6.0', 'wrong version')]) {
    assert.match(promotionNotes({ ...selection, prBody }, options), /Preserve pending/u)
  }
  const maintenance = await prepareNotes(selection, config, { ...options,
    collect: () => ({ changes: [], commits: [], hasProductChanges: false }) })
  assert.match(maintenance, /内部维护[\s\S]*maintenance release/u)
})
