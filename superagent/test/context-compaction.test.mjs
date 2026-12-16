import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SessionId } from '@deepseek-ai/dsh-session'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'
import { AuxiliaryModels } from '../dist/auxiliary-models.js'
import { ContextCompaction } from '../dist/context-compaction.js'
import { prepareNativeContext } from '../dist/context-window.js'
import { NativeSessions } from '../dist/native-sessions.js'
import { SqliteStorage } from '../dist/storage.js'
import { lastUserText } from './input-support.mjs'

const roles = ['main', 'router', 'worker']
const instanceId = 'checkpoint-test'
const facts = {
  originalGoal: 'Prepare a release report.', latestRequirement: 'Keep the corrected report local. Only draft the blue version.',
  constraints: ['Preserve every source file.'], permissions: ['Read only in workspace A.'],
  acceptanceCriteria: ['Validate the report title.'], unfinished: ['Check the draft.'], dependencies: ['ticket-17'],
  questions: ['Who reviews it?'], decisions: ['Use blue.'], rejected: ['Publish the red version.'],
  failedReasons: ['Source file missing.'], files: ['report.md'], evidence: ['report-2'], deliverables: ['local-draft-3'],
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), '.dsh-test-context-compaction-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  const calls = []
  const summaries = []
  const policy = { allowed: true, current: true, answer: '[1]' }
  const native = await nativeContext(join(root, 'sessions'), async function* (options) {
    const text = lastUserText(options)
    if (options.model === 'summarizer') {
      if (text.startsWith('Summarize in one short')) {
        yield* textResponse('Tuesday is the day for the violet banner.')
        return
      }
      summaries.push(text)
      await policy.onSummary?.(options)
      yield* textResponse(policy.answer, { inputTokens: 20, outputTokens: 3, totalTokens: 23 })
      return
    }
    calls.push(options)
    yield* textResponse(text === facts.originalGoal ? 'OBSOLETE MODEL PROPOSAL. '.repeat(300) : 'Draft checked.')
  })
  const route = role => ({ provider: 'mock', model: role })
  const sessions = new NativeSessions(native, { main: route('main'), router: route('router'), worker: route('worker') })
  t.after(async () => {
    await sessions.close()
    await native.fiber.dispose()
    await storage.close()
    await rm(root, { recursive: true, force: true })
  })
  const models = new AuxiliaryModels(storage, instanceId, native)
  const save = (enabled, expectedRevision) => models.configure({ instanceId, commandId: `summary-${expectedRevision}`,
    purpose: 'summary', expectedRevision, enabled, ...route('summarizer'), scopes: roles })
  await save(true, 0)
  await models.dispatch('auxiliary-model-check', { instanceId, purpose: 'summary', expectedRevision: 1 })
  const compaction = new ContextCompaction(storage, instanceId, models)
  const options = (role, sessionId, events = []) => ({ role, sessionId, windowTokens: 4096, usedTokens: 3700,
    text: facts.latestRequirement, tools: [], compaction, checkpoint: {
      generation: 2, directionVersion: 3, facts, events, process: ['Repeated trace.', 'Verified line count.', facts.rejected[0]],
      allowForward: true, isCurrent: () => policy.current,
      canForward: (_tx, target) => policy.allowed && target.scope === role && target.model === 'summarizer',
    } })
  const resume = sessionId => native.agents.resume({ resumeSessionId: SessionId(sessionId) })
  return { storage, calls, summaries, native, sessions, options, resume, policy, save, models }
}

test('all three roles replace only settled history, keep new directions and retain the original DSH log', async t => {
  const { storage, calls, summaries, native, sessions, options, resume } = await fixture(t)
  for (const role of roles) {
    const sessionId = `checkpoint-${role}`
    const request = { role, sessionId, tools: [] }
    await sessions.run({ ...request, text: facts.originalGoal })
    const events = await sessions.readSessionEvents(sessionId)
    const prepared = await prepareNativeContext(options(role, sessionId, events))
    assert.equal(prepared.forecast.compact, true)
    assert.equal(prepared.plan.exhausted, false)
    assert.equal(prepared.checkpoint.summaryStatus, 'summarized')
    assert.deepEqual(prepared.checkpoint.facts, facts)
    assert.deepEqual(prepared.checkpoint.summary, ['Verified line count.'])
    assert.match(summaries.at(-1), /Verified line count/u)
    assert.doesNotMatch(summaries.at(-1), /release report|workspace A|blue version|red version|report-2|OBSOLETE/u)
    const owner = await resume(sessionId)
    try {
      assert.equal(await prepared.applyCompaction(owner.agent), true)
      assert.ok(await native.sessions.flush(owner.agent.session))
    } finally { await owner.dispose() }
    await sessions.run({ ...request, text: facts.latestRequirement })
    const sent = calls.at(-1)
    assert.equal(lastUserText(sent), facts.latestRequirement)
    assert.equal(sent.model, role)
    const content = JSON.stringify(sent.messages)
    assert.doesNotMatch(content, /OBSOLETE MODEL PROPOSAL|Repeated trace/u)
    assert.match(content, /Verified line count/u)
    for (const value of Object.values(facts).flat()) assert.ok(content.includes(value), value)
    const history = await sessions.readSessionEvents(sessionId)
    assert.deepEqual(history.slice(0, events.length), events)
    const replaced = history.find(event => event.type === 'user/message' && event.surfaceOp?.op === 'replace')
    assert.equal(replaced.data.source.checkpointId, prepared.checkpoint.id)
    assert.ok(replaced.sourceEventSeqs.includes(events.find(event => event.type === 'assistant/message').seq))
    assert.ok(JSON.stringify(history).includes('OBSOLETE MODEL PROPOSAL'))
  }
  assert.equal(summaries.length, 3)
  const usage = await storage.transaction(instanceId, tx => tx.list('auxiliary-usage', 10))
  assert.equal(usage.filter(entry => entry.purpose === 'summary' && entry.lane === 'background').length, 3)
})

