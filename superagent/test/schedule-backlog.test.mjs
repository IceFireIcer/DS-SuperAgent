import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ ProductSchedules, scheduledOccurrenceKey }, { CoreError }] = await reviewSources('product-schedules', 'model')

test('two pollers recover only current backlog past the first thousand historical observations', async () => {
  const storage = memoryStorage()
  const instanceId = 'instance'
  const now = 2_000_000_000_000
  const workspaceId = 'workspace-missing'
  const delivered = []
  let directory = false
  const open = () => new ProductSchedules(storage, instanceId, 'actor', async () => {}, async (rule, occurrence) => {
    if (rule.target.kind === 'main' && !directory) throw new CoreError('AUTOMATION_DIRECTORY_REQUIRED', 'No directory.')
    delivered.push([rule.ruleId, occurrence.dueAt])
    return { status: 'accepted', eventId: 'event-' + rule.ruleId + '-' + occurrence.dueAt }
  }, () => now)
  await storage.transaction(instanceId, tx => tx.insert('workspace-registry', workspaceId, { id: workspaceId, projectIds: [] }))
  const schedules = open()
  const targets = [{ kind: 'main', workspaceId }, { kind: 'proactive', workspaceId }]
  const rules = await Promise.all(targets.map(target => schedules.create({ instanceId, target, commandId: target.kind,
    title: 'Nightly review', text: 'Review the project.', when: { kind: 'every', minutes: 1 }, timezone: 'UTC' })))
  await storage.transaction(instanceId, async tx => {
    for (const { ruleId } of rules) {
      for (let index = 1001; index > 0; index--) {
        const dueAt = now - index * 60_000
        await tx.insert('product-schedule-occurrence', scheduledOccurrenceKey(ruleId, dueAt), { ruleId, dueAt,
          status: 'accepted', eventId: 'old-' + index, attempts: 1, ticketIds: [], updatedAt: dueAt })
      }
    }
  })
  const due = rules[0].nextAt
  await Promise.all([schedules.tick(due), open().tick(due)])
  assert.deepEqual(delivered, [[rules[1].ruleId, due]])
  const request = { instanceId, ruleId: rules[0].ruleId }
  const waiting = await schedules.get(request)
  assert.equal(waiting.occurrences.at(-1).status, 'waiting')
  assert.equal(waiting.occurrences.at(-1).reason, 'AUTOMATION_DIRECTORY_REQUIRED')
  assert.equal(waiting.historyTruncated, true)
  assert.equal(waiting.occurrences.length, 1000)
  directory = true
  await Promise.all([open().tick(due), open().tick(due)])
  await schedules.tick(due)
  assert.deepEqual(delivered, [[rules[1].ruleId, due], [rules[0].ruleId, due]])
  assert.equal((await schedules.get(request)).occurrences.at(-1).status, 'accepted')
})
