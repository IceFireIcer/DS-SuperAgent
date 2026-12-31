import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ Engine }] = await reviewSources('engine')
const source = { sourceInstanceId: 'product-desktop', actorId: 'alice', allowedActorIds: ['alice'] }
const request = { instanceId: 'personal', environmentId: 'project', commandId: 'baseline' }

function engineWith(t, permissions, sessions) {
  const environment = { kind: 'local', config: { ...request, id: 'project', root: process.cwd(),
    permissions, commands: {}, allowedActorIds: ['alice'] }, authorize() {} }
  const engine = new Engine(memoryStorage(), request.instanceId, source, {}, sessions, [environment])
  t.after(() => engine.shutdown())
  return engine
}

test('the Engine refuses missing DSH isolation and explains the existing queue', async t => {
  const engine = engineWith(t, ['read', 'write', 'command'])
  await assert.rejects(engine.worktreeCommand('worktree-baseline', request), error =>
    error.code === 'WORKTREE_UNAVAILABLE' && /queue/iu.test(error.message))
})

test('the Engine checks Instance and directory grants before probing any repository', async t => {
  const engine = engineWith(t, ['read'])
  await assert.rejects(engine.worktreeCommand('worktree-baseline', { ...request, instanceId: 'other' }),
    { code: 'INSTANCE_MISMATCH' })
  await assert.rejects(engine.worktreeCommand('worktree-baseline', request), { code: 'ENVIRONMENT_DENIED' })
})

test('selected changes require an explicit consistent snapshot and a relative path', async t => {
  const engine = engineWith(t, ['read', 'write', 'command'])
  for (const path of ['../other', 'C:/x', '.git/config', 'x/.git/refs', '/root', '.agents/worktrees/other', 'a\\b']) {
    await assert.rejects(engine.worktreeCommand('worktree-preview', {
      ...request, selected: [{ path, stage: 'working' }],
    }), { code: 'PATH_DENIED' })
  }
  await assert.rejects(engine.worktreeCommand('worktree-baseline', {
    ...request, selected: [{ path: 'untracked', stage: 'working' }],
  }), { code: 'WORKTREE_PREVIEW_REQUIRED' })
})
