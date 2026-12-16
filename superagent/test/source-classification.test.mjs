import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine } from '../dist/index.js'
import { SourceClassificationSettings } from '../dist/source-classification.js'
import { SqliteStorage } from '../dist/storage.js'

test('source settings preserve grants, require an explicit opt-in and persist the classifier limits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ds-classification-settings-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  const instanceId = 'private'
  const receivers = ['github', 'feishu', 'im'].map(kind => {
    const sourceInstanceId = `${kind}:fixture`
    const engine = new Engine(storage, instanceId, { kind, sourceInstanceId, actorId: 'receiver', allowedActorIds: ['receiver'],
      allowedThreadIds: ['room'], versionOrder: 'sequence',
      intake: { mode: kind === 'im' ? 'off' : 'auto', maxBatchSize: 5, maxAttempts: 2, timeoutMs: 1000,
        allowedRequesterIds: ['alice'], allowedBotActorIds: ['checks'], selfActorIds: ['self'], rules: [] } })
    return { kind, sourceInstanceId, engine }
  })
  t.after(async () => {
    for (const { engine } of receivers) await engine.shutdown()
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  const settings = new SourceClassificationSettings(instanceId, receivers)
  const list = async () => (await settings.dispatch('source-classification', { instanceId })).items
  const initial = await list()
  assert.deepEqual(initial.map(item => [item.mode, item.ruleIds]), [['off', []], ['off', []], ['off', []]])
  const save = payload => settings.dispatch('source-classification-save', payload)
  const request = { instanceId, commandId: 'enable', sourceInstanceId: initial[1].sourceInstanceId,
    expectedRevision: initial[1].revision, mode: 'observe', classificationPrompt: 'Only unresolved incidents.',
    maxBatchSize: 3, classificationMaxTokens: 512 }
  await assert.rejects(save({ ...request, allowedRequesterIds: ['mallory'] }), { code: 'INVALID_INPUT' })
  await assert.rejects(save({ ...request, sourceInstanceId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(save({ ...request, instanceId: 'other' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  for (const invalid of [{ maxBatchSize: 21 }, { classificationMaxTokens: 0 }, { classificationMaxTokens: 8193 },
    { classificationPrompt: ' ' }, { classificationPrompt: '同'.repeat(1400) }]) {
    await assert.rejects(save({ ...request, ...invalid }), { code: 'INVALID_CONFIG' })
  }
  const saved = await save(request)
  assert.deepEqual(await save(request), saved)
  await assert.rejects(save({ ...request, mode: 'auto' }), { code: 'IDENTITY_CONFLICT' })
  await assert.rejects(save({ ...request, commandId: 'stale' }), { code: 'POLICY_REVISION_CONFLICT' })
  const current = await list()
  assert.deepEqual(current, [initial[0], saved, initial[2]])
  assert.deepEqual([saved.mode, saved.maxBatchSize, saved.classificationMaxTokens, saved.classificationPrompt],
    ['observe', 3, 512, request.classificationPrompt])
  const { policy } = await receivers[1].engine.getIntakePolicy()
  assert.deepEqual(policy.rules, [{ id: 'feishu-context', mode: 'inferred', actorKinds: ['human'], addressing: ['ambient'] }])
  assert.deepEqual([policy.allowedRequesterIds, policy.allowedBotActorIds, policy.selfActorIds], [['alice'], ['checks'], ['self']])
  assert.deepEqual(await settings.dispatch('source-classification-history', { instanceId, sourceInstanceId: saved.sourceInstanceId }), { items: [] })
  await assert.rejects(settings.dispatch('source-classification-history', { instanceId, sourceInstanceId: saved.sourceInstanceId,
    threadId: 'foreign' }), { code: 'SOURCE_SCOPE_DENIED' })
})
