import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { createChatGPTRelay } from '../src/chatgpt-relay.mjs'

// The same upstream tool name must survive removal of the other Cordis mount.
async function checkMcpMounts(ctx) {
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(405).end()
    let raw = ''
    for await (const chunk of request) raw += chunk
    let message
    try { message = JSON.parse(raw) }
    catch { return response.writeHead(400).end() }
    const { id, method } = message
    const reply = result => response.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    if (method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} },
      serverInfo: { name: request.url.slice(1), version: '1' } })
    if (method === 'notifications/initialized') return response.writeHead(202).end()
    if (method === 'tools/list') return reply({ tools: [{ name: 'probe', inputSchema: { type: 'object' } }] })
    response.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const mount = serverName => ctx.plugin(McpClient, { serverName, transport: 'streamable-http',
    url: `http://127.0.0.1:${server.address().port}/${serverName}`, failOnStartupError: true, startupTimeoutMs: 5000 })
  const first = mount('profile_a')
  const second = mount('profile_b')
  try {
    await Promise.all([first.await(), second.await()])
    assert.ok(ctx.tools.get('mcp__profile_a__probe'))
    assert.ok(ctx.tools.get('mcp__profile_b__probe'))
    await first.dispose()
    assert.equal(ctx.tools.get('mcp__profile_a__probe'), undefined)
    assert.ok(ctx.tools.get('mcp__profile_b__probe'))
  } finally {
    await Promise.all([first.dispose(), second.dispose()])
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  assert.equal(ctx.tools.get('mcp__profile_b__probe'), undefined)
}

export async function checkConnectionProfile(ctx) {
  await checkMcpMounts(ctx)
  const provider = 'profile-plan-probe'
  const model = 'profile-test-model'
  const apiKeyEnv = 'DS_SUPERAGENT_PROFILE_PLAN_PROBE'
  const section = () => ctx.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')
  const path = ['providers', provider]
  const controller = new AbortController()
  const deadline = AbortSignal.timeout(8000)
  const started = Promise.withResolvers()
  const relay = await createChatGPTRelay({
    signIn: { getAccessToken: () => 'profile-probe' },
    fetch: async (_url, request) => {
      const { model, stream } = JSON.parse(request.body)
      started.resolve({ model, stream, signal: request.signal })
      return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  try {
    const { baseURL, secret } = relay.route()
    assert.equal(section().value?.providers?.[provider], undefined)
    await ctx.credentials.set(apiKeyEnv, secret)
    const value = { api: 'openai-responses', baseURL, apiKeyEnv, models: [{ id: model }] }
    await ctx.settings.mutate('llm-pi-ai', [{ op: 'set', path, value }], section().revision)
    assert.equal(section().user.providers[provider].baseURL, baseURL)
    assert.deepEqual((await ctx.llm.listModels(provider)).map(item => item.id), [model])
    const pending = Array.fromAsync(ctx.llm.stream({ provider, model, signal: AbortSignal.any([controller.signal, deadline]),
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Connection probe' }] }] }))
    const received = await Promise.race([started.promise, pending.then(() => assert.fail('The stream ended before reaching the relay.'))])
    assert.equal(received.model, model)
    assert.equal(received.stream, true)
    const cancelled = once(received.signal, 'abort', { signal: deadline })
    controller.abort()
    await cancelled
    assert.equal((await pending).at(-1)?.reason?.kind, 'aborted')
    await ctx.settings.mutate('llm-pi-ai', [{ op: 'unset', path }], section().revision)
    assert.equal(ctx.llm.listProviders().some(item => item.id === provider), false)
    assert.equal(section().user?.providers?.[provider], undefined)
  } finally {
    controller.abort()
    await relay.close()
    await ctx.credentials.unset(apiKeyEnv)
  }
  assert.equal((await ctx.credentials.describe(apiKeyEnv)).configured, false)
}
