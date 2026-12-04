import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createProductHost, NativeSessions } from '../dist/index.js'
import { nativeContext, textResponse } from '../dev/native-mock.mjs'

const routes = { main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
  worker: { provider: 'mock', model: 'worker' } }

async function productFixture(context, respond, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ds-superagent-main-failure-'))
  const native = await nativeContext(join(root, 'sessions'), respond)
  const host = await createProductHost(native, { databasePath: join(root, 'state.sqlite'), instanceId: 'personal',
    actorId: 'alice', ...routes, ...options })
  context.after(async () => {
    await host.close().catch(() => {})
    await native.fiber.dispose().catch(() => {})
    await rm(root, { recursive: true, force: true })
  })
  return { host, native, root }
}

test('the default native turn budget covers realistic provider latency', async context => {
  const root = await mkdtemp(join(tmpdir(), 'ds-superagent-default-turn-budget-'))
  const native = await nativeContext(join(root, 'sessions'), () => textResponse('unused'))
  context.after(async () => {
    await native.fiber.dispose().catch(() => {})
    await rm(root, { recursive: true, force: true })
  })
  const sessions = new NativeSessions(native, routes)
  assert.ok(sessions.timeoutMs >= 300_000, `the default turn budget is only ${sessions.timeoutMs} ms`)
})

test('a timed-out Main turn reports the timeout instead of an opaque failure', async context => {
  const { host } = await productFixture(context, async function* () {
    await sleep(250)
    yield* textResponse('This reply arrived after the fixture budget.')
  }, { timeoutMs: 100 })
  const binding = await host.dispatch('open')
  await assert.rejects(host.dispatch('send', { instanceId: binding.instanceId, commandId: 'slow-main',
    text: 'Wait for a slow provider reply.' }), error => {
    assert.equal(error.code, 'TURN_TIMEOUT')
    assert.match(error.message, /100 ms/u)
    return true
  })
  const history = await host.dispatch('history', { instanceId: binding.instanceId })
  assert.equal(history.health.state, 'degraded')
  assert.equal(history.health.errorCode, 'TURN_TIMEOUT')
  assert.match(history.health.errorMessage, /100 ms/u)
  const input = history.messages.find(message => message.role === 'user')
  assert.equal(input.status, 'failed')
  assert.match(input.errorMessage, /100 ms/u)
})

test('a provider failure keeps its actionable message in Main health and history', async context => {
  const { host } = await productFixture(context, async function* () {
    yield* []
    throw new Error('Provider rejected the selected model: model unavailable')
  })
  const binding = await host.dispatch('open')
  await assert.rejects(host.dispatch('send', { instanceId: binding.instanceId, commandId: 'provider-failure',
    text: 'Ask the provider.' }), /Provider rejected the selected model: model unavailable/u)
  const history = await host.dispatch('history', { instanceId: binding.instanceId })
  assert.equal(history.health.state, 'degraded')
  assert.match(history.health.errorMessage, /Provider rejected the selected model: model unavailable/u)
  const input = history.messages.find(message => message.role === 'user')
  assert.equal(input.status, 'failed')
  assert.match(input.errorMessage, /Provider rejected the selected model: model unavailable/u)
})
