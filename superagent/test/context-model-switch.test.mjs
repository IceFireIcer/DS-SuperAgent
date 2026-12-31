import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { reviewSources } from './preparation-review-sources.mjs'
import { lastUserText, completedToolCount } from './input-support.mjs'

const [{ NativeSessions }, { ContextCompaction }, { ContextEvidence }, { contextEndpoint }, { estimateContextTokens },
  { mountSessionPersistence }, { OperationPolicy }, { AuxiliaryModels }, { Engine }, { effectiveMainModel },
  { ProductMemory, memoryToolsFor }, { ProductWorkspaces }, { LocalEnvironment }] = await reviewSources(
  'native-sessions', 'context-compaction', 'context-evidence', 'role-context', 'context-window',
  'session-persistence', 'operation-policy', 'auxiliary-models', 'engine', 'config', 'product-memory', 'product-workspaces', 'local-environment')

const instanceId = 'model-switch'
const first = { provider: 'mock', model: 'wide' }
const small = { provider: 'mock', model: 'small' }
const remote = { provider: 'second', model: 'small' }
const profile = model => ({ name: 'Main', model, instructions: '', skills: [] })
const denied = { code: 'CONTEXT_TRANSFER_DENIED' }

// Use the product persistence adapter, including cold reads and writer leases, entirely in memory.
function storageFixture() {
  const instances = new Map()
  let tail = Promise.resolve()
  return {
    transaction(id, operation) {
      const result = tail.then(async () => {
        const draft = structuredClone(instances.get(id) ?? new Map())
        function table(kind) {
          if (!draft.has(kind)) draft.set(kind, new Map())
          return draft.get(kind)
        }
        const value = await operation({
          instanceId: id,
          async get(kind, key) { return structuredClone(table(kind).get(key)) },
          async insert(kind, key, item) {
            assert.equal(table(kind).has(key), false)
            table(kind).set(key, structuredClone(item))
          },
          async replace(kind, key, item) {
            if (!table(kind).has(key)) return false
            table(kind).set(key, structuredClone(item))
            return true
          },
          async remove(kind, key) { return table(kind).delete(key) },
          async scan(kind, { after = '', limit }) {
            const keys = [...table(kind).keys()].filter(key => key > after).sort()
            const items = keys.slice(0, limit).map(key => ({ id: key, value: structuredClone(table(kind).get(key)) }))
            return { items, ...(keys.length > limit ? { cursor: items.at(-1).id } : {}) }
          },
          async list(kind, limit) { return (await this.scan(kind, { limit })).items.map(item => item.value) },
        })
        instances.set(id, draft)
        return value
      })
      tail = result.catch(() => {})
      return result
    },
    async close() {},
  }
}

async function fixture(t, respond = () => textResponse('Recorded.')) {
  const storage = storageFixture()
  const calls = []
  const state = { baseURL: 'https://first.invalid/v1', window: 4096 }
  function capture(options) {
    calls.push({ provider: options.provider, model: options.model, maxTokens: options.maxTokens,
      messages: options.messages, system: options.system, tools: options.tools, endpoint: state.baseURL })
    return respond(options)
  }
  const native = await nativeContext(undefined, capture, {
    persistence: ctx => mountSessionPersistence(ctx, storage, 'context-switch'),
  })
  class SecondAdapter extends LlmAdapter {
    async *stream(options) { yield* capture(options) }
  }
  native.llm.registerAdapter(['second'], new SecondAdapter())
  native.llm.listConfigurableProviders = () => [{ provider: 'second', settingsNs: 'fixture', settingsPath: ['gateway'] }]
  native.provide('settings', { describe({ redactSecrets }) {
    assert.equal(redactSecrets, true)
    return [{ ns: 'fixture', value: { gateway: { baseURL: state.baseURL } } }]
  } })
  native.llm.resolveModelInfo = async (provider, id) => ({ provider, id, name: id,
    inputModalities: id === 'wide' ? ['text', 'image'] : ['text'], defaultMaxTokens: id === 'wide' ? 4096 : 300,
    context: { contextWindow: id === 'wide' ? 32768 : state.window } })
  const auxiliary = new AuxiliaryModels(storage, instanceId, native, undefined, tx => effectiveMainModel(tx, first))
  const adapters = []
  function open(route = first) {
    const sessions = new NativeSessions(native, { main: route, router: route, worker: route, followMain: { worker: true, router: true } })
    sessions.configureCompaction(new ContextCompaction(storage, instanceId, auxiliary))
    adapters.push(sessions)
    return sessions
  }
  t.after(async () => {
    for (const sessions of adapters) await sessions.close()
    await native.fiber.dispose()
  })
  const policy = new OperationPolicy(storage, instanceId)
  const grant = (action, provider = 'second') => policy.dispatch('operation-policy-save', {
    instanceId, commandId: 'grant-' + action, expectedRevision: 0, level: 'global', capability: 'model-context',
    resource: contextEndpoint(native, provider), action, decision: 'allow', enabled: true,
  })
  const evidence = (role, sessionId) => new ContextEvidence(storage, instanceId).bind({ role, sessionId }, () => true)
  return { sessions: open(), native, open, calls, grant, policy, state, storage, auxiliary, evidence }
}

