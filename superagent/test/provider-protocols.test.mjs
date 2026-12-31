import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { nativeContext } from '../dev/native-mock.mjs'
import { createProductHost, Engine, NativeSessions } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'
import { ContextCompaction } from '../dist/context-compaction.js'
import { OperationPolicy } from '../dist/operation-policy.js'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ contextEndpoint }] = await reviewSources('role-context')

const chat = { provider: 'fixture-chat', api: 'openai-completions', model: 'family/chat', base: '/chat/v1', path: '/chat/v1/chat/completions' }
const responses = { provider: 'fixture-responses', api: 'openai-responses', model: 'family/reply', base: '/reply/v1', path: '/reply/v1/responses' }
const messages = { provider: 'fixture-messages', api: 'anthropic-messages', model: 'family/write', base: '/write', path: '/write/v1/messages' }
const routes = [chat, responses, messages]
const routeOf = ({ provider, model }) => ({ provider, model })
const roleRoutes = { main: routeOf(chat), router: routeOf(responses), worker: routeOf(messages) }
const nextRoutes = { main: routeOf(responses), router: routeOf(messages), worker: routeOf(chat) }
const instanceId = 'personal'

function writeChat(response, model, query) {
  const delta = query ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_fixture', type: 'function',
    function: { name: 'query_work', arguments: '{}' } }] } : { role: 'assistant', content: 'OK' }
  const frame = (part, reason) => JSON.stringify({ id: 'chat-fixture', object: 'chat.completion.chunk', created: 1, model,
    choices: [{ index: 0, delta: part, finish_reason: reason }] })
  response.write(`data: ${frame(delta, null)}\n\n`)
  response.end(`data: ${frame({}, query ? 'tool_calls' : 'stop')}\n\ndata: [DONE]\n\n`)
}

function writeResponses(event, model) {
  const header = { id: 'resp_fixture', object: 'response', created_at: 1, model }
  const item = { id: 'msg_fixture', type: 'message', role: 'assistant' }
  const position = { item_id: item.id, output_index: 0, content_index: 0 }
  const part = { type: 'output_text', text: 'OK', annotations: [] }
  const output = { ...item, status: 'completed', content: [part] }
  event('response.created', { response: { ...header, status: 'in_progress', output: [] } })
  event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
  event('response.content_part.added', { ...position, part: { ...part, text: '' } })
  event('response.output_text.delta', { ...position, delta: 'OK' })
  event('response.output_text.done', { ...position, text: 'OK' })
  event('response.content_part.done', { ...position, part })
  event('response.output_item.done', { output_index: 0, item: output })
  event('response.completed', { response: { ...header, status: 'completed', output: [output],
    usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 } } })
}

