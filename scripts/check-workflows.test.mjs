import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workflowTargets } from './check-workflows.mjs'

const tracked = ['.github/workflows/ci.yml', '.github/workflows/release.yml', '.github/actions/npm-ci/action.yml']

test('quick checks lint changed workflows and callers of changed local actions', () => {
  assert.deepEqual(workflowTargets(['.github/workflows/release.yml'], tracked), ['.github/workflows/release.yml'])
  assert.deepEqual(workflowTargets(['.github/actions/npm-ci/action.yml'], tracked), tracked.slice(0, 2))
  assert.deepEqual(workflowTargets(['superagent/src/engine.ts'], tracked), [])
  assert.deepEqual(workflowTargets(undefined, tracked), tracked.slice(0, 2))
  assert.deepEqual(workflowTargets(['.github/workflows/deleted.yml'], tracked), [])
})