const address = { instanceId, conversationId: 'main' }
const source = { sourceInstanceId: 'product-desktop', actorId: 'user', allowedActorIds: ['user'] }

test('Engine Main settings revalidate followers and stop private history before a provider switch', async t => {
  const { sessions, storage, calls, auxiliary } = await fixture(t, options => {
    if (lastUserText(options).startsWith('Classify')) return textResponse('{"kind":"request"}')
    if (lastUserText(options).startsWith('Summarize')) return textResponse('Tuesday violet')
    return textResponse('Private reconstructable answer')
  })
  const engine = new Engine(storage, instanceId, source, {}, sessions)
  try {
    await engine.acquireHost()
    await engine.openMain(address)
    for (const purpose of ['summary', 'classification']) {
      await auxiliary.configure({ instanceId, commandId: purpose, purpose, enabled: true, expectedRevision: 0,
        source: 'main', scopes: [purpose === 'summary' ? 'main' : 'desktop'] })
      await auxiliary.dispatch('auxiliary-model-check', { instanceId, purpose, expectedRevision: 1 })
    }
    const send = (commandId, text) => engine.sendMainMessage({ ...address, commandId, text })
    assert.equal((await send('one', 'Private original requirement')).status, 'completed')
    const { revision, roles } = await engine.getRoleConfig()
    const next = await engine.updateRoleConfig({ commandId: 'switch', expectedRevision: revision,
      roles: { ...roles, main: profile(remote), worker: { ...roles.worker, modelSource: 'custom' } } })
    assert.deepEqual(next.roles.router.model, remote)
    assert.deepEqual(next.roles.worker.model, first)
    const settings = await auxiliary.dispatch('auxiliary-models', { instanceId })
    assert.deepEqual(settings.items.map(item => item.status), ['unchecked', 'unchecked'])
    await assert.rejects(send('two', 'Continue with the same context.'), denied)
    assert.equal(calls.filter(call => call.provider === 'second').length, 0)
    assert.ok(calls.some(call => lastUserText(call) === 'Private original requirement'))
  } finally { await engine.shutdown() }
})

