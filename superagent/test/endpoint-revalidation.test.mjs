import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryStorage } from './fixtures/memory-storage.mjs'
import { reviewSources } from './preparation-review-sources.mjs'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'

const [{ AuxiliaryModels }, { RoleConfigStore, effectiveMainModel }, { NativeSessions }, { mountSessionPersistence }] =
  await reviewSources('auxiliary-models', 'config', 'native-sessions', 'session-persistence')
const instanceId = 'reviewed-destinations'
const model = id => ({ provider: 'mock', model: id })
const role = id => ({ name: id, model: model(id), instructions: '', skills: [] })

test('classification follows the newly checked Main while an independent summary stays pinned and rejects a revoked late result', async t => {
  const storage = memoryStorage()
  const endpointKey = 'DS_SUPERAGENT_TEST_AUXILIARY_DESTINATION'
  const old = process.env[endpointKey]
  t.after(() => { if (old === undefined) delete process.env[endpointKey]; else process.env[endpointKey] = old })
  process.env[endpointKey] = 'https://first.example.invalid'
  const roles = { main: role('main'), router: { ...role('router'), modelSource: 'main' }, worker: role('worker') }
  const settings = new RoleConfigStore(storage, instanceId, roles)
  const calls = []
  let allowed = true
  const llm = {
    listProviders: () => [{ id: 'mock' }],
    listModels: async () => ['main', 'next', 'summary'].map(id => ({ id })),
    listConfigurableProviders: () => [{ provider: 'mock', settingsNs: 'fixture', baseURLEnv: [endpointKey] }],
    async prepareCall(config) {
      return { config, async *stream({ messages }) {
        const text = messages.at(-1).content[0].text
        calls.push([config.model, text])
        if (text === 'revoked in flight') allowed = false
        yield* textResponse(text.startsWith('Classify') ? '{"kind":"request"}' : 'The team picked violet on Tuesday.')
      } }
    },
  }
  const auxiliary = new AuxiliaryModels(storage, instanceId, { get: name => name === 'llm' ? llm : undefined }, undefined,
    tx => effectiveMainModel(tx, roles.main.model))
  const check = (purpose, expectedRevision) => auxiliary.dispatch('auxiliary-model-check', { instanceId, purpose, expectedRevision })
  for (const purpose of ['classification', 'summary']) {
    await auxiliary.configure({ instanceId, purpose, commandId: purpose, expectedRevision: 0, enabled: true,
      ...(purpose === 'classification' ? { source: 'main', scopes: ['desktop'] } : { source: 'custom', ...model('summary'), scopes: ['main'] }) })
    await check(purpose, 1)
  }
  await storage.transaction(instanceId, tx => settings.write(tx, 1, { ...roles, main: role('next') }))
  const next = await auxiliary.dispatch('auxiliary-models', { instanceId })
  assert.deepEqual(next.items.map(row => [row.purpose, row.model, row.status]), [
    ['classification', 'next', 'unchecked'], ['summary', 'summary', 'ready'],
  ])
  const input = { purpose: 'classification', scope: 'desktop', allowForward: true, maxTokens: 32, lane: 'foreground',
    canForward: () => allowed, text: 'only after verification' }
  await assert.rejects(auxiliary.send(input), { code: 'AUXILIARY_UNCHECKED' })
  assert.equal(calls.length, 2)
  await check('classification', 2)
  await auxiliary.send(input)
  assert.deepEqual(calls.at(-1), ['next', input.text])
  await assert.rejects(auxiliary.send({ ...input, purpose: 'summary', scope: 'main', text: 'revoked in flight' }), { code: 'AUXILIARY_REVOKED' })
  allowed = true
  process.env[endpointKey] = 'https://second.example.invalid'
  await assert.rejects(auxiliary.send({ ...input, purpose: 'summary', scope: 'main', text: 'private summary' }), { code: 'AUXILIARY_UNCHECKED' })
  assert.equal(calls.some(row => row[1] === 'private summary'), false)
})

test('the live role grant is checked again after tool execution before its result reaches another model request', async t => {
  const calls = []
  const sessionsData = memoryStorage()
  let permitted = true
  const native = await nativeContext(undefined, function* (options) {
    calls.push(JSON.stringify(options.messages))
    if (calls.length === 1) yield* toolResponse('review', {})
    else yield* textResponse('Unexpected reply.')
  }, { persistence: ctx => mountSessionPersistence(ctx, sessionsData, 'roles') })
  const sessions = new NativeSessions(native, { main: model('main'), router: model('router'), worker: model('worker'), mainCwd: process.cwd() })
  t.after(async () => { await sessions.close(); await native.fiber.dispose() })
  await assert.rejects(sessions.run({ sessionId: 'review-session', role: 'worker', text: 'Check evidence.', tools: [{ name: 'review',
    description: 'Read the current result.', parameters: {}, async execute() { permitted = false; return 'late protected result' } }],
    revalidate: async () => { if (!permitted) throw new Error('Revoked grant.') } }), /Revoked grant/u)
  assert.equal(calls.length, 1)
  assert.equal(calls.some(row => row.includes('late protected result')), false)
})
