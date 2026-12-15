import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseDailyBaseline, dailyBaseline, dailyScope, checkDailyResults } from './ci-daily.mjs'

test('daily baseline skips failed, cancelled, PR and unrelated-history runs', async () => {
  const runs = [
    { id: 9, event: 'push', head_branch: 'dev', conclusion: 'cancelled', head_sha: 'cancelled' },
    { id: 8, event: 'push', head_branch: 'dev', conclusion: 'failure', head_sha: 'failed' },
    { id: 7, event: 'pull_request', head_branch: 'dev', conclusion: 'success', head_sha: 'quick' },
    { id: 6, event: 'push', head_branch: 'dev', conclusion: 'success', head_sha: 'unrelated' },
    { id: 5, event: 'push', head_branch: 'dev', conclusion: 'success', head_sha: 'accepted' },
  ]
  assert.equal(await chooseDailyBaseline(runs, async sha => sha === 'accepted'), 'accepted')
  assert.equal(await chooseDailyBaseline(runs, async () => false), '')
})

test('first push and manual checks cover every daily scope while PRs stay quick', () => {
  const all = { superagent: true, server: true, client: true, app: true, mobile: true }
  assert.deepEqual(dailyScope('push', [], ''), all)
  assert.deepEqual(dailyScope('workflow_dispatch', [], 'accepted'), all)
  assert.deepEqual(dailyScope('pull_request', ['superagent/src/engine.ts'], 'base'),
    { superagent: false, server: false, client: false, app: false, mobile: false })
})

test('scope follows product dependencies and CI changes select all daily checks', () => {
  assert.deepEqual(dailyScope('push', ['mobile/src/Main.tsx'], 'base'),
    { superagent: false, server: false, client: false, app: false, mobile: true })
  assert.deepEqual(dailyScope('push', ['superagent/dsh/src/client/Main.tsx'], 'base'),
    { superagent: true, server: false, client: true, app: true, mobile: false })
  assert.deepEqual(dailyScope('push', ['.github/workflows/ci.yml'], 'base'), dailyScope('workflow_dispatch', [], ''))
  assert.deepEqual(dailyScope('push', ['docker/Dockerfile'], 'base'), dailyScope('pull_request', [], 'base'))
})

test('baseline stops at the first page with an accepted ancestor and falls back when history is unavailable', async () => {
  const run = { event: 'push', head_branch: 'dev', conclusion: 'success' }
  function* history() {
    yield [{ ...run, id: 8, head_sha: 'current' }, { ...run, id: 7, head_sha: 'diverged' }]
    yield [{ ...run, id: 5, head_sha: 'passed' }]
    assert.fail('older history is unnecessary')
  }
  assert.equal(await dailyBaseline('owner/repo', 8, history, sha => sha !== 'diverged'), 'passed')
  assert.equal(await dailyBaseline('owner/repo', 8, () => { throw new Error('history unavailable') }), '')
})

test('daily status verifies every scope, the client step and each Server receipt', () => {
  const success = { result: 'success' }
  const skipped = { result: 'skipped' }
  const outputs = { superagent: 'true', server: 'true', client: 'false', app: 'true', mobile: 'false', shards: '[{"id":"win1"}]' }
  const needs = { changes: { ...success, outputs }, scan: success, app: success, mobile: skipped,
    'superagent-check': { ...success, outputs: { client: 'skipped' } }, 'superagent-tests': { ...success, outputs: { win1: 'passed' } } }
  checkDailyResults(needs)
  for (const result of ['skipped', 'cancelled', 'failure', undefined]) {
    assert.throws(() => checkDailyResults({ ...needs, app: { result } }), /app/u)
  }
  assert.throws(() => checkDailyResults({ ...needs, mobile: { result: 'failure' } }), /mobile/u)
  assert.throws(() => checkDailyResults({ ...needs, 'superagent-tests': success }), /receipt/u)
  const change = values => ({ ...needs, changes: { ...success, outputs: { ...outputs, ...values } } })
  assert.throws(() => checkDailyResults(change({ mobile: '' })), /mobile/u)
  assert.throws(() => checkDailyResults(change({ superagent: 'false' })), /Inconsistent/u)
  assert.throws(() => checkDailyResults(change({ client: 'true' })), /Client/u)
  assert.throws(() => checkDailyResults(change({ shards: '[]' })), /plan/u)
  checkDailyResults({ ...change({ server: 'false', superagent: 'false', app: 'false', shards: '[]' }),
    app: skipped, 'superagent-check': skipped, 'superagent-tests': skipped })
})