function writeMessages(event, model) {
  event('message_start', { message: { id: 'msg_fixture', type: 'message', role: 'assistant', model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0 } } })
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'OK' } })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
  event('message_stop', {})
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), '.dsh-test-protocols-'))
  const calls = []
  const gateway = { calls }
  let native, host
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    const call = { path, method: request.method, model: body.model, stream: body.stream,
      messages: Array.isArray(body.messages), input: Array.isArray(body.input),
      anthropic: Boolean(request.headers['anthropic-version']), sample: JSON.stringify(body).includes('Reply with OK.') }
    calls.push(call)
    if (gateway.failure || !routes.some(route => route.path === path)) {
      const { status, code, message } = gateway.failure ?? { status: 404, code: 'unsupported_protocol', message: 'Unexpected protocol' }
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code, message: `${message} private-upstream-text` } }))
      return
    }
    const query = await gateway.beforeReply?.(call)
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    if (path === chat.path) return writeChat(response, body.model, query)
    const event = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    if (path === responses.path) writeResponses(event, body.model)
    else writeMessages(event, body.model)
    response.end()
  })
  t.after(async () => {
    await host?.close()
    await native?.fiber.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  native = await nativeContext(join(root, 'sessions'), () => assert.fail('The mock route must not receive a fallback request.'))
  const keys = new Map()
  native.provide('credentials', {
    describe: async ref => ({ configured: keys.has(ref), writable: true }),
    resolve: async ref => keys.has(ref) ? { value: keys.get(ref), source: 'fixture' } : undefined,
    set: async (ref, value) => { keys.set(ref, value) },
    readRecord: async () => undefined,
    listRecords: async () => [],
  })
  // Settings and credentials stay in memory. Cordis resolves each saved profile and DSH owns all wire I/O.
  const plugin = native.plugin(PiAi, { providers: {} })
  await plugin
  let value = { providers: {} }
  let revision = 20
  native.provide('settings', {
    describe: () => [{ ns: 'llm-pi-ai', value, user: value, revision }],
    async mutate(namespace, [operation], expected) {
      assert.equal(namespace, 'llm-pi-ai')
      assert.equal(expected, revision)
      assert.equal(operation.op, 'set')
      const [, id] = operation.path
      const next = { providers: { ...value.providers, [id]: operation.value } }
      await plugin.update(structuredClone(next), true)
      value = next
      revision++
    },
  })
  host = await createProductHost(native, { databasePath: join(root, 'business.sqlite'), instanceId, ...roleRoutes })
  for (const route of routes) {
    await host.dispatch('provider-add', { instanceId, provider: route.provider, custom: true, api: route.api,
      baseURL: origin + route.base, key: 'fixture-only', models: [{ id: route.model, name: 'Shared display name' }] })
  }
  return { host, native, gateway, root, revision }
}

function assertWire(call, route) {
  assert.equal(call.method, 'POST')
  assert.equal(call.path, route.path)
  assert.equal(call.model, route.model)
  assert.equal(call.stream, true)
  assert.equal(call.input, route === responses)
  assert.equal(call.messages, route !== responses)
  assert.equal(call.anthropic, route === messages)
}

test('the product checks each saved manual model through its own DSH protocol and gateway path', { timeout: 30_000 }, async t => {
  const { host, gateway, revision } = await fixture(t)
  const view = await host.dispatch('providers', { instanceId })
  assert.deepEqual(view.protocols, PiAi.supportedProtocols())
  assert.ok(view.protocols.includes('google-generative-ai'))
  assert.equal(gateway.calls.length, 0)
  for (const route of routes) {
    const provider = view.providers.find(entry => entry.id === route.provider)
    assert.equal(provider.api, route.api)
    assert.equal(provider.models[0].ref, `${route.provider}/${route.model}`)
    const result = await host.dispatch('provider-check', { instanceId, ...routeOf(route), revision })
    assert.equal(result.api, route.api)
    assert.equal(result.model, route.model)
    assert.doesNotMatch(JSON.stringify(result), /fixture-only|Reply with OK|API_KEY/u)
    assertWire(gateway.calls.at(-1), route)
    assert.equal(gateway.calls.at(-1).sample, true)
  }
  assert.equal(gateway.calls.length, 3)
})

test('a rejected model check never sends the sample to a different route or returns upstream text', { timeout: 30_000 }, async t => {
  const { host, gateway, revision } = await fixture(t)
  const payload = { instanceId, ...routeOf(chat), revision }
  await assert.rejects(host.dispatch('provider-check', payload, { id: 'remote' }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(host.dispatch('provider-check', { ...payload, text: 'unexpected' }), { code: 'INVALID_INPUT' })
  assert.equal(gateway.calls.length, 0)
  for (const [status, code, message, expected] of [
    [401, 'invalid_api_key', 'Unauthorized', 'PROVIDER_AUTH_FAILED'],
    [400, 'unsupported_protocol', 'Protocol mismatch', 'PROVIDER_PROTOCOL_MISMATCH'],
    [404, 'model_not_found', 'Model not found', 'MODEL_NOT_FOUND'],
    [503, 'service_unavailable', 'Service unavailable', 'PROVIDER_UNAVAILABLE'],
  ]) {
    gateway.failure = { status, code, message }
    const count = gateway.calls.length
    await assert.rejects(host.dispatch('provider-check', payload), error => {
      assert.equal(error.code, expected)
      assert.doesNotMatch(error.message, /private-upstream-text|fixture-only|127\.0\.0\.1/u)
      return true
    })
    assert.ok(gateway.calls.length > count)
    for (const call of gateway.calls.slice(count)) assertWire(call, chat)
  }
})

async function allowTransfer(policy, native, instanceId, route, materials) {
  for (const action of materials) {
    await policy.dispatch('operation-policy-save', {
      instanceId, commandId: 'switch-' + route.provider + '-' + action, expectedRevision: 0,
      level: 'global', capability: 'model-context', resource: contextEndpoint(native, route.provider),
      action, decision: 'allow', enabled: true,
    })
  }
}

function changeModels(roles, next) {
  return Object.fromEntries(Object.entries(next).map(([role, model]) => [role, { ...roles[role], model }]))
}

test('saving Roles during Main keeps its tool follow-up on the old route and records the new version next turn',
  { timeout: 30_000 }, async t => {
    const { host, gateway, native } = await fixture(t)
    await host.dispatch('open')
    const initial = await host.dispatch('settings', { instanceId })
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    gateway.beforeReply = async () => {
      if (gateway.calls.length !== 1) return false
      entered.resolve()
      await release.promise
      return true
    }
    const first = host.dispatch('send', { instanceId, commandId: 'before', text: 'Check my work.' })
    try {
      await Promise.race([entered.promise, first.then(() => assert.fail('Main ended before the first request.'))])
      const saved = await host.dispatch('settings-save', { instanceId, expectedRevision: initial.revision,
        commandId: 'save-models', roles: changeModels(initial.roles, nextRoutes) })
      assert.equal(saved.revision, initial.revision + 1)
    } finally { release.resolve() }
    assert.equal((await first).status, 'completed')
    await allowTransfer(host, native, instanceId, responses, ['history', 'tools', 'tool-results', 'memory', 'summary'])
    assert.equal((await host.dispatch('send', { instanceId, commandId: 'after', text: 'Next request.' })).status, 'completed')
    assert.equal(gateway.calls.length, 3)
    assertWire(gateway.calls[0], chat)
    assertWire(gateway.calls[1], chat)
    assertWire(gateway.calls[2], responses)
    const settings = await host.dispatch('settings', { instanceId })
    for (const [role, route] of Object.entries(nextRoutes)) assert.deepEqual(settings.roles[role].model, route)
    assert.deepEqual(settings.uses.filter(use => use.role === 'main').map(use => [use.revision, use.main]),
      [[initial.revision + 1, nextRoutes.main], [initial.revision, roleRoutes.main]])
  })

test('independent role Sessions send the saved model IDs on the next turn of each Session', { timeout: 30_000 }, async t => {
  const { native, gateway, root } = await fixture(t)
  const storage = await SqliteStorage.open(join(root, 'roles.sqlite'))
  const sessions = new NativeSessions(native, structuredClone(roleRoutes))
  sessions.configureCompaction(new ContextCompaction(storage, 'protocols'))
  const policy = new OperationPolicy(storage, 'protocols')
  const engine = new Engine(storage, 'protocols', { sourceInstanceId: 'fixture', actorId: 'owner', allowedActorIds: ['owner'] }, {}, sessions)
  try {
    const run = async (role, route) => {
      const result = await sessions.run({ sessionId: `fixture-${role}`, role, text: 'Reply briefly.', tools: [] })
      assert.ok(result.events.some(event => event.type === 'assistant/message'))
      assertWire(gateway.calls.at(-1), route)
    }
    const initial = await engine.getRoleConfig()
    await run('main', chat)
    await run('router', responses)
    await run('worker', messages)
    const saved = await engine.updateRoleConfig({ commandId: 'change-each-role', expectedRevision: initial.revision,
      roles: changeModels(initial.roles, nextRoutes) })
    assert.equal(saved.revision, initial.revision + 1)
    await assert.rejects(run('main', responses), { code: 'CONTEXT_TRANSFER_DENIED' })
    assert.equal(gateway.calls.length, 3)
    for (const route of routes) await allowTransfer(policy, native, 'protocols', route, ['history'])
    await run('main', responses)
    await run('router', messages)
    await run('worker', chat)
    assert.equal(gateway.calls.length, 6)
  } finally {
    await engine.shutdown()
    await sessions.close()
    await storage.close()
  }
})
