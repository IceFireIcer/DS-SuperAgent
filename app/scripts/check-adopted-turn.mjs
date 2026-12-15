import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdir, realpath } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { createProductHost } from 'ds-superagent'
import { textResponse } from '../../superagent/dev/native-mock.mjs'

export async function checkAdoptedTurns(ctx, sandbox, restartProfile) {
  const provider = 'adoption-mock'
  const calls = []
  let gate
  class Adapter extends LlmAdapter {
    async listModels() { return ['previous', 'main'].map(id => ({ id, name: id, provider })) }
    async *stream(request) {
      if (request.purpose) {
        yield* textResponse('Adoption fixture')
        return
      }
      if (request.model === 'previous') {
        gate.entered.resolve()
        await gate.release.promise
        if (request.signal?.aborted) return
        yield* textResponse('Original reply.')
      } else {
        const input = request.messages.flatMap(message => message.role === 'user' ? message.content : [])
          .filter(block => block.type === 'text' && block.text.startsWith('Held input ')).at(-1)
        assert.ok(input)
        const prompt = request.messages.filter(message => message.role === 'system').at(-1)
        assert.match(JSON.stringify(prompt), /You are Main/)
        assert.doesNotMatch(JSON.stringify(prompt), /Ordinary agent instructions/)
        calls.push(input.text)
        yield* textResponse('Main replied.')
      }
    }
  }
  ctx.llm.registerAdapter([provider], new Adapter())
  const instanceId = 'adoption-barrier'
  const state = join(sandbox, 'adoption-state')
  const workspacePath = join(sandbox, 'adoption-workspace')
  await Promise.all([mkdir(state), mkdir(workspacePath)])
  const workspace = await realpath(workspacePath)
  const config = { instanceId, actorId: 'owner', databasePath: join(state, 'adoption.sqlite'), workspaceRoot: workspace,
    main: { provider, model: 'main' }, router: { provider, model: 'main' }, worker: { provider, model: 'main' } }
  let host = await createProductHost(ctx, config)
  try {
    for (const scenario of ['completed', 'interrupted', 'restart', 'profile-restart']) {
      const sessionId = 'ordinary-' + scenario
      gate = { entered: Promise.withResolvers(), release: Promise.withResolvers() }
      const old = await ctx.agents.create({ sessionId, meta: { cwd: workspace }, agentOptions: { provider, model: 'previous' },
        setup(scope) { scope.systemPrompt.section({ name: 'ordinary', text: 'Ordinary agent instructions.', order: 0 }) } })
      try {
        old.agent.followup({ id: sessionId + '-input', role: 'user', content: [{ type: 'text', text: 'Original input.' }], source: { kind: 'user' } })
        await Promise.race([gate.entered.promise, delay(5000, undefined, { ref: false }).then(() => {
          throw new Error('The ordinary Session did not reach its mock model.')
        })])
        const main = await host.dispatch('main-session-adopt', { instanceId, sessionId })
        assert.equal(main.mainSessionId, sessionId)
        const address = { instanceId, conversationId: main.conversationId }
        const inputs = [1, 2].map(n => ({ ...address, commandId: scenario + '-' + n, text: 'Held input ' + scenario + ' ' + n }))
        const deliveries = []
        const messageIds = []
        for (const input of inputs) {
          const delivery = host.dispatch('send', input)
          delivery.catch(() => {})
          deliveries.push(delivery)
          const deadline = Date.now() + 5000
          let queued
          do {
            queued = (await host.dispatch('history', address)).messages.find(message => message.text === input.text)
            if (!queued) await delay(10)
          } while (!queued && Date.now() < deadline)
          assert.equal(queued?.status, 'queued')
          messageIds.push(queued.id)
        }
        assert.equal(old.agent.status, 'running')
        assert.equal(calls.includes(inputs[0].text), false)
        const restarting = scenario === 'restart' || scenario === 'profile-restart'
        if (restarting) {
          await host.close()
          await Promise.all(deliveries.map(delivery => assert.rejects(delivery)))
          assert.equal(old.agent.status, 'running')
          if (scenario === 'restart') host = await createProductHost(ctx, config)
        }
        if (scenario === 'interrupted' || scenario === 'profile-restart') old.agent.cancel({ kind: 'hook', reason: 'Fixture interruption.' })
        gate.release.resolve()
        await old.agent.whenIdle()
        assert.equal(await ctx.sessions.flush(old.agent.session), true, 'the ordinary Session reached its persistence provider')
        const originalEvents = old.agent.session.snapshotEvents()
        const originalReplyRecorded = originalEvents.some(event => event.type === 'assistant/message'
          && event.data.message?.content?.some(block => block.type === 'text' && block.text === 'Original reply.'))
        if (scenario === 'profile-restart') {
          await old.dispose()
          ctx = await restartProfile()
          ctx.llm.registerAdapter([provider], new Adapter())
          host = await createProductHost(ctx, config)
        }
        if (!restarting) await Promise.all(deliveries)
        const deadline = Date.now() + 7000
        let page
        do {
          page = await host.dispatch('history', address)
          if (page.messages.filter(message => message.text === 'Main replied.').length === 2) break
          await delay(20)
        } while (Date.now() < deadline)
        const original = page.messages.find(message => message.id === sessionId + '-input')
        assert.equal(original?.text, 'Original input.')
        assert.equal(page.messages.some(message => message.text === 'Original reply.'),
          originalReplyRecorded)
        assert.deepEqual(page.messages.filter(message => messageIds.includes(message.id)).map(message => [message.id, message.status]),
          messageIds.map(id => [id, 'completed']))
        assert.equal(page.messages.filter(message => message.text === 'Main replied.').length, 2)
        assert.equal(page.messages[0].id, original.id)
        const latest = await host.dispatch('history', { ...address, limit: 1 })
        assert.deepEqual(latest.messages, page.messages.slice(-1))
        const earlier = await host.dispatch('history', { ...address, before: latest.cursor })
        assert.deepEqual(earlier.messages, page.messages.slice(0, -1))
        assert.equal(page.generation, scenario === 'profile-restart' ? 0 : 1)
        assert.equal(page.mainId, main.mainId)
        assert.equal(page.routerSessionId, main.routerSessionId)
        const visible = (await host.dispatch('main-sessions', { instanceId })).items.filter(item => item.mainId === main.mainId)
        assert.deepEqual(visible.map(item => item.sessionId), [page.mainSessionId])
        const handle = await ctx.sessionPersistence.open(page.mainSessionId, 'read')
        try {
          const { events } = await handle.read()
          if (scenario === 'profile-restart') assert.equal(page.mainSessionId, sessionId)
          else {
            assert.equal(handle.header.parentSession, sessionId)
            assert.equal(handle.header.isSeeded, true)
            // DSH may append a title after the model turn reaches idle.
            const cut = handle.inheritedEventCount
            assert.ok(cut >= old.agent.session.snapshotEvents().findLast(event => event.type === 'turn/end').seq + 1)
            assert.deepEqual(events.slice(0, cut), old.agent.session.snapshotEvents().slice(0, cut))
          }
          if (scenario === 'profile-restart') assert.deepEqual(events.slice(0, originalEvents.length), originalEvents)
          assert.deepEqual(events.filter(event => event.type === 'user/message' && messageIds.includes(event.data.id)).map(e => e.data.id), messageIds)
        } finally { await handle.close() }
        for (const input of inputs) await host.dispatch('send', input)
        assert.deepEqual(calls.slice(-2), inputs.map(input => input.text))
        for (const input of inputs) assert.equal(calls.filter(text => text === input.text).length, 1)
      } finally { gate.release.resolve(); await old.dispose() }
    }
  } finally { await host.close() }
}
