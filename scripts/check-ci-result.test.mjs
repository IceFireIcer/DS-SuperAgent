import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkResults, jobs } from './check-ci-result.mjs'

const result = (name, required, value) => ({ name, required, result: value })

test('Windows alone satisfies a preview but a full package run also needs macOS and Linux', () => {
  const packageResults = (macosLinux, windows) => {
    const scopes = { SCOPE_APP_PACKAGE: 'true', SCOPE_APP_PACKAGE_MACOS_LINUX: macosLinux }
    return checkResults({ changes: 'success', scan: 'success', results: jobs.map(([name, scope]) =>
      result(name, scopes[scope], name === 'app-package' ? windows : 'skipped')) })
  }
  assert.deepEqual(packageResults('false', 'success'), [])
  assert.deepEqual(packageResults('false', 'skipped'), ['app-package: the change requires this job, but it was skipped'])
  assert.deepEqual(packageResults('true', 'success'), [
    'app-package-macos: the change requires this job, but it was skipped',
    'app-package-linux: the change requires this job, but it was skipped',
  ])
})

test('a docs-only change may skip every product job', () => {
  assert.deepEqual(checkResults({
    changes: 'success', scan: 'success',
    results: [
      result('superagent', 'false', 'skipped'),
      result('app-package', 'false', 'skipped'),
    ],
  }), [])
})

test('a required job that was skipped or missing fails the gate', () => {
  assert.deepEqual(checkResults({
    changes: 'success', scan: 'success',
    results: [result('superagent', 'true', 'skipped'), result('docker', 'true', '')],
  }), [
    'superagent: the change requires this job, but it was skipped',
    'docker: the change requires this job, but it was missing',
  ])
})

test('failed, cancelled and broken scope jobs always fail the gate', () => {
  assert.deepEqual(checkResults({
    changes: 'failure', scan: 'cancelled',
    results: [result('superagent', 'false', 'failure'), result('app', 'false', 'cancelled')],
  }), [
    'Change scope: failure',
    'Leak scan: cancelled',
    'superagent: failure',
    'app: cancelled',
  ])
})
