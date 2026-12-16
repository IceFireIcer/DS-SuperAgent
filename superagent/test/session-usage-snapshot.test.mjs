import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { NativeSessions } from '../dist/index.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

test('usage snapshots preserve provider reports, exact sequence attribution and per-Session event budgets', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-usage-session-'))
  let native
  let sessions
  t.after(async () => {
    await sessions?.close()
    await native?.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  native = await nativeContext(join(directory, 'sessions'), function* () {
    yield* textResponse('A verified mock response.', { inputTokens: 11, outputTokens: 3, totalTokens: 14 })
  })
  sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  await sessions.run({ sessionId: 'usage-main', role: 'main', messageId: 'usage-input', text: 'Summarize usage.', tools: [] })
  const history = await sessions.readSession('usage-main', { limit: 100 })
  const usageEvent = history.events.find(event => event.type === 'assistant/message'
    && event.data?.usage?.inputTokens === 11)
  assert.ok(usageEvent, JSON.stringify(history.events.map(event => event.type)))

  const range = { id: 'work-turn', startSeq: Number(usageEvent.seq), endSeq: Number(usageEvent.seq) }
  const complete = await sessions.readUsageSnapshot('usage-main', { ranges: [range] })
  assert.equal(complete.status, 'available')
  assert.equal(complete.usage.reportedCalls, 1)
  assert.equal(complete.usage.totalTokens, 14)
  assert.equal(complete.ranges[0].usage.totalTokens, 14)
  assert.equal(complete.ranges[0].usage.calls, 1)
  assert.equal(complete.calls, undefined)
  const detail = await sessions.readUsageSnapshot('usage-main', { ranges: [range], calls: true })
  assert.equal(detail.calls.length, 1)
  const [call] = detail.calls
  assert.equal(call.seq, range.startSeq)
  assert.equal(call.at, usageEvent.time)
  assert.equal(call.rangeId, range.id)
  assert.equal(call.messageId, 'usage-input')
  assert.equal(call.provider, 'mock')
  assert.equal(call.model, 'main')
  assert.deepEqual(call.usage, complete.usage)
  assert.doesNotMatch(JSON.stringify(detail.calls), /Summarize usage|verified mock response/u)
  const overlap = await sessions.readUsageSnapshot('usage-main', { calls: true, ranges: [range, { ...range, id: 'another-work' }] })
  assert.equal(overlap.calls[0].rangeId, undefined)
  assert.equal(overlap.usage.calls, 1)
  assert.deepEqual(overlap.ranges.map(row => row.usage.calls), [0, 0])
  const hourly = await sessions.readUsageSnapshot('usage-main', { hourly: true })
  assert.equal(hourly.buckets.length, 1)
  assert.equal(hourly.buckets[0].at, Math.floor(usageEvent.time / 3_600_000) * 3_600_000)
  assert.equal(hourly.buckets[0].model, 'main')
  assert.equal(hourly.buckets[0].usage.totalTokens, 14)

  const bounded = await sessions.readUsageSnapshot('usage-main', { maxEvents: 1, ranges: [range], calls: true })
  assert.equal(bounded.status, 'over-budget')
  assert.equal(bounded.usage.calls, 0)
  assert.equal(bounded.eventCount > 1, true)
  assert.equal(bounded.calls?.length ?? 0, 0)
})

test('a native rollover excludes inherited usage and preserves an unmetered retry as a distinct call', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-superagent-usage-fork-'))
  let native, sessions
  t.after(async () => {
    await sessions?.close()
    await native?.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  let attempts = 0
  native = await nativeContext(join(directory, 'sessions'), function* () {
    attempts++
    for (const event of textResponse('Same answer.', attempts === 2 ? undefined : { inputTokens: 7, outputTokens: 4, totalTokens: 11 })) {
      if (attempts === 1 && event.type === 'finish') yield { type: 'finish', reason: { kind: 'max-tokens' } }
      else yield event
    }
  })
  sessions = new NativeSessions(native, { main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  const request = { role: 'worker', text: 'Check this work.', tools: [] }
  const parent = await sessions.run({ ...request, sessionId: 'usage-worker', messageId: 'first' })
  assert.ok(parent.forkedSessionId)
  const sessionId = parent.forkedSessionId
  await sessions.run({ ...request, sessionId, messageId: 'retry' })
  await sessions.run({ ...request, sessionId, messageId: 'again' })
  const first = await sessions.readUsageSnapshot(parent.sessionId, { calls: true })
  const child = await sessions.readUsageSnapshot(sessionId, { calls: true })
  assert.equal(first.usage.totalTokens, 11)
  assert.equal(child.usage.totalTokens, 11)
  assert.equal(child.usage.calls, 2)
  assert.equal(child.usage.reportedCalls, 1)
  assert.deepEqual(child.calls.map(call => [call.messageId, call.usage.calls, call.usage.reportedCalls]),
    [['retry', 1, 0], ['again', 1, 1]])
  assert.deepEqual((await sessions.readUsageSnapshot(sessionId, { calls: true })).calls, child.calls)
})