test('a checked auxiliary endpoint cannot receive process notes or a reconstructable summary without a transfer grant', async t => {
  const { sessions, auxiliary, calls, evidence, storage, grant } = await fixture(t, options => {
    if (options.provider === 'second') return textResponse('Tuesday violet')
    return textResponse(options.model === 'wide' ? 'PRIVATE DERIVATIVE '.repeat(800) : 'Checked.')
  })
  await auxiliary.configure({ instanceId, commandId: 'summary', purpose: 'summary', enabled: true,
    expectedRevision: 0, ...remote, scopes: ['main'] })
  await auxiliary.dispatch('auxiliary-model-check', { instanceId, purpose: 'summary', expectedRevision: 1 })
  const turn = { role: 'main', sessionId: 'private', evidence: evidence('main', 'private'), tools: [] }
  await sessions.run({ ...turn, text: 'PRIVATE ORIGINAL' })
  await grant('history')
  sessions.setMainProfile(profile(small))
  await sessions.run({ ...turn, text: 'Keep the corrected requirement.',
    checkpoint: { process: ['PRIVATE DERIVATIVE'], facts: { constraints: ['Read only'] } } })
  const [saved] = await storage.transaction(instanceId, tx => tx.list('context-checkpoint', 1))
  assert.equal(saved.summaryStatus, 'revoked')
  assert.match(JSON.stringify(calls.at(-1).messages), /Read only/u)
  assert.doesNotMatch(JSON.stringify(calls.at(-1).messages), /PRIVATE DERIVATIVE/u)
  const sent = calls.filter(call => call.provider === 'second')
  assert.equal(sent.length, 1)
  assert.match(lastUserText(sent[0]), /^Summarize/u)
  assert.doesNotMatch(JSON.stringify(sent), /PRIVATE/u)
  assert.equal(calls.at(-1).model, 'small')
})

test('all roles rebuild tool history within the smaller window with current facts and original local evidence', async t => {
  const { sessions, calls, evidence } = await fixture(t, options => {
    if (options.model === 'wide' && !completedToolCount(options)) return toolResponse('verify', {}, 'old-call')
    return textResponse(options.model === 'wide' ? 'Obsolete reasoning. '.repeat(700) : 'OK', { inputTokens: 30, outputTokens: 2, totalTokens: 32 })
  })
  const facts = { permissions: ['Read only'], acceptanceCriteria: ['Check totals'], dependencies: ['ticket-7'],
    questions: ['Which revision?'], failedReasons: ['Missing row'], deliverables: ['result.txt'] }
  const tool = { name: 'verify', description: 'Verify rows.', parameters: {}, execute: async () => 'OLD TOOL OUTPUT' }
  for (const role of ['main', 'router', 'worker']) {
    sessions.setMainProfile(profile(first))
    const turn = { role, sessionId: role, evidence: evidence(role, role),
      ...(role === 'main' ? {} : { profile: { ...profile(first), modelSource: 'main' } }) }
    await sessions.run({ ...turn, text: 'Original goal', tools: [tool] })
    sessions.setMainProfile(profile(small))
    await sessions.run({ ...turn, text: 'Newest direction', checkpoint: { facts }, tools: [] })
    const sent = calls.at(-1)
    assert.equal(sent.model, 'small')
    assert.equal(sent.maxTokens, 300)
    assert.ok(estimateContextTokens(JSON.stringify([sent.messages, sent.tools])) + sent.maxTokens <= 4096)
    const payload = JSON.stringify(sent.messages)
    assert.doesNotMatch(payload, /old-call|OLD TOOL OUTPUT|Obsolete reasoning/u)
    for (const value of ['Original goal', 'Newest direction', ...Object.values(facts).flat()]) assert.ok(payload.includes(value), value)
    assert.match(JSON.stringify(await sessions.readSessionEvents(role)), /OLD TOOL OUTPUT/u)
  }
})

test('a restarted session requires destination-specific grants and rejects a changed URL with the same provider and model', async t => {
  const { sessions, calls, open, grant, state } = await fixture(t)
  const turn = { role: 'main', sessionId: 'retained', tools: [], text: 'Private source material', injections: ['RECALL PREVIEW'] }
  await sessions.run(turn)
  await sessions.close()
  const resumed = open(remote)
  const next = { role: 'main', sessionId: 'retained', tools: [], text: 'Continue.' }
  await assert.rejects(resumed.run(next), denied)
  await grant('history')
  await assert.rejects(resumed.run(next), /permission for memory/u)
  assert.equal(calls.length, 1)
  await grant('memory')
  await resumed.run(next)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].provider, 'second')
  assert.match(JSON.stringify(calls[1].messages), /Private source material/u)
  state.baseURL = 'https://replacement.invalid/v1'
  await assert.rejects(resumed.run(next), denied)
  assert.equal(calls.length, 2)
})