test('disabled, unapproved, revoked, incompatible and timed-out summaries leave a local checkpoint', async t => {
  const { options, summaries, policy, save } = await fixture(t)
  const prepare = async (id, change = {}) => {
    const input = { ...options('worker', id), usedTokens: 3280 }
    Object.assign(input.checkpoint, change)
    const { checkpoint, applyCompaction } = await prepareNativeContext(input)
    assert.deepEqual(checkpoint.facts, facts)
    assert.equal(checkpoint.summary, undefined)
    assert.equal(applyCompaction, undefined)
    return checkpoint.summaryStatus
  }
  assert.equal(await prepare('private', { allowForward: false }), 'local')
  policy.allowed = false
  assert.equal(await prepare('revoked'), 'revoked')
  assert.equal(summaries.length, 0)
  policy.allowed = true
  policy.answer = '{"permissions":["publish"],"latestRequirement":"restore red"}'
  assert.equal(await prepare('incompatible'), 'incompatible')
  policy.answer = '[1]'
  policy.onSummary = () => { policy.allowed = false }
  assert.equal(await prepare('revoked-during-send'), 'revoked')
  policy.allowed = true
  policy.onSummary = options => delay(2000, undefined, { signal: options.signal })
  assert.equal(await prepare('timeout', { timeoutMs: 30 }), 'timeout')
  policy.onSummary = undefined
  await save(false, 1)
  assert.equal(await prepare('off'), 'unavailable')
  assert.equal(summaries.length, 3)
})

test('a superseded asynchronous summary cannot replace a newer checkpoint or change authority', async t => {
  const { options, storage, policy, summaries } = await fixture(t)
  const old = { ...options('router', 'stale'), usedTokens: 3300 }
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  policy.onSummary = () => { entered.resolve(); return release.promise }
  const first = prepareNativeContext(old)
  const newer = { ...old, text: 'Cancel publishing.', checkpoint: { ...old.checkpoint,
    facts: { ...facts, latestRequirement: 'Cancel publishing.' }, allowForward: false, directionVersion: 4 } }
  try {
    await entered.promise
    const current = await prepareNativeContext(newer)
    assert.equal(current.checkpoint.directionVersion, 4)
    assert.equal((await prepareNativeContext(newer)).checkpoint.id, current.checkpoint.id)
  } finally { release.resolve() }
  await assert.rejects(first, { code: 'CONTEXT_CHECKPOINT_STALE' })
  await assert.rejects(prepareNativeContext(old), { code: 'CONTEXT_CHECKPOINT_STALE' })
  const records = await storage.transaction(instanceId, tx => tx.list('context-checkpoint', 10))
  assert.equal(records.length, 1)
  assert.equal(records[0].facts.latestRequirement, 'Cancel publishing.')
  assert.equal(records[0].summary, undefined)
  assert.equal(summaries.length, 1)
})

test('a replacement approval cannot reuse or commit the prior summary at the same revision', async t => {
  const { models, options, sessions, resume, summaries } = await fixture(t)
  const sessionId = 'summary-recheck'
  await sessions.run({ sessionId, role: 'main', tools: [], text: facts.originalGoal })
  const input = options('main', sessionId, await sessions.readSessionEvents(sessionId))
  const pending = await prepareNativeContext(input)
  assert.equal(pending.checkpoint.summaryStatus, 'summarized')
  await models.dispatch('auxiliary-model-check', { instanceId, purpose: 'summary', expectedRevision: 1 })
  const recovered = await prepareNativeContext(input)
  assert.equal(recovered.checkpoint.summaryStatus, 'revoked')
  assert.equal(recovered.checkpoint.summary, undefined)
  assert.equal(summaries.length, 1)
  const owner = await resume(sessionId)
  try { assert.equal(await pending.applyCompaction(owner.agent), true) } finally { await owner.dispose() }
  const entry = (await sessions.readSessionEvents(sessionId)).find(event => event.surfaceOp?.op === 'replace')
  assert.ok(JSON.stringify(entry.data).includes(facts.latestRequirement))
  assert.doesNotMatch(JSON.stringify(entry.data), /Verified line count/u)
})

test('revocation between preparation and idle commit keeps the Session log intact', async t => {
  const { options, policy, sessions, resume } = await fixture(t)
  const sessionId = 'withdrawn'
  await sessions.run({ sessionId, role: 'main', tools: [], text: facts.originalGoal })
  const input = options('main', sessionId, await sessions.readSessionEvents(sessionId))
  const prepared = await prepareNativeContext(input)
  policy.current = false
  const owner = await resume(sessionId)
  try {
    const previous = [...owner.agent.session.surface.nodes]
    await assert.rejects(prepared.applyCompaction(owner.agent), { code: 'CONTEXT_CHECKPOINT_STALE' })
    assert.deepEqual(owner.agent.session.surface.nodes, previous)
  } finally { await owner.dispose() }
})