test('the same provider and model rebuild once when their URL changes and retain new authorized tools on restart', async t => {
  const { open, calls, state, grant, evidence } = await fixture(t, options => {
    const text = lastUserText(options)
    if (!completedToolCount(options) && text === 'Check the original endpoint.') return toolResponse('inspect', {}, 'old-endpoint')
    if (!completedToolCount(options) && text === 'Check the new endpoint.') return toolResponse('inspect', {}, 'new-endpoint')
    return textResponse('Checked.')
  })
  const turn = { role: 'main', sessionId: 'same-model', evidence: evidence('main', 'same-model'),
    tools: [{ name: 'inspect', description: 'Check this endpoint.', parameters: {}, execute: async () => state.baseURL }] }
  const original = open(remote)
  const firstURL = state.baseURL
  await original.run({ ...turn, text: 'Check the original endpoint.' })
  assert.equal(calls.length, 2)
  assert.ok(JSON.stringify(calls[1].messages).includes(firstURL))
  await original.close()
  state.baseURL = 'https://replacement.invalid/v1'
  const next = open(remote)
  const request = { ...turn, text: 'Check the new endpoint.' }
  await assert.rejects(next.run(request), denied)
  assert.equal(calls.length, 2)
  await grant('*')
  await next.run(request)
  assert.equal(calls.length, 4)
  assert.ok(calls.slice(2).every(call => call.endpoint === state.baseURL && call.provider === remote.provider && call.model === remote.model))
  assert.doesNotMatch(JSON.stringify(calls.slice(2)), /old-endpoint|first[.]invalid/u)
  assert.match(JSON.stringify(calls.at(-1).messages), /new-endpoint/u)
  await next.close()
  await open(remote).run({ ...turn, text: 'Continue the authorized review.' })
  assert.equal(calls.length, 5)
  assert.match(JSON.stringify(calls.at(-1).messages), /new-endpoint/u)
  assert.doesNotMatch(JSON.stringify(calls.at(-1).messages), /old-endpoint|first[.]invalid/u)
})

test('history permission cannot forward checkpoint facts, tool output or attachments', async t => {
  const { sessions, calls, grant, evidence } = await fixture(t, options => {
    if (options.model === 'wide' && !completedToolCount(options)) return toolResponse('inspect', {}, 'previous-call')
    return textResponse('Done.')
  })
  const turn = { role: 'main', sessionId: 'evidence', evidence: evidence('main', 'evidence') }
  const tools = [{ name: 'inspect', description: 'Inspect.', parameters: {}, execute: async () => 'PRIVATE TOOL RESULT' }]
  await sessions.run({ ...turn, text: 'Original private task', tools })
  sessions.setMainProfile(profile(small))
  await sessions.run({ ...turn, text: 'Update', tools: [], checkpoint: { facts: { failedReasons: ['PRIVATE FAILURE'] } } })
  assert.match(JSON.stringify(calls.at(-1).messages), /PRIVATE FAILURE/u)
  sessions.setMainProfile(profile(remote))
  const next = { ...turn, text: 'Continue', tools: [] }
  await grant('history')
  await grant('tools')
  await assert.rejects(sessions.run(next), /permission for tool-results/u)
  await grant('tool-results')
  await assert.rejects(sessions.run(next), /permission for summary/u)
  await grant('summary')
  await assert.rejects(sessions.run({ ...next, content: [{ type: 'file', attachment: { attachmentId: 'private' } }] }), /permission for attachments/u)
  assert.equal(calls.filter(call => call.provider === 'second').length, 0)
})

test('revoking a transfer after preparation prevents the first adapter call on the new route', async t => {
  const { sessions, policy, grant, calls } = await fixture(t)
  const turn = { role: 'main', sessionId: 'revoked', tools: [], text: 'Private text' }
  await sessions.run(turn)
  sessions.setMainProfile(profile(remote))
  const rule = await grant('history')
  let delivered = false
  await assert.rejects(sessions.run({ ...turn, text: 'Continue', onDelivered: async () => {
    delivered = true
    await policy.dispatch('operation-policy-delete', { instanceId, id: rule.id, commandId: 'revoke', expectedRevision: rule.revision })
  } }), denied)
  assert.ok(delivered)
  assert.equal(calls.length, 1)
})

test('an admitted Main keeps its model revision and Router checks every batched source', async t => {
  const { sessions, calls, storage } = await fixture(t)
  sessions.setMainProfile(profile(small))
  await sessions.run({ role: 'main', sessionId: 'accepted', text: 'Accepted', profile: profile(first), tools: [] })
  assert.equal(calls[0].model, first.model)
  const queued = { role: 'router', sessionId: 'shared', tools: [], routerScope: 'same', coalesce: true }
  const results = await Promise.allSettled(['a', 'b'].map(projectId => sessions.run({ ...queued, text: projectId,
    usageScope: { ticketId: projectId, projectId } })))
  assert.ok(results.every(result => result.reason?.code === 'ROUTER_NOTICE_UNHANDLED'))
  assert.equal(calls.length, 2)
  const origins = await storage.transaction(instanceId, tx => tx.list('context-evidence', 20))
  const scopes = origins.flatMap(origin => origin.scopes ?? [])
  assert.deepEqual(scopes.map(scope => scope.projectId).filter(Boolean).sort(), ['a', 'b'])
})

test('a queued follower uses the latest route while an independent profile keeps its target', async t => {
  const { sessions, calls } = await fixture(t)
  const turn = { role: 'router', profile: { ...profile(first), modelSource: 'main' }, text: 'Plan', tools: [] }
  const queued = sessions.run({ ...turn, sessionId: 'queued', coalesce: true, routerScope: 'one' })
  sessions.setMainProfile(profile(small))
  await assert.rejects(queued, { code: 'ROUTER_NOTICE_UNHANDLED' })
  await sessions.run({ ...turn, sessionId: 'fixed', profile: { ...profile(first), modelSource: 'custom' } })
  assert.deepEqual(calls.map(call => call.model), ['small', 'wide'])
})

test('a queued Router notice keeps its source boundary and cannot merge with a new endpoint notice', async t => {
  const { sessions, calls } = await fixture(t)
  const queued = { role: 'router', sessionId: 'pending', tools: [], coalesce: true, routerScope: 'shared' }
  const pending = sessions.run({ ...queued, text: 'PRIVATE OLD NOTICE' })
  sessions.setMainProfile(profile(remote))
  const current = sessions.run({ ...queued, text: 'New notice' })
  await assert.rejects(pending, denied)
  await assert.rejects(current, { code: 'ROUTER_NOTICE_UNHANDLED' })
  assert.equal(calls.length, 1)
  assert.equal(lastUserText(calls[0]), 'New notice')
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE/u)
})

test('the first Worker request inherits the original Main materials through the accepted ticket', async t => {
  const { sessions, calls, storage, grant } = await fixture(t)
  await sessions.run({ role: 'main', sessionId: 'source', text: 'PRIVATE', injections: ['PRIVATE NOTE'], tools: [] })
  await storage.transaction(instanceId, async tx => {
    await tx.insert('work-ticket', 'ticket', { workBriefId: 'brief' })
    await tx.insert('work-brief', 'brief', { mainSessionId: 'source' })
  })
  sessions.setMainProfile(profile(remote))
  const next = { role: 'worker', sessionId: 'fresh-worker', text: 'PRIVATE DERIVATIVE', tools: [], usageScope: { ticketId: 'ticket' } }
  await assert.rejects(sessions.run(next), denied)
  await grant('history')
  await assert.rejects(sessions.run(next), /permission for memory/u)
  assert.equal(calls.length, 1)
  await grant('memory')
  await sessions.run(next)
  assert.equal(calls[1].provider, 'second')
  assert.equal(lastUserText(calls[1]), next.text)
})

test('a profile-free Router request uses the current source setting even if it matched Main at startup', async t => {
  const { sessions, calls } = await fixture(t)
  const custom = { ...profile(first), modelSource: 'custom' }
  sessions.setRoleInstructions(custom, custom)
  sessions.setMainProfile(profile(small))
  await sessions.run({ role: 'router', sessionId: 'custom', text: 'Route', tools: [] })
  sessions.setRoleInstructions({ ...custom, modelSource: 'main' }, custom)
  await sessions.run({ role: 'router', sessionId: 'follower', text: 'Route', tools: [] })
  assert.deepEqual(calls.map(call => call.model), ['wide', 'small'])
})

test('switching back restores the original session, required tools and readable evidence after a window refusal', async t => {
  const { sessions, calls, storage, evidence } = await fixture(t)
  const turn = { sessionId: 'resume', role: 'main', evidence: evidence('main', 'resume') }
  await sessions.run({ ...turn, text: 'Verify the original order.', tools: [] })
  const reference = await turn.evidence.store('Original verified item.', 'verify_rows')
  const verify = { name: 'verify_rows', description: 'Required column. '.repeat(900), parameters: {}, execute: async () => 'Verified.' }
  const request = { ...turn, text: 'Check the remaining rows.', tools: [verify],
    checkpoint: { facts: { evidence: [reference.id], constraints: ['Read only'] } } }
  sessions.setMainProfile(profile(small))
  let checkpointId
  await assert.rejects(sessions.run(request), error => {
    assert.equal(error.code, 'CONTEXT_WINDOW_EXHAUSTED')
    assert.match(error.message, /tool.*evidence/iu)
    checkpointId = error.checkpointId
    return !!checkpointId
  })
  assert.equal(calls.length, 1)
  const saved = await storage.transaction(instanceId, tx => tx.list('context-checkpoint', 10))
  assert.equal(saved.find(item => item.id === checkpointId).facts.latestRequirement, request.text)
  sessions.setMainProfile(profile(first))
  await sessions.run(request)
  const sent = calls.at(-1)
  assert.equal(sent.model, 'wide')
  assert.match(JSON.stringify(sent.messages), /Verify the original order/u)
  assert.equal(lastUserText(sent), request.text)
  assert.deepEqual(sent.tools.map(tool => tool.name).sort(), ['read_context_evidence', 'verify_rows'])
})

test('a text target refuses required image input before delivery', async t => {
  const { sessions, calls } = await fixture(t)
  sessions.setMainProfile(profile(small))
  await assert.rejects(sessions.run({ sessionId: 'image', role: 'main', tools: [], text: 'Review image',
    content: [{ type: 'image', attachment: { attachmentId: 'private-image' } }],
    onDelivered: () => assert.fail('Incompatible input was delivered') }), { code: 'CONTEXT_IMAGE_REQUIRED' })
  assert.equal(calls.length, 0)
})

test('a provider switch while waiting for a tool call prevents execution and another send', async t => {
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const { sessions, calls } = await fixture(t, async function* () {
    started.resolve()
    await resume.promise
    yield* toolResponse('write', {}, 'stale-handle')
  })
  let uses = 0
  const request = sessions.run({ role: 'worker', sessionId: 'waiting', text: 'Inspect',
    tools: [{ name: 'write', description: 'Test', parameters: {}, execute: async () => { uses++; return 'late' } }] })
  try {
    await Promise.race([started.promise, request])
    sessions.setMainProfile(profile(remote))
  } finally { resume.resolve() }
  await assert.rejects(request, { code: 'CONTEXT_MODEL_CHANGED' })
  assert.equal(uses, 0)
  assert.equal(calls.length, 1)
})

test('two Mains in one project revoke a shared memory before a changed endpoint can receive its old reference or summary', async t => {
  let sharedId
  const { sessions, calls, storage, grant, state } = await fixture(t, options => {
    if (sharedId && options.model === 'wide' && lastUserText(options).includes('Read the original blue contract') && !completedToolCount(options)) {
      return toolResponse('read_memory', { id: sharedId, maxBytes: 256 }, 'read-original')
    }
    return textResponse('Checked the current scope.')
  })
  state.window = 8192
  const environment = await LocalEnvironment.open({ id: 'shared-project', instanceId, root: process.cwd(),
    allowedActorIds: [source.actorId], permissions: ['read', 'write'], commands: {} })
  const workspaces = new ProductWorkspaces(storage, instanceId, { environments: [environment] })
  const engine = new Engine(storage, instanceId, source, {}, sessions, [environment])
  engine.configureWorkScopes(workspaces, new OperationPolicy(storage, instanceId))
  t.after(async () => { await engine.shutdown(); await environment.close() })
  await engine.acquireHost()
  const firstMain = await engine.openMain(address)
  const secondMain = await engine.createMainConversation(address)
  await storage.transaction(instanceId, tx => tx.insert('product-directory', environment.config.id,
    { id: environment.config.id, root: environment.config.root, version: 1 }))
  const project = await workspaces.dispatch('workspace-project-save', { instanceId, commandId: 'same-project',
    expectedRevision: 0, name: 'Shared project', environmentIds: [environment.config.id], sources: [] })
  const workspace = await workspaces.dispatch('workspace-save', { instanceId, commandId: 'same-workspace',
    expectedRevision: 0, name: 'Shared workspace', projectIds: [project.id] })
  const target = { instanceId, workspaceId: workspace.id, projectId: project.id, environmentId: environment.config.id, target: 'local-only' }
  const memory = new ProductMemory(storage, instanceId)
  await engine.saveProductMemory({ instanceId, commandId: 'alpha', scope: { kind: 'main' }, text: 'Blue contract PRIVATE ALPHA' })
  await engine.saveProductMemory({ instanceId, commandId: 'beta', scope: { kind: 'main', conversationId: secondMain.conversationId },
    text: 'Blue contract PRIVATE BETA' })
  const shared = await engine.saveProductMemory({ instanceId, commandId: 'common',
    scope: { kind: 'shared', main: true, conversationIds: [secondMain.conversationId], workItemIds: [] },
    text: 'Blue contract SHARED ORIGINAL ' + 'shared evidence '.repeat(50) })
  sharedId = shared.id
  const send = (commandId, conversationId, text) => engine.sendMainMessage({ ...target, commandId, conversationId, text })
  await send('first-read', 'main', 'Review the blue contract.')
  assert.match(JSON.stringify(calls.at(-1)), /PRIVATE ALPHA/u)
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /PRIVATE BETA/u)
  await send('second-read', secondMain.conversationId, 'Read the original blue contract.')
  const before = JSON.stringify(calls.filter(call => call.model === 'wide').at(-1))
  assert.match(before, /PRIVATE BETA/u)
  assert.match(before, /SHARED ORIGINAL/u)
  assert.doesNotMatch(before, /PRIVATE ALPHA/u)
  const binding = await engine.openMain({ ...address, conversationId: secondMain.conversationId })
  const reader = { role: 'main', sessionId: binding.mainSessionId, generation: binding.generation, conversationId: secondMain.conversationId }
  const oldTool = memoryToolsFor(memory, reader).find(tool => tool.name === 'read_memory')
  await engine.shareProductMemory({ instanceId, commandId: 'withdraw-share', id: shared.id, expectedRevision: shared.revision,
    main: false, workItemIds: [] })
  await assert.rejects(oldTool.execute({ id: shared.id }, new AbortController().signal), { code: 'NOT_FOUND' })
  const config = await engine.getRoleConfig()
  await engine.updateRoleConfig({ commandId: 'new-destination', expectedRevision: config.revision,
    roles: { ...config.roles, main: profile(remote) } })
  await assert.rejects(send('refuse-old-scope', secondMain.conversationId, 'Check the blue contract again.'), denied)
  assert.equal(calls.filter(call => call.provider === 'second').length, 0)
  await grant('*')
  const offset = calls.length
  await send('new-scope', secondMain.conversationId, 'Check the blue contract using the current references.')
  const current = calls.slice(offset).filter(call => call.provider === 'second')
  assert.equal(current.length, 1)
  const forwarded = JSON.stringify(current)
  assert.match(forwarded, /PRIVATE BETA/u)
  assert.doesNotMatch(forwarded, /SHARED ORIGINAL|shared evidence|PRIVATE ALPHA|read-original/u)
  assert.ok(!forwarded.includes(shared.id))
  assert.equal(firstMain.mainId === binding.mainId, false)
})
